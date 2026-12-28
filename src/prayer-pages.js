import { h, raw, localMs } from './lib.js';
import { field, input, select, check, table } from './views.js';
import { parseDay } from './giving.js';

const showDay = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(Date.parse(d));

/** The row of links at the top of every community page. */
export const areas = (req, current) => h`<nav class="tabs areas" aria-label="Community">${[['/community', 'Posts'], ['/community/prayer', 'Prayer'], ['/community/devotionals', 'Devotionals'], req.me.person_id && ['/community/pledges', 'My pledges']].filter(Boolean)
  .map(([url, name]) => h`<a href="${url}"${name === current && raw(' aria-current="page"')}>${name}</a>`)}</nav>`;

/** Prayer requests and devotionals. Both live inside the community, so members need their personal link. */
export function prayerPages(app, { db, viewer, page, go, need, text, int, limit, who, when, now, linked }) {
  const today = (req) => new Date(localMs(now(), req.s.timezone)).toISOString().slice(0, 10);
  const boss = (req, res, next) => (req.me.admin ? next() : res.status(403).send('Only admins can do this.'));

  // ---------- Prayer ----------
  const mine = (me, x) => (me.person_id ? x.person_id === me.person_id : x.user_id === me.user_id);
  const LIST = `SELECT x.*, coalesce(p.name,u.name,'Former team member') AS author, (SELECT count(*) FROM prayed WHERE prayer_id=x.id) AS n,
    EXISTS(SELECT 1 FROM prayed WHERE prayer_id=x.id AND coalesce(person_id,0)=? AND coalesce(user_id,0)=?) AS done
    FROM prayers x LEFT JOIN people p ON p.id=x.person_id LEFT JOIN users u ON u.id=x.user_id
    WHERE (?::int=1 OR x.shared=1 OR coalesce(x.person_id,0)=?::int AND coalesce(x.user_id,0)=?::int)`;
  const list = ({ person_id: p, user_id: u, admin }, where, ...a) => db.all(`${LIST} AND ${where}`, p ?? 0, u ?? 0, admin ? 1 : 0, p ?? 0, u ?? 0, ...a);
  const card = (req, x) => { const own = mine(req.me, x), hidden = x.anonymous === 1; return h`<article class="post" id="r${x.id}"><p class="by"><b>${hidden && !own && !req.me.admin ? 'A member' : x.author}</b>${!x.shared && h` <span class="tag">Admins only</span>`}${hidden && x.shared === 1 && (own || req.me.admin) && h` <span class="tag">Name hidden from members</span>`}<span class="muted">${when(req, x.created_at)}</span></p>
    <p class="pre">${linked(x.body)}</p>${x.answered === 1 && h`<p class="pre"><b>Answered.</b> ${x.answer}</p>`}
    <div class="actions"><form method="post" action="/community/prayer/${x.id}/prayed"><button class="${x.done ? 'link on' : 'link'}">${x.done ? 'You prayed' : 'I prayed'}${x.n > 0 && ` (${x.n})`}</button></form>
      ${(own || req.me.admin) && h`<form method="post" action="/community/prayer/${x.id}/delete" data-confirm="Delete this prayer request?"><button class="link danger">Delete</button></form>`}</div>
    ${(own || req.me.admin) && !x.answered && h`<details><summary>Mark as answered</summary><form method="post" action="/community/prayer/${x.id}/answered">${field('What happened? (optional)', h`<textarea name="answer" rows="2" maxlength="1000"></textarea>`, x.shared ? 'Everyone in the church sees this.' : 'Only admins see this.')}<button>Save</button></form></details>`}</article>`; };
  app.get('/community/prayer', viewer, async (req, res) => {
    const answered = req.query.show === 'answered' ? 1 : 0, rows = await list(req.me, 'x.answered=? ORDER BY x.id DESC LIMIT 100', answered);
    page(req, res, 'Prayer', h`<div class="feed"><h1>Community</h1>${areas(req, 'Prayer')}<nav class="tabs" aria-label="Prayer requests"><a href="/community/prayer"${!answered && raw(' aria-current="page"')}>Praying now</a><a href="/community/prayer?show=answered"${answered === 1 && raw(' aria-current="page"')}>Answered</a></nav>
      ${!answered && h`<section><form method="post">${field('Ask for prayer', h`<textarea name="body" rows="3" maxlength="2000" required></textarea>`, 'Writing about someone else? Ask them before you share it with everyone.')}
        ${field('Who can see it', select('shared', [['', 'Only the church’s admins'], ['1', 'Everyone in the church community']]))}${check('anonymous', false, 'Hide my name from other members (admins still see it)')}<button>Send request</button></form></section>`}
      ${rows.map((x) => card(req, x))}${!rows.length && h`<p class="empty">${answered ? 'Answered prayers appear here.' : 'No open prayer requests.'}</p>`}</div>`);
  });
  app.post('/community/prayer', viewer, limit(20, 60, who), async (req, res) => {
    const b = req.body, shared = b.shared === '1' ? 1 : 0;
    await db.run('INSERT INTO prayers(person_id,user_id,body,shared,anonymous,created_at) VALUES(?,?,?,?,?,?)', req.me.person_id, req.me.user_id, need(text(b.body, 2000), 'Write your prayer request.'), shared, b.anonymous === '1' ? 1 : 0, now());
    go(res, '/community/prayer', shared ? 'Shared with the church.' : 'Sent to the church’s admins.');
  });
  const prayer = async (req, res, next) => { [req.prayer] = await list(req.me, 'x.id=?::int', int(req.params.id, 0, 1e9)); req.prayer ? next() : res.status(404).send('This request is no longer available.'); };
  const own = (req, res, next) => (req.me.admin || mine(req.me, req.prayer) ? next() : res.status(403).send('You can only change your own requests.'));
  const back = (x) => `/community/prayer${x.answered ? '?show=answered' : ''}#r${x.id}`;
  app.post('/community/prayer/:id/prayed', viewer, prayer, async (req, res) => {
    const { person_id: p, user_id: u } = req.me, x = req.prayer;
    if (!await db.run('DELETE FROM prayed WHERE prayer_id=? AND coalesce(person_id,0)=? AND coalesce(user_id,0)=?', x.id, p ?? 0, u ?? 0)) await db.run('INSERT INTO prayed VALUES(?,?,?) ON CONFLICT DO NOTHING', x.id, p, u);
    res.redirect(303, back(x));
  });
  app.post('/community/prayer/:id/answered', viewer, prayer, own, async (req, res) => { await db.run('UPDATE prayers SET answered=1, answer=? WHERE id=?', text(req.body.answer, 1000), req.prayer.id); go(res, '/community/prayer?show=answered', 'Marked as answered.'); });
  app.post('/community/prayer/:id/delete', viewer, prayer, own, async (req, res) => { await db.run('DELETE FROM prayers WHERE id=?', req.prayer.id); go(res, '/community/prayer', 'Request deleted.'); });
  /** For the person's page, which only admins open. */
  const prayersOf = async (req, p) => { const rows = await db.all('SELECT * FROM prayers WHERE person_id=? ORDER BY id DESC LIMIT 20', p.id); return h`<section><h2>Prayer requests</h2>${table(['Date', 'Request', 'Status'], rows.map((x) => [when(req, x.created_at, { day: 'numeric', month: 'short', year: 'numeric' }), x.body, x.answered ? 'Answered' : 'Open']), 'None yet.')}</section>`; };

  // ---------- Devotionals ----------
  const linkOf = (v) => { const s = text(v, 500); if (!s) return ''; const u = URL.parse(s); return need(u && /^https?:$/.test(u.protocol) && u.href, 'The link must start with https://'); };
  const read = (req) => { const b = req.body, body = text(b.body, 20000), link = linkOf(b.link); need(body || link, 'Write the devotional or add a link.'); return [need(parseDay(b.day), 'Choose a date.'), need(text(b.title, 120), 'Enter a title.'), text(b.scripture, 200), body, link]; };
  const form = (d) => h`<form method="post" class="narrow">${field('Title', input('title', d.title, 'required maxlength="120"'))}${field('Bible passage', input('scripture', d.scripture, 'maxlength="200" placeholder="John 15:1-8"'))}${field('Show from', input('day', d.day, 'type="date" required'), 'Choose a later date to prepare it in advance.')}
    ${field('Text', h`<textarea name="body" rows="10" maxlength="20000">${raw('\n')}${d.body}</textarea>`)}${field('Sermon link (optional)', input('link', d.link, 'type="url" maxlength="500" placeholder="https://"'), 'YouTube, Spotify, SoundCloud or any other audio or video page.')}<button>Save</button></form>`;
  const show = (req, d) => h`<article class="post"><p class="by"><b><a href="/community/devotionals/${d.id}">${d.title}</a></b>${d.day > today(req) && h` <span class="tag">Not shown yet</span>`}<span class="muted">${showDay(d.day)}${d.scripture && `, ${d.scripture}`}</span></p>${d.body && h`<p class="pre">${linked(d.body)}</p>`}${d.link && h`<p><a class="btn" href="${d.link}" target="_blank" rel="noopener noreferrer">Watch or listen</a></p>`}</article>`;
  app.get('/community/devotionals', viewer, async (req, res) => {
    const rows = await db.all('SELECT * FROM devotionals WHERE ?::int=1 OR day<=? ORDER BY day DESC, id DESC LIMIT 100', req.me.admin ? 1 : 0, today(req));
    const now = rows.find((d) => d.day <= today(req)), rest = rows.filter((d) => d !== now);
    page(req, res, 'Devotionals', h`<div class="feed"><h1>Community</h1>${areas(req, 'Devotionals')}${req.me.admin && h`<p><a class="btn quiet" href="/community/devotionals/new">Add devotional</a></p>`}
      ${now ? show(req, now) : h`<p class="empty">No devotionals yet.</p>`}${rest.length > 0 && h`<section><h2>All devotionals</h2><ul class="reports">${rest.map((d) => h`<li><a href="/community/devotionals/${d.id}">${d.title}</a><span>${showDay(d.day)}${d.day > today(req) && ', not shown yet'}${d.link && ', with sermon link'}</span></li>`)}</ul></section>`}</div>`);
  });
  app.get('/community/devotionals/new', viewer, boss, (req, res) => page(req, res, 'Add devotional', h`<h1>Add devotional</h1>${form({ title: '', scripture: '', day: today(req), body: '', link: '' })}`));
  app.post('/community/devotionals/new', viewer, boss, async (req, res) => go(res, `/community/devotionals/${(await db.get('INSERT INTO devotionals(day,title,scripture,body,link) VALUES(?,?,?,?,?) RETURNING id', ...read(req))).id}`, 'Devotional saved.'));
  const one = async (req, res, next) => { req.row = await db.get('SELECT * FROM devotionals WHERE id=? AND (?::int=1 OR day<=?)', int(req.params.id, 0, 1e9), req.me.admin ? 1 : 0, today(req)); req.row ? next() : res.status(404).send('Not found.'); };
  app.get('/community/devotionals/:id', viewer, one, (req, res) => { const d = req.row; page(req, res, d.title, h`<div class="feed"><p><a href="/community/devotionals">All devotionals</a></p>${show(req, d)}
    ${req.me.admin && h`<p><a class="btn quiet" href="/messages/new?devotional=${d.id}">Announce it</a></p><details><summary>Edit devotional</summary>${form(d)}<form method="post" action="/community/devotionals/${d.id}/delete" data-confirm="Delete this devotional?"><button class="link danger">Delete devotional</button></form></details>`}</div>`); });
  app.post('/community/devotionals/:id', viewer, boss, one, async (req, res) => { await db.run('UPDATE devotionals SET day=?,title=?,scripture=?,body=?,link=? WHERE id=?', ...read(req), req.row.id); go(res, `/community/devotionals/${req.row.id}`, 'Saved.'); });
  app.post('/community/devotionals/:id/delete', viewer, boss, one, async (req, res) => { await db.run('DELETE FROM devotionals WHERE id=?', req.row.id); go(res, '/community/devotionals', 'Devotional deleted.'); });

  return { prayersOf };
}
