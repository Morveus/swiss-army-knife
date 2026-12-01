/* Internationalisation. Two languages for now: English (default) and French.
   The catalogue is loaded whole at start-up — a few kilobytes — so that
   switching is instantaneous, with no network round trip and no page reload.

   Rule: no visible string is ever hard-coded in a tool module. Everything goes
   through `t(key)`, and the views are remounted on every language change (see
   `onLangChange` in main.js). */

import { store } from './store.js';
import { EN } from './i18n/en.js';
import { FR } from './i18n/fr.js';

export const LANGS = [
  { id: 'en', label: 'English', locale: 'en-US' },
  { id: 'fr', label: 'Français', locale: 'fr-FR' },
];

const CATALOGS = { en: EN, fr: FR };
const DEFAULT = 'en';

// A separate storage key: the language setting must not compete for writes
// with the `settings` object of the theme engine.
const { s: prefs } = store('lang', { lang: '' });

const known = (id) => LANGS.some((l) => l.id === id);

/** The browser language, when the user has chosen nothing. */
function detect() {
  try {
    const nav = navigator.languages?.[0] || navigator.language || '';
    const base = String(nav).toLowerCase().split('-')[0];
    return known(base) ? base : DEFAULT;
  } catch { return DEFAULT; }
}

let current = known(prefs.lang) ? prefs.lang : detect();

const listeners = new Set();

export const lang = () => current;
export const locale = () => (LANGS.find((l) => l.id === current) || LANGS[0]).locale;

/** Switches language and tells everyone. A no-op if it is already active. */
export function setLang(id) {
  if (!known(id) || id === current) return current;
  current = id;
  prefs.lang = id;
  applyDocumentLang();
  for (const fn of [...listeners]) fn(current);
  return current;
}

export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function applyDocumentLang() {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = current;
  }
}

const interpolate = (str, params) => (params
  ? String(str).replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m))
  : String(str));

/** Translates a key. Falls back to English, then to the key itself. */
export function t(key, params) {
  const value = CATALOGS[current]?.[key] ?? EN[key];
  if (value === undefined) return key;
  if (Array.isArray(value)) return value;
  return interpolate(value, params);
}

/** Raw value (arrays of month names, of day names…). */
export function raw(key) {
  return CATALOGS[current]?.[key] ?? EN[key];
}

let rules = null, rulesFor = null;
function category(n) {
  if (rulesFor !== current) { rules = new Intl.PluralRules(locale()); rulesFor = current; }
  return rules.select(n);
}

/**
 * Plural: looks up `key.one`, `key.other`… according to the language rule.
 * `{n}` is supplied automatically, already formatted for the locale.
 */
export function tn(key, n, params) {
  const p = { n: num(n), ...params };
  const cat = category(n);
  const value = CATALOGS[current]?.[`${key}.${cat}`] ?? CATALOGS[current]?.[`${key}.other`]
    ?? EN[`${key}.${cat}`] ?? EN[`${key}.other`];
  return value === undefined ? `${key}.${cat}` : interpolate(value, p);
}

/** Number formatted for the current locale. */
export const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString(locale()) : String(n));

applyDocumentLang();
