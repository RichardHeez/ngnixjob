import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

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
  devotional_on: '0',
  devotional_hour: '7',
  devotional_channel: 'email',
  birthday_on: '0',
  birthday_text: 'Happy birthday, {first_name}! We thank God for you. With love, {church}',
  currency: 'EUR',
  iban: '',
  iban_name: '',
  accent: '#ff5a36',
  flyer_at: '0',
  site_address: 'Maantjessteenweg 50, 2170 Merksem',
  site_area: 'Merksem, Antwerp',
  site_weekly: 'Bible Study | Every Wednesday | 19:00 – 20:30 | Digging into scripture together, midweek.\nPrayer Night | Every Friday | 19:00 | Coming together to pray for our church, our families and our city.\nFellowship Night | Every fortnight',
  site_youtube: 'f8church',
  site_youtube_id: 'UC5pAzSTR6sclwMzOxCARXAQ',
};
const INT8 = 20, NUMERIC = 1700;

/** Small query helper over a Postgres pool. Write `?` for each parameter. */
export function openDb(pool) {
  const active = new AsyncLocalStorage(); // the client of the transaction in progress, if any
  const texts = new Map();
  const text = (sql) => {
    if (!texts.has(sql)) { let n = 0; texts.set(sql, sql.replace(/\?/g, () => `$${++n}`)); }
    return texts.get(sql);
  };
  const query = async (sql, args) => {
    const r = await (active.getStore() ?? pool).query(text(sql), args);
    // Postgres returns 64-bit numbers as text; ours (times in ms, counts, cents) all fit a JS number.
    const nums = (r.fields ?? []).filter((f) => f.dataTypeID === INT8 || f.dataTypeID === NUMERIC).map((f) => f.name);
    for (const row of r.rows) for (const n of nums) if (row[n] !== null) row[n] = Number(row[n]);
    return r;
  };
  const db = {
    get: async (sql, ...a) => (await query(sql, a)).rows[0],
    all: async (sql, ...a) => (await query(sql, a)).rows,
    /** Returns how many rows changed. */
    run: async (sql, ...a) => (await query(sql, a)).rowCount,
    async tx(fn) {
      if (active.getStore()) return fn();
      const client = await pool.connect();
      let broken;
      try {
        await client.query('BEGIN');
        const result = await active.run(client, fn);
        await client.query('COMMIT');
        return result;
      } catch (e) {
        await client.query('ROLLBACK').catch((x) => { broken = x; });
        throw e;
      } finally { client.release(broken); }
    },
    async settings() {
      const rows = await db.all('SELECT key,value FROM settings');
      return { ...DEFAULTS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
    },
    set: (k, v) => db.run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v)),
    /** Create this install's secret the first time it runs. */
    init: () => db.run('INSERT INTO settings VALUES(?,?) ON CONFLICT DO NOTHING', 'webhook_secret', token()),
  };
  return db;
}
