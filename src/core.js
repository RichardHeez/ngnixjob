import { token } from './db.js';
import { sha } from './lib.js';
import { reference, showIban } from './giving.js';
import { memoryFiles, sweepMedia } from './media.js';
import { celebratedOn } from './birthdays.js';
import { dayNumber, fromLocal, localMs } from './lib.js';

const DAY = 864e5;
export const EARLY = 60 * 60e3; // check-in opens an hour before the start
export const LATE = 135 * 60e3; // and stays open after the end, for people who scan later: until 17:00 for a service that ends at 14:45
const STUCK = 10 * 60e3;

export const fillText = (text, person, s) => text.replaceAll('{first_name}', person.name.split(/\s+/)[0])
  .replaceAll('{name}', person.name).replaceAll('{church}', s.church_name)
  .replaceAll('{giving_reference}', reference(person.id)).replaceAll('{iban}', showIban(s.iban));

export function makeCore(db, { senders = {}, files = memoryFiles(), baseUrl, now = Date.now, onNextDue = async () => {} }) {
  /** The service people check in to: the one running, else the next one that is open, else the one that just ended. */
  const currentService = () => db.get(
    `SELECT * FROM services WHERE cancelled=0 AND starts_at-?::bigint<=? AND ends_at+?::bigint>=?
     ORDER BY ends_at<?, starts_at<=? DESC, CASE WHEN starts_at<=? THEN -starts_at ELSE starts_at END LIMIT 1`,
    EARLY, now(), LATE, now(), now(), now(), now());

  /** Queue one message per person, skipping anyone who has not agreed or has no address. */
  async function queue(people, { kind, channel, body, subject = '', sendAt = now(), campaignId = null }) {
    const s = await db.settings();
    // Each person gets their own sign-in link, usable once.
    const links = new Map(), link = (p) => { const t = token(); links.set(sha(t), p.id); return `${baseUrl}/join/${t}`; };
    const rows = people.filter((p) => p.consent && (channel === 'email' ? p.email : p.phone)).map((p) => ({
      id: p.id, body: fillText(body, p, s).replaceAll(/(?:\{community_link\})/g, () => link(p)) + (channel === 'email' ? `\n\nStop these emails: ${baseUrl}/u/${p.token}` : ''),
    }));
    if (!rows.length) return 0;
    if (links.size) await db.run('INSERT INTO member_links SELECT x.hash, x.id, ?::bigint FROM json_to_recordset(?::json) AS x(hash text, id int)', sendAt + 14 * DAY, JSON.stringify([...links].map(([hash, id]) => ({ hash, id }))));
    return db.run(`INSERT INTO messages(campaign_id,person_id,kind,channel,subject,body,send_at)
      SELECT ?::int, x.id, ?::text, ?::text, ?::text, x.body, ?::bigint FROM json_to_recordset(?::json) AS x(id int, body text)`,
      campaignId, kind, channel, subject, sendAt, JSON.stringify(rows));
  }

  async function addFollowup(person, kind, reason) {
    await db.run(`INSERT INTO followups(person_id,kind,reason,assignee_id,created_at)
      VALUES(?,?,?,(SELECT g.leader_id FROM group_members m JOIN groups g ON g.id=m.group_id WHERE m.person_id=? AND g.leader_id IS NOT NULL ORDER BY g.kind='cell' DESC, g.id LIMIT 1),?)`, person.id, kind, reason, person.id, now());
  }

  const addPerson = (p) => db.get('INSERT INTO people(name,phone,email,address,status,consent,notes,token,created_at,birthday,birth_year) VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING *',
    p.name, p.phone || null, p.email || null, p.address || '', p.status || 'visitor', p.consent ? 1 : 0, p.notes || '', token(), now(), p.birthday || '', p.birth_year ?? null);

  /**
   * Adds many people at once. Someone saved earlier with only a name gets their phone and email from the new file.
   * Returns {left, filled}: the rows left out because that person is already saved, and how many were completed.
   */
  async function importPeople(rows, consent) {
    const seen = new Set(), list = rows.map((r) => ({ ...r, token: token() }));
    const filled = [];
    const saved = await db.tx(async () => {
      // Without a phone number, the same name and email means the same person.
      const same = (p) => `${p.name}|${p.email}`.toLowerCase();
      const nameOf = (p) => p.name.toLowerCase().replace(/\s+/g, ' '), before = await db.all('SELECT id,name,phone,email,token FROM people');
      const by = (rows) => rows.reduce((m, p) => m.set(nameOf(p), [...(m.get(nameOf(p)) ?? []), p]), new Map());
      const phones = new Set(before.map((p) => p.phone)), names = by(before), incoming = by(list);
      for (const p of before) if (!p.phone) seen.add(same(p));
      for (const p of list) {
        // Only when the name is clear on both sides: one such person saved, and one in the file.
        const [old, ...others] = names.get(nameOf(p)) ?? [];
        if (!old || others.length || incoming.get(nameOf(p)).length > 1 || old.phone || (p.phone && phones.has(p.phone))) continue;
        if (!(p.phone || p.email) || (old.email && (!p.phone || (p.email && p.email !== old.email)))) continue;
        await db.run(`UPDATE people SET phone=?, email=coalesce(email,?), address=CASE WHEN address='' THEN ? ELSE address END, notes=CASE WHEN notes='' THEN ? ELSE notes END, birth_year=CASE WHEN birthday='' THEN ? ELSE birth_year END, birthday=CASE WHEN birthday='' THEN ? ELSE birthday END, consent=CASE WHEN email IS NULL AND ?::int=1 THEN 1 ELSE consent END WHERE id=?`,
          p.phone, p.email, p.address ?? '', p.notes ?? '', p.birth_year ?? null, p.birthday ?? '', consent ? 1 : 0, old.id);
        p.token = old.token; filled.push(p);
      }
      const known = (p) => !p.phone && !p.email && names.has(nameOf(p));
      const fresh = list.filter((p) => !filled.includes(p) && !known(p)).filter((p) => p.phone || (!seen.has(same(p)) && seen.add(same(p)))), json = JSON.stringify(fresh);
      const added = await db.all(`INSERT INTO people(name,phone,email,address,status,notes,birthday,birth_year,consent,token,created_at)
        SELECT x.name, x.phone, x.email, x.address, x.status, x.notes, coalesce(x.birthday,''), x.birth_year, ?::int, x.token, ?::bigint
        FROM json_to_recordset(?::json) AS x(name text, phone text, email text, address text, status text, notes text, birthday text, birth_year int, token text)
        ON CONFLICT DO NOTHING RETURNING token`, consent ? 1 : 0, now(), json);
      for (const [key, table, link] of [['groups', 'groups', 'group_members(group_id,person_id)'], ['roles', 'church_roles', 'person_roles(role_id,person_id)']]) {
        const pairs = JSON.stringify([...fresh, ...filled].flatMap((p) => p[key].map((name) => ({ name, token: p.token }))));
        await db.run(`INSERT INTO ${table}(name) SELECT DISTINCT ON (lower(name)) name FROM json_to_recordset(?::json) AS x(name text) ON CONFLICT DO NOTHING`, pairs);
        await db.run(`INSERT INTO ${link} SELECT t.id, p.id FROM json_to_recordset(?::json) AS x(name text, token text)
          JOIN people p ON p.token=x.token JOIN ${table} t ON lower(t.name)=lower(x.name) ON CONFLICT DO NOTHING`, pairs);
      }
      return added;
    });
    const ok = new Set([...saved, ...filled].map((r) => r.token));
    return { left: list.filter((r) => !ok.has(r.token)), filled: filled.length };
  }

  /** Records attendance, at the service open now or the one given in `at`. Returns {result: 'ok'|'again'|'unknown'|'closed', person, service}. */
  function checkIn({ person, phone, name, address, consent, guests = 0, method, at }) {
    return db.tx(async () => {
      const service = at ?? await currentService();
      if (!service) return { result: 'closed' };
      let first = 0;
      if (!person) {
        // Two taps on a slow phone must not create the same person twice.
        await db.run('SELECT pg_advisory_xact_lock(hashtext(?))', phone);
        person = await db.get('SELECT * FROM people WHERE phone=?', phone);
      }
      if (!person) {
        if (!name) return { result: 'unknown', service };
        person = await addPerson({ name, phone, address, consent });
        first = 1;
      }
      const added = await db.run('INSERT INTO attendance VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING', service.id, person.id, guests, first, method, now());
      if (!added) return { result: 'again', person, service };
      if (first) {
        await addFollowup(person, 'first_time', `First visit: ${service.name}`);
        const s = await db.settings();
        if (s.welcome_on === '1') await queue([person], { kind: 'welcome', channel: s.auto_channel, body: s.welcome_text });
      }
      // Filling in an old record says nothing about whether someone is missing now.
      if (service.starts_at < now() - 14 * DAY) return { result: 'ok', person, service, first };
      await db.run(`UPDATE followups SET status='done', closed_at=?, note=trim(note||' Came back.') WHERE person_id=? AND kind='absent' AND status='open'`, now(), person.id);
      await db.run(`UPDATE messages SET status='cancelled' WHERE person_id=? AND kind='absent' AND status='queued'`, person.id);
      return { result: 'ok', person, service, first };
    });
  }

  /** Checks someone in to a group meeting. Returns the same shape as checkIn. */
  function joinMeeting(meeting, { person, phone, name, address, consent }) {
    return db.tx(async () => {
      if (!person) {
        await db.run('SELECT pg_advisory_xact_lock(hashtext(?))', phone);
        person = await db.get('SELECT * FROM people WHERE phone=?', phone);
      }
      if (!person) {
        if (!name) return { result: 'unknown' };
        person = await addPerson({ name, phone, address, consent });
        // New to the church: they join this group, so its head follows them up.
        await db.run('INSERT INTO group_members VALUES(?,?)', meeting.group_id, person.id);
        await addFollowup(person, 'first_time', `First visit: ${meeting.name}`);
      }
      const added = await db.run('INSERT INTO meeting_people VALUES(?,?) ON CONFLICT DO NOTHING', meeting.id, person.id);
      return { result: added ? 'ok' : 'again', person, service: meeting };
    });
  }

  async function optOut(personId) {
    await db.run('UPDATE people SET consent=0 WHERE id=?', personId);
    await db.run(`UPDATE messages SET status='cancelled' WHERE person_id=? AND status='queued'`, personId);
  }

  /** Create the coming week's services from the weekly schedule. */
  async function planServices() {
    const tz = (await db.settings()).timezone;
    const midnight = dayNumber(now(), tz) * DAY;
    for (const s of await db.all('SELECT * FROM schedules')) {
      const [hh, mm] = s.time.split(':').map(Number);
      for (let i = 0; i < 8; i++) {
        const day = midnight + i * DAY;
        if (new Date(day).getUTCDay() !== s.weekday) continue;
        const start = fromLocal(day + hh * 36e5 + mm * 6e4, tz);
        const end = start + s.minutes * 6e4;
        if (end > now()) await db.run('INSERT INTO services(schedule_id,name,starts_at,ends_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING', s.id, s.name, start, end);
      }
    }
  }

  /** Check-in is open all day every Sunday until the church sets its own times. Added once, so it can be removed. */
  const startSundays = () => db.tx(async () => {
    if (!await db.run(`INSERT INTO settings VALUES('sundays_added','1') ON CONFLICT DO NOTHING`)) return;
    if (!await db.get('SELECT 1 FROM schedules WHERE weekday=0')) await db.run(`INSERT INTO schedules(name,weekday,time,minutes) VALUES('Sunday service',0,'08:00',840)`);
    await planServices();
  });

  /**
   * Once check-in for a service has closed, flag anyone whose last attendance is N service-weeks back.
   * Services with no check-ins are ignored: an internet outage must not mark everyone absent.
   */
  async function processEnded() {
    for (const svc of await db.all('SELECT * FROM services WHERE processed=0 AND cancelled=0 AND ends_at<? ORDER BY ends_at', now() - LATE)) {
      await db.tx(async () => {
        // The row lock lets only one server copy process each service.
        if (!await db.run('UPDATE services SET processed=1 WHERE id=? AND processed=0', svc.id)) return;
        if (!await db.get('SELECT 1 FROM attendance WHERE service_id=? LIMIT 1', svc.id)) return;
        const s = await db.settings(), tz = s.timezone, need = +s.absent_weeks;
        const held = (await db.all(`SELECT starts_at FROM services s WHERE cancelled=0 AND ends_at<=? AND starts_at>?
          AND EXISTS(SELECT 1 FROM attendance WHERE service_id=s.id)`, svc.ends_at, svc.ends_at - 400 * DAY)).map((r) => dayNumber(r.starts_at, tz));
        const people = await db.all(`SELECT * FROM (SELECT p.*, max(v.starts_at) AS last_at FROM people p JOIN attendance a ON a.person_id=p.id
          JOIN services v ON v.id=a.service_id WHERE p.status<>'inactive' GROUP BY p.id) x
          WHERE NOT EXISTS(SELECT 1 FROM followups f WHERE f.person_id=x.id AND f.kind='absent' AND f.created_at>x.last_at)`);
        const tomorrow9 = fromLocal((Math.floor(localMs(now(), tz) / DAY) + 1) * DAY + 9 * 36e5, tz);
        const absent = [];
        for (const p of people) {
          const last = dayNumber(p.last_at, tz);
          const missed = new Set(held.map((d) => Math.floor((d - last) / 7)).filter((w) => w >= 1)).size;
          if (missed < need) continue;
          await addFollowup(p, 'absent', `Missed ${missed} week${missed > 1 ? 's' : ''} in a row`);
          absent.push(p);
        }
        if (s.absent_on === '1') await queue(absent, { kind: 'absent', channel: s.auto_channel, body: s.absent_text, sendAt: tomorrow9 });
      });
    }
  }

  /** Reminds people of the day's devotional, once, at the hour the admin chose. Returns when to look again. */
  async function remindDevotional() {
    const s = await db.settings();
    if (s.devotional_on !== '1') return null;
    const local = localMs(now(), s.timezone), today = Math.floor(local / DAY), hour = (local % DAY) / 36e5, at = (d) => fromLocal(d * DAY + s.devotional_hour * 36e5, s.timezone);
    if (hour < +s.devotional_hour) return at(today);
    const day = new Date(local).toISOString().slice(0, 10), d = await db.get('SELECT * FROM devotionals WHERE day=? ORDER BY id LIMIT 1', day);
    // A reminder that is hours late is no use, for example when it was only just switched on.
    if (d && hour < +s.devotional_hour + 2 && await db.run(`INSERT INTO settings VALUES('devotional_day',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value<>excluded.value`, day)) {
      const title = d.title + (d.scripture && ` (${d.scripture})`);
      await queue(await db.all(`SELECT * FROM people WHERE status<>'inactive'`), { kind: 'devotional', channel: s.devotional_channel, subject: `Today: ${d.title}`, body: `Hi {first_name}, today's devotional is ${title}. Read it with us: ${baseUrl}/community/devotionals` });
    }
    return at(today + 1);
  }

  /** Sends birthday wishes once a day, from 9:00. Returns when to look again. */
  async function greetBirthdays() {
    const s = await db.settings();
    if (s.birthday_on !== '1') return null;
    const local = localMs(now(), s.timezone), today = Math.floor(local / DAY), hour = (local % DAY) / 36e5, nine = (d) => fromLocal(d * DAY + 9 * 36e5, s.timezone);
    if (hour < 9) return nine(today);
    // Too late in the evening to text people. The stored day lets only one server copy send.
    if (hour < 21 && await db.run(`INSERT INTO settings VALUES('birthdays_day',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value<>excluded.value`, String(today))) {
      const people = await db.all(`SELECT * FROM people WHERE birthday=ANY(?::text[]) AND status<>'inactive'`, celebratedOn(new Date(local).toISOString().slice(0, 10)));
      await queue(people, { kind: 'birthday', channel: s.auto_channel, body: s.birthday_text });
    }
    return nine(today + 1);
  }

  async function sendDue() {
    const due = await db.all(`SELECT m.*, p.phone, p.email, p.consent FROM messages m JOIN people p ON p.id=m.person_id
      WHERE m.status='queued' AND m.send_at<=? ORDER BY m.send_at, m.id LIMIT 100`, now());
    const finish = (id, status, error = '') => db.run('UPDATE messages SET status=?, error=?, sent_at=? WHERE id=?', status, error, now(), id);
    const one = async (m) => {
      const to = m.channel === 'email' ? m.email : m.phone;
      // Claim first, so a crash can never send the same message twice.
      if (!await db.run(`UPDATE messages SET status='sending', sent_at=? WHERE id=? AND status='queued'`, now(), m.id)) return;
      if (!m.consent || !to) return finish(m.id, 'cancelled');
      if (!senders[m.channel]) return finish(m.id, 'test');
      let error;
      try { await senders[m.channel]({ to, subject: m.subject, body: m.body }); } catch (e) { error = String(e.message).slice(0, 300); }
      await finish(m.id, error ? 'failed' : 'sent', error);
    };
    for (let i = 0; i < due.length; i += 10) await Promise.all(due.slice(i, i + 10).map(one));
    return due.length;
  }

  async function round() {
    // Interrupted mid-send: the outcome is unknown, so leave the retry to a person.
    await db.run(`UPDATE messages SET status='failed', error='The app stopped while sending. It may or may not have been sent.' WHERE status='sending' AND sent_at<?`, now() - STUCK);
    await planServices();
    await processEnded();
    const daily = [await greetBirthdays(), await remindDevotional()].filter(Boolean);
    while (await sendDue() === 100);
    await sweepMedia(db, files, now()).catch((e) => console.error('Could not remove old files:', e));
    const { due } = await db.get(`SELECT least((SELECT min(send_at) FROM messages WHERE status='queued'),
      (SELECT min(sent_at)+?::bigint FROM messages WHERE status='sending'),
      (SELECT min(ends_at)+?::bigint FROM services WHERE processed=0 AND cancelled=0), ?::bigint) AS due`, STUCK + 1000, LATE + 1000, daily.length ? Math.min(...daily) : null);
    await onNextDue(due);
  }
  let running = null, again = false;
  /** Do everything that is due. A call made while one is running gets a fresh round afterwards. */
  function tick() {
    if (running) { again = true; return running; }
    running = (async () => { do { again = false; await round(); } while (again); })().finally(() => { running = null; });
    return running;
  }

  return { db, currentService, checkIn, joinMeeting, queue, addPerson, importPeople, optOut, planServices, startSundays, tick, now, baseUrl, senders, files };
}
