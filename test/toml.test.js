/* TOML et YAML : les deux analyseurs, les deux sérialiseurs, et ce qu'ils
   refusent. Rien ici ne touche au DOM : les modules sont purs, ils tournent
   sous Node tels quels.

   La règle de lecture de ce fichier : un aller-retour (texte → valeur → texte →
   valeur) prouve la cohérence des deux sens, tandis qu'un vecteur figé prouve
   la forme exacte de ce qui est écrit. Les deux sont nécessaires — un
   aller-retour seul passerait avec deux bugs qui se compensent. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { parseToml, toToml, matchDate, TomlDate, TOML_LIMITS } from '../public/js/lib/toml.js';
import { parseYaml, parseYamlAll, toYaml, resolveScalar, YAML_LIMITS } from '../public/js/lib/yaml.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

// Les messages sont vérifiés en français : on épingle la langue pour ne pas
// dépendre de la locale de la machine.
setLang('fr');

/** Le code d'erreur, plus la position, sans dépendre du texte du message. */
function refusal(fn) {
  try { fn(); } catch (e) { return { code: e.code, line: e.line, col: e.col, message: e.message }; }
  return null;
}

/* --------------------------------- TOML : lecture ------------------------- */

test('TOML — tables, tables imbriquées et tableaux de tables', () => {
  const v = parseToml([
    'title = "Exemple"',
    '',
    '[owner]',
    'name = "Tom"',
    '',
    '[servers.alpha]',
    'ip = "10.0.0.1"',
    '',
    '[[fruits]]',
    'name = "pomme"',
    '[fruits.physical]',
    'color = "rouge"',
    '[[fruits]]',
    'name = "banane"',
  ].join('\n'));

  assert.equal(v.title, 'Exemple');
  assert.equal(v.owner.name, 'Tom');
  assert.equal(v.servers.alpha.ip, '10.0.0.1');
  assert.equal(v.fruits.length, 2);
  assert.equal(v.fruits[0].physical.color, 'rouge');
  assert.equal(v.fruits[1].name, 'banane');
});

test('TOML — clés nues, entre guillemets et pointées', () => {
  const v = parseToml([
    'bare_key = 1',
    '"quoted key" = 2',
    "'literal key' = 3",
    'a.b.c = 4',
    '"127.0.0.1" = 5',
  ].join('\n'));
  assert.equal(v.bare_key, 1);
  assert.equal(v['quoted key'], 2);
  assert.equal(v['literal key'], 3);
  assert.equal(v.a.b.c, 4);
  assert.equal(v['127.0.0.1'], 5);
});

test('TOML — chaînes : de base, littérales, multilignes, échappements', () => {
  const v = parseToml([
    'basic = "un\\tdeux\\ntrois \\u00e9"',
    "literal = 'C:\\Users\\n'",
    'multi = """',
    'Roses are red',
    'Violets are blue"""',
    'joined = """une \\',
    '  suite"""',
    "mlit = '''",
    "pas d'\\n échappement'''",
  ].join('\n'));

  assert.equal(v.basic, 'un\tdeux\ntrois é');
  assert.equal(v.literal, 'C:\\Users\\n');
  assert.equal(v.multi, 'Roses are red\nViolets are blue');
  assert.equal(v.joined, 'une suite');          // la barre oblique avale le saut
  assert.equal(v.mlit, "pas d'\\n échappement");
});

test('TOML — nombres : bases, séparateurs, flottants, inf et nan', () => {
  const v = parseToml([
    'dec = 1_000_000',
    'neg = -42',
    'hex = 0xDEAD_beef',
    'oct = 0o755',
    'bin = 0b1010_1010',
    'flo = 3.141_59',
    'sci = 5e+22',
    'small = -0.01',
    'pinf = inf',
    'ninf = -inf',
    'nn = nan',
  ].join('\n'));

  assert.equal(v.dec, 1000000);
  assert.equal(v.neg, -42);
  assert.equal(v.hex, 0xdeadbeef);
  assert.equal(v.oct, 493);
  assert.equal(v.bin, 170);
  assert.equal(v.flo, 3.14159);
  assert.equal(v.sci, 5e22);
  assert.equal(v.small, -0.01);
  assert.equal(v.pinf, Infinity);
  assert.equal(v.ninf, -Infinity);
  assert.ok(Number.isNaN(v.nn));
});

test('TOML — les quatre formes de date, gardées telles quelles', () => {
  const v = parseToml([
    'odt = 1979-05-27T07:32:00-08:00',
    'odz = 1979-05-27 07:32:00Z',
    'ldt = 1979-05-27T07:32:00.999',
    'ld = 1979-05-27',
    'lt = 07:32:00',
  ].join('\n'));

  assert.equal(v.odt.kind, 'offset-datetime');
  assert.equal(v.odt.text, '1979-05-27T07:32:00-08:00');
  assert.equal(v.odz.kind, 'offset-datetime');
  assert.equal(v.ldt.kind, 'local-datetime');
  assert.equal(v.ld.kind, 'local-date');
  assert.equal(v.lt.kind, 'local-time');
  // Une date traverse JSON comme le texte qu'elle était, pas comme un Date.
  assert.equal(JSON.parse(JSON.stringify(v)).ld, '1979-05-27');
  assert.equal(String(v.ld), '1979-05-27');
});

test('TOML — une date qui n’existe pas est refusée, avec sa position', () => {
  const r = refusal(() => parseToml('a = 1\nb = 1979-02-30\n'));
  assert.equal(r.code, 'badDate');
  assert.equal(r.line, 2);
  assert.equal(r.col, 5);
  assert.ok(r.message.includes('1979-02-30'));
  assert.ok(matchDate('2024-02-29'));           // bissextile : elle, elle existe
  assert.equal(parseToml('d = 2024-02-29').d.text, '2024-02-29');
});

test('TOML — tableaux et tables en ligne', () => {
  const v = parseToml([
    'plain = [1, 2, 3]',
    'trailing = [ 1, 2, 3, ]',
    'multi = [',
    '  "a", # un commentaire ici',
    '  "b",',
    ']',
    'mixed = [1, "deux", { trois = 3 }]',
    'nested = [[1, 2], [3]]',
    'empty = []',
    'point = { x = 1, y = 2 }',
    'deep = { a = { b = 1 } }',
    'emptytable = {}',
  ].join('\n'));

  assert.deepEqual([...v.plain], [1, 2, 3]);
  assert.deepEqual([...v.trailing], [1, 2, 3]);
  assert.deepEqual([...v.multi], ['a', 'b']);
  assert.equal(v.mixed[2].trois, 3);
  assert.deepEqual(v.nested.map((x) => [...x]), [[1, 2], [3]]);
  assert.deepEqual([...v.empty], []);
  assert.equal(v.point.y, 2);
  assert.equal(v.deep.a.b, 1);
  assert.deepEqual(Object.keys(v.emptytable), []);
});

test('TOML — commentaires, lignes vides et espaces', () => {
  const v = parseToml([
    '# tout en haut',
    '',
    '   a = 1   # après la valeur',
    '\t[ t ]\t# après un en-tête',
    'b = "# pas un commentaire"',
  ].join('\n'));
  assert.equal(v.a, 1);
  assert.equal(v.t.b, '# pas un commentaire');
});

/* --------------------------------- TOML : refus --------------------------- */

test('TOML — chaque refus donne un code et une position', () => {
  const cases = [
    ['a = 1\na = 2\n', 'duplicateKey', 2, 1],
    ['[a]\n[a]\n', 'tableTwice', 2, 1],
    ['a = 1\n[a]\n', 'notATable', 2, 1],
    ['a = "x"\nb = \n', 'expectedValue', 2, 5],
    ['x = "jamais fermée\n', 'newlineInString', 1, 19],
    ['x = [1, 2\n', 'unclosedArray', 1, 5],
    ['x = { a = 1\n', 'unclosedInline', 1, 5],
    ['[a\n', 'unclosedHeader', 1, 1],
    ['x = 01\n', 'expectedValue', 1, 5],
    ['x = 0x-1\n', 'expectedValue', 1, 5],
    ['x = -0xff\n', 'signedRadix', 1, 5],
    ['x = 1 y = 2\n', 'trailingContent', 1, 7],
    ['x = "\\q"\n', 'badEscape', 1, 6],
    ['a = {b = 1}\n[a.c]\nd = 1\n', 'extendInline', 2, 1],
    ['[[a]]\nx = 1\n[a]\ny = 2\n', 'tableTwice', 3, 1],
  ];
  for (const [src, code, line, col] of cases) {
    const r = refusal(() => parseToml(src));
    assert.ok(r, `aurait dû refuser : ${JSON.stringify(src)}`);
    assert.equal(r.code, code, `code pour ${JSON.stringify(src)}`);
    assert.equal(r.line, line, `ligne pour ${JSON.stringify(src)}`);
    assert.equal(r.col, col, `colonne pour ${JSON.stringify(src)}`);
    assert.ok(r.message && !r.message.startsWith('toml.err.'), `message traduit pour ${code}`);
  }
});

test('TOML — entrée hostile : bornes, profondeur, contrôle, prototype', () => {
  // Trop long : refusé avant même de lire.
  const huge = `a = "${'x'.repeat(TOML_LIMITS.input)}"`;
  assert.equal(refusal(() => parseToml(huge)).code, 'tooLong');

  // Une pile de crochets ne doit pas faire exploser la pile d'appels.
  const deep = `a = ${'['.repeat(5000)}1${']'.repeat(5000)}`;
  const r = refusal(() => parseToml(deep));
  assert.equal(r.code, 'tooDeep');

  // Un caractère de contrôle brut est une corruption, pas une donnée.
  assert.equal(refusal(() => parseToml('a = "x\u0007y"')).code, 'controlChar');
  assert.equal(refusal(() => parseToml('# commentaire \u0000')).code, 'controlChar');

  // Pollution de prototype : `__proto__` reste une clé comme les autres.
  const p = parseToml('[__proto__]\npolluted = true\n');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(p), null);
  assert.equal(p.__proto__.polluted, true);

  const q = parseToml('constructor.prototype.polluted = true\n');
  assert.equal({}.polluted, undefined);
  assert.equal(q.constructor.prototype.polluted, true);

  // Un entier hors de la plage exacte est refusé plutôt qu'arrondi en silence.
  assert.equal(refusal(() => parseToml('a = 9223372036854775807')).code, 'numberRange');
});

/* -------------------------------- TOML : écriture ------------------------- */

test('TOML — écriture en tables imbriquées, forme exacte', () => {
  const { text, dropped } = toToml({
    title: 'Exemple',
    server: { host: 'localhost', port: 8080, tags: ['a', 'b'] },
    users: [{ name: 'Tom' }, { name: 'Ada' }],
  });
  assert.equal(dropped, 0);
  assert.equal(text, [
    'title = "Exemple"',
    '',
    '[server]',
    'host = "localhost"',
    'port = 8080',
    'tags = ["a", "b"]',
    '',
    '[[users]]',
    'name = "Tom"',
    '',
    '[[users]]',
    'name = "Ada"',
    '',
  ].join('\n'));
});

test('TOML — écriture en clés pointées', () => {
  const { text } = toToml({ a: { b: { c: 1 } }, d: 2 }, { style: 'dotted' });
  assert.equal(text, 'a.b.c = 1\nd = 2\n');
});

test('TOML — une table qui ne porte que des tables perd son en-tête', () => {
  const { text } = toToml({ servers: { alpha: { ip: '1.1.1.1' }, beta: { ip: '2.2.2.2' } } });
  assert.equal(text, [
    '[servers.alpha]',
    'ip = "1.1.1.1"',
    '',
    '[servers.beta]',
    'ip = "2.2.2.2"',
    '',
  ].join('\n'));
  // Une table réellement vide garde le sien : sans lui elle disparaîtrait.
  assert.equal(toToml({ vide: {} }).text, '[vide]\n');
});

test('TOML — null n’existe pas : les valeurs nulles sont écartées et comptées', () => {
  const { text, dropped } = toToml({ a: 1, b: null, c: { d: null, e: 2 } });
  assert.equal(dropped, 2);
  assert.equal(text, 'a = 1\n\n[c]\ne = 2\n');
});

test('TOML — clés et chaînes échappées à l’écriture', () => {
  const { text } = toToml({ 'clé étrange': 'a"b\\c', 'ok_1': 'simple', vide: '' });
  assert.equal(text, '"clé étrange" = "a\\"b\\\\c"\nok_1 = "simple"\nvide = ""\n');
  assert.ok(toToml({ x: 'deux\nlignes' }).text.includes('"""'));
});

test('TOML — les dates ne reviennent que si on le demande', () => {
  const iso = { d: '1979-05-27T07:32:00Z', v: '1.2.3' };
  assert.ok(toToml(iso).text.includes('d = "1979-05-27T07:32:00Z"'));
  assert.ok(toToml(iso, { dates: true }).text.includes('d = 1979-05-27T07:32:00Z'));
  // Ce qui n'est pas exactement une date reste une chaîne dans les deux cas.
  assert.ok(toToml(iso, { dates: true }).text.includes('v = "1.2.3"'));
});

test('TOML — une racine qui n’est pas une table est refusée', () => {
  assert.equal(refusal(() => toToml([1, 2])).code, 'rootNotTable');
  assert.equal(refusal(() => toToml('texte')).code, 'rootNotTable');
  assert.equal(refusal(() => toToml(null)).code, 'rootNotTable');
});

test('TOML — aller-retour sur un document complet', () => {
  const src = [
    'title = "aller-retour"',
    'n = 42',
    'f = 1.5',
    'b = true',
    'arr = [1, 2, 3]',
    'when = 1979-05-27T07:32:00Z',
    '',
    '[a.b]',
    'c = "profond"',
    '',
    '[[items]]',
    'id = 1',
    '',
    '[[items]]',
    'id = 2',
    '',
  ].join('\n');
  const once = parseToml(src);
  const twice = parseToml(toToml(once).text);
  assert.deepEqual(JSON.parse(JSON.stringify(twice)), JSON.parse(JSON.stringify(once)));
  // Le style pointé décrit le même document.
  const dotted = parseToml(toToml(once, { style: 'dotted' }).text);
  assert.deepEqual(JSON.parse(JSON.stringify(dotted)), JSON.parse(JSON.stringify(once)));
});

/* --------------------------------- YAML : lecture ------------------------- */

test('YAML — associations, séquences et notation compacte', () => {
  const v = parseYaml([
    'name: swiss',
    'db:',
    '  host: localhost',
    '  ports:',
    '    - 5432',
    '    - 5433',
    'items:',
    '  - id: 1',
    '    ok: true',
    '  - id: 2',
    'vide:',
  ].join('\n'));

  assert.equal(v.name, 'swiss');
  assert.equal(v.db.host, 'localhost');
  assert.deepEqual([...v.db.ports], [5432, 5433]);
  assert.equal(v.items[0].ok, true);
  assert.equal(v.items[1].id, 2);
  assert.equal(v.vide, null);
});

test('YAML — scalaires du schéma noyau, « oui » compris', () => {
  assert.equal(resolveScalar('null'), null);
  assert.equal(resolveScalar('~'), null);
  assert.equal(resolveScalar('true'), true);
  assert.equal(resolveScalar('0x1f'), 31);
  assert.equal(resolveScalar('0o17'), 15);
  assert.equal(resolveScalar('-3.5e2'), -350);
  assert.equal(resolveScalar('.inf'), Infinity);
  assert.ok(Number.isNaN(resolveScalar('.nan')));
  // Le « problème norvégien » : ces mots-là restent des chaînes.
  for (const s of ['yes', 'no', 'on', 'off', 'NO', 'y', 'n']) assert.equal(resolveScalar(s), s);
  // Un identifiant à 30 chiffres reste une chaîne plutôt que de perdre des bits.
  assert.equal(resolveScalar('123456789012345678901234567890'), '123456789012345678901234567890');
});

test('YAML — collections en flot, sur une et plusieurs lignes', () => {
  const v = parseYaml([
    'a: [1, 2, "trois"]',
    'b: { x: 1, y: deux }',
    'c: [',
    '  1,',
    '  2,',
    ']',
    'd: []',
    'e: {}',
  ].join('\n'));
  assert.deepEqual([...v.a], [1, 2, 'trois']);
  assert.equal(v.b.y, 'deux');
  assert.deepEqual([...v.c], [1, 2]);
  assert.deepEqual([...v.d], []);
  assert.deepEqual(Object.keys(v.e), []);
});

test('YAML — blocs littéraux et pliés, avec leur indicateur de coupe', () => {
  const v = parseYaml([
    'lit: |',
    '  une',
    '  deux',
    'strip: |-',
    '  une',
    'fold: >-',
    '  a',
    '  b',
    '',
    '  c',
  ].join('\n'));
  assert.equal(v.lit, 'une\ndeux\n');
  assert.equal(v.strip, 'une');
  assert.equal(v.fold, 'a b\nc');
});

test('YAML — ancres et alias, commentaires, documents', () => {
  const v = parseYaml([
    'base: &b',
    '  x: 1',
    'copie: *b   # le même objet',
    '# une ligne entière de commentaire',
    'note: valeur # pas ça',
    'diese: "a # b"',
  ].join('\n'));
  assert.equal(v.copie.x, 1);
  assert.equal(v.note, 'valeur');
  assert.equal(v.diese, 'a # b');

  const docs = parseYamlAll('---\na: 1\n---\nb: 2\n...\n');
  assert.equal(docs.length, 2);
  assert.equal(docs[0].a, 1);
  assert.equal(docs[1].b, 2);
  assert.equal(parseYaml('---\na: 1\n---\nb: 2\n').a, 1);
});

test('YAML — chaque refus donne un code et une position', () => {
  const cases = [
    ['a: 1\na: 2\n', 'duplicateKey', 2, 1],
    ['a: *inconnu\n', 'unknownAlias', 1, 4],
    ['a: !!truc x\n', 'unknownTag', 1, 4],
    ['a: [1, 2\n', 'unclosedFlow', 1, 4],
    ['<<: x\n', 'mergeKey', 1, 1],
    ['? a\n', 'explicitKey', 1, 1],
    ['a:\n\tb: 1\n', 'tabIndent', 2, 1],
  ];
  for (const [src, code, line, col] of cases) {
    const r = refusal(() => parseYaml(src));
    assert.ok(r, `aurait dû refuser : ${JSON.stringify(src)}`);
    assert.equal(r.code, code, `code pour ${JSON.stringify(src)}`);
    assert.equal(r.line, line, `ligne pour ${JSON.stringify(src)}`);
    assert.equal(r.col, col, `colonne pour ${JSON.stringify(src)}`);
    assert.ok(r.message && !r.message.startsWith('yaml.err.'), `message traduit pour ${code}`);
  }
});

test('YAML — entrée hostile : bombe d’alias, bornes, prototype', () => {
  // « Billion laughs » : chaque alias coûte ce qu'il déplie, donc le budget
  // l'attrape au lieu de laisser l'onglet se figer.
  const lines = ['a: &a [x, x, x, x, x, x, x, x, x]'];
  for (const [i, prev] of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].entries()) {
    const next = 'bcdefghi'[i];
    lines.push(`${next}: &${next} [*${prev}, *${prev}, *${prev}, *${prev}, *${prev}, *${prev}, *${prev}, *${prev}, *${prev}]`);
  }
  const r = refusal(() => parseYaml(lines.join('\n')));
  assert.equal(r.code, 'tooManyNodes');

  assert.equal(refusal(() => parseYaml(`a: "${'x'.repeat(YAML_LIMITS.input)}"`)).code, 'tooLong');

  // Une pile de crochets ne doit pas faire exploser la pile d'appels.
  assert.equal(refusal(() => parseYaml(`a: ${'['.repeat(2000)}1${']'.repeat(2000)}`)).code, 'tooDeep');

  const p = parseYaml('__proto__:\n  polluted: true\n');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(p), null);
  assert.equal(p.__proto__.polluted, true);
});

test('YAML — écriture, forme exacte et aller-retour', () => {
  const value = {
    name: 'swiss',
    port: 8080,
    on: true,
    liste: [1, 'deux', { trois: 3 }],
    vide: [],
    rien: null,
    texte: 'une\ndeux\n',
    'clé: bizarre': 'oui',
    piege: 'true',
  };
  const text = toYaml(value);
  assert.equal(text, [
    'name: swiss',
    'port: 8080',
    'on: true',
    'liste:',
    '- 1',
    '- deux',
    '- trois: 3',
    'vide: []',
    'rien: null',
    'texte: |',
    '  une',
    '  deux',
    '"clé: bizarre": oui',
    'piege: "true"',
    '',
  ].join('\n'));
  assert.deepEqual(JSON.parse(JSON.stringify(parseYaml(text))), JSON.parse(JSON.stringify(value)));
});

/* ------------------------------ Les trois formats ------------------------- */

test('les trois formats décrivent le même document', () => {
  const toml = [
    'title = "trois formats"',
    'n = 7',
    'liste = ["a", "b"]',
    '',
    '[bloc]',
    'clef = "valeur"',
    '',
    '[[entrees]]',
    'id = 1',
    '',
    '[[entrees]]',
    'id = 2',
    '',
  ].join('\n');

  const value = JSON.parse(JSON.stringify(parseToml(toml)));

  // TOML → JSON → TOML
  assert.deepEqual(JSON.parse(JSON.stringify(parseToml(toToml(JSON.parse(JSON.stringify(value))).text))), value);
  // TOML → YAML → TOML
  const viaYaml = parseYaml(toYaml(value));
  assert.deepEqual(JSON.parse(JSON.stringify(viaYaml)), value);
  assert.deepEqual(JSON.parse(JSON.stringify(parseToml(toToml(viaYaml).text))), value);
});

/* ------------------------------- Inscription ------------------------------ */

test('l’outil est inscrit au catalogue et traduit des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'toml');
  assert.ok(tool, 'toml absent du registre');
  assert.equal(tool.category, 'encoding');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.toml.${suffix}`], `tool.toml.${suffix} manquant en anglais`);
    assert.ok(FR[`tool.toml.${suffix}`], `tool.toml.${suffix} manquant en français`);
  }
  // Tout code de refus des deux bibliothèques a son message dans les deux langues.
  for (const key of Object.keys(EN)) {
    if (!key.startsWith('toml.err.') && !key.startsWith('yaml.err.')) continue;
    assert.ok(FR[key], `${key} manquant en français`);
  }
});
