import { escape, send } from '../lib/http.mjs';
import { formatWita } from '../lib/time.mjs';
import { verifiedWallet } from '../lib/wallet.mjs';
import { total, history } from '../lib/points.mjs';
import { upcomingMints, mintCard } from './mints.mjs';
import { phase } from './raffles.mjs';

export function schema() {}

// "Mine": one page with the member's own wallet, points, raffles, wins, the next mints and their submissions.
export async function handle({ res, path, post, user, db, view }) {
  if (path !== '/mine' || post) return false;
  const wallet = verifiedWallet(db, user), points = total(db, user), recent = history(db, user, 10);
  const wins = db.prepare('SELECT r.id, r.title, r.prize, r.drawn_at, w.rank, e.wallet FROM raffle_winners w JOIN raffles r ON r.id=w.raffle_id LEFT JOIN raffle_entries e ON e.raffle_id=w.raffle_id AND e.member_id=w.member_id WHERE w.member_id=? ORDER BY r.drawn_at DESC').all(user);
  const entries = db.prepare("SELECT r.*, e.wallet entry_wallet, e.created_at entered_at FROM raffle_entries e JOIN raffles r ON r.id=e.raffle_id WHERE e.member_id=? ORDER BY (r.status='open') DESC, r.closes_at DESC LIMIT 30").all(user);
  const won = new Set(wins.map(w => w.id));
  const outcome = r => r.status === 'drawn' ? (won.has(r.id) ? 'You won' : 'Not picked this time') : phase(r);
  const submissions = db.prepare('SELECT title,status,created_at FROM submissions WHERE submitter=? ORDER BY id DESC LIMIT 30').all(user);
  const mints = upcomingMints(db, 5);
  const body = `<h2>Wallet</h2>${wallet ? `<p>Verified: <code>${escape(wallet)}</code> · <a href="/wallet">Manage</a></p>` : '<p>No verified wallet yet. <a href="/wallet">Verify a wallet</a> to join raffles that pay out to one.</p>'}`
    + `<h2>Points: ${points}</h2>${recent.map(p => `<article>${p.amount > 0 ? '+' : ''}${p.amount} · ${escape(p.reason)} · ${escape(p.created_at.slice(0, 10))}</article>`).join('') || '<p>No points yet. You get points when an opportunity you submit is approved.</p>'}`
    + `<h2>Wins</h2>${wins.map(w => `<article><a href="/raffles/${w.id}">${escape(w.title)}</a> · #${w.rank} · Prize: ${escape(w.prize)}${w.wallet ? ` · Wallet <code>${escape(w.wallet)}</code>` : ''} · Drawn ${formatWita(w.drawn_at)}</article>`).join('') || '<p>No wins yet.</p>'}`
    + `<h2>My raffles</h2>${entries.map(r => `<article><a href="/raffles/${r.id}">${escape(r.title)}</a> · ${outcome(r)}${r.status === 'open' ? ` · Closes ${formatWita(r.closes_at)}` : ''}</article>`).join('') || '<p>You have not joined a raffle yet. <a href="/raffles">See raffles</a></p>'}`
    + `<h2>Next mints</h2>${mints.map(mintCard).join('') || '<p>No mints scheduled.</p>'}<p><a href="/mints">Full mint schedule</a></p>`
    + `<h2>My submissions</h2>${submissions.map(x => `<article>${escape(x.title)} · ${escape(x.status)} · ${escape(x.created_at)}</article>`).join('') || '<p>No submissions yet.</p>'}`;
  send(res, 200, view('Mine', body)); return true;
}
