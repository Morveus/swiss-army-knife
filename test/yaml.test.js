/* L'outil YAML ⇄ JSON : le flux de documents, la détection du
   sens, la localisation d'une erreur JSON, et ce que l'analyseur refuse quand
   l'entrée est hostile.

   L'analyseur et le sérialiseur eux-mêmes sont aussi couverts par
   `test/toml.test.js`, qui les partage avec le convertisseur TOML. Ce fichier
   ne les redouble pas : il couvre ce que l'outil ajoute, plus la classe de
   failles propre à YAML (balises, ancres, profondeur, prototype).

   Rien ici ne touche au DOM : les fonctions importées sont pures et tournent
   sous Node telles quelles. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { parseYaml, parseYamlAll, toYaml, toYamlAll, YAML_LIMITS } from '../public/js/lib/yaml.js';
import tool, { detect, locateJson } from '../public/js/tools/yaml.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/** Le code d'erreur et sa position, sans dépendre du texte du message. */
function refusal(fn) {
  try { fn(); } catch (e) { return { code: e.code, line: e.line, col: e.col, message: e.message }; }
  return null;
}

/* ------------------------------ Le flux de documents ---------------------- */

test('toYamlAll — un document seul s’écrit sans marqueur, plusieurs en portent un', () => {
  assert.equal(toYamlAll([{ a: 1 }]), 'a: 1\n');
  assert.equal(toYamlAll({ a: 1 }), 'a: 1\n');
  assert.equal(toYamlAll([]), '');
  assert.equal(toYamlAll([{ a: 1 }, { b: 2 }]), '---\na: 1\n---\nb: 2\n');
});

test('toYamlAll — aller-retour sur un flux de plusieurs documents', () => {
  const docs = [{ kind: 'ConfigMap', data: { n: 1 } }, { kind: 'Service', ports: [80, 443] }, null];
  const round = parseYamlAll(toYamlAll(docs));
  assert.deepEqual(JSON.parse(JSON.stringify(round)), JSON.parse(JSON.stringify(docs)));
});

test('toYamlAll — l’indentation est réglable et appliquée à chaque document', () => {
  const text = toYamlAll([{ a: { b: 1 } }, { c: { d: 2 } }], { indent: 4 });
  assert.equal(text, '---\na:\n    b: 1\n---\nc:\n    d: 2\n');
  assert.deepEqual(JSON.parse(JSON.stringify(parseYamlAll(text))), [{ a: { b: 1 } }, { c: { d: 2 } }]);
});

test('toYaml — indentation bornée : ni zéro, ni démesurée', () => {
  assert.equal(toYaml({ a: { b: 1 } }, { indent: 0 }), 'a:\n  b: 1\n');    // 0 → défaut
  assert.equal(toYaml({ a: { b: 1 } }, { indent: 99 }), `a:\n${' '.repeat(8)}b: 1\n`);
});

/* ----------------------------- Le sens de conversion ---------------------- */

test('detect — un objet ou un tableau JSON valide part vers YAML, le reste vers JSON', () => {
  assert.equal(detect('{"a":1}'), 'j2y');
  assert.equal(detect('[1, 2, 3]'), 'j2y');
  assert.equal(detect('  \n {"a": [1, {"b": null}]}\n'), 'j2y');
  assert.equal(detect('a: 1\n'), 'y2j');
  assert.equal(detect('- 1\n- 2\n'), 'y2j');
  assert.equal(detect(''), 'y2j');
  assert.equal(detect(null), 'y2j');
  // `{a: 1}` est du YAML en flux, pas du JSON : la détection le voit.
  assert.equal(detect('{a: 1}'), 'y2j');
});

test('locateJson — un défaut JSON se rend en ligne et colonne', () => {
  const text = '{\n  "a": 1,\n}';
  let loc = null;
  try { JSON.parse(text); } catch (e) { loc = locateJson(text, e.message); }
  assert.ok(loc, 'position extraite du message natif');
  assert.equal(loc.line, 3);
  assert.ok(loc.col >= 1);

  // Les deux formulations de V8, et le cas où il n'en donne aucune.
  assert.deepEqual(locateJson('', 'oups at line 4 column 7'), { line: 4, col: 7 });
  assert.deepEqual(locateJson('ab\ncd', 'oups at position 4'), { line: 2, col: 2 });
  assert.equal(locateJson('x', 'aucune position ici'), null);
});

/* ------------------------------- Cas réels ------------------------------- */

test('YAML → JSON — un manifeste Kubernetes complet', () => {
  const src = [
    '# un ConfigMap ordinaire',
    'apiVersion: v1',
    'kind: ConfigMap',
    'metadata:',
    '  name: exemple',
    '  labels:',
    '    app: demo',
    'data:',
    '  motd: |',
    '    première ligne',
    '    seconde ligne',
    '  resume: >',
    '    un texte replié',
    '    sur deux lignes',
    '  ports: [80, 443]',
    '  actif: true',
    '  absent: null',
  ].join('\n');
  const v = parseYaml(src);
  assert.equal(v.kind, 'ConfigMap');
  assert.equal(v.metadata.labels.app, 'demo');
  assert.equal(v.data.motd, 'première ligne\nseconde ligne\n');
  assert.equal(v.data.resume, 'un texte replié sur deux lignes\n');
  assert.deepEqual(v.data.ports, [80, 443]);
  assert.equal(v.data.actif, true);
  assert.equal(v.data.absent, null);
});

test('JSON → YAML — le résultat se relit à l’identique', () => {
  const value = {
    name: 'demo',
    replicas: 3,
    enabled: false,
    script: 'ligne un\nligne deux\n',
    tags: ['a', 'b'],
    nested: { deep: { deeper: [1, { x: null }] } },
    empty: {},
    none: [],
    'clé: piégée': 'oui',
    'no': 'chaîne, pas un booléen',
  };
  const text = toYaml(value, { indent: 2 });
  assert.deepEqual(JSON.parse(JSON.stringify(parseYaml(text))), value);
});

test('multi-documents — YAML → JSON donne un tableau, et le retour redonne le flux', () => {
  const src = '---\nkind: A\n---\nkind: B\n---\nkind: C\n...\n';
  const docs = parseYamlAll(src);
  assert.equal(docs.length, 3);
  assert.deepEqual(docs.map((d) => d.kind), ['A', 'B', 'C']);
  assert.deepEqual(JSON.parse(JSON.stringify(parseYamlAll(toYamlAll(docs)))), [
    { kind: 'A' }, { kind: 'B' }, { kind: 'C' },
  ]);
});

/* -------------------------------- Entrée hostile -------------------------- */

test('hostile — la bombe des milliards de rires est refusée, pas dépliée', () => {
  const lines = ['a: &a ["x","x","x","x","x","x","x","x","x"]'];
  for (const [i, prev] of [['b', 'a'], ['c', 'b'], ['d', 'c'], ['e', 'd'], ['f', 'e'],
    ['g', 'f'], ['h', 'g'], ['i', 'h'], ['j', 'i'], ['k', 'j']]) {
    lines.push(`${i}: &${i} [${Array(9).fill(`*${prev}`).join(',')}]`);
  }
  const r = refusal(() => parseYaml(lines.join('\n')));
  assert.ok(r, 'la bombe est refusée');
  assert.equal(r.code, 'tooManyNodes');
  assert.ok(Number.isInteger(r.line), 'la position est donnée');
});

test('hostile — un alias sans ancre, et une ancre ne peut pas se référencer elle-même', () => {
  assert.equal(refusal(() => parseYaml('a: *inconnue\n')).code, 'unknownAlias');
  // L'ancre n'est enregistrée qu'une fois sa valeur complète : aucun cycle.
  assert.equal(refusal(() => parseYaml('a: &x\n  b: *x\n')).code, 'unknownAlias');
});

test('hostile — aucune balise capable d’instancier quoi que ce soit', () => {
  for (const src of [
    "a: !!python/object/apply:os.system ['id']",
    'a: !ruby/object:Gem::Requirement {}',
    'a: !!js/function "function(){return 1}"',
    'a: !!perl/hash:Foo {}',
  ]) {
    const r = refusal(() => parseYaml(src));
    assert.ok(r, `refusé : ${src}`);
    assert.equal(r.code, 'unknownTag');
  }
  // La liste blanche, elle, reste lisible.
  assert.equal(parseYaml('a: !!str 12').a, '12');
});

test('hostile — profondeur, longueur et nombre de lignes sont plafonnés', () => {
  assert.equal(refusal(() => parseYaml(`a: ${'['.repeat(2000)}1${']'.repeat(2000)}`)).code, 'tooDeep');
  assert.equal(refusal(() => parseYaml(`a: "${'x'.repeat(YAML_LIMITS.input)}"`)).code, 'tooLong');
  assert.equal(refusal(() => parseYaml('a: 1\n'.repeat(YAML_LIMITS.lines + 1))).code, 'tooManyLines');
  // Le sérialiseur est borné dans l'autre sens aussi.
  let deep = 1;
  for (let i = 0; i < YAML_LIMITS.depth + 10; i++) deep = { n: deep };
  assert.equal(refusal(() => toYaml(deep)).code, 'tooDeep');
});

test('hostile — pas de pollution de prototype, dans les deux sens', () => {
  const v = parseYaml('__proto__:\n  pollué: true\nconstructor:\n  prototype:\n    x: 1\n');
  assert.equal(Object.getPrototypeOf(v), null, 'la correspondance est sans prototype');
  assert.equal({}.pollué, undefined);
  assert.equal(Object.prototype.pollué, undefined);
  assert.equal(v.__proto__.pollué, true, '« __proto__ » est une clé ordinaire ici');

  // Et l'écriture d'un objet piégé ne fabrique pas de YAML qui pollue à la relecture.
  const written = toYaml(JSON.parse('{"__proto__": {"x": 1}}'));
  const back = parseYaml(written);
  assert.equal(Object.getPrototypeOf(back), null);
  assert.equal({}.x, undefined);
});

test('hostile — une entrée malformée refuse proprement, avec un numéro de ligne', () => {
  for (const [src, code] of [
    ['a: 1\n\tb: 2\n', 'tabIndent'],
    ['a: 1\na: 2\n', 'duplicateKey'],
    ['? a\n: b\n', 'explicitKey'],
    ['a: [1, 2\n', 'unclosedFlow'],
    // Une chaîne non fermée ouvre un contexte de flux qui ne se referme pas :
    // c'est ce que l'analyseur rapporte, et c'est exact.
    ["a: ['non fermée\n", 'unclosedFlow'],
    ['<<: *base\n', 'mergeKey'],
  ]) {
    const r = refusal(() => parseYaml(src));
    assert.ok(r, `refusé : ${JSON.stringify(src)}`);
    assert.equal(r.code, code, JSON.stringify(src));
    assert.ok(Number.isInteger(r.line) && r.line >= 1, `ligne donnée pour ${code}`);
    assert.ok(r.message && !r.message.startsWith('yaml.err.'), `message traduit pour ${code}`);
  }
});

/* --------------------------------- Le catalogue --------------------------- */

test('l’outil est déclaré, dans les deux langues, sous son identifiant', () => {
  assert.equal(tool.id, 'yaml');
  assert.equal(typeof tool.mount, 'function');
  const entry = TOOLS.find((x) => x.id === 'yaml');
  assert.ok(entry, 'entrée présente au registre');
  assert.equal(entry.category, 'encoding');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.yaml.${suffix}`], `tool.yaml.${suffix} en anglais`);
    assert.ok(FR[`tool.yaml.${suffix}`], `tool.yaml.${suffix} en français`);
  }
});

test('toutes les clés d’interface de l’outil existent des deux côtés', () => {
  const keys = [
    'yaml.placeholder', 'yaml.empty', 'yaml.source', 'yaml.result', 'yaml.direction',
    'yaml.dir.auto', 'yaml.dir.y2j', 'yaml.dir.j2y', 'yaml.indent', 'yaml.indentHint',
    'yaml.indent2', 'yaml.indent4', 'yaml.indentTab', 'yaml.indentMin',
    'yaml.documentsOption', 'yaml.sortKeys', 'yaml.swap', 'yaml.clear', 'yaml.download',
    'yaml.nothingToDownload', 'yaml.validYaml', 'yaml.validJson', 'yaml.invalidYaml',
    'yaml.invalidJson', 'yaml.cannotWrite', 'yaml.at', 'yaml.documents.one', 'yaml.documents.other', 'yaml.nodes',
    'yaml.keys', 'yaml.depth', 'yaml.bytes', 'yaml.firstOnly',
  ];
  for (const k of keys) {
    assert.ok(EN[k], `${k} en anglais`);
    assert.ok(FR[k], `${k} en français`);
  }
});
