/* Pente et inclinaison : quatre écritures, et le triangle qui va avec.

   On saisit la pente dans l'écriture qu'on a sous les yeux — pourcentage,
   degrés, ratio `1:x`, millimètres par mètre — et les trois autres suivent.
   Ou bien on donne deux longueurs, et la pente en découle.

   Les repères sont affichés pour ce qu'ils sont : des ordres de grandeur qui
   permettent de situer un résultat, et non une norme. Celle qui s'applique est
   celle du texte en vigueur là où on construit.

   Toute l'arithmétique est dans `lib/slope.js`. */

import { h, segmented } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseNum } from '../lib/mathcore.js';
import { SLOPE_UNITS, LENGTHS, BENCHMARKS, fromUnit, fromLengths, nearestBenchmark } from '../lib/slope.js';
import { num, numInput, stat, statGrid, chip, formulaLine, errorLine, note, sanitizeState, mathWorkbench, fieldGrid } from '../math-ui.js';

export default {
  id: 'slope',
  mount(root) {
    const { s } = store('tool.slope', {
      unit: 'percent', value: '5',
      rise: '0.6', run: '12', slant: '',
    });
    sanitizeState(s, { unit: SLOPE_UNITS });

    let render = () => {};

    const unitSeg = segmented(
      SLOPE_UNITS.map((u) => ({ value: u, label: t(`slope.unit.${u}`) })),
      s.unit, (u) => { s.unit = u; render(); });

    const value = numInput(s, 'value', { label: t('slope.value'), onInput: () => render() });
    const unitOut = statGrid();
    const unitFormula = formulaLine();
    const unitError = errorLine();
    const benchChips = h('div.row');

    const lengths = {};
    for (const key of LENGTHS) {
      lengths[key] = numInput(s, key, {
        label: t(`slope.len.${key}`),
        suffix: t('math.unit.metre'),
        onInput: () => render(),
      });
    }
    const lenOut = statGrid();
    const lenFormula = formulaLine();
    const lenError = errorLine();

    /** Les quatre écritures d'une pente, sous forme de cases nommées. */
    const spreadCells = (r) => [
      stat(t('slope.unit.percent'), `${num(r.percent, 4)} %`, 'ok'),
      stat(t('slope.unit.degrees'), `${num(r.degrees, 4)} °`),
      stat(t('slope.unit.ratio'), r.ratio === null ? '-' : `1:${num(r.ratio, 3)}`),
      stat(t('slope.unit.mmPerM'), `${num(r.mmPerM, 3)} mm/m`),
    ];

    render = () => {
      const unit = SLOPE_UNITS.includes(s.unit) ? s.unit : 'percent';
      value.input.placeholder = t(`slope.placeholder.${unit}`);

      const r = fromUnit({ unit, value: parseNum(s.value) }, num);
      unitOut.replaceChildren();
      benchChips.replaceChildren();
      if (!r.ok) {
        unitError.set(t(`slope.err.${r.reason}`));
        unitFormula.set('');
      } else {
        unitError.set('');
        unitFormula.set(r.formula);
        unitOut.append(...spreadCells(r));
        const near = nearestBenchmark(r.percent);
        if (near) benchChips.append(chip(t('slope.near', { name: t(`slope.bench.${near.id}`) }), 'accent'));
      }

      const given = {};
      for (const key of LENGTHS) given[key] = s[key].trim() === '' ? undefined : parseNum(s[key]);
      const g = fromLengths(given, num);
      lenOut.replaceChildren();
      if (!g.ok) {
        lenError.set(t(`slope.err.${g.reason}`));
        lenFormula.set('');
      } else {
        lenError.set('');
        lenFormula.set(g.formula);
        lenOut.append(
          stat(t('slope.len.rise'), `${num(g.rise, 4)} m`),
          stat(t('slope.len.run'), `${num(g.run, 4)} m`),
          stat(t('slope.len.slant'), `${num(g.slant, 4)} m`),
          ...spreadCells(g),
        );
      }
    };

    const benchTable = h('div.grid3', {}, ...BENCHMARKS.map((b) => h('div.stat', {},
      h('div.stat-value', { text: `${num(b.percent)} %`, style: { fontSize: '18px' } }),
      h('div.stat-label', { text: t(`slope.bench.${b.id}`) }))));

    const wb = mathWorkbench('slope', {
      calcs: [
        {
          id: 'convert', label: t('slope.convert.title'), tab: t('slope.tab.convert'), icon: 'activity',
          inputs: [note(t('slope.convert.hint')), h('div.row', {}, unitSeg), value.el],
          result: [unitError.el, unitOut, benchChips, unitFormula.el],
        },
        {
          id: 'lengths', label: t('slope.lengths.title'), tab: t('slope.tab.lengths'), icon: 'ruler',
          inputs: [note(t('slope.lengths.hint')), fieldGrid(LENGTHS.map((k) => lengths[k].el))],
          result: [lenError.el, lenOut, lenFormula.el],
        },
        {
          id: 'bench', label: t('slope.bench.title'), tab: t('slope.tab.bench'), icon: 'book',
          inputs: [note(t('slope.bench.warning'))],
          result: [benchTable],
        },
      ],
      help: [note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
