import { DatabaseSync } from 'node:sqlite';
import { formatWita } from './lib/time.mjs';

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
    const text = `Deadline tomorrow: ${x.title.slice(0, 150)} (${x.deadline})\n${x.source}`;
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
const until = ms => ms < 90 * 60 * 1000 ? `${Math.max(1, Math.round(ms / 60000))} minutes` : `${Math.round(ms / 3600000)} hours`;

export function dueEvents(db, now = new Date(), origin = '') {
  const nowIso = now.toISOString(), horizon = new Date(now.getTime() + SLOTS.at(-1).ms).toISOString();
  const events = [];
  if (hasTable(db, 'mints')) for (const m of db.prepare("SELECT m.id, m.phase, m.starts_at, m.price, p.name project FROM mints m JOIN projects p ON p.id=m.project_id WHERE m.status='scheduled' AND m.starts_at > ? AND m.starts_at <= ? ORDER BY m.starts_at").all(nowIso, horizon)) {
    events.push({ kind: 'mint', id: m.id, at: m.starts_at, text: left => `Mint reminder: ${m.project} ${m.phase} starts in ${left}, ${formatWita(m.starts_at)}${m.price ? `, price ${m.price}` : ''}.\n${origin}/mints/${m.id}` });
  }
  if (hasTable(db, 'raffles')) for (const r of db.prepare("SELECT id, title, prize, closes_at FROM raffles WHERE status='open' AND opens_at <= ? AND closes_at > ? AND closes_at <= ? ORDER BY closes_at").all(nowIso, nowIso, horizon)) {
    events.push({ kind: 'raffle_close', id: r.id, at: r.closes_at, text: left => `Raffle closing in ${left}: ${r.title} (prize: ${r.prize}). Join before ${formatWita(r.closes_at)}.\n${origin}/raffles/${r.id}` });
  }
  return events.map(e => ({ ...e, due: SLOTS.filter(s => Date.parse(e.at) - now.getTime() <= s.ms).map(s => s.key), left: until(Date.parse(e.at) - now.getTime()) })).filter(e => e.due.length);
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
  const outbox = dueEvents(db, now, origin).filter(e => !logged(e, e.due[0])).map(e => ({ ...e, content: e.text(e.left) }));
  if (hasTable(db, 'raffles')) for (const r of db.prepare("SELECT id, title, drawn_at FROM raffles WHERE status='drawn' AND drawn_at >= ?").all(new Date(now.getTime() - 86400000).toISOString())) {
    const e = { kind: 'raffle_drawn', id: r.id, at: r.drawn_at, due: ['drawn'] };
    if (!logged(e, 'drawn')) outbox.push({ ...e, content: `Raffle drawn: ${r.title}. Check the winners on the site.\n${origin}/raffles/${r.id}` });
  }
  for (const e of outbox) {
    await post(e.content.slice(0, 1900));
    for (const slot of e.due) db.prepare('INSERT OR IGNORE INTO reminder_log(kind,ref_id,at,slot,sent_at) VALUES(?,?,?,?,?)').run(e.kind, e.id, e.at, slot, now.toISOString());
  }
  return outbox.length;
}

export async function runReminders(db, { webhook, origin, roleId, now = new Date(), fetcher = fetch }) {
  const deadlines = await sendReminders(db, webhook, now.toISOString().slice(0, 10), fetcher);
  const events = await sendEventReminders(db, { webhook, origin, roleId, now, fetcher });
  return { deadlines, events };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { DB_PATH = 'radar.db', DISCORD_WEBHOOK_URL, ORIGIN, DISCORD_REMINDER_ROLE_ID = '', REMINDERS_DRY_RUN } = process.env;
  if (!ORIGIN) throw new Error('ORIGIN required for links in reminders');
  const db = new DatabaseSync(DB_PATH);
  const dryRun = REMINDERS_DRY_RUN === '1';
  try {
    if (dryRun) {
      // Prints what would be posted and changes nothing: no Discord call, and the sent-log is rolled back.
      const printer = async (_url, options) => { console.log('--- would post ---\n' + JSON.parse(options.body).content); return { ok: true }; };
      db.exec('BEGIN');
      try { const sent = await runReminders(db, { webhook: 'https://discord.com/api/webhooks/0/dry-run', origin: ORIGIN, roleId: DISCORD_REMINDER_ROLE_ID.trim(), fetcher: printer }); console.log(`Dry run: ${sent.deadlines + sent.events} posts`); }
      finally { db.exec('ROLLBACK'); }
    } else {
      const sent = await runReminders(db, { webhook: DISCORD_WEBHOOK_URL, origin: ORIGIN, roleId: DISCORD_REMINDER_ROLE_ID.trim() });
      console.log(`Sent ${sent.deadlines} deadline and ${sent.events} mint/raffle reminders`);
    }
  } finally { db.close(); }
}
