/* ASCII art banner generator.
   Every drawing decision lives in js/lib/figlet.js; this module only wires it
   to the DOM — through `h()`, so nothing is ever parsed as HTML. */

import { h, field, copy, download, toast, segmented } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  FONTS, ALIGNMENTS, COMMENT_STYLES, DEFAULT_FONT, DEFAULT_COMMENT,
  MAX_INPUT, MIN_WIDTH, MAX_WIDTH, DEFAULT_WIDTH,
  loadFont, cachedFont, normalizeFont, normalizeComment, clampWidth, renderBanner, commentBlock,
} from '../lib/figlet.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';

/** The sample drawn in the font list. Short on purpose: six previews of a
    whole sentence would be six horizontal scrollbars. */
const SAMPLE = 'Abc 123';

export default {
  id: 'ascii-art',
  mount(root) {
    const { s } = store('tool.ascii-art', {
      input: 'Swiss Army Knife', font: DEFAULT_FONT, align: 'left',
      width: DEFAULT_WIDTH, comment: DEFAULT_COMMENT,
    });
    // Settings read back from localStorage are not necessarily valid ones.
    s.font = normalizeFont(s.font);
    s.comment = normalizeComment(s.comment);
    s.align = ALIGNMENTS.includes(s.align) ? s.align : 'left';
    s.width = clampWidth(s.width);

    const out = h('div.out.art', { dataset: { empty: t('aa.outEmpty') } });
    const note = h('p.note');
    let text = '';

    const input = h('input', {
      type: 'text', spellcheck: 'false', maxlength: String(MAX_INPUT),
      value: typeof s.input === 'string' ? s.input : '',
      placeholder: t('aa.placeholder'),
    });

    const fontSelect = h('select', {}, ...FONTS.map((f) => h('option', {
      value: f.id, selected: f.id === s.font, text: t(`aa.font.${f.id}`),
    })));

    const commentSelect = h('select', {}, ...COMMENT_STYLES.map((c) => h('option', {
      value: c.id, selected: c.id === s.comment, text: t(`aa.comment.${c.id}`),
    })));

    const widthInput = h('input', {
      type: 'number', min: String(MIN_WIDTH), max: String(MAX_WIDTH), step: '5',
      value: String(s.width),
    });

    const alignSeg = segmented(
      ALIGNMENTS.map((a) => ({ value: a, label: t(`aa.align.${a}`) })),
      s.align,
      (value) => { s.align = value; render(); },
    );

    /* --------------------------------- Render -------------------------------- */

    const render = () => {
      const font = cachedFont(s.font);
      if (!font) { note.textContent = t('aa.loading'); return; }

      const r = renderBanner(input.value, font, { width: s.width, align: s.align });
      text = r.lines.length ? commentBlock(r.lines, s.comment) : '';
      out.textContent = text;

      note.textContent = r.lines.length
        ? [
          t('aa.stat', { w: num(r.width), n: num(r.lines.length) }),
          r.wrapped ? t('aa.wrapped') : '',
          r.truncated ? t('aa.truncated', { n: num(MAX_INPUT) }) : '',
          r.missing.length ? t('aa.missing', { chars: r.missing.slice(0, 8).join(' ') }) : '',
        ].filter(Boolean).join(' · ')
        : '';
    };

    /* Each font is a separate module: opening the tool downloads exactly one,
       and changing font downloads exactly one more. */
    const refresh = () => {
      if (cachedFont(s.font)) { render(); return; }
      note.textContent = t('aa.loading');
      const wanted = s.font;
      loadFont(wanted)
        .then(() => { if (s.font === wanted) render(); })
        .catch(() => { note.textContent = t('aa.loadError'); });
    };

    input.addEventListener('input', () => { s.input = input.value; render(); });
    fontSelect.addEventListener('change', () => { s.font = normalizeFont(fontSelect.value); refresh(); });
    commentSelect.addEventListener('change', () => { s.comment = normalizeComment(commentSelect.value); render(); });
    widthInput.addEventListener('input', () => { s.width = clampWidth(widthInput.value); render(); });
    widthInput.addEventListener('change', () => { widthInput.value = String(s.width); render(); });

    const actions = [
      h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(text) }, t('conv.copy')),
      h('button.btn', {
        type: 'button', icon: 'download',
        onclick: () => {
          if (!text) return toast(t('conv.nothingToDownload'), 'err');
          download('banniere.txt', text, 'text/plain;charset=utf-8');
        },
      }, t('conv.download')),
    ];
    const clearBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'trash',
      onclick: () => { input.value = ''; s.input = ''; render(); input.focus(); },
    }, t('conv.clear'));

    /* ------------------------------ Font previews ----------------------------- */
    /* Folded away, and loaded only when unfolded: the six previews are six
       module downloads, and nobody owes them just for opening the tool. */
    const previews = h('div.stack.tight');
    let previewsLoaded = false;

    const loadPreviews = () => {
      if (previewsLoaded) return;
      previewsLoaded = true;
      previews.replaceChildren(h('p.note', { text: t('aa.loading') }));
      const rows = [];
      // One font at a time, in order: six parallel imports on a slow link
      // would only make the whole list arrive later.
      FONTS.reduce((chain, f) => chain.then(async () => {
        const font = await loadFont(f.id).catch(() => null);
        const art = font ? renderBanner(SAMPLE, font, { width: MAX_WIDTH }).lines.join('\n') : '';
        rows.push(h('button.tool-card', {
          type: 'button', title: t('aa.pickFont'),
          style: { alignItems: 'stretch', gap: 'var(--sp-2)' },
          onclick: () => { s.font = f.id; fontSelect.value = f.id; refresh(); },
        },
        h('div.row', { style: { gap: 'var(--sp-2)' } },
          h('span.chip', { text: t(`aa.font.${f.id}`) }),
          h('span.chip', { text: f.ascii ? t('aa.pureAscii') : t('aa.unicode') })),
        h('div.out.art', { text: art || t('aa.loadError') })));
        previews.replaceChildren(...rows);
      }), Promise.resolve());
    };


    /* The previews are a menu of their own, built on first opening: the six
       downloads still happen only when someone asks for them. */
    const wb = workbench({
      id: 'ascii-art',
      sections: [
        {
          id: 'input', label: t('wb.sec.input'), icon: 'type',
          body: h('div.stack', {}, field(t('aa.text'), input, t('aa.hint')), h('div.row', {}, clearBtn)),
        },
        {
          id: 'options', label: t('wb.sec.style'), icon: 'settings',
          body: h('div.stack', {},
            field(t('aa.font'), fontSelect),
            h('div.grid2', {}, field(t('aa.width'), widthInput), field(t('aa.comment'), commentSelect)),
            wbGroup(t('aa.align'), alignSeg)),
        },
        {
          id: 'fonts', label: t('aa.fontsShort'), icon: 'eye',
          body: () => { loadPreviews(); return h('div.stack', {}, h('p.wb-note', { text: t('aa.fonts') }), previews); },
        },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('aa.note') }) },
      ],
      actions,
      stage: wbPanes(wbPane(t('aa.output'), out, null, note)),
    });
    root.append(wb.el);

    refresh();
  },
};
