import { escape, send, rows, facts, stateTag, sectionHead } from '../lib/http.mjs';
import { formatWita, when, dateWita } from '../lib/time.mjs';
import { verifiedWallet } from '../lib/wallet.mjs';
import { total, history } from '../lib/points.mjs';
import { upcomingMints, mintCard } from './mints.mjs';
import { phase } from './raffles.mjs';

export function schema() {}
const followedNames = (db, user) => db.prepare('SELECT p.id, p.name FROM watchlist w JOIN projects p ON p.id=w.project_id WHERE w.member_id=? ORDER BY p.name').all(user);

// "Mine": one page with the member's own wallet, points, raffles, wins, the next mints and their submissions.
export async function handle({ res, path, post, user, db, view }) {
  if (path !== '/mine' || post) return false;
  const wallet = verifiedWallet(db, user), points = total(db, user), recent = history(db, user, 10);
  const wins = db.prepare('SELECT r.id, r.title, r.prize, r.drawn_at, w.rank, e.wallet FROM raffle_winners w JOIN raffles r ON r.id=w.raffle_id LEFT JOIN raffle_entries e ON e.raffle_id=w.raffle_id AND e.member_id=w.member_id WHERE w.member_id=? ORDER BY r.drawn_at DESC').all(user);
  const entries = db.prepare("SELECT r.*, e.wallet entry_wallet, e.created_at entered_at FROM raffle_entries e JOIN raffles r ON r.id=e.raffle_id WHERE e.member_id=? ORDER BY (r.status='open') DESC, r.closes_at DESC LIMIT 30").all(user);
  const won = new Set(wins.map(w => w.id));
  const outcome = r => r.status === 'drawn' ? (won.has(r.id) ? stateTag('You won', 'won') : stateTag('Not picked this time', 'done')) : stateTag(phase(r), phase(r) === 'Open' ? 'live' : '');
  const submissions = db.prepare('SELECT title,status,created_at FROM submissions WHERE submitter=? ORDER BY id DESC LIMIT 30').all(user);
  const mints = upcomingMints(db, 5);
  const short = w => `${w.slice(0, 6)}…${w.slice(-4)}`;
  const summary = facts([['Points', String(points)], ['Wallet', wallet ? `<code title="${escape(wallet)}">${escape(short(wallet))}</code>` : 'Not verified'], ['Wins', String(wins.length)]], true);
  const body = summary + `<p class="meta">${wallet ? '<a href="/wallet">Manage wallet</a>' : '<a href="/wallet">Verify a wallet</a> to join raffles that pay out to one.'}</p>`
    + `${wins.length ? '<h2>Wins</h2>' + rows(wins.map(w => `<li class="row">${when(w.drawn_at)}<div><h3><a href="/raffles/${w.id}">${escape(w.title)}</a></h3><p class="meta">${stateTag(`Winner #${w.rank}`, 'won')}</p>${facts([['Prize', escape(w.prize)], ['Wallet', w.wallet ? `<code>${escape(w.wallet)}</code>` : '']])}</div></li>`), '') : ''}`
    + `<h2>My raffles</h2>${rows(entries.map(r => `<li class="row plain"><div><h3><a href="/raffles/${r.id}">${escape(r.title)}</a></h3><p class="meta">${outcome(r)}${r.status === 'open' ? `, closes ${formatWita(r.closes_at)}` : ''}</p></div></li>`), 'You have not joined a raffle yet. <a href="/raffles">See raffles</a>')}`
    + `${sectionHead('Following', '/watchlist', 'Watchlist')}${(f => f.length ? `<p>${f.map(p => `<a href="/projects/${p.id}">${escape(p.name)}</a>`).join(', ')}. You get a Discord DM before each of their mints.</p>` : '<p class="empty">You follow no projects yet. Follow one from its page to get a Discord DM before its mints.</p>')(followedNames(db, user))}`
    + `${sectionHead('Next mints', '/mints', 'Full schedule')}${rows(mints.map(x => mintCard(x)), 'No mints scheduled.')}`
    + `<h2>Points history</h2>${recent.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Reason</th><th class="num">Points</th></tr></thead><tbody>${recent.map(p => `<tr><td>${escape(dateWita(p.created_at))}</td><td>${escape(p.reason)}</td><td class="num ${p.amount > 0 ? 'plus' : 'minus'}">${p.amount > 0 ? '+' : ''}${p.amount}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No points yet. You get points when an opportunity you submit is approved.</p>'}`
    + `<h2>My submissions</h2>${submissions.length ? `<div class="table-wrap"><table><thead><tr><th>Title</th><th>Status</th><th>Sent</th></tr></thead><tbody>${submissions.map(x => `<tr><td>${escape(x.title)}</td><td>${escape(x.status)}</td><td>${escape(dateWita(x.created_at))}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No submissions yet. <a href="/submissions/new">Submit an opportunity</a></p>'}`;
  send(res, 200, view('Mine', body)); return true;
}
