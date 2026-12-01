/**
 * Une adresse IPv4 et ses écritures.
 *
 * Une adresse IPv4 n'est rien d'autre qu'un entier de 32 bits. La forme
 * pointée est celle qu'on lit dans une configuration ; l'entier décimal est
 * celui qu'on lit dans une base de données, un journal ou une règle de
 * pare-feu ; l'hexadécimal est celui d'un vidage mémoire. Ce module fait le
 * passage entre ces écritures, et rien d'autre.
 *
 * Tout est pur et hors du DOM (`test/ipv4.test.js`) : ni réseau, ni stockage,
 * ni horloge. L'entrée est réputée hostile — bornée en longueur avant toute
 * lecture, décrite par des expressions régulières linéaires (aucun retour
 * arrière possible), et refusée avec un message plutôt qu'en figeant l'onglet.
 *
 * Le refus des zéros non significatifs n'est pas une coquetterie : `inet_aton`
 * lit « 010 » en octal, donc `010.0.0.1` vaut 8.0.0.1 pour `ping` et 10.0.0.1
 * pour qui lit vite. Une écriture qui se lit de deux façons est refusée plutôt
 * qu'arbitrée.
 */

import { t } from '../i18n.js';

/** Borne de lecture : au-delà, ce n'est pas une adresse, on refuse sans lire. */
export const MAX_INPUT = 64;

/** La plus grande valeur tenable sur 32 bits. */
export const MAX_VALUE = 0xffffffff;

/** Les écritures qui se saisissent, dans l'ordre où l'outil les présente. */
export const FORMATS = ['dotted', 'decimal', 'hex', 'octal', 'binary'];

const fail = (key, params) => { throw new Error(t(key, params)); };

/** Coupe le vide autour et refuse ce qui est trop long pour être une adresse. */
function clean(text) {
  const src = String(text ?? '').trim();
  if (src.length > MAX_INPUT) fail('ipv4.err.tooLong', { max: MAX_INPUT });
  if (src === '') fail('ipv4.err.empty');
  return src;
}

/* Un zéro non significatif rend l'écriture ambiguë là où la base est celle
   qu'on croit : « 010 » est huit pour un résolveur, dix pour un lecteur. En
   hexadécimal, en octal et en binaire, au contraire, le remplissage à largeur
   fixe est l'usage : il y est accepté. */
const padded = (part) => part.length > 1 && part.startsWith('0');

/* ---------------------------------------------------------------- lecture */

/** Forme pointée décimale : quatre octets, sans zéro de remplissage. */
export function parseDotted(text) {
  const src = clean(text);
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(src);
  if (!m) fail('ipv4.err.dotted');
  const parts = m.slice(1, 5);
  if (parts.some(padded)) fail('ipv4.err.leadingZero');
  const values = parts.map(Number);
  if (values.some((o) => o > 255)) fail('ipv4.err.octetRange');
  return ((values[0] * 2 ** 24) + (values[1] << 16) + (values[2] << 8) + values[3]) >>> 0;
}

/** Entier 32 bits en base dix. */
export function parseDecimal(text) {
  const src = clean(text);
  if (!/^\d{1,10}$/.test(src)) fail('ipv4.err.decimal');
  if (padded(src)) fail('ipv4.err.leadingZero');
  const n = Number(src);
  if (n > MAX_VALUE) fail('ipv4.err.range', { max: MAX_VALUE });
  return n >>> 0;
}

/** Hexadécimal, avec ou sans `0x`, remplissage à huit chiffres accepté. */
export function parseHex(text) {
  const src = clean(text).replace(/^0[xX]/, '');
  if (!/^[0-9a-fA-F]{1,8}$/.test(src)) fail('ipv4.err.hex');
  return parseInt(src, 16) >>> 0;
}

/** Octal, avec ou sans `0o`. Onze chiffres suffisent à couvrir 32 bits. */
export function parseOctal(text) {
  const src = clean(text).replace(/^0[oO]/, '');
  if (!/^[0-7]{1,11}$/.test(src)) fail('ipv4.err.octal');
  const n = parseInt(src, 8);
  if (n > MAX_VALUE) fail('ipv4.err.range', { max: MAX_VALUE });
  return n >>> 0;
}

/** Binaire : quatre octets séparés, ou trente-deux bits d'affilée. */
export function parseBinary(text) {
  const src = clean(text);
  if (/^[01]{32}$/.test(src)) return parseInt(src, 2) >>> 0;
  const parts = src.split(/[.\s]+/);
  if (parts.length !== 4) fail('ipv4.err.binary');
  if (parts.some((p) => !/^[01]{1,8}$/.test(p))) fail('ipv4.err.binary');
  const values = parts.map((p) => parseInt(p, 2));
  return ((values[0] * 2 ** 24) + (values[1] << 16) + (values[2] << 8) + values[3]) >>> 0;
}

/* Une table nue, jamais un objet littéral indexé par l'entrée : `__proto__`
   ou `constructor` en guise de format retomberait sinon sur l'héritage. */
const PARSERS = new Map([
  ['dotted', parseDotted], ['decimal', parseDecimal], ['hex', parseHex],
  ['octal', parseOctal], ['binary', parseBinary],
]);

/** Lit une adresse écrite dans le format nommé. Jette un message traduit. */
export function parseIpv4(text, format = 'dotted') {
  const read = PARSERS.get(String(format));
  if (!read) fail('ipv4.err.format', { format: String(format) });
  return read(text);
}

/* ---------------------------------------------------------------- écriture */

const octets = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

const WRITERS = new Map([
  ['dotted', (n) => octets(n).join('.')],
  ['decimal', (n) => String(n >>> 0)],
  ['hex', (n) => `0x${(n >>> 0).toString(16).toUpperCase().padStart(8, '0')}`],
  ['octal', (n) => `0o${(n >>> 0).toString(8)}`],
  ['binary', (n) => octets(n).map((o) => o.toString(2).padStart(8, '0')).join('.')],
]);

/** Vérifie qu'une valeur est bien un entier de 32 bits, et la rend non signée. */
function checked(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > MAX_VALUE) fail('ipv4.err.range', { max: MAX_VALUE });
  return n >>> 0;
}

/** Écrit une adresse dans le format nommé. */
export function formatIpv4(value, format = 'dotted') {
  const n = checked(value);
  const write = WRITERS.get(String(format));
  if (!write) fail('ipv4.err.format', { format: String(format) });
  return write(n);
}

/** Toutes les écritures saisissables, d'un coup. */
export const allForms = (value) => Object.fromEntries(FORMATS.map((f) => [f, formatIpv4(value, f)]));

/** Forme IPv6 mappée, telle que l'écrit la RFC 4291 : `::ffff:a.b.c.d`. */
export const mapped = (value) => `::ffff:${formatIpv4(value, 'dotted')}`;

/** La même, en hextets — c'est ainsi que la journalise un noyau Linux. */
export function mappedHextets(value) {
  const [a, b, c, d] = octets(checked(value));
  const hx = (hi, lo) => (((hi << 8) | lo) >>> 0).toString(16).padStart(4, '0');
  return `::ffff:${hx(a, b)}:${hx(c, d)}`;
}

/** Nom inverse, celui que résout un PTR. */
export const arpa = (value) => `${octets(checked(value)).reverse().join('.')}.in-addr.arpa`;

/* ------------------------------------------------------------------ nature */

/* Les blocs réservés par l'IANA. `kind` est un identifiant stable : son
   libellé vit dans les catalogues i18n, jamais ici. Le classement se fait au
   préfixe le plus long, ce qui évite de dépendre de l'ordre de la liste :
   255.255.255.255/32 l'emporte donc sur 240.0.0.0/4 qui le contient. */
const BLOCKS = [
  ['current', '0.0.0.0', 8],                  // RFC 1122 — « ce réseau-ci »
  ['private', '10.0.0.0', 8],                 // RFC 1918
  ['shared', '100.64.0.0', 10],               // RFC 6598 — NAT de grande échelle
  ['loopback', '127.0.0.0', 8],               // RFC 1122
  ['link-local', '169.254.0.0', 16],          // RFC 3927
  ['private', '172.16.0.0', 12],              // RFC 1918
  ['ietf', '192.0.0.0', 24],                  // RFC 6890 — assignations de protocole
  ['doc', '192.0.2.0', 24],                   // RFC 5737 — TEST-NET-1
  ['6to4', '192.88.99.0', 24],                // RFC 7526 — anycast 6to4, abandonné
  ['private', '192.168.0.0', 16],             // RFC 1918
  ['benchmark', '198.18.0.0', 15],            // RFC 2544
  ['doc', '198.51.100.0', 24],                // RFC 5737 — TEST-NET-2
  ['doc', '203.0.113.0', 24],                 // RFC 5737 — TEST-NET-3
  ['multicast', '224.0.0.0', 4],              // RFC 5771
  ['reserved', '240.0.0.0', 4],               // RFC 1112
  ['broadcast', '255.255.255.255', 32],       // RFC 919 — diffusion limitée
];

/** Les identifiants de nature possibles, `public` compris. */
export const KINDS = [...new Set(BLOCKS.map(([kind]) => kind)), 'public'];

const start = (dotted) => dotted.split('.').reduce((acc, o) => ((acc * 256) + Number(o)), 0) >>> 0;
const covers = (value, first, prefix) => (prefix === 0
  ? true
  : (value >>> (32 - prefix)) === (first >>> (32 - prefix)));

/**
 * Nature d'une adresse : le bloc réservé le plus précis qui la contient, ou
 * `public` si aucun ne la contient. `block` est ce bloc en notation CIDR, à
 * afficher tel quel ; `global` dit si l'adresse est routable sur l'Internet.
 */
export function classify(value) {
  const n = checked(value);
  let best = null;
  for (const [kind, first, prefix] of BLOCKS) {
    if (!covers(n, start(first), prefix)) continue;
    if (best === null || prefix > best[2]) best = [kind, first, prefix];
  }
  if (best === null) return { kind: 'public', block: null, global: true };
  return { kind: best[0], block: `${best[1]}/${best[2]}`, global: false };
}

/**
 * Le tout : lit une écriture, rend toutes les autres et la nature de
 * l'adresse. C'est la seule fonction dont l'interface a besoin.
 */
export function convert(text, format = 'dotted') {
  const value = parseIpv4(text, format);
  return {
    value,
    forms: allForms(value),
    mapped: mapped(value),
    mappedHextets: mappedHextets(value),
    arpa: arpa(value),
    ...classify(value),
  };
}
