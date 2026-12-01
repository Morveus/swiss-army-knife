/* IEEE 754 : décomposition, valeur exacte, erreur d'arrondi et cas
   particuliers ; puis la calculatrice entière, dont le 64 bits doit être
   exact au dernier bit. La prose des tests reste en français. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FORMATS, toRaw, fromRaw, rawToHex, rawToBits, hexToRaw, bitsToRaw, toggleBit,
  decompose, exactValue, ulpDecimal, dyadicToDecimal, parseDecimal, exactError,
  relativeError, shortestRoundTrip, groupHex, groupBits, MAX_INPUT,
} from '../public/js/lib/ieee754.js';
import {
  WIDTHS, mask, wrap, asSigned, read, MIN, MAX, parsePattern, format, bitsOf,
  hexOf, toggleBit as toggleIntBit, group, apply, normalizeAmount, popcount,
  isShiftOp, isBinaryOp,
} from '../public/js/lib/bitops.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const F32 = FORMATS.binary32;
const F64 = FORMATS.binary64;

/* ------------------------------ décomposition ----------------------------- */

test('binary32 — les motifs de référence', () => {
  assert.equal(rawToHex(toRaw(1, F32), F32), '3f800000');
  assert.equal(rawToHex(toRaw(-2, F32), F32), 'c0000000');
  assert.equal(rawToHex(toRaw(0.1, F32), F32), '3dcccccd');
  assert.equal(rawToHex(toRaw(0, F32), F32), '00000000');
  assert.equal(rawToHex(toRaw(-0, F32), F32), '80000000');
  assert.equal(rawToHex(toRaw(Infinity, F32), F32), '7f800000');
  assert.equal(rawToHex(toRaw(-Infinity, F32), F32), 'ff800000');
});

test('binary64 — les motifs de référence', () => {
  assert.equal(rawToHex(toRaw(1, F64), F64), '3ff0000000000000');
  assert.equal(rawToHex(toRaw(0.1, F64), F64), '3fb999999999999a');
  assert.equal(rawToHex(toRaw(-0, F64), F64), '8000000000000000');
  assert.equal(rawToHex(toRaw(Number.MAX_VALUE, F64), F64), '7fefffffffffffff');
  assert.equal(fromRaw(0x3ff0000000000000n, F64), 1);
  assert.equal(fromRaw(0xc000000000000000n, F64), -2);
});

test('décomposition d’un nombre normalisé', () => {
  const p = decompose(toRaw(1, F32), F32);
  assert.equal(p.kind, 'normal');
  assert.equal(p.sign, 0);
  assert.equal(p.expField, 127);
  assert.equal(p.unbiasedExp, 0);
  assert.equal(p.mantField, 0n);
  assert.equal(p.mantissa, 1n << 23n);
  assert.equal(p.exponent, -23);
  assert.equal(exactValue(p), '1');
});

test('la valeur exacte est celle qui est vraiment stockée, pas celle tapée', () => {
  assert.equal(exactValue(decompose(toRaw(0.1, F32), F32)), '0.100000001490116119384765625');
  assert.equal(exactValue(decompose(toRaw(0.1, F64), F64)),
    '0.1000000000000000055511151231257827021181583404541015625');
  assert.equal(exactValue(decompose(toRaw(0.5, F64), F64)), '0.5');
  assert.equal(exactValue(decompose(toRaw(-3, F64), F64)), '-3');
});

test('dyadicToDecimal — le cas dégénéré et le signe', () => {
  assert.equal(dyadicToDecimal(0n, -5, false), '0');
  assert.equal(dyadicToDecimal(0n, -5, true), '-0');
  assert.equal(dyadicToDecimal(3n, 4, false), '48');
  assert.equal(dyadicToDecimal(1n, -3, true), '-0.125');
});

/* ---------------------------- cas particuliers ---------------------------- */

test('zéro négatif — un motif distinct, et une classe à part', () => {
  const p = decompose(toRaw(-0, F64), F64);
  assert.equal(p.kind, 'zero');
  assert.equal(p.sign, 1);
  assert.equal(p.negativeZero, true);
  assert.equal(exactValue(p), '-0');
  assert.equal(shortestRoundTrip(p), '-0');
  assert.equal(decompose(toRaw(0, F64), F64).negativeZero, false);
});

test('dénormalisés — bornes basses des deux formats', () => {
  const minSub32 = decompose(1n, F32);
  assert.equal(minSub32.kind, 'subnormal');
  assert.equal(minSub32.expField, 0);
  assert.equal(minSub32.exponent, -149);
  assert.equal(minSub32.value, 1.401298464324817e-45);
  assert.equal(exactValue(minSub32), dyadicToDecimal(1n, -149));

  const maxSub64 = decompose((1n << 52n) - 1n, F64);
  assert.equal(maxSub64.kind, 'subnormal');
  assert.equal(maxSub64.unbiasedExp, -1022);
  // Le plus grand dénormalisé et le plus petit normalisé sont voisins d'un ULP.
  const minNorm64 = decompose(1n << 52n, F64);
  assert.equal(minNorm64.kind, 'normal');
  assert.equal(minNorm64.value, 2.2250738585072014e-308);
  assert.equal(ulpDecimal(maxSub64), ulpDecimal(minNorm64));
});

test('infinis et NaN — champs réservés, silencieux ou signalant', () => {
  const inf = decompose(toRaw(Infinity, F32), F32);
  assert.equal(inf.kind, 'infinity');
  assert.equal(inf.expField, 255);
  assert.equal(exactValue(inf), null);
  assert.equal(ulpDecimal(inf), null);
  assert.equal(shortestRoundTrip(inf), 'Infinity');
  assert.equal(shortestRoundTrip(decompose(toRaw(-Infinity, F64), F64)), '-Infinity');

  const quiet = decompose(0x7fc00000n, F32);
  assert.equal(quiet.kind, 'nan');
  assert.equal(quiet.quietNaN, true);
  assert.equal(quiet.nanPayload, 0n);
  assert.equal(shortestRoundTrip(quiet), 'NaN');

  const signaling = decompose(0x7f800001n, F32);
  assert.equal(signaling.kind, 'nan');
  assert.equal(signaling.quietNaN, false);
  assert.equal(signaling.nanPayload, 1n);
  // Le motif d'un NaN signalant survit à l'aller-retour par les bits.
  assert.equal(rawToHex(bitsToRaw(rawToBits(0x7f800001n, F32), F32), F32), '7f800001');
});

/* -------------------------- saisie et synchronisation ---------------------- */

test('les trois entrées décrivent le même motif', () => {
  const raw = toRaw(-2.5, F32);
  assert.equal(rawToHex(raw, F32), 'c0200000');
  assert.equal(hexToRaw('C0 20 00 00', F32), raw);
  assert.equal(hexToRaw('0xc0200000', F32), raw);
  assert.equal(hexToRaw('c0_20_00_00', F32), raw);
  assert.equal(bitsToRaw(rawToBits(raw, F32), F32), raw);
  assert.equal(bitsToRaw('1100 0000 0010 0000 0000 0000 0000 0000', F32), raw);
  assert.equal(fromRaw(raw, F32), -2.5);
  assert.equal(groupHex('c0200000'), 'C0 20 00 00');
  assert.equal(groupBits('1100000000100000', 8), '11000000 00100000');
});

test('hexToRaw et bitsToRaw complètent à gauche, et refusent le reste', () => {
  assert.equal(hexToRaw('1', F32), 1n);
  assert.equal(bitsToRaw('1', F32), 1n);
  assert.equal(hexToRaw('   ', F32), null);
  assert.equal(bitsToRaw('', F32), null);
  assert.throws(() => hexToRaw('zz', F32), /hex/);
  assert.throws(() => bitsToRaw('102', F32), /bits/);
  assert.throws(() => hexToRaw('0'.repeat(9), F32), /tooLong/);
  assert.throws(() => bitsToRaw('0'.repeat(33), F32), /tooLong/);
});

test('basculer un bit change exactement ce bit', () => {
  const one = toRaw(1, F32);
  assert.equal(fromRaw(toggleBit(one, 0, F32), F32), -1);          // bit de signe
  assert.equal(rawToHex(toggleBit(one, 31, F32), F32), '3f800001');
  assert.equal(toggleBit(one, -1, F32), one);                       // hors bornes : sans effet
  assert.equal(toggleBit(one, 32, F32), one);
  assert.equal(toggleBit(one, 1.5, F32), one);
});

/* --------------------------------- erreur --------------------------------- */

test('erreur d’arrondi — exacte, et nulle quand la valeur tombe juste', () => {
  const tenth = parseDecimal('0.1');
  assert.equal(exactError(decompose(toRaw(0.1, F32), F32), tenth.exact),
    '0.000000001490116119384765625');
  assert.equal(exactError(decompose(toRaw(0.1, F64), F64), tenth.exact),
    '0.0000000000000000055511151231257827021181583404541015625');

  const quarter = parseDecimal('0.25');
  assert.equal(exactError(decompose(toRaw(0.25, F64), F64), quarter.exact), '0');
  assert.equal(relativeError('0', decompose(toRaw(0.25, F64), F64)), 0);

  // Une valeur entière trop grande pour le format s'arrondit vers le haut.
  const big = parseDecimal('16777217');                 // 2^24 + 1, hors binary32
  assert.equal(exactError(decompose(toRaw(16777217, F32), F32), big.exact), '-1');

  assert.equal(exactError(decompose(toRaw(Infinity, F64), F64), tenth.exact), null);
  assert.equal(exactError(decompose(toRaw(NaN, F64), F64), tenth.exact), null);
  assert.equal(exactError(decompose(toRaw(0.1, F64), F64), null), null);
});

test('erreur relative — un ordre de grandeur, jamais une division par zéro', () => {
  const p = decompose(toRaw(0.1, F64), F64);
  const rel = relativeError(exactError(p, parseDecimal('0.1').exact), p);
  assert.ok(rel > 0 && rel < 1e-16, `erreur relative inattendue : ${rel}`);
  assert.equal(relativeError(null, p), null);
  assert.equal(relativeError('1', decompose(toRaw(0, F64), F64)), null);
  assert.equal(relativeError('1', decompose(toRaw(Infinity, F64), F64)), null);
});

test('parseDecimal — formes acceptées, valeurs spéciales, et refus', () => {
  assert.equal(parseDecimal('12').value, 12);
  assert.equal(parseDecimal('-3.5').value, -3.5);
  assert.equal(parseDecimal('.5').value, 0.5);
  assert.equal(parseDecimal('6.02e23').value, 6.02e23);
  assert.equal(parseDecimal('1 000').value, 1000);           // séparateurs tolérés
  assert.equal(parseDecimal('1_000').value, 1000);
  assert.equal(parseDecimal(''), null);
  assert.ok(Number.isNaN(parseDecimal('nan').value));
  assert.equal(parseDecimal('-Infinity').value, -Infinity);
  assert.equal(parseDecimal('inf').special, true);
  assert.deepEqual(parseDecimal('12.5').exact, { num: 125n, scale: 1 });
  assert.deepEqual(parseDecimal('1e3').exact, { num: 1000n, scale: 0 });

  for (const bad of ['0x10', '1/0', '2**64', 'alert(1)', '1,5', '--1', '1e', 'Infinity ans', '٣']) {
    assert.throws(() => parseDecimal(bad), /decimal/, `« ${bad} » aurait dû être refusé`);
  }
});

/* ------------------------------ entrée hostile ----------------------------- */

test('entrée hostile — volume, exposant absurde et pollution de prototype', () => {
  // Cinq mégaoctets collés : la saisie est tronquée avant tout calcul, et le
  // reste devient un refus propre, jamais un gel de l'onglet.
  const flood = '9'.repeat(5 * 1024 * 1024);
  const t0 = Date.now();
  const parsed = parseDecimal(flood);
  assert.ok(Date.now() - t0 < 1000, 'la troncature doit être immédiate');
  assert.equal(String(parsed.value).length < 30, true);
  assert.throws(() => hexToRaw(flood, F64), /tooLong/);
  assert.throws(() => bitsToRaw('1'.repeat(5 * 1024 * 1024), F64), /tooLong/);

  // Un exposant démesuré ne déclenche aucune exponentiation BigInt géante.
  const t1 = Date.now();
  const huge = parseDecimal('1e999999999');
  assert.equal(huge.value, Infinity);
  assert.equal(huge.exact, null, 'pas de forme exacte hors de portée');
  assert.ok(Date.now() - t1 < 1000, 'l’exposant hors bornes doit être écarté, pas calculé');
  assert.equal(rawToHex(toRaw(huge.value, F64), F64), '7ff0000000000000');

  // Rien n'est jamais lu depuis un objet construit à partir de l'entrée.
  assert.throws(() => parseDecimal('__proto__'), /decimal/);
  assert.throws(() => parseDecimal('constructor'), /decimal/);
  assert.equal(({}).polluted, undefined);
  assert.equal(MAX_INPUT, 1024);
});

/* --------------------------- calculatrice entière -------------------------- */

test('largeurs, masques et bornes', () => {
  assert.deepEqual(WIDTHS, [8, 16, 32, 64]);
  assert.equal(mask(8), 0xffn);
  assert.equal(mask(64), 0xffffffffffffffffn);
  assert.equal(MIN(8, true), -128n);
  assert.equal(MAX(8, true), 127n);
  assert.equal(MIN(8, false), 0n);
  assert.equal(MAX(64, false), 18446744073709551615n);
  assert.equal(MAX(64, true), 9223372036854775807n);
  assert.equal(wrap(-1, 8), 255n);
  assert.equal(asSigned(255n, 8), -1n);
  assert.equal(read(255n, 8, true), -1n);
  assert.equal(read(255n, 8, false), 255n);
});

test('64 bits — exact au dernier bit, ce qu’un Number ne sait pas faire', () => {
  const max = parsePattern('ffffffffffffffff', 16, 64, false);
  assert.equal(max, 18446744073709551615n);
  assert.equal(format(max, 10, 64, false), '18446744073709551615');
  assert.equal(format(max, 10, 64, true), '-1');
  // Le voisin immédiat reste distinct : un double les confondrait.
  const nearMax = parsePattern('fffffffffffffffe', 16, 64, false);
  assert.notEqual(format(nearMax, 10, 64, false), format(max, 10, 64, false));
  assert.equal(format(nearMax, 10, 64, false), '18446744073709551614');
  assert.equal(Number(18446744073709551615n), Number(18446744073709551614n),
    'la démonstration : en Number, les deux bornes se confondent');

  assert.equal(apply('xor', max, 1n, 64), 18446744073709551614n);
  assert.equal(apply('shl', 1n, 63, 64), 9223372036854775808n);
  assert.equal(apply('sar', 1n << 63n, 63, 64), mask(64));
  assert.equal(apply('shr', 1n << 63n, 63, 64), 1n);
  assert.equal(popcount(max, 64), 64);
});

test('opérations logiques et décalages sur les quatre largeurs', () => {
  assert.equal(apply('and', 0xf0n, 0x3cn, 8), 0x30n);
  assert.equal(apply('or', 0xf0n, 0x0fn, 8), 0xffn);
  assert.equal(apply('xor', 0xffn, 0x0fn, 8), 0xf0n);
  assert.equal(apply('not', 0x0fn, 0n, 8), 0xf0n);
  assert.equal(apply('not', 0n, 0n, 16), 0xffffn);

  assert.equal(apply('shl', 0x80n, 1, 8), 0n, 'ce qui déborde est perdu');
  assert.equal(apply('shr', 0x80n, 7, 8), 1n);
  assert.equal(apply('sar', 0x80n, 7, 8), 0xffn, 'le bit de signe est recopié');
  assert.equal(apply('sar', 0x40n, 6, 8), 1n);
  assert.equal(apply('rotl', 0x81n, 1, 8), 0x03n);
  assert.equal(apply('rotr', 0x81n, 1, 8), 0xc0n);
  assert.equal(apply('rotl', 0x1234n, 16, 16), 0x1234n, 'une rotation complète ne change rien');
  assert.equal(apply('rotr', 0x1234n, 16, 16), 0x1234n);
  assert.equal(apply('shl', 0xffffffffn, 32, 32), 0n);
  assert.equal(apply('sar', 0xffffffffn, 32, 32), 0xffffffffn);
  assert.equal(apply('shr', 0xffffffffn, 32, 32), 0n);
  assert.throws(() => apply('rm -rf', 1n, 1n, 8), /op/);
});

test('un décalage démesuré est borné, jamais exécuté tel quel', () => {
  assert.equal(normalizeAmount(1e9, 8), 8);
  assert.equal(normalizeAmount(-5, 8), 0);
  assert.equal(normalizeAmount(NaN, 8), 0);
  assert.equal(normalizeAmount(Infinity, 64), 64);
  assert.equal(normalizeAmount('3', 8), 3);
  assert.equal(apply('shl', 0xffn, 1e12, 8), 0n);
  assert.equal(apply('rotl', 0xffn, 1e12, 8), 0xffn);
  assert.ok(isShiftOp('rotr') && !isShiftOp('and'));
  assert.ok(isBinaryOp('xor') && !isBinaryOp('not'));
});

test('parsePattern — bases, signe, préfixes, et refus', () => {
  assert.equal(parsePattern('255', 10, 8, false), 255n);
  assert.equal(parsePattern('-1', 10, 8, true), 255n);
  assert.equal(parsePattern('0xff', 16, 8, false), 255n);
  assert.equal(parsePattern('0b1010', 2, 8, false), 10n);
  assert.equal(parsePattern('0o17', 8, 8, false), 15n);
  assert.equal(parsePattern('  ', 10, 8, false), null);
  assert.throws(() => parsePattern('256', 10, 8, false), /range/);
  assert.throws(() => parsePattern('128', 10, 8, true), /range/);
  assert.throws(() => parsePattern('-129', 10, 8, true), /range/);
  assert.throws(() => parsePattern('-1', 10, 8, false), /range/);
  assert.throws(() => parsePattern('2', 2, 8, false), /digit/);
  assert.throws(() => parsePattern('ff', 10, 8, false), /digit/);
  assert.throws(() => parsePattern('0x', 16, 8, false), /empty/);
  assert.throws(() => parsePattern('__proto__', 16, 32, false), /digit/);
  // Une saisie fleuve est tronquée avant conversion : elle sort en refus.
  assert.throws(() => parsePattern('9'.repeat(1_000_000), 10, 64, false), /range/);
});

test('affichage : bits, hexadécimal, groupement et bascule', () => {
  assert.equal(bitsOf(5n, 8), '00000101');
  assert.equal(bitsOf(-1, 16), '1111111111111111');
  assert.equal(hexOf(255n, 32), '000000ff');
  assert.equal(group('11110000', 4), '1111 0000');
  assert.equal(group('101010', 4), '10 1010');
  assert.equal(toggleIntBit(0n, 7, 8), 1n);
  assert.equal(toggleIntBit(0n, 0, 8), 0x80n);
  assert.equal(toggleIntBit(0xffn, 0, 8), 0x7fn);
  assert.equal(toggleIntBit(0n, 8, 8), 0n, 'hors bornes : sans effet');
  assert.equal(toggleIntBit(0n, -1, 8), 0n);
  assert.equal(popcount(0b1011n, 8), 3);
  assert.equal(format(-1, 16, 8, false), 'ff');
});

/* ---------------------------- registre et i18n ---------------------------- */

test('l’outil est au catalogue et traduit des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'ieee754');
  assert.ok(tool, 'ieee754 absent du registre');
  assert.equal(tool.category, 'encoding');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.ieee754.${suffix}`], `tool.ieee754.${suffix} manquant en anglais`);
    assert.ok(FR[`tool.ieee754.${suffix}`], `tool.ieee754.${suffix} manquant en français`);
  }
  const keys = Object.keys(EN).filter((k) => k.startsWith('bits.'));
  assert.ok(keys.length > 60, `catalogue « bits. » incomplet : ${keys.length} clés`);
  for (const k of keys) assert.ok(FR[k], `${k} manquant en français`);
});
