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
  c.t = SUN + 121 * 6e4; assert.equal(await core.currentService(), undefined);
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
  const week = async (n, ...people) => { const t = SUN + n * 7 * DAY; await service(t); c.t = t; for (const person of people) await core.checkIn({ person, method: 'qr' }); c.t = t + 3 * 36e5; await core.tick(); };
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
