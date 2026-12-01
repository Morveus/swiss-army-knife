/**
 * Plages IPv4 et blocs CIDR : les deux sens, et la fusion d'une liste.
 *
 * Tout est pur et hors du DOM (`test/iprange.test.js`). Une adresse IPv4 tient
 * sur 32 bits, donc sur un entier JavaScript exact : on travaille en
 * arithmétique entière ordinaire (0 … 4 294 967 295) et **jamais** avec les
 * opérateurs de bits, qui rendent un entier signé sur 32 bits et feraient de
 * 255.255.255.255 un nombre négatif. `2 ** 32` reste très en deçà de
 * `Number.MAX_SAFE_INTEGER` : additions et comparaisons y sont exactes.
 *
 * Le vocabulaire :
 *   plage   — un couple d'adresses `{ first, last }`, bornes comprises ;
 *   bloc    — un couple `{ base, prefix }`, où `base` est aligné sur sa taille.
 *
 * Une plage quelconque n'est pas un bloc : 10.0.0.5 – 10.0.0.9 n'est aligné
 * sur rien. La décomposer, c'est la recouvrir **exactement** par la plus
 * petite suite de blocs alignés — le calcul que l'on rate à la main en
 * écrivant une règle de pare-feu.
 *
 * L'entrée est réputée hostile : `parseList` borne la taille du texte et le
 * nombre d'entrées, et toutes les boucles de ce module sont bornées (au plus
 * 32 tours pour trouver un bloc, au plus 62 blocs pour une plage) — aucune
 * récursion, rien qui puisse figer l'onglet.
 */

import { t } from '../i18n.js';

export const MAX_IP = 4294967295;          // 255.255.255.255
export const IP_SPACE = 4294967296;        // 2 ** 32
export const MAX_INPUT = 64 * 1024;        // taille du texte collé dans la fusion
export const MAX_ENTRIES = 1024;           // entrées retenues, au-delà on refuse

const clip = (s) => (s.length > 40 ? `${s.slice(0, 39)}…` : s);

/** Une adresse pointée vers son entier. Refuse tout ce qui n'est pas canonique. */
export function parseIp(text) {
  const raw = String(text ?? '').trim();
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!m) throw new Error(t('iprange.badIp', { value: clip(raw) }));
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    // « 010 » ne vaut pas 10 partout : on refuse le zéro de tête plutôt que de
    // choisir une convention que le pare-feu d'en face ne partagera pas.
    if (m[i].length > 1 && m[i][0] === '0') throw new Error(t('iprange.leadingZero', { value: clip(raw) }));
    const o = Number(m[i]);
    if (o > 255) throw new Error(t('iprange.octetRange', { value: clip(raw) }));
    n = n * 256 + o;
  }
  return n;
}

/** L'entier vers l'adresse pointée. */
export function formatIp(n) {
  if (!Number.isInteger(n) || n < 0 || n > MAX_IP) throw new Error(t('iprange.outOfSpace'));
  return `${Math.floor(n / 16777216)}.${Math.floor(n / 65536) % 256}.${Math.floor(n / 256) % 256}.${n % 256}`;
}

/** Le masque et la taille d'un préfixe. */
export const maskOf = (prefix) => (prefix === 0 ? 0 : IP_SPACE - 2 ** (32 - prefix));
export const sizeOf = (prefix) => 2 ** (32 - prefix);

/** Le préfixe d'un masque pointé contigu (255.255.255.0 → 24), sinon `null`. */
export function prefixOfMask(n) {
  for (let p = 0; p <= 32; p++) if (maskOf(p) === n) return p;
  return null;
}

/* ----------------------------- Bloc → plage ----------------------------- */

/**
 * Lit un bloc CIDR. Accepte le masque pointé (`10.0.0.0/255.0.0.0`) et
 * l'adresse nue (préfixe /32 implicite). Les bits d'hôte posés sont effacés,
 * et le signalent par `aligned: false`.
 */
export function parseCidrBlock(text) {
  const raw = String(text ?? '').trim();
  const slash = raw.indexOf('/');
  if (slash < 0) return { base: parseIp(raw), prefix: 32, aligned: true };
  const ip = parseIp(raw.slice(0, slash));
  const tail = raw.slice(slash + 1).trim();
  let prefix;
  if (/^\d{1,2}$/.test(tail)) {
    prefix = Number(tail);
    if (prefix > 32) throw new Error(t('iprange.prefixRange', { value: clip(raw) }));
  } else {
    prefix = prefixOfMask(parseIp(tail));
    if (prefix === null) throw new Error(t('iprange.badMask', { value: clip(tail) }));
  }
  const base = ip - (ip % sizeOf(prefix));
  return { base, prefix, aligned: base === ip };
}

/** Tout ce qu'un bloc dit de lui-même. */
export function cidrToRange({ base, prefix }) {
  const size = sizeOf(prefix);
  const network = base - (base % size);
  const last = network + size - 1;
  return {
    base: network,
    prefix,
    first: network,
    last,
    count: size,
    mask: maskOf(prefix),
    wildcard: size - 1,
    // Une /31 (RFC 3021) et une /32 n'ont ni diffusion ni adresses perdues.
    usableFirst: prefix >= 31 ? network : network + 1,
    usableLast: prefix >= 31 ? last : last - 1,
    usable: prefix >= 31 ? size : Math.max(0, size - 2),
  };
}

/* ----------------------------- Plage → blocs ----------------------------- */

/**
 * Décomposition minimale d'une plage en blocs alignés.
 *
 * À chaque tour on prend le plus gros bloc qui commence en `start` sans
 * déborder la fin : c'est optimal, et cela produit au plus 62 blocs pour une
 * plage quelconque de l'espace v4. Les deux boucles sont bornées.
 */
export function rangeToCidrs(first, last) {
  if (!Number.isInteger(first) || !Number.isInteger(last)) throw new Error(t('iprange.outOfSpace'));
  if (first < 0 || last > MAX_IP) throw new Error(t('iprange.outOfSpace'));
  if (first > last) throw new Error(t('iprange.reversed'));

  const out = [];
  let start = first;
  // `remaining` vaut 2**32 pour 0.0.0.0 – 255.255.255.255 : d'où ce compteur
  // plutôt qu'un `start <= last`, qui ne saurait pas s'arrêter au bout de
  // l'espace (`start` déborderait au lieu de dépasser `last`).
  let remaining = last - first + 1;
  while (remaining > 0) {
    let prefix = 32;
    let size = 1;
    while (prefix > 0) {
      const bigger = size * 2;
      if (start % bigger !== 0 || bigger > remaining) break;
      size = bigger;
      prefix -= 1;
    }
    out.push({ base: start, prefix, count: size });
    start += size;
    remaining -= size;
  }
  return out;
}

/** Le total d'adresses d'une liste de blocs. */
export const totalOf = (blocks) => blocks.reduce((sum, b) => sum + (b.count ?? sizeOf(b.prefix)), 0);

/* --------------------------------- Fusion --------------------------------- */

/**
 * Agrège une liste de plages : les entrées adjacentes ou contenues fusionnent,
 * les chevauchements sont signalés sans être perdus.
 *
 * Rend `{ merged, overlaps }`. `merged` est trié, disjoint et non adjacent ;
 * `overlaps` nomme les couples d'entrées qui se recouvraient réellement — une
 * simple adjacence (10.0.0.0/24 puis 10.0.1.0/24) n'en est pas un.
 */
export function mergeRanges(ranges) {
  const sorted = [...ranges].sort((a, b) => (a.first - b.first) || (a.last - b.last));
  const merged = [];
  const overlaps = [];
  let cur = null;
  for (const r of sorted) {
    if (r.first > r.last) throw new Error(t('iprange.reversed'));
    if (cur === null) { cur = { first: r.first, last: r.last, sources: [r] }; continue; }
    if (r.first <= cur.last) {
      for (const prev of cur.sources) {
        if (r.first <= prev.last && prev.first <= r.last) overlaps.push({ a: prev, b: r });
      }
    }
    if (r.first <= cur.last + 1) {
      cur.last = Math.max(cur.last, r.last);
      cur.sources.push(r);
    } else {
      merged.push(cur);
      cur = { first: r.first, last: r.last, sources: [r] };
    }
  }
  if (cur) merged.push(cur);
  return {
    merged: merged.map((m) => ({ first: m.first, last: m.last, count: m.last - m.first + 1, sources: m.sources })),
    overlaps,
  };
}

/* --------------------------- Lecture d'une liste --------------------------- */

/** Sépare `a - b`, `a – b` (tiret demi-cadratin) ou `a..b`. */
const RANGE_SEP = /\s*(?:\.\.|[-–—])\s*/;

/**
 * Lit une entrée quelconque : bloc CIDR, plage `début – fin`, ou adresse
 * seule. Rend une plage `{ first, last, label }`.
 */
export function parseEntry(text) {
  const raw = String(text ?? '').trim();
  if (!raw) throw new Error(t('iprange.empty'));
  if (raw.length > 128) throw new Error(t('iprange.tooLong'));
  if (raw.includes('/')) {
    const r = cidrToRange(parseCidrBlock(raw));
    return { first: r.first, last: r.last, label: `${formatIp(r.base)}/${r.prefix}` };
  }
  const parts = raw.split(RANGE_SEP);
  if (parts.length > 2) throw new Error(t('iprange.badEntry', { value: clip(raw) }));
  if (parts.length === 2) {
    const first = parseIp(parts[0]);
    const last = parseIp(parts[1]);
    if (first > last) throw new Error(t('iprange.reversed'));
    return { first, last, label: `${formatIp(first)} – ${formatIp(last)}` };
  }
  const ip = parseIp(raw);
  return { first: ip, last: ip, label: formatIp(ip) };
}

/**
 * Lit un texte collé : une entrée par ligne, la virgule et le point-virgule
 * séparent aussi. Les lignes vides et les commentaires (`#`, `//`) sont
 * ignorés. Une entrée illisible ne fait rien échouer : elle revient dans
 * `errors`. Seuls les dépassements de bornes jettent.
 */
export function parseList(text) {
  const raw = String(text ?? '');
  if (raw.length > MAX_INPUT) throw new Error(t('iprange.inputTooBig', { max: MAX_INPUT }));
  const entries = [];
  const errors = [];
  let seen = 0;
  for (const line of raw.split(/\r?\n/)) {
    const stripped = line.replace(/^\s*(?:#|\/\/).*$/, '').replace(/\s+#.*$/, '').trim();
    if (!stripped) continue;
    for (const piece of stripped.split(/[,;]+/)) {
      const item = piece.trim();
      if (!item) continue;
      seen += 1;
      if (seen > MAX_ENTRIES) throw new Error(t('iprange.tooManyEntries', { max: MAX_ENTRIES }));
      try { entries.push({ ...parseEntry(item), source: item }); }
      catch (e) { errors.push({ source: item, message: e.message }); }
    }
  }
  return { entries, errors };
}

/* -------------------------- Formes copiables -------------------------- */

/** `{ base, prefix }` vers la chaîne `10.0.0.0/8`. */
export const formatBlock = (b) => `${formatIp(b.base)}/${b.prefix}`;

/**
 * Les formes prêtes à coller dans un jeu de règles. Rien n'est exécuté ici :
 * ce sont des chaînes, rendues telles quelles par `textContent`.
 */
export function pasteForms(blocks) {
  const list = blocks.map(formatBlock);
  return {
    list: list.join('\n'),
    inline: list.join(', '),
    nftables: `{ ${list.join(', ')} }`,
    iptables: list.map((b) => `iptables -A INPUT -s ${b} -j ACCEPT`).join('\n'),
    masks: blocks.map((b) => `${formatIp(b.base)} ${formatIp(maskOf(b.prefix))}`).join('\n'),
  };
}

export const FORM_IDS = ['list', 'inline', 'nftables', 'iptables', 'masks'];
