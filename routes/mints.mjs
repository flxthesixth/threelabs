import { escape, validUrl, form, input, textarea, select, paragraphs, externalLink, send, sendFile, redirect, rows, facts, stateTag } from '../lib/http.mjs';
import { audit, projectId } from '../lib/db.mjs';
import { parseWita, toWitaInput, formatWita, timeWita, when } from '../lib/time.mjs';
import { icsEvent } from '../lib/ics.mjs';
import { followControl } from '../lib/watchlist.mjs';
import { t } from '../lib/i18n.mjs';

export const PHASES = ['GTD', 'WL', 'FCFS', 'Public', 'Other'];

export function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS mints(id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), phase TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL DEFAULT '', price TEXT NOT NULL DEFAULT '', supply TEXT NOT NULL DEFAULT '', chain TEXT NOT NULL DEFAULT '', mint_url TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','cancelled')), created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS mints_starts ON mints(starts_at);`);
}

const SELECT = 'SELECT m.*, p.name project, p.chain project_chain FROM mints m JOIN projects p ON p.id=m.project_id';
// A mint stays on the schedule until it ends; one without an end time stays for 24 hours after it starts.
const ACTIVE = "(m.ends_at >= ? OR (m.ends_at = '' AND m.starts_at >= ?))";
const dayBefore = now => new Date(Date.parse(now) - 86400000).toISOString();
export const upcomingMints = (db, limit = 5, now = new Date().toISOString()) => db.prepare(`${SELECT} WHERE m.status='scheduled' AND ${ACTIVE} ORDER BY m.starts_at LIMIT ?`).all(now, dayBefore(now), limit);

function state(x, now = new Date().toISOString()) {
  if (x.status === 'cancelled') return 'Cancelled';
  if (x.starts_at > now) return 'Upcoming';
  if (x.ends_at) return now < x.ends_at ? 'Live now' : 'Ended';
  return 'Started';
}

const TONE = { 'Live now': 'live', Started: 'live', Cancelled: 'off', Ended: 'done' };
// state() returns the English label (also used for the tone); the tag shows it in the visitor's language.
const stateOf = x => { const text = state(x); return stateTag(t(text), TONE[text]); };
const chainOf = x => x.chain || x.project_chain;

// One row of the schedule: the start date carries the row; the end time, price, supply and chain sit beside it.
export const mintCard = x => `<li class="row">${when(x.starts_at)}<div><h3><a href="/mints/${x.id}">${escape(x.project)}</a> <span class="tag">${escape(t(x.phase))}</span></h3><p class="meta">${stateOf(x)}${x.ends_at ? `, ${t('ends {when}', { when: toWitaInput(x.ends_at).slice(0, 10) === toWitaInput(x.starts_at).slice(0, 10) ? timeWita(x.ends_at) : formatWita(x.ends_at) })}` : ''}</p>${facts([[t('Price'), escape(x.price)], [t('Supply'), escape(x.supply)], [t('Chain'), escape(chainOf(x))]])}</div></li>`;

const mintFields = (x = {}) => input('project', t('Project'), { required: true, value: x.project }) + select('phase', t('Phase'), PHASES, x.phase || 'WL') + input('starts', t('Starts (WITA)'), { type: 'datetime-local', required: true, value: toWitaInput(x.starts_at) }) + input('ends', t('Ends (WITA, optional)'), { type: 'datetime-local', value: toWitaInput(x.ends_at) }) + input('price', t('Price'), { value: x.price, hint: t('e.g. 0.01 ETH or Free') }) + input('supply', t('Supply'), { value: x.supply }) + input('chain', t('Chain'), { value: x.chain }) + input('mint_url', t('Mint page URL'), { type: 'url', value: x.mint_url }) + textarea('notes', t('Notes'), x.notes);

function parseMint(d) {
  const starts = parseWita(d.starts), ends = d.ends ? parseWita(d.ends) : '';
  const project = (d.project || '').trim();
  const short = k => (d[k] || '').trim().length <= 40;
  if (!project || project.length > 100 || !PHASES.includes(d.phase) || !starts || ends === null || (ends && ends <= starts) || !short('price') || !short('supply') || !short('chain') || (d.mint_url && !validUrl(d.mint_url)) || (d.notes || '').length > 2000) return null;
  return { project, phase: d.phase, starts, ends, price: (d.price || '').trim(), supply: (d.supply || '').trim(), chain: (d.chain || '').trim(), mint_url: d.mint_url || '', notes: d.notes || '' };
}

export async function handle({ res, url, path, post, data, user, admin, db, view, origin }) {
  if (path === '/mints' && !post) {
    const past = url.searchParams.get('past') === '1', now = new Date().toISOString();
    const list = past ? db.prepare(`${SELECT} WHERE m.status='cancelled' OR NOT ${ACTIVE} ORDER BY m.starts_at DESC LIMIT 100`).all(now, dayBefore(now)) : upcomingMints(db, 200, now);
    const toggle = past ? `<p><a href="/mints">${t('Back to upcoming mints')}</a></p>` : `<p>${t('Times are WITA (UTC+8).')} <a href="/mints?past=1">${t('Past mints')}</a></p>`;
    const add = admin && !past ? `<h2>${t('Add mint')}</h2>` + form('/mints', mintFields(), t('Add mint')) : '';
    send(res, 200, view(past ? t('Past mints') : t('Mint schedule'), toggle + rows(list.map(x => mintCard(x)), t('No mints scheduled.')) + add)); return true;
  }
  if (path === '/mints' && post) {
    if (!admin) return send(res, 403, view(t('Forbidden'), '')), true;
    const x = parseMint(data); if (!x) return send(res, 400, view(t('Invalid mint'), `<p>${t('Check the project, phase, times (end after start), and URL.')}</p>`)), true;
    const created = db.prepare('INSERT INTO mints(project_id,phase,starts_at,ends_at,price,supply,chain,mint_url,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)').run(projectId(db, x.project), x.phase, x.starts, x.ends, x.price, x.supply, x.chain, x.mint_url, x.notes, user);
    audit(db, user, 'mint_create', `mint:${created.lastInsertRowid}`);
    redirect(res, `/mints/${created.lastInsertRowid}`); return true;
  }
  let m = path.match(/^\/mints\/(\d+)\.ics$/);
  if (m && !post) {
    const x = db.prepare(`${SELECT} WHERE m.id=?`).get(Number(m[1])); if (!x || x.status === 'cancelled') return send(res, 404, view(t('Not found'), '')), true;
    sendFile(res, { type: 'text/calendar', filename: `mint-${x.id}.ics`, body: icsEvent({ uid: `mint-${x.id}@${new URL(origin).hostname}`, start: x.starts_at, end: x.ends_at, title: t('{project} {phase} mint', { project: x.project, phase: t(x.phase) }), description: [x.price && t('Price: {price}', { price: x.price }), x.supply && t('Supply: {supply}', { supply: x.supply }), x.notes].filter(Boolean).join('\n'), url: `${origin}/mints/${x.id}` }) });
    return true;
  }
  m = path.match(/^\/mints\/(\d+)$/);
  if (m && !post) {
    const x = db.prepare(`${SELECT} WHERE m.id=?`).get(Number(m[1])); if (!x) return send(res, 404, view(t('Not found'), '')), true;
    const adminForms = admin ? `<h2>${t('Edit')}</h2>` + form(`/mints/${x.id}`, mintFields(x), t('Save mint')) + (x.status === 'cancelled' ? '' : form(`/mints/${x.id}/cancel`, '', t('Cancel this mint'))) : '';
    const actions = [x.mint_url && x.status !== 'cancelled' ? externalLink(x.mint_url, t('Open mint page')).replace('<a ', '<a class="button" ') : '', x.status === 'cancelled' ? '' : `<a class="button secondary" href="/mints/${x.id}.ics">${t('Add to calendar')}</a>`].filter(Boolean).join('');
    // The page title is plain text (page() escapes it), so the names go in unescaped here.
    send(res, 200, view(t('{project} {phase} mint', { project: x.project, phase: t(x.phase) }), `<p class="meta">${stateOf(x)}</p>${facts([[t('Starts'), formatWita(x.starts_at)], [t('Ends'), x.ends_at ? formatWita(x.ends_at) : ''], [t('Price'), escape(x.price)], [t('Supply'), escape(x.supply)], [t('Chain'), escape(chainOf(x))]], true)}${actions ? `<div class="actions">${actions}</div>` : ''}${paragraphs(x.notes)}<p><a href="/projects/${x.project_id}">${t('About {project}', { project: escape(x.project) })}</a></p>${followControl(db, user, { id: x.project_id, name: x.project }, `/mints/${x.id}`)}<p class="fine">${t("Always check the mint link against the project's official accounts before connecting a wallet.")}</p>${adminForms}`));
    return true;
  }
  if (m && post) {
    if (!admin) return send(res, 403, view(t('Forbidden'), '')), true;
    const id = Number(m[1]); if (!db.prepare('SELECT 1 FROM mints WHERE id=?').get(id)) return send(res, 404, view(t('Not found'), '')), true;
    const x = parseMint(data); if (!x) return send(res, 400, view(t('Invalid mint'), `<p>${t('Check the project, phase, times (end after start), and URL.')}</p>`)), true;
    db.prepare("UPDATE mints SET project_id=?,phase=?,starts_at=?,ends_at=?,price=?,supply=?,chain=?,mint_url=?,notes=?,status='scheduled' WHERE id=?").run(projectId(db, x.project), x.phase, x.starts, x.ends, x.price, x.supply, x.chain, x.mint_url, x.notes, id);
    audit(db, user, 'mint_update', `mint:${id}`);
    redirect(res, `/mints/${id}`); return true;
  }
  m = path.match(/^\/mints\/(\d+)\/cancel$/);
  if (m && post) {
    if (!admin) return send(res, 403, view(t('Forbidden'), '')), true;
    const id = Number(m[1]); if (!db.prepare('SELECT 1 FROM mints WHERE id=?').get(id)) return send(res, 404, view(t('Not found'), '')), true;
    db.prepare("UPDATE mints SET status='cancelled' WHERE id=?").run(id);
    audit(db, user, 'mint_cancel', `mint:${id}`);
    redirect(res, `/mints/${id}`); return true;
  }
  return false;
}
