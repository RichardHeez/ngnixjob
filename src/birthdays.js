import { parseDay } from './giving.js';

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const two = (n) => String(n).padStart(2, '0');
const real = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
const leap = (y) => real(y, 2, 29);

/** 'MM-DD' plus an optional year, or null when it isn't a possible date of birth. */
export function birthdayOf(d, m, y, today) {
  [d, m, y] = [Number(d), Number(m), y ? Number(y) : null];
  if (y && y < 1900) y = null; // Apple writes 1604 when the year is unknown
  if (![d, m].every(Number.isInteger) || m < 1 || m > 12 || !real(y ?? 2000, m, d)) return null;
  if (y && (!Number.isInteger(y) || `${y}-${two(m)}-${two(d)}` > today)) return null;
  return { birthday: `${two(m)}-${two(d)}`, birth_year: y };
}
const NUMBERS = /^(\d{1,2})[-/. ](\d{1,2})(?:[-/. ](\d{4}))?\b/;
/** American files write 03/25/1990. One date like that means the whole column is written that way. */
export function monthFirst(values) {
  const all = values.map((v) => String(v).trim().match(NUMBERS)).filter(Boolean);
  return all.some((m) => +m[2] > 12) && !all.some((m) => +m[1] > 12);
}
export function parseBirthday(v, today, us = false) {
  const s = String(v ?? '').trim();
  let m;
  if (!s) return null;
  if ((m = s.match(/^--(\d\d)-?(\d\d)/))) return birthdayOf(m[2], m[1], null, today);
  if ((m = s.match(/^(\d{4})(\d\d)(\d\d)\b/))) return birthdayOf(m[3], m[2], m[1], today);
  if (/^\d{4}\D/.test(s)) { const iso = parseDay(s); return iso && birthdayOf(iso.slice(8), iso.slice(5, 7), iso.slice(0, 4), today); }
  if ((m = s.match(NUMBERS))) return us ? birthdayOf(m[2], m[1], m[3], today) : birthdayOf(m[1], m[2], m[3], today);
  const month = (w) => 1 + MONTHS.findIndex((n) => w.length > 2 && n.toLowerCase().startsWith(w.toLowerCase()));
  if ((m = s.match(/^(\d{1,2})[-/. ]+([a-z]+)\.?(?:[-/, ]+(\d{4}))?/i))) return birthdayOf(m[1], month(m[2]), m[3], today);
  if ((m = s.match(/^([a-z]+)\.? +(\d{1,2})(?:[, ]+(\d{4}))?/i))) return birthdayOf(m[2], month(m[1]), m[3], today);
  return null;
}
export const showBirthday = (p) => (p.birthday ? `${+p.birthday.slice(3)} ${MONTHS[+p.birthday.slice(0, 2) - 1]}${p.birth_year ? ` ${p.birth_year}` : ''}` : '');
/** The birthdays to celebrate on a day. 29 February moves to the 28th when there is no 29th. */
export const celebratedOn = (iso) => [iso.slice(5), ...(iso.endsWith('-02-28') && !leap(+iso.slice(0, 4)) ? ['02-29'] : [])];
/** People with a birthday in the coming days, soonest first. */
export function upcoming(people, today, days) {
  const at = Array.from({ length: days }, (_, i) => new Date(Date.parse(today) + i * 864e5).toISOString().slice(0, 10));
  return at.flatMap((iso) => people.filter((p) => celebratedOn(iso).includes(p.birthday)).map((p) => ({ ...p, on: iso, turns: p.birth_year ? +iso.slice(0, 4) - p.birth_year : null })));
}
