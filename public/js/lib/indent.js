/* Indentation: tabs, spaces, levels and line endings.

   Everything here is line-based and flat: the text is split once, each line is
   rewritten by a bounded loop over its leading whitespace, and the result is
   joined back. There is no recursion, no regular expression that can backtrack
   catastrophically, and no object built from user text — the only map is a
   prototype-less counter keyed by widths read from the source.

   Two ideas carry the whole file:

   - a leading whitespace run is measured as a *column*, not as a character
     count. `\t` advances to the next multiple of the tab width, exactly like a
     terminal does, which is what makes "tab → spaces" faithful and what lets a
     mixed indentation be re-expressed in either style;
   - what follows the leading whitespace is never touched. A tab inside a
     string literal, an alignment run inside a comment, trailing content of any
     kind: converting indentation must not rewrite them. Only the explicit
     "everywhere" scope steps past that line. */

import { t } from '../i18n.js';

export const LIMITS = {
  chars: 4_000_000,   // source length
  lines: 400_000,     // line count
  output: 16_000_000, // result length — a tab is worth up to 16 columns, so a
                      // source made of nothing but tabs expands, and the
                      // expansion is what has to be bounded, not the source.
};

export const EOLS = { lf: '\n', crlf: '\r\n', cr: '\r' };

/** The indentation widths offered by the interface. */
export const WIDTHS = [2, 4, 8];

export class IndentError extends Error {
  constructor(key, params) {
    super(t(`indentlib.${key}`, params));
    this.name = 'IndentError';
    this.key = key;
  }
}

const isWidth = (n) => Number.isInteger(n) && n >= 1 && n <= 16;

/** `' '.repeat(n)` with a refusal instead of a gigabyte: a single line of
    nothing but tabs is enough to ask for one. */
function spaces(n) {
  if (!(n >= 0)) return '';
  if (n > LIMITS.output) throw new IndentError('tooBig', { max: LIMITS.output });
  return ' '.repeat(n);
}

/** Coerces a tab width to something usable; refuses the absurd rather than
    silently producing a line of ten million spaces. */
export function tabWidth(value, fallback = 4) {
  const n = Number(value);
  return isWidth(n) ? n : fallback;
}

/** Refuses a source that is too large before doing any work on it. */
export function guard(text) {
  const src = typeof text === 'string' ? text : String(text ?? '');
  if (src.length > LIMITS.chars) throw new IndentError('tooLarge', { max: LIMITS.chars });
  return src;
}

/** Splits a text into lines and remembers how each one ended. Returns the
    lines without their terminator plus the terminators themselves, so a file
    with mixed endings can be rewritten without inventing a line. */
export function splitLines(text) {
  const src = guard(text);
  const lines = [];
  const ends = [];
  let start = 0;
  for (let i = 0; i < src.length; i += 1) {
    const c = src.charCodeAt(i);
    if (c !== 10 && c !== 13) continue;
    let end = '\n';
    if (c === 13) end = src.charCodeAt(i + 1) === 10 ? '\r\n' : '\r';
    lines.push(src.slice(start, i));
    ends.push(end);
    i += end.length - 1;
    start = i + 1;
    if (lines.length > LIMITS.lines) throw new IndentError('tooManyLines', { max: LIMITS.lines });
  }
  lines.push(src.slice(start));
  ends.push('');
  return { lines, ends };
}

/** Length of the leading whitespace run of a line, in characters. */
function leadLength(line) {
  let i = 0;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i += 1;
  return i;
}

/** Column reached by a whitespace run, tabs advancing to the next tab stop. */
export function columnOf(lead, width) {
  const w = tabWidth(width);
  let col = 0;
  for (let i = 0; i < lead.length; i += 1) {
    if (lead[i] === '\t') col += w - (col % w);
    else col += 1;
  }
  return col;
}

/** Renders a column as an indentation string in the requested style. */
export function renderIndent(col, { useTabs = false, width = 4 } = {}) {
  const w = tabWidth(width);
  const n = Math.max(0, Math.min(Number(col) || 0, LIMITS.chars));
  if (!useTabs) return spaces(n);
  return '\t'.repeat(Math.floor(n / w)) + spaces(n % w);
}

function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) { const r = x % y; x = y; y = r; }
  return x;
}

/* ------------------------------- detection ------------------------------ */

/** Reads what a text already does: indentation style and width, line endings,
    trailing whitespace, final newline. This is a report, never a rewrite. */
export function detect(text, { assumeTab = 4 } = {}) {
  const { lines, ends } = splitLines(text);
  const eolCounts = { lf: 0, crlf: 0, cr: 0 };
  for (const e of ends) {
    if (e === '\n') eolCounts.lf += 1;
    else if (e === '\r\n') eolCounts.crlf += 1;
    else if (e === '\r') eolCounts.cr += 1;
  }
  const eolKinds = ['lf', 'crlf', 'cr'].filter((k) => eolCounts[k] > 0);
  const eol = eolKinds.length === 0 ? 'none' : eolKinds.length > 1 ? 'mixed' : eolKinds[0];

  // Prototype-less on purpose: the keys are widths read from the text, and a
  // plain object would happily answer to `constructor` or `__proto__`.
  const votes = Object.create(null);
  let tabLines = 0;
  let spaceLines = 0;
  let mixedLines = 0;
  let trailing = 0;
  let blank = 0;
  let previous = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isLast = i === lines.length - 1;
    if (line !== '' && /[ \t]$/.test(line) && !(isLast && line.trim() === '')) trailing += 1;
    if (line.trim() === '') { blank += 1; continue; }

    const lead = line.slice(0, leadLength(line));
    const hasTab = lead.includes('\t');
    const hasSpace = lead.includes(' ');
    if (hasTab && hasSpace) mixedLines += 1;
    else if (hasTab) tabLines += 1;
    else if (hasSpace) spaceLines += 1;

    if (!hasTab) {
      const col = lead.length;
      const step = col - previous;
      if (step > 0 && step <= 16) votes[step] = (votes[step] || 0) + 1;
      previous = col;
    } else {
      previous = columnOf(lead, assumeTab);
    }
  }

  let style = 'none';
  if (tabLines + mixedLines > 0 && spaceLines > 0) style = 'mixed';
  else if (tabLines + mixedLines > 0) style = 'tabs';
  else if (spaceLines > 0) style = 'spaces';

  let width = 0;
  let best = 0;
  for (const key of Object.keys(votes)) {
    const n = votes[key];
    const candidate = Number(key);
    // A tie goes to the smaller step: a file indented by 2 also shows 4s.
    if (n > best || (n === best && width && candidate < width)) { best = n; width = candidate; }
  }
  if (!width && spaceLines > 0) {
    // No step to observe (a single indented level, say): fall back to the gcd
    // of the indents actually present.
    let g = 0;
    for (const line of lines) {
      if (line.trim() === '') continue;
      const lead = line.slice(0, leadLength(line));
      if (lead.includes('\t')) continue;
      g = gcd(g, lead.length);
    }
    if (g > 0 && g <= 16) width = g;
  }

  const last = lines[lines.length - 1];
  const finalNewline = lines.length > 1 && last === '';
  return {
    style,
    width,
    eol,
    eolCounts,
    lines: lines.length - (finalNewline ? 1 : 0),
    blankLines: blank,
    tabLines,
    spaceLines,
    mixedLines,
    trailingLines: trailing,
    finalNewline,
    empty: lines.length === 1 && lines[0] === '',
  };
}

/* ----------------------------- line rewrites ---------------------------- */

/** Rewrites every line through `fn(lead, rest)`, terminators kept as they are. */
function mapLines(text, fn) {
  const { lines, ends } = splitLines(text);
  const out = [];
  let size = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const n = leadLength(line);
    const rewritten = fn(line.slice(0, n), line.slice(n)) + ends[i];
    size += rewritten.length;
    if (size > LIMITS.output) throw new IndentError('tooBig', { max: LIMITS.output });
    out.push(rewritten);
  }
  return out.join('');
}

/** Tabs → spaces. `scope: 'all'` also expands tabs found after the
    indentation, keeping tab-stop alignment; the default touches only the
    leading run, which is what "indentation" means. */
export function tabsToSpaces(text, { width = 4, scope = 'lead' } = {}) {
  const w = tabWidth(width);
  if (scope === 'all') {
    return mapLines(text, (lead, rest) => {
      const whole = lead + rest;
      let col = 0;
      let out = '';
      for (let i = 0; i < whole.length; i += 1) {
        if (whole[i] === '\t') {
          const pad = w - (col % w);
          out += spaces(pad);
          col += pad;
        } else { out += whole[i]; col += 1; }
      }
      return out;
    });
  }
  return mapLines(text, (lead, rest) => spaces(columnOf(lead, w)) + rest);
}

/** Spaces → tabs, on the leading run only: a run inside the line is alignment,
    and turning alignment into tabs breaks it on the next reader's tab width. */
export function spacesToTabs(text, { width = 4 } = {}) {
  const w = tabWidth(width);
  return mapLines(text, (lead, rest) => renderIndent(columnOf(lead, w), { useTabs: true, width: w }) + rest);
}

/** Re-expresses the indentation: read at `from` columns per level, written
    back as `to` columns per level, in tabs or in spaces. */
export function reindent(text, { from = 4, to = 2, useTabs = false } = {}) {
  const f = tabWidth(from);
  const tw = tabWidth(to);
  const unit = useTabs ? '\t' : ' '.repeat(tw);
  return mapLines(text, (lead, rest) => {
    if (rest === '') return '';
    const col = columnOf(lead, f);
    if (col > LIMITS.output) throw new IndentError('tooBig', { max: LIMITS.output });
    return unit.repeat(Math.floor(col / f)) + spaces(col % f) + rest;
  });
}

/** Drops all indentation; a blank line stays empty rather than keeping spaces. */
export function flatten(text) {
  return mapLines(text, (lead, rest) => rest);
}

/** Adds one level in front of every non-blank line. */
export function indentAll(text, { useTabs = false, width = 2 } = {}) {
  const unit = useTabs ? '\t' : spaces(tabWidth(width, 2));
  return mapLines(text, (lead, rest) => (rest === '' ? '' : unit + lead + rest));
}

/** Removes one level from every line that has one. A leading tab counts for a
    level whatever the requested unit, otherwise a file indented with tabs would
    be immune to an outdent expressed in spaces. */
export function outdentAll(text, { width = 2 } = {}) {
  const w = tabWidth(width, 2);
  return mapLines(text, (lead, rest) => {
    if (lead === '') return rest;
    if (lead[0] === '\t') return lead.slice(1) + rest;
    let i = 0;
    while (i < w && lead[i] === ' ') i += 1;
    return lead.slice(i) + rest;
  });
}

/* --------------------------- whole-text tidying -------------------------- */

/** Normalises every line ending to one of LF, CRLF or CR. */
export function normalizeEol(text, eol = 'lf') {
  const end = EOLS[eol] || EOLS.lf;
  return splitLines(text).lines.join(end);
}

/** Removes spaces and tabs at the end of each line; a whitespace-only line
    becomes empty. */
export function trimTrailing(text) {
  return mapLines(text, (lead, rest) => {
    const line = lead + rest;
    let i = line.length;
    while (i > 0 && (line[i - 1] === ' ' || line[i - 1] === '\t')) i -= 1;
    return line.slice(0, i);
  });
}

/** Guarantees exactly one terminator at the end of a non-empty text. */
export function ensureFinalNewline(text, eol = 'lf') {
  const src = guard(text);
  if (src === '') return '';
  const end = EOLS[eol] || EOLS.lf;
  let i = src.length;
  while (i > 0 && (src[i - 1] === '\n' || src[i - 1] === '\r')) i -= 1;
  return src.slice(0, i) + end;
}

/** The line ending a text mostly uses, LF when it uses none. */
export function dominantEol(text) {
  const { eolCounts } = detect(text);
  let best = 'lf';
  for (const k of ['lf', 'crlf', 'cr']) if (eolCounts[k] > eolCounts[best]) best = k;
  return eolCounts[best] > 0 ? best : 'lf';
}

export const OPERATIONS = [
  'none', 'tabsToSpaces', 'spacesToTabs', 'reindent', 'flatten', 'indent', 'outdent',
];

/** The single entry point the tool uses: one operation, then the tidying
    passes, in the only order that makes sense — the structure first, the line
    endings next, the final newline last so it takes the chosen terminator. */
export function process(text, options = {}) {
  const {
    operation = 'none',
    width = 4,
    target = 2,
    useTabs = false,
    scope = 'lead',
    eol = 'keep',
    trim = false,
    finalNewline = false,
  } = options;

  let out = guard(text);
  switch (operation) {
    case 'tabsToSpaces': out = tabsToSpaces(out, { width, scope }); break;
    case 'spacesToTabs': out = spacesToTabs(out, { width }); break;
    case 'reindent': out = reindent(out, { from: width, to: target, useTabs }); break;
    case 'flatten': out = flatten(out); break;
    case 'indent': out = indentAll(out, { useTabs, width: target }); break;
    case 'outdent': out = outdentAll(out, { width: target }); break;
    default: break;
  }
  if (trim) out = trimTrailing(out);
  if (eol !== 'keep') out = normalizeEol(out, eol);
  if (finalNewline) out = ensureFinalNewline(out, eol !== 'keep' ? eol : dominantEol(out));
  return out;
}
