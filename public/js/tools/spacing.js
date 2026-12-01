/* Répartition régulière : n éléments également espacés sur une longueur.

   Deux sens de lecture, donnés côte à côte parce qu'on passe de l'un à l'autre
   sans arrêt : combien vaut l'entraxe pour n éléments, et combien faut-il
   d'éléments pour ne pas dépasser un entraxe donné.

   Les trois modes de bord sont le cœur de l'outil : c'est exactement là qu'on
   se trompe, entre le « n − 1 » d'une rangée de trous dont les extrêmes sont
   aux bouts et le « n » d'un calepinage à demi-entraxe.

   Toute l'arithmétique est dans `lib/spacing.js`. */

import { h, segmented, copy } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseNum, parseCount } from '../lib/mathcore.js';
import { EDGE_MODES, MAX_ITEMS, distribute, countForPitch } from '../lib/spacing.js';
import { num, numInput, stat, statGrid, formulaLine, errorLine, note, sanitizeState, mathWorkbench, fieldGrid } from '../math-ui.js';

const DIRECTIONS = ['count', 'pitch'];

export default {
  id: 'spacing',
  mount(root) {
    const { s } = store('tool.spacing', {
      length: '2400', count: '5', maxPitch: '600', margin: '50',
      mode: 'ends', direction: 'count',
    });
    sanitizeState(s, { mode: EDGE_MODES, direction: DIRECTIONS });

    let render = () => {};

    const length = numInput(s, 'length', { label: t('sp.length'), suffix: t('math.unit.mm'), onInput: () => render() });
    const count = numInput(s, 'count', { label: t('sp.count'), hint: t('sp.countHint', { max: String(MAX_ITEMS) }), onInput: () => render() });
    const maxPitch = numInput(s, 'maxPitch', { label: t('sp.maxPitch'), suffix: t('math.unit.mm'), onInput: () => render() });
    const margin = numInput(s, 'margin', { label: t('sp.margin'), suffix: t('math.unit.mm'), onInput: () => render() });

    const modeSeg = segmented(
      EDGE_MODES.map((m) => ({ value: m, label: t(`sp.mode.${m}`) })),
      s.mode, (m) => { s.mode = m; render(); });

    const dirSeg = segmented(
      DIRECTIONS.map((d) => ({ value: d, label: t(`sp.dir.${d}`) })),
      s.direction, (d) => { s.direction = d; render(); });

    const modeNote = note('');
    const countWrap = h('div', {}, count.el);
    const pitchWrap = h('div', {}, maxPitch.el);
    const marginWrap = h('div', {}, margin.el);

    const results = statGrid();
    const formula = formulaLine();
    const error = errorLine();
    const positions = h('div.out', { style: { maxHeight: '260px', overflow: 'auto' } });
    const copyBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'copy', text: t('sp.copyPositions'),
      onclick: () => copy(positions.textContent),
    });

    render = () => {
      const mode = EDGE_MODES.includes(s.mode) ? s.mode : 'ends';
      const direction = DIRECTIONS.includes(s.direction) ? s.direction : 'count';
      modeNote.textContent = t(`sp.modeNote.${mode}`);
      marginWrap.style.display = mode === 'margin' ? '' : 'none';
      countWrap.style.display = direction === 'count' ? '' : 'none';
      pitchWrap.style.display = direction === 'pitch' ? '' : 'none';

      const shared = { length: parseNum(s.length), mode, margin: parseNum(s.margin) ?? 0 };
      const r = direction === 'count'
        ? distribute({ ...shared, count: parseCount(s.count, { min: 1, max: MAX_ITEMS }) }, num)
        : countForPitch({ ...shared, maxPitch: parseNum(s.maxPitch) }, num);

      results.replaceChildren();
      if (!r.ok) {
        error.set(t(`sp.err.${r.reason}`));
        formula.set('');
        positions.textContent = '';
        copyBtn.disabled = true;
        return;
      }
      error.set('');
      formula.set(r.formula);
      copyBtn.disabled = false;

      results.append(
        stat(t('sp.out.pitch'), `${num(r.pitch, 3)} ${t('math.unit.mm')}`, 'ok'),
        stat(t('sp.out.count'), String(r.positions.length)),
        stat(t('sp.out.first'), `${num(r.first, 3)} ${t('math.unit.mm')}`),
        stat(t('sp.out.last'), `${num(r.last, 3)} ${t('math.unit.mm')}`),
        stat(t('sp.out.tail'), `${num(r.tail, 3)} ${t('math.unit.mm')}`),
      );

      positions.textContent = r.positions
        .map((p, i) => `${String(i + 1).padStart(3, ' ')}  ${num(p, 3)}`)
        .join('\n');
    };

    const wb = mathWorkbench('spacing', {
      calcs: [{
        id: 'spacing', label: t('sp.title'), icon: 'ruler',
        inputs: [note(t('sp.hint')), h('div.row', {}, dirSeg), h('div.row', {}, modeSeg), modeNote,
          fieldGrid(length.el, countWrap, pitchWrap, marginWrap)],
        result: [
          error.el, results, formula.el,
          h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
            h('h3.math-result-title', { text: t('sp.positions') }),
            copyBtn),
          positions,
        ],
      }],
      help: [note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
