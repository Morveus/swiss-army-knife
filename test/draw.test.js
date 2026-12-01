/* Random draws: the shuffle proved unbiased rather than merely observed to be
   plausible, the bounds of every entry point, and hostile input, which must be
   refused rather than survived. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  randomInt, parseList, shuffle, drawItems, parseDice, rollDice, diceLabel,
  randomInRange, flipCoins, makeGroups,
  MAX_INPUT, MAX_ITEMS, MAX_ITEM_LEN, MAX_DRAW, MAX_DICE, MAX_FACES, MAX_COINS, MAX_GROUPS,
} from '../public/js/lib/draw.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';
import { TOOLS, byId, search } from '../public/js/registry.js';

/* A generator that replays a fixed sequence of choices: `rand(n)` returns the
   next value, checked to be in range. It is what makes the shuffle provable —
   enumerate every sequence, count every permutation. */
function scripted(sequence) {
  let i = 0;
  return (n) => {
    assert.ok(i < sequence.length, 'the scripted generator ran out of values');
    const v = sequence[i++];
    assert.ok(v >= 0 && v < n, `scripted value ${v} outside [0, ${n}[`);
    return v;
  };
}

test('randomInt — inside the bounds, and refusing an impossible size', () => {
  assert.equal(randomInt(1), 0);
  for (let i = 0; i < 500; i++) {
    const v = randomInt(6);
    assert.ok(Number.isInteger(v) && v >= 0 && v < 6, `out of range: ${v}`);
  }
  assert.throws(() => randomInt(0), RangeError);
  assert.throws(() => randomInt(-3), RangeError);
  assert.throws(() => randomInt(1.5), RangeError);
  assert.throws(() => randomInt(NaN), RangeError);
  assert.throws(() => randomInt(2 ** 40), RangeError);
});

test('randomInt — every value comes out, none dominates', () => {
  const counts = new Array(8).fill(0);
  const draws = 40000;
  for (let i = 0; i < draws; i++) counts[randomInt(8)]++;
  const expected = draws / 8;
  for (const [value, n] of counts.entries()) {
    assert.ok(n > expected * 0.85 && n < expected * 1.15, `value ${value} drawn ${n} times, expected around ${expected}`);
  }
});

/* The proof, not a sample: for four elements there are 4! = 24 sequences of
   choices, and a correct Fisher-Yates maps them one to one onto the 24
   permutations. A biased shuffle (drawing over the whole array) would produce
   4^4 = 256 sequences over 24 permutations, which cannot divide evenly — some
   orders would then be strictly more likely. */
test('shuffle — Fisher-Yates hits every permutation exactly once', () => {
  const items = ['a', 'b', 'c', 'd'];
  const seen = new Map();
  for (let j3 = 0; j3 < 4; j3++) {
    for (let j2 = 0; j2 < 3; j2++) {
      for (let j1 = 0; j1 < 2; j1++) {
        const key = shuffle(items, scripted([j3, j2, j1])).join('');
        seen.set(key, (seen.get(key) || 0) + 1);
      }
    }
  }
  assert.equal(seen.size, 24, 'every permutation must be reachable');
  for (const [perm, n] of seen) assert.equal(n, 1, `${perm} reachable ${n} times`);
});

test('shuffle — keeps the multiset, leaves the input alone', () => {
  const items = Array.from({ length: 50 }, (_, i) => `x${i}`);
  const frozen = items.slice();
  const out = shuffle(items);
  assert.deepEqual(items, frozen, 'the source list must not be touched');
  assert.deepEqual(out.slice().sort(), frozen.slice().sort());
  assert.equal(shuffle([]).length, 0);
  assert.deepEqual(shuffle(['only']), ['only']);
});

test('shuffle — no position is stuck, over many runs', () => {
  const items = ['a', 'b', 'c', 'd', 'e'];
  const positions = items.map(() => new Set());
  for (let i = 0; i < 2000; i++) {
    const out = shuffle(items);
    out.forEach((v, idx) => positions[items.indexOf(v)].add(idx));
  }
  for (const [i, set] of positions.entries()) {
    assert.equal(set.size, items.length, `element ${items[i]} never reached every position`);
  }
});

test('parseList — separators, trimming, empty entries', () => {
  assert.deepEqual(parseList('a\nb\n\n c ').items, ['a', 'b', 'c']);
  assert.deepEqual(parseList('a, b ;c\nd', { separator: 'commas' }).items, ['a', 'b', 'c', 'd']);
  assert.deepEqual(parseList('a  b\tc', { separator: 'spaces' }).items, ['a', 'b', 'c']);
  assert.deepEqual(parseList('a\r\nb').items, ['a', 'b']);
  assert.deepEqual(parseList('').items, []);
  assert.deepEqual(parseList(null).items, []);
  assert.deepEqual(parseList(undefined).items, []);
  assert.deepEqual(parseList('a\na\nb', { dedupe: true }).items, ['a', 'b']);
  assert.deepEqual(parseList('a\na\nb').items, ['a', 'a', 'b']);
});

test('parseList — hostile input is bounded, never fatal', () => {
  const huge = 'x\n'.repeat(MAX_INPUT);              // twice the ceiling, in characters
  const big = parseList(huge);
  assert.ok(big.truncated, 'an over-long paste must say so');
  assert.ok(big.items.length <= MAX_ITEMS);

  const many = parseList(Array.from({ length: MAX_ITEMS + 500 }, (_, i) => `i${i}`).join('\n'));
  assert.equal(many.items.length, MAX_ITEMS);
  assert.ok(many.truncated);

  const long = parseList(`${'z'.repeat(MAX_ITEM_LEN + 50)}\nshort`);
  assert.equal(long.items[0].length, MAX_ITEM_LEN);
  assert.equal(long.cut, 1);

  // Reserved words stay plain strings: nothing here builds an object from text.
  const nasty = parseList('__proto__\nconstructor\nprototype\n{"__proto__":{"polluted":1}}');
  assert.deepEqual(nasty.items, ['__proto__', 'constructor', 'prototype', '{"__proto__":{"polluted":1}}']);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  for (const item of nasty.items) assert.equal(typeof item, 'string');

  // A million characters on one line: bounded, and fast.
  const started = Date.now();
  const wall = parseList('a'.repeat(1000000));
  assert.ok(wall.truncated);
  assert.equal(wall.items.length, 1);
  assert.ok(Date.now() - started < 2000, 'the parse must not take seconds');
});

test('drawItems — without replacement nothing comes out twice', () => {
  const items = ['a', 'b', 'c', 'd', 'e'];
  for (let i = 0; i < 200; i++) {
    const out = drawItems(items, 3);
    assert.equal(out.length, 3);
    assert.equal(new Set(out).size, 3, 'a draw without replacement must not repeat');
    for (const v of out) assert.ok(items.includes(v));
  }
  assert.deepEqual(drawItems(items, 5).slice().sort(), items.slice().sort());
});

test('drawItems — every entry can come out first', () => {
  const items = ['a', 'b', 'c', 'd'];
  const first = new Set();
  for (let i = 0; i < 500; i++) first.add(drawItems(items, 1)[0]);
  assert.equal(first.size, items.length);
});

test('drawItems — with replacement, repeats are allowed', () => {
  const out = drawItems(['a'], 5, { replacement: true });
  assert.deepEqual(out, ['a', 'a', 'a', 'a', 'a']);
  assert.equal(drawItems(['a', 'b'], 100, { replacement: true }).length, 100);
});

test('drawItems — refusals', () => {
  setLang('en');
  assert.throws(() => drawItems([], 1), /empty/i);
  assert.throws(() => drawItems(['a'], 0), /at least one/i);
  assert.throws(() => drawItems(['a'], -2), /at least one/i);
  assert.throws(() => drawItems(['a'], MAX_DRAW + 1, { replacement: true }), /At most/i);
  assert.throws(() => drawItems(['a', 'b'], 3), /only holds 2/i);
  assert.throws(() => drawItems(['a'], 'nope'), /at least one/i);
});

test('parseDice — the usual notations', () => {
  assert.deepEqual(parseDice('2d6'), { count: 2, faces: 6, modifier: 0 });
  assert.deepEqual(parseDice('d20'), { count: 1, faces: 20, modifier: 0 });
  assert.deepEqual(parseDice('D20'), { count: 1, faces: 20, modifier: 0 });
  assert.deepEqual(parseDice(' 4 d 6 + 3 '), { count: 4, faces: 6, modifier: 3 });
  assert.deepEqual(parseDice('3d10-2'), { count: 3, faces: 10, modifier: -2 });
  assert.equal(diceLabel(parseDice('4d6+3')), '4d6+3');
  assert.equal(diceLabel(parseDice('3d10-2')), '3d10-2');
  assert.equal(diceLabel(parseDice('d20')), '1d20');
});

test('parseDice — refuses anything else', () => {
  setLang('en');
  for (const bad of ['', 'd', '6', 'd1', '0d6', 'abc', '2d6+', '2d6++1', '2x6', '2d6 2d6', 'd6;alert(1)']) {
    assert.throws(() => parseDice(bad), Error, `"${bad}" should be refused`);
  }
  assert.throws(() => parseDice(`${MAX_DICE + 1}d6`), /Between 1 and/i);
  assert.throws(() => parseDice(`2d${MAX_FACES + 1}`), /At most/i);
  assert.throws(() => parseDice('2d6+1'.padEnd(40, '0')), /notation/i);
  assert.throws(() => parseDice(null), /notation/i);
  // No catastrophic backtracking on a long hostile string.
  const started = Date.now();
  assert.throws(() => parseDice('9'.repeat(10000) + 'd'));
  assert.ok(Date.now() - started < 500);
});

test('rollDice — every result inside the die, totals consistent', () => {
  for (let i = 0; i < 500; i++) {
    const r = rollDice('3d6+2');
    assert.equal(r.rolls.length, 3);
    for (const v of r.rolls) assert.ok(v >= 1 && v <= 6, `a d6 rolled ${v}`);
    assert.equal(r.sum, r.rolls.reduce((a, b) => a + b, 0));
    assert.equal(r.total, r.sum + 2);
  }
  const faces = new Set();
  for (let i = 0; i < 400; i++) faces.add(rollDice('d20').total);
  assert.equal(faces.size, 20, 'a d20 must be able to show all twenty faces');
  assert.deepEqual(rollDice({ count: 2, faces: 6, modifier: 0 }, scripted([0, 5])), {
    rolls: [1, 6], sum: 7, modifier: 0, total: 7, count: 2, faces: 6,
  });
});

test('randomInRange — inclusive bounds, uniqueness, refusals', () => {
  setLang('en');
  assert.deepEqual(randomInRange(7, 7), [7]);
  const seen = new Set();
  for (let i = 0; i < 600; i++) {
    const [v] = randomInRange(1, 6);
    assert.ok(v >= 1 && v <= 6);
    seen.add(v);
  }
  assert.equal(seen.size, 6, 'both bounds must be reachable');

  const uniq = randomInRange(1, 10, 10, { unique: true });
  assert.deepEqual(uniq.slice().sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  // A huge range with a small unique draw must stay cheap and correct.
  const wide = randomInRange(-1000000000, 1000000000, 5, { unique: true });
  assert.equal(new Set(wide).size, 5);
  for (const v of wide) assert.ok(v >= -1000000000 && v <= 1000000000);

  assert.throws(() => randomInRange(10, 1), /below/i);
  assert.throws(() => randomInRange('x', 5), /whole numbers/i);
  assert.throws(() => randomInRange(1, Infinity), /whole numbers/i);
  assert.throws(() => randomInRange(0, 2 ** 40), /too wide/i);
  assert.throws(() => randomInRange(1, 3, 4, { unique: true }), /only holds 3/i);
  assert.throws(() => randomInRange(1, 10, MAX_DRAW + 1), /At most/i);
});

test('flipCoins — both faces come up, counts add up', () => {
  setLang('en');
  const { flips, heads, tails } = flipCoins(1000);
  assert.equal(flips.length, 1000);
  assert.equal(heads + tails, 1000);
  assert.ok(heads > 400 && heads < 600, `${heads} heads out of 1000 is not a fair coin`);
  assert.deepEqual(flipCoins(2, scripted([0, 1])).flips, [true, false]);
  assert.throws(() => flipCoins(0), /at least one/i);
  assert.throws(() => flipCoins(MAX_COINS + 1), /At most/i);
});

test('makeGroups — exact number of teams, balanced, nobody lost', () => {
  setLang('en');
  const people = Array.from({ length: 11 }, (_, i) => `p${i}`);
  const teams = makeGroups(people, { mode: 'groups', n: 3 });
  assert.equal(teams.length, 3);
  assert.deepEqual(teams.map((x) => x.length).sort((a, b) => b - a), [4, 4, 3]);
  assert.deepEqual(teams.flat().slice().sort(), people.slice().sort());

  const solo = makeGroups(people, { mode: 'groups', n: 11 });
  assert.deepEqual(solo.map((x) => x.length), new Array(11).fill(1));
});

test('makeGroups — by size, the last team takes the remainder', () => {
  const people = Array.from({ length: 7 }, (_, i) => `p${i}`);
  const teams = makeGroups(people, { mode: 'size', n: 3 });
  assert.deepEqual(teams.map((x) => x.length), [3, 3, 1]);
  assert.deepEqual(teams.flat().slice().sort(), people.slice().sort());
  assert.equal(makeGroups(people, { mode: 'size', n: 50 }).length, 1);
});

test('makeGroups — refusals', () => {
  setLang('en');
  assert.throws(() => makeGroups([], { n: 2 }), /empty/i);
  assert.throws(() => makeGroups(['a'], { n: 0 }), /At least one/i);
  assert.throws(() => makeGroups(['a'], { n: MAX_GROUPS + 1 }), /At most/i);
  assert.throws(() => makeGroups(['a', 'b'], { mode: 'groups', n: 3 }), /only holds 2/i);
});

test('the draw is never Math.random', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const file of ['../public/js/lib/draw.js', '../public/js/tools/draw.js']) {
    const src = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.ok(!/Math\s*\.\s*random\s*\(/.test(src), `${file} must not call the arithmetic generator`);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML\(/.test(src.replace(/icon:/g, '')), `${file} must not touch an HTML sink`);
  }
});

test('registry and catalogues — the tool is declared on both sides', () => {
  const tool = byId('draw');
  assert.ok(tool, 'draw missing from the catalogue');
  assert.equal(tool.category, 'boardgames');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.draw.${suffix}`], `English ${suffix} missing`);
    assert.ok(FR[`tool.draw.${suffix}`], `French ${suffix} missing`);
  }
  for (const query of ['random draw', 'tirage', 'dice', 'dés', 'shuffle', 'pile ou face']) {
    assert.ok(search(query).some((x) => x.id === 'draw'), `"${query}" should find the tool`);
  }
});

test('errors follow the interface language', () => {
  setLang('fr');
  assert.throws(() => drawItems([], 1), /vide/);
  assert.throws(() => parseDice('nope'), /illisible/);
  setLang('en');
  assert.throws(() => drawItems([], 1), /empty/);
  assert.throws(() => parseDice('nope'), /Unreadable/);
});
