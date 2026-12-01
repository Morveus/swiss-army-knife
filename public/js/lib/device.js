/* What a browser says about the machine it runs on — read, never stored.

   Everything here is pure: `readSnapshot()` takes an environment (a `window`,
   or a fake one under Node) and returns a plain object of primitives. Nothing
   in this file touches the DOM, the network or the `localStorage`, and no
   value read here is ever persisted or hashed into an identifier.

   The environment is treated as hostile even though it is the browser's own:
   a value may be a getter that throws, a string of ten megabytes, an
   array-like claiming a length of a billion. Every read goes through `safe()`,
   every string through `cleanText()` and every list through `cleanList()`,
   which bound both length and iteration count. */

/** Characters kept from any single value. Long enough for a `User-Agent`
    (the longest real ones sit around 200), short enough to stay harmless. */
export const MAX_VALUE = 512;

/** Items kept from any list (the language list, in practice). */
export const MAX_LIST = 24;

/** Control characters, C0 and C1: a newline in a value would break a Markdown
    table, and the rest is invisible in a bug report. */
function stripControl(s) {
  let text = '';
  for (const ch of s) {
    const code = ch.codePointAt(0);
    text += (code < 32 || (code >= 127 && code <= 159)) ? ' ' : ch;
  }
  return text;
}

/** Reads a value that may throw, may be a getter, may not exist at all. */
export function safe(read, fallback = null) {
  try {
    const v = read();
    return v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

/** One line of printable text, bounded. The slice comes first: no regular
    expression ever sees an unbounded string. */
export function cleanText(value, max = MAX_VALUE) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'symbol' || typeof value === 'function') return null;
  let s = safe(() => String(value));
  if (s === null) return null;
  s = stripControl(s.slice(0, max + 1)).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** A bounded list of clean strings out of anything array-like. The length is
    read once, clamped, and used only as a loop bound: a hostile
    `{ length: 1e9 }` costs `MAX_LIST` iterations, not a frozen tab. */
export function cleanList(value, max = MAX_LIST) {
  if (!value || typeof value !== 'object') return [];
  const len = safe(() => Number(value.length), 0);
  if (!Number.isFinite(len) || len <= 0) return [];
  const bound = Math.min(Math.floor(len), max);
  const out = [];
  for (let i = 0; i < bound; i++) {
    const item = cleanText(safe(() => value[i]), 120);
    if (item) out.push(item);
  }
  return out;
}

/** A finite number, or null. `min`/`max` reject the absurd rather than clamp
    it: a screen 2^53 pixels wide is a lie, not a very large screen. */
export function cleanNumber(value, { min = 0, max = 1e9 } = {}) {
  // `Number(null)` is 0 and `Number(true)` is 1: an absent value would
  // otherwise be reported as a real measurement of zero.
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = safe(() => (typeof value === 'number' ? value : Number(value)));
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

/** `matchMedia` as a tri-state: true, false, or null when the query cannot be
    answered — no `matchMedia`, or a feature the browser does not know. */
export function media(env, query) {
  const mm = safe(() => env.matchMedia);
  if (typeof mm !== 'function') return null;
  const res = safe(() => mm.call(env, query));
  if (!res || typeof res !== 'object') return null;
  const m = safe(() => res.matches);
  return typeof m === 'boolean' ? m : null;
}

/** First query that matches wins; null when none does, or none can be asked. */
function firstMatch(env, pairs) {
  for (const [query, value] of pairs) if (media(env, query) === true) return value;
  return null;
}

/* ------------------------------ Capabilities ------------------------------ */

/** One line each, answered by yes or no. The tests are deliberately shallow:
    the point is to say what the platform exposes, not to exercise it. */
export const CAPABILITIES = [
  { id: 'webcrypto', test: (env) => !!(env.crypto && env.crypto.subtle) },
  { id: 'compressionStream', test: (env) => typeof env.CompressionStream === 'function' },
  { id: 'offscreenCanvas', test: (env) => typeof env.OffscreenCanvas === 'function' },
  { id: 'webgl', test: (env) => hasWebgl(env) },
  { id: 'webassembly', test: (env) => !!env.WebAssembly && typeof env.WebAssembly.instantiate === 'function' },
  { id: 'sharedArrayBuffer', test: (env) => typeof env.SharedArrayBuffer === 'function' },
];

/** WebGL needs an actual context to be honest about it: the constructor exists
    on machines where no context can be created. The canvas is never attached
    to the document, and the context is released straight away. */
function hasWebgl(env) {
  const doc = safe(() => env.document);
  if (!doc || typeof doc.createElement !== 'function') return false;
  const canvas = doc.createElement('canvas');
  if (!canvas || typeof canvas.getContext !== 'function') return false;
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  if (!gl) return false;
  const lose = safe(() => gl.getExtension('WEBGL_lose_context'));
  safe(() => lose && lose.loseContext());
  return true;
}

export function detectCapabilities(env) {
  return CAPABILITIES.map(({ id, test }) => ({ id, ok: safe(() => !!test(env), false) === true }));
}

/* -------------------------------- Snapshot -------------------------------- */

/** Reads the environment once. Every field is a primitive, a small array or
    null; the object is built from literal keys only, so nothing coming from
    the environment can land in a key position (no `__proto__`, no
    `constructor`, no `prototype`). */
export function readSnapshot(env) {
  const e = env || {};
  const nav = safe(() => e.navigator) || {};
  const scr = safe(() => e.screen) || {};
  const conn = safe(() => nav.connection) || {};

  const orientation = cleanText(safe(() => scr.orientation && scr.orientation.type), 40)
    || firstMatch(e, [['(orientation: portrait)', 'portrait'], ['(orientation: landscape)', 'landscape']]);
  const online = safe(() => nav.onLine);
  const saveData = safe(() => conn.saveData);

  return {
    screen: {
      width: cleanNumber(safe(() => scr.width), { max: 1e6 }),
      height: cleanNumber(safe(() => scr.height), { max: 1e6 }),
      availWidth: cleanNumber(safe(() => scr.availWidth), { max: 1e6 }),
      availHeight: cleanNumber(safe(() => scr.availHeight), { max: 1e6 }),
      pixelRatio: cleanNumber(safe(() => e.devicePixelRatio), { min: 0.01, max: 64 }),
      orientation,
      colorDepth: cleanNumber(safe(() => scr.colorDepth), { min: 1, max: 128 }),
      dynamicRange: firstMatch(e, [['(dynamic-range: high)', 'high'], ['(dynamic-range: standard)', 'standard']]),
    },
    window: {
      innerWidth: cleanNumber(safe(() => e.innerWidth), { max: 1e6 }),
      innerHeight: cleanNumber(safe(() => e.innerHeight), { max: 1e6 }),
      outerWidth: cleanNumber(safe(() => e.outerWidth), { max: 1e6 }),
      outerHeight: cleanNumber(safe(() => e.outerHeight), { max: 1e6 }),
    },
    browser: {
      userAgent: cleanText(safe(() => nav.userAgent)),
      languages: cleanList(safe(() => nav.languages)),
      language: cleanText(safe(() => nav.language), 40),
      platform: cleanText(safe(() => nav.platform), 80),
      cores: cleanNumber(safe(() => nav.hardwareConcurrency), { min: 1, max: 4096 }),
      memoryGb: cleanNumber(safe(() => nav.deviceMemory), { min: 0.1, max: 1024 }),
      online: typeof online === 'boolean' ? online : null,
      effectiveType: cleanText(safe(() => conn.effectiveType), 20),
      downlink: cleanNumber(safe(() => conn.downlink), { min: 0, max: 1e5 }),
      rtt: cleanNumber(safe(() => conn.rtt), { min: 0, max: 1e6 }),
    },
    prefs: {
      colorScheme: firstMatch(e, [['(prefers-color-scheme: dark)', 'dark'], ['(prefers-color-scheme: light)', 'light']]),
      reducedMotion: media(e, '(prefers-reduced-motion: reduce)'),
      contrast: firstMatch(e, [
        ['(forced-colors: active)', 'forced'],
        ['(prefers-contrast: more)', 'more'],
        ['(prefers-contrast: less)', 'less'],
        ['(prefers-contrast: no-preference)', 'none'],
      ]),
      reducedData: media(e, '(prefers-reduced-data: reduce)'),
      saveData: typeof saveData === 'boolean' ? saveData : null,
    },
    capabilities: detectCapabilities(e),
  };
}

/* -------------------------------- Markdown -------------------------------- */

/** A table cell: one bounded line, with the pipe neutralised so that a value
    can never forge a column. */
export function mdCell(value) {
  const s = cleanText(value);
  return s === null ? '-' : s.replace(/\|/g, '\\|');
}

/**
 * Renders `[{ title, rows: [[label, value], …] }]` as Markdown, ready to be
 * pasted into a bug report. Sections without rows are dropped, and both the
 * section count and the row count are bounded.
 */
export function toMarkdown(sections, { title = null } = {}) {
  const parts = [];
  const head = cleanText(title, 120);
  if (head) parts.push(`# ${head}`, '');
  for (const section of Array.isArray(sections) ? sections.slice(0, 32) : []) {
    const rows = (section && Array.isArray(section.rows) ? section.rows : []).slice(0, 128);
    if (!rows.length) continue;
    const name = cleanText(section && section.title, 120);
    if (name) parts.push(`## ${name}`, '');
    parts.push('| | |', '|---|---|');
    for (const row of rows) parts.push(`| ${mdCell(row && row[0])} | ${mdCell(row && row[1])} |`);
    parts.push('');
  }
  return parts.join('\n').trimEnd();
}
