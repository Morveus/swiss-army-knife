/* Le générateur d'octets aléatoires.

   Le tirage lui-même n'est pas testable — un octet aléatoire n'a pas de valeur
   attendue. Ce qui l'est, et ce que ce fichier couvre : le découpage en
   tranches de 65 536 octets (la limite de `crypto.getRandomValues`), les mises
   en forme et leurs vecteurs officiels (RFC 4648), les bornes, et la saisie
   hostile qui arrive du champ ou du `localStorage`. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  CHUNK, FORMATS, MAX_BYTES, MAX_COUNT, MAX_TOTAL, PREVIEW_CHARS,
  clampCount, clampInt, clampLength, entropyBits, format, level,
  normalizeFormat, preview, randomBytes, toArray, toBase32, toBase64, toBase64Url, toHex,
} from '../public/js/lib/random-bytes.js';

const bytes = (...v) => new Uint8Array(v);
const ascii = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

/* ------------------------------- Le tirage -------------------------------- */

test('tirage — remplissage par tranches d’au plus 65 536 octets', () => {
  const seen = [];
  const fill = (view) => { seen.push(view.length); view.fill(7); };

  assert.equal(randomBytes(10, fill).length, 10);
  assert.deepEqual(seen, [10]);

  seen.length = 0;
  const big = randomBytes(MAX_BYTES, fill);
  assert.equal(big.length, MAX_BYTES);
  assert.ok(seen.every((n) => n <= CHUNK), 'aucun appel au-delà du plafond WebCrypto');
  assert.equal(seen.reduce((a, b) => a + b, 0), MAX_BYTES, 'tout le tampon est rempli');
  assert.ok(big.every((b) => b === 7), 'aucun octet laissé à zéro');
});

test('tirage — la source réelle est crypto.getRandomValues, jamais Math.random', () => {
  const out = randomBytes(64);
  assert.equal(out.length, 64);
  assert.ok(out instanceof Uint8Array);
  // Deux tirages identiques sur 64 octets : 2^-512. Un générateur figé, lui,
  // se ferait prendre ici.
  assert.notDeepEqual([...randomBytes(64)], [...out]);

  const src = readFileSync(fileURLToPath(new URL('../public/js/lib/random-bytes.js', import.meta.url)), 'utf8');
  assert.doesNotMatch(src, /Math\.random\s*\(/, 'Math.random n’a rien à faire ici');
  assert.match(src, /crypto\.getRandomValues/);
});

test('tirage — une longueur absurde ne fait pas exploser le tampon', () => {
  assert.equal(randomBytes(-5).length, 0);
  assert.equal(randomBytes('abc').length, 0);
  assert.equal(randomBytes(Infinity).length, 0, 'une valeur non finie retombe sur le défaut');
  assert.equal(randomBytes(1e12).length, MAX_BYTES);
});

/* ----------------------------- Mises en forme ----------------------------- */

test('hexadécimal — remplissage à deux chiffres, et variante majuscule', () => {
  assert.equal(toHex(bytes(0, 1, 15, 16, 255)), '00010f10ff');
  assert.equal(toHex(bytes(0, 1, 15, 16, 255), true), '00010F10FF');
  assert.equal(toHex(bytes()), '');
});

test('base64 — vecteurs de la RFC 4648, et variante URL sans remplissage', () => {
  assert.equal(toBase64(ascii('')), '');
  assert.equal(toBase64(ascii('f')), 'Zg==');
  assert.equal(toBase64(ascii('fo')), 'Zm8=');
  assert.equal(toBase64(ascii('foo')), 'Zm9v');
  assert.equal(toBase64(ascii('foobar')), 'Zm9vYmFy');

  // Les deux octets qui distinguent les deux alphabets : 0xfb 0xff -> +/
  assert.equal(toBase64(bytes(0xfb, 0xff, 0xbf)), '+/+/');
  assert.equal(toBase64Url(bytes(0xfb, 0xff, 0xbf)), '-_-_');
  const url = toBase64Url(ascii('f'));
  assert.ok(!url.includes('=') && !url.includes('+') && !url.includes('/'));
});

test('base64 — un gros tampon ne sature pas la pile d’appels', () => {
  const big = new Uint8Array(MAX_BYTES).fill(0x41);
  assert.equal(toBase64(big).length, Math.ceil(MAX_BYTES / 3) * 4);
});

test('base32 — vecteurs de la RFC 4648, remplissage compris', () => {
  assert.equal(toBase32(ascii('')), '');
  assert.equal(toBase32(ascii('f')), 'MY======');
  assert.equal(toBase32(ascii('fo')), 'MZXQ====');
  assert.equal(toBase32(ascii('foo')), 'MZXW6===');
  assert.equal(toBase32(ascii('foob')), 'MZXW6YQ=');
  assert.equal(toBase32(ascii('fooba')), 'MZXW6YTB');
  assert.equal(toBase32(ascii('foobar')), 'MZXW6YTBOI======');

  assert.equal(toBase32(ascii('foobar'), false), 'MZXW6YTBOI');
  assert.equal(toBase32(bytes(0xff, 0xff, 0xff, 0xff, 0xff)), '77777777');
  assert.match(toBase32(new Uint8Array(64).fill(0xab)), /^[A-Z2-7]+=*$/, 'alphabet RFC 4648 §6');
});

test('tableau d’octets — une ligne courte, puis des lignes de douze', () => {
  assert.equal(toArray(bytes()), '[]');
  assert.equal(toArray(bytes(0, 171, 255)), '[0x00, 0xab, 0xff]');

  const long = toArray(new Uint8Array(30).fill(1));
  const lines = long.split('\n');
  assert.equal(lines[0], '[');
  assert.equal(lines.at(-1), ']');
  assert.equal(lines.length, 5, '30 octets tiennent sur trois lignes de douze');
  assert.equal(lines[1].trim().split(', ').length, 12);
  assert.equal(lines.at(-2).trim().split(', ').length, 6);
  assert.equal((long.match(/0x01/g) || []).length, 30);
});

test('format — chaque nom rend sa mise en forme, et rien d’autre ne passe', () => {
  const b = ascii('foobar');
  assert.deepEqual(FORMATS, ['hex', 'hexUpper', 'base64', 'base64url', 'base32', 'array']);
  assert.equal(format(b, 'hex'), '666f6f626172');
  assert.equal(format(b, 'hexUpper'), '666F6F626172');
  assert.equal(format(b, 'base64'), 'Zm9vYmFy');
  assert.equal(format(b, 'base64url'), 'Zm9vYmFy');
  assert.equal(format(b, 'base32'), 'MZXW6YTBOI======');
  assert.equal(format(b, 'array'), '[0x66, 0x6f, 0x6f, 0x62, 0x61, 0x72]');
});

/* -------------------------------- Entropie -------------------------------- */

test('entropie — huit bits par octet, aux seuils du générateur de mots de passe', () => {
  assert.equal(entropyBits(16), 128);
  assert.equal(entropyBits(32), 256);
  assert.equal(entropyBits('abc'), 0);
  assert.equal(level(entropyBits(16)), 'ok');
  assert.equal(level(entropyBits(13)), 'ok');     // 104 bits
  assert.equal(level(entropyBits(12)), 'warn');   // 96 bits
  assert.equal(level(entropyBits(8)), 'danger');  // 64 bits
});

/* --------------------------- Bornes et hostilité -------------------------- */

test('bornes — longueur, quantité et budget total', () => {
  assert.equal(clampLength(32), 32);
  assert.equal(clampLength(0), 1);
  assert.equal(clampLength(MAX_BYTES * 4), MAX_BYTES);
  assert.equal(clampLength(3.6), 4, 'un champ nombre peut porter une décimale');

  assert.equal(clampCount(5, 32), 5);
  assert.equal(clampCount(1000, 32), MAX_COUNT);
  // Le budget prime sur le plafond : 64 Kio par valeur, 1 Mio en tout.
  assert.equal(clampCount(MAX_COUNT, MAX_BYTES), MAX_TOTAL / MAX_BYTES);
  assert.ok(clampCount(MAX_COUNT, MAX_BYTES) * MAX_BYTES <= MAX_TOTAL);
  assert.equal(clampCount(0, 32), 1);
});

test('entrée hostile — champ forgé, réglage empoisonné, pollution de prototype', () => {
  // Ce que le champ nombre peut réellement porter, y compris collé.
  for (const junk of ['', ' ', 'abc', '1e999', '-1e999', 'NaN', '0x10', '9'.repeat(400), null, undefined, {}, []]) {
    const len = clampLength(junk);
    assert.ok(Number.isInteger(len) && len >= 1 && len <= MAX_BYTES, `longueur invalide pour ${JSON.stringify(junk)}`);
    const n = clampCount(junk, len);
    assert.ok(Number.isInteger(n) && n >= 1 && n <= MAX_COUNT, `quantité invalide pour ${JSON.stringify(junk)}`);
  }
  assert.equal(clampInt('__proto__', 1, 10, 3), 3, 'une saisie illisible retombe sur le défaut');

  // Le format vient du localStorage : il est réputé forgé. Aucune indexation
  // d'objet, donc aucune clé de prototype atteignable.
  const b = ascii('foobar');
  for (const junk of ['__proto__', 'constructor', 'prototype', 'toString', 'HEX', '', null, undefined, 42, {}]) {
    assert.equal(normalizeFormat(junk), 'hex', `format inconnu accepté : ${String(junk)}`);
    assert.equal(format(b, junk), '666f6f626172');
  }
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  // Une tentative de pollution passée en nom de format ne crée rien.
  format(b, { __proto__: { polluted: true } });
  assert.equal(({}).polluted, undefined);
});

test('aperçu — l’affichage est tronqué, jamais la valeur elle-même', () => {
  const short = 'ab';
  assert.equal(preview(short), short);
  const long = 'a'.repeat(PREVIEW_CHARS + 500);
  const cut = preview(long);
  assert.equal(cut.length, PREVIEW_CHARS + 1);
  assert.ok(cut.endsWith('…'));
  assert.equal(preview(null), '');
  // La valeur complète reste disponible pour la copie et le téléchargement.
  assert.equal(long.length, PREVIEW_CHARS + 500);
});

test('secrets — rien de produit ne va dans un stockage persistant', () => {
  const src = readFileSync(fileURLToPath(new URL('../public/js/tools/random-bytes.js', import.meta.url)), 'utf8');
  assert.doesNotMatch(src, /console\.(log|debug|info)/, 'aucun octet en console');
  assert.doesNotMatch(src, /location\.(hash|search|href)/, 'aucun octet dans l’URL');
  assert.doesNotMatch(src, /document\.title/, 'aucun octet dans le titre');
  // Le seul état persisté est le triplet de réglages.
  const persisted = /store\('tool\.random-bytes', \{ length: \d+, count: \d+, kind: '\w+' \}\)/;
  assert.match(src, persisted, 'seuls la longueur, la quantité et le format sont enregistrés');
});
