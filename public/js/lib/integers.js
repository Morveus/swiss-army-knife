/* Arithmétique des entiers : PGCD, PPCM, factorisation, primalité, diviseurs,
   crible d'Ératosthène.

   Tout est en `BigInt` : un rapport d'engrenages ou un PPCM de périodes
   dépasse vite le domaine exact d'un flottant, et un outil qui répond faux
   sans le dire est pire qu'un outil qui refuse.

   Bornes assumées : factoriser un entier de 64 bits arbitraire n'est pas
   instantané, et rien ici ne doit figer l'onglet. La taille acceptée est donc
   plafonnée par `MAX_DIGITS`, et chaque recherche porte un budget
   d'itérations (`budget`) au-delà duquel elle rend la main proprement plutôt
   que de tourner. Aucune récursion non bornée : Pollard rho et Miller-Rabin
   sont écrits en boucles. */

/** Nombre maximal de chiffres décimaux accepté pour un entier. */
export const MAX_DIGITS = 20;

/** Nombre maximal de valeurs dans une liste (PGCD, PPCM). */
export const MAX_LIST = 64;

/** Budget d'itérations par défaut d'une factorisation. */
export const DEFAULT_BUDGET = 4_000_000;

/** Borne du crible : au-delà, la liste ne s'affiche plus, elle s'imprime. */
export const MAX_SIEVE = 200_000;

/** Nombre maximal de diviseurs énumérés. */
export const MAX_DIVISORS = 4096;

/** Lit un entier saisi. Rend un `BigInt`, ou `null`. */
export function parseBigInt(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : null;
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/[\s  '_]/g, '');
  if (!/^[+-]?\d{1,20}$/.test(cleaned)) return null;
  const digits = cleaned.replace(/^[+-]/, '');
  if (digits.length > MAX_DIGITS) return null;
  return BigInt(cleaned);
}

const abs = (a) => (a < 0n ? -a : a);

/** PGCD de deux entiers, par l'algorithme d'Euclide. */
export function gcd2(a, b) {
  let x = abs(a); let y = abs(b);
  while (y) { const r = x % y; x = y; y = r; }
  return x;
}

/** PPCM de deux entiers. `lcm(0, n) = 0`, comme il se doit. */
export function lcm2(a, b) {
  if (a === 0n || b === 0n) return 0n;
  return abs(a / gcd2(a, b) * b);
}

/** PGCD d'une liste. Liste vide : `null`. */
export function gcdAll(list) {
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_LIST) return null;
  let g = abs(list[0]);
  for (let i = 1; i < list.length; i++) g = gcd2(g, list[i]);
  return g;
}

/** PPCM d'une liste, borné : un PPCM qui explose est refusé, pas tronqué. */
export function lcmAll(list, { maxDigits = 60 } = {}) {
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_LIST) return null;
  let l = abs(list[0]);
  for (let i = 1; i < list.length; i++) {
    l = lcm2(l, list[i]);
    if (l !== 0n && String(l).length > maxDigits) return null;
  }
  return l;
}

/* ------------------------------- Primalité ------------------------------- */

function powMod(base, exp, mod) {
  let result = 1n; let b = base % mod; let e = exp;
  while (e > 0n) {
    if (e & 1n) result = result * b % mod;
    b = b * b % mod;
    e >>= 1n;
  }
  return result;
}

/** Les petits nombres premiers, employés en premier tri partout ici. */
const SMALL_PRIMES = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n];

/**
 * Miller-Rabin déterministe : avec ces bases, le test ne se trompe sur aucun
 * entier inférieur à 3,3 × 10²⁴ — bien au-delà de ce que `MAX_DIGITS` laisse
 * entrer. Ce n'est donc pas un test probabiliste ici.
 */
export function isPrime(n) {
  if (typeof n !== 'bigint' || n < 2n) return false;
  for (const p of SMALL_PRIMES) {
    if (n === p) return true;
    if (n % p === 0n) return false;
  }
  let d = n - 1n; let r = 0n;
  while ((d & 1n) === 0n) { d >>= 1n; r++; }
  for (const a of SMALL_PRIMES) {
    let x = powMod(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let composite = true;
    for (let i = 1n; i < r; i++) {
      x = x * x % n;
      if (x === n - 1n) { composite = false; break; }
    }
    if (composite) return false;
  }
  return true;
}

/** Pollard rho, variante de Brent, avec budget. Rend un facteur, ou `null`. */
function pollardRho(n, budget) {
  if ((n & 1n) === 0n) return 2n;
  let c = 1n;
  for (let attempt = 0; attempt < 16; attempt++, c++) {
    let x = 2n; let y = 2n; let d = 1n;
    let spent = 0;
    while (d === 1n) {
      if (spent++ > budget.left) { budget.left = 0; return null; }
      x = (x * x + c) % n;
      y = (y * y + c) % n;
      y = (y * y + c) % n;
      d = gcd2(x > y ? x - y : y - x, n);
    }
    budget.left -= spent;
    if (budget.left < 0) budget.left = 0;
    if (d !== n) return d;
  }
  return null;
}

/**
 * Décomposition en facteurs premiers. Rend `{ ok, factors, exhausted }` :
 * `factors` est une liste `{ prime, power }` triée, et `exhausted` dit que le
 * budget a été consommé avant la fin — le reste non factorisé est alors dans
 * `remainder`.
 */
export function factorize(n, { budget = DEFAULT_BUDGET } = {}) {
  if (typeof n !== 'bigint') return { ok: false, reason: 'input', factors: [], remainder: null };
  const value = abs(n);
  if (value <= 1n) {
    return { ok: true, reason: null, negative: n < 0n, factors: [], remainder: null, unit: value };
  }
  if (String(value).length > MAX_DIGITS) return { ok: false, reason: 'tooLarge', factors: [], remainder: null };

  const budgetBox = { left: budget };
  const counts = new Map();
  const add = (p) => counts.set(p, (counts.get(p) ?? 0) + 1);

  let rest = value;
  for (const p of SMALL_PRIMES) {
    while (rest % p === 0n) { add(p); rest /= p; }
  }
  // Division d'essai jusqu'à un seuil modeste : elle épuise à peu de frais les
  // cas les plus courants avant de sortir Pollard rho.
  for (let d = 41n; d * d <= rest && d < 100_000n; d += 2n) {
    if (budgetBox.left-- <= 0) break;
    while (rest % d === 0n) { add(d); rest /= d; }
  }

  const stack = rest > 1n ? [rest] : [];
  let remainder = null;
  let guard = 0;
  while (stack.length) {
    if (guard++ > 4096) { remainder = stack.reduce((a, b) => a * b, 1n); break; }
    const m = stack.pop();
    if (m === 1n) continue;
    if (isPrime(m)) { add(m); continue; }
    const f = budgetBox.left > 0 ? pollardRho(m, budgetBox) : null;
    if (f === null) { remainder = remainder === null ? m : remainder * m; continue; }
    stack.push(f, m / f);
  }

  const factors = [...counts.entries()]
    .map(([prime, power]) => ({ prime, power }))
    .sort((a, b) => (a.prime < b.prime ? -1 : a.prime > b.prime ? 1 : 0));

  return {
    ok: true,
    reason: null,
    negative: n < 0n,
    factors,
    remainder,
    exhausted: remainder !== null,
  };
}

/** La factorisation écrite : `360 = 2^3 × 3^2 × 5`. */
export function factorText(result) {
  if (!result.ok) return '';
  const parts = result.factors.map(({ prime, power }) => (power === 1 ? String(prime) : `${prime}^${power}`));
  if (result.remainder !== null) parts.push(`(${result.remainder})`);
  if (!parts.length) return String(result.unit ?? 1n);
  return (result.negative ? '−' : '') + parts.join(' × ');
}

/**
 * Tous les diviseurs, à partir de la factorisation. Le nombre de diviseurs se
 * connaît avant de les produire : on refuse plutôt que de fabriquer un
 * tableau de plusieurs millions d'entrées.
 */
export function divisors(n, { max = MAX_DIVISORS, budget = DEFAULT_BUDGET } = {}) {
  const f = factorize(n, { budget });
  if (!f.ok) return { ok: false, reason: f.reason, list: [], count: 0 };
  if (f.exhausted) return { ok: false, reason: 'exhausted', list: [], count: 0 };
  const value = abs(n);
  if (value === 0n) return { ok: false, reason: 'zero', list: [], count: 0 };

  let count = 1;
  for (const { power } of f.factors) count *= power + 1;
  if (count > max) return { ok: false, reason: 'tooMany', list: [], count };

  let list = [1n];
  for (const { prime, power } of f.factors) {
    const next = [];
    let p = 1n;
    for (let e = 0; e <= power; e++) {
      for (const d of list) next.push(d * p);
      p *= prime;
    }
    list = next;
  }
  list.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { ok: true, reason: null, list, count: list.length, sum: list.reduce((a, b) => a + b, 0n) };
}

/** Crible d'Ératosthène jusqu'à `n` inclus. */
export function primesUpTo(n) {
  if (!Number.isInteger(n) || n < 0) return { ok: false, reason: 'input', list: [] };
  if (n > MAX_SIEVE) return { ok: false, reason: 'tooLarge', list: [] };
  if (n < 2) return { ok: true, reason: null, list: [] };
  const sieve = new Uint8Array(n + 1);
  const list = [];
  for (let i = 2; i <= n; i++) {
    if (sieve[i]) continue;
    list.push(i);
    for (let j = i * i; j <= n; j += i) sieve[j] = 1;
  }
  return { ok: true, reason: null, list, count: list.length };
}

/** Réduction d'une fraction, qui est le PGCD sous un autre nom. */
export function reduceFraction(a, b) {
  if (typeof a !== 'bigint' || typeof b !== 'bigint' || b === 0n) {
    return { ok: false, reason: 'zeroDenominator' };
  }
  const g = gcd2(a, b);
  const sign = b < 0n ? -1n : 1n;
  return {
    ok: true, reason: null,
    numerator: sign * a / g,
    denominator: sign * b / g,
    gcd: g,
  };
}
