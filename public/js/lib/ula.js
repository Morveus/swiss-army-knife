/**
 * Préfixes IPv6 uniques locaux (RFC 4193).
 *
 * Un ULA, c'est huit bits fixes et quarante bits tirés au hasard :
 *
 *   fd | 40 bits d'identifiant global | 16 bits de sous-réseau | 64 bits d'interface
 *
 * La RFC réserve `fc00::/8` à une attribution centralisée qui n'a jamais
 * existé : le seul préfixe utilisable aujourd'hui est `fd00::/8`, d'où le
 * `fd` en dur ici. Et l'identifiant global doit être **tiré**, pas choisi :
 * c'est ce tirage, et lui seul, qui rend improbable la collision le jour où
 * deux réseaux internes se retrouvent reliés. Un `fd00:1::/48` bien joli est
 * exactement l'erreur que la RFC 4193 §3.2.2 interdit.
 *
 * Tout est pur et hors du DOM (`test/ula.test.js`) ; l'aléa vient de
 * `crypto.getRandomValues`, jamais de `Math.random` : un identifiant tiré
 * mollement, c'est une collision de réseaux plus tard.
 */

import { t } from '../i18n.js';

/** L'identifiant global : 40 bits, donc cinq octets. */
export const GLOBAL_ID_BYTES = 5;

/** Le préfixe produit, et le découpage que la RFC prescrit en dessous. */
export const PREFIX_LEN = 48;
export const SUBNET_LEN = 64;

/** 16 bits de sous-réseau entre le /48 et le /64. */
export const SUBNET_COUNT = 65536;
export const MAX_SUBNET_INDEX = SUBNET_COUNT - 1;

/** Bornes de l'interface : au-delà, ce n'est plus un geste d'administrateur. */
export const MAX_PREFIXES = 50;
export const MAX_EXAMPLES = 32;

/** Borne de lecture des champs : au-delà, l'entrée n'est pas un nombre, on
    refuse sans la lire. Une saisie collée peut faire des mégaoctets. */
export const MAX_INPUT = 32;

const hex2 = (n) => n.toString(16).padStart(2, '0');

/** Cinq octets de `crypto.getRandomValues`. Aucun bit n'est corrigé après
    coup : les 40 bits sont l'identifiant, tel quel. */
export function randomGlobalId() {
  return crypto.getRandomValues(new Uint8Array(GLOBAL_ID_BYTES));
}

/** L'identifiant global en dix chiffres hexadécimaux. */
export function globalIdHex(id) {
  if (!(id instanceof Uint8Array) || id.length !== GLOBAL_ID_BYTES) throw new Error(t('ula.badGlobalId'));
  return [...id].map(hex2).join('');
}

/**
 * Lit un identifiant global écrit à la main : dix chiffres hexadécimaux,
 * séparateurs usuels tolérés. Refuse tout le reste plutôt que de deviner.
 */
export function parseGlobalId(text) {
  const raw = String(text ?? '');
  if (raw.length > MAX_INPUT) throw new Error(t('ula.tooLong'));
  const clean = raw.trim().replace(/[\s:.-]/g, '').toLowerCase();
  if (!/^[0-9a-f]{10}$/.test(clean)) throw new Error(t('ula.badGlobalId'));
  const out = new Uint8Array(GLOBAL_ID_BYTES);
  for (let i = 0; i < GLOBAL_ID_BYTES; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Lit un numéro de sous-réseau, écrit en hexadécimal comme il apparaît dans
 * l'adresse. `0x` toléré, quatre chiffres au plus, 0 à ffff.
 *
 * Volontairement sans `Number()` ni `parseInt()` sur la chaîne brute : l'un
 * avale « 1e9999 » et rend l'infini, l'autre lit « 12 » dans « 12abcxyz ».
 */
export function parseSubnetIndex(text) {
  const raw = String(text ?? '');
  if (raw.length > MAX_INPUT) throw new Error(t('ula.tooLong'));
  const clean = raw.trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{1,4}$/.test(clean)) throw new Error(t('ula.badSubnet'));
  return parseInt(clean, 16);
}

/** Un entier de l'interface, borné des deux côtés ; toute saisie illisible
    retombe sur `fallback` plutôt que de faire échouer l'affichage. */
export function clampCount(value, max, fallback = 1) {
  const raw = String(value ?? '');
  if (raw.length > MAX_INPUT) return fallback;
  if (!/^\s*\d{1,9}\s*$/.test(raw)) return fallback;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(1, n));
}

/** Les huit groupes de l'adresse, en nombres. */
export function groupsOf(id, subnet = 0) {
  if (!(id instanceof Uint8Array) || id.length !== GLOBAL_ID_BYTES) throw new Error(t('ula.badGlobalId'));
  const s = Number(subnet);
  if (!Number.isInteger(s) || s < 0 || s > MAX_SUBNET_INDEX) throw new Error(t('ula.badSubnet'));
  return [0xfd00 | id[0], (id[1] << 8) | id[2], (id[3] << 8) | id[4], s, 0, 0, 0, 0];
}

/** Forme longue : huit groupes de quatre chiffres, aucun raccourci. */
export function expand(groups) {
  return groups.map((g) => g.toString(16).padStart(4, '0')).join(':');
}

/**
 * Forme compressée, telle que la RFC 5952 la prescrit : minuscules, pas de
 * zéro de tête, et `::` sur la **plus longue** suite de groupes nuls — la
 * première en cas d'égalité, et jamais sur un groupe isolé.
 */
export function compress(groups) {
  let best = -1, bestLen = 0, start = -1, len = 0;
  for (let i = 0; i < groups.length; i++) {
    if (groups[i] === 0) {
      if (start < 0) { start = i; len = 0; }
      len++;
      if (len > bestLen) { bestLen = len; best = start; }
    } else { start = -1; len = 0; }
  }
  const parts = groups.map((g) => g.toString(16));
  if (bestLen < 2) return parts.join(':');
  return `${parts.slice(0, best).join(':')}::${parts.slice(best + bestLen).join(':')}`;
}

/** Le préfixe /48 d'un identifiant global, sous ses deux formes. Les octets
    tirés voyagent avec, c'est d'eux que se déduisent les sous-réseaux. */
export function prefixOf(id) {
  const groups = groupsOf(id, 0);
  return {
    id,
    globalId: globalIdHex(id),
    prefix: PREFIX_LEN,
    compressed: `${compress(groups)}/${PREFIX_LEN}`,
    long: `${expand(groups)}/${PREFIX_LEN}`,
    subnets: SUBNET_COUNT,
  };
}

/** Un sous-réseau /64 du préfixe, par son numéro. */
export function subnetOf(id, index) {
  const groups = groupsOf(id, index);
  return {
    index,
    label: index.toString(16).padStart(4, '0'),
    compressed: `${compress(groups)}/${SUBNET_LEN}`,
    long: `${expand(groups)}/${SUBNET_LEN}`,
  };
}

/**
 * Une tranche de sous-réseaux à partir d'un numéro. La liste s'arrête au
 * dernier sous-réseau existant : elle ne boucle pas et ne déborde pas.
 */
export function subnetsOf(id, start = 0, count = 8) {
  const from = Math.min(MAX_SUBNET_INDEX, Math.max(0, Math.trunc(Number(start)) || 0));
  const n = Math.min(MAX_EXAMPLES, Math.max(1, Math.trunc(Number(count)) || 1), SUBNET_COUNT - from);
  const out = [];
  for (let i = 0; i < n; i++) out.push(subnetOf(id, from + i));
  return out;
}

/** Un tirage complet, prêt à afficher : `count` préfixes indépendants. */
export function generate(count = 1) {
  const n = Math.min(MAX_PREFIXES, Math.max(1, Math.trunc(Number(count)) || 1));
  return Array.from({ length: n }, () => prefixOf(randomGlobalId()));
}
