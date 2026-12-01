/* Chiffres romains : écriture d'un nombre, et lecture stricte dans l'autre sens.

   Tout est pur et tourne hors navigateur : pas de DOM, pas de stockage, pas de
   réseau. Ce qui est collé est réputé hostile — la taille est bornée, aucune
   boucle ne dépend de la valeur lue, et rien n'indexe un objet ordinaire depuis
   l'entrée (pollution de prototype). La lecture ne lève jamais : elle rend soit
   un nombre, soit une raison de refus.

   Deux notations cohabitent. La notation ordinaire va de 1 à 3999. La notation
   à surlignage (vinculum) surmonte un groupe d'une barre pour le multiplier par
   mille, ce qui porte l'écriture jusqu'à 3 999 999. */

/** Le trait de surlignage : une marque combinante posée sur la lettre précédente. */
export const OVERLINE = '̅';
/** Plus grand nombre que la notation ordinaire sait écrire. */
export const MAX_PLAIN = 3999;
/** Plus grand nombre que la notation à surlignage sait écrire. */
export const MAX_VINCULUM = 3999999;
/** Au-delà, l'entrée n'est plus un chiffre romain : elle est refusée sans être lue. */
export const MAX_INPUT = 64;
/** Un groupe (surligné ou non) ne dépasse jamais l'écriture de 3888, soit 15 lettres. */
export const MAX_GROUP = 15;

/* Les treize briques de l'écriture, de la plus grosse à la plus petite : c'est
   l'ordre qui rend l'algorithme glouton correct, et l'écriture unique. */
export const PAIRS = Object.freeze([
  [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
  [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
].map((p) => Object.freeze(p)));

/* Une Map, jamais un objet littéral : une lettre venue d'un collage ne doit pas
   pouvoir tomber sur `constructor` ou `__proto__`. */
const VALUE = new Map([['I', 1], ['V', 5], ['X', 10], ['L', 50], ['C', 100], ['D', 500], ['M', 1000]]);
/** Les lettres qui se répètent (jusqu'à trois fois) ; V, L et D ne se répètent pas. */
const REPEATABLE = new Set(['I', 'X', 'C', 'M']);
/** Les six seules soustractions admises. */
export const SUBTRACTIVE = Object.freeze(['IV', 'IX', 'XL', 'XC', 'CD', 'CM']);
const SUBTRACTIVE_SET = new Set(SUBTRACTIVE);

/** Pose le trait sur chaque lettre d'un groupe : « V » devient « V̅ ». */
export const bar = (text) => [...String(text)].map((ch) => ch + OVERLINE).join('');

/** Retire les traits d'un texte, pour comparer ou afficher la forme nue. */
export const unbar = (text) => String(text).split(OVERLINE).join('');

/** Écriture ordinaire d'un entier de 0 à 3999 ; 0 s'écrit par l'absence de signe. */
function basic(n) {
  let rest = n;
  let out = '';
  for (const [value, symbol] of PAIRS) {
    while (rest >= value) { out += symbol; rest -= value; }
  }
  return out;
}

/** Décomposition gloutonne d'un entier de 0 à 3999 en briques successives. */
function basicParts(n, scale) {
  let rest = n;
  const parts = [];
  for (const [value, symbol] of PAIRS) {
    while (rest >= value) {
      parts.push({ symbol: scale === 1000 ? bar(symbol) : symbol, value: value * scale, scale });
      rest -= value;
    }
  }
  return parts;
}

/**
 * Décomposition d'un nombre en briques romaines, la grande d'abord.
 * Rend un tableau vide pour ce qui sort des bornes : la validation revient à
 * `toRoman`, qui dit pourquoi.
 */
export function decompose(n, { vinculum = false } = {}) {
  const value = Number(n);
  if (!Number.isSafeInteger(value) || value < 1) return [];
  const max = vinculum ? MAX_VINCULUM : MAX_PLAIN;
  if (value > max) return [];
  const thousands = vinculum ? Math.floor(value / 1000) : 0;
  const rest = value - thousands * 1000;
  return [...basicParts(thousands, 1000), ...basicParts(rest, 1)];
}

/**
 * Écriture d'un nombre en chiffres romains.
 * Rend `{ ok: true, value, text, plain, parts, vinculum }`, ou `{ ok: false,
 * reason, ... }` — jamais d'exception, pas même sur `NaN` ou `1e999`.
 */
export function toRoman(n, { vinculum = false } = {}) {
  // `Number('')` vaut zéro : une entrée vide doit donc être écartée avant la
  // conversion, sans quoi elle passerait pour le nombre zéro.
  const raw = typeof n === 'number' ? n : String(n ?? '').trim();
  if (raw === '') return { ok: false, reason: 'notInteger' };
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return { ok: false, reason: 'notInteger' };
  if (!Number.isSafeInteger(value)) return { ok: false, reason: 'tooLarge', max: MAX_VINCULUM };
  if (value < 1) return { ok: false, reason: 'tooSmall' };
  const max = vinculum ? MAX_VINCULUM : MAX_PLAIN;
  if (value > max) return { ok: false, reason: vinculum ? 'tooLarge' : 'needVinculum', max };

  const thousands = vinculum ? Math.floor(value / 1000) : 0;
  const rest = value - thousands * 1000;
  const text = (thousands ? bar(basic(thousands)) : '') + basic(rest);
  return {
    ok: true,
    value,
    text,
    plain: unbar(text),
    parts: decompose(value, { vinculum }),
    vinculum: thousands > 0,
  };
}

/* --------------------------------- Lecture -------------------------------- */

/** Découpe l'entrée en cellules « lettre + trait éventuel ». Ne boucle qu'une fois. */
function cells(src) {
  const out = [];
  for (const ch of src) {
    if (ch === OVERLINE) {
      const last = out[out.length - 1];
      if (!last || last.bar) return { error: { reason: 'strayOverline' } };
      last.bar = true;
      continue;
    }
    const base = VALUE.get(ch);
    if (base === undefined) return { error: { reason: 'charset', char: ch } };
    out.push({ symbol: ch, base, bar: false });
  }
  return { list: out };
}

/**
 * Contrôle d'un groupe homogène (tout surligné, ou pas du tout) et sa valeur.
 * Les refus sont donnés dans l'ordre où ils se remarquent à la lecture :
 * répétition, puis soustraction interdite.
 */
function checkGroup(symbols) {
  if (symbols.length > MAX_GROUP) return { error: { reason: 'tooLong', max: MAX_GROUP } };

  let run = 1;
  const seen = new Map();
  for (let i = 0; i < symbols.length; i += 1) {
    const symbol = symbols[i];
    seen.set(symbol, (seen.get(symbol) || 0) + 1);
    if (i > 0 && symbol === symbols[i - 1]) run += 1; else run = 1;
    if (REPEATABLE.has(symbol)) {
      if (run > 3) return { error: { reason: 'repeat', symbol, n: run } };
    } else if (seen.get(symbol) > 1) {
      return { error: { reason: 'single', symbol } };
    }
  }

  let total = 0;
  for (let i = 0; i < symbols.length; i += 1) {
    const here = VALUE.get(symbols[i]);
    const next = i + 1 < symbols.length ? VALUE.get(symbols[i + 1]) : 0;
    if (here < next) {
      const pair = symbols[i] + symbols[i + 1];
      if (!SUBTRACTIVE_SET.has(pair)) return { error: { reason: 'subtract', pair } };
      total -= here;
    } else {
      total += here;
    }
  }
  return { value: total };
}

/**
 * Lecture stricte d'un chiffre romain.
 * Rend `{ ok: true, value, canonical, parts, vinculum, input }`, ou
 * `{ ok: false, reason, ... }` avec de quoi expliquer le refus. Les formes non
 * canoniques (IIII, VV, IL, IXI) sont refusées, et la forme juste est proposée.
 */
export function fromRoman(text) {
  const raw = String(text ?? '').normalize('NFC').trim();
  if (!raw) return { ok: false, reason: 'empty', input: '' };
  if (raw.length > MAX_INPUT) return { ok: false, reason: 'tooLong', max: MAX_INPUT, input: raw.slice(0, MAX_INPUT) };

  const input = raw.toUpperCase();
  const parsed = cells(input);
  if (parsed.error) return { ok: false, ...parsed.error, input };

  const list = parsed.list;
  const firstPlain = list.findIndex((c) => !c.bar);
  if (firstPlain !== -1 && list.slice(firstPlain).some((c) => c.bar)) {
    return { ok: false, reason: 'vinculumOrder', input };
  }
  const barred = firstPlain === -1 ? list : list.slice(0, firstPlain);
  const plain = firstPlain === -1 ? [] : list.slice(firstPlain);

  const high = checkGroup(barred.map((c) => c.symbol));
  if (high.error) return { ok: false, ...high.error, input, group: 'vinculum' };
  const low = checkGroup(plain.map((c) => c.symbol));
  if (low.error) return { ok: false, ...low.error, input, group: 'plain' };

  const value = high.value * 1000 + low.value;
  if (!Number.isSafeInteger(value) || value < 1) return { ok: false, reason: 'empty', input };

  const vinculum = barred.length > 0;
  const written = toRoman(value, { vinculum });
  // Le dernier filet : toute forme qui vaut le bon nombre sans s'écrire comme
  // lui (IXI, VIV, MDCCCCX) tombe ici, avec la forme juste en réponse.
  if (!written.ok || written.text !== input) {
    return { ok: false, reason: 'canonical', input, value, canonical: written.ok ? written.text : '' };
  }
  return { ok: true, value, canonical: written.text, parts: written.parts, vinculum, input };
}
