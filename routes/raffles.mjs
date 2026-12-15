import { escape, form, input, textarea, checkbox, paragraphs, send, sendFile, redirect } from '../lib/http.mjs';
import { audit, projectId } from '../lib/db.mjs';
import { parseWita, formatWita } from '../lib/time.mjs';
import { newSeed, seedHash, drawWinners, validWallet } from '../lib/raffle.mjs';

export function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS raffles(id INTEGER PRIMARY KEY, title TEXT NOT NULL, prize TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', project_id INTEGER REFERENCES projects(id), winner_count INTEGER NOT NULL CHECK(winner_count BETWEEN 1 AND 1000), opens_at TEXT NOT NULL, closes_at TEXT NOT NULL, needs_wallet INTEGER NOT NULL DEFAULT 0, seed TEXT NOT NULL, seed_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','drawn','cancelled')), drawn_at TEXT NOT NULL DEFAULT '', drawn_entrants TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS raffle_entries(raffle_id INTEGER NOT NULL REFERENCES raffles(id), member_id TEXT NOT NULL, wallet TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(raffle_id, member_id));
CREATE TABLE IF NOT EXISTS raffle_winners(raffle_id INTEGER NOT NULL REFERENCES raffles(id), rank INTEGER NOT NULL, member_id TEXT NOT NULL, PRIMARY KEY(raffle_id, rank));`);
}

const SELECT = "SELECT r.*, p.name project, (SELECT COUNT(*) FROM raffle_entries e WHERE e.raffle_id=r.id) entries FROM raffles r LEFT JOIN projects p ON p.id=r.project_id";

export function phase(r, now = new Date().toISOString()) {
  if (r.status !== 'open') return r.status === 'drawn' ? 'Drawn' : 'Cancelled';
  if (now < r.opens_at) return 'Opens soon';
  return now < r.closes_at ? 'Open' : 'Closed, waiting for draw';
}

export const openRaffles = (db, now = new Date().toISOString()) => db.prepare(`${SELECT} WHERE r.status='open' AND r.closes_at > ? ORDER BY r.closes_at`).all(now);

export const raffleCard = r => `<article><h2><a href="/raffles/${r.id}">${escape(r.title)}</a></h2><p>${phase(r)} · Prize: ${escape(r.prize)} · ${r.winner_count} winner${r.winner_count === 1 ? '' : 's'} · ${r.entries} entr${r.entries === 1 ? 'y' : 'ies'} · Closes ${formatWita(r.closes_at)}${r.project ? ` · ${escape(r.project)}` : ''}</p></article>`;

// Entrants who are no longer members (left, lost the role, or blocked) are not drawn.
const eligibleEntrants = (db, id) => db.prepare("SELECT e.member_id FROM raffle_entries e JOIN members m ON m.id=e.member_id AND m.blocked=0 WHERE e.raffle_id=? ORDER BY e.member_id").all(id).map(x => x.member_id);
const winnersOf = (db, id) => db.prepare('SELECT w.rank, w.member_id, m.username, e.wallet FROM raffle_winners w LEFT JOIN members m ON m.id=w.member_id LEFT JOIN raffle_entries e ON e.raffle_id=w.raffle_id AND e.member_id=w.member_id WHERE w.raffle_id=? ORDER BY w.rank').all(id);
const who = w => escape(w.username || `Discord ID ${w.member_id}`);

const createForm = () => '<h2>New raffle</h2>' + form('/raffles', input('title', 'Title', { required: true }) + input('prize', 'Prize', { required: true, hint: 'e.g. 5 WL spots' }) + textarea('description', 'Description and rules') + input('project', 'Project (optional)') + input('winners', 'Number of winners', { type: 'number', required: true, value: '1' }) + input('opens', 'Opens (WITA, empty = now)', { type: 'datetime-local' }) + input('closes', 'Closes (WITA)', { type: 'datetime-local', required: true }) + checkbox('needs_wallet', 'Ask entrants for an EVM wallet address'), 'Create raffle');

export async function handle({ res, path, post, data, user, admin, db, view }) {
  const now = new Date().toISOString();
  if (path === '/raffles' && !post) {
    const live = db.prepare(`${SELECT} WHERE r.status='open' ORDER BY r.closes_at`).all();
    const done = db.prepare(`${SELECT} WHERE r.status<>'open' ORDER BY r.id DESC LIMIT 30`).all();
    send(res, 200, view('Raffles', (live.map(raffleCard).join('') || '<p>No open raffles right now.</p>') + (done.length ? '<h2>Past raffles</h2>' + done.map(raffleCard).join('') : '') + (admin ? createForm() : ''))); return true;
  }
  if (path === '/raffles' && post) {
    if (!admin) return send(res, 403, view('Forbidden', '')), true;
    const title = (data.title || '').trim(), prize = (data.prize || '').trim(), project = (data.project || '').trim(), winners = Number(data.winners);
    const opens = data.opens ? parseWita(data.opens) : now, closes = parseWita(data.closes);
    if (!title || title.length > 150 || !prize || prize.length > 150 || project.length > 100 || (data.description || '').length > 3000 || !Number.isInteger(winners) || winners < 1 || winners > 1000 || !opens || !closes || closes <= opens || closes <= now) return send(res, 400, view('Invalid raffle', '<p>Check the title, prize, number of winners, and that it closes after it opens and in the future.</p>')), true;
    const seed = newSeed();
    const created = db.prepare('INSERT INTO raffles(title,prize,description,project_id,winner_count,opens_at,closes_at,needs_wallet,seed,seed_hash,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(title, prize, data.description || '', project ? projectId(db, project) : null, winners, opens, closes, data.needs_wallet === '1' ? 1 : 0, seed, seedHash(seed), user);
    audit(db, user, 'raffle_create', `raffle:${created.lastInsertRowid}`);
    redirect(res, `/raffles/${created.lastInsertRowid}`); return true;
  }
  let m = path.match(/^\/raffles\/(\d+)(?:\/(enter|leave|draw|cancel|winners\.csv|verify\.json))?$/);
  if (!m) return false;
  const r = db.prepare(`${SELECT} WHERE r.id=?`).get(Number(m[1]));
  if (!r) return send(res, 404, view('Not found', '')), true;
  const action = m[2], isOpen = phase(r, now) === 'Open';
  if (!action && !post) {
    const mine = db.prepare('SELECT * FROM raffle_entries WHERE raffle_id=? AND member_id=?').get(r.id, user);
    let entry = '';
    if (isOpen) entry = mine
      ? `<p>You're in${mine.wallet ? ` with wallet ${escape(mine.wallet)}` : ''}.</p>${r.needs_wallet ? form(`/raffles/${r.id}/enter`, input('wallet', 'Change wallet', { required: true, value: mine.wallet }), 'Update wallet') : ''}${form(`/raffles/${r.id}/leave`, '', 'Leave raffle')}`
      : form(`/raffles/${r.id}/enter`, r.needs_wallet ? input('wallet', 'EVM wallet address (0x...)', { required: true }) : '', 'Join raffle');
    else if (mine) entry = '<p>You entered this raffle.</p>';
    let result = '';
    if (r.status === 'drawn') {
      const winners = winnersOf(db, r.id);
      result = `<h2>Winners</h2>${winners.map(w => `<article>#${w.rank} · ${who(w)}${w.member_id === user ? ' · that is you!' : ''}</article>`).join('') || '<p>No eligible entries, so nobody won.</p>'}<p>Drawn ${formatWita(r.drawn_at)}. Seed: <code>${escape(r.seed)}</code> · <a href="/raffles/${r.id}/verify.json">Verification data</a></p>`;
    }
    const adminTools = admin ? '<h2>Admin</h2>' + (r.status === 'open' && now >= r.closes_at ? form(`/raffles/${r.id}/draw`, '', 'Draw winners') : '') + (r.status === 'open' ? form(`/raffles/${r.id}/cancel`, '', 'Cancel raffle') : '') + (r.status === 'drawn' ? `<p><a href="/raffles/${r.id}/winners.csv">Download winners with wallets (CSV)</a></p>` : '') : '';
    send(res, 200, view(r.title, `<p>${phase(r, now)} · Prize: ${escape(r.prize)} · ${r.winner_count} winner${r.winner_count === 1 ? '' : 's'} · ${r.entries} entr${r.entries === 1 ? 'y' : 'ies'}${r.project ? ` · <a href="/projects/${r.project_id}">${escape(r.project)}</a>` : ''}</p><p>Opens ${formatWita(r.opens_at)} · Closes ${formatWita(r.closes_at)}</p>${paragraphs(r.description)}${entry}${result}<p><small>Fair draw: the result is fixed by a secret seed whose fingerprint was published when this raffle was created: <code>${escape(r.seed_hash)}</code>. The seed is revealed after the draw so anyone can check it. Entrants who are no longer members at draw time are skipped.</small></p>${adminTools}`));
    return true;
  }
  if (action === 'enter' && post) {
    if (!isOpen) return send(res, 409, view('Raffle not open', '<p>This raffle is not taking entries.</p>')), true;
    const wallet = (data.wallet || '').trim();
    if (r.needs_wallet && !validWallet(wallet)) return send(res, 400, view('Invalid wallet', '<p>Enter an EVM address that starts with 0x and has 40 hex characters.</p>')), true;
    db.prepare('INSERT INTO raffle_entries(raffle_id,member_id,wallet) VALUES(?,?,?) ON CONFLICT(raffle_id,member_id) DO UPDATE SET wallet=excluded.wallet').run(r.id, user, r.needs_wallet ? wallet : '');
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
      const entrants = eligibleEntrants(db, r.id);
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
    const body = ['rank,discord_id,username,wallet', ...winnersOf(db, r.id).map(w => [w.rank, w.member_id, w.username, w.wallet].map(cell).join(','))].join('\n') + '\n';
    sendFile(res, { type: 'text/csv', filename: `raffle-${r.id}-winners.csv`, body }); return true;
  }
  send(res, 404, view('Not found', '')); return true;
}
