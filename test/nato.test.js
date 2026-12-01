/* Alphabet radio OTAN : les tables et les deux sens de conversion.

   L'outil sert à dicter un code au téléphone : une lettre avalée en silence y
   coûte plus cher qu'un refus. D'où l'insistance de ce fichier sur ce qui
   n'est *pas* dans la table — accents, emoji, mots inventés — et sur les
   bornes qui protègent l'onglet d'une entrée hostile. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LETTERS, DIGITS, PUNCT, ACCENTS, SPOKEN, MAX_INPUT, MAX_WORDS,
  toNato, joinTokens, spell, fromNato, caseMatters, countUnsupported, normalizeWord,
} from '../public/js/lib/nato.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const chars = (tokens) => tokens.map((x) => x.char).join('');

test('tables — 26 lettres, 10 chiffres, aucun doublon, tout figé', () => {
  assert.equal(LETTERS.length, 26);
  assert.equal(LETTERS.map((x) => x.char).join(''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  assert.equal(new Set(LETTERS.map((x) => x.word)).size, 26);
  assert.equal(DIGITS.length, 10);
  assert.equal(DIGITS.map((x) => x.char).join(''), '0123456789');

  // Les deux langues sont servies partout où le mot dépend de la langue.
  for (const item of [...DIGITS, ...PUNCT, ...ACCENTS]) {
    for (const lang of ['en', 'fr']) assert.ok(item.word[lang], `${item.char ?? item.mark} en ${lang}`);
  }
  assert.equal(new Set(PUNCT.map((x) => x.char)).size, PUNCT.length, 'ponctuation en double');

  // Figé : une table partagée ne se modifie pas depuis un appelant.
  assert.throws(() => { LETTERS.push({}); }, TypeError);
  assert.equal(Object.isFrozen(LETTERS[0]), true);
});

test('épellation — lettres, chiffres, ponctuation, dans l’ordre', () => {
  const tokens = toNato('AB 12.', { lang: 'en' });
  assert.equal(chars(tokens), 'AB 12.');
  assert.deepEqual(tokens.map((x) => x.kind), ['letter', 'letter', 'punct', 'digit', 'digit', 'punct']);
  assert.deepEqual(tokens.map((x) => x.word), ['Alfa', 'Bravo', 'Space', 'One', 'Two', 'Stop']);
  assert.equal(tokens[0].pron, 'AL-FAH');
  assert.equal(countUnsupported(tokens), 0);
});

test('chiffres — le mot et la prononciation suivent la langue choisie', () => {
  assert.deepEqual(toNato('9', { lang: 'en' })[0].word, 'Nine');
  assert.deepEqual(toNato('9', { lang: 'en' })[0].pron, 'NIN-ER');
  assert.deepEqual(toNato('9', { lang: 'fr' })[0].word, 'Neuf');
  assert.deepEqual(toNato('9', { lang: 'fr' })[0].pron, 'NEUF');
  // Les lettres, elles, ne bougent pas : c'est tout l'intérêt de la table OTAN.
  assert.equal(toNato('a', { lang: 'fr' })[0].word, 'Alfa');
  // Une langue inconnue retombe sur l'anglais plutôt que de rendre `undefined`.
  assert.equal(toNato('9', { lang: 'de' })[0].word, 'Nine');
  assert.equal(toNato('9', { lang: '__proto__' })[0].word, 'Nine');
});

test('accents — signalés à côté de leur lettre de base, jamais avalés', () => {
  const tokens = toNato('éÇ', { lang: 'fr' });
  assert.equal(tokens.length, 2);
  assert.equal(tokens[0].word, 'Echo');
  assert.deepEqual(tokens[0].accents, ['accent aigu']);
  assert.equal(tokens[0].letterCase, 'lower');
  assert.equal(tokens[1].word, 'Charlie');
  assert.deepEqual(tokens[1].accents, ['cédille']);
  assert.equal(tokens[1].letterCase, 'upper');
  // Le nom du diacritique suit la langue de prononciation.
  assert.deepEqual(toNato('é', { lang: 'en' })[0].accents, ['acute accent']);
  // Et il apparaît dans la ligne dictable.
  assert.match(spell('é', { lang: 'fr' }), /accent aigu/);

  // Forme composée (U+00E9) et forme décomposée (e + U+0301) disent la même
  // chose : un accent combinant se rattache à la lettre qui le précède.
  const composed = toNato('é', { lang: 'fr' });
  const decomposed = toNato('é', { lang: 'fr' });
  assert.equal(decomposed.length, 1);
  assert.equal(decomposed[0].word, composed[0].word);
  assert.deepEqual(decomposed[0].accents, composed[0].accents);

  // Un accent qui ne suit aucune lettre n'est pas rattaché en douce.
  const orphan = toNato('́');
  assert.equal(orphan.length, 1);
  assert.equal(orphan[0].kind, 'unknown');
});

test('caractères non couverts — signalés, comptés, et présents dans la sortie', () => {
  const tokens = toNato('a☃字æ', { lang: 'fr' });
  assert.equal(tokens.length, 4);
  assert.deepEqual(tokens.map((x) => x.kind), ['letter', 'unknown', 'unknown', 'unknown']);
  assert.equal(countUnsupported(tokens), 3);
  const line = spell('a☃', { lang: 'fr' });
  assert.match(line, /☃/);
  assert.match(line, /non couvert/);

  // Un emoji hors du plan de base reste un seul jeton : on itère par point de
  // code, pas par unité UTF-16, sinon il ressortirait en deux moitiés.
  const emoji = toNato('🥐');
  assert.equal(emoji.length, 1);
  assert.equal(emoji[0].char, '🥐');

  // Un diacritique hors table rend la lettre incomplète : elle est signalée.
  const exotic = toNato('a҉');
  assert.equal(exotic.length, 1);
  assert.equal(exotic[0].known, false);
  assert.match(joinTokens(exotic, { lang: 'fr' }), /non couvert/);
});

test('casse — indiquée quand elle compte, sur demande, ou jamais', () => {
  assert.equal(caseMatters('Ab'), true);
  assert.equal(caseMatters('AB12'), false);
  assert.equal(caseMatters('ab12'), false);
  assert.equal(caseMatters('Éa'), true, 'la casse se lit aussi sous l’accent');

  const mixed = toNato('Ab', { lang: 'fr' });
  assert.equal(joinTokens(mixed, { lang: 'fr', showCase: 'auto' }), 'MAJUSCULE Alfa minuscule bravo');
  assert.equal(joinTokens(mixed, { lang: 'fr', showCase: 'never' }), 'Alfa bravo');

  const flat = toNato('AB', { lang: 'fr' });
  assert.equal(joinTokens(flat, { lang: 'fr', showCase: 'auto' }), 'Alfa Bravo');
  assert.equal(joinTokens(flat, { lang: 'fr', showCase: 'always' }), 'MAJUSCULE Alfa MAJUSCULE Bravo');
  assert.equal(joinTokens(flat, { lang: 'en', showCase: 'always' }), `${SPOKEN.en.upper} Alfa ${SPOKEN.en.upper} Bravo`);
});

test('séparateur — libre, y compris multi-caractères et retour à la ligne', () => {
  assert.equal(spell('ab', { lang: 'en', sep: ' - ', showCase: 'never' }), 'alfa - bravo');
  assert.equal(spell('AB', { lang: 'en', sep: '\n', showCase: 'never' }), 'Alfa\nBravo');
  assert.equal(spell('', { lang: 'en' }), '');
});

test('relecture — mots, prononciations, variantes et casse dictée', () => {
  assert.equal(fromNato('Alfa Bravo Charlie').text, 'ABC');
  assert.equal(fromNato('alpha juliet x-ray whisky').text, 'AJXW', 'les graphies alternatives passent');
  assert.equal(fromNato('AL-FAH BRAH-VOH').text, 'AB', 'la prononciation aussi');
  assert.equal(fromNato('Zero One Nine').text, '019');
  assert.equal(fromNato('Zéro Sept Neuf').text, '079', 'les chiffres français aussi');
  assert.equal(fromNato('MAJUSCULE Alfa minuscule Bravo').text, 'Ab');
  assert.equal(fromNato('CAPITAL alfa small bravo').text, 'Ab');
  // Un mot de casse en fin de suite ne produit rien plutôt que de planter.
  assert.equal(fromNato('Alfa MAJUSCULE').text, 'A');
});

test('relecture — le plus long libellé gagne, quels que soient les séparateurs', () => {
  assert.equal(fromNato('Point virgule').text, ';');
  assert.equal(fromNato('Point').text, '.');
  assert.equal(fromNato('Tiret bas').text, '_');
  assert.equal(fromNato('Tiret').text, '-');
  assert.equal(fromNato('Point d’exclamation').text, '!');
  assert.equal(fromNato('Alfa, Bravo / Charlie | Delta').text, 'ABCD');
  assert.equal(fromNato('  alfa \n\t bravo  ').text, 'AB');
  assert.equal(fromNato('Alfa - Bravo').text, 'AB', 'le tiret décoratif n’est pas un mot');
});

test('relecture — un mot inconnu est signalé, pas avalé', () => {
  const r = fromNato('Alfa wibble Bravo');
  assert.equal(r.text, 'AB');
  assert.equal(r.unknown, 1);
  assert.deepEqual(r.tokens.map((x) => x.kind), ['letter', 'unknown', 'letter']);
  assert.equal(r.tokens[1].words, 'wibble');
  assert.equal(r.tokens[1].char, null);
  assert.equal(fromNato('').unknown, 0);
  assert.equal(fromNato('').text, '');
});

test('aller-retour — ce qui est épelé se relit à l’identique', () => {
  for (const sample of ['AB12', 'Kx7-9', 'code.42', 'a b c']) {
    const line = spell(sample, { lang: 'en', sep: ' - ', showCase: 'always' });
    assert.equal(fromNato(line).text, sample, `aller-retour de ${sample}`);
  }
});

/* ------------------------- Entrée réputée hostile ------------------------- */

test('hostile — la pollution de prototype reste un mot ordinaire', () => {
  const before = { ...Object.prototype };
  for (const word of ['__proto__', 'constructor', 'prototype', '__proto__ alfa']) {
    const r = fromNato(word);
    assert.ok(r.unknown >= 1, `${word} doit être signalé`);
  }
  fromNato('__proto__ __proto__');
  toNato('__proto__');
  assert.equal({}.polluted, undefined);
  assert.equal(({}).__proto__ === Object.prototype, true);
  assert.deepEqual({ ...Object.prototype }, before);

  // Et une clé piégée dans le texte à épeler n'est qu'une suite de lettres.
  assert.equal(toNato('__proto__').every((x) => x.kind === 'letter' || x.kind === 'punct'), true);
});

test('hostile — la taille est bornée dans les deux sens', () => {
  const long = 'a'.repeat(MAX_INPUT);
  assert.equal(toNato(long).length, MAX_INPUT);
  assert.throws(() => toNato(long + 'a'), /caractères au maximum/);
  assert.throws(() => fromNato(long + 'a'), /caractères au maximum/);
  assert.throws(() => fromNato('a '.repeat(MAX_WORDS + 1)), /Trop de mots/);
});

test('hostile — un volume ordinaire reste instantané, sans récursion', () => {
  const started = Date.now();
  const big = 'Zx9-é☃'.repeat(1500);                       // 9 000 caractères
  const line = spell(big.slice(0, MAX_INPUT), { lang: 'fr', sep: ' ' });
  assert.ok(line.length > 0);
  assert.equal(fromNato('alfa '.repeat(2000)).text.length, 2000);
  assert.ok(Date.now() - started < 4000, 'le traitement doit rester borné en temps');
});

test('hostile — entrées dégénérées : rien ne plante', () => {
  for (const value of [null, undefined, 0, false, ' �', '\r\n\t', '\uD800']) {
    assert.doesNotThrow(() => spell(value, { lang: 'fr' }), `épellation de ${String(value)}`);
    assert.doesNotThrow(() => fromNato(String(value ?? '')), `relecture de ${String(value)}`);
  }
  // Une moitié de paire de substitution ne fait pas plus qu'un jeton inconnu.
  assert.equal(toNato('\uD800')[0].kind, 'unknown');
  assert.equal(normalizeWord('Ééç-—'), 'eec');
});

test('messages d’erreur — traduits comme le reste de la bibliothèque', () => {
  setLang('en');
  assert.throws(() => toNato('a'.repeat(MAX_INPUT + 1)), /characters at most/);
  setLang('fr');
  assert.throws(() => toNato('a'.repeat(MAX_INPUT + 1)), /caractères au maximum/);
});
