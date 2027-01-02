import express from 'express';
import { once } from 'node:events';
import { token } from './db.js';

/** Files travel and are stored in parts this big, because hosts limit the size of one request. */
export const PART = 2 * 1024 * 1024;
const MAX = { photo: PART, video: 100 * 1024 * 1024 }, MAX_POSTER = 250_000, MAX_SECONDS = 30, DAY = 864e5;
const parts = (size) => Math.ceil(size / PART);
const isJpeg = (b) => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF;
/** The file's own first bytes decide what it is, never its name. */
const typeOf = (kind, b) => (kind === 'photo' ? (isJpeg(b) ? 'image/jpeg' : null)
  : b.toString('latin1', 4, 8) === 'ftyp' ? 'video/mp4' : b.readUInt32BE(0) === 0x1A45DFA3 ? 'video/webm' : null);

/** Keeps files in memory, for the demo and the tests. */
export const memoryFiles = () => { const m = new Map(); return { m, set: async (k, v) => { m.set(k, v); }, get: async (k) => m.get(k) ?? null, del: async (k) => { m.delete(k); } }; };

/** Removes files that no post uses any more. */
export async function sweepMedia(db, files, now) {
  for (const x of await db.all('SELECT id,key,size FROM media WHERE post_id IS NULL AND created_at<? LIMIT 50', now - DAY)) {
    for (let i = 0; i < parts(x.size); i++) await files.del(`${x.key}/${i}`);
    await db.run('DELETE FROM media WHERE id=?', x.id);
  }
}
/** Call before deleting posts: their files go in the next sweep instead of a day later. */
export const dropMedia = (db, where, ...a) => db.run(`UPDATE media SET created_at=0 WHERE post_id IN (SELECT id FROM posts WHERE ${where})`, ...a);

export function mediaRoutes(app, { db, core, viewer, limit, who, int, now }) {
  const { files } = core, no = (res, error, status = 400) => res.status(status).json({ error });
  const OWN = 'coalesce(person_id,0)=? AND coalesce(user_id,0)=?', ids = (req) => [req.me.person_id ?? 0, req.me.user_id ?? 0];
  app.post('/community/media', viewer, limit(60, 60, who), async (req, res) => {
    const kind = req.body.kind === 'video' ? 'video' : 'photo', size = int(req.body.size, 0, 1e12);
    if (!size) return no(res, 'That file is empty.');
    if (size > MAX[kind]) return no(res, kind === 'video' ? 'That video is bigger than 100 MB. Make it shorter, or share a YouTube link.' : 'That photo is too big.');
    // The browser measures the length. Part of a second over still counts as 30.
    if (kind === 'video' && !(Number.parseFloat(req.body.seconds) < MAX_SECONDS + 1)) return no(res, 'Videos can be up to 30 seconds long.');
    const p = Buffer.from(String(req.body.poster ?? '').replace(/^data:image\/jpeg;base64,/, ''), 'base64');
    const { id } = await db.get('INSERT INTO media(person_id,user_id,key,kind,size,poster,created_at) VALUES(?,?,?,?,?,?,?) RETURNING id', req.me.person_id, req.me.user_id, token(), kind, size, kind === 'video' && isJpeg(p) && p.length <= MAX_POSTER ? p : null, now());
    res.json({ id });
  });
  app.post('/community/media/:id/:part', viewer, express.raw({ type: 'application/octet-stream', limit: PART }), async (req, res) => {
    const m = await db.get(`SELECT * FROM media WHERE id=? AND post_id IS NULL AND ${OWN}`, int(req.params.id, 0, 1e9), ...ids(req)), part = int(req.params.part, 0, 1e6), b = req.body;
    if (!m) return no(res, 'That upload no longer exists.', 404);
    if (part < m.got) return res.json({ ok: true }); // sent twice after a lost answer
    if (part !== m.got || part >= parts(m.size) || !Buffer.isBuffer(b) || b.length !== Math.min(PART, m.size - part * PART)) return no(res, 'The upload was interrupted. Try again.');
    const type = part ? m.type : b.length > 12 ? typeOf(m.kind, b) : null;
    if (!type) return no(res, m.kind === 'video' ? 'That video type doesn’t work here. Save it as MP4.' : 'That photo couldn’t be used. Try another one.');
    await files.set(`${m.key}/${part}`, b);
    await db.run('UPDATE media SET got=got+1, type=? WHERE id=? AND got=?', type, m.id, part);
    res.json({ ok: true });
  });

  /** A file is as visible as its post. Before it is posted, only the sender sees it. */
  const file = async (req, res, next) => {
    req.file = await db.get(`SELECT m.* FROM media m LEFT JOIN posts x ON x.id=m.post_id WHERE m.id=? AND (x.id IS NOT NULL AND (x.group_id IS NULL OR x.group_id=ANY(?::int[])) OR x.id IS NULL AND coalesce(m.person_id,0)=? AND coalesce(m.user_id,0)=?)`, int(req.params.id, 0, 1e9), req.me.groups.map((g) => g.id), ...ids(req));
    req.file && req.file.got === parts(req.file.size) ? next() : res.status(404).end();
  };
  const keep = (res) => res.set('Cache-Control', 'private, max-age=86400');
  app.get('/community/media/:id/poster', viewer, file, (req, res) => (req.file.poster ? keep(res).type('image/jpeg').send(Buffer.from(req.file.poster)) : res.status(404).end()));
  // Phones only play a video when the server can send any piece of it on request.
  app.get('/community/media/:id', viewer, file, async (req, res) => {
    const { key, size, type } = req.file, r = req.range(size, { combine: true });
    keep(res).set({ 'Accept-Ranges': 'bytes', 'Content-Type': type });
    if (r === -1) return res.status(416).set('Content-Range', `bytes */${size}`).end();
    const { start, end } = Array.isArray(r) && r.type === 'bytes' && r.length === 1 ? r[0] : { start: 0, end: size - 1 };
    if (Array.isArray(r) && r.type === 'bytes' && r.length === 1) res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`);
    res.set('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD') return res.end();
    for (let i = Math.floor(start / PART); i <= Math.floor(end / PART) && !res.destroyed; i++) {
      const b = await files.get(`${key}/${i}`);
      if (!b) return res.headersSent ? res.destroy() : res.removeHeader('Content-Length') ?? res.status(404).end();
      if (!res.write(b.subarray(Math.max(0, start - i * PART), end - i * PART + 1)) && !res.destroyed) await Promise.race([once(res, 'drain'), once(res, 'close')]).catch(() => {});
    }
    res.end();
  });

  /** Ties finished uploads to a post. Returns how many there were. */
  const attach = (req, postId, list) => db.run(`UPDATE media SET post_id=? WHERE id=ANY(?::int[]) AND post_id IS NULL AND created_at>? AND got=(size+${PART - 1})/${PART} AND ${OWN}`, postId, list, now() - DAY / 2, ...ids(req));
  return { attach };
}
