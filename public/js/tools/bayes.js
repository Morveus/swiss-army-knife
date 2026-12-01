/* Théorème de Bayes : la question posée en clair, et surtout la restitution.

   Le nombre seul ne convainc personne — d'où le tableau de contingence sur une
   population de référence et la grille de fréquences naturelles, toutes deux
   construites nœud par nœud, en SVG pour la grille. Le calcul est dans
   `lib/bayes.js`. */

import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { mathWorkbench, note } from '../math-ui.js';
import { t, num } from '../i18n.js';
import { parseNum, MAX_INPUT_LENGTH } from '../lib/numparse.js';
import {
  bayes, bayesFormula, naturalFrequencies, PRESETS, DEFAULT_POPULATION,
} from '../lib/bayes.js';

const SVG = 'http://www.w3.org/2000/svg';

/** Les quatre catégories, dans l'ordre où la grille les pose. */
const KEYS = ['truePositives', 'falsePositives', 'falseNegatives', 'trueNegatives'];
const COLORS = {
  truePositives: 'var(--accent)',
  falsePositives: 'var(--warn)',
  falseNegatives: 'var(--danger)',
  trueNegatives: 'var(--surface-3)',
};

const pct = (p) => (Number.isFinite(p) ? `${num(Number((p * 100).toFixed(4)))} %` : '-');
const people = (n) => (Number.isFinite(n) ? num(Number(n.toFixed(1))) : '-');

/** La grille de fréquences naturelles : une pastille par groupe de personnes. */
function frequencyGrid(cells) {
  const cols = 25;
  const total = cells.reduce((a, c) => a + c.count, 0);
  const rows = Math.max(1, Math.ceil(total / cols));
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${cols * 10} ${rows * 10}`);
  svg.setAttribute('role', 'img');
  svg.style.width = '100%';
  svg.style.display = 'block';
  const title = document.createElementNS(SVG, 'title');
  title.textContent = t('bayes.gridTitle');
  svg.appendChild(title);

  let i = 0;
  for (const { key, count } of cells) {
    for (let k = 0; k < count; k++, i++) {
      const c = document.createElementNS(SVG, 'circle');
      c.setAttribute('cx', String((i % cols) * 10 + 5));
      c.setAttribute('cy', String(Math.floor(i / cols) * 10 + 5));
      c.setAttribute('r', '3.4');
      c.setAttribute('fill', COLORS[key]);
      svg.appendChild(c);
    }
  }
  return svg;
}

export default {
  id: 'bayes',
  mount(root) {
    const { s } = store('tool.bayes', {
      prevalence: '0.1', sensitivity: '99', specificity: '99',
      population: String(DEFAULT_POPULATION),
    });
    for (const key of Object.keys(s)) {
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, MAX_INPUT_LENGTH) : '';
    }

    let render = () => {};
    const fields = [];
    const input = (key, placeholder, suffix = '%') => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT_LENGTH), placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.style.flex = '1';
      el.style.minWidth = '0';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      fields.push({ key, el });
      if (!suffix) return el;
      return h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'nowrap' } },
        el, h('span', { text: suffix, style: { color: 'var(--fg-muted)', fontWeight: '600' } }));
    };

    const big = h('div', {
      style: {
        fontSize: 'clamp(30px, 6vw, 50px)', fontWeight: '750', letterSpacing: '-.03em',
        lineHeight: '1.1', fontVariantNumeric: 'tabular-nums',
      },
    });
    const question = h('p', { style: { margin: '0', fontSize: '14px', color: 'var(--fg-muted)' } });
    const chips = h('div.row');
    const formula = h('code', {
      style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)', overflowWrap: 'anywhere' },
    });
    const tableHost = h('div.scroll-x');
    const grid = h('div');
    const legend = h('div.row', { style: { gap: 'var(--sp-3)', flexWrap: 'wrap' } });

    const presetRow = h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } },
      ...PRESETS.map((p) => h('button.btn.sm.ghost', {
        type: 'button', text: t(`bayes.preset.${p.id}`),
        onclick: () => {
          s.prevalence = String(p.prevalence * 100);
          s.sensitivity = String(p.sensitivity * 100);
          s.specificity = String(p.specificity * 100);
          render();
        },
      })));

    render = () => {
      for (const { key, el } of fields) if (document.activeElement !== el) el.value = s[key];
      const prevalence = parseNum(s.prevalence);
      const sensitivity = parseNum(s.sensitivity);
      const specificity = parseNum(s.specificity);
      const population = parseNum(s.population);

      chips.replaceChildren();
      tableHost.replaceChildren();
      grid.replaceChildren();
      legend.replaceChildren();

      const r = bayes({
        prevalence: prevalence === null ? NaN : prevalence / 100,
        sensitivity: sensitivity === null ? NaN : sensitivity / 100,
        specificity: specificity === null ? NaN : specificity / 100,
        population: population ?? DEFAULT_POPULATION,
      });
      if (!r.ok) {
        big.textContent = '-';
        question.textContent = t('bayes.question');
        formula.textContent = t('bayes.err.range');
        return;
      }

      big.textContent = r.ppv === null ? '-' : pct(r.ppv);
      question.textContent = t('bayes.question');
      formula.textContent = bayesFormula(r, (n) => num(Number(n.toFixed(6))));

      chips.append(...[
        h('span.chip.accent', { text: t('bayes.chip.ppv', { n: pct(r.ppv) }) }),
        h('span.chip', { text: t('bayes.chip.npv', { n: pct(r.npv) }) }),
        h('span.chip.warn', { text: t('bayes.chip.fpr', { n: pct(r.falsePositiveRate) }) }),
        h('span.chip.warn', { text: t('bayes.chip.fnr', { n: pct(r.falseNegativeRate) }) }),
        r.oneIn !== null && Number.isFinite(r.oneIn)
          ? h('span.chip', { text: t('bayes.chip.oneIn', { n: num(Number(r.oneIn.toFixed(1))) }) })
          : null,
      ].filter(Boolean));

      const tt = r.table;
      const head = h('tr', {},
        h('th', { text: t('bayes.col.blank') }),
        h('th', { text: t('bayes.col.affected') }),
        h('th', { text: t('bayes.col.unaffected') }),
        h('th', { text: t('bayes.col.total') }),
      );
      const body = [
        [t('bayes.row.positive'), tt.truePositives, tt.falsePositives, tt.positives],
        [t('bayes.row.negative'), tt.falseNegatives, tt.trueNegatives, tt.negatives],
        [t('bayes.col.total'), tt.affected, tt.unaffected, r.population],
      ].map(([label, a, b, c]) => h('tr', {},
        h('td', { text: label }),
        h('td.mono', { text: people(a) }),
        h('td.mono', { text: people(b) }),
        h('td.mono', { text: people(c) }),
      ));
      tableHost.appendChild(h('table.tbl', {}, h('thead', {}, head), h('tbody', {}, ...body)));

      grid.appendChild(frequencyGrid(naturalFrequencies(r, 500)));
      for (const key of KEYS) {
        legend.appendChild(h('span.chip', {},
          h('span', {
            style: {
              display: 'inline-block', width: '10px', height: '10px', borderRadius: '50%',
              background: COLORS[key], marginRight: '6px',
            },
          }),
          h('span', { text: `${t(`bayes.legend.${key}`)} · ${people(tt[key])}` }),
        ));
      }
    };

    const wb = mathWorkbench('bayes', {
      calcs: [{
        id: 'input', label: t('bayes.tableTitle'), icon: 'percent',
        inputs: [
          field(t('bayes.prevalence'), input('prevalence', '0.1'), t('bayes.prevalenceHint')),
          field(t('bayes.sensitivity'), input('sensitivity', '99'), t('bayes.sensitivityHint')),
          field(t('bayes.specificity'), input('specificity', '99'), t('bayes.specificityHint')),
          presetRow,
          field(t('bayes.population'), input('population', String(DEFAULT_POPULATION), '')),
        ],
        result: [
          question,
          h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
            big,
            h('button.btn.sm.ghost.icon', {
              type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(formula.textContent),
            })),
          chips,
          formula,
          h('h3.math-result-title', { text: t('bayes.tableTitle') }),
          tableHost,
          h('h3.math-result-title', { text: t('bayes.gridHeading') }),
          h('p', { style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' }, text: t('bayes.gridHint') }),
          grid, legend,
        ],
      }],
      help: [note(t('bayes.hint')), note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
