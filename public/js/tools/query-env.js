/* Query string, form body and `.env` file ⇄ JSON, through an editable table.

   The tool holds no format knowledge of its own: everything testable lives in
   `js/lib/params.js`, and this file is the plumbing between a source textarea,
   a key/value table and a result pane. The three of them are one loop — editing
   a row rewrites the source, which re-reads into the tree, which rewrites the
   result — so every direction the spec asks for is the same code path.

   Nothing is persisted. A pasted `.env` is very often a real one, secrets
   included; there is therefore no `store()` here, unlike every other tool, and
   the interface says so rather than leaving it to be guessed. */

import { h, field, output, copy, toast, download, toggleRow } from '../ui.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';
import { t, num } from '../i18n.js';
import {
  parseQuery, stringifyQuery, parseEnv, stringifyEnv,
  pairsToObject, objectToPairs, isEnvKey, PARAM_LIMITS,
} from '../lib/params.js';

const FORMATS = ['query', 'form', 'env', 'json'];
const FILENAME = { query: 'query.txt', form: 'form.txt', env: '.env', json: 'params.json' };

export default {
  id: 'query-env',
  mount(root) {
    // Deliberately a plain object, not `store()`: see the header comment.
    const s = { from: 'query', to: 'json', brackets: true, repeat: false, indent: '2' };

    const out = output(t('qenv.empty'));
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const rows = h('tbody');
    const tableWrap = h('div.scroll-x');
    const ta = h('textarea', {
      spellcheck: 'false', placeholder: t('qenv.placeholder.query'),
    });

    const notes = [];

    /** Source text → ordered pairs, in the format currently being read. */
    const readPairs = (text) => {
      if (s.from === 'json') {
        let value;
        try { value = JSON.parse(text); }
        catch (e) { throw new Error(e && e.message ? e.message : String(e)); }
        return objectToPairs(value, { arrays: s.repeat ? 'repeat' : 'indexed' });
      }
      if (s.from === 'env') return parseEnv(text);
      return parseQuery(text, { plus: true });
    };

    /** Ordered pairs → source text, in the format currently being read. */
    const writePairs = (pairs, fmt) => {
      if (fmt === 'json') return JSON.stringify(pairsToObject(pairs, { brackets: s.brackets }), null, 2);
      if (fmt === 'env') return stringifyEnv(pairs);
      return stringifyQuery(pairs, { plus: fmt === 'form' });
    };

    /** The JSON tree, then the result in the target format. */
    const writeResult = (pairs) => {
      const tree = pairsToObject(pairs, { brackets: s.brackets });
      if (s.to === 'json') {
        const indent = s.indent === 'tab' ? '\t' : (s.indent === '0' ? undefined : Number(s.indent));
        return JSON.stringify(tree, null, indent);
      }
      const flat = objectToPairs(tree, { arrays: s.repeat ? 'repeat' : 'indexed' });
      if (s.to === 'env') {
        const bad = flat.filter((p) => !isEnvKey(p.key)).length;
        if (bad) notes.push(t('qenv.badEnvKeys', { n: num(bad) }));
        return stringifyEnv(flat);
      }
      return stringifyQuery(flat, { plus: s.to === 'form' });
    };

    const chip = (text, cls = '') => h('span.chip', { class: cls, text });

    /** Reads the table back, so an edited row is what the source becomes. */
    const tablePairs = () => [...rows.children].map((tr) => ({
      key: tr.querySelector('.k').value,
      value: tr.querySelector('.v').value,
      bare: false,
    })).filter((p) => p.key !== '' || p.value !== '');

    let onEdit = () => {};

    const rowNode = (pair) => {
      const key = h('input.k', { type: 'text', value: pair.key, spellcheck: 'false', 'aria-label': t('qenv.key') });
      const value = h('input.v', { type: 'text', value: pair.value, spellcheck: 'false', 'aria-label': t('qenv.value') });
      key.addEventListener('input', () => onEdit());
      value.addEventListener('input', () => onEdit());
      const del = h('button.btn.sm.ghost', {
        type: 'button', icon: 'trash', 'aria-label': t('qenv.removeRow'),
        onclick: () => { tr.remove(); onEdit(); },
      });
      const tr = h('tr', {}, h('td', {}, key), h('td', {}, value), h('td', {}, del));
      return tr;
    };

    const fillTable = (pairs) => {
      rows.replaceChildren(...pairs.map(rowNode));
    };

    const render = ({ rebuildTable = true } = {}) => {
      status.replaceChildren();
      notes.length = 0;
      const text = ta.value;
      if (!text.trim()) {
        out.set('');
        if (rebuildTable) rows.replaceChildren();
        return;
      }

      let pairs;
      try { pairs = readPairs(text); }
      catch (e) {
        out.set(e && e.message ? e.message : String(e), true);
        status.appendChild(chip(t('qenv.invalid', { fmt: t(`qenv.fmt.${s.from}`) }), 'danger'));
        return;
      }

      let result;
      try { result = writeResult(pairs); }
      catch (e) {
        out.set(e && e.message ? e.message : String(e), true);
        status.appendChild(chip(t('qenv.cannotWrite', { fmt: t(`qenv.fmt.${s.to}`) }), 'danger'));
        return;
      }

      if (rebuildTable) fillTable(pairs);
      out.set(result);

      const distinct = new Set(pairs.map((p) => p.key)).size;
      status.append(
        chip(t('qenv.valid', { fmt: t(`qenv.fmt.${s.from}`) }), 'ok'),
        chip(t('qenv.pairs', { n: num(pairs.length) })),
        chip(t('qenv.distinct', { n: num(distinct) })),
        chip(t('qenv.bytes', { n: num(new Blob([result]).size) })),
        ...notes.map((n) => chip(n, 'warn')),
      );
    };

    // A table edit rewrites the source, but must not rebuild the table under
    // the cursor: the row being typed into would lose focus at every keystroke.
    onEdit = () => {
      try { ta.value = writePairs(tablePairs(), s.from); }
      catch { /* the source stays as it was; render() reports the refusal */ }
      render({ rebuildTable: false });
    };

    ta.addEventListener('input', () => render());

    const formatSelect = (key) => {
      const sel = h('select', {}, ...FORMATS.map((f) => h('option', {
        value: f, text: t(`qenv.fmt.${f}`), selected: s[key] === f,
      })));
      sel.addEventListener('change', () => {
        s[key] = sel.value;
        if (key === 'from') ta.placeholder = t(`qenv.placeholder.${s.from}`);
        refreshOptions();
        render();
      });
      return sel;
    };
    const fromSel = formatSelect('from');
    const toSel = formatSelect('to');

    const indentSel = h('select', {}, ...[['2', 'qenv.indent2'], ['4', 'qenv.indent4'], ['tab', 'qenv.indentTab'], ['0', 'qenv.indentMin']]
      .map(([v, key]) => h('option', { value: v, text: t(key), selected: s.indent === v })));
    indentSel.addEventListener('change', () => { s.indent = indentSel.value; render(); });
    const indentField = field(t('qenv.indent'), indentSel);

    const refreshOptions = () => {
      indentField.style.display = s.to === 'json' ? '' : 'none';
      fromSel.value = s.from;
      toSel.value = s.to;
    };

    const swap = () => {
      const produced = out.textContent;
      const from = s.from;
      s.from = s.to; s.to = from;
      if (produced) ta.value = produced;
      ta.placeholder = t(`qenv.placeholder.${s.from}`);
      refreshOptions();
      render();
      ta.focus();
    };

    const addRow = () => {
      rows.appendChild(rowNode({ key: '', value: '' }));
      rows.lastElementChild.querySelector('.k').focus();
    };

    const clearAll = () => { ta.value = ''; render(); ta.focus(); };

    const optionsPanel = h('div.stack', {},
      wbGroup(null,
        h('div.grid2', {}, field(t('qenv.from'), fromSel), field(t('qenv.to'), toSel)),
        indentField),
      wbGroup(null,
        toggleRow(t('qenv.brackets'), s, 'brackets', () => render()),
        toggleRow(t('qenv.repeat'), s, 'repeat', () => render())),
      wbGroup(null,
        h('div.row', { style: { flexWrap: 'wrap' } },
          h('button.btn.sm.ghost', { type: 'button', icon: 'refresh', onclick: swap }, t('qenv.swap')),
          h('button.btn.sm.ghost', { type: 'button', icon: 'trash', onclick: clearAll }, t('qenv.clear')))));
    const tablePanel = h('div.stack', {},
      h('div.row', {},
        h('span.hint', { text: t('qenv.tableTitle') }),
        h('button.btn.sm.ghost', { type: 'button', icon: 'plus', style: { marginLeft: 'auto' }, onclick: addRow }, t('qenv.addRow'))),
      tableWrap);
    const helpPanel = h('div.stack', {},
      h('p.wb-note', { text: t('qenv.noStorage') }),
      h('p.wb-note', { text: t('qenv.limits', { pairs: num(PARAM_LIMITS.pairs), depth: num(PARAM_LIMITS.depth) }) }));

    const wb = workbench({
      id: 'query-env',
      railWidth: 340,
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: optionsPanel },
        { id: 'table', label: t('qenv.secTable'), icon: 'checklist', body: tablePanel },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
        h('button.btn', {
          type: 'button',
          icon: 'download',
          onclick: () => (out.textContent
            ? download(FILENAME[s.to], out.textContent, 'text/plain;charset=utf-8')
            : toast(t('qenv.nothingToDownload'), 'err')),
        }, t('qenv.download')),
      ],
      bar: status,
      stage: wbPanes(wbPane(t('qenv.source'), ta), wbPane(t('qenv.result'), out)),
    });
    root.append(wb.el);

    tableWrap.appendChild(h('table.tbl', {},
      h('thead', {}, h('tr', {},
        h('th', { text: t('qenv.key') }), h('th', { text: t('qenv.value') }), h('th', { text: '' }))),
      rows,
    ));

    ta.placeholder = t(`qenv.placeholder.${s.from}`);
    refreshOptions();
    render();
  },
};
