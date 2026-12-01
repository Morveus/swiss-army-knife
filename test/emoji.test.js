/* Sélecteur d'emoji : la logique pure, les cas limites et l'entrée hostile.

   Le catalogue réel est chargé une fois en fin de fichier — il vit dans le
   dépôt, donc rien n'est téléchargé ici : `loadEmoji()` importe un module et
   décompresse, exactement comme le navigateur. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_CODEPOINTS, MAX_RECENT, TONE_IDS, EMOJI_META,
  codePoints, fold, loadEmoji, parseCatalog, pushRecent, representations,
  searchEmojis, withTone,
} from '../public/js/lib/emoji.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

/* Un catalogue minuscule, écrit à la main : les tests de logique n'ont pas à
   dépendre de la version d'Unicode du jour. */
const TOY = {
  groups: [
    { id: 'smileys-emotion', en: 'Smileys & Emotion' },
    { id: 'people-body', en: 'People & Body' },
  ],
  emojis: [
    { c: '😀', g: 0, s: 'face-smiling', v: '1.0', n: { en: 'grinning face', fr: 'visage rieur' }, k: { en: 'face|grin|smile', fr: 'rire|sourire|visage' } },
    { c: '😻', g: 0, s: 'cat-face', v: '0.6', n: { en: 'smiling cat with heart-eyes', fr: 'chat qui a des cœurs à la place des yeux' }, k: { en: 'cat|love', fr: 'amour|chat|cœur' } },
    { c: '🐈', g: 0, s: 'animal-cat', v: '1.0', n: { en: 'cat', fr: 'chat' }, k: { en: 'pet', fr: 'animal' } },
    {
      c: '👋', g: 1, s: 'hand-fingers-open', v: '0.6',
      n: { en: 'waving hand', fr: 'signe de la main' },
      k: { en: 'hand|wave', fr: 'coucou|main|salut' },
      t: ['👋🏻', '👋🏼', '👋🏽', '👋🏾', '👋🏿'],
    },
  ],
};

const toy = () => parseCatalog(JSON.stringify(TOY));

/* ----------------------------- Relecture ----------------------------- */

test('parseCatalog — les entrées, les groupes et les teints', () => {
  const db = toy();
  assert.equal(db.emojis.length, 4);
  assert.deepEqual(db.groups.map((g) => g.id), ['smileys-emotion', 'people-body']);
  assert.equal(db.skipped, 0);
  assert.equal(db.truncated, false);

  const wave = db.byChar.get('👋');
  assert.equal(wave.group, 'people-body');
  assert.equal(wave.names.fr, 'signe de la main');
  assert.deepEqual(wave.keywords.fr, ['coucou', 'main', 'salut']);
  assert.equal(wave.tones.length, TONE_IDS.length);
  assert.equal(db.byChar.get('😀').tones, null);
});

test('parseCatalog — un nom manquant dans une langue retombe sur l’autre', () => {
  const db = parseCatalog(JSON.stringify({
    groups: [{ id: 'objects', en: 'Objects' }],
    emojis: [{ c: '🧪', g: 0, n: { en: 'test tube' }, k: {} }],
  }));
  assert.equal(db.emojis[0].names.fr, 'test tube');
  assert.deepEqual(db.emojis[0].keywords.en, []);
});

test('parseCatalog — ce qui est illisible est compté, jamais fatal', () => {
  const db = parseCatalog(JSON.stringify({
    groups: [{ id: 'symbols', en: 'Symbols' }, { id: 'BAD ID', en: 'x' }, { id: '__proto__', en: 'x' }],
    emojis: [
      { c: '❤️', g: 0, n: { en: 'red heart', fr: 'cœur rouge' }, k: { en: '', fr: '' } },
      { c: '❤️', g: 0, n: { en: 'doublon', fr: 'doublon' }, k: {} },   // même caractère
      { c: '', g: 0, n: { en: 'vide', fr: 'vide' }, k: {} },           // sans caractère
      { c: '🙂', g: 9, n: { en: 'hors groupe', fr: 'hors groupe' }, k: {} },
      { c: '🙃', g: 0, n: {}, k: {} },                                 // sans nom
      { c: 'x'.repeat(MAX_CODEPOINTS + 1), g: 0, n: { en: 'long', fr: 'long' }, k: {} },
      null,
      'pas un objet',
    ],
  }));
  assert.deepEqual(db.groups.map((g) => g.id), ['symbols']);
  assert.equal(db.emojis.length, 1);
  assert.equal(db.skipped, 7);
});

test('parseCatalog — un document qui n’en est pas un est refusé proprement', () => {
  assert.throws(() => parseCatalog('['), SyntaxError);
  assert.throws(() => parseCatalog('[]'), /illisible/);
  assert.throws(() => parseCatalog('null'), /illisible/);
  // Ni groupes ni emojis : un catalogue vide, pas une exception.
  const db = parseCatalog('{}');
  assert.deepEqual(db.groups, []);
  assert.deepEqual(db.emojis, []);
});

/* ------------------------------ Hostilité ------------------------------ */

test('entrée hostile — rien n’atteint Object.prototype', () => {
  const hostile = `{
    "__proto__": {"pollue": true},
    "groups": [{"id": "symbols", "en": "Symbols", "__proto__": {"pollue": true}}],
    "emojis": [
      {"c": "☠️", "g": 0, "n": {"en": "skull", "fr": "tête de mort", "__proto__": {"pollue": true}},
       "k": {"en": "death", "fr": "mort"}, "constructor": {"prototype": {"pollue": true}}},
      {"c": "🧨", "g": 0, "n": {"en": "firecracker", "fr": "pétard"}, "k": {"en": "boom", "fr": "boum"},
       "t": ["__proto__", "constructor", "prototype", "x", "y"]}
    ]
  }`;
  const db = parseCatalog(hostile);
  assert.equal({}.pollue, undefined);
  assert.equal(Object.prototype.pollue, undefined);
  assert.equal(db.emojis.length, 2);
  assert.equal(db.byChar.get('☠️').names.fr, 'tête de mort');
  // Les « teints » sont des chaînes quelconques : ils sont pris tels quels,
  // et ne servent qu'à être copiés — jamais à indexer quoi que ce soit.
  assert.equal(withTone(db.byChar.get('🧨'), 0), '__proto__');
  assert.equal({}.pollue, undefined);
});

test('entrée hostile — les volumes et les longueurs sont bornés', () => {
  const many = { groups: [{ id: 'symbols', en: 'S' }], emojis: [] };
  for (let i = 0; i < 30000; i++) many.emojis.push({ c: String.fromCodePoint(0x4E00 + (i % 20000)), g: 0, n: { en: `n${i}`, fr: `n${i}` }, k: {} });
  const db = parseCatalog(JSON.stringify(many));
  assert.equal(db.truncated, true);
  assert.ok(db.emojis.length <= 20000);

  // Un nom démesuré est tronqué, pas rejeté : la recherche reste bornée.
  const big = parseCatalog(JSON.stringify({
    groups: [{ id: 'symbols', en: 'S' }],
    emojis: [{ c: '⚠️', g: 0, n: { en: 'a'.repeat(50000), fr: 'b'.repeat(50000) }, k: { en: 'c|'.repeat(5000), fr: 'd|'.repeat(5000) } }],
  }));
  assert.ok(big.emojis[0].names.en.length <= 400);
  assert.ok(big.emojis[0].keywords.en.length <= 32);
});

test('entrée hostile — une requête absurde ne fait pas boucler la recherche', () => {
  const db = toy();
  assert.deepEqual(searchEmojis(db, { query: 'a'.repeat(100000) }), []);
  assert.deepEqual(searchEmojis(db, { query: 'chat '.repeat(5000) }).map((e) => e.char), ['🐈', '😻']);
  assert.deepEqual(searchEmojis(db, { query: 'chat', group: '__proto__' }), []);
  assert.deepEqual(searchEmojis(null, { query: 'chat' }), []);
  assert.deepEqual(searchEmojis(db, { query: 'chat', limit: -5 }).length, 1);
});

/* ------------------------------ Recherche ------------------------------ */

test('fold — accents, apostrophes et casse ne séparent plus rien', () => {
  assert.equal(fold('CŒUR'), 'coeur');
  assert.equal(fold('cœur'), fold('coeur'));
  assert.equal(fold('Pétard'), 'petard');
  assert.equal(fold('l’œil'), "l'oeil");
});

test('searchEmojis — les deux langues, sans accent, et le classement', () => {
  const db = toy();
  assert.deepEqual(searchEmojis(db, { query: 'chat' }).map((e) => e.char), ['🐈', '😻']);
  assert.deepEqual(searchEmojis(db, { query: 'cat' }).map((e) => e.char), ['🐈', '😻']);
  assert.deepEqual(searchEmojis(db, { query: 'coeur' }).map((e) => e.char), ['😻']);
  assert.deepEqual(searchEmojis(db, { query: 'cœur' }).map((e) => e.char), ['😻']);
  // Conjonctif : les deux termes doivent tomber.
  assert.deepEqual(searchEmojis(db, { query: 'chat amour' }).map((e) => e.char), ['😻']);
  assert.deepEqual(searchEmojis(db, { query: 'chat licorne' }), []);
});

test('searchEmojis — le groupe, la limite, et un emoji collé', () => {
  const db = toy();
  assert.deepEqual(searchEmojis(db, { group: 'people-body' }).map((e) => e.char), ['👋']);
  assert.equal(searchEmojis(db, { query: '', limit: 2 }).length, 2);
  // Coller le caractère répond « celui-ci », même s'il ne s'écrit pas.
  assert.equal(searchEmojis(db, { query: '👋' })[0].char, '👋');
});

/* ------------------------------- Teints ------------------------------- */

test('withTone — le teint demandé, et le repli sur le caractère nu', () => {
  const db = toy();
  const wave = db.byChar.get('👋');
  assert.equal(withTone(wave, 0), '👋🏻');
  assert.equal(withTone(wave, 4), '👋🏿');
  assert.equal(withTone(wave, -1), '👋');
  assert.equal(withTone(wave, 9), '👋');
  assert.equal(withTone(wave, null), '👋');
  assert.equal(withTone(db.byChar.get('😀'), 2), '😀');   // pas de teint : inchangé
  assert.equal(withTone(null, 0), '');
});

/* ---------------------------- Représentations ---------------------------- */

test('representations — un emoji simple', () => {
  const r = representations('😀');
  assert.equal(r.codePoints, 'U+1F600');
  assert.equal(r.html, '&#x1F600;');
  assert.equal(r.htmlDecimal, '&#128512;');
  assert.equal(r.css, '\\1F600');
  assert.equal(r.js, '\\u{1F600}');
  assert.equal(r.utf16, '\\uD83D\\uDE00');
});

test('representations — une séquence ZWJ, et l’espace qu’exige CSS', () => {
  const r = representations('👩‍🌾');
  assert.equal(r.codePoints, 'U+1F469 U+200D U+1F33E');
  assert.equal(r.html, '&#x1F469;&#x200D;&#x1F33E;');
  // Sans l'espace, `\1F469\200D` serait relu par CSS comme un seul point de
  // code : c'est le piège que cette assertion garde fermé.
  assert.equal(r.css, '\\1F469 \\200D \\1F33E');
  assert.equal(r.js, '\\u{1F469}\\u{200D}\\u{1F33E}');
  assert.equal(r.utf16, '\\uD83D\\uDC69\\u200D\\uD83C\\uDF3E');
});

test('representations — le sélecteur de variante n’est pas escamoté', () => {
  assert.equal(representations('❤️').codePoints, 'U+2764 U+FE0F');
  assert.equal(representations('').codePoints, '');
  assert.equal(representations(null).char, '');
});

test('codePoints — la borne tient sur une chaîne démesurée', () => {
  assert.equal(codePoints('😀'.repeat(1000)).length, MAX_CODEPOINTS);
  assert.deepEqual(codePoints('AB'), [65, 66]);
});

/* ------------------------------- Récents ------------------------------- */

test('pushRecent — en tête, sans doublon, et borné', () => {
  assert.deepEqual(pushRecent([], '😀'), ['😀']);
  assert.deepEqual(pushRecent(['😀', '🐈'], '🐈'), ['🐈', '😀']);
  assert.deepEqual(pushRecent(['😀'], '👋'), ['👋', '😀']);

  let list = [];
  for (let i = 0; i < MAX_RECENT + 10; i++) list = pushRecent(list, String.fromCodePoint(0x1F600 + i));
  assert.equal(list.length, MAX_RECENT);
  assert.equal(new Set(list).size, MAX_RECENT);
});

test('pushRecent — ce qui vient du localStorage est réputé quelconque', () => {
  assert.deepEqual(pushRecent(null, '😀'), ['😀']);
  assert.deepEqual(pushRecent('pas une liste', '😀'), ['😀']);
  assert.deepEqual(pushRecent([1, {}, null, '😀', 'x'.repeat(999)], '👋'), ['👋', '😀']);
  assert.deepEqual(pushRecent(['😀'], ''), ['😀']);
  assert.deepEqual(pushRecent(['😀'], { toString: () => '👋' }), ['😀']);
  assert.deepEqual(pushRecent(['😀'], 'x'.repeat(MAX_CODEPOINTS + 1)), ['😀']);
});

/* --------------------------- Le catalogue réel --------------------------- */

test('le catalogue embarqué se charge, et est cohérent', async () => {
  const db = await loadEmoji();
  assert.equal(db, await loadEmoji());                      // une seule décompression
  assert.ok(db.emojis.length > 1500, `seulement ${db.emojis.length} emojis`);
  assert.equal(db.skipped, 0);
  assert.equal(db.truncated, false);
  assert.equal(db.emojis.length, EMOJI_META.entries);
  assert.equal(db.groups.length, EMOJI_META.groups);
  assert.equal(db.emojis.filter((e) => e.tones).length, EMOJI_META.tones);

  // Origine et licence sont citées : c'est ce que l'outil affiche.
  assert.match(EMOJI_META.source, /Unicode/);
  assert.match(EMOJI_META.license, /Unicode-3\.0/);
  assert.match(EMOJI_META.emojiVersion, /^\d+\.\d+$/);

  for (const e of db.emojis) {
    assert.ok(e.names.en && e.names.fr, `nom manquant pour ${e.char}`);
    assert.ok(db.groups.some((g) => g.id === e.group), `groupe inconnu : ${e.group}`);
    if (e.tones) assert.equal(e.tones.length, TONE_IDS.length);
  }
});

test('chaque groupe et chaque teint est traduit des deux côtés', async () => {
  const db = await loadEmoji();
  for (const g of db.groups) {
    assert.ok(EN[`emoji.group.${g.id}`], `emoji.group.${g.id} manquant en anglais`);
    assert.ok(FR[`emoji.group.${g.id}`], `emoji.group.${g.id} manquant en français`);
  }
  for (const id of TONE_IDS) {
    assert.ok(EN[`emoji.tone.${id}`], `emoji.tone.${id} manquant en anglais`);
    assert.ok(FR[`emoji.tone.${id}`], `emoji.tone.${id} manquant en français`);
  }
});

test('la recherche réelle trouve dans les deux langues', async () => {
  const db = await loadEmoji();
  const chars = (q) => searchEmojis(db, { query: q, limit: 12 }).map((e) => e.char);
  assert.ok(chars('licorne').includes('🦄'));
  assert.ok(chars('unicorn').includes('🦄'));
  assert.ok(chars('cœur rouge').includes('❤️'));
  assert.ok(chars('drapeau france').includes('🇫🇷'));
  assert.ok(chars('pouce').some((c) => c === '👍'));
  assert.ok(db.byChar.get('👍').tones, 'le pouce doit proposer un teint');
});
