/* Aides-mémoire Git et expressions régulières.

   Deux choses sont vérifiées ici, et elles ne se ressemblent pas :

   — la lecture des fiches, qui traite les données comme une entrée hostile
     (bornes, champs inattendus, pollution de prototype) alors même qu'elles
     viennent du dépôt : ce lecteur est le seul, autant qu'il tienne ;

   — la justesse du contenu, que rien d'autre ne rattrape. Chaque exemple de
     l'aide-mémoire des expressions régulières est compilé puis exécuté :
     un exemple faux fait rougir la suite, et c'est le fichier de données
     qu'il faut alors corriger. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SHEETS, SHEET_LANGS, MAX_QUERY, MAX_TOKENS, MAX_FIELD,
  normalize, queryTokens, entryMatches, filterSheets, copyText,
  validateSheet, loadSheet,
} from '../public/js/lib/cheatsheet.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const sheetOf = (sheet, lang) => loadSheet(sheet, lang);
const entriesOf = (s) => s.groups.flatMap((g) => g.entries);

/* ------------------------------ Les fiches ------------------------------ */

test('les quatre fiches se lisent, et leurs identifiants se correspondent', async () => {
  for (const sheet of SHEETS) {
    const [fr, en] = await Promise.all([sheetOf(sheet, 'fr'), sheetOf(sheet, 'en')]);
    assert.equal(fr.lang, 'fr');
    assert.equal(en.lang, 'en');
    assert.ok(fr.count >= 30, `${sheet} : fiche trop maigre (${fr.count})`);
    assert.deepEqual(fr.groups.map((g) => g.id), en.groups.map((g) => g.id));
    assert.deepEqual(entriesOf(fr).map((e) => e.id), entriesOf(en).map((e) => e.id));
    assert.equal(fr.count, en.count);
  }
});

test('git — chaque ligne dit ce qu’elle détruit et comment en revenir', async () => {
  for (const lang of SHEET_LANGS) {
    const git = await sheetOf('git', lang);
    assert.deepEqual(git.groups.map((g) => g.id), ['undo', 'rewrite', 'find', 'publish']);
    for (const e of entriesOf(git)) {
      assert.ok(e.cmd.includes('git '), `${e.id} : ce n’est pas une commande git`);
      assert.ok(e.destroys, `${e.id} : rien sur ce que la commande détruit`);
      assert.ok(e.back, `${e.id} : rien sur la manière d’en revenir`);
      assert.ok(e.what.length > 10, `${e.id} : description trop courte`);
    }
  }
});

test('regex — les huit familles annoncées par le cahier des charges sont là', async () => {
  const wanted = ['classes', 'quantifiers', 'anchors', 'groups', 'backrefs', 'named', 'lookaround', 'flags'];
  for (const lang of SHEET_LANGS) {
    const re = await sheetOf('regex', lang);
    assert.deepEqual(re.groups.map((g) => g.id), wanted);
  }
});

test('regex — chaque exemple compile et trouve bien ce qui est annoncé', async () => {
  for (const lang of SHEET_LANGS) {
    const re = await sheetOf('regex', lang);
    for (const e of entriesOf(re)) {
      // `g` et `y` déplacent lastIndex : on les retire pour vérifier la
      // première occurrence, qui est ce que la colonne « → » montre.
      const flags = (e.flags || '').replace(/[gy]/g, '');
      let compiled;
      assert.doesNotThrow(() => { compiled = new RegExp(e.pattern, flags); }, `${e.id} : motif incompilable`);
      const found = compiled.exec(e.subject);
      assert.ok(found, `${e.id} : le motif ne trouve rien dans le sujet`);
      assert.equal(found[0], e.match, `${e.id} : l’exemple annonce autre chose`);
    }
  }
});

test('les groupes ont tous un titre dans les deux catalogues', async () => {
  for (const sheet of SHEETS) {
    const s = await sheetOf(sheet, 'en');
    for (const g of s.groups) {
      const key = `cheatsheet.group.${sheet}.${g.id}`;
      assert.ok(EN[key], `${key} manque en anglais`);
      assert.ok(FR[key], `${key} manque en français`);
    }
  }
});

test('l’outil est inscrit au catalogue', () => {
  const tool = TOOLS.find((x) => x.id === 'cheatsheet');
  assert.ok(tool, 'cheatsheet absent du registre');
  assert.equal(tool.category, 'tools');
});

/* ------------------------------ La recherche ------------------------------ */

test('normalize — minuscules, accents ôtés, espaces resserrés', () => {
  assert.equal(normalize('  Réécrire   L’HISTOIRE '), 'reecrire l’histoire');
  assert.equal(normalize(null), '');
  assert.equal(normalize(42), '42');
});

test('queryTokens — bornée en longueur comme en nombre de mots', () => {
  assert.deepEqual(queryTokens('  git   PUSH '), ['git', 'push']);
  assert.deepEqual(queryTokens(''), []);
  assert.equal(queryTokens('a '.repeat(50)).length, MAX_TOKENS);
  const long = `${'x'.repeat(MAX_QUERY)} trouvable`;
  assert.deepEqual(queryTokens(long), ['x'.repeat(MAX_QUERY)]);   // le reste est coupé
});

test('une ligne ne répond que si elle porte tous les mots', async () => {
  const git = await sheetOf('git', 'fr');
  const reflog = entriesOf(git).find((e) => e.id === 'reflog');
  assert.ok(entryMatches(reflog, queryTokens('reflog HEAD')));
  assert.ok(!entryMatches(reflog, queryTokens('reflog bisect')));
});

test('la recherche porte d’un seul tenant sur les deux aides-mémoire', async () => {
  const sheets = await Promise.all([sheetOf('git', 'fr'), sheetOf('regex', 'fr')]);
  const all = filterSheets(sheets, '');
  assert.equal(all.count, sheets[0].count + sheets[1].count);

  const groupe = filterSheets(sheets, 'groupe');
  assert.ok(groupe.count > 0);
  assert.ok(groupe.groups.some((g) => g.sheet === 'regex'), 'la fiche regex devrait répondre');

  const annuler = filterSheets(sheets, 'reecrire');       // sans accent : même résultat
  const accent = filterSheets(sheets, 'réécrire');
  assert.equal(annuler.count, accent.count);

  const rien = filterSheets(sheets, 'zzzz introuvable');
  assert.deepEqual(rien.groups, []);
  assert.equal(rien.count, 0);
});

test('copier une ligne — la commande pour git, le motif pour une expression', async () => {
  const [git, re] = await Promise.all([sheetOf('git', 'en'), sheetOf('regex', 'en')]);
  const amend = entriesOf(git).find((e) => e.id === 'amend');
  const dot = entriesOf(re).find((e) => e.id === 'dot');
  assert.equal(copyText(amend), 'git commit --amend --no-edit');
  assert.equal(copyText(dot), 'a.c');
  assert.equal(copyText(null), '');
});

/* ------------------------------ Entrée hostile ------------------------------ */

const bare = (rows) => ({ sheet: 'git', lang: 'fr', groups: [{ id: 'undo', entries: rows }] });
const ok = { id: 'x', cmd: 'git status', what: 'lit l’état' };

test('lecture hostile — une fiche mal formée est refusée, jamais lue à moitié', () => {
  assert.throws(() => validateSheet(null, { sheet: 'git', lang: 'fr' }), /illisible/);
  assert.throws(() => validateSheet([], { sheet: 'git', lang: 'fr' }), /illisible/);
  assert.throws(() => validateSheet(bare([ok]), { sheet: 'nope', lang: 'fr' }), /fiche inconnue/);
  assert.throws(() => validateSheet(bare([ok]), { sheet: 'git', lang: 'de' }), /langue inconnue/);
  assert.throws(() => validateSheet({ ...bare([ok]), lang: 'en' }, { sheet: 'git', lang: 'fr' }), /étiquetée/);
  assert.throws(() => validateSheet({ sheet: 'git', lang: 'fr', groups: [] }, { sheet: 'git', lang: 'fr' }), /sans groupe/);
  assert.throws(() => validateSheet(bare([]), { sheet: 'git', lang: 'fr' }), /groupe vide/);
  assert.throws(() => validateSheet(bare([{ id: 'x', cmd: 'git status' }]), { sheet: 'git', lang: 'fr' }), /champ what/);
  assert.throws(() => validateSheet(bare([{ ...ok, cmd: 'x'.repeat(MAX_FIELD + 1) }]), { sheet: 'git', lang: 'fr' }), /champ cmd/);
  assert.throws(() => validateSheet(bare([ok, ok]), { sheet: 'git', lang: 'fr' }), /en double/);
  assert.throws(() => validateSheet(bare([{ ...ok, id: '../../etc' }]), { sheet: 'git', lang: 'fr' }), /identifiant de ligne/);
});

test('lecture hostile — volume borné', () => {
  const many = Array.from({ length: 600 }, (_, i) => ({ ...ok, id: `x${i}` }));
  assert.throws(() => validateSheet(bare(many), { sheet: 'git', lang: 'fr' }), /trop de lignes/);
  const groups = Array.from({ length: 40 }, (_, i) => ({ id: `g${i}`, entries: [ok] }));
  assert.throws(() => validateSheet({ sheet: 'git', lang: 'fr', groups }, { sheet: 'git', lang: 'fr' }), /trop de groupes/);
});

test('lecture hostile — ni prototype pollué, ni champ clandestin recopié', () => {
  const poisoned = JSON.parse(
    '{"sheet":"git","lang":"fr","groups":[{"id":"undo","__proto__":{"pwned":1},'
    + '"entries":[{"id":"x","cmd":"git status","what":"lit l\'état","constructor":"nope","__proto__":{"pwned":1}}]}]}',
  );
  const read = validateSheet(poisoned, { sheet: 'git', lang: 'fr' });
  assert.equal({}.pwned, undefined, 'Object.prototype a été touché');
  const entry = read.groups[0].entries[0];
  assert.equal(entry.pwned, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(entry, 'constructor'), false);
  assert.deepEqual(Object.keys(entry).sort(), ['cmd', 'group', 'haystack', 'id', 'sheet', 'what']);
});

test('lecture hostile — une valeur non textuelle n’est jamais prise pour du texte', () => {
  assert.throws(() => validateSheet(bare([{ ...ok, cmd: { toString: () => 'git rm -rf' } }]), { sheet: 'git', lang: 'fr' }), /champ cmd/);
  assert.throws(() => validateSheet(bare([{ ...ok, what: 42 }]), { sheet: 'git', lang: 'fr' }), /champ what/);
});

test('chargement — une fiche inconnue est refusée avant de toucher au chemin', async () => {
  await assert.rejects(() => loadSheet('../../etc/passwd', 'fr'), /fiche inconnue/);
  await assert.rejects(() => loadSheet('git.fr.js', 'fr'), /fiche inconnue/);
  // Une langue inconnue retombe sur l'anglais plutôt que d'échouer.
  const fallback = await loadSheet('git', 'de');
  assert.equal(fallback.lang, 'en');
});

test('une recherche démesurée ne coûte pas plus qu’une autre', async () => {
  const sheets = await Promise.all(SHEETS.map((id) => sheetOf(id, 'fr')));
  const started = Date.now();
  const res = filterSheets(sheets, 'z'.repeat(200000));
  assert.equal(res.count, 0);
  assert.ok(Date.now() - started < 500, 'le filtrage devrait rester instantané');
});
