/* Fractions : lecture, opérations, et surtout les pouces.

   Trois cartes. La première lit une fraction ou un décimal et rend l'autre
   forme, avec la meilleure approximation à dénominateur borné — parce que
   « 0,375 » et « 3/8 » sont le même nombre et qu'on a besoin des deux. La
   deuxième fait les quatre opérations. La troisième est celle qui justifie
   l'outil : la visserie et les forets américains, au seizième et au
   trente-deuxième, avec l'écart en millimètres que laisse l'approximation.

   Toute l'arithmétique est dans `lib/fraction.js`. */

import { h, segmented } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseNum } from '../lib/mathcore.js';
import {
  OPERATIONS, INCH_DENOMINATORS,
  parseFraction, formatFraction, formatMixed, approximate,
  operate, describe, inchToMm, mmToInchFraction,
} from '../lib/fraction.js';
import { num, numInput, stat, statGrid, formulaLine, errorLine, note, sanitizeState, mathWorkbench, fieldGrid } from '../math-ui.js';

/** Les tailles de visserie qu'on cherche vraiment, offertes en un clic. */
const COMMON_INCHES = ['1/4', '5/16', '3/8', '1/2', '5/8', '3/4', '1'];

export default {
  id: 'fraction',
  mount(root) {
    const { s } = store('tool.fraction', {
      single: '3/8', maxDen: '64',
      left: '1/2', right: '1/3', op: 'add',
      inch: '3/8', mm: '10', denominator: '16',
    });
    sanitizeState(s, { op: OPERATIONS, denominator: INCH_DENOMINATORS.map(String) }, { maxLength: 32 });

    let render = () => {};

    /* ------------------------------ Lecture ------------------------------ */
    const single = h('input', {
      type: 'text', spellcheck: 'false', autocomplete: 'off', maxlength: '32',
      placeholder: '3/8 · 1 3/4 · 0,375', value: s.single,
    });
    single.addEventListener('input', () => { s.single = single.value; render(); });
    const maxDen = numInput(s, 'maxDen', { label: t('frac.maxDen'), onInput: () => render() });
    const readOut = statGrid();
    const readFormula = formulaLine();
    const readError = errorLine();

    /* ----------------------------- Opérations ----------------------------- */
    const textInput = (key, placeholder) => {
      const el = h('input', {
        type: 'text', spellcheck: 'false', autocomplete: 'off', maxlength: '32',
        placeholder, value: s[key],
      });
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      return el;
    };
    const left = textInput('left', '1/2');
    const right = textInput('right', '1/3');
    const opSeg = segmented(
      OPERATIONS.map((o) => ({ value: o, label: t(`frac.op.${o}`) })),
      s.op, (o) => { s.op = o; render(); });
    const opOut = statGrid();
    const opFormula = formulaLine();
    const opError = errorLine();

    /* ------------------------------- Pouces ------------------------------- */
    const inch = textInput('inch', '3/8');
    const mm = numInput(s, 'mm', { label: t('frac.mm'), suffix: 'mm', onInput: () => render() });
    const denSeg = segmented(
      INCH_DENOMINATORS.map((d) => ({ value: String(d), label: `1/${d}` })),
      String(s.denominator), (d) => { s.denominator = d; render(); });
    const inchOut = statGrid();
    const mmOut = statGrid();
    const inchFormula = formulaLine();
    const mmFormula = formulaLine();
    const inchError = errorLine();
    const mmError = errorLine();

    const quickInches = h('div.row', { style: { gap: 'var(--sp-2)' } },
      ...COMMON_INCHES.map((f) => h('button.btn.sm.ghost', {
        type: 'button', text: `${f}″`,
        onclick: () => { s.inch = f; inch.value = f; render(); },
      })));

    render = () => {
      /* Lecture : fraction ⇄ décimal, avec l'approximation bornée. */
      readOut.replaceChildren();
      const f = parseFraction(s.single);
      const d = describe(f, num);
      if (!d.ok) {
        readError.set(t('frac.err.parse'));
        readFormula.set('');
      } else {
        readError.set('');
        readFormula.set(d.formula);
        const limit = parseNum(s.maxDen);
        const approx = Number.isInteger(limit) ? approximate(d.decimal, limit) : null;
        readOut.append(
          stat(t('frac.out.simplified'), formatFraction(d.simplified), 'ok'),
          stat(t('frac.out.mixed'), d.mixed),
          stat(t('frac.out.decimal'), num(d.decimal, 9)),
          stat(t('frac.out.percent'), `${num(d.percent, 6)} %`),
          stat(t('frac.out.approx'), approx ? formatFraction(approx) : '-'),
        );
      }

      /* Opérations. */
      opOut.replaceChildren();
      const a = parseFraction(s.left);
      const b = parseFraction(s.right);
      const r = operate(a, b, OPERATIONS.includes(s.op) ? s.op : 'add', num);
      if (!r.ok) {
        opError.set(t(`frac.err.${r.reason}`));
        opFormula.set('');
      } else {
        opError.set('');
        opFormula.set(r.formula);
        opOut.append(
          stat(t('frac.out.result'), formatFraction(r.result), 'ok'),
          stat(t('frac.out.mixed'), formatMixed(r.result)),
          stat(t('frac.out.decimal'), num(r.decimal, 9)),
        );
      }

      /* Pouces, dans les deux sens. */
      inchOut.replaceChildren();
      const inchFraction = parseFraction(s.inch);
      const im = inchToMm(inchFraction, num);
      if (!im.ok) {
        inchError.set(t('frac.err.parse'));
        inchFormula.set('');
      } else {
        inchError.set('');
        inchFormula.set(im.formula);
        inchOut.append(
          stat(t('frac.out.mm'), `${num(im.mm, 4)} mm`, 'ok'),
          stat(t('frac.out.cm'), `${num(im.mm / 10, 5)} cm`),
          stat(t('frac.out.inches'), `${num(im.inches, 6)} ″`),
        );
      }

      mmOut.replaceChildren();
      const denominator = Number(s.denominator);
      const mi = mmToInchFraction({ mm: parseNum(s.mm), denominator }, num);
      if (!mi.ok) {
        mmError.set(t(`frac.err.${mi.reason}`));
        mmFormula.set('');
      } else {
        mmError.set('');
        mmFormula.set(mi.formula);
        mmOut.append(
          stat(t('frac.out.nearest'), `${formatMixed(mi.fraction)} ″`, 'ok'),
          stat(t('frac.out.exactMm'), `${num(mi.mm, 4)} mm`),
          stat(t('frac.out.delta'), `${mi.delta > 0 ? '+' : ''}${num(mi.delta, 4)} mm`,
            Math.abs(mi.delta) > 0.5 ? 'danger' : ''),
        );
      }
    };

    const wb = mathWorkbench('fraction', {
      calcs: [
        {
          id: 'read', label: t('frac.read.title'), tab: t('frac.tab.read'), icon: 'search',
          inputs: [note(t('frac.read.hint')), fieldGrid(h('label.field', {}, t('frac.value'), single), maxDen.el)],
          result: [readError.el, readOut, readFormula.el],
        },
        {
          id: 'op', label: t('frac.op.title'), tab: t('frac.tab.op'), icon: 'calculator',
          inputs: [h('div.row', {}, opSeg),
            fieldGrid(h('label.field', {}, t('frac.left'), left), h('label.field', {}, t('frac.right'), right))],
          result: [opError.el, opOut, opFormula.el],
        },
        {
          id: 'inch', label: t('frac.inch.title'), tab: t('frac.tab.inch'), icon: 'ruler',
          inputs: [note(t('frac.inch.hint')), quickInches, h('label.field', {}, t('frac.inch.value'), inch)],
          result: [inchError.el, inchOut, inchFormula.el],
        },
        {
          id: 'metric', label: t('frac.metric.title'), tab: t('frac.tab.metric'), icon: 'ruler',
          inputs: [note(t('frac.metric.hint')), h('div.row', {}, denSeg), mm.el],
          result: [mmError.el, mmOut, mmFormula.el],
        },
      ],
      help: [note(t('math.privacy'))],
      railWidth: 360,
    });
    root.append(wb.el);

    render();
  },
};
