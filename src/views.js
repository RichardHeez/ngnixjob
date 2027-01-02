import { h, raw } from './lib.js';

export const APP = 'F8Manage';
const NAV = [['/', 'Home'], ['/people', 'People'], ['/services', 'Services'], ['/groups', 'Groups'], ['/community', 'Community'], ['/followups', 'Follow-up'], ['/messages', 'Messages'], ['/events', 'Events'], ['/site', 'Church app'], ['/giving', 'Giving'], ['/reports', 'Reports'], ['/settings', 'Settings']];

const ICONS = { '/home': 'M3 11l9-8 9 8M5 10v10h14V10', '/mission': 'M12 2c2 3-1 4-1 7a3 3 0 1 0 6 0c0-1-.4-2-1-3 3 1 5 4 5 7a8 8 0 1 1-16 0c0-4 3-6 4-8 1-1 2-2 3-3z', '/watch': 'M6 3l14 9-14 9z', '/visit': 'M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11zM14.300 9.500a2.300 2.300 0 1 1-4.600 0 2.300 2.300 0 0 1 4.600 0z',
  '/give': 'M12 20s-7-4.400-9.500-8.500C1 8 2.500 5 6 5c2 0 4.500 1.200 6 3 1.500-1.800 4-3 6-3 3.500 0 5 3 3.500 6.500C19 15.600 12 20 12 20z', '/whats-on': 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 10h18M8 3v4M16 3v4', '/community/devotionals': 'M12 6c-2-1.600-5-2-9-2v14c4 0 7 .4 9 2 2-1.600 5-2 9-2V4c-4 0-7 .4-9 2zM12 6v14' };
const TABS = [['/home', 'Home'], ['/mission', 'Mission'], ['/watch', 'Watch'], ['/visit', 'Visit'], ['/give', 'Give'], ['/whats-on', 'Events'], ['/community/devotionals', 'Devotional']];
/** The bar at the bottom of the church app, for visitors and members. */
const bar = (path) => h`<nav class="dock" aria-label="Main">${TABS.map(([p, t]) => h`<a href="${p}"${(p === '/home' && path === '/' || path.startsWith(p.replace('/devotionals', ''))) && raw(' aria-current="page"')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[p]}"/></svg>${t}</a>`)}</nav>`;
/** The team's own way in, on every page of the church app. */
/** Shown only to people signed in with a team account. */
const teamButton = (team) => team && h`<a class="btn quiet team" href="/">${APP}</a>`;
const LOGO = h`<img src="/f8/logo.png" alt="F8 Church" width="92" height="36">`;

const doc = (title, accent, body, head = '') => h`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${title}</title><meta name="application-name" content="F8 Church"><meta name="apple-mobile-web-app-title" content="F8 Church"><meta name="theme-color" content="#0a0a0c">
<link rel="icon" href="/f8/icon-192.png"><link rel="apple-touch-icon" href="/f8/icon-180.png"><link rel="manifest" href="/manifest.webmanifest"><link rel="stylesheet" href="/style.css">${/^#[0-9a-f]{6}$/.test(accent ?? '') && h`<style>:root{--main:${accent}}</style>`}<script src="/app.js" defer></script>${head}</head>${body}</html>`;

/** The pages for people who signed in. Members keep the church app's bar; the team gets F8Manage's menu. */
export function adminPage({ title, church, accent, user, path, flash, testMode }, body) {
  const member = user.role === 'member';
  const nav = NAV.filter(([p]) => user.role === 'admin' || { leader: ['/followups', '/groups', '/community'], treasurer: ['/giving', '/reports', '/community'], member: [] }[user.role].includes(p));
  return doc(`${title} · ${member ? church : APP}`, accent, h`<body class="${member ? 'admin member' : 'admin'}"><header class="top"><a class="brand" href="${member ? '/home' : '/'}">${LOGO}${!member && h`<small>${APP}</small>`}</a>
    ${member ? h`<b class="screen"></b>` : h`<nav aria-label="Main">${nav.map(([p, t]) => h`<a href="${p}"${(p === '/' ? path === '/' : path.startsWith(p)) && raw(' aria-current="page"')}>${t}</a>`)}</nav>`}
    <form method="post" action="${member ? '/community/logout' : '/logout'}"><button class="link">Sign out</button></form></header>
    <main>${testMode && user.role === 'admin' && h`<p class="banner">Test mode for ${testMode}: these messages are recorded but not sent until a provider is connected.</p>`}
    ${flash && h`<p class="flash" role="status">${flash}</p>`}${body}</main>${member && bar(path)}</body>`);
}
/** One card in the middle: check-in, sign-in, replies to an event. */
export const publicPage = ({ title, church, accent, head }, body) =>
  doc(`${title} · ${church}`, accent, h`<body class="public"><a class="brand" href="/home">${LOGO}</a><main class="card">${body}</main></body>`, head);
/** The church app itself, open to everyone. */
export const sitePage = ({ title, church, accent, path, team }, body) =>
  doc(`${title} · ${church}`, accent, h`<body class="site"><header class="top"><a class="brand" href="/home">${LOGO}</a><b class="screen">${title}</b>${teamButton(team)}</header><main>${body}</main>${bar(path)}</body>`);

export const field = (label, control, hint) => h`<label class="field"><span>${label}</span>${control}${hint && h`<small>${hint}</small>`}</label>`;
export const input = (name, value = '', attrs = '') => h`<input name="${name}" value="${value}" ${raw(attrs)}>`;
export const select = (name, options, chosen, attrs = '') => h`<select name="${name}" ${raw(attrs)}>${options.map(([v, t]) => h`<option value="${v}"${String(v) === String(chosen ?? '') && raw(' selected')}>${t}</option>`)}</select>`;
export const check = (name, on, label) => h`<label class="check"><input type="checkbox" name="${name}" value="1"${on && raw(' checked')}><span>${label}</span></label>`;
export const filePicker = (types = '.csv,.tsv,.txt,.xlsx,.xls,.xlsb,.xlsm,.ods', label = 'File') => field(label, h`<input type="file" accept="${types}" data-into="csv">`);
export const table = (heads, rows, empty) => rows.length
  ? h`<div class="scroll"><table><thead><tr>${heads.map((x) => h`<th>${x}</th>`)}</tr></thead><tbody>${rows.map((r) => h`<tr>${r.map((c) => h`<td>${c}</td>`)}</tr>`)}</tbody></table></div>`
  : h`<p class="empty">${empty}</p>`;

/** One series, so one hue and no legend; exact values are in the table under it. */
export function attendanceChart(rows) {
  if (!rows.length) return h`<p class="empty">Attendance appears here after your first service.</p>`;
  const W = 720, H = 220, base = 184, top = 22, left = 36;
  const max = Math.max(...rows.map((r) => r.total), 1);
  const unit = 10 ** Math.floor(Math.log10(max));
  const step = Math.max(1, [0.25, 0.5, 1, 2].map((k) => k * unit).find((x) => Number.isInteger(x) && max / x <= 5) ?? unit);
  const ceil = Math.ceil(max / step) * step;
  const y = (v) => base - (v / ceil) * (base - top);
  const slot = (W - left) / rows.length, bw = Math.min(24, slot - 2);
  const ticks = []; for (let v = 0; v <= ceil; v += step) ticks.push(v);
  return h`<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="People checked in at each recent service">
    ${ticks.map((v) => h`<line class="grid" x1="${left}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${left - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`)}
    ${rows.map((r, i) => {
      const x = left + i * slot + (slot - bw) / 2, t = y(r.total), rad = Math.min(4, base - t);
      return h`<g class="bar" tabindex="0" data-tip="${r.name}, ${r.date}: ${r.total}"><rect class="hit" x="${left + i * slot}" y="${top}" width="${slot}" height="${base - top}"/>
      ${r.total > 0 && h`<path d="M${x},${base}V${t + rad}q0,${-rad} ${rad},${-rad}h${bw - 2 * rad}q${rad},0 ${rad},${rad}V${base}z"/>`}
      ${i === rows.length - 1 && h`<text class="val" x="${x + bw / 2}" y="${t - 7}" text-anchor="middle">${r.total}</text>`}
      ${(rows.length - 1 - i) % 2 === 0 && h`<text class="tick" x="${x + bw / 2}" y="${H - 14}" text-anchor="middle">${r.short}</text>`}</g>`;
    })}</svg><div class="tip" hidden></div></div>`;
}
