/* Pourcentages : toutes les formes du même calcul, et la formule qui va avec.

   L'intérêt de l'outil est autant pédagogique que pratique, donc chaque
   fonction rend deux choses : le résultat numérique, et la formule qui y mène,
   écrite avec les nombres réellement employés. Le module ne connaît ni le DOM
   ni les catalogues de traduction : la formule est de l'arithmétique, elle se
   lit pareil dans les deux langues, seul le formatage des nombres change et il
   est passé en argument.

   Rien n'est évalué : ce qui est saisi est analysé comme un nombre par
   `parseNumber`, jamais exécuté. Aucune récursion, aucune boucle dont le
   nombre d'itérations vienne de l'entrée, aucun objet recopié depuis une
   source hostile. */

/** Au-delà, ce n'est plus un montant mais une faute de frappe. */
export const MAX_MAGNITUDE = 1e15;

/** Longueur maximale d'une saisie acceptée : au-delà, refus franc. */
export const MAX_INPUT_LENGTH = 24;

/** Borne du nombre de périodes d'un calcul d'intérêts composés. */
export const MAX_PERIODS = 10000;

/** Les deux sens d'une variation, et les deux sens de la TVA. */
export const DIRECTIONS = ['increase', 'decrease'];
export const VAT_MODES = ['add', 'remove'];

/**
 * Lit un nombre saisi : signe optionnel, séparateurs de milliers tolérés,
 * virgule décimale acceptée. Ni exposant, ni hexadécimal, ni `Infinity`.
 * Rend `null` plutôt que `NaN` — un appelant qui oublie de tester tombe alors
 * sur une erreur franche et non sur un calcul silencieusement faux.
 */
export function parseNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && Math.abs(value) <= MAX_MAGNITUDE ? value : null;
  }
  if (typeof value !== 'string') return null;
  if (value.length > MAX_INPUT_LENGTH) return null;
  const cleaned = value.trim().replace(/[\s  '_]/g, '').replace(',', '.');
  if (!/^[+-]?(\d{1,15}(\.\d{1,6})?|\.\d{1,6})$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || Math.abs(n) > MAX_MAGNITUDE) return null;
  return n;
}

/** Un entier positif borné : le nombre de périodes, et rien d'autre. */
export function parsePeriods(value) {
  const n = parseNumber(value);
  if (n === null || !Number.isInteger(n) || n < 0 || n > MAX_PERIODS) return null;
  return n;
}

/** Formatage par défaut, indépendant de toute locale : c'est celui des tests. */
export function plain(n) {
  if (!Number.isFinite(n)) return '-';
  return String(Math.round(n * 1e6) / 1e6);
}

// Une formule est une suite de termes recollés par un seul espace : c'est
// l'appelant qui décide comment s'écrit un nombre, ici on ne fait qu'ordonner.
const build = (fmt, parts) => parts
  .map((p) => (typeof p === 'number' ? fmt(p) : p))
  .join(' ')
  .replace(/\(\s+/g, '(')       // une parenthèse ouvrante colle à son terme
  .replace(/\s+\)/g, ')')
  .replace(/\^\s+/g, '^');      // et un exposant à sa base

const fail = (reason) => ({ ok: false, reason, value: null, formula: '' });

/** Un résultat fini, ou un refus explicite : jamais un `NaN` qui s'échappe. */
const finite = (value, extra, fmt, parts) => {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_MAGNITUDE) return fail('unrepresentable');
  return { ok: true, reason: null, value, formula: build(fmt, parts), ...extra };
};

/* --------------------------- Les trois de base --------------------------- */

/** `percent` % de `value`. */
export function percentOf({ percent, value }, fmt = plain) {
  if (percent === null || value === null) return fail('missing');
  const result = value * percent / 100;
  return finite(result, {}, fmt, [percent, '% ×', value, '=', result]);
}

/** `part` représente `percent` % de quoi ? */
export function valueFromPercent({ part, percent }, fmt = plain) {
  if (part === null || percent === null) return fail('missing');
  if (percent === 0) return fail('zeroPercent');
  const result = part * 100 / percent;
  return finite(result, {}, fmt, [part, '×', 100, '÷', percent, '=', result]);
}

/** Quelle part `part` représente-t-il de `whole` ? */
export function shareOf({ part, whole }, fmt = plain) {
  if (part === null || whole === null) return fail('missing');
  if (whole === 0) return fail('zeroWhole');
  const result = part / whole * 100;
  return finite(result, {}, fmt, [part, '÷', whole, '× 100 =', result, '%']);
}

/* ------------------------------ Variations ------------------------------ */

/** Variation relative de `from` vers `to`, en pourcentage signé. */
export function change({ from, to }, fmt = plain) {
  if (from === null || to === null) return fail('missing');
  if (from === 0) return fail('zeroFrom');
  const delta = to - from;
  const percent = delta / Math.abs(from) * 100;
  return finite(percent, { delta }, fmt, ['(', to, '−', from, ') ÷', Math.abs(from), '× 100 =', percent, '%']);
}

/** `value` augmentée ou diminuée de `percent` %. */
export function applyChange({ value, percent, direction }, fmt = plain) {
  if (value === null || percent === null) return fail('missing');
  const down = direction === 'decrease';
  const factor = 1 + (down ? -1 : 1) * percent / 100;
  const result = value * factor;
  return finite(result, { delta: result - value, factor }, fmt,
    [value, '× (1', down ? '−' : '+', percent, '÷ 100) =', result]);
}

/** La valeur d'origine, quand on ne connaît que celle d'après la variation. */
export function originalBefore({ final, percent, direction }, fmt = plain) {
  if (final === null || percent === null) return fail('missing');
  const down = direction === 'decrease';
  const factor = 1 + (down ? -1 : 1) * percent / 100;
  if (factor === 0) return fail('zeroFactor');
  const result = final / factor;
  return finite(result, { delta: final - result, factor }, fmt,
    [final, '÷ (1', down ? '−' : '+', percent, '÷ 100) =', result]);
}

/* --------------------------------- TVA --------------------------------- */

/**
 * Ajout ou retrait de TVA au taux `rate`. `mode: 'add'` part d'un montant hors
 * taxes, `mode: 'remove'` part d'un montant toutes taxes comprises. Le
 * résultat porte toujours les trois nombres du triangle : net, taxe, brut.
 */
export function vat({ amount, rate, mode }, fmt = plain) {
  if (amount === null || rate === null) return fail('missing');
  const factor = 1 + rate / 100;
  if (factor === 0) return fail('zeroFactor');
  if (mode === 'remove') {
    const net = amount / factor;
    return finite(net, { net, gross: amount, tax: amount - net }, fmt,
      [amount, '÷ (1 +', rate, '÷ 100) =', net]);
  }
  const gross = amount * factor;
  return finite(gross, { net: amount, gross, tax: gross - amount }, fmt,
    [amount, '× (1 +', rate, '÷ 100) =', gross]);
}

/* --------------------------- Intérêts composés --------------------------- */

/**
 * Intérêts composés : `principal` placé `periods` périodes au taux `rate` %
 * par période. `Math.pow` plutôt qu'une boucle : le nombre d'itérations ne
 * doit rien devoir à l'entrée.
 */
export function compound({ principal, rate, periods }, fmt = plain) {
  if (principal === null || rate === null || periods === null) return fail('missing');
  if (!Number.isInteger(periods) || periods < 0 || periods > MAX_PERIODS) return fail('periods');
  const factor = 1 + rate / 100;
  if (factor < 0) return fail('unrepresentable');
  const final = principal * Math.pow(factor, periods);
  return finite(final, { interest: final - principal, factor }, fmt,
    [principal, '× (1 +', rate, '÷ 100)^', periods, '=', final]);
}
