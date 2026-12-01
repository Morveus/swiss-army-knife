/* La vérification d'empreinte de fichier (ticket #42).

   Deux choses sont en jeu, et elles se testent différemment :

   - les primitives, écrites à la main faute d'API incrémentale dans le
     navigateur. Elles sont confrontées aux vecteurs officiels (RFC 1321 pour
     MD5, FIPS 180-4 pour SHA-1 et SHA-2) puis, sur des tailles choisies pour
     tomber pile sur les frontières de bloc et de bourrage, à WebCrypto —
     c'est-à-dire à une implémentation qui, elle, n'est pas la nôtre ;
   - la lecture de ce qui est collé, qui est de l'entrée hostile : une ligne
     de `sha256sum` peut venir de n'importe où. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

import {
  ALGOS, HEX_LENGTHS, MAX_ENTRIES, algoFromHex, createDigest, digestBytes,
  hashBlob, isWeak, matchChecksums, parseChecksumFile, parseChecksumLine,
  parseExpected, sameDigest, toHex,
} from '../public/js/lib/digest-stream.js';
import { md5 } from '../public/js/lib/md5.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const enc = new TextEncoder();
const bytes = (s) => enc.encode(s);

/* ------------------------------------------------- les vecteurs officiels */

test('MD5 — les vecteurs de la RFC 1321, annexe A.5', () => {
  const vectors = [
    ['', 'd41d8cd98f00b204e9800998ecf8427e'],
    ['a', '0cc175b9c0f1b6a831c399e269772661'],
    ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
    ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
    ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', 'd174ab98d277d9f5a5611c2c9f419d9f'],
    ['1234567890'.repeat(8), '57edf4a22be3c955ac49da2e2107b67a'],
  ];
  for (const [input, expected] of vectors) assert.equal(digestBytes('MD5', bytes(input)), expected);
});

test('SHA-1 et SHA-2 — les vecteurs de FIPS 180-4', () => {
  const vectors = [
    ['SHA-1', 'abc', 'a9993e364706816aba3e25717850c26c9cd0d89d'],
    ['SHA-1', 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '84983e441c3bd26ebaae4aa1f95129e5e54670f1'],
    ['SHA-256', 'abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['SHA-256', 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['SHA-384', 'abc',
      'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7'],
    ['SHA-512', 'abc',
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f'],
    ['SHA-512', 'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu',
      '8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909'],
  ];
  for (const [algo, input, expected] of vectors) assert.equal(digestBytes(algo, bytes(input)), expected);
});

test('la longueur du message vide est bourrée correctement', async () => {
  for (const algo of ALGOS) {
    if (algo === 'MD5') { assert.equal(digestBytes(algo, new Uint8Array(0)), 'd41d8cd98f00b204e9800998ecf8427e'); continue; }
    const ref = toHex(new Uint8Array(await webcrypto.subtle.digest(algo, new Uint8Array(0))));
    assert.equal(digestBytes(algo, new Uint8Array(0)), ref);
  }
});

/* ---------------------------------------------- confrontation à WebCrypto */

/** Les tailles qui font trébucher un bourrage : autour du bloc (64 ou 128
    octets) et autour du seuil où la longueur ne tient plus dans le dernier
    bloc. */
const SIZES = [1, 55, 56, 57, 63, 64, 65, 111, 112, 113, 119, 120, 127, 128, 129, 1000, 4096, 10000];

test('SHA-1/256/384/512 — même résultat que WebCrypto, toutes tailles limites', async () => {
  for (const algo of ALGOS.filter((a) => a !== 'MD5')) {
    for (const n of SIZES) {
      const data = new Uint8Array(n);
      for (let i = 0; i < n; i++) data[i] = (i * 31 + 7) & 0xff;
      const ref = toHex(new Uint8Array(await webcrypto.subtle.digest(algo, data)));
      assert.equal(digestBytes(algo, data), ref, `${algo} sur ${n} octets`);
    }
  }
});

test('MD5 — même résultat que l’implémentation en un coup déjà au dépôt', () => {
  for (const n of SIZES) {
    const data = new Uint8Array(n);
    for (let i = 0; i < n; i++) data[i] = (i * 17 + 3) & 0xff;
    assert.equal(digestBytes('MD5', data), toHex(md5(data)));
  }
});

test('le découpage en morceaux ne change jamais le résultat', async () => {
  const data = new Uint8Array(5000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 13) & 0xff;
  for (const algo of ALGOS) {
    const whole = digestBytes(algo, data);
    for (const chunk of [1, 3, 63, 64, 65, 127, 128, 129, 4096]) {
      const state = createDigest(algo);
      for (let i = 0; i < data.length; i += chunk) state.update(data.subarray(i, Math.min(i + chunk, data.length)));
      assert.equal(toHex(state.digest()), whole, `${algo} par morceaux de ${chunk}`);
    }
  }
});

test('hashBlob — lecture en flux d’un Blob, morceau par morceau', async () => {
  const payload = new Uint8Array(300000);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 7) & 0xff;
  const blob = new Blob([payload]);
  const seen = [];
  const hex = await hashBlob('SHA-256', blob, { chunkSize: 65536, onProgress: (d, tot) => seen.push([d, tot]) });
  assert.equal(hex, digestBytes('SHA-256', payload));
  assert.deepEqual(seen.at(0), [0, payload.length]);
  assert.deepEqual(seen.at(-1), [payload.length, payload.length]);
  assert.ok(seen.length > 3, 'la progression est rendue au fil des morceaux');
});

test('hashBlob — un blob vide reste calculable, et l’abandon est net', async () => {
  assert.equal(await hashBlob('SHA-256', new Blob([])), digestBytes('SHA-256', new Uint8Array(0)));
  await assert.rejects(
    () => hashBlob('SHA-256', new Blob([new Uint8Array(200000)]), { chunkSize: 65536, shouldStop: () => true }),
    (e) => e.name === 'AbortError',
  );
});

test('createDigest — un algorithme inconnu est refusé, et l’état ne se rejoue pas', () => {
  for (const bad of ['sha256', 'SHA-224', '__proto__', 'constructor', null, 42, {}]) {
    assert.throws(() => createDigest(bad), TypeError);
  }
  const d = createDigest('SHA-256');
  d.digest();
  assert.throws(() => d.digest(), TypeError);
  assert.throws(() => d.update(new Uint8Array(1)), TypeError);
  assert.throws(() => createDigest('SHA-256').update('abc'), TypeError);
});

/* ------------------------------------------- l’empreinte annoncée, collée */

test('algoFromHex — la longueur désigne l’algorithme, et rien d’autre', () => {
  assert.equal(algoFromHex('0'.repeat(32)), 'MD5');
  assert.equal(algoFromHex('0'.repeat(40)), 'SHA-1');
  assert.equal(algoFromHex('0'.repeat(64)), 'SHA-256');
  assert.equal(algoFromHex('0'.repeat(96)), 'SHA-384');
  assert.equal(algoFromHex('0'.repeat(128)), 'SHA-512');
  for (const n of [0, 31, 33, 63, 65, 127, 129]) assert.equal(algoFromHex('0'.repeat(n)), null);
  assert.equal(algoFromHex(null), null);
  assert.equal(algoFromHex(undefined), null);
  assert.deepEqual(Object.keys(HEX_LENGTHS).sort(), ['128', '32', '40', '64', '96']);
});

const SHA256_ZERO = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

test('parseExpected — empreinte nue, casse, espaces et séparateurs', () => {
  assert.deepEqual(parseExpected(SHA256_ZERO.toUpperCase()), { hex: SHA256_ZERO, algo: 'SHA-256', name: '' });
  assert.deepEqual(parseExpected(`  ${SHA256_ZERO}  \n`), { hex: SHA256_ZERO, algo: 'SHA-256', name: '' });
  assert.deepEqual(parseExpected('D41D8C:D9-8F00 B204E9800998ECF8427E'),
    { hex: 'd41d8cd98f00b204e9800998ecf8427e', algo: 'MD5', name: '' });
  assert.equal(parseExpected('pas une empreinte'), null);
  assert.equal(parseExpected(`${SHA256_ZERO}ff`), null, 'une longueur inconnue est refusée');
  assert.equal(parseExpected(''), null);
  assert.equal(parseExpected(null), null);
});

test('parseExpected — une ligne de sha256sum : l’empreinte et le nom en sortent', () => {
  assert.deepEqual(parseExpected(`${SHA256_ZERO}  debian.iso`),
    { hex: SHA256_ZERO, algo: 'SHA-256', name: 'debian.iso' });
  assert.deepEqual(parseExpected(`${SHA256_ZERO} *debian.iso`),
    { hex: SHA256_ZERO, algo: 'SHA-256', name: 'debian.iso' });
  assert.deepEqual(parseExpected(`${SHA256_ZERO}  ./sous/dossier/x.bin`),
    { hex: SHA256_ZERO, algo: 'SHA-256', name: 'sous/dossier/x.bin' });
  assert.deepEqual(parseExpected(`SHA256 (mon fichier.iso) = ${SHA256_ZERO}`),
    { hex: SHA256_ZERO, algo: 'SHA-256', name: 'mon fichier.iso' });
  // Étiquette et longueur en désaccord : la ligne est cassée, on ne devine pas.
  assert.equal(parseExpected(`SHA512 (x) = ${SHA256_ZERO}`), null);
});

test('sameDigest — insensible à la casse et aux espaces, et binaire', () => {
  assert.equal(sameDigest(SHA256_ZERO, SHA256_ZERO.toUpperCase()), true);
  assert.equal(sameDigest(SHA256_ZERO, ` ${SHA256_ZERO.slice(0, 8)} ${SHA256_ZERO.slice(8)} `), true);
  assert.equal(sameDigest(SHA256_ZERO, `${SHA256_ZERO.slice(0, 63)}6`), false);
  assert.equal(sameDigest(SHA256_ZERO, SHA256_ZERO.slice(0, 32)), false, 'un préfixe ne correspond pas');
  assert.equal(sameDigest('', ''), false, 'rien ne correspond à rien');
  assert.equal(sameDigest(null, undefined), false);
});

/* ------------------------------------------------ le fichier de sommes */

test('parseChecksumFile — lignes utiles, commentaires, lignes cassées', () => {
  const md5hex = 'd41d8cd98f00b204e9800998ecf8427e';
  const text = [
    '# SHA256SUMS produit par le projet',
    '',
    `${SHA256_ZERO}  image.iso`,
    `${md5hex} *vieux.bin`,
    'ceci n’est pas une ligne de somme',
    `${SHA256_ZERO}`,                       // sans nom : inutilisable ici
    `SHA1 (t.txt) = ${'a'.repeat(40)}`,
  ].join('\n');
  const out = parseChecksumFile(text);
  assert.deepEqual(out.entries.map((e) => [e.name, e.algo, e.binary]), [
    ['image.iso', 'SHA-256', false],
    ['vieux.bin', 'MD5', true],
    ['t.txt', 'SHA-1', false],
  ]);
  assert.deepEqual(out.errors.map((e) => e.reason), ['badFormat', 'noName']);
  assert.equal(out.truncated, false);
});

test('matchChecksums — les quatre issues possibles, et le verdict global', () => {
  const expected = [
    { name: 'a.bin', hex: SHA256_ZERO },
    { name: 'b.bin', hex: `${SHA256_ZERO.slice(0, 63)}6` },
    { name: 'absent.bin', hex: SHA256_ZERO },
  ];
  const computed = [
    { name: 'a.bin', hex: SHA256_ZERO.toUpperCase() },
    { name: 'b.bin', hex: SHA256_ZERO },
    { name: 'en-trop.bin', hex: SHA256_ZERO },
  ];
  const r = matchChecksums(computed, expected);
  assert.deepEqual(r.rows.map((x) => [x.name, x.status]), [
    ['a.bin', 'match'], ['b.bin', 'mismatch'], ['absent.bin', 'missing'], ['en-trop.bin', 'extra'],
  ]);
  assert.equal(r.ok, false);
  assert.deepEqual([r.matched, r.mismatched, r.missing, r.extra], [1, 1, 1, 1]);

  const good = matchChecksums([{ name: 'a.bin', hex: SHA256_ZERO }], [{ name: 'a.bin', hex: SHA256_ZERO }]);
  assert.equal(good.ok, true);
  assert.equal(matchChecksums([], []).ok, false, 'aucune ligne : rien n’est prouvé');
});

/* --------------------------------------------------------- entrée hostile */

test('entrée hostile — bornes, ligne interminable, fichier démesuré', () => {
  assert.equal(parseChecksumLine('a'.repeat(100000)), null);
  // Une ligne plus longue que la borne n'est plus lue comme une ligne de
  // sommes : il reste l'empreinte, sans nom, et surtout pas de plantage.
  assert.deepEqual(parseExpected(`${'0'.repeat(64)}${' '.repeat(9000)}nom`),
    { hex: '0'.repeat(64), algo: 'SHA-256', name: '' });

  // Un fichier de sommes de plusieurs centaines de milliers de lignes ne doit
  // ni tout absorber ni partir en récursion : il est tronqué, et il le dit.
  const many = `${SHA256_ZERO}  f\n`.repeat(MAX_ENTRIES + 500);
  const started = Date.now();
  const out = parseChecksumFile(many);
  assert.equal(out.truncated, true);
  assert.ok(out.entries.length <= MAX_ENTRIES);
  assert.ok(Date.now() - started < 5000, 'la lecture reste linéaire');

  // Plus grand que MAX_PASTE : coupé avant même d'être découpé en lignes.
  assert.equal(parseChecksumFile('x'.repeat(5 * 1024 * 1024)).truncated, true);
});

test('entrée hostile — aucune pollution de prototype par les noms de fichiers', () => {
  const text = [
    `${SHA256_ZERO}  __proto__`,
    `${SHA256_ZERO}  constructor`,
    `${SHA256_ZERO}  prototype`,
  ].join('\n');
  const parsed = parseChecksumFile(text);
  assert.equal(parsed.entries.length, 3);
  const r = matchChecksums([{ name: '__proto__', hex: SHA256_ZERO }], parsed.entries);
  assert.equal(r.matched, 1);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(({}).name, undefined);

  // Le parseur d'empreinte collée ne construit jamais d'objet depuis la clé.
  assert.equal(parseExpected('__proto__'), null);
  assert.equal(parseExpected('{"__proto__":{"polluted":1}}'), null);
  assert.equal(Object.prototype.polluted, undefined);
});

test('entrée hostile — un nom de fichier ne peut pas devenir un lien ni un ordre', () => {
  const nasty = `${SHA256_ZERO}  javascript:alert(1)`;
  assert.equal(parseChecksumLine(nasty).name, 'javascript:alert(1)',
    'le nom est conservé tel quel, comme du texte — c’est l’affichage qui n’en fait jamais un href');

  // Les caractères de commande, eux, sont retirés : ils ne servent qu'à
  // brouiller ce qui est affiché.
  const sneaky = parseChecksumLine(`${SHA256_ZERO}  a\u0007b\u0000c`);
  assert.equal(sneaky.name, 'abc');

  // Une ligne truffée de blancs et de guillemets ne fabrique pas d'entrée.
  assert.equal(parseChecksumLine('"; rm -rf /"'), null);
  assert.equal(parseChecksumLine(' '.repeat(50)), null);
});

/* ------------------------------------------------------- inscription */

test('l’outil est inscrit au catalogue, dans les deux langues', () => {
  const tool = TOOLS.find((x) => x.id === 'file-verify');
  assert.ok(tool, 'file-verify absent du registre');
  assert.equal(tool.category, 'crypto');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.file-verify.${suffix}`]);
    assert.ok(FR[`tool.file-verify.${suffix}`]);
  }
  for (const key of ['fv.match', 'fv.mismatch', 'fv.allMatch', 'fv.someFail', 'fv.weak']) {
    assert.ok(EN[key] && FR[key], `clé ${key} manquante`);
  }
});

test('MD5 et SHA-1 sont signalés comme ne prouvant rien', () => {
  assert.equal(isWeak('MD5'), true);
  assert.equal(isWeak('SHA-1'), true);
  assert.equal(isWeak('SHA-256'), false);
  for (const lang of [EN, FR]) assert.match(lang['fv.weak'], /\{algo\}/);
});
