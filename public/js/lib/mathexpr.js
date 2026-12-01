/* Hand-written expression parser and evaluator.

   Two rules shape this file. The first is the repository's CSP: there is no
   `eval`, no `new Function`, no dynamic code of any kind — the expression is
   tokenised, parsed into a tree and walked. The second is that whatever is
   typed or pasted here is treated as hostile: the length, the number of
   tokens, the nesting depth and the number of evaluation steps are all
   bounded, so a pathological input is refused with a readable message instead
   of freezing the tab.

   Every error carries the position of the offending token, which is what lets
   the interface point at it. */

import { t } from '../i18n.js';

/* Ceilings. Generous for a human, far below anything that would stall. */
export const MAX_LENGTH = 2000;
export const MAX_TOKENS = 1000;
export const MAX_DEPTH = 48;
export const MAX_STEPS = 20000;
export const MAX_NAME = 32;

/** A parse or evaluation failure, located in the source text. */
export class ExprError extends Error {
  constructor(message, pos = 0, len = 1) {
    super(message);
    this.name = 'ExprError';
    this.pos = Math.max(0, pos | 0);
    this.len = Math.max(1, len | 0);
  }
}

/* --------------------------------- Lexing --------------------------------- */

/* Typographic variants accepted as their ASCII equivalent: they come for free
   with a copy-paste from a document or a web page. */
const ALIASES = new Map([
  ['×', '*'], ['·', '*'], ['÷', '/'], ['−', '-'], ['–', '-'], ['—', '-'], // em-dash-allow : accepté en entrée, jamais affiché
  ['π', 'pi'], ['τ', 'tau'], ['√', 'sqrt'], ['⁄', '/'],
]);

const isDigit = (c) => c >= '0' && c <= '9';
const isNameStart = (c) => c !== undefined && /[A-Za-z_]/.test(c);
const isNameChar = (c) => c !== undefined && /[A-Za-z0-9_]/.test(c);
const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || c === ' ';

/**
 * Splits the source into tokens: `num`, `name`, `op`, `lparen`, `rparen`, `comma`.
 * Each token keeps `pos` and `len`, the anchor of every later message.
 */
export function tokenize(source) {
  const src = typeof source === 'string' ? source : String(source ?? '');
  if (src.length > MAX_LENGTH) throw new ExprError(t('mathlib.tooLong', { n: MAX_LENGTH }), MAX_LENGTH - 1, 1);

  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (isSpace(c)) { i++; continue; }
    if (out.length >= MAX_TOKENS) throw new ExprError(t('mathlib.tooManyTokens', { n: MAX_TOKENS }), i, 1);

    if (isDigit(c) || (c === '.' && isDigit(src[i + 1]))) {
      const start = i;
      while (isDigit(src[i])) i++;
      if (src[i] === '.') { i++; while (isDigit(src[i])) i++; }
      // `e` starts an exponent only when digits follow: `2e3` is a number,
      // `2*e` is the constant, and `2e` alone is the number 2 times nothing.
      if (src[i] === 'e' || src[i] === 'E') {
        let j = i + 1;
        if (src[j] === '+' || src[j] === '-') j++;
        if (isDigit(src[j])) { while (isDigit(src[j])) j++; i = j; }
      }
      const text = src.slice(start, i);
      const value = Number(text);
      if (!Number.isFinite(value)) throw new ExprError(t('mathlib.badNumber', { text }), start, text.length);
      out.push({ type: 'num', text, value, pos: start, len: i - start });
      continue;
    }

    if (isNameStart(c)) {
      const start = i;
      while (isNameChar(src[i])) i++;
      const text = src.slice(start, i);
      if (text.length > MAX_NAME) throw new ExprError(t('mathlib.nameTooLong', { n: MAX_NAME }), start, text.length);
      out.push({ type: 'name', text, pos: start, len: i - start });
      continue;
    }

    // `**` is the same operator as `^`, written the way a programmer writes it.
    if (c === '*' && src[i + 1] === '*') { out.push({ type: 'op', text: '^', pos: i, len: 2 }); i += 2; continue; }

    const alias = ALIASES.get(c);
    const ch = alias && alias.length === 1 ? alias : c;
    if ('+-*/%^!'.includes(ch)) { out.push({ type: 'op', text: ch, pos: i, len: 1 }); i++; continue; }
    if (ch === '(' || ch === '[') { out.push({ type: 'lparen', text: '(', pos: i, len: 1 }); i++; continue; }
    if (ch === ')' || ch === ']') { out.push({ type: 'rparen', text: ')', pos: i, len: 1 }); i++; continue; }
    if (ch === ',' || ch === ';') { out.push({ type: 'comma', text: ',', pos: i, len: 1 }); i++; continue; }
    if (alias && alias.length > 1) { out.push({ type: 'name', text: alias, pos: i, len: 1 }); i++; continue; }

    throw new ExprError(t('mathlib.badChar', { ch: c }), i, 1);
  }
  return out;
}

/* -------------------------------- Parsing -------------------------------- */

const BINARY = new Map([
  ['+', { bp: 10, right: false }],
  ['-', { bp: 10, right: false }],
  ['*', { bp: 20, right: false }],
  ['/', { bp: 20, right: false }],
  ['%', { bp: 20, right: false }],
  ['^', { bp: 40, right: true }],
]);
const UNARY_BP = 30;      // `-2^2` is `-(2^2)`: the power binds tighter
const POSTFIX_BP = 50;    // `!` binds tighter than anything else

const step = (st, tok) => {
  if (++st.steps > MAX_STEPS) throw new ExprError(t('mathlib.tooComplex'), tok ? tok.pos : 0, tok ? tok.len : 1);
};

const peek = (st) => st.tokens[st.i] || null;
const endPos = (st) => {
  const last = st.tokens[st.tokens.length - 1];
  return last ? last.pos + last.len : 0;
};

function parseAtom(st) {
  const tok = peek(st);
  if (!tok) throw new ExprError(t('mathlib.unexpectedEnd'), endPos(st), 1);
  step(st, tok);

  if (tok.type === 'num') { st.i++; return { k: 'num', v: tok.value, pos: tok.pos, len: tok.len }; }

  if (tok.type === 'op' && (tok.text === '-' || tok.text === '+')) {
    st.i++;
    const arg = parseExpr(st, UNARY_BP);
    return { k: 'un', op: tok.text, arg, pos: tok.pos, len: tok.len };
  }

  if (tok.type === 'lparen') {
    st.i++;
    const inner = parseExpr(st, 0);
    const close = peek(st);
    if (!close || close.type !== 'rparen') {
      throw new ExprError(t('mathlib.missingClose'), close ? close.pos : endPos(st), close ? close.len : 1);
    }
    st.i++;
    return inner;
  }

  if (tok.type === 'name') {
    st.i++;
    const next = peek(st);
    if (next && next.type === 'lparen') {
      st.i++;
      const args = [];
      if (peek(st) && peek(st).type === 'rparen') st.i++;
      else {
        for (;;) {
          step(st, peek(st));
          args.push(parseExpr(st, 0));
          const sep = peek(st);
          if (sep && sep.type === 'comma') { st.i++; continue; }
          if (sep && sep.type === 'rparen') { st.i++; break; }
          throw new ExprError(t('mathlib.missingClose'), sep ? sep.pos : endPos(st), sep ? sep.len : 1);
        }
      }
      return { k: 'call', name: tok.text, args, pos: tok.pos, len: tok.len };
    }
    return { k: 'var', name: tok.text, pos: tok.pos, len: tok.len };
  }

  throw new ExprError(t('mathlib.unexpected', { text: tok.text }), tok.pos, tok.len);
}

function parseExpr(st, minBp) {
  if (++st.depth > MAX_DEPTH) {
    const tok = peek(st);
    throw new ExprError(t('mathlib.tooDeep', { n: MAX_DEPTH }), tok ? tok.pos : 0, tok ? tok.len : 1);
  }
  let left = parseAtom(st);

  for (;;) {
    const tok = peek(st);
    if (!tok || tok.type !== 'op') break;
    step(st, tok);

    if (tok.text === '!') {
      if (POSTFIX_BP <= minBp) break;
      st.i++;
      left = { k: 'fact', arg: left, pos: tok.pos, len: tok.len };
      continue;
    }
    const info = BINARY.get(tok.text);
    if (!info || info.bp <= minBp) break;
    st.i++;
    const right = parseExpr(st, info.right ? info.bp - 1 : info.bp);
    left = { k: 'bin', op: tok.text, l: left, r: right, pos: tok.pos, len: tok.len };
  }

  st.depth--;
  return left;
}

/** Parses an expression into a tree. Throws an `ExprError` located in `source`. */
export function parse(source) {
  const tokens = tokenize(source);
  if (!tokens.length) throw new ExprError(t('mathlib.empty'), 0, 1);
  const st = { tokens, i: 0, depth: 0, steps: 0 };
  const node = parseExpr(st, 0);
  const rest = peek(st);
  if (rest) throw new ExprError(t('mathlib.unexpected', { text: rest.text }), rest.pos, rest.len);
  return node;
}

/* ------------------------------- Evaluation ------------------------------- */

export const CONSTANTS = new Map([
  ['pi', Math.PI],
  ['e', Math.E],
  ['tau', Math.PI * 2],
  ['phi', (1 + Math.sqrt(5)) / 2],
]);

const D2R = Math.PI / 180;
const toRad = (x, deg) => (deg ? x * D2R : x);
const fromRad = (x, deg) => (deg ? x / D2R : x);

/** Factorial of a non-negative integer. Beyond 170 the double overflows. */
export function factorial(n, pos = 0, len = 1) {
  if (!Number.isInteger(n) || n < 0) throw new ExprError(t('mathlib.factorialDomain'), pos, len);
  if (n > 170) throw new ExprError(t('mathlib.factorialTooBig'), pos, len);
  let out = 1;
  for (let i = 2; i <= n; i++) out *= i;
  return out;
}

const need = (ok, key, pos, len) => { if (!ok) throw new ExprError(t(key), pos, len); };

/* name → { min, max, fn }. `max: Infinity` means variadic.
   Each function receives the evaluated arguments, the context (angle mode)
   and the token position, so a domain error still points somewhere useful. */
export const FUNCTIONS = new Map(Object.entries({
  sin: { min: 1, max: 1, fn: ([x], c) => Math.sin(toRad(x, c.deg)) },
  cos: { min: 1, max: 1, fn: ([x], c) => Math.cos(toRad(x, c.deg)) },
  tan: { min: 1, max: 1, fn: ([x], c) => Math.tan(toRad(x, c.deg)) },
  asin: { min: 1, max: 1, fn: ([x], c, p, l) => { need(x >= -1 && x <= 1, 'mathlib.arcDomain', p, l); return fromRad(Math.asin(x), c.deg); } },
  acos: { min: 1, max: 1, fn: ([x], c, p, l) => { need(x >= -1 && x <= 1, 'mathlib.arcDomain', p, l); return fromRad(Math.acos(x), c.deg); } },
  atan: { min: 1, max: 1, fn: ([x], c) => fromRad(Math.atan(x), c.deg) },
  atan2: { min: 2, max: 2, fn: ([y, x], c) => fromRad(Math.atan2(y, x), c.deg) },
  sinh: { min: 1, max: 1, fn: ([x]) => Math.sinh(x) },
  cosh: { min: 1, max: 1, fn: ([x]) => Math.cosh(x) },
  tanh: { min: 1, max: 1, fn: ([x]) => Math.tanh(x) },
  exp: { min: 1, max: 1, fn: ([x]) => Math.exp(x) },
  ln: { min: 1, max: 1, fn: ([x], c, p, l) => { need(x > 0, 'mathlib.logDomain', p, l); return Math.log(x); } },
  log: {
    min: 1,
    max: 2,
    fn: ([x, base], c, p, l) => {
      need(x > 0, 'mathlib.logDomain', p, l);
      if (base === undefined) return Math.log10(x);
      need(base > 0 && base !== 1, 'mathlib.logBase', p, l);
      return Math.log(x) / Math.log(base);
    },
  },
  log2: { min: 1, max: 1, fn: ([x], c, p, l) => { need(x > 0, 'mathlib.logDomain', p, l); return Math.log2(x); } },
  log10: { min: 1, max: 1, fn: ([x], c, p, l) => { need(x > 0, 'mathlib.logDomain', p, l); return Math.log10(x); } },
  sqrt: { min: 1, max: 1, fn: ([x], c, p, l) => { need(x >= 0, 'mathlib.sqrtDomain', p, l); return Math.sqrt(x); } },
  cbrt: { min: 1, max: 1, fn: ([x]) => Math.cbrt(x) },
  root: {
    min: 2,
    max: 2,
    fn: ([x, n], c, p, l) => {
      need(n !== 0, 'mathlib.rootDegree', p, l);
      if (x < 0) {
        need(Number.isInteger(n) && Math.abs(n % 2) === 1, 'mathlib.rootNegative', p, l);
        return -(Math.abs(x) ** (1 / n));
      }
      return x ** (1 / n);
    },
  },
  abs: { min: 1, max: 1, fn: ([x]) => Math.abs(x) },
  sign: { min: 1, max: 1, fn: ([x]) => Math.sign(x) },
  floor: { min: 1, max: 1, fn: ([x]) => Math.floor(x) },
  ceil: { min: 1, max: 1, fn: ([x]) => Math.ceil(x) },
  trunc: { min: 1, max: 1, fn: ([x]) => Math.trunc(x) },
  round: {
    min: 1,
    max: 2,
    fn: ([x, digits], c, p, l) => {
      if (digits === undefined) return Math.round(x);
      need(Number.isInteger(digits) && digits >= 0 && digits <= 15, 'mathlib.roundDigits', p, l);
      // The detour through the decimal notation keeps 1.005 → 1.01 rather
      // than 1.00: the binary double for 1.005 sits just below the halfway
      // point, so scaling by 100 would round it down.
      const scaled = Number(`${Math.round(Number(`${x}e${digits}`))}e-${digits}`);
      return Number.isFinite(scaled) ? scaled : Math.round(x * 10 ** digits) / 10 ** digits;
    },
  },
  min: { min: 1, max: Infinity, fn: (args) => Math.min(...args) },
  max: { min: 1, max: Infinity, fn: (args) => Math.max(...args) },
  hypot: { min: 1, max: Infinity, fn: (args) => Math.hypot(...args) },
  fact: { min: 1, max: 1, fn: ([x], c, p, l) => factorial(x, p, l) },
}));

/** Names the user may not bind: they already mean something. */
export const RESERVED = new Set([...CONSTANTS.keys(), ...FUNCTIONS.keys(), 'ans']);

/* `__proto__` & co. never reach an object here — variables live in a Map — but
   refusing them outright keeps any future storage of that Map harmless. */
const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

/** Is `name` usable as a user variable? */
export function isValidName(name) {
  return typeof name === 'string'
    && name.length <= MAX_NAME
    && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
    && !FORBIDDEN_NAMES.has(name)
    && !RESERVED.has(name);
}

function lookup(node, ctx) {
  if (CONSTANTS.has(node.name)) return CONSTANTS.get(node.name);
  if (!FORBIDDEN_NAMES.has(node.name) && ctx.vars.has(node.name)) {
    const v = ctx.vars.get(node.name);
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  if (FUNCTIONS.has(node.name)) throw new ExprError(t('mathlib.missingArgs', { name: node.name }), node.pos, node.len);
  throw new ExprError(t('mathlib.unknownName', { name: node.name }), node.pos, node.len);
}

function evalNode(node, ctx) {
  if (++ctx.steps > MAX_STEPS) throw new ExprError(t('mathlib.tooComplex'), node.pos, node.len);
  if (++ctx.depth > MAX_DEPTH + 8) throw new ExprError(t('mathlib.tooDeep', { n: MAX_DEPTH }), node.pos, node.len);
  let out;

  switch (node.k) {
    case 'num': out = node.v; break;
    case 'var': out = lookup(node, ctx); break;
    case 'un': {
      const v = evalNode(node.arg, ctx);
      out = node.op === '-' ? -v : v;
      break;
    }
    case 'fact': out = factorial(evalNode(node.arg, ctx), node.pos, node.len); break;
    case 'bin': {
      const a = evalNode(node.l, ctx);
      const b = evalNode(node.r, ctx);
      if ((node.op === '/' || node.op === '%') && b === 0) throw new ExprError(t('mathlib.divZero'), node.pos, node.len);
      if (node.op === '+') out = a + b;
      else if (node.op === '-') out = a - b;
      else if (node.op === '*') out = a * b;
      else if (node.op === '/') out = a / b;
      else if (node.op === '%') out = a % b;
      else {
        // A negative base with a fractional exponent has no real value: NaN
        // would be reported as "not a number", which says nothing useful.
        if (a < 0 && !Number.isInteger(b)) throw new ExprError(t('mathlib.powDomain'), node.pos, node.len);
        out = a ** b;
      }
      break;
    }
    case 'call': {
      const fn = FUNCTIONS.get(node.name);
      if (!fn) {
        const key = CONSTANTS.has(node.name) || ctx.vars.has(node.name) ? 'mathlib.notCallable' : 'mathlib.unknownFunction';
        throw new ExprError(t(key, { name: node.name }), node.pos, node.len);
      }
      if (node.args.length < fn.min || node.args.length > fn.max) {
        throw new ExprError(t('mathlib.badArity', {
          name: node.name,
          min: fn.min,
          max: fn.max === Infinity ? '∞' : fn.max,
          n: node.args.length,
        }), node.pos, node.len);
      }
      const args = node.args.map((a) => evalNode(a, ctx));
      out = fn.fn(args, ctx, node.pos, node.len);
      break;
    }
    default: throw new ExprError(t('mathlib.unexpectedEnd'), node.pos, node.len);
  }

  if (typeof out !== 'number' || Number.isNaN(out)) throw new ExprError(t('mathlib.notANumber'), node.pos, node.len);
  if (!Number.isFinite(out)) throw new ExprError(t('mathlib.overflow'), node.pos, node.len);
  ctx.depth--;
  return out;
}

/** Splits `name = expression` off the front, if there is one. */
export function splitAssignment(source) {
  const src = typeof source === 'string' ? source : String(source ?? '');
  const m = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/.exec(src);
  if (!m) return null;
  return { name: m[2], namePos: m[1].length, expr: src.slice(m[0].length), offset: m[0].length };
}

/**
 * Evaluates one line.
 * @param {string} source        what the user typed
 * @param {object} [options]
 * @param {Map<string,number>} [options.vars]  user variables, read only
 * @param {'deg'|'rad'} [options.angle]        angle unit of the trigonometry
 * @param {number} [options.ans]               last result, bound to `ans`
 * @returns {{ value:number, name:string|null, expr:string }}
 */
export function evaluate(source, options = {}) {
  const src = typeof source === 'string' ? source : String(source ?? '');
  const angle = options.angle === 'deg' ? 'deg' : 'rad';
  const vars = new Map(options.vars instanceof Map ? [...options.vars].filter(([k, v]) => isValidName(k) && typeof v === 'number' && Number.isFinite(v)) : []);
  if (typeof options.ans === 'number' && Number.isFinite(options.ans)) vars.set('ans', options.ans);

  const assign = splitAssignment(src);
  const body = assign ? assign.expr : src;
  const offset = assign ? assign.offset : 0;

  if (assign && !isValidName(assign.name)) {
    throw new ExprError(t('mathlib.reservedName', { name: assign.name }), assign.namePos, assign.name.length);
  }
  if (!body.trim()) throw new ExprError(t('mathlib.empty'), offset, 1);

  let node;
  try {
    node = parse(body);
  } catch (err) {
    throw shift(err, offset);
  }

  const ctx = { deg: angle === 'deg', vars, steps: 0, depth: 0 };
  let value;
  try {
    value = evalNode(node, ctx);
  } catch (err) {
    throw shift(err, offset);
  }
  return { value, name: assign ? assign.name : null, expr: src };
}

/** Re-anchors an error onto the full line when the body was offset. */
function shift(err, offset) {
  if (err instanceof ExprError && offset) return new ExprError(err.message, err.pos + offset, err.len);
  return err;
}

/* ------------------------------- Formatting ------------------------------- */

/** A readable decimal: no floating-point noise, no needless exponent. */
export function formatNumber(x, digits = 12) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return '-';
  if (Object.is(x, -0)) return '0';
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
  const abs = Math.abs(x);
  if (abs !== 0 && (abs < 1e-6 || abs >= 1e15)) {
    return x.toExponential(Math.min(20, digits - 1)).replace(/\.?0+e/, 'e').replace('e+', 'e');
  }
  const fixed = x.toPrecision(Math.min(21, Math.max(1, digits)));
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}

/**
 * The caret line that points at an error: as many spaces as characters before
 * it, then a run of `^`. Tabs are kept so the two lines stay aligned.
 */
export function caretLine(source, pos, len = 1) {
  const src = String(source ?? '');
  const before = src.slice(0, Math.max(0, Math.min(pos, src.length)));
  const pad = [...before].map((c) => (c === '\t' ? '\t' : ' ')).join('');
  return pad + '^'.repeat(Math.max(1, Math.min(len, 40)));
}
