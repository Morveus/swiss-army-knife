import { h, output, copy, toast, segmented } from '../ui.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';
import { t, tn } from '../i18n.js';
import { parseCurl, toFetch, toXhr, toAxios, maskRequest, MASK } from '../lib/curl.js';

/* A pasted curl command almost always carries an `Authorization` header or a
   session cookie. Nothing typed here is written to localStorage — this tool is
   the one exception to the "everything persists as you type" rule — and the
   generated code is displayed as text, never executed. */

const BODY_LABEL = { none: 'curl.body.none', text: 'curl.body.text', urlencoded: 'curl.body.urlencoded', multipart: 'curl.body.multipart', file: 'curl.body.file' };

export default {
  id: 'curl-to-fetch',
  mount(root) {
    const ta = h('textarea', {
      spellcheck: 'false', autocomplete: 'off', rows: '6',
      placeholder: t('curl.placeholder'),
    });
    ta.style.fontFamily = 'var(--font-mono)';

    const chips = h('div.row');
    const notes = h('div.stack.tight');
    const fetchOut = output(t('curl.empty'));
    const xhrOut = output(t('curl.empty'));
    const axiosOut = output(t('curl.empty'));

    let masked = true;
    const maskInput = h('input', { type: 'checkbox', checked: masked, onchange: (e) => { masked = e.target.checked; render(); } });
    const maskSwitch = h('label.switch', {}, maskInput, h('span.track', {}, h('span.thumb')), h('span', { text: t('curl.mask') }));

    const clearAll = () => {
      chips.replaceChildren();
      notes.replaceChildren();
      for (const out of [fetchOut, xhrOut, axiosOut]) out.set('');
    };

    const render = () => {
      clearAll();
      const source = ta.value.trim();
      if (!source) return;

      let req;
      try {
        req = parseCurl(source);
      } catch (e) {
        fetchOut.set(e.message, true);
        return;
      }

      const shown = masked ? maskRequest(req) : req;
      fetchOut.set(toFetch(shown));
      xhrOut.set(toXhr(shown));
      axiosOut.set(toAxios(shown));

      chips.append(
        h('span.chip.accent', { text: shown.method }),
        h('span.chip', { text: tn('curl.headerCount', req.headers.length) }),
        h('span.chip', { text: t(BODY_LABEL[req.body.kind] ?? 'curl.body.text') }),
        h('span.chip', { text: t(req.redirect === 'follow' ? 'curl.redirectFollow' : 'curl.redirectManual') }),
      );
      if (req.cookies.length) chips.append(h('span.chip.warn', { text: tn('curl.cookieCount', req.cookies.length) }));
      if (masked && hasSecrets(req)) chips.append(h('span.chip.ok', { text: t('curl.maskedChip', { mask: MASK }) }));

      if (!req.notes.length && !req.ignored.length) notes.appendChild(h('p.wb-note', { text: t('curl.noNotes') }));
      if (req.notes.length) {
        notes.appendChild(h('div.hint', { text: t('curl.notesTitle') }));
        const list = h('ul.stack.tight');
        for (const n of req.notes) list.appendChild(h('li', { text: t(`curl.note.${n.key}`, n.params) }));
        notes.appendChild(list);
      }
      if (req.ignored.length) {
        notes.appendChild(h('div.hint', { text: t('curl.ignored', { options: req.ignored.join(' ') }) }));
      }
    };

    const hasSecrets = (req) => JSON.stringify(maskRequest(req)) !== JSON.stringify(req);

    ta.addEventListener('input', render);

    // Un seul volet de sortie, au choix fetch, XHR ou axios : chacun a la hauteur de l'écran.
    const outs = { fetch: fetchOut, xhr: xhrOut, axios: axiosOut };
    let shownOut = 'fetch';
    const showOut = (key) => {
      shownOut = key;
      for (const [k, out] of Object.entries(outs)) out.hidden = k !== key;
    };
    const outSeg = segmented([
      { value: 'fetch', label: t('curl.outFetch') },
      { value: 'xhr', label: t('curl.outXhr') },
      { value: 'axios', label: t('curl.outAxios') },
    ], shownOut, showOut);
    const copyOut = h('button.btn.sm.ghost', {
      type: 'button', icon: 'copy',
      onclick: () => { const text = outs[shownOut].textContent; return text ? copy(text) : toast(t('ui.nothingToCopy'), 'err'); },
    }, t('ui.copy'));
    showOut('fetch');

    const optionsPanel = h('div.stack', {},
      wbGroup(null, maskSwitch, h('p.wb-note', { text: t('curl.maskHint') })),
      wbGroup(null,
        h('div.row', { style: { flexWrap: 'wrap' } },
          h('button.btn.sm.ghost', { type: 'button', icon: 'terminal', onclick: () => { ta.value = t('curl.example'); render(); } }, t('curl.loadExample')),
          h('button.btn.sm.ghost', { type: 'button', icon: 'trash', onclick: () => { ta.value = ''; render(); } }, t('curl.clear'))),
        // Le sens d'un statut se lit à côté, plutôt que d'être recopié ici.
        h('a.btn.sm.ghost', { href: '#/ref-tables', icon: 'checklist' }, t('curl.statusRef'))));
    const detailsPanel = h('div.stack', {}, wbGroup(t('curl.notesTitle'), notes));
    const helpPanel = h('div.stack', {}, h('p.wb-note', { text: t('curl.commandHint') }));

    const wb = workbench({
      id: 'curl-to-fetch',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: optionsPanel },
        { id: 'details', label: t('wb.sec.details'), icon: 'checklist', body: detailsPanel },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      bar: chips,
      stage: wbPanes(
        wbPane(t('curl.command'), ta),
        wbPane(null, h('div.wb-fill', {}, fetchOut, xhrOut, axiosOut), [outSeg, copyOut])),
    });
    root.append(wb.el);
    render();
  },
};
