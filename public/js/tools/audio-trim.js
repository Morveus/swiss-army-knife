/* Audio trimmer: drop a sound file, set the two bounds to the millisecond,
   listen to the extract, download it.

   Everything happens in the browser, and without ffmpeg: the file is decoded
   by the Web Audio API, the extract is cut on the sample and rewrapped as a
   WAV. The cut is therefore exact — a millisecond bound falls on the nearest
   sample, not on the nearest keyframe. */

import { h, field, bytes as fmtBytes, download, toast } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  parseTimecode, formatTimecode, formatDuration, clampSelection,
  sampleRange, peaks, encodeWav, extractName,
} from '../lib/audio.js';

const MAX_SIZE = 300 * 1024 * 1024;          // decoded PCM already weighs several times this
const STEPS = [-1000, -100, -10, -1, 1, 10, 100, 1000];

export default {
  id: 'audio-trim',
  mount(root) {
    const { s } = store('tool.audio-trim', { float: false });

    /* ------------------------------- state ------------------------------- */
    let buffer = null;                 // decoded AudioBuffer
    let duration = 0;                  // ms, integer
    let sel = { start: 0, end: 0 };    // ms, integer
    let wave = null;                   // Float32Array of min/max peaks
    let ctx = null;                    // AudioContext, created on first decode
    let source = null;                 // playing BufferSourceNode
    let fileName = 'audio';
    let cutUrl = null;
    let raf = 0;
    let playFrom = 0, playAt = 0;      // ms and audio-clock instant, for the playhead

    /* -------------------------------- DOM -------------------------------- */
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'activity' }),
      h('strong', { text: t('at.dropTitle') }),
      h('span.wb-empty-hint', { text: t('at.dropHint') }));

    const fileInput = h('input', { type: 'file', accept: 'audio/*', style: { display: 'none' } });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const info = h('div.row', { style: { flexWrap: 'wrap' } });
    const canvas = h('canvas', {
      style: {
        width: '100%', flex: '1 1 auto', minHeight: '80px', height: '0', display: 'block', touchAction: 'none', cursor: 'ew-resize',
        borderRadius: 'var(--r-md)', background: 'var(--surface-2)', border: '1px solid var(--border-soft)',
      },
    });
    const editor = h('div', { style: { display: 'none', position: 'absolute', inset: '0', flexDirection: 'column', gap: 'var(--sp-2)', padding: 'var(--sp-3)' } });
    const emptyNote = () => h('p.wb-note', { text: t('ui.outputPlaceholder') });
    const result = h('div', {}, emptyNote());

    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const startInput = h('input', { type: 'text', inputmode: 'decimal', spellcheck: 'false', value: '00:00:00.000' });
    const endInput = h('input', { type: 'text', inputmode: 'decimal', spellcheck: 'false', value: '00:00:00.000' });
    const lengthChip = h('span.chip.accent', { text: formatDuration(0) });

    const nudgeRow = (which) => h('div.row', {}, ...STEPS.map((step) => h('button.btn.sm', {
      type: 'button',
      title: t('at.nudgeTitle', { step: `${step > 0 ? '+' : ''}${step}` }),
      onclick: () => nudge(which, step),
      text: `${step > 0 ? '+' : '−'}${Math.abs(step)}`,
    })));

    const floatBox = h('input', { type: 'checkbox', checked: !!s.float });
    floatBox.addEventListener('change', () => { s.float = floatBox.checked; });

    const playSelBtn = h('button.btn.sm', { type: 'button', icon: 'play', onclick: () => playRange(sel.start, sel.end) }, t('at.playSelection'));
    const stopBtn = h('button.btn.sm', { type: 'button', icon: 'stop', onclick: () => stopPlayback() }, t('at.stop'));
    const wholeBtn = h('button.btn.sm', { type: 'button', icon: 'play', onclick: () => playRange(0, duration) }, t('at.playWhole'));
    const allBtn = h('button.btn.sm', { type: 'button', icon: 'refresh', onclick: () => setSel(0, duration, 'end') }, t('at.selectAll'));
    const cutBtn = h('button.btn.primary', { type: 'button', icon: 'scissors', disabled: true, onclick: () => cut() }, t('at.cut'));

    /* ------------------------------ waveform ----------------------------- */
    const cssVar = (name, fallback) => (getComputedStyle(root).getPropertyValue(name).trim() || fallback);

    function draw() {
      const w = Math.max(1, Math.round(canvas.clientWidth));
      const hgt = Math.max(1, Math.round(canvas.clientHeight));
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(hgt * dpr);
        wave = null;
      }
      const g = canvas.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, hgt);
      if (!buffer) return;

      if (!wave || wave.length !== w * 2) wave = peaks(buffer.getChannelData(0), w);
      const mid = hgt / 2;
      const x = (ms) => Math.round((ms / duration) * w);

      const a = x(sel.start), b = x(sel.end);
      g.fillStyle = cssVar('--surface-3', '#2a2a2a');
      g.fillRect(0, 0, w, hgt);
      g.fillStyle = cssVar('--accent', '#4c8dff');
      g.globalAlpha = 0.18;
      g.fillRect(Math.min(a, b), 0, Math.max(1, Math.abs(b - a)), hgt);
      g.globalAlpha = 1;

      for (let i = 0; i < w; i++) {
        const inside = i >= Math.min(a, b) && i <= Math.max(a, b);
        g.fillStyle = inside ? cssVar('--accent', '#4c8dff') : cssVar('--fg-dim', '#8a8a8a');
        const top = mid - wave[i * 2 + 1] * (mid - 2);
        const bottom = mid - wave[i * 2] * (mid - 2);
        g.fillRect(i, top, 1, Math.max(1, bottom - top));
      }

      g.strokeStyle = cssVar('--accent', '#4c8dff');
      g.lineWidth = 2;
      for (const px of [a, b]) {
        g.beginPath(); g.moveTo(px + 0.5, 0); g.lineTo(px + 0.5, hgt); g.stroke();
      }

      if (source) {
        const now = playFrom + (ctx.currentTime - playAt) * 1000;
        if (now <= duration) {
          g.strokeStyle = cssVar('--fg', '#eee'); g.lineWidth = 1;
          g.beginPath(); g.moveTo(x(now) + 0.5, 0); g.lineTo(x(now) + 0.5, hgt); g.stroke();
        }
      }
    }

    const observer = new ResizeObserver(() => draw());
    observer.observe(canvas);

    /* ----------------------------- selection ----------------------------- */
    function setSel(start, end, moved) {
      sel = clampSelection({ start, end, duration, moved });
      startInput.value = formatTimecode(sel.start);
      endInput.value = formatTimecode(sel.end);
      lengthChip.textContent = formatDuration(sel.end - sel.start);
      draw();
    }

    const nudge = (which, step) => (which === 'start'
      ? setSel(sel.start + step, sel.end, 'start')
      : setSel(sel.start, sel.end + step, 'end'));

    const readField = (input, which) => {
      const ms = parseTimecode(input.value);
      if (ms === null) {
        input.setAttribute('aria-invalid', 'true');
        input.style.borderColor = 'var(--danger)';
        toast(t('at.badTimecode'), 'err');
        return;
      }
      input.removeAttribute('aria-invalid');
      input.style.borderColor = '';
      if (which === 'start') setSel(ms, sel.end, 'start'); else setSel(sel.start, ms, 'end');
    };
    startInput.addEventListener('change', () => readField(startInput, 'start'));
    endInput.addEventListener('change', () => readField(endInput, 'end'));

    // Dragging on the waveform sets a coarse selection; the fields refine it.
    let dragFrom = null;
    const msAt = (event) => {
      const rect = canvas.getBoundingClientRect();
      const ratio = rect.width ? (event.clientX - rect.left) / rect.width : 0;
      return Math.round(Math.min(1, Math.max(0, ratio)) * duration);
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!buffer) return;
      dragFrom = msAt(e);
      canvas.setPointerCapture(e.pointerId);
      setSel(dragFrom, dragFrom + 1, 'start');
    });
    canvas.addEventListener('pointermove', (e) => {
      if (dragFrom === null) return;
      const now = msAt(e);
      setSel(Math.min(dragFrom, now), Math.max(dragFrom, now), 'end');
    });
    for (const ev of ['pointerup', 'pointercancel']) {
      canvas.addEventListener(ev, () => { dragFrom = null; });
    }

    /* ----------------------------- playback ------------------------------ */
    function stopPlayback() {
      if (source) { try { source.stop(); } catch { /* already finished */ } source.disconnect(); source = null; }
      cancelAnimationFrame(raf); raf = 0;
      draw();
    }

    function playRange(fromMs, toMs) {
      if (!buffer || !ctx) return;
      stopPlayback();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const from = Math.max(0, fromMs) / 1000;
      const seconds = Math.max(0.001, (toMs - fromMs) / 1000);
      source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.onended = () => { if (source) { source = null; cancelAnimationFrame(raf); raf = 0; draw(); } };
      playFrom = fromMs; playAt = ctx.currentTime;
      source.start(0, from, seconds);
      const tick = () => { if (!source) return; draw(); raf = requestAnimationFrame(tick); };
      raf = requestAnimationFrame(tick);
    }

    /* ------------------------------- decode ------------------------------ */
    async function load(file) {
      if (!file) return;
      stopPlayback();
      clearResult();
      if (file.size > MAX_SIZE) { say(t('at.tooBig', { size: fmtBytes(file.size) }), 'danger'); return; }
      say(t('at.decoding'));
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) throw new Error(t('at.noAudioApi'));
        ctx = ctx || new Ctx();
        const bytes = await file.arrayBuffer();
        buffer = await ctx.decodeAudioData(bytes);
      } catch {
        buffer = null;
        showEditor(false);
        say(t('at.notAudio'), 'danger');
        return;
      }
      fileName = file.name || 'audio';
      duration = Math.max(1, Math.round(buffer.duration * 1000));
      wave = null;
      showEditor(true);
      info.replaceChildren(
        h('span.chip', { text: fileName }),
        h('span.chip', { text: formatTimecode(duration) }),
        h('span.chip', { text: t('at.rate', { hz: num(buffer.sampleRate) }) }),
        h('span.chip', { text: t('at.channels', { n: buffer.numberOfChannels }) }),
        h('span.chip', { text: fmtBytes(file.size) }),
      );
      say(t('at.ready'), 'ok');
      setSel(0, duration, 'end');
    }

    /* -------------------------------- cut -------------------------------- */
    function clearResult() {
      if (cutUrl) { URL.revokeObjectURL(cutUrl); cutUrl = null; }
      result.replaceChildren(emptyNote());
    }

    function cut() {
      if (!buffer) return;
      const { from, frames } = sampleRange(sel.start, sel.end, buffer.sampleRate, buffer.length);
      if (frames <= 0) { toast(t('at.emptySelection'), 'err'); return; }
      clearResult();
      const channels = [];
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        channels.push(buffer.getChannelData(c).slice(from, from + frames));
      }
      const wav = encodeWav(channels, buffer.sampleRate, { float: !!s.float });
      const blob = new Blob([wav], { type: 'audio/wav' });
      cutUrl = URL.createObjectURL(blob);
      const filename = extractName(fileName, sel.start, sel.end);
      result.replaceChildren(h('section.card', {}, h('div.card-body.stack.tight', {},
        h('audio', { src: cutUrl, controls: true, preload: 'metadata', style: { width: '100%' } }),
        h('div.row', {},
          h('span.chip.accent', { text: formatDuration((frames / buffer.sampleRate) * 1000) }),
          h('span.chip', { text: t('at.frames', { n: num(frames) }) }),
          h('span.chip', { text: fmtBytes(blob.size) }),
          h('span.chip', { text: filename })),
        h('button.btn.sm', { type: 'button', icon: 'download', onclick: () => download(filename, blob, 'audio/wav') }, t('at.download')),
      )));
      wb.select('export');
      toast(t('at.cutDone'));
    }

    /* ------------------------------ wiring ------------------------------- */
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { load(fileInput.files?.[0]); fileInput.value = ''; });

    function showEditor(on) {
      editor.style.display = on ? 'flex' : 'none';
      drop.style.display = on ? 'none' : '';
      cutBtn.disabled = !on;
    }

    root.addEventListener('sak:unmount', () => {
      stopPlayback();
      observer.disconnect();
      clearResult();
      buffer = null;
      if (ctx) { ctx.close().catch(() => {}); ctx = null; }
    });

    editor.append(
      canvas,
      h('div.row', { style: { flexWrap: 'wrap', flex: 'none' } }, playSelBtn, wholeBtn, stopBtn,
        h('span.chip', { text: t('at.length') }), lengthChip),
    );

    const wb = workbench({
      id: 'audio-trim',
      sections: [
        { id: 'range', label: t('at.secRange'), icon: 'scissors', body: h('div.stack', {},
          wbGroup(null, field(t('at.start'), startInput, t('at.timecodeHint')), nudgeRow('start')),
          wbGroup(null, field(t('at.end'), endInput, t('at.timecodeHint')), nudgeRow('end')),
          wbGroup(null, h('div.row', {}, allBtn))) },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: h('div.stack', {},
          h('label.switch', {}, floatBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('at.float') })),
          result) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('at.intro') }),
          h('p.wb-note', { text: t('at.note') })) },
      ],
      actions: [h('button.btn', { type: 'button', icon: 'music', onclick: pick }, t('at.pick')), cutBtn],
      bar: [info, status],
      stage: h('div', { style: { position: 'absolute', inset: '0' } }, drop, fileInput, editor),
    });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => load(e.dataTransfer?.files?.[0]));

    root.append(wb.el);
  },
};
