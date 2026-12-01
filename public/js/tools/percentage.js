/* Calculs de pourcentages : toutes les formes de la même question.

   Quatre familles, choisies par le sélecteur du haut — les trois calculs de
   base, les variations, la TVA, les intérêts composés — et dans chacune, une
   carte par question. Chaque carte affiche son résultat et, sous lui, la
   formule avec les nombres réellement employés : l'outil sert autant à
   comprendre le calcul qu'à l'obtenir.

   Toute l'arithmétique est dans `lib/percentage.js`. Il ne reste ici que la
   saisie, la mise en mots et l'affichage. Rien n'est évalué : une saisie est
   lue comme un nombre ou refusée. */

import { h, field, segmented, copy } from '../ui.js';
import { store } from '../store.js';
import { t, locale } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  MAX_INPUT_LENGTH, MAX_PERIODS, DIRECTIONS, VAT_MODES,
  parseNumber, parsePeriods,
  percentOf, valueFromPercent, shareOf,
  change, applyChange, originalBefore, vat, compound,
} from '../lib/percentage.js';

const MODES = ['basic', 'variation', 'vat', 'interest'];

/** Taux de TVA courants, offerts en un clic. Ce ne sont que des raccourcis. */
const QUICK_RATES = ['20', '10', '5.5', '2.1'];

/** Un nombre lisible : la locale de l'interface, six décimales au plus. */
const fmt = (n) => (Number.isFinite(n)
  ? n.toLocaleString(locale(), { maximumFractionDigits: 6 })
  : '-');

export default {
  id: 'percentage',
  mount(root) {
    const { s } = store('tool.percentage', {
      mode: 'basic',
      ofPercent: '15', ofValue: '80',
      fromPart: '12', fromPercent: '15',
      sharePart: '12', shareWhole: '80',
      changeFrom: '80', changeTo: '90',
      applyValue: '80', applyPercent: '15', applyDir: 'increase',
      beforeFinal: '92', beforePercent: '15', beforeDir: 'increase',
      vatMode: 'add', vatAmount: '100', vatRate: '20',
      interestPrincipal: '1000', interestRate: '5', interestPeriods: '10',
    });

    // Ce qui sort du stockage peut avoir été trafiqué : les valeurs à choix
    // fermé sont ramenées dans leur domaine, les autres tronquées, avant de
    // servir à quoi que ce soit.
    if (!MODES.includes(s.mode)) s.mode = 'basic';
    if (!DIRECTIONS.includes(s.applyDir)) s.applyDir = 'increase';
    if (!DIRECTIONS.includes(s.beforeDir)) s.beforeDir = 'increase';
    if (!VAT_MODES.includes(s.vatMode)) s.vatMode = 'add';
    for (const key of Object.keys(s)) {
      if (['mode', 'applyDir', 'beforeDir', 'vatMode'].includes(key)) continue;
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, MAX_INPUT_LENGTH) : '';
    }

    const cards = [];
    let render = () => {};

    /** Un champ numérique persistant, qui redéclenche le rendu à la frappe. */
    const numberInput = (key, placeholder, suffix = '') => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT_LENGTH), placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      if (!suffix) return { el, control: el };
      const wrap = h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'nowrap' } },
        el, h('span', { text: suffix, style: { color: 'var(--fg-muted)', fontWeight: '600' } }));
      el.style.flex = '1';
      el.style.minWidth = '0';
      return { el, control: wrap };
    };

    /**
     * Une carte de calcul : un titre, des champs, un grand résultat, et la
     * formule dessous. `compute` rend le résultat de la bibliothèque, `label`
     * le suffixe du grand nombre, `extras` les pastilles à ajouter.
     */
    const calcCard = ({ mode, title, controls, compute, suffix = '', extras = () => [] }) => {
      const big = h('div', {
        style: {
          fontSize: 'clamp(28px, 6vw, 46px)', fontWeight: '750', letterSpacing: '-.03em',
          lineHeight: '1.1', fontVariantNumeric: 'tabular-nums',
        },
      });
      const formulaLine = h('code', {
        style: {
          display: 'block', fontSize: '14px', color: 'var(--fg-muted)',
          overflowWrap: 'anywhere', lineHeight: '1.5',
        },
      });
      const chips = h('div.row');
      const copyBtnEl = h('button.btn.sm.ghost.icon', {
        type: 'button', icon: 'copy', title: t('ui.copy'),
        onclick: () => copy(formulaLine.textContent),
      });

      /* Les champs vont dans le menu du mode, à gauche ; la carte du résultat
         dans la zone de travail, à droite. */
      const inputs = wbGroup(title, ...controls);
      const card = h('section.card', {}, h('div.card-body.stack', {},
        h('h3', { text: title, style: { margin: '0', fontSize: '15px' } }),
        h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } }, big, copyBtnEl),
        h('div.stack.tight', { style: { gap: '4px' } },
          h('span', {
            text: t('pct.formula'),
            style: { fontSize: '11.5px', letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--fg-dim)', fontWeight: '700' },
          }),
          formulaLine),
        chips,
      ));

      const update = () => {
        const r = compute();
        chips.replaceChildren();
        if (!r.ok) {
          big.textContent = '-';
          formulaLine.textContent = t(`pct.err.${r.reason}`);
          return;
        }
        big.textContent = suffix ? `${fmt(r.value)} ${suffix}` : fmt(r.value);
        formulaLine.textContent = r.formula;
        for (const chip of extras(r)) chips.appendChild(chip);
      };

      cards.push({ mode, card, inputs, update });
      return card;
    };

    const chip = (text, cls = 'span.chip') => h(cls, { text });
    const signed = (n) => (n > 0 ? `+${fmt(n)}` : fmt(n));

    /* ------------------------- Les trois de base ------------------------- */
    const ofPercent = numberInput('ofPercent', '15', '%');
    const ofValue = numberInput('ofValue', '80');
    calcCard({
      mode: 'basic',
      title: t('pct.of.title'),
      controls: [
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.of.percent'), ofPercent.control)),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.of.value'), ofValue.control)),
      ],
      compute: () => percentOf({ percent: parseNumber(s.ofPercent), value: parseNumber(s.ofValue) }, fmt),
    });

    const fromPart = numberInput('fromPart', '12');
    const fromPercent = numberInput('fromPercent', '15', '%');
    calcCard({
      mode: 'basic',
      title: t('pct.from.title'),
      controls: [
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.from.part'), fromPart.control)),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.from.percent'), fromPercent.control)),
      ],
      compute: () => valueFromPercent({ part: parseNumber(s.fromPart), percent: parseNumber(s.fromPercent) }, fmt),
    });

    const sharePart = numberInput('sharePart', '12');
    const shareWhole = numberInput('shareWhole', '80');
    calcCard({
      mode: 'basic',
      title: t('pct.share.title'),
      suffix: '%',
      controls: [
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.share.part'), sharePart.control)),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.share.whole'), shareWhole.control)),
      ],
      compute: () => shareOf({ part: parseNumber(s.sharePart), whole: parseNumber(s.shareWhole) }, fmt),
    });

    /* ---------------------------- Variations ---------------------------- */
    const changeFrom = numberInput('changeFrom', '80');
    const changeTo = numberInput('changeTo', '90');
    calcCard({
      mode: 'variation',
      title: t('pct.change.title'),
      suffix: '%',
      controls: [
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.change.from'), changeFrom.control)),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.change.to'), changeTo.control)),
      ],
      compute: () => change({ from: parseNumber(s.changeFrom), to: parseNumber(s.changeTo) }, fmt),
      extras: (r) => [
        chip(t('pct.delta', { n: signed(r.delta) })),
        chip(t(r.value >= 0 ? 'pct.rise' : 'pct.fall'), r.value >= 0 ? 'span.chip.ok' : 'span.chip.warn'),
      ],
    });

    const applyValue = numberInput('applyValue', '80');
    const applyPercent = numberInput('applyPercent', '15', '%');
    const applyDirSeg = segmented(
      DIRECTIONS.map((d) => ({ value: d, label: t(`pct.dir.${d}`) })),
      s.applyDir, (d) => { s.applyDir = d; render(); });
    calcCard({
      mode: 'variation',
      title: t('pct.apply.title'),
      controls: [
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.apply.value'), applyValue.control)),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.apply.percent'), applyPercent.control)),
        applyDirSeg,
      ],
      compute: () => applyChange({
        value: parseNumber(s.applyValue), percent: parseNumber(s.applyPercent), direction: s.applyDir,
      }, fmt),
      extras: (r) => [chip(t('pct.delta', { n: signed(r.delta) }))],
    });

    const beforeFinal = numberInput('beforeFinal', '92');
    const beforePercent = numberInput('beforePercent', '15', '%');
    const beforeDirSeg = segmented(
      DIRECTIONS.map((d) => ({ value: d, label: t(`pct.dir.${d}`) })),
      s.beforeDir, (d) => { s.beforeDir = d; render(); });
    calcCard({
      mode: 'variation',
      title: t('pct.before.title'),
      controls: [
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.before.final'), beforeFinal.control)),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.before.percent'), beforePercent.control)),
        beforeDirSeg,
      ],
      compute: () => originalBefore({
        final: parseNumber(s.beforeFinal), percent: parseNumber(s.beforePercent), direction: s.beforeDir,
      }, fmt),
      extras: (r) => [chip(t('pct.delta', { n: signed(r.delta) }))],
    });

    /* -------------------------------- TVA -------------------------------- */
    const vatAmount = numberInput('vatAmount', '100');
    const vatRate = numberInput('vatRate', '20', '%');
    const vatModeSeg = segmented(
      VAT_MODES.map((m) => ({ value: m, label: t(`pct.vat.mode.${m}`) })),
      s.vatMode, (m) => { s.vatMode = m; render(); });
    const amountLabel = h('span');
    const quickRates = h('div.row', { style: { gap: 'var(--sp-2)' } },
      ...QUICK_RATES.map((r) => h('button.btn.sm.ghost', {
        type: 'button',
        text: `${fmt(Number(r))} %`,
        onclick: () => { s.vatRate = r; vatRate.el.value = r; render(); },
      })));
    calcCard({
      mode: 'vat',
      title: t('pct.vat.title'),
      controls: [
        h('div', { style: { flex: '1', minWidth: '140px' } }, field(amountLabel, vatAmount.control)),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.vat.rate'), vatRate.control)),
        vatModeSeg,
        quickRates,
      ],
      compute: () => {
        amountLabel.textContent = t(s.vatMode === 'remove' ? 'pct.vat.amountGross' : 'pct.vat.amountNet');
        return vat({ amount: parseNumber(s.vatAmount), rate: parseNumber(s.vatRate), mode: s.vatMode }, fmt);
      },
      extras: (r) => [
        chip(t('pct.vat.net', { n: fmt(r.net) })),
        chip(t('pct.vat.tax', { n: fmt(r.tax) }), 'span.chip.accent'),
        chip(t('pct.vat.gross', { n: fmt(r.gross) })),
      ],
    });

    /* -------------------------- Intérêts composés -------------------------- */
    const interestPrincipal = numberInput('interestPrincipal', '1000');
    const interestRate = numberInput('interestRate', '5', '%');
    const interestPeriods = numberInput('interestPeriods', '10');
    calcCard({
      mode: 'interest',
      title: t('pct.interest.title'),
      controls: [
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.interest.principal'), interestPrincipal.control)),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.interest.rate'), interestRate.control)),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('pct.interest.periods'), interestPeriods.control, t('pct.interest.periodsHint', { max: fmt(MAX_PERIODS) }))),
      ],
      compute: () => compound({
        principal: parseNumber(s.interestPrincipal),
        rate: parseNumber(s.interestRate),
        periods: parsePeriods(s.interestPeriods),
      }, fmt),
      extras: (r) => [
        chip(t('pct.interest.gain', { n: signed(r.interest) }), r.interest >= 0 ? 'span.chip.ok' : 'span.chip.warn'),
        chip(t('pct.interest.growth', { n: fmt((Math.pow(r.factor, parsePeriods(s.interestPeriods) ?? 0) - 1) * 100) })),
      ],
    });

    /* ------------------------------- Montage ------------------------------- */
    render = () => {
      const mode = MODES.includes(s.mode) ? s.mode : 'basic';
      for (const c of cards) {
        c.card.style.display = c.mode === mode ? '' : 'none';
        if (c.mode === mode) c.update();
      }
    };

    const initial = s.mode;
    const short = { basic: 'pct.tab.basic', interest: 'pct.tab.interest' };
    const wb = workbench({
      id: 'percentage',
      railWidth: 340,
      sections: [
        ...MODES.map((m) => ({
          id: m, label: t(short[m] || `pct.mode.${m}`), icon: 'percent',
          body: cards.filter((c) => c.mode === m).map((c) => c.inputs),
        })),
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('pct.hint') }) },
      ],
      // La zone de travail suit le mode ouvert ; l'aide laisse le dernier.
      onSelect: (id) => { if (MODES.includes(id)) { s.mode = id; render(); } },
      stage: h('div.stack', {}, ...cards.map((c) => c.card)),
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    if (MODES.includes(initial)) wb.select(initial);

    render();
  },
};
