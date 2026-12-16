import { escape, form, input, textarea, checkbox, paragraphs, send, sendFile, redirect, rows, facts, stateTag } from '../lib/http.mjs';
import { addColumns, audit, projectId } from '../lib/db.mjs';
import { parseWita, formatWita, when, timeWita } from '../lib/time.mjs';
import { newSeed, seedHash, drawWinners } from '../lib/raffle.mjs';
import { verifiedWallet } from '../lib/wallet.mjs';
import { requirementText, missingRequirements } from '../lib/points.mjs';
import { snowflake } from '../lib/discord.mjs';

export function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS raffles(id INTEGER PRIMARY KEY, title TEXT NOT NULL, prize TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', project_id INTEGER REFERENCES projects(id), winner_count INTEGER NOT NULL CHECK(winner_count BETWEEN 1 AND 1000), opens_at TEXT NOT NULL, closes_at TEXT NOT NULL, needs_wallet INTEGER NOT NULL DEFAULT 0, seed TEXT NOT NULL, seed_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','drawn','cancelled')), drawn_at TEXT NOT NULL DEFAULT '', drawn_entrants TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS raffle_entries(raffle_id INTEGER NOT NULL REFERENCES raffles(id), member_id TEXT NOT NULL, wallet TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(raffle_id, member_id));
CREATE TABLE IF NOT EXISTS raffle_winners(raffle_id INTEGER NOT NULL REFERENCES raffles(id), rank INTEGER NOT NULL, member_id TEXT NOT NULL, PRIMARY KEY(raffle_id, rank));`);
  addColumns(db, 'raffles', { min_points: 'INTEGER NOT NULL DEFAULT 0', role_id: "TEXT NOT NULL DEFAULT ''", role_name: "TEXT NOT NULL DEFAULT ''" });
  // wallet_verified = 1 when the wallet came from the member's signed wallet check; older entries hold a typed address.
  addColumns(db, 'raffle_entries', { wallet_verified: 'INTEGER NOT NULL DEFAULT 0' });
}

const SELECT = "SELECT r.*, p.name project, (SELECT COUNT(*) FROM raffle_entries e WHERE e.raffle_id=r.id) entries FROM raffles r LEFT JOIN projects p ON p.id=r.project_id";

export function phase(r, now = new Date().toISOString()) {
  if (r.status !== 'open') return r.status === 'drawn' ? 'Drawn' : 'Cancelled';
  if (now < r.opens_at) return 'Opens soon';
  return now < r.closes_at ? 'Open' : 'Closed, waiting for draw';
}

export const openRaffles = (db, now = new Date().toISOString()) => db.prepare(`${SELECT} WHERE r.status='open' AND r.closes_at > ? ORDER BY r.closes_at`).all(now);

const TONE = { Open: 'live', Cancelled: 'off', Drawn: 'done' };
const phaseTag = (r, now) => { const text = phase(r, now); return stateTag(text, TONE[text]); };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// One row: the closing date carries the row (an open raffle is about when it closes), prize and counts beside it.
export const raffleCard = r => `<li class="row">${when(r.closes_at)}<div><h3><a href="/raffles/${r.id}">${escape(r.title)}</a></h3><p class="meta">${phaseTag(r)}${r.status === 'open' ? `, closes ${timeWita(r.closes_at)}` : ''}</p>${facts([['Prize', escape(r.prize)], ['Winners', r.winner_count], ['Entries', r.entries], ['Project', escape(r.project)]])}</div></li>`;

// Entrants who are no longer members (left, lost the role, or blocked), or who no longer meet the raffle's
// points or role requirement, are not drawn.
const eligibleEntrants = (db, r) => db.prepare("SELECT e.member_id FROM raffle_entries e JOIN members m ON m.id=e.member_id AND m.blocked=0 WHERE e.raffle_id=? ORDER BY e.member_id").all(r.id).map(x => x.member_id).filter(id => missingRequirements(db, r, id).length === 0);
const winnersOf = (db, id) => db.prepare('SELECT w.rank, w.member_id, m.username, e.wallet, e.wallet_verified FROM raffle_winners w LEFT JOIN members m ON m.id=w.member_id LEFT JOIN raffle_entries e ON e.raffle_id=w.raffle_id AND e.member_id=w.member_id WHERE w.raffle_id=? ORDER BY w.rank').all(id);
const who = w => escape(w.username || `Discord ID ${w.member_id}`);

// Admin downloads after a draw: the full winners list, and a wallets-only list to hand to the project team
// (no Discord IDs or names in it).
function exportLinks(db, r) {
  const winners = winnersOf(db, r.id), withWallet = winners.filter(w => w.wallet), unverified = withWallet.filter(w => !w.wallet_verified).length;
  const note = `${withWallet.length} of ${winners.length} winners have a wallet${unverified ? `, ${unverified} of them typed in before wallet verification` : ''}.`;
  return `<div class="actions"><a class="button secondary" href="/raffles/${r.id}/winners.csv">Winners list (CSV)</a><a class="button secondary" href="/raffles/${r.id}/wallets.csv">Winner wallets only (CSV)</a></div><p class="fine">${escape(note)} The wallets-only file has one address per line, in winner order, and is the one to send to the project team.</p>`;
}

const createForm = () => '<h2>New raffle</h2>' + form('/raffles', input('title', 'Title', { required: true }) + input('prize', 'Prize', { required: true, hint: 'e.g. 5 WL spots' }) + textarea('description', 'Description and rules') + input('project', 'Project (optional)') + input('winners', 'Number of winners', { type: 'number', required: true, value: '1' }) + input('opens', 'Opens (WITA, empty = now)', { type: 'datetime-local' }) + input('closes', 'Closes (WITA)', { type: 'datetime-local', required: true }) + checkbox('needs_wallet', 'Entrants need a verified EVM wallet') + input('min_points', 'Minimum points to enter (0 = none)', { type: 'number', value: '0' }) + input('role_id', 'Required Discord role ID (optional)') + input('role_name', 'Role name shown to members (optional)'), 'Create raffle');

export async function handle({ res, path, post, data, user, admin, db, view }) {
  const now = new Date().toISOString();
  if (path === '/raffles' && !post) {
    const live = db.prepare(`${SELECT} WHERE r.status='open' ORDER BY r.closes_at`).all();
    const done = db.prepare(`${SELECT} WHERE r.status<>'open' ORDER BY r.id DESC LIMIT 30`).all();
    send(res, 200, view('Raffles', rows(live.map(r => raffleCard(r)), 'No open raffles right now.') + (done.length ? '<h2>Past raffles</h2>' + rows(done.map(r => raffleCard(r)), '') : '') + (admin ? createForm() : ''))); return true;
  }
  if (path === '/raffles' && post) {
    if (!admin) return send(res, 403, view('Forbidden', '')), true;
    const title = (data.title || '').trim(), prize = (data.prize || '').trim(), project = (data.project || '').trim(), winners = Number(data.winners);
    const opens = data.opens ? parseWita(data.opens) : now, closes = parseWita(data.closes);
    const minPoints = Number(data.min_points || 0), roleId = (data.role_id || '').trim(), roleName = (data.role_name || '').trim();
    if (!Number.isInteger(minPoints) || minPoints < 0 || minPoints > 1000000 || (roleId && !snowflake(roleId)) || roleName.length > 60 || (roleName && !roleId)) return send(res, 400, view('Invalid raffle', '<p>Minimum points must be a whole number from 0. The role ID must be a Discord ID (turn on Developer Mode, then right-click the role and Copy Role ID).</p>')), true;
    if (!title || title.length > 150 || !prize || prize.length > 150 || project.length > 100 || (data.description || '').length > 3000 || !Number.isInteger(winners) || winners < 1 || winners > 1000 || !opens || !closes || closes <= opens || closes <= now) return send(res, 400, view('Invalid raffle', '<p>Check the title, prize, number of winners, and that it closes after it opens and in the future.</p>')), true;
    const seed = newSeed();
    const created = db.prepare('INSERT INTO raffles(title,prize,description,project_id,winner_count,opens_at,closes_at,needs_wallet,seed,seed_hash,created_by,min_points,role_id,role_name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(title, prize, data.description || '', project ? projectId(db, project) : null, winners, opens, closes, data.needs_wallet === '1' ? 1 : 0, seed, seedHash(seed), user, minPoints, roleId, roleName);
    audit(db, user, 'raffle_create', `raffle:${created.lastInsertRowid}`);
    redirect(res, `/raffles/${created.lastInsertRowid}`); return true;
  }
  let m = path.match(/^\/raffles\/(\d+)(?:\/(enter|leave|draw|cancel|winners\.csv|wallets\.csv|verify\.json))?$/);
  if (!m) return false;
  const r = db.prepare(`${SELECT} WHERE r.id=?`).get(Number(m[1]));
  if (!r) return send(res, 404, view('Not found', '')), true;
  const action = m[2], isOpen = phase(r, now) === 'Open';
  if (!action && !post) {
    const mine = db.prepare('SELECT * FROM raffle_entries WHERE raffle_id=? AND member_id=?').get(r.id, user);
    const needs = requirementText(r), missing = missingRequirements(db, r, user), wallet = r.needs_wallet ? verifiedWallet(db, user) : '';
    let entry = '';
    if (isOpen && mine) entry = `<p><span class="state won">You're in</span>${mine.wallet ? ` with wallet <code>${escape(mine.wallet)}</code>` : ''}.</p>${r.needs_wallet ? '<p class="fine">To use another wallet, <a href="/wallet">verify it on your wallet page</a>; your open entries follow it.</p>' : ''}${missing.length ? `<p>${missing.map(escape).join(' ')} You will be skipped at the draw unless that changes.</p>` : ''}${form(`/raffles/${r.id}/leave`, '', 'Leave raffle').replace('<form ', '<form class="quiet" ')}`;
    else if (isOpen && missing.length) entry = `<p>${missing.map(escape).join(' ')}</p>`;
    else if (isOpen && r.needs_wallet && !wallet) entry = `<p>This raffle needs a verified wallet. <a href="/wallet?next=/raffles/${r.id}">Verify your wallet</a>, then come back to join.</p>`;
    else if (isOpen) entry = form(`/raffles/${r.id}/enter`, wallet ? `<p>You join with your verified wallet <code>${escape(wallet)}</code>.</p>` : '', 'Join raffle');
    else if (mine) entry = '<p>You entered this raffle.</p>';
    let result = '';
    if (r.status === 'drawn') {
      const winners = winnersOf(db, r.id);
      result = `<h2>Winners</h2>${winners.length ? `<div class="table-wrap"><table><thead><tr><th class="num">#</th><th>Member</th></tr></thead><tbody>${winners.map(w => `<tr><td class="num">${w.rank}</td><td>${w.member_id === user ? `<span class="state won">${who(w)}, that is you</span>` : who(w)}</td></tr>`).join('')}</tbody></table></div>` : '<p>No eligible entries, so nobody won.</p>'}<p class="fine">Drawn ${formatWita(r.drawn_at)}. Seed <code>${escape(r.seed)}</code>. <a href="/raffles/${r.id}/verify.json">Verification data</a></p>`;
    }
    const adminTools = admin ? '<h2>Admin</h2>' + (r.status === 'open' && now >= r.closes_at ? form(`/raffles/${r.id}/draw`, '', 'Draw winners') : '') + (r.status === 'open' ? form(`/raffles/${r.id}/cancel`, '', 'Cancel raffle') : '') + (r.status === 'drawn' ? exportLinks(db, r) : '') : '';
    send(res, 200, view(r.title, `<p class="meta">${phaseTag(r, now)}</p>${facts([['Prize', escape(r.prize)], ['Winners', r.winner_count], ['Entries', r.entries], ['Closes', formatWita(r.closes_at)]], true)}<p class="meta">Opens ${formatWita(r.opens_at)}${r.project ? `. Project: <a href="/projects/${r.project_id}">${escape(r.project)}</a>` : ''}</p>${paragraphs(r.description)}${entry || needs || r.needs_wallet ? `<div class="panel">${needs || r.needs_wallet ? `<h2>To enter</h2><p>You need ${escape(needs && r.needs_wallet ? `${needs}, plus a verified wallet` : needs || 'a verified wallet')}. Points and role are checked when you join and again at the draw.</p>` : ''}${entry}</div>` : ''}${result}<p class="fine">Fair draw: the result is fixed by a secret seed whose fingerprint was published when this raffle was created: <code>${escape(r.seed_hash)}</code>. The seed is revealed after the draw so anyone can check it. Entrants who are no longer members at draw time are skipped.</p>${adminTools}`));
    return true;
  }
  if (action === 'enter' && post) {
    if (!isOpen) return send(res, 409, view('Raffle not open', '<p>This raffle is not taking entries.</p>')), true;
    const missing = missingRequirements(db, r, user);
    if (missing.length) return send(res, 403, view('Not eligible', `<p>${missing.map(escape).join(' ')}</p><p><a href="/raffles/${r.id}">Back to the raffle</a></p>`)), true;
    const wallet = r.needs_wallet ? verifiedWallet(db, user) : '';
    if (r.needs_wallet && !wallet) return send(res, 409, view('Verify your wallet first', `<p>This raffle needs a verified wallet. <a href="/wallet?next=/raffles/${r.id}">Verify your wallet</a>, then join.</p>`)), true;
    db.prepare('INSERT INTO raffle_entries(raffle_id,member_id,wallet,wallet_verified) VALUES(?,?,?,?) ON CONFLICT(raffle_id,member_id) DO UPDATE SET wallet=excluded.wallet, wallet_verified=excluded.wallet_verified').run(r.id, user, wallet, wallet ? 1 : 0);
    redirect(res, `/raffles/${r.id}`); return true;
  }
  if (action === 'leave' && post) {
    if (!isOpen) return send(res, 409, view('Raffle not open', '<p>Entries can no longer change.</p>')), true;
    db.prepare('DELETE FROM raffle_entries WHERE raffle_id=? AND member_id=?').run(r.id, user);
    redirect(res, `/raffles/${r.id}`); return true;
  }
  if (action === 'verify.json' && !post) {
    if (r.status !== 'drawn') return send(res, 404, view('Not drawn yet', '')), true;
    const body = JSON.stringify({ raffle: r.id, title: r.title, seed_hash: r.seed_hash, seed: r.seed, winner_count: r.winner_count, entrants: JSON.parse(r.drawn_entrants || '[]'), winners: winnersOf(db, r.id).map(w => w.member_id), method: 'Sort entrant Discord IDs as text. For pick k = 0,1,2,... compute HMAC-SHA256(key = seed as hex bytes, message = "pick:k"), take it as a number modulo the entrants left, and remove that entrant. Check with: node verify-raffle.mjs <this file>' }, null, 2);
    sendFile(res, { type: 'application/json', filename: `raffle-${r.id}.json`, body }); return true;
  }
  if (!admin) return send(res, 403, view('Forbidden', '')), true;
  if (action === 'draw' && post) {
    if (r.status !== 'open' || now < r.closes_at) return send(res, 409, view('Cannot draw yet', '<p>Draw after the raffle closes.</p>')), true;
    db.exec('BEGIN IMMEDIATE'); try {
      const entrants = eligibleEntrants(db, r);
      drawWinners(r.seed, entrants, r.winner_count).forEach((id, i) => db.prepare('INSERT INTO raffle_winners(raffle_id,rank,member_id) VALUES(?,?,?)').run(r.id, i + 1, id));
      db.prepare("UPDATE raffles SET status='drawn', drawn_at=?, drawn_entrants=? WHERE id=? AND status='open'").run(now, JSON.stringify(entrants), r.id);
      audit(db, user, 'raffle_draw', `raffle:${r.id}`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    redirect(res, `/raffles/${r.id}`); return true;
  }
  if (action === 'cancel' && post) {
    if (r.status !== 'open') return send(res, 409, view('Cannot cancel', '')), true;
    db.prepare("UPDATE raffles SET status='cancelled' WHERE id=?").run(r.id);
    audit(db, user, 'raffle_cancel', `raffle:${r.id}`);
    redirect(res, `/raffles/${r.id}`); return true;
  }
  if (action === 'winners.csv' && !post) {
    const cell = x => `"${String(x ?? '').replace(/"/g, '""').replace(/^[=+\-@]/, "'$&")}"`;
    const body = ['rank,discord_id,username,wallet,wallet_verified', ...winnersOf(db, r.id).map(w => [w.rank, w.member_id, w.username, w.wallet, w.wallet ? (w.wallet_verified ? 'yes' : 'no') : ''].map(cell).join(','))].join('\n') + '\n';
    sendFile(res, { type: 'text/csv', filename: `raffle-${r.id}-winners.csv`, body }); return true;
  }
  if (action === 'wallets.csv' && !post) {
    if (r.status !== 'drawn') return send(res, 409, view('Not drawn yet', '<p>Wallets can be exported after the draw.</p>')), true;
    // Wallets are stored as 0x + 40 hex characters, so no cell needs quoting or formula escaping; checked again here anyway.
    const wallets = winnersOf(db, r.id).map(w => w.wallet).filter(w => /^0x[0-9a-fA-F]{40}$/.test(w || ''));
    sendFile(res, { type: 'text/csv', filename: `raffle-${r.id}-wallets.csv`, body: ['wallet', ...wallets].join('\n') + '\n' }); return true;
  }
  send(res, 404, view('Not found', '')); return true;
}
