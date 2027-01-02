import { h } from './lib.js';
import { field, input, select, check, table } from './views.js';
import { parseCents, parseDay } from './giving.js';
import { areas } from './prayer-pages.js';

const showDay = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(Date.parse(d));
const money = (req, cents) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: req.s.currency }).format(cents / 100);
const GIVEN = 'SELECT coalesce(sum(cents),0) FROM gifts WHERE ignored=0 AND drive_id=d.id';
const plain = (cents) => (cents ? (cents / 100).toFixed(2).replace('.', ',') : '');

/** Pledge drives, such as a building fund: what people promised and what has come in. */
export function pledgePages(app, { db, staff, page, go, need, text, int, now, names, personField, personOf }) {
  const read = async (req, id = 0) => {
    const b = req.body, name = need(text(b.name, 80), 'Enter a name.'), goal = text(b.goal) ? parseCents(b.goal) : 0;
    need(goal >= 0 && goal < 1e13 && goal !== null, 'Enter the goal as an amount, or leave it empty.');
    need(!await db.get('SELECT 1 FROM drives WHERE lower(name)=lower(?) AND id<>?', name, id), 'There is already a pledge drive with that name.');
    return [name, text(b.details, 1000), goal, text(b.due) ? need(parseDay(b.due), 'Choose a valid date.') : ''];
  };
  const form = (d) => h`${field('Name', input('name', d.name, 'required maxlength="80" placeholder="Building fund"'), 'Bank transfers whose message contains this name are counted automatically.')}${field('What it is for (optional)', h`<textarea name="details" rows="3" maxlength="1000">${d.details}</textarea>`)}
    ${field('Goal (optional)', input('goal', plain(d.goal), 'inputmode="decimal" placeholder="10000,00"'))}${field('To be given by (optional)', input('due', d.due, 'type="date"'))}`;

  app.get('/giving/pledges', staff, async (req, res) => {
    const rows = await db.all(`SELECT d.*, (${GIVEN}) AS given, (SELECT coalesce(sum(cents),0) FROM pledges WHERE drive_id=d.id) AS promised, (SELECT count(*) FROM pledges WHERE drive_id=d.id) AS n FROM drives d ORDER BY closed, id DESC`);
    page(req, res, 'Pledges', h`<h1>Pledges</h1><p>Start a pledge drive, such as a building fund. Members can make their own pledge in the community, or you can add it here.</p>
      ${table(['For', 'People', 'Pledged', 'Given', 'Goal', 'By'], rows.map((d) => [h`<a href="/giving/pledges/${d.id}">${d.name}</a>${d.closed === 1 && ' (closed)'}`, d.n, money(req, d.promised), money(req, d.given), d.goal ? money(req, d.goal) : '–', d.due ? showDay(d.due) : '–']), 'No pledge drives yet.')}
      <section><h2>Start a pledge drive</h2><form method="post" class="narrow">${form({ name: '', details: '', goal: 0, due: '' })}<button>Start</button></form></section>`);
  });
  app.post('/giving/pledges', staff, async (req, res) => go(res, `/giving/pledges/${(await db.get('INSERT INTO drives(name,details,goal,due) VALUES(?,?,?,?) RETURNING id', ...await read(req))).id}`, 'Pledge drive started.'));
  const drive = async (req, res, next) => { req.drive = await db.get(`SELECT d.*, (${GIVEN}) AS given FROM drives d WHERE id=?`, int(req.params.id, 0, 1e9)); req.drive ? next() : res.status(404).send('Not found.'); };
  app.get('/giving/pledges/:id', staff, drive, async (req, res) => {
    const d = req.drive, { list } = await names();
    const rows = await db.all(`SELECT p.id, p.name, l.cents, (${GIVEN} AND person_id=p.id) AS given FROM pledges l JOIN people p ON p.id=l.person_id JOIN drives d ON d.id=l.drive_id WHERE l.drive_id=? ORDER BY lower(p.name)`, d.id);
    const promised = rows.reduce((n, r) => n + r.cents, 0), open = rows.reduce((n, r) => n + Math.max(0, r.cents - r.given), 0);
    page(req, res, d.name, h`<p><a href="/giving/pledges">All pledges</a></p><h1>${d.name}</h1><p class="pre">${d.details}</p>
      <div class="tiles"><div class="tile"><b>${money(req, promised)}</b><span>Pledged</span></div><div class="tile"><b>${money(req, d.given)}</b><span>Given${d.goal > 0 && `, ${Math.round(d.given / d.goal * 100)}% of the ${money(req, d.goal)} goal`}</span></div><div class="tile"><b>${money(req, open)}</b><span>Still to come from pledges</span></div></div>
      <section><h2>People</h2>${table(['Name', 'Pledged', 'Given', 'Still to give', ''], rows.map((r) => [h`<a href="/giving/person/${r.id}">${r.name}</a>`, money(req, r.cents), money(req, r.given), r.given >= r.cents ? 'Complete' : money(req, r.cents - r.given), h`<form method="post" action="/giving/pledges/${d.id}/remove" data-confirm="Remove the pledge of ${r.name}? Their gifts stay."><input type="hidden" name="id" value="${r.id}"><button class="link danger">Remove</button></form>`]), 'No pledges yet.')}
      ${list}<form method="post" action="/giving/pledges/${d.id}/people" class="row">${personField()}${field('Pledge', input('amount', '', 'inputmode="decimal" required placeholder="250,00"'))}<button>Save pledge</button></form><p class="muted">Saving again for the same person replaces their pledge.</p></section>
      <p class="muted">To count a gift here, open it under Giving and choose this name under “Towards a pledge”.</p>
      <details><summary>Edit or close</summary><form method="post" class="narrow">${form(d)}${check('closed', d.closed, 'Closed (members can no longer pledge)')}<button>Save</button></form>
      <form method="post" action="/giving/pledges/${d.id}/delete" data-confirm="Delete ${d.name} and its pledges? Gifts stay in your totals."><button class="link danger">Delete pledge drive</button></form></details>`);
  });
  app.post('/giving/pledges/:id', staff, drive, async (req, res) => { await db.run('UPDATE drives SET name=?,details=?,goal=?,due=?,closed=? WHERE id=?', ...await read(req, req.drive.id), req.body.closed === '1' ? 1 : 0, req.drive.id); go(res, `/giving/pledges/${req.drive.id}`, 'Saved.'); });
  app.post('/giving/pledges/:id/delete', staff, drive, async (req, res) => { await db.run('DELETE FROM drives WHERE id=?', req.drive.id); go(res, '/giving/pledges', 'Pledge drive deleted.'); });
  app.post('/giving/pledges/:id/people', staff, drive, async (req, res) => { const p = need(await personOf(req), 'Choose a person.'); await setPledge(db, need, req.drive.id, p.id, req.body.amount, now()); go(res, `/giving/pledges/${req.drive.id}`, `Pledge saved for ${p.name}.`); });
  app.post('/giving/pledges/:id/remove', staff, drive, async (req, res) => { await db.run('DELETE FROM pledges WHERE drive_id=? AND person_id=?', req.drive.id, int(req.body.id, 0, 1e9)); go(res, `/giving/pledges/${req.drive.id}`, 'Pledge removed.'); });

  return {
    /** The "Towards a pledge" choice on a gift. Nothing is shown until there is a pledge drive. */
    async driveField(chosen) {
      const all = await db.all('SELECT id,name FROM drives WHERE closed=0 OR id=? ORDER BY id DESC', chosen ?? 0);
      return all.length > 0 && field('Towards a pledge', select('drive', [['', 'No'], ...all.map((d) => [d.id, d.name])], chosen));
    },
    driveOf: async (req, before = null) => (req.body.drive === undefined ? before : (await db.get('SELECT id FROM drives WHERE id=?', int(req.body.drive, 0, 1e9)))?.id ?? null),
  };
}
const setPledge = (db, need, drive, person, amount, at) => {
  const cents = parseCents(amount);
  need(cents > 0 && cents < 1e11, 'Enter an amount above zero.');
  return db.run('INSERT INTO pledges VALUES(?,?,?,?) ON CONFLICT(drive_id,person_id) DO UPDATE SET cents=excluded.cents', drive, person, cents, at);
};

/** What a member sees: their own pledges only, never anyone else's. */
export function myPledges(app, { db, viewer, page, go, need, int, now }) {
  const member = (req, res, next) => (req.me.person_id ? next() : res.redirect(303, '/community'));
  app.get('/community/pledges', viewer, member, async (req, res) => {
    const rows = await db.all(`SELECT d.*, l.cents, (${GIVEN} AND person_id=?) AS given FROM drives d LEFT JOIN pledges l ON l.drive_id=d.id AND l.person_id=? WHERE d.closed=0 OR l.cents IS NOT NULL ORDER BY d.closed, d.id DESC`, req.me.person_id, req.me.person_id);
    page(req, res, 'My pledges', h`<div class="feed"><h1>My pledges</h1>${areas(req, 'My pledges')}<p>Only you and the people who manage giving can see your pledges.</p>
      ${rows.map((d) => h`<section><h2>${d.name}</h2>${d.details && h`<p class="pre">${d.details}</p>`}<p>${d.cents ? `You pledged ${money(req, d.cents)} and have given ${money(req, d.given)}.` : 'You haven’t pledged.'}${d.due && ` To be given by ${showDay(d.due)}.`}</p>
        ${d.closed ? h`<p class="muted">This is closed. Ask your church to change your pledge.</p>` : h`<form method="post" action="/community/pledges/${d.id}" class="row">${field(`My pledge (${req.s.currency})`, input('amount', plain(d.cents), 'inputmode="decimal" placeholder="100,00"'), d.cents ? 'Empty it to withdraw your pledge.' : 'A promise, not a payment.')}<button>Save</button></form>`}</section>`)}
      ${!rows.length && h`<p class="empty">Your church has no pledge drive at the moment.</p>`}</div>`);
  });
  app.post('/community/pledges/:id', viewer, member, async (req, res) => {
    const d = need(await db.get('SELECT id FROM drives WHERE id=? AND closed=0', int(req.params.id, 0, 1e9)), 'This pledge drive is closed.'), amount = String(req.body.amount ?? '').trim();
    if (amount) await setPledge(db, need, d.id, req.me.person_id, amount, now());
    else await db.run('DELETE FROM pledges WHERE drive_id=? AND person_id=?', d.id, req.me.person_id);
    go(res, '/community/pledges', amount ? 'Thank you. Your pledge is saved.' : 'Your pledge was withdrawn.');
  });
}
