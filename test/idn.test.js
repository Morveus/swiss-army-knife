/* Punycode et noms de domaine internationalisés : les vecteurs de la RFC 3492
   dans les deux sens, la conversion étiquette par étiquette, la détection des
   noms trompeurs — et l'entrée hostile, qui doit être refusée proprement
   plutôt que survécue. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  punyEncode, punyDecode, labelToAscii, labelToUnicode, splitLabels,
  analyzeDomain, rankedFindings, scriptOf, confusableOf, codePointLabel,
  ACE_PREFIX, MAX_INPUT, MAX_LABELS, MAX_LABEL, SCRIPTS, CONFUSABLE_COUNT,
} from '../public/js/lib/idn.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';

/* Les vecteurs de la section 7.1 de la RFC 3492, encodé ↔ décodé. */
const RFC_VECTORS = [
  ['egbpdaj6bu4bxfgehfvwxn', 'ليهمابتكلموشعربي؟'],
  ['ihqwcrb4cv8a8dqg056pqjye', '他们为什么不说中文'],
  ['ihqwctvzc91f659drss3x8bo0yb', '他們爲什麽不說中文'],
  ['Proprostnemluvesky-uyb24dma41a', 'Pročprostěnemluvíčesky'],
  ['4dbcagdahymbxekheh6e0a7fei0b', 'למההםפשוטלאמדבריםעברית'],
  ['i1baa7eci9glrd9b2ae1bj0hfcgg6iyaf8o0a1dig0cd', 'यहलोगहिन्दीक्योंनहींबोलसकतेहैं'],
  ['bcher-kva', 'bücher'],
  ['3B-ww4c5e180e575a65lsy2b', '3年B組金八先生'],
  ['-> $1.00 <--', '-> $1.00 <-'],
];

/* --------------------------------- RFC 3492 --------------------------------- */

test('punycode — décodage des vecteurs de la RFC 3492', () => {
  for (const [encoded, decoded] of RFC_VECTORS) {
    assert.equal(punyDecode(encoded), decoded, `décodage de ${encoded}`);
  }
});

test('punycode — encodage des vecteurs de la RFC 3492', () => {
  for (const [encoded, decoded] of RFC_VECTORS) {
    /* La RFC encode en minuscules ; seuls deux vecteurs portent des
       majuscules, qui sont des caractères de base recopiés tels quels. */
    assert.equal(punyEncode(decoded), encoded, `encodage de ${decoded}`);
  }
});

test('punycode — l’aller-retour est fidèle', () => {
  for (const word of ['münchen', 'bücher', 'café', '日本語', 'ελληνικά', 'россия', 'ñandú', '😀']) {
    assert.equal(punyDecode(punyEncode(word)), word, word);
  }
});

test('punycode — un encodage invalide rend null, jamais une exception', () => {
  for (const bad of ['', '!!!', 'a-!', 'bcher-kv?', 'é', '-'.repeat(80), null, undefined]) {
    assert.equal(punyDecode(bad), null, JSON.stringify(bad));
  }
});

test('punycode — un demi-codet isolé est refusé à l’encodage', () => {
  assert.equal(punyEncode('\ud800'), null);
  assert.equal(punyEncode('a\udfffb'), null);
  assert.equal(punyEncode(''), null);
});

test('punycode — un encodage tronqué ne boucle pas', () => {
  /* Chaque tour de la boucle externe consomme au moins un caractère : une
     entrée tronquée s’arrête et rend null. */
  const full = 'bcher-kva';
  for (let i = 1; i < full.length; i += 1) {
    const cut = full.slice(0, i);
    const out = punyDecode(cut);
    assert.ok(out === null || typeof out === 'string', cut);
  }
});

/* -------------------------------- Étiquettes -------------------------------- */

test('étiquette — ASCII vers ASCII, en minuscules', () => {
  assert.deepEqual(labelToAscii('Example'), { ok: true, value: 'example', reason: null });
});

test('étiquette — Unicode vers punycode préfixé', () => {
  assert.equal(labelToAscii('münchen').value, 'xn--mnchen-3ya');
  assert.equal(labelToAscii('münchen').value.startsWith(ACE_PREFIX), true);
});

test('étiquette — punycode vers Unicode, et le reste inchangé', () => {
  assert.equal(labelToUnicode('xn--mnchen-3ya').value, 'münchen');
  assert.equal(labelToUnicode('xn--mnchen-3ya').decoded, true);
  assert.equal(labelToUnicode('example').value, 'example');
  assert.equal(labelToUnicode('example').decoded, false);
});

test('étiquette — un « xn-- » qui n’est pas du punycode est signalé', () => {
  const r = labelToUnicode('xn--!!!');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'badPunycode');
  assert.equal(r.value, 'xn--!!!', 'la valeur brute est conservée pour l’affichage');
});

test('étiquette — au-delà de 63 octets, le DNS refuse', () => {
  const long = 'a'.repeat(MAX_LABEL + 1);
  assert.equal(labelToAscii(long).ok, false);
  assert.equal(labelToAscii(long).reason, 'labelTooLong');
  assert.equal(labelToAscii('a'.repeat(MAX_LABEL)).ok, true);
});

test('étiquettes — les quatre points Unicode séparent aussi', () => {
  assert.deepEqual(splitLabels('a。b．c｡d.e'), ['a', 'b', 'c', 'd', 'e']);
});

/* --------------------------------- Écritures --------------------------------- */

test('écriture — chaque point de code tombe dans la bonne', () => {
  assert.equal(scriptOf('a'.codePointAt(0)), 'latin');
  assert.equal(scriptOf('é'.codePointAt(0)), 'latin');
  assert.equal(scriptOf('а'.codePointAt(0)), 'cyrillic');
  assert.equal(scriptOf('ο'.codePointAt(0)), 'greek');
  assert.equal(scriptOf('日'.codePointAt(0)), 'han');
  assert.equal(scriptOf('한'.codePointAt(0)), 'hangul');
  assert.equal(scriptOf('7'.codePointAt(0)), 'common');
  assert.equal(scriptOf('-'.codePointAt(0)), 'common');
  assert.equal(scriptOf(0x1f600), 'unknown');
  assert.equal(scriptOf(-1), 'unknown');
  assert.equal(scriptOf(NaN), 'unknown');
});

test('sosies — la table est non vide et ne rend que de l’ASCII', () => {
  assert.ok(CONFUSABLE_COUNT > 40, `${CONFUSABLE_COUNT} sosies`);
  assert.equal(confusableOf('а'), 'a');
  assert.equal(confusableOf('ο'), 'o');
  assert.equal(confusableOf('a'), null);
});

test('point de code — la notation U+XXXX', () => {
  assert.equal(codePointLabel(0xe9), 'U+00E9');
  assert.equal(codePointLabel(0x1f600), 'U+1F600');
});

/* ---------------------------------- Analyse ---------------------------------- */

const kinds = (result) => [...new Set(result.findings.map((f) => f.kind))];

test('analyse — un nom ASCII ordinaire ne déclenche rien', () => {
  const r = analyzeDomain('example.com');
  assert.equal(r.risk, 'safe');
  assert.equal(r.ascii, 'example.com');
  assert.equal(r.unicode, 'example.com');
  assert.deepEqual(r.findings, []);
  assert.equal(r.mixed, false);
});

test('analyse — les deux formes d’un nom internationalisé légitime', () => {
  const r = analyzeDomain('münchen.de');
  assert.equal(r.ascii, 'xn--mnchen-3ya.de');
  assert.equal(r.unicode, 'münchen.de');
  assert.equal(r.risk, 'info', 'international, mais pas trompeur');
  assert.deepEqual(kinds(r), ['nonAscii']);
});

test('analyse — le punycode en entrée donne le même résultat que l’Unicode', () => {
  const a = analyzeDomain('xn--mnchen-3ya.de');
  const b = analyzeDomain('münchen.de');
  assert.equal(a.ascii, b.ascii);
  assert.equal(a.unicode, b.unicode);
  assert.equal(a.labels[0].wasPunycode, true);
  assert.equal(b.labels[0].wasPunycode, false);
});

test('analyse — un nom non latin dont l’extension est ASCII ne mélange rien', () => {
  const r = analyzeDomain('日本.jp');
  assert.equal(r.mixed, false, 'l’extension ASCII ne compte pas comme un mélange');
  assert.equal(r.risk, 'info');
  assert.equal(r.ascii, 'xn--wgv71a.jp');
});

test('analyse — le mélange d’écritures dans une étiquette est un danger', () => {
  const r = analyzeDomain('pаypal.com');   // le « а » est cyrillique
  assert.equal(r.risk, 'danger');
  assert.ok(kinds(r).includes('mixedScript'));
  assert.ok(kinds(r).includes('confusable'));
  assert.deepEqual(r.labels[0].scripts, ['latin', 'cyrillic']);
  assert.equal(r.ascii, 'xn--pypal-4ve.com');
});

test('analyse — le mélange réparti sur deux étiquettes est vu aussi', () => {
  const r = analyzeDomain('日本.москва');
  assert.equal(r.mixed, true);
  assert.ok(kinds(r).includes('mixedScript'));
});

test('analyse — le sosie d’écriture entière est repéré', () => {
  const r = analyzeDomain('аррӏе.com');   // tout en cyrillique
  assert.equal(r.risk, 'danger');
  assert.ok(kinds(r).includes('wholeScriptConfusable'));
  const whole = r.findings.find((f) => f.kind === 'wholeScriptConfusable');
  assert.equal(whole.detail, 'apple');
  assert.deepEqual(r.labels[0].scripts, ['cyrillic']);
});

test('analyse — chaque caractère suspect porte son point de code', () => {
  const r = analyzeDomain('pаypal.com');
  const suspect = r.labels[0].chars.find((c) => c.confusable);
  assert.equal(suspect.code, 'U+0430');
  assert.equal(suspect.script, 'cyrillic');
  assert.equal(suspect.confusable, 'a');
  assert.equal(suspect.ascii, false);
});

test('analyse — un caractère invisible est un danger', () => {
  const r = analyzeDomain('exam​le.com');
  assert.equal(r.risk, 'danger');
  const f = r.findings.find((x) => x.kind === 'invisible');
  assert.equal(f.cp, 0x200b);
  assert.equal(f.detail, 'zeroWidth');
});

test('analyse — un contrôle bidirectionnel est un danger', () => {
  const r = analyzeDomain('exa‮mple.com');
  assert.equal(r.risk, 'danger');
  assert.ok(kinds(r).includes('bidi'));
});

test('analyse — un « xn-- » invalide est signalé sans faire échouer la lecture', () => {
  const r = analyzeDomain('xn--!!!.com');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'badPunycode');
  assert.ok(kinds(r).includes('badPunycode'));
  assert.equal(r.labels.length, 2, 'les étiquettes restent lisibles');
});

test('analyse — un nom vide ne casse rien', () => {
  for (const nothing of ['', '   ', null, undefined]) {
    const r = analyzeDomain(nothing);
    assert.equal(r.empty, true);
    assert.equal(r.risk, 'safe');
    assert.deepEqual(r.labels, []);
  }
});

test('analyse — les constats sont rendus du plus grave au plus anodin', () => {
  const r = analyzeDomain('pаypal.com');
  const ranked = rankedFindings(r);
  assert.equal(ranked[0].kind, 'mixedScript');
  assert.equal(ranked.length, r.findings.length);
  assert.deepEqual(rankedFindings(null), []);
});

/* ------------------------------ Entrée hostile ------------------------------ */

test('hostile — une entrée démesurée est coupée, pas subie', () => {
  const r = analyzeDomain('a'.repeat(MAX_INPUT * 3));
  assert.equal(r.truncated, true);
  assert.ok(r.input.length > MAX_INPUT, 'l’entrée d’origine est conservée telle quelle');
  assert.equal(r.labels.length, 1);
});

test('hostile — un nom à mille étiquettes s’arrête au plafond', () => {
  const r = analyzeDomain('a.'.repeat(900));
  assert.equal(r.capped, true);
  assert.equal(r.labels.length, MAX_LABELS);
});

test('hostile — un nom trop long pour le DNS est refusé, pas planté', () => {
  const r = analyzeDomain(Array.from({ length: 10 }, () => 'ü'.repeat(30)).join('.'));
  assert.equal(r.asciiTooLong, true);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'domainTooLong');
});

test('hostile — la pollution de prototype n’a aucune prise', () => {
  const before = Object.prototype.polluted;
  for (const attack of ['__proto__.polluted', 'constructor.prototype.x', '__proto__', 'prototype.toString']) {
    const r = analyzeDomain(attack);
    assert.ok(Array.isArray(r.labels));
    assert.equal(Object.prototype.polluted, before);
  }
  assert.equal({}.polluted, undefined);
  /* Une étiquette nommée comme une clé du prototype reste une chaîne. */
  const r = analyzeDomain('__proto__.com');
  assert.equal(r.ascii, '__proto__.com');
});

test('hostile — un texte quelconque ne fait jamais lever d’exception', () => {
  const junk = [
    '<script>alert(1)</script>', 'javascript:alert(1)', 'data:text/html,x',
    ' ', '../../etc/passwd', '%%%%', '\ud800lone',
    'a'.repeat(70) + '.com', '.'.repeat(50), '😀.😀', 'xn--xn--xn--',
  ];
  for (const bad of junk) {
    const r = analyzeDomain(bad);
    assert.equal(typeof r.ascii, 'string', bad);
    assert.equal(typeof r.unicode, 'string', bad);
    assert.ok(['safe', 'info', 'caution', 'danger'].includes(r.risk), bad);
  }
});

test('hostile — l’analyse d’une grosse entrée reste rapide', () => {
  const started = Date.now();
  analyzeDomain(`${'ü'.repeat(60)}.`.repeat(120));
  assert.ok(Date.now() - started < 2000, 'pas de figeage de l’onglet');
});

/* ------------------------------- Intégration ------------------------------- */

test('registre — l’outil est déclaré, catégorisé et iconifié', () => {
  const tool = byId('punycode');
  assert.ok(tool, 'punycode est dans le registre');
  assert.equal(tool.category, 'web');
  assert.ok(ICON_NAMES.includes(tool.icon), `icône inconnue : ${tool.icon}`);
  assert.equal(TOOLS.filter((x) => x.id === 'punycode').length, 1);
});

test('i18n — l’outil est nommé et décrit dans les deux langues', () => {
  for (const catalog of [EN, FR]) {
    for (const key of ['name', 'desc', 'keywords']) {
      const value = catalog[`tool.punycode.${key}`];
      assert.equal(typeof value, 'string', `tool.punycode.${key}`);
      assert.ok(value.length > 0, `tool.punycode.${key} vide`);
    }
  }
});

test('i18n — chaque écriture reconnue porte un nom dans les deux langues', () => {
  for (const script of [...SCRIPTS, 'unknown']) {
    for (const catalog of [EN, FR]) {
      assert.equal(typeof catalog[`idn.script.${script}`], 'string', `idn.script.${script}`);
    }
  }
});
