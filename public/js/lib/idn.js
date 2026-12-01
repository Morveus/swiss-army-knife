/* Noms de domaine internationalisés : conversion Unicode ↔ Punycode
   (RFC 3492) et détection de ce qui rend un nom trompeur — mélange
   d'écritures, caractères sosies, caractères invisibles.

   Tout est pur et tourne hors navigateur : pas de DOM, pas de stockage, pas
   de réseau, et rien n'est jamais résolu ni chargé. Ce qui est collé est
   réputé hostile, donc chaque passe est bornée en taille et en itérations,
   aucune récursion, et rien de construit depuis l'entrée ne touche
   `Object.prototype` — les index sont des `Map`. */

/** Plus longue entrée acceptée ; au-delà, le texte est coupé. */
export const MAX_INPUT = 2000;
/** Plus grand nombre d'étiquettes lues dans un nom. */
export const MAX_LABELS = 128;
/** Un label DNS ne dépasse pas 63 octets sous sa forme ASCII. */
export const MAX_LABEL = 63;
/** Un nom complet ne dépasse pas 253 octets sous sa forme ASCII. */
export const MAX_DOMAIN = 253;

/* ------------------------------ RFC 3492 ------------------------------ */

const BASE = 36;
const TMIN = 1;
const TMAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;
const MAX_CP = 0x10ffff;
const DELIMITER = '-';

/** Préfixe ACE d'un label punycode, tel que l'exige la RFC 3490. */
export const ACE_PREFIX = 'xn--';

/** Valeur d'un chiffre base 36 : a-z → 0-25, 0-9 → 26-35. Sinon -1. */
function digit(code) {
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 26;
  if (code >= 0x61 && code <= 0x7a) return code - 0x61;
  if (code >= 0x41 && code <= 0x5a) return code - 0x41;   // majuscules tolérées
  return -1;
}

/** Chiffre base 36 en minuscule : 0-25 → a-z, 26-35 → 0-9. */
const encodeDigit = (d) => String.fromCharCode(d < 26 ? d + 0x61 : d - 26 + 0x30);

function adapt(delta, numPoints, firstTime) {
  let d = firstTime ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / numPoints);
  let k = 0;
  while (d > ((BASE - TMIN) * TMAX) >> 1) {
    d = Math.floor(d / (BASE - TMIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - TMIN + 1) * d) / (d + SKEW));
}

const threshold = (k, bias) => (k <= bias ? TMIN : (k >= bias + TMAX ? TMAX : k - bias));

/**
 * Décode un label punycode (sans le préfixe `xn--`).
 * Rend `null` sur tout ce qui n'est pas un encodage valide — jamais
 * d'exception, jamais de boucle non bornée : chaque tour de la boucle externe
 * consomme au moins un caractère de l'entrée.
 */
export function punyDecode(label) {
  const input = String(label ?? '');
  if (!input || input.length > MAX_LABEL) return null;

  const marker = input.lastIndexOf(DELIMITER);
  const basic = marker > 0 ? input.slice(0, marker) : '';
  for (const ch of basic) if (ch.codePointAt(0) > 0x7f) return null;
  const out = [...basic].map((c) => c.codePointAt(0));

  let n = INITIAL_N;
  let i = 0;
  let bias = INITIAL_BIAS;
  let at = marker > 0 ? marker + 1 : 0;

  while (at < input.length) {
    const oldi = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (at >= input.length) return null;
      const d = digit(input.charCodeAt(at));
      at += 1;
      if (d < 0) return null;
      if (d > Math.floor((Number.MAX_SAFE_INTEGER - i) / w)) return null;
      i += d * w;
      const tk = threshold(k, bias);
      if (d < tk) break;
      if (w > Math.floor(Number.MAX_SAFE_INTEGER / (BASE - tk))) return null;
      w *= BASE - tk;
    }
    const len = out.length + 1;
    bias = adapt(i - oldi, len, oldi === 0);
    if (Math.floor(i / len) > MAX_CP - n) return null;
    n += Math.floor(i / len);
    i %= len;
    if (n > MAX_CP || (n >= 0xd800 && n <= 0xdfff)) return null;
    out.splice(i, 0, n);
    i += 1;
  }
  return String.fromCodePoint(...out);
}

/**
 * Encode un label Unicode en punycode (sans le préfixe `xn--`).
 * Rend `null` si le label est vide, trop long, ou contient un demi-codet
 * isolé. La boucle externe est bornée par le nombre de points de code
 * distincts de l'entrée : elle avance strictement à chaque tour.
 */
export function punyEncode(label) {
  const chars = [...String(label ?? '')];
  if (!chars.length || chars.length > MAX_INPUT) return null;

  const points = [];
  for (const ch of chars) {
    const cp = ch.codePointAt(0);
    if (cp >= 0xd800 && cp <= 0xdfff) return null;   // demi-codet isolé
    points.push(cp);
  }

  const basic = points.filter((cp) => cp < 0x80);
  let handled = basic.length;
  const out = basic.map((cp) => String.fromCharCode(cp));
  if (handled) out.push(DELIMITER);

  let n = INITIAL_N;
  let delta = 0;
  let bias = INITIAL_BIAS;

  while (handled < points.length) {
    let m = MAX_CP + 1;
    for (const cp of points) if (cp >= n && cp < m) m = cp;
    if (m > MAX_CP) return null;
    if (m - n > Math.floor((Number.MAX_SAFE_INTEGER - delta) / (handled + 1))) return null;
    delta += (m - n) * (handled + 1);
    n = m;

    for (const cp of points) {
      if (cp < n) {
        delta += 1;
        if (!Number.isSafeInteger(delta)) return null;
      }
      if (cp !== n) continue;
      let q = delta;
      for (let k = BASE; ; k += BASE) {
        const tk = threshold(k, bias);
        if (q < tk) break;
        out.push(encodeDigit(tk + ((q - tk) % (BASE - tk))));
        q = Math.floor((q - tk) / (BASE - tk));
      }
      out.push(encodeDigit(q));
      bias = adapt(delta, handled + 1, handled === basic.length);
      delta = 0;
      handled += 1;
    }
    delta += 1;
    n += 1;
  }
  return out.join('');
}

/* ------------------------------ Écritures ------------------------------ */

/* Les plages qui suffisent à reconnaître l'écriture d'un caractère de nom de
   domaine. « common » couvre les chiffres, le tiret et la ponctuation, qui
   n'appartiennent à aucune écriture et ne comptent donc pas dans un mélange. */
const RANGES = Object.freeze([
  [0x002d, 0x002d, 'common'],
  [0x0030, 0x0039, 'common'],
  [0x0041, 0x005a, 'latin'],
  [0x0061, 0x007a, 'latin'],
  [0x00c0, 0x024f, 'latin'],
  [0x1e00, 0x1eff, 'latin'],
  [0x0300, 0x036f, 'inherited'],
  [0x0370, 0x03ff, 'greek'],
  [0x1f00, 0x1fff, 'greek'],
  [0x0400, 0x052f, 'cyrillic'],
  [0x0530, 0x058f, 'armenian'],
  [0x0590, 0x05ff, 'hebrew'],
  [0x0600, 0x06ff, 'arabic'],
  [0x0700, 0x074f, 'syriac'],
  [0x0750, 0x077f, 'arabic'],
  [0x0900, 0x097f, 'devanagari'],
  [0x0980, 0x09ff, 'bengali'],
  [0x0a00, 0x0a7f, 'gurmukhi'],
  [0x0a80, 0x0aff, 'gujarati'],
  [0x0b80, 0x0bff, 'tamil'],
  [0x0e00, 0x0e7f, 'thai'],
  [0x0e80, 0x0eff, 'lao'],
  [0x10a0, 0x10ff, 'georgian'],
  [0x1200, 0x137f, 'ethiopic'],
  [0x1780, 0x17ff, 'khmer'],
  [0x3040, 0x309f, 'hiragana'],
  [0x30a0, 0x30ff, 'katakana'],
  [0x1100, 0x11ff, 'hangul'],
  [0x3130, 0x318f, 'hangul'],
  [0x3400, 0x4dbf, 'han'],
  [0x4e00, 0x9fff, 'han'],
  [0xac00, 0xd7af, 'hangul'],
  [0xf900, 0xfa6f, 'han'],
  [0x20000, 0x2a6df, 'han'],
]);

/** Écriture d'un point de code, ou `unknown` si aucune plage ne le couvre. */
export function scriptOf(cp) {
  if (!Number.isInteger(cp) || cp < 0 || cp > MAX_CP) return 'unknown';
  for (const [lo, hi, name] of RANGES) if (cp >= lo && cp <= hi) return name;
  if (cp < 0x80) return 'common';
  return 'unknown';
}

/* Ce qui ne compte pas comme une écriture propre dans un mélange. */
const NEUTRAL_SCRIPTS = Object.freeze(['common', 'inherited', 'unknown']);
const isNeutral = (script) => NEUTRAL_SCRIPTS.includes(script);

/** Les écritures que l'interface sait nommer, dans un ordre stable. */
export const SCRIPTS = Object.freeze([...new Set(RANGES.map(([, , name]) => name))]);

/* --------------------------- Caractères sosies --------------------------- */

/* Les sosies qui servent réellement à fabriquer un domaine trompeur : un
   caractère non latin dont le dessin est celui d'un caractère ASCII. La table
   est délibérément courte et sûre plutôt qu'exhaustive — chaque entrée est un
   sosie que l'œil ne distingue pas dans une barre d'adresse. */
const CONFUSABLE_PAIRS = [
  // Cyrillique
  ['а', 'a'], ['е', 'e'], ['о', 'o'], ['р', 'p'], ['с', 'c'],
  ['х', 'x'], ['у', 'y'], ['і', 'i'], ['ј', 'j'], ['һ', 'h'],
  ['ѕ', 's'], ['ӏ', 'l'], ['ԁ', 'd'], ['ԛ', 'q'], ['ь', 'b'],
  ['А', 'A'], ['В', 'B'], ['Е', 'E'], ['К', 'K'], ['М', 'M'],
  ['Н', 'H'], ['О', 'O'], ['Р', 'P'], ['С', 'C'], ['Т', 'T'],
  ['Х', 'X'], ['Ѕ', 'S'], ['І', 'I'], ['Ј', 'J'],
  // Grec
  ['ο', 'o'], ['α', 'a'], ['ι', 'i'], ['ρ', 'p'], ['ν', 'v'],
  ['υ', 'u'], ['κ', 'k'], ['ϲ', 'c'], ['Α', 'A'], ['Β', 'B'],
  ['Ε', 'E'], ['Ζ', 'Z'], ['Η', 'H'], ['Ι', 'I'], ['Κ', 'K'],
  ['Μ', 'M'], ['Ν', 'N'], ['Ο', 'O'], ['Ρ', 'P'], ['Τ', 'T'],
  ['Υ', 'Y'], ['Χ', 'X'],
  // Arménien
  ['հ', 'h'], ['օ', 'o'], ['ո', 'n'], ['ց', 'g'], ['Օ', 'O'],
  // Latin étendu qui imite l'ASCII
  ['ɡ', 'g'], ['ɩ', 'i'], ['ı', 'i'], ['ɑ', 'a'], ['ɔ', 'o'],
  // Pleine chasse
  ['ａ', 'a'], ['ｅ', 'e'], ['ｏ', 'o'], ['ｐ', 'p'], ['ｃ', 'c'],
  ['０', '0'], ['１', '1'],
];

const CONFUSABLES = new Map(CONFUSABLE_PAIRS);

/** Sosie ASCII d'un caractère, ou `null` s'il n'en a pas. */
export const confusableOf = (ch) => CONFUSABLES.get(String(ch)) ?? null;

/** Nombre de sosies connus — utile pour situer la couverture de la table. */
export const CONFUSABLE_COUNT = CONFUSABLES.size;

/* --------------------------- Invisibles et bidi --------------------------- */

/* Ce qui ne se voit pas et n'a donc rien à faire dans un nom de domaine. */
const INVISIBLE = new Map([
  [0x00a0, 'space'], [0x00ad, 'softHyphen'], [0x180e, 'zeroWidth'],
  [0x2000, 'space'], [0x2001, 'space'], [0x2002, 'space'], [0x2003, 'space'],
  [0x2007, 'space'], [0x2008, 'space'], [0x2009, 'space'], [0x200a, 'space'],
  [0x200b, 'zeroWidth'], [0x200c, 'zeroWidth'], [0x200d, 'zeroWidth'],
  [0x202f, 'space'], [0x205f, 'space'], [0x2060, 'zeroWidth'],
  [0x3000, 'space'], [0xfeff, 'zeroWidth'],
]);

const BIDI = new Set([
  0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2066, 0x2067, 0x2068, 0x2069,
]);

/** `U+00E9`, la notation d'usage pour un point de code. */
export const codePointLabel = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

/* ------------------------------ Conversion ------------------------------ */

/* Les séparateurs d'étiquettes que la RFC 3490 accepte, en plus du point. */
const DOT_RE = /[.。．｡]/g;

const utf8 = new TextEncoder();
const byteLength = (s) => utf8.encode(s).length;

const isAscii = (s) => { for (const ch of s) if (ch.codePointAt(0) > 0x7f) return false; return true; };

/** Découpe un nom en étiquettes, tous séparateurs Unicode acceptés. */
export function splitLabels(domain) {
  return String(domain ?? '').replace(DOT_RE, '.').split('.');
}

/**
 * Forme ASCII d'une étiquette. Rend `{ ok, value, reason }` : jamais
 * d'exception, une raison lisible sur refus.
 */
export function labelToAscii(label) {
  const raw = String(label ?? '');
  if (!raw) return { ok: true, value: '', reason: null };
  if (isAscii(raw)) {
    const lower = raw.toLowerCase();
    if (lower.length > MAX_LABEL) return { ok: false, value: lower, reason: 'labelTooLong' };
    return { ok: true, value: lower, reason: null };
  }
  const encoded = punyEncode(raw.toLowerCase());
  if (encoded === null) return { ok: false, value: raw, reason: 'encodeFailed' };
  const value = ACE_PREFIX + encoded;
  if (value.length > MAX_LABEL) return { ok: false, value, reason: 'labelTooLong' };
  return { ok: true, value, reason: null };
}

/**
 * Forme Unicode d'une étiquette. Une étiquette sans préfixe `xn--` est rendue
 * telle quelle ; un préfixe suivi d'un encodage invalide est signalé.
 */
export function labelToUnicode(label) {
  const raw = String(label ?? '');
  if (!raw) return { ok: true, value: '', reason: null, decoded: false };
  if (!raw.toLowerCase().startsWith(ACE_PREFIX)) return { ok: true, value: raw, reason: null, decoded: false };
  const rest = raw.slice(ACE_PREFIX.length);
  const decoded = punyDecode(rest);
  if (decoded === null) return { ok: false, value: raw, reason: 'badPunycode', decoded: false };
  return { ok: true, value: decoded, reason: null, decoded: true };
}

/* ------------------------------- Analyse ------------------------------- */

/* Le niveau de risque, du plus calme au plus bruyant. L'ordre compte : c'est
   lui qui décide du niveau retenu pour un nom entier. */
const RISK_ORDER = Object.freeze(['safe', 'info', 'caution', 'danger']);
const worst = (a, b) => (RISK_ORDER.indexOf(b) > RISK_ORDER.indexOf(a) ? b : a);

/** Ce que vaut chaque constat, du point de vue du risque. */
const FINDING_RISK = Object.freeze({
  mixedScript: 'danger',
  wholeScriptConfusable: 'danger',
  invisible: 'danger',
  bidi: 'danger',
  confusable: 'caution',
  badPunycode: 'caution',
  nonAscii: 'info',
});

function analyzeLabel(raw, index) {
  const fromPuny = labelToUnicode(raw);
  const unicode = fromPuny.value;
  const toAscii = fromPuny.ok ? labelToAscii(unicode) : { ok: false, value: raw, reason: fromPuny.reason };

  const chars = [];
  const scripts = [];
  const findings = [];
  let confusableCount = 0;
  let nonNeutral = 0;

  for (const ch of unicode) {
    const cp = ch.codePointAt(0);
    const script = scriptOf(cp);
    const look = confusableOf(ch);
    const invisible = INVISIBLE.get(cp) ?? null;
    const bidi = BIDI.has(cp);
    if (!isNeutral(script)) {
      nonNeutral += 1;
      if (!scripts.includes(script)) scripts.push(script);
    }
    if (look) confusableCount += 1;
    chars.push({
      char: ch, cp, code: codePointLabel(cp), script, confusable: look, invisible, bidi, ascii: cp < 0x80,
    });
    if (invisible) findings.push({ kind: 'invisible', char: ch, cp, detail: invisible });
    if (bidi) findings.push({ kind: 'bidi', char: ch, cp, detail: null });
  }

  /* Le mélange d'écritures : deux écritures propres dans une même étiquette,
     c'est le mécanisme du domaine sosie. */
  const mixed = scripts.length > 1;
  if (mixed) findings.push({ kind: 'mixedScript', char: null, cp: null, detail: scripts.join(' + ') });

  /* Le sosie d'écriture entière : pas de mélange, mais une étiquette qui se
     lit comme de l'ASCII sans en contenir une seule lettre. */
  const skeleton = [...unicode].map((ch) => confusableOf(ch) ?? ch).join('');
  const wholeScript = !mixed && confusableCount > 0 && nonNeutral > 0
    && !scripts.includes('latin') && isAscii(skeleton) && skeleton !== unicode;
  if (wholeScript) findings.push({ kind: 'wholeScriptConfusable', char: null, cp: null, detail: skeleton });

  for (const c of chars) {
    if (c.confusable) findings.push({ kind: 'confusable', char: c.char, cp: c.cp, detail: c.confusable });
  }

  if (!fromPuny.ok) findings.push({ kind: 'badPunycode', char: null, cp: null, detail: null });
  else if (!isAscii(unicode) && !findings.length) findings.push({ kind: 'nonAscii', char: null, cp: null, detail: null });

  let risk = 'safe';
  for (const f of findings) risk = worst(risk, FINDING_RISK[f.kind] || 'info');

  return {
    index,
    input: raw,
    unicode,
    ascii: toAscii.value,
    ok: fromPuny.ok && toAscii.ok,
    reason: fromPuny.ok ? toAscii.reason : fromPuny.reason,
    wasPunycode: fromPuny.decoded,
    scripts,
    mixed,
    wholeScript,
    skeleton: wholeScript ? skeleton : null,
    chars,
    findings,
    risk,
  };
}

/**
 * Analyse complète d'un nom de domaine : les deux formes, étiquette par
 * étiquette, et ce qui le rend trompeur.
 *
 * L'entrée est réputée hostile : elle est coupée à `MAX_INPUT` caractères et
 * `MAX_LABELS` étiquettes, et rien n'y déclenche d'exception.
 */
export function analyzeDomain(input) {
  const text = String(input ?? '');
  const truncated = text.length > MAX_INPUT;
  const trimmed = (truncated ? text.slice(0, MAX_INPUT) : text).trim();

  if (!trimmed) {
    return {
      input: text, truncated, capped: false, empty: true,
      unicode: '', ascii: '', labels: [], scripts: [], mixed: false,
      findings: [], risk: 'safe', ok: true, reason: null, asciiTooLong: false,
    };
  }

  const all = splitLabels(trimmed);
  const capped = all.length > MAX_LABELS;
  const parts = capped ? all.slice(0, MAX_LABELS) : all;

  const labels = parts.map((part, i) => analyzeLabel(part, i));
  const unicode = labels.map((l) => l.unicode).join('.');
  const ascii = labels.map((l) => l.ascii).join('.');

  const scripts = [];
  for (const l of labels) for (const s of l.scripts) if (!scripts.includes(s)) scripts.push(s);

  /* Un mélange à l'échelle du nom entier compte aussi, mais seules les
     étiquettes non ASCII y participent : l'extension est ASCII par
     construction, et `日本.jp` ne mêle rien du tout. Deux étiquettes
     internationalisées dans deux écritures différentes, en revanche, sont
     bien le signe d'un nom bricolé. */
  const written = [];
  for (const l of labels) {
    if (isAscii(l.unicode)) continue;
    for (const s of l.scripts) if (!written.includes(s)) written.push(s);
  }
  const mixedWhole = written.length > 1;
  const findings = labels.flatMap((l) => l.findings.map((f) => ({ ...f, label: l.unicode, index: l.index })));
  if (mixedWhole && !labels.some((l) => l.mixed)) {
    findings.unshift({
      kind: 'mixedScript', char: null, cp: null, detail: written.join(' + '), label: unicode, index: -1,
    });
  }

  let risk = 'safe';
  for (const f of findings) risk = worst(risk, FINDING_RISK[f.kind] || 'info');

  const asciiTooLong = byteLength(ascii) > MAX_DOMAIN;
  const failed = labels.find((l) => !l.ok) || null;

  return {
    input: text,
    truncated,
    capped,
    empty: false,
    unicode,
    ascii,
    labels,
    scripts,
    mixed: mixedWhole || labels.some((l) => l.mixed),
    findings,
    risk,
    ok: !failed && !asciiTooLong,
    reason: failed ? failed.reason : (asciiTooLong ? 'domainTooLong' : null),
    asciiTooLong,
  };
}

/** Les constats d'un nom, du plus grave au plus anodin, ordre d'apparition à égalité. */
export function rankedFindings(result) {
  const rank = (f) => RISK_ORDER.indexOf(FINDING_RISK[f.kind] || 'info');
  return [...(result?.findings ?? [])]
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (rank(b.f) - rank(a.f)) || (a.i - b.i))
    .map((x) => x.f);
}
