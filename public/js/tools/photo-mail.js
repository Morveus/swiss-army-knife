/* Photo for an email: in one gesture, a photo that weighs under the limit and
   says nothing about where or when it was taken.

   Pick one or more photos (the phone's photo picker works too): each one is
   decoded, turned upright from its EXIF orientation, then re-encoded as a JPEG
   by a canvas, which carries no metadata across. The size search in
   `lib/photo-mail.js` finds the largest picture under the target, giving up
   size first and quality only as a last resort. The bytes that come out are
   walked one last time, and the "clean" chip is read from them.

   Nothing leaves the tab. Everything the file says is put on screen with
   `textContent`, never parsed as markup. */

import { h, field, download, toast, segmented } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  MAX_FILE, MAX_DIMENSION, MAX_PIXELS, detectFormat, checkSize, orientedSize,
} from '../lib/image-meta.js';
import {
  DEFAULT_TARGET, DEFAULT_QUALITY, QUALITY_FLOOR, TARGET_PRESETS,
  clampTarget, clampQualityPoints, fitUnderTarget, neutralName, decimalSize,
  metadataSummary, finalizeJpeg,
} from '../lib/photo-mail.js';
import {
  intrinsicSize, browserBakesOrientation, decodeImage, orientedCanvas, resampleCanvas,
  canvasToBlob, breathe,
} from '../image-canvas.js';

const MAX_FILES = 30;

export default {
  id: 'photo-mail',
  mount(root) {
    const { s } = store('tool.photo-mail', { target: DEFAULT_TARGET, quality: DEFAULT_QUALITY, name: 'photo' });
    s.target = clampTarget(s.target);
    s.quality = clampQualityPoints(s.quality);
    if (typeof s.name !== 'string') s.name = 'photo';

    /** One entry per photo. `url` and `outUrl` are blob: URLs we own and revoke. */
    let items = [];
    let running = false;
    let again = false;

    const size = (n) => {
      const d = decimalSize(n);
      return `${num(d.value)} ${t(`pm.unit.${d.unit}`)}`;
    };
    const chip = (text, kind = '') => h('span.chip', { class: kind, text });

    /* -------------------------------- DOM -------------------------------- */
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'mail' }),
      h('strong', { text: t('pm.dropTitle') }),
      h('span.wb-empty-hint', { text: t('pm.dropHint') }));
    const fileInput = h('input', {
      type: 'file', accept: 'image/*,.heic,.heif', multiple: true, style: { display: 'none' },
    });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const list = h('div.stack');
    const say = (text, kind = '') => status.replaceChildren(text ? chip(text, kind) : '');

    /* ------------------------------ settings ----------------------------- */
    const presetValues = TARGET_PRESETS.map(String);
    const targetPicker = segmented(
      TARGET_PRESETS.map((v) => ({ value: String(v), label: size(v) })),
      presetValues.includes(String(s.target)) ? String(s.target) : '',
      (v) => { customInput.value = String(clampTarget(Number(v)) / 1000); setTarget(Number(v)); },
    );
    const customInput = h('input', {
      type: 'number', min: '50', max: '50000', step: '10', inputmode: 'numeric', value: String(s.target / 1000),
    });
    /* A setting that did not change re-encodes nothing: leaving the field
       fires `change` again, and a redo would swallow the tap on Download. */
    function setTarget(bytes) {
      const next = clampTarget(bytes);
      [...targetPicker.children].forEach((b, i) => {
        b.setAttribute('aria-pressed', String(TARGET_PRESETS[i] === next));
      });
      if (next === s.target) return;
      s.target = next;
      rerun();
    }
    customInput.addEventListener('change', () => {
      setTarget(Number(customInput.value) * 1000);
      customInput.value = String(s.target / 1000);
    });

    const qualityInput = h('input', {
      type: 'range', min: String(QUALITY_FLOOR), max: '100', step: '1', value: String(s.quality), style: { width: '100%' },
    });
    const qualityChip = h('span.chip.accent', { text: `${s.quality} %` });
    let encodedQuality = s.quality;
    qualityInput.addEventListener('input', () => {
      s.quality = clampQualityPoints(qualityInput.value);
      qualityChip.textContent = `${s.quality} %`;
    });
    qualityInput.addEventListener('change', () => {
      if (s.quality === encodedQuality) return;
      encodedQuality = s.quality;
      rerun();
    });

    const nameInput = h('input', { type: 'text', value: s.name, maxlength: '60', autocomplete: 'off', spellcheck: 'false' });
    nameInput.addEventListener('input', () => {
      s.name = nameInput.value;
      items.forEach((item, i) => { if (item.outBlob) item.outName = neutralName(s.name, i, items.length); });
      render();
    });

    const runBtn = h('button.btn', { type: 'button', icon: 'refresh', onclick: () => rerun() }, t('pm.redo'));
    const downloadAllBtn = h('button.btn.primary', { type: 'button', icon: 'download', onclick: () => downloadAll() }, t('pm.downloadAll'));
    const shareAllBtn = h('button.btn', { type: 'button', icon: 'mail', onclick: () => share(items.filter((i) => i.outBlob)) }, t('pm.shareAll'));
    const clearBtn = h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: () => clearAll() }, t('pm.clear'));

    /* ------------------------------ sharing ------------------------------ */
    const asFile = (item) => new File([item.outBlob], item.outName, { type: 'image/jpeg' });
    const canShareFiles = (files) => {
      try { return typeof navigator.share === 'function' && !!navigator.canShare?.({ files }); } catch { return false; }
    };
    const shareProbe = (() => {
      try { return canShareFiles([new File([new Uint8Array(1)], 'photo.jpg', { type: 'image/jpeg' })]); } catch { return false; }
    })();

    async function share(ready) {
      if (!ready.length) return;
      const files = ready.map(asFile);
      if (!canShareFiles(files)) { toast(t('pm.shareUnavailable')); return; }
      try {
        await navigator.share({ files, title: files.length > 1 ? t('pm.shareTitleMany', { n: files.length }) : files[0].name });
      } catch (e) {
        if (e?.name !== 'AbortError') toast(t('pm.shareFailed'));
      }
    }

    function downloadAll() {
      for (const item of items) if (item.outBlob) download(item.outName, item.outBlob, 'image/jpeg');
    }

    /* ------------------------------ rendering ---------------------------- */
    function beforeRow(item) {
      const row = h('div.row', { style: { flexWrap: 'wrap' } }, chip(t('pm.before')), chip(size(item.size)));
      if (item.srcWidth) row.append(chip(`${num(item.srcWidth)} × ${num(item.srcHeight)} px`));
      const m = item.meta;
      if (m) {
        if (!m.known) row.append(chip(t('pm.metaUnknown', { fmt: String(m.format || '?').toUpperCase() }), 'warn'));
        else if (m.blocks === 0) row.append(chip(t('pm.metaNone'), 'ok'));
        else row.append(chip(t('pm.metaCount', { n: m.entries, blocks: m.blocks }), m.sensitive ? 'danger' : 'warn'));
        if (m.gps) row.append(chip(m.gpsText ? t('pm.gpsFound', { pos: m.gpsText }) : t('pm.gpsFoundNoPos'), 'danger'));
      }
      return row;
    }

    function afterRow(item) {
      const row = h('div.row', { style: { flexWrap: 'wrap' } },
        chip(t('pm.after'), 'accent'),
        chip(size(item.outBlob.size), item.fits ? 'ok' : 'danger'),
        chip(`${num(item.outWidth)} × ${num(item.outHeight)} px`),
        chip(t('pm.quality', { q: item.outQuality })),
      );
      if (item.outClean) {
        row.append(chip(t('pm.clean'), 'ok'));
        if (item.meta?.gps) row.append(chip(t('pm.gpsRemoved'), 'ok'));
      } else row.append(chip(t('pm.notClean'), 'danger'));
      return row;
    }

    function renderItem(item) {
      const body = h('div.card-body.stack.tight');
      const card = h('section.card', { 'data-photo': item.outBlob ? 'done' : (item.error ? 'error' : 'pending') }, body);
      body.append(h('div.row', { style: { flexWrap: 'wrap' } },
        chip(item.outName || neutralName(s.name, items.indexOf(item), items.length), 'accent')));

      const thumb = item.outUrl || item.url;
      const columns = h('div.row', { style: { alignItems: 'flex-start', gap: 'var(--sp-3)', flexWrap: 'wrap' } });
      if (thumb && !item.error) {
        columns.append(h('img', {
          src: thumb, alt: '',
          style: { maxWidth: '160px', maxHeight: '120px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-soft)' },
        }));
      }
      const facts = h('div.stack.tight', { style: { flex: '1 1 240px', minWidth: '0' } }, beforeRow(item));
      columns.append(facts);
      body.append(columns);

      if (item.error) {
        facts.append(h('p.chip.danger', { text: item.error }));
      } else if (item.outBlob) {
        facts.append(afterRow(item));
        if (!item.fits) facts.append(h('p.wb-note', { text: t('pm.tooHeavy', { target: size(s.target) }) }));
        const actions = h('div.row', { style: { flexWrap: 'wrap' } },
          h('button.btn.sm.primary', {
            type: 'button', icon: 'download', onclick: () => download(item.outName, item.outBlob, 'image/jpeg'),
          }, t('pm.download')));
        if (shareProbe) {
          actions.append(h('button.btn.sm', { type: 'button', icon: 'mail', onclick: () => share([item]) }, t('pm.share')));
        }
        facts.append(actions);
      } else {
        facts.append(h('div.row', {}, chip(item.pending ? t('pm.working') : t('pm.waiting'))));
      }
      return card;
    }

    function render() {
      list.replaceChildren(...items.map(renderItem));
      const done = items.filter((i) => i.outBlob).length;
      runBtn.disabled = running || items.length === 0;
      clearBtn.disabled = items.length === 0;
      downloadAllBtn.disabled = done === 0;
      shareAllBtn.disabled = done === 0;
      shareAllBtn.style.display = shareProbe ? '' : 'none';
      drop.style.display = items.length ? 'none' : '';
      list.style.display = items.length ? '' : 'none';
    }

    /* ------------------------------ pipeline ----------------------------- */
    const revoke = (item) => {
      if (item.url) { URL.revokeObjectURL(item.url); item.url = null; }
      if (item.outUrl) { URL.revokeObjectURL(item.outUrl); item.outUrl = null; }
    };

    function clearAll() {
      for (const item of items) revoke(item);
      items = [];
      say('');
      render();
    }

    async function addFiles(fileList) {
      const files = [...(fileList || [])].filter(Boolean);
      if (!files.length) return;
      if (items.length + files.length > MAX_FILES) {
        say(t('pm.tooManyFiles', { n: MAX_FILES }), 'danger');
        files.length = Math.max(0, MAX_FILES - items.length);
      }
      for (const file of files) {
        items.push({
          file, size: file.size, url: null, meta: null, srcWidth: 0, srcHeight: 0,
          error: null, inspected: false, unreadable: false, pending: false, outBlob: null, outUrl: null, outName: '',
          outWidth: 0, outHeight: 0, outQuality: 0, outClean: false, fits: false,
        });
      }
      render();
      await runAll(false);
    }

    /** Reads the container and its metadata, then the intrinsic size: no decoding yet. */
    async function inspect(item) {
      if (item.size > MAX_FILE) { item.error = t('pm.tooBig', { size: size(item.size) }); return; }
      const raw = new Uint8Array(await item.file.arrayBuffer());
      const format = detectFormat(raw);
      if (!format) { item.error = t('pm.notAnImage'); return; }
      item.meta = metadataSummary(raw);
      item.url = URL.createObjectURL(item.file);
      let dims;
      try { dims = await intrinsicSize(item.url); } catch {
        item.error = t(format === 'heic' ? 'pm.heicUnsupported' : 'pm.decodeFailed');
        return;
      }
      const guard = checkSize({ bytes: item.size, width: dims.width, height: dims.height });
      if (!guard.ok) {
        item.error = t(`ic.guard.${guard.reason}`, { max: num(MAX_DIMENSION), px: num(Math.round(MAX_PIXELS / 1e6)) });
        return;
      }
      item.srcWidth = dims.width;
      item.srcHeight = dims.height;
    }

    /* JPEG has no transparency: a PNG's clear pixels would come out black.
       They are laid on white instead, the way a mail client shows them. */
    function flatten(canvas) {
      const out = document.createElement('canvas');
      out.width = canvas.width;
      out.height = canvas.height;
      const g = out.getContext('2d');
      if (!g) throw new Error('no-2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, out.width, out.height);
      g.drawImage(canvas, 0, 0);
      return out;
    }

    async function convert(item) {
      const tag = item.meta?.orientation || 1;
      const orientation = (await browserBakesOrientation()) ? 1 : tag;
      const source = await decodeImage(item.file, item.url);
      let upright;
      try { upright = orientedCanvas(source, orientation); } finally { if (source.close) source.close(); }
      const base = orientedSize(1, upright.width, upright.height);

      const found = await fitUnderTarget({
        width: base.width, height: base.height, target: s.target, quality: s.quality,
        encode: async (width, height, quality) => {
          const canvas = flatten(resampleCanvas(upright, { width, height }));
          const blob = await canvasToBlob(canvas, 'image/jpeg', quality / 100);
          canvas.width = 0;
          const final = finalizeJpeg(new Uint8Array(await blob.arrayBuffer()));
          await breathe();
          return { size: final.bytes.length, final };
        },
      });
      upright.width = 0;

      const { final } = found.result;
      if (!final.jpeg) throw new Error('not-jpeg');
      item.outBlob = new Blob([final.bytes], { type: 'image/jpeg' });
      item.outUrl = URL.createObjectURL(item.outBlob);
      item.outClean = final.clean;
      item.outWidth = found.width;
      item.outHeight = found.height;
      item.outQuality = found.quality;
      item.fits = found.fits;
    }

    async function runAll(redo) {
      if (running) { again = true; return; }
      running = true;
      again = false;
      say(t('pm.working'));
      for (const item of items) {
        if (item.unreadable) continue;    // trying again changes nothing
        if (item.outBlob && !redo) continue;
        item.error = null;
        if (item.outUrl) { URL.revokeObjectURL(item.outUrl); item.outUrl = null; }
        item.outBlob = null;
        item.pending = true;
        render();
        await breathe();
        try {
          if (!item.inspected) {
            item.inspected = true;
            await inspect(item);
            item.unreadable = !!item.error;
          }
          if (!item.error) await convert(item);
        } catch {
          item.error = item.error || t('pm.convertFailed');
        }
        item.pending = false;
        render();
      }
      items.forEach((item, i) => { if (item.outBlob) item.outName = neutralName(s.name, i, items.length); });
      running = false;
      const ok = items.filter((i) => i.outBlob).length;
      say(ok ? t('pm.done', { n: ok }) : t('pm.noneDone'), ok ? 'ok' : 'danger');
      render();
      if (again) await runAll(true);
    }

    const rerun = () => { if (items.length) runAll(true); };

    /* ------------------------------ wiring ------------------------------- */
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });

    root.addEventListener('sak:unmount', () => { for (const item of items) revoke(item); items = []; });

    const wb = workbench({
      id: 'photo-mail',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          wbGroup(null,
            field(t('pm.target'), targetPicker),
            field(t('pm.customTarget'), customInput, t('pm.customHint'))),
          wbGroup(null, h('div.stack.tight', {},
            h('div.row', {}, h('span.chip', { text: t('pm.qualityLabel') }), qualityChip), qualityInput,
            h('p.wb-note', { text: t('pm.qualityHint', { floor: QUALITY_FLOOR }) }))),
          wbGroup(null, field(t('pm.name'), nameInput, t('pm.nameHint')))) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('pm.intro') }),
          h('p.wb-note', { text: t('pm.note') })) },
      ],
      actions: [
        h('button.btn', { type: 'button', icon: 'plus', onclick: pick }, t('pm.pick')),
        downloadAllBtn, shareAllBtn, runBtn, clearBtn,
      ],
      bar: status,
      stage: h('div', { style: { position: 'relative', minHeight: '100%' } }, drop, fileInput, list),
      stageScroll: 'scroll',
    });
    const zone = wb.stage;
    for (const ev of ['dragenter', 'dragover']) zone.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) zone.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    zone.addEventListener('drop', (e) => addFiles(e.dataTransfer?.files));

    root.append(wb.el);
    render();
  },
};
