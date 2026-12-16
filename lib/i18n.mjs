// Language and colour scheme for one request. English is the default language; Indonesian is the option.
// Each request runs inside withPrefs(), so t() and page() know the visitor's choice without passing it around.
// Choices are kept in two cookies (tl_lang, tl_theme). With no theme cookie the page follows the system setting.
import { AsyncLocalStorage } from 'node:async_hooks';
import ID from './i18n-id.mjs';

export const LANGS = ['en', 'id'];
export const LANG_NAMES = { en: 'English', id: 'Bahasa Indonesia' };
export const THEMES = ['light', 'dark'];
export const DICTIONARIES = { id: ID };

const store = new AsyncLocalStorage();
const clean = ({ lang, theme } = {}) => ({ lang: LANGS.includes(lang) ? lang : 'en', theme: THEMES.includes(theme) ? theme : '' });
export const withPrefs = (prefs, fn) => store.run(clean(prefs), fn);
export const prefs = () => store.getStore() || { lang: 'en', theme: '' };
export const lang = () => prefs().lang;

// t('English text', { name }) returns the text in the current language, with {name} filled in.
// Values are inserted as given, so escape anything that came from a member before passing it.
// A text without a translation falls back to English.
// The same English word can need different Indonesian words in different places, like a raffle's state "Open"
// (Dibuka) and an "Open" link (Buka). tIn('raffle', 'Open') looks up 'raffle: Open' first, then falls back to t('Open').
export const tIn = (context, text) => DICTIONARIES[lang()]?.[`${context}: ${text}`] ?? t(text);
export function t(text, params) {
  const out = DICTIONARIES[lang()]?.[text] ?? text;
  return params ? out.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m)) : out;
}
