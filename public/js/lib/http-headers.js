/* Lecture commentée d'un bloc d'en-têtes HTTP.

   Ce qu'on colle ici sort d'un `curl -v`, d'un onglet réseau ou d'un rapport
   de bogue : c'est du texte d'origine inconnue, souvent tronqué, parfois
   hostile. Tout le module est donc pur — ni DOM, ni réseau, ni stockage — et
   bâti sur trois règles :

   - **Rien n'est illimité.** La taille du texte, le nombre de lignes, le
     nombre d'en-têtes, la longueur d'un nom, celle d'une valeur et le nombre
     d'éléments d'un en-tête structuré ont chacun leur plafond dans `LIMITS`.
     Aucune fonction n'est récursive, aucune boucle n'attend une condition qui
     pourrait ne jamais venir.
   - **Aucun nom venu de l'entrée ne devient une clé d'objet.** Les en-têtes
     sont regroupés dans une `Map`, et les tables de connaissances sont lues
     par `own()`. Un en-tête nommé `__proto__` ou `constructor` est ainsi une
     ligne comme une autre.
   - **Les expressions régulières restent linéaires.** Pas de quantificateur
     imbriqué : une valeur de 8 ko ne doit pas figer l'onglet.

   Les messages ne sont pas traduits ici : chaque constat sort sous la forme
   `{ key, params }`, et c'est l'appelant qui va chercher `hh.note.<key>` dans
   le catalogue. Les identifiants renvoyés (`kind`, `id`, `level`) sont
   stables et ne bougent pas avec la langue. */

/* --------------------------------- Bornes -------------------------------- */

export const LIMITS = {
  input: 256 * 1024,   // un bloc d'en-têtes, pas un corps de réponse
  lines: 4000,
  headers: 1000,
  name: 256,
  value: 8192,
  items: 200,          // directives, cookies ou types d'un en-tête structuré
  folds: 50,           // replis successifs d'une même valeur
};

/** Ce qu'on affiche à la place d'un secret. */
export const MASK = '••••••••';

const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

const str = (v, max) => String(v ?? '').slice(0, max);

/** Espaces et caractères de contrôle retirés des deux bouts, contrôles
    internes remplacés : un caractère nul glissé dans une valeur ne doit pas se
    retrouver tel quel dans l'affichage. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const clean = (v, max = LIMITS.value) => str(v, max + 1)
  .replace(CONTROL, ' ')
  .trim()
  .slice(0, max);

/* ------------------------------ Le découpage ------------------------------ */

/* RFC 9110 : un nom d'en-tête est un `token`. Tout le reste est refusé plutôt
   que nettoyé — un nom bricolé ne veut rien dire. Le `:` initial des
   pseudo-en-têtes HTTP/2 (`:status`, `:method`) est admis à part. */
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const REQUEST_LINE = /^([A-Za-z]{3,15})[ \t]+(\S{1,2048})(?:[ \t]+(HTTP\/[0-9.]{1,5}))?$/;
const STATUS_LINE = /^(HTTP\/[0-9.]{1,5})[ \t]+([0-9]{3})(?:[ \t]+(.{0,200}))?$/;

/* Préfixes que collent les captures : `curl -v` (`> `, `< `, `* `), les
   consoles qui préfixent d'un `|`, et les copies de tableau à puces. */
const CAPTURE_PREFIX = /^[ \t]*(?:[><|*]|-\s)[ \t]?/;

/** Le nom canonique d'un en-tête : `content-type` → `Content-Type`, avec les
    quelques sigles que l'usage écrit en capitales. */
const ACRONYMS = new Map([
  ['etag', 'ETag'], ['te', 'TE'], ['dnt', 'DNT'], ['ct', 'CT'], ['md5', 'MD5'],
  ['www', 'WWW'], ['xss', 'XSS'], ['id', 'Id'], ['ua', 'UA'], ['ip', 'IP'],
  ['csp', 'CSP'], ['url', 'URL'], ['uri', 'URI'], ['nel', 'NEL'],
]);

export function canonicalName(name) {
  const raw = str(name, LIMITS.name);
  if (raw.startsWith(':')) return raw.toLowerCase();   // pseudo-en-tête HTTP/2
  return raw.split('-').map((part) => {
    const low = part.toLowerCase();
    const acronym = ACRONYMS.get(low);
    if (acronym) return acronym;
    return low ? low[0].toUpperCase() + low.slice(1) : low;
  }).join('-');
}

/**
 * Découpe un bloc collé.
 *
 * Gère les fins de ligne des trois familles, les lignes de repli (`obs-fold` :
 * une valeur qui continue sur une ligne commençant par une espace), les
 * en-têtes répétés, les pseudo-en-têtes HTTP/2 et la ligne de départ, requête
 * comme statut. Une ligne vide ferme le bloc : ce qui suit est un corps, et
 * n'est pas analysé.
 *
 * Renvoie `{ kind, start, headers, notes, truncated }` où `kind` vaut
 * `request`, `response` ou `unknown`.
 */
export function parseHeaderBlock(text) {
  const notes = [];
  const note = (key, params) => { if (notes.length < 100) notes.push({ key, params: params || {} }); };

  const source = String(text ?? '');
  const truncated = source.length > LIMITS.input;
  const lines = source.slice(0, LIMITS.input).split(/\r\n|\r|\n/);
  if (truncated) note('inputTruncated', { max: LIMITS.input });
  if (lines.length > LIMITS.lines) note('tooManyLines', { max: LIMITS.lines });

  const headers = [];
  let start = null;
  let kind = 'unknown';
  let bodyIgnored = false;
  let seenHeader = false;

  for (let i = 0; i < lines.length && i < LIMITS.lines; i += 1) {
    const rawLine = lines[i];
    const line = rawLine.replace(CAPTURE_PREFIX, '');

    if (!line.trim()) {
      // Une ligne vide après au moins un en-tête ferme le bloc. Avant, ce
      // n'est qu'un blanc de copier-coller.
      if (seenHeader || start) {
        if (lines.slice(i + 1).some((l) => l.trim())) bodyIgnored = true;
        break;
      }
      continue;
    }

    // Repli : la ligne appartient à la valeur précédente.
    if (/^[ \t]/.test(rawLine) && headers.length) {
      const last = headers[headers.length - 1];
      if (last.folds >= LIMITS.folds) { note('tooManyFolds', { name: last.canonical }); continue; }
      last.folds += 1;
      last.value = clean(`${last.value} ${line.trim()}`);
      note('folded', { name: last.canonical, line: i + 1 });
      continue;
    }

    if (!start && !seenHeader) {
      const status = STATUS_LINE.exec(line.trim());
      if (status) {
        kind = 'response';
        start = {
          raw: clean(line, 512), version: status[1],
          status: Number(status[2]), reason: clean(status[3] || '', 200),
        };
        continue;
      }
      const request = REQUEST_LINE.exec(line.trim());
      // Une ligne de requête n'a pas de `:` avant l'espace : sans quoi
      // `Host: example.com` passerait pour la méthode « Host ».
      if (request && !/^[^\s:]+:/.test(line.trim())) {
        kind = 'request';
        start = {
          raw: clean(line, 512), method: request[1].toUpperCase(),
          target: clean(request[2], 2048), version: request[3] || '',
        };
        continue;
      }
    }

    const colon = line.indexOf(':', line.startsWith(':') ? 1 : 0);
    if (colon <= 0) { note('noColon', { line: i + 1, text: clean(line, 120) }); continue; }

    const rawName = line.slice(0, colon).trim();
    const bare = rawName.startsWith(':') ? rawName.slice(1) : rawName;
    if (!TOKEN.test(bare)) { note('badName', { line: i + 1, text: clean(rawName, 60) }); continue; }
    if (headers.length >= LIMITS.headers) { note('tooManyHeaders', { max: LIMITS.headers }); break; }

    const name = str(rawName, LIMITS.name);
    const value = clean(line.slice(colon + 1));
    if (rawName !== rawName.trim() || / /.test(rawName)) note('spaceBeforeColon', { name });

    headers.push({
      index: headers.length,
      line: i + 1,
      name,
      key: name.toLowerCase(),
      canonical: canonicalName(name),
      value,
      folds: 0,
      pseudo: name.startsWith(':'),
    });
    seenHeader = true;
    if (kind === 'unknown' && name.toLowerCase() === ':status') kind = 'response';
    if (kind === 'unknown' && name.toLowerCase() === ':method') kind = 'request';
  }

  if (bodyIgnored) note('bodyIgnored');
  if (!headers.length && !start) note('empty');

  // Sans ligne de départ, la présence d'un en-tête de réponse tranche.
  if (kind === 'unknown' && headers.length) {
    const keys = new Set(headers.map((x) => x.key));
    const responseOnly = ['set-cookie', 'server', 'content-security-policy',
      'strict-transport-security', 'x-frame-options', 'last-modified', 'etag', 'location'];
    const requestOnly = ['host', 'cookie', 'user-agent', 'accept-encoding', 'referer', 'origin'];
    if (responseOnly.some((k) => keys.has(k))) kind = 'response';
    else if (requestOnly.some((k) => keys.has(k))) kind = 'request';
  }

  return { kind, start, headers, notes, truncated, bodyIgnored };
}

/**
 * Regroupe les en-têtes par nom. Une `Map`, pas un objet : la clé vient de
 * l'entrée, et `__proto__` ne doit rien pouvoir faire d'autre que s'afficher.
 * Renvoie une liste ordonnée par première apparition.
 */
export function groupHeaders(headers) {
  const map = new Map();
  for (const header of headers) {
    const found = map.get(header.key);
    if (found) { found.values.push(header.value); found.lines.push(header.line); }
    else map.set(header.key, { key: header.key, canonical: header.canonical, values: [header.value], lines: [header.line] });
  }
  return [...map.values()];
}

/** Les en-têtes qu'un doublon rend ambigus (à la différence de `Set-Cookie`,
    répété par construction). */
const SINGLETON = new Set(['content-type', 'content-length', 'host', 'location', 'authorization',
  'user-agent', 'referer', 'origin', 'date', 'etag', 'last-modified', 'strict-transport-security',
  'x-frame-options', 'content-encoding']);

/** Les répétitions relevées : `{ key, canonical, count, ambiguous }`. */
export function repeated(groups) {
  return groups.filter((g) => g.values.length > 1)
    .map((g) => ({ key: g.key, canonical: g.canonical, count: g.values.length, ambiguous: SINGLETON.has(g.key) }));
}

/* ----------------------------- Valeurs secrètes --------------------------- */

/** En-têtes dont la valeur est un secret vivant, quelle qu'elle soit. */
export const SECRET_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'cookie2', 'set-cookie2',
  'x-api-key', 'api-key', 'apikey', 'x-auth-token', 'x-authorization', 'x-access-token',
  'x-session-token', 'x-csrf-token', 'x-xsrf-token', 'csrf-token', 'x-amz-security-token',
  'x-goog-api-key', 'x-secret', 'x-refresh-token', 'x-id-token', 'authentication',
]);

export const secretHeader = (name) => SECRET_HEADERS.has(String(name || '').trim().toLowerCase());

/** Masque une valeur en gardant de quoi la reconnaître sans la donner. */
export function maskValue(value, keep = 3) {
  const v = String(value ?? '');
  if (!v) return '';
  if (v.length <= keep * 2) return MASK;
  return `${v.slice(0, keep)}${MASK}${v.slice(-keep)}`;
}

/**
 * Masque ce qui est secret dans un en-tête *en gardant ce qui est utile*.
 * Un `Set-Cookie` masqué en entier ne dit plus s'il porte `Secure` ni
 * `HttpOnly`, ce qui est précisément ce qu'on vient regarder : seule la valeur
 * du cookie disparaît, les attributs restent. Même chose pour `Cookie`, dont
 * les noms sont informatifs, et pour `Authorization`, dont le schéma l'est.
 */
export function maskHeaderValue(key, value) {
  const id = String(key || '').toLowerCase();
  const raw = String(value ?? '');
  if (!raw) return '';
  if (id === 'set-cookie' || id === 'set-cookie2') {
    const parts = raw.split(';');
    const { name, value: cookie, hasValue } = splitPair(parts[0]);
    const head = hasValue ? `${name}=${maskValue(cookie)}` : maskValue(name);
    return [head, ...parts.slice(1)].join(';');
  }
  if (id === 'cookie' || id === 'cookie2') {
    return raw.split(';').map((part) => {
      const { name, value: cookie, hasValue } = splitPair(part);
      return hasValue ? ` ${name}=${maskValue(cookie)}` : ` ${maskValue(name)}`;
    }).join(';').trim();
  }
  if (id === 'authorization' || id === 'proxy-authorization') {
    const space = raw.indexOf(' ');
    if (space === -1) return maskValue(raw);
    return `${raw.slice(0, space)} ${maskValue(raw.slice(space + 1).trim())}`;
  }
  return maskValue(raw);
}

/* ---------------------------- Découpe utilitaire -------------------------- */

/** Découpe sur un séparateur en respectant les guillemets : `a="x,y", b` fait
    deux éléments, pas trois. Borné en nombre d'éléments comme en longueur. */
export function splitOutsideQuotes(value, sep = ',') {
  const out = [];
  let current = '';
  let quoted = false;
  let escaped = false;
  const text = str(value, LIMITS.value);
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (escaped) { current += c; escaped = false; continue; }
    if (quoted && c === '\\') { current += c; escaped = true; continue; }
    if (c === '"') { quoted = !quoted; current += c; continue; }
    if (!quoted && c === sep) {
      out.push(current.trim());
      current = '';
      if (out.length >= LIMITS.items) return out;
      continue;
    }
    current += c;
  }
  out.push(current.trim());
  return out.filter((x, i) => x !== '' || i === 0).slice(0, LIMITS.items);
}

/** `nom=valeur` ou `nom`, guillemets retirés de la valeur. */
export function splitPair(item) {
  const text = str(item, LIMITS.value).trim();
  const eq = text.indexOf('=');
  if (eq === -1) return { name: text, value: '', hasValue: false };
  const name = text.slice(0, eq).trim();
  let value = text.slice(eq + 1).trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  return { name, value, hasValue: true };
}

const toSeconds = (value) => {
  const v = String(value ?? '').trim();
  if (!/^[0-9]{1,12}$/.test(v)) return null;
  return Number(v);
};

/* ------------------------------ Cache-Control ----------------------------- */

/* `{ id: { arg } }` où `arg` dit si la directive attend un nombre de secondes.
   Lu par `own()` : une directive nommée `constructor` reste une inconnue. */
const CACHE_DIRECTIVES = {
  'max-age': { arg: 'seconds' },
  's-maxage': { arg: 'seconds' },
  'max-stale': { arg: 'seconds' },
  'min-fresh': { arg: 'seconds' },
  'stale-while-revalidate': { arg: 'seconds' },
  'stale-if-error': { arg: 'seconds' },
  'no-cache': { arg: 'none' },
  'no-store': { arg: 'none' },
  'no-transform': { arg: 'none' },
  'must-revalidate': { arg: 'none' },
  'proxy-revalidate': { arg: 'none' },
  'must-understand': { arg: 'none' },
  'only-if-cached': { arg: 'none' },
  immutable: { arg: 'none' },
  private: { arg: 'none' },
  public: { arg: 'none' },
};

export const CACHE_DIRECTIVE_IDS = Object.keys(CACHE_DIRECTIVES);

/** `{ directives, notes }`. Une directive porte `{ name, value, seconds,
    known }` ; `notes` relève les combinaisons qui se contredisent. */
export function parseCacheControl(value) {
  const directives = [];
  const notes = [];
  const seen = new Set();
  for (const item of splitOutsideQuotes(value)) {
    if (!item) continue;
    const { name, value: arg, hasValue } = splitPair(item);
    const id = name.toLowerCase();
    if (!id) continue;
    const spec = own(CACHE_DIRECTIVES, id);
    const seconds = spec && spec.arg === 'seconds' ? toSeconds(arg) : null;
    if (seen.has(id)) notes.push({ key: 'cacheDuplicate', params: { name: id } });
    seen.add(id);
    if (spec && spec.arg === 'seconds' && hasValue && seconds === null) {
      notes.push({ key: 'cacheBadSeconds', params: { name: id, value: clean(arg, 60) } });
    }
    if (spec && spec.arg === 'seconds' && !hasValue) {
      notes.push({ key: 'cacheMissingSeconds', params: { name: id } });
    }
    directives.push({ name: id, value: clean(arg, 200), seconds, known: Boolean(spec) });
    if (directives.length >= LIMITS.items) break;
  }
  const has = (id) => seen.has(id);
  if (has('no-store') && (has('max-age') || has('s-maxage'))) notes.push({ key: 'cacheNoStoreAge', params: {} });
  if (has('public') && has('private')) notes.push({ key: 'cachePublicPrivate', params: {} });
  if (has('no-cache') && has('immutable')) notes.push({ key: 'cacheNoCacheImmutable', params: {} });
  if (!directives.length) notes.push({ key: 'cacheEmpty', params: {} });
  return { directives, notes };
}

/* -------------------------------- Set-Cookie ------------------------------ */

const SAME_SITE = ['strict', 'lax', 'none'];

/**
 * Un `Set-Cookie`, attribut par attribut.
 * `{ name, value, attrs, flags, issues }` — la valeur n'est jamais interprétée,
 * seulement rapportée : c'est l'appelant qui décide de la masquer.
 */
export function parseSetCookie(value, { now = Date.now() } = {}) {
  const parts = splitOutsideQuotes(value, ';');
  const first = splitPair(parts[0] || '');
  const attrs = [];
  const flags = {
    secure: false, httpOnly: false, sameSite: '', partitioned: false,
    domain: '', path: '', maxAge: null, expires: '', expiresAt: null, priority: '',
  };
  const issues = [];
  const issue = (key, params) => issues.push({ key, params: params || {} });

  for (const part of parts.slice(1)) {
    if (!part) continue;
    const { name, value: arg } = splitPair(part);
    const id = name.toLowerCase();
    if (!id) continue;
    attrs.push({ name: id, value: clean(arg, 300) });
    if (id === 'secure') flags.secure = true;
    else if (id === 'httponly') flags.httpOnly = true;
    else if (id === 'partitioned') flags.partitioned = true;
    else if (id === 'domain') flags.domain = clean(arg, 253).replace(/^\./, '');
    else if (id === 'path') flags.path = clean(arg, 512);
    else if (id === 'priority') flags.priority = clean(arg, 20).toLowerCase();
    else if (id === 'samesite') {
      const s = clean(arg, 20).toLowerCase();
      flags.sameSite = SAME_SITE.includes(s) ? s : '';
      if (!flags.sameSite) issue('cookieBadSameSite', { value: clean(arg, 20) });
    } else if (id === 'max-age') {
      const n = /^-?[0-9]{1,12}$/.test(String(arg).trim()) ? Number(arg) : null;
      flags.maxAge = n;
      if (n === null) issue('cookieBadMaxAge', { value: clean(arg, 40) });
    } else if (id === 'expires') {
      flags.expires = clean(arg, 80);
      const parsed = Date.parse(flags.expires);
      flags.expiresAt = Number.isFinite(parsed) ? parsed : null;
      if (flags.expiresAt === null) issue('cookieBadExpires', { value: flags.expires });
    }
    if (attrs.length >= LIMITS.items) break;
  }

  const name = clean(first.name, 256);
  const cookieValue = clean(first.value, LIMITS.value);
  const session = flags.maxAge === null && !flags.expires;

  if (!name) issue('cookieNoName');
  if (!flags.secure) issue('cookieNoSecure');
  if (!flags.httpOnly) issue('cookieNoHttpOnly');
  if (!flags.sameSite) issue('cookieNoSameSite');
  if (flags.sameSite === 'none' && !flags.secure) issue('cookieSameSiteNoneInsecure');
  if (flags.maxAge !== null && flags.expires) issue('cookieBothLifetimes');
  if (flags.maxAge !== null && flags.maxAge <= 0) issue('cookieDeleted');
  else if (flags.expiresAt !== null && flags.expiresAt <= now) issue('cookieExpired', { date: flags.expires });
  if (name.startsWith('__Host-')) {
    if (!flags.secure || flags.domain || flags.path !== '/') issue('cookieHostPrefix');
  } else if (name.startsWith('__Secure-') && !flags.secure) issue('cookieSecurePrefix');
  const size = name.length + cookieValue.length;
  if (size > 4096) issue('cookieTooBig', { n: size });

  return { name, value: cookieValue, attrs, flags, session, size, issues };
}

/* --------------------------- Content-Security-Policy ---------------------- */

/* Les sources qui affaiblissent réellement une politique. Le reste — nonces,
   empreintes, origines nommées — n'est pas jugé ici : l'outil signale, il ne
   prétend pas auditer. */
const CSP_RISKS = new Map([
  ["'unsafe-inline'", 'cspUnsafeInline'],
  ["'unsafe-eval'", 'cspUnsafeEval'],
  ["'unsafe-hashes'", 'cspUnsafeHashes'],
  ['*', 'cspWildcard'],
  ['data:', 'cspDataScheme'],
  ['blob:', 'cspBlobScheme'],
  ['http:', 'cspOpenScheme'],
  ['https:', 'cspOpenScheme'],
  ['filesystem:', 'cspOpenScheme'],
]);

/** Les directives qu'on attend d'une politique sérieuse. */
export const CSP_EXPECTED = ['default-src', 'object-src', 'base-uri', 'frame-ancestors'];

/** Les directives dont la source compte vraiment pour l'exécution de script. */
const CSP_EXECUTABLE = new Set(['script-src', 'script-src-elem', 'script-src-attr', 'default-src', 'worker-src']);

/**
 * `{ directives, notes, missing }`.
 * Une directive porte `{ name, sources, risks }`, chaque risque étant
 * `{ key, params }` : `unsafe-inline`, `unsafe-eval`, les jokers et les
 * schémas ouverts, qui sont les valeurs réellement affaiblissantes.
 */
export function parseCsp(value, { reportOnly = false } = {}) {
  const directives = [];
  const notes = [];
  const seen = new Set();

  for (const part of splitOutsideQuotes(value, ';')) {
    if (!part) continue;
    const pieces = part.split(/[ \t]+/).filter(Boolean).slice(0, LIMITS.items);
    const name = str(pieces[0] || '', 64).toLowerCase();
    if (!name) continue;
    const sources = pieces.slice(1).map((s) => clean(s, 512));
    if (seen.has(name)) notes.push({ key: 'cspDuplicate', params: { name } });
    seen.add(name);

    const risks = [];
    for (const source of sources) {
      const low = source.toLowerCase();
      const risk = CSP_RISKS.get(low);
      // Un joker n'est pas un risque partout : dans `img-src`, c'est un choix
      // courant. On le dit, sans le peindre en rouge ailleurs qu'où il pèse.
      if (risk) risks.push({ key: risk, params: { name, source } });
      else if (low.endsWith(':*') || low.startsWith('*.')) risks.push({ key: 'cspBroadHost', params: { name, source } });
    }
    if (!sources.length) notes.push({ key: 'cspEmptyDirective', params: { name } });
    directives.push({
      name, sources, risks,
      executable: CSP_EXECUTABLE.has(name),
      none: sources.length === 1 && sources[0].toLowerCase() === "'none'",
    });
    if (directives.length >= LIMITS.items) break;
  }

  const missing = CSP_EXPECTED.filter((name) => !seen.has(name));
  // `default-src` couvre `object-src` et les autres ; `base-uri` et
  // `frame-ancestors`, non — elles ne retombent sur rien.
  const covered = seen.has('default-src');
  const realMissing = missing.filter((name) => !(covered && name === 'object-src'));
  if (reportOnly) notes.push({ key: 'cspReportOnly', params: {} });
  if (!directives.length) notes.push({ key: 'cspEmpty', params: {} });

  return { directives, notes, missing: realMissing, reportOnly };
}

/* ----------------------- Strict-Transport-Security ------------------------ */

/** Six mois : le plancher exigé par la liste de préchargement. */
export const HSTS_PRELOAD_MIN = 31536000;
const HSTS_SHORT = 15552000;

export function parseHsts(value) {
  const issues = [];
  let maxAge = null;
  let includeSubDomains = false;
  let preload = false;

  for (const part of splitOutsideQuotes(value, ';')) {
    if (!part) continue;
    const { name, value: arg, hasValue } = splitPair(part);
    const id = name.toLowerCase();
    if (id === 'max-age') {
      maxAge = toSeconds(arg);
      if (hasValue && maxAge === null) issues.push({ key: 'hstsBadMaxAge', params: { value: clean(arg, 40) } });
    } else if (id === 'includesubdomains') includeSubDomains = true;
    else if (id === 'preload') preload = true;
    else if (id) issues.push({ key: 'hstsUnknown', params: { name: clean(id, 40) } });
  }

  if (maxAge === null) issues.push({ key: 'hstsNoMaxAge', params: {} });
  else if (maxAge === 0) issues.push({ key: 'hstsZero', params: {} });
  else if (maxAge < HSTS_SHORT) issues.push({ key: 'hstsShort', params: { n: maxAge } });
  if (preload && !includeSubDomains) issues.push({ key: 'hstsPreloadNoSubdomains', params: {} });
  if (preload && (maxAge === null || maxAge < HSTS_PRELOAD_MIN)) {
    issues.push({ key: 'hstsPreloadShort', params: { min: HSTS_PRELOAD_MIN } });
  }
  return { maxAge, includeSubDomains, preload, issues };
}

/* ------------------------------ Content-Type ------------------------------ */

export function parseContentType(value) {
  const parts = splitOutsideQuotes(value, ';');
  const essence = clean(parts[0] || '', 200).toLowerCase();
  const slash = essence.indexOf('/');
  const type = slash === -1 ? essence : essence.slice(0, slash);
  const subtype = slash === -1 ? '' : essence.slice(slash + 1);
  const params = [];
  const issues = [];
  let charset = '';
  let boundary = '';

  for (const part of parts.slice(1)) {
    if (!part) continue;
    const { name, value: arg } = splitPair(part);
    const id = name.toLowerCase();
    if (!id) continue;
    params.push({ name: id, value: clean(arg, 300) });
    if (id === 'charset') charset = clean(arg, 60).toLowerCase();
    if (id === 'boundary') boundary = clean(arg, 200);
    if (params.length >= LIMITS.items) break;
  }

  if (!essence || !subtype) issues.push({ key: 'ctMalformed', params: { value: clean(value, 80) } });
  const textish = type === 'text' || ['json', 'javascript', 'xml', 'xhtml+xml', 'ld+json', 'csv'].includes(subtype);
  if (textish && !charset && subtype !== 'json' && subtype !== 'ld+json') {
    issues.push({ key: 'ctNoCharset', params: {} });
  }
  if (charset && !['utf-8', 'utf8'].includes(charset)) issues.push({ key: 'ctLegacyCharset', params: { charset } });
  if (subtype === 'json' && charset) issues.push({ key: 'ctJsonCharset', params: {} });
  if (type === 'multipart' && !boundary) issues.push({ key: 'ctNoBoundary', params: {} });

  return { essence, type, subtype, params, charset, boundary, issues };
}

/* -------------------------------- Accept* -------------------------------- */

/**
 * Une liste de préférences (`Accept`, `Accept-Language`, `Accept-Encoding`),
 * triée par qualité décroissante. Le tri est stable : à `q` égal, l'ordre de
 * la source est conservé, comme le veut la négociation de contenu.
 */
export function parseAccept(value) {
  const items = [];
  for (const part of splitOutsideQuotes(value)) {
    if (!part) continue;
    const pieces = splitOutsideQuotes(part, ';');
    const name = clean(pieces[0] || '', 200);
    if (!name) continue;
    let q = 1;
    let badQ = false;
    const params = [];
    for (const extra of pieces.slice(1)) {
      const { name: pn, value: pv } = splitPair(extra);
      const id = pn.toLowerCase();
      if (id === 'q') {
        if (/^(?:0(?:\.[0-9]{1,3})?|1(?:\.0{1,3})?)$/.test(pv.trim())) q = Number(pv);
        else badQ = true;
      } else if (id) params.push({ name: id, value: clean(pv, 200) });
    }
    items.push({ value: name, q, params, badQ, order: items.length });
    if (items.length >= LIMITS.items) break;
  }
  return items.slice().sort((a, b) => (b.q - a.q) || (a.order - b.order));
}

/* ------------------------------ Authorization ----------------------------- */

/* Un `Authorization` collé est un secret vivant : rien n'est décodé au-delà de
   ce qui aide à diagnostiquer. Pour Basic, l'identifiant est utile — le mot de
   passe ne l'est jamais, et n'est donc pas extrait. Pour Bearer, on dit
   seulement si le jeton a la forme d'un JWT. */
const JWT_SHAPE = /^[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*$/;

/** Décode l'identifiant d'un `Basic` sans jamais toucher au mot de passe. */
function basicUser(token) {
  const clean64 = String(token || '').trim();
  if (!clean64 || !/^[A-Za-z0-9+/]{1,8192}={0,2}$/.test(clean64)) return '';
  let binary = '';
  try { binary = atob(clean64); } catch { return ''; }
  const colon = binary.indexOf(':');
  if (colon === -1) return '';
  // `atob` rend des octets, pas des caractères : l'identifiant est relu en
  // UTF-8, sinon un nom accentué ressortirait en mojibake.
  const bytes = Uint8Array.from(binary.slice(0, colon), (c) => c.charCodeAt(0) & 0xff);
  try { return clean(new TextDecoder('utf-8', { fatal: false }).decode(bytes), 200); }
  catch { return clean(binary.slice(0, colon), 200); }
}

export function parseAuthorization(value) {
  const raw = clean(value, LIMITS.value);
  const space = raw.indexOf(' ');
  const scheme = (space === -1 ? raw : raw.slice(0, space)).trim();
  const rest = space === -1 ? '' : raw.slice(space + 1).trim();
  const id = scheme.toLowerCase();
  const notes = [];
  const out = { scheme, id, token: rest, params: [], user: '', jwt: false, notes };

  if (!scheme) { notes.push({ key: 'authEmpty', params: {} }); return out; }
  if (id === 'basic') {
    out.user = basicUser(rest);
    if (!out.user) notes.push({ key: 'authBasicUnreadable', params: {} });
    notes.push({ key: 'authBasicClear', params: {} });
  } else if (id === 'bearer') {
    out.jwt = JWT_SHAPE.test(rest);
    if (out.jwt) notes.push({ key: 'authBearerJwt', params: {} });
  } else if (id === 'digest' || rest.includes('=')) {
    for (const part of splitOutsideQuotes(rest)) {
      const { name, value: arg } = splitPair(part);
      if (!name) continue;
      out.params.push({ name: name.toLowerCase(), value: clean(arg, 300) });
      if (out.params.length >= LIMITS.items) break;
    }
  }
  if (!rest) notes.push({ key: 'authNoToken', params: {} });
  return out;
}

/* -------------------------------- User-Agent ------------------------------ */

/* Une chaîne d'agent est un mensonge convenu : chaque navigateur y recopie le
   nom des précédents. L'ordre des règles est donc la logique — le premier
   motif qui répond gagne, et les imitateurs passent avant les imités. */
const VERSION = '([0-9]+(?:[._][0-9]+){0,3})';

const BROWSERS = [
  ['Edge', new RegExp(`Edg(?:e|A|iOS)?/${VERSION}`)],
  ['Opera', new RegExp(`(?:OPR|Opera)/${VERSION}`)],
  ['Samsung Internet', new RegExp(`SamsungBrowser/${VERSION}`)],
  ['Vivaldi', new RegExp(`Vivaldi/${VERSION}`)],
  ['Brave', new RegExp(`Brave/${VERSION}`)],
  ['Yandex', new RegExp(`YaBrowser/${VERSION}`)],
  ['Firefox', new RegExp(`(?:Firefox|FxiOS)/${VERSION}`)],
  ['Chrome', new RegExp(`(?:Chrome|CriOS|Chromium)/${VERSION}`)],
  ['Safari', new RegExp(`Version/${VERSION}(?:[^)]{0,80})? Safari/`)],
  ['curl', new RegExp(`curl/${VERSION}`)],
  ['Wget', new RegExp(`Wget/${VERSION}`)],
  ['HTTPie', new RegExp(`HTTPie/${VERSION}`)],
  ['Python requests', new RegExp(`python-requests/${VERSION}`)],
  ['Postman', new RegExp(`PostmanRuntime/${VERSION}`)],
  ['Node.js', new RegExp(`node(?:-fetch)?/${VERSION}`, 'i')],
  ['Go', new RegExp(`Go-http-client/${VERSION}`)],
  ['Java', new RegExp(`Java/${VERSION}`)],
];

const ENGINES = [
  ['Blink', /Chrome\/[0-9]/],
  ['Gecko', /Gecko\/[0-9]|rv:[0-9]/],
  ['WebKit', /AppleWebKit\/([0-9]+(?:\.[0-9]+)*)/],
  ['Trident', /Trident\/([0-9.]+)/],
];

const SYSTEMS = [
  ['Android', new RegExp(`Android[ /]${VERSION}`)],
  ['Android', /Android/],
  ['iOS', new RegExp(`(?:iPhone|iPad|iPod)[^)]{0,40}?OS ${VERSION}`)],
  ['iOS', /iPhone|iPad|iPod/],
  ['Windows', /Windows NT 10\.0/],
  ['Windows', /Windows/],
  ['macOS', new RegExp(`Mac OS X ${VERSION}`)],
  ['macOS', /Macintosh|Mac OS X/],
  ['ChromeOS', /CrOS/],
  ['Linux', /Linux|X11/],
];

const WINDOWS_NAMES = new Map([['10.0', '10 / 11'], ['6.3', '8.1'], ['6.2', '8'], ['6.1', '7']]);

const BOT = /(?:bot|crawler|spider|slurp|facebookexternalhit|bingpreview|duckduckgo|pingdom|uptimerobot|headlesschrome|lighthouse)/i;

const version = (m) => (m && m[1] ? m[1].replace(/_/g, '.') : '');

/**
 * `{ browser, engine, os, bot, raw }` — chacun `{ name, version }`.
 * Une chaîne qu'on ne reconnaît pas ressort avec des noms vides plutôt qu'avec
 * une devinette : mieux vaut ne rien dire que dire faux.
 */
export function parseUserAgent(value) {
  const raw = clean(value, 2048);
  const out = {
    raw,
    browser: { name: '', version: '' },
    engine: { name: '', version: '' },
    os: { name: '', version: '' },
    bot: BOT.test(raw),
  };
  if (!raw) return out;

  for (const [name, re] of BROWSERS) {
    const m = re.exec(raw);
    if (m) { out.browser = { name, version: version(m) }; break; }
  }
  for (const [name, re] of ENGINES) {
    const m = re.exec(raw);
    if (m) { out.engine = { name, version: version(m) }; break; }
  }
  for (const [name, re] of SYSTEMS) {
    const m = re.exec(raw);
    if (m) {
      let v = version(m);
      if (name === 'Windows') {
        const nt = /Windows NT ([0-9.]+)/.exec(raw);
        v = nt ? (WINDOWS_NAMES.get(nt[1]) || `NT ${nt[1]}`) : '';
      }
      out.os = { name, version: v };
      break;
    }
  }
  // Un outil en ligne de commande n'a ni moteur ni système à déduire.
  if (['curl', 'Wget', 'HTTPie', 'Python requests', 'Go', 'Java', 'Postman'].includes(out.browser.name)) {
    out.engine = { name: '', version: '' };
  }
  return out;
}

/* --------------------------- Posture de sécurité -------------------------- */

/* Chaque entrée est un en-tête défensif : son identifiant sert de clé de
   traduction (`hh.sec.<id>.name` et `hh.sec.<id>.why`), `check` rend le
   verdict. `scope` dit à quel type de message l'en-tête s'applique — une
   requête n'a pas à porter de CSP. */

const level = (value, key, params) => ({ level: value, note: key ? { key, params: params || {} } : null });

export const SECURITY_HEADERS = [
  {
    id: 'strict-transport-security',
    check: (value) => {
      const { maxAge, issues } = parseHsts(value);
      if (issues.some((i) => ['hstsNoMaxAge', 'hstsZero'].includes(i.key))) return level('warn', 'secHstsWeak');
      if (maxAge !== null && maxAge < HSTS_SHORT) return level('warn', 'secHstsShort', { n: maxAge });
      return level('ok');
    },
  },
  {
    id: 'content-security-policy',
    check: (value) => {
      const csp = parseCsp(value);
      const risky = csp.directives.filter((d) => d.executable && d.risks.length);
      if (risky.length) return level('warn', 'secCspWeak', { name: risky[0].name });
      if (csp.missing.length) return level('warn', 'secCspMissing', { list: csp.missing.join(', ') });
      return level('ok');
    },
  },
  {
    id: 'x-content-type-options',
    check: (value) => (value.trim().toLowerCase() === 'nosniff' ? level('ok') : level('warn', 'secNosniff')),
  },
  {
    id: 'x-frame-options',
    optionalWhen: (keys) => keys.has('content-security-policy'),
    check: (value) => {
      const v = value.trim().toLowerCase();
      if (v === 'deny' || v === 'sameorigin') return level('ok');
      return level('warn', 'secXfoValue', { value: clean(value, 60) });
    },
  },
  {
    id: 'referrer-policy',
    check: (value) => {
      const v = value.trim().toLowerCase();
      const leaky = ['unsafe-url', 'no-referrer-when-downgrade', 'origin-when-cross-origin', ''];
      return leaky.includes(v) ? level('warn', 'secReferrerLeaky', { value: clean(value, 60) }) : level('ok');
    },
  },
  { id: 'permissions-policy', check: () => level('ok') },
  {
    id: 'cross-origin-opener-policy',
    check: (value) => (value.trim().toLowerCase().startsWith('same-origin') ? level('ok') : level('warn', 'secCoopWeak')),
  },
  {
    id: 'cross-origin-resource-policy',
    check: (value) => (['same-origin', 'same-site'].includes(value.trim().toLowerCase())
      ? level('ok') : level('warn', 'secCorpWeak')),
  },
];

/* Ceux-là ne devraient pas être là. La présence est le problème. */
export const DISCLOSING_HEADERS = ['server', 'x-powered-by', 'x-aspnet-version', 'x-aspnetmvc-version',
  'x-generator', 'x-drupal-cache', 'x-runtime', 'x-version'];

/**
 * La revue de posture : un verdict par en-tête défensif, plus les en-têtes
 * bavards trouvés. Ne s'applique qu'à une réponse — une requête n'a pas de
 * posture à tenir.
 *
 * Renvoie `{ applicable, items, disclosing, legacy, score }`, où un `item` est
 * `{ id, present, level: 'ok' | 'warn' | 'missing' | 'optional', value, note }`.
 */
export function securityReview(groups, { kind = 'response' } = {}) {
  const byKey = new Map(groups.map((g) => [g.key, g]));
  const keys = new Set(byKey.keys());
  if (kind === 'request') return { applicable: false, items: [], disclosing: [], legacy: [], score: { ok: 0, total: 0 } };

  const items = SECURITY_HEADERS.map((spec) => {
    const group = byKey.get(spec.id);
    if (!group) {
      const optional = typeof spec.optionalWhen === 'function' && spec.optionalWhen(keys);
      return {
        id: spec.id, present: false, value: '',
        level: optional ? 'optional' : 'missing',
        note: optional ? { key: 'secSupersededByCsp', params: {} } : null,
      };
    }
    const value = group.values[0];
    const verdict = spec.check(value);
    return { id: spec.id, present: true, value, level: verdict.level, note: verdict.note };
  });

  // Une CSP en report-only ne protège rien : elle observe.
  if (!byKey.has('content-security-policy') && byKey.has('content-security-policy-report-only')) {
    const item = items.find((x) => x.id === 'content-security-policy');
    if (item) item.note = { key: 'secCspReportOnlyOnly', params: {} };
  }

  const disclosing = DISCLOSING_HEADERS
    .filter((id) => byKey.has(id))
    .map((id) => ({ id, value: byKey.get(id).values[0] }));

  const legacy = [];
  if (byKey.has('x-xss-protection')) {
    const value = byKey.get('x-xss-protection').values[0].trim();
    legacy.push({ id: 'x-xss-protection', value, harmful: !/^0\b/.test(value) });
  }
  if (byKey.has('expires') && byKey.has('cache-control')) legacy.push({ id: 'expires', value: byKey.get('expires').values[0], harmful: false });
  if (byKey.has('pragma')) legacy.push({ id: 'pragma', value: byKey.get('pragma').values[0], harmful: false });

  const counted = items.filter((x) => x.level !== 'optional');
  return {
    applicable: true,
    items,
    disclosing,
    legacy,
    score: { ok: counted.filter((x) => x.level === 'ok').length, total: counted.length },
  };
}

/* ------------------------------ L'analyse entière -------------------------- */

/** Les en-têtes que l'outil sait décomposer, et par quoi. */
const STRUCTURED = new Map([
  ['cache-control', 'cacheControl'],
  ['set-cookie', 'setCookie'],
  ['content-security-policy', 'csp'],
  ['content-security-policy-report-only', 'csp'],
  ['strict-transport-security', 'hsts'],
  ['content-type', 'contentType'],
  ['accept', 'accept'],
  ['accept-language', 'accept'],
  ['accept-encoding', 'accept'],
  ['authorization', 'authorization'],
  ['proxy-authorization', 'authorization'],
  ['user-agent', 'userAgent'],
]);

/**
 * Le modèle complet : découpage, regroupement, décompositions, revue de
 * posture. Rien n'est masqué à ce niveau — les valeurs sortent telles quelles,
 * accompagnées de `secret: true` quand elles en sont, et c'est l'interface qui
 * décide de les montrer ou non.
 */
export function analyse(text, { now = Date.now() } = {}) {
  const block = parseHeaderBlock(text);
  const groups = groupHeaders(block.headers);

  const details = [];
  for (const group of groups) {
    const kindOf = STRUCTURED.get(group.key);
    if (!kindOf) continue;
    for (const value of group.values.slice(0, LIMITS.items)) {
      if (kindOf === 'cacheControl') details.push({ key: group.key, canonical: group.canonical, kind: kindOf, value, data: parseCacheControl(value) });
      else if (kindOf === 'setCookie') details.push({ key: group.key, canonical: group.canonical, kind: kindOf, value, data: parseSetCookie(value, { now }) });
      else if (kindOf === 'csp') details.push({ key: group.key, canonical: group.canonical, kind: kindOf, value, data: parseCsp(value, { reportOnly: group.key.endsWith('report-only') }) });
      else if (kindOf === 'hsts') details.push({ key: group.key, canonical: group.canonical, kind: kindOf, value, data: parseHsts(value) });
      else if (kindOf === 'contentType') details.push({ key: group.key, canonical: group.canonical, kind: kindOf, value, data: parseContentType(value) });
      else if (kindOf === 'accept') details.push({ key: group.key, canonical: group.canonical, kind: kindOf, value, data: parseAccept(value) });
      else if (kindOf === 'authorization') details.push({ key: group.key, canonical: group.canonical, kind: kindOf, value, data: parseAuthorization(value) });
      else if (kindOf === 'userAgent') details.push({ key: group.key, canonical: group.canonical, kind: kindOf, value, data: parseUserAgent(value) });
    }
  }

  const security = securityReview(groups, { kind: block.kind });
  const secrets = block.headers.filter((h) => secretHeader(h.key)).length;

  return {
    kind: block.kind,
    start: block.start,
    headers: block.headers.map((h) => ({ ...h, secret: secretHeader(h.key) })),
    groups,
    repeated: repeated(groups),
    details,
    security,
    notes: block.notes,
    counts: { headers: block.headers.length, unique: groups.length, secrets },
  };
}

/** Le bloc remis au propre : noms canoniques, valeurs repliées recollées, et
    secrets masqués si on le demande. */
export function normalizedText(model, { mask = true } = {}) {
  const lines = [];
  if (model.start) lines.push(model.start.raw);
  for (const header of model.headers) {
    const value = mask && header.secret ? maskHeaderValue(header.key, header.value) : header.value;
    lines.push(`${header.canonical}: ${value}`);
  }
  return lines.join('\n');
}
