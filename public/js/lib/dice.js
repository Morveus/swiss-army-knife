/* Dice notation, the full one — the notation a role-player actually writes.

   `lib/draw.js` reads `2d6+3` and stops there, which is the right size for a
   general-purpose draw. Around a table the expression carries more: keep the
   three highest of four, roll with advantage, explode on the maximum, count
   successes rather than a sum.

   Two rules shape the whole file:

   - **nothing recurses and nothing is unbounded.** An expression is read by a
     single regular expression, never by a parser that could be fed to itself,
     and every loop — the number of dice, the number of faces, the explosions —
     carries a hard cap. A pasted expression must not be able to freeze a tab,
     and a die that would explode on every roll is bounded twice over.
   - **the randomness is injected**, as everywhere else here: the caller passes
     the draw, so the tests feed a fixed sequence and the seeded mode of the
     draw tool plugs straight in. */

import { t } from '../i18n.js';
import { randomInt, MAX_DICE, MAX_FACES } from './draw.js';

/** Longest expression accepted. */
export const MAX_EXPR = 40;
/** Most extra rolls one exploding die may add on its own. */
export const MAX_EXPLODE_PER_DIE = 100;
/** Most extra rolls one whole expression may add. */
export const MAX_EXPLODE_TOTAL = 5000;
/** Most rolls of one expression asked for at once. */
export const MAX_REPEAT = 100;
/** Samples used to trace a distribution. */
export const DEFAULT_SAMPLES = 20000;
export const MAX_SAMPLES = 200000;

/* One expression, one regular expression, read left to right:
   an optional repeat (`3x`), the number of dice, `d`, the faces (`%` is 100),
   an optional `!`, an optional keep/drop (`kh3`, `kl1`, `dh1`, `dl1`, a bare
   `kh` meaning `kh1`), another optional `!`, an optional comparison, an
   optional flat modifier.

   The `!` is accepted on either side of the keep clause because both `2d6!kh1`
   and `2d6kh1!` are written in the wild and mean the same thing. Named groups
   keep that readable — a numbered capture there would have to be counted
   twice to be understood. */
const EXPR_RE = new RegExp(
  '^\\s*(?:(?<repeat>\\d{1,3})\\s*[xX*]\\s*)?'
  + '(?<count>\\d{0,4})\\s*[dD]\\s*(?<faces>\\d{1,7}|%)'
  + '\\s*(?<bang1>!)?'
  + '\\s*(?:(?<keepKind>[kd])(?<keepEnd>[hl])\\s*(?<keepN>\\d{0,4}))?'
  + '\\s*(?<bang2>!)?'
  + '\\s*(?:(?<compareOp>>=|<=|>|<)\\s*(?<compareTo>\\d{1,7}))?'
  + '\\s*(?:(?<sign>[+-])\\s*(?<amount>\\d{1,7}))?\\s*$',
);

/**
 * Reads an expression into a plain description, or throws a translated error.
 *
 * The returned object has no prototype surprises: it is built field by field
 * from numbers the regular expression captured, never from a key taken out of
 * the user's text.
 */
export function parseExpr(notation) {
  const text = typeof notation === 'string' ? notation : '';
  if (!text.trim()) throw new Error(t('dice.err.empty'));
  if (text.length > MAX_EXPR) throw new Error(t('dice.err.syntax'));
  const m = EXPR_RE.exec(text);
  if (!m) throw new Error(t('dice.err.syntax'));

  const g = m.groups;
  const repeat = g.repeat ? Number(g.repeat) : 1;
  const count = g.count === '' ? 1 : Number(g.count);
  const faces = g.faces === '%' ? 100 : Number(g.faces);
  const keepKind = g.keepKind || null;        // 'k' keeps, 'd' drops
  const keepEnd = g.keepEnd || null;          // 'h' highest, 'l' lowest
  const keepN = keepKind ? (g.keepN === '' || g.keepN === undefined ? 1 : Number(g.keepN)) : 0;
  const explode = !!(g.bang1 || g.bang2);
  const compareOp = g.compareOp || null;
  const compareTo = g.compareOp ? Number(g.compareTo) : 0;
  const modifier = g.sign ? (g.sign === '-' ? -Number(g.amount) : Number(g.amount)) : 0;

  if (repeat < 1 || repeat > MAX_REPEAT) throw new Error(t('dice.err.repeat', { n: MAX_REPEAT }));
  if (count < 1 || count > MAX_DICE) throw new Error(t('dice.err.count', { n: MAX_DICE }));
  if (faces < 2) throw new Error(t('dice.err.facesMin'));
  if (faces > MAX_FACES) throw new Error(t('dice.err.facesMax', { n: MAX_FACES }));
  if (keepKind) {
    if (keepN < 1) throw new Error(t('dice.err.keepMin'));
    /* Keeping four out of three, or dropping all three of three, leaves
       nothing to add up: that is a typo, and saying so beats returning 0. */
    if (keepKind === 'k' && keepN > count) throw new Error(t('dice.err.keepTooMany', { n: count }));
    if (keepKind === 'd' && keepN >= count) throw new Error(t('dice.err.dropTooMany', { n: count }));
  }
  if (compareOp) {
    const never = (compareOp === '>' && compareTo >= faces)
      || (compareOp === '>=' && compareTo > faces)
      || (compareOp === '<' && compareTo <= 1)
      || (compareOp === '<=' && compareTo < 1);
    /* An exploding die can beat its own maximum, so the "never" check only
       applies when nothing can push a value past the faces. */
    if (never && !explode) throw new Error(t('dice.err.successNever', { n: faces }));
  }

  return {
    repeat, count, faces, explode, modifier,
    keep: keepKind ? { drop: keepKind === 'd', high: keepEnd === 'h', n: keepN } : null,
    success: compareOp ? { op: compareOp, value: compareTo } : null,
  };
}

/** Canonical writing of a parsed expression, for the history and the labels. */
export function exprLabel(spec) {
  const k = spec.keep ? `${spec.keep.drop ? 'd' : 'k'}${spec.keep.high ? 'h' : 'l'}${spec.keep.n}` : '';
  const s = spec.success ? `${spec.success.op}${spec.success.value}` : '';
  const mod = spec.modifier > 0 ? `+${spec.modifier}` : spec.modifier < 0 ? String(spec.modifier) : '';
  const rep = spec.repeat > 1 ? `${spec.repeat}x` : '';
  return `${rep}${spec.count}d${spec.faces}${k}${spec.explode ? '!' : ''}${s}${mod}`;
}

/** True when `value` satisfies the comparison of a success-counting roll. */
export function isSuccess(value, success) {
  if (!success) return false;
  switch (success.op) {
    case '>': return value > success.value;
    case '>=': return value >= success.value;
    case '<': return value < success.value;
    default: return value <= success.value;
  }
}

/**
 * One die, explosions included.
 *
 * An exploding die rolls again on its maximum and adds up; the chain is capped
 * twice over, per die and per expression, and the caller is told when the cap
 * was reached so the tool can say so rather than hide it.
 */
function rollOne(faces, explode, rand, budget) {
  const rolls = [1 + rand(faces)];
  if (explode) {
    while (rolls[rolls.length - 1] === faces
           && rolls.length < MAX_EXPLODE_PER_DIE
           && budget.left > 0) {
      rolls.push(1 + rand(faces));
      budget.left--;
    }
  }
  return { rolls, value: rolls.reduce((a, b) => a + b, 0), exploded: rolls.length > 1 };
}

/**
 * Rolls one expression once.
 *
 * The order matters and is the usual one: every die is rolled (and explodes)
 * first, then the keep/drop selects among the resulting values, and only what
 * survives is summed — or counted, when the expression asks for successes. A
 * flat modifier applies to the sum, never to a success count, where it would
 * mean nothing.
 */
export function rollExpr(spec, rand = randomInt) {
  const parsed = typeof spec === 'string' ? parseExpr(spec) : spec;

  const budget = { left: MAX_EXPLODE_TOTAL };
  const dice = [];
  for (let i = 0; i < parsed.count; i++) dice.push(rollOne(parsed.faces, parsed.explode, rand, budget));

  /* The selection sorts indices, not the dice: the display keeps the order the
     dice were rolled in, with the discarded ones struck through in place. */
  const kept = new Set(dice.map((_, i) => i));
  if (parsed.keep) {
    const order = dice.map((d, i) => i).sort((a, b) => dice[b].value - dice[a].value || a - b);
    const { drop, high, n } = parsed.keep;
    const removed = drop
      ? (high ? order.slice(0, n) : order.slice(order.length - n))
      : (high ? order.slice(n) : order.slice(0, order.length - n));
    for (const i of removed) kept.delete(i);
  }

  const values = dice.filter((_, i) => kept.has(i)).map((d) => d.value);
  const sum = values.reduce((a, b) => a + b, 0);
  const successes = parsed.success ? values.filter((v) => isSuccess(v, parsed.success)).length : null;

  return {
    dice: dice.map((d, i) => ({ rolls: d.rolls, value: d.value, exploded: d.exploded, kept: kept.has(i) })),
    kept: values,
    sum,
    modifier: parsed.success ? 0 : parsed.modifier,
    successes,
    total: parsed.success ? successes : sum + parsed.modifier,
    explodeCapped: parsed.explode && budget.left <= 0,
    spec: parsed,
  };
}

/** `spec.repeat` rolls of the same expression. */
export function rollAll(spec, rand = randomInt) {
  const parsed = typeof spec === 'string' ? parseExpr(spec) : spec;
  return Array.from({ length: parsed.repeat }, () => rollExpr(parsed, rand));
}

/**
 * The distribution of an expression, by sampling.
 *
 * Enumerating `4d6kh3` exactly is cheap; enumerating `10d10>7` or anything
 * that explodes is not, and a family of expressions where the exact answer
 * sometimes takes a second is worse than one where the answer is always a
 * drawing made of twenty thousand rolls. The sampling is honest about itself:
 * the caller gets the sample count back and the tool prints it.
 */
export function distribution(spec, { samples = DEFAULT_SAMPLES } = {}, rand = randomInt) {
  const parsed = typeof spec === 'string' ? parseExpr(spec) : spec;
  const n = Math.min(Math.max(Math.floor(Number(samples) || 0), 100), MAX_SAMPLES);
  /* A wide expression sampled many times is the one way to spend real time
     here, so the work is bounded by dice rolled, not by samples asked for. */
  const budgeted = Math.max(100, Math.min(n, Math.floor(2000000 / Math.max(1, parsed.count))));
  const counts = new Map();
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (let i = 0; i < budgeted; i++) {
    const { total } = rollExpr(parsed, rand);
    counts.set(total, (counts.get(total) || 0) + 1);
    if (total < min) min = total;
    if (total > max) max = total;
    sum += total;
  }
  const bars = [...counts.entries()].sort((a, b) => a[0] - b[0])
    .map(([value, count]) => ({ value, count, share: count / budgeted }));
  return { bars, samples: budgeted, min, max, mean: sum / budgeted };
}

/** The dice of the tactile tray, in the order a player expects to see them. */
export const TRAY = [4, 6, 8, 10, 100, 12, 20];
