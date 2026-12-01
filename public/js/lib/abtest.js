/* Significativité d'un test A/B, et l'effectif qu'il aurait fallu prévoir.

   Deux variantes, leurs effectifs et leurs conversions. Le calcul est un test
   de comparaison de deux proportions ; l'intervalle de confiance est celui de
   l'écart, pas celui de chaque taux, parce que c'est l'écart qui est en
   question.

   La partie que l'outil doit dire aussi fort que le résultat est ce que le
   résultat ne dit pas : une valeur `p` n'est pas la probabilité que la
   variante soit meilleure, et un test regardé tous les jours jusqu'à ce qu'il
   passe ne prouve rien. Ces avertissements vivent dans les catalogues de
   traduction ; ici, on rend des nombres.

   Module pur : la loi normale est calculée ici même, sans table et sans
   récursion, par des développements dont le nombre de termes est borné. */

/** Bornes de saisie : un effectif au-delà n'est plus un test A/B. */
export const MAX_COUNT = 1e9;

/** Les niveaux de confiance offerts, et le z bilatéral associé. */
export const CONFIDENCE_LEVELS = [0.9, 0.95, 0.99];

/* La fonction d'erreur, par la fonction gamma incomplète : série en deçà de
   1,5, fraction continue au-delà. Les deux convergent en une poignée de
   termes, et la boucle est bornée à 200 tours — on ne dépasse jamais 30. Une
   approximation polynomiale suffirait à trois décimales de `p`, mais pas à
   inverser proprement la loi, et c'est l'inverse qui donne les intervalles. */

const LN_GAMMA_HALF = 0.5723649429247001;      // ln Γ(1/2) = ln √π
const ITER = 200;
const TINY = 1e-300;

/** Γ(a, x) régularisée inférieure, par la série. `a` vaut toujours 1/2 ici. */
function gammaSeries(a, x) {
  let ap = a; let sum = 1 / a; let del = sum;
  for (let i = 0; i < ITER; i++) {
    ap += 1;
    del *= x / ap;
    sum += del;
    if (Math.abs(del) < Math.abs(sum) * 1e-17) break;
  }
  return sum * Math.exp(-x + a * Math.log(x) - LN_GAMMA_HALF);
}

/** Γ(a, x) régularisée supérieure, par la fraction continue de Lentz. */
function gammaContinued(a, x) {
  let b = x + 1 - a; let c = 1 / TINY; let d = 1 / b; let h = d;
  for (let i = 1; i <= ITER; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < TINY) d = TINY;
    c = b + an / c; if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-17) break;
  }
  return Math.exp(-x + a * Math.log(x) - LN_GAMMA_HALF) * h;
}

/** La fonction d'erreur, à la précision de la machine. */
export function erf(x) {
  if (!Number.isFinite(x)) return x > 0 ? 1 : -1;
  if (x === 0) return 0;
  const t = x * x;
  const p = t < 1.5 ? gammaSeries(0.5, t) : 1 - gammaContinued(0.5, t);
  return x < 0 ? -p : p;
}

/** Fonction de répartition de la loi normale centrée réduite. */
export function normalCdf(z) {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

/** Quantile de la loi normale : l'inverse de `normalCdf`, par Acklam. */
export function normalQuantile(p) {
  if (!Number.isFinite(p) || p <= 0 || p >= 1) return NaN;
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
    1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
    6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
    -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00,
    3.754408661907416e+00];
  const pLow = 0.02425; const pHigh = 1 - pLow;
  let q; let r; let x;
  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= pHigh) {
    q = p - 0.5; r = q * q;
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
      / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  // Un pas de Halley : ramène l'erreur d'Acklam (1,15 × 10⁻⁹) sous le dernier bit.
  const e = normalCdf(x) - p;
  const u = e * Math.sqrt(2 * Math.PI) * Math.exp(x * x / 2);
  return x - u / (1 + x * u / 2);
}

const validCount = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_COUNT;

/**
 * Compare deux variantes. `a` et `b` sont `{ visitors, conversions }`.
 *
 * Rend les deux taux, l'écart absolu et relatif, l'intervalle de confiance sur
 * l'écart, la statistique `z` et la valeur `p` bilatérale.
 */
export function compare({ a, b, confidence = 0.95, oneSided = false }) {
  for (const v of [a, b]) {
    if (!v || !validCount(v.visitors) || !validCount(v.conversions)) {
      return { ok: false, reason: 'counts' };
    }
    if (v.conversions > v.visitors) return { ok: false, reason: 'moreThanVisitors' };
    if (v.visitors === 0) return { ok: false, reason: 'emptyGroup' };
  }
  if (!CONFIDENCE_LEVELS.includes(confidence)) return { ok: false, reason: 'confidence' };

  const pa = a.conversions / a.visitors;
  const pb = b.conversions / b.visitors;
  const diff = pb - pa;
  const relative = pa > 0 ? diff / pa : null;

  // Le test emploie la proportion regroupée (l'hypothèse nulle est « le même
  // taux »), l'intervalle emploie les proportions séparées : ce ne sont pas
  // les mêmes questions, et les confondre est l'erreur classique.
  const pooled = (a.conversions + b.conversions) / (a.visitors + b.visitors);
  const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / a.visitors + 1 / b.visitors));
  const seDiff = Math.sqrt(pa * (1 - pa) / a.visitors + pb * (1 - pb) / b.visitors);

  const z = sePooled > 0 ? diff / sePooled : 0;
  const pValue = oneSided
    ? 1 - normalCdf(Math.abs(z))
    : 2 * (1 - normalCdf(Math.abs(z)));
  const alpha = 1 - confidence;
  const zCrit = normalQuantile(1 - (oneSided ? alpha : alpha / 2));
  const margin = zCrit * seDiff;

  return {
    ok: true,
    reason: null,
    rateA: pa,
    rateB: pb,
    diff,
    relative,
    pooled,
    standardError: seDiff,
    z,
    pValue: Math.min(1, Math.max(0, pValue)),
    confidence,
    oneSided,
    interval: { low: diff - margin, high: diff + margin, margin },
    significant: pValue < alpha,
    // La puissance atteinte : ce que le test pouvait détecter avec ces effectifs.
    observedPower: seDiff > 0
      ? 1 - normalCdf(zCrit - Math.abs(diff) / seDiff)
      : null,
  };
}

/**
 * L'effectif qu'il aurait fallu prévoir, par variante : détecter un écart
 * `mde` (en absolu) autour d'un taux de base `baseline`, avec la puissance et
 * le risque demandés.
 */
export function sampleSize({ baseline, mde, power = 0.8, confidence = 0.95, oneSided = false }) {
  if (typeof baseline !== 'number' || baseline <= 0 || baseline >= 1) return { ok: false, reason: 'baseline' };
  if (typeof mde !== 'number' || !Number.isFinite(mde) || mde === 0) return { ok: false, reason: 'mde' };
  const target = baseline + mde;
  if (target <= 0 || target >= 1) return { ok: false, reason: 'mde' };
  if (typeof power !== 'number' || power <= 0.5 || power >= 1) return { ok: false, reason: 'power' };
  if (!CONFIDENCE_LEVELS.includes(confidence)) return { ok: false, reason: 'confidence' };

  const alpha = 1 - confidence;
  const zAlpha = normalQuantile(1 - (oneSided ? alpha : alpha / 2));
  const zBeta = normalQuantile(power);
  const pBar = (baseline + target) / 2;
  const n = ((zAlpha * Math.sqrt(2 * pBar * (1 - pBar))
    + zBeta * Math.sqrt(baseline * (1 - baseline) + target * (1 - target))) ** 2)
    / (mde * mde);
  if (!Number.isFinite(n) || n <= 0) return { ok: false, reason: 'unrepresentable' };
  return {
    ok: true,
    reason: null,
    perVariant: Math.ceil(n),
    total: Math.ceil(n) * 2,
    baseline,
    target,
    mde,
    power,
    confidence,
    relativeMde: mde / baseline,
  };
}

/** Le nombre de jours qu'il faut, au trafic annoncé. Simple division, mais c'est celle qu'on oublie. */
export function durationDays(totalNeeded, visitorsPerDay) {
  if (!Number.isFinite(totalNeeded) || totalNeeded <= 0) return null;
  if (!Number.isFinite(visitorsPerDay) || visitorsPerDay <= 0) return null;
  return Math.ceil(totalNeeded / visitorsPerDay);
}
