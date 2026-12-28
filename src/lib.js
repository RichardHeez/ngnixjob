import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const show = (v) => v == null || v === false || v === true ? '' : Array.isArray(v) ? v.map(show).join('') : v instanceof Raw ? v.s : esc(v);
/** HTML template: every interpolated value is escaped unless it is itself h`...` or raw(). */
export const h = (parts, ...vals) => new Raw(parts.reduce((out, p, i) => out + show(vals[i - 1]) + p));

export const sha = (s) => createHash('sha256').update(s).digest('hex');
export function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(pw, salt, 64).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [salt, key] = stored.split(':').map((x) => Buffer.from(x, 'hex'));
  return timingSafeEqual(scryptSync(pw, salt, 64), key);
}

/** Turn what people type (024 412 3456, +233..., 00233...) into +E.164, or null. */
export function normalPhone(input, cc) {
  const s = String(input ?? '').trim();
  let d = s.replace(/\D/g, '');
  if (!d) return null;
  if (/^(whatsapp:)?\s*\+/i.test(s)) { /* already international */ }
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = cc + d.slice(1);
  else if (!(d.startsWith(cc) && d.length >= cc.length + 9)) d = cc + d;
  return /^[1-9]\d{7,14}$/.test(d) ? `+${d}` : null;
}

const formats = new Map();
function parts(ms, tz) {
  if (!formats.has(tz)) formats.set(tz, new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  return Object.fromEntries(formats.get(tz).formatToParts(ms).map((p) => [p.type, +p.value]));
}
/** Local wall time, expressed as if it were UTC; useful for date arithmetic. */
export function localMs(ms, tz) {
  const p = parts(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
export function fromLocal(wall, tz) {
  let t = wall;
  for (let i = 0; i < 3; i++) t += wall - localMs(t, tz);
  return t;
}
/** Parse a datetime-local value in the church's time zone. */
export function parseLocal(s, tz) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s ?? '')) return null;
  const wall = Date.parse(`${s}:00Z`);
  return Number.isNaN(wall) ? null : fromLocal(wall, tz);
}
export const dayNumber = (ms, tz) => Math.floor(localMs(ms, tz) / 864e5);
export const fmt = (ms, tz, o = { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...o }).format(ms);

export function parseCsv(text) {
  const rows = [[]]; let cell = '', quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '"') { if (s[i + 1] === '"') { cell += c; i++; } else quoted = false; } else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  rows.at(-1).push(cell);
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some(Boolean));
}
/** Quote a cell, and stop spreadsheets from running it as a formula. */
export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=@\t\r+-]/.test(s) && !/^\+\d+$/.test(s)) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
}
