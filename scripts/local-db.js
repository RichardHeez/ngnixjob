import { NetlifyDB } from '@netlify/database-dev';
import { getDatabase } from '@netlify/database';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';

/** An empty in-memory Postgres with the real schema, for the demo and the tests. */
export async function localDb() {
  const server = new NetlifyDB({ logger: () => {} });
  const connectionString = await server.start();
  // Without this each local query waits about 40 ms for a TCP acknowledgement.
  server.server?.on('connection', (socket) => socket.setNoDelay(true));
  await server.applyMigrations(fileURLToPath(new URL('../netlify/database/migrations', import.meta.url)));
  const { pool } = getDatabase({ connectionString });
  const db = openDb(pool);
  await db.init();
  return { db, stop: async () => { await pool.end(); await server.stop(); } };
}
