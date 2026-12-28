import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { countryForCode } from './countries.js';

export const token = (n = 24) => randomBytes(n).toString('base64url');

const DEFAULTS = {
  church_name: 'Our Church',
  country: 'BE',
  timezone: 'Europe/Brussels',
  absent_weeks: '3',
  auto_channel: 'sms',
  welcome_on: '1',
  welcome_text: 'Hi {first_name}, thank you for worshipping with us at {church} today. We are glad you came!',
  absent_on: '0',
  absent_text: 'Hi {first_name}, we have missed you at {church}. Is there anything we can pray with you about?',
};

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
  PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users(
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','leader')));
  CREATE TABLE IF NOT EXISTS sessions(
    hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS groups(
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    leader_id INTEGER REFERENCES users(id) ON DELETE SET NULL);
  CREATE TABLE IF NOT EXISTS people(
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT UNIQUE, email TEXT,
    status TEXT NOT NULL DEFAULT 'visitor' CHECK(status IN ('visitor','member','inactive')),
    group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
    consent INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
    token TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS schedules(
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, weekday INTEGER NOT NULL, time TEXT NOT NULL, minutes INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS services(
    id INTEGER PRIMARY KEY, schedule_id INTEGER REFERENCES schedules(id) ON DELETE SET NULL,
    name TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
    headcount INTEGER, cancelled INTEGER NOT NULL DEFAULT 0, processed INTEGER NOT NULL DEFAULT 0,
    UNIQUE(schedule_id, starts_at));
  CREATE TABLE IF NOT EXISTS attendance(
    service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    guests INTEGER NOT NULL DEFAULT 0, first_time INTEGER NOT NULL DEFAULT 0,
    method TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(service_id, person_id));
  CREATE INDEX IF NOT EXISTS attendance_person ON attendance(person_id);
  CREATE TABLE IF NOT EXISTS followups(
    id INTEGER PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, reason TEXT NOT NULL, assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'open', note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, closed_at INTEGER);
  CREATE TABLE IF NOT EXISTS campaigns(
    id INTEGER PRIMARY KEY, nonce TEXT NOT NULL UNIQUE, channel TEXT NOT NULL, audience TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, send_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS messages(
    id INTEGER PRIMARY KEY, campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    channel TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued', error TEXT NOT NULL DEFAULT '', send_at INTEGER NOT NULL, sent_at INTEGER);
  CREATE INDEX IF NOT EXISTS messages_queue ON messages(status, send_at);
  CREATE TABLE IF NOT EXISTS events(
    id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
    place TEXT NOT NULL DEFAULT '', starts_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS rsvps(
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE, phone TEXT NOT NULL,
    name TEXT NOT NULL, guests INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, PRIMARY KEY(event_id, phone));
  `);
  const put = db.prepare('INSERT OR IGNORE INTO settings VALUES(?,?)');
  const old = db.prepare(`SELECT value FROM settings WHERE key='country_code'`).get();
  if (old) { put.run('country', countryForCode(old.value)); db.exec(`DELETE FROM settings WHERE key='country_code'`); }
  for (const [k, v] of Object.entries(DEFAULTS)) put.run(k, v);
  put.run('webhook_secret', token());

  const cache = new Map();
  const q = (sql) => cache.get(sql) ?? cache.set(sql, db.prepare(sql)).get(sql);
  return {
    get: (sql, ...a) => q(sql).get(...a),
    all: (sql, ...a) => q(sql).all(...a),
    run: (sql, ...a) => q(sql).run(...a),
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try { const r = fn(); db.exec('COMMIT'); return r; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    settings: () => Object.fromEntries(q('SELECT key,value FROM settings').all().map((r) => [r.key, r.value])),
    set: (k, v) => q('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v)),
    close: () => db.close(),
  };
}
