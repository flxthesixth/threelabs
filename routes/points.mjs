import { escape, form, input, send, redirect } from '../lib/http.mjs';
import { audit } from '../lib/db.mjs';
import { schema as pointsSchema, award } from '../lib/points.mjs';
import { snowflake } from '../lib/discord.mjs';

export const schema = pointsSchema;

// Admin page: every member's total, manual adjustments with a reason, and the latest ledger rows.
export async function handle({ res, path, post, data, user, admin, db, view }) {
  if (path !== '/points') return false;
  if (!admin) return send(res, 403, view('Forbidden', '')), true;
  if (post) {
    const amount = Number(data.amount), reason = (data.reason || '').trim(), memberId = (data.member || '').trim();
    const exists = snowflake(memberId) && db.prepare('SELECT 1 FROM members WHERE id=?').get(memberId);
    if (!exists || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 100000 || !reason || reason.length > 200) return send(res, 400, view('Invalid points change', '<p>Use the Discord ID of a member, a whole number other than 0 (negative to take points away), and a reason.</p><p><a href="/points">Back</a></p>')), true;
    award(db, { memberId, amount, reason, by: user });
    audit(db, user, 'points_adjust', `${memberId}:${amount}`);
    redirect(res, '/points'); return true;
  }
  const totals = db.prepare('SELECT m.id, m.username, COALESCE(SUM(p.amount),0) total FROM members m LEFT JOIN points p ON p.member_id=m.id WHERE m.blocked=0 GROUP BY m.id ORDER BY total DESC, m.username, m.id').all();
  const recent = db.prepare('SELECT p.*, m.username FROM points p LEFT JOIN members m ON m.id=p.member_id ORDER BY p.id DESC LIMIT 30').all();
  const name = x => escape(x.username || x.id);
  send(res, 200, view('Points', '<p>Members get points automatically when an opportunity they submitted is approved. Use this form for anything else, such as hosting an event; enter a negative number to take points away.</p>'
    + form('/points', input('member', 'Member Discord ID', { required: true }) + input('amount', 'Points', { type: 'number', required: true }) + input('reason', 'Reason', { required: true, hint: 'shown to the member' }), 'Save points')
    + '<h2>Totals</h2>' + (totals.length ? `<div class="table-wrap"><table><thead><tr><th>Member</th><th>Discord ID</th><th class="num">Points</th></tr></thead><tbody>${totals.map(x => `<tr><td>${name(x)}</td><td>${escape(x.id)}</td><td class="num">${x.total}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No members yet.</p>')
    + '<h2>Latest changes</h2>' + (recent.length ? `<div class="table-wrap"><table><thead><tr><th>When (UTC)</th><th>Member</th><th>Reason</th><th class="num">Points</th></tr></thead><tbody>${recent.map(x => `<tr><td>${escape(x.created_at)}</td><td>${escape(x.username || x.member_id)}</td><td>${escape(x.reason)}</td><td class="num ${x.amount > 0 ? 'plus' : 'minus'}">${x.amount > 0 ? '+' : ''}${x.amount}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No points given yet.</p>')));
  return true;
}
