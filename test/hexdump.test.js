/* Le vidage hexadécimal : décalages, motifs, signatures, chaînes, lectures.

   Ce qu'on vérifie ici n'est pas l'affichage mais l'arithmétique : un décalage
   mal lu, un boutisme inversé ou une signature cherchée au mauvais endroit se
   voient en test et jamais à l'œil dans une colonne de chiffres.

   Le dernier bloc traite l'entrée comme ce qu'elle est — un fichier dont on se
   méfie : des octets qui épellent `__proto__`, une plage imprimable de plusieurs
   mégaoctets, un motif absurde. Aucun de ces cas ne doit produire autre chose
   qu'un refus propre ou un résultat borné. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COLUMNS, MAX_HITS, MAX_PATTERN, MAX_STRING_LEN, MAX_STRINGS, READINGS, SIGNATURES,
  byteHex, createStringScanner, detectSignatures, dumpRow, dumpText, extractStrings,
  findInChunk, formatOffset, interpret, offsetWidth, parseHexPattern, parseOffset, textToBytes,
} from '../public/js/lib/hexdump.js';

const bytes = (...v) => Uint8Array.from(v);
const fromHex = (hex) => Uint8Array.from(hex.match(/../g) || [], (b) => parseInt(b, 16));
const fromAscii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

/* ------------------------------------------------------- les décalages */

test('byteHex et formatOffset — deux chiffres, puis une colonne alignée', () => {
  assert.equal(byteHex(0), '00');
  assert.equal(byteHex(255), 'ff');
  assert.equal(byteHex(0x0a), '0a');
  assert.equal(byteHex(-1), '??');
  assert.equal(byteHex(256), '??');
  assert.equal(byteHex(1.5), '??');

  assert.equal(formatOffset(0), '00000000');
  assert.equal(formatOffset(255), '000000FF');
  assert.equal(formatOffset(0x1234abcd), '1234ABCD');
  assert.equal(formatOffset(15, 2), '0F');
  // Ce qui déborde la largeur demandée n'est pas tronqué : un décalage faux
  // serait pire qu'un décalage large.
  assert.equal(formatOffset(0x1_0000_0000), '100000000');
  assert.equal(formatOffset(-5), '00000000');

  assert.equal(offsetWidth(0), 8);
  assert.equal(offsetWidth(1024), 8);
  assert.equal(offsetWidth(0x1_0000_0000), 9);
});

test('parseOffset — hexadécimal par défaut, décimal sur demande', () => {
  assert.equal(parseOffset('1F'), 31);
  assert.equal(parseOffset('0x1f'), 31);
  assert.equal(parseOffset('$1F'), 31);
  assert.equal(parseOffset('1fh'), 31);
  assert.equal(parseOffset('#31'), 31);
  assert.equal(parseOffset('31d'), 31);
  assert.equal(parseOffset('  00 00 1f  '), 31);      // recopié depuis un vidage
  assert.equal(parseOffset('1_000'), 0x1000);
  assert.equal(parseOffset('0'), 0);
});

test('parseOffset — ce qui n’est pas un décalage est refusé, pas deviné', () => {
  for (const bad of ['', '   ', 'zz', '0x', '#', '-1', '1.5', '0xgg', '12g', 'x'.repeat(80), 'f'.repeat(17)]) {
    assert.equal(parseOffset(bad), null, `accepté à tort : ${JSON.stringify(bad)}`);
  }
  for (const bad of [null, undefined, 42, {}, ['1f']]) assert.equal(parseOffset(bad), null);
});

test('parseOffset — la borne haute est celle du fichier', () => {
  assert.equal(parseOffset('ff', { max: 255 }), 255);
  assert.equal(parseOffset('100', { max: 255 }), null);
  assert.equal(parseOffset('0', { max: 0 }), 0);
  // Au-delà de l'entier sûr, aucun décalage n'a de sens : refus.
  assert.equal(parseOffset('ffffffffffffffff'), null);
});

/* --------------------------------------------------------- les motifs */

test('parseHexPattern — toutes les façons d’écrire les mêmes octets', () => {
  const want = fromHex('deadbeef');
  for (const form of ['deadbeef', 'DE AD BE EF', 'de:ad:be:ef', 'DE-AD-BE-EF',
                      '\\xde\\xad\\xbe\\xef', '0xDE,0xAD,0xBE,0xEF', 'de ad\nbe ef']) {
    assert.deepEqual(parseHexPattern(form), want, `mal lu : ${form}`);
  }
  assert.deepEqual(parseHexPattern('00'), bytes(0));
});

test('parseHexPattern — refuse ce qui n’est pas une suite d’octets', () => {
  for (const bad of ['', '   ', 'abc', 'zz', 'de ad b', '0x', 'ff ff g0']) {
    assert.equal(parseHexPattern(bad), null, `accepté à tort : ${JSON.stringify(bad)}`);
  }
  assert.equal(parseHexPattern(null), null);
  // Un motif plus long que la borne est refusé, pas tronqué : chercher autre
  // chose que ce qui a été demandé serait le pire des deux.
  assert.equal(parseHexPattern('ab'.repeat(MAX_PATTERN)).length, MAX_PATTERN);
  assert.equal(parseHexPattern('ab'.repeat(MAX_PATTERN + 1)), null);
});

test('textToBytes — les quatre encodages, et ce qui n’y entre pas', () => {
  assert.deepEqual(textToBytes('AB', 'utf-8'), bytes(0x41, 0x42));
  assert.deepEqual(textToBytes('é', 'utf-8'), bytes(0xc3, 0xa9));
  assert.deepEqual(textToBytes('é', 'latin1'), bytes(0xe9));
  assert.deepEqual(textToBytes('AB', 'utf-16le'), bytes(0x41, 0x00, 0x42, 0x00));
  assert.deepEqual(textToBytes('AB', 'utf-16be'), bytes(0x00, 0x41, 0x00, 0x42));

  assert.equal(textToBytes('€', 'latin1'), null);       // pas représentable
  assert.equal(textToBytes('', 'utf-8'), null);
  assert.equal(textToBytes('A', 'rot13'), null);
  assert.equal(textToBytes(null, 'utf-8'), null);
  assert.equal(textToBytes('A'.repeat(MAX_PATTERN + 1), 'utf-8'), null);
  // Court en caractères, trop long en octets : c'est la longueur en octets qui
  // compte, sinon la borne ne borne rien.
  assert.equal(textToBytes('é'.repeat(MAX_PATTERN), 'utf-8'), null);
});

/* ----------------------------------------------------- la recherche */

test('findInChunk — toutes les occurrences, chevauchements compris', () => {
  const hay = fromAscii('abcabcabc');
  assert.deepEqual(findInChunk(hay, fromAscii('abc')), [0, 3, 6]);
  assert.deepEqual(findInChunk(hay, fromAscii('abc'), 1), [3, 6]);
  // Un motif qui se recouvre lui-même doit être trouvé à chaque position.
  assert.deepEqual(findInChunk(fromAscii('aaaa'), fromAscii('aa')), [0, 1, 2]);
  assert.deepEqual(findInChunk(hay, fromAscii('xyz')), []);
});

test('findInChunk — les bornes : motif vide, motif trop long, plafond', () => {
  const hay = fromAscii('aaaaaaaa');
  assert.deepEqual(findInChunk(hay, new Uint8Array(0)), []);
  assert.deepEqual(findInChunk(fromAscii('ab'), fromAscii('abc')), []);
  assert.deepEqual(findInChunk(hay, fromAscii('a'), 0, 3), [0, 1, 2]);
  assert.deepEqual(findInChunk(hay, fromAscii('a'), 0, 0), []);
  assert.deepEqual(findInChunk(null, fromAscii('a')), []);
  assert.deepEqual(findInChunk(hay, null), []);
  // Le plafond de la bibliothèque prime sur celui de l'appelant.
  assert.ok(findInChunk(new Uint8Array(50), bytes(0), 0, MAX_HITS + 10_000).length <= MAX_HITS);
});

/* ---------------------------------------------------- les signatures */

test('detectSignatures — le décalage où la signature a été trouvée', () => {
  const png = detectSignatures(fromHex('89504e470d0a1a0a0000000d49484452'));
  assert.equal(png[0].name, 'PNG');
  assert.equal(png[0].offset, 0);
  assert.equal(png[0].ext, 'png');

  // tar : la signature est à 257, pas à 0. C'est tout l'intérêt d'afficher où.
  const tar = new Uint8Array(512);
  tar.set(fromAscii('ustar'), 257);
  const found = detectSignatures(tar);
  assert.equal(found[0].name, 'tar');
  assert.equal(found[0].offset, 257);

  // MP4 : `ftyp` à 4, précédé de la taille de la boîte.
  const mp4 = new Uint8Array(16);
  mp4.set(fromAscii('ftypisom'), 4);
  assert.equal(detectSignatures(mp4)[0].name, 'MP4');
  assert.equal(detectSignatures(mp4)[0].offset, 4);
});

test('detectSignatures — RIFF ne suffit pas, le mot à 8 tranche', () => {
  const riff = (kind) => {
    const b = new Uint8Array(16);
    b.set(fromAscii('RIFF'), 0);
    b.set(fromAscii(kind), 8);
    return b;
  };
  assert.equal(detectSignatures(riff('WAVE'))[0].name, 'WAV');
  assert.equal(detectSignatures(riff('WEBP'))[0].name, 'WebP');
  assert.equal(detectSignatures(riff('AVI '))[0].name, 'AVI');
  // RIFF seul : aucune des trois vérifications secondaires ne passe.
  const nu = new Uint8Array(16);
  nu.set(fromAscii('RIFF'), 0);
  assert.deepEqual(detectSignatures(nu).map((s) => s.name), []);
});

test('detectSignatures — la plus spécifique d’abord, et rien sur du vide', () => {
  // `cafebabe` est à la fois une classe Java et un Mach-O universel proche :
  // ce qui compte est que le tri mette la signature la plus longue devant.
  const zip = fromHex('504b03041400');
  const names = detectSignatures(zip).map((s) => s.name);
  assert.equal(names[0], 'ZIP');

  const mixed = detectSignatures(fromHex('4d5a90000300'));   // MZ
  assert.equal(mixed[0].name, 'PE / MZ');

  assert.deepEqual(detectSignatures(new Uint8Array(0)), []);
  assert.deepEqual(detectSignatures(fromHex('0102030405')), []);
  assert.deepEqual(detectSignatures('89504e47'), []);
  // Une signature à 257 ne doit pas être « trouvée » dans un entête de 8 octets.
  assert.deepEqual(detectSignatures(fromAscii('ustar')).map((s) => s.name), []);
});

test('SIGNATURES — la table est figée et cohérente', () => {
  assert.ok(Object.isFrozen(SIGNATURES));
  for (const s of SIGNATURES) {
    assert.ok(s.bytes instanceof Uint8Array && s.bytes.length > 0, s.name);
    assert.ok(Number.isInteger(s.at) && s.at >= 0, s.name);
    assert.equal(typeof s.name, 'string');
  }
});

/* ------------------------------------------------------- les chaînes */

test('extractStrings — ASCII au-dessus de la longueur minimale', () => {
  const data = new Uint8Array([...fromAscii('hi'), 0, ...fromAscii('bonjour'), 0, ...fromAscii('abc')]);
  const { strings } = extractStrings(data, { min: 4, encodings: ['ascii'] });
  assert.deepEqual(strings.map((s) => s.text), ['bonjour']);
  assert.equal(strings[0].offset, 3);
  assert.equal(strings[0].encoding, 'ascii');

  const short = extractStrings(data, { min: 2, encodings: ['ascii'] });
  assert.deepEqual(short.strings.map((s) => s.text), ['hi', 'bonjour', 'abc']);
});

test('extractStrings — UTF-16, dans les deux boutismes', () => {
  const le = textToBytes('secret', 'utf-16le');
  const be = textToBytes('caché!', 'utf-16be');
  // `caché` porte un accent : en UTF-16BE son octet haut n'est pas nul, donc
  // la chaîne se coupe là. C'est le comportement de `strings`, et il est voulu.
  const found = extractStrings(new Uint8Array([...le, 0, 0, 0, 0, ...be]), { min: 3 });
  const texts = found.strings.map((s) => `${s.encoding}:${s.text}`);
  assert.ok(texts.includes('utf-16le:secret'), texts.join(' '));
  assert.ok(texts.some((x) => x.startsWith('utf-16be:cach')), texts.join(' '));
});

test('extractStrings — un morceau à cheval n’est pas coupé en deux', () => {
  const whole = fromAscii('une chaine a cheval sur deux morceaux');
  const cut = 10;                                   // pair : la parité UTF-16 tient
  const sc = createStringScanner({ min: 4, encodings: ['ascii'] });
  sc.push(whole.subarray(0, cut), 0);
  sc.push(whole.subarray(cut), cut);
  const { strings } = sc.end();
  assert.deepEqual(strings.map((s) => s.text), ['une chaine a cheval sur deux morceaux']);
  assert.equal(strings[0].offset, 0);
});

test('extractStrings — le nombre et la longueur sont bornés', () => {
  // Beaucoup de petites chaînes séparées : le plafond doit s'appliquer.
  const parts = [];
  for (let i = 0; i < 40; i++) parts.push(...fromAscii('abcd'), 0);
  const capped = extractStrings(Uint8Array.from(parts), { min: 4, encodings: ['ascii'], max: 10 });
  assert.equal(capped.strings.length, 10);
  assert.equal(capped.truncated, true);

  // Une seule chaîne interminable : elle est coupée, signalée, et n'explose pas.
  const long = new Uint8Array(MAX_STRING_LEN + 500).fill(0x41);
  const one = extractStrings(long, { min: 4, encodings: ['ascii'] });
  assert.equal(one.strings.length, 1);
  assert.equal(one.strings[0].text.length, MAX_STRING_LEN);
  assert.equal(one.strings[0].clipped, true);
});

test('extractStrings — encodages inconnus ignorés, entrée absurde tolérée', () => {
  const data = fromAscii('lisible');
  assert.deepEqual(extractStrings(data, { encodings: ['rot13'] }).strings, []);
  assert.deepEqual(extractStrings(data, { encodings: [] }).strings, []);
  assert.deepEqual(extractStrings(null).strings, []);
  assert.deepEqual(extractStrings(new Uint8Array(0)).strings, []);
  // `min` et `max` hors bornes sont ramenés dans le domaine, pas propagés.
  assert.ok(extractStrings(data, { min: -5, encodings: ['ascii'] }).strings.length >= 1);
  assert.ok(extractStrings(data, { max: 10 ** 9, encodings: ['ascii'] }).strings.length <= MAX_STRINGS);
});

/* ------------------------------------------------- l'interprétation */

test('interpret — les entiers, dans les deux boutismes', () => {
  const b = fromHex('0102030405060708');
  const by = Object.fromEntries(interpret(b).map((r) => [r.id, r]));

  assert.equal(by.u8.little, '1');
  assert.equal(by.u8.big, '1');
  assert.equal(by.u16.little, '513');            // 0x0201
  assert.equal(by.u16.big, '258');               // 0x0102
  assert.equal(by.u32.little, '67305985');       // 0x04030201
  assert.equal(by.u32.big, '16909060');          // 0x01020304
  assert.equal(by.u64.big, '72623859790382856');
  assert.equal(by.i64.little, '578437695752307201');

  const neg = fromHex('ff'.repeat(8));
  const nby = Object.fromEntries(interpret(neg).map((r) => [r.id, r]));
  assert.equal(nby.i8.little, '-1');
  assert.equal(nby.u8.little, '255');
  assert.equal(nby.i64.big, '-1');
  assert.equal(nby.u64.big, '18446744073709551615');
});

test('interpret — les flottants, y compris les dégénérés', () => {
  const one = Object.fromEntries(interpret(fromHex('3f80000000000000')).map((r) => [r.id, r]));
  assert.equal(one.f32.big, '1');                // 0x3F800000 gros boutiste

  const pi = new Uint8Array(8);
  new DataView(pi.buffer).setFloat64(0, Math.PI, true);
  assert.equal(interpret(pi).find((r) => r.id === 'f64').little, String(Math.PI));

  const nan = Object.fromEntries(interpret(fromHex('7ff0000000000000')).map((r) => [r.id, r]));
  assert.equal(nan.f64.big, 'Infinity');
});

test('interpret — un décalage et une taille hors des données rendent null', () => {
  const short = fromHex('0102');
  const by = Object.fromEntries(interpret(short).map((r) => [r.id, r]));
  assert.equal(by.u16.little, '513');
  assert.equal(by.u32.little, null);              // pas assez d'octets
  assert.equal(by.f64.big, null);

  const at = interpret(fromHex('0102030405060708'), 6);
  const byAt = Object.fromEntries(at.map((r) => [r.id, r]));
  assert.equal(byAt.u16.big, '1800');             // 0x0708
  assert.equal(byAt.u32.big, null);

  assert.deepEqual(interpret(null), []);
  assert.equal(interpret(fromHex('0102'), -3).find((r) => r.id === 'u8').little, '1');
  assert.equal(interpret(fromHex('0102'), 99).find((r) => r.id === 'u8').little, null);
  assert.equal(READINGS.length, 10);
});

test('interpret — lit bien à l’intérieur d’une vue décalée', () => {
  // Une tranche d'un plus grand tampon : `byteOffset` doit être respecté,
  // sinon toutes les lectures d'un fichier lu par morceaux sont fausses.
  const big = fromHex('ffffffff0102030405060708');
  const view = big.subarray(4);
  assert.equal(interpret(view).find((r) => r.id === 'u32').big, '16909060');
});

/* --------------------------------------------------------- l'affichage */

test('dumpRow — une ligne complète, une ligne partielle', () => {
  const full = dumpRow(fromHex('00112233445566778899aabbccddeeff'), 0, 16);
  assert.equal(full.offset, '00000000');
  assert.equal(full.cells.length, 16);
  assert.equal(full.cells[0], '00');
  assert.equal(full.cells[15], 'ff');

  const partial = dumpRow(fromAscii('ab'), 0x10, 16);
  assert.equal(partial.offset, '00000010');
  assert.equal(partial.cells.length, 16);          // toujours la largeur pleine
  assert.equal(partial.cells[2], '  ');            // le vide est du vide, pas '00'
  assert.equal(partial.ascii, 'ab' + ' '.repeat(14));
});

test('dumpRow — la colonne ASCII ne montre que l’imprimable', () => {
  const row = dumpRow(bytes(0x41, 0x00, 0x09, 0x7f, 0x80, 0xff, 0x20), 0, 8);
  assert.equal(row.ascii, 'A....' + '.' + ' ' + ' ');
  // Une largeur de colonne inconnue retombe sur 16 plutôt que d'inventer.
  assert.equal(dumpRow(fromAscii('a'), 0, 7).cells.length, 16);
  assert.deepEqual(COLUMNS, [8, 16, 24, 32]);
});

test('dumpText — le format de hexdump -C, borné en lignes', () => {
  const text = dumpText(fromAscii('Bonjour'), { columns: 8 });
  assert.equal(text, '00000000  42 6f 6e 6a 6f 75 72     |Bonjour |');

  const many = dumpText(new Uint8Array(1024), { columns: 16, maxRows: 4 });
  assert.equal(many.split('\n').length, 4);
  assert.equal(dumpText(new Uint8Array(0)).split('\n').length, 1);
  assert.equal(dumpText(fromAscii('ab'), { baseOffset: 0x100, columns: 8 }).startsWith('00000100'), true);
});

/* -------------------------------------------- l'entrée est hostile */

test('hostile — des octets qui épellent __proto__ ne polluent rien', () => {
  const payload = fromAscii('__proto__ constructor prototype isAdmin polluted');
  const before = Object.prototype.toString.call({});

  const { strings } = extractStrings(payload, { min: 4 });
  assert.ok(strings.some((s) => s.text.includes('__proto__')));
  detectSignatures(payload);
  findInChunk(payload, fromAscii('__proto__'));
  interpret(payload, 0);
  dumpText(payload);

  assert.equal({}.polluted, undefined);
  assert.equal({}.isAdmin, undefined);
  assert.equal(Object.prototype.toString.call({}), before);
  // Les résultats sont des objets ordinaires, jamais indexés par le contenu.
  for (const s of strings) assert.equal(Object.getPrototypeOf(s), Object.prototype);
});

test('hostile — un motif de recherche construit depuis l’entrée n’est pas une regex', () => {
  // Des métacaractères d'expression régulière ne doivent être que des octets :
  // ni interprétés, ni source de retour arrière catastrophique.
  const hay = fromAscii('aaaaaaaaaaaaaaaaaaaaaaaaaaaa!');
  const needle = textToBytes('(a+)+$', 'utf-8');
  const started = Date.now();
  assert.deepEqual(findInChunk(hay, needle), []);
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(findInChunk(fromAscii('x(a+)+$y'), needle), [1]);
});

test('hostile — un gros bloc uniforme ne fait ni exploser ni traîner', () => {
  // Quatre mégaoctets d'espaces : le cas qui produirait, sans borne, une
  // chaîne de quatre millions de caractères.
  const flat = new Uint8Array(4 * 1024 * 1024).fill(0x20);
  const started = Date.now();
  const { strings } = extractStrings(flat, { min: 4, encodings: ['ascii'] });
  assert.equal(strings.length, 1);
  assert.equal(strings[0].text.length, MAX_STRING_LEN);
  assert.ok(Date.now() - started < 10_000, 'extraction trop lente sur un bloc uniforme');

  // Une recherche d'un octet unique sur le même bloc reste plafonnée.
  assert.equal(findInChunk(flat, bytes(0x20)).length, MAX_HITS);
});

test('hostile — des saisies absurdes ne rendent qu’un refus', () => {
  const huge = 'de ad '.repeat(200_000);
  assert.equal(parseHexPattern(huge), null);
  assert.equal(parseOffset('0x' + 'f'.repeat(1000)), null);
  assert.equal(textToBytes(' '.repeat(MAX_PATTERN + 1), 'utf-16le'), null);
  assert.equal(parseOffset('__proto__'), null);
  assert.equal(parseHexPattern('__proto__'), null);
});
