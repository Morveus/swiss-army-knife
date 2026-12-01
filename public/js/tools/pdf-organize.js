/* Réorganiser les pages d'un PDF : les voir en vignettes, les déplacer, les
   faire pivoter, les dupliquer ou les retirer, puis récupérer le document.

   La disposition est une liste `{ page, rotate }` (la page d'origine, et la
   rotation ajoutée), manipulée par les fonctions pures de `lib/pdf-pages.js`.
   Les vignettes sont rendues par pdf.js, à la demande, quand elles approchent
   de l'écran. L'écriture recopie les pages avec pdf-lib, dans l'ordre de la
   disposition, et n'ajoute que la rotation demandée : le contenu des pages
   n'est jamais redessiné. */

import { h, download, toast, bytes as fmtBytes } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { t, tn, num } from '../i18n.js';
import {
  LIMITS, initialLayout, isIdentity, moveItem, moveMany, normalizeAngle, rotateItems, suffixedName,
} from '../lib/pdf-pages.js';
import { pdfLib, readPdf, loadDocument, openPreview, renderThumb, pdfError, dropZone, acceptDrops, chip } from '../pdf-kit.js';

/** Largeur CSS d'une vignette rendue. Le cadre la contient, quelle que soit l'orientation. */
const THUMB = 132;

let nextKey = 1;
const item = (page, rotate = 0) => ({ key: nextKey++, page, rotate });

export default {
  id: 'pdf-organize',
  mount(root) {
    let source = null;     // { name, bytes, info, count, doc }  (doc : pdf-lib)
    let preview = null;    // { doc, close }  (pdf.js)
    let layout = [];       // [{ key, page, rotate }]
    let selected = new Set();
    let anchor = null;     // dernier élément cliqué, pour la sélection au Maj
    let busy = false;
    let dragKeys = null;
    let observer = null;
    const cells = new Map();     // key → { el, canvas, label, rendered }
    const pageCache = new Map(); // page → Promise<PDFPageProxy>
    let renderChain = Promise.resolve();

    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    let info = [];
    const say = (text, kind = '') => status.replaceChildren(...info, text ? chip(text, kind) : '');

    const zone = dropZone({
      icon: 'file', title: t('pdfp.dropOne'), hint: t('pdfp.dropHint'),
      onFiles: (files) => load(files[0]),
    });
    const grid = h('div.pdfo-grid', { role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': t('pdforg.gridLabel') });
    const stage = h('div', { style: { position: 'relative', minHeight: '100%' } }, zone.el, zone.input, grid);

    /* ------------------------------ actions ------------------------------ */

    const btn = (icon, label, onclick, extra = {}) =>
      h('button.btn', { type: 'button', icon, onclick, ...extra }, label);

    const selCount = h('p.wb-note');
    const selButtons = [
      btn('undo', t('pdforg.rotateLeft'), () => applyToSelection((idx) => { layout = rotateItems(layout, idx, -90); })),
      btn('redo', t('pdforg.rotateRight'), () => applyToSelection((idx) => { layout = rotateItems(layout, idx, 90); })),
      btn('duplicate', t('pdforg.duplicate'), () => applyToSelection(duplicate)),
      btn('trash', t('pdforg.delete'), () => applyToSelection(removeIndices)),
      btn('chevron', t('pdforg.toStart'), () => applyToSelection((idx) => { layout = moveMany(layout, idx, 0); })),
      btn('chevron', t('pdforg.toEnd'), () => applyToSelection((idx) => { layout = moveMany(layout, idx, layout.length); })),
    ];
    selButtons[4].querySelector('svg')?.style.setProperty('transform', 'rotate(180deg)');

    const allBtn = btn('check', t('pdforg.selectAll'), () => { selected = new Set(layout.map((x) => x.key)); refresh(); });
    const noneBtn = btn('x', t('pdforg.selectNone'), () => { selected.clear(); refresh(); });
    const reverseBtn = btn('shuffle', t('pdforg.reverse'), () => { layout = layout.slice().reverse(); refresh(); });
    const resetBtn = btn('refresh', t('pdforg.reset'), () => { resetLayout(); refresh(); });

    const exportBtn = h('button.btn.primary', { type: 'button', icon: 'download', disabled: true, onclick: doExport }, t('pdforg.export'));
    const otherBtn = h('button.btn', { type: 'button', icon: 'file', onclick: zone.pick }, t('pdfp.other'));

    const wb = workbench({
      id: 'pdf-organize',
      sections: [
        { id: 'options', label: t('pdforg.selection'), icon: 'checklist', body: h('div.stack', {},
          wbGroup(t('pdforg.selection'), selCount, h('div.pdfo-actions', {}, ...selButtons)),
          wbGroup(t('pdforg.document'), h('div.pdfo-actions', {}, allBtn, noneBtn, reverseBtn, resetBtn))) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('pdforg.intro') }),
          h('p.wb-note', { text: t('pdforg.keys') }),
          h('p.wb-note', { text: t('pdfp.private') })) },
      ],
      actions: [otherBtn, exportBtn],
      bar: [status],
      stage,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    acceptDrops(wb, (files) => load(files[0]), () => dragKeys !== null);

    /* --------------------------- la disposition --------------------------- */

    const selectedIndices = () => layout.map((x, i) => (selected.has(x.key) ? i : -1)).filter((i) => i >= 0);

    function applyToSelection(fn) {
      const idx = selectedIndices();
      if (!idx.length) { toast(t('pdforg.noSelection')); return; }
      fn(idx);
      refresh();
    }

    function duplicate(idx) {
      if (layout.length + idx.length > LIMITS.pages) { toast(t('pdfp.err.tooManyPages', { n: num(LIMITS.pages) }), 'danger'); return; }
      const chosen = new Set(idx);
      const out = [];
      const fresh = new Set();
      layout.forEach((x, i) => {
        out.push(x);
        if (chosen.has(i)) { const copy = item(x.page, x.rotate); out.push(copy); fresh.add(copy.key); }
      });
      layout = out;
      selected = fresh;
    }

    function removeIndices(idx) {
      if (idx.length >= layout.length) { toast(t('pdforg.keepOne'), 'danger'); return; }
      const chosen = new Set(idx);
      layout = layout.filter((_, i) => !chosen.has(i));
      selected.clear();
    }

    function resetLayout() {
      layout = initialLayout(source?.count || 0).map((x) => item(x.page, x.rotate));
      selected.clear();
      anchor = null;
    }

    function choose(key, e) {
      if (e.shiftKey && anchor !== null) {
        const a = layout.findIndex((x) => x.key === anchor);
        const b = layout.findIndex((x) => x.key === key);
        if (a >= 0 && b >= 0) {
          if (!(e.ctrlKey || e.metaKey)) selected.clear();
          for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selected.add(layout[i].key);
        }
      } else if (e.ctrlKey || e.metaKey) {
        if (selected.has(key)) selected.delete(key); else selected.add(key);
        anchor = key;
      } else {
        // Un clic simple bascule : sur un écran tactile, il n'y a ni Ctrl ni Maj.
        if (selected.has(key)) selected.delete(key); else selected.add(key);
        anchor = key;
      }
      refresh();
    }

    /* ------------------------------ vignettes ------------------------------ */

    function getPage(n) {
      if (!pageCache.has(n)) pageCache.set(n, preview.doc.getPage(n));
      return pageCache.get(n);
    }

    function queueRender(entry) {
      const x = layout.find((l) => l.key === entry.key);
      if (!x || !preview) return;
      const wanted = `${x.page}:${x.rotate}`;
      if (entry.rendered === wanted || entry.pending === wanted) return;
      entry.pending = wanted;
      const doc = preview;
      renderChain = renderChain.then(async () => {
        if (preview !== doc || entry.pending !== wanted) return;
        try {
          const page = await getPage(x.page);
          await renderThumb(page, entry.canvas, THUMB, x.rotate);
          entry.rendered = wanted;
          entry.el.classList.remove('failed');
        } catch {
          entry.el.classList.add('failed');
        } finally {
          if (entry.pending === wanted) entry.pending = null;
        }
      });
    }

    function cellFor(x) {
      let entry = cells.get(x.key);
      if (entry) return entry;
      const canvas = h('canvas', { 'aria-hidden': 'true' });
      const label = h('span.pdfo-label');
      const origin = h('span.pdfo-origin');
      const el = h('div.pdfo-cell', { role: 'option', tabindex: '0', draggable: 'true' },
        h('div.pdfo-frame', {}, canvas), h('div.pdfo-meta', {}, label, origin));
      entry = { key: x.key, el, canvas, label, origin, rendered: null, pending: null };
      cells.set(x.key, entry);

      el.addEventListener('click', (e) => choose(x.key, e));
      el.addEventListener('keydown', (e) => onKey(e, x.key));
      el.addEventListener('dragstart', (e) => {
        if (!selected.has(x.key)) { selected = new Set([x.key]); refresh(); }
        dragKeys = new Set(selected);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(x.key));
      });
      el.addEventListener('dragover', (e) => {
        if (!dragKeys) return;
        e.preventDefault();
        const box = el.getBoundingClientRect();
        const after = e.clientX > box.left + box.width / 2;
        el.classList.toggle('drop-before', !after);
        el.classList.toggle('drop-after', after);
      });
      el.addEventListener('dragleave', () => el.classList.remove('drop-before', 'drop-after'));
      el.addEventListener('drop', (e) => {
        el.classList.remove('drop-before', 'drop-after');
        if (!dragKeys) return;
        e.preventDefault();
        const box = el.getBoundingClientRect();
        const after = e.clientX > box.left + box.width / 2;
        const at = layout.findIndex((l) => l.key === x.key) + (after ? 1 : 0);
        const idx = layout.map((l, i) => (dragKeys.has(l.key) ? i : -1)).filter((i) => i >= 0);
        dragKeys = null;
        layout = moveMany(layout, idx, at);
        refresh();
      });
      el.addEventListener('dragend', () => { dragKeys = null; for (const c of cells.values()) c.el.classList.remove('drop-before', 'drop-after'); });
      observer?.observe(el);
      return entry;
    }

    function onKey(e, key) {
      const i = layout.findIndex((l) => l.key === key);
      if (i < 0) return;
      const focusAt = (j) => { const k = layout[Math.max(0, Math.min(layout.length - 1, j))]?.key; cells.get(k)?.el.focus(); };
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); choose(key, e); return; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const d = e.key === 'ArrowLeft' ? -1 : 1;
        if (e.altKey) { layout = moveItem(layout, i, i + d); refresh(); focusAt(i + d); } else focusAt(i + d);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const idx = selected.size ? selectedIndices() : [i];
        removeIndices(idx);
        refresh();
        focusAt(i);
        return;
      }
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        const idx = selected.size ? selectedIndices() : [i];
        layout = rotateItems(layout, idx, e.key === 'R' ? -90 : 90);
        refresh();
      }
    }

    /* ------------------------------- rendu ------------------------------- */

    function refresh() {
      zone.el.style.display = source ? 'none' : '';
      const alive = new Set(layout.map((x) => x.key));
      for (const [key, entry] of cells) {
        if (!alive.has(key)) { observer?.unobserve(entry.el); cells.delete(key); }
      }
      for (const key of [...selected]) if (!alive.has(key)) selected.delete(key);

      const nodes = layout.map((x, i) => {
        const entry = cellFor(x);
        entry.label.textContent = num(i + 1);
        entry.origin.textContent = x.rotate
          ? t('pdforg.originRotated', { n: num(x.page), deg: num(x.rotate) })
          : t('pdforg.origin', { n: num(x.page) });
        const on = selected.has(x.key);
        entry.el.classList.toggle('selected', on);
        entry.el.setAttribute('aria-selected', String(on));
        entry.el.setAttribute('aria-label', t('pdforg.cellLabel', { i: num(i + 1), n: num(x.page) }));
        // Une vignette déjà rendue dont la rotation a changé est redessinée
        // tout de suite ; les autres attendent d'approcher de l'écran.
        if (entry.rendered && entry.rendered !== `${x.page}:${x.rotate}`) queueRender(entry);
        return entry.el;
      });
      // Ne rien réinsérer quand l'ordre n'a pas changé : déplacer un nœud
      // pendant un `dragstart` annulerait le glisser en cours.
      const inPlace = nodes.length === grid.children.length && nodes.every((n, i) => grid.children[i] === n);
      if (!inPlace) grid.replaceChildren(...nodes);

      const n = selected.size;
      selCount.textContent = n ? tn('pdforg.selected', n) : t('pdforg.selectHint');
      for (const b of selButtons) b.disabled = !n || busy;
      allBtn.disabled = !source;
      noneBtn.disabled = !n;
      reverseBtn.disabled = layout.length < 2;
      const same = !source || isIdentity(layout, source.count);
      resetBtn.disabled = same;
      exportBtn.disabled = busy || !source || !layout.length;
      if (source) {
        info = [
          chip(source.name || t('pdfp.untitled')),
          chip(tn('pdfp.pageCount', layout.length), 'accent'),
          chip(fmtBytes(source.info.bytes)),
        ];
        if (!same) info.push(chip(t('pdforg.modified'), 'warn'));
      } else info = [];
      if (!busy) say('');
    }

    /* ------------------------------ document ------------------------------ */

    function release() {
      observer?.disconnect();
      observer = null;
      preview?.close();
      preview = null;
      pageCache.clear();
      cells.clear();
      source = null;
      layout = [];
      selected.clear();
      anchor = null;
    }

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
        const view = await openPreview(read.bytes);
        release();
        preview = view;
        source = { ...read, count, doc };
        observer = new IntersectionObserver((entries) => {
          for (const en of entries) {
            if (!en.isIntersecting) continue;
            const entry = [...cells.values()].find((c) => c.el === en.target);
            if (entry) queueRender(entry);
          }
        }, { root: wb.stage, rootMargin: '400px 0px' });
        resetLayout();
        if (count > LIMITS.thumbs) toast(t('pdforg.many', { n: num(count) }));
      } catch (err) {
        busy = false;
        refresh();
        say(pdfError(err), 'danger');
        return;
      }
      busy = false;
      refresh();
    }

    async function doExport() {
      if (busy || !source || !layout.length) return;
      busy = true;
      refresh();
      say(t('pdforg.writing'));
      try {
        const lib = await pdfLib();
        const out = await lib.PDFDocument.create();
        const copied = await out.copyPages(source.doc, layout.map((x) => x.page - 1));
        copied.forEach((page, i) => {
          const extra = layout[i].rotate;
          if (extra) page.setRotation(lib.degrees(normalizeAngle(page.getRotation().angle + extra)));
          out.addPage(page);
        });
        const title = source.doc.getTitle?.();
        if (title) out.setTitle(title);
        const bytes = await out.save();
        download(suffixedName(source.name, t('pdforg.word')), bytes, 'application/pdf');
        busy = false;
        refresh();
        say(t('pdforg.done', { size: fmtBytes(bytes.length) }), 'ok');
      } catch (err) {
        busy = false;
        refresh();
        say(pdfError(err), 'danger');
      }
    }

    root.addEventListener('sak:unmount', release);
    refresh();
  },
};
