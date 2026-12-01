/* Empreintes calculées en flux, et lecture des fichiers de sommes.

   Pourquoi réimplémenter ce que WebCrypto sait faire ? Parce que WebCrypto ne
   sait le faire qu'en un coup : `crypto.subtle.digest` prend le message
   entier, il n'existe aucune API d'empreinte incrémentale dans le navigateur.
   Vérifier un fichier de plusieurs gigaoctets sans le charger en mémoire
   demande un état que la plateforme n'expose pas — c'est le seul motif admis
   ici pour écrire une primitive à la main.

   Deux garde-fous en conséquence :

   - les constantes ne sont pas recopiées mais dérivées, en entiers exacts
     (`BigInt`), de leur définition : racines carrées et cubiques des premiers
     nombres premiers pour SHA-2, sinus pour MD5. Une faute de frappe dans une
     table de 80 mots de 64 bits ne se voit pas ; une racine cubique fausse,
     si ;
   - `test/file-verify.test.js` confronte chaque algorithme aux vecteurs
     officiels (RFC 1321, FIPS 180-4) *et*, morceau par morceau, à WebCrypto.

   MD5 et SHA-1 restent proposés parce que l'existant en est plein. Ils ne
   prouvent rien face à un adversaire : une collision MD5 se fabrique sur un
   ordinateur portable, et une collision SHA-1 a été publiée en 2017. */

export const ALGOS = Object.freeze(['MD5', 'SHA-1', 'SHA-256', 'SHA-384', 'SHA-512']);

/** Ceux qui ne résistent pas à un adversaire : l'interface doit le dire. */
export const WEAK_ALGOS = Object.freeze(['MD5', 'SHA-1']);

/** Longueur de l'empreinte en hexadécimal → algorithme. Sans ambiguïté : les
    cinq longueurs sont distinctes. */
export const HEX_LENGTHS = Object.freeze({
  __proto__: null, 32: 'MD5', 40: 'SHA-1', 64: 'SHA-256', 96: 'SHA-384', 128: 'SHA-512',
});

export const isAlgo = (a) => ALGOS.includes(a);
export const isWeak = (a) => WEAK_ALGOS.includes(a);

/* -------------------------------------------------------- les constantes */

/** Racine n-ième entière par tours de Newton bornés : `floor(x ** (1/n))`. */
function iroot(x, n) {
  if (x < 2n) return x;
  const nn = BigInt(n);
  let g = 1n << (BigInt(x.toString(2).length) / nn + 1n);
  for (let i = 0; i < 500; i++) {
    const next = ((nn - 1n) * g + x / g ** (nn - 1n)) / nn;
    if (next >= g) break;
    g = next;
  }
  return g;
}

/** Les `count` premiers nombres premiers, par divisions d'essai bornées. */
function primes(count) {
  const out = [];
  for (let n = 2; out.length < count; n++) {
    let prime = true;
    for (const p of out) { if (p * p > n) break; if (n % p === 0) { prime = false; break; } }
    if (prime) out.push(n);
  }
  return out;
}

/** Les `bits` premiers bits de la partie fractionnaire de `p ** (1/root)`,
    en entier exact : `floor(frac * 2 ** bits)`. */
function fracRoot(p, root, bits) {
  const shifted = BigInt(p) << BigInt(bits * root);
  return iroot(shifted, root) & ((1n << BigInt(bits)) - 1n);
}

const P80 = primes(80);
const lo32 = (b) => Number(b & 0xffffffffn);
const hi32 = (b) => Number((b >> 32n) & 0xffffffffn);

/* SHA-256 : K = racines cubiques des 64 premiers premiers, H = racines
   carrées des 8 premiers, sur 32 bits (FIPS 180-4, §4.2.2 et §5.3.3). */
const K256 = Uint32Array.from(P80.slice(0, 64), (p) => lo32(fracRoot(p, 3, 32)));
const H256 = Uint32Array.from(P80.slice(0, 8), (p) => lo32(fracRoot(p, 2, 32)));

/* SHA-512 : les mêmes racines sur 64 bits, rangées en couples (haut, bas). */
const pairs = (list, root) => {
  const out = new Uint32Array(list.length * 2);
  list.forEach((p, i) => { const v = fracRoot(p, root, 64); out[i * 2] = hi32(v); out[i * 2 + 1] = lo32(v); });
  return out;
};
const K512 = pairs(P80, 3);
const H512 = pairs(P80.slice(0, 8), 2);
/* SHA-384 : racines carrées du 9ᵉ au 16ᵉ premier (FIPS 180-4, §5.3.4). */
const H384 = pairs(P80.slice(8, 16), 2);

/* MD5 : K[i] = floor(|sin(i + 1)| * 2 ** 32), et la table des décalages
   (RFC 1321, §3.4). */
const K_MD5 = Uint32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296));
const S_MD5 = Uint8Array.from([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21]);

/* ------------------------------------------------------- les compressions */

const rotl32 = (x, n) => (x << n) | (x >>> (32 - n));
const rotr32 = (x, n) => (x >>> n) | (x << (32 - n));

function md5Block(H, view, off) {
  let A = H[0], B = H[1], C = H[2], D = H[3];
  const M = new Uint32Array(16);
  for (let i = 0; i < 16; i++) M[i] = view.getUint32(off + i * 4, true);
  for (let i = 0; i < 64; i++) {
    let F, g;
    if (i < 16) { F = (B & C) | (~B & D); g = i; }
    else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
    else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
    else { F = C ^ (B | ~D); g = (7 * i) % 16; }
    F = (F + A + K_MD5[i] + M[g]) | 0;
    A = D; D = C; C = B;
    B = (B + rotl32(F, S_MD5[i])) | 0;
  }
  H[0] = (H[0] + A) | 0; H[1] = (H[1] + B) | 0; H[2] = (H[2] + C) | 0; H[3] = (H[3] + D) | 0;
}

function sha1Block(H, view, off) {
  const W = new Uint32Array(80);
  for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
  for (let i = 16; i < 80; i++) W[i] = rotl32(W[i - 3] ^ W[i - 8] ^ W[i - 14] ^ W[i - 16], 1);
  let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4];
  for (let i = 0; i < 80; i++) {
    let f, k;
    if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
    else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
    else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
    else { f = b ^ c ^ d; k = 0xca62c1d6; }
    const tmp = (rotl32(a, 5) + f + e + k + W[i]) | 0;
    e = d; d = c; c = rotl32(b, 30); b = a; a = tmp;
  }
  H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0;
  H[3] = (H[3] + d) | 0; H[4] = (H[4] + e) | 0;
}

function sha256Block(H, view, off) {
  const W = new Uint32Array(64);
  for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
  for (let i = 16; i < 64; i++) {
    const s0 = rotr32(W[i - 15], 7) ^ rotr32(W[i - 15], 18) ^ (W[i - 15] >>> 3);
    const s1 = rotr32(W[i - 2], 17) ^ rotr32(W[i - 2], 19) ^ (W[i - 2] >>> 10);
    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
  }
  let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], hh = H[7];
  for (let i = 0; i < 64; i++) {
    const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
    const ch = (e & f) ^ (~e & g);
    const t1 = (hh + S1 + ch + K256[i] + W[i]) | 0;
    const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0 + maj) | 0;
    hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
  H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + hh) | 0;
}

/* SHA-512 (et SHA-384) en couples de mots de 32 bits : les opérateurs binaires
   de JavaScript s'arrêtent à 32 bits, et passer par `BigInt` coûterait un
   ordre de grandeur sur un fichier d'un gigaoctet. `H` porte donc 16 mots :
   haut, bas, haut, bas… Aucune des rotations utilisées ne vaut exactement 32,
   ce que `<<` traiterait comme un décalage nul. */

const rotrHi = (xh, xl, n) => (n < 32 ? (xh >>> n) | (xl << (32 - n)) : (xl >>> (n - 32)) | (xh << (64 - n)));
const rotrLo = (xh, xl, n) => (n < 32 ? (xl >>> n) | (xh << (32 - n)) : (xh >>> (n - 32)) | (xl << (64 - n)));
const shrHi = (xh, _xl, n) => xh >>> n;                     // n < 32 dans les deux usages
const shrLo = (xh, xl, n) => (xl >>> n) | (xh << (32 - n));

function sha512Block(H, view, off) {
  const W = new Uint32Array(160);
  for (let i = 0; i < 16; i++) {
    W[i * 2] = view.getUint32(off + i * 8, false);
    W[i * 2 + 1] = view.getUint32(off + i * 8 + 4, false);
  }
  for (let i = 16; i < 80; i++) {
    const a15h = W[(i - 15) * 2], a15l = W[(i - 15) * 2 + 1];
    const s0h = rotrHi(a15h, a15l, 1) ^ rotrHi(a15h, a15l, 8) ^ shrHi(a15h, a15l, 7);
    const s0l = rotrLo(a15h, a15l, 1) ^ rotrLo(a15h, a15l, 8) ^ shrLo(a15h, a15l, 7);
    const a2h = W[(i - 2) * 2], a2l = W[(i - 2) * 2 + 1];
    const s1h = rotrHi(a2h, a2l, 19) ^ rotrHi(a2h, a2l, 61) ^ shrHi(a2h, a2l, 6);
    const s1l = rotrLo(a2h, a2l, 19) ^ rotrLo(a2h, a2l, 61) ^ shrLo(a2h, a2l, 6);
    const lo = (W[(i - 16) * 2 + 1] >>> 0) + (s0l >>> 0) + (W[(i - 7) * 2 + 1] >>> 0) + (s1l >>> 0);
    const hi = (W[(i - 16) * 2] >>> 0) + (s0h >>> 0) + (W[(i - 7) * 2] >>> 0) + (s1h >>> 0) + Math.floor(lo / 4294967296);
    W[i * 2] = hi >>> 0; W[i * 2 + 1] = lo >>> 0;
  }
  let ah = H[0], al = H[1], bh = H[2], bl = H[3], ch = H[4], cl = H[5], dh = H[6], dl = H[7];
  let eh = H[8], el = H[9], fh = H[10], fl = H[11], gh = H[12], gl = H[13], hh = H[14], hl = H[15];
  for (let i = 0; i < 80; i++) {
    const S1h = rotrHi(eh, el, 14) ^ rotrHi(eh, el, 18) ^ rotrHi(eh, el, 41);
    const S1l = rotrLo(eh, el, 14) ^ rotrLo(eh, el, 18) ^ rotrLo(eh, el, 41);
    const chh = (eh & fh) ^ (~eh & gh);
    const chl = (el & fl) ^ (~el & gl);
    let lo = (hl >>> 0) + (S1l >>> 0) + (chl >>> 0) + (K512[i * 2 + 1] >>> 0) + (W[i * 2 + 1] >>> 0);
    let hi = (hh >>> 0) + (S1h >>> 0) + (chh >>> 0) + (K512[i * 2] >>> 0) + (W[i * 2] >>> 0) + Math.floor(lo / 4294967296);
    const t1h = hi >>> 0, t1l = lo >>> 0;
    const S0h = rotrHi(ah, al, 28) ^ rotrHi(ah, al, 34) ^ rotrHi(ah, al, 39);
    const S0l = rotrLo(ah, al, 28) ^ rotrLo(ah, al, 34) ^ rotrLo(ah, al, 39);
    const majh = (ah & bh) ^ (ah & ch) ^ (bh & ch);
    const majl = (al & bl) ^ (al & cl) ^ (bl & cl);
    lo = (S0l >>> 0) + (majl >>> 0);
    hi = (S0h >>> 0) + (majh >>> 0) + Math.floor(lo / 4294967296);
    const t2h = hi >>> 0, t2l = lo >>> 0;
    hh = gh; hl = gl; gh = fh; gl = fl; fh = eh; fl = el;
    lo = (dl >>> 0) + (t1l >>> 0);
    hi = (dh >>> 0) + (t1h >>> 0) + Math.floor(lo / 4294967296);
    eh = hi >>> 0; el = lo >>> 0;
    dh = ch; dl = cl; ch = bh; cl = bl; bh = ah; bl = al;
    lo = (t1l >>> 0) + (t2l >>> 0);
    hi = (t1h >>> 0) + (t2h >>> 0) + Math.floor(lo / 4294967296);
    ah = hi >>> 0; al = lo >>> 0;
  }
  const add = (i, xh, xl) => {
    const lo = (H[i + 1] >>> 0) + (xl >>> 0);
    const hi = (H[i] >>> 0) + (xh >>> 0) + Math.floor(lo / 4294967296);
    H[i] = hi >>> 0; H[i + 1] = lo >>> 0;
  };
  add(0, ah, al); add(2, bh, bl); add(4, ch, cl); add(6, dh, dl);
  add(8, eh, el); add(10, fh, fl); add(12, gh, gl); add(14, hh, hl);
}

/* --------------------------------------------------------- l'état en flux */

const SPECS = {
  __proto__: null,
  'MD5': { block: 64, out: 16, little: true, init: () => Uint32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476), compress: md5Block },
  'SHA-1': { block: 64, out: 20, little: false, init: () => Uint32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0), compress: sha1Block },
  'SHA-256': { block: 64, out: 32, little: false, init: () => H256.slice(), compress: sha256Block },
  'SHA-384': { block: 128, out: 48, little: false, init: () => H384.slice(), compress: sha512Block },
  'SHA-512': { block: 128, out: 64, little: false, init: () => H512.slice(), compress: sha512Block },
};

/**
 * Empreinte incrémentale : `update()` autant de fois qu'il y a de morceaux,
 * puis `digest()` une seule fois. Le découpage n'a aucune influence sur le
 * résultat, c'est tout l'intérêt.
 * @param {string} algo un des {@link ALGOS}
 */
export function createDigest(algo) {
  const spec = isAlgo(algo) ? SPECS[algo] : null;
  if (!spec) throw new TypeError(`algorithme inconnu : ${String(algo)}`);
  const H = spec.init();
  const buf = new Uint8Array(spec.block);
  const bufView = new DataView(buf.buffer);
  let held = 0;              // octets en attente dans `buf`
  let total = 0;             // octets absorbés au total
  let closed = false;

  const eat = (bytes) => {
    let i = 0;
    if (held > 0) {
      const need = Math.min(spec.block - held, bytes.length);
      buf.set(bytes.subarray(0, need), held);
      held += need; i = need;
      if (held < spec.block) return;
      spec.compress(H, bufView, 0);
      held = 0;
    }
    if (i < bytes.length) {
      /* Une vue à l'octet près : `bytes` peut être une tranche non alignée
         d'un plus grand tampon, ce que `DataView` accepte et `Uint32Array`
         non. */
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (; i + spec.block <= bytes.length; i += spec.block) spec.compress(H, view, i);
      if (i < bytes.length) { buf.set(bytes.subarray(i)); held = bytes.length - i; }
    }
  };

  return {
    algo,
    /** @param {Uint8Array} bytes un morceau, de taille quelconque */
    update(bytes) {
      if (closed) throw new TypeError('empreinte déjà close');
      if (!(bytes instanceof Uint8Array)) throw new TypeError('update attend un Uint8Array');
      if (bytes.length === 0) return this;
      total += bytes.length;
      eat(bytes);
      return this;
    },
    /** @returns {Uint8Array} l'empreinte, une fois pour toutes. */
    digest() {
      if (closed) throw new TypeError('empreinte déjà close');
      closed = true;
      const lenField = spec.block === 128 ? 16 : 8;
      const padLen = (spec.block - ((total + lenField) % spec.block)) || spec.block;
      const tail = new Uint8Array(padLen + lenField);
      tail[0] = 0x80;
      const tv = new DataView(tail.buffer);
      const bits = total * 8;
      const bitsLo = bits >>> 0;
      const bitsHi = Math.floor(bits / 4294967296);
      if (spec.little) { tv.setUint32(padLen, bitsLo, true); tv.setUint32(padLen + 4, bitsHi, true); }
      else { tv.setUint32(tail.length - 8, bitsHi, false); tv.setUint32(tail.length - 4, bitsLo, false); }
      eat(tail);
      const out = new Uint8Array(spec.out);
      const ov = new DataView(out.buffer);
      for (let i = 0; i * 4 < spec.out; i++) ov.setUint32(i * 4, H[i], spec.little);
      return out;
    },
  };
}

export const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Empreinte d'un contenu déjà en mémoire — le cas simple, pour les petites
    entrées et pour les tests. */
export function digestBytes(algo, bytes) {
  return toHex(createDigest(algo).update(bytes).digest());
}

/* --------------------------------------------------- l'empreinte annoncée */

/** Ce qu'on accepte de lire d'un coup : au-delà, ce n'est plus une empreinte
    collée, c'est un fichier qu'on refuse poliment. */
export const MAX_PASTE = 4 * 1024 * 1024;
/** Une ligne de somme plus longue que ça est malformée par construction. */
export const MAX_LINE = 4096;
/** Nombre de lignes lues dans un fichier de sommes. Une borne dure : le
    parseur est linéaire, sans récursion, et s'arrête là. */
export const MAX_ENTRIES = 20000;

const HEX_ONLY = /^[0-9a-f]+$/;

/** Étiquettes d'algorithme du format BSD (`SHA256 (fichier) = …`). */
const BSD_TAGS = new Map([
  ['MD5', 'MD5'], ['SHA1', 'SHA-1'], ['SHA-1', 'SHA-1'],
  ['SHA256', 'SHA-256'], ['SHA-256', 'SHA-256'],
  ['SHA384', 'SHA-384'], ['SHA-384', 'SHA-384'],
  ['SHA512', 'SHA-512'], ['SHA-512', 'SHA-512'],
]);

/** Algorithme déduit de la longueur, ou `null` si aucune ne correspond. */
export function algoFromHex(hex) {
  const n = typeof hex === 'string' ? hex.length : -1;
  return Object.hasOwn(HEX_LENGTHS, n) ? HEX_LENGTHS[n] : null;
}

/** Nom de fichier annoncé par une ligne de sommes : on le nettoie de ce qui
    n'a de sens que pour un shell, et on le borne. Il ne sert qu'à être
    comparé et affiché — jamais à construire un chemin, une URL ou un lien. */
function cleanName(raw) {
  const name = String(raw).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 512);
  return name.startsWith('./') ? name.slice(2) : name;
}

/**
 * Lit une ligne au format d'un fichier de sommes.
 * Accepte `sha256sum` (`<hex>  nom`, `<hex> *nom`), la forme étiquetée BSD
 * (`SHA256 (nom) = <hex>`) et l'empreinte seule.
 * @returns {{hex: string, algo: string|null, name: string, binary: boolean}|null}
 */
export function parseChecksumLine(line) {
  if (typeof line !== 'string' || line.length > MAX_LINE) return null;
  const text = line.replace(/^\uFEFF/, '').trim();
  if (text === '' || text.startsWith('#') || text.startsWith(';')) return null;

  const bsd = /^([A-Za-z0-9-]{3,8})\s*\((.{1,512}?)\)\s*=\s*([0-9a-fA-F]+)$/.exec(text);
  if (bsd) {
    const tagged = BSD_TAGS.get(bsd[1].toUpperCase()) || null;
    const hex = bsd[3].toLowerCase();
    const byLength = algoFromHex(hex);
    /* L'étiquette et la longueur doivent dire la même chose : une ligne
       `SHA256 (x) = <40 chiffres>` est cassée, pas interprétable. */
    if (!byLength || (tagged && tagged !== byLength)) return null;
    return { hex, algo: byLength, name: cleanName(bsd[2]), binary: false };
  }

  const gnu = /^([0-9a-fA-F]{32,128})(?:[ \t]+([ *?^])?(.*))?$/.exec(text);
  if (!gnu) return null;
  const hex = gnu[1].toLowerCase();
  const algo = algoFromHex(hex);
  if (!algo) return null;
  return { hex, algo, name: cleanName(gnu[3] ?? ''), binary: gnu[2] === '*' };
}

/**
 * Ce que l'utilisateur a collé dans le champ « empreinte annoncée » :
 * une empreinte nue, éventuellement coupée par des espaces ou des deux-points,
 * ou bien une ligne complète de `sha256sum` dont on extrait aussi le nom.
 * @returns {{hex: string, algo: string|null, name: string}|null}
 */
export function parseExpected(input) {
  if (typeof input !== 'string') return null;
  const text = input.slice(0, MAX_PASTE);

  /* La première ligne qui porte quelque chose : coller une ligne de
     `sha256sum` suivie d'un retour chariot ne doit rien changer. */
  const lines = text.split(/\r?\n/, 64);
  const line = lines.find((l) => l.trim() !== '');
  if (line === undefined) return null;

  const parsed = parseChecksumLine(line);
  if (parsed) return { hex: parsed.hex, algo: parsed.algo, name: parsed.name };

  /* Sinon : une empreinte recopiée à la main, coupée par des espaces, des
     deux-points ou des tirets — les trois façons dont un éditeur l'affiche. */
  const bare = line.slice(0, MAX_LINE).replace(/[\s:-]+/g, '').toLowerCase();
  if (!HEX_ONLY.test(bare)) return null;
  const algo = algoFromHex(bare);
  return algo ? { hex: bare, algo, name: '' } : null;
}

/**
 * Lit un fichier de sommes entier. Linéaire, borné en taille comme en nombre
 * de lignes, sans récursion : un fichier hostile fait rendre un refus, pas un
 * onglet figé.
 * @returns {{entries: Array, errors: Array<{line: number, reason: string}>, truncated: boolean}}
 */
export function parseChecksumFile(input) {
  const out = { entries: [], errors: [], truncated: false };
  if (typeof input !== 'string') return out;
  const text = input.length > MAX_PASTE ? (out.truncated = true, input.slice(0, MAX_PASTE)) : input;

  let n = 0;
  for (const raw of text.split(/\r?\n/)) {
    n++;
    if (out.entries.length + out.errors.length >= MAX_ENTRIES) { out.truncated = true; break; }
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    const parsed = parseChecksumLine(raw);
    if (!parsed) { out.errors.push({ line: n, reason: 'badFormat' }); continue; }
    if (parsed.name === '') { out.errors.push({ line: n, reason: 'noName' }); continue; }
    out.entries.push({ ...parsed, line: n });
  }
  return out;
}

/**
 * Comparaison de deux empreintes : insensible à la casse et aux espaces, et
 * binaire. Le temps de comparaison ne dépend pas du contenu — inutile ici,
 * mais rien ne coûte à ne pas prendre l'habitude inverse.
 */
export function sameDigest(a, b) {
  const norm = (x) => (typeof x === 'string' ? x.slice(0, MAX_LINE).replace(/[\s:-]+/g, '').toLowerCase() : '');
  const x = norm(a), y = norm(b);
  if (x === '' || y === '' || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/**
 * Confronte un lot de fichiers calculés à un fichier de sommes.
 * Les noms sont des clés venues d'une entrée hostile : elles vivent dans une
 * `Map`, jamais dans un objet — `__proto__` n'y est qu'une chaîne parmi
 * d'autres.
 * @param {Array<{name: string, hex: string}>} computed
 * @param {Array<{name: string, hex: string}>} expected
 */
export function matchChecksums(computed, expected) {
  const byName = new Map();
  for (const f of Array.isArray(computed) ? computed : []) {
    if (f && typeof f.name === 'string') byName.set(cleanName(f.name), f);
  }
  const rows = [];
  const used = new Set();
  for (const e of Array.isArray(expected) ? expected : []) {
    const name = cleanName(e?.name ?? '');
    const file = byName.get(name);
    if (!file) { rows.push({ name, status: 'missing', expected: e?.hex ?? '' }); continue; }
    used.add(name);
    rows.push({
      name,
      status: sameDigest(file.hex, e.hex) ? 'match' : 'mismatch',
      expected: e.hex,
      actual: file.hex,
    });
  }
  for (const [name] of byName) if (!used.has(name)) rows.push({ name, status: 'extra' });
  const count = (s) => rows.filter((r) => r.status === s).length;
  return {
    rows,
    ok: rows.length > 0 && count('mismatch') === 0 && count('missing') === 0,
    matched: count('match'),
    mismatched: count('mismatch'),
    missing: count('missing'),
    extra: count('extra'),
  };
}

/* -------------------------------------------------------- lecture en flux */

/** Taille d'un morceau : assez grande pour que le coût par tour soit
    négligeable, assez petite pour ne jamais tenir un gigaoctet en mémoire ni
    bloquer l'onglet plus de quelques dizaines de millisecondes. */
export const CHUNK = 4 * 1024 * 1024;

/**
 * Empreinte d'un `Blob` (donc d'un `File`) lu morceau par morceau : à aucun
 * moment le fichier entier n'est en mémoire.
 * @param {string} algo
 * @param {Blob} blob
 * @param {{chunkSize?: number, onProgress?: (done: number, total: number) => void,
 *          shouldStop?: () => boolean}} [opts]
 * @returns {Promise<string>} l'empreinte, en hexadécimal minuscule
 */
export async function hashBlob(algo, blob, opts = {}) {
  const chunkSize = Math.max(64 * 1024, Math.min(64 * 1024 * 1024, opts.chunkSize || CHUNK));
  const state = createDigest(algo);
  const total = blob.size;
  let done = 0;
  opts.onProgress?.(0, total);
  while (done < total) {
    if (opts.shouldStop?.()) throw new DOMException('lecture abandonnée', 'AbortError');
    const end = Math.min(done + chunkSize, total);
    const part = new Uint8Array(await blob.slice(done, end).arrayBuffer());
    state.update(part);
    done = end;
    opts.onProgress?.(done, total);
  }
  return toHex(state.digest());
}
