/* Palette from an image: drop a picture, read its dominant colours.

   Three rules shape this file:

   - The image never leaves the tab and is never persisted. It is decoded, its
     pixels are counted, and the decoded copy is dropped; the `localStorage`
     only ever sees the settings (how many colours, which export, which
     prefix). When a `blob:` URL is needed at all — only on the browsers
     without `createImageBitmap` — it is revoked on both outcomes, load and
     error alike.
   - The resolution analysed is capped by sub-sampling (`samplePlan`): a
     24 Mpx photograph is read as a 0.24 Mpx copy of itself, which says the
     same thing about its dominant colours for a hundredth of the work.
   - The cut itself runs in a Web Worker, and the pixel buffer is transferred
     rather than copied.

   The palette logic proper is in `js/lib/palette.js`, outside the DOM, and the
   contrast is `js/lib/color.js`, the same one the Couleurs tool uses. */

import { h, field, copy, toast, bytes as fmtBytes } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { scriptURL } from '../trusted.js';
import { toHex } from '../lib/color.js';
import {
  LIMITS, FORMATS, samplePlan, describePalette, aaPairs, formatPalette, safePrefix,
} from '../lib/palette.js';

const PREVIEW_MAX = 260;                 // px, the preview's height
const PREVIEW_RATIO_MAX = 8;             // a panorama is not drawn 20 000 px wide
const fmtRatio = (r) => `${r.toFixed(2)}:1`;

/** Decodes a picture without ever putting its bytes on the network.
    `createImageBitmap` takes the Blob directly; the fallback needs a `blob:`
    URL, which is revoked whatever happens. */
function decodeImage(file) {
  if (typeof createImageBitmap === 'function') return createImageBitmap(file);
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const done = (fn, value) => { URL.revokeObjectURL(url); fn(value); };
    img.onload = () => done(resolve, img);
    img.onerror = () => done(reject, new Error('decode'));
    img.src = url;
  });
}

export default {
  id: 'palette',
  mount(root) {
    const { s } = store('tool.palette', { count: 6, format: 'hex', prefix: 'color' });
    const count = Math.min(LIMITS.maxColors, Math.max(LIMITS.minColors, Number(s.count) || 6));
    const format = FORMATS.includes(s.format) ? s.format : 'hex';

    /* ------------------------------- state ------------------------------- */
    let pixels = null;                 // Uint8ClampedArray of the sub-sampled image
    let swatches = [];
    let worker = null;
    let job = 0;

    const kill = () => { worker?.terminate(); worker = null; };

    /* -------------------------------- DOM -------------------------------- */
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'image' }),
      h('strong', { text: t('pal.dropTitle') }),
      h('span.wb-empty-hint', { text: t('pal.dropHint') }));

    const fileInput = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const preview = h('canvas', {
      style: {
        width: '100%', height: `min(${PREVIEW_MAX}px, 32vh)`, flex: 'none', display: 'none', objectFit: 'contain',
        borderRadius: 'var(--r-md)', background: 'var(--surface-2)', border: '1px solid var(--border-soft)',
      },
    });

    const countInput = h('input', { type: 'range', min: String(LIMITS.minColors), max: String(LIMITS.maxColors), step: '1', value: String(count) });
    const countChip = h('span.chip.accent', { text: t('pal.colors', { n: num(count) }) });
    const prefixInput = h('input', { type: 'text', spellcheck: 'false', value: safePrefix(s.prefix), placeholder: 'color' });

    const swatchBox = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 'var(--sp-3)' } });
    const out = h('textarea', { readonly: true, spellcheck: 'false', rows: '12', style: { fontFamily: 'var(--font-mono)', width: '100%' } });
    const pairBox = h('div.stack.tight');

    const formatSel = h('select', {}, ...FORMATS.map((id) => h('option', { value: id, text: t(`pal.fmt.${id}`), selected: id === format })));

    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    /* ------------------------------ rendering ---------------------------- */
    const badge = (label, ok) => h('span.chip', { class: ok ? 'ok' : 'danger', text: `${label} ${ok ? '✓' : '✗'}` });

    function swatchCard(sw) {
      const ink = toHex(sw.ink);
      const chip = h('button', {
        type: 'button', title: t('pal.clickCopy', { hex: sw.hex }), onclick: () => copy(sw.hex),
        style: {
          display: 'grid', placeItems: 'center', width: '100%', height: '76px', cursor: 'pointer',
          background: sw.hex, color: ink, border: '1px solid var(--border)', borderRadius: 'var(--r-md)',
          fontWeight: '600', fontSize: '14px', fontFamily: 'var(--font-mono)',
        },
      }, sw.hex);
      const line = (label, value) => h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
        h('span', { text: label, style: { minWidth: '44px', fontSize: '11.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
        h('code', { text: value, style: { flex: '1', minWidth: '0', fontSize: '12px', overflowWrap: 'anywhere' } }));
      return h('div.stack.tight', {
        style: { padding: 'var(--sp-3)', border: '1px solid var(--border-soft)', borderRadius: 'var(--r-md)', background: 'var(--surface-2)' },
      },
        chip,
        h('div.row', {}, h('span.chip', { text: t('pal.share', { pct: num(Math.round(sw.share * 1000) / 10) }) })),
        line('RGB', sw.rgbText),
        line('HSL', sw.hslText),
        h('div.row', { style: { gap: 'var(--sp-2)' } },
          h('span.chip', { text: t('pal.onWhite', { ratio: fmtRatio(sw.onWhite.ratio) }) }),
          badge('AA', sw.onWhite.aaNormal)),
        h('div.row', { style: { gap: 'var(--sp-2)' } },
          h('span.chip', { text: t('pal.onBlack', { ratio: fmtRatio(sw.onBlack.ratio) }) }),
          badge('AA', sw.onBlack.aaNormal)));
    }

    function renderPairs() {
      pairBox.replaceChildren();
      if (!swatches.length) return;
      const pairs = aaPairs(swatches);
      if (!pairs.length) { pairBox.appendChild(h('div.out', { text: t('pal.pairsEmpty') })); return; }
      for (const p of pairs) {
        pairBox.appendChild(h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'center' } },
          h('span', {
            text: t('pal.sample'),
            style: {
              padding: 'var(--sp-2) var(--sp-4)', borderRadius: 'var(--r-md)', background: p.bg, color: p.fg,
              border: '1px solid var(--border)', fontWeight: '600', minWidth: '150px',
            },
          }),
          h('code', { text: `${p.fg} / ${p.bg}`, style: { fontSize: '12px' } }),
          h('span.chip.accent', { text: fmtRatio(p.ratio) }),
          p.aaaNormal ? h('span.chip.ok', { text: 'AAA' }) : h('span.chip.ok', { text: 'AA' }),
          h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(`${p.fg} / ${p.bg}`) })));
      }
    }

    function renderExport() {
      out.value = swatches.length ? formatPalette(swatches, formatSel.value, prefixInput.value) : '';
    }

    function render() {
      swatchBox.replaceChildren(...swatches.map(swatchCard));
      renderExport();
      renderPairs();
    }

    /* ------------------------------- running ----------------------------- */
    function run() {
      if (!pixels) return;
      kill();
      const mine = ++job;
      say(t('pal.working'));
      worker = new Worker(scriptURL('/js/workers/palette-worker.js'), { type: 'module' });
      worker.onerror = () => { if (mine === job) { kill(); say(t('pal.err.failed'), 'err'); } };
      worker.onmessage = (e) => {
        if (mine !== job) return;
        const msg = e.data || {};
        kill();
        if (msg.kind !== 'done') { say(t(`pal.err.${msg.code}`) || t('pal.err.failed'), 'err'); return; }
        swatches = describePalette(Array.isArray(msg.colors) ? msg.colors : []);
        say(t('pal.analysed', { pixels: num(msg.pixels), distinct: num(msg.distinct) }));
        render();
      };
      // A copy is transferred: the original stays here so that moving the
      // slider does not mean decoding the picture all over again.
      const buffer = pixels.slice().buffer;
      worker.postMessage({ id: mine, buffer, count: Number(countInput.value) }, [buffer]);
    }

    async function load(file) {
      if (!file) return;
      if (!/^image\//i.test(file.type || '')) { say(t('pal.err.notImage'), 'err'); return; }
      if (file.size > LIMITS.maxBytes) { say(t('pal.err.tooBig', { max: fmtBytes(LIMITS.maxBytes) }), 'err'); return; }
      say(t('pal.decoding'));
      let bitmap;
      try { bitmap = await decodeImage(file); } catch { say(t('pal.err.decode'), 'err'); return; }

      const w = bitmap.width || bitmap.naturalWidth, hgt = bitmap.height || bitmap.naturalHeight;
      let plan;
      try { plan = samplePlan(w, hgt); } catch { say(t('pal.err.badSize'), 'err'); bitmap.close?.(); return; }

      const canvas = document.createElement('canvas');
      canvas.width = plan.width; canvas.height = plan.height;
      const g = canvas.getContext('2d', { willReadFrequently: true });
      if (!g) { say(t('pal.err.decode'), 'err'); bitmap.close?.(); return; }
      g.drawImage(bitmap, 0, 0, plan.width, plan.height);

      // The preview is drawn from the same decoded image, then the image is
      // released: nothing of the picture survives past this function.
      // A panorama would otherwise ask for a canvas thousands of pixels wide
      // for a 260 px tall preview: the ratio is honoured up to a cap.
      const ratio = Math.min(PREVIEW_RATIO_MAX, Math.max(1 / PREVIEW_RATIO_MAX, w / hgt));
      preview.width = Math.max(1, Math.round(PREVIEW_MAX * ratio));
      preview.height = PREVIEW_MAX;
      preview.getContext('2d')?.drawImage(bitmap, 0, 0, preview.width, preview.height);
      preview.style.display = '';
      drop.style.display = 'none';
      swatchGroup.hidden = false;
      otherBtn.disabled = false;
      bitmap.close?.();

      try { pixels = g.getImageData(0, 0, plan.width, plan.height).data; } catch { say(t('pal.err.decode'), 'err'); return; }
      say(t('pal.loaded', { w: num(w), h: num(hgt), size: fmtBytes(file.size) }));
      run();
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
    root.addEventListener('sak:unmount', () => { document.removeEventListener('paste', onPaste); kill(); pixels = null; });

    countInput.addEventListener('input', () => {
      const n = Number(countInput.value);
      s.count = n;
      countChip.textContent = t('pal.colors', { n: num(n) });
    });
    countInput.addEventListener('change', () => run());

    formatSel.addEventListener('change', () => { s.format = formatSel.value; renderExport(); });
    prefixInput.addEventListener('input', () => { s.prefix = prefixInput.value; renderExport(); });

    /* -------------------------------- layout ----------------------------- */
    const swatchGroup = wbGroup(t('pal.swatches'), swatchBox);
    swatchGroup.hidden = true;
    const otherBtn = h('button.btn', { type: 'button', icon: 'image', disabled: true, onclick: pick }, t('pal.other'));
    const copyOut = () => (out.value ? copy(out.value) : toast(t('ui.nothingToCopy'), 'err'));

    const imagePanel = h('div.stack', {},
      wbGroup(null, otherBtn),
      h('p.wb-note', { text: t('pal.privacy') }));
    const settingsPanel = h('div.stack', {},
      h('div.stack.tight', {}, field(t('pal.count'), countInput), h('div.row', {}, countChip)),
      field(t('pal.prefix'), prefixInput, t('pal.prefixHint')));
    const exportPanel = h('div.stack', {}, field(t('pal.format'), formatSel), out);
    const pairsPanel = h('div.stack', {},
      h('p.wb-note', { text: t('pal.pairsHint') }),
      pairBox);

    const wb = workbench({
      id: 'palette',
      railWidth: 340,
      sections: [
        { id: 'image', label: t('wb.sec.image'), icon: 'image', body: imagePanel },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: settingsPanel },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: exportPanel },
        { id: 'pairs', label: t('pal.secPairs'), icon: 'eye', body: pairsPanel },
      ],
      actions: h('button.btn.primary', { type: 'button', icon: 'copy', onclick: copyOut }, t('ui.copy')),
      bar: status,
      stageScroll: 'scroll',
      stage: h('div.wb-flow', {}, drop, fileInput, preview, swatchGroup),
    });
    for (const ev of ['dragenter', 'dragover']) wb.stage.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) wb.stage.addEventListener(ev, () => wb.el.classList.remove('is-drop'));
    wb.stage.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file) load(file);
    });
    root.append(wb.el);
  },
};
