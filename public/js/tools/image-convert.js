/* Images: convert, resize, and above all read then remove the metadata.

   Taking the GPS fix out of a holiday photo is the sort of thing people hand
   to the first website that offers it. Here the file never leaves the tab:
   the browser decodes it, a canvas re-encodes it, and the bytes that come out
   are walked one last time to prove no metadata block survived — the proof
   being `metadataSegments()`, the same function the tests use.

   Everything a file says is put on screen with `textContent`. An EXIF string
   is written by whoever made the file, and this tool is exactly the sort of
   place where a hostile one would be pointed. */

import { h, field, bytes as fmtBytes, download, toast, segmented } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  MAX_FILE, MAX_DIMENSION, MAX_PIXELS, OUTPUT_FORMATS, MIME, isLossy,
  detectFormat, readMetadata, metadataSegments, stripMetadata,
  orientationTransform, orientedSize, computeResize, resampleSteps,
  checkSize, clampQuality, outputName, withOrientation,
} from '../lib/image-meta.js';

const MAX_FILES = 40;
const RESIZE_MODES = ['none', 'width', 'height', 'percent'];

export default {
  id: 'image-convert',
  mount(root) {
    const { s } = store('tool.image-convert', {
      format: 'jpeg', quality: 85, mode: 'none',
      width: 1600, height: 1200, percent: 50, keepRatio: true,
    });
    if (!OUTPUT_FORMATS.includes(s.format)) s.format = 'jpeg';
    if (!RESIZE_MODES.includes(s.mode)) s.mode = 'none';

    /** One entry per dropped file. `url` is a blob: URL we own and revoke. */
    let items = [];
    let running = false;

    /* -------------------------------- DOM -------------------------------- */
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'image' }),
      h('strong', { text: t('ic.dropTitle') }),
      h('span.wb-empty-hint', { text: t('ic.dropHint') }));

    const fileInput = h('input', {
      type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' },
    });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const list = h('div.stack');

    const say = (text, kind = '') => status.replaceChildren(text ? h('span.chip', { class: kind, text }) : '');

    /* ------------------------------ settings ----------------------------- */
    const qualityInput = h('input', {
      type: 'range', min: '5', max: '100', step: '1', value: String(s.quality), style: { width: '100%' },
    });
    const qualityChip = h('span.chip.accent', { text: `${s.quality} %` });
    const qualityRow = h('div.stack.tight', {},
      h('div.row', {}, h('span.chip', { text: t('ic.quality') }), qualityChip), qualityInput);

    const widthInput = h('input', { type: 'number', min: '1', max: String(MAX_DIMENSION), value: String(s.width) });
    const heightInput = h('input', { type: 'number', min: '1', max: String(MAX_DIMENSION), value: String(s.height) });
    const percentInput = h('input', { type: 'number', min: '1', max: '1000', value: String(s.percent) });
    const widthRow = field(t('ic.width'), widthInput);
    const heightRow = field(t('ic.height'), heightInput);
    const percentRow = field(t('ic.percent'), percentInput);

    const ratioBox = h('input', { type: 'checkbox', checked: !!s.keepRatio });

    const formatPicker = segmented(
      OUTPUT_FORMATS.map((id) => ({ value: id, label: t(`ic.fmt.${id}`) })), s.format,
      (id) => { s.format = id; refreshSettings(); },
    );
    const modePicker = segmented(
      RESIZE_MODES.map((id) => ({ value: id, label: t(`ic.mode.${id}`) })), s.mode,
      (id) => { s.mode = id; refreshSettings(); },
    );

    function refreshSettings() {
      qualityRow.style.display = isLossy(s.format) ? '' : 'none';
      widthRow.style.display = (s.mode === 'width' || (s.mode === 'height' && !s.keepRatio)) ? '' : 'none';
      heightRow.style.display = (s.mode === 'height' || (s.mode === 'width' && !s.keepRatio)) ? '' : 'none';
      percentRow.style.display = s.mode === 'percent' ? '' : 'none';
      ratioRow.style.display = (s.mode === 'width' || s.mode === 'height') ? '' : 'none';
    }

    qualityInput.addEventListener('input', () => {
      s.quality = Number(qualityInput.value) || 85;
      qualityChip.textContent = `${s.quality} %`;
    });
    widthInput.addEventListener('change', () => { s.width = Math.max(1, Number(widthInput.value) || 1); });
    heightInput.addEventListener('change', () => { s.height = Math.max(1, Number(heightInput.value) || 1); });
    percentInput.addEventListener('change', () => { s.percent = Math.max(1, Number(percentInput.value) || 1); });
    ratioBox.addEventListener('change', () => { s.keepRatio = ratioBox.checked; refreshSettings(); });

    const ratioRow = h('label.switch', {}, ratioBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('ic.keepRatio') }));

    const runBtn = h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: () => runAll() }, t('ic.run'));
    const clearBtn = h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: () => clearAll() }, t('ic.clear'));

    /* ------------------------------ rendering ---------------------------- */
    const chip = (text, kind = '') => h('span.chip', { class: kind, text });

    function metaTable(entries, title) {
      if (!entries.length) return null;
      const rows = entries.slice(0, 300).map((e) => h('tr', {},
        h('td', { text: e.name, style: { color: e.sensitive ? 'var(--danger)' : 'var(--fg-muted)', whiteSpace: 'nowrap' } }),
        h('td', { text: e.text || '' , style: { wordBreak: 'break-word' } }),
        h('td', {}, e.sensitive ? chip(t('ic.sensitive'), 'danger') : ''),
      ));
      return h('details', {},
        h('summary', { text: t('ic.group', { group: title, n: entries.length }) }),
        h('div', { style: { overflowX: 'auto' } },
          h('table.table', {}, h('tbody', {}, ...rows))));
    }

    function renderItem(item) {
      const card = h('section.card');
      const body = h('div.card-body.stack.tight');
      card.append(body);

      const head = h('div.row', {}, chip(item.name), chip(item.sourceFormat || t('ic.unknownFormat')), chip(fmtBytes(item.size)));
      if (item.srcWidth) head.append(chip(`${num(item.srcWidth)} × ${num(item.srcHeight)} px`));
      if (item.report?.orientation && item.report.orientation !== 1) {
        head.append(chip(t('ic.orientation', { n: item.report.orientation }), 'accent'));
      }
      body.append(head);

      if (item.error) {
        body.append(h('p.chip.danger', { text: item.error }));
        return card;
      }

      const preview = h('div.row', { style: { alignItems: 'flex-start', gap: 'var(--sp-3)', flexWrap: 'wrap' } });
      if (item.url) {
        preview.append(h('img', {
          src: item.url, alt: '',
          style: { maxWidth: '160px', maxHeight: '120px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-soft)' },
        }));
      }
      body.append(preview);

      /* ---- what the file says about its owner ---- */
      const report = item.report;
      if (report) {
        const summary = h('div.row', {});
        if (!report.hasMetadata) summary.append(chip(t('ic.noMetadata'), 'ok'));
        else {
          summary.append(chip(t('ic.blocks', { n: report.segments.filter((x) => x.kind !== 'structure').length })));
          if (report.sensitiveCount) summary.append(chip(t('ic.sensitiveCount', { n: report.sensitiveCount }), 'danger'));
        }
        if (report.gps) summary.append(chip(t('ic.gps', { pos: report.gps.text }), 'danger'));
        for (const w of report.warnings) summary.append(chip(t(`ic.warn.${w}`), 'warn'));
        body.append(summary);

        const tables = [
          metaTable(report.exif, 'EXIF'),
          metaTable(report.xmp, 'XMP'),
          metaTable(report.iptc, 'IPTC'),
        ].filter(Boolean);
        if (tables.length) body.append(h('div.stack.tight', {}, ...tables));
      }

      /* ---- the result ---- */
      if (item.outBlob) {
        const delta = item.size ? Math.round((item.outBlob.size / item.size) * 100) : 100;
        const outRow = h('div.row', {},
          chip(t('ic.result'), 'accent'),
          chip(`${num(item.outWidth)} × ${num(item.outHeight)} px`),
          chip(fmtBytes(item.outBlob.size)),
          chip(t('ic.ratio', { pct: delta })),
          item.outClean ? chip(t('ic.verifiedClean'), 'ok') : chip(t('ic.notClean'), 'danger'),
          h('button.btn.sm', {
            type: 'button', icon: 'download',
            onclick: () => download(item.outName, item.outBlob, MIME.get(item.outFormat) || 'application/octet-stream'),
          }, t('ic.download')),
        );
        body.append(outRow);
      } else if (item.pending) {
        body.append(h('div.row', {}, chip(t('ic.working'))));
      }
      return card;
    }

    function render() {
      list.replaceChildren(...items.map(renderItem));
      runBtn.disabled = running || items.length === 0;
      clearBtn.disabled = items.length === 0;
      drop.style.display = items.length ? 'none' : '';
      list.style.display = items.length ? '' : 'none';
      const done = items.filter((i) => i.outBlob);
      if (done.length > 1) {
        list.append(h('div.row', {}, h('button.btn.sm', {
          type: 'button', icon: 'download',
          onclick: () => { for (const i of done) download(i.outName, i.outBlob, MIME.get(i.outFormat) || 'application/octet-stream'); },
        }, t('ic.downloadAll', { n: done.length }))));
      }
    }

    /* ------------------------------ pipeline ----------------------------- */
    const revoke = (item) => {
      if (item.url) { URL.revokeObjectURL(item.url); item.url = null; }
    };

    function clearAll() {
      for (const item of items) revoke(item);
      items = [];
      say('');
      render();
    }

    /** Lets the browser paint between two files: a batch must not freeze the tab. */
    const breathe = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

    async function addFiles(fileList) {
      const files = [...(fileList || [])].filter((f) => f && f.size >= 0);
      if (!files.length) return;
      if (items.length + files.length > MAX_FILES) {
        say(t('ic.tooManyFiles', { n: MAX_FILES }), 'danger');
        files.length = Math.max(0, MAX_FILES - items.length);
      }
      for (const file of files) {
        const item = {
          file, name: file.name || 'image', size: file.size,
          sourceFormat: null, report: null, url: null,
          srcWidth: 0, srcHeight: 0, error: null, pending: false,
          outBlob: null, outName: '', outFormat: s.format, outWidth: 0, outHeight: 0, outClean: false,
        };
        items.push(item);
        await inspect(item);
        render();
        await breathe();
      }
      say(t('ic.loaded', { n: items.length }), 'ok');
    }

    /** Reads the container and its metadata — no decoding yet. */
    async function inspect(item) {
      try {
        if (item.size > MAX_FILE) { item.error = t('ic.tooBig', { size: fmtBytes(item.size) }); return; }
        const raw = new Uint8Array(await item.file.arrayBuffer());
        item.sourceFormat = detectFormat(raw);
        if (!item.sourceFormat) { item.error = t('ic.notAnImage'); return; }
        item.report = readMetadata(raw);
        item.url = URL.createObjectURL(item.file);
        const size = await intrinsicSize(item.url);
        const guard = checkSize({ bytes: item.size, width: size.width, height: size.height });
        if (!guard.ok) {
          item.error = t(`ic.guard.${guard.reason}`, { max: num(MAX_DIMENSION), px: num(Math.round(MAX_PIXELS / 1e6)) });
          return;
        }
        item.srcWidth = size.width;
        item.srcHeight = size.height;
      } catch {
        item.error = t('ic.readFailed');
      }
    }

    /* An <img> reports the intrinsic size without us having to decode into a
       canvas first — which is what lets a bomb be refused before it costs
       anything. The size it reports is the one the browser will hand to the
       canvas, orientation already applied or not: that is exactly the size the
       resize arithmetic has to work from. */
    const intrinsicSize = (url) => new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => reject(new Error('decode'));
      img.src = url;
    });

    /* Current browsers apply the EXIF orientation themselves, and ignore
       `imageOrientation: 'none'` — so applying our own transform on top would
       rotate the picture twice. There is no flag that answers the question, so
       we ask it: a 2×1 JPEG tagged "rotate 90°" comes back 1×2 when the
       browser rotates, 2×1 when it does not. Asked once, then remembered. */
    let bakesOrientation = null;
    async function browserBakesOrientation() {
      if (bakesOrientation !== null) return bakesOrientation;
      bakesOrientation = false;
      try {
        const probe = document.createElement('canvas');
        probe.width = 2;
        probe.height = 1;
        probe.getContext('2d').fillRect(0, 0, 2, 1);
        const flat = await new Promise((resolve) => probe.toBlob(resolve, 'image/jpeg', 0.5));
        if (!flat) return bakesOrientation;
        const tagged = withOrientation(new Uint8Array(await flat.arrayBuffer()), 6);
        const size = await measure(new Blob([tagged], { type: 'image/jpeg' }));
        bakesOrientation = size.height > size.width;
      } catch { /* the conservative answer is already in place */ }
      return bakesOrientation;
    }

    const measure = async (blob) => {
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(blob);
        const size = { width: bitmap.width, height: bitmap.height };
        if (bitmap.close) bitmap.close();
        return size;
      }
      const url = URL.createObjectURL(blob);
      try { return await intrinsicSize(url); } finally { URL.revokeObjectURL(url); }
    };

    async function decode(item) {
      if (typeof createImageBitmap === 'function') {
        try { return await createImageBitmap(item.file); } catch { /* fall through */ }
      }
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('decode'));
        img.src = item.url;
      });
    }

    function drawPipeline(source, orientation, target) {
      const srcW = source.naturalWidth || source.width;
      const srcH = source.naturalHeight || source.height;
      const base = orientedSize(orientation, srcW, srcH);

      let canvas = document.createElement('canvas');
      canvas.width = base.width;
      canvas.height = base.height;
      let g = canvas.getContext('2d');
      if (!g) throw new Error('no-2d');
      const m = orientationTransform(orientation, srcW, srcH);
      g.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
      g.drawImage(source, 0, 0);
      g.setTransform(1, 0, 0, 1, 0, 0);

      // Down to the target by halves: a single big downscale aliases badly.
      for (const step of resampleSteps(base.width, base.height, target.width, target.height)) {
        if (step.width === canvas.width && step.height === canvas.height) continue;
        const next = document.createElement('canvas');
        next.width = step.width;
        next.height = step.height;
        const ng = next.getContext('2d');
        if (!ng) throw new Error('no-2d');
        ng.imageSmoothingEnabled = true;
        ng.imageSmoothingQuality = 'high';
        ng.drawImage(canvas, 0, 0, step.width, step.height);
        canvas = next;
        g = ng;
      }
      return canvas;
    }

    const toBlob = (canvas, mime, quality) => new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), mime, quality);
    });

    async function convert(item) {
      if (item.error) return;
      item.pending = true;
      item.outBlob = null;
      try {
        // When the browser has already baked the tag in, the pixels are
        // upright and `srcWidth/srcHeight` are the oriented ones: there is
        // nothing left to rotate.
        const tag = item.report?.orientation || 1;
        const orientation = (await browserBakesOrientation()) ? 1 : tag;
        const base = orientedSize(orientation, item.srcWidth, item.srcHeight);
        const target = computeResize({
          mode: s.mode, width: s.width, height: s.height, percent: s.percent,
          srcWidth: base.width, srcHeight: base.height, keepRatio: !!s.keepRatio,
        });
        if (target.invalid) { item.error = t('ic.badResize'); return; }

        const source = await decode(item);
        const canvas = drawPipeline(source, orientation, target);
        if (source.close) source.close();

        const format = s.format;
        const mime = MIME.get(format);
        let blob = await toBlob(canvas, mime, isLossy(format) ? clampQuality(s.quality) : undefined);
        // A browser that cannot write the asked-for format silently hands back
        // a PNG. Believing the label would mislabel the download.
        const written = detectFormat(new Uint8Array(await blob.slice(0, 32).arrayBuffer()));

        // Belt and braces: the canvas is not supposed to copy metadata across,
        // and this pass proves it rather than assuming it.
        const raw = new Uint8Array(await blob.arrayBuffer());
        const cleaned = stripMetadata(raw);
        blob = new Blob([cleaned.bytes], { type: mime });
        const check = new Uint8Array(await blob.arrayBuffer());
        item.outClean = metadataSegments(check).length === 0;
        item.outBlob = blob;
        item.outFormat = written || format;
        item.outName = outputName(item.name, item.outFormat, 'clean');
        item.outWidth = canvas.width;
        item.outHeight = canvas.height;
        if (target.clamped) item.error = null;
      } catch {
        item.error = t('ic.convertFailed');
      } finally {
        item.pending = false;
      }
    }

    async function runAll() {
      if (running || !items.length) return;
      running = true;
      render();
      say(t('ic.working'));
      for (const item of items) {
        item.pending = true;
        render();
        await breathe();
        await convert(item);
        render();
        await breathe();
      }
      running = false;
      const ok = items.filter((i) => i.outBlob).length;
      say(t('ic.done', { n: ok }), ok ? 'ok' : 'danger');
      render();
      if (ok) toast(t('ic.done', { n: ok }));
    }

    /* ------------------------------ wiring ------------------------------- */
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });

    root.addEventListener('sak:unmount', () => { for (const item of items) revoke(item); items = []; });

    const wb = workbench({
      id: 'image-convert',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          wbGroup(null, field(t('ic.format'), formatPicker), qualityRow),
          wbGroup(null,
            field(t('ic.resize'), modePicker),
            h('div.grid2', {}, widthRow, heightRow),
            percentRow,
            ratioRow)) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('ic.intro') }),
          h('p.wb-note', { text: t('ic.note') })) },
      ],
      actions: [h('button.btn', { type: 'button', icon: 'plus', onclick: pick }, t('ic.pick')), runBtn, clearBtn],
      bar: status,
      stage: h('div', { style: { position: 'relative', minHeight: '100%' } }, drop, fileInput, list),
      stageScroll: 'scroll',
    });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => addFiles(e.dataTransfer?.files));

    root.append(wb.el);

    refreshSettings();
    render();
  },
};
