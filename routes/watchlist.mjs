import { escape, send, redirect, rows, sectionHead } from '../lib/http.mjs';
import { audit } from '../lib/db.mjs';
import { schema as watchlistSchema } from '../lib/watchlist.mjs';
import { upcomingMints, mintCard } from './mints.mjs';
import { t } from '../lib/i18n.mjs';

export const schema = watchlistSchema;
const safeNext = x => /^\/(projects|mints)\/\d+$/.test(x || '') || x === '/watchlist' ? x : '/watchlist';

// "Watchlist": the projects a member follows and their coming mints. Following is what turns on the DM reminders.
export async function handle({ res, path, post, data, user, db, view }) {
  if (path === '/watchlist' && !post) {
    const followed = db.prepare('SELECT p.id, p.name, p.chain, w.created_at FROM watchlist w JOIN projects p ON p.id=w.project_id WHERE w.member_id=? ORDER BY p.name').all(user);
    const ids = new Set(followed.map(p => p.id));
    const mints = upcomingMints(db, 200).filter(m => ids.has(m.project_id));
    const refused = db.prepare("SELECT 1 FROM dm_log WHERE member_id=? AND status='refused' AND sent_at >= ?").get(user, new Date(Date.now() - 7 * 86400000).toISOString());
    const body = `<p>${t('You get a Discord DM from the THREELABX bot 24 hours and 1 hour before each mint of a project you follow. Follow a project from its page or from one of its mints.')}</p>`
      + (refused ? `<div class="panel"><p>${t('Discord did not deliver a reminder to you this week. To get them, open the threelabx server in Discord, then Privacy Settings, and turn on direct messages from server members.')}</p></div>` : `<p class="fine">${t('The bot can only message you while you are in the threelabx Discord server and allow direct messages from server members there.')}</p>`)
      + `<h2>${t('Projects you follow')}</h2>${rows(followed.map(p => `<li class="row plain"><div><h3><a href="/projects/${p.id}">${escape(p.name)}</a></h3>${p.chain ? `<p class="meta">${escape(p.chain)}</p>` : ''}<form method="post" action="/watchlist/unfollow" class="follow quiet"><input type="hidden" name="project_id" value="${p.id}"><input type="hidden" name="next" value="/watchlist"><button>${t('Unfollow')}</button></form></div></li>`), t('You do not follow any project yet. <a href="/projects">Browse projects</a> or the <a href="/mints">mint schedule</a>.'))}`
      + (followed.length ? `${sectionHead(t('Their next mints'), '/mints', t('Full schedule'))}${rows(mints.map(mintCard), t('None of them has a mint scheduled.'))}` : '');
    send(res, 200, view(t('Watchlist'), body)); return true;
  }
  const m = path.match(/^\/watchlist\/(follow|unfollow)$/);
  if (!m || !post) return false;
  const projectId = Number(data.project_id);
  if (!Number.isInteger(projectId) || !db.prepare('SELECT 1 FROM projects WHERE id=?').get(projectId)) return send(res, 404, view(t('Not found'), '')), true;
  if (m[1] === 'follow') {
    if (db.prepare('INSERT INTO watchlist(member_id,project_id) VALUES(?,?) ON CONFLICT DO NOTHING').run(user, projectId).changes) audit(db, user, 'watch', `project:${projectId}`);
  } else if (db.prepare('DELETE FROM watchlist WHERE member_id=? AND project_id=?').run(user, projectId).changes) audit(db, user, 'unwatch', `project:${projectId}`);
  redirect(res, safeNext(data.next)); return true;
}
