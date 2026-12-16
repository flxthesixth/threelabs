// The community runs on WITA (UTC+8, no daylight saving). Times are stored as UTC ISO strings and shown in WITA.
const OFFSET = 8 * 3600 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = n => String(n).padStart(2, '0');

// 'YYYY-MM-DDTHH:MM' typed in WITA -> UTC ISO string, or null when invalid.
export function parseWita(local) {
  if (typeof local !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)) return null;
  const [Y, M, D, h, mi] = local.split(/[-T:]/).map(Number);
  const wall = new Date(Date.UTC(Y, M - 1, D, h, mi));
  if (wall.getUTCFullYear() !== Y || wall.getUTCMonth() !== M - 1 || wall.getUTCDate() !== D || h > 23 || mi > 59) return null;
  return new Date(wall.getTime() - OFFSET).toISOString();
}

export const toWitaInput = iso => iso ? new Date(Date.parse(iso) + OFFSET).toISOString().slice(0, 16) : '';

export function formatWita(iso) {
  if (!iso) return 'TBA';
  const d = new Date(Date.parse(iso) + OFFSET);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} WITA`;
}

export const timeWita = iso => {
  const d = new Date(Date.parse(iso) + OFFSET);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} WITA`;
};

// A date block for schedule rows: day, month and WITA time, with the exact moment in the datetime attribute.
export function when(iso) {
  if (!iso) return '<span class="when"><span class="d">TBA</span></span>';
  const d = new Date(Date.parse(iso) + OFFSET);
  return `<time class="when" datetime="${new Date(Date.parse(iso)).toISOString()}"><span class="d">${d.getUTCDate()}</span><span class="m">${MONTHS[d.getUTCMonth()]}</span><span class="t">${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}</span></time>`;
}

// SQLite CURRENT_TIMESTAMP values ('YYYY-MM-DD HH:MM:SS', UTC) shown as a WITA date.
export const dateWita = sqliteUtc => {
  const t = Date.parse(`${String(sqliteUtc).replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) return '';
  const d = new Date(t + OFFSET);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
