/* Teams under constraints: balanced, not merely shuffled.

   `lib/draw.js` already makes random groups, and that is the right answer most
   of the time. This is the other case: everyone has a level, two people must
   play together, two others must not, and the table wants the sides to be
   worth roughly the same.

   Three decisions:

   - **an impossible constraint is said, never resolved in silence.** Asking
     for A with B, B with C and A apart from C is a contradiction; falling back
     on a random draw and saying nothing is how a tool loses the table's trust.
     The contradiction is detected before any search starts, and named.
   - **the search is local and bounded, never exhaustive.** Twenty players in
     four teams is more partitions than atoms worth counting. A greedy start
     followed by a capped number of swap attempts gives a good answer in
     microseconds and, above all, always gives one.
   - **several proposals, because the best answer is not always the one the
     table wants.** The search is run again from a different shuffle, and the
     distinct results are offered side by side. */

import { t } from '../i18n.js';
import { randomInt, shuffle } from './draw.js';

export const MAX_PLAYERS = 60;
export const MAX_TEAMS = 12;
export const MAX_NAME = 40;
/** Attempts of the local search. Bounded in iterations, so bounded in time. */
export const MAX_STEPS = 4000;
/** Restarts of the greedy placement before a set of constraints is called impossible. */
export const PLACEMENT_TRIES = 60;

/** The three-step level, for tables that will not grade their friends. */
export const LEVELS = { weak: 1, medium: 2, strong: 3 };

/**
 * Reads one pasted line: `name`, `name 4`, `name: 4`, `name - strong`.
 * A missing level is the middle one — an unrated player must not drag a team
 * down for having been typed in a hurry.
 */
export function parsePlayer(line) {
  const text = String(line ?? '').trim().slice(0, MAX_NAME);
  if (!text) return null;
  const m = /^(.*?)\s*[:=,-]?\s*(\d{1,3}(?:[.,]\d{1,2})?|weak|medium|strong|faible|moyen|fort)$/i.exec(text);
  if (!m || !m[1].trim()) return { name: text, level: LEVELS.medium, rated: false };
  const word = m[2].toLowerCase();
  const named = { weak: 1, faible: 1, medium: 2, moyen: 2, strong: 3, fort: 3 }[word];
  const level = named ?? Number(word.replace(',', '.'));
  if (!Number.isFinite(level)) return { name: text, level: LEVELS.medium, rated: false };
  return { name: m[1].trim(), level: Math.min(Math.max(level, 0), 100), rated: true };
}

export function parsePlayers(text) {
  const lines = String(text ?? '').split(/\r?\n/).slice(0, MAX_PLAYERS + 50);
  const out = [];
  for (const line of lines) {
    const p = parsePlayer(line);
    if (p && out.length < MAX_PLAYERS) out.push(p);
  }
  return out;
}

/* ------------------------------- Constraints ------------------------------ */

/**
 * Merges the "together" pairs into blocks, and checks the "apart" pairs
 * against them.
 *
 * A union-find is the whole of it: two people who must play together are in
 * the same block, and blocks are what the search moves around afterwards. An
 * "apart" pair landing inside one block is the contradiction, and it is
 * reported with both names rather than as a generic failure.
 */
export function blocks(players, together = [], apart = []) {
  const parent = players.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent[rb] = ra; };

  const valid = (pair) => Array.isArray(pair) && pair.length === 2
    && Number.isInteger(pair[0]) && Number.isInteger(pair[1])
    && pair[0] >= 0 && pair[1] >= 0 && pair[0] < players.length && pair[1] < players.length
    && pair[0] !== pair[1];

  for (const pair of together) if (valid(pair)) union(pair[0], pair[1]);

  const byRoot = new Map();
  players.forEach((_, i) => {
    const r = find(i);
    if (!byRoot.has(r)) byRoot.set(r, []);
    byRoot.get(r).push(i);
  });
  const groups = [...byRoot.values()];
  const blockOf = new Map();
  groups.forEach((g, bi) => g.forEach((i) => blockOf.set(i, bi)));

  const conflicts = [];
  const forbidden = [];
  for (const pair of apart) {
    if (!valid(pair)) continue;
    const a = blockOf.get(pair[0]);
    const b = blockOf.get(pair[1]);
    if (a === b) conflicts.push({ a: pair[0], b: pair[1], names: [players[pair[0]].name, players[pair[1]].name] });
    else forbidden.push([a, b]);
  }

  return {
    groups: groups.map((members, i) => ({
      index: i,
      members,
      size: members.length,
      level: members.reduce((s, m) => s + players[m].level, 0),
    })),
    blockOf,
    forbidden,
    conflicts,
  };
}

/* --------------------------------- Sizes ---------------------------------- */

/**
 * Target sizes for `n` players in `k` teams.
 * When it does not divide evenly the extra players go to the first teams, and
 * `extraFirst: false` puts them in the last ones instead — the table gets to
 * choose which side plays a man up.
 */
export function targetSizes(n, k, { extraFirst = true } = {}) {
  const base = Math.floor(n / k);
  const extra = n % k;
  const sizes = Array.from({ length: k }, (_, i) => base + (extraFirst ? (i < extra ? 1 : 0) : (i >= k - extra ? 1 : 0)));
  return sizes;
}

/* --------------------------------- Search --------------------------------- */

const spread = (teams) => {
  const averages = teams.map((tm) => (tm.size ? tm.level / tm.size : 0));
  return Math.max(...averages) - Math.min(...averages);
};

const allowed = (forbidden, teams, blockIndex, target) => !forbidden.some(([a, b]) => (
  (a === blockIndex && teams[target].blocks.includes(b))
  || (b === blockIndex && teams[target].blocks.includes(a))
));

/**
 * One proposal: greedy placement, then bounded improvement by swapping.
 *
 * The greedy pass sorts the blocks by level and drops each into the team that
 * is furthest behind and still has room — that alone lands close to balanced.
 * The improvement pass then tries random swaps and keeps the ones that reduce
 * the spread of average levels, giving up after `MAX_STEPS` attempts whatever
 * happens. The bound is the point: a tab that never freezes beats an optimum
 * nobody waited for.
 */
export function makeTeams(players, {
  teams: teamCount = 2, together = [], apart = [], extraFirst = true, steps = MAX_STEPS,
} = {}, rand = randomInt) {
  const list = Array.from(players || []);
  if (list.length < 2) throw new Error(t('tm.err.tooFew'));
  if (list.length > MAX_PLAYERS) throw new Error(t('tm.err.tooMany', { n: MAX_PLAYERS }));
  const k = Math.min(Math.max(Math.round(Number(teamCount) || 2), 2), Math.min(MAX_TEAMS, list.length));

  const { groups, forbidden, conflicts } = blocks(list, together, apart);
  if (conflicts.length) {
    return {
      ok: false,
      conflicts,
      reason: t('tm.err.contradiction', { a: conflicts[0].names[0], b: conflicts[0].names[1] }),
      teams: null,
    };
  }
  /* A block bigger than a team is the other impossibility: five people who
     must all play together cannot fit in teams of four. */
  const sizes = targetSizes(list.length, k, { extraFirst });
  const biggest = groups.reduce((m, g) => Math.max(m, g.size), 0);
  if (biggest > Math.max(...sizes)) {
    return { ok: false, conflicts: [], reason: t('tm.err.blockTooBig', { n: biggest, max: Math.max(...sizes) }), teams: null };
  }

  /* The greedy pass is order-dependent, and a greedy that places the loose
     blocks first can paint itself into a corner: the last block left may be
     forbidden from the only team with room. Two things keep that from turning
     into a false "impossible" — the constrained and the large blocks are
     placed first, where the choice is widest, and the whole pass is retried
     from a different shuffle a bounded number of times. Bounded is the word:
     a failure after `PLACEMENT_TRIES` attempts is reported, never looped on. */
  const constrained = new Set(forbidden.flat());
  let built = null;
  for (let attempt = 0; attempt < PLACEMENT_TRIES && !built; attempt++) {
    const teams = Array.from({ length: k }, (_, i) => ({ index: i, blocks: [], members: [], size: 0, level: 0, target: sizes[i] }));
    const order = shuffle(groups.map((g) => g.index), rand)
      .map((i) => groups[i])
      .sort((a, b) => (constrained.has(b.index) ? 1 : 0) - (constrained.has(a.index) ? 1 : 0)
        || b.size - a.size
        || b.level / Math.max(1, b.size) - a.level / Math.max(1, a.size));

    let placed = true;
    for (const g of order) {
      const room = teams
        .filter((tm) => tm.size + g.size <= tm.target && allowed(forbidden, teams, g.index, tm.index))
        .sort((x, y) => (x.level / Math.max(1, x.size || 1)) - (y.level / Math.max(1, y.size || 1)) || x.size - y.size);
      const target = room[0];
      if (!target) { placed = false; break; }
      target.blocks.push(g.index);
      target.members.push(...g.members);
      target.size += g.size;
      target.level += g.level;
    }
    if (placed) built = teams;
  }
  /* No arrangement found in any attempt: the constraints and the sizes cannot
     both hold, and that is said rather than resolved by overfilling a team. */
  if (!built) return { ok: false, conflicts: [], reason: t('tm.err.noRoom'), teams: null };

  const bound = Math.min(Math.max(Math.round(Number(steps) || 0), 0), MAX_STEPS);
  let best = spread(built);
  for (let i = 0; i < bound && best > 0; i++) {
    const a = built[rand(k)];
    const b = built[rand(k)];
    if (a.index === b.index || !a.blocks.length || !b.blocks.length) continue;
    const ga = groups[a.blocks[rand(a.blocks.length)]];
    const gb = groups[b.blocks[rand(b.blocks.length)]];
    if (ga.size !== gb.size) continue;            // sizes must stay on target
    if (!allowed(forbidden, built, ga.index, b.index) || !allowed(forbidden, built, gb.index, a.index)) continue;

    a.level += gb.level - ga.level;
    b.level += ga.level - gb.level;
    a.blocks[a.blocks.indexOf(ga.index)] = gb.index;
    b.blocks[b.blocks.indexOf(gb.index)] = ga.index;
    const after = spread(built);
    if (after < best) {
      best = after;
      a.members = a.blocks.flatMap((bi) => groups[bi].members);
      b.members = b.blocks.flatMap((bi) => groups[bi].members);
    } else {
      a.level += ga.level - gb.level;
      b.level += gb.level - ga.level;
      a.blocks[a.blocks.indexOf(gb.index)] = ga.index;
      b.blocks[b.blocks.indexOf(ga.index)] = gb.index;
    }
  }

  return {
    ok: true,
    conflicts: [],
    reason: '',
    spread: best,
    teams: built.map((tm) => ({
      members: tm.members.map((i) => list[i]),
      indexes: tm.members.slice(),
      size: tm.size,
      level: tm.level,
      average: tm.size ? tm.level / tm.size : 0,
    })),
  };
}

/** Several distinct proposals, because the optimum is not always the one wanted. */
export function proposals(players, options = {}, rand = randomInt, count = 3) {
  const out = [];
  const seen = new Set();
  for (let i = 0; i < count * 4 && out.length < count; i++) {
    const r = makeTeams(players, options, rand);
    if (!r.ok) return [r];
    const key = r.teams.map((tm) => tm.indexes.slice().sort((a, b) => a - b).join(',')).sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}
