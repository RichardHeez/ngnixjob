import { getStore } from '@netlify/blobs';
import { getDatabase } from '@netlify/database';

/**
 * Wakes the server only when something is due (a scheduled message, or a service that has ended).
 * Checking a stored time first keeps the database asleep, which saves credits.
 */
export default async () => {
  const next = await getStore('schedule').get('next', { type: 'json' });
  if (next && (next.due === null || next.due > Date.now())) return;
  const { rows } = await getDatabase().pool.query(`SELECT value FROM settings WHERE key='webhook_secret'`);
  if (!rows[0]) return; // the server has not started for the first time yet
  const base = (process.env.BASE_URL || process.env.URL).replace(/\/+$/, '');
  const r = await fetch(`${base}/webhooks/tick/${rows[0].value}`, { method: 'POST', signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error(`Server answered ${r.status}`);
};

export const config = { schedule: '*/10 * * * *' };
