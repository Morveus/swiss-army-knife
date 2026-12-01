/* CSV, JSON et tableau Markdown : lire, écrire, convertir.

   Le lecteur est une boucle plate sur les caractères, sans récursion et sans
   expression régulière retardée : ce qui est collé ici peut venir de n'importe
   où, et un fichier de plusieurs mégaoctets ne doit ni faire exploser la pile
   ni figer l'onglet. D'où `createReader`, qui rend la main tous les N
   enregistrements : l'appelant décide du budget, et l'interface peut respirer
   entre deux morceaux. `parseCsv` n'est que cette boucle menée jusqu'au bout,
   pour les usages où le texte est petit — les tests, par exemple.

   Tout ce qui construit un objet depuis une entrée refuse les clés qui
   touchent au prototype : elles sont ignorées, jamais affectées. */

import { t } from '../i18n.js';

export class CsvError extends Error {
  constructor(message, line = 0, col = 0) {
    super(message);
    this.name = 'CsvError';
    this.line = line;
    this.col = col;
  }
}

/** Bornes volontairement basses devant la mémoire disponible : elles existent
    pour que le refus soit net et rapide, pas pour repousser l'inévitable. */
export const LIMITS = {
  chars: 8_000_000,   // ~8 Mo de texte
  rows: 200_000,      // enregistrements
  columns: 4096,      // champs par enregistrement
  cell: 1_000_000,    // caractères dans un seul champ
};

export const DELIMITERS = [',', ';', '\t', '|'];
export const QUOTES = ['"', "'"];

/** Les trois clés qui, affectées sur un objet ordinaire, changent autre chose
    que l'objet. On ne les assainit pas : on les laisse dehors. */
export const RISKY_KEYS = ['__proto__', 'constructor', 'prototype'];
const isRiskyKey = (k) => RISKY_KEYS.includes(k);

export const stripBom = (text) => (String(text ?? '').charCodeAt(0) === 0xfeff ? String(text).slice(1) : String(text ?? ''));

/* ------------------------------- lecture CSV ------------------------------ */

/**
 * Devine le séparateur en comptant, hors guillemets, les candidats sur les
 * premières lignes. Le gagnant est celui qui apparaît le plus souvent avec le
 * même compte d'une ligne à l'autre : une virgule dont le compte varie sans
 * cesse est plus probablement du texte qu'une colonne.
 */
export function detectDelimiter(text, { quote = '"', sample = 64, candidates = DELIMITERS } = {}) {
  const src = stripBom(text);
  const counts = new Map(candidates.map((c) => [c, []]));
  const row = new Map(candidates.map((c) => [c, 0]));
  let inQuotes = false;
  let lines = 0;
  for (let i = 0; i < src.length && lines < sample; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === quote) {
        if (src[i + 1] === quote) i++;
        else inQuotes = false;
      }
      continue;
    }
    if (ch === quote) { inQuotes = true; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      for (const c of candidates) { counts.get(c).push(row.get(c)); row.set(c, 0); }
      lines++;
      continue;
    }
    if (row.has(ch)) row.set(ch, row.get(ch) + 1);
  }
  if (lines < sample) for (const c of candidates) counts.get(c).push(row.get(c));

  let best = candidates[0];
  let bestScore = 0;
  for (const c of candidates) {
    const used = counts.get(c).filter((n) => n > 0);
    if (!used.length) continue;
    const sorted = used.slice().sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    // Régularité : la part des lignes qui portent exactement le compte médian.
    const regular = used.filter((n) => n === median).length / used.length;
    const score = median * regular * (used.length / Math.max(1, counts.get(c).length));
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best;
}

/**
 * Lecteur reprenable. `step(budget)` avance d'au plus `budget`
 * enregistrements et renvoie `true` tant qu'il reste du texte à lire.
 */
export function createReader(text, { delimiter = ',', quote = '"', limits = LIMITS } = {}) {
  const src = stripBom(text);
  if (src.length > limits.chars) throw new CsvError(t('csvlib.tooLarge', { max: limits.chars }), 1, 1);
  if (typeof delimiter !== 'string' || delimiter.length !== 1) throw new CsvError(t('csvlib.badDelimiter'), 1, 1);
  if (typeof quote !== 'string' || quote.length !== 1) throw new CsvError(t('csvlib.badQuote'), 1, 1);
  if (delimiter === quote) throw new CsvError(t('csvlib.sameChar'), 1, 1);
  if ('\r\n'.includes(delimiter) || '\r\n'.includes(quote)) throw new CsvError(t('csvlib.badDelimiter'), 1, 1);

  const rows = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let finished = src.length === 0;

  const fail = (message, at = i) => {
    const col = at - lineStart + 1;
    throw new CsvError(`${message} ${t('csvlib.at', { line, col })}`, line, col);
  };

  function readRecord() {
    const fields = [];
    let field = '';
    let quoted = false;
    let started = false;
    for (;;) {
      if (i >= src.length) {
        if (quoted) fail(t('csvlib.unterminated'), src.length);
        fields.push(field);
        finished = true;
        return fields;
      }
      const ch = src[i];
      if (quoted) {
        if (ch === quote) {
          if (src[i + 1] === quote) { field += quote; i += 2; }
          else { quoted = false; i++; }
        } else {
          if (ch === '\n') { line++; lineStart = i + 1; }
          field += ch;
          i++;
        }
        if (field.length > limits.cell) fail(t('csvlib.cellTooLong', { max: limits.cell }));
        continue;
      }
      if (ch === quote && !started) { quoted = true; started = true; i++; continue; }
      if (ch === delimiter) {
        fields.push(field);
        if (fields.length > limits.columns) fail(t('csvlib.tooManyColumns', { max: limits.columns }));
        field = ''; started = false; i++;
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        i += (ch === '\r' && src[i + 1] === '\n') ? 2 : 1;
        line++; lineStart = i;
        fields.push(field);
        if (i >= src.length) finished = true;
        return fields;
      }
      field += ch; started = true; i++;
      if (field.length > limits.cell) fail(t('csvlib.cellTooLong', { max: limits.cell }));
    }
  }

  return {
    rows,
    get done() { return finished; },
    get progress() { return src.length ? Math.min(1, i / src.length) : 1; },
    step(budget = 2000) {
      let made = 0;
      while (!finished && made < budget) {
        const before = i;
        const fields = readRecord();
        made++;
        if (fields.length > limits.columns) {
          throw new CsvError(t('csvlib.tooManyColumns', { max: limits.columns }), line, 1);
        }
        // Une ligne réellement vide n'est pas un enregistrement.
        if (!(fields.length === 1 && fields[0] === '')) rows.push(fields);
        if (rows.length > limits.rows) throw new CsvError(t('csvlib.tooManyRows', { max: limits.rows }), line, 1);
        if (i === before && !finished) { finished = true; break; } // jamais de boucle immobile
      }
      return !finished;
    },
  };
}

/** Lecture complète, pour les petits textes et les tests. */
export function parseCsv(text, opts = {}) {
  const quote = opts.quote || '"';
  const delimiter = opts.delimiter || detectDelimiter(text, { quote });
  const reader = createReader(text, { ...opts, delimiter, quote });
  while (reader.step(5000));
  return { rows: reader.rows, delimiter, quote };
}

/** Sépare l'en-tête du corps, et nomme les colonnes qui n'ont pas de nom. */
export function splitHeader(rows, hasHeader) {
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  if (!hasHeader) {
    return { header: Array.from({ length: width }, (_, k) => t('csvlib.column', { n: k + 1 })), body: rows };
  }
  if (!rows.length) return { header: [], body: [] };
  const seen = new Map();
  const header = [];
  for (let k = 0; k < width; k++) {
    let name = String(rows[0][k] ?? '').trim() || t('csvlib.column', { n: k + 1 });
    if (seen.has(name)) {
      const n = seen.get(name) + 1;
      seen.set(name, n);
      name = `${name}_${n}`;
    } else seen.set(name, 1);
    header.push(name);
  }
  return { header, body: rows.slice(1) };
}

/* ------------------------------- écriture CSV ----------------------------- */

export function toCsv(rows, { delimiter = ',', quote = '"', eol = '\n' } = {}) {
  const cell = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    const needs = s.includes(delimiter) || s.includes(quote) || s.includes('\n') || s.includes('\r') || s !== s.trim();
    return needs ? quote + s.split(quote).join(quote + quote) + quote : s;
  };
  return rows.map((r) => r.map(cell).join(delimiter)).join(eol);
}

/* --------------------------------- JSON ---------------------------------- */

/** Conversion de cellule : jamais d'évaluation, jamais de `Date`, et un
    nombre n'en est un que s'il se réécrit à l'identique. */
function coerce(value, typed) {
  if (!typed) return value;
  const s = String(value).trim();
  if (s === '') return '';
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null') return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n) && String(n) === s) return n;
  }
  return value;
}

/**
 * Tableau d'objets. Les clés dangereuses pour le prototype sont **ignorées**,
 * pas renommées : la colonne disparaît de la sortie et son nom est rendu à
 * l'appelant, qui peut le dire à l'utilisateur.
 */
export function rowsToObjects(header, rows, { typed = false } = {}) {
  const skipped = [];
  const keep = [];
  header.forEach((name, k) => {
    if (isRiskyKey(name)) { if (!skipped.includes(name)) skipped.push(name); return; }
    keep.push({ name, k });
  });
  const objects = rows.map((row) => {
    const obj = {};
    for (const { name, k } of keep) obj[name] = coerce(k < row.length ? row[k] : '', typed);
    return obj;
  });
  return { objects, skipped };
}

export function rowsToArrays(header, rows, { typed = false, withHeader = true } = {}) {
  const body = rows.map((row) => header.map((_, k) => coerce(k < row.length ? row[k] : '', typed)));
  return withHeader ? [header.slice(), ...body] : body;
}

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Ramène du JSON à un couple (en-tête, lignes). Accepte un tableau d'objets,
    un tableau de tableaux, ou un objet unique. Rien d'autre. */
export function jsonToRows(data, { limits = LIMITS } = {}) {
  const value = Array.isArray(data) ? data : (plain(data) ? [data] : null);
  if (!value) throw new CsvError(t('csvlib.notTabular'));
  if (value.length > limits.rows) throw new CsvError(t('csvlib.tooManyRows', { max: limits.rows }));
  if (!value.length) return { header: [], rows: [] };

  const scalar = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  };

  if (value.every((r) => Array.isArray(r))) {
    const width = value.reduce((m, r) => Math.max(m, r.length), 0);
    if (width > limits.columns) throw new CsvError(t('csvlib.tooManyColumns', { max: limits.columns }));
    const header = Array.from({ length: width }, (_, k) => t('csvlib.column', { n: k + 1 }));
    return { header, rows: value.map((r) => header.map((_, k) => scalar(r[k]))) };
  }
  if (!value.every(plain)) throw new CsvError(t('csvlib.notTabular'));

  const header = [];
  const skipped = [];
  for (const row of value) {
    for (const key of Object.keys(row)) {
      // Une clé qui touche au prototype n'est ni lue ni recopiée.
      if (isRiskyKey(key)) { if (!skipped.includes(key)) skipped.push(key); continue; }
      if (!header.includes(key)) header.push(key);
      if (header.length > limits.columns) throw new CsvError(t('csvlib.tooManyColumns', { max: limits.columns }));
    }
  }
  const rows = value.map((row) => header.map((key) => (
    Object.prototype.hasOwnProperty.call(row, key) ? scalar(row[key]) : ''
  )));
  return { header, rows, skipped };
}

/* ------------------------------- Markdown -------------------------------- */

/** Une cellule Markdown ne contient ni barre verticale nue ni retour à la
    ligne : la première casse la colonne, le second casse la ligne. */
const mdCell = (v) => String(v ?? '')
  .split('\\').join('\\\\')
  .split('|').join('\\|')
  .replace(/\r\n|\r|\n/g, '<br>');

export function toMarkdown(header, rows, { align = null } = {}) {
  const cols = Math.max(header.length, rows.reduce((m, r) => Math.max(m, r.length), 0));
  const widths = [];
  const head = [];
  for (let k = 0; k < cols; k++) {
    head.push(mdCell(header[k] ?? ''));
    widths.push(head[k].length);
  }
  const body = rows.map((r) => {
    const out = [];
    for (let k = 0; k < cols; k++) {
      const cell = mdCell(r[k] ?? '');
      out.push(cell);
      if (cell.length > widths[k]) widths[k] = cell.length;
    }
    return out;
  });
  const pad = (s, k) => s + ' '.repeat(Math.max(0, widths[k] - s.length));
  const rule = widths.map((w, k) => {
    const dashes = '-'.repeat(Math.max(3, w));
    const a = align && align[k];
    if (a === 'right') return `${dashes.slice(0, -1)}:`;
    if (a === 'center') return `:${dashes.slice(0, -2)}:`;
    return dashes;
  });
  const lines = [`| ${head.map(pad).join(' | ')} |`, `| ${rule.join(' | ')} |`];
  for (const line of body) lines.push(`| ${line.map(pad).join(' | ')} |`);
  return lines.join('\n');
}

const unMdCell = (s) => {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && (s[i + 1] === '|' || s[i + 1] === '\\')) { out += s[++i]; continue; }
    out += s[i];
  }
  return out.replace(/<br\s*\/?>/gi, '\n').trim();
};

/** Découpe une ligne de tableau sur les barres non échappées. */
function mdSplit(line) {
  const cells = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && i + 1 < line.length) { cur += line[i] + line[i + 1]; i++; continue; }
    if (line[i] === '|') { cells.push(cur); cur = ''; continue; }
    cur += line[i];
  }
  cells.push(cur);
  if (cells.length > 1 && cells[0].trim() === '') cells.shift();
  if (cells.length > 1 && cells[cells.length - 1].trim() === '') cells.pop();
  return cells.map(unMdCell);
}

const RULE_CELL = /^:?-+:?$/;

export function parseMarkdown(text, { limits = LIMITS } = {}) {
  const src = stripBom(text);
  if (src.length > limits.chars) throw new CsvError(t('csvlib.tooLarge', { max: limits.chars }));
  const lines = src.split(/\r\n|\r|\n/).filter((l) => l.trim() !== '');
  if (lines.length < 2) throw new CsvError(t('csvlib.noTable'));
  const header = mdSplit(lines[0]);
  const rule = mdSplit(lines[1]).map((c) => c.trim());
  if (!rule.length || !rule.every((c) => RULE_CELL.test(c))) throw new CsvError(t('csvlib.noRule'));
  if (header.length > limits.columns) throw new CsvError(t('csvlib.tooManyColumns', { max: limits.columns }));
  const rows = [];
  for (const line of lines.slice(2)) {
    rows.push(mdSplit(line));
    if (rows.length > limits.rows) throw new CsvError(t('csvlib.tooManyRows', { max: limits.rows }));
  }
  const align = rule.map((c) => {
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    return left && right ? 'center' : (right ? 'right' : 'left');
  });
  return { header, rows, align };
}
