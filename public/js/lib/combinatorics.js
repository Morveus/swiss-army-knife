/* Combinatoire : factorielle, arrangements, combinaisons, avec et sans remise,
   et la sortie qui intéresse vraiment — la probabilité au tirage.

   Deux exigences se contredisent. Il faut la valeur exacte, donc `BigInt` :
   `170!` déborde un flottant, et un outil qui répond `Infinity` à une question
   légitime est cassé. Mais il faut aussi une probabilité, qui est un rapport
   de deux entiers énormes, donc un flottant : elle passe par les logarithmes
   de factorielles, qui ne débordent pas.

   Toutes les boucles sont bornées par `MAX_N` ; aucune récursion. */

/** Au-delà, ce n'est plus un tirage, c'est un test de résistance. */
export const MAX_N = 100_000;

/** Au-delà, la factorielle exacte fait des milliers de chiffres. */
export const MAX_FACTORIAL = 2000;

const isCount = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_N;

/* ------------------------------ Exact, BigInt ------------------------------ */

/** `n!` en exact. Refuse au-delà de `MAX_FACTORIAL` plutôt que de ramer. */
export function factorial(n) {
  if (!Number.isInteger(n) || n < 0) return null;
  if (n > MAX_FACTORIAL) return null;
  let r = 1n;
  for (let i = 2n; i <= BigInt(n); i++) r *= i;
  return r;
}

/** Arrangements sans remise : `A(n, k) = n! / (n − k)!`. */
export function permutations(n, k) {
  if (!isCount(n) || !isCount(k) || k > n) return null;
  if (k > MAX_FACTORIAL) return null;
  let r = 1n;
  const big = BigInt(n);
  for (let i = 0n; i < BigInt(k); i++) r *= big - i;
  return r;
}

/** Combinaisons sans remise : `C(n, k)`, calculé sans passer par `n!`. */
export function combinations(n, k) {
  if (!isCount(n) || !isCount(k)) return null;
  if (k > n) return 0n;
  const kk = Math.min(k, n - k);
  if (kk > MAX_FACTORIAL) return null;
  let r = 1n;
  const big = BigInt(n);
  for (let i = 1n; i <= BigInt(kk); i++) r = r * (big - BigInt(kk) + i) / i;
  return r;
}

/** Arrangements avec remise : `n^k`. */
export function permutationsRepeat(n, k) {
  if (!isCount(n) || !isCount(k)) return null;
  if (k > 4096) return null;                    // au-delà, le nombre est illisible
  return BigInt(n) ** BigInt(k);
}

/** Combinaisons avec remise : `C(n + k − 1, k)`. */
export function combinationsRepeat(n, k) {
  if (!isCount(n) || !isCount(k)) return null;
  if (n === 0) return k === 0 ? 1n : 0n;
  return combinations(n + k - 1, k);
}

/* --------------------------- Approché, logarithmes --------------------------- */

/** `ln(n!)` par l'approximation de Lanczos, exacte à la précision machine. */
export function lnFactorial(n) {
  if (!Number.isInteger(n) || n < 0 || n > MAX_N * 10) return NaN;
  if (n < 2) return 0;
  // Stirling avec les termes correctifs : au-delà de n = 20 l'erreur est sous
  // le dernier bit d'un double, et en deçà on somme, c'est aussi rapide.
  if (n <= 20) {
    let s = 0;
    for (let i = 2; i <= n; i++) s += Math.log(i);
    return s;
  }
  const x = n;
  return (x + 0.5) * Math.log(x) - x + 0.5 * Math.log(2 * Math.PI)
    + 1 / (12 * x) - 1 / (360 * x ** 3) + 1 / (1260 * x ** 5);
}

/** `ln C(n, k)`, qui ne déborde jamais. */
export function lnCombinations(n, k) {
  if (!isCount(n) || !isCount(k) || k > n) return -Infinity;
  return lnFactorial(n) - lnFactorial(k) - lnFactorial(n - k);
}

/* -------------------------------- Loterie -------------------------------- */

/**
 * Loterie : `k` numéros tirés parmi `n`. Rend, pour chaque rang, la
 * probabilité d'avoir exactement `j` bons numéros, et le « une chance sur »
 * qui va avec.
 *
 * `C(k, j) × C(n − k, k − j) ÷ C(n, k)` — c'est la loi hypergéométrique.
 */
export function lottery({ n, k }) {
  if (!isCount(n) || !isCount(k) || k === 0 || k > n) {
    return { ok: false, reason: 'range', ranks: [] };
  }
  if (n > 100 || k > 20) return { ok: false, reason: 'tooLarge', ranks: [] };
  const total = combinations(n, k);
  const ranks = [];
  for (let j = k; j >= 0; j--) {
    const ways = combinations(k, j) * combinations(n - k, k - j);
    const p = Math.exp(lnCombinations(k, j) + lnCombinations(n - k, k - j) - lnCombinations(n, k));
    ranks.push({ matched: j, ways, probability: p, oneIn: p > 0 ? 1 / p : null });
  }
  return { ok: true, reason: null, total, ranks };
}

/**
 * Probabilité d'obtenir au moins un succès en `trials` essais indépendants de
 * probabilité `p`. Écrit en `expm1`/`log1p` : `1 − (1 − p)^n` perd tous ses
 * chiffres quand `p` est minuscule, ce qui est précisément le cas d'usage.
 */
export function atLeastOne({ p, trials }) {
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) {
    return { ok: false, reason: 'range' };
  }
  if (!Number.isInteger(trials) || trials < 0 || trials > 1e12) {
    return { ok: false, reason: 'trials' };
  }
  if (p === 1) return { ok: true, reason: null, probability: trials === 0 ? 0 : 1, expected: trials };
  const probability = -Math.expm1(trials * Math.log1p(-p));
  return {
    ok: true, reason: null,
    probability,
    expected: p * trials,
    // Le nombre d'essais qu'il faut pour dépasser une chance sur deux : la
    // question réciproque, celle qui parle du paradoxe des anniversaires.
    trialsForHalf: p > 0 ? Math.ceil(Math.log(0.5) / Math.log1p(-p)) : null,
  };
}

/**
 * Le paradoxe des anniversaires, généralisé : probabilité qu'au moins deux
 * éléments coïncident parmi `k` tirages dans un espace de taille `n`.
 */
export function collision({ n, k }) {
  if (!Number.isInteger(n) || n <= 0 || !Number.isInteger(k) || k < 0) {
    return { ok: false, reason: 'range' };
  }
  if (k > n) return { ok: true, reason: null, probability: 1 };
  // ln P(aucune collision) = Σ ln(1 − i/n), sommé en une boucle bornée ; au
  // delà, l'approximation −k(k−1)/(2n), qui est excellente dans ce régime.
  let lnNone;
  if (k <= 100_000) {
    lnNone = 0;
    for (let i = 1; i < k; i++) lnNone += Math.log1p(-i / n);
  } else {
    lnNone = -(k * (k - 1)) / (2 * n);
  }
  // `+ 0` normalise le zéro négatif que rend `expm1(-0)` : un −0 qui remonte
  // jusqu'à l'affichage se lit « −0 », ce qui n'a aucun sens ici.
  return { ok: true, reason: null, probability: -Math.expm1(lnNone) + 0 };
}

/** Un `BigInt` écrit court : `2,43 × 10^18` quand il ne tient pas à l'écran. */
export function bigText(value, { maxDigits = 24 } = {}) {
  if (typeof value !== 'bigint') return '-';
  const s = (value < 0n ? -value : value).toString();
  if (s.length <= maxDigits) return (value < 0n ? '−' : '') + s;
  const mantissa = `${s[0]}.${s.slice(1, 4)}`;
  return `${value < 0n ? '−' : ''}${mantissa} × 10^${s.length - 1}`;
}
