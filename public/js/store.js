/* Local persistence. No data ever leaves the browser; everything is written to
   localStorage as you type: there is never a "save" button anywhere in the
   application.

   The circular import with i18n.js (which persists the language through
   `store`) is deliberate: `t` is only called at run time, never while the
   module is being evaluated. */

import { t } from './i18n.js';

export const NS = 'sak.v1';
const key = (id) => `${NS}:${id}`;

// `Object.assign` triggers the __proto__ setter: an imported value or a
// tampered-with storage could pollute Object.prototype. We strip those keys.
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
function sanitize(value, depth = 0) {
  if (Array.isArray(value)) return depth > 8 ? [] : value.map((v) => sanitize(v, depth + 1));
  if (!value || typeof value !== 'object') return value;
  if (depth > 8) return {};
  const out = Object.create(null);
  for (const [k, v] of Object.entries(value)) {
    if (UNSAFE.has(k)) continue;
    out[k] = sanitize(v, depth + 1);
  }
  return Object.assign({}, out);
}

/** Reads a JSON value, tolerating storage that is unavailable or corrupted. */
function read(id, fallback) {
  try {
    const raw = localStorage.getItem(key(id));
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? sanitize(parsed) : fallback;
  } catch { return fallback; }
}

/**
 * Persistent state of a tool or a setting.
 * `s` is a proxy: any assignment schedules a write (120 ms).
 * For a deep mutation (pushing into an array…), call `save()`.
 */
export function store(id, defaults) {
  const base = structuredClone(defaults);
  const data = Object.assign(base, read(id, {}));
  let timer = null;

  const flush = () => {
    timer = null;
    try { localStorage.setItem(key(id), JSON.stringify(data)); }
    catch { /* quota full or storage refused: the app stays usable */ }
  };
  const save = () => { if (timer === null) timer = setTimeout(flush, 120); };

  const s = new Proxy(data, {
    set(target, prop, value) { target[prop] = value; save(); return true; },
    deleteProperty(target, prop) { delete target[prop]; save(); return true; },
  });

  const reset = () => {
    for (const k of Object.keys(data)) delete data[k];
    Object.assign(data, structuredClone(defaults));
    flush();
  };

  return { s, save, flush, reset };
}

/** Every key belonging to the application (export / global wipe). */
export function allKeys() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(NS + ':')) out.push(k);
    }
  } catch { /* storage unavailable */ }
  return out;
}

export function exportAll() {
  const dump = {};
  for (const k of allKeys()) {
    try { dump[k.slice(NS.length + 1)] = JSON.parse(localStorage.getItem(k)); } catch { /* unreadable key */ }
  }
  return { format: 'swiss-army-knife', version: 1, exportedAt: new Date().toISOString(), data: dump };
}

/** Restores an export. Returns the number of keys written, throws if the format is invalid. */
export function importAll(payload) {
  if (!payload || payload.format !== 'swiss-army-knife' || !payload.data || typeof payload.data !== 'object') {
    throw new Error(t('store.badFile'));
  }
  let n = 0;
  for (const [id, value] of Object.entries(payload.data)) {
    if (!/^[a-z0-9._-]{1,64}$/i.test(id) || UNSAFE.has(id)) continue;   // no exotic id in storage
    localStorage.setItem(key(id), JSON.stringify(sanitize(value)));
    n++;
  }
  return n;
}

export function clearAll() {
  for (const k of allKeys()) localStorage.removeItem(k);
}
