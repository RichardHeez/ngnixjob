// Banks still export older Windows text files.
const dataUrl = (file) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(file); });
const decode = (buf) => {
  const [a, b] = new Uint8Array(buf);
  if (a === 0xFF && b === 0xFE) return new TextDecoder('utf-16le').decode(buf);
  if (a === 0xFE && b === 0xFF) return new TextDecoder('utf-16be').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
};
const $$ = (s, f) => document.querySelectorAll(s).forEach(f);
$$('form[data-confirm]', (f) => f.addEventListener('submit', (e) => { if (!confirm(f.dataset.confirm)) e.preventDefault(); }));
$$('[data-reload]', (el) => setTimeout(() => location.replace(el.dataset.reload), 4000));
$$('[data-print]', (b) => b.addEventListener('click', () => print()));
$$('[data-back]', (b) => b.addEventListener('click', () => history.back()));
// Remembers on this phone who was already written to, so nobody gets the same message twice.
$$('[data-sent]', (a) => {
  const key = `sent-${a.dataset.sent}`, mark = () => { a.textContent = 'Opened ✓'; a.classList.add('quiet'); };
  try { if (localStorage.getItem(key)) mark(); } catch { /* private browsing */ }
  a.addEventListener('click', () => { mark(); try { localStorage.setItem(key, '1'); } catch { /* private browsing */ } });
});
$$('[data-copy]', (b) => b.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } catch { prompt('Copy this link:', b.dataset.copy); }
}));
$$('input[data-into]', (i) => i.addEventListener('change', async () => {
  if (!i.files[0]) return;
  const to = document.getElementById(i.dataset.into), buf = await i.files[0].arrayBuffer(), b = new Uint8Array(buf);
  // Spreadsheets start with "PK" (xlsx, ods) or D0 CF (older Excel). Everything else is text.
  const sheet = (b[0] === 0x50 && b[1] === 0x4B) || (b[0] === 0xD0 && b[1] === 0xCF);
  to.value = sheet ? `base64:${(await dataUrl(i.files[0])).split(',')[1]}` : decode(buf);
  to.closest('.field').hidden = sheet;
}));
// Photos and videos upload as soon as they are chosen, in parts, so a big video gets through.
const PART = 2 * 1024 * 1024, waitFor = (el, ok, ms) => new Promise((yes, no) => { el.addEventListener(ok, yes, { once: true }); el.addEventListener('error', no, { once: true }); setTimeout(no, ms); });
const shrink = (src, w, h, max, q) => {
  const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(src, 0, 0, c.width, c.height); return c;
};
const post = async (url, body, type) => {
  for (let tries = 0; ; tries++) {
    try {
      const r = await fetch(url, { method: 'POST', body, headers: type ? { 'Content-Type': type } : {} }), j = await r.json().catch(() => null);
      if (r.ok && j) return j;
      if (r.status < 500) throw Object.assign(new Error(j?.error ?? 'The upload failed. Reload the page and try again.'), { final: true });
      throw new Error('The upload failed. Check your connection and try again.');
    } catch (e) { if (e.final || tries === 3) throw e.final ? e : new Error('The upload failed. Check your connection and try again.'); await new Promise((ok) => setTimeout(ok, 1000 * 2 ** tries)); }
  }
};
// Redrawing a photo makes it smaller and also removes the location stored inside it.
async function photoFile(file) {
  let img; try { img = await createImageBitmap(file); } catch { throw new Error('This photo can’t be opened. Try another one.'); }
  const c = shrink(img, img.width, img.height, 1600, 0.8);
  return { kind: 'photo', blob: await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.8)), poster: shrink(c, c.width, c.height, 200).toDataURL('image/jpeg', 0.7) };
}
async function videoFile(file) {
  if (file.size > 100 * 1024 * 1024) throw new Error('This video is bigger than 100 MB. Make it shorter, or share a YouTube link.');
  const v = Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto', src: URL.createObjectURL(file) });
  try {
    try { await waitFor(v, 'loadedmetadata', 15000); } catch { throw new Error('This video can’t be played here. Save it as MP4 and try again.'); }
    if (!Number.isFinite(v.duration)) throw new Error('This video can’t be used here. Save it as MP4 and try again.');
    if (v.duration >= 31) throw new Error(`This video is ${Math.round(v.duration)} seconds long. The most is 30 seconds. Trim it and try again.`);
    let poster = '';
    try { const seen = waitFor(v, 'seeked', 5000); v.currentTime = Math.min(0.5, v.duration / 2 || 0); await seen; poster = shrink(v, v.videoWidth, v.videoHeight, 800).toDataURL('image/jpeg', 0.7); } catch { /* it just has no preview picture */ }
    return { kind: 'video', blob: file, poster, seconds: v.duration };
  } finally { URL.revokeObjectURL(v.src); }
}
$$('input[data-media]', (i) => {
  const form = i.form, out = form.elements.media, box = form.querySelector('.uploads'), button = form.querySelector('button:not([type])'), max = +i.dataset.media;
  let busy = 0; const items = new Set();
  const update = () => { out.value = [...items].map((x) => x.id).filter(Boolean).sort((a, b) => a - b).join(','); button.disabled = busy > 0; };
  // After "Back", the browser can restore the old list of files while its pictures are gone.
  addEventListener('pageshow', () => { if (!items.size) out.value = ''; });
  const add = async (file) => {
    const item = { id: null }, row = document.createElement('div'), pic = document.createElement('img'), say = document.createElement('span'), x = Object.assign(document.createElement('button'), { type: 'button', className: 'link danger', textContent: 'Remove' });
    pic.alt = ''; pic.hidden = true; say.textContent = 'Getting ready…'; row.append(pic, say, x); box.append(row); items.add(item);
    x.addEventListener('click', () => { items.delete(item); row.remove(); update(); });
    busy++; update();
    try {
      const f = await (file.type.startsWith('video/') ? videoFile(file) : photoFile(file));
      if (f.poster) { pic.src = f.poster; pic.hidden = false; }
      const { id } = await post('/community/media', new URLSearchParams({ kind: f.kind, size: f.blob.size, poster: f.kind === 'video' ? f.poster : '', seconds: f.seconds ?? '' }));
      for (let n = 0; n * PART < f.blob.size && items.has(item); n++) {
        say.textContent = `Uploading ${Math.round(n * PART / f.blob.size * 100)}%`;
        await post(`/community/media/${id}/${n}`, f.blob.slice(n * PART, (n + 1) * PART), 'application/octet-stream');
      }
      item.id = id; say.textContent = f.kind === 'video' ? 'Video ready' : 'Photo ready';
    } catch (e) { items.delete(item); say.textContent = e.message; say.className = 'bad'; }
    busy--; update();
  };
  i.addEventListener('change', async () => {
    const files = [...i.files]; i.value = '';
    if (items.size + files.length > max) alert(`You can add up to ${max} photos or videos at a time.`);
    for (const f of files.slice(0, max - items.size)) await add(f);
  });
});
$$('[data-emoji]', (b) => b.addEventListener('click', () => { const t = b.form.querySelector('textarea'); t.setRangeText(b.dataset.emoji, t.selectionStart, t.selectionEnd, 'end'); t.focus(); }));
$$('.chart', (c) => {
  const tip = c.querySelector('.tip');
  const show = (g) => {
    tip.textContent = g.dataset.tip; tip.hidden = false;
    const b = (g.querySelector('path') ?? g).getBoundingClientRect(), o = c.getBoundingClientRect(), half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(o.width - half, Math.max(half, b.left - o.left + b.width / 2))}px`;
    tip.style.top = `${b.top - o.top}px`;
  };
  c.querySelectorAll('.bar').forEach((g) => {
    g.addEventListener('pointerenter', () => show(g)); g.addEventListener('focus', () => show(g));
    g.addEventListener('pointerleave', () => { tip.hidden = true; }); g.addEventListener('blur', () => { tip.hidden = true; });
  });
});
// Videos load only when someone presses play.
$$('a[data-video]', (a) => a.addEventListener('click', (e) => {
  e.preventDefault();
  const f = document.createElement('iframe');
  Object.assign(f, { title: a.textContent, allow: 'autoplay; fullscreen; encrypted-media; picture-in-picture', allowFullscreen: true, referrerPolicy: 'strict-origin-when-cross-origin', src: a.dataset.video });
  a.replaceWith(f);
}));

// The payment code follows the amount and the kind of gift.
$$('[data-give]', (f) => { let wait; f.addEventListener('submit', (e) => e.preventDefault()); f.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(() => {
  const type = f.elements.type.value, n = Number(f.elements.amount.value), ok = n >= 0.01 && n < 1e6;
  document.querySelector('.pay img').src = `/give/qr?${new URLSearchParams({ type, amount: ok ? n.toFixed(2) : '' })}`;
  document.querySelector('[data-amount]').textContent = ok ? `€${n.toFixed(2)}` : 'Not set'; document.querySelector('[data-type]').textContent = type;
}, 250); }); });
// A new flyer is made smaller, and its strongest colour is suggested for the app.
$$('[data-flyer]', (i) => i.addEventListener('change', async () => {
  const form = i.form, note = form.querySelector('[data-flyer-note]'); if (!i.files[0]) return;
  form.elements.flyer.value = '';
  try {
    const img = await createImageBitmap(i.files[0]), d = shrink(img, img.width, img.height, 64).getContext('2d'), px = d.getImageData(0, 0, d.canvas.width, d.canvas.height).data, n = {};
    form.elements.flyer.value = shrink(img, img.width, img.height, 1200).toDataURL('image/jpeg', 0.85);
    for (let p = 0; p < px.length; p += 4) { const c = [px[p], px[p + 1], px[p + 2]], hi = Math.max(...c), s = hi - Math.min(...c); if (s > 60) { const k = c.map((x) => Math.round(x / 24) * 24).join(); n[k] = (n[k] ?? 0) + s; } }
    let c = Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0].split(',').map(Number);
    if (c) { while ((0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255 < 0.5) c = c.map((x) => x + (255 - x) * 0.12 + 1); form.elements.accent.value = `#${c.map((x) => Math.min(255, Math.round(x)).toString(16).padStart(2, '0')).join('')}`; }
    note.textContent = 'Flyer ready. Check the colour, then save.';
  } catch { note.textContent = 'This picture can’t be opened. Try another one.'; i.value = ''; }
}));
