import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';
import { sendWatchlistDms, sendEventReminders } from './reminders.mjs';

const ADMIN = '100000000000000099', ALICE = '100000000000000001', BOB = '100000000000000002';
const ORIGIN = 'https://threelabs.test';

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'threelabs-polish-'));
  const app = createApp({ dbPath: join(dir, 'app.db'), adminIds: [ADMIN], secret: 's', origin: ORIGIN, testMode: true });
  app.listen(0, '127.0.0.1'); await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  for (const [id, username] of [[ALICE, 'alice'], [BOB, 'bob']]) app.db.prepare("INSERT INTO members(id,role,username) VALUES(?,'member',?)").run(id, username);
  const get = (user, path, cookie = '') => fetch(base + path, { redirect: 'manual', headers: { ...(user ? { 'x-test-user': user } : {}), ...(cookie ? { cookie } : {}) } });
  const post = (user, path, data = {}) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'x-test-user': user, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  return { db: app.db, get, post, close: async () => { await new Promise(r => app.close(r)); app.db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

function fakeDiscord() {
  const d = { sent: [], posts: [] };
  d.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    const json = data => ({ ok: true, status: 200, json: async () => data });
    if (url.includes('/api/webhooks/')) { d.posts.push(body.content); return json({}); }
    if (url.endsWith('/users/@me/channels')) return json({ id: `5${body.recipient_id.slice(1)}` });
    const m = url.match(/\/channels\/(\d+)\/messages$/);
    if (m) { d.sent.push({ member: `1${m[1].slice(1)}`, content: body.content }); return json({ id: '1' }); }
    throw new Error(`unexpected ${url}`);
  };
  return d;
}

test('the site remembers a member\'s language for the bot, from the menu or the cookie', async () => {
  const t = await setup();
  try {
    const lang = id => t.db.prepare('SELECT lang FROM members WHERE id=?').get(id).lang;
    assert.equal(lang(ALICE), '', 'no choice saved yet');
    assert.equal((await t.post(ALICE, '/prefs/lang', { lang: 'id', next: '/' })).status, 303);
    assert.equal(lang(ALICE), 'id');
    await t.get(BOB, '/mints', 'tl_lang=id');
    assert.equal(lang(BOB), 'id', 'a choice made before this change is picked up on the next visit');
    await t.get(BOB, '/mints', 'tl_lang=en');
    assert.equal(lang(BOB), 'en');
    await t.get(BOB, '/mints', 'tl_lang=xx');
    assert.equal(lang(BOB), 'en', 'unknown values are ignored');
    assert.equal((await t.post('', '/prefs/lang', { lang: 'id' })).status, 303, 'visitors can still pick a language');
  } finally { await t.close(); }
});

test('watchlist DMs follow each member\'s language, English when none is saved; channel posts carry both', async () => {
  const t = await setup();
  try {
    const rise = t.db.prepare("INSERT INTO projects(name) VALUES('Rise')").run().lastInsertRowid;
    t.db.prepare("INSERT INTO mints(project_id,phase,starts_at,price,created_by) VALUES(?,'Public','2030-12-01T23:00:00.000Z','0.01 ETH',?)").run(rise, ADMIN);
    for (const id of [ALICE, BOB]) t.db.prepare('INSERT INTO watchlist(member_id,project_id) VALUES(?,?)').run(id, rise);
    t.db.prepare("UPDATE members SET lang='id' WHERE id=?").run(ALICE);
    const d = fakeDiscord();
    const now = new Date('2030-12-01T22:00:00.000Z');
    assert.equal(await sendWatchlistDms(t.db, { botToken: 'MTIz.fake-bot-token.for-tests-only', origin: ORIGIN, now, fetcher: d.fetch, sleep: async () => {} }), 2);
    const alice = d.sent.find(x => x.member === ALICE).content, bob = d.sent.find(x => x.member === BOB).content;
    assert.match(alice, /^Pengingat mint: Rise Publik mulai dalam 60 menit, 2 Des 2030, 07:00 WITA, harga 0\.01 ETH\./);
    assert.match(alice, /Kamu dapat pesan ini karena mengikuti Rise di THREELABX\. Berhenti ikuti: https:\/\/threelabs\.test\/watchlist/);
    assert.match(alice, /https:\/\/threelabs\.test\/mints\/1/);
    assert.match(bob, /^Mint reminder: Rise Public starts in 60 minutes, 2 Dec 2030, 07:00 WITA, price 0\.01 ETH\./);
    assert.match(bob, /You get this because you follow Rise on THREELABX/);
    assert.equal(await sendEventReminders(t.db, { webhook: 'https://discord.com/api/webhooks/1/abc', origin: ORIGIN, now, fetcher: d.fetch }), 1);
    assert.match(d.posts[0], /^Mint reminder: Rise Public starts in 60 minutes[^\n]*\n\nPengingat mint: Rise Publik mulai dalam 60 menit[^\n]*\nhttps:\/\/threelabs\.test\/mints\/1$/);
  } finally { await t.close(); }
});

test('admin pages use the new layout: rows with facts, decision buttons, and a usage table', async () => {
  const t = await setup();
  try {
    assert.equal((await t.post(ALICE, '/submissions', { title: 'Quest <b>', project: 'Rise', source: 'https://rise.example/q', category: 'Testnet', deadline: '2030-01-01', tasks: 'Follow\nJoin' })).status, 303);
    const review = await (await t.get(ADMIN, '/reviews')).text();
    assert.match(review, /<li class="row plain review">/);
    assert.match(review, /Quest &lt;b&gt;/);
    assert.match(review, /Sent by alice/);
    assert.match(review, /<ol class="task-list"><li>Follow<\/li><li>Join<\/li><\/ol>/);
    assert.match(review, /<button name="decision" value="approve">Approve<\/button><button class="secondary" name="decision" value="reject">Reject<\/button>/);
    assert.doesNotMatch(review.split('<main>')[1], / · /, 'no dot-joined text rows');
    const members = await (await t.get(ADMIN, '/members')).text();
    assert.match(members, /<dl class="facts large">[\s\S]*Members[\s\S]*Admins[\s\S]*Blocked/);
    assert.match(members, /<h3>alice<\/h3>/);
    assert.match(members, /This is you\./);
    assert.doesNotMatch(members.split('<main>')[1], / · /);
    const usage = await (await t.get(ADMIN, '/progress')).text();
    assert.match(usage, /<table>[\s\S]*Tasks tracked[\s\S]*Marked done/);
    assert.match(usage, /0 of 2 members have used a task checklist/);
    const id = await (await t.get(ADMIN, '/members', 'tl_lang=id')).text();
    assert.match(id, /Siapa yang bisa masuk/);
  } finally { await t.close(); }
});

test('live-site fixes: no tabular punctuation, one brand in the home title, an empty favicon, phone header', async () => {
  const t = await setup();
  try {
    const css = readFileSync('theme.css', 'utf8');
    assert.doesNotMatch(css.match(/body\{[^}]*\}/)[0], /tnum|tabular/, 'tabular figures widen commas and full stops in this font');
    assert.match(await (await t.get('', '/')).text(), /<title>THREELABX<\/title>/);
    assert.match(await (await t.get(ALICE, '/mints')).text(), /<title>Mint schedule · THREELABX<\/title>/);
    const icon = await t.get('', '/favicon.ico');
    assert.equal(icon.status, 204);
    assert.match(css, /\.account>\.view-as\{display:none\}|\.account>\.view-as\{/, 'the view-as button folds into the menu on small screens');
    assert.match(await (await t.get(ALICE, '/mints', 'tl_lang=id')).text(), /<span class="short">Profil<\/span>/);
  } finally { await t.close(); }
});
