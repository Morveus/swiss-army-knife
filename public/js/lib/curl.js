/* Reads a `curl` command line and rebuilds the equivalent browser request.

   Everything here is lexical: the command is never evaluated. `$(…)`, backticks
   and `$VAR` are copied verbatim into the output and reported, never expanded.
   The lexer (`shell-lex.js`) is a single bounded loop — no recursion, no
   backtracking — and every limit in `LIMITS` refuses cleanly instead of
   freezing the tab.

   Messages follow the language: notes are returned as `{ key, params }` and
   translated by the caller, so the same parse renders in English and in French
   without being redone. */

import { t } from '../i18n.js';
import { textToB64 } from './codec.js';
import { lex } from './shell-lex.js';

export const LIMITS = {
  input: 64 * 1024,   // a pasted command line, not a payload dump
  tokens: 1024,
  headers: 128,
  parts: 256,         // -d / -F / --data-urlencode pieces
};

const fail = (code, params) => { const e = new Error(t(`curl.err.${code}`, params)); e.code = code; throw e; };

/* --------------------------------- Lexer --------------------------------- */

/**
 * Splits a command line the way a shell would, minus every side effect.
 * Returns the tokens plus what was seen but deliberately not executed.
 * The lexing itself lives in `shell-lex.js`, shared with the docker tool.
 */
export function tokenize(input) {
  return lex(input, { maxInput: LIMITS.input, maxTokens: LIMITS.tokens, fail });
}

/* ------------------------------- Option table ------------------------------ */

/* `arg: true` means the option consumes the next word. Anything absent from
   this table is reported as unknown rather than silently dropped. */
const OPTIONS = [
  { long: 'request', short: 'X', arg: true },
  { long: 'header', short: 'H', arg: true },
  { long: 'data', short: 'd', arg: true },
  { long: 'data-raw', arg: true },
  { long: 'data-binary', arg: true },
  { long: 'data-ascii', arg: true },
  { long: 'data-urlencode', arg: true },
  { long: 'json', arg: true },
  { long: 'form', short: 'F', arg: true },
  { long: 'form-string', arg: true },
  { long: 'cookie', short: 'b', arg: true },
  { long: 'cookie-jar', short: 'c', arg: true },
  { long: 'user', short: 'u', arg: true },
  { long: 'user-agent', short: 'A', arg: true },
  { long: 'referer', short: 'e', arg: true },
  { long: 'url', arg: true },
  { long: 'upload-file', short: 'T', arg: true },
  { long: 'output', short: 'o', arg: true },
  { long: 'proxy', short: 'x', arg: true },
  { long: 'proxy-user', short: 'U', arg: true },
  { long: 'max-time', short: 'm', arg: true },
  { long: 'connect-timeout', arg: true },
  { long: 'range', short: 'r', arg: true },
  { long: 'cert', short: 'E', arg: true },
  { long: 'key', arg: true },
  { long: 'cacert', arg: true },
  { long: 'capath', arg: true },
  { long: 'resolve', arg: true },
  { long: 'interface', arg: true },
  { long: 'unix-socket', arg: true },
  { long: 'retry', arg: true },
  { long: 'write-out', short: 'w', arg: true },
  { long: 'dump-header', short: 'D', arg: true },
  { long: 'config', short: 'K', arg: true },
  { long: 'max-redirs', arg: true },
  { long: 'location', short: 'L' },
  { long: 'location-trusted' },
  { long: 'insecure', short: 'k' },
  { long: 'head', short: 'I' },
  { long: 'get', short: 'G' },
  { long: 'compressed' },
  { long: 'silent', short: 's' },
  { long: 'show-error', short: 'S' },
  { long: 'verbose', short: 'v' },
  { long: 'fail', short: 'f' },
  { long: 'fail-with-body' },
  { long: 'include', short: 'i' },
  { long: 'remote-name', short: 'O' },
  { long: 'progress-bar', short: '#' },
  { long: 'netrc', short: 'n' },
  { long: 'netrc-file', arg: true },
  { long: 'http1.0', short: '0' },
  { long: 'http1.1' }, { long: 'http2' }, { long: 'http2-prior-knowledge' }, { long: 'http3' },
  { long: 'globoff', short: 'g' },
  { long: 'no-buffer', short: 'N' },
  { long: 'path-as-is' },
  { long: 'tlsv1.2' }, { long: 'tlsv1.3' },
  { long: 'ipv4', short: '4' }, { long: 'ipv6', short: '6' },
];

const BY_LONG = new Map(OPTIONS.map((o) => [o.long, o]));
const BY_SHORT = new Map(OPTIONS.filter((o) => o.short).map((o) => [o.short, o]));

/* Options that exist in curl and have no meaning at all in a browser. The
   value is the note key explaining why. */
const NO_BROWSER_EQUIVALENT = {
  insecure: 'insecure', cert: 'clientCert', key: 'clientCert', cacert: 'clientCert', capath: 'clientCert',
  proxy: 'proxy', 'proxy-user': 'proxy', resolve: 'resolve', interface: 'iface', 'unix-socket': 'unixSocket',
  output: 'output', 'remote-name': 'output', 'dump-header': 'dumpHeader', 'write-out': 'writeOut',
  retry: 'retry', config: 'config', netrc: 'netrc', 'netrc-file': 'netrc', range: 'range',
  'http1.0': 'httpVersion', 'http1.1': 'httpVersion', http2: 'httpVersion',
  'http2-prior-knowledge': 'httpVersion', http3: 'httpVersion',
  'tlsv1.2': 'tls', 'tlsv1.3': 'tls', ipv4: 'ipFamily', ipv6: 'ipFamily',
  'cookie-jar': 'cookieJar', 'path-as-is': 'pathAsIs',
};

/* Options that only shape curl's own terminal output: dropping them is loss-free. */
const COSMETIC = new Set(['silent', 'show-error', 'verbose', 'fail', 'fail-with-body', 'include',
  'progress-bar', 'no-buffer', 'globoff']);

/* Headers a browser refuses to let a script set (fetch spec, forbidden request
   headers). `user-agent` is deliberately absent: browsers do allow it. */
const FORBIDDEN = new Set(['accept-charset', 'accept-encoding', 'access-control-request-headers',
  'access-control-request-method', 'connection', 'content-length', 'cookie', 'cookie2', 'date', 'dnt',
  'expect', 'host', 'keep-alive', 'origin', 'referer', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'via']);

const isForbidden = (name) => {
  const n = name.toLowerCase();
  return FORBIDDEN.has(n) || n.startsWith('proxy-') || n.startsWith('sec-');
};

// RFC 9110 token: anything else would be refused by `Headers` at run time.
const VALID_HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/* --------------------------------- Parser -------------------------------- */

const decodeMaybe = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };

/**
 * Turns a curl command into a description of the request.
 * Never throws on a merely odd command: it reports. It throws only when the
 * input itself is out of bounds or holds no request at all.
 */
export function parseCurl(command) {
  const { tokens, seen } = tokenize(command);
  const notes = [];
  const ignored = [];
  const note = (key, params) => {
    const same = (n) => n.key === key && JSON.stringify(n.params ?? null) === JSON.stringify(params ?? null);
    if (notes.some(same)) return;
    notes.push(params ? { key, params } : { key });
  };

  if (!tokens.length) fail('empty');
  let i = 0;
  if (/^curl(\.exe)?$/i.test(tokens[0])) i = 1;
  else note('noCurl');

  const urls = [];
  const headers = [];        // { name, value }
  const dataParts = [];      // { kind: 'raw' | 'urlencode', value, allowFile }
  const formParts = [];      // { name, value, file, type, filename }
  const flags = Object.create(null);
  const cookieParts = [];
  let method = null, user = null, uploadFile = null, jsonBody = false;

  const takeValue = (name, inline) => {
    if (inline !== null && inline !== undefined) return inline;
    if (i >= tokens.length) { note('missingValue', { option: name }); return ''; }
    return tokens[i++];
  };

  const applyOption = (spec, rawName, inline, negated) => {
    if (!spec) { note('unknownOption', { option: rawName }); return; }
    const value = spec.arg ? takeValue(rawName, inline) : null;
    if (negated) { flags[spec.long] = false; return; }
    if (!spec.arg) flags[spec.long] = true;

    switch (spec.long) {
      case 'request': method = value.trim().toUpperCase(); break;
      case 'header': {
        const colon = value.indexOf(':');
        if (colon < 0) {
          // `-H "Name;"` is curl's way of sending a header with no value.
          if (value.trim().endsWith(';')) headers.push({ name: value.trim().slice(0, -1).trim(), value: '' });
          else note('badHeader', { header: value.slice(0, 80) });
          break;
        }
        const name = value.slice(0, colon).trim();
        if (!VALID_HEADER_NAME.test(name)) { note('badHeaderName', { header: name.slice(0, 80) }); break; }
        if (headers.length >= LIMITS.headers) { note('tooManyHeaders', { max: LIMITS.headers }); break; }
        headers.push({ name, value: value.slice(colon + 1).trim() });
        break;
      }
      case 'data': case 'data-binary': case 'data-ascii':
        dataParts.push({ kind: 'raw', value, allowFile: true }); break;
      case 'data-raw':
        dataParts.push({ kind: 'raw', value, allowFile: false }); break;
      case 'data-urlencode':
        dataParts.push({ kind: 'urlencode', value }); break;
      case 'json':
        dataParts.push({ kind: 'raw', value, allowFile: true }); jsonBody = true; break;
      case 'form': formParts.push(parseFormPart(value, false, note)); break;
      case 'form-string': formParts.push(parseFormPart(value, true, note)); break;
      case 'cookie': cookieParts.push(value); break;
      case 'user': user = value; break;
      case 'user-agent': headers.push({ name: 'User-Agent', value }); break;
      case 'referer': headers.push({ name: 'Referer', value }); break;
      case 'url': urls.push(value); break;
      case 'upload-file': uploadFile = value; break;
      case 'max-time': case 'connect-timeout': flags.timeout = value; break;
      case 'max-redirs': flags.maxRedirs = value; break;
      default: if (spec.arg) flags[spec.long] = value;
    }

    if (dataParts.length > LIMITS.parts || formParts.length > LIMITS.parts) fail('tooManyParts', { max: LIMITS.parts });

    if (NO_BROWSER_EQUIVALENT[spec.long]) note(`opt.${NO_BROWSER_EQUIVALENT[spec.long]}`, { option: `--${spec.long}` });
    else if (COSMETIC.has(spec.long) && !ignored.includes(`--${spec.long}`)) ignored.push(`--${spec.long}`);
  };

  while (i < tokens.length) {
    const tok = tokens[i++];
    if (tok === '--') { while (i < tokens.length) urls.push(tokens[i++]); break; }

    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      let name = (eq < 0 ? tok.slice(2) : tok.slice(2, eq));
      const inline = eq < 0 ? null : tok.slice(eq + 1);
      let negated = false;
      if (!BY_LONG.has(name) && name.startsWith('no-') && BY_LONG.has(name.slice(3))) { negated = true; name = name.slice(3); }
      applyOption(BY_LONG.get(name), `--${name}`, inline, negated);
      continue;
    }

    if (tok.length > 1 && tok[0] === '-') {
      // A short cluster: `-sSL`, and `-sX POST` where the value follows.
      for (let k = 1; k < tok.length; k++) {
        const letter = tok[k];
        const spec = BY_SHORT.get(letter);
        if (!spec) { note('unknownOption', { option: `-${letter}` }); continue; }
        const rest = tok.slice(k + 1);
        applyOption(spec, `-${letter}`, spec.arg && rest ? rest : null, false);
        if (spec.arg) break;
      }
      continue;
    }

    urls.push(tok);
  }

  if (seen.substitution) note('substitution');
  if (seen.expansion) note('expansion');
  if (seen.pipeline) note('pipeline');
  if (seen.unbalanced) note('unbalanced');
  if (urls.length > 1) note('manyUrls', { n: urls.length });
  if (!urls.length) fail('noUrl');

  const url = normalizeUrl(urls[0], note);

  /* ------------------------------- Body ------------------------------- */
  const body = buildBody({ dataParts, formParts, uploadFile, headers, jsonBody, get: !!flags.get, note });

  /* ------------------------------ Method ------------------------------ */
  if (!method) {
    if (flags.head) method = 'HEAD';
    else if (uploadFile) method = 'PUT';
    else if (body.kind !== 'none' && !flags.get) method = 'POST';
    else method = 'GET';
  }
  if (!/^[A-Z0-9!#$%&'*+\-.^_`|~]+$/.test(method)) { note('badMethod', { method: method.slice(0, 40) }); method = 'GET'; }

  /* -------------------------- Query, from -G -------------------------- */
  let finalUrl = url.href;
  if (flags.get && body.kind !== 'none') {
    finalUrl = appendQuery(finalUrl, body.kind === 'urlencoded' ? body.text : body.text);
    body.kind = 'none'; body.text = ''; body.pairs = [];
    note('getBodyMoved');
  }

  /* ------------------------------- Auth ------------------------------- */
  let auth = null;
  if (user !== null) {
    const sep = user.indexOf(':');
    auth = sep < 0 ? { user, pass: null } : { user: user.slice(0, sep), pass: user.slice(sep + 1) };
    if (auth.pass === null) note('authPrompt');
    headers.push({ name: 'Authorization', value: `Basic ${textToB64(`${auth.user}:${auth.pass ?? ''}`)}` });
  }

  /* ------------------------------ Cookies ----------------------------- */
  const cookies = [];
  for (const part of cookieParts) {
    if (!part.includes('=')) { note('cookieFile', { file: part.slice(0, 80) }); continue; }
    for (const pair of part.split(';')) {
      const eq = pair.indexOf('=');
      if (eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      if (!name) continue;
      cookies.push({ name, value: pair.slice(eq + 1).trim() });
    }
  }
  if (cookies.length) {
    headers.push({ name: 'Cookie', value: cookies.map((c) => `${c.name}=${c.value}`).join('; ') });
    note('cookies');
  }

  /* ----------------------------- Redirects ---------------------------- */
  const redirect = flags.location || flags['location-trusted'] ? 'follow' : 'manual';
  if (redirect === 'manual') note('noFollow');
  if (flags['location-trusted']) note('locationTrusted');
  if (flags.maxRedirs !== undefined) note('opt.maxRedirs', { option: '--max-redirs' });
  if (flags.compressed) note('compressed');
  if (flags.timeout !== undefined) note('timeout', { seconds: String(flags.timeout).slice(0, 16) });
  if (uploadFile) note('uploadFile', { file: String(uploadFile).slice(0, 80) });
  if (flags.head) note('head');

  const forbidden = [...new Set(headers.filter((h) => isForbidden(h.name)).map((h) => h.name))];
  if (forbidden.length) note('forbiddenHeaders', { names: forbidden.join(', ') });

  return {
    url: finalUrl,
    method,
    headers,
    cookies,
    auth,
    body,
    redirect,
    credentials: cookies.length ? 'include' : 'omit',
    notes,
    ignored,
  };
}

function parseFormPart(value, literal, note) {
  const eq = value.indexOf('=');
  if (eq < 0) { note('badForm', { part: value.slice(0, 80) }); return { name: value, value: '', file: null, type: null, filename: null }; }
  const name = value.slice(0, eq);
  const rest = value.slice(eq + 1);
  const part = { name, value: '', file: null, type: null, filename: null };
  if (!literal && (rest.startsWith('@') || rest.startsWith('<'))) {
    const bits = rest.slice(1).split(';');
    part.file = bits[0];
    for (const extra of bits.slice(1)) {
      const at = extra.indexOf('=');
      if (at < 0) continue;
      const k = extra.slice(0, at).trim();
      if (k === 'type') part.type = extra.slice(at + 1);
      if (k === 'filename') part.filename = extra.slice(at + 1);
    }
    note('formFile', { file: part.file.slice(0, 80) });
  } else {
    part.value = rest;
  }
  return part;
}

function buildBody({ dataParts, formParts, uploadFile, headers, jsonBody, get, note }) {
  const body = { kind: 'none', text: '', pairs: [], multipart: [] };
  const has = (name) => headers.some((h) => h.name.toLowerCase() === name);

  if (formParts.length) {
    body.kind = 'multipart';
    body.multipart = formParts;
    if (has('content-type')) note('multipartContentType');
    return body;
  }

  if (uploadFile && !dataParts.length) {
    body.kind = 'file';
    body.text = uploadFile;
    return body;
  }

  if (!dataParts.length) return body;

  const chunks = [];
  for (const part of dataParts) {
    if (part.kind === 'urlencode') {
      const v = part.value;
      const eq = v.indexOf('=');
      const at = v.indexOf('@');
      if (at >= 0 && (eq < 0 || at < eq)) {
        note('dataFile', { file: v.slice(at + 1, at + 81) });
        chunks.push(`${v.slice(0, at)}${v.slice(0, at) ? '=' : ''}${t('curl.filePlaceholder')}`);
      } else if (eq === 0) {
        chunks.push(encodeURIComponent(v.slice(1)));
      } else if (eq > 0) {
        chunks.push(`${v.slice(0, eq)}=${encodeURIComponent(v.slice(eq + 1))}`);
      } else {
        chunks.push(encodeURIComponent(v));
      }
      continue;
    }
    if (part.allowFile && part.value.startsWith('@')) {
      note('dataFile', { file: part.value.slice(1, 81) });
      chunks.push(t('curl.filePlaceholder'));
      continue;
    }
    chunks.push(part.value);
  }

  body.kind = 'text';
  body.text = chunks.join('&');

  if (jsonBody) {
    if (!has('content-type')) headers.push({ name: 'Content-Type', value: 'application/json' });
    if (!has('accept')) headers.push({ name: 'Accept', value: 'application/json' });
  } else if (!has('content-type') && !get) {
    headers.push({ name: 'Content-Type', value: 'application/x-www-form-urlencoded' });
  }

  // A urlencoded body made only of `k=v&k=v` reads far better as URLSearchParams.
  const ct = headers.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
  if (/x-www-form-urlencoded/i.test(ct) && /^[^=&]+=[^&]*(&[^=&]+=[^&]*)*$/.test(body.text)) {
    body.kind = 'urlencoded';
    body.pairs = body.text.split('&').map((p) => {
      const eq = p.indexOf('=');
      return { name: decodeMaybe(p.slice(0, eq)), value: decodeMaybe(p.slice(eq + 1)) };
    });
  }
  return body;
}

/** Keeps the URL as text, but says what it is. Only http(s) makes sense here. */
function normalizeUrl(raw, note) {
  const text = String(raw).trim();
  let candidate = text;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) candidate = `https://${candidate}`;
  let parsed = null;
  try { parsed = new URL(candidate); } catch { /* reported just below */ }
  if (!parsed) { note('badUrl', { url: text.slice(0, 120) }); return { href: text, scheme: null }; }
  const scheme = parsed.protocol.replace(':', '');
  if (scheme !== 'http' && scheme !== 'https') note('badScheme', { scheme });
  return { href: parsed.href, scheme };
}

function appendQuery(href, query) {
  if (!query) return href;
  const sep = href.includes('?') ? (href.endsWith('?') || href.endsWith('&') ? '' : '&') : '?';
  return href + sep + query;
}

/* -------------------------------- Masking -------------------------------- */

export const MASK = '••••••';

const SENSITIVE_HEADER = /(authorization|cookie|token|secret|password|passwd|api[-_]?key|auth|session|signature|credential)/i;
const SENSITIVE_FIELD = /^(token|access[-_]?token|refresh[-_]?token|id[-_]?token|secret|client[-_]?secret|password|passwd|pwd|api[-_]?key|apikey|key|auth|authorization|session|sid|sig|signature|code|credential)$/i;

/** A copy of the request with every value that looks like a credential hidden. */
export function maskRequest(req) {
  const maskPairs = (pairs) => pairs.map((p) => (SENSITIVE_FIELD.test(p.name) ? { ...p, value: MASK } : { ...p }));
  const body = { ...req.body, pairs: maskPairs(req.body.pairs ?? []), multipart: maskPairs(req.body.multipart ?? []) };
  if (body.kind === 'text') body.text = maskInText(body.text);
  return {
    ...req,
    headers: req.headers.map((h) => (SENSITIVE_HEADER.test(h.name) ? { ...h, value: MASK } : { ...h })),
    cookies: req.cookies.map((c) => ({ ...c, value: MASK })),
    auth: req.auth ? { ...req.auth, pass: req.auth.pass === null ? null : MASK } : null,
    url: maskUrlSecrets(req.url),
    body,
  };
}

const splitOnce = (s, sep) => { const i = s.indexOf(sep); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; };

function maskUrlSecrets(href) {
  const q = href.indexOf('?');
  if (q < 0) return href;
  const head = href.slice(0, q + 1);
  const [query, hash] = splitOnce(href.slice(q + 1), '#');
  const masked = query.split('&').map((p) => {
    const eq = p.indexOf('=');
    if (eq < 0) return p;
    return SENSITIVE_FIELD.test(decodeMaybe(p.slice(0, eq))) ? `${p.slice(0, eq)}=${MASK}` : p;
  }).join('&');
  return head + masked + (hash ? `#${hash}` : '');
}

/** JSON string values and urlencoded pairs whose name looks like a credential. */
function maskInText(text) {
  if (text.length > LIMITS.input) return text;
  const out = text
    .replace(/"([A-Za-z0-9_.-]{1,64})"(\s*:\s*)"(?:[^"\\]|\\.){0,4096}"/g,
      (m, name, sep) => (SENSITIVE_FIELD.test(name) ? `"${name}"${sep}"${MASK}"` : m))
    .replace(/(^|&)([^=&]{1,64})=([^&]{0,4096})/g,
      (m, sep, name) => (SENSITIVE_FIELD.test(decodeMaybe(name)) ? `${sep}${name}=${MASK}` : m));
  return out;
}

/* ------------------------------- Generators ------------------------------- */

/* U+2028 and U+2029 are line terminators in JavaScript source: left raw inside
   a literal, they break the snippet as soon as it is pasted into a file. They
   are built by code point so that this module's own source stays free of them. */
const LINE_SEPARATORS = [
  [String.fromCharCode(0x2028), '\\u2028'],
  [String.fromCharCode(0x2029), '\\u2029'],
];

/** A JavaScript string literal that stays inert wherever it is pasted. */
export function jsString(value) {
  let out = JSON.stringify(String(value));
  for (const [char, escape] of LINE_SEPARATORS) out = out.split(char).join(escape);
  return out.split('</').join('<\\/');
}

const objectLines = (pairs, pad) => pairs.map((p, k) => `${pad}${jsString(p.name)}: ${jsString(p.value)}${k < pairs.length - 1 ? ',' : ''}`);

function formLines(req, varName) {
  const out = [`const ${varName} = new FormData();`];
  for (const p of req.body.multipart) {
    if (p.file) {
      const extra = p.filename ? `, ${jsString(p.filename)}` : '';
      out.push(`${varName}.append(${jsString(p.name)}, fileInput.files[0]${extra});   // curl: @${p.file}`);
    } else {
      out.push(`${varName}.append(${jsString(p.name)}, ${jsString(p.value)});`);
    }
  }
  return out;
}

/** The body expression, plus whatever must be declared before the call. */
function bodyExpression(req, pre, pad) {
  switch (req.body.kind) {
    case 'none': return null;
    case 'multipart': pre.push(...formLines(req, 'form'), ''); return 'form';
    case 'file': return 'fileInput.files[0]';
    case 'urlencoded':
      return ['new URLSearchParams({', ...objectLines(req.body.pairs, `${pad}  `), `${pad}})`].join('\n');
    default: return jsString(req.body.text);
  }
}

export function toFetch(req) {
  const pre = [];
  const body = bodyExpression(req, pre, '  ');
  const opts = [`  method: ${jsString(req.method)},`];
  if (req.headers.length) opts.push('  headers: {', ...objectLines(req.headers, '    '), '  },');
  if (body !== null) opts.push(`  body: ${body},`);
  opts.push(`  redirect: ${jsString(req.redirect)},`);
  opts.push(`  credentials: ${jsString(req.credentials)},`);

  return [
    ...pre,
    `const response = await fetch(${jsString(req.url)}, {`,
    ...opts,
    '});',
    '',
    'if (!response.ok) throw new Error(`HTTP ${response.status}`);',
    'const data = await response.text();',
  ].join('\n');
}

export function toXhr(req) {
  const pre = [];
  const body = bodyExpression(req, pre, '');
  const lines = [
    ...pre,
    'const xhr = new XMLHttpRequest();',
    `xhr.open(${jsString(req.method)}, ${jsString(req.url)}, true);`,
  ];
  for (const h of req.headers) {
    if (isForbidden(h.name)) { lines.push(`// ${t('curl.xhrForbidden', { name: h.name })}`); continue; }
    lines.push(`xhr.setRequestHeader(${jsString(h.name)}, ${jsString(h.value)});`);
  }
  if (req.credentials === 'include') lines.push('xhr.withCredentials = true;');
  lines.push('xhr.onload = () => console.log(xhr.status, xhr.responseText);');
  lines.push(`xhr.send(${body === null ? '' : body});`);
  return lines.join('\n');
}

export function toAxios(req) {
  const pre = [];
  const body = bodyExpression(req, pre, '  ');
  const lines = [`  method: ${jsString(req.method.toLowerCase())},`, `  url: ${jsString(req.url)},`];
  if (req.headers.length) lines.push('  headers: {', ...objectLines(req.headers, '    '), '  },');
  if (body !== null) lines.push(`  data: ${body},`);
  if (req.credentials === 'include') lines.push('  withCredentials: true,');
  if (req.redirect === 'manual') lines.push('  maxRedirects: 0,');

  return [...pre, 'const response = await axios({', ...lines, '});'].join('\n');
}

/** Every note key this module can emit — the i18n test leans on it. */
export const NOTE_KEYS = [...new Set([
  'noCurl', 'unknownOption', 'missingValue', 'badHeader', 'badHeaderName', 'tooManyHeaders',
  'badForm', 'formFile', 'dataFile', 'multipartContentType', 'substitution', 'expansion',
  'pipeline', 'unbalanced', 'manyUrls', 'badUrl', 'badScheme', 'badMethod', 'getBodyMoved',
  'authPrompt', 'cookieFile', 'cookies', 'noFollow', 'locationTrusted', 'compressed', 'timeout',
  'uploadFile', 'head', 'forbiddenHeaders', 'opt.maxRedirs',
  ...Object.values(NO_BROWSER_EQUIVALENT).map((k) => `opt.${k}`),
])];

/** Every error code `parseCurl` / `tokenize` can throw. */
export const ERROR_CODES = ['tooLong', 'tooManyTokens', 'tooManyParts', 'empty', 'noUrl'];
