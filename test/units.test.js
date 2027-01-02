import { embedOf, mondayOf } from '../src/devotional-pages.js';
import { TOPICS } from '../src/topics.js';
import { parseBirthday, monthFirst, upcoming } from '../src/birthdays.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalPhone } from '../src/countries.js';
import { reference, personFromReference, normalIban, parseCents, parseDay, readBankFile } from '../src/giving.js';
import { toXlsx, asCsv, readTable, guessPeople } from '../src/files.js';
import { createRequire } from 'node:module';
import { parseCsv, csvCell, parseLocal, h } from '../src/lib.js';

test('phone numbers people type become one format', () => {
  for (const x of ['024 412 3456', '+233 24 412 3456', '00233244123456', '233244123456', '244123456', 'whatsapp:+233244123456']) assert.equal(normalPhone(x, 'GH'), '+233244123456');
  for (const x of ['0470 12 34 56', '0470/12.34.56', '+32 470 12 34 56', '0032470123456', '32470123456']) assert.equal(normalPhone(x, 'BE'), '+32470123456');
  assert.equal(normalPhone('(212) 555-0100', 'US'), '+12125550100');
  assert.equal(normalPhone('1 212 555 0100', 'US'), '+12125550100');
  assert.equal(normalPhone('06 12 34 56 78', 'FR'), '+33612345678');
  assert.equal(normalPhone('347 123 4567', 'IT'), '+393471234567');
  assert.equal(normalPhone('+233 24 412 3456', 'BE'), '+233244123456');
  for (const x of ['', 'abc', '123', undefined]) assert.equal(normalPhone(x, 'GH'), null);
});
test('templates escape, CSV survives quotes and defuses formulas', () => {
  assert.equal(String(h`<b>${'<script>"'}</b>`), '<b>&#60;script&#62;&#34;</b>');
  assert.deepEqual(parseCsv('\uFEFFname,phone\r\n"Mensah, ""Ama""",024\r\n\r\n'), [['name', 'phone'], ['Mensah, "Ama"', '024']]);
  assert.equal(csvCell('=1+1'), `"'=1+1"`); assert.equal(csvCell('+233244'), '"+233244"');
});
test('local times follow daylight saving', () => {
  assert.equal(parseLocal('2026-07-01T09:00', 'Europe/London'), Date.UTC(2026, 6, 1, 8));
  assert.equal(parseLocal('2026-12-01T09:00', 'Europe/London'), Date.UTC(2026, 11, 1, 9));
});
test('giving references, account numbers, amounts and dates', () => {
  const ref = reference(12); assert.match(ref, /^\+{3}\d{3}\/\d{4}\/\d{5}\+{3}$/);
  assert.equal(personFromReference(`Tiende ${ref}`), 12);
  assert.equal(personFromReference(ref.replace(/\D/g, '')), 12);
  const d = ref.replace(/\D/g, ''), typo = d.slice(0, 9) + ((+d[9] + 1) % 10) + d.slice(10);
  assert.equal(personFromReference(typo), null);
  assert.equal(personFromReference('+++090/9337/55493+++'), null); // valid, but not one of ours
  assert.equal(normalIban('be68 5390 0754 7034'), 'BE68539007547034'); assert.equal(normalIban('BE68539007547035'), null);
  for (const [x, c] of [['1.234,56', 123456], ['+1,234.56', 123456], ['1 234,5', 123450], ['50', 5000], ['1.234', 123400], ['-12,00', -1200], ['€ 7,05', 705], ['', null]]) assert.equal(parseCents(x), c, x);
  assert.equal(parseDay('31/12/2026'), '2026-12-31'); assert.equal(parseDay('31/02/2026'), null);
});
test('bank columns are found in Dutch and French, below introductory lines', () => {
  const nl = readBankFile('Rekening;BE68\n\nBoekingsdatum;Rekening tegenpartij;Naam tegenpartij;Bedrag;Mededelingen\n01/11/2026;BE71096123456769;MENSAH AMA;50,00;x\n');
  assert.deepEqual(nl.columns, { day: 0, iban: 1, payer: 2, amount: 3, message: 4 }); assert.equal(nl.rows.length, 1);
  assert.deepEqual(readBankFile("Date de comptabilisation;Montant;Compte contrepartie;Nom contrepartie;Communications\n1;2;3;4;5").columns, { day: 0, amount: 1, iban: 2, payer: 3, message: 4 });
  assert.equal(readBankFile('hello'), null);
});
const XLSX = createRequire(import.meta.url)('@e965/xlsx');
test('every spreadsheet version and contact file becomes the same list', () => {
  const rows = [['Prénom', 'Nom', 'GSM', 'Date'], ['André', 'Maes; Jr', 32470123456, new Date(Date.UTC(2026, 10, 1))]];
  const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([]), 'Empty'); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows, { UTC: true }), 'People');
  for (const bookType of ['xlsx', 'xlsb', 'xlsm', 'biff8', 'ods']) {
    const got = readTable(asCsv(`base64:${XLSX.write(book, { type: 'base64', bookType })}`));
    assert.deepEqual(got, [['Prénom', 'Nom', 'GSM', 'Date'], ['André', 'Maes; Jr', '32470123456', '2026-11-01']], bookType);
  }
  assert.equal(readTable(asCsv(XLSX.write(book, { type: 'string', bookType: 'xlml' })))[1][2], '32470123456');
  assert.deepEqual(readTable(asCsv('<html><table><tr><td>Naam</td><td>GSM</td></tr><tr><td>Ama</td><td>0470123456</td></tr></table></html>')), [['Naam', 'GSM'], ['Ama', '0470123456']]);
  // Excel 95: the library writes accents as "_", so put the real Windows letter back before reading.
  const old = XLSX.write(book, { type: 'buffer', bookType: 'biff5' }); old[old.indexOf('Andr_') + 4] = 0xE9;
  assert.equal(readTable(asCsv(`base64:${old.toString('base64')}`))[1][0], 'André');
  const cards = 'BEGIN:VCARD\r\nVERSION:2.1\r\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Maes;Andr=C3=\r\n=A9\r\nTEL;HOME:02 123 45 67\r\nTEL;CELL:0470 12 34 56\r\nEND:VCARD\r\nBEGIN:VCARD\nVERSION:4.0\nFN:Ama Men\n sah\nitem1.TEL;TYPE=cell;VALUE=uri:tel:+32470000001\nEMAIL:a@x.be\nADR;TYPE=home:;;Kerkstraat 1;Brussel;;1000;Belgium\nEND:VCARD';
  assert.deepEqual(readTable(asCsv(cards)), [['name', 'phone', 'email', 'address', 'birthday'], ['André Maes', '0470 12 34 56', '', '', ''], ['Ama Mensah', '+32470000001', 'a@x.be', 'Kerkstraat 1, 1000 Brussel', '']]);
  const g = guessPeople(['Voornaam', 'Achternaam', 'GSM-nummer', 'E-mail', 'Celgroep']);
  assert.deepEqual([g.first, g.last, g.phone, g.email, g.groups, g.name], [0, 1, 2, 3, 4, -1]);
  assert.equal(guessPeople(['Nom', 'Téléphone']).name, 0);
  const a = guessPeople(['Naam', 'E-mailadres', 'Adres', 'Postcode', 'Gemeente']); assert.deepEqual([a.email, a.address, a.postcode, a.city], [1, 2, 3, 4]);
  assert.deepEqual([guessPeople(['Adresse e-mail', 'Adresse']).email, guessPeople(['Adresse e-mail', 'Adresse']).address], [0, 1]);
});
test('Google and Outlook contact exports find the right columns', () => {
  const pick = (head) => { const c = guessPeople(head); return ['first', 'last', 'email', 'phone', 'address', 'postcode', 'city'].map((k) => head[c[k]] ?? null); };
  assert.deepEqual(pick(['First Name', 'Middle Name', 'Last Name', 'Phonetic First Name', 'Nickname', 'Notes', 'Labels', 'E-mail 1 - Label', 'E-mail 1 - Value', 'Phone 1 - Label', 'Phone 1 - Value', 'Address 1 - Label', 'Address 1 - Formatted', 'Address 1 - Street', 'Address 1 - City']),
    ['First Name', 'Last Name', 'E-mail 1 - Value', 'Phone 1 - Value', 'Address 1 - Formatted', null, null]);
  assert.deepEqual(pick(['First Name', 'Last Name', 'E-mail Address', 'E-mail Type', "Assistant's Phone", 'Home Phone', 'Business Phone', 'Mobile Phone', 'Home Street', 'Home City', 'Home Postal Code', 'Business Street']),
    ['First Name', 'Last Name', 'E-mail Address', 'Mobile Phone', 'Home Street', 'Home Postal Code', 'Home City']);
});
test('reports written to Excel keep dates, amounts and phone numbers, and never hold formulas', () => {
  const file = toXlsx([{ name: 'Giving', rows: [['Date', 'Name', 'Phone', 'Amount'], [{ day: '2026-11-01' }, '=1+1', '+32470123456', { cents: 1250 }]] }]);
  assert.deepEqual(readTable(asCsv(`base64:${file.toString('base64')}`)), [['Date', 'Name', 'Phone', 'Amount'], ['2026-11-01', '=1+1', '+32470123456', '12.5']]);
});
test('birthdays are read in the ways other apps write them', () => {
  const b = (v, us) => { const x = parseBirthday(v, '2026-12-28', us); return x && `${x.birth_year ?? ''}/${x.birthday}`; };
  assert.deepEqual(['1990-03-05', '05/03/1990', '5.3.1990', '05/03', '--0305', '--03-05', '19900305', '5 Mar 1990', 'March 5, 1990', '05/Mar/1990', '1604-03-05'].map((v) => b(v)),
    ['1990/03-05', '1990/03-05', '1990/03-05', '/03-05', '/03-05', '/03-05', '1990/03-05', '1990/03-05', '1990/03-05', '1990/03-05', '/03-05']);
  assert.deepEqual(['', 'x', '31/02/1990', '01/01/2027', '29/02/2001', '1/1/90 abc'].map((v) => b(v)).slice(0, 5), [null, null, null, null, null]);
  assert.equal(b('29/02'), '/02-29'); assert.equal(b('03/25/1990', true), '1990/03-25');
  assert.equal(monthFirst(['03/04/1990', '03/25/1990']), true); assert.equal(monthFirst(['25/03/1990', '03/04/1990']), false);
  assert.deepEqual(upcoming([{ birthday: '02-29', birth_year: 2000 }, { birthday: '01-02', birth_year: null }], '2026-12-30', 90).map((p) => [p.on, p.turns]), [['2027-01-02', null], ['2027-02-28', 27]]);
});
test('devotional weeks: Mondays, video links and complete ready topics', () => {
  assert.deepEqual(['2026-12-28', '2027-01-02', '2027-01-03', '2027-01-04'].map(mondayOf), ['2026-12-28', '2026-12-28', '2026-12-28', '2027-01-04']);
  const yt = 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1';
  for (const u of ['https://youtu.be/abcdefghijk?si=x', 'https://www.youtube.com/watch?v=abcdefghijk&t=3', 'https://m.youtube.com/shorts/abcdefghijk', 'https://youtube.com/live/abcdefghijk']) assert.equal(embedOf(u), yt);
  assert.equal(embedOf('https://vimeo.com/123/ab12'), 'https://player.vimeo.com/video/123?autoplay=1&h=ab12');
  for (const u of ['https://evil.com/watch?v=abcdefghijk', 'https://youtube.com.evil.com/embed/abcdefghijk', 'https://youtube.com/@church', 'x']) assert.equal(embedOf(u), null);
  for (const x of TOPICS) assert.ok(x.topic && x.intro && x.days.length === 7 && x.days.every((d) => d.length === 5 && d.every(Boolean)), x.topic);
});
