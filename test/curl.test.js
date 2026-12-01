/* Conversion d'une commande curl en requête navigateur.

   Le parseur ne voit que des chaînes venues du presse-papier : ce fichier
   couvre autant la lecture normale que l'entrée hostile — guillemets ouverts,
   commande démesurée, clés de pollution de prototype, substitution de commande
   qui ne doit surtout pas être évaluée. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  tokenize, parseCurl, toFetch, toXhr, toAxios, maskRequest, jsString,
  LIMITS, MASK, NOTE_KEYS, ERROR_CODES,
} from '../public/js/lib/curl.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const keys = (req) => req.notes.map((n) => n.key);
const header = (req, name) => req.headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

/* --------------------------------- Lexique -------------------------------- */

test('lexique — guillemets, échappements et continuations de ligne', () => {
  assert.deepEqual(tokenize(`curl 'a b' "c d"`).tokens, ['curl', 'a b', 'c d']);
  // La barre oblique inverse suivie d'un saut de ligne disparaît entièrement.
  assert.deepEqual(tokenize('curl \\\n  https://x.test').tokens, ['curl', 'https://x.test']);
  // Dans un guillemet double, seuls " \ $ ` sont échappables ; le reste passe brut.
  assert.deepEqual(tokenize('curl "a\\"b" "c\\db"').tokens, ['curl', 'a"b', 'c\\db']);
  // Hors guillemets, la barre oblique inverse protège n'importe quoi.
  assert.deepEqual(tokenize('curl a\\ b').tokens, ['curl', 'a b']);
  // Un apostrophe simple ne connaît aucun échappement.
  assert.deepEqual(tokenize(`curl 'a\\b'`).tokens, ['curl', 'a\\b']);
  // Une chaîne vide reste un mot : `-d ''` ne doit pas s'évaporer.
  assert.deepEqual(tokenize(`curl -d '' x`).tokens, ['curl', '-d', '', 'x']);
});

test('lexique — quoting ANSI-C, tel que Chrome le produit sous Linux', () => {
  assert.deepEqual(tokenize(`curl $'a\\nb\\tc'`).tokens, ['curl', 'a\nb\tc']);
  assert.deepEqual(tokenize(`curl $'\\x41\\u00e9'`).tokens, ['curl', 'Aé']);
});

test('lexique — ce qui n’est pas exécuté est signalé', () => {
  const sub = tokenize('curl "$(cat /etc/passwd)" https://x.test');
  assert.equal(sub.seen.substitution, true);
  assert.ok(sub.tokens.includes('$(cat /etc/passwd)'), 'la substitution est recopiée telle quelle');

  assert.equal(tokenize('curl "$HOME/x"').seen.expansion, true);
  assert.equal(tokenize('curl https://x.test | jq .').seen.pipeline, true);
  assert.equal(tokenize(`curl 'https://x.test`).seen.unbalanced, true);
  // Le commentaire n'existe qu'en début de mot.
  assert.deepEqual(tokenize('curl https://x.test # commentaire').tokens, ['curl', 'https://x.test']);
});

/* --------------------------------- Options -------------------------------- */

test('options — méthode, en-têtes et corps JSON', () => {
  const r = parseCurl(`curl -X POST 'https://api.test/v1/u' -H 'Content-Type: application/json' -d '{"a":1}' -L`);
  assert.equal(r.method, 'POST');
  assert.equal(r.url, 'https://api.test/v1/u');
  assert.equal(header(r, 'content-type'), 'application/json');
  assert.equal(r.body.kind, 'text');
  assert.equal(r.body.text, '{"a":1}');
  assert.equal(r.redirect, 'follow');
});

test('options — la méthode se déduit quand -X manque', () => {
  assert.equal(parseCurl('curl https://x.test').method, 'GET');
  assert.equal(parseCurl('curl -d a=1 https://x.test').method, 'POST');
  assert.equal(parseCurl('curl -I https://x.test').method, 'HEAD');
  assert.equal(parseCurl('curl -T /tmp/f https://x.test').method, 'PUT');
  // Une méthode fantaisiste est refusée plutôt que recopiée dans le code.
  const bad = parseCurl(`curl -X 'GET HTTP/1.1' https://x.test`);
  assert.equal(bad.method, 'GET');
  assert.ok(keys(bad).includes('badMethod'));
});

test('options — grappes courtes, formes longues avec =, et --', () => {
  const r = parseCurl(`curl -sSLX POST --header='X-A: 1' -- https://x.test`);
  assert.equal(r.method, 'POST');
  assert.equal(r.redirect, 'follow');
  assert.equal(header(r, 'x-a'), '1');
  assert.equal(r.url, 'https://x.test/');
  assert.deepEqual(r.ignored, ['--silent', '--show-error']);
});

test('options — corps urlencodé rendu en URLSearchParams', () => {
  const r = parseCurl('curl https://x.test -d user=bob -d lang=fr');
  assert.equal(r.body.kind, 'urlencoded');
  assert.deepEqual(r.body.pairs, [{ name: 'user', value: 'bob' }, { name: 'lang', value: 'fr' }]);
  assert.match(toFetch(r), /new URLSearchParams\(\{/);
});

test('options — --data-urlencode encode ce qu’il faut, et seulement ça', () => {
  const r = parseCurl(`curl -G https://s.test --data-urlencode 'q=café & thé'`);
  assert.equal(r.method, 'GET');
  assert.equal(r.body.kind, 'none');
  assert.ok(r.url.includes('q=caf%C3%A9%20%26%20th%C3%A9'), r.url);
  assert.ok(keys(r).includes('getBodyMoved'));
});

test('options — formulaire multipart et fichiers hors de portée du navigateur', () => {
  const r = parseCurl(`curl -F 'file=@/tmp/a.png;type=image/png' -F name=cover https://up.test/x`);
  assert.equal(r.body.kind, 'multipart');
  assert.equal(r.body.multipart[0].file, '/tmp/a.png');
  assert.equal(r.body.multipart[1].value, 'cover');
  assert.ok(keys(r).includes('formFile'));
  assert.match(toFetch(r), /new FormData\(\)/);
});

test('options — authentification de base et cookies', () => {
  const r = parseCurl(`curl -u admin:s3cret -b 'session=abc; theme=dark' https://x.test`);
  assert.equal(header(r, 'authorization'), 'Basic YWRtaW46czNjcmV0');
  assert.deepEqual(r.cookies.map((c) => c.name), ['session', 'theme']);
  assert.equal(r.credentials, 'include');
  // Cookie est un en-tête interdit au script : il doit être signalé, pas tu.
  assert.ok(keys(r).includes('cookies'));
  assert.ok(keys(r).includes('forbiddenHeaders'));
});

test('options — sans équivalent navigateur : signalées, jamais ignorées en silence', () => {
  const r = parseCurl('curl -k --proxy http://p:8080 --cert /tmp/c.pem --unix-socket /tmp/s https://x.test');
  for (const key of ['opt.insecure', 'opt.proxy', 'opt.clientCert', 'opt.unixSocket']) {
    assert.ok(keys(r).includes(key), `${key} attendu`);
  }
});

test('options — une option inconnue est nommée, pas avalée', () => {
  const r = parseCurl('curl --parallel-immediate https://x.test');
  const note = r.notes.find((n) => n.key === 'unknownOption');
  assert.equal(note.params.option, '--parallel-immediate');
});

test('options — sans -L, curl ne suit pas : redirect manual', () => {
  assert.equal(parseCurl('curl https://x.test').redirect, 'manual');
  assert.equal(parseCurl('curl -L https://x.test').redirect, 'follow');
  // `--no-location` annule un -L qui précède.
  assert.equal(parseCurl('curl -L --no-location https://x.test').redirect, 'manual');
});

/* ------------------------------- Génération ------------------------------- */

test('génération — les trois variantes portent la même requête', () => {
  const r = parseCurl(`curl -X PUT https://x.test/a -H 'X-A: 1' -d 'brut'`);
  const f = toFetch(r), x = toXhr(r), a = toAxios(r);
  for (const code of [f, x, a]) assert.ok(code.includes('https://x.test/a'), code);
  assert.match(f, /method: "PUT"/);
  assert.match(x, /xhr\.open\("PUT"/);
  assert.match(a, /method: "put"/);
});

test('génération — les en-têtes interdits sont commentés côté XHR', () => {
  const r = parseCurl(`curl https://x.test -H 'Host: autre.test' -H 'X-Ok: 1'`);
  const x = toXhr(r);
  assert.doesNotMatch(x, /setRequestHeader\("Host"/);
  assert.match(x, /setRequestHeader\("X-Ok"/);
});

test('génération — une chaîne produite reste inerte là où on la colle', () => {
  assert.equal(jsString('</script>'), '"<\\/script>"');
  assert.equal(jsString(`a"b\\c`), '"a\\"b\\\\c"');
  // U+2028 / U+2029 terminent une ligne en JavaScript : ils doivent être échappés.
  assert.equal(jsString(`a${String.fromCharCode(0x2028)}b`), '"a\\u2028b"');
  assert.ok(!jsString(`x${String.fromCharCode(0x2029)}y`).includes(String.fromCharCode(0x2029)));
});

/* -------------------------------- Masquage -------------------------------- */

test('masquage — jeton, cookie, mot de passe et paramètre d’URL', () => {
  const r = parseCurl(`curl 'https://x.test/a?access_token=zzz&page=2' -H 'Authorization: Bearer secret' -b 'session=abc' -u bob:pw -d '{"password":"hunter2","name":"Ada"}'`);
  const m = maskRequest(r);
  assert.equal(header(m, 'authorization'), MASK);
  assert.equal(m.cookies[0].value, MASK);
  assert.equal(m.auth.pass, MASK);
  assert.ok(m.url.includes(`access_token=${MASK}`), m.url);
  assert.ok(m.url.includes('page=2'), 'un paramètre anodin reste lisible');
  assert.ok(m.body.text.includes(MASK) && m.body.text.includes('Ada'), m.body.text);

  // Le masquage porte sur la copie : l'original n'est pas abîmé.
  assert.notEqual(header(r, 'authorization'), MASK);
  // Et rien du secret ne subsiste dans le code affiché.
  const code = toFetch(m);
  for (const secret of ['Bearer secret', 'hunter2', 'zzz']) assert.ok(!code.includes(secret), secret);
});

test('masquage — un corps urlencodé est masqué champ par champ', () => {
  const m = maskRequest(parseCurl('curl https://x.test -d user=bob -d api_key=zzz'));
  assert.deepEqual(m.body.pairs, [{ name: 'user', value: 'bob' }, { name: 'api_key', value: MASK }]);
});

/* ----------------------------- Entrée hostile ----------------------------- */

test('hostile — la substitution de commande est recopiée, jamais évaluée', () => {
  const r = parseCurl(`curl "https://x.test/$(rm -rf /)" -H "X: \`id\`"`);
  assert.ok(keys(r).includes('substitution'));
  assert.ok(r.url.includes('rm') || r.url.includes('%20'), r.url);
  // Rien du module ne construit de fonction : la seule preuve utile est que le
  // texte ressort tel quel, sans effet de bord observable.
  assert.equal(header(r, 'x').includes('id'), true);
});

test('hostile — les bornes refusent proprement au lieu de figer l’onglet', () => {
  assert.throws(() => parseCurl(`curl ${'x'.repeat(LIMITS.input + 1)}`), /trop longue/i);
  assert.throws(() => parseCurl(`curl ${'a '.repeat(LIMITS.tokens + 2)}`), /trop complexe/i);
  assert.throws(() => parseCurl('   '), /Rien à lire/);
  assert.throws(() => parseCurl('curl -s -L'), /Aucune URL/);
});

test('hostile — les clés de pollution de prototype restent des données', () => {
  const before = Object.prototype.polluted;
  const r = parseCurl(`curl https://x.test -H '__proto__: polluted' -d '{"__proto__":{"polluted":1}}' -F 'constructor=@/tmp/x'`);
  assert.equal(Object.prototype.polluted, before, 'Object.prototype ne doit pas bouger');
  assert.equal({}.polluted, undefined);
  // L'en-tête est conservé comme paire nommée, il ne devient jamais une clé d'objet.
  assert.equal(header(r, '__proto__'), 'polluted');
  assert.equal(Object.getPrototypeOf(r.body), Object.prototype);
  const code = toFetch(r);
  assert.ok(code.includes('"__proto__": "polluted"'), code);
});

test('hostile — une URL au schéma exotique est signalée, pas exécutée', () => {
  const r = parseCurl(`curl 'javascript:alert(1)'`);
  assert.ok(keys(r).includes('badScheme'));
  const note = r.notes.find((n) => n.key === 'badScheme');
  assert.equal(note.params.scheme, 'javascript');
  // Le code produit ne contient qu'une chaîne, jamais un appel.
  assert.match(toFetch(r), /await fetch\("javascript:alert\(1\)"/);
});

test('hostile — un guillemet resté ouvert ne fait pas dérailler la lecture', () => {
  // Un nombre impair d'apostrophes : la dernière n'est jamais refermée.
  const r = parseCurl(`curl 'https://x.test/a' -H 'X: 1`);
  assert.ok(keys(r).includes('unbalanced'));
  assert.equal(r.url, 'https://x.test/a');
  assert.equal(header(r, 'X'), '1');
});

/* ---------------------------------- i18n ---------------------------------- */

test('i18n — chaque note et chaque erreur existe dans les deux catalogues', () => {
  for (const key of NOTE_KEYS) {
    assert.ok(EN[`curl.note.${key}`], `curl.note.${key} manque en anglais`);
    assert.ok(FR[`curl.note.${key}`], `curl.note.${key} manque en français`);
  }
  for (const code of ERROR_CODES) {
    assert.ok(EN[`curl.err.${code}`], `curl.err.${code} manque en anglais`);
    assert.ok(FR[`curl.err.${code}`], `curl.err.${code} manque en français`);
  }
});

test('i18n — les messages suivent la langue, le résultat ne bouge pas', () => {
  setLang('en');
  const en = parseCurl('curl https://x.test');
  assert.throws(() => parseCurl('   '), /Nothing to read/);
  setLang('fr');
  const fr = parseCurl('curl https://x.test');
  assert.throws(() => parseCurl('   '), /Rien à lire/);
  // `key` est un identifiant stable : il ne suit pas la langue.
  assert.deepEqual(keys(en), keys(fr));
  assert.equal(en.url, fr.url);
});
