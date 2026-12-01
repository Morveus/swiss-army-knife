/**
 * Paires de clés asymétriques : tout ce qui se calcule sans le DOM.
 *
 * La génération elle-même appartient à `crypto.subtle.generateKey` — rien
 * n'est réimplémenté ici. Ce module tient le reste : le choix de paramètres
 * (et le refus de ceux qui sont faibles), l'habillage PEM, la lecture bornée
 * d'un DER pour dire ce qu'une clé collée contient, la description d'un JWK et
 * l'empreinte RFC 7638.
 *
 * Ce qui entre est réputé hostile. Trois défenses, donc :
 *
 * - une borne de taille (`MAX_INPUT`) avant tout décodage ;
 * - un lecteur DER **sans récursion**, à compteur d'itérations borné
 *   (`MAX_TLV`), qui refuse une longueur qui déborde du tampon plutôt que de
 *   lire au-delà ;
 * - aucune construction d'objet par `Object.assign` ni par étalement sur une
 *   valeur analysée : `parseJwk` recopie clé par clé dans un objet neuf et
 *   laisse tomber `__proto__`, `constructor` et `prototype`.
 *
 * Aucune valeur secrète n'est journalisée, et rien ici n'écrit nulle part :
 * les clés privées vivent dans la pile de l'appelant, pas dans ce module.
 */

import { b64ToBytes, bytesToB64, bytesToHex } from './codec.js';
import { t } from '../i18n.js';

/* ------------------------------- Paramètres ------------------------------- */

/** Aucune taille sous 2048 bits, aucune courbe non standard : c'est le contrat. */
export const RSA_SIZES = [2048, 3072, 4096];
export const CURVES = ['P-256', 'P-384', 'P-521'];
export const RSA_ALGOS = ['RSASSA-PKCS1-v1_5', 'RSA-PSS', 'RSA-OAEP'];
export const EC_ALGOS = ['ECDSA', 'ECDH'];
export const HASHES = ['SHA-256', 'SHA-384', 'SHA-512'];

/** Taille maximale d'un texte collé (PEM ou JWK), en caractères. */
export const MAX_INPUT = 100_000;

/** Nombre maximal d'éléments TLV lus dans un DER avant abandon. */
export const MAX_TLV = 64;

const RSA_USAGES = {
  'RSASSA-PKCS1-v1_5': ['sign', 'verify'],
  'RSA-PSS': ['sign', 'verify'],
  'RSA-OAEP': ['encrypt', 'decrypt'],
};
const EC_USAGES = { ECDSA: ['sign', 'verify'], ECDH: ['deriveKey', 'deriveBits'] };

/** Exposant public 65537, en gros-boutiste, comme l'attend WebCrypto. */
const E65537 = () => new Uint8Array([0x01, 0x00, 0x01]);

/**
 * Traduit un choix d'interface en arguments de `generateKey`.
 * Lève si le paramètre demandé sort de la liste blanche : un « RSA 1024 »
 * arrivé par un `localStorage` trafiqué n'a pas à être généré.
 */
export function generateParams({ kind, algo, bits, curve, hash } = {}) {
  if (kind === 'RSA') {
    if (!RSA_ALGOS.includes(algo)) throw new Error(t('keypair.errAlgo', { algo: String(algo) }));
    if (!RSA_SIZES.includes(Number(bits))) throw new Error(t('keypair.errBits', { bits: String(bits) }));
    if (!HASHES.includes(hash)) throw new Error(t('keypair.errHash', { hash: String(hash) }));
    return {
      algorithm: { name: algo, modulusLength: Number(bits), publicExponent: E65537(), hash },
      usages: RSA_USAGES[algo],
    };
  }
  if (kind === 'EC') {
    if (!EC_ALGOS.includes(algo)) throw new Error(t('keypair.errAlgo', { algo: String(algo) }));
    if (!CURVES.includes(curve)) throw new Error(t('keypair.errCurve', { curve: String(curve) }));
    return { algorithm: { name: algo, namedCurve: curve }, usages: EC_USAGES[algo] };
  }
  throw new Error(t('keypair.errKind', { kind: String(kind) }));
}

/* ---------------------------------- PEM ---------------------------------- */

export const PUBLIC_LABEL = 'PUBLIC KEY';
export const PRIVATE_LABEL = 'PRIVATE KEY';

/** Les seules étiquettes que WebCrypto sait relire : SPKI et PKCS#8. */
export const PEM_LABELS = [PUBLIC_LABEL, PRIVATE_LABEL];

/** Étiquettes reconnues mais hors de portée : le message doit le dire, pas mentir. */
const KNOWN_UNSUPPORTED = [
  'RSA PRIVATE KEY',          // PKCS#1
  'RSA PUBLIC KEY',           // PKCS#1
  'EC PRIVATE KEY',           // SEC1
  'ENCRYPTED PRIVATE KEY',    // PKCS#8 chiffré
  'CERTIFICATE',
  'CERTIFICATE REQUEST',
  'OPENSSH PRIVATE KEY',
];

/** Habillage PEM : base64 standard replié à 64 colonnes. */
export function toPem(label, bytes) {
  if (!PEM_LABELS.includes(label)) throw new Error(t('keypair.errLabel', { label: String(label) }));
  const b64 = bytesToB64(bytes);
  const lines = [];
  for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64));
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

const BLOCK = /-----BEGIN ([A-Z][A-Z0-9 ]{0,40})-----([\s\S]*?)-----END \1-----/;

/**
 * Lit le premier bloc PEM d'un texte. Rend `{ label, bytes }`.
 * Refuse proprement : trop long, pas de bloc, étiquette hors sujet, base64
 * invalide. Aucune de ces issues ne lève autre chose qu'une `Error` traduite.
 */
export function parsePem(text) {
  const src = String(text ?? '');
  if (src.length > MAX_INPUT) throw new Error(t('keypair.errTooLarge', { max: MAX_INPUT }));
  const m = BLOCK.exec(src);
  if (!m) throw new Error(t('keypair.errNoPem'));
  const label = m[1].trim();
  if (!PEM_LABELS.includes(label)) {
    throw new Error(KNOWN_UNSUPPORTED.includes(label)
      ? t('keypair.errPemUnsupported', { label })
      : t('keypair.errPemLabel', { label }));
  }
  const body = m[2].replace(/[^A-Za-z0-9+/=]/g, '');
  if (!body) throw new Error(t('keypair.errPemEmpty'));
  let bytes;
  try { bytes = b64ToBytes(body); }
  catch { throw new Error(t('keypair.errPemBase64')); }
  if (!bytes.length) throw new Error(t('keypair.errPemEmpty'));
  return { label, bytes };
}

/** `true` si le texte ressemble à un PEM plutôt qu'à un JWK. */
export const looksLikePem = (text) => /-----BEGIN /.test(String(text ?? ''));

/* ---------------------------------- DER ---------------------------------- */

const TAG_SEQUENCE = 0x30;
const TAG_INTEGER = 0x02;
const TAG_OID = 0x06;

/**
 * Lit un élément TLV à `offset`, sans jamais déborder de `limit`.
 * Longueurs longues bornées à quatre octets : au-delà, le tampon ne peut de
 * toute façon pas contenir le contenu annoncé.
 */
export function readTlv(bytes, offset, limit = bytes.length) {
  if (offset + 2 > limit) throw new Error(t('keypair.errDer'));
  const tag = bytes[offset];
  let len = bytes[offset + 1];
  let start = offset + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || start + n > limit) throw new Error(t('keypair.errDer'));
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + bytes[start + i];
    start += n;
  }
  const end = start + len;
  if (end > limit) throw new Error(t('keypair.errDer'));
  return { tag, start, end };
}

/** Décode un OID en notation pointée. Les arcs sont bornés, la boucle aussi. */
export function decodeOid(bytes, start = 0, end = bytes.length) {
  if (end <= start) throw new Error(t('keypair.errDer'));
  const first = bytes[start];
  const arcs = [Math.min(2, Math.floor(first / 40)), first % 40];
  if (first >= 80) arcs[1] = first - 80;
  let value = 0;
  let steps = 0;
  for (let i = start + 1; i < end; i++) {
    if (++steps > 512) throw new Error(t('keypair.errDer'));
    value = value * 128 + (bytes[i] & 0x7f);
    if (!Number.isSafeInteger(value)) throw new Error(t('keypair.errDer'));
    if (!(bytes[i] & 0x80)) { arcs.push(value); value = 0; }
  }
  return arcs.join('.');
}

export const OID = {
  rsaEncryption: '1.2.840.113549.1.1.1',
  rsaesOaep: '1.2.840.113549.1.1.7',
  rsassaPss: '1.2.840.113549.1.1.10',
  ecPublicKey: '1.2.840.10045.2.1',
  ed25519: '1.3.101.112',
  x25519: '1.3.101.110',
};

const CURVE_BY_OID = new Map([
  ['1.2.840.10045.3.1.7', 'P-256'],
  ['1.3.132.0.34', 'P-384'],
  ['1.3.132.0.35', 'P-521'],
]);

const RSA_NAME_BY_OID = new Map([
  [OID.rsaEncryption, 'RSASSA-PKCS1-v1_5'],
  [OID.rsassaPss, 'RSA-PSS'],
  [OID.rsaesOaep, 'RSA-OAEP'],
]);

/**
 * Ce que dit l'en-tête d'un SPKI ou d'un PKCS#8 : famille, courbe, et
 * l'algorithme sous lequel WebCrypto acceptera de réimporter la clé.
 * Lecture itérative, jamais récursive, à nombre d'éléments borné.
 */
export function readKeyInfo(label, bytes) {
  const isPrivate = label === PRIVATE_LABEL;
  if (bytes.length > MAX_INPUT) throw new Error(t('keypair.errTooLarge', { max: MAX_INPUT }));
  let seen = 0;
  const step = (fn) => { if (++seen > MAX_TLV) throw new Error(t('keypair.errDer')); return fn(); };

  const outer = step(() => readTlv(bytes, 0));
  if (outer.tag !== TAG_SEQUENCE) throw new Error(t('keypair.errDer'));

  let cursor = outer.start;
  if (isPrivate) {
    const version = step(() => readTlv(bytes, cursor, outer.end));
    if (version.tag !== TAG_INTEGER) throw new Error(t('keypair.errDer'));
    cursor = version.end;
  }
  const alg = step(() => readTlv(bytes, cursor, outer.end));
  if (alg.tag !== TAG_SEQUENCE) throw new Error(t('keypair.errDer'));

  const oidTlv = step(() => readTlv(bytes, alg.start, alg.end));
  if (oidTlv.tag !== TAG_OID) throw new Error(t('keypair.errDer'));
  const oid = decodeOid(bytes, oidTlv.start, oidTlv.end);

  let paramOid = null;
  if (oidTlv.end < alg.end) {
    const param = step(() => readTlv(bytes, oidTlv.end, alg.end));
    if (param.tag === TAG_OID) paramOid = decodeOid(bytes, param.start, param.end);
  }

  if (RSA_NAME_BY_OID.has(oid)) {
    return { format: isPrivate ? 'pkcs8' : 'spki', isPrivate, kty: 'RSA', oid, algorithm: RSA_NAME_BY_OID.get(oid) };
  }
  if (oid === OID.ecPublicKey) {
    const curve = CURVE_BY_OID.get(paramOid);
    if (!curve) throw new Error(t('keypair.errCurveOid', { oid: String(paramOid) }));
    return { format: isPrivate ? 'pkcs8' : 'spki', isPrivate, kty: 'EC', oid, curve, algorithm: 'ECDSA' };
  }
  throw new Error(t('keypair.errOid', { oid }));
}

/** Arguments d'import WebCrypto correspondant à un `readKeyInfo`. */
export function importArgs(info) {
  if (info.kty === 'RSA') {
    return {
      format: info.format,
      algorithm: { name: info.algorithm, hash: 'SHA-256' },
      usages: info.algorithm === 'RSA-OAEP'
        ? (info.isPrivate ? ['decrypt'] : ['encrypt'])
        : (info.isPrivate ? ['sign'] : ['verify']),
    };
  }
  return {
    format: info.format,
    algorithm: { name: 'ECDSA', namedCurve: info.curve },
    usages: info.isPrivate ? ['sign'] : ['verify'],
  };
}

/* ---------------------------------- JWK ---------------------------------- */

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Analyse un JWK collé. Le résultat est un objet neuf, à prototype nul, qui ne
 * porte que des valeurs plates : ni `__proto__`, ni objet imbriqué, ni
 * fonction. `key_ops` est le seul tableau conservé, filtré en chaînes.
 */
export function parseJwk(text) {
  const src = String(text ?? '');
  if (src.length > MAX_INPUT) throw new Error(t('keypair.errTooLarge', { max: MAX_INPUT }));
  if (!src.trim()) throw new Error(t('keypair.errEmpty'));
  let raw;
  try { raw = JSON.parse(src); }
  catch { throw new Error(t('keypair.errNotJson')); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(t('keypair.errNotJwk'));

  const out = Object.create(null);
  for (const key of Object.keys(raw)) {
    if (UNSAFE_KEYS.has(key)) continue;
    const value = raw[key];
    if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') out[key] = value;
    else if (key === 'key_ops' && Array.isArray(value)) out[key] = value.filter((v) => typeof v === 'string').slice(0, 16);
  }
  if (typeof out.kty !== 'string') throw new Error(t('keypair.errNotJwk'));
  return out;
}

const B64URL = /^[A-Za-z0-9_-]+$/;

const requireB64 = (jwk, name) => {
  const v = jwk[name];
  if (typeof v !== 'string' || !B64URL.test(v)) throw new Error(t('keypair.errJwkMember', { name }));
  return v;
};

/** Longueur du module RSA, en bits, à partir du membre `n` d'un JWK. */
export function rsaBits(n) {
  const bytes = b64ToBytes(n);
  let i = 0;
  while (i < bytes.length && bytes[i] === 0) i++;
  if (i >= bytes.length) return 0;
  return (bytes.length - i) * 8 - (Math.clz32(bytes[i]) - 24);
}

const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi'];

/**
 * Description d'un JWK : famille, taille ou courbe, présence d'une part
 * privée, usages déclarés. Purement descriptif — rien n'est importé.
 */
export function describeJwk(jwk) {
  const kty = jwk.kty;
  const isPrivate = PRIVATE_MEMBERS.some((m) => typeof jwk[m] === 'string' && jwk[m] !== '');
  if (kty === 'RSA') {
    const n = requireB64(jwk, 'n');
    requireB64(jwk, 'e');
    const bits = rsaBits(n);
    if (bits < 512) throw new Error(t('keypair.errJwkMember', { name: 'n' }));
    return { kty, isPrivate, bits, curve: null, alg: jwk.alg ?? null, use: jwk.use ?? null, keyOps: jwk.key_ops ?? null };
  }
  if (kty === 'EC') {
    const crv = jwk.crv;
    if (!CURVES.includes(crv)) throw new Error(t('keypair.errCurve', { curve: String(crv) }));
    requireB64(jwk, 'x');
    requireB64(jwk, 'y');
    const bits = { 'P-256': 256, 'P-384': 384, 'P-521': 521 }[crv];
    return { kty, isPrivate, bits, curve: crv, alg: jwk.alg ?? null, use: jwk.use ?? null, keyOps: jwk.key_ops ?? null };
  }
  throw new Error(t('keypair.errKty', { kty: String(kty) }));
}

/**
 * Le texte exact dont l'empreinte RFC 7638 est prise : les membres requis,
 * eux seuls, triés par point de code, sans espace. Toute autre sérialisation
 * donnerait une autre empreinte pour la même clé.
 */
export function thumbprintInput(jwk) {
  if (jwk.kty === 'RSA') {
    return JSON.stringify({ e: requireB64(jwk, 'e'), kty: 'RSA', n: requireB64(jwk, 'n') });
  }
  if (jwk.kty === 'EC') {
    if (!CURVES.includes(jwk.crv)) throw new Error(t('keypair.errCurve', { curve: String(jwk.crv) }));
    return JSON.stringify({ crv: jwk.crv, kty: 'EC', x: requireB64(jwk, 'x'), y: requireB64(jwk, 'y') });
  }
  throw new Error(t('keypair.errKty', { kty: String(jwk.kty) }));
}

/** Empreinte RFC 7638 d'un JWK, en octets. Le hachage vient de WebCrypto. */
export async function jwkThumbprint(jwk, hash = 'SHA-256') {
  if (!HASHES.includes(hash)) throw new Error(t('keypair.errHash', { hash: String(hash) }));
  const data = new TextEncoder().encode(thumbprintInput(jwk));
  return new Uint8Array(await crypto.subtle.digest(hash, data));
}

/** Base64url sans remplissage — la forme dans laquelle une empreinte se cite. */
export const bytesToB64Url = (bytes) => bytesToB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Hexadécimal séparé par deux-points, la forme lisible d'une empreinte. */
export const colonHex = (bytes) => (bytesToHex(bytes).match(/../g) || []).join(':');

/** Un nom de fichier sûr : ni chemin, ni caractère à surprise. */
export function fileName(base, ext) {
  const clean = String(base).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return `${clean || 'key'}.${ext}`;
}
