/**
 * Passphrase dictionaries and formatting.
 *
 * The words come from the official BIP-0039 lists (the bitcoin/bips
 * repository), taken word for word: 2048 words per language, hence 11 bits of
 * entropy per word drawn. They are designed to be dictated and retyped — short
 * words, unique first four letters within a list — which also makes them good
 * passphrase dictionaries. The lists keep their diacritics: that is the
 * upstream file, and we do not touch it. Stripping them, when asked for,
 * happens at formatting time (`deaccent`), never in the dictionary.
 *
 * Each language is a separate module (`wordlists/<id>.js`, ~16 kB) loaded on
 * demand: opening the password generator downloads no dictionary at all, and
 * switching language downloads exactly one.
 *
 * Everything here is pure and tested (`test/pure.test.js`,
 * `test/wordlists.test.js`); the random draw stays in `secret.js`.
 */

export const LANGUAGES = [
  { id: 'fr', label: 'Français' },
  { id: 'en', label: 'English' },
  { id: 'es', label: 'Español' },
  { id: 'pt', label: 'Português' },
  { id: 'it', label: 'Italiano' },
  { id: 'cs', label: 'Čeština' },
];

export const DEFAULT_LANG = 'fr';

/** Size of every BIP-0039 list, an invariant checked by the tests. */
export const WORDS_PER_LIST = 2048;

/** A known language, or the default one: never an arbitrary import path. */
export function normalizeLang(lang) {
  return LANGUAGES.some((l) => l.id === lang) ? lang : DEFAULT_LANG;
}

const cache = new Map();

/**
 * Loads (exactly once) the dictionary for a language.
 * An unknown language falls back to the default language rather than failing.
 */
export async function loadWords(lang) {
  const id = normalizeLang(lang);
  if (!cache.has(id)) {
    const mod = await import(`./wordlists/${id}.js`);
    cache.set(id, mod.default);
  }
  return cache.get(id);
}

/** The already-loaded dictionary for a language, or `null`. Useful outside `await`. */
export function cachedWords(lang) {
  return cache.get(normalizeLang(lang)) || null;
}

/**
 * The closest available language to the browser's preferences.
 * `preferred` looks like `navigator.languages`: ['fr-CH', 'en-US'].
 */
export function pickLanguage(preferred, available = LANGUAGES.map((l) => l.id)) {
  const list = Array.isArray(preferred) ? preferred : preferred ? [preferred] : [];
  for (const tag of list) {
    if (typeof tag !== 'string') continue;
    const base = tag.toLowerCase().split('-')[0];
    if (available.includes(base)) return base;
  }
  return available.includes(DEFAULT_LANG) ? DEFAULT_LANG : available[0];
}

/**
 * A word stripped of its diacritics: `crypto` stays `crypto`, `écrire` becomes
 * `ecrire`. Decomposition (NFD) separates each letter from its accents, the
 * combining marks are dropped, and the result is recomposed in NFC.
 * On the six BIP-0039 lists this maps every word onto A-Z alone and collides
 * with nothing (checked by the tests): the draw keeps its full entropy.
 */
export function deaccent(word) {
  return typeof word === 'string'
    ? word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
    : word;
}

/** Initial capital, leaving the rest of the word alone. */
export function capitalize(word) {
  return word ? word[0].toUpperCase() + word.slice(1) : word;
}

/**
 * Pure formatting of an already-drawn passphrase.
 * `digit` (0-9) is appended to the word at index `digitAt`; pass `digit: null`
 * to insert nothing. `accents: false` strips the diacritics, which is what the
 * tool does by default — a phrase one has to dictate or retype on an unknown
 * keyboard is easier without them.
 */
export function formatPassphrase(words, { sep = '-', capitals = false, digit = null, digitAt = 0, accents = true } = {}) {
  const out = words.map((w) => {
    const plain = accents ? w : deaccent(w);
    return capitals ? capitalize(plain) : plain;
  });
  if (digit !== null && digit !== undefined && out.length) {
    const i = Math.min(out.length - 1, Math.max(0, digitAt | 0));
    out[i] += String(digit);
  }
  return out.join(sep);
}

/**
 * Entropy of a passphrase, in bits, against an attacker who knows the method.
 * That is Kerckhoffs' assumption, and it is the honest figure: this code is
 * public, the dictionaries are the published BIP-0039 lists, and the shape of
 * the phrase gives away the word count and the separator. Only the draw is
 * secret, so only the draw is counted.
 *
 * The digit contributes its own choice (10 values) and its position (n words);
 * capitalisation is systematic, so it contributes nothing.
 */
export function passphraseBits(dictSize, count, withDigit = false) {
  if (dictSize < 2 || count < 1) return 0;
  const base = count * Math.log2(dictSize);
  return Math.round(base + (withDigit ? Math.log2(10 * count) : 0));
}

/**
 * The character pool a passphrase *appears* to be drawn from.
 * Each ASCII class present opens the whole class — a phrase showing an `e`
 * could have shown any letter. Anything else, separator or accented letter,
 * counts once per distinct character actually seen: that is the most someone
 * who has nothing but the string in front of them can honestly assume.
 */
export function charPool(phrase) {
  let lower = false, upper = false, digit = false;
  const others = new Set();
  for (const c of String(phrase ?? '')) {
    if (c >= 'a' && c <= 'z') lower = true;
    else if (c >= 'A' && c <= 'Z') upper = true;
    else if (c >= '0' && c <= '9') digit = true;
    else others.add(c);
  }
  return (lower ? 26 : 0) + (upper ? 26 : 0) + (digit ? 10 : 0) + others.size;
}

/**
 * Entropy of a passphrase, in bits, against an attacker who knows nothing of
 * how it was built and walks the character space one character at a time.
 *
 * Always the larger of the two figures, and a ceiling rather than a promise:
 * it collapses onto `passphraseBits` the moment the attacker guesses — or is
 * told — that the phrase came out of a word list. Shown beside the real
 * figure, never instead of it.
 */
export function naiveBits(phrase) {
  const chars = [...String(phrase ?? '')];
  if (!chars.length) return 0;
  const pool = charPool(chars.join(''));
  if (pool < 2) return 0;
  return Math.round(chars.length * Math.log2(pool));
}
