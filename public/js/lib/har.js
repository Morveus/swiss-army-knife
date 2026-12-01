/**
 * Lecture d'un export réseau HAR (HTTP Archive, format JSON de la spécification
 * « HTTP Archive 1.2 »).
 *
 * Un HAR transporte les cookies, les en-têtes `Authorization` et les jetons de
 * session de celui qui l'a produit. Ce module est donc écrit pour deux choses
 * à la fois :
 *
 * 1. **Lire un JSON réputé hostile.** Ce qui est déposé peut être malformé,
 *    gigantesque, profondément imbriqué, ou construit pour polluer
 *    `Object.prototype`. D'où des bornes explicites — taille du texte, nombre
 *    d'entrées, profondeur — une mesure de profondeur sans récursion, aucune
 *    lecture de clé autrement que par `Object.keys` / `hasOwnProperty`, et
 *    aucun regroupement autrement que par `Map`. Rien de ce qui est lu ici ne
 *    peut atteindre un prototype.
 * 2. **Ne jamais recracher un secret par accident.** `sensitiveHeader`,
 *    `sensitiveParam` et `looksLikeSecret` disent ce qui doit être masqué ;
 *    `redactUrl` et `toSummaryText` produisent du texte déjà expurgé. La
 *    révélation est une décision de l'interface, jamais un défaut.
 *
 * Tout ce fichier est pur : aucun DOM, aucun réseau, aucune horloge. Aucune URL
 * lue ici ne devient un lien : ce sont des chaînes de caractères, point.
 */

import { t } from '../i18n.js';

/* ------------------------------- Les bornes ------------------------------- */

/** Un HAR de plus de 48 Mo est refusé : au-delà, l'onglet ne répond plus. */
export const MAX_BYTES = 48 * 1024 * 1024;
/** Caractères acceptés par `parseHar` (un HAR est de l'UTF-8, donc ≥ octets). */
export const MAX_TEXT = 48 * 1024 * 1024;
/** Entrées lues. Le reste est annoncé comme tronqué, jamais lu en silence. */
export const MAX_ENTRIES = 20_000;
/** Profondeur d'imbrication du JSON. */
export const MAX_DEPTH = 64;
/** Nœuds visités par la mesure de profondeur. */
export const MAX_NODES = 3_000_000;
/** Longueur retenue pour une valeur d'en-tête ou de paramètre. */
export const MAX_VALUE = 8192;
/** Corps conservé pour l'affichage. Au-delà, il est coupé et annoncé. */
export const MAX_BODY = 200_000;

/** Ce qui remplace une valeur sensible tant qu'elle n'est pas révélée. */
export const MASK = '••••••••';

/* --------------------------- Lectures défensives --------------------------- */

const UNSAFE_KEY = new Set(['__proto__', 'constructor', 'prototype']);

/** Lit une propriété propre, en refusant les clés qui touchent aux prototypes. */
function own(source, key) {
  if (!source || typeof source !== 'object') return undefined;
  if (UNSAFE_KEY.has(key)) return undefined;
  return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
}

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const asArray = (v) => (Array.isArray(v) ? v : []);
const asString = (v, max = MAX_VALUE) => (typeof v === 'string' ? v.slice(0, max) : '');
const asNumber = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
/** Un compteur HAR : `-1` veut dire « inconnu », et n'est pas un nombre d'octets. */
const asCount = (v) => { const n = asNumber(v); return Number.isFinite(n) && n >= 0 ? n : NaN; };

/** Profondeur bornée, mesurée avec une pile explicite : jamais de récursion. */
function checkDepth(root) {
  const stack = [[root, 1]];
  let seen = 0;
  while (stack.length) {
    const [value, depth] = stack.pop();
    if (++seen > MAX_NODES) throw new Error(t('har.errTooBig', { max: MAX_NODES }));
    if (!value || typeof value !== 'object') continue;
    if (depth > MAX_DEPTH) throw new Error(t('har.errTooDeep', { max: MAX_DEPTH }));
    if (Array.isArray(value)) { for (const item of value) stack.push([item, depth + 1]); continue; }
    for (const k of Object.keys(value)) stack.push([value[k], depth + 1]);
  }
}

/* ------------------------------ Les familles ------------------------------ */

/** Familles de contenu affichées et regroupées. `other` est le refuge. */
export const TYPES = ['html', 'css', 'js', 'json', 'xml', 'image', 'font', 'media', 'wasm', 'text', 'other'];

const MIME_TYPE = [
  [/^text\/html\b|^application\/xhtml\b/, 'html'],
  [/^text\/css\b/, 'css'],
  [/javascript\b|^application\/ecmascript\b/, 'js'],
  [/^application\/wasm\b/, 'wasm'],
  [/json\b/, 'json'],
  [/xml\b/, 'xml'],
  [/^image\//, 'image'],
  [/^font\/|^application\/(x-)?font|^application\/vnd\.ms-fontobject\b/, 'font'],
  [/^audio\/|^video\//, 'media'],
  [/^text\//, 'text'],
];

const EXT_TYPE = new Map(Object.entries({
  html: 'html', htm: 'html', css: 'css', js: 'js', mjs: 'js', cjs: 'js',
  json: 'json', map: 'json', xml: 'xml', svg: 'image', png: 'image', jpg: 'image',
  jpeg: 'image', gif: 'image', webp: 'image', avif: 'image', ico: 'image', bmp: 'image',
  woff: 'font', woff2: 'font', ttf: 'font', otf: 'font', eot: 'font',
  mp3: 'media', mp4: 'media', webm: 'media', ogg: 'media', wav: 'media', m4a: 'media',
  wasm: 'wasm', txt: 'text', csv: 'text', md: 'text',
}));

/** Famille d'une réponse : d'abord son type MIME, sinon l'extension de l'URL. */
export function classify(mimeType, url = '') {
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  for (const [re, type] of MIME_TYPE) if (re.test(mime)) return type;
  const path = splitUrl(url).path;
  const dot = path.lastIndexOf('.');
  if (dot > -1) {
    const ext = path.slice(dot + 1).toLowerCase();
    if (EXT_TYPE.has(ext)) return EXT_TYPE.get(ext);
  }
  return 'other';
}

/* --------------------------------- Les URL --------------------------------- */

/**
 * Découpe une URL sans jamais la charger. `new URL` est une analyse pure ;
 * une URL relative ou malformée retombe sur une découpe textuelle.
 */
export function splitUrl(url) {
  const raw = typeof url === 'string' ? url : '';
  try {
    const u = new URL(raw);
    return {
      scheme: u.protocol.replace(/:$/, ''),
      host: u.host,
      path: u.pathname,
      query: u.search.replace(/^\?/, ''),
      hash: u.hash,
    };
  } catch { /* URL relative ou tordue : découpe à la main, ci-dessous */ }
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(raw);
  if (m) return { scheme: m[1].toLowerCase(), host: m[2], path: m[3] || '/', query: m[4] || '', hash: m[5] || '' };
  const [before, ...rest] = raw.split('?');
  return { scheme: '', host: '', path: before, query: rest.join('?').split('#')[0] || '', hash: '' };
}

const decodePlus = (s) => {
  try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; }
};

/** Paires `nom=valeur` d'une chaîne de requête, décodées sans jamais lever. */
export function parseQuery(query) {
  const out = [];
  for (const part of String(query || '').split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const name = eq === -1 ? part : part.slice(0, eq);
    const value = eq === -1 ? '' : part.slice(eq + 1);
    out.push({ name: decodePlus(name), value: decodePlus(value) });
  }
  return out;
}

/* ---------------------------- Ce qui est secret ---------------------------- */

/** En-têtes dont la valeur est un secret par nature, quelle qu'elle soit. */
export const SENSITIVE_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'www-authenticate', 'proxy-authenticate',
  'cookie', 'set-cookie', 'cookie2', 'set-cookie2',
  'x-api-key', 'api-key', 'apikey', 'x-auth-token', 'x-authorization', 'x-access-token',
  'x-session-token', 'x-csrf-token', 'x-xsrf-token', 'csrf-token', 'x-amz-security-token',
  'x-goog-api-key', 'x-secret', 'x-refresh-token', 'x-id-token', 'authentication',
]);

export const sensitiveHeader = (name) => SENSITIVE_HEADERS.has(String(name || '').trim().toLowerCase());

/** Noms de paramètres qui portent habituellement un jeton. */
const SENSITIVE_PARAM = /(^|[^a-z0-9])(auth|authorization|token|access_?token|id_?token|refresh_?token|api_?key|apikey|secret|password|passwd|pwd|pass|session|sessionid|sid|sig|signature|jwt|bearer|credential|otp|code|key|salt|nonce)([^a-z0-9]|$)/i;

export const sensitiveParam = (name) => SENSITIVE_PARAM.test(String(name || ''));

const JWT = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}$/;
const LONG_OPAQUE = /^[A-Za-z0-9_\-+/=]{40,}$/;

/** Une valeur qui *ressemble* à un secret, même sous un nom anodin. */
export function looksLikeSecret(value) {
  const v = String(value || '').trim();
  if (v.length < 20) return false;
  return JWT.test(v) || LONG_OPAQUE.test(v);
}

/** Verdict complet sur une paire nom/valeur, en-tête ou paramètre. */
export function isSecretPair(name, value, { header = false } = {}) {
  if (header && sensitiveHeader(name)) return true;
  if (sensitiveParam(name)) return true;
  return looksLikeSecret(value);
}

/** L'URL expurgée d'une entrée, recalculée si elle n'a pas été mémorisée. */
export const safeUrl = (entry) => (typeof entry?.redactedUrl === 'string' ? entry.redactedUrl : redactUrl(entry?.url));

/** Remplace par `MASK` la valeur des paramètres sensibles d'une URL. */
export function redactUrl(url) {
  const parts = splitUrl(url);
  if (!parts.query) return typeof url === 'string' ? url : '';
  const kept = parseQuery(parts.query)
    .map(({ name, value }) => `${name}=${isSecretPair(name, value) ? MASK : value}`)
    .join('&');
  const head = parts.host
    ? `${parts.scheme ? `${parts.scheme}://` : ''}${parts.host}${parts.path}`
    : parts.path;
  return `${head}?${kept}`;
}

/* ------------------------------ L'analyse HAR ------------------------------ */

const nameValue = (list, max = MAX_VALUE) => asArray(list).slice(0, 500).map((raw) => {
  const o = asObject(raw);
  return { name: asString(own(o, 'name'), 512), value: asString(own(o, 'value'), max) };
}).filter((p) => p.name !== '' || p.value !== '');

const readCookies = (list) => asArray(list).slice(0, 500).map((raw) => {
  const o = asObject(raw);
  return {
    name: asString(own(o, 'name'), 512),
    value: asString(own(o, 'value'), MAX_VALUE),
    domain: asString(own(o, 'domain'), 512),
    path: asString(own(o, 'path'), 512),
    expires: asString(own(o, 'expires'), 128),
    httpOnly: own(o, 'httpOnly') === true,
    secure: own(o, 'secure') === true,
  };
}).filter((c) => c.name !== '');

/** Les phases d'une requête, dans l'ordre où elles se produisent. */
export const PHASES = ['blocked', 'dns', 'connect', 'ssl', 'send', 'wait', 'receive'];

const readTimings = (raw) => {
  const o = asObject(raw);
  const out = Object.create(null);
  for (const phase of PHASES) {
    const n = asNumber(own(o, phase));
    out[phase] = Number.isFinite(n) && n >= 0 ? n : NaN;
  }
  return out;
};

/** Une entrée HAR normalisée. Rien n'est supposé présent ni bien typé. */
export function readEntry(raw, index) {
  const e = asObject(raw) || {};
  const req = asObject(own(e, 'request')) || {};
  const res = asObject(own(e, 'response')) || {};
  const content = asObject(own(res, 'content')) || {};
  const post = asObject(own(req, 'postData'));

  const url = asString(own(req, 'url'), 4096);
  const parts = splitUrl(url);
  const mime = asString(own(content, 'mimeType'), 256);
  const time = asCount(own(e, 'time'));
  const started = asString(own(e, 'startedDateTime'), 64);

  // Le poids transféré : `bodySize` quand le producteur le connaît, sinon la
  // taille décompressée annoncée par `content`. Un `-1` n'est pas un zéro.
  const headersSize = asCount(own(res, 'headersSize'));
  const bodySize = asCount(own(res, 'bodySize'));
  const contentSize = asCount(own(content, 'size'));
  const transferred = Number.isFinite(bodySize)
    ? bodySize + (Number.isFinite(headersSize) ? headersSize : 0)
    : contentSize;

  const query = nameValue(own(req, 'queryString'));
  const status = asNumber(own(res, 'status'));
  const postText = own(post, 'text');

  return {
    index,
    startedDateTime: started,
    startedAt: Date.parse(started),
    time: Number.isFinite(time) ? time : NaN,
    timings: readTimings(own(e, 'timings')),
    method: asString(own(req, 'method'), 32).toUpperCase() || '-',
    url,
    // L'URL expurgée est calculée une fois : l'affichage, le filtre et la
    // synthèse s'en servent tous, et aucun d'eux ne doit voir l'originale.
    redactedUrl: redactUrl(url),
    scheme: parts.scheme,
    host: parts.host,
    path: parts.path,
    httpVersion: asString(own(res, 'httpVersion'), 32),
    status: Number.isFinite(status) ? status : 0,
    statusText: asString(own(res, 'statusText'), 256),
    redirectURL: asString(own(res, 'redirectURL'), 4096),
    mime,
    type: classify(mime, url),
    size: Number.isFinite(transferred) ? transferred : NaN,
    contentSize: Number.isFinite(contentSize) ? contentSize : NaN,
    requestHeaders: nameValue(own(req, 'headers')),
    responseHeaders: nameValue(own(res, 'headers')),
    // Le HAR porte parfois la chaîne de requête déjà découpée ; sinon on la
    // relit dans l'URL, pour que le masquage s'applique dans les deux cas.
    queryString: query.length ? query : parseQuery(parts.query),
    requestCookies: readCookies(own(req, 'cookies')),
    responseCookies: readCookies(own(res, 'cookies')),
    postData: post ? {
      mimeType: asString(own(post, 'mimeType'), 256),
      text: asString(postText, MAX_BODY),
      truncated: typeof postText === 'string' && postText.length > MAX_BODY,
      params: nameValue(own(post, 'params')),
    } : null,
    serverIPAddress: asString(own(e, 'serverIPAddress'), 64),
    connection: asString(own(e, 'connection'), 64),
    pageref: asString(own(e, 'pageref'), 256),
  };
}

/**
 * Analyse un HAR complet. Lève une erreur déjà traduite : l'appelant l'affiche
 * telle quelle, sans rien deviner.
 */
export function parseHar(text) {
  const src = typeof text === 'string' ? text : String(text ?? '');
  if (src.length > MAX_TEXT) throw new Error(t('har.errTooLarge', { max: Math.round(MAX_TEXT / (1024 * 1024)) }));
  if (!src.trim()) throw new Error(t('har.errEmpty'));

  let doc;
  try { doc = JSON.parse(src); }
  catch (e) { throw new Error(t('har.errInvalidJson', { msg: e.message })); }
  checkDepth(doc);

  const log = asObject(own(asObject(doc), 'log'));
  if (!log) throw new Error(t('har.errNotHar'));
  const rawEntries = own(log, 'entries');
  if (!Array.isArray(rawEntries)) throw new Error(t('har.errNotHar'));

  const truncated = rawEntries.length > MAX_ENTRIES;
  const entries = rawEntries.slice(0, MAX_ENTRIES).map((raw, i) => readEntry(raw, i));

  const creator = asObject(own(log, 'creator'));
  const browser = asObject(own(log, 'browser'));
  const pages = asArray(own(log, 'pages')).slice(0, 500).map((raw) => {
    const p = asObject(raw);
    return {
      id: asString(own(p, 'id'), 256),
      title: asString(own(p, 'title'), 512),
      startedDateTime: asString(own(p, 'startedDateTime'), 64),
    };
  });

  return {
    version: asString(own(log, 'version'), 32),
    creator: creator ? { name: asString(own(creator, 'name'), 128), version: asString(own(creator, 'version'), 64) } : null,
    browser: browser ? { name: asString(own(browser, 'name'), 128), version: asString(own(browser, 'version'), 64) } : null,
    pages,
    entries,
    truncated,
    totalEntries: rawEntries.length,
  };
}

/* ------------------------------- La synthèse ------------------------------- */

/** Famille d'un code de statut : `2xx`, `4xx`… `none` quand il n'y en a pas. */
export function statusGroup(status) {
  if (!Number.isFinite(status) || status <= 0) return 'none';
  return `${Math.floor(status / 100)}xx`;
}

const sumBy = (map, key, bytes) => {
  const cur = map.get(key) || { count: 0, bytes: 0 };
  cur.count += 1;
  cur.bytes += Number.isFinite(bytes) ? bytes : 0;
  map.set(key, cur);
};

/** Nombre de valeurs masquées dans une entrée, par nature. */
export function countSecrets(entry) {
  let headers = 0;
  for (const list of [asArray(entry.requestHeaders), asArray(entry.responseHeaders)]) {
    for (const { name, value } of list) if (isSecretPair(name, value, { header: true })) headers += 1;
  }
  let params = 0;
  for (const { name, value } of asArray(entry.queryString)) if (isSecretPair(name, value)) params += 1;
  const cookies = asArray(entry.requestCookies).length + asArray(entry.responseCookies).length;
  return { headers, params, cookies };
}

/**
 * Vue de synthèse : durée, poids par famille, requêtes par domaine, les plus
 * lentes et les plus lourdes. Aucun regroupement n'indexe un objet nu — que des
 * `Map` — donc aucune clé venue du fichier n'atteint un prototype.
 */
export function summarize(entries) {
  const list = asArray(entries);
  const byType = new Map();
  const byDomain = new Map();
  const byStatus = new Map();
  const byMethod = new Map();
  let totalBytes = 0;
  let totalTime = 0;
  let first = Infinity;
  let last = -Infinity;
  const secrets = { headers: 0, params: 0, cookies: 0 };

  for (const e of list) {
    sumBy(byType, e.type, e.size);
    sumBy(byDomain, e.host || '-', e.size);
    sumBy(byStatus, statusGroup(e.status), e.size);
    sumBy(byMethod, e.method, e.size);
    if (Number.isFinite(e.size)) totalBytes += e.size;
    if (Number.isFinite(e.time)) totalTime += e.time;
    if (Number.isFinite(e.startedAt)) {
      first = Math.min(first, e.startedAt);
      last = Math.max(last, e.startedAt + (Number.isFinite(e.time) ? e.time : 0));
    }
    const s = countSecrets(e);
    secrets.headers += s.headers;
    secrets.params += s.params;
    secrets.cookies += s.cookies;
  }

  const rows = (map) => [...map].map(([key, v]) => ({ key, count: v.count, bytes: v.bytes }));

  const top = (key, n = 10) => list
    .filter((e) => Number.isFinite(e[key]))
    .slice()
    .sort((a, b) => b[key] - a[key])
    .slice(0, n)
    .map((e) => ({ index: e.index, method: e.method, url: safeUrl(e), status: e.status, value: e[key] }));

  return {
    count: list.length,
    totalBytes,
    totalTime,
    wallClock: Number.isFinite(first) && Number.isFinite(last) && last >= first ? last - first : NaN,
    startedAt: Number.isFinite(first) ? first : NaN,
    endedAt: Number.isFinite(last) ? last : NaN,
    byType: rows(byType).sort((a, b) => b.bytes - a.bytes || b.count - a.count),
    byDomain: rows(byDomain).sort((a, b) => b.count - a.count || b.bytes - a.bytes),
    byStatus: rows(byStatus).sort((a, b) => a.key.localeCompare(b.key)),
    byMethod: rows(byMethod).sort((a, b) => b.count - a.count),
    slowest: top('time'),
    heaviest: top('size'),
    secrets,
  };
}

/* ---------------------------- Filtrage et tri ---------------------------- */

export const SORT_KEYS = ['index', 'method', 'url', 'status', 'type', 'size', 'time'];

/**
 * Filtre la liste. La recherche libre porte sur la méthode, l'URL expurgée, le
 * domaine et le type — jamais sur une valeur masquée, qu'on ne veut pas voir
 * révélée par la seule réussite d'une recherche.
 */
export function filterEntries(entries, { text = '', type = '', method = '', status = '' } = {}) {
  const needle = String(text || '').trim().toLowerCase();
  return asArray(entries).filter((e) => {
    if (type && e.type !== type) return false;
    if (method && e.method !== method) return false;
    if (status && statusGroup(e.status) !== status) return false;
    if (!needle) return true;
    return `${e.method} ${safeUrl(e)} ${e.host} ${e.type} ${e.status}`.toLowerCase().includes(needle);
  });
}

/** Tri stable : à valeur égale, l'ordre du fichier est conservé. */
export function sortEntries(entries, key = 'index', dir = 'asc') {
  const sortKey = SORT_KEYS.includes(key) ? key : 'index';
  const sign = dir === 'desc' ? -1 : 1;
  const value = (e) => {
    const v = e[sortKey];
    if (typeof v === 'number') return Number.isFinite(v) ? v : -Infinity;
    return String(v ?? '');
  };
  return asArray(entries).map((e, i) => ({ e, i })).sort((a, b) => {
    const va = value(a.e);
    const vb = value(b.e);
    if (va < vb) return -1 * sign;
    if (va > vb) return 1 * sign;
    return a.i - b.i;
  }).map((x) => x.e);
}

/* -------------------------------- L'export -------------------------------- */

const fmtBytes = (n) => {
  if (!Number.isFinite(n)) return '-';
  const units = ['B', 'kB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
};

const fmtMs = (n) => (Number.isFinite(n) ? `${Math.round(n)} ms` : '-');

/**
 * Synthèse en texte brut. Les URL y sont expurgées et aucune valeur d'en-tête,
 * de cookie ou de corps n'y figure : ce fichier est fait pour être recollé
 * ailleurs, donc il ne doit rien porter qu'on n'oserait pas coller.
 */
export function toSummaryText(summary, meta = {}) {
  const out = [];
  const line = (s = '') => out.push(s);
  line('HAR : synthèse / summary');
  if (meta.name) line(`fichier / file : ${meta.name}`);
  if (meta.creator) line(`producteur / creator : ${meta.creator}`);
  line(`requêtes / requests : ${summary.count}`);
  line(`poids total / total size : ${fmtBytes(summary.totalBytes)}`);
  line(`temps cumulé / summed time : ${fmtMs(summary.totalTime)}`);
  line(`durée observée / wall clock : ${fmtMs(summary.wallClock)}`);
  line();
  line('[ par famille / by type ]');
  for (const r of summary.byType) line(`${r.key.padEnd(8)} ${String(r.count).padStart(6)}  ${fmtBytes(r.bytes)}`);
  line();
  line('[ par statut / by status ]');
  for (const r of summary.byStatus) line(`${r.key.padEnd(8)} ${String(r.count).padStart(6)}`);
  line();
  line('[ par domaine / by host ]');
  for (const r of summary.byDomain.slice(0, 40)) line(`${String(r.count).padStart(6)}  ${fmtBytes(r.bytes).padStart(9)}  ${r.key}`);
  line();
  line('[ les plus lentes / slowest ]');
  for (const r of summary.slowest) line(`${fmtMs(r.value).padStart(9)}  ${String(r.status).padStart(3)}  ${r.method} ${r.url}`);
  line();
  line('[ les plus lourdes / heaviest ]');
  for (const r of summary.heaviest) line(`${fmtBytes(r.value).padStart(9)}  ${String(r.status).padStart(3)}  ${r.method} ${r.url}`);
  line();
  line(`valeurs masquées / masked values : en-têtes ${summary.secrets.headers}, `
    + `paramètres ${summary.secrets.params}, cookies ${summary.secrets.cookies}`);
  line('Les valeurs sensibles ne figurent pas dans cet export.');
  line('Sensitive values are not included in this export.');
  return out.join('\n');
}
