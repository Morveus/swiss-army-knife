/* YAML ⇄ JSON.

   The format knowledge lives in `js/lib/yaml.js` — a hand-written, bounded
   parser and writer, no dependency — and this file is only the plumbing
   between a textarea and a result pane. The TOML tool reads the same library;
   there is one YAML implementation in this repository, not two.

   What this tool adds over a plain `parseYaml` call is the stream: a YAML text
   may hold several documents, and JSON has no such notion. The `documents`
   option says how the two are reconciled, in both directions. */

import { h, field, output, copy, toast, download, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';
import { parseYamlAll, toYaml, toYamlAll } from '../lib/yaml.js';

const DIRECTIONS = ['auto', 'y2j', 'j2y'];

/** Recursive key sort, so that two documents become comparable. */
function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') {
    const out = Object.create(null);
    for (const k of Object.keys(v).sort()) out[k] = sortDeep(v[k]);
    return out;
  }
  return v;
}

function stats(docs) {
  let keys = 0, nodes = 0, depth = 0;
  const walk = (x, d) => {
    nodes++; depth = Math.max(depth, d);
    if (Array.isArray(x)) x.forEach((i) => walk(i, d + 1));
    else if (x && typeof x === 'object') for (const k of Object.keys(x)) { keys++; walk(x[k], d + 1); }
  };
  for (const doc of docs) walk(doc, 1);
  return { keys, nodes, depth };
}

/**
 * Locates a native `JSON.parse` failure as line and column. V8 phrases the
 * same failure two ways depending on the case — `line 3 column 8` or a bare
 * `position 21` — and sometimes neither, in which case there is no location
 * to show rather than a made-up one.
 */
export function locateJson(text, message) {
  const s = String(message);
  const lc = /line (\d+) column (\d+)/.exec(s);
  if (lc) return { line: Number(lc[1]), col: Number(lc[2]) };
  const m = /position (\d+)/.exec(s);
  if (!m) return null;
  const pos = Math.min(Number(m[1]), text.length);
  const before = text.slice(0, pos);
  return { line: before.split('\n').length, col: pos - before.lastIndexOf('\n') };
}

/**
 * Which way a text most likely goes. JSON is the narrow language of the two:
 * anything that starts with `{` or `[` and reads as JSON is JSON, everything
 * else is treated as YAML — which is nearly true, JSON being a YAML subset.
 */
export function detect(text) {
  const s = String(text ?? '').trim();
  if (!s) return 'y2j';
  if (s.startsWith('{') || s.startsWith('[')) {
    try { JSON.parse(s); return 'j2y'; } catch { return 'y2j'; }
  }
  return 'y2j';
}

export default {
  id: 'yaml',
  mount(root) {
    const { s } = store('tool.yaml', {
      input: '', dir: 'auto', indent: '2', documents: true, sort: false,
    });
    if (!DIRECTIONS.includes(s.dir)) s.dir = 'auto';

    const out = output(t('yaml.empty'));
    const status = h('div.row');
    const ta = h('textarea', {
      class: 'tall', spellcheck: 'false', placeholder: t('yaml.placeholder'), value: s.input,
    });

    const chip = (text, cls = '') => h('span.chip', { class: cls, text });
    const way = () => (s.dir === 'auto' ? detect(ta.value) : s.dir);

    const render = () => {
      status.replaceChildren();
      const text = ta.value;
      if (!text.trim()) { out.set(''); return; }

      const dir = way();
      const notes = [];
      let docs;

      try {
        if (dir === 'y2j') {
          docs = parseYamlAll(text);
          if (!docs.length) docs = [null];
        } else {
          const value = JSON.parse(text);
          // A JSON array may legitimately be a stream of documents, or a plain
          // list. The option decides; anything else is a single document.
          docs = (s.documents && Array.isArray(value)) ? value : [value];
        }
      } catch (e) {
        const loc = e.line ? { line: e.line, col: e.col ?? 1 } : locateJson(text, e && e.message);
        const where = loc ? `\n${t('yaml.at', { line: num(loc.line), col: num(loc.col) })}` : '';
        out.set(`${e && e.message ? e.message : String(e)}${where}`, true);
        status.appendChild(chip(t(dir === 'y2j' ? 'yaml.invalidYaml' : 'yaml.invalidJson'), 'danger'));
        return;
      }

      if (s.sort) docs = docs.map(sortDeep);

      let result;
      try {
        if (dir === 'y2j') {
          const indent = s.indent === 'tab' ? '\t' : (s.indent === '0' ? undefined : Number(s.indent));
          // Several documents cannot be one JSON value: they become an array,
          // unless the option asks for the first one only.
          const value = docs.length === 1 ? docs[0] : (s.documents ? docs : docs[0]);
          if (docs.length > 1 && !s.documents) notes.push(t('yaml.firstOnly', { n: num(docs.length) }));
          result = JSON.stringify(value, null, indent);
          if (result === undefined) result = 'null';
        } else {
          const indent = s.indent === 'tab' || s.indent === '0' ? 2 : Number(s.indent);
          result = toYamlAll(docs, { indent });
        }
      } catch (e) {
        out.set(e && e.message ? e.message : String(e), true);
        status.appendChild(chip(t('yaml.cannotWrite'), 'danger'));
        return;
      }

      out.set(result);
      const st = stats(docs);
      status.append(
        chip(t(dir === 'y2j' ? 'yaml.validYaml' : 'yaml.validJson'), 'ok'),
        chip(tn('yaml.documents', docs.length)),
        chip(t('yaml.nodes', { n: num(st.nodes) })),
        chip(t('yaml.keys', { n: num(st.keys) })),
        chip(t('yaml.depth', { n: num(st.depth) })),
        chip(t('yaml.bytes', { n: num(new Blob([result]).size) })),
        ...notes.map((n) => chip(n, 'warn')),
      );
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const dirSel = h('select', {},
      ...DIRECTIONS.map((d) => h('option', { value: d, text: t(`yaml.dir.${d}`), selected: s.dir === d })));
    dirSel.addEventListener('change', () => { s.dir = dirSel.value; refreshOptions(); render(); });

    const indentSel = h('select', {},
      ...[['2', 'yaml.indent2'], ['4', 'yaml.indent4'], ['tab', 'yaml.indentTab'], ['0', 'yaml.indentMin']]
        .map(([v, key]) => h('option', { value: v, text: t(key), selected: s.indent === v })));
    indentSel.addEventListener('change', () => { s.indent = indentSel.value; render(); });

    const indentField = field(t('yaml.indent'), indentSel, t('yaml.indentHint'));
    const docsRow = toggleRow(t('yaml.documentsOption'), s, 'documents', render);

    const refreshOptions = () => {
      dirSel.value = s.dir;
      const opts = indentSel.options;
      // Tabs and minification only mean something in JSON.
      const jsonOnly = way() === 'y2j';
      for (const o of opts) if (o.value === 'tab' || o.value === '0') o.disabled = !jsonOnly;
    };

    const swap = () => {
      const produced = out.textContent;
      s.dir = way() === 'y2j' ? 'j2y' : 'y2j';
      if (produced) { ta.value = produced; s.input = produced; }
      refreshOptions();
      render();
      ta.focus();
    };

    const wb = workbench({
      id: 'yaml',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          field(t('yaml.direction'), dirSel), indentField,
          docsRow,
          toggleRow(t('yaml.sortKeys'), s, 'sort', render)) },
      ],
      actions: h('button.btn', { type: 'button', icon: 'refresh', onclick: swap }, t('yaml.swap')),
      bar: status,
      stage: wbPanes(
        wbPane(t('yaml.source'), ta, h('button.btn.sm.ghost', {
          type: 'button', icon: 'trash', onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
        }, t('yaml.clear'))),
        wbPane(t('yaml.result'), out, [
          h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
          h('button.btn.sm.ghost', {
            type: 'button',
            icon: 'download',
            onclick: () => (out.textContent
              ? download(way() === 'y2j' ? 'document.json' : 'document.yaml',
                out.textContent, 'text/plain;charset=utf-8')
              : toast(t('yaml.nothingToDownload'), 'err')),
          }, t('yaml.download')),
        ])),
    });
    root.append(wb.el);

    refreshOptions();
    render();
  },
};
