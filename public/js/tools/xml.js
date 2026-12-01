import { h, field, output, copy, toast, download } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';
import { parseXml, serialize, stats, toJson, fromJson, XmlError } from '../lib/xml.js';

const MODES = ['format', 'minify', 'toJson', 'fromJson'];

/** Locates a JSON syntax error the same way the JSON tool does: the native
    message carries an offset, which only becomes readable as line/column. */
function locateJson(text, message) {
  const m = /position (\d+)/.exec(message);
  if (!m) return null;
  const pos = Math.min(+m[1], text.length);
  const before = text.slice(0, pos);
  return { line: before.split('\n').length, col: pos - before.lastIndexOf('\n') };
}

export default {
  id: 'xml',
  mount(root) {
    const { s } = store('tool.xml', { input: '', mode: 'format', indent: '2' });
    if (!MODES.includes(s.mode)) s.mode = 'format';

    const out = output(t('xml.empty'));
    const status = h('div.row');
    const ta = h('textarea', { class: 'tall', spellcheck: 'false', value: s.input });

    const indentOf = () => (s.indent === 'tab' ? '\t' : ' '.repeat(Number(s.indent) || 2));

    const render = () => {
      status.replaceChildren();
      const fromJsonMode = s.mode === 'fromJson';
      ta.placeholder = fromJsonMode ? t('xml.jsonPlaceholder') : t('xml.placeholder');
      const text = ta.value.trim();
      if (!text) { out.set(''); return; }

      // Everything below builds strings only: the result reaches the page
      // through `textContent`, never as markup.
      try {
        if (fromJsonMode) {
          let data;
          try { data = JSON.parse(text); }
          catch (e) {
            const loc = locateJson(ta.value, e.message);
            out.set(loc ? `${e.message}\n${t('json.at', { line: loc.line, col: loc.col })}` : e.message, true);
            status.appendChild(h('span.chip.danger', { text: t('xml.badJson') }));
            return;
          }
          out.set(fromJson(data, { indent: indentOf() }));
          status.append(
            h('span.chip.ok', { text: t('xml.valid') }),
            h('span.chip', { text: t('xml.bytes', { n: num(new Blob([out.textContent]).size) }) }),
          );
          return;
        }

        const doc = parseXml(ta.value);
        if (s.mode === 'toJson') out.set(JSON.stringify(toJson(doc), null, indentOf()));
        else out.set(serialize(doc, { indent: indentOf(), minify: s.mode === 'minify' }));

        const st = stats(doc);
        status.append(
          h('span.chip.ok', { text: t('xml.valid') }),
          h('span.chip', { text: t('xml.elements', { n: num(st.elements) }) }),
          h('span.chip', { text: t('xml.attributes', { n: num(st.attributes) }) }),
          h('span.chip', { text: t('xml.depth', { n: num(st.depth) }) }),
          h('span.chip', { text: t('xml.bytes', { n: num(new Blob([out.textContent]).size) }) }),
        );
      } catch (e) {
        out.set(e && e.message ? e.message : String(e), true);
        status.appendChild(h('span.chip.danger', {
          text: e instanceof XmlError || !fromJsonMode ? t('xml.invalid') : t('xml.badJson'),
        }));
      }
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const modeRow = h('div.row', { style: { flexWrap: 'wrap' } });
    for (const mode of MODES) {
      modeRow.appendChild(h('button.btn.sm', {
        type: 'button', text: t(`xml.${mode}`), dataset: { mode },
        class: s.mode === mode ? 'primary' : '',
        onclick: () => {
          s.mode = mode;
          for (const b of modeRow.querySelectorAll('button[data-mode]')) {
            b.classList.toggle('primary', b.dataset.mode === mode);
          }
          render();
        },
      }));
    }

    const indentSel = h('select', {},
      ...[['2', 'xml.indent2'], ['4', 'xml.indent4'], ['tab', 'xml.indentTab']]
        .map(([v, key]) => h('option', { value: v, text: t(key), selected: s.indent === v })));
    indentSel.addEventListener('change', () => { s.indent = indentSel.value; render(); });

    const filename = () => (s.mode === 'toJson' ? 'data.json' : 'data.xml');
    const mime = () => (s.mode === 'toJson' ? 'application/json' : 'application/xml');

    const wb = workbench({
      id: 'xml',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          modeRow, field(t('xml.indent'), indentSel)) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => ['convention', 'preserve', 'safety'].map((key) => h('p', { text: t(`xml.${key}`) })) },
      ],
      bar: status,
      stage: wbPanes(
        wbPane(t('xml.source'), ta, h('button.btn.sm.ghost', {
          type: 'button', icon: 'trash',
          onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
        }, t('xml.clear'))),
        wbPane(t('xml.result'), out, [
          h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'download',
            onclick: () => (out.textContent
              ? download(filename(), out.textContent, mime())
              : toast(t('xml.nothingToDownload'), 'err')),
          }, t('xml.download')),
        ])),
    });
    root.append(wb.el);
    render();
  },
};
