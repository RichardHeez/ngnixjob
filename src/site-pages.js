import QRCode from 'qrcode';
import { h, raw } from './lib.js';
import { field, input, check, table, sitePage } from './views.js';
import { parseDay, paymentQr, showIban } from './giving.js';
import { embedOf, video } from './devotional-pages.js';

const DAY = 864e5, EARLY = 15 * 6e4, GIFTS = ['Tithe', 'Offering', 'Pledge'];
const VALUES = [['Faith', 'Trusting God in every season, not just the easy ones.'], ['Fellowship', 'Real community — showing up for each other, week to week.'],
  ['Family', 'A church built to feel like home, not just a service you attend.'], ['Friendship', 'Relationships that outlast a season and go the distance.'],
  ['Flock', 'Shepherding one another, and being shepherded in return.'], ['Fight', 'Contending together in prayer for what matters most.'],
  ['Feed', 'Feeding people — spiritually, and practically, in our city.'], ['Fear', 'A right, healthy reverence for God that shapes how we live.']];
const day = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(Date.parse(d));
/** Text on the accent colour is dark, so the colour itself must be light enough. */
const light = (c) => (0.299 * parseInt(c.slice(1, 3), 16) + 0.587 * parseInt(c.slice(3, 5), 16) + 0.114 * parseInt(c.slice(5, 7), 16)) / 255 >= 0.45;

/** The church app everyone sees without signing in, and the page where admins change it. */
export function sitePages(app, { db, page, go, need, text, when, now, admin, anyUser }) {
  const show = (req, res, title, body) => res.send(String(sitePage({ title, path: req.path, accent: req.s.accent, church: req.s.church_name, team: req.user }, body)));
  const weekly = (s) => s.site_weekly.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((l) => l[0]).map(([name, days = '', time = '', about = '']) => ({ name, days, time, about }));
  const clock = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const sunday = async () => { const s = await db.get('SELECT * FROM schedules WHERE weekday=0 ORDER BY time LIMIT 1'); if (!s) return null; const [a, b] = s.time.split(':').map(Number); return `${s.time} – ${clock(a * 60 + b + s.minutes)}`; };
  /** The Sunday service that is on now or comes next. Cancelled ones don't count. */
  const live = async () => {
    const s = await db.get('SELECT v.name,v.starts_at FROM services v JOIN schedules c ON c.id=v.schedule_id WHERE c.weekday=0 AND v.cancelled=0 AND v.ends_at>? ORDER BY v.starts_at LIMIT 1', now());
    return s && { ...s, on: s.starts_at - EARLY <= now() };
  };
  const inText = (ms) => { const m = Math.max(1, Math.round(ms / 6e4)), d = Math.floor(m / 1440), hr = Math.floor(m / 60) % 24; return d ? `Starts in ${d}d ${hr}h` : hr ? `Starts in ${hr}h ${m % 60}m` : `Starts in ${m} min`; };
  const at = (req, ms) => when(req, ms, { weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const maps = (s) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.site_address)}`;
  const info = (rows) => h`<dl class="info">${rows.filter((r) => r[1]).map(([a, b]) => h`<div><dt>${a}</dt><dd>${b}</dd></div>`)}</dl>`;
  const directions = (s) => h`<a class="btn wide" href="${maps(s)}" target="_blank" rel="noopener noreferrer">Get directions</a>`;
  const meets = (s) => weekly(s).map((w) => [w.name, [w.days, w.time].filter(Boolean).join(', ')]);

  const home = async (req, res) => {
    const s = req.s, l = await live();
    show(req, res, 'Home', h`<div class="hero"><p class="eyebrow">F8 Church, Antwerp, Belgium</p><h1>Find your <em>faith</em>,<br>find your people.</h1>
        <p class="lead">F8 Church is a community chasing Jesus together — real people, honest questions, and a place to belong exactly as you are.</p>
        <a class="btn wide" href="/visit">Plan your visit</a><a class="btn quiet wide" href="/watch">Watch live and messages</a></div>
      ${l && h`<a class="${l.on ? 'strip on-air' : 'strip'}" href="/watch"><i class="dot"></i><span><small>${l.on ? 'Live now' : `Next live: ${at(req, l.starts_at)}`}</small><b>${l.on ? `${l.name}: tap to watch` : `Watch ${l.name} live`}</b></span></a>`}
      <a class="strip" href="/community/devotionals"><span><small>Every day</small><b>Devotional</b><small class="plain">Read together, keep your journal, and join the community, groups and prayer.</small></span></a>
      <section>${info([['Sundays', await sunday()], ['Location', s.site_area], ...meets(s)])}</section>
      <h2 class="eyebrow">Flyer of the month</h2><a href="/flyer?v=${s.flyer_at}" target="_blank"><img class="flyer" src="/flyer?v=${s.flyer_at}" alt="F8 Nation flyer of the month"></a>
      <a class="strip" href="${req.user ? '/' : '/login'}"><span><small>For the church team</small><b>F8Manage</b><small class="plain">People, check-in, messages, giving and reports.</small></span></a>`);
  };
  app.get('/home', home);
  app.get('/', async (req, res, next) => (req.user ? next() : await anyUser() ? home(req, res) : res.redirect(303, '/setup')));
  app.get('/mission', (req, res) => show(req, res, 'Mission', h`<p class="eyebrow">F8 Church</p><h1>The 8 F’s</h1><p class="lead">Eight words that shape everything we do at F8 — in worship, in community, and in the everyday.</p>
    <ul class="values">${VALUES.map(([a, b]) => h`<li><i aria-hidden="true">F</i><div><h2>${a}</h2><p>${b}</p></div></li>`)}</ul>`));
  app.get('/watch', async (req, res) => {
    const s = req.s, l = await live(), yt = `https://www.youtube.com/@${s.site_youtube}`, soon = l && !l.on && l.starts_at - now() < 36e5;
    if (soon) res.set('Refresh', '60');
    const sermons = await db.all('SELECT * FROM sermons ORDER BY day DESC, id');
    show(req, res, 'Watch', h`<p class="eyebrow">Watch</p><h1>Live service</h1>
      ${l?.on ? h`<p class="badge on-air"><i class="dot"></i>Live now: ${l.name}</p>${s.site_youtube_id && h`<div class="video"><iframe src="https://www.youtube-nocookie.com/embed/live_stream?channel=${s.site_youtube_id}&autoplay=1&mute=1&playsinline=1" title="Live service" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`}<a class="btn wide" href="${yt}/live" target="_blank" rel="noopener noreferrer">Watch live on YouTube</a>`
        : h`${l && h`<section class="next"><p>Next live service</p><b>${at(req, l.starts_at)}</b><p class="count">${inText(l.starts_at - now())}</p></section>`}<a class="btn quiet wide" href="${yt}/streams" target="_blank" rel="noopener noreferrer">Visit our YouTube channel</a>`}
      <h2 class="big">Sermons</h2><p class="lead">Press play to listen right here.</p>
      ${sermons.length ? sermons.map((x) => h`<section class="sermon"><h3>${x.title}</h3><p class="muted">${[x.speaker, day(x.day)].filter(Boolean).join(', ')}</p>${video(x.link, 'Play')}</section>`) : h`<p class="empty">New messages are on their way.</p>`}`);
  });
  app.get('/visit', async (req, res) => show(req, res, 'Visit', h`<p class="eyebrow">First time here</p><h1>Plan your visit</h1><p class="lead">Everything you need to know before Sunday.</p>
    <section>${info([['Sunday service', await sunday()], ['Address', req.s.site_address], ...meets(req.s)])}</section>${directions(req.s)}
    <section class="tips"><p><b>Come as you are.</b> Jeans, t-shirts, Sunday best — wear whatever’s comfortable.</p><p><b>We’ll find you a seat.</b> Our team is at the door to help you settle in.</p>
      <p><b>Kids are taken care of.</b> Age-appropriate care available during the service.</p><p><b>Stick around after.</b> Grab a coffee, meet a few people — no pressure.</p></section>`));

  // ---------- Giving ----------
  const gift = (q) => { const n = Number(text(q.amount, 12).replace(',', '.')); return { type: GIFTS.includes(q.type) ? q.type : GIFTS[0], amount: n >= 0.01 && n < 1e6 ? n.toFixed(2) : '' }; };
  app.get('/give/qr', async (req, res) => {
    const g = gift(req.query); if (!req.s.iban) return res.status(404).end();
    res.type('image/svg+xml').send(await QRCode.toString(paymentQr(req.s.iban_name || req.s.church_name, req.s.iban, g.type, g.amount), { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }));
  });
  app.get('/give', (req, res) => {
    const s = req.s, g = gift(req.query);
    show(req, res, 'Give', h`<p class="eyebrow">Generosity</p><h1>Give</h1><p class="lead">Give toward what God’s doing at F8. Set an amount, then scan the code with your banking app.</p>
      ${s.iban ? h`<form class="give" data-give>${field('What are you giving?', h`<select name="type">${GIFTS.map((t) => h`<option${t === g.type && raw(' selected')}>${t}</option>`)}</select>`)}${field('Amount in euros', input('amount', g.amount, 'type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="25.00"'))}<noscript><button>Update the code</button></noscript></form>
      <div class="pay"><img src="/give/qr?${new URLSearchParams(g)}" alt="Payment code for your banking app" width="200" height="200"><p><b>${showIban(s.iban)}</b><br>To: ${s.iban_name || s.church_name}<br>Amount: <span data-amount>${g.amount ? `€${g.amount}` : 'Not set'}</span><br>Message: <span data-type>${g.type}</span></p></div>
      <p class="muted">Giving on this phone? Copy the account number and paste it in your banking app.</p><button class="quiet wide" type="button" data-copy="${s.iban}">Copy account number</button>` : h`<p class="empty">Online giving isn’t set up yet.</p>`}`);
  });

  app.get('/whats-on', async (req, res) => {
    const rows = await db.all('SELECT * FROM events WHERE listed=1 AND starts_at>? ORDER BY starts_at LIMIT 30', now() - DAY / 2), s = req.s;
    show(req, res, 'Events', h`<p class="eyebrow">What’s next</p><h1>Events</h1><p class="lead">What’s coming up at F8 — come and bring someone with you.</p>
      ${rows.map((e) => h`<section class="event"><p class="date">${when(req, e.starts_at, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</p><h2>${e.title}</h2>${e.place && h`<p class="muted">${e.place}</p>`}${e.details && h`<p class="pre">${e.details.length > 240 ? `${e.details.slice(0, 240)}…` : e.details}</p>`}<a class="btn" href="/e/${e.slug}">I’m coming</a></section>`)}
      <h2 class="big">Every week</h2>${weekly(s).map((w) => h`<div class="week-item"><p class="date">${[w.days, w.time].filter(Boolean).join(', ')}</p><h3>${w.name}</h3>${w.about && h`<p class="muted">${w.about}</p>`}</div>`)}`);
  });
  /** What the church website (website/) shows from here. Everything in it is already public. */
  app.get('/site.json', async (req, res) => {
    const rows = await db.all('SELECT title,place,details,starts_at,slug FROM events WHERE listed=1 AND starts_at>? ORDER BY starts_at LIMIT 7', now()), base = `https://${req.get('host')}`;
    res.set({ 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'public, max-age=60' }).json({
      flyer: `${base}/flyer?v=${req.s.flyer_at}`, weekly: weekly(req.s),
      events: rows.map((e) => ({ title: e.title, place: e.place, details: (e.details || '').slice(0, 200), at: e.starts_at, url: `${base}/e/${e.slug}` })),
    });
  });
  app.get('/flyer', async (req, res) => {
    const f = await db.get('SELECT image FROM flyer');
    if (!f) return res.redirect(302, '/f8/flyer.jpg'); // the one the app starts with
    res.set('Cache-Control', req.query.v ? 'public, max-age=86400' : 'no-store').type('image/jpeg').send(Buffer.from(f.image));
  });

  // ---------- What admins can change ----------
  app.get('/site', admin, async (req, res) => {
    const s = req.s, sermons = await db.all('SELECT * FROM sermons ORDER BY day DESC, id');
    page(req, res, 'Church app', h`<div class="head"><h1>Church app</h1><a class="btn quiet" href="/home">Open the app</a></div><p>Everyone sees these pages without signing in. Events come from <a href="/events">Events</a>, service times and the bank account from <a href="/settings">Settings</a>.</p>
      <div class="cols"><section><h2>Flyer of the month and colour</h2><img class="flyer" src="/flyer?v=${s.flyer_at}" alt="Current flyer">
        <form method="post" action="/site/flyer" class="narrow">${field('New flyer', h`<input type="file" accept="image/*" data-flyer>`, 'A new flyer also suggests a matching colour.')}<input type="hidden" name="flyer"><p class="muted" data-flyer-note role="status"></p>${field('Colour of buttons and links', input('accent', s.accent, 'type="color"'))}<button>Save</button></form></section>
      <section><h2>Visit, weekly meetings and YouTube</h2><form method="post" action="/site" class="narrow">${field('Address', input('site_address', s.site_address, 'required maxlength="150"'))}${field('Area, for the home page', input('site_area', s.site_area, 'maxlength="80"'))}
        ${field('Weekly meetings', h`<textarea name="site_weekly" rows="6" maxlength="2000">${raw('\n')}${s.site_weekly}</textarea>`, 'One per line: name | day | time | short description')}
        ${field('YouTube name', input('site_youtube', s.site_youtube, 'required maxlength="60"'), 'The part after youtube.com/@')}${field('YouTube channel ID (optional)', input('site_youtube_id', s.site_youtube_id, 'maxlength="30" placeholder="UC…"'), 'Plays the live service inside the app. Find it in YouTube Studio: Settings, Channel, Advanced settings.')}<button>Save</button></form></section></div>
      <section><h2>Sermons</h2>${table(['Title', 'Speaker', 'Date', ''], sermons.map((x) => [h`<a href="${x.link}" target="_blank" rel="noopener noreferrer">${x.title}</a>`, x.speaker || '–', day(x.day), h`<form method="post" action="/site/sermons/${x.id}/delete" data-confirm="Remove ${x.title} from the app?"><button class="link danger">Remove</button></form>`]), 'No sermons yet.')}
        <form method="post" action="/site/sermons" class="row">${field('Title', input('title', '', 'required maxlength="120"'))}${field('Speaker', input('speaker', '', 'maxlength="80"'))}${field('Date', input('day', '', 'type="date" required'))}${field('Spotify, YouTube or Vimeo link', input('link', '', 'type="url" required'))}<button>Add sermon</button></form></section>`);
  });
  app.post('/site', admin, async (req, res) => {
    const b = req.body, id = text(b.site_youtube_id, 40), yt = text(b.site_youtube, 60).replace(/^@/, '');
    need(!id || /^UC[\w-]{22}$/.test(id), 'That channel ID isn’t valid. It starts with UC and has 24 characters.'); need(/^[\w.-]{1,60}$/.test(yt), 'Enter only the part after youtube.com/@');
    const v = { site_address: need(text(b.site_address, 150), 'Enter the address.'), site_area: text(b.site_area, 80), site_weekly: text(b.site_weekly, 2000).replaceAll('\r', ''), site_youtube: yt, site_youtube_id: id };
    await db.tx(async () => { for (const [k, x] of Object.entries(v)) await db.set(k, x); });
    go(res, '/site', 'Saved. Everyone sees it now.');
  });
  app.post('/site/flyer', admin, async (req, res) => {
    const accent = text(req.body.accent, 7).toLowerCase(), b = Buffer.from(String(req.body.flyer ?? '').replace(/^data:image\/jpeg;base64,/, ''), 'base64');
    need(/^#[0-9a-f]{6}$/.test(accent) && light(accent), 'Choose a lighter colour, so text on the buttons stays readable.');
    if (b.length) need(b.length <= 1.5e6 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF, 'That flyer couldn’t be used. Try another picture.');
    await db.tx(async () => {
      await db.set('accent', accent);
      if (b.length) { await db.run('INSERT INTO flyer VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET image=excluded.image, updated_at=excluded.updated_at', b, now()); await db.set('flyer_at', now()); }
    });
    go(res, '/site', 'Saved. Everyone sees it now.');
  });
  app.post('/site/sermons', admin, async (req, res) => {
    const link = text(req.body.link, 300); need(embedOf(link), 'Use a link to one Spotify episode, YouTube video or Vimeo video.');
    await db.run('INSERT INTO sermons(title,speaker,day,link) VALUES(?,?,?,?)', need(text(req.body.title, 120), 'Enter a title.'), text(req.body.speaker, 80), need(parseDay(req.body.day), 'Choose a date.'), link);
    go(res, '/site', 'Sermon added.');
  });
  app.post('/site/sermons/:id/delete', admin, async (req, res) => { await db.run('DELETE FROM sermons WHERE id=?', Number.parseInt(req.params.id, 10) || 0); go(res, '/site', 'Sermon removed.'); });
}
