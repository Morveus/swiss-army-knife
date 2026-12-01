/* Base32, Base58 et Base85 : les alphabets que le Base64 de codec.js ne couvre
   pas. Tout est pur et synchrone, sauf Base58Check dont la somme de contrôle
   est un double SHA-256 confié à WebCrypto (jamais réimplémenté ici).

   Le décodage est strict, sans exception : un caractère hors alphabet, un
   remplissage faux ou une longueur impossible est un refus, jamais un octet
   deviné. Un décodeur laxiste rendrait deux chaînes différentes identiques une
   fois décodées, ce qui est exactement ce dont vit une attaque par confusion.

   Les erreurs portent un `code` stable ; le message, lui, suit la langue. */

import { t } from '../i18n.js';

const fail = (code, params = null) => {
  const e = new Error(params ? t(`basen.${code}`, params) : t(`basen.${code}`));
  e.code = code;
  if (params && params.pos !== undefined) e.pos = params.pos;
  throw e;
};

/* Bornes : l'entrée est réputée hostile, donc tout est plafonné. Base58 passe
   par une division longue, quadratique en la taille : sa borne est bien plus
   basse que celle des encodages par blocs, sans quoi un collage de quelques
   mégaoctets figerait l'onglet. */
export const LIMITS = {
  bytes: 8 * 1024 * 1024,     // octets acceptés à l'encodage (base32 / base85)
  text: 16 * 1024 * 1024,     // caractères acceptés au décodage
  b58Bytes: 64 * 1024,        // octets pour base58, division longue oblige
  b58Text: 96 * 1024,
};

const asBytes = (bytes) => {
  if (!(bytes instanceof Uint8Array)) fail('notBytes');
  return bytes;
};

const guardBytes = (bytes, max) => {
  asBytes(bytes);
  if (bytes.length > max) fail('tooManyBytes', { max });
  return bytes;
};

const guardText = (text, max) => {
  if (typeof text !== 'string') fail('notText');
  if (text.length > max) fail('tooLong', { max });
  return text;
};

/* --------------------------------- Base32 -------------------------------- */

export const B32_ALPHABETS = {
  rfc4648: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
  hex: '0123456789ABCDEFGHIJKLMNOPQRSTUV',
};

/* Les seules longueurs de bloc final possibles (RFC 4648, §6) : 8 caractères
   pleins, ou 2, 4, 5, 7 suivis du remplissage. 1, 3 et 6 sont impossibles. */
const B32_TAIL = { 2: 1, 4: 2, 5: 3, 7: 4 };

const b32Variant = (variant) => {
  const alpha = B32_ALPHABETS[variant];
  if (!alpha) fail('badVariant');
  return alpha;
};

export function base32Encode(bytes, { variant = 'rfc4648', pad = true } = {}) {
  const alpha = b32Variant(variant);
  guardBytes(bytes, LIMITS.bytes);
  let out = '';
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc << 8) | bytes[i]) >>> 0;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alpha[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) out += alpha[(acc << (5 - bits)) & 31];
  if (pad) out += '='.repeat((8 - (out.length % 8)) % 8);
  return out;
}

export function base32Decode(text, { variant = 'rfc4648' } = {}) {
  const alpha = b32Variant(variant);
  guardText(text, LIMITS.text);
  const clean = text.replace(/[\r\n\t ]/g, '');
  // Le remplissage ne vit qu'en fin de chaîne, et n'y dépasse jamais 6 signes.
  const body = clean.replace(/=+$/, '');
  const padLen = clean.length - body.length;
  if (body.includes('=')) fail('padInside');
  if (padLen > 6) fail('padTooLong');
  if (padLen && clean.length % 8 !== 0) fail('padLength');

  const values = new Uint8Array(body.length);
  for (let i = 0; i < body.length; i++) {
    const v = alpha.indexOf(body[i].toUpperCase());
    if (v < 0) fail('badChar', { char: body[i], pos: i + 1 });
    values[i] = v;
  }

  const tail = body.length % 8;
  if (tail !== 0 && B32_TAIL[tail] === undefined) fail('b32Length');
  if (padLen && (8 - tail) % 8 !== padLen) fail('padCount');

  const out = new Uint8Array(Math.floor((body.length * 5) / 8));
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (let i = 0; i < values.length; i++) {
    acc = ((acc << 5) | values[i]) >>> 0;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >>> bits) & 0xff;
    }
  }
  // Les bits qui restent sont du bourrage : ils doivent être nuls, sinon deux
  // chaînes différentes décoderaient vers les mêmes octets.
  if (bits > 0 && (acc & ((1 << bits) - 1)) !== 0) fail('b32Residue');
  return out;
}

/* --------------------------------- Base58 -------------------------------- */

export const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Encode(bytes) {
  guardBytes(bytes, LIMITS.b58Bytes);
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  // Division longue en base 58 sur un tampon d'octets : pas de BigInt, pas de
  // récursion, une boucle bornée par la taille de l'entrée.
  const size = Math.ceil((bytes.length - zeros) * 1.365658) + 1;   // log(256)/log(58)
  const buf = new Uint8Array(size);
  let length = 0;
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 256 * buf[k];
      buf[k] = carry % 58;
      carry = (carry / 58) | 0;
    }
    length = j;
  }
  let start = size - length;
  while (start < size && buf[start] === 0) start++;
  let out = '1'.repeat(zeros);
  for (let i = start; i < size; i++) out += B58_ALPHABET[buf[i]];
  return out;
}

export function base58Decode(text) {
  guardText(text, LIMITS.b58Text);
  const clean = text.replace(/[\r\n\t ]/g, '');
  if (clean === '') return new Uint8Array(0);
  let zeros = 0;
  while (zeros < clean.length && clean[zeros] === '1') zeros++;
  const size = Math.ceil((clean.length - zeros) * 0.7331) + 1;     // log(58)/log(256)
  const buf = new Uint8Array(size);
  let length = 0;
  for (let i = zeros; i < clean.length; i++) {
    const v = B58_ALPHABET.indexOf(clean[i]);
    if (v < 0) fail('badChar', { char: clean[i], pos: i + 1 });
    let carry = v;
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 58 * buf[k];
      buf[k] = carry & 0xff;
      carry >>= 8;
    }
    length = j;
  }
  let start = size - length;
  while (start < size && buf[start] === 0) start++;
  const out = new Uint8Array(zeros + (size - start));
  out.set(buf.subarray(start), zeros);
  return out;
}

/** Double SHA-256, par WebCrypto : aucune primitive maison ici. */
export async function sha256d(bytes) {
  const once = await crypto.subtle.digest('SHA-256', asBytes(bytes));
  const twice = await crypto.subtle.digest('SHA-256', once);
  return new Uint8Array(twice);
}

export async function base58CheckEncode(bytes) {
  guardBytes(bytes, LIMITS.b58Bytes);
  const sum = await sha256d(bytes);
  const full = new Uint8Array(bytes.length + 4);
  full.set(bytes, 0);
  full.set(sum.subarray(0, 4), bytes.length);
  return base58Encode(full);
}

/** Rend la charge utile, ou refuse en nommant la somme attendue et la lue. */
export async function base58CheckDecode(text) {
  const full = base58Decode(text);
  if (full.length < 5) fail('checkTooShort');
  const payload = full.slice(0, full.length - 4);
  const found = full.subarray(full.length - 4);
  const sum = (await sha256d(payload)).subarray(0, 4);
  const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  for (let i = 0; i < 4; i++) {
    if (sum[i] !== found[i]) fail('checkMismatch', { expected: hex(sum), found: hex(found) });
  }
  return payload;
}

/* --------------------------------- Base85 -------------------------------- */

const A85_OFFSET = 33;                        // '!'
const P85 = [52200625, 614125, 7225, 85, 1];  // 85^4 … 85^0

export const Z85_ALPHABET =
  '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#';

const z85Values = (() => {
  const m = new Int16Array(128).fill(-1);
  for (let i = 0; i < Z85_ALPHABET.length; i++) m[Z85_ALPHABET.charCodeAt(i)] = i;
  return m;
})();

/** Écrit un groupe de 4 octets en 5 chiffres base 85, poids fort d'abord. */
const digits85 = (value, alpha) => {
  let out = '';
  for (let i = 0; i < 5; i++) {
    const d = Math.floor(value / P85[i]) % 85;
    out += alpha ? alpha[d] : String.fromCharCode(A85_OFFSET + d);
  }
  return out;
};

export function ascii85Encode(bytes, { delimiters = false, zeroShortcut = true } = {}) {
  guardBytes(bytes, LIMITS.bytes);
  let out = delimiters ? '<~' : '';
  const full = bytes.length - (bytes.length % 4);
  for (let i = 0; i < full; i += 4) {
    const v = (bytes[i] * 16777216) + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3];
    out += (zeroShortcut && v === 0) ? 'z' : digits85(v, null);
  }
  const rest = bytes.length - full;
  if (rest) {
    let v = 0;
    for (let i = 0; i < 4; i++) v = (v * 256) + (i < rest ? bytes[full + i] : 0);
    out += digits85(v, null).slice(0, rest + 1);       // n octets → n+1 chiffres
  }
  return out + (delimiters ? '~>' : '');
}

export function ascii85Decode(text) {
  guardText(text, LIMITS.text);
  let s = text.replace(/[\r\n\t\f\v ]/g, '');
  if (s.startsWith('<~')) s = s.slice(2);
  const end = s.indexOf('~>');
  if (end >= 0) {
    if (s.slice(end + 2).length) fail('a85AfterEnd');
    s = s.slice(0, end);
  }

  const out = [];
  const group = new Int32Array(5);
  let n = 0;
  const flush = (count) => {
    let v = 0;
    for (let i = 0; i < 5; i++) v += (i < count ? group[i] : 84) * P85[i];
    if (v > 0xffffffff) fail('a85Overflow');
    const b = [Math.floor(v / 16777216) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
    for (let i = 0; i < count - 1; i++) out.push(b[i]);
  };

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === 'z') {
      if (n !== 0) fail('a85ZeroInside', { pos: i + 1 });
      out.push(0, 0, 0, 0);
      continue;
    }
    const code = s.charCodeAt(i);
    if (code < 33 || code > 117) fail('badChar', { char: c, pos: i + 1 });
    group[n++] = code - A85_OFFSET;
    if (n === 5) { flush(5); n = 0; }
  }
  if (n === 1) fail('a85Tail');
  if (n > 1) flush(n);
  return new Uint8Array(out);
}

export function z85Encode(bytes) {
  guardBytes(bytes, LIMITS.bytes);
  if (bytes.length % 4 !== 0) fail('z85Length');
  let out = '';
  for (let i = 0; i < bytes.length; i += 4) {
    const v = (bytes[i] * 16777216) + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3];
    out += digits85(v, Z85_ALPHABET);
  }
  return out;
}

export function z85Decode(text) {
  guardText(text, LIMITS.text);
  const clean = text.replace(/[\r\n\t ]/g, '');
  if (clean.length % 5 !== 0) fail('z85TextLength');
  const out = new Uint8Array((clean.length / 5) * 4);
  let n = 0;
  for (let i = 0; i < clean.length; i += 5) {
    let v = 0;
    for (let k = 0; k < 5; k++) {
      const code = clean.charCodeAt(i + k);
      const d = code < 128 ? z85Values[code] : -1;
      if (d < 0) fail('badChar', { char: clean[i + k], pos: i + k + 1 });
      v = (v * 85) + d;
    }
    if (v > 0xffffffff) fail('z85Overflow');
    out[n++] = Math.floor(v / 16777216) & 0xff;
    out[n++] = (v >>> 16) & 0xff;
    out[n++] = (v >>> 8) & 0xff;
    out[n++] = v & 0xff;
  }
  return out;
}

/* ------------------------- Le catalogue des formats ----------------------- */

/* Une seule table décrit les six variantes : l'outil s'en sert pour peupler
   son sélecteur, et les tests pour balayer tous les formats sans les nommer
   un par un. `check` marque celle dont la somme de contrôle rend le codage
   asynchrone. */
export const FORMATS = [
  { id: 'base32', check: false, encode: (b, o) => base32Encode(b, { variant: 'rfc4648', pad: o.pad !== false }), decode: (s) => base32Decode(s, { variant: 'rfc4648' }) },
  { id: 'base32hex', check: false, encode: (b, o) => base32Encode(b, { variant: 'hex', pad: o.pad !== false }), decode: (s) => base32Decode(s, { variant: 'hex' }) },
  { id: 'base58', check: false, encode: (b) => base58Encode(b), decode: (s) => base58Decode(s) },
  { id: 'base58check', check: true, encode: (b) => base58CheckEncode(b), decode: (s) => base58CheckDecode(s) },
  { id: 'ascii85', check: false, encode: (b, o) => ascii85Encode(b, { delimiters: !!o.delimiters }), decode: (s) => ascii85Decode(s) },
  { id: 'z85', check: false, encode: (b) => z85Encode(b), decode: (s) => z85Decode(s) },
];

export const formatById = (id) => FORMATS.find((f) => f.id === id) || null;

/** Encode / décode dans le format nommé. Toujours une promesse : Base58Check
    passe par WebCrypto, et l'appelant n'a pas à savoir lequel des six. */
export async function encodeAs(id, bytes, options = {}) {
  const f = formatById(id);
  if (!f) fail('badFormat');
  return f.encode(bytes, options);
}

export async function decodeAs(id, text, options = {}) {
  const f = formatById(id);
  if (!f) fail('badFormat');
  return f.decode(text, options);
}
