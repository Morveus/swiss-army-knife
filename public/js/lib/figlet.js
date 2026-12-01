/* ASCII art banners: font format, rendering, wrapping and comment wrapping.
 *
 * Everything here is pure — no DOM, no timers, no network — so the whole
 * thing is exercised from Node in `test/figlet.test.js`.
 *
 *
 * The font format
 * ---------------
 *
 * A font is one ES module under `js/lib/figfonts/<id>.js` whose default
 * export is a plain object:
 *
 *   export default {
 *     id: 'banner',      // the module's own name, checked by the tests
 *     height: 7,         // number of rows every glyph has, without exception
 *     space: 4,          // width, in columns, of the space between two words
 *     kern: 1,           // columns inserted between two adjacent glyphs
 *     ascii: true,       // true when the drawing uses nothing but US-ASCII
 *     missing: [...],    // the glyph drawn for anything the font lacks
 *     glyphs: { A: ['row', 'row', …], … },
 *   }
 *
 * A glyph is an array of exactly `height` strings. Rows may be ragged: the
 * renderer pads them to the widest one, so a font file never has to carry
 * trailing spaces it does not need. Glyphs are keyed by upper-case characters
 * only; `prepare()` folds the input before any lookup happens.
 *
 * Fonts are loaded one at a time, on demand (`loadFont`): opening the tool
 * downloads no font at all, and picking one downloads exactly that one.
 *
 *
 * What the renderer refuses
 * ------------------------
 *
 * The input is treated as hostile. The text is capped at `MAX_INPUT`
 * characters, the width at `MAX_WIDTH` columns, and every loop is bounded by
 * one of the two — there is no recursion anywhere. Glyph lookup goes through
 * `Object.hasOwn`, so a `__proto__` or a `constructor` typed in the text box
 * resolves to nothing at all rather than to something off the prototype chain.
 */

/** Longest source text accepted. Beyond this the text is cut, and said to be. */
export const MAX_INPUT = 120;

/** Widest banner accepted, in columns. */
export const MAX_WIDTH = 400;

/** Narrowest banner accepted: below this, wrapping degenerates. */
export const MIN_WIDTH = 20;

export const DEFAULT_WIDTH = 100;

export const ALIGNMENTS = ['left', 'center', 'right'];

export const DEFAULT_FONT = 'standard';

/* Metadata only: the glyphs live in the font modules, loaded on demand. */
export const FONTS = [
  { id: 'standard', ascii: true },
  { id: 'banner', ascii: true },
  { id: 'block', ascii: false },
  { id: 'shadow', ascii: false },
  { id: 'compact', ascii: false },
  { id: 'braille', ascii: false },
];

/** A known font id, or the default one: never an arbitrary import path. */
export function normalizeFont(id) {
  return FONTS.some((f) => f.id === id) ? id : DEFAULT_FONT;
}

const cache = new Map();

/** Loads (exactly once) one font module. An unknown id falls back, never fails. */
export async function loadFont(id) {
  const name = normalizeFont(id);
  if (!cache.has(name)) {
    const mod = await import(`./figfonts/${name}.js`);
    cache.set(name, mod.default);
  }
  return cache.get(name);
}

/** The already-loaded font, or `null`. Useful outside an `await`. */
export function cachedFont(id) {
  return cache.get(normalizeFont(id)) || null;
}

/* ------------------------------ Normalisation ----------------------------- */

/**
 * Folds a source text into what a banner font can actually draw: one line, no
 * control characters, no diacritics, upper case.
 *
 * Stripping accents is the point rather than a shortcut. A banner font holds
 * some seventy glyphs; « é » is never one of them, and refusing the whole word
 * would be worse than drawing « E ». What cannot be folded at all — an
 * ideogram, an emoji — is kept as is and comes out as the font's `missing`
 * glyph, which the caller reports rather than silently swallows.
 *
 * @returns {{ text: string, truncated: boolean }}
 */
export function prepare(input) {
  const raw = typeof input === 'string' ? input : String(input ?? '');
  // Cut first, on the raw string: normalising five megabytes to throw away all
  // but a hundred characters is work nobody asked for.
  const cut = raw.length > MAX_INPUT * 4 ? raw.slice(0, MAX_INPUT * 4) : raw;

  const folded = cut
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .toUpperCase();

  const text = [...folded].slice(0, MAX_INPUT).join('');
  return { text, truncated: [...folded].length > MAX_INPUT || raw.length > MAX_INPUT * 4 };
}

/* -------------------------------- Rendering ------------------------------- */

const isFont = (f) => !!f && Array.isArray(f.missing) && f.glyphs && typeof f.glyphs === 'object';

/** The glyph a character is drawn with, or `null` when the font has none. */
function glyphOf(font, ch) {
  // `Object.hasOwn`, never `font.glyphs[ch]` alone: the key comes from the
  // user, and `__proto__` or `constructor` would otherwise resolve.
  if (!Object.hasOwn(font.glyphs, ch)) return null;
  const g = font.glyphs[ch];
  return Array.isArray(g) && g.length === font.height ? g : null;
}

const glyphWidth = (glyph) => glyph.reduce((w, row) => Math.max(w, row.length), 0);

const padTo = (row, width) => (row.length >= width ? row.slice(0, width) : row + ' '.repeat(width - row.length));

/** Clamps a requested width into what the renderer accepts. */
export function clampWidth(value) {
  const n = Number(value);
  // `NaN` est une absence de réponse, pas une largeur : il retombe au défaut.
  // Les deux infinis, eux, sont des intentions claires — elles saturent.
  if (Number.isNaN(n)) return DEFAULT_WIDTH;
  if (n === Infinity) return MAX_WIDTH;
  if (n === -Infinity) return MIN_WIDTH;
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.trunc(n)));
}

/**
 * Draws a banner.
 *
 * @param {string} input       the source text, hostile until proven otherwise
 * @param {object} font        a font module's default export
 * @param {object} [opts]
 * @param {number} [opts.width]  maximum width in columns, before wrapping
 * @param {string} [opts.align]  'left' | 'center' | 'right'
 * @returns {{ lines: string[], text: string, width: number, rows: number,
 *             truncated: boolean, missing: string[], wrapped: boolean }}
 */
export function renderBanner(input, font, opts = {}) {
  if (!isFont(font)) throw new TypeError('police de bannière invalide');
  const width = clampWidth(opts.width ?? DEFAULT_WIDTH);
  const align = ALIGNMENTS.includes(opts.align) ? opts.align : 'left';
  const kern = Math.max(0, Math.trunc(Number(font.kern) || 0));
  const space = Math.max(1, Math.trunc(Number(font.space) || 1));

  const { text, truncated } = prepare(input);
  if (!text) return { lines: [], text: '', width: 0, rows: 0, truncated, missing: [], wrapped: false };

  // One cell per source character: the glyph to draw and how wide it is.
  const missing = new Set();
  const cells = [...text].map((ch) => {
    if (ch === ' ') return { ch, space: true, w: space };
    const glyph = glyphOf(font, ch) ?? (missing.add(ch), font.missing);
    return { ch, space: false, glyph, w: glyphWidth(glyph) };
  });

  /* ------------------------------ Wrapping ------------------------------ */
  // Greedy, word by word: a word moves to the next line whole rather than
  // being split in half. A word wider than the banner itself is the one
  // exception — it is cut glyph by glyph, because nothing else can be done
  // with it. Every loop below runs over `cells`, whose length is capped by
  // MAX_INPUT: there is no way to make this one spin.
  const words = [];
  for (const cell of cells) {
    if (cell.space) { if (words.length && words[words.length - 1].length) words.push([]); continue; }
    if (!words.length) words.push([]);
    words[words.length - 1].push(cell);
  }

  const spanWidth = (span) => span.reduce((w, c) => w + c.w, 0) + kern * Math.max(0, span.length - 1);

  const blocks = [];
  let current = [];
  let wrapped = false;

  const flush = () => { if (current.length) { blocks.push(current); current = []; } };
  const spacer = () => ({ ch: ' ', space: true, w: space });

  for (const word of words) {
    if (!word.length) continue;
    const ww = spanWidth(word);

    if (current.length) {
      if (spanWidth(current) + space + kern * 2 + ww <= width) {
        current.push(spacer(), ...word);
        continue;
      }
      wrapped = true;
      flush();
    }

    if (ww <= width) { current = [...word]; continue; }

    // Too wide for any line: cut it, glyph by glyph.
    wrapped = true;
    for (const cell of word) {
      if (current.length && spanWidth(current) + kern + cell.w > width) flush();
      current.push(cell);
    }
  }
  flush();

  /* ------------------------------ Drawing ------------------------------- */
  const drawn = blocks.map((block) => {
    const rows = Array.from({ length: font.height }, () => '');
    for (const [i, cell] of block.entries()) {
      const gap = i ? ' '.repeat(kern) : '';
      for (let r = 0; r < font.height; r++) {
        rows[r] += gap + (cell.space ? ' '.repeat(cell.w) : padTo(cell.glyph[r] ?? '', cell.w));
      }
    }
    // Trailing spaces of a block are never meaningful: a trailing word space
    // would otherwise widen the banner by four columns for nothing.
    return rows.map((r) => r.replace(/\s+$/u, ''));
  });

  const total = drawn.reduce((w, rows) => Math.max(w, ...rows.map((r) => r.length)), 0);

  const lines = [];
  for (const [i, rows] of drawn.entries()) {
    if (i) lines.push('');
    for (const row of rows) {
      const pad = total - row.length;
      const left = align === 'right' ? pad : align === 'center' ? Math.floor(pad / 2) : 0;
      lines.push((' '.repeat(left) + row).replace(/\s+$/u, ''));
    }
  }

  return {
    lines,
    text,
    width: total,
    rows: lines.length,
    truncated,
    missing: [...missing],
    wrapped,
  };
}

/* ---------------------------- Comment wrapping ---------------------------- */

/* Banner art is full of slashes, stars and dashes, so a drawing can easily
   contain the very sequence that closes the comment it is being put into.
   Each style therefore says how to neutralise that sequence. */
export const COMMENT_STYLES = [
  { id: 'none' },
  { id: 'hash', prefix: '#' },
  { id: 'slash', prefix: '//' },
  { id: 'semicolon', prefix: ';' },
  { id: 'dash', prefix: '--' },
  { id: 'block', open: '/*', prefix: ' *', close: ' */', escape: [['*/', '* /']] },
  { id: 'html', open: '<!--', close: '-->', escape: [['--', '- -']] },
];

export const DEFAULT_COMMENT = 'none';

export function normalizeComment(id) {
  return COMMENT_STYLES.some((s) => s.id === id) ? id : DEFAULT_COMMENT;
}

const escapeFor = (style, line) => (style.escape || [])
  .reduce((acc, [from, to]) => acc.split(from).join(to), line);

/**
 * Wraps rendered lines into a comment for a given language.
 * `none` gives the drawing back untouched.
 */
export function commentBlock(lines, styleId) {
  const rows = Array.isArray(lines) ? lines.map((l) => String(l ?? '')) : [];
  const style = COMMENT_STYLES.find((s) => s.id === normalizeComment(styleId));
  // Rien à commenter ne donne rien : une coquille `/* */` vide n'aide personne.
  if (!rows.length) return '';
  if (!style || style.id === 'none') return rows.join('\n');

  const body = rows.map((line) => {
    const safe = escapeFor(style, line);
    if (!style.prefix) return safe;
    return safe ? `${style.prefix} ${safe}` : style.prefix;
  });
  return [style.open, ...body, style.close].filter((x) => x !== undefined).join('\n');
}
