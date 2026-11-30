/* Fusionner des PDF : plusieurs fichiers mis bout à bout dans l'ordre choisi,
   chacun en entier ou seulement certaines de ses pages.

   Le plan (quelle page de quel fichier, dans quel ordre) vient de
   `lib/pdf-pages.js` ; l'écriture recopie les pages avec pdf-lib
   (`copyPages`), sans rien redessiner. Les fichiers restent dans l'onglet,
   le temps de l'outil, et ne sont conservés nulle part. */

import { h, download, toast, bytes as fmtBytes } from '../ui.js';
import { workbench } from '../workbench.js';
import { t, tn, num } from '../i18n.js';
import { LIMITS, PdfPagesError, mergePlan, parseRanges, moveItem, suffixedName } from '../lib/pdf-pages.js';
import { pdfLib, readPdf, loadDocument, pdfError, dropZone, acceptDrops, chip } from '../pdf-kit.js';

let nextId = 1;

export default {
  id: 'pdf-merge',
  mount(root) {
    let files = [];      // [{ id, name, bytes, size, count, doc, text }]
    let busy = false;
    let dragIndex = null;

    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const say = (text, kind = '') => status.replaceChildren(...summary(), text ? chip(text, kind) : '');

    const zone = dropZone({
      icon: 'forward', title: t('pdfp.dropMany'), hint: t('pdfp.dropHint'), multiple: true,
      onFiles: add,
    });
    const list = h('div.stack.tight');
    const stage = h('div', { style: { position: 'relative', minHeight: '100%' } }, zone.el, zone.input, list);

    const mergeBtn = h('button.btn.primary', { type: 'button', icon: 'download', disabled: true, onclick: doMerge }, t('pdfmerge.export'));
    const addBtn = h('button.btn', { type: 'button', icon: 'plus', onclick: zone.pick }, t('pdfmerge.add'));
    const clearBtn = h('button.btn.ghost', { type: 'button', icon: 'trash', disabled: true, onclick: () => { files = []; refresh(); } }, t('pdfmerge.clear'));
    const sortBtn = h('button.btn', { type: 'button', icon: 'filter', disabled: true, onclick: sortByName }, t('pdfmerge.sortName'));
    const reverseBtn = h('button.btn', { type: 'button', icon: 'shuffle', disabled: true, onclick: () => { files = files.slice().reverse(); refresh(); } }, t('pdfmerge.reverse'));

    const wb = workbench({
      id: 'pdf-merge',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'forward', body: h('div.stack', {},
          h('p.wb-note', { text: t('pdfmerge.orderHint') }),
          h('div.row', { style: { flexWrap: 'wrap' } }, sortBtn, reverseBtn),
          h('p.wb-note', { text: t('pdfmerge.rangeHint') })) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('pdfmerge.intro') }),
          h('p.wb-note', { text: t('pdfp.private') })) },
      ],
      actions: [addBtn, clearBtn, mergeBtn],
      bar: [status],
      stage,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    acceptDrops(wb, add, () => dragIndex !== null);

    /* -------------------------------- liste -------------------------------- */

    function summary() {
      if (!files.length) return [];
      let total = 0;
      try { total = mergePlan(files).length; } catch { total = 0; }
      return [
        chip(tn('pdfmerge.fileCount', files.length)),
        total ? chip(tn('pdfp.pageCount', total), 'accent') : chip(t('pdfmerge.planError'), 'warn'),
        chip(fmtBytes(files.reduce((n, f) => n + f.size, 0))),
      ];
    }

    function move(from, to) {
      files = moveItem(files, from, to);
      refresh();
    }

    function sortByName() {
      const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
      files = files.slice().sort((a, b) => collator.compare(a.name, b.name));
      refresh();
    }

    function rangeState(f) {
      if (!f.text.trim()) return { ok: true, n: f.count };
      try {
        return { ok: true, n: parseRanges(f.text, f.count).reduce((n, r) => n + Math.abs(r.to - r.from) + 1, 0) };
      } catch (err) {
        return { ok: false, message: pdfError(err) };
      }
    }

    function row(f, i) {
      const state = rangeState(f);
      const note = h('span', { style: { fontSize: '12px' }, class: state.ok ? 'muted' : '',
        text: state.ok ? tn('pdfmerge.taken', state.n) : state.message });
      if (!state.ok) note.style.color = 'var(--danger)';
      const input = h('input', {
        type: 'text', value: f.text, spellcheck: 'false', autocomplete: 'off',
        placeholder: t('pdfmerge.allPages'), 'aria-label': t('pdfmerge.pagesOf', { name: f.name }),
        style: { width: '12ch', flex: '0 1 14ch' },
        oninput: () => {
          f.text = input.value;
          const st = rangeState(f);
          note.textContent = st.ok ? tn('pdfmerge.taken', st.n) : st.message;
          note.style.color = st.ok ? '' : 'var(--danger)';
          note.className = st.ok ? 'muted' : '';
          syncButtons();
        },
      });
      const el = h('div.card', {
        draggable: 'true',
        style: { padding: 'var(--sp-2)', display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-2)', alignItems: 'center', cursor: 'grab' },
      },
        h('span.chip.accent', { text: num(i + 1) }),
        h('div.stack.tight', { style: { flex: '1 1 14rem', minWidth: '0' } },
          h('strong', { text: f.name || t('pdfp.untitled'), title: f.name, style: { fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
          h('div.row', { style: { flexWrap: 'wrap' } },
            h('span.chip', { text: tn('pdfp.pageCount', f.count) }),
            h('span.chip', { text: fmtBytes(f.size) }),
            note)),
        input,
        h('button.btn.sm.icon', { type: 'button', icon: 'chevron', title: t('pdfp.moveUp'), 'aria-label': t('pdfp.moveUp'),
          disabled: i === 0, style: { transform: 'rotate(-90deg)' }, onclick: () => move(i, i - 1) }),
        h('button.btn.sm.icon', { type: 'button', icon: 'chevron', title: t('pdfp.moveDown'), 'aria-label': t('pdfp.moveDown'),
          disabled: i === files.length - 1, style: { transform: 'rotate(90deg)' }, onclick: () => move(i, i + 1) }),
        h('button.btn.sm.icon', { type: 'button', icon: 'x', title: t('pdfp.remove'), 'aria-label': t('pdfp.remove'),
          onclick: () => { files = files.filter((x) => x !== f); refresh(); } }));
      // Le champ de pages se sélectionne à la souris : il ne doit pas lancer un glisser.
      input.addEventListener('pointerdown', () => { el.draggable = false; });
      input.addEventListener('blur', () => { el.draggable = true; });
      el.addEventListener('dragstart', (e) => { dragIndex = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); });
      el.addEventListener('dragover', (e) => { if (dragIndex === null) return; e.preventDefault(); el.style.borderColor = 'var(--accent)'; });
      el.addEventListener('dragleave', () => { el.style.borderColor = ''; });
      el.addEventListener('drop', (e) => {
        el.style.borderColor = '';
        if (dragIndex === null) return;
        e.preventDefault();
        const from = dragIndex;
        dragIndex = null;
        move(from, i);
      });
      el.addEventListener('dragend', () => { dragIndex = null; el.style.borderColor = ''; });
      return el;
    }

    function syncButtons() {
      let ok = files.length > 0;
      try { if (ok) mergePlan(files); } catch { ok = false; }
      mergeBtn.disabled = busy || !ok;
      clearBtn.disabled = busy || !files.length;
      sortBtn.disabled = files.length < 2;
      reverseBtn.disabled = files.length < 2;
      say('');
    }

    function refresh() {
      zone.el.style.display = files.length ? 'none' : '';
      list.replaceChildren(...files.map(row));
      syncButtons();
    }

    /* ------------------------------ fichiers ------------------------------ */

    async function add(dropped) {
      if (busy) return;
      busy = true;
      const errors = [];
      try {
        const lib = await pdfLib();
        for (const file of dropped) {
          if (files.length >= LIMITS.files) { errors.push(pdfError(new PdfPagesError('tooManyFiles', { n: LIMITS.files }))); break; }
          say(t('pdfp.readingName', { name: file.name }));
          try {
            const total = files.reduce((n, f) => n + f.size, 0);
            if (total + file.size > LIMITS.totalBytes) throw new PdfPagesError('totalTooLarge', { max: LIMITS.totalBytes });
            const read = await readPdf(file);
            const doc = await loadDocument(lib, read.bytes);
            const count = doc.getPageCount();
            if (!count) throw new PdfPagesError('noPages');
            files.push({ id: nextId++, name: read.name, bytes: read.bytes, size: read.info.bytes, count, doc, text: '' });
          } catch (err) {
            errors.push(`${file.name} : ${pdfError(err)}`);
          }
        }
      } catch (err) {
        errors.push(pdfError(err));
      } finally {
        busy = false;
        refresh();
      }
      if (errors.length) {
        say(errors[0], 'danger');
        if (errors.length > 1) toast(t('pdfmerge.someRefused', { n: num(errors.length) }), 'danger');
      }
    }

    async function doMerge() {
      if (busy || !files.length) return;
      let plan;
      try { plan = mergePlan(files); } catch (err) { toast(pdfError(err), 'danger'); return; }
      busy = true;
      mergeBtn.disabled = true;
      say(t('pdfmerge.writing'));
      try {
        const lib = await pdfLib();
        const out = await lib.PDFDocument.create();
        // Les pages d'un même fichier sont copiées d'un coup : pdf-lib partage
        // alors les ressources communes (polices, images) au lieu de les dupliquer.
        let i = 0;
        while (i < plan.length) {
          const file = plan[i].file;
          const indices = [];
          while (i < plan.length && plan[i].file === file) indices.push(plan[i++].page - 1);
          const copied = await out.copyPages(files[file].doc, indices);
          for (const page of copied) out.addPage(page);
        }
        const title = files[0].doc.getTitle?.();
        if (title) out.setTitle(title);
        const bytes = await out.save();
        download(suffixedName(files[0].name, t('pdfmerge.word')), bytes, 'application/pdf');
        busy = false;
        syncButtons();
        say(t('pdfmerge.done', { size: fmtBytes(bytes.length) }), 'ok');
      } catch (err) {
        busy = false;
        syncButtons();
        say(pdfError(err), 'danger');
      }
    }

    root.addEventListener('sak:unmount', () => { files = []; });
    refresh();
  },
};
