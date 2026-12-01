/**
 * Adresses et préfixes IPv6 : lecture stricte, écriture canonique, découpage.
 *
 * Le pendant IPv6 de `lib/iprange.js`. Une adresse IPv6 tient sur 128 bits,
 * bien au-delà de ce qu'un `Number` représente exactement : tout le calcul se
 * fait donc en `BigInt`, et **jamais** avec les opérateurs de bits de
 * JavaScript, qui ramènent leurs opérandes à 32 bits signés. Les huit groupes
 * de seize bits ne servent qu'à l'affichage.
 *
 * Le vocabulaire :
 *   valeur   — l'adresse comme entier, un `BigInt` de 0 à 2¹²⁸ − 1 ;
 *   groupes  — les huit champs de seize bits, pour l'écriture ;
 *   préfixe  — un couple `{ value, prefix }`, `value` alignée sur sa taille.
 *
 * **La lecture est stricte, et ce n'est pas une coquetterie.** Un analyseur
 * d'adresse laxiste est un contournement de filtre : si le pare-feu lit
 * `::ffff:127.0.0.1` d'une façon et l'application d'une autre, c'est
 * l'application qui perd. D'où : une seule occurrence de `::`, qui doit
 * couvrir au moins un groupe ; des groupes de un à quatre chiffres
 * hexadécimaux, jamais cinq ; la forme mixte IPv4 seulement en dernière
 * position, et lue avec le même refus des zéros de tête que `lib/ipv4.js`
 * (« 010 » vaut huit pour `inet_aton` et dix pour qui lit vite) ; aucun
 * identifiant de zone (`%eth0`), qui n'a de sens que sur la machine qui
 * l'écrit.
 *
 * Tout est pur et hors du DOM (`test/ipv6.test.js`) : ni réseau, ni stockage,
 * ni horloge. L'entrée est réputée hostile — bornée en longueur avant toute
 * lecture, décrite par des expressions régulières linéaires, et refusée avec
 * un message plutôt qu'en figeant l'onglet. Aucune boucle n'est ouverte :
 * le découpage et l'agrégation sont plafonnés en nombre de tours.
 */

import { t } from '../i18n.js';

/** Borne de lecture d'une adresse : la plus longue forme légale
    (`0000:…:255.255.255.255`) fait 45 caractères, le préfixe en ajoute 4. */
export const MAX_INPUT = 64;

/** Taille du texte collé dans l'agrégation, et nombre d'entrées retenues. */
export const MAX_LIST_INPUT = 64 * 1024;
export const MAX_ENTRIES = 1024;

export const BITS = 128;
export const GROUPS = 8;
export const MAX_VALUE = (1n << 128n) - 1n;

/** Sous-préfixes réellement listés : au-delà, on annonce le total sans lister. */
export const MAX_SPLIT = 256;

/** Garde-fou des boucles d'agrégation : le nombre de fusions possibles est
    borné par le nombre d'entrées, ce plafond n'est qu'un filet. */
const MAX_MERGE_ROUNDS = 4096;

const clip = (s) => (s.length > 40 ? `${s.slice(0, 39)}…` : s);
const fail = (key, params) => { throw new Error(t(key, params)); };

/* ---------------------------------------------------------------- lecture */

/** Coupe le vide autour et refuse ce qui est trop long pour être une adresse. */
function clean(text, max = MAX_INPUT) {
  const src = String(text ?? '').trim();
  if (src.length > max) fail('ipv6.err.tooLong', { max });
  if (src === '') fail('ipv6.err.empty');
  return src;
}

/** Les quatre octets d'une forme mixte, en deux groupes de seize bits. */
function embeddedV4(part) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(part);
  if (!m) fail('ipv6.err.v4', { value: clip(part) });
  const octets = m.slice(1, 5);
  // « 010 » ne vaut pas dix partout : une écriture qui se lit de deux façons
  // est refusée plutôt qu'arbitrée.
  if (octets.some((o) => o.length > 1 && o[0] === '0')) fail('ipv6.err.leadingZero', { value: clip(part) });
  const v = octets.map(Number);
  if (v.some((o) => o > 255)) fail('ipv6.err.octetRange', { value: clip(part) });
  return [(v[0] << 8) | v[1], (v[2] << 8) | v[3]];
}

/** Une suite de champs textuels vers des groupes de seize bits. La forme
    mixte IPv4 n'est admise qu'en dernière position, et seulement si `allowV4`. */
function fields(list, allowV4) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const part = list[i];
    if (part === '') fail('ipv6.err.emptyGroup');
    if (part.includes('.')) {
      if (!allowV4 || i !== list.length - 1) fail('ipv6.err.v4Place');
      out.push(...embeddedV4(part));
    } else {
      if (!/^[0-9A-Fa-f]{1,4}$/.test(part)) fail('ipv6.err.group', { value: clip(part) });
      out.push(parseInt(part, 16));
    }
  }
  return out;
}

/**
 * Une adresse IPv6 vers son entier. Refuse tout ce qui n'est pas canonique au
 * sens de la RFC 4291 §2.2 : une seule abréviation, huit groupes une fois
 * développée, forme mixte en queue seulement.
 */
export function parseAddress(text) {
  const src = clean(text);
  if (src.includes('%')) fail('ipv6.err.zone');
  if (!/^[0-9A-Fa-f:.]+$/.test(src)) fail('ipv6.err.chars', { value: clip(src) });

  const cut = src.indexOf('::');
  if (cut >= 0 && src.indexOf('::', cut + 1) >= 0) fail('ipv6.err.doubleColon');

  let groups;
  if (cut >= 0) {
    const head = src.slice(0, cut);
    const tail = src.slice(cut + 2);
    const left = head === '' ? [] : fields(head.split(':'), false);
    const right = tail === '' ? [] : fields(tail.split(':'), true);
    // `::` couvre *au moins* un groupe : `1:2:3:4:5:6:7::8` n'est pas une
    // abréviation, c'est neuf groupes écrits en huit.
    if (left.length + right.length >= GROUPS) fail('ipv6.err.uselessDouble');
    groups = [...left, ...new Array(GROUPS - left.length - right.length).fill(0), ...right];
  } else {
    groups = fields(src.split(':'), true);
    if (groups.length < GROUPS) fail('ipv6.err.tooFewGroups');
    if (groups.length > GROUPS) fail('ipv6.err.tooManyGroups');
  }
  return fromGroups(groups);
}

/**
 * Un préfixe `adresse/longueur`. Sans barre, l'adresse vaut pour un /128.
 * `aligned` dit si l'adresse écrite était déjà le début de son préfixe :
 * l'outil le signale plutôt que de corriger en silence.
 */
export function parsePrefix(text, { defaultPrefix = BITS } = {}) {
  const src = clean(text, MAX_INPUT);
  const slash = src.indexOf('/');
  if (slash < 0) {
    const value = parseAddress(src);
    return { value, prefix: defaultPrefix, given: value, aligned: true };
  }
  if (src.indexOf('/', slash + 1) >= 0) fail('ipv6.err.slash');
  const digits = src.slice(slash + 1).trim();
  if (!/^\d{1,3}$/.test(digits)) fail('ipv6.err.prefixFormat', { value: clip(digits) });
  if (digits.length > 1 && digits[0] === '0') fail('ipv6.err.prefixFormat', { value: clip(digits) });
  const prefix = Number(digits);
  if (prefix > BITS) fail('ipv6.err.prefixRange');
  const given = parseAddress(src.slice(0, slash));
  const value = given & maskOf(prefix);
  return { value, prefix, given, aligned: value === given };
}

/* --------------------------------------------------------------- écriture */

/** Une valeur bornée au domaine, refusée plutôt que repliée si elle déborde. */
function asValue(value) {
  const v = typeof value === 'bigint' ? value : BigInt(value);
  if (v < 0n || v > MAX_VALUE) fail('ipv6.err.range');
  return v;
}

/** Les huit groupes d'une valeur. */
export function toGroups(value) {
  const v = asValue(value);
  const out = new Array(GROUPS);
  for (let i = 0; i < GROUPS; i++) out[i] = Number((v >> BigInt(16 * (GROUPS - 1 - i))) & 0xffffn);
  return out;
}

/** La valeur de huit groupes. */
export function fromGroups(groups) {
  if (!Array.isArray(groups) || groups.length !== GROUPS) fail('ipv6.err.groupCount');
  let v = 0n;
  for (const g of groups) {
    if (!Number.isInteger(g) || g < 0 || g > 0xffff) fail('ipv6.err.groupValue');
    v = (v << 16n) | BigInt(g);
  }
  return v;
}

/** Le masque d'un préfixe, en valeur. */
export function maskOf(prefix) {
  const p = Number(prefix);
  if (!Number.isInteger(p) || p < 0 || p > BITS) fail('ipv6.err.prefixRange');
  return p === 0 ? 0n : ((1n << BigInt(p)) - 1n) << BigInt(BITS - p);
}

/** Forme longue : huit groupes de quatre chiffres, aucun raccourci. */
export function expand(value) {
  return toGroups(value).map((g) => g.toString(16).padStart(4, '0')).join(':');
}

/**
 * Forme compressée, telle que la RFC 5952 la prescrit : minuscules, pas de
 * zéro de tête, `::` sur la **plus longue** suite de groupes nuls — la
 * première en cas d'égalité — et jamais sur un groupe isolé.
 *
 * `mixed` rend la queue en pointé décimal, comme la RFC 5952 §5 le recommande
 * pour les adresses qui portent réellement une IPv4 (`::ffff:192.0.2.1`).
 */
export function compress(value, { mixed = false } = {}) {
  const groups = toGroups(value);
  const tail = mixed
    ? `${(groups[6] >> 8) & 255}.${groups[6] & 255}.${(groups[7] >> 8) & 255}.${groups[7] & 255}`
    : null;
  const scan = mixed ? groups.slice(0, 6) : groups;

  let best = -1; let bestLen = 0; let start = -1; let len = 0;
  for (let i = 0; i < scan.length; i++) {
    if (scan[i] === 0) {
      if (start < 0) { start = i; len = 0; }
      len++;
      if (len > bestLen) { bestLen = len; best = start; }
    } else { start = -1; len = 0; }
  }
  const parts = scan.map((g) => g.toString(16));
  let text;
  if (bestLen < 2) text = parts.join(':');
  else text = `${parts.slice(0, best).join(':')}::${parts.slice(best + bestLen).join(':')}`;
  if (!mixed) return text;
  return text.endsWith('::') ? `${text}${tail}` : `${text}:${tail}`;
}

/* -------------------------------------------------------------- typologie */

/* Les blocs reconnus, du plus précis au plus large : le premier qui couvre
   l'adresse gagne, donc l'ordre de cette table est sa sémantique. */
const KINDS = [
  ['unspecified', '::', 128],
  ['loopback', '::1', 128],
  ['ipv4-mapped', '::ffff:0:0', 96],
  ['nat64', '64:ff9b::', 96],
  ['ipv4-compatible', '::', 96],
  ['discard', '100::', 64],
  ['documentation', '2001:db8::', 32],
  ['documentation', '3fff::', 20],
  ['benchmarking', '2001:2::', 48],
  ['orchid', '2001:20::', 28],
  ['teredo', '2001::', 32],
  ['6to4', '2002::', 16],
  ['unique-local', 'fc00::', 7],
  ['link-local', 'fe80::', 10],
  ['multicast', 'ff00::', 8],
  ['global-unicast', '2000::', 3],
];

const KIND_TABLE = KINDS.map(([kind, base, prefix]) => ({
  kind, prefix, base: parseAddress(base) & maskOf(prefix),
}));

/** Les portées d'une adresse multicast (RFC 4291 §2.7). */
const MULTICAST_SCOPES = {
  1: 'interface-local', 2: 'link-local', 3: 'realm-local', 4: 'admin-local',
  5: 'site-local', 8: 'organization-local', 14: 'global',
};

/**
 * Le type d'une adresse. `kind` est un identifiant stable ; son libellé vit
 * dans le catalogue i18n, jamais ici.
 */
export function classify(value) {
  const v = asValue(value);
  for (const entry of KIND_TABLE) {
    if ((v & maskOf(entry.prefix)) === entry.base) {
      const out = { kind: entry.kind, block: `${compress(entry.base)}/${entry.prefix}` };
      if (entry.kind === 'multicast') {
        const g = toGroups(v);
        out.scope = MULTICAST_SCOPES[g[0] & 0x0f] ?? null;
        out.transient = ((g[0] >> 4) & 0x01) === 1;
      }
      if (entry.kind === 'unique-local') out.assignable = (v >> 120n) === 0xfdn;
      return out;
    }
  }
  return { kind: 'reserved', block: null };
}

/**
 * L'écriture canonique : mixte quand l'adresse porte vraiment une IPv4.
 *
 * Les adresses « IPv4 compatibles » (`::a.b.c.d`) en sont exclues à dessein.
 * La RFC 4291 les a abandonnées, et ce bloc contient surtout des adresses
 * basses qui n'encodent aucune IPv4 : écrire `::5` sous la forme `::0.0.0.5`
 * inventerait un sens que l'adresse n'a pas. Le type, lui, est dit à part.
 */
export function format(value) {
  const { kind } = classify(value);
  return compress(value, { mixed: kind === 'ipv4-mapped' || kind === 'nat64' });
}

/** Un préfixe écrit : `adresse/longueur`. */
export const formatPrefix = ({ value, prefix }) => `${format(value)}/${prefix}`;
export const formatPrefixLong = ({ value, prefix }) => `${expand(value)}/${prefix}`;

/* ---------------------------------------------------------------- analyse */

/**
 * Ce qu'un préfixe contient : ses bornes, son compte, ses deux écritures.
 * Il n'y a pas d'adresse de diffusion en IPv6, et donc pas de « moins deux » :
 * la première adresse d'un sous-réseau est l'anycast routeur (RFC 4291 §2.6.1),
 * pas une adresse perdue.
 */
export function describePrefix(input) {
  const { value, prefix, given = value, aligned = true } = input;
  const v = asValue(value);
  const p = Number(prefix);
  if (!Number.isInteger(p) || p < 0 || p > BITS) fail('ipv6.err.prefixRange');
  const mask = maskOf(p);
  const network = v & mask;
  const hostBits = BITS - p;
  const last = network | (MAX_VALUE >> BigInt(p));
  const type = classify(network);
  return {
    value: network, prefix: p, given, aligned,
    network, first: network, last,
    count: 1n << BigInt(hostBits), hostBits,
    mask,
    compressed: `${format(network)}/${p}`,
    long: `${expand(network)}/${p}`,
    firstText: format(network), lastText: format(last),
    firstLong: expand(network), lastLong: expand(last),
    maskText: expand(mask),
    kind: type.kind, type,
    // Le nombre de /64 qu'un préfixe contient : l'unité dans laquelle un
    // opérateur raisonne réellement, là où « 2^80 adresses » ne dit rien.
    subnets64: p <= 64 ? 1n << BigInt(64 - p) : 0n,
  };
}

/** Une adresse appartient-elle à un préfixe ? */
export function contains({ value, prefix }, address) {
  const mask = maskOf(prefix);
  return (asValue(address) & mask) === (asValue(value) & mask);
}

/** L'écart d'une adresse au début de son préfixe, en entier. */
export const offsetIn = ({ value, prefix }, address) =>
  asValue(address) - (asValue(value) & maskOf(prefix));

/* -------------------------------------------------- découpage, agrégation */

/**
 * Découpe un préfixe en sous-préfixes de longueur `newPrefix`. Le total est
 * rendu tel quel — il peut valoir 2⁶⁴ — mais seuls `limit` sous-préfixes sont
 * effectivement construits : personne ne lit deux milliards de lignes, et
 * les construire figerait l'onglet.
 */
export function splitPrefix({ value, prefix }, newPrefix, { limit = 16, offset = 0n } = {}) {
  const p = Number(prefix);
  const np = Number(newPrefix);
  if (!Number.isInteger(p) || p < 0 || p > BITS) fail('ipv6.err.prefixRange');
  if (!Number.isInteger(np) || np < 0 || np > BITS) fail('ipv6.err.prefixRange');
  if (np < p) fail('ipv6.err.splitSmaller');
  const base = asValue(value) & maskOf(p);
  const total = 1n << BigInt(np - p);
  const step = 1n << BigInt(BITS - np);
  const n = Math.min(MAX_SPLIT, Math.max(0, Math.trunc(Number(limit)) || 0));
  const raw = typeof offset === 'bigint' ? offset : BigInt(Math.trunc(Number(offset) || 0));
  const from = raw < 0n ? 0n : (raw >= total ? total - 1n : raw);
  const shown = [];
  for (let i = 0; i < n && from + BigInt(i) < total; i++) {
    const index = from + BigInt(i);
    shown.push({ value: base + index * step, prefix: np, index });
  }
  return { total, step, prefix: np, from, shown, truncated: from + BigInt(shown.length) < total };
}

/**
 * L'agrégation inverse : la plus petite suite de préfixes qui couvre
 * exactement ceux qu'on lui donne, sans en ajouter un bit.
 *
 * Deux préfixes fusionnent s'ils sont de même longueur, adjacents, et frères —
 * c'est-à-dire si le premier est aligné sur la taille double. `10::/64` et
 * `20::/64` sont adjacents sans être frères : les fusionner engloberait des
 * adresses que personne n'a demandées, donc on ne le fait pas.
 */
export function aggregate(entries) {
  let list = [];
  for (const e of entries) {
    const prefix = Number(e.prefix);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > BITS) fail('ipv6.err.prefixRange');
    list.push({ value: asValue(e.value) & maskOf(prefix), prefix });
  }
  list.sort((a, b) => (a.value === b.value ? a.prefix - b.prefix : (a.value < b.value ? -1 : 1)));

  // Un préfixe couvert par un plus court qui le précède n'apporte rien.
  const kept = [];
  for (const e of list) {
    const prev = kept[kept.length - 1];
    if (prev && prev.prefix <= e.prefix && (e.value & maskOf(prev.prefix)) === prev.value) continue;
    kept.push(e);
  }
  list = kept;

  for (let round = 0; round < MAX_MERGE_ROUNDS; round++) {
    let merged = false;
    const next = [];
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const b = list[i + 1];
      const size = a.prefix === 0 ? null : 1n << BigInt(BITS - a.prefix);
      if (b && size !== null && a.prefix === b.prefix
          && (a.value & maskOf(a.prefix - 1)) === a.value
          && a.value + size === b.value) {
        next.push({ value: a.value, prefix: a.prefix - 1 });
        i++;
        merged = true;
      } else {
        next.push(a);
      }
    }
    list = next;
    if (!merged) break;
  }
  return list;
}

/** Le nombre d'adresses couvertes par une liste de préfixes. */
export const totalOf = (list) => list.reduce((sum, e) => sum + (1n << BigInt(BITS - e.prefix)), 0n);

/**
 * Lit une liste collée : un préfixe par ligne, virgules et points-virgules
 * tolérés. Les lignes illisibles ne font pas échouer la lecture, elles sont
 * rendues à part pour être montrées telles quelles.
 */
export function parseList(text) {
  const src = String(text ?? '');
  if (src.length > MAX_LIST_INPUT) fail('ipv6.err.listTooLong', { max: MAX_LIST_INPUT });
  const tokens = src.split(/[\s,;]+/).filter((x) => x !== '');
  if (tokens.length > MAX_ENTRIES) fail('ipv6.err.tooManyEntries', { max: MAX_ENTRIES });
  const entries = [];
  const errors = [];
  for (const token of tokens) {
    try {
      const p = parsePrefix(token);
      entries.push({ value: p.value, prefix: p.prefix, source: clip(token) });
    } catch (e) {
      errors.push({ source: clip(token), message: e.message });
    }
  }
  return { entries, errors };
}

/* ----------------------------------------------------------------- EUI-64 */

/** Le motif que la RFC 4291 annexe A insère au milieu de l'adresse MAC. */
const EUI64_MARK = [0xff, 0xfe];

/** Six octets d'adresse MAC, écrits sous les formes usuelles. */
export function parseMac(text) {
  const src = clean(text, 32);
  const digits = src.replace(/[\s:.-]/g, '').toLowerCase();
  if (!/^[0-9a-f]{12}$/.test(digits)) fail('ipv6.err.mac', { value: clip(src) });
  const out = new Uint8Array(6);
  for (let i = 0; i < 6; i++) out[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** L'écriture usuelle d'une adresse MAC, deux points compris. */
export const formatMac = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(':');

/**
 * L'identifiant d'interface EUI-64 d'une adresse MAC : `ff:fe` au milieu, et
 * le bit universel/local **inversé** — le deuxième bit du premier octet. Cette
 * inversion est le piège classique : `00:1a:2b:…` donne `021a:2b…`, pas
 * `001a:…`. Le résultat est un entier de 64 bits.
 */
export function macToEui64(mac) {
  const b = mac instanceof Uint8Array ? mac : parseMac(mac);
  if (b.length !== 6) fail('ipv6.err.mac', { value: '' });
  const bytes = [b[0] ^ 0x02, b[1], b[2], ...EUI64_MARK, b[3], b[4], b[5]];
  let v = 0n;
  for (const x of bytes) v = (v << 8n) | BigInt(x);
  return { value: v, bytes, universal: (b[0] & 0x02) === 0 };
}

/**
 * Le chemin inverse : l'adresse MAC qu'un identifiant d'interface porte, si
 * tant est qu'il en porte une. Un identifiant tiré au hasard (RFC 7217, RFC
 * 8981) n'en porte pas, et on le dit plutôt que d'inventer six octets.
 */
export function eui64ToMac(interfaceId) {
  const v = typeof interfaceId === 'bigint' ? interfaceId : BigInt(interfaceId);
  if (v < 0n || v > 0xffffffffffffffffn) fail('ipv6.err.idRange');
  const bytes = [];
  for (let i = 7; i >= 0; i--) bytes.push(Number((v >> BigInt(8 * i)) & 0xffn));
  if (bytes[3] !== EUI64_MARK[0] || bytes[4] !== EUI64_MARK[1]) fail('ipv6.err.notEui64');
  const mac = new Uint8Array([bytes[0] ^ 0x02, bytes[1], bytes[2], bytes[5], bytes[6], bytes[7]]);
  return { mac, universal: (bytes[0] & 0x02) === 0x02 };
}

/** L'identifiant d'interface d'une adresse : ses 64 bits de poids faible. */
export const interfaceIdOf = (value) => asValue(value) & 0xffffffffffffffffn;

/**
 * L'adresse qu'une MAC prend dans un préfixe donné. Le préfixe doit être un
 * /64 au plus : au-delà, l'identifiant d'interface ne tient plus, et
 * l'autoconfiguration sans état ne s'applique tout simplement pas.
 */
export function eui64Address({ value, prefix }, mac) {
  const p = Number(prefix);
  if (!Number.isInteger(p) || p < 0 || p > 64) fail('ipv6.err.needs64');
  const id = macToEui64(mac);
  return { value: (asValue(value) & maskOf(p)) | id.value, id };
}

/** Le préfixe de lien-local, celui que toute interface porte d'office. */
export const LINK_LOCAL = { value: 0xfe80n << 112n, prefix: 64 };

/** L'adresse de lien-local qu'une MAC prend d'elle-même (`fe80::/64`). */
export const linkLocalOf = (mac) => eui64Address(LINK_LOCAL, mac);
