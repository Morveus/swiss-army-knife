/* BIP-0039 : mnémonique, somme de contrôle et graine.

   Le cœur de ce fichier, ce sont les vecteurs officiels
   (`test/fixtures/bip39-vectors.json`, repris tels quels du dépôt de
   référence trezor/python-mnemonic) : 24 vecteurs par langue, pour les six
   listes de mots embarquées, soit 144 triplets entropie / phrase / graine.
   Une primitive qui les passe tous n'est pas « probablement correcte », elle
   est conforme.

   Le reste couvre ce que les vecteurs ne disent pas : les entrées hostiles,
   qu'un outil de navigateur reçoit par copier-coller et doit refuser
   proprement plutôt que planter. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  WORD_COUNTS, ENTROPY_BYTES, SEED_ITERATIONS, MAX_PHRASE_CHARS,
  entropyBytesFor, isWordCount, randomEntropy,
  entropyToWords, wordsToEntropy, splitPhrase, wordIndex,
  checkPhrase, normalizePhrase, phraseToSeed,
} from '../public/js/lib/bip39.js';
import { loadWords, LANGUAGES } from '../public/js/lib/wordlists.js';
import { bytesToHex, hexToBytes } from '../public/js/lib/codec.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const FIXTURE = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/bip39-vectors.json', import.meta.url)), 'utf8'));
const nfkd = (s) => s.normalize('NFKD');

/* ------------------------------ Vecteurs ------------------------------- */

test('vecteurs officiels — entropie → phrase, dans les six langues', async () => {
  let checked = 0;
  for (const { id } of LANGUAGES) {
    const list = await loadWords(id);
    for (const [hex, mnemonic] of FIXTURE.vectors[id]) {
      const words = await entropyToWords(hexToBytes(hex), list);
      assert.equal(nfkd(words.join(' ')), nfkd(mnemonic), `${id} / ${hex}`);
      checked++;
    }
  }
  assert.equal(checked, 144);
});

test('vecteurs officiels — phrase → entropie, somme de contrôle valide', async () => {
  for (const { id } of LANGUAGES) {
    const list = await loadWords(id);
    for (const [hex, mnemonic] of FIXTURE.vectors[id]) {
      const res = await checkPhrase(mnemonic, list);
      assert.ok(res.ok, `${id} / ${hex}`);
      assert.equal(res.unknown.length, 0);
      assert.equal(bytesToHex(res.entropy), hex);
    }
  }
});

test('vecteurs officiels — graine PBKDF2-HMAC-SHA512, phrase de passe « TREZOR »', async () => {
  for (const { id } of LANGUAGES) {
    for (const [hex, mnemonic, seed] of FIXTURE.vectors[id]) {
      const out = await phraseToSeed(mnemonic, FIXTURE.passphrase);
      assert.equal(out.length, 64);
      assert.equal(bytesToHex(out), seed, `${id} / ${hex}`);
    }
  }
});

test('graine — la phrase de passe change tout, et son absence est un cas comme un autre', async () => {
  const list = await loadWords('en');
  const [, mnemonic] = FIXTURE.vectors.en[0];
  const withPass = bytesToHex(await phraseToSeed(mnemonic, 'TREZOR'));
  const without = bytesToHex(await phraseToSeed(mnemonic));
  assert.notEqual(withPass, without);
  // Vecteur officiel BIP-0039 sans phrase de passe (salt « mnemonic » seul).
  assert.equal(without, '5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc1'
    + '9a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4');
  assert.equal((await checkPhrase(mnemonic, list)).ok, true);
  assert.equal(SEED_ITERATIONS, 2048);
});

test('graine — la phrase de passe est normalisée en NFKD', async () => {
  const [, mnemonic] = FIXTURE.vectors.en[0];
  const composed = bytesToHex(await phraseToSeed(mnemonic, 'caf\u00e9'));        // é précomposé
  const decomposed = bytesToHex(await phraseToSeed(mnemonic, 'cafe\u0301'));     // e + accent combinant
  assert.notEqual('caf\u00e9', 'cafe\u0301', 'les deux écritures diffèrent bien octet à octet');
  assert.equal(composed, decomposed);
});

/* ------------------------------ Invariants ----------------------------- */

test('tailles — cinq longueurs, et l’entropie qui va avec', () => {
  assert.deepEqual(WORD_COUNTS, [12, 15, 18, 21, 24]);
  assert.deepEqual(ENTROPY_BYTES, [16, 20, 24, 28, 32]);
  for (const n of WORD_COUNTS) {
    assert.ok(isWordCount(n));
    const bytes = entropyBytesFor(n);
    assert.equal(bytes * 8 + (bytes * 8) / 32, n * 11);
  }
  for (const n of [0, 11, 13, 23, 25, 1.5, NaN]) assert.equal(isWordCount(n), false);
});

test('tirage — entropie de la bonne taille, et jamais deux fois la même', () => {
  for (const n of WORD_COUNTS) {
    const e = randomEntropy(n);
    assert.ok(e instanceof Uint8Array);
    assert.equal(e.length, entropyBytesFor(n));
  }
  const seen = new Set(Array.from({ length: 50 }, () => bytesToHex(randomEntropy(12))));
  assert.equal(seen.size, 50);
  assert.throws(() => randomEntropy(13), (e) => e.code === 'badWordCount');
});

test('aller-retour — toute entropie tirée se relit à l’identique', async () => {
  const list = await loadWords('fr');
  for (const n of WORD_COUNTS) {
    const entropy = randomEntropy(n);
    const words = await entropyToWords(entropy, list);
    assert.equal(words.length, n);
    const res = await checkPhrase(words.join(' '), list);
    assert.ok(res.ok);
    assert.equal(bytesToHex(res.entropy), bytesToHex(entropy));
  }
});

/* --------------------------- Cas de refus ------------------------------ */

test('somme de contrôle fausse — signalée pour ce qu’elle est, entropie rendue quand même', async () => {
  const list = await loadWords('en');
  // Le dernier mot porte la somme de contrôle : le changer, c’est la casser.
  const words = (await entropyToWords(hexToBytes('00000000000000000000000000000000'), list));
  const broken = [...words.slice(0, 11), 'zoo'].join(' ');
  const res = await checkPhrase(broken, list);
  assert.equal(res.countOk, true);
  assert.deepEqual(res.unknown, []);
  assert.equal(res.checksumOk, false);
  assert.equal(res.ok, false);
  assert.ok(res.entropy instanceof Uint8Array, 'l’entropie lue reste disponible');
  assert.notEqual(res.expected, res.found);
});

test('mot hors liste — repéré avec sa position, sans confondre avec le reste', async () => {
  const list = await loadWords('en');
  const res = await checkPhrase('abandon banane abandon abandon abandon abandon abandon abandon abandon abandon abandon about', list);
  assert.equal(res.countOk, true);
  assert.deepEqual(res.unknown, [{ word: 'banane', at: 1 }]);
  assert.equal(res.checksumOk, false);
  assert.equal(res.entropy, null);
});

test('nombre de mots invalide — distinct d’un mot inconnu et d’une somme fausse', async () => {
  const list = await loadWords('en');
  const res = await checkPhrase('abandon abandon about', list);
  assert.equal(res.count, 3);
  assert.equal(res.countOk, false);
  assert.deepEqual(res.unknown, []);
  assert.equal(res.ok, false);
});

test('phrase vide — refus net, pas d’exception', async () => {
  const list = await loadWords('en');
  const res = await checkPhrase('   \n\t  ', list);
  assert.equal(res.count, 0);
  assert.equal(res.countOk, false);
  await assert.rejects(() => phraseToSeed('   '), /.+/);
});

test('découpage — casse, espaces multiples, retours à la ligne et espace idéographique', () => {
  assert.deepEqual(splitPhrase('  Abandon\n\tABOUT   zoo　legal '), ['abandon', 'about', 'zoo', 'legal']);
  assert.equal(normalizePhrase(' Abandon   about '), 'abandon about');
  assert.deepEqual(splitPhrase(''), []);
  assert.deepEqual(splitPhrase(null), []);
});

/* ------------------------- Entrée hostile ------------------------------ */

test('entrée hostile — un collage géant est refusé, l’onglet ne part pas en boucle', async () => {
  const list = await loadWords('en');
  const flood = 'abandon '.repeat(MAX_PHRASE_CHARS);       // ~8× le plafond
  assert.ok(flood.length > MAX_PHRASE_CHARS);
  await assert.rejects(() => checkPhrase(flood, list), (e) => e.code === 'tooLong');
  await assert.rejects(() => phraseToSeed('abandon', 'x'.repeat(MAX_PHRASE_CHARS + 1)), (e) => e.code === 'tooLong');
});

test('entrée hostile — pollution de prototype : __proto__ est un mot inconnu, rien de plus', async () => {
  const list = await loadWords('en');
  const index = wordIndex(list);
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']) {
    assert.equal(index.get(key), undefined, `${key} ne doit pas être un mot`);
  }
  const res = await checkPhrase('__proto__ constructor prototype toString valueOf abandon abandon abandon abandon abandon abandon about', list);
  assert.equal(res.unknown.length, 5);
  assert.equal(res.ok, false);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('entrée hostile — entropie de travers, liste de mots de travers', async () => {
  const list = await loadWords('en');
  await assert.rejects(() => entropyToWords(new Uint8Array(15), list), (e) => e.code === 'badEntropyLength');
  await assert.rejects(() => entropyToWords(new Uint8Array(0), list), (e) => e.code === 'badEntropyLength');
  await assert.rejects(() => entropyToWords('00', list), (e) => e.code === 'badEntropyType');
  await assert.rejects(() => entropyToWords(new Uint8Array(16), ['a', 'b']), (e) => e.code === 'badWordlist');
  await assert.rejects(() => entropyToWords(new Uint8Array(16), null), (e) => e.code === 'badWordlist');
  await assert.rejects(() => wordsToEntropy([2048, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), (e) => e.code === 'badIndex');
  await assert.rejects(() => wordsToEntropy([-1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), (e) => e.code === 'badIndex');
  await assert.rejects(() => wordsToEntropy([0, 0, 0]), (e) => e.code === 'badWordCount');
});

test('entrée hostile — de l’hexadécimal invalide ne devient jamais une phrase', () => {
  assert.throws(() => hexToBytes('zz'.repeat(16)));
  assert.throws(() => hexToBytes('abc'));
  // Un hexadécimal valide mais d’une longueur non prévue est refusé plus loin.
  assert.equal(hexToBytes('00'.repeat(17)).length, 17);
});
