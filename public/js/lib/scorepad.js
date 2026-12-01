/* Score pad: the most asked-for thing around a table, and the only tool of the
   family that has to survive the tab being closed.

   Two decisions shape the file.

   **The total is computed, never entered.** That is the entire reason the tool
   exists: a column of figures added by hand at eleven at night is the source
   of every scoring argument there has ever been. Nothing here accepts a total
   as input.

   **A sheet model is data, not code.** Yahtzee's combinations, its upper
   section and its 35-point bonus are rows in a table below, and adding a game
   means adding an entry to that table — not writing a function, not touching
   the tool. The derived lines (subtotals, bonus, grand total) are described by
   a small vocabulary the computation understands, so a new preset never needs
   a new branch. */

import { t } from '../i18n.js';

export const MAX_PLAYERS = 12;
export const MAX_ROUNDS = 200;
export const MAX_NAME = 24;
export const MAX_GAMES = 30;
/** A score fits in a double and in a head: beyond this it is a typo. */
export const MAX_CELL = 1000000;

/* ------------------------------- The models ------------------------------- */

/* A model is `{ id, kind, rows, derived }`.

   `kind` is `free` (rounds are added as the evening goes) or `fixed` (the rows
   are the ones the game has, and there are no others).

   A `derived` line is one of three shapes, and that vocabulary is the whole
   language of the table:
   - `{ op: 'sum', of: [rowIds] }`         a subtotal;
   - `{ op: 'bonus', of: [rowIds], atLeast, value }`  a threshold bonus;
   - `{ op: 'total' }`                     everything scoring, added up.

   Row labels are translation keys, never literal text: a model is data in both
   languages at once.

   A row may carry `hint`, a translation key for the small line under its label
  that says what the row asks for and what it pays (a derived bonus may carry
  one too), so a table new to Yahtzee needs no rule booklet.

  A row may carry `quick`, the only scores that row can take (or the common
   ones): the keypad offers them as one-tap buttons. A full house is worth 25
   or nothing, and typing « 2 », « 5 », « Valider » for it at every turn is
   three taps too many. */
export const TEMPLATES = [
  { id: 'simple', kind: 'free', rows: [], derived: [{ id: 'total', op: 'total' }] },

  {
    id: 'skullking',
    kind: 'fixed',
    rows: Array.from({ length: 10 }, (_, i) => ({ id: `r${i + 1}`, label: 'sp.round', args: { n: i + 1 } })),
    derived: [{ id: 'total', op: 'total' }],
  },

  {
    id: 'yahtzee',
    kind: 'fixed',
    rows: [
      { id: 'ones', label: 'sp.yz.ones', section: 'upper', hint: 'sp.yz.hint.ones', quick: [0, 1, 2, 3, 4, 5] },
      { id: 'twos', label: 'sp.yz.twos', section: 'upper', hint: 'sp.yz.hint.twos', quick: [0, 2, 4, 6, 8, 10] },
      { id: 'threes', label: 'sp.yz.threes', section: 'upper', hint: 'sp.yz.hint.threes', quick: [0, 3, 6, 9, 12, 15] },
      { id: 'fours', label: 'sp.yz.fours', section: 'upper', hint: 'sp.yz.hint.fours', quick: [0, 4, 8, 12, 16, 20] },
      { id: 'fives', label: 'sp.yz.fives', section: 'upper', hint: 'sp.yz.hint.fives', quick: [0, 5, 10, 15, 20, 25] },
      { id: 'sixes', label: 'sp.yz.sixes', section: 'upper', hint: 'sp.yz.hint.sixes', quick: [0, 6, 12, 18, 24, 30] },
      { id: 'three', label: 'sp.yz.three', section: 'lower', hint: 'sp.yz.hint.three', quick: [0] },
      { id: 'four', label: 'sp.yz.four', section: 'lower', hint: 'sp.yz.hint.four', quick: [0] },
      { id: 'full', label: 'sp.yz.full', section: 'lower', hint: 'sp.yz.hint.full', quick: [0, 25] },
      { id: 'small', label: 'sp.yz.small', section: 'lower', hint: 'sp.yz.hint.small', quick: [0, 30] },
      { id: 'large', label: 'sp.yz.large', section: 'lower', hint: 'sp.yz.hint.large', quick: [0, 40] },
      { id: 'yahtzee', label: 'sp.yz.yahtzee', section: 'lower', hint: 'sp.yz.hint.yahtzee', quick: [0, 50] },
      { id: 'chance', label: 'sp.yz.chance', section: 'lower', hint: 'sp.yz.hint.chance' },
    ],
    derived: [
      { id: 'upper', label: 'sp.yz.upper', op: 'sum', of: ['ones', 'twos', 'threes', 'fours', 'fives', 'sixes'], after: 'sixes' },
      { id: 'bonus', label: 'sp.yz.bonus', op: 'bonus', of: ['ones', 'twos', 'threes', 'fours', 'fives', 'sixes'], atLeast: 63, value: 35, after: 'sixes', hint: 'sp.yz.hint.bonus' },
      { id: 'total', op: 'total' },
    ],
  },

  { id: 'tarot', kind: 'free', rows: [], derived: [{ id: 'total', op: 'total' }] },
  { id: 'belote', kind: 'free', rows: [], derived: [{ id: 'total', op: 'total' }] },
];

export const templateById = (id) => TEMPLATES.find((x) => x.id === id) || TEMPLATES[0];

/** The one-tap scores a row offers on the keypad, or none. */
export function quickValues(templateId, rowId) {
  const row = templateById(templateId).rows.find((r) => r.id === rowId);
  return row && Array.isArray(row.quick) ? row.quick.slice() : [];
}

/* ------------------------------- The games -------------------------------- */

/** Trims a typed name, and names an unnamed seat by its number. */
export function playerName(raw, index) {
  const text = typeof raw === 'string' ? raw.trim().slice(0, MAX_NAME) : '';
  return text || t('sp.playerDefault', { n: index + 1 });
}

/** A cell holds a finite number or nothing at all; anything else is nothing. */
export function cellValue(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(-MAX_CELL, Math.min(MAX_CELL, Math.round(n)));
}

/** A fresh game. Free models start with one round; fixed ones with their rows. */
export function newGame({ template = 'simple', players = [], name = '', at = 0 } = {}) {
  const model = templateById(template);
  const names = players.slice(0, MAX_PLAYERS).map((p, i) => playerName(p, i));
  if (!names.length) names.push(playerName('', 0));
  const rows = model.kind === 'fixed'
    ? model.rows.map((r) => ({ id: r.id, cells: names.map(() => null) }))
    : [{ id: 'r1', cells: names.map(() => null) }];
  return {
    id: `g${at || 0}-${rows.length}`,
    template: model.id,
    name: typeof name === 'string' ? name.slice(0, MAX_NAME) : '',
    at: Number(at) || 0,
    players: names,
    rows,
  };
}

/**
 * Reads back a game out of the local storage, which is hostile input like any
 * other: it may have been edited by hand, written by an older version, or
 * simply corrupted. Anything unreadable is dropped rather than repaired.
 */
export function sanitizeGame(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const model = templateById(typeof raw.template === 'string' ? raw.template : 'simple');
  const players = Array.isArray(raw.players)
    ? raw.players.slice(0, MAX_PLAYERS).map((p, i) => playerName(p, i))
    : [];
  if (!players.length) return null;
  const rows = Array.isArray(raw.rows)
    ? raw.rows.slice(0, MAX_ROUNDS).map((r, i) => ({
      id: typeof r?.id === 'string' ? r.id.slice(0, 24) : `r${i + 1}`,
      cells: players.map((_, c) => cellValue(Array.isArray(r?.cells) ? r.cells[c] : null)),
    }))
    : [];
  return {
    id: typeof raw.id === 'string' ? raw.id.slice(0, 40) : `g${Date.now()}`,
    template: model.id,
    name: typeof raw.name === 'string' ? raw.name.slice(0, MAX_NAME) : '',
    at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : 0,
    players,
    rows: rows.length ? rows : [{ id: 'r1', cells: players.map(() => null) }],
  };
}

/**
 * Removes a seat and its column in every row. The last player is never
 * removed: a sheet without a column has nothing left to score. Returns
 * whether the game changed.
 */
export function removePlayer(game, player) {
  if (!Number.isInteger(player) || player < 0 || player >= game.players.length) return false;
  if (game.players.length <= 1) return false;
  game.players = game.players.filter((_, i) => i !== player);
  for (const row of game.rows) row.cells = row.cells.filter((_, i) => i !== player);
  return true;
}

/* ----------------------------- The arithmetic ----------------------------- */

const sumOf = (game, ids, player) => game.rows
  .filter((r) => ids.includes(r.id))
  .reduce((a, r) => a + (r.cells[player] ?? 0), 0);

/**
 * The whole sheet, entered rows and derived lines alike.
 *
 * Derived lines are inserted where the model asks for them (`after`), so
 * Yahtzee's upper subtotal and its bonus land under the sixes rather than at
 * the bottom of the page. The grand total is always last, and it counts the
 * entered rows plus the bonuses — never the subtotals, which would count the
 * same points twice.
 */
export function sheet(game) {
  const model = templateById(game.template);
  const players = game.players.map((_, i) => i);
  const rowLabel = (row, index) => {
    const known = model.rows.find((r) => r.id === row.id);
    if (known) return t(known.label, known.args || {});
    return t('sp.round', { n: index + 1 });
  };
  const rowHint = (row) => {
    const known = model.rows.find((r) => r.id === row.id);
    return known && known.hint ? t(known.hint) : '';
  };

  const bonuses = model.derived.filter((d) => d.op === 'bonus');
  const lines = [];
  game.rows.forEach((row, i) => {
    lines.push({ id: row.id, kind: 'entry', label: rowLabel(row, i), hint: rowHint(row), cells: row.cells.slice(), index: i });
    for (const d of model.derived) {
      if (d.after !== row.id) continue;
      if (d.op === 'sum') {
        lines.push({ id: d.id, kind: 'sum', label: t(d.label), cells: players.map((p) => sumOf(game, d.of, p)) });
      } else if (d.op === 'bonus') {
        lines.push({
          id: d.id,
          kind: 'bonus',
          label: t(d.label, { n: d.atLeast, v: d.value }),
          hint: d.hint ? t(d.hint, { n: d.atLeast, v: d.value }) : '',
          cells: players.map((p) => (sumOf(game, d.of, p) >= d.atLeast ? d.value : 0)),
        });
      }
    }
  });

  const totals = players.map((p) => {
    const entered = game.rows.reduce((a, r) => a + (r.cells[p] ?? 0), 0);
    const extra = bonuses.reduce((a, d) => a + (sumOf(game, d.of, p) >= d.atLeast ? d.value : 0), 0);
    return entered + extra;
  });

  /* The ranking is by score, ties kept side by side and named as ties: two
     players on 112 are two firsts, not a first and a second. */
  const ranking = players
    .map((p) => ({ player: p, name: game.players[p], total: totals[p] }))
    .sort((a, b) => b.total - a.total || a.player - b.player);
  let rank = 0;
  let previous = null;
  ranking.forEach((entry, i) => {
    if (previous === null || entry.total !== previous) { rank = i + 1; previous = entry.total; }
    entry.rank = rank;
  });

  return { lines, totals, ranking, model };
}

/* -------------------------------- Exports --------------------------------- */

/* A CSV cell is quoted whenever it holds a separator, a quote or a newline —
   and a leading `=`, `+`, `-` or `@` is prefixed with a quote, because a name
   typed by a player must not become a formula the day the file is opened in a
   spreadsheet. */
function csvCell(value) {
  const text = String(value ?? '');
  const risky = /^[=+\-@\t\r]/.test(text);
  const body = risky ? `'${text}` : text;
  return /[",;\n\r]/.test(body) ? `"${body.replace(/"/g, '""')}"` : body;
}

export function toCsv(game) {
  const { lines, totals } = sheet(game);
  const out = [[t('sp.csvRow'), ...game.players].map(csvCell).join(',')];
  for (const line of lines) {
    out.push([line.label, ...line.cells.map((c) => (c === null ? '' : c))].map(csvCell).join(','));
  }
  out.push([t('sp.total'), ...totals].map(csvCell).join(','));
  return out.join('\n');
}

export function toText(game) {
  const { lines, totals, ranking } = sheet(game);
  const width = Math.max(10, ...lines.map((l) => l.label.length));
  const head = `${''.padEnd(width)}  ${game.players.map((p) => p.padStart(7)).join(' ')}`;
  const body = lines.map((l) => `${l.label.padEnd(width)}  ${l.cells.map((c) => String(c === null ? '·' : c).padStart(7)).join(' ')}`);
  const total = `${t('sp.total').padEnd(width)}  ${totals.map((c) => String(c).padStart(7)).join(' ')}`;
  const podium = ranking.map((r) => `${r.rank}. ${r.name} : ${r.total}`);
  return [head, ...body, total, '', ...podium].join('\n');
}
