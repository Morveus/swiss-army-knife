/* Escalier et formule de Blondel : la saisie, le classement des répartitions,
   et la coupe dessinée en SVG.

   Tout le calcul est dans `lib/stairs.js`. Il ne reste ici que la lecture des
   champs, la mise en mots des verdicts et l'affichage — construit nœud par
   nœud, jamais par `innerHTML`. */

import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { mathWorkbench, note } from '../math-ui.js';
import { t, num } from '../i18n.js';
import { parseNum, MAX_INPUT_LENGTH } from '../lib/numparse.js';
import {
  stairSolutions, blondelFormula, riseFormula,
  BLONDEL_MIN, BLONDEL_MAX, BLONDEL_IDEAL, HEADROOM_MIN,
} from '../lib/stairs.js';

const SVG = 'http://www.w3.org/2000/svg';

const fmt = (n) => (Number.isFinite(n) ? num(Number(n.toFixed(2))) : '-');

/** La coupe de la volée, dessinée à l'échelle. Aucune ressource externe. */
function flightSvg(s) {
  const steps = Math.min(s.steps, 40);
  const w = s.going * (steps - 1) || 1;
  const hgt = s.rise * steps || 1;
  const pad = Math.max(w, hgt) * 0.08;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `${-pad} ${-pad} ${w + pad * 2} ${hgt + pad * 2}`);
  svg.setAttribute('role', 'img');
  svg.style.width = '100%';
  svg.style.maxHeight = '260px';
  svg.style.display = 'block';

  const title = document.createElementNS(SVG, 'title');
  title.textContent = t('stairs.svgTitle', { steps: num(s.steps) });
  svg.appendChild(title);

  // Le profil en escalier, monté depuis le bas à gauche.
  let d = `M 0 ${hgt}`;
  for (let i = 0; i < steps; i++) {
    d += ` v ${-s.rise} h ${s.going}`;
  }
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'var(--accent)');
  path.setAttribute('stroke-width', String(Math.max(w, hgt) / 130));
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);

  // La ligne de foulée, qui montre la pente.
  const slope = document.createElementNS(SVG, 'line');
  slope.setAttribute('x1', '0'); slope.setAttribute('y1', String(hgt));
  slope.setAttribute('x2', String(w)); slope.setAttribute('y2', '0');
  slope.setAttribute('stroke', 'var(--fg-dim)');
  slope.setAttribute('stroke-width', String(Math.max(w, hgt) / 260));
  slope.setAttribute('stroke-dasharray', `${Math.max(w, hgt) / 40} ${Math.max(w, hgt) / 60}`);
  svg.appendChild(slope);
  return svg;
}

export default {
  id: 'stairs',
  mount(root) {
    const { s } = store('tool.stairs', {
      totalRise: '280', run: '', tremie: '', floorThickness: '25',
    });
    for (const key of Object.keys(s)) {
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, MAX_INPUT_LENGTH) : '';
    }

    let render = () => {};
    const input = (key, placeholder, suffix = 'cm') => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT_LENGTH), placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.style.flex = '1';
      el.style.minWidth = '0';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      return h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'nowrap' } },
        el, h('span', { text: suffix, style: { color: 'var(--fg-muted)', fontWeight: '600' } }));
    };

    const big = h('div', {
      style: {
        fontSize: 'clamp(26px, 5vw, 40px)', fontWeight: '750', letterSpacing: '-.03em',
        lineHeight: '1.1', fontVariantNumeric: 'tabular-nums',
      },
    });
    const verdict = h('div.row');
    const formula = h('code', {
      style: { display: 'block', fontSize: '14px', color: 'var(--fg-muted)', overflowWrap: 'anywhere' },
    });
    const stats = h('div.row', { style: { gap: 'var(--sp-3)', flexWrap: 'wrap' } });
    const drawing = h('div', { style: { marginTop: 'var(--sp-2)' } });
    const tableHost = h('div.scroll-x');

    const stat = (label, value) => h('div.stat', {},
      h('span.stat-label', { text: label }), h('span.stat-value', { text: value }));

    const gradeChip = (g) => h(
      g === 'comfort' ? 'span.chip.ok' : g === 'uncomfortable' ? 'span.chip.warn' : 'span.chip.danger',
      { text: t(`stairs.grade.${g}`) },
    );

    render = () => {
      const totalRise = parseNum(s.totalRise);
      const run = s.run.trim() === '' ? null : parseNum(s.run);
      const tremie = s.tremie.trim() === '' ? null : parseNum(s.tremie);
      const floorThickness = s.floorThickness.trim() === '' ? null : parseNum(s.floorThickness);

      const r = stairSolutions({
        totalRise: totalRise ?? NaN,
        run: s.run.trim() === '' ? null : (run ?? NaN),
        tremie: s.tremie.trim() === '' ? null : (tremie ?? NaN),
        floorThickness,
      });

      verdict.replaceChildren();
      stats.replaceChildren();
      drawing.replaceChildren();
      tableHost.replaceChildren();

      if (!r.ok || !r.best) {
        big.textContent = '-';
        formula.textContent = t(`stairs.err.${r.ok ? 'noSolution' : r.reason}`);
        return;
      }

      const b = r.best;
      big.textContent = t('stairs.headline', {
        steps: num(b.steps), rise: fmt(b.rise), going: fmt(b.going),
      });
      verdict.append(
        gradeChip(b.grade),
        h('span.chip', { text: t('stairs.blondelChip', { n: fmt(b.blondel) }) }),
      );
      formula.textContent = `${riseFormula(totalRise, b, fmt)}   ·   ${blondelFormula(b, fmt)}`;

      stats.append(
        stat(t('stairs.stat.steps'), num(b.steps)),
        stat(t('stairs.stat.treads'), num(b.treads)),
        stat(t('stairs.stat.rise'), `${fmt(b.rise)} cm`),
        stat(t('stairs.stat.going'), `${fmt(b.going)} cm`),
        stat(t('stairs.stat.run'), `${fmt(b.totalRun)} cm`),
        stat(t('stairs.stat.angle'), `${fmt(b.angle)}°`),
        stat(t('stairs.stat.flight'), `${fmt(b.flight)} cm`),
        b.headroom !== null
          ? stat(t('stairs.stat.headroom'), `${fmt(b.headroom)} cm`)
          : stat(t('stairs.stat.tremieNeeded'), `${fmt(b.tremieNeeded)} cm`),
      );
      if (b.headroom !== null && b.headroom < HEADROOM_MIN) {
        verdict.append(h('span.chip.warn', { text: t('stairs.headroomShort', { min: num(HEADROOM_MIN) }) }));
      }

      drawing.appendChild(flightSvg(b));

      const head = h('tr', {}, ...[
        'steps', 'rise', 'going', 'blondel', 'angle', 'run', 'grade',
      ].map((k) => h('th', { text: t(`stairs.col.${k}`) })));
      const rows = r.solutions.slice(0, 20).map((x) => h('tr', {},
        h('td.mono', { text: num(x.steps) }),
        h('td.mono', { text: fmt(x.rise) }),
        h('td.mono', { text: fmt(x.going) }),
        h('td.mono', { text: fmt(x.blondel) }),
        h('td.mono', { text: `${fmt(x.angle)}°` }),
        h('td.mono', { text: fmt(x.totalRun) }),
        h('td', {}, gradeChip(x.grade)),
      ));
      tableHost.appendChild(h('table.tbl', {}, h('thead', {}, head), h('tbody', {}, ...rows)));
    };

    const wb = mathWorkbench('stairs', {
      calcs: [
        {
          id: 'input', label: '', tab: t('wb.sec.input'), icon: 'ruler',
          inputs: [
            field(t('stairs.totalRise'), input('totalRise', '280'), t('stairs.totalRiseHint')),
            field(t('stairs.run'), input('run', ''), t('stairs.runHint')),
            field(t('stairs.tremie'), input('tremie', ''), t('stairs.tremieHint')),
            field(t('stairs.floorThickness'), input('floorThickness', '25')),
          ],
          result: [
            h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
              big,
              h('button.btn.sm.ghost.icon', {
                type: 'button', icon: 'copy', title: t('ui.copy'),
                onclick: () => copy(formula.textContent),
              })),
            verdict,
            h('div.stack.tight', { style: { gap: '4px' } },
              h('span', {
                text: t('pct.formula'),
                style: { fontSize: '11.5px', letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--fg-dim)', fontWeight: '700' },
              }),
              formula),
            stats,
            drawing,
          ],
        },
        {
          id: 'table', label: t('stairs.tableTitle'), tab: t('stairs.tab.table'), icon: 'checklist',
          inputs: [h('p', {
            style: { fontSize: '12px', color: 'var(--fg-dim)', margin: '0' },
            text: t('stairs.tableHint', { min: num(BLONDEL_MIN), max: num(BLONDEL_MAX), ideal: num(BLONDEL_IDEAL) }),
          })],
          result: [tableHost],
        },
      ],
      help: [note(t('stairs.hint')), note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
