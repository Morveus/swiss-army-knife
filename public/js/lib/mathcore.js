/* Le noyau de la famille « Maths utiles ».

   Les dix outils de la famille partagent trois besoins, et rien d'autre :
   lire un nombre saisi sans jamais l'évaluer, borner ce qui vient de
   l'extérieur, et rendre un résultat accompagné de la formule qui y mène,
   valeurs substituées. Ce module ne connaît ni le DOM ni les catalogues de
   traduction : une formule est de l'arithmétique, elle se lit pareil dans les
   deux langues, et seul le formatage des nombres change — il est passé en
   argument.

   Règles tenues ici, et par tout ce qui s'appuie dessus :
   - rien n'est évalué (`eval`, `new Function`, `setTimeout` de chaîne) ;
   - aucune récursion non bornée, aucune boucle dont le compte vienne de
     l'entrée sans borne explicite ;
   - aucun objet construit depuis une entrée par recopie de clés, donc pas de
     porte ouverte à la pollution de prototype ;
   - un refus est franc et nommé, jamais un `NaN` qui poursuit son chemin. */

/** Au-delà, ce n'est plus une grandeur mais une faute de frappe. */
export const MAX_MAGNITUDE = 1e15;

/** Longueur maximale d'une saisie numérique acceptée. */
export const MAX_INPUT_LENGTH = 24;

/** Les clés qu'on ne recopie jamais depuis une entrée. */
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/** Un objet sans prototype, pour tout ce qui est indexé par une clé d'entrée. */
export function safeMap() {
  return Object.create(null);
}

/** Pose une clé venue de l'entrée, en refusant celles qui polluent. */
export function safeSet(map, key, value) {
  const k = String(key);
  if (UNSAFE.has(k)) return map;
  map[k] = value;
  return map;
}

/**
 * Lit un nombre saisi : signe optionnel, séparateurs de milliers tolérés
 * (espace, espace insécable, apostrophe, souligné), virgule décimale acceptée
 * comme le point. Ni exposant, ni hexadécimal, ni `Infinity`, ni expression.
 * Rend `null` plutôt que `NaN` : un appelant distrait tombe alors sur un refus
 * et non sur un calcul silencieusement faux.
 */
export function parseNum(value, { max = MAX_MAGNITUDE } = {}) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && Math.abs(value) <= max ? value : null;
  }
  if (typeof value !== 'string') return null;
  if (value.length > MAX_INPUT_LENGTH) return null;
  const cleaned = value.trim().replace(/[\s  '’_]/g, '').replace(',', '.');
  if (!/^[+-]?(\d{1,15}(\.\d{1,9})?|\.\d{1,9})$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || Math.abs(n) > max) return null;
  return n;
}

/** Un nombre strictement positif, ou rien. */
export function parsePositive(value, opts) {
  const n = parseNum(value, opts);
  return n === null || n <= 0 ? null : n;
}

/** Un entier de `min` à `max` inclus, ou rien. */
export function parseCount(value, { min = 0, max = 100000 } = {}) {
  const n = parseNum(value);
  if (n === null || !Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

/** Formatage par défaut, indépendant de toute locale : c'est celui des tests. */
export function plain(n) {
  if (!Number.isFinite(n)) return '-';
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? '0' : String(r);
}

/** Arrondi à `digits` décimales, sans jamais rendre `-0`. */
export function round(n, digits = 6) {
  if (!Number.isFinite(n)) return n;
  const f = Math.pow(10, Math.max(0, Math.min(12, digits)));
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

export const toDeg = (rad) => rad * 180 / Math.PI;
export const toRad = (deg) => deg * Math.PI / 180;

/**
 * Une formule : une suite de termes recollés par un seul espace. C'est
 * l'appelant qui décide comment s'écrit un nombre ; ici on ne fait qu'ordonner
 * et recoller la ponctuation qui ne prend pas d'espace.
 */
export function build(fmt, parts) {
  return parts
    .filter((p) => p !== null && p !== undefined && p !== '')
    .map((p) => (typeof p === 'number' ? fmt(p) : String(p)))
    .join(' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\^\s+/g, '^')
    .replace(/\s+([,;])/g, '$1');
}

/** Un refus nommé. `reason` est une clé de catalogue, jamais une phrase. */
export function fail(reason, extra = {}) {
  return { ok: false, reason, value: null, formula: '', ...extra };
}

/** Un résultat fini, ou un refus explicite : jamais un `NaN` qui s'échappe. */
export function finite(value, extra, fmt, parts) {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_MAGNITUDE) return fail('unrepresentable');
  return { ok: true, reason: null, value, formula: build(fmt, parts), ...extra };
}

/** Un résultat à plusieurs valeurs : toutes doivent être finies. */
export function finiteAll(values, extra, fmt, parts) {
  for (const v of Object.values(values)) {
    if (!Number.isFinite(v) || Math.abs(v) > MAX_MAGNITUDE) return fail('unrepresentable');
  }
  return { ok: true, reason: null, ...values, formula: build(fmt, parts), ...extra };
}

/**
 * Résolution d'une équation monotone par dichotomie. Le nombre d'itérations
 * est fixé ici, jamais dérivé de l'entrée : une saisie hostile ne peut pas
 * faire tourner la page.
 */
export function bisect(f, lo, hi, { iterations = 200, tolerance = 1e-12 } = {}) {
  let a = lo;
  let b = hi;
  let fa = f(a);
  const fb = f(b);
  if (!Number.isFinite(fa) || !Number.isFinite(fb) || fa * fb > 0) return null;
  for (let i = 0; i < iterations; i++) {
    const m = (a + b) / 2;
    const fm = f(m);
    if (!Number.isFinite(fm)) return null;
    if (fm === 0 || (b - a) / 2 < tolerance) return m;
    if (fa * fm < 0) { b = m; } else { a = m; fa = fm; }
  }
  return (a + b) / 2;
}
