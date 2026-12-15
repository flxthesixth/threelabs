// Activity points. Every change is one row in a ledger, so a member's total is the sum of their rows and the
// history shows why it changed. Rows with a `ref` (for example "submission:12") are added at most once.
export const DEFAULT_SUBMISSION_POINTS = 10;

export function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS points(id INTEGER PRIMARY KEY, member_id TEXT NOT NULL, amount INTEGER NOT NULL, reason TEXT NOT NULL, ref TEXT UNIQUE, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS points_member ON points(member_id);`);
}

export const award = (db, { memberId, amount, reason, ref = null, by }) =>
  db.prepare('INSERT INTO points(member_id,amount,reason,ref,created_by) VALUES(?,?,?,?,?) ON CONFLICT(ref) DO NOTHING').run(memberId, amount, reason, ref, by).changes === 1;

export const total = (db, memberId) => db.prepare('SELECT COALESCE(SUM(amount),0) total FROM points WHERE member_id=?').get(memberId).total;

export const history = (db, memberId, limit = 20) => db.prepare('SELECT amount, reason, created_at FROM points WHERE member_id=? ORDER BY id DESC LIMIT ?').all(memberId, limit);

export function memberRoles(db, memberId) {
  try { const roles = JSON.parse(db.prepare('SELECT roles FROM members WHERE id=?').get(memberId)?.roles || '[]'); return Array.isArray(roles) ? roles : []; } catch { return []; }
}

// What a raffle asks of an entrant, as plain text for the raffle page.
export function requirementText(r) {
  const parts = [];
  if (r.min_points > 0) parts.push(`at least ${r.min_points} points`);
  if (r.role_id) parts.push(`the ${r.role_name ? `"${r.role_name}"` : `Discord role ${r.role_id}`} role`);
  return parts.join(' and ');
}

// Returns the list of requirements the member does not meet (empty = eligible).
export function missingRequirements(db, r, memberId) {
  const missing = [];
  if (r.min_points > 0) { const have = total(db, memberId); if (have < r.min_points) missing.push(`You have ${have} of the ${r.min_points} points needed.`); }
  if (r.role_id && !memberRoles(db, memberId).includes(r.role_id)) missing.push(`You need the ${r.role_name ? `"${r.role_name}"` : 'required'} Discord role. Roles are read when you log in, so log out and back in after you get it.`);
  return missing;
}
