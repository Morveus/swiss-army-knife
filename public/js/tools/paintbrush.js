import { h, download } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { scriptURL } from '../trusted.js';
import { blobGet, blobDraft } from '../blob-store.js';
import {
  TOOLS, PALETTE, BASIC_COLORS, FONTS, FONT_SIZES, ZOOMS, validateSize, rectFromPoints, constrainLine, hexToRgba, rgbaToHex,
  drawShape, drawStroke, flipImage, rotateImage, invertColors, parseBounded, stretchSkew, matchShortcut, safeFileName,
} from '../lib/paintbrush.js';

// The bitmap lives in this module across navigation and language changes, and
// survives a reload through a draft in IndexedDB: the canvas, the floating
// selection and the last undo steps, encoded as PNG. Small preferences (colors,
// tool, zoom) go to localStorage through `store`.
let session = null;
let dialogSerial = 0;
const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const HISTORY_BYTES = 96 * 1024 * 1024;
const DRAFT = 'tool.paintbrush';
const DRAFT_HISTORY = 10;
const HEX = /^#[\da-f]{6}$/i;
const encoded = new WeakMap();
const pngOf = canvas => new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('png')), 'image/png'));
const pixelsOf = source => source instanceof ImageData ? source : source.getContext('2d').getImageData(0, 0, source.width, source.height);
/** PNG of an ImageData or a canvas, encoded once and cached. */
function encode(source) {
  if (!encoded.has(source)) {
    let canvas = source;
    if (source instanceof ImageData) { canvas = canvasOf(source.width, source.height); canvas.getContext('2d').putImageData(source, 0, 0); }
    const entry = { blob: null, pending: null };
    entry.pending = pngOf(canvas).then(blob => (entry.blob = blob));
    entry.pending.catch(() => encoded.delete(source));
    encoded.set(source, entry);
  }
  return encoded.get(source).pending;
}
/** Without waiting: the PNG if it is already encoded, the raw pixels otherwise. */
const encodedNow = source => encoded.get(source)?.blob || pixelsOf(source);
const storable = item => item instanceof Blob || item instanceof ImageData;
async function decode(item) {
  if (item instanceof ImageData) {
    const canvas = canvasOf(item.width, item.height); canvas.getContext('2d').putImageData(item, 0, 0);
    return { canvas, data: item };
  }
  const image = await createImageBitmap(item, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  try {
    const canvas = canvasOf(image.width, image.height), g = canvas.getContext('2d', { willReadFrequently: true });
    g.drawImage(image, 0, 0);
    return { canvas, data: g.getImageData(0, 0, image.width, image.height) };
  } finally { image.close(); }
}
/** Brings the draft of a previous visit back into the session (once per page). */
async function restoreDraft(state) {
  try {
    const draft = await blobGet(DRAFT);
    if (!draft || draft.v !== 1 || !storable(draft.bitmap)) return;
    const { data } = await decode(draft.bitmap);
    const list = async items => Array.isArray(items) ? Promise.all(items.filter(storable).map(async b => (await decode(b)).data)) : [];
    const [undo, redo] = await Promise.all([list(draft.undo), list(draft.redo)]);
    let selection = null;
    const sel = draft.selection;
    if (sel && storable(sel.source) && storable(sel.before) && [sel.x, sel.y, sel.width, sel.height].every(Number.isFinite)) {
      const [{ canvas }, { data: before }] = await Promise.all([decode(sel.source), decode(sel.before)]);
      selection = { image: canvas, source: canvas, x: sel.x, y: sel.y, width: Math.max(1, sel.width), height: Math.max(1, sel.height), before };
    }
    state.bitmap.width = data.width; state.bitmap.height = data.height;
    state.bitmap.getContext('2d').putImageData(data, 0, 0);
    state.undo = undo; state.redo = redo; state.selection = selection; state.rev++;
  } catch { /* unreadable draft: start from a blank canvas */ }
}
const ICON_PATHS = {
  'free-select': 'M4 7 8 3 15 5 18 3 21 10 17 14 18 20 11 18 5 21 3 15 6 12Z',
  select: 'M3 4H21V20H3Z', eraser: 'M3 15 12 4 21 11 13 21H9ZM8 9 17 16M13 21H22',
  fill: 'm4 11 8-8 9 9-8 8ZM7 3l10 10M3 21h14M21 16q-4 5 0 5t0-5',
  picker: 'm14 3 7 7M16 2l6 6-5 5-6-6ZM13 9l-9 9-1 4 4-1 9-9',
  magnifier: 'M15 15 22 22M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  pencil: 'm3 16 13-13 5 5L8 21l-6 1ZM13 6l5 5M3 16l5 5',
  brush: 'M10 14 17 2 22 5 14 17ZM10 14q-7-2-6 5l-2 3q10 1 12-5',
  airbrush: 'M9 10h9v12H9ZM11 7h5v3M9 7V4h9v3M4 4h1M2 2h1M2 6h1M5 8h1M6 1h1',
  text: 'M3 21 11 3h2l8 18M6 14h12M1 21h6M17 21h6',
  line: 'M3 21 21 3', curve: 'M3 21C22 21 1 3 21 3',
  rectangle: 'M3 5H21V19H3Z', polygon: 'M3 20 6 4 12 12 21 6 19 20Z',
  ellipse: 'M22 12a10 7 0 1 1-20 0 10 7 0 1 1 20 0',
  'rounded-rectangle': 'M7 4h10q4 0 4 4v8q0 4-4 4H7q-4 0-4-4V8q0-4 4-4Z',
};
function svgIcon(id, size = 24) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: String(size), height: String(size), fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', ICON_PATHS[id]);
  if (id.includes('select')) path.setAttribute('stroke-dasharray', '2 2');
  svg.append(path);
  return svg;
}

// The six menus of the original, in its order. Shortcuts that the browser keeps
// for itself (Ctrl+N, Ctrl+W, Ctrl+T, Ctrl+Page Up…) gain Alt; the rest are Paint's.
const MENUS = [
  { id: 'file', items: ['new', 'open', 'save', 'saveAs', '-', 'quit'] },
  { id: 'edit', items: ['undo', 'redo', '-', 'cut', 'copy', 'paste', 'clearSelection', 'selectAll', '-', 'copyTo', 'pasteFrom'] },
  { id: 'view', items: ['toolbox', 'colorbox', 'statusbar', 'textbar', '-', { id: 'zoom', items: ['zoomNormal', 'zoomLarge', 'zoomCustom', 'zoomFit', '-', 'grid'] }, 'viewBitmap', '-', 'fullscreen'] },
  { id: 'image', items: ['flipRotate', 'stretchSkew', 'invert', 'attributes', 'clearImage', '-', 'opaque'] },
  { id: 'colors', items: ['editColors', 'swapColors'] },
  { id: 'help', items: ['help', '-', 'about'] },
];
const SHAPES = ['rectangle', 'polygon', 'ellipse', 'rounded-rectangle'];
const BRUSH_SIZES = { round: [7, 4, 1], square: [8, 5, 2], slash: [8, 5, 2], backslash: [8, 5, 2] };
const fold = c => String(c || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** "&Fichier": the letter after & is underlined and opens the entry with Alt. */
function mnemonic(text) {
  const i = text.indexOf('&');
  if (i < 0) return { nodes: [text], key: '', plain: text };
  return { nodes: [text.slice(0, i), h('u', { text: text[i + 1] }), text.slice(i + 2)], key: fold(text[i + 1]), plain: text.slice(0, i) + text.slice(i + 1) };
}
function shortcutLabel(keys) {
  if (!keys) return '';
  const names = { Ctrl: t('paint.key.ctrl'), Shift: t('paint.key.shift'), Delete: t('paint.key.delete'), PageUp: t('paint.key.pageup'), PageDown: t('paint.key.pagedown') };
  return keys.split('+').map(part => names[part] ?? part).join('+');
}

export default {
  id: 'paintbrush',
  mount(root) {
    const { s } = store('tool.paintbrush', {
      foreground: '#000000', background: '#ffffff', lineSize: 1, eraserSize: 8, brush: 'round', brushSize: 4, airSize: 8,
      fill: 'outline', transparent: false, font: 'Arial', fontSize: 24, bold: false, italic: false, underline: false,
      tool: 'pencil', zoom: 1, magnify: 4, name: null, format: 'png',
      showTools: true, showColors: true, showStatus: true, showText: true, grid: false,
      palette: [...PALETTE], custom: Array(16).fill('#ffffff'),
    });
    for (const key of ['foreground', 'background']) if (!HEX.test(s[key])) s[key] = key === 'foreground' ? '#000000' : '#ffffff';
    const whole = (v, min, max, d) => Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : d;
    s.lineSize = whole(s.lineSize, 1, 64, 1); s.eraserSize = whole(s.eraserSize, 1, 64, 8);
    s.brushSize = whole(s.brushSize, 1, 64, 4); s.airSize = whole(s.airSize, 1, 64, 8);
    s.fontSize = whole(s.fontSize, 6, 256, 24); s.magnify = [2, 6, 8, 4].includes(s.magnify) ? s.magnify : 4;
    if (!BRUSH_SIZES[s.brush]) s.brush = 'round';
    if (!['outline', 'both', 'solid'].includes(s.fill)) s.fill = 'outline';
    if (!FONTS.includes(s.font)) s.font = 'Arial';
    if (!TOOLS.includes(s.tool)) s.tool = 'pencil';
    s.zoom = Math.min(8, Math.max(0.05, Number(s.zoom) || 1));
    s.name = typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 100) : null;
    if (!['png', 'jpeg'].includes(s.format)) s.format = 'png';
    for (const key of ['transparent', 'bold', 'italic', 'underline', 'grid']) s[key] = s[key] === true;
    for (const key of ['showTools', 'showColors', 'showStatus', 'showText']) s[key] = s[key] !== false;
    if (!Array.isArray(s.palette) || s.palette.length !== PALETTE.length || !s.palette.every(c => HEX.test(c))) s.palette = [...PALETTE];
    if (!Array.isArray(s.custom) || s.custom.length !== 16 || !s.custom.every(c => HEX.test(c))) s.custom = Array(16).fill('#ffffff');
    if (!session) {
      const bitmap = canvasOf(1000, 1000);
      const g = bitmap.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, 1000, 1000);
      session = { bitmap, undo: [], redo: [], tool: s.tool, previousTool: 'pencil', zoom: s.zoom, rev: 0, selection: null, saved: null };
      session.ready = restoreDraft(session);
    }
    const state = session;
    const bitmap = state.bitmap;
    const ctx = bitmap.getContext('2d', { willReadFrequently: true });
    let selection = null, gesture = null, draft = null, textBox = null, canvasResize = null, pan = null, modal = null, shown = null;
    let disposed = false, busy = true, ready = false, worker = null, sprayTimer = null, loadSerial = 0, fileMode = 'open', flash = null, flashTimer = null, tip = '';
    let customSlot = 0;
    const events = new AbortController();
    const on = (target, name, fn, options = {}) => target.addEventListener(name, fn, { signal: events.signal, ...options });
    const snapshot = () => ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const pending = () => !!(selection || draft || textBox);
    function restore(data) {
      bitmap.width = data.width; bitmap.height = data.height;
      ctx.putImageData(data, 0, 0); state.rev++; layout();
    }
    function remember(before) {
      state.undo.push(before); state.redo.length = 0; state.rev++;
      let bytes = state.undo.reduce((sum, item) => sum + item.data.byteLength, 0);
      while (bytes > HISTORY_BYTES && state.undo.length > 1) bytes -= state.undo.shift().data.byteLength;
      update();
    }

    /* ------------------------------ Commands ------------------------------ */
    const commands = {
      new: { keys: 'Ctrl+Alt+N', run: newImage },
      open: { keys: 'Ctrl+O', run: () => chooseFile('open') },
      save: { keys: 'Ctrl+S', run: () => exportFile(s.format, s.name) },
      saveAs: { run: saveAsDialog },
      quit: { run: quit },
      undo: { keys: 'Ctrl+Z', enabled: () => state.undo.length > 0 || pending(), run: () => history(-1) },
      redo: { keys: 'Ctrl+Y', enabled: () => state.redo.length > 0 && !pending(), run: () => history(1) },
      cut: { keys: 'Ctrl+X', enabled: () => !!selection, run: () => copyImage(true) },
      copy: { keys: 'Ctrl+C', enabled: () => !!selection, run: () => copyImage(false) },
      paste: { keys: 'Ctrl+V', native: true, run: readClipboard },
      clearSelection: { keys: 'Delete', enabled: () => !!selection, run: deleteSelection },
      selectAll: { keys: 'Ctrl+A', run: selectAll },
      copyTo: { enabled: () => !!selection, run: copyTo },
      pasteFrom: { run: () => chooseFile('paste') },
      toolbox: { keys: 'Ctrl+Alt+T', checked: () => s.showTools, run: () => toggle('showTools') },
      colorbox: { keys: 'Ctrl+L', checked: () => s.showColors, run: () => toggle('showColors') },
      statusbar: { checked: () => s.showStatus, run: () => toggle('showStatus') },
      textbar: { enabled: () => state.tool === 'text', checked: () => s.showText, run: () => toggle('showText') },
      zoomNormal: { keys: 'Ctrl+Alt+PageUp', enabled: () => state.zoom !== 1, run: () => setZoom(1) },
      zoomLarge: { keys: 'Ctrl+Alt+PageDown', enabled: () => state.zoom !== 4, run: () => setZoom(4) },
      zoomCustom: { run: zoomDialog },
      zoomFit: { run: fit },
      grid: { keys: 'Ctrl+G', enabled: () => state.zoom >= 4, checked: () => s.grid, run: () => toggle('grid') },
      viewBitmap: { keys: 'Ctrl+F', run: viewBitmap },
      fullscreen: { keys: 'F11', checked: () => isFull(), run: toggleFullscreen },
      flipRotate: { keys: 'Ctrl+R', run: flipDialog },
      stretchSkew: { keys: 'Ctrl+Alt+W', run: stretchDialog },
      invert: { keys: 'Ctrl+I', run: () => transform(c => pixels(c, d => { invertColors(d); return d; })) },
      attributes: { keys: 'Ctrl+E', run: attributesDialog },
      clearImage: { keys: 'Ctrl+Alt+Shift+N', run: clearImage },
      opaque: { checked: () => !s.transparent, run: () => setTransparent(!s.transparent) },
      editColors: { run: () => colorDialog('foreground') },
      swapColors: { run: () => { const old = s.foreground; setColor('foreground', s.background); setColor('background', old); } },
      help: { keys: 'F1', run: helpDialog },
      about: { run: aboutDialog },
    };
    // Window and help commands stay available while a fill or a load is running.
    const ALWAYS = new Set(['fullscreen', 'help', 'about', 'toolbox', 'colorbox', 'statusbar', 'quit']);
    const enabled = id => (ALWAYS.has(id) || (!busy && !gesture && !canvasResize)) && (commands[id].enabled ? commands[id].enabled() : true);
    function run(id) { if (enabled(id)) commands[id].run(); }

    /* -------------------------------- Window -------------------------------- */
    const titleText = h('span.paint-title-text');
    const maxButton = h('button.paint-title-btn.paint-title-max', { type: 'button', onclick: () => run('fullscreen') });
    const closeButton = h('button.paint-title-btn.paint-title-close', { type: 'button', title: t('paint.close'), 'aria-label': t('paint.close'), onclick: () => run('quit') });
    const titlebar = h('div.paint-titlebar', { ondblclick: e => { if (!e.target.closest('button')) run('fullscreen'); } },
      h('span.paint-title-icon', {}, svgIcon('brush', 16)), titleText, h('span.paint-title-buttons', {}, maxButton, closeButton));
    const menubar = h('div.paint-menubar', { role: 'menubar', 'aria-label': t('paint.menubar') });
    let menus = [], activeTop = -1, menuTimer = null;
    const topButtons = MENUS.map((menu, i) => {
      const label = mnemonic(t(`paint.menu.${menu.id}`));
      const button = h('button.paint-menu-top', { type: 'button', role: 'menuitem', 'aria-haspopup': 'true', 'aria-expanded': 'false', tabindex: i ? '-1' : '0', 'aria-label': label.plain, dataset: { menu: menu.id },
        onclick: () => (menus.length && activeTop === i ? closeMenus() : openTop(i, false)),
        // Sliding along the bar switches menus with a mouse; a tap goes through the click alone.
        onpointerenter: e => { if (e.pointerType === 'mouse' && menus.length && activeTop !== i) openTop(i, false); } }, label.nodes);
      button.mnemonic = label.key;
      menubar.append(button);
      return button;
    });

    const view = h('canvas.paint-canvas', { tabindex: '0', 'aria-label': t('paint.canvas') });
    const grid = h('div.paint-grid', { 'aria-hidden': 'true' });
    const preview = h('div.paint-resize-preview', { hidden: true, 'aria-hidden': 'true' });
    const stage = h('div.paint-stage', {}, view, grid, preview, ['e', 's', 'se'].map(dir => h('span.paint-handle', { dataset: { dir }, title: t('paint.resizeHandle'), 'aria-hidden': 'true' })));
    const viewport = h('div.paint-viewport', {}, stage);
    const toolbox = h('div.paint-toolbox', { role: 'toolbar', 'aria-label': t('paint.tools'), 'aria-orientation': 'vertical' });
    const toolButtons = new Map();
    for (const id of TOOLS) {
      const b = h('button.paint-tool', { type: 'button', title: t(`paint.tool.${id}`), 'aria-label': t(`paint.tool.${id}`), 'aria-pressed': String(id === state.tool), dataset: { tool: id },
        onclick: () => pickTool(id), onpointerenter: () => setTip(t(`paint.tip.tool.${id}`)), onpointerleave: () => setTip('') }, svgIcon(id));
      toolButtons.set(id, b); toolbox.append(b);
    }
    const options = h('div.paint-options', { role: 'group', 'aria-label': t('paint.options') });
    const toolPanel = h('aside.paint-toolpanel', {}, toolbox, options);

    const fontSelect = h('select', { 'aria-label': t('paint.font'), onchange: () => { s.font = fontSelect.value; positionText(); textBox?.input.focus(); } }, FONTS.map(v => h('option', { value: v, text: v, selected: v === s.font })));
    const sizeSelect = h('select', { 'aria-label': t('paint.fontSize'), onchange: () => { s.fontSize = Number(sizeSelect.value); positionText(); textBox?.input.focus(); } },
      [...new Set([...FONT_SIZES, s.fontSize])].sort((a, b) => a - b).map(v => h('option', { value: v, text: String(v), selected: v === s.fontSize })));
    const styleButtons = ['bold', 'italic', 'underline'].map(key => h('button.paint-btn.paint-style', { type: 'button', title: t(`paint.${key}`), 'aria-label': t(`paint.${key}`), 'aria-pressed': String(s[key]), dataset: { style: key },
      onclick: e => { s[key] = !s[key]; e.currentTarget.setAttribute('aria-pressed', String(s[key])); positionText(); textBox?.input.focus(); } }, t(`paint.${key}.short`)));
    const textbar = h('div.paint-textbar', { role: 'toolbar', 'aria-label': t('paint.textbar') }, h('div.paint-textbar-title', { text: t('paint.textbar') }), h('div.paint-textbar-body', {}, fontSelect, sizeSelect, styleButtons));
    const work = h('div.paint-work', {}, viewport, textbar);

    const fgSquare = h('button.paint-current-fg', { type: 'button', title: t('paint.foreground'), 'aria-label': t('paint.foreground'), onclick: () => colorDialog('foreground') });
    const bgSquare = h('button.paint-current-bg', { type: 'button', title: t('paint.background'), 'aria-label': t('paint.background'), onclick: () => colorDialog('background') });
    const swatches = h('div.paint-swatches', { role: 'group', 'aria-label': t('paint.colors') });
    const colorbox = h('div.paint-colorbox', {}, h('div.paint-current', {}, bgSquare, fgSquare), swatches);
    const helpPane = h('span.paint-pane.paint-pane-help');
    const coordsPane = h('span.paint-pane.paint-pane-coords', { title: t('paint.coords') });
    const sizePane = h('span.paint-pane.paint-pane-size', { title: t('paint.sizePane') });
    const status = h('div.paint-status', { role: 'status', 'aria-live': 'polite' }, helpPane, coordsPane, sizePane);
    const layer = h('div.paint-layer');
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: () => { loadImage(file.files[0], fileMode); file.value = ''; } });
    const app = h('section.paint-app', { 'aria-label': 'Paintbrush' }, titlebar, menubar, h('div.paint-body', {}, toolPanel, work), colorbox, status, layer, file);
    root.append(app);

    /* ------------------------------ Rendering ------------------------------ */
    function setTip(text) { tip = text; update(); }
    function say(text) { flash = text; clearTimeout(flashTimer); flashTimer = setTimeout(() => { flash = null; update(); }, 5000); update(); }
    function usageHint() {
      return ['curve', 'polygon', 'text', 'select', 'free-select'].includes(state.tool) ? t(`paint.toolHint.${state.tool}`) : t('paint.toolHint.default');
    }
    function update() {
      if (disposed) return;
      titleText.textContent = t('paint.title', { name: s.name || t('paint.untitled') });
      const full = isFull();
      maxButton.title = t(full ? 'paint.restore' : 'paint.maximize'); maxButton.setAttribute('aria-label', maxButton.title);
      maxButton.classList.toggle('is-restore', full);
      helpPane.textContent = tip || flash || usageHint();
      const live = gesture && (gesture.selecting || gesture.shape || state.tool === 'text') && !gesture.moving && !gesture.resizing;
      const r = live ? rectFromPoints(gesture.start, gesture.end) : canvasResize ? { width: canvasResize.w, height: canvasResize.h } : selection;
      sizePane.textContent = r ? t('paint.status.size', { width: r.width, height: r.height }) : '';
      toolPanel.hidden = !s.showTools; colorbox.hidden = !s.showColors; status.hidden = !s.showStatus;
      textbar.hidden = !(state.tool === 'text' && s.showText);
      grid.hidden = !(s.grid && state.zoom >= 4);
      app.setAttribute('aria-busy', String(busy));
    }
    function layout() {
      if (view.width !== bitmap.width) view.width = bitmap.width;
      if (view.height !== bitmap.height) view.height = bitmap.height;
      const w = `${bitmap.width * state.zoom}px`, hh = `${bitmap.height * state.zoom}px`;
      Object.assign(stage.style, { width: w, height: hh }); Object.assign(view.style, { width: w, height: hh });
      grid.style.backgroundSize = `${state.zoom}px ${state.zoom}px`;
      positionText(); render();
    }
    function setZoom(value) {
      state.zoom = s.zoom = Math.min(8, Math.max(0.05, value)); layout();
      if (state.tool === 'magnifier') renderOptions();
    }
    function fit() { setZoom(Math.min(1, (viewport.clientWidth - 16) / bitmap.width, (viewport.clientHeight - 16) / bitmap.height)); }
    function render() {
      const g = view.getContext('2d'); g.clearRect(0, 0, view.width, view.height); g.drawImage(bitmap, 0, 0);
      if (draft) drawShape(g, draft.tool, draft.points, draft.options);
      if (gesture?.shape) drawShape(g, state.tool, [gesture.start, gesture.end], gesture.options);
      if (selection) {
        g.imageSmoothingEnabled = false;
        g.drawImage(selection.image, selection.x, selection.y, selection.width, selection.height);
        outline(g, selection);
        for (const p of selectionCorners()) { g.fillStyle = '#ffffff'; g.fillRect(p.x - 3 / state.zoom, p.y - 3 / state.zoom, 6 / state.zoom, 6 / state.zoom); g.strokeStyle = '#000080'; g.lineWidth = 1 / state.zoom; g.strokeRect(p.x - 3 / state.zoom, p.y - 3 / state.zoom, 6 / state.zoom, 6 / state.zoom); }
      }
      if (gesture?.selecting) {
        if (state.tool === 'free-select') {
          g.save(); g.strokeStyle = '#000000'; g.lineWidth = 1 / state.zoom; g.setLineDash([4 / state.zoom, 4 / state.zoom]);
          g.beginPath(); gesture.points.forEach((p, i) => i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)); g.closePath(); g.stroke(); g.restore();
        } else outline(g, rectFromPoints(gesture.start, gesture.end));
      }
      if (gesture && state.tool === 'text' && !gesture.moving && !gesture.resizing) outline(g, rectFromPoints(gesture.start, gesture.end));
      update(); if (ready) saver.schedule();
    }
    function outline(g, r) {
      g.save(); g.lineWidth = 1 / state.zoom; g.strokeStyle = '#ffffff'; g.strokeRect(r.x, r.y, r.width, r.height);
      g.setLineDash([4 / state.zoom, 4 / state.zoom]); g.strokeStyle = '#000000'; g.strokeRect(r.x, r.y, r.width, r.height); g.restore();
    }
    function sizeKey(tool = state.tool) { return { eraser: 'eraserSize', brush: 'brushSize', airbrush: 'airSize' }[tool] || 'lineSize'; }
    function drawOptions(right = false) {
      const swap = right && state.tool !== 'eraser';
      return { tool: state.tool, foreground: swap ? s.background : s.foreground, background: swap ? s.foreground : s.background, size: s[sizeKey()], brush: s.brush, fill: s.fill };
    }
    function point(e) {
      const r = view.getBoundingClientRect();
      return { x: Math.max(0, Math.min(bitmap.width, Math.floor((e.clientX - r.left) / state.zoom))), y: Math.max(0, Math.min(bitmap.height, Math.floor((e.clientY - r.top) / state.zoom))) };
    }
    function pickTool(id) {
      if (busy || gesture) return;
      finish();
      if (id !== state.tool && !['picker', 'magnifier'].includes(state.tool)) state.previousTool = state.tool;
      state.tool = s.tool = id;
      for (const [tool, button] of toolButtons) button.setAttribute('aria-pressed', String(tool === id));
      view.style.cursor = id === 'magnifier' ? 'zoom-in' : id === 'text' ? 'text' : 'crosshair';
      renderOptions(); render();
    }
    // The option box under the tools, as in the original: thicknesses, brush
    // tips, eraser sizes, magnification, opaque or transparent, fill styles.
    function renderOptions() {
      const tool = state.tool, set = [];
      const glyph = (w, hh, draw) => sel => { const c = canvasOf(w, hh), g = c.getContext('2d'); g.fillStyle = g.strokeStyle = sel ? '#ffffff' : '#000000'; draw(g, sel); return c; };
      const sized = (key, v) => () => { s[key] = v; renderOptions(); };
      let kind = 'list';
      if (['select', 'free-select', 'text'].includes(tool)) {
        for (const v of [false, true]) set.push({ label: t(v ? 'paint.opt.transparent' : 'paint.opt.opaque'), on: s.transparent === v, pick: () => setTransparent(v), draw: glyph(34, 24, (g, sel) => {
          // Opaque keeps the white behind the shapes; transparent lets the checks show.
          if (v) for (let y = 3; y < 21; y += 3) for (let x = 3 + (y % 6 ? 3 : 0); x < 31; x += 6) { g.fillStyle = sel ? '#7d9be0' : '#c0c0c0'; g.fillRect(x, y, 3, 3); }
          else { g.fillStyle = '#ffffff'; g.fillRect(3, 3, 28, 18); }
          g.fillStyle = sel ? '#ffd24a' : '#808080'; g.fillRect(7, 6, 10, 12);
          g.fillStyle = sel ? '#ffffff' : '#c00000'; g.beginPath(); g.arc(22, 13, 6, 0, Math.PI * 2); g.fill();
          g.strokeStyle = sel ? '#ffffff' : '#000000'; g.strokeRect(2.5, 2.5, 29, 19);
        }) });
      } else if (tool === 'eraser') {
        for (const v of [4, 6, 8, 10]) set.push({ label: t('paint.opt.size', { size: v }), on: s.eraserSize === v, pick: sized('eraserSize', v), draw: glyph(34, 13, g => g.fillRect(17 - v / 2, Math.round(6.5 - v / 2), v, v)) });
      } else if (tool === 'magnifier') {
        for (const v of [1, 2, 6, 8]) set.push({ label: t('paint.opt.zoom', { zoom: v * 100 }), on: state.zoom === v, text: `${v}x`, pick: () => { if (v > 1) s.magnify = v; setZoom(v); } });
      } else if (tool === 'brush') {
        kind = 'grid';
        for (const shape of Object.keys(BRUSH_SIZES)) for (const v of BRUSH_SIZES[shape]) set.push({ label: t('paint.opt.brush', { shape: t(`paint.brush.${shape}`), size: v }), on: s.brush === shape && s.brushSize === v,
          pick: () => { s.brush = shape; s.brushSize = v; renderOptions(); }, draw: glyph(12, 12, g => drawStroke(g, { x: 6, y: 6 }, { x: 6, y: 6 }, { tool: 'brush', foreground: g.fillStyle, size: v, brush: shape })) });
      } else if (tool === 'airbrush') {
        for (const v of [4, 8, 12]) set.push({ label: t('paint.opt.size', { size: v * 2 }), on: s.airSize === v, pick: sized('airSize', v), draw: glyph(30, 26, g => {
          const n = v * 4;
          for (let i = 0; i < n; i++) { const a = i * 2.39996, d = Math.sqrt(i / n) * v; g.fillRect(Math.round(15 + Math.cos(a) * d), Math.round(13 + Math.sin(a) * d), 1, 1); }
        }) });
      } else if (['line', 'curve', ...SHAPES].includes(tool)) {
        for (const v of [1, 2, 3, 4, 5]) set.push({ label: t('paint.opt.size', { size: v }), on: s.lineSize === v, pick: sized('lineSize', v), draw: glyph(34, 9, g => g.fillRect(4, 4 - Math.floor((v - 1) / 2), 26, v)) });
      }
      if (SHAPES.includes(tool)) {
        set.push(null);
        for (const v of ['outline', 'both', 'solid']) set.push({ label: t(`paint.fill.${v}`), on: s.fill === v, pick: () => { s.fill = v; renderOptions(); }, draw: glyph(34, 16, (g, sel) => {
          if (v !== 'outline') { g.fillStyle = sel ? '#c6d3f7' : '#808080'; g.fillRect(5, 3, 24, 10); }
          if (v !== 'solid') { g.strokeStyle = sel ? '#ffffff' : '#000000'; g.lineWidth = 1; g.strokeRect(4.5, 2.5, 25, 11); }
        }) });
      }
      options.dataset.kind = kind;
      options.replaceChildren(...set.map(o => o === null ? h('span.paint-opt-sep') : h('button.paint-opt', { type: 'button', title: o.label, 'aria-label': o.label, 'aria-pressed': String(o.on), onclick: o.pick }, o.text ?? o.draw(o.on))));
      update();
    }
    function setTransparent(v) { s.transparent = v; refreshSelection(); positionText(); renderOptions(); render(); }
    function toggle(key) { s[key] = !s[key]; update(); }
    function renderPalette() {
      swatches.replaceChildren(...s.palette.map((color, i) => h('button.paint-swatch', { type: 'button', title: color, 'aria-label': t('paint.color', { color }), style: { backgroundColor: color },
        onclick: () => setColor('foreground', s.palette[i]), oncontextmenu: e => { e.preventDefault(); setColor('background', s.palette[i]); }, ondblclick: () => colorDialog('foreground', i) })));
    }
    function setColor(key, color) {
      s[key] = color; fgSquare.style.backgroundColor = s.foreground; bgSquare.style.backgroundColor = s.background;
      refreshSelection(); positionText(); render();
    }

    /* ------------------------------ Editing ------------------------------ */
    function finish() {
      if (selection) {
        ctx.save(); ctx.imageSmoothingEnabled = false; ctx.drawImage(selection.image, selection.x, selection.y, selection.width, selection.height); ctx.restore(); const before = selection.before; selection = null; remember(before);
      }
      if (draft) { drawShape(ctx, draft.tool, draft.points, draft.options); const before = draft.before; draft = null; remember(before); }
      if (textBox) commitText();
    }
    // Drop only the gesture in progress: a second finger turns a stroke into a pan.
    function abortGesture() {
      clearInterval(sprayTimer); sprayTimer = null;
      const g = gesture; gesture = null;
      if (!g) return;
      if ((g.moving || g.resizing) && selection) Object.assign(selection, g.origin);
      else if (g.bending) draft.points.pop();
      else if (state.tool === 'curve') draft = null;
      else if (g.before && ['pencil', 'brush', 'eraser', 'airbrush'].includes(state.tool)) restore(g.before);
    }
    function cancel() {
      abortGesture();
      if (selection) { const before = selection.before; selection = null; restore(before); }
      draft = null;
      if (textBox) { textBox.input.remove(); textBox = null; }
    }
    function history(direction) {
      if (busy || gesture) return;
      if (pending()) { cancel(); render(); return; }
      const from = direction < 0 ? state.undo : state.redo;
      const to = direction < 0 ? state.redo : state.undo;
      if (!from.length) return;
      to.push(snapshot()); restore(from.pop()); render();
    }
    function resizeTo(width, height, keep = true) {
      try {
        const size = validateSize(width, height); finish();
        const before = snapshot();
        bitmap.width = size.width; bitmap.height = size.height;
        ctx.fillStyle = keep ? s.background : '#ffffff'; ctx.fillRect(0, 0, bitmap.width, bitmap.height);
        if (keep) ctx.putImageData(before, 0, 0);
        remember(before); layout();
        return true;
      } catch (error) { messageBox(error.message); return false; }
    }
    function newImage() { finish(); s.name = null; resizeTo(bitmap.width, bitmap.height, false); viewport.scrollTo(0, 0); update(); }
    function clearImage() {
      if (selection) { deleteSelection(); return; }
      finish(); const before = snapshot(); ctx.fillStyle = s.background; ctx.fillRect(0, 0, bitmap.width, bitmap.height); remember(before); render();
    }
    function lift(rect, points = null) {
      const x = Math.max(0, Math.floor(rect.x)), y = Math.max(0, Math.floor(rect.y));
      const w = Math.min(bitmap.width - x, Math.ceil(rect.width)), hh = Math.min(bitmap.height - y, Math.ceil(rect.height));
      if (w < 1 || hh < 1) return;
      const before = snapshot(); const image = canvasOf(w, hh); const g = image.getContext('2d');
      if (points) {
        g.beginPath(); points.forEach((p, i) => i ? g.lineTo(p.x - x, p.y - y) : g.moveTo(p.x - x, p.y - y)); g.closePath(); g.clip();
      }
      g.drawImage(bitmap, -x, -y);
      ctx.save(); ctx.fillStyle = s.background;
      if (points) { ctx.beginPath(); points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath(); ctx.fill(); }
      else ctx.fillRect(x, y, w, hh);
      ctx.restore(); state.rev++; selection = { image, source: image, x, y, width: w, height: hh, before }; refreshSelection();
    }
    function refreshSelection() {
      if (!selection) return;
      const source = selection.source;
      if (!s.transparent) { selection.image = source; return; }
      const image = canvasOf(source.width, source.height), g = image.getContext('2d');
      g.drawImage(source, 0, 0);
      const data = g.getImageData(0, 0, image.width, image.height), bg = hexToRgba(s.background);
      for (let i = 0; i < data.data.length; i += 4) if (data.data[i] === bg[0] && data.data[i + 1] === bg[1] && data.data[i + 2] === bg[2]) data.data[i + 3] = 0;
      g.putImageData(data, 0, 0); selection.image = image;
    }
    function selectionCorners() {
      const { x, y, width: w, height: hh } = selection;
      return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + hh }, { x, y: y + hh }];
    }
    function selectAll() { if (busy || gesture) return; finish(); pickTool('select'); lift({ x: 0, y: 0, width: bitmap.width, height: bitmap.height }); render(); }
    function deleteSelection() { if (busy || gesture || !selection) return; const before = selection.before; selection = null; remember(before); render(); }
    // Image menu operations act on the selection when there is one, as in Paint.
    function pixels(canvas, fn) {
      const out = fn(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height));
      const c = canvasOf(out.width, out.height); c.getContext('2d').putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
      return c;
    }
    function transform(op) {
      if (busy || gesture) return;
      try {
        if (selection) {
          const out = op(selection.source);
          validateSize(out.width, out.height);
          Object.assign(selection, { source: out, width: out.width, height: out.height }); refreshSelection(); state.rev++; render(); return;
        }
        finish();
        const out = op(bitmap); validateSize(out.width, out.height);
        const before = snapshot(); bitmap.width = out.width; bitmap.height = out.height; ctx.drawImage(out, 0, 0); remember(before); layout();
      } catch (error) { messageBox(error.message === t('paint.err.size') ? error.message : t('paint.err.image')); }
    }
    function startText(rect) {
      const input = h('textarea.paint-text', { 'aria-label': t('paint.textPlaceholder'), placeholder: t('paint.textPlaceholder'), maxlength: 10000, spellcheck: false });
      textBox = { ...rect, width: Math.max(40, rect.width), height: Math.max(s.fontSize * 1.4, rect.height), input };
      stage.append(input); positionText(); input.focus(); update();
    }
    const fontOf = size => `${s.italic ? 'italic ' : ''}${s.bold ? 'bold ' : ''}${size}px "${s.font}"`;
    function positionText() {
      if (!textBox) return;
      Object.assign(textBox.input.style, { left: `${textBox.x * state.zoom}px`, top: `${textBox.y * state.zoom}px`, width: `${textBox.width * state.zoom}px`, height: `${textBox.height * state.zoom}px`, font: fontOf(s.fontSize * state.zoom), lineHeight: '1.2', textDecoration: s.underline ? 'underline' : 'none', color: s.foreground, backgroundColor: s.transparent ? 'transparent' : s.background });
    }
    function commitText() {
      const box = textBox; textBox = null; box.input.remove();
      if (!box.input.value) return;
      const before = snapshot(); ctx.save();
      ctx.beginPath(); ctx.rect(box.x, box.y, box.width, box.height); ctx.clip();
      if (!s.transparent) { ctx.fillStyle = s.background; ctx.fillRect(box.x, box.y, box.width, box.height); }
      ctx.fillStyle = s.foreground; ctx.textBaseline = 'top'; ctx.font = fontOf(s.fontSize);
      let y = box.y;
      const put = text => {
        ctx.fillText(text, box.x, y);
        if (s.underline && text) ctx.fillRect(box.x, Math.round(y + s.fontSize * 1.02), Math.ceil(ctx.measureText(text).width), Math.max(1, Math.round(s.fontSize / 14)));
        y += s.fontSize * 1.2;
      };
      for (const line of box.input.value.split('\n')) {
        let current = '';
        for (const char of line) {
          if (current && ctx.measureText(current + char).width > box.width) { put(current); current = ''; }
          current += char;
        }
        put(current);
      }
      ctx.restore(); remember(before);
    }
    function spray(p, opts) {
      const radius = Math.max(3, opts.size); ctx.fillStyle = opts.foreground;
      for (let i = 0; i < Math.max(8, radius); i++) {
        const angle = Math.random() * Math.PI * 2, distance = Math.sqrt(Math.random()) * radius;
        ctx.fillRect(Math.round(p.x + Math.cos(angle) * distance), Math.round(p.y + Math.sin(angle) * distance), 1, 1);
      }
    }
    function fillAt(p, opts) {
      const before = snapshot(); const data = snapshot(); busy = true; update();
      try {
        worker = new Worker(scriptURL('/js/workers/paintbrush-worker.js'), { type: 'module' });
        worker.onmessage = e => {
          if (disposed) return;
          if (e.data.changed) { ctx.putImageData(new ImageData(new Uint8ClampedArray(e.data.buffer), bitmap.width, bitmap.height), 0, 0); remember(before); }
          worker.terminate(); worker = null; busy = false; render();
        };
        worker.onerror = () => { worker?.terminate(); worker = null; busy = false; messageBox(t('paint.err.image')); render(); };
        worker.postMessage({ buffer: data.data.buffer, width: data.width, height: data.height, x: p.x, y: p.y, color: hexToRgba(opts.foreground) }, [data.data.buffer]);
      } catch { worker?.terminate(); worker = null; busy = false; messageBox(t('paint.err.image')); update(); }
    }

    /* ------------------------------ Pointer ------------------------------ */
    on(view, 'contextmenu', e => e.preventDefault());
    on(view, 'pointerdown', e => {
      if (busy || gesture || modal || !e.isPrimary || ![0, 2].includes(e.button)) return;
      e.preventDefault(); view.focus({ preventScroll: true });
      const p = point(e), opts = drawOptions(e.button === 2);
      const corner = selection ? selectionCorners().findIndex(c => Math.abs(c.x - p.x) <= 6 / state.zoom && Math.abs(c.y - p.y) <= 6 / state.zoom) : -1;
      if (corner >= 0) {
        gesture = { resizing: true, anchor: selectionCorners()[(corner + 2) % 4], start: p, end: p, origin: { x: selection.x, y: selection.y, width: selection.width, height: selection.height } };
      } else if (selection && p.x >= selection.x && p.y >= selection.y && p.x < selection.x + selection.width && p.y < selection.y + selection.height) {
        gesture = { moving: true, start: p, end: p, origin: { x: selection.x, y: selection.y } };
      } else {
        if (selection || textBox) finish();
        if (state.tool === 'picker') {
          setColor(e.button === 2 ? 'background' : 'foreground', rgbaToHex(ctx.getImageData(Math.min(bitmap.width - 1, p.x), Math.min(bitmap.height - 1, p.y), 1, 1).data));
          pickTool(state.previousTool); return;
        }
        if (state.tool === 'magnifier') {
          const zoom = e.button === 2 || state.zoom > 1 ? 1 : s.magnify;
          setZoom(zoom); viewport.scrollLeft = p.x * zoom - viewport.clientWidth / 2; viewport.scrollTop = p.y * zoom - viewport.clientHeight / 2;
          pickTool(state.previousTool); return;
        }
        if (state.tool === 'fill') { fillAt({ x: Math.min(bitmap.width - 1, p.x), y: Math.min(bitmap.height - 1, p.y) }, opts); return; }
        if (state.tool === 'polygon') {
          if (!draft) draft = { tool: 'polygon', points: [p], before: snapshot(), options: opts };
          else {
            const first = draft.points[0], last = draft.points.at(-1);
            // Coming back on the first vertex closes the polygon, as a double click does.
            if (draft.points.length > 2 && Math.abs(first.x - p.x) <= 4 / state.zoom && Math.abs(first.y - p.y) <= 4 / state.zoom) { finish(); render(); return; }
            if (last.x !== p.x || last.y !== p.y) draft.points.push(e.shiftKey ? constrainLine(last, p) : p);
          }
          render(); return;
        }
        if (state.tool === 'curve' && draft) {
          draft.points.push(p); gesture = { bending: true, start: p, end: p };
        } else {
          const selecting = ['select', 'free-select'].includes(state.tool);
          gesture = { start: p, end: p, previous: p, options: opts, points: [p], selecting, shape: ['line', 'rectangle', 'ellipse', 'rounded-rectangle'].includes(state.tool), before: snapshot() };
          if (['pencil', 'brush', 'eraser'].includes(state.tool)) drawStroke(ctx, p, p, opts);
          if (state.tool === 'airbrush') { spray(p, opts); sprayTimer = setInterval(() => { if (gesture) { spray(gesture.end, opts); render(); } }, 40); }
        }
      }
      gesture.pointerId = e.pointerId; view.setPointerCapture(e.pointerId); render();
    });
    on(view, 'pointermove', e => {
      const p = point(e);
      coordsPane.textContent = t('paint.status.coords', { x: p.x, y: p.y });
      if (!gesture || gesture.pointerId !== e.pointerId) return;
      const start = gesture.start;
      gesture.end = e.shiftKey && ['line', 'curve'].includes(state.tool) ? constrainLine(start, p) : p;
      if (gesture.resizing) { const rect = rectFromPoints(gesture.anchor, p, e.shiftKey); selection.x = rect.x; selection.y = rect.y; selection.width = Math.max(1, rect.width); selection.height = Math.max(1, rect.height); }
      else if (gesture.moving) { selection.x = Math.round(gesture.origin.x + p.x - start.x); selection.y = Math.round(gesture.origin.y + p.y - start.y); }
      else if (gesture.bending) draft.points[draft.points.length - 1] = p;
      else if (gesture.selecting) gesture.points.push(p);
      else if (state.tool === 'curve') {
        draft = { tool: 'curve', points: [start, gesture.end], before: gesture.before, options: gesture.options };
      } else if (gesture.shape && e.shiftKey && state.tool !== 'line') {
        const size = Math.max(Math.abs(p.x - start.x), Math.abs(p.y - start.y));
        gesture.end = { x: start.x + Math.sign(p.x - start.x || 1) * size, y: start.y + Math.sign(p.y - start.y || 1) * size };
      } else if (['pencil', 'brush', 'eraser'].includes(state.tool)) drawStroke(ctx, gesture.previous, p, gesture.options);
      gesture.previous = p; render();
    });
    on(view, 'pointerleave', () => { if (!gesture) coordsPane.textContent = ''; });
    on(view, 'pointerup', e => {
      if (!gesture || gesture.pointerId !== e.pointerId) return;
      clearInterval(sprayTimer); sprayTimer = null;
      const g = gesture; gesture = null;
      if (view.hasPointerCapture(e.pointerId)) view.releasePointerCapture(e.pointerId);
      if (g.moving || g.resizing) { state.rev++; render(); return; }
      if (g.bending) { if (draft.points.length >= 4) finish(); render(); return; }
      if (g.selecting) {
        if (state.tool === 'free-select' && g.points.length >= 3) {
          const xs = g.points.map(p => p.x), ys = g.points.map(p => p.y);
          lift({ x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }, g.points);
        } else if (state.tool === 'select') lift(rectFromPoints(g.start, g.end));
      } else if (state.tool === 'text') {
        const rect = rectFromPoints(g.start, g.end);
        startText(rect.width < 4 ? { x: g.start.x, y: g.start.y, width: Math.min(260, bitmap.width - g.start.x), height: Math.min(100, bitmap.height - g.start.y) } : rect);
      } else if (state.tool === 'curve') { if (!draft) draft = { tool: 'curve', points: [g.start, g.end], before: g.before, options: g.options }; }
      else { if (g.shape) drawShape(ctx, state.tool, [g.start, g.end], g.options); remember(g.before); }
      render();
    });
    on(view, 'pointercancel', e => { if (gesture?.pointerId === e.pointerId) { abortGesture(); render(); } });
    on(view, 'lostpointercapture', e => { if (gesture?.pointerId === e.pointerId) { abortGesture(); render(); } });
    on(view, 'dblclick', () => { if (state.tool === 'polygon' && draft) { finish(); render(); } });

    // The canvas grows from its three blue handles, as in the original.
    on(stage, 'pointerdown', e => {
      const dir = e.target.dataset?.dir;
      if (!dir || busy || gesture || modal || !e.isPrimary) return;
      e.preventDefault(); e.stopPropagation(); finish();
      canvasResize = { dir, x: e.clientX, y: e.clientY, startW: bitmap.width, startH: bitmap.height, w: bitmap.width, h: bitmap.height, id: e.pointerId };
      e.target.setPointerCapture(e.pointerId); preview.hidden = false; moveResize(e);
    });
    function moveResize(e) {
      const r = canvasResize;
      r.w = r.dir.includes('e') ? Math.max(1, Math.min(8192, Math.round(r.startW + (e.clientX - r.x) / state.zoom))) : r.startW;
      r.h = r.dir.includes('s') ? Math.max(1, Math.min(8192, Math.round(r.startH + (e.clientY - r.y) / state.zoom))) : r.startH;
      Object.assign(preview.style, { width: `${r.w * state.zoom}px`, height: `${r.h * state.zoom}px` }); update();
    }
    on(stage, 'pointermove', e => { if (canvasResize?.id === e.pointerId) moveResize(e); });
    const endResize = (e, apply) => {
      if (canvasResize?.id !== e.pointerId) return;
      const r = canvasResize; canvasResize = null; preview.hidden = true;
      if (apply && (r.w !== bitmap.width || r.h !== bitmap.height)) resizeTo(r.w, r.h); else update();
    };
    on(stage, 'pointerup', e => endResize(e, true));
    on(stage, 'pointercancel', e => endResize(e, false));

    // Two fingers pan and pinch the canvas; the stroke the first one began is dropped.
    const touches = new Map();
    on(viewport, 'pointerdown', e => {
      if (e.pointerType !== 'touch') return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2 && !busy && !canvasResize && !pan) {
        abortGesture(); render();
        const [a, b] = [...touches.values()], r = viewport.getBoundingClientRect();
        pan = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: state.zoom, mid: { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top }, left: viewport.scrollLeft, top: viewport.scrollTop, ox: stage.offsetLeft, oy: stage.offsetTop };
      }
      if (pan) { e.preventDefault(); e.stopPropagation(); }
    }, { capture: true });
    on(viewport, 'pointermove', e => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!pan) return;
      e.stopPropagation();
      if (touches.size < 2) return;
      const [a, b] = [...touches.values()], r = viewport.getBoundingClientRect();
      const mid = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
      const zoom = Math.min(8, Math.max(0.05, pan.zoom * Math.hypot(a.x - b.x, a.y - b.y) / pan.dist));
      const cx = (pan.left + pan.mid.x - pan.ox) / pan.zoom, cy = (pan.top + pan.mid.y - pan.oy) / pan.zoom;
      if (Math.abs(zoom - state.zoom) > 0.001) setZoom(zoom);
      viewport.scrollLeft = cx * state.zoom + pan.ox - mid.x; viewport.scrollTop = cy * state.zoom + pan.oy - mid.y;
    }, { capture: true });
    const release = e => { if (!touches.delete(e.pointerId)) return; if (pan) e.stopPropagation(); if (!touches.size) pan = null; };
    on(viewport, 'pointerup', release, { capture: true });
    on(viewport, 'pointercancel', release, { capture: true });

    /* ------------------------------ Files ------------------------------ */
    function chooseFile(mode) { fileMode = mode; file.click(); }
    async function loadImage(blob, mode = 'paste') {
      if (!blob || disposed || busy || gesture) return;
      if (blob.size > 32 * 1024 * 1024) { messageBox(t('paint.err.file')); return; }
      const serial = ++loadSerial; let image;
      busy = true; update();
      try {
        image = await createImageBitmap(blob);
        validateSize(image.width, image.height);
        if (disposed || serial !== loadSerial) return;
        busy = false; finish(); const before = snapshot();
        if (mode === 'open') {
          // "Open" replaces the picture, which stays one undo away.
          bitmap.width = image.width; bitmap.height = image.height;
          ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, bitmap.width, bitmap.height); ctx.drawImage(image, 0, 0);
          s.name = blob.name ? blob.name.replace(/\.[^.]+$/, '').slice(0, 100) || null : null;
          remember(before); layout(); viewport.scrollTo(0, 0); view.focus({ preventScroll: true });
          say(t('paint.loaded', { width: image.width, height: image.height })); return;
        }
        const size = validateSize(Math.max(bitmap.width, image.width), Math.max(bitmap.height, image.height));
        if (size.width !== bitmap.width || size.height !== bitmap.height) {
          bitmap.width = size.width; bitmap.height = size.height; ctx.fillStyle = s.background; ctx.fillRect(0, 0, bitmap.width, bitmap.height); ctx.putImageData(before, 0, 0);
          state.rev++;
        }
        const pasted = canvasOf(image.width, image.height); pasted.getContext('2d').drawImage(image, 0, 0);
        pickTool('select');
        const at = visibleOrigin(image);
        selection = { image: pasted, source: pasted, x: at.x, y: at.y, width: image.width, height: image.height, before }; refreshSelection(); state.rev++;
        layout(); view.focus({ preventScroll: true }); say(t('paint.loaded', { width: image.width, height: image.height }));
      } catch (error) { if (!disposed) messageBox(error.message === t('paint.err.size') ? error.message : t('paint.err.image')); }
      finally { image?.close(); if (!disposed && serial === loadSerial) { busy = false; update(); } }
    }
    // Paint drops a pasted image at the top left corner of what is on screen.
    function visibleOrigin(image) {
      const x = Math.floor((viewport.scrollLeft - stage.offsetLeft) / state.zoom), y = Math.floor((viewport.scrollTop - stage.offsetTop) / state.zoom);
      return { x: Math.max(0, Math.min(x, bitmap.width - image.width)), y: Math.max(0, Math.min(y, bitmap.height - image.height)) };
    }
    async function readClipboard() {
      try {
        const items = await navigator.clipboard.read();
        if (disposed) return;
        for (const item of items) {
          const type = item.types.find(type => type.startsWith('image/'));
          if (type) { await loadImage(await item.getType(type)); return; }
        }
        messageBox(t('paint.err.noImage'));
      } catch { if (!disposed) messageBox(t('paint.err.clipboard')); }
    }
    function blobOf(canvas, type = 'image/png') { return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(t('paint.err.export'))), type, 0.92)); }
    async function exportFile(format, name) {
      try {
        finish(); render();
        let source = bitmap;
        if (format === 'jpeg') { source = canvasOf(bitmap.width, bitmap.height); const g = source.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, bitmap.width, bitmap.height); g.drawImage(bitmap, 0, 0); }
        const blob = await blobOf(source, `image/${format}`);
        download(safeFileName(name, format === 'jpeg' ? 'jpg' : 'png', t('paint.untitledFile')), blob);
      } catch { messageBox(t('paint.err.export')); }
    }
    function selectionCanvas() {
      const target = canvasOf(selection.width, selection.height), g = target.getContext('2d');
      g.imageSmoothingEnabled = false; g.drawImage(selection.image, 0, 0, selection.width, selection.height);
      return target;
    }
    async function copyTo() {
      try { download(safeFileName(`${s.name || t('paint.untitledFile')}-${t('paint.selectionFile')}`, 'png'), await blobOf(selectionCanvas())); }
      catch { messageBox(t('paint.err.export')); }
    }
    async function copyImage(cut) {
      try {
        if (!navigator.clipboard?.write || !globalThis.ClipboardItem) throw new Error('clipboard');
        const current = selection;
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobOf(selectionCanvas()) })]);
        if (disposed) return;
        if (cut && current && selection === current) deleteSelection();
        say(t('paint.copied'));
      } catch { if (!disposed) messageBox(t('paint.err.copy')); }
    }
    function quit() { if (isFull()) toggleFullscreen(); location.hash = '#/'; }

    /* ------------------------------ Full screen ------------------------------ */
    const isFull = () => document.fullscreenElement === app || app.classList.contains('is-max');
    async function toggleFullscreen() {
      if (isFull()) {
        if (document.fullscreenElement === app) await document.exitFullscreen().catch(() => {});
        app.classList.remove('is-max');
      } else if (app.requestFullscreen && document.fullscreenEnabled !== false) {
        // Without the API, or when it refuses, the window fills the browser instead.
        try { await app.requestFullscreen({ navigationUI: 'hide' }); } catch { app.classList.add('is-max'); }
      } else app.classList.add('is-max');
      fitHeight(); update();
    }
    on(document, 'fullscreenchange', () => { fitHeight(); update(); });
    // Out of full screen, the window takes the room left under the page header,
    // and its canvas scrolls inside: nothing overflows the tool's container.
    function fitHeight() {
      if (disposed) return;
      const scroller = app.closest('.main');
      const r = app.getBoundingClientRect();
      // The margin under the window is the view's own padding, the same as on its sides.
      const view = app.closest('.view'), gap = view ? parseFloat(getComputedStyle(view).paddingBottom) || 0 : 20;
      const visibleBottom = window.visualViewport
        ? window.visualViewport.offsetTop + window.visualViewport.height : window.innerHeight;
      let available = visibleBottom - r.top;
      if (!isFull() && scroller) {
        const sr = scroller.getBoundingClientRect();
        // The shell reserves system safe areas, so it can end above the viewport.
        const bottom = sr.top + scroller.clientHeight;
        available = Math.min(bottom, visibleBottom) - (r.top + scroller.scrollTop) - gap;
      } else if (!isFull()) available -= gap;
      // The drawing scrolls internally, even when less than 360 px remain.
      app.style.setProperty('--paint-height', `${Math.max(0, Math.floor(available))}px`);
    }
    on(window, 'resize', fitHeight);
    if (window.visualViewport) on(window.visualViewport, 'resize', fitHeight);
    // "View bitmap": the image alone, on the whole screen, until a click or a key.
    function viewBitmap() {
      finish(); render();
      const copy = canvasOf(bitmap.width, bitmap.height); copy.getContext('2d').drawImage(bitmap, 0, 0);
      const overlay = h('div.paint-viewbitmap', { tabindex: '-1', role: 'dialog', 'aria-label': mnemonic(t('paint.cmd.viewBitmap')).plain }, copy);
      let entered = false;
      const close = () => {
        if (shown !== overlay) return;
        shown = null; overlay.remove();
        if (document.fullscreenElement === overlay) document.exitFullscreen().catch(() => {});
        view.focus({ preventScroll: true });
      };
      overlay.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); close(); });
      overlay.addEventListener('keydown', e => { e.preventDefault(); e.stopPropagation(); close(); });
      overlay.addEventListener('fullscreenchange', () => { if (document.fullscreenElement === overlay) entered = true; else if (entered) close(); });
      shown = overlay; app.append(overlay); overlay.focus();
      if (!document.fullscreenElement && overlay.requestFullscreen) overlay.requestFullscreen().catch(() => {});
    }

    /* ------------------------------ Menus ------------------------------ */
    function closeFrom(level) { for (const m of menus.splice(level)) m.panel.remove(); }
    function closeMenus(focusTop = false) {
      clearTimeout(menuTimer);
      closeFrom(0);
      for (const b of topButtons) { b.setAttribute('aria-expanded', 'false'); b.classList.remove('open'); }
      if (focusTop && activeTop >= 0) focusTopButton(activeTop);
      activeTop = -1; if (tip) setTip('');
    }
    function focusTopButton(i) { topButtons.forEach((b, j) => b.setAttribute('tabindex', j === i ? '0' : '-1')); topButtons[i].focus(); }
    // Menus open inside the window: they never spill out of the tool's container.
    function place(panel, x, y, flipX = null) {
      panel.style.visibility = 'hidden'; layer.append(panel);
      const W = app.clientWidth, H = app.clientHeight, w = panel.offsetWidth;
      if (x + w > W) x = flipX !== null && flipX - w >= 0 ? flipX - w : Math.max(0, W - w);
      const hh = Math.min(panel.offsetHeight, H - 4);
      Object.assign(panel.style, { left: `${x}px`, top: `${Math.max(0, Math.min(y, H - hh - 2))}px`, maxHeight: `${H - 4}px`, visibility: '' });
    }
    function buildMenu(entries, level) {
      const panel = h('div.paint-menu', { role: 'menu', tabindex: '-1' });
      const items = [];
      for (const entry of entries) {
        if (entry === '-') { panel.append(h('div.paint-menu-sep', { role: 'separator' })); continue; }
        const sub = typeof entry === 'object', id = sub ? entry.id : entry, c = commands[id];
        const label = mnemonic(t(`paint.cmd.${id}`));
        const off = sub ? false : !enabled(id), checked = c?.checked ? c.checked() : null;
        const el = h('div.paint-menuitem', { role: checked === null ? 'menuitem' : 'menuitemcheckbox', tabindex: '-1', 'aria-disabled': String(off), dataset: { cmd: id },
          ...(checked === null ? {} : { 'aria-checked': String(checked) }), ...(sub ? { 'aria-haspopup': 'true', 'aria-expanded': 'false' } : {}) },
        h('span.paint-menu-check', { 'aria-hidden': 'true', text: checked ? '✓' : '' }), h('span.paint-menu-label', {}, label.nodes),
        h('span.paint-menu-keys', { text: sub ? '' : shortcutLabel(c.keys) }), h('span.paint-menu-arrow', { 'aria-hidden': 'true', text: sub ? '▸' : '' }));
        const index = items.length;
        items.push({ el, entry, key: label.key, off });
        el.addEventListener('pointerenter', () => {
          highlight(level, index);
          clearTimeout(menuTimer);
          if (sub) menuTimer = setTimeout(() => openSub(level, index, false), 150);
          else if (menus.length > level + 1) menuTimer = setTimeout(() => closeFrom(level + 1), 250);
        });
        el.addEventListener('click', () => activate(level, index));
        panel.append(el);
      }
      return { panel, items, index: -1 };
    }
    function highlight(level, index) {
      const m = menus[level]; if (!m) return;
      m.index = index;
      m.items.forEach((item, i) => item.el.classList.toggle('active', i === index));
      const item = m.items[index];
      if (item) { item.el.focus({ preventScroll: true }); setTip(t(`paint.tip.${typeof item.entry === 'object' ? item.entry.id : item.entry}`)); }
    }
    function openTop(i, focusFirst) {
      closeMenus(); activeTop = i;
      const button = topButtons[i]; button.setAttribute('aria-expanded', 'true'); button.classList.add('open');
      topButtons.forEach((b, j) => b.setAttribute('tabindex', j === i ? '0' : '-1'));
      const m = buildMenu(MENUS[i].items, 0); menus.push(m);
      const ar = app.getBoundingClientRect(), br = button.getBoundingClientRect();
      place(m.panel, br.left - ar.left, br.bottom - ar.top);
      if (focusFirst) move(0, 1); else m.panel.focus({ preventScroll: true });
    }
    function openSub(level, index, focusFirst) {
      const parent = menus[level], item = parent?.items[index];
      if (!item || typeof item.entry !== 'object') return;
      if (menus[level + 1]?.owner !== item) {
        closeFrom(level + 1);
        const m = buildMenu(item.entry.items, level + 1); m.owner = item; menus.push(m);
        item.el.setAttribute('aria-expanded', 'true');
        const ar = app.getBoundingClientRect(), r = item.el.getBoundingClientRect();
        place(m.panel, r.right - ar.left - 2, r.top - ar.top - 3, r.left - ar.left + 2);
      }
      if (focusFirst) move(level + 1, 1);
    }
    function move(level, step) {
      const m = menus[level]; if (!m || !m.items.length) return;
      const i = m.index < 0 ? (step > 0 ? 0 : m.items.length - 1) : (m.index + step + m.items.length) % m.items.length;
      highlight(level, i);
    }
    function activate(level, index) {
      const item = menus[level]?.items[index];
      if (!item) return;
      if (typeof item.entry === 'object') { openSub(level, index, true); return; }
      if (item.off) return;
      closeMenus(); view.focus({ preventScroll: true });
      run(item.entry);
    }
    function menuKey(e) {
      const level = menus.length - 1;
      if (level < 0) {
        // The menu bar has the focus, but no menu is open.
        const i = topButtons.indexOf(document.activeElement);
        if (i < 0) return false;
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') focusTopButton((i + (e.key === 'ArrowRight' ? 1 : -1) + topButtons.length) % topButtons.length);
        else if (['ArrowDown', 'Enter', ' '].includes(e.key)) openTop(i, true);
        else if (e.key === 'Escape' || e.key === 'F10') view.focus();
        else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) { const j = topButtons.findIndex(b => b.mnemonic === fold(e.key)); if (j < 0) return true; openTop(j, true); }
        else return false;
        e.preventDefault(); return true;
      }
      const m = menus[level], current = m.items[m.index];
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') move(level, e.key === 'ArrowDown' ? 1 : -1);
      else if (e.key === 'ArrowRight') { if (current && typeof current.entry === 'object') openSub(level, m.index, true); else openTop((activeTop + 1) % topButtons.length, true); }
      else if (e.key === 'ArrowLeft') { if (level > 0) { closeFrom(level); highlight(level - 1, menus[level - 1].index); } else openTop((activeTop - 1 + topButtons.length) % topButtons.length, true); }
      else if (e.key === 'Enter' || e.key === ' ') { if (m.index >= 0) activate(level, m.index); }
      else if (e.key === 'Escape') { if (level > 0) { closeFrom(level); highlight(level - 1, menus[level - 1].index); } else closeMenus(true); }
      else if (e.key === 'Tab') closeMenus(true);
      else if (e.key === 'F10' || e.key === 'Alt') { closeMenus(); view.focus(); }
      else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) { const i = m.items.findIndex(item => item.key === fold(e.key)); if (i >= 0) { highlight(level, i); activate(level, i); } }
      else if (e.key.startsWith('F') || e.ctrlKey || e.metaKey) { closeMenus(); return false; }
      e.preventDefault(); return true;
    }
    // A click anywhere else closes the menus and does nothing more, as on Windows.
    on(app, 'pointerdown', e => {
      if (!menus.length || menubar.contains(e.target) || e.target.closest('.paint-menu')) return;
      closeMenus(); e.preventDefault(); e.stopPropagation();
    }, { capture: true });
    on(document, 'pointerdown', e => { if (menus.length && !app.contains(e.target)) closeMenus(); });

    /* ------------------------------ Dialogs ------------------------------ */
    function openDialog({ title, body, buttons, wide = false }) {
      closeMenus();
      const previous = document.activeElement, titleId = `paint-dlg-${++dialogSerial}`;
      const error = h('p.paint-dlg-error', { role: 'alert', hidden: true });
      const close = () => { overlay.remove(); modal = null; (previous && app.contains(previous) && previous.isConnected ? previous : view).focus({ preventScroll: true }); };
      // A button's action may return a message: the dialog then stays open and shows it.
      const press = b => { const result = b.run?.(); if (typeof result === 'string') { if (result) { error.textContent = result; error.hidden = false; } return; } close(); };
      const btns = buttons.map(b => h(`button.paint-btn${b.primary ? '.primary' : ''}`, { type: 'button', text: b.label, onclick: () => press(b) }));
      const cancelButton = buttons.find(b => b.cancel) || buttons.at(-1);
      const box = h(`div.paint-dialog${wide ? '.wide' : ''}`, { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
        h('div.paint-dlg-title', {}, h('span', { id: titleId, text: title }), h('button.paint-title-btn.paint-title-close', { type: 'button', 'aria-label': t('paint.closeDialog'), title: t('paint.closeDialog'), onclick: () => press(cancelButton) })),
        h('div.paint-dlg-body', {}, h('div.paint-dlg-content', {}, body), h('div.paint-dlg-buttons', {}, btns)), error);
      const overlay = h('div.paint-modal', {}, box);
      app.append(overlay);
      modal = { box, close, enter: () => press(buttons.find(b => b.primary) || buttons[0]), escape: () => press(cancelButton) };
      (box.querySelector('.paint-dlg-content input:not([type=radio]), .paint-dlg-content input:checked, .paint-dlg-content select') || btns[0]).focus();
      return modal;
    }
    function modalKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); modal.escape(); }
      else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); modal.enter(); }
      else if (e.key === 'Tab') {
        const items = [...modal.box.querySelectorAll('button, input, select')].filter(el => !el.disabled && el.offsetParent !== null && !(el.type === 'radio' && !el.checked));
        const i = items.indexOf(document.activeElement);
        if (e.shiftKey ? i <= 0 : i === items.length - 1) { e.preventDefault(); items.at(e.shiftKey ? -1 : 0)?.focus(); }
      }
    }
    function messageBox(text) {
      if (disposed) return;
      if (modal) modal.close();
      openDialog({ title: 'Paintbrush', body: h('div.paint-msg', {}, h('span.paint-msg-icon', { 'aria-hidden': 'true', text: '!' }), h('p', { text })), buttons: [{ label: t('paint.ok'), primary: true, cancel: true }] });
    }
    const ok = action => ({ label: t('paint.ok'), primary: true, run: action });
    const cancelBtn = () => ({ label: t('paint.cancel'), cancel: true });
    const numberInput = (value, label) => h('input.paint-input', { type: 'text', inputmode: 'numeric', value: String(value), 'aria-label': label, size: 5, autocomplete: 'off' });
    const row = (label, control, unit = '') => h('label.paint-dlg-row', {}, h('span', { text: label }), control, unit ? h('span.paint-dlg-unit', { text: unit }) : null);
    const radio = (name, value, label, checked) => h('label.paint-radio', {}, h('input', { type: 'radio', name, value, checked }), h('span', {}, mnemonic(label).nodes));
    const group = (legend, ...children) => h('fieldset.paint-group', {}, h('legend', { text: legend }), children);
    function attributesDialog() {
      const w = numberInput(bitmap.width, t('paint.attr.width')), hh = numberInput(bitmap.height, t('paint.attr.height'));
      openDialog({ title: t('paint.attr.title'), body: [row(t('paint.attr.width'), w, 'px'), row(t('paint.attr.height'), hh, 'px'), h('p.paint-dlg-note', { text: t('paint.attr.note') })], buttons: [
        ok(() => { const a = parseBounded(w.value, 1, 8192), b = parseBounded(hh.value, 1, 8192); if (a === null || b === null) return t('paint.err.size'); try { validateSize(a, b); } catch (e) { return e.message; } resizeTo(a, b); }),
        cancelBtn(),
        { label: t('paint.attr.default'), run: () => { w.value = '1000'; hh.value = '1000'; return ''; } },
      ] });
    }
    function zoomDialog() {
      const name = `paint-zoom-${dialogSerial + 1}`;
      const radios = ZOOMS.map(z => radio(name, z, `${z * 100} %`, z === state.zoom || (!ZOOMS.includes(state.zoom) && z === 1)));
      const dlg = openDialog({ title: t('paint.zoom.title'), body: [h('p', { text: t('paint.zoom.current', { zoom: Math.round(state.zoom * 100) }) }), group(t('paint.zoom.to'), h('div.paint-radios.cols', {}, radios))], buttons: [
        ok(() => setZoom(Number(dlg.box.querySelector(`input[name="${name}"]:checked`).value))), cancelBtn(),
      ] });
    }
    function flipDialog() {
      const name = `paint-flip-${dialogSerial + 1}`, deg = `paint-deg-${dialogSerial + 1}`;
      const degrees = h('div.paint-radios.indent', {}, [90, 180, 270].map(d => radio(deg, d, `${d}°`, d === 90)));
      const dlg = openDialog({ title: t('paint.flip.title'), body: group(t('paint.flip.legend'), h('div.paint-radios', {}, radio(name, 'horizontal', t('paint.flip.horizontal'), true), radio(name, 'vertical', t('paint.flip.vertical'), false), radio(name, 'rotate', t('paint.flip.rotate'), false)), degrees), buttons: [
        ok(() => {
          const how = dlg.box.querySelector(`input[name="${name}"]:checked`).value;
          const d = Number(dlg.box.querySelector(`input[name="${deg}"]:checked`).value);
          transform(c => pixels(c, data => how === 'rotate' ? rotateImage(data, d) : flipImage(data, how)));
        }), cancelBtn(),
      ] });
    }
    function stretchDialog() {
      const sx = numberInput(100, t('paint.stretch.h')), sy = numberInput(100, t('paint.stretch.v'));
      const ax = numberInput(0, t('paint.skew.h')), ay = numberInput(0, t('paint.skew.v'));
      openDialog({ title: t('paint.stretch.title'), body: [group(t('paint.stretch.legend'), row(t('paint.stretch.h'), sx, '%'), row(t('paint.stretch.v'), sy, '%')), group(t('paint.skew.legend'), row(t('paint.skew.h'), ax, t('paint.degrees')), row(t('paint.skew.v'), ay, t('paint.degrees')))], buttons: [
        ok(() => {
          const v = { stretchX: parseBounded(sx.value, 1, 500), stretchY: parseBounded(sy.value, 1, 500), skewX: parseBounded(ax.value, -89, 89), skewY: parseBounded(ay.value, -89, 89) };
          if (v.stretchX === null || v.stretchY === null) return t('paint.err.percent');
          if (v.skewX === null || v.skewY === null) return t('paint.err.angle');
          const source = selection ? selection.source : bitmap;
          const geo = stretchSkew(source.width, source.height, v);
          try { validateSize(geo.width, geo.height); } catch (e) { return e.message; }
          const keepTransparent = !!selection && s.transparent;
          transform(c => {
            const out = canvasOf(geo.width, geo.height), g = out.getContext('2d');
            if (!keepTransparent) { g.fillStyle = s.background; g.fillRect(0, 0, out.width, out.height); }
            g.imageSmoothingEnabled = false; g.setTransform(...geo.matrix); g.drawImage(c, 0, 0, geo.drawWidth, geo.drawHeight);
            return out;
          });
        }), cancelBtn(),
      ] });
    }
    function saveAsDialog() {
      const name = h('input.paint-input.wide', { type: 'text', value: s.name || t('paint.untitledFile'), 'aria-label': t('paint.save.name'), maxlength: 100, spellcheck: false, autocomplete: 'off' });
      const type = h('select.paint-input', { 'aria-label': t('paint.save.type') }, h('option', { value: 'png', text: t('paint.save.png'), selected: s.format === 'png' }), h('option', { value: 'jpeg', text: t('paint.save.jpeg'), selected: s.format === 'jpeg' }));
      openDialog({ title: t('paint.save.title'), wide: true, body: [row(t('paint.save.name'), name), row(t('paint.save.type'), type)], buttons: [
        { label: t('paint.save.button'), primary: true, run: () => { s.format = type.value === 'jpeg' ? 'jpeg' : 'png'; s.name = name.value.trim().slice(0, 100) || null; update(); exportFile(s.format, s.name); } }, cancelBtn(),
      ] });
      name.select();
    }
    function colorDialog(target, cell = -1) {
      let current = cell >= 0 ? s.palette[cell] : s[target];
      const swatch = (color, onpick) => h('button.paint-cd-swatch', { type: 'button', title: color, 'aria-label': t('paint.color', { color }), style: { backgroundColor: color }, dataset: { color }, onclick: onpick });
      const basic = h('div.paint-cd-grid', {}, BASIC_COLORS.map(c => swatch(c, () => choose(c))));
      const custom = h('div.paint-cd-grid');
      const renderCustom = () => custom.replaceChildren(...s.custom.map(c => swatch(c, () => choose(c))));
      const picker = h('input.paint-cd-picker', { type: 'color', value: current, 'aria-label': t('paint.cd.picker'), oninput: () => choose(picker.value) });
      const names = ['red', 'green', 'blue'];
      const channels = names.map(c => numberInput(0, t(`paint.cd.${c}`)));
      for (const input of channels) input.addEventListener('input', () => { const v = channels.map(i => parseBounded(i.value, 0, 255)); if (v.every(n => n !== null)) choose(rgbaToHex(v), false); });
      const sample = h('span.paint-cd-sample');
      const extra = h('div.paint-cd-extra', { hidden: true }, h('div.paint-cd-mix', {}, picker, h('div.paint-cd-sample-row', {}, h('span', { text: t('paint.cd.sample') }), sample)),
        h('div.paint-cd-channels', {}, channels.map((input, i) => row(t(`paint.cd.${names[i]}`), input))),
        h('button.paint-btn', { type: 'button', text: t('paint.cd.add'), onclick: () => { const list = [...s.custom]; list[customSlot] = current; s.custom = list; customSlot = (customSlot + 1) % 16; renderCustom(); } }));
      const define = h('button.paint-btn', { type: 'button', text: t('paint.cd.define'), onclick: () => { extra.hidden = false; define.disabled = true; picker.focus(); } });
      function choose(color, syncChannels = true) {
        current = color; picker.value = color; sample.style.backgroundColor = color;
        if (syncChannels) hexToRgba(color).slice(0, 3).forEach((v, i) => { channels[i].value = String(v); });
        for (const b of basic.children) b.setAttribute('aria-pressed', String(b.dataset.color === color));
      }
      renderCustom(); choose(current);
      openDialog({ title: t('paint.cd.title'), wide: true, body: [h('p.paint-dlg-label', { text: t('paint.cd.basic') }), basic, h('p.paint-dlg-label', { text: t('paint.cd.custom') }), custom, define, extra], buttons: [
        ok(() => {
          if (cell >= 0) { const list = [...s.palette]; list[cell] = current; s.palette = list; renderPalette(); }
          setColor(target, current);
        }), cancelBtn(),
      ] });
    }
    function helpDialog() {
      const keys = ['new', 'open', 'save', 'undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'clearSelection', 'flipRotate', 'stretchSkew', 'invert', 'attributes', 'grid', 'viewBitmap', 'fullscreen']
        .map(id => h('tr', {}, h('td', { text: mnemonic(t(`paint.cmd.${id}`)).plain }), h('td', {}, h('kbd', { text: shortcutLabel(commands[id].keys) }))));
      openDialog({ title: t('paint.help.title'), wide: true, body: h('div.paint-help', {}, h('ul', {}, [1, 2, 3, 4, 5, 6, 7].map(n => h('li', { text: t(`paint.help.${n}`) }))), h('table', {}, h('tbody', {}, keys))), buttons: [ok()] });
    }
    function aboutDialog() {
      openDialog({ title: t('paint.about.title'), body: h('div.paint-about', {}, h('span.paint-about-icon', {}, svgIcon('brush', 32)), h('div', {}, h('p', {}, h('strong', { text: 'Paintbrush' })), h('p', { text: t('paint.about.text') }), h('p', { text: t('paint.memoryHint') }))), buttons: [ok()] });
    }

    /* ------------------------------ Keyboard ------------------------------ */
    const editable = target => target instanceof Element && !!target.closest('input, textarea, select, [contenteditable="true"]');
    on(document, 'paste', e => {
      if (editable(e.target) || modal) return;
      const item = [...(e.clipboardData?.items || [])].find(item => item.type.startsWith('image/'));
      if (item) { e.preventDefault(); loadImage(item.getAsFile()); }
    });
    on(viewport, 'dragover', e => e.preventDefault());
    on(viewport, 'drop', e => { e.preventDefault(); loadImage([...e.dataTransfer.files].find(file => file.type.startsWith('image/'))); });
    on(document, 'keydown', e => {
      if (disposed || shown) return;
      if (modal) { modalKey(e); return; }
      if ((menus.length || menubar.contains(document.activeElement)) && menuKey(e)) return;
      if (canvasResize) return;
      if (gesture) { if (e.key === 'Escape') { e.preventDefault(); abortGesture(); render(); } return; }
      if (textBox && e.target === textBox.input) {
        if (e.key === 'Escape') { e.preventDefault(); cancel(); render(); view.focus(); }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(); render(); view.focus(); }
        return;
      }
      if (!(app.contains(e.target) || e.target === document.body) || editable(e.target)) return;
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.length === 1) {
        const i = topButtons.findIndex(b => b.mnemonic === fold(e.key));
        if (i >= 0) { e.preventDefault(); openTop(i, true); return; }
      }
      if (e.key === 'F10' && plain) { e.preventDefault(); focusTopButton(0); return; }
      if ((e.ctrlKey || e.metaKey) && ['NumpadAdd', 'NumpadSubtract'].includes(e.code)) {
        // Ctrl + or - on the keypad goes past the preset thicknesses, as in Paint.
        e.preventDefault(); const key = sizeKey();
        s[key] = Math.max(1, Math.min(64, s[key] + (e.code === 'NumpadAdd' ? 1 : -1))); renderOptions();
        say(t('paint.opt.size', { size: state.tool === 'airbrush' ? s[key] * 2 : s[key] })); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); run('redo'); return; }
      for (const [id, c] of Object.entries(commands)) {
        if (c.native || !matchShortcut(e, c.keys)) continue;
        e.preventDefault(); run(id); return;
      }
      if (busy) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (pending()) { cancel(); render(); } else if (app.classList.contains('is-max')) toggleFullscreen();
      } else if (e.key === 'Enter' && e.target === view) { e.preventDefault(); finish(); render(); }
      else if (e.key === 'Backspace' && plain) { e.preventDefault(); run('clearSelection'); }
      else if (selection && plain && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault(); const step = e.shiftKey ? 10 : 1;
        selection.x += (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0);
        selection.y += (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0); state.rev++; render();
      }
    });
    on(window, 'blur', () => { if (gesture) { abortGesture(); render(); } });
    // The draft: rewritten after each pause and when the page is hidden or closed.
    // Nothing is written before the previous visit's draft has been restored.
    const saver = blobDraft(DRAFT, async urgent => {
      if (!ready) return undefined;
      if (urgent) {
        // The page is going away: raw pixels where no PNG is ready yet, no await.
        const floating = selection;
        return { v: 1, bitmap: state.saved?.rev === state.rev && state.saved.blob ? state.saved.blob : snapshot(),
          undo: state.undo.slice(-DRAFT_HISTORY).map(encodedNow), redo: state.redo.slice(-DRAFT_HISTORY).map(encodedNow),
          selection: floating && { x: floating.x, y: floating.y, width: floating.width, height: floating.height, source: encodedNow(floating.source), before: encodedNow(floating.before) } };
      }
      if (!disposed && (gesture || busy)) { saver.schedule(); return undefined; }
      const rev = state.rev;
      if (!state.saved || state.saved.rev !== rev) {
        const saved = state.saved = { rev, blob: null, bitmap: encode(snapshot()) };
        saved.bitmap.then(blob => { saved.blob = blob; }, () => {});
      }
      const floating = selection;
      const [bitmapBlob, undoBlobs, redoBlobs, source, before] = await Promise.all([
        state.saved.bitmap, Promise.all(state.undo.slice(-DRAFT_HISTORY).map(encode)), Promise.all(state.redo.slice(-DRAFT_HISTORY).map(encode)),
        floating && encode(floating.source), floating && encode(floating.before)]);
      const sel = floating && { x: floating.x, y: floating.y, width: floating.width, height: floating.height, source, before };
      return { v: 1, bitmap: bitmapBlob, undo: undoBlobs, redo: redoBlobs, selection: sel };
    });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fitHeight()) : null;
    observer?.observe(app.closest('.main') || document.documentElement);
    root.addEventListener('sak:unmount', () => {
      if (gesture) abortGesture(); finish(); disposed = true; ++loadSerial;
      events.abort(); observer?.disconnect(); clearInterval(sprayTimer); clearTimeout(flashTimer); clearTimeout(menuTimer); worker?.terminate();
      if (document.fullscreenElement && app.contains(document.fullscreenElement)) document.exitFullscreen().catch(() => {});
      if (ready) saver.schedule(); saver.dispose();
    }, { once: true });
    renderPalette(); setColor('foreground', s.foreground); renderOptions(); layout(); fitHeight();
    state.ready.then(() => {
      if (disposed) return;
      if (state.selection) { selection = state.selection; state.selection = null; refreshSelection(); }
      ready = true; busy = false;
      if (selection && !['select', 'free-select'].includes(state.tool)) { const kept = selection; selection = null; pickTool('select'); selection = kept; }
      layout();
    });
  },
};
