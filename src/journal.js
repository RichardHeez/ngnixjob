import { createCipheriv, createDecipheriv, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { h, raw, sha } from './lib.js';
import { field, input } from './views.js';

const stretch = (pw, salt) => promisify(scrypt)(pw, Buffer.from(salt, 'base64url'), 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 2 ** 26 });
/** Encrypts text. `owner` is bound in, so an entry moved to someone else's journal can't be opened there. */
function seal(key, owner, words) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(owner));
  return Buffer.concat([iv, c.update(words, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url');
}
/** Throws if the key, the owner or the text is not the original one. */
function open(key, owner, sealed) {
  const b = Buffer.from(sealed, 'base64url'), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)).setAAD(Buffer.from(owner)).setAuthTag(b.subarray(-16));
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8');
}

/**
 * Everyone's private journal. Being signed in is not enough to read it, because an admin can make a sign-in link for anyone:
 * it also needs the writer's journal password. The key it opens is kept only in a cookie on the writer's own device.
 */
export function journalPages(app, { db, viewer, page, go, need, text, int, limit, frame, today, dayText, secure, one, markRead }) {
  const me = (req) => [req.me.person_id ?? 0, req.me.user_id ?? 0], ME = 'coalesce(person_id,0)=? AND coalesce(user_id,0)=?';
  const owner = (req) => me(req).join('|'), HOME = '/community/journal';
  const area = (name, rows, value = '') => h`<textarea name="${name}" rows="${rows}" maxlength="5000">${raw('\n')}${value}</textarea>`;
  const remember = (res, key) => res.cookie('jk', key.toString('base64url'), { httpOnly: true, sameSite: 'lax', secure, path: '/community', maxAge: 180 * 864e5 });
  const back = (req) => { const id = int(req.body.devotional, 0, 1e9); return id ? `/community/devotionals/${id}#journal` : HOME; };

  /** `locked` is false with the key, 'new' before a password is chosen, or 'locked' on a device that hasn't opened it. */
  const lockOf = async (req) => {
    const k = await db.get(`SELECT * FROM journal_keys WHERE ${ME}`, ...me(req));
    if (!k) return { locked: 'new' };
    const key = Buffer.from(req.cookies.jk ?? '', 'base64url');
    return key.length === 32 && timingSafeEqual(Buffer.from(sha(key)), Buffer.from(k.proof)) ? { locked: false, key } : { locked: 'locked', k };
  };
  const unlocked = async (req, res, next) => { const l = await lockOf(req); if (l.locked) return go(res, HOME, 'Open your journal first.'); req.key = l.key; next(); };
  const read = (req, key, row) => ({ ...row, title: '', notice: '', act: '', prayer: '', ...JSON.parse(open(key, owner(req), row.sealed)) });
  const words = (req) => { const b = req.body, v = { notice: text(b.notice, 5000), act: text(b.act, 5000), prayer: text(b.prayer, 5000) }; need(Object.values(v).some(Boolean), 'Write something first.'); return v; };
  const sealed = (req, title) => seal(req.key, owner(req), JSON.stringify({ title, ...words(req) }));
  const mineAs = async (req, key) => (await db.all(`SELECT id,devotional_id,day,sealed FROM journal WHERE ${ME} AND sealed IS NOT NULL ORDER BY day DESC, id DESC`, ...me(req))).map((r) => read(req, key, r));

  // ---------- The lock ----------
  const pw = (name, label, kind, hint) => field(label, input(name, '', `type="password" required minlength="8" maxlength="200" autocomplete="${kind}"`), hint);
  const gate = (locked, devotional) => { const at = devotional && h`<input type="hidden" name="devotional" value="${devotional}">`;
    return locked === 'new' ? h`<p>Choose a password for your journal. It locks what you write, so nobody else can read it, not even the church’s admins.</p><form method="post" action="${HOME}/password">${at}
        ${pw('password', 'Journal password', 'new-password', 'At least 8 characters. Don’t share it.')}${pw('again', 'Type it again', 'new-password')}<p><b>Write it down somewhere safe.</b> Nobody can reset it. If you forget it, your entries can’t be opened again.</p><button>Lock my journal</button></form>`
      : h`<p>Your journal is locked. Enter your journal password to open it on this device.</p><form method="post" action="${HOME}/unlock">${at}${pw('password', 'Journal password', 'current-password')}<button>Open my journal</button></form>
        <details><summary>Forgot your password?</summary><p>Nobody can reset it or open your entries without it. You can delete them and start a new journal.</p><form method="post" action="${HOME}/reset" data-confirm="Delete all your journal entries and start again? You can’t get them back."><button class="link danger">Delete my entries and start again</button></form></details>`; };
  app.post(`${HOME}/password`, viewer, limit(20, 60), async (req, res) => {
    const p = text(req.body.password), key = randomBytes(32), salt = randomBytes(16).toString('base64url');
    need(p.length >= 8, 'Use at least 8 characters.'); need(p === text(req.body.again), 'The two passwords are not the same. Go back and try again.');
    const wrapped = seal(await stretch(p, salt), owner(req), key.toString('base64url'));
    await db.tx(async () => {
      need(await db.run('INSERT INTO journal_keys VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING', req.me.person_id, req.me.user_id, salt, wrapped, sha(key)) > 0, 'Your journal already has a password.');
      // Entries from before journals had a lock.
      for (const r of await db.all(`SELECT * FROM journal WHERE ${ME} AND sealed IS NULL`, ...me(req)))
        await db.run(`UPDATE journal SET sealed=?,title='',notice='',act='',prayer='' WHERE id=?`, seal(key, owner(req), JSON.stringify({ title: r.title, notice: r.notice, act: r.act, prayer: r.prayer })), r.id);
    });
    remember(res, key); go(res, back(req), 'Your journal is locked. Only your password opens it.');
  });
  app.post(`${HOME}/unlock`, viewer, limit(10, 15, (req) => owner(req)), async (req, res) => {
    const { k } = await lockOf(req);
    if (k) {
      let key; try { key = Buffer.from(open(await stretch(text(req.body.password), k.salt), owner(req), k.wrapped), 'base64url'); } catch { /* the wrong password */ }
      need(key, 'That isn’t your journal password. Go back and try again.'); remember(res, key);
    }
    go(res, back(req));
  });
  app.post(`${HOME}/lock`, viewer, (req, res) => { res.clearCookie('jk', { path: '/community' }); go(res, HOME, 'Locked on this device.'); });
  app.post(`${HOME}/reset`, viewer, async (req, res) => {
    await db.tx(async () => { await db.run(`DELETE FROM journal WHERE ${ME}`, ...me(req)); await db.run(`DELETE FROM journal_keys WHERE ${ME}`, ...me(req)); });
    res.clearCookie('jk', { path: '/community' }); go(res, HOME, 'Your old entries are deleted.');
  });

  // ---------- Writing and reading ----------
  const form = (j, action, button) => h`<form method="post" action="${action}">${field('What stands out to you?', area('notice', 3, j.notice))}${field('What will I do with this?', area('act', 2, j.act))}${field('My prayer', area('prayer', 2, j.prayer))}<button>${button}</button></form>`;
  /** The journal under a devotional. */
  const journalUnder = async (req, d) => {
    const { locked, key } = await lockOf(req), row = !locked && await db.get(`SELECT id,sealed FROM journal WHERE devotional_id=? AND ${ME}`, d.id, ...me(req));
    return h`<section id="journal"><h2>My journal</h2>${locked ? gate(locked, d.id) : h`<p class="muted">Locked with your password. Only you can read this.</p>${form(row ? read(req, key, row) : {}, `/community/devotionals/${d.id}/journal`, row ? 'Save changes' : 'Save to my journal')}`}</section>`;
  };
  app.post('/community/devotionals/:id/journal', viewer, one, unlocked, async (req, res) => {
    const d = req.row, v = sealed(req, d.title);
    if (!await db.run(`UPDATE journal SET sealed=? WHERE devotional_id=? AND ${ME}`, v, d.id, ...me(req)))
      await db.run('INSERT INTO journal(devotional_id,person_id,user_id,day,sealed) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING', d.id, req.me.person_id, req.me.user_id, today(req), v);
    await markRead(req); go(res, `/community/devotionals/${d.id}`, 'Saved to your journal.');
  });
  const PARTS = [['notice', ''], ['act', 'What I will do'], ['prayer', 'My prayer']];
  app.get(HOME, viewer, async (req, res) => {
    const { locked, key } = await lockOf(req);
    if (locked) return page(req, res, 'My journal', frame(req, 'My journal', h`<section>${gate(locked)}</section>`));
    const q = text(req.query.q, 100), from = int(req.query.from, 0, 1e6), find = q.toLowerCase();
    // The database can't search what it can't read, so the search happens here.
    const rows = (await mineAs(req, key)).filter((j) => !q || [j.title, j.notice, j.act, j.prayer].some((x) => x.toLowerCase().includes(find))).slice(from, from + 31);
    page(req, res, 'My journal', frame(req, 'My journal', h`<p class="muted">Locked with your password. Only you can read your journal.</p>
      <details${!rows.length && !q && raw(' open')}><summary>Write a new entry</summary><section><form method="post">${field('Title (optional)', input('title', '', 'maxlength="120"'))}${field('What’s on your heart?', area('notice', 5))}${field('What will I do with this?', area('act', 2))}${field('My prayer', area('prayer', 2))}<button>Save entry</button></form></section></details>
      ${(rows.length > 0 || q) && h`<form class="filters">${input('q', q, 'type="search" placeholder="Search my journal" aria-label="Search my journal"')}<button class="quiet">Search</button></form>`}
      ${rows.slice(0, 30).map((j) => h`<article class="post" id="j${j.id}"><p class="by"><b>${j.devotional_id ? h`<a href="/community/devotionals/${j.devotional_id}">${j.title}</a>` : j.title || 'Journal entry'}</b><span class="muted">${dayText(j.day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span></p>${PARTS.map(([k, name]) => j[k] && h`${name && h`<h3>${name}</h3>`}<p class="pre">${j[k]}</p>`)}
        <details><summary>Edit</summary>${form(j, `${HOME}/${j.id}`, 'Save changes')}<form method="post" action="${HOME}/${j.id}/delete" data-confirm="Delete this journal entry? You can’t get it back."><button class="link danger">Delete entry</button></form></details></article>`)}
      ${!rows.length && h`<p class="empty">${q ? 'Nothing found.' : 'Your journal is empty. Write here, or under the daily devotional.'}</p>`}
      <div class="actions">${rows.length > 30 && h`<a class="btn quiet" href="${HOME}?${new URLSearchParams({ q, from: from + 30 })}">Older entries</a>`}${rows.length > 0 && h`<a href="${HOME}/download">Download my journal</a>`}<form method="post" action="${HOME}/lock"><button class="quiet">Lock on this device</button></form></div>`));
  });
  app.post(HOME, viewer, unlocked, async (req, res) => { await db.run('INSERT INTO journal(person_id,user_id,day,sealed) VALUES(?,?,?,?)', req.me.person_id, req.me.user_id, today(req), sealed(req, text(req.body.title, 120))); go(res, HOME, 'Saved to your journal.'); });
  app.get(`${HOME}/download`, viewer, unlocked, async (req, res) => {
    res.attachment('my-journal.txt').type('text/plain; charset=utf-8').send((await mineAs(req, req.key)).reverse().map((j) => [`${j.day}  ${j.title}`.trim(), ...PARTS.filter(([k]) => j[k]).map(([k, name]) => (name ? `${name}:\n${j[k]}` : j[k]))].join('\n\n')).join('\n\n----------\n\n'));
  });
  app.post(`${HOME}/:id`, viewer, unlocked, async (req, res) => {
    const id = int(req.params.id, 0, 1e9), old = need(await db.get(`SELECT id,sealed FROM journal WHERE id=? AND ${ME}`, id, ...me(req)), 'That entry no longer exists.');
    await db.run('UPDATE journal SET sealed=? WHERE id=?', sealed(req, read(req, req.key, old).title), id); go(res, `${HOME}#j${id}`, 'Saved.');
  });
  app.post(`${HOME}/:id/delete`, viewer, unlocked, async (req, res) => { await db.run(`DELETE FROM journal WHERE id=? AND ${ME}`, int(req.params.id, 0, 1e9), ...me(req)); go(res, HOME, 'Entry deleted.'); });
  return { journalUnder };
}
