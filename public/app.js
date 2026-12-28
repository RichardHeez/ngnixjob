// Banks still export older Windows text files.
const decode = (buf) => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
};
const $$ = (s, f) => document.querySelectorAll(s).forEach(f);
$$('form[data-auto]', (f) => f.requestSubmit());
$$('form[data-confirm]', (f) => f.addEventListener('submit', (e) => { if (!confirm(f.dataset.confirm)) e.preventDefault(); }));
$$('[data-reload]', (el) => setTimeout(() => location.replace(el.dataset.reload), 4000));
$$('[data-print]', (b) => b.addEventListener('click', () => print()));
$$('[data-back]', (b) => b.addEventListener('click', () => history.back()));
$$('[data-copy]', (b) => b.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } catch { prompt('Copy this link:', b.dataset.copy); }
}));
$$('input[data-into]', (i) => i.addEventListener('change', async () => {
  if (i.files[0]) document.getElementById(i.dataset.into).value = decode(await i.files[0].arrayBuffer());
}));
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
