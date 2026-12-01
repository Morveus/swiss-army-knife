/* Le sélecteur de jeu.

   Un fichier importé est une entrée hostile comme une autre : il a pu être
   modifié à la main, produit par une version plus ancienne, ou n'être tout
   simplement pas le bon fichier. Rien n'y est cru, et ce qui ne se lit pas est
   écarté plutôt que rafistolé. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  sanitizeGame, sanitizeLibrary, importLibrary, exportLibrary,
  filterGames, pick, eliminationOrder, allTags, daysSince, byFreshness,
  MAX_GAMES, MAX_MINUTES, MAX_SEATS, MAX_TAGS,
} from '../public/js/lib/gamepicker.js';
import { seededRand } from '../public/js/lib/prng.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const NOW = Date.UTC(2026, 7, 31);
const day = 86400000;

const shelf = [
  { name: 'Carcassonne', min: 2, max: 5, minutes: 45, rating: 4, tags: ['placement'], playedAt: NOW - 30 * day },
  { name: 'Loups-garous', min: 8, max: 18, minutes: 30, rating: 3, tags: ['ambiance'], playedAt: NOW - 2 * day },
  { name: 'Time’s Up', min: 4, max: 12, minutes: 40, rating: 5, tags: ['ambiance'], playedAt: 0 },
  { name: 'Gloomhaven', min: 1, max: 4, minutes: 180, rating: 5, tags: ['coopératif'], playedAt: NOW - 200 * day },
];

test('sanitizeGame — chaque champ est relu pour ce qu’il doit être', () => {
  const g = sanitizeGame({
    name: '  Catane  ', min: '3', max: 4, minutes: '75', rating: 9,
    tags: ['  Négoce  ', '', 42, 'x'.repeat(100)], playedAt: NOW,
  });
  assert.equal(g.name, 'Catane');
  assert.equal(g.min, 3);
  assert.equal(g.max, 4);
  assert.equal(g.minutes, 75);
  assert.equal(g.rating, 5, 'une note est bornée à cinq');
  assert.deepEqual(g.tags.slice(0, 2), ['Négoce', '42']);
  assert.equal(g.tags[2].length, 24);
  assert.equal(g.playedAt, NOW);

  // Un jeu sans nom n'est pas un jeu.
  assert.equal(sanitizeGame({ min: 2 }), null);
  assert.equal(sanitizeGame(null), null);
  assert.equal(sanitizeGame('Catane'), null);
  assert.equal(sanitizeGame([]), null);

  // Un mini plus grand que le maxi est remis à l'endroit, jamais laissé tel quel.
  const flipped = sanitizeGame({ name: 'X', min: 8, max: 3 });
  assert.ok(flipped.min <= flipped.max);
  // Et les bornes tiennent.
  const wild = sanitizeGame({ name: 'X', min: 999, max: 999, minutes: 99999, rating: -3, playedAt: -5 });
  assert.equal(wild.min, MAX_SEATS);
  assert.equal(wild.minutes, MAX_MINUTES);
  assert.equal(wild.rating, 0);
  assert.equal(wild.playedAt, 0);
  assert.equal(sanitizeGame({ name: 'X', tags: Array(50).fill('t') }).tags.length, MAX_TAGS);
  assert.equal(sanitizeGame({ name: 'X', tags: 'pas-un-tableau' }).tags.length, 0);
});

test('importLibrary — un fichier illisible est refusé, pas deviné', () => {
  assert.throws(() => importLibrary('{'), /pas du JSON/);
  assert.throws(() => importLibrary('pas du json'), /pas du JSON/);
  assert.throws(() => importLibrary('42'), /pas un export/);
  assert.throws(() => importLibrary('{"autre": 1}'), /pas un export/);
  assert.throws(() => importLibrary('[]'), /aucun jeu/);
  assert.throws(() => importLibrary('[{"pas":"de nom"}]'), /aucun jeu/);

  // Les deux formes acceptées : le tableau nu et l'enveloppe de l'export.
  assert.equal(importLibrary('[{"name":"Catane"}]').length, 1);
  assert.equal(importLibrary('{"games":[{"name":"Catane"}]}').length, 1);
  // Ce qui ne se lit pas est écarté, le reste passe.
  assert.equal(importLibrary('[{"name":"A"},null,7,{"pas":"nom"},{"name":"B"}]').length, 2);
});

test('importLibrary — aucune clé du fichier n’atteint le prototype', () => {
  const hostile = '{"games":[{"name":"X","__proto__":{"pollué":true}}],"__proto__":{"aussi":true}}';
  const games = importLibrary(hostile);
  assert.equal(games.length, 1);
  assert.equal(Object.prototype.pollué, undefined);
  assert.equal(Object.prototype.aussi, undefined);
  assert.equal({}.pollué, undefined);
});

test('exportLibrary — l’aller-retour ne perd rien', () => {
  const text = exportLibrary(shelf);
  const back = importLibrary(text);
  assert.deepEqual(back, shelf);
  assert.match(text, /"kind": "sak\.game-picker\.v1"/);
  assert.equal(sanitizeLibrary(JSON.parse(text)).length, shelf.length);
});

test('filterGames — le nombre de joueurs et le temps disponible', () => {
  assert.deepEqual(filterGames(shelf, { players: 5 }).map((g) => g.name),
    ['Carcassonne', 'Time’s Up']);
  assert.deepEqual(filterGames(shelf, { players: 10 }).map((g) => g.name),
    ['Loups-garous', 'Time’s Up']);
  assert.deepEqual(filterGames(shelf, { players: 5, minutes: 40 }).map((g) => g.name),
    ['Time’s Up'], 'Carcassonne est trop longue pour quarante minutes');
  assert.deepEqual(filterGames(shelf, { minutes: 200 }).length, 4);
  // Un filtre laissé vide ne filtre pas.
  assert.equal(filterGames(shelf, {}).length, 4);
  assert.equal(filterGames(shelf, { players: null, minutes: 0 }).length, 4);
  // Et il n'y a pas toujours une réponse.
  assert.equal(filterGames(shelf, { players: 20 }).length, 0);
});

test('filterGames — le filtre par étiquette est insensible à la casse', () => {
  assert.deepEqual(filterGames(shelf, { tag: 'AMBIANCE' }).map((g) => g.name), ['Loups-garous', 'Time’s Up']);
  assert.equal(filterGames(shelf, { tag: '  ' }).length, 4, 'une étiquette vide ne filtre pas');
  assert.equal(filterGames(shelf, { tag: 'inexistante' }).length, 0);
});

test('pick — un jeu parmi ceux qui restent, et le refus quand il n’y en a plus', () => {
  const kept = filterGames(shelf, { players: 5 });
  const chosen = pick(kept, seededRand('choix'));
  assert.ok(kept.includes(chosen));
  assert.throws(() => pick([]), /Aucun jeu/);
  // Les deux jeux sortent, et à peu près autant l'un que l'autre.
  const counts = new Map(kept.map((g) => [g.name, 0]));
  const rand = seededRand('équité');
  for (let i = 0; i < 4000; i++) {
    const name = pick(kept, rand).name;
    counts.set(name, counts.get(name) + 1);
  }
  for (const [, c] of counts) assert.ok(Math.abs(c - 2000) < 160, `déséquilibre : ${[...counts.values()]}`);
});

test('eliminationOrder — chacun son tour, dans un ordre mélangé', () => {
  const order = eliminationOrder(shelf, seededRand('élimination'));
  assert.equal(order.length, 4);
  assert.deepEqual(order.slice().sort((a, b) => a - b), [0, 1, 2, 3]);
  assert.throws(() => eliminationOrder([shelf[0]]), /Aucun jeu/);
});

test('allTags — les étiquettes de la ludothèque, triées et dédupliquées', () => {
  assert.deepEqual(allTags(shelf), ['ambiance', 'coopératif', 'placement']);
  assert.deepEqual(allTags([{ tags: ['Fun'] }, { tags: ['fun', 'Duo'] }]), ['Duo', 'Fun']);
  assert.deepEqual(allTags([]), []);
});

test('daysSince et byFreshness — ce qui n’est pas sorti depuis longtemps remonte', () => {
  assert.equal(daysSince(shelf[0], NOW), 30);
  assert.equal(daysSince(shelf[2], NOW), null, 'un jeu jamais joué n’a pas d’âge');
  assert.equal(daysSince({ playedAt: NOW + day }, NOW), 0, 'une date future ne rend pas un âge négatif');

  const sorted = byFreshness(shelf, NOW).map((g) => g.name);
  assert.equal(sorted[0], 'Time’s Up', 'jamais joué, donc en tête');
  assert.equal(sorted[1], 'Gloomhaven');
  assert.equal(sorted[sorted.length - 1], 'Loups-garous', 'joué avant-hier, donc en dernier');
  // Le tri ne modifie pas la ludothèque.
  assert.equal(shelf[0].name, 'Carcassonne');
});

test('la ludothèque reste bornée', () => {
  const many = Array.from({ length: MAX_GAMES + 100 }, (_, i) => ({ name: `Jeu ${i}` }));
  assert.equal(sanitizeLibrary(many).length, MAX_GAMES);
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'game-picker');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.game-picker.${suffix}`]);
    assert.ok(FR[`tool.game-picker.${suffix}`]);
  }
});
