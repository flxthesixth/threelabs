import { readFileSync } from 'node:fs';

const theme = readFileSync(new URL('../retro.css', import.meta.url), 'utf8');

export const escape = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const validUrl = x => { try { const u = new URL(x); return u.protocol === 'https:' && Boolean(u.hostname) && !u.username && !u.password && x.length <= 500; } catch { return false; } };
export const validDeadline = x => !x || /^\d{4}-\d\d-\d\d$/.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`)) && new Date(`${x}T00:00:00Z`).toISOString().slice(0, 10) === x;
export const onHost = (url, hosts) => !url || validUrl(url) && hosts.includes(new URL(url).hostname.toLowerCase());
export const link = x => validUrl(x) ? `<a href="${escape(x)}" target="_blank" rel="noopener noreferrer">Source</a>` : '';
export const field = (name, label, type = 'text', required = false) => `<label>${label}<input name="${name}" type="${type}" ${required ? 'required' : ''}></label>`;
export const form = (action, fields, button = 'Save') => `<form method="post" action="${action}">${fields}<button>${button}</button></form>`;
export const redirect = (res, target) => { res.writeHead(303, { Location: target }); res.end(); };
export const send = (res, status, html) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" }); res.end(html); };

// Navigation depends on who is looking: visitors see Login, members see member pages, admins also see admin pages.
function nav({ signedIn = false, admin = false } = {}) {
  const links = [['/', 'Home']];
  if (!signedIn) links.push(['/login', 'Login']);
  else {
    links.push(['/opportunities', 'Opportunities'], ['/submissions/new', 'Submit'], ['/mine', 'My submissions'], ['/projects', 'Projects']);
    if (admin) links.push(['/reviews', 'Review'], ['/members', 'Members'], ['/progress', 'Member usage']);
  }
  const logout = signedIn ? '<form method="post" action="/logout" style="margin:0;padding:0;background:none"><button>Logout</button></form>' : '';
  return `<nav>${links.map(([href, label]) => `<a href="${href}">${label}</a>`).join('')}${logout}</nav>`;
}

export const page = (title, body, viewer) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · ThreeLabs</title><meta name="theme-color" content="#0d0b08"><style>${theme}</style><body class="three-editorial${title === 'ThreeLabs' ? ' three-home' : ''}"><main>${nav(viewer)}<h1>${escape(title)}</h1>${body}</main></html>`;
