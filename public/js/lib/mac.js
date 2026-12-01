/**
 * Adresses MAC : lecture, écriture, tirage.
 *
 * Tout est pur et hors du DOM (`test/mac.test.js`) ; le tirage prend son aléa
 * de `crypto.getRandomValues` — jamais `Math.random`, une adresse tirée sert à
 * se rendre indistinguable et c'est donc un octet à conséquence.
 *
 * Le vocabulaire, une fois pour toutes : une adresse EUI-48 tient sur six
 * octets, et les deux bits de poids faible du **premier** octet portent un
 * sens qui ne dépend d'aucun fabricant :
 *
 *   bit 0 (0x01) — I/G : 0 = unicast, 1 = multicast (l'adresse désigne un
 *                 groupe, aucune carte ne la porte en propre) ;
 *   bit 1 (0x02) — U/L : 0 = universelle (un préfixe attribué par l'IEEE,
 *                 donc identifiable), 1 = localement administrée (tirée sur
 *                 place, aucune base ne la connaît).
 *
 * La recherche du fabricant vit à côté, dans `oui.js` : elle a besoin de la
 * base embarquée, ce module n'a besoin de rien.
 */

import { t } from '../i18n.js';

/** Une adresse EUI-48 : six octets, douze chiffres hexadécimaux. */
export const MAC_BYTES = 6;

/** Borne de lecture : au-delà, l'entrée n'est pas une adresse, on refuse sans lire. */
export const MAX_INPUT = 64;

/** Le plus long préfixe attribué (MA-S) fait 36 bits, soit neuf chiffres. */
export const MAX_PREFIX_NIBBLES = 12;

/** Formats de sortie. `sep`/`group` décrivent le découpage, rien de plus. */
export const FORMATS = {
  colon: { sep: ':', group: 2 },      // 00:1a:2b:3c:4d:5e
  hyphen: { sep: '-', group: 2 },     // 00-1A-2B-3C-4D-5E
  dot: { sep: '.', group: 4 },        // 001a.2b3c.4d5e (Cisco)
  bare: { sep: '', group: 0 },        // 001a2b3c4d5e
};

export const FORMAT_IDS = Object.keys(FORMATS);

/** Un format connu, ou celui par défaut : jamais un séparateur arbitraire. */
export const normalizeFormat = (id) => (Object.hasOwn(FORMATS, id) ? id : 'colon');

/**
 * Les chiffres hexadécimaux d'une saisie, séparateurs retirés.
 * Accepte `:`, `-`, `.` et les espaces, mêlés : ce qui est collé vient d'un
 * `ip link`, d'un bail DHCP ou d'un tableur, et chacun ponctue à sa façon.
 * Refuse tout le reste plutôt que de deviner.
 */
export function hexDigits(text) {
  const raw = String(text ?? '');
  if (raw.length > MAX_INPUT) throw new Error(t('mac.err.tooLong', { max: MAX_INPUT }));
  const cleaned = raw.replace(/[\s:.-]/g, '');
  if (!cleaned) throw new Error(t('mac.err.empty'));
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) throw new Error(t('mac.err.hex'));
  return cleaned.toUpperCase();
}

/** Les six octets d'une adresse complète. */
export function parseMac(text) {
  const hex = hexDigits(text);
  if (hex.length !== MAC_BYTES * 2) throw new Error(t('mac.err.length', { n: hex.length }));
  const bytes = new Uint8Array(MAC_BYTES);
  for (let i = 0; i < MAC_BYTES; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/**
 * Un préfixe : de six à douze chiffres hexadécimaux, adresse complète comprise.
 * Six chiffres suffisent — c'est déjà un MA-L — et rien de plus court n'est
 * cherchable : aucun registre n'attribue moins de 24 bits.
 */
export function parsePrefix(text) {
  const hex = hexDigits(text);
  if (hex.length < 6) throw new Error(t('mac.err.prefixShort', { n: hex.length }));
  if (hex.length > MAX_PREFIX_NIBBLES) throw new Error(t('mac.err.prefixLong', { n: hex.length }));
  return hex;
}

/** Écrit six octets dans l'un des quatre formats, dans la casse demandée. */
export function formatMac(bytes, format = 'colon', upper = false) {
  const { sep, group } = FORMATS[normalizeFormat(format)];
  const hex = [...bytes].map((b) => (b & 0xff).toString(16).padStart(2, '0')).join('');
  const cased = upper ? hex.toUpperCase() : hex;
  if (!group) return cased;
  return (cased.match(new RegExp(`.{1,${group}}`, 'g')) || []).join(sep);
}

/** Le sens des deux bits du premier octet. `kind` est un identifiant stable. */
export function macFlags(bytes) {
  const first = bytes[0] & 0xff;
  const multicast = (first & 0x01) === 0x01;
  const local = (first & 0x02) === 0x02;
  return {
    first,
    multicast,
    local,
    /* Une adresse localement administrée n'a pas de fabricant à chercher :
       son premier octet ne vient d'aucune attribution. */
    identifiable: !local,
    kind: multicast ? 'multicast' : 'unicast',
    scope: local ? 'local' : 'universal',
    broadcast: [...bytes].every((b) => (b & 0xff) === 0xff),
  };
}

/**
 * Pose les deux bits du premier octet.
 * `local` : 'set' (localement administrée), 'clear' (universelle), 'keep'.
 * `cast` : 'unicast', 'multicast', 'keep'.
 * Renvoie une copie : l'entrée n'est jamais modifiée.
 */
export function applyBits(bytes, { local = 'keep', cast = 'keep' } = {}) {
  const out = Uint8Array.from(bytes);
  if (local === 'set') out[0] |= 0x02;
  else if (local === 'clear') out[0] &= ~0x02;
  if (cast === 'multicast') out[0] |= 0x01;
  else if (cast === 'unicast') out[0] &= ~0x01;
  return out;
}

/** Tirage cryptographique par défaut : six octets de `crypto.getRandomValues`. */
export const cryptoBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

/**
 * Une adresse : les chiffres de `prefix` d'abord, le reste tiré au sort, puis
 * les bits demandés. Un préfixe d'un nombre impair de chiffres ne recouvre que
 * le quartet haut de son octet — le bas reste tiré, c'est ce que veut dire un
 * MA-M ou un MA-S.
 */
export function randomMac({ prefix = '', local = 'keep', cast = 'keep' } = {}, random = cryptoBytes) {
  const hex = prefix ? parsePrefix(prefix) : '';
  const bytes = Uint8Array.from(random(MAC_BYTES)).slice(0, MAC_BYTES);
  if (bytes.length !== MAC_BYTES) throw new Error(t('mac.err.random'));
  for (let i = 0; i < hex.length; i++) {
    const nibble = parseInt(hex[i], 16);
    const byte = i >> 1;
    if (i % 2 === 0) bytes[byte] = (nibble << 4) | (bytes[byte] & 0x0f);
    else bytes[byte] = (bytes[byte] & 0xf0) | nibble;
  }
  return applyBits(bytes, { local, cast });
}

/** Plafond du tirage groupé : de quoi remplir un lot, pas de quoi figer l'onglet. */
export const MAX_COUNT = 100;

export function randomMacs(count, options = {}, random = cryptoBytes) {
  const n = Math.min(MAX_COUNT, Math.max(1, Number.isFinite(count) ? Math.trunc(count) : 1));
  return Array.from({ length: n }, () => randomMac(options, random));
}

/**
 * Les bornes du bloc d'un préfixe : première et dernière adresse.
 * `nibbles` chiffres fixés, le reste à 0 puis à F.
 */
export function prefixRange(hex) {
  const digits = hex.toUpperCase();
  const low = digits.padEnd(MAC_BYTES * 2, '0');
  const high = digits.padEnd(MAC_BYTES * 2, 'F');
  const toBytes = (s) => Uint8Array.from((s.match(/.{2}/g) || []).map((p) => parseInt(p, 16)));
  return { first: toBytes(low), last: toBytes(high), bits: digits.length * 4 };
}
