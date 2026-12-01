/* Règle de trois et échelles : trois valeurs, la quatrième suit.

   La proportion se résout dans n'importe quel sens : on laisse vide le terme
   qu'on cherche, et c'est celui-là qui est calculé. Aucun champ n'est marqué
   « résultat », parce que la relation est réversible et que figer un sens de
   lecture serait une décision arbitraire.

   Les échelles sont sur le même outil pour la même raison : une maquette au
   1:87 est une proportion dont un terme vaut 1, et les trois questions qu'on
   se pose devant un plan sont trois lectures d'un seul calcul.

   Toute l'arithmétique est dans `lib/proportion.js`. */

import { h } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseNum } from '../lib/mathcore.js';
import {
  TERMS, COMMON_SCALES,
  solveProportion, drawnToReal, realToDrawn, scaleFromPair,
} from '../lib/proportion.js';
import { num, numInput, stat, statGrid, formulaLine, errorLine, note, sanitizeState, mathWorkbench, fieldGrid } from '../math-ui.js';

export default {
  id: 'proportion',
  mount(root) {
    const { s } = store('tool.proportion', {
      a: '3', b: '4', c: '9', d: '',
      ratio: '87', drawn: '3.4', real: '',
      pairDrawn: '2', pairReal: '200',
    });
    sanitizeState(s, {});

    let render = () => {};

    /* ------------------------------ Proportion ------------------------------ */
    const terms = {};
    for (const key of TERMS) {
      terms[key] = numInput(s, key, { label: t(`prop.term.${key}`), onInput: () => render() });
    }
    const propOut = statGrid();
    const propFormula = formulaLine();
    const propError = errorLine();

    /* -------------------------------- Échelles -------------------------------- */
    const ratio = numInput(s, 'ratio', { label: t('prop.scale.ratio'), onInput: () => render() });
    const drawn = numInput(s, 'drawn', { label: t('prop.scale.drawn'), suffix: t('math.unit.cm'), onInput: () => render() });
    const real = numInput(s, 'real', { label: t('prop.scale.real'), suffix: t('math.unit.cm'), onInput: () => render() });
    const scaleOut = statGrid();
    const scaleFormula = formulaLine();
    const scaleError = errorLine();

    const quickScales = h('div.row', { style: { gap: 'var(--sp-2)' } },
      ...COMMON_SCALES.map((r) => h('button.btn.sm.ghost', {
        type: 'button', text: `1:${r}`,
        onclick: () => { ratio.set(String(r)); render(); },
      })));

    /* --------------------- L'échelle depuis une distance --------------------- */
    const pairDrawn = numInput(s, 'pairDrawn', { label: t('prop.pair.drawn'), suffix: t('math.unit.cm'), onInput: () => render() });
    const pairReal = numInput(s, 'pairReal', { label: t('prop.pair.real'), suffix: t('math.unit.cm'), onInput: () => render() });
    const pairOut = statGrid();
    const pairFormula = formulaLine();
    const pairError = errorLine();

    render = () => {
      /* Proportion : le terme laissé vide est celui qu'on cherche. */
      const values = {};
      for (const key of TERMS) values[key] = s[key].trim() === '' ? null : parseNum(s[key]);
      const r = solveProportion(values, num);
      propOut.replaceChildren();
      if (!r.ok) {
        propError.set(t(`prop.err.${r.reason}`));
        propFormula.set('');
      } else {
        propError.set('');
        propFormula.set(r.formula);
        propOut.append(stat(t(`prop.term.${r.solvedFor}`), num(r.value), 'ok'));
      }

      /* Échelle : la mesure remplie décide du sens. */
      const ratioValue = parseNum(s.ratio);
      const hasDrawn = s.drawn.trim() !== '';
      const hasReal = s.real.trim() !== '';
      scaleOut.replaceChildren();
      let scaled = null;
      if (hasDrawn && !hasReal) scaled = drawnToReal({ drawn: parseNum(s.drawn), ratio: ratioValue }, num);
      else if (hasReal && !hasDrawn) scaled = realToDrawn({ real: parseNum(s.real), ratio: ratioValue }, num);

      if (!scaled) {
        scaleError.set(t('prop.err.scaleSide'));
        scaleFormula.set('');
      } else if (!scaled.ok) {
        scaleError.set(t(`prop.err.${scaled.reason}`));
        scaleFormula.set('');
      } else {
        scaleError.set('');
        scaleFormula.set(scaled.formula);
        const isReal = Number.isFinite(scaled.real);
        scaleOut.append(
          stat(isReal ? t('prop.scale.real') : t('prop.scale.drawn'),
            `${num(isReal ? scaled.real : scaled.drawn)} ${t('math.unit.cm')}`, 'ok'),
          stat(t('prop.scale.inMetres'),
            `${num((isReal ? scaled.real : scaled.drawn) / 100, 4)} ${t('math.unit.metre')}`),
        );
      }

      /* L'échelle déduite d'une distance connue. */
      const pair = scaleFromPair({ drawn: parseNum(s.pairDrawn), real: parseNum(s.pairReal) }, num);
      pairOut.replaceChildren();
      if (!pair.ok) {
        pairError.set(t(`prop.err.${pair.reason}`));
        pairFormula.set('');
      } else {
        pairError.set('');
        pairFormula.set(pair.formula);
        pairOut.append(
          stat(t('prop.pair.out'), `1:${num(pair.ratio, 2)}`, 'ok'),
          stat(t('prop.pair.nearest'), `1:${nearestScale(pair.ratio)}`),
        );
      }
    };

    /** L'échelle usuelle la plus proche : un repère, pas un arrondi imposé. */
    function nearestScale(value) {
      let best = COMMON_SCALES[0];
      for (const c of COMMON_SCALES) {
        if (Math.abs(Math.log(c / value)) < Math.abs(Math.log(best / value))) best = c;
      }
      return String(best);
    }

    const wb = mathWorkbench('proportion', {
      calcs: [
        {
          id: 'rule', label: t('prop.title'), tab: t('prop.tab.rule'), icon: 'calculator',
          inputs: [note(t('prop.hint')), fieldGrid(terms.a.el, terms.b.el, terms.c.el, terms.d.el)],
          result: [propError.el, propOut, propFormula.el],
        },
        {
          id: 'scale', label: t('prop.scale.title'), tab: t('prop.tab.scale'), icon: 'ruler',
          inputs: [note(t('prop.scale.hint')), quickScales, fieldGrid(ratio.el, drawn.el, real.el)],
          result: [scaleError.el, scaleOut, scaleFormula.el],
        },
        {
          id: 'pair', label: t('prop.pair.title'), tab: t('prop.tab.pair'), icon: 'search',
          inputs: [note(t('prop.pair.hint')), fieldGrid(pairDrawn.el, pairReal.el)],
          result: [pairError.el, pairOut, pairFormula.el],
        },
      ],
      help: [note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
