/* La compression, sous Node : `CompressionStream` et `DecompressionStream` y
   sont natifs depuis la 18, donc ce ne sont pas des simulacres qui sont
   testés ici mais la même API que le navigateur emploie.

   Ce qui compte : les allers-retours dans les trois formats, la
   reconnaissance de l'enveloppe, et surtout le refus des entrées hostiles —
   une bombe de décompression et un flux tronqué. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, deflateSync, deflateRawSync } from 'node:zlib';

import {
  FORMATS, MAX_INPUT, blobToBase64, compress, decompress, decompressAuto,
  isFormat, isSupported, measure, outputName, sniffFormat,
} from '../public/js/lib/compress.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const enc = new TextEncoder();
const dec = new TextDecoder();
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());

test('les formats annoncés sont ceux que la plateforme accepte', () => {
  assert.deepEqual([...FORMATS], ['gzip', 'deflate', 'deflate-raw']);
  assert.ok(isFormat('gzip') && isFormat('deflate-raw'));
  assert.ok(!isFormat('brotli') && !isFormat('') && !isFormat(null));
  assert.ok(isSupported(), 'CompressionStream absent de ce Node');
});

test('aller-retour dans les trois formats', async () => {
  const source = 'Où est passé le café ? '.repeat(200);
  for (const format of FORMATS) {
    const packed = await compress(format, enc.encode(source));
    assert.ok(packed.after < packed.before, `${format} devrait gagner sur du texte répétitif`);
    const back = await decompress(format, packed.blob);
    assert.equal(dec.decode(await bytesOf(back.blob)), source, format);
    assert.equal(back.after, enc.encode(source).length);
  }
});

test('ce que produit Node se relit ici, et inversement', async () => {
  const source = enc.encode('un contenu produit par zlib, pas par nous'.repeat(50));
  const pairs = [['gzip', gzipSync], ['deflate', deflateSync], ['deflate-raw', deflateRawSync]];
  for (const [format, fn] of pairs) {
    const back = await decompress(format, new Uint8Array(fn(Buffer.from(source))));
    assert.deepEqual(await bytesOf(back.blob), source, format);
  }
  /* Et dans l'autre sens : zlib relit ce que CompressionStream écrit. */
  const mine = await compress('gzip', source);
  const roundtrip = await decompress('gzip', mine.blob);
  assert.deepEqual(await bytesOf(roundtrip.blob), source);
});

test('l’entrée vide reste une entrée valide', async () => {
  const packed = await compress('gzip', new Uint8Array(0));
  assert.equal(packed.before, 0);
  assert.ok(packed.after > 0, 'un en-tête gzip est écrit même sans contenu');
  const back = await decompress('gzip', packed.blob);
  assert.equal(back.after, 0);
});

test('sniffFormat reconnaît gzip et zlib, et ne devine rien d’autre', () => {
  assert.equal(sniffFormat(new Uint8Array(gzipSync(Buffer.from('x')))), 'gzip');
  assert.equal(sniffFormat(new Uint8Array(deflateSync(Buffer.from('x')))), 'deflate');
  /* Un flux nu ne porte aucune signature : ne rien affirmer est la bonne
     réponse. */
  assert.equal(sniffFormat(Uint8Array.of(0xff, 0xff, 0xff)), null);
  assert.equal(sniffFormat(Uint8Array.of(0x1f)), null, 'trop court');
  assert.equal(sniffFormat('1f8b'), null, 'une chaîne n’est pas des octets');
  assert.equal(sniffFormat(null), null);
});

test('decompressAuto retrouve le format tout seul', async () => {
  for (const [format, fn] of [['gzip', gzipSync], ['deflate', deflateSync], ['deflate-raw', deflateRawSync]]) {
    const out = await decompressAuto(new Uint8Array(fn(Buffer.from('bonjour'.repeat(20)))));
    assert.equal(out.format, format);
    assert.equal(dec.decode(await bytesOf(out.blob)), 'bonjour'.repeat(20));
  }
});

/* ------------------------------------------------ les entrées hostiles */

test('une bombe de décompression est arrêtée, pas avalée', async () => {
  /* 64 Mio de zéros tiennent dans quelques dizaines de kilo-octets une fois
     gzippés : c'est exactement la forme d'une bombe. */
  const bomb = new Uint8Array(gzipSync(Buffer.alloc(64 * 1024 * 1024)));
  assert.ok(bomb.length < 256 * 1024, 'la bombe doit être petite pour être une bombe');

  await assert.rejects(
    () => decompress('gzip', bomb, { maxOutput: 1024 * 1024 }),
    (e) => e.code === 'tooBig',
    'le plafond doit couper la décompression',
  );
  /* Sous le plafond, la même archive passe : la garde borne, elle n'interdit
     pas. */
  const ok = await decompress('gzip', bomb, { maxOutput: 128 * 1024 * 1024 });
  assert.equal(ok.after, 64 * 1024 * 1024);
});

test('decompressAuto ne relance pas les essais sur un plafond dépassé', async () => {
  const bomb = new Uint8Array(gzipSync(Buffer.alloc(8 * 1024 * 1024)));
  await assert.rejects(
    () => decompressAuto(bomb, { maxOutput: 4096 }),
    (e) => e.code === 'tooBig',
  );
});

test('un flux tronqué, du bruit, un format faux : un refus, pas un plantage', async () => {
  const packed = new Uint8Array(gzipSync(Buffer.from('un contenu quelconque'.repeat(40))));

  await assert.rejects(() => decompress('gzip', packed.slice(0, packed.length - 5)),
    (e) => e.code === 'corrupt', 'flux tronqué');

  const flipped = packed.slice();
  flipped[flipped.length - 3] ^= 0xff;                 // le CRC ne colle plus
  await assert.rejects(() => decompress('gzip', flipped), (e) => e.code === 'corrupt', 'CRC faux');

  await assert.rejects(() => decompress('gzip', enc.encode('ceci n’est pas une archive')),
    (e) => e.code === 'corrupt', 'du texte brut');

  await assert.rejects(() => decompressAuto(enc.encode('rien de compressé ici du tout')),
    (e) => e.code === 'corrupt', 'aucun format ne marche');

  /* Le mauvais format annoncé sur un vrai flux : refus aussi. */
  await assert.rejects(() => decompress('deflate-raw', packed), (e) => e.code === 'corrupt');
});

test('les entrées invalides sont refusées avant tout travail', async () => {
  await assert.rejects(() => compress('brotli', enc.encode('x')), (e) => e.code === 'badFormat');
  await assert.rejects(() => decompress('__proto__', enc.encode('x')), (e) => e.code === 'badFormat');
  await assert.rejects(() => compress('gzip', 'une chaîne'), (e) => e.code === 'badInput');
  await assert.rejects(() => compress('gzip', { size: 10 }), (e) => e.code === 'badInput');
  /* Un objet piégé ne doit pas être pris pour un Blob. */
  await assert.rejects(() => compress('gzip', { __proto__: null, size: 1 }), (e) => e.code === 'badInput');
  assert.equal(Object.prototype.polluted, undefined);
});

test('une entrée plus grande que le plafond est refusée sans être lue', async () => {
  /* Un Blob paresseux : sa taille dépasse le plafond, son contenu n'existe
     pas. Si le module le lisait avant de vérifier, le test le dirait. */
  const huge = { size: MAX_INPUT + 1 };
  Object.setPrototypeOf(huge, Blob.prototype);
  await assert.rejects(() => compress('gzip', huge), (e) => e.code === 'inputTooBig');
  await assert.rejects(() => decompress('gzip', huge), (e) => e.code === 'inputTooBig');
});

test('un abandon en cours de route est distingué d’une erreur', async () => {
  const packed = new Uint8Array(gzipSync(Buffer.alloc(8 * 1024 * 1024)));
  await assert.rejects(
    () => decompress('gzip', packed, { shouldStop: () => true }),
    (e) => e.name === 'AbortError',
  );
});

/* ------------------------------------------------------ mesures et noms */

test('measure dit ce qui est gagné, et aussi ce qui est perdu', () => {
  const won = measure(1000, 250);
  assert.equal(won.saved, 0.75);
  assert.equal(won.ratio, 0.25);
  assert.equal(won.delta, -750);
  assert.equal(won.grew, false);

  const lost = measure(10, 30);
  assert.equal(lost.grew, true);
  assert.equal(lost.saved, -2);

  /* Rien à diviser : aucune exception, aucun NaN affiché à l'utilisateur. */
  const empty = measure(0, 20);
  assert.equal(empty.saved, 0);
  assert.equal(empty.ratio, Infinity);
  assert.equal(measure(0, 0).ratio, 1);
  assert.equal(measure(NaN, -5).before, 0);
  assert.equal(measure(NaN, -5).after, 0);
});

test('outputName nettoie un nom venu d’un fichier déposé', () => {
  assert.equal(outputName('notes.txt', 'gzip', true), 'notes.txt.gz');
  assert.equal(outputName('notes.txt', 'deflate', true), 'notes.txt.zz');
  assert.equal(outputName('notes.txt', 'deflate-raw', true), 'notes.txt.deflate');
  assert.equal(outputName('notes.txt.gz', 'gzip', false), 'notes.txt');
  assert.equal(outputName('archive.deflate', 'deflate-raw', false), 'archive');
  assert.equal(outputName('sans-extension', 'gzip', false), 'sans-extension.out');

  /* Traversée de dossier, nom caché, caractères de contrôle, nom vide. */
  assert.equal(outputName('../../etc/passwd', 'gzip', true), '_.._etc_passwd.gz');
  assert.equal(outputName('...', 'gzip', true), 'data.gz');
  assert.equal(outputName('', 'gzip', true), 'data.gz');
  assert.equal(outputName(null, 'gzip', true), 'data.gz');
  assert.equal(outputName('a b\nc', 'gzip', true), 'abc.gz');
  assert.ok(!outputName('x'.repeat(500), 'gzip', true).includes('x'.repeat(201)));
  /* Un format inconnu ne fait pas fabriquer une extension inconnue. */
  assert.equal(outputName('f', 'brotli', true), 'f.gz');
});

test('blobToBase64 rend le même Base64 que btoa, et borne l’affichage', async () => {
  const bytes = Uint8Array.from({ length: 300000 }, (_, i) => i % 251);
  const blob = new Blob([bytes]);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  assert.equal(await blobToBase64(blob), btoa(bin));

  /* Le découpage par morceaux ne doit pas glisser de remplissage au milieu. */
  assert.ok(!(await blobToBase64(blob)).slice(0, -2).includes('='));

  await assert.rejects(() => blobToBase64(blob, 1024), (e) => e.code === 'b64TooBig');
  await assert.rejects(() => blobToBase64('pas un blob'), (e) => e.code === 'badInput');
});
