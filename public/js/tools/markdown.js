/* Markdown preview: write on the left, read the result on the right.

   Every line of rendering happens in `lib/markdown.js`, which builds a tree
   and hands it to `toDom()`. This file never touches an HTML sink: the
   preview is filled with `replaceChildren(fragment)`, and the HTML pane is a
   `.out` block whose content is text. What the source document says has no
   way of becoming markup here.

   Two consequences are visible in the interface, and deliberately so:
   - a remote image is not fetched, it is replaced by a labelled box. Loading
     it would be a third-party request, which this application does not make;
   - raw HTML written in the document appears as the characters it is made of,
     because a preview that ran it would be an open door. */

import { h, output, copy, toast, download, debounce, switchBox } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { parseMarkdown, toDom, toHtml, stats, MarkdownError } from '../lib/markdown.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

const VIEWS = ['preview', 'html'];

/** The line each block of the preview came from, top to bottom. */
function lineMarks(node) {
  const marks = [];
  for (const el of node.querySelectorAll('[data-line]')) {
    if (el.parentElement !== node) continue;    // only the top level: enough to place the view
    const line = Number(el.dataset.line);
    if (Number.isFinite(line)) marks.push({ line, top: el.offsetTop });
  }
  return marks;
}

/** Where a source line sits in the preview, interpolated between two marks. */
function offsetForLine(marks, line, fallbackHeight) {
  if (!marks.length) return null;
  if (line <= marks[0].line) return 0;
  for (let i = 0; i < marks.length - 1; i++) {
    const a = marks[i];
    const b = marks[i + 1];
    if (line >= a.line && line <= b.line) {
      const span = b.line - a.line;
      const ratio = span > 0 ? (line - a.line) / span : 0;
      return a.top + (b.top - a.top) * ratio;
    }
  }
  const last = marks[marks.length - 1];
  return Math.min(last.top, fallbackHeight);
}

export default {
  id: 'markdown',
  mount(root) {
    const { s } = store('tool.markdown', { input: '', view: 'preview', sync: true });
    if (!VIEWS.includes(s.view)) s.view = 'preview';

    const ta = h('textarea', {
      class: 'md-src', spellcheck: 'false', value: s.input, placeholder: t('markdown.placeholder'),
    });
    const preview = h('div.md-doc', { tabindex: '0', role: 'document', 'aria-label': t('markdown.preview') });
    const htmlOut = output(t('markdown.htmlEmpty'));
    const status = h('div.row.md-status');

    let marks = [];
    let currentHtml = '';

    const render = () => {
      status.replaceChildren();
      const source = ta.value;
      if (!source.trim()) {
        preview.replaceChildren(h('p.md-hint', { text: t('markdown.empty') }));
        htmlOut.set('');
        currentHtml = '';
        marks = [];
        return;
      }
      try {
        const tree = parseMarkdown(source);
        currentHtml = toHtml(tree);
        // `toDom` only ever calls `createElement` and `createTextNode`: the
        // document being previewed never reaches an HTML sink.
        preview.replaceChildren(toDom(tree, document));
        htmlOut.set(currentHtml);
        marks = lineMarks(preview);

        const st = stats(tree);
        status.append(
          h('span.chip.ok', { text: t('markdown.read') }),
          h('span.chip', { text: t('markdown.words', { n: num(st.words) }) }),
          ...(st.headings ? [h('span.chip', { text: t('markdown.headings', { n: num(st.headings) }) })] : []),
          ...(st.links ? [h('span.chip', { text: t('markdown.links', { n: num(st.links) }) })] : []),
          ...(st.images ? [h('span.chip', { text: t('markdown.images', { n: num(st.images) }) })] : []),
          ...(st.tables ? [h('span.chip', { text: t('markdown.tables', { n: num(st.tables) }) })] : []),
          ...(st.code ? [h('span.chip', { text: t('markdown.codeBlocks', { n: num(st.code) }) })] : []),
          ...(st.tasks ? [h('span.chip', { text: t('markdown.tasks', { n: num(st.tasks) }) })] : []),
        );
        if (st.images) status.appendChild(h('span.chip.warn', { text: t('markdown.imagesOffline') }));
      } catch (e) {
        const message = e instanceof MarkdownError ? e.message : t('markdown.failed');
        preview.replaceChildren(h('p.md-hint', { text: message }));
        htmlOut.set(message, true);
        currentHtml = '';
        marks = [];
        status.appendChild(h('span.chip.danger', { text: t('markdown.refused') }));
      }
    };

    /* ---------------------------- scroll sync ---------------------------- */
    /* The source drives the preview: the line at the top of the textarea is
       looked up among the blocks, which carry the line they came from. A
       document without blocks (one long paragraph) falls back on the ratio. */
    let syncing = false;

    const lineHeight = () => {
      const parsed = parseFloat(getComputedStyle(ta).lineHeight);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 20;
    };

    const syncFromSource = () => {
      if (!s.sync || syncing || s.view !== 'preview') return;
      syncing = true;
      const max = ta.scrollHeight - ta.clientHeight;
      const target = preview.scrollHeight - preview.clientHeight;
      if (max <= 0 || target <= 0) { syncing = false; return; }
      const top = offsetForLine(marks, Math.round(ta.scrollTop / lineHeight()), preview.scrollHeight);
      preview.scrollTop = top === null ? (ta.scrollTop / max) * target : Math.min(top, target);
      requestAnimationFrame(() => { syncing = false; });
    };

    const syncFromPreview = () => {
      if (!s.sync || syncing) return;
      syncing = true;
      const max = preview.scrollHeight - preview.clientHeight;
      const target = ta.scrollHeight - ta.clientHeight;
      if (max > 0 && target > 0) ta.scrollTop = (preview.scrollTop / max) * target;
      requestAnimationFrame(() => { syncing = false; });
    };

    ta.addEventListener('scroll', syncFromSource);
    preview.addEventListener('scroll', syncFromPreview);

    const onInput = debounce(() => { render(); syncFromSource(); }, 140);
    ta.addEventListener('input', () => { s.input = ta.value; onInput(); });

    /* ------------------------------ printing ------------------------------ */
    /* Printing hides everything but the preview, through a class the stylesheet
       reads. The class is removed as soon as the dialog closes, and on the
       browsers that do not fire `afterprint`, on the next frame anyway. */
    const print = () => {
      if (!ta.value.trim()) { toast(t('markdown.nothingToPrint'), 'err'); return; }
      if (s.view !== 'preview') { pick('preview'); }
      document.body.classList.add('md-printing');
      const done = () => {
        document.body.classList.remove('md-printing');
        window.removeEventListener('afterprint', done);
      };
      window.addEventListener('afterprint', done);
      window.print();
      setTimeout(done, 1000);
    };

    /* -------------------------------- panes ------------------------------- */
    /* One result pane, whose body is the preview or the HTML: switching view
       swaps the node, it never rebuilds it. */
    const resultPane = wbPane(t(`markdown.${s.view}`), preview);
    const resultTitle = resultPane.querySelector('.wb-pane-title');
    const resultBody = resultPane.querySelector('.wb-pane-body');

    const viewRow = h('div.seg', { role: 'group', 'aria-label': t('markdown.view') });
    const pick = (view) => {
      s.view = view;
      for (const b of viewRow.querySelectorAll('button[data-view]')) {
        b.setAttribute('aria-pressed', String(b.dataset.view === view));
      }
      resultTitle.textContent = t(`markdown.${view}`);
      resultBody.replaceChildren(view === 'html' ? htmlOut : preview);
      if (view === 'preview') { marks = lineMarks(preview); syncFromSource(); }
    };
    for (const view of VIEWS) {
      viewRow.appendChild(h('button', {
        type: 'button', text: t(`markdown.${view}`), dataset: { view },
        'aria-pressed': String(s.view === view),
        onclick: () => pick(view),
      }));
    }
    resultPane.querySelector('.wb-pane-head').append(h('div.wb-pane-actions', {}, viewRow));

    const syncBox = switchBox(t('markdown.syncScroll'), s.sync, (on) => { s.sync = on; syncFromSource(); });

    const wb = workbench({
      id: 'markdown',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {}, syncBox) },
        {
          id: 'help', label: t('wb.sec.help'), icon: 'book',
          body: h('div.stack', {}, ...['safety', 'remoteImages', 'offline'].map((key) => h('p.wb-note', { text: t(`markdown.${key}`) }))),
        },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(currentHtml) }, t('markdown.copyHtml')),
        h('button.btn', {
          type: 'button', icon: 'download',
          onclick: () => (currentHtml
            ? download('document.html', currentHtml, 'text/html')
            : toast(t('markdown.nothingToDownload'), 'err')),
        }, t('markdown.download')),
        h('button.btn.ghost', { type: 'button', icon: 'file', onclick: print }, t('markdown.print')),
      ],
      bar: status,
      stage: wbPanes(
        wbPane(t('markdown.source'), ta, [
          h('button.btn.sm.ghost', {
            type: 'button',
            onclick: () => { ta.value = t('markdown.sampleDoc'); s.input = ta.value; render(); },
          }, t('markdown.sample')),
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'trash',
            onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
          }, t('markdown.clear')),
        ]),
        resultPane),
    });
    root.append(wb.el);

    pick(s.view);
    render();
    if (s.view === 'preview') marks = lineMarks(preview);
  },
};
