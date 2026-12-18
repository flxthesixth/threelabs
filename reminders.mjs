import { DatabaseSync } from 'node:sqlite';
import { formatWitaText as formatWita } from './lib/time.mjs';
import { schema as watchlistSchema } from './lib/watchlist.mjs';
import { t, withPrefs, LANGS } from './lib/i18n.mjs';

// Language: each watchlist DM is written in the member's language (members.lang, saved by the site from the
// language menu), and English when none is saved. Channel posts go to everyone, so they carry English first and
// Indonesian below it. inLang() runs a message builder in one language; both() joins the two versions.
const inLang = (lang, fn) => withPrefs({ lang: LANGS.includes(lang) ? lang : 'en' }, fn);
const both = fn => { const en = inLang('en', fn), id = inLang('id', fn); return en === id ? en : `${en}\n\n${id}`; };

const WEBHOOK = /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/;

// --- Opportunity deadlines: one post the day before (date-only deadlines, UTC). ---
export function dueReminders(db, today) {
  const tomorrow = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(tomorrow.getTime())) throw new Error('Invalid date');
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return db.prepare('SELECT o.id,s.title,s.deadline,s.source FROM opportunities o JOIN submissions s ON s.id=o.submission_id WHERE s.deadline=? ORDER BY o.id').all(tomorrow.toISOString().slice(0, 10));
}

export async function sendReminders(db, webhook, today, fetcher = fetch) {
  if (!WEBHOOK.test(webhook)) throw new Error('Invalid Discord webhook');
  db.exec('CREATE TABLE IF NOT EXISTS reminder_sent (opportunity_id INTEGER NOT NULL, deadline TEXT NOT NULL, PRIMARY KEY(opportunity_id,deadline))');
  let count = 0;
  for (const x of dueReminders(db, today)) {
    if (db.prepare('SELECT 1 FROM reminder_sent WHERE opportunity_id=? AND deadline=?').get(x.id, x.deadline)) continue;
    const text = both(() => t('Deadline tomorrow: {title} ({date})', { title: x.title.slice(0, 150), date: x.deadline })) + `\n${x.source}`;
    const response = await fetcher(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }) });
    if (!response.ok) throw new Error(`Discord reminder failed: HTTP ${response.status}`);
    db.prepare('INSERT OR IGNORE INTO reminder_sent(opportunity_id,deadline) VALUES(?,?)').run(x.id, x.deadline);
    count++;
  }
  return count;
}

// --- Mints and raffles: posts 24 hours and 1 hour before, plus a note when a raffle is drawn. ---
// Run this every 10 minutes. If a run is late (say the first run is 30 minutes before a mint), only the
// nearest reminder goes out, so members never get "24 hours" and "1 hour" at the same moment.
export const SLOTS = [{ key: '1h', ms: 3600 * 1000 }, { key: '24h', ms: 24 * 3600 * 1000 }];
const hasTable = (db, name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const until = ms => ms < 90 * 60 * 1000 ? t('{n} minutes', { n: Math.max(1, Math.round(ms / 60000)) }) : t('{n} hours', { n: Math.round(ms / 3600000) });

export function dueEvents(db, now = new Date(), origin = '') {
  const nowIso = now.toISOString(), horizon = new Date(now.getTime() + SLOTS.at(-1).ms).toISOString();
  const events = [];
  if (hasTable(db, 'mints')) for (const m of db.prepare("SELECT m.id, m.project_id, m.phase, m.starts_at, m.price, p.name project FROM mints m JOIN projects p ON p.id=m.project_id WHERE m.status='scheduled' AND m.starts_at > ? AND m.starts_at <= ? ORDER BY m.starts_at").all(nowIso, horizon)) {
    events.push({ kind: 'mint', id: m.id, projectId: m.project_id, project: m.project, at: m.starts_at, text: ms => t('Mint reminder: {project} {phase} starts in {left}, {when}', { project: m.project, phase: t(m.phase), left: until(ms), when: formatWita(m.starts_at) }) + (m.price ? t(', price {price}', { price: m.price }) : '') + '.', link: `${origin}/mints/${m.id}` });
  }
  if (hasTable(db, 'raffles')) for (const r of db.prepare("SELECT id, title, prize, closes_at FROM raffles WHERE status='open' AND opens_at <= ? AND closes_at > ? AND closes_at <= ? ORDER BY closes_at").all(nowIso, nowIso, horizon)) {
    events.push({ kind: 'raffle_close', id: r.id, at: r.closes_at, text: ms => t('Raffle closing in {left}: {title} (prize: {prize}). Join before {when}.', { left: until(ms), title: r.title, prize: r.prize, when: formatWita(r.closes_at) }), link: `${origin}/raffles/${r.id}` });
  }
  // ms: time left until the event. e.text(ms) is the message in the current language (see inLang), without the link.
  return events.map(e => ({ ...e, due: SLOTS.filter(s => Date.parse(e.at) - now.getTime() <= s.ms).map(s => s.key), ms: Date.parse(e.at) - now.getTime() })).filter(e => e.due.length);
}

export async function sendEventReminders(db, { webhook, origin, roleId = '', now = new Date(), fetcher = fetch }) {
  if (!WEBHOOK.test(webhook)) throw new Error('Invalid Discord webhook');
  if (roleId && !/^\d{15,25}$/.test(roleId)) throw new Error('DISCORD_REMINDER_ROLE_ID must be a Discord role ID');
  db.exec('CREATE TABLE IF NOT EXISTS reminder_log(kind TEXT NOT NULL, ref_id INTEGER NOT NULL, at TEXT NOT NULL, slot TEXT NOT NULL, sent_at TEXT NOT NULL, PRIMARY KEY(kind, ref_id, at, slot))');
  const logged = (e, slot) => db.prepare('SELECT 1 FROM reminder_log WHERE kind=? AND ref_id=? AND at=? AND slot=?').get(e.kind, e.id, e.at, slot);
  const post = async content => {
    const body = roleId ? { content: `<@&${roleId}> ${content}`, allowed_mentions: { parse: [], roles: [roleId] } } : { content, allowed_mentions: { parse: [] } };
    const response = await fetcher(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Discord reminder failed: HTTP ${response.status}`);
  };
  const outbox = dueEvents(db, now, origin).filter(e => !logged(e, e.due[0])).map(e => ({ ...e, content: `${both(() => e.text(e.ms))}\n${e.link}` }));
  if (hasTable(db, 'raffles')) for (const r of db.prepare("SELECT id, title, drawn_at FROM raffles WHERE status='drawn' AND drawn_at >= ?").all(new Date(now.getTime() - 86400000).toISOString())) {
    const e = { kind: 'raffle_drawn', id: r.id, at: r.drawn_at, due: ['drawn'] };
    if (!logged(e, 'drawn')) outbox.push({ ...e, content: `${both(() => t('Raffle drawn: {title}. Check the winners on the site.', { title: r.title }))}\n${origin}/raffles/${r.id}` });
  }
  for (const e of outbox) {
    await post(e.content.slice(0, 1900));
    for (const slot of e.due) db.prepare('INSERT OR IGNORE INTO reminder_log(kind,ref_id,at,slot,sent_at) VALUES(?,?,?,?,?)').run(e.kind, e.id, e.at, slot, now.toISOString());
  }
  return outbox.length;
}

// --- Watchlist: a direct message to each member who follows the project, 24 hours and 1 hour before its mints. ---
// Sent by the site's own Discord bot (DISCORD_BOT_TOKEN). The bot needs no permissions and no privileged intents,
// but it must be in the threelabx server, and Discord only delivers to members who share a server with the bot and
// allow direct messages from server members. A refused DM is logged as 'refused' and not retried for that reminder.
const API = 'https://discord.com/api/v10';
export const validBotToken = x => /^[\w.-]{20,200}$/.test(String(x ?? ''));
const pause = ms => new Promise(r => setTimeout(r, ms));

export async function sendWatchlistDms(db, { botToken, origin, now = new Date(), fetcher = fetch, sleep = pause, gapMs = 300 }) {
  if (!validBotToken(botToken)) throw new Error('DISCORD_BOT_TOKEN is not a Discord bot token');
  watchlistSchema(db);
  const headers = { authorization: `Bot ${botToken}`, 'content-type': 'application/json' };
  // One Discord call, retried once after a rate limit. Returns the response.
  const call = async (path, body) => {
    for (let attempt = 0; ; attempt++) {
      const response = await fetcher(`${API}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
      if (response.status !== 429 || attempt === 1) return response;
      const info = await response.json().catch(() => ({}));
      await sleep(Math.min(30, Number(info.retry_after) || 5) * 1000);
    }
  };
  const channelFor = async memberId => {
    const cached = db.prepare('SELECT channel_id FROM dm_channels WHERE member_id=?').get(memberId)?.channel_id;
    if (cached) return cached;
    const response = await call('/users/@me/channels', { recipient_id: memberId });
    if (response.status === 401) throw new Error('Discord refused DISCORD_BOT_TOKEN (HTTP 401)');
    if (!response.ok) return null;
    const channel = await response.json();
    if (!/^\d{15,25}$/.test(String(channel?.id ?? ''))) return null;
    db.prepare('INSERT OR REPLACE INTO dm_channels(member_id,channel_id) VALUES(?,?)').run(memberId, channel.id);
    return channel.id;
  };
  const logged = (memberId, e) => db.prepare('SELECT 1 FROM dm_log WHERE member_id=? AND mint_id=? AND at=? AND slot=?').get(memberId, e.id, e.at, e.due[0]);
  const log = (memberId, e, status) => { for (const slot of e.due) db.prepare('INSERT OR IGNORE INTO dm_log(member_id,mint_id,at,slot,status,sent_at) VALUES(?,?,?,?,?,?)').run(memberId, e.id, e.at, slot, status, now.toISOString()); };
  // Databases from before the language column (the site adds it on start) are read as English.
  const hasLang = db.prepare('PRAGMA table_info(members)').all().some(c => c.name === 'lang');
  let sent = 0, first = true;
  for (const e of dueEvents(db, now, origin).filter(x => x.kind === 'mint')) {
    const followers = db.prepare(`SELECT w.member_id, ${hasLang ? 'm.lang' : "''"} lang FROM watchlist w JOIN members m ON m.id=w.member_id AND m.blocked=0 WHERE w.project_id=? ORDER BY w.member_id`).all(e.projectId);
    const message = lang => inLang(lang, () => `${e.text(e.ms)}\n${e.link}\n${t('You get this because you follow {project} on THREELABX. Unfollow: {link}', { project: e.project, link: `${origin}/watchlist` })}`).slice(0, 1900);
    for (const { member_id: memberId, lang } of followers) {
      const content = message(lang);
      if (logged(memberId, e)) continue;
      if (!first) await sleep(gapMs);
      first = false;
      let channel = await channelFor(memberId);
      let response = channel && await call(`/channels/${channel}/messages`, { content, allowed_mentions: { parse: [] } });
      if (response?.status === 404) {
        // A cached channel that no longer works: open a fresh one once.
        db.prepare('DELETE FROM dm_channels WHERE member_id=?').run(memberId);
        channel = await channelFor(memberId);
        response = channel && await call(`/channels/${channel}/messages`, { content, allowed_mentions: { parse: [] } });
      }
      if (response?.status === 401) throw new Error('Discord refused DISCORD_BOT_TOKEN (HTTP 401)');
      if (response?.status === 429) return sent; // still rate limited: the next run carries on
      if (response?.ok) { log(memberId, e, 'sent'); sent++; }
      else if (!response || response.status === 403 || response.status === 400) log(memberId, e, 'refused');
      else throw new Error(`Discord DM failed: HTTP ${response.status}`);
    }
  }
  return sent;
}

// Posts to the channel webhook when DISCORD_WEBHOOK_URL is set, and sends watchlist DMs when DISCORD_BOT_TOKEN is set.
export async function runReminders(db, { webhook = '', botToken = '', origin, roleId, now = new Date(), fetcher = fetch, sleep }) {
  if (!webhook && !botToken) throw new Error('Set DISCORD_WEBHOOK_URL, DISCORD_BOT_TOKEN, or both');
  const result = { deadlines: 0, events: 0, dms: 0 };
  if (webhook) {
    result.deadlines = await sendReminders(db, webhook, now.toISOString().slice(0, 10), fetcher);
    result.events = await sendEventReminders(db, { webhook, origin, roleId, now, fetcher });
  }
  if (botToken) result.dms = await sendWatchlistDms(db, { botToken, origin, now, fetcher, sleep });
  return result;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { DB_PATH = 'radar.db', DISCORD_WEBHOOK_URL = '', DISCORD_BOT_TOKEN = '', ORIGIN, DISCORD_REMINDER_ROLE_ID = '', REMINDERS_DRY_RUN } = process.env;
  if (!ORIGIN) throw new Error('ORIGIN required for links in reminders');
  const db = new DatabaseSync(DB_PATH);
  const dryRun = REMINDERS_DRY_RUN === '1';
  try {
    if (dryRun) {
      // Prints what would be posted and changes nothing: no Discord call, and the sent-log is rolled back.
      const reply = body => ({ ok: true, status: 200, json: async () => body });
      const printer = async (url, options) => {
        const body = JSON.parse(options.body);
        if (String(url).endsWith('/users/@me/channels')) return reply({ id: `9${body.recipient_id}`.slice(0, 25) });
        console.log(`--- would ${String(url).includes('/channels/') ? 'DM a follower' : 'post'} ---\n` + body.content); return reply({});
      };
      db.exec('BEGIN');
      try { const sent = await runReminders(db, { webhook: 'https://discord.com/api/webhooks/0/dry-run', botToken: DISCORD_BOT_TOKEN.trim() ? 'dry-run-token-not-a-real-one' : '', origin: ORIGIN, roleId: DISCORD_REMINDER_ROLE_ID.trim(), fetcher: printer, sleep: async () => {} }); console.log(`Dry run: ${sent.deadlines + sent.events} posts, ${sent.dms} DMs`); }
      finally { db.exec('ROLLBACK'); }
    } else {
      const sent = await runReminders(db, { webhook: DISCORD_WEBHOOK_URL.trim(), botToken: DISCORD_BOT_TOKEN.trim(), origin: ORIGIN, roleId: DISCORD_REMINDER_ROLE_ID.trim() });
      console.log(`Sent ${sent.deadlines} deadline and ${sent.events} mint/raffle reminders, and ${sent.dms} watchlist DMs`);
    }
  } finally { db.close(); }
}
