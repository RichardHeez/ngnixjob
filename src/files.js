import { createRequire } from 'node:module';
import { parseCsv } from './lib.js';

let XLSX; // large, so loaded only when someone imports a spreadsheet
const cell = (c) => {
  if (!c || c.v == null || c.t === 'e') return '';
  if (c.t === 'n' && c.z && XLSX.SSF.is_date(c.z)) {
    const d = XLSX.SSF.parse_date_code(c.v), two = (n) => String(n).padStart(2, '0');
    if (d) return `${d.y}-${two(d.m)}-${two(d.d)}`;
  }
  return String(c.v).trim(); // the stored value, so long phone numbers never become 3.2E+10
};
function sheetRows(data, type = 'buffer') {
  XLSX ??= createRequire(import.meta.url)('@e965/xlsx');
  const book = XLSX.read(data, { type, raw: true, cellNF: true, sheetRows: 20001 });
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    if (!sheet['!ref']) continue;
    const { s, e } = XLSX.utils.decode_range(sheet['!ref']), rows = [];
    for (let r = s.r; r <= e.r; r++) {
      const row = [];
      for (let c = s.c; c <= Math.min(e.c, s.c + 99); c++) row.push(cell(sheet[XLSX.utils.encode_cell({ r, c })]));
      if (row.some(Boolean)) rows.push(row);
    }
    if (rows.length) return rows;
  }
  return [];
}

/** Writes an Excel file. Text stays text, so a name can never run as a formula and phone numbers keep their +. */
export function toXlsx(sheets) {
  XLSX ??= createRequire(import.meta.url)('@e965/xlsx');
  const book = XLSX.utils.book_new();
  const put = (c) => {
    if (c == null || c === '') return null;
    if (c.day) return { t: 'n', v: Date.parse(c.day) / 864e5 + 25569, z: 'dd/mm/yyyy' };
    if (c.cents != null) return { t: 'n', v: c.cents / 100, z: '#,##0.00' };
    if (c.percent != null) return { t: 'n', v: c.percent, z: '0%' };
    return typeof c === 'number' ? { t: 'n', v: c } : { t: 's', v: String(c).slice(0, 32000) };
  };
  for (const { name, rows } of sheets) {
    const sheet = XLSX.utils.aoa_to_sheet(rows.map((r) => r.map(put)));
    sheet['!cols'] = rows[0].map((_, i) => ({ wch: Math.min(45, 2 + rows.reduce((n, r) => Math.max(n, typeof r[i] === 'object' ? 11 : String(r[i] ?? '').length), 8)) }));
    if (rows.length > 1) sheet['!autofilter'] = { ref: sheet['!ref'] };
    XLSX.utils.book_append_sheet(book, sheet, name.slice(0, 31));
  }
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}

/** Phone contacts, vCard 2.1, 3.0 and 4.0. */
function contactRows(text) {
  const lines = text.replace(/=\r?\n(?=[^\r\n]*)/g, '').replace(/\r?\n[ \t]/g, '').split(/\r?\n/), rows = [];
  let c = null;
  for (const line of lines) {
    const m = line.match(/^(?:[\w-]+\.)?([\w-]+)((?:;[^:]*)?):(.*)$/);
    if (!m) continue;
    const key = m[1].toUpperCase();
    let v = m[3];
    if (/quoted-printable/i.test(m[2])) v = Buffer.from(v.replace(/=([0-9A-F]{2})|[^]/gi, (x, hex) => (hex ? x : [...Buffer.from(x)].map((b) => `=${b.toString(16).padStart(2, '0')}`).join(''))).replaceAll('=', ''), 'hex').toString();
    v = v.replace(/\\n/gi, ' ').replace(/\\(.)/g, '$1').trim();
    if (key === 'BEGIN') c = { name: '', n: '', phone: '', email: '', address: '', bday: '' };
    else if (!c) continue;
    else if (key === 'FN') c.name = v;
    else if (key === 'N') { const [last = '', first = ''] = v.split(';'); c.n = `${first} ${last}`.trim(); }
    else if (key === 'TEL') { if (!c.phone || /cell|mobile/i.test(m[2])) c.phone = v.replace(/^tel:/i, ''); }
    else if (key === 'EMAIL') c.email ||= v;
    else if (key === 'BDAY') c.bday = v;
    else if (key === 'ADR') { const [, , street = '', town = '', , code = ''] = v.split(';'); c.address ||= [street.trim(), `${code} ${town}`.trim()].filter(Boolean).join(', '); }
    else if (key === 'END') { rows.push([c.name || c.n, c.phone, c.email, c.address, c.bday]); c = null; }
  }
  return [['name', 'phone', 'email', 'address', 'birthday'], ...rows];
}

const quote = (v) => (/[",\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
/**
 * What the browser sends for a chosen file, as CSV text. Text files arrive as text;
 * Excel (xls, xlsx, xlsb, xlsm) and OpenDocument files arrive as "base64:...".
 */
export function asCsv(v) {
  const s = String(v ?? '');
  const rows = s.startsWith('base64:') ? sheetRows(Buffer.from(s.slice(7), 'base64')) : /^\uFEFF?\s*BEGIN:VCARD/i.test(s) ? contactRows(s)
    // Some programs save a web page or XML and call it .xls.
    : /^\uFEFF?\s*<(\?xml|!doctype|html|table|meta)/i.test(s) ? sheetRows(s, 'string') : null;
  return rows ? rows.map((r) => r.map(quote).join(',')).join('\n') : s;
}
export function readTable(csv) {
  const first = csv.split(/\r?\n/).find((l) => l.trim()) ?? '';
  const sep = [',', ';', '\t', '|'].map((x) => [x, first.split(x).length]).sort((a, b) => b[1] - a[1])[0][0];
  return parseCsv(csv, sep);
}

const plain = (s) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[_-]+/g, ' ').trim();
/** What each people column may be called in English, Dutch and French. */
export const PEOPLE_COLUMNS = {
  name: ['Full name', /^(full name|name|display name|volledige naam|naam|nom complet|nom et prenom|member|lid|membre)$/],
  first: ['First name', /^(first name|firstname|given name|voornaam|prenom)$/],
  last: ['Last name', /^(last name|lastname|surname|family name|achternaam|familienaam|nom|nom de famille)$/],
  phone: ['Phone', /mobile|mobiel|gsm|cell ?phone|portable|phone(?!tic)|telefoon|telephone|whatsapp|^(tel|nummer|number)\b/],
  email: ['Email', /e ?mail|courriel/],
  address: ['Address', /^(home |full |volledig )?(address|adress?e?|street|straat|rue)\b/],
  postcode: ['Postcode', /^(home )?(post ?code|postal code|zip( code)?|code postal)$/],
  city: ['Town', /^(home )?(city|town|stad|gemeente|plaats|woonplaats|ville|commune|localite)$/],
  status: ['Status', /^(status|statut|membership|lidmaatschap)/],
  groups: ['Groups', /^(groups?|groep(en)?|groupes?|cell( groups?)?|cel(groep)?|cellule|ministry|department)$/],
  roles: ['Roles', /^(roles?|rol(len)?|functie|fonction|position)$/],
  birthday: ['Birthday', /^(birth ?da(y|te)|date of birth|dob|geboortedatum|verjaardag|date de naissance|anniversaire)\b/],
  notes: ['Notes', /^(notes?|notities|opmerking(en)?|remarques?|comments?)$/],
};
const MOBILE = /mobile|mobiel|gsm|cell ?phone|portable/;
/** Google puts a "Label" or "Type" column before each value; those never hold the value itself. */
const headings = (head) => head.map((x) => { const s = plain(x); return / (label|type)$/.test(s) ? '' : s; });
/** Every column with a personal phone number, mobiles first. Outlook has a dozen. */
export const phoneColumns = (head) => headings(head).map((n, i) => [n, i]).filter(([n]) => PEOPLE_COLUMNS.phone[1].test(n) && !/assistant|company|callback|fax/.test(n))
  .sort((a, b) => MOBILE.test(b[0]) - MOBILE.test(a[0])).map(([, i]) => i);
export function guessPeople(head) {
  const names = headings(head), used = new Set();
  const cols = Object.fromEntries(Object.entries(PEOPLE_COLUMNS).map(([k, [, re]]) => { const i = names.findIndex((n, j) => !used.has(j) && re.test(n)); used.add(i); return [k, i]; }));
  cols.phone = phoneColumns(head)[0] ?? -1;
  // French files use "Nom" for the surname when "Prénom" is there, and for the whole name otherwise.
  if (cols.name < 0 && cols.first < 0) { cols.name = cols.last; cols.last = -1; }
  return cols;
}
export const statusOf = (v) => {
  const s = plain(v);
  return /^(visitor|guest|bezoeker|gast|visiteur|invite|new|nieuw|nouveau)/.test(s) ? 'visitor' : /^(inactive|inactief|inactif|former|left|ex)/.test(s) ? 'inactive' : 'member';
};
