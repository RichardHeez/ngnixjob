import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, SUN, open, setup } from './helpers.js';

test('weekly schedule creates services once, and check-in opens and closes itself', async (t) => {
  const { c, db, core } = await setup(t);
  c.t = SUN - DAY;
  await db.run(`INSERT INTO schedules(name,weekday,time,minutes) VALUES('Sunday',0,'09:00',120)`);
  await core.planServices(); await core.planServices();
  assert.deepEqual((await db.all('SELECT starts_at FROM services')).map((r) => r.starts_at), [SUN]);
  assert.equal(await core.currentService(), undefined);
  c.t = SUN - 30 * 6e4; assert.ok(await core.currentService());
  c.t = SUN + 256 * 6e4; assert.equal(await core.currentService(), undefined);
});
test('back-to-back services: the running one wins until it ends', async (t) => {
  const { c, core, service } = await setup(t);
  const a = await service(SUN), b = await service(SUN + 150 * 6e4);
  c.t = SUN + 110 * 6e4; assert.equal((await core.currentService()).id, a);
  c.t = SUN + 125 * 6e4; assert.equal((await core.currentService()).id, b);
});
test('first visit asks for a name, welcomes once and creates a follow-up', async (t) => {
  const sent = [], { db, core, service } = await setup(t, { sms: async (m) => sent.push(m) });
  await service(SUN);
  const who = { phone: '+233244123456', method: 'qr' };
  assert.equal((await core.checkIn(who)).result, 'unknown');
  assert.equal((await core.checkIn({ ...who, name: 'Ama Mensah', consent: true })).result, 'ok');
  assert.equal((await core.checkIn(who)).result, 'again');
  await core.tick(); await core.tick();
  assert.equal(sent.length, 1); assert.match(sent[0].body, /^Hi Ama,/);
  assert.equal((await open(db, 'first_time')).length, 1);
});
test('no consent means no message, including when consent is withdrawn after queuing', async (t) => {
  const sent = [], { db, core, service } = await setup(t, { sms: async (m) => sent.push(m) });
  await service(SUN);
  await core.checkIn({ phone: '+233244000001', name: 'A', consent: false, method: 'qr' });
  const r = await core.checkIn({ phone: '+233244000002', name: 'B', consent: true, method: 'qr' });
  await core.optOut(r.person.id);
  await core.tick();
  assert.equal(sent.length, 0);
  assert.equal((await db.get('SELECT status FROM messages')).status, 'cancelled');
});
test('three missed weeks raise one follow-up; an empty service is not counted; returning closes it', async (t) => {
  const { c, db, core, service } = await setup(t);
  await db.set('absent_on', '1');
  const ama = await core.addPerson({ name: 'Ama', phone: '+233244000001', consent: 1 }), kofi = await core.addPerson({ name: 'Kofi', phone: '+233244000002', consent: 1 });
  const week = async (n, ...people) => { const t = SUN + n * 7 * DAY; await service(t); c.t = t; for (const person of people) await core.checkIn({ person, method: 'qr' }); c.t = t + 5 * 36e5; await core.tick(); };
  await week(0, ama, kofi); await week(1, kofi); await week(2); await week(3, kofi);
  assert.equal((await open(db, 'absent')).length, 0);
  await week(4, kofi);
  assert.deepEqual((await open(db, 'absent')).map((f) => [f.person_id, f.reason]), [[ama.id, 'Missed 3 weeks in a row']]);
  assert.equal(new Date((await db.get(`SELECT send_at FROM messages WHERE kind='absent'`)).send_at).toISOString(), '2026-11-30T09:00:00.000Z');
  await week(5, kofi); assert.equal((await open(db, 'absent')).length, 1);
  await week(6, ama, kofi); assert.equal((await open(db, 'absent')).length, 0);
});
test('failed sends are recorded, never repeated on their own', async (t) => {
  let n = 0; const { db, core } = await setup(t, { sms: async () => { n++; throw new Error('No credit'); } });
  await core.queue([await core.addPerson({ name: 'A', phone: '+233244000001', consent: 1 })], { kind: 'announcement', channel: 'sms', body: 'Hi' });
  await core.tick(); await core.tick();
  assert.equal(n, 1); assert.deepEqual(await db.get('SELECT status,error FROM messages'), { status: 'failed', error: 'No credit' });
});

test('check-in opens every Sunday without any setup, and is added only once', async (t) => {
  const { c, db, core } = await setup(t);
  c.t = SUN - 2 * DAY; await core.startSundays();
  c.t = SUN; assert.equal((await core.currentService()).name, 'Sunday service');
  c.t = SUN - DAY; assert.equal(await core.currentService(), undefined);
  for (let w = 1; w < 4; w++) { c.t = SUN + (w - 1) * 7 * DAY + 14 * 36e5; await core.tick(); c.t = SUN + w * 7 * DAY; assert.ok(await core.currentService()); }
  await db.run('DELETE FROM schedules'); await core.startSundays();
  assert.equal((await db.get('SELECT count(*) AS n FROM schedules')).n, 0);
});
test('a list of names can be imported first and completed by a later file', async (t) => {
  const { db, core } = await setup(t);
  const row = (name, phone = null, email = null, groups = []) => ({ name, phone, email, address: '', status: 'member', notes: '', groups, roles: [] });
  const counts = async (rows) => { const r = await core.importPeople(rows, false); return [rows.length - r.left.length - r.filled, r.filled, r.left.length]; };
  const names = [row('Ama Addo'), row('Kofi Osei'), row('Jo Doe')];
  assert.deepEqual(await counts(names), [3, 0, 0]); assert.deepEqual(await counts(names), [0, 0, 3]);
  // Two different people called Jo Doe in the file: we can't tell which one was meant, so nobody is changed.
  assert.deepEqual(await counts([row('ama  addo', '+32470000001', 'a@x.be', ['Choir']), row('Jo Doe', '+32470000002'), row('Jo Doe', '+32470000003')]), [2, 1, 0]);
  assert.deepEqual(await db.get(`SELECT p.name, phone, email, g.name AS grp FROM people p JOIN group_members m ON m.person_id=p.id JOIN groups g ON g.id=m.group_id`), { name: 'Ama Addo', phone: '+32470000001', email: 'a@x.be', grp: 'Choir' });
  assert.deepEqual(await counts([row('Kofi Osei', null, 'k@x.be')]), [0, 1, 0]);
  assert.deepEqual(await counts([row('Kofi Osei', '+32470000004', 'other@x.be')]), [1, 0, 0]); // another email, so another person
  assert.deepEqual(await counts([row('Ama Addo', '+32470000001')]), [0, 0, 1]);
});
test('birthday wishes go out once, at 9:00, only when switched on', async (t) => {
  const { c, db, core } = await setup(t), sent = () => db.all(`SELECT body FROM messages WHERE kind='birthday'`);
  for (const [i, x] of [['11-01', true], ['11-01', false], ['11-02', true]].entries()) await core.addPerson({ name: `P${i} X`, phone: `+3247000000${i}`, birthday: x[0], consent: x[1] });
  await core.tick(); assert.equal((await sent()).length, 0);
  await db.set('birthday_on', '1'); c.t = SUN - 36e5; await core.tick(); assert.equal((await sent()).length, 0); assert.equal(c.due, SUN);
  c.t = SUN; await core.tick(); c.t += 36e5; await core.tick();
  assert.deepEqual((await sent()).map((m) => m.body.slice(0, 18)), ['Happy birthday, P0']); assert.equal(c.due, SUN + DAY);
  c.t = SUN + DAY; await core.tick(); assert.equal((await sent()).length, 2);
});
test('the devotional reminder goes out once a day, only when there is one', async (t) => {
  const { c, db, core } = await setup(t), sent = async () => (await db.all(`SELECT body FROM messages WHERE kind='devotional'`)).map((m) => m.body);
  await core.addPerson({ name: 'Ama X', phone: '+32470000001', consent: true }); await core.addPerson({ name: 'No', phone: '+32470000002' });
  await db.run(`INSERT INTO devotionals(day,title,scripture) VALUES('2026-11-01','Hope','Rom 15:13'),('2026-11-03','Late','')`);
  await db.set('devotional_on', '1'); await db.set('devotional_channel', 'sms');
  c.t = SUN - 3 * 36e5; await core.tick(); assert.equal(c.due, SUN - 2 * 36e5); assert.equal((await sent()).length, 0);
  c.t = SUN - 2 * 36e5; await core.tick(); await core.tick(); assert.deepEqual(await sent(), [`Hi Ama, today's devotional is Hope (Rom 15:13). Read it with us: http://x/community/devotionals`]); assert.equal(c.due, SUN + 22 * 36e5);
  c.t = SUN + DAY; await core.tick(); assert.equal((await sent()).length, 1); // nothing was written for that day
  c.t = SUN + 2 * DAY + 4 * 36e5; await core.tick(); assert.equal((await sent()).length, 1); // too late in the day
});
test('check-in stays open after the service, for people who scan on their way out', async (t) => {
  const { c, db, core, service } = await setup(t), H = 36e5, LATE = 2.25 * H;
  const ama = await core.addPerson({ name: 'Ama', phone: '+233244000001', consent: 1 }), kofi = await core.addPerson({ name: 'Kofi', phone: '+233244000002', consent: 1 });
  const first = await service(SUN), end = SUN + 2 * H, scan = (person) => core.checkIn({ person, method: 'qr' });
  c.t = SUN; await scan(ama);
  c.t = end + 2 * H; await core.tick(); assert.equal((await db.get('SELECT processed FROM services WHERE id=?', first)).processed, 0); // nobody is "missing" yet
  assert.equal(c.due, end + LATE + 1000);
  assert.equal((await scan(kofi)).result, 'ok'); assert.equal((await scan(ama)).result, 'again');
  assert.equal((await db.get('SELECT count(*)::int AS n FROM attendance WHERE service_id=?', first)).n, 2);
  c.t = end + LATE + 1; assert.equal(await core.currentService(), undefined); await core.tick();
  assert.equal((await db.get('SELECT processed FROM services WHERE id=?', first)).processed, 1);
  // A next service that is open, or running, comes before the one that just ended.
  const next = await service(end + 1.5 * H); c.t = end + 0.4 * H; assert.equal((await core.currentService()).id, first);
  c.t = end + 0.8 * H; assert.equal((await core.currentService()).id, next); c.t = end + 2 * H; assert.equal((await core.currentService()).id, next);
});
