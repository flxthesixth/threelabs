import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';
import { sendWatchlistDms, runReminders } from './reminders.mjs';

const ADMIN = '100000000000000099', ALICE = '100000000000000001', BOB = '100000000000000002', CAROL = '100000000000000003';
const TOKEN = 'MTIz.fake-bot-token.for-tests-only';
const ORIGIN = 'https://threelabs.test';

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'threelabs-watch-'));
  const app = createApp({ dbPath: join(dir, 'app.db'), adminIds: [ADMIN], secret: 's', origin: ORIGIN, testMode: true });
  app.listen(0, '127.0.0.1'); await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  for (const [id, username] of [[ALICE, 'alice'], [BOB, 'bob'], [CAROL, 'carol']]) app.db.prepare("INSERT INTO members(id,role,username) VALUES(?,'member',?)").run(id, username);
  const get = (user, path) => fetch(base + path, { redirect: 'manual', headers: { 'x-test-user': user } });
  const post = (user, path, data = {}) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'x-test-user': user, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  return { app, db: app.db, get, post, close: async () => { await new Promise(r => app.close(r)); app.db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

// Fake Discord bot API. `discord.refuse` holds member IDs whose DMs are closed (Discord answers 403, code 50007).
function fakeDiscord() {
  const discord = { refuse: new Set(), sent: [], opened: [], limited: 0, headers: [] };
  discord.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    discord.headers.push(options.headers.authorization);
    const json = (status, data) => ({ ok: status < 300, status, json: async () => data });
    if (discord.limited > 0) { discord.limited--; return json(429, { retry_after: 0.01 }); }
    if (url === 'https://discord.com/api/v10/users/@me/channels') { discord.opened.push(body.recipient_id); return json(200, { id: `5${body.recipient_id.slice(1)}` }); }
    const m = url.match(/\/channels\/(\d+)\/messages$/);
    if (m) {
      const member = `1${m[1].slice(1)}`;
      if (discord.refuse.has(member)) return json(403, { code: 50007, message: 'Cannot send messages to this user' });
      discord.sent.push({ member, content: body.content, allowed_mentions: body.allowed_mentions });
      return json(200, { id: '1' });
    }
    throw new Error(`unexpected ${url}`);
  };
  return discord;
}

test('members follow and unfollow projects from project and mint pages', async () => {
  const t = await setup();
  try {
    const pid = t.db.prepare("INSERT INTO projects(name) VALUES('Rise')").run().lastInsertRowid;
    const mid = t.db.prepare("INSERT INTO mints(project_id,phase,starts_at,created_by) VALUES(?,'WL',?,?)").run(pid, new Date(Date.now() + 86400000 * 3).toISOString(), ADMIN).lastInsertRowid;
    assert.match(await (await t.get(ALICE, `/projects/${pid}`)).text(), /action="\/watchlist\/follow"[\s\S]*Follow Rise/);
    assert.match(await (await t.get(ALICE, `/mints/${mid}`)).text(), /Follow Rise/);
    const follow = await t.post(ALICE, '/watchlist/follow', { project_id: pid, next: `/mints/${mid}` });
    assert.equal(follow.status, 303);
    assert.equal(follow.headers.get('location'), `/mints/${mid}`);
    assert.equal((await t.post(ALICE, '/watchlist/follow', { project_id: pid, next: 'https://evil.test' })).headers.get('location'), '/watchlist', 'only site pages as next');
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM watchlist').get().n, 1, 'following twice keeps one row');
    assert.match(await (await t.get(ALICE, `/projects/${pid}`)).text(), /Unfollow Rise/);
    const list = await (await t.get(ALICE, '/watchlist')).text();
    assert.match(list, /Projects you follow[\s\S]*Rise/);
    assert.match(list, new RegExp(`/mints/${mid}`), 'the watchlist shows the followed project\'s next mints');
    assert.match(await (await t.get(ALICE, '/mine')).text(), /Following[\s\S]*Rise/);
    assert.doesNotMatch(await (await t.get(BOB, '/watchlist')).text(), /href="\/projects\/1"/, 'each member sees only their own list');
    assert.equal((await t.post(ALICE, '/watchlist/follow', { project_id: 999 })).status, 404);
    assert.equal((await t.post(ALICE, '/watchlist/unfollow', { project_id: pid, next: '/watchlist' })).status, 303);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM watchlist').get().n, 0);
  } finally { await t.close(); }
});

test('followers get a DM 24 hours and 1 hour before a mint, once each, and closed DMs are not retried', async () => {
  const t = await setup();
  try {
    const rise = t.db.prepare("INSERT INTO projects(name) VALUES('Rise')").run().lastInsertRowid;
    const other = t.db.prepare("INSERT INTO projects(name) VALUES('Other')").run().lastInsertRowid;
    t.db.prepare("INSERT INTO mints(project_id,phase,starts_at,price,created_by) VALUES(?,'WL','2030-01-01T23:00:00.000Z','0.01 ETH',?)").run(rise, ADMIN);
    t.db.prepare("INSERT INTO mints(project_id,phase,starts_at,created_by) VALUES(?,'Public','2030-01-01T20:00:00.000Z',?)").run(other, ADMIN);
    for (const id of [ALICE, BOB, CAROL]) t.db.prepare('INSERT INTO watchlist(member_id,project_id) VALUES(?,?)').run(id, rise);
    t.db.prepare('UPDATE members SET blocked=1 WHERE id=?').run(CAROL);
    const discord = fakeDiscord(); discord.refuse.add(BOB);
    const run = at => sendWatchlistDms(t.db, { botToken: TOKEN, origin: ORIGIN, now: new Date(at), fetcher: discord.fetch, sleep: async () => {} });

    assert.equal(await run('2030-01-01T00:00:00Z'), 1, 'only Alice: Bob has DMs closed, Carol is blocked, nobody follows Other');
    assert.equal(discord.sent[0].member, ALICE);
    assert.match(discord.sent[0].content, /^Mint reminder: Rise WL starts in 23 hours, 2 Jan 2030, 07:00 WITA, price 0\.01 ETH\.\nhttps:\/\/threelabs\.test\/mints\/1\nYou get this because you follow Rise/);
    assert.deepEqual(discord.sent[0].allowed_mentions, { parse: [] });
    assert.ok(discord.headers.every(h => h === `Bot ${TOKEN}`));
    assert.equal(t.db.prepare("SELECT status FROM dm_log WHERE member_id=?").get(BOB).status, 'refused');
    assert.match(await (await t.get(BOB, '/watchlist')).text(), /did not deliver a reminder/);

    assert.equal(await run('2030-01-01T00:10:00Z'), 0, 'no repeats, and Bob is not retried for the same reminder');
    assert.equal(discord.opened.filter(id => id === ALICE).length, 1, 'the DM channel is opened once and reused');
    assert.equal(await run('2030-01-01T22:10:00Z'), 1, 'the 1 hour reminder');
    assert.match(discord.sent.at(-1).content, /starts in 50 minutes/);

    t.db.prepare('DELETE FROM watchlist WHERE member_id=?').run(ALICE);
    t.db.prepare("UPDATE mints SET starts_at='2030-01-03T23:00:00.000Z' WHERE project_id=?").run(rise);
    assert.equal(await run('2030-01-03T00:00:00Z'), 0, 'unfollowed members get nothing');
  } finally { await t.close(); }
});

test('the DM sender waits out a rate limit, and refuses a missing or bad token', async () => {
  const t = await setup();
  try {
    const rise = t.db.prepare("INSERT INTO projects(name) VALUES('Rise')").run().lastInsertRowid;
    t.db.prepare("INSERT INTO mints(project_id,phase,starts_at,created_by) VALUES(?,'WL','2030-01-01T23:00:00.000Z',?)").run(rise, ADMIN);
    t.db.prepare('INSERT INTO watchlist(member_id,project_id) VALUES(?,?)').run(ALICE, rise);
    const discord = fakeDiscord(); discord.limited = 1;
    const waits = [];
    assert.equal(await sendWatchlistDms(t.db, { botToken: TOKEN, origin: ORIGIN, now: new Date('2030-01-01T00:00:00Z'), fetcher: discord.fetch, sleep: async ms => waits.push(ms) }), 1);
    assert.deepEqual(waits, [10]);
    await assert.rejects(sendWatchlistDms(t.db, { botToken: '', origin: ORIGIN }), /DISCORD_BOT_TOKEN/);
    await assert.rejects(runReminders(t.db, { origin: ORIGIN }), /DISCORD_WEBHOOK_URL, DISCORD_BOT_TOKEN/);
    const result = await runReminders(t.db, { botToken: TOKEN, origin: ORIGIN, now: new Date('2030-01-01T00:00:00Z'), fetcher: discord.fetch, sleep: async () => {} });
    assert.deepEqual(result, { deadlines: 0, events: 0, dms: 0 }, 'bot only: no webhook posts, and the DM was already sent');
  } finally { await t.close(); }
});

test('admins download winner wallets only, for the project team', async () => {
  const t = await setup();
  try {
    const now = new Date().toISOString();
    const id = t.db.prepare("INSERT INTO raffles(title,prize,winner_count,opens_at,closes_at,seed,seed_hash,created_by,status,drawn_at,needs_wallet) VALUES('WL','3 WL',3,?,?,'00','x',?,'drawn',?,1)").run(now, now, ADMIN, now).lastInsertRowid;
    const wallets = { [ALICE]: ['0x' + 'a'.repeat(40), 1], [BOB]: ['0x' + 'b'.repeat(40), 0], [CAROL]: ['', 0] };
    for (const [member, [wallet, verified]] of Object.entries(wallets)) t.db.prepare('INSERT INTO raffle_entries(raffle_id,member_id,wallet,wallet_verified) VALUES(?,?,?,?)').run(id, member, wallet, verified);
    [BOB, ALICE, CAROL].forEach((member, i) => t.db.prepare('INSERT INTO raffle_winners(raffle_id,rank,member_id) VALUES(?,?,?)').run(id, i + 1, member));
    assert.equal((await t.get(ALICE, `/raffles/${id}/wallets.csv`)).status, 403);
    const res = await t.get(ADMIN, `/raffles/${id}/wallets.csv`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /raffle-\d+-wallets\.csv/);
    assert.equal(await res.text(), `wallet\n0x${'b'.repeat(40)}\n0x${'a'.repeat(40)}\n`, 'winner order, no Discord IDs or names, winners without a wallet left out');
    const page = await (await t.get(ADMIN, `/raffles/${id}`)).text();
    assert.match(page, /Winner wallets only \(CSV\)/);
    assert.match(page, /2 of 3 winners have a wallet, 1 of them typed in before wallet verification/);
    assert.doesNotMatch(await (await t.get(ALICE, `/raffles/${id}`)).text(), /wallets\.csv/);
    const open = t.db.prepare("INSERT INTO raffles(title,prize,winner_count,opens_at,closes_at,seed,seed_hash,created_by) VALUES('Open','x',1,?,?,'00','x',?)").run(now, new Date(Date.now() + 3600000).toISOString(), ADMIN).lastInsertRowid;
    assert.equal((await t.get(ADMIN, `/raffles/${open}/wallets.csv`)).status, 409);
  } finally { await t.close(); }
});
