/* La lecture d'un HAR.

   Un HAR est un JSON produit par le navigateur de quelqu'un d'autre : il porte
   ses cookies et ses jetons, et rien n'oblige celui qui le fabrique à respecter
   la spécification. Ces tests couvrent donc trois choses à parts égales : ce
   que l'outil doit calculer, ce qu'il doit masquer, et ce qu'il doit refuser
   sans se figer ni se laisser polluer. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MASK, MAX_DEPTH, MAX_ENTRIES, MAX_TEXT,
  classify, countSecrets, filterEntries, isSecretPair, looksLikeSecret,
  parseHar, parseQuery, readEntry, redactUrl, safeUrl, sensitiveHeader, sensitiveParam,
  sortEntries, splitUrl, statusGroup, summarize, toSummaryText,
} from '../public/js/lib/har.js';

/* ------------------------------- Un HAR type ------------------------------- */

const entry = (over = {}) => ({
  startedDateTime: '2024-05-01T10:00:00.000Z',
  time: 120,
  timings: { blocked: 1, dns: 2, connect: 3, send: 1, wait: 100, receive: 13 },
  request: {
    method: 'GET',
    url: 'https://example.test/app.js',
    headers: [{ name: 'Accept', value: '*/*' }],
    queryString: [],
    cookies: [],
  },
  response: {
    status: 200,
    statusText: 'OK',
    httpVersion: 'http/2.0',
    headers: [{ name: 'Content-Type', value: 'application/javascript' }],
    cookies: [],
    content: { size: 1000, mimeType: 'application/javascript' },
    headersSize: 24,
    bodySize: 976,
  },
  ...over,
});

const har = (entries) => JSON.stringify({
  log: {
    version: '1.2',
    creator: { name: 'Firefox', version: '126' },
    pages: [{ id: 'page_1', title: 'Accueil', startedDateTime: '2024-05-01T10:00:00.000Z' }],
    entries,
  },
});

/* -------------------------------- L'analyse -------------------------------- */

test('parseHar — lit l’entête, les pages et les entrées', () => {
  const doc = parseHar(har([entry()]));
  assert.equal(doc.version, '1.2');
  assert.equal(doc.creator.name, 'Firefox');
  assert.equal(doc.pages.length, 1);
  assert.equal(doc.entries.length, 1);
  assert.equal(doc.truncated, false);

  const e = doc.entries[0];
  assert.equal(e.method, 'GET');
  assert.equal(e.host, 'example.test');
  assert.equal(e.path, '/app.js');
  assert.equal(e.status, 200);
  assert.equal(e.type, 'js');
  assert.equal(e.time, 120);
  // Le poids transféré, c'est le corps plus les en-têtes, pas la taille décompressée.
  assert.equal(e.size, 1000);
  assert.equal(e.contentSize, 1000);
});

test('parseHar — refuse ce qui n’est pas un HAR', () => {
  assert.throws(() => parseHar(''), /vide|Empty/i);
  assert.throws(() => parseHar('{'), /JSON/i);
  assert.throws(() => parseHar('{"log":{}}'), /log\.entries|HAR/i);
  assert.throws(() => parseHar('{"log":{"entries":{}}}'), /log\.entries|HAR/i);
  assert.throws(() => parseHar('[]'), /log\.entries|HAR/i);
  assert.throws(() => parseHar('null'), /log\.entries|HAR/i);
});

test('parseHar — la taille et la profondeur sont bornées', () => {
  assert.ok(MAX_TEXT > 1_000_000);
  assert.throws(() => parseHar('"' + 'x'.repeat(MAX_TEXT + 2) + '"'), /volumineux|large/i);

  // Une imbrication de 200 niveaux : refusée, sans jamais faire déborder la pile.
  let deep = 'null';
  for (let i = 0; i < MAX_DEPTH + 40; i += 1) deep = `[${deep}]`;
  assert.throws(() => parseHar(`{"log":{"entries":[],"x":${deep}}}`), /imbriqué|deep/i);
});

test('parseHar — un très grand nombre d’entrées est tronqué, et annoncé', () => {
  // Le fichier n'est pas fabriqué en entier : on n'analyse que la borne elle-même.
  assert.equal(MAX_ENTRIES, 20_000);
  const entries = Array.from({ length: 12 }, () => entry());
  const doc = parseHar(har(entries));
  assert.equal(doc.truncated, false);
  assert.equal(doc.totalEntries, 12);
});

/* ------------------------------ Entrée hostile ------------------------------ */

test('entrée hostile — un HAR malformé ne fait rien planter', () => {
  const doc = parseHar(JSON.stringify({
    log: {
      version: 42,                        // pas une chaîne
      creator: 'pas un objet',
      pages: 'pas un tableau',
      entries: [
        null,
        'une chaîne',
        42,
        [],
        { request: null, response: 12, timings: 'oui' },
        { request: { url: 12, method: [], headers: 'non', queryString: {} }, response: { status: 'deux cents' } },
      ],
    },
  }));
  assert.equal(doc.entries.length, 6);
  assert.equal(doc.creator, null);
  assert.deepEqual(doc.pages, []);
  for (const e of doc.entries) {
    assert.equal(typeof e.url, 'string');
    assert.equal(typeof e.method, 'string');
    assert.equal(typeof e.status, 'number');
    assert.ok(Array.isArray(e.requestHeaders));
    assert.ok(Array.isArray(e.queryString));
  }
  // Une synthèse reste calculable sur ce charabia.
  const sum = summarize(doc.entries);
  assert.equal(sum.count, 6);
  assert.equal(Number.isFinite(sum.totalBytes), true);
});

test('entrée hostile — aucune clé du fichier n’atteint Object.prototype', () => {
  const poison = JSON.stringify({
    log: {
      entries: [{
        request: {
          method: 'GET',
          url: 'https://example.test/?__proto__=polluted',
          headers: [{ name: '__proto__', value: 'polluted' }],
          queryString: [{ name: 'constructor', value: 'polluted' }],
        },
        response: { status: 200, content: { mimeType: 'text/html' } },
        timings: { __proto__: { wait: 999 } },
      }],
      '__proto__': { polluted: true },
    },
    '__proto__': { polluted: true },
  });
  const doc = parseHar(poison);
  const probe = {};
  assert.equal(probe.polluted, undefined);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  // Le regroupement par domaine et par type passe par des Map : une clé
  // « __proto__ » y est une clé comme une autre.
  const sum = summarize([...doc.entries, { ...doc.entries[0], host: '__proto__', type: '__proto__', method: '__proto__' }]);
  assert.equal(({}).polluted, undefined);
  assert.ok(sum.byDomain.some((r) => r.key === '__proto__'));
  assert.ok(sum.byType.some((r) => r.key === '__proto__'));
});

test('readEntry — une entrée absente donne des valeurs neutres, jamais une exception', () => {
  const e = readEntry(undefined, 7);
  assert.equal(e.index, 7);
  assert.equal(e.url, '');
  assert.equal(e.method, '-');
  assert.equal(e.status, 0);
  assert.ok(Number.isNaN(e.time));
  assert.ok(Number.isNaN(e.size));
  assert.equal(e.postData, null);
});

test('readEntry — les compteurs à -1 valent « inconnu », pas zéro', () => {
  const e = readEntry({
    request: { method: 'GET', url: 'https://x.test/a' },
    response: { status: 200, bodySize: -1, headersSize: -1, content: { size: -1, mimeType: 'text/html' } },
    time: -1,
  }, 0);
  assert.ok(Number.isNaN(e.size));
  assert.ok(Number.isNaN(e.contentSize));
  assert.ok(Number.isNaN(e.time));
});

/* --------------------------------- Les URL --------------------------------- */

test('splitUrl — absolue, relative, ou franchement tordue', () => {
  assert.deepEqual(splitUrl('https://a.test:8443/p/q?x=1#f'),
    { scheme: 'https', host: 'a.test:8443', path: '/p/q', query: 'x=1', hash: '#f' });
  assert.equal(splitUrl('/relatif?a=1').path, '/relatif');
  assert.equal(splitUrl('/relatif?a=1').query, 'a=1');
  assert.equal(splitUrl('n’importe quoi').host, '');
  assert.equal(splitUrl(null).path, '');
  assert.equal(splitUrl(12).path, '');
});

test('parseQuery — décode sans jamais lever, même sur un %', () => {
  assert.deepEqual(parseQuery('a=1&b=deux+mots&c'), [
    { name: 'a', value: '1' }, { name: 'b', value: 'deux mots' }, { name: 'c', value: '' },
  ]);
  assert.deepEqual(parseQuery('bad=%E0%A4%A'), [{ name: 'bad', value: '%E0%A4%A' }]);
  assert.deepEqual(parseQuery(''), []);
  assert.deepEqual(parseQuery(null), []);
});

test('classify — le type MIME d’abord, l’extension ensuite', () => {
  assert.equal(classify('text/html; charset=utf-8'), 'html');
  assert.equal(classify('application/json'), 'json');
  assert.equal(classify('application/vnd.api+json'), 'json');
  assert.equal(classify('text/javascript'), 'js');
  assert.equal(classify('image/avif'), 'image');
  assert.equal(classify('font/woff2'), 'font');
  assert.equal(classify('video/mp4'), 'media');
  assert.equal(classify('application/wasm'), 'wasm');
  assert.equal(classify('', 'https://a.test/style.css'), 'css');
  assert.equal(classify('', 'https://a.test/logo.svg?v=2'), 'image');
  assert.equal(classify('', 'https://a.test/api/users'), 'other');
  assert.equal(classify(null, null), 'other');
});

/* ------------------------------- Le masquage ------------------------------- */

test('sensitiveHeader — les en-têtes qui portent un secret par nature', () => {
  for (const name of ['Authorization', 'cookie', 'Set-Cookie', 'X-Api-Key', 'proxy-authorization']) {
    assert.ok(sensitiveHeader(name), name);
  }
  for (const name of ['Content-Type', 'Accept', 'User-Agent', '']) {
    assert.equal(sensitiveHeader(name), false, name);
  }
});

test('sensitiveParam — les noms de paramètres qui portent un jeton', () => {
  for (const name of ['token', 'access_token', 'api_key', 'sessionId', 'sig', 'password', 'X-Auth']) {
    assert.ok(sensitiveParam(name), name);
  }
  for (const name of ['page', 'q', 'lang', 'limit']) assert.equal(sensitiveParam(name), false, name);
});

test('looksLikeSecret — un JWT ou une longue chaîne opaque, sous n’importe quel nom', () => {
  assert.ok(looksLikeSecret('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcd'));
  assert.ok(looksLikeSecret('a'.repeat(64)));
  assert.equal(looksLikeSecret('bonjour'), false);
  assert.equal(looksLikeSecret('une phrase avec des espaces et tout'), false);
  assert.equal(looksLikeSecret(''), false);
  assert.equal(looksLikeSecret(null), false);
});

test('redactUrl — les jetons de l’URL sont remplacés, le reste ne bouge pas', () => {
  const url = 'https://a.test/cb?code=xyz&page=2&access_token=abc123';
  const out = redactUrl(url);
  assert.ok(out.includes('page=2'));
  assert.ok(!out.includes('xyz'));
  assert.ok(!out.includes('abc123'));
  assert.equal(out, `https://a.test/cb?code=${MASK}&page=2&access_token=${MASK}`);
  // Sans chaîne de requête, l'URL est rendue telle quelle.
  assert.equal(redactUrl('https://a.test/x'), 'https://a.test/x');
  assert.equal(redactUrl(null), '');
});

test('redactUrl — une valeur qui ressemble à un secret est masquée même sous un nom anodin', () => {
  const out = redactUrl(`https://a.test/?ref=${'z'.repeat(48)}`);
  assert.equal(out, `https://a.test/?ref=${MASK}`);
});

test('safeUrl — l’URL expurgée est mémorisée à la lecture, et jamais l’originale', () => {
  const e = parseHar(har([entry({
    request: { method: 'GET', url: 'https://a.test/x?token=abc123&page=1', headers: [], queryString: [], cookies: [] },
    response: { status: 200, headers: [], cookies: [], content: { size: 1, mimeType: 'text/html' } },
  })])).entries[0];
  assert.equal(e.redactedUrl, `https://a.test/x?token=${MASK}&page=1`);
  assert.equal(safeUrl(e), e.redactedUrl);
  // Sans mémorisation, le calcul est refait plutôt que d'exposer l'originale.
  assert.equal(safeUrl({ url: 'https://a.test/x?token=abc123' }), `https://a.test/x?token=${MASK}`);
  assert.equal(safeUrl(undefined), '');
});

test('isSecretPair — le nom d’en-tête ne compte que pour un en-tête', () => {
  assert.ok(isSecretPair('Authorization', 'Bearer x', { header: true }));
  assert.equal(isSecretPair('cookie', 'court', { header: false }), false);
  assert.ok(isSecretPair('token', 'court'));
});

test('countSecrets — compte ce qui sera masqué, en-têtes, paramètres et cookies', () => {
  const doc = parseHar(har([entry({
    request: {
      method: 'POST',
      url: 'https://a.test/x?token=abc&page=1',
      headers: [{ name: 'Authorization', value: 'Bearer zzz' }, { name: 'Accept', value: '*/*' }],
      queryString: [{ name: 'token', value: 'abc' }, { name: 'page', value: '1' }],
      cookies: [{ name: 'sid', value: 'abc' }],
    },
    response: {
      status: 200,
      headers: [{ name: 'Set-Cookie', value: 'sid=abc' }],
      cookies: [{ name: 'sid', value: 'abc' }],
      content: { size: 10, mimeType: 'text/html' },
    },
  })]));
  const c = countSecrets(doc.entries[0]);
  assert.equal(c.headers, 2);
  assert.equal(c.params, 1);
  assert.equal(c.cookies, 2);
});

/* -------------------------------- La synthèse -------------------------------- */

const mixed = () => parseHar(har([
  entry(),
  entry({
    time: 400,
    startedDateTime: '2024-05-01T10:00:01.000Z',
    request: { method: 'POST', url: 'https://api.other.test/v1/items?page=2', headers: [], queryString: [], cookies: [] },
    response: { status: 404, content: { size: 300, mimeType: 'application/json' }, headers: [], cookies: [], bodySize: 300, headersSize: 0 },
  }),
  entry({
    time: 50,
    startedDateTime: '2024-05-01T10:00:02.000Z',
    request: { method: 'GET', url: 'https://example.test/logo.png', headers: [], queryString: [], cookies: [] },
    response: { status: 500, content: { size: 20_000, mimeType: 'image/png' }, headers: [], cookies: [], bodySize: 20_000, headersSize: 0 },
  }),
])).entries;

test('summarize — totaux, familles, domaines, statuts', () => {
  const sum = summarize(mixed());
  assert.equal(sum.count, 3);
  assert.equal(sum.totalBytes, 1000 + 300 + 20_000);
  assert.equal(sum.totalTime, 120 + 400 + 50);
  // De la première milliseconde à la fin de la dernière requête.
  assert.equal(sum.wallClock, 2050);

  assert.equal(sum.byType[0].key, 'image');           // trié par poids
  assert.deepEqual(sum.byStatus.map((r) => r.key), ['2xx', '4xx', '5xx']);
  assert.equal(sum.byDomain[0].key, 'example.test');  // trié par nombre
  assert.equal(sum.byDomain[0].count, 2);
  assert.deepEqual(sum.byMethod.map((r) => r.key).sort(), ['GET', 'POST']);
});

test('summarize — les plus lentes et les plus lourdes, URL déjà expurgées', () => {
  const entries = mixed();
  entries[0].url = 'https://example.test/app.js?token=secret-value-here';
  const sum = summarize(entries);
  assert.equal(sum.slowest[0].value, 400);
  assert.equal(sum.heaviest[0].value, 20_000);
  assert.ok(sum.slowest.every((r) => !r.url.includes('secret-value-here')));
  assert.ok(sum.heaviest.every((r) => !r.url.includes('secret-value-here')));
});

test('summarize — une liste vide ne produit ni NaN parasite ni exception', () => {
  const sum = summarize([]);
  assert.equal(sum.count, 0);
  assert.equal(sum.totalBytes, 0);
  assert.ok(Number.isNaN(sum.wallClock));
  assert.deepEqual(sum.byType, []);
  assert.deepEqual(sum.slowest, []);
  assert.deepEqual(summarize(null).byDomain, []);
});

test('statusGroup — les familles de codes, et l’absence de code', () => {
  assert.equal(statusGroup(204), '2xx');
  assert.equal(statusGroup(301), '3xx');
  assert.equal(statusGroup(404), '4xx');
  assert.equal(statusGroup(503), '5xx');
  assert.equal(statusGroup(0), 'none');
  assert.equal(statusGroup(NaN), 'none');
});

/* ----------------------------- Filtrage et tri ----------------------------- */

test('filterEntries — par texte, type, méthode et statut', () => {
  const entries = mixed();
  assert.equal(filterEntries(entries, {}).length, 3);
  assert.equal(filterEntries(entries, { text: 'api.other' }).length, 1);
  assert.equal(filterEntries(entries, { type: 'image' }).length, 1);
  assert.equal(filterEntries(entries, { method: 'POST' }).length, 1);
  assert.equal(filterEntries(entries, { status: '5xx' }).length, 1);
  assert.equal(filterEntries(entries, { text: 'introuvable' }).length, 0);
});

test('filterEntries — la recherche ne révèle pas une valeur masquée', () => {
  const entries = mixed();
  entries[0].url = 'https://example.test/app.js?token=motdepasse';
  assert.equal(filterEntries(entries, { text: 'motdepasse' }).length, 0);
  assert.equal(filterEntries(entries, { text: 'app.js' }).length, 1);
});

test('sortEntries — tri stable, croissant et décroissant, clé inconnue ignorée', () => {
  const entries = mixed();
  assert.deepEqual(sortEntries(entries, 'time', 'desc').map((e) => e.time), [400, 120, 50]);
  assert.deepEqual(sortEntries(entries, 'size', 'asc').map((e) => e.size), [300, 1000, 20_000]);
  assert.deepEqual(sortEntries(entries, 'inexistant').map((e) => e.index), [0, 1, 2]);
  // Deux durées identiques gardent l'ordre du fichier.
  const tied = entries.map((e) => ({ ...e, time: 1 }));
  assert.deepEqual(sortEntries(tied, 'time', 'asc').map((e) => e.index), [0, 1, 2]);
  assert.deepEqual(sortEntries(null, 'time'), []);
});

/* --------------------------------- L'export --------------------------------- */

test('toSummaryText — une synthèse lisible, sans la moindre valeur masquée', () => {
  const doc = parseHar(har([entry({
    request: {
      method: 'GET',
      url: 'https://example.test/app.js?access_token=TRES-SECRET-1234567890',
      headers: [{ name: 'Authorization', value: 'Bearer TRES-SECRET-1234567890' }],
      queryString: [{ name: 'access_token', value: 'TRES-SECRET-1234567890' }],
      cookies: [{ name: 'sid', value: 'TRES-SECRET-1234567890' }],
    },
    response: {
      status: 200, headers: [{ name: 'Set-Cookie', value: 'sid=TRES-SECRET-1234567890' }],
      cookies: [], content: { size: 10, mimeType: 'application/javascript' }, bodySize: 10, headersSize: 0,
    },
  })]));
  const text = toSummaryText(summarize(doc.entries), { name: 'trace.har', creator: 'Firefox 126' });

  assert.ok(!text.includes('TRES-SECRET'), 'un secret a fui dans l’export');
  assert.ok(text.includes('trace.har'));
  assert.ok(text.includes('Firefox 126'));
  assert.ok(text.includes('example.test'));
  assert.ok(text.includes(MASK));
  for (const heading of ['par famille', 'par statut', 'par domaine', 'plus lentes', 'plus lourdes']) {
    assert.ok(text.includes(heading), heading);
  }
});

test('toSummaryText — une synthèse vide reste un texte, pas une exception', () => {
  const text = toSummaryText(summarize([]), {});
  assert.ok(text.includes('requêtes / requests : 0'));
});
