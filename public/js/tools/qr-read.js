/* QR code reader: the missing other half of the generator.

   An image comes in — dropped, pasted, or straight off the camera — and text
   comes out. Nothing else happens: no upload, no lookup, no "checking this
   link for you". The decoding runs in a Web Worker so that a forty-megapixel
   photograph, or a frame arriving every hundred milliseconds, never freezes
   the tab.

   The content of a QR code is the least trustworthy string in the whole
   application: it was printed by a stranger and photographed by the user, and
   the entire point of the format is that a human cannot read it before
   scanning. So it is displayed as text, through `textContent`, and it becomes
   a link only when its scheme is on a short allowlist *and* the user has
   confirmed the destination they can see written out.

   Three more things this tool deliberately does not do:

   - it never starts the camera on its own. The stream begins on a click, says
     so while it runs, and is released on `sak:unmount` — leaving the tool
     stops the camera, it does not merely hide it. No frame is kept.
   - it writes nothing it decodes to `localStorage`. The history is an array
     in memory, gone when the page reloads; only a display preference is
     persisted, and it holds no content.
   - it hides the secret of an `otpauth:` URI until it is asked to show it,
     and never puts it in the title, the URL or the console. */

import { h, copy, toggleRow } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { scriptURL } from '../trusted.js';
import { classify, mask } from '../lib/qr-content.js';

/** No image is decoded larger than this on its long side. A QR code needs a
    handful of pixels per module; the rest is only heat. */
const MAX_SIDE = 1600;
/** Frames are sampled smaller still: the camera runs continuously. */
const CAMERA_SIDE = 720;
const HISTORY_MAX = 30;

export default {
  id: 'qr-read',
  mount(root) {
    const { s } = store('tool.qr-read', { autoStop: true });

    /* ------------------------------ state ------------------------------- */
    let worker = null;
    let pending = 0;              // id of the decode we are still waiting for
    let busy = false;
    let stream = null;
    let ticker = 0;
    let mounted = true;
    let lastText = null;          // to avoid flooding the history with one code
    const history = [];           // in memory only, never persisted

    /* ------------------------------- DOM -------------------------------- */
    const fileInput = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'qr' }),
      h('strong', { text: t('qrr.dropTitle') }),
      h('span.wb-empty-hint', { text: t('qrr.dropHint') }));

    const video = h('video.cam-video', { playsinline: '', muted: true, autoplay: true });
    video.muted = true;
    const live = h('div.cam-live', { role: 'status', hidden: true },
      h('span.cam-dot'), h('span', { text: t('qrr.live') }));
    const stage = h('div.cam-stage', { hidden: true }, video, live);

    const startBtn = h('button.btn', { type: 'button', icon: 'camera', onclick: () => startCamera() }, t('qrr.startCamera'));
    const stopBtn = h('button.btn', { type: 'button', icon: 'stop', hidden: true, onclick: () => stopCamera(true) }, t('qrr.stopCamera'));

    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const result = h('div.stack');
    const historyBox = h('div.stack.tight');
    const clearBtn = h('button.btn.ghost.sm', { type: 'button', icon: 'trash', onclick: () => { history.length = 0; lastText = null; renderHistory(); } }, t('qrr.clearHistory'));

    /** La zone de dépôt occupe la zone de travail tant qu'il n'y a ni caméra ni résultat. */
    const syncDrop = () => { drop.hidden = !stage.hidden || result.childElementCount > 0; };
    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    /* ------------------------------ worker ------------------------------ */
    function ensureWorker() {
      if (worker) return worker;
      worker = new Worker(scriptURL('/js/workers/qr-worker.js'), { type: 'module' });
      worker.onmessage = (e) => {
        busy = false;
        const { id, result: out } = e.data || {};
        if (!mounted || id !== pending) return;
        show(out);
      };
      worker.onerror = () => { busy = false; say(t('qrr.workerFailed'), 'danger'); };
      return worker;
    }

    function killWorker() {
      if (worker) { worker.terminate(); worker = null; }
      busy = false;
    }

    /* ------------------------------ decoding ---------------------------- */

    /** Draws a source onto a canvas, bounded, and hands back the pixels. */
    function pixels(source, width, height, maxSide) {
      const scale = Math.min(1, maxSide / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale));
      const hgt = Math.max(1, Math.round(height * scale));
      const canvas = h('canvas', { width: w, height: hgt });
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(source, 0, 0, w, hgt);
      const image = ctx.getImageData(0, 0, w, hgt);
      return { data: image.data, width: image.width, height: image.height };
    }

    function submit(image, { quiet = false } = {}) {
      if (!image) return;
      if (busy) return;                       // one decode at a time: no queue to grow
      busy = true;
      pending += 1;
      const id = pending;
      if (!quiet) say(t('qrr.decoding'));
      ensureWorker().postMessage({ id, image }, [image.data.buffer]);
    }

    async function fromBlob(blob) {
      if (!blob) return;
      if (!/^image\//.test(blob.type || '')) { say(t('qrr.notAnImage'), 'danger'); return; }
      say(t('qrr.decoding'));
      let bitmap = null;
      try {
        bitmap = await createImageBitmap(blob);
      } catch {
        say(t('qrr.badImage'), 'danger');
        return;
      }
      const image = pixels(bitmap, bitmap.width, bitmap.height, MAX_SIDE);
      bitmap.close?.();
      if (!image) { say(t('qrr.badImage'), 'danger'); return; }
      busy = false;                           // a file always wins over a frame
      submit(image);
    }

    /* ------------------------------- camera ----------------------------- */
    async function startCamera() {
      if (stream) return;
      if (!navigator.mediaDevices?.getUserMedia) { say(t('qrr.noCamera'), 'danger'); return; }
      say(t('qrr.askingCamera'));
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch (e) {
        stream = null;
        say(e?.name === 'NotAllowedError' ? t('qrr.cameraDenied') : t('qrr.cameraFailed'), 'danger');
        return;
      }
      if (!mounted) { stopTracks(); return; }
      video.srcObject = stream;
      try { await video.play(); } catch { /* autoplay policies: the frames still come */ }
      stage.hidden = false; live.hidden = false; startBtn.hidden = true; stopBtn.hidden = false;
      syncDrop();
      say(t('qrr.scanning'));
      ticker = setInterval(grabFrame, 160);
    }

    function grabFrame() {
      if (!stream || busy || !video.videoWidth) return;
      const image = pixels(video, video.videoWidth, video.videoHeight, CAMERA_SIDE);
      if (image) submit(image, { quiet: true });
    }

    function stopTracks() {
      for (const track of stream?.getTracks?.() || []) track.stop();
      stream = null;
    }

    function stopCamera(announce = false) {
      if (ticker) { clearInterval(ticker); ticker = 0; }
      stopTracks();
      video.srcObject = null;
      stage.hidden = true; live.hidden = true; startBtn.hidden = false; stopBtn.hidden = true;
      syncDrop();
      if (announce) say(t('qrr.cameraStopped'));
    }

    /* ------------------------------- display ---------------------------- */

    /** A row of the decoded content. Values go in as text, never as markup. */
    function fieldRow(label, value, { secret = false } = {}) {
      const out = h('div.out', { text: secret ? mask(value) : value, style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } });
      const buttons = [h('button.btn.ghost.sm', { type: 'button', icon: 'copy', onclick: () => copy(value, t('qrr.copied')) }, t('qrr.copy'))];
      if (secret) {
        let shown = false;
        const eyeLabel = h('span', { text: t('qrr.reveal') });
        const eye = h('button.btn.ghost.sm', { type: 'button', icon: 'eye' }, eyeLabel);
        eye.addEventListener('click', () => {
          shown = !shown;
          out.textContent = shown ? value : mask(value);
          eyeLabel.textContent = shown ? t('qrr.hide') : t('qrr.reveal');
        });
        buttons.unshift(eye);
      }
      return h('div.stack.tight', {},
        h('div.row', {}, h('span.chip.accent', { text: label }), ...buttons), out);
    }

    /** The link, behind a confirmation. Nothing is ever clickable on sight. */
    function linkRow(href) {
      const box = h('div.stack.tight');
      const ask = h('button.btn', { type: 'button', icon: 'globe' }, t('qrr.openLink'));
      ask.addEventListener('click', () => {
        box.replaceChildren(
          h('div.out.warn', { text: t('qrr.confirmOpen', { url: href }), style: { wordBreak: 'break-all' } }),
          h('div.row', {},
            h('button.btn.primary.sm', {
              type: 'button', icon: 'globe',
              onclick: () => { window.open(href, '_blank', 'noopener,noreferrer'); },
            }, t('qrr.confirmOpenYes')),
            h('button.btn.ghost.sm', { type: 'button', icon: 'x', onclick: () => box.replaceChildren(ask) }, t('qrr.cancel')),
          ));
      });
      box.appendChild(ask);
      return box;
    }

    function show(out) {
      if (!out) return;
      if (!out.ok) {
        result.replaceChildren();
        syncDrop();
        say(t(`qrr.err.${out.code}`) || t('qrr.err.notFound'), stream ? '' : 'danger');
        return;
      }
      const text = out.text ?? '';
      const info = classify(text);
      say(t('qrr.read'), 'ok');

      const chips = h('div.row', {},
        h('span.chip.accent', { text: t(`qrr.kind.${info.kind}`) }),
        h('span.chip', { text: t('qrr.version', { n: out.version }) }),
        h('span.chip', { text: t('qrr.ec', { level: out.ecLevel }) }),
        h('span.chip', { text: t('qrr.bytes', { n: num(out.byteLength || 0) }) }),
      );
      if (out.inverted) chips.appendChild(h('span.chip', { text: t('qrr.inverted') }));

      const rows = info.fields.map((f) => fieldRow(t(`qrr.field.${f.key}`), f.value, { secret: !!f.secret }));
      const body = h('div.stack', {}, chips, ...rows);
      if (info.kind !== 'text' && info.kind !== 'empty') {
        body.appendChild(fieldRow(t('qrr.field.raw'), text, { secret: !!info.sensitive }));
      }
      if (info.href) body.appendChild(linkRow(info.href));
      else if (info.kind === 'text' && /^[a-z][a-z0-9+.-]*:/i.test(text)) body.appendChild(h('div.out.warn', { text: t('qrr.unsafeScheme') }));
      if (info.sensitive) body.appendChild(h('p', { text: t('qrr.secretNote'), style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' } }));

      result.replaceChildren(body);
      syncDrop();

      if (text && text !== lastText) {
        lastText = text;
        history.unshift({ text, kind: info.kind, sensitive: !!info.sensitive, at: new Date() });
        if (history.length > HISTORY_MAX) history.length = HISTORY_MAX;
        renderHistory();
      }
      if (stream && s.autoStop) stopCamera();
    }

    const clock = (date) => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;

    function renderHistory() {
      if (!history.length) {
        historyBox.replaceChildren(h('div.empty', { text: t('qrr.historyEmpty') }));
        return;
      }
      historyBox.replaceChildren(...history.map((entry) => h('div.row', {
        style: { justifyContent: 'space-between', gap: 'var(--sp-2)', alignItems: 'center' },
      },
        h('span.chip', { text: clock(entry.at) }),
        h('span.chip.accent', { text: t(`qrr.kind.${entry.kind}`) }),
        h('span', {
          text: entry.sensitive ? t('qrr.hiddenEntry') : entry.text.slice(0, 120),
          style: { flex: '1 1 auto', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', fontSize: '12px' },
        }),
        h('button.btn.ghost.sm', { type: 'button', icon: 'copy', onclick: () => copy(entry.text, t('qrr.copied')) }, t('qrr.copy')),
      )));
    }

    /* -------------------------------- wiring ---------------------------- */
    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    fileInput.addEventListener('change', () => { fromBlob(fileInput.files?.[0]); fileInput.value = ''; });

    const onPaste = (e) => {
      if (!mounted) return;
      for (const item of e.clipboardData?.items || []) {
        if (item.kind === 'file' && /^image\//.test(item.type)) {
          const file = item.getAsFile();
          if (file) { e.preventDefault(); fromBlob(file); return; }
        }
      }
    };
    document.addEventListener('paste', onPaste);

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      document.removeEventListener('paste', onPaste);
      stopCamera();
      killWorker();
      history.length = 0;
      lastText = null;
    });

    const sourcePanel = h('div.stack', {},
      wbGroup(null,
        h('button.btn', { type: 'button', icon: 'image', onclick: () => fileInput.click() }, t('qrr.pickImage')),
        h('div.row', {}, startBtn, stopBtn),
        h('p.wb-note', { text: t('qrr.cameraNote') }),
        toggleRow(t('qrr.autoStop'), s, 'autoStop')));
    const historyPanel = h('div.stack', {},
      h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
        h('strong', { text: t('qrr.history') }), clearBtn),
      h('p.wb-note', { text: t('qrr.historyNote') }),
      historyBox);
    const helpPanel = h('div.stack', {}, h('p.wb-note', { text: t('qrr.intro') }));

    const wb = workbench({
      id: 'qr-read',
      sections: [
        { id: 'source', label: t('qrr.secSource'), icon: 'camera', body: sourcePanel },
        { id: 'history', label: t('wb.sec.history'), icon: 'clock', body: historyPanel },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      bar: status,
      stageScroll: 'scroll',
      stage: h('div.wb-flow', {}, drop, fileInput, stage, result),
    });
    for (const ev of ['dragenter', 'dragover']) wb.stage.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) wb.stage.addEventListener(ev, () => wb.el.classList.remove('is-drop'));
    wb.stage.addEventListener('drop', (e) => { e.preventDefault(); fromBlob(e.dataTransfer?.files?.[0]); });
    root.append(wb.el);

    say(t('qrr.idle'));
    renderHistory();
  },
};
