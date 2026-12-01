/* Loi d'Ohm, chute de tension et consommation électrique.

   Trois cartes. Le triangle `U · I · R · P` d'abord : deux valeurs saisies, les
   deux autres calculées, dans n'importe lequel des six couples. Puis la chute
   de tension dans un câble, avec la section minimale pour rester sous une
   chute donnée. Puis ce que coûte un appareil, à la journée, au mois, à
   l'année.

   Les sections proposées sont des ordres de grandeur, et l'outil le dit à
   l'endroit où on les lit : elles ne remplacent aucune norme d'installation.

   Toute l'arithmétique est dans `lib/electric.js`. */

import { h, segmented } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseNum } from '../lib/mathcore.js';
import {
  OHM_PARTS, RESISTIVITY, SECTIONS, PHASES,
  ohm, voltageDrop, minimumSection, consumption,
} from '../lib/electric.js';
import { num, money, numInput, stat, statGrid, chip, formulaLine, errorLine, note, sanitizeState, mathWorkbench, fieldGrid } from '../math-ui.js';

const MATERIALS = Object.keys(RESISTIVITY);

/** L'unité de chaque grandeur du triangle. */
const UNITS = { U: 'V', I: 'A', R: 'Ω', P: 'W' };

export default {
  id: 'ohm',
  mount(root) {
    const { s } = store('tool.ohm', {
      U: '230', I: '', R: '', P: '2300',
      length: '30', section: '2.5', current: '16', voltage: '230',
      maxPercent: '3', material: 'copper', phases: 'single',
      power: '100', hours: '8', price: '0.25',
    });
    sanitizeState(s, { material: MATERIALS, phases: PHASES });

    let render = () => {};

    /* -------------------------------- Ohm -------------------------------- */
    const ohmFields = {};
    for (const key of OHM_PARTS) {
      ohmFields[key] = numInput(s, key, {
        label: t(`ohm.field.${key}`), suffix: UNITS[key], onInput: () => render(),
      });
    }
    const ohmOut = statGrid();
    const ohmFormula = formulaLine();
    const ohmError = errorLine();
    const ohmCount = h('span.chip');

    /* -------------------------- Chute de tension -------------------------- */
    const length = numInput(s, 'length', { label: t('ohm.drop.length'), suffix: 'm', onInput: () => render() });
    const section = numInput(s, 'section', { label: t('ohm.drop.section'), suffix: 'mm²', onInput: () => render() });
    const current = numInput(s, 'current', { label: t('ohm.drop.current'), suffix: 'A', onInput: () => render() });
    const voltage = numInput(s, 'voltage', { label: t('ohm.drop.voltage'), suffix: 'V', onInput: () => render() });
    const maxPercent = numInput(s, 'maxPercent', { label: t('ohm.drop.maxPercent'), suffix: '%', onInput: () => render() });
    const materialSeg = segmented(MATERIALS.map((m) => ({ value: m, label: t(`ohm.material.${m}`) })),
      s.material, (m) => { s.material = m; render(); });
    const phaseSeg = segmented(PHASES.map((p) => ({ value: p, label: t(`ohm.phases.${p}`) })),
      s.phases, (p) => { s.phases = p; render(); });
    const dropOut = statGrid();
    const dropFormula = formulaLine();
    const dropError = errorLine();
    const sectionChips = h('div.row');

    /* ---------------------------- Consommation ---------------------------- */
    const power = numInput(s, 'power', { label: t('ohm.use.power'), suffix: 'W', onInput: () => render() });
    const hours = numInput(s, 'hours', { label: t('ohm.use.hours'), suffix: 'h/j', onInput: () => render() });
    const price = numInput(s, 'price', { label: t('ohm.use.price'), suffix: '/kWh', onInput: () => render() });
    const useOut = statGrid();
    const useFormula = formulaLine();
    const useError = errorLine();

    render = () => {
      /* Triangle : exactement deux valeurs. */
      const known = {};
      for (const key of OHM_PARTS) known[key] = s[key].trim() === '' ? null : parseNum(s[key]);
      const filled = OHM_PARTS.filter((k) => s[k].trim() !== '');
      ohmCount.textContent = t('ohm.given', { n: String(filled.length) });

      const r = ohm(known, num);
      ohmOut.replaceChildren();
      if (!r.ok) {
        ohmError.set(t(`ohm.err.${r.reason}`));
        ohmFormula.set('');
      } else {
        ohmError.set('');
        ohmFormula.set(r.formula);
        ohmOut.append(...OHM_PARTS.map((k) => stat(
          t(`ohm.field.${k}`), `${num(r[k], 4)} ${UNITS[k]}`,
          r.given.includes(k) ? '' : 'ok')));
      }

      /* Chute de tension et section minimale. */
      const material = MATERIALS.includes(s.material) ? s.material : 'copper';
      const phases = PHASES.includes(s.phases) ? s.phases : 'single';
      const shared = {
        length: parseNum(s.length), current: parseNum(s.current),
        voltage: parseNum(s.voltage), material, phases,
      };
      const drop = voltageDrop({ ...shared, section: parseNum(s.section) }, num);
      const min = minimumSection({ ...shared, maxPercent: parseNum(s.maxPercent) }, num);

      dropOut.replaceChildren();
      sectionChips.replaceChildren();
      if (!drop.ok) {
        dropError.set(t(`ohm.err.${drop.reason}`));
        dropFormula.set('');
      } else {
        dropError.set('');
        dropFormula.set(drop.formula);
        const limit = parseNum(s.maxPercent);
        dropOut.append(
          stat(t('ohm.drop.volts'), `${num(drop.drop, 3)} V`, 'ok'),
          stat(t('ohm.drop.percent'), `${num(drop.percent, 3)} %`,
            Number.isFinite(limit) && drop.percent > limit ? 'danger' : 'ok'),
          stat(t('ohm.drop.minSection'), min.ok ? `${num(min.section, 3)} mm²` : '-'),
          stat(t('ohm.drop.standard'), min.ok && min.standard ? `${num(min.standard)} mm²` : '-'),
        );
        if (min.ok && !min.standard) sectionChips.append(chip(t('ohm.drop.aboveTable'), 'warn'));
        else if (min.ok) sectionChips.append(chip(t('ohm.drop.orderOfMagnitude'), 'accent'));
      }

      /* Consommation. */
      const c = consumption({ power: parseNum(s.power), hoursPerDay: parseNum(s.hours), price: parseNum(s.price) }, num);
      useOut.replaceChildren();
      if (!c.ok) {
        useError.set(t(`ohm.err.${c.reason}`));
        useFormula.set('');
      } else {
        useError.set('');
        useFormula.set(c.formula);
        useOut.append(
          stat(t('ohm.use.daily'), `${num(c.dailyKwh, 3)} kWh`),
          stat(t('ohm.use.monthly'), `${num(c.monthlyKwh, 2)} kWh`),
          stat(t('ohm.use.yearly'), `${num(c.yearlyKwh, 1)} kWh`),
          stat(t('ohm.use.dailyCost'), money(c.dailyCost, 3)),
          stat(t('ohm.use.monthlyCost'), money(c.monthlyCost), 'ok'),
          stat(t('ohm.use.yearlyCost'), money(c.yearlyCost), 'ok'),
        );
      }
    };

    const sectionTable = h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } },
      ...SECTIONS.map((sec) => chip(`${num(sec)} mm²`)));

    const wb = mathWorkbench('ohm', {
      calcs: [
        {
          id: 'ohm', label: t('ohm.title'), tab: t('ohm.tab.ohm'), icon: 'calculator',
          inputs: [note(t('ohm.hint')), fieldGrid(OHM_PARTS.map((k) => ohmFields[k].el))],
          result: [h('div.row', {}, ohmCount), ohmError.el, ohmOut, ohmFormula.el],
        },
        {
          id: 'drop', label: t('ohm.drop.title'), tab: t('ohm.tab.drop'), icon: 'activity',
          inputs: [
            note(t('ohm.drop.hint')),
            h('div.row', {}, materialSeg),
            h('div.row', {}, phaseSeg),
            fieldGrid(length.el, section.el, current.el, voltage.el, maxPercent.el),
          ],
          result: [dropError.el, dropOut, sectionChips, dropFormula.el, note(t('ohm.drop.warning')), sectionTable],
        },
        {
          id: 'use', label: t('ohm.use.title'), tab: t('ohm.tab.use'), icon: 'clock',
          inputs: [note(t('ohm.use.hint')), fieldGrid(power.el, hours.el, price.el)],
          result: [useError.el, useOut, useFormula.el],
        },
      ],
      help: [note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
