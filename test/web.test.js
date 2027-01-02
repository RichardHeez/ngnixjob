import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { PART } from '../src/media.js';
import { makeApp } from '../src/app.js';
import { reference } from '../src/giving.js';
import { SUN, setup } from './helpers.js';

test('web: setup, permissions, announcement, webhooks', async (t) => {
  const sent = [], { c, db, core, service } = await setup(t, { sms: async (m) => sent.push(m) });
  const srv = makeApp(db, core).listen(0); t.after(() => srv.close());
  await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const client = () => { const jar = {}; return async (path, form, headers = {}) => {
    const r = await fetch(base + path, { method: form ? 'POST' : 'GET', body: Buffer.isBuffer(form) ? form : form && new URLSearchParams(form), redirect: 'manual', headers: { cookie: Object.entries(jar).map((x) => x.join('=')).join('; '), ...(Buffer.isBuffer(form) ? { 'content-type': 'application/octet-stream' } : {}), ...headers } });
    r.headers.getSetCookie().forEach((x) => { const [k, v] = x.split(';')[0].split('='); if (v) jar[k] = v; else delete jar[k]; });
    const bytes = Buffer.from(await r.arrayBuffer());
    return { status: r.status, to: r.headers.get('location'), range: r.headers.get('content-range'), type: r.headers.get('content-type'), bytes, body: bytes.toString() };
  }; };
  const JPG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(40, 7)]);
  /** Uploads a file the way the page does, and returns its id. */
  const up = async (as, file, form = { kind: 'photo' }) => {
    const { id } = JSON.parse((await as('/community/media', { size: file.length, ...form })).body);
    for (let i = 0; i * PART < file.length; i++) assert.equal((await as(`/community/media/${id}/${i}`, file.subarray(i * PART, (i + 1) * PART))).status, 200);
    return id;
  };
  const admin = client(), leader = client(), guest = client();
  const acct = { church: 'Grace', country: 'GH', name: 'Ad', email: 'a@x.org', password: 'long-password' };
  assert.equal((await admin('/setup', acct)).to, '/settings');
  await guest('/setup', { ...acct, email: 'b@x.org' }); assert.equal((await db.get('SELECT count(*) AS n FROM users')).n, 1); // only the first person can
  assert.equal((await guest('/people')).to, '/login');
  await admin('/settings/users', { name: 'Le', email: 'l@x.org', password: 'long-password', role: 'leader' });
  await leader('/login', { email: 'l@x.org', password: 'long-password' });
  assert.equal((await leader('/people')).status, 403);
  assert.equal((await leader('/people.csv')).status, 403);
  assert.equal((await admin('/people/new', { name: 'X' }, { origin: 'https://evil.example' })).status, 403);

  const csv0 = 'name,phone,group\nAma <b>,0244000001,Youth\nKofi,0244000002,Choir\nDup,0244000001,\n,,\nNo phone,,\n';
  assert.match((await admin('/people/import', { csv: csv0 })).body, /Import 4 people/);
  await admin('/people/import/save', { csv: csv0, name: '0', phone: '1', groups: '2', consent: '1' });
  assert.equal((await db.get('SELECT count(*) n FROM people')).n, 3);
  assert.match((await admin('/people')).body, /role="status">3 added\. 1 already saved\. 1 in this file has no valid phone or email/);
  await db.run(`DELETE FROM people WHERE name='No phone'`);
  const youth = (await db.get(`SELECT id FROM groups WHERE name='Youth'`)).id;
  const msg = { channel: 'sms', audience: `group:${youth}`, body: 'Hello {first_name}', send_at: '' };
  const pre = await admin('/messages/preview', msg);
  assert.match(pre.body, /<b>1 person<\/b>/);
  const nonce = pre.body.match(/name="nonce" value="([^"]+)"/)[1];
  await admin('/messages', { ...msg, nonce }); await admin('/messages', { ...msg, nonce });
  await core.tick();
  assert.deepEqual(sent.map((m) => [m.to, m.body]), [['+233244000001', 'Hello Ama']]);

  await service(SUN);
  const list = (await admin('/people')).body; assert.ok(!list.includes('Ama <b>'));
  assert.match((await guest('/checkin', { phone: '0244000002' })).body, /You’re checked in/);
  assert.match((await guest('/checkin')).body, /Is this still your number\?[^]*\+233 24 400 0002/);
  assert.match((await guest('/checkin', { remembered: '1' })).body, /already checked in/);
  const nl = await client()('/checkin', { country: 'NL', phone: '06 12345678', name: 'Jan', consent: '1' });
  assert.match(nl.body, /You’re checked in/); assert.ok(await db.get(`SELECT 1 FROM people WHERE phone='+31612345678'`));
  assert.match((await guest('/checkin', { country: 'ZZ', phone: '0244000002' })).body, /already checked in/);
  const st = await db.settings(), form = { church_name: 'Grace', auto_channel: 'sms', absent_weeks: '3', welcome_text: 'a', absent_text: 'b', birthday_text: 'c' };
  await admin('/settings', { ...form, country: 'BE', timezone: st.timezone });
  assert.deepEqual([(await db.settings()).country, (await db.settings()).timezone], ['BE', 'Europe/Brussels']);
  await admin('/settings', { ...form, country: 'GH', timezone: 'Africa/Accra' });
  const secret = (await db.settings()).webhook_secret;
  assert.equal((await guest('/webhooks/inbound/wrong', { From: '+233244000001', Body: 'HERE' })).status, 404);
  assert.match((await guest(`/webhooks/inbound/${secret}`, { From: 'whatsapp:+233244000001', Body: 'here', MessageSid: 'x' })).body, /<Message>You&#39;re checked in/);
  await guest(`/webhooks/inbound/${secret}`, { from: '+233244000001', text: 'STOP' });
  assert.equal((await db.get(`SELECT consent FROM people WHERE phone='+233244000001'`)).consent, 0);
  await guest(`/webhooks/headcount/${secret}`, { count: '9' });
  assert.equal((await db.get('SELECT headcount FROM services')).headcount, 9);

  await admin('/events/new', { title: 'Picnic & fun', starts: '2026-11-20T10:00', place: 'Park', details: '' });
  const slug = (await db.get('SELECT slug FROM events')).slug;
  await guest(`/e/${slug}`, { name: 'Zed', phone: '0244000009', guests: '2' });

  // Giving: reference, remembered account, repeat import, privacy.
  const id = async (phone) => (await db.get('SELECT id FROM people WHERE phone=?', phone)).id, ama = await id('+233244000001'), kofi = await id('+233244000002');
  const treasurer = client();
  await admin('/settings/users', { name: 'Tr', email: 't@x.org', password: 'long-password', role: 'treasurer' });
  await treasurer('/login', { email: 'T@x.org', password: 'long-password' });
  assert.equal((await treasurer('/')).to, '/giving'); assert.equal((await treasurer('/people')).status, 403); assert.equal((await leader('/giving')).status, 403);
  const head = 'Datum;Bedrag;Naam tegenpartij;Rekening tegenpartij;Mededeling\n';
  const csv = `${head}01/11/2026;50,00;A MENSAH;BE68539007547034;${reference(ama)}\n02/11/2026;1.020,50;KOFI;BE71096123456769;Offerande\n02/11/2026;-30,00;Electric;BE71096123456769;bill\n`;
  assert.match((await treasurer('/giving/import', { csv })).body, /2 incoming transfers found/);
  const save = (x) => treasurer('/giving/import/save', { csv: x, day: '0', amount: '1', payer: '2', iban: '3', message: '4', kind: 'tithe' });
  await save(csv); await save(csv);
  assert.deepEqual(await db.all('SELECT person_id,cents,kind FROM gifts ORDER BY day'), [{ person_id: ama, cents: 5000, kind: 'tithe' }, { person_id: null, cents: 102050, kind: 'offering' }]);
  const loose = (await db.get('SELECT id FROM gifts WHERE person_id IS NULL')).id;
  assert.match((await treasurer('/giving/unlinked')).body, new RegExp(`value="Kofi #${kofi}"`));
  assert.equal((await treasurer(`/giving/unlinked/${loose}`, { do: 'link', person: 'Kofi', remember: '1' })).status, 400);
  await treasurer(`/giving/unlinked/${loose}`, { do: 'link', person: `Kofi #${kofi}`, kind: 'offering', remember: '1' });
  await save(`${head}09/11/2026;10,00;KOFI;BE71096123456769;\n`);
  assert.equal((await db.get('SELECT sum(cents) AS c FROM gifts WHERE person_id=?', kofi)).c, 103050);
  await treasurer('/giving/new', { person: '', amount: '12,50', day: '2026-11-08', kind: 'offering', method: 'cash' });
  assert.match((await treasurer('/giving?year=2026')).body, /€1,093\.00/);
  await admin('/settings', { ...form, country: 'GH', timezone: 'Africa/Accra', iban: 'BE68 5390 0754 7034', iban_name: 'Grace' });
  for (const p of ['/giving', '/giving/people?year=2026', `/giving/person/${kofi}?year=2026`, `/giving/gift/${loose}`, '/giving/new', '/giving/import', '/giving/unlinked', '/giving.csv?year=2026']) assert.equal((await treasurer(p)).status, 200, p);
  assert.match((await treasurer(`/giving/person/${kofi}`)).body, /<svg/);
  // Roles, groups and meetings.
  await admin('/settings/roles', { name: 'Usher', duties: 'Welcome people' });
  await admin('/settings/roles/1/people', { person: `Kofi #${kofi}`, duties: 'Main door' });
  assert.match((await admin(`/people/${kofi}`)).body, /Welcome people\nMain door/);
  assert.equal((await admin('/settings/roles', { name: 'usher' })).status, 400);
  const le = (await db.get(`SELECT id FROM users WHERE email='l@x.org'`)).id;
  const cell = (await admin('/groups/new', { name: 'Cell A', kind: 'cell', person: `Kofi #${kofi}`, leader_id: le, meets: 'Wed', place: '' })).to;
  assert.equal((await db.get('SELECT count(*) AS n FROM group_members WHERE person_id=?', kofi)).n, 2); // Choir, and head of Cell A
  await admin('/groups/teachings/new', { title: 'The vine', scripture: 'John 15', day: '2026-11-01', body: 'Remain' });
  assert.equal((await leader(`/groups/${youth}`)).status, 404); assert.equal((await treasurer('/groups')).status, 403);
  assert.equal((await leader(cell, { name: 'X' })).status, 403); assert.equal((await leader('/groups/teachings/new')).status, 403);
  assert.match((await leader('/groups')).body, /Cell A/); assert.doesNotMatch((await leader('/groups')).body, /Youth/);
  const meet = (await leader(`${cell}/meetings`, { day: '2026-11-01', teaching: '1' })).to;
  assert.equal((await leader(`${cell}/meetings`, { day: '2026-11-01' })).to, meet);
  assert.equal((await leader(`${cell}/meetings`, { day: '2026-11-02' })).status, 400);
  // An admin fills in attendance for a service that is over, and corrects it.
  c.t = SUN + 9 * 36e5; const old = (await admin('/services', { name: 'Old service', starts: '2026-10-04T10:00', minutes: '120' })).to, there = async () => (await db.all('SELECT person_id,method FROM attendance WHERE service_id=? ORDER BY person_id', +old.split('/').at(-1)));
  assert.match((await admin(old)).body, new RegExp(`name="person" value="${kofi}"`)); assert.equal((await admin(`${old}/add`, {})).status, 400);
  await admin(`${old}/add`, { person: kofi }); await admin(`${old}/add`, { person: kofi }); assert.deepEqual(await there(), [{ person_id: kofi, method: 'admin' }]);
  await admin(`${old}/count`, { count: '52' }); assert.match((await admin(old)).body, /<b>52<\/b>/);
  for (const x of ['add', 'remove', 'count']) assert.notEqual((await leader(`${old}/${x}`, { person: ama, count: 1 })).to, old); assert.deepEqual(await there(), [{ person_id: kofi, method: 'admin' }]);
  await admin(`${old}/remove`, { person: kofi }); assert.deepEqual(await there(), []); await db.run('DELETE FROM services WHERE id=?', +old.split('/').at(-1));
  // Personal WhatsApp messages with the check-in link, for people who haven't checked in.
  const wa = '/services/1/whatsapp', svc1 = await db.get('SELECT * FROM services WHERE id=1'), was = c.t; c.t = svc1.ends_at + 36e5;
  const absentee = (await db.get(`INSERT INTO people(name,phone,status,consent,notes,token,created_at) VALUES('Esi Test','+32470000999','member',1,'','esi-token',0) RETURNING id`)).id;
  const ask = (await admin(wa)).body, url = ask.match(/https:\/\/wa\.me\/32470000999\?text=([^"]+)"/); assert.match(decodeURIComponent(url[1]), /^Hi Esi! [^]*https:\/\/[^ ]+\/checkin/); assert.doesNotMatch(decodeURIComponent(url[1]), /[{}]/);
  for (const { phone: done } of await db.all('SELECT phone FROM people p JOIN attendance a ON a.person_id=p.id WHERE a.service_id=1 AND phone IS NOT NULL')) assert.ok(!ask.includes(`wa.me/${done.slice(1)}?`));
  assert.equal((await admin(wa, { message: 'no address' })).status, 400); await admin(wa, { message: 'Yo {first_name} {link}' }); assert.match((await admin(wa)).body, /text=Yo%20Esi%20https/);
  assert.notEqual((await leader(wa)).status, 200); assert.equal((await guest(wa)).to, '/login');
  c.t = svc1.ends_at + 3 * 36e5; assert.equal((await admin(wa)).status, 303); await db.run('DELETE FROM people WHERE id=?', absentee); c.t = was;
  const phone = client(); c.t = SUN + 10 * 36e5; // evening: the service is over
  assert.match((await phone('/checkin', { phone: '0244000077' })).body, /first time/);
  assert.match((await phone('/checkin', { phone: '0244000077', name: 'New Friend' })).body, /You’re checked in/);
  assert.match((await phone('/checkin', { remembered: '1' })).body, /already checked in/);
  assert.equal((await db.get('SELECT count(*) AS n FROM attendance WHERE person_id=(SELECT max(id) FROM people)')).n, 0);
  const friend = await id('+233244000077');
  assert.equal((await db.get('SELECT assignee_id FROM followups WHERE person_id=?', friend)).assignee_id, le);
  // The page was opened before the friend checked in: saving it must not remove them.
  await leader(meet, { shown: '', here: String(kofi), extra: '2', teaching: '1', notes: 'Prayed together' });
  assert.equal((await db.get('SELECT count(*) AS n FROM meeting_people')).n, 2);
  await leader(meet, { shown: `${kofi},${friend}`, here: String(friend), extra: '2', teaching: '1', notes: 'Prayed together' });
  assert.deepEqual((await db.all('SELECT person_id FROM meeting_people')).map((r) => r.person_id), [friend]);
  for (const p of ['/groups', cell, meet, '/groups/teachings', '/groups/teachings/1']) assert.equal((await leader(p)).status, 200, p);
  assert.match((await admin('/people.csv')).body, /"Cell A; Choir","Usher"/);
  assert.match((await admin('/messages/preview', { channel: 'sms', audience: 'heads', body: 'Hi {first_name}' })).body, /<b>1 person<\/b>/);
  c.t = SUN; assert.match((await phone('/checkin', { remembered: '1' })).body, /Where are you today\?/); // service and own cell are both on
  assert.match((await phone('/checkin', { remembered: '1', place: 'service' })).body, /You’re checked in/);
  c.t = SUN + 864e5; assert.match((await phone('/checkin')).body, /isn’t open/); c.t = SUN;
  // Community: personal links, privacy between groups, moderation.
  const member = client(), other = client(), join = async (who, person) => {
    const url = (await admin(`/people/${person}/invite`, {})).body.match(/http:\/\/x(\/join\/[\w-]+)/)[1];
    assert.match((await who(url)).body, /Join the community/); assert.equal((await who(url, {})).to, '/community'); return url;
  };
  assert.equal((await phone('/community')).to, '/community/login'); // checking in with a number is not signing in
  const used = await join(member, kofi); await join(other, friend);
  assert.match((await guest(used, {})).body, /has been used/);
  assert.equal((await member('/people')).to, '/login'); assert.equal((await member('/followups')).to, '/login');
  const cellId = cell.split('/').pop();
  await member('/community', { body: 'Hello <i>all</i> https://a.be/x', group: '', media: String(await up(member, JPG)) });
  const choir = (await db.get(`SELECT id FROM groups WHERE name='Choir'`)).id;
  await member('/community', { body: 'Choir only', group: String(choir), media: String(await up(member, JPG)) });
  assert.equal((await other('/community', { body: 'x', group: String(choir) })).status, 400);
  const wall = (await other('/community')).body; assert.match(wall, /&#60;i&#62;all/); assert.match(wall, /href="https:\/\/a\.be\/x"/); assert.doesNotMatch(wall, /Choir only/);
  assert.equal((await other('/community/2')).status, 404); assert.equal((await other(`/community/media/${await db.get('SELECT id FROM media WHERE post_id=2').then((m) => m.id)}`)).status, 404); assert.equal((await member('/community/2')).status, 200);
  assert.equal((await other(`/community/media/${await db.get('SELECT id FROM media WHERE post_id=1').then((m) => m.id)}`)).status, 200); assert.equal((await guest(`/community/media/${await db.get('SELECT id FROM media WHERE post_id=1').then((m) => m.id)}`)).to, '/community/login');
  await other('/community/1/like', {}); await other('/community/1/comments', { body: 'Amen' }); assert.match((await member('/community')).body, /aria-label="Like, 1"[^]*1 comment</);
  assert.equal((await other('/community/1/delete', {})).status, 403); assert.equal((await member('/community/1/comments/1/delete', {})).status, 403); assert.equal((await other('/community/1/pin', {})).status, 403);
  await other('/community/1/report', {}); assert.match((await admin('/community?show=reported')).body, /Reported \(1\)/);
  await admin('/community/1/pin', {}); assert.match((await leader(`/community?group=${cellId}`)).body, /No posts yet/); assert.equal((await treasurer('/community')).status, 200);
  const link = { channel: 'sms', audience: 'heads', body: 'Join: {community_link}', send_at: '' }, seen = await admin('/messages/preview', link);
  await admin('/messages', { ...link, nonce: seen.body.match(/name="nonce" value="([^"]+)"/)[1] }); await core.tick();
  const again = client(), path = sent.at(-1).body.match(/\/join\/[\w-]+/)[0]; await again(path, {}); assert.equal((await again('/community')).status, 200);
  await admin(`/people/${kofi}/signout`, {}); assert.equal((await again('/community')).to, '/community/login');
  await guest('/community/login', { phone: '0244000077' }); assert.match(sent.at(-1).body, /personal link/);
  for (const p of ['/', `/people/${kofi}`, '/services', '/services/1', '/followups', '/messages', '/messages/1', '/messages/new?event=1', '/events', '/events/1', '/settings', '/poster', '/people/import', '/people.csv', '/people/new', '/settings/roles', '/settings/roles/1', '/groups', '/groups/new', cell, meet, '/groups/teachings/new', '/groups/teachings/1', '/messages/new?audience=heads']) assert.equal((await admin(p)).status, 200, p);
  // Check-in at an event, with an address given on a first visit.
  const party = { title: 'Concert', starts: '2026-11-05T19:00', place: '', details: '', checkin: '1', minutes: '120' }, night = SUN + 4 * 864e5 + 10 * 36e5, late = client();
  const ev = (await admin('/events/new', party)).to;
  c.t = night - 2 * 36e5; assert.match((await late('/checkin')).body, /isn’t open/);
  c.t = night; assert.match((await late('/checkin', { phone: '0244000088', name: 'Esi', address: 'Kerkstraat 1, 1000 Brussel' })).body, /You’re checked in[^]*Concert/);
  assert.equal((await db.get(`SELECT address FROM people WHERE phone='+233244000088'`)).address, 'Kerkstraat 1, 1000 Brussel');
  assert.match((await admin('/people.csv')).body, /Kerkstraat 1/); assert.match((await admin(ev)).body, /Attendance/);
  await admin(ev, { ...party, checkin: '' }); assert.match((await late('/checkin')).body, /isn’t open/);
  await admin(`${ev}/delete`, {}); assert.equal((await db.get(`SELECT count(*) AS n FROM attendance a JOIN services s ON s.id=a.service_id WHERE s.name='Concert'`)).n, 1);
  c.t = SUN;
  // An Outlook export: no mobile number, so the home number is used.
  const out = 'First Name,Last Name,Mobile Phone,Home Phone,Home Street,Home City,Home Postal Code\nYaa,Boateng,,0302 123 456,"Main St 1\nFlat 2",Accra,GA1\n';
  assert.match((await admin('/people/import', { csv: out })).body, /Yaa Boateng<\/td><td>\+233302123456<\/td><td>–<\/td><td>Main St 1, Flat 2, GA1 Accra/);
  // Prayer: private by default, and a hidden name stays hidden from members.
  const kofiPhone = client(), kofiLink = (await admin(`/people/${kofi}/invite`, {})).body.match(/\/join\/[\w-]+/)[0]; await kofiPhone(kofiLink, {});
  await kofiPhone('/community/prayer', { body: 'Private need' }); await kofiPhone('/community/prayer', { body: 'Shared need', shared: '1', anonymous: '1' });
  const pr = await db.all('SELECT id FROM prayers ORDER BY id'), ld = await leader('/community/prayer'), ad = await admin('/community/prayer');
  assert.doesNotMatch(ld.body, /Private need|Kofi/); assert.match(ld.body, /A member[^]*Shared need/); assert.match(ad.body, /Kofi[^]*Private need/);
  assert.equal((await leader(`/community/prayer/${pr[0].id}/prayed`, {})).status, 404); assert.equal((await leader(`/community/prayer/${pr[1].id}/delete`, {})).status, 403);
  await leader(`/community/prayer/${pr[1].id}/prayed`, {}); assert.match((await kofiPhone('/community/prayer')).body, /I prayed \(1\)/);
  await kofiPhone(`/community/prayer/${pr[1].id}/answered`, { answer: 'Thank God' }); assert.match((await leader('/community/prayer?show=answered')).body, /Thank God/);
  assert.match((await admin(`/people/${kofi}`)).body, /Private need/); assert.equal((await guest('/community/prayer')).to, '/community/login');
  // Devotionals: later ones stay hidden, and unsafe links are refused.
  const dv = { title: 'Hope', scripture: 'Rom 15:13', day: '2026-01-01', body: 'Text', link: 'https://example.org/s' };
  assert.equal((await admin('/community/devotionals/new', { ...dv, link: 'javascript:alert(1)' })).status, 400); assert.equal((await leader('/community/devotionals/new', dv)).status, 403);
  const d1 = (await admin('/community/devotionals/new', dv)).to, d2 = (await admin('/community/devotionals/new', { ...dv, title: 'Tomorrow', day: '2027-01-01' })).to;
  assert.match((await kofiPhone(d1)).body, /Watch or listen/); assert.equal((await kofiPhone(d2)).status, 404); assert.doesNotMatch((await kofiPhone('/community/devotionals')).body, /Tomorrow/);
  assert.match((await admin(`/messages/new?devotional=${d1.match(/\d+$/)[0]}`)).body, /devotional is ready: Hope/);
  // The week's topic: ready texts fill the empty days, and only admins plan.
  const wk = (x) => admin('/community/weeks', { day: '2026-11-18', ready: '2', topic: '', video: '', ...x });
  assert.equal((await wk({ video: 'javascript:alert(1)' })).status, 400); assert.equal((await wk({ ready: '' })).status, 400);
  assert.equal((await leader('/community/weeks')).status, 403); assert.equal((await leader('/community/weeks', { day: '2026-11-18', ready: '1' })).status, 403);
  const wkUrl = (await wk({ video: 'https://youtu.be/abcdefghijk' })).to; assert.equal((await wk({})).status, 400);
  assert.deepEqual(await db.get('SELECT min(day) AS a, max(day) AS b, count(*) AS n FROM devotionals WHERE day>=? AND day<?', '2026-11-16', '2026-11-30'), { a: '2026-11-16', b: '2026-11-22', n: 7 });
  const real = c.t, future = (await db.get('SELECT id FROM devotionals WHERE day=?', '2026-11-19')).id; assert.equal((await kofiPhone(`/community/devotionals/${future}`)).status, 404);
  assert.equal((await kofiPhone(`/community/devotionals/${future}/talk`, { body: 'x' })).status, 404);
  c.t = Date.UTC(2026, 10, 17, 10);
  const amaPhone = client(); await db.run('INSERT INTO member_sessions VALUES(?,?,?)', createHash('sha256').update('ama-session').digest('hex'), ama, c.t + 9e9);
  const asAma = (p, f) => amaPhone(p, f, { cookie: 'mid=ama-session' }), kDev = (await db.get('SELECT id FROM devotionals WHERE day=?', '2026-11-17')).id, kUrl = `/community/devotionals/${kDev}`;
  const tue = (await asAma('/community/devotionals')).body;
  assert.match(tue, /Peace in hard times[^]*data-video="https:\/\/www\.youtube-nocookie\.com\/embed\/abcdefghijk[^]*In the storm/); assert.match((await asAma('/community')).body, /Read today’s/);
  // The journal belongs to its writer only. Being signed in as them isn't enough: it needs their journal password.
  await db.run("INSERT INTO journal(person_id,day,title,notice) VALUES(?,'2026-11-01','Early','Secret early')", ama); // from before the lock
  assert.match((await asAma(kUrl)).body, /Lock my journal/); assert.doesNotMatch((await asAma('/community/journal')).body, /Secret early/);
  assert.equal((await asAma('/community/journal', { notice: 'Too soon' })).to, '/community/journal');
  for (const bad of [{ password: 'short', again: 'short' }, { password: 'green pastures', again: 'green pasture' }]) assert.equal((await asAma('/community/journal/password', bad)).status, 400);
  const lockRes = await fetch(`${base}/community/journal/password`, { method: 'POST', redirect: 'manual', headers: { cookie: 'mid=ama-session' }, body: new URLSearchParams({ password: 'green pastures', again: 'green pastures', devotional: kDev }) });
  assert.equal(lockRes.headers.get('location'), `${kUrl}#journal`); const jk = lockRes.headers.getSetCookie().find((x) => x.startsWith('jk=')); assert.match(jk, /HttpOnly/); assert.match(jk, /Path=\/community/);
  const own = (p, f) => amaPhone(p, f, { cookie: `mid=ama-session; ${jk.split(';')[0]}` });
  await own(`${kUrl}/journal`, { notice: 'Secret thought', act: '', prayer: 'Help me' }); await own(`${kUrl}/journal`, { notice: 'Secret thought two', act: '', prayer: '' });
  await own('/community/journal', { title: 'Free', notice: 'Own words' });
  const jrows = await db.all('SELECT * FROM journal'); assert.equal(jrows.length, 3); assert.doesNotMatch(JSON.stringify([jrows, await db.all('SELECT * FROM journal_keys')]), /Secret|Own words|Free|Early|storm|green/);
  const jr = jrows.find((x) => x.devotional_id === kDev).id;
  assert.match((await own(kUrl)).body, /Secret thought two/); assert.match((await own('/community/journal?q=SECRET')).body, /Secret thought two[^]*Secret early/); assert.doesNotMatch((await own('/community/journal?q=secret')).body, /Own words/);
  assert.match((await own('/community/journal/download')).body, /Early[^]*In the storm[^]*Secret thought two[^]*Own words/);
  for (const other of [admin, leader, kofiPhone]) for (const u of [kUrl, '/community/journal', '/community/journal/download', `/people/${ama}`, '/community/devotionals']) { const r = await other(u); if (other === admin) assert.ok(r.status < 400); assert.doesNotMatch(r.body, /Secret|Own words/); }
  // An admin opens Ama's personal link: signed in as Ama, but the journal stays shut.
  const spy = client(), sly = (await admin(`/people/${ama}/invite`, {})).body.match(/\/join\/([\w-]+)/)[1]; assert.equal((await spy(`/join/${sly}`, {})).to, '/community');
  for (const u of [kUrl, '/community/journal']) { const r = (await spy(u)).body; assert.match(r, /Your journal is locked/); assert.doesNotMatch(r, /Secret|Own words/); }
  assert.equal((await spy('/community/journal/download')).status, 303); assert.equal((await spy('/community/journal/password', { password: 'new password', again: 'new password' })).status, 400);
  assert.equal((await spy(`/community/journal/${jr}`, { notice: 'changed' })).status, 303); await spy(`/community/journal/${jr}/delete`, {});
  for (let i = 0; i < 10; i++) assert.equal((await spy('/community/journal/unlock', { password: `guess number ${i}` })).status, 400); assert.equal((await spy('/community/journal/unlock', { password: 'green pastures' })).status, 429);
  c.t += 16 * 6e4; await spy('/community/journal/unlock', { password: 'green pastures' }); assert.match((await spy('/community/journal')).body, /Secret thought two/); // the real password opens it on a new phone
  await spy('/community/journal/lock', {}); assert.match((await spy('/community/journal')).body, /Your journal is locked/);
  // Someone else's key doesn't open it, and an entry moved to another person can't be read.
  await admin('/community/journal/password', { password: 'admin secret', again: 'admin secret' }); assert.equal((await admin(`/community/journal/${jr}`, { notice: 'changed' })).status, 400); await admin(`/community/journal/${jr}/delete`, {});
  await admin('/community/journal', { notice: 'Mine' }); await admin('/community/journal/reset', {}); assert.match((await admin('/community/journal')).body, /Lock my journal/);
  assert.equal((await own(`/community/journal/${jr}`, { notice: 'Secret thought two', act: 'Rest' })).status, 303); assert.match((await own('/community/journal')).body, /In the storm[^]*Secret thought two[^]*Rest/);
  assert.equal((await db.get('SELECT count(*) AS n FROM journal')).n, 3);
  // Reading, the run of days and the discussion.
  assert.match((await asAma(kUrl)).body, /1 person has read this/); assert.match((await asAma(kUrl)).body, /You’ve read 1 day\./);
  await asAma(`/community/devotionals/${kDev - 1}/read`, {}); assert.match((await asAma(kUrl)).body, /You’ve read 2 days in a row/);
  await asAma(`${kUrl}/talk`, { body: 'He was in <b>my</b> boat' }); const tk = (await db.get('SELECT id FROM devotional_comments')).id;
  assert.match((await leader(kUrl)).body, /He was in (?!<b>)\S+my/); assert.equal((await leader(`${kUrl}/talk/${tk}/delete`, {})).status, 403);
  assert.match((await admin(wkUrl)).body, /In the storm<\/a><\/td><td>1<\/td><td>1/); await admin(`${kUrl}/talk/${tk}/delete`, {}); assert.equal((await db.all('SELECT id FROM devotional_comments')).length, 0);
  await admin('/community/weeks/reminder', { on: '1', hour: '6', channel: 'sms' }); assert.equal((await db.settings()).devotional_hour, '6'); await admin('/community/weeks/reminder', { hour: '6', channel: 'sms' });
  await admin(`${kUrl}/delete`, {}); assert.match((await own('/community/journal')).body, /In the storm[^]*Secret thought two/); await admin(`${wkUrl}/delete`, {});
  c.t = real;
  // Videos: in parts, 30 seconds at most, and any piece on request.
  const vid = Buffer.alloc(PART + 1000, 5); vid.write('ftyp', 4, 'latin1'); vid[PART + 3] = 9;
  const V = { kind: 'video', seconds: '30.4' }, start = (as, f) => as('/community/media', f);
  assert.match((await start(kofiPhone, { ...V, size: 99, seconds: '31' })).body, /30 seconds/); assert.equal((await start(kofiPhone, { kind: 'video', size: 99 })).status, 400); assert.equal((await start(kofiPhone, { ...V, size: 2e8 })).status, 400);
  const bad = JSON.parse((await start(kofiPhone, { ...V, size: 44 })).body).id; assert.equal((await kofiPhone(`/community/media/${bad}/0`, Buffer.alloc(44, 60))).status, 400); // not a video
  assert.equal((await kofiPhone('/community', { body: 'x', media: String(bad) })).status, 400); assert.equal((await kofiPhone('/community', { body: '', media: '' })).status, 400);
  const v1 = await up(kofiPhone, vid, V); assert.equal((await asAma(`/community/media/${v1}`)).status, 404); // not posted yet
  assert.equal((await asAma('/community', { body: 'stolen', media: String(v1) })).status, 400); assert.equal((await db.all(`SELECT 1 FROM posts WHERE body='stolen'`)).length, 0);
  const vPost = async () => (await db.get('SELECT post_id FROM media WHERE id=?', v1)).post_id;
  // A member's own community and group.
  const made = async (as, f) => (await as('/community/groups', { about: '', ...f })).to, runUrl = await made(kofiPhone, { name: 'Runners', joining: '1' }), run = runUrl.match(/\d+$/)[0];
  assert.equal((await kofiPhone('/community/groups', { name: 'runners', joining: '1' })).status, 400); assert.equal((await leader('/community/groups', { name: 'L', joining: '1' })).status, 403);
  await kofiPhone('/community', { body: 'First run', group: run, media: String(v1) });
  assert.equal((await asAma(`/community/media/${v1}`)).status, 404); assert.equal((await asAma(`/community/${await vPost()}`)).status, 404); // she hasn't joined
  assert.match((await asAma('/community/groups')).body, /Runners/); assert.doesNotMatch((await asAma(runUrl)).body, /Remove|Owner/); assert.equal((await asAma(`${runUrl}/join`, {})).to, `/community?group=${run}`);
  const piece = await amaPhone(`/community/media/${v1}`, undefined, { cookie: 'mid=ama-session', range: `bytes=${PART - 2}-${PART + 3}` });
  assert.equal(piece.status, 206); assert.equal(piece.type, 'video/mp4'); assert.equal(piece.range, `bytes ${PART - 2}-${PART + 3}/${vid.length}`); assert.deepEqual([...piece.bytes], [5, 5, 5, 5, 5, 9]);
  assert.ok((await asAma(`/community/media/${v1}`)).bytes.equals(vid)); assert.equal((await amaPhone(`/community/media/${v1}`, undefined, { range: 'bytes=99999999-', cookie: 'mid=ama-session' })).status, 416);
  // One reaction each: change it, then take it back. Comments have them too.
  const vp = await vPost(), rx = async () => (await db.all('SELECT emoji FROM likes WHERE post_id=?', vp)).map((r) => r.emoji);
  await asAma(`/community/${vp}/like`, { emoji: '🙏' }); await asAma(`/community/${vp}/like`, { emoji: '❤️' }); assert.deepEqual(await rx(), ['❤️']); assert.match((await kofiPhone(`/community/${vp}`)).body, /aria-label="Love, 1"/);
  await asAma(`/community/${vp}/like`, { emoji: '❤️' }); assert.deepEqual(await rx(), []); await asAma(`/community/${vp}/like`, { emoji: '<b>' }); assert.deepEqual(await rx(), ['👍']);
  await asAma(`/community/${vp}/comments`, { body: 'Yes 🎉' }); const cm = (await db.get('SELECT id FROM comments WHERE post_id=?', vp)).id; await kofiPhone(`/community/${vp}/comments/${cm}/like`, { emoji: '😂' }); assert.match((await asAma(`/community/${vp}`)).body, /Yes 🎉[^]*aria-label="Funny, 1"/);
  // Only the owner and admins manage it, and only their own group.
  for (const [u, f] of [['', { name: 'Mine', joining: '1' }], ['/delete', {}], [`/members/${kofi}/remove`, {}]]) assert.equal((await asAma(runUrl + u, f)).status, 403);
  await asAma('/community', { body: 'Spam', group: run }); const spam = (await db.get(`SELECT id FROM posts WHERE body='Spam'`)).id; await asAma('/community', { body: 'Whole church' }); const wide = (await db.get(`SELECT id FROM posts WHERE body='Whole church'`)).id;
  assert.equal((await kofiPhone(`/community/${wide}/delete`, {})).status, 403); assert.equal((await kofiPhone(`/community/${wide}/pin`, {})).status, 403); assert.equal((await asAma(`/community/${spam}/pin`, {})).status, 403);
  await kofiPhone(`/community/${spam}/delete`, {}); assert.equal((await asAma(`/community/${spam}`)).status, 404);
  await kofiPhone(`${runUrl}/members/${ama}/remove`, {}); assert.equal((await asAma(`/community/${vp}`)).status, 404);
  const askUrl = await made(kofiPhone, { name: 'Couples', joining: '2' }); await asAma(`${askUrl}/join`, {}); assert.match((await asAma(askUrl)).body, /Cancel my request/); assert.doesNotMatch((await asAma('/community')).body, /group=\d+">Couples/);
  assert.equal((await asAma(`${askUrl}/requests/${ama}/yes`, {})).status, 403); assert.match((await kofiPhone('/community/groups')).body, /1 waiting to join/);
  await kofiPhone(`${askUrl}/requests/${ama}/yes`, {}); assert.match((await asAma(askUrl)).body, /Members[^]*Kofi/);
  // Groups made by admins stay closed and hidden unless an admin opens them.
  const shut = (await db.get('SELECT id FROM groups WHERE joining=0 AND NOT EXISTS(SELECT 1 FROM group_members WHERE group_id=groups.id AND person_id=?)', ama)).id;
  assert.equal((await asAma(`/community/groups/${shut}`)).status, 404); assert.equal((await asAma(`/community/groups/${shut}/join`, {})).status, 404);
  // Deleting a group removes its files from the store.
  const { key } = await db.get('SELECT key FROM media WHERE id=?', v1); assert.ok(core.files.m.has(`${key}/1`));
  await kofiPhone(`${runUrl}/delete`, {}); await core.tick(); assert.ok(![...core.files.m.keys()].some((k) => k.startsWith(key))); assert.equal(await db.get('SELECT 1 FROM media WHERE id=?', v1), undefined);
  await db.run('DELETE FROM groups WHERE name=?', 'Couples');
  // The church app: open to everyone, and only admins change it.
  const open = ['/', '/home', '/mission', '/watch', '/visit', '/give', '/whats-on'];
  for (const u of open) assert.equal((await guest(u)).status, 200, u);
  for (const u of ['/site', '/events', '/people', '/reports']) assert.equal((await guest(u)).to, '/login', u); assert.equal((await leader('/site')).status, 403); assert.equal((await guest('/site', { site_address: 'x' })).to, '/login');
  await db.set('iban', 'BE68539007547034'); await db.set('iban_name', 'F8 Church');
  for (const u of ['/home', '/watch']) { const seen = (await guest(u)).body; assert.match(seen, /href="\/community\/devotionals"/); assert.doesNotMatch(seen, /F8Manage|href="\/login"/); assert.match((await admin(u)).body, /href="\/">F8Manage/); }
  for (const u of open) assert.doesNotMatch((await asAma(u)).body, /F8Manage/, u); // nor to members
  assert.match((await guest('/community/login')).body, /href="\/login">Church team sign-in/);
  assert.match((await guest('/give')).body, /BE\d\d [^]*F8 Church/); const qr1 = (await guest('/give/qr?type=Tithe&amount=25')).bytes, qr2 = (await guest('/give/qr?type=Tithe&amount=26')).bytes; assert.ok(!qr1.equals(qr2)); assert.ok(qr1.includes('<svg'));
  await admin('/events/new', { title: 'Open night', starts: '2027-02-01T19:00', place: 'Hall', details: '', listed: '1' }); await admin('/events/new', { title: 'Team only', starts: '2027-02-01T19:00', place: 'Hall', details: '' });
  const feed = JSON.parse((await guest('/site.json')).body); assert.deepEqual(feed.events.map((e) => e.title), ['Open night']); assert.deepEqual(Object.keys(feed.events[0]), ['title', 'place', 'details', 'at', 'url']); assert.equal(feed.weekly[0].name, 'Bible Study');
  const on = (await guest('/whats-on')).body; assert.match(on, /Open night/); assert.doesNotMatch(on, /Team only/); assert.match(on, /Bible Study/);
  assert.equal((await admin('/site/sermons', { title: 'T', speaker: 'S', day: '2026-12-01', link: 'https://evil.example/x' })).status, 400);
  await admin('/site/sermons', { title: 'New <sermon>', speaker: 'S', day: '2026-12-01', link: 'https://open.spotify.com/episode/6g2WNasYKAFbjoh3X7PJoF?si=1' }); assert.match((await guest('/watch')).body, /New &#60;sermon&#62;[^]*data-video="https:\/\/open\.spotify\.com\/embed\/episode\/6g2WNasYKAFbjoh3X7PJoF"/);
  assert.equal((await guest('/flyer')).to, '/f8/flyer.jpg');
  const jpgUrl = `data:image/jpeg;base64,${JPG.toString('base64')}`; assert.equal((await admin('/site/flyer', { accent: '#111111', flyer: jpgUrl })).status, 400); assert.equal((await admin('/site/flyer', { accent: 'red;}', flyer: '' })).status, 400);
  await admin('/site/flyer', { accent: '#55cc99', flyer: jpgUrl }); assert.ok((await guest('/flyer')).bytes.equals(JPG)); assert.match((await guest('/home')).body, /--main:#55cc99/);
  // Pledges: members see only their own, and gifts count towards them.
  const drv = (await treasurer('/giving/pledges', { name: 'Building fund', goal: '1000', details: '', due: '' })).to, drvId = drv.match(/\d+$/)[0];
  assert.equal((await treasurer('/giving/pledges', { name: 'building FUND' })).status, 400); assert.equal((await leader(drv)).status, 403);
  await kofiPhone(`/community/pledges/${drvId}`, { amount: '200' }); await treasurer(`${drv}/people`, { person: `Ama #${ama}`, amount: '50' });
  await treasurer('/giving/new', { person: `Kofi #${kofi}`, amount: '80', day: '2026-11-08', kind: 'other', method: 'cash', drive: drvId });
  const csvP = 'Datum;Bedrag;Naam;Rekening;Mededeling\n09/11/2026;20,00;X;;Gift BUILDING fund\n';
  await treasurer('/giving/import/save', { csv: csvP, day: '0', amount: '1', payer: '2', iban: '3', message: '4', kind: 'tithe' });
  assert.match((await kofiPhone('/community/pledges')).body, /You pledged €200\.00 and have given €80\.00/); assert.match((await treasurer(drv)).body, /€250\.00[^]*€100\.00[^]*10% of/);
  assert.match((await admin('/reports/pledges/csv')).body, /"Building fund","Kofi"[^\n]*"200\.00","80\.00","120\.00"/);
  const g80 = (await db.get('SELECT id FROM gifts WHERE cents=8000')).id; assert.match((await treasurer(`/giving/gift/${g80}`)).body, /Towards a pledge/);
  await db.run('DELETE FROM gifts WHERE cents IN (8000,2000)');
  // Birthdays: on the form, in an import, on the home page and in the report.
  const born = { name: 'Bea', status: 'member', bday: '3', bmonth: '11', byear: '1990' };
  assert.equal((await admin('/people/new', { ...born, bday: '31' })).status, 400); await admin('/people/new', born);
  assert.match((await admin('/')).body, /Bea<\/a><\/td><td>3 November<\/td><td>36/);
  const bcsv = 'Name,Phone,Date of Birth\nCee,0244000091,11/25/1985\nDee,0244000092,3/4/2001\n';
  assert.match((await admin('/people/import', { csv: bcsv })).body, /25 November 1985[^]*4 March 2001/);
  await admin('/people/import/save', { csv: bcsv, name: '0', phone: '1', birthday: '2' });
  assert.match((await admin('/reports/birthdays/csv')).body, /"March","4","Dee"[^]*"November","3","Bea"[^\n]*"1990","36"[^]*"November","25","Cee"/);
  // Reports: every one opens, prints and downloads, and people without the right account can't see them.
  const keys = [...(await admin('/reports')).body.matchAll(/href="\/reports\/(\w+)"/g)].map((m) => m[1]), dates = 'from=2026-10-01&to=2026-12-01';
  assert.equal(keys.length, 16);
  for (const k of keys) for (const p of ['', '/print', '/csv', '/xlsx']) assert.equal((await admin(`/reports/${k}${p}?${dates}&group=${cellId}&status=member`)).status, 200, k + p);
  c.t = SUN + 5 * 864e5;
  assert.match((await admin(`/reports/attendees/csv?${dates}`)).body, /"2026-11-01","S","Jan","\+31612345678"/);
  assert.match((await admin(`/reports/givers/csv?${dates}`)).body, /"Kofi"[^\n]*"1030\.50"/);
  assert.doesNotMatch((await admin('/reports/attendees/csv?from=2026-11-02&to=2026-11-06')).body, /Jan|Concert/);
  assert.equal((await admin(`/reports/all/xlsx?${dates}`)).status, 200);
  assert.equal((await admin('/reports/attendance?from=2026-02-31&to=x')).status, 200); assert.equal((await admin('/reports/nope')).status, 404);
  assert.equal((await treasurer(`/reports/gifts/xlsx?${dates}`)).status, 200); assert.equal((await treasurer('/reports/attendees/csv')).status, 404);
  assert.equal((await leader('/reports')).status, 403); assert.equal((await guest('/reports/members/csv')).to, '/login');
  c.t = SUN;
  await admin(`/people/${kofi}/delete`, {});
  assert.deepEqual(await db.get('SELECT count(*) AS n, max(payer) AS payer, max(iban) AS iban FROM gifts WHERE cents IN (102050,1000)'), { n: 2, payer: '', iban: '' });
  assert.equal((await guest(`/webhooks/tick/${secret}`, {})).status, 202);
});
