import { escape, validUrl, link, field, form, input, textarea, select, paragraphs, externalLink, send, redirect, rows, facts, stateTag } from '../lib/http.mjs';
import { addColumns, audit } from '../lib/db.mjs';
import { formatWita, when, dateWita } from '../lib/time.mjs';
import { upcomingMints, mintCard } from './mints.mjs';
import { followControl } from '../lib/watchlist.mjs';
import { t } from '../lib/i18n.mjs';

const RISK = ['needs review', 'verified', 'high risk'];
const STATUS_TONE = { 'high risk': 'off' };
const optionalUrl = x => !x || validUrl(x);

export function schema(db) {
  addColumns(db, 'projects', { description: "TEXT NOT NULL DEFAULT ''", chain: "TEXT NOT NULL DEFAULT ''", website_url: "TEXT NOT NULL DEFAULT ''", discord_url: "TEXT NOT NULL DEFAULT ''" });
  db.exec(`CREATE TABLE IF NOT EXISTS project_updates(id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', author TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
}

export const latestUpdates = (db, limit = 5) => db.prepare('SELECT u.*, p.name project FROM project_updates u JOIN projects p ON p.id=u.project_id ORDER BY u.id DESC LIMIT ?').all(limit);

export const updateCard = (u, admin = false) => `<article class="note"><h3>${escape(u.title)}</h3><p class="meta"><a href="/projects/${u.project_id}">${escape(u.project)}</a>, ${escape(dateWita(u.created_at))}${u.link ? `. ${externalLink(u.link, t('Read more'))}` : ''}</p>${paragraphs(u.body)}${admin ? form(`/updates/${u.id}/delete`, '', t('Delete update')).replace('<form ', '<form class="quiet" ') : ''}</article>`;

const infoFields = (x = {}) => textarea('description', t('Description'), x.description) + input('chain', t('Chain'), { value: x.chain }) + input('website_url', t('Website URL'), { type: 'url', value: x.website_url }) + input('x_url', t('X account URL'), { type: 'url', value: x.x_url }) + input('discord_url', t('Discord invite URL'), { type: 'url', value: x.discord_url });
const validInfo = d => (d.description || '').length <= 3000 && (d.chain || '').length <= 40 && optionalUrl(d.website_url) && optionalUrl(d.x_url) && optionalUrl(d.discord_url);

export async function handle({ req, res, url, path, post, data, user, admin, db, view }) {
  if (path === '/projects' && !post) {
    const q = (url.searchParams.get('q') || '').slice(0, 100), status = url.searchParams.get('status') || '';
    const list = db.prepare(`SELECT * FROM projects WHERE (name LIKE ? OR x_url LIKE ?) AND (?='' OR status=?) ORDER BY name`).all(`%${q}%`, `%${q}%`, status, status);
    const add = admin ? form('/projects', field('name', t('New project name'), 'text', true) + infoFields(), t('Add project')) : '';
    const statusOptions = RISK.map(r => `<option value="${r}"${r === status ? ' selected' : ''}>${t(r)}</option>`).join('');
    send(res, 200, view(t('Projects'), `<form method="get" action="/projects"><label>${t('Project / X account')}<input name="q" value="${escape(q)}"></label><label>${t('Status')}<select name="status"><option value="">${t('All')}</option>${statusOptions}</select></label><button>${t('Filter')}</button></form>` + rows(list.map(x => `<li class="row plain"><div><h3><a href="/projects/${x.id}">${escape(x.name)}</a></h3><p class="meta">${stateTag(t(x.status), STATUS_TONE[x.status])}${x.chain ? `, ${escape(x.chain)}` : ''}${x.x_url ? `. ${externalLink(x.x_url, t('X account'))}` : ''}</p></div></li>`), t('No matching projects.')) + add));
    return true;
  }
  if (path === '/projects' && post) {
    if (!admin) return send(res, 403, view(t('Forbidden'), '')), true;
    const name = (data.name || '').trim();
    if (!name || name.length > 100 || !validInfo(data)) return send(res, 400, view(t('Invalid project'), `<p>${t('Check the name and URLs.')}</p>`)), true;
    if (db.prepare('SELECT 1 FROM projects WHERE name=?').get(name)) return send(res, 409, view(t('Project exists'), `<p>${t('{name} is already listed.', { name: escape(name) })}</p>`)), true;
    const created = db.prepare('INSERT INTO projects(name,description,chain,website_url,x_url,discord_url) VALUES(?,?,?,?,?,?)').run(name, data.description || '', (data.chain || '').trim(), data.website_url || '', data.x_url || '', data.discord_url || '');
    audit(db, user, 'project_create', `project:${created.lastInsertRowid}`);
    redirect(res, `/projects/${created.lastInsertRowid}`); return true;
  }
  if (path === '/updates' && !post) {
    send(res, 200, view(t('Updates'), latestUpdates(db, 50).map(u => updateCard(u)).join('') || `<p class="empty">${t('No updates yet.')}</p>`)); return true;
  }
  let m = path.match(/^\/projects\/(\d+)$/);
  if (m && !post) {
    const x = db.prepare('SELECT * FROM projects WHERE id=?').get(Number(m[1])); if (!x) return send(res, 404, view(t('Not found'), '')), true;
    const evidence = db.prepare('SELECT * FROM evidence WHERE project_id=? ORDER BY id DESC').all(x.id);
    const updates = db.prepare("SELECT u.*, ? project FROM project_updates u WHERE project_id=? ORDER BY id DESC").all(x.name, x.id);
    const mints = upcomingMints(db, 50).filter(i => i.project_id === x.id);
    const links = [externalLink(x.website_url, t('Website')), externalLink(x.x_url, 'X'), externalLink(x.discord_url, 'Discord')].filter(Boolean).map(a => a.replace('<a ', '<a class="button secondary" ')).join('');
    const adminForms = admin ? `<h2>${t('Admin')}</h2>` + form(`/projects/${x.id}/updates`, input('title', t('Update title'), { required: true }) + textarea('body', t('Update text')) + input('link', t('Link (optional)'), { type: 'url' }), t('Post update')) + form(`/projects/${x.id}/info`, infoFields(x), t('Save project info')) + form(`/projects/${x.id}`, select('status', t('Status'), RISK, x.status) + field('source', t('Evidence URL'), 'url', true) + field('note', t('Reason'), 'text', true) + field('x_url', t('X account URL'), 'url'), t('Record review')) : '';
    send(res, 200, view(x.name, `<p class="meta">${stateTag(t(x.status), STATUS_TONE[x.status])}, ${t('checked {date}', { date: escape(dateWita(x.checked_at)) })}</p>${facts([[t('Chain'), escape(x.chain)]])}${paragraphs(x.description)}${escape(x.notes) ? `<p>${escape(x.notes)}</p>` : ''}${links ? `<div class="actions">${links}</div>` : ''}${followControl(db, user, x, `/projects/${x.id}`)}${mints.length ? `<h2>${t('Upcoming mints')}</h2>` + rows(mints.map(i => mintCard(i)), '') : ''}<h2>${t('Updates')}</h2>${updates.map(u => updateCard(u, admin)).join('') || `<p class="empty">${t('No updates yet.')}</p>`}<h2>${t('Evidence history')}</h2>${evidence.length ? `<div class="table-wrap"><table><thead><tr><th>${t('Checked (UTC)')}</th><th>${t('Note')}</th><th>${t('Source')}</th></tr></thead><tbody>${evidence.map(e => `<tr><td>${escape(e.checked_at)}</td><td>${escape(e.note)}</td><td>${link(e.source)}</td></tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('No evidence recorded yet.')}</p>`}${adminForms}`));
    return true;
  }
  if (m && post) {
    if (!admin) return send(res, 403, view(t('Forbidden'), '')), true;
    const x = db.prepare('SELECT id FROM projects WHERE id=?').get(Number(m[1])); if (!x) return send(res, 404, view(t('Not found'), '')), true;
    if (!RISK.includes(data.status) || !validUrl(data.source) || !data.note?.trim() || data.note.length > 500 || (data.x_url && !validUrl(data.x_url))) return send(res, 400, view(t('Invalid review'), '')), true;
    db.exec('BEGIN IMMEDIATE'); try {
      db.prepare(`UPDATE projects SET status=?,notes=?,checked_at=CURRENT_TIMESTAMP,x_url=CASE WHEN ?='' THEN x_url ELSE ? END WHERE id=?`).run(data.status, data.note, data.x_url || '', data.x_url || '', x.id);
      db.prepare('INSERT INTO evidence(project_id,source,note,author) VALUES(?,?,?,?)').run(x.id, data.source, data.note, user);
      audit(db, user, 'project_review', `project:${x.id}`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    redirect(res, `/projects/${x.id}`); return true;
  }
  m = path.match(/^\/projects\/(\d+)\/(info|updates)$/);
  if (m && post) {
    if (!admin) return send(res, 403, view(t('Forbidden'), '')), true;
    const id = Number(m[1]);
    if (!db.prepare('SELECT 1 FROM projects WHERE id=?').get(id)) return send(res, 404, view(t('Not found'), '')), true;
    if (m[2] === 'info') {
      if (!validInfo(data)) return send(res, 400, view(t('Invalid project info'), `<p>${t('Check the URLs and lengths.')}</p>`)), true;
      db.prepare('UPDATE projects SET description=?, chain=?, website_url=?, x_url=?, discord_url=? WHERE id=?').run(data.description || '', (data.chain || '').trim(), data.website_url || '', data.x_url || '', data.discord_url || '', id);
      audit(db, user, 'project_info', `project:${id}`);
    } else {
      const title = (data.title || '').trim();
      if (!title || title.length > 150 || (data.body || '').length > 5000 || !optionalUrl(data.link)) return send(res, 400, view(t('Invalid update'), `<p>${t('Check the title, text and link.')}</p>`)), true;
      const created = db.prepare('INSERT INTO project_updates(project_id,title,body,link,author) VALUES(?,?,?,?,?)').run(id, title, data.body || '', data.link || '', user);
      audit(db, user, 'project_update', `update:${created.lastInsertRowid}`);
    }
    redirect(res, `/projects/${id}`); return true;
  }
  m = path.match(/^\/updates\/(\d+)\/delete$/);
  if (m && post) {
    if (!admin) return send(res, 403, view(t('Forbidden'), '')), true;
    const u = db.prepare('SELECT project_id FROM project_updates WHERE id=?').get(Number(m[1])); if (!u) return send(res, 404, view(t('Not found'), '')), true;
    db.prepare('DELETE FROM project_updates WHERE id=?').run(Number(m[1]));
    audit(db, user, 'update_delete', `update:${m[1]}`);
    redirect(res, `/projects/${u.project_id}`); return true;
  }
  return false;
}
