/* Répartition régulière : `n` éléments également espacés sur une longueur.

   Le calcul est une division ; l'erreur est toujours au même endroit, aux
   bords. Trois modes, donc, nommés pour ce qu'ils font :

   - `ends`   : le premier et le dernier élément sont aux extrémités.
                L'entraxe vaut `L / (n − 1)` — le piège classique du « n − 1 ».
   - `half`   : un demi-entraxe à chaque bout, `L / n`. C'est le calepinage
                d'une rangée de dalles ou d'une trame de poteaux.
   - `margin` : une marge imposée à chaque bout, la répartition se fait sur ce
                qu'il reste.

   Et la question inverse, qui est celle qu'on se pose vraiment devant un rayon
   de chevilles : à entraxe maximal imposé, combien d'éléments au minimum. */

import { fail, plain, build, round } from './mathcore.js';

/** Les trois modes de bord, dans l'ordre où l'interface les présente. */
export const EDGE_MODES = ['ends', 'half', 'margin'];

/** Au-delà, la liste de positions n'est plus lisible et ne sert plus à rien. */
export const MAX_ITEMS = 2000;

/**
 * Positions et entraxe de `count` éléments sur `length`.
 * `margin` n'est lue que par le mode `margin`.
 */
export function distribute({ length, count, mode = 'ends', margin = 0 }, fmt = plain) {
  if (!EDGE_MODES.includes(mode)) return fail('unknownMode');
  if (!Number.isFinite(length) || length <= 0) return fail('nonPositive');
  if (!Number.isInteger(count) || count < 1 || count > MAX_ITEMS) return fail('count');

  let start = 0;
  let pitch = 0;
  let parts = [];

  if (mode === 'half') {
    pitch = length / count;
    start = pitch / 2;
    parts = [length, '÷', count, '=', pitch];
  } else if (mode === 'margin') {
    if (!Number.isFinite(margin) || margin < 0) return fail('margin');
    const usable = length - 2 * margin;
    if (usable < 0) return fail('marginTooLarge');
    if (count === 1) {
      start = length / 2;
      pitch = 0;
      parts = [length, '÷ 2 =', start];
    } else {
      pitch = usable / (count - 1);
      start = margin;
      parts = ['(', length, '− 2 ×', margin, ') ÷ (', count, '− 1) =', pitch];
    }
  } else {
    if (count === 1) {
      start = length / 2;
      pitch = 0;
      parts = [length, '÷ 2 =', start];
    } else {
      pitch = length / (count - 1);
      start = 0;
      parts = [length, '÷ (', count, '− 1) =', pitch];
    }
  }

  // Boucle bornée par `count`, lui-même borné plus haut : une saisie hostile
  // ne peut pas faire tourner l'onglet.
  const positions = [];
  for (let i = 0; i < count; i++) positions.push(round(start + i * pitch, 6));

  const last = positions[positions.length - 1];
  if (!Number.isFinite(pitch) || !Number.isFinite(last)) return fail('unrepresentable');

  return {
    ok: true,
    reason: null,
    pitch,
    positions,
    first: positions[0],
    last,
    tail: round(length - last, 6),
    formula: build(fmt, parts),
  };
}

/**
 * La question inverse : à entraxe au plus `maxPitch`, combien d'éléments au
 * minimum, et quel entraxe réel en découle.
 */
export function countForPitch({ length, maxPitch, mode = 'ends', margin = 0 }, fmt = plain) {
  if (!EDGE_MODES.includes(mode)) return fail('unknownMode');
  if (!Number.isFinite(length) || length <= 0) return fail('nonPositive');
  if (!Number.isFinite(maxPitch) || maxPitch <= 0) return fail('nonPositive');

  let span = length;
  let divisor = 'n';
  if (mode === 'margin') {
    if (!Number.isFinite(margin) || margin < 0) return fail('margin');
    span = length - 2 * margin;
    if (span < 0) return fail('marginTooLarge');
  }

  let count;
  if (mode === 'half') {
    count = Math.max(1, Math.ceil(span / maxPitch));
  } else {
    divisor = 'n − 1';
    count = Math.max(2, Math.ceil(span / maxPitch) + 1);
  }
  if (count > MAX_ITEMS) return fail('count');

  const solved = distribute({ length, count, mode, margin }, fmt);
  if (!solved.ok) return solved;

  return {
    ...solved,
    count,
    formula: build(fmt, [span, '÷', maxPitch, '→', divisor, '⇒ n =', count, '⇒', solved.pitch]),
  };
}
