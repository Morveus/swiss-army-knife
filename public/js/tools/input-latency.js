/* Input latency: how long between a physical action and its visible or
   audible effect?

   Three measures, from the least to the most serious, and each one says what
   it contains before it shows a figure — that order is the tool, not a
   politeness. A browser sees neither the panel's own delay nor the driver's,
   and its clocks are deliberately blurred; what comes out compares two
   configurations on one machine, and nothing else. Anyone reading these
   numbers as absolute milliseconds has been misled, so the tool refuses to let
   that happen quietly.

   1. Reaction time. The classic coloured square. It mixes a human, a screen
      and a machine and isolates none of them: a way in, not a measurement.
   2. Audio round trip. The serious one. A short sweep is played and recorded
      at the same time, and the two are correlated. What comes out is the
      output plus input chain, in milliseconds, next to what the browser
      *claims* through `baseLatency` and `outputLatency` — the gap between the
      two is the interesting part.
   3. Pointer display. The page draws a square where it last heard the pointer
      was; the operating system draws the real cursor. The visible gap is the
      latency, and a lead slider closes it.

   The microphone is treated exactly as the microphone test treats it: an
   explicit button to open it, an indicator that cannot be missed, and on
   `sak:unmount` both the tracks stopped and the AudioContext closed. Nothing
   is recorded, nothing is stored, nothing leaves the tab. */

import { h, field, toast, segmented } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t, num } from '../i18n.js';
import {
  DEFAULTS, EARLY_TRIAL, LEAD_MAX_MS, MAX_ROUND_TRIP_MS, MODES, RUNS, TRIALS,
  acceptRun, chirp, classifyTrial, clockNoteKey, clockResolutionMs,
  crossCorrelate, declaredMs, declaredTotalMs, distance, errorKey, impliedLagMs,
  normalizeSettings, predictPoint, pushBounded, recentSamples, roundTripMs,
  speedOf, summarize, unsupportedKey, velocity, waitDelay,
} from '../lib/input-latency.js';

/** ScriptProcessor block size. Small on purpose: the anchor between the
    recorded samples and the context clock is only as sharp as one block, and
    that quantisation is the floor under the audio measure. */
const BLOCK = 512;
/** How long a single round trip is listened for, in seconds. */
const RUN_WINDOW = 1.2;
/** Delay between scheduling a pulse and its playback, in seconds: enough for
    the graph to be ready, short enough not to make the run tedious. */
const LEAD_TIME = 0.2;
/** How many pointer samples the velocity is read from. */
const POINTER_SAMPLES = 40;

export default {
  id: 'input-latency',
  mount(root) {
    const { s } = store('tool.input-latency', { ...DEFAULTS });
    // The persisted state is an input like any other: validated before it
    // decides anything, and written back clean.
    Object.assign(s, normalizeSettings(s));

    let mounted = true;
    const now = () => (globalThis.performance?.now ? performance.now() : Date.now());

    /* ------------------------- the shared preamble ------------------------ */
    // The clock the whole tool reads from, measured rather than assumed.
    const readings = [];
    for (let i = 0; i < 400; i += 1) readings.push(now());
    const resolution = clockResolutionMs(readings);
    const clockChip = h('span.chip.accent', {
      text: resolution === null
        ? t('ilat.clockUnknown')
        : t('ilat.clockRes', { n: resolution < 0.01 ? resolution.toFixed(4) : resolution.toFixed(3) }),
    });
    const clockNote = h('p.ilat-honest', { text: t(clockNoteKey(resolution)) });

    /* ============================== REACTION ============================== */
    /* States: 'idle' → 'waiting' → 'go' → back to 'waiting'. A press during
       'waiting' is a false start, counted and announced, never averaged in. */
    let rState = 'idle';
    let rTimer = 0;
    let rSeq = 0;                 // generation of the pending timer
    let rSignalAt = 0;
    let rTrials = [];

    /* One pending timer at a time, and a cancelled one never fires late: the
       pause between two trials and the wait before the signal share the field,
       and a click landing in between must not leave a stale timer armed. */
    function cancelReactionTimer() {
      rSeq += 1;
      if (rTimer) { clearTimeout(rTimer); rTimer = 0; }
    }

    function scheduleReaction(fn, delay) {
      cancelReactionTimer();
      const seq = rSeq;
      rTimer = setTimeout(() => {
        if (rSeq !== seq) return;
        rTimer = 0;
        if (mounted) fn();
      }, delay);
    }

    const rTarget = h('button.ilat-target', {
      type: 'button',
      'aria-live': 'polite',
      onclick: () => onTarget(),
    }, h('span.ilat-target-text', { text: t('ilat.reaction.press') }));

    const rTrialsSel = h('select', { 'aria-label': t('ilat.reaction.trials') },
      ...TRIALS.map((n) => h('option', { value: String(n), selected: s.trials === n, text: String(n) })));
    rTrialsSel.addEventListener('change', () => {
      const picked = Number(rTrialsSel.value);
      s.trials = TRIALS.includes(picked) ? picked : DEFAULTS.trials;
      rTrialsSel.value = String(s.trials);
      resetReaction();
    });

    const rProgress = h('div.row.ilat-chips');
    const rSummary = h('div.stack.tight');
    const rMarks = h('div.ilat-marks', { 'aria-hidden': 'true' });

    const rResetBtn = h('button.btn.ghost', { type: 'button', icon: 'refresh', onclick: () => { resetReaction(); toast(t('ilat.reaction.reset')); } }, t('ilat.reaction.resetBtn'));

    function setTargetState(state, text) {
      rTarget.dataset.state = state;
      rTarget.firstChild.textContent = text;
    }

    function resetReaction() {
      cancelReactionTimer();
      rState = 'idle';
      rTrials = [];
      rSignalAt = 0;
      setTargetState('idle', t('ilat.reaction.press'));
      renderReaction();
    }

    function armReaction() {
      rState = 'waiting';
      setTargetState('waiting', t('ilat.reaction.wait'));
      scheduleReaction(() => {
        if (rState !== 'waiting') return;
        rState = 'go';
        rSignalAt = now();
        setTargetState('go', t('ilat.reaction.now'));
      }, waitDelay());
    }

    function onTarget() {
      if (rTrials.length >= s.trials && rState === 'idle') { resetReaction(); }
      if (rState === 'idle') { armReaction(); return; }
      if (rState === 'waiting') {
        // Pressed before the square changed: a false start. It is recorded as
        // one, so that the run stays honest about how it went.
        cancelReactionTimer();
        rTrials.push({ ...EARLY_TRIAL });
        setTargetState('early', t('ilat.reaction.early'));
        finishTrial();
        return;
      }
      if (rState === 'go') {
        rTrials.push(classifyTrial({ signalAt: rSignalAt, pressedAt: now() }));
        finishTrial();
      }
    }

    function finishTrial() {
      renderReaction();
      if (rTrials.length >= s.trials) {
        rState = 'idle';
        setTargetState('done', t('ilat.reaction.done'));
        return;
      }
      rState = 'idle';
      // A short pause so the last result can be read before the next wait.
      scheduleReaction(() => { if (rState === 'idle') armReaction(); }, 900);
    }

    function statRow(labelKey, value) {
      return h('div.ilat-stat', {},
        h('span.ilat-stat-label', { text: t(labelKey) }),
        h('strong.ilat-stat-value', { text: value }));
    }

    function renderReaction() {
      const sum = summarize(rTrials);
      rProgress.replaceChildren(
        h('span.chip.accent', { text: t('ilat.reaction.progress', { done: sum.done, total: s.trials }) }),
        h('span.chip', { class: sum.early ? 'danger' : '', text: t('ilat.reaction.early_n', { n: sum.early }) }),
        h('span.chip', { class: sum.late ? 'danger' : '', text: t('ilat.reaction.late_n', { n: sum.late }) }),
      );
      rMarks.replaceChildren(...rTrials.map((tr) => h('span.ilat-mark', {
        dataset: { kind: tr.kind },
        text: tr.kind === 'ok' ? String(Math.round(tr.ms)) : '×',
      })));
      const st = sum.stats;
      rSummary.replaceChildren(st ? h('div.ilat-stats', {},
        statRow('ilat.stat.mean', t('ilat.ms', { n: st.mean.toFixed(0) })),
        statRow('ilat.stat.median', t('ilat.ms', { n: st.median.toFixed(0) })),
        statRow('ilat.stat.sd', t('ilat.ms', { n: st.sd.toFixed(0) })),
        statRow('ilat.stat.best', t('ilat.ms', { n: st.best.toFixed(0) })),
        statRow('ilat.stat.kept', String(st.n)),
      ) : h('p.ilat-hint', { text: t('ilat.reaction.empty') }));
    }

    const reactionPanel = h('div.stack', {},
      rTarget,
      rProgress,
      rMarks,
      rSummary);
    const reactionOptions = wbGroup(t('ilat.mode.reaction'),
      field(t('ilat.reaction.trials'), rTrialsSel),
      h('div.row', {}, rResetBtn),
      h('p.ilat-hint', { text: t('ilat.reaction.keyboardNote') }));
    const reactionHelp = h('p.ilat-honest', { text: t('ilat.reaction.honest') });

    /* =============================== AUDIO ================================ */
    let stream = null;
    let actx = null;
    let asource = null;
    let processor = null;
    let sink = null;              // silent sink: a ScriptProcessor needs one
    let pulseGain = null;
    let capture = null;           // { buf, pos, pairs } while a run is recording
    let running = false;          // a measurement series is under way
    let aRuns = [];               // accepted round trips, in ms
    let aDrops = { weak: 0, negative: 0, far: 0 };
    let aTimer = 0;

    const support = unsupportedKey({
      secureContext: typeof isSecureContext === 'boolean' ? isSecureContext : true,
      hasMediaDevices: !!navigator.mediaDevices,
      hasGetUserMedia: !!navigator.mediaDevices?.getUserMedia,
      hasAudioContext: !!(globalThis.AudioContext || globalThis.webkitAudioContext),
    });

    const aLive = h('div.mic-live', { role: 'status', hidden: true },
      h('span.mic-dot'), h('span', { text: t('ilat.audio.live') }));
    const aStatus = h('div.row');
    const aSay = (text, kind = '') => aStatus.replaceChildren(h('span.chip', { class: kind, text }));

    const aRunsSel = h('select', { 'aria-label': t('ilat.audio.runs') },
      ...RUNS.map((n) => h('option', { value: String(n), selected: s.runs === n, text: String(n) })));
    aRunsSel.addEventListener('change', () => {
      const picked = Number(aRunsSel.value);
      s.runs = RUNS.includes(picked) ? picked : DEFAULTS.runs;
      aRunsSel.value = String(s.runs);
    });

    const aVolume = h('input.ilat-slider', {
      type: 'range', min: '5', max: '100', step: '5', value: String(s.volume),
      'aria-label': t('ilat.audio.volume'),
    });
    const aVolumeOut = h('span.chip', { text: `${s.volume} %` });
    aVolume.addEventListener('input', () => {
      s.volume = Number(aVolume.value);
      aVolumeOut.textContent = `${s.volume} %`;
    });

    const aStartBtn = h('button.btn.primary', { type: 'button', icon: 'play', onclick: () => startAudio() }, t('ilat.audio.start'));
    const aStopBtn = h('button.btn', { type: 'button', icon: 'stop', hidden: true, onclick: () => stopAudio(true) }, t('ilat.audio.stop'));

    const aDeclared = h('div.row.ilat-chips');
    const aResult = h('div.stack.tight');
    const aProgress = h('div.row.ilat-chips');

    function renderAudio() {
      const st = aRuns.length ? summarize(aRuns.map((ms) => ({ kind: 'ok', ms }))).stats : null;
      aProgress.replaceChildren(
        h('span.chip.accent', { text: t('ilat.audio.progress', { done: aRuns.length + aDrops.weak + aDrops.negative + aDrops.far, total: s.runs }) }),
        ...Object.entries(aDrops)
          .filter(([, n]) => n > 0)
          .map(([reason, n]) => h('span.chip.danger', { text: `${t(`ilat.drop.${reason}`)} · ${n}` })),
      );
      if (!st) { aResult.replaceChildren(h('p.ilat-hint', { text: t('ilat.audio.empty') })); return; }
      const declared = declaredTotalMs(declaredNow);
      aResult.replaceChildren(
        h('div.ilat-stats', {},
          statRow('ilat.stat.mean', t('ilat.ms', { n: st.mean.toFixed(1) })),
          statRow('ilat.stat.median', t('ilat.ms', { n: st.median.toFixed(1) })),
          statRow('ilat.stat.sd', t('ilat.ms', { n: st.sd.toFixed(1) })),
          statRow('ilat.stat.best', t('ilat.ms', { n: st.best.toFixed(1) })),
          statRow('ilat.stat.kept', String(st.n))),
        declared === null ? null : h('p.ilat-hint', {
          text: t('ilat.audio.gap', {
            measured: st.median.toFixed(1),
            declared: declared.toFixed(1),
            gap: (st.median - declared).toFixed(1),
          }),
        }),
        h('p.ilat-hint', { text: t('ilat.audio.blockNote', { n: blockMs().toFixed(1) }) }),
      );
    }

    let declaredNow = { base: null, output: null, sampleRate: null };
    const blockMs = () => (actx ? (BLOCK / actx.sampleRate) * 1000 : 0);

    function showDeclared() {
      declaredNow = declaredMs(actx);
      const chips = [];
      chips.push(h('span.chip', {
        text: declaredNow.sampleRate
          ? t('ilat.audio.rate', { n: num(declaredNow.sampleRate) })
          : t('ilat.audio.rateUnknown'),
      }));
      chips.push(h('span.chip', {
        text: declaredNow.base === null
          ? t('ilat.audio.baseUnknown')
          : t('ilat.audio.base', { n: declaredNow.base.toFixed(1) }),
      }));
      chips.push(h('span.chip', {
        text: declaredNow.output === null
          ? t('ilat.audio.outputUnknown')
          : t('ilat.audio.output', { n: declaredNow.output.toFixed(1) }),
      }));
      aDeclared.replaceChildren(...chips);
    }

    function releaseStream() {
      for (const tr of stream?.getTracks() ?? []) { try { tr.stop(); } catch { /* already gone */ } }
      stream = null;
    }

    function stopAudio(announce) {
      running = false;
      capture = null;
      if (aTimer) { clearTimeout(aTimer); aTimer = 0; }
      if (processor) { processor.onaudioprocess = null; try { processor.disconnect(); } catch { /* never connected */ } }
      try { asource?.disconnect(); } catch { /* never connected */ }
      try { sink?.disconnect(); } catch { /* never connected */ }
      try { pulseGain?.disconnect(); } catch { /* never connected */ }
      processor = null; asource = null; sink = null; pulseGain = null;
      if (actx) { try { actx.close(); } catch { /* already closed */ } actx = null; }
      releaseStream();
      aLive.hidden = true;
      aStopBtn.hidden = true;
      aStartBtn.hidden = false;
      if (announce) aSay(t('ilat.audio.stopped'));
    }

    async function startAudio() {
      if (support) { aSay(t(support), 'danger'); return; }
      stopAudio(false);
      aRuns = [];
      aDrops = { weak: 0, negative: 0, far: 0 };
      renderAudio();
      aSay(t('ilat.audio.asking'));
      // Every processing stage off: echo cancellation would remove the very
      // signal being measured, and automatic gain would move the peak around.
      const constraints = {
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      };
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        stream = null;
        aSay(t(errorKey(err)), 'danger');
        return;
      }
      if (!mounted) { releaseStream(); return; }

      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
      actx = new Ctor();
      // Autoplay policy suspends a fresh context until a gesture; there has
      // been one, this call comes from a click.
      if (actx.state === 'suspended') { try { await actx.resume(); } catch { /* the run will simply find nothing */ } }
      if (!mounted) { stopAudio(false); return; }
      if (!actx.createScriptProcessor) { stopAudio(false); aSay(t('ilat.errNoAudio'), 'danger'); return; }

      asource = actx.createMediaStreamSource(stream);
      processor = actx.createScriptProcessor(BLOCK, 1, 1);
      processor.onaudioprocess = onBlock;
      asource.connect(processor);
      // A ScriptProcessor only fires while connected to the destination; the
      // sink is muted so nothing of the microphone ever reaches the speakers.
      sink = actx.createGain();
      sink.gain.value = 0;
      processor.connect(sink);
      sink.connect(actx.destination);

      pulseGain = actx.createGain();
      pulseGain.gain.value = Math.min(1, Math.max(0.05, s.volume / 100));
      pulseGain.connect(actx.destination);

      showDeclared();
      aLive.hidden = false;
      aStartBtn.hidden = true;
      aStopBtn.hidden = false;
      running = true;
      aSay(t('ilat.audio.running'), 'ok');
      nextRun();
    }

    /** One recording block: appended, and anchored to the context clock. */
    function onBlock(e) {
      if (!capture) return;
      const input = e.inputBuffer.getChannelData(0);
      const room = capture.buf.length - capture.pos;
      const n = Math.min(room, input.length);
      if (n > 0) {
        capture.buf.set(input.subarray(0, n), capture.pos);
        capture.pos += n;
        // The block just delivered ends about now: that is the anchor between
        // sample index and context time, and its error is one block.
        capture.pairs.push(actx.currentTime - capture.pos / actx.sampleRate);
      }
    }

    function nextRun() {
      if (!running || !actx) return;
      const done = aRuns.length + aDrops.weak + aDrops.negative + aDrops.far;
      if (done >= s.runs) { finishAudio(); return; }
      const rate = actx.sampleRate;
      capture = { buf: new Float32Array(Math.round(rate * RUN_WINDOW)), pos: 0, pairs: [] };

      const pulse = chirp({ sampleRate: rate });
      if (pulse.length === 0) { stopAudio(false); aSay(t('ilat.errNoAudio'), 'danger'); return; }
      const buffer = actx.createBuffer(1, pulse.length, rate);
      buffer.copyToChannel(pulse, 0);
      const node = actx.createBufferSource();
      node.buffer = buffer;
      node.connect(pulseGain);
      const playAt = actx.currentTime + LEAD_TIME;
      node.start(playAt);

      aTimer = setTimeout(() => {
        aTimer = 0;
        if (!mounted || !running) return;
        analyseRun(playAt, rate);
      }, (LEAD_TIME + MAX_ROUND_TRIP_MS / 1000 + 0.25) * 1000);
    }

    function analyseRun(playAt, rate) {
      const cap = capture;
      capture = null;
      if (!cap || cap.pos === 0 || cap.pairs.length === 0) { aDrops.weak += 1; renderAudio(); scheduleNext(); return; }

      // The anchor is the median of the per-block estimates: one late callback
      // must not move the whole measurement.
      const sorted = [...cap.pairs].sort((a, b) => a - b);
      const anchor = sorted[sorted.length >> 1];
      const expectedIndex = (playAt - anchor) * rate;

      const ref = chirp({ sampleRate: rate });
      const rec = cap.buf.subarray(0, cap.pos);
      const from = Math.max(0, Math.floor(expectedIndex - (0.02 * rate)));
      const to = Math.floor(expectedIndex + (MAX_ROUND_TRIP_MS / 1000) * rate);
      const { index, score } = crossCorrelate(ref, rec, { from, to });
      const ms = roundTripMs({ index, expectedIndex, sampleRate: rate });
      const verdict = acceptRun({ ms, score });
      if (verdict.ok) aRuns.push(ms);
      else aDrops[verdict.reason] += 1;
      renderAudio();
      scheduleNext();
    }

    function scheduleNext() {
      if (!running) return;
      aTimer = setTimeout(() => { aTimer = 0; if (mounted && running) nextRun(); }, 350);
    }

    function finishAudio() {
      const measured = aRuns.length;
      stopAudio(false);
      renderAudio();
      if (measured === 0) aSay(t('ilat.audio.noneKept'), 'danger');
      else aSay(t('ilat.audio.finished', { n: measured }), 'ok');
    }

    const audioPanel = h('div.stack', {},
      h('div.row', {}, aStartBtn, aStopBtn, aLive),
      aStatus,
      aProgress,
      aResult);
    const audioOptions = wbGroup(t('ilat.mode.audio'),
      h('p.ilat-hint', { text: t('ilat.audio.setup') }),
      field(t('ilat.audio.runs'), aRunsSel, t('ilat.audio.runsHint')),
      field(t('ilat.audio.volume'), h('div.row', {}, aVolume, aVolumeOut), t('ilat.audio.volumeHint')),
      h('div.wb-group-title', { text: t('ilat.audio.declaredTitle') }),
      aDeclared,
      h('p.ilat-hint', { text: t('ilat.audio.declaredNote') }),
      h('p.ilat-hint', { text: t('ilat.audio.privacy') }));
    const audioHelp = h('p.ilat-honest', { text: t('ilat.audio.honest') });

    /* ============================== POINTER =============================== */
    let pSamples = [];
    let pRaf = 0;
    let pLastEvent = null;        // { x, y, t, age }
    let pAges = [];               // event timestamp → handler, in ms
    let pFrames = [];             // event timestamp → painted frame, in ms
    let pEvents = 0;              // events since the last summary
    let pSummaryAt = 0;

    const pCanvas = h('canvas.ilat-track', { width: 900, height: 320, 'aria-hidden': 'true' });
    const pHint = h('p.ilat-hint', { text: t('ilat.pointer.hint') });

    const pLead = h('input.ilat-slider', {
      type: 'range', min: '0', max: String(LEAD_MAX_MS), step: '2', value: String(s.lead),
      'aria-label': t('ilat.pointer.lead'),
    });
    const pLeadOut = h('strong.ilat-stat-value', { text: t('ilat.ms', { n: s.lead }) });
    pLead.addEventListener('input', () => {
      s.lead = Number(pLead.value);
      pLeadOut.textContent = t('ilat.ms', { n: s.lead });
    });

    const pStats = h('div.ilat-stats');

    function onPointerMove(e) {
      const rect = pCanvas.getBoundingClientRect();
      const scaleX = pCanvas.width / Math.max(1, rect.width);
      const scaleY = pCanvas.height / Math.max(1, rect.height);
      const at = now();
      // `timeStamp` is on the same clock as `performance.now()`, so their
      // difference is how long the event took to reach this handler.
      const stamp = Number.isFinite(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : at;
      pAges = pushBounded(pAges, Math.max(0, at - stamp), 120);
      pEvents += 1;
      pLastEvent = {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY,
        t: at,
        stamp,
      };
      pSamples = pushBounded(pSamples, { x: pLastEvent.x, y: pLastEvent.y, t: at }, POINTER_SAMPLES);
    }

    function drawPointer() {
      pRaf = requestAnimationFrame(drawPointer);
      const g = pCanvas.getContext('2d');
      if (!g) return;
      const { width, height } = pCanvas;
      const styles = getComputedStyle(pCanvas);
      g.clearRect(0, 0, width, height);

      const at = now();
      if (pLastEvent) pFrames = pushBounded(pFrames, Math.max(0, at - pLastEvent.stamp), 120);

      const recent = recentSamples(pSamples, at, 120);
      const v = velocity(recent);
      const raw = pLastEvent ? { x: pLastEvent.x, y: pLastEvent.y } : null;
      const predicted = predictPoint(recent, s.lead);

      if (s.trail && recent.length > 1) {
        g.strokeStyle = styles.getPropertyValue('color') || '#888';
        g.globalAlpha = 0.25;
        g.lineWidth = 2;
        g.beginPath();
        recent.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
        g.stroke();
        g.globalAlpha = 1;
      }

      if (raw) {
        g.strokeStyle = styles.getPropertyValue('color') || '#888';
        g.lineWidth = 2;
        g.strokeRect(raw.x - 14, raw.y - 14, 28, 28);
      }
      if (predicted && s.lead > 0) {
        g.fillStyle = styles.getPropertyValue('--ilat-lead') || 'rgba(120,120,255,.5)';
        g.fillRect(predicted.x - 14, predicted.y - 14, 28, 28);
      }

      if (at - pSummaryAt >= 250) { pSummaryAt = at; renderPointer(v, raw, predicted); }
    }

    function medianOf(list) {
      const kept = list.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
      if (kept.length === 0) return null;
      return kept[kept.length >> 1];
    }

    function renderPointer(v, raw, predicted) {
      const age = medianOf(pAges);
      const frame = medianOf(pFrames);
      const speed = speedOf(v);
      const gap = raw && predicted ? distance(raw, predicted) : null;
      const implied = impliedLagMs(gap, speed);
      pStats.replaceChildren(
        statRow('ilat.pointer.age', age === null ? '–' : t('ilat.ms', { n: age.toFixed(1) })),
        statRow('ilat.pointer.frame', frame === null ? '–' : t('ilat.ms', { n: frame.toFixed(1) })),
        statRow('ilat.pointer.speed', speed > 0 ? t('ilat.pxms', { n: speed.toFixed(2) }) : '–'),
        statRow('ilat.pointer.gap', gap === null || speed < 0.05 ? '–' : t('ilat.px', { n: gap.toFixed(0) })),
        statRow('ilat.pointer.check', implied === null ? '–' : t('ilat.ms', { n: implied.toFixed(0) })),
      );
    }

    pCanvas.addEventListener('pointermove', onPointerMove);
    pCanvas.addEventListener('pointerdown', onPointerMove);
    pCanvas.addEventListener('pointerleave', () => { pLastEvent = null; pSamples = []; });

    const pointerPanel = h('div.stack', {},
      pHint,
      pCanvas,
      pStats);
    const pointerOptions = wbGroup(t('ilat.mode.pointer'),
      field(t('ilat.pointer.lead'), h('div.row', {}, pLead, pLeadOut), t('ilat.pointer.leadHint')),
      h('p.ilat-hint', { text: t('ilat.pointer.readNote') }));
    const pointerHelp = h('p.ilat-honest', { text: t('ilat.pointer.honest') });

    /* =============================== LAYOUT =============================== */
    const panels = { reaction: reactionPanel, audio: audioPanel, pointer: pointerPanel };
    const options = { reaction: reactionOptions, audio: audioOptions, pointer: pointerOptions };
    const helps = { reaction: reactionHelp, audio: audioHelp, pointer: pointerHelp };

    function showMode(mode) {
      s.mode = MODES.includes(mode) ? mode : DEFAULTS.mode;
      for (const [id, panel] of Object.entries(panels)) panel.hidden = id !== s.mode;
      for (const [id, box] of Object.entries(options)) box.hidden = id !== s.mode;
      for (const [id, box] of Object.entries(helps)) box.hidden = id !== s.mode;
      // The pointer loop only runs while its panel is on screen; the audio
      // capture is never started by a tab change, only by its own button.
      if (s.mode === 'pointer') { if (!pRaf) drawPointer(); }
      else if (pRaf) { cancelAnimationFrame(pRaf); pRaf = 0; }
      if (s.mode !== 'audio' && running) stopAudio(true);
    }

    const modeSeg = segmented(
      MODES.map((m) => ({ value: m, label: t(`ilat.mode.${m}`) })),
      s.mode,
      (v) => showMode(v),
    );

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      cancelReactionTimer();
      if (pRaf) { cancelAnimationFrame(pRaf); pRaf = 0; }
      stopAudio(false);
    });

    resetReaction();
    renderAudio();
    if (support) aSay(t(support), 'danger');

    const wb = workbench({
      id: 'input-latency',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [reactionOptions, audioOptions, pointerOptions] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('ilat.intro') }),
          clockNote,
          reactionHelp, audioHelp, pointerHelp] },
      ],
      stage: h('div.stack', {}, reactionPanel, audioPanel, pointerPanel),
      stageScroll: 'scroll',
      bar: [modeSeg, clockChip],
    });
    root.append(wb.el);
    showMode(s.mode);
  },
};
