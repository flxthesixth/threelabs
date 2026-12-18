import { readFileSync } from 'node:fs';
import { t, prefs, LANGS, LANG_NAMES } from './i18n.mjs';

const themeCss = readFileSync(new URL('../theme.css', import.meta.url), 'utf8');

export const escape = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const validUrl = x => { try { const u = new URL(x); return u.protocol === 'https:' && Boolean(u.hostname) && !u.username && !u.password && x.length <= 500; } catch { return false; } };
export const validDeadline = x => !x || /^\d{4}-\d\d-\d\d$/.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`)) && new Date(`${x}T00:00:00Z`).toISOString().slice(0, 10) === x;
export const onHost = (url, hosts) => !url || validUrl(url) && hosts.includes(new URL(url).hostname.toLowerCase());
export const link = x => validUrl(x) ? `<a href="${escape(x)}" target="_blank" rel="noopener noreferrer">${t('Source')}</a>` : '';
export const field = (name, label, type = 'text', required = false) => `<label>${label}<input name="${name}" type="${type}" ${required ? 'required' : ''}></label>`;
export const form = (action, fields, button = t('Save')) => `<form method="post" action="${action}">${fields}<button>${button}</button></form>`;
export const redirect = (res, target) => { res.writeHead(303, { Location: target }); res.end(); };
// Pages may load scripts served by this site (same-origin only: tz.js everywhere, wallet.js on wallet pages).
export const send = (res, status, html) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" }); res.end(html); };

// Navigation depends on who is looking: visitors see the log-in button, members see member pages, admins also get an Admin menu.
// One row: name on the left, sections beside it, account actions on the right. Below 1060px the sections fold into a Menu
// built on <details>, so it opens without scripts. The page being viewed (or its section) is marked with aria-current.
// Everyone gets the language menu (globe) and the light/dark switch. Both are small forms, so they work without scripts.
const chevron = '<svg class="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const burger = '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const globe = '<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="10" cy="10" r="7.5"/><path d="M2.5 10h15M10 2.5c2.1 2.2 3 4.7 3 7.5s-.9 5.3-3 7.5c-2.1-2.2-3-4.7-3-7.5s.9-5.3 3-7.5Z" stroke-linejoin="round"/></g></svg>';
const moon = '<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="M16.5 12.2A7 7 0 0 1 7.8 3.5a7 7 0 1 0 8.7 8.7Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
const sun = '<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="10" cy="10" r="3.5"/><path d="M10 1.8v2M10 16.2v2M1.8 10h2M16.2 10h2M4.2 4.2l1.4 1.4M14.4 14.4l1.4 1.4M4.2 15.8l1.4-1.4M14.4 5.6l1.4-1.4"/></g></svg>';
const SECTIONS = [['/mints', 'Mints'], ['/raffles', 'Raffles'], ['/opportunities', 'Opportunities'], ['/projects', 'Projects'], ['/updates', 'Updates']];
const ADMIN = [['/reviews', 'Review queue', 'Approve or reject submissions'], ['/members', 'Members', 'Access, roles and blocks'], ['/points', 'Points', 'Totals and manual changes'], ['/progress', 'Member usage', 'Who uses which pages']];
const backTo = next => `<input type="hidden" name="next" value="${escape(next)}">`;
// Language menu: a globe with the current language code; the menu holds one button per language.
function languageMenu(next) {
  const current = prefs().lang;
  const options = LANGS.map(code => `<button name="lang" value="${code}" lang="${code}"${code === current ? ' aria-current="true"' : ''}><strong>${LANG_NAMES[code]}</strong><span>${code.toUpperCase()}</span></button>`).join('');
  return `<details class="menu lang-menu"><summary aria-label="${escape(t('Language: {name}', { name: LANG_NAMES[current] }))}" title="${escape(t('Language'))}">${globe}<span class="code">${current.toUpperCase()}</span>${chevron}</summary><div class="dropdown"><form method="post" action="/prefs/lang">${backTo(next)}${options}</form></div></details>`;
}
// Light/dark switch: both buttons are in the page, and the stylesheet shows the one that switches away from the
// scheme in use (the saved choice, or the system setting when nothing is saved).
const themeSwitch = next => `<form class="theme-switch" method="post" action="/prefs/theme">${backTo(next)}<button class="to-dark" name="theme" value="dark" aria-label="${escape(t('Switch to dark mode'))}" title="${escape(t('Dark mode'))}">${moon}</button><button class="to-light" name="theme" value="light" aria-label="${escape(t('Switch to light mode'))}" title="${escape(t('Light mode'))}">${sun}</button></form>`;
function nav({ signedIn = false, admin = false, realAdmin = false, viewAsMember = false, path = '', next = path || '/' } = {}) {
  const current = href => href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`);
  const a = (href, label, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${href}"${current(href) ? ' aria-current="page"' : ''}>${label}</a>`;
  const brand = '<a class="brand" href="/">THREELABX</a>';
  const prefsControls = languageMenu(next) + themeSwitch(next);
  if (!signedIn) return `<header class="site-header"><div class="bar">${brand}<div class="account">${prefsControls}<a class="cta" href="/login"><span class="long">${t('Log in with Discord')}</span><span class="short">${t('Log in')}</span></a></div></div></header>`;
  const inAdmin = ADMIN.some(([href]) => current(href));
  const adminMenu = admin ? `<details class="menu"><summary${inAdmin ? ' class="here"' : ''}>${t('Admin')} ${chevron}</summary><div class="dropdown">${ADMIN.map(([href, label, note]) => `<a href="${href}"${current(href) ? ' aria-current="page"' : ''}><strong>${t(label)}</strong><span>${t(note)}</span></a>`).join('')}</div></details>` : '';
  // View as member: a real admin can hide their own admin access for the rest of the session (see app.mjs).
  const viewAs = realAdmin ? `<form class="view-as" method="post" action="/admin/view-as">${backTo(next)}<input type="hidden" name="on" value="${viewAsMember ? '0' : '1'}"><button>${viewAsMember ? t('Back to admin view') : t('View as member')}</button></form>` : '';
  const logout = `<form class="logout" method="post" action="/logout"><button>${t('Log out')}</button></form>`;
  const mobile = `<details class="mobile-menu"><summary aria-label="${escape(t('Menu'))}">${burger}</summary><div class="sheet"><nav aria-label="${escape(t('Sections (menu)'))}">${[['/', 'Home'], ...SECTIONS, ['/submissions/new', 'Submit an opportunity']].map(([h, l]) => a(h, t(l))).join('')}${admin ? `<p class="group">${t('Admin')}</p>${ADMIN.map(([h, l]) => a(h, t(l))).join('')}` : ''}${viewAs}</nav>${logout}</div></details>`;
  return `<header class="site-header"><div class="bar">${brand}<nav class="sections" aria-label="${escape(t('Sections'))}">${SECTIONS.map(([h, l]) => a(h, t(l))).join('')}${adminMenu}</nav><div class="account">${prefsControls}${viewAs}${a('/submissions/new', t('Submit'), 'quiet')}${logout}<a class="cta" href="/mine"${current('/mine') ? ' aria-current="page"' : ''}><span class="long">${t('Foto Profile Discord')}</span><span class="short">${t('Profile')}</span></a>${mobile}</div></div></header>`;
}

// Bar colour for phone browsers: follows the saved scheme, or the system setting when nothing is saved.
const BAR = { light: '#ffffff', dark: '#1a2126' };
const themeColor = theme => theme ? `<meta name="theme-color" content="${BAR[theme]}">` : `<meta name="theme-color" content="${BAR.light}" media="(prefers-color-scheme: light)"><meta name="theme-color" content="${BAR.dark}" media="(prefers-color-scheme: dark)">`;

// heading defaults to the page title; the title always ends in "· THREELABX" in the browser tab.
// viewer.next is where the language and theme forms send the visitor back to (defaults to viewer.path).
export const page = (title, body, viewer = {}) => { const { lang, theme } = prefs(); return `<!doctype html><html lang="${lang}"${theme ? ` data-theme="${theme}"` : ''}><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title === 'THREELABX' ? title : `${escape(title)} · THREELABX`}</title>${themeColor(theme)}<link rel="preload" href="/fonts/schibsted-grotesk.woff2" as="font" type="font/woff2" crossorigin><style>${themeCss}</style><body>${nav(viewer)}<main><h1>${escape(viewer.heading || title)}</h1>${body}</main><script src="/tz.js" defer></script></html>`; };

// Shared pieces for lists. Values given to facts() must already be escaped (some hold links).
export const rows = (items, empty) => items.length ? `<ul class="rows">${items.join('')}</ul>` : `<p class="empty">${empty}</p>`;
export const facts = (pairs, large = false) => { const shown = pairs.filter(([, v]) => v !== '' && v != null && v !== false); return shown.length ? `<dl class="facts${large ? ' large' : ''}">${shown.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''; };
export const stateTag = (text, tone = '') => `<span class="state${tone ? ` ${tone}` : ''}">${escape(text)}</span>`;
export const sectionHead = (title, href, label) => `<div class="section-head"><h2>${title}</h2>${href ? `<a href="${href}">${label}</a>` : ''}</div>`;

const font = readFileSync(new URL('../public/fonts/schibsted-grotesk.woff2', import.meta.url));
export const sendFont = res => { res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' }); res.end(font); };

// Form controls that can be pre-filled (for edit forms).
export const input = (name, label, { type = 'text', required = false, value = '', hint = '' } = {}) => `<label>${label}${hint ? ` <small>${escape(hint)}</small>` : ''}<input name="${name}" type="${type}" value="${escape(value)}"${required ? ' required' : ''}></label>`;
export const textarea = (name, label, value = '') => `<label>${label}<textarea name="${name}">${escape(value)}</textarea></label>`;
// Option values stay as stored (English); the visible text is translated.
export const select = (name, label, options, value = '') => `<label>${label}<select name="${name}">${options.map(o => `<option value="${escape(o)}"${o === value ? ' selected' : ''}>${escape(t(o))}</option>`).join('')}</select></label>`;
export const checkbox = (name, label, checked = false) => `<label><input type="checkbox" name="${name}" value="1" style="display:inline;width:auto;min-height:0;margin-right:8px"${checked ? ' checked' : ''}>${label}</label>`;
export const paragraphs = text => String(text ?? '').split(/\n{2,}/).map(p => p.trim()).filter(Boolean).map(p => `<p>${escape(p).replace(/\n/g, '<br>')}</p>`).join('');
export const externalLink = (url, label) => validUrl(url) ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>` : '';
export const sendFile = (res, { type, filename, body }) => { res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(body); };
