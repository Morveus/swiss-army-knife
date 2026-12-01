/* TOTP (RFC 6238) et HOTP (RFC 4226), au-dessus de WebCrypto.

   Rien n'est réimplémenté ici : le HMAC est celui de `crypto.subtle`, comme
   dans l'outil HMAC. Ce fichier n'apporte que ce que la plateforme n'a pas —
   le Base32 de la RFC 4648, la lecture d'une URI `otpauth://`, la troncature
   dynamique de la RFC 4226 — et il le fait en fonctions pures, testables hors
   du DOM, avec les vecteurs officiels des deux RFC en face.

   Le secret ne transite jamais autrement que sous forme d'octets passés en
   argument : ce module ne lit ni n'écrit aucun stockage. */

import { t } from '../i18n.js';

const fail = (code) => { const e = new Error(t(`totp.err.${code}`)); e.code = code; throw e; };

/* Toute entrée est réputée hostile : ces bornes évitent qu'un collage
   démesuré fasse tourner une boucle pour rien. */
export const MAX_INPUT = 8192;
export const ALGOS = ['SHA-1', 'SHA-256', 'SHA-512'];
export const DIGITS = [6, 8];
export const MIN_PERIOD = 1;
export const MAX_PERIOD = 3600;

/* --------------------------------- Base32 -------------------------------- */

/* RFC 4648, alphabet complet et non celui de Crockford utilisé par l'outil
   Shamir : un secret TOTP se lit tel qu'il est écrit par le serveur, aucune
   lettre n'y est repliée sur une autre. */
export const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const B32_VALUES = (() => {
  const map = new Map();
  for (let i = 0; i < B32_ALPHABET.length; i++) map.set(B32_ALPHABET[i], i);
  return map;
})();

/* Longueurs admises pour le dernier groupe de 8 caractères : les autres
   laisseraient des octets partiels. */
const TAIL_OK = new Set([0, 2, 4, 5, 7]);

/**
 * Décode un secret Base32 en octets, strictement.
 * Espaces et tirets de mise en forme sont ignorés ; tout le reste doit être
 * de l'alphabet. Un reste de bits non nul est un refus, pas un octet tronqué.
 */
export function decodeBase32(text) {
  if (typeof text !== 'string') fail('notText');
  if (text.length > MAX_INPUT) fail('tooLong');

  const clean = text.replace(/[\s-]/g, '').toUpperCase();
  if (!clean) fail('empty');

  const padded = /=+$/.exec(clean);
  const body = padded ? clean.slice(0, padded.index) : clean;
  if (padded) {
    // Le bourrage ne se place qu'en fin, et complète un groupe de 8.
    if (clean.length % 8 !== 0) fail('badPadding');
    if (padded[0].length > 6) fail('badPadding');
  }
  if (!TAIL_OK.has(body.length % 8)) fail('truncated');

  const out = new Uint8Array(Math.floor((body.length * 5) / 8));
  let acc = 0, bits = 0, n = 0;
  for (const ch of body) {
    const v = B32_VALUES.get(ch);
    if (v === undefined) fail('alphabet');
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
      acc &= (1 << bits) - 1;              // les opérateurs binaires de JS ne voient que 32 bits
    }
  }
  // Les bits qui restent sont du bourrage : ils doivent être nuls, sinon
  // l'entrée porte un octet incomplet et n'est pas le secret annoncé.
  if (acc !== 0) fail('truncated');
  return out;
}

/** Encode des octets en Base32 RFC 4648, sans bourrage (forme des URI otpauth). */
export function encodeBase32(bytes) {
  let out = '', acc = 0, bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32_ALPHABET[(acc >> bits) & 31];
      acc &= (1 << bits) - 1;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

/* ---------------------------- Réglages normalisés ------------------------- */

const ALGO_ALIASES = new Map([
  ['SHA1', 'SHA-1'], ['SHA-1', 'SHA-1'],
  ['SHA256', 'SHA-256'], ['SHA-256', 'SHA-256'],
  ['SHA512', 'SHA-512'], ['SHA-512', 'SHA-512'],
]);

/** Nom WebCrypto d'un algorithme, ou `null` si ce n'est pas l'un des trois. */
export function normalizeAlgo(name) {
  if (typeof name !== 'string') return null;
  return ALGO_ALIASES.get(name.trim().toUpperCase()) ?? null;
}

/** Nom court tel qu'il s'écrit dans une URI `otpauth://`. */
export const shortAlgo = (algo) => String(algo).replace('-', '');

const intIn = (value, min, max) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/* ------------------------------ HOTP / TOTP ------------------------------- */

/** Compteur RFC 4226 sur 8 octets, gros-boutiste. */
export function counterBytes(counter) {
  const c = BigInt(counter);
  if (c < 0n || c > 0xffffffffffffffffn) fail('counterRange');
  const out = new Uint8Array(8);
  let v = c;
  for (let i = 7; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
}

/**
 * Code HOTP (RFC 4226) du compteur donné.
 * `key` est le secret en octets ; il n'est ni copié ni conservé.
 */
export async function hotp(key, counter, { algo = 'SHA-1', digits = 6 } = {}) {
  const hash = normalizeAlgo(algo) ?? fail('algo');
  const len = intIn(digits, 6, 10) ?? fail('digits');
  if (!(key instanceof Uint8Array)) fail('notBytes');
  if (key.length === 0) fail('empty');

  const ck = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', ck, counterBytes(counter)));

  // Troncature dynamique : les 4 bits de poids faible du dernier octet
  // désignent le décalage de lecture des 31 bits du code.
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** len).padStart(len, '0');
}

/** Numéro de fenêtre RFC 6238 pour une date (en secondes) et une période. */
export function counterFor(seconds, period) {
  const p = intIn(period, MIN_PERIOD, MAX_PERIOD) ?? fail('period');
  if (!Number.isFinite(seconds)) fail('clock');
  return Math.floor(seconds / p);
}

/** Code TOTP de la fenêtre courante, et de celles d'avant / d'après via `skew`. */
export function totp(key, seconds, { period = 30, algo = 'SHA-1', digits = 6, skew = 0 } = {}) {
  const counter = counterFor(seconds, period) + (Number.isInteger(skew) ? skew : 0);
  return hotp(key, counter < 0 ? 0 : counter, { algo, digits });
}

/**
 * État de la fenêtre courante : temps restant et avancement, de quoi dessiner
 * un compte à rebours sans refaire la division dans l'interface.
 */
export function windowState(seconds, period) {
  const p = intIn(period, MIN_PERIOD, MAX_PERIOD) ?? fail('period');
  if (!Number.isFinite(seconds)) fail('clock');
  const elapsed = seconds - Math.floor(seconds / p) * p;
  const remaining = p - elapsed;
  return { counter: Math.floor(seconds / p), elapsed, remaining, progress: elapsed / p };
}

/* ------------------------------ otpauth:// -------------------------------- */

/**
 * Lit une URI `otpauth://totp/…`. Rend des paramètres déjà normalisés, ou
 * lève une erreur nommée : rien de ce qui vient de l'URI n'est repris tel quel.
 *
 * L'objet rendu n'a que des clés fixes, écrites une à une : une URI portant
 * `__proto__` ne construit donc rien.
 */
export function parseOtpauthUri(uri) {
  if (typeof uri !== 'string') fail('notText');
  const text = uri.trim();
  if (text.length > MAX_INPUT) fail('tooLong');
  if (!/^otpauth:\/\//i.test(text)) fail('notOtpauth');

  let url;
  try { url = new URL(text); } catch { fail('badUri'); }

  const type = url.hostname.toLowerCase();
  if (type !== 'totp' && type !== 'hotp') fail('otpType');

  const q = url.searchParams;
  const secret = q.get('secret');
  if (!secret) fail('noSecret');
  decodeBase32(secret);                      // refuse tout de suite un secret illisible

  // Le libellé s'écrit « émetteur:compte » ; le paramètre `issuer` prime.
  const label = decodeURIComponent(url.pathname.replace(/^\/+/, '')).slice(0, 256);
  const sep = label.indexOf(':');
  const labelIssuer = sep > 0 ? label.slice(0, sep).trim() : '';
  const account = (sep > 0 ? label.slice(sep + 1) : label).trim();

  const rawAlgo = q.get('algorithm');
  const algo = rawAlgo === null ? 'SHA-1' : (normalizeAlgo(rawAlgo) ?? fail('algo'));
  const rawDigits = q.get('digits');
  const digits = rawDigits === null ? 6 : (DIGITS.includes(intIn(rawDigits, 6, 10)) ? Number(rawDigits) : fail('digits'));
  const rawPeriod = q.get('period');
  const period = rawPeriod === null ? 30 : (intIn(rawPeriod, MIN_PERIOD, MAX_PERIOD) ?? fail('period'));
  const rawCounter = q.get('counter');
  const counter = rawCounter === null ? 0 : (intIn(rawCounter, 0, Number.MAX_SAFE_INTEGER) ?? fail('counterRange'));

  return {
    type,
    secret: secret.replace(/[\s-]/g, '').toUpperCase(),
    issuer: ((q.get('issuer') ?? labelIssuer) || '').trim().slice(0, 128),
    account: account.slice(0, 128),
    algo,
    digits,
    period,
    counter,
  };
}

/** Construit l'URI correspondant à des réglages (aperçu, jamais envoyé). */
export function buildOtpauthUri({ secret, issuer = '', account = '', algo = 'SHA-1', digits = 6, period = 30 }) {
  const clean = String(secret).replace(/[\s-]/g, '').toUpperCase();
  decodeBase32(clean);
  const label = issuer ? `${issuer}:${account || ''}` : (account || '');
  const q = new URLSearchParams();
  q.set('secret', clean);
  if (issuer) q.set('issuer', issuer);
  q.set('algorithm', shortAlgo(normalizeAlgo(algo) ?? fail('algo')));
  q.set('digits', String(intIn(digits, 6, 10) ?? fail('digits')));
  q.set('period', String(intIn(period, MIN_PERIOD, MAX_PERIOD) ?? fail('period')));
  return `otpauth://totp/${encodeURIComponent(label)}?${q.toString()}`;
}

/**
 * Un secret aléatoire, pour essayer l'outil sans en coller un vrai.
 * Tirage cryptographique uniquement — `Math.random` n'a rien à faire ici.
 */
export function randomSecret(bytes = 20) {
  const n = intIn(bytes, 10, 64) ?? fail('length');
  const buf = new Uint8Array(n);
  crypto.getRandomValues(buf);
  return encodeBase32(buf);
}
