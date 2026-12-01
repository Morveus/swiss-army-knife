/* Aires et volumes : dix formes, et surtout la sortie utile.

   Le volume d'un cylindre n'a jamais servi à personne tel quel : ce qu'on veut
   savoir, c'est combien de litres, combien de pots de peinture, combien de
   sacs de béton, combien de tonnes de terre. Les conversions sont donc au
   même niveau que la forme, et chacune affiche l'hypothèse qu'elle prend —
   rendement, contenance, masse volumique — dans un champ qu'on peut corriger.

   Toute l'arithmétique est dans `lib/geometry.js`. */

import { h } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseNum } from '../lib/mathcore.js';
import {
  SHAPES, SHAPE_FIELDS, SOLIDS,
  solveShape, toLitres, paint, concreteBags, bulkMass,
} from '../lib/geometry.js';
import { num, numInput, stat, statGrid, formulaLine, errorLine, note, sanitizeState, mathWorkbench, fieldGrid } from '../math-ui.js';

/** Toutes les dimensions manipulées, pour que l'état ait une forme stable. */
const ALL_FIELDS = [...new Set(SHAPES.flatMap((sh) => SHAPE_FIELDS[sh]))];

export default {
  id: 'area-volume',
  mount(root) {
    const defaults = { shape: 'rectangle', coverage: '10', coats: '2', potSize: '2.5', bagYield: '17.5', density: '1.3' };
    for (const f of ALL_FIELDS) defaults[f] = '2';
    defaults.w = '4';
    defaults.h = '3';

    const { s } = store('tool.area-volume', defaults);
    sanitizeState(s, { shape: SHAPES });

    let render = () => {};

    const inputs = {};
    for (const f of ALL_FIELDS) {
      inputs[f] = numInput(s, f, {
        label: t(`geo.dim.${f}`),
        suffix: t('math.unit.metre'),
        onInput: () => render(),
      });
    }

    const dims = h('div.grid3');
    const results = statGrid();
    const formula = formulaLine();
    const error = errorLine();

    const shapePicker = h('div.row', { style: { gap: 'var(--sp-2)' } });
    const shapeButtons = new Map();
    for (const shape of SHAPES) {
      const btn = h('button.btn.sm.ghost', {
        type: 'button',
        text: t(`geo.shape.${shape}`),
        onclick: () => { s.shape = shape; render(); },
      });
      shapeButtons.set(shape, btn);
      shapePicker.appendChild(btn);
    }

    /* --------------------------- Les sorties utiles --------------------------- */
    const paintCoverage = numInput(s, 'coverage', { label: t('geo.paint.coverage'), suffix: 'm²/L', onInput: () => render() });
    const paintCoats = numInput(s, 'coats', { label: t('geo.paint.coats'), onInput: () => render() });
    const paintPot = numInput(s, 'potSize', { label: t('geo.paint.pot'), suffix: 'L', onInput: () => render() });
    const paintOut = statGrid();

    const bagYield = numInput(s, 'bagYield', { label: t('geo.concrete.yield'), suffix: 'L', onInput: () => render() });
    const density = numInput(s, 'density', { label: t('geo.bulk.density'), suffix: 't/m³', onInput: () => render() });
    const volumeOut = statGrid();
    const volumeCard = h('div.math-result', {},
      h('h3.math-result-title', { text: t('geo.volume.title') }),
      volumeOut);

    const paintCard = h('div.math-result', {},
      h('h3.math-result-title', { text: t('geo.paint.title') }),
      paintOut);

    render = () => {
      const shape = SHAPES.includes(s.shape) ? s.shape : 'rectangle';
      for (const [id, btn] of shapeButtons) btn.setAttribute('aria-pressed', String(id === shape));

      dims.replaceChildren(...SHAPE_FIELDS[shape].map((f) => inputs[f].el));

      const values = {};
      for (const f of SHAPE_FIELDS[shape]) values[f] = parseNum(s[f]);
      const r = solveShape(shape, values, num);

      results.replaceChildren();
      paintOut.replaceChildren();
      volumeOut.replaceChildren();

      if (!r.ok) {
        error.set(t(`geo.err.${r.reason}`));
        formula.set('');
        paintCard.style.display = 'none';
        volumeCard.style.display = 'none';
        return;
      }
      error.set('');
      formula.set(r.formula);

      const cells = [];
      if (Number.isFinite(r.area)) cells.push(stat(t('geo.out.area'), `${num(r.area)} m²`));
      if (Number.isFinite(r.perimeter)) cells.push(stat(t('geo.out.perimeter'), `${num(r.perimeter)} m`));
      if (Number.isFinite(r.volume)) cells.push(stat(t('geo.out.volume'), `${num(r.volume)} m³`));
      if (Number.isFinite(r.surface)) cells.push(stat(t('geo.out.surface'), `${num(r.surface)} m²`));
      if (Number.isFinite(r.slant)) cells.push(stat(t('geo.out.slant'), `${num(r.slant)} m`));
      results.append(...cells);

      // Peinture : la surface est celle de la forme, quelle qu'elle soit.
      const area = Number.isFinite(r.surface) ? r.surface : r.area;
      paintCard.style.display = Number.isFinite(area) ? '' : 'none';
      if (Number.isFinite(area)) {
        const p = paint({
          area,
          coverage: parseNum(s.coverage),
          coats: parseNum(s.coats),
          potSize: parseNum(s.potSize),
        }, num);
        paintOut.append(p.ok
          ? stat(t('geo.paint.litres'), `${num(p.litres, 2)} L`)
          : stat(t('geo.paint.litres'), '-'));
        if (p.ok) paintOut.append(stat(t('geo.paint.pots'), String(p.pots), 'ok'));
      }

      const isSolid = SOLIDS.has(shape) && Number.isFinite(r.volume);
      volumeCard.style.display = isSolid ? '' : 'none';
      if (isSolid) {
        const litres = toLitres(r.volume, num);
        const bags = concreteBags({ volume: r.volume, bagYield: parseNum(s.bagYield) }, num);
        const mass = bulkMass({ volume: r.volume, density: parseNum(s.density) }, num);
        volumeOut.append(
          stat(t('geo.volume.litres'), litres.ok ? `${num(litres.litres, 1)} L` : '-'),
          stat(t('geo.volume.bags'), bags.ok ? String(bags.bags) : '-'),
          stat(t('geo.volume.tonnes'), mass.ok ? `${num(mass.tonnes, 3)} t` : '-'),
        );
      }
    };

    const wb = mathWorkbench('area-volume', {
      calcs: [{
        id: 'shape', label: t('geo.shape.title'), tab: t('geo.tab.shape'), icon: 'ruler',
        inputs: [shapePicker, dims],
        result: [error.el, results, formula.el, paintCard, volumeCard],
      }],
      extra: [
        { id: 'paint', label: t('geo.tab.paint'), icon: 'palette', body: [note(t('geo.paint.hint')), fieldGrid(paintCoverage.el, paintCoats.el, paintPot.el)] },
        { id: 'volume', label: t('geo.tab.volume'), icon: 'archive', body: [note(t('geo.volume.hint')), fieldGrid(bagYield.el, density.el)] },
      ],
      help: [note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
