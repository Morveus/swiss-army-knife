/* bcrypt : hachage de mot de passe à coût réglable (Provos & Mazières, 1999).

   Pourquoi une primitive écrite à la main ici, alors que la règle du dépôt est
   d'utiliser WebCrypto : WebCrypto ne propose aucune fonction de dérivation
   lente à coût réglable de cette famille — ni bcrypt, ni scrypt, ni Argon2.
   Seul PBKDF2 existe, et ce n'est pas ce que demandent les empreintes `$2b$`
   qu'on trouve dans un `/etc/shadow` ou une base d'utilisateurs. L'algorithme
   est donc réimplémenté, et vérifié contre les vecteurs publics d'OpenBSD et
   d'Openwall dans `test/bcrypt.test.js`.

   Le module est pur : pas de DOM, pas de `crypto` en dehors de `randomSalt()`,
   rien qui persiste. Il tourne aussi bien sous Node (pour les tests) que dans
   un Web Worker (pour ne pas figer l'onglet à coût 12).

   Découpage : Blowfish (chiffrement 64 bits, clé étendue), puis EksBlowfish
   (le key schedule répété 2^coût fois qui fait tout le coût de bcrypt), puis
   le format `$2b$NN$…` et son base64 maison. */

import { P_ORIG, S_ORIG } from './blowfish-constants.js';

/** Alphabet base64 propre à bcrypt : ni celui de RFC 4648, ni son ordre. */
export const B64 = './ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export const MIN_COST = 4;
/** Plafond du format : le coût tient sur deux chiffres et 2^31 tours saturent. */
export const MAX_COST = 31;
/** Plafond de ce qu'on accepte de *calculer* : au-delà, on refuse au lieu de
    lancer un calcul qui ne rendrait jamais la main. 2^20 tours, c'est déjà une
    poignée de minutes. */
export const MAX_RUN_COST = 20;
export const DEFAULT_COST = 12;
/** En dessous, l'empreinte n'a plus de valeur défensive en 2026. */
export const WEAK_COST_BELOW = 10;
/** bcrypt ne lit jamais au-delà : le reste du mot de passe est ignoré. */
export const MAX_PASSWORD_BYTES = 72;
export const SALT_BYTES = 16;
export const DIGEST_BYTES = 23;
/** Préfixes reconnus. `$2y$` est la variante PHP, `$2a$` l'historique : pour
    un mot de passe d'au plus 72 octets, les trois calculent la même chose. */
export const PREFIXES = ['$2a$', '$2b$', '$2y$'];
/** Une empreinte fait 60 caractères ; borne dure avant même de regarder. */
export const HASH_LENGTH = 60;

const MAGIC = Uint32Array.from([0x4f727068, 0x65616e42, 0x65686f6c, 0x64657253, 0x63727944, 0x6f756274]);
const encoder = new TextEncoder();

/* ---------------------------------------------------------------- Blowfish */

/** Le F de Blowfish : deux additions mod 2^32 et un ou-exclusif sur les
    quatre octets de `x`, chacun indexant une des quatre boîtes S. */
function f(S, x) {
  const a = S[(x >>> 24)];
  const b = S[0x100 + ((x >>> 16) & 0xff)];
  const c = S[0x200 + ((x >>> 8) & 0xff)];
  const d = S[0x300 + (x & 0xff)];
  return ((((a + b) >>> 0) ^ c) + d) >>> 0;
}

/** Chiffre le bloc de 64 bits `lr[off], lr[off + 1]`, sur place. */
function encipher(lr, off, P, S) {
  let l = lr[off] ^ P[0];
  let r = lr[off + 1];
  for (let i = 0; i < 16; i += 2) {
    r = (r ^ f(S, l) ^ P[i + 1]) >>> 0;
    l = (l ^ f(S, r) ^ P[i + 2]) >>> 0;
  }
  lr[off] = (r ^ P[17]) >>> 0;
  lr[off + 1] = l;
}

/** Lit quatre octets de `data` à partir de `off`, en boucle sur le tableau. */
function streamWord(data, off) {
  let word = 0;
  let o = off[0];
  for (let i = 0; i < 4; i++) {
    word = ((word << 8) | data[o]) >>> 0;
    o = (o + 1) % data.length;
  }
  off[0] = o;
  return word;
}

/** Key schedule de bcrypt : `key` étend l'état, `data` (le sel, ou des zéros)
    est mélangé au chaînage. C'est l'unique opération répétée 2^coût fois. */
function expandKey(P, S, data, key) {
  const koff = [0];
  for (let i = 0; i < 18; i++) P[i] = (P[i] ^ streamWord(key, koff)) >>> 0;

  const doff = [0];
  const lr = new Uint32Array(2);
  for (let i = 0; i < 18; i += 2) {
    lr[0] = (lr[0] ^ streamWord(data, doff)) >>> 0;
    lr[1] = (lr[1] ^ streamWord(data, doff)) >>> 0;
    encipher(lr, 0, P, S);
    P[i] = lr[0];
    P[i + 1] = lr[1];
  }
  for (let i = 0; i < 1024; i += 2) {
    lr[0] = (lr[0] ^ streamWord(data, doff)) >>> 0;
    lr[1] = (lr[1] ^ streamWord(data, doff)) >>> 0;
    encipher(lr, 0, P, S);
    S[i] = lr[0];
    S[i + 1] = lr[1];
  }
}

/* ------------------------------------------------------------------ format */

/** Encode `bytes` dans le base64 de bcrypt (pas de remplissage). */
export function encodeB64(bytes) {
  let out = '';
  let off = 0;
  const len = bytes.length;
  while (off < len) {
    let c1 = bytes[off++] & 0xff;
    out += B64[(c1 >> 2) & 0x3f];
    c1 = (c1 & 0x03) << 4;
    if (off >= len) { out += B64[c1 & 0x3f]; break; }
    let c2 = bytes[off++] & 0xff;
    c1 |= (c2 >> 4) & 0x0f;
    out += B64[c1 & 0x3f];
    c1 = (c2 & 0x0f) << 2;
    if (off >= len) { out += B64[c1 & 0x3f]; break; }
    c2 = bytes[off++] & 0xff;
    c1 |= (c2 >> 6) & 0x03;
    out += B64[c1 & 0x3f];
    out += B64[c2 & 0x3f];
  }
  return out;
}

/** Décode `str` vers exactement `maxLen` octets. Lève si un caractère sort de
    l'alphabet ou si la chaîne est trop courte : une empreinte tronquée est un
    refus, pas un octet de sel deviné. */
export function decodeB64(str, maxLen) {
  const out = [];
  let off = 0;
  const idx = (ch) => {
    const i = B64.indexOf(ch);
    if (i < 0) throw new Error('bcrypt.badChar');
    return i;
  };
  while (off < str.length - 1 && out.length < maxLen) {
    const c1 = idx(str[off++]);
    const c2 = idx(str[off++]);
    out.push(((c1 << 2) | ((c2 & 0x30) >> 4)) & 0xff);
    if (out.length >= maxLen || off >= str.length) break;
    const c3 = idx(str[off++]);
    out.push((((c2 & 0x0f) << 4) | ((c3 & 0x3c) >> 2)) & 0xff);
    if (out.length >= maxLen || off >= str.length) break;
    const c4 = idx(str[off++]);
    out.push((((c3 & 0x03) << 6) | c4) & 0xff);
  }
  if (out.length !== maxLen) throw new Error('bcrypt.tooShort');
  return Uint8Array.from(out);
}

/** Les octets de clé vus par bcrypt : UTF-8, tronqué à 72 octets, plus l'octet
    nul final que le key schedule fait tourner avec le reste. */
export function passwordBytes(password) {
  const raw = typeof password === 'string' ? encoder.encode(password) : Uint8Array.from(password);
  const kept = raw.subarray(0, MAX_PASSWORD_BYTES);
  const out = new Uint8Array(kept.length + 1);
  out.set(kept, 0);
  return out;                                        // le dernier octet vaut 0
}

/** Vrai si le mot de passe dépasse ce que bcrypt lit — le reste est ignoré,
    silencieusement, par toutes les implémentations. */
export function isTruncated(password) {
  const raw = typeof password === 'string' ? encoder.encode(password) : password;
  return raw.length > MAX_PASSWORD_BYTES;
}

/** Sel de 16 octets, tiré du générateur cryptographique de la plateforme. */
export function randomSalt() {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  return salt;
}

const COST_RE = /^\d{2}$/;

/** Lit une empreinte `$2[aby]$NN$…`. Toute entrée est réputée hostile : la
    longueur est bornée avant tout, la structure vérifiée caractère par
    caractère, et rien n'est construit dans un objet indexé par l'entrée. */
export function parseHash(hash) {
  if (typeof hash !== 'string') throw new Error('bcrypt.notAString');
  const s = hash.trim();
  if (s.length !== HASH_LENGTH) throw new Error('bcrypt.badLength');
  const prefix = s.slice(0, 4);
  if (!PREFIXES.includes(prefix)) throw new Error('bcrypt.badPrefix');
  const costStr = s.slice(4, 6);
  if (!COST_RE.test(costStr) || s[6] !== '$') throw new Error('bcrypt.badCost');
  const cost = Number(costStr);
  if (cost < MIN_COST || cost > MAX_COST) throw new Error('bcrypt.costRange');
  const saltB64 = s.slice(7, 29);
  const digestB64 = s.slice(29, 60);
  const salt = decodeB64(saltB64, SALT_BYTES);       // lève sur caractère hors alphabet
  const digest = decodeB64(digestB64, DIGEST_BYTES);
  return { prefix, cost, saltB64, digestB64, salt, digest };
}

/** Assemble l'empreinte canonique à partir de ses morceaux. */
export function formatHash(prefix, cost, salt, digest) {
  return `${prefix}${String(cost).padStart(2, '0')}$${encodeB64(salt)}${encodeB64(digest)}`;
}

/* ------------------------------------------------------------------- cœur */

/** Le calcul lui-même : EksBlowfish à `cost`, puis 64 chiffrements du texte
    « OrpheanBeholderScryDoubt ». `onProgress(fait, total)` est appelé au fil
    des tours pour que l'appelant puisse afficher une progression ; il n'a le
    droit de rien faire de long. */
export function rawHash(password, cost, salt, onProgress) {
  if (!Number.isInteger(cost) || cost < MIN_COST || cost > MAX_RUN_COST) throw new Error('bcrypt.costRange');
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_BYTES) throw new Error('bcrypt.badSalt');

  const key = passwordBytes(password);
  const P = P_ORIG.slice();
  const S = S_ORIG.slice();
  const zero = new Uint8Array(SALT_BYTES);           // « pas de sel » à ce tour

  expandKey(P, S, salt, key);
  const rounds = 2 ** cost;
  const step = Math.max(1, rounds >> 7);             // ~128 remontées au plus
  for (let i = 0; i < rounds; i++) {
    expandKey(P, S, zero, key);
    expandKey(P, S, zero, salt);
    if (onProgress && (i % step === step - 1)) onProgress(i + 1, rounds);
  }
  if (onProgress) onProgress(rounds, rounds);

  const cdata = MAGIC.slice();
  for (let i = 0; i < 64; i++) {
    for (let j = 0; j < 3; j++) encipher(cdata, j * 2, P, S);
  }

  const out = new Uint8Array(24);
  for (let i = 0; i < 6; i++) {
    out[i * 4] = (cdata[i] >>> 24) & 0xff;
    out[i * 4 + 1] = (cdata[i] >>> 16) & 0xff;
    out[i * 4 + 2] = (cdata[i] >>> 8) & 0xff;
    out[i * 4 + 3] = cdata[i] & 0xff;
  }
  return out.subarray(0, DIGEST_BYTES);              // 23 octets, pas 24
}

/** Hache `password` et rend l'empreinte complète. Sel tiré au sort si absent. */
export function hash(password, cost = DEFAULT_COST, salt = null, onProgress = null, prefix = '$2b$') {
  if (!PREFIXES.includes(prefix)) throw new Error('bcrypt.badPrefix');
  const s = salt ?? randomSalt();
  const digest = rawHash(password, cost, s, onProgress);
  return formatHash(prefix, cost, s, digest);
}

/** Comparaison à temps constant de deux tableaux d'octets de même longueur. */
function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Vérifie que `password` correspond à `hash`. Rend le verdict et le coût lu,
    pour que l'appelant puisse dire *pourquoi* c'est non. Lève si l'empreinte
    est malformée : ce n'est pas la même chose qu'un mot de passe faux. */
export function verify(password, hashStr, onProgress = null) {
  const parsed = parseHash(hashStr);
  if (parsed.cost > MAX_RUN_COST) throw new Error('bcrypt.costTooHigh');
  const digest = rawHash(password, parsed.cost, parsed.salt, onProgress);
  return { valid: equalBytes(digest, parsed.digest), cost: parsed.cost, prefix: parsed.prefix };
}
