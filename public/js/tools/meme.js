/* Meme maker: drop a picture, lay text boxes over it, move and resize them
   by hand, export the result at the picture's real size.

   The picture never leaves the tab and is never written down — only the
   boxes (their text, place and style) and the export settings reach
   `localStorage`, so a caption survives a reload but the photo has to be
   dropped again. What is decoded lives in an off-screen canvas at full
   resolution; the on-screen canvas shows it scaled to fit, and the export
   redraws everything on the full-resolution one, so the text lands where it
   was placed, in pixels of the original.

   The geometry is not here: every box operation — drag, move, resize, hit
   test, wrapping, auto-fit — is `js/lib/meme.js`, which knows nothing of
   the DOM and is tested under Node. This file converts pointer positions
   into image coordinates once, and paints what those functions answer. */

import { h, field, download, toast, segmented, bytes as fmtBytes } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  LIMITS, HANDLES, FONTS, ALIGNS, VALIGNS, OUTPUTS, fontFamily,
  makeBox, normalizeBox, normalizeBoxes, defaultBoxes, newBoxRect, rescaleBoxes,
  fitScale, toImagePoint, moveRect, resizeRect, nudgeRect, handlePoint, pickBox, cursorFor,
  layoutText, strokeLineWidth, isOutput, outputMime, outputName, safeColor,
} from '../lib/meme.js';
import { checkSize, MAX_DIMENSION, MAX_PIXELS, MAX_FILE, clampQuality } from '../lib/image-meta.js';


export default {
  id: 'meme',
  mount(root) {
    const { s, save } = store('tool.meme', { boxes: [], bounds: null, format: 'png', quality: 92, guides: true });
    if (!isOutput(s.format)) s.format = 'png';
    s.quality = Math.min(100, Math.max(5, Number(s.quality) || 92));
    s.guides = s.guides !== false;

    /* -------------------------------- state ------------------------------- */
    let source = null;      // { canvas, width, height, name, size }
    let boxes = [];         // in source pixels
    let selectedId = null;
    let scale = 1;
    let drag = null;        // { mode, handle, origin, start }
    let activeHandle = null;
    let objectUrl = null;
    let measureCanvas = null;

    const dpr = () => Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const selected = () => boxes.find((b) => b.id === selectedId) || null;
    const bounds = () => (source ? { width: source.width, height: source.height } : null);

    const persist = () => { s.boxes = boxes; s.bounds = bounds(); save(); };

    /* --------------------------------- DOM -------------------------------- */
    const fileInput = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });

    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'smile' }),
      h('strong', { text: t('meme.dropTitle') }),
      h('span.wb-empty-hint', { text: t('meme.dropHint') }));

    const view = h('canvas', {
      tabindex: '0',
      'aria-label': t('meme.canvasLabel'),
      style: { display: 'block', touchAction: 'none', cursor: 'crosshair', borderRadius: 'var(--r-md)' },
    });
    // The picture is centred in the work area and scaled to fit it.
    const stage = h('div', {
      style: { display: 'none', position: 'absolute', inset: '0', placeItems: 'center', padding: 'var(--sp-3)' },
    }, view);

    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const info = h('div.row', { style: { flexWrap: 'wrap' } });
    const say = (text, kind = '') => status.replaceChildren(text ? h('span.chip', { class: kind, text }) : '');
    const chip = (text, kind = '') => h('span.chip', { class: kind, text });

    const exportBtn = h('button.btn.primary', { type: 'button', disabled: true, onclick: doExport },
      h('span', { icon: 'download' }), t('meme.export'));
    const addBtn = h('button.btn', { type: 'button', disabled: true, onclick: addBox },
      h('span', { icon: 'plus' }), t('meme.add'));
    const resetBtn = h('button.btn', {
      type: 'button', disabled: true,
      onclick: () => { if (!source) return; boxes = defaultBoxes(bounds()); selectedId = boxes[0].id; persist(); paint(); renderPanel(); },
    }, h('span', { icon: 'refresh' }), t('meme.reset'));
    const otherBtn = h('button.btn', { type: 'button', disabled: true, onclick: () => fileInput.click() },
      h('span', { icon: 'image' }), t('meme.other'));

    const formatBox = segmented(
      OUTPUTS.map((id) => ({ value: id, label: id.toUpperCase() })),
      s.format,
      (value) => { s.format = isOutput(value) ? value : 'png'; save(); qualityRow.style.display = s.format === 'png' ? 'none' : ''; },
    );
    const qualityInput = h('input', {
      type: 'range', min: '5', max: '100', step: '1', value: String(s.quality),
      oninput: () => { s.quality = Number(qualityInput.value); save(); qualityChip.textContent = `${num(s.quality)} %`; },
    });
    const qualityChip = h('span.chip', { text: `${num(s.quality)} %` });
    const qualityRow = h('div.stack.tight', { style: { display: s.format === 'png' ? 'none' : '' } },
      field(t('meme.quality'), sliderRow(qualityInput, qualityChip)));
    const guidesInput = h('input', { type: 'checkbox', checked: s.guides, onchange: () => { s.guides = guidesInput.checked; save(); paint(); } });
    const guidesBox = h('label.switch', {}, guidesInput, h('span.track', {}, h('span.thumb')), h('span', { text: t('meme.guides') }));

    function sliderRow(control, chipNode) {
      return h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center' } },
        h('div', { style: { flex: '1', minWidth: '0' } }, control), chipNode);
    }

    /* ------------------------------ text panel ---------------------------- */
    // The "Texts" menu: the list of boxes, then the editor of the selected one
    // only, so the menu stays short whatever the number of boxes.
    const list = h('div.wb-list', { role: 'listbox', 'aria-label': t('meme.texts') });
    const editor = h('div.stack.tight');
    const panel = h('div.stack', {}, list, editor);

    function selectBox(id) {
      if (selectedId === id) return;
      selectedId = id; activeHandle = null;
      paint(); renderPanel();
    }

    function renderList() {
      list.replaceChildren(...boxes.map((box, i) => h('button.wb-item', {
        type: 'button', role: 'option', 'aria-pressed': String(box.id === selectedId), 'aria-selected': String(box.id === selectedId),
        dataset: { boxId: box.id }, onclick: () => selectBox(box.id),
      }, h('span.wb-item-num', { text: num(i + 1) }),
      h('span.wb-item-main', { class: box.text.trim() ? '' : 'is-empty', text: box.text.trim() || t('meme.emptyBox') }))));
    }

    function renderPanel() {
      editor.replaceChildren();
      list.replaceChildren();
      if (!source) { editor.append(h('p.wb-note', { text: t('meme.noImage') })); return; }
      if (!boxes.length) { editor.append(h('p.wb-note', { text: t('meme.noBoxes') })); return; }
      renderList();
      const box = selected();
      if (box) editor.append(boxEditor(box, boxes.indexOf(box)));
      else editor.append(h('p.wb-note', { text: t('meme.pickBox') }));
    }

    function boxEditor(box, i) {
      const update = (patch) => {
        // In place: the editors hold this very object, so it must stay the same one.
        Object.assign(box, normalizeBox({ ...box, ...patch }, bounds()));
        persist(); paint();
      };
      const textArea = h('textarea', {
        rows: '3', maxlength: String(LIMITS.maxText), placeholder: t('meme.textPlaceholder'),
        style: { minHeight: '72px', resize: 'vertical', fontFamily: 'var(--font-sans)' },
        value: box.text,
        oninput: () => {
          update({ text: textArea.value });
          const label = list.querySelector(`[data-box-id="${box.id}"] .wb-item-main`);
          if (label) { label.textContent = box.text.trim() || t('meme.emptyBox'); label.classList.toggle('is-empty', !box.text.trim()); }
        },
      });
      const sizeInput = h('input', {
        type: 'range', min: String(LIMITS.minFont), max: String(LIMITS.maxFont), step: '1', value: String(box.size),
        oninput: () => { sizeChip.textContent = `${num(Number(sizeInput.value))} px`; update({ size: Number(sizeInput.value) }); },
      });
      const sizeChip = h('span.chip', { text: `${num(box.size)} px` });
      const fontSel = h('select', { onchange: () => update({ font: fontSel.value }) },
        FONTS.map((f) => h('option', { value: f, selected: f === box.font, text: t(`meme.font.${f}`) })));
      const colorIn = h('input', { type: 'color', value: box.color, oninput: () => update({ color: safeColor(colorIn.value, box.color) }) });
      const strokeIn = h('input', { type: 'color', value: box.stroke, oninput: () => update({ stroke: safeColor(strokeIn.value, box.stroke) }) });
      const strokeWidthIn = h('input', {
        type: 'range', min: '0', max: String(LIMITS.maxStroke), step: '1', value: String(box.strokeWidth),
        oninput: () => { strokeChip.textContent = `${num(Number(strokeWidthIn.value))} %`; update({ strokeWidth: Number(strokeWidthIn.value) }); },
      });
      const strokeChip = h('span.chip', { text: `${num(box.strokeWidth)} %` });
      const alignBox = segmented(ALIGNS.map((a) => ({ value: a, label: t(`meme.align.${a}`) })), box.align, (v) => update({ align: v }));
      const valignBox = segmented(VALIGNS.map((a) => ({ value: a, label: t(`meme.valign.${a}`) })), box.valign, (v) => update({ valign: v }));
      const toggle = (label, key) => {
        const input = h('input', { type: 'checkbox', checked: !!box[key], onchange: () => update({ [key]: input.checked }) });
        return h('label.switch', {}, input, h('span.track', {}, h('span.thumb')), h('span', { text: label }));
      };
      const head = h('div.row', { style: { justifyContent: 'space-between' } },
        h('strong', { text: t('meme.boxTitle', { n: num(i + 1) }) }),
        h('div.row', {},
          h('button.btn.sm', { type: 'button', title: t('meme.up'), 'aria-label': t('meme.up'), disabled: i === boxes.length - 1, onclick: () => reorder(box, 1) }, h('span', { icon: 'chevron' })),
          h('button.btn.sm', { type: 'button', title: t('meme.duplicate'), 'aria-label': t('meme.duplicate'), onclick: () => duplicate(box) }, h('span', { icon: 'copy' })),
          h('button.btn.sm.danger', { type: 'button', title: t('meme.remove'), 'aria-label': t('meme.remove'), onclick: () => remove(box) }, h('span', { icon: 'trash' }))));
      return h('div.stack.tight', { dataset: { boxId: box.id } },
        wbGroup(null, head, textArea),
        wbGroup(t('meme.styleTitle'),
          field(t('meme.fontLabel'), fontSel),
          field(t('meme.size'), sliderRow(sizeInput, sizeChip)),
          h('div.grid2', {},
            field(t('meme.color'), colorIn),
            field(t('meme.strokeColor'), strokeIn)),
          field(t('meme.strokeWidth'), sliderRow(strokeWidthIn, strokeChip))),
        wbGroup(t('meme.placeTitle'),
          field(t('meme.alignLabel'), alignBox),
          field(t('meme.valignLabel'), valignBox),
          h('div.stack.tight', {}, toggle(t('meme.upper'), 'upper'), toggle(t('meme.strokeOn'), 'strokeOn'), toggle(t('meme.shadow'), 'shadow'), toggle(t('meme.autoSize'), 'autoSize'))));
    }

    /** The selection changed on the picture: the menu follows. */
    function markSelected() {
      renderPanel();
    }

    function addBox() {
      if (!source) return;
      if (boxes.length >= LIMITS.maxBoxes) { say(t('meme.err.tooMany', { max: num(LIMITS.maxBoxes) }), 'danger'); return; }
      const ref = selected();
      const box = makeBox(newBoxRect(bounds(), boxes.length), '', ref ? { ...ref } : { size: Math.round(Math.min(source.width, source.height) * 0.1) });
      boxes.push(box); selectedId = box.id; activeHandle = null;
      wb.select('texts');
      persist(); paint(); renderPanel(); syncInfo();
      panel.querySelector(`[data-box-id="${box.id}"] textarea`)?.focus();
    }
    function duplicate(box) {
      if (boxes.length >= LIMITS.maxBoxes) { say(t('meme.err.tooMany', { max: num(LIMITS.maxBoxes) }), 'danger'); return; }
      const copy = makeBox(moveRect(box, 24, 24, bounds()), box.text, { ...box });
      boxes.splice(boxes.indexOf(box) + 1, 0, copy); selectedId = copy.id;
      persist(); paint(); renderPanel();
    }
    function remove(box) {
      boxes = boxes.filter((b) => b !== box);
      if (selectedId === box.id) selectedId = boxes.at(-1)?.id ?? null;
      persist(); paint(); renderPanel();
    }
    function reorder(box, dir) {
      const i = boxes.indexOf(box); const j = i + dir;
      if (j < 0 || j >= boxes.length) return;
      [boxes[i], boxes[j]] = [boxes[j], boxes[i]];
      persist(); paint(); renderPanel();
    }

    /* ------------------------------- loading ------------------------------ */
    const dropSource = () => {
      if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
      source = null; drag = null; activeHandle = null;
    };

    function showEmpty() {
      dropSource();
      stage.style.display = 'none';
      drop.style.display = '';
      wb.select('image');
      info.replaceChildren();
      for (const b of [exportBtn, addBtn, resetBtn, otherBtn]) b.disabled = true;
      renderPanel();
    }

    async function decode(file) {
      if (typeof createImageBitmap === 'function') {
        try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* fall through */ }
      }
      return new Promise((resolve, reject) => {
        objectUrl = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('decode'));
        img.src = objectUrl;
      });
    }

    async function load(file) {
      if (!file) return;
      if (!/^image\//i.test(String(file.type || '')) && !/\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i.test(file.name || '')) {
        say(t('meme.err.type'), 'danger'); return;
      }
      if (file.size > MAX_FILE) { say(t('meme.err.tooBig', { max: fmtBytes(MAX_FILE) }), 'danger'); return; }
      say(t('meme.loading'));
      const previous = bounds();
      dropSource();
      try {
        const image = await decode(file);
        const width = image.width || image.naturalWidth || 0;
        const height = image.height || image.naturalHeight || 0;
        const guard = checkSize({ bytes: file.size, width, height });
        if (!guard.ok) {
          image.close?.(); showEmpty();
          say(t('meme.err.guard', { max: num(MAX_DIMENSION), px: num(Math.round(MAX_PIXELS / 1e6)) }), 'danger');
          return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        const g = canvas.getContext('2d');
        if (!g) throw new Error('no-2d');
        g.drawImage(image, 0, 0);
        image.close?.();
        if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }

        source = { canvas, width, height, name: String(file.name || 'image'), size: file.size };
        // Boxes from the previous picture (or the previous visit) follow along, rescaled.
        const from = previous || s.bounds;
        const remembered = normalizeBoxes(s.boxes);
        boxes = remembered.length && from ? rescaleBoxes(remembered, from, bounds()) : defaultBoxes(bounds());
        if (!boxes.find((b) => b.id === selectedId)) selectedId = boxes[0]?.id ?? null;
        activeHandle = null;

        drop.style.display = 'none';
        stage.style.display = 'grid';
        for (const b of [exportBtn, addBtn, resetBtn, otherBtn]) b.disabled = false;
        layout(); persist(); renderPanel(); syncInfo();
        say('');
        view.focus();
      } catch {
        showEmpty();
        say(t('meme.err.decode'), 'danger');
      }
    }

    /* ------------------------------- drawing ------------------------------ */
    function layout() {
      if (!source) return;
      const pad = 2 * 12;
      const width = Math.max(120, (wb.stage.clientWidth || 600) - pad);
      const height = Math.max(120, (wb.stage.clientHeight || 400) - pad);
      scale = fitScale(source.width, source.height, width, height);
      const cssW = Math.max(1, Math.round(source.width * scale));
      const cssH = Math.max(1, Math.round(source.height * scale));
      const k = dpr();
      view.width = Math.round(cssW * k); view.height = Math.round(cssH * k);
      view.style.width = `${cssW}px`; view.style.height = `${cssH}px`;
      paint();
    }

    const cssVar = (name, fallback) => (getComputedStyle(view).getPropertyValue(name).trim() || fallback);

    /** A measurer per font size, on a scratch context in source pixels. */
    function measurerFor(box) {
      if (!measureCanvas) measureCanvas = document.createElement('canvas');
      const g = measureCanvas.getContext('2d');
      return (size) => {
        g.font = `bold ${size}px ${fontFamily(box.font)}`;
        return (str) => g.measureText(str).width;
      };
    }

    /** Draws every box's text on a context whose unit is the source pixel. */
    function drawTexts(g) {
      for (const box of boxes) {
        if (!box.text.trim()) continue;
        const lay = layoutText(box, measurerFor(box));
        g.save();
        g.beginPath(); g.rect(box.x, box.y, box.w, box.h); g.clip();
        g.font = `bold ${lay.size}px ${fontFamily(box.font)}`;
        g.textBaseline = 'top';
        g.textAlign = box.align;
        g.lineJoin = 'round';
        g.miterLimit = 2;
        if (box.shadow) {
          g.shadowColor = 'rgba(0,0,0,.7)';
          g.shadowBlur = Math.max(2, lay.size * 0.12);
          g.shadowOffsetX = lay.size * 0.04; g.shadowOffsetY = lay.size * 0.04;
        }
        const strokeWidth = strokeLineWidth(box, lay.size);
        for (const line of lay.lines) {
          if (!line.text) continue;
          if (strokeWidth) {
            g.strokeStyle = box.stroke;
            g.lineWidth = strokeWidth;
            g.strokeText(line.text, line.x, line.y);
          }
          g.shadowColor = 'transparent';
          g.fillStyle = box.color;
          g.fillText(line.text, line.x, line.y);
          if (box.shadow) g.shadowColor = 'rgba(0,0,0,.7)';
        }
        g.restore();
      }
    }

    function paint() {
      if (!source) return;
      const g = view.getContext('2d');
      if (!g) return;
      const k = dpr();
      g.setTransform(k, 0, 0, k, 0, 0);
      const cssW = view.width / k; const cssH = view.height / k;
      g.clearRect(0, 0, cssW, cssH);
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(source.canvas, 0, 0, cssW, cssH);

      // Text is drawn in source units through the scale, so it matches the export.
      g.save(); g.scale(scale, scale); drawTexts(g); g.restore();

      if (!s.guides) return;
      const accent = cssVar('--accent', '#4f9cf9');
      for (const box of boxes) {
        const x = box.x * scale, y = box.y * scale, w = box.w * scale, hh = box.h * scale;
        const isSel = box.id === selectedId;
        g.save();
        g.setLineDash(isSel ? [] : [6, 4]);
        g.strokeStyle = isSel ? accent : 'hsl(0 0% 100% / .75)';
        g.lineWidth = isSel ? 2 : 1;
        g.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, hh - 1));
        if (!isSel) { g.strokeStyle = 'hsl(0 0% 0% / .5)'; g.lineDashOffset = 6; g.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, hh - 1)); }
        g.restore();
        if (!isSel) continue;
        const side = 9;
        for (const key of HANDLES) {
          const p = handlePoint(box, key);
          const cx = p.x * scale, cy = p.y * scale;
          g.fillStyle = key === activeHandle ? accent : '#ffffff';
          g.strokeStyle = key === activeHandle ? '#ffffff' : accent;
          g.lineWidth = 2;
          g.fillRect(cx - side / 2, cy - side / 2, side, side);
          g.strokeRect(cx - side / 2, cy - side / 2, side, side);
        }
      }
    }

    function syncInfo() {
      if (!source) return;
      info.replaceChildren(
        chip(t('meme.source', { w: num(source.width), h: num(source.height) })),
        chip(t('meme.count', { n: num(boxes.length) }), 'accent'),
        chip(fmtBytes(source.size)));
    }

    /* ------------------------------- pointing ----------------------------- */
    const localPoint = (e) => {
      const box = view.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const radius = () => LIMITS.grabRadius / Math.max(scale, 0.001);

    view.addEventListener('pointerdown', (e) => {
      if (!source || e.button !== 0) return;
      view.focus();
      view.setPointerCapture?.(e.pointerId);
      const point = toImagePoint(localPoint(e), scale, bounds());
      const pick = pickBox(boxes, point, radius(), selectedId);
      if (!pick) {
        // Empty space: draw a new box there.
        if (boxes.length >= LIMITS.maxBoxes) { say(t('meme.err.tooMany', { max: num(LIMITS.maxBoxes) }), 'danger'); return; }
        const ref = selected();
        const box = makeBox({ x: point.x, y: point.y, w: LIMITS.minSide, h: LIMITS.minSide }, '', ref ? { ...ref } : {});
        boxes.push(box); selectedId = box.id; activeHandle = 'se';
        drag = { mode: 'draw', origin: point, box, fresh: true };
        paint(); return;
      }
      if (pick.box.id !== selectedId) { selectedId = pick.box.id; markSelected(); }
      if (pick.hit !== 'inside') {
        activeHandle = pick.hit;
        drag = { mode: 'resize', handle: pick.hit, box: pick.box };
      } else {
        activeHandle = null;
        drag = { mode: 'move', origin: point, start: { ...pick.box }, box: pick.box };
      }
      paint();
    });

    view.addEventListener('pointermove', (e) => {
      if (!source) return;
      const point = toImagePoint(localPoint(e), scale, bounds());
      if (drag) {
        const b = drag.box;
        let r;
        if (drag.mode === 'draw') {
          const x1 = Math.min(drag.origin.x, point.x), y1 = Math.min(drag.origin.y, point.y);
          r = { x: x1, y: y1, w: Math.abs(point.x - drag.origin.x), h: Math.abs(point.y - drag.origin.y) };
          r = moveRect(r, 0, 0, bounds());
          activeHandle = `${point.y < drag.origin.y ? 'n' : 's'}${point.x < drag.origin.x ? 'w' : 'e'}`;
        } else if (drag.mode === 'resize') {
          r = resizeRect(b, drag.handle, point, bounds());
        } else {
          r = moveRect(drag.start, point.x - drag.origin.x, point.y - drag.origin.y, bounds());
        }
        Object.assign(b, r);
        paint();
        return;
      }
      const pick = pickBox(boxes, point, radius(), selectedId);
      view.style.cursor = cursorFor(pick?.hit ?? null);
    });

    const endDrag = (e) => {
      if (!drag) return;
      const was = drag; drag = null;
      view.releasePointerCapture?.(e.pointerId);
      if (was.mode === 'draw' && (was.box.w < LIMITS.minSide * 2 || was.box.h < LIMITS.minSide * 2)) {
        // A click, not a drag: no box, just a deselection.
        boxes = boxes.filter((b) => b !== was.box);
        selectedId = null; activeHandle = null;
        paint(); markSelected(); persist(); syncInfo();
        return;
      }
      persist(); paint(); syncInfo();
      if (was.fresh) { wb.select('texts'); renderPanel(); panel.querySelector(`[data-box-id="${was.box.id}"] textarea`)?.focus(); }
    };
    view.addEventListener('pointerup', endDrag);
    view.addEventListener('pointercancel', endDrag);

    view.addEventListener('keydown', (e) => {
      const box = selected();
      if (!source || !box) return;
      const step = e.shiftKey ? 10 : 1;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[e.key]) {
        e.preventDefault();
        const [dx, dy] = moves[e.key];
        Object.assign(box, nudgeRect(box, e.altKey ? (activeHandle || 'se') : null, dx, dy, bounds()));
        persist(); paint();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault(); remove(box);
      } else if (e.key === '[' || e.key === ']') {
        e.preventDefault();
        const at = HANDLES.indexOf(activeHandle);
        activeHandle = at < 0 ? 'nw' : HANDLES[(at + (e.key === ']' ? 1 : HANDLES.length - 1)) % HANDLES.length];
        paint();
      } else if (e.key === 'Tab' && boxes.length > 1) {
        e.preventDefault();
        const i = boxes.indexOf(box);
        selectedId = boxes[(i + (e.shiftKey ? boxes.length - 1 : 1)) % boxes.length].id;
        activeHandle = null; paint(); markSelected();
      } else if (e.key === 'Escape') {
        activeHandle = null; selectedId = null; paint(); markSelected();
      }
    });

    /* -------------------------------- export ------------------------------ */
    async function doExport() {
      if (!source) return;
      const canvas = document.createElement('canvas');
      canvas.width = source.width; canvas.height = source.height;
      const g = canvas.getContext('2d');
      if (!g) { say(t('meme.err.decode'), 'danger'); return; }
      if (s.format === 'jpeg') { g.fillStyle = '#ffffff'; g.fillRect(0, 0, canvas.width, canvas.height); }
      g.drawImage(source.canvas, 0, 0);
      drawTexts(g);
      const mime = outputMime(s.format);
      const quality = s.format === 'png' ? undefined : clampQuality(s.quality);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
      if (!blob) { say(t('meme.err.encode'), 'danger'); return; }
      download(outputName(source.name, s.format), blob, mime);
      toast(t('meme.exported', { w: num(source.width), h: num(source.height) }));
    }

    /* ------------------------------- layout ------------------------------ */
    const imagePanel = h('div.stack', {},
      wbGroup(t('meme.imageTitle'),
        h('div.grid2', {}, otherBtn, resetBtn)),
      h('p.wb-note', { text: t('meme.privacy') }));
    const exportPanel = h('div.stack', {},
      wbGroup(t('meme.format'), formatBox, qualityRow),
      wbGroup(t('meme.view'), guidesBox));
    const helpPanel = h('div.stack', {},
      h('p.wb-note', { text: t('meme.keys') }),
      h('p.wb-note', { text: t('meme.privacy') }));

    const wb = workbench({
      id: 'meme',
      sections: [
        { id: 'image', label: t('wb.sec.image'), icon: 'image', body: imagePanel },
        { id: 'texts', label: t('meme.texts'), icon: 'type', body: panel },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: exportPanel },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      actions: [addBtn, exportBtn],
      bar: [info, status],
      stage: h('div', { style: { position: 'absolute', inset: '0' } }, drop, fileInput, stage),
    });
    wb.onFit(() => layout());

    /* ------------------------------- wiring ------------------------------- */
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { load(fileInput.files?.[0]); fileInput.value = ''; });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, () => wb.el.classList.remove('is-drop'));
    target.addEventListener('drop', (e) => { e.preventDefault(); const file = e.dataTransfer?.files?.[0]; if (file) load(file); });
    // Paste works too: a screenshot in the clipboard is the usual meme source.
    const onPaste = (e) => {
      const item = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (file) { e.preventDefault(); load(file); }
    };
    document.addEventListener('paste', onPaste);
    root.addEventListener('sak:unmount', () => {
      document.removeEventListener('paste', onPaste);
      dropSource();
    });

    renderPanel();
    root.append(wb.el);
  },
};
