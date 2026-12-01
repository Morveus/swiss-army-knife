/* Théorème de Bayes, posé comme la question qu'on se pose vraiment : le test
   est positif, quelle est la probabilité d'être réellement concerné.

   Le calcul tient en une ligne. Ce qui compte est la restitution : le nombre
   seul ne convainc personne, y compris ceux qui connaissent la formule. D'où
   le tableau de contingence sur une population de référence, qui est la même
   information dite en fréquences naturelles — « sur 10 000 personnes
   testées » — et qui, elle, se comprend.

   Aucune donnée ne sort d'ici : le module est pur, il ne connaît ni le DOM ni
   les catalogues de traduction. */

/** Population de référence par défaut du tableau de contingence. */
export const DEFAULT_POPULATION = 10_000;

/** Bornes de la population affichée. */
export const MIN_POPULATION = 100;
export const MAX_POPULATION = 100_000_000;

/**
 * Trois situations qui montrent, chacune à leur façon, pourquoi le résultat
 * surprend. Les valeurs sont des probabilités, pas des pourcentages.
 */
export const PRESETS = [
  { id: 'rareScreening', prevalence: 0.001, sensitivity: 0.99, specificity: 0.99 },
  { id: 'securityAlarm', prevalence: 0.0001, sensitivity: 0.95, specificity: 0.98 },
  { id: 'fraudDetection', prevalence: 0.02, sensitivity: 0.9, specificity: 0.95 },
];

const isProb = (p) => typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1;

/**
 * Rend les quatre valeurs prédictives et le tableau de contingence.
 *
 * `prevalence` : la proportion réellement concernée dans la population testée.
 * `sensitivity` : la probabilité qu'un test soit positif chez un concerné.
 * `specificity` : la probabilité qu'un test soit négatif chez un non-concerné.
 */
export function bayes({ prevalence, sensitivity, specificity, population = DEFAULT_POPULATION }) {
  if (![prevalence, sensitivity, specificity].every(isProb)) {
    return { ok: false, reason: 'range' };
  }
  const n = Number.isFinite(population)
    ? Math.min(MAX_POPULATION, Math.max(MIN_POPULATION, Math.round(population)))
    : DEFAULT_POPULATION;

  const falsePositiveRate = 1 - specificity;    // α : positif alors que non concerné
  const falseNegativeRate = 1 - sensitivity;    // β : négatif alors que concerné

  const pPos = prevalence * sensitivity + (1 - prevalence) * falsePositiveRate;
  const pNeg = 1 - pPos;

  const ppv = pPos > 0 ? prevalence * sensitivity / pPos : null;
  const npv = pNeg > 0 ? (1 - prevalence) * specificity / pNeg : null;

  // Le tableau se calcule sur la population, pas sur les probabilités : ce
  // sont les effectifs qui rendent le résultat lisible.
  const affected = prevalence * n;
  const truePositives = affected * sensitivity;
  const falseNegatives = affected * falseNegativeRate;
  const unaffected = n - affected;
  const falsePositives = unaffected * falsePositiveRate;
  const trueNegatives = unaffected * specificity;

  const ratio = (a, b) => (b > 0 ? a / b : null);

  return {
    ok: true,
    reason: null,
    prevalence,
    sensitivity,
    specificity,
    falsePositiveRate,
    falseNegativeRate,
    positiveRate: pPos,
    negativeRate: pNeg,
    ppv,
    npv,
    population: n,
    table: {
      truePositives,
      falsePositives,
      falseNegatives,
      trueNegatives,
      positives: truePositives + falsePositives,
      negatives: trueNegatives + falseNegatives,
      affected,
      unaffected,
    },
    // « Un positif sur combien est un vrai positif » : la même chose, dite
    // dans l'unité où le résultat cesse de surprendre.
    oneIn: ratio(truePositives + falsePositives, truePositives),
    likelihoodRatioPositive: falsePositiveRate > 0 ? sensitivity / falsePositiveRate : null,
    likelihoodRatioNegative: specificity > 0 ? falseNegativeRate / specificity : null,
  };
}

/** La formule de Bayes, écrite avec les nombres réellement employés. */
export function bayesFormula(r, fmt = (n) => String(n)) {
  if (!r.ok || r.ppv === null) return '';
  const num = `${fmt(r.prevalence)} × ${fmt(r.sensitivity)}`;
  const den = `${fmt(r.prevalence)} × ${fmt(r.sensitivity)} + ${fmt(1 - r.prevalence)} × ${fmt(r.falsePositiveRate)}`;
  return `(${num}) ÷ (${den}) = ${fmt(r.ppv)}`;
}

/**
 * Découpe la population en cases pour la visualisation en fréquences
 * naturelles : une grille de `cells` pastilles, chacune valant plusieurs
 * personnes, réparties dans les quatre catégories. Les arrondis sont
 * rattrapés sur la catégorie la plus nombreuse, pour que le total tombe juste.
 */
export function naturalFrequencies(r, cells = 400) {
  if (!r.ok) return [];
  const total = Math.max(1, Math.min(2500, Math.trunc(cells)));
  const keys = ['truePositives', 'falsePositives', 'falseNegatives', 'trueNegatives'];
  const shares = keys.map((k) => r.table[k] / r.population);
  const counts = shares.map((s) => Math.floor(s * total));
  let rest = total - counts.reduce((a, b) => a + b, 0);
  // On distribue le reste sur les plus grosses parts fractionnaires.
  const order = shares
    .map((s, i) => ({ i, frac: s * total - Math.floor(s * total) }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; rest > 0 && k < order.length * 4; k++, rest--) counts[order[k % order.length].i]++;
  return keys.map((key, i) => ({ key, count: counts[i] }));
}
