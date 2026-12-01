/* Watermark: the same logo, on photo after photo, without an image editor and
   without handing the photo to a website.

   The logo is a preference, so it lives in `localStorage` as a data URI and is
   there again next time. The photo is not: it is read, drawn and forgotten —
   nothing about it is ever written down.

   Two things are worth knowing about how this is built:

   - an imported SVG never reaches storage as a document. It goes through the
     repository's own optimiser (`lib/svg.js`), which unconditionally removes
     `script`, the `on*` handlers, `foreignObject` and every external
     reference, and *then* it is rasterised into a PNG. What is kept is pixels.
     A document that cannot be parsed is refused, not patched;

   - the preview and the export share one arithmetic. `placeLogo`,
     `placeAtOffset` and `tilePositions` answer in the pixels of whatever image
     they are given, so the reduced preview and the full-resolution export ask
     the same functions the same questions and only differ by the number they
     pass in. The export is drawn on an off-screen canvas at the photo's own
     size, which is also what strips the EXIF — the canvas copies pixels, not
     metadata, and the orientation is applied to those pixels first. */

import { h, field, bytes as fmtBytes, download, toast, segmented, switchBox } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  LIMITS, ANCHORS, BLEND_MODES, OUTPUT_FORMATS, OUTPUT_MIME, ACCEPTED_MIMES,
  isAnchor, isBlendMode, clampNumber, clampOpacity, clampQuality, normalizeAngle,
  placeLogo, placeAtOffset, pointToOffset, tilePositions,
  parseHexColor, recolorPixels, parseImageDataUri, normalizeLibrary, normalizeLogo,
  serializeLibrary, parseLibrary, cleanName, newId, outputName,
} from '../lib/watermark.js';
import { optimizeSvg, SvgError, XmlError, toDataUri } from '../lib/svg.js';
import {
  readMetadata, orientationTransform, orientedSize, checkSize, withOrientation, detectFormat,
  MAX_FILE, MAX_DIMENSION, MAX_PIXELS,
} from '../lib/image-meta.js';

const MAX_PHOTOS = 20;
const PREVIEW_SIDE = 640;

export default {
  id: 'watermark',
  mount(root) {
    const { s, save } = store('tool.watermark', {
      logos: [], selected: '',
      anchor: 'bottom-right', free: false, xPct: 50, yPct: 50,
      marginPct: 4, scalePct: 20, rotation: 0, mirror: false,
      opacity: 70, blend: 'source-over',
      recolor: false, color: '#ffffff',
      tile: false, tileSpacing: 60, tileAngle: 30,
      format: 'jpeg', quality: 90,
    });

    /* Storage is not trusted either: it is the one place an attacker who got a
       foothold once can leave something behind for next time. */
    s.logos = normalizeLibrary(s.logos);
    if (!s.logos.some((l) => l.id === s.selected)) s.selected = s.logos[0]?.id || '';
    if (!isAnchor(s.anchor)) s.anchor = 'bottom-right';
    if (!isBlendMode(s.blend)) s.blend = 'source-over';
    if (!OUTPUT_FORMATS.includes(s.format)) s.format = 'jpeg';
    if (!parseHexColor(s.color)) s.color = '#ffffff';

    /** One entry per dropped photo. Never persisted. */
    let photos = [];
    let running = false;
    /** The selected logo, decoded once: `{ image, width, height }`. */
    let logoArt = null;

    const say = (text, kind = '') => status.replaceChildren(text ? h('span.chip', { class: kind, text }) : '');
    const chip = (text, kind = '') => h('span.chip', { class: kind, text });

    /* ------------------------------ the logo ----------------------------- */

    const logoInput = h('input', {
      type: 'file', accept: 'image/png,image/jpeg,image/webp,image/svg+xml', style: { display: 'none' },
    });
    const libInput = h('input', { type: 'file', accept: 'application/json,.json', style: { display: 'none' } });
    const logoList = h('div.row', { style: { flexWrap: 'wrap', alignItems: 'flex-start' } });
    const logoStatus = h('div.row');
    const saySvg = (text, kind = '') => logoStatus.replaceChildren(text ? chip(text, kind) : '');

    /** An `<img>` from a data URI, resolved once decoded. The URI has been
        through `parseImageDataUri`, so the attribute cannot be a scheme. */
    const loadImage = (uri) => new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('decode'));
      img.src = uri;
    });

    const readAsText = (file) => new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('read'));
      fr.readAsText(file);
    });

    const readAsDataUri = (file) => new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('read'));
      fr.readAsDataURL(file);
    });

    /** Draws an image into a PNG data URI, bounded by `LIMITS.rasterSide`. */
    function rasterize(image, side = LIMITS.rasterSide) {
      const w = image.naturalWidth || image.width || 0;
      const hgt = image.naturalHeight || image.height || 0;
      if (!w || !hgt) throw new Error('empty');
      const k = Math.min(1, side / Math.max(w, hgt));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * k));
      canvas.height = Math.max(1, Math.round(hgt * k));
      const g = canvas.getContext('2d');
      if (!g) throw new Error('no-2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(image, 0, 0, canvas.width, canvas.height);
      return { uri: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
    }

    async function importLogoFile(file) {
      if (!file) return;
      if (s.logos.length >= LIMITS.logos) { saySvg(t('wm.err.tooManyLogos', { n: LIMITS.logos }), 'danger'); return; }
      if (file.size > LIMITS.logoBytes) {
        saySvg(t('wm.err.logoTooBig', { max: fmtBytes(LIMITS.logoBytes) }), 'danger');
        return;
      }
      const mime = String(file.type || '').toLowerCase();
      const isSvg = mime === 'image/svg+xml' || /\.svg$/i.test(file.name || '');
      if (!isSvg && !ACCEPTED_MIMES.has(mime)) { saySvg(t('wm.err.logoType'), 'danger'); return; }

      try {
        let entry;
        if (isSvg) {
          // A document, therefore sanitised then flattened into pixels. The
          // optimiser always removes scripts, handlers, foreignObject and
          // external references — those passes are not options.
          const source = await readAsText(file);
          const clean = optimizeSvg(source, { removeComments: true, removeMetadata: true });
          const removed = clean.report.scripts + clean.report.events
            + clean.report.foreignObjects + clean.report.externals;
          const image = await loadImage(toDataUri(clean.svg, { base64: true }));
          const raster = rasterize(image);
          entry = normalizeLogo({
            id: newId(), name: cleanName(file.name), uri: raster.uri,
            width: raster.width, height: raster.height,
          });
          saySvg(removed ? t('wm.svgCleaned', { n: removed }) : t('wm.svgOk'), removed ? 'warn' : 'ok');
        } else {
          const uri = await readAsDataUri(file);
          const parsed = parseImageDataUri(uri);
          if (!parsed) { saySvg(t('wm.err.logoType'), 'danger'); return; }
          const image = await loadImage(parsed.uri);
          entry = normalizeLogo({
            id: newId(), name: cleanName(file.name), uri: parsed.uri,
            width: image.naturalWidth, height: image.naturalHeight,
          });
          saySvg('');
        }
        if (!entry) { saySvg(t('wm.err.logoType'), 'danger'); return; }
        s.logos = [...s.logos, entry];
        s.selected = entry.id;
        await selectLogo();
        renderLogos();
      } catch (err) {
        // The SVG parser says something useful about a malformed document;
        // anything else is a decoding failure and gets the generic message.
        const known = err instanceof SvgError || err instanceof XmlError;
        saySvg(known ? String(err.message) : t('wm.err.logoRead'), 'danger');
      }
    }

    async function selectLogo() {
      const logo = s.logos.find((l) => l.id === s.selected) || null;
      logoArt = null;
      if (logo) {
        try {
          const image = await loadImage(logo.uri);
          logoArt = {
            image,
            width: image.naturalWidth || logo.width || 1,
            height: image.naturalHeight || logo.height || 1,
          };
        } catch { logoArt = null; }
      }
      drawPreview();
    }

    function removeLogo(id) {
      s.logos = s.logos.filter((l) => l.id !== id);
      if (s.selected === id) s.selected = s.logos[0]?.id || '';
      selectLogo();
      renderLogos();
    }

    function renameLogo(id, value) {
      s.logos = s.logos.map((l) => (l.id === id ? { ...l, name: cleanName(value, l.name) } : l));
      save();
    }

    function renderLogos() {
      const cards = s.logos.map((logo) => {
        const active = logo.id === s.selected;
        const nameInput = h('input', {
          type: 'text', value: logo.name, maxlength: String(LIMITS.nameChars),
          style: { width: '130px', fontSize: '12px' },
          'aria-label': t('wm.logoName'),
        });
        nameInput.addEventListener('input', () => renameLogo(logo.id, nameInput.value));
        return h('div.stack.tight', {
          style: {
            padding: 'var(--sp-2)', borderRadius: 'var(--r-md)', gap: 'var(--sp-1)',
            border: `1px solid ${active ? 'var(--accent)' : 'var(--border-soft)'}`,
            background: active ? 'var(--surface-2)' : 'transparent',
          },
        },
        h('button.btn.sm.ghost', {
          type: 'button',
          style: { display: 'block', padding: '0', background: 'transparent', border: 'none' },
          'aria-pressed': active ? 'true' : 'false',
          onclick: () => { s.selected = logo.id; selectLogo(); renderLogos(); },
        }, h('img', {
          src: logo.uri, alt: logo.name,
          style: {
            width: '110px', height: '70px', objectFit: 'contain',
            // A transparent logo needs something behind it to be visible at all.
            background: 'repeating-conic-gradient(var(--surface-2) 0% 25%, var(--surface) 0% 50%) 50% / 12px 12px',
            borderRadius: 'var(--r-sm)',
          },
        })),
        nameInput,
        h('div.row', { style: { justifyContent: 'space-between', fontSize: '11px' } },
          chip(`${num(logo.width)} × ${num(logo.height)}`),
          h('button.btn.sm.ghost', { type: 'button', icon: 'trash', title: t('wm.deleteLogo'), onclick: () => removeLogo(logo.id) })));
      });
      logoList.replaceChildren(...cards);
      if (!s.logos.length) logoList.append(h('p', { style: { color: 'var(--fg-dim)', margin: '0' }, text: t('wm.noLogo') }));
      exportLibBtn.disabled = !s.logos.length;
    }

    function exportLibrary() {
      const json = serializeLibrary(s.logos);
      download('logos.json', json, 'application/json');
    }

    async function importLibrary(file) {
      if (!file) return;
      try {
        if (file.size > LIMITS.libraryChars) { saySvg(t('wm.err.tooBig'), 'danger'); return; }
        const text = await readAsText(file);
        const incoming = parseLibrary(text);
        // Merged, not replaced: importing a colleague's file must not throw
        // away what is already there.
        const known = new Set(s.logos.map((l) => l.id));
        const merged = [...s.logos];
        let added = 0;
        for (const logo of incoming) {
          if (known.has(logo.id) || merged.length >= LIMITS.logos) continue;
          merged.push(logo);
          known.add(logo.id);
          added++;
        }
        s.logos = merged;
        if (!s.logos.some((l) => l.id === s.selected)) s.selected = s.logos[0]?.id || '';
        await selectLogo();
        renderLogos();
        saySvg(t('wm.imported', { n: added }), added ? 'ok' : 'warn');
      } catch (err) {
        saySvg(err && err.message ? String(err.message) : t('wm.err.badFormat'), 'danger');
      }
    }

    const addLogoBtn = h('button.btn.sm', { type: 'button', icon: 'upload', onclick: () => logoInput.click() }, t('wm.addLogo'));
    const exportLibBtn = h('button.btn.sm.ghost', { type: 'button', icon: 'download', onclick: exportLibrary }, t('wm.exportLib'));
    const importLibBtn = h('button.btn.sm.ghost', { type: 'button', icon: 'upload', onclick: () => libInput.click() }, t('wm.importLib'));

    logoInput.addEventListener('change', () => { importLogoFile(logoInput.files?.[0]); logoInput.value = ''; });
    libInput.addEventListener('change', () => { importLibrary(libInput.files?.[0]); libInput.value = ''; });

    /* ---------------------------- the placement -------------------------- */

    const anchorGrid = h('div', {
      role: 'group', 'aria-label': t('wm.anchor'),
      style: { display: 'grid', gridTemplateColumns: 'repeat(3, 34px)', gap: '4px' },
    });
    const anchorButtons = new Map();
    for (const anchor of ANCHORS) {
      const btn = h('button.btn.sm.ghost', {
        type: 'button', title: t(`wm.anchor.${anchor}`), 'aria-label': t(`wm.anchor.${anchor}`),
        style: { padding: '0', height: '30px', minWidth: '0' },
        onclick: () => { s.anchor = anchor; s.free = false; refresh(); },
      }, h('span', {
        style: { display: 'block', width: '8px', height: '8px', borderRadius: '2px', background: 'currentColor' },
      }));
      anchorButtons.set(anchor, btn);
      anchorGrid.append(btn);
    }

    const slider = (key, min, max, step, format) => {
      const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(s[key]), style: { width: '100%' } });
      const label = h('span.chip.accent', { text: format(s[key]) });
      input.addEventListener('input', () => {
        s[key] = clampNumber(input.value, min, max, min);
        label.textContent = format(s[key]);
        drawPreview();
      });
      return { input, label, sync: () => { input.value = String(s[key]); label.textContent = format(s[key]); } };
    };

    const pct = (v) => `${Math.round(v)} %`;
    const deg = (v) => `${Math.round(v)}°`;

    const scale = slider('scalePct', 1, 100, 1, pct);
    const margin = slider('marginPct', 0, 45, 1, pct);
    const rotation = slider('rotation', 0, 359, 1, deg);
    const opacity = slider('opacity', 0, 100, 1, pct);
    const tileSpacing = slider('tileSpacing', 0, 300, 5, pct);
    const tileAngle = slider('tileAngle', 0, 359, 1, deg);
    const quality = slider('quality', 5, 100, 1, pct);

    const sliderRow = (labelText, ctl) => h('div.stack.tight', {},
      h('div.row', {}, h('span.chip', { text: labelText }), ctl.label), ctl.input);

    const mirrorRow = switchBox(t('wm.mirror'), !!s.mirror, (on) => { s.mirror = on; drawPreview(); });
    const recolorBox = h('input', { type: 'checkbox', checked: !!s.recolor });
    const colorInput = h('input', { type: 'color', value: s.color, 'aria-label': t('wm.color') });
    recolorBox.addEventListener('change', () => { s.recolor = recolorBox.checked; refresh(); });
    colorInput.addEventListener('input', () => {
      s.color = parseHexColor(colorInput.value) ? colorInput.value : '#ffffff';
      drawPreview();
    });
    const recolorRow = h('label.switch', {}, recolorBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('wm.recolor') }));
    const colorRow = field(t('wm.color'), colorInput);

    const tileBox = h('input', { type: 'checkbox', checked: !!s.tile });
    tileBox.addEventListener('change', () => { s.tile = tileBox.checked; refresh(); });
    const tileRow = h('label.switch', {}, tileBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('wm.tile') }));
    const tileSpacingRow = sliderRow(t('wm.tileSpacing'), tileSpacing);
    const tileAngleRow = sliderRow(t('wm.tileAngle'), tileAngle);

    const blendPicker = segmented(
      BLEND_MODES.map((id) => ({ value: id, label: t(`wm.blend.${id}`) })), s.blend,
      (id) => { if (isBlendMode(id)) { s.blend = id; drawPreview(); } },
    );
    const formatPicker = segmented(
      OUTPUT_FORMATS.map((id) => ({ value: id, label: t(`wm.fmt.${id}`) })), s.format,
      (id) => { s.format = id; refresh(); },
    );

    const anchorRow = field(t('wm.anchor'), anchorGrid, t('wm.anchorHint'));
    const marginRow = sliderRow(t('wm.margin'), margin);
    const qualityRow = sliderRow(t('wm.quality'), quality);

    function refresh() {
      for (const [anchor, btn] of anchorButtons) {
        const on = !s.free && anchor === s.anchor;
        btn.classList.toggle('active', on);
        btn.style.borderColor = on ? 'var(--accent)' : '';
        btn.style.color = on ? 'var(--accent)' : 'var(--fg-muted)';
      }
      anchorRow.style.opacity = s.tile ? '0.45' : '';
      marginRow.style.display = s.tile ? 'none' : '';
      tileSpacingRow.style.display = s.tile ? '' : 'none';
      tileAngleRow.style.display = s.tile ? '' : 'none';
      colorRow.style.display = s.recolor ? '' : 'none';
      qualityRow.style.display = s.format === 'jpeg' ? '' : 'none';
      freeChip.style.display = s.free && !s.tile ? '' : 'none';
      drawPreview();
    }

    const freeChip = h('span.chip.accent', { text: t('wm.freePosition') });
    const resetPosBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'refresh',
      onclick: () => { s.free = false; refresh(); },
    }, t('wm.resetPosition'));

    /* ----------------------------- the photos ---------------------------- */

    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'image' }),
      h('strong', { text: t('wm.dropTitle') }),
      h('span.wb-empty-hint', { text: t('wm.dropHint') }));
    // Photos but no logo yet: the work area says what is missing, and a click adds one.
    const noLogoBox = h('div.wb-empty', { role: 'button', tabindex: '0', style: { display: 'none' } },
      h('span.wb-empty-icon', { icon: 'upload' }),
      h('strong', { text: t('wm.addLogo') }),
      h('span.wb-empty-hint', { text: t('wm.noLogo') }));

    const photoInput = h('input', { type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' } });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const list = h('div.stack');

    const preview = h('canvas', {
      style: {
        maxWidth: '100%', maxHeight: '100%', borderRadius: 'var(--r-md)', border: '1px solid var(--border-soft)',
        touchAction: 'none', cursor: 'crosshair', display: 'block',
      },
    });
    const previewWrap = h('div', { style: { display: 'none', position: 'absolute', inset: '0', placeItems: 'center', padding: 'var(--sp-3)' } }, preview);
    const previewNote = h('p.wb-note', { text: t('wm.previewHint') });
    function showStage(photo) {
      drop.style.display = photo ? 'none' : '';
      noLogoBox.style.display = photo && !logoArt ? '' : 'none';
      previewWrap.style.display = photo && logoArt ? 'grid' : 'none';
    }

    const revoke = (photo) => { if (photo.url) { URL.revokeObjectURL(photo.url); photo.url = null; } };

    function clearPhotos() {
      for (const photo of photos) revoke(photo);
      photos = [];
      dropPreviewBase();
      say('');
      renderPhotos();
      drawPreview();
    }

    const breathe = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

    const intrinsicSize = (url) => new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => reject(new Error('decode'));
      img.src = url;
    });

    async function addPhotos(fileList) {
      const files = [...(fileList || [])];
      if (!files.length) return;
      if (photos.length + files.length > MAX_PHOTOS) {
        say(t('wm.tooManyPhotos', { n: MAX_PHOTOS }), 'danger');
        files.length = Math.max(0, MAX_PHOTOS - photos.length);
      }
      for (const file of files) {
        const photo = {
          file, name: file.name || 'image', size: file.size,
          url: null, width: 0, height: 0, orientation: 1,
          error: null, pending: false, outBlob: null, outName: '',
        };
        photos.push(photo);
        dropPreviewBase();
        await inspect(photo);
        renderPhotos();
        await breathe();
      }
      if (photos.length) say(t('wm.loaded', { n: photos.length }), 'ok');
      drawPreview();
    }

    async function inspect(photo) {
      try {
        if (photo.size > MAX_FILE) { photo.error = t('wm.err.photoTooBig', { size: fmtBytes(photo.size) }); return; }
        const raw = new Uint8Array(await photo.file.arrayBuffer());
        if (!detectFormat(raw)) { photo.error = t('wm.err.notAnImage'); return; }
        photo.orientation = readMetadata(raw)?.orientation || 1;
        photo.url = URL.createObjectURL(photo.file);
        const size = await intrinsicSize(photo.url);
        const guard = checkSize({ bytes: photo.size, width: size.width, height: size.height });
        if (!guard.ok) {
          photo.error = t('wm.err.guard', { max: num(MAX_DIMENSION), px: num(Math.round(MAX_PIXELS / 1e6)) });
          revoke(photo);
          return;
        }
        photo.width = size.width;
        photo.height = size.height;
      } catch {
        photo.error = t('wm.err.photoRead');
      }
    }

    function renderPhotos() {
      const cards = photos.map((photo) => {
        const head = h('div.row', {}, chip(photo.name), chip(fmtBytes(photo.size)));
        if (photo.width) head.append(chip(`${num(photo.width)} × ${num(photo.height)} px`));
        if (photo.orientation && photo.orientation !== 1) head.append(chip(t('wm.orientation', { n: photo.orientation }), 'accent'));
        const body = h('div.card-body.stack.tight', {}, head);
        if (photo.error) body.append(h('p.chip.danger', { text: photo.error }));
        else if (photo.pending) body.append(h('div.row', {}, chip(t('wm.working'))));
        else if (photo.outBlob) {
          body.append(h('div.row', {},
            chip(t('wm.result'), 'accent'),
            chip(fmtBytes(photo.outBlob.size)),
            chip(t('wm.exifStripped'), 'ok'),
            h('button.btn.sm', {
              type: 'button', icon: 'download',
              onclick: () => download(photo.outName, photo.outBlob, photo.outBlob.type || 'image/png'),
            }, t('wm.download'))));
        }
        return h('section.card', {}, body);
      });
      list.replaceChildren(...cards);
      runBtn.disabled = running || !photos.some((p) => !p.error) || !s.selected;
      clearBtn.disabled = !photos.length;
      const done = photos.filter((p) => p.outBlob);
      if (done.length > 1) {
        list.append(h('div.row', {}, h('button.btn.sm', {
          type: 'button', icon: 'download',
          onclick: () => { for (const p of done) download(p.outName, p.outBlob, p.outBlob.type || 'image/png'); },
        }, t('wm.downloadAll', { n: done.length }))));
      }
    }

    /* ------------------------------ drawing ------------------------------ */

    /* Current browsers apply the EXIF orientation themselves and ignore any
       request not to, so applying our own transform on top would rotate the
       photo twice. No flag answers the question, so we ask it: a 2×1 JPEG
       tagged "rotate 90°" comes back 1×2 when the browser rotates, 2×1 when
       it does not. Asked once, then remembered. */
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
        const size = await measure(new Blob([tagged], { type: 'image/jpeg' }));
        bakes = size.height > size.width;
      } catch { /* the conservative answer is already in place */ }
      return bakes;
    }

    const measure = async (blob) => {
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(blob);
        const size = { width: bitmap.width, height: bitmap.height };
        bitmap.close?.();
        return size;
      }
      const url = URL.createObjectURL(blob);
      try { return await intrinsicSize(url); } finally { URL.revokeObjectURL(url); }
    };

    /** The recoloured copy of the logo, kept as long as colour and logo hold. */
    let tinted = null;
    let tintedKey = '';
    function logoSource() {
      if (!logoArt) return null;
      if (!s.recolor) return logoArt.image;
      const key = `${s.selected}|${s.color}`;
      if (tinted && tintedKey === key) return tinted;
      const canvas = document.createElement('canvas');
      canvas.width = logoArt.width;
      canvas.height = logoArt.height;
      const g = canvas.getContext('2d', { willReadFrequently: true });
      if (!g) return logoArt.image;
      g.drawImage(logoArt.image, 0, 0, canvas.width, canvas.height);
      try {
        const data = g.getImageData(0, 0, canvas.width, canvas.height);
        recolorPixels(data.data, s.color);
        g.putImageData(data, 0, 0);
      } catch { return logoArt.image; }
      tinted = canvas;
      tintedKey = key;
      return tinted;
    }

    /** The one place the logo is actually painted, preview and export alike.
        All it needs is a canvas context and the size of that canvas, so the
        same call serves the reduced preview and the full-resolution export —
        which is what keeps the two from ever drifting apart. */
    function stamp(g, art, width, height) {
      if (!art || !logoArt) return;
      const angle = (normalizeAngle(s.rotation) * Math.PI) / 180;
      const flip = s.mirror ? -1 : 1;

      g.save();
      g.globalAlpha = clampOpacity(s.opacity);
      g.globalCompositeOperation = isBlendMode(s.blend) ? s.blend : 'source-over';

      const draw = (cx, cy, w, hgt, extraAngle) => {
        g.save();
        g.translate(cx, cy);
        g.rotate(angle + extraAngle);
        g.scale(flip, 1);
        g.drawImage(art, -w / 2, -hgt / 2, w, hgt);
        g.restore();
      };

      if (s.tile) {
        const box = placeLogo({
          imageWidth: width, imageHeight: height,
          logoWidth: logoArt.width, logoHeight: logoArt.height,
          anchor: 'middle-center', marginPct: 0, scalePct: s.scalePct,
        });
        const points = tilePositions({
          imageWidth: width, imageHeight: height,
          tileWidth: box.width, tileHeight: box.height,
          spacingPct: s.tileSpacing, angleDeg: s.tileAngle,
        });
        // The grid's angle is also each stamp's angle: a mosaic laid at 30°
        // whose logos stayed upright reads as a mistake, not as a choice.
        const grid = (normalizeAngle(s.tileAngle) * Math.PI) / 180;
        for (const point of points) draw(point.x, point.y, box.width, box.height, grid);
      } else {
        const box = s.free
          ? placeAtOffset({
            imageWidth: width, imageHeight: height,
            logoWidth: logoArt.width, logoHeight: logoArt.height,
            xPct: s.xPct, yPct: s.yPct, scalePct: s.scalePct,
          })
          : placeLogo({
            imageWidth: width, imageHeight: height,
            logoWidth: logoArt.width, logoHeight: logoArt.height,
            anchor: s.anchor, marginPct: s.marginPct, scalePct: s.scalePct,
          });
        draw(box.cx, box.cy, box.width, box.height, 0);
      }
      g.restore();
    }

    /** The photo, upright, on a canvas of the size asked for. */
    function drawPhoto(source, photo, canvas, scaleTo) {
      const srcW = source.naturalWidth || source.width;
      const srcH = source.naturalHeight || source.height;
      const orientation = photo.baked ? 1 : photo.orientation;
      const base = orientedSize(orientation, srcW, srcH);
      const k = scaleTo ? Math.min(1, scaleTo / Math.max(base.width, base.height)) : 1;
      canvas.width = Math.max(1, Math.round(base.width * k));
      canvas.height = Math.max(1, Math.round(base.height * k));
      const g = canvas.getContext('2d');
      if (!g) throw new Error('no-2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      const m = orientationTransform(orientation, srcW, srcH);
      g.setTransform(m.a * k, m.b * k, m.c * k, m.d * k, m.e * k, m.f * k);
      g.drawImage(source, 0, 0);
      g.setTransform(1, 0, 0, 1, 0, 0);
      return g;
    }

    /** The photo the preview shows: the first one that decoded. */
    const previewPhoto = () => photos.find((p) => !p.error && p.url) || null;

    /* The photo, decoded once and drawn once, at preview size. Dragging the
       logo redraws several times a second; decoding a 6 000 px JPEG each time
       would make the drag crawl, so only the stamping is redone — the photo
       underneath is a canvas we already have. */
    let previewBase = null;
    let previewBaseKey = '';
    let previewToken = 0;

    async function drawPreview() {
      const photo = previewPhoto();
      showStage(photo);
      if (!photo || !logoArt) return;
      const token = ++previewToken;
      try {
        const key = `${photo.name}|${photo.size}|${photo.width}×${photo.height}`;
        if (!previewBase || previewBaseKey !== key) {
          const source = await decode(photo);
          if (token !== previewToken) return;
          const base = document.createElement('canvas');
          drawPhoto(source, photo, base, PREVIEW_SIDE);
          source.close?.();
          previewBase = base;
          previewBaseKey = key;
        }
        preview.width = previewBase.width;
        preview.height = previewBase.height;
        const g = preview.getContext('2d');
        if (!g) return;
        g.drawImage(previewBase, 0, 0);
        stamp(g, logoSource(), preview.width, preview.height);
      } catch { /* a photo that will not decode is already reported on its card */ }
    }

    /** The cached preview is only good for the photo it was drawn from. */
    const dropPreviewBase = () => { previewBase = null; previewBaseKey = ''; };

    async function decode(photo) {
      photo.baked = await browserBakesOrientation();
      if (typeof createImageBitmap === 'function') {
        try { return await createImageBitmap(photo.file); } catch { /* fall through to an <img> */ }
      }
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('decode'));
        img.src = photo.url;
      });
    }

    /* --------------------------- pointer placement ----------------------- */

    function moveTo(event) {
      const photo = previewPhoto();
      if (!photo || !logoArt || s.tile) return;
      const rect = preview.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const offset = pointToOffset({
        pointX: event.clientX - rect.left,
        pointY: event.clientY - rect.top,
        imageWidth: rect.width,
        imageHeight: rect.height,
      });
      s.xPct = offset.xPct;
      s.yPct = offset.yPct;
      s.free = true;
      refresh();
    }

    let dragging = false;
    preview.addEventListener('pointerdown', (e) => {
      dragging = true;
      preview.setPointerCapture?.(e.pointerId);
      moveTo(e);
      e.preventDefault();
    });
    preview.addEventListener('pointermove', (e) => { if (dragging) moveTo(e); });
    for (const ev of ['pointerup', 'pointercancel']) {
      preview.addEventListener(ev, (e) => { dragging = false; preview.releasePointerCapture?.(e.pointerId); });
    }

    /* ------------------------------- export ------------------------------ */

    const toBlob = (canvas, mime, q) => new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), mime, q);
    });

    async function render(photo) {
      if (photo.error || !logoArt) return;
      photo.pending = true;
      photo.outBlob = null;
      try {
        const source = await decode(photo);
        // Full resolution, off-screen: the export is not the preview scaled up.
        const canvas = document.createElement('canvas');
        const g = drawPhoto(source, photo, canvas, 0);
        stamp(g, logoSource(), canvas.width, canvas.height);
        if (source.close) source.close();
        const mime = OUTPUT_MIME.get(s.format) || 'image/png';
        // A canvas copies pixels and nothing else: no EXIF block survives the
        // re-encoding, and the orientation was applied before the copy.
        photo.outBlob = await toBlob(canvas, mime, s.format === 'jpeg' ? clampQuality(s.quality) : undefined);
        photo.outName = outputName(photo.name, s.format);
      } catch {
        photo.error = t('wm.err.renderFailed');
      } finally {
        photo.pending = false;
      }
    }

    async function runAll() {
      wb.select('export');
      if (running || !photos.length || !logoArt) return;
      running = true;
      say(t('wm.working'));
      renderPhotos();
      for (const photo of photos) {
        if (photo.error) continue;
        photo.pending = true;
        renderPhotos();
        await breathe();
        await render(photo);
        renderPhotos();
        await breathe();
      }
      running = false;
      const ok = photos.filter((p) => p.outBlob).length;
      say(t('wm.done', { n: ok }), ok ? 'ok' : 'danger');
      renderPhotos();
      if (ok) toast(t('wm.done', { n: ok }));
    }

    const runBtn = h('button.btn.primary', { type: 'button', icon: 'wand', onclick: () => runAll() }, t('wm.run'));
    const clearBtn = h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: () => clearPhotos() }, t('wm.clear'));

    /* ------------------------------- wiring ------------------------------ */

    const pick = () => photoInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    noLogoBox.addEventListener('click', () => logoInput.click());
    noLogoBox.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); logoInput.click(); } });
    photoInput.addEventListener('change', () => { addPhotos(photoInput.files); photoInput.value = ''; });

    root.addEventListener('sak:unmount', () => {
      previewToken++;
      dropPreviewBase();
      for (const photo of photos) revoke(photo);
      photos = [];
    });

    const wb = workbench({
      id: 'watermark',
      sections: [
        { id: 'logo', label: t('wm.secLogo'), icon: 'image', body: h('div.stack', {},
          wbGroup(t('wm.library'),
            h('div.row', { style: { flexWrap: 'wrap' } }, addLogoBtn, exportLibBtn, importLibBtn),
            logoStatus,
            logoList,
            logoInput, libInput)) },
        { id: 'place', label: t('wm.secPlace'), icon: 'target', body: h('div.stack', {},
          wbGroup(null, anchorRow, h('div.row', { style: { flexWrap: 'wrap' } }, freeChip, resetPosBtn), previewNote),
          wbGroup(null, sliderRow(t('wm.scale'), scale), marginRow, sliderRow(t('wm.rotation'), rotation), mirrorRow),
          wbGroup(null, tileRow, tileSpacingRow, tileAngleRow)) },
        { id: 'style', label: t('wb.sec.style'), icon: 'palette', body: h('div.stack', {},
          sliderRow(t('wm.opacity'), opacity),
          field(t('wm.blend'), blendPicker),
          recolorRow, colorRow) },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: h('div.stack', {},
          wbGroup(null, field(t('wm.format'), formatPicker), qualityRow),
          list) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('wm.intro') }),
          h('p.wb-note', { text: t('wm.note') })) },
      ],
      actions: [h('button.btn', { type: 'button', icon: 'plus', onclick: pick }, t('wm.pick')), clearBtn, runBtn],
      bar: status,
      stage: h('div', { style: { position: 'absolute', inset: '0' } }, drop, noLogoBox, photoInput, previewWrap),
    });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => addPhotos(e.dataTransfer?.files));
    root.append(wb.el);

    renderLogos();
    refresh();
    selectLogo();
  },
};
