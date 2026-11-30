/* Découper un PDF : une page par fichier, des paquets de N pages, un fichier
   par plage saisie, ou l'extraction de quelques pages dans un seul fichier.

   Le plan (quelles pages vont dans quel fichier) est calculé par
   `lib/pdf-pages.js`, testé sous Node ; ici, il n'y a que l'affichage et
   l'écriture. Les pages sont recopiées par pdf-lib (`copyPages`) : rien n'est
   redessiné, le texte reste du texte. Plusieurs fichiers produits partent en
   une seule archive ZIP, parce qu'un navigateur bloque une rafale de
   téléchargements. */

import { h, field, segmented, download, toast, bytes as fmtBytes } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import { SPLIT_MODES, splitPlan, rangeLabel, partName, suffixedName, uniqueNames } from '../lib/pdf-pages.js';
import { zipStore } from '../lib/zip.js';
import { pdfLib, readPdf, loadDocument, pdfError, dropZone, acceptDrops, chip } from '../pdf-kit.js';

/** Au-delà, la liste des fichiers prévus est résumée : personne ne lit 500 lignes. */
const SHOWN_PARTS = 60;

export default {
  id: 'pdf-split',
  mount(root) {
    const { s, save } = store('tool.pdf-split', { mode: 'each', every: 2, text: '1-3, 4-' });
    if (!SPLIT_MODES.includes(s.mode)) s.mode = 'each';
    if (!Number.isInteger(s.every) || s.every < 1) s.every = 2;
    if (typeof s.text !== 'string') s.text = '';

    let source = null;   // { name, bytes, info, count, doc }
    let busy = false;

    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    let info = [];       // les puces qui décrivent le document, gardées sous les messages
    const say = (text, kind = '') => status.replaceChildren(...info, text ? chip(text, kind) : '');

    const zone = dropZone({
      icon: 'scissors', title: t('pdfp.dropOne'), hint: t('pdfp.dropHint'),
      onFiles: (files) => load(files[0]),
    });
    const plan = h('div.stack.tight');
    const stage = h('div', { style: { position: 'relative', minHeight: '100%' } }, zone.el, zone.input, plan);

    /* ------------------------------ réglages ------------------------------ */

    const everyInput = h('input', {
      type: 'number', min: '1', max: '1000', step: '1', value: String(s.every),
      oninput: () => { const n = Number(everyInput.value); if (Number.isInteger(n) && n >= 1) { s.every = n; save(); } refresh(); },
    });
    const textInput = h('input', {
      type: 'text', value: s.text, spellcheck: 'false', autocomplete: 'off',
      placeholder: t('pdfsplit.textPlaceholder'),
      oninput: () => { s.text = textInput.value; save(); refresh(); },
    });
    const everyField = field(t('pdfsplit.every'), everyInput);
    const textField = field(t('pdfsplit.text'), textInput, t('pdfp.rangeHint'));
    const modeHint = h('p.wb-note');

    const modeBox = segmented(SPLIT_MODES.map((value) => ({ value, label: t(`pdfsplit.mode.${value}`) })), s.mode, (value) => {
      s.mode = value; save(); refresh();
    });

    const exportBtn = h('button.btn.primary', { type: 'button', icon: 'download', disabled: true, onclick: doExport }, t('pdfsplit.export'));
    const otherBtn = h('button.btn', { type: 'button', icon: 'file', onclick: zone.pick }, t('pdfp.other'));

    const wb = workbench({
      id: 'pdf-split',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          wbGroup(t('pdfsplit.modeLabel'), modeBox, modeHint),
          everyField, textField) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('pdfsplit.intro') }),
          h('p.wb-note', { text: t('pdfp.private') })) },
      ],
      actions: [otherBtn, exportBtn],
      bar: [status],
      stage,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    acceptDrops(wb, (files) => load(files[0]));

    /* -------------------------------- plan -------------------------------- */

    function currentPlan() {
      return splitPlan({ mode: s.mode, count: source.count, every: s.every, text: s.text });
    }

    function refresh() {
      everyField.style.display = s.mode === 'every' ? '' : 'none';
      textField.style.display = s.mode === 'ranges' || s.mode === 'extract' ? '' : 'none';
      modeHint.textContent = t(`pdfsplit.hint.${s.mode}`);
      if (!source) { plan.replaceChildren(); exportBtn.disabled = true; return; }

      let parts;
      try {
        parts = currentPlan();
      } catch (err) {
        plan.replaceChildren(h('p.chip.danger', { text: pdfError(err) }));
        exportBtn.disabled = true;
        return;
      }
      exportBtn.disabled = busy;
      const names = uniqueNames(parts.map((p) => partName(source.name, p.pages)));
      const rows = parts.slice(0, SHOWN_PARTS).map((part, i) => h('div.card', {
        style: { padding: 'var(--sp-2)', display: 'flex', gap: 'var(--sp-2)', alignItems: 'center' },
      },
        h('span.chip.accent', { text: num(i + 1) }),
        h('div.stack.tight', { style: { flex: '1 1 auto', minWidth: '0' } },
          h('strong', { text: names[i], style: { fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
          h('span.muted', { style: { fontSize: '12px' }, text: t('pdfsplit.partPages', { pages: rangeLabel(part.pages) }) })),
        h('span.chip', { text: tn('pdfp.pageCount', part.pages.length) })));
      if (parts.length > SHOWN_PARTS) {
        rows.push(h('p.muted', { text: t('pdfsplit.more', { n: num(parts.length - SHOWN_PARTS) }) }));
      }
      plan.replaceChildren(
        h('p.wb-note', { text: parts.length > 1
          ? t('pdfsplit.summaryZip', { n: num(parts.length) })
          : t('pdfsplit.summaryOne') }),
        ...rows,
      );
    }

    /* ------------------------------ document ------------------------------ */

    async function load(file) {
      if (busy || !file) return;
      busy = true;
      say(t('pdfp.reading'));
      try {
        const read = await readPdf(file);
        const lib = await pdfLib();
        const doc = await loadDocument(lib, read.bytes);
        const count = doc.getPageCount();
        if (!count) throw new Error('no pages');
        source = { ...read, count, doc };
        zone.el.style.display = 'none';
        info = [
          chip(read.name || t('pdfp.untitled')),
          chip(tn('pdfp.pageCount', count), 'accent'),
          chip(fmtBytes(read.info.bytes)),
        ];
        say('');
      } catch (err) {
        say(pdfError(err), 'danger');
      } finally {
        busy = false;
        refresh();
      }
    }

    async function doExport() {
      if (busy || !source) return;
      let parts;
      try { parts = currentPlan(); } catch (err) { toast(pdfError(err), 'danger'); return; }
      busy = true;
      exportBtn.disabled = true;
      try {
        const lib = await pdfLib();
        const names = uniqueNames(parts.map((p) => partName(source.name, p.pages)));
        const files = [];
        for (let i = 0; i < parts.length; i++) {
          say(t('pdfsplit.writing', { i: num(i + 1), n: num(parts.length) }));
          const out = await lib.PDFDocument.create();
          const copied = await out.copyPages(source.doc, parts[i].pages.map((p) => p - 1));
          for (const page of copied) out.addPage(page);
          const title = source.doc.getTitle?.();
          if (title) out.setTitle(title);
          files.push({ name: names[i], bytes: await out.save() });
          // Rendre la main entre deux fichiers : l'onglet reste réactif.
          await new Promise((r) => setTimeout(r, 0));
        }
        if (files.length === 1) {
          download(files[0].name, files[0].bytes, 'application/pdf');
        } else {
          download(suffixedName(source.name, t('pdfsplit.zipWord'), 'zip'), zipStore(files), 'application/zip');
        }
        say(tn('pdfsplit.done', files.length), 'ok');
      } catch (err) {
        say(pdfError(err), 'danger');
      } finally {
        busy = false;
        refresh();
      }
    }

    root.addEventListener('sak:unmount', () => { source = null; });
    refresh();
  },
};
