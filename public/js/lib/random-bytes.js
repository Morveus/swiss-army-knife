/* Tirage d'octets aléatoires, et mise en forme de ces octets.

   Tout ce qui n'est pas du DOM vit ici : le module d'outil ne fait que câbler
   des champs sur ces fonctions, et les tests couvrent la mise en forme sans
   navigateur.

   Deux règles de sécurité tiennent ce fichier :

   - la source est `crypto.getRandomValues`, jamais `Math.random` — un octet
     produit ici finit en clé, en sel ou en jeton ;
   - `crypto.getRandomValues` refuse au-delà de 65 536 octets par appel, d'où
     le remplissage par tranches : la limite de la plateforme est traitée comme
     une contrainte du code, pas comme un maximum imposé à l'utilisateur.

   Rien de ce qui sort d'ici n'est persisté : ce sont des secrets par
   construction. Seuls les réglages sont enregistrés, côté outil. */

/** Plafond d'un appel à `crypto.getRandomValues` (spécification WebCrypto). */
export const CHUNK = 65536;

/** Bornes de l'interface : une clé, un sel ou un jeton, pas un fichier. */
export const MAX_BYTES = 65536;
export const MAX_COUNT = 64;
/** Budget total : de quoi produire plusieurs valeurs sans figer l'onglet. */
export const MAX_TOTAL = 1 << 20;

/** Au-delà, l'affichage est tronqué — la copie et le téléchargement, jamais. */
export const PREVIEW_CHARS = 4096;

export const FORMATS = ['hex', 'hexUpper', 'base64', 'base64url', 'base32', 'array'];

/** Nombre d'octets par ligne d'un tableau d'octets. */
const ARRAY_PER_LINE = 12;

/**
 * Entier borné, à partir d'une saisie réputée hostile.
 * Une valeur illisible (`'abc'`, `'__proto__'`, `null`) retombe sur `fallback` ;
 * `Infinity` et les débordements sont ramenés dans l'intervalle.
 */
export function clampInt(value, min, max, fallback) {
  const n = Number(value);
  const base = Number.isFinite(n) ? Math.round(n) : (Number.isFinite(fallback) ? fallback : min);
  return Math.min(max, Math.max(min, base));
}

/** Longueur d'une valeur, en octets. */
export const clampLength = (value, fallback = 32) => clampInt(value, 1, MAX_BYTES, fallback);

/**
 * Nombre de valeurs. Le budget total prime : demander soixante valeurs de
 * 64 Kio n'en produit qu'une poignée plutôt que de faire ramer l'onglet.
 */
export function clampCount(value, length, fallback = 1) {
  const len = clampLength(length);
  const budget = Math.max(1, Math.floor(MAX_TOTAL / len));
  return clampInt(value, 1, Math.min(MAX_COUNT, budget), fallback);
}

/** Remplissage par défaut : la seule source d'aléa de ce fichier. */
const fillRandom = (view) => { crypto.getRandomValues(view); return view; };

/**
 * `n` octets aléatoires, tirés par tranches d'au plus `CHUNK`.
 * `fill` n'existe que pour les tests : la production ne passe jamais autre
 * chose que `crypto.getRandomValues`.
 */
export function randomBytes(n, fill = fillRandom) {
  const len = clampInt(n, 0, MAX_BYTES, 0);
  const out = new Uint8Array(len);
  for (let off = 0; off < len; off += CHUNK) fill(out.subarray(off, Math.min(off + CHUNK, len)));
  return out;
}

/* ------------------------------ Mises en forme ---------------------------- */

const HEX = '0123456789abcdef';

export function toHex(bytes, upper = false) {
  let out = '';
  for (const b of bytes) out += HEX[b >> 4] + HEX[b & 15];
  return upper ? out.toUpperCase() : out;
}

/** Base64 standard (RFC 4648 §4), par tranches pour ne pas saturer la pile. */
export function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Variante URL (RFC 4648 §5), sans remplissage : utilisable dans un chemin. */
export const toBase64Url = (bytes) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Base32 (RFC 4648 §6), en majuscules et complétée à un multiple de 8. */
export function toBase32(bytes, pad = true) {
  let out = '', buf = 0, bits = 0;
  for (const b of bytes) {
    buf = (buf << 8) | b;
    bits += 8;
    while (bits >= 5) { out += B32[(buf >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(buf << (5 - bits)) & 31];
  if (pad) while (out.length % 8 !== 0) out += '=';
  return out;
}

/** Tableau d'octets, tel qu'il se colle dans du code. */
export function toArray(bytes) {
  if (bytes.length === 0) return '[]';
  const items = [...bytes].map((b) => `0x${HEX[b >> 4]}${HEX[b & 15]}`);
  if (items.length <= ARRAY_PER_LINE) return `[${items.join(', ')}]`;
  const lines = [];
  for (let i = 0; i < items.length; i += ARRAY_PER_LINE) {
    lines.push(`  ${items.slice(i, i + ARRAY_PER_LINE).join(', ')}`);
  }
  return `[\n${lines.join(',\n')}\n]`;
}

/**
 * Nom de format valide, à partir d'une valeur venue du `localStorage`.
 * Un nom inconnu — y compris `__proto__` ou `constructor` — retombe sur `hex` :
 * la mise en forme se fait par `switch`, jamais par indexation d'objet.
 */
export const normalizeFormat = (kind) => (FORMATS.includes(kind) ? kind : 'hex');

export function format(bytes, kind) {
  switch (normalizeFormat(kind)) {
    case 'hexUpper': return toHex(bytes, true);
    case 'base64': return toBase64(bytes);
    case 'base64url': return toBase64Url(bytes);
    case 'base32': return toBase32(bytes);
    case 'array': return toArray(bytes);
    default: return toHex(bytes);
  }
}

/* -------------------------------- Entropie -------------------------------- */

/** Un octet tiré uniformément vaut huit bits, ni plus ni moins. */
export const entropyBits = (length) => 8 * clampInt(length, 0, MAX_BYTES, 0);

/**
 * Verdict grossier, aux seuils du générateur de mots de passe : l'affichage
 * des deux outils dit la même chose des mêmes nombres.
 */
export function level(bits) {
  if (bits >= 100) return 'ok';
  if (bits >= 70) return 'warn';
  return 'danger';
}

/** Aperçu tronqué d'une valeur trop longue pour être rendue telle quelle. */
export function preview(text, max = PREVIEW_CHARS) {
  const s = String(text ?? '');
  return s.length <= max ? s : s.slice(0, max) + '…';
}
