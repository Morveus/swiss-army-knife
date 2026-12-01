/* En-tête `Authorization: Basic` (RFC 7617), dans les deux sens.

   Tout est pur et testable : ce module ne touche ni au DOM, ni au stockage, ni
   au réseau. Les identifiants n'y font que passer — rien n'est mémorisé entre
   deux appels.

   Le point délicat que l'outil existe pour régler : la RFC 7617 sépare
   l'identifiant du mot de passe par un deux-points, ce qui interdit ce
   caractère dans l'identifiant, et impose de choisir un encodage avant le
   Base64. On encode en UTF-8, systématiquement, et on le dit. */

import { t } from '../i18n.js';
import { enc, dec, bytesToB64, b64ToBytes } from './codec.js';

/* Bornes : une entrée collée est réputée hostile, donc on refuse proprement
   au lieu de laisser un `btoa` mouliner sur un mégaoctet. */
export const MAX_FIELD = 4096;      // identifiant ou mot de passe saisi
export const MAX_INPUT = 65536;     // en-tête ou Base64 collé dans le décodeur

const fail = (code, params) => {
  const e = new Error(t(`basic.err.${code}`, params));
  e.code = code;
  throw e;
};

/** Les codes d'erreur émis, pour que les catalogues i18n restent vérifiables. */
export const ERROR_CODES = [
  'empty', 'fieldTooLong', 'inputTooLong', 'colonInUser',
  'otherScheme', 'noColon', 'badB64',
];

/** Les codes d'avertissement émis, dans l'ordre d'apparition à l'écran. */
export const WARNING_CODES = [
  'emptyUser', 'emptyPassword', 'nonAscii', 'notUtf8',
  'controlChars', 'edgeSpace', 'colonInPassword',
];

/* Caractères de contrôle C0 et C1, plus DEL : invisibles, et pourtant bien
   présents dans ce qu'on colle depuis un terminal ou un tableur. Les classes
   sont écrites en échappements, jamais en littéraux, pour que le source du
   dépôt reste lisible dans un diff. */
const CONTROL = /[\x00-\x1F\x7F-\x9F]/;
const NON_ASCII = /[^\x20-\x7E]/;

/**
 * Ce qui mérite d'être signalé sur un couple identifiant / mot de passe.
 * Aucun de ces constats n'est bloquant : l'en-tête reste produit.
 */
export function inspect(user, password, { utf8 = true } = {}) {
  const u = String(user ?? '');
  const p = String(password ?? '');
  const out = [];
  if (!u) out.push('emptyUser');
  if (!p) out.push('emptyPassword');
  if (NON_ASCII.test(u) || NON_ASCII.test(p)) out.push('nonAscii');
  if (!utf8) out.push('notUtf8');
  if (CONTROL.test(u) || CONTROL.test(p)) out.push('controlChars');
  if (/^\s|\s$/.test(u) || /^\s|\s$/.test(p)) out.push('edgeSpace');
  if (p.includes(':')) out.push('colonInPassword');
  return out;
}

/**
 * `user:password` encodé en UTF-8 puis en Base64 — la valeur du `Basic`.
 * Le deux-points dans l'identifiant est refusé : la RFC 7617 en fait le
 * séparateur, il n'y a donc aucun moyen de le représenter.
 */
export function encodeCredentials(user, password) {
  const u = String(user ?? '');
  const p = String(password ?? '');
  if (u.length > MAX_FIELD || p.length > MAX_FIELD) fail('fieldTooLong', { n: MAX_FIELD });
  if (u.includes(':')) fail('colonInUser');
  return bytesToB64(enc.encode(`${u}:${p}`));
}

/** La ligne complète, prête à coller dans un client HTTP. */
export const headerLine = (credentials) => `Authorization: Basic ${credentials}`;

/* ------------------------------ Formes dérivées ---------------------------- */

/** Un argument de shell POSIX : tout est mis entre apostrophes, y compris les
    apostrophes elles-mêmes, qui se ferment et se rouvrent. Rien de ce qui est
    saisi ne peut donc s'échapper du littéral. */
export function shellQuote(value) {
  return `'${String(value).split("'").join("'\\''")}'`;
}

/** `curl -u user:password url` — curl fait l'encodage lui-même. */
export function curlCommand(user, password, url) {
  return `curl -u ${shellQuote(`${user}:${password}`)} ${shellQuote(url)}`;
}

/** Un littéral JavaScript inerte partout où il est collé (même règle que
    l'outil curl → fetch : U+2028/U+2029 et `</` sont neutralisés). */
export function jsString(value) {
  let out = JSON.stringify(String(value));
  const seps = [[String.fromCharCode(0x2028), '\\u2028'], [String.fromCharCode(0x2029), '\\u2029']];
  for (const [char, escape] of seps) out = out.split(char).join(escape);
  return out.split('</').join('<\\/');
}

/** L'extrait `fetch`, qui pose l'en-tête déjà encodé plutôt que le couple. */
export function fetchSnippet(credentials, url) {
  return [
    `const response = await fetch(${jsString(url)}, {`,
    '  headers: {',
    `    Authorization: ${jsString(`Basic ${credentials}`)},`,
    '  },',
    '});',
  ].join('\n');
}

/**
 * La forme `https://user:password@hôte/chemin`. audit-allow : c'est le gabarit
 * que cette fonction produit, avec des mots pour valeurs — aucun identifiant réel.
 * Elle est produite parce qu'on la rencontre, pas parce qu'elle est
 * recommandable : l'appelant doit afficher l'avertissement qui va avec.
 * Rend `null` si l'URL n'est pas analysable ou n'est pas du http(s) — hors de
 * question de fabriquer un `javascript:` porteur d'identifiants.
 */
export function urlForm(user, password, url) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { return null; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const e = (s) => encodeURIComponent(String(s));
  const auth = password ? `${e(user)}:${e(password)}` : e(user);
  return `${parsed.protocol}//${auth}@${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/* -------------------------------- Lecture --------------------------------- */

/** Sépare `user:password` sur le **premier** deux-points : le mot de passe,
    lui, a parfaitement le droit d'en contenir. */
function splitPair(decoded) {
  const at = decoded.indexOf(':');
  if (at < 0) fail('noColon');
  return { user: decoded.slice(0, at), password: decoded.slice(at + 1) };
}

/** Repli ISO-8859-1, l'encodage historique de la RFC 2617 : un octet, un
    caractère. Sert uniquement à montrer ce qu'on a reçu quand ce n'est pas de
    l'UTF-8, et l'avertissement `notUtf8` accompagne toujours ce repli. */
const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');

/**
 * Lit ce qui est collé : une ligne d'en-tête complète, un `Basic xxx`, ou la
 * valeur Base64 seule. Rend le couple, la valeur Base64 normalisée, et la
 * liste des constats.
 */
export function decodeHeader(input) {
  const raw = String(input ?? '');
  if (raw.length > MAX_INPUT) fail('inputTooLong', { n: MAX_INPUT });
  let value = raw.trim();
  if (!value) fail('empty');

  // « Authorization: » en tête, avec ou sans le nom du champ.
  value = value.replace(/^authorization[ \t]*:[ \t]*/i, '').trim();

  // « Basic » tout seul : le schéma sans sa valeur, donc rien à lire.
  if (/^basic$/i.test(value)) fail('empty');

  // Un schéma d'authentification nommé : seul `Basic` nous concerne.
  const scheme = /^([A-Za-z][A-Za-z0-9!#$%&'*+.^_`|~-]*)[ \t]+(\S[\s\S]*)$/.exec(value);
  if (scheme) {
    if (scheme[1].toLowerCase() !== 'basic') fail('otherScheme', { scheme: scheme[1] });
    value = scheme[2].trim();
  }

  // Les retours à la ligne d'un collage multiligne ne font pas partie du jeton.
  const credentials = value.replace(/\s+/g, '');
  if (!credentials) fail('empty');

  let bytes;
  try { bytes = b64ToBytes(credentials); }
  catch { fail('badB64'); }

  let decoded;
  let utf8 = true;
  try { decoded = dec.decode(bytes); }
  catch { decoded = latin1(bytes); utf8 = false; }

  const { user, password } = splitPair(decoded);
  return { user, password, credentials, utf8, warnings: inspect(user, password, { utf8 }) };
}

/**
 * Le chemin aller complet, tel que l'interface le consomme.
 * `url` sert aux formes dérivées ; il n'entre pas dans l'en-tête.
 */
export function build(user, password, url) {
  const credentials = encodeCredentials(user, password);
  const u = String(user ?? '');
  const p = String(password ?? '');
  return {
    credentials,
    header: headerLine(credentials),
    curl: curlCommand(u, p, url),
    fetch: fetchSnippet(credentials, url),
    url: urlForm(u, p, url),
    warnings: inspect(u, p),
  };
}
