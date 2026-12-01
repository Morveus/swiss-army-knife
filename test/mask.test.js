/* Partial masking: the pure functions of `lib/mask.js`, their edge cases, and
   what happens when the input is not friendly. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { maskValue, maskBatch, maskOptions, SEPARATORS, FILLERS, MAX_CHARS, MAX_LINES } from '../public/js/lib/mask.js';
import { TOOLS, byId, search } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

test('masquage — les extrémités restent, le milieu part', () => {
  const r = maskValue('sk-live-1234567890abcdef', { keepStart: 4, keepEnd: 4 });
  assert.equal(r.masked, 'sk-l' + '•'.repeat(16) + 'cdef');
  assert.equal(r.masked.length, 'sk-live-1234567890abcdef'.length);
  assert.equal(r.kept, 8);
  assert.equal(r.hidden, 16);
  assert.equal(r.fullyMasked, false);
});

test('masquage — le caractère de remplissage se choisit, et se réduit à un', () => {
  assert.equal(maskValue('abcdefghij', { keepStart: 2, keepEnd: 2, fill: '*' }).masked, 'ab******ij');
  // Plusieurs caractères collés : seul le premier point de code est retenu.
  assert.equal(maskValue('abcdefghij', { keepStart: 2, keepEnd: 2, fill: 'xy' }).masked, 'abxxxxxxij');
  // Un remplissage vide ou absurde retombe sur le défaut.
  assert.equal(maskValue('abcdefghij', { keepStart: 2, keepEnd: 2, fill: '' }).masked, 'ab••••••ij');
  assert.equal(maskValue('abcdefghij', { keepStart: 2, keepEnd: 2, fill: 42 }).masked, 'ab••••••ij');
});

test('masquage — les séparateurs peuvent rester en place, sans compter comme gardés', () => {
  const r = maskValue('AKIA-1234-5678-ABCD', { keepStart: 4, keepEnd: 4, keepSeparators: true });
  assert.equal(r.masked, 'AKIA-••••-••••-ABCD');
  // Sans l'option, les tirets sont du texte comme le reste.
  assert.equal(
    maskValue('AKIA-1234-5678-ABCD', { keepStart: 4, keepEnd: 4 }).masked,
    'AKIA' + '•'.repeat(11) + 'ABCD',
  );
  // Chaque séparateur annoncé est bien reconnu.
  for (const sep of SEPARATORS) {
    assert.equal(maskValue(`ab${sep}cd`, { keepStart: 1, keepEnd: 1, keepSeparators: true }).masked, `a•${sep}•d`);
  }
});

test('masquage — la longueur d’origine peut ne pas être conservée', () => {
  const r = maskValue('sk-live-1234567890abcdef', { keepStart: 4, keepEnd: 4, preserveLength: false, fixedLength: 6 });
  assert.equal(r.masked, 'sk-l••••••cdef');
  // Le milieu s’effondre d’un bloc, séparateurs compris.
  assert.equal(
    maskValue('AKIA-1234-5678-ABCD', { keepStart: 4, keepEnd: 4, keepSeparators: true, preserveLength: false, fixedLength: 3 }).masked,
    'AKIA-•••-ABCD',
  );
});

test('masquage — une chaîne trop courte est masquée en entier, jamais montrée', () => {
  const r = maskValue('short', { keepStart: 4, keepEnd: 4 });
  assert.equal(r.masked, '•••••');
  assert.equal(r.kept, 0);
  assert.equal(r.fullyMasked, true);

  // Exactement à la limite : garder 4+4 sur 8 caractères ne cacherait rien.
  const tight = maskValue('abcdefgh', { keepStart: 4, keepEnd: 4 });
  assert.equal(tight.masked, '••••••••');
  assert.equal(tight.fullyMasked, true);

  // Un caractère de plus, et le masquage redevient partiel.
  const loose = maskValue('abcdefghi', { keepStart: 4, keepEnd: 4 });
  assert.equal(loose.masked, 'abcd•fghi');
  assert.equal(loose.fullyMasked, false);
});

test('masquage — chaîne vide, valeurs non textuelles, tout-séparateurs', () => {
  assert.equal(maskValue('', {}).masked, '');
  assert.equal(maskValue(null, {}).masked, '');
  assert.equal(maskValue(undefined, {}).masked, '');
  assert.equal(maskValue(1234567890123, { keepStart: 2, keepEnd: 2 }).masked, '12•••••••••23');
  // Rien à masquer : la valeur ressort telle quelle, sans prétendre le contraire.
  const seps = maskValue('---', { keepSeparators: true });
  assert.equal(seps.masked, '---');
  assert.equal(seps.hidden, 0);
  assert.equal(seps.fullyMasked, false);
});

test('masquage — ne garder aucune extrémité masque tout', () => {
  assert.equal(maskValue('abcdef', { keepStart: 0, keepEnd: 0 }).masked, '••••••');
  assert.equal(maskValue('abcdef', { keepStart: 0, keepEnd: 0 }).fullyMasked, false);
});

test('masquage — les points de code hors BMP ne sont pas coupés en deux', () => {
  const r = maskValue('🙂🙂🙂🙂🙂🙂', { keepStart: 1, keepEnd: 1 });
  assert.equal(r.masked, '🙂••••🙂');
  assert.equal(Array.from(r.masked).length, 6);
  // Un émoji comme remplissage reste un seul point de code.
  assert.equal(maskValue('abcdef', { keepStart: 1, keepEnd: 1, fill: '🙈' }).masked, 'a🙈🙈🙈🙈f');
});

test('options — bornées, jamais reprises telles quelles', () => {
  const o = maskOptions({ keepStart: 1e9, keepEnd: -5, fixedLength: 0, fill: '', preserveLength: 'oui' });
  assert.equal(o.keepStart, 64);
  assert.equal(o.keepEnd, 0);
  assert.equal(o.fixedLength, 1);
  assert.equal(o.fill, FILLERS[0]);
  assert.equal(o.preserveLength, true);
  assert.equal(o.keepSeparators, false);
  // Sans option du tout, des valeurs par défaut utilisables.
  assert.deepEqual(maskOptions(), { keepStart: 4, keepEnd: 4, fill: '•', preserveLength: true, fixedLength: 8, keepSeparators: false });
  // Un keepStart démesuré ne fait pas exploser le rendu : tout est masqué.
  assert.equal(maskValue('abcdefghij', { keepStart: 1e9 }).masked, '••••••••••');
});

test('lot — une valeur par ligne, les lignes vides passent telles quelles', () => {
  const r = maskBatch('sk-live-1234567890abcdef\n\nshort\nAKIA-1234-5678-ABCD', { keepStart: 4, keepEnd: 4, keepSeparators: true });
  assert.equal(r.count, 3);
  assert.equal(r.fullyMasked, 1);
  assert.deepEqual(r.output.split('\n'), [
    // Les deux tirets restent en place, et ne comptent pas dans les 4 gardés.
    'sk-li••-••••••••••••cdef',
    '',
    '•••••',
    'AKIA-••••-••••-ABCD',
  ]);
  assert.equal(r.lines.length, 4);
  assert.equal(r.lines[1].blank, true);
  assert.equal(r.lines[2].fullyMasked, true);
});

test('lot — les fins de ligne Windows ne laissent pas de \\r derrière elles', () => {
  const r = maskBatch('abcdefghij\r\nklmnopqrst\r\n', { keepStart: 2, keepEnd: 2 });
  assert.equal(r.count, 2);
  assert.equal(r.output, 'ab••••••ij\nkl••••••st\n');
});

test('lot — entrée hostile : volume borné, refus propre, pas de pollution de prototype', () => {
  // Un collage démesuré est refusé au lieu de figer l'onglet.
  assert.throws(() => maskBatch('a'.repeat(MAX_CHARS + 1), {}), /caractères au maximum/);
  assert.throws(() => maskBatch('a\n'.repeat(MAX_LINES + 1), {}), /Trop de lignes/);
  // Juste en dessous des limites, ça passe encore.
  assert.equal(maskBatch('a'.repeat(MAX_CHARS), { keepStart: 0, keepEnd: 0 }).count, 1);

  // Des options venues d'un JSON hostile : rien n'atteint Object.prototype, et
  // rien n'échappe au bornage.
  const hostile = JSON.parse('{"__proto__":{"polluted":true},"keepStart":"1e9","fill":{"toString":"nope"},"fixedLength":"NaN"}');
  const o = maskOptions(hostile);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(o.keepStart, 64);
  assert.equal(o.fill, FILLERS[0]);
  assert.equal(o.fixedLength, 8);
  assert.equal(maskValue('abcdefghij', hostile).masked, '••••••••••');

  // Une entrée non textuelle ne fait pas tomber le lot.
  assert.equal(maskBatch(null, {}).count, 0);
  assert.equal(maskBatch(undefined, {}).output, '');
});

test('catalogue — l’outil est déclaré et traduit des deux côtés', () => {
  const tool = byId('mask');
  assert.ok(tool, 'l’outil manque au registre');
  assert.equal(tool.category, 'text');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const key of ['tool.mask.name', 'tool.mask.desc', 'tool.mask.keywords', 'mask.warnTitle', 'mask.warnBody', 'mask.note']) {
    assert.ok(EN[key], `${key} manque en anglais`);
    assert.ok(FR[key], `${key} manque en français`);
  }
  // L'avertissement dit bien qu'un secret montré est un secret à renouveler.
  assert.match(FR['mask.warnTitle'], /renouveler/);
  assert.match(EN['mask.warnTitle'], /renew/);
  assert.ok(search('masquer').some((x) => x.id === 'mask'));
  assert.ok(search('redact').some((x) => x.id === 'mask'));
});

test('le module de l’outil ne persiste pas ce qui est saisi', async () => {
  const src = await import('node:fs/promises').then((fs) => fs.readFile(new URL('../public/js/tools/mask.js', import.meta.url), 'utf8'));
  // L'état persisté ne contient que des réglages : aucune clé `input`.
  assert.match(src, /store\('tool\.mask'/);
  assert.doesNotMatch(src, /s\.input\s*=/, 'la valeur saisie ne doit jamais partir dans le localStorage');
  assert.doesNotMatch(src, /location\.hash|history\.(replace|push)State|document\.title/, 'aucune fuite par l’URL ni par le titre');
  assert.doesNotMatch(src, /console\.log/);
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML/);
});
