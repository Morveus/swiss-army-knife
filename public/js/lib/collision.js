/* Probabilité de collision : le paradoxe des anniversaires, appliqué à ce que
   fait réellement le reste du couteau suisse.

   La question n'est pas scolaire : elle se pose dès qu'on tronque un hash, dès
   qu'on choisit une longueur d'identifiant court, dès qu'on se demande si un
   UUID v4 peut se répéter. Et elle se pose surtout dans l'autre sens : combien
   d'éléments peut-on tirer avant d'atteindre une probabilité de collision
   qu'on accepte.

   Arithmétique, et c'est tout le sujet. L'écriture naïve `1 − Π(1 − k/N)`
   répond zéro dès que la probabilité descend sous 1e−16, ce qui est
   exactement le régime intéressant, et `2^128` déborde le double avant même
   qu'on ait commencé. Tout se fait donc :

   - sur `logN = ln N`, jamais sur `N`, ce qui laisse passer 2^4096 ;
   - avec `expm1` et `log1p`, qui gardent leurs chiffres significatifs près de
     zéro là où `exp(x) − 1` les perd tous ;
   - en somme exacte des logarithmes tant que le nombre de tirages reste
     modeste, en développement asymptotique au-delà — la boucle n'est jamais
     longue de ce que vaut l'entrée. */

import { fail, plain, build } from './mathcore.js';

const LN2 = Math.LN2;

/** Au-delà, la somme exacte coûterait trop cher : on passe à l'asymptotique. */
export const EXACT_LIMIT = 200000;

/** Bornes de saisie : un espace de 2^4096 est déjà généreux. */
export const MAX_BITS = 4096;
export const MAX_DRAWS = 1e15;

/**
 * Préréglages : les espaces qu'on rencontre vraiment.
 * `bits` quand l'espace est une puissance de deux, `count` sinon. Les libellés
 * vivent dans les catalogues de traduction.
 */
export const PRESETS = [
  { id: 'uuid4', bits: 122 },
  { id: 'shortId8', count: Math.pow(62, 8) },
  { id: 'hash32', bits: 32 },
  { id: 'hash64', bits: 64 },
  { id: 'hash128', bits: 128 },
  { id: 'birthday', count: 365 },
];

/**
 * `ln N` à partir d'un nombre de bits ou d'un nombre de valeurs.
 * C'est la seule représentation de l'espace qui circule ensuite.
 */
export function spaceLog({ bits = null, count = null }) {
  if (bits !== null && bits !== undefined) {
    if (!Number.isFinite(bits) || bits <= 0 || bits > MAX_BITS) return null;
    return bits * LN2;
  }
  if (count !== null && count !== undefined) {
    if (!Number.isFinite(count) || count < 2) return null;
    return Math.log(count);
  }
  return null;
}

/** L'espace en bits, pour l'affichage : `ln N / ln 2`. */
export const logToBits = (logN) => logN / LN2;

/**
 * Probabilité d'au moins une collision sur `draws` tirages uniformes dans un
 * espace de `ln N = logN`.
 *
 * Rend aussi `lnQ`, le logarithme de la probabilité de n'avoir *aucune*
 * collision : quand `p` descend sous 1e−300, c'est `lnQ` qui porte encore de
 * l'information, et `p` seul n'en porterait plus.
 */
export function collisionProbability({ logN, draws }, fmt = plain) {
  if (!Number.isFinite(logN) || logN <= 0) return fail('space');
  if (!Number.isFinite(draws) || draws < 1 || draws > MAX_DRAWS) return fail('draws');
  if (!Number.isInteger(draws)) return fail('draws');

  const bits = logToBits(logN);

  // Principe des tiroirs : plus de tirages que de valeurs, la collision est
  // certaine. Le test se fait en logarithmes, pour ne pas former `N`.
  if (Math.log(draws) > logN) {
    return { ok: true, reason: null, p: 1, lnQ: -Infinity, certain: true, bits, draws, formula: build(fmt, ['n >', 'N', '⇒ p = 1']) };
  }

  if (draws < 2) {
    return { ok: true, reason: null, p: 0, lnQ: 0, certain: false, bits, draws, formula: build(fmt, ['n =', 1, '⇒ p = 0']) };
  }

  let lnQ;
  let method;
  if (draws <= EXACT_LIMIT && logN < 700) {
    // Somme exacte : `log1p` garde tous ses chiffres quand `k/N` est minuscule.
    const N = Math.exp(logN);
    let sum = 0;
    for (let k = 1; k < draws; k++) sum += Math.log1p(-k / N);
    lnQ = sum;
    method = 'exact';
  } else {
    // Développement de `Σ ln(1 − k/N)` : le terme dominant, puis la correction
    // d'ordre deux. Les deux sont formés en logarithmes pour ne jamais tenir
    // `n²` ni `N` dans un double.
    const lnN = Math.log(draws);
    const lnNm1 = Math.log(draws - 1);
    const first = Math.exp(lnN + lnNm1 - LN2 - logN);
    const second = Math.exp(lnN + lnNm1 + Math.log(2 * draws - 1) - Math.log(12) - 2 * logN);
    lnQ = -(first + second);
    method = 'asymptotic';
  }

  const p = -Math.expm1(lnQ);
  if (!Number.isFinite(p)) return fail('unrepresentable');

  return {
    ok: true,
    reason: null,
    p,
    lnQ,
    certain: false,
    bits,
    draws,
    method,
    formula: build(fmt, ['p = 1 − exp(Σ ln(1 − k/N)) , n =', draws, ', N = 2^', bits]),
  };
}

/**
 * La question inverse, celle qu'on se pose vraiment : combien d'éléments
 * peut-on tirer avant d'atteindre la probabilité de collision `p`.
 *
 * Résolution de `n(n − 1) / 2N = −ln(1 − p)`, formée en logarithmes :
 * `n ≈ ½ + √(¼ + 2N·L)` avec `L = −ln(1 − p)` calculé par `log1p`, qui garde
 * sa précision pour un `p` de l'ordre de 1e−30.
 */
export function drawsForProbability({ logN, p }, fmt = plain) {
  if (!Number.isFinite(logN) || logN <= 0) return fail('space');
  if (!Number.isFinite(p) || p <= 0 || p >= 1) return fail('probability');

  const L = -Math.log1p(-p);
  const lnTerm = LN2 + logN + Math.log(L);      // ln(2 N L)
  const root = Math.exp(lnTerm / 2);            // √(2 N L)
  // Le ¼ ne pèse que pour les tout petits espaces ; on l'ajoute quand la somme
  // reste représentable, on l'ignore sinon — il est alors très en dessous du
  // dernier chiffre significatif.
  const draws = Number.isFinite(root * root)
    ? 0.5 + Math.sqrt(0.25 + root * root)
    : 0.5 + root;

  if (!Number.isFinite(draws)) return fail('unrepresentable');

  return {
    ok: true,
    reason: null,
    draws,
    rounded: draws > Number.MAX_SAFE_INTEGER ? draws : Math.ceil(draws),
    bits: logToBits(logN),
    logDraws: Math.log(draws),
    formula: build(fmt, ['n ≈ ½ + √(¼ + 2N × −ln(1 −', p, ')) =', draws]),
  };
}
