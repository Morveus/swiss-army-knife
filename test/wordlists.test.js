/* Ticket #9: the passphrase dictionaries are the official BIP-0039 lists.
   These tests check that no word was lost, added or touched up between the
   upstream file and the module served to the browser: the sha256 written at
   the top of each module must be recovered by renormalising the words to NFKD
   (the form used by the bitcoin/bips repository). No network access. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

import { LANGUAGES, DEFAULT_LANG, WORDS_PER_LIST, loadWords, cachedWords, normalizeLang, deaccent } from '../public/js/lib/wordlists.js';

const EXPECTED = ['fr', 'en', 'es', 'pt', 'it', 'cs'];
const source = (id) => readFileSync(new URL(`../public/js/lib/wordlists/${id}.js`, import.meta.url), 'utf8');

test('six languages, the ones the ticket asked for', () => {
  assert.deepEqual(LANGUAGES.map((l) => l.id), EXPECTED);
  assert.ok(LANGUAGES.every((l) => l.label && typeof l.label === 'string'));
  assert.ok(EXPECTED.includes(DEFAULT_LANG));
  assert.equal(new Set(LANGUAGES.map((l) => l.label)).size, LANGUAGES.length);
});

test('each dictionary really is the upstream BIP-0039 list', async () => {
  for (const id of EXPECTED) {
    const words = await loadWords(id);
    assert.equal(words.length, WORDS_PER_LIST, `${id}: ${words.length} words instead of 2048`);
    assert.equal(new Set(words).size, words.length, `${id}: duplicates`);

    // The digest announced in the comment is the one of the upstream file, in
    // NFKD, one word per line with a trailing newline.
    const declared = source(id).match(/sha256 of the upstream file: ([0-9a-f]{64})/);
    assert.ok(declared, `${id}: no declared digest`);
    const upstream = `${words.map((w) => w.normalize('NFKD')).join('\n')}\n`;
    assert.equal(createHash('sha256').update(upstream).digest('hex'), declared[1],
      `${id}: the list no longer matches the announced BIP-0039 file`);
  }
});

test('usable words: lowercase, recomposed accents, distinct prefixes', async () => {
  for (const id of EXPECTED) {
    const words = await loadWords(id);
    for (const w of words) {
      assert.match(w, /^\p{Ll}{3,12}$/u, `${id}: unexpected word "${w}"`);
      // NFC: a word retyped on a keyboard must be identical byte for byte.
      assert.equal(w, w.normalize('NFC'), `${id}: "${w}" is not in NFC`);
    }
    // BIP-0039 property: the first four letters identify the word.
    assert.equal(new Set(words.map((w) => w.slice(0, 4))).size, words.length, `${id}: ambiguous prefixes`);
  }
});

/* Ticket #16: unaccented phrases must stay as strong and as unambiguous as
   accented ones. Stripping is only safe if it collides with nothing. */
test('stripped of their accents, the words stay distinct and purely A-Z', async () => {
  for (const id of EXPECTED) {
    const words = await loadWords(id);
    const plain = words.map(deaccent);
    for (const w of plain) assert.match(w, /^[a-z]{3,12}$/, `${id}: "${w}" is not plain a-z`);
    assert.equal(new Set(plain).size, words.length,
      `${id}: two words collide once stripped — the entropy announced would be a lie`);
    // The BIP-0039 property survives it: four letters still identify a word.
    assert.equal(new Set(plain.map((w) => w.slice(0, 4))).size, words.length, `${id}: ambiguous prefixes`);
  }
});

test('load on demand: cache, fallback, no arbitrary path', async () => {
  assert.equal(normalizeLang('cs'), 'cs');
  assert.equal(normalizeLang('kl'), DEFAULT_LANG);
  assert.equal(normalizeLang(undefined), DEFAULT_LANG);
  assert.equal(normalizeLang('../../secret'), DEFAULT_LANG);

  const fr = await loadWords('fr');
  assert.equal(await loadWords('fr'), fr, 'the dictionary is loaded only once');
  assert.equal(cachedWords('fr'), fr);
  // An unknown language serves the default dictionary; it does not fail.
  assert.equal(await loadWords('kl'), await loadWords(DEFAULT_LANG));
  assert.equal(cachedWords('zz'), await loadWords(DEFAULT_LANG));
});

test('the dictionaries are not loaded by the password generator', () => {
  const secret = readFileSync(new URL('../public/js/lib/secret.js', import.meta.url), 'utf8');
  // secret.js imports formatting only: opening "Password" must download none
  // of the six lists.
  assert.match(secret, /import \{ formatPassphrase \} from '\.\/wordlists\.js'/);
  assert.ok(!/wordlists\//.test(secret), 'secret.js must import no list at all');
});
