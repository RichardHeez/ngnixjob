import { sha, parseCsv } from './lib.js';

export const KINDS = [['tithe', 'Tithe'], ['offering', 'Offering'], ['other', 'Other gift']];
export const METHODS = { bank: 'Bank transfer', cash: 'Cash', other: 'Other' };
const PREFIX = '88';

const check97 = (ten) => String(Number(BigInt(ten) % 97n) || 97).padStart(2, '0');
/** A Belgian structured reference that belongs to one person: +++088/0000/01234+++ */
export function reference(personId) {
  const ten = PREFIX + String(personId).padStart(8, '0');
  const d = ten + check97(ten);
  return `+++${d.slice(0, 3)}/${d.slice(3, 7)}/${d.slice(7)}+++`;
}
/** Finds one of our references in free text. The check digits rule out typing mistakes. */
export function personFromReference(text) {
  for (const m of String(text).matchAll(/(?<!\d)(\d{3})[\s/]?(\d{4})[\s/]?(\d{5})(?!\d)/g)) {
    const d = m[1] + m[2] + m[3], ten = d.slice(0, 10);
    if (ten.startsWith(PREFIX) && d.slice(10) === check97(ten)) return Number(ten.slice(2));
  }
  return null;
}

export function normalIban(v) {
  const s = String(v ?? '').replace(/[\s.-]/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return null;
  const digits = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => c.charCodeAt(0) - 55);
  return BigInt(digits) % 97n === 1n ? s : null;
}
export const showIban = (s) => s.replace(/(.{4})(?=.)/g, '$1 ');

/** Text of a European (EPC) payment QR code. Without an amount, the giver fills it in. */
export const paymentQr = (name, iban, ref, amount = '') => ['BCD', '002', '1', 'SCT', '', name.slice(0, 70), iban, amount && `EUR${amount}`, '', '', ref, ''].join('\n');

/** "1.234,56", "+1,234.56" and "50" all become cents. */
export function parseCents(v) {
  let s = String(v ?? '').replace(/[^\d.,+-]/g, '');
  const sign = s.includes('-') ? -1 : 1;
  s = s.replace(/[+-]/g, '');
  if (!/\d/.test(s)) return null;
  const m = s.match(/^(.*)[.,](\d{1,2})$/);
  const whole = (m ? m[1] : s).replace(/[.,]/g, '') || '0';
  const cents = Number(whole) * 100 + (m ? Number(m[2].padEnd(2, '0')) : 0);
  return Number.isSafeInteger(cents) ? sign * cents : null;
}
export function parseDay(v) {
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/), y, mo, d;
  if (m) [, y, mo, d] = m;
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/))) [, d, mo, y] = m;
  else return null;
  const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const t = Date.parse(`${iso}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(iso) ? iso : null;
}

const plain = (s) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
/** Same words in any order: banks often print "MENSAH AMA". */
export const nameKey = (s) => plain(s).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !['mr', 'mw', 'mevr', 'dhr', 'mme', 'de heer', 'mrs', 'ms'].includes(w)).sort().join(' ');

// Column names used by Belgian banks in Dutch, French and English. First match wins.
const COLUMNS = {
  day: [/^(boekingsdatum|uitvoeringsdatum|datum|date|booking date|transaction date)$/, /comptabilisation|execution|boeking/, /datum|date/],
  amount: [/^(bedrag|montant|amount)/, /^credit/, /bedrag|montant|amount/],
  payer: [/^(naam|nom|name).*(tegenpartij|contrepartie|counterparty)/, /(tegenpartij|contrepartie|counterparty).*(naam|nom|name)/, /^(tegenpartij|contrepartie|counterparty|naam|nom|name|payer)$/],
  iban: [/(rekening|compte|account|iban).*(tegenpartij|contrepartie|counterparty)/, /(tegenpartij|contrepartie|counterparty).*(rekening|compte|account|iban)/, /^(tegenpartij van de verrichting|contrepartie de la transaction)$/],
  message: [/vrije mededeling|communication libre/, /mededeling|communication|message|reference/, /omschrijving|libelle|details|description/],
};
/** Reads a bank's CSV export: finds the separator and the heading row, and guesses the columns. */
export function readBankFile(text) {
  const best = [';', ',', '\t'].map((sep) => [sep, text.split(sep).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = parseCsv(text, best);
  const guess = (head) => Object.fromEntries(Object.entries(COLUMNS).map(([k, tests]) => {
    const names = head.map(plain);
    for (const re of tests) { const i = names.findIndex((n) => re.test(n)); if (i >= 0) return [k, i]; }
    return [k, -1];
  }));
  const at = rows.slice(0, 40).findIndex((r) => { const g = guess(r); return r.length > 2 && g.day >= 0 && g.amount >= 0; });
  if (at < 0) return null;
  return { head: rows[at], rows: rows.slice(at + 1).filter((r) => r.length > 2), columns: guess(rows[at]) };
}

const kindOf = (text, fallback) => {
  const s = plain(text);
  if (/\b(tienden?|dimes?|tithes?|tithing)\b/.test(s)) return 'tithe';
  if (/\b(offer|offers|offerande|offrandes?|offerings?|collecte?)\b/.test(s)) return 'offering';
  return fallback;
};
/** Money received, one entry per line. Payments out are left out. */
export function readGifts(file, columns, { kind, ownIban }) {
  const gifts = [], seen = new Map(); let unreadable = 0;
  for (const r of file.rows) {
    const cell = (k) => (columns[k] >= 0 ? r[columns[k]] ?? '' : '');
    const cents = parseCents(cell('amount')), day = parseDay(cell('day'));
    if (cents !== null && cents <= 0) continue;
    if (cents === null || !day) { if (cell('amount') || !day) unreadable++; continue; }
    // The same line twice in one file is two gifts; the same line in a later file is a repeat.
    const line = r.join('|'), nth = (seen.get(line) ?? 0) + 1;
    seen.set(line, nth);
    const iban = normalIban(cell('iban')), message = cell('message').slice(0, 300);
    gifts.push({ cents, day, payer: cell('payer').slice(0, 120), iban: iban && iban !== ownIban ? iban : '', message, kind: kindOf(message, kind), ref: personFromReference(r.join(' | ')), bank_key: sha(`${line}|${nth}`) });
  }
  return { gifts, unreadable };
}
