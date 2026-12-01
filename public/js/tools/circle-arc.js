/* Cercle et arc : deux grandeurs connues, toutes les autres calculées.

   Le cas qui sert vraiment est en haut de l'écran : la corde et la flèche,
   mesurées au mètre ruban sur une pièce existante, qui donnent le rayon. Le
   reste est le même solveur, ouvert à n'importe quelle paire.

   Le schéma est un SVG construit par le code, coté. Aucune ressource externe,
   aucun balisage injecté. */

import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { parseNum, MAX_INPUT_LENGTH } from '../lib/numparse.js';
import { solveCircle, chordSagittaFormula, QUANTITIES, NEEDED } from '../lib/circle.js';
import { mathWorkbench, note } from '../math-ui.js';

const SVG = 'http://www.w3.org/2000/svg';

const fmt = (n) => (Number.isFinite(n) ? num(Number(n.toFixed(4))) : '-');

/** Le schéma : l'arc, sa corde, sa flèche, son angle. Coté. */
function arcSvg(sol) {
  const w = 460; const hgt = 300;
  const r = 110;
  const cx = w / 2; const cy = hgt / 2 + 30;
  const theta = Math.min(sol.angleRad, Math.PI * 2 - 1e-6);
  const a0 = -Math.PI / 2 - theta / 2;
  const a1 = -Math.PI / 2 + theta / 2;
  const p = (a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const [x0, y0] = p(a0); const [x1, y1] = p(a1);

  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('role', 'img');
  svg.style.width = '100%';
  svg.style.display = 'block';
  const title = document.createElementNS(SVG, 'title');
  title.textContent = t('circ.svgTitle');
  svg.appendChild(title);

  const add = (name, attrs) => {
    const el = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    svg.appendChild(el);
    return el;
  };

  // Le cercle complet en pointillé, puis l'arc en trait plein.
  add('circle', { cx, cy, r, fill: 'none', stroke: 'var(--border)', 'stroke-width': 1, 'stroke-dasharray': '4 5' });
  add('path', {
    d: `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${theta > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    fill: 'none', stroke: 'var(--accent)', 'stroke-width': 3,
  });
  // La corde, et la flèche entre son milieu et l'arc.
  add('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke: 'var(--fg)', 'stroke-width': 1.6 });
  const mx = (x0 + x1) / 2; const my = (y0 + y1) / 2;
  const [ax, ay] = p(-Math.PI / 2);
  add('line', { x1: mx, y1: my, x2: ax, y2: ay, stroke: 'var(--warn)', 'stroke-width': 1.6 });
  // Les deux rayons.
  for (const [px, py] of [[x0, y0], [x1, y1]]) {
    add('line', { x1: cx, y1: cy, x2: px, y2: py, stroke: 'var(--fg-dim)', 'stroke-width': 1, 'stroke-dasharray': '3 4' });
  }
  add('circle', { cx, cy, r: 3, fill: 'var(--fg-dim)' });

  const label = (x, y, text, fill) => {
    const el = document.createElementNS(SVG, 'text');
    el.setAttribute('x', String(x)); el.setAttribute('y', String(y));
    el.setAttribute('fill', fill); el.setAttribute('font-size', '12');
    el.setAttribute('text-anchor', 'middle');
    el.textContent = text;
    svg.appendChild(el);
  };
  label(mx, my + 16, `${t('circ.q.chord')} ${fmt(sol.chord)}`, 'var(--fg)');
  label((mx + ax) / 2 + 44, (my + ay) / 2 + 4, `${t('circ.q.sagitta')} ${fmt(sol.sagitta)}`, 'var(--warn)');
  label(cx, cy + 22, `${t('circ.q.radius')} ${fmt(sol.radius)}`, 'var(--fg-dim)');
  label(cx, 22, `${t('circ.q.angle')} ${fmt(sol.angle)}°   ${t('circ.q.arc')} ${fmt(sol.arc)}`, 'var(--accent)');
  return svg;
}

export default {
  id: 'circle-arc',
  mount(root) {
    const defaults = { chord: '120', sagitta: '20' };
    const { s } = store('tool.circle-arc', Object.fromEntries(
      QUANTITIES.map((q) => [q, defaults[q] ?? '']),
    ));
    for (const q of QUANTITIES) {
      s[q] = typeof s[q] === 'string' ? s[q].slice(0, MAX_INPUT_LENGTH) : '';
    }

    let render = () => {};
    const fields = new Map();
    const makeInput = (q) => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT_LENGTH), placeholder: '', value: s[q],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.addEventListener('input', () => { s[q] = el.value; render(); });
      fields.set(q, el);
      return el;
    };

    const grid = h('div.grid2', {}, ...QUANTITIES.map((q) => h('div', {},
      field(t(`circ.label.${q}`), makeInput(q), t(`circ.unit.${q}`)))));

    const big = h('div', {
      style: {
        fontSize: 'clamp(24px, 4.5vw, 38px)', fontWeight: '750', letterSpacing: '-.02em',
        fontVariantNumeric: 'tabular-nums',
      },
    });
    const chips = h('div.row');
    const formula = h('code', {
      style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)', overflowWrap: 'anywhere' },
    });
    const tableHost = h('div.scroll-x');
    const drawing = h('div');
    const status = h('p', { style: { margin: '0', fontSize: '13px', color: 'var(--fg-muted)' } });

    const clearAll = () => {
      for (const q of QUANTITIES) { s[q] = ''; fields.get(q).value = ''; }
      render();
    };

    render = () => {
      chips.replaceChildren();
      tableHost.replaceChildren();
      drawing.replaceChildren();

      const known = {};
      let filled = 0;
      for (const q of QUANTITIES) {
        if (s[q].trim() === '') continue;
        filled++;
        const v = parseNum(s[q]);
        if (v !== null) known[q] = v;
      }
      // Un champ saisi mais illisible ne doit pas passer pour un champ vide.
      if (filled !== Object.keys(known).length) {
        big.textContent = '-';
        status.textContent = t('circ.err.number');
        formula.textContent = '';
        return;
      }

      const r = solveCircle(known);
      if (!r.ok) {
        big.textContent = '-';
        status.textContent = t(`circ.err.${r.reason}`, { n: num(NEEDED) });
        formula.textContent = '';
        return;
      }

      const sol = r.solutions[0];
      big.textContent = `${t('circ.q.radius')} ${fmt(sol.radius)}`;
      status.textContent = r.solutions.length > 1 ? t('circ.twoSolutions') : t('circ.oneSolution');
      chips.append(
        h('span.chip.accent', { text: t('circ.chip.angle', { n: fmt(sol.angle) }) }),
        h('span.chip', { text: t('circ.chip.arc', { n: fmt(sol.arc) }) }),
        h('span.chip', { text: t('circ.chip.chord', { n: fmt(sol.chord) }) }),
        h('span.chip', { text: t('circ.chip.sagitta', { n: fmt(sol.sagitta) }) }),
      );

      formula.textContent = known.chord !== undefined && known.sagitta !== undefined
        ? chordSagittaFormula(known.chord, known.sagitta, fmt)
        : t('circ.formulaGeneric');

      const rows = ['radius', 'diameter', 'circumference', 'angle', 'arc', 'chord',
        'sagitta', 'sectorArea', 'segmentArea', 'area', 'apothem'];
      tableHost.appendChild(h('table.tbl', {},
        h('thead', {}, h('tr', {},
          h('th', { text: t('circ.col.quantity') }),
          ...r.solutions.map((_, i) => h('th', { text: t('circ.col.solution', { n: num(i + 1) }) })))),
        h('tbody', {}, ...rows.map((k) => h('tr', {},
          h('td', { text: t(`circ.label.${k}`) }),
          ...r.solutions.map((x) => h('td.mono', { text: fmt(x[k]) })),
        )))));

      drawing.appendChild(arcSvg(sol));
    };

    const wb = mathWorkbench('circle-arc', {
      calcs: [{
        id: 'input', label: t('circ.inputs'), icon: 'compass',
        inputs: [grid, status],
        result: [
          h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
            big,
            h('button.btn.sm.ghost.icon', {
              type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(formula.textContent),
            })),
          chips, formula, drawing, tableHost,
        ],
      }],
      actions: h('button.btn', { type: 'button', onclick: clearAll }, h('span', { icon: 'trash' }), t('circ.clear')),
      help: [
        h('div.wb-group-title', { text: t('circ.workshop.title') }),
        note(t('circ.workshop.text')),
        note(t('circ.hint')),
        note(t('math.privacy')),
      ],
    });
    root.append(wb.el);

    render();
  },
};
