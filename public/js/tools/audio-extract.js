/* Audio extraction and cutting: drop a video or an audio file, take the sound
   track out of it, cut it into as many pieces as you like, fade them, level
   them, listen, download.

   The engine is the ffmpeg.wasm already vendored for the story splitter, which
   is what makes MP3, AAC and Opus reachable at all — the Web Audio API only
   knows how to give back raw samples. Everything runs in the browser: the file
   is written to ffmpeg's in-memory filesystem, read back, and deleted.

   The command line itself is built in `lib/audio-extract.js`, out of typed and
   validated values only, and tested there. Nothing in this file concatenates a
   file name into an argument. */

import { h, field, toast, bytes as fmtBytes, download, segmented } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import { peaks } from '../lib/audio.js';
import {
  FORMAT_IDS, SAMPLE_RATES, MAX_SEGMENTS, MAX_FADE_MS, MIN_SEGMENT_MS,
  formatSpec, normalizeFormat, normalizeBitrate, normalizeSampleRate, normalizeChannels,
  parseTimecode, formatTimecode, clampSegment, normalizeSegments,
  buildArgs, buildProbeArgs, buildPreviewArgs, outputName, workName, estimateBytes,
} from '../lib/audio-extract.js';

const MAX_SIZE = 2 * 1024 * 1024 * 1024;    // 32-bit wasm memory
const WARN_SIZE = 500 * 1024 * 1024;
const PREVIEW_RATE = 8000;
const WAVE_BUCKETS = 4096;      // peaks computed once, then resampled per pixel

const fmtDur = (ms) => `${(Math.max(0, ms) / 1000).toFixed(3)} s`;

export default {
  id: 'audio-extract',
  mount(root) {
    const { s } = store('tool.audio-extract', {
      format: 'mp3', bitrate: 192, fadeIn: 0, fadeOut: 0,
      normalize: false, sampleRate: 0, channels: 0,
    });
    s.format = normalizeFormat(s.format);
    s.sampleRate = normalizeSampleRate(s.sampleRate);
    s.channels = normalizeChannels(s.channels);

    /* ------------------------------- state ------------------------------- */
    let ffmpeg = null;                 // the engine, loaded on first use
    let log = '';                      // last exec's ffmpeg output, for probing
    let busy = false;
    let file = null;                   // the dropped File
    let duration = 0;                  // ms, integer
    let segments = [];                 // [{ start, end }], sorted
    let active = 0;                    // index of the segment being edited
    let wave = null;                   // Float32Array of WAVE_BUCKETS min/max pairs
    let sourceUrl = null;              // object URL of the dropped file, for preview
    let outUrls = [];                  // object URLs of the exported pieces
    let playing = null;                // { end } while previewing a segment
    let raf = 0;

    const mt = window.crossOriginIsolated === true;

    /* -------------------------------- DOM -------------------------------- */
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'activity' }),
      h('strong', { text: t('ax.dropTitle') }),
      h('span.wb-empty-hint', { text: t('ax.dropHint') }));

    const fileInput = h('input', { type: 'file', accept: 'audio/*,video/*', style: { display: 'none' } });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const info = h('div.row', { style: { flexWrap: 'wrap' } });
    const bar = h('div', { style: { height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--accent)', width: '0%', transition: 'width 160ms' } });
    const barWrap = h('div', { style: { flex: '1 1 120px', height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--surface-3)', overflow: 'hidden', display: 'none' } }, bar);

    const canvas = h('canvas', {
      style: {
        width: '100%', flex: '1 1 auto', minHeight: '80px', height: '0', display: 'block', touchAction: 'none', cursor: 'ew-resize',
        borderRadius: 'var(--r-md)', background: 'var(--surface-2)', border: '1px solid var(--border-soft)',
      },
    });
    const player = h('audio', { controls: true, preload: 'metadata', style: { width: '100%', flex: 'none', display: 'none' } });
    const segList = h('div.stack.tight');
    const emptyNote = () => h('p.wb-note', { text: t('ui.outputPlaceholder') });
    const results = h('div.stack', {}, emptyNote());
    const editor = h('div', { style: { display: 'none', position: 'absolute', inset: '0', flexDirection: 'column', gap: 'var(--sp-2)', padding: 'var(--sp-3)' } });
    const exportBtn = h('button.btn.primary', { type: 'button', icon: 'download', disabled: true, onclick: () => exportAll() }, t('ax.export'));
    const showEditor = (on) => {
      editor.style.display = on ? 'flex' : 'none';
      drop.style.display = on ? 'none' : '';
      exportBtn.disabled = !on;
    };

    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));
    const progress = (ratio) => { bar.style.width = `${Math.min(100, Math.max(0, ratio * 100))}%`; };

    /* ------------------------------- options ----------------------------- */
    const bitrateSelect = h('select');
    const rebuildBitrates = () => {
      const spec = formatSpec(s.format);
      bitrateSelect.replaceChildren();
      if (!spec.bitrates.length) {
        bitrateSelect.disabled = true;
        bitrateSelect.append(h('option', { value: '', text: t('ax.bitrateNone') }));
        return;
      }
      bitrateSelect.disabled = false;
      const current = normalizeBitrate(s.format, s.bitrate);
      for (const b of spec.bitrates) {
        bitrateSelect.append(h('option', { value: String(b), text: t('ax.kbps', { n: b }), selected: b === current }));
      }
      s.bitrate = current;
    };
    bitrateSelect.addEventListener('change', () => {
      s.bitrate = normalizeBitrate(s.format, bitrateSelect.value);
      refreshEstimate();
    });

    const formatPicker = segmented(
      FORMAT_IDS.map((id) => ({ value: id, label: t(`ax.format.${id}`) })),
      s.format,
      (value) => { s.format = normalizeFormat(value); rebuildBitrates(); refreshEstimate(); },
    );

    const rateSelect = h('select');
    for (const hz of SAMPLE_RATES) {
      rateSelect.append(h('option', {
        value: String(hz), selected: hz === s.sampleRate,
        text: hz === 0 ? t('ax.keepSource') : t('ax.hz', { n: num(hz) }),
      }));
    }
    rateSelect.addEventListener('change', () => { s.sampleRate = normalizeSampleRate(rateSelect.value); refreshEstimate(); });

    const channelSelect = h('select');
    for (const [value, key] of [[0, 'ax.keepSource'], [1, 'ax.mono'], [2, 'ax.stereo']]) {
      channelSelect.append(h('option', { value: String(value), text: t(key), selected: value === s.channels }));
    }
    channelSelect.addEventListener('change', () => { s.channels = normalizeChannels(channelSelect.value); refreshEstimate(); });

    const fadeInInput = h('input', { type: 'number', min: '0', max: String(MAX_FADE_MS), step: '50', value: String(s.fadeIn) });
    const fadeOutInput = h('input', { type: 'number', min: '0', max: String(MAX_FADE_MS), step: '50', value: String(s.fadeOut) });
    const clampFade = (input) => Math.min(MAX_FADE_MS, Math.max(0, Math.round(Number(input.value) || 0)));
    fadeInInput.addEventListener('input', () => { s.fadeIn = clampFade(fadeInInput); });
    fadeOutInput.addEventListener('input', () => { s.fadeOut = clampFade(fadeOutInput); });

    const normalizeBox = h('input', { type: 'checkbox', checked: !!s.normalize });
    normalizeBox.addEventListener('change', () => { s.normalize = normalizeBox.checked; });

    const estimate = h('span.chip', { text: '' });
    function refreshEstimate() {
      const total = segments.reduce((acc, seg) => acc + estimateBytes(seg.end - seg.start, s.format, s.bitrate, {
        sampleRate: s.sampleRate || 44100, channels: s.channels || 2,
      }), 0);
      estimate.textContent = segments.length
        ? t('ax.estimate', { size: fmtBytes(total) })
        : t('ax.noSegment');
    }

    /* ------------------------------ waveform ----------------------------- */
    const cssVar = (name, fallback) => (getComputedStyle(root).getPropertyValue(name).trim() || fallback);

    function draw() {
      const w = Math.max(1, Math.round(canvas.clientWidth));
      const hgt = Math.max(1, Math.round(canvas.clientHeight));
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(hgt * dpr);
      }
      const g = canvas.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, hgt);
      if (!duration) return;

      const mid = hgt / 2;
      const x = (ms) => Math.round((Math.min(duration, Math.max(0, ms)) / duration) * w);

      g.fillStyle = cssVar('--surface-3', '#2a2a2a');
      g.fillRect(0, 0, w, hgt);

      // Selected ranges first, so the peaks are drawn over them.
      segments.forEach((seg, i) => {
        g.fillStyle = cssVar('--accent', '#4c8dff');
        g.globalAlpha = i === active ? 0.24 : 0.12;
        g.fillRect(x(seg.start), 0, Math.max(1, x(seg.end) - x(seg.start)), hgt);
        g.globalAlpha = 1;
      });

      const inside = (px) => segments.some((seg) => px >= x(seg.start) && px <= x(seg.end));
      if (wave) {
        // The peaks were computed once at a fixed resolution: each pixel takes
        // the extremes of the buckets it covers, so a resize never loses them.
        const buckets = wave.length / 2;
        for (let i = 0; i < w; i++) {
          const from = Math.floor((i * buckets) / w);
          const to = Math.max(from + 1, Math.floor(((i + 1) * buckets) / w));
          let lo = 0, hi = 0;
          for (let b = from; b < to && b < buckets; b++) {
            if (wave[b * 2] < lo) lo = wave[b * 2];
            if (wave[b * 2 + 1] > hi) hi = wave[b * 2 + 1];
          }
          g.fillStyle = inside(i) ? cssVar('--accent', '#4c8dff') : cssVar('--fg-dim', '#8a8a8a');
          const top = mid - hi * (mid - 2);
          const bottom = mid - lo * (mid - 2);
          g.fillRect(i, top, 1, Math.max(1, bottom - top));
        }
      } else {
        g.fillStyle = cssVar('--fg-dim', '#8a8a8a');
        g.fillRect(0, mid - 1, w, 2);
      }

      g.strokeStyle = cssVar('--accent', '#4c8dff');
      g.lineWidth = 2;
      for (const seg of segments) {
        for (const px of [x(seg.start), x(seg.end)]) {
          g.beginPath(); g.moveTo(px + 0.5, 0); g.lineTo(px + 0.5, hgt); g.stroke();
        }
      }

      if (playing && !player.paused) {
        const px = x(player.currentTime * 1000);
        g.strokeStyle = cssVar('--fg', '#eee'); g.lineWidth = 1;
        g.beginPath(); g.moveTo(px + 0.5, 0); g.lineTo(px + 0.5, hgt); g.stroke();
      }
    }

    const observer = new ResizeObserver(() => draw());
    observer.observe(canvas);

    /* ------------------------------ segments ----------------------------- */
    function setSegments(list, { keepActive = true } = {}) {
      const before = segments[active] || null;
      segments = normalizeSegments(list, duration);
      if (!keepActive || !before) active = Math.min(active, Math.max(0, segments.length - 1));
      else {
        const idx = segments.findIndex((seg) => seg.start === before.start && seg.end === before.end);
        active = idx >= 0 ? idx : Math.min(active, Math.max(0, segments.length - 1));
      }
      renderSegments();
      refreshEstimate();
      draw();
    }

    function renderSegments() {
      segList.replaceChildren(...segments.map((seg, i) => {
        const startInput = h('input', { type: 'text', inputmode: 'decimal', spellcheck: 'false', value: formatTimecode(seg.start) });
        const endInput = h('input', { type: 'text', inputmode: 'decimal', spellcheck: 'false', value: formatTimecode(seg.end) });

        const read = (input, which) => {
          const ms = parseTimecode(input.value);
          if (ms === null) {
            input.setAttribute('aria-invalid', 'true');
            input.style.borderColor = 'var(--danger)';
            toast(t('ax.badTimecode'), 'err');
            return;
          }
          input.removeAttribute('aria-invalid');
          input.style.borderColor = '';
          const next = segments.map((x, j) => (j === i
            ? { start: which === 'start' ? ms : x.start, end: which === 'end' ? ms : x.end }
            : x));
          active = i;
          setSegments(next, { keepActive: false });
        };
        startInput.addEventListener('change', () => read(startInput, 'start'));
        endInput.addEventListener('change', () => read(endInput, 'end'));

        const row = h('div.card', {
          style: { borderColor: i === active ? 'var(--accent)' : 'var(--border)' },
        }, h('div.card-body.stack.tight', {},
          h('div.row', {},
            h('button.btn.sm', {
              type: 'button', 'aria-pressed': String(i === active),
              onclick: () => { active = i; renderSegments(); draw(); },
            }, t('ax.segment', { n: i + 1 })),
            h('span.chip.accent', { text: fmtDur(seg.end - seg.start) }),
            h('button.btn.sm', { type: 'button', icon: 'play', onclick: () => playSegment(i) }, t('ax.listen')),
            h('button.btn.sm', { type: 'button', icon: 'trash', onclick: () => removeSegment(i) }, t('ax.remove')),
          ),
          h('div.grid2', {},
            field(t('ax.start'), startInput, t('ax.timecodeHint')),
            field(t('ax.end'), endInput, t('ax.timecodeHint'))),
        ));
        return row;
      }));
      if (!segments.length) segList.replaceChildren(h('p', { style: { color: 'var(--fg-dim)', margin: '0' }, text: t('ax.noSegment') }));
    }

    function removeSegment(i) {
      const next = segments.filter((_, j) => j !== i);
      active = Math.max(0, Math.min(active, next.length - 1));
      setSegments(next, { keepActive: false });
    }

    function addSegment() {
      if (segments.length >= MAX_SEGMENTS) { toast(t('ax.tooManySegments', { n: MAX_SEGMENTS }), 'err'); return; }
      const last = segments[segments.length - 1];
      const from = last ? Math.min(duration - MIN_SEGMENT_MS, last.end) : 0;
      const seg = clampSegment({ start: from, end: Math.min(duration, from + Math.min(30000, duration)) }, duration);
      if (!seg) return;
      const next = [...segments, seg];
      active = next.length - 1;
      setSegments(next, { keepActive: false });
    }

    /* ------------------------------ playback ----------------------------- */
    function stopPlayback() {
      playing = null;
      player.pause();
      cancelAnimationFrame(raf); raf = 0;
      draw();
    }

    function playSegment(i) {
      const seg = segments[i];
      if (!seg || !sourceUrl) return;
      active = i;
      renderSegments();
      playing = { end: seg.end };
      const seek = () => { try { player.currentTime = seg.start / 1000; } catch { /* metadata not in yet */ } };
      if (player.readyState >= 1) seek();
      else player.addEventListener('loadedmetadata', seek, { once: true });
      player.play().catch(() => { playing = null; toast(t('ax.previewFailed'), 'err'); });
      const tick = () => {
        if (!playing) return;
        if (player.currentTime * 1000 >= playing.end) { stopPlayback(); return; }
        draw();
        raf = requestAnimationFrame(tick);
      };
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    }
    player.addEventListener('pause', () => { if (playing && player.currentTime * 1000 >= playing.end) stopPlayback(); });

    /* ---------------------- dragging on the waveform --------------------- */
    let dragFrom = null;
    const msAt = (event) => {
      const rect = canvas.getBoundingClientRect();
      const ratio = rect.width ? (event.clientX - rect.left) / rect.width : 0;
      return Math.round(Math.min(1, Math.max(0, ratio)) * duration);
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!duration) return;
      dragFrom = msAt(e);
      canvas.setPointerCapture(e.pointerId);
    });
    // While the pointer is down only the canvas is repainted: rebuilding the
    // whole list of fields at every frame would make the drag stutter. The list
    // and the estimate catch up once the pointer is released.
    const dragTo = (e) => {
      const now = msAt(e);
      const seg = clampSegment({ start: Math.min(dragFrom, now), end: Math.max(dragFrom, now) }, duration);
      if (!seg) return;
      if (!segments.length) { segments = [seg]; active = 0; }
      else { active = Math.min(active, segments.length - 1); segments[active] = seg; }
    };
    canvas.addEventListener('pointermove', (e) => {
      if (dragFrom === null) return;
      dragTo(e);
      draw();
    });
    for (const ev of ['pointerup', 'pointercancel']) {
      canvas.addEventListener(ev, (e) => {
        if (dragFrom === null) return;
        dragFrom = null;
        const kept = segments[active] || null;
        setSegments(segments, { keepActive: false });
        if (kept) {
          const idx = segments.findIndex((seg) => seg.start === kept.start && seg.end === kept.end);
          if (idx >= 0) { active = idx; renderSegments(); draw(); }
        }
      });
    }

    /* ------------------------------- engine ------------------------------ */
    async function loadEngine() {
      if (ffmpeg) return ffmpeg;
      say(t('ax.loadingEngine'));
      barWrap.style.display = '';
      let FFmpeg, fetchFile;
      try {
        ({ FFmpeg } = await import('/vendor/ffmpeg/index.js'));
        ({ fetchFile } = await import('/vendor/util/index.js'));
      } catch {
        throw new Error(t('ax.engineMissing'));
      }
      const ff = new FFmpeg();
      ff.on('log', ({ message }) => { log += message + '\n'; });
      const base = new URL(mt ? '/vendor/core-mt/' : '/vendor/core/', location.href).href;
      await ff.load({
        // Our own worker, which installs the Trusted Types policy in its realm
        // before handing over to ffmpeg's (see workers/ffmpeg-class-worker.js).
        classWorkerURL: new URL('/js/workers/ffmpeg-class-worker.js', location.href).href,
        coreURL: base + 'ffmpeg-core.js',
        wasmURL: base + 'ffmpeg-core.wasm',
        ...(mt ? { workerURL: base + 'ffmpeg-core.worker.js' } : {}),
      });
      ffmpeg = ff; ffmpeg.fetchFile = fetchFile;
      return ff;
    }

    /** Duration in ms, and whether there is an audio stream at all. */
    async function probe(ff) {
      log = '';
      await ff.exec(buildProbeArgs()).catch(() => {});   // `-i` alone fails, but prints the metadata
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);
      const hasAudio = /Stream #\d+:\d+.*: Audio/.test(log);
      if (!m || !hasAudio) return null;
      const ms = Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000);
      return ms > 0 ? ms : null;
    }

    /** A cheap mono WAV, decoded only to draw the waveform, then thrown away. */
    async function buildWaveform(ff, width) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      const code = await ff.exec(buildPreviewArgs({ rate: PREVIEW_RATE })).catch(() => 1);
      if (code !== 0) return null;
      let data;
      try { data = await ff.readFile('preview.wav'); } catch { return null; }
      await ff.deleteFile('preview.wav').catch(() => {});
      const ctx = new Ctx();
      try {
        const buffer = await ctx.decodeAudioData(data.buffer.slice(0));
        return peaks(buffer.getChannelData(0), width);
      } catch {
        return null;
      } finally {
        ctx.close().catch(() => {});
      }
    }

    /* -------------------------------- load ------------------------------- */
    async function load(dropped) {
      if (!dropped || busy) return;
      if (dropped.size > MAX_SIZE) { say(t('ax.tooBig', { size: fmtBytes(dropped.size) }), 'danger'); return; }
      busy = true;
      stopPlayback();
      clearResults();
      showEditor(false);
      try {
        const ff = await loadEngine();
        say(dropped.size > WARN_SIZE ? t('ax.readingBig') : t('ax.reading'));
        progress(0);
        await ff.writeFile('input', await ffmpeg.fetchFile(dropped));

        const ms = await probe(ff);
        if (ms === null) {
          await ff.deleteFile('input').catch(() => {});
          say(t('ax.noAudioStream'), 'danger');
          return;
        }
        file = dropped;
        duration = ms;
        if (sourceUrl) URL.revokeObjectURL(sourceUrl);
        sourceUrl = URL.createObjectURL(dropped);
        player.src = sourceUrl;
        player.style.display = '';

        say(t('ax.waveform'));
        wave = await buildWaveform(ff, WAVE_BUCKETS);

        info.replaceChildren(
          h('span.chip', { text: dropped.name || 'audio' }),
          h('span.chip', { text: formatTimecode(duration) }),
          h('span.chip', { text: fmtBytes(dropped.size) }),
          h('span.chip', { text: mt ? t('ax.multiThread') : t('ax.singleThread') }),
        );
        showEditor(true);
        active = 0;
        setSegments([{ start: 0, end: duration }], { keepActive: false });
        say(t('ax.ready'), 'ok');
        progress(1);
      } catch (e) {
        say(e?.message || t('ax.error'), 'danger');
      } finally {
        busy = false;
      }
    }

    /* ------------------------------- export ------------------------------ */
    function clearResults() {
      for (const u of outUrls) URL.revokeObjectURL(u);
      outUrls = [];
      results.replaceChildren(emptyNote());
    }

    async function exportAll() {
      if (busy) return;
      if (!ffmpeg || !duration) { toast(t('ax.noFile'), 'err'); return; }
      const list = normalizeSegments(segments, duration);
      if (!list.length) { toast(t('ax.noSegment'), 'err'); return; }
      busy = true;
      stopPlayback();
      clearResults();
      results.replaceChildren();
      wb.select('output');
      barWrap.style.display = '';
      const spec = formatSpec(s.format);
      try {
        for (let i = 0; i < list.length; i++) {
          const seg = list[i];
          say(t('ax.exporting', { i: i + 1, n: list.length }));
          const name = workName(i, s.format);
          const args = buildArgs({
            input: 'input',
            output: name,
            format: s.format,
            bitrate: s.bitrate,
            start: seg.start,
            end: seg.end,
            fadeIn: s.fadeIn,
            fadeOut: s.fadeOut,
            normalize: !!s.normalize,
            sampleRate: s.sampleRate,
            channels: s.channels,
            threads: mt ? 4 : 0,
          });
          const onProgress = ({ progress: p }) => progress((i + Math.min(1, Math.max(0, p))) / list.length);
          ffmpeg.on('progress', onProgress);
          log = '';
          const code = await ffmpeg.exec(args);
          ffmpeg.off('progress', onProgress);
          if (code !== 0) { say(t('ax.encodeFailed', { format: t(`ax.format.${s.format}`) }), 'danger'); return; }

          let data;
          try { data = await ffmpeg.readFile(name); } catch { say(t('ax.encodeFailed', { format: t(`ax.format.${s.format}`) }), 'danger'); return; }
          const blob = new Blob([data.buffer], { type: spec.mime });
          await ffmpeg.deleteFile(name).catch(() => {});   // nothing lingers in the memory filesystem

          const url = URL.createObjectURL(blob);
          outUrls.push(url);
          const filename = outputName(file?.name, seg, s.format, list.length > 1 ? i : null);
          results.append(h('section.card', {}, h('div.card-body.stack.tight', {},
            h('div.row', {},
              h('span.chip.accent', { text: t('ax.segment', { n: i + 1 }) }),
              h('span.chip', { text: fmtDur(seg.end - seg.start) }),
              h('span.chip', { text: fmtBytes(blob.size) }),
              h('span.chip', { text: filename })),
            h('audio', { src: url, controls: true, preload: 'metadata', style: { width: '100%' } }),
            h('button.btn.sm', { type: 'button', icon: 'download', onclick: () => download(filename, blob, spec.mime) }, t('ax.download')),
          )));
        }
        progress(1);
        say(tn('ax.done', list.length), 'ok');
      } catch (e) {
        say(e?.message || t('ax.error'), 'danger');
      } finally {
        busy = false;
      }
    }

    /* ------------------------------- wiring ------------------------------ */
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { load(fileInput.files?.[0]); fileInput.value = ''; });

    root.addEventListener('sak:unmount', () => {
      stopPlayback();
      observer.disconnect();
      clearResults();
      if (sourceUrl) { URL.revokeObjectURL(sourceUrl); sourceUrl = null; }
      // The dropped file must not survive the screen: drop it from ffmpeg's
      // in-memory filesystem, which is the only place it was ever written.
      const engine = ffmpeg;
      ffmpeg = null; file = null; wave = null; segments = [];
      engine?.deleteFile('input').catch(() => {}).then(() => {
        // Freeing the wasm heap outright: the tab keeps nothing of the file.
        try { engine.terminate?.(); } catch { /* already gone */ }
      });
    });

    rebuildBitrates();
    refreshEstimate();
    renderSegments();

    editor.append(
      canvas,
      h('p.wb-note', { style: { flex: 'none' }, text: t('ax.waveHint') }),
      player,
      h('div.row', { style: { flexWrap: 'wrap', flex: 'none' } },
        h('button.btn.sm', { type: 'button', icon: 'plus', onclick: addSegment }, t('ax.addSegment')),
        h('button.btn.sm', { type: 'button', icon: 'refresh', onclick: () => { active = 0; setSegments([{ start: 0, end: duration }], { keepActive: false }); } }, t('ax.wholeFile')),
        h('button.btn.sm', { type: 'button', icon: 'stop', onclick: stopPlayback }, t('ax.stop')),
      ),
    );

    const wb = workbench({
      id: 'audio-extract',
      sections: [
        { id: 'segments', label: t('ax.secSegments'), icon: 'scissors', body: h('div.stack', {}, segList) },
        { id: 'export', label: t('wb.sec.export'), icon: 'settings', body: h('div.stack', {},
          wbGroup(null,
            h('div.stack.tight', {},
              h('strong', { text: t('ax.format'), style: { fontSize: '13px' } }),
              formatPicker,
              h('span', { text: t('ax.formatHint'), style: { fontSize: '12px', color: 'var(--fg-dim)' } })),
            field(t('ax.bitrate'), bitrateSelect, t('ax.bitrateHint')),
            h('div', {}, estimate)),
          wbGroup(null,
            field(t('ax.sampleRate'), rateSelect, t('ax.sampleRateHint')),
            field(t('ax.channels'), channelSelect, t('ax.channelsHint'))),
          wbGroup(null,
            h('div.grid2', {},
              field(t('ax.fadeIn'), fadeInInput, t('ax.fadeHint')),
              field(t('ax.fadeOut'), fadeOutInput, t('ax.fadeHint'))),
            h('label.switch', {}, normalizeBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('ax.normalize') })),
            h('p.wb-note', { text: t('ax.normalizeHint') }))) },
        { id: 'output', label: t('wb.sec.output'), icon: 'download', body: h('div.stack', {}, results) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('ax.intro') }),
          h('p.wb-note', { text: mt ? t('ax.noteMt') : t('ax.noteSt') })) },
      ],
      actions: [h('button.btn', { type: 'button', icon: 'music', onclick: pick }, t('ax.pick')), exportBtn],
      bar: [info, status, barWrap],
      stage: h('div', { style: { position: 'absolute', inset: '0' } }, drop, fileInput, editor),
    });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => load(e.dataTransfer?.files?.[0]));

    root.append(wb.el);
  },
};
