/* Photo collage: several photos assembled into one image, on a grid you draw
   yourself. The equivalent of what the big editors offer behind an account and
   an upload — except that here the photos never leave the tab.

   Three decisions shape the module:

   - **The arithmetic is not here.** Grid, merges, destination rectangles and
     cropping matrices all come from `lib/collage.js`, which is pure and
     tested. This file decodes, draws and listens to pointers, nothing else.
   - **The preview is not the export.** The preview draws a downscaled working
     copy of each photo; the export re-decodes every file, one at a time, at
     the resolution that cell actually needs, into an off-screen canvas at the
     asked-for size. Enlarging the preview would be visibly soft, and holding
     twelve 24-megapixel bitmaps at once is a good way to lose the tab.
   - **The photos are kept in IndexedDB, the composition in localStorage.**
     The original files are far too big for `localStorage`; they go, untouched,
     to the browser's IndexedDB (`blob-store.js`) and are imported again on the
     way back, so a reload or a closed tab loses neither the photos nor the
     layout. Nothing leaves the browser either way.

   EXIF orientation is applied to the pixels at import; the exported file is
   re-encoded by a canvas and then walked byte by byte, so no EXIF, XMP or IPTC
   block — no GPS fix — survives into what gets downloaded. */

import { h, field, download, toast, segmented, bytes as fmtBytes } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { blobGet, blobSet, blobDelete } from '../blob-store.js';
import { t, num } from '../i18n.js';
import {
  MAX_FILE, MAX_DIMENSION,
  detectFormat, readMetadata, metadataSegments, stripMetadata,
  orientationTransform, orientedSize, withOrientation, checkSize, clampQuality,
} from '../lib/image-meta.js';
import {
  MAX_COLS, MAX_ROWS, MAX_ZOOM, TEMPLATES, OUTPUT_PRESETS,
  templateGrid, validateGrid, orderedCells, resizeGrid, mergeCell, splitCell, setFraction,
  layout, placeImage, normalizeView, outputSize,
  autoPlace, movePhoto, removePhoto, prunePlacement,
  parseComposition, defaultComposition, safeColor, previewScale, scaleStyle, outputName,
} from '../lib/collage.js';

/* `h()` drops a null child; `replaceChildren` turns it into the text "null".
   Every panel here is rebuilt with optional rows, so they all go through this. */
const kept = (...nodes) => nodes.filter(Boolean);

const MAX_PHOTOS = 24;
const PREVIEW_MAX = 720;      // longest side of the preview canvas, in pixels
const WORK_MAX = 1600;        // longest side of a working copy of a photo
const EXPORT_FORMATS = ['png', 'jpeg'];

export default {
  id: 'photo-collage',
  mount(root) {
    const st = store('tool.photo-collage', { ...defaultComposition(), format: 'png', quality: 92 });
    // Storage is an untrusted input like any other: whatever is in there, what
    // comes out of `parseComposition` is a valid tiling.
    const comp = parseComposition(st.s);

    /** Session-only. `id` is the import rank, so a restored placement lands. */
    let photos = [];
    let selected = null;
    let busy = false;
    /** What a drag is carrying: a cell, or a photo out of the tray. */
    let dragging = null;
    let stopGesture = null;
    let lastTap = null;

    const persist = () => {
      st.s.grid = comp.grid;
      st.s.template = comp.template;
      st.s.output = comp.output;
      st.s.customWidth = comp.customWidth;
      st.s.customHeight = comp.customHeight;
      st.s.style = comp.style;
      st.s.placement = comp.placement;
      if (photos.length) comp.views = photos.map((p) => p.view);
      st.s.views = comp.views;
      st.save();
      saveFiles();
    };

    /** The original files, rewritten only when the list of photos changes. */
    const FILES = 'tool.photo-collage';
    let savedFiles = [];
    let restoring = null;
    function saveFiles() {
      if (restoring) return;
      const files = photos.map((p) => p.file);
      if (files.length === savedFiles.length && files.every((f, i) => f === savedFiles[i])) return;
      savedFiles = files;
      if (files.length) blobSet(FILES, files); else blobDelete(FILES);
    }

    /* ------------------------------- photos ------------------------------- */

    const photoById = (id) => photos.find((p) => p.id === id) || null;
    const photoInCell = (cellId) => photoById(comp.placement[cellId]);
    const cellOfPhoto = (photoId) => Object.keys(comp.placement).find((k) => comp.placement[k] === photoId) || null;

    /** Import rank is the identity: `p0` is the first file dropped, always. */
    function reindex(oldIds) {
      const remap = new Map();
      photos.forEach((p, i) => { remap.set(oldIds[i], `p${i}`); p.id = `p${i}`; });
      const next = {};
      for (const [cellId, photoId] of Object.entries(comp.placement)) {
        const to = remap.get(photoId);
        if (to) next[cellId] = to;
      }
      comp.placement = next;
    }

    const breathe = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

    /* Browsers apply the EXIF orientation themselves and ignore any request not
       to — so rotating on top of that would turn the photo twice. There is no
       flag that answers the question, so we ask it once: a 2×1 JPEG tagged
       "rotate 90°" comes back 1×2 from a browser that rotates. */
    let bakes = null;
    async function browserBakesOrientation() {
      if (bakes !== null) return bakes;
      bakes = false;
      try {
        const probe = document.createElement('canvas');
        probe.width = 2;
        probe.height = 1;
        probe.getContext('2d').fillRect(0, 0, 2, 1);
        const flat = await new Promise((resolve) => probe.toBlob(resolve, 'image/jpeg', 0.5));
        if (!flat) return bakes;
        const tagged = withOrientation(new Uint8Array(await flat.arrayBuffer()), 6);
        const bmp = await decodeBlob(new Blob([tagged], { type: 'image/jpeg' }));
        bakes = (bmp.height || bmp.naturalHeight) > (bmp.width || bmp.naturalWidth);
        close(bmp);
      } catch { /* the conservative answer is already in place */ }
      return bakes;
    }

    function decodeBlob(blob) {
      if (typeof createImageBitmap === 'function') return createImageBitmap(blob);
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
        img.src = url;
      });
    }

    const close = (img) => { if (img && typeof img.close === 'function') img.close(); };

    /**
     * Decodes a file upright, shrunk to `maxSide` at most — never enlarged.
     * The returned canvas carries the full upright size it was cut from, which
     * is what the export uses to ask for exactly the resolution it needs.
     */
    async function decodeUpright(file, tag, maxSide) {
      const source = await decodeBlob(file);
      try {
        const sw = source.naturalWidth || source.width;
        const sh = source.naturalHeight || source.height;
        const applied = (await browserBakesOrientation()) ? 1 : tag;
        const base = orientedSize(applied, sw, sh);
        const k = maxSide > 0 ? Math.min(1, maxSide / Math.max(base.width, base.height)) : 1;
        const outW = Math.max(1, Math.round(base.width * k));
        const outH = Math.max(1, Math.round(base.height * k));

        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const g = canvas.getContext('2d');
        if (!g) throw new Error('no-2d');
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        const m = orientationTransform(applied, sw, sh);
        g.setTransform(m.a * k, m.b * k, m.c * k, m.d * k, m.e * k, m.f * k);
        g.drawImage(source, 0, 0);
        g.setTransform(1, 0, 0, 1, 0, 0);
        canvas.baseWidth = base.width;
        canvas.baseHeight = base.height;
        return canvas;
      } finally {
        close(source);
      }
    }

    async function addFiles(fileList, targetCell = null, { restoredCount = 0 } = {}) {
      const files = [...(fileList || [])].filter((f) => f && typeof f.arrayBuffer === 'function');
      if (!files.length) return;
      if (photos.length >= MAX_PHOTOS) { say(t('pc.tooMany', { n: MAX_PHOTOS }), 'danger'); return; }
      const room = files.slice(0, MAX_PHOTOS - photos.length);
      if (room.length < files.length) say(t('pc.tooMany', { n: MAX_PHOTOS }), 'warn');

      for (const file of room) {
        const name = typeof file.name === 'string' && file.name ? file.name : t('pc.untitled');
        try {
          if (file.size > MAX_FILE) { say(t('pc.tooBig', { name, size: fmtBytes(file.size) }), 'danger'); continue; }
          const raw = new Uint8Array(await file.arrayBuffer());
          if (!detectFormat(raw)) { say(t('pc.notAnImage', { name }), 'danger'); continue; }
          const report = readMetadata(raw);
          const tag = report?.orientation || 1;
          const work = await decodeUpright(file, tag, WORK_MAX);
          const guard = checkSize({ bytes: file.size, width: work.baseWidth, height: work.baseHeight });
          if (!guard.ok) { say(t('pc.tooLarge', { name }), 'danger'); continue; }

          const photo = {
            id: `p${photos.length}`, file, name, size: file.size, tag,
            work, width: work.baseWidth, height: work.baseHeight,
            view: normalizeView(comp.views[photos.length] || {}),
            gps: !!report?.gps,
          };
          photos.push(photo);
          if (targetCell && comp.grid.cells.some((c) => c.id === targetCell) && !photoInCell(targetCell)) {
            comp.placement = { ...comp.placement, [targetCell]: photo.id };
            selected = targetCell;
            targetCell = null;
          } else if (photos.length > restoredCount) {
            // Restored files retain the exact saved placement, including empty cells.
            comp.placement = autoPlace(comp.grid, comp.placement, [photo.id]);
          }
          render();
          await breathe();
        } catch {
          say(t('pc.decodeFailed', { name }), 'danger');
        }
      }
      persist();
      render();
      if (photos.length) say(t('pc.loaded', { n: photos.length }), 'ok');
    }

    function dropPhoto(photoId) {
      const idx = photos.findIndex((p) => p.id === photoId);
      if (idx < 0) return;
      const oldIds = photos.map((p) => p.id);
      photos.splice(idx, 1);
      oldIds.splice(idx, 1);
      reindex(oldIds);
      comp.placement = prunePlacement(comp.grid, comp.placement, photos.map((p) => p.id));
      persist();
      render();
    }

    function clearPhotos() {
      photos = [];
      comp.placement = {};
      comp.views = [];
      selected = null;
      persist();
      render();
      say('');
    }

    /* ------------------------------- drawing ------------------------------- */

    function roundRectPath(g, x, y, w, h, r) {
      const rr = Math.max(0, Math.min(r, w / 2, h / 2));
      g.beginPath();
      if (!rr) { g.rect(x, y, w, h); return; }
      g.moveTo(x + rr, y);
      g.arcTo(x + w, y, x + w, y + h, rr);
      g.arcTo(x + w, y + h, x, y + h, rr);
      g.arcTo(x, y + h, x, y, rr);
      g.arcTo(x, y, x + w, y, rr);
      g.closePath();
    }

    /** The background: a flat colour, or a gradient across the whole image. */
    function backgroundFill(g, style, width, height) {
      if (!style.gradient) return style.bg1;
      const a = (((style.angle % 360) + 360) % 360) * (Math.PI / 180);
      const len = Math.abs(width * Math.cos(a)) + Math.abs(height * Math.sin(a));
      const dx = (Math.cos(a) * len) / 2;
      const dy = (Math.sin(a) * len) / 2;
      const grad = g.createLinearGradient(width / 2 - dx, height / 2 - dy, width / 2 + dx, height / 2 + dy);
      grad.addColorStop(0, style.bg1);
      grad.addColorStop(1, style.bg2);
      return grad;
    }

    /**
     * Draws the collage into a context.
     * `pick(cellId)` hands back `{ image, view }` for a cell — the working copy
     * for the preview, a full-resolution decode for the export — or null.
     * `frame: false` draws the photos alone, on top of what is already there:
     * that is what lets the export paint the background once and then come
     * back one photo at a time.
     */
    function paint(g, lay, style, pick, { frame = true } = {}) {
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      if (frame) {
        // The border colour is the paper the cells sit on: with zero borders it
        // is simply never visible.
        g.fillStyle = style.border;
        g.fillRect(0, 0, lay.width, lay.height);
        const bg = backgroundFill(g, style, lay.width, lay.height);
        for (const rect of lay.cells) {
          g.save();
          roundRectPath(g, rect.x, rect.y, rect.w, rect.h, rect.radius);
          g.fillStyle = bg;
          g.fill();
          g.restore();
        }
      }

      for (const rect of lay.cells) {
        const picked = pick(rect.id);
        if (!picked || !picked.image) continue;

        if (style.shadow && style.shadowBlur > 0) {
          g.save();
          g.shadowColor = `rgba(0,0,0,${style.shadowAlpha})`;
          g.shadowBlur = style.shadowBlur;
          g.shadowOffsetY = Math.round(style.shadowBlur / 3);
          roundRectPath(g, rect.x, rect.y, rect.w, rect.h, rect.radius);
          g.fillStyle = '#000000';
          g.fill();
          g.restore();
        }

        g.save();
        roundRectPath(g, rect.x, rect.y, rect.w, rect.h, rect.radius);
        g.clip();
        g.translate(rect.x, rect.y);
        const m = placeImage(rect, picked.image, picked.view);
        g.transform(m.a, m.b, m.c, m.d, m.e, m.f);
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        g.drawImage(picked.image, 0, 0);
        g.restore();
      }
      g.restore();
    }

    /* ------------------------------- preview ------------------------------- */

    const canvas = h('canvas', { style: { display: 'block', width: '100%', height: 'auto' } });
    const overlay = h('div', { style: { position: 'absolute', inset: '0' } });
    const stage = h('div', {
      style: {
        position: 'relative', maxWidth: '100%',
        border: '1px solid var(--border-soft)', borderRadius: 'var(--r-md)',
        background: 'var(--surface-2)', overflow: 'hidden', touchAction: 'none',
      },
    }, canvas, overlay);

    const currentSize = () => outputSize(comp.output, { width: comp.customWidth, height: comp.customHeight });

    function previewLayout() {
      const size = currentSize();
      const k = previewScale(size.width, size.height, PREVIEW_MAX);
      const style = scaleStyle(comp.style, k);
      const width = Math.max(1, Math.round(size.width * k));
      const height = Math.max(1, Math.round(size.height * k));
      return { size, k, style, lay: layout(comp.grid, { width, height, ...style }) };
    }

    /* The preview is shown as large as the work area allows, never larger
       than the canvas it draws: the overlay follows, being in percentages. */
    let lastLay = null;
    let wb = null;
    function fitStage(lay = lastLay) {
      if (!lay?.ok) return;
      lastLay = lay;
      const area = wb?.stage;
      const pad = 24;
      const w = Math.max(80, (area?.clientWidth || lay.width + pad) - pad);
      const hgt = Math.max(80, (area?.clientHeight || lay.height + pad) - pad);
      const k = Math.min(1, w / lay.width, hgt / lay.height);
      stage.style.width = `${Math.max(1, Math.floor(lay.width * k))}px`;
    }

    function drawPreview() {
      const { lay, style, size } = previewLayout();
      sizeChip.textContent = `${num(size.width)} × ${num(size.height)} px`;
      if (!lay.ok) {
        canvas.width = 1;
        canvas.height = 1;
        say(t(`pc.layout.${lay.error}`), 'danger');
        return lay;
      }
      canvas.width = lay.width;
      canvas.height = lay.height;
      fitStage(lay);
      const g = canvas.getContext('2d');
      if (!g) return lay;
      paint(g, lay, style, (cellId) => {
        const photo = photoInCell(cellId);
        return photo?.work ? { image: photo.work, view: photo.view } : null;
      });
      return lay;
    }

    /* The overlay is expressed in percentages of the output, so it stays put
       whatever the browser decides the canvas's displayed width should be. */
    function drawOverlay(lay) {
      overlay.replaceChildren();
      if (!lay.ok) return;
      for (const rect of lay.cells) {
        const photo = photoInCell(rect.id);
        const box = h('div', {
          dataset: { cell: rect.id }, tabindex: '0', role: 'button',
          'aria-label': photo ? t('pc.cellPhoto', { name: photo.name }) : t('pc.cellEmpty'),
          style: {
            position: 'absolute',
            left: `${(rect.x / lay.width) * 100}%`,
            top: `${(rect.y / lay.height) * 100}%`,
            width: `${(rect.w / lay.width) * 100}%`,
            height: `${(rect.h / lay.height) * 100}%`,
            boxSizing: 'border-box',
            cursor: photo ? 'grab' : 'pointer',
            borderRadius: 'var(--r-sm)',
            border: rect.id === selected ? '2px solid var(--accent)' : '2px solid transparent',
            display: 'flex', alignItems: 'flex-start', justifyContent: 'flex-end',
          },
        });

        if (photo) {
          // Panning and reordering are the same gesture inside one cell, so the
          // move gets its own grip: no guessing which of the two was meant.
          const grip = h('button.btn.sm', {
            type: 'button', title: t('pc.moveHint'), 'aria-label': t('pc.moveHint'),
            dataset: { move: rect.id },
            style: { margin: '4px', padding: '2px 6px', lineHeight: '1', minWidth: '44px', minHeight: '44px', touchAction: 'none' },
            onclick: (e) => e.stopPropagation(),
          }, h('span', { icon: 'menu' }));
          grip.addEventListener('pointerdown', (e) => startMove(e, grip, { kind: 'cell', id: rect.id }));
          box.append(grip);
        } else {
          box.append(h('span.chip', { text: t('pc.empty'), style: { margin: '4px', opacity: '0.7', pointerEvents: 'none' } }));
        }

        box.addEventListener('dragover', (e) => { e.preventDefault(); box.style.background = 'rgba(127,127,127,0.22)'; });
        box.addEventListener('dragleave', () => { box.style.background = ''; });
        box.addEventListener('drop', (e) => {
          e.preventDefault();
          e.stopPropagation();
          box.style.background = '';
          if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files, rect.id);
        });

        box.addEventListener('pointerdown', (e) => startPan(e, rect, box));
        box.addEventListener('keydown', (e) => {
          if (e.target === box && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault(); activateCell(rect.id);
          }
        });
        box.addEventListener('wheel', (e) => {
          const here = photoInCell(rect.id);
          if (!here) return;
          e.preventDefault();
          selected = rect.id;
          here.view = normalizeView({ ...here.view, zoom: here.view.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1) });
          persist();
          // Not `render()`: rebuilding the overlay would pull this very cell
          // out from under the cursor, and the next wheel tick with it.
          drawPreview();
          drawOverlaySelection();
          renderPanels();
        }, { passive: false });

        overlay.append(box);
      }
    }

    /** The end of a drag, whatever it was carrying. Nothing is trusted here:
        a cell id is only ever used after being matched against the grid. */
    function dropOnCell(cellId) {
      const payload = dragging;
      dragging = null;
      if (!payload || !comp.grid.cells.some((c) => c.id === cellId)) return;

      if (payload.kind === 'cell') {
        if (!comp.grid.cells.some((c) => c.id === payload.id)) return;
        comp.placement = movePhoto(comp.placement, payload.id, cellId);
      } else if (payload.kind === 'photo') {
        if (!photoById(payload.id)) return;
        const from = cellOfPhoto(payload.id);
        if (from) comp.placement = movePhoto(comp.placement, from, cellId);
        else comp.placement = { ...comp.placement, [cellId]: payload.id };
      }
      selected = cellId;
      persist();
      render();
    }

    /** One captured primary pointer per gesture; cancellation never drops. */
    function trackPointer(e, element, move, finish) {
      stopGesture?.();
      const id = e.pointerId;
      const onMove = (ev) => { if (ev.pointerId === id) move(ev); };
      const end = (ev) => {
        if (ev.pointerId !== id) return;
        cleanup();
        finish(ev, ev.type !== 'pointerup');
      };
      const cleanup = () => {
        element.removeEventListener('pointermove', onMove);
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) element.removeEventListener(type, end);
        stopGesture = null;
        if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id);
      };
      stopGesture = () => { cleanup(); finish(e, true); };
      element.addEventListener('pointermove', onMove);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) element.addEventListener(type, end);
      element.setPointerCapture?.(id);
    }

    function targetAt(e) {
      return [...overlay.children].find((box) => {
        const r = box.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      })?.dataset.cell || null;
    }

    function startMove(e, grip, payload) {
      e.stopPropagation();
      if (e.button !== 0 || !e.isPrimary || stopGesture) return;
      e.preventDefault();
      lastTap = null;
      dragging = payload;
      let moved = false;
      const highlight = (ev) => {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 8) moved = true;
        const target = moved ? targetAt(ev) : null;
        for (const box of overlay.children) {
          box.classList.toggle('pc-drop-target', box.dataset.cell === target);
        }
      };
      trackPointer(e, grip, highlight, (ev, cancelled) => {
        const target = !cancelled && moved ? targetAt(ev) : null;
        for (const box of overlay.children) box.classList.remove('pc-drop-target');
        if (target) dropOnCell(target);
        else dragging = null;
      });
    }

    // Tap recognition survives selection redraws, which replace the cell DOM.
    function tapCell(e, cellId) {
      const now = performance.now();
      if (lastTap && lastTap.cellId === cellId && lastTap.type === e.pointerType &&
          now - lastTap.time < 400 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24) {
        lastTap = null;
        activateCell(cellId);
      } else lastTap = { cellId, type: e.pointerType, time: now, x: e.clientX, y: e.clientY };
    }

    /** Dragging inside a cell moves the photo behind its window. */
    function startPan(e, rect, box) {
      if (e.button !== 0 || !e.isPrimary || stopGesture) return;
      e.preventDefault();
      selected = rect.id;
      const photo = photoInCell(rect.id);
      const { lay } = previewLayout();
      const cellRect = lay.ok ? lay.cells.find((c) => c.id === rect.id) : null;
      if (!cellRect) return;
      renderPanels();
      drawOverlaySelection();
      const originalView = photo ? { ...photo.view } : null;
      const m = photo ? placeImage(cellRect, photo.work, photo.view) : null;
      const shown = stage.getBoundingClientRect();
      const toCanvas = shown.width ? lay.width / shown.width : 1;
      let moved = false;
      box.style.cursor = photo ? 'grabbing' : 'pointer';
      const started = performance.now();
      trackPointer(e, box, (ev) => {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 8) {
          moved = true;
          lastTap = null;
        }
        if (!photo || !moved) return;
        photo.view = normalizeView({
          ...photo.view,
          ox: m.freeX > 0 ? originalView.ox + (ev.clientX - e.clientX) * toCanvas / m.freeX : 0,
          oy: m.freeY > 0 ? originalView.oy + (ev.clientY - e.clientY) * toCanvas / m.freeY : 0,
        });
        drawPreview();
      }, (ev, cancelled) => {
        if (cancelled && photo) photo.view = originalView;
        persist();
        render();
        if (!cancelled && !moved && performance.now() - started < 450) tapCell(ev, rect.id);
        else lastTap = null;
      });
    }

    function activateCell(cellId) {
      selected = cellId;
      const photo = photoInCell(cellId);
      if (!photo) {
        pendingCell = cellId;
        cellInput.value = '';
        cellInput.click();
        return;
      }
      if (eraseDialog.open) return;
      eraseCell = { cellId, photoId: photo.id };
      eraseDialog.showModal();
      cancelErase.focus();
    }

    /** Moves the selection ring without rebuilding the overlay. */
    function drawOverlaySelection() {
      for (const box of overlay.children) {
        box.style.border = box.dataset.cell === selected ? '2px solid var(--accent)' : '2px solid transparent';
      }
    }

    /* ------------------------------ the panels ----------------------------- */

    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const say = (text, kind = '') => status.replaceChildren(text ? h('span.chip', { class: kind, text }) : '');
    const sizeChip = h('span.chip.accent', { text: '' });

    const fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' } });
    const drop = h('div', {
      role: 'button', tabindex: '0',
      style: {
        display: 'grid', placeItems: 'center', gap: 'var(--sp-1)', padding: 'var(--sp-4) var(--sp-3)', textAlign: 'center',
        border: '2px dashed var(--border)', borderRadius: 'var(--r-lg)', background: 'var(--surface-2)', cursor: 'pointer',
      },
    }, h('span', { icon: 'image', style: { color: 'var(--accent)' } }),
      h('strong', { text: t('pc.dropTitle') }),
      h('span', { text: t('pc.dropHint'), style: { fontSize: '12.5px', color: 'var(--fg-dim)' } }));

    const tray = h('div.row', { style: { flexWrap: 'wrap', alignItems: 'flex-start' } });
    const gridPanel = h('div.stack.tight');
    const cellPanel = h('div.stack.tight');
    const notice = h('div.row');

    function renderTray() {
      tray.replaceChildren();
      drop.style.display = photos.length ? 'none' : 'grid';
      for (const photo of photos) {
        const thumb = h('canvas', {
          width: 64, height: 64, title: photo.name,
          style: { borderRadius: 'var(--r-sm)', border: '1px solid var(--border-soft)', cursor: 'grab', touchAction: 'none', background: 'var(--surface-2)' },
        });
        const g = thumb.getContext('2d');
        if (g && photo.work) {
          const m = placeImage({ w: 64, h: 64 }, photo.work, { ...photo.view, zoom: 1, ox: 0, oy: 0 });
          g.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
          g.drawImage(photo.work, 0, 0);
          g.setTransform(1, 0, 0, 1, 0, 0);
        }
        thumb.addEventListener('pointerdown', (e) => startMove(e, thumb, { kind: 'photo', id: photo.id }));

        const item = h('div.stack.tight', { style: { gap: '2px', alignItems: 'center' } },
          thumb,
          h('button.btn.sm', { type: 'button', icon: 'trash', title: t('pc.removePhoto'), onclick: () => dropPhoto(photo.id) }),
          photo.gps ? h('span.chip.danger', { text: t('pc.gps'), style: { fontSize: '11px' } }) : null,
        );
        tray.append(item);
      }
      if (!photos.length) tray.append(h('span', { text: t('pc.noPhotos'), style: { color: 'var(--fg-dim)', fontSize: '13px' } }));
    }

    function renderNotice() {
      notice.replaceChildren();
      if (!photos.length && Object.keys(comp.placement).length) {
        notice.append(h('span.chip.warn', { text: t('pc.restored') }));
      }
    }

    /* ---- the grid ---- */
    const colsInput = h('input', { type: 'number', min: '1', max: String(MAX_COLS), value: String(comp.grid.cols), style: { width: '5.5rem' } });
    const rowsInput = h('input', { type: 'number', min: '1', max: String(MAX_ROWS), value: String(comp.grid.rows), style: { width: '5.5rem' } });

    function applyGrid(grid) {
      if (!grid || !validateGrid(grid).ok) { say(t('pc.gridRefused'), 'danger'); return; }
      comp.grid = grid;
      const ids = photos.map((p) => p.id);
      comp.placement = autoPlace(grid, prunePlacement(grid, comp.placement, ids), ids);
      if (selected && !grid.cells.some((c) => c.id === selected)) selected = null;
      colsInput.value = String(grid.cols);
      rowsInput.value = String(grid.rows);
      persist();
      render();
    }

    colsInput.addEventListener('change', () => applyGrid(resizeGrid(comp.grid, Number(colsInput.value), comp.grid.rows)));
    rowsInput.addEventListener('change', () => applyGrid(resizeGrid(comp.grid, comp.grid.cols, Number(rowsInput.value))));

    const templatePicker = segmented(
      TEMPLATES.map((id) => ({ value: id, label: t(`pc.tpl.${id}`) })), comp.template,
      (id) => {
        comp.template = id;
        comp.placement = {};
        selected = null;
        applyGrid(templateGrid(id));
      },
    );

    function fractionRows() {
      const out = [];
      const axisRow = (axis, count, values) => {
        const line = h('div.row', { style: { flexWrap: 'wrap', alignItems: 'center' } },
          h('span.chip', { text: axis === 'col' ? t('pc.colWidths') : t('pc.rowHeights') }));
        for (let i = 0; i < count; i += 1) {
          const slider = h('input', {
            type: 'range', min: '1', max: '40', step: '1', value: String(Math.round(values[i] * 10)),
            title: axis === 'col' ? t('pc.colWidths') : t('pc.rowHeights'),
            style: { width: '80px' },
          });
          slider.addEventListener('input', () => {
            comp.grid = setFraction(comp.grid, axis, i, Number(slider.value) / 10);
            drawOverlay(drawPreview());
          });
          slider.addEventListener('change', () => { persist(); render(); });
          line.append(slider);
        }
        out.push(line);
      };
      axisRow('col', comp.grid.cols, comp.grid.colFr);
      axisRow('row', comp.grid.rows, comp.grid.rowFr);
      return out;
    }

    function renderGridPanel() {
      gridPanel.replaceChildren(
        field(t('pc.template'), templatePicker),
        h('div.row', {}, field(t('pc.cols'), colsInput), field(t('pc.rows'), rowsInput)),
        ...fractionRows(),
      );
    }

    /* ---- the selected cell ---- */
    function renderCellPanel() {
      cellPanel.replaceChildren();
      const rect = comp.grid.cells.find((c) => c.id === selected);
      if (!rect) {
        cellPanel.append(h('span', { text: t('pc.pickCell'), style: { color: 'var(--fg-dim)', fontSize: '13px' } }));
        return;
      }
      const photo = photoInCell(rect.id);
      const btn = (icon, label, onclick, disabled = false) =>
        h('button.btn.sm', { type: 'button', icon, title: label, disabled, onclick }, label);

      cellPanel.append(h('div.row', {},
        h('span.chip', { text: t('pc.cellSpan', { cs: rect.cs, rs: rect.rs }) }),
        btn('plus', t('pc.mergeRight'), () => applyGrid(mergeCell(comp.grid, rect.id, 'right'))),
        btn('plus', t('pc.mergeDown'), () => applyGrid(mergeCell(comp.grid, rect.id, 'down'))),
        btn('minus', t('pc.split'), () => applyGrid(splitCell(comp.grid, rect.id)), rect.cs === 1 && rect.rs === 1),
      ));

      if (!photo) {
        cellPanel.append(h('span', { text: t('pc.cellEmpty'), style: { color: 'var(--fg-dim)', fontSize: '13px' } }));
        return;
      }

      const touch = (patch) => {
        photo.view = normalizeView({ ...photo.view, ...patch });
        persist();
        render();
      };

      const zoomChip = h('span.chip.accent', { text: `${Math.round(photo.view.zoom * 100)} %` });
      const zoom = h('input', {
        type: 'range', min: '100', max: String(MAX_ZOOM * 100), step: '1',
        value: String(Math.round(photo.view.zoom * 100)), style: { width: '100%' },
      });
      zoom.addEventListener('input', () => {
        photo.view = normalizeView({ ...photo.view, zoom: Number(zoom.value) / 100 });
        zoomChip.textContent = `${Math.round(photo.view.zoom * 100)} %`;
        drawPreview();
      });
      zoom.addEventListener('change', () => { persist(); render(); });

      const cells = orderedCells(comp.grid);
      const here = cells.findIndex((c) => c.id === rect.id);
      const shift = (delta) => {
        const target = cells[(here + delta + cells.length) % cells.length];
        comp.placement = movePhoto(comp.placement, rect.id, target.id);
        selected = target.id;
        persist();
        render();
      };

      cellPanel.append(
        h('div.stack.tight', {}, h('div.row', {}, h('span.chip', { text: t('pc.zoom') }), zoomChip), zoom),
        h('div.row', {},
          btn('refresh', t('pc.rotateLeft'), () => touch({ rotate: photo.view.rotate + 3 })),
          btn('refresh', t('pc.rotateRight'), () => touch({ rotate: photo.view.rotate + 1 })),
          btn('diff', t('pc.flipH'), () => touch({ flipH: !photo.view.flipH })),
          btn('diff', t('pc.flipV'), () => touch({ flipV: !photo.view.flipV })),
        ),
        h('div.row', {},
          btn('chevron', t('pc.shiftPrev'), () => shift(-1)),
          btn('chevron', t('pc.shiftNext'), () => shift(1)),
          btn('refresh', t('pc.resetView'), () => touch({ zoom: 1, ox: 0, oy: 0, rotate: 0, flipH: false, flipV: false })),
          btn('trash', t('pc.clearCell'), () => {
            comp.placement = removePhoto(comp.placement, rect.id);
            persist();
            render();
          }),
        ),
        h('span', { text: t('pc.cellPhoto', { name: photo.name }), style: { color: 'var(--fg-dim)', fontSize: '12px', wordBreak: 'break-all' } }),
      );
    }

    /* ---- output and style ---- */
    const outputPicker = segmented(
      OUTPUT_PRESETS.map((p) => ({ value: p.id, label: t(`pc.out.${p.id}`) })), comp.output,
      (id) => { comp.output = id; persist(); render(); },
    );
    const outW = h('input', { type: 'number', min: '1', max: '8000', value: String(comp.customWidth), style: { width: '6.5rem' } });
    const outH = h('input', { type: 'number', min: '1', max: '8000', value: String(comp.customHeight), style: { width: '6.5rem' } });
    outW.addEventListener('change', () => { comp.customWidth = Math.max(1, Number(outW.value) || 1); persist(); render(); });
    outH.addEventListener('change', () => { comp.customHeight = Math.max(1, Number(outH.value) || 1); persist(); render(); });
    const customRow = h('div.row', {}, field(t('pc.width'), outW), field(t('pc.height'), outH));

    const styleSlider = (key, min, max, suffix) => {
      const input = h('input', { type: 'range', min: String(min), max: String(max), step: '1', value: String(comp.style[key]), style: { width: '100%' } });
      const chip = h('span.chip.accent', { text: `${comp.style[key]}${suffix}` });
      input.addEventListener('input', () => {
        comp.style[key] = Number(input.value);
        chip.textContent = `${comp.style[key]}${suffix}`;
        drawOverlay(drawPreview());
      });
      input.addEventListener('change', () => { persist(); render(); });
      return h('div.stack.tight', {}, h('div.row', {}, h('span.chip', { text: t(`pc.style.${key}`) }), chip), input);
    };

    /* The shadow's strength is stored as 0…1, so it gets its own slider rather
       than a unit suffix bolted onto the integer one. */
    const alphaSlider = () => {
      const pct = () => Math.round(comp.style.shadowAlpha * 100);
      const input = h('input', { type: 'range', min: '0', max: '100', step: '1', value: String(pct()), style: { width: '100%' } });
      const chip = h('span.chip.accent', { text: `${pct()} %` });
      input.addEventListener('input', () => {
        comp.style.shadowAlpha = Number(input.value) / 100;
        chip.textContent = `${pct()} %`;
        drawOverlay(drawPreview());
      });
      input.addEventListener('change', () => { persist(); render(); });
      return h('div.stack.tight', {}, h('div.row', {}, h('span.chip', { text: t('pc.style.shadowAlpha') }), chip), input);
    };

    const colorInput = (key) => {
      const input = h('input', { type: 'color', value: comp.style[key], style: { width: '3rem', height: '2rem', padding: '0' } });
      input.addEventListener('input', () => {
        // This value ends up in a canvas fill style: only #rrggbb gets through.
        comp.style[key] = safeColor(input.value, comp.style[key]);
        drawOverlay(drawPreview());
      });
      input.addEventListener('change', () => { persist(); render(); });
      return field(t(`pc.style.${key}`), input);
    };

    const toggle = (key, label) => {
      const input = h('input', { type: 'checkbox', checked: !!comp.style[key] });
      input.addEventListener('change', () => { comp.style[key] = input.checked; persist(); render(); });
      return h('label.switch', {}, input, h('span.track', {}, h('span.thumb')), h('span', { text: label }));
    };

    const stylePanel = h('div.stack.tight');
    function renderStylePanel() {
      stylePanel.replaceChildren(...kept(
        styleSlider('outer', 0, 200, ' px'),
        styleSlider('inner', 0, 200, ' px'),
        styleSlider('radius', 0, 200, ' px'),
        h('div.row', {}, colorInput('border'), colorInput('bg1'), comp.style.gradient ? colorInput('bg2') : null),
        h('div.row', {}, toggle('gradient', t('pc.style.gradient'))),
        comp.style.gradient ? styleSlider('angle', 0, 360, '°') : null,
        h('div.row', {}, toggle('shadow', t('pc.style.shadow'))),
        comp.style.shadow ? styleSlider('shadowBlur', 0, 120, ' px') : null,
        comp.style.shadow ? alphaSlider() : null,
        h('div.row', {},
          h('button.btn.sm', {
            type: 'button', icon: 'refresh',
            onclick: () => { comp.style = { ...defaultComposition().style }; persist(); render(); },
          }, t('pc.style.reset')),
          h('button.btn.sm', {
            type: 'button', icon: 'ruler',
            onclick: () => { comp.style = { ...comp.style, outer: 0, inner: 0, radius: 0 }; persist(); render(); },
          }, t('pc.style.flush')),
        ),
      ));
    }

    /* ------------------------------- export -------------------------------- */

    const formatPicker = segmented(
      EXPORT_FORMATS.map((id) => ({ value: id, label: t(`pc.fmt.${id}`) })),
      EXPORT_FORMATS.includes(st.s.format) ? st.s.format : 'png',
      (id) => { st.s.format = id; st.save(); renderExportPanel(); },
    );
    const quality = () => {
      const q = Number(st.s.quality);
      return Number.isFinite(q) ? Math.min(100, Math.max(5, q)) : 92;
    };
    const qualityChip = h('span.chip.accent', { text: `${quality()} %` });
    const qualityInput = h('input', { type: 'range', min: '5', max: '100', step: '1', value: String(quality()), style: { width: '100%' } });
    qualityInput.addEventListener('input', () => {
      st.s.quality = Number(qualityInput.value) || 92;
      qualityChip.textContent = `${quality()} %`;
      st.save();
    });
    const exportBtn = h('button.btn.primary', { type: 'button', icon: 'download', onclick: () => runExport() }, t('pc.export'));
    const exportPanel = h('div.stack.tight');

    function renderExportPanel() {
      const lossy = st.s.format === 'jpeg';
      exportBtn.disabled = busy;
      exportPanel.replaceChildren(...kept(
        field(t('pc.format'), formatPicker),
        lossy ? h('div.stack.tight', {}, h('div.row', {}, h('span.chip', { text: t('pc.quality') }), qualityChip), qualityInput) : null,
        h('div.row', {}, h('span.chip', { text: t('pc.outSize') }), sizeChip),
      ));
    }

    const toBlob = (cv, mime, q) => new Promise((resolve, reject) => {
      cv.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), mime, q);
    });

    /* How many source pixels this cell actually needs: the photo is drawn at
       `scale`, so decoding beyond that is memory spent on nothing — and
       decoding below it is the softness the spec refuses. */
    function neededSide(photo, rect) {
      const quarter = photo.view.rotate % 2 === 1;
      const ew = quarter ? photo.height : photo.width;
      const eh = quarter ? photo.width : photo.height;
      const scale = Math.max(rect.w / ew, rect.h / eh) * photo.view.zoom;
      const longest = Math.max(photo.width, photo.height);
      return Math.min(MAX_DIMENSION, Math.max(1, Math.ceil(longest * Math.min(1, scale))));
    }

    async function runExport() {
      if (busy) return;
      const size = currentSize();
      const lay = layout(comp.grid, { width: size.width, height: size.height, ...comp.style });
      if (!lay.ok) { say(t(`pc.layout.${lay.error}`), 'danger'); return; }
      const todo = lay.cells.filter((c) => photoInCell(c.id));
      if (!todo.length) { say(t('pc.nothingToExport'), 'danger'); return; }

      busy = true;
      renderExportPanel();
      say(t('pc.rendering', { done: 0, total: todo.length }));
      try {
        const off = document.createElement('canvas');
        off.width = lay.width;
        off.height = lay.height;
        const g = off.getContext('2d');
        if (!g) throw new Error('no-2d');

        // Background and empty cells first, in one pass…
        paint(g, lay, comp.style, () => null);

        // …then the photos, one full-resolution decode at a time: twelve
        // 24-megapixel bitmaps held together is how a tab dies.
        let done = 0;
        for (const rect of todo) {
          const photo = photoInCell(rect.id);
          const full = await decodeUpright(photo.file, photo.tag, neededSide(photo, rect));
          paint(g, { ...lay, cells: [rect] }, comp.style,
            () => ({ image: full, view: photo.view }), { frame: false });
          done += 1;
          say(t('pc.rendering', { done, total: todo.length }));
          await breathe();
        }

        const format = EXPORT_FORMATS.includes(st.s.format) ? st.s.format : 'png';
        const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
        let blob = await toBlob(off, mime, format === 'jpeg' ? clampQuality(quality()) : undefined);

        // The canvas is not supposed to carry metadata over; this proves it
        // rather than trusting it. No EXIF means no GPS fix in the export.
        const cleaned = stripMetadata(new Uint8Array(await blob.arrayBuffer()));
        blob = new Blob([cleaned.bytes], { type: mime });
        const left = metadataSegments(new Uint8Array(await blob.arrayBuffer())).length;

        download(outputName(new Date(), format), blob, mime);
        const msg = left === 0 ? t('pc.exported', { size: fmtBytes(blob.size) }) : t('pc.exportedDirty');
        say(msg, left === 0 ? 'ok' : 'warn');
        toast(msg);
      } catch {
        say(t('pc.exportFailed'), 'danger');
      } finally {
        busy = false;
        renderExportPanel();
      }
    }

    /* -------------------------------- render ------------------------------- */

    function renderPanels() {
      renderGridPanel();
      renderCellPanel();
      renderStylePanel();
      renderExportPanel();
      renderTray();
      renderNotice();
      customRow.style.display = comp.output === 'custom' ? '' : 'none';
    }

    function render() {
      drawOverlay(drawPreview());
      renderPanels();
    }

    /* -------------------------------- wiring ------------------------------- */

    let pendingCell = null;
    let eraseCell = null;
    const cellInput = h('input', { type: 'file', accept: 'image/*', hidden: true });
    cellInput.addEventListener('change', () => {
      const target = pendingCell;
      pendingCell = null;
      addFiles(cellInput.files, target);
      cellInput.value = '';
    });
    cellInput.addEventListener('cancel', () => { pendingCell = null; });
    const cancelErase = h('button.btn', { type: 'button', onclick: () => eraseDialog.close() }, t('pc.cancel'));
    const eraseDialog = h('dialog.pc-dialog', { 'aria-labelledby': 'pc-erase-title' },
      h('div.stack', {}, h('h2', { id: 'pc-erase-title', text: t('pc.confirmClear') }),
        h('div.row', {}, cancelErase,
          h('button.btn.primary', { type: 'button', onclick: () => {
            if (eraseCell && comp.placement[eraseCell.cellId] === eraseCell.photoId) {
              comp.placement = removePhoto(comp.placement, eraseCell.cellId);
              persist(); render();
            }
            eraseDialog.close();
          } }, t('pc.erase')))));
    eraseDialog.addEventListener('close', () => {
      const cellId = eraseCell?.cellId;
      eraseCell = null;
      [...overlay.children].find((box) => box.dataset.cell === cellId)?.focus();
    });
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
    for (const ev of ['dragenter', 'dragover']) {
      drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
    }
    for (const ev of ['dragleave', 'drop']) {
      drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--border)'; });
    }
    drop.addEventListener('drop', (e) => addFiles(e.dataTransfer?.files));

    // Pasting an image is an import like any other; the listener lives on the
    // document, so it is removed when the tool is unmounted.
    const onPaste = (e) => {
      const items = [...(e.clipboardData?.items || [])].filter((i) => i.kind === 'file' && /^image\//.test(i.type));
      if (!items.length) return;
      const files = items.map((i) => i.getAsFile()).filter(Boolean);
      if (files.length) { e.preventDefault(); addFiles(files); }
    };
    document.addEventListener('paste', onPaste);

    let mounted = true;
    root.addEventListener('sak:unmount', () => {
      mounted = false;
      stopGesture?.();
      if (eraseDialog.open) eraseDialog.close();
      document.removeEventListener('paste', onPaste);
      photos = [];
    });
    restoring = blobGet(FILES).then(async (files) => {
      const kept = Array.isArray(files) ? files.filter((f) => f instanceof Blob).slice(0, MAX_PHOTOS) : [];
      savedFiles = kept;
      if (!mounted || !kept.length) return;
      const added = photos.map((p) => p.file);
      photos = [];
      await addFiles([...kept, ...added], null, { restoredCount: kept.length });
    }).catch(() => {}).finally(() => { restoring = null; if (mounted) persist(); });

    wb = workbench({
      id: 'photo-collage',
      sections: [
        { id: 'photos', label: t('pc.photos'), icon: 'image', body: h('div.stack', {},
          drop, fileInput, notice, tray,
          h('div.row', {}, h('button.btn.sm', { type: 'button', icon: 'trash', onclick: () => clearPhotos() }, t('pc.clearAll')))) },
        { id: 'grid', label: t('pc.secGrid'), icon: 'grip', body: h('div.stack', {},
          wbGroup(t('pc.gridTitle'), gridPanel),
          wbGroup(t('pc.cellTitle'), cellPanel)) },
        { id: 'style', label: t('wb.sec.style'), icon: 'palette', body: h('div.stack', {},
          wbGroup(t('pc.outputTitle'), field(t('pc.outFormat'), outputPicker), customRow),
          wbGroup(null, stylePanel)) },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: exportPanel },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('pc.intro') }),
          h('p.wb-note', { text: t('pc.gestureHint') }),
          h('p.wb-note', { text: t('pc.note') })) },
      ],
      actions: [h('button.btn', { type: 'button', icon: 'plus', onclick: pick }, t('pc.pick')), exportBtn],
      bar: status,
      stage: h('div', { style: { position: 'absolute', inset: '0', display: 'grid', placeItems: 'center', padding: '12px' } }, stage),
    });
    wb.onFit(() => fitStage());
    wb.stage.addEventListener('dragover', (e) => e.preventDefault());
    wb.stage.addEventListener('drop', (e) => {
      if (e.dataTransfer?.files?.length) { e.preventDefault(); addFiles(e.dataTransfer.files); }
    });
    root.append(wb.el, cellInput, eraseDialog);

    render();
  },
};
