/* Comparateur de temps d'exécution : ce module ne fait que brancher
   `lib/benchmark.js` sur le DOM. Tout passe par `h()` et `textContent`, les
   barres sont construites nœud par nœud en SVG, donc rien de ce qui est collé
   n'est jamais interprété comme du balisage. */

import { h, field, copy, download, toast, debounce } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  parseValues, compare, formatDuration, cleanName,
  UNITS, MAX_INPUT, MAX_VALUES, MAX_SERIES, MAX_NAME,
  toCsv, toMarkdown,
} from '../lib/benchmark.js';
import { workbench } from '../workbench.js';

const SVG = 'http://www.w3.org/2000/svg';

/* Le classement reste lisible : au-delà, les barres deviennent des cheveux. */
const MAX_BARS = 24;

const mono = { fontFamily: 'var(--font-mono)', fontSize: '12.5px' };

/** Une durée mise en mots, dans l'unité d'affichage retenue. */
const dur = (ns, unit) => {
  const f = formatDuration(ns, unit);
  return f ? `${num(Number(f.text))} ${t(`bench.unit.${f.unit}`)}` : '-';
};

/** L'écart relatif à la plus rapide : « référence », ou « +37 % ». */
const deltaText = (row) => {
  if (row.delta === null) return '-';
  if (row.delta === 0) return t('bench.baseline');
  const pct = row.delta * 100;
  return pct < 1000
    ? t('bench.slowerPct', { pct: num(Number(pct.toFixed(pct < 10 ? 1 : 0))) })
    : t('bench.slowerTimes', { times: num(Number(row.ratio.toFixed(1))) });
};

/** Une barre proportionnelle, en SVG : aucune image, aucune ressource externe. */
function barSvg(fraction, highlight) {
  const width = 240;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} 12`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'presentation');
  svg.style.width = '100%';
  svg.style.height = '12px';
  svg.style.display = 'block';

  const track = document.createElementNS(SVG, 'rect');
  track.setAttribute('x', '0'); track.setAttribute('y', '2');
  track.setAttribute('width', String(width)); track.setAttribute('height', '8');
  track.setAttribute('rx', '4'); track.setAttribute('fill', 'var(--surface-3)');

  const safe = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  const bar = document.createElementNS(SVG, 'rect');
  bar.setAttribute('x', '0'); bar.setAttribute('y', '2');
  bar.setAttribute('width', String(Math.max(2, safe * width))); bar.setAttribute('height', '8');
  bar.setAttribute('rx', '4');
  bar.setAttribute('fill', highlight ? 'var(--accent)' : 'var(--fg-dim)');

  svg.append(track, bar);
  return svg;
}

/** La table exportée : les mêmes colonnes que celle qui est affichée. */
const exportTable = (rows, unit) => ({
  headers: [
    t('bench.colSeries'), t('bench.colRank'), t('bench.colCount'), t('bench.colMean'),
    t('bench.colMedian'), t('bench.colMin'), t('bench.colMax'), t('bench.colStdev'), t('bench.colDelta'),
  ],
  rows: rows.map((r) => [
    r.name,
    r.rank === null ? '-' : String(r.rank),
    String(r.stats.count),
    dur(r.stats.mean, unit), dur(r.stats.median, unit),
    dur(r.stats.min, unit), dur(r.stats.max, unit), dur(r.stats.stdev, unit),
    deltaText(r),
  ]),
});

const defaultSeries = () => [
  { name: t('bench.sampleA'), text: t('bench.sampleAValues') },
  { name: t('bench.sampleB'), text: t('bench.sampleBValues') },
];

export default {
  id: 'bench-compare',
  mount(root) {
    const { s, save } = store('tool.bench-compare', {
      unit: 'ms', display: 'auto', series: defaultSeries(),
    });

    // Le `localStorage` est une entrée comme une autre : on relit la forme.
    if (!Array.isArray(s.series) || !s.series.length) s.series = defaultSeries();
    s.series = s.series.slice(0, MAX_SERIES).map((x) => ({
      name: typeof x?.name === 'string' ? x.name.slice(0, MAX_NAME) : '',
      text: typeof x?.text === 'string' ? x.text.slice(0, MAX_INPUT) : '',
    }));
    if (!UNITS.includes(s.unit)) s.unit = 'ms';

    const editors = h('div.stack.tight');
    const ranking = h('div.stack.tight');
    const table = h('div', { style: { overflowX: 'auto' } });
    const notes = h('p.note');

    let result = compare([]);
    let displayUnit = null;

    /* ------------------------------- Lecture ------------------------------- */

    const readAll = () => {
      const parsed = s.series.map((entry) => ({
        name: entry.name,
        parsed: parseValues(entry.text, { unit: s.unit }),
      }));
      result = compare(parsed.map((p) => ({ name: p.name, values: p.parsed.values })));
      result.rows.forEach((row, i) => { row.parsed = parsed[i].parsed; });
      displayUnit = s.display === 'auto' ? null : s.display;
    };

    /* ------------------------------ Classement ----------------------------- */

    const renderRanking = () => {
      if (!result.comparable) {
        ranking.replaceChildren(h('div.empty', { text: t('bench.noData') }));
        return;
      }
      const worst = result.slowest || 1;
      ranking.replaceChildren(...result.ranked.slice(0, MAX_BARS).map((row) => h('div.stack.tight', {
        style: { gap: '3px', paddingBottom: 'var(--sp-2)' },
      },
      h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline', justifyContent: 'space-between' } },
        h('span.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline', minWidth: '0' } },
          h('span.chip', { text: `#${row.rank}` }),
          h('strong', { text: row.name, style: { overflowWrap: 'anywhere' } })),
        h('span', { text: `${dur(row.stats.mean, displayUnit)} · ${deltaText(row)}`, style: { ...mono, color: 'var(--fg-dim)' } })),
      barSvg(row.stats.mean / worst, row.rank === 1))));
    };

    /* -------------------------------- Table -------------------------------- */

    const cell = (value) => h('td.mono', { text: value });

    const renderTable = () => {
      if (!result.rows.length) {
        table.replaceChildren(h('div.empty', { text: t('bench.noData') }));
        return;
      }
      const ordered = [...result.rows].sort((a, b) => {
        if (a.rank === null && b.rank === null) return a.index - b.index;
        if (a.rank === null) return 1;
        if (b.rank === null) return -1;
        return a.rank - b.rank;
      });
      table.replaceChildren(h('table.tbl', {},
        h('thead', {}, h('tr', {},
          h('th', { text: t('bench.colRank') }),
          h('th', { text: t('bench.colSeries') }),
          h('th', { text: t('bench.colCount') }),
          h('th', { text: t('bench.colMean') }),
          h('th', { text: t('bench.colMedian') }),
          h('th', { text: t('bench.colMin') }),
          h('th', { text: t('bench.colMax') }),
          h('th', { text: t('bench.colStdev') }),
          h('th', { text: t('bench.colDelta') }))),
        h('tbody', {}, ...ordered.map((row) => h('tr', {},
          h('td', { text: row.rank === null ? '-' : `#${row.rank}` }),
          h('td', {}, h('strong', { text: row.name, style: { overflowWrap: 'anywhere' } })),
          cell(num(row.stats.count)),
          cell(dur(row.stats.mean, displayUnit)),
          cell(dur(row.stats.median, displayUnit)),
          cell(dur(row.stats.min, displayUnit)),
          cell(dur(row.stats.max, displayUnit)),
          cell(dur(row.stats.stdev, displayUnit)),
          h('td', { text: deltaText(row), style: { color: 'var(--fg-dim)' } }))))));
    };

    const renderNotes = () => {
      const bad = result.rows.reduce((sum, r) => sum + (r.parsed?.invalidCount || 0), 0);
      const samples = result.rows.filter((r) => r.parsed?.invalid?.length).flatMap((r) => r.parsed.invalid).slice(0, 4);
      const detected = [...new Set(result.rows.flatMap((r) => r.parsed?.detectedUnits || []))];
      notes.textContent = [
        t('bench.summary', { series: num(result.comparable), values: num(result.rows.reduce((n, r) => n + r.stats.count, 0)) }),
        detected.length ? t('bench.detected', { units: detected.map((u) => t(`bench.unit.${u}`)).join(', ') }) : '',
        result.rows.some((r) => r.parsed?.decimalComma) ? t('bench.decimalComma') : '',
        bad ? t('bench.ignored', { n: num(bad), samples: samples.join(', ') }) : '',
        result.rows.some((r) => r.parsed?.capped) ? t('bench.capped', { n: num(MAX_VALUES) }) : '',
        result.rows.some((r) => r.parsed?.truncated) ? t('bench.truncated', { n: num(MAX_INPUT) }) : '',
      ].filter(Boolean).join(' ');
    };

    const renderResults = () => { readAll(); renderRanking(); renderTable(); renderNotes(); };

    /* Un gros collage se relit et se retrie à chaque frappe : la persistance
       reste immédiate, le calcul attend la fin du mot. */
    const scheduleResults = debounce(renderResults, 120);

    /* ------------------------------- Éditeurs ------------------------------ */

    const renderEditors = () => {
      editors.replaceChildren(...s.series.map((entry, i) => {
        const name = h('input', {
          type: 'text', maxlength: String(MAX_NAME), value: entry.name,
          placeholder: t('bench.namePlaceholder', { n: i + 1 }),
        });
        const values = h('textarea', {
          spellcheck: 'false', autocapitalize: 'off', rows: '5', maxlength: String(MAX_INPUT),
          placeholder: t('bench.valuesPlaceholder'), value: entry.text,
        });
        values.style.fontFamily = 'var(--font-mono)';

        const title = h('span', {
          text: cleanName(entry.name, t('bench.unnamed')),
          style: { flex: '1', overflowWrap: 'anywhere' },
        });

        name.addEventListener('input', () => {
          entry.name = name.value;
          title.textContent = cleanName(entry.name, t('bench.unnamed'));
          save(); scheduleResults();
        });
        values.addEventListener('input', () => { entry.text = values.value; save(); scheduleResults(); });

        return h('section.card', {},
          h('header.card-head', { style: { display: 'flex', gap: 'var(--sp-2)', alignItems: 'center' } },
            h('span.chip', { text: String(i + 1) }),
            title,
            h('button.btn.sm.ghost.icon', {
              type: 'button', icon: 'trash', title: t('bench.removeSeries'),
              disabled: s.series.length <= 1,
              onclick: () => {
                if (s.series.length <= 1) return;
                s.series.splice(i, 1); save(); renderEditors(); renderResults();
              },
            })),
          h('div.card-body.stack.tight', {},
            field(t('bench.name'), name),
            field(t('bench.values'), values, t('bench.valuesHint'))));
      }));
    };

    /* -------------------------------- Barre -------------------------------- */

    const unitSelect = h('select', {},
      ...UNITS.map((u) => h('option', { value: u, text: t(`bench.unitLong.${u}`), selected: u === s.unit })));
    unitSelect.addEventListener('change', () => {
      s.unit = UNITS.includes(unitSelect.value) ? unitSelect.value : 'ms';
      renderResults();
    });

    const displaySelect = h('select', {},
      h('option', { value: 'auto', text: t('bench.displayAuto'), selected: s.display === 'auto' }),
      ...UNITS.map((u) => h('option', { value: u, text: t(`bench.unitLong.${u}`), selected: u === s.display })));
    displaySelect.addEventListener('change', () => {
      s.display = displaySelect.value === 'auto' || UNITS.includes(displaySelect.value) ? displaySelect.value : 'auto';
      renderResults();
    });

    const addSeries = h('button.btn.sm', {
      type: 'button', icon: 'plus',
      onclick: () => {
        if (s.series.length >= MAX_SERIES) return toast(t('bench.maxSeries', { n: num(MAX_SERIES) }), 'err');
        s.series.push({ name: '', text: '' });
        save(); renderEditors(); renderResults();
        return undefined;
      },
    }, t('bench.addSeries'));

    const guard = (fn) => () => (result.rows.length ? fn() : toast(t('bench.nothing'), 'err'));

    const actions = [
      h('button.btn.sm', {
        type: 'button', icon: 'copy',
        onclick: guard(() => copy(toMarkdown(exportTable(result.rows, displayUnit)))),
      }, t('bench.copyMarkdown')),
      h('button.btn.sm.ghost', {
        type: 'button', icon: 'copy',
        onclick: guard(() => copy(toCsv(exportTable(result.rows, displayUnit)))),
      }, t('bench.copyCsv')),
      h('button.btn.sm.ghost', {
        type: 'button', icon: 'download',
        onclick: guard(() => download(t('bench.filename'), toCsv(exportTable(result.rows, displayUnit)), 'text/csv;charset=utf-8')),
      }, t('bench.downloadCsv')),
    ];

    /* --------------------------------- Vue --------------------------------- */

    const wb = workbench({
      id: 'bench-compare',
      railWidth: 340,
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'timer', body: [editors, addSeries] },
        {
          id: 'options', label: t('wb.sec.options'), icon: 'settings',
          body: [field(t('bench.inputUnit'), unitSelect, t('bench.inputUnitHint')), field(t('bench.displayUnit'), displaySelect)],
        },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p', { text: t('bench.note') }) },
      ],
      actions,
      stage: h('div.stack', {},
        h('section.card', {},
          h('header.card-head', { text: t('bench.ranking') }),
          h('div.card-body', {}, ranking)),
        h('section.card', {},
          h('header.card-head', { text: t('bench.details') }),
          h('div.card-body.stack.tight', {}, table, notes))),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    renderEditors();
    renderResults();
  },
};
