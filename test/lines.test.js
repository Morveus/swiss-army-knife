/* Operations on lists of lines: the ordering rules, the deduplication and its
   counts, the set algebra, the whole pipeline, and hostile input — a list whose
   lines are named after the prototype chain, and one far bigger than the bounds
   allow. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  splitLines, foldKey, leadingNumber, sortLines, dedupeLines, duplicatesOf,
  randomInt, shuffleLines, trimLines, removeEmpty, affixLines, numberLines,
  setOperation, processLines, processSets,
  SORT_MODES, SET_OPS, MAX_INPUT, MAX_LINES, MAX_LINE_LEN, MAX_AFFIX,
} from '../public/js/lib/lines.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId, search } from '../public/js/registry.js';

/* A generator replaying a fixed sequence of choices, so a shuffle can be
   *proved* rather than observed to look plausible. */
function scripted(sequence) {
  let i = 0;
  return (n) => {
    assert.ok(i < sequence.length, 'the scripted generator ran out of values');
    const v = sequence[i++];
    assert.ok(v >= 0 && v < n, `scripted value ${v} outside [0, ${n}[`);
    return v;
  };
}

/* ---------------------------------- Reading -------------------------------- */

test('splitLines — the three line endings, and no phantom last line', () => {
  assert.deepEqual(splitLines('a\nb\nc').lines, ['a', 'b', 'c']);
  assert.deepEqual(splitLines('a\r\nb\r\nc').lines, ['a', 'b', 'c']);
  assert.deepEqual(splitLines('a\rb\rc').lines, ['a', 'b', 'c']);
  assert.deepEqual(splitLines('a\nb\n').lines, ['a', 'b']);
  assert.deepEqual(splitLines('a\nb\r\n').lines, ['a', 'b']);
  assert.deepEqual(splitLines('').lines, []);
  assert.deepEqual(splitLines('\n').lines, []);
  assert.deepEqual(splitLines('\n\n').lines, ['', '']);   // two breaks, two empty lines
  assert.deepEqual(splitLines(null).lines, []);
  assert.deepEqual(splitLines(undefined).lines, []);
  assert.deepEqual(splitLines('a\n\nb').lines, ['a', '', 'b']);
});

test('splitLines — the bounds are enforced and reported', () => {
  const many = splitLines(Array.from({ length: MAX_LINES + 500 }, (_, i) => `l${i}`).join('\n'));
  assert.equal(many.lines.length, MAX_LINES);
  assert.equal(many.truncated, true);

  const long = splitLines(`${'x'.repeat(MAX_LINE_LEN + 50)}\nshort`);
  assert.equal(long.lines[0].length, MAX_LINE_LEN);
  assert.equal(long.lines[1], 'short');
  assert.equal(long.cut, 1);

  const huge = splitLines('a\n'.repeat(MAX_INPUT));      // way past MAX_INPUT characters
  assert.equal(huge.truncated, true);
  assert.ok(huge.lines.length <= MAX_LINES);
});

/* -------------------------------- Comparison ------------------------------- */

test('foldKey — case and accent folding, and Unicode normalisation', () => {
  assert.equal(foldKey('Été'), foldKey('Été'.normalize('NFC')));
  assert.equal(foldKey('Été', { accentSensitive: false }), 'Ete');
  assert.equal(foldKey('Été', { caseSensitive: false }), 'été');
  assert.equal(foldKey('Été', { caseSensitive: false, accentSensitive: false }), 'ete');
  // A decomposed é and a precomposed é are the same line either way.
  assert.equal(foldKey('é'), foldKey('é'));
});

test('leadingNumber — reads a sort key, or nothing at all', () => {
  assert.equal(leadingNumber('12 apples'), 12);
  assert.equal(leadingNumber('  -3.5 degrees'), -3.5);
  assert.equal(leadingNumber('+7'), 7);
  assert.equal(leadingNumber('3,25 €'), 3.25);
  assert.equal(leadingNumber('.5x'), 0.5);
  assert.equal(leadingNumber('apples 12'), null);
  assert.equal(leadingNumber(''), null);
  assert.equal(leadingNumber(null), null);
});

test('sortLines — alphabetical, natural, numeric, by length', () => {
  assert.deepEqual(sortLines(['banana', 'apple', 'cherry'], { mode: 'alpha' }), ['apple', 'banana', 'cherry']);

  // Natural reads the numbers inside the line: file2 before file10.
  assert.deepEqual(sortLines(['file10', 'file2', 'file1'], { mode: 'natural' }), ['file1', 'file2', 'file10']);
  assert.deepEqual(sortLines(['file10', 'file2', 'file1'], { mode: 'alpha' }), ['file1', 'file10', 'file2']);

  // Numeric reads a leading number; what has none goes last, in both directions.
  assert.deepEqual(sortLines(['10 b', '2 a', 'zzz', '-1 c'], { mode: 'numeric' }), ['-1 c', '2 a', '10 b', 'zzz']);
  assert.deepEqual(sortLines(['10 b', '2 a', 'zzz', '-1 c'], { mode: 'numeric', reverse: true }), ['zzz', '10 b', '2 a', '-1 c']);

  assert.deepEqual(sortLines(['ccc', 'a', 'bb'], { mode: 'length' }), ['a', 'bb', 'ccc']);
  // Length counts code points, not UTF-16 units: one emoji is one character.
  assert.deepEqual(sortLines(['🙂', 'ab'], { mode: 'length' }), ['🙂', 'ab']);

  assert.deepEqual(sortLines(['b', 'a'], { mode: 'none' }), ['b', 'a']);
  assert.deepEqual(sortLines(['b', 'a'], { mode: 'none', reverse: true }), ['a', 'b']);
  assert.deepEqual(SORT_MODES, ['none', 'alpha', 'natural', 'numeric', 'length']);
});

test('sortLines — the sensitivity switches reach the collator', () => {
  const mixed = ['b', 'A', 'a', 'B'];
  // Case-insensitive: a and A are equal, so the stable sort keeps their order.
  assert.deepEqual(sortLines(mixed, { mode: 'alpha', caseSensitive: false }), ['A', 'a', 'b', 'B']);
  assert.deepEqual(sortLines(['éclair', 'eclair', 'zebra'], { mode: 'alpha' }).at(-1), 'zebra');
  // An impossible locale falls back rather than throwing.
  assert.deepEqual(sortLines(['b', 'a'], { mode: 'alpha', locale: '!!!' }), ['a', 'b']);
  // The input is never mutated.
  const original = ['c', 'a', 'b'];
  sortLines(original, { mode: 'alpha' });
  assert.deepEqual(original, ['c', 'a', 'b']);
});

/* ------------------------------ Deduplication ------------------------------ */

test('dedupeLines — keeps the first form, counts every repeat', () => {
  const r = dedupeLines(['a', 'b', 'a', 'c', 'a']);
  assert.deepEqual(r.lines, ['a', 'b', 'c']);
  assert.equal(r.removed, 2);
  assert.deepEqual(r.counts, [{ line: 'a', count: 3 }, { line: 'b', count: 1 }, { line: 'c', count: 1 }]);

  const folded = dedupeLines(['Été', 'ete', 'ETE'], { caseSensitive: false, accentSensitive: false });
  assert.deepEqual(folded.lines, ['Été']);            // the first spelling is the one kept
  assert.equal(folded.removed, 2);
  assert.equal(dedupeLines(['Été', 'ete']).removed, 0);
});

test('duplicatesOf — only the repeats, most frequent first', () => {
  assert.deepEqual(duplicatesOf(['a', 'b', 'b', 'c', 'c', 'c']), [
    { line: 'c', count: 3 },
    { line: 'b', count: 2 },
  ]);
  assert.deepEqual(duplicatesOf(['a', 'b']), []);
});

/* --------------------------------- Shuffle --------------------------------- */

test('randomInt — inside the bounds, and refusing an impossible size', () => {
  assert.equal(randomInt(1), 0);
  for (let i = 0; i < 400; i++) {
    const v = randomInt(7);
    assert.ok(Number.isInteger(v) && v >= 0 && v < 7, `out of range: ${v}`);
  }
  assert.throws(() => randomInt(0), RangeError);
  assert.throws(() => randomInt(-2), RangeError);
  assert.throws(() => randomInt(2.5), RangeError);
  assert.throws(() => randomInt(NaN), RangeError);
  assert.throws(() => randomInt(0x100000001), RangeError);
});

test('shuffleLines — Fisher-Yates is a bijection onto the permutations', () => {
  const items = ['a', 'b', 'c'];
  const seen = new Set();
  // The backward walk consumes one draw of size 3 then one of size 2: six
  // sequences in all, and each must give a different permutation.
  for (let x = 0; x < 3; x++) {
    for (let y = 0; y < 2; y++) {
      seen.add(shuffleLines(items, scripted([x, y])).join(''));
    }
  }
  assert.equal(seen.size, 6, 'the shuffle is not a bijection: some order is favoured');
  // The list itself is untouched, and the shuffled copy is a permutation of it.
  const out = shuffleLines(items);
  assert.deepEqual(items, ['a', 'b', 'c']);
  assert.deepEqual([...out].sort(), ['a', 'b', 'c']);
  assert.deepEqual(shuffleLines([]), []);
  assert.deepEqual(shuffleLines(['only']), ['only']);
});

/* --------------------------------- Tidying --------------------------------- */

test('trimLines, removeEmpty, affixLines', () => {
  assert.deepEqual(trimLines(['  a  ', '\tb\t', 'c']), ['a', 'b', 'c']);
  assert.deepEqual(removeEmpty(['a', '', '   ', '\t', 'b']), ['a', 'b']);
  assert.deepEqual(affixLines(['a', 'b'], { prefix: '- ', suffix: ';' }), ['- a;', '- b;']);
  assert.deepEqual(affixLines(['a'], {}), ['a']);
  // A prefix longer than the bound is cut, not refused.
  assert.equal(affixLines(['x'], { prefix: 'p'.repeat(MAX_AFFIX + 10) })[0].length, MAX_AFFIX + 1);
});

test('numberLines — start, step, padding and separator', () => {
  assert.deepEqual(numberLines(['a', 'b']), ['1. a', '2. b']);
  assert.deepEqual(numberLines(['a', 'b'], { start: 10, separator: ') ' }), ['10) a', '11) b']);
  assert.deepEqual(numberLines(['a', 'b', 'c'], { step: 5 }), ['1. a', '6. b', '11. c']);
  // Padding lines the numbers up on the widest one.
  assert.deepEqual(numberLines(Array.from({ length: 10 }, (_, i) => `l${i}`), { pad: true }).slice(0, 2), ['01. l0', '02. l1']);
  // A nonsense start or step falls back rather than writing NaN into the list.
  assert.deepEqual(numberLines(['a'], { start: NaN, step: 0 }), ['1. a']);
  assert.deepEqual(numberLines([]), []);
});

/* ------------------------------- Set algebra ------------------------------- */

test('setOperation — the five operations, order and uniqueness kept', () => {
  const A = ['a', 'b', 'c', 'b'];
  const B = ['c', 'd', 'a'];
  assert.deepEqual(setOperation(A, B, 'union'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(setOperation(A, B, 'intersection'), ['a', 'c']);
  assert.deepEqual(setOperation(A, B, 'aMinusB'), ['b']);
  assert.deepEqual(setOperation(A, B, 'bMinusA'), ['d']);
  assert.deepEqual(setOperation(A, B, 'symmetric'), ['b', 'd']);
  assert.deepEqual(SET_OPS, ['union', 'intersection', 'aMinusB', 'bMinusA', 'symmetric']);
  assert.throws(() => setOperation(A, B, 'nonsense'), RangeError);
});

test('setOperation — the switches decide what counts as the same line', () => {
  const A = ['Café', 'Thé'];
  const B = ['cafe'];
  assert.deepEqual(setOperation(A, B, 'intersection'), []);
  assert.deepEqual(setOperation(A, B, 'intersection', { caseSensitive: false, accentSensitive: false }), ['Café']);
  assert.deepEqual(setOperation(A, B, 'aMinusB', { caseSensitive: false, accentSensitive: false }), ['Thé']);
  // Empty sides behave.
  assert.deepEqual(setOperation([], B, 'union'), ['cafe']);
  assert.deepEqual(setOperation(A, [], 'intersection'), []);
});

/* -------------------------------- Pipelines -------------------------------- */

test('processLines — the order of the steps is the order that makes sense', () => {
  const r = processLines('  b  \n\n  a  \n  b  ', { trim: true, dropEmpty: true, dedupe: true, sort: 'alpha' });
  assert.deepEqual(r.lines, ['a', 'b']);
  assert.equal(r.stats.input, 4);
  assert.equal(r.stats.output, 2);
  assert.equal(r.stats.duplicates, 1);

  // Decoration comes after ordering: the sort must not see the numbering.
  const n = processLines('10\n9', { sort: 'numeric', number: true });
  assert.deepEqual(n.lines, ['1. 9', '2. 10']);

  // The repeats are counted even when they are not removed.
  const kept = processLines('a\na\nb', {});
  assert.deepEqual(kept.lines, ['a', 'a', 'b']);
  assert.equal(kept.stats.duplicates, 0);
  assert.equal(kept.stats.repeats, 1);
});

test('processLines — shuffling, prefixes and an empty input', () => {
  const shuffled = processLines('a\nb\nc', { shuffle: true }, scripted([0, 0]));
  assert.deepEqual([...shuffled.lines].sort(), ['a', 'b', 'c']);
  assert.deepEqual(processLines('a\nb', { prefix: '> ', suffix: ' <' }).lines, ['> a <', '> b <']);
  const empty = processLines('', {});
  assert.deepEqual(empty.lines, []);
  assert.deepEqual(empty.stats, { input: 0, output: 0, duplicates: 0, repeats: 0, truncated: false, cut: 0 });
});

test('processSets — the counters count what they say they count', () => {
  const r = processSets('a\nb\nb\nc', 'c\nd', { op: 'union', sort: 'alpha' });
  assert.deepEqual(r.lines, ['a', 'b', 'c', 'd']);
  assert.equal(r.stats.inputA, 4);
  assert.equal(r.stats.inputB, 2);
  assert.equal(r.stats.output, 4);
  // Six lines came in, four distinct ones exist: two were repeats.
  assert.equal(r.stats.duplicates, 2);

  // An intersection leaves lines out, but those are not duplicates: the counter
  // is measured against the union whatever the operation.
  const inter = processSets('a\nb\nb\nc', 'c\nd', { op: 'intersection' });
  assert.deepEqual(inter.lines, ['c']);
  assert.equal(inter.stats.duplicates, 2);

  const tidied = processSets('  a  \n\n b', 'a', { op: 'aMinusB', trim: true, dropEmpty: true });
  assert.deepEqual(tidied.lines, ['b']);
});

/* ------------------------------ Hostile input ------------------------------ */

test('hostile input — lines named after the prototype chain stay lines', () => {
  const nasty = '__proto__\nconstructor\nprototype\n__proto__\ntoString\nvalueOf\nhasOwnProperty';

  const r = processLines(nasty, { dedupe: true, sort: 'alpha' });
  assert.equal(r.lines.length, 6, 'one __proto__ removed, nothing else lost');
  assert.deepEqual([...r.lines].sort(), ['__proto__', 'constructor', 'hasOwnProperty', 'prototype', 'toString', 'valueOf'].sort());
  assert.equal(r.stats.duplicates, 1);

  // Nothing leaked onto Object.prototype, and no key of it was mistaken for a
  // line already seen.
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(dedupeLines(['toString']).lines.length, 1);
  assert.equal(dedupeLines(['__proto__', '__proto__']).removed, 1);

  // The set algebra is indexed the same way.
  assert.deepEqual(setOperation(['__proto__', 'a'], ['__proto__'], 'intersection'), ['__proto__']);
  assert.deepEqual(setOperation(['__proto__', 'a'], ['__proto__'], 'aMinusB'), ['a']);
  assert.deepEqual(setOperation(['a'], ['toString'], 'union'), ['a', 'toString']);
});

test('hostile input — an oversized paste is bounded, not survived', () => {
  const flood = `${'x'.repeat(MAX_LINE_LEN * 2)}\n`.repeat(200);
  const started = Date.now();
  const r = processLines(flood, { trim: true, dedupe: true, sort: 'alpha', number: true });
  assert.ok(Date.now() - started < 5000, 'the pipeline must not hang on a big paste');
  assert.equal(r.stats.truncated, true);
  for (const line of r.lines) assert.ok(line.length <= MAX_LINE_LEN + 16, 'a line escaped its bound');

  // A pathological single line: no line break at all, past the input bound.
  const oneLine = processLines('y'.repeat(MAX_INPUT + 1000), {});
  assert.equal(oneLine.stats.truncated, true);
  assert.equal(oneLine.lines.length, 1);
  assert.equal(oneLine.lines[0].length, MAX_LINE_LEN);

  // And in the two-list pipeline.
  const sets = processSets('a\n'.repeat(MAX_LINES + 100), 'a', { op: 'union' });
  assert.equal(sets.stats.truncated, true);
  assert.deepEqual(sets.lines, ['a']);
});

/* -------------------------------- Catalogue -------------------------------- */

test('the tool is in the catalogue, translated on both sides, and findable', () => {
  const tool = byId('lines');
  assert.ok(tool, 'lines is missing from the registry');
  assert.equal(tool.category, 'text');
  assert.ok(TOOLS.filter((x) => x.id === 'lines').length === 1);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.lines.${suffix}`], `tool.lines.${suffix} missing in English`);
    assert.ok(FR[`tool.lines.${suffix}`], `tool.lines.${suffix} missing in French`);
  }
  for (const key of ['lines.mode.single', 'lines.op.union', 'lines.sort.natural', 'lines.statDuplicates']) {
    assert.ok(EN[key] && FR[key], `${key} missing on one side`);
  }
  assert.ok(search('dédupliquer').some((x) => x.id === 'lines'));
  assert.ok(search('intersection').some((x) => x.id === 'lines'));
});
