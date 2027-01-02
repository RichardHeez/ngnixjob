import { dropMedia } from './media.js';
import { JOINING } from './social-pages.js';
import QRCode from 'qrcode';
import { h, raw, localMs } from './lib.js';
import { field, input, select, table } from './views.js';
import { parseDay } from './giving.js';
import { personPicker } from './picker.js';

const KINDS = [['cell', 'Cell group'], ['group', 'Other group']];
const area = (name, value, rows, max, attrs = '') => h`<textarea name="${name}" rows="${rows}" maxlength="${max}" ${raw(attrs)}>${raw('\n')}${value}</textarea>`;
export const ids = (v) => [].concat(v ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 1e9);

/** Roles, groups, cell meetings and teachings. */
export function groupPages(app, { db, core, only, page, go, need, text, int }) {
  const admin = only('admin'), staff = only('admin', 'leader');
  const isAdmin = (req) => req.user.role === 'admin';
  const { names, personField, personOf } = personPicker(db, { need, text });
  const today = (req) => new Date(localMs(core.now(), req.s.timezone)).toISOString().slice(0, 10);
  const showDay = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(Date.parse(d));
  const num = (req, k = 'id') => int(req.params[k], 0, 1e9);
  const personLink = (req, p) => (isAdmin(req) ? h`<a href="/people/${p.id}">${p.name}</a>` : p.name);
  const load = (sql) => async (req, res, next) => { req.row = await db.get(sql, num(req)); req.row ? next() : res.status(404).send('Not found.'); };

  // ---------- Roles and responsibilities ----------
  const role = load('SELECT * FROM church_roles WHERE id=?');
  const readRole = async (req) => {
    const name = need(text(req.body.name, 80), 'Enter a name.');
    need(!await db.get('SELECT 1 FROM church_roles WHERE lower(name)=lower(?) AND id<>?', name, num(req)), 'That role already exists.');
    return [name, text(req.body.duties, 3000)];
  };
  const roleFields = (r = { name: '', duties: '' }) => [field('Role', input('name', r.name, 'required maxlength="80" placeholder="Usher"')), field('Responsibilities', area('duties', r.duties, 5, 3000), 'What anyone with this role takes care of.')];
  app.get('/settings/roles', admin, async (req, res) => {
    const roles = await db.all(`SELECT r.*, (SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM person_roles x JOIN people p ON p.id=x.person_id WHERE x.role_id=r.id) AS who FROM church_roles r ORDER BY lower(name)`);
    page(req, res, 'Roles and responsibilities', h`<h1>Roles and responsibilities</h1><p>What people do in your church. This doesn’t change what an account can open. Set that under Team in <a href="/settings">Settings</a>.</p>
      <section>${table(['Role', 'Responsibilities', 'People'], roles.map((r) => [h`<a href="/settings/roles/${r.id}">${r.name}</a>`, h`<span class="pre">${r.duties || '–'}</span>`, r.who ?? 'Nobody yet']), 'No roles yet. Add the first one below.')}</section>
      <section><h2>Add a role</h2><form method="post" class="narrow">${roleFields()}<button>Add role</button></form></section>`);
  });
  app.post('/settings/roles', admin, async (req, res) => go(res, `/settings/roles/${(await db.get('INSERT INTO church_roles(name,duties) VALUES(?,?) RETURNING id', ...await readRole(req))).id}`, 'Role added. Now choose who has it.'));
  app.get('/settings/roles/:id', admin, role, async (req, res) => {
    const r = req.row, { list } = await names();
    const who = await db.all('SELECT p.id,p.name,x.duties FROM person_roles x JOIN people p ON p.id=x.person_id WHERE x.role_id=? ORDER BY lower(p.name)', r.id);
    page(req, res, r.name, h`<h1>${r.name}</h1><div class="cols"><section><h2>Role</h2><form method="post">${roleFields(r)}<button>Save</button></form>
      <form method="post" action="/settings/roles/${r.id}/delete" data-confirm="Delete this role? The people are kept."><button class="link danger">Delete role</button></form></section>
      <section><h2>People with this role</h2>${table(['Name', 'Own responsibilities', ''], who.map((p) => [personLink(req, p), h`<span class="pre">${p.duties || '–'}</span>`, unassign(r.id, p.id, `/settings/roles/${r.id}`)]), 'Nobody yet.')}
        ${list}<form method="post" action="/settings/roles/${r.id}/people">${personField()}${field('Own responsibilities (optional)', area('duties', '', 2, 1000), 'Anything this person does besides the role’s usual responsibilities.')}<button>Give role</button></form></section></div>`);
  });
  app.post('/settings/roles/:id', admin, role, async (req, res) => { await db.run('UPDATE church_roles SET name=?, duties=? WHERE id=?', ...await readRole(req), req.row.id); go(res, `/settings/roles/${req.row.id}`, 'Saved.'); });
  app.post('/settings/roles/:id/delete', admin, role, async (req, res) => { await db.run('DELETE FROM church_roles WHERE id=?', req.row.id); go(res, '/settings/roles', 'Role deleted.'); });
  const assign = (roleId, personId, req) => db.run('INSERT INTO person_roles VALUES(?,?,?) ON CONFLICT(role_id,person_id) DO UPDATE SET duties=excluded.duties', roleId, personId, text(req.body.duties, 1000));
  const unassign = (roleId, personId, back) => h`<form method="post" action="/settings/roles/${roleId}/people/${personId}/delete"><input type="hidden" name="back" value="${back}"><button class="link danger">Remove</button></form>`;
  app.post('/settings/roles/:id/people', admin, role, async (req, res) => { const p = need(await personOf(req), 'Choose a person.'); await assign(req.row.id, p.id, req); go(res, `/settings/roles/${req.row.id}`, `${p.name} now has this role.`); });
  app.post('/settings/roles/:id/people/:person/delete', admin, async (req, res) => {
    await db.run('DELETE FROM person_roles WHERE role_id=? AND person_id=?', num(req), num(req, 'person'));
    go(res, req.body.back === `/people/${num(req, 'person')}` ? req.body.back : `/settings/roles/${num(req)}`, 'Role removed.');
  });
  app.post('/people/:id/roles', admin, async (req, res) => {
    const p = need(await db.get('SELECT id FROM people WHERE id=?', num(req)), 'That person no longer exists.');
    const r = need(await db.get('SELECT id FROM church_roles WHERE id=?', int(req.body.role, 0, 1e9)), 'Choose a role.');
    await assign(r.id, p.id, req); go(res, `/people/${p.id}`, 'Role saved.');
  });
  /** The roles block on a person's own page. */
  async function rolesOf(p) {
    const all = await db.all('SELECT r.*, x.person_id IS NOT NULL AS has, x.duties AS own FROM church_roles r LEFT JOIN person_roles x ON x.role_id=r.id AND x.person_id=? ORDER BY lower(name)', p.id);
    const free = all.filter((r) => !r.has);
    return h`<section><h2>Roles and responsibilities</h2>${table(['Role', 'Responsibilities', ''], all.filter((r) => r.has).map((r) => [h`<a href="/settings/roles/${r.id}">${r.name}</a>`, h`<span class="pre">${[r.duties, r.own].filter(Boolean).join('\n') || '–'}</span>`, unassign(r.id, p.id, `/people/${p.id}`)]), 'No roles yet.')}
      ${free.length ? h`<form method="post" action="/people/${p.id}/roles">${field('Give a role', select('role', free.map((r) => [r.id, r.name])))}${field('Own responsibilities (optional)', area('duties', '', 2, 1000))}<button class="quiet">Give role</button></form>` : !all.length && h`<p><a href="/settings/roles">Add your church’s roles</a></p>`}</section>`;
  }

  // ---------- Teachings ----------
  const teaching = load('SELECT * FROM teachings WHERE id=?');
  const readTeaching = (req) => [need(text(req.body.title, 150), 'Enter a title.'), text(req.body.scripture, 200), need(parseDay(req.body.day), 'Choose a date.'), need(text(req.body.body, 20000), 'Write the teaching.')];
  const teachingForm = (t) => h`<form method="post">${field('Title', input('title', t.title, 'required maxlength="150"'))}${field('Bible passage', input('scripture', t.scripture, 'maxlength="200" placeholder="John 15:1-8"'))}
    ${field('For the week of', input('day', t.day, 'type="date" required'))}${field('Teaching', area('body', t.body, 16, 20000, 'required'), 'Include questions to discuss, if you like.')}<button>Save teaching</button></form>`;
  app.get('/groups/teachings', staff, async (req, res) => {
    const rows = await db.all('SELECT id,title,scripture,day,(SELECT count(*) FROM meetings WHERE teaching_id=t.id) AS used FROM teachings t ORDER BY day DESC, id DESC LIMIT 200');
    page(req, res, 'Teachings', h`<div class="head"><h1>Teachings</h1>${isAdmin(req) && h`<a class="btn" href="/groups/teachings/new">Add teaching</a>`}</div><p>Everyone who manages a group can read these.</p>
      ${table(['Week of', 'Teaching', 'Bible passage', 'Meetings using it'], rows.map((t) => [showDay(t.day), h`<a href="/groups/teachings/${t.id}">${t.title}</a>`, t.scripture || '–', t.used]), 'No teachings yet.')}`);
  });
  app.get('/groups/teachings/new', admin, (req, res) => page(req, res, 'Add teaching', h`<h1>Add teaching</h1>${teachingForm({ title: '', scripture: '', day: today(req), body: '' })}`));
  app.post('/groups/teachings/new', admin, async (req, res) => go(res, `/groups/teachings/${(await db.get('INSERT INTO teachings(title,scripture,day,body) VALUES(?,?,?,?) RETURNING id', ...readTeaching(req))).id}`, 'Teaching saved.'));
  app.get('/groups/teachings/:id', staff, teaching, (req, res) => {
    const t = req.row;
    page(req, res, t.title, h`<div class="head"><div><h1>${t.title}</h1><p>${t.scripture && `${t.scripture}, `}week of ${showDay(t.day)}</p></div><button class="noprint" data-print>Print</button></div><section class="pre">${t.body}</section>
      ${isAdmin(req) && h`<details class="noprint"><summary>Edit teaching</summary>${teachingForm(t)}<form method="post" action="/groups/teachings/${t.id}/delete" data-confirm="Delete this teaching? Meeting notes are kept."><button class="link danger">Delete teaching</button></form></details>`}`);
  });
  app.post('/groups/teachings/:id', admin, teaching, async (req, res) => { await db.run('UPDATE teachings SET title=?,scripture=?,day=?,body=? WHERE id=?', ...readTeaching(req), req.row.id); go(res, `/groups/teachings/${req.row.id}`, 'Saved.'); });
  app.post('/groups/teachings/:id/delete', admin, teaching, async (req, res) => { await db.run('DELETE FROM teachings WHERE id=?', req.row.id); go(res, '/groups/teachings', 'Teaching deleted.'); });

  // ---------- Groups ----------
  // Leaders reach only the groups their account manages.
  const mine = async (req, res, next) => {
    req.group = await db.get('SELECT g.*, p.name AS head, p.phone AS head_phone FROM groups g LEFT JOIN people p ON p.id=g.head_id WHERE g.id=? AND (?=1 OR g.leader_id=?)', num(req), isAdmin(req) ? 1 : 0, req.user.id);
    req.group ? next() : res.status(404).send('Not found.');
  };
  const PRESENT = '(SELECT count(*) FROM meeting_people WHERE meeting_id=m.id)+m.extra';
  const groupFields = async (g) => [field('Name', input('name', g.name, 'required maxlength="80"')), field('Type', select('kind', KINDS, g.kind)),
    personField(g.head ? `${g.head} #${g.head_id}` : '', 'Group head', 'Choose from your people.'),
    field('Account that manages it', select('leader_id', [['', 'Admins only'], ...(await db.all(`SELECT id,name FROM users WHERE role<>'treasurer' ORDER BY name`)).map((u) => [u.id, u.name])], g.leader_id), 'Usually the head’s own account. It can see members’ names and phone numbers, record meetings, and gets their follow-ups.'),
    field('When it meets', input('meets', g.meets, 'maxlength="100" placeholder="Wednesdays at 19:30"')), field('Where', input('place', g.place, 'maxlength="150"')),
    field('What it is about', h`<textarea name="about" rows="2" maxlength="500">${g.about}</textarea>`, 'Shown in the community.'), field('How members join', select('joining', JOINING, g.joining ?? 0))];
  const readGroup = async (req) => {
    const b = req.body, name = need(text(b.name, 80).replaceAll(';', ','), 'Enter a name.');
    need(!await db.get('SELECT 1 FROM groups WHERE lower(name)=lower(?) AND id<>?', name, num(req)), 'That group already exists.');
    const user = await db.get(`SELECT id FROM users WHERE id=? AND role<>'treasurer'`, int(b.leader_id, 0, 1e9));
    return [name, b.kind === 'cell' ? 'cell' : 'group', (await personOf(req))?.id ?? null, user?.id ?? null, text(b.meets, 100), text(b.place, 150), text(b.about, 500), int(b.joining, 0, 2, 0)];
  };
  // The head is always a member too.
  const join = (groupId, personId) => personId && db.run('INSERT INTO group_members VALUES(?,?) ON CONFLICT DO NOTHING', groupId, personId);
  app.get('/groups', staff, async (req, res) => {
    const rows = await db.all(`SELECT g.*, p.name AS head, (SELECT count(*) FROM group_members WHERE group_id=g.id) AS n, l.day, l.present
      FROM groups g LEFT JOIN people p ON p.id=g.head_id LEFT JOIN LATERAL (SELECT m.day, ${PRESENT} AS present FROM meetings m WHERE m.group_id=g.id ORDER BY m.day DESC LIMIT 1) l ON true
      WHERE ?=1 OR g.leader_id=? ORDER BY lower(g.name)`, isAdmin(req) ? 1 : 0, req.user.id);
    const show = (kind, empty) => table(['Name', 'Head', 'Members', 'Meets', 'Last meeting', 'Were there'], rows.filter((g) => g.kind === kind).map((g) => [h`<a href="/groups/${g.id}">${g.name}</a>`, g.head ?? '–', g.n, [g.meets, g.place].filter(Boolean).join(', ') || '–', g.day ? showDay(g.day) : 'None yet', g.present ?? '–']), empty);
    page(req, res, 'Groups', h`<div class="head"><h1>Groups</h1><div class="actions"><a class="btn quiet" href="/groups/teachings">Teachings</a>${isAdmin(req) && h`<a class="btn" href="/groups/new">Add group</a>`}</div></div>
      <section><h2>Cell groups</h2>${show('cell', isAdmin(req) ? 'No cell groups yet.' : 'You don’t manage a cell group yet. Ask an admin.')}</section><section><h2>Other groups</h2>${show('group', 'None yet.')}</section>`);
  });
  app.get('/groups/new', admin, async (req, res) => page(req, res, 'Add group', h`<h1>Add group</h1>${(await names()).list}<form method="post" class="narrow">${await groupFields({ name: '', kind: 'cell', meets: '', place: '' })}<button>Add group</button></form>`));
  app.post('/groups/new', admin, async (req, res) => {
    const g = await readGroup(req);
    const id = await db.tx(async () => { const made = await db.get('INSERT INTO groups(name,kind,head_id,leader_id,meets,place,about,joining) VALUES(?,?,?,?,?,?,?,?) RETURNING id', ...g); await join(made.id, g[2]); return made.id; });
    go(res, `/groups/${id}`, 'Group added. Now add its members.');
  });
  const teachingOptions = async () => [['', 'None'], ...(await db.all('SELECT id,title,day FROM teachings ORDER BY day DESC, id DESC LIMIT 100')).map((t) => [t.id, `${t.title} (${showDay(t.day)})`])];
  app.get('/groups/:id', staff, mine, async (req, res) => {
    const g = req.group, a = isAdmin(req);
    const members = await db.all(`SELECT p.id,p.name,p.phone,(SELECT max(m.day) FROM meeting_people x JOIN meetings m ON m.id=x.meeting_id WHERE x.person_id=p.id AND m.group_id=?) AS last FROM group_members gm JOIN people p ON p.id=gm.person_id WHERE gm.group_id=? ORDER BY lower(p.name)`, g.id, g.id);
    const past = await db.all(`SELECT m.*, t.title, ${PRESENT} AS present FROM meetings m LEFT JOIN teachings t ON t.id=m.teaching_id WHERE m.group_id=? ORDER BY m.day DESC LIMIT 60`, g.id);
    const now = await db.get('SELECT id FROM teachings WHERE day<=? ORDER BY day DESC, id DESC LIMIT 1', today(req));
    page(req, res, g.name, h`<div class="head"><div><h1>${g.name}</h1><p>${g.head ? `Led by ${g.head}` : 'No head yet'}${[g.meets, g.place].filter(Boolean).map((x) => `, ${x}`).join('')}</p></div>${a && h`<a class="btn quiet" href="/messages/new?audience=group:${g.id}">Message group</a>`}</div>
      <section><h2>Meetings</h2><form method="post" action="/groups/${g.id}/meetings" class="row">${field('Date', input('day', today(req), `type="date" max="${today(req)}" required`))}${field('Teaching', select('teaching', await teachingOptions(), g.kind === 'cell' ? now?.id : ''))}<button>Open meeting</button></form>
        ${table(['Date', 'Teaching', 'Were there', 'Notes'], past.map((m) => [h`<a href="/groups/${g.id}/meetings/${m.id}">${showDay(m.day)}</a>`, m.title ?? '–', m.present, m.notes ? `${m.notes.slice(0, 80)}${m.notes.length > 80 ? '…' : ''}` : '–']), 'Open a meeting to let people check in and to write notes.')}</section>
      <section><h2>${members.length} ${members.length === 1 ? 'member' : 'members'}</h2>${table(['Name', 'Phone', 'Last at a meeting', ...(a ? [''] : [])], members.map((p) => [h`${personLink(req, p)}${p.id === g.head_id && h` <span class="tag">Head</span>`}`, p.phone ? h`<a href="tel:${p.phone}">${p.phone}</a>` : '–', p.last ? showDay(p.last) : 'Not yet',
        ...(a ? [h`<form method="post" action="/groups/${g.id}/members/${p.id}/delete"><button class="link danger">Remove</button></form>`] : [])]), 'No members yet.')}
        ${a && h`${(await names()).list}<form method="post" action="/groups/${g.id}/members" class="row">${personField('', 'Add a member')}<button>Add</button></form>`}</section>
      ${a && h`<details><summary>Edit group</summary><section><form method="post" class="narrow">${await groupFields(g)}<button>Save group</button></form>
        <form method="post" action="/groups/${g.id}/delete" data-confirm="Delete ${g.name}, with all its meetings and notes? Its people are kept."><button class="link danger">Delete group</button></form></section></details>`}`);
  });
  app.post('/groups/:id', admin, mine, async (req, res) => {
    const g = await readGroup(req);
    await db.tx(async () => { await db.run('UPDATE groups SET name=?,kind=?,head_id=?,leader_id=?,meets=?,place=?,about=?,joining=? WHERE id=?', ...g, req.group.id); await join(req.group.id, g[2]); });
    go(res, `/groups/${req.group.id}`, 'Saved.');
  });
  app.post('/groups/:id/delete', admin, mine, async (req, res) => { await dropMedia(db, 'group_id=?', req.group.id); await db.run('DELETE FROM groups WHERE id=?', req.group.id); go(res, '/groups', 'Group deleted.'); });
  app.post('/groups/:id/members', admin, mine, async (req, res) => { const p = need(await personOf(req), 'Choose a person.'); await join(req.group.id, p.id); go(res, `/groups/${req.group.id}`, `${p.name} added.`); });
  app.post('/groups/:id/members/:person/delete', admin, mine, async (req, res) => {
    need(num(req, 'person') !== req.group.head_id, 'This person is the group head. Choose another head first.');
    await db.run('DELETE FROM group_members WHERE group_id=? AND person_id=?', req.group.id, num(req, 'person')); go(res, `/groups/${req.group.id}`, 'Removed from the group.');
  });

  // ---------- Meetings ----------
  const teachingId = async (req) => (await db.get('SELECT id FROM teachings WHERE id=?', int(req.body.teaching, 0, 1e9)))?.id ?? null;
  app.post('/groups/:id/meetings', staff, mine, async (req, res) => {
    const day = need(parseDay(req.body.day), 'Choose a date.'); need(day <= today(req), 'Choose today or an earlier date.');
    await db.run('INSERT INTO meetings(group_id,day,teaching_id) VALUES(?,?,?) ON CONFLICT(group_id,day) DO NOTHING', req.group.id, day, await teachingId(req));
    go(res, `/groups/${req.group.id}/meetings/${(await db.get('SELECT id FROM meetings WHERE group_id=? AND day=?', req.group.id, day)).id}`);
  });
  const meeting = async (req, res, next) => { req.row = await db.get('SELECT m.*, t.title FROM meetings m LEFT JOIN teachings t ON t.id=m.teaching_id WHERE m.id=? AND m.group_id=?', num(req, 'meeting'), req.group.id); req.row ? next() : res.status(404).send('Not found.'); };
  app.get('/groups/:id/meetings/:meeting', staff, mine, meeting, async (req, res) => {
    const g = req.group, m = req.row, url = `${core.baseUrl}/checkin`, open = m.day === today(req);
    const people = await db.all(`SELECT p.id, p.name, gm.person_id IS NOT NULL AS member, mp.person_id IS NOT NULL AS here FROM people p
      LEFT JOIN group_members gm ON gm.person_id=p.id AND gm.group_id=? LEFT JOIN meeting_people mp ON mp.person_id=p.id AND mp.meeting_id=?
      WHERE gm.person_id IS NOT NULL OR mp.person_id IS NOT NULL ORDER BY lower(p.name)`, g.id, m.id);
    const here = people.filter((p) => p.here);
    page(req, res, `${g.name}, ${showDay(m.day)}`, h`<div class="head"><div><p><a href="/groups/${g.id}">${g.name}</a></p><h1>${showDay(m.day)}</h1><p>${here.length + m.extra} here${m.title && h`, teaching: <a href="/groups/teachings/${m.teaching_id}">${m.title}</a>`}</p></div></div>
      <div class="cols"><section><h2>Meeting</h2><form method="post"><input type="hidden" name="shown" value="${here.map((p) => p.id).join(',')}">
        <fieldset><legend>Church service</legend>${people.map((p) => h`<label class="check"><input type="checkbox" name="here" value="${p.id}"${p.here && raw(' checked')}><span>${p.name}${!p.member && h` <span class="tag">Visitor</span>`}</span></label>`)}${!people.length && h`<p class="empty">No members yet.</p>`}</fieldset>
        ${field('Others who didn’t check in', input('extra', m.extra, 'type="number" min="0" max="500" inputmode="numeric"'), 'Children, for example.')}${field('Teaching', select('teaching', await teachingOptions(), m.teaching_id))}
        ${field('Notes', area('notes', m.notes, 8, 10000, 'placeholder="What you discussed, prayer points, next steps"'), 'The account that manages this group and all admins can read these.')}<button>Save meeting</button></form>
        <form method="post" action="/groups/${g.id}/meetings/${m.id}/delete" data-confirm="Delete this meeting, with its attendance and notes?"><button class="link danger">Delete meeting</button></form></section>
      <section><h2>Check-in</h2>${open ? h`<p>Check-in is open today. People scan the church’s general QR code, confirm their phone number, and appear here.</p><div class="qr">${raw(await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }))}</div><p class="actions"><button class="quiet" data-copy="${url}">Copy link</button><a class="btn quiet" href="/groups/${g.id}/meetings/${m.id}">Refresh list</a></p>` : h`<p>Phone check-in was open on the day itself. You can still tick names.</p>`}</section></div>`);
  });
  app.post('/groups/:id/meetings/:meeting', staff, mine, meeting, async (req, res) => {
    const m = req.row, here = ids(req.body.here);
    // Only names that were ticked on screen can be unticked, so check-ins that arrived meanwhile stay.
    const gone = ids(text(req.body.shown, 10000).split(',')).filter((x) => !here.includes(x));
    await db.tx(async () => {
      await db.run('UPDATE meetings SET extra=?, teaching_id=?, notes=? WHERE id=?', int(req.body.extra, 0, 500), await teachingId(req), text(req.body.notes, 10000), m.id);
      await db.run('DELETE FROM meeting_people WHERE meeting_id=? AND person_id=ANY(?::int[])', m.id, gone);
      await db.run('INSERT INTO meeting_people SELECT ?::int, person_id FROM group_members WHERE group_id=? AND person_id=ANY(?::int[]) ON CONFLICT DO NOTHING', m.id, req.group.id, here);
    });
    go(res, `/groups/${req.group.id}/meetings/${m.id}`, 'Meeting saved.');
  });
  app.post('/groups/:id/meetings/:meeting/delete', staff, mine, meeting, async (req, res) => { await db.run('DELETE FROM meetings WHERE id=?', req.row.id); go(res, `/groups/${req.group.id}`, 'Meeting deleted.'); });

  return { rolesOf, meetingsOf: async (p) => table(['Group', 'Date'], (await db.all('SELECT g.name, m.day FROM meeting_people x JOIN meetings m ON m.id=x.meeting_id JOIN groups g ON g.id=m.group_id WHERE x.person_id=? ORDER BY m.day DESC LIMIT 12', p.id)).map((x) => [x.name, showDay(x.day)]), 'No group meetings yet.') };
}
