/* Rich text editor → HTML.

   Two panes on the same document: a `contenteditable` on the left, the HTML
   source on the right, kept in step both ways.

   The rules this file follows, and the reason for each:

   - nothing that came from outside is ever handed to an HTML sink. Reading
     `editor.innerHTML` is safe (it is a read); writing one is not, and never
     happens here. The editor is rebuilt with `toDom()`, which only ever calls
     `createElement` and `createTextNode`;
   - what is pasted or dropped goes through `parseHtml` + `sanitize` first,
     and is inserted as real nodes at the caret. The clipboard of a browser is
     an untrusted channel: a page the user visited chose its contents;
   - alignment is a class, not an inline style. `style-src` carries no
     `'unsafe-inline'`, so a `style` attribute would be silently ignored;
   - the editor's own markup is cleaned on the way out, never on the way in
     while typing: rebuilding the DOM under a live caret would move it.

   `document.execCommand` is deprecated and irreplaceable: it is the only way
   to get bold, lists and a working undo stack out of a `contenteditable`
   without shipping an editor library — and this repository ships no
   dependency. Its output is presentational (`<b>`, `<font>`, inline styles);
   that is exactly what the sanitiser was written to clean up. */

import { h, field, copy, toast, clear, debounce } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  parseHtml, sanitize, serialize, toText, stats, toDom, safeUrl,
  ALIGN_CLASS, isBlock, LIMITS, RichTextError,
} from '../lib/richtext.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';

/** Toolbar entries driven by `execCommand`: [translation id, command]. */
const MARKS = [
  ['bold', 'bold'],
  ['italic', 'italic'],
  ['underline', 'underline'],
  ['strike', 'strikeThrough'],
];
const LISTS = [
  ['ul', 'insertUnorderedList'],
  ['ol', 'insertOrderedList'],
];
const BLOCKS = ['p', 'h1', 'h2', 'h3', 'blockquote', 'pre'];
const ALIGNS = ['left', 'center', 'right', 'justify'];
const ALIGN_VALUES = new Set(Object.values(ALIGN_CLASS));

/** The document a first visit starts from. It lives in the catalogues: it
    is prose, and prose is translated like the rest of the interface. */
const sample = () => t('richtext.sampleDoc');

/** Runs an editing command, ignoring a browser that does not know it. */
function exec(command, value = null) {
  try { document.execCommand(command, false, value); } catch { /* unsupported: the pane still works */ }
}

/** Plain text turned into paragraphs — built node by node, never as markup. */
function plainFragment(text, doc) {
  const frag = doc.createDocumentFragment();
  for (const para of String(text).split(/\n{2,}/)) {
    const p = doc.createElement('p');
    const lines = para.split('\n');
    lines.forEach((line, i) => {
      if (i) p.appendChild(doc.createElement('br'));
      p.appendChild(doc.createTextNode(line));
    });
    frag.appendChild(p);
  }
  return frag;
}

export default {
  id: 'richtext',
  mount(root) {
    const { s } = store('tool.richtext', { html: '', indent: '2' });
    const indentOf = () => (s.indent === 'tab' ? '\t' : ' '.repeat(Number(s.indent) || 2));

    const editor = h('div.rt-doc', {
      contenteditable: 'true', spellcheck: 'true', role: 'textbox',
      'aria-multiline': 'true', 'aria-label': t('richtext.editor'),
    });
    const pane = h('textarea.tall', { spellcheck: 'false', placeholder: t('richtext.htmlPlaceholder') });
    const status = h('div.row');

    let plainText = '';

    const fail = (e) => {
      status.replaceChildren(h('span.chip.danger', {
        text: e instanceof RichTextError ? e.message : t('richtext.failed'),
      }));
    };

    const setStatus = (tree, report) => {
      const st = stats(tree);
      status.replaceChildren(
        h('span.chip.ok', { text: t('richtext.clean') }),
        h('span.chip', { text: t('richtext.elements', { n: num(st.elements) }) }),
        h('span.chip', { text: t('richtext.words', { n: num(st.words) }) }),
        report.elements || report.attributes
          ? h('span.chip.warn', {
            text: t('richtext.stripped', { tags: num(report.elements), attrs: num(report.attributes) }),
          })
          : null,
      );
    };

    /** The editor is the source of truth: clean what it holds, publish it. */
    const fromEditor = () => {
      try {
        const { tree, report } = sanitize(parseHtml(editor.innerHTML));
        const html = serialize(tree, { indent: indentOf() });
        plainText = toText(tree);
        pane.value = html;
        s.html = html;
        setStatus(tree, report);
      } catch (e) { fail(e); }
    };

    /** The HTML pane is the source of truth: rebuild the editor from it.
        Only called while the pane has focus, so no caret is disturbed. */
    const fromPane = () => {
      try {
        const { tree, report } = sanitize(parseHtml(pane.value));
        clear(editor);
        editor.appendChild(toDom(tree, document));
        plainText = toText(tree);
        s.html = serialize(tree, { indent: indentOf() });
        setStatus(tree, report);
      } catch (e) { fail(e); }
    };

    /** Rebuilds the editor from a source of HTML: the stored document, the
        sample, or the result of an explicit clean-up. */
    const load = (source) => {
      try {
        const { tree } = sanitize(parseHtml(source));
        clear(editor);
        editor.appendChild(toDom(tree, document));
      } catch { clear(editor); }
      fromEditor();
    };

    editor.addEventListener('input', debounce(fromEditor, 160));
    pane.addEventListener('input', debounce(fromPane, 320));

    /* ------------------------------ paste ------------------------------ */

    /** Inserts a fragment at the caret, or at the end when the selection sits
        outside the editor (a paste triggered from the toolbar, say). */
    const insert = (frag) => {
      const last = frag.lastChild;
      const sel = window.getSelection();
      const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
      if (!range || !editor.contains(range.commonAncestorContainer)) {
        editor.appendChild(frag);
      } else {
        range.deleteContents();
        range.insertNode(frag);
        if (last) {
          range.setStartAfter(last);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      fromEditor();
    };

    /** Clipboard and drag-and-drop are the same untrusted channel: whatever
        arrives is parsed, bounded and filtered before it becomes a node. */
    const takeTransfer = (data, event) => {
      if (!data) return;
      event.preventDefault();
      const markup = data.getData('text/html');
      const plain = data.getData('text/plain');
      try {
        if (markup) {
          const { tree, report } = sanitize(parseHtml(markup));
          insert(toDom(tree, document));
          if (report.elements || report.attributes) {
            toast(t('richtext.pasteCleaned', { tags: num(report.elements), attrs: num(report.attributes) }));
          }
          return;
        }
        if (plain) insert(plainFragment(plain, document));
      } catch (e) {
        toast(e instanceof RichTextError ? e.message : t('richtext.failed'), 'err');
      }
    };

    editor.addEventListener('paste', (e) => takeTransfer(e.clipboardData, e));
    editor.addEventListener('drop', (e) => takeTransfer(e.dataTransfer, e));

    /* ----------------------------- alignment ----------------------------- */

    /** The block the caret sits in — alignment is a property of a block, and
        the only attribute the whitelist lets us set on one. */
    const currentBlock = () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return null;
      let node = sel.getRangeAt(0).startContainer;
      if (!editor.contains(node)) return null;
      for (let i = 0; node && node !== editor && i <= LIMITS.depth; i++, node = node.parentNode) {
        if (node.nodeType === 1 && isBlock(node.tagName.toLowerCase())) return node;
      }
      return null;
    };

    const align = (which) => {
      const block = currentBlock();
      if (!block) { toast(t('richtext.needBlock'), 'err'); return; }
      for (const cls of ALIGN_VALUES) block.classList.remove(cls);
      if (which !== 'left') block.classList.add(ALIGN_CLASS[which]);
      fromEditor();
    };

    /* ------------------------------ the link ----------------------------- */

    const linkInput = h('input', { type: 'text', placeholder: 'https://example.org', spellcheck: 'false' });
    const linkRow = h('div.row.rt-link', { hidden: true },
      linkInput,
      h('button.btn.sm.primary', { type: 'button', onclick: () => applyLink() }, t('richtext.linkApply')),
      h('button.btn.sm.ghost', {
        type: 'button',
        onclick: () => { editor.focus(); exec('unlink'); fromEditor(); },
      }, t('richtext.linkRemove')),
    );

    /** The same validation the sanitiser applies, run early so that a refused
        scheme is a message rather than a link that silently disappears. */
    function applyLink() {
      const url = safeUrl(linkInput.value);
      if (!url) { toast(t('richtext.badLink'), 'err'); return; }
      editor.focus();
      exec('createLink', url);
      fromEditor();
    }
    linkInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } });

    /* ------------------------------ toolbar ------------------------------ */

    /** Toolbar buttons must not take the focus: the selection they act upon
        lives in the editor, and clicking a button would collapse it. */
    const tool = (label, title, onclick, extra = '') => h(`button.btn.sm${extra}`, {
      type: 'button', text: label, title, 'aria-label': title,
      onmousedown: (e) => e.preventDefault(),
      onclick,
    });

    const bar = h('div.row.rt-bar');
    for (const [id, command] of MARKS) {
      bar.appendChild(tool(t(`richtext.mark.${id}`), t(`richtext.title.${id}`),
        () => { editor.focus(); exec(command); fromEditor(); }, `.rt-${id}`));
    }
    for (const [id, command] of LISTS) {
      bar.appendChild(tool(t(`richtext.mark.${id}`), t(`richtext.title.${id}`),
        () => { editor.focus(); exec(command); fromEditor(); }));
    }

    const blockSel = h('select', { 'aria-label': t('richtext.blockLabel') },
      ...BLOCKS.map((tag) => h('option', { value: tag, text: t(`richtext.block.${tag}`) })));
    blockSel.addEventListener('change', () => {
      editor.focus();
      exec('formatBlock', `<${blockSel.value}>`);
      fromEditor();
    });

    const alignBar = h('div.row.rt-bar');
    for (const which of ALIGNS) {
      alignBar.appendChild(tool(t(`richtext.mark.align-${which}`), t(`richtext.title.align-${which}`), () => align(which)));
    }

    const historyBar = h('div.row.rt-bar',
      tool(t('richtext.mark.undo'), t('richtext.title.undo'), () => { editor.focus(); exec('undo'); fromEditor(); }),
      tool(t('richtext.mark.redo'), t('richtext.title.redo'), () => { editor.focus(); exec('redo'); fromEditor(); }),
      tool(t('richtext.mark.clearFormat'), t('richtext.title.clearFormat'),
        () => { editor.focus(); exec('removeFormat'); fromEditor(); }),
      tool(t('richtext.mark.link'), t('richtext.title.link'), () => {
        linkRow.hidden = !linkRow.hidden;
        if (!linkRow.hidden) linkInput.focus();
      }),
    );

    const indentSel = h('select', { 'aria-label': t('richtext.indentLabel') },
      ...[['2', 'richtext.indent2'], ['4', 'richtext.indent4'], ['tab', 'richtext.indentTab']]
        .map(([v, key]) => h('option', { value: v, text: t(key), selected: s.indent === v })));
    indentSel.addEventListener('change', () => { s.indent = indentSel.value; fromEditor(); });

    /* ------------------------------- layout ------------------------------- */

    /* The toolbar is the first menu: it sits right beside the editor, and its
       buttons still never take the focus away from the selection. */
    const wb = workbench({
      id: 'richtext',
      sections: [
        {
          id: 'format', label: t('richtext.format'), icon: 'type',
          body: h('div.stack', {},
            wbGroup(null, bar),
            field(t('richtext.blockLabel'), blockSel),
            wbGroup(null, alignBar),
            wbGroup(null, historyBar, linkRow)),
        },
        {
          id: 'export', label: t('wb.sec.export'), icon: 'download',
          body: h('div.stack', {},
            field(t('richtext.indentLabel'), indentSel),
            h('div.grid2', {},
              h('button.btn.sm.ghost', {
                type: 'button', icon: 'refresh',
                onclick: () => { load(pane.value); toast(t('richtext.cleaned')); },
              }, t('richtext.cleanNow')),
              h('button.btn.sm.ghost', {
                type: 'button', onclick: () => { pane.value = sample(); fromPane(); },
              }, t('richtext.sample')))),
        },
        {
          id: 'help', label: t('wb.sec.help'), icon: 'book',
          body: h('div.stack', {}, ...['safety', 'note'].map((key) => h('p.wb-note', { text: t(`richtext.${key}`) }))),
        },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(pane.value) }, t('richtext.copyHtml')),
        h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(plainText, t('richtext.copiedText')) },
          t('richtext.copyText')),
      ],
      bar: status,
      stage: wbPanes(
        wbPane(t('richtext.editor'), editor, h('button.btn.sm.ghost', {
          type: 'button', icon: 'trash',
          onclick: () => { clear(editor); fromEditor(); editor.focus(); },
        }, t('richtext.clear'))),
        wbPane(t('richtext.html'), pane)),
    });
    root.append(wb.el);

    // `styleWithCSS` off asks the browser for `<b>` rather than a span with an
    // inline style; the paragraph separator asks for `<p>` rather than `<div>`.
    // Both only reduce the work the sanitiser has to do — neither is trusted.
    exec('styleWithCSS', 'false');
    exec('defaultParagraphSeparator', 'p');

    load(typeof s.html === 'string' && s.html ? s.html : sample());
  },
};
