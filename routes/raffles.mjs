import { escape, form, input, textarea, checkbox, paragraphs, send, sendFile, redirect, rows, facts, stateTag } from '../lib/http.mjs';
import { addColumns, audit, projectId } from '../lib/db.mjs';
import { parseWita, formatWita, when, timeWita } from '../lib/time.mjs';
import { newSeed, seedHash, drawWinners } from '../lib/raffle.mjs';
import { verifiedWallet } from '../lib/wallet.mjs';
import { requirementText, missingRequirements } from '../lib/points.mjs';
import { snowflake } from '../lib/discord.mjs';
import { t, tIn } from '../lib/i18n.mjs';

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
// phase() returns the English label (used in logic and for the tone); the tag shows it in the visitor's language.
const phaseTag = (r, now) => { const text = phase(r, now); return stateTag(tIn('raffle', text), TONE[text]); };

// One row: the closing date carries the row (an open raffle is about when it closes), prize and counts beside it.
export const raffleCard = r => `<li class="row">${when(r.closes_at)}<div><h3><a href="/raffles/${r.id}">${escape(r.title)}</a></h3><p class="meta">${phaseTag(r)}${r.status === 'open' ? `, ${t('closes {time}', { time: timeWita(r.closes_at) })}` : ''}</p>${facts([[t('Prize'), escape(r.prize)], [t('Winners'), r.winner_count], [t('Entries'), r.entries], [t('Project'), escape(r.project)]])}</div></li>`;

// Entrants who are no longer members (left, lost the role, or blocked), or who no longer meet the raffle's
// points or role requirement, are not drawn.
const eligibleEntrants = (db, r) => db.prepare("SELECT e.member_id FROM raffle_entries e JOIN members m ON m.id=e.member_id AND m.blocked=0 WHERE e.raffle_id=? ORDER BY e.member_id").all(r.id).map(x => x.member_id).filter(id => missingRequirements(db, r, id).length === 0);
const winnersOf = (db, id) => db.prepare('SELECT w.rank, w.member_id, m.username, e.wallet, e.wallet_verified FROM raffle_winners w LEFT JOIN members m ON m.id=w.member_id LEFT JOIN raffle_entries e ON e.raffle_id=w.raffle_id AND e.member_id=w.member_id WHERE w.raffle_id=? ORDER BY w.rank').all(id);
const who = w => escape(w.username || t('Discord ID {id}', { id: w.member_id }));

// Admin downloads after a draw: the full winners list, and a wallets-only list to hand to the project team
// (no Discord IDs or names in it).
function exportLinks(db, r) {
  const winners = winnersOf(db, r.id), withWallet = winners.filter(w => w.wallet), unverified = withWallet.filter(w => !w.wallet_verified).length;
  const note = unverified ? t('{n} of {total} winners have a wallet, {unverified} of them typed in before wallet verification.', { n: withWallet.length, total: winners.length, unverified }) : t('{n} of {total} winners have a wallet.', { n: withWallet.length, total: winners.length });
  return `<div class="actions"><a class="button secondary" href="/raffles/${r.id}/winners.csv">${t('Winners list (CSV)')}</a><a class="button secondary" href="/raffles/${r.id}/wallets.csv">${t('Winner wallets only (CSV)')}</a></div><p class="fine">${escape(note)} ${t('The wallets-only file has one address per line, in winner order, and is the one to send to the project team.')}</p>`;
}

const createForm = () => `<h2>${t('New raffle')}</h2>` + form('/raffles', input('title', t('Title'), { required: true }) + input('prize', t('Prize'), { required: true, hint: t('e.g. 5 WL spots') }) + textarea('description', t('Description and rules')) + input('project', t('Project (optional)')) + input('winners', t('Number of winners'), { type: 'number', required: true, value: '1' }) + input('opens', t('Opens (WITA, empty = now)'), { type: 'datetime-local' }) + input('closes', t('Closes (WITA)'), { type: 'datetime-local', required: true }) + checkbox('needs_wallet', t('Entrants need a verified EVM wallet')) + input('min_points', t('Minimum points to enter (0 = none)'), { type: 'number', value: '0' }) + input('role_id', t('Required Discord role ID (optional)')) + input('role_name', t('Role name shown to members (optional)')), t('Create raffle'));

export async function handle({ res, path, post, data, user, admin, db, view }) {
  const now = new Date().toISOString();
  if (path === '/raffles' && !post) {
    const live = db.prepare(`${SELECT} WHERE r.status='open' ORDER BY r.closes_at`).all();
    const done = db.prepare(`${SELECT} WHERE r.status<>'open' ORDER BY r.id DESC LIMIT 30`).all();
    send(res, 200, view(t('Raffles'), rows(live.map(r => raffleCard(r)), t('No open raffles right now.')) + (done.length ? `<h2>${t('Past raffles')}</h2>` + rows(done.map(r => raffleCard(r)), '') : '') + (admin ? createForm() : ''))); return true;
  }
  if (path === '/raffles' && post) {
    if (!admin) return send(res, 403, view(t('Forbidden'), '')), true;
    const title = (data.title || '').trim(), prize = (data.prize || '').trim(), project = (data.project || '').trim(), winners = Number(data.winners);
    const opens = data.opens ? parseWita(data.opens) : now, closes = parseWita(data.closes);
    const minPoints = Number(data.min_points || 0), roleId = (data.role_id || '').trim(), roleName = (data.role_name || '').trim();
    if (!Number.isInteger(minPoints) || minPoints < 0 || minPoints > 1000000 || (roleId && !snowflake(roleId)) || roleName.length > 60 || (roleName && !roleId)) return send(res, 400, view(t('Invalid raffle'), `<p>${t('Minimum points must be a whole number from 0. The role ID must be a Discord ID (turn on Developer Mode, then right-click the role and Copy Role ID).')}</p>`)), true;
    if (!title || title.length > 150 || !prize || prize.length > 150 || project.length > 100 || (data.description || '').length > 3000 || !Number.isInteger(winners) || winners < 1 || winners > 1000 || !opens || !closes || closes <= opens || closes <= now) return send(res, 400, view(t('Invalid raffle'), `<p>${t('Check the title, prize, number of winners, and that it closes after it opens and in the future.')}</p>`)), true;
    const seed = newSeed();
    const created = db.prepare('INSERT INTO raffles(title,prize,description,project_id,winner_count,opens_at,closes_at,needs_wallet,seed,seed_hash,created_by,min_points,role_id,role_name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(title, prize, data.description || '', project ? projectId(db, project) : null, winners, opens, closes, data.needs_wallet === '1' ? 1 : 0, seed, seedHash(seed), user, minPoints, roleId, roleName);
    audit(db, user, 'raffle_create', `raffle:${created.lastInsertRowid}`);
    redirect(res, `/raffles/${created.lastInsertRowid}`); return true;
  }
  let m = path.match(/^\/raffles\/(\d+)(?:\/(enter|leave|draw|cancel|winners\.csv|wallets\.csv|verify\.json))?$/);
  if (!m) return false;
  const r = db.prepare(`${SELECT} WHERE r.id=?`).get(Number(m[1]));
  if (!r) return send(res, 404, view(t('Not found'), '')), true;
  const action = m[2], isOpen = phase(r, now) === 'Open';
  if (!action && !post) {
    const mine = db.prepare('SELECT * FROM raffle_entries WHERE raffle_id=? AND member_id=?').get(r.id, user);
    const needs = requirementText(r), missing = missingRequirements(db, r, user), wallet = r.needs_wallet ? verifiedWallet(db, user) : '';
    let entry = '';
    if (isOpen && mine) entry = `<p><span class="state won">${t("You're in")}</span>${mine.wallet ? ` ${t('with wallet {wallet}', { wallet: `<code>${escape(mine.wallet)}</code>` })}` : ''}.</p>${r.needs_wallet ? `<p class="fine">${t('To use another wallet, <a href="/wallet">verify it on your wallet page</a>; your open entries follow it.')}</p>` : ''}${missing.length ? `<p>${missing.map(escape).join(' ')} ${t('You will be skipped at the draw unless that changes.')}</p>` : ''}${form(`/raffles/${r.id}/leave`, '', t('Leave raffle')).replace('<form ', '<form class="quiet" ')}`;
    else if (isOpen && missing.length) entry = `<p>${missing.map(escape).join(' ')}</p>`;
    else if (isOpen && r.needs_wallet && !wallet) entry = `<p>${t('This raffle needs a verified wallet. <a href="{href}">Verify your wallet</a>, then come back to join.', { href: `/wallet?next=/raffles/${r.id}` })}</p>`;
    else if (isOpen) entry = form(`/raffles/${r.id}/enter`, wallet ? `<p>${t('You join with your verified wallet {wallet}.', { wallet: `<code>${escape(wallet)}</code>` })}</p>` : '', t('Join raffle'));
    else if (mine) entry = `<p>${t('You entered this raffle.')}</p>`;
    let result = '';
    if (r.status === 'drawn') {
      const winners = winnersOf(db, r.id);
      result = `<h2>${t('Winners')}</h2>${winners.length ? `<div class="table-wrap"><table><thead><tr><th class="num">#</th><th>${t('Member')}</th></tr></thead><tbody>${winners.map(w => `<tr><td class="num">${w.rank}</td><td>${w.member_id === user ? `<span class="state won">${t('{name}, that is you', { name: who(w) })}</span>` : who(w)}</td></tr>`).join('')}</tbody></table></div>` : `<p>${t('No eligible entries, so nobody won.')}</p>`}<p class="fine">${t('Drawn {when}. Seed {seed}.', { when: formatWita(r.drawn_at), seed: `<code>${escape(r.seed)}</code>` })} <a href="/raffles/${r.id}/verify.json">${t('Verification data')}</a></p>`;
    }
    const adminTools = admin ? `<h2>${t('Admin')}</h2>` + (r.status === 'open' && now >= r.closes_at ? form(`/raffles/${r.id}/draw`, '', t('Draw winners')) : '') + (r.status === 'open' ? form(`/raffles/${r.id}/cancel`, '', t('Cancel raffle')) : '') + (r.status === 'drawn' ? exportLinks(db, r) : '') : '';
    send(res, 200, view(r.title, `<p class="meta">${phaseTag(r, now)}</p>${facts([[t('Prize'), escape(r.prize)], [t('Winners'), r.winner_count], [t('Entries'), r.entries], [t('Closes'), formatWita(r.closes_at)]], true)}<p class="meta">${t('Opens {when}', { when: formatWita(r.opens_at) })}${r.project ? `. ${t('Project: {project}', { project: `<a href="/projects/${r.project_id}">${escape(r.project)}</a>` })}` : ''}</p>${paragraphs(r.description)}${entry || needs || r.needs_wallet ? `<div class="panel">${needs || r.needs_wallet ? `<h2>${t('To enter')}</h2><p>${escape(needs && r.needs_wallet ? t('You need {needs}, plus a verified wallet.', { needs }) : needs ? t('You need {needs}.', { needs }) : t('You need a verified wallet.'))} ${t('Points and role are checked when you join and again at the draw.')}</p>` : ''}${entry}</div>` : ''}${result}<p class="fine">${t('Fair draw: the result is fixed by a secret seed whose fingerprint was published when this raffle was created: {hash}. The seed is revealed after the draw so anyone can check it. Entrants who are no longer members at draw time are skipped.', { hash: `<code>${escape(r.seed_hash)}</code>` })}</p>${adminTools}`));
    return true;
  }
  if (action === 'enter' && post) {
    if (!isOpen) return send(res, 409, view(t('Raffle not open'), `<p>${t('This raffle is not taking entries.')}</p>`)), true;
    const missing = missingRequirements(db, r, user);
    if (missing.length) return send(res, 403, view(t('Not eligible'), `<p>${missing.map(escape).join(' ')}</p><p><a href="/raffles/${r.id}">${t('Back to the raffle')}</a></p>`)), true;
    const wallet = r.needs_wallet ? verifiedWallet(db, user) : '';
    if (r.needs_wallet && !wallet) return send(res, 409, view(t('Verify your wallet first'), `<p>${t('This raffle needs a verified wallet. <a href="{href}">Verify your wallet</a>, then join.', { href: `/wallet?next=/raffles/${r.id}` })}</p>`)), true;
    db.prepare('INSERT INTO raffle_entries(raffle_id,member_id,wallet,wallet_verified) VALUES(?,?,?,?) ON CONFLICT(raffle_id,member_id) DO UPDATE SET wallet=excluded.wallet, wallet_verified=excluded.wallet_verified').run(r.id, user, wallet, wallet ? 1 : 0);
    redirect(res, `/raffles/${r.id}`); return true;
  }
  if (action === 'leave' && post) {
    if (!isOpen) return send(res, 409, view(t('Raffle not open'), `<p>${t('Entries can no longer change.')}</p>`)), true;
    db.prepare('DELETE FROM raffle_entries WHERE raffle_id=? AND member_id=?').run(r.id, user);
    redirect(res, `/raffles/${r.id}`); return true;
  }
  if (action === 'verify.json' && !post) {
    if (r.status !== 'drawn') return send(res, 404, view(t('Not drawn yet'), '')), true;
    const body = JSON.stringify({ raffle: r.id, title: r.title, seed_hash: r.seed_hash, seed: r.seed, winner_count: r.winner_count, entrants: JSON.parse(r.drawn_entrants || '[]'), winners: winnersOf(db, r.id).map(w => w.member_id), method: 'Sort entrant Discord IDs as text. For pick k = 0,1,2,... compute HMAC-SHA256(key = seed as hex bytes, message = "pick:k"), take it as a number modulo the entrants left, and remove that entrant. Check with: node verify-raffle.mjs <this file>' }, null, 2);
    sendFile(res, { type: 'application/json', filename: `raffle-${r.id}.json`, body }); return true;
  }
  if (!admin) return send(res, 403, view(t('Forbidden'), '')), true;
  if (action === 'draw' && post) {
    if (r.status !== 'open' || now < r.closes_at) return send(res, 409, view(t('Cannot draw yet'), `<p>${t('Draw after the raffle closes.')}</p>`)), true;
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
    if (r.status !== 'open') return send(res, 409, view(t('Cannot cancel'), '')), true;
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
    if (r.status !== 'drawn') return send(res, 409, view(t('Not drawn yet'), `<p>${t('Wallets can be exported after the draw.')}</p>`)), true;
    // Wallets are stored as 0x + 40 hex characters, so no cell needs quoting or formula escaping; checked again here anyway.
    const wallets = winnersOf(db, r.id).map(w => w.wallet).filter(w => /^0x[0-9a-fA-F]{40}$/.test(w || ''));
    sendFile(res, { type: 'text/csv', filename: `raffle-${r.id}-wallets.csv`, body: ['wallet', ...wallets].join('\n') + '\n' }); return true;
  }
  send(res, 404, view(t('Not found'), '')); return true;
}
