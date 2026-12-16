import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { createApp } from './app.mjs';
import { checksumAddress, personalMessageHash } from './lib/wallet.mjs';
import { genesisConfig, checkConfig, balanceCall, genesisChecker } from './lib/genesis.mjs';
import { RECHECK_MS } from './lib/access.mjs';

const ORIGIN = 'http://127.0.0.1:4000';
const GUILD = '900000000000000001', ROLE = '900000000000000002';
const ALICE = '100000000000000001', ADMIN = '100000000000000099';
const CONTRACT = '0x1111111111111111111111111111111111111111', RPC = 'https://rpc.example.test/v1';
const GENESIS = { contract: CONTRACT, rpcUrl: RPC, chainId: 8453 };

function newWallet() {
  const secret = secp256k1.utils.randomSecretKey();
  const address = checksumAddress('0x' + Buffer.from(keccak_256(secp256k1.getPublicKey(secret, false).subarray(1))).toString('hex').slice(-40));
  const sign = message => {
    const sig = secp256k1.sign(personalMessageHash(message), secret, { prehash: false, format: 'recovered' });
    return '0x' + Buffer.concat([sig.subarray(1), Buffer.from([sig[0] + 27])]).toString('hex');
  };
  return { address, sign };
}

// A fake chain: `chain.balances` maps a lower-case wallet to how many genesis NFTs it holds.
function fakeChain(chainId = 8453) {
  const chain = { balances: {}, down: false, calls: [], chainId };
  chain.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    chain.calls.push(body.method);
    if (chain.down) return { ok: false, status: 503, json: async () => ({}) };
    const reply = result => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: body.id, result }) });
    if (body.method === 'eth_chainId') return reply('0x' + chain.chainId.toString(16));
    if (body.method === 'eth_call') {
      const [{ to, data }] = body.params;
      if (to !== CONTRACT) return reply('0x');
      const wallet = '0x' + data.slice(10 + 24, 10 + 64);
      return reply('0x' + BigInt(chain.balances[wallet] || 0).toString(16).padStart(64, '0'));
    }
    throw new Error(`unexpected ${body.method}`);
  };
  return chain;
}

async function setup({ genesis = GENESIS } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'threelabs-genesis-'));
  const chain = fakeChain();
  const discord = { id: ALICE, member: null };
  const fetcher = async (url, options = {}) => {
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (String(url) === RPC) return chain.fetch(url, options);
    if (url.endsWith('/oauth2/token')) return json(200, { access_token: 'token' });
    if (url.endsWith('/users/@me')) return json(200, { id: discord.id, username: 'alice' });
    if (url.includes('/guilds/')) return discord.member ? json(200, discord.member) : json(404, { code: 10004 });
    throw new Error(`unexpected ${url}`);
  };
  const app = createApp({ dbPath: join(dir, 'app.db'), adminIds: [ADMIN], secret: 'test-secret', origin: ORIGIN, clientId: 'client', clientSecret: 'secret', guildId: GUILD, memberRoleIds: [ROLE], genesis, fetcher, testMode: true });
  app.listen(0, '127.0.0.1'); await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  const request = (path, options = {}) => fetch(base + path, { redirect: 'manual', ...options });
  const login = async () => {
    const start = await request('/login');
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const callback = await request(`/callback?code=abc&state=${state}`, { headers: { cookie: start.headers.get('set-cookie').split(';')[0] } });
    const session = (callback.headers.get('set-cookie') || '').match(/radar_session=[^;]+/)?.[0] || '';
    return { callback, session };
  };
  const get = (cookie, path) => request(path, { headers: { cookie } });
  const post = (cookie, path, data = {}) => request(path, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN }, body: new URLSearchParams(data) });
  const unescape = x => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  // Runs the whole genesis wallet check for the person behind `cookie` and returns the final response.
  const join_ = async (cookie, wallet) => {
    const page = await (await post(cookie, '/access/wallet/challenge', { address: wallet.address })).text();
    const nonce = page.match(/name="nonce" value="([0-9a-f]+)"/)[1], message = unescape(page.match(/<pre id="message"[^>]*>([\s\S]*?)<\/pre>/)[1]);
    return post(cookie, '/access/wallet/verify', { nonce, signature: wallet.sign(message) });
  };
  const row = id => app.db.prepare('SELECT * FROM members WHERE id=?').get(id);
  const audits = action => app.db.prepare('SELECT * FROM audit WHERE action=?').all(action);
  return { app, chain, discord, request, login, get, post, join: join_, row, audits, close: async () => { await new Promise(r => app.close(r)); app.db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('genesis settings are off when empty, and refuse half a setup', () => {
  assert.equal(genesisConfig({}), null);
  assert.equal(genesisConfig({ GENESIS_NFT_CONTRACT: '', GENESIS_NFT_RPC_URL: ' ' }), null);
  assert.throws(() => genesisConfig({ GENESIS_NFT_CONTRACT: CONTRACT }), /GENESIS_NFT_RPC_URL/);
  assert.throws(() => genesisConfig({ GENESIS_NFT_CONTRACT: CONTRACT, GENESIS_NFT_RPC_URL: RPC }), /GENESIS_NFT_CHAIN_ID/);
  assert.throws(() => genesisConfig({ GENESIS_NFT_CONTRACT: '0x12', GENESIS_NFT_RPC_URL: RPC, GENESIS_NFT_CHAIN_ID: '1' }), /GENESIS_NFT_CONTRACT/);
  assert.throws(() => checkConfig({ ...GENESIS, rpcUrl: 'http://rpc.example.test' }), /https/);
  assert.throws(() => checkConfig({ ...GENESIS, tokenId: 'abc' }), /TOKEN_ID/);
  const config = genesisConfig({ GENESIS_NFT_CONTRACT: CONTRACT, GENESIS_NFT_RPC_URL: RPC, GENESIS_NFT_CHAIN_ID: '8453' });
  assert.deepEqual(config, { contract: CONTRACT, rpcUrl: RPC, chainId: 8453, tokenId: '', name: 'threelabx genesis NFT' });
  assert.throws(() => createApp({ secret: 's', origin: ORIGIN, dbPath: ':memory:', genesis: { contract: CONTRACT } }), /GENESIS_NFT_RPC_URL/);
});

test('balance calls are ABI-encoded for ERC-721 and ERC-1155', () => {
  const wallet = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
  assert.equal(balanceCall(checkConfig(GENESIS), wallet), '0x70a08231' + '0'.repeat(24) + '5aaeb6053f3e94c9b9a09f33669435e7ef1beaed');
  assert.equal(balanceCall(checkConfig({ ...GENESIS, tokenId: '255' }), wallet), '0x00fdd58e' + '0'.repeat(24) + '5aaeb6053f3e94c9b9a09f33669435e7ef1beaed' + '0'.repeat(62) + 'ff');
});

test('the chain check says yes or no, and throws when it cannot tell', async () => {
  const chain = fakeChain(), holder = '0x' + 'ab'.repeat(20);
  chain.balances[holder] = 2;
  const checker = genesisChecker(checkConfig(GENESIS), chain.fetch);
  assert.equal(await checker.holds(holder), true);
  assert.equal(await checker.holds('0x' + 'cd'.repeat(20)), false);
  assert.deepEqual(chain.calls, ['eth_chainId', 'eth_call', 'eth_call'], 'the chain ID is checked once');
  chain.down = true;
  await assert.rejects(checker.holds(holder), /HTTP 503/);
  await assert.rejects(genesisChecker(checkConfig({ ...GENESIS, chainId: 1 }), fakeChain().fetch).holds(holder), /chain 8453/);
  await assert.rejects(genesisChecker(checkConfig({ ...GENESIS, contract: '0x' + '22'.repeat(20) }), fakeChain().fetch).holds(holder), /returned nothing/);
});

test('someone without the role joins by verifying a wallet that holds the genesis NFT', async () => {
  const t = await setup();
  try {
    const { callback, session } = await t.login();
    assert.equal(callback.status, 403);
    assert.ok(session, 'a person without the role keeps a session for the NFT check');
    assert.match(await callback.text(), /href="\/access\/wallet"/);
    assert.equal(t.row(ALICE), undefined);
    assert.equal((await t.get(session, '/mints')).status, 403, 'not a member yet');
    const page = await t.get(session, '/access/wallet');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal((await t.get(session, '/wallet.js')).status, 200);

    const wallet = newWallet();
    t.chain.balances[wallet.address.toLowerCase()] = 1;
    const done = await t.join(session, wallet);
    assert.equal(done.status, 303);
    assert.equal(done.headers.get('location'), '/');
    const member = t.row(ALICE);
    assert.equal(member.source, 'nft');
    assert.equal(member.wallet, wallet.address);
    assert.equal(member.username, 'alice');
    assert.equal((await t.get(session, '/mints')).status, 200, 'now a member');
    assert.equal(t.audits('member_nft_join').length, 1);
    assert.match(await (await t.get(session, '/wallet')).text(), /through the genesis NFT/);
  } finally { await t.close(); }
});

test('a wallet without the NFT, or a chain that cannot be read, lets nobody in', async () => {
  const t = await setup();
  try {
    const { session } = await t.login();
    const wallet = newWallet();
    const no = await t.join(session, wallet);
    assert.equal(no.status, 403);
    assert.match(await no.text(), /holds no threelabx genesis NFT/);
    t.chain.balances[wallet.address.toLowerCase()] = 1;
    t.chain.down = true;
    assert.equal((await t.join(session, wallet)).status, 502);
    assert.equal(t.row(ALICE), undefined);
    assert.equal((await t.post(session, '/access/wallet/challenge', { address: 'nope' })).status, 400);
    const crossSite = await t.request('/access/wallet/challenge', { method: 'POST', headers: { cookie: session, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.test', 'sec-fetch-site': 'cross-site' }, body: 'address=' + wallet.address });
    assert.equal(crossSite.status, 403);
  } finally { await t.close(); }
});

test('the daily check keeps NFT holders in and removes them once the NFT is gone', async () => {
  const t = await setup();
  try {
    const { session } = await t.login();
    const wallet = newWallet(), key = wallet.address.toLowerCase();
    t.chain.balances[key] = 1;
    await t.join(session, wallet);
    const age = () => t.app.db.prepare('UPDATE members SET checked_at=? WHERE id=?').run(new Date(Date.now() - RECHECK_MS - 60000).toISOString(), ALICE);
    age();
    const due = await t.get(session, '/mints');
    assert.equal(due.status, 303, 'NFT members go back through login when the check is due');
    assert.match(due.headers.get('location'), /^\/login/);
    assert.equal((await t.login()).callback.status, 303);
    assert.equal(t.row(ALICE).source, 'nft');

    age(); t.chain.balances[key] = 0;
    assert.equal((await t.login()).callback.status, 403);
    assert.equal(t.row(ALICE), undefined);
    assert.equal(t.audits('member_auto_revoke').length, 1);
  } finally { await t.close(); }
});

test('a role member who loses the role but holds the NFT stays in, and moves back when the role returns', async () => {
  const t = await setup();
  try {
    t.discord.member = { roles: [ROLE] };
    const { session } = await t.login();
    assert.equal(t.row(ALICE).source, 'discord');
    const wallet = newWallet();
    const page = await (await t.post(session, '/wallet/challenge', { address: wallet.address })).text();
    const nonce = page.match(/name="nonce" value="([0-9a-f]+)"/)[1];
    const message = page.match(/<pre id="message"[^>]*>([\s\S]*?)<\/pre>/)[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    assert.equal((await t.post(session, '/wallet/verify', { nonce, signature: wallet.sign(message) })).status, 303);
    t.chain.balances[wallet.address.toLowerCase()] = 3;

    t.discord.member = { roles: [] };
    assert.equal((await t.login()).callback.status, 303);
    assert.equal(t.row(ALICE).source, 'nft');
    assert.equal(t.audits('member_access_nft').length, 1);

    t.discord.member = { roles: [ROLE] };
    assert.equal((await t.login()).callback.status, 303);
    assert.equal(t.row(ALICE).source, 'discord');
    assert.match(await (await t.request('/members', { headers: { 'x-test-user': ADMIN } })).text(), /via Discord role/);
  } finally { await t.close(); }
});

test('the admin members page shows NFT members and the setup', async () => {
  const t = await setup();
  try {
    const { session } = await t.login();
    const wallet = newWallet();
    t.chain.balances[wallet.address.toLowerCase()] = 1;
    await t.join(session, wallet);
    const html = await (await t.request('/members', { headers: { 'x-test-user': ADMIN } })).text();
    assert.match(html, /via genesis NFT/);
    assert.match(html, new RegExp(CONTRACT));
  } finally { await t.close(); }
});

test('with the NFT check off, nothing changes for people without the role', async () => {
  const t = await setup({ genesis: null });
  try {
    const { callback, session } = await t.login();
    assert.equal(callback.status, 403);
    assert.equal(session, '', 'no session without the NFT check');
    assert.doesNotMatch(await callback.text(), /access\/wallet/);
    assert.equal((await t.request('/access/wallet', { headers: { 'x-test-user': ALICE } })).status, 403);
  } finally { await t.close(); }
});

test('blocked people cannot use the NFT pages', async () => {
  const t = await setup();
  try {
    const { session } = await t.login();
    t.app.db.prepare("INSERT INTO members(id,role,blocked) VALUES(?,'member',1)").run(ALICE);
    assert.equal((await t.get(session, '/access/wallet')).status, 403);
    assert.match(await (await t.get(session, '/access/wallet')).text(), /removed by an admin/);
  } finally { await t.close(); }
});
