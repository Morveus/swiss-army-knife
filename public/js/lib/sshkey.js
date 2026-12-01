/* Clés publiques SSH : lecture du format sur le fil, empreintes, comparaison.

   Le format binaire d'une clé publique SSH (RFC 4253 § 6.6) est une suite de
   chaînes préfixées d'une longueur sur quatre octets. Ces longueurs viennent
   de l'entrée : elles sont donc bornées au tampon restant et à un plafond, et
   une clé tronquée est refusée proprement plutôt que de faire déborder la
   lecture.

   Rien ici ne touche au DOM ni au réseau : tout est testable sous Node. */

import { t } from '../i18n.js';

/** Un collage plus gros que ça n'est pas une clé publique : une ed25519 tient
    en une centaine d'octets, une RSA 16384 bits en moins de trois kilo-octets. */
export const MAX_INPUT = 64 * 1024;
/** Plafond d'une chaîne du format sur le fil : au-delà, c'est du bruit. */
export const MAX_FIELD = 8 * 1024;
/** Nombre maximal de chaînes lues : la boucle de lecture ne dépend jamais
    uniquement de l'entrée pour s'arrêter. */
export const MAX_FIELDS = 16;

const fail = (code, params) => {
  const e = new Error(t(`sshkey.${code}`, params));
  e.code = code;
  throw e;
};

/* ------------------------------ Format sur le fil ------------------------------ */

/** Lit la suite de chaînes d'un blob SSH. Itératif, borné, sans récursion.
    @param {Uint8Array} blob
    @returns {Uint8Array[]} */
export function readWire(blob, { maxFields = MAX_FIELDS, maxField = MAX_FIELD } = {}) {
  if (!(blob instanceof Uint8Array)) fail('notBinary');
  const out = [];
  let off = 0;
  while (off < blob.length) {
    if (out.length >= maxFields) fail('tooManyFields');
    if (blob.length - off < 4) fail('truncated');
    // Longueur non signée sur 32 bits, gros-boutien.
    const len = (blob[off] * 0x1000000) + (blob[off + 1] << 16) + (blob[off + 2] << 8) + blob[off + 3];
    off += 4;
    if (len > maxField) fail('fieldTooLarge');
    if (len > blob.length - off) fail('truncated');
    out.push(blob.subarray(off, off + len));
    off += len;
  }
  return out;
}

const ASCII = /^[\x20-\x7e]*$/;
const asAscii = (field) => {
  let s = '';
  for (const b of field) s += String.fromCharCode(b);
  return ASCII.test(s) ? s : null;
};

/* ------------------------------ Types de clés ------------------------------ */

/* Une Map, pas un objet : une chaîne venue de l'entrée ne peut alors pas
   désigner `__proto__` ou `constructor`. */
const KINDS = new Map([
  ['ssh-ed25519', { family: 'ed25519', fields: 2 }],
  ['ssh-rsa', { family: 'rsa', fields: 3 }],
  ['ssh-dss', { family: 'dsa', fields: 5 }],
  ['ecdsa-sha2-nistp256', { family: 'ecdsa', fields: 3, curve: 'nistp256', bits: 256 }],
  ['ecdsa-sha2-nistp384', { family: 'ecdsa', fields: 3, curve: 'nistp384', bits: 384 }],
  ['ecdsa-sha2-nistp521', { family: 'ecdsa', fields: 3, curve: 'nistp521', bits: 521 }],
  ['sk-ssh-ed25519@openssh.com', { family: 'ed25519-sk', fields: 3 }],
  ['sk-ecdsa-sha2-nistp256@openssh.com', { family: 'ecdsa-sk', fields: 4, curve: 'nistp256', bits: 256 }],
]);

export const KEY_TYPES = [...KINDS.keys()];
export const isKnownType = (name) => KINDS.has(name);

/** Taille en bits d'un entier multiprécision SSH (mpint, complément à deux
    positif : un octet nul de tête peut précéder le premier bit à 1). */
export function mpintBits(field) {
  let i = 0;
  while (i < field.length && field[i] === 0) i++;
  if (i === field.length) return 0;
  return (field.length - i - 1) * 8 + (32 - Math.clz32(field[i]));
}

/* ------------------------------ Lecture d'une clé ------------------------------ */

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

function b64ToBytes(b64) {
  if (!B64.test(b64) || b64.length % 4 !== 0) fail('badBase64');
  let bin;
  try { bin = atob(b64); } catch { return fail('badBase64'); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const B64_LINE = /^[A-Za-z0-9+/=]+$/;

/** Extrait le corps base64 d'une clé au format RFC 4716
    (« ---- BEGIN SSH2 PUBLIC KEY ---- »), en-têtes et continuations ignorés. */
function rfc4716Body(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === '---- BEGIN SSH2 PUBLIC KEY ----');
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l.trim() === '---- END SSH2 PUBLIC KEY ----');
  if (end < 0) fail('unterminatedBlock');
  let body = '';
  let continued = false;
  for (let i = start + 1; i < end; i++) {
    const line = lines[i].trim();
    if (continued) { continued = line.endsWith('\\'); continue; }   // suite d'un en-tête
    if (line.includes(':')) { continued = line.endsWith('\\'); continue; }
    if (!line) continue;
    if (!B64_LINE.test(line)) fail('badBase64');
    body += line;
  }
  if (!body) fail('empty');
  return body;
}

/** Sépare un `authorized_keys` en type, blob base64 et commentaire.
    Accepte une ligne d'options en tête, un blob nu, et le format RFC 4716. */
export function splitLine(text) {
  const raw = String(text ?? '');
  if (raw.length > MAX_INPUT) fail('tooLong');
  const trimmed = raw.trim();
  if (!trimmed) fail('empty');

  const pem = rfc4716Body(trimmed);
  if (pem) return { type: null, b64: pem, comment: '' };

  // Une clé tient sur une ligne ; on ne garde que la première qui ne soit pas
  // vide ni un commentaire de fichier.
  const line = trimmed.split(/\r?\n/).map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  if (!line) fail('empty');

  const parts = line.split(/\s+/);
  // Les options d'`authorized_keys` précèdent le type : on avance jusqu'au
  // premier jeton connu, sur les quatre premiers au plus.
  const at = parts.findIndex((p, i) => i < 4 && KINDS.has(p));
  if (at >= 0) {
    if (!parts[at + 1]) fail('noBlob');
    return { type: parts[at], b64: parts[at + 1], comment: parts.slice(at + 2).join(' ') };
  }
  // Blob nu : le type se lit dans le blob lui-même.
  return { type: null, b64: parts[0], comment: parts.slice(1).join(' ') };
}

/** Lit une clé publique SSH.
    @returns {{type: string, family: string, bits: number, comment: string,
               blob: Uint8Array, curve: string|null, application: string|null}} */
export function parseKey(text) {
  const { type: announced, b64, comment } = splitLine(text);
  const blob = b64ToBytes(b64);
  if (blob.length < 4) fail('truncated');

  const fields = readWire(blob);
  const type = asAscii(fields[0]);
  if (!type) fail('noType');
  const kind = KINDS.get(type);
  if (!kind) fail('unknownType', { type: type.slice(0, 40) });
  if (announced && announced !== type) fail('typeMismatch', { announced, type });
  if (fields.length !== kind.fields) fail('badFieldCount', { type, want: kind.fields, got: fields.length });

  let bits = kind.bits ?? 0;
  let curve = kind.curve ?? null;
  let application = null;

  if (kind.family === 'rsa') {
    bits = mpintBits(fields[2]);                       // e puis n : la taille est celle du module
    if (bits < 256) fail('rsaTooSmall', { bits });
  } else if (kind.family === 'dsa') {
    bits = mpintBits(fields[1]);
  } else if (kind.family === 'ed25519' || kind.family === 'ed25519-sk') {
    if (fields[1].length !== 32) fail('badEd25519', { len: fields[1].length });
    bits = 256;
  } else if (kind.family === 'ecdsa' || kind.family === 'ecdsa-sk') {
    const named = asAscii(fields[1]);
    if (named !== kind.curve) fail('curveMismatch', { type, curve: String(named).slice(0, 24) });
    curve = named;
    if (fields[2].length < 1 || fields[2][0] !== 0x04) fail('badEcPoint');
  }
  if (kind.family === 'ed25519-sk') application = asAscii(fields[2]);
  if (kind.family === 'ecdsa-sk') application = asAscii(fields[3]);

  return { type, family: kind.family, bits, comment, blob, curve, application };
}

/* ------------------------------ Empreintes ------------------------------ */

const b64NoPad = (bytes) => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/=+$/, '');
};

const hexColon = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(':');

/** Empreintes aux formats affichés par OpenSSH.
    @param {Uint8Array} blob @param {(b: Uint8Array) => Uint8Array} md5
    @returns {Promise<{sha256: string, md5: string}>} */
export async function fingerprints(blob, md5) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', blob));
  return { sha256: `SHA256:${b64NoPad(digest)}`, md5: `MD5:${hexColon(md5(blob))}` };
}

/* ------------------------------ Comparaison ------------------------------ */

const HEX32 = /^[0-9a-f]{32}$/;
const B64_43 = /^[A-Za-z0-9+/]{43}$/;

/** Ramène une empreinte collée à une forme canonique comparable.
    @returns {{algo: 'sha256'|'md5'|null, value: string}} */
export function normalizeFingerprint(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 512) return { algo: null, value: '' };
  const noSpace = s.replace(/\s+/g, '');

  const sha = /^sha-?256:(.+)$/i.exec(noSpace);
  if (sha) {
    // Le base64 est sensible à la casse : on ne touche qu'au remplissage.
    const v = sha[1].replace(/=+$/, '');
    return B64_43.test(v) ? { algo: 'sha256', value: v } : { algo: null, value: '' };
  }
  const md5 = /^md5:(.+)$/i.exec(noSpace);
  if (md5) {
    const v = md5[1].replace(/[:.-]/g, '').toLowerCase();
    return HEX32.test(v) ? { algo: 'md5', value: v } : { algo: null, value: '' };
  }
  // Sans préfixe, la forme suffit à trancher.
  const hex = noSpace.replace(/[:.-]/g, '').toLowerCase();
  if (HEX32.test(hex)) return { algo: 'md5', value: hex };
  const bare = noSpace.replace(/=+$/, '');
  if (B64_43.test(bare)) return { algo: 'sha256', value: bare };
  return { algo: null, value: '' };
}

/** Compare une empreinte collée aux empreintes calculées.
    Le verdict est binaire : `match` ou `mismatch`. `unreadable` dit seulement
    que la chaîne collée n'est pas une empreinte, pas qu'elle « pourrait »
    correspondre.
    @returns {{verdict: 'match'|'mismatch'|'unreadable', algo: string|null}} */
export function compareFingerprint(expected, computed) {
  const want = normalizeFingerprint(expected);
  if (!want.algo) return { verdict: 'unreadable', algo: null };
  const mine = normalizeFingerprint(want.algo === 'sha256' ? computed.sha256 : computed.md5);
  return { verdict: want.value === mine.value ? 'match' : 'mismatch', algo: want.algo };
}

/** Lecture complète : clé, empreintes, et verdict si une empreinte est fournie. */
export async function analyse(text, md5, expected = '') {
  const key = parseKey(text);
  const fp = await fingerprints(key.blob, md5);
  const check = String(expected ?? '').trim() ? compareFingerprint(expected, fp) : null;
  return { key, fingerprints: fp, check };
}
