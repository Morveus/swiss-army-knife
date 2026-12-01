/* Interactive crop: drop a picture, draw a rectangle, aim at the pixel, export.

   The picture never leaves the tab and is never written down — only the
   settings (ratio, loupe zoom, JPEG quality) reach `localStorage`. What is
   decoded lives in an off-screen canvas at full resolution, and it is that
   canvas the export reads: the selection is expressed in the pixels of the
   original from end to end, so a crop asked for at 1024×768 comes out
   1024×768 whatever scale the screen happened to show.

   Three things are worth knowing about how this is built:

   - the geometry is not here. Every rectangle operation — drag, move, resize,
     ratio, keyboard nudge — is `js/lib/image-crop.js`, which knows nothing of
     the DOM and is tested under Node. This file converts pointer positions
     into image coordinates once, and paints what those functions answer;

   - the loupe reads the full-resolution canvas, not the displayed one. That
     is the whole point of a loupe: showing the preview magnified would show
     the same blur, bigger. Smoothing is off on the way out, so a pixel is a
     square with edges;

   - the orientation is baked in at decode time. `createImageBitmap` is asked
     for `from-image`, so a photo tagged "rotate 90°" is uprighted before the
     first rectangle is drawn — otherwise the crop would be taken from an
     image the user is not looking at. */

import { h, field, download, toast, segmented, bytes as fmtBytes } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  LIMITS, RATIOS, isRatio, ratioValue,
  clampRect, fullRect, fitScale, toImagePoint, rectFromPoints,
  moveRect, resizeRect, applyRatio, nudgeRect, hitTest, cursorFor, handlePoint,
  clampZoom, magnifierPlacement, magnifierView,
  outputFormat, outputMime, outputName,
} from '../lib/image-crop.js';
import { detectFormat, checkSize, MAX_DIMENSION, MAX_PIXELS, MAX_FILE, clampQuality } from '../lib/image-meta.js';

export default {
  id: 'image-crop',
  mount(root) {
    const { s, save } = store('tool.image-crop', { ratio: 'free', zoom: 10, quality: 92, grid: true });
    if (!isRatio(s.ratio)) s.ratio = 'free';
    s.zoom = clampZoom(s.zoom);
    s.quality = Math.min(100, Math.max(5, Number(s.quality) || 92));
    s.grid = s.grid !== false;

    /* -------------------------------- state ------------------------------- */
    let source = null;      // { canvas, width, height, name, size, format }
    let rect = null;        // the selection, in source pixels
    let scale = 1;          // displayed pixels per source pixel
    let drag = null;        // { mode, handle, origin, offset, ratio }
    let activeHandle = null;
    let pointer = null;     // last pointer position, in displayed pixels
    let objectUrl = null;

    const dpr = () => Math.min(3, Math.max(1, window.devicePixelRatio || 1));

    /* --------------------------------- DOM -------------------------------- */
    const fileInput = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });

    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'image' }),
      h('strong', { text: t('crop.dropTitle') }),
      h('span.wb-empty-hint', { text: t('crop.dropHint') }));

    const view = h('canvas', {
      tabindex: '0',
      'aria-label': t('crop.canvasLabel'),
      style: { display: 'block', touchAction: 'none', cursor: 'crosshair', borderRadius: 'var(--r-md)' },
    });
    const loupe = h('canvas', {
      style: {
        position: 'absolute', display: 'none', pointerEvents: 'none', imageRendering: 'pixelated',
        border: '2px solid var(--accent)', borderRadius: 'var(--r-md)', background: 'var(--surface-2)',
        boxShadow: '0 6px 20px hsl(0 0% 0% / .35)',
      },
    });
    const stage = h('div', {
      style: {
        position: 'relative', display: 'none', width: 'fit-content', maxWidth: '100%',
        background: 'var(--surface-2)', borderRadius: 'var(--r-md)',
        border: '1px solid var(--border-soft)', overflow: 'hidden',
      },
    }, view, loupe);

    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const info = h('div.row', { style: { flexWrap: 'wrap' } });

    const numberInput = (label, key) => {
      const input = h('input', {
        type: 'number', step: '1', min: '0', inputmode: 'numeric', value: '0',
        style: { width: '100%', fontFamily: 'var(--font-mono)' },
        oninput: () => {
          if (!source || !rect) return;
          const next = clampRect({ ...rect, [key]: Number(input.value) }, source);
          rect = next;
          paint();
          syncNumbers();
        },
      });
      return { input, node: field(label, input) };
    };
    const fx = numberInput(t('crop.x'), 'x');
    const fy = numberInput(t('crop.y'), 'y');
    const fw = numberInput(t('crop.width'), 'w');
    const fh = numberInput(t('crop.height'), 'h');

    const ratioBox = segmented(
      RATIOS.map((id) => ({ value: id, label: id === 'free' ? t('crop.ratio.free') : id })),
      s.ratio,
      (value) => {
        s.ratio = isRatio(value) ? value : 'free';
        save();
        if (source && rect) { rect = applyRatio(rect, s.ratio, source); paint(); syncNumbers(); }
      },
    );

    const zoomInput = h('input', {
      type: 'range', min: String(LIMITS.minZoom), max: String(LIMITS.maxZoom), step: '1', value: String(s.zoom),
      oninput: () => { s.zoom = clampZoom(zoomInput.value); save(); zoomChip.textContent = `×${num(s.zoom)}`; paintLoupe(); },
    });
    const zoomChip = h('span.chip.accent', { text: `×${num(s.zoom)}` });

    const gridInput = h('input', {
      type: 'checkbox', checked: s.grid,
      onchange: () => { s.grid = gridInput.checked; save(); paint(); },
    });
    const gridBox = h('label.switch', {}, gridInput, h('span.track', {}, h('span.thumb')), h('span', { text: t('crop.grid') }));

    const qualityInput = h('input', {
      type: 'range', min: '5', max: '100', step: '1', value: String(s.quality),
      oninput: () => { s.quality = Number(qualityInput.value); save(); qualityChip.textContent = `${num(s.quality)} %`; },
    });
    const qualityChip = h('span.chip', { text: `${num(s.quality)} %` });
    const qualityRow = h('div.stack.tight', { style: { display: 'none' } },
      field(t('crop.quality'), sliderRow(qualityInput, qualityChip)));

    function sliderRow(control, chip) {
      return h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center' } },
        h('div', { style: { flex: '1', minWidth: '0' } }, control), chip);
    }

    /* The opening selection is deliberately not the whole image: a rectangle
       that fills the frame leaves nowhere to start a new drag from, since a
       drag begun inside the rectangle moves it. Eight tenths, centred. */
    function defaultRect(src) {
      const full = fullRect(src);
      const r = clampRect({
        x: Math.round(full.w * 0.1), y: Math.round(full.h * 0.1),
        w: Math.round(full.w * 0.8), h: Math.round(full.h * 0.8),
      }, src);
      return s.ratio === 'free' ? r : applyRatio(r, s.ratio, src);
    }

    const exportBtn = h('button.btn.primary', { type: 'button', disabled: true, onclick: doExport },
      h('span', { icon: 'download' }), t('crop.export'));
    const resetBtn = h('button.btn', {
      type: 'button', disabled: true,
      onclick: () => { if (!source) return; rect = defaultRect(source); activeHandle = null; paint(); syncNumbers(); },
    }, h('span', { icon: 'refresh' }), t('crop.reset'));
    const otherBtn = h('button.btn', { type: 'button', onclick: () => fileInput.click() },
      h('span', { icon: 'image' }), t('crop.other'));

    const say = (text, kind = '') => status.replaceChildren(text ? h('span.chip', { class: kind, text }) : '');
    const chip = (text, kind = '') => h('span.chip', { class: kind, text });

    /* ------------------------------- loading ------------------------------ */

    const dropSource = () => {
      if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
      source = null; rect = null; drag = null; activeHandle = null; pointer = null;
    };

    /* Back to the drop zone. Called whenever a file is refused after the
       previous one was let go: leaving a stale canvas on screen with live
       buttons under it would offer an export of an image nobody chose. */
    function showEmpty() {
      dropSource();
      stage.style.display = 'none';
      loupe.style.display = 'none';
      drop.style.display = '';
      info.replaceChildren();
      for (const b of [exportBtn, resetBtn]) b.disabled = true;
    }

    /** Decodes without the network, and with the EXIF orientation applied. */
    async function decode(file) {
      if (typeof createImageBitmap === 'function') {
        try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* fall through */ }
      }
      return new Promise((resolve, reject) => {
        objectUrl = URL.createObjectURL(file);
        const img = new Image();
        // The CSS default is `from-image`, so the browser uprights it for us.
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('decode'));
        img.src = objectUrl;
      });
    }

    async function load(file) {
      if (!file) return;
      if (!/^image\//i.test(String(file.type || '')) && !/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || '')) {
        say(t('crop.err.type'), 'danger');
        return;
      }
      if (file.size > MAX_FILE) { say(t('crop.err.tooBig', { max: fmtBytes(MAX_FILE) }), 'danger'); return; }

      say(t('crop.loading'));
      dropSource();
      try {
        // The magic bytes, not the declared type: that is what decides whether
        // the export can honestly stay in JPEG.
        const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
        const format = detectFormat(head);

        const image = await decode(file);
        const width = image.width || image.naturalWidth || 0;
        const height = image.height || image.naturalHeight || 0;
        const guard = checkSize({ bytes: file.size, width, height });
        if (!guard.ok) {
          image.close?.();
          showEmpty();
          say(t('crop.err.guard', { max: num(MAX_DIMENSION), px: num(Math.round(MAX_PIXELS / 1e6)) }), 'danger');
          return;
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const g = canvas.getContext('2d', { willReadFrequently: false });
        if (!g) throw new Error('no-2d');
        g.drawImage(image, 0, 0);
        image.close?.();
        if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }

        source = { canvas, width, height, name: String(file.name || 'image'), size: file.size, format };
        rect = defaultRect(source);
        activeHandle = null;

        drop.style.display = 'none';
        stage.style.display = 'block';
        for (const b of [exportBtn, resetBtn]) b.disabled = false;
        qualityRow.style.display = outputFormat(source.format) === 'jpeg' ? '' : 'none';

        layout();
        syncNumbers();
        say('');
        view.focus();
      } catch {
        showEmpty();
        say(t('crop.err.decode'), 'danger');
      }
    }

    /* ------------------------------- drawing ------------------------------ */

    function layout() {
      if (!source) return;
      // The picture is fitted to the work area, whatever its size.
      const pad = 24;
      const width = Math.max(120, (wb.stage.clientWidth || 600) - pad);
      const height = Math.max(120, (wb.stage.clientHeight || 400) - pad);
      scale = fitScale(source.width, source.height, width, height);
      const cssW = Math.max(1, Math.round(source.width * scale));
      const cssH = Math.max(1, Math.round(source.height * scale));
      const k = dpr();
      view.width = Math.round(cssW * k);
      view.height = Math.round(cssH * k);
      view.style.width = `${cssW}px`;
      view.style.height = `${cssH}px`;
      paint();
    }

    const cssVar = (name, fallback) => (getComputedStyle(view).getPropertyValue(name).trim() || fallback);

    function paint() {
      if (!source) return;
      const g = view.getContext('2d');
      if (!g) return;
      const k = dpr();
      g.setTransform(k, 0, 0, k, 0, 0);
      const cssW = view.width / k;
      const cssH = view.height / k;
      g.clearRect(0, 0, cssW, cssH);
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(source.canvas, 0, 0, cssW, cssH);

      if (!rect) { paintLoupe(); return; }
      const x = rect.x * scale;
      const y = rect.y * scale;
      const w = rect.w * scale;
      const hgt = rect.h * scale;

      // Everything outside the selection, dimmed — drawn as four bands rather
      // than with a composite operation, so it costs nothing and reads the
      // same on every browser.
      g.fillStyle = 'hsl(0 0% 0% / .55)';
      g.fillRect(0, 0, cssW, y);
      g.fillRect(0, y + hgt, cssW, Math.max(0, cssH - y - hgt));
      g.fillRect(0, y, x, hgt);
      g.fillRect(x + w, y, Math.max(0, cssW - x - w), hgt);

      const accent = cssVar('--accent', '#4f9cf9');

      if (s.grid && w > 24 && hgt > 24) {
        g.strokeStyle = 'hsl(0 0% 100% / .35)';
        g.lineWidth = 1;
        g.beginPath();
        for (let i = 1; i < 3; i++) {
          g.moveTo(Math.round(x + (w * i) / 3) + 0.5, y);
          g.lineTo(Math.round(x + (w * i) / 3) + 0.5, y + hgt);
          g.moveTo(x, Math.round(y + (hgt * i) / 3) + 0.5);
          g.lineTo(x + w, Math.round(y + (hgt * i) / 3) + 0.5);
        }
        g.stroke();
      }

      g.strokeStyle = accent;
      g.lineWidth = 2;
      g.strokeRect(x + 1, y + 1, Math.max(0, w - 2), Math.max(0, hgt - 2));

      const side = 9;
      for (const key of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
        const p = handlePoint(rect, key);
        const cx = p.x * scale;
        const cy = p.y * scale;
        g.fillStyle = key === activeHandle ? accent : '#ffffff';
        g.strokeStyle = key === activeHandle ? '#ffffff' : accent;
        g.lineWidth = 2;
        g.fillRect(cx - side / 2, cy - side / 2, side, side);
        g.strokeRect(cx - side / 2, cy - side / 2, side, side);
      }
      paintLoupe();
    }

    function paintLoupe() {
      if (!source || !pointer) { loupe.style.display = 'none'; return; }
      const k = dpr();
      const side = LIMITS.loupeSide;
      if (loupe.width !== Math.round(side * k)) {
        loupe.width = Math.round(side * k);
        loupe.height = Math.round(side * k);
        loupe.style.width = `${side}px`;
        loupe.style.height = `${side}px`;
      }
      const g = loupe.getContext('2d');
      if (!g) return;
      const point = toImagePoint(pointer, scale, source);
      const v = magnifierView({
        x: point.x, y: point.y, imageWidth: source.width, imageHeight: source.height, zoom: s.zoom, size: side,
      });

      g.setTransform(k, 0, 0, k, 0, 0);
      g.clearRect(0, 0, side, side);
      g.fillStyle = cssVar('--surface-2', '#222');
      g.fillRect(0, 0, side, side);
      if (!v.empty) {
        // The magnified pixels come from the full-resolution canvas, and they
        // are drawn as squares: smoothing here would defeat the whole point.
        g.imageSmoothingEnabled = false;
        g.drawImage(source.canvas, v.sx, v.sy, v.sw, v.sh, v.dx, v.dy, v.dw, v.dh);
        g.imageSmoothingEnabled = true;
      }

      const mid = side / 2;
      g.strokeStyle = 'hsl(0 0% 0% / .6)';
      g.lineWidth = 3;
      crosshair(g, mid, side, s.zoom);
      g.strokeStyle = cssVar('--accent', '#4f9cf9');
      g.lineWidth = 1;
      crosshair(g, mid, side, s.zoom);

      const place = magnifierPlacement({
        x: pointer.x, y: pointer.y,
        frameWidth: view.width / k, frameHeight: view.height / k, size: side,
      });
      loupe.style.left = `${place.x}px`;
      loupe.style.top = `${place.y}px`;
      loupe.style.display = 'block';
    }

    function crosshair(g, mid, side, zoom) {
      const cell = Math.max(2, zoom);
      g.beginPath();
      g.moveTo(0, mid); g.lineTo(mid - cell, mid);
      g.moveTo(mid + cell, mid); g.lineTo(side, mid);
      g.moveTo(mid, 0); g.lineTo(mid, mid - cell);
      g.moveTo(mid, mid + cell); g.lineTo(mid, side);
      g.stroke();
      g.strokeRect(mid - cell / 2, mid - cell / 2, cell, cell);
    }

    function syncNumbers() {
      if (!source || !rect) return;
      fx.input.value = String(rect.x);
      fy.input.value = String(rect.y);
      fw.input.value = String(rect.w);
      fh.input.value = String(rect.h);
      fx.input.max = String(Math.max(0, source.width - rect.w));
      fy.input.max = String(Math.max(0, source.height - rect.h));
      fw.input.max = String(source.width);
      fh.input.max = String(source.height);

      const ratio = rect.h > 0 ? rect.w / rect.h : 0;
      info.replaceChildren(
        chip(t('crop.source', { w: num(source.width), h: num(source.height) })),
        chip(t('crop.selection', { w: num(rect.w), h: num(rect.h) }), 'accent'),
        chip(t('crop.at', { x: num(rect.x), y: num(rect.y) })),
        chip(t('crop.ratioIs', { r: ratio.toFixed(3) })),
        chip(t('crop.out', { fmt: outputFormat(source.format).toUpperCase() })),
        chip(fmtBytes(source.size)),
      );
    }

    /* ------------------------------- pointing ----------------------------- */

    const localPoint = (e) => {
      const box = view.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };

    /* Shift holds the shape: an explicit ratio wins, otherwise the rectangle's
       own ratio at the moment the drag started is what gets locked. */
    const dragRatio = (e) => {
      if (s.ratio !== 'free') return ratioValue(s.ratio);
      if (!e.shiftKey || !rect || rect.h <= 0) return 0;
      return rect.w / rect.h;
    };

    view.addEventListener('pointerdown', (e) => {
      if (!source || e.button !== 0) return;
      view.focus();
      view.setPointerCapture?.(e.pointerId);
      pointer = localPoint(e);
      const point = toImagePoint(pointer, scale, source);
      const hit = rect ? hitTest(rect, point, LIMITS.grabRadius / Math.max(scale, 0.001)) : null;

      if (hit && hit !== 'inside') {
        activeHandle = hit;
        drag = { mode: 'resize', handle: hit, ratio: dragRatio(e) };
      } else if (hit === 'inside') {
        activeHandle = null;
        drag = { mode: 'move', origin: point, start: { ...rect } };
      } else {
        activeHandle = 'se';
        drag = { mode: 'draw', origin: point, ratio: dragRatio(e) };
        rect = rectFromPoints(point, point, source, drag.ratio);
      }
      paint();
      syncNumbers();
    });

    view.addEventListener('pointermove', (e) => {
      if (!source) return;
      pointer = localPoint(e);
      const point = toImagePoint(pointer, scale, source);

      if (drag) {
        const lock = s.ratio !== 'free' ? ratioValue(s.ratio) : (e.shiftKey ? drag.ratio : 0);
        if (drag.mode === 'draw') {
          rect = rectFromPoints(drag.origin, point, source, lock);
          activeHandle = `${point.y < drag.origin.y ? 'n' : 's'}${point.x < drag.origin.x ? 'w' : 'e'}`;
        } else if (drag.mode === 'resize') {
          rect = resizeRect(rect, drag.handle, point, source, lock);
        } else {
          rect = moveRect(drag.start, point.x - drag.origin.x, point.y - drag.origin.y, source);
        }
        paint();
        syncNumbers();
        return;
      }

      view.style.cursor = rect
        ? cursorFor(hitTest(rect, point, LIMITS.grabRadius / Math.max(scale, 0.001)))
        : 'crosshair';
      paintLoupe();
    });

    const endDrag = (e) => {
      if (!drag) return;
      drag = null;
      view.releasePointerCapture?.(e.pointerId);
      paint();
      syncNumbers();
    };
    view.addEventListener('pointerup', endDrag);
    view.addEventListener('pointercancel', endDrag);
    view.addEventListener('pointerleave', () => {
      if (drag) return;
      pointer = null;
      loupe.style.display = 'none';
    });

    view.addEventListener('keydown', (e) => {
      if (!source || !rect) return;
      const step = e.shiftKey ? 10 : 1;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[e.key]) {
        e.preventDefault();
        const [dx, dy] = moves[e.key];
        // Alt turns the arrows onto the active handle rather than the whole
        // rectangle: one pixel of the original per press, either way.
        const handle = e.altKey ? (activeHandle || 'se') : null;
        rect = nudgeRect(rect, handle, dx, dy, source, s.ratio === 'free' ? 0 : ratioValue(s.ratio));
        paint();
        syncNumbers();
      } else if (e.key === '[' || e.key === ']') {
        // Cycling the active handle deserves a key of its own. Not Tab: taking
        // Tab away from a canvas is taking keyboard navigation away from it.
        e.preventDefault();
        const order = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
        const at = order.indexOf(activeHandle);
        const step = e.key === ']' ? 1 : order.length - 1;
        activeHandle = at < 0 ? 'nw' : order[(at + step) % order.length];
        paint();
      } else if (e.key === 'Escape') {
        activeHandle = null;
        paint();
      }
    });

    /* -------------------------------- export ------------------------------ */

    async function doExport() {
      if (!source || !rect) return;
      const r = clampRect(rect, source);
      const format = outputFormat(source.format);
      const canvas = document.createElement('canvas');
      canvas.width = r.w;
      canvas.height = r.h;
      const g = canvas.getContext('2d');
      if (!g) { say(t('crop.err.decode'), 'danger'); return; }
      g.drawImage(source.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);

      const mime = outputMime(format);
      const quality = format === 'jpeg' ? clampQuality(s.quality) : undefined;
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
      if (!blob) { say(t('crop.err.encode'), 'danger'); return; }
      download(outputName(source.name, format), blob, mime);
      toast(t('crop.exported', { w: num(r.w), h: num(r.h) }));
    }

    /* ------------------------------- wiring ------------------------------- */

    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { load(fileInput.files?.[0]); fileInput.value = ''; });

    /* -------------------------------- layout ------------------------------ */
    const wb = workbench({
      id: 'image-crop',
      sections: [
        { id: 'selection', label: t('crop.secSelection'), icon: 'scissors', body: h('div.stack', {},
          wbGroup(null, field(t('crop.ratio'), ratioBox)),
          wbGroup(null,
            h('div.grid2', {}, fx.node, fy.node),
            h('div.grid2', {}, fw.node, fh.node))) },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          field(t('crop.zoom'), sliderRow(zoomInput, zoomChip)),
          gridBox,
          qualityRow) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('crop.keys') }),
          h('p.wb-note', { text: t('crop.privacy') })) },
      ],
      actions: [otherBtn, resetBtn, exportBtn],
      bar: [info, status],
      stage: h('div', { style: { position: 'absolute', inset: '0' } },
        drop, fileInput,
        h('div', { style: { position: 'absolute', inset: '0', display: 'grid', placeItems: 'center', padding: '12px', pointerEvents: 'none' } },
          h('div', { style: { pointerEvents: 'auto' } }, stage))),
    });
    wb.onFit(() => layout());

    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, () => wb.el.classList.remove('is-drop'));
    target.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file) load(file);
    });

    root.addEventListener('sak:unmount', () => { dropSource(); });
    root.append(wb.el);
  },
};
