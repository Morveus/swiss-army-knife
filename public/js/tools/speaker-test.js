/* Speaker and headphone test: does it come out, on both sides, and how far?

   The exact counterpart of the microphone test — that one asks whether
   anything comes in, this one whether anything comes out. Six checks, in the
   order somebody actually needs them: which side is which, where the speaker
   and the ear stop, whether the pair is wired in phase, what the noise floor
   of the room does to pink and white noise, whether the balance is centred,
   and finally a free tone generator for everything else.

   This tool can hurt an ear and it can kill a tweeter, so three rules run
   through every line of it:

   1. **It opens quiet, every time.** The level is not persisted, it is not
      restored, and `normalizeSettings()` deletes it from storage if a former
      version — or somebody with a console open — ever put one there. There is
      no configuration in which reopening this tool replays the last test at
      full level.
   2. **Nothing starts or stops abruptly.** Every sound comes up and goes down
      through a ramp on the master gain. The click of a hard switch is
      broadband and instantaneous, and that is what destroys a tweeter — not
      the tone that follows it.
   3. **The stop button is always on screen**, and the headphone warning is
      read before the first sound rather than after it.

   Nothing leaves the tab: no recording, no measurement, no network. What the
   tool cannot promise is a measurement either — a sweep says where *this*
   chain stops at *this* volume, which is a useful thing to know and not a
   frequency response. The interface says so where it matters. */

import { h, field, toast } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t } from '../i18n.js';
import {
  CHANNELS, DEFAULTS, MAX_HZ, MAX_LEVEL, MIN_HZ, MIN_LEVEL, NOISES,
  PAN_SECONDS, RAMP_FLOOR, RAMP_SECONDS, START_LEVEL, SWEEP_MODES,
  SWEEP_SECONDS, TONE_SECONDS, WAVEFORMS,
  beepSteps, channelGains, clampHz, clampLevel, clampToneSeconds, formatHz,
  levelAmplitude, levelDb, normalizeSettings, outputDevices, panAt, panGains,
  phaseGains, pinkFrom, sinkId, sinkSupport, stepAt, sweepHz, sweepProgress,
  sweepSteps, unsupportedKey, warnKeys, waveformTrim, whiteNoise,
} from '../lib/speaker-test.js';

/** The beep of the channel check: high enough to localise, low enough not to
    be the frequency a tired pair of ears has already lost. */
const BEEP_HZ = 880;
/** How fast the beep pulses, in hertz. Slow enough to count, fast enough to
    be obviously a test signal rather than an alarm. */
const BEEP_RATE = 2.5;
/** Two seconds of noise, looped. Long enough that the loop point is inaudible
    and short enough that generating it costs nothing. */
const NOISE_SECONDS = 2;

export default {
  id: 'speaker-test',
  mount(root) {
    const { s } = store('tool.speaker-test', { ...DEFAULTS });
    // The persisted state is an input like any other: it is validated before
    // it decides anything, and written back clean. Any level a previous
    // version — or a hand-edited localStorage — left behind dies here.
    Object.assign(s, normalizeSettings(s));
    for (const key of ['level', 'gain', 'volume', 'amplitude']) delete s[key];

    /* ------------------------------- state ------------------------------- */
    let ctx = null;              // the AudioContext, closed on the way out
    let master = null;           // the single gain everything passes through
    let merger = null;           // ChannelMergerNode(2): left and right
    let leftGain = null;
    let rightGain = null;
    let active = null;           // { kind, dispose() } — only ever one
    let raf = 0;
    let timers = [];             // setTimeout ids owned by the running signal
    let devices = [];
    let outputId = '';           // the chosen sink — never persisted
    /* Read from the prototypes rather than from an instance, because there is
       no instance yet: the context is only born on the first click. The
       answer is the same, and it lets the menu be honest — present or absent
       — before any sound has been made rather than after. */
    let sinkMode = sinkSupport({
      hasContextSinkId: typeof (globalThis.AudioContext || globalThis.webkitAudioContext)
        ?.prototype?.setSinkId === 'function',
      hasElementSinkId: typeof globalThis.HTMLMediaElement?.prototype?.setSinkId === 'function',
    });
    let pinkBuffer = null;       // AudioBuffer, built once per context
    let whiteBuffer = null;
    let started = 0;             // performance.now() at the start of a signal
    let mounted = true;
    let acknowledged = false;    // the headphone warning has been read

    /** The level lives here and only here: a module variable, gone the moment
        the tool is left. It is never written to the store. */
    let level = START_LEVEL;

    const support = unsupportedKey({
      hasAudioContext: !!(globalThis.AudioContext || globalThis.webkitAudioContext),
    });

    const now = () => (globalThis.performance?.now ? performance.now() : Date.now());
    const clearTimers = () => { for (const id of timers) clearTimeout(id); timers = []; };
    const later = (fn, ms) => { timers.push(setTimeout(fn, ms)); };

    /* -------------------------------- DOM -------------------------------- */
    const live = h('div.spk-live', { role: 'status', hidden: true },
      h('span.spk-dot'), h('span.spk-live-text', { text: t('spk.playing') }));

    const stopBtn = h('button.btn.danger', {
      type: 'button', icon: 'stop', disabled: true, onclick: () => stopAll(true),
    }, t('spk.stopAll'));

    const bigLabel = h('strong.spk-big', { text: t('spk.silent') });
    const bigSub = h('span.spk-big-sub', { text: '' });

    const levelInput = h('input.spk-level', {
      type: 'range', min: String(MIN_LEVEL), max: String(MAX_LEVEL), step: '1',
      value: String(level), 'aria-label': t('spk.level'),
      oninput: () => setLevel(levelInput.value),
    });
    const levelOut = h('span.chip.accent', { text: '' });
    const warnBox = h('div.row.spk-warns');

    const deviceSel = h('select', {
      'aria-label': t('spk.device'),
      onchange: () => pickDevice(deviceSel.value),
    });
    const deviceField = field(t('spk.device'), deviceSel, t('spk.deviceHint'));
    const sinkNote = h('p.spk-note', { hidden: true, text: t('spk.sinkNone') });

    const status = h('div.row');
    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    /* --- the headphone warning, read before anything is allowed to sound -- */
    const ackBtn = h('button.btn.primary', {
      type: 'button', icon: 'check', onclick: () => acknowledge(),
    }, t('spk.ackButton'));
    const warning = wbGroup(t('spk.warnTitle'),
      h('p.spk-warn-text', { text: t('spk.warnBody') }),
      h('p.spk-note', { text: t('spk.warnLevelNote', { n: START_LEVEL }) }),
      h('div.row', {}, ackBtn));

    /* ---------------------------- channel test --------------------------- */
    const channelBtns = CHANNELS.map((channel) => h('button.btn', {
      type: 'button', 'data-channel': channel, 'aria-pressed': 'false',
      onclick: () => playChannel(channel),
    }, t(`spk.channel.${channel}`)));
    const sequenceBtn = h('button.btn.primary', {
      type: 'button', icon: 'play', onclick: () => playSequence(),
    }, t('spk.sequence'));

    /* -------------------------------- sweep ------------------------------ */
    const sweepFrom = h('input', {
      type: 'number', min: String(MIN_HZ), max: String(MAX_HZ), step: '1',
      value: String(s.sweepFrom), 'aria-label': t('spk.sweepFrom'),
      onchange: () => { s.sweepFrom = clampHz(sweepFrom.value, MIN_HZ); syncSweep(); },
    });
    const sweepTo = h('input', {
      type: 'number', min: String(MIN_HZ), max: String(MAX_HZ), step: '1',
      value: String(s.sweepTo), 'aria-label': t('spk.sweepTo'),
      onchange: () => { s.sweepTo = clampHz(sweepTo.value, MAX_HZ); syncSweep(); },
    });
    const sweepMode = h('select', {
      'aria-label': t('spk.sweepMode'),
      onchange: () => { s.sweepMode = SWEEP_MODES.includes(sweepMode.value) ? sweepMode.value : 'continuous'; },
    }, ...SWEEP_MODES.map((m) => h('option', {
      value: m, selected: s.sweepMode === m, text: t(`spk.sweepMode.${m}`),
    })));
    const sweepSecs = h('select', {
      'aria-label': t('spk.sweepSeconds'),
      onchange: () => { s.sweepSeconds = SWEEP_SECONDS.includes(Number(sweepSecs.value)) ? Number(sweepSecs.value) : 20; },
    }, ...SWEEP_SECONDS.map((n) => h('option', {
      value: String(n), selected: s.sweepSeconds === n, text: t('spk.seconds', { n }),
    })));
    const sweepBtn = h('button.btn.primary', {
      type: 'button', icon: 'play', onclick: () => playSweep(),
    }, t('spk.sweepStart'));
    const sweepBar = h('span.spk-bar-fill');
    const sweepProg = h('div.spk-bar', { 'aria-hidden': 'true' }, sweepBar);

    /* -------------------------------- phase ------------------------------ */
    const phaseBtns = ['normal', 'inverted'].map((phase) => h('button.btn', {
      type: 'button', 'data-phase': phase, 'aria-pressed': 'false',
      onclick: () => playPhase(phase),
    }, t(`spk.phase.${phase}`)));

    /* -------------------------------- noise ------------------------------ */
    const noiseBtns = NOISES.map((kind) => h('button.btn', {
      type: 'button', 'data-noise': kind, 'aria-pressed': 'false',
      onclick: () => playNoise(kind),
    }, t(`spk.noise.${kind}`)));

    /* --------------------------------- pan ------------------------------- */
    const panSecs = h('select', {
      'aria-label': t('spk.panSeconds'),
      onchange: () => { s.panSeconds = PAN_SECONDS.includes(Number(panSecs.value)) ? Number(panSecs.value) : 8; },
    }, ...PAN_SECONDS.map((n) => h('option', {
      value: String(n), selected: s.panSeconds === n, text: t('spk.seconds', { n }),
    })));
    const panBtn = h('button.btn.primary', {
      type: 'button', icon: 'play', onclick: () => playPan(),
    }, t('spk.panStart'));
    const panDot = h('span.spk-pan-dot');
    const panTrack = h('div.spk-pan', { 'aria-hidden': 'true' }, panDot);

    /* -------------------------------- tone ------------------------------- */
    const toneHz = h('input', {
      type: 'number', min: String(MIN_HZ), max: String(MAX_HZ), step: '1',
      value: String(s.toneHz), 'aria-label': t('spk.toneHz'),
      oninput: () => { s.toneHz = clampHz(toneHz.value, 1000); retune(); },
    });
    const toneSlider = h('input.spk-freq', {
      type: 'range', min: '0', max: '1000', step: '1',
      value: String(hzToSlider(s.toneHz)), 'aria-label': t('spk.toneHz'),
      oninput: () => {
        s.toneHz = Math.round(sliderToHz(toneSlider.value));
        toneHz.value = String(s.toneHz);
        retune();
      },
    });
    const waveSel = h('select', {
      'aria-label': t('spk.waveform'),
      onchange: () => { s.waveform = WAVEFORMS.includes(waveSel.value) ? waveSel.value : 'sine'; },
    }, ...WAVEFORMS.map((w) => h('option', {
      value: w, selected: s.waveform === w, text: t(`spk.wave.${w}`),
    })));
    const toneSecs = h('select', {
      'aria-label': t('spk.toneSeconds'),
      onchange: () => { s.toneSeconds = clampToneSeconds(toneSecs.value); },
    }, ...TONE_SECONDS.map((n) => h('option', {
      value: String(n), selected: s.toneSeconds === n,
      text: n === 0 ? t('spk.untilStopped') : t('spk.seconds', { n }),
    })));
    const toneChannel = h('select', {
      'aria-label': t('spk.toneChannel'),
      onchange: () => { s.channel = CHANNELS.includes(toneChannel.value) ? toneChannel.value : 'both'; },
    }, ...CHANNELS.map((c) => h('option', {
      value: c, selected: s.channel === c, text: t(`spk.channel.${c}`),
    })));
    const toneBtn = h('button.btn.primary', {
      type: 'button', icon: 'play', onclick: () => playTone(),
    }, t('spk.tonePlay'));

    /* ------------------------- the frequency slider ---------------------- */
    /* 20 Hz to 20 kHz on a linear slider would put everything below 2 kHz in
       the first tenth of the travel — the tenth where nearly every interesting
       frequency lives. The slider is therefore logarithmic. */
    function sliderToHz(pos) {
      const p = Math.min(1, Math.max(0, Number(pos) / 1000));
      return MIN_HZ * ((MAX_HZ / MIN_HZ) ** p);
    }
    function hzToSlider(hz) {
      const f = clampHz(hz, 1000);
      return Math.round((Math.log(f / MIN_HZ) / Math.log(MAX_HZ / MIN_HZ)) * 1000);
    }

    /* ------------------------------- context ----------------------------- */
    async function ensureContext() {
      if (ctx) {
        // Autoplay policy: a context can be suspended again after a while.
        if (ctx.state === 'suspended') { try { await ctx.resume(); } catch { /* stays flat */ } }
        return true;
      }
      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctor) { say(t('spk.errNoApi'), 'danger'); return false; }
      try { ctx = new Ctor(); } catch { ctx = null; }
      if (!ctx) { say(t('spk.errNoApi'), 'danger'); return false; }
      // This call always follows a click, so resuming is enough: nothing is
      // created before a gesture, which is the whole reason it works.
      if (ctx.state === 'suspended') { try { await ctx.resume(); } catch { /* stays flat */ } }

      master = ctx.createGain();
      master.gain.value = RAMP_FLOOR;
      merger = ctx.createChannelMerger(2);
      leftGain = ctx.createGain();
      rightGain = ctx.createGain();
      leftGain.gain.value = 1;
      rightGain.gain.value = 1;
      leftGain.connect(merger, 0, 0);
      rightGain.connect(merger, 0, 1);
      merger.connect(master);
      master.connect(ctx.destination);

      // The real instance has the last word: a browser can carry the method
      // on the prototype and still refuse it here.
      sinkMode = sinkSupport({
        hasContextSinkId: typeof ctx.setSinkId === 'function',
        hasElementSinkId: typeof globalThis.HTMLMediaElement?.prototype?.setSinkId === 'function',
      });
      showSinkSupport();
      await refreshDevices();
      await applySink();
      return true;
    }

    function noiseBuffer(kind) {
      if (!ctx) return null;
      if (kind === 'white') {
        if (!whiteBuffer) {
          const frames = Math.floor(ctx.sampleRate * NOISE_SECONDS);
          whiteBuffer = ctx.createBuffer(1, frames, ctx.sampleRate);
          whiteBuffer.copyToChannel(whiteNoise(frames), 0);
        }
        return whiteBuffer;
      }
      if (!pinkBuffer) {
        const frames = Math.floor(ctx.sampleRate * NOISE_SECONDS);
        pinkBuffer = ctx.createBuffer(1, frames, ctx.sampleRate);
        pinkBuffer.copyToChannel(pinkFrom(whiteNoise(frames)), 0);
      }
      return pinkBuffer;
    }

    /* ------------------------------- devices ----------------------------- */
    /** Says which of the two it is — a menu that works, or the reason there
        is none. Never a menu that silently changes nothing. */
    function showSinkSupport() {
      sinkNote.hidden = sinkMode === 'context';
      deviceField.hidden = sinkMode !== 'context';
    }

    async function refreshDevices() {
      let list = [];
      try { list = await navigator.mediaDevices?.enumerateDevices?.() ?? []; }
      catch { list = []; }
      devices = outputDevices(list, (n) => t('spk.deviceN', { n }));
      deviceSel.replaceChildren(
        h('option', { value: '', selected: outputId === '', text: t('spk.deviceSystem') }),
        ...devices
          .filter((d) => d.deviceId && d.deviceId !== 'default')
          .map((d) => h('option', {
            value: d.deviceId, selected: d.deviceId === outputId, text: d.label,
          })));
    }

    async function applySink() {
      if (!ctx || sinkMode !== 'context') return;
      try { await ctx.setSinkId(sinkId(outputId)); }
      catch { toast(t('spk.sinkRefused'), 'err'); }
    }

    async function pickDevice(value) {
      outputId = sinkId(value);
      await applySink();
    }

    /* -------------------------------- level ------------------------------ */
    function setLevel(value) {
      level = clampLevel(value);
      levelInput.value = String(level);
      showLevel();
      applyGain();
    }

    /** The amplitude the master should sit at right now: the slider, trimmed
        for the waveform when a free tone is what is playing. */
    function targetAmplitude() {
      const base = levelAmplitude(level);
      const trim = active?.kind === 'tone' ? waveformTrim(s.waveform) : 1;
      return Math.max(RAMP_FLOOR, base * trim);
    }

    function applyGain() {
      if (!ctx || !master || !active) return;
      const at = ctx.currentTime;
      const target = Math.max(RAMP_FLOOR, targetAmplitude());
      try {
        master.gain.cancelScheduledValues(at);
        master.gain.setValueAtTime(Math.max(RAMP_FLOOR, master.gain.value), at);
        master.gain.linearRampToValueAtTime(target, at + RAMP_SECONDS);
      } catch { /* a parameter already being automated: the next frame fixes it */ }
    }

    function showLevel() {
      const db = levelDb(level);
      levelOut.textContent = level === 0
        ? t('spk.levelMuted')
        : t('spk.levelValue', { n: level, db: db === null ? '' : db.toFixed(0) });
      showWarnings();
    }

    let shownHz = null;
    function showWarnings() {
      const keys = warnKeys({ hz: shownHz, level });
      warnBox.replaceChildren(...keys.map((key) => h('span.chip.danger', { text: t(key) })));
    }

    /* -------------------------------- ramps ------------------------------ */
    /** Brings the master up to the current level. Exponential, from a floor
        rather than from zero, because zero has no logarithm. */
    function fadeIn() {
      if (!ctx || !master) return;
      const at = ctx.currentTime;
      try {
        master.gain.cancelScheduledValues(at);
        master.gain.setValueAtTime(RAMP_FLOOR, at);
        master.gain.exponentialRampToValueAtTime(targetAmplitude(), at + RAMP_SECONDS);
      } catch { master.gain.value = targetAmplitude(); }
    }

    /** Takes the master back down, and returns how long that takes in ms so
        the caller can dispose of the nodes only once they are silent. */
    function fadeOut() {
      if (!ctx || !master) return 0;
      const at = ctx.currentTime;
      try {
        master.gain.cancelScheduledValues(at);
        master.gain.setValueAtTime(Math.max(RAMP_FLOOR, master.gain.value), at);
        master.gain.exponentialRampToValueAtTime(RAMP_FLOOR, at + RAMP_SECONDS);
      } catch { master.gain.value = RAMP_FLOOR; }
      return Math.ceil(RAMP_SECONDS * 1000) + 30;
    }

    /* ----------------------------- playing ------------------------------- */
    /** Everything that makes a sound goes through here: one signal at a time,
        the previous one faded out before the next is built. */
    function stopAll(announce) {
      clearTimers();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      const dying = active;
      active = null;
      const wait = fadeOut();
      if (dying) later(() => { try { dying.dispose(); } catch { /* already gone */ } }, wait);
      setChannelGains({ left: 1, right: 1 }, 0);
      live.hidden = true;
      stopBtn.disabled = true;
      bigLabel.textContent = t('spk.silent');
      bigSub.textContent = '';
      shownHz = null;
      showWarnings();
      pressed(channelBtns, 'channel', null);
      pressed(phaseBtns, 'phase', null);
      pressed(noiseBtns, 'noise', null);
      sweepBar.style.width = '0%';
      panDot.style.left = '50%';
      if (announce) say(t('spk.stopped'));
    }

    function pressed(buttons, attr, value) {
      for (const b of buttons) b.setAttribute('aria-pressed', String(b.getAttribute(`data-${attr}`) === value));
    }

    function setChannelGains({ left, right }, seconds = RAMP_SECONDS) {
      if (!ctx || !leftGain || !rightGain) return;
      const at = ctx.currentTime;
      for (const [node, value] of [[leftGain, left], [rightGain, right]]) {
        try {
          node.gain.cancelScheduledValues(at);
          node.gain.setValueAtTime(node.gain.value, at);
          if (seconds > 0) node.gain.linearRampToValueAtTime(value, at + seconds);
          else node.gain.setValueAtTime(value, at);
        } catch { node.gain.value = value; }
      }
    }

    /** Starts a signal: stops whatever was playing, waits for the ramp, then
        hands over. `build` returns `{ dispose }` and connects to the two
        channel gains itself. */
    async function play(kind, label, build, sub = '') {
      if (support) { say(t(support), 'danger'); return; }
      if (!acknowledged) { toast(t('spk.ackFirst'), 'err'); return; }
      stopAll(false);
      if (!await ensureContext()) return;
      if (!mounted) return;
      const made = build();
      if (!made) return;
      active = { kind, ...made };
      started = now();
      fadeIn();
      live.hidden = false;
      stopBtn.disabled = false;
      bigLabel.textContent = label;
      bigSub.textContent = sub;
      say(t('spk.running'), 'ok');
    }

    /* --------------------------- the channel test ------------------------ */
    /** A pulsing tone rather than a steady one: a beep is what an ear picks
        out of a room, and the pulse comes from an LFO on a gain so there is
        never a step in the waveform. */
    function buildBeep() {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = BEEP_HZ;
      const env = ctx.createGain();
      env.gain.value = 0.55;
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = BEEP_RATE;
      const depth = ctx.createGain();
      depth.gain.value = 0.45;
      lfo.connect(depth);
      depth.connect(env.gain);
      osc.connect(env);
      env.connect(leftGain);
      env.connect(rightGain);
      osc.start();
      lfo.start();
      return {
        dispose() {
          try { osc.stop(); } catch { /* already stopped */ }
          try { lfo.stop(); } catch { /* already stopped */ }
          for (const n of [osc, lfo, depth, env]) { try { n.disconnect(); } catch { /* idle */ } }
        },
      };
    }

    function playChannel(channel) {
      play('channel', t(`spk.nowChannel.${channel}`), () => {
        const made = buildBeep();
        setChannelGains(channelGains(channel), 0);
        return made;
      }, t('spk.channelSub'));
      pressed(channelBtns, 'channel', channel);
    }

    /** Left, right, both — the check that finds a swapped cable in three
        seconds, with the side named on screen while it sounds. */
    function playSequence() {
      const steps = beepSteps(1.4);
      play('channel', t(`spk.nowChannel.${steps[0].channel}`), () => {
        const made = buildBeep();
        setChannelGains(channelGains(steps[0].channel), 0);
        let at = 0;
        for (let i = 1; i < steps.length; i += 1) {
          at += steps[i - 1].seconds;
          const step = steps[i];
          later(() => {
            if (!active || active.kind !== 'channel') return;
            setChannelGains(channelGains(step.channel));
            bigLabel.textContent = t(`spk.nowChannel.${step.channel}`);
            pressed(channelBtns, 'channel', step.channel);
          }, at * 1000);
        }
        later(() => { if (active?.kind === 'channel') stopAll(true); },
          (at + steps[steps.length - 1].seconds) * 1000);
        return made;
      }, t('spk.channelSub'));
      pressed(channelBtns, 'channel', steps[0].channel);
    }

    /* -------------------------------- sweep ------------------------------ */
    function playSweep() {
      const from = clampHz(s.sweepFrom, MIN_HZ);
      const to = clampHz(s.sweepTo, MAX_HZ);
      const seconds = s.sweepSeconds;
      play('sweep', formatHz(from), () => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        const at = ctx.currentTime;
        osc.frequency.setValueAtTime(from, at);
        if (s.sweepMode === 'steps') {
          const steps = sweepSteps(from, to);
          const each = seconds / steps.length;
          steps.forEach((hz, i) => osc.frequency.setValueAtTime(hz, at + i * each));
        } else {
          // Exponential, so every octave lasts as long as the next.
          osc.frequency.exponentialRampToValueAtTime(Math.max(MIN_HZ, to), at + seconds);
        }
        osc.connect(leftGain);
        osc.connect(rightGain);
        setChannelGains({ left: 1, right: 1 }, 0);
        osc.start();
        later(() => { if (active?.kind === 'sweep') stopAll(true); }, seconds * 1000 + 40);
        watchSweep(from, to, seconds);
        return {
          dispose() {
            try { osc.stop(); } catch { /* already stopped */ }
            try { osc.disconnect(); } catch { /* idle */ }
          },
        };
      }, t('spk.sweepSub'));
    }

    function watchSweep(from, to, seconds) {
      const steps = s.sweepMode === 'steps' ? sweepSteps(from, to) : null;
      const tick = () => {
        raf = requestAnimationFrame(tick);
        if (!active || active.kind !== 'sweep') return;
        const p = sweepProgress((now() - started) / 1000, seconds);
        const hz = steps ? stepAt(p, steps) : sweepHz(p, from, to);
        shownHz = hz;
        bigLabel.textContent = formatHz(hz);
        sweepBar.style.width = `${(p * 100).toFixed(1)}%`;
        showWarnings();
      };
      tick();
    }

    /* -------------------------------- phase ------------------------------ */
    function playPhase(phase) {
      play('phase', t(`spk.nowPhase.${phase}`), () => {
        const made = buildNoise('pink');
        if (!made) return null;
        setChannelGains(phaseGains(phase), 0);
        return made;
      }, t(`spk.phaseSub.${phase}`));
      pressed(phaseBtns, 'phase', phase);
    }

    /* -------------------------------- noise ------------------------------ */
    function buildNoise(kind) {
      const buffer = noiseBuffer(kind);
      if (!buffer) return null;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(leftGain);
      src.connect(rightGain);
      src.start();
      return {
        dispose() {
          try { src.stop(); } catch { /* already stopped */ }
          try { src.disconnect(); } catch { /* idle */ }
        },
      };
    }

    function playNoise(kind) {
      s.noise = NOISES.includes(kind) ? kind : 'pink';
      play('noise', t(`spk.nowNoise.${s.noise}`), () => {
        const made = buildNoise(s.noise);
        if (made) setChannelGains({ left: 1, right: 1 }, 0);
        return made;
      }, t(`spk.noiseSub.${s.noise}`));
      pressed(noiseBtns, 'noise', s.noise);
    }

    /* --------------------------------- pan ------------------------------- */
    function playPan() {
      const period = s.panSeconds;
      play('pan', t('spk.nowPan'), () => {
        const made = buildNoise('pink');
        if (!made) return null;
        setChannelGains({ left: 1, right: 1 }, 0);
        const tick = () => {
          raf = requestAnimationFrame(tick);
          if (!active || active.kind !== 'pan') return;
          const position = panAt((now() - started) / 1000, period);
          setChannelGains(panGains(position), 0.03);
          panDot.style.left = `${(((position + 1) / 2) * 100).toFixed(1)}%`;
          bigSub.textContent = position < -0.2 ? t('spk.channel.left')
            : (position > 0.2 ? t('spk.channel.right') : t('spk.panCentre'));
        };
        tick();
        return made;
      }, t('spk.panSub'));
    }

    /* -------------------------------- tone ------------------------------- */
    function playTone() {
      const hz = clampHz(s.toneHz, 1000);
      const seconds = clampToneSeconds(s.toneSeconds);
      play('tone', formatHz(hz), () => {
        const osc = ctx.createOscillator();
        osc.type = s.waveform;
        osc.frequency.setValueAtTime(hz, ctx.currentTime);
        osc.connect(leftGain);
        osc.connect(rightGain);
        setChannelGains(channelGains(s.channel), 0);
        osc.start();
        shownHz = hz;
        showWarnings();
        if (seconds > 0) later(() => { if (active?.kind === 'tone') stopAll(true); }, seconds * 1000);
        return {
          dispose() {
            try { osc.stop(); } catch { /* already stopped */ }
            try { osc.disconnect(); } catch { /* idle */ }
            osc.onended = null;
          },
          osc,
        };
      }, t(`spk.wave.${s.waveform}`));
    }

    /** Turning the frequency knob while a free tone plays retunes it rather
        than restarting it: a restart would be a click at every step. */
    function retune() {
      const hz = clampHz(s.toneHz, 1000);
      if (active?.kind === 'tone') {
        bigLabel.textContent = formatHz(hz);
        shownHz = hz;
        showWarnings();
      }
      toneSlider.value = String(hzToSlider(hz));
      if (Number(toneHz.value) !== hz) toneHz.value = String(hz);
      const osc = active?.kind === 'tone' ? active.osc : null;
      if (osc && ctx) {
        try {
          osc.frequency.cancelScheduledValues(ctx.currentTime);
          osc.frequency.setTargetAtTime(hz, ctx.currentTime, 0.01);
        } catch { /* the tone simply stays where it was */ }
      }
    }

    function syncSweep() {
      const from = clampHz(s.sweepFrom, MIN_HZ);
      const to = clampHz(s.sweepTo, MAX_HZ);
      s.sweepFrom = Math.min(from, to);
      s.sweepTo = Math.max(from, to);
      sweepFrom.value = String(s.sweepFrom);
      sweepTo.value = String(s.sweepTo);
    }

    /* ------------------------------ warning ------------------------------ */
    function acknowledge() {
      acknowledged = true;
      warning.hidden = true;
      body.hidden = false;
      for (const box of gated) box.hidden = false;
      for (const note of lockedNotes) note.hidden = true;
      say(t('spk.ready'));
    }

    /* ------------------------------- layout ------------------------------ */
    const bigBox = h('div.spk-stage', {},
      h('div.spk-big-wrap', {}, bigLabel, bigSub),
      h('div.row', {}, live, stopBtn));

    const body = h('div.stack', { hidden: true }, bigBox, status);

    // Rien ne sonne avant d'avoir lu l'avertissement : les menus restent
    // fermés jusque-là, et le disent.
    const gate = (...children) => h('div.stack', { hidden: true }, ...children);
    const gated = [
      gate(
        h('div.row.spk-level-row', {}, levelInput, levelOut),
        h('p.spk-note', { text: t('spk.levelHint') }),
        warnBox,
        deviceField,
        sinkNote),
      gate(
        wbGroup(t('spk.channelTitle'),
          h('p.spk-note', { text: t('spk.channelIntro') }),
          h('div.row', {}, ...channelBtns, sequenceBtn)),
        wbGroup(t('spk.phaseTitle'),
          h('p.spk-note', { text: t('spk.phaseIntro') }),
          h('div.row', {}, ...phaseBtns)),
        wbGroup(t('spk.panTitle'),
          h('p.spk-note', { text: t('spk.panIntro') }),
          field(t('spk.panSeconds'), panSecs),
          h('div.row', {}, panBtn),
          panTrack)),
      gate(
        wbGroup(t('spk.sweepTitle'),
          h('p.spk-note', { text: t('spk.sweepIntro') }),
          h('div.grid2', {},
            field(t('spk.sweepFrom'), sweepFrom),
            field(t('spk.sweepTo'), sweepTo)),
          h('div.grid2', {},
            field(t('spk.sweepMode'), sweepMode),
            field(t('spk.sweepSeconds'), sweepSecs)),
          h('div.row', {}, sweepBtn),
          sweepProg,
          h('p.spk-note', { text: t('spk.sweepDisclaimer') })),
        wbGroup(t('spk.noiseTitle'),
          h('p.spk-note', { text: t('spk.noiseIntro') }),
          h('div.row', {}, ...noiseBtns))),
      gate(
        h('p.spk-note', { text: t('spk.toneIntro') }),
        toneSlider,
        h('div.row.spk-scale', {}, ...[20, 100, 1000, 5000, 20000].map((hz) => h('span.chip', { text: formatHz(hz) }))),
        h('div.grid2', {},
          field(t('spk.toneHz'), toneHz),
          field(t('spk.waveform'), waveSel)),
        h('div.grid2', {},
          field(t('spk.toneSeconds'), toneSecs),
          field(t('spk.toneChannel'), toneChannel)),
        h('div.row', {}, toneBtn)),
    ];
    const lockedNotes = gated.map(() => h('p', { text: t('spk.lockedRail') }));

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      stopAll(false);
      clearTimers();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      // Whatever is still ramping down goes with the context: leaving the
      // tool must silence it, not merely hide it.
      if (ctx) { try { ctx.close(); } catch { /* already closed */ } ctx = null; }
      master = merger = leftGain = rightGain = null;
      pinkBuffer = whiteBuffer = null;
      active = null;
    });

    showLevel();
    showSinkSupport();
    if (support) { say(t(support), 'danger'); ackBtn.disabled = true; }

    const wb = workbench({
      id: 'speaker-test',
      sections: [
        { id: 'level', label: t('spk.secLevel'), icon: 'speaker', body: [h('div.wb-group-title', { text: t('spk.masterTitle') }), lockedNotes[0], gated[0]] },
        { id: 'channels', label: t('spk.secChannels'), icon: 'radio', body: [lockedNotes[1], gated[1]] },
        { id: 'signals', label: t('spk.secSignals'), icon: 'activity', body: [lockedNotes[2], gated[2]] },
        { id: 'tone', label: t('spk.secTone'), icon: 'music', body: [h('div.wb-group-title', { text: t('spk.toneTitle') }), lockedNotes[3], gated[3]] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('spk.intro') }),
          h('p', { text: t('spk.note') })] },
      ],
      railWidth: 340,
      stage: h('div.stack', {}, warning, body),
      stageScroll: 'scroll',
    });
    root.append(wb.el);
  },
};
