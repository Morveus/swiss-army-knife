/* Décodeur protobuf brut.

   Le décodeur lit un format entièrement piloté par l'entrée : chaque longueur,
   chaque profondeur, chaque numéro de champ vient de l'octet lu. Les cas
   « hostiles » de ce fichier ne sont donc pas des curiosités, ce sont les
   entrées que l'outil verra le jour où quelqu'un colle autre chose qu'un
   message bien formé. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  decode, toText, stats, fromHex, fromBase64, detectFormat, parseInput, toHex,
  ProtobufError, WIRE_NAMES, LIMITS,
} from '../public/js/lib/protobuf.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS } from '../public/js/registry.js';

const hex = (s) => fromHex(s);
const kinds = (field) => field.values.map((v) => v.kind);
const valueOf = (field, kind) => field.values.find((v) => v.kind === kind)?.value;

/* ------------------------------ Entrée ---------------------------------- */

test('hexadécimal — le bruit usuel de copier-coller est toléré', () => {
  const expected = new Uint8Array([0x0a, 0x05, 0x48]);
  for (const form of ['0a0548', '0a 05 48', '0a:05:48', '0a-05-48', '\\x0a\\x05\\x48', '0A 05 48']) {
    assert.deepEqual(fromHex(form), expected, form);
  }
});

test('hexadécimal — ce qui n’en est pas est refusé, pas deviné', () => {
  assert.throws(() => fromHex('0a0z'), (e) => e instanceof ProtobufError && e.code === 'pb.err.hex');
  assert.throws(() => fromHex('0a0'), (e) => e.code === 'pb.err.hexOdd');
  assert.deepEqual(fromHex(''), new Uint8Array(0));
});

test('base64 — standard, URL-safe, remplissage optionnel', () => {
  assert.deepEqual(fromBase64('CgVIZWxsbw=='), hex('0a0548656c6c6f'));
  assert.deepEqual(fromBase64('CgVIZWxsbw'), hex('0a0548656c6c6f'));
  assert.deepEqual(fromBase64('-_8='), new Uint8Array([0xfb, 0xff]));
  assert.throws(() => fromBase64('***'), (e) => e.code === 'pb.err.base64');
});

test('détection de format — l’hexadécimal l’emporte, le reste tombe en base64', () => {
  assert.equal(detectFormat('0a0548656c6c6f'), 'hex');
  assert.equal(detectFormat('CgVIZWxsbw=='), 'base64');
  assert.equal(detectFormat('   '), 'empty');
  assert.equal(detectFormat('hello world!'), 'unknown');
  assert.throws(() => parseInput('hello world!'), (e) => e.code === 'pb.err.format');
  // Le choix explicite court-circuite la détection.
  assert.deepEqual(parseInput('CgVIZWxsbw==', 'base64'), hex('0a0548656c6c6f'));
});

test('toHex est l’inverse de fromHex', () => {
  const bytes = new Uint8Array([0, 1, 15, 16, 127, 128, 255]);
  assert.equal(toHex(bytes), '00010f107f80ff');
  assert.deepEqual(fromHex(toHex(bytes)), bytes);
});

/* ----------------------------- Décodage --------------------------------- */

test('le message canonique de la documentation protobuf', () => {
  // field 1 = "Hello" (bytes), field 2 = 150 (varint)
  const r = decode(hex('0a 05 48 65 6c 6c 6f 10 96 01'));
  assert.equal(r.fields.length, 2);
  assert.equal(r.fields[0].number, 1);
  assert.equal(r.fields[0].wireTypeName, 'bytes');
  assert.equal(valueOf(r.fields[0], 'string'), 'Hello');
  assert.equal(r.fields[1].number, 2);
  assert.equal(r.fields[1].wireTypeName, 'varint');
  assert.equal(valueOf(r.fields[1], 'uint64'), '150');
});

test('varint — les trois lectures, et le booléen seulement quand il tient', () => {
  const one = decode(hex('0801')).fields[0];
  assert.deepEqual(kinds(one), ['uint64', 'int64', 'sint64', 'bool']);
  assert.equal(valueOf(one, 'bool'), 'true');
  assert.equal(valueOf(decode(hex('0800')).fields[0], 'bool'), 'false');

  const two = decode(hex('0802')).fields[0];
  assert.ok(!kinds(two).includes('bool'), '2 n’est pas un booléen');
  assert.equal(valueOf(two, 'uint64'), '2');
  assert.equal(valueOf(two, 'sint64'), '1');
});

test('varint — zigzag et complément à deux sur les négatifs', () => {
  // sint64 = -1 s’encode en zigzag comme 1 ; int64 = -1 s’encode en dix octets.
  assert.equal(valueOf(decode(hex('0801')).fields[0], 'sint64'), '-1');
  assert.equal(valueOf(decode(hex('0803')).fields[0], 'sint64'), '-2');
  const neg = decode(hex('08 ff ff ff ff ff ff ff ff ff 01')).fields[0];
  assert.equal(valueOf(neg, 'int64'), '-1');
  assert.equal(valueOf(neg, 'uint64'), '18446744073709551615');
});

test('fixed32 et fixed64 — petit-boutiste, et les flottants IEEE 754', () => {
  const f32 = decode(hex('0d 00 00 80 3f')).fields[0]; // 1.0f
  assert.equal(f32.wireTypeName, 'fixed32');
  assert.equal(valueOf(f32, 'float'), '1');
  assert.equal(valueOf(f32, 'fixed32'), '1065353216');

  const f64 = decode(hex('09 00 00 00 00 00 00 f0 3f')).fields[0]; // 1.0
  assert.equal(f64.wireTypeName, 'fixed64');
  assert.equal(valueOf(f64, 'double'), '1');

  const negative = decode(hex('0d ff ff ff ff')).fields[0];
  assert.equal(valueOf(negative, 'sfixed32'), '-1');
  assert.equal(valueOf(negative, 'fixed32'), '4294967295');
});

test('sous-message — reconnu quand la charge se décode entièrement', () => {
  const r = decode(hex('1a 02 08 2a'));
  const f = r.fields[0];
  assert.equal(f.number, 3);
  assert.ok(f.message, 'la charge doit être proposée comme sous-message');
  assert.equal(f.message.length, 1);
  assert.equal(valueOf(f.message[0], 'uint64'), '42');
  assert.deepEqual(stats(r.fields), { count: 2, depth: 2 });
});

test('sous-message — une charge qui ne se décode pas reste des octets', () => {
  // 0xde ouvre un varint tronqué : aucun sous-message plausible.
  const f = decode(hex('12 04 de ad be ef')).fields[0];
  assert.equal(f.message, undefined);
  assert.equal(valueOf(f, 'bytes'), 'deadbeef');
  assert.equal(valueOf(f, 'string'), undefined, 'ce n’est pas de l’UTF-8 lisible');
});

test('chaîne — l’UTF-8 non ASCII passe, le binaire et les contrôles non', () => {
  const accented = decode(hex('0a 06 c3 a9 c3 a0 c3 b9')).fields[0];
  assert.equal(valueOf(accented, 'string'), 'éàù');
  // 0x00 est un caractère de contrôle : la lecture « chaîne » n’est pas offerte.
  assert.equal(valueOf(decode(hex('0a 02 41 00')).fields[0], 'string'), undefined);
  // Séquence UTF-8 invalide.
  assert.equal(valueOf(decode(hex('0a 02 c3 28')).fields[0], 'string'), undefined);
});

test('champ répété groupé — varints et flottants', () => {
  const packed = decode(hex('22 03 01 02 03')).fields[0];
  assert.equal(valueOf(packed, 'packedVarint'), '1, 2, 3');

  const floats = decode(hex('2a 08 00 00 80 3f 00 00 00 40')).fields[0];
  assert.equal(valueOf(floats, 'packedFixed32'), '1, 2');
});

test('groupes — ouverture et fermeture appariées', () => {
  const r = decode(hex('0b 08 2a 0c')); // group 1 { 1: 42 }
  assert.equal(r.fields[0].number, 1);
  assert.equal(r.fields[0].wireTypeName, 'startGroup');
  assert.equal(r.fields[0].group.length, 1);
  assert.equal(valueOf(r.fields[0].group[0], 'uint64'), '42');
});

test('rendu texte à la protoc --decode_raw', () => {
  const r = decode(hex('0a 05 48 65 6c 6c 6f 10 96 01 1a 02 08 2a'));
  assert.equal(toText(r.fields), '1: "Hello"\n2: 150\n3 {\n  1: 42\n}');
});

test('message vide — zéro champ, aucune erreur', () => {
  const r = decode(new Uint8Array(0));
  assert.deepEqual(r.fields, []);
  assert.equal(toText(r.fields), '');
  assert.deepEqual(stats(r.fields), { count: 0, depth: 0 });
});

test('chaque type sur le fil porte un nom', () => {
  assert.deepEqual(Object.keys(WIRE_NAMES).map(Number), [0, 1, 2, 3, 4, 5]);
});

/* ---------------------------- Entrée hostile ----------------------------- */

test('hostile — une longueur déclarée plus grande que le tampon est refusée', () => {
  // 0x1a 0x7f : « champ 3, 127 octets », alors qu’il n’en reste que deux.
  assert.throws(() => decode(hex('1a 7f 08 2a')),
    (e) => e instanceof ProtobufError && e.code === 'pb.err.lengthOverflow');
  // Le cas extrême : une longueur sur 64 bits, qui ne tient dans aucun tampon.
  assert.throws(() => decode(hex('1a ff ff ff ff ff ff ff ff 7f')),
    (e) => e.code === 'pb.err.lengthOverflow');
});

test('hostile — un varint sans octet final ne boucle pas', () => {
  assert.throws(() => decode(hex('08')), (e) => e.code === 'pb.err.truncatedVarint');
  assert.throws(() => decode(hex('08 80 80 80')), (e) => e.code === 'pb.err.truncatedVarint');
  // Onze octets de continuation : l’encodage est invalide, la lecture s’arrête.
  assert.throws(() => decode(hex('08 ' + 'ff '.repeat(11) + '01')),
    (e) => e.code === 'pb.err.varintTooLong');
});

test('hostile — un fixed64 tronqué est refusé, pas lu à côté', () => {
  assert.throws(() => decode(hex('09 00 00 00')), (e) => e.code === 'pb.err.truncatedFixed');
  assert.throws(() => decode(hex('0d 00')), (e) => e.code === 'pb.err.truncatedFixed');
});

test('hostile — un fixed64 débordant d’un sous-message ne mord pas sur la suite', () => {
  // La charge du champ 1 est « 09 00 » : un fixed64 qui déborderait sur les
  // octets du champ suivant si les lectures n’étaient pas bornées à la charge.
  const r = decode(hex('0a 02 09 00 10 96 01'));
  assert.equal(r.fields.length, 2);
  assert.equal(r.fields[0].message, undefined, 'la charge n’est pas un sous-message');
  assert.equal(valueOf(r.fields[1], 'uint64'), '150', 'le champ suivant reste intact');
});

test('hostile — numéro de champ 0, type sur le fil inconnu, fin de groupe orpheline', () => {
  assert.throws(() => decode(hex('00 01')), (e) => e.code === 'pb.err.fieldZero');
  assert.throws(() => decode(hex('0e 01')), (e) => e.code === 'pb.err.wireType'); // wire type 6
  assert.throws(() => decode(hex('0f 01')), (e) => e.code === 'pb.err.wireType'); // wire type 7
  assert.throws(() => decode(hex('0c')), (e) => e.code === 'pb.err.strayEnd');
  assert.throws(() => decode(hex('0b 08 2a 14')), (e) => e.code === 'pb.err.groupMismatch');
  assert.throws(() => decode(hex('0b 08 2a')), (e) => e.code === 'pb.err.groupUnclosed');
});

test('hostile — une imbrication de groupes profonde s’arrête au plafond', () => {
  // 0x0b ouvre un groupe : mille ouvertures d’affilée, aucune fermeture.
  const forged = fromHex('0b'.repeat(1000));
  assert.throws(() => decode(forged),
    (e) => e instanceof ProtobufError && ['pb.err.tooDeep', 'pb.err.groupUnclosed'].includes(e.code));
});

test('hostile — un sous-message profondément imbriqué termine, et vite', () => {
  // Poupées russes : chaque niveau est un champ 1 à longueur préfixée dont la
  // charge est le niveau suivant. C’est le cas qui coûterait un temps
  // exponentiel si les tentatives de sous-message n’étaient pas budgétées.
  let payload = new Uint8Array([0x08, 0x2a]);
  for (let i = 0; i < 200; i += 1) {
    const wrapped = new Uint8Array(payload.length + 2);
    wrapped[0] = 0x0a;
    wrapped[1] = payload.length; // reste sous 128 : un seul octet de longueur
    wrapped.set(payload, 2);
    if (wrapped[1] !== payload.length) break;
    payload = wrapped;
    if (payload.length > 120) break;
  }
  const started = Date.now();
  const r = decode(payload);
  assert.ok(Date.now() - started < 2000, 'le décodage doit rester instantané');
  // La profondeur rendue est plafonnée, mais rien n’explose.
  assert.ok(stats(r.fields).depth <= LIMITS.maxDepth + 1);
});

test('hostile — le plafond de champs est un refus propre', () => {
  const many = fromHex('0801'.repeat(50));
  assert.throws(() => decode(many, { maxFields: 10 }), (e) => e.code === 'pb.err.tooManyFields');
  assert.throws(() => decode(many, { maxBytes: 4 }), (e) => e.code === 'pb.err.tooBig');
  assert.throws(() => decode('0801'), (e) => e.code === 'pb.err.input');
});

test('hostile — aucun champ ne pollue Object.prototype', () => {
  // « __proto__ » comme chaîne dans un champ, et un message dont on pourrait
  // être tenté de faire des clés : rien n’est utilisé comme nom de propriété.
  const payload = Buffer.from('__proto__', 'utf8');
  const message = new Uint8Array([0x0a, payload.length, ...payload]);
  const r = decode(message);
  assert.equal(valueOf(r.fields[0], 'string'), '__proto__');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('hostile — mille messages forgés au hasard : refus ou décodage, jamais de plantage', () => {
  // Un décodeur qui lève `ProtobufError` sur tout ce qu’il ne comprend pas est
  // rattrapable par l’interface ; une `RangeError` ou un `undefined` ne l’est
  // pas. C’est cette frontière que ce test garde.
  let decoded = 0;
  for (let i = 0; i < 1000; i += 1) {
    const bytes = new Uint8Array(1 + (i % 37));
    for (let j = 0; j < bytes.length; j += 1) bytes[j] = (i * 31 + j * 97 + (j << 3)) & 0xff;
    try {
      const r = decode(bytes);
      assert.ok(Array.isArray(r.fields));
      assert.equal(typeof toText(r.fields), 'string');
      decoded += 1;
    } catch (e) {
      assert.ok(e instanceof ProtobufError, `erreur non maîtrisée : ${e && e.stack}`);
      assert.equal(typeof e.code, 'string');
      assert.ok(Number.isInteger(e.offset) && e.offset >= 0);
    }
  }
  assert.ok(decoded > 0, 'certains tirages doivent tout de même se décoder');
});

/* -------------------------- Intégration au dépôt -------------------------- */

const REPO = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(new URL(p, `file://${REPO}`), 'utf8');

test('l’outil est au catalogue, dans la famille encodage', () => {
  const entry = TOOLS.find((x) => x.id === 'protobuf');
  assert.ok(entry, 'protobuf absent du registre');
  assert.equal(entry.category, 'encoding');
});

test('toutes les clés utilisées par le décodeur et l’outil sont traduites', () => {
  const codes = [...read('public/js/lib/protobuf.js').matchAll(/'(pb\.err\.[a-zA-Z0-9.]+)'/g)].map((m) => m[1]);
  assert.ok(codes.length >= 14, `trop peu de codes d’erreur trouvés : ${codes.length}`);
  for (const key of new Set(codes)) {
    assert.ok(EN[key], `${key} manquant en anglais`);
    assert.ok(FR[key], `${key} manquant en français`);
  }
  for (const wire of Object.values(WIRE_NAMES)) {
    assert.ok(EN[`pb.wire.${wire}`] && FR[`pb.wire.${wire}`], `pb.wire.${wire} manquant`);
  }
  // Chaque lecture proposée par le décodeur doit avoir une étiquette.
  const kindSet = new Set();
  for (const sample of ['0801', '0d00008 03f'.replace(/\s/g, ''), '09000000000000f03f',
    '0a0548656c6c6f', '22030102 03'.replace(/\s/g, ''), '2a080000803f00000040']) {
    for (const f of decode(hex(sample)).fields) for (const v of f.values) kindSet.add(v.kind);
  }
  for (const kind of kindSet) {
    assert.ok(EN[`pb.kind.${kind}`], `pb.kind.${kind} manquant en anglais`);
    assert.ok(FR[`pb.kind.${kind}`], `pb.kind.${kind} manquant en français`);
  }
});

test('l’outil ne touche aucun puits HTML et ne sort pas sur le réseau', () => {
  for (const file of ['public/js/tools/protobuf.js', 'public/js/lib/protobuf.js']) {
    const src = read(file).replace(/icon:/g, '');
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML/, `${file} : puits HTML`);
    assert.doesNotMatch(src, /\bfetch\(|XMLHttpRequest|WebSocket|importScripts/, `${file} : sortie réseau`);
    assert.doesNotMatch(src, /\beval\(|new Function|Math\.random/, `${file} : primitive interdite`);
  }
});
