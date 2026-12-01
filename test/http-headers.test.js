/* Analyseur d'en-têtes HTTP.

   Ce qui est vérifié ici n'est pas « le bloc s'affiche », mais les trois
   choses qu'on ne voit pas à l'œil : le découpage de ce qui n'a pas été écrit
   par nous (replis, répétitions, lignes bancales, pseudo-en-têtes), la lecture
   des en-têtes structurés jusque dans leurs cas tordus, et la tenue du
   parseur face à une entrée franchement hostile — taille démesurée, noms qui
   visent le prototype, valeurs qui cherchent la boucle infinie. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LIMITS, MASK,
  analyse, canonicalName, groupHeaders, maskHeaderValue, maskValue, normalizedText,
  parseAccept, parseAuthorization, parseCacheControl, parseContentType, parseCsp,
  parseHeaderBlock, parseHsts, parseSetCookie, parseUserAgent, repeated,
  secretHeader, securityReview, splitOutsideQuotes, splitPair,
} from '../public/js/lib/http-headers.js';

const keys = (list) => list.map((x) => x.key);
const group = (text) => groupHeaders(parseHeaderBlock(text).headers);

/* --------------------------------- Découpage ------------------------------ */

test('découpage — ligne de statut, noms canoniques, valeurs conservées', () => {
  const block = parseHeaderBlock('HTTP/2 404 Not Found\r\ncontent-type: text/html\r\nx-request-id: abc\r\n');
  assert.equal(block.kind, 'response');
  assert.equal(block.start.status, 404);
  assert.equal(block.start.reason, 'Not Found');
  assert.equal(block.headers.length, 2);
  assert.equal(block.headers[0].canonical, 'Content-Type');
  assert.equal(block.headers[0].value, 'text/html');
  assert.equal(block.headers[1].canonical, 'X-Request-Id');
});

test('découpage — ligne de requête, et le piège du « Host: » pris pour une méthode', () => {
  const block = parseHeaderBlock('GET /a/b?c=1 HTTP/1.1\nHost: example.com\n');
  assert.equal(block.kind, 'request');
  assert.equal(block.start.method, 'GET');
  assert.equal(block.start.target, '/a/b?c=1');
  assert.equal(block.headers.length, 1);

  // Sans ligne de départ, `Host:` reste un en-tête et ne devient jamais la
  // ligne de requête d'une méthode nommée « Host ».
  const bare = parseHeaderBlock('Host: example.com\nAccept: */*');
  assert.equal(bare.start, null);
  assert.equal(bare.kind, 'request');           // déduit des en-têtes présents
  assert.equal(bare.headers.length, 2);
});

test('découpage — le sens se déduit des en-têtes quand la ligne manque', () => {
  assert.equal(parseHeaderBlock('set-cookie: a=b').kind, 'response');
  assert.equal(parseHeaderBlock('user-agent: curl/8').kind, 'request');
  assert.equal(parseHeaderBlock('x-maison: 1').kind, 'unknown');
});

test('découpage — pseudo-en-têtes HTTP/2', () => {
  const block = parseHeaderBlock(':status: 200\ncontent-type: application/json');
  assert.equal(block.kind, 'response');
  assert.ok(block.headers[0].pseudo);
  assert.equal(block.headers[0].canonical, ':status');
});

test('découpage — valeur repliée sur plusieurs lignes, recollée', () => {
  const block = parseHeaderBlock('x-long: premier\n  deuxième\n\ttroisième\nx-autre: 1');
  assert.equal(block.headers.length, 2);
  assert.equal(block.headers[0].value, 'premier deuxième troisième');
  assert.equal(block.headers[0].folds, 2);
  assert.ok(keys(block.notes).includes('folded'));
});

test('découpage — préfixes de capture curl retirés', () => {
  const block = parseHeaderBlock('< HTTP/1.1 200 OK\n< server: nginx\n> host: example.com');
  assert.equal(block.start.status, 200);
  assert.equal(block.headers.map((x) => x.canonical).join(','), 'Server,Host');
});

test('découpage — une ligne vide ferme le bloc, le corps n’est pas lu', () => {
  const block = parseHeaderBlock('HTTP/1.1 200 OK\ncontent-type: text/plain\n\n{"corps": "ignoré"}');
  assert.equal(block.headers.length, 1);
  assert.ok(block.bodyIgnored);
  assert.ok(keys(block.notes).includes('bodyIgnored'));
});

test('découpage — les lignes bancales sont signalées, pas fatales', () => {
  const block = parseHeaderBlock('accept: */*\nligne sans deux-points\nnom invalide: v\nok: 1');
  assert.equal(block.headers.length, 2);
  const found = keys(block.notes);
  assert.ok(found.includes('noColon'));
  assert.ok(found.includes('badName'));
});

test('canonicalName — sigles et casse', () => {
  assert.equal(canonicalName('content-security-policy'), 'Content-Security-Policy');
  assert.equal(canonicalName('ETAG'), 'ETag');
  assert.equal(canonicalName('x-xss-protection'), 'X-XSS-Protection');
  assert.equal(canonicalName('WWW-Authenticate'), 'WWW-Authenticate');
  assert.equal(canonicalName(':status'), ':status');
});

test('regroupement — répétitions comptées, ambiguïté distinguée', () => {
  const groups = group('set-cookie: a=1\nset-cookie: b=2\ncontent-type: text/html\ncontent-type: application/json');
  assert.equal(groups.length, 2);
  const reps = repeated(groups);
  assert.deepEqual(reps.map((r) => [r.key, r.count, r.ambiguous]), [
    ['set-cookie', 2, false],   // répété par construction
    ['content-type', 2, true],  // répété, donc ambigu
  ]);
});

/* ------------------------------- Cache-Control ---------------------------- */

test('Cache-Control — directives, secondes et contradictions', () => {
  const { directives, notes } = parseCacheControl('public, max-age=3600, s-maxage=60, immutable');
  assert.equal(directives.length, 4);
  assert.equal(directives[1].seconds, 3600);
  assert.ok(directives.every((d) => d.known));
  assert.deepEqual(keys(notes), []);

  assert.ok(keys(parseCacheControl('no-store, max-age=60').notes).includes('cacheNoStoreAge'));
  assert.ok(keys(parseCacheControl('public, private').notes).includes('cachePublicPrivate'));
  assert.ok(keys(parseCacheControl('max-age=abc').notes).includes('cacheBadSeconds'));
  assert.ok(keys(parseCacheControl('max-age').notes).includes('cacheMissingSeconds'));
  assert.ok(keys(parseCacheControl('').notes).includes('cacheEmpty'));
  assert.equal(parseCacheControl('x-maison=1').directives[0].known, false);
});

/* --------------------------------- Set-Cookie ----------------------------- */

test('Set-Cookie — attributs, drapeaux et durée de vie', () => {
  const c = parseSetCookie('sid=abc; Path=/; Domain=example.com; Max-Age=3600; Secure; HttpOnly; SameSite=Lax');
  assert.equal(c.name, 'sid');
  assert.equal(c.value, 'abc');
  assert.equal(c.flags.secure, true);
  assert.equal(c.flags.httpOnly, true);
  assert.equal(c.flags.sameSite, 'lax');
  assert.equal(c.flags.maxAge, 3600);
  assert.equal(c.flags.domain, 'example.com');
  assert.equal(c.session, false);
  assert.deepEqual(keys(c.issues), []);
});

test('Set-Cookie — ce qui manque est dit', () => {
  const c = parseSetCookie('sid=abc');
  assert.ok(c.session);
  const found = keys(c.issues);
  for (const k of ['cookieNoSecure', 'cookieNoHttpOnly', 'cookieNoSameSite']) assert.ok(found.includes(k), k);
});

test('Set-Cookie — SameSite=None sans Secure est rejeté par le navigateur', () => {
  assert.ok(keys(parseSetCookie('a=b; SameSite=None').issues).includes('cookieSameSiteNoneInsecure'));
  assert.ok(keys(parseSetCookie('a=b; SameSite=Bidon').issues).includes('cookieBadSameSite'));
});

test('Set-Cookie — les préfixes __Host- et __Secure- ont leurs règles', () => {
  assert.ok(keys(parseSetCookie('__Host-a=b; Secure; Path=/x').issues).includes('cookieHostPrefix'));
  assert.deepEqual(
    keys(parseSetCookie('__Host-a=b; Secure; Path=/; HttpOnly; SameSite=Strict').issues), []);
  assert.ok(keys(parseSetCookie('__Secure-a=b; Path=/').issues).includes('cookieSecurePrefix'));
});

test('Set-Cookie — un cookie supprimé est reconnu comme tel', () => {
  assert.ok(keys(parseSetCookie('a=; Max-Age=0').issues).includes('cookieDeleted'));
  const past = parseSetCookie('a=b; Expires=Thu, 01 Jan 1970 00:00:00 GMT', { now: Date.UTC(2026, 0, 1) });
  assert.ok(keys(past.issues).includes('cookieExpired'));
  assert.ok(keys(parseSetCookie('a=b; Max-Age=60; Expires=Wed, 01 Jan 2031 00:00:00 GMT').issues)
    .includes('cookieBothLifetimes'));
});

test('Set-Cookie — les guillemets ne coupent pas la valeur', () => {
  const c = parseSetCookie('a="x;y"; Path=/');
  assert.equal(c.value, 'x;y');
  assert.equal(c.flags.path, '/');
});

/* ------------------------ Content-Security-Policy -------------------------- */

test('CSP — les valeurs réellement affaiblissantes sont signalées', () => {
  const csp = parseCsp("default-src 'self'; script-src 'self' 'unsafe-inline' https:; img-src *");
  const script = csp.directives.find((d) => d.name === 'script-src');
  const risky = script.risks.map((r) => r.key);
  assert.ok(risky.includes('cspUnsafeInline'));
  assert.ok(risky.includes('cspOpenScheme'));
  assert.ok(csp.directives.find((d) => d.name === 'img-src').risks.some((r) => r.key === 'cspWildcard'));
  assert.ok(script.executable);
});

test('CSP — un nonce ou une empreinte ne sont pas des reproches', () => {
  const csp = parseCsp("script-src 'self' 'nonce-abc123' 'sha256-xxx' https://cdn.example.com");
  assert.deepEqual(csp.directives[0].risks, []);
});

test('CSP — les directives absentes qui comptent vraiment', () => {
  const csp = parseCsp("default-src 'self'");
  // object-src retombe sur default-src ; base-uri et frame-ancestors, non.
  assert.deepEqual(csp.missing, ['base-uri', 'frame-ancestors']);
  const none = parseCsp("default-src 'none'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'");
  assert.deepEqual(none.missing, []);
  assert.ok(none.directives[0].none);
});

test('CSP — report-only est dit pour ce que c’est', () => {
  assert.ok(keys(parseCsp("default-src 'self'", { reportOnly: true }).notes).includes('cspReportOnly'));
  assert.ok(keys(parseCsp('script-src').notes).includes('cspEmptyDirective'));
  assert.ok(keys(parseCsp('  ').notes).includes('cspEmpty'));
});

/* --------------------- Strict-Transport-Security -------------------------- */

test('HSTS — durée, sous-domaines et préchargement', () => {
  const good = parseHsts('max-age=31536000; includeSubDomains; preload');
  assert.equal(good.maxAge, 31536000);
  assert.ok(good.includeSubDomains && good.preload);
  assert.deepEqual(keys(good.issues), []);

  assert.ok(keys(parseHsts('includeSubDomains').issues).includes('hstsNoMaxAge'));
  assert.ok(keys(parseHsts('max-age=0').issues).includes('hstsZero'));
  assert.ok(keys(parseHsts('max-age=3600').issues).includes('hstsShort'));
  assert.ok(keys(parseHsts('max-age=31536000; preload').issues).includes('hstsPreloadNoSubdomains'));
  assert.ok(keys(parseHsts('max-age=100000; includeSubDomains; preload').issues).includes('hstsPreloadShort'));
  assert.ok(keys(parseHsts('max-age=abc').issues).includes('hstsBadMaxAge'));
});

/* -------------------------------- Content-Type ---------------------------- */

test('Content-Type — type, sous-type et paramètres', () => {
  const ct = parseContentType('text/html; charset=UTF-8');
  assert.equal(ct.type, 'text');
  assert.equal(ct.subtype, 'html');
  assert.equal(ct.charset, 'utf-8');
  assert.deepEqual(keys(ct.issues), []);

  assert.ok(keys(parseContentType('text/html').issues).includes('ctNoCharset'));
  assert.ok(keys(parseContentType('text/html; charset=iso-8859-1').issues).includes('ctLegacyCharset'));
  assert.ok(keys(parseContentType('application/json; charset=utf-8').issues).includes('ctJsonCharset'));
  assert.ok(keys(parseContentType('multipart/form-data').issues).includes('ctNoBoundary'));
  assert.ok(keys(parseContentType('nimportequoi').issues).includes('ctMalformed'));
});

/* ---------------------------------- Accept -------------------------------- */

test('Accept — tri par qualité, à égalité l’ordre source est gardé', () => {
  const list = parseAccept('text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8');
  assert.deepEqual(list.map((x) => x.value),
    ['text/html', 'application/xhtml+xml', 'application/xml', '*/*']);
  assert.equal(list[2].q, 0.9);
  assert.equal(list[3].q, 0.8);
  assert.equal(parseAccept('a;q=2').q, undefined);
  assert.ok(parseAccept('a;q=2')[0].badQ);
});

/* ------------------------------- Authorization ---------------------------- */

test('Authorization — le schéma est lu, le mot de passe ne l’est jamais', () => {
  // « alice:motdepasse » : seul l'identifiant ressort.
  const basic = parseAuthorization('Basic YWxpY2U6bW90ZGVwYXNzZQ==');
  assert.equal(basic.id, 'basic');
  assert.equal(basic.user, 'alice');
  assert.ok(!JSON.stringify(basic).includes('motdepasse'));
  assert.ok(keys(basic.notes).includes('authBasicClear'));

  const bearer = parseAuthorization('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcd');
  assert.equal(bearer.jwt, true);
  assert.ok(keys(bearer.notes).includes('authBearerJwt'));

  const digest = parseAuthorization('Digest username="bob", realm="test", nonce="xyz"');
  assert.equal(digest.params.find((p) => p.name === 'realm').value, 'test');
  assert.ok(keys(parseAuthorization('Bearer').notes).includes('authNoToken'));
});

test('Authorization — un identifiant accentué est relu en UTF-8', () => {
  // « héloïse:x »
  const value = Buffer.from('héloïse:x', 'utf8').toString('base64');
  assert.equal(parseAuthorization(`Basic ${value}`).user, 'héloïse');
});

/* --------------------------------- User-Agent ----------------------------- */

test('User-Agent — navigateur, moteur et système', () => {
  const chrome = parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36');
  assert.equal(chrome.browser.name, 'Chrome');
  assert.equal(chrome.browser.version, '128.0.0.0');
  assert.equal(chrome.engine.name, 'Blink');
  assert.equal(chrome.os.name, 'Windows');

  // Les imitateurs passent avant les imités : Edge dit « Chrome », Chrome dit
  // « Safari », et Safari dit « Mozilla ».
  const edge = parseUserAgent('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0');
  assert.equal(edge.browser.name, 'Edge');

  const safari = parseUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15');
  assert.equal(safari.browser.name, 'Safari');
  assert.equal(safari.browser.version, '17.4');
  assert.equal(safari.os.name, 'macOS');
  assert.equal(safari.os.version, '10.15.7');

  const firefox = parseUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:129.0) Gecko/20100101 Firefox/129.0');
  assert.equal(firefox.browser.name, 'Firefox');
  assert.equal(firefox.engine.name, 'Gecko');
  assert.equal(firefox.os.name, 'Linux');

  const android = parseUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36');
  assert.equal(android.os.name, 'Android');
  assert.equal(android.os.version, '14');
});

test('User-Agent — outils, robots et inconnus', () => {
  const curl = parseUserAgent('curl/8.5.0');
  assert.equal(curl.browser.name, 'curl');
  assert.equal(curl.engine.name, '');            // un outil n'a pas de moteur

  assert.ok(parseUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://x)').bot);

  // Une chaîne qu'on ne reconnaît pas ne se voit pas attribuer une devinette.
  const unknown = parseUserAgent('quelque chose de neuf');
  assert.equal(unknown.browser.name, '');
  assert.equal(unknown.os.name, '');
});

/* ---------------------------- Posture de sécurité ------------------------- */

test('posture — présence, verdict et score', () => {
  const groups = group([
    'HTTP/1.1 200 OK',
    'strict-transport-security: max-age=31536000; includeSubDomains',
    "content-security-policy: default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    'x-content-type-options: nosniff',
    'referrer-policy: no-referrer',
    'permissions-policy: camera=()',
    'cross-origin-opener-policy: same-origin',
    'cross-origin-resource-policy: same-origin',
  ].join('\n'));
  const review = securityReview(groups);
  assert.ok(review.applicable);
  assert.equal(review.score.ok, review.score.total);
  // X-Frame-Options manque, mais la CSP porte frame-ancestors : c'est facultatif.
  assert.equal(review.items.find((x) => x.id === 'x-frame-options').level, 'optional');
});

test('posture — un en-tête faible est distingué d’un en-tête absent', () => {
  const review = securityReview(group([
    'HTTP/1.1 200 OK',
    'strict-transport-security: max-age=60',
    "content-security-policy: default-src 'self'; script-src 'self' 'unsafe-inline'",
    'x-content-type-options: sniff-moi',
    'referrer-policy: unsafe-url',
  ].join('\n')));
  const level = (id) => review.items.find((x) => x.id === id).level;
  assert.equal(level('strict-transport-security'), 'warn');
  assert.equal(level('content-security-policy'), 'warn');
  assert.equal(level('x-content-type-options'), 'warn');
  assert.equal(level('referrer-policy'), 'warn');
  assert.equal(level('cross-origin-opener-policy'), 'missing');
  assert.equal(review.score.ok, 0);
});

test('posture — en-têtes bavards et vestiges', () => {
  const review = securityReview(group([
    'HTTP/1.1 200 OK',
    'server: nginx/1.27.0',
    'x-powered-by: Express',
    'x-xss-protection: 1; mode=block',
    'pragma: no-cache',
  ].join('\n')));
  assert.deepEqual(review.disclosing.map((d) => d.id), ['server', 'x-powered-by']);
  const xss = review.legacy.find((l) => l.id === 'x-xss-protection');
  assert.equal(xss.harmful, true);
  assert.equal(securityReview(group('HTTP/1.1 200 OK\nx-xss-protection: 0'))
    .legacy.find((l) => l.id === 'x-xss-protection').harmful, false);
});

test('posture — une requête n’a pas de posture à tenir', () => {
  const review = securityReview(group('GET / HTTP/1.1\nhost: example.com'), { kind: 'request' });
  assert.equal(review.applicable, false);
  assert.deepEqual(review.items, []);
});

test('posture — une CSP en report-only seule ne protège rien', () => {
  const review = securityReview(group("HTTP/1.1 200 OK\ncontent-security-policy-report-only: default-src 'self'"));
  const csp = review.items.find((x) => x.id === 'content-security-policy');
  assert.equal(csp.level, 'missing');
  assert.equal(csp.note.key, 'secCspReportOnlyOnly');
});

/* ---------------------------------- Masquage ------------------------------ */

test('masquage — la valeur disparaît, ce qu’on vient regarder reste', () => {
  assert.ok(secretHeader('Set-Cookie'));
  assert.ok(secretHeader('AUTHORIZATION'));
  assert.ok(!secretHeader('content-type'));

  const cookie = maskHeaderValue('set-cookie', 'sid=8f3a91c0d47b2e5a; Path=/; Secure; HttpOnly');
  assert.ok(!cookie.includes('8f3a91c0d47b2e5a'));
  assert.ok(cookie.startsWith('sid='));
  assert.ok(cookie.includes('Secure') && cookie.includes('HttpOnly'));

  const auth = maskHeaderValue('authorization', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcd');
  assert.ok(auth.startsWith('Bearer '));
  assert.ok(!auth.includes('eyJzdWIiOiIxIn0'));

  const jar = maskHeaderValue('cookie', 'sid=8f3a91c0d47b2e5a; theme=dark');
  assert.ok(jar.includes('sid=') && jar.includes('theme='));
  assert.ok(!jar.includes('8f3a91c0d47b2e5a'));

  assert.equal(maskValue('court'), MASK);
  assert.equal(maskValue(''), '');
});

test('bloc remis au propre — masqué par défaut, en clair sur demande', () => {
  const model = analyse('HTTP/1.1 200 OK\nset-cookie: sid=8f3a91c0d47b2e5a; HttpOnly\ncontent-type: text/html');
  const masked = normalizedText(model);
  assert.ok(masked.startsWith('HTTP/1.1 200 OK'));
  assert.ok(!masked.includes('8f3a91c0d47b2e5a'));
  assert.ok(masked.includes('HttpOnly'));
  assert.ok(normalizedText(model, { mask: false }).includes('8f3a91c0d47b2e5a'));
});

/* ------------------------------ L'analyse entière -------------------------- */

test('analyse — le modèle complet d’une réponse ordinaire', () => {
  const model = analyse([
    'HTTP/2 200 OK',
    'content-type: text/html; charset=utf-8',
    'cache-control: no-store',
    'set-cookie: a=1; Secure; HttpOnly; SameSite=Lax',
    'set-cookie: b=2; Secure; HttpOnly; SameSite=Lax',
    "content-security-policy: default-src 'self'",
    'strict-transport-security: max-age=31536000',
  ].join('\n'));

  assert.equal(model.kind, 'response');
  assert.equal(model.counts.headers, 6);
  assert.equal(model.counts.unique, 5);
  assert.equal(model.counts.secrets, 2);
  const kinds = model.details.map((d) => d.kind);
  for (const k of ['contentType', 'cacheControl', 'setCookie', 'csp', 'hsts']) {
    assert.ok(kinds.includes(k), k);
  }
  // Chaque Set-Cookie est décomposé pour lui-même.
  assert.equal(kinds.filter((k) => k === 'setCookie').length, 2);
  assert.ok(model.security.applicable);
});

/* --------------------------------- Hostilité ------------------------------ */

test('hostile — un nom d’en-tête qui vise le prototype ne pollue rien', () => {
  const before = { ...{} };
  const model = analyse('__proto__: pollué\nconstructor: pollué\nprototype: pollué\ntoString: pollué');
  assert.equal(model.counts.headers, 4);
  // Rien n'a bougé sur Object.prototype ni sur un objet neuf.
  assert.equal({}.pollué, undefined);
  assert.equal(Object.prototype.pollué, undefined);
  assert.deepEqual(before, {});
  // Les groupes restent des données, pas des clés d'objet.
  assert.ok(model.groups.some((g) => g.key === '__proto__'));

  // Même chose dans les en-têtes structurés, qui construisent des objets.
  assert.equal(parseCacheControl('__proto__=1, constructor=2').directives.length, 2);
  assert.equal({}.polluted, undefined);
  const cookie = parseSetCookie('__proto__=x; __proto__=y; constructor=z');
  assert.equal(cookie.name, '__proto__');
  assert.equal(cookie.flags.secure, false);
});

test('hostile — une entrée démesurée est bornée, pas fatale', () => {
  const huge = `x-a: ${'v'.repeat(LIMITS.input)}`;
  const started = Date.now();
  const model = analyse(huge);
  assert.ok(Date.now() - started < 3000, 'la lecture ne doit pas partir en boucle');
  assert.ok(keys(model.notes).includes('inputTruncated'));
  assert.ok(model.headers[0].value.length <= LIMITS.value);

  const many = Array.from({ length: LIMITS.headers + 200 }, (_, i) => `x-${i}: ${i}`).join('\n');
  const capped = analyse(many);
  assert.equal(capped.counts.headers, LIMITS.headers);
  assert.ok(keys(capped.notes).includes('tooManyHeaders'));

  const folded = ['x-a: début', ...Array.from({ length: 200 }, () => ' suite')].join('\n');
  assert.ok(keys(analyse(folded).notes).includes('tooManyFolds'));
});

test('hostile — les en-têtes structurés répétés à l’infini restent bornés', () => {
  const many = Array.from({ length: 5000 }, (_, i) => `d${i}=${i}`).join(', ');
  assert.equal(parseCacheControl(many).directives.length, LIMITS.items);
  assert.equal(parseAccept(many).length, LIMITS.items);
  assert.equal(parseSetCookie(`a=b; ${many.split(', ').join('; ')}`).attrs.length, LIMITS.items - 1);
  const csp = parseCsp(Array.from({ length: 5000 }, (_, i) => `d${i} 'self'`).join('; '));
  assert.equal(csp.directives.length, LIMITS.items);
});

test('hostile — caractères de contrôle et guillemets déséquilibrés', () => {
  const model = analyse('x-a: avant après\r\nx-b: "jamais fermé; encore\nx-c: ok');
  assert.ok(!model.headers[0].value.includes(' '));
  assert.equal(model.headers[0].value, 'avant après');
  assert.equal(model.counts.headers, 3);
  // Un guillemet jamais refermé ne fait pas boucler le découpage.
  assert.ok(splitOutsideQuotes('"jamais fermé; encore', ';').length >= 1);
  assert.deepEqual(splitPair('sans-egal'), { name: 'sans-egal', value: '', hasValue: false });
});

test('hostile — entrées vides ou absurdes', () => {
  for (const input of ['', '   ', '\n\n\n', null, undefined, 42, {}]) {
    const model = analyse(input);
    assert.equal(model.counts.headers, 0);
    assert.equal(normalizedText(model), '');
  }
  assert.ok(keys(analyse('').notes).includes('empty'));
});
