import { readFileSync } from 'node:fs';

const theme = readFileSync(new URL('../theme.css', import.meta.url), 'utf8');

export const escape = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const validUrl = x => { try { const u = new URL(x); return u.protocol === 'https:' && Boolean(u.hostname) && !u.username && !u.password && x.length <= 500; } catch { return false; } };
export const validDeadline = x => !x || /^\d{4}-\d\d-\d\d$/.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`)) && new Date(`${x}T00:00:00Z`).toISOString().slice(0, 10) === x;
export const onHost = (url, hosts) => !url || validUrl(url) && hosts.includes(new URL(url).hostname.toLowerCase());
export const link = x => validUrl(x) ? `<a href="${escape(x)}" target="_blank" rel="noopener noreferrer">Source</a>` : '';
export const field = (name, label, type = 'text', required = false) => `<label>${label}<input name="${name}" type="${type}" ${required ? 'required' : ''}></label>`;
export const form = (action, fields, button = 'Save') => `<form method="post" action="${action}">${fields}<button>${button}</button></form>`;
export const redirect = (res, target) => { res.writeHead(303, { Location: target }); res.end(); };
// Pages run no scripts, except pages sent with { scripts: true }, which may load scripts served by this site (the wallet page).
export const send = (res, status, html, { scripts = false } = {}) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; font-src 'self';${scripts ? " script-src 'self';" : ''} form-action 'self'; base-uri 'none'; frame-ancestors 'none'` }); res.end(html); };

// Navigation depends on who is looking: visitors see the log-in button, members see member pages, admins also get an Admin menu.
// One row: name on the left, sections beside it, account actions on the right. Below 1060px the sections fold into a Menu
// built on <details>, so it opens without scripts. The page being viewed (or its section) is marked with aria-current.
const chevron = '<svg class="chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const burger = '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const SECTIONS = [['/mints', 'Mints'], ['/raffles', 'Raffles'], ['/opportunities', 'Opportunities'], ['/projects', 'Projects'], ['/updates', 'Updates']];
const ADMIN = [['/reviews', 'Review queue', 'Approve or reject submissions'], ['/members', 'Members', 'Access, roles and blocks'], ['/points', 'Points', 'Totals and manual changes'], ['/progress', 'Member usage', 'Who uses which pages']];
function nav({ signedIn = false, admin = false, path = '' } = {}) {
  const current = href => href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`);
  const a = (href, label, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${href}"${current(href) ? ' aria-current="page"' : ''}>${label}</a>`;
  const brand = '<a class="brand" href="/">ThreeLabs</a>';
  if (!signedIn) return `<header class="site-header"><div class="bar">${brand}<div class="account"><a class="cta" href="/login">Log in with Discord</a></div></div></header>`;
  const inAdmin = ADMIN.some(([href]) => current(href));
  const adminMenu = admin ? `<details class="menu"><summary${inAdmin ? ' class="here"' : ''}>Admin ${chevron}</summary><div class="dropdown">${ADMIN.map(([href, label, note]) => `<a href="${href}"${current(href) ? ' aria-current="page"' : ''}><strong>${label}</strong><span>${note}</span></a>`).join('')}</div></details>` : '';
  const logout = '<form class="logout" method="post" action="/logout"><button>Log out</button></form>';
  const mobile = `<details class="mobile-menu"><summary aria-label="Menu">${burger}</summary><div class="sheet"><nav aria-label="Sections (menu)">${[['/', 'Home'], ...SECTIONS, ['/submissions/new', 'Submit an opportunity']].map(([h, l]) => a(h, l)).join('')}${admin ? `<p class="group">Admin</p>${ADMIN.map(([h, l]) => a(h, l)).join('')}` : ''}</nav>${logout}</div></details>`;
  return `<header class="site-header"><div class="bar">${brand}<nav class="sections" aria-label="Sections">${SECTIONS.map(([h, l]) => a(h, l)).join('')}${adminMenu}</nav><div class="account">${a('/submissions/new', 'Submit', 'quiet')}${logout}<a class="cta" href="/mine"${current('/mine') ? ' aria-current="page"' : ''}>Mine</a>${mobile}</div></div></header>`;
}

// heading defaults to the page title; the title always ends in "· ThreeLabs" in the browser tab.
export const page = (title, body, viewer = {}) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · ThreeLabs</title><meta name="theme-color" content="#ffffff"><link rel="preload" href="/fonts/schibsted-grotesk.woff2" as="font" type="font/woff2" crossorigin><style>${theme}</style><body>${nav(viewer)}<main><h1>${escape(viewer.heading || title)}</h1>${body}</main></html>`;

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
export const select = (name, label, options, value = '') => `<label>${label}<select name="${name}">${options.map(o => `<option${o === value ? ' selected' : ''}>${escape(o)}</option>`).join('')}</select></label>`;
export const checkbox = (name, label, checked = false) => `<label><input type="checkbox" name="${name}" value="1" style="display:inline;width:auto;min-height:0;margin-right:8px"${checked ? ' checked' : ''}>${label}</label>`;
export const paragraphs = text => String(text ?? '').split(/\n{2,}/).map(p => p.trim()).filter(Boolean).map(p => `<p>${escape(p).replace(/\n/g, '<br>')}</p>`).join('');
export const externalLink = (url, label) => validUrl(url) ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>` : '';
export const sendFile = (res, { type, filename, body }) => { res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(body); };
