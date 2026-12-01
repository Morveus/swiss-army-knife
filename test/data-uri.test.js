/* Adresses `data:` : construction, relecture, et refus.

   Trois choses sont vérifiées ici, dans cet ordre d'importance :

   1. **L'aller-retour est exact.** Ce qui est encodé se relit octet pour
      octet, en Base64 comme en pourcent, y compris sur des octets binaires
      qui n'ont aucune représentation textuelle.
   2. **La liste blanche d'aperçu tient.** `text/html` et `image/svg+xml` n'en
      font pas partie, et aucune casse ni aucun paramètre ne les y fait entrer.
      C'est la protection qui empêche une `data:` collée de devenir du script
      exécuté dans l'origine de l'application.
   3. **Une entrée hostile est refusée, jamais absorbée.** En-tête tronqué,
      pourcent incomplet, `__proto__` dans les paramètres, taille délirante :
      chacun rend une erreur portant un `code`, sans polluer `Object.prototype`
      ni partir en boucle. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_BYTES, DEFAULT_MIME, BINARY_MIME,
  isMime, mimeFromName, extFromMime, previewKind, isSafeUrl,
  percentEncode, percentDecode, buildDataUri, parseDataUri, bytesToText,
  base64Length, htmlAttr, cssString, jsString, snippets,
} from '../public/js/lib/datauri.js';

const enc = new TextEncoder();
const codeOf = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

/* ------------------------------- types MIME ------------------------------ */

test('isMime — un token de chaque côté de la barre, rien d’autre', () => {
  for (const ok of ['text/plain', 'image/svg+xml', 'application/vnd.api+json', 'font/woff2', 'x-y/z']) {
    assert.equal(isMime(ok), true, ok);
  }
  for (const bad of ['', 'text', 'text/', '/plain', 'text plain', 'text/plain;charset=utf-8',
    'text/<script>', 'text/pl ain', null, undefined, 42, 'a/'.repeat(3)]) {
    assert.equal(isMime(bad), false, String(bad));
  }
});

test('mimeFromName et extFromMime — une table courte, un repli honnête', () => {
  assert.equal(mimeFromName('logo.PNG'), 'image/png');
  assert.equal(mimeFromName('archive.tar.gz'), BINARY_MIME);
  assert.equal(mimeFromName(''), BINARY_MIME);
  assert.equal(mimeFromName('sans-extension'), BINARY_MIME);
  assert.equal(extFromMime('image/png'), 'png');
  assert.equal(extFromMime('IMAGE/PNG; charset=utf-8'), 'png');
  assert.equal(extFromMime('application/x-inconnu'), 'bin');
});

/* --------------------------------- aperçu -------------------------------- */

test('previewKind — la liste blanche, et surtout ce qui n’y est pas', () => {
  assert.equal(previewKind('image/png'), 'image');
  assert.equal(previewKind('IMAGE/PNG'), 'image');
  assert.equal(previewKind('text/plain; charset=utf-8'), 'text');
  assert.equal(previewKind('application/json'), 'text');

  // Les deux types qui feraient de l'aperçu une exécution de script.
  for (const mime of ['text/html', 'TEXT/HTML', 'text/html;charset=utf-8',
    'image/svg+xml', 'IMAGE/SVG+XML', 'application/xhtml+xml', 'text/javascript',
    'application/pdf', 'application/octet-stream', '', null]) {
    assert.equal(previewKind(mime), null, String(mime));
  }
});

test('isSafeUrl — les schémas hostiles sont refusés, y compris déguisés', () => {
  for (const bad of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    '	javascript:alert(1)',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'data:text/html,<script>alert(1)</script>',
    'data:text/html;base64,PHNjcmlwdD4=',
    'data:image/svg+xml,<svg onload="alert(1)">',
    'data:application/pdf;base64,AAAA',
  ]) assert.equal(isSafeUrl(bad), false, bad);

  for (const ok of ['', '/js/app.js', './x.png', 'https://exemple.test/a', 'blob:null/abc',
    '#ancre', 'data:image/png;base64,iVBORw0KGgo=', 'data:text/plain,bonjour']) {
    assert.equal(isSafeUrl(ok), true, ok);
  }
});

/* ------------------------------ pourcent-codage --------------------------- */

test('percentEncode — tout ce qui pourrait changer de sens ailleurs est codé', () => {
  assert.equal(percentEncode(enc.encode('abcXYZ019-._~')), 'abcXYZ019-._~');
  assert.equal(percentEncode(enc.encode(' %#&=+"\'<>\\')), '%20%25%23%26%3D%2B%22%27%3C%3E%5C');
  assert.equal(percentEncode(enc.encode('é')), '%C3%A9');
  assert.equal(percentEncode(new Uint8Array([0, 10, 255])), '%00%0A%FF');
});

test('percentDecode — aller-retour exact, y compris sur du binaire', () => {
  const bin = new Uint8Array(512);
  for (let i = 0; i < bin.length; i++) bin[i] = (i * 7 + 3) & 0xff;
  assert.deepEqual(percentDecode(percentEncode(bin)), bin);
});

test('percentDecode — un « % » incomplet est refusé, pas deviné', () => {
  for (const bad of ['%', '%A', '%ZZ', 'abc%2', 'abc%G0']) {
    assert.equal(codeOf(() => percentDecode(bad)), 'badPercent', bad);
  }
});

/* ------------------------------- construction ----------------------------- */

test('buildDataUri — Base64 et pourcent, avec ou sans charset', () => {
  const b = enc.encode('Bonjour');
  assert.equal(buildDataUri(b, { mime: 'text/plain' }), 'data:text/plain;base64,Qm9uam91cg==');
  assert.equal(buildDataUri(b, { mime: 'text/plain', charset: 'utf-8', encoding: 'percent' }),
    'data:text/plain;charset=utf-8,Bonjour');
  assert.equal(buildDataUri(new Uint8Array(0), { mime: 'text/plain' }), 'data:text/plain;base64,');
});

test('buildDataUri — un type ou un charset invalide n’est pas recopié tel quel', () => {
  const b = enc.encode('x');
  assert.equal(codeOf(() => buildDataUri(b, { mime: 'text/plain;charset=utf-8' })), 'badMime');
  assert.equal(codeOf(() => buildDataUri(b, { mime: 'text/html" onload="alert(1)' })), 'badMime');
  assert.equal(codeOf(() => buildDataUri(b, { mime: 'text/plain', charset: 'utf-8"><script>' })), 'badCharset');
  assert.equal(codeOf(() => buildDataUri('pas des octets', { mime: 'text/plain' })), 'notBytes');
});

test('base64Length — le gonflement d’environ un tiers, annoncé avant de coder', () => {
  assert.equal(base64Length(0), 0);
  assert.equal(base64Length(1), 4);
  assert.equal(base64Length(3), 4);
  assert.equal(base64Length(3000), 4000);
  assert.ok(base64Length(9000) / 9000 - 1 - 1 / 3 < 1e-9);
});

/* -------------------------------- relecture ------------------------------- */

test('parseDataUri — en-tête complet, en-tête vide, casse et espaces', () => {
  const a = parseDataUri('data:image/PNG;base64,iVBORw0KGgo=');
  assert.equal(a.mime, 'image/png');
  assert.equal(a.base64, true);
  assert.equal(a.bytes.length, 8);

  const b = parseDataUri('  data:,bonjour  ');
  assert.equal(b.mime, DEFAULT_MIME);
  assert.equal(b.base64, false);
  assert.equal(bytesToText(b.bytes), 'bonjour');

  const c = parseDataUri('data:text/plain;charset=UTF-8;base64,Qm9uam91cg==');
  assert.equal(c.charset, 'UTF-8');
  assert.equal(c.params.charset, 'UTF-8');
  assert.equal(bytesToText(c.bytes), 'Bonjour');
});

test('parseDataUri — l’aller-retour rend les octets de départ', () => {
  const bin = new Uint8Array([0, 1, 127, 128, 200, 255, 10, 13]);
  for (const encoding of ['base64', 'percent']) {
    const uri = buildDataUri(bin, { mime: 'application/octet-stream', encoding });
    const back = parseDataUri(uri);
    assert.equal(back.mime, 'application/octet-stream');
    assert.equal(back.base64, encoding === 'base64');
    assert.deepEqual(back.bytes, bin);
  }
});

test('parseDataUri — les entrées malformées portent un code, sans exception opaque', () => {
  assert.equal(codeOf(() => parseDataUri('')), 'empty');
  assert.equal(codeOf(() => parseDataUri('   ')), 'empty');
  assert.equal(codeOf(() => parseDataUri(null)), 'empty');
  assert.equal(codeOf(() => parseDataUri('https://exemple.test/a.png')), 'notDataUri');
  assert.equal(codeOf(() => parseDataUri('javascript:alert(1)')), 'notDataUri');
  assert.equal(codeOf(() => parseDataUri('data:text/plain;base64')), 'noComma');
  assert.equal(codeOf(() => parseDataUri('data:pas-un-type,x')), 'badMime');
  assert.equal(codeOf(() => parseDataUri('data:text/plain;=vide,x')), 'badParam');
  assert.equal(codeOf(() => parseDataUri('data:text/plain;base64,***')), 'b64Alphabet');
  assert.equal(codeOf(() => parseDataUri('data:text/plain,%2')), 'badPercent');
  assert.equal(codeOf(() => parseDataUri(`data:text/plain;${'a=b;'.repeat(20)}base64,`)), 'tooManyParams');
});

/* ------------------------------ entrée hostile ---------------------------- */

test('hostile — un paramètre nommé __proto__ ne pollue pas Object.prototype', () => {
  assert.equal(codeOf(() => parseDataUri('data:text/plain;__proto__=pollué,x')), 'badParam');
  assert.equal(codeOf(() => parseDataUri('data:text/plain;constructor=x,y')), 'badParam');
  assert.equal(codeOf(() => parseDataUri('data:text/plain;prototype=x,y')), 'badParam');
  assert.equal({}.pollué, undefined);
  assert.equal(Object.prototype.pollué, undefined);

  // Un paramètre légitime vit dans un objet sans prototype : rien n'y est
  // hérité, donc aucune clé ne peut être confondue avec une méthode.
  const { params } = parseDataUri('data:text/plain;charset=utf-8,x');
  assert.equal(Object.getPrototypeOf(params), null);
  assert.equal(params.toString, undefined);
});

test('hostile — une adresse démesurée est refusée avant tout décodage', () => {
  const t0 = Date.now();
  assert.equal(codeOf(() => parseDataUri(`data:text/plain,${'A'.repeat(40 * 1024 * 1024)}`)), 'uriTooLong');
  assert.ok(Date.now() - t0 < 5000, 'le refus doit être immédiat, pas après décodage');
  assert.equal(codeOf(() => buildDataUri(new Uint8Array(MAX_BYTES + 1), { mime: 'text/plain' })), 'tooBig');
  // Le plafond de sortie est plus bas que celui de l'entrée : une `data:`
  // acceptable en longueur peut malgré tout produire trop d'octets.
  assert.equal(codeOf(() => parseDataUri('data:text/plain,AAAA', { maxBytes: 2 })), 'tooBig');
});

test('hostile — un en-tête fabriqué pour le retour arrière ne fait pas boucler', () => {
  const t0 = Date.now();
  assert.equal(codeOf(() => parseDataUri(`data:${'a'.repeat(5000)},x`)), 'badMime');
  assert.equal(codeOf(() => parseDataUri(`data:${'a/'.repeat(2000)}b,x`)), 'badMime');
  assert.ok(Date.now() - t0 < 2000, 'aucun retour arrière explosif');
});

test('hostile — des octets qui ne sont pas du texte ne sont pas affichés comme tel', () => {
  const { bytes } = parseDataUri('data:text/plain;base64,/w==');   // 0xFF seul
  assert.equal(codeOf(() => bytesToText(bytes)), 'notText');
});

/* ----------------------------- formes à coller ---------------------------- */

test('échappement — un attribut, un url() et une chaîne JS restent clos', () => {
  assert.equal(htmlAttr('a"b<c>&d'), 'a&quot;b&lt;c&gt;&amp;d');
  assert.equal(cssString('a"b\\c'), 'a\\"b\\\\c');
  assert.equal(jsString('a"b\\c'), 'a\\"b\\\\c');
  assert.equal(jsString('</script><img>'), '<\\/script><img>');
  assert.equal(jsString('a\nb'), 'a\\nb');
});

test('snippets — img pour une image de la liste blanche, lien pour le reste', () => {
  const png = snippets('data:image/png;base64,AAA', 'image/png');
  assert.equal(png.html, '<img src="data:image/png;base64,AAA" alt="">');
  assert.equal(png.css, 'background-image: url("data:image/png;base64,AAA");');
  assert.equal(png.js, 'const dataUri = "data:image/png;base64,AAA";');

  // Un SVG n'est pas dans la liste blanche : il ne devient pas une `img`.
  const svg = snippets('data:image/svg+xml,%3Csvg%3E', 'image/svg+xml');
  assert.match(svg.html, /^<a href="data:image\/svg\+xml,%3Csvg%3E" download>/);

  // Et l'échappement tient même si le type ment sur le contenu de l'adresse.
  const hostile = snippets('data:image/png;base64,A" onerror="alert(1)', 'image/png');
  assert.ok(!hostile.html.includes('" onerror="'));
  assert.ok(hostile.html.includes('&quot; onerror=&quot;'));
});
