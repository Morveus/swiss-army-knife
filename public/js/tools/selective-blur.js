/* Selective blur: paste or drop a picture, paint with a highlighter what must
   stay sharp, and export the picture blurred everywhere else, with soft
   edges, at its own resolution.

   The page is a workbench: a toolbar on the left, the picture on the right,
   centred in the room left, which it fills. One finger, a pen or the mouse
   paints; two fingers move and pinch the picture; the wheel zooms.

   How the result is built, and why the preview cannot lie:

   - the highlighter paints a mask (`maskCanvas`), at most 4 megapixels;
     strokes are kept as vectors, so an undo replays them;
   - the blur is computed on a reduced copy of the original (a blurred
     picture has no detail left to lose), in a worker, then enlarged back;
   - the mask is feathered the same way, in the same worker;
   - `result` is the original drawn over its blurred copy through the
     feathered mask, at the full resolution of the original. The preview
     draws `result` scaled to the screen, the export encodes `result`
     itself: both read the very same pixels.

   The picture is kept in IndexedDB with the strokes (`js/blob-store.js`), so
   a reload resumes the work; the settings go to `localStorage`. Nothing ever
   leaves the tab. Every computation is `js/lib/selective-blur.js`, tested
   under Node, gestures included. */

import { h, download, toast, bytes as fmtBytes } from '../ui.js';
import { workbench } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { scriptURL } from '../trusted.js';
import { blobGet, blobSet, blobDelete, blobDraft } from '../blob-store.js';
import {
  BRUSHES, LIMITS, clampStrength, clampFeather, clampBrush,
  blurSigma, featherSigma, maskScale, blurScale, scaledSize, blurRGBA, featherMask,
  fitView, zoomLimits, toImage, zoomAt, pinchView, panView, clampView,
  addPoint, normalizeOps, liveOps, hasPaint, emptyHistory, commit, undo, redo,
  createGestures, exportFormat,
} from '../lib/selective-blur.js';
import { detectFormat, checkSize, resampleSteps, outputName, MIME, MAX_DIMENSION, MAX_PIXELS, MAX_FILE } from '../lib/image-meta.js';

const DRAFT_IMAGE = 'tool.selective-blur.image';
const DRAFT_OPS = 'tool.selective-blur.ops';
const INK = 'hsl(52 100% 50%)';        // the highlighter's yellow, on the mask

export default {
  id: 'selective-blur',
  mount(root) {
    const { s, save } = store('tool.selective-blur', {
      tool: 'paint', brush: 2, strength: LIMITS.strength.def, feather: LIMITS.feather.def, preview: false,
    });
    s.tool = s.tool === 'erase' ? 'erase' : 'paint';
    s.brush = clampBrush(s.brush);
    s.strength = clampStrength(s.strength);
    s.feather = clampFeather(s.feather);
    s.preview = s.preview === true;

    // The workbench wants the width of the page, not the reading column.
    root.closest('.view')?.classList.add('wide');

    /* -------------------------------- state ------------------------------- */
    let source = null;      // { canvas, width, height, name, format }
    let mask = null;        // { canvas, scale }
    let soft = null;        // the feathered mask, same size as `mask`
    let blurSmall = null;   // the reduced blurred copy
    let result = null;      // the full-resolution result
    let layer = null;       // scratch canvas: the sharp original cut by the mask
    let history = emptyHistory();
    let stroke = null;      // the stroke being drawn
    let view = { zoom: 1, x: 0, y: 0 };
    let limits = { min: 0.1, max: 16 };
    let fitted = true;      // the view still is the automatic fit
    let hover = null;       // { x, y } in viewport pixels, for the brush ring
    let spaceHeld = false;
    let disposed = false;
    let loadSerial = 0;
    const gestures = createGestures();
    let pinchStart = null;

    // Asynchronous computations: one in flight per kind, the latest request wins.
    const jobs = {
      image: { want: 0, done: 0, busy: false },
      mask: { want: 0, done: 0, busy: false },
    };
    let waiters = [];

    const dpr = () => Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const canvasOf = (w, hh) => { const c = document.createElement('canvas'); c.width = w; c.height = hh; return c; };

    /* --------------------------------- DOM -------------------------------- */
    const fileInput = h('input', { type: 'file', accept: 'image/*', hidden: true });

    const label = (text) => h('span.sb-label', { text });
    // The visible label drops the shortcut, which stays in the tooltip.
    const button = (icon, text, onclick, { short, ...extra } = {}) => h('button.btn.sb-btn', {
      type: 'button', icon, title: text, 'aria-label': text, onclick, ...extra,
    }, label(short || text.replace(/\s*\([^)]*\)$/, '')));

    const chooseBtn = button('image', t('sblur.choose'), () => fileInput.click(), { short: t('sblur.open') });
    const pasteBtn = button('clipboard', t('sblur.paste'), () => readClipboard());

    const paintBtn = button('pen', t('sblur.highlighter'), () => pickTool('paint'));
    const eraseBtn = button('eraser', t('sblur.eraser'), () => pickTool('erase'));

    const dotSize = (i) => Math.max(4, Math.round(4 + i * 4));
    const dot = (i) => h('span.sb-dot', { style: { width: `${dotSize(i)}px`, height: `${dotSize(i)}px` } });
    // Two rows of the same thicknesses: in the rail on a wide screen, in the
    // settings panel on a phone, where the rail keeps a single button.
    const makeSizes = () => BRUSHES.map((px, i) => h('button.btn.sb-size', {
      type: 'button', title: t('sblur.size', { n: num(px) }), 'aria-label': t('sblur.size', { n: num(px) }),
      onclick: () => pickBrush(i),
    }, dot(i)));
    const sizeBtns = makeSizes();
    const popSizes = makeSizes();
    const sizeBtn = h('button.btn.sb-btn.sb-size-current.sb-compact-only', {
      type: 'button', title: t('sblur.groupSize'), 'aria-label': t('sblur.groupSize'), 'aria-expanded': 'false',
      onclick: () => togglePop(),
    }, dot(s.brush));

    const undoBtn = button('undo', t('sblur.undo'), () => doUndo());
    const redoBtn = button('redo', t('sblur.redo'), () => doRedo());
    const clearBtn = button('trash', t('sblur.clear'), () => doClear());

    const slider = (key, min, max, text, onchange) => {
      const value = h('span.chip.sb-value', { text: num(s[key]) });
      const input = h('input', {
        type: 'range', min: String(min), max: String(max), step: '1', value: String(s[key]), 'aria-label': text,
        oninput: () => { s[key] = Number(input.value); value.textContent = num(s[key]); save(); onchange(); },
      });
      return { input, node: h('label.sb-slider', {}, h('span.sb-slider-head', {}, h('span', { text }), value), input) };
    };
    const strength = slider('strength', LIMITS.strength.min, LIMITS.strength.max, t('sblur.strength'), () => requestBlur());
    const feather = slider('feather', LIMITS.feather.min, LIMITS.feather.max, t('sblur.feather'), () => requestSoft());

    const previewInput = h('input', { type: 'checkbox', checked: s.preview, onchange: () => setPreview(previewInput.checked) });
    const previewBox = h('label.switch.sb-switch', { title: t('sblur.preview') },
      previewInput, h('span.track', {}, h('span.thumb')), h('span', { text: t('sblur.preview') }));
    const previewBtn = button('eye', t('sblur.preview'), () => setPreview(!s.preview), { class: 'sb-compact-only' });

    const settingsBtn = button('settings', t('sblur.settings'), () => togglePop(), { class: 'sb-compact-only', 'aria-expanded': 'false' });
    const blurPanel = h('div.sb-blurpanel', { id: 'sb-blurpanel' },
      h('div.sb-pop-sizes.sb-compact-only', { role: 'group', 'aria-label': t('sblur.groupSize') }, ...popSizes),
      strength.node, feather.node, previewBox);

    const zoomOutBtn = button('minus', t('sblur.zoomOut'), () => zoomBy(1 / 1.4), { 'data-zoom': '' });
    const fitBtn = button('fit', t('sblur.fit'), () => refit());
    const zoomInBtn = button('plus', t('sblur.zoomIn'), () => zoomBy(1.4), { 'data-zoom': '' });
    const zoomChip = h('span.chip.sb-zoom', { text: '100 %' });

    const exportBtn = h('button.btn.primary.sb-btn.sb-export', {
      type: 'button', icon: 'download', title: t('sblur.export'), 'aria-label': t('sblur.export'), onclick: () => doExport(),
    }, label(t('sblur.exportShort')));

    const group = (title, kind, ...items) => h(`div.sb-group.sb-${kind}`, { role: 'group', 'aria-label': title },
      h('div.sb-group-title', { text: title }), h('div.sb-group-body', {}, ...items));

    const rail = h('div.sb-rail', { role: 'toolbar', 'aria-orientation': 'vertical', 'aria-label': t('sblur.toolbar') },
      group(t('sblur.groupImage'), 'pair', chooseBtn, pasteBtn),
      group(t('sblur.groupTool'), 'tools', paintBtn, eraseBtn),
      group(t('sblur.groupSize'), 'thickness', sizeBtn, h('div.sb-sizes', {}, ...sizeBtns)),
      group(t('sblur.groupMask'), 'icons', undoBtn, redoBtn, clearBtn),
      group(t('sblur.groupBlur'), 'blur', settingsBtn, previewBtn, blurPanel),
      group(t('sblur.groupView'), 'icons', zoomOutBtn, fitBtn, zoomInBtn, zoomChip),
      h('div.sb-group.sb-group-help', {}, h('div.sb-group-title', { text: t('wb.sec.help') }), h('p.wb-note.sb-help', { text: t('sblur.help') })));

    const view$ = h('canvas.sb-canvas', { tabindex: '0', 'aria-label': t('sblur.canvasLabel') });
    const busyChip = h('span.chip.sb-busy', { text: t('sblur.computing'), hidden: true });
    const status = h('div.sb-status', { role: 'status', 'aria-live': 'polite' });
    const empty = h('div.sb-empty', {},
      h('span', { icon: 'image', class: 'sb-empty-icon' }),
      h('strong', { text: t('sblur.dropTitle') }),
      h('span.sb-empty-hint', { text: t('sblur.dropHint') }),
      h('div.row.sb-empty-actions', {},
        h('button.btn.primary', { type: 'button', icon: 'image', onclick: () => fileInput.click() }, t('sblur.choose')),
        h('button.btn', { type: 'button', icon: 'clipboard', onclick: () => readClipboard() }, t('sblur.paste'))),
      h('span.sb-empty-hint', { text: t('sblur.privacy') }));
    const stage = h('div.sb-stage', {}, view$, empty, h('div.sb-overlay', {}, busyChip, status), fileInput);
    // The common workbench (js/workbench.js) holds the toolbar and the picture;
    // on a narrow screen the toolbar stays on the left as a column of icons.
    const wb = workbench({
      id: 'selective-blur',
      sections: [{ id: 'tools', label: t('sblur.toolbar'), icon: 'pen', body: rail }],
      actions: exportBtn,
      stage,
      compact: 'side',
    });
    const app = wb.el;
    app.classList.add('sb-app');
    app.setAttribute('aria-busy', 'false');
    root.append(app);

    /* ------------------------------ messages ------------------------------ */
    let statusTimer = null;
    const say = (text, kind = '', keep = false) => {
      clearTimeout(statusTimer);
      status.replaceChildren(text ? h('span.chip', { class: kind, text }) : '');
      if (text && !keep) statusTimer = setTimeout(() => status.replaceChildren(), 4000);
    };

    /* ------------------------------ controls ------------------------------ */
    function sync() {
      const has = !!source;
      for (const b of [paintBtn, eraseBtn, clearBtn, zoomInBtn, zoomOutBtn, fitBtn, exportBtn, previewBtn, sizeBtn, ...sizeBtns, ...popSizes]) b.disabled = !has;
      undoBtn.disabled = !has || !history.ops.length;
      redoBtn.disabled = !has || !history.redo.length;
      clearBtn.disabled = !has || !liveOps(history.ops).length;
      paintBtn.setAttribute('aria-pressed', String(s.tool === 'paint'));
      eraseBtn.setAttribute('aria-pressed', String(s.tool === 'erase'));
      for (const list of [sizeBtns, popSizes]) list.forEach((b, i) => b.setAttribute('aria-pressed', String(i === s.brush)));
      sizeBtn.replaceChildren(dot(s.brush));
      previewBtn.setAttribute('aria-pressed', String(s.preview));
      previewInput.checked = s.preview;
      zoomChip.textContent = `${num(Math.round(view.zoom * 100))} %`;
      empty.hidden = has;
      app.dataset.tool = s.tool;
      const busy = jobs.image.busy || jobs.mask.busy || jobs.image.want !== jobs.image.done || jobs.mask.want !== jobs.mask.done;
      busyChip.hidden = !(has && busy);
      app.setAttribute('aria-busy', String(has && busy));
    }
    function pickTool(tool) { s.tool = tool; save(); sync(); }
    function pickBrush(i) { s.brush = clampBrush(i); save(); sync(); paint(); }
    function setPreview(on) { s.preview = !!on; save(); sync(); paint(); }
    function togglePop(force) {
      const open = force ?? !app.classList.contains('pop-open');
      app.classList.toggle('pop-open', open);
      settingsBtn.setAttribute('aria-expanded', String(open));
      sizeBtn.setAttribute('aria-expanded', String(open));
    }

    /* ------------------------------- loading ------------------------------ */
    async function decode(file) {
      if (typeof createImageBitmap === 'function') {
        try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* fall back */ }
      }
      const url = URL.createObjectURL(file);
      try {
        return await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('decode'));
          img.src = url;
        });
      } finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
    }

    async function load(file, { ops = null, restored = false } = {}) {
      if (!file || disposed) return;
      if (!/^image\//i.test(String(file.type || '')) && !/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || '')) {
        say(t('sblur.err.type'), 'danger'); return;
      }
      if (file.size > MAX_FILE) { say(t('sblur.err.tooBig', { max: fmtBytes(MAX_FILE) }), 'danger'); return; }
      const serial = ++loadSerial;
      say(t('sblur.loading'), '', true);
      try {
        const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
        const image = await decode(file);
        if (disposed || serial !== loadSerial) { image.close?.(); return; }
        const width = image.width || image.naturalWidth || 0;
        const height = image.height || image.naturalHeight || 0;
        // Three canvases at full resolution (original, result, scratch): the
        // ceiling is lower than the generic one.
        const ceiling = Math.min(MAX_PIXELS, LIMITS.maxPixels);
        if (!checkSize({ bytes: file.size, width, height }).ok || width * height > ceiling) {
          image.close?.();
          say(t('sblur.err.guard', { max: num(MAX_DIMENSION), px: num(Math.round(ceiling / 1e6)) }), 'danger');
          return;
        }
        const canvas = canvasOf(width, height);
        const g = canvas.getContext('2d');
        if (!g) throw new Error('no-2d');
        g.drawImage(image, 0, 0);
        image.close?.();

        stroke = null; gestures.reset();
        source = { canvas, width, height, name: String(file.name || 'image'), format: detectFormat(head) };
        const ms = maskScale(width, height);
        const ms$ = scaledSize(width, height, ms);
        mask = { canvas: canvasOf(ms$.width, ms$.height), scale: ms };
        soft = canvasOf(ms$.width, ms$.height);
        result = canvasOf(width, height);
        layer = canvasOf(width, height);
        if (!result.getContext('2d') || !layer.getContext('2d') || !mask.canvas.getContext('2d')) throw new Error('no-2d');
        blurSmall = null;
        history = { ops: normalizeOps(ops, source), redo: [] };
        redrawMask();
        fitted = true;
        layoutCanvas();
        requestBlur();
        requestSoft();
        sync();
        say(restored ? t('sblur.restored') : t('sblur.loaded', { w: num(width), h: num(height) }));
        view$.focus({ preventScroll: true });
        if (!restored) {
          await blobSet(DRAFT_IMAGE, file instanceof File ? file : new File([file], source.name, { type: file.type || 'image/png' }));
          await blobDelete(DRAFT_OPS);
        }
      } catch {
        if (serial === loadSerial) say(t('sblur.err.decode'), 'danger');
      }
    }

    async function readClipboard() {
      try {
        if (!navigator.clipboard?.read) throw new Error('clipboard');
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const type = item.types.find((x) => x.startsWith('image/'));
          if (type) {
            const blob = await item.getType(type);
            await load(new File([blob], `image.${type.split('/')[1] || 'png'}`, { type }));
            return;
          }
        }
        say(t('sblur.err.noImage'), 'danger');
      } catch { say(t('sblur.err.clipboard'), 'danger'); }
    }

    /* A picture pasted anywhere on the page is taken at once: no button to
       press first, no field to focus. A text field keeps its own paste. */
    const onPaste = (e) => {
      const target = e.target;
      if (target?.closest?.('input[type="text"], input[type="search"], textarea, [contenteditable="true"]')) return;
      const item = [...(e.clipboardData?.items || [])].find((it) => it.kind === 'file' && it.type.startsWith('image/'));
      const file = item?.getAsFile() || [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
      if (file) { e.preventDefault(); load(file); }
    };

    /* -------------------------------- mask -------------------------------- */
    function strokePath(g, op, from = 0) {
      const p = op.points;
      g.lineWidth = op.size;
      if (p.length === 2 || (from === 0 && p.length === 4 && p[0] === p[2] && p[1] === p[3])) {
        g.beginPath(); g.arc(p[0], p[1], op.size / 2, 0, Math.PI * 2); g.fill();
        return;
      }
      g.beginPath();
      const start = Math.max(0, from - 2);
      g.moveTo(p[start], p[start + 1]);
      for (let i = start + 2; i + 1 < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
      g.stroke();
    }
    function maskContext(op) {
      const g = mask.canvas.getContext('2d');
      g.setTransform(mask.scale, 0, 0, mask.scale, 0, 0);
      g.lineCap = 'round'; g.lineJoin = 'round';
      g.strokeStyle = INK; g.fillStyle = INK;
      g.globalCompositeOperation = op.mode === 'erase' ? 'destination-out' : 'source-over';
      return g;
    }
    function redrawMask() {
      if (!mask) return;
      const g = mask.canvas.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'source-over';
      g.clearRect(0, 0, mask.canvas.width, mask.canvas.height);
      for (const op of liveOps(history.ops)) strokePath(maskContext(op), op);
      if (stroke) strokePath(maskContext(stroke), stroke);
    }

    /* ------------------------------ computing ----------------------------- */
    let worker = null;
    let workerFailed = false;
    let jobId = 0;
    const pending = new Map();
    function getWorker() {
      if (worker || workerFailed || typeof Worker !== 'function') return worker;
      try {
        worker = new Worker(scriptURL('/js/workers/selective-blur-worker.js'), { type: 'module' });
        worker.onmessage = (e) => {
          const job = pending.get(e.data?.id);
          if (!job) return;
          pending.delete(e.data.id);
          if (e.data.kind === 'error') job.reject(new Error('worker'));
          else job.resolve(new Uint8ClampedArray(e.data.buffer));
        };
        worker.onerror = () => {
          workerFailed = true;
          for (const job of pending.values()) job.retry();
          pending.clear();
          worker?.terminate(); worker = null;
        };
      } catch { workerFailed = true; worker = null; }
      return worker;
    }
    // In the worker when there is one, here otherwise: the same functions.
    function compute(kind, width, height, sigma, pixels) {
      const inline = () => (kind === 'mask' ? featherMask(pixels, width, height, sigma) : blurRGBA(pixels, width, height, sigma));
      const w = getWorker();
      if (!w) return Promise.resolve(inline());
      return new Promise((resolve, reject) => {
        const id = ++jobId;
        const copy = pixels.slice();
        pending.set(id, { resolve, reject, retry: () => { try { resolve(inline()); } catch (err) { reject(err); } } });
        w.postMessage({ kind, id, width, height, sigma, buffer: copy.buffer }, [copy.buffer]);
      });
    }

    function downscaled(canvas, width, height) {
      let current = canvas;
      for (const step of resampleSteps(canvas.width, canvas.height, width, height)) {
        const next = canvasOf(step.width, step.height);
        const g = next.getContext('2d');
        g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
        g.drawImage(current, 0, 0, step.width, step.height);
        current = next;
      }
      return current;
    }

    function requestBlur() { if (source) { jobs.image.want++; run('image'); } }
    function requestSoft() { if (source) { jobs.mask.want++; run('mask'); } }

    async function run(kind) {
      const job = jobs[kind];
      if (job.busy || !source) { sync(); return; }
      job.busy = true; sync();
      const target = job.want;
      const src = source;
      try {
        if (kind === 'image') {
          const sigma = blurSigma(s.strength, src.width, src.height);
          const scale = blurScale(src.width, src.height, sigma);
          const size = scaledSize(src.width, src.height, scale);
          const small = scale < 1 ? downscaled(src.canvas, size.width, size.height) : src.canvas;
          const data = small.getContext('2d').getImageData(0, 0, size.width, size.height);
          const out = await compute('image', size.width, size.height, sigma * (size.width / src.width), data.data);
          if (src !== source) return;
          const c = canvasOf(size.width, size.height);
          c.getContext('2d').putImageData(new ImageData(out, size.width, size.height), 0, 0);
          blurSmall = c;
        } else {
          const sigma = featherSigma(s.feather, src.width, src.height) * mask.scale;
          const { width, height } = mask.canvas;
          const g = soft.getContext('2d');
          if (sigma < 0.3) {
            g.globalCompositeOperation = 'copy';
            g.drawImage(mask.canvas, 0, 0);
            g.globalCompositeOperation = 'source-over';
          } else {
            const data = mask.canvas.getContext('2d').getImageData(0, 0, width, height);
            const out = await compute('mask', width, height, sigma, data.data);
            if (src !== source) return;
            g.putImageData(new ImageData(out, width, height), 0, 0);
          }
        }
        job.done = target;
      } catch {
        if (src === source) { job.done = target; say(t('sblur.err.compute'), 'danger'); }
      } finally {
        job.busy = false;
        if (source && !disposed) {
          if (job.want !== job.done) run(kind);
          else if (ready()) { composite(); flushWaiters(); }
        }
        sync();
      }
    }

    // The result, at the resolution of the original: blurred copy, then the
    // sharp original cut out by the feathered mask on top.
    function composite() {
      if (!source || !blurSmall) return;
      const { width, height } = source;
      const lg = layer.getContext('2d');
      lg.globalCompositeOperation = 'copy';
      lg.drawImage(source.canvas, 0, 0);
      lg.globalCompositeOperation = 'destination-in';
      lg.imageSmoothingEnabled = true; lg.imageSmoothingQuality = 'high';
      lg.drawImage(soft, 0, 0, width, height);
      lg.globalCompositeOperation = 'source-over';
      const g = result.getContext('2d');
      g.globalCompositeOperation = 'copy';
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(blurSmall, 0, 0, width, height);
      g.globalCompositeOperation = 'source-over';
      g.drawImage(layer, 0, 0);
      paint();
    }
    const ready = () => !!source && !!blurSmall && !jobs.image.busy && !jobs.mask.busy
      && jobs.image.done === jobs.image.want && jobs.mask.done === jobs.mask.want;
    function whenReady() { return ready() ? Promise.resolve() : new Promise((resolve) => waiters.push(resolve)); }
    function flushWaiters() { const list = waiters; waiters = []; for (const fn of list) fn(); }

    /* ------------------------------- drawing ------------------------------ */
    function layoutCanvas() {
      const vw = Math.max(1, stage.clientWidth);
      const vh = Math.max(1, stage.clientHeight);
      const k = dpr();
      view$.width = Math.round(vw * k);
      view$.height = Math.round(vh * k);
      view$.style.width = `${vw}px`;
      view$.style.height = `${vh}px`;
      if (source) {
        const fit = fitView(source.width, source.height, vw, vh);
        limits = zoomLimits(fit.zoom);
        view = fitted ? fit : clampView(view, source.width, source.height, vw, vh);
      }
      paint();
    }
    const vp = () => ({ w: view$.width / dpr(), h: view$.height / dpr() });
    function setView(next) {
      const { w, h: hh } = vp();
      view = clampView(next, source.width, source.height, w, hh);
      fitted = false;
      sync(); paint();
    }
    function refit() { if (!source) return; fitted = true; layoutCanvas(); sync(); }
    function zoomBy(factor, px, py) {
      if (!source) return;
      const { w, h: hh } = vp();
      setView(zoomAt(view, view.zoom * factor, px ?? w / 2, py ?? hh / 2, limits));
    }

    const cssVar = (name, fallback) => getComputedStyle(app).getPropertyValue(name).trim() || fallback;
    let frame = 0;
    function paint() {
      if (frame || disposed) return;
      frame = requestAnimationFrame(() => { frame = 0; paintNow(); });
    }
    function paintNow() {
      const g = view$.getContext('2d');
      if (!g) return;
      const k = dpr();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, view$.width, view$.height);
      if (!source) return;
      g.setTransform(k * view.zoom, 0, 0, k * view.zoom, k * view.x, k * view.y);
      const smooth = view.zoom < 3;
      g.imageSmoothingEnabled = smooth; g.imageSmoothingQuality = 'high';
      const showResult = s.preview && blurSmall && ready();
      g.drawImage(showResult ? result : source.canvas, 0, 0);
      if (!s.preview || stroke) {
        g.globalAlpha = s.preview ? 0.35 : 0.45;
        g.imageSmoothingEnabled = true;
        g.drawImage(mask.canvas, 0, 0, source.width, source.height);
        g.globalAlpha = 1;
      }
      g.setTransform(k, 0, 0, k, 0, 0);
      g.strokeStyle = cssVar('--border', 'gray');
      g.lineWidth = 1;
      g.strokeRect(Math.round(view.x) - 0.5, Math.round(view.y) - 0.5, Math.round(source.width * view.zoom) + 1, Math.round(source.height * view.zoom) + 1);
      if (hover && !pinchStart) {
        const r = BRUSHES[s.brush] / 2;
        g.beginPath(); g.arc(hover.x, hover.y, r, 0, Math.PI * 2);
        g.lineWidth = 3; g.strokeStyle = 'hsl(0 0% 0% / .55)'; g.stroke();
        g.lineWidth = 1.5; g.strokeStyle = s.tool === 'erase' ? 'hsl(0 0% 100%)' : INK; g.stroke();
      }
    }

    /* ------------------------------ gestures ------------------------------ */
    const local = (e) => { const r = view$.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const reduce = (e) => ({ id: e.pointerId, type: e.pointerType || 'mouse', button: e.button, pan: spaceHeld, ...local(e) });

    function startStroke(x, y) {
      const p = toImage(view, x, y);
      const size = BRUSHES[s.brush] / view.zoom;
      stroke = { mode: s.tool, size, points: [] };
      addPoint(stroke.points, p.x, p.y, 0);
      strokePath(maskContext(stroke), stroke);
      paint();
    }
    function extendStroke(x, y) {
      if (!stroke) return;
      const p = toImage(view, x, y);
      const from = stroke.points.length;
      if (addPoint(stroke.points, p.x, p.y, stroke.size / 10)) {
        strokePath(maskContext(stroke), stroke, from);
        paint();
      }
    }
    function endStroke(keep) {
      if (!stroke) return;
      const done = stroke;
      stroke = null;
      if (keep) history = commit(history, done);
      else redrawMask();
      changed(keep);
    }
    function changed(maskChanged = true) {
      if (maskChanged) { requestSoft(); draft.schedule(); }
      sync(); paint();
    }

    function apply(actions, e) {
      for (const a of actions) {
        if (a.kind === 'draw-start') startStroke(a.x, a.y);
        else if (a.kind === 'draw-move') {
          const list = e?.getCoalescedEvents?.() || [];
          if (list.length > 1) for (const c of list) { const p = local(c); extendStroke(p.x, p.y); }
          else extendStroke(a.x, a.y);
        } else if (a.kind === 'draw-end') endStroke(true);
        else if (a.kind === 'draw-cancel') endStroke(false);
        else if (a.kind === 'pinch-start') { pinchStart = { view, a: a.a, b: a.b }; hover = null; }
        else if (a.kind === 'pinch' && pinchStart) setView(pinchView(pinchStart.view, pinchStart.a, pinchStart.b, a.a, a.b, limits));
        else if (a.kind === 'pan') setView(panView(view, a.dx, a.dy));
      }
      if (!gestures.pinching) pinchStart = null;
    }

    view$.addEventListener('pointerdown', (e) => {
      if (!source) return;
      e.preventDefault();
      view$.focus({ preventScroll: true });
      togglePop(false);
      try { view$.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      apply(gestures.down(reduce(e)), e);
      app.classList.toggle('is-panning', !gestures.drawing && (spaceHeld || e.button === 1));
    });
    view$.addEventListener('pointermove', (e) => {
      if (!source) return;
      if (e.pointerType !== 'touch' && !gestures.pinching) { hover = local(e); paint(); }
      apply(gestures.move(reduce(e)), e);
    });
    const lift = (cancelled) => (e) => {
      if (!source) return;
      apply(gestures.up(reduce(e), cancelled), e);
      if (e.pointerType === 'touch') hover = null;
      app.classList.remove('is-panning');
      paint();
    };
    view$.addEventListener('pointerup', lift(false));
    view$.addEventListener('pointercancel', lift(true));
    view$.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch' && !e.buttons) { hover = null; paint(); } });
    view$.addEventListener('contextmenu', (e) => e.preventDefault());
    // Safari's own pinch gestures, which would zoom the whole page.
    for (const ev of ['gesturestart', 'gesturechange']) stage.addEventListener(ev, (e) => e.preventDefault());
    view$.addEventListener('wheel', (e) => {
      if (!source) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const p = local(e);
      zoomBy(Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0015)), p.x, p.y);
    }, { passive: false });

    /* ------------------------------ history ------------------------------- */
    function doUndo() { if (!source || stroke || !history.ops.length) return; history = undo(history); redrawMask(); changed(); }
    function doRedo() { if (!source || stroke || !history.redo.length) return; history = redo(history); redrawMask(); changed(); }
    function doClear() {
      if (!source || stroke || !liveOps(history.ops).length) return;
      history = commit(history, { mode: 'clear' });
      redrawMask(); changed();
      say(t('sblur.cleared'));
    }

    /* -------------------------------- export ------------------------------ */
    async function doExport() {
      if (!source) return;
      exportBtn.disabled = true;
      try {
        await whenReady();
        if (!source) return;
        const format = exportFormat(source.format);
        const mime = MIME.get(format) || 'image/png';
        let out = result;
        if (format === 'jpeg') {
          out = canvasOf(source.width, source.height);
          const g = out.getContext('2d');
          g.fillStyle = 'hsl(0 0% 100%)'; g.fillRect(0, 0, out.width, out.height);
          g.drawImage(result, 0, 0);
        }
        const blob = await new Promise((resolve) => out.toBlob(resolve, mime, format === 'png' ? undefined : 0.92));
        if (!blob) { say(t('sblur.err.encode'), 'danger'); return; }
        download(outputName(source.name, format, 'blur'), blob, mime);
        toast(hasPaint(history.ops) ? t('sblur.exported', { w: num(source.width), h: num(source.height) }) : t('sblur.exportedAll', { w: num(source.width), h: num(source.height) }));
      } finally { sync(); }
    }

    /* ------------------------------ keyboard ------------------------------ */
    const typing = (el) => !!el?.closest?.('input[type="text"], input[type="search"], input[type="number"], textarea, select, [contenteditable="true"]');
    const onKey = (e) => {
      if (!source || typing(e.target) || document.querySelector('.palette-overlay, .overlay')) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); }
      else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); doRedo(); }
      else if (mod || e.altKey) return;
      else if (key === 'b') pickTool('paint');
      else if (key === 'e') pickTool('erase');
      else if (key === 'p') setPreview(!s.preview);
      else if (key === '[') pickBrush(s.brush - 1);
      else if (key === ']') pickBrush(s.brush + 1);
      else if (key === '0') refit();
      else if (key === '+' || key === '=') zoomBy(1.4);
      else if (key === '-') zoomBy(1 / 1.4);
      else if (e.key === ' ' && !e.repeat && !/^(BUTTON|INPUT|A|SUMMARY)$/.test(e.target?.tagName || '')) { e.preventDefault(); spaceHeld = true; app.classList.add('is-grab'); }
    };
    const onKeyUp = (e) => { if (e.key === ' ') { spaceHeld = false; app.classList.remove('is-grab'); } };

    /* ------------------------------- layout ------------------------------- */
    const resizer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => layoutCanvas()) : null;
    resizer?.observe(stage);
    const onResize = () => { if (!resizer) layoutCanvas(); };

    /* ------------------------------- wiring ------------------------------- */
    fileInput.addEventListener('change', () => { load(fileInput.files?.[0]); fileInput.value = ''; });
    for (const ev of ['dragenter', 'dragover']) stage.addEventListener(ev, (e) => { e.preventDefault(); app.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) stage.addEventListener(ev, () => app.classList.remove('is-drop'));
    stage.addEventListener('drop', (e) => { e.preventDefault(); const file = e.dataTransfer?.files?.[0]; if (file) load(file); });
    document.addEventListener('paste', onPaste);
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onKeyUp);
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    const onBlur = () => onKeyUp({ key: ' ' });
    window.addEventListener('blur', onBlur);

    const draft = blobDraft(DRAFT_OPS, () => (source && !stroke ? { ops: history.ops, width: source.width, height: source.height } : undefined));

    root.addEventListener('sak:unmount', () => {
      disposed = true;
      draft.dispose();
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('blur', onBlur);
      window.visualViewport?.removeEventListener('resize', onResize);
      resizer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      worker?.terminate();
      flushWaiters();
    });

    sync();
    requestAnimationFrame(() => layoutCanvas());

    // The last picture and its strokes, if this browser kept them.
    blobGet(DRAFT_IMAGE).then(async (file) => {
      if (!file || disposed || source) return;
      const saved = await blobGet(DRAFT_OPS);
      if (disposed || source) return;
      await load(file, { ops: saved?.ops || [], restored: true });
    });

    // Exposed for the browser checks: read-only views of the state.
    app.sbDebug = {
      get view() { return { ...view }; },
      get ops() { return history.ops.length; },
      get redo() { return history.redo.length; },
      get ready() { return ready(); },
      get source() { return source && { width: source.width, height: source.height }; },
      result: () => result,
      mask: () => mask?.canvas,
      soft: () => soft,
      sourceCanvas: () => source?.canvas,
    };
  },
};
