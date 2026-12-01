/* CSV, JSON, tableau Markdown : lire, écrire, convertir — et refuser.

   Le dernier tiers du fichier est le plus important : il ne vérifie pas que
   l'outil marche, mais qu'il ne se laisse pas retourner. Un guillemet jamais
   refermé, un champ démesuré, une colonne nommée `__proto__`, un JSON qui
   n'est pas un tableau : chacun doit ressortir en refus net, jamais en boucle
   sans fin ni en prototype pollué. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseCsv, createReader, detectDelimiter, splitHeader, toCsv,
  rowsToObjects, rowsToArrays, jsonToRows, toMarkdown, parseMarkdown,
  stripBom, CsvError, LIMITS, RISKY_KEYS,
} from '../public/js/lib/csv.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/* ------------------------------- lecture CSV ------------------------------ */

test('lecture — champs simples, CRLF, CR et dernière ligne sans fin de ligne', () => {
  assert.deepEqual(parseCsv('a,b\r\n1,2\r3,4\n5,6').rows, [['a', 'b'], ['1', '2'], ['3', '4'], ['5', '6']]);
});

test('lecture — guillemets : séparateur, retour à la ligne et guillemet doublé', () => {
  const { rows } = parseCsv('nom,note\n"Grace, dite ""Amazing""","deux\nlignes"\n');
  assert.deepEqual(rows, [['nom', 'note'], ['Grace, dite "Amazing"', 'deux\nlignes']]);
});

test('lecture — BOM retiré, lignes vides ignorées, champs vides conservés', () => {
  assert.equal(stripBom('﻿a'), 'a');
  const { rows } = parseCsv('﻿a,b\n\n,\n\nc,\n');
  assert.deepEqual(rows, [['a', 'b'], ['', ''], ['c', '']]);
});

test('lecture — un guillemet au milieu d’un champ reste un caractère ordinaire', () => {
  assert.deepEqual(parseCsv('a"b,c').rows, [['a"b', 'c']]);
});

test('lecture — caractère de citation choisi', () => {
  const { rows } = parseCsv("nom;'Paris; France'", { delimiter: ';', quote: "'" });
  assert.deepEqual(rows, [['nom', 'Paris; France']]);
});

test('détection du séparateur — virgule, point-virgule, tabulation, barre', () => {
  assert.equal(detectDelimiter('a,b,c\n1,2,3'), ',');
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(detectDelimiter('a\tb\tc\n1\t2\t3'), '\t');
  assert.equal(detectDelimiter('a|b|c\n1|2|3'), '|');
  // Une virgule dans un champ cité ne compte pas comme colonne.
  assert.equal(detectDelimiter('a;b\n"x,y,z,w,v";b'), ';');
  // Rien de tabulaire : le premier candidat, sans planter.
  assert.equal(detectDelimiter('bonjour'), ',');
});

test('lecture par morceaux — le budget est respecté et le total identique', () => {
  const text = Array.from({ length: 250 }, (_, i) => `${i},x`).join('\n');
  const reader = createReader(text, { delimiter: ',' });
  assert.equal(reader.step(100), true);
  assert.equal(reader.rows.length, 100);
  while (reader.step(100));
  assert.equal(reader.rows.length, 250);
  assert.equal(reader.done, true);
  assert.deepEqual(reader.rows, parseCsv(text).rows);
});

test('en-tête — noms dédoublonnés, colonnes sans nom nommées', () => {
  const { rows } = parseCsv('a,,a\n1,2,3');
  const { header, body } = splitHeader(rows, true);
  assert.deepEqual(header, ['a', 'Colonne 2', 'a_2']);
  assert.deepEqual(body, [['1', '2', '3']]);
  const sans = splitHeader(rows, false);
  assert.deepEqual(sans.header, ['Colonne 1', 'Colonne 2', 'Colonne 3']);
  assert.equal(sans.body.length, 2);
});

/* ------------------------------- écriture CSV ----------------------------- */

test('écriture — ne cite que ce qui l’exige, et double le guillemet', () => {
  assert.equal(toCsv([['a', 'b']]), 'a,b');
  assert.equal(toCsv([['a,b', 'c"d', 'e\nf', ' g']]), '"a,b","c""d","e\nf"," g"');
  assert.equal(toCsv([['a', 'b']], { delimiter: ';' }), 'a;b');
  assert.equal(toCsv([['a;b']], { delimiter: ';' }), '"a;b"');
});

test('aller-retour CSV — ce qui sort se relit à l’identique', () => {
  const rows = [['nom', 'note'], ['Grace, dite "Amazing"', 'deux\nlignes'], ['', ' ']];
  assert.deepEqual(parseCsv(toCsv(rows)).rows, rows);
});

/* --------------------------------- JSON ---------------------------------- */

test('vers JSON — tableau d’objets, tableau de tableaux, valeurs typées', () => {
  const { header, body } = splitHeader(parseCsv('nom,age\nAda,36\nGrace,\n').rows, true);
  assert.deepEqual(rowsToObjects(header, body).objects, [
    { nom: 'Ada', age: '36' }, { nom: 'Grace', age: '' },
  ]);
  assert.deepEqual(rowsToObjects(header, body, { typed: true }).objects, [
    { nom: 'Ada', age: 36 }, { nom: 'Grace', age: '' },
  ]);
  assert.deepEqual(rowsToArrays(header, body), [['nom', 'age'], ['Ada', '36'], ['Grace', '']]);
  assert.deepEqual(rowsToArrays(header, body, { withHeader: false }), [['Ada', '36'], ['Grace', '']]);
});

test('typage — seul ce qui se réécrit à l’identique devient un nombre', () => {
  const typed = (v) => rowsToObjects(['x'], [[v]], { typed: true }).objects[0].x;
  assert.equal(typed('42'), 42);
  assert.equal(typed('-1.5'), -1.5);
  assert.equal(typed('true'), true);
  assert.equal(typed('null'), null);
  // Un zéro en tête, un plus, un espace : ce sont des identifiants, pas des nombres.
  assert.equal(typed('007'), '007');
  assert.equal(typed('+3'), '+3');
  assert.equal(typed('0x10'), '0x10');
  assert.equal(typed('1e999'), '1e999');
});

test('depuis JSON — objets, tableaux, objet seul, colonnes en union', () => {
  const a = jsonToRows([{ nom: 'Ada', ville: 'Londres' }, { ville: 'New York', pays: 'US' }]);
  assert.deepEqual(a.header, ['nom', 'ville', 'pays']);
  assert.deepEqual(a.rows, [['Ada', 'Londres', ''], ['', 'New York', 'US']]);

  const b = jsonToRows([['a', 'b'], ['c']]);
  assert.deepEqual(b.header, ['Colonne 1', 'Colonne 2']);
  assert.deepEqual(b.rows, [['a', 'b'], ['c', '']]);

  const c = jsonToRows({ nom: 'Ada' });
  assert.deepEqual(c.rows, [['Ada']]);

  // Une valeur composée est rendue telle quelle, jamais aplatie en silence.
  assert.deepEqual(jsonToRows([{ x: { y: 1 } }]).rows, [['{"y":1}']]);
  assert.deepEqual(jsonToRows([{ x: null }]).rows, [['']]);
});

test('depuis JSON — ce qui n’est pas tabulaire est refusé', () => {
  assert.throws(() => jsonToRows(42), CsvError);
  assert.throws(() => jsonToRows('a,b'), CsvError);
  assert.throws(() => jsonToRows(null), CsvError);
  assert.throws(() => jsonToRows([1, 2, 3]), CsvError);
  assert.deepEqual(jsonToRows([]), { header: [], rows: [] });
});

/* ------------------------------- Markdown -------------------------------- */

test('vers Markdown — colonnes alignées, barre échappée, retour à la ligne', () => {
  const md = toMarkdown(['nom', 'note'], [['a|b', 'deux\nlignes']]);
  const lines = md.split('\n');
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0], '| nom  | note           |');
  assert.deepEqual(lines[1], '| ---- | -------------- |');
  assert.deepEqual(lines[2], '| a\\|b | deux<br>lignes |');
  // Toutes les lignes ont la même largeur : les colonnes restent lisibles brut.
  assert.equal(new Set(lines.map((l) => l.length)).size, 1);
});

test('Markdown — aller-retour, alignements et lignes plus courtes', () => {
  const { header, rows, align } = parseMarkdown([
    '| nom | ville  | n |',
    '| :-- | :----: | --: |',
    '| Ada | Londres | 1 |',
    '| Grace |',
  ].join('\n'));
  assert.deepEqual(header, ['nom', 'ville', 'n']);
  assert.deepEqual(rows, [['Ada', 'Londres', '1'], ['Grace']]);
  assert.deepEqual(align, ['left', 'center', 'right']);

  const back = parseMarkdown(toMarkdown(['a|b'], [['x\ny']]));
  assert.deepEqual(back.header, ['a|b']);
  assert.deepEqual(back.rows, [['x\ny']]);
});

test('Markdown — sans ligne de séparation, ce n’est pas un tableau', () => {
  assert.throws(() => parseMarkdown('| a | b |'), CsvError);
  assert.throws(() => parseMarkdown('| a | b |\n| x | y |'), CsvError);
  assert.throws(() => parseMarkdown(''), CsvError);
});

/* ------------------------------ entrée hostile ---------------------------- */

test('hostile — pollution de prototype : les clés dangereuses sont ignorées', () => {
  for (const key of RISKY_KEYS) {
    const { objects, skipped } = rowsToObjects([key, 'ok'], [['{"polluted":true}', 'oui']]);
    assert.deepEqual(skipped, [key]);
    assert.deepEqual(objects, [{ ok: 'oui' }]);
    assert.equal({}.polluted, undefined);
  }
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal({}.constructor, Object);

  // Même chose dans l'autre sens : une clé dangereuse d'un JSON déposé ne
  // devient pas une colonne.
  const hostile = JSON.parse('[{"__proto__": {"polluted": true}, "a": 1}]');
  const { header, skipped } = jsonToRows(hostile);
  assert.deepEqual(header, ['a']);
  assert.deepEqual(skipped, ['__proto__']);
  assert.equal({}.polluted, undefined);
});

test('hostile — guillemet jamais refermé : refus situé, pas de boucle', () => {
  assert.throws(() => parseCsv('a,"b\nc'), (e) => {
    assert.ok(e instanceof CsvError);
    assert.match(e.message, /jamais refermé/);
    assert.ok(e.line >= 1 && e.col >= 1);
    return true;
  });
});

test('hostile — bornes de taille, de lignes, de colonnes et de champ', () => {
  const limits = { ...LIMITS, chars: 20, rows: 3, columns: 3, cell: 4 };
  assert.throws(() => createReader('x'.repeat(50), { limits }), /trop grande/);

  const many = createReader('a\nb\nc\nd\ne\n', { limits });
  assert.throws(() => { while (many.step(10)); }, /Trop de lignes/);

  const wide = createReader('a,b,c,d\n', { limits });
  assert.throws(() => { while (wide.step(10)); }, /Trop de colonnes/);

  const long = createReader('aaaaaaaa\n', { limits });
  assert.throws(() => { while (long.step(10)); }, /Champ trop long/);

  assert.throws(() => jsonToRows([{ a: 1 }, { b: 2 }, { c: 3 }, { d: 4 }], { limits }), /Trop de lignes/);
});

test('hostile — réglages incohérents refusés avant toute lecture', () => {
  assert.throws(() => createReader('a', { delimiter: ',,' }), /Séparateur invalide/);
  assert.throws(() => createReader('a', { delimiter: '\n' }), /Séparateur invalide/);
  assert.throws(() => createReader('a', { quote: '' }), /citation invalide/);
  assert.throws(() => createReader('a', { delimiter: ',', quote: ',' }), /doivent différer/);
});

test('hostile — un gros fichier se lit en temps linéaire et par morceaux', () => {
  const text = `${Array.from({ length: 20_000 }, (_, i) => `${i},"a,b",c`).join('\n')}\n`;
  const started = Date.now();
  const reader = createReader(text, { delimiter: ',' });
  let chunks = 0;
  while (reader.step(2000)) chunks++;
  assert.equal(reader.rows.length, 20_000);
  assert.ok(chunks >= 9, `la lecture doit rendre la main plusieurs fois (${chunks})`);
  assert.ok(Date.now() - started < 5000, 'lecture trop lente pour un fichier de cette taille');
});

test('hostile — du HTML dans une cellule reste du texte, jamais du balisage', () => {
  const { rows } = parseCsv('a\n"<img src=x onerror=alert(1)>"');
  assert.deepEqual(rows[1], ['<img src=x onerror=alert(1)>']);
  // Ce qui repart en CSV et en Markdown reste échappé comme du texte.
  assert.equal(toCsv(rows).includes('<img src=x onerror=alert(1)>'), true);
  assert.ok(toMarkdown(['a'], [rows[1]]).includes('<img src=x onerror=alert(1)>'));
});
