import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { makeCore } from '../src/core.js';
import { makeApp } from '../src/app.js';
import { normalPhone } from '../src/countries.js';
import { parseCsv, csvCell, parseLocal, h } from '../src/lib.js';

const DAY = 864e5, SUN = Date.UTC(2026, 10, 1, 9); // Sunday 1 Nov 2026, 09:00 in Accra
function setup(senders = {}) {
  const c = { t: SUN }, db = openDb(':memory:');
  db.set('country', 'GH'); db.set('timezone', 'Africa/Accra');
  const core = makeCore(db, { senders, baseUrl: 'http://x', now: () => c.t });
  const service = (t, mins = 120) => db.run('INSERT INTO services(name,starts_at,ends_at) VALUES(?,?,?)', 'S', t, t + mins * 6e4).lastInsertRowid;
  return { c, db, core, service };
}
const open = (db, kind) => db.all(`SELECT * FROM followups WHERE kind=? AND status='open'`, kind);

test('phone numbers people type become one format', () => {
  for (const x of ['024 412 3456', '+233 24 412 3456', '00233244123456', '233244123456', '244123456', 'whatsapp:+233244123456']) assert.equal(normalPhone(x, 'GH'), '+233244123456');
  for (const x of ['0470 12 34 56', '0470/12.34.56', '+32 470 12 34 56', '0032470123456', '32470123456']) assert.equal(normalPhone(x, 'BE'), '+32470123456');
  assert.equal(normalPhone('(212) 555-0100', 'US'), '+12125550100');
  assert.equal(normalPhone('1 212 555 0100', 'US'), '+12125550100');
  assert.equal(normalPhone('06 12 34 56 78', 'FR'), '+33612345678');
  assert.equal(normalPhone('347 123 4567', 'IT'), '+393471234567');
  assert.equal(normalPhone('+233 24 412 3456', 'BE'), '+233244123456');
  for (const x of ['', 'abc', '123', undefined]) assert.equal(normalPhone(x, 'GH'), null);
});
test('templates escape, CSV survives quotes and defuses formulas', () => {
  assert.equal(String(h`<b>${'<script>"'}</b>`), '<b>&#60;script&#62;&#34;</b>');
  assert.deepEqual(parseCsv('\uFEFFname,phone\r\n"Mensah, ""Ama""",024\r\n\r\n'), [['name', 'phone'], ['Mensah, "Ama"', '024']]);
  assert.equal(csvCell('=1+1'), `"'=1+1"`); assert.equal(csvCell('+233244'), '"+233244"');
});
test('local times follow daylight saving', () => {
  assert.equal(parseLocal('2026-07-01T09:00', 'Europe/London'), Date.UTC(2026, 6, 1, 8));
  assert.equal(parseLocal('2026-12-01T09:00', 'Europe/London'), Date.UTC(2026, 11, 1, 9));
});
test('weekly schedule creates services once, and check-in opens and closes itself', () => {
  const { c, db, core } = setup();
  c.t = SUN - DAY;
  db.run(`INSERT INTO schedules(name,weekday,time,minutes) VALUES('Sunday',0,'09:00',120)`);
  core.planServices(); core.planServices();
  assert.deepEqual(db.all('SELECT starts_at FROM services').map((r) => r.starts_at), [SUN]);
  assert.equal(core.currentService(), undefined);
  c.t = SUN - 30 * 6e4; assert.ok(core.currentService());
  c.t = SUN + 121 * 6e4; assert.equal(core.currentService(), undefined);
});
test('back-to-back services: the running one wins until it ends', () => {
  const { c, core, service } = setup();
  const a = service(SUN), b = service(SUN + 150 * 6e4);
  c.t = SUN + 110 * 6e4; assert.equal(core.currentService().id, a);
  c.t = SUN + 125 * 6e4; assert.equal(core.currentService().id, b);
});
test('first visit asks for a name, welcomes once and creates a follow-up', async () => {
  const sent = [], { db, core, service } = setup({ sms: async (m) => sent.push(m) });
  service(SUN);
  const who = { phone: '+233244123456', method: 'qr' };
  assert.equal(core.checkIn(who).result, 'unknown');
  assert.equal(core.checkIn({ ...who, name: 'Ama Mensah', consent: true }).result, 'ok');
  assert.equal(core.checkIn(who).result, 'again');
  await core.tick(); await core.tick();
  assert.equal(sent.length, 1); assert.match(sent[0].body, /^Hi Ama,/);
  assert.equal(open(db, 'first_time').length, 1);
});
test('no consent means no message, including when consent is withdrawn after queuing', async () => {
  const sent = [], { db, core, service } = setup({ sms: async (m) => sent.push(m) });
  service(SUN);
  core.checkIn({ phone: '+233244000001', name: 'A', consent: false, method: 'qr' });
  const r = core.checkIn({ phone: '+233244000002', name: 'B', consent: true, method: 'qr' });
  core.optOut(r.person.id);
  await core.tick();
  assert.equal(sent.length, 0);
  assert.equal(db.get('SELECT status FROM messages').status, 'cancelled');
});
test('three missed weeks raise one follow-up; an empty service is not counted; returning closes it', async () => {
  const { c, db, core, service } = setup();
  db.set('absent_on', '1');
  const ama = core.addPerson({ name: 'Ama', phone: '+233244000001', consent: 1 }), kofi = core.addPerson({ name: 'Kofi', phone: '+233244000002', consent: 1 });
  const week = async (n, ...people) => { const t = SUN + n * 7 * DAY; service(t); c.t = t; people.forEach((person) => core.checkIn({ person, method: 'qr' })); c.t = t + 3 * 36e5; await core.tick(); };
  await week(0, ama, kofi); await week(1, kofi); await week(2); await week(3, kofi);
  assert.equal(open(db, 'absent').length, 0);
  await week(4, kofi);
  assert.deepEqual(open(db, 'absent').map((f) => [f.person_id, f.reason]), [[ama.id, 'Missed 3 weeks in a row']]);
  assert.equal(new Date(db.get(`SELECT send_at FROM messages WHERE kind='absent'`).send_at).toISOString(), '2026-11-30T09:00:00.000Z');
  await week(5, kofi); assert.equal(open(db, 'absent').length, 1);
  await week(6, ama, kofi); assert.equal(open(db, 'absent').length, 0);
});
test('failed sends are recorded, never repeated on their own', async () => {
  let n = 0; const { db, core } = setup({ sms: async () => { n++; throw new Error('No credit'); } });
  core.queue(core.addPerson({ name: 'A', phone: '+233244000001', consent: 1 }), { kind: 'announcement', channel: 'sms', body: 'Hi' });
  await core.tick(); await core.tick();
  assert.equal(n, 1); assert.deepEqual({ ...db.get('SELECT status,error FROM messages') }, { status: 'failed', error: 'No credit' });
});

test('web: setup, permissions, announcement, webhooks', async (t) => {
  const sent = [], { db, core, service } = setup({ sms: async (m) => sent.push(m) });
  const srv = makeApp(db, core, { setupCode: 'abc' }).listen(0); t.after(() => srv.close());
  await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const client = () => { const jar = {}; return async (path, form, headers = {}) => {
    const r = await fetch(base + path, { method: form ? 'POST' : 'GET', body: form && new URLSearchParams(form), redirect: 'manual', headers: { cookie: Object.entries(jar).map((x) => x.join('=')).join('; '), ...headers } });
    r.headers.getSetCookie().forEach((x) => { const [k, v] = x.split(';')[0].split('='); if (v) jar[k] = v; else delete jar[k]; });
    return { status: r.status, to: r.headers.get('location'), body: await r.text() };
  }; };
  const admin = client(), leader = client(), guest = client();
  const acct = { church: 'Grace', country: 'GH', name: 'Ad', email: 'a@x.org', password: 'long-password' };
  assert.equal((await admin('/setup', { ...acct, code: 'no' })).status, 400);
  assert.equal((await admin('/setup', { ...acct, code: 'abc' })).to, '/settings');
  assert.equal((await guest('/people')).to, '/login');
  await admin('/settings/users', { name: 'Le', email: 'l@x.org', password: 'long-password', role: 'leader' });
  await leader('/login', { email: 'l@x.org', password: 'long-password' });
  assert.equal((await leader('/people')).status, 403);
  assert.equal((await leader('/people.csv')).status, 403);
  assert.equal((await admin('/people/new', { name: 'X' }, { origin: 'https://evil.example' })).status, 403);

  await admin('/people/import', { csv: 'name,phone,group\nAma <b>,0244000001,Youth\nKofi,0244000002,Choir\nDup,0244000001,\n', consent: '1' });
  assert.equal(db.get('SELECT count(*) n FROM people').n, 2);
  assert.match((await admin('/people')).body, /role="status">2 added\. 1 skipped/);
  const youth = db.get(`SELECT id FROM groups WHERE name='Youth'`).id;
  const msg = { channel: 'sms', audience: `group:${youth}`, body: 'Hello {first_name}', send_at: '' };
  const pre = await admin('/messages/preview', msg);
  assert.match(pre.body, /<b>1 person<\/b>/);
  const nonce = pre.body.match(/name="nonce" value="([^"]+)"/)[1];
  await admin('/messages', { ...msg, nonce }); await admin('/messages', { ...msg, nonce });
  await core.tick();
  assert.deepEqual(sent.map((m) => [m.to, m.body]), [['+233244000001', 'Hello Ama']]);

  service(SUN);
  const list = (await admin('/people')).body; assert.ok(!list.includes('Ama <b>'));
  assert.match((await guest('/checkin', { phone: '0244000002' })).body, /You’re checked in/);
  assert.match((await guest('/checkin')).body, /data-auto/);
  const nl = await client()('/checkin', { country: 'NL', phone: '06 12345678', name: 'Jan', consent: '1' });
  assert.match(nl.body, /You’re checked in/); assert.ok(db.get(`SELECT 1 FROM people WHERE phone='+31612345678'`));
  assert.match((await guest('/checkin', { country: 'ZZ', phone: '0244000002' })).body, /already checked in/);
  const st = db.settings(), form = { church_name: 'Grace', auto_channel: 'sms', absent_weeks: '3', welcome_text: 'a', absent_text: 'b' };
  await admin('/settings', { ...form, country: 'BE', timezone: st.timezone });
  assert.deepEqual([db.settings().country, db.settings().timezone], ['BE', 'Europe/Brussels']);
  await admin('/settings', { ...form, country: 'GH', timezone: 'Africa/Accra' });
  const secret = db.settings().webhook_secret;
  assert.equal((await guest('/webhooks/inbound/wrong', { From: '+233244000001', Body: 'HERE' })).status, 404);
  assert.match((await guest(`/webhooks/inbound/${secret}`, { From: 'whatsapp:+233244000001', Body: 'here', MessageSid: 'x' })).body, /<Message>You&#39;re checked in/);
  await guest(`/webhooks/inbound/${secret}`, { from: '+233244000001', text: 'STOP' });
  assert.equal(db.get(`SELECT consent FROM people WHERE phone='+233244000001'`).consent, 0);
  await guest(`/webhooks/headcount/${secret}`, { count: '9' });
  assert.equal(db.get('SELECT headcount FROM services').headcount, 9);

  await admin('/events/new', { title: 'Picnic & fun', starts: '2026-11-20T10:00', place: 'Park', details: '' });
  const slug = db.get('SELECT slug FROM events').slug;
  await guest(`/e/${slug}`, { name: 'Zed', phone: '0244000009', guests: '2' });
  for (const p of ['/', '/people/1', '/services', '/services/1', '/followups', '/messages', '/messages/1', '/messages/new?event=1', '/events', '/events/1', '/settings', '/poster', '/people/import', '/people.csv']) assert.equal((await admin(p)).status, 200, p);
});
