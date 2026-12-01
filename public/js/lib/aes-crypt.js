/* Chiffrement AES-GCM avec phrase de passe.

   Tout est fait par WebCrypto : PBKDF2-SHA256 pour dériver la clé, AES-GCM
   256 bits pour chiffrer. Aucune primitive n'est réécrite ici — il n'y en a
   aucune que la plateforme ne fournisse déjà.

   ── Le format, qui se décrit lui-même ──────────────────────────────────────

   Un conteneur commence par un entête de 26 octets :

     0..3    magie   « SAKC »          (0x53 0x41 0x4B 0x43)
     4       version 1
     5       kdf     1 = PBKDF2-SHA256
     6..9    itérations, entier 32 bits gros-boutiste
     10..25  sel, 16 octets tirés au hasard

   Puis une suite de trames, une par morceau de clair (1 Mio au plus) :

     iv, 12 octets tirés au hasard — un par trame, jamais réutilisé
     longueur du chiffré, entier 32 bits gros-boutiste
     chiffré (clair + marque d'authentification de 16 octets)

   Chaque trame est authentifiée avec, en donnée associée, l'entête complet
   suivi de l'index de la trame et d'un octet valant 1 pour la dernière. Une
   trame déplacée, dupliquée, retirée de la fin, ou recollée sous un autre
   entête, échoue donc à l'authentification comme si elle avait été modifiée.
   La dernière trame porte sa marque : un conteneur tronqué est reconnu comme
   tel et non pris pour un déchiffrement partiel réussi.

   ── Ce que la lecture refuse ───────────────────────────────────────────────

   L'entrée est réputée hostile : elle vient d'un fichier déposé ou d'un
   collage. La lecture borne tout ce qui peut l'être — magie, version, kdf,
   nombre d'itérations, longueur de chaque trame, nombre de trames — n'emploie
   aucune récursion, et refuse par une erreur portant un `code` stable plutôt
   que de planter ou de rendre du clair non authentifié.

   Un échec d'authentification GCM rend toujours le même code, `auth`, que la
   phrase de passe soit fausse ou que les données aient été altérées : ne rien
   distinguer, c'est ne rien révéler. */

import { t } from '../i18n.js';

export const MAGIC = Object.freeze([0x53, 0x41, 0x4b, 0x43]);   // « SAKC »
export const VERSION = 1;
export const KDF_PBKDF2_SHA256 = 1;

export const SALT_LEN = 16;
export const IV_LEN = 12;
export const TAG_LEN = 16;
export const HEADER_LEN = MAGIC.length + 1 + 1 + 4 + SALT_LEN;  // 26

/** Le compromis de 2026 pour PBKDF2-SHA256 dans un onglet : lourd pour qui
    essaie des millions de phrases, à peine perceptible pour qui en tape une. */
export const DEFAULT_ITERATIONS = 600_000;
/** Au-delà, la dérivation immobiliserait l'onglet des minutes durant : un
    conteneur qui l'annonce est refusé plutôt que subi. */
export const MAX_ITERATIONS = 10_000_000;
export const MIN_ITERATIONS = 1;

/** La taille d'un morceau de clair. Assez petit pour que la progression
    avance, assez grand pour que le coût par trame reste négligeable. */
export const CHUNK = 1 << 20;
/** Une borne de lecture, pas d'écriture : ce que nous produisons ne dépasse
    jamais CHUNK, mais un conteneur hostile peut annoncer n'importe quoi. */
export const MAX_FRAME_LEN = (16 << 20) + TAG_LEN;
/** 65 536 trames de 1 Mio, soit 64 Gio : la boucle de lecture est bornée. */
export const MAX_FRAMES = 65_536;

/** Une erreur qui porte un `code` stable ; le message suit la langue. */
export class CryptError extends Error {
  constructor(code) {
    super(t(`aes.e.${code}`));
    this.name = 'CryptError';
    this.code = code;
  }
}
const fail = (code) => { throw new CryptError(code); };

/* ---------------------------------------------------------------- octets */

const enc = new TextEncoder();

/** Le seul aléa admis ici. `Math.random` n'a rien à faire à moins d'un mètre
    d'un sel ou d'un IV. */
export function randomBytes(n) {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

const u32 = (n) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const readU32 = (b, at) => ((b[at] << 24) >>> 0) + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3];

function concat(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/* --------------------------------------------------------------- entête */

/** L'entête d'un conteneur neuf. `salt` doit venir de `randomBytes`. */
export function packHeader({ iterations = DEFAULT_ITERATIONS, salt } = {}) {
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_LEN) fail('salt');
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) fail('iterations');
  return concat([
    new Uint8Array(MAGIC),
    new Uint8Array([VERSION, KDF_PBKDF2_SHA256]),
    u32(iterations),
    salt,
  ]);
}

/** Lit l'entête d'un conteneur, sans rien déchiffrer. Sert aussi à décrire un
    fichier déposé avant même de demander la phrase de passe.

    L'objet rendu est sans prototype : rien de ce qui vient d'un fichier ne
    doit pouvoir atterrir sur `Object.prototype`. */
export function parseHeader(bytes) {
  if (!(bytes instanceof Uint8Array)) fail('notContainer');
  if (bytes.length < HEADER_LEN) fail('notContainer');
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC[i]) fail('notContainer');

  const version = bytes[4];
  if (version !== VERSION) fail('version');
  const kdf = bytes[5];
  if (kdf !== KDF_PBKDF2_SHA256) fail('kdf');

  const iterations = readU32(bytes, 6);
  if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) fail('iterations');

  const out = Object.create(null);
  out.version = version;
  out.kdf = kdf;
  out.iterations = iterations;
  out.salt = bytes.slice(10, 10 + SALT_LEN);
  out.header = bytes.slice(0, HEADER_LEN);
  return out;
}

/** Vrai si ces octets commencent par la magie du format. Aucune promesse sur
    la suite : c'est un aiguillage d'interface, pas une validation. */
export function looksLikeContainer(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < HEADER_LEN) return false;
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC[i]) return false;
  return true;
}

/** La donnée associée d'une trame : l'entête, l'index, et la marque de fin.
    Elle lie chaque trame à sa place dans ce conteneur-là. */
function aad(header, index, last) {
  return concat([header, u32(index), new Uint8Array([last ? 1 : 0])]);
}

/* ------------------------------------------------------------------ clé */

/** Dérive la clé AES-GCM 256 bits de la phrase de passe.

   La clé est marquée non extractible : même le code de cette page ne peut plus
   en ressortir les octets. La phrase, elle, ne quitte pas la pile — elle n'est
   ni stockée, ni journalisée, ni mise dans une URL. */
export async function deriveKey(passphrase, salt, iterations = DEFAULT_ITERATIONS) {
  if (typeof passphrase !== 'string' || passphrase === '') fail('passphrase');
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_LEN) fail('salt');
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) fail('iterations');

  /* NFC : deux claviers peuvent produire le même « é » en deux suites de
     codes différentes. Sans normalisation, la même phrase ne rouvrirait pas
     le fichier d'une autre machine. */
  const material = await crypto.subtle.importKey(
    'raw', enc.encode(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/* ------------------------------------------------------- une trame seule */

async function sealFrame(key, header, index, last, plain) {
  const iv = randomBytes(IV_LEN);                 // un IV neuf par trame, toujours
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(header, index, last), tagLength: TAG_LEN * 8 },
    key, plain,
  ));
  return concat([iv, u32(ct.length), ct]);
}

async function openFrame(key, header, index, last, iv, ct) {
  try {
    return new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad(header, index, last), tagLength: TAG_LEN * 8 },
      key, ct,
    ));
  } catch {
    /* Mauvaise phrase ou octets modifiés : même code, même message. */
    return null;
  }
}

/* ------------------------------------------------------- source d'octets */

/** Une source lue par tranches, qu'elle soit un `Blob` (le navigateur garde
    le fichier sur disque et n'en charge que la tranche demandée) ou un
    `Uint8Array` déjà en mémoire. Les deux se lisent de la même façon, donc le
    reste du module n'a pas à savoir lequel il tient. */
function source(input) {
  if (input instanceof Uint8Array) {
    return { size: input.length, at: async (from, to) => input.slice(from, to) };
  }
  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    return { size: input.size, at: async (from, to) => new Uint8Array(await input.slice(from, to).arrayBuffer()) };
  }
  return fail('notContainer');
}

const ticked = (onProgress, done, total) => { if (typeof onProgress === 'function') onProgress(done, total); };
const stopped = (shouldStop) => typeof shouldStop === 'function' && shouldStop();

/* ---------------------------------------------------------- chiffrement */

/** Chiffre une source (octets ou `Blob`) et rend la liste des morceaux du
    conteneur. L'appelant en fait ce qu'il veut : un `Blob` à télécharger, ou
    un seul `Uint8Array` à mettre en Base64.

    Le clair est lu tranche par tranche : un gros fichier n'est jamais chargé
    en entier, et chaque `await` rend la main à l'onglet. */
export async function encryptParts(input, passphrase, { iterations = DEFAULT_ITERATIONS, onProgress, shouldStop } = {}) {
  const src = source(input);
  const salt = randomBytes(SALT_LEN);
  const header = packHeader({ iterations, salt });
  const key = await deriveKey(passphrase, salt, iterations);

  const total = src.size;
  const frames = Math.max(1, Math.ceil(total / CHUNK));
  if (frames > MAX_FRAMES) fail('tooBig');

  const parts = [header];
  for (let i = 0; i < frames; i++) {
    if (stopped(shouldStop)) fail('stopped');
    const from = i * CHUNK;
    const plain = await src.at(from, Math.min(from + CHUNK, total));
    parts.push(await sealFrame(key, header, i, i === frames - 1, plain));
    ticked(onProgress, Math.min(from + CHUNK, total), total);
  }
  return parts;
}

/** Le conteneur en un seul tableau d'octets. Pour le mode texte, dont la
    sortie tient de toute façon dans une chaîne Base64. */
export async function encryptBytes(input, passphrase, opts) {
  return concat(await encryptParts(input, passphrase, opts));
}

/** Le conteneur en `Blob`, morceau par morceau : le navigateur reste libre de
    le garder ailleurs qu'en mémoire vive. Pour le mode fichier. */
export async function encryptBlob(input, passphrase, opts) {
  return new Blob(await encryptParts(input, passphrase, opts), { type: 'application/octet-stream' });
}

/* --------------------------------------------------------- déchiffrement */

/** Lit un conteneur et rend la liste des morceaux de clair.

    Rien n'est rendu tant que tout n'est pas authentifié : une trame qui échoue
    interrompt la lecture, et l'appelant n'obtient jamais un déchiffrement
    partiel qu'il pourrait prendre pour un succès. */
export async function decryptParts(input, passphrase, { onProgress, shouldStop } = {}) {
  const src = source(input);
  if (src.size < HEADER_LEN) fail('notContainer');

  const head = parseHeader(await src.at(0, HEADER_LEN));
  const key = await deriveKey(passphrase, head.salt, head.iterations);

  const parts = [];
  let at = HEADER_LEN;
  let index = 0;
  let done = false;

  while (!done) {
    if (stopped(shouldStop)) fail('stopped');
    if (index >= MAX_FRAMES) fail('frames');
    if (at + IV_LEN + 4 > src.size) fail('truncated');

    const meta = await src.at(at, at + IV_LEN + 4);
    const iv = meta.slice(0, IV_LEN);
    const len = readU32(meta, IV_LEN);
    if (len < TAG_LEN || len > MAX_FRAME_LEN) fail('truncated');

    const from = at + IV_LEN + 4;
    if (from + len > src.size) fail('truncated');
    const ct = await src.at(from, from + len);
    at = from + len;

    /* La dernière trame est celle après laquelle il ne reste rien. On lève
       l'ambiguïté par l'authentification elle-même : la marque de fin entre
       dans la donnée associée, donc une troncature ne peut pas se faire
       passer pour une fin légitime. */
    const last = at >= src.size;
    const plain = await openFrame(key, head.header, index, last, iv, ct);
    if (!plain) fail('auth');

    parts.push(plain);
    ticked(onProgress, at, src.size);
    index++;
    done = last;
  }

  return parts;
}

export async function decryptBytes(input, passphrase, opts) {
  return concat(await decryptParts(input, passphrase, opts));
}

export async function decryptBlob(input, passphrase, opts) {
  return new Blob(await decryptParts(input, passphrase, opts), { type: 'application/octet-stream' });
}

/* -------------------------------------------------- force de la phrase */

const CLASSES = [
  [/[a-z]/, 26], [/[A-Z]/, 26], [/[0-9]/, 10],
  [/[ !-/:-@[-`{-~]/, 33],
];
/** Ce que tout le monde tape, et que tout le monde essaie en premier. */
const OBVIOUS = [
  'password', 'motdepasse', 'azerty', 'qwerty', '123456', 'admin', 'letmein',
  'welcome', 'iloveyou', 'dragon', 'monkey', 'soleil', 'bonjour', 'secret',
];

/** Une estimation d'entropie, volontairement pessimiste : taille de l'alphabet
    employé élevée à la longueur, moins ce que la répétition et les suites
    évidentes rendent gratuit. Ce n'est pas une mesure, c'est un garde-fou —
    et il vaut mieux qu'il sous-estime.

    Rendue sans jamais journaliser ni stocker la phrase. */
export function passphraseStrength(passphrase) {
  const s = typeof passphrase === 'string' ? passphrase : '';
  const out = Object.create(null);
  if (s === '') { out.bits = 0; out.level = 'empty'; return out; }

  let pool = 0;
  for (const [re, size] of CLASSES) if (re.test(s)) pool += size;
  if (pool === 0) pool = 100;                     // hors ASCII : au doigt mouillé, et bas

  const unique = new Set(s).size;
  /* Une phrase de 40 « a » n'a pas l'entropie de 40 caractères distincts. */
  const effective = s.length * Math.min(1, (unique + 2) / Math.min(s.length, 12));
  let bits = effective * Math.log2(pool);

  const low = s.toLowerCase();
  if (OBVIOUS.some((w) => low.includes(w))) bits = Math.min(bits, 20);
  if (/^(.)\1*$/.test(s)) bits = Math.min(bits, 8);
  if (/^\d+$/.test(s) && s.length < 16) bits = Math.min(bits, 12);

  out.bits = Math.round(bits);
  out.level = out.bits < 40 ? 'weak' : out.bits < 60 ? 'fair' : out.bits < 90 ? 'good' : 'strong';
  return out;
}
