/* Les équipes sous contraintes.

   Deux exigences y sont testées nommément : une contrainte impossible est
   *dite*, jamais résolue en silence par un tirage au hasard ; et la recherche
   est bornée, donc elle rend toujours une réponse, même à vingt joueurs. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parsePlayer, parsePlayers, blocks, targetSizes, makeTeams, proposals,
  LEVELS, MAX_PLAYERS, MAX_TEAMS, MAX_STEPS,
} from '../public/js/lib/teams.js';
import { seededRand } from '../public/js/lib/prng.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const roster = (levels) => levels.map((level, i) => ({ name: `J${i + 1}`, level, rated: true }));

test('parsePlayer — le nom, la note, et le mot à la place de la note', () => {
  assert.deepEqual(parsePlayer('Alice 3'), { name: 'Alice', level: 3, rated: true });
  assert.deepEqual(parsePlayer('Bob: 2'), { name: 'Bob', level: 2, rated: true });
  assert.deepEqual(parsePlayer('Chloé - 4'), { name: 'Chloé', level: 4, rated: true });
  assert.deepEqual(parsePlayer('Daniel fort'), { name: 'Daniel', level: 3, rated: true });
  assert.deepEqual(parsePlayer('Elena weak'), { name: 'Elena', level: 1, rated: true });
  assert.deepEqual(parsePlayer('Farid 2,5'), { name: 'Farid', level: 2.5, rated: true });
  // Un joueur non noté prend le milieu : il ne doit pas plomber une équipe
  // pour avoir été tapé à la hâte.
  assert.deepEqual(parsePlayer('Gaby'), { name: 'Gaby', level: LEVELS.medium, rated: false });
  assert.equal(parsePlayer('   '), null);
  assert.equal(parsePlayer(null), null);
  assert.equal(parsePlayer('Hugo 999').level, 100, 'une note démesurée est bornée');
});

test('parsePlayers — la liste collée est bornée et sans lignes vides', () => {
  const list = parsePlayers('Alice 3\n\n  \nBob 1\nChloé');
  assert.deepEqual(list.map((p) => p.name), ['Alice', 'Bob', 'Chloé']);
  assert.equal(parsePlayers(Array.from({ length: 200 }, (_, i) => `J${i}`).join('\n')).length, MAX_PLAYERS);
  assert.deepEqual(parsePlayers(null), []);
});

test('blocks — « ensemble » fusionne, « jamais ensemble » interdit', () => {
  const players = roster([1, 2, 3, 4]);
  const b = blocks(players, [[0, 1]], [[2, 3]]);
  assert.equal(b.groups.length, 3, 'les deux liés ne font qu’un bloc');
  const merged = b.groups.find((g) => g.size === 2);
  assert.deepEqual(merged.members, [0, 1]);
  assert.equal(merged.level, 3);
  assert.equal(b.forbidden.length, 1);
  assert.equal(b.conflicts.length, 0);
});

test('blocks — la contradiction est détectée et nommée', () => {
  const players = roster([1, 2, 3]);
  // A avec B, B avec C, donc A avec C — et pourtant A séparé de C.
  const b = blocks(players, [[0, 1], [1, 2]], [[0, 2]]);
  assert.equal(b.groups.length, 1);
  assert.equal(b.conflicts.length, 1);
  assert.deepEqual(b.conflicts[0].names, ['J1', 'J3']);
});

test('blocks — les paires malformées sont ignorées, pas interprétées', () => {
  const players = roster([1, 2, 3]);
  const b = blocks(players, [[0, 0], [0, 9], ['a', 'b'], null, [0], [1, 2]], []);
  assert.equal(b.conflicts.length, 0);
  assert.equal(b.groups.length, 2, 'seule la paire valable a fusionné');
});

test('targetSizes — le joueur en plus va au camp choisi', () => {
  assert.deepEqual(targetSizes(11, 3), [4, 4, 3]);
  assert.deepEqual(targetSizes(11, 3, { extraFirst: false }), [3, 4, 4]);
  assert.deepEqual(targetSizes(8, 2), [4, 4]);
  assert.deepEqual(targetSizes(7, 2), [4, 3]);
  assert.deepEqual(targetSizes(7, 2, { extraFirst: false }), [3, 4]);
});

test('makeTeams — les niveaux moyens se rapprochent', () => {
  const players = roster([5, 5, 5, 1, 1, 1]);
  const r = makeTeams(players, { teams: 2 }, seededRand('équilibre'));
  assert.equal(r.ok, true);
  assert.equal(r.teams.length, 2);
  assert.deepEqual(r.teams.map((tm) => tm.size), [3, 3]);
  // Le partage parfait donne 5+5+1 et 5+1+1 : un écart de moyenne de 4/3.
  assert.ok(r.spread <= 4 / 3 + 1e-9, `écart trop grand : ${r.spread}`);
  // Personne n'est perdu ni dupliqué.
  const all = r.teams.flatMap((tm) => tm.indexes).sort((a, b) => a - b);
  assert.deepEqual(all, [0, 1, 2, 3, 4, 5]);
});

test('makeTeams — les contraintes sont respectées', () => {
  const players = roster([3, 3, 1, 1, 2, 2]);
  const r = makeTeams(players, { teams: 2, together: [[0, 2]], apart: [[1, 3]] }, seededRand('contraintes'));
  assert.equal(r.ok, true);
  const teamOf = (i) => r.teams.findIndex((tm) => tm.indexes.includes(i));
  assert.equal(teamOf(0), teamOf(2), 'les liés doivent être ensemble');
  assert.notEqual(teamOf(1), teamOf(3), 'les séparés doivent l’être');
});

test('makeTeams — une contradiction est signalée, pas contournée', () => {
  const players = roster([1, 2, 3]);
  const r = makeTeams(players, { teams: 2, together: [[0, 1], [1, 2]], apart: [[0, 2]] }, seededRand('contradiction'));
  assert.equal(r.ok, false);
  assert.equal(r.teams, null, 'aucune équipe ne doit être rendue');
  assert.match(r.reason, /impossible/i);
  assert.ok(r.reason.includes('J1') && r.reason.includes('J3'), 'les deux noms doivent être nommés');
  assert.equal(r.conflicts.length, 1);
});

test('makeTeams — un bloc trop gros pour une équipe est dit', () => {
  const players = roster([1, 1, 1, 1]);
  const r = makeTeams(players, { teams: 2, together: [[0, 1], [1, 2]] }, seededRand('bloc'));
  assert.equal(r.ok, false);
  assert.match(r.reason, /ne tient pas/);
});

test('makeTeams — les bornes de la table', () => {
  assert.throws(() => makeTeams([{ name: 'Seul', level: 1 }]), /au moins deux/);
  assert.throws(() => makeTeams(roster(Array(MAX_PLAYERS + 1).fill(1))), /Pas plus de 60/);
  // Plus d'équipes que de joueurs se ramène au nombre de joueurs.
  const r = makeTeams(roster([1, 2, 3]), { teams: MAX_TEAMS }, seededRand('trop'));
  assert.equal(r.ok, true);
  assert.equal(r.teams.length, 3);
});

test('makeTeams — la recherche reste bornée, même à vingt joueurs', () => {
  const players = roster(Array.from({ length: 20 }, (_, i) => (i % 5) + 1));
  const started = Date.now();
  const r = makeTeams(players, { teams: 4, steps: MAX_STEPS }, seededRand('vingt'));
  assert.equal(r.ok, true);
  assert.ok(Date.now() - started < 1000, 'la recherche doit rendre la main tout de suite');
  assert.deepEqual(r.teams.map((tm) => tm.size), [5, 5, 5, 5]);
  assert.ok(r.spread < 1.5, `équilibre médiocre : ${r.spread}`);
});

test('proposals — plusieurs propositions, toutes distinctes et toutes valables', () => {
  const players = roster([5, 4, 3, 3, 2, 1, 4, 2]);
  const list = proposals(players, { teams: 2, apart: [[0, 1]] }, seededRand('propositions'), 3);
  assert.ok(list.length >= 2, 'il faut au moins deux propositions à comparer');
  const keys = new Set();
  for (const r of list) {
    assert.equal(r.ok, true);
    const teamOf = (i) => r.teams.findIndex((tm) => tm.indexes.includes(i));
    assert.notEqual(teamOf(0), teamOf(1), 'chaque proposition respecte les contraintes');
    keys.add(r.teams.map((tm) => tm.indexes.slice().sort((a, b) => a - b).join(',')).sort().join('|'));
  }
  assert.equal(keys.size, list.length, 'deux propositions identiques ne servent à rien');
  // Une contradiction ne rend qu'un seul refus, pas trois.
  const stuck = proposals(roster([1, 2, 3]), { teams: 2, together: [[0, 1], [1, 2]], apart: [[0, 2]] }, seededRand('x'), 3);
  assert.equal(stuck.length, 1);
  assert.equal(stuck[0].ok, false);
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'teams');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.teams.${suffix}`]);
    assert.ok(FR[`tool.teams.${suffix}`]);
  }
});
