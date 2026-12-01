/* IEEE 754 binary32 / binary64: raw bits ⇄ value, and exact arithmetic on
   what is actually stored.

   Everything that must be exact goes through BigInt. A float is a dyadic
   rational — m × 2^e — so its decimal expansion always terminates: no
   rounding is needed to print the value a machine really holds, and none is
   allowed here, since showing the rounding is the whole point of the tool.

   Nothing in this module evaluates a string. Decimal input is parsed by a
   regular expression, digit by digit, never by `eval` or `Function`. */

export const FORMATS = {
  binary32: { id: 'binary32', bits: 32, expBits: 8, mantBits: 23, bias: 127 },
  binary64: { id: 'binary64', bits: 64, expBits: 11, mantBits: 52, bias: 1023 },
};

export const FORMAT_IDS = ['binary32', 'binary64'];

/** Hostile input is bounded before anything else touches it. */
export const MAX_INPUT = 1024;
const MAX_EXACT_DIGITS = 4000;   // beyond that, the exact error is not computed

export const fmtOf = (id) => FORMATS[id] || FORMATS.binary64;
const maskOf = (n) => (1n << BigInt(n)) - 1n;

/* ------------------------------ bits ⇄ value ------------------------------ */

/** Raw bit pattern (BigInt) of a JS number in the given format. */
export function toRaw(value, fmt) {
  const view = new DataView(new ArrayBuffer(8));
  if (fmt.bits === 32) { view.setFloat32(0, value); return BigInt(view.getUint32(0)); }
  view.setFloat64(0, value);
  return (BigInt(view.getUint32(0)) << 32n) | BigInt(view.getUint32(4));
}

/** JS number held by a raw bit pattern. */
export function fromRaw(raw, fmt) {
  const bits = BigInt.asUintN(fmt.bits, BigInt(raw));
  const view = new DataView(new ArrayBuffer(8));
  if (fmt.bits === 32) { view.setUint32(0, Number(bits)); return view.getFloat32(0); }
  view.setUint32(0, Number(bits >> 32n));
  view.setUint32(4, Number(bits & 0xffffffffn));
  return view.getFloat64(0);
}

export const rawToBits = (raw, fmt) => BigInt.asUintN(fmt.bits, raw).toString(2).padStart(fmt.bits, '0');
export const rawToHex = (raw, fmt) => BigInt.asUintN(fmt.bits, raw).toString(16).padStart(fmt.bits / 4, '0');

/** Groups a hex string into bytes: "3f800000" → "3F 80 00 00". */
export const groupHex = (hex) => (hex.toUpperCase().match(/../g) || []).join(' ');

/** Groups a bit string into blocks, for reading. */
export const groupBits = (bits, size = 8) => (bits.match(new RegExp(`.{1,${size}}`, 'g')) || []).join(' ');

/** "0x3f80_0000", "3F 80 00 00" → raw bits. Refuses anything else. */
export function hexToRaw(text, fmt) {
  const clean = String(text).slice(0, MAX_INPUT).trim().replace(/[\s_]/g, '').replace(/^0[xX]/, '');
  if (!clean) return null;
  if (!/^[0-9a-fA-F]+$/.test(clean)) throw new Error('hex');
  if (clean.length > fmt.bits / 4) throw new Error('tooLong');
  return BigInt.asUintN(fmt.bits, BigInt(`0x${clean}`));
}

/** "0011 1111 1000…" → raw bits. Refuses anything but 0 and 1. */
export function bitsToRaw(text, fmt) {
  const clean = String(text).slice(0, MAX_INPUT).trim().replace(/[\s_]/g, '');
  if (!clean) return null;
  if (!/^[01]+$/.test(clean)) throw new Error('bits');
  if (clean.length > fmt.bits) throw new Error('tooLong');
  return BigInt.asUintN(fmt.bits, BigInt(`0b${clean}`));
}

/** Flips one bit, index 0 being the sign bit (leftmost). */
export function toggleBit(raw, index, fmt) {
  if (!Number.isInteger(index) || index < 0 || index >= fmt.bits) return BigInt.asUintN(fmt.bits, raw);
  return BigInt.asUintN(fmt.bits, raw ^ (1n << BigInt(fmt.bits - 1 - index)));
}

/* ------------------------------ decomposition ------------------------------ */

/**
 * Everything the bit pattern says, without ever going through a JS number:
 * class, fields, and the exact dyadic value m × 2^e.
 */
export function decompose(raw, fmt) {
  const bits = BigInt.asUintN(fmt.bits, BigInt(raw));
  const sign = Number(bits >> BigInt(fmt.bits - 1));
  const expField = Number((bits >> BigInt(fmt.mantBits)) & maskOf(fmt.expBits));
  const mantField = bits & maskOf(fmt.mantBits);
  const maxExp = 2 ** fmt.expBits - 1;

  let kind, mantissa = null, exponent = null;
  if (expField === maxExp) {
    kind = mantField === 0n ? 'infinity' : 'nan';
  } else if (expField === 0) {
    kind = mantField === 0n ? 'zero' : 'subnormal';
    mantissa = mantField;
    exponent = 1 - fmt.bias - fmt.mantBits;
  } else {
    kind = 'normal';
    mantissa = (1n << BigInt(fmt.mantBits)) | mantField;
    exponent = expField - fmt.bias - fmt.mantBits;
  }

  return {
    raw: bits, fmt, sign, expField, mantField, kind,
    negativeZero: kind === 'zero' && sign === 1,
    // A quiet NaN is the one whose leading mantissa bit is set (IEEE 754-2008).
    quietNaN: kind === 'nan' ? (mantField >> BigInt(fmt.mantBits - 1)) === 1n : null,
    nanPayload: kind === 'nan' ? mantField & maskOf(fmt.mantBits - 1) : null,
    unbiasedExp: kind === 'normal' ? expField - fmt.bias : (kind === 'subnormal' ? 1 - fmt.bias : null),
    mantissa, exponent,                   // exact value = (-1)^sign × mantissa × 2^exponent
    value: fromRaw(bits, fmt),
  };
}

/* ---------------------------- exact decimal forms --------------------------- */

/** Exact decimal string of m × 2^e (m ≥ 0), sign applied. */
export function dyadicToDecimal(m, e, negative = false) {
  if (m === 0n) return negative ? '-0' : '0';
  const sign = negative ? '-' : '';
  if (e >= 0) return sign + (m << BigInt(e)).toString();
  const p = -e;
  const digits = (m * 5n ** BigInt(p)).toString().padStart(p + 1, '0');
  const int = digits.slice(0, digits.length - p);
  const frac = digits.slice(digits.length - p).replace(/0+$/, '');
  return sign + (frac ? `${int}.${frac}` : int);
}

/** Exact decimal of the value a bit pattern really holds (null for inf/NaN). */
export function exactValue(parts) {
  if (parts.kind === 'infinity' || parts.kind === 'nan') return null;
  return dyadicToDecimal(parts.mantissa, parts.exponent, parts.sign === 1);
}

/** Exact decimal of the gap to the next representable value (the ULP). */
export function ulpDecimal(parts) {
  if (parts.kind === 'infinity' || parts.kind === 'nan') return null;
  return dyadicToDecimal(1n, parts.exponent, false);
}

/* --------------------------------- parsing --------------------------------- */

const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const SPECIALS = new Map([
  ['nan', NaN], ['+nan', NaN], ['-nan', NaN],
  ['inf', Infinity], ['+inf', Infinity], ['-inf', -Infinity],
  ['infinity', Infinity], ['+infinity', Infinity], ['-infinity', -Infinity],
]);

/**
 * Parses a decimal literal. Never evaluates: the shape is validated by a
 * regular expression, and `Number()` only ever sees a numeric literal.
 * Returns { value, exact } where `exact` is the input as an exact rational
 * num / 10^scale — null when the input is out of reach of exact arithmetic.
 */
export function parseDecimal(text) {
  const raw = String(text).slice(0, MAX_INPUT).trim().replace(/[\s_]/g, '');
  if (!raw) return null;
  const special = SPECIALS.get(raw.toLowerCase());
  if (special !== undefined) return { value: special, exact: null, special: true };
  if (!DECIMAL_RE.test(raw)) throw new Error('decimal');

  const value = Number(raw);
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  const neg = m[1] === '-';
  const digits = `${m[2] || ''}${m[3] || ''}`.replace(/^0+(?=\d)/, '');
  const exp = m[4] ? Number(m[4]) : 0;
  let scale = (m[3] || '').length - exp;

  let exact = null;
  if (digits.length <= MAX_EXACT_DIGITS && Math.abs(scale) <= MAX_EXACT_DIGITS) {
    let num = BigInt(digits || '0');
    if (scale < 0) { num *= 10n ** BigInt(-scale); scale = 0; }
    exact = { num: neg ? -num : num, scale };
  }
  return { value, exact, special: false };
}

/* -------------------------------- exact error ------------------------------- */

/**
 * Exact difference between what is stored and what was typed:
 * stored − typed = (m × 2^e) − num / 10^scale, computed without any rounding.
 * Returns null when either side has no exact decimal form (inf, NaN, or an
 * input too large to expand).
 */
export function exactError(parts, exact) {
  if (!exact || parts.kind === 'infinity' || parts.kind === 'nan') return null;
  const { num, scale } = exact;
  const signedM = parts.sign === 1 ? -parts.mantissa : parts.mantissa;
  const e = parts.exponent;
  const pow10 = 10n ** BigInt(scale);

  let numerator, fracDigits;
  if (e >= 0) {
    numerator = signedM * (1n << BigInt(e)) * pow10 - num;
    fracDigits = scale;
  } else {
    const p = -e;
    if (p + scale > MAX_EXACT_DIGITS) return null;
    numerator = (signedM * pow10 - num * (1n << BigInt(p))) * 5n ** BigInt(p);
    fracDigits = scale + p;
  }
  if (numerator === 0n) return '0';

  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  if (fracDigits <= 0) return (negative ? '-' : '') + (abs * 10n ** BigInt(-fracDigits)).toString();
  const digits = abs.toString().padStart(fracDigits + 1, '0');
  const int = digits.slice(0, digits.length - fracDigits);
  const frac = digits.slice(digits.length - fracDigits).replace(/0+$/, '');
  return (negative ? '-' : '') + (frac ? `${int}.${frac}` : int);
}

/** Relative error, for display only: an order of magnitude, not a proof. */
export function relativeError(errorDecimal, parts) {
  if (errorDecimal === null) return null;
  if (errorDecimal === '0') return 0;
  const value = parts.value;
  if (!Number.isFinite(value) || value === 0) return null;
  const err = Number(errorDecimal);
  if (!Number.isFinite(err)) return null;
  return Math.abs(err / value);
}

/** Shortest decimal that round-trips back to the same bit pattern. */
export function shortestRoundTrip(parts) {
  const v = parts.value;
  if (Number.isNaN(v)) return 'NaN';
  if (v === Infinity) return 'Infinity';
  if (v === -Infinity) return '-Infinity';
  if (Object.is(v, -0)) return '-0';
  return String(v);
}
