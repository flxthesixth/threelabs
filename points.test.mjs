import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';
import { toWitaInput } from './lib/time.mjs';
import { total } from './lib/points.mjs';

const ADMIN = '100000000000000099', ALICE = '100000000000000001', BOB = '100000000000000002';
const ROLE = '900000000000000002';
const HOUR = 3600 * 1000;
const witaIn = ms => toWitaInput(new Date(Date.now() + ms).toISOString());

async function setup(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'threelabs-points-'));
  const app = createApp({ dbPath: join(dir, 'app.db'), adminIds: [ADMIN], secret: 's', origin: 'https://threelabs.test', testMode: true, ...options });
  app.listen(0, '127.0.0.1'); await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  for (const [id, username] of [[ALICE, 'alice'], [BOB, 'bob']]) app.db.prepare("INSERT INTO members(id,role,username) VALUES(?,'member',?)").run(id, username);
  const get = (user, path) => fetch(base + path, { redirect: 'manual', headers: { 'x-test-user': user } });
  const post = (user, path, data = {}) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'x-test-user': user, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  const submit = async (user, title) => {
    await post(user, '/submissions', { title, source: 'https://example.com/a', project: 'Proj', category: 'Airdrop' });
    return app.db.prepare('SELECT id FROM submissions WHERE title=?').get(title).id;
  };
  return { app, db: app.db, get, post, submit, close: async () => { await new Promise(r => app.close(r)); app.db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('approved submissions earn points once; rejected ones earn none', async () => {
  const t = await setup();
  try {
    const good = await t.submit(ALICE, 'Good drop'), bad = await t.submit(ALICE, 'Bad drop');
    assert.equal((await t.post(ADMIN, `/reviews/${good}`, { decision: 'approve', reason: 'official' })).status, 303);
    assert.equal((await t.post(ADMIN, `/reviews/${good}`, { decision: 'approve', reason: 'again' })).status, 404, 'a submission is reviewed once');
    assert.equal((await t.post(ADMIN, `/reviews/${bad}`, { decision: 'reject', reason: 'scam' })).status, 303);
    assert.equal(total(t.db, ALICE), 10);
    const mine = await (await t.get(ALICE, '/mine')).text();
    assert.match(mine, /<dt>Points<\/dt><dd>10<\/dd>/);
    assert.match(mine, /<td>Approved opportunity: Good drop<\/td><td class="num plus">\+10</);
  } finally { await t.close(); }
});

test('points per approved submission can be changed or turned off', async () => {
  const t = await setup({ submissionPoints: 0 });
  try {
    const id = await t.submit(ALICE, 'Drop');
    await t.post(ADMIN, `/reviews/${id}`, { decision: 'approve', reason: 'ok' });
    assert.equal(total(t.db, ALICE), 0);
  } finally { await t.close(); }
  assert.throws(() => createApp({ dbPath: ':memory:', secret: 's', origin: 'http://x', submissionPoints: 1.5 }), /POINTS_PER_APPROVED_SUBMISSION/);
});

test('admins adjust points with a reason; members cannot', async () => {
  const t = await setup();
  try {
    assert.equal((await t.get(ALICE, '/points')).status, 403);
    assert.equal((await t.post(ALICE, '/points', { member: ALICE, amount: '100', reason: 'me' })).status, 403);
    for (const bad of [{ member: ALICE, amount: '0', reason: 'x' }, { member: ALICE, amount: '1.5', reason: 'x' }, { member: ALICE, amount: '5', reason: '' }, { member: '100000000000000555', amount: '5', reason: 'not a member' }])
      assert.equal((await t.post(ADMIN, '/points', bad)).status, 400);
    assert.equal((await t.post(ADMIN, '/points', { member: ALICE, amount: '25', reason: 'Hosted <b>AMA</b>' })).status, 303);
    assert.equal((await t.post(ADMIN, '/points', { member: ALICE, amount: '-5', reason: 'Correction' })).status, 303);
    assert.equal(total(t.db, ALICE), 20);
    const page = await (await t.get(ADMIN, '/points')).text();
    assert.match(page, /<td>alice<\/td><td>100000000000000001<\/td><td class="num">20</);
    assert.match(page, /Hosted &lt;b&gt;AMA&lt;\/b&gt;/);
    assert.match(page, /href="\/points"/, 'admins see Points in the menu');
    assert.doesNotMatch(await (await t.get(ALICE, '/mine')).text(), /href="\/points"/);
  } finally { await t.close(); }
});

test('raffles can require a minimum of points and a Discord role, checked at entry and at the draw', async () => {
  const t = await setup();
  try {
    const base = { title: 'Holders raffle', prize: 'GTD', winners: '2', closes: witaIn(2 * HOUR) };
    assert.equal((await t.post(ADMIN, '/raffles', { ...base, min_points: '-1' })).status, 400);
    assert.equal((await t.post(ADMIN, '/raffles', { ...base, role_id: 'OG' })).status, 400);
    const path = (await t.post(ADMIN, '/raffles', { ...base, min_points: '20', role_id: ROLE, role_name: 'OG' })).headers.get('location');
    const page = await (await t.get(BOB, path)).text();
    assert.match(page, /You need at least 20 points and the &quot;OG&quot; role/);
    assert.match(page, /You have 0 of the 20 points needed/);
    assert.doesNotMatch(page, /Join raffle/);
    assert.equal((await t.post(BOB, `${path}/enter`)).status, 403);

    await t.post(ADMIN, '/points', { member: ALICE, amount: '30', reason: 'Events' });
    await t.post(ADMIN, '/points', { member: BOB, amount: '30', reason: 'Events' });
    assert.equal((await t.post(ALICE, `${path}/enter`)).status, 403, 'points alone are not enough without the role');
    for (const id of [ALICE, BOB]) t.db.prepare('UPDATE members SET roles=? WHERE id=?').run(JSON.stringify([ROLE]), id);
    assert.match(await (await t.get(ALICE, path)).text(), /Join raffle/);
    assert.equal((await t.post(ALICE, `${path}/enter`)).status, 303);
    assert.equal((await t.post(BOB, `${path}/enter`)).status, 303);

    await t.post(ADMIN, '/points', { member: BOB, amount: '-20', reason: 'Correction' });
    assert.match(await (await t.get(BOB, path)).text(), /skipped at the draw/);
    t.db.prepare('UPDATE raffles SET closes_at=?').run(new Date(Date.now() - 1000).toISOString());
    assert.equal((await t.post(ADMIN, `${path}/draw`)).status, 303);
    assert.deepEqual(t.db.prepare('SELECT member_id FROM raffle_winners').all().map(x => x.member_id), [ALICE], 'Bob fell below the minimum before the draw');
    assert.deepEqual(JSON.parse(t.db.prepare('SELECT drawn_entrants FROM raffles').get().drawn_entrants), [ALICE], 'verification data lists only eligible entrants');
  } finally { await t.close(); }
});

test('the Mine page gathers wallet, points, raffles, wins, mints and submissions', async () => {
  const t = await setup();
  try {
    const empty = await (await t.get(ALICE, '/mine')).text();
    assert.match(empty, /<h1>Foto Profile Discord<\/h1>/);
    assert.match(empty, /href="\/mine" aria-current="page"><span class="long">Foto Profile Discord</);
    assert.match(empty, /Verify a wallet/);
    assert.match(empty, /<dt>Wins<\/dt><dd>0<\/dd>/);
    await t.post(ADMIN, '/mints', { project: 'RISETRONAUTS', phase: 'WL', starts: witaIn(24 * HOUR), price: '0.01 ETH' });
    const won = (await t.post(ADMIN, '/raffles', { title: 'Won raffle', prize: '1 WL', winners: '1', closes: witaIn(HOUR) })).headers.get('location');
    const open = (await t.post(ADMIN, '/raffles', { title: 'Still open', prize: '1 WL', winners: '1', closes: witaIn(5 * HOUR) })).headers.get('location');
    await t.post(ALICE, `${won}/enter`); await t.post(ALICE, `${open}/enter`);
    t.db.prepare("UPDATE raffles SET closes_at=? WHERE title='Won raffle'").run(new Date(Date.now() - 1000).toISOString());
    await t.post(ADMIN, `${won}/draw`);
    t.db.prepare('UPDATE members SET wallet=? WHERE id=?').run('0x' + 'a'.repeat(40), ALICE);
    await t.submit(ALICE, 'My airdrop tip');
    const mine = await (await t.get(ALICE, '/mine')).text();
    assert.match(mine, /<code title="0xa{40}">0xaaaa…aaaa<\/code>/);
    assert.match(mine, /Won raffle<\/a><\/h3><p class="meta"><span class="state won">Winner #1<\/span><\/p><dl class="facts"><div><dt>Prize<\/dt><dd>1 WL/);
    assert.match(mine, /Still open<\/a><\/h3><p class="meta"><span class="state live">Open<\/span>, closes/);
    assert.match(mine, /Won raffle<\/a><\/h3><p class="meta"><span class="state won">You won/);
    assert.match(mine, /RISETRONAUTS<\/a> <span class="tag">WL</);
    assert.match(mine, /<td>My airdrop tip<\/td><td>pending<\/td>/);
    assert.doesNotMatch(await (await t.get(BOB, '/mine')).text(), /Won raffle|My airdrop tip/, 'each member sees only their own');
  } finally { await t.close(); }
});
