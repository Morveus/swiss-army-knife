import { h, field, copy, download, segmented, toggleRow, debounce } from '../ui.js';
import { store } from '../store.js';
import {
  SORT_MODES, SET_OPS, processLines, processSets, duplicatesOf,
  trimLines, removeEmpty, splitLines,
  MAX_LINES, MAX_LINE_LEN, MAX_AFFIX,
} from '../lib/lines.js';
import { t, num } from '../i18n.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';

/* Everything the tool knows how to do lives in lib/lines.js. This module only
   wires controls onto that pipeline and paints the result — no logic of its own,
   and no HTML sink: the output is a textarea's `value` and the counters are text
   nodes, so nothing pasted here is ever parsed as markup.

   The two modes share their controls rather than owning two copies of them: the
   cards that only make sense for one list are hidden, not rebuilt, so switching
   modes never loses what was typed in them. */

const MODES = ['single', 'sets'];
/* Repeated lines are listed, not dumped: a list of fifty thousand lines whose
   every line repeats would otherwise print fifty thousand chips. */
const MAX_DUP_CHIPS = 40;
/* A repeated line is shown as a chip, so it is shown short. */
const CHIP_LEN = 60;

export default {
  id: 'lines',
  mount(root) {
    const { s } = store('tool.lines', {
      mode: 'single',
      input: '',
      listB: '',
      op: 'union',
      trim: false,
      dropEmpty: false,
      dedupe: false,
      sort: 'none',
      reverse: false,
      shuffle: false,
      prefix: '',
      suffix: '',
      number: false,
      numberStart: 1,
      numberStep: 1,
      numberSeparator: '. ',
      numberPad: false,
      caseSensitive: true,
      accentSensitive: true,
    });
    if (!MODES.includes(s.mode)) s.mode = 'single';
    if (!SORT_MODES.includes(s.sort)) s.sort = 'none';
    if (!SET_OPS.includes(s.op)) s.op = 'union';

    /* ------------------------------- Controls ------------------------------ */
    const inputA = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('lines.placeholderA'), value: s.input });
    const inputB = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('lines.placeholderB'), value: s.listB });
    const out = h('textarea', { class: 'tall', spellcheck: 'false', readonly: true, placeholder: t('lines.outPlaceholder') });

    const stats = h('div.row');
    const notes = h('div.row');
    const dupBox = h('div');

    const numInput = (key, min, max) => {
      const el = h('input', { type: 'number', min: String(min), max: String(max), value: String(s[key]) });
      el.addEventListener('input', () => { s[key] = Number(el.value); render(); });
      return el;
    };
    const textInput = (key, placeholder) => {
      const el = h('input', { type: 'text', maxlength: String(MAX_AFFIX), placeholder, value: String(s[key] ?? '') });
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      return el;
    };

    const sortSelect = h('select', {}, ...SORT_MODES.map((m) => h('option', { value: m, selected: s.sort === m, text: t(`lines.sort.${m}`) })));
    sortSelect.addEventListener('change', () => {
      s.sort = SORT_MODES.includes(sortSelect.value) ? sortSelect.value : 'none';
      render();
    });

    const opRow = segmented(SET_OPS.map((o) => ({ value: o, label: t(`lines.op.${o}`) })), s.op, (v) => { s.op = v; render(); });

    const shuffleSwitch = toggleRow(t('lines.shuffle'), s, 'shuffle', () => render());
    const reshuffle = h('button.btn', {
      type: 'button',
      title: t('lines.reshuffleHint'),
      onclick: () => {
        s.shuffle = true;
        const box = shuffleSwitch.querySelector('input');
        if (box) box.checked = true;
        render();
      },
    }, h('span', { icon: 'dice' }), t('lines.reshuffle'));

    /* --------------------------------- Cards ------------------------------- */
    const dedupeSwitch = toggleRow(t('lines.dedupe'), s, 'dedupe', () => render());

    const listBPane = wbPane(t('lines.listB'), inputB);
    const setsCard = wbGroup(t('lines.setOp'), opRow, h('p.wb-note', { text: t('lines.setHint') }));

    const tidyCard = h('div.stack', {},
      wbGroup(null,
        toggleRow(t('lines.trim'), s, 'trim', () => render()),
        toggleRow(t('lines.dropEmpty'), s, 'dropEmpty', () => render()),
        dedupeSwitch),
      wbGroup(null,
        toggleRow(t('lines.caseSensitive'), s, 'caseSensitive', () => render()),
        toggleRow(t('lines.accentSensitive'), s, 'accentSensitive', () => render())));

    const shuffleRow = h('div.stack.tight', {}, shuffleSwitch, reshuffle);
    const orderCard = h('div.stack', {},
      field(t('lines.sortMode'), sortSelect, t('lines.sortHint')),
      toggleRow(t('lines.reverse'), s, 'reverse', () => render()),
      shuffleRow);

    const decorateCard = h('div.stack', {},
      h('div.grid2', {},
        field(t('lines.prefix'), textInput('prefix', t('lines.prefixPlaceholder'))),
        field(t('lines.suffix'), textInput('suffix', t('lines.suffixPlaceholder')))),
      wbGroup(null,
        toggleRow(t('lines.number'), s, 'number', () => render()),
        toggleRow(t('lines.numberPad'), s, 'numberPad', () => render())),
      h('div.grid2', {},
        field(t('lines.numberStart'), numInput('numberStart', -1000000, 1000000)),
        field(t('lines.numberStep'), numInput('numberStep', -10000, 10000)),
        field(t('lines.numberSeparator'), textInput('numberSeparator', t('lines.numberSeparatorPlaceholder')))));

    const dupCard = h('div.stack', {}, h('p.wb-note', { text: t('lines.duplicates') }), dupBox);
    const decorateOff = h('p.wb-note', { text: t('lines.singleOnly') });
    const dupOff = h('p.wb-note', { text: t('lines.singleOnly') });

    /* ------------------------------- Rendering ----------------------------- */
    /* The counters read as chips above the work area, like every workbench. */
    const tile = (label, value) => h('span.chip', { text: `${label} · ${value}` });

    const renderNotes = (st) => {
      const list = [];
      if (st.truncated) list.push(t('lines.truncated', { n: num(MAX_LINES) }));
      if (st.cut) list.push(t('lines.cutLines', { n: num(st.cut), len: num(MAX_LINE_LEN) }));
      notes.replaceChildren(...list.map((text) => h('span.chip.warn', { text })));
    };

    /* The repeats are counted on the tidied list, so that "  a" and "a" count as
       the same line exactly when the trim switch says they do. */
    const renderDuplicates = () => {
      let lines = splitLines(inputA.value).lines;
      if (s.trim) lines = trimLines(lines);
      if (s.dropEmpty) lines = removeEmpty(lines);
      const dups = duplicatesOf(lines, { caseSensitive: s.caseSensitive, accentSensitive: s.accentSensitive });
      if (!dups.length) { dupBox.replaceChildren(h('div.empty', { text: t('lines.noDuplicates') })); return; }
      const shown = dups.slice(0, MAX_DUP_CHIPS);
      dupBox.replaceChildren(h('div.row', {},
        ...shown.map((d) => h('span.chip', { text: `${d.line.slice(0, CHIP_LEN)} · ${d.count}×` })),
        dups.length > shown.length ? h('span.chip', { text: t('lines.moreDuplicates', { n: num(dups.length - shown.length) }) }) : null));
    };

    const render = () => {
      const sets = s.mode === 'sets';
      listBPane.hidden = !sets;
      setsCard.hidden = !sets;
      decorateCard.hidden = sets;
      dupCard.hidden = sets;
      decorateOff.hidden = !sets;
      dupOff.hidden = !sets;
      dedupeSwitch.hidden = sets;      // a set never has repeats: the switch would be a lie
      shuffleRow.hidden = sets;

      if (sets) {
        const r = processSets(inputA.value, inputB.value, {
          op: s.op, trim: s.trim, dropEmpty: s.dropEmpty, sort: s.sort, reverse: s.reverse,
          caseSensitive: s.caseSensitive, accentSensitive: s.accentSensitive,
        });
        out.value = r.lines.join('\n');
        stats.replaceChildren(
          tile(t('lines.statInA'), num(r.stats.inputA)),
          tile(t('lines.statInB'), num(r.stats.inputB)),
          tile(t('lines.statOut'), num(r.stats.output)),
          tile(t('lines.statDuplicates'), num(r.stats.duplicates)),
        );
        renderNotes(r.stats);
        return;
      }

      const r = processLines(inputA.value, {
        trim: s.trim, dropEmpty: s.dropEmpty, dedupe: s.dedupe,
        sort: s.sort, reverse: s.reverse, shuffle: s.shuffle,
        prefix: s.prefix, suffix: s.suffix,
        number: s.number, numberStart: s.numberStart, numberStep: s.numberStep,
        numberSeparator: s.numberSeparator, numberPad: s.numberPad,
        caseSensitive: s.caseSensitive, accentSensitive: s.accentSensitive,
      });
      out.value = r.lines.join('\n');
      stats.replaceChildren(
        tile(t('lines.statIn'), num(r.stats.input)),
        tile(t('lines.statOut'), num(r.stats.output)),
        tile(s.dedupe ? t('lines.statDuplicates') : t('lines.statRepeats'), num(s.dedupe ? r.stats.duplicates : r.stats.repeats)),
      );
      renderNotes(r.stats);
      renderDuplicates();
    };

    /* A big paste should not re-sort on every keystroke of it. */
    const onInput = debounce(() => { s.input = inputA.value; s.listB = inputB.value; render(); }, 140);
    inputA.addEventListener('input', onInput);
    inputB.addEventListener('input', onInput);

    const actions = [
      h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(out.value) }, t('lines.copy')),
      h('button.btn', { type: 'button', icon: 'download', onclick: () => download('lines.txt', out.value, 'text/plain;charset=utf-8') }, t('lines.download')),
    ];
    const reuse = h('button.btn.sm.ghost', { type: 'button', icon: 'refresh', title: t('lines.reuseHint'), onclick: () => { inputA.value = out.value; s.input = out.value; render(); } }, t('lines.reuse'));

    const wb = workbench({
      id: 'lines',
      sections: [
        {
          id: 'mode', label: t('lines.modeShort'), icon: 'diff',
          body: h('div.stack', {},
            segmented(MODES.map((m) => ({ value: m, label: t(`lines.mode.${m}`) })), s.mode, (v) => { s.mode = v; render(); }),
            setsCard),
        },
        { id: 'tidy', label: t('lines.tidy'), icon: 'filter', body: h('div.stack', {}, tidyCard, wbGroup(t('lines.order'), orderCard)) },
        { id: 'decorate', label: t('lines.decorateShort'), icon: 'wand', body: h('div.stack', {}, decorateOff, wbGroup(t('lines.decorate'), decorateCard)) },
        { id: 'dups', label: t('lines.duplicatesShort'), icon: 'duplicate', body: h('div.stack', {}, dupOff, dupCard) },
      ],
      actions,
      bar: [stats, notes],
      stage: wbPanes(wbPane(t('lines.listA'), inputA), listBPane, wbPane(t('lines.result'), out, reuse)),
    });
    root.append(wb.el);

    render();
  },
};
