import { h, field, output, copy, toast, download, toggleRow, segmented } from '../ui.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  createReader, detectDelimiter, splitHeader, toCsv, rowsToObjects, rowsToArrays,
  jsonToRows, toMarkdown, parseMarkdown, CsvError, LIMITS,
} from '../lib/csv.js';

const FORMATS = ['csv', 'json', 'markdown'];
const DELIMS = { auto: null, comma: ',', semicolon: ';', tab: '\t', pipe: '|' };
const QUOTES = { double: '"', single: "'" };

/** Le tableau d'aperçu est plafonné : au-delà, on convertit tout mais on ne
    dessine que le début — un million de cellules dans le DOM ne sert personne. */
const PREVIEW_ROWS = 200;

const yieldToUi = () => new Promise((resolve) => { setTimeout(resolve, 0); });

export default {
  id: 'csv',
  mount(root) {
    const { s } = store('tool.csv', {
      input: '', from: 'csv', to: 'json',
      header: true, delimiter: 'auto', quote: 'double', shape: 'objects', typed: false,
    });
    if (!FORMATS.includes(s.from)) s.from = 'csv';
    if (!FORMATS.includes(s.to)) s.to = 'json';
    if (!(s.delimiter in DELIMS)) s.delimiter = 'auto';
    if (!(s.quote in QUOTES)) s.quote = 'double';
    if (s.shape !== 'arrays') s.shape = 'objects';

    const out = output(t('csv.empty'));
    const status = h('div.row');
    const preview = h('div.scroll-x');
    const ta = h('textarea', { class: 'tall', spellcheck: 'false', value: s.input });

    /* Un jeton par conversion : une frappe pendant un gros fichier abandonne
       la conversion en cours au lieu de laisser deux rendus se doubler. */
    let token = 0;

    /** Aperçu construit cellule par cellule : rien ne devient du balisage. */
    function drawPreview(header, rows) {
      const shown = rows.slice(0, PREVIEW_ROWS);
      const table = h('table.tbl', {},
        h('thead', {}, h('tr', {}, ...header.map((name) => h('th', { text: String(name) })))),
        h('tbody', {}, ...shown.map((row) => h('tr', {},
          ...header.map((_, k) => h('td.mono', { text: k < row.length ? String(row[k]) : '' })),
        ))),
      );
      preview.replaceChildren(table);
      return shown.length;
    }

    /** Lecture CSV par morceaux : le fil principal reprend la main entre deux
        paquets d'enregistrements, donc l'onglet ne fige jamais. */
    async function readCsv(text, mine) {
      const quote = QUOTES[s.quote];
      const delimiter = DELIMS[s.delimiter] || detectDelimiter(text, { quote });
      const reader = createReader(text, { delimiter, quote });
      while (reader.step(2000)) {
        await yieldToUi();
        if (token !== mine) return null;
      }
      const { header, body } = splitHeader(reader.rows, s.header);
      return { header, rows: body, named: !!s.header, delimiter };
    }

    function readJson(text) {
      let data;
      try { data = JSON.parse(text); }
      catch (e) { throw new CsvError(e.message); }
      const { header, rows, skipped } = jsonToRows(data);
      return { header, rows, named: true, skipped };
    }

    function readMarkdown(text) {
      const { header, rows, align } = parseMarkdown(text);
      return { header, rows, named: true, align };
    }

    function write(table) {
      const delimiter = DELIMS[s.delimiter] || ',';
      const quote = QUOTES[s.quote];
      if (s.to === 'csv') {
        const rows = table.named ? [table.header, ...table.rows] : table.rows;
        return toCsv(rows, { delimiter, quote });
      }
      if (s.to === 'markdown') return toMarkdown(table.header, table.rows, { align: table.align });
      if (s.shape === 'arrays') {
        return JSON.stringify(rowsToArrays(table.header, table.rows, {
          typed: s.typed, withHeader: table.named,
        }), null, 2);
      }
      const { objects, skipped } = rowsToObjects(table.header, table.rows, { typed: s.typed });
      table.skipped = [...(table.skipped || []), ...skipped];
      return JSON.stringify(objects, null, 2);
    }

    async function render() {
      const mine = ++token;
      status.replaceChildren();
      ta.placeholder = t(`csv.placeholder.${s.from}`);
      const text = ta.value;
      if (!text.trim()) { out.set(''); preview.replaceChildren(); return; }
      if (text.length > LIMITS.chars) {
        out.set(t('csvlib.tooLarge', { max: LIMITS.chars }), true);
        preview.replaceChildren();
        status.appendChild(h('span.chip.danger', { text: t('csv.refused') }));
        return;
      }

      try {
        let table;
        if (s.from === 'csv') table = await readCsv(text, mine);
        else if (s.from === 'json') table = readJson(text);
        else table = readMarkdown(text);
        if (!table || token !== mine) return;

        const result = write(table);
        out.set(result);
        const drawn = drawPreview(table.header, table.rows);

        status.append(
          h('span.chip.ok', { text: t('csv.ok') }),
          h('span.chip', { text: t('csv.rows', { n: num(table.rows.length) }) }),
          h('span.chip', { text: t('csv.columns', { n: num(table.header.length) }) }),
          h('span.chip', { text: t('csv.bytes', { n: num(new Blob([result]).size) }) }),
        );
        if (s.from === 'csv' && s.delimiter === 'auto') {
          status.appendChild(h('span.chip', {
            text: t('csv.detected', { sep: table.delimiter === '\t' ? t('csv.sep.tab') : table.delimiter }),
          }));
        }
        if (drawn < table.rows.length) {
          status.appendChild(h('span.chip', { text: t('csv.previewCapped', { n: num(drawn) }) }));
        }
        if (table.skipped && table.skipped.length) {
          status.appendChild(h('span.chip.danger', { text: t('csv.skipped', { keys: table.skipped.join(', ') }) }));
        }
      } catch (e) {
        if (token !== mine) return;
        out.set(e && e.message ? e.message : String(e), true);
        preview.replaceChildren();
        status.appendChild(h('span.chip.danger', {
          text: e instanceof CsvError ? t('csv.refused') : t('csv.failed'),
        }));
      }
    }

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const pick = (key, entries) => {
      const sel = h('select', {}, ...entries.map(([value, label]) => h('option', {
        value, text: t(label), selected: s[key] === value,
      })));
      sel.addEventListener('change', () => { s[key] = sel.value; render(); });
      return sel;
    };

    const fromSel = pick('from', FORMATS.map((f) => [f, `csv.fmt.${f}`]));
    const toSel = pick('to', FORMATS.map((f) => [f, `csv.fmt.${f}`]));
    const delimSel = pick('delimiter', Object.keys(DELIMS).map((k) => [k, `csv.delim.${k}`]));
    const quoteSel = pick('quote', Object.keys(QUOTES).map((k) => [k, `csv.quote.${k}`]));
    const shapeSel = pick('shape', [['objects', 'csv.shape.objects'], ['arrays', 'csv.shape.arrays']]);

    const check = (key, label) => toggleRow(t(label), s, key, () => render());

    const filename = () => `data.${s.to === 'markdown' ? 'md' : s.to}`;
    const mime = () => ({
      csv: 'text/csv', json: 'application/json', markdown: 'text/markdown',
    }[s.to]);

    // Le volet de droite montre au choix le texte converti ou l'aperçu en tableau.
    const view = segmented([{ value: 'out', label: t('csv.result') }, { value: 'preview', label: t('csv.preview') }],
      s.view === 'preview' ? 'preview' : 'out', (v) => { s.view = v; paintView(); });
    Object.assign(preview.style, { flex: '1 1 auto', minHeight: '0', overflow: 'auto' });
    const paintView = () => {
      const p = s.view === 'preview';
      out.style.display = p ? 'none' : '';
      preview.style.display = p ? '' : 'none';
    };
    const outPane = wbPane(null, out, [view,
      h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
      h('button.btn.sm.ghost', {
        type: 'button', icon: 'download',
        onclick: () => (out.textContent
          ? download(filename(), out.textContent, mime())
          : toast(t('csv.nothingToDownload'), 'err')),
      }, t('csv.download')),
    ]);
    outPane.querySelector('.wb-pane-body').append(preview);
    paintView();

    const wb = workbench({
      id: 'csv',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          h('div.grid2', {}, field(t('csv.formatFrom'), fromSel), field(t('csv.formatTo'), toSel)),
          delimSel, quoteSel, shapeSel,
          check('header', 'csv.header'),
          check('typed', 'csv.typed')) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => ['convention', 'safety'].map((key) => h('p', { text: t(`csv.${key}`) })) },
      ],
      bar: status,
      stage: wbPanes(
        wbPane(t('csv.source'), ta, h('button.btn.sm.ghost', {
          type: 'button', icon: 'trash',
          onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
        }, t('csv.clear'))),
        outPane),
    });
    root.append(wb.el);
    render();
  },
};
