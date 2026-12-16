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

// Navigation depends on who is looking: visitors see Login, members see member pages, admins also see admin pages.
// The page being viewed (or the section it belongs to) is marked with aria-current.
function nav({ signedIn = false, admin = false, path = '' } = {}) {
  const links = [['/', 'Home']];
  if (!signedIn) links.push(['/login', 'Login']);
  else {
    links.push(['/mints', 'Mints'], ['/raffles', 'Raffles'], ['/updates', 'Updates'], ['/projects', 'Projects'], ['/opportunities', 'Opportunities'], ['/submissions/new', 'Submit'], ['/mine', 'Mine']);
    if (admin) links.push(['/reviews', 'Review', 'admin'], ['/members', 'Members', 'admin'], ['/points', 'Points', 'admin'], ['/progress', 'Member usage', 'admin']);
  }
  const current = href => href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`);
  const logout = signedIn ? '<form method="post" action="/logout"><button>Log out</button></form>' : '';
  return `<header class="site-header"><div class="bar"><a class="brand" href="/">ThreeLabs</a>${logout}</div><nav aria-label="Sections">${links.map(([href, label, kind]) => `<a href="${href}"${kind ? ` class="${kind}"` : ''}${current(href) ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav></header>`;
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
