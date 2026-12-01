/* Lecture d'un nombre saisi, commune à la famille « Maths utiles ».

   `lib/percentage.js` a le sien, plus étroit : ni exposant, ni très petits
   nombres. Une prévalence de 1 pour 100 000 et une incertitude de 1e-9 sont
   des saisies légitimes ici, d'où ce module.

   Rien n'est évalué : la chaîne est reconnue par une expression régulière
   ancrée, puis convertie par `Number`. Pas de `eval`, pas de `new Function`,
   aucune boucle dont le nombre d'itérations vienne de l'entrée. */

/** Longueur maximale d'une saisie acceptée : au-delà, refus franc. */
export const MAX_INPUT_LENGTH = 32;

/** Au-delà, ce n'est plus une mesure mais une faute de frappe. */
export const MAX_MAGNITUDE = 1e21;

// Signe, chiffres, séparateur décimal, exposant. Les quantificateurs sont tous
// bornés : aucune chance de reculade exponentielle sur une entrée hostile.
const NUMBER_RE = /^[+-]?(\d{1,21}(\.\d{1,15})?|\.\d{1,15})([eE][+-]?\d{1,3})?$/;

/**
 * Lit un nombre : espaces et séparateurs de milliers tolérés, virgule
 * décimale acceptée, notation scientifique acceptée. Rend `null` plutôt que
 * `NaN`, pour qu'un appelant distrait tombe sur une erreur franche et non sur
 * un calcul silencieusement faux.
 */
export function parseNum(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && Math.abs(value) <= MAX_MAGNITUDE ? value : null;
  }
  if (typeof value !== 'string') return null;
  if (value.length > MAX_INPUT_LENGTH) return null;
  const cleaned = value.trim().replace(/[\s  '_]/g, '').replace(',', '.');
  if (cleaned === '' || !NUMBER_RE.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || Math.abs(n) > MAX_MAGNITUDE) return null;
  return n;
}

/** Un entier borné, ou `null`. */
export function parseInt_(value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = parseNum(value);
  if (n === null || !Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

/** Un nombre strictement positif, ou `null`. */
export function parsePositive(value) {
  const n = parseNum(value);
  return n === null || n <= 0 ? null : n;
}

/** Une proportion : 0 ≤ p ≤ 1. Accepte aussi « 12 % » via `percent`. */
export function parseProbability(value, { percent = false } = {}) {
  const n = parseNum(value);
  if (n === null) return null;
  const p = percent ? n / 100 : n;
  return p < 0 || p > 1 ? null : p;
}

/**
 * Découpe une liste saisie (virgules, espaces, retours à la ligne) en jetons.
 * La taille est bornée en amont du découpage : une entrée hostile ne fabrique
 * pas un tableau de dix millions d'éléments.
 */
export function splitList(text, { maxLength = 4096, maxItems = 200 } = {}) {
  if (typeof text !== 'string') return [];
  const source = text.length > maxLength ? text.slice(0, maxLength) : text;
  const parts = source.split(/[\s,;]+/);
  const out = [];
  for (const p of parts) {
    if (p === '') continue;
    out.push(p);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** Formatage neutre, indépendant de toute locale : c'est celui des tests. */
export function plain(n, digits = 6) {
  if (!Number.isFinite(n)) return '-';
  if (n !== 0 && (Math.abs(n) < 1e-6 || Math.abs(n) >= 1e15)) return n.toExponential(Math.min(digits, 15));
  const rounded = Number(n.toFixed(Math.min(digits, 15)));
  return String(rounded);
}
