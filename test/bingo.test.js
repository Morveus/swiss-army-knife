/* Bingo et loto.

   Trois propriétés font qu'une grille est une grille de bingo, et pas une
   poignée de numéros : chaque numéro est dans la colonne de sa plage, aucun ne
   se répète dans une grille, et deux grilles d'un même tirage ne sont jamais
   identiques. Les trois sont vérifiées ici. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PRESETS, presetById, bands, makeGrid, makeWordGrid, makeGrids, gridKey,
  newDraw, drawNext, isDrawn, board, MAX_GRIDS, MIN_MAX, MAX_MAX,
} from '../public/js/lib/bingo.js';
import { seededRand } from '../public/js/lib/prng.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

test('bands — les plages classiques du bingo et du loto', () => {
  assert.deepEqual(bands(75, 5).map((b) => [b.from, b.to]),
    [[1, 15], [16, 30], [31, 45], [46, 60], [61, 75]]);
  assert.deepEqual(bands(90, 9).map((b) => [b.from, b.to]),
    [[1, 10], [11, 20], [21, 30], [31, 40], [41, 50], [51, 60], [61, 70], [71, 80], [81, 90]]);
  // Un reste va aux premières colonnes, et la couverture reste complète.
  const uneven = bands(77, 5);
  assert.deepEqual(uneven.map((b) => b.width), [16, 16, 15, 15, 15]);
  assert.equal(uneven[0].from, 1);
  assert.equal(uneven[4].to, 77);
});

test('makeGrid — chaque numéro est dans la colonne de sa plage', () => {
  const preset = presetById('bingo75');
  const rand = seededRand('grilles');
  for (let i = 0; i < 40; i++) {
    const grid = makeGrid(preset, rand);
    const band = bands(grid.max, grid.cols);
    for (let y = 0; y < grid.rows; y++) {
      for (let x = 0; x < grid.cols; x++) {
        const v = grid.cells[y][x];
        if (v === null) continue;
        assert.ok(v >= band[x].from && v <= band[x].to,
          `${v} n’est pas dans la plage ${band[x].from}–${band[x].to} de la colonne ${x}`);
      }
    }
  }
});

test('makeGrid — aucun numéro ne se répète dans une grille', () => {
  const rand = seededRand('doublons');
  for (const id of ['bingo75', 'loto90']) {
    for (let i = 0; i < 30; i++) {
      const grid = makeGrid(presetById(id), rand);
      const values = grid.cells.flat().filter((v) => v !== null);
      assert.equal(new Set(values).size, values.length, `doublon dans une grille ${id}`);
    }
  }
});

test('makeGrid — les colonnes sont triées, et la case libre est au centre', () => {
  const grid = makeGrid(presetById('bingo75'), seededRand('centre'));
  for (let x = 0; x < grid.cols; x++) {
    const column = grid.cells.map((line) => line[x]).filter((v) => v !== null);
    assert.deepEqual(column, column.slice().sort((a, b) => a - b), `colonne ${x} non triée`);
  }
  assert.deepEqual(grid.free, { y: 2, x: 2 });
  assert.equal(grid.cells[2][2], null);

  // Le loto à 90 n'a pas de case libre : sa grille est paire en lignes.
  const loto = makeGrid(presetById('loto90'), seededRand('loto'));
  assert.equal(loto.free, null);
  assert.equal(loto.cells.flat().filter((v) => v === null).length, 0);
});

test('makeGrid — une plage trop étroite est refusée, pas bouclée', () => {
  assert.throws(() => makeGrid({ rows: 5, cols: 5, max: 10 }), /ne tient pas/);
  // Cinq lignes sur cinq colonnes demandent au moins 25 numéros bien répartis.
  assert.doesNotThrow(() => makeGrid({ rows: 5, cols: 5, max: 25 }));
  assert.throws(() => makeGrid({ rows: 5, cols: 5, max: 24 }), /ne tient pas/);
});

test('makeGrids — toutes les grilles d’un tirage sont distinctes', () => {
  const run = makeGrids(20, presetById('bingo75'), seededRand('distinctes'));
  assert.equal(run.grids.length, 20);
  assert.equal(run.complete, true);
  assert.equal(new Set(run.grids.map(gridKey)).size, 20);
});

test('makeGrids — quand la plage ne permet pas le compte demandé, on le dit', () => {
  /* Deux colonnes de cinq numéros sur une plage de dix ne donnent qu'une
     seule grille possible — les colonnes sont triées et complètes. Le tirage
     s'arrête et annonce ce qu'il a pu faire, au lieu de tourner en rond. */
  const run = makeGrids(50, { rows: 5, cols: 2, max: 10, free: false }, seededRand('étroit'));
  assert.equal(run.complete, false);
  assert.ok(run.grids.length < 50);
  assert.equal(run.asked, 50);
  assert.equal(new Set(run.grids.map(gridKey)).size, run.grids.length);
  // Et le nombre demandé reste borné.
  assert.equal(makeGrids(1000, presetById('bingo75'), seededRand('borne')).asked, MAX_GRIDS);
});

test('makeWordGrid — les versions thématiques, sans répétition', () => {
  const words = Array.from({ length: 40 }, (_, i) => `mot${i}`);
  const grid = makeWordGrid(words, { rows: 5, cols: 5 }, seededRand('mots'));
  const values = grid.cells.flat().filter(Boolean);
  assert.equal(values.length, 24, 'vingt-cinq cases moins la case libre');
  assert.equal(new Set(values).size, 24);
  for (const v of values) assert.ok(words.includes(v));
  assert.throws(() => makeWordGrid(['a', 'b'], { rows: 5, cols: 5 }), /il n’y en a que 2/);
});

test('le tirage est un sac : rien ne sort deux fois', () => {
  let state = newDraw(20);
  assert.equal(state.remaining.length, 20);
  const seen = [];
  const rand = seededRand('sac');
  for (let i = 0; i < 20; i++) {
    state = drawNext(state, rand);
    const last = state.drawn[state.drawn.length - 1];
    seen.push(last);
    assert.equal(state.remaining.length, 19 - i);
    assert.ok(isDrawn(state, last));
  }
  assert.equal(new Set(seen).size, 20, 'les vingt numéros, chacun une fois');
  assert.deepEqual(seen.slice().sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.throws(() => drawNext(state), /Tous les numéros/);
});

test('newDraw — la plage reste dans ses bornes', () => {
  assert.equal(newDraw(1).max, MIN_MAX);
  assert.equal(newDraw(99999).max, MAX_MAX);
  assert.equal(newDraw('bonjour').max, MIN_MAX);
});

test('board — la grille des sortis marque ce qui est tombé', () => {
  let state = newDraw(90);
  const columns = board(state, 9);
  assert.equal(columns.length, 9);
  assert.equal(columns.flat().length, 90);
  assert.ok(columns.flat().every((c) => c.drawn === false));

  state = drawNext(state, seededRand('board'));
  const called = state.drawn[0];
  const after = board(state, 9).flat();
  assert.equal(after.filter((c) => c.drawn).length, 1);
  assert.equal(after.find((c) => c.drawn).value, called);
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'bingo');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.bingo.${suffix}`]);
    assert.ok(FR[`tool.bingo.${suffix}`]);
  }
  for (const preset of PRESETS) assert.ok(FR[`bg.preset.${preset.id}`] && EN[`bg.preset.${preset.id}`]);
});
