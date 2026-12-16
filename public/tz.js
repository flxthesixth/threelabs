// Rewrites server-rendered WITA times to the visitor's device timezone, in place.
// Progressive enhancement: without JS the page still shows a correct WITA time (see lib/time.mjs).
(() => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const pad = n => String(n).padStart(2, '0');
  const parts = d => ({ day: d.getDate(), month: d.toLocaleString(undefined, { month: 'short' }), year: d.getFullYear(), h: pad(d.getHours()), m: pad(d.getMinutes()) });
  for (const el of document.querySelectorAll('[data-utc]')) {
    const d = new Date(el.dataset.utc);
    if (isNaN(d)) continue;
    const p = parts(d), style = el.dataset.tzStyle;
    if (style === 'full') el.textContent = `${p.day} ${p.month} ${p.year}, ${p.h}:${p.m}`;
    else if (style === 'time') el.textContent = `${p.h}:${p.m}`;
    else if (style === 'date') el.textContent = `${p.day} ${p.month} ${p.year}`;
    else if (style === 'card') {
      const dEl = el.querySelector('.d'), mEl = el.querySelector('.m'), tEl = el.querySelector('.t');
      if (dEl) dEl.textContent = p.day; if (mEl) mEl.textContent = p.month; if (tEl) tEl.textContent = `${p.h}:${p.m}`;
    }
    el.title = `${tz}`;
  }
})();
