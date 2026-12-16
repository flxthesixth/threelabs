import { escape, send, rows, facts, stateTag, sectionHead } from '../lib/http.mjs';
import { formatWita, when, dateWita } from '../lib/time.mjs';
import { verifiedWallet } from '../lib/wallet.mjs';
import { total, history, reasonText } from '../lib/points.mjs';
import { upcomingMints, mintCard } from './mints.mjs';
import { phase } from './raffles.mjs';
import { t, tIn } from '../lib/i18n.mjs';

export function schema() {}
const followedNames = (db, user) => db.prepare('SELECT p.id, p.name FROM watchlist w JOIN projects p ON p.id=w.project_id WHERE w.member_id=? ORDER BY p.name').all(user);

// "Mine": one page with the member's own wallet, points, raffles, wins, the next mints and their submissions.
export async function handle({ res, path, post, user, db, view }) {
  if (path !== '/mine' || post) return false;
  const wallet = verifiedWallet(db, user), points = total(db, user), recent = history(db, user, 10);
  const wins = db.prepare('SELECT r.id, r.title, r.prize, r.drawn_at, w.rank, e.wallet FROM raffle_winners w JOIN raffles r ON r.id=w.raffle_id LEFT JOIN raffle_entries e ON e.raffle_id=w.raffle_id AND e.member_id=w.member_id WHERE w.member_id=? ORDER BY r.drawn_at DESC').all(user);
  const entries = db.prepare("SELECT r.*, e.wallet entry_wallet, e.created_at entered_at FROM raffle_entries e JOIN raffles r ON r.id=e.raffle_id WHERE e.member_id=? ORDER BY (r.status='open') DESC, r.closes_at DESC LIMIT 30").all(user);
  const won = new Set(wins.map(w => w.id));
  const outcome = r => r.status === 'drawn' ? (won.has(r.id) ? stateTag(t('You won'), 'won') : stateTag(t('Not picked this time'), 'done')) : stateTag(tIn('raffle', phase(r)), phase(r) === 'Open' ? 'live' : '');
  const submissions = db.prepare('SELECT title,status,created_at FROM submissions WHERE submitter=? ORDER BY id DESC LIMIT 30').all(user);
  const mints = upcomingMints(db, 5);
  const short = w => `${w.slice(0, 6)}…${w.slice(-4)}`;
  const summary = facts([[t('Points'), String(points)], [t('Wallet'), wallet ? `<code title="${escape(wallet)}">${escape(short(wallet))}</code>` : t('Not verified')], [t('Wins'), String(wins.length)]], true);
  const body = summary + `<p class="meta">${wallet ? `<a href="/wallet">${t('Manage wallet')}</a>` : t('<a href="/wallet">Verify a wallet</a> to join raffles that pay out to one.')}</p>`
    + `${wins.length ? `<h2>${t('Wins')}</h2>` + rows(wins.map(w => `<li class="row">${when(w.drawn_at)}<div><h3><a href="/raffles/${w.id}">${escape(w.title)}</a></h3><p class="meta">${stateTag(t('Winner #{rank}', { rank: w.rank }), 'won')}</p>${facts([[t('Prize'), escape(w.prize)], [t('Wallet'), w.wallet ? `<code>${escape(w.wallet)}</code>` : '']])}</div></li>`), '') : ''}`
    + `<h2>${t('My raffles')}</h2>${rows(entries.map(r => `<li class="row plain"><div><h3><a href="/raffles/${r.id}">${escape(r.title)}</a></h3><p class="meta">${outcome(r)}${r.status === 'open' ? `, ${t('closes {when}', { when: formatWita(r.closes_at) })}` : ''}</p></div></li>`), t('You have not joined a raffle yet. <a href="/raffles">See raffles</a>'))}`
    + `${sectionHead(t('Following'), '/watchlist', t('Watchlist'))}${(f => f.length ? `<p>${f.map(p => `<a href="/projects/${p.id}">${escape(p.name)}</a>`).join(', ')}. ${t('You get a Discord DM before each of their mints.')}</p>` : `<p class="empty">${t('You follow no projects yet. Follow one from its page to get a Discord DM before its mints.')}</p>`)(followedNames(db, user))}`
    + `${sectionHead(t('Next mints'), '/mints', t('Full schedule'))}${rows(mints.map(x => mintCard(x)), t('No mints scheduled.'))}`
    + `<h2>${t('Points history')}</h2>${recent.length ? `<div class="table-wrap"><table><thead><tr><th>${t('Date')}</th><th>${t('Reason')}</th><th class="num">${t('Points')}</th></tr></thead><tbody>${recent.map(p => `<tr><td>${dateWita(p.created_at)}</td><td>${reasonText(p.reason)}</td><td class="num ${p.amount > 0 ? 'plus' : 'minus'}">${p.amount > 0 ? '+' : ''}${p.amount}</td></tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('No points yet. You get points when an opportunity you submit is approved.')}</p>`}`
    + `<h2>${t('My submissions')}</h2>${submissions.length ? `<div class="table-wrap"><table><thead><tr><th>${t('Title')}</th><th>${t('Status')}</th><th>${t('Sent')}</th></tr></thead><tbody>${submissions.map(x => `<tr><td>${escape(x.title)}</td><td>${escape(t(x.status))}</td><td>${dateWita(x.created_at)}</td></tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('No submissions yet. <a href="/submissions/new">Submit an opportunity</a>')}</p>`}`;
  send(res, 200, view(t('Foto Profile Discord'), body)); return true;
}
