/* Favicon and app-icon generator: one picture in, the whole set of a site's
   icons out — the classic PNGs, the Apple touch icon, the manifest icons and a
   multi-resolution `favicon.ico` assembled here, in the tab.

   Three rules shape this file:

   - **An SVG source is an untrusted document.** It is never inserted into the
     page, never parsed, never read as text: it is handed to an `<img>` through
     a `blob:` URL of our own origin, where SVG runs in the browser's secure
     static mode — no script, no external reference. The URL is revoked when
     the picture is replaced and when the tool unmounts.
   - **The picture never leaves the tab and is never persisted.** The
     `localStorage` only ever sees the settings: padding, radius, colours,
     names, path. Every rendering happens on a local canvas; nothing is
     uploaded, and the file names in the snippets are just text.
   - **The ICO is written by hand**, in `js/lib/favicon.js`, and read back by a
     test. Nothing is downloaded from a third party, here or anywhere else.

   The geometry, the option clamping and the two snippets live in
   `js/lib/favicon.js`, outside the DOM, where the tests can reach them. */

import { h, field, copy, download, toast, bytes as fmtBytes } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  LIMITS, ASSETS, ICO_SIZES, ICO_FILE, MANIFEST_FILE,
  normalizeOptions, geometry, contain, buildIco, htmlSnippet, manifestSnippet, safePath,
} from '../lib/favicon.js';

const PREVIEW_SIZES = [16, 32, 48, 180, 512];   // what the eye needs to judge
const PREVIEW_MAX = 128;                        // px on screen, whatever the frame's size
const TILE_MAX = 64;                            // the thumbnail beside a file name

/* An on-screen preview is painted at the size it is *shown*, not at the size
   the file will have: the geometry is proportional, so a 512 px frame drawn
   into 128 px looks exactly like the file, for a sixteenth of the work. Only
   a download paints the real thing. */
const displaySize = (size, cap) => Math.min(size, cap);

/* --------------------------------- Source -------------------------------- */

/** A source picture, decoded once and drawn again at every size.

    SVG and raster take the same shape on purpose — `{ draw, width, height,
    release }` — so the rendering code never has to know which one it holds. An
    SVG is kept as a live `<img>` rather than rasterised once: `drawImage` then
    rasterises it at the destination resolution, so a 512 px icon is crisp
    instead of a blown-up 300 px thumbnail. */
function makeSource(el, url, width, height) {
  return {
    width,
    height,
    draw: (ctx, x, y, w, hh) => ctx.drawImage(el, x, y, w, hh),
    release: () => { if (url) URL.revokeObjectURL(url); el.close?.(); },
  };
}

function loadVector(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      // An SVG with no intrinsic size gets the browser's 300×150 default;
      // a square canvas is a better guess for something meant to be an icon.
      const w = img.naturalWidth || 0, hh = img.naturalHeight || 0;
      const square = (!w || !hh || (w === 300 && hh === 150));
      resolve(makeSource(img, url, square ? 512 : w, square ? 512 : hh));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

function loadRaster(file) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file).then((bmp) => makeSource(bmp, null, bmp.width, bmp.height));
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve(makeSource(img, url, img.naturalWidth, img.naturalHeight));
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

/* -------------------------------- Painting ------------------------------- */

/** A rounded rectangle, with `roundRect` where it exists and by hand where it
    does not. Both branches end on a closed path ready to be clipped. */
function roundedPath(ctx, size, radius) {
  ctx.beginPath();
  if (radius <= 0) { ctx.rect(0, 0, size, size); return; }
  if (typeof ctx.roundRect === 'function') { ctx.roundRect(0, 0, size, size, radius); return; }
  const r = Math.min(radius, size / 2);
  ctx.moveTo(r, 0);
  ctx.lineTo(size - r, 0); ctx.arcTo(size, 0, size, r, r);
  ctx.lineTo(size, size - r); ctx.arcTo(size, size, size - r, size, r);
  ctx.lineTo(r, size); ctx.arcTo(0, size, 0, size - r, r);
  ctx.lineTo(0, r); ctx.arcTo(0, 0, r, 0, r);
  ctx.closePath();
}

/** Paints one frame. `canvas` is reused between renderings so that moving a
    slider does not allocate nine canvases per keystroke. */
function paint(canvas, source, options, size, kind) {
  const geo = geometry(size, options, kind);
  const o = normalizeOptions(options);
  canvas.width = geo.size;
  canvas.height = geo.size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.clearRect(0, 0, geo.size, geo.size);
  ctx.save();
  roundedPath(ctx, geo.size, geo.radius);
  ctx.clip();
  if (!o.transparent) { ctx.fillStyle = o.background; ctx.fillRect(0, 0, geo.size, geo.size); }
  if (source) {
    const box = contain(source.width, source.height, geo);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    source.draw(ctx, box.x, box.y, box.width, box.height);
  }
  ctx.restore();
  return geo;
}

const toBlob = (canvas) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), 'image/png');
});

export default {
  id: 'favicon',
  mount(root) {
    const { s } = store('tool.favicon', {
      padding: 0, radius: 0, background: '#ffffff', transparent: true,
      themeColor: '#111111', name: 'My App', shortName: 'App', path: '/',
    });
    const opts = normalizeOptions(s);

    let source = null;

    /* -------------------------------- DOM -------------------------------- */
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'image' }),
      h('strong', { text: t('fav.dropTitle') }),
      h('span.wb-empty-hint', { text: t('fav.dropHint') }));

    const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/avif', style: { display: 'none' } });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const paddingInput = h('input', { type: 'range', min: String(LIMITS.minPadding), max: String(LIMITS.maxPadding), step: '1', value: String(opts.padding) });
    const paddingChip = h('span.chip.accent', { text: `${num(opts.padding)} %` });
    const radiusInput = h('input', { type: 'range', min: String(LIMITS.minRadius), max: String(LIMITS.maxRadius), step: '1', value: String(opts.radius) });
    const radiusChip = h('span.chip.accent', { text: `${num(opts.radius)} %` });

    const bgInput = h('input', { type: 'color', value: opts.background });
    const transparentInput = h('input', { type: 'checkbox', checked: opts.transparent });
    const themeInput = h('input', { type: 'color', value: opts.themeColor });

    const nameInput = h('input', { type: 'text', value: opts.name, maxlength: String(LIMITS.nameMax), placeholder: 'My App' });
    const shortInput = h('input', { type: 'text', value: opts.shortName, maxlength: String(LIMITS.shortNameMax), placeholder: 'App' });
    const pathInput = h('input', { type: 'text', spellcheck: 'false', value: opts.path, maxlength: String(LIMITS.pathMax), placeholder: '/' });

    const previewBox = h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-4)', alignItems: 'flex-end', justifyContent: 'center' } });
    const fileBox = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 'var(--sp-2)' } });

    const htmlOut = h('textarea', { readonly: true, spellcheck: 'false', rows: '8', style: { fontFamily: 'var(--font-mono)', width: '100%' } });
    const manifestOut = h('textarea', { readonly: true, spellcheck: 'false', rows: '12', style: { fontFamily: 'var(--font-mono)', width: '100%' } });

    /* -------------------------- reading the form ------------------------- */
    const current = () => normalizeOptions({
      padding: paddingInput.value,
      radius: radiusInput.value,
      background: bgInput.value,
      transparent: transparentInput.checked,
      themeColor: themeInput.value,
      name: nameInput.value,
      shortName: shortInput.value,
      path: pathInput.value,
    });

    /* ------------------------------ rendering ---------------------------- */
    const previews = new Map();   // size → canvas
    const tiles = new Map();      // asset id → canvas

    function previewTile(size) {
      const canvas = h('canvas', {
        style: {
          width: `${Math.min(PREVIEW_MAX, size)}px`, height: `${Math.min(PREVIEW_MAX, size)}px`,
          imageRendering: size <= 48 ? 'pixelated' : 'auto',
          border: '1px solid var(--border-soft)', borderRadius: 'var(--r-sm)', background: 'var(--surface-2)',
        },
      });
      previews.set(size, canvas);
      return h('div.stack.tight', { style: { alignItems: 'center', gap: 'var(--sp-1)' } },
        canvas,
        h('span', { text: `${size}×${size}`, style: { fontSize: '11.5px', color: 'var(--fg-muted)', fontFamily: 'var(--font-mono)' } }));
    }

    function assetCard(asset) {
      const canvas = h('canvas', {
        style: {
          width: '56px', height: '56px', flex: '0 0 auto',
          imageRendering: asset.size <= 48 ? 'pixelated' : 'auto',
          border: '1px solid var(--border-soft)', borderRadius: 'var(--r-sm)', background: 'var(--surface-2)',
        },
      });
      tiles.set(asset.id, canvas);
      return h('div.row', {
        style: {
          gap: 'var(--sp-3)', alignItems: 'center', padding: 'var(--sp-3)',
          border: '1px solid var(--border-soft)', borderRadius: 'var(--r-md)', background: 'var(--surface-2)',
        },
      }, canvas,
        h('div.stack.tight', { style: { flex: '1', minWidth: '0', gap: '2px' } },
          h('code', { text: asset.file, style: { fontSize: '12px', overflowWrap: 'anywhere' } }),
          h('span', { text: t(`fav.kind.${asset.kind}`), style: { fontSize: '11.5px', color: 'var(--fg-muted)' } })),
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'download', title: t('fav.download', { file: asset.file }),
          onclick: () => saveAsset(asset),
        }));
    }

    function renderSnippets() {
      const o = current();
      htmlOut.value = htmlSnippet(o);
      manifestOut.value = manifestSnippet(o);
    }

    function renderFrames() {
      const o = current();
      for (const [size, canvas] of previews) paint(canvas, source, o, displaySize(size, PREVIEW_MAX), 'classic');
      for (const asset of ASSETS) {
        const canvas = tiles.get(asset.id);
        if (canvas) paint(canvas, source, o, displaySize(asset.size, TILE_MAX), asset.kind);
      }
    }

    const render = () => { renderFrames(); renderSnippets(); };

    /* ----------------------------- downloading --------------------------- */
    async function saveAsset(asset) {
      if (!source) { toast(t('fav.err.noImage'), 'err'); return; }
      const canvas = document.createElement('canvas');
      paint(canvas, source, current(), asset.size, asset.kind);
      try { download(asset.file, await toBlob(canvas), 'image/png'); } catch { toast(t('fav.err.encode'), 'err'); }
    }

    async function saveIco() {
      if (!source) { toast(t('fav.err.noImage'), 'err'); return; }
      const o = current();
      const frames = [];
      try {
        for (const size of ICO_SIZES) {
          const canvas = document.createElement('canvas');
          paint(canvas, source, o, size, 'classic');
          const blob = await toBlob(canvas);
          frames.push({ size, data: new Uint8Array(await blob.arrayBuffer()) });
        }
        const ico = buildIco(frames);
        download(ICO_FILE, new Blob([ico], { type: 'image/x-icon' }), 'image/x-icon');
      } catch { toast(t('fav.err.ico'), 'err'); }
    }

    function saveManifest() {
      download(MANIFEST_FILE, manifestOut.value, 'application/manifest+json');
    }

    /* ------------------------------- loading ----------------------------- */
    async function load(file) {
      if (!file) return;
      const type = String(file.type || '').toLowerCase();
      if (!/^image\//.test(type)) { say(t('fav.err.notImage'), 'err'); return; }
      if (file.size > LIMITS.maxBytes) { say(t('fav.err.tooBig', { max: fmtBytes(LIMITS.maxBytes) }), 'err'); return; }
      say(t('fav.decoding'));
      let next;
      try {
        next = type === 'image/svg+xml' ? await loadVector(file) : await loadRaster(file);
      } catch { say(t('fav.err.decode'), 'err'); return; }
      source?.release();
      source = next;
      drop.hidden = true;
      previewArea.hidden = false;
      say(t('fav.loaded', { w: num(next.width), h: num(next.height), size: fmtBytes(file.size) }));
      render();
    }

    /* ------------------------------- wiring ------------------------------ */
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { load(fileInput.files?.[0]); fileInput.value = ''; });


    const onPaste = (e) => {
      const item = [...(e.clipboardData?.items || [])].find((x) => x.kind === 'file' && /^image\//i.test(x.type));
      if (!item) return;
      const file = item.getAsFile();
      if (file) { e.preventDefault(); load(file); }
    };
    document.addEventListener('paste', onPaste);
    root.addEventListener('sak:unmount', () => {
      document.removeEventListener('paste', onPaste);
      source?.release();
      source = null;
    });

    paddingInput.addEventListener('input', () => {
      s.padding = Number(paddingInput.value);
      paddingChip.textContent = `${num(Number(paddingInput.value))} %`;
      render();
    });
    radiusInput.addEventListener('input', () => {
      s.radius = Number(radiusInput.value);
      radiusChip.textContent = `${num(Number(radiusInput.value))} %`;
      render();
    });
    bgInput.addEventListener('input', () => { s.background = bgInput.value; render(); });
    transparentInput.addEventListener('change', () => { s.transparent = transparentInput.checked; render(); });
    themeInput.addEventListener('input', () => { s.themeColor = themeInput.value; renderSnippets(); });
    nameInput.addEventListener('input', () => { s.name = nameInput.value; renderSnippets(); });
    shortInput.addEventListener('input', () => { s.shortName = shortInput.value; renderSnippets(); });
    pathInput.addEventListener('input', () => { s.path = pathInput.value; renderSnippets(); });
    pathInput.addEventListener('blur', () => { pathInput.value = safePath(pathInput.value); s.path = pathInput.value; renderSnippets(); });

    /* -------------------------------- layout ----------------------------- */
    const imagePanel = h('div.stack', {},
      wbGroup(null, h('button.btn', { type: 'button', icon: 'image', onclick: pick }, t('fav.other'))),
      h('p.wb-note', { text: t('fav.privacy') }));
    const stylePanel = h('div.stack', {},
      wbGroup(null,
        h('div.stack.tight', {}, field(t('fav.padding'), paddingInput), h('div.row', {}, paddingChip)),
        h('div.stack.tight', {}, field(t('fav.radius'), radiusInput), h('div.row', {}, radiusChip))),
      wbGroup(null,
        h('div.grid2', {},
          h('div.stack.tight', {},
            field(t('fav.background'), bgInput),
            h('label.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', fontSize: '13px' } },
              transparentInput, h('span', { text: t('fav.transparent') }))),
          field(t('fav.themeColor'), themeInput)),
        h('p.wb-note', { text: t('fav.themeColorHint') })));
    const manifestPanel = h('div.stack', {},
      field(t('fav.name'), nameInput),
      field(t('fav.shortName'), shortInput),
      field(t('fav.path'), pathInput, t('fav.pathHint')));
    const filesPanel = h('div.stack', {},
      h('p.wb-note', { text: t('fav.icoHint', { sizes: ICO_SIZES.join(', ') }) }),
      fileBox);
    const codePanel = h('div.stack', {},
      wbGroup('HTML',
        htmlOut,
        h('div.row', {}, h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(htmlOut.value) }, t('ui.copy')))),
      wbGroup(MANIFEST_FILE,
        manifestOut,
        h('div.row', {}, h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(manifestOut.value) }, t('ui.copy')))));

    const previewArea = h('div.wb-flow', { hidden: true, style: { flex: '1 1 auto', alignItems: 'center', justifyContent: 'center' } },
      previewBox,
      h('p.wb-note', { text: t('fav.previewHint'), style: { textAlign: 'center' } }));

    const wb = workbench({
      id: 'favicon',
      railWidth: 340,
      sections: [
        { id: 'image', label: t('wb.sec.image'), icon: 'image', body: imagePanel },
        { id: 'style', label: t('wb.sec.style'), icon: 'palette', body: stylePanel },
        { id: 'manifest', label: t('fav.secManifest'), icon: 'braces', body: manifestPanel },
        { id: 'files', label: t('wb.sec.file'), icon: 'download', body: filesPanel },
        { id: 'code', label: t('fav.secCode'), icon: 'code', body: codePanel },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'download', onclick: () => saveIco() }, ICO_FILE),
        h('button.btn', { type: 'button', icon: 'download', onclick: () => saveManifest() }, MANIFEST_FILE),
      ],
      bar: status,
      stageScroll: 'scroll',
      stage: h('div', { style: { minHeight: '100%', display: 'flex', flexDirection: 'column' } }, drop, fileInput, previewArea),
    });
    for (const ev of ['dragenter', 'dragover']) wb.stage.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) wb.stage.addEventListener(ev, () => wb.el.classList.remove('is-drop'));
    wb.stage.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file) load(file);
    });
    root.append(wb.el);

    previewBox.append(...PREVIEW_SIZES.map(previewTile));
    fileBox.append(...ASSETS.map(assetCard));
    render();
  },
};
