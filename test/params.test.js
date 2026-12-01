/* Chaîne de requête, corps de formulaire et fichier .env ⇄ JSON.

   Tout ce qui est vérifié ici est pur : `public/js/lib/params.js` ne touche ni
   au DOM ni au stockage. Les messages sont ceux du catalogue français, épinglé
   pour ne pas dépendre de la locale de la machine. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PARAM_LIMITS, percentDecode, percentEncode,
  parseQuery, stringifyQuery,
  parseEnv, stringifyEnv, envQuote, isEnvKey,
  splitKey, pairsToObject, objectToPairs,
} from '../public/js/lib/params.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const kv = (pairs) => pairs.map((p) => `${p.key}=${p.value}`).join('|');

/* ------------------------------ Codec pourcent ----------------------------- */

test('pourcent — aller et retour sur du non ASCII', () => {
  const s = 'Où est passé le café ? 🥐';
  assert.equal(percentDecode(percentEncode(s)), s);
  assert.equal(percentEncode('a b'), 'a%20b');
  assert.equal(percentEncode('a b', { plus: true }), 'a+b');
  assert.equal(percentDecode('a+b'), 'a b');
  assert.equal(percentDecode('a+b', { plus: false }), 'a+b');
  assert.equal(percentDecode('caf%C3%A9'), 'café');
  // encodeURIComponent laisse passer !'()* ; nous non.
  assert.equal(percentEncode("a!'()*"), 'a%21%27%28%29%2A');
});

test('pourcent — le décodage ne jette jamais, même sur une entrée cassée', () => {
  assert.equal(percentDecode('100%'), '100%');
  assert.equal(percentDecode('%zz'), '%zz');
  assert.equal(percentDecode('a%2'), 'a%2');
  // Octet isolé qui n'est pas de l'UTF-8 valide : caractère de remplacement,
  // pas une exception. `decodeURIComponent` échouerait ici.
  assert.throws(() => decodeURIComponent('%C3'));
  assert.equal(percentDecode('%C3'), '�');
});

/* --------------------------- Requête et formulaire ------------------------- */

test('requête — URL complète, préfixe ? et fragment', () => {
  assert.equal(kv(parseQuery('https://exemple.org/p?a=1&b=2#frag')), 'a=1|b=2');
  assert.equal(kv(parseQuery('?a=1&b=2')), 'a=1|b=2');
  assert.equal(kv(parseQuery('a=1&b=2')), 'a=1|b=2');
  assert.equal(kv(parseQuery('a=1&&b=2&')), 'a=1|b=2');
});

test('requête — clé sans =, valeur vide, = dans la valeur', () => {
  const pairs = parseQuery('flag&vide=&url=https%3A%2F%2Fx%2Fy%3Fz%3D1');
  assert.equal(pairs[0].bare, true);
  assert.equal(pairs[0].value, '');
  assert.equal(pairs[1].bare, false);
  assert.equal(pairs[2].value, 'https://x/y?z=1');
  // Le drapeau reste un drapeau à la réécriture.
  assert.equal(stringifyQuery(pairs.slice(0, 2)), 'flag&vide=');
});

test('requête — le formulaire écrit + là où la requête écrit %20', () => {
  const pairs = parseQuery('nom=Jean+Dupont&ville=Le%20Mans');
  assert.equal(kv(pairs), 'nom=Jean Dupont|ville=Le Mans');
  assert.equal(stringifyQuery(pairs), 'nom=Jean%20Dupont&ville=Le%20Mans');
  assert.equal(stringifyQuery(pairs, { plus: true }), 'nom=Jean+Dupont&ville=Le+Mans');
  assert.equal(stringifyQuery(pairs, { prefix: '?' }), '?nom=Jean%20Dupont&ville=Le%20Mans');
  assert.equal(stringifyQuery([]), '');
});

test('requête — aller et retour sur des caractères qui comptent', () => {
  const source = 'q=caf%C3%A9%20%26%20cr%C3%A8me&e=a%3Db&emoji=%F0%9F%A5%90';
  const pairs = parseQuery(source);
  assert.equal(pairs[0].value, 'café & crème');
  assert.equal(pairs[1].value, 'a=b');
  assert.equal(pairs[2].value, '🥐');
  assert.equal(stringifyQuery(pairs), source);
});

/* ------------------------------ Paires ⇄ arbre ----------------------------- */

test('crochets — découpage des clés', () => {
  assert.deepEqual(splitKey('a'), ['a']);
  assert.deepEqual(splitKey('a[b][0]'), ['a', 'b', '0']);
  assert.deepEqual(splitKey('a[]'), ['a', '']);
  assert.deepEqual(splitKey('a[b]', false), ['a[b]']);
  // Crochets déséquilibrés : la clé reste entière plutôt que d'inventer un chemin.
  assert.deepEqual(splitKey('a[b'), ['a[b']);
  assert.deepEqual(splitKey('a]b['), ['a]b[']);
});

test('arbre — clés répétées, crochets, indices et tableaux automatiques', () => {
  const tree = pairsToObject(parseQuery('tag=a&tag=b&f[ville]=Paris&f[cp]=75001&l[0]=x&l[1]=y&n[]=1&n[]=2'));
  assert.deepEqual(JSON.parse(JSON.stringify(tree)), {
    tag: ['a', 'b'],
    f: { ville: 'Paris', cp: '75001' },
    l: ['x', 'y'],
    n: ['1', '2'],
  });
  // Indices écrits dans le désordre : le tableau reste ordonné.
  const out = pairsToObject(parseQuery('l[2]=c&l[0]=a&l[1]=b'));
  assert.deepEqual([...out.l], ['a', 'b', 'c']);
  // Un conteneur mêlant indices et noms reste un objet.
  const mixed = pairsToObject(parseQuery('m[0]=a&m[nom]=b'));
  assert.deepEqual(JSON.parse(JSON.stringify(mixed)), { m: { 0: 'a', nom: 'b' } });
  // Sans crochets, la clé est littérale.
  const flat = pairsToObject(parseQuery('a[b]=1'), { brackets: false });
  assert.deepEqual(Object.keys(flat), ['a[b]']);
});

test('arbre — retour vers des paires, indices ou clés répétées', () => {
  const tree = { tag: ['a', 'b'], f: { ville: 'Paris' }, n: 12, ok: true, rien: null };
  assert.equal(stringifyQuery(objectToPairs(tree)),
    'tag%5B0%5D=a&tag%5B1%5D=b&f%5Bville%5D=Paris&n=12&ok=true&rien=');
  assert.equal(stringifyQuery(objectToPairs(tree, { arrays: 'repeat' })),
    'tag=a&tag=b&f%5Bville%5D=Paris&n=12&ok=true&rien=');
  // Un tableau d'objets reste indicé même en mode « clés répétées ».
  assert.equal(kv(objectToPairs({ u: [{ n: 'a' }, { n: 'b' }] }, { arrays: 'repeat' })),
    'u[0][n]=a|u[1][n]=b');
  assert.throws(() => objectToPairs([1, 2]), /racine doit être un objet/);
  assert.throws(() => objectToPairs('texte'), /racine doit être un objet/);
});

test('arbre — aller et retour requête → JSON → requête', () => {
  const source = 'f%5Bville%5D=Paris&f%5Bcp%5D=75001&tag=a&tag=b';
  const tree = pairsToObject(parseQuery(source));
  assert.equal(stringifyQuery(objectToPairs(tree, { arrays: 'repeat' })), source);
});

/* --------------------------------- .env ---------------------------------- */

test('.env — commentaires, export, valeur vide, commentaire en fin de ligne', () => {
  const pairs = parseEnv([
    '# un commentaire',
    '',
    'export DB_HOST=localhost   # le serveur',
    'DB_PORT=5432',
    'VIDE=',
    '  ESPACES  =  valeur  ',
    'DIESE=a#b',                 // pas d'espace avant # : le # fait partie de la valeur
  ].join('\n'));
  assert.equal(kv(pairs), 'DB_HOST=localhost|DB_PORT=5432|VIDE=|ESPACES=valeur|DIESE=a#b');
});

test('.env — guillemets, échappements et valeurs multilignes', () => {
  const pairs = parseEnv([
    'DOUBLE="a b # pas un commentaire"',
    'SIMPLE=\'pas d\\n échappement\'',
    'MULTI="ligne 1\nligne 2"',
    'ESC="tab:\\tsaut:\\nguillemet:\\"antislash:\\\\"',
    'UNI="caf\\u00e9"',
    'BACKTICK=`brut "avec" guillemets`',
    'CONT="a\\',
    'b"',
  ].join('\n'));
  const map = Object.fromEntries(pairs.map((p) => [p.key, p.value]));
  assert.equal(map.DOUBLE, 'a b # pas un commentaire');
  assert.equal(map.SIMPLE, 'pas d\\n échappement');
  assert.equal(map.MULTI, 'ligne 1\nligne 2');
  assert.equal(map.ESC, 'tab:\tsaut:\nguillemet:"antislash:\\');
  assert.equal(map.UNI, 'café');
  assert.equal(map.BACKTICK, 'brut "avec" guillemets');
  assert.equal(map.CONT, 'ab');
});

test('.env — refus lisibles, avec le numéro de ligne', () => {
  assert.throws(() => parseEnv('A=1\nsans_egal\n'), /Ligne 2/);
  assert.throws(() => parseEnv('=1\n'), /Ligne 1.*vide/s);
  assert.throws(() => parseEnv('A="jamais refermé\nB=2\n'), /Ligne 1.*guillemet/s);
  assert.throws(() => parseEnv('A="ok" et puis\n'), /Ligne 1.*inattendu/s);
});

test('.env — écriture : guillemets seulement quand il le faut', () => {
  assert.equal(envQuote('simple'), 'simple');
  assert.equal(envQuote('a/b:c,d.e-f+g@h%i=j'), 'a/b:c,d.e-f+g@h%i=j');
  assert.equal(envQuote(''), '');
  assert.equal(envQuote('avec espace'), '"avec espace"');
  assert.equal(envQuote('a#b'), '"a#b"');
  assert.equal(envQuote('l1\nl2'), '"l1\\nl2"');
  assert.equal(envQuote('gui"llemet'), '"gui\\"llemet"');
  assert.equal(envQuote('anti\\slash'), '"anti\\\\slash"');
  assert.equal(envQuote('café'), '"café"');
  assert.equal(stringifyEnv([]), '');
});

test('.env — aller et retour sur ce qui pique', () => {
  const source = [
    'A=simple',
    'B="deux mots"',
    'C="l1\\nl2"',
    'D="il a dit \\"non\\""',
    'E="café ☕"',
    'F=',
  ].join('\n');
  const pairs = parseEnv(source);
  assert.equal(stringifyEnv(pairs), `${source}\n`);
  assert.deepEqual(parseEnv(stringifyEnv(pairs)), pairs);
});

test('.env — noms de variables qu’un shell accepterait', () => {
  assert.ok(isEnvKey('DB_HOST'));
  assert.ok(isEnvKey('_x1'));
  assert.ok(!isEnvKey('1A'));
  assert.ok(!isEnvKey('a-b'));
  assert.ok(!isEnvKey('f[ville]'));
});

test('.env ⇄ JSON — un fichier complet fait l’aller-retour', () => {
  const tree = pairsToObject(parseEnv('DB_HOST=localhost\nDB_PASS="p@ss word"\n'));
  assert.deepEqual(JSON.parse(JSON.stringify(tree)), { DB_HOST: 'localhost', DB_PASS: 'p@ss word' });
  assert.equal(stringifyEnv(objectToPairs(tree)), 'DB_HOST=localhost\nDB_PASS="p@ss word"\n');
});

/* ------------------------------ Entrée hostile ----------------------------- */

test('hostile — __proto__ et compagnie sont des clés ordinaires', () => {
  const tree = pairsToObject(parseQuery('__proto__[polluted]=oui&constructor[prototype][x]=1&prototype=2'));
  assert.equal({}.polluted, undefined, 'Object.prototype a été pollué');
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(({}).x, undefined);
  assert.equal(Object.getPrototypeOf(tree), null);
  // La clé est bien conservée, simplement inoffensive.
  assert.equal(tree.__proto__.polluted, 'oui');           // eslint-disable-line no-proto
  assert.equal(tree.prototype, '2');
  assert.deepEqual(JSON.parse(JSON.stringify(tree)).__proto__, { polluted: 'oui' });

  // Même chose par la voie .env, et par la voie JSON.
  const viaEnv = pairsToObject(parseEnv('__proto__=x\n'));
  assert.equal({}.x, undefined);
  assert.equal(viaEnv.__proto__, 'x');                    // eslint-disable-line no-proto
  const viaJson = pairsToObject(objectToPairs(JSON.parse('{"__proto__": {"a": "b"}}')));
  assert.equal({}.a, undefined);
  assert.equal(Object.getPrototypeOf(viaJson), null);
});

test('hostile — les bornes tiennent, et le refus est propre', () => {
  const huge = 'a'.repeat(PARAM_LIMITS.input + 1);
  assert.throws(() => parseQuery(huge), /trop longue/);
  assert.throws(() => parseEnv(huge), /trop longue/);

  const tooMany = Array.from({ length: PARAM_LIMITS.pairs + 1 }, (_, i) => `k${i}=1`).join('&');
  assert.throws(() => parseQuery(tooMany), /Trop de paires/);

  const deep = `a${'[b]'.repeat(PARAM_LIMITS.segments + 1)}=1`;
  assert.throws(() => pairsToObject(parseQuery(deep)), /trop profonde/);

  const longKey = `${'k'.repeat(PARAM_LIMITS.key + 1)}=1`;
  assert.throws(() => pairsToObject(parseQuery(longKey)), /Clé trop longue/);

  // Un objet JSON plus profond que la limite est refusé, pas empilé jusqu'au
  // débordement de pile.
  let nested = 'x';
  for (let i = 0; i < PARAM_LIMITS.depth + 5; i++) nested = { a: nested };
  assert.throws(() => objectToPairs(nested), /trop profonde/);
});

test('hostile — du bruit binaire ne fait rien exploser', () => {
  const noise = '%%%&=&&%C0%80=%FF%FE&a[[[[=1&b]]]]=2& =';
  const pairs = parseQuery(noise);
  assert.ok(Array.isArray(pairs));
  const tree = pairsToObject(pairs);
  assert.equal(typeof JSON.stringify(tree), 'string');
  // Et ce qui en ressort se relit.
  assert.doesNotThrow(() => parseQuery(stringifyQuery(objectToPairs(tree))));
});
