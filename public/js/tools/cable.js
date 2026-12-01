/* Calculateur de câble : tension et intensité selon la section et la longueur.

   On part du câble qu'on a (matériau, section, longueur) et de ce qu'on veut
   y faire passer (un courant, ou une puissance sous une tension), et on lit
   ce qui en découle : la chute, la tension qui arrive vraiment au bout, ce
   que le câble dissipe, le courant qu'il accepte sous la chute admise, la
   longueur qu'on peut lui donner, et l'intensité admissible de sa section.
   Puis le même tableau pour toutes les sections normalisées, pour choisir.

   Les repères sont des ordres de grandeur, et l'outil le dit à l'endroit où
   on les lit : ils ne remplacent aucune norme d'installation.

   Toute l'arithmétique est dans `lib/cable.js`. */

import { h, segmented } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseNum } from '../lib/mathcore.js';
import {
  RESISTIVITY, SECTIONS, SYSTEMS, LOADS,
  cable, sectionTable, currentFromPower,
} from '../lib/cable.js';
import { num, numInput, stat, statGrid, chip, formulaLine, errorLine, note, table, sanitizeState, mathWorkbench, fieldGrid } from '../math-ui.js';

const MATERIALS = Object.keys(RESISTIVITY);

/** La tension nominale usuelle de chaque régime, proposée au changement. */
const USUAL_VOLTAGE = { dc: '12', single: '230', three: '400' };

export default {
  id: 'cable',
  mount(root) {
    const { s } = store('tool.cable', {
      system: 'single', load: 'current', material: 'copper',
      voltage: '230', length: '30', section: '2.5',
      current: '16', power: '3680', maxPercent: '3',
    });
    sanitizeState(s, { system: SYSTEMS, load: LOADS, material: MATERIALS });

    let render = () => {};

    /* ------------------------------ Saisie ------------------------------ */
    const systemSeg = segmented(SYSTEMS.map((v) => ({ value: v, label: t(`cable.system.${v}`) })),
      s.system, (v) => {
        /* Passer de 230 V à 400 V à la main est la faute qu'on fait à chaque
           fois : la tension usuelle du régime est proposée, et reste
           modifiable. */
        if (s.voltage === USUAL_VOLTAGE[s.system]) voltage.set(USUAL_VOLTAGE[v]);
        s.system = v;
        render();
      });
    const materialSeg = segmented(MATERIALS.map((m) => ({ value: m, label: t(`cable.material.${m}`) })),
      s.material, (m) => { s.material = m; render(); });
    const loadSeg = segmented(LOADS.map((v) => ({ value: v, label: t(`cable.load.${v}`) })),
      s.load, (v) => { s.load = v; render(); });

    const voltage = numInput(s, 'voltage', { label: t('cable.field.voltage'), suffix: 'V', onInput: () => render() });
    const length = numInput(s, 'length', { label: t('cable.field.length'), suffix: 'm', hint: t('cable.field.lengthHint'), onInput: () => render() });
    const section = numInput(s, 'section', { label: t('cable.field.section'), suffix: 'mm²', onInput: () => render() });
    const current = numInput(s, 'current', { label: t('cable.field.current'), suffix: 'A', onInput: () => render() });
    const power = numInput(s, 'power', { label: t('cable.field.power'), suffix: 'W', onInput: () => render() });
    const maxPercent = numInput(s, 'maxPercent', { label: t('cable.field.maxPercent'), suffix: '%', hint: t('cable.field.maxPercentHint'), onInput: () => render() });

    /* Les sections normalisées, en un clic : la pastille pose la valeur dans
       le champ, qui reste libre pour une section hors table. */
    const sectionChips = h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } },
      ...SECTIONS.map((sec) => h('button.chip', {
        type: 'button', text: `${num(sec)} mm²`, style: { cursor: 'pointer', font: 'inherit' },
        dataset: { section: String(sec) },
        onclick: () => { section.set(String(sec)); render(); },
      })));

    const loadCell = h('div');
    const derived = h('p.note', { style: { margin: '0' } });

    /* ----------------------------- Résultats ----------------------------- */
    const out = statGrid();
    const flags = h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } });
    const formula = formulaLine();
    const error = errorLine();
    const tableWrap = h('div');

    render = () => {
      const system = SYSTEMS.includes(s.system) ? s.system : 'single';
      const material = MATERIALS.includes(s.material) ? s.material : 'copper';
      const load = LOADS.includes(s.load) ? s.load : 'current';

      loadCell.replaceChildren(load === 'power' ? power.el : current.el);

      const U = parseNum(s.voltage);
      let I = parseNum(s.current);
      derived.textContent = '';
      if (load === 'power') {
        const fromPower = currentFromPower({ power: parseNum(s.power), voltage: U, system });
        I = fromPower.ok ? fromPower.current : Number.NaN;
        if (fromPower.ok) derived.textContent = t('cable.derivedCurrent', { i: num(I, 3) });
      }

      const params = {
        length: parseNum(s.length), section: parseNum(s.section), voltage: U,
        current: I, maxPercent: parseNum(s.maxPercent), material, system,
      };
      const r = cable(params, num);

      out.replaceChildren();
      flags.replaceChildren();
      tableWrap.replaceChildren();
      for (const b of sectionChips.children) {
        b.setAttribute('aria-pressed', String(Number(b.dataset.section) === params.section));
        b.classList.toggle('accent', Number(b.dataset.section) === params.section);
      }

      if (!r.ok) {
        error.set(t(`cable.err.${r.reason}`));
        formula.set('');
        return;
      }
      error.set('');
      formula.set(r.formula);

      const overDrop = r.percent > params.maxPercent;
      const overAmpacity = r.ampacity !== null && params.current > r.ampacity;
      out.append(
        stat(t('cable.out.drop'), `${num(r.drop, 3)} V`, overDrop ? 'danger' : 'ok'),
        stat(t('cable.out.percent'), `${num(r.percent, 2)} %`, overDrop ? 'danger' : 'ok'),
        stat(t('cable.out.arrival'), `${num(r.arrival, 2)} V`, overDrop ? 'danger' : 'ok'),
        stat(t('cable.out.loss'), `${num(r.loss, 2)} W`),
        stat(t('cable.out.efficiency'), `${num(r.efficiency, 2)} %`),
        stat(t('cable.out.loop'), `${num(r.loop, 4)} Ω`),
        stat(t('cable.out.maxCurrent'), `${num(r.maxCurrent, 2)} A`, 'ok'),
        stat(t('cable.out.maxLength'), r.maxLength === null ? '-' : `${num(r.maxLength, 1)} m`, 'ok'),
        stat(t('cable.out.ampacity'), r.ampacity === null ? t('cable.ampacity.none') : `${num(r.ampacity)} A`,
          overAmpacity ? 'danger' : ''),
      );
      if (overDrop) flags.append(chip(t('cable.flag.overDrop', { p: num(params.maxPercent, 2) }), 'danger'));
      if (overAmpacity) flags.append(chip(t('cable.flag.overAmpacity'), 'danger'));
      if (r.ampacity === null) flags.append(chip(t('cable.flag.noAmpacity'), 'warn'));
      if (!overDrop && !overAmpacity && r.ampacity !== null) flags.append(chip(t('cable.flag.fine'), 'ok'));

      /* Le tableau par section. */
      const rows = sectionTable(params, num).map((row) => {
        if (!row.ok) return [`${num(row.section)} mm²`, '-', '-', '-', '-', '-'];
        const dropMark = row.withinDrop ? '✓' : '✗';
        const ampMark = row.withinAmpacity === null ? '' : row.withinAmpacity ? ' ✓' : ' ✗';
        return [
          `${num(row.section)} mm²`,
          `${num(row.drop, 2)} V`,
          `${num(row.percent, 2)} % ${dropMark}`,
          `${num(row.arrival, 1)} V`,
          `${num(row.maxCurrent, 1)} A`,
          row.ampacity === null ? t('cable.ampacity.none') : `${num(row.ampacity)} A${ampMark}`,
        ];
      });
      tableWrap.append(table([
        t('cable.table.section'), t('cable.table.drop'), t('cable.table.percent'),
        t('cable.table.arrival'), t('cable.table.maxCurrent'), t('cable.table.ampacity'),
      ], rows));
    };

    const wb = mathWorkbench('cable', {
      calcs: [
        {
          id: 'cable', label: t('cable.title'), tab: t('cable.tab.cable'), icon: 'activity',
          inputs: [
            note(t('cable.hint')),
            h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } }, systemSeg, materialSeg, loadSeg),
            fieldGrid(voltage.el, length.el, section.el),
            sectionChips,
            fieldGrid(loadCell, maxPercent.el),
          ],
          result: [derived, error.el, out, flags, formula.el, note(t('cable.warning'))],
        },
        {
          id: 'table', label: t('cable.table.title'), tab: t('cable.tab.table'), icon: 'book',
          inputs: [note(t('cable.table.hint'))],
          result: [tableWrap],
        },
      ],
      help: [note(t('cable.warning')), note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
