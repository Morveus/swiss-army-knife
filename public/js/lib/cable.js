/* Calculateur de câble : tension et intensité selon la section et la longueur.

   La question posée sur un chantier n'est pas « quelle est la chute ? » mais
   « avec ce câble, que reste-t-il au bout, et combien puis-je y faire
   passer ? ». Le calcul part donc du câble (matériau, section, longueur) et
   de ce qu'on veut y faire passer (courant, ou puissance sous une tension),
   et rend tout ce qui en découle : résistance, chute, tension à l'arrivée,
   pertes, courant maximal pour une chute admise, longueur maximale, et le
   même tableau pour toutes les sections normalisées.

   Trois régimes : continu, monophasé, triphasé équilibré. En continu comme en
   monophasé le courant fait l'aller et le retour, d'où le facteur 2 sur la
   résistance d'un conducteur ; en triphasé équilibré, le facteur est √3. Le
   calcul est purement résistif (facteur de puissance 1, réactance négligée),
   ce qui est juste pour les sections modestes et légèrement pessimiste
   au-delà ; l'interface le dit.

   L'intensité admissible par section est celle de la CEI 60364-5-52 (cuivre
   et aluminium, isolant PVC, deux conducteurs chargés, pose C, 30 °C, sans
   groupement) : un ordre de grandeur pour situer un résultat, jamais un
   verdict. Le dimensionnement réel relève de la norme d'installation, du mode
   de pose, de la température, du groupement et de la protection. */

import { fail, finiteAll, plain } from './mathcore.js';
import { RESISTIVITY, SECTIONS, resistivityOf } from './electric.js';

export { RESISTIVITY, SECTIONS };

/** Les trois régimes couverts, dans l'ordre d'affichage. */
export const SYSTEMS = ['dc', 'single', 'three'];

/** Ce que l'utilisateur connaît de la charge : le courant, ou la puissance. */
export const LOADS = ['current', 'power'];

/**
 * Intensité admissible indicative, en ampères, par section en mm². Table sans
 * prototype : une clé `__proto__` relue du stockage ne doit rien atteindre.
 * `null` : hors des tables de la norme pour ce matériau.
 */
export const AMPACITY = Object.assign(Object.create(null), {
  copper: Object.assign(Object.create(null), {
    0.75: null, 1: null, 1.5: 19.5, 2.5: 27, 4: 36, 6: 46, 10: 63, 16: 85,
    25: 112, 35: 138, 50: 168, 70: 213, 95: 258, 120: 299,
  }),
  aluminium: Object.assign(Object.create(null), {
    0.75: null, 1: null, 1.5: null, 2.5: null, 4: null, 6: null, 10: null,
    16: 66, 25: 83, 35: 103, 50: 125, 70: 160, 95: 195, 120: 226,
  }),
});

/** L'intensité admissible d'une section normalisée, ou `null`. */
export function ampacityOf(material, section) {
  if (typeof material !== 'string' || !Object.hasOwn(AMPACITY, material)) return null;
  if (!Number.isFinite(section)) return null;
  const table = AMPACITY[material];
  const key = String(section);
  if (!Object.hasOwn(table, key)) return null;
  const value = table[key];
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Le facteur qui multiplie la résistance d'un conducteur, selon le régime. */
export function loopFactor(system) {
  if (system === 'three') return Math.sqrt(3);
  if (system === 'dc' || system === 'single') return 2;
  return null;
}

/**
 * Le courant qui correspond à une puissance sous une tension : `P ÷ U` en
 * continu et en monophasé, `P ÷ (√3 × U)` en triphasé équilibré.
 */
export function currentFromPower({ power, voltage, system = 'single' }) {
  const factor = loopFactor(system);
  if (factor === null) return fail('system');
  if (![power, voltage].every(Number.isFinite)) return fail('missing');
  if (voltage <= 0) return fail('nonPositive');
  if (power < 0) return fail('negative');
  const divisor = system === 'three' ? Math.sqrt(3) * voltage : voltage;
  const current = power / divisor;
  return finiteAll({ current }, {}, plain, []);
}

/**
 * Tout ce qu'un câble donné fait d'un courant donné.
 *
 * `length` en mètres (aller simple), `section` en mm², `voltage` la tension
 * nominale au départ, `current` en ampères, `maxPercent` la chute admise en
 * pour cent de la tension nominale (pour le courant et la longueur maximaux).
 */
export function cable({
  length, section, voltage, current, maxPercent,
  material = 'copper', system = 'single',
}, fmt = plain) {
  const rho = resistivityOf(material);
  if (!rho) return fail('material');
  const factor = loopFactor(system);
  if (factor === null) return fail('system');
  if (![length, section, voltage, current, maxPercent].every(Number.isFinite)) return fail('missing');
  if (length <= 0 || section <= 0 || voltage <= 0 || maxPercent <= 0) return fail('nonPositive');
  if (current < 0) return fail('negative');

  /* Résistance d'un conducteur, puis de la boucle vue par la charge. */
  const conductor = rho * length / section;
  const loop = factor * conductor;

  const drop = loop * current;
  const percent = drop / voltage * 100;
  const arrival = voltage - drop;
  const loss = drop * current;
  /* Le courant étant le même au départ et à l'arrivée, le rendement du câble
     est le rapport des tensions, quel que soit le régime. */
  const efficiency = arrival / voltage * 100;

  /* Ce que le câble autorise sous la chute admise. */
  const maxDrop = voltage * maxPercent / 100;
  const maxCurrent = maxDrop / loop;
  const maxLength = current > 0 ? maxDrop * section / (factor * rho * current) : null;

  const ampacity = ampacityOf(material, section);

  const values = { conductor, loop, drop, percent, arrival, loss, efficiency, maxCurrent };
  if (maxLength !== null) values.maxLength = maxLength;

  return finiteAll(values, { ampacity, maxLength, factor, rho, maxDrop }, fmt, [
    'ΔU =', factor === 2 ? '2' : '√3', '×', rho, '×', length, '÷', section, '×', current, '=', drop, 'V',
    ';', 'I max =', maxDrop, '÷', loop, '=', maxCurrent, 'A',
  ]);
}

/**
 * Le même calcul pour chaque section normalisée : la chute, la tension à
 * l'arrivée, le courant maximal sous la chute admise, et l'intensité
 * admissible. C'est le tableau qu'on lit pour choisir une section.
 */
export function sectionTable(params, fmt = plain) {
  return SECTIONS.map((section) => {
    const r = cable({ ...params, section }, fmt);
    if (!r.ok) return { section, ok: false, reason: r.reason };
    return {
      section, ok: true,
      drop: r.drop, percent: r.percent, arrival: r.arrival,
      maxCurrent: r.maxCurrent, ampacity: r.ampacity,
      withinDrop: r.percent <= params.maxPercent,
      withinAmpacity: r.ampacity === null ? null : params.current <= r.ampacity,
    };
  });
}
