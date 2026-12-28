import { localDb } from '../scripts/local-db.js';
import { makeCore } from '../src/core.js';

export const DAY = 864e5, SUN = Date.UTC(2026, 10, 1, 9); // Sunday 1 Nov 2026, 09:00 in Accra
export async function setup(t, senders = {}) {
  const { db, stop } = await localDb(), c = { t: SUN };

  await db.set('country', 'GH'); await db.set('timezone', 'Africa/Accra');
  const core = makeCore(db, { senders, baseUrl: 'http://x', now: () => c.t, onNextDue: async (due) => { c.due = due; } });
  const service = async (at, mins = 120) => (await db.get('INSERT INTO services(name,starts_at,ends_at) VALUES(?,?,?) RETURNING id', 'S', at, at + mins * 6e4)).id;
  t.after(async () => { await core.tick(); await stop(); });
  return { c, db, core, service };
}
export const open = (db, kind) => db.all(`SELECT * FROM followups WHERE kind=? AND status='open'`, kind);
