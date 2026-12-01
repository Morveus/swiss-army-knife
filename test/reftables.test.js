/* Tables de référence du développeur.

   Trois choses sont vérifiées ici, et elles ne se ressemblent pas :

   — la lecture des tables, qui traite les données comme une entrée hostile
     (bornes, champs inattendus, pollution de prototype) alors même qu'elles
     viennent du dépôt : ce lecteur est le seul, autant qu'il tienne ;

   — la correspondance des deux langues, ligne à ligne : une table qui a
     dérivé d'un côté se voit tout de suite ;

   — la justesse du contenu, que rien d'autre ne rattrape. La table ASCII est
     comparée au caractère que Node calcule lui-même, et les valeurs qui ont
     une forme imposée (statuts sur trois chiffres, types MIME, numéros de
     signaux) sont vérifiées une à une. Une donnée fausse fait rougir la
     suite, et c'est le fichier de données qu'il faut alors corriger. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TABLES, TABLE_LANGS, COLUMNS, MONO, MAX_QUERY, MAX_TOKENS, MAX_FIELD, MAX_ROWS,
  normalize, queryTokens, rowMatches, filterTables, copyText,
  validateTable, loadTable,
} from '../public/js/lib/reftables.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const rowsOf = (table) => table.groups.flatMap((g) => g.rows);
const load = (table, lang) => loadTable(table, lang);

/* ------------------------------ Les tables ------------------------------ */

test('les quatorze fichiers se lisent, et leurs identifiants se correspondent', async () => {
  for (const table of TABLES) {
    const [fr, en] = await Promise.all([load(table, 'fr'), load(table, 'en')]);
    assert.equal(fr.lang, 'fr');
    assert.equal(en.lang, 'en');
    assert.ok(fr.count >= 25, `${table} : table trop maigre (${fr.count})`);
    assert.deepEqual(fr.groups.map((g) => g.id), en.groups.map((g) => g.id));
    assert.deepEqual(rowsOf(fr).map((r) => r.id), rowsOf(en).map((r) => r.id));
    assert.equal(fr.count, en.count);
  }
});

test('les valeurs qui ne se traduisent pas sont identiques dans les deux langues', async () => {
  // Un numéro de signal, un type MIME ou un code de statut n'a pas de version
  // française : seul le texte explicatif change.
  const invariant = {
    http: ['code', 'label'], mime: ['type', 'ext'], signal: ['num', 'name'],
    exit: ['code'], port: ['port', 'proto'], ascii: ['dec', 'hex', 'oct', 'char', 'seq'],
    key: ['key', 'code', 'keycode'],
  };
  for (const table of TABLES) {
    const [fr, en] = await Promise.all([load(table, 'fr'), load(table, 'en')]);
    const a = rowsOf(fr);
    const b = rowsOf(en);
    for (let i = 0; i < a.length; i += 1) {
      for (const field of invariant[table]) {
        assert.equal(a[i][field], b[i][field], `${table}/${a[i].id} : ${field} diverge entre les langues`);
      }
    }
  }
});

test('chaque colonne affichée existe sur chaque ligne', async () => {
  for (const table of TABLES) {
    const loaded = await load(table, 'en');
    const optional = new Set(['use', 'seq']);
    for (const row of rowsOf(loaded)) {
      for (const col of COLUMNS[table]) {
        if (optional.has(col)) continue;
        assert.ok(row[col] !== undefined && row[col] !== '', `${table}/${row.id} : colonne ${col} vide`);
      }
    }
  }
});

/* ---------------------------- Le contenu lui-même ---------------------------- */

test('http — trois chiffres, dans le groupe qui correspond à leur centaine', async () => {
  const http = await load('http', 'en');
  const first = { informational: 1, success: 2, redirect: 3, client: 4, server: 5 };
  assert.deepEqual(http.groups.map((g) => g.id), Object.keys(first));
  for (const group of http.groups) {
    for (const row of group.rows) {
      assert.ok(row.code >= 100 && row.code <= 599, `${row.id} : hors des statuts HTTP`);
      assert.equal(Math.floor(row.code / 100), first[group.id], `${row.id} : mauvais groupe`);
      assert.equal(row.id, String(row.code), `${row.id} : identifiant qui ne dit pas le code`);
      assert.ok(row.use, `${row.id} : rien sur le moment où c'est la bonne réponse`);
    }
  }
  const codes = rowsOf(http).map((r) => r.code);
  assert.deepEqual([...codes].sort((a, b) => a - b), codes, 'les statuts ne sont pas croissants');
  for (const wanted of [200, 301, 401, 403, 404, 422, 429, 500, 503]) {
    assert.ok(codes.includes(wanted), `statut ${wanted} absent`);
  }
});

test('mime — un type par ligne, bien formé, et des extensions pointées', async () => {
  const mime = await load('mime', 'fr');
  const seen = new Set();
  for (const row of rowsOf(mime)) {
    assert.match(row.type, /^[a-z]+\/[a-z0-9][a-z0-9.+-]*$/, `${row.id} : type MIME douteux`);
    assert.ok(!seen.has(row.type), `${row.id} : type en double`);
    seen.add(row.type);
    if (row.ext === '-') continue;
    for (const ext of row.ext.split(' ')) {
      assert.match(ext, /^\.[a-z0-9]+$/, `${row.id} : extension douteuse (${ext})`);
    }
  }
  // Les deux sens : l'extension trouve le type, et le type trouve l'extension.
  assert.equal(filterTables([mime], '.webp').count, 1);
  assert.equal(filterTables([mime], 'image/webp').count, 1);
});

test('signal — numéros uniques de 1 à 31, et un comportement par défaut connu', async () => {
  for (const lang of TABLE_LANGS) {
    const signal = await load('signal', lang);
    const nums = rowsOf(signal).map((r) => r.num);
    assert.equal(new Set(nums).size, nums.length, 'numéros de signaux en double');
    for (const row of rowsOf(signal)) {
      assert.ok(row.num >= 1 && row.num <= 31, `${row.id} : numéro hors plage`);
      assert.match(row.name, /^SIG[A-Z0-9]+$/, `${row.id} : nom de signal douteux`);
      assert.equal(row.name.toLowerCase(), row.id, `${row.id} : identifiant et nom désaccordés`);
      assert.ok(row.action.length > 2, `${row.id} : comportement par défaut absent`);
    }
    const byName = Object.fromEntries(rowsOf(signal).map((r) => [r.name, r.num]));
    assert.deepEqual(
      [byName.SIGHUP, byName.SIGINT, byName.SIGKILL, byName.SIGTERM, byName.SIGSEGV, byName.SIGWINCH],
      [1, 2, 9, 15, 11, 28],
    );
  }
});

test('exit — les codes de sh, et les 128 + n qui disent le signal', async () => {
  const exits = await load('exit', 'en');
  const byId = Object.fromEntries(rowsOf(exits).map((r) => [r.id, r]));
  assert.equal(byId.c0.code, '0');
  assert.equal(byId.c127.code, '127');
  for (const [id, signal] of [['s130', 2], ['s137', 9], ['s143', 15], ['s139', 11]]) {
    assert.equal(Number(byId[id].code) - 128, signal, `${id} : ce n'est pas 128 + ${signal}`);
  }
  for (const row of exits.groups.find((g) => g.id === 'sysexits').rows) {
    assert.match(row.name, /^EX_[A-Z]+$/, `${row.id} : nom sysexits douteux`);
    assert.ok(Number(row.code) >= 64 && Number(row.code) <= 78, `${row.id} : hors de la plage sysexits`);
  }
});

test('port — un numéro dans les bornes, et un protocole pris dans une liste fermée', async () => {
  const ports = await load('port', 'fr');
  const known = new Set(['TCP', 'UDP', 'TCP/UDP', 'UDP/TCP']);
  const seen = new Set();
  for (const row of rowsOf(ports)) {
    const num = Number(row.port);
    assert.ok(Number.isInteger(num) && num >= 1 && num <= 65535, `${row.id} : port hors bornes`);
    assert.equal(row.id, `p${row.port}`, `${row.id} : identifiant qui ne dit pas le port`);
    assert.ok(known.has(row.proto), `${row.id} : protocole inattendu (${row.proto})`);
    assert.ok(!seen.has(num), `${row.id} : port en double`);
    seen.add(num);
  }
  for (const wanted of [22, 53, 80, 443, 3306, 5432, 6379]) {
    assert.ok(seen.has(wanted), `port ${wanted} absent`);
  }
});

test('ascii — les 128 points de code, comparés à ce que Node calcule lui-même', async () => {
  for (const lang of TABLE_LANGS) {
    const ascii = await load('ascii', lang);
    assert.equal(ascii.count, 128);
    const rows = rowsOf(ascii);
    const decs = rows.map((r) => r.dec);
    assert.deepEqual([...new Set(decs)].sort((a, b) => a - b), [...Array(128).keys()]);
    for (const row of rows) {
      assert.equal(row.hex, row.dec.toString(16).toUpperCase().padStart(2, '0'), `${row.id} : hexadécimal faux`);
      assert.equal(row.oct, row.dec.toString(8).padStart(3, '0'), `${row.id} : octal faux`);
      assert.equal(row.id, `a${row.dec}`, `${row.id} : identifiant qui ne dit pas le code`);
      // Les imprimables portent le caractère lui-même ; les autres, leur sigle.
      const printable = row.dec > 32 && row.dec < 127;
      if (printable) assert.equal(row.char, String.fromCharCode(row.dec), `${row.id} : caractère faux`);
      else assert.match(row.char, /^[A-Z][A-Z0-9]{1,2}$/, `${row.id} : sigle de contrôle douteux`);
    }
    const control = ascii.groups.find((g) => g.id === 'control');
    assert.equal(control.rows.length, 33, 'les 32 caractères de contrôle, plus DEL');
    assert.equal(control.rows.at(-1).dec, 127);
    assert.equal(ascii.groups.find((g) => g.id === 'digits').rows.length, 10);
    assert.equal(ascii.groups.find((g) => g.id === 'letters').rows.length, 52);
  }
});

test('key — la touche physique, ce qu’elle produit, et le keyCode hérité', async () => {
  const keys = await load('key', 'en');
  const byId = Object.fromEntries(rowsOf(keys).map((r) => [r.id, r]));
  assert.equal(byId['k-enter'].keycode, 13);
  assert.equal(byId['k-escape'].keycode, 27);
  assert.equal(byId['k-space'].key, ' ');
  assert.equal(byId['k-keya'].code, 'KeyA');
  // Entrée et Entrée du pavé partagent tout, sauf `code` : c'est la raison
  // d'être de la colonne.
  assert.equal(byId['k-numpadenter'].keycode, byId['k-enter'].keycode);
  assert.notEqual(byId['k-numpadenter'].code, byId['k-enter'].code);
  for (const row of rowsOf(keys)) {
    assert.ok(row.keycode >= 8 && row.keycode <= 255, `${row.id} : keyCode hors plage`);
    assert.match(row.code, /^[A-Za-z0-9]+$/, `${row.id} : code douteux`);
  }
  for (let n = 1; n <= 12; n += 1) {
    assert.equal(byId[`k-f${n}`].keycode, 111 + n, `F${n} : keyCode faux`);
  }
});

/* -------------------------------- Recherche -------------------------------- */

test('normalize — accents retirés, casse et espaces ramenés', () => {
  assert.equal(normalize('  Clé   PRIVÉE '), 'cle privee');
  assert.equal(normalize('Séquence\tÉchappement'), 'sequence echappement');
  assert.equal(normalize(null), '');
});

test('queryTokens — bornée en longueur comme en nombre de mots', () => {
  assert.deepEqual(queryTokens('  SIGKILL  neuf '), ['sigkill', 'neuf']);
  assert.deepEqual(queryTokens(''), []);
  assert.equal(queryTokens('a '.repeat(50)).length, MAX_TOKENS);
  assert.equal(queryTokens('x'.repeat(MAX_QUERY + 500))[0].length, MAX_QUERY);
});

test('recherche — tous les mots, insensible aux accents, sur les sept tables', async () => {
  const all = await Promise.all(TABLES.map((id) => load(id, 'fr')));
  // Un numéro cherché sans rien d'autre trouve ce qu'il faut.
  const notFound = filterTables(all, '404');
  assert.ok(notFound.count >= 1);
  assert.ok(notFound.groups.some((g) => g.rows.some((r) => r.table === 'http' && r.id === '404')));

  // Le même mot, avec et sans accent.
  const accented = filterTables(all, 'échappement').count;
  assert.ok(accented > 0);
  assert.equal(filterTables(all, 'echappement').count, accented);

  // Deux mots : la ligne doit porter les deux, donc le résultat rétrécit.
  const wide = filterTables(all, 'terminaison').count;
  const both = filterTables(all, 'terminaison cliche');
  assert.ok(both.count > 0);
  assert.ok(both.count < wide, 'un mot de plus n’a rien resserré');

  // Rien ne répond, et cela se dit sans planter.
  assert.equal(filterTables(all, 'zzzz-introuvable').count, 0);

  // Sans recherche, tout sort, et le compte est celui des sept tables.
  const total = all.reduce((n, t) => n + t.count, 0);
  assert.equal(filterTables(all, '').count, total);
});

test('rowMatches et copyText — ce que la ligne porte, et ce qu’on copie', async () => {
  const [http, mime, ascii] = await Promise.all([load('http', 'en'), load('mime', 'en'), load('ascii', 'en')]);
  const row404 = rowsOf(http).find((r) => r.id === '404');
  assert.ok(rowMatches(row404, ['404']));
  assert.ok(!rowMatches(row404, ['404', 'teapot']));
  assert.equal(copyText(row404), '404');
  assert.equal(copyText(rowsOf(mime).find((r) => r.id === 'app-json')), 'application/json');
  assert.equal(copyText(rowsOf(ascii).find((r) => r.id === 'a65')), 'A');
  assert.equal(copyText(null), '');
  assert.equal(copyText({ table: 'inconnue' }), '');
});

/* ----------------------------- Entrée hostile ----------------------------- */

const bad = (raw, opts = { table: 'http', lang: 'en' }) => {
  try { validateTable(raw, opts); } catch (e) { return e.message; }
  return null;
};

const okTable = (rows) => ({ table: 'http', lang: 'en', groups: [{ id: 'success', rows }] });
const okRow = { id: '200', code: 200, label: 'OK', what: 'Ça marche.', use: 'Le défaut.' };

test('lecture hostile — structure absente, table mal étiquetée, groupe vide', () => {
  assert.match(bad(null), /illisible/);
  assert.match(bad('200'), /illisible/);
  assert.match(bad([]), /illisible/);
  assert.match(bad({ table: 'mime', lang: 'en', groups: [] }), /mal étiquetée/);
  assert.match(bad({ table: 'http', lang: 'fr', groups: [] }), /mal étiquetée/);
  assert.match(bad({ table: 'http', lang: 'en', groups: [] }), /sans groupe/);
  assert.match(bad({ table: 'http', lang: 'en', groups: [{ id: 'success', rows: [] }] }), /groupe vide/);
  assert.match(bad(okTable([okRow]), { table: 'ailleurs', lang: 'en' }), /table inconnue/);
  assert.match(bad(okTable([okRow]), { table: 'http', lang: 'de' }), /langue inconnue/);
});

test('lecture hostile — bornes de taille, de profondeur et de nombre', () => {
  const many = Array.from({ length: MAX_ROWS + 1 }, (_, i) => ({ ...okRow, id: `c${i}`, code: 200 }));
  assert.match(bad(okTable(many)), /trop de lignes/);

  const groups = Array.from({ length: 17 }, (_, i) => ({ id: `g${i}`, rows: [okRow] }));
  assert.match(bad({ table: 'http', lang: 'en', groups }), /trop de groupes/);

  assert.match(bad(okTable([{ ...okRow, what: 'x'.repeat(MAX_FIELD + 1) }])), /champ what invalide/);
  assert.match(bad(okTable([{ ...okRow, label: '' }])), /champ label invalide/);
  assert.match(bad(okTable([{ ...okRow, code: '200' }])), /champ code invalide/);
  assert.match(bad(okTable([{ ...okRow, code: 1e9 }])), /champ code invalide/);
  assert.match(bad(okTable([{ ...okRow, code: 1.5 }])), /champ code invalide/);
  assert.match(bad(okTable([{ ...okRow, id: 'Deux Cents' }])), /identifiant de ligne invalide/);
  assert.match(bad(okTable([okRow, okRow])), /ligne en double/);
});

test('lecture hostile — champ clandestin et pollution de prototype', () => {
  const before = { ...{} }.polluted;
  const sneaky = JSON.parse('{"id":"200","code":200,"label":"OK","what":"ok","__proto__":{"polluted":true},"onclick":"alert(1)","constructor":"nope"}');
  const read = validateTable(okTable([sneaky]), { table: 'http', lang: 'en' });
  const row = read.groups[0].rows[0];
  assert.equal({}.polluted, before, 'le prototype d’Object a été touché');
  assert.equal(row.polluted, undefined);
  assert.equal(row.onclick, undefined);
  assert.equal(row.constructor, Object, 'la ligne n’est pas un objet ordinaire');
  assert.deepEqual(
    Object.keys(row).sort(),
    ['code', 'group', 'haystack', 'id', 'label', 'table', 'what'],
  );

  // Une clé « __proto__ » posée par un littéral n'est pas non plus recopiée.
  const literal = { ...okRow };
  Object.defineProperty(literal, '__proto__', { value: { polluted: true }, enumerable: true, configurable: true });
  const read2 = validateTable(okTable([literal]), { table: 'http', lang: 'en' });
  assert.equal(read2.groups[0].rows[0].polluted, undefined);
  assert.equal({}.polluted, before);
});

test('chargement — le nom de la table et la langue ne sortent jamais des listes', async () => {
  await assert.rejects(() => loadTable('../../../secret', 'fr'), /table inconnue/);
  await assert.rejects(() => loadTable('__proto__', 'fr'), /table inconnue/);
  // Une langue inconnue retombe sur l'anglais plutôt que de forger un chemin.
  const fallback = await loadTable('http', '../fr');
  assert.equal(fallback.lang, 'en');
});

/* ------------------------------- Le catalogue ------------------------------- */

test('l’outil est au registre, et chaque libellé affiché est traduit des deux côtés', async () => {
  const tool = TOOLS.find((x) => x.id === 'ref-tables');
  assert.ok(tool, 'l’outil manque au registre');
  assert.equal(tool.category, 'tools');

  const keys = ['reftables.search', 'reftables.searchHint', 'reftables.searchPlaceholder',
    'reftables.all', 'reftables.noResult', 'reftables.lines.one', 'reftables.lines.other',
    'reftables.link.curl', 'reftables.link.entities'];
  for (const table of TABLES) {
    keys.push(`reftables.table.${table}`);
    for (const col of COLUMNS[table]) keys.push(`reftables.col.${table}.${col}`);
    const loaded = await loadTable(table, 'en');
    for (const group of loaded.groups) keys.push(`reftables.group.${table}.${group.id}`);
  }
  for (const key of keys) {
    assert.ok(EN[key], `${key} manque en anglais`);
    assert.ok(FR[key], `${key} manque en français`);
  }
  for (const table of ['signal', 'exit', 'port', 'key']) {
    assert.ok(EN[`reftables.note.${table}`] && FR[`reftables.note.${table}`], `note ${table}`);
  }
  // Les colonnes en chasse fixe sont celles qu'on recopie, pas les phrases.
  assert.ok(!MONO.has('what') && !MONO.has('use') && !MONO.has('label'));
});
