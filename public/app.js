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
// Photos are made smaller on the phone first. This also removes the location stored inside them.
$$('input[data-photo]', (i) => {
  const out = i.form.elements.photo, button = i.form.querySelector('button');
  i.addEventListener('change', async () => {
    out.value = '';
    if (!i.files[0]) return;
    button.disabled = true;
    try {
      const img = await createImageBitmap(i.files[0]), k = Math.min(1, 1400 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      out.value = c.toDataURL('image/jpeg', 0.8);
    } catch { i.value = ''; alert('This photo can’t be opened. Try another one.'); }
    button.disabled = false;
  });
});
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
