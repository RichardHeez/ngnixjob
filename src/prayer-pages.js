import { h, raw } from './lib.js';
import { field, input, select, check, table } from './views.js';

/** The row of links at the top of every community page. */
export const areas = (req, current) => h`<nav class="tabs areas" aria-label="Devotional and community">${[['/community/devotionals', 'Devotional'], ['/community/journal', 'My journal'], ['/community', 'Community'], ['/community/groups', 'Groups'], ['/community/prayer', 'Prayer'], req.me.person_id && ['/community/pledges', 'My pledges']].filter(Boolean)
  .map(([url, name]) => h`<a href="${url}"${name === current && raw(' aria-current="page"')}>${name}</a>`)}</nav>`;

/** Prayer requests live inside the community, so members need their personal link. */
export function prayerPages(app, { db, viewer, page, go, need, text, int, limit, who, when, now, linked }) {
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
    page(req, res, 'Prayer', h`<div class="feed"><h1>Prayer</h1>${areas(req, 'Prayer')}<nav class="tabs" aria-label="Prayer requests"><a href="/community/prayer"${!answered && raw(' aria-current="page"')}>Praying now</a><a href="/community/prayer?show=answered"${answered === 1 && raw(' aria-current="page"')}>Answered</a></nav>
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

  return { prayersOf };
}
