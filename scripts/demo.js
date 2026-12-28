// Runs the app with made-up people so you can look around. Nothing is saved or sent.
import { openDb } from '../src/db.js';
import { makeCore } from '../src/core.js';
import { makeApp } from '../src/app.js';
import { hashPassword } from '../src/lib.js';

const port = Number(process.env.PORT || 3000), DAY = 864e5, real = Date.now();
let clock = null;
const db = openDb(':memory:');
const core = makeCore(db, { baseUrl: process.env.BASE_URL || `http://localhost:${port}`, now: () => clock ?? Date.now() });
db.set('church_name', 'Demo Chapel');
db.set('absent_on', '1');
const user = (n, e, r) => db.run('INSERT INTO users(name,email,password,role) VALUES(?,?,?,?)', n, e, hashPassword('demo-password'), r).lastInsertRowid;
user('Demo Admin', 'admin@example.com', 'admin');
const leader = user('Demo Leader', 'leader@example.com', 'leader');
const groups = ['Choir', 'Youth', 'Ushers'].map((g, i) => db.run('INSERT INTO groups(name,leader_id) VALUES(?,?)', g, i === 1 ? leader : null).lastInsertRowid);
const first = ['Ama', 'Kofi', 'Esi', 'Yaw', 'Abena', 'Kwame', 'Efua', 'Kojo', 'Akua', 'Nii'], last = ['Mensah', 'Owusu', 'Boateng', 'Asante', 'Addo', 'Osei'];
clock = real - 80 * DAY;
const people = Array.from({ length: 60 }, (_, i) => core.addPerson({ name: `${first[i % 10]} ${last[Math.floor(i / 10)]}`, phone: `+23320000${String(1000 + i)}`, status: 'member', consent: i % 7 !== 0, group_id: groups[i % 5] }));
const service = (name, start) => db.run('INSERT INTO services(name,starts_at,ends_at) VALUES(?,?,?)', name, start, start + 150 * 6e4).lastInsertRowid;
for (let w = 11; w >= 0; w--) {
  const start = w ? real - w * 7 * DAY : real - 20 * 6e4;
  const id = service('Sunday service', start);
  clock = start + 5 * 6e4;
  people.forEach((person, i) => { if ((i * 7 + w * 3) % 10 < 8 - (w > 6 ? 2 : 0) && !(i % 15 === 4 && w < 4)) core.checkIn({ person, guests: i % 6 === 0 ? 2 : 0, method: 'qr' }); });
  for (let k = 0; k < (w % 3) + 1; k++) core.checkIn({ phone: `+2335500${String(10000 + w * 10 + k)}`, name: `${first[(w + k) % 10]} Visitor`, consent: true, method: 'qr' });
  if (w < 4) db.run('UPDATE services SET headcount=(SELECT sum(1+guests)+6 FROM attendance WHERE service_id=?) WHERE id=?', id, id);
  clock = start + (w ? 3 * 36e5 : 20 * 6e4);
  await core.tick();
}
clock = null;
db.run('INSERT INTO events(slug,title,details,place,starts_at) VALUES(?,?,?,?,?)', 'demo-night', 'Night of worship', 'An evening of music and prayer.\nBring a friend.', 'Main hall', real + 9 * DAY);
db.run('INSERT INTO schedules(name,weekday,time,minutes) VALUES(?,?,?,?)', 'Midweek prayer', 3, '18:30', 90);
await core.tick();
setInterval(() => core.tick().catch(console.error), 3000);
makeApp(db, core).listen(port, () => console.log(`Demo at http://localhost:${port}  Sign in: admin@example.com / demo-password`));
