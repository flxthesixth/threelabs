import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';

const GUILD = '900000000000000001', ROLE = '900000000000000002', OTHER_ROLE = '900000000000000003';
const ALICE = '100000000000000001', ADMIN = '100000000000000099';

// Fake Discord: `discord.member` is the guild member response (null = not in server, 'error' = Discord failure).
async function setup({ guildId = GUILD, memberRoleIds = [ROLE] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'threelabs-access-'));
  const discord = { id: ALICE, member: { roles: [ROLE] }, calls: [] };
  const fetcher = async (url, options = {}) => {
    discord.calls.push(String(url));
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (url.endsWith('/oauth2/token')) return json(200, { access_token: 'token' });
    if (url.endsWith('/users/@me')) return json(200, { id: discord.id, username: 'alice' });
    if (url.includes('/guilds/')) return discord.member === 'error' ? json(500, {}) : discord.member ? json(200, discord.member) : json(404, { code: 10004 });
    throw new Error(`unexpected ${url}`);
  };
  const app = createApp({ dbPath: join(dir, 'app.db'), adminIds: [ADMIN], secret: 'test-secret', origin: 'http://127.0.0.1:4000', clientId: 'client', clientSecret: 'secret', guildId, memberRoleIds, fetcher, testMode: true });
  app.listen(0, '127.0.0.1'); await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  const request = (path, options = {}) => fetch(base + path, { redirect: 'manual', ...options });
  const as = (user, path, options = {}) => request(path, { ...options, headers: { 'x-test-user': user, ...(options.headers || {}) } });
  const postAs = (user, path, data) => as(user, path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  const login = async (next = '') => {
    const start = await request(`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`);
    const location = new URL(start.headers.get('location'));
    const stateCookie = start.headers.get('set-cookie').split(';')[0];
    const callback = await request(`/callback?code=abc&state=${location.searchParams.get('state')}`, { headers: { cookie: stateCookie } });
    return { start, location, callback };
  };
  const row = id => app.db.prepare('SELECT * FROM members WHERE id=?').get(id);
  return { app, discord, request, as, postAs, login, row, close: async () => { await new Promise(r => app.close(r)); app.db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('login asks Discord for server membership and lets role holders in automatically', async () => {
  const t = await setup();
  try {
    const { location, callback } = await t.login('/projects');
    assert.equal(location.searchParams.get('scope'), 'identify guilds.members.read');
    assert.equal(location.searchParams.get('prompt'), null);
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get('location'), '/projects');
    assert.match(callback.headers.get('set-cookie'), /radar_session=/);
    const member = t.row(ALICE);
    assert.equal(member.source, 'discord');
    assert.equal(member.role, 'member');
    assert.equal(member.username, 'alice');
    assert.ok(member.checked_at);
    assert.ok(t.discord.calls.some(u => u.endsWith(`/users/@me/guilds/${GUILD}/member`)));
  } finally { await t.close(); }
});

test('people outside the server or without the member role stay out', async () => {
  const t = await setup();
  try {
    t.discord.member = null;
    assert.equal((await t.login()).callback.status, 403);
    t.discord.member = { roles: [OTHER_ROLE] };
    const { callback } = await t.login();
    assert.equal(callback.status, 403);
    assert.match(await callback.text(), /member role/);
    assert.equal(t.row(ALICE), undefined);
  } finally { await t.close(); }
});

test('with no member roles configured, any server member gets in', async () => {
  const t = await setup({ memberRoleIds: [] });
  try {
    t.discord.member = { roles: [] };
    assert.equal((await t.login()).callback.status, 303);
  } finally { await t.close(); }
});

test('losing the role removes access at the next check and is audited', async () => {
  const t = await setup();
  try {
    assert.equal((await t.login()).callback.status, 303);
    t.discord.member = { roles: [] };
    assert.equal((await t.login()).callback.status, 403);
    assert.equal(t.row(ALICE), undefined);
    assert.deepEqual(t.app.db.prepare("SELECT action FROM audit WHERE target=? ORDER BY id").all(ALICE).map(x => x.action), ['member_auto_join', 'member_auto_revoke']);
  } finally { await t.close(); }
});

test('daily re-check: a stale Discord member is sent back through a consent-free Discord login', async () => {
  const t = await setup();
  try {
    assert.equal((await t.login()).callback.status, 303);
    assert.equal((await t.as(ALICE, '/opportunities')).status, 200);
    t.app.db.prepare('UPDATE members SET checked_at=? WHERE id=?').run(new Date(Date.now() - 25 * 3600 * 1000).toISOString(), ALICE);
    const get = await t.as(ALICE, '/opportunities');
    assert.equal(get.status, 303);
    assert.equal(get.headers.get('location'), '/login?next=%2Fopportunities');
    assert.equal((await t.postAs(ALICE, '/submissions', { title: 'x' })).status, 401);
    const relogin = await t.as(ALICE, '/login?next=%2Fopportunities');
    assert.equal(new URL(relogin.headers.get('location')).searchParams.get('prompt'), 'none');
  } finally { await t.close(); }
});

test('manual members and admins get in without a Discord role; blocks win over everything', async () => {
  const t = await setup();
  try {
    t.discord.member = null;
    t.app.db.prepare("INSERT INTO members(id,role,source) VALUES(?,'member','manual')").run(ALICE);
    t.discord.calls.length = 0;
    assert.equal((await t.login()).callback.status, 303);
    assert.deepEqual(JSON.parse(t.row(ALICE).roles), [], 'manual members get in without being in the server; their roles are still read');
    t.discord.member = 'error';
    assert.equal((await t.login()).callback.status, 303, 'a Discord outage does not lock out manual members');
    t.discord.member = { roles: [OTHER_ROLE] };
    assert.equal((await t.login()).callback.status, 303);
    assert.deepEqual(JSON.parse(t.row(ALICE).roles), [OTHER_ROLE], 'roles are stored for role-gated raffles');
    assert.equal((await t.postAs(ADMIN, `/members/${ALICE}`, { role: 'block' })).status, 303);
    assert.equal((await t.as(ALICE, '/opportunities')).status, 403, 'block applies to an open session at once');
    t.discord.member = { roles: [ROLE] };
    assert.equal((await t.login()).callback.status, 403, 'a blocked person cannot log back in with the role');
    assert.equal((await t.postAs(ADMIN, `/members/${ALICE}`, { role: 'unblock' })).status, 303);
    assert.equal((await t.as(ALICE, '/opportunities')).status, 200);
  } finally { await t.close(); }
});

test('admin can block someone who never logged in, and cannot block themselves', async () => {
  const t = await setup();
  try {
    assert.equal((await t.postAs(ADMIN, `/members/${ALICE}`, { role: 'block' })).status, 303);
    assert.equal((await t.login()).callback.status, 403);
    assert.equal((await t.postAs(ADMIN, `/members/${ADMIN}`, { role: 'block' })).status, 400);
  } finally { await t.close(); }
});

test('the add-member form reaches its own route', async () => {
  const t = await setup();
  try {
    assert.equal((await t.postAs(ADMIN, '/members/add', { id: ALICE, role: 'member' })).status, 303);
    assert.equal(t.row(ALICE).source, 'manual');
    const page = await (await t.as(ADMIN, '/members')).text();
    assert.match(page, /manual/);
    assert.equal((await t.as(ALICE, '/members')).status, 403);
  } finally { await t.close(); }
});

test('a Discord outage during the server check changes nothing', async () => {
  const t = await setup();
  try {
    t.discord.member = 'error';
    assert.equal((await t.login()).callback.status, 502);
    assert.equal(t.row(ALICE), undefined);
  } finally { await t.close(); }
});

test('without a server ID the site keeps the old whitelist-only behaviour', async () => {
  const t = await setup({ guildId: '', memberRoleIds: [] });
  try {
    const { location, callback } = await t.login();
    assert.equal(location.searchParams.get('scope'), 'identify');
    assert.equal(callback.status, 403);
    assert.ok(!t.discord.calls.some(u => u.includes('/guilds/')));
  } finally { await t.close(); }
});

test('login only redirects to local paths', async () => {
  const t = await setup();
  try {
    assert.equal((await t.login('//evil.example')).callback.headers.get('location'), '/opportunities');
    assert.equal((await t.login('https://evil.example')).callback.headers.get('location'), '/opportunities');
  } finally { await t.close(); }
});

test('navigation hides admin pages from members and member pages from visitors', async () => {
  const t = await setup();
  try {
    const home = await (await t.request('/')).text();
    assert.doesNotMatch(home, /href="\/reviews"/);
    assert.match(home, /href="\/login"/);
    assert.equal((await t.login()).callback.status, 303);
    const member = await (await t.as(ALICE, '/opportunities')).text();
    assert.match(member, /href="\/opportunities"/);
    assert.doesNotMatch(member, /href="\/members"/);
    assert.match(await (await t.as(ADMIN, '/opportunities')).text(), /href="\/members"/);
  } finally { await t.close(); }
});

test('bad config fails fast', () => {
  assert.throws(() => createApp({ dbPath: ':memory:', secret: 's', origin: 'http://x', guildId: 'abc' }), /DISCORD_GUILD_ID/);
  assert.throws(() => createApp({ dbPath: ':memory:', secret: 's', origin: 'http://x', guildId: GUILD, memberRoleIds: ['role'] }), /DISCORD_MEMBER_ROLE_IDS/);
});
