/* Le formateur SQL. Un formateur de texte, donc : ce qui est vérifié ici, ce
   n'est jamais la validité d'une requête, c'est que le texte rendu dit la même
   chose que celui reçu, qu'il le dit lisiblement, et qu'une entrée hostile
   n'emporte ni la boucle ni l'onglet. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  tokenize, highlight, format, minify, keywords, normalizeDialect,
  DIALECTS, KEYWORD_CASES, LIMITS, SqlLimitError,
} from '../public/js/lib/sql.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId } from '../public/js/registry.js';

const read = (p) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), 'utf8');

/* ------------------------------- Tokeniseur ------------------------------- */

test('tokenize — recoller les jetons rend exactement l’entrée', () => {
  const cases = [
    "select 1",
    "select * from t where a = 'x''y' -- fin\nand b = 2",
    "/* bloc */ select $1, :nom, @var, ?, 0x1f, 1.5e-3 from t",
    "select e'\\n', n'x', x'ff', b'01' from t",
    "",
    "   \n\t  ",
    "select \"col\" from \"tbl\"",
  ];
  for (const src of cases) {
    for (const d of DIALECTS) {
      assert.equal(tokenize(src, d).map((x) => x.value).join(''), src, `${d} : ${src}`);
    }
  }
});

test('tokenize — les types attendus, et les identifiants cités selon le dialecte', () => {
  const t = (src, d) => tokenize(src, d).filter((x) => x.type !== 'ws');

  assert.deepEqual(t('select 1', 'standard').map((x) => x.type), ['word', 'number']);
  assert.equal(t('`col`', 'mysql')[0].type, 'ident');
  assert.equal(t('[col]', 'sqlite')[0].type, 'ident');
  // Sans ANSI_QUOTES, MySQL lit "…" comme une chaîne, pas comme un identifiant.
  assert.equal(t('"col"', 'mysql')[0].type, 'string');
  assert.equal(t('"col"', 'postgres')[0].type, 'ident');
  // Un crochet n'est un identifiant que sous SQLite ; ailleurs c'est de la ponctuation.
  assert.equal(t('[col]', 'postgres')[0].type, 'punct');

  const params = t('? $1 :nom @var', 'postgres');
  assert.deepEqual(params.map((x) => x.type), ['param', 'param', 'param', 'param']);
});

test('tokenize — chaînes citées en dollar, réservées à PostgreSQL', () => {
  const pg = tokenize("select $tag$ n'importe 'quoi' $tag$ from t", 'postgres').filter((x) => x.type !== 'ws');
  assert.equal(pg[1].type, 'string');
  assert.equal(pg[1].value, "$tag$ n'importe 'quoi' $tag$");
  assert.equal(pg[1].dollar, true);
  // Ailleurs, `$$` n'est pas un délimiteur : le texte se relit autrement.
  assert.ok(!tokenize('select $$x$$ from t', 'mysql').some((x) => x.dollar));
});

test('tokenize — les échappements par barre oblique ne valent pas partout', () => {
  // Sous MySQL, `\'` n'a pas refermé la chaîne : elle court jusqu'à la suivante.
  const my = tokenize("select 'a\\'b' , 1", 'mysql').filter((x) => x.type === 'string');
  assert.equal(my[0].value, "'a\\'b'");
  assert.equal(my[0].unterminated, false);
  // En SQL standard, la barre oblique n'échappe rien : la chaîne s'arrête à `'`.
  const std = tokenize("select 'a\\'b' , 1", 'standard').filter((x) => x.type === 'string');
  assert.equal(std[0].value, "'a\\'");
});

test('tokenize — les opérateurs longs se lisent d’un bloc', () => {
  const ops = tokenize('a <= b >= c <> d != e || f :: g -> h ->> i', 'postgres')
    .filter((x) => x.type === 'punct').map((x) => x.value);
  assert.deepEqual(ops, ['<=', '>=', '<>', '!=', '||', '::', '->', '->>']);
});

/* -------------------------------- Formatage ------------------------------- */

const norm = (sql, dialect = 'standard') => tokenize(sql, dialect)
  .filter((x) => x.type !== 'ws')
  .map((x) => (x.type === 'word' ? x.value.toUpperCase() : x.value))
  .join('\u0000');

/** Le contrat central : réindenter ne change que les espaces. */
const preservesTokens = (sql, opts = {}) => {
  const d = opts.dialect ?? 'standard';
  assert.equal(norm(format(sql, opts), d), norm(sql, d), `format a changé les jetons de : ${sql}`);
};

test('format — une requête d’ORM devient lisible', () => {
  const src = "select u.id, u.name from users u left join orders o on o.user_id = u.id "
    + "where u.name like '%a%' and u.age > 30 group by u.id order by u.name desc limit 10";
  assert.equal(format(src), [
    'SELECT',
    '  u.id,',
    '  u.name',
    'FROM users u',
    'LEFT JOIN orders o',
    '  ON o.user_id = u.id',
    "WHERE u.name LIKE '%a%'",
    '  AND u.age > 30',
    'GROUP BY u.id',
    'ORDER BY u.name DESC',
    'LIMIT 10',
  ].join('\n'));
});

test('format — sous-requête, CTE et CASE descendent d’un cran', () => {
  const src = 'with r as (select id from t) select case when a then 1 else 2 end from r '
    + 'where id in (select id from u)';
  const out = format(src);
  assert.equal(out, [
    'WITH r AS (',
    '  SELECT',
    '    id',
    '  FROM t',
    ')',
    'SELECT',
    '  CASE',
    '    WHEN a THEN 1',
    '    ELSE 2',
    '  END',
    'FROM r',
    'WHERE id IN (',
    '  SELECT',
    '    id',
    '  FROM u',
    ')',
  ].join('\n'));
  preservesTokens(src);
});

test('format — une liste de colonnes s’aligne, un appel de fonction se colle', () => {
  const out = format('create table t (id int primary key, name varchar(20) not null)');
  assert.equal(out, [
    'CREATE TABLE t (',
    '  id INT PRIMARY KEY,',
    '  name VARCHAR(20) NOT NULL',
    ')',
  ].join('\n'));
  // `DROP TABLE` / `ALTER TABLE` n'ouvrent pas de liste de colonnes.
  assert.equal(format('drop table t'), 'DROP TABLE t');
  assert.match(format('select count(*) from t'), /COUNT\(\*\)/);
});

test('format — le AND d’un BETWEEN ne coupe pas la ligne', () => {
  assert.equal(format('select a from t where a between 1 and 2 and b = 3'), [
    'SELECT',
    '  a',
    'FROM t',
    'WHERE a BETWEEN 1 AND 2',
    '  AND b = 3',
  ].join('\n'));
});

test('format — les mots-clés de clause employés ailleurs ne coupent rien', () => {
  // `GROUP` sans `BY`, `SET` de `CHARACTER SET`, `VALUES` de `DEFAULT VALUES`.
  assert.equal(format('select group_id, "group" from t'), 'SELECT\n  group_id,\n  "group"\nFROM t');
  assert.match(format('insert into t default values'), /^INSERT INTO t DEFAULT VALUES$/);
  assert.equal(format('delete from t where a = 1'), 'DELETE FROM t\nWHERE a = 1');
});

test('format — plusieurs instructions se séparent d’une ligne vide', () => {
  const out = format('select 1; select 2;');
  assert.equal(out, 'SELECT\n  1;\n\nSELECT\n  2;');
});

test('format — options : indentation, tabulations, casse des mots-clés', () => {
  const src = 'select a, b from t';
  assert.match(format(src, { indent: 4 }), /\n {4}a,/);
  assert.match(format(src, { tabs: true }), /\n\ta,/);
  assert.match(format(src, { keywordCase: 'lower' }), /^select\n/);
  assert.match(format('SeLeCt a from t', { keywordCase: 'preserve' }), /^SeLeCt\n/);
  // Une option absurde retombe sur la valeur par défaut plutôt que de casser.
  assert.match(format(src, { indent: -5 }), /^SELECT\na,\nb\nFROM t$/);
  assert.match(format(src, { indent: 999 }), /\n {8}a,/);
  assert.match(format(src, { keywordCase: '__proto__' }), /^SELECT\n/);
  assert.match(format(src, { dialect: 'oracle' }), /^SELECT\n/);
});

test('format — chaînes, commentaires et identifiants cités sont recopiés tels quels', () => {
  const src = "select 'A b  C', \"Mixed Case\", /* bloc\n  sur deux lignes */ 1 from t -- queue";
  const out = format(src, { dialect: 'postgres' });
  assert.ok(out.includes("'A b  C'"), out);
  assert.ok(out.includes('"Mixed Case"'), out);
  assert.ok(out.includes('/* bloc\n  sur deux lignes */'), out);
  assert.ok(out.includes('-- queue'), out);
});

test('format — un commentaire en ligne garde sa fin de ligne', () => {
  // Sans ce retour, `where` finirait commenté et la requête changerait de sens.
  const out = format('select a -- note\nfrom t where b = 1');
  assert.match(out, /-- note\nFROM t/);
});

test('format — idempotence : reformater ne bouge plus rien', () => {
  const queries = [
    "select u.id from users u inner join o on o.id = u.id where u.a = 1 and u.b = 2",
    'with r as (select 1) select * from r union all select * from r',
    'create table t (a int, b text)',
    "update t set a = 1, b = 2 where c = 3 returning a",
    "insert into t (a, b) values (1, 2), (3, 4)",
    "select case when a = 1 then 'x' when a = 2 then 'y' else 'z' end from t",
  ];
  for (const q of queries) {
    const once = format(q);
    assert.equal(format(once), once, `non idempotent : ${q}`);
    preservesTokens(q);
  }
});

/* ------------------------------- Minification ----------------------------- */

test('minify — une seule ligne, espacement indépendant de l’entrée', () => {
  assert.equal(minify('select a,b from t where a>1 and b = 2'),
    'SELECT a, b FROM t WHERE a > 1 AND b = 2');
  assert.equal(minify('select  a\n from   t'), minify('select a from t'));
  assert.equal(minify('select count(*) from t'), 'SELECT COUNT(*) FROM t');
});

test('minify — les commentaires partent, les chaînes restent', () => {
  const out = minify("select 'a -- b' /* c */ from t -- fin\nwhere x = 1");
  assert.ok(!out.includes('-- fin'), out);
  assert.ok(!out.includes('/*'), out);
  assert.ok(out.includes("'a -- b'"), out);      // dans une chaîne, `--` n'est pas un commentaire
  assert.ok(out.includes('WHERE x = 1'), out);
  assert.equal(out.split('\n').length, 1);
});

test('minify — aller-retour : minifier puis formater conserve les jetons', () => {
  const src = "select a, 'x''y' from t where a in (1, 2) order by a";
  assert.equal(norm(format(minify(src))), norm(src));
});

/* -------------------------------- Coloration ------------------------------ */

test('highlight — des morceaux typés qui recollent l’entrée', () => {
  const src = "select 'x', 1, $1 from \"t\" -- c";
  const pieces = highlight(src, 'postgres');
  assert.equal(pieces.map((p) => p.text).join(''), src);
  const kinds = new Set(pieces.map((p) => p.kind));
  for (const k of ['keyword', 'string', 'number', 'param', 'comment', 'ident']) {
    assert.ok(kinds.has(k), `type ${k} absent : ${[...kinds].join(', ')}`);
  }
  // Le mot `select` est bien un mot-clé ; `t` cité ne l'est pas.
  assert.equal(pieces[0].kind, 'keyword');
});

test('keywords — chaque dialecte étend le socle standard', () => {
  for (const d of DIALECTS) assert.ok(keywords(d).has('SELECT'), d);
  assert.ok(keywords('postgres').has('ILIKE'));
  assert.ok(keywords('mysql').has('AUTO_INCREMENT'));
  assert.ok(keywords('sqlite').has('AUTOINCREMENT'));
  assert.ok(!keywords('standard').has('ILIKE'));
  // Un dialecte inconnu retombe sur le standard, il ne renvoie pas `undefined`.
  assert.equal(normalizeDialect('oracle'), 'standard');
  assert.equal(normalizeDialect(undefined), 'standard');
  assert.ok(keywords('__proto__').has('SELECT'));
});

/* ----------------------------- Entrée hostile ----------------------------- */

test('entrée hostile — rien n’est interprété, rien ne boucle, rien ne pollue', () => {
  // Ce qui ressemble à du HTML ou à du JavaScript reste du texte SQL.
  const nasty = "select '<img src=x onerror=alert(1)>' as a, \"</script>\" as b from t";
  const out = format(nasty, { dialect: 'postgres' });
  assert.ok(out.includes('<img src=x onerror=alert(1)>'), out);
  assert.equal(norm(out, 'postgres'), norm(nasty, 'postgres'));

  // Pollution de prototype : ces mots ne sont que des identifiants.
  const before = { ...Object.prototype };
  format('select __proto__, constructor, prototype from "__proto__"');
  minify('select a from t where __proto__ = 1');
  tokenize('__proto__ constructor prototype');
  assert.deepEqual({ ...Object.prototype }, before);
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).__proto__, Object.prototype);
});

test('entrée hostile — une requête tronquée se formate sans planter', () => {
  const broken = [
    "select 'jamais refermée from t",
    'select /* jamais refermé from t',
    'select "identifiant ouvert from t',
    'select a from t where (((',
    'select a from t)))',
    ')',
    ';;;;',
    'select',
    '(((((',
    "select $$ jamais refermé from t",
  ];
  for (const src of broken) {
    for (const d of DIALECTS) {
      assert.doesNotThrow(() => format(src, { dialect: d }), `${d} : ${src}`);
      assert.doesNotThrow(() => minify(src, { dialect: d }), `${d} : ${src}`);
      assert.equal(typeof format(src, { dialect: d }), 'string');
    }
  }
  // Le jeton non refermé est signalé, ce que l'interface affiche en avertissement.
  assert.equal(tokenize("select 'x from t").find((x) => x.type === 'string').unterminated, true);
  assert.equal(tokenize('select /* x from t').find((x) => x.type === 'comment').unterminated, true);
});

test('entrée hostile — les bornes refusent proprement au lieu de ramer', () => {
  assert.throws(() => tokenize('x'.repeat(LIMITS.input + 1)), (e) => {
    assert.ok(e instanceof SqlLimitError);
    assert.equal(e.key, 'sql.err.tooLong');
    assert.equal(e.params.max, LIMITS.input);
    return true;
  });

  // Une imbrication délirante est refusée, elle ne fait pas exploser la pile.
  assert.throws(() => format(`select ${'(select 1 from ('.repeat(LIMITS.depth + 2)}`),
    (e) => e instanceof SqlLimitError && e.key === 'sql.err.tooDeep');

  // … et une entrée simplement très longue passe, en temps raisonnable.
  const big = 'select ' + Array.from({ length: 4000 }, (_, i) => `c${i}`).join(', ') + ' from t';
  const started = Date.now();
  assert.ok(format(big).length > big.length);
  assert.ok(Date.now() - started < 5000, 'formatage trop lent sur une grosse requête');
});

test('entrée hostile — une entrée qui n’est pas une chaîne ne casse rien', () => {
  for (const v of [null, undefined, 42, {}, []]) {
    assert.doesNotThrow(() => format(v));
    assert.doesNotThrow(() => minify(v));
  }
  assert.equal(format(null), '');
  assert.equal(minify(undefined), '');
});

/* --------------------------- Intégration à l’appli ------------------------- */

test('l’outil est déclaré, traduit des deux côtés, et sans ressource distante', () => {
  const entry = byId('sql-format');
  assert.ok(entry, 'entrée absente du registre');
  assert.equal(entry.category, 'text');
  assert.ok(TOOLS.filter((x) => x.id === 'sql-format').length === 1);

  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.sql-format.${suffix}`], `tool.sql-format.${suffix} manquant en anglais`);
    assert.ok(FR[`tool.sql-format.${suffix}`], `tool.sql-format.${suffix} manquant en français`);
  }

  // Toutes les clés d'erreur levées par la bibliothèque sont traduites.
  for (const key of ['sql.err.tooLong', 'sql.err.tooManyTokens', 'sql.err.tooDeep', 'sql.err.failed']) {
    assert.ok(EN[key] && FR[key], `clé ${key} manquante`);
  }
  for (const d of DIALECTS) assert.ok(EN[`sql.dialect.${d}`] && FR[`sql.dialect.${d}`], d);
  for (const c of KEYWORD_CASES) assert.ok(EN[`sql.keywordCase.${c}`] && FR[`sql.keywordCase.${c}`], c);

  const sources = read('public/js/tools/sql-format.js') + read('public/js/lib/sql.js');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(sources), 'sink HTML');
  assert.ok(!/\beval\b|new Function|fetch\(|XMLHttpRequest|WebSocket|https?:\/\//.test(sources), 'sortie réseau ou évaluation');
  assert.ok(!/Math\.random/.test(sources), 'aléa non cryptographique');
});
