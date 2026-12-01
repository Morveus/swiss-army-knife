/* Les mots d'ambiance.

   La propriété qui compte : sur une soirée, un mot ne revient pas avant que la
   réserve soit vide. C'est ce que ces tests épuisent, littéralement. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CATEGORIES, LEVELS, wordsFor, pairsFor, parseCustom,
  createPool, drawWord, passWord, remaining,
  MAX_CUSTOM, MAX_WORD, DEFAULT_ROUND,
} from '../public/js/lib/partywords.js';
import { seededRand } from '../public/js/lib/prng.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

test('les listes sont embarquées, complètes et dans les deux langues', () => {
  for (const lang of ['fr', 'en']) {
    const all = wordsFor({ lang });
    assert.equal(all.length, CATEGORIES.length * LEVELS.length * 8,
      `${lang} : chaque catégorie doit porter huit mots par difficulté`);
    for (const entry of all) {
      assert.ok(typeof entry.word === 'string' && entry.word.trim().length > 0);
      assert.ok(CATEGORIES.includes(entry.category));
      assert.ok(LEVELS.includes(entry.level));
    }
    // Aucun doublon dans une même langue : un mot vu deux fois est un mot perdu.
    const words = all.map((e) => e.word.toLowerCase());
    assert.equal(new Set(words).size, words.length, `${lang} : doublon dans les listes`);
  }
});

test('wordsFor — le filtre par catégorie et par difficulté', () => {
  const objects = wordsFor({ lang: 'fr', categories: ['objects'] });
  assert.equal(objects.length, 24);
  assert.ok(objects.every((e) => e.category === 'objects'));

  const easy = wordsFor({ lang: 'fr', levels: [1] });
  assert.equal(easy.length, CATEGORIES.length * 8);
  assert.ok(easy.every((e) => e.level === 1));

  // Un filtre vide ou farfelu vaut « tout », plutôt que « rien ».
  assert.equal(wordsFor({ lang: 'fr', categories: [] }).length, wordsFor({ lang: 'fr' }).length);
  assert.equal(wordsFor({ lang: 'fr', categories: ['__proto__'] }).length, wordsFor({ lang: 'fr' }).length);
  assert.equal(wordsFor({ lang: 'fr', levels: [9] }).length, wordsFor({ lang: 'fr' }).length);
  // Une langue inconnue retombe sur le français plutôt que sur rien.
  assert.equal(wordsFor({ lang: 'xx' }).length, wordsFor({ lang: 'fr' }).length);
});

test('les couples d’Undercover sont des couples, distincts et traduits', () => {
  for (const lang of ['fr', 'en']) {
    const pairs = pairsFor(lang);
    assert.ok(pairs.length >= 20, `${lang} : trop peu de couples`);
    for (const [a, b] of pairs) {
      assert.ok(a && b, `${lang} : couple incomplet`);
      assert.notEqual(a, b, `${lang} : « ${a} » couplé avec lui-même`);
    }
    const flat = pairs.map(([a]) => a);
    assert.equal(new Set(flat).size, flat.length, `${lang} : mot commun répété`);
  }
  assert.equal(pairsFor('xx').length, pairsFor('fr').length);
});

test('createPool et drawWord — aucun mot ne revient avant l’épuisement', () => {
  const entries = wordsFor({ lang: 'fr', categories: ['objects', 'jobs'] });
  let pool = createPool(entries, seededRand('réserve'));
  assert.equal(remaining(pool), entries.length);
  assert.equal(pool.size, entries.length);

  const seen = new Set();
  for (let i = entries.length; i > 0; i--) {
    assert.equal(remaining(pool), i, 'la réserve doit décroître d’un à chaque tirage');
    const step = drawWord(pool);
    assert.ok(!seen.has(step.entry.word), `« ${step.entry.word} » est ressorti avant l’épuisement`);
    seen.add(step.entry.word);
    pool = step.pool;
  }
  assert.equal(remaining(pool), 0);
  assert.equal(seen.size, entries.length, 'tous les mots doivent être sortis');
  assert.throws(() => drawWord(pool), /réserve est vide/);
});

test('la réserve est bien mélangée, pas rendue dans l’ordre du catalogue', () => {
  const entries = wordsFor({ lang: 'fr' });
  const pool = createPool(entries, seededRand('mélange'));
  assert.notDeepEqual(pool.queue.map((e) => e.word), entries.map((e) => e.word));
  assert.deepEqual(pool.queue.map((e) => e.word).sort(), entries.map((e) => e.word).sort());
  // Et deux soirées ne suivent pas le même ordre.
  assert.notDeepEqual(
    createPool(entries, seededRand('a')).queue.map((e) => e.word),
    createPool(entries, seededRand('b')).queue.map((e) => e.word),
  );
});

test('passWord — un mot passé repart au fond, il n’est pas perdu', () => {
  let pool = createPool(wordsFor({ lang: 'fr', categories: ['objects'], levels: [1] }), seededRand('passe'));
  const before = remaining(pool);
  const step = drawWord(pool);
  pool = passWord(step.pool, step.entry);
  assert.equal(remaining(pool), before, 'le mot passé revient dans la réserve');
  assert.equal(pool.queue[pool.queue.length - 1].word, step.entry.word, 'et au fond, pas devant');
});

test('parseCustom — une liste collée est bornée et sans lignes vides', () => {
  const custom = parseCustom('  mot un  \n\n\nmot deux\n   \nmot trois');
  assert.deepEqual(custom.map((e) => e.word), ['mot un', 'mot deux', 'mot trois']);
  assert.ok(custom.every((e) => e.category === 'custom'));
  assert.equal(parseCustom('x'.repeat(500))[0].word.length, MAX_WORD);
  assert.equal(parseCustom(Array.from({ length: 5000 }, (_, i) => `m${i}`).join('\n')).length, MAX_CUSTOM);
  assert.deepEqual(parseCustom(null), []);
  assert.deepEqual(parseCustom(42), []);
});

test('la durée de tour par défaut est celle annoncée', () => {
  assert.equal(DEFAULT_ROUND, 30);
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'party-words');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.party-words.${suffix}`]);
    assert.ok(FR[`tool.party-words.${suffix}`]);
  }
  for (const cat of [...CATEGORIES, 'custom']) assert.ok(FR[`pw.cat.${cat}`] && EN[`pw.cat.${cat}`], `pw.cat.${cat}`);
  for (const level of LEVELS) assert.ok(FR[`pw.level.${level}`] && EN[`pw.level.${level}`]);
});
