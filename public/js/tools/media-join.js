/* Media joiner: drop several sound files — or several videos — into a
   timeline, order them, and get one file with all of them end to end.

   The engine is the ffmpeg.wasm already vendored for the story splitter and
   the audio extractor. Each dropped file is written once to ffmpeg's in-memory
   filesystem, probed there for its duration and its streams, and deleted the
   moment it leaves the timeline. Nothing is uploaded, and nothing survives the
   screen.

   The command line — including the `xfade` / `acrossfade` chain that makes the
   transitions — is built in `lib/media-join.js`, out of typed and validated
   values only, and tested there. Nothing in this file concatenates a file name
   into an argument. */

import { h, field, toast, bytes as fmtBytes, download, segmented } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import { FORMAT_IDS, SAMPLE_RATES, formatSpec } from '../lib/audio-extract.js';
import {
  MAX_CLIPS, MAX_TOTAL_MS, MAX_TRANSITION_MS, MIN_TRANSITION_MS,
  VIDEO_TRANSITIONS, AUDIO_CURVES, SIZE_PRESETS, FPS_CHOICES, VIDEO_PRESETS, VIDEO_AUDIO_BITRATES,
  normalizeMode, normalizeTransition, normalizeCurve, normalizePreset, normalizeCrf,
  normalizeSizeId, normalizeFpsChoice, normalizeAudioFormat, normalizeAudioBitrate,
  normalizeSampleRate, normalizeChannels,
  parseProbe, normalizeClips, clampTransitionMs, planTimeline, resolveSize, resolveFps,
  inputName, outputName, downloadName, buildAudioArgs, buildVideoArgs,
  estimateBytes, estimateVideoKbps, timelineIssue,
} from '../lib/media-join.js';

const MAX_SIZE = 2 * 1024 * 1024 * 1024;        // 32-bit wasm memory
const MAX_TOTAL_INPUT = 1.5 * 1024 * 1024 * 1024;

const fmtDur = (ms) => {
  const total = Math.max(0, Math.round(Number(ms) || 0)) / 1000;
  const m = Math.floor(total / 60);
  return m > 0 ? t('mj.durMin', { m, s: (total % 60).toFixed(1).padStart(4, '0') }) : t('mj.durSec', { s: total.toFixed(1) });
};

export default {
  id: 'media-join',
  mount(root) {
    const { s } = store('tool.media-join', {
      mode: 'audio',
      format: 'mp3', bitrate: 192, sampleRate: 0, channels: 0, normalize: false,
      sizeId: 'source', fpsChoice: 0, crf: 23, preset: 'veryfast', videoAudioBitrate: 128,
      transition: 'fade', transitionMs: 0, curve: 'tri',
    });
    s.mode = normalizeMode(s.mode);
    s.format = normalizeAudioFormat(s.format);
    s.sampleRate = normalizeSampleRate(s.sampleRate);
    s.channels = normalizeChannels(s.channels);
    s.sizeId = normalizeSizeId(s.sizeId);
    s.fpsChoice = normalizeFpsChoice(s.fpsChoice);
    s.crf = normalizeCrf(s.crf);
    s.preset = normalizePreset(s.preset);
    s.transition = normalizeTransition(s.transition);
    s.curve = normalizeCurve(s.curve);
    s.transitionMs = Math.min(MAX_TRANSITION_MS, Math.max(0, Math.round(Number(s.transitionMs) || 0)));

    /* ------------------------------- state -------------------------------- */
    let ffmpeg = null;          // the engine, loaded on first drop
    let log = '';               // last exec's output, read only by parseProbe
    let busy = false;
    let clips = [];             // the timeline: [{ name, file, label, durationMs, … }]
    let used = new Set();       // MEMFS names in use, so two clips never collide
    let outUrl = null;
    let dragIndex = null;

    // `globalThis` plutôt que `window` : le module doit rester montable hors
    // navigateur, c'est ce que vérifie `test/media-join.test.js`.
    const mt = globalThis.crossOriginIsolated === true;
    const isVideo = () => s.mode === 'video';

    /* -------------------------------- DOM --------------------------------- */
    const dropTitle = h('strong', { text: t(`mj.dropTitle.${s.mode}`) });
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'forward' }),
      dropTitle,
      h('span.wb-empty-hint', { text: t('mj.dropHint') }));

    const fileInput = h('input', { type: 'file', accept: 'audio/*,video/*', multiple: true, style: { display: 'none' } });
    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const bar = h('div', { style: { height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--accent)', width: '0%', transition: 'width 160ms' } });
    const barWrap = h('div', { style: { flex: '1 1 120px', height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--surface-3)', overflow: 'hidden', display: 'none' } }, bar);
    const ribbon = h('div', {
      style: {
        display: 'flex', gap: '2px', height: '34px', borderRadius: 'var(--r-md)', overflow: 'hidden',
        background: 'var(--surface-3)', border: '1px solid var(--border-soft)',
      },
    });
    const list = h('div.stack.tight');
    const summary = h('div.row', { style: { flexWrap: 'wrap' } });
    const emptyNote = () => h('p.wb-note', { text: t('ui.outputPlaceholder') });
    const result = h('div.stack', {}, emptyNote());
    const timeline = h('div.stack', {}, ribbon, list);

    const say = (text, kind = '') => (text
      ? status.replaceChildren(h('span.chip', { class: kind, text }))
      : status.replaceChildren());
    const progress = (ratio) => { bar.style.width = `${Math.min(100, Math.max(0, ratio * 100))}%`; };

    /* ------------------------------ options ------------------------------- */
    const modePicker = segmented(
      [{ value: 'audio', label: t('mj.mode.audio') }, { value: 'video', label: t('mj.mode.video') }],
      s.mode,
      (value) => setMode(value),
    );

    const formatPicker = segmented(
      FORMAT_IDS.map((id) => ({ value: id, label: t(`ax.format.${id}`) })),
      s.format,
      (value) => { s.format = normalizeAudioFormat(value); rebuildBitrates(); refresh(); },
    );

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
      const current = normalizeAudioBitrate(s.format, s.bitrate);
      for (const b of spec.bitrates) {
        bitrateSelect.append(h('option', { value: String(b), text: t('ax.kbps', { n: b }), selected: b === current }));
      }
      s.bitrate = current;
    };
    bitrateSelect.addEventListener('change', () => { s.bitrate = normalizeAudioBitrate(s.format, bitrateSelect.value); refresh(); });

    const rateSelect = h('select');
    for (const hz of SAMPLE_RATES) {
      rateSelect.append(h('option', {
        value: String(hz), selected: hz === s.sampleRate,
        text: hz === 0 ? t('mj.rateDefault') : t('ax.hz', { n: num(hz) }),
      }));
    }
    rateSelect.addEventListener('change', () => { s.sampleRate = normalizeSampleRate(rateSelect.value); refresh(); });

    const channelSelect = h('select');
    for (const [value, key] of [[0, 'mj.channelsDefault'], [1, 'ax.mono'], [2, 'ax.stereo']]) {
      channelSelect.append(h('option', { value: String(value), text: t(key), selected: value === s.channels }));
    }
    channelSelect.addEventListener('change', () => { s.channels = normalizeChannels(channelSelect.value); refresh(); });

    const normalizeBox = h('input', { type: 'checkbox', checked: !!s.normalize });
    normalizeBox.addEventListener('change', () => { s.normalize = normalizeBox.checked; });

    const sizeSelect = h('select');
    for (const preset of SIZE_PRESETS) {
      sizeSelect.append(h('option', { value: preset.id, selected: preset.id === s.sizeId, text: t(`mj.size.${preset.id}`) }));
    }
    sizeSelect.addEventListener('change', () => { s.sizeId = normalizeSizeId(sizeSelect.value); refresh(); });

    const fpsSelect = h('select');
    for (const fps of FPS_CHOICES) {
      fpsSelect.append(h('option', { value: String(fps), selected: fps === s.fpsChoice, text: fps === 0 ? t('mj.fpsSource') : t('mj.fps', { n: fps }) }));
    }
    fpsSelect.addEventListener('change', () => { s.fpsChoice = normalizeFpsChoice(fpsSelect.value); refresh(); });

    const crfInput = h('input', { type: 'number', min: '16', max: '34', step: '1', value: String(s.crf) });
    crfInput.addEventListener('input', () => { s.crf = normalizeCrf(crfInput.value); refresh(); });

    const presetSelect = h('select');
    for (const preset of VIDEO_PRESETS) {
      presetSelect.append(h('option', { value: preset, selected: preset === s.preset, text: t(`mj.preset.${preset}`) }));
    }
    presetSelect.addEventListener('change', () => { s.preset = normalizePreset(presetSelect.value); });

    const videoAudioSelect = h('select');
    for (const b of VIDEO_AUDIO_BITRATES) {
      videoAudioSelect.append(h('option', { value: String(b), selected: b === s.videoAudioBitrate, text: t('ax.kbps', { n: b }) }));
    }
    videoAudioSelect.addEventListener('change', () => {
      const value = Number(videoAudioSelect.value);
      s.videoAudioBitrate = VIDEO_AUDIO_BITRATES.includes(value) ? value : 128;
      refresh();
    });

    const transitionSelect = h('select');
    for (const name of VIDEO_TRANSITIONS) {
      transitionSelect.append(h('option', { value: name, selected: name === s.transition, text: t(`mj.transition.${name}`) }));
    }
    transitionSelect.addEventListener('change', () => { s.transition = normalizeTransition(transitionSelect.value); refresh(); });

    const curveSelect = h('select');
    for (const curve of AUDIO_CURVES) {
      curveSelect.append(h('option', { value: curve, selected: curve === s.curve, text: t(`mj.curve.${curve}`) }));
    }
    curveSelect.addEventListener('change', () => { s.curve = normalizeCurve(curveSelect.value); });

    const transitionMsInput = h('input', { type: 'number', min: '0', max: String(MAX_TRANSITION_MS), step: '100', value: String(s.transitionMs) });
    transitionMsInput.addEventListener('input', () => {
      s.transitionMs = Math.min(MAX_TRANSITION_MS, Math.max(0, Math.round(Number(transitionMsInput.value) || 0)));
      refresh();
    });

    const joinBtn = h('button.btn.primary', { type: 'button', icon: 'play', onclick: () => join() }, t('mj.join'));
    const clearBtn = h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: () => clearTimeline() }, t('mj.clearAll'));

    const audioOptions = h('div.stack', {},
      h('div.stack.tight', {}, h('strong', { text: t('mj.format'), style: { fontSize: '13px' } }), formatPicker),
      field(t('ax.bitrate'), bitrateSelect, t('ax.bitrateHint')),
      field(t('ax.sampleRate'), rateSelect, t('mj.rateHint')),
      field(t('ax.channels'), channelSelect, t('mj.channelsHint')),
      h('label.switch', {}, normalizeBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('ax.normalize') })),
      h('p', { style: { fontSize: '12px', color: 'var(--fg-dim)', margin: '0' }, text: t('mj.normalizeHint') }),
    );

    const videoOptions = h('div.stack', {},
      field(t('mj.size'), sizeSelect, t('mj.sizeHint')),
      field(t('mj.fpsLabel'), fpsSelect, t('mj.fpsHint')),
      field(t('mj.quality'), crfInput, t('mj.qualityHint')),
      field(t('mj.presetLabel'), presetSelect, t('mj.presetHint')),
      field(t('mj.videoAudio'), videoAudioSelect, t('mj.videoAudioHint')),
    );

    const transitionField = field(t('mj.transitionLabel'), transitionSelect, t('mj.transitionHint'));
    const curveField = field(t('mj.curveLabel'), curveSelect, t('mj.curveHint'));
    const transitionRow = wbGroup(null,
      transitionField,
      field(t('mj.transitionMs'), transitionMsInput, t('mj.transitionMsHint')),
      curveField);

    /* ------------------------------ timeline ------------------------------ */
    function freeName() {
      for (let i = 0; i < 1000; i++) {
        const name = inputName(i);
        if (!used.has(name)) return name;
      }
      return null;
    }

    function move(from, to) {
      if (to < 0 || to >= clips.length || from === to) return;
      const [clip] = clips.splice(from, 1);
      clips.splice(to, 0, clip);
      refresh();
    }

    async function removeAt(index) {
      const clip = clips[index];
      if (!clip || busy) return;
      clips.splice(index, 1);
      used.delete(clip.name);
      await ffmpeg?.deleteFile(clip.name).catch(() => {});
      refresh();
    }

    async function clearTimeline() {
      if (busy) return;
      const gone = clips;
      clips = [];
      used = new Set();
      clearResult();
      refresh();
      for (const clip of gone) await ffmpeg?.deleteFile(clip.name).catch(() => {});
    }

    function renderRibbon(plan) {
      ribbon.replaceChildren();
      if (!clips.length) { ribbon.style.display = 'none'; return; }
      ribbon.style.display = 'flex';
      const total = clips.reduce((acc, c) => acc + c.durationMs, 0) || 1;
      clips.forEach((clip, i) => {
        ribbon.append(h('div', {
          title: `${clip.label} · ${fmtDur(clip.durationMs)}`,
          style: {
            flex: `${clip.durationMs} 1 0`, minWidth: '6px', display: 'grid', placeItems: 'center',
            fontSize: '11px', color: 'var(--fg)', overflow: 'hidden', whiteSpace: 'nowrap',
            background: i % 2 ? 'color-mix(in srgb, var(--accent) 22%, transparent)' : 'color-mix(in srgb, var(--accent) 38%, transparent)',
          },
        }, h('span', { text: `${i + 1}` })));
      });
      // The overlap is shown as a hint rather than drawn: at the scale of the
      // ribbon a 500 ms crossfade would be a pixel, and a pixel explains nothing.
      ribbon.title = plan.transitionMs > 0
        ? t('mj.ribbonWithFade', { n: clips.length, d: fmtDur(total), fade: plan.transitionMs })
        : t('mj.ribbonPlain', { n: clips.length, d: fmtDur(total) });
    }

    function renderList() {
      list.replaceChildren(...clips.map((clip, i) => {
        const row = h('div.card', {
          draggable: 'true',
          style: { padding: 'var(--sp-2)', display: 'flex', gap: 'var(--sp-2)', alignItems: 'center', cursor: 'grab' },
        },
        h('span.chip.accent', { text: `${i + 1}` }),
        h('div.stack.tight', { style: { flex: '1 1 auto', minWidth: '0' } },
          h('strong', { text: clip.label, style: { fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }),
          h('div.row', {},
            h('span.chip', { text: fmtDur(clip.durationMs) }),
            h('span.chip', { text: fmtBytes(clip.size) }),
            clip.width > 0 && h('span.chip', { text: `${clip.width}×${clip.height}` }),
            !clip.hasAudio && h('span.chip.warn', { text: t('mj.silent') }))),
        h('button.btn.sm.icon', { type: 'button', icon: 'chevron', title: t('mj.moveUp'), 'aria-label': t('mj.moveUp'),
          disabled: i === 0, style: { transform: 'rotate(180deg)' }, onclick: () => move(i, i - 1) }),
        h('button.btn.sm.icon', { type: 'button', icon: 'chevron', title: t('mj.moveDown'), 'aria-label': t('mj.moveDown'),
          disabled: i === clips.length - 1, onclick: () => move(i, i + 1) }),
        h('button.btn.sm.icon', { type: 'button', icon: 'x', title: t('mj.remove'), 'aria-label': t('mj.remove'),
          onclick: () => removeAt(i) }));

        row.addEventListener('dragstart', (e) => { dragIndex = i; e.dataTransfer.effectAllowed = 'move'; });
        // A file dropped anywhere the page does not handle makes the browser
        // navigate to it, and the timeline is gone with the screen. The rows
        // therefore take file drops too, and hand them to the same `add()`.
        row.addEventListener('dragover', (e) => { e.preventDefault(); row.style.borderColor = 'var(--accent)'; });
        row.addEventListener('dragleave', () => { row.style.borderColor = ''; });
        row.addEventListener('drop', (e) => {
          row.style.borderColor = '';
          e.preventDefault();
          e.stopPropagation();      // the outer drop zone must not read this twice
          if (dragIndex === null) { add(e.dataTransfer?.files); return; }
          move(dragIndex, i);
          dragIndex = null;
        });
        row.addEventListener('dragend', () => { dragIndex = null; row.style.borderColor = ''; });
        return row;
      }));
    }

    /** Everything that depends on the timeline or on a setting, in one place. */
    function refresh() {
      const usable = normalizeClips(clips, s.mode);
      const fade = isVideo() && s.transition === 'none' ? 0 : clampTransitionMs(s.transitionMs, usable);
      const plan = planTimeline(usable, fade);

      transitionField.style.display = isVideo() ? '' : 'none';
      curveField.style.display = isVideo() ? 'none' : '';
      audioOptions.style.display = isVideo() ? 'none' : '';
      videoOptions.style.display = isVideo() ? '' : 'none';
      transitionRow.style.display = clips.length > 1 ? '' : 'none';
      drop.style.display = clips.length ? 'none' : '';
      timeline.style.display = clips.length ? '' : 'none';

      renderRibbon(plan);
      renderList();

      const chips = [];
      if (clips.length) {
        chips.push(h('span.chip.accent', { text: tn('mj.clipCount', clips.length) }));
        chips.push(h('span.chip', { text: t('mj.total', { d: fmtDur(plan.totalMs) }) }));
        if (plan.transitionMs > 0) chips.push(h('span.chip', { text: t('mj.fadeChip', { ms: plan.transitionMs }) }));
        else if (s.transitionMs >= MIN_TRANSITION_MS && clips.length > 1 && !(isVideo() && s.transition === 'none')) {
          chips.push(h('span.chip.warn', { text: t('mj.fadeTooLong') }));
        }
        const size = isVideo()
          ? (() => { const { width, height } = resolveSize(s.sizeId, usable);
            return estimateBytes(plan.totalMs, { mode: 'video', videoKbps: estimateVideoKbps(width, height, resolveFps(s.fpsChoice, usable), s.crf), audioKbps: s.videoAudioBitrate }); })()
          : estimateBytes(plan.totalMs, { mode: 'audio', format: s.format, bitrate: s.bitrate });
        chips.push(h('span.chip', { text: t('mj.estimate', { size: fmtBytes(size) }) }));
        if (plan.totalMs > MAX_TOTAL_MS) chips.push(h('span.chip.danger', { text: t('mj.tooLong') }));
      }
      summary.replaceChildren(...chips);
      joinBtn.disabled = busy || timelineIssue(clips, s.mode, plan.totalMs) !== null;
      clearBtn.disabled = busy || !clips.length;
      dropTitle.textContent = t(`mj.dropTitle.${s.mode}`);
    }

    async function setMode(value) {
      const next = normalizeMode(value);
      if (next === s.mode) return;
      // A sound timeline and a picture timeline have nothing in common: the
      // clips are dropped rather than silently reinterpreted, and it is said.
      const had = clips.length;
      s.mode = next;
      await clearTimeline();
      say(had ? t('mj.switched') : '');
      refresh();
    }

    /* ------------------------------- engine ------------------------------- */
    async function loadEngine() {
      if (ffmpeg) return ffmpeg;
      say(t('mj.loadingEngine'));
      barWrap.style.display = '';
      let FFmpeg, fetchFile;
      try {
        ({ FFmpeg } = await import('/vendor/ffmpeg/index.js'));
        ({ fetchFile } = await import('/vendor/util/index.js'));
      } catch {
        throw new Error(t('mj.engineMissing'));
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

    /** What ffmpeg says about a file already written to its filesystem. */
    async function probe(ff, name) {
      log = '';
      await ff.exec(['-i', name]).catch(() => {});   // `-i` alone fails, but prints the metadata
      return parseProbe(log);
    }

    /* -------------------------------- add --------------------------------- */
    async function add(files) {
      const incoming = [...(files || [])];
      if (!incoming.length || busy) return;
      busy = true;
      refresh();
      let added = 0;
      const refused = [];
      try {
        const ff = await loadEngine();
        for (const file of incoming) {
          if (clips.length >= MAX_CLIPS) { refused.push(t('mj.refused.tooMany', { name: file.name || '?' })); break; }
          if (file.size > MAX_SIZE) { refused.push(t('mj.refused.tooBig', { name: file.name || '?' })); continue; }
          const totalSize = clips.reduce((acc, c) => acc + c.size, 0);
          if (totalSize + file.size > MAX_TOTAL_INPUT) { refused.push(t('mj.refused.tooHeavy', { name: file.name || '?' })); continue; }
          const name = freeName();
          if (!name) { refused.push(t('mj.refused.tooMany', { name: file.name || '?' })); break; }

          say(t('mj.reading', { name: file.name || '?' }));
          used.add(name);
          await ff.writeFile(name, await ffmpeg.fetchFile(file));
          const info = await probe(ff, name);
          const ok = info && (isVideo() ? info.hasVideo : info.hasAudio);
          if (!ok) {
            used.delete(name);
            await ff.deleteFile(name).catch(() => {});
            refused.push(t(isVideo() ? 'mj.refused.noVideo' : 'mj.refused.noAudio', { name: file.name || '?' }));
            continue;
          }
          clips.push({ ...info, name, label: file.name || name, size: file.size });
          added += 1;
          refresh();
        }
        if (refused.length) say(refused[0], 'danger');
        else if (added) say(tn('mj.added', added), 'ok');
        for (const message of refused.slice(1)) toast(message, 'err');
      } catch (e) {
        say(e?.message || t('mj.error'), 'danger');
      } finally {
        busy = false;
        refresh();
      }
    }

    /* -------------------------------- join -------------------------------- */
    function clearResult() {
      if (outUrl) { URL.revokeObjectURL(outUrl); outUrl = null; }
      result.replaceChildren(emptyNote());
    }

    async function join() {
      if (busy || !ffmpeg) return;
      const usable = normalizeClips(clips, s.mode);
      const fade = isVideo() && s.transition === 'none' ? 0 : clampTransitionMs(s.transitionMs, usable);
      const plan = planTimeline(usable, fade);
      const issue = timelineIssue(clips, s.mode, plan.totalMs);
      if (issue) { toast(t(`mj.issue.${issue}`), 'err'); return; }

      busy = true;
      clearResult();
      refresh();
      barWrap.style.display = '';
      progress(0);
      try {
        const video = isVideo();
        const spec = video ? { ext: 'mp4', mime: 'video/mp4' } : formatSpec(s.format);
        const out = outputName(spec.ext);
        const args = video
          ? buildVideoArgs({
            clips: usable,
            ...resolveSize(s.sizeId, usable),
            fps: resolveFps(s.fpsChoice, usable),
            transition: s.transition,
            transitionMs: fade,
            crf: s.crf,
            preset: s.preset,
            audioBitrate: s.videoAudioBitrate,
            output: out,
            threads: mt ? 4 : 0,
          })
          : buildAudioArgs({
            clips: usable,
            format: s.format,
            bitrate: s.bitrate,
            sampleRate: s.sampleRate,
            channels: s.channels,
            transitionMs: fade,
            curve: s.curve,
            normalize: !!s.normalize,
            output: out,
            threads: mt ? 4 : 0,
          });

        say(t('mj.joining', { n: usable.length, engine: mt ? t('vs.multiThread') : t('vs.singleThread') }));
        const onProgress = ({ progress: p }) => progress(Math.min(1, Math.max(0, p)));
        ffmpeg.on('progress', onProgress);
        log = '';
        const code = await ffmpeg.exec(args);
        ffmpeg.off('progress', onProgress);
        if (code !== 0) { say(t('mj.failed'), 'danger'); return; }

        let data;
        try { data = await ffmpeg.readFile(out); } catch { say(t('mj.failed'), 'danger'); return; }
        await ffmpeg.deleteFile(out).catch(() => {});
        const blob = new Blob([data.buffer], { type: spec.mime });
        outUrl = URL.createObjectURL(blob);
        const filename = downloadName(clips.map((c) => c.label), spec.ext, t('mj.filenameWord'));

        result.replaceChildren(h('section.card', {}, h('div.card-body.stack.tight', {},
          h('div.row', {},
            h('span.chip.accent', { text: tn('mj.clipCount', usable.length) }),
            h('span.chip', { text: fmtDur(plan.totalMs) }),
            h('span.chip', { text: fmtBytes(blob.size) }),
            h('span.chip', { text: filename })),
          video
            ? h('video', { src: outUrl, controls: true, preload: 'metadata', playsinline: true, style: { width: '100%', borderRadius: 'var(--r-md)', background: '#000' } })
            : h('audio', { src: outUrl, controls: true, preload: 'metadata', style: { width: '100%' } }),
          h('button.btn.sm', { type: 'button', icon: 'download', onclick: () => download(filename, blob, spec.mime) }, t('mj.download')),
        )));
        progress(1);
        wb.select('output');
        say(t('mj.done'), 'ok');
      } catch (e) {
        say(e?.message || t('mj.error'), 'danger');
      } finally {
        busy = false;
        refresh();
      }
    }

    /* ------------------------------- wiring ------------------------------- */
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { add(fileInput.files); fileInput.value = ''; });

    root.addEventListener('sak:unmount', () => {
      clearResult();
      // The dropped files must not survive the screen: they are dropped from
      // ffmpeg's in-memory filesystem, the only place they were ever written.
      const engine = ffmpeg;
      const gone = clips;
      ffmpeg = null; clips = []; used = new Set();
      (async () => {
        for (const clip of gone) await engine?.deleteFile(clip.name).catch(() => {});
        // Freeing the wasm heap outright: the tab keeps nothing of the files.
        try { engine?.terminate?.(); } catch { /* already gone */ }
      })();
    });

    const wb = workbench({
      id: 'media-join',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'forward', body: h('div.stack', {},
          wbGroup(t('mj.modeLabel'), modePicker, h('p.wb-note', { text: t('mj.modeHint') }))) },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          wbGroup(null, audioOptions, videoOptions), transitionRow) },
        { id: 'output', label: t('wb.sec.output'), icon: 'download', body: h('div.stack', {}, result) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('mj.intro') }),
          h('p.wb-note', { text: mt ? t('vs.noteMt') : t('vs.noteSt') })) },
      ],
      actions: [h('button.btn', { type: 'button', icon: 'plus', onclick: pick }, t('mj.pick')), clearBtn, joinBtn],
      bar: [status, barWrap, summary],
      stage: h('div', { style: { position: 'relative', minHeight: '100%' } }, drop, fileInput, timeline),
      stageScroll: 'scroll',
    });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => { if (dragIndex === null) add(e.dataTransfer?.files); });

    rebuildBitrates();
    refresh();
    root.append(wb.el);
  },
};
