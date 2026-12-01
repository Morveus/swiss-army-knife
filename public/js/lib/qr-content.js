/* What a decoded QR code actually says.

   The payload of a QR code is a string somebody else wrote. It may be a URL,
   a wifi credential, a contact card, a TOTP secret — or a `javascript:` URI
   printed on a sticker and left on a café table. So this module has two jobs,
   and the second matters more than the first:

   - recognise the usual shapes and split them into labelled fields, so the
     interface can show a wifi password as a wifi password rather than as a
     line of punctuation;
   - decide what, if anything, may become a clickable link. That decision is
     an allowlist of schemes, never a denylist: everything not named here is
     shown as text and nothing else.

   The parsers are the deliberately dull kind. No recursion, every loop bounded
   by a constant, no object key ever taken from the input — the fields come out
   as a list of pairs, which is one fewer way to end up with `__proto__` where
   a contact's name should be. */

/** Beyond this we stop parsing structure and call it plain text. A QR code
    tops out at 2953 bytes; anything far past that did not come from one. */
export const MAX_CONTENT = 8192;

const MAX_FIELDS = 64;
const MAX_VALUE = 1024;

/** The only schemes a decoded payload may ever turn into a link. */
export const SAFE_SCHEMES = Object.freeze(['http', 'https', 'mailto', 'tel', 'sms', 'geo']);

const CONTROL = /[\u0000-\u0020\u007f-\u009f]/;

/**
 * The href a payload may be given, or null.
 *
 * Null is the normal answer: `javascript:`, `data:text/html`, `vbscript:`,
 * `file:`, a scheme-relative `//host`, anything carrying a control character
 * or a newline. The caller shows the text instead — it never falls back to
 * "well, maybe it is a URL".
 */
export function safeHref(raw) {
  if (typeof raw !== 'string') return null;
  const url = raw.trim();
  if (!url || url.length > MAX_VALUE * 4 || CONTROL.test(url)) return null;
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(url);
  if (!m) return null;
  if (!SAFE_SCHEMES.includes(m[1].toLowerCase())) return null;
  // A parse that throws is a URL the browser would read differently than we do.
  try { new URL(url); } catch { return null; }
  return url;
}

/** A secret shown as its own length and nothing else. */
export const mask = (value) => '•'.repeat(Math.min(32, Math.max(4, String(value ?? '').length)));

const cut = (value) => {
  const s = String(value ?? '');
  return s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE)}…` : s;
};

/* ------------------------- escaped key:value bodies ----------------------- */

/**
 * The `KEY:value;KEY:value;;` body shared by `WIFI:` and `MECARD:`, where a
 * backslash escapes the punctuation. Returns pairs, in order, never an object.
 */
export function parseEscapedBody(body) {
  const out = [];
  let key = '', value = '', inValue = false;
  for (let i = 0; i < body.length && out.length <= MAX_FIELDS; i++) {
    const ch = body[i];
    if (ch === '\\') { const next = body[++i]; if (next !== undefined) { if (inValue) value += next; else key += next; } continue; }
    if (!inValue && ch === ':') { inValue = true; continue; }
    if (ch === ';') {
      if (key.trim()) out.push({ key: key.trim().toUpperCase(), value: cut(value) });
      key = ''; value = ''; inValue = false;
      continue;
    }
    if (inValue) { if (value.length <= MAX_VALUE) value += ch; } else if (key.length <= 32) key += ch;
  }
  if (key.trim()) out.push({ key: key.trim().toUpperCase(), value: cut(value) });
  return out;
}

const pick = (pairs, key) => pairs.find((p) => p.key === key)?.value ?? '';

/* ---------------------------------- wifi ---------------------------------- */

const WIFI_AUTH = new Map([['WPA', 'WPA'], ['WPA2', 'WPA'], ['WPA2-EAP', 'WPA2-EAP'], ['WEP', 'WEP'], ['NOPASS', 'nopass'], ['', 'nopass']]);

function parseWifi(text) {
  const pairs = parseEscapedBody(text.slice(5));
  const auth = pick(pairs, 'T').toUpperCase();
  const fields = [
    { key: 'ssid', value: pick(pairs, 'S') },
    { key: 'security', value: WIFI_AUTH.get(auth) ?? cut(auth) },
  ];
  const password = pick(pairs, 'P');
  if (password) fields.push({ key: 'password', value: password, secret: true });
  const hidden = pick(pairs, 'H').toLowerCase();
  if (hidden === 'true') fields.push({ key: 'hidden', value: 'true' });
  const eap = pick(pairs, 'E');
  if (eap) fields.push({ key: 'eap', value: eap });
  const identity = pick(pairs, 'I');
  if (identity) fields.push({ key: 'identity', value: identity });
  return { kind: 'wifi', fields, href: null };
}

/* -------------------------------- otpauth --------------------------------- */

/**
 * `otpauth://totp/Issuer:account?secret=…`. The secret is the whole point of
 * the URI and is marked as such: it is never linked, never persisted, and the
 * interface keeps it hidden until asked.
 */
function parseOtpauth(text) {
  let url;
  try { url = new URL(text); } catch { return { kind: 'text', fields: [{ key: 'text', value: cut(text) }], href: null }; }
  const type = url.host.toLowerCase() === 'hotp' ? 'hotp' : 'totp';
  // `decodeURIComponent` jette sur un échappement tronqué : ici il ne jette pas.
  const label = decodeSoft(url.pathname.replace(/^\//, '')).slice(0, MAX_VALUE);
  const [labelIssuer, account] = label.includes(':') ? label.split(/:(.*)/s) : ['', label];
  const params = url.searchParams;
  const fields = [{ key: 'otpType', value: type }];
  const issuer = params.get('issuer') || labelIssuer;
  if (issuer) fields.push({ key: 'issuer', value: cut(issuer) });
  if (account) fields.push({ key: 'account', value: cut(account) });
  const secret = params.get('secret');
  if (secret) fields.push({ key: 'secret', value: cut(secret), secret: true });
  for (const [name, key] of [['algorithm', 'algorithm'], ['digits', 'digits'], ['period', 'period'], ['counter', 'counter']]) {
    const v = params.get(name);
    if (v) fields.push({ key, value: cut(v) });
  }
  return { kind: 'otpauth', fields, href: null, sensitive: true };
}

/* ---------------------------------- vCard --------------------------------- */

const VCARD_KEYS = new Map([
  ['FN', 'name'], ['N', 'nameParts'], ['ORG', 'org'], ['TITLE', 'title'],
  ['TEL', 'phone'], ['EMAIL', 'email'], ['URL', 'url'], ['ADR', 'address'],
  ['NOTE', 'note'], ['BDAY', 'birthday'], ['NICKNAME', 'nickname'],
]);

const unescapeVcard = (v) => v.replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));

/** Unfolds the continuation lines vCard allows, bounded in count. */
function unfold(text) {
  const lines = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    if (lines.length > 256) break;
    if (/^[ \t]/.test(raw) && lines.length) lines[lines.length - 1] += raw.slice(1);
    else lines.push(raw);
  }
  return lines;
}

function parseVcard(text) {
  const fields = [];
  for (const line of unfold(text)) {
    if (fields.length >= MAX_FIELDS) break;
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const name = line.slice(0, colon).split(';')[0].trim().toUpperCase().replace(/^ITEM\d+\./, '');
    const key = VCARD_KEYS.get(name);
    if (!key) continue;
    let value = unescapeVcard(line.slice(colon + 1)).trim();
    if (key === 'nameParts') value = value.split(';').filter(Boolean).reverse().join(' ').trim();
    if (key === 'address') value = value.split(';').filter(Boolean).join(', ');
    if (!value) continue;
    fields.push({ key: key === 'nameParts' ? 'name' : key, value: cut(value) });
  }
  // FN and N both map to a name; one is plenty.
  const seenName = [];
  const deduped = fields.filter((f) => (f.key === 'name' ? (seenName.push(1), seenName.length === 1) : true));
  if (!deduped.length) return { kind: 'text', fields: [{ key: 'text', value: cut(text) }], href: null };
  return { kind: 'vcard', fields: deduped, href: null };
}

function parseMecard(text) {
  const pairs = parseEscapedBody(text.slice(7));
  const map = new Map([['N', 'name'], ['TEL', 'phone'], ['EMAIL', 'email'], ['URL', 'url'], ['ADR', 'address'], ['NOTE', 'note'], ['BDAY', 'birthday'], ['ORG', 'org']]);
  const fields = [];
  for (const { key, value } of pairs) {
    const mapped = map.get(key);
    if (mapped && value) fields.push({ key: mapped, value: value.split(',').filter(Boolean).join(' ') });
  }
  if (!fields.length) return { kind: 'text', fields: [{ key: 'text', value: cut(text) }], href: null };
  return { kind: 'vcard', fields, href: null };
}

/* ----------------------------------- geo ---------------------------------- */

function parseGeo(text) {
  const body = text.slice(4).split('?')[0];
  const [coords, ...params] = body.split(';');
  const parts = coords.split(',').map((n) => Number.parseFloat(n));
  const [lat, lon, alt] = parts;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return { kind: 'text', fields: [{ key: 'text', value: cut(text) }], href: null };
  }
  const fields = [
    { key: 'latitude', value: String(lat) },
    { key: 'longitude', value: String(lon) },
  ];
  if (Number.isFinite(alt)) fields.push({ key: 'altitude', value: String(alt) });
  const uncertainty = params.find((p) => p.toLowerCase().startsWith('u='));
  if (uncertainty) fields.push({ key: 'uncertainty', value: cut(uncertainty.slice(2)) });
  return { kind: 'geo', fields, href: safeHref(text) };
}

/* --------------------------------- classify -------------------------------- */

/**
 * Reads a payload and says what it is.
 *
 * @param {string} text the decoded content, trusted no further than a stranger.
 * @returns {{kind: string, fields: {key: string, value: string, secret?: boolean}[],
 *            href: string|null, sensitive?: boolean}}
 */
export function classify(text) {
  const value = typeof text === 'string' ? text : '';
  const plain = { kind: 'text', fields: [{ key: 'text', value: cut(value) }], href: null };
  if (!value) return { kind: 'empty', fields: [], href: null };
  if (value.length > MAX_CONTENT) return { kind: 'text', fields: [{ key: 'text', value: cut(value) }], href: null };
  const head = value.slice(0, 16).toUpperCase();

  if (head.startsWith('OTPAUTH://')) return parseOtpauth(value);
  if (head.startsWith('WIFI:')) return parseWifi(value);
  if (head.startsWith('BEGIN:VCARD')) return parseVcard(value);
  if (head.startsWith('MECARD:')) return parseMecard(value);
  if (head.startsWith('GEO:')) return parseGeo(value);

  if (head.startsWith('MAILTO:')) {
    const href = safeHref(value);
    const [address, query = ''] = value.slice(7).split('?');
    const fields = [{ key: 'email', value: cut(decodeSoft(address)) }];
    const subject = new URLSearchParams(query).get('subject');
    if (subject) fields.push({ key: 'subject', value: cut(subject) });
    return { kind: 'email', fields, href };
  }
  if (head.startsWith('TEL:')) {
    return { kind: 'phone', fields: [{ key: 'phone', value: cut(value.slice(4)) }], href: safeHref(value) };
  }
  if (head.startsWith('SMS:') || head.startsWith('SMSTO:')) {
    const body = value.slice(value.toUpperCase().startsWith('SMSTO:') ? 6 : 4);
    const [number, ...rest] = body.split(/[:?]/);
    const fields = [{ key: 'phone', value: cut(number) }];
    if (rest.length) fields.push({ key: 'message', value: cut(rest.join(':')) });
    return { kind: 'sms', fields, href: safeHref(value) };
  }

  const href = safeHref(value);
  if (href && /^https?:$/i.test(new URL(href).protocol)) {
    const url = new URL(href);
    const fields = [{ key: 'url', value: cut(value) }, { key: 'host', value: cut(url.host) }];
    return { kind: 'url', fields, href };
  }
  // A scheme we do not link — `javascript:`, `data:`, anything else — stays text.
  return plain;
}

/** `decodeURIComponent` that returns the input rather than throwing on `%`. */
function decodeSoft(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}
