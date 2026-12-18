// Rewrites server-rendered WITA times to the visitor's device timezone, in place.
// Progressive enhancement: without JS the page still shows a correct WITA time (see lib/time.mjs).
// Visitors whose device is already on UTC+8 keep the WITA text as it is. Month names follow the site language
// (the lang attribute on <html>), not the browser's, and full times and the "All times are ..." note get the
// device's zone name in place of "WITA".
(() => {
  const lang = document.documentElement.lang === 'id' ? 'id' : 'en';
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const pad = n => String(n).padStart(2, '0');
  const sameAsWita = d => -d.getTimezoneOffset() === 480;
  const zoneName = d => {
    try { return new Intl.DateTimeFormat(lang, { timeZoneName: 'short' }).formatToParts(d).find(p => p.type === 'timeZoneName')?.value || tz; }
    catch { return tz; }
  };
  const parts = d => ({ day: d.getDate(), month: d.toLocaleString(lang, { month: 'short' }).replace('.', ''), year: d.getFullYear(), h: pad(d.getHours()), m: pad(d.getMinutes()) });
  const now = new Date();
  if (!sameAsWita(now)) for (const el of document.querySelectorAll('[data-tz-zone]')) el.textContent = zoneName(now);
  for (const el of document.querySelectorAll('[data-utc]')) {
    const d = new Date(el.dataset.utc);
    if (isNaN(d) || sameAsWita(d)) continue;
    const p = parts(d), style = el.dataset.tzStyle;
    if (style === 'full') el.textContent = `${p.day} ${p.month} ${p.year}, ${p.h}:${p.m} ${zoneName(d)}`;
    else if (style === 'time') el.textContent = `${p.h}:${p.m} ${zoneName(d)}`;
    else if (style === 'date') el.textContent = `${p.day} ${p.month} ${p.year}`;
    else if (style === 'card') {
      const dEl = el.querySelector('.d'), mEl = el.querySelector('.m'), tEl = el.querySelector('.t');
      if (dEl) dEl.textContent = p.day;
      if (mEl) mEl.textContent = p.month;
      if (tEl) tEl.textContent = `${p.h}:${p.m}`;
    }
    el.title = tz;
  }
})();
