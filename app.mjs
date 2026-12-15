import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { escape, validUrl, validDeadline, onHost, link, field, form, redirect, send, page } from './lib/http.mjs';
import { verify, pack, cookie } from './lib/session.mjs';
import { authorizeUrl, exchangeCode, fetchProfile, fetchGuildMember, snowflake } from './lib/discord.mjs';
import { needsRecheck, memberRow, overrides, applyDiscordCheck } from './lib/access.mjs';

const extraLinks = x => `X: ${link(x.x_url)} · Discord: ${link(x.discord_url)} · Website: ${link(x.website_url)} · Marketplace: ${link(x.marketplace_url)}`;
const ruleChecks = x => `A: Source provided (identity unverified) · B: Identity: unverified · C: ${x.tasks?.trim() && x.deadline ? 'Tasks and deadline provided' : 'Tasks or deadline unverified'}`;
const safeNext = x => typeof x === 'string' && /^\/[a-z0-9/_-]{0,150}$/i.test(x) && !x.startsWith('//') && !['/login', '/callback', '/logout'].includes(x) ? x : '/opportunities';
const SESSION_DAYS = 7;

export function createApp({ dbPath = 'radar.db', adminIds = [], secret, origin, clientId, clientSecret, guildId = '', memberRoleIds = [], fetcher = fetch, testMode = false }) {
  if (!secret || !origin) throw new Error('SESSION_SECRET and ORIGIN required');
  if (guildId && !snowflake(guildId)) throw new Error('DISCORD_GUILD_ID must be a Discord ID');
  if (!memberRoleIds.every(snowflake)) throw new Error('DISCORD_MEMBER_ROLE_IDS must be comma-separated Discord IDs');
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
    members: { source: "TEXT NOT NULL DEFAULT 'manual'", blocked: 'INTEGER NOT NULL DEFAULT 0', checked_at: "TEXT NOT NULL DEFAULT ''", username: "TEXT NOT NULL DEFAULT ''" } };
  for (const [table, columns] of Object.entries(added)) for (const [column, type] of Object.entries(columns)) if (!db.prepare(`PRAGMA table_info(${table})`).all().some(x => x.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  for (const id of adminIds) db.prepare("INSERT INTO members(id,role) VALUES(?,'admin') ON CONFLICT(id) DO UPDATE SET role='admin', blocked=0").run(id);
  const base = new URL(origin), secure = base.protocol === 'https:';
  const clearState = cookie('radar_state', '', { maxAge: 0, secure });
  const pending = id => `<p>Access is for threelabx members. Join the threelabx Discord server and get the member role, then log in again.</p>${id ? `<p>Your Discord ID: ${escape(id)}</p>` : ''}<p><a href="/login">Login with Discord</a></p>`;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, base), path = url.pathname;
      const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map(x => x.trim().split('=')));
      const session = verify(cookies.radar_session, secret);
      const user = testMode && req.socket.remoteAddress?.includes('127.0.0.1') && req.headers['x-test-user'] ? String(req.headers['x-test-user']) : session?.id;
      const row = user ? memberRow(db, user) : null;
      const member = row && !row.blocked ? row : null;
      const recheck = needsRecheck(member);
      const active = member && !recheck ? member : null;
      const admin = active?.role === 'admin';
      const view = (title, body) => page(title, body, { signedIn: Boolean(active), admin });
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
        let guildMember = null;
        if (!overrides(existing)) {
          if (!guildId) return send(res, 403, view('Access pending', `<p>Your Discord ID: ${escape(profile.id)}. Ask admin for whitelist access.</p>`));
          try { guildMember = await fetchGuildMember(accessToken, guildId, fetcher); }
          catch (e) { console.error(e.message); return send(res, 502, view('Discord error', '<p>Could not check your server membership. Try again in a minute.</p>')); }
        }
        const outcome = applyDiscordCheck(db, { profile, row: existing, guildMember, memberRoleIds });
        if (outcome !== 'granted') return send(res, 403, view('Access pending', pending(profile.id)));
        res.setHeader('set-cookie', [clearState, cookie('radar_session', pack({ id: profile.id, exp: Date.now() + SESSION_DAYS * 86400000 }, secret), { maxAge: SESSION_DAYS * 86400, secure })]);
        return redirect(res, safeNext(stateCookie.next));
      }
      if (path === '/logout' && post) {
        if (req.headers.origin !== origin && !testMode) return send(res, 403, view('Forbidden', '<p>Invalid origin.</p>'));
        res.setHeader('set-cookie', cookie('radar_session', '', { maxAge: 0, secure })); return redirect(res, '/');
      }
      if (path === '/') return send(res, 200, view('ThreeLabs', active ? '<p>Curated opportunities and auditable project history.</p><p><a href="/opportunities">Open opportunities</a></p>' : '<p>Members only. Log in with the Discord account you use in the threelabx server.</p><p><a href="/login">Login with Discord</a></p>'));
      if (!user) return send(res, 401, view('Login required', '<a href="/login">Login with Discord</a>'));
      if (row?.blocked) return send(res, 403, view('Access blocked', '<p>Your access was removed by an admin.</p>'));
      if (!member) return send(res, 403, view('Access pending', pending(user)));
      if (recheck) return post ? send(res, 401, view('Login again', '<p>Your daily membership check is due.</p><p><a href="/login">Login with Discord</a></p>')) : redirect(res, `/login?next=${encodeURIComponent(path)}`);
      if (post && req.headers.origin !== origin && !testMode) return send(res, 403, view('Forbidden', '<p>Invalid origin.</p>'));
      if (post && req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, view('Forbidden', '<p>Invalid origin.</p>'));
      let data;
      if (post) {
        if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return send(res, 415, view('Unsupported input', ''));
        let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 15000) return send(res, 413, view('Too large', '')); }
        data = Object.fromEntries(new URLSearchParams(body));
      }
      if (path === '/mine' && !post) return send(res, 200, view('My submissions', db.prepare('SELECT title,status,created_at FROM submissions WHERE submitter=? ORDER BY id DESC').all(user).map(x => `<article>${escape(x.title)} · ${escape(x.status)} · ${escape(x.created_at)}</article>`).join('') || '<p>No submissions yet.</p>'));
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
          }
          db.prepare('INSERT INTO audit(actor,action,target) VALUES(?,?,?)').run(user, data.decision, `submission:${x.id}`);
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        return redirect(res, '/reviews');
      }
      if (path === '/opportunities') {
        const params = new URL(req.url, base).searchParams, category = params.get('category') || '', before = params.get('before') || '';
        if (category && !['Airdrop','NFT','Testnet','Other'].includes(category) || !validDeadline(before)) return send(res, 400, view('Invalid filter', ''));
        const rows = db.prepare(`SELECT o.id,s.title,s.deadline,s.category,p.name,p.status,s.source FROM opportunities o JOIN submissions s ON s.id=o.submission_id JOIN projects p ON p.id=o.project_id WHERE (?='' OR s.category=?) AND (?='' OR s.deadline<>'' AND s.deadline<=?) ORDER BY s.deadline='',s.deadline,o.id DESC`).all(category,category,before,before);
        return send(res, 200, view('Opportunities', '<form method="get"><label>Category<select name="category"><option value="">All</option><option>Airdrop</option><option>NFT</option><option>Testnet</option><option>Other</option></select></label>' + field('before', 'Deadline on or before', 'date') + '<button>Filter</button></form>' + (rows.map(x => `<article><h2><a href="/opportunities/${x.id}">${escape(x.title)}</a></h2><p>${escape(x.name)} · ${escape(x.category || 'Other')} · ${escape(x.status)} · Deadline: ${escape(x.deadline || 'Unknown')}</p>${link(x.source)}</article>`).join('') || '<p>No reviewed opportunities yet.</p>')));
      }
      m = path.match(/^\/opportunities\/(\d+)$/);
      if (m && !post) {
        const x = db.prepare('SELECT o.id,s.title,s.source,s.deadline,s.tasks,s.category,s.x_url,s.discord_url,s.website_url,s.marketplace_url,s.created_at,p.id project_id,p.name,p.status FROM opportunities o JOIN submissions s ON s.id=o.submission_id JOIN projects p ON p.id=o.project_id WHERE o.id=?').get(Number(m[1])); if (!x) return send(res, 404, view('Not found', ''));
        const tasks = x.tasks.split('\n').map(t => t.trim()).filter(Boolean);
        const progress = db.prepare('SELECT task_number,status FROM task_progress WHERE member_id=? AND opportunity_id=?').all(user, x.id);
        return send(res, 200, view(x.title, `<p><a href="/projects/${x.project_id}">${escape(x.name)}</a> · ${escape(x.status)} · ${escape(x.category || 'Other')} · Deadline ${escape(x.deadline || 'Unknown')} · ${link(x.source)}</p><p>${extraLinks(x)}</p><p>${ruleChecks(x)} · Submitted: ${escape(x.created_at)}</p>${tasks.map((t, i) => { const done = progress.find(p => p.task_number === i)?.status === 'done'; return `<article>${escape(t)} · ${done ? 'done' : 'todo'}${form(`/tasks/${x.id}/${i}`, `<input type="hidden" name="status" value="${done ? 'todo' : 'done'}">`, done ? 'Reset' : 'Mark done')}</article>`; }).join('')}`));
      }
      m = path.match(/^\/tasks\/(\d+)\/(\d+)$/);
      if (m && post) {
        const x = db.prepare('SELECT s.tasks FROM opportunities o JOIN submissions s ON s.id=o.submission_id WHERE o.id=?').get(Number(m[1]));
        if (!x || !['todo','done'].includes(data.status) || !x.tasks.split('\n').map(t => t.trim()).filter(Boolean)[Number(m[2])]) return send(res, 400, view('Invalid task', ''));
        db.prepare('INSERT INTO task_progress(member_id,opportunity_id,task_number,status) VALUES(?,?,?,?) ON CONFLICT(member_id,opportunity_id,task_number) DO UPDATE SET status=excluded.status').run(user, Number(m[1]), Number(m[2]), data.status);
        return redirect(res, `/opportunities/${m[1]}`);
      }
      if (path === '/projects') {
        const params = new URL(req.url, base).searchParams, q = (params.get('q') || '').slice(0, 100), status = params.get('status') || '';
        const rows = db.prepare(`SELECT * FROM projects WHERE (name LIKE ? OR x_url LIKE ?) AND (?='' OR status=?) ORDER BY name`).all(`%${q}%`, `%${q}%`, status, status);
        return send(res, 200, view('Project history', '<form method="get" action="/projects"><label>Project / X account<input name="q" value="' + escape(q) + '"></label><label>Status<select name="status"><option value="">All</option><option>needs review</option><option>verified</option><option>high risk</option></select></label><button>Filter</button></form>' + (rows.map(x => `<article><a href="/projects/${x.id}">${escape(x.name)}</a> · ${escape(x.status)} · ${link(x.x_url)}</article>`).join('') || '<p>No matching projects.</p>')));
      }
      m = path.match(/^\/projects\/(\d+)$/);
      if (m && !post) {
        const x = db.prepare('SELECT * FROM projects WHERE id=?').get(Number(m[1])); if (!x) return send(res, 404, view('Not found', ''));
        const evidence = db.prepare('SELECT * FROM evidence WHERE project_id=? ORDER BY id DESC').all(x.id);
        return send(res, 200, view(x.name, `<p>Status: ${escape(x.status)} · Checked: ${escape(x.checked_at)} · ${link(x.x_url)}</p><p>${escape(x.notes)}</p><h2>Evidence history</h2>${evidence.map(e => `<article>${escape(e.checked_at)} · ${escape(e.note)} · ${link(e.source)}</article>`).join('')}${admin ? form(`/projects/${x.id}`, '<label>Status<select name="status"><option>needs review</option><option>verified</option><option>high risk</option></select></label>' + field('source', 'Evidence URL', 'url', true) + field('note', 'Reason', 'text', true) + field('x_url', 'X account URL', 'url'), 'Record review') : ''}`));
      }
      if (m && post) {
        if (!admin) return send(res, 403, view('Forbidden', ''));
        const x = db.prepare('SELECT id FROM projects WHERE id=?').get(Number(m[1])); if (!x) return send(res, 404, view('Not found', ''));
        if (!['needs review','verified','high risk'].includes(data.status) || !validUrl(data.source) || !data.note?.trim() || data.note.length > 500 || (data.x_url && !validUrl(data.x_url))) return send(res, 400, view('Invalid review', ''));
        db.exec('BEGIN IMMEDIATE'); try {
          db.prepare(`UPDATE projects SET status=?,notes=?,checked_at=CURRENT_TIMESTAMP,x_url=CASE WHEN ?='' THEN x_url ELSE ? END WHERE id=?`).run(data.status,data.note,data.x_url || '',data.x_url || '',x.id);
          db.prepare('INSERT INTO evidence(project_id,source,note,author) VALUES(?,?,?,?)').run(x.id,data.source,data.note,user);
          db.prepare('INSERT INTO audit(actor,action,target) VALUES(?,?,?)').run(user,'project_review',`project:${x.id}`);
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        return redirect(res, `/projects/${x.id}`);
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
        const access = guildId ? `<p>Discord members with ${memberRoleIds.length ? 'a member role' : 'any role'} get in automatically and are re-checked every 24 hours. Manual members and admins stay even without the role. Removing a Discord member only lasts until they log in again; use Block to keep someone out.</p>` : '<p>Discord server check is off (no DISCORD_GUILD_ID), so only manually added members get in.</p>';
        return send(res, 200, view('Members', access + form('/members/add', field('id', 'Discord user ID', 'text', true) + '<label>Role<select name="role"><option>member</option><option>admin</option></select></label>', 'Add manually') + rows.map(x => `<article>${escape(x.id)}${x.username ? ` · ${escape(x.username)}` : ''} · ${escape(x.role)} · ${x.source === 'discord' ? 'via Discord role' : 'manual'}${x.blocked ? ' · BLOCKED' : ''}${x.checked_at ? ` · checked ${escape(x.checked_at.slice(0, 16).replace('T', ' '))} UTC` : ''}${x.id === user ? '' : form(`/members/${escape(x.id)}`, actions, 'Apply')}</article>`).join('')));
      }
      return send(res, 404, view('Not found', ''));
    } catch (e) { console.error('request error:', e); send(res, 500, page('Server error', '<p>Try again later.</p>')); }
  });
  return Object.assign(server, { db });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { SESSION_SECRET, ORIGIN, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_GUILD_ID, DISCORD_MEMBER_ROLE_IDS, ADMIN_DISCORD_IDS, DB_PATH, PORT } = process.env;
  const list = x => (x || '').split(',').map(s => s.trim()).filter(Boolean);
  const app = createApp({ dbPath: DB_PATH || 'radar.db', adminIds: list(ADMIN_DISCORD_IDS), secret: SESSION_SECRET, origin: ORIGIN, clientId: DISCORD_CLIENT_ID, clientSecret: DISCORD_CLIENT_SECRET, guildId: (DISCORD_GUILD_ID || '').trim(), memberRoleIds: list(DISCORD_MEMBER_ROLE_IDS) });
  app.listen(Number(PORT || 3000), '127.0.0.1', () => console.log(`ThreeLabs listening on 127.0.0.1:${PORT || 3000}`));
}
