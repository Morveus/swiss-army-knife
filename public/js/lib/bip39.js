/* BIP-0039: mnemonic phrase, checksum, and derived seed.

   The neighbouring passphrase tool borrows the BIP-0039 word lists as a
   dictionary and stops there. This module does the rest of the standard, and
   the rest is what makes a mnemonic a mnemonic: the last word is not drawn,
   it carries the checksum of the entropy, and the seed comes out of PBKDF2
   rather than out of the words themselves.

   Everything here is pure, outside the DOM, and covered by the official test
   vectors (`test/bip39.test.js`) — the tool next door is left with nothing
   but its interface.

   No home-made primitive: SHA-256 (checksum) and PBKDF2-HMAC-SHA512 (seed)
   both come from WebCrypto, which covers them. The only draw of randomness is
   `crypto.getRandomValues`.

   A word on normalisation. The standard requires the mnemonic and the
   passphrase to be normalised in NFKD before they reach PBKDF2. Our word
   lists are stored in NFC (that is `wordlists/<id>.js`, recomposed on
   purpose), so the conversion happens here, at the last moment, and never in
   the dictionary. On the English list the two forms coincide, which is why
   the official vectors say nothing about it; on the French one they do not. */

import { t } from '../i18n.js';
import { enc } from './codec.js';

const fail = (code, params) => {
  const e = new Error(t(`bip39lib.${code}`, params));
  e.code = code;
  throw e;
};

/** The five sizes the standard allows. 11 bits a word, a checksum bit every 32. */
export const WORD_COUNTS = [12, 15, 18, 21, 24];

/** The matching entropy sizes, in bytes: n words ↔ n × 4 / 3 bytes. */
export const ENTROPY_BYTES = WORD_COUNTS.map((n) => (n * 4) / 3);

export const DEFAULT_WORDS = 12;

/** PBKDF2 rounds, fixed by the standard. Not a knob. */
export const SEED_ITERATIONS = 2048;

/* A pasted phrase is hostile input. 24 words of the longest list stay well
   under 300 characters; the ceiling is a guard rail, not a limit anyone will
   meet, and it is what keeps a megabyte of paste from being normalised,
   split and looked up word by word. */
export const MAX_PHRASE_CHARS = 4096;

export const entropyBytesFor = (words) => (words * 4) / 3;

export const isWordCount = (n) => WORD_COUNTS.includes(n);

/** Fresh entropy for `words` words, drawn from the CSPRNG. Never `Math.random`. */
export function randomEntropy(words) {
  if (!isWordCount(words)) fail('badWordCount', { n: words });
  const bytes = new Uint8Array(entropyBytesFor(words));
  crypto.getRandomValues(bytes);
  return bytes;
}

/** Bit `i` of a byte array, most significant first. */
const bitAt = (bytes, i) => (bytes[i >> 3] >> (7 - (i & 7))) & 1;

/**
 * The checksum byte of an entropy: the first byte of its SHA-256.
 * Only the leading `len × 8 / 32` bits of it are ever used, and that is at
 * most 8 bits (32 bytes of entropy), so one byte always suffices.
 */
async function checksumByte(entropy) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', entropy));
  return digest[0];
}

function checkEntropy(entropy) {
  if (!(entropy instanceof Uint8Array)) fail('badEntropyType');
  if (!ENTROPY_BYTES.includes(entropy.length)) {
    fail('badEntropyLength', { n: entropy.length, sizes: ENTROPY_BYTES.join(', ') });
  }
}

function checkWordlist(wordlist) {
  if (!Array.isArray(wordlist) || wordlist.length !== 2048) fail('badWordlist');
}

/**
 * Entropy → words. The array is the mnemonic, in order; the last word is the
 * one that carries the checksum, which is why one does not get to choose it.
 */
export async function entropyToWords(entropy, wordlist) {
  checkEntropy(entropy);
  checkWordlist(wordlist);
  const csBits = (entropy.length * 8) / 32;
  const bits = new Uint8Array(entropy.length + 1);
  bits.set(entropy);
  bits[entropy.length] = await checksumByte(entropy);

  const count = (entropy.length * 8 + csBits) / 11;
  const out = [];
  for (let w = 0; w < count; w++) {
    let index = 0;
    for (let b = 0; b < 11; b++) index = (index << 1) | bitAt(bits, w * 11 + b);
    out.push(wordlist[index]);
  }
  return out;
}

/**
 * Words → entropy, checksum verified.
 * Returns `{ entropy, checksumOk, expected, found }`: the entropy is handed
 * back even when the checksum is wrong, because saying *what* the last word
 * should have been is more useful than saying no.
 */
export async function wordsToEntropy(indices, wordCount = indices.length) {
  if (!isWordCount(wordCount)) fail('badWordCount', { n: wordCount });
  if (indices.length !== wordCount) fail('badWordCount', { n: indices.length });

  const csBits = (wordCount * 11) / 33;
  const entLen = (wordCount * 11 - csBits) / 8;
  const bits = new Uint8Array(entLen + 1);
  for (let w = 0; w < wordCount; w++) {
    const index = indices[w];
    if (!Number.isInteger(index) || index < 0 || index > 2047) fail('badIndex', { index: String(index) });
    for (let b = 0; b < 11; b++) {
      const bit = w * 11 + b;
      if ((index >> (10 - b)) & 1) bits[bit >> 3] |= 1 << (7 - (bit & 7));
    }
  }
  const entropy = bits.slice(0, entLen);
  const found = bits[entLen] >> (8 - csBits);
  const expected = (await checksumByte(entropy)) >> (8 - csBits);
  return { entropy, checksumOk: found === expected, expected, found, checksumBits: csBits };
}

/**
 * The words of a phrase, normalised the way the standard asks.
 * NFKD, folded to lower case, whitespace collapsed — the ideographic space
 * included, because it is the separator of the Japanese list and someone will
 * paste one sooner or later.
 */
export function splitPhrase(text) {
  const raw = String(text ?? '');
  if (raw.length > MAX_PHRASE_CHARS) fail('tooLong', { max: MAX_PHRASE_CHARS });
  return raw.normalize('NFKD').toLowerCase().split(/[\s　]+/u).filter(Boolean);
}

/**
 * An index of a word list, by NFKD-normalised word.
 * A `Map` rather than an object: a list is trusted data, a pasted word is
 * not, and `__proto__` looked up in a `Map` is a miss like any other.
 */
export function wordIndex(wordlist) {
  checkWordlist(wordlist);
  const index = new Map();
  wordlist.forEach((word, i) => index.set(String(word).normalize('NFKD').toLowerCase(), i));
  return index;
}

/**
 * Full check of a pasted phrase, against one word list.
 * Each failure is told apart from the others rather than folded into a single
 * "invalid": a word out of the list, a wrong checksum and a wrong word count
 * call for three different corrections.
 *
 * Returns `{ ok, words, count, unknown, countOk, checksumOk, entropy }`,
 * where `unknown` lists `{ word, at }` for every word absent from the list.
 */
export async function checkPhrase(text, wordlist) {
  const index = wordIndex(wordlist);
  const words = splitPhrase(text);
  const unknown = [];
  const indices = [];
  words.forEach((word, at) => {
    const i = index.get(word);
    if (i === undefined) unknown.push({ word, at });
    else indices.push(i);
  });

  const countOk = isWordCount(words.length);
  const base = { words, count: words.length, unknown, countOk, checksumOk: false, entropy: null, ok: false };
  if (!countOk || unknown.length) return base;

  const { entropy, checksumOk, expected, found, checksumBits } = await wordsToEntropy(indices, words.length);
  return { ...base, checksumOk, entropy, expected, found, checksumBits, ok: checksumOk };
}

/** The phrase as PBKDF2 will see it: NFKD, single spaces, nothing around. */
export function normalizePhrase(text) {
  return splitPhrase(text).join(' ');
}

/**
 * The seed: PBKDF2-HMAC-SHA512, 2048 rounds, salt `"mnemonic" + passphrase`,
 * 64 bytes out. Straight out of the standard, and straight out of WebCrypto.
 *
 * The passphrase — the standard's optional 25th word — is normalised in NFKD
 * like the phrase itself. It is a secret: it comes in as an argument and goes
 * nowhere else.
 */
export async function phraseToSeed(text, passphrase = '') {
  const mnemonic = normalizePhrase(text);
  if (!mnemonic) fail('emptyPhrase');
  const pass = String(passphrase ?? '');
  if (pass.length > MAX_PHRASE_CHARS) fail('tooLong', { max: MAX_PHRASE_CHARS });

  const key = await crypto.subtle.importKey('raw', enc.encode(mnemonic), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode('mnemonic' + pass.normalize('NFKD')), iterations: SEED_ITERATIONS, hash: 'SHA-512' },
    key, 512);
  return new Uint8Array(bits);
}
