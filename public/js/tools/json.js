import { h, field, output, copy, toast, download, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

/** Recursive key sort, to make two documents easy to compare. */
function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]));
  }
  return v;
}

function stats(v) {
  let keys = 0, nodes = 0, depth = 0;
  const walk = (x, d) => {
    nodes++; depth = Math.max(depth, d);
    if (Array.isArray(x)) x.forEach((i) => walk(i, d + 1));
    else if (x && typeof x === 'object') for (const k of Object.keys(x)) { keys++; walk(x[k], d + 1); }
  };
  walk(v, 1);
  return { keys, nodes, depth };
}

/** Locates the syntax error as line/column from the native message. */
function locate(text, message) {
  const m = /position (\d+)/.exec(message);
  if (!m) return null;
  const pos = Math.min(+m[1], text.length);
  const before = text.slice(0, pos);
  return { line: before.split('\n').length, col: pos - before.lastIndexOf('\n') };
}

export default {
  id: 'json',
  mount(root) {
    const { s } = store('tool.json', { input: '', indent: '2', sort: false });
    const out = output(t('json.empty'));
    const status = h('div.row');
    const ta = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('json.placeholder'), value: s.input });

    const render = () => {
      status.replaceChildren();
      const text = ta.value.trim();
      if (!text) { out.set(''); return; }
      let data;
      try { data = JSON.parse(text); }
      catch (e) {
        const loc = locate(ta.value, e.message);
        out.set(loc ? `${e.message}\n${t('json.at', { line: loc.line, col: loc.col })}` : e.message, true);
        status.appendChild(h('span.chip.danger', { text: t('json.invalid') }));
        return;
      }
      const value = s.sort ? sortDeep(data) : data;
      const indent = s.indent === 'tab' ? '\t' : (s.indent === '0' ? undefined : Number(s.indent));
      out.set(JSON.stringify(value, null, indent));
      const st = stats(data);
      status.append(
        h('span.chip.ok', { text: t('json.valid') }),
        h('span.chip', { text: t('json.nodes', { n: num(st.nodes) }) }),
        h('span.chip', { text: t('json.keys', { n: num(st.keys) }) }),
        h('span.chip', { text: t('json.depth', { n: num(st.depth) }) }),
        h('span.chip', { text: t('json.bytes', { n: num(new Blob([out.textContent]).size) }) }),
      );
    };
    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const indentSel = h('select', {},
      ...[['2', 'json.indent2'], ['4', 'json.indent4'], ['tab', 'json.indentTab'], ['0', 'json.indentMin']]
        .map(([v, key]) => h('option', { value: v, text: t(key), selected: s.indent === v })));
    indentSel.addEventListener('change', () => { s.indent = indentSel.value; render(); });

    const wb = workbench({
      id: 'json',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          field(t('json.indent'), indentSel),
          toggleRow(t('json.sortKeys'), s, 'sort', render)) },
      ],
      bar: status,
      stage: wbPanes(
        wbPane(t('json.source'), ta,
          h('button.btn.sm.ghost', { type: 'button', icon: 'trash', onclick: () => { ta.value = ''; s.input = ''; render(); } }, t('json.clear'))),
        wbPane(t('json.result'), out, [
          h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
          h('button.btn.sm.ghost', { type: 'button', icon: 'download', onclick: () => out.textContent ? download('data.json', out.textContent, 'application/json') : toast(t('json.nothingToDownload'), 'err') }, t('json.download')),
        ])),
    });
    root.append(wb.el);
    render();
  },
};
