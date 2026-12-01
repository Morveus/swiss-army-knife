/* Difference by longest common subsequence (LCS).
   Identical prefixes and suffixes are stripped before the matrix, which is
   plenty for comparing configuration files or JSON. */

const LIMIT = 4_000_000;   // max cells; beyond that we give up rather than freeze the tab

export function diffTokens(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }

  const head = a.slice(0, start).map((t) => ({ type: 'eq', text: t }));
  const tail = a.slice(endA).map((t) => ({ type: 'eq', text: t }));
  const A = a.slice(start, endA), B = b.slice(start, endB);

  if (!A.length && !B.length) return [...head, ...tail];
  if ((A.length + 1) * (B.length + 1) > LIMIT) {
    return [...head, ...A.map((t) => ({ type: 'del', text: t })), ...B.map((t) => ({ type: 'add', text: t })), ...tail];
  }

  const w = B.length + 1;
  const lcs = new Uint32Array((A.length + 1) * w);
  for (let i = A.length - 1; i >= 0; i--) {
    for (let j = B.length - 1; j >= 0; j--) {
      lcs[i * w + j] = A[i] === B[j]
        ? lcs[(i + 1) * w + j + 1] + 1
        : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const mid = [];
  let i = 0, j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) { mid.push({ type: 'eq', text: A[i] }); i++; j++; }
    else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) { mid.push({ type: 'del', text: A[i] }); i++; }
    else { mid.push({ type: 'add', text: B[j] }); j++; }
  }
  while (i < A.length) mid.push({ type: 'del', text: A[i++] });
  while (j < B.length) mid.push({ type: 'add', text: B[j++] });
  return [...head, ...mid, ...tail];
}

export const diffLines = (a, b) => diffTokens(a.split('\n'), b.split('\n'));
export const diffWords = (a, b) => diffTokens(a.split(/(\s+)/), b.split(/(\s+)/));
