/* Integer bitwise arithmetic on 8, 16, 32 and 64 bits, signed or unsigned.

   Everything is a BigInt, `Number` never appears in a value path: a 64-bit
   pattern does not survive a double, and the whole point of the tool is that
   the last bit is right. Values circulate as the *unsigned pattern* of the
   chosen width; signedness is a reading of that pattern, applied on display
   and by the arithmetic shift only.

   Input is parsed digit by digit against a fixed alphabet. Nothing here
   evaluates a string. */

export const WIDTHS = [8, 16, 32, 64];
export const BASES = [2, 8, 10, 16];
export const OPS = ['and', 'or', 'xor', 'not', 'shl', 'shr', 'sar', 'rotl', 'rotr'];

/** Bounded before anything else: a pasted megabyte is not an integer. */
export const MAX_INPUT = 256;

const DIGITS = '0123456789abcdef';

export const isWidth = (w) => WIDTHS.includes(Number(w));
export const widthOf = (w) => (isWidth(w) ? Number(w) : 32);
export const mask = (width) => (1n << BigInt(widthOf(width))) - 1n;

/** The unsigned pattern of a value, whatever its sign or its overflow. */
export const wrap = (value, width) => BigInt.asUintN(widthOf(width), BigInt(value));

/** The pattern read as a signed (two's complement) or unsigned integer. */
export const asSigned = (pattern, width) => BigInt.asIntN(widthOf(width), wrap(pattern, width));
export const read = (pattern, width, signed) => (signed ? asSigned(pattern, width) : wrap(pattern, width));

export const MIN = (width, signed) => (signed ? -(1n << BigInt(widthOf(width) - 1)) : 0n);
export const MAX = (width, signed) => (signed ? (1n << BigInt(widthOf(width) - 1)) - 1n : mask(width));

/* --------------------------------- parsing --------------------------------- */

/**
 * Parses an integer in base 2, 8, 10 or 16 and returns its pattern.
 * A minus sign is accepted (two's complement); `0x`, `0b`, `0o` prefixes and
 * separators (space, underscore) are tolerated. Throws 'digit', 'range' or
 * 'empty' — the caller turns that into a translated message.
 */
export function parsePattern(text, base, width, signed) {
  const clean = String(text).slice(0, MAX_INPUT).trim().toLowerCase().replace(/[\s_]/g, '');
  if (!clean) return null;
  const neg = clean.startsWith('-');
  let body = neg ? clean.slice(1) : clean.replace(/^\+/, '');
  const prefix = { 2: '0b', 8: '0o', 16: '0x' }[base];
  if (prefix && body.startsWith(prefix)) body = body.slice(prefix.length);
  if (!body) throw new Error('empty');

  let n = 0n;
  const b = BigInt(base);
  for (const ch of body) {
    const d = DIGITS.indexOf(ch);
    if (d < 0 || d >= base) throw new Error('digit');
    n = n * b + BigInt(d);
  }
  const value = neg ? -n : n;
  if (value > MAX(width, signed) || value < MIN(width, signed)) throw new Error('range');
  return wrap(value, width);
}

/** Formats a pattern in the given base, following the chosen signedness. */
export function format(pattern, base, width, signed) {
  const v = read(pattern, width, signed);
  const neg = v < 0n;
  return (neg ? '-' : '') + (neg ? -v : v).toString(base);
}

/** The pattern as a fixed-length bit string, most significant bit first. */
export const bitsOf = (pattern, width) => wrap(pattern, width).toString(2).padStart(widthOf(width), '0');

/** The pattern as a fixed-length hex string. */
export const hexOf = (pattern, width) => wrap(pattern, width).toString(16).padStart(widthOf(width) / 4, '0');

/** Flips one bit, index 0 being the most significant one. */
export function toggleBit(pattern, index, width) {
  const w = widthOf(width);
  if (!Number.isInteger(index) || index < 0 || index >= w) return wrap(pattern, w);
  return wrap(wrap(pattern, w) ^ (1n << BigInt(w - 1 - index)), w);
}

/** Groups a string from the right: 11110000 → "1111 0000". */
export function group(text, size = 4, sep = ' ') {
  const s = String(text);
  const out = [];
  for (let end = s.length; end > 0; end -= size) out.unshift(s.slice(Math.max(0, end - size), end));
  return out.join(sep);
}

/* -------------------------------- operations ------------------------------- */

/** Shift and rotation amounts are bounded, never negative, never huge. */
export function normalizeAmount(amount, width) {
  const n = Number(amount);
  if (Number.isNaN(n)) return 0;
  return Math.min(Math.max(Math.trunc(n), 0), widthOf(width));
}

const ops = {
  and: (a, b, w) => wrap(wrap(a, w) & wrap(b, w), w),
  or: (a, b, w) => wrap(wrap(a, w) | wrap(b, w), w),
  xor: (a, b, w) => wrap(wrap(a, w) ^ wrap(b, w), w),
  not: (a, _b, w) => wrap(~wrap(a, w), w),
  shl: (a, n, w) => (n >= widthOf(w) ? 0n : wrap(wrap(a, w) << BigInt(n), w)),
  // Logical: zeros come in. Arithmetic: the sign bit is replicated.
  shr: (a, n, w) => (n >= widthOf(w) ? 0n : wrap(wrap(a, w) >> BigInt(n), w)),
  sar: (a, n, w) => {
    const width = widthOf(w);
    const v = asSigned(a, width);
    return wrap(n >= width ? (v < 0n ? -1n : 0n) : v >> BigInt(n), width);
  },
  rotl: (a, n, w) => {
    const width = widthOf(w);
    const k = BigInt(n % width);
    const v = wrap(a, width);
    return wrap((v << k) | (v >> (BigInt(width) - k)), width);
  },
  rotr: (a, n, w) => {
    const width = widthOf(w);
    const k = BigInt(n % width);
    const v = wrap(a, width);
    return wrap((v >> k) | (v << (BigInt(width) - k)), width);
  },
};

export const isBinaryOp = (op) => ['and', 'or', 'xor'].includes(op);
export const isShiftOp = (op) => ['shl', 'shr', 'sar', 'rotl', 'rotr'].includes(op);

/**
 * Applies an operation. `b` is the second operand for and/or/xor, the shift
 * or rotation amount for the others, and is ignored by `not`.
 */
export function apply(op, a, b, width) {
  const fn = ops[op];
  if (!fn) throw new Error('op');
  const w = widthOf(width);
  if (isShiftOp(op)) return fn(a, normalizeAmount(b, w), w);
  return fn(a, b ?? 0n, w);
}

/** Number of bits set — handy next to a mask. */
export function popcount(pattern, width) {
  let v = wrap(pattern, width), n = 0;
  while (v > 0n) { n += Number(v & 1n); v >>= 1n; }
  return n;
}
