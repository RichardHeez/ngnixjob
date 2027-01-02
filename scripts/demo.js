// Runs the app with made-up people so you can look around. Nothing is saved or sent.
import { localDb } from './local-db.js';
import { makeCore } from '../src/core.js';
import { makeApp } from '../src/app.js';
import { hashPassword } from '../src/lib.js';
import { reference } from '../src/giving.js';

const port = Number(process.env.PORT || 3000), DAY = 864e5, real = Date.now();
let clock = null;
const { db } = await localDb();
const core = makeCore(db, { baseUrl: `http://localhost:${port}`, now: () => clock ?? Date.now() });
await db.set('church_name', 'Demo Chapel');
await db.set('absent_on', '1');
await db.set('iban', 'BE68539007547034'); // the well-known example account number
const pw = hashPassword('demo-password');
const user = async (n, e, r) => (await db.get('INSERT INTO users(name,email,password,role) VALUES(?,?,?,?) RETURNING id', n, e, pw, r)).id;
await user('Demo Admin', 'admin@example.com', 'admin');
await user('Demo Treasurer', 'treasurer@example.com', 'treasurer');
const leader = await user('Demo Leader', 'leader@example.com', 'leader');
const groups = [];
for (const g of ['Choir', 'Youth', 'Ushers']) groups.push((await db.get('INSERT INTO groups(name) VALUES(?) RETURNING id', g)).id);
const first = ['Ama', 'Lucas', 'Emma', 'Yaw', 'Marie', 'Kwame', 'Louise', 'Noah', 'Akua', 'Arthur'], last = ['Mensah', 'Peeters', 'Dubois', 'Janssens', 'Addo', 'Maes'];
clock = real - 80 * DAY;
const people = [];
for (let i = 0; i < 60; i++) people.push(await core.addPerson({ name: `${first[i % 10]} ${last[Math.floor(i / 10)]}`, phone: `+3247000${1000 + i}`, status: 'member', consent: i % 7 !== 0 }));
for (let w = 11; w >= 0; w--) {
  const start = w ? real - w * 7 * DAY : real - 20 * 6e4;
  const { id } = await db.get('INSERT INTO services(name,starts_at,ends_at) VALUES(?,?,?) RETURNING id', 'Sunday service', start, start + 150 * 6e4);
  clock = start + 5 * 6e4;
  const here = people.map((p, i) => ({ id: p.id, guests: i % 6 === 0 ? 2 : 0 })).filter((_, i) => (i * 7 + w * 3) % 10 < 8 - (w > 6 ? 2 : 0) && !(i % 15 === 4 && w < 4));
  await db.run(`INSERT INTO attendance SELECT ?::int, x.id, x.guests, 0, 'qr', ?::bigint FROM json_to_recordset(?::json) AS x(id int, guests int)`, id, clock, JSON.stringify(here));
  for (let k = 0; k < (w % 3) + 1; k++) await core.checkIn({ phone: `+324800${10000 + w * 10 + k}`, name: `${first[(w + k) % 10]} Visitor`, consent: true, method: 'qr' });
  if (w < 4) await db.run('UPDATE services SET headcount=(SELECT sum(1+guests)+6 FROM attendance WHERE service_id=?) WHERE id=?', id, id);
  clock = start + (w ? 3 * 36e5 : 20 * 6e4);
  await core.tick();
}
clock = null;
for (const [i, p] of people.entries()) if (groups[i % 5]) await db.run('INSERT INTO group_members VALUES(?,?)', groups[i % 5], p.id);
const isoDay = (n) => new Date(real - n * DAY).toISOString().slice(0, 10);
const lesson = (await db.get('INSERT INTO teachings(title,scripture,day,body) VALUES(?,?,?,?) RETURNING id', 'Remaining in the vine', 'John 15:1-8', isoDay(2), 'What does it mean to remain in Christ in an ordinary week?\n\nTalk about it\n1. Where do you notice growth?\n2. What gets in the way?')).id;
for (const [i, name] of ['Cell Brussels North', 'Cell Leuven'].entries()) {
  const members = people.slice(i * 9, i * 9 + 9);
  const g = (await db.get('INSERT INTO groups(name,kind,head_id,leader_id,meets,place) VALUES(?,?,?,?,?,?) RETURNING id', name, 'cell', members[0].id, i ? null : leader, i ? 'Thursdays at 20:00' : 'Wednesdays at 19:30', i ? 'At the Maes home' : 'Community room')).id;
  for (const p of members) await db.run('INSERT INTO group_members VALUES(?,?)', g, p.id);
  for (const w of [0, 1, 2]) {
    const m = (await db.get('INSERT INTO meetings(group_id,day,teaching_id,notes) VALUES(?,?,?,?) RETURNING id', g, isoDay(w * 7), w ? null : lesson, w ? 'Good discussion. Pray for new jobs and exams.' : '')).id;
    for (const p of members.slice(0, 5 + w)) await db.run('INSERT INTO meeting_people VALUES(?,?)', m, p.id);
  }
}
for (const [i, [name, duties]] of [['Usher', 'Welcome people at the door.\nHelp them find a seat.'], ['Worship leader', 'Choose songs and lead the team.'], ['Cell group head', 'Lead the weekly meeting and care for members.']].entries()) {
  const r = (await db.get('INSERT INTO church_roles(name,duties) VALUES(?,?) RETURNING id', name, duties)).id;
  for (const p of people.slice(i * 2, i * 2 + 2)) await db.run('INSERT INTO person_roles VALUES(?,?,?)', r, p.id, i ? '' : 'Main entrance');
}
await db.run('INSERT INTO events(slug,title,details,place,starts_at,listed) VALUES(?,?,?,?,?,1)', 'demo-night', 'Night of worship', 'An evening of music and prayer.\nBring a friend.', 'Main hall', real + 9 * DAY);
await db.run('INSERT INTO schedules(name,weekday,time,minutes) VALUES(?,?,?,?)', 'Sunday service', 0, '12:30', 135);
await db.run('INSERT INTO schedules(name,weekday,time,minutes) VALUES(?,?,?,?)', 'Midweek prayer', 3, '18:30', 90);
for (const [i, name, about, joining] of [[3, 'Young families', 'Playdates, advice and prayer for parents.', 1], [6, 'Running club', 'We run on Saturday mornings. All speeds welcome.', 1], [8, 'Marriage course', 'A closed group for couples on the course.', 2]]) {
  const g = (await db.get('INSERT INTO groups(name,about,joining,owner_id,head_id) VALUES(?,?,?,?,?) RETURNING id', name, about, joining, people[i].id, people[i].id)).id;
  for (const p of people.slice(i, i + 4 + i)) await db.run('INSERT INTO group_members VALUES(?,?)', g, p.id);
}
for (const [i, body, group] of [[3, 'Thank you to everyone who helped at the food table on Sunday. We served 62 families!', null], [11, 'Please pray for my mother. She has surgery on Thursday.', null], [2, 'Who can bring drinks on Wednesday?', 4]]) {
  const { id } = await db.get('INSERT INTO posts(group_id,person_id,body,created_at) VALUES(?,?,?,?) RETURNING id', group, people[i].id, body, real - (4 - i % 3) * 36e5);
  for (const [k, p] of people.slice(20, 23 + i).entries()) await db.run('INSERT INTO likes(post_id,person_id,emoji) VALUES(?,?,?)', id, p.id, ['❤️', '🙏', '👍'][k % 3]);
  await db.run('INSERT INTO comments(post_id,person_id,body,created_at) VALUES(?,?,?,?)', id, people[5].id, 'Count me in.', real - 36e5);
}
for (const [i, p] of people.entries()) if (i % 2) await db.run('UPDATE people SET birthday=?, birth_year=? WHERE id=?', new Date(real + (i * 6 - 5) * DAY).toISOString().slice(5, 10), 1955 + i, p.id);
for (const [i, body, shared, anon] of [[4, 'Please pray for my job interview on Friday.', 1, 0], [9, 'Pray for peace in our family.', 1, 1], [15, 'I would like to talk with a pastor.', 0, 0]]) await db.run('INSERT INTO prayers(person_id,body,shared,anonymous,created_at) VALUES(?,?,?,?,?)', people[i].id, body, shared, anon, real - i * 36e5);
await db.run('INSERT INTO devotionals(day,title,scripture,body,link) VALUES(?,?,?,?,?)', isoDay(0), 'Peace that stays', 'John 14:27', 'Jesus gives a peace that does not depend on the day we are having.\n\nWhere do you need it today?', 'https://example.com/sermon');
const { TOPICS } = await import('../src/topics.js'), monday = new Date(Date.parse(isoDay(0)) - ((new Date(isoDay(0)).getUTCDay() + 6) % 7) * DAY);
await db.run('INSERT INTO weeks(monday,topic,scripture,intro,video) VALUES(?,?,?,?,?)', monday.toISOString().slice(0, 10), TOPICS[2].topic, TOPICS[2].scripture, TOPICS[2].intro, 'https://youtu.be/aaaaaaaaaaa');
for (const [i, [title, scripture, body, question, prayer]] of TOPICS[2].days.entries()) { const d = new Date(+monday + i * DAY).toISOString().slice(0, 10); if (d !== isoDay(0)) await db.run('INSERT INTO devotionals(day,title,scripture,body,question,prayer) VALUES(?,?,?,?,?,?)', d, title, scripture, body, question, prayer); }
await db.run('UPDATE devotionals SET question=?, prayer=? WHERE day=?', 'Where do you need his peace today?', 'Jesus, I receive your peace today. Amen.', isoDay(0));
for (const p of people.slice(0, 14)) await db.run('INSERT INTO devotional_reads(devotional_id,person_id) SELECT id,? FROM devotionals WHERE day<=?', p.id, isoDay(0));
await db.run('INSERT INTO devotional_comments(devotional_id,person_id,body,created_at) SELECT id,?,?,? FROM devotionals WHERE day=?', people[4].id, 'I needed this before my exam today.', real - 36e5, isoDay(0));
const fund = (await db.get('INSERT INTO drives(name,details,goal) VALUES(?,?,?) RETURNING id', 'Building fund', 'A new roof for the main hall.', 1000000)).id;
for (const p of people.slice(0, 6)) await db.run('INSERT INTO pledges VALUES(?,?,?,?)', fund, p.id, 50000, real);
const day = (n) => new Date(real - n * DAY).toISOString().slice(0, 10);
for (let i = 0; i < 40; i++) await db.run('INSERT INTO gifts(person_id,cents,day,kind,method,payer,message,created_at) VALUES(?,?,?,?,?,?,?,?)',
  people[i % 14].id, 2000 + (i * 1700) % 15000, day(i * 4), i % 3 ? 'tithe' : 'offering', i % 4 ? 'bank' : 'cash', people[i % 14].name, i % 4 ? reference(people[i % 14].id) : '', real);
await db.run(`INSERT INTO gifts(cents,day,kind,method,payer,iban,message,created_at) VALUES(7500,?,'tithe','bank','PEETERS LUCAS','BE71096123456769','Tiende',?)`, day(3), real);
await db.run('UPDATE gifts SET drive_id=? WHERE id%4=0', fund);
await core.tick();
setInterval(() => core.tick().catch(console.error), 3000);
makeApp(db, core).listen(port, () => console.log(`Demo at http://localhost:${port}  Sign in: admin@example.com / demo-password`));
