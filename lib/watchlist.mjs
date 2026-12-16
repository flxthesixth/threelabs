// Mint watchlist: members follow projects and get a Discord direct message before each mint of those projects
// (sent by reminders.mjs with the site's bot, see sendWatchlistDms there).
import { escape } from './http.mjs';
import { t } from './i18n.mjs';

export function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS watchlist(member_id TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(member_id, project_id));
CREATE INDEX IF NOT EXISTS watchlist_project ON watchlist(project_id);
CREATE TABLE IF NOT EXISTS dm_log(member_id TEXT NOT NULL, mint_id INTEGER NOT NULL, at TEXT NOT NULL, slot TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('sent','refused')), sent_at TEXT NOT NULL, PRIMARY KEY(member_id, mint_id, at, slot));
CREATE TABLE IF NOT EXISTS dm_channels(member_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL);`);
}

export const follows = (db, memberId, projectId) => Boolean(db.prepare('SELECT 1 FROM watchlist WHERE member_id=? AND project_id=?').get(memberId, projectId));
export const followedIds = (db, memberId) => new Set(db.prepare('SELECT project_id FROM watchlist WHERE member_id=?').all(memberId).map(x => x.project_id));

// A Follow / Following button for one project. `next` is where to come back to (a project or mint page).
export function followControl(db, memberId, project, next) {
  const on = follows(db, memberId, project.id);
  const fields = `<input type="hidden" name="project_id" value="${Number(project.id)}"><input type="hidden" name="next" value="${escape(next)}">`;
  return `<form method="post" action="/watchlist/${on ? 'unfollow' : 'follow'}" class="follow${on ? ' quiet' : ''}">${fields}<button>${on ? t('Unfollow {name}', { name: escape(project.name) }) : t('Follow {name}', { name: escape(project.name) })}</button></form>`
    + `<p class="fine">${on ? t('You get a Discord DM 24 hours and 1 hour before each of its mints.') : t('Follow to get a Discord DM 24 hours and 1 hour before each of its mints.')} <a href="/watchlist">${t('Your watchlist')}</a></p>`;
}
