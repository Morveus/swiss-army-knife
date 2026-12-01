/* Texte ⇄ octets, et points de code Unicode.

   Ce fichier tient trois promesses de l'outil, celles qu'une relecture de diff
   ne vérifie pas :

     - les encodages produisent bien ce que la norme dit, y compris hors du
       plan multilingue de base (emoji, paires de substitution, Latin-1 qui
       refuse ce qu'il ne sait pas porter) ;
     - un octet invalide est *signalé*, jamais remplacé par U+FFFD en silence :
       c'est la différence entre cet outil et un `TextDecoder` ;
     - une entrée hostile (mégaoctet collé, séquence tronquée, substitut isolé,
       clé `__proto__` dans les réglages) refuse proprement au lieu de planter,
       de figer, ou de polluer un prototype.

   Les noms Unicode sont eux aussi vérifiés : la table est vendorisée et
   front-codée, donc un décodeur cassé rendrait des noms faux sans rien casser
   d'autre. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ENCODINGS, BASES, MAX_TEXT, MAX_BYTES,
  encodeText, decodeBytes, formatBytes, parseBytes,
  codePointsOf, graphemesOf, escapesOf, parseEscapes, surrogatePair, loneSurrogateAt,
  isDisplayable, placeholderFor, hexCp,
} from '../public/js/lib/text-bytes.js';
import {
  decodePlane, loadPlane, loadNames, nameOf, labelOf, blockOf, hangulName, isNameless, PLANES,
} from '../public/js/lib/unicode-names.js';
import { setLang } from '../public/js/i18n.js';

// Les messages sont traduits : on épingle la langue plutôt que de dépendre de
// la locale de la machine.
setLang('fr');

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');

/* -------------------------------- Encodage -------------------------------- */

test('encodage — UTF-8 sur les quatre longueurs de séquence', () => {
  assert.equal(hex(encodeText('A', 'utf-8')), '41');
  assert.equal(hex(encodeText('é', 'utf-8')), 'c3 a9');
  assert.equal(hex(encodeText('€', 'utf-8')), 'e2 82 ac');
  // U+1F600, hors du plan multilingue de base : quatre octets, pas trois.
  assert.equal(hex(encodeText('😀', 'utf-8')), 'f0 9f 98 80');
  assert.equal(hex(encodeText('Café 🥐', 'utf-8')), '43 61 66 c3 a9 20 f0 9f a5 90');
});

test('encodage — UTF-16, les deux ordres d’octets, paire de substitution comprise', () => {
  assert.equal(hex(encodeText('A', 'utf-16le')), '41 00');
  assert.equal(hex(encodeText('A', 'utf-16be')), '00 41');
  assert.equal(hex(encodeText('é', 'utf-16be')), '00 e9');
  // U+1F600 = D83D DE00 : l'outil doit montrer la paire, pas un caractère.
  assert.equal(hex(encodeText('😀', 'utf-16be')), 'd8 3d de 00');
  assert.equal(hex(encodeText('😀', 'utf-16le')), '3d d8 00 de');
});

test('encodage — Latin-1 porte 0..255 et refuse le reste, en le nommant', () => {
  assert.equal(hex(encodeText('Café', 'latin-1')), '43 61 66 e9');
  assert.equal(hex(encodeText('ÿ', 'latin-1')), 'ff');
  assert.throws(() => encodeText('€', 'latin-1'), (e) => {
    assert.equal(e.code, 'notInLatin1');
    assert.match(e.message, /U\+20AC/);
    return true;
  });
  assert.throws(() => encodeText('😀', 'latin-1'), /Latin-1/);
});

test('encodage — un encodage inconnu est refusé, pas deviné', () => {
  assert.throws(() => encodeText('a', 'utf-7'), /Encodage inconnu/);
  assert.throws(() => encodeText('a', '../lib/secret.js'), /Encodage inconnu/);
  assert.throws(() => encodeText(42, 'utf-8'), /texte/);
});

/* -------------------------------- Décodage -------------------------------- */

const bytes = (...list) => Uint8Array.from(list);

test('décodage — aller-retour sur les quatre encodages', () => {
  for (const enc of ENCODINGS) {
    const source = enc === 'latin-1' ? 'Café, ça va ?' : 'Café 🥐 — ça va ?';
    const round = decodeBytes(encodeText(source, enc), enc);
    assert.deepEqual(round.issues, [], `${enc} : anomalie inattendue`);
    assert.equal(round.text, source, `${enc} : aller-retour rompu`);
  }
});

test('décodage — UTF-8 invalide est signalé, jamais remplacé par U+FFFD', () => {
  // Un octet de continuation seul.
  const stray = decodeBytes(bytes(0x41, 0x80, 0x42), 'utf-8');
  assert.equal(stray.text, 'AB');
  assert.ok(!stray.text.includes('�'), 'aucun caractère de remplacement ne doit apparaître');
  assert.equal(stray.issues.length, 1);
  assert.equal(stray.issues[0].code, 'strayContinuation');
  assert.equal(stray.issues[0].offset, 1);

  // Séquence tronquée en fin de tampon.
  const cut = decodeBytes(bytes(0x41, 0xf0, 0x9f, 0x98), 'utf-8');
  assert.equal(cut.text, 'A');
  assert.equal(cut.issues[0].code, 'truncated');

  // Octets qui ne commencent jamais rien.
  for (const lead of [0xc0, 0xc1, 0xf5, 0xff]) {
    const r = decodeBytes(bytes(lead, 0x41), 'utf-8');
    assert.equal(r.issues[0].code, 'badLead', `0x${lead.toString(16)} devrait être refusé`);
    assert.equal(r.text, 'A', 'la lecture doit reprendre à l’octet suivant');
  }
});

test('décodage — UTF-8 : surlong, substitut et hors plage sont refusés', () => {
  // C0 AF : « / » surlong, le classique de la traversée de répertoire.
  assert.equal(decodeBytes(bytes(0xc0, 0xaf), 'utf-8').issues[0].code, 'badLead');
  // E0 80 AF : autre forme surlongue, refusée sur la continuation.
  assert.equal(decodeBytes(bytes(0xe0, 0x80, 0xaf), 'utf-8').issues[0].code, 'badContinuation');
  // ED A0 80 : U+D800 encodé en UTF-8, interdit.
  assert.equal(decodeBytes(bytes(0xed, 0xa0, 0x80), 'utf-8').issues[0].code, 'badContinuation');
  // F4 90 80 80 : au-delà de U+10FFFF.
  assert.equal(decodeBytes(bytes(0xf4, 0x90, 0x80, 0x80), 'utf-8').issues[0].code, 'badContinuation');
  // F0 82 82 AC : « € » surlong sur quatre octets.
  assert.equal(decodeBytes(bytes(0xf0, 0x82, 0x82, 0xac), 'utf-8').issues[0].code, 'badContinuation');
});

test('décodage — UTF-16 : longueur impaire et substituts dépareillés', () => {
  const odd = decodeBytes(bytes(0x41, 0x00, 0x42), 'utf-16le');
  assert.equal(odd.text, 'A');
  assert.equal(odd.issues[0].code, 'oddLength');

  const high = decodeBytes(bytes(0x3d, 0xd8, 0x41, 0x00), 'utf-16le');
  assert.equal(high.text, 'A');
  assert.equal(high.issues[0].code, 'unpairedHigh');

  const low = decodeBytes(bytes(0x00, 0xdc, 0x41, 0x00), 'utf-16le');
  assert.equal(low.text, 'A');
  assert.equal(low.issues[0].code, 'unpairedLow');

  // La paire complète, elle, passe sans rien signaler.
  const pair = decodeBytes(bytes(0x3d, 0xd8, 0x00, 0xde), 'utf-16le');
  assert.deepEqual(pair.issues, []);
  assert.equal(pair.text, '😀');
});

test('décodage — Latin-1 ne peut rien refuser : les 256 octets sont des caractères', () => {
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  const r = decodeBytes(all, 'latin-1');
  assert.deepEqual(r.issues, []);
  assert.equal([...r.text].length, 256);
  assert.equal(r.text.codePointAt(255), 0xff);
});

/* ------------------------------- Mise en forme ------------------------------ */

test('mise en forme — bases, séparateur et groupement', () => {
  const b = encodeText('Hé', 'utf-8');                    // 48 C3 A9
  assert.equal(formatBytes(b, { base: 16, upper: true }), '48 C3 A9');
  assert.equal(formatBytes(b, { base: 16, sep: '' }), '48c3a9');
  assert.equal(formatBytes(b, { base: 2 }), '01001000 11000011 10101001');
  assert.equal(formatBytes(b, { base: 10 }), '072 195 169');
  assert.equal(formatBytes(b, { base: 10, pad: false }), '72 195 169');
  assert.equal(formatBytes(b, { base: 8 }), '110 303 251');
  assert.equal(formatBytes(b, { base: 16, group: 2, groupSep: '\n' }), '48 c3\na9');
  assert.equal(formatBytes(new Uint8Array(0), {}), '');
  assert.throws(() => formatBytes(b, { base: 3 }), /Base non gérée/);
});

test('analyse — les séparateurs sont libres, les valeurs fausses signalées', () => {
  assert.equal(hex(parseBytes('43 61 66', 16).bytes), '43 61 66');
  assert.equal(hex(parseBytes('43,61:66', 16).bytes), '43 61 66');
  assert.equal(hex(parseBytes('436166', 16).bytes), '43 61 66');
  assert.equal(hex(parseBytes('0x43 0x61', 16).bytes), '43 61');
  assert.equal(hex(parseBytes('01001000', 2).bytes), '48');
  assert.equal(hex(parseBytes('72 195 169', 10).bytes), '48 c3 a9');

  const bad = parseBytes('43 zz 66', 16);
  assert.equal(hex(bad.bytes), '43 66', 'la valeur fausse ne doit pas produire d’octet');
  assert.equal(bad.issues[0].code, 'badDigits');

  assert.equal(parseBytes('300', 10).issues[0].code, 'byteOutOfRange');
  assert.equal(parseBytes('1234', 10).issues[0].code, 'decimalRun');
  assert.equal(parseBytes('43616', 16).issues[0].code, 'partialByte');
  assert.throws(() => parseBytes('41', 3), /Base non gérée/);
});

test('analyse — aller-retour texte → octets → texte par la mise en forme', () => {
  const source = 'Où est passé le café ? 🥐';
  for (const base of BASES) {
    const encoded = formatBytes(encodeText(source, 'utf-8'), { base, sep: ' ' });
    const back = parseBytes(encoded, base);
    assert.deepEqual(back.issues, [], `base ${base} : anomalie inattendue`);
    assert.equal(decodeBytes(back.bytes, 'utf-8').text, source, `base ${base} : aller-retour rompu`);
  }
});

/* ------------------------------ Points de code ----------------------------- */

test('points de code — paires de substitution et emoji composés', () => {
  const points = codePointsOf('A😀');
  assert.equal(points.length, 2);
  assert.equal(points[1].cp, 0x1f600);
  assert.deepEqual(points[1].units, [0xd83d, 0xde00]);
  assert.deepEqual(surrogatePair(0x1f600), [0xd83d, 0xde00]);
  assert.deepEqual(surrogatePair(0x41), [0x41]);

  // 👩‍👩‍👧 : trois emoji reliés par deux liaisons de largeur nulle — un seul
  // groupe à l'écran, sept points de code en mémoire.
  const family = graphemesOf('👩‍👩‍👧');
  assert.equal(family.length, 1, 'la famille est un seul groupe');
  assert.equal(family[0].points.length, 5);
  assert.equal(family[0].points[1].cp, 0x200d, 'la liaison de largeur nulle doit apparaître');

  // Un drapeau : deux indicateurs régionaux, un seul groupe.
  const flag = graphemesOf('🇫🇷');
  assert.equal(flag.length, 1);
  assert.deepEqual(flag[0].points.map((p) => p.cp), [0x1f1eb, 0x1f1f7]);

  // « é » décomposé : lettre + accent combinant, un seul groupe.
  const decomposed = graphemesOf('é');
  assert.equal(decomposed.length, 1);
  assert.equal(decomposed[0].points.length, 2);
});

test('points de code — les échappements de toutes les formes demandées', () => {
  const a = escapesOf(0x41);
  assert.equal(a.uPlus, 'U+0041');
  assert.equal(a.js, '\\u0041');
  assert.equal(a.htmlHex, '&#x41;');
  assert.equal(a.htmlDec, '&#65;');

  const emoji = escapesOf(0x1f600);
  assert.equal(emoji.uPlus, 'U+1F600');
  assert.equal(emoji.js, '\\uD83D\\uDE00', 'hors BMP, la forme \\u est la paire');
  assert.equal(emoji.jsBrace, '\\u{1F600}');
  assert.equal(emoji.htmlHex, '&#x1F600;');
  assert.equal(emoji.htmlDec, '&#128512;');
  assert.equal(emoji.percent, '%F0%9F%98%80');
  assert.equal(hexCp(0x41), '0041');
});

test('points de code — ce qui ne s’affiche pas reçoit un substitut visible', () => {
  for (const cp of [0x00, 0x0a, 0x1f, 0x7f, 0x200b, 0x202e, 0xfeff, 0xd800]) {
    assert.equal(isDisplayable(cp), false, `U+${cp.toString(16)} ne devrait pas s’afficher tel quel`);
  }
  for (const cp of [0x41, 0xe9, 0x20ac, 0x1f600]) assert.equal(isDisplayable(cp), true);
  assert.equal(placeholderFor(0x0a), '␊');
  assert.equal(placeholderFor(0x00), '□');
});

/* ------------------------------ Échappements ------------------------------ */

test('échappements — chaque forme produite se relit, paire de substitution comprise', () => {
  assert.equal(parseEscapes('\\u0041').text, 'A');
  assert.equal(parseEscapes('\\uD83D\\uDE00').text, '😀', 'la paire doit se recombiner');
  assert.equal(parseEscapes('\\u{1F600}').text, '😀');
  assert.equal(parseEscapes('&#x1F600;').text, '😀');
  assert.equal(parseEscapes('&#128512;').text, '😀');
  assert.equal(parseEscapes('U+1F600').text, '😀');
  assert.equal(parseEscapes('%F0%9F%98%80').text, '😀');
  // Ce qui n'est pas un échappement traverse tel quel.
  assert.equal(parseEscapes('Caf\\u00E9 !').text, 'Café !');
  assert.deepEqual(parseEscapes('Caf\\u00E9 !').issues, []);

  // Aller-retour depuis exactement ce que la table des points de code affiche.
  for (const cp of [0x41, 0xe9, 0x20ac, 0x1f600, 0x10ffff]) {
    const forms = escapesOf(cp);
    for (const form of [forms.js, forms.jsBrace, forms.htmlHex, forms.htmlDec, forms.uPlus, forms.percent]) {
      const back = parseEscapes(form);
      assert.deepEqual(back.issues, [], `${form} : anomalie inattendue`);
      assert.equal(back.text, String.fromCodePoint(cp), `${form} : aller-retour rompu`);
    }
  }
});

test('échappements — le malformé est signalé, jamais laissé passer en silence', () => {
  const lone = parseEscapes('\\uD83D suivi de rien');
  assert.equal(lone.issues[0].code, 'escapeLoneSurrogate');
  assert.equal(loneSurrogateAt(lone.text), -1, 'un substitut isolé ne doit pas entrer dans le résultat');

  assert.equal(parseEscapes('&#xD800;').issues[0].code, 'escapeLoneSurrogate');
  assert.equal(parseEscapes('\\u{110000}').issues[0].code, 'escapeOutOfRange');
  assert.equal(parseEscapes('&#1114112;').issues[0].code, 'escapeOutOfRange');
  assert.equal(parseEscapes('\\u12').issues[0].code, 'badEscape');
  assert.equal(parseEscapes('&#x;').issues[0].code, 'badEscape');
  // Le pourcentage passe par le décodeur UTF-8 strict, avec ses signalements.
  assert.equal(parseEscapes('%C3').issues[0].code, 'truncated');
  assert.equal(parseEscapes('%FF').issues[0].code, 'badLead');
});

test('échappements — une entrée hostile ne fait ni exploser ni ramer l’analyse', () => {
  assert.throws(() => parseEscapes('a'.repeat(MAX_TEXT + 1)), (e) => e.code === 'textTooLong');
  // Vingt mille amorces d'échappement empilées : le motif est borné, il n'y a
  // rien à rebrousser, donc rien qui parte en explosion combinatoire.
  const start = Date.now();
  const stacked = parseEscapes('\\u{'.repeat(20000));
  assert.ok(Array.isArray(stacked.issues));
  assert.ok(Date.now() - start < 4000, 'l’analyse doit rester linéaire');
  assert.equal(parseEscapes('__proto__ \\u0041').text, '__proto__ A');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

/* ------------------------------- Noms Unicode ------------------------------ */

test('noms — le front-codage se relit exactement', () => {
  // Deux entrées consécutives, puis un saut de deux points de code.
  const table = decodePlane('|0LATIN SMALL LETTER A\n|jB\n2|0GREEK SMALL LETTER ALPHA', 0x61);
  assert.equal(table.get(0x61), 'LATIN SMALL LETTER A');
  assert.equal(table.get(0x62), 'LATIN SMALL LETTER B');
  assert.equal(table.get(0x65), 'GREEK SMALL LETTER ALPHA');
  assert.equal(table.size, 3);
});

test('noms — les tables vendorisées rendent les vrais noms de l’UCD', async () => {
  await loadNames([0x41, 0x1f600]);
  assert.equal(nameOf(0x41), 'LATIN CAPITAL LETTER A');
  assert.equal(nameOf(0xe9), 'LATIN SMALL LETTER E WITH ACUTE');
  assert.equal(nameOf(0x20ac), 'EURO SIGN');
  assert.equal(nameOf(0x1f600), 'GRINNING FACE');
  assert.equal(nameOf(0x1f1eb), 'REGIONAL INDICATOR SYMBOL LETTER F');
  assert.equal(nameOf(0x200d), 'ZERO WIDTH JOINER');
  assert.equal(nameOf(0x301), 'COMBINING ACUTE ACCENT');
  // Un code de commande n'a pas de nom : c'est son alias qui fait office.
  assert.equal(nameOf(0x0a), 'LINE FEED');
  assert.equal(nameOf(0x00), 'NULL');
});

test('noms — les plages algorithmiques ne sont pas stockées, elles se calculent', () => {
  assert.equal(nameOf(0x4e00), 'CJK UNIFIED IDEOGRAPH-4E00');
  assert.equal(nameOf(0x20000), 'CJK UNIFIED IDEOGRAPH-20000');
  assert.equal(nameOf(0x17000), 'TANGUT IDEOGRAPH-17000');
  assert.equal(hangulName(0xac00), 'HANGUL SYLLABLE GA');
  assert.equal(hangulName(0xd7a3), 'HANGUL SYLLABLE HIH');
  assert.equal(nameOf(0xac01), 'HANGUL SYLLABLE GAG');
});

test('noms — ce qui n’a pas de nom reçoit une étiquette, jamais une chaîne vide', async () => {
  await loadNames([0x378]);
  assert.equal(nameOf(0xd800), null);
  assert.equal(labelOf(0xd800), '<surrogate-D800>');
  assert.equal(labelOf(0xe000), '<private-use-E000>');
  assert.equal(labelOf(0x378), '<unassigned-0378>');       // trou du bloc grec
  assert.equal(isNameless(0xd800), true);
  assert.equal(isNameless(0x41), false);
  for (const cp of [0x41, 0xd800, 0xe000, 0x378, 0x10ffff]) {
    assert.ok(labelOf(cp).length > 0, `étiquette vide pour U+${cp.toString(16)}`);
  }
});

test('noms — les blocs se trouvent par dichotomie, y compris aux bornes', () => {
  assert.equal(blockOf(0x00), 'Basic Latin');
  assert.equal(blockOf(0x7f), 'Basic Latin');
  assert.equal(blockOf(0x80), 'Latin-1 Supplement');
  assert.equal(blockOf(0x1f600), 'Emoticons');
  assert.equal(blockOf(0x4e00), 'CJK Unified Ideographs');
  assert.equal(blockOf(0x10ffff), 'Supplementary Private Use Area-B');
  assert.equal(blockOf(0x40000), null, 'un plan encore vide n’est dans aucun bloc');
});

test('noms — une plage sans table ne casse rien', async () => {
  // Plan 4 : aucune table n'existe, et il ne doit pas y en avoir une à charger.
  assert.equal(await loadPlane(4), null);
  assert.ok(!PLANES.includes(4));
  assert.equal(nameOf(0x40000), null);
  assert.equal(labelOf(0x40000), '<unassigned-40000>');
});

/* ------------------------------ Entrée hostile ----------------------------- */

test('hostile — les plafonds tiennent, et refusent au lieu de figer', () => {
  const huge = 'a'.repeat(MAX_TEXT + 1);
  assert.throws(() => encodeText(huge, 'utf-8'), (e) => e.code === 'textTooLong');
  assert.throws(() => codePointsOf(huge), (e) => e.code === 'textTooLong');
  assert.throws(() => parseBytes('41 '.repeat(MAX_BYTES), 16), (e) => e.code === 'textTooLong');
  assert.throws(() => decodeBytes(new Uint8Array(MAX_BYTES + 1), 'utf-8'), (e) => e.code === 'bytesTooLong');

  // Juste sous le plafond, en revanche, le travail se fait — et vite.
  const start = Date.now();
  const ok = encodeText('é'.repeat(MAX_TEXT / 2), 'utf-8');
  assert.equal(ok.length, MAX_TEXT);
  assert.ok(Date.now() - start < 4000, 'un texte au plafond ne doit pas immobiliser le fil');
});

test('hostile — un texte JavaScript mal formé est nommé, pas encodé en douce', () => {
  const lone = 'a\uD800b';                       // substitut haut isolé : légal en JS, pas en Unicode
  assert.equal(loneSurrogateAt(lone), 1);
  assert.equal(loneSurrogateAt('a😀b'), -1);
  for (const enc of ENCODINGS) {
    assert.throws(() => encodeText(lone, enc), (e) => e.code === 'loneSurrogateInput',
      `${enc} : le substitut isolé doit être refusé`);
  }
  // `TextEncoder` aurait rendu EF BF BD sans rien dire : c'est exactement ce
  // que l'outil refuse de faire.
  assert.equal(hex(new TextEncoder().encode(lone)), '61 ef bf bd 62');

  // Le décomposeur, lui, doit continuer de fonctionner et le signaler.
  const points = codePointsOf(lone);
  assert.equal(points.length, 3);
  assert.equal(points[1].lone, true);
  assert.equal(graphemesOf(lone).length, 3);
});

test('hostile — rien de ce qui vient de l’entrée ne touche un prototype', () => {
  const nasty = '__proto__ constructor prototype 41';
  const parsed = parseBytes(nasty, 16);
  assert.equal(hex(parsed.bytes), '41');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  // Les noms d'encodage et de base sont validés contre une liste, jamais
  // utilisés tels quels : un chemin de module n'y passe pas.
  assert.throws(() => decodeBytes(bytes(0x41), '__proto__'), /Encodage inconnu/);
  assert.throws(() => parseBytes('41', '__proto__'), /Base non gérée/);
  for (const cp of [-1, 0x110000, NaN, 1.5]) assert.equal(nameOf(cp), null);
});

test('hostile — un tampon d’octets aléatoires ne fait jamais planter le décodeur', () => {
  // Pas de tirage : une suite déterministe qui balaie tous les octets, dans un
  // ordre qui met les têtes de séquence au contact de tout le reste.
  const buf = new Uint8Array(4096);
  for (let i = 0; i < buf.length; i++) buf[i] = (i * 31 + (i >> 5) * 7) & 0xff;
  for (const enc of ENCODINGS) {
    const r = decodeBytes(buf, enc);
    assert.equal(typeof r.text, 'string');
    assert.ok(Array.isArray(r.issues));
    assert.ok(!r.text.includes('�'), `${enc} : aucun caractère de remplacement ne doit être inventé`);
    for (const it of r.issues) {
      assert.ok(it.offset >= 0 && it.offset < buf.length, 'un signalement doit pointer dans le tampon');
      assert.ok(it.message.length > 0);
    }
  }
});
