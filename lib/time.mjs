// The community runs on WITA (UTC+8, no daylight saving). Times are stored as UTC ISO strings and shown in WITA.
// Month and day names follow the visitor's language (see lib/i18n.mjs); outside a request they are English.
import { lang, t } from './i18n.mjs';

const OFFSET = 8 * 3600 * 1000;
const NAMES = {
  en: { months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], monthsLong: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'], days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], daysShort: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] },
  id: { months: ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'], monthsLong: ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'], days: ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'], daysShort: ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'] },
};
const names = () => NAMES[lang()] || NAMES.en;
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
  if (!iso) return t('TBA');
  const d = new Date(Date.parse(iso) + OFFSET);
  return `${d.getUTCDate()} ${names().months[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} WITA`;
}

export const timeWita = iso => {
  const d = new Date(Date.parse(iso) + OFFSET);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} WITA`;
};

// A date block for schedule rows: day, month and WITA time, with the exact moment in the datetime attribute.
export function when(iso) {
  if (!iso) return `<span class="when"><span class="d">${t('TBA')}</span></span>`;
  const d = new Date(Date.parse(iso) + OFFSET);
  return `<time class="when" datetime="${new Date(Date.parse(iso)).toISOString()}"><span class="d">${d.getUTCDate()}</span><span class="m">${names().months[d.getUTCMonth()]}</span><span class="t">${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}</span></time>`;
}

// SQLite CURRENT_TIMESTAMP values ('YYYY-MM-DD HH:MM:SS', UTC) shown as a WITA date.
export const dateWita = sqliteUtc => {
  const t = Date.parse(`${String(sqliteUtc).replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) return '';
  const d = new Date(t + OFFSET);
  return `${d.getUTCDate()} ${names().months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

const witaDay = iso => toWitaInput(iso).slice(0, 10);

// Today's date in WITA, written out: "Wednesday 16 December" (Indonesian: "Rabu 16 Desember").
export const todayWita = (now = new Date().toISOString()) => {
  const d = new Date(Date.parse(now) + OFFSET), n = names();
  return `${n.days[d.getUTCDay()]} ${d.getUTCDate()} ${n.monthsLong[d.getUTCMonth()]}`;
};

// A moment relative to now, in WITA: "Today, 20:00", "Tomorrow, 14:00" or "Fri 18 Dec, 14:00".
// inline: the form for the middle of a sentence: "today at 20:00", "tomorrow at 14:00", "Fri 18 Dec at 14:00".
export const soonWita = (iso, now = new Date().toISOString(), { inline = false } = {}) => {
  if (!iso) return t('TBA');
  const d = new Date(Date.parse(iso) + OFFSET), n = names(), time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  const today = witaDay(now), tomorrow = witaDay(new Date(Date.parse(now) + 86400000).toISOString()), day = witaDay(iso);
  if (day === today) return inline ? t('today at {time}', { time }) : t('Today, {time}', { time });
  if (day === tomorrow) return inline ? t('tomorrow at {time}', { time }) : t('Tomorrow, {time}', { time });
  const date = `${n.daysShort[d.getUTCDay()]} ${d.getUTCDate()} ${n.months[d.getUTCMonth()]}`;
  return inline ? t('{date} at {time}', { date, time }) : t('{date}, {time}', { date, time });
};
