/* Comparateur de prix à l'unité.

   Plusieurs formats d'un même produit, dans des unités qui ne se
   correspondent pas, et des remises — « deuxième à moitié prix », « trois pour
   deux » — qui sont précisément ce qui rend la comparaison mentale impossible
   en rayon. Le module ramène tout au prix de l'unité commune, classe, et dit
   l'écart avec le meilleur.

   Contrainte : l'outil s'emploie debout dans un magasin, en trois saisies.
   Le module s'en tient donc à ce qui est strictement nécessaire, et une
   entrée incomplète est ignorée plutôt que refusée — on ne bloque pas
   quelqu'un qui n'a pas fini de taper.

   Aucun objet n'est construit depuis une entrée sans liste blanche : ce qui
   sort du `localStorage` est relu clé par clé, jamais recopié. */

/** Les familles d'unités, et le facteur vers l'unité de base de la famille. */
export const UNITS = {
  g: { family: 'mass', factor: 1 },
  kg: { family: 'mass', factor: 1000 },
  ml: { family: 'volume', factor: 1 },
  cl: { family: 'volume', factor: 10 },
  l: { family: 'volume', factor: 1000 },
  u: { family: 'count', factor: 1 },
};

/** L'unité d'affichage de chaque famille, et le multiple qui parle. */
export const FAMILIES = {
  mass: { base: 'g', display: 'kg', displayFactor: 1000 },
  volume: { base: 'ml', display: 'l', displayFactor: 1000 },
  count: { base: 'u', display: 'u', displayFactor: 1 },
};

/** Les remises que le module sait défaire. */
export const DEALS = ['none', 'secondHalf', 'threeForTwo', 'twoForOne', 'percent'];

/** Bornes : au-delà, ce n'est plus un rayon de magasin. */
export const MAX_ITEMS = 24;
export const MAX_PRICE = 1e6;
export const MAX_QUANTITY = 1e6;
export const MAX_PACK = 1000;

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/**
 * Ce que coûte réellement le lot promotionnel, et pour quelle quantité.
 *
 * `secondHalf` : deux articles, le second à moitié prix.
 * `threeForTwo` : trois articles pour le prix de deux.
 * `twoForOne` : deux pour le prix d'un.
 * `percent` : `dealValue` % de remise immédiate.
 */
export function applyDeal({ price, pack, deal, dealValue }) {
  const p = num(price);
  if (p === null || p < 0) return null;
  const units = num(pack) ?? 1;
  switch (deal) {
    case 'secondHalf': return { price: p * 1.5, units: units * 2, saved: p * 0.5 };
    case 'threeForTwo': return { price: p * 2, units: units * 3, saved: p };
    case 'twoForOne': return { price: p, units: units * 2, saved: p };
    case 'percent': {
      const v = num(dealValue);
      if (v === null || v < 0 || v >= 100) return { price: p, units, saved: 0 };
      return { price: p * (1 - v / 100), units, saved: p * v / 100 };
    }
    default: return { price: p, units, saved: 0 };
  }
}

/**
 * Normalise une saisie. Rend `null` quand elle est incomplète — c'est le cas
 * normal pendant la frappe, pas une erreur.
 */
export function normalize(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const unit = Object.prototype.hasOwnProperty.call(UNITS, entry.unit) ? entry.unit : null;
  if (!unit) return null;
  const price = num(entry.price);
  const quantity = num(entry.quantity);
  if (price === null || quantity === null) return null;
  if (price <= 0 || price > MAX_PRICE) return null;
  if (quantity <= 0 || quantity > MAX_QUANTITY) return null;
  const pack = Math.min(MAX_PACK, Math.max(1, Math.round(num(entry.pack) ?? 1)));
  const deal = DEALS.includes(entry.deal) ? entry.deal : 'none';

  const applied = applyDeal({ price, pack, deal, dealValue: entry.dealValue });
  if (!applied) return null;

  const { family, factor } = UNITS[unit];
  // La quantité annoncée est celle d'un article ; la remise en donne plusieurs.
  const baseQuantity = quantity * factor * applied.units;
  if (baseQuantity <= 0) return null;

  return {
    label: typeof entry.label === 'string' ? entry.label.slice(0, 60) : '',
    unit,
    family,
    price,
    quantity,
    pack,
    deal,
    dealValue: num(entry.dealValue),
    paid: applied.price,
    saved: applied.saved,
    unitsTaken: applied.units,
    baseQuantity,
    unitPrice: applied.price / baseQuantity,
  };
}

/**
 * Classe les formats du moins cher au plus cher.
 *
 * Les familles d'unités ne se comparent pas entre elles : mélanger des
 * grammes et des millilitres n'a pas de sens, et l'outil le dit plutôt que de
 * rendre un classement faux. Le classement porte donc sur la famille la plus
 * représentée, et les autres lignes sont marquées `mismatched`.
 */
export function comparePrices(entries) {
  if (!Array.isArray(entries)) return { ok: false, reason: 'input', rows: [] };
  const items = entries.slice(0, MAX_ITEMS).map(normalize).filter(Boolean);
  if (items.length === 0) return { ok: false, reason: 'empty', rows: [] };

  const tally = new Map();
  for (const it of items) tally.set(it.family, (tally.get(it.family) ?? 0) + 1);
  const family = [...tally.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
  const mixed = tally.size > 1;

  const comparable = items.filter((it) => it.family === family);
  const best = Math.min(...comparable.map((it) => it.unitPrice));
  const { display, displayFactor } = FAMILIES[family];

  const rows = items
    .map((it, index) => ({
      ...it,
      index,
      mismatched: it.family !== family,
      displayUnit: display,
      displayPrice: it.unitPrice * displayFactor,
      // L'écart avec le meilleur, en pourcentage : « 23 % plus cher ».
      excess: it.family === family && best > 0 ? it.unitPrice / best - 1 : null,
      isBest: it.family === family && it.unitPrice === best,
    }))
    .sort((a, b) => {
      if (a.mismatched !== b.mismatched) return a.mismatched ? 1 : -1;
      return a.unitPrice - b.unitPrice;
    });

  return {
    ok: true,
    reason: null,
    family,
    displayUnit: display,
    mixed,
    rows,
    best: rows.find((r) => r.isBest) ?? null,
    count: items.length,
  };
}

/** Le calcul écrit avec les nombres employés : `3,20 € ÷ 1,5 kg = 2,13 €/kg`. */
export function unitPriceFormula(row, fmt = (n) => String(n)) {
  if (!row) return '';
  const qty = row.baseQuantity / FAMILIES[row.family].displayFactor;
  return `${fmt(row.paid)} ÷ ${fmt(qty)} ${row.displayUnit} = ${fmt(row.displayPrice)} / ${row.displayUnit}`;
}
