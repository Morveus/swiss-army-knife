/* Générateur de données factices valides : l'interface.

   Toute la logique — tirage, sommes de contrôle, sérialisation — est dans
   `lib/fakedata.js`, pur et testé ; les jeux de mots sont dans
   `lib/fakedata/<langue>.js` et ne sont chargés qu'au premier besoin.

   Rien n'est assemblé en HTML : le tableau est construit nœud par nœud avec
   la fabrique `h()`, qui ne crée que des nœuds texte. */

import { h, field, copy, download, segmented, toast } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  COLUMNS, DEFAULT_FIELDS, DEFAULT_TABLE, FIELDS, FORMATS, LOCALES, MAX_RECORDS,
  MAX_SEED_LENGTH, SQL_IDENT, generateRecords, loadPools, normalizeOptions, serialize, toRows,
} from '../lib/fakedata.js';

/* Un tableau de mille lignes fabriquerait quinze mille cellules : l'aperçu
   s'arrête, la sortie complète reste copiable et téléchargeable. */
const PREVIEW_ROWS = 100;

const mono = { fontFamily: 'var(--font-mono)' };

const MIME = { json: 'application/json', csv: 'text/csv', sql: 'application/sql' };
const EXT = { json: 'json', csv: 'csv', sql: 'sql' };

export default {
  id: 'fake-data',
  mount(root) {
    const { s } = store('tool.fake-data', {
      count: 10, locale: 'fr', seed: '', format: 'table',
      table: DEFAULT_TABLE, delimiter: ',', fields: [...DEFAULT_FIELDS],
    });
    if (!FORMATS.includes(s.format)) s.format = 'table';

    let current = null;                 // le dernier jeu produit, jamais rejoué à l'affichage

    /* ------------------------------- La sortie ------------------------------- */

    const out = h('div.out', { dataset: { empty: t('fd.empty') } });
    const table = h('div', { style: { overflowX: 'auto' } });
    const status = h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } });
    const errorBox = h('div.stack.tight');

    const text = () => {
      if (!current) return '';
      const fmt = s.format === 'table' ? 'csv' : s.format;
      return serialize(fmt, current.records, current.fields, { table: s.table, delimiter: s.delimiter });
    };

    const showTable = () => {
      const { columns, rows } = toRows(current.records, current.fields);
      const head = h('tr', {}, ...columns.map((c) => h('th', { text: COLUMNS[c] })));
      // Une cellule ne se casse pas en trois lignes : le tableau défile
      // horizontalement dans son propre cadre plutôt que de tasser les colonnes.
      const body = rows.slice(0, PREVIEW_ROWS).map((cells) => h('tr', {}, ...cells.map(
        (v) => h('td.mono', { text: v, style: { whiteSpace: 'nowrap' } }))));
      table.replaceChildren(h('table.tbl', {}, h('thead', {}, head), h('tbody', {}, ...body)));
    };

    const render = () => {
      errorBox.replaceChildren();
      table.replaceChildren();
      out.textContent = '';
      out.hidden = s.format === 'table';       // pas de cadre vide sous le tableau
      status.replaceChildren();
      if (!current) return;

      const shown = Math.min(current.records.length, PREVIEW_ROWS);
      status.append(
        h('span.chip', { text: t('fd.recordCount', { n: num(current.records.length) }) }),
        h('span.chip', { text: current.seeded ? t('fd.chip.seeded') : t('fd.chip.crypto') }),
      );
      if (s.format === 'table' && current.records.length > shown) {
        status.appendChild(h('span.chip', { text: t('fd.previewOnly', { n: num(shown) }) }));
      }

      if (s.format === 'table') { showTable(); return; }
      try {
        out.textContent = text();
      } catch (e) {
        errorBox.appendChild(h('div.out.err', { text: e.message }));
      }
    };

    const generate = async () => {
      errorBox.replaceChildren();
      const opts = normalizeOptions({
        count: s.count, locale: s.locale, seed: s.seed, fields: s.fields, table: s.table,
      });
      try {
        const pools = await loadPools(opts.locale);
        current = generateRecords(opts, pools);
      } catch (e) {
        current = null;
        errorBox.appendChild(h('div.out.err', { text: e.message }));
        return;
      }
      render();
    };

    /* ------------------------------ Les réglages ----------------------------- */

    const count = h('input', { type: 'number', min: '1', max: String(MAX_RECORDS), value: String(s.count) });
    count.addEventListener('input', () => { s.count = Number(count.value) || 1; generate(); });

    const locale = h('select', {}, ...LOCALES.map((l) => h('option', { value: l.id, text: l.label, selected: s.locale === l.id })));
    locale.addEventListener('change', () => { s.locale = locale.value; generate(); });

    const seed = h('input', {
      type: 'text', spellcheck: 'false', maxlength: String(MAX_SEED_LENGTH),
      value: s.seed, placeholder: t('fd.seedPlaceholder'), style: mono,
    });
    seed.addEventListener('input', () => { s.seed = seed.value; generate(); });

    const tableName = h('input', { type: 'text', spellcheck: 'false', value: s.table, placeholder: DEFAULT_TABLE, style: mono });
    tableName.addEventListener('input', () => {
      s.table = tableName.value;
      tableName.classList.toggle('err', !SQL_IDENT.test(tableName.value));
      render();
    });

    const delimiter = h('select', {}, ...[[',', t('fd.comma')], [';', t('fd.semicolon')], ['\t', t('fd.tab')]]
      .map(([v, l]) => h('option', { value: v, text: l, selected: s.delimiter === v })));
    delimiter.addEventListener('change', () => { s.delimiter = delimiter.value; render(); });

    const sqlRow = field(t('fd.table'), tableName, t('fd.tableHint'));
    const csvRow = field(t('fd.delimiter'), delimiter);

    const syncFormatRows = () => {
      sqlRow.hidden = s.format !== 'sql';
      csvRow.hidden = s.format !== 'csv';
    };

    const formatSeg = segmented(
      FORMATS.map((v) => ({ value: v, label: t(`fd.format.${v}`) })),
      s.format,
      (v) => { s.format = v; syncFormatRows(); render(); },
    );

    /* -------------------------------- Les champs ------------------------------ */

    const chosen = new Set(Array.isArray(s.fields) && s.fields.length ? s.fields : DEFAULT_FIELDS);
    const fieldBoxes = h('div.wb-list');
    for (const f of FIELDS) {
      const input = h('input', {
        type: 'checkbox', checked: chosen.has(f),
        onchange: (e) => {
          if (e.target.checked) chosen.add(f); else chosen.delete(f);
          s.fields = FIELDS.filter((x) => chosen.has(x));
          generate();
        },
      });
      fieldBoxes.appendChild(h('label.switch', {}, input, h('span.track', {}, h('span.thumb')), h('span', { text: t(`fd.field.${f}`) })));
    }

    /* ------------------------------- L'assemblage ----------------------------- */

    const wb = workbench({
      id: 'fake-data',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('fd.count'), count, t('fd.countHint', { max: num(MAX_RECORDS) })),
          field(t('fd.locale'), locale),
          field(t('fd.seed'), seed, t('fd.seedHint')),
        ] },
        { id: 'fields', label: t('fd.sec.fields'), icon: 'checklist', body: wbGroup(t('fd.fieldsLabel'), fieldBoxes) },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: [formatSeg, sqlRow, csvRow] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p.wb-note', { text: t('fd.note') }),
          h('p.wb-note', { text: t('fd.seedWarn') }),
        ] },
      ],
      actions: [
        h('button.btn.primary', {
          type: 'button', icon: 'refresh', onclick: () => generate(),
        }, t('fd.regenerate')),
        h('button.btn', {
          type: 'button',
          icon: 'copy',
          onclick: () => {
            let v;
            try { v = text(); } catch (e) { toast(e.message, 'err'); return; }
            if (v) copy(v); else toast(t('ui.nothingToCopy'), 'err');
          },
        }, t('ui.copy')),
        h('button.btn', {
          type: 'button',
          icon: 'download',
          onclick: () => {
            const fmt = s.format === 'table' ? 'csv' : s.format;
            let v;
            try { v = text(); } catch (e) { toast(e.message, 'err'); return; }
            if (!v) { toast(t('ui.nothingToCopy'), 'err'); return; }
            download(`fake-data.${EXT[fmt]}`, v, MIME[fmt]);
          },
        }, t('fd.download')),
      ],
      bar: status,
      stage: h('div.stack.tight', {}, errorBox, table, out),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    syncFormatRows();
    generate();
  },
};
