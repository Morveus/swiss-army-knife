/* Splits a shell command line into words, minus every side effect.

   Two tools need the same reading: `curl → fetch` and `docker run → compose`.
   Both receive a command copied from a documentation page, and neither may run
   it. So everything here is lexical: `$(…)`, backticks and `$VAR` are copied
   verbatim into the tokens and merely reported, never expanded.

   The lexer is a single bounded loop — no recursion, no backtracking — and the
   caller's `fail` refuses cleanly instead of freezing the tab. */

// POSIX-ish escapes of $'…'. Nothing else is interpreted.
const ANSI_C = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b', '\\': '\\', "'": "'", '"': '"', '?': '?' };

/**
 * @param {string} input        the pasted command line
 * @param {object} opts
 * @param {number} opts.maxInput  characters accepted before refusing
 * @param {number} opts.maxTokens words accepted before refusing
 * @param {(code: string, params?: object) => never} opts.fail  how to refuse
 * @returns {{ tokens: string[], seen: { substitution: boolean, expansion: boolean, pipeline: boolean, unbalanced: boolean } }}
 */
export function lex(input, { maxInput, maxTokens, fail }) {
  const src = String(input ?? '');
  if (src.length > maxInput) fail('tooLong', { max: maxInput });

  const tokens = [];
  const seen = { substitution: false, expansion: false, pipeline: false, unbalanced: false };
  let cur = '';
  let started = false;
  let i = 0;

  const push = () => { if (started) { tokens.push(cur); cur = ''; started = false; } };
  const add = (text) => { cur += text; started = true; };

  while (i < src.length) {
    if (tokens.length > maxTokens) fail('tooManyTokens', { max: maxTokens });
    const c = src[i];

    // Line continuation: the backslash and the newline both disappear.
    if (c === '\\' && (src[i + 1] === '\n' || (src[i + 1] === '\r' && src[i + 2] === '\n'))) {
      i += src[i + 1] === '\r' ? 3 : 2;
      continue;
    }
    // Windows caret continuation, met in commands copied from a CMD window.
    if (c === '^' && (src[i + 1] === '\n' || (src[i + 1] === '\r' && src[i + 2] === '\n'))) {
      i += src[i + 1] === '\r' ? 3 : 2;
      continue;
    }
    if (c === '\\') {
      if (i + 1 >= src.length) { add('\\'); i++; continue; }
      add(src[i + 1]); i += 2; continue;
    }

    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) { seen.unbalanced = true; add(src.slice(i + 1)); i = src.length; break; }
      add(src.slice(i + 1, end));
      started = true;
      i = end + 1;
      continue;
    }

    if (c === '$' && src[i + 1] === "'") {
      i += 2;
      let closed = false;
      started = true;
      while (i < src.length) {
        const d = src[i];
        if (d === "'") { closed = true; i++; break; }
        if (d === '\\' && i + 1 < src.length) {
          const e = src[i + 1];
          const hex = e === 'x' ? /^[0-9a-fA-F]{1,2}/.exec(src.slice(i + 2, i + 4)) : null;
          if (hex) { add(String.fromCharCode(parseInt(hex[0], 16))); i += 2 + hex[0].length; continue; }
          const uni = e === 'u' ? /^[0-9a-fA-F]{1,4}/.exec(src.slice(i + 2, i + 6)) : null;
          if (uni) { add(String.fromCodePoint(parseInt(uni[0], 16))); i += 2 + uni[0].length; continue; }
          if (e in ANSI_C) { add(ANSI_C[e]); i += 2; continue; }
          add(e); i += 2; continue;
        }
        add(d); i++;
      }
      if (!closed) seen.unbalanced = true;
      continue;
    }

    if (c === '"') {
      i++;
      let closed = false;
      started = true;
      while (i < src.length) {
        const d = src[i];
        if (d === '"') { closed = true; i++; break; }
        if (d === '\\') {
          const e = src[i + 1];
          if (e === '\n') { i += 2; continue; }
          if (e === '\r' && src[i + 2] === '\n') { i += 3; continue; }
          // Inside double quotes a backslash only escapes these four.
          if (e === '"' || e === '\\' || e === '$' || e === '`') { add(e); i += 2; continue; }
          add('\\'); i++; continue;
        }
        if (d === '$' && src[i + 1] === '(') seen.substitution = true;
        else if (d === '`') seen.substitution = true;
        else if (d === '$' && /[A-Za-z_{]/.test(src[i + 1] || '')) seen.expansion = true;
        add(d); i++;
      }
      if (!closed) seen.unbalanced = true;
      continue;
    }

    // A comment, only where a word could start.
    if (c === '#' && !started) {
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? src.length : nl + 1;
      continue;
    }

    // The command stops at a pipe or a separator: `docker run … && docker ps`.
    if (c === '|' || c === ';' || (c === '&' && src[i + 1] === '&')) {
      seen.pipeline = true;
      push();
      break;
    }

    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { push(); i++; continue; }

    if (c === '$' && src[i + 1] === '(') seen.substitution = true;
    else if (c === '`') seen.substitution = true;
    else if (c === '$' && /[A-Za-z_{]/.test(src[i + 1] || '')) seen.expansion = true;

    add(c); i++;
  }
  push();
  return { tokens, seen };
}
