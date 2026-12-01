/* Probabilité de collision : le paradoxe des anniversaires, appliqué aux
   identifiants que le reste du couteau suisse fabrique.

   Deux sens de lecture. Le premier : voilà mon espace et voilà combien
   d'éléments j'y tire, quelle est la probabilité qu'au moins deux se
   rencontrent. Le second, qui est la vraie question : combien d'éléments
   puis-je tirer avant d'atteindre une probabilité que j'accepte.

   Les préréglages nomment les espaces qu'on rencontre — UUID v4, identifiant
   court, hash tronqué — parce que c'est devant eux qu'on se pose la question.

   Toute l'arithmétique, et notamment le soin qu'elle demande aux très petites
   probabilités, est dans `lib/collision.js`. */

import { h, segmented } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseNum } from '../lib/mathcore.js';
import {
  PRESETS, MAX_BITS, MAX_DRAWS,
  spaceLog, logToBits, collisionProbability, drawsForProbability,
} from '../lib/collision.js';
import { num, probability, numInput, stat, statGrid, chip, formulaLine, errorLine, note, sanitizeState, mathWorkbench, fieldGrid } from '../math-ui.js';

const SPACE_MODES = ['bits', 'count'];

/** Cibles de probabilité usuelles pour la lecture inverse. */
const TARGETS = ['0.5', '0.01', '0.000001', '0.000000001'];

export default {
  id: 'collision',
  mount(root) {
    const { s } = store('tool.collision', {
      spaceMode: 'bits', bits: '122', count: '365',
      draws: '1000000000', target: '0.000001',
    });
    sanitizeState(s, { spaceMode: SPACE_MODES }, { maxLength: 32 });

    let render = () => {};

    const spaceSeg = segmented(SPACE_MODES.map((m) => ({ value: m, label: t(`col.space.${m}`) })),
      s.spaceMode, (m) => { s.spaceMode = m; render(); });

    const bits = numInput(s, 'bits', {
      label: t('col.bits'), hint: t('col.bitsHint', { max: String(MAX_BITS) }), onInput: () => render(),
    });
    const count = numInput(s, 'count', { label: t('col.count'), onInput: () => render() });
    const draws = numInput(s, 'draws', {
      label: t('col.draws'), hint: t('col.drawsHint', { max: num(MAX_DRAWS) }), onInput: () => render(),
    });
    const target = numInput(s, 'target', { label: t('col.target'), onInput: () => render() });

    const bitsWrap = h('div', {}, bits.el);
    const countWrap = h('div', {}, count.el);

    const presets = h('div.row', { style: { gap: 'var(--sp-2)' } },
      ...PRESETS.map((p) => h('button.btn.sm.ghost', {
        type: 'button',
        text: t(`col.preset.${p.id}`),
        onclick: () => {
          if (p.bits !== undefined) { s.spaceMode = 'bits'; bits.set(String(p.bits)); }
          else { s.spaceMode = 'count'; count.set(String(p.count)); }
          render();
        },
      })));

    const targets = h('div.row', { style: { gap: 'var(--sp-2)' } },
      ...TARGETS.map((p) => h('button.btn.sm.ghost', {
        type: 'button', text: probability(Number(p)),
        onclick: () => { target.set(p); render(); },
      })));

    const spaceChips = h('div.row');
    const forwardOut = statGrid();
    const forwardFormula = formulaLine();
    const forwardError = errorLine();
    const inverseOut = statGrid();
    const inverseFormula = formulaLine();
    const inverseError = errorLine();

    render = () => {
      const mode = SPACE_MODES.includes(s.spaceMode) ? s.spaceMode : 'bits';
      bitsWrap.style.display = mode === 'bits' ? '' : 'none';
      countWrap.style.display = mode === 'count' ? '' : 'none';

      const logN = mode === 'bits'
        ? spaceLog({ bits: parseNum(s.bits) })
        : spaceLog({ count: parseNum(s.count) });

      spaceChips.replaceChildren();
      forwardOut.replaceChildren();
      inverseOut.replaceChildren();

      if (logN === null) {
        forwardError.set(t('col.err.space'));
        inverseError.set(t('col.err.space'));
        forwardFormula.set('');
        inverseFormula.set('');
        return;
      }

      spaceChips.append(chip(t('col.spaceBits', { n: num(logToBits(logN), 2) }), 'accent'));

      const drawsValue = parseNum(s.draws, { max: MAX_DRAWS });
      const forward = collisionProbability({ logN, draws: drawsValue }, num);
      if (!forward.ok) {
        forwardError.set(t(`col.err.${forward.reason}`));
        forwardFormula.set('');
      } else {
        forwardError.set('');
        forwardFormula.set(forward.formula);
        forwardOut.append(
          stat(t('col.out.p'), probability(forward.p), forward.p > 1e-6 ? 'danger' : 'ok'),
          stat(t('col.out.oneIn'), forward.p > 0 ? `1 / ${num(1 / forward.p, 0)}` : '-'),
          stat(t('col.out.lnQ'), num(forward.lnQ, 6)),
        );
        if (forward.certain) forwardOut.append(stat(t('col.out.certain'), t('col.out.pigeonhole'), 'danger'));
      }

      const inverse = drawsForProbability({ logN, p: parseNum(s.target) }, num);
      if (!inverse.ok) {
        inverseError.set(t(`col.err.${inverse.reason}`));
        inverseFormula.set('');
      } else {
        inverseError.set('');
        inverseFormula.set(inverse.formula);
        inverseOut.append(
          stat(t('col.out.draws'), num(inverse.draws, 0), 'ok'),
          stat(t('col.out.drawsExp'), inverse.draws.toExponential(4)),
          stat(t('col.out.drawsBits'), `2^${num(inverse.logDraws / Math.LN2, 2)}`),
        );
      }
    };

    const wb = mathWorkbench('collision', {
      calcs: [
        {
          id: 'space', label: t('col.space.title'), tab: t('col.tab.space'), icon: 'settings',
          inputs: [note(t('col.space.hint')), presets, h('div.row', {}, spaceSeg), fieldGrid(bitsWrap, countWrap)],
        },
        {
          id: 'forward', label: t('col.forward.title'), tab: t('col.tab.forward'), icon: 'percent',
          inputs: [note(t('col.forward.hint')), draws.el],
          result: [forwardError.el, forwardOut, forwardFormula.el],
        },
        {
          id: 'inverse', label: t('col.inverse.title'), tab: t('col.tab.inverse'), icon: 'target',
          inputs: [note(t('col.inverse.hint')), targets, target.el],
          result: [inverseError.el, inverseOut, inverseFormula.el],
        },
      ],
      bar: spaceChips,
      help: [note(t('col.precision')), note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
