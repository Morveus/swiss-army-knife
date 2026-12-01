/* The "input -> output" template reused by most converters: persisted input,
   recomputation as you type, mode switching, copy, swap.

   It lays the tool out on the shared workbench (js/workbench.js): the modes
   and the `extra` controls in a « Réglages » menu on the left, any further
   menus the tool brings (`sections`), an « Aide » menu when `help` is given,
   and the input and output panes side by side on the right.

   Labels are resolved at mount time: a language change remounts the tool, so
   everything refreshes with no extra code here. */

import { h, output, copy, toast, download, segmented } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

/**
 * @param {object} o
 * @param {Array<{id:string,label:string,icon?:string,body:Node|(()=>Node)}>} [o.sections]
 *        menus added after « Réglages » (a file mode, a decomposition…)
 * @param {string[]} [o.help] paragraphs of the « Aide » menu
 * @returns {HTMLElement} the workbench element, ready to append
 */
export function converter({
  id, modes = null, run, defaults = {},
  inputLabel = null, outputLabel = null,
  placeholder = null, emptyOut = null,
  swap = null, extra = null, mono = true, rows = 'tall',
  sections = [], help = null,
}) {
  const { s } = store(`tool.${id}`, { input: '', mode: modes?.[0]?.value ?? '', ...defaults });

  const out = output(emptyOut ?? t('conv.empty'));
  const ta = h('textarea', { class: rows, placeholder: placeholder ?? t('conv.placeholder'), spellcheck: 'false', value: s.input || '' });
  if (!mono) ta.style.fontFamily = 'var(--font-ui)';

  const render = () => {
    try {
      const r = run(ta.value, s);
      out.set(r ?? '', false);
    } catch (e) {
      out.set(e && e.message ? e.message : String(e), true);
    }
  };
  ta.addEventListener('input', () => { s.input = ta.value; render(); });

  // The modes are a segmented control; its buttons keep `data-mode`, so a
  // swap can re-press the right one.
  let modeSeg = null;
  if (modes) {
    modeSeg = segmented(modes, s.mode, (v) => { s.mode = v; render(); });
    [...modeSeg.children].forEach((b, i) => { b.dataset.mode = modes[i].value; });
  }
  const syncModes = () => {
    if (!modeSeg) return;
    for (const b of modeSeg.children) b.setAttribute('aria-pressed', String(b.dataset.mode === s.mode));
  };

  const clearBtn = h('button.btn.sm.ghost', { type: 'button', icon: 'trash', onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); } }, t('conv.clear'));
  const swapBtn = swap ? h('button.btn', { type: 'button', icon: 'refresh', onclick: () => {
    ta.value = out.textContent; s.input = ta.value; swap(s); syncModes(); render(); ta.focus();
  } }, t('conv.swap')) : null;

  const outActions = [
    h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('conv.copy')),
    h('button.btn.sm.ghost', { type: 'button', icon: 'download', onclick: () => {
      if (!out.textContent) return toast(t('conv.nothingToDownload'), 'err');
      download(`${id}.txt`, out.textContent, 'text/plain;charset=utf-8');
    } }, t('conv.download')),
  ];

  const optionsBody = modeSeg || extra ? h('div.stack', {}, modeSeg, extra ? extra(s, render) : null) : null;
  const wb = workbench({
    id,
    sections: [
      optionsBody ? { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: optionsBody } : null,
      ...sections,
      help?.length ? { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => help.map((p) => h('p', { text: p })) } : null,
    ].filter(Boolean),
    actions: swapBtn,
    stage: wbPanes(
      wbPane(inputLabel ?? t('conv.input'), ta, clearBtn),
      wbPane(outputLabel ?? t('conv.output'), out, outActions),
    ),
  });
  render();
  return wb.el;
}
