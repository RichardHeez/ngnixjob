import { h, raw, localMs } from './lib.js';
import { field, input, select, check, table } from './views.js';
import { parseDay } from './giving.js';
import { areas } from './prayer-pages.js';
import { TOPICS } from './topics.js';

const DAY = 864e5, NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const dayText = (d, o = { weekday: 'long', day: 'numeric', month: 'long' }) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o }).format(Date.parse(d));
const plus = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
export const mondayOf = (d) => plus(d, -((new Date(d).getUTCDay() + 6) % 7));
const weekText = (m) => `${dayText(m, { day: 'numeric', month: 'short' })} – ${dayText(plus(m, 6), { day: 'numeric', month: 'short', year: 'numeric' })}`;

/** The address that plays a YouTube, Vimeo or Spotify link inside our page, or null for other sites. */
export function embedOf(link) {
  const u = URL.parse(link); if (!u) return null;
  const host = u.hostname.replace(/^(www|m|music)\./, ''), parts = u.pathname.split('/').filter(Boolean);
  if (host === 'youtu.be' || host === 'youtube.com') {
    const id = host === 'youtu.be' ? parts[0] : parts[0] === 'watch' ? u.searchParams.get('v') : ['shorts', 'embed', 'live'].includes(parts[0]) ? parts[1] : null;
    return /^[\w-]{11}$/.test(id ?? '') ? `https://www.youtube-nocookie.com/embed/${id}?autoplay=1` : null;
  }
  // An unlisted Vimeo video has a second code in its address.
  if (host === 'vimeo.com' && /^\d+$/.test(parts[0] ?? '')) return `https://player.vimeo.com/video/${parts[0]}?autoplay=1${/^[a-f0-9]+$/.test(parts[1] ?? '') ? `&h=${parts[1]}` : ''}`;
  const song = u.hostname === 'open.spotify.com' && u.pathname.match(/^(?:\/intl-\w+)?\/(episode|show|track|playlist|album)\/([A-Za-z0-9]{22})$/);
  return song ? `https://open.spotify.com/embed/${song[1]}/${song[2]}` : null;
}
/** Nothing is fetched from the video site until someone presses play. */
export const video = (link, label) => { const src = embedOf(link); return h`<p class="video"><a class="btn" href="${link}" target="_blank" rel="noopener noreferrer"${src && h` data-video="${src}"`}>${label}</a></p>`; };
const bible = (passage) => h`<a href="https://www.biblegateway.com/passage/?search=${encodeURIComponent(passage)}" target="_blank" rel="noopener noreferrer">Read ${passage}</a>`;

/** The devotional the whole church follows, its discussion, and everyone's private journal. */
export function devotionalPages(app, { db, core, viewer, page, go, need, text, int, limit, who, when, now, linked, background }) {
  const today = (req) => new Date(localMs(now(), req.s.timezone)).toISOString().slice(0, 10);
  const boss = (req, res, next) => (req.me.admin ? next() : res.status(403).send('Only admins can do this.'));
  const me = (req) => [req.me.person_id ?? 0, req.me.user_id ?? 0], ME = 'coalesce(person_id,0)=? AND coalesce(user_id,0)=?';
  const mine = (req, x) => (req.me.person_id ? x.person_id === req.me.person_id : x.user_id === req.me.user_id);
  const linkOf = (v) => { const s = text(v, 500); if (!s) return ''; const u = URL.parse(s); return need(u && /^https?:$/.test(u.protocol) && u.href, 'The link must start with https://'); };
  const area = (name, rows, value = '', hint = '', max = 5000) => [name, h`<textarea name="${name}" rows="${rows}" maxlength="${max}">${raw('\n')}${value}</textarea>`, hint];
  const box = (label, [, control, hint]) => field(label, control, hint);

  // ---------- Reading ----------
  /** Days in a row, counting only days that had a devotional. Reading one later still counts, and today isn't missed until it's over. */
  async function streak(req) {
    const days = await db.all(`SELECT day, max(CASE WHEN EXISTS(SELECT 1 FROM devotional_reads WHERE devotional_id=d.id AND ${ME}) THEN 1 ELSE 0 END) AS done FROM devotionals d WHERE day<=? GROUP BY day ORDER BY day DESC LIMIT 1000`, ...me(req), today(req));
    if (days[0]?.day === today(req) && !days[0].done) days.shift();
    const gap = days.findIndex((d) => !d.done);
    return gap < 0 ? days.length : gap;
  }
  const weekOf = (day) => db.get('SELECT * FROM weeks WHERE monday=?', mondayOf(day));
  const header = async (req, day, full) => {
    const w = await weekOf(day), monday = mondayOf(day), t = today(req);
    const days = await db.all(`SELECT id, day, title, EXISTS(SELECT 1 FROM devotional_reads WHERE devotional_id=d.id AND ${ME}) AS done FROM devotionals d WHERE day BETWEEN ? AND ? ORDER BY day, id`, ...me(req), monday, plus(monday, 6));
    const run = await streak(req);
    return h`<section class="week"><p class="muted">${w ? 'This week’s topic' : 'Daily devotional'}, ${weekText(monday)}</p>${w && h`<h2>${w.topic}</h2>${w.scripture && h`<p>${bible(w.scripture)}</p>`}${full && w.intro && h`<p class="pre">${linked(w.intro)}</p>`}${w.video && video(w.video, 'Watch the intro video')}`}
      <ol class="days">${NAMES.map((n, i) => { const d = plus(monday, i), x = days.find((r) => r.day === d), open = x && (d <= t || req.me.admin), label = `${n}${x?.done ? ', read' : ''}`;
        return h`<li>${open ? h`<a href="/community/devotionals/${x.id}" aria-label="${label}"${d === day && raw(' aria-current="page"')} class="${x.done ? 'done' : ''}"><span>${n}</span><b>${x.done ? '✓' : +d.slice(8)}</b></a>` : h`<span class="off"><span>${n}</span><b>${+d.slice(8)}</b></span>`}</li>`; })}</ol>
      ${run > 0 && h`<p class="run">${run === 1 ? 'You’ve read 1 day.' : `You’ve read ${run} days in a row.`}</p>`}</section>`;
  };
  const journalForm = (j, action, button) => h`<form method="post" action="${action}">${box('What stands out to you?', area('notice', 3, j.notice))}${box('What will I do with this?', area('act', 2, j.act))}${box('My prayer', area('prayer', 2, j.prayer))}<button>${button}</button></form>`;
  const view = async (req, d) => {
    const reads = (await db.get('SELECT count(*) AS n FROM devotional_reads WHERE devotional_id=?', d.id)).n, done = Boolean(await db.get(`SELECT 1 AS x FROM devotional_reads WHERE devotional_id=? AND ${ME}`, d.id, ...me(req)));
    const j = await db.get(`SELECT * FROM journal WHERE devotional_id=? AND ${ME}`, d.id, ...me(req));
    const talk = await db.all(`SELECT c.*, coalesce(p.name,u.name,'Former team member') AS author FROM devotional_comments c LEFT JOIN people p ON p.id=c.person_id LEFT JOIN users u ON u.id=c.user_id WHERE c.devotional_id=? ORDER BY c.id LIMIT 500`, d.id), url = `/community/devotionals/${d.id}`;
    return h`<article class="post devo"><p class="muted">${dayText(d.day)}${d.day > today(req) && h` <span class="tag">Not shown yet</span>`}</p><h2>${d.title}</h2>${d.scripture && h`<p>${bible(d.scripture)}</p>`}
        ${d.body && h`<p class="pre">${linked(d.body)}</p>`}${d.link && video(d.link, 'Watch or listen')}${d.question && h`<h3>Think about it</h3><p class="pre">${d.question}</p>`}${d.prayer && h`<h3>Pray</h3><p class="pre">${d.prayer}</p>`}
        <div class="actions"><form method="post" action="${url}/read"><button class="${done ? 'quiet' : ''}">${done ? '✓ Read' : 'I’ve read it'}</button></form><span class="muted">${reads === 1 ? '1 person has' : `${reads} people have`} read this</span></div></article>
      <section id="journal"><h2>My journal</h2><p class="muted">Only you can see this in the app. Admins can’t.</p>${journalForm(j ?? {}, `${url}/journal`, j ? 'Save changes' : 'Save to my journal')}</section>
      <section id="talk"><h2>Talk about it</h2><p class="muted">Everyone in the community can read this.</p>${talk.map((c) => h`<div class="comment" id="t${c.id}"><p class="by"><b>${c.author}</b><span class="muted">${when(req, c.created_at)}</span></p><p class="pre">${linked(c.body)}</p>${(mine(req, c) || req.me.admin) && h`<form method="post" action="${url}/talk/${c.id}/delete" data-confirm="Delete this comment?"><button class="link danger">Delete</button></form>`}</div>`)}
        <form method="post" action="${url}/talk">${field(d.question ? 'Share your answer or a thought' : 'Share a thought', h`<textarea name="body" rows="2" required maxlength="2000"></textarea>`)}<button>Share</button></form></section>
      ${req.me.admin && h`<section><div class="actions"><a class="btn quiet" href="/messages/new?devotional=${d.id}">Announce it</a></div><details><summary>Edit devotional</summary>${form(d)}<form method="post" action="${url}/delete" data-confirm="Delete this devotional and its discussion? Journal entries are kept."><button class="link danger">Delete devotional</button></form></details></section>`}`;
  };
  const frame = (req, current, body) => h`<div class="feed"><h1>${current}</h1>${areas(req, current)}${body}</div>`;
  app.get('/community/devotionals', viewer, async (req, res) => {
    const t = today(req), d = await db.get('SELECT * FROM devotionals WHERE day=? ORDER BY id LIMIT 1', t);
    const weeks = await db.all('SELECT * FROM weeks WHERE monday<? ORDER BY monday DESC LIMIT 30', mondayOf(t));
    const older = await db.all('SELECT id,title,day FROM devotionals WHERE day<? ORDER BY day DESC, id DESC LIMIT 60', mondayOf(t));
    const loose = older.filter((x) => !weeks.some((w) => w.monday === mondayOf(x.day)));
    page(req, res, 'Devotional', frame(req, 'Devotional', h`${req.me.admin && h`<p><a class="btn quiet" href="/community/weeks">Plan the weeks</a></p>`}${await header(req, t, true)}
      ${d ? await view(req, d) : h`<p class="empty">No devotional for today.</p>`}
      ${weeks.length + loose.length > 0 && h`<section><h2>Earlier</h2><ul class="reports">${weeks.map((w) => h`<li><a href="/community/weeks/${w.id}/read">${w.topic}</a><span>${weekText(w.monday)}</span></li>`)}${loose.map((x) => h`<li><a href="/community/devotionals/${x.id}">${x.title}</a><span>${dayText(x.day)}</span></li>`)}</ul></section>`}`));
  });

  const form = (d) => h`<form method="post" action="/community/devotionals/${d.id ?? 'new'}" class="narrow">${field('Title', input('title', d.title, 'required maxlength="120"'))}${field('Date', input('day', d.day, 'type="date" required'), 'Members see it from this day.')}${field('Bible passage', input('scripture', d.scripture, 'maxlength="200" placeholder="John 15:1-8"'))}
    ${box('Text', area('body', 8, d.body, '', 20000))}${box('Question to think about', area('question', 2, d.question, '', 500))}${box('Prayer', area('prayer', 2, d.prayer, '', 2000))}${field('Video or audio link (optional)', input('link', d.link, 'type="url" maxlength="500" placeholder="https://"'), 'YouTube and Vimeo play inside the app. Other links open in a new tab.')}<button>Save</button></form>`;
  const read = (req) => { const b = req.body, body = text(b.body, 20000), link = linkOf(b.link); need(body || link, 'Write the devotional or add a link.'); return [need(parseDay(b.day), 'Choose a date.'), need(text(b.title, 120), 'Enter a title.'), text(b.scripture, 200), body, link, text(b.question, 500), text(b.prayer, 2000)]; };
  app.get('/community/devotionals/new', viewer, boss, (req, res) => page(req, res, 'Write devotional', h`<h1>Write devotional</h1>${form({ day: parseDay(req.query.day) || today(req) })}`));
  app.post('/community/devotionals/new', viewer, boss, async (req, res) => go(res, `/community/devotionals/${(await db.get('INSERT INTO devotionals(day,title,scripture,body,link,question,prayer) VALUES(?,?,?,?,?,?,?) RETURNING id', ...read(req))).id}`, 'Devotional saved.'));
  const one = async (req, res, next) => { req.row = await db.get('SELECT * FROM devotionals WHERE id=? AND (?::int=1 OR day<=?)', int(req.params.id, 0, 1e9), req.me.admin ? 1 : 0, today(req)); req.row ? next() : res.status(404).send('Not found.'); };
  app.get('/community/devotionals/:id', viewer, one, async (req, res) => page(req, res, req.row.title, frame(req, 'Devotional', h`${await header(req, req.row.day, false)}${await view(req, req.row)}`)));
  app.post('/community/devotionals/:id', viewer, boss, one, async (req, res) => { await db.run('UPDATE devotionals SET day=?,title=?,scripture=?,body=?,link=?,question=?,prayer=? WHERE id=?', ...read(req), req.row.id); go(res, `/community/devotionals/${req.row.id}`, 'Saved.'); });
  app.post('/community/devotionals/:id/delete', viewer, boss, one, async (req, res) => { await db.run('DELETE FROM devotionals WHERE id=?', req.row.id); go(res, '/community/devotionals', 'Devotional deleted.'); });
  const markRead = (req) => db.run('INSERT INTO devotional_reads VALUES(?,?,?) ON CONFLICT DO NOTHING', req.row.id, req.me.person_id, req.me.user_id);
  app.post('/community/devotionals/:id/read', viewer, one, async (req, res) => {
    if (!await db.run(`DELETE FROM devotional_reads WHERE devotional_id=? AND ${ME}`, req.row.id, ...me(req))) await markRead(req);
    res.redirect(303, `/community/devotionals/${req.row.id}`);
  });
  app.post('/community/devotionals/:id/talk', viewer, one, limit(30, 60, who), async (req, res) => {
    const { id } = await db.get('INSERT INTO devotional_comments(devotional_id,person_id,user_id,body,created_at) VALUES(?,?,?,?,?) RETURNING id', req.row.id, req.me.person_id, req.me.user_id, need(text(req.body.body, 2000), 'Write something first.'), now());
    res.redirect(303, `/community/devotionals/${req.row.id}#t${id}`);
  });
  app.post('/community/devotionals/:id/talk/:cid/delete', viewer, one, async (req, res) => {
    const c = await db.get('SELECT * FROM devotional_comments WHERE id=? AND devotional_id=?', int(req.params.cid, 0, 1e9), req.row.id);
    if (c && !mine(req, c) && !req.me.admin) return res.status(403).send('You can only delete your own comments.');
    if (c) await db.run('DELETE FROM devotional_comments WHERE id=?', c.id);
    res.redirect(303, `/community/devotionals/${req.row.id}#talk`);
  });

  // ---------- Journal ----------
  const words = (req) => { const b = req.body, v = [text(b.notice, 5000), text(b.act, 5000), text(b.prayer, 5000)]; need(v.some(Boolean), 'Write something first.'); return v; };
  app.post('/community/devotionals/:id/journal', viewer, one, async (req, res) => {
    const v = words(req), d = req.row;
    if (!await db.run(`UPDATE journal SET notice=?,act=?,prayer=? WHERE devotional_id=? AND ${ME}`, ...v, d.id, ...me(req)))
      await db.run('INSERT INTO journal(devotional_id,person_id,user_id,day,title,notice,act,prayer) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING', d.id, req.me.person_id, req.me.user_id, today(req), d.title, ...v);
    await markRead(req);
    go(res, `/community/devotionals/${d.id}`, 'Saved to your journal.');
  });
  const PARTS = [['notice', ''], ['act', 'What I will do'], ['prayer', 'My prayer']];
  app.get('/community/journal', viewer, async (req, res) => {
    const q = text(req.query.q, 100), from = int(req.query.from, 0, 1e6), like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await db.all(`SELECT * FROM journal WHERE ${ME} AND (title ILIKE ? OR notice ILIKE ? OR act ILIKE ? OR prayer ILIKE ?) ORDER BY day DESC, id DESC LIMIT 31 OFFSET ?`, ...me(req), like, like, like, like, from);
    page(req, res, 'My journal', frame(req, 'My journal', h`<p class="muted">Only you can see your journal in the app. Admins can’t.</p>
      <details${!rows.length && !q && raw(' open')}><summary>Write a new entry</summary><section><form method="post">${field('Title (optional)', input('title', '', 'maxlength="120"'))}${box('What’s on your heart?', area('notice', 5))}${box('What will I do with this?', area('act', 2))}${box('My prayer', area('prayer', 2))}<button>Save entry</button></form></section></details>
      ${(rows.length > 0 || q) && h`<form class="filters">${input('q', q, 'type="search" placeholder="Search my journal" aria-label="Search my journal"')}<button class="quiet">Search</button></form>`}
      ${rows.slice(0, 30).map((j) => h`<article class="post" id="j${j.id}"><p class="by"><b>${j.devotional_id ? h`<a href="/community/devotionals/${j.devotional_id}">${j.title}</a>` : j.title || 'Journal entry'}</b><span class="muted">${dayText(j.day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span></p>${PARTS.map(([k, name]) => j[k] && h`${name && h`<h3>${name}</h3>`}<p class="pre">${j[k]}</p>`)}
        <details><summary>Edit</summary>${journalForm(j, `/community/journal/${j.id}`, 'Save changes')}<form method="post" action="/community/journal/${j.id}/delete" data-confirm="Delete this journal entry? You can’t get it back."><button class="link danger">Delete entry</button></form></details></article>`)}
      ${!rows.length && h`<p class="empty">${q ? 'Nothing found.' : 'Your journal is empty. Write here, or under the daily devotional.'}</p>`}
      <p class="actions">${rows.length > 30 && h`<a class="btn quiet" href="/community/journal?${new URLSearchParams({ q, from: from + 30 })}">Older entries</a>`}${rows.length > 0 && h`<a href="/community/journal/download">Download my journal</a>`}</p>`));
  });
  app.post('/community/journal', viewer, async (req, res) => { await db.run('INSERT INTO journal(person_id,user_id,day,title,notice,act,prayer) VALUES(?,?,?,?,?,?,?)', req.me.person_id, req.me.user_id, today(req), text(req.body.title, 120), ...words(req)); go(res, '/community/journal', 'Saved to your journal.'); });
  app.get('/community/journal/download', viewer, async (req, res) => {
    const rows = await db.all(`SELECT * FROM journal WHERE ${ME} ORDER BY day, id`, ...me(req));
    res.attachment('my-journal.txt').type('text/plain; charset=utf-8').send(rows.map((j) => [`${j.day}  ${j.title}`.trim(), ...PARTS.filter(([k]) => j[k]).map(([k, name]) => (name ? `${name}:\n${j[k]}` : j[k]))].join('\n\n')).join('\n\n----------\n\n'));
  });
  app.post('/community/journal/:id', viewer, async (req, res) => { need(await db.run(`UPDATE journal SET notice=?,act=?,prayer=? WHERE id=? AND ${ME}`, ...words(req), int(req.params.id, 0, 1e9), ...me(req)) > 0, 'That entry no longer exists.'); go(res, `/community/journal#j${int(req.params.id, 0, 1e9)}`, 'Saved.'); });
  app.post('/community/journal/:id/delete', viewer, async (req, res) => { await db.run(`DELETE FROM journal WHERE id=? AND ${ME}`, int(req.params.id, 0, 1e9), ...me(req)); go(res, '/community/journal', 'Entry deleted.'); });

  // ---------- Planning the weeks ----------
  const HOURS = Array.from({ length: 15 }, (_, i) => [i + 5, `${i + 5}:00`]), WAYS = [['email', 'Email (free with your own mail)'], ['whatsapp', 'WhatsApp'], ['sms', 'SMS']];
  app.get('/community/weeks', viewer, boss, async (req, res) => {
    const t = today(req), s = req.s, rows = await db.all('SELECT w.*, (SELECT count(DISTINCT day) FROM devotionals WHERE day BETWEEN w.monday AND to_char(w.monday::date+6,\'YYYY-MM-DD\')) AS n FROM weeks w ORDER BY monday DESC LIMIT 100');
    let next = mondayOf(t); while (rows.some((w) => w.monday === next)) next = plus(next, 7);
    page(req, res, 'Plan the weeks', h`<p><a href="/community/devotionals">Back to the devotional</a></p><h1>Plan the weeks</h1><p>Choose one topic a week. The whole church follows it together, one day at a time.</p>
      <section><h2>New week</h2><form method="post" class="narrow">${field('Week', input('day', next, 'type="date" required'), 'Choose any day in that week. Weeks run from Monday to Sunday.')}
        ${field('Topic', select('ready', [['', 'My own topic'], ...TOPICS.map((x, i) => [i, `${x.topic} (7 days ready)`])]), 'Ready topics come with a text, question and prayer for each day. Read them first and change what you like.')}${field('Name of your own topic', input('topic', '', 'maxlength="120"'), 'Leave empty if you chose a ready topic.')}${field('Intro video link (optional)', input('video', '', 'type="url" maxlength="500" placeholder="https://"'), 'Upload your video to YouTube as “Unlisted”, then paste its link here.')}<button>Create week</button></form></section>
      <section><h2>Weeks</h2>${table(['Week', 'Topic', 'Days ready', ''], rows.map((w) => [weekText(w.monday), h`<a href="/community/weeks/${w.id}">${w.topic}</a>`, `${w.n} of 7`, w.monday === mondayOf(t) ? h`<span class="tag">This week</span>` : w.monday > t ? 'Coming' : '']), 'No weeks yet.')}</section>
      <section><h2>Daily reminder</h2><form method="post" action="/community/weeks/reminder" class="narrow">${check('on', s.devotional_on === '1', 'Send the day’s title and a link every day there is a devotional')}${field('Time', select('hour', HOURS, s.devotional_hour))}${field('Send by', select('channel', WAYS, s.devotional_channel), 'Goes only to people who agreed to messages. SMS and WhatsApp providers charge for each message.')}<button>Save reminder</button></form></section>`);
  });
  const weekRead = (req) => [text(req.body.scripture, 200), text(req.body.intro, 3000), linkOf(req.body.video)];
  app.post('/community/weeks', viewer, boss, async (req, res) => {
    const b = req.body, monday = mondayOf(need(parseDay(b.day), 'Choose a date.')), ready = text(b.ready) && TOPICS[int(b.ready, 0, TOPICS.length - 1)], link = linkOf(b.video);
    const topic = text(b.topic, 120) || need(ready && ready.topic, 'Choose a topic or type your own.');
    const id = await db.tx(async () => {
      const w = need(await db.get('INSERT INTO weeks(monday,topic,scripture,intro,video) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id', monday, topic, ready ? ready.scripture : '', ready ? ready.intro : '', link), 'That week already has a topic. Open it below to change it.');
      // Days somebody already wrote stay as they are.
      if (ready) for (const [i, [title, scripture, body, question, prayer]] of ready.days.entries()) await db.run('INSERT INTO devotionals(day,title,scripture,body,question,prayer) SELECT ?::text,?::text,?::text,?::text,?::text,?::text WHERE NOT EXISTS(SELECT 1 FROM devotionals WHERE day=?)', plus(monday, i), title, scripture, body, question, prayer, plus(monday, i));
      return w.id;
    });
    go(res, `/community/weeks/${id}`, 'Week created.');
  });
  app.post('/community/weeks/reminder', viewer, boss, async (req, res) => {
    const b = req.body;
    await db.tx(async () => { await db.set('devotional_hour', int(b.hour, 5, 19, 7)); await db.set('devotional_channel', WAYS.some(([x]) => x === b.channel) ? b.channel : 'email'); await db.set('devotional_on', b.on === '1' ? 1 : 0); });
    background(core.tick()); go(res, '/community/weeks', b.on === '1' ? 'Daily reminder is on.' : 'Daily reminder is off.');
  });
  const week = async (req, res, next) => { req.week = await db.get('SELECT * FROM weeks WHERE id=?', int(req.params.id, 0, 1e9)); req.week ? next() : res.status(404).send('Not found.'); };
  /** Members open an earlier week at its first day. */
  app.get('/community/weeks/:id/read', viewer, week, async (req, res) => { const m = req.week.monday, d = await db.get('SELECT id FROM devotionals WHERE day BETWEEN ? AND ? AND day<=? ORDER BY day, id LIMIT 1', m, plus(m, 6), today(req)); res.redirect(303, d ? `/community/devotionals/${d.id}` : '/community/devotionals'); });
  app.get('/community/weeks/:id', viewer, boss, week, async (req, res) => {
    const w = req.week, rows = await db.all(`SELECT d.*, (SELECT count(*) FROM devotional_reads WHERE devotional_id=d.id) AS n, (SELECT count(*) FROM devotional_comments WHERE devotional_id=d.id) AS c FROM devotionals d WHERE day BETWEEN ? AND ? ORDER BY day, id`, w.monday, plus(w.monday, 6));
    page(req, res, w.topic, h`<p><a href="/community/weeks">All weeks</a></p><h1>${w.topic}</h1><p class="muted">${weekText(w.monday)}</p>
      <section><h2>The seven days</h2>${table(['Day', 'Devotional', 'Read by', 'Comments'], NAMES.flatMap((_, i) => { const d = plus(w.monday, i), name = dayText(d, { weekday: 'short', day: 'numeric', month: 'short' }), xs = rows.filter((x) => x.day === d); return xs.length ? xs.map((x) => [name, h`<a href="/community/devotionals/${x.id}">${x.title}</a>`, x.n, x.c]) : [[name, h`<a href="/community/devotionals/new?day=${d}">Write this day</a>`, '–', '–']]; }))}</section>
      <section><h2>About this week</h2><form method="post" class="narrow">${field('Topic', input('topic', w.topic, 'required maxlength="120"'))}${field('Bible passage for the week', input('scripture', w.scripture, 'maxlength="200"'))}${box('Introduction', area('intro', 4, w.intro, '', 3000))}${field('Intro video link', input('video', w.video, 'type="url" maxlength="500" placeholder="https://"'), 'Upload your video to YouTube as “Unlisted”, then paste its link here. YouTube and Vimeo play inside the app.')}<button>Save</button></form>
        ${w.video && video(w.video, 'Watch the intro video')}</section>
      <form method="post" action="/community/weeks/${w.id}/delete" data-confirm="Remove this week’s topic? The daily devotionals stay."><button class="link danger">Remove this topic</button></form>`);
  });
  app.post('/community/weeks/:id', viewer, boss, week, async (req, res) => { await db.run('UPDATE weeks SET topic=?,scripture=?,intro=?,video=? WHERE id=?', need(text(req.body.topic, 120), 'Enter a topic.'), ...weekRead(req), req.week.id); go(res, `/community/weeks/${req.week.id}`, 'Saved.'); });
  app.post('/community/weeks/:id/delete', viewer, boss, week, async (req, res) => { await db.run('DELETE FROM weeks WHERE id=?', req.week.id); go(res, '/community/weeks', 'Topic removed.'); });

  /** A short card at the top of the community's posts. */
  const todayCard = async (req) => {
    const d = await db.get(`SELECT id,title,scripture, EXISTS(SELECT 1 FROM devotional_reads WHERE devotional_id=d.id AND ${ME}) AS done FROM devotionals d WHERE day=? ORDER BY id LIMIT 1`, ...me(req), today(req)), w = d && await weekOf(today(req));
    return d && h`<section class="live"><div><strong>${d.title}</strong><p>${w ? `${w.topic}: today’s devotional` : 'Today’s devotional'}</p></div><a class="btn" href="/community/devotionals">${d.done ? 'Open again' : 'Read today’s'}</a></section>`;
  };
  return { todayCard };
}
