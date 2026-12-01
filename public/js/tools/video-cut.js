/* Cut editor: drop a video, place the playhead on the frame you care about,
   split there, delete the pieces you do not want, export what is left.

   The browser plays the source — `URL.createObjectURL` into a `<video>`, no
   ffmpeg — which is what makes frame-by-frame positioning instant. ffmpeg.wasm
   is only asked for the export, at the very end. A container the browser
   cannot open (MKV, AVI) is therefore turned away here rather than shown as a
   black rectangle.

   All the editing logic is in `lib/video-cut.js`, tested there: this file
   draws it, listens to the keyboard, and hands the computed argument lists to
   ffmpeg without ever building one itself.

   The store keeps the settings only. A local file is not restorable on
   reload, so pretending to remember the cuts would only be a lie told at the
   next visit. */

import { h, field, toast, bytes as fmtBytes, download } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';
import {
  MIN_GAP, DEFAULT_FPS, MIN_FPS, MAX_FPS, MODES, PRECISE_MAX_BYTES,
  roundTime, clampTime, frameStep, snapToFrame, formatTime, formatSpan,
  initialSegments, cutPoints, segmentIndexAt,
  splitSegments, removeCut, toggleSegment, restoreAll,
  keptDuration, previewJump,
  exportPlan, outputName, preciseAllowed, normalizeMode, mimeFor,
} from '../lib/video-cut.js';

const MAX_SIZE = 2 * 1024 * 1024 * 1024;   // 32-bit wasm memory
const WARN_SIZE = 500 * 1024 * 1024;

/** Timeline height: a block has to be a 44 px touch target, with room to spare. */
const TIMELINE_H = 72;

/** How far from a cut mark a tap still counts as tapping the cut, in pixels. */
const CUT_GRAB = 12;

export default {
  id: 'video-cut',
  mount(root) {
    const { s } = store('tool.video-cut', { mode: 'fast', preview: false, helpOpen: false });

    /* ------------------------------- state ------------------------------- */
    // Multi-thread core when the page is cross-origin isolated, as in production.
    const mt = window.crossOriginIsolated === true;
    let file = null;
    let sourceUrl = null;
    let duration = 0;                 // seconds
    let fps = DEFAULT_FPS;
    let segs = [];
    let selected = -1;                // index of the selected piece
    let selectedCut = -1;             // index into cutPoints(), when a cut is picked
    let ffmpeg = null, busy = false;
    let resultUrl = null;
    let seeking = false;              // pointer dragging on the timeline

    /* -------------------------------- DOM -------------------------------- */
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'scissors' }),
      h('strong', { text: t('vc.dropTitle') }),
      h('span.wb-empty-hint', { text: t('vc.dropHint') }));

    const fileInput = h('input', { type: 'file', accept: 'video/*', style: { display: 'none' } });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const info = h('div.row', { style: { flexWrap: 'wrap' } });
    const bar = h('div', { style: { height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--accent)', width: '0%', transition: 'width 160ms' } });
    const barWrap = h('div', { style: { flex: '1 1 120px', height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--surface-3)', overflow: 'hidden', display: 'none' } }, bar);

    const video = h('video', {
      preload: 'metadata', playsinline: true,
      style: { width: '100%', flex: '1 1 auto', minHeight: '0', height: '0', objectFit: 'contain', borderRadius: 'var(--r-md)', background: '#000', display: 'block' },
    });

    const canvas = h('canvas', {
      role: 'slider', tabindex: '0', 'aria-label': t('vc.timelineLabel'),
      style: {
        width: '100%', height: `${TIMELINE_H}px`, flex: 'none', display: 'block', touchAction: 'none', cursor: 'pointer',
        borderRadius: 'var(--r-md)', background: 'var(--surface-2)', border: '1px solid var(--border-soft)',
      },
    });

    const editor = h('div', { style: { display: 'none', position: 'absolute', inset: '0', flexDirection: 'column', gap: 'var(--sp-2)', padding: 'var(--sp-3)' } });
    const emptyNote = () => h('p.wb-note', { text: t('ui.outputPlaceholder') });
    const result = h('div', {}, emptyNote());
    const showEditor = (on) => { editor.style.display = on ? 'flex' : 'none'; drop.style.display = on ? 'none' : ''; };

    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const posChip = h('span.chip.accent', { text: formatTime(0) });
    const durChip = h('span.chip', { text: formatTime(0) });
    const keptChip = h('span.chip', { text: '' });
    const selChip = h('span.chip', { text: '' });

    const playBtn = h('button.btn.sm', { type: 'button', icon: 'play', onclick: () => togglePlay() }, t('vc.play'));
    const backBtn = h('button.btn.sm', { type: 'button', icon: 'chevron', title: t('vc.prevFrame'), onclick: () => nudge(-1) }, t('vc.prevFrame'));
    const fwdBtn = h('button.btn.sm', { type: 'button', icon: 'chevron', title: t('vc.nextFrame'), onclick: () => nudge(1) }, t('vc.nextFrame'));
    const splitBtn = h('button.btn', { type: 'button', icon: 'scissors', onclick: () => doSplit() }, t('vc.split'));
    const eraseBtn = h('button.btn.sm', { type: 'button', icon: 'trash', onclick: () => doToggle() }, t('vc.erase'));
    const dropCutBtn = h('button.btn.sm', { type: 'button', icon: 'x', onclick: () => doRemoveCut() }, t('vc.removeCut'));
    const restoreBtn = h('button.btn.sm', { type: 'button', icon: 'refresh', onclick: () => doRestoreAll() }, t('vc.restoreAll'));
    const resetBtn = h('button.btn.sm', { type: 'button', icon: 'trash', onclick: () => reset(true) }, t('vc.reset'));

    const previewBox = h('input', { type: 'checkbox', checked: !!s.preview });
    const modeSelect = h('select', {}, ...MODES.map((m) => h('option', { value: m, text: t(`vc.mode.${m}`), selected: m === normalizeMode(s.mode) })));
    const modeHint = h('p', { style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' }, text: '' });
    const exportBtn = h('button.btn.primary', { type: 'button', icon: 'download', onclick: () => runExport() }, t('vc.export'));

    const help = h('details', { open: !!s.helpOpen },
      h('summary', { style: { cursor: 'pointer', color: 'var(--fg-muted)', fontSize: '13.5px' }, text: t('vc.shortcutsTitle') }),
      h('div.stack.tight', { style: { marginTop: 'var(--sp-3)' } },
        ...['arrows', 'shiftArrows', 'jkl', 'space', 'split', 'erase'].map((k) => h('div.row', {},
          h('span.chip.accent', { text: t(`vc.key.${k}`) }),
          h('span', { text: t(`vc.keyDesc.${k}`), style: { fontSize: '13px', color: 'var(--fg-muted)' } }))),
        h('p', { style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' }, text: t('vc.shortcutsNote') })));
    help.addEventListener('toggle', () => { s.helpOpen = help.open; });

    /* ------------------------------ drawing ------------------------------ */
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
      g.fillStyle = cssVar('--surface-3', '#2a2a2a');
      g.fillRect(0, 0, w, hgt);
      if (!segs.length || duration <= 0) return;

      const x = (time) => (time / duration) * w;
      const accent = cssVar('--accent', '#4c8dff');
      const dim = cssVar('--fg-dim', '#8a8a8a');
      const fg = cssVar('--fg', '#eeeeee');
      const surface = cssVar('--surface-2', '#1e1e1e');

      segs.forEach((seg, i) => {
        const a = x(seg.start), b = x(seg.end);
        const width = Math.max(1, b - a);
        g.fillStyle = seg.kept ? accent : surface;
        g.globalAlpha = seg.kept ? (i === selected ? 0.55 : 0.32) : 1;
        g.fillRect(a, 0, width, hgt);
        g.globalAlpha = 1;

        if (!seg.kept) {
          // Deleted pieces stay on the timeline, hatched: they can come back.
          g.save();
          g.beginPath(); g.rect(a, 0, width, hgt); g.clip();
          g.strokeStyle = dim; g.globalAlpha = 0.5; g.lineWidth = 1;
          for (let px = a - hgt; px < b + hgt; px += 8) {
            g.beginPath(); g.moveTo(px, hgt); g.lineTo(px + hgt, 0); g.stroke();
          }
          g.restore();
          g.globalAlpha = 1;
        }

        if (i === selected) {
          g.strokeStyle = fg; g.lineWidth = 2;
          g.strokeRect(a + 1, 1, Math.max(1, width - 2), hgt - 2);
        }

        if (width > 34) {
          g.fillStyle = seg.kept ? fg : dim;
          g.font = '600 12px system-ui, sans-serif';
          g.textBaseline = 'top';
          g.fillText(String(i + 1), a + 6, 6);
          if (width > 68) {
            g.font = '11px system-ui, sans-serif';
            g.fillText(formatSpan(seg.end - seg.start), a + 6, 22);
          }
        }
      });

      cutPoints(segs).forEach((cut, i) => {
        const px = x(cut);
        g.strokeStyle = i === selectedCut ? fg : dim;
        g.lineWidth = i === selectedCut ? 3 : 2;
        g.beginPath(); g.moveTo(px, 0); g.lineTo(px, hgt); g.stroke();
        g.fillStyle = i === selectedCut ? fg : dim;
        g.beginPath(); g.arc(px, hgt - 7, i === selectedCut ? 6 : 4, 0, Math.PI * 2); g.fill();
      });

      const head = x(clampTime(video.currentTime || 0, duration));
      g.strokeStyle = cssVar('--danger', '#e05555');
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(head, 0); g.lineTo(head, hgt); g.stroke();
    }

    const observer = new ResizeObserver(() => draw());
    observer.observe(canvas);

    /* ------------------------------ refresh ------------------------------ */
    function refresh() {
      posChip.textContent = formatTime(video.currentTime || 0);
      durChip.textContent = formatTime(duration);
      const kept = keptDuration(segs);
      const alive = segs.filter((x) => x.kept).length;
      keptChip.textContent = tn('vc.keptSummary', alive, { dur: formatTime(kept) });
      keptChip.className = alive ? 'chip' : 'chip danger';

      if (selected >= 0 && selected < segs.length) {
        const seg = segs[selected];
        selChip.textContent = t('vc.selected', { n: selected + 1, dur: formatSpan(seg.end - seg.start) });
        selChip.style.display = '';
        eraseBtn.disabled = false;
        eraseBtn.replaceChildren(document.createTextNode(seg.kept ? t('vc.erase') : t('vc.restore')));
      } else {
        selChip.style.display = 'none';
        eraseBtn.disabled = true;
        eraseBtn.replaceChildren(document.createTextNode(t('vc.erase')));
      }
      dropCutBtn.disabled = selectedCut < 0;
      splitBtn.disabled = !duration;

      const mode = normalizeMode(modeSelect.value);
      const plan = exportPlan(segs, { mode, filename: file?.name || '', threads: mt ? 4 : 0 });
      exportBtn.disabled = busy || !plan.ok;
      modeHint.textContent = [
        t(mode === 'precise' ? 'vc.modeHint.precise' : 'vc.modeHint.fast'),
        plan.passthrough ? t('vc.passthroughNote') : '',
      ].filter(Boolean).join(' ');
      playBtn.replaceChildren(document.createTextNode(video.paused ? t('vc.play') : t('vc.pause')));
      draw();
    }

    /* ----------------------------- positioning --------------------------- */
    const seekTo = (time) => {
      if (!duration) return;
      video.currentTime = clampTime(time, duration);
      refresh();
    };

    const nudge = (frames, unit = 'frame') => {
      const step = unit === 'second' ? 1 : frameStep(fps);
      const next = (video.currentTime || 0) + frames * step;
      seekTo(unit === 'second' ? next : snapToFrame(next, fps, duration));
    };

    function togglePlay() {
      if (!duration) return;
      if (video.paused) video.play().catch(() => {}); else video.pause();
      refresh();
    }

    /* ------------------------------ editing ------------------------------ */
    function select(index) {
      selected = (index >= 0 && index < segs.length) ? index : -1;
      selectedCut = -1;
      refresh();
    }

    function doSplit() {
      if (!duration) return;
      const at = snapToFrame(video.currentTime || 0, fps, duration);
      const next = splitSegments(segs, at);
      if (next === segs) { toast(t('vc.cutRefused', { gap: MIN_GAP.toFixed(1) }), 'err'); return; }
      segs = next;
      select(segmentIndexAt(segs, at));
      toast(t('vc.cutDone', { at: formatTime(at) }));
    }

    function doToggle() {
      if (selected < 0) return;
      segs = toggleSegment(segs, selected);
      refresh();
    }

    function doRemoveCut() {
      if (selectedCut < 0) return;
      const cut = cutPoints(segs)[selectedCut];
      const next = removeCut(segs, cut, { tolerance: 1e-6 });
      if (next === segs) return;
      segs = next;
      selectedCut = -1;
      select(segmentIndexAt(segs, cut));
      toast(t('vc.cutRemoved'));
    }

    function doRestoreAll() {
      segs = restoreAll(segs);
      refresh();
    }

    /* ---------------------------- timeline input -------------------------- */
    const timeAt = (event) => {
      const rect = canvas.getBoundingClientRect();
      const ratio = rect.width ? (event.clientX - rect.left) / rect.width : 0;
      return clampTime(Math.min(1, Math.max(0, ratio)) * duration, duration);
    };

    canvas.addEventListener('pointerdown', (e) => {
      if (!duration) return;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      const rect = canvas.getBoundingClientRect();
      const at = timeAt(e);

      // A cut mark wins over the block behind it: it is the only way to pick
      // one, and it is a thin target.
      const cuts = cutPoints(segs);
      let hit = -1, best = CUT_GRAB;
      cuts.forEach((cut, i) => {
        const px = rect.width ? (cut / duration) * rect.width : 0;
        const d = Math.abs(px - (e.clientX - rect.left));
        if (d <= best) { best = d; hit = i; }
      });
      if (hit >= 0) {
        selected = -1; selectedCut = hit;
        seekTo(cuts[hit]);
        return;
      }

      seeking = true;
      const index = segmentIndexAt(segs, at);
      selectedCut = -1;
      selected = index;
      // A plain tap on a block puts the playhead at its start, as the spec
      // asks; a drag then takes over and scrubs freely.
      seekTo(index >= 0 ? segs[index].start : at);
    });
    canvas.addEventListener('pointermove', (e) => { if (seeking) seekTo(timeAt(e)); });
    for (const ev of ['pointerup', 'pointercancel']) canvas.addEventListener(ev, () => { seeking = false; });

    /* ------------------------------ keyboard ------------------------------ */
    const typing = (el) => !!el && (el.isContentEditable
      || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

    function onKey(e) {
      if (!duration || e.ctrlKey || e.metaKey || e.altKey) return;
      if (typing(e.target) || e.target?.closest?.('.wb-tabs')) return;
      if (!root.isConnected) return;
      switch (e.key) {
        case 'ArrowLeft': nudge(-1, e.shiftKey ? 'second' : 'frame'); break;
        case 'ArrowRight': nudge(1, e.shiftKey ? 'second' : 'frame'); break;
        case 'j': case 'J': nudge(-1, 'second'); break;
        case 'k': case 'K': video.pause(); refresh(); break;
        case 'l': case 'L': nudge(1, 'second'); break;
        case ' ': togglePlay(); break;
        case 's': case 'S': doSplit(); break;
        case 'Delete': case 'Backspace': doToggle(); break;
        default: return;
      }
      e.preventDefault();
    }
    document.addEventListener('keydown', onKey);

    /* ------------------------------- preview ------------------------------ */
    previewBox.addEventListener('change', () => { s.preview = previewBox.checked; });

    video.addEventListener('timeupdate', () => {
      if (previewBox.checked && !video.paused && segs.length) {
        const jump = previewJump(segs, video.currentTime || 0);
        if (jump.action === 'seek') video.currentTime = jump.time;
        else if (jump.action === 'stop') video.pause();
      }
      posChip.textContent = formatTime(video.currentTime || 0);
      draw();
    });
    for (const ev of ['play', 'pause', 'seeked']) video.addEventListener(ev, () => refresh());

    /* ------------------------------- engine ------------------------------- */
    async function loadEngine() {
      if (ffmpeg) return ffmpeg;
      say(t('vc.loadingEngine'));
      barWrap.style.display = '';
      let FFmpeg, fetchFile;
      try {
        ({ FFmpeg } = await import('/vendor/ffmpeg/index.js'));
        ({ fetchFile } = await import('/vendor/util/index.js'));
      } catch {
        throw new Error(t('vc.engineMissing'));
      }
      const ff = new FFmpeg();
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

    /* -------------------------------- export ------------------------------ */
    function clearResult() {
      if (resultUrl) { URL.revokeObjectURL(resultUrl); resultUrl = null; }
      result.replaceChildren(emptyNote());
    }

    function show(blob, filename, note) {
      resultUrl = URL.createObjectURL(blob);
      wb.select('output');
      result.replaceChildren(h('section.card', {}, h('div.card-body.stack.tight', {},
        h('video', {
          src: resultUrl, controls: true, preload: 'metadata', playsinline: true,
          style: { width: '100%', maxHeight: '320px', borderRadius: 'var(--r-md)', background: '#000' },
        }),
        h('div.row', {},
          h('span.chip.accent', { text: formatTime(keptDuration(segs)) }),
          h('span.chip', { text: fmtBytes(blob.size) }),
          h('span.chip', { text: filename })),
        note ? h('p', { style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' }, text: note }) : null,
        h('button.btn.sm', { type: 'button', icon: 'download', onclick: () => download(filename, blob, blob.type) }, t('vc.download')),
      )));
    }

    async function runExport() {
      if (!file || busy) return;
      const mode = normalizeMode(modeSelect.value);
      if (mode === 'precise' && !preciseAllowed(file.size)) {
        say(t('vc.preciseTooBig', { size: fmtBytes(PRECISE_MAX_BYTES) }), 'danger');
        return;
      }
      const plan = exportPlan(segs, { mode, filename: file.name || 'video', threads: mt ? 4 : 0 });
      if (!plan.ok) { say(t('vc.nothingKept'), 'danger'); return; }

      busy = true; exportBtn.disabled = true; clearResult();
      video.pause();
      const filename = outputName(file.name || 'video', plan.ext);

      if (plan.passthrough) {
        show(file, filename, t('vc.passthroughNote'));
        say(t('vc.done'), 'ok');
        busy = false; refresh();
        return;
      }

      bar.style.width = '0%';
      let ff = null;
      try {
        ff = await loadEngine();
        barWrap.style.display = '';
        say(file.size > WARN_SIZE ? t('vc.readingBig') : t('vc.reading'));
        await ff.writeFile('input', await ffmpeg.fetchFile(file));

        const steps = plan.parts.length + (plan.concat ? 1 : 0);
        let step = 0;
        const onProgress = ({ progress }) => {
          const within = Math.min(1, Math.max(0, Number(progress) || 0));
          bar.style.width = `${Math.min(100, ((step + within) / steps) * 100)}%`;
        };
        ff.on('progress', onProgress);

        for (const part of plan.parts) {
          say(t('vc.cutting', { i: step + 1, n: plan.parts.length, mode: t(`vc.mode.${mode}`) }));
          const code = await ff.exec(part.args);
          if (code !== 0) { ff.off('progress', onProgress); say(t('vc.failed'), 'danger'); return; }
          step++;
        }

        if (plan.concat) {
          say(t('vc.joining'));
          await ff.writeFile(plan.list.name, new TextEncoder().encode(plan.list.content));
          const code = await ff.exec(plan.concat);
          if (code !== 0) { ff.off('progress', onProgress); say(t('vc.failed'), 'danger'); return; }
        }
        ff.off('progress', onProgress);

        let data;
        try { data = await ff.readFile(plan.output); } catch { say(t('vc.failed'), 'danger'); return; }
        const blob = new Blob([data.buffer], { type: mimeFor(plan.ext) });
        data = null;
        bar.style.width = '100%';
        show(blob, filename, mode === 'fast' ? t('vc.fastNote') : '');
        say(tn('vc.exported', plan.ranges.length, { dur: formatTime(keptDuration(segs)) }), 'ok');
      } catch (e) {
        say(e.message || t('vc.error'), 'danger');
      } finally {
        // The virtual filesystem shares the 32-bit heap the next export needs:
        // nothing of this one is allowed to stay behind.
        if (ff) for (const name of plan.files) await ff.deleteFile(name).catch(() => {});
        busy = false;
        refresh();
      }
    }

    modeSelect.addEventListener('change', () => { s.mode = normalizeMode(modeSelect.value); refresh(); });

    /* -------------------------------- source ------------------------------ */
    function reset(clearStatus) {
      video.pause();
      if (sourceUrl) { URL.revokeObjectURL(sourceUrl); sourceUrl = null; }
      video.removeAttribute('src');
      video.load();
      clearResult();
      file = null; duration = 0; fps = DEFAULT_FPS; segs = []; selected = -1; selectedCut = -1;
      showEditor(false);
      fileInput.value = '';
      if (clearStatus) status.replaceChildren();
      draw();
    }

    /**
     * The source's frame rate, measured rather than guessed.
     *
     * No browser exposes it as a number, and counting decoded frames over
     * elapsed time is worthless as soon as the user seeks. What is reliable is
     * `requestVideoFrameCallback`, which hands back the `mediaTime` of each
     * frame actually presented: playing muted for a fraction of a second and
     * taking the median gap between consecutive frames gives the real cadence.
     *
     * Firefox has no such callback and keeps the 30 images/s fallback, which
     * only makes the arrow keys step by a slightly wrong amount, never breaks
     * anything: the cut still lands where the playhead is.
     */
    function probeFps() {
      if (typeof video.requestVideoFrameCallback !== 'function' || !duration) return;
      const times = [];
      const wasMuted = video.muted;
      let done = false;

      const finish = () => {
        if (done) return;
        done = true;
        video.pause();
        video.muted = wasMuted;
        video.currentTime = 0;
        const gaps = times.slice(1).map((x, i) => x - times[i]).filter((d) => d > 0.001 && d < 1);
        if (gaps.length < 3) { refresh(); return; }
        gaps.sort((a, b) => a - b);
        const median = gaps[Math.floor(gaps.length / 2)];
        const measured = 1 / median;
        // Snapped onto the cadence it is obviously meant to be: a median over
        // a dozen frames lands near 25 or 29,97, never exactly on it.
        const known = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 120];
        const near = known.find((k) => Math.abs(k - measured) / k < 0.03);
        fps = near || Math.min(MAX_FPS, Math.max(MIN_FPS, Math.round(measured * 1000) / 1000));
        refresh();
      };

      const onFrame = (now, meta) => {
        if (done) return;
        times.push(Number(meta?.mediaTime) || 0);
        if (times.length >= 12) { finish(); return; }
        video.requestVideoFrameCallback(onFrame);
      };

      video.muted = true;
      video.currentTime = 0;
      video.requestVideoFrameCallback(onFrame);
      video.play().then(() => setTimeout(finish, 900)).catch(() => { video.muted = wasMuted; });
    }

    function load(dropped) {
      if (!dropped || busy) return;
      if (dropped.size > MAX_SIZE) { say(t('vc.tooBig', { size: fmtBytes(dropped.size) }), 'danger'); return; }
      reset(false);
      file = dropped;
      sourceUrl = URL.createObjectURL(dropped);
      say(dropped.size > WARN_SIZE ? t('vc.readingBig') : t('vc.reading'));
      video.src = sourceUrl;

      const ready = (seconds) => {
        duration = roundTime(seconds);
        segs = initialSegments(duration);
        selected = 0; selectedCut = -1;
        showEditor(true);
        video.controls = false;
        info.replaceChildren(
          h('span.chip', { text: file.name || 'video' }),
          h('span.chip', { text: formatTime(duration) }),
          ...(video.videoWidth ? [h('span.chip', { text: `${video.videoWidth} × ${video.videoHeight}` })] : []),
          h('span.chip', { text: fmtBytes(file.size) }),
        );
        say(t('vc.ready'), 'ok');
        refresh();
        probeFps();
      };

      video.onloadedmetadata = () => {
        const seconds = Number(video.duration);
        if (Number.isFinite(seconds) && seconds > 0) { ready(seconds); return; }

        // A WebM written by MediaRecorder carries no duration in its header:
        // the browser only works it out after a seek past the end. Without
        // this, a perfectly readable screen capture would be turned away.
        let settled = false;
        const onChange = () => {
          const found = Number(video.duration);
          if (settled || !Number.isFinite(found) || found <= 0) return;
          settled = true;
          video.removeEventListener('durationchange', onChange);
          video.currentTime = 0;
          ready(found);
        };
        video.addEventListener('durationchange', onChange);
        video.currentTime = 1e7;
        setTimeout(() => {
          if (settled) return;
          settled = true;
          video.removeEventListener('durationchange', onChange);
          say(t('vc.notPlayable'), 'danger');
          reset(false);
        }, 5000);
      };
      video.onerror = () => { say(t('vc.notPlayable'), 'danger'); reset(false); };
    }

    /* ------------------------------- wiring ------------------------------- */
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => load(fileInput.files?.[0]));

    root.addEventListener('sak:unmount', () => {
      document.removeEventListener('keydown', onKey);
      observer.disconnect();
      reset(false);
      // The engine holds a wasm heap and a worker of its own: leaving the tool
      // gives both back rather than waiting for a page reload.
      if (ffmpeg) { try { ffmpeg.terminate(); } catch { /* already gone */ } }
      ffmpeg = null;
    });

    // One line each, scrolling sideways on a narrow screen: the picture keeps the height.
    const strip = { flexWrap: 'nowrap', flex: 'none', overflowX: 'auto', scrollbarWidth: 'thin', paddingBottom: '2px' };
    for (const b of [playBtn, backBtn, fwdBtn, splitBtn, eraseBtn, dropCutBtn, restoreBtn, resetBtn]) b.style.flex = 'none';
    editor.append(
      video,
      h('div.row', { style: strip }, playBtn, backBtn, fwdBtn, posChip, durChip),
      canvas,
      h('div.row', { style: strip }, splitBtn, eraseBtn, dropCutBtn, restoreBtn, resetBtn),
    );

    const wb = workbench({
      id: 'video-cut',
      sections: [
        { id: 'export', label: t('wb.sec.export'), icon: 'settings', body: h('div.stack', {},
          wbGroup(null, h('div.row', { style: { flexWrap: 'wrap' } }, keptChip, selChip)),
          wbGroup(null,
            h('label.switch', {}, previewBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('vc.previewMontage') }))),
          wbGroup(null, field(t('vc.exportMode'), modeSelect, t('vc.exportModeHint')), modeHint)) },
        { id: 'output', label: t('wb.sec.output'), icon: 'download', body: h('div.stack', {}, result) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          help,
          h('p.wb-note', { text: t('vc.intro') }),
          h('p.wb-note', { text: mt ? t('vc.noteMt') : t('vc.noteSt') })) },
      ],
      actions: [h('button.btn', { type: 'button', icon: 'video', onclick: pick }, t('vc.pick')), exportBtn],
      bar: [info, status, barWrap],
      stage: h('div', { style: { position: 'absolute', inset: '0' } }, drop, fileInput, editor),
    });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => load(e.dataTransfer?.files?.[0]));
    root.append(wb.el);

    draw();
  },
};
