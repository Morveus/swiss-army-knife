/* Microphone test: does my microphone pick anything up, and which one is it?

   Everything on screen serves that one question. The meter answers "how
   loud", the silence witness answers "nothing at all, since when", the
   spectrum answers "what kind of nothing" — a 50 Hz hum is not a hiss. The
   figures under the meter are there because the house rule is to show the
   numbers rather than hand down a verdict: sample rate, channels, RMS and
   peak over the last second, estimated noise floor, and what the browser
   really did with the three processing stages, read back from `getSettings()`
   rather than from what we asked for. The two differ more often than not.

   Nothing leaves the tab. The loop recording is a Blob and an object URL; it
   is played back, optionally downloaded, and never written to storage — only
   the settings are, and the device chosen is deliberately not among them.

   The stream is the part to be careful with. A microphone left open is a
   microphone listening, so: an explicit button to start it, an indicator that
   cannot be missed while it runs, and on `sak:unmount` both the tracks
   stopped and the `AudioContext` closed. Leaving the tool releases the
   device, it does not merely hide it. */

import { h, field, download, toast, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t, num } from '../i18n.js';
import {
  DEFAULTS, DURATIONS, METER_FLOOR, PROCESSING, SILENCE_DB, SPECTRUM_BARS,
  appliedProcessing, audioDevices, bandLevel, buildConstraints, clampDuration,
  clipName, decayPeak, errorKey, formatHz, isClipping, logBands, meterPercent,
  noiseFloor, normalizeSettings, peak as peakOf, pickRecordType,
  processingConstraints, rms as rmsOf, streamFacts, toDbfs, trimWindow,
  unsupportedKey, windowMax, windowMean,
} from '../lib/mic-test.js';

const FFT_SIZE = 2048;
/** How many quiet frames the noise floor is estimated over: about ten
    seconds at 60 Hz, enough for the median to mean something. */
const QUIET_FRAMES = 600;

export default {
  id: 'mic-test',
  mount(root) {
    const { s } = store('tool.mic-test', { ...DEFAULTS });
    // The persisted state is an input like any other: it is validated before
    // it decides anything, and written back clean.
    Object.assign(s, normalizeSettings(s));

    /* ------------------------------- state ------------------------------- */
    let stream = null;            // the live MediaStream, or null
    let ctx = null;               // the AudioContext, closed on the way out
    let source = null;            // MediaStreamAudioSourceNode
    let analyser = null;
    let monitorGain = null;       // only ever connected while monitoring is on
    let raf = 0;
    let devices = [];
    let deviceId = '';            // the device in use — never persisted
    let monitoring = false;       // never persisted: feedback risk starts off
    let recorder = null;
    let recStop = 0;              // timeout id of the automatic stop
    let clipUrl = null;
    let clipBlob = null;
    let clipMime = '';
    let mounted = true;

    let time = null;              // Float32Array, time domain
    let freq = null;              // Uint8Array, frequency domain
    let bands = [];
    let held = METER_FLOOR;       // the peak witness, in dBFS
    let lastAt = 0;               // previous frame timestamp, in ms
    let window1s = [];            // the last second of { t, rms, peak }
    let quiet = [];               // dB of the frames judged silent
    let silentSince = 0;          // timestamp of the last audible frame

    const support = unsupportedKey({
      secureContext: typeof isSecureContext === 'boolean' ? isSecureContext : true,
      hasMediaDevices: !!navigator.mediaDevices,
      hasGetUserMedia: !!navigator.mediaDevices?.getUserMedia,
    });

    /* -------------------------------- DOM -------------------------------- */
    const live = h('div.mic-live', { role: 'status', hidden: true },
      h('span.mic-dot'), h('span', { text: t('mic.live') }));

    const meterFill = h('span.mic-meter-fill');
    const meterPeak = h('span.mic-meter-peak');
    const meter = h('div.mic-meter', {
      role: 'meter', 'aria-label': t('mic.level'),
      'aria-valuemin': String(METER_FLOOR), 'aria-valuemax': '0', 'aria-valuenow': String(METER_FLOOR),
    }, meterFill, meterPeak, h('span.mic-meter-clip'));

    const levelOut = h('strong.mic-level', { text: t('mic.noSignal') });
    const clipChip = h('span.chip.danger', { text: t('mic.clipping'), hidden: true });
    const silenceChip = h('span.chip', { text: t('mic.idleHint') });

    const facts = h('div.row.mic-facts');
    const spectrum = h('canvas.mic-spectrum', { width: 640, height: 140, 'aria-hidden': 'true' });
    const spectrumScale = h('div.mic-scale');
    const spectrumBox = h('div.stack.tight', {}, spectrum, spectrumScale);

    const status = h('div.row');
    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const startBtn = h('button.btn.primary', { type: 'button', icon: 'mic', onclick: () => start() }, t('mic.start'));
    const stopBtn = h('button.btn', { type: 'button', icon: 'stop', onclick: () => stop(true) }, t('mic.stop'));

    const deviceSel = h('select', { 'aria-label': t('mic.device') });
    const deviceField = field(t('mic.device'), deviceSel, t('mic.deviceHint'));

    const durationSel = h('select', { 'aria-label': t('mic.duration') },
      ...DURATIONS.map((n) => h('option', { value: String(n), selected: s.duration === n, text: t('mic.durationSec', { n }) })));

    const recBtn = h('button.btn.primary', { type: 'button', icon: 'mic', onclick: () => toggleRecord() }, t('mic.record'));
    const recNote = h('span.chip', { hidden: true });
    const result = h('div', {});

    const procRows = PROCESSING.map((key) => toggleRow(t(`mic.proc.${key}`), s, key, () => applyProcessing()));
    const procState = h('div.row.mic-facts');

    const monitorRow = h('label.switch', {},
      h('input', {
        type: 'checkbox',
        onchange: (e) => setMonitoring(e.target.checked),
      }),
      h('span.track', {}, h('span.thumb')),
      h('span', { text: t('mic.monitor') }));
    const monitorInput = monitorRow.querySelector('input');

    const spectrumRow = toggleRow(t('mic.spectrum'), s, 'spectrum', () => { spectrumBox.hidden = !s.spectrum; });

    const micGroup = h('div.stack', { hidden: true },
      deviceField, spectrumRow, monitorRow,
      h('p.mic-warn', { text: t('mic.monitorWarn') }));
    const procGroup = h('div.stack', { hidden: true },
      h('div.wb-group-title', { text: t('mic.procTitle') }),
      h('p', { text: t('mic.procIntro') }),
      h('div.stack.tight', {}, ...procRows),
      procState);
    const recGroup = h('div.stack', { hidden: true },
      field(t('mic.duration'), durationSel, t('mic.durationHint')),
      h('div.row', {}, recBtn, recNote));
    const controls = [micGroup, procGroup, recGroup];
    const idleNotes = controls.map(() => h('p', { text: t('mic.idleRail') }));

    /* ------------------------------ devices ------------------------------ */
    async function refreshDevices() {
      let list = [];
      try { list = await navigator.mediaDevices.enumerateDevices(); }
      catch { list = []; }
      devices = audioDevices(list, (n) => t('mic.deviceN', { n }));
      deviceSel.replaceChildren(...devices.map((d, i) => h('option', {
        value: String(i), selected: d.deviceId === deviceId,
        text: d.isDefault ? t('mic.deviceDefault', { name: d.label }) : d.label,
      })));
      deviceField.hidden = devices.length < 2;
      if (devices.length === 0 && stream) say(t('mic.errNoDevice'), 'danger');
    }

    /* ------------------------------- stream ------------------------------ */
    const track = () => stream?.getAudioTracks?.()[0] || null;

    async function start(overrides = {}) {
      if (support) { say(t(support), 'danger'); return; }
      stop(false);
      say(t('mic.asking'));
      const constraints = buildConstraints({
        deviceId: overrides.deviceId ?? deviceId,
        echoCancellation: s.echoCancellation,
        noiseSuppression: s.noiseSuppression,
        autoGainControl: s.autoGainControl,
      });
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        stream = null;
        setRunning(false);
        say(t(errorKey(err)), 'danger');
        return;
      }
      if (!mounted) { releaseStream(); return; }

      const tr = track();
      const settings = tr?.getSettings ? tr.getSettings() : {};
      deviceId = typeof settings.deviceId === 'string' ? settings.deviceId : (overrides.deviceId ?? deviceId);
      // A device unplugged mid-capture ends its track: say so rather than
      // leaving a meter frozen at silence.
      tr?.addEventListener?.('ended', () => {
        if (!stream) return;
        stop(false);
        say(t('mic.errEnded'), 'danger');
      });

      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctor) { releaseStream(); say(t('mic.errNoApi'), 'danger'); return; }
      ctx = new Ctor();
      // Autoplay policies suspend a fresh context until a gesture. There has
      // been one — this call comes from a click — so resuming is enough.
      if (ctx.state === 'suspended') { try { await ctx.resume(); } catch { /* the meter simply stays flat */ } }
      source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);
      monitorGain = ctx.createGain();
      monitorGain.gain.value = 1;
      source.connect(monitorGain);
      // Nothing reaches the speakers until the switch says so.
      if (monitoring) monitorGain.connect(ctx.destination);

      time = new Float32Array(analyser.fftSize);
      freq = new Uint8Array(analyser.frequencyBinCount);
      bands = logBands(analyser.frequencyBinCount, ctx.sampleRate, SPECTRUM_BARS);
      drawScale();

      held = METER_FLOOR;
      window1s = [];
      quiet = [];
      lastAt = 0;
      silentSince = now();

      await refreshDevices();
      showFacts();
      setRunning(true);
      say(t('mic.running'), 'ok');
      loop();
    }

    const now = () => (globalThis.performance?.now ? performance.now() : Date.now());

    function releaseStream() {
      for (const tr of stream?.getTracks?.() ?? []) { try { tr.stop(); } catch { /* already gone */ } }
      stream = null;
    }

    function stop(announce) {
      cancelRecording();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      try { monitorGain?.disconnect(); } catch { /* never connected */ }
      try { source?.disconnect(); } catch { /* never connected */ }
      try { analyser?.disconnect(); } catch { /* never connected */ }
      monitorGain = null; source = null; analyser = null;
      if (ctx) { try { ctx.close(); } catch { /* already closed */ } ctx = null; }
      releaseStream();
      setRunning(false);
      resetMeter();
      if (announce) say(t('mic.stopped'));
    }

    function setRunning(on) {
      live.hidden = !on;
      for (const c of controls) c.hidden = !on;
      for (const n of idleNotes) n.hidden = on;
      startBtn.hidden = on;
      stopBtn.hidden = !on;
      if (!on) {
        monitoring = false;
        monitorInput.checked = false;
      }
    }

    function resetMeter() {
      meterFill.style.width = '0%';
      meterPeak.style.left = '0%';
      meter.dataset.clip = '';
      meter.setAttribute('aria-valuenow', String(METER_FLOOR));
      levelOut.textContent = t('mic.noSignal');
      clipChip.hidden = true;
      silenceChip.textContent = t('mic.idleHint');
      silenceChip.className = 'chip';
      facts.replaceChildren();
      procState.replaceChildren();
      const g = spectrum.getContext('2d');
      if (g) g.clearRect(0, 0, spectrum.width, spectrum.height);
    }

    /* ----------------------------- processing ---------------------------- */
    async function applyProcessing() {
      const tr = track();
      if (!tr?.applyConstraints) { showFacts(); return; }
      try { await tr.applyConstraints(processingConstraints(s)); }
      catch { toast(t('mic.procRefused'), 'err'); }
      showFacts();
    }

    function showFacts() {
      const tr = track();
      const settings = tr?.getSettings ? tr.getSettings() : {};
      const { sampleRate, channels } = streamFacts(settings, ctx);
      const chips = [];
      if (sampleRate) chips.push(h('span.chip.accent', { text: t('mic.rate', { n: num(sampleRate) }) }));
      if (channels) chips.push(h('span.chip', { text: t('mic.channels', { n: channels }) }));
      facts.replaceChildren(...chips);

      const applied = appliedProcessing(settings);
      procState.replaceChildren(...PROCESSING.map((key) => {
        const v = applied[key];
        const label = v === null ? t('mic.procUnknown') : (v ? t('mic.procOn') : t('mic.procOff'));
        return h('span.chip', {
          class: v === null ? '' : (v ? 'ok' : 'accent'),
          text: `${t(`mic.proc.${key}`)} · ${label}`,
        });
      }));
    }

    /* -------------------------------- loop ------------------------------- */
    function loop() {
      raf = requestAnimationFrame(loop);
      if (!analyser || !time) return;
      analyser.getFloatTimeDomainData(time);
      const at = now();
      const dt = lastAt ? Math.min(0.25, (at - lastAt) / 1000) : 0;
      lastAt = at;

      const level = toDbfs(rmsOf(time));
      const shot = peakOf(time);
      const peakDb = toDbfs(shot);
      held = decayPeak(held, peakDb, dt);

      window1s.push({ t: at / 1000, rms: level, peak: peakDb });
      window1s = trimWindow(window1s, at / 1000, 1);

      if (level <= SILENCE_DB) {
        quiet.push(level);
        if (quiet.length > QUIET_FRAMES) quiet.shift();
      } else {
        silentSince = at;
      }

      meterFill.style.width = `${meterPercent(level).toFixed(1)}%`;
      meterPeak.style.left = `${meterPercent(held).toFixed(1)}%`;
      meter.setAttribute('aria-valuenow', String(Math.round(level)));
      const clipped = isClipping(shot);
      meter.dataset.clip = clipped ? '1' : '';
      clipChip.hidden = !clipped;
      levelOut.textContent = level <= METER_FLOOR ? t('mic.noSignal') : t('mic.dbfs', { n: level.toFixed(1) });

      const silentFor = (at - silentSince) / 1000;
      if (silentFor >= 1) {
        silenceChip.textContent = t('mic.silenceFor', { n: Math.floor(silentFor) });
        silenceChip.className = silentFor >= 3 ? 'chip danger' : 'chip';
      } else {
        silenceChip.textContent = t('mic.hearing');
        silenceChip.className = 'chip ok';
      }

      if (s.spectrum && freq) {
        analyser.getByteFrequencyData(freq);
        drawSpectrum();
      }
      if (window1s.length) refreshSummary();
    }

    let summaryAt = 0;
    const rmsChip = h('span.chip');
    const peakChip = h('span.chip');
    const floorChip = h('span.chip');
    const summary = h('div.row.mic-facts', {}, rmsChip, peakChip, floorChip);

    function refreshSummary() {
      // Four times a second is plenty: a figure that changes 60 times a second
      // is a figure nobody can read.
      const at = now();
      if (at - summaryAt < 250) return;
      summaryAt = at;
      rmsChip.textContent = t('mic.rms1s', { n: windowMean(window1s, 'rms').toFixed(1) });
      peakChip.textContent = t('mic.peak1s', { n: windowMax(window1s, 'peak').toFixed(1) });
      const floor = noiseFloor(quiet);
      floorChip.textContent = floor === null
        ? t('mic.floorUnknown')
        : t('mic.floor', { n: floor.toFixed(1) });
    }

    /* ------------------------------ spectrum ----------------------------- */
    function drawScale() {
      const ticks = [50, 100, 500, 1000, 5000, 10000].filter((hz) => ctx && hz < ctx.sampleRate / 2);
      spectrumScale.replaceChildren(...ticks.map((hz) => h('span.chip', { text: formatHz(hz) })));
    }

    function drawSpectrum() {
      const g = spectrum.getContext('2d');
      if (!g || bands.length === 0) return;
      const { width, height } = spectrum;
      g.clearRect(0, 0, width, height);
      const styles = getComputedStyle(spectrum);
      g.fillStyle = styles.getPropertyValue('color') || '#888';
      const slot = width / bands.length;
      const gap = Math.min(2, slot * 0.25);
      for (let i = 0; i < bands.length; i += 1) {
        const v = bandLevel(freq, bands[i]);
        const bar = Math.max(1, v * height);
        g.fillRect(i * slot, height - bar, Math.max(1, slot - gap), bar);
      }
    }

    /* ----------------------------- monitoring ---------------------------- */
    function setMonitoring(on) {
      monitoring = !!on;
      if (!monitorGain || !ctx) return;
      try {
        if (monitoring) monitorGain.connect(ctx.destination);
        else monitorGain.disconnect(ctx.destination);
      } catch { /* connecting twice, or disconnecting an idle node */ }
      if (monitoring) toast(t('mic.monitorOn'));
    }

    /* ----------------------------- recording ----------------------------- */
    function cancelRecording() {
      if (recStop) { clearTimeout(recStop); recStop = 0; }
      if (recorder && recorder.state !== 'inactive') { try { recorder.stop(); } catch { /* already done */ } }
      recorder = null;
      recBtn.textContent = t('mic.record');
      recNote.hidden = true;
    }

    function clearClip() {
      if (clipUrl) { URL.revokeObjectURL(clipUrl); clipUrl = null; }
      clipBlob = null;
      clipMime = '';
      result.replaceChildren();
    }

    function toggleRecord() {
      if (recorder && recorder.state === 'recording') { cancelRecording(); return; }
      if (!stream) return;
      const Rec = globalThis.MediaRecorder;
      if (!Rec) { toast(t('mic.errNoRecorder'), 'err'); return; }
      const type = pickRecordType(Rec.isTypeSupported?.bind(Rec));
      const seconds = clampDuration(s.duration);
      let chunks = [];
      let rec = null;
      try {
        rec = type ? new Rec(stream, { mimeType: type.mime }) : new Rec(stream);
      } catch { toast(t('mic.errNoRecorder'), 'err'); return; }
      recorder = rec;
      rec.addEventListener('dataavailable', (e) => { if (e.data?.size) chunks.push(e.data); });
      // The recorder is read from the local `rec`, not from the field: the
      // stop event lands after `cancelRecording()` has already cleared it, and
      // the real container type is only known here.
      rec.addEventListener('stop', () => {
        const mime = rec.mimeType || type?.mime || 'audio/webm';
        const blob = new Blob(chunks, { type: mime });
        chunks = [];
        recorder = null;
        recBtn.textContent = t('mic.record');
        recNote.hidden = true;
        // Leaving the tool between the stop and this event must not leave an
        // object URL behind that nothing will ever revoke.
        if (!mounted) return;
        if (!blob.size) { toast(t('mic.recEmpty'), 'err'); return; }
        showClip(blob, mime);
      });
      rec.start();
      recBtn.textContent = t('mic.recordStop');
      recNote.textContent = t('mic.recording', { n: seconds });
      recNote.hidden = false;
      recStop = setTimeout(() => { recStop = 0; cancelRecording(); }, seconds * 1000);
    }

    function showClip(blob, mime) {
      clearClip();
      clipBlob = blob;
      clipMime = mime;
      clipUrl = URL.createObjectURL(blob);
      const name = clipName(new Date(), mime);
      const player = h('audio.mic-player', { src: clipUrl, controls: '' });
      result.replaceChildren(wbGroup(t('mic.clipTitle'),
        player,
        h('div.row', {},
          h('span.chip.accent', { text: name }),
          h('span.chip', { text: mime.split(';')[0] })),
        h('div.row', {},
          h('button.btn.primary', {
            type: 'button', icon: 'download',
            onclick: () => clipBlob && download(name, clipBlob, clipMime),
          }, t('mic.download')),
          h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: () => { clearClip(); toast(t('mic.clipCleared')); } }, t('mic.clipClear'))),
        h('p', { text: t('mic.clipNote') })));
      wb.select('record');
      toast(t('mic.recDone'));
    }

    /* ------------------------------- wiring ------------------------------ */
    deviceSel.addEventListener('change', () => {
      const picked = devices[Number(deviceSel.value)];
      if (!picked) return;
      deviceId = picked.deviceId;
      start({ deviceId: picked.deviceId });
    });

    durationSel.addEventListener('change', () => {
      s.duration = clampDuration(durationSel.value);
      durationSel.value = String(s.duration);
    });

    const onDeviceChange = () => { if (stream) refreshDevices(); };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
      stop(false);
      clearClip();
    });

    /* ------------------------------- layout ------------------------------ */
    spectrumBox.hidden = !s.spectrum;
    setRunning(false);
    resetMeter();
    if (support) say(t(support), 'danger');

    const wb = workbench({
      id: 'mic-test',
      sections: [
        { id: 'mic', label: t('mic.secMic'), icon: 'mic', body: [idleNotes[0], micGroup] },
        { id: 'processing', label: t('mic.secProc'), icon: 'settings', body: [idleNotes[1], procGroup] },
        { id: 'record', label: t('mic.secRecord'), icon: 'download', body: [idleNotes[2], recGroup, result] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('mic.intro') }),
          h('p', { text: t('mic.note') })] },
      ],
      actions: [startBtn, stopBtn],
      stage: h('div.stack', {},
        wbGroup(t('mic.levelTitle'),
          h('div.row', {}, levelOut, clipChip, silenceChip),
          meter,
          h('div.row.mic-scale', {},
            h('span.chip', { text: `${METER_FLOOR} dBFS` }),
            h('span.chip', { text: '-18 dBFS' }),
            h('span.chip.danger', { text: '0 dBFS' })),
          summary,
          facts),
        spectrumBox),
      stageScroll: 'scroll',
      bar: [live, status],
    });
    root.append(wb.el);
  },
};
