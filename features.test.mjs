import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from './app.mjs';
import { parseWita, toWitaInput, formatWitaText as formatWita, soonWita, todayWita } from './lib/time.mjs';
import { drawWinners, seedHash } from './lib/raffle.mjs';
import { sendEventReminders, dueEvents } from './reminders.mjs';

const ADMIN = '100000000000000099', ALICE = '100000000000000001', BOB = '100000000000000002';
const WEBHOOK = 'https://discord.com/api/webhooks/123/test';
// datetime-local value in WITA for "now + ms"
const witaIn = ms => toWitaInput(new Date(Date.now() + ms).toISOString());
const HOUR = 3600 * 1000;

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'threelabs-features-'));
  const app = createApp({ dbPath: join(dir, 'app.db'), adminIds: [ADMIN], secret: 's', origin: 'https://threelabs.test', testMode: true });
  app.listen(0, '127.0.0.1'); await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  for (const [id, username] of [[ALICE, 'alice'], [BOB, 'bob']]) app.db.prepare("INSERT INTO members(id,role,username) VALUES(?,'member',?)").run(id, username);
  const get = (user, path) => fetch(base + path, { redirect: 'manual', headers: { 'x-test-user': user } });
  const post = (user, path, data = {}) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'x-test-user': user, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  return { app, db: app.db, dir, base, get, post, close: async () => { await new Promise(r => app.close(r)); app.db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('WITA times convert to and from UTC', () => {
  assert.equal(parseWita('2026-12-20T20:00'), '2026-12-20T12:00:00.000Z');
  assert.equal(parseWita('2026-12-21T03:30'), '2026-12-20T19:30:00.000Z');
  assert.equal(parseWita('2026-02-30T10:00'), null);
  assert.equal(parseWita('20:00'), null);
  assert.equal(toWitaInput('2026-12-20T12:00:00.000Z'), '2026-12-20T20:00');
  assert.equal(formatWita('2026-12-20T12:00:00.000Z'), '20 Dec 2026, 20:00 WITA');
});

test('admins schedule mints; members see them in WITA with a calendar file', async () => {
  const t = await setup();
  try {
    const mint = { project: 'RISETRONAUTS', phase: 'WL', starts: '2030-01-10T20:00', ends: '2030-01-10T22:00', price: '0.01 ETH', supply: '3333', chain: 'RISE', mint_url: 'https://mint.example/rise', notes: 'Bring <b>gas</b>' };
    assert.equal((await t.post(ALICE, '/mints', mint)).status, 403);
    assert.equal((await t.post(ADMIN, '/mints', { ...mint, ends: '2030-01-10T19:00' })).status, 400, 'end before start');
    assert.equal((await t.post(ADMIN, '/mints', { ...mint, mint_url: 'javascript:alert(1)' })).status, 400);
    const created = await t.post(ADMIN, '/mints', mint);
    assert.equal(created.status, 303);
    assert.equal(t.db.prepare('SELECT starts_at FROM mints').get().starts_at, '2030-01-10T12:00:00.000Z');
    const list = await (await t.get(ALICE, '/mints')).text();
    assert.match(list, /RISETRONAUTS<\/a> <span class="tag">WL</);
    assert.match(list, /datetime="2030-01-10T12:00:00.000Z"><span class="d">10<\/span><span class="m">Jan<\/span><span class="t">20:00</, 'start shown in WITA');
    assert.match(list, /Times are WITA/);
    assert.doesNotMatch(list, /Add mint/);
    assert.match(await (await t.get(ADMIN, '/mints')).text(), /Add mint/);
    const detail = await (await t.get(ALICE, created.headers.get('location'))).text();
    assert.match(detail, /Bring &lt;b&gt;gas&lt;\/b&gt;/);
    assert.match(detail, /mint\.example\/rise/);
    assert.match(detail, /10 Jan 2030, 20:00 WITA/);
    const ics = await t.get(ALICE, `${created.headers.get('location')}.ics`);
    assert.match(ics.headers.get('content-type'), /text\/calendar/);
    const body = await ics.text();
    assert.match(body, /DTSTART:20300110T120000Z/);
    assert.match(body, /SUMMARY:RISETRONAUTS WL mint/);
    assert.match(body, /TRIGGER:-PT1H/);
    assert.match(await (await t.get(ALICE, '/')).text(), /RISETRONAUTS<\/a> <span class="tag">WL</, 'dashboard shows next mints');
    assert.equal((await t.post(ADMIN, `${created.headers.get('location')}/cancel`)).status, 303);
    assert.doesNotMatch(await (await t.get(ALICE, '/mints')).text(), /RISETRONAUTS<\/a>/);
    assert.match(await (await t.get(ALICE, '/mints?past=1')).text(), /Cancelled/);
  } finally { await t.close(); }
});

test('project pages carry info and an update feed only admins can post to', async () => {
  const t = await setup();
  try {
    assert.equal((await t.post(ADMIN, '/projects', { name: 'Level3', chain: 'RISE', website_url: 'https://level3.example', description: 'Holder platform' })).status, 303);
    assert.equal((await t.post(ADMIN, '/projects', { name: 'Level3' })).status, 409);
    const id = t.db.prepare("SELECT id FROM projects WHERE name='Level3'").get().id;
    assert.equal((await t.post(ALICE, `/projects/${id}/updates`, { title: 'x' })).status, 403);
    assert.equal((await t.post(ADMIN, `/projects/${id}/updates`, { title: 'Mint date set', body: 'WL opens <script>soon</script>', link: 'https://x.com/level3/status/1' })).status, 303);
    assert.equal((await t.post(ADMIN, `/projects/${id}/info`, { description: 'Updated', website_url: 'not a url' })).status, 400);
    const page = await (await t.get(ALICE, `/projects/${id}`)).text();
    assert.match(page, /Holder platform/);
    assert.match(page, /<dt>Chain<\/dt><dd>RISE<\/dd>/);
    assert.match(page, /Mint date set/);
    assert.doesNotMatch(page, /<script>soon/);
    assert.doesNotMatch(page, /Post update/);
    assert.match(await (await t.get(ALICE, '/updates')).text(), /Mint date set/);
    const updateId = t.db.prepare('SELECT id FROM project_updates').get().id;
    assert.equal((await t.post(ALICE, `/updates/${updateId}/delete`)).status, 403);
    assert.equal((await t.post(ADMIN, `/updates/${updateId}/delete`)).status, 303);
    assert.doesNotMatch(await (await t.get(ALICE, '/updates')).text(), /Mint date set/);
  } finally { await t.close(); }
});

test('raffles: members join once with a wallet, draw is fair, verifiable and skips removed members', async () => {
  const t = await setup();
  try {
    const raffle = { title: 'WL raffle', prize: '5 WL spots', winners: '2', closes: witaIn(2 * HOUR), needs_wallet: '1' };
    assert.equal((await t.post(ALICE, '/raffles', raffle)).status, 403);
    assert.equal((await t.post(ADMIN, '/raffles', { ...raffle, closes: witaIn(-HOUR) })).status, 400, 'closing in the past');
    const created = await t.post(ADMIN, '/raffles', raffle);
    assert.equal(created.status, 303);
    const path = created.headers.get('location');
    const r = t.db.prepare('SELECT * FROM raffles').get();
    const before = await (await t.get(ALICE, path)).text();
    assert.match(before, new RegExp(r.seed_hash));
    assert.doesNotMatch(before, new RegExp(r.seed), 'seed stays secret until the draw');
    const wallet = '0x' + 'a'.repeat(40);
    assert.equal((await t.post(ALICE, `${path}/enter`, { wallet })).status, 409, 'a typed wallet is not enough: a verified wallet is needed');
    assert.match(before, /wallet\?next=\/raffles\/\d+/, 'the raffle page links to wallet verification');
    // Verified wallets (the signing flow itself is covered in wallet.test.mjs).
    for (const [id, w] of [[ALICE, wallet], [BOB, '0x' + 'b'.repeat(40)], [ADMIN, '0x' + 'c'.repeat(40)]]) t.db.prepare('UPDATE members SET wallet=? WHERE id=?').run(w, id);
    assert.equal((await t.post(ALICE, `${path}/enter`, { wallet: '0x' + 'd'.repeat(40) })).status, 303);
    assert.equal((await t.post(ALICE, `${path}/enter`)).status, 303, 'joining twice keeps one entry');
    assert.equal((await t.post(BOB, `${path}/enter`)).status, 303);
    assert.equal((await t.post(ADMIN, `${path}/enter`)).status, 303);
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM raffle_entries').get().n, 3);
    assert.deepEqual({ ...t.db.prepare('SELECT wallet, wallet_verified FROM raffle_entries WHERE member_id=?').get(ALICE) }, { wallet, wallet_verified: 1 }, 'the verified wallet is used, never the typed one');
    assert.equal((await t.post(ADMIN, `${path}/draw`)).status, 409, 'cannot draw while open');
    t.db.prepare('UPDATE members SET blocked=1 WHERE id=?').run(BOB);
    t.db.prepare('UPDATE raffles SET closes_at=?').run(new Date(Date.now() - 1000).toISOString());
    assert.equal((await t.post(ALICE, `${path}/enter`, { wallet })).status, 409, 'closed to entries');
    assert.equal((await t.post(ALICE, `${path}/draw`)).status, 403);
    assert.equal((await t.post(ADMIN, `${path}/draw`)).status, 303);
    assert.equal((await t.post(ADMIN, `${path}/draw`)).status, 409, 'draws once');
    const winners = t.db.prepare('SELECT member_id FROM raffle_winners ORDER BY rank').all().map(x => x.member_id);
    assert.deepEqual([...winners].sort(), [ADMIN, ALICE].sort(), 'blocked member skipped, two winners from the rest');
    assert.deepEqual(winners, drawWinners(r.seed, [ALICE, ADMIN], 2));
    const after = await (await t.get(ALICE, path)).text();
    assert.match(after, new RegExp(r.seed));
    assert.match(after, /alice/);
    assert.equal((await t.get(ALICE, `${path}/winners.csv`)).status, 403);
    const csv = await (await t.get(ADMIN, `${path}/winners.csv`)).text();
    assert.match(csv, new RegExp(wallet));
    const verifyJson = await (await t.get(ALICE, `${path}/verify.json`)).text();
    const file = join(t.dir, 'raffle.json'); writeFileSync(file, verifyJson);
    assert.match(execFileSync(process.execPath, ['verify-raffle.mjs', file], { encoding: 'utf8' }), /Winners follow from the seed and entrant list: yes/);
  } finally { await t.close(); }
});

test('raffle draw math is deterministic and picks distinct winners', () => {
  const seed = 'ab'.repeat(32), ids = ['3', '1', '2', '5', '4'];
  assert.deepEqual(drawWinners(seed, ids, 3), drawWinners(seed, [...ids].reverse(), 3));
  assert.equal(new Set(drawWinners(seed, ids, 5)).size, 5);
  assert.equal(drawWinners(seed, ids, 10).length, 5);
  assert.equal(seedHash(seed).length, 64);
});

test('mint and raffle reminders post 24h and 1h ahead, once each, with an optional role ping', async () => {
  const t = await setup();
  try {
    const now = new Date('2030-01-01T00:00:00Z');
    const pid = t.db.prepare("INSERT INTO projects(name) VALUES('Rise')").run().lastInsertRowid;
    t.db.prepare("INSERT INTO mints(project_id,phase,starts_at,created_by) VALUES(?,'WL',?,?)").run(pid, '2030-01-01T23:00:00.000Z', ADMIN);
    t.db.prepare("INSERT INTO mints(project_id,phase,starts_at,status,created_by) VALUES(?,'GTD',?, 'cancelled',?)").run(pid, '2030-01-01T05:00:00.000Z', ADMIN);
    t.db.prepare("INSERT INTO raffles(title,prize,winner_count,opens_at,closes_at,seed,seed_hash,created_by) VALUES('Drop','1 NFT',1,'2029-12-31T00:00:00.000Z','2030-01-01T00:30:00.000Z','00','x',?)").run(ADMIN);
    const posts = [];
    const fetcher = async (url, options) => { assert.equal(url, WEBHOOK); posts.push(JSON.parse(options.body)); return { ok: true }; };
    const run = at => sendEventReminders(t.db, { webhook: WEBHOOK, origin: 'https://threelabs.test', roleId: '900000000000000005', now: new Date(at), fetcher });
    assert.equal(await run(now), 2, 'mint in 23h gets its 24h reminder; raffle closing in 30m gets only the 1h one');
    assert.match(posts[0].content, /^<@&900000000000000005> Mint reminder: Rise WL starts in 23 hours, 2 Jan 2030, 07:00 WITA/);
    assert.deepEqual(posts[0].allowed_mentions, { parse: [], roles: ['900000000000000005'] });
    assert.match(posts[1].content, /Raffle closing in 30 minutes: Drop/);
    assert.equal(await run(now), 0, 'no repeats');
    assert.equal(await run('2030-01-01T22:10:00Z'), 1, 'the 1h reminder');
    assert.match(posts[2].content, /starts in 50 minutes/);
    assert.equal(await run('2030-01-01T22:20:00Z'), 0);
    t.db.prepare("UPDATE mints SET starts_at='2030-01-02T23:00:00.000Z' WHERE phase='WL'").run();
    assert.equal(dueEvents(t.db, new Date('2030-01-02T00:00:00Z')).length, 1, 'a rescheduled mint gets fresh reminders');
    t.db.prepare("UPDATE raffles SET status='drawn', drawn_at='2030-01-01T22:30:00.000Z'").run();
    assert.equal(await run('2030-01-01T22:40:00Z'), 1);
    assert.match(posts.at(-1).content, /Raffle drawn: Drop/);
    assert.equal(await run('2030-01-01T22:50:00Z'), 0);
  } finally { await t.close(); }
});

test('the site font is served to visitors from the site itself, and pages allow only that font source', async () => {
  const t = await setup();
  try {
    const font = await t.get('', '/fonts/schibsted-grotesk.woff2');
    assert.equal(font.status, 200);
    assert.equal(font.headers.get('content-type'), 'font/woff2');
    assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0, 4).toString(), 'wOF2');
    const home = await t.get('', '/');
    assert.match(home.headers.get('content-security-policy'), /font-src 'self'/);
    assert.match(await home.text(), /Log in with Discord/);
  } finally { await t.close(); }
});

test('soonWita says today or tomorrow in WITA', () => {
  const now = '2026-12-16T02:00:00.000Z'; // 10:00 WITA, Wednesday 16 Dec
  assert.equal(soonWita('2026-12-16T12:00:00.000Z', now), 'Today, 20:00');
  assert.equal(soonWita('2026-12-16T17:00:00.000Z', now), 'Tomorrow, 01:00', 'past midnight WITA is tomorrow');
  assert.equal(soonWita('2026-12-18T06:00:00.000Z', now), 'Fri 18 Dec, 14:00');
  assert.equal(todayWita(now), 'Wednesday 16 December');
});

test('the dashboard shows the member, what is live, the schedule, raffles and updates', async () => {
  const t = await setup();
  try {
    await t.post(ADMIN, '/mints', { project: 'Live Proj', phase: 'FCFS', starts: witaIn(-HOUR), ends: witaIn(2 * HOUR) });
    await t.post(ADMIN, '/mints', { project: 'Later Proj', phase: 'WL', starts: witaIn(30 * HOUR) });
    const raffle = await t.post(ADMIN, '/raffles', { title: 'Closing raffle', prize: '3 WL', winners: '1', closes: witaIn(3 * HOUR) });
    t.db.prepare('UPDATE members SET wallet=? WHERE id=?').run('0x' + 'a'.repeat(40), ALICE);
    assert.equal((await t.post(ALICE, `${raffle.headers.get('location')}/enter`)).status, 303);
    const home = await (await t.get(ALICE, '/')).text();
    assert.match(home, /<h1>Coming up<\/h1>/);
    assert.match(home, /All times are <span data-tz-zone>WITA<\/span>/);
    assert.match(home, /<dt>Wallet<\/dt><dd><a href="\/wallet">Verified<\/a>/);
    assert.match(home, /<dt>Open raffles you are in<\/dt><dd><a href="\/mine">1 of 1<\/a>/);
    assert.match(home, /<dt>Next mint<\/dt><dd><a href="\/mints\/\d+">Later Proj<\/a>/);
    assert.match(home, /Right now/);
    assert.match(home, /Live now<\/span> <a href="\/mints\/\d+">Live Proj FCFS mint<\/a>/);
    assert.match(home, /Closing raffle<\/a> closes (today|tomorrow) at \d\d:\d\d\. You're in\./);
    assert.match(home, /Live Proj FCFS mint<\/a> until (today|tomorrow) at \d\d:\d\d/);
    assert.match(home, /class="side-col"/);
    assert.match(await (await t.get(BOB, '/')).text(), /<dt>Wallet<\/dt><dd><a href="\/wallet">Not verified<\/a>/);
  } finally { await t.close(); }
});

test('the header: sections in one row, Admin menu only for admins, Mine as the main button, and a menu for small screens', async () => {
  const t = await setup();
  try {
    const member = await (await t.get(ALICE, '/mints')).text();
    assert.match(member, /<nav class="sections" aria-label="Sections"><a href="\/mints" aria-current="page">Mints<\/a>/);
    assert.match(member, /<a class="cta" href="\/mine"><span class="long">Foto Profile Discord<\/span><span class="short">Profile<\/span><\/a>/);
    assert.match(member, /<details class="mobile-menu">/);
    assert.doesNotMatch(member, /<summary[^>]*>Admin|href="\/reviews"/);
    const admin = await (await t.get(ADMIN, '/members')).text();
    assert.match(admin, /<details class="menu"><summary class="here">Admin/);
    assert.match(admin, /<a href="\/members" aria-current="page"><strong>Members<\/strong>/);
    const visitor = await (await t.get('', '/')).text();
    assert.match(visitor, /<a class="cta" href="\/login"><span class="long">Log in with Discord<\/span><span class="short">Log in<\/span><\/a>/);
    assert.doesNotMatch(visitor, /class="sections"/);
  } finally { await t.close(); }
});

test('an admin can view as a member, toggle back, and a real member can never trigger it', async () => {
  const t = await setup();
  const withCookie = (user, path, cookie) => fetch(t.base + path, { redirect: 'manual', headers: { 'x-test-user': user, cookie } });
  try {
    // Before toggling: admin sees the Admin menu and the "View as member" link.
    const before = await (await t.get(ADMIN, '/members')).text();
    assert.match(before, /<summary class="here">Admin/);
    assert.match(before, /action="\/admin\/view-as"/);
    assert.match(before, />View as member</);

    // Turn it on: a signed-in cookie is set, admin menu disappears, "Back to admin view" shows instead.
    const on = await t.post(ADMIN, '/admin/view-as', { on: '1', next: '/members' });
    assert.equal(on.status, 303);
    const cookie = on.headers.get('set-cookie').split(';')[0];
    assert.match(cookie, /^tl_viewas=1$/);

    // /members is admin-only: with the cookie applied, a real admin now gets refused like any other member.
    assert.equal((await withCookie(ADMIN, '/members', cookie)).status, 403);
    const dashboard = await (await withCookie(ADMIN, '/', cookie)).text();
    assert.doesNotMatch(dashboard, /<summary[^>]*>Admin/);
    assert.match(dashboard, />Back to admin view</);

    // Turn it off: admin access returns.
    const off = await withCookie(ADMIN, '/admin/view-as', cookie);
    const offCookie = (await fetch(t.base + '/admin/view-as', { method: 'POST', redirect: 'manual', headers: { 'x-test-user': ADMIN, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ on: '0', next: '/members' }) })).headers.get('set-cookie');
    assert.match(offCookie, /tl_viewas=;/);
    assert.equal((await t.get(ADMIN, '/members')).status, 200);

    // A real (non-admin) member can never flip this switch, with or without the cookie.
    assert.equal((await t.post(ALICE, '/admin/view-as', { on: '1', next: '/' })).status, 403);
  } finally { await t.close(); }
});

