/* Chiffres romains : écriture, lecture stricte, décomposition, notation à
   surlignage — et l'entrée hostile, qui doit être refusée plutôt que subie. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  toRoman, fromRoman, decompose, bar, unbar,
  PAIRS, SUBTRACTIVE, OVERLINE, MAX_PLAIN, MAX_VINCULUM, MAX_INPUT, MAX_GROUP,
} from '../public/js/lib/roman.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId, search } from '../public/js/registry.js';

const roman = (n, opts) => {
  const r = toRoman(n, opts);
  assert.ok(r.ok, `refus inattendu pour ${n} : ${r.reason}`);
  return r.text;
};

/* ------------------------------- L'écriture ------------------------------- */

test('écriture — les repères que tout le monde connaît', () => {
  assert.equal(roman(1), 'I');
  assert.equal(roman(4), 'IV');
  assert.equal(roman(9), 'IX');
  assert.equal(roman(14), 'XIV');
  assert.equal(roman(40), 'XL');
  assert.equal(roman(90), 'XC');
  assert.equal(roman(400), 'CD');
  assert.equal(roman(900), 'CM');
  assert.equal(roman(1994), 'MCMXCIV');
  assert.equal(roman(2024), 'MMXXIV');
  assert.equal(roman(3888), 'MMMDCCCLXXXVIII');
  assert.equal(roman(MAX_PLAIN), 'MMMCMXCIX');
});

test('écriture — 3888 est le plus long, et il tient dans la borne du groupe', () => {
  let longest = 0;
  for (let n = 1; n <= MAX_PLAIN; n += 1) longest = Math.max(longest, roman(n).length);
  assert.equal(longest, MAX_GROUP);
});

test('écriture — hors bornes, un refus nommé plutôt qu’une exception', () => {
  assert.deepEqual(toRoman(0), { ok: false, reason: 'tooSmall' });
  assert.deepEqual(toRoman(-1), { ok: false, reason: 'tooSmall' });
  assert.equal(toRoman(4000).reason, 'needVinculum');
  assert.equal(toRoman(4000).max, MAX_PLAIN);
  assert.equal(toRoman(1.5).reason, 'notInteger');
  assert.equal(toRoman(NaN).reason, 'notInteger');
  assert.equal(toRoman(Infinity).reason, 'notInteger');
  assert.equal(toRoman('1e999').reason, 'notInteger');
  assert.equal(toRoman('douze').reason, 'notInteger');
  assert.equal(toRoman(null).reason, 'notInteger');
  assert.equal(toRoman(undefined).reason, 'notInteger');
  assert.equal(toRoman(2 ** 60, { vinculum: true }).reason, 'tooLarge');
  assert.equal(toRoman(MAX_VINCULUM + 1, { vinculum: true }).reason, 'tooLarge');
});

test('écriture — une chaîne numérique est acceptée comme le nombre', () => {
  assert.equal(roman(' 1994 '), 'MCMXCIV');
  assert.equal(roman('42'), 'XLII');
});

/* -------------------------------- La lecture ------------------------------ */

test('lecture — l’aller-retour est exact sur tout l’intervalle 1 à 3999', () => {
  for (let n = 1; n <= MAX_PLAIN; n += 1) {
    const r = fromRoman(roman(n));
    assert.ok(r.ok, `lecture refusée pour ${n}`);
    assert.equal(r.value, n);
    assert.equal(r.vinculum, false);
  }
});

test('lecture — la casse et les espaces autour ne changent rien', () => {
  assert.equal(fromRoman('mcmxciv').value, 1994);
  assert.equal(fromRoman('  XIV  ').value, 14);
  assert.equal(fromRoman('McMxCiV').canonical, 'MCMXCIV');
});

test('lecture — les formes non canoniques sont refusées, avec la raison', () => {
  const bad = (input) => {
    const r = fromRoman(input);
    assert.equal(r.ok, false, `${input} aurait dû être refusé`);
    return r;
  };

  // Une lettre répétable ne dépasse jamais trois fois de suite.
  assert.equal(bad('IIII').reason, 'repeat');
  assert.equal(bad('IIII').symbol, 'I');
  assert.equal(bad('IIII').n, 4);
  assert.equal(bad('MMMM').reason, 'repeat');
  assert.equal(bad('MDCCCCX').reason, 'repeat');

  // V, L et D ne se répètent pas du tout, même à distance.
  assert.equal(bad('VV').reason, 'single');
  assert.equal(bad('LXL').reason, 'single');
  assert.equal(bad('DCD').reason, 'single');
  assert.equal(bad('VIV').reason, 'single');

  // Seules six soustractions existent.
  for (const pair of ['IL', 'IC', 'ID', 'IM', 'XD', 'XM', 'VX', 'VL', 'LC', 'DM']) {
    const r = bad(pair);
    assert.equal(r.reason, 'subtract', `${pair} : ${r.reason}`);
    assert.equal(r.pair, pair);
  }

  // Ce qui reste : la valeur est lisible, mais elle ne s’écrit pas ainsi.
  const ixi = bad('IXI');
  assert.equal(ixi.reason, 'canonical');
  assert.equal(ixi.value, 10);
  assert.equal(ixi.canonical, 'X');
  assert.equal(bad('XCX').canonical, 'C');
  assert.equal(bad('IXIV').reason, 'canonical');
});

test('lecture — les six soustractions admises le sont toutes', () => {
  for (const pair of SUBTRACTIVE) assert.ok(fromRoman(pair).ok, pair);
  assert.deepEqual(SUBTRACTIVE.map((p) => fromRoman(p).value), [4, 9, 40, 90, 400, 900]);
});

test('lecture — refus des entrées vides ou étrangères à l’alphabet', () => {
  assert.equal(fromRoman('').reason, 'empty');
  assert.equal(fromRoman('   ').reason, 'empty');
  assert.equal(fromRoman(null).reason, 'empty');
  assert.equal(fromRoman(undefined).reason, 'empty');
  const r = fromRoman('MCMA');
  assert.equal(r.reason, 'charset');
  assert.equal(r.char, 'A');
  assert.equal(fromRoman('XI I').reason, 'charset');       // l’espace intérieur n’est pas un chiffre
  assert.equal(fromRoman('12').reason, 'charset');
  assert.equal(fromRoman('Ⅻ').reason, 'charset');           // les chiffres romains d’Unicode ne sont pas nos lettres
});

/* ------------------------------ Le surlignage ----------------------------- */

test('surlignage — le trait multiplie son groupe par mille', () => {
  assert.equal(roman(4000, { vinculum: true }), bar('IV'));
  assert.equal(roman(5000, { vinculum: true }), bar('V'));
  assert.equal(roman(1000000, { vinculum: true }), bar('M'));
  assert.equal(roman(MAX_VINCULUM, { vinculum: true }), `${bar('MMMCMXCIX')}CMXCIX`);
  assert.equal(unbar(roman(4000, { vinculum: true })), 'IV');
});

test('surlignage — sous 1000 le trait ne sert pas, et l’écriture ne change pas', () => {
  for (const n of [1, 42, 999]) {
    assert.equal(roman(n, { vinculum: true }), roman(n));
    assert.equal(toRoman(n, { vinculum: true }).vinculum, false);
  }
});

test('surlignage — l’aller-retour tient sur tout l’intervalle, par échantillon', () => {
  for (let n = 1; n <= MAX_VINCULUM; n += 977) {
    const text = roman(n, { vinculum: true });
    const r = fromRoman(text);
    assert.ok(r.ok, `lecture refusée pour ${n} (${text}) : ${r.reason}`);
    assert.equal(r.value, n);
  }
  const top = fromRoman(roman(MAX_VINCULUM, { vinculum: true }));
  assert.equal(top.value, MAX_VINCULUM);
  assert.equal(top.vinculum, true);
});

test('surlignage — un trait mal posé est refusé', () => {
  assert.equal(fromRoman(OVERLINE + 'X').reason, 'strayOverline');
  assert.equal(fromRoman('X' + OVERLINE + OVERLINE).reason, 'strayOverline');
  // Les lettres surlignées valent plus cher : elles passent devant.
  assert.equal(fromRoman('X' + bar('V')).reason, 'vinculumOrder');
  assert.equal(fromRoman(`${bar('X')}I${bar('V')}`).reason, 'vinculumOrder');
  // La canonicité s’applique aussi au groupe surligné.
  assert.equal(fromRoman(bar('IIII')).reason, 'repeat');
  assert.equal(fromRoman(bar('IXI')).reason, 'canonical');
});

/* ----------------------------- La décomposition --------------------------- */

test('décomposition — les briques, la plus grosse d’abord, et leur somme', () => {
  assert.deepEqual(decompose(1994), [
    { symbol: 'M', value: 1000, scale: 1 },
    { symbol: 'CM', value: 900, scale: 1 },
    { symbol: 'XC', value: 90, scale: 1 },
    { symbol: 'IV', value: 4, scale: 1 },
  ]);
  assert.deepEqual(decompose(1), [{ symbol: 'I', value: 1, scale: 1 }]);
  // Une brique surlignée porte la valeur qu’elle vaut vraiment, mille fois la sienne.
  assert.deepEqual(decompose(4000, { vinculum: true }), [
    { symbol: bar('IV'), value: 4000, scale: 1000 },
  ]);
  assert.deepEqual(decompose(4242, { vinculum: true }), [
    { symbol: bar('IV'), value: 4000, scale: 1000 },
    { symbol: 'C', value: 100, scale: 1 },
    { symbol: 'C', value: 100, scale: 1 },
    { symbol: 'XL', value: 40, scale: 1 },
    { symbol: 'I', value: 1, scale: 1 },
    { symbol: 'I', value: 1, scale: 1 },
  ]);
});

test('décomposition — la somme des briques vaut toujours le nombre', () => {
  for (let n = 1; n <= MAX_PLAIN; n += 1) {
    const parts = decompose(n);
    assert.equal(parts.reduce((a, p) => a + p.value, 0), n, `somme fausse pour ${n}`);
    assert.equal(parts.map((p) => p.symbol).join(''), roman(n));
  }
});

test('décomposition — hors bornes, un tableau vide plutôt qu’une exception', () => {
  assert.deepEqual(decompose(0), []);
  assert.deepEqual(decompose(-3), []);
  assert.deepEqual(decompose(4000), []);
  assert.deepEqual(decompose(NaN), []);
  assert.deepEqual(decompose('__proto__'), []);
  assert.deepEqual(decompose(Infinity), []);
});

/* ------------------------------ Entrée hostile ---------------------------- */

test('hostile — le volume est borné avant d’être lu', () => {
  const huge = 'I'.repeat(200000);
  const started = Date.now();
  const r = fromRoman(huge);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'tooLong');
  assert.equal(r.max, MAX_INPUT);
  assert.equal(r.input.length, MAX_INPUT);
  assert.ok(Date.now() - started < 1000, 'la lecture doit rendre la main tout de suite');
});

test('hostile — une clé de prototype n’est qu’une entrée fausse de plus', () => {
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString']) {
    const r = fromRoman(key);
    assert.equal(r.ok, false, key);
    assert.equal(typeof r.reason, 'string');
  }
  // Rien n’a été écrit sur Object.prototype au passage.
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.value, undefined);
});

test('hostile — balisage, séparateurs Unicode et sources exotiques sont refusés', () => {
  for (const bad of [
    '<script>alert(1)</script>', 'javascript:alert(1)', 'M CM',
    'M‮X', 'ⅯⅭⅯ', '٣', 'Ḿ', 'I'.repeat(MAX_INPUT + 1),
  ]) {
    const r = fromRoman(bad);
    assert.equal(r.ok, false, `${bad} aurait dû être refusé`);
  }
});

test('hostile — l’écriture ne boucle pas sur une valeur démesurée', () => {
  for (const n of [1e308, 2 ** 53, Number.MAX_SAFE_INTEGER, '999999999999999999999']) {
    const r = toRoman(n, { vinculum: true });
    assert.equal(r.ok, false, String(n));
  }
});

/* ---------------------------- Table et catalogue -------------------------- */

test('table — les treize briques, décroissantes et sans trou', () => {
  assert.equal(PAIRS.length, 13);
  const values = PAIRS.map(([v]) => v);
  assert.deepEqual([...values].sort((a, b) => b - a), values, 'les briques doivent décroître');
  assert.deepEqual(values, [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1]);
  for (const [value, symbol] of PAIRS) assert.equal(fromRoman(symbol).value, value);
});

test('catalogue — l’outil est déclaré, traduit des deux côtés et trouvable', () => {
  const tool = byId('roman');
  assert.ok(tool, 'roman absent du registre');
  assert.equal(tool.category, 'encoding');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.roman.${suffix}`], `tool.roman.${suffix} manquant en anglais`);
    assert.ok(FR[`tool.roman.${suffix}`], `tool.roman.${suffix} manquant en français`);
  }
  assert.equal(search('romain')[0].id, 'roman');
  assert.equal(search('roman numeral')[0].id, 'roman');
});

test('catalogue — chaque raison de refus a son message dans les deux langues', () => {
  const reasons = [
    'empty', 'tooLong', 'charset', 'repeat', 'single', 'subtract', 'canonical',
    'strayOverline', 'vinculumOrder', 'notInteger', 'tooSmall', 'tooLarge', 'needVinculum',
  ];
  for (const reason of reasons) {
    assert.ok(EN[`rm.bad.${reason}`], `rm.bad.${reason} manquant en anglais`);
    assert.ok(FR[`rm.bad.${reason}`], `rm.bad.${reason} manquant en français`);
  }
});
