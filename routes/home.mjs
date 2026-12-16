import { escape, rows, facts, stateTag, sectionHead } from '../lib/http.mjs';
import { todayWita, soonWita, dateWita } from '../lib/time.mjs';
import { verifiedWallet } from '../lib/wallet.mjs';
import { total } from '../lib/points.mjs';
import { upcomingMints, mintCard } from './mints.mjs';
import { openRaffles, raffleCard } from './raffles.mjs';
import { latestUpdates } from './projects.mjs';

const DAY = 86400000;
// "Today, 20:00" -> "today at 20:00", for use inside a sentence.
const at = (iso, now) => soonWita(iso, now).replace(/^(Today|Tomorrow)/, d => d.toLowerCase()).replace(/, (\d\d:\d\d)$/, ' at $1');

// The member dashboard. A strip about the member, a short "right now" list when a mint is live or a raffle closes
// within a day, then the mint schedule beside open raffles and the latest project updates.
export function dashboard(db, user, now = new Date().toISOString()) {
  const mints = upcomingMints(db, 6, now), raffles = openRaffles(db, now);
  const entered = new Set(db.prepare("SELECT e.raffle_id FROM raffle_entries e JOIN raffles r ON r.id=e.raffle_id WHERE e.member_id=? AND r.status='open'").all(user).map(x => x.raffle_id));
  const wallet = verifiedWallet(db, user), points = total(db, user);
  const live = mints.filter(m => m.starts_at <= now && (m.ends_at ? now < m.ends_at : Date.parse(now) - Date.parse(m.starts_at) < DAY));
  const next = mints.find(m => m.starts_at > now);
  const closing = raffles.filter(r => r.opens_at <= now && Date.parse(r.closes_at) - Date.parse(now) < DAY);

  const you = facts([
    ['Your points', `<a href="/mine">${points}</a>`],
    ['Wallet', wallet ? '<a href="/wallet">Verified</a>' : '<a href="/wallet">Not verified</a>'],
    ['Open raffles you are in', `<a href="/mine">${entered.size} of ${raffles.length}</a>`],
    ['Next mint', next ? `<a href="/mints/${next.id}">${escape(next.project)}</a> <span class="sub">${escape(soonWita(next.starts_at, now))}</span>` : 'None scheduled'],
  ], true);

  const nowItems = [
    ...live.map(m => `<li>${stateTag('Live now', 'live')} <a href="/mints/${m.id}">${escape(m.project)} ${escape(m.phase)} mint</a>${m.ends_at ? ` until ${escape(at(m.ends_at, now))}` : ''}</li>`),
    ...closing.map(r => `<li>${stateTag('Closing', entered.has(r.id) ? 'done' : 'live')} <a href="/raffles/${r.id}">${escape(r.title)}</a> closes ${escape(at(r.closes_at, now))}${entered.has(r.id) ? ". You're in." : '.'}</li>`),
  ];
  const rightNow = nowItems.length ? `<section class="now" aria-labelledby="now-h"><h2 id="now-h">Right now</h2><ul>${nowItems.join('')}</ul></section>` : '';

  const raffleRows = raffles.slice(0, 4).map(r => entered.has(r.id) ? raffleCard(r).replace('</p>', `, ${stateTag("you're in", 'won')}</p>`) : raffleCard(r));
  const updates = latestUpdates(db, 5);
  const updateList = updates.length ? `<ul class="compact">${updates.map(u => `<li><a href="/projects/${u.project_id}">${escape(u.title)}</a><p class="meta">${escape(u.project)}, ${escape(dateWita(u.created_at))}</p></li>`).join('')}</ul>` : '<p class="empty">No updates yet.</p>';

  return `<p class="lede">${escape(todayWita(now))}. All times are WITA.</p>`
    + `<section class="you" aria-label="You">${you}</section>`
    + rightNow
    + `<div class="dash"><div class="main-col">${sectionHead('Next mints', '/mints', 'Full schedule')}${rows(mints.map(mintCard), 'No mints scheduled.')}</div>`
    + `<div class="side-col">${sectionHead('Open raffles', '/raffles', 'All raffles')}${rows(raffleRows, 'No open raffles right now.')}${sectionHead('Latest updates', '/updates', 'All updates')}${updateList}</div></div>`;
}
