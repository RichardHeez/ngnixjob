import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, token } from './db.js';
import { makeCore } from './core.js';
import { makeSenders } from './providers.js';
import { makeApp } from './app.js';

const env = process.env, port = Number(env.PORT || 3000), dir = env.DATA_DIR || './data';
const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const db = openDb(join(dir, 'church.db'));
const core = makeCore(db, { senders: makeSenders(env), baseUrl });
core.recover();

const setupCode = db.get('SELECT 1 FROM users') ? null : token(9);
const server = makeApp(db, core, { setupCode, trustProxy: Number(env.TRUST_PROXY || 0) }).listen(port, (err) => {
  if (err) throw err;
  console.log(`F8Manage is running at ${baseUrl}`);
  if (setupCode) console.log(`First-time setup: open ${baseUrl}/setup and enter this code: ${setupCode}`);
});
const work = () => core.tick().catch((e) => console.error('Background work failed:', e));
work();
const timer = setInterval(work, 10000);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { clearInterval(timer); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
