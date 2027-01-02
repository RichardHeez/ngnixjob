import { h, raw } from './lib.js';
import { field, input, select } from './views.js';
import { areas } from './prayer-pages.js';
import { dropMedia } from './media.js';

export const EMOJI = [['👍', 'Like'], ['❤️', 'Love'], ['🙏', 'Praying'], ['🙌', 'Praise God'], ['😂', 'Funny'], ['😢', 'Sad']];
export const JOINING = [[0, 'Only admins add people'], [1, 'Anyone can join (community)'], [2, 'People ask first (group)']];
const KEYS = ['😀', '😊', '😂', '🥰', '😍', '😇', '🤗', '😢', '🙏', '🙌', '👏', '👍', '💪', '❤️', '💛', '🔥', '✨', '🎉', '🎂', '🎵', '📖', '✝️', '⛪', '🕊️'];
/** Phones have emojis on the keyboard; this helps on a computer. */
export const emojiKeys = h`<details class="emoji"><summary>Add an emoji</summary><p>${KEYS.map((e) => h`<button type="button" class="key" data-emoji="${e}">${e}</button>`)}</p></details>`;

/** SQL for the reactions on a post or comment: counts per emoji, and the viewer's own (two parameters). */
export const reactSql = (t, col, id) => `(SELECT json_object_agg(emoji,n) FROM (SELECT emoji, count(*) AS n FROM ${t} WHERE ${col}=${id} GROUP BY emoji) r) AS reacts,
  (SELECT emoji FROM ${t} WHERE ${col}=${id} AND coalesce(person_id,0)=? AND coalesce(user_id,0)=?) AS my_emoji`;
/** Shows the reactions, with a picker. Works without scripts. */
export const reactions = (url, x, back = '') => {
  const got = EMOJI.filter(([e]) => x.reacts?.[e]), b = ([e, name], n) => h`<button name="emoji" value="${e}" class="${x.my_emoji === e ? 'chip mine' : 'chip'}" aria-label="${name}${n ? `, ${n}` : ''}${x.my_emoji === e ? ', yours' : ''}" title="${name}">${e}${n > 0 && ` ${n}`}</button>`;
  return h`<form method="post" action="${url}" class="react"><input type="hidden" name="back" value="${back}">${got.map((r) => b(r, x.reacts[r[0]]))}<details><summary>${x.my_emoji ? 'Change' : 'Like'}</summary><span>${EMOJI.map((r) => b(r))}</span></details></form>`;
};
/** One reaction each. The same emoji again takes it back. */
export async function react(db, t, col, id, me, emoji) {
  const e = EMOJI.some(([x]) => x === emoji) ? emoji : EMOJI[0][0], own = [id, me.person_id ?? 0, me.user_id ?? 0], W = `${col}=? AND coalesce(person_id,0)=? AND coalesce(user_id,0)=?`;
  if (await db.run(`DELETE FROM ${t} WHERE ${W} AND emoji=?`, ...own, e) || await db.run(`UPDATE ${t} SET emoji=? WHERE ${W}`, e, ...own)) return;
  await db.run(`INSERT INTO ${t}(${col},person_id,user_id,emoji) VALUES(?,?,?,?) ON CONFLICT DO NOTHING`, id, me.person_id, me.user_id, e);
}

/** Groups and communities that members start, find and join themselves. */
export function socialPages(app, { db, core, viewer, page, go, need, text, int, limit, who, now, background }) {
  const frame = (req, body) => h`<div class="feed"><h1>Community</h1>${areas(req, 'Groups')}${body}</div>`;
  const people = (n) => `${n} ${n === 1 ? 'member' : 'members'}`, label = (g) => (g.joining === 1 ? 'Community' : 'Group');
  const N = '(SELECT count(*) FROM group_members WHERE group_id=g.id) AS n';
  const form = (g, button, action) => h`<form method="post" action="${action}" class="narrow">${field('Name', input('name', g.name, 'required maxlength="80"'))}${field('What is it about?', h`<textarea name="about" rows="2" maxlength="500">${raw('\n')}${g.about}</textarea>`)}
    ${field('Who can join', select('joining', g.id && g.joining === 0 ? JOINING : JOINING.slice(1), g.joining ?? 1))}<button>${button}</button></form>`;
  const read = async (req, id = 0) => {
    const name = need(text(req.body.name, 80).replaceAll(';', ','), 'Enter a name.');
    need(!await db.get('SELECT 1 FROM groups WHERE lower(name)=lower(?) AND id<>?', name, id), 'That name is taken. Choose another one.');
    return [name, text(req.body.about, 500), int(req.body.joining, id && req.group.joining === 0 ? 0 : 1, 2, 1)];
  };
  const mayCreate = (req) => req.me.admin || req.me.person_id;
  app.get('/community/groups', viewer, async (req, res) => {
    const mine = req.me.groups.map((g) => g.id);
    const rows = await db.all(`SELECT g.id,g.name,g.about,g.joining,${N}, EXISTS(SELECT 1 FROM group_requests WHERE group_id=g.id AND person_id=?) AS asked, (SELECT count(*) FROM group_requests WHERE group_id=g.id) AS waiting FROM groups g WHERE g.id=ANY(?::int[]) OR g.joining>0 ORDER BY lower(g.name)`, req.me.person_id ?? 0, mine);
    const own = (g) => req.me.groups.find((x) => x.id === g.id), line = (g) => h`<li><a href="/community/groups/${g.id}">${g.name}</a><span>${label(g)}, ${people(g.n)}${g.asked && ', you asked to join'}${g.waiting > 0 && own(g)?.mod && h` <b>${g.waiting} waiting to join</b>`}${g.about && h`<br>${g.about}`}</span></li>`;
    const a = rows.filter(own), b = rows.filter((g) => !own(g));
    page(req, res, 'Groups', frame(req, h`<section><h2>${req.me.admin ? 'All groups' : 'My groups'}</h2>${a.length ? h`<ul class="reports">${a.map(line)}</ul>` : h`<p class="empty">You’re not in a group yet.</p>`}</section>
      ${!req.me.admin && h`<section><h2>Groups you can join</h2>${b.length ? h`<ul class="reports">${b.map(line)}</ul>` : h`<p class="empty">Nothing new to join right now.</p>`}</section>`}
      ${mayCreate(req) ? h`<section><h2>Start a group or community</h2>${form({}, 'Create', '/community/groups')}<p class="muted">Church admins can see every group and its posts.</p></section>` : h`<p class="muted">Ask an admin to start a new group.</p>`}`));
  });
  app.post('/community/groups', viewer, limit(10, 1440, who), async (req, res) => {
    if (!mayCreate(req)) return res.status(403).send('Ask an admin to start a new group.');
    const v = await read(req), p = req.me.person_id;
    const id = await db.tx(async () => { const g = await db.get('INSERT INTO groups(name,about,joining,owner_id,head_id) VALUES(?,?,?,?,?) RETURNING id', ...v, p, p); if (p) await db.run('INSERT INTO group_members VALUES(?,?)', g.id, p); return g.id; });
    go(res, `/community/groups/${id}`, 'Created. Write the first post, and tell people about it.');
  });
  /** Groups that can't be joined stay unknown to people outside them. */
  const group = async (req, res, next) => {
    const g = await db.get(`SELECT g.*, ${N}, o.name AS owner, u.name AS leader FROM groups g LEFT JOIN people o ON o.id=g.owner_id LEFT JOIN users u ON u.id=g.leader_id WHERE g.id=?`, int(req.params.id, 0, 1e9));
    const mine = g && req.me.groups.find((x) => x.id === g.id);
    if (!g || (!mine && !g.joining)) return res.status(404).send('Not found.');
    Object.assign(req, { group: g, inside: Boolean(mine), mod: Boolean(mine?.mod) }); next();
  };
  const mod = (req, res, next) => (req.mod ? next() : res.status(403).send('Only the group’s owner can do this.'));
  const member = (req, res, next) => (req.me.person_id ? next() : res.status(403).send('Only members with a personal link can do this.'));
  const btn = (url, name, cls = '', ask = '') => h`<form method="post" action="${url}"${ask && h` data-confirm="${ask}"`}><button class="${cls}">${name}</button></form>`;
  app.get('/community/groups/:id', viewer, group, async (req, res) => {
    const g = req.group, me = req.me, url = `/community/groups/${g.id}`;
    const list = req.inside ? await db.all('SELECT p.id,p.name FROM group_members m JOIN people p ON p.id=m.person_id WHERE m.group_id=? ORDER BY lower(p.name)', g.id) : [];
    const asks = req.mod ? await db.all('SELECT p.id,p.name FROM group_requests r JOIN people p ON p.id=r.person_id WHERE r.group_id=? ORDER BY r.created_at', g.id) : [];
    const asked = me.person_id && await db.get('SELECT 1 AS x FROM group_requests WHERE group_id=? AND person_id=?', g.id, me.person_id), isMember = list.some((p) => p.id === me.person_id);
    page(req, res, g.name, frame(req, h`<p><a href="/community/groups">All groups</a></p><section><h2>${g.name}</h2><p class="muted">${label(g)}, ${people(g.n)}${g.owner && `, started by ${g.owner}`}</p>${g.about && h`<p class="pre">${g.about}</p>`}
        ${!req.inside && me.person_id && g.leader && h`<p class="muted">${g.leader} manages this group and can see its members’ phone numbers.</p>`}
        <div class="actions">${req.inside && h`<a class="btn" href="/community?group=${g.id}">See posts</a>`}${!req.inside && me.person_id && (asked ? btn(`${url}/leave`, 'Cancel my request', 'quiet') : btn(`${url}/join`, g.joining === 1 ? 'Join' : 'Ask to join'))}${isMember && btn(`${url}/leave`, 'Leave', 'link danger', `Leave ${g.name}?`)}</div></section>
      ${asks.length > 0 && h`<section><h2>Waiting to join</h2>${asks.map((p) => h`<div class="comment actions"><b>${p.name}</b>${btn(`${url}/requests/${p.id}/yes`, 'Let in')}${btn(`${url}/requests/${p.id}/no`, 'Decline', 'link danger')}</div>`)}</section>`}
      ${req.inside && h`<section><h2>Members</h2>${list.length ? h`<ul class="names">${list.map((p) => h`<li><span>${p.name}${p.id === g.owner_id && h` <span class="tag">Owner</span>`}</span>${req.mod && p.id !== me.person_id && btn(`${url}/members/${p.id}/remove`, 'Remove', 'link danger', `Remove ${p.name} from ${g.name}?`)}</li>`)}</ul>` : h`<p class="empty">No members yet.</p>`}</section>`}
      ${req.mod && h`<details><summary>Edit or delete</summary><section>${form(g, 'Save', url)}${(me.admin || g.owner_id === me.person_id) && btn(`${url}/delete`, 'Delete this group', 'link danger', `Delete ${g.name} with all its posts, photos and meetings? This can’t be undone.`)}</section></details>`}`));
  });
  app.post('/community/groups/:id', viewer, group, mod, async (req, res) => { await db.run('UPDATE groups SET name=?,about=?,joining=? WHERE id=?', ...await read(req, req.group.id), req.group.id); go(res, `/community/groups/${req.group.id}`, 'Saved.'); });
  app.post('/community/groups/:id/join', viewer, member, group, limit(30, 60, who), async (req, res) => {
    const g = req.group, p = req.me.person_id;
    if (req.inside) return go(res, `/community/groups/${g.id}`);
    if (g.joining === 1) await db.run('INSERT INTO group_members VALUES(?,?) ON CONFLICT DO NOTHING', g.id, p);
    else await db.run('INSERT INTO group_requests VALUES(?,?,?) ON CONFLICT DO NOTHING', g.id, p, now());
    go(res, g.joining === 1 ? `/community?group=${g.id}` : `/community/groups/${g.id}`, g.joining === 1 ? `Welcome to ${g.name}!` : 'Your request was sent.');
  });
  app.post('/community/groups/:id/leave', viewer, member, group, async (req, res) => {
    const a = [req.group.id, req.me.person_id];
    await db.tx(async () => { await db.run('DELETE FROM group_members WHERE group_id=? AND person_id=?', ...a); await db.run('DELETE FROM group_requests WHERE group_id=? AND person_id=?', ...a); await db.run('UPDATE groups SET owner_id=NULL WHERE id=? AND owner_id=?', ...a); await db.run('UPDATE groups SET head_id=NULL WHERE id=? AND head_id=?', ...a); });
    go(res, '/community/groups', 'Done.');
  });
  app.post('/community/groups/:id/requests/:person/:answer', viewer, group, mod, async (req, res) => {
    const p = int(req.params.person, 0, 1e9);
    if (await db.run('DELETE FROM group_requests WHERE group_id=? AND person_id=?', req.group.id, p) && req.params.answer === 'yes') await db.run('INSERT INTO group_members VALUES(?,?) ON CONFLICT DO NOTHING', req.group.id, p);
    go(res, `/community/groups/${req.group.id}`, 'Done.');
  });
  app.post('/community/groups/:id/members/:person/remove', viewer, group, mod, async (req, res) => { await db.run('DELETE FROM group_members WHERE group_id=? AND person_id=?', req.group.id, int(req.params.person, 0, 1e9)); go(res, `/community/groups/${req.group.id}`, 'Removed.'); });
  app.post('/community/groups/:id/delete', viewer, group, mod, async (req, res) => {
    if (!req.me.admin && req.group.owner_id !== req.me.person_id) return res.status(403).send('Only the group’s owner can do this.');
    await dropMedia(db, 'group_id=?', req.group.id); await db.run('DELETE FROM groups WHERE id=?', req.group.id);
    background(core.tick()); go(res, '/community/groups', 'Group deleted.');
  });
}
