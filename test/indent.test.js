/* Indentation : tabulations, espaces, niveaux et fins de ligne.

   Deux choses sont vérifiées ici, et la seconde compte autant que la première :
   qu'une conversion dise bien ce qu'elle prétend dire (une tabulation vaut une
   avancée jusqu'au prochain taquet, pas « quatre espaces »), et qu'un texte
   hostile — énorme, sans fin de ligne, plein de `__proto__` ou de largeurs
   absurdes — ressorte en refus net ou en résultat borné, jamais en boucle ni
   en prototype pollué. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  columnOf, renderIndent, splitLines, detect, tabsToSpaces, spacesToTabs, reindent,
  flatten, indentAll, outdentAll, normalizeEol, trimTrailing, ensureFinalNewline,
  dominantEol, process, tabWidth, guard, OPERATIONS, LIMITS, IndentError,
} from '../public/js/lib/indent.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/* ------------------------------- découpage ------------------------------- */

test('découpage — les trois fins de ligne, mélangées, sans en inventer une', () => {
  const { lines, ends } = splitLines('a\nb\r\nc\rd');
  assert.deepEqual(lines, ['a', 'b', 'c', 'd']);
  assert.deepEqual(ends, ['\n', '\r\n', '\r', '']);
  assert.deepEqual(splitLines('').lines, ['']);
  assert.deepEqual(splitLines('a\n').lines, ['a', '']);
});

test('colonnes — une tabulation avance jusqu’au taquet, elle ne vaut pas n espaces', () => {
  assert.equal(columnOf('\t', 4), 4);
  assert.equal(columnOf(' \t', 4), 4);      // et non 5
  assert.equal(columnOf('   \t', 4), 4);
  assert.equal(columnOf('    \t', 4), 8);
  assert.equal(columnOf('\t\t', 8), 16);
  assert.equal(columnOf('', 4), 0);
});

test('rendu — une colonne se réécrit en espaces ou en tabulations + reste', () => {
  assert.equal(renderIndent(6, { useTabs: false }), '      ');
  assert.equal(renderIndent(6, { useTabs: true, width: 4 }), '\t  ');
  assert.equal(renderIndent(8, { useTabs: true, width: 4 }), '\t\t');
  assert.equal(renderIndent(0, { useTabs: true, width: 4 }), '');
});

/* ------------------------------- conversion ------------------------------ */

test('tabulations → espaces : seule l’indentation est touchée', () => {
  const src = '\tconst a = "x\ty";\n\t\tconst b = 2;\n';
  assert.equal(tabsToSpaces(src, { width: 4 }), '    const a = "x\ty";\n        const b = 2;\n');
});

test('tabulations → espaces, portée « partout » : les taquets sont respectés', () => {
  assert.equal(tabsToSpaces('ab\tc\n', { width: 4, scope: 'all' }), 'ab  c\n');
  assert.equal(tabsToSpaces('\tab\tc\n', { width: 4, scope: 'all' }), '    ab  c\n');
});

test('espaces → tabulations : le reste de la ligne garde son alignement', () => {
  assert.equal(spacesToTabs('        a =  1;\n', { width: 4 }), '\t\ta =  1;\n');
  assert.equal(spacesToTabs('      a;\n', { width: 4 }), '\t  a;\n');
});

test('réindentation — de 4 espaces vers 2, puis vers des tabulations', () => {
  const src = 'a\n    b\n        c\n';
  assert.equal(reindent(src, { from: 4, to: 2 }), 'a\n  b\n    c\n');
  assert.equal(reindent(src, { from: 4, to: 2, useTabs: true }), 'a\n\tb\n\t\tc\n');
  // Une source en tabulations se relit avec la même largeur.
  assert.equal(reindent('\tb\n\t\tc\n', { from: 4, to: 2 }), '  b\n    c\n');
});

test('mise à plat, ajout et retrait d’un niveau', () => {
  assert.equal(flatten('  a\n\t\tb\n\nc\n'), 'a\nb\n\nc\n');
  assert.equal(indentAll('a\n\nb\n', { width: 2 }), '  a\n\n  b\n');
  assert.equal(indentAll('a\n', { useTabs: true }), '\ta\n');
  assert.equal(outdentAll('    a\n  b\nc\n', { width: 2 }), '  a\nb\nc\n');
  // Une tabulation compte pour un niveau même si le retrait est en espaces.
  assert.equal(outdentAll('\t\ta\n', { width: 2 }), '\ta\n');
  // Retirer un niveau puis l'ajouter n'invente jamais d'indentation.
  assert.equal(outdentAll('a\n', { width: 4 }), 'a\n');
});

/* -------------------------------- ménage --------------------------------- */

test('fins de ligne — normalisation dans les trois sens', () => {
  assert.equal(normalizeEol('a\r\nb\rc\n', 'lf'), 'a\nb\nc\n');
  assert.equal(normalizeEol('a\nb\n', 'crlf'), 'a\r\nb\r\n');
  assert.equal(normalizeEol('a\r\nb\r\n', 'cr'), 'a\rb\r');
  assert.equal(normalizeEol('a\nb', 'lf'), 'a\nb');
});

test('espaces traînants et nouvelle ligne finale', () => {
  assert.equal(trimTrailing('a  \n\t\nb\t\n'), 'a\n\nb\n');
  assert.equal(ensureFinalNewline('a', 'lf'), 'a\n');
  assert.equal(ensureFinalNewline('a\n\n\n', 'lf'), 'a\n');
  assert.equal(ensureFinalNewline('a', 'crlf'), 'a\r\n');
  assert.equal(ensureFinalNewline('', 'lf'), '');
});

test('fin de ligne dominante', () => {
  assert.equal(dominantEol('a\r\nb\r\nc\n'), 'crlf');
  assert.equal(dominantEol('a\nb\n'), 'lf');
  assert.equal(dominantEol('sans fin de ligne'), 'lf');
});

/* ------------------------------- détection ------------------------------- */

test('détection — espaces par 2, LF, nouvelle ligne finale', () => {
  const d = detect('a\n  b\n    c\n');
  assert.equal(d.style, 'spaces');
  assert.equal(d.width, 2);
  assert.equal(d.eol, 'lf');
  assert.equal(d.lines, 3);
  assert.equal(d.finalNewline, true);
  assert.equal(d.trailingLines, 0);
});

test('détection — tabulations, CRLF, pas de nouvelle ligne finale', () => {
  const d = detect('a\r\n\tb\r\n\t\tc');
  assert.equal(d.style, 'tabs');
  assert.equal(d.eol, 'crlf');
  assert.equal(d.finalNewline, false);
  assert.equal(d.tabLines, 2);
});

test('détection — mélange de styles et de fins de ligne, espaces traînants', () => {
  const d = detect('a\n\tb\r\n    c   \n');
  assert.equal(d.style, 'mixed');
  assert.equal(d.eol, 'mixed');
  assert.equal(d.trailingLines, 1);
});

test('détection — un seul niveau : le pas se déduit du pgcd', () => {
  assert.equal(detect('a\n    b\n').width, 4);
  assert.equal(detect('        a\n').width, 8);
  assert.equal(detect('').style, 'none');
  assert.equal(detect('').empty, true);
});

test('détection — une majorité de 4 l’emporte sur un 2 isolé', () => {
  const d = detect('a\n    b\nc\n    d\ne\n  f\n');
  assert.equal(d.width, 4);
});

/* -------------------------------- pipeline ------------------------------- */

test('process — opération, ménage puis fin de ligne, dans cet ordre', () => {
  const out = process('\ta  \n\t\tb\n', {
    operation: 'tabsToSpaces', width: 4, eol: 'crlf', trim: true, finalNewline: true,
  });
  assert.equal(out, '    a\r\n        b\r\n');
});

test('process — la nouvelle ligne finale prend la fin de ligne dominante', () => {
  assert.equal(process('a\r\nb', { finalNewline: true }), 'a\r\nb\r\n');
  assert.equal(process('a\nb', { finalNewline: true }), 'a\nb\n');
  assert.equal(process('', { finalNewline: true, operation: 'flatten' }), '');
});

test('process — une opération inconnue ne transforme rien', () => {
  assert.equal(process('  a\n', { operation: 'ceci-n-existe-pas' }), '  a\n');
  assert.ok(OPERATIONS.includes('reindent'));
});

/* ----------------------------- entrée hostile ---------------------------- */

test('hostile — une source trop grande est refusée, pas avalée', () => {
  const huge = 'x'.repeat(LIMITS.chars + 1);
  assert.throws(() => guard(huge), IndentError);
  assert.throws(() => process(huge, { operation: 'flatten' }), IndentError);
  // Le message est traduit, pas un identifiant technique brut.
  try { guard(huge); } catch (e) { assert.match(e.message, /caractères/); }
});

test('hostile — trop de lignes est refusé', () => {
  const many = '\n'.repeat(LIMITS.lines + 2);
  assert.throws(() => splitLines(many), IndentError);
});

test('hostile — largeurs absurdes ramenées à une valeur utilisable', () => {
  assert.equal(tabWidth(0), 4);
  assert.equal(tabWidth(-1), 4);
  assert.equal(tabWidth(1e9), 4);
  assert.equal(tabWidth(NaN), 4);
  assert.equal(tabWidth('4'), 4);
  assert.equal(tabWidth(2), 2);
  assert.equal(tabWidth(undefined, 2), 2);
  // Une largeur folle ne peut donc pas faire exploser la sortie.
  assert.equal(process('\ta\n', { operation: 'tabsToSpaces', width: 1e9 }).length, '    a\n'.length);
});

test('hostile — une expansion démesurée est refusée, pas construite', () => {
  // 3 millions de tabulations, largeur 8 : 24 millions de colonnes demandées.
  const bomb = '\t'.repeat(3_000_000);
  assert.throws(() => tabsToSpaces(bomb, { width: 8 }), IndentError);
  assert.throws(() => process(bomb, { operation: 'tabsToSpaces', width: 8 }), IndentError);
  try { tabsToSpaces(bomb, { width: 8 }); } catch (e) { assert.equal(e.key, 'tooBig'); }
});

test('hostile — pollution de prototype : ni la détection ni la conversion ne cèdent', () => {
  const before = Object.prototype.polluted;
  const nasty = '__proto__\n  constructor\n    prototype\n\t__proto__: {"polluted": true}\n';
  const d = detect(nasty);
  process(nasty, { operation: 'reindent', width: 2, target: 4 });
  assert.equal(Object.prototype.polluted, before);
  assert.equal({}.polluted, undefined);
  assert.equal(d.style, 'mixed');
  // Les compteurs de largeur sont sans prototype : `constructor` n'est pas une largeur.
  assert.ok(Number.isInteger(d.width));
});

test('hostile — un texte sans aucune fin de ligne reste une seule ligne', () => {
  const long = 'a'.repeat(500_000);
  const d = detect(long);
  assert.equal(d.lines, 1);
  assert.equal(d.eol, 'none');
  assert.equal(process(long, { operation: 'flatten' }), long);
});

test('hostile — une ligne d’indentation démesurée est traitée sans boucle infinie', () => {
  const src = `${'\t'.repeat(5000)}a\n`;
  const out = tabsToSpaces(src, { width: 8 });
  assert.equal(out, `${' '.repeat(40_000)}a\n`);
  assert.equal(spacesToTabs(out, { width: 8 }), src);
});

test('hostile — entrées non textuelles converties, jamais lancées', () => {
  assert.equal(guard(null), '');
  assert.equal(guard(undefined), '');
  assert.equal(guard(42), '42');
});

/* ------------------------------- catalogue ------------------------------- */

test('l’outil est au catalogue, traduit des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'indent');
  assert.ok(tool, 'indent doit être listé dans TOOLS');
  assert.equal(tool.category, 'text');
  for (const catalog of [EN, FR]) {
    for (const suffix of ['name', 'desc', 'keywords']) {
      assert.ok(catalog[`tool.indent.${suffix}`], `clé tool.indent.${suffix} manquante`);
    }
    for (const op of OPERATIONS) assert.ok(catalog[`ind.op.${op}`], `clé ind.op.${op} manquante`);
    for (const key of ['indentlib.tooLarge', 'indentlib.tooManyLines', 'ind.sample', 'ind.detected']) {
      assert.ok(catalog[key], `clé ${key} manquante`);
    }
  }
});
