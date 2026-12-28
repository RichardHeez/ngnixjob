import { token } from './db.js';
import { dayNumber, fromLocal, localMs } from './lib.js';

const DAY = 864e5;
export const EARLY = 60 * 60e3; // check-in opens an hour before the start

export function makeCore(db, { senders = {}, baseUrl, now = Date.now }) {
  /** Between back-to-back services, people count towards the one already running. */
  const currentService = () => db.get(
    `SELECT * FROM services WHERE cancelled=0 AND starts_at-?<=? AND ends_at>=?
     ORDER BY starts_at<=? DESC, CASE WHEN starts_at<=? THEN -starts_at ELSE starts_at END LIMIT 1`,
    EARLY, now(), now(), now(), now());

  const fill = (text, person, s) => text.replaceAll('{first_name}', person.name.split(/\s+/)[0])
    .replaceAll('{name}', person.name).replaceAll('{church}', s.church_name);

  function queue(person, { kind, channel, body, subject = '', sendAt = now(), campaignId = null }) {
    if (!person.consent || !(channel === 'email' ? person.email : person.phone)) return false;
    let text = fill(body, person, db.settings());
    if (channel === 'email') text += `\n\nStop these emails: ${baseUrl}/u/${person.token}`;
    db.run('INSERT INTO messages(campaign_id,person_id,kind,channel,subject,body,send_at) VALUES(?,?,?,?,?,?,?)',
      campaignId, person.id, kind, channel, subject, text, sendAt);
    return true;
  }

  function addFollowup(person, kind, reason) {
    const leader = person.group_id && db.get('SELECT leader_id FROM groups WHERE id=?', person.group_id)?.leader_id;
    db.run('INSERT INTO followups(person_id,kind,reason,assignee_id,created_at) VALUES(?,?,?,?,?)', person.id, kind, reason, leader || null, now());
  }

  const addPerson = (p) => {
    const r = db.run('INSERT INTO people(name,phone,email,status,group_id,consent,notes,token,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      p.name, p.phone || null, p.email || null, p.status || 'visitor', p.group_id || null, p.consent ? 1 : 0, p.notes || '', token(), now());
    return db.get('SELECT * FROM people WHERE id=?', r.lastInsertRowid);
  };

  /** Records attendance. Returns {result: 'ok'|'again'|'unknown'|'closed', person, service}. */
  function checkIn({ person, phone, name, consent, guests = 0, method }) {
    return db.tx(() => {
      const service = currentService();
      if (!service) return { result: 'closed' };
      person ??= db.get('SELECT * FROM people WHERE phone=?', phone);
      let first = 0;
      if (!person) {
        if (!name) return { result: 'unknown', service };
        person = addPerson({ name, phone, consent });
        first = 1;
      }
      const added = db.run('INSERT OR IGNORE INTO attendance VALUES(?,?,?,?,?,?)', service.id, person.id, guests, first, method, now()).changes;
      if (!added) return { result: 'again', person, service };
      if (first) {
        addFollowup(person, 'first_time', `First visit: ${service.name}`);
        const s = db.settings();
        if (s.welcome_on === '1') queue(person, { kind: 'welcome', channel: s.auto_channel, body: s.welcome_text });
      }
      db.run(`UPDATE followups SET status='done', closed_at=?, note=trim(note||' Came back.') WHERE person_id=? AND kind='absent' AND status='open'`, now(), person.id);
      db.run(`UPDATE messages SET status='cancelled' WHERE person_id=? AND kind='absent' AND status='queued'`, person.id);
      return { result: 'ok', person, service };
    });
  }

  function optOut(personId) {
    db.run('UPDATE people SET consent=0 WHERE id=?', personId);
    db.run(`UPDATE messages SET status='cancelled' WHERE person_id=? AND status='queued'`, personId);
  }

  /** Create the coming week's services from the weekly schedule. */
  function planServices() {
    const tz = db.settings().timezone;
    const midnight = dayNumber(now(), tz) * DAY;
    for (const s of db.all('SELECT * FROM schedules')) {
      const [hh, mm] = s.time.split(':').map(Number);
      for (let i = 0; i < 8; i++) {
        const day = midnight + i * DAY;
        if (new Date(day).getUTCDay() !== s.weekday) continue;
        const start = fromLocal(day + hh * 36e5 + mm * 6e4, tz);
        const end = start + s.minutes * 6e4;
        if (end > now()) db.run('INSERT OR IGNORE INTO services(schedule_id,name,starts_at,ends_at) VALUES(?,?,?,?)', s.id, s.name, start, end);
      }
    }
  }

  /**
   * After a service ends, flag anyone whose last attendance is N service-weeks back.
   * Services with no check-ins are ignored: an internet outage must not mark everyone absent.
   */
  function processEnded() {
    for (const svc of db.all('SELECT * FROM services WHERE processed=0 AND cancelled=0 AND ends_at<? ORDER BY ends_at', now())) {
      db.tx(() => {
        db.run('UPDATE services SET processed=1 WHERE id=?', svc.id);
        if (!db.get('SELECT 1 FROM attendance WHERE service_id=?', svc.id)) return;
        const s = db.settings(), tz = s.timezone, need = +s.absent_weeks;
        const held = db.all(`SELECT starts_at FROM services s WHERE cancelled=0 AND ends_at<=? AND starts_at>?
          AND EXISTS(SELECT 1 FROM attendance WHERE service_id=s.id)`, svc.ends_at, svc.ends_at - 400 * DAY).map((r) => dayNumber(r.starts_at, tz));
        const people = db.all(`SELECT p.*, max(v.starts_at) last FROM people p JOIN attendance a ON a.person_id=p.id
          JOIN services v ON v.id=a.service_id WHERE p.status<>'inactive' GROUP BY p.id`);
        const tomorrow9 = fromLocal((Math.floor(localMs(now(), tz) / DAY) + 1) * DAY + 9 * 36e5, tz);
        for (const p of people) {
          const last = dayNumber(p.last, tz);
          const missed = new Set(held.map((d) => Math.floor((d - last) / 7)).filter((w) => w >= 1)).size;
          if (missed < need || db.get(`SELECT 1 FROM followups WHERE person_id=? AND kind='absent' AND created_at>?`, p.id, p.last)) continue;
          addFollowup(p, 'absent', `Missed ${missed} week${missed > 1 ? 's' : ''} in a row`);
          if (s.absent_on === '1') queue(p, { kind: 'absent', channel: s.auto_channel, body: s.absent_text, sendAt: tomorrow9 });
        }
      });
    }
  }

  async function sendDue() {
    const due = db.all(`SELECT m.*, p.phone, p.email, p.consent FROM messages m JOIN people p ON p.id=m.person_id
      WHERE m.status='queued' AND m.send_at<=? ORDER BY m.send_at, m.id LIMIT 100`, now());
    const finish = (id, status, error = '') => db.run('UPDATE messages SET status=?, error=?, sent_at=? WHERE id=?', status, error, now(), id);
    const one = async (m) => {
      const to = m.channel === 'email' ? m.email : m.phone;
      // Claim first, so a crash can never send the same message twice.
      if (!db.run(`UPDATE messages SET status='sending' WHERE id=? AND status='queued'`, m.id).changes) return;
      if (!m.consent || !to) return finish(m.id, 'cancelled');
      if (!senders[m.channel]) return finish(m.id, 'test');
      try { await senders[m.channel]({ to, subject: m.subject, body: m.body }); finish(m.id, 'sent'); }
      catch (e) { finish(m.id, 'failed', String(e.message).slice(0, 300)); }
    };
    for (let i = 0; i < due.length; i += 10) await Promise.all(due.slice(i, i + 10).map(one));
    return due.length;
  }

  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try { planServices(); processEnded(); while (await sendDue() === 100); }
    finally { busy = false; }
  }
  /** Messages caught mid-send by a restart: outcome unknown, so leave the retry to a person. */
  const recover = () => db.run(`UPDATE messages SET status='failed', error='The app restarted while sending. It may or may not have been sent.' WHERE status='sending'`);

  return { currentService, checkIn, queue, addPerson, optOut, planServices, tick, recover, now, baseUrl, senders };
}
