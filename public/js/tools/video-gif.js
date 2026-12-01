/* Video → GIF: pick an extract, a frame rate, a width and a palette, get an
   animated GIF back — without handing the file to an online converter that
   keeps it.

   The browser plays the source so the bounds can be chosen by eye; ffmpeg.wasm
   does the conversion, in two passes: `palettegen` computes a palette over the
   extract itself, `paletteuse` maps the frames onto it. A single global palette
   is the difference between a decent GIF and a muddy one.

   Every value that reaches an ffmpeg argument goes through `normalizeOptions`
   first (see `lib/gif.js`): the command line is built from bounded numbers and
   a closed list of dithering names, never by pasting user input.

   The engine is deliberately the single-thread core, unlike the video
   splitter: the multi-thread build of ffmpeg.wasm deadlocks inside
   `paletteuse` — no threading option gets around it, and the splitter never
   met the problem because it runs no filter graph at all. Multi-thread would
   only be reachable on a cross-origin-isolated page, which is exactly the
   production one: the bug would show up there and nowhere else. */

import { h, field, toast, bytes as fmtBytes, download } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { parseTimecode, formatTimecode, formatDuration, extractName } from '../lib/audio.js';
import {
  LIMITS, DITHERS, normalizeOptions, paletteArgs, gifArgs,
  outputHeight, frameCount, estimateBytes, sizeVerdict,
} from '../lib/gif.js';

const MAX_SIZE = 2 * 1024 * 1024 * 1024;   // 32-bit wasm memory
const WARN_SIZE = 500 * 1024 * 1024;

export default {
  id: 'video-gif',
  mount(root) {
    const { s } = store('tool.video-gif', {
      fps: 12, width: 480, colors: 128, dither: 'sierra2_4a', bayerScale: 3, loop: true,
    });

    /* ------------------------------- state ------------------------------- */
    let sourceUrl = null;        // object URL of the dropped file
    let gifUrl = null;           // object URL of the produced GIF
    let gifBlob = null;
    let file = null;
    let duration = 0;            // ms
    let srcW = 0, srcH = 0;
    let sel = { start: 0, end: 0 };
    let ffmpeg = null, busy = false;

    /* -------------------------------- DOM -------------------------------- */
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'image' }),
      h('strong', { text: t('vg.dropTitle') }),
      h('span.wb-empty-hint', { text: t('vg.dropHint') }));

    const fileInput = h('input', { type: 'file', accept: 'video/*', style: { display: 'none' } });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const info = h('div.row', { style: { flexWrap: 'wrap' } });
    const bar = h('div', { style: { height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--accent)', width: '0%', transition: 'width 160ms' } });
    const barWrap = h('div', { style: { flex: '1 1 120px', height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--surface-3)', overflow: 'hidden', display: 'none' } }, bar);
    const preview = h('video', {
      controls: true, preload: 'metadata', playsinline: true, muted: true,
      style: { width: '100%', height: '100%', objectFit: 'contain', borderRadius: 'var(--r-md)', background: '#000' },
    });
    const editor = h('div', { style: { display: 'none', position: 'absolute', inset: '0', padding: 'var(--sp-3)' } });
    const emptyNote = () => h('p.wb-note', { text: t('ui.outputPlaceholder') });
    const result = h('div', {}, emptyNote());

    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const startInput = h('input', { type: 'text', inputmode: 'decimal', spellcheck: 'false', value: '00:00:00.000' });
    const endInput = h('input', { type: 'text', inputmode: 'decimal', spellcheck: 'false', value: '00:00:00.000' });
    const startHere = h('button.btn.sm', { type: 'button', icon: 'play', onclick: () => setSel(playhead(), sel.end) }, t('vg.here'));
    const endHere = h('button.btn.sm', { type: 'button', icon: 'play', onclick: () => setSel(sel.start, playhead()) }, t('vg.here'));

    const fpsInput = h('input', { type: 'number', min: String(LIMITS.minFps), max: String(LIMITS.maxFps), step: '1', value: String(s.fps) });
    const widthInput = h('input', { type: 'number', min: String(LIMITS.minWidth), max: String(LIMITS.maxWidth), step: '2', value: String(s.width) });
    const colorsInput = h('input', { type: 'number', min: String(LIMITS.minColors), max: String(LIMITS.maxColors), step: '1', value: String(s.colors) });
    const ditherSelect = h('select', {}, ...DITHERS.map((d) => h('option', { value: d, text: t(`vg.dither.${d}`), selected: d === s.dither })));
    const bayerInput = h('input', { type: 'number', min: '1', max: String(LIMITS.maxBayerScale), step: '1', value: String(s.bayerScale) });
    const bayerField = field(t('vg.bayerScale'), bayerInput, t('vg.bayerScaleHint'));
    const loopBox = h('input', { type: 'checkbox', checked: !!s.loop });

    const lengthChip = h('span.chip.accent', { text: formatDuration(0) });
    const framesChip = h('span.chip', { text: '' });
    const dimsChip = h('span.chip', { text: '' });
    const sizeChip = h('span.chip', { text: '', title: t('vg.estimateHint') });
    const notesRow = h('div.row', { style: { flexWrap: 'wrap' } });

    const convertBtn = h('button.btn.primary', { type: 'button', icon: 'image', disabled: true, onclick: () => convert() }, t('vg.convert'));

    /* ------------------------------ settings ----------------------------- */
    const readSettings = () => ({
      start: sel.start, end: sel.end,
      fps: Number(fpsInput.value), width: Number(widthInput.value), colors: Number(colorsInput.value),
      dither: ditherSelect.value, bayerScale: Number(bayerInput.value), loop: loopBox.checked,
    });

    /** The bounded options actually handed to ffmpeg. */
    const current = () => normalizeOptions(readSettings(), duration, { sourceWidth: srcW, sourceHeight: srcH });

    function refresh() {
      bayerField.style.display = ditherSelect.value === 'bayer' ? '' : 'none';
      if (!duration) return;
      const o = current();
      const height = outputHeight(o.width, srcW, srcH);
      const guess = estimateBytes({ ...o, height });
      const verdict = sizeVerdict(guess);

      lengthChip.textContent = formatDuration(o.end - o.start);
      framesChip.textContent = t('vg.frames', { n: num(frameCount(o)), fps: o.fps });
      dimsChip.textContent = `${o.width} × ${height}`;
      sizeChip.textContent = t('vg.estimate', { size: fmtBytes(guess) });
      sizeChip.className = verdict === 'ok' ? 'chip' : `chip ${verdict}`;

      const notes = [...new Set(o.notes)].map((n) => t(`vg.note.${n}`));
      if (verdict !== 'ok') notes.push(t(verdict === 'danger' ? 'vg.tooHeavy' : 'vg.heavy'));
      notesRow.replaceChildren(...notes.map((text) => h('span.chip.warn', { text })));
    }

    for (const [input, key] of [[fpsInput, 'fps'], [widthInput, 'width'], [colorsInput, 'colors'], [bayerInput, 'bayerScale']]) {
      input.addEventListener('input', () => { s[key] = Number(input.value) || s[key]; refresh(); });
    }
    ditherSelect.addEventListener('change', () => { s.dither = ditherSelect.value; refresh(); });
    loopBox.addEventListener('change', () => { s.loop = loopBox.checked; refresh(); });

    /* ----------------------------- selection ----------------------------- */
    const playhead = () => Math.round((Number(preview.currentTime) || 0) * 1000);

    function setSel(start, end) {
      const o = normalizeOptions({ ...readSettings(), start, end }, duration, { sourceWidth: srcW, sourceHeight: srcH });
      sel = { start: o.start, end: o.end };
      startInput.value = formatTimecode(sel.start);
      endInput.value = formatTimecode(sel.end);
      refresh();
    }

    const readField = (input, which) => {
      const ms = parseTimecode(input.value);
      if (ms === null) {
        input.setAttribute('aria-invalid', 'true');
        input.style.borderColor = 'var(--danger)';
        toast(t('vg.badTimecode'), 'err');
        return;
      }
      input.removeAttribute('aria-invalid');
      input.style.borderColor = '';
      if (which === 'start') setSel(ms, sel.end); else setSel(sel.start, ms);
    };
    startInput.addEventListener('change', () => readField(startInput, 'start'));
    endInput.addEventListener('change', () => readField(endInput, 'end'));

    /* ------------------------------- engine ------------------------------ */
    async function loadEngine() {
      if (ffmpeg) return ffmpeg;
      say(t('vg.loadingEngine'));
      barWrap.style.display = '';
      let FFmpeg, fetchFile;
      try {
        ({ FFmpeg } = await import('/vendor/ffmpeg/index.js'));
        ({ fetchFile } = await import('/vendor/util/index.js'));
      } catch {
        throw new Error(t('vg.engineMissing'));
      }
      const ff = new FFmpeg();
      const base = new URL('/vendor/core/', location.href).href;
      await ff.load({
        // Our own worker, which installs the Trusted Types policy in its realm
        // before handing over to ffmpeg's (see workers/ffmpeg-class-worker.js).
        classWorkerURL: new URL('/js/workers/ffmpeg-class-worker.js', location.href).href,
        coreURL: base + 'ffmpeg-core.js',
        wasmURL: base + 'ffmpeg-core.wasm',
      });
      ffmpeg = ff; ffmpeg.fetchFile = fetchFile;
      return ff;
    }

    /* ------------------------------- source ------------------------------ */
    function clearSource() {
      if (sourceUrl) { URL.revokeObjectURL(sourceUrl); sourceUrl = null; }
      preview.removeAttribute('src');
      preview.load();
      file = null; duration = 0; srcW = 0; srcH = 0;
      editor.style.display = 'none';
      drop.style.display = '';
      if (!busy) convertBtn.disabled = true;
    }

    function clearResult() {
      if (gifUrl) { URL.revokeObjectURL(gifUrl); gifUrl = null; }
      gifBlob = null;
      result.replaceChildren(emptyNote());
    }

    function load(dropped) {
      if (!dropped || busy) return;
      if (dropped.size > MAX_SIZE) { say(t('vg.tooBig', { size: fmtBytes(dropped.size) }), 'danger'); return; }
      clearResult();
      clearSource();
      file = dropped;
      sourceUrl = URL.createObjectURL(dropped);
      say(dropped.size > WARN_SIZE ? t('vg.readingBig') : t('vg.reading'));
      preview.src = sourceUrl;

      const ready = (seconds) => {
        duration = Math.max(LIMITS.minMs, Math.round(seconds * 1000));
        srcW = Math.round(preview.videoWidth) || 0;
        srcH = Math.round(preview.videoHeight) || 0;
        editor.style.display = '';
        drop.style.display = 'none';
        convertBtn.disabled = false;
        info.replaceChildren(
          h('span.chip', { text: file.name || 'video' }),
          h('span.chip', { text: formatTimecode(duration) }),
          ...(srcW && srcH ? [h('span.chip', { text: `${srcW} × ${srcH}` })] : []),
          h('span.chip', { text: fmtBytes(file.size) }),
        );
        say(t('vg.ready'), 'ok');
        setSel(0, Math.min(duration, LIMITS.maxMs));
      };

      preview.onloadedmetadata = () => {
        const seconds = Number(preview.duration);
        if (Number.isFinite(seconds) && seconds > 0) { ready(seconds); return; }

        // A WebM written by MediaRecorder — a screen capture, most of them —
        // carries no duration in its header: the browser only works it out
        // after a seek past the end. Without this, a perfectly readable file
        // would be turned away.
        let settled = false;
        const onChange = () => {
          const found = Number(preview.duration);
          if (settled || !Number.isFinite(found) || found <= 0) return;
          settled = true;
          preview.removeEventListener('durationchange', onChange);
          preview.currentTime = 0;
          ready(found);
        };
        preview.addEventListener('durationchange', onChange);
        preview.currentTime = 1e7;
        setTimeout(() => {
          if (settled) return;
          settled = true;
          preview.removeEventListener('durationchange', onChange);
          say(t('vg.notVideo'), 'danger');
          clearSource();
        }, 5000);
      };
      preview.onerror = () => { say(t('vg.notVideo'), 'danger'); clearSource(); };
    }

    /* ------------------------------ convert ------------------------------ */
    async function convert() {
      if (!file || busy) return;
      const o = current();
      busy = true;
      convertBtn.disabled = true;
      clearResult();
      bar.style.width = '0%';
      try {
        const ff = await loadEngine();
        barWrap.style.display = '';
        say(t('vg.writing'));
        await ff.writeFile('input', await ffmpeg.fetchFile(file));

        const onProgress = ({ progress }) => { bar.style.width = `${Math.min(100, Math.max(0, progress * 100))}%`; };
        ff.on('progress', onProgress);

        say(t('vg.pass1', { colors: o.colors }));
        const code1 = await ff.exec(paletteArgs(o));
        if (code1 !== 0) { ff.off('progress', onProgress); say(t('vg.failed'), 'danger'); return; }

        say(t('vg.pass2'));
        const code2 = await ff.exec(gifArgs(o));
        ff.off('progress', onProgress);
        if (code2 !== 0) { say(t('vg.failed'), 'danger'); return; }

        let data;
        try { data = await ff.readFile('output.gif'); } catch { say(t('vg.failed'), 'danger'); return; }
        gifBlob = new Blob([data.buffer], { type: 'image/gif' });
        data = null;

        // Nothing of the source or of the intermediates stays in the wasm
        // filesystem: it is the same 32-bit heap the next conversion needs.
        for (const name of ['input', 'palette.png', 'output.gif']) await ff.deleteFile(name).catch(() => {});

        gifUrl = URL.createObjectURL(gifBlob);
        const filename = extractName(file.name || 'video', o.start, o.end, 'gif');
        const verdict = sizeVerdict(gifBlob.size);
        bar.style.width = '100%';

        result.replaceChildren(h('section.card', {}, h('div.card-body.stack.tight', {},
          h('img', {
            src: gifUrl, alt: t('vg.previewAlt'),
            style: { maxWidth: '100%', borderRadius: 'var(--r-md)', background: 'var(--surface-2)' },
          }),
          h('div.row', {},
            h('span.chip.accent', { text: formatDuration(o.end - o.start) }),
            h('span.chip', { text: `${o.width} × ${outputHeight(o.width, srcW, srcH)}` }),
            h('span.chip', { text: t('vg.frames', { n: num(frameCount(o)), fps: o.fps }) }),
            h('span.chip', { class: verdict === 'ok' ? '' : verdict, text: fmtBytes(gifBlob.size) }),
            h('span.chip', { text: filename })),
          ...(verdict === 'ok' ? [] : [h('p', {
            style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' },
            text: t(verdict === 'danger' ? 'vg.tooHeavy' : 'vg.heavy'),
          })]),
          h('button.btn.sm', { type: 'button', icon: 'download', onclick: () => download(filename, gifBlob, 'image/gif') }, t('vg.download')),
        )));
        wb.select('output');
        say(t('vg.done'), 'ok');
      } catch (e) {
        say(e.message || t('vg.error'), 'danger');
      } finally {
        busy = false;
        convertBtn.disabled = !file;
      }
    }

    /* ------------------------------ wiring ------------------------------- */
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { load(fileInput.files?.[0]); fileInput.value = ''; });

    root.addEventListener('sak:unmount', () => {
      clearResult();
      clearSource();
      // The engine holds a 32-bit wasm heap of its own, plus a worker: leaving
      // the tool must give both back, not wait for a page reload.
      if (ffmpeg) { try { ffmpeg.terminate(); } catch { /* already gone */ } }
      ffmpeg = null;
    });

    editor.append(preview);

    const wb = workbench({
      id: 'video-gif',
      sections: [
        { id: 'clip', label: t('vg.secClip'), icon: 'scissors', body: h('div.stack', {},
          wbGroup(null, field(t('vg.start'), startInput, t('vg.timecodeHint')), h('div.row', {}, startHere)),
          wbGroup(null, field(t('vg.end'), endInput, t('vg.timecodeHint')), h('div.row', {}, endHere)),
          wbGroup(null, h('div.row', { style: { flexWrap: 'wrap' } }, lengthChip, framesChip, dimsChip, sizeChip), notesRow)) },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          h('div.grid2', {},
            field(t('vg.fps'), fpsInput, t('vg.fpsHint')),
            field(t('vg.width'), widthInput, t('vg.widthHint'))),
          h('div.grid2', {},
            field(t('vg.colors'), colorsInput, t('vg.colorsHint')),
            field(t('vg.dither'), ditherSelect, t('vg.ditherHint'))),
          bayerField,
          h('label.switch', {}, loopBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('vg.loop') }))) },
        { id: 'output', label: t('wb.sec.output'), icon: 'download', body: h('div.stack', {}, result) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('vg.intro') }),
          h('p.wb-note', { text: t('vg.note') })) },
      ],
      actions: [h('button.btn', { type: 'button', icon: 'video', onclick: pick }, t('vg.pick')), convertBtn],
      bar: [info, status, barWrap],
      stage: h('div', { style: { position: 'absolute', inset: '0' } }, drop, fileInput, editor),
    });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => load(e.dataTransfer?.files?.[0]));

    root.append(wb.el);
    refresh();
  },
};
