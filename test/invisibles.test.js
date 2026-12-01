/* Le détecteur de caractères invisibles et d'homoglyphes.

   Ce que ces tests protègent tient en une phrase : un texte qui *paraît*
   anodin doit être décrit tel qu'il est. Chaque famille est donc vérifiée par
   un caractère réel, jamais par un intervalle recopié depuis le code, et le
   nettoyage est vérifié sur ce qu'il rend, pas sur ce qu'il retire.

   La dernière section prend l'entrée pour ce qu'elle est ici : hostile. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  scan, clean, normalize, categoryOf, asciiFor, scriptOf, mixedScriptWords,
  charName, markLabel, hex, presentCategories, severityOf,
  CATEGORIES, FORMS, MAX_CHARS, COMBINING_LIMIT,
} from '../public/js/lib/invisibles.js';
import { CONFUSABLE_ROWS, CONFUSABLES } from '../public/js/lib/confusables.js';

const cp = (ch) => ch.codePointAt(0);

/* ---------------------------------------------------------- classement --- */

test('chaque famille est reconnue sur un caractère réel', () => {
  assert.equal(categoryOf(0x202E), 'bidi');          // RIGHT-TO-LEFT OVERRIDE
  assert.equal(categoryOf(0x2066), 'bidi');          // LEFT-TO-RIGHT ISOLATE
  assert.equal(categoryOf(0x061C), 'bidi');          // ARABIC LETTER MARK
  assert.equal(categoryOf(0xE0041), 'tag');          // TAG LATIN CAPITAL A
  assert.equal(categoryOf(0x200B), 'zeroWidth');     // ZERO WIDTH SPACE
  assert.equal(categoryOf(0xFEFF), 'zeroWidth');     // BOM
  assert.equal(categoryOf(0x00AD), 'zeroWidth');     // SOFT HYPHEN
  assert.equal(categoryOf(0x0000), 'control');       // NULL
  assert.equal(categoryOf(0x001B), 'control');       // ESCAPE
  assert.equal(categoryOf(0x009F), 'control');       // C1
  assert.equal(categoryOf(0xFDD0), 'nonchar');
  assert.equal(categoryOf(0xFFFE), 'nonchar');
  assert.equal(categoryOf(0x1FFFF), 'nonchar');
  assert.equal(categoryOf(0xE000), 'private');
  assert.equal(categoryOf(0xF0000), 'private');
  assert.equal(categoryOf(0x2028), 'separator');
  assert.equal(categoryOf(0x2029), 'separator');
  assert.equal(categoryOf(0x00A0), 'space');         // NO-BREAK SPACE
  assert.equal(categoryOf(0x3000), 'space');         // IDEOGRAPHIC SPACE
  assert.equal(categoryOf(0xFE0F), 'variation');
  assert.equal(categoryOf(0xE0100), 'variation');
  assert.equal(categoryOf(0x0600), 'format');        // ARABIC NUMBER SIGN
  assert.equal(categoryOf(cp('а')), 'confusable');   // cyrillique
});

test('la tabulation et les retours à la ligne restent du texte ordinaire', () => {
  for (const c of [0x09, 0x0A, 0x0D, 0x20, cp('a'), cp('é'), cp('漢'), cp('🙂')]) {
    assert.equal(categoryOf(c), null, `U+${hex(c)} ne devrait rien déclencher`);
  }
});

test('un diacritique n’est signalé qu’une fois la pile trop haute', () => {
  const combining = 0x0301; // COMBINING ACUTE ACCENT
  for (let stack = 0; stack < COMBINING_LIMIT; stack++) {
    assert.equal(categoryOf(combining, stack), null);
  }
  assert.equal(categoryOf(combining, COMBINING_LIMIT), 'combining');
});

test('les familles sont ordonnées de la plus grave à la plus anodine', () => {
  const rank = { danger: 0, warn: 1, notice: 2 };
  const seen = CATEGORIES.map((c) => rank[severityOf(c)]);
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
  assert.equal(severityOf('bidi'), 'danger');
  assert.equal(severityOf('tag'), 'danger');
  assert.equal(severityOf('space'), 'notice');
});

/* -------------------------------------------------------- homoglyphes --- */

test('la table des homoglyphes est cohérente', () => {
  assert.equal(CONFUSABLE_ROWS.length, CONFUSABLES.size, 'un caractère est listé deux fois');
  for (const [ch, ascii, name] of CONFUSABLE_ROWS) {
    assert.equal([...ch].length, 1, `${name} n’est pas un caractère unique`);
    assert.ok(ch.codePointAt(0) > 0x7F, `${name} est déjà de l’ASCII`);
    assert.equal([...ascii].length, 1, `${name} ne se lit pas comme un seul caractère`);
    assert.ok(ascii.codePointAt(0) >= 0x21 && ascii.codePointAt(0) <= 0x7E,
      `${name} se lit comme un caractère non imprimable`);
    assert.ok(/^[A-Z0-9 \-()]+$/.test(name), `nom Unicode douteux : ${name}`);
  }
});

test('les homoglyphes se lisent en ASCII, de table comme par normalisation', () => {
  assert.equal(asciiFor('а'), 'a');   // CYRILLIC SMALL LETTER A
  assert.equal(asciiFor('О'), 'O');   // CYRILLIC CAPITAL LETTER O
  assert.equal(asciiFor('ο'), 'o');   // GREEK SMALL LETTER OMICRON
  assert.equal(asciiFor('–'), '-');   // EN DASH
  assert.equal(asciiFor('Ａ'), 'A');  // pleine largeur, replié par NFKC
  assert.equal(asciiFor('𝐀'), 'A');   // alphabet mathématique
  assert.equal(asciiFor('①'), '1');   // chiffre cerclé
});

test('ce qui n’est pas un déguisement n’est pas signalé', () => {
  assert.equal(asciiFor('a'), null, 'l’ASCII ne se déguise pas en lui-même');
  assert.equal(asciiFor('½'), null, '½ s’écrit 1/2 : une expansion, pas un sosie');
  assert.equal(asciiFor('ﬁ'), null, 'la ligature vaut deux lettres');
  assert.equal(asciiFor('漢'), null);
  assert.equal(asciiFor('é'), null, 'une lettre accentuée n’est pas un « e » déguisé');
});

/* ------------------------------------------------------------ écritures --- */

test('l’écriture d’un caractère, et le mot qui en mélange deux', () => {
  assert.equal(scriptOf('a'), 'Latin');
  assert.equal(scriptOf('а'), 'Cyrillic');
  assert.equal(scriptOf('漢'), 'Han');
  assert.equal(scriptOf('1'), null, 'un chiffre n’appartient à aucune écriture');
  assert.equal(scriptOf(' '), null);

  const mixed = mixedScriptWords('connexion à pаypal.com puis à paypal.com');
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].word, 'pаypal.com');
  assert.deepEqual(mixed[0].scripts, ['Latin', 'Cyrillic']);
});

test('un texte entièrement écrit dans une autre écriture ne mélange rien', () => {
  assert.deepEqual(mixedScriptWords('пароль'), []);
  assert.deepEqual(mixedScriptWords('日本語のテキスト').map((w) => w.word), []);
  assert.deepEqual(mixedScriptWords('déjà vu, straße, ça'), []);
});

test('les mélanges que l’écriture ordinaire impose ne sont pas signalés', () => {
  // Le japonais mêle trois écritures dans un seul mot, le coréen deux :
  // les signaler serait crier au loup sur la moitié du web.
  assert.deepEqual(mixedScriptWords('日本語のテキスト'), []);
  assert.deepEqual(mixedScriptWords('カタカナと漢字'), []);
  assert.deepEqual(mixedScriptWords('한국어漢字'), []);
  assert.deepEqual(mixedScriptWords('iPhone用ケース'), []);
  // Mais une lettre cyrillique dans un mot latin reste un déguisement.
  assert.equal(mixedScriptWords('раypal')[0].word, 'раypal');
  assert.equal(mixedScriptWords('日本語ра')[0].scripts.includes('Cyrillic'), true);
});

test('le nombre de mots mêlés rapportés est borné', () => {
  const found = mixedScriptWords('pаypal '.repeat(500), 7);
  assert.equal(found.length, 7);
});

/* ----------------------------------------------------------------- scan --- */

test('scan — un texte propre ne déclenche rien', () => {
  const r = scan('const total = 42; // déjà vu\ntabulation\tet retour');
  assert.equal(r.tone, 'clean');
  assert.equal(r.flagged, 0);
  assert.deepEqual(presentCategories(r.counts), []);
  assert.deepEqual(r.chars, []);
  assert.deepEqual(r.mixed, []);
  assert.equal(r.segments.length, 1);
  assert.equal(r.segments[0].type, 'text');
});

test('scan — le texte piégé est décrit famille par famille', () => {
  const r = scan('if (admin\u202E) {\u200B }\u00A0pаypal');
  assert.equal(r.counts.bidi, 1);
  assert.equal(r.counts.zeroWidth, 1);
  assert.equal(r.counts.space, 1);
  assert.equal(r.counts.confusable, 1);
  assert.equal(r.flagged, 4);
  assert.equal(r.tone, 'danger', 'le bidi commande le verdict');
  assert.deepEqual(presentCategories(r.counts), ['bidi', 'zeroWidth', 'confusable', 'space']);

  const rtl = r.chars.find((c) => c.cp === 0x202E);
  assert.equal(rtl.name, 'RIGHT-TO-LEFT OVERRIDE');
  assert.equal(rtl.category, 'bidi');
  assert.equal(rtl.count, 1);

  const conf = r.chars.find((c) => c.category === 'confusable');
  assert.equal(conf.ascii, 'a');
  assert.equal(conf.script, 'Cyrillic');
  assert.equal(conf.name, 'CYRILLIC SMALL LETTER A');

  assert.equal(r.mixed.length, 1);
  assert.equal(r.mixed[0].word, 'pаypal');
});

test('scan — les occurrences sont comptées, pas répétées', () => {
  const r = scan('a\u200Bb\u200Bc\u200B');
  assert.equal(r.counts.zeroWidth, 3);
  assert.equal(r.chars.length, 1);
  assert.equal(r.chars[0].count, 3);
  assert.equal(r.chars[0].firstIndex, 1);
});

test('scan — la gravité monte, elle ne descend pas', () => {
  assert.equal(scan('a\u00A0b').tone, 'notice', 'une espace insécable seule reste un signalement doux');
  assert.equal(scan('a\u200Bb').tone, 'warn');
  assert.equal(scan('a\u200B\u202Eb').tone, 'danger');
  assert.equal(scan('pаypal').tone, 'warn', 'le mélange d’écritures suffit à alerter');
  assert.equal(scan('').tone, 'clean');
});

test('scan — les balises Unicode, invisibles partout, sont comptées', () => {
  const hidden = [...'secret'].map((c) => String.fromCodePoint(0xE0000 + c.codePointAt(0))).join('');
  const r = scan(`bonjour${hidden}`);
  assert.equal(r.counts.tag, 6);
  assert.equal(r.tone, 'danger');
  assert.equal(charName(0xE0073), 'TAG s');
});

test('scan — les segments rendent le texte sans jamais rendre le caractère piégé', () => {
  const r = scan('a\u202Eb');
  assert.deepEqual(r.segments.map((s) => s.type), ['text', 'mark', 'text']);
  assert.equal(r.segments[0].text, 'a');
  assert.equal(r.segments[1].label, 'RLO');
  assert.equal(r.segments[1].char, '\u202E');
  assert.equal(r.segments[2].text, 'b');
  // Le texte reconstitué depuis les seuls segments de texte ne contient plus rien d'invisible.
  const plain = r.segments.filter((s) => s.type === 'text').map((s) => s.text).join('');
  assert.equal(plain, 'ab');
});

test('scan — un jeton porte un nom court, jamais le caractère lui-même', () => {
  assert.equal(markLabel(0x200B, 'zeroWidth'), 'ZWSP');
  assert.equal(markLabel(0xFEFF, 'zeroWidth'), 'BOM');
  assert.equal(markLabel(0x2028, 'separator'), 'LS');
  assert.equal(markLabel(0xE0041, 'tag'), 'U+E0041', 'sans nom court, le point de code');
  assert.equal(markLabel(cp('а'), 'confusable'), 'а', 'un homoglyphe se montre : c’est tout son intérêt');
});

test('scan — les diacritiques empilés au-delà du seuil', () => {
  const zalgo = `a${'́'.repeat(10)}`;
  const r = scan(zalgo);
  assert.equal(r.counts.combining, 10 - COMBINING_LIMIT);
  assert.equal(r.tone, 'warn');
  // Un accent normal ne déclenche rien.
  assert.equal(scan('été'.normalize('NFD')).counts.combining, 0);
});

test('scan — un caractère invisible glissé dans la pile ne la remet pas à zéro', () => {
  const sneaky = `a${'́'.repeat(3)}\u200B${'́'.repeat(3)}`;
  assert.equal(scan(sneaky).counts.combining, 3);
});

test('scan — les écritures présentes sont dénombrées', () => {
  const r = scan('hello мир 漢字');
  const byName = Object.fromEntries(r.scripts.map((s) => [s.name, s.count]));
  assert.equal(byName.Latin, 5);
  assert.equal(byName.Cyrillic, 3);
  assert.equal(byName.Han, 2);
});

/* --------------------------------------------------------------- clean --- */

test('clean — l’espace exotique devient une espace, l’homoglyphe sa lettre', () => {
  assert.equal(clean('a\u00A0b', ['space']), 'a b');
  assert.equal(clean('a\u3000b', ['space']), 'a b');
  assert.equal(clean('pаypal', ['confusable']), 'paypal');
  assert.equal(clean('Ｈｅｌｌｏ', ['confusable']), 'Hello');
});

test('clean — tout le reste disparaît sans rien coller', () => {
  assert.equal(clean('a\u200Bb', ['zeroWidth']), 'ab');
  assert.equal(clean('a\u202Eb\u202C', ['bidi']), 'ab');
  assert.equal(clean('a b', ['control']), 'ab');
  assert.equal(clean(`a${'́'.repeat(6)}`, ['combining']), `a${'́'.repeat(COMBINING_LIMIT)}`);
});

test('clean — seules les familles demandées sont touchées', () => {
  const text = 'a\u200B\u00A0pаypal';
  assert.equal(clean(text, ['zeroWidth']), 'a\u00A0pаypal');
  assert.equal(clean(text, []), text);
  assert.equal(clean(text, ['__proto__', 'constructor', 'toString']), text,
    'une famille inventée ne touche à rien');
  assert.equal(clean(text, CATEGORIES), 'a paypal');
});

test('clean — un texte nettoyé de tout ne déclenche plus rien', () => {
  const nasty = 'if (admin\u202E) {\u200B }\u00A0pаypal ';
  const cleaned = clean(nasty, CATEGORIES);
  const after = scan(cleaned);
  assert.equal(after.flagged, 0);
  assert.equal(after.mixed.length, 0);
  assert.equal(after.tone, 'clean');
  assert.equal(cleaned, 'if (admin) { } paypal');
});

/* --------------------------------------------------------- normalisation --- */

test('normalize — les quatre formes, et rien d’autre', () => {
  assert.deepEqual(FORMS, ['NFC', 'NFD', 'NFKC', 'NFKD']);
  assert.equal(normalize('é', 'NFC'), 'é');
  assert.equal(normalize('é', 'NFD'), 'é');
  assert.equal(normalize('ﬁn', 'NFKC'), 'fin');
  assert.equal(normalize('Ｈ', 'NFKD'), 'H');
  for (const bad of ['nfc', 'NFKG', '', null, 'toString', '__proto__']) {
    assert.throws(() => normalize('a', bad), /unknown normalisation form/);
  }
});

/* -------------------------------------------------------- entrée hostile --- */

test('hostile — un collage démesuré est tronqué, et le dit', () => {
  const huge = `${'x'.repeat(MAX_CHARS + 5000)}\u200B`;
  const started = Date.now();
  const r = scan(huge);
  assert.ok(Date.now() - started < 5000, 'le scan doit rester quasi instantané');
  assert.equal(r.truncated, true);
  assert.equal(r.scanned, MAX_CHARS);
  assert.equal(r.counts.zeroWidth, 0, 'ce qui est au-delà de la borne n’est pas examiné');
  assert.equal(scan('x'.repeat(10)).truncated, false);
});

test('hostile — la mise en évidence est bornée, les compteurs ne le sont pas', () => {
  const r = scan('\u200B'.repeat(100), { maxMarks: 10 });
  assert.equal(r.counts.zeroWidth, 100);
  assert.equal(r.markTruncated, true);
  assert.equal(r.segments.filter((s) => s.type === 'mark').length, 10);
});

test('hostile — rien de ce qui vient du texte n’atteint un prototype', () => {
  const r = scan('__proto__ constructor prototype toString valueOf\u200B');
  assert.equal(Object.getPrototypeOf(r.counts), null, 'les compteurs n’ont pas de prototype');
  assert.equal(r.counts.zeroWidth, 1);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  // Un nom de famille emprunté à Object.prototype ne doit pas passer pour une famille.
  assert.equal(CATEGORIES.includes('toString'), false);
  assert.equal(clean('a\u200Bb', ['hasOwnProperty']), 'a\u200Bb');
});

test('hostile — une paire de substitution isolée ne fait pas tomber le scan', () => {
  for (const broken of ['a\uD800b', '\uDC00', 'a\uD83Db', '😀\uD800']) {
    const r = scan(broken);
    assert.equal(typeof r.tone, 'string');
    assert.ok(Number.isInteger(r.flagged));
    assert.doesNotThrow(() => clean(broken, CATEGORIES));
  }
});

test('hostile — ce qui n’est pas une chaîne est traité comme telle, sans exploser', () => {
  for (const value of [null, undefined, 42, {}, []]) {
    assert.doesNotThrow(() => scan(value));
    assert.doesNotThrow(() => clean(value, CATEGORIES));
    assert.doesNotThrow(() => normalize(value, 'NFC'));
  }
  assert.equal(scan(null).scanned, 0);
});

test('hostile — un texte tout entier fait d’invisibles reste descriptible', () => {
  const wall = '\u200B\u202E\u00AD\uFEFF\u2060'.repeat(2000);
  const r = scan(wall);
  assert.equal(r.flagged, 10000);
  assert.equal(r.tone, 'danger');
  assert.equal(r.chars.length, 5);
  assert.equal(clean(wall, CATEGORIES), '');
});
