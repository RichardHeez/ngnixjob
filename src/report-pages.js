import { h, csvCell, localMs, parseLocal } from './lib.js';
import { select, input, field, table } from './views.js';
import { toXlsx } from './files.js';
import { MONTHS } from './birthdays.js';
import { KINDS, METHODS } from './giving.js';

const STATUS = { visitor: 'Visitor', member: 'Member', inactive: 'Inactive' };
const HOW = { qr: 'QR code', tablet: 'Tablet', message: 'Text message', admin: 'Added by admin' };
const CHANNEL = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'Email' };
const KIND = Object.fromEntries(KINDS);
const DAY = /^\d{4}-\d\d-\d\d$/;
const DAY_MS = 864e5;
const SHOWN = 200;

// Cells that are more than text. Each has a form for the page, for CSV and for Excel.
const day = (iso) => (iso ? { day: iso } : null);
const cents = (n) => ({ cents: Number(n) || 0 });
const percent = (part, whole) => ({ percent: whole ? part / whole : 0 });
const showDay = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(Date.parse(d));

const GROUPS = `(SELECT string_agg(g.name, '; ' ORDER BY g.name) FROM group_members m JOIN groups g ON g.id=m.group_id WHERE m.person_id=p.id) AS grp`;
const IN_GROUP = `(?=0 OR EXISTS(SELECT 1 FROM group_members WHERE person_id=p.id AND group_id=?))`;
const HELD = 's.cancelled=0 AND s.starts_at BETWEEN ? AND ?';

/** Each report returns its rows; `f` holds the chosen dates, group and status. */
const REPORTS = {
  attendance: { title: 'Attendance by service', about: 'How many people came to each service and event.', by: ['dates'],
    heads: ['Date', 'Time', 'Service', 'People', 'Guests', 'Total', 'First-timers', 'Door count'],
    rows: async (db, f) => (await db.all(`SELECT s.*, count(a.person_id) AS n, coalesce(sum(a.guests),0) AS guests, count(*) FILTER (WHERE a.first_time=1) AS firsts
      FROM services s LEFT JOIN attendance a ON a.service_id=s.id WHERE ${HELD} GROUP BY s.id ORDER BY s.starts_at`, f.start, f.end))
      .map((s) => [day(f.dayOf(s.starts_at)), f.timeOf(s.starts_at), s.name, s.n, Number(s.guests), s.n + Number(s.guests), s.firsts, s.headcount]) },
  attendees: { title: 'Who attended', about: 'Every check-in, with name and phone number.', by: ['dates', 'group'],
    heads: ['Date', 'Service', 'Name', 'Phone', 'Groups', 'Guests', 'First time', 'Checked in by'],
    rows: async (db, f) => (await db.all(`SELECT s.name AS service, s.starts_at, p.name, p.phone, a.*, ${GROUPS} FROM attendance a JOIN services s ON s.id=a.service_id JOIN people p ON p.id=a.person_id
      WHERE ${HELD} AND ${IN_GROUP} ORDER BY s.starts_at, lower(p.name)`, f.start, f.end, f.group, f.group))
      .map((a) => [day(f.dayOf(a.starts_at)), a.service, a.name, a.phone, a.grp, a.guests, a.first_time ? 'Yes' : 'No', HOW[a.method] ?? 'By hand']) },
  absent: { title: 'Absentees', about: 'People who attended no service in these dates.', by: ['dates', 'group', 'status'], recent: 28,
    heads: ['Name', 'Phone', 'Email', 'Status', 'Groups', 'Last here'],
    rows: async (db, f) => (await db.all(`SELECT p.*, ${GROUPS}, (SELECT max(s.starts_at) FROM attendance a JOIN services s ON s.id=a.service_id WHERE a.person_id=p.id) AS last FROM people p
      WHERE ${IN_GROUP} AND CASE WHEN ?='' THEN p.status<>'inactive' ELSE p.status=? END AND EXISTS(SELECT 1 FROM attendance a JOIN services s ON s.id=a.service_id WHERE ${HELD})
      AND NOT EXISTS(SELECT 1 FROM attendance a JOIN services s ON s.id=a.service_id WHERE a.person_id=p.id AND ${HELD}) ORDER BY lower(p.name)`, f.group, f.group, f.status, f.status, f.start, f.end, f.start, f.end))
      .map((p) => [p.name, p.phone, p.email, STATUS[p.status], p.grp, p.last ? day(f.dayOf(p.last)) : null]) },
  rate: { title: 'Attendance per person', about: 'How often each person came. Only services where someone checked in are counted.', by: ['dates', 'group', 'status'],
    heads: ['Name', 'Phone', 'Status', 'Groups', 'Attended', 'Services held', 'Rate'],
    rows: async (db, f) => {
      const held = (await db.get(`SELECT count(*) AS n FROM services s WHERE ${HELD} AND EXISTS(SELECT 1 FROM attendance WHERE service_id=s.id)`, f.start, f.end)).n;
      if (!held) return [];
      return (await db.all(`SELECT p.*, ${GROUPS}, (SELECT count(*) FROM attendance a JOIN services s ON s.id=a.service_id WHERE a.person_id=p.id AND ${HELD}) AS n FROM people p
        WHERE ${IN_GROUP} AND CASE WHEN ?='' THEN p.status<>'inactive' ELSE p.status=? END ORDER BY n DESC, lower(p.name)`, f.start, f.end, f.group, f.group, f.status, f.status))
        .map((p) => [p.name, p.phone, STATUS[p.status], p.grp, p.n, held, percent(p.n, held)]);
    } },
  first: { title: 'First-time visitors', about: 'Who came for the first time, and whether they came back.', by: ['dates', 'group'],
    heads: ['Date', 'Service', 'Name', 'Phone', 'Email', 'Status', 'Visits since'],
    rows: async (db, f) => (await db.all(`SELECT s.name AS service, s.starts_at, p.name, p.phone, p.email, p.status, (SELECT count(*) FROM attendance b JOIN services v ON v.id=b.service_id WHERE b.person_id=p.id AND v.starts_at>s.starts_at) AS back
      FROM attendance a JOIN services s ON s.id=a.service_id JOIN people p ON p.id=a.person_id WHERE a.first_time=1 AND ${HELD} AND ${IN_GROUP} ORDER BY s.starts_at, lower(p.name)`, f.start, f.end, f.group, f.group))
      .map((a) => [day(f.dayOf(a.starts_at)), a.service, a.name, a.phone, a.email, STATUS[a.status], a.back]) },
  members: { title: 'People list', about: 'Contact details, groups and roles of everyone in your church.', by: ['group', 'status'],
    heads: ['Name', 'Phone', 'Email', 'Address', 'Status', 'Groups', 'Roles', 'Agreed to messages', 'Added on'],
    rows: async (db, f) => (await db.all(`SELECT p.*, ${GROUPS}, (SELECT string_agg(r.name, '; ' ORDER BY r.name) FROM person_roles x JOIN church_roles r ON r.id=x.role_id WHERE x.person_id=p.id) AS roles
      FROM people p WHERE ${IN_GROUP} AND (?='' OR p.status=?) ORDER BY lower(p.name)`, f.group, f.group, f.status, f.status))
      .map((p) => [p.name, p.phone, p.email, p.address, STATUS[p.status], p.grp, p.roles, p.consent ? 'Yes' : 'No', day(f.dayOf(p.created_at))]) },
  birthdays: { title: 'Birthdays', about: 'Everyone’s birthday, from January to December.', by: ['group', 'status'],
    heads: ['Month', 'Day', 'Name', 'Phone', 'Email', 'Groups', 'Born in', 'Turns this year'],
    rows: async (db, f) => (await db.all(`SELECT p.*, ${GROUPS} FROM people p WHERE p.birthday<>'' AND ${IN_GROUP} AND (?='' OR p.status=?) ORDER BY p.birthday, lower(p.name)`, f.group, f.group, f.status, f.status))
      .map((p) => [MONTHS[+p.birthday.slice(0, 2) - 1], +p.birthday.slice(3), p.name, p.phone, p.email, p.grp, p.birth_year, p.birth_year ? +f.today.slice(0, 4) - p.birth_year : null]) },
  groups: { title: 'Groups', about: 'Members, meetings and average attendance of each group.', by: ['dates'],
    heads: ['Group', 'Type', 'Head', 'Members', 'Meetings held', 'Average attendance'],
    rows: async (db, f) => (await db.all(`SELECT g.name, g.kind, h.name AS head, (SELECT count(*) FROM group_members WHERE group_id=g.id) AS members, count(m.id) AS held,
      coalesce(sum(m.extra + (SELECT count(*) FROM meeting_people WHERE meeting_id=m.id)),0) AS came
      FROM groups g LEFT JOIN people h ON h.id=g.head_id LEFT JOIN meetings m ON m.group_id=g.id AND m.day BETWEEN ? AND ? GROUP BY g.id, h.name ORDER BY lower(g.name)`, f.from, f.to))
      .map((g) => [g.name, g.kind === 'cell' ? 'Cell group' : 'Group', g.head, g.members, g.held, g.held ? Math.round(Number(g.came) / g.held * 10) / 10 : null]) },
  meetings: { title: 'Group meetings', about: 'Each cell and group meeting, with its teaching and attendance.', by: ['dates', 'group'],
    heads: ['Date', 'Group', 'Teaching', 'Members present', 'Others', 'Total', 'Who was present'],
    rows: async (db, f) => (await db.all(`SELECT m.day, m.extra, g.name, t.title, (SELECT count(*) FROM meeting_people WHERE meeting_id=m.id) AS n,
      (SELECT string_agg(p.name, '; ' ORDER BY p.name) FROM meeting_people x JOIN people p ON p.id=x.person_id WHERE x.meeting_id=m.id) AS who
      FROM meetings m JOIN groups g ON g.id=m.group_id LEFT JOIN teachings t ON t.id=m.teaching_id WHERE m.day BETWEEN ? AND ? AND (?=0 OR g.id=?) ORDER BY m.day, lower(g.name)`, f.from, f.to, f.group, f.group))
      .map((m) => [day(m.day), m.name, m.title, m.n, m.extra, m.n + m.extra, m.who]) },
  followups: { title: 'Follow-up', about: 'Who needed a follow-up, why, and what was done.', by: ['dates', 'group'],
    heads: ['Date', 'Name', 'Phone', 'Reason', 'Assigned to', 'Status', 'Closed on', 'Note'],
    rows: async (db, f) => (await db.all(`SELECT x.*, p.name, p.phone, u.name AS who FROM followups x JOIN people p ON p.id=x.person_id LEFT JOIN users u ON u.id=x.assignee_id
      WHERE x.created_at BETWEEN ? AND ? AND ${IN_GROUP} ORDER BY x.created_at`, f.start, f.end, f.group, f.group))
      .map((x) => [day(f.dayOf(x.created_at)), x.name, x.phone, x.reason, x.who, x.status === 'open' ? 'Open' : 'Done', x.closed_at ? day(f.dayOf(x.closed_at)) : null, x.note]) },
  events: { title: 'Events', about: 'Replies and check-ins for each event.', by: ['dates'],
    heads: ['Date', 'Time', 'Event', 'Place', 'Replied yes', 'Their guests', 'Checked in, with guests'],
    rows: async (db, f) => (await db.all(`SELECT e.*, (SELECT count(*) FROM rsvps WHERE event_id=e.id) AS n, (SELECT coalesce(sum(guests),0) FROM rsvps WHERE event_id=e.id) AS guests,
      (SELECT coalesce(sum(1+a.guests),0) FROM attendance a JOIN services s ON s.id=a.service_id WHERE s.event_id=e.id) AS came FROM events e WHERE e.starts_at BETWEEN ? AND ? ORDER BY e.starts_at`, f.start, f.last))
      .map((e) => [day(f.dayOf(e.starts_at)), f.timeOf(e.starts_at), e.title, e.place, e.n, Number(e.guests), Number(e.came)]) },
  messages: { title: 'Messages', about: 'Announcements, and how many were sent or failed.', by: ['dates'],
    heads: ['Date', 'Channel', 'Message', 'People', 'Handed to provider', 'Failed', 'Not sent'],
    rows: async (db, f) => (await db.all(`SELECT c.*, count(m.id) AS n, count(*) FILTER (WHERE m.status='sent') AS sent, count(*) FILTER (WHERE m.status='failed') AS failed
      FROM campaigns c LEFT JOIN messages m ON m.campaign_id=c.id WHERE c.send_at BETWEEN ? AND ? GROUP BY c.id ORDER BY c.send_at`, f.start, f.last))
      .map((c) => [day(f.dayOf(c.send_at)), CHANNEL[c.channel], c.subject || c.body.slice(0, 200), c.n, c.sent, c.failed, c.n - c.sent - c.failed]) },
  giving: { title: 'Giving by month', about: 'Tithes, offerings and other gifts for each month.', by: ['dates'], money: true,
    heads: ['Month', 'Gifts', ...KINDS.map(([, t]) => t), 'Total'],
    rows: async (db, f) => {
      const all = await db.all('SELECT left(day,7) AS m, kind, count(*) AS n, sum(cents) AS c FROM gifts WHERE ignored=0 AND day BETWEEN ? AND ? GROUP BY 1,2 ORDER BY 1', f.from, f.to);
      const line = (name, of) => [name, of.reduce((n, r) => n + r.n, 0), ...KINDS.map(([k]) => cents(of.filter((r) => r.kind === k).reduce((n, r) => n + Number(r.c), 0))), cents(of.reduce((n, r) => n + Number(r.c), 0))];
      return all.length ? [...[...new Set(all.map((r) => r.m))].map((m) => line(m, all.filter((r) => r.m === m))), line('Total', all)] : [];
    } },
  givers: { title: 'Giving by person', about: 'What each person gave. Gifts not linked to anyone are on one line.', by: ['dates'], money: true,
    heads: ['Name', 'Phone', 'Email', 'Address', 'Gifts', ...KINDS.map(([, t]) => t), 'Total'],
    rows: async (db, f) => (await db.all(`SELECT p.name, p.phone, p.email, p.address, count(*) AS n, sum(g.cents) AS total, ${KINDS.map(([k]) => `sum(g.cents) FILTER (WHERE g.kind='${k}') AS ${k}`)}
      FROM gifts g LEFT JOIN people p ON p.id=g.person_id WHERE g.ignored=0 AND g.day BETWEEN ? AND ? GROUP BY p.id ORDER BY p.id IS NULL, lower(p.name)`, f.from, f.to))
      .map((p) => [p.name ?? 'Not linked', p.phone, p.email, p.address, p.n, ...KINDS.map(([k]) => cents(p[k])), cents(p.total)]) },
  pledges: { title: 'Pledges', about: 'What each person pledged, what they gave and what is still to come.', by: [], money: true,
    heads: ['For', 'Name', 'Phone', 'Email', 'Pledged', 'Given', 'Still to give', 'By'],
    rows: async (db) => (await db.all(`SELECT d.name AS drive, d.due, p.name, p.phone, p.email, l.cents, (SELECT coalesce(sum(cents),0) FROM gifts WHERE ignored=0 AND drive_id=d.id AND person_id=p.id) AS given
      FROM pledges l JOIN drives d ON d.id=l.drive_id JOIN people p ON p.id=l.person_id ORDER BY d.closed, d.id DESC, lower(p.name)`))
      .map((r) => [r.drive, r.name, r.phone, r.email, cents(r.cents), cents(r.given), cents(Math.max(0, r.cents - r.given)), day(r.due)]) },
  gifts: { title: 'All gifts', about: 'Every gift, with its date, person and payment method.', by: ['dates'], money: true,
    heads: ['Date', 'Name', 'For', 'How', 'Amount', 'Payer', 'Bank message'],
    rows: async (db, f) => (await db.all('SELECT g.*, p.name FROM gifts g LEFT JOIN people p ON p.id=g.person_id WHERE g.ignored=0 AND g.day BETWEEN ? AND ? ORDER BY g.day, g.id', f.from, f.to))
      .map((g) => [day(g.day), g.name ?? 'Not linked', KIND[g.kind], METHODS[g.method], cents(g.cents), g.payer, g.message]) },
};
const SECTIONS = [['Attendance', ['attendance', 'attendees', 'absent', 'rate', 'first']], ['People and groups', ['members', 'birthdays', 'groups', 'meetings', 'followups']], ['Events and messages', ['events', 'messages']], ['Giving', ['giving', 'givers', 'pledges', 'gifts']]];

export function reportPages(app, { db, only, page, text, int, now }) {
  const staff = only('admin', 'treasurer');
  // Treasurers see money only; attendance and follow-up stay with admins.
  const mine = (req) => Object.entries(REPORTS).filter(([, r]) => r.money || req.user.role === 'admin');
  const isoDay = (ms, tz) => new Date(localMs(ms, tz)).toISOString().slice(0, 10);

  const filters = (req, r) => {
    const tz = req.s.timezone, today = isoDay(now(), tz), good = (v) => DAY.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
    const early = r?.recent ? new Date(Date.parse(today) - r.recent * DAY_MS).toISOString().slice(0, 10) : `${today.slice(0, 4)}-01-01`;
    let [from, to] = [[req.query.from, early], [req.query.to, today]].map(([v, d]) => (good(text(v)) ? text(v) : d));
    if (from > to) [from, to] = [to, from];
    const start = parseLocal(`${from}T00:00`, tz), last = parseLocal(`${new Date(Date.parse(to) + DAY_MS).toISOString().slice(0, 10)}T00:00`, tz) - 1;
    const status = text(req.query.status);
    return { from, to, today, start, last, end: Math.min(last, now()), group: int(req.query.group, 0, 1e9), status: STATUS[status] ? status : '',
      dayOf: (ms) => isoDay(ms, tz), timeOf: (ms) => new Date(localMs(ms, tz)).toISOString().slice(11, 16) };
  };
  const query = (f) => new URLSearchParams({ from: f.from, to: f.to, ...(f.group && { group: f.group }), ...(f.status && { status: f.status }) });
  const plain = (c) => (c == null ? '' : c.day ?? (c.cents != null ? (c.cents / 100).toFixed(2) : c.percent != null ? `${Math.round(c.percent * 100)}%` : c));
  const pretty = (req) => (c) => (c == null || c === '' ? '–' : c.day ? showDay(c.day) : c.cents != null ? new Intl.NumberFormat('en-GB', { style: 'currency', currency: req.s.currency }).format(c.cents / 100) : plain(c));
  const heads = (req, r) => r.heads.map((x) => (r.money && ['Total', 'Amount'].includes(x) ? `${x} (${req.s.currency})` : x));
  const excel = (res, name, sheets) => res.attachment(name).type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(toXlsx(sheets));

  const presets = (today) => {
    const y = +today.slice(0, 4), m = +today.slice(5, 7), iso = (yy, mm, dd) => new Date(Date.UTC(yy, mm, dd)).toISOString().slice(0, 10);
    return [['This month', iso(y, m - 1, 1), today], ['Last month', iso(y, m - 2, 1), iso(y, m - 1, 0)], ['This year', iso(y, 0, 1), today], ['Last year', iso(y - 1, 0, 1), iso(y - 1, 11, 31)]];
  };
  const dateFields = (f) => h`${field('From', input('from', f.from, 'type="date" required'))}${field('To', input('to', f.to, 'type="date" required'))}`;

  app.get('/reports', staff, (req, res) => {
    const f = filters(req), can = new Set(mine(req).map(([k]) => k));
    page(req, res, 'Reports', h`<h1>Reports</h1><p>Open a report to choose dates or a group, then download it for Excel or print it.</p>
      <section><h2>Download everything</h2><p>One Excel file with a sheet for each report below.</p><form action="/reports/all/xlsx" class="filters dates">${dateFields(f)}<button>Download Excel</button></form></section>
      ${SECTIONS.map(([name, keys]) => [name, keys.filter((k) => can.has(k))]).filter(([, keys]) => keys.length).map(([name, keys]) => h`<section><h2>${name}</h2><ul class="reports">${keys.map((k) => h`<li><a href="/reports/${k}">${REPORTS[k].title}</a><span>${REPORTS[k].about}</span></li>`)}</ul></section>`)}`);
  });

  app.get('/reports/all/xlsx', staff, async (req, res) => {
    const f = { ...filters(req), group: 0, status: '' }, sheets = [];
    for (const [, r] of mine(req)) sheets.push({ name: r.title, rows: [heads(req, r), ...await r.rows(db, f)] });
    excel(res, `f8manage-reports-${f.from}-to-${f.to}.xlsx`, sheets);
  });

  const find = (req, res, next) => {
    req.report = mine(req).find(([k]) => k === req.params.key)?.[1];
    return req.report ? next() : res.status(404).send('Not found.');
  };
  app.get('/reports/:key', staff, find, async (req, res) => {
    const r = req.report, f = filters(req, r), rows = await r.rows(db, f), path = `/reports/${req.params.key}`, q = query(f), dated = r.by.includes('dates');
    const groups = r.by.includes('group') ? (await db.all('SELECT id,name FROM groups ORDER BY lower(name)')).map((g) => [g.id, g.name]) : [];
    const chosen = [dated && `${showDay(f.from)} to ${showDay(f.to)}`, groups.find(([id]) => id === f.group)?.[1], r.by.includes('status') && STATUS[f.status]].filter(Boolean).join(', ');
    page(req, res, r.title, h`<p class="noprint"><a href="/reports">All reports</a></p>
      <div class="head"><div><h1>${r.title}</h1><p>${[req.s.church_name, chosen].filter(Boolean).join(' · ')}</p></div><div class="actions noprint"><a class="btn" href="${path}/xlsx?${q}">Download Excel</a><a class="btn quiet" href="${path}/csv?${q}">CSV</a><a class="btn quiet" href="${path}/print?${q}">Print or PDF</a></div></div>
      <div class="noprint">${dated && h`<p class="presets">${presets(f.today).map(([t, from, to]) => h`<a href="${path}?${query({ ...f, from, to })}"${from === f.from && to === f.to && h` aria-current="true"`}>${t}</a> `)}</p>`}
      <form class="filters dates">${dated && dateFields(f)}${groups.length > 0 && field('Group', select('group', [['', 'All groups'], ...groups], f.group || ''))}${r.by.includes('status') && field('Status', select('status', [['', dated ? 'All but inactive' : 'Everyone'], ...Object.entries(STATUS)], f.status))}<button class="quiet">Show</button></form></div>
      <p class="muted">${rows.length} ${rows.length === 1 ? 'row' : 'rows'}${rows.length > SHOWN && `. The first ${SHOWN} are shown here; downloads have all of them`}.</p>
      ${table(heads(req, r), rows.slice(0, SHOWN).map((x) => x.map(pretty(req))), 'Nothing to report for this choice.')}`);
  });
  // The whole report on one page. The browser's print window can save it as a PDF.
  app.get('/reports/:key/print', staff, find, async (req, res) => {
    const r = req.report, f = filters(req, r), rows = await r.rows(db, f);
    const group = f.group && r.by.includes('group') && (await db.get('SELECT name FROM groups WHERE id=?', f.group))?.name;
    page(req, res, r.title, h`<p class="noprint"><a href="/reports/${req.params.key}?${query(f)}">Back</a></p><div class="head"><div><h1>${r.title}</h1><p>${[req.s.church_name, r.by.includes('dates') && `${showDay(f.from)} to ${showDay(f.to)}`, group, r.by.includes('status') && STATUS[f.status]].filter(Boolean).join(' · ')}</p></div><button class="noprint" data-print>Print or save as PDF</button></div>
      <div class="sheet">${table(heads(req, r), rows.map((x) => x.map(pretty(req))), 'Nothing to report for this choice.')}</div>`);
  });
  app.get('/reports/:key/:type', staff, find, async (req, res) => {
    const r = req.report, f = filters(req, r), type = req.params.type;
    if (type !== 'csv' && type !== 'xlsx') return res.status(404).send('Not found.');
    const rows = [heads(req, r), ...await r.rows(db, f)];
    const name = `${r.title.toLowerCase().replaceAll(' ', '-')}${r.by.includes('dates') ? `-${f.from}-to-${f.to}` : `-${f.today}`}.${type}`;
    if (type === 'xlsx') return excel(res, name, [{ name: r.title, rows }]);
    // The mark at the start makes Excel read accents correctly.
    res.attachment(name).type('text/csv').send(`\uFEFF${rows.map((x) => x.map((c) => csvCell(plain(c))).join(',')).join('\r\n')}`);
  });
}
