import express from 'express';
import QRCode from 'qrcode';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { token } from './db.js';
import { h, raw, sha, hashPassword, checkPassword, parseLocal, localMs, fmt, parseCsv, csvCell } from './lib.js';
import { COUNTRIES, isCountry, countryName, normalPhone, phoneCountry, showPhone, zonesOf } from './countries.js';
import { asCsv, readTable, guessPeople, phoneColumns, statusOf, PEOPLE_COLUMNS } from './files.js';
import { EARLY, LATE, fillText } from './core.js';
import { normalIban, showIban } from './giving.js';
import { MONTHS, birthdayOf, parseBirthday, monthFirst, showBirthday, upcoming } from './birthdays.js';
import { givingPages } from './giving-pages.js';
import { reportPages } from './report-pages.js';
import { sitePages } from './site-pages.js';
import { communityPages } from './community-pages.js';
import { groupPages, ids } from './group-pages.js';
import { APP, adminPage, publicPage, field, input, select, check, table, filePicker, attendanceChart } from './views.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const CHANNELS = [['sms', 'SMS'], ['whatsapp', 'WhatsApp'], ['email', 'Email']];
const chName = Object.fromEntries(CHANNELS);
const ROLES = [['leader', 'Leader'], ['treasurer', 'Treasurer'], ['admin', 'Admin']];
const STATUSES = [['visitor', 'Visitor'], ['member', 'Member'], ['inactive', 'Inactive']];
const MSG_STATUS = { queued: 'Waiting', sending: 'Sending', sent: 'Handed to provider', failed: 'Failed', cancelled: 'Cancelled', test: 'Test only, not sent' };
const DAY = 864e5;

export function makeApp(db, core, { trustProxy = 0, background = (p) => { p.catch((e) => console.error('Background work failed:', e)); } } = {}) {
  const { now, baseUrl } = core;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  app.use(async (req, res, next) => {
    res.set({ 'Content-Security-Policy': "default-src 'self'; frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://open.spotify.com; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
    next();
  });
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
  app.use(express.urlencoded({ extended: false, limit: '12mb' }), express.json({ limit: '100kb' }));
  app.use(async (req, res, next) => {
    req.body ??= {};
    // Cross-site form posts are refused. Webhooks authenticate with their secret instead.
    if (req.method === 'POST' && !req.path.startsWith('/webhooks/')) {
      const site = req.get('sec-fetch-site'), origin = req.get('origin');
      const ok = site ? site === 'same-origin' || site === 'none' : !origin || URL.parse(origin)?.host === req.get('host');
      if (!ok) return res.status(403).send('Request blocked: it came from another site.');
    }
    req.cookies = Object.fromEntries((req.get('cookie') ?? '').split(/; */).map((c) => c.split('=')).filter((c) => c.length === 2));
    const s = req.cookies.sid && await db.get('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires>?', sha(req.cookies.sid), now());
    req.user = s || null;
    req.s = await db.settings();
    if (!req.path.startsWith('/webhooks/')) res.set('Cache-Control', 'no-store');
    next();
  });

  /** Send what is due once this response is finished. */
  const kick = (res) => background(new Promise((ok) => { res.on('close', ok); }).then(core.tick));
  app.use((req, res, next) => {
    if (req.method === 'POST' && req.user?.role === 'admin' && /^\/(messages|services|settings|people|events|groups)/.test(req.path) && req.path !== '/messages/preview') kick(res);
    next();
  });

  const cookie = (res, name, value, days) => res.cookie(name, value, { httpOnly: true, sameSite: 'lax', secure: baseUrl.startsWith('https:'), maxAge: days * DAY });
  const hits = new Map();
  const limit = (max, minutes, key = (req) => req.ip) => async (req, res, next) => {
    const k = `${req.route.path}|${key(req)}`, t = now();
    if (hits.size > 20000) hits.clear();
    const e = hits.get(k);
    if (!e || e.until < t) hits.set(k, { n: 1, until: t + minutes * 6e4 });
    else if (++e.n > max) return res.status(429).send('Too many attempts. Please wait a few minutes and try again.');
    next();
  };
  const text = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const int = (v, lo, hi, d = lo) => { const n = Number.parseInt(v, 10); return Number.isNaN(n) ? d : Math.min(hi, Math.max(lo, n)); };
  const phoneOf = (req, v = req.body.phone) => normalPhone(v, chosen(req));
  const chosen = (req) => (isCountry(req.body.country) ? req.body.country : req.s.country);
  const countryField = (label, value, hint) => field(label, select('country', COUNTRIES, value, 'autocomplete="off"'), hint);
  const phoneFields = (country, label, value, attrs) => [countryField('Country of phone number', country), field(label, input('phone', value, `type="tel" inputmode="tel" ${attrs}`))];
  const emailOf = (v) => { const e = text(v); return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(e) ? e : null; };
  class Bad extends Error {}
  const need = (v, msg) => { if (v == null || v === '' || v === false) throw new Bad(msg); return v; };
  const go = (res, to, msg) => { if (msg) res.cookie('flash', msg, { httpOnly: true, sameSite: 'lax', maxAge: 60e3 }); res.redirect(303, to); };

  const page = (req, res, title, body) => {
    let flash = ''; try { flash = decodeURIComponent(req.cookies.flash ?? ''); } catch { /* ignore a damaged cookie */ }
    if (flash) res.clearCookie('flash');
    const missing = CHANNELS.filter(([c]) => !core.senders[c]).map(([, n]) => n).join(', ');
    res.send(String(adminPage({ title, church: req.s.church_name, accent: req.s.accent, user: req.user ?? { role: 'member' }, path: req.path, flash, testMode: missing }, body)));
  };
  const pub = (req, res, title, body, head) => res.send(String(publicPage({ title, church: req.s.church_name, accent: req.s.accent, head }, body)));
  const anyUser = () => db.get('SELECT 1 FROM users LIMIT 1');
  const staff = async (req, res, next) => (req.user ? next() : res.redirect(303, await anyUser() ? '/login' : '/setup'));
  const HOME = { admin: '/', treasurer: '/giving', leader: '/followups' };
  const only = (...roles) => (req, res, next) => staff(req, res, () => (roles.includes(req.user.role) ? next() : req.path === '/' ? res.redirect(303, HOME[req.user.role]) : res.status(403).send('Your account can’t open this page.')));
  const admin = only('admin');
  const when = (req, ms, o) => fmt(ms, req.s.timezone, o);
  const todayOf = (req) => new Date(localMs(now(), req.s.timezone)).toISOString().slice(0, 10);
  const wallInput = (req, ms) => new Date(localMs(ms, req.s.timezone)).toISOString().slice(0, 16);

  // ---------- Sign in ----------
  const login = async (res, id) => {
    const t = token();
    await db.run('DELETE FROM sessions WHERE expires<?', now());
    await db.run('INSERT INTO sessions VALUES(?,?,?)', sha(t), id, now() + 30 * DAY);
    cookie(res, 'sid', t, 30);
  };
  app.get('/setup', async (req, res) => {
    if (await anyUser()) return res.redirect(303, '/login');
    pub(req, res, 'Set up', h`<h1>Set up F8Manage</h1><form method="post">
      ${field('Church name', input('church', '', 'required'))}${countryField('Country', req.s.country, 'Sets the usual phone code and time zone.')}${field('Your name', input('name', '', 'required autocomplete="name"'))}
      ${field('Email', input('email', '', 'type="email" required autocomplete="username"'))}
      ${field('Password', input('password', '', 'type="password" minlength="10" required autocomplete="new-password"'), 'At least 10 characters.')}
      <button>Create admin account</button></form>`);
  });
  app.post('/setup', limit(10, 15), async (req, res) => {
    if (await anyUser()) return res.redirect(303, '/login');
    const id = await saveUser(req.body, 'admin');
    await db.set('church_name', need(text(req.body.church, 80), 'Enter your church name.'));
    const country = chosen(req);
    await db.set('country', country); await db.set('timezone', zoneFor(country, req.s.timezone));
    await login(res, id); go(res, '/settings', 'Welcome! Check your time zone and add your weekly services.');
  });
  /** Keep the time zone if it belongs to the country, otherwise move to one that does. */
  const zoneFor = (country, zone) => { const z = zonesOf(country); return !z.length || z.includes(zone) ? zone : z[0]; };
  async function saveUser(b, role) {
    const pw = typeof b.password === 'string' ? b.password : '';
    need(pw.length >= 10 && pw.length <= 200, 'Use a password of at least 10 characters.');
    const name = need(text(b.name, 80), 'Enter a name.'), email = need(emailOf(b.email), 'Enter a valid email.');
    need(!await db.get('SELECT 1 FROM users WHERE lower(email)=lower(?)', email), 'That email already has an account.');
    return (await db.get('INSERT INTO users(name,email,password,role) VALUES(?,?,?,?) RETURNING id', name, email, hashPassword(pw), role)).id;
  }
  app.get('/login', async (req, res) => {
    if (!await anyUser()) return res.redirect(303, '/setup');
    pub(req, res, 'Sign in', h`<h1>Sign in to ${APP}</h1>${req.query.bad && h`<p class="error" role="alert">That email and password don’t match.</p>`}<form method="post">
      ${field('Email', input('email', '', 'type="email" required autocomplete="username"'))}
      ${field('Password', input('password', '', 'type="password" required autocomplete="current-password"'))}<button>Sign in</button></form>`);
  });
  const dummy = hashPassword(token());
  app.post('/login', limit(60, 15), limit(10, 15, (req) => `user:${text(req.body.email).toLowerCase()}`), async (req, res) => {
    const u = await db.get('SELECT * FROM users WHERE lower(email)=lower(?)', text(req.body.email));
    const ok = checkPassword(String(req.body.password ?? '').slice(0, 200), u?.password ?? dummy);
    if (!u || !ok) return res.redirect(303, '/login?bad=1');
    await login(res, u.id); res.redirect(303, '/');
  });
  app.post('/logout', async (req, res) => {
    if (req.cookies.sid) await db.run('DELETE FROM sessions WHERE hash=?', sha(req.cookies.sid));
    res.clearCookie('sid'); res.clearCookie('jk', { path: '/community' }); res.redirect(303, '/login');
  });

  // ---------- Public check-in ----------
  const done = (req, res, r, kiosk, meeting) => pub(req, res, 'Checked in', h`<div class="tick-big" aria-hidden="true">✓</div>
    <h1>${r.result === 'again' ? 'You’re already checked in' : 'You’re checked in'}</h1><p>${r.service.name}</p>
    ${kiosk ? h`<p data-reload="/checkin?kiosk=1">Next person in a moment…</p><p><a href="/checkin?kiosk=1">Next person</a></p>`
      : h`${!meeting && h`<form method="post" action="/checkin/guests">${field('People with you who have no phone', input('guests', '0', 'type="number" min="0" max="20" inputmode="numeric"'), 'Children, for example.')}<button class="quiet">Update</button></form>`}
      <form method="post" action="/checkin/forget"><button class="link">Not you? Use another number</button></form>`}`);
  const closed = async (req, res) => {
    const n = await db.get('SELECT * FROM services WHERE cancelled=0 AND starts_at>? ORDER BY starts_at LIMIT 1', now());
    pub(req, res, 'Check-in closed', h`<h1>Check-in isn’t open</h1><p>${n ? h`${n.name} is on ${when(req, n.starts_at)}. Check-in opens an hour before.` : 'Please ask an usher for help.'}</p>`);
  };
  const phoneForm = (kiosk, country, error, phone = '') => h`<h1>Check in</h1>${error && h`<p class="error" role="alert">${error}</p>`}<form method="post" action="/checkin">
    ${phoneFields(country, 'Your phone number', phone, `required autofocus autocomplete="${kiosk ? 'off' : 'tel'}"`)}
    ${kiosk && [h`<input type="hidden" name="kiosk" value="1">`, field('People with you who have no phone', input('guests', '0', 'type="number" min="0" max="20" inputmode="numeric"'))]}
    <button>Check in</button></form>`;
  const newForm = (kiosk, phone, guests) => h`<h1>Welcome! Is this your first time?</h1><p>We don’t have ${phone} yet. Tell us your name and you’re in.</p><form method="post" action="/checkin">
    <input type="hidden" name="phone" value="${phone}"><input type="hidden" name="guests" value="${guests}">${kiosk && h`<input type="hidden" name="kiosk" value="1">`}
    ${field('Full name', input('name', '', 'required autofocus maxlength="80"'))}
    ${field('Address (optional)', input('address', '', 'maxlength="200" autocomplete="street-address"'), 'Street, number, postcode and town.')}
    ${check('consent', false, 'The church may send me messages. I can stop them at any time.')}
    <p class="muted">We keep your name, number, address and attendance so the church can welcome you and stay in touch. You can ask us to show or delete them at any time.</p>
    <button>Check in</button></form><p><a href="/checkin${kiosk ? '?kiosk=1' : ''}">Wrong number?</a></p>`;
  const known = async (req) => req.cookies.pid && await db.get('SELECT * FROM people WHERE token=?', req.cookies.pid);

  const todaysMeetings = (req, personId = 0) => db.all(`SELECT m.*, g.name, EXISTS(SELECT 1 FROM group_members WHERE group_id=g.id AND person_id=?) AS member
    FROM meetings m JOIN groups g ON g.id=m.group_id WHERE m.day=? ORDER BY lower(g.name)`, personId, new Date(localMs(now(), req.s.timezone)).toISOString().slice(0, 10));
  app.get('/checkin', async (req, res) => {
    const kiosk = req.query.kiosk === '1';
    if (!await core.currentService()) await core.planServices(); // in case the background check was missed
    if (!await core.currentService() && !(await todaysMeetings(req)).length) return closed(req, res);
    const p = !kiosk && await known(req);
    // A returning phone only has to confirm the number it used before.
    if (p?.phone) return pub(req, res, 'Check in', h`<h1>Hello ${p.name.split(' ')[0]}</h1><p>Is this still your number?</p><p class="ref">${showPhone(p.phone)}</p><form method="post" action="/checkin"><input type="hidden" name="remembered" value="1"><button>Yes, check me in</button></form>
      <form method="post" action="/checkin/forget"><button class="link">No, use another number</button></form>`);
    pub(req, res, 'Check in', phoneForm(kiosk, req.s.country));
  });
  // One QR code serves everything: the phone number finds the person, then the service or meeting that is on now.
  // A whole congregation can share one Wi-Fi address, so this limit is generous.
  app.post('/checkin', limit(1500, 10), async (req, res) => {
    const b = req.body, kiosk = b.kiosk === '1', guests = int(b.guests, 0, 20), name = text(b.name, 80), address = text(b.address), consent = b.consent === '1';
    const person = b.remembered === '1' && await known(req), phone = person ? null : phoneOf(req);
    if (!person && !phone) return pub(req, res, 'Check in', phoneForm(kiosk, chosen(req), 'That doesn’t look like a phone number. Check the country too.', text(b.phone, 30)));
    const who = person || await db.get('SELECT * FROM people WHERE phone=?', phone);
    const service = await core.currentService(), meetings = await todaysMeetings(req, who?.id);
    let places = [...(service ? [{ key: 'service', name: service.name }] : []), ...meetings.filter((m) => m.member).map((m) => ({ key: `m${m.id}`, name: m.name, meeting: m }))];
    if (!places.length) places = meetings.map((m) => ({ key: `m${m.id}`, name: m.name, meeting: m }));
    if (!places.length) return closed(req, res);
    if (!who && !name) return pub(req, res, 'Welcome', newForm(kiosk, phone, guests));
    const place = places.length === 1 ? places[0] : places.find((x) => x.key === b.place);
    if (!place) {
      const keep = Object.entries({ phone, name, address, guests, consent: consent && 1, kiosk: kiosk && 1, remembered: person && 1 }).filter(([, v]) => v);
      return pub(req, res, 'Check in', h`<h1>Where are you today?</h1><form method="post" action="/checkin" class="stack">${keep.map(([k, v]) => h`<input type="hidden" name="${k}" value="${v}">`)}${places.map((x) => h`<button name="place" value="${x.key}">${x.name}</button>`)}</form>`);
    }
    const ask = { person: person || undefined, phone, name, address, consent };
    const r = place.meeting ? await core.joinMeeting(place.meeting, ask) : await core.checkIn({ ...ask, guests, method: kiosk ? 'tablet' : 'qr' });
    if (r.result === 'closed') return closed(req, res);
    if (r.result === 'unknown') return pub(req, res, 'Welcome', newForm(kiosk, phone, guests));
    if (r.first) kick(res);
    if (!kiosk && !person) cookie(res, 'pid', r.person.token, 400);
    done(req, res, r, kiosk, !!place.meeting);
  });
  app.post('/checkin/guests', async (req, res) => {
    const p = await known(req), s = await core.currentService();
    if (p && s) await db.run('UPDATE attendance SET guests=? WHERE service_id=? AND person_id=?', int(req.body.guests, 0, 20), s.id, p.id);
    pub(req, res, 'Saved', h`<div class="tick-big" aria-hidden="true">✓</div><h1>Saved. Thank you!</h1>`);
  });
  app.post('/checkin/forget', async (req, res) => { res.clearCookie('pid'); res.redirect(303, '/checkin'); });

  app.get('/u/:token', async (req, res) => pub(req, res, 'Stop messages', h`<h1>Stop church messages?</h1><form method="post"><button>Stop messages</button></form>`));
  app.post('/u/:token', async (req, res) => {
    const p = await db.get('SELECT id FROM people WHERE token=?', req.params.token);
    if (p) await core.optOut(p.id);
    pub(req, res, 'Stopped', h`<h1>You won’t get any more messages</h1>`);
  });

  // ---------- Webhooks ----------
  const hook = async (req, res, next) => {
    const a = Buffer.from(sha(req.params.secret)), b = Buffer.from(sha(req.s.webhook_secret));
    timingSafeEqual(a, b) ? next() : res.status(404).end();
  };
  app.post('/webhooks/inbound/:secret', hook, async (req, res) => {
    const phone = phoneOf(req, req.body.From ?? req.body.from), said = text(req.body.Body ?? req.body.text, 200);
    let reply = '';
    const [, word = '', rest = ''] = said.match(/^(\S+)\s*(.*)$/s) ?? [];
    const p = phone && await db.get('SELECT * FROM people WHERE phone=?', phone);
    switch (phone && word.toUpperCase()) {
      case 'STOP': case 'UNSUBSCRIBE': if (p) await core.optOut(p.id); break;
      case 'START': if (p) await db.run('UPDATE people SET consent=1 WHERE id=?', p.id); break;
      case 'HERE': case 'PRESENT': {
        const r = await core.checkIn({ phone, name: rest.slice(0, 80), consent: false, method: 'message' });
        if (r.first) kick(res);
        reply = { ok: `You're checked in to ${r.service?.name}. Welcome!`, again: "You're already checked in.", closed: 'Check-in is not open right now.', unknown: 'Welcome! Please reply HERE and your full name, for example: HERE Ama Mensah' }[r.result];
      }
    }
    if (req.body.MessageSid) return res.type('text/xml').send(String(h`${raw('<?xml version="1.0" encoding="UTF-8"?>')}<Response>${reply && h`<Message>${reply}</Message>`}</Response>`));
    res.json({ reply });
  });
  app.post('/webhooks/headcount/:secret', hook, async (req, res) => {
    const n = Number(req.body.count), s = await core.currentService();
    if (!Number.isInteger(n) || n < 0 || n > 1e6) return res.status(400).json({ error: 'Send "count": the total number of people so far.' });
    if (!s) return res.status(409).json({ error: 'No service is open.' });
    await db.run('UPDATE services SET headcount=? WHERE id=?', n, s.id);
    res.json({ service: s.name, count: n });
  });

  app.post('/webhooks/tick/:secret', hook, (req, res) => { kick(res); res.status(202).end(); });

  const { rolesOf, meetingsOf } = groupPages(app, { db, core, only, page, go, need, text, int });

  const { accessOf, prayersOf } = communityPages(app, { db, core, page, pub, go, need, text, int, limit, cookie, phoneOf, phoneFields, only, when, background });

  reportPages(app, { db, only, page, text, int, now });

  // ---------- Dashboard ----------
  const TOTAL = '(SELECT coalesce(sum(1+guests),0) FROM attendance WHERE service_id=s.id)';
  sitePages(app, { db, page, go, need, text, when, now, admin, anyUser });
  app.get('/', admin, async (req, res) => {
    const past = (await db.all(`SELECT s.*, ${TOTAL} total, (SELECT count(*) FROM attendance WHERE service_id=s.id AND first_time=1) firsts
      FROM services s WHERE cancelled=0 AND starts_at<=? ORDER BY starts_at DESC LIMIT 12`, now())).reverse()
      .map((r) => ({ ...r, date: when(req, r.starts_at, { day: 'numeric', month: 'short', year: 'numeric' }), short: when(req, r.starts_at, { day: 'numeric', month: 'short' }) }));
    const n = async (sql, ...a) => (await db.get(sql, ...a)).n;
    const live = await core.currentService(), last = past.at(-1), today = todayOf(req);
    const parties = upcoming(await db.all(`SELECT id,name,phone,birthday,birth_year FROM people WHERE birthday<>'' AND status<>'inactive' ORDER BY lower(name)`), today, 14);
    const tiles = [
      [last?.total ?? 0, last ? `At ${last.name}, ${last.short}` : 'No services yet', '/services'],
      [await n('SELECT count(*) n FROM attendance WHERE first_time=1 AND at>?', now() - 30 * DAY), 'First-timers in 30 days', '/people?status=visitor'],
      [await n(`SELECT count(*) n FROM followups WHERE status='open'`), 'People to follow up', '/followups'],
      [await n('SELECT count(*) n FROM people WHERE consent=1'), 'Agreed to messages', '/messages/new'],
      [await n('SELECT count(*) n FROM prayers WHERE answered=0'), 'Open prayer requests', '/community/prayer'],
    ];
    page(req, res, 'Home', h`${live && h`<section class="live"><div><strong>${live.name}: check-in is open</strong><p>${await n('SELECT coalesce(sum(1+guests),0) n FROM attendance WHERE service_id=?', live.id)} here so far${live.headcount != null && `, ${live.headcount} counted at the door`}</p></div><div class="actions"><a class="btn" href="/services/${live.id}">See who’s here</a><a class="btn quiet" href="/services/${live.id}/whatsapp">Send by WhatsApp</a></div></section>`}
      <h1>Home</h1><div class="tiles">${tiles.map(([v, t, u]) => h`<a class="tile" href="${u}"><b>${v}</b><span>${t}</span></a>`)}</div>
      <section><h2>Birthdays in the next two weeks</h2>${table(['Name', 'Date', 'Turns', ''], parties.map((p) => [h`<a href="/people/${p.id}">${p.name}</a>`, p.on === today ? h`<span class="tag">Today</span>` : `${+p.on.slice(8)} ${MONTHS[+p.on.slice(5, 7) - 1]}`, p.turns ?? '–', p.phone ? h`<a target="_blank" rel="noopener noreferrer" href="https://wa.me/${p.phone.slice(1)}?text=${encodeURIComponent(`Happy birthday, ${p.name.split(' ')[0]}!`)}">WhatsApp</a>` : '']), 'None. Add birthdays on people’s pages, or import them.')}</section>
      <section><h2>People at recent services</h2>${attendanceChart(past)}
      ${past.length > 0 && h`<details><summary>Show as a table</summary>${table(['Service', 'Date', 'Checked in', 'Door count', 'First-timers'], past.toReversed().map((r) => [r.name, r.date, r.total, r.headcount ?? '–', r.firsts]))}</details>`}</section>`);
  });

  // ---------- People ----------
  const groupOpts = async () => (await db.all('SELECT id,name FROM groups ORDER BY lower(name)')).map((g) => [g.id, g.name]);
  app.get('/people', admin, async (req, res) => {
    const find = text(req.query.q), status = text(req.query.status), group = text(req.query.group), off = int(req.query.from, 0, 1e6);
    const like = `%${find.replace(/[\\%_]/g, '\\$&')}%`, digits = find.replace(/\D/g, '').replace(/^0+/, '');
    const where = `(?='' OR p.name ILIKE ? ESCAPE '\\' OR (?<>'' AND p.phone ILIKE ?)) AND (?='' OR p.status=?) AND (?='' OR EXISTS(SELECT 1 FROM group_members WHERE person_id=p.id AND group_id=?))`;
    const args = [find, like, digits, `%${digits}%`, status, status, group, int(group, 0, 1e9)];
    const total = (await db.get(`SELECT count(*) n FROM people p WHERE ${where}`, ...args)).n;
    const rows = await db.all(`SELECT p.*, (SELECT string_agg(g.name, '; ' ORDER BY g.name) FROM group_members m JOIN groups g ON g.id=m.group_id WHERE m.person_id=p.id) AS grp, (SELECT max(v.starts_at) FROM attendance a JOIN services v ON v.id=a.service_id WHERE a.person_id=p.id) last
      FROM people p WHERE ${where} ORDER BY p.name LIMIT 100 OFFSET ?`, ...args, off);
    const more = (n) => `/people?${new URLSearchParams({ q: find, status, group, from: n })}`;
    page(req, res, 'People', h`<div class="head"><h1>People</h1><div class="actions"><a class="btn quiet" href="/people/import">Import</a><a class="btn quiet" href="/people.csv">Export</a><a class="btn" href="/people/new">Add person</a></div></div>
      <form class="filters">${input('q', find, 'type="search" placeholder="Name or phone" aria-label="Search"')}${select('status', [['', 'Everyone'], ...STATUSES], status, 'aria-label="Status"')}${select('group', [['', 'All groups'], ...await groupOpts()], group, 'aria-label="Group"')}<button class="quiet">Search</button></form>
      <p class="muted">${total} ${total === 1 ? 'person' : 'people'}</p>
      ${table(['Name', 'Phone', 'Status', 'Group', 'Last here'], rows.map((p) => [h`<a href="/people/${p.id}">${p.name}</a>`, p.phone ?? '–', Object.fromEntries(STATUSES)[p.status], p.grp ?? '–', p.last ? when(req, p.last, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not yet']), 'Nobody matches. Add someone, or import your list.')}
      <p>${off > 0 && h`<a href="${more(Math.max(0, off - 100))}">Previous</a> `}${off + 100 < total && h`<a href="${more(off + 100)}">Next 100</a>`}</p>`);
  });
  app.get('/people.csv', admin, async (req, res) => {
    const rows = await db.all(`SELECT p.*, (SELECT string_agg(g.name, '; ' ORDER BY g.name) FROM group_members m JOIN groups g ON g.id=m.group_id WHERE m.person_id=p.id) AS grp, (SELECT string_agg(r.name, '; ' ORDER BY r.name) FROM person_roles x JOIN church_roles r ON r.id=x.role_id WHERE x.person_id=p.id) AS roles FROM people p ORDER BY p.name`);
    res.attachment('people.csv').type('text/csv').send([['name', 'phone', 'email', 'address', 'status', 'group', 'roles', 'birthday', 'messages', 'notes'], ...rows.map((p) => [p.name, p.phone, p.email, p.address, p.status, p.grp, p.roles, p.birthday && (p.birth_year ? `${p.birth_year}-${p.birthday}` : showBirthday(p)), p.consent ? 'yes' : 'no', p.notes])].map((r) => r.map(csvCell).join(',')).join('\r\n'));
  });
  app.get('/people/import', admin, async (req, res) => page(req, res, 'Import people', h`<h1>Import people</h1><p>Use an export from another church app, a spreadsheet, or your contacts from Google, Outlook, Hotmail, Yahoo or your phone. Excel (new and old), OpenDocument, CSV and contact files (vCard) all work. You check the columns before anything is saved.</p>
    <details><summary>How to get your contacts file</summary><ul><li><b>Google or Gmail:</b> open contacts.google.com on a computer, choose Export, then Google CSV.</li><li><b>Hotmail, Outlook or Live:</b> open People on outlook.com, choose Manage contacts, then Export.</li><li><b>iPhone or iCloud:</b> open Contacts on icloud.com, select the people, then Export vCard.</li><li><b>Android:</b> open Contacts, then look for Export in its settings.</li><li><b>Yahoo:</b> open Contacts, then look for Export.</li></ul><p>Remove anyone who isn’t part of your church before you import.</p></details>
    <form method="post" class="narrow">${filePicker('.csv,.tsv,.txt,.xlsx,.xls,.xlsb,.xlsm,.ods,.vcf')}${field('Or paste a list here', h`<textarea name="csv" id="csv" rows="6" required></textarea>`, 'The first row must have headings.')}<button>Next: check columns</button></form>`));
  const readList = (req) => {
    let csv; try { csv = asCsv(req.body.csv); } catch { throw new Bad('We couldn’t open that file. If it has a password, remove it and try again.'); }
    const [head, ...rows] = readTable(csv);
    need(head && rows.length, 'That file has no people in it. The first row must have headings, with one person on each row below.');
    need(rows.length <= 20000, 'That’s more than 20,000 rows. Split the file and import it in parts.');
    return { csv, head, rows };
  };
  const cut = (v) => v.split(/[;|]/).map((x) => x.trim().slice(0, 80)).filter(Boolean);
  const readRow = (req, cols, head, rows) => { const today = todayOf(req), us = monthFirst(rows.map((r) => r[cols.birthday] ?? '')); return (r, i) => {
    const at = (k, max = 200) => (cols[k] >= 0 ? r[cols[k]] ?? '' : '').trim().slice(0, max);
    // The chosen phone column first, then the file's other phone columns.
    const phones = cols.phone >= 0 ? [cols.phone, ...phoneColumns(head)].map((c) => r[c] ?? '') : [];
    // Keep the first valid number when a cell holds several.
    const phone = phones.join(';').split(/[;,|]| \/ |:::/).map((x) => phoneOf(req, x)).find(Boolean) ?? null;
    return { row: i + 2, name: (at('name') || `${at('first')} ${at('last')}`.trim()).slice(0, 80), phone, email: emailOf(at('email')), address: [at('address').replace(/\s*\n\s*/g, ', '), `${at('postcode')} ${at('city')}`.trim()].filter(Boolean).join(', ').slice(0, 200), status: statusOf(at('status')), groups: cut(at('groups')), roles: cut(at('roles')), notes: at('notes', 2000), ...(parseBirthday(at('birthday'), today, us) ?? { birthday: '', birth_year: null }), unread: Boolean(at('birthday')) };
  }; };
  app.post('/people/import', admin, async (req, res) => {
    const { csv, head, rows } = readList(req), cols = guessPeople(head), sample = rows.slice(0, 5).map(readRow(req, cols, head, rows));
    const options = [[-1, 'Not in the file'], ...head.map((n, i) => [i, n || `Column ${i + 1}`])];
    page(req, res, 'Check columns', h`<h1>Check columns</h1><p>${rows.length} ${rows.length === 1 ? 'row' : 'rows'} found. This is how the first ones will be saved:</p>
      <section>${table(['Name', 'Phone', 'Email', 'Address', 'Birthday', 'Status', 'Groups', 'Roles'], sample.map((p) => [p.name || 'Missing', p.phone ?? '–', p.email ?? '–', p.address || '–', showBirthday(p) || '–', Object.fromEntries(STATUSES)[p.status], p.groups.join(', ') || '–', p.roles.join(', ') || '–']))}</section>
      <form method="post" action="/people/import/save" class="narrow"><textarea name="csv" hidden>${raw('\n')}${csv}</textarea>${Object.entries(PEOPLE_COLUMNS).map(([k, [label]]) => field(label, select(k, options, cols[k])))}
      ${countryField('Country of the phone numbers', req.s.country, 'Numbers that start with + or 00 keep their own country.')}${check('consent', false, 'Everyone on this list has agreed to receive messages from the church')}
      <p class="muted">People already saved are skipped, so importing twice is safe. Someone saved with only a name gets their phone and email when a later file has them. New groups and roles are created for you.</p><button>Import ${rows.length} ${rows.length === 1 ? 'person' : 'people'}</button></form>`);
  });
  app.post('/people/import/save', admin, async (req, res) => {
    const { head, rows } = readList(req), cols = Object.fromEntries(Object.keys(PEOPLE_COLUMNS).map((k) => [k, int(req.body[k], -1, head.length - 1)]));
    need(cols.name >= 0 || cols.first >= 0 || cols.last >= 0, 'Choose the column with the names.');
    const all = rows.map(readRow(req, cols, head, rows)), odd = all.filter((p) => p.unread && !p.birthday).length, good = all.filter((p) => p.name), bad = all.filter((p) => !p.name), bare = good.filter((p) => !p.phone && !p.email).length;
    const { left, filled } = await core.importPeople(good, req.body.consent === '1');
    const list = (x) => `${x.slice(0, 15).map((p) => p.row).join(', ')}${x.length > 15 ? '…' : ''}`;
    go(res, '/people', `${good.length - left.length - filled} added.${filled ? ` ${filled} completed with new details.` : ''}${left.length ? ` ${left.length} already saved.` : ''}${bare ? ` ${bare} in this file ${bare === 1 ? 'has' : 'have'} no valid phone or email. Add one so they can check in and get messages.` : ''}${odd ? ` ${odd} birthdays couldn’t be read.` : ''}${bad.length ? ` ${bad.length} skipped, with no name: rows ${list(bad)}.` : ''}`);
  });
  const personForm = async (p, country) => { const groups = await groupOpts(), member = new Set((await db.all('SELECT group_id FROM group_members WHERE person_id=?', p.id ?? 0)).map((x) => x.group_id)); return h`<form method="post" class="narrow">${field('Full name', input('name', p.name, 'required maxlength="80"'))}${phoneFields(phoneCountry(p.phone) ?? country, 'Phone', p.phone ?? '', '')}
    ${field('Email', input('email', p.email ?? '', 'type="email"'))}${field('Address', input('address', p.address ?? '', 'maxlength="200"'))}
    <fieldset><legend>Birthday</legend><div class="row birth">${field('Day', input('bday', p.birthday ? +p.birthday.slice(3) : '', 'type="number" min="1" max="31"'))}${field('Month', select('bmonth', [['', '–'], ...MONTHS.map((m, i) => [i + 1, m])], p.birthday ? +p.birthday.slice(0, 2) : ''))}${field('Year (optional)', input('byear', p.birth_year ?? '', 'type="number" min="1900" max="2100"'))}</div></fieldset>
    ${field('Status', select('status', STATUSES, p.status))}${groups.length > 0 && h`<fieldset><legend>Groups</legend>${groups.map(([id, name]) => h`<label class="check"><input type="checkbox" name="groups" value="${id}"${member.has(id) && raw(' checked')}><span>${name}</span></label>`)}</fieldset>`}
    ${field('Notes', h`<textarea name="notes" rows="3">${p.notes}</textarea>`)}${check('consent', p.consent, 'Agreed to receive messages')}<button>Save</button></form>`; };
  const setGroups = async (id, list) => {
    await db.run('DELETE FROM group_members WHERE person_id=? AND group_id<>ALL(?::int[])', id, list);
    await db.run('INSERT INTO group_members SELECT id, ?::int FROM groups WHERE id=ANY(?::int[]) ON CONFLICT DO NOTHING', id, list);
  };
  const readPerson = async (req) => {
    const b = req.body, phone = text(b.phone) ? need(phoneOf(req), 'That phone number isn’t valid.') : null, email = text(b.email) ? need(emailOf(b.email), 'That email isn’t valid.') : null;
    const dup = phone && await db.get('SELECT id,name FROM people WHERE phone=? AND id<>?', phone, int(req.params.id, 0, 1e9));
    need(!dup, `${dup?.name} already has that phone number.`);
    const born = text(b.bday) || text(b.bmonth) || text(b.byear) ? need(birthdayOf(text(b.bday), text(b.bmonth), text(b.byear), todayOf(req)), 'That birthday isn’t valid. Fill in the day and month; the year is optional.') : { birthday: '', birth_year: null };
    return { name: need(text(b.name, 80), 'Enter a name.'), phone, email, address: text(b.address), status: STATUSES.some(([x]) => x === b.status) ? b.status : 'visitor', groups: ids(b.groups), consent: b.consent === '1' ? 1 : 0, notes: text(b.notes, 2000), ...born };
  };
  app.get('/people/new', admin, async (req, res) => page(req, res, 'Add person', h`<h1>Add person</h1>${await personForm({ name: '', status: 'visitor', notes: '' }, req.s.country)}`));
  app.post('/people/new', admin, async (req, res) => {
    const p = await readPerson(req);
    const id = await db.tx(async () => { const made = await core.addPerson(p); await setGroups(made.id, p.groups); return made.id; });
    go(res, `/people/${id}`, 'Saved.');
  });
  const one = (tbl) => async (req, res, next) => { req.row = await db.get(`SELECT * FROM ${tbl} WHERE id=?`, int(req.params.id, 0, 1e9)); req.row ? next() : res.status(404).send('Not found.'); };
  app.get('/people/:id', admin, one('people'), async (req, res) => {
    const p = req.row;
    const seen = await db.all('SELECT v.name, v.starts_at, a.guests FROM attendance a JOIN services v ON v.id=a.service_id WHERE a.person_id=? ORDER BY v.starts_at DESC LIMIT 12', p.id);
    const msgs = await db.all('SELECT * FROM messages WHERE person_id=? ORDER BY id DESC LIMIT 10', p.id);
    page(req, res, p.name, h`<div class="head"><h1>${p.name}</h1><a class="btn quiet" href="/giving/person/${p.id}">Giving</a></div><div class="cols"><section><h2>Details</h2>${await personForm(p, req.s.country)}
      <form method="post" action="/people/${p.id}/delete" data-confirm="Delete ${p.name} and all their history? This can’t be undone."><button class="link danger">Delete person</button></form></section>
      <div>${await rolesOf(p)}${await accessOf(p)}<section><h2>Attendance</h2>${table(['Service', 'Date', 'With them'], seen.map((x) => [x.name, when(req, x.starts_at), x.guests]), 'Hasn’t checked in yet.')}</section><section><h2>Group meetings</h2>${await meetingsOf(p)}</section>${await prayersOf(req, p)}
      <section><h2>Messages</h2>${table(['Message', 'By', 'Status'], msgs.map((m) => [m.body, chName[m.channel], MSG_STATUS[m.status]]), 'No messages yet.')}</section></div></div>`);
  });
  app.post('/people/:id', admin, one('people'), async (req, res) => {
    const p = await readPerson(req);
    await db.run('UPDATE people SET name=?,phone=?,email=?,address=?,status=?,consent=?,notes=?,birthday=?,birth_year=? WHERE id=?', p.name, p.phone, p.email, p.address, p.status, p.consent, p.notes, p.birthday, p.birth_year, req.row.id);
    await setGroups(req.row.id, p.groups);
    if (!p.consent) await core.optOut(req.row.id);
    go(res, `/people/${req.row.id}`, 'Saved.');
  });
  app.post('/people/:id/delete', admin, one('people'), async (req, res) => { await db.tx(async () => {
      // Amounts stay for the church's totals, without anything that says who gave.
      await db.run(`UPDATE gifts SET payer='', iban='', message='' WHERE person_id=? OR iban IN (SELECT iban FROM bank_accounts WHERE person_id=?)`, req.row.id, req.row.id);
      await db.run('DELETE FROM people WHERE id=?', req.row.id);
    });
    go(res, '/people', `${req.row.name} was deleted.`); });

  // ---------- Services ----------
  app.get('/services', admin, async (req, res) => {
    const rows = (sql, ...a) => db.all(`SELECT s.*, ${TOTAL} total FROM services s WHERE ${sql}`, ...a);
    const line = (s) => [h`<a href="/services/${s.id}">${s.name}</a>`, when(req, s.starts_at), s.cancelled ? 'Cancelled' : s.total, s.headcount ?? '–'];
    const heads = ['Service', 'When', 'Checked in', 'Door count'];
    page(req, res, 'Services', h`<div class="head"><h1>Services</h1><a class="btn" href="/poster">QR poster</a></div>
      <p>Check-in opens by itself an hour before each service and closes ${LATE / 6e4} minutes after it ends, so people can also scan afterwards. Tap a service to see who was there or to fill in attendance.</p>
      <section><h2>Coming up and open now</h2>${table(heads, (await rows('ends_at>=? ORDER BY starts_at', now() - LATE)).map(line), 'Nothing planned. Add your weekly services in Settings, or open check-in for something else below.')}</section>
      <section><h2>Past services</h2>${table(heads, (await rows('ends_at<? ORDER BY starts_at DESC LIMIT 60', now() - LATE)).map(line), 'None yet.')}</section>
      <section><h2>Open check-in for something else, or add a past service</h2><p>Check-in opens an hour before the start, so with the current time it opens right away. For an event you share, tick check-in on the event instead.</p><form method="post" class="row">${field('Name', input('name', '', 'required placeholder="Watch night"'))}${field('Starts', input('starts', wallInput(req, now()), 'type="datetime-local" required'))}${field('Length in minutes', input('minutes', '120', 'type="number" min="15" max="1440" required'))}<button>Open check-in</button></form></section>`);
  });
  app.post('/services', admin, async (req, res) => {
    const t = need(parseLocal(req.body.starts, req.s.timezone), 'Choose a date and time.');
    const r = await db.get('INSERT INTO services(name,starts_at,ends_at) VALUES(?,?,?) RETURNING id', need(text(req.body.name, 80), 'Enter a name.'), t, t + int(req.body.minutes, 15, 1440, 120) * 6e4);
    go(res, `/services/${r.id}`, 'Service added.');
  });
  // The admin sends these from their own WhatsApp, one person at a time. Nothing is sent from here.
  const ASK = 'Hi {first_name}! Are you at {church} today? Please confirm you’re here: {link}\n\nEnter your phone number and tap Check in. It’s open until {closes}.';
  const canAsk = (s) => !s.cancelled && s.ends_at + LATE >= now();
  app.get('/services/:id/whatsapp', admin, one('services'), async (req, res) => {
    const s = req.row, t = (ms) => when(req, ms, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    if (!canAsk(s)) return go(res, `/services/${s.id}`, 'Check-in for this service is closed.');
    const message = req.s.checkin_ask || ASK, link = `https://${req.get('host')}/checkin`, opens = s.starts_at - EARLY;
    const people = await db.all(`SELECT * FROM people p WHERE status<>'inactive' AND NOT EXISTS(SELECT 1 FROM attendance WHERE service_id=? AND person_id=p.id) ORDER BY lower(name)`, s.id);
    const fill = (p) => fillText(message, p, req.s).replaceAll('{link}', link).replaceAll('{closes}', t(s.ends_at + LATE));
    const list = (rows) => h`<ul class="asks">${rows.map((p) => h`<li><a href="/people/${p.id}">${p.name}</a><a class="btn" target="_blank" rel="noopener noreferrer" data-sent="${s.id}-${p.id}" href="https://wa.me/${p.phone.slice(1)}?text=${encodeURIComponent(fill(p))}">WhatsApp</a></li>`)}</ul>`;
    const reach = people.filter((p) => p.phone), yes = reach.filter((p) => p.consent), no = reach.filter((p) => !p.consent), none = people.filter((p) => !p.phone);
    page(req, res, 'Send by WhatsApp', h`<p><a href="/services/${s.id}">Back to ${s.name}</a></p><h1>Send by WhatsApp</h1>
      <p>These people haven’t checked in to ${s.name} on ${when(req, s.starts_at)}. Tap WhatsApp next to a name: the message is ready, and you press send. Reload this page to take off everyone who has checked in since.</p>
      ${opens > now() && h`<p class="banner">Check-in opens ${when(req, opens)}. Before that, the link says it isn’t open yet.</p>`}
      <section><h2>To ask (${yes.length})</h2>${yes.length ? list(yes) : h`<p class="empty">Nobody left here.</p>`}</section>
      ${no.length > 0 && h`<details><summary>No agreement to church messages on record (${no.length})</summary><p>They never agreed, or asked to stop. Only write if you know they’re fine with it.</p>${list(no)}</details>`}
      ${none.length > 0 && h`<details><summary>No phone number (${none.length})</summary><p>Tap a name to add a number.</p><ul class="asks">${none.map((p) => h`<li><a href="/people/${p.id}">${p.name}</a></li>`)}</ul></details>`}
      <details><summary>Change the message</summary><form method="post" class="narrow">${field('Message', h`<textarea name="message" rows="6" maxlength="800" required>${raw('\n')}${message}</textarea>`, 'Filled in for you: {first_name}, {name}, {church}, {link} and {closes}, the time check-in closes.')}<button>Save message</button></form></details>`);
  });
  app.post('/services/:id/whatsapp', admin, one('services'), async (req, res) => {
    const m = need(text(req.body.message, 800), 'Write a message.'); need(m.includes('{link}'), 'Keep {link} in the message, so people can check in.');
    await db.set('checkin_ask', m); go(res, `/services/${req.row.id}/whatsapp`, 'Message saved.');
  });
  app.get('/services/:id', admin, one('services'), async (req, res) => {
    const s = req.row, who = await db.all('SELECT p.id,p.name,p.phone,a.* FROM attendance a JOIN people p ON p.id=a.person_id WHERE a.service_id=? ORDER BY a.at DESC', s.id);
    const total = who.reduce((n, a) => n + 1 + a.guests, 0);
    const how = { qr: 'QR code', tablet: 'Tablet', message: 'Text message', admin: 'Added by admin' };
    const rest = s.starts_at <= now() && !s.cancelled ? await db.all(`SELECT id,name FROM people p WHERE status<>'inactive' AND NOT EXISTS(SELECT 1 FROM attendance WHERE service_id=? AND person_id=p.id) ORDER BY lower(name)`, s.id) : [];
    const name = (x) => h`<a href="/people/${x.id}">${x.name}</a>${x.first_time ? h` <span class="tag">First time</span>` : ''}`, time = (x) => when(req, x.at, { hour: 'numeric', minute: '2-digit' });
    const remove = (x) => h`<form method="post" action="/services/${s.id}/remove" data-confirm="Take ${x.name} off the list for this service?"><input type="hidden" name="person" value="${x.id}"><button class="link danger">Remove</button></form>`;
    page(req, res, s.name, h`<div class="head"><div><h1>${s.name}</h1><p>${when(req, s.starts_at)} to ${when(req, s.ends_at, { hour: 'numeric', minute: '2-digit' })}${s.cancelled ? ', cancelled' : ''}</p></div>
      <div class="actions">${canAsk(s) && h`<a class="btn" href="/services/${s.id}/whatsapp">Send by WhatsApp</a>`}${s.ends_at > now() && h`<form method="post" action="/services/${s.id}/cancel"><button class="quiet">${s.cancelled ? 'Restore service' : 'Cancel service'}</button></form>`}</div></div>
      <div class="tiles"><div class="tile"><b>${total}</b><span>Checked in, with guests</span></div><div class="tile"><b>${who.filter((a) => a.first_time).length}</b><span>First-timers</span></div><div class="tile"><b>${s.headcount ?? '–'}</b><span>Counted at the door</span></div>
      ${s.headcount != null && h`<div class="tile"><b>${Math.max(0, s.headcount - total)}</b><span>Didn’t check in</span></div>`}</div>
      ${table(['Name', 'Time', 'With them', 'How', ''], who.map((x) => [name(x), x.method === 'admin' ? '–' : time(x), x.guests, how[x.method], remove(x)]), 'Nobody has checked in yet.')}
      ${s.starts_at <= now() && !s.cancelled && h`<section><h2>Fill in attendance</h2><p>For people who were there but didn’t scan. You can do this at any time, also for past services.</p>
        ${rest.length > 0 && h`<form method="post" action="/services/${s.id}/add"><div class="ticks">${rest.map((p) => h`<label class="check"><input type="checkbox" name="person" value="${p.id}"><span>${p.name}</span></label>`)}</div><button>Save attendance</button></form>`}
        <form method="post" action="/services/${s.id}/count" class="row">${field('Or only the total number of people', input('count', s.headcount ?? '', 'type="number" min="0" max="100000" inputmode="numeric" required'))}<button class="quiet">Save number</button></form></section>`}`);
  });
  app.post('/services/:id/cancel', admin, one('services'), async (req, res) => { await db.run('UPDATE services SET cancelled=1-cancelled WHERE id=?', req.row.id); go(res, `/services/${req.row.id}`, 'Updated.'); });
  app.post('/services/:id/remove', admin, one('services'), async (req, res) => { await db.run('DELETE FROM attendance WHERE service_id=? AND person_id=?', req.row.id, int(req.body.person, 1, 1e9)); go(res, `/services/${req.row.id}`, 'Taken off the list.'); });
  const held = (req, res, next) => { need(req.row.starts_at <= now() && !req.row.cancelled, 'This service hasn’t started or was cancelled.'); next(); };
  app.post('/services/:id/add', admin, one('services'), held, async (req, res) => {
    const ids = need([].concat(req.body.person ?? []), 'Tick at least one person.').map((x) => int(x, 0, 1e9)), people = await db.all('SELECT * FROM people WHERE id=ANY(?::int[])', ids);
    need(people.length > 0, 'Tick at least one person.');
    for (const person of people) await core.checkIn({ person, method: 'admin', at: req.row });
    go(res, `/services/${req.row.id}`, people.length === 1 ? `${people[0].name} was added.` : `${people.length} people were added.`);
  });
  app.post('/services/:id/count', admin, one('services'), held, async (req, res) => { await db.run('UPDATE services SET headcount=? WHERE id=?', int(req.body.count, 0, 1e5), req.row.id); go(res, `/services/${req.row.id}`, 'Number saved.'); });
  app.get('/poster', admin, async (req, res) => {
    const svg = await QRCode.toString(`${baseUrl}/checkin`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
    page(req, res, 'QR poster', h`<div class="head noprint"><h1>QR poster</h1><div class="actions"><a class="btn quiet" href="/checkin?kiosk=1">Tablet check-in</a><button data-print>Print</button></div></div>
      <p class="noprint">This code never changes. Print it once and use it at every service and group meeting.</p><div class="poster"><h2>${req.s.church_name}</h2><p>Scan and confirm your phone number</p>${raw(svg)}<p class="url">${baseUrl}/checkin</p></div>`);
  });

  // ---------- Follow-up ----------
  app.get('/followups', staff, async (req, res) => {
    const isAdmin = req.user.role === 'admin', closedTab = req.query.show === 'done';
    const rows = await db.all(`SELECT f.*, p.name, p.phone, u.name who FROM followups f JOIN people p ON p.id=f.person_id LEFT JOIN users u ON u.id=f.assignee_id
      WHERE f.status=? AND (?=1 OR f.assignee_id=?) ORDER BY f.created_at DESC LIMIT 200`, closedTab ? 'done' : 'open', isAdmin ? 1 : 0, req.user.id);
    const users = [['', 'Nobody yet'], ...(await db.all('SELECT id,name FROM users ORDER BY name')).map((u) => [u.id, u.name])];
    page(req, res, 'Follow-up', h`<h1>Follow-up</h1><p>First-timers appear here when they check in. Regulars appear after missing ${req.s.absent_weeks} week${req.s.absent_weeks === '1' ? '' : 's'}.</p>
      <p class="tabs"><a href="/followups"${!closedTab && raw(' aria-current="page"')}>To do</a> <a href="/followups?show=done"${closedTab && raw(' aria-current="page"')}>Done</a></p>
      <div class="list">${rows.map((f) => h`<article class="item"><div><h2>${isAdmin ? h`<a href="/people/${f.person_id}">${f.name}</a>` : f.name}</h2><p>${f.reason}</p>
        <p class="muted">${when(req, f.created_at)}${closedTab && f.note && ` · ${f.note}`}</p>
        ${f.phone && h`<p class="actions"><a class="btn quiet" href="tel:${f.phone}">Call</a><a class="btn quiet" href="https://wa.me/${f.phone.slice(1)}" rel="noopener noreferrer" target="_blank">WhatsApp</a></p>`}</div>
        <form method="post" action="/followups/${f.id}">${isAdmin && field('Given to', select('assignee', users, f.assignee_id))}
        ${field('Note', input('note', f.note, 'maxlength="500" placeholder="How did it go?"'))}<div class="actions"><button name="do" value="save" class="quiet">Save</button><button name="do" value="${closedTab ? 'open' : 'done'}">${closedTab ? 'Reopen' : 'Mark done'}</button></div></form></article>`)}</div>
      ${!rows.length && h`<p class="empty">${closedTab ? 'Nothing finished yet.' : 'Nobody is waiting for follow-up.'}</p>`}`);
  });
  app.post('/followups/:id', staff, one('followups'), async (req, res) => {
    const f = req.row, isAdmin = req.user.role === 'admin';
    if (!isAdmin && f.assignee_id !== req.user.id) return res.status(403).send('This follow-up belongs to someone else.');
    const who = isAdmin ? (await db.get('SELECT id FROM users WHERE id=?', int(req.body.assignee, 0, 1e9)))?.id ?? null : f.assignee_id;
    const status = ['open', 'done'].includes(req.body.do) ? req.body.do : f.status;
    await db.run('UPDATE followups SET assignee_id=?, note=?, status=?, closed_at=? WHERE id=?', who, text(req.body.note, 500), status, status === 'done' ? f.closed_at ?? now() : null, f.id);
    go(res, f.status === 'done' ? '/followups?show=done' : '/followups', 'Saved.');
  });

  // ---------- Messages ----------
  const audiences = async () => [['all', 'Everyone'], ['status:member', 'Members'], ['status:visitor', 'Visitors'], ...(await db.all('SELECT id,name FROM groups ORDER BY name')).map((g) => [`group:${g.id}`, `Group: ${g.name}`]), ['heads', 'Group heads'], ...(await db.all('SELECT id,name FROM church_roles ORDER BY name')).map((r) => [`role:${r.id}`, `Role: ${r.name}`])];
  async function recipients(audience, channel) {
    const [k, v] = audience.split(':');
    const f = { status: 'status=?', group: 'id IN (SELECT person_id FROM group_members WHERE group_id=?)', role: 'id IN (SELECT person_id FROM person_roles WHERE role_id=?)', heads: 'id IN (SELECT head_id FROM groups)', all: `status<>'inactive'` }[k];
    return await db.all(`SELECT * FROM people WHERE consent=1 AND ${channel === 'email' ? 'email' : 'phone'} IS NOT NULL AND ${f}`, ...(v === undefined ? [] : [k === 'status' ? v : +v]));
  }
  app.get('/messages', admin, async (req, res) => {
    const rows = await db.all(`SELECT c.*, count(m.id) n, count(*) FILTER (WHERE m.status='sent') AS sent, count(*) FILTER (WHERE m.status='failed') AS failed, count(*) FILTER (WHERE m.status='queued') AS queued, count(*) FILTER (WHERE m.status='test') AS test
      FROM campaigns c LEFT JOIN messages m ON m.campaign_id=c.id GROUP BY c.id ORDER BY c.id DESC LIMIT 100`);
    const auto = await db.all(`SELECT m.*, p.name FROM messages m JOIN people p ON p.id=m.person_id WHERE campaign_id IS NULL ORDER BY m.id DESC LIMIT 30`);
    page(req, res, 'Messages', h`<div class="head"><h1>Messages</h1><a class="btn" href="/messages/new">New announcement</a></div>
      <section><h2>Announcements</h2>${table(['Message', 'By', 'When', 'People', 'Handed to provider', 'Failed'], rows.map((c) => [h`<a href="/messages/${c.id}">${c.body.slice(0, 70)}${c.body.length > 70 ? '…' : ''}</a>`, chName[c.channel], when(req, c.send_at), c.n, c.test ? 'Test only' : c.sent ?? 0, c.failed ?? 0]), 'No announcements yet.')}</section>
      <section><h2>Automatic messages</h2>${table(['Person', 'Message', 'When', 'Status'], auto.map((m) => [h`<a href="/people/${m.person_id}">${m.name}</a>`, m.body, when(req, m.send_at), MSG_STATUS[m.status]]), 'Welcome and “we miss you” messages appear here.')}</section>`);
  });
  const compose = async (req, b) => h`<form method="post" action="/messages/preview" class="narrow">${field('Send by', select('channel', CHANNELS, b.channel))}${field('Send to', select('audience', await audiences(), b.audience), 'Only people who agreed to messages are included.')}
    ${field('Email subject', input('subject', b.subject ?? '', 'maxlength="150"'), 'Used for email only.')}${field('Message', h`<textarea name="body" rows="6" required maxlength="1500">${b.body ?? ''}</textarea>`, '{first_name}, {name}, {church}, {iban}, {giving_reference} and {community_link} are filled in for each person.')}
    ${field('Send at', input('send_at', b.send_at ?? '', 'type="datetime-local"'), 'Leave empty to send now.')}<button>Preview</button></form>`;
  app.get('/messages/new', admin, async (req, res) => {
    const e = await db.get('SELECT * FROM events WHERE id=?', int(req.query.event, 0, 1e9)), d = await db.get('SELECT * FROM devotionals WHERE id=?', int(req.query.devotional, 0, 1e9));
    page(req, res, 'New announcement', h`<h1>New announcement</h1>${await compose(req, e ? { subject: e.title, body: `Hi {first_name}, you're invited to ${e.title} on ${when(req, e.starts_at)}${e.place && ` at ${e.place}`}. Details and RSVP: ${baseUrl}/e/${e.slug}` } : d ? { subject: d.title, body: `Hi {first_name}, today's devotional is ready: ${d.title}${d.scripture && ` (${d.scripture})`}. Read it here: ${baseUrl}/community/devotionals/${d.id}` } : { audience: text(req.query.audience, 30) })}`);
  });
  const readCampaign = async (req) => {
    const b = req.body, channel = need(chName[b.channel] && b.channel, 'Choose how to send it.'), audience = need((await audiences()).find(([a]) => a === b.audience), 'Choose who to send it to.');
    const send_at = text(b.send_at) ? need(parseLocal(b.send_at, req.s.timezone), 'That send time isn’t valid.') : now();
    const subject = text(b.subject, 150);
    if (channel === 'email') need(subject, 'Add an email subject.');
    return { channel, audience: audience[0], label: audience[1], subject, body: need(text(b.body, 1500), 'Write a message.'), send_at };
  };
  app.post('/messages/preview', admin, async (req, res) => {
    const c = await readCampaign(req), to = await recipients(c.audience, c.channel), first = to[0];
    const sample = (first ? fillText(c.body, first, req.s) : c.body).replaceAll('{community_link}', `${baseUrl}/join/${'x'.repeat(token().length)}`);
    // SMS is billed per part: 160 plain characters, or 70 once any special character is used.
    const plain = /^[\x20-\x7E\n\r£¥èéùìòÇØøÅåÆæßÉÄÖÑÜ§¿äöñüà€]*$/.test(sample) && !sample.includes('`');
    const segs = plain ? (sample.length <= 160 ? 1 : Math.ceil(sample.length / 153)) : (sample.length <= 70 ? 1 : Math.ceil(sample.length / 67));
    const hidden = Object.entries({ channel: c.channel, audience: c.audience, subject: c.subject, body: c.body, send_at: text(req.body.send_at) }).map(([k, v]) => h`<input type="hidden" name="${k}" value="${v}">`);
    page(req, res, 'Check and send', h`<h1>Check and send</h1><p>${chName[c.channel]} to <b>${to.length} ${to.length === 1 ? 'person' : 'people'}</b> (${c.label}), ${text(req.body.send_at) ? when(req, c.send_at) : 'now'}.</p>
      <blockquote class="bubble">${sample}</blockquote>
      ${c.channel === 'sms' && h`<p class="muted">About ${segs} SMS part${segs > 1 ? 's' : ''} each, roughly ${segs * to.length} in total.${!plain && ' Curly quotes, emoji and some letters make SMS cost more.'}</p>`}
      <form method="post" action="/messages">${hidden}<input type="hidden" name="nonce" value="${token(12)}"><div class="actions"><button${!to.length && raw(' disabled')}>${text(req.body.send_at) ? 'Schedule' : 'Send'} to ${to.length} ${to.length === 1 ? 'person' : 'people'}</button></div></form>
      <details><summary>Change it</summary>${await compose(req, { ...c, send_at: text(req.body.send_at) })}</details>`);
  });
  app.post('/messages', admin, async (req, res) => {
    const c = await readCampaign(req), nonce = need(text(req.body.nonce), 'Preview the message first.');
    const id = await db.tx(async () => {
      // The nonce makes a double tap on Send harmless.
      const made = await db.get('INSERT INTO campaigns(nonce,channel,audience,subject,body,send_at,created_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id', nonce, c.channel, c.label, c.subject, c.body, c.send_at, now());
      if (made) await core.queue(await recipients(c.audience, c.channel), { kind: 'announcement', channel: c.channel, subject: c.subject, body: c.body, sendAt: c.send_at, campaignId: made.id });
      return made?.id ?? (await db.get('SELECT id FROM campaigns WHERE nonce=?', nonce)).id;
    });
    go(res, `/messages/${id}`, c.send_at > now() ? 'Scheduled.' : 'Sending has started. Refresh to see progress.');
  });
  app.get('/messages/:id', admin, one('campaigns'), async (req, res) => {
    const c = req.row, counts = Object.fromEntries((await db.all('SELECT status, count(*) n FROM messages WHERE campaign_id=? GROUP BY status', c.id)).map((r) => [r.status, r.n]));
    const failed = await db.all(`SELECT m.*, p.name FROM messages m JOIN people p ON p.id=m.person_id WHERE campaign_id=? AND m.status='failed' LIMIT 200`, c.id);
    page(req, res, 'Announcement', h`<h1>Announcement</h1><p>${chName[c.channel]} to ${c.audience}, ${when(req, c.send_at)}</p><blockquote class="bubble">${c.body}</blockquote>
      <div class="tiles">${Object.entries(counts).map(([k, n]) => h`<div class="tile"><b>${n}</b><span>${MSG_STATUS[k]}</span></div>`)}</div>
      <div class="actions">${counts.queued && h`<form method="post" action="/messages/${c.id}/cancel"><button class="quiet">Cancel the ${counts.queued} waiting</button></form>`}${counts.failed && h`<form method="post" action="/messages/${c.id}/retry"><button>Retry ${counts.failed} failed</button></form>`}</div>
      ${failed.length > 0 && h`<h2>Failed</h2>${table(['Person', 'Reason'], failed.map((m) => [m.name, m.error]))}`}`);
  });
  app.post('/messages/:id/cancel', admin, one('campaigns'), async (req, res) => { await db.run(`UPDATE messages SET status='cancelled' WHERE campaign_id=? AND status='queued'`, req.row.id); go(res, `/messages/${req.row.id}`, 'Cancelled.'); });
  app.post('/messages/:id/retry', admin, one('campaigns'), async (req, res) => { await db.run(`UPDATE messages SET status='queued', error='', send_at=? WHERE campaign_id=? AND status='failed'`, now(), req.row.id); go(res, `/messages/${req.row.id}`, 'Trying again.'); });

  // ---------- Events ----------
  const readEvent = (req) => [need(text(req.body.title, 120), 'Enter a title.'), text(req.body.details, 3000), text(req.body.place, 150), need(parseLocal(req.body.starts, req.s.timezone), 'Choose a date and time.')];
  const eventForm = (req, e) => h`<form method="post" class="narrow">${field('Title', input('title', e.title, 'required maxlength="120"'))}${field('Starts', input('starts', e.starts_at ? wallInput(req, e.starts_at) : '', 'type="datetime-local" required'))}${field('Place', input('place', e.place))}${field('Details', h`<textarea name="details" rows="5">${e.details}</textarea>`)}
    ${check('checkin', e.minutes, 'Open check-in at this event')}${field('How long check-in stays open, in minutes', input('minutes', e.minutes ?? 180, 'type="number" min="15" max="1440"'), 'Counted from the start. People use the same general QR code.')}${check('listed', e.listed ?? 1, 'Show in the church app')}<button>Save event</button></form>`;
  /** Adds, moves or removes the check-in that belongs to an event. */
  const eventCheckin = async (req, id, [title, , , starts]) => {
    if (req.body.checkin === '1') return db.run(`INSERT INTO services(event_id,name,starts_at,ends_at) VALUES(?,?,?,?) ON CONFLICT(event_id) DO UPDATE
      SET name=excluded.name, starts_at=excluded.starts_at, ends_at=excluded.ends_at, cancelled=0, processed=CASE WHEN excluded.ends_at>? THEN 0 ELSE services.processed END`, id, title, starts, starts + int(req.body.minutes, 15, 1440, 180) * 6e4, now());
    // Attendance already recorded is kept.
    if (!await db.run('DELETE FROM services WHERE event_id=? AND NOT EXISTS(SELECT 1 FROM attendance WHERE service_id=services.id)', id)) await db.run('UPDATE services SET cancelled=1 WHERE event_id=?', id);
  };
  app.get('/events', admin, async (req, res) => {
    const rows = await db.all('SELECT e.*, (SELECT coalesce(sum(1+guests),0) FROM rsvps WHERE event_id=e.id) n FROM events e ORDER BY starts_at DESC');
    page(req, res, 'Events', h`<div class="head"><h1>Events</h1><a class="btn" href="/events/new">Add event</a></div>${table(['Event', 'When', 'Place', 'Coming'], rows.map((e) => [h`<a href="/events/${e.id}">${e.title}</a>`, when(req, e.starts_at), e.place || '–', e.n]), 'No events yet. Add one to get a page you can share.')}`);
  });
  app.get('/events/new', admin, async (req, res) => page(req, res, 'Add event', h`<h1>Add event</h1>${eventForm(req, { title: '', place: '', details: '' })}`));
  app.post('/events/new', admin, async (req, res) => {
    const e = readEvent(req), slug = `${e[0].toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'event'}-${token(3).toLowerCase()}`;
    const id = await db.tx(async () => { const made = await db.get('INSERT INTO events(title,details,place,starts_at,slug,listed) VALUES(?,?,?,?,?,?) RETURNING id', ...e, slug, req.body.listed === '1' ? 1 : 0); await eventCheckin(req, made.id, e); return made.id; });
    go(res, `/events/${id}`, 'Event saved. Share it below.');
  });
  app.get('/events/:id', admin, one('events'), async (req, res) => {
    const svc = await db.get('SELECT * FROM services WHERE event_id=? AND cancelled=0', req.row.id), e = { ...req.row, minutes: svc && Math.round((svc.ends_at - svc.starts_at) / 6e4) };
    const url = `${baseUrl}/e/${e.slug}`, rs = await db.all('SELECT * FROM rsvps WHERE event_id=? ORDER BY at DESC', e.id);
    const blurb = `${e.title}, ${when(req, e.starts_at)}${e.place && `, ${e.place}`}\n${url}`, ext = raw('target="_blank" rel="noopener noreferrer"');
    page(req, res, e.title, h`<div class="head"><h1>${e.title}</h1><div class="actions">${svc && h`<a class="btn quiet" href="/services/${svc.id}">Attendance</a>`}<a class="btn quiet" href="/e/${e.slug}">Open public page</a></div></div>
      <section><h2>Share</h2><p class="actions"><a class="btn" href="/messages/new?event=${e.id}">Announce to church</a><a class="btn quiet" ${ext} href="https://wa.me/?text=${encodeURIComponent(blurb)}">WhatsApp</a><a class="btn quiet" ${ext} href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}">Facebook</a><button class="quiet" data-copy="${url}">Copy link</button></p></section>
      <div class="cols"><section><h2>Details</h2>${eventForm(req, e)}<form method="post" action="/events/${e.id}/delete" data-confirm="Delete this event and its replies?"><button class="link danger">Delete event</button></form></section>
      <section><h2>${rs.reduce((n, r) => n + 1 + r.guests, 0)} coming</h2>${table(['Name', 'Phone', 'Guests'], rs.map((r) => [r.name, r.phone, r.guests]), 'No replies yet.')}</section></div>`);
  });
  app.post('/events/:id', admin, one('events'), async (req, res) => { const e = readEvent(req); await db.tx(async () => { await db.run('UPDATE events SET title=?,details=?,place=?,starts_at=?,listed=? WHERE id=?', ...e, req.body.listed === '1' ? 1 : 0, req.row.id); await eventCheckin(req, req.row.id, e); }); go(res, `/events/${req.row.id}`, 'Saved.'); });
  app.post('/events/:id/delete', admin, one('events'), async (req, res) => { await db.tx(async () => { await eventCheckin({ body: {} }, req.row.id, []); await db.run('DELETE FROM events WHERE id=?', req.row.id); }); go(res, '/events', 'Event deleted.'); });
  const bySlug = async (req, res, next) => { req.row = await db.get('SELECT * FROM events WHERE slug=?', req.params.slug); req.row ? next() : res.status(404).send('This event is no longer available.'); };
  app.get('/e/:slug', bySlug, async (req, res) => {
    const e = req.row, line = `${when(req, e.starts_at, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' })}${e.place && `, ${e.place}`}`;
    pub(req, res, e.title, h`<h1>${e.title}</h1><p><b>${line}</b></p><p class="pre">${e.details}</p>
      ${e.starts_at > now() - DAY / 2 ? h`<h2>Are you coming?</h2><form method="post">${field('Name', input('name', '', 'required maxlength="80" autocomplete="name"'))}${phoneFields(req.s.country, 'Phone', '', 'required autocomplete="tel"')}${field('Extra guests', input('guests', '0', 'type="number" min="0" max="20"'))}<button>I’m coming</button></form>` : h`<p class="empty">This event has passed.</p>`}`,
      h`<meta property="og:title" content="${e.title}"><meta property="og:description" content="${line}"><meta property="og:url" content="${baseUrl}/e/${e.slug}"><meta property="og:type" content="website">`);
  });
  app.post('/e/:slug', limit(200, 10), bySlug, async (req, res) => {
    const phone = need(phoneOf(req), 'That phone number isn’t valid.');
    await db.run('INSERT INTO rsvps VALUES(?,?,?,?,?) ON CONFLICT(event_id,phone) DO UPDATE SET name=excluded.name, guests=excluded.guests, at=excluded.at', req.row.id, phone, need(text(req.body.name, 80), 'Enter your name.'), int(req.body.guests, 0, 20), now());
    pub(req, res, 'See you there', h`<div class="tick-big" aria-hidden="true">✓</div><h1>See you there!</h1><p>${req.row.title}, ${when(req, req.row.starts_at)}</p>`);
  });

  givingPages(app, { db, only, page, go, need, text, int, now });

  // ---------- Settings ----------
  app.get('/settings', admin, async (req, res) => {
    const s = req.s, users = await db.all('SELECT * FROM users ORDER BY name');
    const del = (what, id, msg) => h`<form method="post" action="/settings/${what}/${id}/delete" data-confirm="${msg}"><button class="link danger">Remove</button></form>`;
    page(req, res, 'Settings', h`<h1>Settings</h1>
      <section><h2>Weekly services</h2>${table(['Service', 'When', 'Minutes', ''], (await db.all('SELECT * FROM schedules ORDER BY weekday,time')).map((x) => [x.name, `${DAYS[x.weekday]} ${x.time}`, x.minutes, del('schedules', x.id, 'Remove this weekly service? Past attendance is kept.')]), 'Add the services you hold every week. Check-in then opens by itself.')}
        <form method="post" action="/settings/schedules" class="row">${field('Name', input('name', '', 'required placeholder="Sunday service"'))}${field('Day', select('weekday', DAYS.map((d, i) => [i, d])))}${field('Starts', input('time', '09:00', 'type="time" required'))}${field('Minutes', input('minutes', '150', 'type="number" min="15" max="1440" required'))}<button>Add</button></form></section>
      <section><h2>Roles and responsibilities</h2><p>Describe the roles in your church and choose who has them.</p><a class="btn quiet" href="/settings/roles">Open roles</a></section>
      <section><h2>Team</h2><p>Leaders only see the follow-ups given to them and the groups they manage. Treasurers only see giving. Admins see everything.</p>${table(['Name', 'Email', 'Role', ''], users.map((u) => [u.name, u.email, Object.fromEntries(ROLES)[u.role], u.id !== req.user.id ? del('users', u.id, `Remove ${u.name}’s account?`) : 'You']))}
        <form method="post" action="/settings/users" class="row">${field('Name', input('name', '', 'required'))}${field('Email', input('email', '', 'type="email" required autocomplete="off"'))}${field('Password', input('password', '', 'type="password" minlength="10" required autocomplete="new-password"'))}${field('Role', select('role', ROLES))}<button>Add</button></form></section>
      <section><h2>Church and automatic messages</h2><form method="post" class="narrow">${field('Church name', input('church_name', s.church_name, 'required maxlength="80"'))}${countryField('Country', s.country, 'Selected first when people type a phone number. They can choose another.')}
        ${field('Time zone', select('timezone', Intl.supportedValuesOf('timeZone').concat(['UTC', s.timezone]).filter((x, i, a) => a.indexOf(x) === i).sort().map((x) => [x, x]), s.timezone))}
        ${field('Church bank account (IBAN)', input('iban', s.iban && showIban(s.iban), 'autocomplete="off"'), 'Shown to givers, and used in their payment QR codes.')}${field('Name on that account', input('iban_name', s.iban_name, 'maxlength="70"'))}
        ${field('Currency', select('currency', Intl.supportedValuesOf('currency').map((c) => [c, c]), s.currency))}
        ${field('Send automatic messages by', select('auto_channel', CHANNELS.slice(0, 2), s.auto_channel))}${check('welcome_on', s.welcome_on === '1', 'Welcome first-timers')}${field('Welcome message', h`<textarea name="welcome_text" rows="3">${s.welcome_text}</textarea>`)}
        ${field('Follow up after how many missed weeks', input('absent_weeks', s.absent_weeks, 'type="number" min="1" max="26" required'))}${check('absent_on', s.absent_on === '1', 'Also message people who are missing, at 9:00 the next morning')}${field('“We miss you” message', h`<textarea name="absent_text" rows="3">${s.absent_text}</textarea>`)}${check('birthday_on', s.birthday_on === '1', 'Send birthday wishes at 9:00 on the day')}${field('Birthday message', h`<textarea name="birthday_text" rows="3">${s.birthday_text}</textarea>`)}<button>Save settings</button></form></section>
      <section><h2>Connections</h2><p>Keep these addresses private: anyone who has them can record attendance.</p>${field('Incoming texts (check in by sending HERE)', input('x', `${baseUrl}/webhooks/inbound/${s.webhook_secret}`, 'readonly'))}${field('Door counter', input('x', `${baseUrl}/webhooks/headcount/${s.webhook_secret}`, 'readonly'), 'The counter should POST {"count": 214}, the total so far.')}</section>`);
  });
  app.post('/settings', admin, async (req, res) => {
    const b = req.body;
    const v = { iban: text(b.iban, 50) ? need(normalIban(b.iban), 'That IBAN isn’t valid. Check it for typing mistakes.') : '', iban_name: text(b.iban_name, 70), currency: Intl.supportedValuesOf('currency').includes(b.currency) ? b.currency : req.s.currency,
      church_name: need(text(b.church_name, 80), 'Enter the church name.'), country: need(isCountry(b.country) && b.country, 'Choose a country.'), absent_weeks: int(b.absent_weeks, 1, 26, 3),
      auto_channel: b.auto_channel === 'whatsapp' ? 'whatsapp' : 'sms', welcome_on: b.welcome_on === '1' ? 1 : 0, absent_on: b.absent_on === '1' ? 1 : 0, welcome_text: need(text(b.welcome_text, 600), 'Write a welcome message.'), absent_text: need(text(b.absent_text, 600), 'Write a “we miss you” message.'), birthday_on: b.birthday_on === '1' ? 1 : 0, birthday_text: need(text(b.birthday_text, 600), 'Write a birthday message.') };
    try { new Intl.DateTimeFormat('en', { timeZone: need(text(b.timezone), 'Choose a time zone.') }); } catch { throw new Bad('That time zone isn’t valid.'); }
    // Choosing a new country moves the time zone with it, unless the admin picked one too.
    const timezone = v.country !== req.s.country && b.timezone === req.s.timezone ? zoneFor(v.country, b.timezone) : b.timezone;
    await db.tx(async () => {
      for (const [k, x] of Object.entries({ ...v, timezone })) await db.set(k, x);
      // Future services were placed using the old zone, so plan them again.
      if (timezone !== req.s.timezone) await replan();
    });
    await core.planServices(); go(res, '/settings', timezone !== b.timezone ? `Saved. The time zone is now ${timezone}, to match ${countryName(v.country)}. Change it if that’s wrong.` : 'Saved.');
  });
  const replan = (id = null) => db.run('DELETE FROM services WHERE schedule_id IS NOT NULL AND (?::int IS NULL OR schedule_id=?) AND starts_at>? AND NOT EXISTS(SELECT 1 FROM attendance WHERE service_id=services.id)', id, id, now());
  app.post('/settings/schedules', admin, async (req, res) => {
    const b = req.body;
    await db.run('INSERT INTO schedules(name,weekday,time,minutes) VALUES(?,?,?,?)', need(text(b.name, 80), 'Enter a name.'), int(b.weekday, 0, 6), need(/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time) && b.time, 'Choose a time.'), int(b.minutes, 15, 1440, 120));
    await core.planServices(); go(res, '/settings', 'Weekly service added.');
  });
  app.post('/settings/users', admin, async (req, res) => { await saveUser(req.body, ROLES.some(([x]) => x === req.body.role) ? req.body.role : 'leader'); go(res, '/settings', 'Account added.'); });
  app.post('/settings/schedules/:id/delete', admin, one('schedules'), async (req, res) => { await db.tx(async () => { await replan(req.row.id); await db.run('DELETE FROM schedules WHERE id=?', req.row.id); }); go(res, '/settings', 'Removed.'); });
  app.post('/settings/users/:id/delete', admin, one('users'), async (req, res) => { need(req.row.id !== req.user.id, 'You can’t remove your own account.'); await db.run('DELETE FROM users WHERE id=?', req.row.id); go(res, '/settings', 'Removed.'); });

  app.use(async (req, res) => res.status(404).send('Page not found.'));
  app.use((err, req, res, next) => {
    if (!(err instanceof Bad) && !(err.status < 500)) console.error(err);
    const msg = err instanceof Bad ? err.message : err.status === 413 ? 'That file is too large.' : 'Something went wrong. Please try again.';
    res.status(err instanceof Bad ? 400 : err.status ?? 500);
    pub({ s: req.s ?? { church_name: APP } }, res, 'Please check', h`<h1>Please check</h1><p role="alert">${msg}</p><p><button data-back>Go back</button></p>`);
  });
  return app;
}
