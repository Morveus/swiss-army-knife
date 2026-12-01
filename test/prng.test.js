/* Le générateur à graine du tirage reproductible.

   Ce que ces tests figent, c'est la promesse de l'outil : « la graine et
   l'algorithme suffisent à retrouver la suite ». Des vecteurs figés valent
   mieux qu'une propriété statistique ici — si quelqu'un change une constante
   de mélange, une partie rejouée l'an prochain à partir de la même graine ne
   donnerait plus le même tirage, et rien d'autre ne le dirait. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  cyrb128, sfc32, seededWords, seededRand, normalizeSeed, nextSeed, WARMUP, MAX_SEED,
} from '../public/js/lib/prng.js';
import { shuffle, drawItems, makeGroups } from '../public/js/lib/draw.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

test('cyrb128 — vecteur figé, et quatre mots réellement différents', () => {
  assert.deepEqual(cyrb128('swiss'), [3959087369, 2282737128, 3658920669, 3118702140]);
  const words = cyrb128('swiss');
  assert.equal(new Set(words).size, 4, 'les quatre mots doivent différer');
  for (const w of words) assert.ok(Number.isInteger(w) && w >= 0 && w <= 0xffffffff);
  // La chaîne vide est une graine comme une autre pour la fonction de hachage.
  assert.equal(cyrb128('').length, 4);
});

test('sfc32 — vecteur figé sur un état connu', () => {
  const next = sfc32(1, 2, 3, 4);
  assert.deepEqual([next(), next(), next(), next()], [7, 34, 56623200, 188882296]);
});

test('seededWords — l’amorce est consommée, la suite est figée', () => {
  const next = seededWords('swiss');
  assert.deepEqual([next(), next(), next(), next(), next()],
    [3535275957, 968454204, 3117749233, 4242343244, 490985080]);
  assert.equal(WARMUP, 12);
  /* Sans amorce la première sortie serait presque la même pour deux graines
     voisines : c'est précisément ce que les douze tours écartent. */
  const a = seededWords('a')();
  const b = seededWords('b')();
  assert.notEqual(a, b);
});

test('seededRand — la même graine donne exactement la même suite', () => {
  const first = Array.from({ length: 24 }, seededRand('table').bind(null, 6));
  const again = Array.from({ length: 24 }, seededRand('table').bind(null, 6));
  assert.deepEqual(first, again);
  const rolled = (seed) => { const r = seededRand(seed); return Array.from({ length: 10 }, () => 1 + r(6)); };
  assert.deepEqual(rolled('table'), [4, 4, 2, 1, 4, 3, 4, 5, 4, 4]);
  assert.deepEqual(rolled('table#2'), [1, 5, 2, 6, 5, 4, 4, 4, 4, 4]);
});

test('seededRand — deux graines voisines ne donnent pas la même suite', () => {
  const take = (seed) => { const r = seededRand(normalizeSeed(seed)); return Array.from({ length: 40 }, () => r(1000)); };
  for (const [a, b] of [['table', 'tablf'], ['1', '2'], ['soirée', 'soiree'], ['x', 'y'], ['jeu', 'jeu#2']]) {
    const left = take(a);
    const right = take(b);
    assert.notDeepEqual(left, right, `« ${a} » et « ${b} » produisent la même suite`);
    /* Et pas seulement un décalage : la première valeur diffère déjà. */
    assert.notEqual(left[0], right[0], `« ${a} » et « ${b} » démarrent pareil`);
  }
});

test('seededRand — même contrat que le tirage cryptographique', () => {
  const rand = seededRand('contrat');
  assert.equal(rand(1), 0);
  assert.throws(() => rand(0), RangeError);
  assert.throws(() => rand(-3), RangeError);
  assert.throws(() => rand(1.5), RangeError);
  assert.throws(() => rand(2 ** 33), RangeError);
  for (let i = 0; i < 500; i++) {
    const v = rand(7);
    assert.ok(Number.isInteger(v) && v >= 0 && v < 7);
  }
});

test('seededRand — la distribution reste plate malgré la graine', () => {
  /* Le rejet de la fin de plage est le même que celui du tirage
     cryptographique : un tirage reproductible doit être aussi peu biaisé
     qu'un autre, seule sa prévisibilité change. */
  const rand = seededRand('plat');
  const counts = new Array(7).fill(0);
  for (let i = 0; i < 70000; i++) counts[rand(7)]++;
  for (const c of counts) assert.ok(Math.abs(c - 10000) < 700, `classe déséquilibrée : ${counts.join(',')}`);
});

test('seededRand — se branche sur les primitives de lib/draw.js', () => {
  const list = ['a', 'b', 'c', 'd', 'e', 'f'];
  assert.deepEqual(shuffle(list, seededRand('mélange')), shuffle(list, seededRand('mélange')));
  assert.deepEqual(drawItems(list, 3, {}, seededRand('pioche')), drawItems(list, 3, {}, seededRand('pioche')));
  assert.deepEqual(makeGroups(list, { n: 2 }, seededRand('équipes')), makeGroups(list, { n: 2 }, seededRand('équipes')));
  // Le mélange reste un mélange : rien ne se perd, rien ne se duplique.
  const mixed = shuffle(list, seededRand('mélange'));
  assert.deepEqual(mixed.slice().sort(), list.slice().sort());
});

test('normalizeSeed — une graine est du texte taillé, jamais un objet', () => {
  assert.equal(normalizeSeed('  table  '), 'table');
  assert.equal(normalizeSeed(''), '');
  assert.equal(normalizeSeed(null), '');
  assert.equal(normalizeSeed(42), '');
  assert.equal(normalizeSeed({ toString: () => 'x' }), '');
  assert.equal(normalizeSeed('x'.repeat(1000)).length, MAX_SEED);
});

test('nextSeed — enchaîner les rounds sans réinventer un mot', () => {
  assert.equal(nextSeed('table'), 'table#2');
  assert.equal(nextSeed('table#2'), 'table#3');
  assert.equal(nextSeed('table#9'), 'table#10');
  assert.equal(nextSeed(''), '', 'sans graine, il n’y a pas de suivante');
  assert.equal(nextSeed('  '), '');
  // Le compteur est borné : une graine ne grandit pas indéfiniment.
  assert.equal(nextSeed('t#999999'), 't#999999');
  // Et chaque round diffère vraiment du précédent.
  const of = (seed) => { const r = seededRand(seed); return Array.from({ length: 10 }, () => r(100)); };
  assert.notDeepEqual(of('table'), of(nextSeed('table')));
});
