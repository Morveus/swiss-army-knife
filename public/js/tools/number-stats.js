/* Statistiques d'une liste de nombres.

   On colle une colonne sortie d'un tableur, ou une liste séparée par ce qu'on
   veut, et on obtient tout d'un coup — y compris les deux écarts-types, nommés
   tous les deux, parce que c'est la confusion la plus fréquente de la famille.

   À ne pas confondre avec les statistiques de texte, qui comptent caractères
   et mots : celui-ci ne mange que des nombres, et il dit lesquels il n'a pas
   su lire plutôt que de les avaler.

   L'histogramme est un SVG construit ici, nœud par nœud, sans bibliothèque et
   sans balisage interprété.

   Toute l'arithmétique est dans `lib/numstats.js`. */

import { h, copy } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { parseList, stats, histogram, MAX_TEXT_LENGTH } from '../lib/numstats.js';
import { num, stat, statGrid, chip, formulaLine, errorLine, note, mathWorkbench, fieldGrid } from '../math-ui.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Un nœud SVG : même discipline que `h`, aucune chaîne interprétée. */
function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** L'histogramme, dessiné à la main. Les classes viennent de la bibliothèque. */
function drawHistogram(buckets) {
  const width = 640;
  const height = 200;
  const pad = 24;
  const root = svg('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': t('nstat.histogram'),
    style: 'width:100%;height:auto;display:block',
  });
  if (buckets.length === 0) return root;

  const max = Math.max(...buckets.map((b) => b.count), 1);
  const slot = (width - 2 * pad) / buckets.length;

  root.appendChild(svg('line', {
    x1: pad, y1: height - pad, x2: width - pad, y2: height - pad,
    stroke: 'currentColor', 'stroke-opacity': '.25',
  }));

  buckets.forEach((b, i) => {
    const barHeight = (height - 2 * pad) * (b.count / max);
    const rect = svg('rect', {
      x: pad + i * slot + slot * 0.12,
      y: height - pad - barHeight,
      width: Math.max(1, slot * 0.76),
      height: Math.max(b.count > 0 ? 1 : 0, barHeight),
      rx: 2,
      fill: 'currentColor',
      'fill-opacity': '.7',
    });
    const title = svg('title');
    title.textContent = `[${num(b.from, 4)} ; ${num(b.to, 4)}] : ${b.count}`;
    rect.appendChild(title);
    root.appendChild(rect);
  });

  return root;
}

export default {
  id: 'number-stats',
  mount(root) {
    const { s } = store('tool.number-stats', { text: '12\n15\n9\n22\n15\n7\n18\n15\n30\n11' });
    if (typeof s.text !== 'string') s.text = '';
    s.text = s.text.slice(0, MAX_TEXT_LENGTH);

    const input = h('textarea', {
      rows: '10', spellcheck: 'false', autocomplete: 'off',
      placeholder: t('nstat.placeholder'),
      value: s.text,
      style: { fontVariantNumeric: 'tabular-nums' },
    });

    const summary = h('div.row');
    const results = statGrid();
    const spread = statGrid();
    const quartiles = statGrid();
    const chart = h('div', { style: { color: 'var(--accent, currentColor)' } });
    const rejected = h('div.stack.tight');
    const formula = formulaLine();
    const error = errorLine();

    const copyBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'copy', text: t('nstat.copy'),
      onclick: () => copy([...results.children, ...spread.children, ...quartiles.children]
        .map((c) => `${c.lastChild.textContent}\t${c.firstChild.textContent}`).join('\n')),
    });

    const render = () => {
      const parsed = parseList(s.text);
      summary.replaceChildren();
      rejected.replaceChildren();
      results.replaceChildren();
      spread.replaceChildren();
      quartiles.replaceChildren();
      chart.replaceChildren();

      summary.append(chip(t('nstat.read', { n: String(parsed.values.length) })));
      if (parsed.errorCount > 0) summary.append(chip(t('nstat.rejected', { n: String(parsed.errorCount) }), 'warn'));
      if (parsed.truncated) summary.append(chip(t('nstat.truncated'), 'warn'));

      for (const e of parsed.errors) {
        rejected.appendChild(h('code', {
          text: t('nstat.rejectedLine', { line: String(e.line), token: e.token }),
          style: { fontSize: '12.5px', color: 'var(--fg-muted)' },
        }));
      }

      const r = stats(parsed.values, num);
      if (!r.ok) {
        error.set(t(`nstat.err.${r.reason}`));
        formula.set('');
        copyBtn.disabled = true;
        return;
      }
      error.set('');
      formula.set(r.formula);
      copyBtn.disabled = false;

      results.append(
        stat(t('nstat.n'), num(r.n)),
        stat(t('nstat.sum'), num(r.sum)),
        stat(t('nstat.mean'), num(r.mean), 'ok'),
        stat(t('nstat.median'), num(r.median)),
        stat(t('nstat.mode'), r.modes.length ? r.modes.map((m) => num(m)).join(', ') : t('nstat.noMode')),
      );

      spread.append(
        stat(t('nstat.sampleStdDev'), r.sampleStdDev === null ? '-' : num(r.sampleStdDev)),
        stat(t('nstat.populationStdDev'), num(r.populationStdDev)),
        stat(t('nstat.sampleVariance'), r.sampleVariance === null ? '-' : num(r.sampleVariance)),
        stat(t('nstat.populationVariance'), num(r.populationVariance)),
        stat(t('nstat.min'), num(r.min)),
        stat(t('nstat.max'), num(r.max)),
        stat(t('nstat.range'), num(r.range)),
      );

      quartiles.append(
        stat(t('nstat.q1'), num(r.q1)),
        stat(t('nstat.q2'), num(r.median)),
        stat(t('nstat.q3'), num(r.q3)),
        stat(t('nstat.iqr'), num(r.iqr)),
        stat(t('nstat.outliers'),
          r.outliers.length ? r.outliers.slice(0, 12).map((v) => num(v)).join(', ') : t('nstat.noOutlier'),
          r.outliers.length ? 'danger' : ''),
      );

      chart.appendChild(drawHistogram(histogram(parsed.values)));
    };

    input.addEventListener('input', () => {
      s.text = input.value.slice(0, MAX_TEXT_LENGTH);
      render();
    });

    const wb = mathWorkbench('number-stats', {
      calcs: [{
        id: 'input', label: t('nstat.input'), icon: 'sigma',
        inputs: [note(t('nstat.hint')), input, summary, rejected, error.el],
        result: [
          h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
            h('h3.math-result-title', { text: t('nstat.central') }),
            copyBtn),
          results,
          h('h3.math-result-title', { text: t('nstat.dispersion') }),
          note(t('nstat.stddevNote')),
          spread,
          h('h3.math-result-title', { text: t('nstat.position') }),
          note(t('nstat.tukeyNote')),
          quartiles,
          formula.el,
          h('h3.math-result-title', { text: t('nstat.histogram') }),
          chart,
        ],
      }],
      help: [note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
