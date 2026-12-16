import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { dashboard } from './routes/home.mjs';
import { escape, validUrl, validDeadline, onHost, link, field, form, redirect, send, page, sendFont, rows, facts, sectionHead, externalLink } from './lib/http.mjs';
import { verify, pack, cookie } from './lib/session.mjs';
import { authorizeUrl, exchangeCode, fetchProfile, fetchGuildMember, snowflake } from './lib/discord.mjs';
import { needsRecheck, memberRow, overrides, eligible, applyDiscordCheck } from './lib/access.mjs';
import { genesisConfig, checkConfig, genesisChecker } from './lib/genesis.mjs';
import * as genesisAccess from './routes/genesis.mjs';
import * as projects from './routes/projects.mjs';
import * as mints from './routes/mints.mjs';
import * as raffles from './routes/raffles.mjs';
import * as wallet from './routes/wallet.mjs';
import * as points from './routes/points.mjs';
import * as mine from './routes/mine.mjs';
import * as watchlist from './routes/watchlist.mjs';
import { award, DEFAULT_SUBMISSION_POINTS } from './lib/points.mjs';

// Order matters only for schema: wallet adds an index on members.wallet, added below.
const features = [projects, mints, raffles, wallet, points, mine, watchlist];

const extraLinks = x => `X: ${link(x.x_url)} · Discord: ${link(x.discord_url)} · Website: ${link(x.website_url)} · Marketplace: ${link(x.marketplace_url)}`;
const ruleChecks = x => `A: Source provided (identity unverified) · B: Identity: unverified · C: ${x.tasks?.trim() && x.deadline ? 'Tasks and deadline provided' : 'Tasks or deadline unverified'}`;
const safeNext = x => typeof x === 'string' && /^\/[a-z0-9/_-]{0,150}$/i.test(x) && !x.startsWith('//') && !['/login', '/callback', '/logout'].includes(x) ? x : '/opportunities';
const SESSION_DAYS = 7;

// Reads a small urlencoded form body. Returns the fields, or a number (HTTP status) when the body is refused.
async function readForm(req) {
  if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return 415;
  let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 15000) return 413; }
  return Object.fromEntries(new URLSearchParams(body));
}

export function createApp({ dbPath = 'radar.db', adminIds = [], secret, origin, clientId, clientSecret, guildId = '', memberRoleIds = [], submissionPoints = DEFAULT_SUBMISSION_POINTS, genesis: genesisSettings = null, fetcher = fetch, testMode = false }) {
  if (!secret || !origin) throw new Error('SESSION_SECRET and ORIGIN required');
  if (guildId && !snowflake(guildId)) throw new Error('DISCORD_GUILD_ID must be a Discord ID');
  if (!memberRoleIds.every(snowflake)) throw new Error('DISCORD_MEMBER_ROLE_IDS must be comma-separated Discord IDs');
  if (!Number.isInteger(submissionPoints) || submissionPoints < 0) throw new Error('POINTS_PER_APPROVED_SUBMISSION must be a whole number from 0');
  // Genesis NFT access is off unless the contract, chain and RPC URL are all configured.
  const genesis = genesisSettings ? (genesisSettings.holds ? genesisSettings : genesisChecker(checkConfig(genesisSettings), fetcher)) : null;
  const db = new DatabaseSync(dbPath); db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  db.exec(`CREATE TABLE IF NOT EXISTS members(id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('member','admin')));
CREATE TABLE IF NOT EXISTS submissions(id INTEGER PRIMARY KEY, submitter TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL, project TEXT NOT NULL, x_url TEXT NOT NULL DEFAULT '', deadline TEXT NOT NULL DEFAULT '', tasks TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, x_url TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'needs review', notes TEXT NOT NULL DEFAULT '', checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS opportunities(id INTEGER PRIMARY KEY, submission_id INTEGER UNIQUE NOT NULL REFERENCES submissions(id), project_id INTEGER NOT NULL REFERENCES projects(id), published_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS evidence(id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), source TEXT NOT NULL, note TEXT NOT NULL, author TEXT NOT NULL, checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS task_progress(member_id TEXT NOT NULL, opportunity_id INTEGER NOT NULL REFERENCES opportunities(id), task_number INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('todo','done')), PRIMARY KEY(member_id,opportunity_id,task_number));
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
  // Additive migrations: existing databases keep their rows; whitelisted members become 'manual' members.
  const added = { submissions: { category: "TEXT NOT NULL DEFAULT ''", discord_url: "TEXT NOT NULL DEFAULT ''", website_url: "TEXT NOT NULL DEFAULT ''", marketplace_url: "TEXT NOT NULL DEFAULT ''" },
    members: { source: "TEXT NOT NULL DEFAULT 'manual'", blocked: 'INTEGER NOT NULL DEFAULT 0', checked_at: "TEXT NOT NULL DEFAULT ''", username: "TEXT NOT NULL DEFAULT ''", roles: "TEXT NOT NULL DEFAULT '[]'", wallet: "TEXT NOT NULL DEFAULT ''", wallet_verified_at: "TEXT NOT NULL DEFAULT ''" } };
  for (const [table, columns] of Object.entries(added)) for (const [column, type] of Object.entries(columns)) if (!db.prepare(`PRAGMA table_info(${table})`).all().some(x => x.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  for (const feature of features) feature.schema(db);
  for (const id of adminIds) db.prepare("INSERT INTO members(id,role) VALUES(?,'admin') ON CONFLICT(id) DO UPDATE SET role='admin', blocked=0").run(id);
  const base = new URL(origin), secure = base.protocol === 'https:';
  const clearState = cookie('radar_state', '', { maxAge: 0, secure });
  // signedIn: the person has a session (Discord login worked) but is not a member, so the genesis NFT pages are open to them.
  const pending = (id, signedIn = false) => `<p>Access is for threelabx members. Join the threelabx Discord server and get the member role, then log in again.</p>${signedIn ? genesisAccess.offer(genesis) : ''}${id ? `<p>Your Discord ID: ${escape(id)}</p>` : ''}<p><a href="/login">Login with Discord</a></p>`;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, base), path = url.pathname;
      if (path === '/fonts/schibsted-grotesk.woff2' && req.method === 'GET') return sendFont(res);
      const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map(x => x.trim().split('=')));
      const session = verify(cookies.radar_session, secret);
      const user = testMode && req.socket.remoteAddress?.includes('127.0.0.1') && req.headers['x-test-user'] ? String(req.headers['x-test-user']) : session?.id;
      const row = user ? memberRow(db, user) : null;
      const member = row && !row.blocked ? row : null;
      const recheck = needsRecheck(member);
      const active = member && !recheck ? member : null;
      const admin = active?.role === 'admin';
      const view = (title, body, heading) => page(title, body, { signedIn: Boolean(active), admin, path, heading });
      const post = req.method === 'POST';
      if (path === '/login' && !post) {
        const next = safeNext(url.searchParams.get('next'));
        if (active) return redirect(res, next);
        if (!clientId || !clientSecret) return send(res, 503, view('Login unavailable', '<p>Discord OAuth not configured.</p>'));
        const state = randomBytes(24).toString('base64url');
        res.setHeader('set-cookie', cookie('radar_state', pack({ value: state, next, exp: Date.now() + 600000 }, secret), { maxAge: 600, secure }));
        // A member whose daily check is due already approved this app, so Discord can skip the consent screen.
        res.writeHead(302, { Location: authorizeUrl({ clientId, origin, state, guildId, prompt: recheck ? 'none' : '' }) }); return res.end();
      }
      if (path === '/callback' && !post) {
        const stateCookie = verify(cookies.radar_state, secret);
        if (!stateCookie || url.searchParams.get('state') !== stateCookie.value || !url.searchParams.get('code')) return send(res, 400, view('Invalid login', '<p><a href="/login">Retry Discord login.</a></p>'));
        res.setHeader('set-cookie', clearState);
        const accessToken = await exchangeCode({ code: url.searchParams.get('code'), clientId, clientSecret, origin, fetcher });
        if (!accessToken) return send(res, 502, view('Discord error', '<p>OAuth failed.</p>'));
        const profile = await fetchProfile(accessToken, fetcher);
        if (!profile) return send(res, 502, view('Discord error', '<p>Profile request failed.</p>'));
        const existing = memberRow(db, profile.id);
        if (existing?.blocked) return send(res, 403, view('Access blocked', '<p>Your access was removed by an admin.</p>'));
        // guildMember stays undefined when the server was not checked. Admins and manual members get in either way,
        // but their roles are still read (when possible) so role-gated raffles work for them too.
        let guildMember;
        if (!overrides(existing) && !guildId) return send(res, 403, view('Access pending', `<p>Your Discord ID: ${escape(profile.id)}. Ask admin for whitelist access.</p>`));
        if (guildId) {
          try { guildMember = await fetchGuildMember(accessToken, guildId, fetcher); }
          catch (e) { console.error(e.message); if (!overrides(existing)) return send(res, 502, view('Discord error', '<p>Could not check your server membership. Try again in a minute.</p>')); }
        }
        // Without the role, a verified wallet that holds the genesis NFT keeps the member in (when that check is on).
        let holdsGenesis;
        if (genesis && existing?.wallet && !existing.blocked && !overrides(existing) && !eligible(guildMember, memberRoleIds)) {
          try { holdsGenesis = await genesis.holds(existing.wallet); }
          catch (e) { console.error(e.message); return send(res, 502, view('Could not check the NFT', '<p>The site could not read the chain to check your genesis NFT. Try again in a minute.</p>')); }
        }
        const outcome = applyDiscordCheck(db, { profile, row: existing, guildMember, memberRoleIds, holdsGenesis });
        const session = cookie('radar_session', pack({ id: profile.id, name: profile.username, exp: Date.now() + SESSION_DAYS * 86400000 }, secret), { maxAge: SESSION_DAYS * 86400, secure });
        if (outcome !== 'granted') {
          // With the NFT check on, a person without the role keeps a session so they can verify a wallet that holds one.
          if (genesis && outcome === 'denied') res.setHeader('set-cookie', [clearState, session]);
          return send(res, 403, view('Access pending', pending(profile.id, Boolean(genesis && outcome === 'denied'))));
        }
        res.setHeader('set-cookie', [clearState, session]);
        return redirect(res, safeNext(stateCookie.next));
      }
      if (path === '/logout' && post) {
        if (req.headers.origin !== origin && !testMode) return send(res, 403, view('Forbidden', '<p>Invalid origin.</p>'));
        res.setHeader('set-cookie', cookie('radar_session', '', { maxAge: 0, secure })); return redirect(res, '/');
      }
      if (path === '/' && !active && !(user && !member && genesis)) return send(res, 200, view('ThreeLabs', `<div class="welcome"><p class="lede">Mint times, raffles and project notes for the threelabx Discord. Members only.</p><p>Log in with the Discord account you use in the server. Access follows your member role in the server${genesis ? `, or holding a ${escape(genesis.config.name)}` : ''}.</p><a class="button" href="/login">Log in with Discord</a></div>`, 'The threelabx members\' site'));
      if (!user) return send(res, 401, view('Login required', '<a href="/login">Login with Discord</a>'));
      if (row?.blocked) return send(res, 403, view('Access blocked', '<p>Your access was removed by an admin.</p>'));
      if (!member && genesis) {
        if (!genesisAccess.PATHS.includes(path)) return send(res, 403, view('Access pending', pending(user, true)));
        let data;
        if (post) {
          if (req.headers.origin !== origin && !testMode || req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, view('Forbidden', '<p>Invalid origin.</p>'));
          data = await readForm(req); if (typeof data === 'number') return send(res, data, view(data === 413 ? 'Too large' : 'Unsupported input', ''));
        }
        return genesisAccess.handlePending({ req, res, path, post, data, user, username: session?.name, db, view, origin, genesis });
      }
      if (!member) return send(res, 403, view('Access pending', pending(user)));
      if (recheck) return post ? send(res, 401, view('Login again', '<p>Your daily membership check is due.</p><p><a href="/login">Login with Discord</a></p>')) : redirect(res, `/login?next=${encodeURIComponent(path)}`);
      if (post && req.headers.origin !== origin && !testMode) return send(res, 403, view('Forbidden', '<p>Invalid origin.</p>'));
      if (post && req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, view('Forbidden', '<p>Invalid origin.</p>'));
      let data;
      if (post) { data = await readForm(req); if (typeof data === 'number') return send(res, data, view(data === 413 ? 'Too large' : 'Unsupported input', '')); }
      if (path === '/' && !post) {
        return send(res, 200, view('ThreeLabs', dashboard(db, user), 'Coming up'));
      }
      const ctx = { req, res, url, path, post, data, user, admin, db, view, origin, genesis };
      for (const feature of features) if (await feature.handle(ctx)) return;
      if (path === '/submissions/new' && !post) return send(res, 200, view('Submit opportunity', form('/submissions', field('title', 'Title', 'text', true) + field('source', 'Official source URL', 'url', true) + field('project', 'Project', 'text', true) + '<label>Category<select name="category"><option>Airdrop</option><option>NFT</option><option>Testnet</option><option>Other</option></select></label>' + field('x_url', 'X account URL', 'url') + field('discord_url', 'Discord invite URL', 'url') + field('website_url', 'Website URL', 'url') + field('marketplace_url', 'Marketplace collection URL', 'url') + field('deadline', 'Deadline', 'date') + '<label>Tasks, one per line<textarea name="tasks"></textarea></label>', 'Submit for review')));
      if (path === '/submissions' && post) {
        if (!data.title?.trim() || data.title.length > 150 || !data.project?.trim() || data.project.length > 100 || !validUrl(data.source) || !['Airdrop','NFT','Testnet','Other'].includes(data.category || 'Other') || !onHost(data.x_url, ['x.com','twitter.com']) || !onHost(data.discord_url, ['discord.gg','discord.com']) || (data.website_url && !validUrl(data.website_url)) || !onHost(data.marketplace_url, ['opensea.io','magiceden.io','blur.io']) || !validDeadline(data.deadline) || (data.tasks || '').length > 3000) return send(res, 400, view('Invalid submission', '<p>Check title, project, URLs, tasks, and deadline.</p>'));
        const created = db.prepare('INSERT INTO submissions(submitter,title,source,project,x_url,deadline,tasks,category,discord_url,website_url,marketplace_url) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(user, data.title.trim(), data.source, data.project.trim(), data.x_url || '', data.deadline || '', data.tasks || '', data.category || 'Other', data.discord_url || '', data.website_url || '', data.marketplace_url || '');
        db.prepare('INSERT INTO audit(actor,action,target) VALUES(?,?,?)').run(user, 'submit', `submission:${created.lastInsertRowid}`);
        return redirect(res, '/mine');
      }
      if (path === '/reviews') {
        if (!admin) return send(res, 403, view('Forbidden', ''));
        const rows = db.prepare("SELECT * FROM submissions WHERE status='pending' ORDER BY id DESC").all();
        return send(res, 200, view('Review queue', rows.map(x => `<article><h2>${escape(x.title)}</h2><p>${escape(x.project)} · ${escape(x.category || 'Other')} · Official: ${link(x.source)} · ${extraLinks(x)} · Deadline: ${escape(x.deadline || 'Unknown')}</p><p>${ruleChecks(x)}</p><p>Tasks: ${escape(x.tasks)}</p>${form(`/reviews/${x.id}`, '<label>Reason / evidence<input name="reason" required></label><label>Decision<select name="decision"><option value="approve">Approve</option><option value="reject">Reject</option></select></label>', 'Review')}</article>`).join('') || '<p>Queue empty.</p>'));
      }
      let m = path.match(/^\/reviews\/(\d+)$/);
      if (m && post) {
        if (!admin) return send(res, 403, view('Forbidden', ''));
        if (!['approve', 'reject'].includes(data.decision) || !data.reason?.trim() || data.reason.length > 500) return send(res, 400, view('Invalid review', ''));
        const x = db.prepare("SELECT * FROM submissions WHERE id=? AND status='pending'").get(Number(m[1])); if (!x) return send(res, 404, view('Not found', ''));
        db.exec('BEGIN IMMEDIATE'); try {
          db.prepare('UPDATE submissions SET status=? WHERE id=?').run(data.decision, x.id);
          if (data.decision === 'approve') {
            db.prepare('INSERT INTO projects(name,x_url) VALUES(?,?) ON CONFLICT(name) DO NOTHING').run(x.project, x.x_url);
            const projectId = db.prepare('SELECT id FROM projects WHERE name=?').get(x.project).id;
            db.prepare('INSERT INTO opportunities(submission_id,project_id) VALUES(?,?)').run(x.id, projectId);
            db.prepare('INSERT INTO evidence(project_id,source,note,author) VALUES(?,?,?,?)').run(projectId, x.source, data.reason, user);
            if (submissionPoints > 0) award(db, { memberId: x.submitter, amount: submissionPoints, reason: `Approved opportunity: ${x.title}`.slice(0, 200), ref: `submission:${x.id}`, by: user });
          }
          db.prepare('INSERT INTO audit(actor,action,target) VALUES(?,?,?)').run(user, data.decision, `submission:${x.id}`);
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        return redirect(res, '/reviews');
      }
      if (path === '/opportunities') {
        const params = new URL(req.url, base).searchParams, category = params.get('category') || '', before = params.get('before') || '';
        if (category && !['Airdrop','NFT','Testnet','Other'].includes(category) || !validDeadline(before)) return send(res, 400, view('Invalid filter', ''));
        const list = db.prepare(`SELECT o.id,s.title,s.deadline,s.category,p.name,p.status,s.source FROM opportunities o JOIN submissions s ON s.id=o.submission_id JOIN projects p ON p.id=o.project_id WHERE (?='' OR s.category=?) AND (?='' OR s.deadline<>'' AND s.deadline<=?) ORDER BY s.deadline='',s.deadline,o.id DESC`).all(category,category,before,before);
        return send(res, 200, view('Opportunities', '<form method="get"><label>Category<select name="category"><option value="">All</option><option>Airdrop</option><option>NFT</option><option>Testnet</option><option>Other</option></select></label>' + field('before', 'Deadline on or before', 'date') + '<button>Filter</button></form>' + rows(list.map(x => `<li class="row plain"><div><h3><a href="/opportunities/${x.id}">${escape(x.title)}</a> <span class="tag">${escape(x.category || 'Other')}</span></h3>${facts([['Project', escape(x.name)], ['Status', escape(x.status)], ['Deadline', escape(x.deadline || 'Unknown')], ['Source', link(x.source)]])}</div></li>`), 'No reviewed opportunities yet.')));
      }
      m = path.match(/^\/opportunities\/(\d+)$/);
      if (m && !post) {
        const x = db.prepare('SELECT o.id,s.title,s.source,s.deadline,s.tasks,s.category,s.x_url,s.discord_url,s.website_url,s.marketplace_url,s.created_at,p.id project_id,p.name,p.status FROM opportunities o JOIN submissions s ON s.id=o.submission_id JOIN projects p ON p.id=o.project_id WHERE o.id=?').get(Number(m[1])); if (!x) return send(res, 404, view('Not found', ''));
        const tasks = x.tasks.split('\n').map(t => t.trim()).filter(Boolean);
        const progress = db.prepare('SELECT task_number,status FROM task_progress WHERE member_id=? AND opportunity_id=?').all(user, x.id);
        const ext = [['X', x.x_url], ['Discord', x.discord_url], ['Website', x.website_url], ['Marketplace', x.marketplace_url]].map(([k, u]) => [k, externalLink(u, 'Open')]);
        return send(res, 200, view(x.title, `${facts([['Project', `<a href="/projects/${x.project_id}">${escape(x.name)}</a>`], ['Status', escape(x.status)], ['Category', escape(x.category || 'Other')], ['Deadline', escape(x.deadline || 'Unknown')], ['Official source', link(x.source)], ...ext], true)}<p class="fine">${ruleChecks(x).split(' · ').join('. ')}. Submitted ${escape(x.created_at)} UTC.</p>${tasks.length ? '<h2>Tasks</h2>' : ''}${rows(tasks.map((t, i) => { const done = progress.find(p => p.task_number === i)?.status === 'done'; return `<li class="row plain"><div><p>${escape(t)}</p><p class="meta">${done ? '<span class="state done">done</span>' : '<span class="state">todo</span>'}</p>${form(`/tasks/${x.id}/${i}`, `<input type="hidden" name="status" value="${done ? 'todo' : 'done'}">`, done ? 'Reset' : 'Mark done').replace('<form ', `<form class="${done ? 'quiet' : ''}" `)}</div></li>`; }), '')}`));
      }
      m = path.match(/^\/tasks\/(\d+)\/(\d+)$/);
      if (m && post) {
        const x = db.prepare('SELECT s.tasks FROM opportunities o JOIN submissions s ON s.id=o.submission_id WHERE o.id=?').get(Number(m[1]));
        if (!x || !['todo','done'].includes(data.status) || !x.tasks.split('\n').map(t => t.trim()).filter(Boolean)[Number(m[2])]) return send(res, 400, view('Invalid task', ''));
        db.prepare('INSERT INTO task_progress(member_id,opportunity_id,task_number,status) VALUES(?,?,?,?) ON CONFLICT(member_id,opportunity_id,task_number) DO UPDATE SET status=excluded.status').run(user, Number(m[1]), Number(m[2]), data.status);
        return redirect(res, `/opportunities/${m[1]}`);
      }
      if (path === '/members/add' && post) {
        if (!admin) return send(res, 403, view('Forbidden', ''));
        if (!snowflake(data.id) || !['member', 'admin'].includes(data.role)) return send(res, 400, view('Invalid member', ''));
        db.prepare("INSERT INTO members(id,role,source) VALUES(?,?,'manual') ON CONFLICT(id) DO UPDATE SET role=excluded.role, source='manual'").run(data.id, data.role);
        db.prepare('INSERT INTO audit(actor,action,target) VALUES(?,?,?)').run(user, `member_${data.role}`, data.id); return redirect(res, '/members');
      }
      m = path.match(/^\/members\/([^/]+)$/);
      if (m && post) {
        if (!admin) return send(res, 403, view('Forbidden', ''));
        const id = m[1], action = data.role;
        if (!snowflake(id) && !testMode) return send(res, 400, view('Invalid Discord ID', ''));
        if (!['member', 'admin', 'remove', 'block', 'unblock'].includes(action) || id === user && action !== 'admin') return send(res, 400, view('Invalid role', ''));
        if (action === 'remove') db.prepare('DELETE FROM members WHERE id=?').run(id);
        else if (action === 'block') db.prepare("INSERT INTO members(id,role,blocked) VALUES(?,'member',1) ON CONFLICT(id) DO UPDATE SET blocked=1").run(id);
        else if (action === 'unblock') db.prepare('UPDATE members SET blocked=0 WHERE id=?').run(id);
        else db.prepare("INSERT INTO members(id,role,source) VALUES(?,?,'manual') ON CONFLICT(id) DO UPDATE SET role=excluded.role, source='manual'").run(id, action);
        db.prepare('INSERT INTO audit(actor,action,target) VALUES(?,?,?)').run(user, `member_${action}`, id); return redirect(res, '/members');
      }
      if (path === '/progress' && !post) {
        if (!admin) return send(res, 403, view('Forbidden', ''));
        const rows = db.prepare(`SELECT m.id, COUNT(t.opportunity_id) tracked, SUM(CASE WHEN t.status='done' THEN 1 ELSE 0 END) done FROM members m LEFT JOIN task_progress t ON t.member_id=m.id WHERE m.role='member' GROUP BY m.id ORDER BY m.id`).all();
        return send(res, 200, view('Member task usage', '<p>Checklist activity is not proof of task completion or reward eligibility.</p>' + rows.map(x => `<article>${escape(x.id)} · ${x.done} / ${x.tracked} tracked tasks marked done</article>`).join('')));
      }
      if (path === '/members' && !post) {
        if (!admin) return send(res, 403, view('Forbidden', ''));
        const actions = '<label>Action<select name="role"><option value="member">Keep as member (manual)</option><option value="admin">Make admin</option><option value="block">Block</option><option value="unblock">Unblock</option><option value="remove">Remove</option></select></label>';
        const rows = db.prepare('SELECT * FROM members ORDER BY blocked DESC, role, id').all();
        const access = (guildId ? `<p>Discord members with ${memberRoleIds.length ? 'a member role' : 'any role'} get in automatically and are re-checked every 24 hours. Manual members and admins stay even without the role. Removing a Discord member only lasts until they log in again; use Block to keep someone out.</p>` : '<p>Discord server check is off (no DISCORD_GUILD_ID), so only manually added members get in.</p>')
          + (genesis ? `<p>Holders of the ${escape(genesis.config.name)} (contract <code>${escape(genesis.config.contract)}</code>, chain ${genesis.config.chainId}) also get in after verifying the wallet that holds it, and are re-checked every 24 hours.</p>` : '<p>Genesis NFT access is off (GENESIS_NFT_CONTRACT, GENESIS_NFT_CHAIN_ID and GENESIS_NFT_RPC_URL are not set).</p>');
        const via = { discord: 'via Discord role', nft: 'via genesis NFT', manual: 'manual' };
        return send(res, 200, view('Members', access + form('/members/add', field('id', 'Discord user ID', 'text', true) + '<label>Role<select name="role"><option>member</option><option>admin</option></select></label>', 'Add manually') + rows.map(x => `<article>${escape(x.id)}${x.username ? ` · ${escape(x.username)}` : ''} · ${escape(x.role)} · ${via[x.source] || 'manual'}${x.blocked ? ' · BLOCKED' : ''}${x.checked_at ? ` · checked ${escape(x.checked_at.slice(0, 16).replace('T', ' '))} UTC` : ''}${x.id === user ? '' : form(`/members/${escape(x.id)}`, actions, 'Apply')}</article>`).join('')));
      }
      return send(res, 404, view('Not found', ''));
    } catch (e) { console.error('request error:', e); send(res, 500, page('Server error', '<p>Try again later.</p>')); }
  });
  return Object.assign(server, { db });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { SESSION_SECRET, ORIGIN, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_GUILD_ID, DISCORD_MEMBER_ROLE_IDS, ADMIN_DISCORD_IDS, DB_PATH, PORT, POINTS_PER_APPROVED_SUBMISSION } = process.env;
  const genesis = genesisConfig(process.env);
  const list = x => (x || '').split(',').map(s => s.trim()).filter(Boolean);
  const app = createApp({ dbPath: DB_PATH || 'radar.db', adminIds: list(ADMIN_DISCORD_IDS), secret: SESSION_SECRET, origin: ORIGIN, clientId: DISCORD_CLIENT_ID, clientSecret: DISCORD_CLIENT_SECRET, guildId: (DISCORD_GUILD_ID || '').trim(), memberRoleIds: list(DISCORD_MEMBER_ROLE_IDS), submissionPoints: POINTS_PER_APPROVED_SUBMISSION ? Number(POINTS_PER_APPROVED_SUBMISSION) : DEFAULT_SUBMISSION_POINTS, genesis });
  app.listen(Number(PORT || 3000), '127.0.0.1', () => console.log(`ThreeLabs listening on 127.0.0.1:${PORT || 3000}`));
}
