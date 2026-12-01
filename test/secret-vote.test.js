/* Le vote secret.

   Ce que ces tests tiennent : le dépouillement anonyme ne garde aucun bulletin,
   pas même en mémoire ; une égalité est annoncée plutôt que tranchée ; et les
   trois modes se comportent comme annoncé. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  newVote, castVote, tally, nextRound, rollCall, parseLines, label,
  MODES, MAX_OPTIONS, MAX_VOTERS, MAX_LABEL,
} from '../public/js/lib/vote.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const start = (extra = {}) => newVote({
  question: 'Qui part au bûcher ?',
  options: ['Alice', 'Bob', 'Chloé'],
  voters: ['V1', 'V2', 'V3', 'V4', 'V5'],
  ...extra,
});

/** Enchaîne des votes : `run(state, [0, 0, 1, 2, 0])`. */
const run = (state, choices) => choices.reduce((s, choice) => castVote(s, choice), state);

test('newVote — les listes, les défauts et les refus', () => {
  assert.deepEqual(MODES, ['single', 'majority', 'elimination']);
  const v = start();
  assert.equal(v.options.length, 3);
  assert.equal(v.voters.length, 5);
  assert.deepEqual(v.alive, [0, 1, 2]);
  assert.deepEqual(v.tally, [0, 0, 0]);
  assert.equal(v.done, false);

  assert.throws(() => newVote({ options: ['seule'], voters: ['V'] }), /au moins deux options/);
  assert.throws(() => newVote({ options: ['a', 'b'], voters: [] }), /au moins un votant/);
  // Un mode inconnu retombe sur le tour simple.
  assert.equal(newVote({ options: ['a', 'b'], voters: ['V'], mode: '__proto__' }).mode, 'single');
  // Une option sans nom en reçoit un.
  assert.equal(newVote({ options: ['a', '  '], voters: ['V'] }).options[1], 'Option 2');
});

test('castVote — le compteur monte, le curseur avance, et le vote se ferme', () => {
  let v = start();
  v = castVote(v, 1);
  assert.deepEqual(v.tally, [0, 1, 0]);
  assert.equal(v.cursor, 1);
  assert.equal(v.done, false);
  v = run(v, [1, 0, 0, 2]);
  assert.equal(v.done, true, 'cinq votants, cinq bulletins');
  assert.throws(() => castVote(v, 0), /clos/);
});

test('castVote — une option hors course est refusée, pas reportée ailleurs', () => {
  const v = start({ mode: 'elimination' });
  assert.throws(() => castVote(v, 9), /plus en lice/);
  assert.throws(() => castVote(v, -1), /plus en lice/);
  assert.throws(() => castVote(v, 'Alice'), /plus en lice/);
});

test('dépouillement anonyme : aucun bulletin n’est conservé, même en mémoire', () => {
  let v = start({ anonymous: true });
  v = run(v, [0, 0, 1, 2, 0]);
  assert.deepEqual(v.tally, [3, 1, 1], 'le décompte est bien tenu');
  assert.deepEqual(v.ballots, [], 'rien ne doit relier un votant à son choix');
  assert.deepEqual(rollCall(v), []);
  // Le mode nominatif, lui, garde de quoi faire l'appel.
  let named = start({ anonymous: false });
  named = run(named, [0, 0, 1, 2, 0]);
  assert.equal(named.ballots.length, 5);
  assert.deepEqual(rollCall(named)[0], { voter: 'V1', option: 'Alice' });
  assert.deepEqual(rollCall(named)[2], { voter: 'V3', option: 'Bob' });
});

test('tally — le décompte, le meneur, et la majorité absolue', () => {
  let v = run(start(), [0, 0, 1, 2, 0]);
  const count = tally(v);
  assert.equal(count.cast, 5);
  assert.deepEqual(count.results.map((r) => r.votes), [3, 1, 1]);
  assert.deepEqual(count.leaders, [0]);
  assert.equal(count.tie, false);
  assert.equal(count.majority, true, '3 voix sur 5 est une majorité absolue');

  v = run(start(), [0, 0, 1, 1, 2]);
  assert.equal(tally(v).majority, false, '2 voix sur 5 n’en est pas une');
  assert.equal(tally(v).tie, true);
  assert.deepEqual(tally(v).leaders.slice().sort(), [0, 1]);
});

test('un tour simple : l’égalité est annoncée, jamais tranchée', () => {
  const v = run(start({ voters: ['A', 'B'] }), [0, 1]);
  const step = nextRound(v);
  assert.equal(step.finished, true);
  assert.equal(step.winner, null, 'rien ne doit départager à la place de la table');
  assert.equal(step.count.tie, true);
});

test('majorité absolue : un second tour entre les deux meilleurs', () => {
  let v = run(start({ mode: 'majority' }), [0, 0, 1, 1, 2]);
  let step = nextRound(v);
  assert.equal(step.finished, false, 'personne n’a la majorité absolue');
  assert.deepEqual(step.state.alive.slice().sort(), [0, 1], 'le troisième est écarté du second tour');
  assert.equal(step.state.round, 2);
  assert.equal(step.state.cursor, 0);
  assert.deepEqual(step.state.tally, [0, 0, 0], 'le second tour repart à zéro');

  v = run(step.state, [0, 0, 0, 1, 1]);
  step = nextRound(v);
  assert.equal(step.finished, true);
  assert.equal(step.winner, 0);
});

test('majorité absolue : une majorité au premier tour clôt tout de suite', () => {
  const v = run(start({ mode: 'majority' }), [2, 2, 2, 0, 1]);
  const step = nextRound(v);
  assert.equal(step.finished, true);
  assert.equal(step.winner, 2);
});

test('élimination : le dernier sort à chaque tour, jusqu’au dernier debout', () => {
  let v = run(start({ mode: 'elimination' }), [0, 0, 1, 1, 2]);
  let step = nextRound(v);
  assert.equal(step.finished, false);
  assert.deepEqual(step.state.alive.slice().sort(), [0, 1], 'Chloé, dernière, est éliminée');

  v = run(step.state, [0, 0, 0, 1, 1]);
  step = nextRound(v);
  assert.equal(step.finished, true);
  assert.equal(step.winner, 0);
});

test('élimination : une égalité générale arrête la machine et le dit', () => {
  const v = run(start({ mode: 'elimination', voters: ['A', 'B', 'C'] }), [0, 1, 2]);
  const step = nextRound(v);
  assert.equal(step.finished, true);
  assert.equal(step.winner, null);
  assert.equal(step.tieStuck, true, 'à égalité partout, c’est à la table de trancher');
});

test('parseLines et label — les listes collées sont bornées', () => {
  assert.deepEqual(parseLines('  Alice \n\n Bob \n   ', 10), ['Alice', 'Bob']);
  assert.equal(parseLines(Array.from({ length: 100 }, (_, i) => `O${i}`).join('\n'), MAX_OPTIONS).length, MAX_OPTIONS);
  assert.equal(parseLines(Array.from({ length: 100 }, (_, i) => `V${i}`).join('\n'), MAX_VOTERS).length, MAX_VOTERS);
  assert.deepEqual(parseLines(null, 5), []);
  assert.equal(parseLines('x'.repeat(200), 5)[0].length, MAX_LABEL);
  assert.equal(label('  Alice ', 'défaut'), 'Alice');
  assert.equal(label('', 'défaut'), 'défaut');
  assert.equal(label(42, 'défaut'), 'défaut');
});

test('rien n’est persisté : ni bulletin, ni décompte', () => {
  const src = readFileSync(new URL('../public/js/tools/secret-vote.js', import.meta.url), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal((code.match(/\bstore\(/g) || []).length, 1, 'un seul store(), pour la question et les listes');
  assert.doesNotMatch(code, /s\.(vote|ballots|tally|votes)\s*=/, 'aucun bulletin ne doit atteindre le stockage');
  const libCode = readFileSync(new URL('../public/js/lib/vote.js', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(libCode, /localStorage|sessionStorage|indexedDB/i);
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'secret-vote');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.secret-vote.${suffix}`]);
    assert.ok(FR[`tool.secret-vote.${suffix}`]);
  }
  for (const mode of MODES) assert.ok(FR[`sv.mode.${mode}`] && EN[`sv.mode.${mode}`]);
});
