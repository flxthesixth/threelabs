// Activity points. Every change is one row in a ledger, so a member's total is the sum of their rows and the
// history shows why it changed. Rows with a `ref` (for example "submission:12") are added at most once.
import { t } from './i18n.mjs';
import { escape } from './http.mjs';

export const DEFAULT_SUBMISSION_POINTS = 10;

export function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS points(id INTEGER PRIMARY KEY, member_id TEXT NOT NULL, amount INTEGER NOT NULL, reason TEXT NOT NULL, ref TEXT UNIQUE, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS points_member ON points(member_id);`);
}

export const award = (db, { memberId, amount, reason, ref = null, by }) =>
  db.prepare('INSERT INTO points(member_id,amount,reason,ref,created_by) VALUES(?,?,?,?,?) ON CONFLICT(ref) DO NOTHING').run(memberId, amount, reason, ref, by).changes === 1;

// Reasons are stored in English. The automatic one ("Approved opportunity: <title>") is shown in the visitor's language;
// reasons an admin typed are shown as typed. Returns HTML-escaped text.
export const reasonText = reason => { const m = /^Approved opportunity: ([\s\S]*)$/.exec(reason || ''); return m ? t('Approved opportunity: {title}', { title: escape(m[1]) }) : escape(reason); };
export const total = (db, memberId) => db.prepare('SELECT COALESCE(SUM(amount),0) total FROM points WHERE member_id=?').get(memberId).total;

export const history = (db, memberId, limit = 20) => db.prepare('SELECT amount, reason, created_at FROM points WHERE member_id=? ORDER BY id DESC LIMIT ?').all(memberId, limit);

export function memberRoles(db, memberId) {
  try { const roles = JSON.parse(db.prepare('SELECT roles FROM members WHERE id=?').get(memberId)?.roles || '[]'); return Array.isArray(roles) ? roles : []; } catch { return []; }
}

// What a raffle asks of an entrant, as plain text for the raffle page.
export function requirementText(r) {
  const parts = [];
  if (r.min_points > 0) parts.push(t('at least {n} points', { n: r.min_points }));
  if (r.role_id) parts.push(r.role_name ? t('the "{name}" role', { name: r.role_name }) : t('the Discord role {id} role', { id: r.role_id }));
  return parts.join(t(' and '));
}

// Returns the list of requirements the member does not meet (empty = eligible).
export function missingRequirements(db, r, memberId) {
  const missing = [];
  if (r.min_points > 0) { const have = total(db, memberId); if (have < r.min_points) missing.push(t('You have {have} of the {need} points needed.', { have, need: r.min_points })); }
  if (r.role_id && !memberRoles(db, memberId).includes(r.role_id)) missing.push(`${r.role_name ? t('You need the "{name}" Discord role.', { name: r.role_name }) : t('You need the required Discord role.')} ${t('Roles are read when you log in, so log out and back in after you get it.')}`);
  return missing;
}
