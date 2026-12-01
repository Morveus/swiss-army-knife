/* La feuille de score.

   Le point cardinal : le total est calculé, jamais saisi. Les tests le
   vérifient sur les quatre modèles, y compris le Yahtzee et son bonus de 35
   points au delà de 63 dans la section haute. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TEMPLATES, templateById, newGame, sanitizeGame, sheet, toCsv, toText,
  cellValue, playerName, quickValues, removePlayer, MAX_PLAYERS, MAX_ROUNDS, MAX_CELL,
} from '../public/js/lib/scorepad.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/** Remplit une partie ligne à ligne : `fill(game, { r1: [10, 20] })`. */
const fill = (game, values) => {
  for (const [id, cells] of Object.entries(values)) {
    const row = game.rows.find((r) => r.id === id);
    if (row) cells.forEach((v, i) => { row.cells[i] = v; });
  }
  return game;
};

test('les modèles sont des données, pas du code', () => {
  assert.deepEqual(TEMPLATES.map((x) => x.id), ['simple', 'skullking', 'yahtzee', 'tarot', 'belote']);
  for (const tpl of TEMPLATES) {
    assert.ok(['free', 'fixed'].includes(tpl.kind));
    assert.ok(Array.isArray(tpl.rows));
    assert.ok(tpl.derived.some((d) => d.op === 'total'), `${tpl.id} n’a pas de total`);
    // Chaque libellé de ligne est une clé de traduction, jamais du texte figé.
    for (const row of tpl.rows) assert.ok(FR[row.label] && EN[row.label], `${row.label} manque`);
  }
  assert.equal(templateById('inconnu').id, 'simple', 'un modèle inconnu retombe sur le simple');
  assert.equal(templateById('__proto__').id, 'simple');
});

test('newGame — une partie libre démarre à une manche, une partie fixe à ses lignes', () => {
  const free = newGame({ template: 'simple', players: ['Alice', 'Bob'], at: 1 });
  assert.equal(free.rows.length, 1);
  assert.deepEqual(free.players, ['Alice', 'Bob']);
  assert.deepEqual(free.rows[0].cells, [null, null]);

  const yahtzee = newGame({ template: 'yahtzee', players: ['Alice'], at: 1 });
  assert.equal(yahtzee.rows.length, 13, 'les treize combinaisons du Yahtzee');
  assert.equal(newGame({ template: 'skullking', players: ['A', 'B'], at: 1 }).rows.length, 10);
  // Une partie sans joueur en reçoit un, sinon il n'y a rien à afficher.
  assert.equal(newGame({ players: [] }).players.length, 1);
});

test('le total est calculé, et rien d’autre ne l’écrit', () => {
  const g = fill(newGame({ template: 'simple', players: ['Alice', 'Bob'], at: 1 }), { r1: [10, 5] });
  g.rows.push({ id: 'r2', cells: [7, 12] });
  g.rows.push({ id: 'r3', cells: [null, 3] });
  const { totals, lines } = sheet(g);
  assert.deepEqual(totals, [17, 20], 'une case vide vaut zéro, pas NaN');
  assert.equal(lines.length, 3, 'un modèle libre n’a que ses manches');
  assert.ok(lines.every((l) => l.kind === 'entry'));
});

test('Yahtzee — le bonus de 35 points tombe à 63, pas avant', () => {
  const under = fill(newGame({ template: 'yahtzee', players: ['A'], at: 1 }), {
    ones: [3], twos: [6], threes: [9], fours: [12], fives: [15], sixes: [17],
  });
  assert.equal(sheet(under).lines.find((l) => l.id === 'upper').cells[0], 62);
  assert.equal(sheet(under).lines.find((l) => l.id === 'bonus').cells[0], 0);
  assert.equal(sheet(under).totals[0], 62);

  const at63 = fill(newGame({ template: 'yahtzee', players: ['A'], at: 1 }), {
    ones: [3], twos: [6], threes: [9], fours: [12], fives: [15], sixes: [18],
  });
  assert.equal(sheet(at63).lines.find((l) => l.id === 'upper').cells[0], 63);
  assert.equal(sheet(at63).lines.find((l) => l.id === 'bonus').cells[0], 35);
  assert.equal(sheet(at63).totals[0], 63 + 35, 'le bonus entre dans le total');
});

test('Yahtzee — le sous-total ne double jamais les points', () => {
  const g = fill(newGame({ template: 'yahtzee', players: ['A'], at: 1 }), {
    ones: [3], twos: [6], threes: [9], fours: [12], fives: [15], sixes: [18],
    full: [25], large: [40], yahtzee: [50], chance: [22],
  });
  const { totals, lines } = sheet(g);
  const upper = lines.find((l) => l.id === 'upper').cells[0];
  assert.equal(upper, 63);
  // 63 (haut) + 35 (bonus) + 25 + 40 + 50 + 22 = 235. Le sous-total n'est pas recompté.
  assert.equal(totals[0], 235);
});

test('Yahtzee — le sous-total et le bonus sont placés sous les six', () => {
  const g = newGame({ template: 'yahtzee', players: ['A'], at: 1 });
  const ids = sheet(g).lines.map((l) => l.id);
  assert.deepEqual(ids.slice(0, 9),
    ['ones', 'twos', 'threes', 'fours', 'fives', 'sixes', 'upper', 'bonus', 'three']);
});

test('le classement nomme les égalités au lieu de les départager', () => {
  const g = fill(newGame({ template: 'simple', players: ['Alice', 'Bob', 'Chloé'], at: 1 }), { r1: [30, 30, 12] });
  const { ranking } = sheet(g);
  assert.deepEqual(ranking.map((r) => r.rank), [1, 1, 3], 'deux premiers, puis un troisième');
  assert.deepEqual(ranking.map((r) => r.total), [30, 30, 12]);
  assert.equal(ranking[2].name, 'Chloé');
});

test('cellValue — une case tient un nombre fini, ou rien', () => {
  assert.equal(cellValue('12'), 12);
  assert.equal(cellValue(-4), -4);
  assert.equal(cellValue(3.7), 4);
  assert.equal(cellValue(''), null);
  assert.equal(cellValue(null), null);
  assert.equal(cellValue('douze'), null);
  assert.equal(cellValue(Infinity), null);
  assert.equal(cellValue({ evil: 1 }), null);
  assert.equal(cellValue(1e12), MAX_CELL, 'une valeur démesurée est bornée');
  assert.equal(cellValue(-1e12), -MAX_CELL);
});

test('playerName — un siège sans nom porte son numéro', () => {
  assert.equal(playerName('  Alice  ', 0), 'Alice');
  assert.equal(playerName('', 2), 'Joueur 3');
  assert.equal(playerName(null, 0), 'Joueur 1');
  assert.equal(playerName(42, 0), 'Joueur 1');
  assert.equal(playerName('x'.repeat(100), 0).length, 24);
});

test('sanitizeGame — ce qui sort du stockage est relu, jamais réparé', () => {
  assert.equal(sanitizeGame(null), null);
  assert.equal(sanitizeGame('partie'), null);
  assert.equal(sanitizeGame([]), null);
  assert.equal(sanitizeGame({ players: [] }), null, 'une partie sans joueur ne se relit pas');

  const g = sanitizeGame({
    template: '__proto__', players: ['Alice', '', 42], name: 'x'.repeat(90), at: 'hier',
    rows: [{ id: 'r1', cells: ['10', null, 'x'] }, { cells: 'pas-un-tableau' }, null],
  });
  assert.equal(g.template, 'simple');
  assert.deepEqual(g.players, ['Alice', 'Joueur 2', 'Joueur 3']);
  assert.equal(g.name.length, 24);
  assert.equal(g.at, 0);
  assert.equal(g.rows.length, 3);
  assert.deepEqual(g.rows[0].cells, [10, null, null]);
  assert.deepEqual(g.rows[1].cells, [null, null, null]);
  // Les lignes sont recadrées sur le nombre de joueurs, jamais l'inverse.
  for (const row of g.rows) assert.equal(row.cells.length, g.players.length);

  // Et les bornes tiennent sur des entrées démesurées.
  const big = sanitizeGame({
    players: Array.from({ length: 50 }, (_, i) => `J${i}`),
    rows: Array.from({ length: 500 }, () => ({ cells: [] })),
  });
  assert.equal(big.players.length, MAX_PLAYERS);
  assert.equal(big.rows.length, MAX_ROUNDS);
});

test('sanitizeGame — aucune clé du stockage n’atteint le prototype', () => {
  const hostile = JSON.parse('{"players":["A"],"rows":[{"id":"__proto__","cells":[1]}],"__proto__":{"pollué":true}}');
  const g = sanitizeGame(hostile);
  assert.ok(g);
  assert.equal(Object.prototype.pollué, undefined);
  assert.equal({}.pollué, undefined);
});

test('export CSV — un nom de joueur ne devient jamais une formule', () => {
  const g = fill(newGame({ template: 'simple', players: ['=SOMME(A1:A9)', 'Bob;Jr'], at: 1 }), { r1: [10, 5] });
  const csv = toCsv(g);
  const head = csv.split('\n')[0];
  assert.ok(head.includes("'=SOMME(A1:A9)"), 'un « = » en tête doit être neutralisé');
  assert.ok(head.includes('"Bob;Jr"'), 'un séparateur doit être protégé par des guillemets');
  assert.ok(csv.endsWith('Total,10,5'), `le CSV doit finir par le total : ${csv}`);
});

test('export texte — le classement suit le tableau', () => {
  const g = fill(newGame({ template: 'simple', players: ['Alice', 'Bob'], at: 1 }), { r1: [10, 25] });
  const text = toText(g);
  assert.ok(text.includes('Alice'));
  assert.ok(text.includes('1. Bob : 25'));
  assert.ok(text.includes('2. Alice : 10'));
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'scorepad');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.scorepad.${suffix}`]);
    assert.ok(FR[`tool.scorepad.${suffix}`]);
  }
  for (const tpl of TEMPLATES) {
    assert.ok(FR[`sp.tpl.${tpl.id}`] && EN[`sp.tpl.${tpl.id}`], `sp.tpl.${tpl.id} manque`);
  }
});

test('valeurs rapides — un Full vaut 25 ou rien, une case barrée vaut 0', () => {
  assert.deepEqual(quickValues('yahtzee', 'full'), [0, 25]);
  assert.deepEqual(quickValues('yahtzee', 'small'), [0, 30]);
  assert.deepEqual(quickValues('yahtzee', 'large'), [0, 40]);
  assert.deepEqual(quickValues('yahtzee', 'yahtzee'), [0, 50]);
  assert.deepEqual(quickValues('yahtzee', 'sixes'), [0, 6, 12, 18, 24, 30]);
  assert.deepEqual(quickValues('yahtzee', 'three'), [0], 'un brelan se barre, sa valeur se tape');
  assert.deepEqual(quickValues('yahtzee', 'chance'), [], 'la chance ne se barre jamais');
  assert.deepEqual(quickValues('simple', 'r1'), []);
  assert.deepEqual(quickValues('inconnu', 'full'), []);
  // Une copie : le pavé ne peut pas abîmer le modèle.
  quickValues('yahtzee', 'full').push(99);
  assert.deepEqual(quickValues('yahtzee', 'full'), [0, 25]);
  // Une case barrée compte zéro et ne compte pas comme vide.
  const g = fill(newGame({ template: 'yahtzee', players: ['A'], at: 1 }), { yahtzee: [0], full: [25] });
  assert.equal(sheet(g).totals[0], 25);
  assert.equal(g.rows.find((r) => r.id === 'yahtzee').cells[0], 0);
});

test('retirer un joueur — sa colonne part de chaque ligne, le dernier reste', () => {
  const g = fill(newGame({ template: 'simple', players: ['A', 'B', 'C'], at: 1 }), { r1: [1, 2, 3] });
  assert.equal(removePlayer(g, 1), true);
  assert.deepEqual(g.players, ['A', 'C']);
  assert.deepEqual(g.rows[0].cells, [1, 3]);
  assert.deepEqual(sheet(g).totals, [1, 3]);
  assert.equal(removePlayer(g, 5), false);
  assert.equal(removePlayer(g, -1), false);
  assert.equal(removePlayer(g, 1.5), false);
  assert.equal(removePlayer(g, 0), true);
  assert.equal(removePlayer(g, 0), false, 'une feuille garde toujours une colonne');
  assert.deepEqual(g.players, ['C']);
});

test('aides du Yahtzee — chaque combinaison dit ce qu’elle demande et ce qu’elle rapporte', () => {
  const yz = templateById('yahtzee');
  const hinted = [...yz.rows, ...yz.derived.filter((d) => d.op === 'bonus')];
  for (const row of hinted) {
    assert.ok(row.hint, `${row.id} sans aide`);
    assert.ok(FR[row.hint] && EN[row.hint], `${row.hint} manque dans une langue`);
  }
  // Les points annoncés sont ceux que le pavé propose : l'aide ne peut pas mentir.
  for (const row of yz.rows) {
    const top = Math.max(0, ...quickValues('yahtzee', row.id));
    if (top > 0) assert.match(FR[row.hint], new RegExp(`\\b${top} pts`), `${row.id} : ${top} absent de l'aide`);
  }
  const lines = sheet(newGame({ template: 'yahtzee', players: ['A'], at: 1 })).lines;
  assert.equal(lines.find((l) => l.id === 'full').hint, '3 pareils + 2 pareils · 25 pts');
  assert.equal(lines.find((l) => l.id === 'bonus').hint, '63 pts en haut · +35 pts');
  assert.equal(lines.find((l) => l.id === 'upper').hint, undefined, 'le sous-total n’a pas d’aide');
  // Une partie libre n'a aucune aide : rien ne s'affiche sous « Manche 1 ».
  assert.equal(sheet(newGame({ template: 'simple', players: ['A'], at: 1 })).lines[0].hint, '');
});
