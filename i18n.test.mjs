import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';
import { t, withPrefs, DICTIONARIES } from './lib/i18n.mjs';
import { formatWitaText as formatWita, soonWita, todayWita } from './lib/time.mjs';
import { reasonText } from './lib/points.mjs';

const ID = DICTIONARIES.id;
const ADMIN = '100000000000000099', ALICE = '100000000000000001';

// Every literal t('...') key in the source, so a new English text cannot ship without its Indonesian text.
function sourceKeys() {
  const files = ['app.mjs', 'reminders.mjs', ...readdirSync('lib').filter(f => f.endsWith('.mjs') && f !== 'i18n.mjs' && f !== 'i18n-id.mjs').map(f => `lib/${f}`), ...readdirSync('routes').filter(f => f.endsWith('.mjs')).map(f => `routes/${f}`)];
  const keys = new Set();
  for (const f of files) {
    const s = readFileSync(f, 'utf8');
    const re = /(?<![\w.$])t\(\s*(['"`])/g; let m;
    while ((m = re.exec(s))) {
      const q = m[1]; let j = re.lastIndex, out = '';
      while (s[j] !== q) { if (s[j] === '\\') { out += s[j + 1]; j += 2; } else out += s[j++]; }
      keys.add(out);
    }
  }
  return [...keys];
}
const placeholders = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
const tags = s => [...s.matchAll(/<\/?[a-z][^>]*>/gi)].map(m => m[0]).sort();

test('every English text on the site has Indonesian text with the same placeholders and links', () => {
  const keys = sourceKeys();
  assert.ok(keys.length > 300, `found ${keys.length} texts`);
  const missing = keys.filter(k => !(k in ID));
  assert.deepEqual(missing, [], 'texts without Indonesian');
  for (const [en, id] of Object.entries(ID)) {
    assert.ok(id.trim(), `empty Indonesian for "${en}"`);
    assert.deepEqual(placeholders(id), placeholders(en), `placeholders differ for "${en}"`);
    assert.deepEqual(tags(id), tags(en), `HTML differs for "${en}"`);
  }
});

test('values stored in English (states, phases, categories, statuses, roles, menu notes) have Indonesian text', () => {
  const values = ['Cancelled', 'Upcoming', 'Live now', 'Ended', 'Started', 'Drawn', 'Opens soon', 'Open', 'Closed, waiting for draw',
    'needs review', 'verified', 'high risk', 'Airdrop', 'NFT', 'Testnet', 'Other', 'GTD', 'WL', 'FCFS', 'Public',
    'pending', 'approve', 'reject', 'member', 'admin', 'Home', 'Mints', 'Raffles', 'Opportunities', 'Projects', 'Updates',
    'Submit an opportunity', 'Review queue', 'Members', 'Points', 'Member usage',
    'Approve or reject submissions', 'Access, roles and blocks', 'Totals and manual changes', 'Who uses which pages', 'raffle: Open'];
  assert.deepEqual(values.filter(v => !(v in ID)), []);
});

test('t() falls back to English, fills placeholders, and follows the request language', () => {
  assert.equal(t('Log out'), 'Log out');
  assert.equal(withPrefs({ lang: 'id' }, () => t('Log out')), 'Keluar');
  assert.equal(withPrefs({ lang: 'id' }, () => t('Your Discord ID: {id}', { id: 42 })), 'ID Discord kamu: 42');
  assert.equal(withPrefs({ lang: 'id' }, () => t('A text nobody translated')), 'A text nobody translated');
  assert.equal(withPrefs({ lang: 'fr' }, () => t('Log out')), 'Log out', 'unknown language is English');
  assert.equal(withPrefs({ lang: 'id' }, () => reasonText('Approved opportunity: <b>Drop</b>')), 'Peluang disetujui: &lt;b&gt;Drop&lt;/b&gt;', 'automatic point reasons follow the language');
  assert.equal(withPrefs({ lang: 'id' }, () => reasonText('Hosted <AMA>')), 'Hosted &lt;AMA&gt;', 'typed reasons stay as typed');
});

test('dates use Indonesian month and day names in Indonesian', () => {
  const iso = '2026-12-20T12:00:00.000Z', now = '2026-12-16T02:00:00.000Z';
  assert.equal(formatWita(iso), '20 Dec 2026, 20:00 WITA');
  withPrefs({ lang: 'id' }, () => {
    assert.equal(formatWita('2026-05-20T12:00:00.000Z'), '20 Mei 2026, 20:00 WITA');
    assert.equal(todayWita(now), 'Rabu 16 Desember');
    assert.equal(soonWita(iso, now), 'Min 20 Des, 20:00');
    assert.equal(soonWita(iso, now, { inline: true }), 'Min 20 Des pukul 20:00');
    assert.equal(soonWita('2026-12-16T12:00:00.000Z', now), 'Hari ini, 20:00');
    assert.equal(soonWita('2026-12-17T12:00:00.000Z', now, { inline: true }), 'besok pukul 20:00');
  });
});

test('dark colours are the same for a saved choice and for the system setting, and every hard-coded colour has a dark value', () => {
  const css = readFileSync('theme.css', 'utf8');
  const saved = css.match(/:root\[data-theme=dark\]\{([^}]*)\}/)[1];
  const system = css.match(/@media\(prefers-color-scheme:dark\)\{:root:not\(\[data-theme=light\]\)\{([^}]*)\}/)[1];
  assert.equal(saved, system);
  const light = css.match(/:root\{([^}]*)\}/)[1];
  const vars = s => [...s.matchAll(/--([\w-]+):/g)].map(m => m[1]);
  const colourVars = vars(light).filter(v => !['radius', 'measure'].includes(v));
  assert.deepEqual(colourVars.filter(v => !vars(saved).includes(v)), [], 'light colours without a dark value');
  const rules = css.replace(/:root[^{]*\{[^}]*\}/g, '').replace(/@media\(prefers-color-scheme:dark\)\{:root:not\(\[data-theme=light\]\)\{[^}]*\}\}/, '');
  assert.doesNotMatch(rules, /#[0-9a-f]{3,6}\b|rgba?\(/i, 'colours outside the variables');
});

async function setup(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'threelabs-i18n-'));
  const app = createApp({ dbPath: join(dir, 'app.db'), adminIds: [ADMIN], secret: 's', origin: 'https://threelabs.test', testMode: true, ...opts });
  app.listen(0, '127.0.0.1'); await new Promise(r => app.once('listening', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  app.db.prepare("INSERT INTO members(id,role,username) VALUES(?,'member','alice')").run(ALICE);
  const get = (path, { user, cookie } = {}) => fetch(base + path, { redirect: 'manual', headers: { ...(user ? { 'x-test-user': user } : {}), ...(cookie ? { cookie } : {}) } });
  const post = (path, data, headers = {}) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(data) });
  return { app, get, post, close: async () => { await new Promise(r => app.close(r)); app.db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('everyone sees the globe language menu and the light/dark switch; English and system colours by default', async () => {
  const s = await setup();
  try {
    const html = await (await s.get('/')).text();
    assert.match(html, /<html lang="en">/, 'no saved theme: no data-theme, the system setting decides');
    assert.match(html, /<details class="menu lang-menu"><summary aria-label="Language: English"[^>]*><svg[^>]*>.*?<\/svg><span class="code">EN<\/span>/);
    assert.match(html, /<form method="post" action="\/prefs\/lang"><input type="hidden" name="next" value="\/">/);
    assert.match(html, /<button name="lang" value="en" lang="en" aria-current="true"><strong>English<\/strong><span>EN<\/span><\/button><button name="lang" value="id" lang="id"><strong>Bahasa Indonesia<\/strong><span>ID<\/span><\/button>/);
    assert.match(html, /<form class="theme-switch" method="post" action="\/prefs\/theme">.*<button class="to-dark" name="theme" value="dark" aria-label="Switch to dark mode"/);
    assert.match(html, /<button class="to-light" name="theme" value="light" aria-label="Switch to light mode"/);
    assert.match(html, /<meta name="theme-color" content="#ffffff" media="\(prefers-color-scheme: light\)"><meta name="theme-color" content="#1a2126" media="\(prefers-color-scheme: dark\)">/);
    const member = await (await s.get('/mints?x=1', { user: ALICE })).text();
    assert.match(member, /name="next" value="\/mints\?x=1"/, 'the menu brings you back to the same page');
  } finally { await s.close(); }
});

test('choosing a language or theme saves it for a year and returns to the same page', async () => {
  const s = await setup();
  try {
    const lang = await s.post('/prefs/lang', { lang: 'id', next: '/mints?past=1' });
    assert.equal(lang.status, 303);
    assert.equal(lang.headers.get('location'), '/mints?past=1');
    assert.match(lang.headers.get('set-cookie'), /^tl_lang=id;.*Max-Age=31536000/i);
    assert.match(lang.headers.get('set-cookie'), /HttpOnly/i);
    const theme = await s.post('/prefs/theme', { theme: 'dark', next: '/' });
    assert.equal(theme.status, 303);
    assert.match(theme.headers.get('set-cookie'), /^tl_theme=dark;/);
    for (const next of ['https://evil.example/', '//evil.example', '/../x', '/callback?code=1', '/logout', 'mints']) {
      assert.equal((await s.post('/prefs/lang', { lang: 'en', next })).headers.get('location'), '/', `unsafe next ${next}`);
    }
    assert.equal((await s.post('/prefs/lang', { lang: 'fr' })).status, 400);
    assert.equal((await s.post('/prefs/theme', { theme: 'blue' })).status, 400);
    assert.equal((await s.post('/prefs/theme', { theme: 'dark' }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  } finally { await s.close(); }
});

test('the language and theme forms only accept posts from the site itself', async () => {
  const s = await setup({ testMode: false });
  try {
    assert.equal((await s.post('/prefs/lang', { lang: 'id' }, { origin: 'https://evil.example' })).status, 403);
    const ok = await s.post('/prefs/lang', { lang: 'id' }, { origin: 'https://threelabs.test' });
    assert.equal(ok.status, 303);
    assert.match(ok.headers.get('set-cookie'), /tl_lang=id;.*Secure/i);
  } finally { await s.close(); }
});

test('pages follow the saved language and theme', async () => {
  const s = await setup();
  try {
    const visitor = await (await s.get('/', { cookie: 'tl_lang=id; tl_theme=dark' })).text();
    assert.match(visitor, /<html lang="id" data-theme="dark">/);
    assert.match(visitor, /<meta name="theme-color" content="#1a2126">/);
    assert.match(visitor, /<span class="long">Masuk dengan Discord<\/span><span class="short">Masuk<\/span>/);
    assert.match(visitor, /aria-label="Bahasa: Bahasa Indonesia"/);
    assert.match(visitor, /<span class="code">ID<\/span>/);
    assert.match(visitor, /<button name="lang" value="id" lang="id" aria-current="true">/);
    const light = await (await s.get('/', { cookie: 'tl_theme=light' })).text();
    assert.match(light, /<html lang="en" data-theme="light">/);
    assert.match(await (await s.get('/', { cookie: 'tl_lang=xx; tl_theme=neon' })).text(), /<html lang="en">/, 'unknown values are ignored');
    const home = await (await s.get('/', { user: ALICE, cookie: 'tl_lang=id' })).text();
    assert.match(home, /Semua waktu dalam <span data-tz-zone>WITA<\/span>/);
    assert.match(home, />Keluar</);
    assert.match(home, /aria-label="Bagian"/);
    for (const word of ['Mint', 'Raffle', 'Peluang', 'Proyek', 'Kabar', 'Foto Profile Discord']) assert.match(home, new RegExp(`>${word}<`));
    assert.doesNotMatch(home, />Log out</);
    const admin = await (await s.get('/members', { user: ADMIN, cookie: 'tl_lang=id' })).text();
    assert.match(admin, /Antrean tinjauan/);
    assert.match(admin, /Tambah manual/);
    const wallet = await (await s.get('/wallet', { user: ALICE, cookie: 'tl_lang=id' })).text();
    assert.match(wallet, /data-no-wallet="Wallet browser tidak ditemukan\./);
  } finally { await s.close(); }
});
