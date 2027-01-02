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

// Photos and videos stay in the EU. Every call must name the same region.
const store = () => getStore({ name: 'community', region: 'eu-central-1' });
const files = {
  set: async (key, b) => { await store().set(key, new Blob([b])); },
  get: async (key) => { const b = await store().get(key, { type: 'arrayBuffer' }); return b && Buffer.from(b); },
  del: (key) => store().delete(key),
};

const core = makeCore(db, {
  senders: makeSenders(), baseUrl, files,
  // Tells netlify/functions/tick.mjs when to wake this server next.
  onNextDue: (due) => getStore('schedule').setJSON('next', { due }),
});
await core.startSundays();
const background = (work) => getContext().waitUntil(work.catch((e) => console.error('Background work failed:', e)));
makeApp(db, core, { background }).listen(process.env.PORT);

export const config = { region: 'fra' }; // run in the EU
