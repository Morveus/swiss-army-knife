/* TOML, JSON and YAML, in every direction.

   The tool holds no format knowledge of its own: it reads with `parseToml` /
   `parseYaml` / `JSON.parse` and writes with `toToml` / `toYaml` /
   `JSON.stringify`. Everything testable therefore lives in `js/lib/toml.js` and
   `js/lib/yaml.js`, and this file is only the plumbing between two text areas.

   The YAML side goes through the shared converter (`js/lib/yaml.js`) rather
   than a second one written here. */

import { h, field, output, copy, toast, download, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';
import { parseToml, toToml, TomlDate } from '../lib/toml.js';
import { parseYamlAll, toYaml } from '../lib/yaml.js';

const FORMATS = ['toml', 'json', 'yaml'];

/** Recursive key sort, to make two documents easy to compare. */
function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v instanceof TomlDate) return v;
  if (v && typeof v === 'object') {
    const out = Object.create(null);
    for (const k of Object.keys(v).sort()) out[k] = sortDeep(v[k]);
    return out;
  }
  return v;
}

function stats(v) {
  let keys = 0, nodes = 0, depth = 0;
  const walk = (x, d) => {
    nodes++; depth = Math.max(depth, d);
    if (Array.isArray(x)) x.forEach((i) => walk(i, d + 1));
    else if (x && typeof x === 'object' && !(x instanceof TomlDate)) {
      for (const k of Object.keys(x)) { keys++; walk(x[k], d + 1); }
    }
  };
  walk(v, 1);
  return { keys, nodes, depth };
}

/** Locates a native `JSON.parse` failure as line and column. */
function locateJson(text, message) {
  const m = /position (\d+)/.exec(message);
  if (!m) return null;
  const pos = Math.min(Number(m[1]), text.length);
  const before = text.slice(0, pos);
  return { line: before.split('\n').length, col: pos - before.lastIndexOf('\n') };
}

/** A TOML date is a string once it leaves TOML: JSON and YAML have no such type. */
function datesToText(v) {
  if (v instanceof TomlDate) return v.text;
  if (Array.isArray(v)) return v.map(datesToText);
  if (v && typeof v === 'object') {
    const out = Object.create(null);
    for (const k of Object.keys(v)) out[k] = datesToText(v[k]);
    return out;
  }
  return v;
}

export default {
  id: 'toml',
  mount(root) {
    const { s } = store('tool.toml', {
      input: '', from: 'toml', to: 'json',
      indent: '2', style: 'nested', dates: false, sort: false,
    });
    if (!FORMATS.includes(s.from)) s.from = 'toml';
    if (!FORMATS.includes(s.to)) s.to = 'json';

    const out = output(t('toml.empty'));
    const status = h('div.row');
    const ta = h('textarea', {
      class: 'tall', spellcheck: 'false', placeholder: t('toml.placeholder'), value: s.input,
    });

    const notes = [];

    /** Text in, JS value out. Throws with `.line` / `.col` when it can. */
    const read = (text) => {
      if (s.from === 'json') {
        try { return JSON.parse(text); }
        catch (e) {
          const loc = locateJson(text, e.message);
          throw Object.assign(new Error(e.message), loc || {});
        }
      }
      if (s.from === 'yaml') {
        const docs = parseYamlAll(text);
        if (docs.length > 1) notes.push(t('toml.firstDocument', { n: num(docs.length) }));
        return docs.length ? docs[0] : null;
      }
      return parseToml(text);
    };

    /** JS value in, text out. */
    const write = (value) => {
      if (s.to === 'json') {
        const indent = s.indent === 'tab' ? '\t' : (s.indent === '0' ? undefined : Number(s.indent));
        return JSON.stringify(datesToText(value), null, indent);
      }
      if (s.to === 'yaml') {
        const indent = s.indent === 'tab' || s.indent === '0' ? 2 : Number(s.indent);
        return toYaml(datesToText(value), { indent });
      }
      const r = toToml(value, { style: s.style, dates: s.dates });
      if (r.dropped) notes.push(t('toml.droppedNulls', { n: num(r.dropped) }));
      return r.text;
    };

    const chip = (text, cls = '') => h('span.chip', { class: cls, text });

    const render = () => {
      status.replaceChildren();
      notes.length = 0;
      const text = ta.value;
      if (!text.trim()) { out.set(''); return; }

      let value;
      try { value = read(text); }
      catch (e) {
        const where = e.line ? `\n${t('toml.at', { line: num(e.line), col: num(e.col ?? 1) })}` : '';
        out.set(`${e && e.message ? e.message : String(e)}${where}`, true);
        status.appendChild(chip(t('toml.invalid', { fmt: t(`toml.fmt.${s.from}`) }), 'danger'));
        return;
      }

      let result;
      try { result = write(s.sort ? sortDeep(value) : value); }
      catch (e) {
        out.set(e && e.message ? e.message : String(e), true);
        status.appendChild(chip(t('toml.cannotWrite', { fmt: t(`toml.fmt.${s.to}`) }), 'danger'));
        return;
      }

      out.set(result);
      const st = stats(value);
      status.append(
        chip(t('toml.valid', { fmt: t(`toml.fmt.${s.from}`) }), 'ok'),
        chip(t('toml.nodes', { n: num(st.nodes) })),
        chip(t('toml.keys', { n: num(st.keys) })),
        chip(t('toml.depth', { n: num(st.depth) })),
        chip(t('toml.bytes', { n: num(new Blob([result]).size) })),
        ...notes.map((n) => chip(n, 'warn')),
      );
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const options = h('div.stack');
    const formatSelect = (key) => {
      const sel = h('select', {},
        ...FORMATS.map((f) => h('option', { value: f, text: t(`toml.fmt.${f}`), selected: s[key] === f })));
      sel.addEventListener('change', () => { s[key] = sel.value; refreshOptions(); render(); });
      return sel;
    };
    const fromSel = formatSelect('from');
    const toSel = formatSelect('to');

    const indentSel = h('select', {},
      ...[['2', 'toml.indent2'], ['4', 'toml.indent4'], ['tab', 'toml.indentTab'], ['0', 'toml.indentMin']]
        .map(([v, key]) => h('option', { value: v, text: t(key), selected: s.indent === v })));
    indentSel.addEventListener('change', () => { s.indent = indentSel.value; render(); });

    const styleSel = h('select', {},
      ...[['nested', 'toml.styleNested'], ['dotted', 'toml.styleDotted']]
        .map(([v, key]) => h('option', { value: v, text: t(key), selected: s.style === v })));
    styleSel.addEventListener('change', () => { s.style = styleSel.value; render(); });

    const datesRow = toggleRow(t('toml.datesBack'), s, 'dates', render);
    const indentField = field(t('toml.indent'), indentSel);
    const styleField = field(t('toml.style'), styleSel);

    /** Only the options that mean something for the chosen target are shown. */
    const show = (node, on) => { node.style.display = on ? '' : 'none'; };
    const refreshOptions = () => {
      show(indentField, s.to !== 'toml');
      show(styleField, s.to === 'toml');
      show(datesRow, s.to === 'toml');
      fromSel.value = s.from;
      toSel.value = s.to;
    };

    options.append(
      h('div.grid2', {}, field(t('toml.from'), fromSel), field(t('toml.to'), toSel)),
      indentField,
      styleField,
    );

    const swap = () => {
      const produced = out.textContent;
      const from = s.from;
      s.from = s.to; s.to = from;
      if (produced) { ta.value = produced; s.input = produced; }
      refreshOptions();
      render();
      ta.focus();
    };

    const wb = workbench({
      id: 'toml',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          options,
          datesRow,
          toggleRow(t('toml.sortKeys'), s, 'sort', render)) },
      ],
      actions: h('button.btn', { type: 'button', icon: 'refresh', onclick: swap }, t('toml.swap')),
      bar: status,
      stage: wbPanes(
        wbPane(t('toml.source'), ta, h('button.btn.sm.ghost', {
          type: 'button', icon: 'trash', onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
        }, t('toml.clear'))),
        wbPane(t('toml.result'), out, [
          h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
          h('button.btn.sm.ghost', {
            type: 'button',
            icon: 'download',
            onclick: () => (out.textContent
              ? download(`config.${s.to}`, out.textContent, 'text/plain;charset=utf-8')
              : toast(t('toml.nothingToDownload'), 'err')),
          }, t('toml.download')),
        ])),
    });
    root.append(wb.el);

    refreshOptions();
    render();
  },
};
