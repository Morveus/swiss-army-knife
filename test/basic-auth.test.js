/* L'en-tête `Authorization: Basic` (RFC 7617), aller et retour.

   Ce que ces tests tiennent : l'encodage UTF-8 explicite, le deux-points
   refusé dans l'identifiant mais admis dans le mot de passe, les formes
   dérivées qui ne peuvent pas s'échapper de leur littéral, et les entrées
   hostiles qui doivent refuser proprement au lieu de planter ou de figer. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_FIELD, MAX_INPUT, ERROR_CODES, WARNING_CODES,
  encodeCredentials, headerLine, shellQuote, curlCommand, jsString,
  fetchSnippet, urlForm, decodeHeader, inspect, build,
} from '../public/js/lib/basic-auth.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

/* ------------------------------- Encodage -------------------------------- */

test('encodage — le vecteur de la RFC 7617', () => {
  // RFC 7617, section 2 : Aladdin / open sesame.
  assert.equal(encodeCredentials('Aladdin', 'open sesame'), 'QWxhZGRpbjpvcGVuIHNlc2FtZQ==');
  assert.equal(
    headerLine(encodeCredentials('Aladdin', 'open sesame')),
    'Authorization: Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==',
  );
});

test('encodage — UTF-8 explicite, pas de repli sur les octets bruts', () => {
  // « café » en UTF-8 fait cinq octets ; en ISO-8859-1 il en ferait quatre.
  const b64 = encodeCredentials('café', 'clé');
  assert.equal(b64, Buffer.from('café:clé', 'utf8').toString('base64'));
  const back = decodeHeader(b64);
  assert.equal(back.user, 'café');
  assert.equal(back.password, 'clé');
  assert.equal(back.utf8, true);
});

test('encodage — le deux-points est interdit dans l’identifiant, permis dans le mot de passe', () => {
  assert.equal(code(() => encodeCredentials('a:b', 'x')), 'colonInUser');
  const b64 = encodeCredentials('alice', 'a:b:c');
  const back = decodeHeader(b64);
  assert.equal(back.user, 'alice');
  assert.equal(back.password, 'a:b:c');          // seul le premier sépare
  assert.ok(back.warnings.includes('colonInPassword'));
});

test('encodage — mot de passe vide et identifiant vide restent encodables', () => {
  assert.equal(decodeHeader(encodeCredentials('alice', '')).password, '');
  assert.equal(decodeHeader(encodeCredentials('', 'secret')).user, '');
  assert.ok(inspect('alice', '').includes('emptyPassword'));
  assert.ok(inspect('', 'secret').includes('emptyUser'));
});

/* -------------------------------- Lecture -------------------------------- */

test('lecture — la ligne entière, le schéma seul, ou la valeur nue', () => {
  const expected = { user: 'Aladdin', password: 'open sesame' };
  for (const input of [
    'Authorization: Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==',
    'authorization:Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==',
    'Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==',
    'basic   QWxhZGRpbjpvcGVuIHNlc2FtZQ==',
    'QWxhZGRpbjpvcGVuIHNlc2FtZQ==',
    '  QWxhZGRpbjpvcGVu\n  IHNlc2FtZQ==  ',        // collage multiligne
  ]) {
    const got = decodeHeader(input);
    assert.equal(got.user, expected.user, input);
    assert.equal(got.password, expected.password, input);
    assert.equal(got.credentials, 'QWxhZGRpbjpvcGVuIHNlc2FtZQ==', input);
  }
});

test('lecture — un autre schéma est nommé, pas décodé au hasard', () => {
  assert.equal(code(() => decodeHeader('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9')), 'otherScheme');
  assert.equal(code(() => decodeHeader('Digest username="alice", realm="x"')), 'otherScheme');
});

test('lecture — refus propres', () => {
  assert.equal(code(() => decodeHeader('')), 'empty');
  assert.equal(code(() => decodeHeader('   \n  ')), 'empty');
  assert.equal(code(() => decodeHeader('Authorization: Basic ')), 'empty');
  assert.equal(code(() => decodeHeader('Basic !!!!')), 'badB64');
  // Base64 valide, mais aucun deux-points une fois décodé.
  assert.equal(code(() => decodeHeader(Buffer.from('alice', 'utf8').toString('base64'))), 'noColon');
});

test('lecture — décodage non UTF-8 : repli ISO-8859-1 et signalement', () => {
  // 0xFF n'est un début de séquence UTF-8 valide dans aucun cas.
  const b64 = Buffer.from([0x61, 0x3a, 0xff, 0xfe]).toString('base64');
  const got = decodeHeader(b64);
  assert.equal(got.utf8, false);
  assert.ok(got.warnings.includes('notUtf8'));
  assert.equal(got.user, 'a');
  assert.equal(got.password, '\u00ff\u00fe');    // un octet, un caractère
});

test('lecture — les constats invisibles sont remontés', () => {
  const withControl = Buffer.from('ali\u0007ce: secret ', 'utf8').toString('base64');
  const got = decodeHeader(withControl);
  assert.ok(got.warnings.includes('controlChars'));
  assert.ok(got.warnings.includes('edgeSpace'));
  assert.ok(!got.warnings.includes('notUtf8'));
});

/* ---------------------------- Formes dérivées ----------------------------- */

test('shellQuote — rien ne s’échappe du littéral, apostrophes comprises', () => {
  assert.equal(shellQuote('abc'), "'abc'");
  assert.equal(shellQuote("a'b"), "'a'\\''b'");
  // Une tentative d'injection reste un seul argument, inerte.
  const q = shellQuote("x'; rm -rf / #");
  assert.ok(q.startsWith("'") && q.endsWith("'"));
  assert.ok(!/[^\\]'[^\\']/.test(q.slice(1, -1).replace(/'\\''/g, '')));
  assert.equal(
    curlCommand("a'b", 'p:q', 'https://x.example/'),
    "curl -u 'a'\\''b:p:q' 'https://x.example/'",
  );
});

test('jsString — le littéral reste inerte partout où il est collé', () => {
  assert.equal(jsString('a"b'), '"a\\"b"');
  assert.ok(!jsString('</script>').includes('</'));
  assert.ok(!jsString(`x${String.fromCharCode(0x2028)}y`).includes(String.fromCharCode(0x2028)));
});

test('fetch — l’en-tête est posé déjà encodé', () => {
  const snippet = fetchSnippet('QWxhZGRpbjpvcGVu', 'https://x.example/a?b=1');
  assert.ok(snippet.includes('await fetch("https://x.example/a?b=1"'));
  assert.ok(snippet.includes('Authorization: "Basic QWxhZGRpbjpvcGVu"'));
});

test('urlForm — encodage systématique, et rien d’autre que http(s)', () => {
  assert.equal(
    urlForm('a b', 'p@ss/word', 'https://hote.example/chemin?q=1#f'),
    'https://a%20b:p%40ss%2Fword@hote.example/chemin?q=1#f',
  );
  assert.equal(urlForm('alice', '', 'http://hote.example/'), 'http://alice@hote.example/');
  // Un schéma dangereux ne doit jamais ressortir sous forme d'URL cliquable.
  assert.equal(urlForm('a', 'b', 'javascript:alert(1)'), null);
  assert.equal(urlForm('a', 'b', 'data:text/html,<script>'), null);
  assert.equal(urlForm('a', 'b', 'pas une url'), null);
});

test('build — le chemin aller complet', () => {
  const r = build('Aladdin', 'open sesame', 'https://x.example/');
  assert.equal(r.credentials, 'QWxhZGRpbjpvcGVuIHNlc2FtZQ==');
  assert.equal(r.header, 'Authorization: Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==');
  assert.equal(r.curl, "curl -u 'Aladdin:open sesame' 'https://x.example/'");
  assert.ok(r.url.startsWith('https://Aladdin:open%20sesame@x.example/'));  // audit-allow : le couple de la RFC 7617, sur un domaine d'exemple réservé
  assert.deepEqual(r.warnings, []);
});

/* ----------------------------- Entrée hostile ----------------------------- */

test('entrée hostile — les bornes tiennent et le refus est immédiat', () => {
  const huge = 'A'.repeat(MAX_INPUT + 1);
  const started = Date.now();
  assert.equal(code(() => decodeHeader(huge)), 'inputTooLong');
  assert.equal(code(() => encodeCredentials('a'.repeat(MAX_FIELD + 1), 'x')), 'fieldTooLong');
  assert.equal(code(() => encodeCredentials('a', 'x'.repeat(MAX_FIELD + 1))), 'fieldTooLong');
  assert.ok(Date.now() - started < 1000, 'le refus doit être immédiat, pas quadratique');

  // Juste sous la borne, ça passe : le plafond n'est pas une approximation.
  assert.equal(typeof encodeCredentials('a'.repeat(MAX_FIELD), 'x'), 'string');
});

test('entrée hostile — pollution de prototype et entrées de travers', () => {
  const b64 = Buffer.from('__proto__:{"polluted":true}', 'utf8').toString('base64');
  const got = decodeHeader(b64);
  assert.equal(got.user, '__proto__');
  assert.equal(got.password, '{"polluted":true}');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  // Rien de ce qui est rendu n'hérite d'un prototype trafiqué non plus.
  assert.equal(code(() => decodeHeader(null)), 'empty');
  assert.equal(code(() => decodeHeader(undefined)), 'empty');
  assert.equal(encodeCredentials(null, undefined), Buffer.from(':', 'utf8').toString('base64'));
});

test('entrée hostile — du balisage reste du texte, pas du balisage', () => {
  const payload = '<img src=x onerror=alert(1)>';
  const b64 = Buffer.from(`${payload}:${payload}`, 'utf8').toString('base64');
  const got = decodeHeader(b64);
  assert.equal(got.user, payload);
  assert.equal(got.password, payload);
  // La forme dérivée, elle, est bien neutralisée.
  assert.ok(!jsString(payload).includes('</'));
});

/* --------------------------------- i18n ---------------------------------- */

test('i18n — chaque code d’erreur et d’avertissement a son message', () => {
  for (const c of ERROR_CODES) {
    assert.ok(EN[`basic.err.${c}`], `basic.err.${c} manquant en anglais`);
    assert.ok(FR[`basic.err.${c}`], `basic.err.${c} manquant en français`);
  }
  for (const c of WARNING_CODES) {
    assert.ok(EN[`basic.warn.${c}`], `basic.warn.${c} manquant en anglais`);
    assert.ok(FR[`basic.warn.${c}`], `basic.warn.${c} manquant en français`);
  }
});
