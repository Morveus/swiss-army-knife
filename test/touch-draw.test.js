/* Le tirage tactile : la décision, pas les doigts.

   Ce qui est pur ici, c'est le choix — qui gagne, dans quel ordre, dans quelle
   équipe. Les cercles sous les doigts et l'anneau de décompte appartiennent à
   l'outil, et ne sortent pas d'un navigateur. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { decide, clampDelay, MODES, MIN_CONTACTS, MAX_CONTACTS, DEFAULT_DELAY, MIN_DELAY, MAX_DELAY } from '../public/js/lib/touchdraw.js';
import { seededRand } from '../public/js/lib/prng.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const fingers = (n) => Array.from({ length: n }, (_, i) => 100 + i);

test('les trois sorties sont bien celles annoncées', () => {
  assert.deepEqual(MODES, ['one', 'order', 'teams']);
});

test('decide — désigner une personne', () => {
  const r = decide(fingers(4), 'one', seededRand('un'));
  assert.equal(r.mode, 'one');
  assert.ok(fingers(4).includes(r.winner));
  assert.deepEqual(r.order, [r.winner]);
  assert.equal(r.teams, null);
});

test('decide — l’ordre complet contient chaque doigt une fois', () => {
  const ids = fingers(5);
  const r = decide(ids, 'order', seededRand('ordre'));
  assert.equal(r.order.length, 5);
  assert.deepEqual(r.order.slice().sort(), ids.slice().sort());
  assert.equal(r.winner, r.order[0]);
});

test('decide — deux équipes, aussi égales que possible', () => {
  for (const n of [2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    const r = decide(fingers(n), 'teams', seededRand(`équipes-${n}`));
    assert.equal(r.teams.length, 2);
    const sizes = r.teams.map((tm) => tm.length).sort((a, b) => b - a);
    assert.equal(sizes[0] + sizes[1], n);
    assert.ok(sizes[0] - sizes[1] <= 1, `équipes déséquilibrées à ${n} doigts : ${sizes}`);
    assert.deepEqual(r.teams.flat().slice().sort(), fingers(n).slice().sort());
  }
});

test('decide — en dessous de deux doigts, le refus est dit', () => {
  assert.throws(() => decide([], 'one'), /au moins 2 doigts/);
  assert.throws(() => decide([1], 'one'), /au moins 2 doigts/);
  assert.throws(() => decide(fingers(MAX_CONTACTS + 1), 'one'), /Au delà de 10/);
  assert.equal(MIN_CONTACTS, 2);
  assert.equal(MAX_CONTACTS, 10);
});

test('decide — un mode inconnu retombe sur « une personne », sans planter', () => {
  const r = decide(fingers(3), '__proto__', seededRand('inconnu'));
  assert.equal(r.mode, 'one');
  assert.equal(r.order.length, 1);
});

test('decide — la même graine désigne la même personne', () => {
  const ids = fingers(6);
  assert.deepEqual(decide(ids, 'order', seededRand('rejouer')), decide(ids, 'order', seededRand('rejouer')));
  assert.notDeepEqual(decide(ids, 'order', seededRand('a')).order, decide(ids, 'order', seededRand('b')).order);
});

test('decide — chaque doigt a sa chance, et la même', () => {
  /* Le tirage repose sur le Fisher-Yates de lib/draw.js : ce test vérifie
     qu'aucune place n'est privilégiée par la façon dont il est appelé. */
  const ids = fingers(4);
  const tally = new Map(ids.map((id) => [id, 0]));
  const rand = seededRand('équité');
  for (let i = 0; i < 20000; i++) {
    const w = decide(ids, 'one', rand).winner;
    tally.set(w, tally.get(w) + 1);
  }
  for (const [, count] of tally) assert.ok(Math.abs(count - 5000) < 350, `déséquilibre : ${[...tally.values()]}`);
});

test('clampDelay — le délai reste dans ses bornes', () => {
  assert.equal(clampDelay(3000), 3000);
  assert.equal(clampDelay(10), MIN_DELAY);
  assert.equal(clampDelay(999999), MAX_DELAY);
  assert.equal(clampDelay('bonjour'), DEFAULT_DELAY);
  assert.equal(clampDelay(null), MIN_DELAY);
  assert.equal(clampDelay(undefined), DEFAULT_DELAY);
  assert.equal(DEFAULT_DELAY, 3000, 'trois secondes par défaut');
});

test('l’outil utilise les événements pointeur, avec capture', () => {
  const src = readFileSync(new URL('../public/js/tools/touch-draw.js', import.meta.url), 'utf8');
  for (const needed of ['pointerdown', 'pointerup', 'pointercancel', 'setPointerCapture']) {
    assert.ok(src.includes(needed), `${needed} manque`);
  }
  // Les événements tactiles historiques n'ont pas leur place ici — le
  // commentaire de tête les nomme, donc on ne cherche que dans le code.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /touchstart|touchend|changedTouches/);
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'touch-draw');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.touch-draw.${suffix}`]);
    assert.ok(FR[`tool.touch-draw.${suffix}`]);
  }
});
