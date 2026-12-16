import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { createApp } from './app.mjs';
import { checksumAddress, recoverSigner, personalMessageHash, createChallenge, verifyChallenge, verifiedWallet } from './lib/wallet.mjs';

const ORIGIN = 'https://threelabs.test';
const ADMIN = '100000000000000099', ALICE = '100000000000000001', BOB = '100000000000000002';

// A test wallet that signs like MetaMask's personal_sign: 65 bytes r || s || v with v = 27 or 28.
function newWallet() {
  const secret = secp256k1.utils.randomSecretKey();
  const address = checksumAddress('0x' + Buffer.from(keccak_256(secp256k1.getPublicKey(secret, false).subarray(1))).toString('hex').slice(-40));
  const sign = message => {
    const sig = secp256k1.sign(personalMessageHash(message), secret, { prehash: false, format: 'recovered' });
    return '0x' + Buffer.concat([sig.subarray(1), Buffer.from([sig[0] + 27])]).toString('hex');
  };
  return { address, sign };
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'threelabs-wallet-'));
  const app = createApp({ dbPath: join(dir, 'app.db'), adminIds: [ADMIN], secret: 's', origin: ORIGIN, testMode: true });
  app.listen(0, '127.0.0.1'); await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  for (const [id, username] of [[ALICE, 'alice'], [BOB, 'bob']]) app.db.prepare("INSERT INTO members(id,role,username) VALUES(?,'member',?)").run(id, username);
  const get = (user, path) => fetch(base + path, { redirect: 'manual', headers: { 'x-test-user': user } });
  const post = (user, path, data = {}) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'x-test-user': user, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  // Starts a challenge through the site and returns the nonce and the exact message the page shows.
  const challenge = async (user, address, next = '') => {
    const page = await (await post(user, '/wallet/challenge', { address, next })).text();
    const unescape = x => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    return { page, nonce: page.match(/name="nonce" value="([0-9a-f]+)"/)[1], message: unescape(page.match(/<pre id="message"[^>]*>([\s\S]*?)<\/pre>/)[1]) };
  };
  return { app, db: app.db, get, post, challenge, close: async () => { await new Promise(r => app.close(r)); app.db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('signature recovery and checksums match published Ethereum test vectors', () => {
  // EIP-55 example address.
  assert.equal(checksumAddress('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed'), '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
  // web3.js docs: eth.accounts.sign('Some data', 0x4c0883a6...) by 0x2c7536E3605D9C16a7a3D7b1898e529396a65c23.
  assert.equal(recoverSigner('Some data', '0xb91467e570a6466aa9e9876cbcd013baba02900b8979d43fe208a4a4f339f5fd6007e74cd82e037b800186422fc2da167c747ef045e5d18a5f5d4300f8e1a0291c'), '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23');
  assert.notEqual(recoverSigner('Other data', '0xb91467e570a6466aa9e9876cbcd013baba02900b8979d43fe208a4a4f339f5fd6007e74cd82e037b800186422fc2da167c747ef045e5d18a5f5d4300f8e1a0291c'), '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23');
  for (const bad of ['', '0x12', 'not hex', '0x' + 'zz'.repeat(65), '0x' + '00'.repeat(64) + '05']) assert.equal(recoverSigner('x', bad), null);
});

test('a member verifies a wallet by signing a one-time message', async () => {
  const t = await setup();
  try {
    const page = await t.get(ALICE, '/wallet');
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/, "the wallet page may load the site's own script");
    assert.match((await t.get(ALICE, '/mine')).headers.get('content-security-policy'), /script-src 'self'/, 'every page may load the site\'s own scripts (tz.js)');
    assert.match(await (await t.get(ALICE, '/wallet.js')).text(), /personal_sign/);
    assert.equal((await t.post(ALICE, '/wallet/challenge', { address: '0x123' })).status, 400);

    const wallet = newWallet(), other = newWallet();
    const { nonce, message, page: signPage } = await t.challenge(ALICE, wallet.address.toLowerCase());
    assert.match(message, /^threelabs\.test wants you to sign in with your Ethereum account:\n0x[0-9a-fA-F]{40}\n/);
    assert.ok(message.includes(wallet.address), 'the message names the checksum address');
    assert.ok(message.includes(`Nonce: ${nonce}`));
    assert.match(signPage, /Sign with browser wallet/);

    assert.equal((await t.post(ALICE, '/wallet/verify', { nonce, signature: other.sign(message) })).status, 400, 'another wallet\'s signature fails');
    assert.equal((await t.post(ALICE, '/wallet/verify', { nonce, signature: wallet.sign(message + ' ') })).status, 400, 'a different message fails');
    assert.equal((await t.post(BOB, '/wallet/verify', { nonce, signature: wallet.sign(message) })).status, 400, 'a challenge belongs to the member who asked for it');
    const ok = await t.post(ALICE, '/wallet/verify', { nonce, signature: wallet.sign(message) });
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.get('location'), '/mine');
    assert.equal(verifiedWallet(t.db, ALICE), wallet.address);
    assert.equal((await t.post(ALICE, '/wallet/verify', { nonce, signature: wallet.sign(message) })).status, 400, 'a nonce works once');
    assert.match(await (await t.get(ALICE, '/wallet')).text(), new RegExp(wallet.address));
    assert.ok(t.db.prepare("SELECT 1 FROM audit WHERE action='wallet_verify' AND actor=?").get(ALICE));

    const bobTry = await t.challenge(BOB, wallet.address);
    assert.equal((await t.post(BOB, '/wallet/verify', { nonce: bobTry.nonce, signature: wallet.sign(bobTry.message) })).status, 409, 'one wallet, one member');
    assert.equal(verifiedWallet(t.db, BOB), '');
  } finally { await t.close(); }
});

test('signing requests expire after 10 minutes', async () => {
  const t = await setup();
  try {
    const wallet = newWallet(), start = new Date('2030-01-01T00:00:00Z');
    const { nonce, message } = createChallenge(t.db, { memberId: ALICE, address: wallet.address, origin: ORIGIN, now: start });
    assert.deepEqual(verifyChallenge(t.db, { memberId: ALICE, nonce, signature: wallet.sign(message), origin: ORIGIN, now: new Date(start.getTime() + 11 * 60000) }), { ok: false, reason: 'expired' });
    assert.deepEqual(verifyChallenge(t.db, { memberId: ALICE, nonce, signature: wallet.sign(message), origin: ORIGIN, now: new Date(start.getTime() + 9 * 60000) }), { ok: true, address: wallet.address });
  } finally { await t.close(); }
});

test('open raffle entries follow a new wallet; removing the wallet leaves those raffles', async () => {
  const t = await setup();
  try {
    const closes = new Date(Date.now() + 3600000 + 8 * 3600000).toISOString().slice(0, 16);
    const path = (await t.post(ADMIN, '/raffles', { title: 'WL raffle', prize: '1 WL', winners: '1', closes, needs_wallet: '1' })).headers.get('location');
    const plain = (await t.post(ADMIN, '/raffles', { title: 'Open raffle', prize: 'Role', winners: '1', closes })).headers.get('location');
    const page = await (await t.get(ALICE, path)).text();
    assert.match(page, /Verify your wallet/);
    const first = newWallet(), second = newWallet();
    let c = await t.challenge(ALICE, first.address, path);
    const back = await t.post(ALICE, '/wallet/verify', { nonce: c.nonce, signature: first.sign(c.message), next: path });
    assert.equal(back.headers.get('location'), path, 'verification returns to the raffle');
    assert.match(await (await t.get(ALICE, path)).text(), new RegExp(`join with your verified wallet <code>${first.address}`));
    assert.equal((await t.post(ALICE, `${path}/enter`)).status, 303);
    assert.equal((await t.post(ALICE, `${plain}/enter`)).status, 303);
    c = await t.challenge(ALICE, second.address, '//evil.example');
    assert.equal((await t.post(ALICE, '/wallet/verify', { nonce: c.nonce, signature: second.sign(c.message), next: '//evil.example' })).headers.get('location'), '/mine', 'only local raffle pages are allowed as next');
    assert.equal(t.db.prepare('SELECT wallet FROM raffle_entries WHERE member_id=? AND wallet<>?').get(ALICE, '').wallet, second.address);
    assert.equal((await t.post(ALICE, '/wallet/remove')).status, 303);
    assert.equal(verifiedWallet(t.db, ALICE), '');
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM raffle_entries WHERE member_id=?').get(ALICE).n, 1, 'left the wallet raffle, kept the other');
  } finally { await t.close(); }
});
