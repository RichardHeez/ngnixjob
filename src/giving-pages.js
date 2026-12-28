import QRCode from 'qrcode';
import { h, raw, csvCell, localMs } from './lib.js';
import { field, input, select, check, table, filePicker } from './views.js';
import { personPicker } from './picker.js';
import { asCsv } from './files.js';
import { pledgePages } from './pledge-pages.js';
import { KINDS, METHODS, reference, showIban, paymentQr, parseCents, parseDay, nameKey, readBankFile, readGifts } from './giving.js';

const KIND = Object.fromEntries(KINDS);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function givingPages(app, { db, only, page, go, need, text, int, now }) {
  const staff = only('admin', 'treasurer');
  const money = (req, cents) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: req.s.currency }).format(cents / 100);
  const today = (req) => new Date(localMs(now(), req.s.timezone)).toISOString().slice(0, 10);
  const showDay = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(Date.parse(d));
  const yearOf = (req) => String(int(req.query.year, 2000, 2100, +today(req).slice(0, 4)));
  const span = (y) => [`${y}-01-01`, `${y}-12-31`];
  const years = async (req, y) => {
    const all = (await db.all('SELECT DISTINCT left(day,4) AS y FROM gifts')).map((r) => r.y);
    return [...new Set([...all, y, today(req).slice(0, 4)])].sort().reverse().map((x) => [x, x]);
  };
  const yearForm = async (req, y) => h`<form class="filters">${select('year', await years(req, y), y, 'aria-label="Year"')}<button class="quiet">Show</button></form>`;
  const { names, personField, personOf } = personPicker(db, { need, text });
  const { driveField, driveOf } = pledgePages(app, { db, staff, page, go, need, text, int, now, names, personField, personOf });
  const kindOf = (req) => (KIND[req.body.kind] ? req.body.kind : 'offering');
  const giftRow = (req) => (g) => [showDay(g.day), g.person_id ? h`<a href="/giving/person/${g.person_id}">${g.name}</a>` : g.payer || 'Not linked', KIND[g.kind], METHODS[g.method], money(req, g.cents), h`<a href="/giving/gift/${g.id}">Edit</a>`];
  const GIFT_HEADS = ['Date', 'From', 'For', 'How', 'Amount', ''];

  app.get('/giving', staff, async (req, res) => {
    const y = yearOf(req), month = today(req).slice(0, 7);
    const sums = await db.all('SELECT left(day,7) AS m, kind, sum(cents) AS c FROM gifts WHERE ignored=0 AND day BETWEEN ? AND ? GROUP BY 1,2', ...span(y));
    const of = (m, k) => sums.filter((r) => (!m || r.m === m) && (!k || r.kind === k)).reduce((n, r) => n + r.c, 0);
    const loose = (await db.get('SELECT count(*) AS n FROM gifts WHERE person_id IS NULL AND ignored=0 AND payer||iban<>\'\'')).n;
    const latest = await db.all('SELECT g.*, p.name FROM gifts g LEFT JOIN people p ON p.id=g.person_id WHERE ignored=0 AND day BETWEEN ? AND ? ORDER BY day DESC, g.id DESC LIMIT 50', ...span(y));
    const months = MONTHS.map((n, i) => [n, `${y}-${String(i + 1).padStart(2, '0')}`]).filter(([, m]) => of(m));
    page(req, res, 'Giving', h`<div class="head"><h1>Giving</h1><div class="actions"><a class="btn quiet" href="/giving/people?year=${y}">By person</a><a class="btn quiet" href="/giving/pledges">Pledges</a><a class="btn quiet" href="/giving.csv?year=${y}">Export</a><a class="btn quiet" href="/giving/new">Add cash gift</a><a class="btn" href="/giving/import">Import bank file</a></div></div>
      ${await yearForm(req, y)}
      <div class="tiles"><div class="tile"><b>${money(req, of())}</b><span>Given in ${y}</span></div>${y === month.slice(0, 4) && h`<div class="tile"><b>${money(req, of(month))}</b><span>This month</span></div>`}
      <a class="tile" href="/giving/unlinked"><b>${loose}</b><span>Transfers to link to a person</span></a></div>
      <section><h2>By month</h2>${table(['Month', ...KINDS.map((k) => k[1]), 'Total'], months.map(([n, m]) => [n, ...KINDS.map(([k]) => money(req, of(m, k))), money(req, of(m))]), 'Nothing recorded for this year.')}</section>
      <section><h2>Latest gifts</h2>${table(GIFT_HEADS, latest.map(giftRow(req)), 'Import a bank file or add a cash gift to begin.')}</section>`);
  });

  app.get('/giving/people', staff, async (req, res) => {
    const y = yearOf(req);
    const rows = await db.all(`SELECT p.id, p.name, count(*) AS n, sum(g.cents) AS total, sum(g.cents) FILTER (WHERE g.kind='tithe') AS tithe FROM gifts g JOIN people p ON p.id=g.person_id
      WHERE g.ignored=0 AND g.day BETWEEN ? AND ? GROUP BY p.id ORDER BY lower(p.name)`, ...span(y));
    const { all, list } = await names();
    page(req, res, 'Giving by person', h`<h1>Giving by person</h1>${await yearForm(req, y)}<section>${table(['Name', 'Gifts', 'Tithes', 'Total'], rows.map((r) => [h`<a href="/giving/person/${r.id}?year=${y}">${r.name}</a>`, r.n, money(req, r.tithe ?? 0), money(req, r.total)]), 'No linked gifts for this year.')}</section>
      ${all.length > 0 && h`<section><h2>Find anyone</h2>${list}<form method="post" action="/giving/find" class="row">${personField()}<button>Open</button></form></section>`}`);
  });
  app.post('/giving/find', staff, async (req, res) => res.redirect(303, `/giving/person/${need(await personOf(req), 'Choose a person.').id}`));

  app.get('/giving/person/:id', staff, async (req, res) => {
    const p = await db.get('SELECT id,name FROM people WHERE id=?', int(req.params.id, 0, 1e9));
    if (!p) return res.status(404).send('Not found.');
    const y = yearOf(req), ref = reference(p.id), s = req.s;
    const gifts = await db.all('SELECT * FROM gifts WHERE person_id=? AND ignored=0 AND day BETWEEN ? AND ? ORDER BY day', p.id, ...span(y));
    const accounts = await db.all('SELECT iban FROM bank_accounts WHERE person_id=? ORDER BY iban', p.id);
    const qr = s.iban && s.currency === 'EUR' && await QRCode.toString(paymentQr(s.iban_name || s.church_name, s.iban, ref), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    const total = gifts.reduce((n, g) => n + g.cents, 0);
    page(req, res, `Giving: ${p.name}`, h`<div class="head"><div><h1>${p.name}</h1><p>Giving in ${y}, ${s.church_name}</p></div><button class="noprint" data-print>Print statement</button></div>
      <div class="noprint">${await yearForm(req, y)}</div>
      <section><h2>Total: ${money(req, total)}</h2>${table(['Date', 'For', 'How', 'Amount'], gifts.map((g) => [showDay(g.day), KIND[g.kind], METHODS[g.method], money(req, g.cents)]), 'No gifts recorded for this year.')}</section>
      <p class="muted">A record of gifts received. This is not a tax certificate.</p>
      <div class="cols noprint"><section><h2>How ${p.name} can give</h2><p>Transfers with this reference are linked automatically.</p><p class="ref">${ref}</p>
        ${s.iban ? h`<p>To ${s.iban_name || s.church_name}, ${showIban(s.iban)}</p>${qr && h`<div class="qr">${raw(qr)}</div><p class="muted">Scan with a banking app. The giver chooses the amount.</p>`}` : h`<p class="muted">Add the church’s bank account in Settings to show a payment QR code.</p>`}</section>
      <section><h2>Bank accounts</h2>${table(['Account', ''], accounts.map((a) => [showIban(a.iban), h`<form method="post" action="/giving/person/${p.id}/unlink" data-confirm="Stop linking this account to ${p.name}? Past gifts stay as they are."><input type="hidden" name="iban" value="${a.iban}"><button class="link danger">Remove</button></form>`]), 'None yet. Link a transfer to this person and their account is remembered.')}</section></div>`);
  });
  app.post('/giving/person/:id/unlink', staff, async (req, res) => {
    const id = int(req.params.id, 0, 1e9);
    await db.run('DELETE FROM bank_accounts WHERE person_id=? AND iban=?', id, text(req.body.iban, 40));
    go(res, `/giving/person/${id}`, 'Account removed.');
  });

  // ---------- Cash and corrections ----------
  app.get('/giving/new', staff, async (req, res) => {
    const { list } = await names();
    page(req, res, 'Add cash gift', h`<h1>Add cash gift</h1>${list}<form method="post" class="narrow">${personField()}<p class="muted">Leave empty for the collection plate or an anonymous gift.</p>
      ${field('Amount', input('amount', '', 'inputmode="decimal" required placeholder="25,00"'))}${field('Date', input('day', today(req), 'type="date" required'))}${field('For', select('kind', KINDS, 'offering'))}
      ${field('How', select('method', [['cash', 'Cash'], ['other', 'Other']]))}${await driveField()}<button>Save gift</button></form>`);
  });
  const amountOf = (req) => { const c = parseCents(req.body.amount); return need(c > 0 && c < 1e11 && c, 'Enter an amount above zero.'); };
  app.post('/giving/new', staff, async (req, res) => {
    const p = await personOf(req);
    await db.run('INSERT INTO gifts(person_id,cents,day,kind,method,created_at,drive_id) VALUES(?,?,?,?,?,?,?)', p?.id ?? null, amountOf(req), need(parseDay(req.body.day), 'Choose a date.'), kindOf(req), req.body.method === 'other' ? 'other' : 'cash', now(), await driveOf(req));
    go(res, '/giving/new', `Saved${p ? ` for ${p.name}` : ''}. Add another, or go back to Giving.`);
  });
  const gift = async (req, res, next) => { req.gift = await db.get('SELECT g.*, p.name FROM gifts g LEFT JOIN people p ON p.id=g.person_id WHERE g.id=?', int(req.params.id, 0, 1e9)); req.gift ? next() : res.status(404).send('Not found.'); };
  app.get('/giving/gift/:id', staff, gift, async (req, res) => {
    const g = req.gift, { list } = await names();
    page(req, res, 'Gift', h`<h1>${money(req, g.cents)}, ${showDay(g.day)}</h1>${g.method === 'bank' && h`<p>${g.payer} ${g.iban && showIban(g.iban)}<br>${g.message}</p>`}${list}
      <form method="post" class="narrow">${personField(g.name ? `${g.name} #${g.person_id}` : '')}${field('For', select('kind', KINDS, g.kind))}${await driveField(g.drive_id)}${check('ignored', g.ignored, 'Not a gift (leave out of all totals)')}<button>Save</button></form>
      ${!g.bank_key && h`<form method="post" action="/giving/gift/${g.id}/delete" data-confirm="Delete this gift?"><button class="link danger">Delete gift</button></form>`}`);
  });
  app.post('/giving/gift/:id', staff, gift, async (req, res) => {
    const p = await personOf(req);
    await db.run('UPDATE gifts SET person_id=?, kind=?, ignored=?, drive_id=? WHERE id=?', p?.id ?? null, kindOf(req), req.body.ignored === '1' ? 1 : 0, await driveOf(req, req.gift.drive_id), req.gift.id);
    go(res, '/giving', 'Gift updated.');
  });
  app.post('/giving/gift/:id/delete', staff, gift, async (req, res) => {
    need(!req.gift.bank_key, 'Bank transfers can’t be deleted. Mark it as “Not a gift” instead.');
    await db.run('DELETE FROM gifts WHERE id=?', req.gift.id); go(res, '/giving', 'Gift deleted.');
  });

  // ---------- Transfers without a person ----------
  app.get('/giving/unlinked', staff, async (req, res) => {
    const rows = await db.all('SELECT * FROM gifts WHERE person_id IS NULL AND ignored=0 AND payer||iban<>\'\' ORDER BY day DESC, id DESC LIMIT 50');
    const { all, list } = await names(), byName = Map.groupBy(all, (p) => nameKey(p.name));
    page(req, res, 'Transfers to link', h`<h1>Transfers to link</h1><p>Say who each transfer came from. Their bank account is remembered, so the next one is linked automatically.</p>${list}
      <div class="list">${rows.map((g) => { const same = byName.get(nameKey(g.payer)) ?? [], hint = same.length === 1 ? same[0] : null;
        return h`<article class="item"><div><h2>${money(req, g.cents)}</h2><p>${g.payer || 'No name'}</p><p class="muted">${showDay(g.day)}${g.iban && `, ${showIban(g.iban)}`}</p>${g.message && h`<p>${g.message}</p>`}</div>
        <form method="post" action="/giving/unlinked/${g.id}">${personField(hint ? `${hint.name} #${hint.id}` : '')}${hint && h`<p class="muted">Suggested because the name matches. Check before saving.</p>`}${field('For', select('kind', KINDS, g.kind))}
        ${g.iban && check('remember', true, 'Remember this bank account')}<div class="actions"><button name="do" value="link">Link</button><button name="do" value="ignore" class="quiet">Not a gift</button></div></form></article>`; })}</div>
      ${!rows.length && h`<p class="empty">Every transfer is linked.</p>`}`);
  });
  app.post('/giving/unlinked/:id', staff, gift, async (req, res) => {
    const g = req.gift;
    if (req.body.do === 'ignore') { await db.run('UPDATE gifts SET ignored=1 WHERE id=?', g.id); return go(res, '/giving/unlinked', 'Left out of the totals.'); }
    const p = need(await personOf(req), 'Choose a person first.');
    const others = await db.tx(async () => {
      await db.run('UPDATE gifts SET person_id=?, kind=? WHERE id=?', p.id, kindOf(req), g.id);
      if (!g.iban || req.body.remember !== '1') return 0;
      await db.run('INSERT INTO bank_accounts VALUES(?,?) ON CONFLICT(iban) DO UPDATE SET person_id=excluded.person_id', g.iban, p.id);
      return db.run('UPDATE gifts SET person_id=? WHERE iban=? AND person_id IS NULL AND ignored=0', p.id, g.iban);
    });
    go(res, '/giving/unlinked', `Linked to ${p.name}${others ? `, with ${others} more from the same account` : ''}.`);
  });

  // ---------- Bank file ----------
  app.get('/giving/import', staff, (req, res) => page(req, res, 'Import bank file', h`<h1>Import bank file</h1><p>In your bank’s website, export the church account’s transactions as CSV or Excel. Overlapping dates are fine: a transfer is never counted twice.</p>
    <form method="post" class="narrow">${filePicker()}${field('Or paste it here', h`<textarea name="csv" id="csv" rows="6" required></textarea>`)}<button>Next: check columns</button></form>`));
  const LABELS = { day: 'Date', amount: 'Amount', payer: 'Name of the giver', iban: 'Account of the giver', message: 'Message' };
  const fileOf = (req) => {
    try { req.body.csv = asCsv(req.body.csv); } catch { need(false, 'We couldn’t open that file. If it has a password, remove it and try again.'); }
    return need(readBankFile(req.body.csv), 'We couldn’t find a heading row with a date and an amount. Export the file again as CSV or Excel.');
  };
  const defaultKind = (req) => (KIND[req.body.kind] ? req.body.kind : 'tithe');
  app.post('/giving/import', staff, (req, res) => {
    const file = fileOf(req), got = readGifts(file, file.columns, { kind: 'tithe', ownIban: req.s.iban });
    const options = [['-1', 'Not in the file'], ...file.head.map((n, i) => [i, n || `Column ${i + 1}`])];
    page(req, res, 'Check columns', h`<h1>Check columns</h1><p>${got.gifts.length} incoming ${got.gifts.length === 1 ? 'transfer' : 'transfers'} found. Payments out are left out.</p>
      <section>${table(['Date', 'Amount', 'Giver', 'Account', 'Message'], got.gifts.slice(0, 5).map((g) => [showDay(g.day), money(req, g.cents), g.payer, g.iban && showIban(g.iban), g.message]), 'No incoming transfers could be read. Choose the columns below.')}</section>
      <form method="post" action="/giving/import/save" class="narrow"><textarea name="csv" hidden>${raw('\n')}${req.body.csv}</textarea>${Object.entries(LABELS).map(([k, l]) => field(l, select(k, options, file.columns[k])))}
      ${field('Record as', select('kind', KINDS, 'tithe'), 'Used unless the message says tithe (tiende, dîme) or offering (offrande, collecte).')}<button>Import transfers</button></form>`);
  });
  app.post('/giving/import/save', staff, async (req, res) => {
    const file = fileOf(req), columns = Object.fromEntries(Object.keys(LABELS).map((k) => [k, int(req.body[k], -1, file.head.length - 1)]));
    need(columns.day >= 0 && columns.amount >= 0, 'Choose the date and amount columns.');
    const { gifts, unreadable } = readGifts(file, columns, { kind: defaultKind(req), ownIban: req.s.iban });
    // The person's own reference wins; otherwise use the account we remember.
    const added = await db.all(`INSERT INTO gifts(person_id,cents,day,kind,method,payer,iban,message,bank_key,created_at,drive_id)
      SELECT coalesce(p.id,b.person_id), x.cents, x.day, x.kind, 'bank', x.payer, x.iban, x.message, x.bank_key, ?::bigint,
        (SELECT id FROM drives WHERE closed=0 AND length(name)>3 AND strpos(lower(x.message), lower(name))>0 ORDER BY length(name) DESC LIMIT 1)
      FROM json_to_recordset(?::json) AS x(cents bigint, day text, kind text, payer text, iban text, message text, bank_key text, ref int)
      LEFT JOIN people p ON p.id=x.ref LEFT JOIN bank_accounts b ON b.iban=x.iban AND x.iban<>''
      ON CONFLICT DO NOTHING RETURNING person_id`, now(), JSON.stringify(gifts));
    const linked = added.filter((g) => g.person_id).length, loose = added.length - linked;
    go(res, loose ? '/giving/unlinked' : '/giving', `${added.length} imported, ${linked} linked automatically.${gifts.length > added.length ? ` ${gifts.length - added.length} were already here.` : ''}${unreadable ? ` ${unreadable} lines could not be read.` : ''}`);
  });

  app.get('/giving.csv', staff, async (req, res) => {
    const y = yearOf(req);
    const rows = await db.all('SELECT g.*, p.name FROM gifts g LEFT JOIN people p ON p.id=g.person_id WHERE ignored=0 AND day BETWEEN ? AND ? ORDER BY day, g.id', ...span(y));
    res.attachment(`giving-${y}.csv`).type('text/csv').send([['date', 'person', 'for', 'how', 'amount', 'currency', 'payer', 'message'], ...rows.map((g) => [g.day, g.name, g.kind, g.method, (g.cents / 100).toFixed(2), req.s.currency, g.payer, g.message])].map((r) => r.map(csvCell).join(',')).join('\r\n'));
  });
}
