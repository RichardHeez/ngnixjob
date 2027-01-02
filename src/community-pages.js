import { token } from './db.js';
import { h, raw, sha } from './lib.js';
import { field, input, select } from './views.js';
import { areas, prayerPages } from './prayer-pages.js';
import { mediaRoutes, dropMedia } from './media.js';
import { socialPages, emojiKeys, reactSql, reactions, react } from './social-pages.js';
import { devotionalPages, embedOf, video } from './devotional-pages.js';
import { myPledges } from './pledge-pages.js';

const DAY = 864e5, SHOW = 20, MAX_FILES = 6;
/** Web addresses in what people write become links. */
const linked = (s) => s.split(/(https?:\/\/[^\s<>"]+)/).map((x, i) => (i % 2 ? h`<a href="${x}" target="_blank" rel="noopener noreferrer nofollow">${x}</a>` : x));

export function communityPages(app, { db, core, page, pub, go, need, text, int, limit, cookie, phoneOf, phoneFields, only, when, background }) {
  const { now, baseUrl } = core, admin = only('admin');

  // ---------- Who is here ----------
  // The check-in cookie is not enough: anyone can type someone else's number there.
  const viewer = async (req, res, next) => {
    if (req.user) {
      const boss = req.user.role === 'admin';
      req.me = { user_id: req.user.id, person_id: null, admin: boss, groups: await db.all('SELECT id,name,true AS mod FROM groups WHERE ?=1 OR leader_id=? ORDER BY lower(name)', boss ? 1 : 0, req.user.id) };
      return next();
    }
    const p = req.cookies.mid && await db.get(`SELECT p.id,p.name FROM member_sessions s JOIN people p ON p.id=s.person_id WHERE s.hash=? AND s.expires>? AND p.status<>'inactive'`, sha(req.cookies.mid), now());
    if (!p) return res.redirect(303, '/community/login');
    req.me = { user_id: null, person_id: p.id, admin: false, groups: await db.all('SELECT g.id,g.name,g.owner_id IS NOT DISTINCT FROM m.person_id AS mod FROM groups g JOIN group_members m ON m.group_id=g.id WHERE m.person_id=? ORDER BY lower(g.name)', p.id) };
    next();
  };
  const makeLink = async (personId) => { const t = token(); await db.run('INSERT INTO member_links VALUES(?,?,?)', sha(t), personId, now() + 14 * DAY); return `${baseUrl}/join/${t}`; };
  app.get('/community/login', (req, res) => pub(req, res, 'Community', h`<h1>Devotional and community</h1><p>This part is for members. Open the personal link your church sent you, and it signs you in on this phone.</p>
    ${core.senders.sms && h`<h2>No link?</h2><form method="post">${phoneFields(req.s.country, 'Your phone number', '', 'required autocomplete="tel"')}<button>Text me a link</button></form>`}
    <p class="muted">${core.senders.sms ? 'It works for numbers your church has saved.' : 'No link? Ask your church for one.'}</p><p><a href="/login">Church team sign-in</a></p>`));
  app.post('/community/login', limit(20, 60), limit(3, 60, (req) => `join:${phoneOf(req)}`), async (req, res) => {
    const phone = need(phoneOf(req), 'That phone number isn’t valid.'), p = core.senders.sms && await db.get(`SELECT id FROM people WHERE phone=? AND status<>'inactive'`, phone);
    if (p) { const url = await makeLink(p.id); background(core.senders.sms({ to: phone, body: `Your personal link to the ${req.s.church_name} community: ${url} Don't share it.` })); }
    // The same answer either way, so nobody can find out whose number is saved.
    pub(req, res, 'Check your messages', h`<h1>Check your messages</h1><p>If your church has this number, a link is on its way.</p>`);
  });
  const validLink = (req) => db.get(`SELECT l.*, p.name FROM member_links l JOIN people p ON p.id=l.person_id WHERE l.hash=? AND l.expires>?`, sha(req.params.token), now());
  const expired = (req, res) => pub(req, res, 'Link expired', h`<h1>This link has been used or has expired</h1><p>Already joined on this phone? <a href="/community">Open the community</a>. Otherwise ask your church for a new link.</p>`);
  // Opening the link shows a button first, because chat apps open links by themselves to preview them.
  app.get('/join/:token', async (req, res) => {
    const l = await validLink(req);
    if (!l) return expired(req, res);
    pub(req, res, 'Join', h`<h1>Welcome, ${l.name.split(' ')[0]}</h1><p>This is a private space for ${req.s.church_name}. Other members see your name, what you post, your comments and the groups you join. Church admins can see every group.</p><form method="post"><button>Join the community</button></form><p><a href="/community">Not you?</a></p>`);
  });
  app.post('/join/:token', limit(60, 15), async (req, res) => {
    const l = await db.get('DELETE FROM member_links WHERE hash=? AND expires>? RETURNING person_id', sha(req.params.token), now());
    if (!l) return expired(req, res);
    const t = token();
    await db.run('DELETE FROM member_sessions WHERE expires<?', now()); await db.run('DELETE FROM member_links WHERE expires<?', now());
    await db.run('INSERT INTO member_sessions VALUES(?,?,?)', sha(t), l.person_id, now() + 180 * DAY);
    cookie(res, 'mid', t, 180); go(res, '/community');
  });
  app.post('/community/logout', async (req, res) => { if (req.cookies.mid) await db.run('DELETE FROM member_sessions WHERE hash=?', sha(req.cookies.mid)); res.clearCookie('mid'); res.clearCookie('jk', { path: '/community' }); res.redirect(303, '/community/login'); });
  app.post('/people/:id/invite', admin, async (req, res) => {
    const p = need(await db.get('SELECT id,name,phone FROM people WHERE id=?', int(req.params.id, 0, 1e9)), 'That person no longer exists.'), url = await makeLink(p.id);
    const note = `Hi ${p.name.split(' ')[0]}, here is your personal link to the ${req.s.church_name} community: ${url}`;
    page(req, res, 'Invite', h`<h1>Invite ${p.name}</h1><p>This link signs in as ${p.name}. Send it only to them. It works once, within 14 days.</p><section>${field('Personal link', input('x', url, 'readonly'))}
      <p class="actions"><button data-copy="${url}">Copy link</button>${p.phone && h`<a class="btn quiet" target="_blank" rel="noopener noreferrer" href="https://wa.me/${p.phone.slice(1)}?text=${encodeURIComponent(note)}">Send by WhatsApp</a>`}</p></section><p><a href="/people/${p.id}">Back to ${p.name}</a></p>`);
  });
  app.post('/people/:id/signout', admin, async (req, res) => {
    const id = int(req.params.id, 0, 1e9);
    await db.run('DELETE FROM member_sessions WHERE person_id=?', id); await db.run('DELETE FROM member_links WHERE person_id=?', id);
    go(res, `/people/${id}`, 'Signed out of the community on every phone.');
  });
  const accessOf = async (p) => {
    const n = (await db.get('SELECT count(*) AS n FROM member_sessions WHERE person_id=? AND expires>?', p.id, now())).n;
    return h`<section><h2>Community</h2><p>${n ? `Signed in on ${n} ${n === 1 ? 'device' : 'devices'}.` : 'Hasn’t joined yet.'}</p><div class="actions"><form method="post" action="/people/${p.id}/invite"><button class="quiet">Create personal link</button></form>${n > 0 && h`<form method="post" action="/people/${p.id}/signout" data-confirm="Sign ${p.name} out of the community?"><button class="link danger">Sign out everywhere</button></form>`}</div></section>`;
  };

  // These come first: /community/:id below would catch their addresses.
  const who = (req) => `who:${req.me.person_id ?? ''}|${req.me.user_id ?? ''}`;
  const { prayersOf } = prayerPages(app, { db, viewer, page, go, need, text, int, limit, who, when, now, linked });
  const { todayCard } = devotionalPages(app, { db, core, viewer, page, go, need, text, int, limit, who, when, now, linked, background });
  socialPages(app, { db, core, viewer, page, go, need, text, int, limit, who, now, background });
  const { attach } = mediaRoutes(app, { db, core, viewer, limit, who, int, now });
  myPledges(app, { db, viewer, page, go, need, int, now });

  // ---------- Posts ----------
  const SEE = '(x.group_id IS NULL OR x.group_id=ANY(?::int[]))';
  const mineOf = (me, x) => (me.person_id ? x.person_id === me.person_id : x.user_id === me.user_id);
  const LIST = `SELECT x.id,x.group_id,x.person_id,x.user_id,x.body,x.pinned,x.reported,x.created_at, x.photo IS NOT NULL AS has_photo, coalesce(p.name,u.name,'Former team member') AS author, u.id IS NOT NULL AS team, g.name AS grp,
    (SELECT count(*) FROM comments WHERE post_id=x.id) AS comments, (SELECT json_agg(json_build_object('id',id,'kind',kind,'poster',poster IS NOT NULL) ORDER BY id) FROM media WHERE post_id=x.id) AS media,
    ${reactSql('likes', 'post_id', 'x.id')}
    FROM posts x LEFT JOIN people p ON p.id=x.person_id LEFT JOIN users u ON u.id=x.user_id LEFT JOIN groups g ON g.id=x.group_id`;
  const list = (me, where, ...a) => db.all(`${LIST} WHERE ${SEE} AND ${where}`, me.person_id ?? 0, me.user_id ?? 0, me.groups.map((g) => g.id), ...a);
  const act = (url, label, { back = '', cls = 'link', ask = '' } = {}) => h`<form method="post" action="${url}"${ask && h` data-confirm="${ask}"`}><input type="hidden" name="back" value="${back}"><button class="${cls}">${label}</button></form>`;
  /** Admins look after everything; a group's owner looks after that group. */
  const modOf = (me, x) => me.admin || Boolean(me.groups.find((g) => g.id === x.group_id)?.mod);
  const gallery = (x) => { const m = x.media ?? [], photos = m.filter((f) => f.kind === 'photo'); return h`${photos.length > 0 && h`<div class="photos${photos.length > 1 && ' many'}">${photos.map((f) => h`<a href="/community/media/${f.id}" target="_blank"><img src="/community/media/${f.id}" alt="Photo posted by ${x.author}" loading="lazy"></a>`)}</div>`}
    ${m.filter((f) => f.kind === 'video').map((f) => h`<video controls playsinline preload="${f.poster ? 'none' : 'metadata'}"${f.poster && h` poster="/community/media/${f.id}/poster"`} src="/community/media/${f.id}" aria-label="Video posted by ${x.author}"></video>`)}`; };
  const shared = (body) => { const u = (body.match(/https?:\/\/[^\s<>"]+/g) ?? []).find(embedOf); return u && video(u, 'Play video'); };
  const byline = (req, x) => h`<p class="by"><b>${x.author}</b>${x.team && h` <span class="tag">Church team</span>`}<span class="muted">${x.grp && `${x.grp}, `}${when(req, x.created_at)}</span></p>`;
  const card = (req, x, back, open = false) => h`<article class="post" id="p${x.id}">${x.pinned === 1 && h`<p class="muted">Pinned</p>`}${byline(req, x)}
    ${x.body && h`<p class="pre">${linked(x.body)}</p>${shared(x.body)}`}${gallery(x)}${x.has_photo && h`<img src="/community/${x.id}/photo" alt="Photo posted by ${x.author}" loading="lazy">`}
    <div class="actions">${reactions(`/community/${x.id}/like`, x, back)}${!open && h`<a href="/community/${x.id}">${x.comments ? `${x.comments} ${x.comments === 1 ? 'comment' : 'comments'}` : 'Comment'}</a>`}
    ${open && [modOf(req.me, x) && act(`/community/${x.id}/pin`, x.pinned ? 'Unpin' : 'Pin to top', { back }), !mineOf(req.me, x) && !req.me.admin && act(`/community/${x.id}/report`, 'Report', { back, ask: 'Tell the church team about this post?' }),
      req.me.admin && x.reported === 1 && act(`/community/${x.id}/clear`, 'Dismiss report', { back }), (mineOf(req.me, x) || modOf(req.me, x)) && act(`/community/${x.id}/delete`, 'Delete', { cls: 'link danger', ask: 'Delete this post and its comments?' })]}</div></article>`;

  app.get('/community', viewer, async (req, res) => {
    const me = req.me, group = me.groups.find((g) => String(g.id) === req.query.group), reported = me.admin && req.query.show === 'reported', before = int(req.query.before, 0, 2147483647, 0);
    const where = reported ? '(x.reported=1 OR EXISTS(SELECT 1 FROM comments WHERE post_id=x.id AND reported=1))' : group ? 'x.group_id=?::int' : 'true', args = reported || !group ? [] : [group.id];
    const rows = await list(me, `${where} AND ${reported ? 'true' : group ? 'x.pinned=0' : '(x.pinned=0 OR x.group_id IS NOT NULL)'} AND (?::int=0 OR x.id<?::int) ORDER BY x.id DESC LIMIT ${SHOW + 1}`, ...args, before, before);
    const pinned = before || reported ? [] : await list(me, `${where} AND x.pinned=1${group ? '' : ' AND x.group_id IS NULL'} ORDER BY x.id DESC LIMIT 5`, ...args);
    const waiting = me.admin ? (await db.get('SELECT (SELECT count(*) FROM posts WHERE reported=1)+(SELECT count(*) FROM comments WHERE reported=1) AS n')).n : 0;
    const here = `/community${group ? `?group=${group.id}` : reported ? '?show=reported' : ''}`, tab = (url, name, on) => h`<a href="${url}"${on && raw(' aria-current="page"')}>${name}</a>`;
    page(req, res, 'Community', h`<div class="feed"><h1>Community</h1>${areas(req, 'Community')}${!before && !reported && !group && await todayCard(req)}<nav class="tabs" aria-label="Groups">${tab('/community', 'All', !group && !reported)}${me.groups.map((g) => tab(`/community?group=${g.id}`, g.name, group === g))}${me.admin && tab('/community?show=reported', `Reported (${waiting})`, reported)}</nav>${group && !before && h`<p class="actions"><a href="/community/groups/${group.id}">About ${group.name} and its members</a></p>`}
      ${!reported && !before && h`<section><form method="post" action="/community">${field('Share something', h`<textarea name="body" rows="3" maxlength="5000" placeholder="News, a thank-you, a testimony"></textarea>`)}${emojiKeys}
        ${field('Who can see it', select('group', [['', 'Whole church'], ...me.groups.map((g) => [g.id, g.name])], group?.id))}${field('Photos or videos (optional)', h`<input type="file" accept="image/*,video/*" multiple data-media="${MAX_FILES}">`, `Up to ${MAX_FILES} at a time. Videos can be up to 30 seconds. For a longer one, put its YouTube link in your text and it plays here.`)}<input type="hidden" name="media"><div class="uploads" role="status"></div><button>Post</button></form></section>`}
      ${[...pinned, ...rows.slice(0, SHOW)].map((x) => card(req, x, `${here}#p${x.id}`))}${!pinned.length && !rows.length && h`<p class="empty">${reported ? 'Nothing has been reported.' : 'No posts yet. Write the first one.'}</p>`}
      ${rows.length > SHOW && h`<p><a class="btn quiet" href="${here}${here.includes('?') ? '&' : '?'}before=${rows[SHOW - 1].id}">Older posts</a></p>`}</div>`);
  });
  app.post('/community', viewer, limit(30, 60, who), async (req, res) => {
    const me = req.me, body = text(req.body.body, 5000), group = text(req.body.group) ? need(me.groups.find((g) => String(g.id) === req.body.group), 'You’re not in that group.') : null;
    const media = [...new Set(text(req.body.media).split(',').filter((x) => /^\d{1,9}$/.test(x)).map(Number))];
    need(media.length <= MAX_FILES, `Add up to ${MAX_FILES} photos or videos at a time.`); need(body || media.length > 0, 'Write something, or add a photo or video.');
    await db.tx(async () => {
      const { id } = await db.get('INSERT INTO posts(group_id,person_id,user_id,body,created_at) VALUES(?,?,?,?,?) RETURNING id', group?.id ?? null, me.person_id, me.user_id, body, now());
      if (media.length) need(await attach(req, id, media) === media.length, 'A photo or video didn’t upload completely. Add it again.');
    });
    go(res, group ? `/community?group=${group.id}` : '/community', 'Posted.');
  });
  const post = async (req, res, next) => { [req.post] = await list(req.me, 'x.id=?::int', int(req.params.id, 0, 1e9)); req.post ? next() : res.status(404).send('This post is no longer available.'); };
  const back = (req) => (/^\/community(\/\d+)?(\?[a-z]+=[a-z0-9]+)?(#p\d+)?$/.test(req.body.back) ? req.body.back : `/community/${req.post.id}`);
  app.get('/community/:id', viewer, post, async (req, res) => {
    const x = req.post, me = req.me, here = `/community/${x.id}`;
    const all = await db.all(`SELECT c.*, coalesce(p.name,u.name,'Former team member') AS author, u.id IS NOT NULL AS team, ${reactSql('comment_likes', 'comment_id', 'c.id')} FROM comments c LEFT JOIN people p ON p.id=c.person_id LEFT JOIN users u ON u.id=c.user_id WHERE c.post_id=? ORDER BY c.id LIMIT 500`, me.person_id ?? 0, me.user_id ?? 0, x.id);
    page(req, res, 'Post', h`<div class="feed"><p><a href="/community">Back to community</a></p>${me.admin && x.reported === 1 && h`<p class="error">A member reported this post.</p>`}${card(req, x, here, true)}
      <section><h2>${all.length} ${all.length === 1 ? 'comment' : 'comments'}</h2>${all.map((c) => h`<div class="comment" id="c${c.id}">${byline(req, c)}<p class="pre">${linked(c.body)}</p>${me.admin && c.reported === 1 && h`<p class="error">A member reported this comment.</p>`}<div class="actions">${reactions(`${here}/comments/${c.id}/like`, c)}
        ${!mineOf(me, c) && !me.admin && act(`${here}/comments/${c.id}/report`, 'Report', { ask: 'Tell the church team about this comment?' })}${me.admin && c.reported === 1 && act(`${here}/comments/${c.id}/clear`, 'Dismiss report')}${(mineOf(me, c) || modOf(me, x)) && act(`${here}/comments/${c.id}/delete`, 'Delete', { cls: 'link danger', ask: 'Delete this comment?' })}</div></div>`)}
      <form method="post" action="${here}/comments">${field('Add a comment', h`<textarea name="body" rows="2" required maxlength="2000"></textarea>`)}${emojiKeys}<button>Comment</button></form></section></div>`);
  });
  app.get('/community/:id/photo', viewer, post, async (req, res) => {
    const { photo } = await db.get('SELECT photo FROM posts WHERE id=?', req.post.id);
    photo ? res.set('Cache-Control', 'private, max-age=86400').type('image/jpeg').send(Buffer.from(photo)) : res.status(404).end();
  });
  app.post('/community/:id/like', viewer, post, async (req, res) => {
    await react(db, 'likes', 'post_id', req.post.id, req.me, req.body.emoji);
    res.redirect(303, back(req));
  });
  app.post('/community/:id/comments', viewer, limit(60, 60, who), post, async (req, res) => {
    await db.run('INSERT INTO comments(post_id,person_id,user_id,body,created_at) VALUES(?,?,?,?,?)', req.post.id, req.me.person_id, req.me.user_id, need(text(req.body.body, 2000), 'Write a comment.'), now());
    go(res, `/community/${req.post.id}`);
  });
  const boss = (req, res, next) => (req.me.admin ? next() : res.status(403).send('Only admins can do this.'));
  const own = (get) => (req, res, next) => (modOf(req.me, req.post) || mineOf(req.me, get(req)) ? next() : res.status(403).send('You can only delete what you wrote.'));
  const mods = (req, res, next) => (modOf(req.me, req.post) ? next() : res.status(403).send('Only admins and the group’s owner can do this.'));
  app.post('/community/:id/pin', viewer, post, mods, async (req, res) => { await db.run('UPDATE posts SET pinned=1-pinned WHERE id=?', req.post.id); go(res, back(req), 'Updated.'); });
  app.post('/community/:id/report', viewer, post, async (req, res) => { await db.run('UPDATE posts SET reported=1 WHERE id=?', req.post.id); go(res, back(req), 'Thank you. The church team will look at it.'); });
  app.post('/community/:id/clear', viewer, post, boss, async (req, res) => { await db.run('UPDATE posts SET reported=0 WHERE id=?', req.post.id); go(res, back(req), 'Report dismissed.'); });
  app.post('/community/:id/delete', viewer, post, own((r) => r.post), async (req, res) => { await dropMedia(db, 'id=?', req.post.id); await db.run('DELETE FROM posts WHERE id=?', req.post.id); background(core.tick()); go(res, '/community', 'Post deleted.'); });
  const comment = async (req, res, next) => { req.comment = await db.get('SELECT * FROM comments WHERE id=? AND post_id=?', int(req.params.comment, 0, 1e9), req.post.id); req.comment ? next() : res.status(404).send('Not found.'); };
  const mark = (v, msg) => async (req, res) => { await db.run('UPDATE comments SET reported=? WHERE id=?', v, req.comment.id); go(res, `/community/${req.post.id}`, msg); };
  app.post('/community/:id/comments/:comment/like', viewer, post, comment, async (req, res) => { await react(db, 'comment_likes', 'comment_id', req.comment.id, req.me, req.body.emoji); res.redirect(303, `/community/${req.post.id}#c${req.comment.id}`); });
  app.post('/community/:id/comments/:comment/report', viewer, post, comment, mark(1, 'Thank you. The church team will look at it.'));
  app.post('/community/:id/comments/:comment/clear', viewer, post, boss, comment, mark(0, 'Report dismissed.'));
  app.post('/community/:id/comments/:comment/delete', viewer, post, comment, own((r) => r.comment), async (req, res) => { await db.run('DELETE FROM comments WHERE id=?', req.comment.id); go(res, `/community/${req.post.id}`, 'Comment deleted.'); });

  return { accessOf, prayersOf };
}
