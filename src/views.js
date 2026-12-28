import { h, raw } from './lib.js';

export const APP = 'F8Manage';
const NAV = [['/', 'Home'], ['/people', 'People'], ['/services', 'Services'], ['/groups', 'Groups'], ['/community', 'Community'], ['/followups', 'Follow-up'], ['/messages', 'Messages'], ['/events', 'Events'], ['/giving', 'Giving'], ['/reports', 'Reports'], ['/settings', 'Settings']];

const doc = (title, church, body, head = '') => h`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · ${church === APP ? APP : `${church} · ${APP}`}</title><meta name="application-name" content="${APP}">
<link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/style.css"><script src="/app.js" defer></script>${head}</head>${body}</html>`;

export function adminPage({ title, church, user, path, flash, testMode }, body) {
  const nav = NAV.filter(([p]) => user.role === 'admin' || { leader: ['/followups', '/groups', '/community'], treasurer: ['/giving', '/reports', '/community'], member: ['/community'] }[user.role].includes(p));
  return doc(title, church, h`<body class="admin"><header class="top"><a class="brand" href="${user.role === 'member' ? '/community' : '/'}">${APP}<small>${church}</small></a>
    <nav aria-label="Main">${nav.map(([p, t]) => h`<a href="${p}"${(p === '/' ? path === '/' : path.startsWith(p)) && raw(' aria-current="page"')}>${t}</a>`)}</nav>
    <form method="post" action="${user.role === 'member' ? '/community/logout' : '/logout'}"><button class="link">Sign out</button></form></header>
    <main>${testMode && user.role === 'admin' && h`<p class="banner">Test mode for ${testMode}: these messages are recorded but not sent until a provider is connected.</p>`}
    ${flash && h`<p class="flash" role="status">${flash}</p>`}${body}</main></body>`);
}
export const publicPage = ({ title, church, head }, body) =>
  doc(title, church, h`<body class="public"><main class="card"><p class="church">${church}</p>${body}</main></body>`, head);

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
