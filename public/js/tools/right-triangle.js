/* Triangle rectangle : on saisit deux valeurs, l'outil trouve les autres.

   Il n'y a pas d'ordre de lecture imposé : les cinq champs — trois côtés, deux
   angles aigus — sont équivalents, et c'est le fait d'en remplir exactement
   deux qui déclenche la résolution. Les cas d'usage nommés en haut ne sont pas
   de la décoration : c'est par eux qu'on retrouve l'outil quand on cherche
   « diagonale d'une pièce » ou « pente d'escalier ».

   Toute l'arithmétique est dans `lib/triangle.js`. */

import { h, copy } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseNum } from '../lib/mathcore.js';
import { PARTS, solveTriangle, squaringTriple } from '../lib/triangle.js';
import { num, numInput, stat, statGrid, formulaLine, errorLine, note, mathWorkbench, fieldGrid } from '../math-ui.js';

/** Les cas d'usage, et ce qu'ils préremplissent. Rien de plus qu'un raccourci. */
const PRESETS = [
  { id: 'room', values: { a: '4', b: '3' } },
  { id: 'squaring', values: { a: '3', b: '4' } },
  { id: 'ramp', values: { a: '0.6', A: '5' } },
  { id: 'stairs', values: { a: '2.7', b: '4' } },
  { id: 'shadow', values: { b: '8', A: '35' } },
];

export default {
  id: 'right-triangle',
  mount(root) {
    const { s } = store('tool.right-triangle', { a: '3', b: '4', c: '', A: '', B: '', square: '1.2' });
    for (const k of Object.keys(s)) s[k] = typeof s[k] === 'string' ? s[k].slice(0, 24) : '';

    let render = () => {};

    const fields = {};
    for (const key of PARTS) {
      fields[key] = numInput(s, key, {
        label: t(`tri.field.${key}`),
        suffix: key === 'A' || key === 'B' ? '°' : t('math.unit.length'),
        onInput: () => render(),
      });
    }

    const results = statGrid();
    const formula = formulaLine();
    const error = errorLine();
    const count = h('span.chip');

    const presets = h('div.row', { style: { gap: 'var(--sp-2)' } },
      ...PRESETS.map((p) => h('button.btn.sm.ghost', {
        type: 'button',
        text: t(`tri.preset.${p.id}`),
        onclick: () => {
          for (const key of PARTS) fields[key].set(p.values[key] ?? '');
          render();
        },
      })));

    /* ------------------------------ Équerrage ------------------------------ */
    const squareOut = h('div.stat-value', { style: { fontSize: '20px' } });
    const squareInput = numInput(s, 'square', {
      label: t('tri.square.base'),
      suffix: t('math.unit.length'),
      onInput: () => render(),
    });

    const copyAll = h('button.btn.sm.ghost', {
      type: 'button', icon: 'copy', text: t('tri.copyAll'),
      onclick: () => copy([...results.children].map((c) => c.textContent).join('\n')),
    });

    render = () => {
      const known = {};
      for (const key of PARTS) known[key] = parseNum(s[key]);
      const filled = PARTS.filter((k) => s[k].trim() !== '');
      count.textContent = t('tri.given', { n: String(filled.length) });

      const r = solveTriangle(known, num);
      results.replaceChildren();
      if (!r.ok) {
        error.set(t(`tri.err.${r.reason}`));
        formula.set('');
        copyAll.disabled = true;
      } else {
        error.set('');
        formula.set(r.formula);
        copyAll.disabled = false;
        results.append(
          stat(t('tri.out.a'), num(r.a)),
          stat(t('tri.out.b'), num(r.b)),
          stat(t('tri.out.c'), num(r.c)),
          stat(t('tri.out.A'), `${num(r.A, 3)} °`),
          stat(t('tri.out.B'), `${num(r.B, 3)} °`),
          stat(t('tri.out.area'), num(r.area)),
          stat(t('tri.out.perimeter'), num(r.perimeter)),
        );
      }

      const sq = squaringTriple(parseNum(s.square), num);
      squareOut.textContent = sq.ok
        ? `${num(sq.a)} · ${num(sq.b)} · ${num(sq.c)}`
        : '-';
    };

    const wb = mathWorkbench('right-triangle', {
      calcs: [
        {
          id: 'solve', label: t('tri.solve.title'), tab: t('tri.tab.solve'), icon: 'calculator',
          inputs: [note(t('tri.solve.hint')), presets, fieldGrid(PARTS.map((k) => fields[k].el))],
          result: [
            h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } }, count, copyAll),
            error.el, results, formula.el,
          ],
        },
        {
          id: 'square', label: t('tri.square.title'), tab: t('tri.tab.square'), icon: 'ruler',
          inputs: [note(t('tri.square.hint')), squareInput.el],
          result: [h('div.stat', {}, squareOut, h('div.stat-label', { text: t('tri.square.out') }))],
        },
      ],
      help: [note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
