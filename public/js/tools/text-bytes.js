/* Text ⇄ bytes and code points.
   The conversions live in ../lib/text-bytes.js and the Unicode names in
   ../lib/unicode-names.js; this module only wires them to the screen. The name
   tables are imported on demand: the tool opens and works without them, then
   fills the column in once the plane the text needs has arrived. */

import { h, field, copy, output, segmented, toggleRow, debounce } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';
import {
  ENCODINGS, BASES, MAX_TEXT, encodeText, decodeBytes, formatBytes, parseBytes, parseEscapes,
  graphemesOf, codePointsOf, escapesOf, hexCp, hexUnit, isDisplayable, placeholderFor,
} from '../lib/text-bytes.js';
import { labelOf, blockOf, loadNames, namesReady } from '../lib/unicode-names.js';

/** How many code points the table shows before it stops: past a few hundred
    rows nobody reads, and the DOM starts to cost. */
const MAX_ROWS = 400;

const SEPARATORS = [
  { value: 'space', label: 'sep.space', text: ' ' },
  { value: 'none', label: 'sep.none', text: '' },
  { value: 'comma', label: 'sep.comma', text: ', ' },
  { value: 'newline', label: 'sep.newline', text: '\n' },
];

const sepText = (id) => (SEPARATORS.find((x) => x.value === id) || SEPARATORS[0]).text;

const chip = (text, kind = '') => h('span.chip', { class: kind, text });

/** A cell holding a value plus its copy button. */
const copyCell = (value) => h('td.mono', {},
  h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'nowrap' } },
    h('span', { text: value, style: { overflowWrap: 'anywhere' } }),
    h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) })));

export default {
  id: 'text-bytes',
  mount(root) {
    const { s } = store('tool.text-bytes', {
      mode: 'encode',
      text: 'Café 🥐',
      bytesIn: '43 61 66 C3 A9',
      escapesIn: '\\uD83D\\uDE00 &#x2014; U+0041',
      encoding: 'utf-8',
      base: 16,
      sep: 'space',
      group: 0,
      upper: true,
    });

    if (!ENCODINGS.includes(s.encoding)) s.encoding = 'utf-8';
    if (!BASES.includes(Number(s.base))) s.base = 16;

    /* ------------------------------ Controls ------------------------------ */

    const encSel = h('select', {}, ...ENCODINGS.map((id) =>
      h('option', { value: id, text: t(`tb.enc.${id}`), selected: s.encoding === id })));
    const baseSel = h('select', {}, ...BASES.map((b) =>
      h('option', { value: String(b), text: t(`tb.base.${b}`), selected: Number(s.base) === b })));
    const sepSel = h('select', {}, ...SEPARATORS.map((o) =>
      h('option', { value: o.value, text: t(`tb.${o.label}`), selected: s.sep === o.value })));
    const groupIn = h('input', { type: 'number', min: '0', max: '64', step: '1', value: String(s.group) });

    const textIn = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('tb.textPlaceholder'), value: s.text });
    const bytesIn = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('tb.bytesPlaceholder'), value: s.bytesIn });
    const escIn = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('tb.escapesPlaceholder'), value: s.escapesIn });

    const out = output(t('tb.outPlaceholder'));
    const stats = h('div.row');
    const problems = h('div.stack.tight');
    const table = h('div');

    /* ------------------------------ Rendering ----------------------------- */

    /** The issues of a decode, or the single error of an encode. */
    const showIssues = (issues) => {
      problems.replaceChildren();
      if (!issues.length) return;
      problems.append(h('div.row', {}, chip(t('tb.issueCount', { n: issues.length }), 'danger')));
      for (const it of issues.slice(0, 40)) {
        problems.append(h('div.out.err', { text: it.message }));
      }
      if (issues.length > 40) problems.append(h('div', { text: t('tb.moreIssues', { n: issues.length - 40 }), style: { color: 'var(--fg-dim)', fontSize: '12.5px' } }));
    };

    /** One row per code point, grouped by grapheme cluster. */
    const renderTable = (text) => {
      table.replaceChildren();
      if (!text) { table.append(h('div.empty', { text: t('tb.noText') })); return; }

      const clusters = graphemesOf(text);
      const body = h('tbody');
      let rows = 0;
      let composed = 0;
      for (const cluster of clusters) {
        if (cluster.points.length > 1) composed++;
        for (const [i, p] of cluster.points.entries()) {
          if (rows >= MAX_ROWS) break;
          rows++;
          const shown = p.lone || !isDisplayable(p.cp) ? placeholderFor(p.cp) : String.fromCodePoint(p.cp);
          const esc = escapesOf(p.cp);
          const units = p.units.length > 1
            ? p.units.map((u) => `U+${hexUnit(u)}`).join(' + ')
            : '-';
          body.append(h('tr', {},
            h('td', {}, h('span', { text: shown, style: { fontSize: '19px' } }),
              i > 0 && cluster.points.length > 1 ? chip(t('tb.partOf'), 'accent') : null,
              p.lone ? chip(t('tb.lone'), 'danger') : null),
            copyCell(`U+${hexCp(p.cp)}`),
            h('td', { text: labelOf(p.cp) }),
            h('td.mono', { text: blockOf(p.cp) || '-' }),
            copyCell(esc.js),
            copyCell(esc.htmlHex),
            h('td.mono', { text: units }),
          ));
        }
        if (rows >= MAX_ROWS) break;
      }

      table.append(h('div.scroll-x', {}, h('table.tbl', {},
        h('thead', {}, h('tr', {},
          ...[t('tb.colChar'), t('tb.colCode'), t('tb.colName'), t('tb.colBlock'),
            t('tb.colJs'), t('tb.colHtml'), t('tb.colUnits')].map((label) => h('th', { text: label })))),
        body)));

      const notes = h('div.row', { style: { marginTop: 'var(--sp-3)' } },
        chip(t('tb.clusters', { n: clusters.length })),
        chip(t('tb.points', { n: clusters.reduce((a, c) => a + c.points.length, 0) })),
        composed ? chip(t('tb.composed', { n: composed }), 'accent') : null);
      if (rows >= MAX_ROWS) notes.append(chip(t('tb.tableCut', { n: MAX_ROWS }), 'warn'));
      table.append(notes);
    };

    /** Encode: text in, bytes out. */
    const renderEncode = () => {
      const text = textIn.value;
      out.classList.remove('err');
      stats.replaceChildren();
      problems.replaceChildren();
      let bytes;
      try {
        bytes = encodeText(text, s.encoding);
      } catch (e) {
        out.set(e.message, true);
        renderTable(text.slice(0, MAX_TEXT));
        return;
      }
      out.set(formatBytes(bytes, {
        base: Number(s.base),
        sep: sepText(s.sep),
        group: Number(s.group) || 0,
        upper: !!s.upper,
      }));
      stats.append(
        chip(t('tb.byteCount', { n: num(bytes.length) })),
        chip(t('tb.charCount', { n: num([...text].length) })),
        chip(t('tb.bitCount', { n: num(bytes.length * 8) })),
      );
      renderTable(text);
      scheduleNames(text);
    };

    /** Decode: numbers in, text out. */
    const renderDecode = () => {
      const raw = bytesIn.value;
      out.classList.remove('err');
      stats.replaceChildren();
      let parsed;
      try {
        parsed = parseBytes(raw, Number(s.base));
      } catch (e) {
        out.set(e.message, true);
        problems.replaceChildren();
        renderTable('');
        return;
      }
      let decoded;
      try {
        decoded = decodeBytes(parsed.bytes, s.encoding);
      } catch (e) {
        out.set(e.message, true);
        problems.replaceChildren();
        renderTable('');
        return;
      }
      out.set(decoded.text);
      stats.append(
        chip(t('tb.byteCount', { n: num(parsed.bytes.length) })),
        chip(t('tb.charCount', { n: num([...decoded.text].length) })),
        ...(parsed.issues.length + decoded.issues.length ? [] : [chip(t('tb.clean'), 'ok')]),
      );
      showIssues([...parsed.issues, ...decoded.issues]);
      renderTable(decoded.text);
      scheduleNames(decoded.text);
    };

    let pending = null;
    /** Brings in the name tables the text needs, then redraws once. */
    const scheduleNames = (text) => {
      const points = codePointsOf(text.slice(0, MAX_ROWS * 2)).map((p) => p.cp);
      if (!points.length || namesReady(points)) return;
      const token = {};
      pending = token;
      loadNames(points).then(() => { if (pending === token) renderTable(text); }).catch(() => { /* a plane that will not load leaves the labels in place */ });
    };

    /** Unescape: `A`, `&#x1F600;`, `U+0041`… back into the text they name. */
    const renderUnescape = () => {
      out.classList.remove('err');
      stats.replaceChildren();
      let result;
      try {
        result = parseEscapes(escIn.value);
      } catch (e) {
        out.set(e.message, true);
        problems.replaceChildren();
        renderTable('');
        return;
      }
      out.set(result.text);
      stats.append(
        chip(t('tb.charCount', { n: num([...result.text].length) })),
        ...(result.issues.length ? [] : [chip(t('tb.clean'), 'ok')]),
      );
      showIssues(result.issues);
      renderTable(result.text);
      scheduleNames(result.text);
    };

    const render = () => (s.mode === 'decode' ? renderDecode() : s.mode === 'unescape' ? renderUnescape() : renderEncode());
    const later = debounce(render, 120);

    /* -------------------------------- Wiring ------------------------------- */

    textIn.addEventListener('input', () => { s.text = textIn.value; later(); });
    bytesIn.addEventListener('input', () => { s.bytesIn = bytesIn.value; later(); });
    escIn.addEventListener('input', () => { s.escapesIn = escIn.value; later(); });
    encSel.addEventListener('change', () => { s.encoding = encSel.value; render(); });
    baseSel.addEventListener('change', () => { s.base = Number(baseSel.value); render(); });
    sepSel.addEventListener('change', () => { s.sep = sepSel.value; render(); });
    groupIn.addEventListener('input', () => { s.group = Math.max(0, Math.min(64, Number(groupIn.value) || 0)); render(); });

    const MODES = ['encode', 'decode', 'unescape'];
    const formatRow = h('div.stack', {},
      field(t('tb.encoding'), encSel),
      h('div.grid2', {}, field(t('tb.base'), baseSel), field(t('tb.separator'), sepSel)),
      field(t('tb.group'), groupIn, t('tb.groupHint')));
    const upperRow = h('div.row', {}, toggleRow(t('tb.upper'), s, 'upper', render));

    // L'entrée : un champ par sens, un seul visible.
    const fieldsByMode = {
      encode: { ta: textIn, label: 'tb.textIn', hint: null },
      decode: { ta: bytesIn, label: 'tb.bytesIn', hint: 'tb.bytesHint' },
      unescape: { ta: escIn, label: 'tb.escapesIn', hint: 'tb.escapesHint' },
    };
    const inHint = h('p.wb-note');
    const inPane = wbPane(t('tb.textIn'), textIn, null, inHint);
    inPane.querySelector('.wb-pane-body').append(bytesIn, escIn);

    // Le résultat : le texte ou les octets, ou le tableau des points de code.
    const VIEWS = ['out', 'points'];
    if (!VIEWS.includes(s.view)) s.view = 'out';
    const resultBox = h('div.stack', { style: { flex: '1 1 auto', minHeight: '0', overflow: 'auto' } }, out, problems);
    Object.assign(table.style, { flex: '1 1 auto', minHeight: '0', overflow: 'auto' });
    const paintView = () => {
      resultBox.style.display = s.view === 'out' ? '' : 'none';
      table.style.display = s.view === 'points' ? '' : 'none';
    };
    const outPane = wbPane(null, resultBox, [
      segmented([{ value: 'out', label: t('tb.result') }, { value: 'points', label: t('tb.codePoints') }],
        s.view, (v) => { s.view = v; paintView(); }),
      h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
    ]);
    outPane.querySelector('.wb-pane-body').append(table);
    paintView();

    const swapMode = (mode) => {
      s.mode = MODES.includes(mode) ? mode : 'encode';
      const f = fieldsByMode[s.mode];
      for (const x of Object.values(fieldsByMode)) x.ta.style.display = x === f ? '' : 'none';
      inPane.querySelector('.wb-pane-title').textContent = t(f.label);
      inHint.textContent = f.hint ? t(f.hint) : '';
      inHint.hidden = !f.hint;
      // Nothing in the byte formatting applies when escapes go straight to text.
      formatRow.hidden = s.mode === 'unescape';
      upperRow.hidden = s.mode !== 'encode';
      render();
    };

    const wb = workbench({
      id: 'text-bytes',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          segmented([
            { value: 'encode', label: t('tb.modeEncode') },
            { value: 'decode', label: t('tb.modeDecode') },
            { value: 'unescape', label: t('tb.modeUnescape') },
          ], MODES.includes(s.mode) ? s.mode : 'encode', swapMode),
          formatRow,
          upperRow) },
      ],
      bar: stats,
      stage: wbPanes(inPane, outPane),
    });
    root.append(wb.el);

    swapMode(s.mode);
  },
};
