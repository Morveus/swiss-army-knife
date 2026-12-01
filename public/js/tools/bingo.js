import { h, field, segmented, toggleRow, toast } from '../ui.js';
import { store } from '../store.js';
import { keepAwake, buzz, SOUNDS } from '../lib/table.js';
import {
  PRESETS, presetById, makeGrids, newDraw, drawNext, board,
  MAX_GRIDS, MIN_MAX, MAX_MAX,
} from '../lib/bingo.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

/* Grids to print, and numbers to call.

   The print stylesheet is part of the tool rather than an afterthought: a page
   of grids that comes out with the sidebar, the buttons and a dark background
   is a page nobody prints twice. `@media print` in `app.css` strips the
   application down to the grids. */

export default {
  id: 'bingo',
  mount(root) {
    const { s } = store('tool.bingo', {
      preset: 'bingo75', count: 6, free: true, words: '', useWords: false, max: 75, view: 'grids',
    });
    if (!PRESETS.some((p) => p.id === s.preset)) s.preset = 'bingo75';
    if (!['grids', 'caller'].includes(s.view)) s.view = 'grids';

    keepAwake(root);

    const gridsBox = h('div.bg-grids');
    const boardBox = h('div.bg-callboard');
    const lastBox = h('div.stack.tight');

    let draw = newDraw(presetById(s.preset).max);

    const shape = () => {
      const preset = presetById(s.preset);
      return { rows: preset.rows, cols: preset.cols, max: Number(s.max) || preset.max, free: !!s.free };
    };

    /* --------------------------------- Grids -------------------------------- */

    const paintGrids = (run) => {
      gridsBox.replaceChildren(...run.grids.map((grid, i) => h('div.bg-grid', {},
        h('div.bg-grid-head', { text: t('bg.gridN', { n: i + 1 }) }),
        h('div.bg-grid-cells', { style: { gridTemplateColumns: `repeat(${grid.cols}, 1fr)` } },
          ...grid.cells.flat().map((value) => h('span.bg-grid-cell', {
            class: value === null ? 'free' : '',
            text: value === null ? '★' : String(value),
          }))))));
      if (!run.complete) {
        gridsBox.appendChild(h('p.note.warn', { text: t('bg.err.notEnoughGrids', { n: run.grids.length, asked: run.asked }) }));
      }
    };

    const generate = () => {
      try {
        const words = s.useWords
          ? String(s.words || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
          : null;
        const run = makeGrids(s.count, shape(), undefined, words);
        paintGrids(run);
      } catch (e) {
        gridsBox.replaceChildren(h('div.out.err', { text: e.message }));
      }
    };

    /* --------------------------------- Draws -------------------------------- */

    const paintBoard = () => {
      boardBox.replaceChildren(...board(draw, presetById(s.preset).cols).map((column) => h('div.bg-callcol', {},
        ...column.map((cell) => h('span.bg-callcell', {
          class: cell.drawn ? 'out' : '',
          text: String(cell.value),
        })))));
      const last = draw.drawn[draw.drawn.length - 1];
      lastBox.replaceChildren(
        h('div.bg-big', { text: last === undefined ? '·' : String(last), style: { fontSize: 'clamp(48px, 16vw, 150px)' } }),
        h('p.note', { text: t('bg.remaining', { n: num(draw.remaining.length), total: num(draw.max) }) }),
        h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-1)' } },
          ...draw.drawn.slice(-24).reverse().map((v) => h('span.chip', { text: String(v) }))),
      );
    };

    const callNext = () => {
      try {
        draw = drawNext(draw);
        buzz(30);
        SOUNDS.tick();
        paintBoard();
      } catch (e) { toast(e.message, 'err'); }
    };

    const resetDraw = () => { draw = newDraw(Number(s.max) || presetById(s.preset).max); paintBoard(); };

    /* --------------------------------- Inputs ------------------------------- */

    const countInput = h('input', { type: 'number', min: '1', max: String(MAX_GRIDS), value: String(s.count) });
    countInput.addEventListener('input', () => { s.count = Number(countInput.value) || 1; });

    const maxInput = h('input', { type: 'number', min: String(MIN_MAX), max: String(MAX_MAX), value: String(s.max) });
    maxInput.addEventListener('input', () => { s.max = Number(maxInput.value) || 75; });

    const wordsInput = h('textarea', { rows: '5', spellcheck: 'false', value: s.words, placeholder: t('bg.wordsPlaceholder') });
    wordsInput.addEventListener('input', () => { s.words = wordsInput.value; });

    /* The work area shows either the printable grids or the caller; a
       segmented control above it switches between the two. */
    const gridsView = h('div.bg-print.wb-print', {}, gridsBox);
    const callerView = h('div.stack', {},
      lastBox,
      h('div.row', { style: { flexWrap: 'wrap' } },
        h('button.btn.primary.bg-wide', { type: 'button', icon: 'dice', onclick: callNext }, t('bg.callNext')),
        h('button.btn.ghost', { type: 'button', icon: 'refresh', onclick: resetDraw }, t('bg.resetDraw'))),
      boardBox);
    const stage = h('div.stack');
    const showView = (v) => {
      s.view = v;
      stage.replaceChildren(v === 'caller' ? callerView : gridsView);
    };
    const viewSeg = h('div', {});
    const paintSeg = () => viewSeg.replaceChildren(segmented([
      { value: 'grids', label: t('bg.grids') },
      { value: 'caller', label: t('bg.caller') },
    ], s.view, showView));

    const wb = workbench({
      id: 'bingo',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('bg.preset'), segmented(PRESETS.map((p) => ({ value: p.id, label: t(`bg.preset.${p.id}`) })), s.preset, (v) => {
            s.preset = v;
            s.max = presetById(v).max;
            maxInput.value = String(s.max);
            resetDraw();
          })),
          h('div.grid2', {},
            field(t('bg.count'), countInput),
            field(t('bg.max'), maxInput)),
          toggleRow(t('bg.free'), s, 'free'),
        ] },
        { id: 'words', label: t('bg.words'), icon: 'type', body: [
          toggleRow(t('bg.useWords'), s, 'useWords'),
          field(t('bg.words'), wordsInput, t('bg.wordsHint')),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('bg.note') }) },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'hash', onclick: () => { generate(); showView('grids'); paintSeg(); } }, t('bg.generate')),
        h('button.btn.ghost', { type: 'button', icon: 'file', onclick: () => { showView('grids'); paintSeg(); globalThis.print?.(); } }, t('bg.print')),
      ],
      bar: viewSeg,
      stage,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    paintSeg();
    showView(s.view);

    generate();
    paintBoard();
  },
};
