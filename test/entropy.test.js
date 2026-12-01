import test from 'node:test';
import assert from 'node:assert/strict';

import { symbols, counts, shannon, analyse, level } from '../public/js/lib/entropy.js';
import { formatSymbol } from '../public/js/tools/entropy.js';
import { TOOLS, byId, search } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const close = (actual, expected, msg) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, msg ?? `${actual} != ${expected}`);

test('symbols — code points by default, UTF-8 bytes on demand', () => {
  assert.deepEqual(symbols('abc'), ['a', 'b', 'c']);
  // An astral character is one code point but four bytes.
  assert.equal(symbols('\u{1F600}').length, 1);
  assert.deepEqual(symbols('\u{1F600}', 'bytes'), [0xf0, 0x9f, 0x98, 0x80]);
  assert.deepEqual(symbols('é', 'bytes'), [0xc3, 0xa9]);
  assert.deepEqual(symbols(''), []);
});

test('counts — occurrences, in order of first appearance', () => {
  assert.deepEqual([...counts(symbols('banana')).entries()], [['b', 1], ['a', 3], ['n', 2]]);
});

test('shannon — the textbook values', () => {
  close(shannon(counts(symbols(''))), 0, 'empty content carries nothing');
  close(shannon(counts(symbols('aaaaaa'))), 0, 'a single repeated symbol carries nothing');
  close(shannon(counts(symbols('ab'))), 1, 'a fair coin is one bit');
  close(shannon(counts(symbols('abcd'))), 2, 'four equiprobable symbols are two bits');
  close(shannon(counts(symbols('abcdefgh'))), 3);
  // Biased coin, 3/4 against 1/4: 0.811278… bits.
  close(shannon(counts(symbols('aaab'))), 0.75 * Math.log2(4 / 3) + 0.25 * 2);
  // The result never depends on the order the symbols come in.
  close(shannon(counts(symbols('aaab'))), shannon(counts(symbols('abaa'))));
});

test('shannon — no negative zero, no NaN on the degenerate cases', () => {
  assert.ok(Object.is(shannon(new Map([['a', 5]])), 0), 'must be +0, never -0');
  assert.equal(shannon(new Map()), 0);
  assert.equal(shannon(new Map([['a', 0]])), 0);
});

test('analyse — the whole reading of a uniform content', () => {
  const a = analyse('abcd');
  assert.equal(a.unit, 'chars');
  assert.equal(a.length, 4);
  assert.equal(a.distinct, 4);
  close(a.perSymbol, 2);
  close(a.maxPerSymbol, 2);
  close(a.uniformity, 1, 'a flat distribution is perfectly uniform');
  close(a.totalBits, 8);
  assert.equal(a.minBytes, 1);
});

test('analyse — a repeated symbol is zero everywhere, without dividing by zero', () => {
  const a = analyse('aaaa');
  assert.equal(a.distinct, 1);
  assert.equal(a.perSymbol, 0);
  assert.equal(a.maxPerSymbol, 0);
  assert.equal(a.uniformity, 0);
  assert.equal(a.totalBits, 0);
  assert.equal(a.minBytes, 0);
});

test('analyse — empty content stays readable', () => {
  const a = analyse('');
  assert.deepEqual([a.length, a.distinct, a.perSymbol, a.totalBits, a.minBytes], [0, 0, 0, 0, 0]);
  assert.deepEqual(a.table, []);
});

test('analyse — the byte reading differs from the character reading', () => {
  const chars = analyse('éé');
  const bytes = analyse('éé', 'bytes');
  assert.equal(chars.length, 2);
  assert.equal(chars.perSymbol, 0, 'one repeated character carries nothing');
  assert.equal(bytes.length, 4);
  assert.equal(bytes.distinct, 2);
  close(bytes.perSymbol, 1, 'two bytes alternating, one bit each');
});

test('shannon — 256 equiprobable bytes are exactly the 8 bits of a byte', () => {
  close(shannon(counts(Array.from({ length: 256 }, (_, i) => i))), 8);
});

test('analyse — the table is sorted, complete, and its shares add up to 1', () => {
  const a = analyse('banana');
  assert.deepEqual(a.table.map((r) => r.symbol), ['a', 'n', 'b']);
  assert.deepEqual(a.table.map((r) => r.count), [3, 2, 1]);
  close(a.table.reduce((sum, r) => sum + r.share, 0), 1);
  assert.equal(a.table.length, a.distinct);
});

test('analyse — an equal count is broken by the symbol, so the order is stable', () => {
  assert.deepEqual(analyse('cba').table.map((r) => r.symbol), ['a', 'b', 'c']);
  assert.deepEqual(analyse('\u0001ÿ', 'bytes').table.map((r) => r.symbol), [0x01, 0xbf, 0xc3]);
});

test('analyse — the compressed size never claims to beat the content', () => {
  const a = analyse('the quick brown fox jumps over the lazy dog', 'bytes');
  assert.ok(a.perSymbol > 3 && a.perSymbol < 5, `prose sits around 4 bits: ${a.perSymbol}`);
  assert.ok(a.minBytes <= a.length, 'an ideal compressor does not inflate');
});

test('level — the three verdicts', () => {
  assert.equal(level(1), 'ok');
  assert.equal(level(0.96), 'ok');
  assert.equal(level(0.94), 'warn');
  assert.equal(level(0.75), 'warn');
  assert.equal(level(0.74), 'danger');
  assert.equal(level(0), 'danger');
});

test('formatSymbol — everything stays readable, control characters included', () => {
  assert.equal(formatSymbol('a'), 'a');
  assert.equal(formatSymbol(' '), '␣');
  assert.equal(formatSymbol('\n'), '\\n');
  assert.equal(formatSymbol('\t'), '\\t');
  assert.equal(formatSymbol('\r'), '\\r');
  assert.equal(formatSymbol('\u0000'), 'U+0000');
  assert.equal(formatSymbol('\u007f'), 'U+007F');
  assert.equal(formatSymbol('é'), 'é');
  assert.equal(formatSymbol(0x41), '41');
  assert.equal(formatSymbol(0x00), '00');
  assert.equal(formatSymbol(255), 'ff');
});

test('the tool is in the catalogue, translated on both sides and findable', () => {
  const tool = byId('entropy');
  assert.ok(tool, 'entropy must be listed in TOOLS');
  assert.equal(tool.category, 'text');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const catalog of [EN, FR]) {
    for (const suffix of ['name', 'desc', 'keywords']) {
      assert.ok(catalog[`tool.entropy.${suffix}`], `missing tool.entropy.${suffix}`);
    }
  }
  assert.ok(search('entropy').map((x) => x.id).includes('entropy'));
  assert.ok(search('shannon').map((x) => x.id).includes('entropy'));
  assert.ok(search('entropie').map((x) => x.id).includes('entropy'));
});
