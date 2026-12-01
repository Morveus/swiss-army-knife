/* L'évaluateur d'expressions (`public/js/lib/mathexpr.js`).

   Un analyseur écrit à la main est exactement le genre de code où une erreur
   de priorité ou d'associativité ne se voit pas : `-2^2` et `2^3^2` ont une
   seule bonne réponse et personne ne la vérifie à l'œil. D'où ce fichier, qui
   couvre la grammaire, les domaines de définition, les messages localisés et
   — surtout — ce qui arrive quand l'entrée est hostile : elle doit être
   refusée avec une position, jamais figer l'onglet ni polluer un prototype. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ExprError, evaluate, parse, tokenize, formatNumber, caretLine, factorial,
  isValidName, splitAssignment, CONSTANTS, FUNCTIONS, RESERVED,
  MAX_LENGTH, MAX_DEPTH, MAX_TOKENS,
} from '../public/js/lib/mathexpr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const val = (src, opts) => evaluate(src, opts).value;
const near = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < eps, `${actual} ≉ ${expected}`);

/* ------------------------------ La grammaire ------------------------------ */

test('arithmétique — priorités, parenthèses et signes', () => {
  assert.equal(val('2 + 3 * 4'), 14);
  assert.equal(val('(2 + 3) * 4'), 20);
  assert.equal(val('10 - 4 - 3'), 3);              // le moins est associatif à gauche
  assert.equal(val('100 / 5 / 2'), 10);
  assert.equal(val('7 % 3'), 1);
  assert.equal(val('-5'), -5);
  assert.equal(val('- -5'), 5);
  assert.equal(val('+3 - -3'), 6);
  assert.equal(val('2 * -3'), -6);
});

test('puissance — associative à droite, et plus forte que le moins unaire', () => {
  assert.equal(val('2 ^ 3 ^ 2'), 512);             // 2^(3^2), pas (2^3)^2
  assert.equal(val('-2 ^ 2'), -4);                 // -(2^2), la convention des maths
  assert.equal(val('(-2) ^ 2'), 4);
  assert.equal(val('2 ^ -2'), 0.25);
  assert.equal(val('2 ** 10'), 1024);              // la même chose, écrite en programmeur
});

test('factorielle — postfixée, et plus forte que tout le reste', () => {
  assert.equal(val('5!'), 120);
  assert.equal(val('0!'), 1);
  assert.equal(val('3! + 1'), 7);
  assert.equal(val('-3!'), -6);                    // -(3!)
  assert.equal(val('3!^2'), 36);
  assert.equal(val('fact(5)'), 120);
  assert.equal(factorial(10), 3628800);
});

test('nombres — décimaux, exposants, et le « e » qui reste une constante', () => {
  assert.equal(val('.5 + 1'), 1.5);
  assert.equal(val('2e3'), 2000);
  assert.equal(val('1.5e-3'), 0.0015);
  near(val('e'), Math.E);
  near(val('2*e'), 2 * Math.E);                    // `e` seul n'est pas un exposant
  near(val('pi'), Math.PI);
  near(val('tau'), Math.PI * 2);
});

test('lexique — les variantes typographiques d’un copier-coller passent', () => {
  assert.equal(val('6 × 7'), 42);
  assert.equal(val('84 ÷ 2'), 42);
  assert.equal(val('45 − 3'), 42);
  near(val('π'), Math.PI);
  assert.equal(val('√(16)'), 4);
  assert.equal(val('[2 + 3] * 2'), 10);            // crochets acceptés comme parenthèses
});

/* ------------------------------- Fonctions ------------------------------- */

test('trigonométrie — degrés et radians, aller et retour', () => {
  near(val('sin(90)', { angle: 'deg' }), 1);
  near(val('cos(180)', { angle: 'deg' }), -1);
  near(val('sin(pi/2)', { angle: 'rad' }), 1);
  near(val('asin(1)', { angle: 'deg' }), 90);
  near(val('acos(0)', { angle: 'deg' }), 90);
  near(val('atan(1)', { angle: 'deg' }), 45);
  near(val('atan2(1, 1)', { angle: 'deg' }), 45);
  near(val('atan2(1, 1)', { angle: 'rad' }), Math.PI / 4);
  near(val('tanh(0)'), 0);
});

test('logarithmes, racines et arrondis', () => {
  assert.equal(val('log(1000)'), 3);
  assert.equal(val('log(8, 2)'), 3);
  assert.equal(val('log2(1024)'), 10);
  near(val('ln(e)'), 1);
  assert.equal(val('sqrt(144)'), 12);
  assert.equal(val('cbrt(27)'), 3);
  assert.equal(val('root(81, 4)'), 3);
  assert.equal(val('root(-8, 3)'), -2);            // degré entier impair : possible
  assert.equal(val('round(2.5)'), 3);
  assert.equal(val('round(3.14159, 2)'), 3.14);
  assert.equal(val('round(1.005, 2)'), 1.01);      // le piège du flottant
  assert.equal(val('floor(-1.2)'), -2);
  assert.equal(val('ceil(-1.2)'), -1);
  assert.equal(val('trunc(-1.9)'), -1);
  assert.equal(val('abs(-7)'), 7);
  assert.equal(val('sign(-7)'), -1);
  assert.equal(val('min(3, 1, 2)'), 1);
  assert.equal(val('max(3, 1, 2)'), 3);
  assert.equal(val('hypot(3, 4)'), 5);
});

test('domaines — un refus lisible plutôt qu’un NaN silencieux', () => {
  assert.throws(() => val('1/0'), /Division par zéro/);
  assert.throws(() => val('5 % 0'), /Division par zéro/);
  assert.throws(() => val('sqrt(-1)'), /négatif/);
  assert.throws(() => val('ln(0)'), /strictement positif/);
  assert.throws(() => val('log(-2)'), /strictement positif/);
  assert.throws(() => val('log(8, 1)'), /différente de 1/);
  assert.throws(() => val('asin(2)'), /entre -1 et 1/);
  assert.throws(() => val('(-8) ^ 0.5'), /exposant fractionnaire/);
  assert.throws(() => val('root(2, 0)'), /degré/);
  assert.throws(() => val('root(-8, 2)'), /impair/);
  assert.throws(() => val('(-1.5)!'), /entier positif/);
  assert.throws(() => val('200!'), /170/);
  assert.throws(() => val('round(1.5, 99)'), /entre 0 et 15/);
  assert.throws(() => val('1e308 * 10'), /limites/);
});

test('arité — une fonction appelée de travers le dit', () => {
  assert.throws(() => val('sin()'), /attend/);
  assert.throws(() => val('sin(1, 2)'), /attend/);
  assert.throws(() => val('atan2(1)'), /attend/);
  assert.throws(() => val('sin'), /parenthèses/);
  assert.throws(() => val('pi(2)'), /valeur, pas une fonction/);
  assert.throws(() => val('nawak(2)'), /Fonction inconnue/);
  assert.throws(() => val('nawak'), /Nom inconnu/);
});

/* -------------------------- Variables et mémoire -------------------------- */

test('variables — définition, réutilisation, et noms réservés', () => {
  const vars = new Map();
  const first = evaluate('rayon = 3', { vars });
  assert.equal(first.name, 'rayon');
  assert.equal(first.value, 3);
  vars.set(first.name, first.value);

  near(evaluate('pi * rayon ^ 2', { vars }).value, Math.PI * 9);
  assert.equal(evaluate('2 + 2', { vars }).name, null);

  for (const nom of ['pi', 'e', 'ans', 'sin', 'log']) {
    assert.throws(() => evaluate(`${nom} = 1`, { vars }), /réservé/, nom);
  }
  assert.ok(isValidName('rayon') && isValidName('_x1'));
  assert.ok(!isValidName('2x') && !isValidName('') && !isValidName('pi'));
  assert.deepEqual(splitAssignment('  x = 1'), { name: 'x', namePos: 2, expr: ' 1', offset: 5 });
  assert.equal(splitAssignment('x == 1'), null);   // une comparaison n'est pas une affectation
  assert.equal(splitAssignment('2 + 2'), null);
});

test('ans — le dernier résultat est réutilisable, et seulement s’il existe', () => {
  assert.equal(evaluate('ans * 2', { ans: 21 }).value, 42);
  assert.throws(() => evaluate('ans + 1'), /Nom inconnu/);
});

test('une variable trafiquée n’est pas lue', () => {
  // Une valeur non finie ou d'un autre type venue du stockage est ignorée :
  // le nom redevient simplement inconnu.
  const vars = new Map([['x', Infinity], ['y', 'alert(1)'], ['z', 2]]);
  assert.throws(() => evaluate('x + 1', { vars }), /Nom inconnu/);
  assert.throws(() => evaluate('y + 1', { vars }), /Nom inconnu/);
  assert.equal(evaluate('z + 1', { vars }).value, 3);
});

/* ----------------------------- Entrée hostile ----------------------------- */

test('hostile — la pollution de prototype ne prend pas', () => {
  const before = Object.prototype.toString;
  const vars = new Map([['__proto__', 42], ['constructor', 42], ['prototype', 42]]);

  for (const nom of ['__proto__', 'constructor', 'prototype']) {
    assert.ok(!isValidName(nom), `${nom} ne doit pas être un nom de variable valide`);
    assert.throws(() => evaluate(`${nom} = 1`, { vars }), ExprError, nom);
    assert.throws(() => evaluate(`${nom} + 1`, { vars }), /Nom inconnu/, nom);
  }
  // Rien n'a été écrit sur Object.prototype au passage.
  assert.equal(Object.prototype.toString, before);
  assert.equal({}.polluted, undefined);
  assert.equal(({}).__proto__.x, undefined);
});

test('hostile — taille, profondeur et charge sont bornées, pas explorées', () => {
  assert.throws(() => evaluate('1'.repeat(MAX_LENGTH + 1)), /trop longue/);
  assert.throws(() => evaluate('('.repeat(MAX_DEPTH + 5) + '1'), /profonde/);
  assert.throws(() => evaluate('-'.repeat(MAX_DEPTH + 5) + '1'), /profonde/);
  assert.throws(() => evaluate('1' + '+1'.repeat(MAX_TOKENS)), /trop/);
  assert.throws(() => evaluate('a'.repeat(40) + ' + 1'), /Nom trop long/);

  // Le point qui compte : ces refus sont immédiats. Une seconde ici voudrait
  // dire un onglet figé chez l'utilisateur.
  const start = Date.now();
  for (const hostile of ['('.repeat(400) + '1', '1' + '*1'.repeat(5000), 'sin('.repeat(300) + '1']) {
    assert.throws(() => evaluate(hostile), ExprError);
  }
  assert.ok(Date.now() - start < 1000, 'le refus doit être immédiat');
});

test('hostile — rien de ce qui ressemble à du code ne s’exécute', () => {
  for (const source of [
    'alert(1)',
    'constructor.constructor("return 1")()',
    'this.x',
    'globalThis',
    '[].map(x=>x)',
    '`${1}`',
    'window.location = "http://ailleurs"',
    '1; drop table',
    '__proto__.polluted = 1',
  ]) {
    assert.throws(() => evaluate(source), ExprError, source);
  }
  assert.equal(globalThis.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('syntaxe — chaque refus est situé dans l’expression', () => {
  const cases = [
    ['2 +', 3],
    ['2 + * 3', 4],
    ['(2 + 3', 6],
    ['2 @ 3', 2],
    ['', 0],
  ];
  for (const [source, pos] of cases) {
    let caught = null;
    try { evaluate(source); } catch (e) { caught = e; }
    assert.ok(caught instanceof ExprError, `${source} devrait lever une ExprError`);
    assert.equal(caught.pos, pos, `position attendue dans « ${source} »`);
    assert.ok(caught.len >= 1);
    assert.ok(caught.message.length > 0 && !/undefined|\[object/.test(caught.message));
  }
  // Une affectation décale la position sur la ligne entière, pas sur le corps.
  let err = null;
  try { evaluate('x = 2 +'); } catch (e) { err = e; }
  assert.equal(err.pos, 7);
});

test('caretLine — le curseur tombe sous le bon caractère', () => {
  assert.equal(caretLine('2 + * 3', 4, 1), '    ^');
  assert.equal(caretLine('12345', 2, 3), '  ^^^');
  assert.equal(caretLine('\tx', 1, 1), '\t^');
  assert.equal(caretLine('abc', 99, 1).length, 4);   // hors bornes : borné à la longueur
});

/* ------------------------------ Présentation ------------------------------ */

test('formatNumber — lisible, sans bruit de flottant', () => {
  assert.equal(formatNumber(42), '42');
  assert.equal(formatNumber(-0), '0');
  assert.equal(formatNumber(0.1 + 0.2), '0.3');
  assert.equal(formatNumber(1 / 3), '0.333333333333');
  assert.equal(formatNumber(2 / 3), '0.666666666667');
  assert.equal(formatNumber(1e20), '1e20');
  assert.equal(formatNumber(1e-9), '1e-9');
  assert.equal(formatNumber(Infinity), '-');
  assert.equal(formatNumber(NaN), '-');
});

/* -------------------------------- Catalogue ------------------------------- */

test('le catalogue de fonctions est cohérent', () => {
  for (const [name, fn] of FUNCTIONS) {
    assert.match(name, /^[a-z][a-z0-9]*$/, `nom de fonction inattendu : ${name}`);
    assert.ok(fn.min >= 1 && fn.max >= fn.min, `arité incohérente pour ${name}`);
    assert.equal(typeof fn.fn, 'function');
  }
  for (const name of [...CONSTANTS.keys(), ...FUNCTIONS.keys(), 'ans']) {
    assert.ok(RESERVED.has(name), `${name} devrait être réservé`);
  }
  assert.ok(FUNCTIONS.size >= 25 && CONSTANTS.size >= 2);
});

test('parse — l’arbre est bien un arbre, pas une chaîne réévaluée', () => {
  const node = parse('1 + 2 * 3');
  assert.equal(node.k, 'bin');
  assert.equal(node.op, '+');
  assert.equal(node.r.op, '*');
  assert.equal(tokenize('1+2').length, 3);
  assert.throws(() => parse('   '), /Rien à calculer/);
});

test('les messages suivent la langue', () => {
  setLang('en');
  assert.throws(() => evaluate('1/0'), /Division by zero/);
  assert.throws(() => evaluate('sqrt(-1)'), /negative/);
  setLang('fr');
  assert.throws(() => evaluate('1/0'), /Division par zéro/);
});
