import { getDatabase } from '@netlify/database';
import { getStore } from '@netlify/blobs';
import { getContext } from '@netlify/server';
import { openDb } from '../../src/db.js';
import { makeCore } from '../../src/core.js';
import { makeSenders } from '../../src/providers.js';
import { makeApp } from '../../src/app.js';

const baseUrl = (process.env.BASE_URL || process.env.URL || '').replace(/\/+$/, '');
if (!baseUrl) throw new Error('Set BASE_URL to the address of this site.');

const db = openDb(getDatabase().pool);
await db.init();
if (!await db.get('SELECT 1 FROM users LIMIT 1')) console.log(`First-time setup: open ${baseUrl}/setup and enter this code: ${(await db.settings()).setup_code}`);

const core = makeCore(db, {
  senders: makeSenders(), baseUrl,
  // Tells netlify/functions/tick.mjs when to wake this server next.
  onNextDue: (due) => getStore('schedule').setJSON('next', { due }),
});
await core.startSundays();
const background = (work) => getContext().waitUntil(work.catch((e) => console.error('Background work failed:', e)));
makeApp(db, core, { background }).listen(process.env.PORT);

export const config = { region: 'fra' }; // run in the EU
