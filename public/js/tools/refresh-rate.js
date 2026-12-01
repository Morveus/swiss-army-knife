/* Refresh rate and polling rate: does the hardware do what the box said?

   Three measurements, one method. The screen is timed by the intervals
   between animation frames, the pointer by the intervals between its reports,
   the keyboard by the intervals between the repeats of a held key. Each one
   answers with a median, a histogram, a jitter figure — and, when the reading
   cannot be trusted, with the reason instead of a number.

   Four decisions run through the file.

   The histogram carries the result, not the average. A skipped frame is a
   second bump at twice the interval, and no single figure shows that: a
   display that alternates 8 ms and 24 ms averages to a perfect 16.7 ms and is
   visibly broken. The median is the headline because it survives that; the
   histogram beneath it is what actually explains the screen.

   A measurement that stopped is never rendered as a slow one. In a background
   tab `requestAnimationFrame` is suspended: the samples do not slow down,
   they stop. Dividing what was collected by the wall clock would print a
   confident 3 Hz, and dividing by nothing would print 0 Hz — both answer a
   question nobody asked. Hiding the tab throws the window away and says so.

   The pointer panel exists because of one trap, and it states it before
   measuring anything. The browser groups pointer reports per frame: a
   listener on `pointermove` is called once per frame whatever the mouse does,
   so counting those calls measures the screen and labels the result a mouse.
   `getCoalescedEvents()` hands back the reports that were grouped, and the
   tool shows both counts side by side rather than quietly using the right one
   — the gap between them is the thing worth understanding.

   And nothing is recorded. The samples live in two arrays that are dropped
   when the tool is left; only the settings are kept. */

import { h, field, toast } from '../ui.js';
import { store } from '../store.js';
import { workbench } from '../workbench.js';
import { t } from '../i18n.js';
import {
  DEFAULTS, LOAD_LEVELS, MAX_SAMPLES, MIN_SAMPLES, WINDOWS,
  clockGranularity, clockNote, coalescing, formatHz, formatMs, formatPct,
  histogram, intervals, keyRepeatStats, modes, normalizeSettings, pushBounded,
  rateStats, spriteCount, steadiness, validity,
  COMMON_POLL_RATES,
} from '../lib/refresh-rate.js';

/** Readouts are rebuilt four times a second. A frequency that changes 144
    times a second is a frequency nobody can read. */
const REFRESH_MS = 250;

/** The pointer pad keeps its own window, in seconds: shorter than the
    screen's, because the hand stops moving and a stale sample is worse than
    a missing one. */
const POINTER_WINDOW_S = 3;

const now = () => (globalThis.performance?.now ? performance.now() : Date.now());

export default {
  id: 'refresh-rate',
  mount(root) {
    const { s } = store('tool.refresh-rate', { ...DEFAULTS });
    // The persisted state is an input like any other: bounded before it
    // decides anything, and written back clean.
    Object.assign(s, normalizeSettings(s));

    const hasRaf = typeof globalThis.requestAnimationFrame === 'function';
    const hasRaw = typeof globalThis.PointerEvent === 'function' && 'onpointerrawupdate' in globalThis;
    const hasPointer = typeof globalThis.PointerEvent === 'function';
    const isolated = globalThis.crossOriginIsolated === true;

    /* ------------------------------- state ------------------------------- */
    let frames = [];          // frame timestamps, trimmed to the window
    let raf = 0;
    let mounted = true;
    let wasHidden = false;    // the tab went away: the window is void
    let refreshedAt = 0;
    let sprites = [];

    let pointerStamps = [];   // coalesced reports — the mouse
    let deliveryStamps = [];  // listener calls — the frame
    let pointerActive = false;
    let pointerCounts = { delivered: 0, coalesced: 0 };
    let rawSeen = false;

    let keyStamps = [];
    let keyName = null;
    let keyHeld = false;

    /* -------------------------------- screen ----------------------------- */
    const hzOut = h('strong.rr-value', { text: '-' });
    const hzRaw = h('span.rr-sub', { text: '' });
    const claimChip = h('span.chip');
    const steadyChip = h('span.chip');
    const jitterChip = h('span.chip');
    const dropChip = h('span.chip');
    const sampleChip = h('span.chip');
    const clockChip = h('span.chip', { hidden: true });
    const invalid = h('p.rr-warn', { hidden: true });

    const frameHist = h('canvas.rr-hist', { width: 900, height: 190, 'aria-hidden': 'true' });
    const frameHistNote = h('p.rr-note', { text: t('rr.histWaiting') });

    const winSel = h('select', { 'aria-label': t('rr.window') },
      ...WINDOWS.map((n) => h('option', { value: String(n), selected: s.window === n, text: t('rr.windowS', { n }) })));

    const loadRange = h('input.rr-range', {
      type: 'range', min: '0', max: String(LOAD_LEVELS.length - 1), step: '1',
      value: String(s.load), 'aria-label': t('rr.load'),
    });
    const loadOut = h('span.chip', { text: t(`rr.load${s.load}`) });
    const loadCanvas = h('canvas.rr-load', { width: 640, height: 120, 'aria-hidden': 'true' });

    const resetBtn = h('button.btn', {
      type: 'button', icon: 'refresh',
      onclick: () => { resetAll(); toast(t('rr.resetDone')); },
    }, t('rr.reset'));

    /* ------------------------------- pointer ----------------------------- */
    const padHint = h('p.rr-pad-hint', { text: t('rr.padHint') });
    const pad = h('div.rr-pad', {
      role: 'application', 'aria-label': t('rr.padLabel'), tabindex: '0',
    }, padHint);

    const mouseHz = h('strong.rr-value.small', { text: '-' });
    const frameHz = h('strong.rr-value.small.muted', { text: '-' });
    const mouseClaim = h('span.chip');
    const mouseJitter = h('span.chip');
    const mouseSteady = h('span.chip');
    const groupChip = h('span.chip');
    const rawChip = h('span.chip');
    const pointerHist = h('canvas.rr-hist', { width: 900, height: 190, 'aria-hidden': 'true' });
    const pointerNote = h('p.rr-note', { text: t('rr.padWaiting') });

    /* ------------------------------- keyboard ---------------------------- */
    const keyPad = h('div.rr-key', {
      role: 'application', 'aria-label': t('rr.keyLabel'), tabindex: '0',
    }, h('p.rr-pad-hint', { text: t('rr.keyHint') }));
    const keyDelay = h('strong.rr-value.small', { text: '-' });
    const keyRate = h('strong.rr-value.small', { text: '-' });
    const keyChip = h('span.chip');
    const keyJitter = h('span.chip');
    const keyNote = h('p.rr-note', { text: t('rr.keyWaiting') });

    /* ------------------------------ frame loop --------------------------- */
    function trim(list, cap) {
      return list.length > cap ? list.slice(list.length - cap) : list;
    }

    function tick(ts) {
      if (!mounted) return;
      raf = requestAnimationFrame(tick);
      const at = typeof ts === 'number' && Number.isFinite(ts) ? ts : now();
      frames.push(at);
      // Two caps, and the tighter one wins: the window in seconds, and a hard
      // ceiling so a 540 Hz panel on a 30-second window cannot grow the array
      // without end.
      const cutoff = at - s.window * 1000;
      let first = 0;
      while (first < frames.length - 1 && frames[first] < cutoff) first += 1;
      if (first > 0) frames = frames.slice(first);
      frames = trim(frames, MAX_SAMPLES);
      if (wasHidden && frames.length >= MIN_SAMPLES * 2) wasHidden = false;

      drawLoad();
      if (at - refreshedAt >= REFRESH_MS) { refreshedAt = at; refresh(); }
    }

    /* ------------------------------ the load ----------------------------- */
    function buildSprites() {
      const n = spriteCount(s.load);
      sprites = [];
      for (let i = 0; i < n; i += 1) {
        sprites.push({
          x: Math.random(), y: Math.random(),
          vx: (Math.random() - 0.5) * 0.004, vy: (Math.random() - 0.5) * 0.004,
          hue: Math.round(Math.random() * 360),
        });
      }
      loadCanvas.hidden = n === 0;
      loadOut.textContent = t(`rr.load${s.load}`);
    }

    function drawLoad() {
      if (sprites.length === 0) return;
      const g = loadCanvas.getContext('2d');
      if (!g) return;
      const { width, height } = loadCanvas;
      g.clearRect(0, 0, width, height);
      for (const p of sprites) {
        p.x += p.vx; p.y += p.vy;
        if (p.x < 0 || p.x > 1) p.vx = -p.vx;
        if (p.y < 0 || p.y > 1) p.vy = -p.vy;
        g.fillStyle = `hsl(${p.hue} 70% 55% / .55)`;
        g.beginPath();
        g.arc(p.x * width, p.y * height, 3, 0, Math.PI * 2);
        g.fill();
      }
    }

    /* ------------------------------- readouts ---------------------------- */
    function screenStats() {
      const iv = intervals(frames);
      return { iv, stats: rateStats(iv) };
    }

    function refresh() {
      refreshScreen();
      refreshPointer();
      refreshKeyboard();
    }

    function refreshScreen() {
      const { iv, stats } = screenStats();
      const elapsed = frames.length >= 2 ? frames[frames.length - 1] - frames[0] : 0;
      const check = validity({
        supported: hasRaf,
        hidden: document.visibilityState === 'hidden',
        hiddenSeen: wasHidden,
        samples: iv.length,
        elapsedMs: elapsed,
        running: true,
      });

      invalid.hidden = check.ok;
      if (!check.ok) invalid.textContent = t(`rr.invalid.${check.reason}`);

      if (!check.ok || !stats.enough) {
        hzOut.textContent = '-';
        hzRaw.textContent = '';
        for (const chip of [claimChip, steadyChip, jitterChip, dropChip]) { chip.textContent = '-'; chip.className = 'chip'; }
        sampleChip.textContent = t('rr.samples', { n: iv.length });
        frameHistNote.textContent = t('rr.histWaiting');
        drawHistogram(frameHist, [], null);
        return;
      }

      hzOut.textContent = `${Math.round(stats.hz)} Hz`;
      hzRaw.textContent = t('rr.raw', { hz: formatHz(stats.hz), ms: formatMs(stats.medianMs) });

      const claimed = stats.hzRounded;
      claimChip.textContent = claimed === null ? t('rr.claimNone') : t('rr.claim', { n: claimed });
      claimChip.className = claimed === null ? 'chip warn' : 'chip ok';

      const word = steadiness(stats);
      steadyChip.textContent = t(`rr.steady.${word}`);
      steadyChip.className = `chip ${word === 'steady' ? 'ok' : (word === 'jittery' ? 'accent' : 'warn')}`;

      jitterChip.textContent = t('rr.jitter', { ms: formatMs(stats.jitterMs), pct: formatPct(stats.jitterPct) });
      jitterChip.className = 'chip';

      dropChip.textContent = t('rr.dropped', { n: stats.dropped, pct: formatPct(stats.droppedPct) });
      dropChip.className = stats.dropped === 0 ? 'chip ok' : 'chip warn';

      sampleChip.textContent = t('rr.samplesIn', { n: stats.count, s: (stats.elapsedMs / 1000).toFixed(1) });

      const note = clockNote({ isolated, granularityMs: clockGranularity(iv), medianMs: stats.medianMs });
      clockChip.hidden = note.level === 'fine' || note.level === 'unknown';
      clockChip.textContent = t(`rr.clock.${note.level}`);
      clockChip.className = 'chip warn';

      const hist = drawHistogram(frameHist, iv, stats.medianMs);
      frameHistNote.textContent = describeHistogram(hist, stats);
    }

    function describeHistogram(hist, stats) {
      if (!hist) return t('rr.histWaiting');
      const peaks = modes(hist, { minShare: 0.05 });
      if (peaks.length <= 1) return t('rr.histOne', { ms: formatMs(stats.medianMs) });
      const second = peaks[1];
      const ratio = second.centre / stats.medianMs;
      // A second bump near twice the interval is a skipped frame, and saying
      // so is more use than the number of bars it spans.
      if (ratio >= 1.6) {
        return t('rr.histDouble', {
          ms: formatMs(second.centre), n: Math.round(ratio), pct: formatPct(second.share * 100),
        });
      }
      return t('rr.histSpread', { n: peaks.length, ms: formatMs(second.centre) });
    }

    /* -------------------------- pointer measurement ---------------------- */
    function record(ev) {
      pointerActive = true;
      padHint.hidden = true;
      const at = now();
      deliveryStamps = pushBounded(deliveryStamps, at, 4000);
      pointerCounts.delivered += 1;

      // The coalesced reports are the mouse; the call itself is the frame.
      // Their timestamps are the event's own, not the clock's: the browser
      // knows when each report arrived, and it is the only source that does.
      let list = null;
      if (s.coalesced && typeof ev.getCoalescedEvents === 'function') {
        try { list = ev.getCoalescedEvents(); } catch { list = null; }
      }
      if (list && list.length > 0) {
        for (const e of list) {
          const stamp = typeof e.timeStamp === 'number' && Number.isFinite(e.timeStamp) ? e.timeStamp : at;
          pointerStamps = pushBounded(pointerStamps, stamp, MAX_SAMPLES);
        }
        pointerCounts.coalesced += list.length;
      } else {
        const stamp = typeof ev.timeStamp === 'number' && Number.isFinite(ev.timeStamp) ? ev.timeStamp : at;
        pointerStamps = pushBounded(pointerStamps, stamp, MAX_SAMPLES);
        pointerCounts.coalesced += 1;
      }
    }

    const onRaw = (ev) => { rawSeen = true; record(ev); };
    const onMove = (ev) => { if (!rawSeen) record(ev); };
    const onLeave = () => { pointerActive = false; };

    if (hasPointer) {
      if (hasRaw) pad.addEventListener('pointerrawupdate', onRaw);
      pad.addEventListener('pointermove', onMove);
      pad.addEventListener('pointerleave', onLeave);
    }

    function trimByWindow(stamps) {
      if (stamps.length === 0) return stamps;
      const last = stamps[stamps.length - 1];
      const cutoff = last - POINTER_WINDOW_S * 1000;
      let first = 0;
      while (first < stamps.length - 1 && stamps[first] < cutoff) first += 1;
      return first > 0 ? stamps.slice(first) : stamps;
    }

    function refreshPointer() {
      if (!hasPointer) return;
      pointerStamps = trimByWindow(pointerStamps);
      deliveryStamps = trimByWindow(deliveryStamps);

      const mouseIv = intervals(pointerStamps);
      const frameIv = intervals(deliveryStamps);
      const mouse = rateStats(mouseIv, { rates: COMMON_POLL_RATES, tolerance: 0.12 });
      const delivery = rateStats(frameIv);
      const group = coalescing(pointerCounts);

      rawChip.textContent = hasRaw && rawSeen ? t('rr.rawOn') : (hasRaw ? t('rr.rawReady') : t('rr.rawOff'));
      rawChip.className = hasRaw ? 'chip ok' : 'chip';

      if (!mouse.enough) {
        mouseHz.textContent = '-';
        frameHz.textContent = '-';
        for (const chip of [mouseClaim, mouseJitter, mouseSteady, groupChip]) { chip.textContent = '-'; chip.className = 'chip'; }
        pointerNote.textContent = pointerActive ? t('rr.padWaiting') : t('rr.padIdle');
        drawHistogram(pointerHist, [], null);
        return;
      }

      mouseHz.textContent = `${Math.round(mouse.hz)} Hz`;
      frameHz.textContent = delivery.enough ? `${Math.round(delivery.hz)} Hz` : '-';

      const claimed = mouse.hzRounded;
      mouseClaim.textContent = claimed === null ? t('rr.pollNone') : t('rr.poll', { n: claimed });
      mouseClaim.className = claimed === null ? 'chip' : 'chip ok';

      mouseJitter.textContent = t('rr.jitter', { ms: formatMs(mouse.jitterMs), pct: formatPct(mouse.jitterPct) });
      const word = steadiness(mouse);
      mouseSteady.textContent = t(`rr.steady.${word}`);
      mouseSteady.className = `chip ${word === 'steady' ? 'ok' : (word === 'jittery' ? 'accent' : 'warn')}`;

      groupChip.textContent = group.perDelivery === null
        ? t('rr.groupNone')
        : t('rr.group', { n: group.perDelivery.toFixed(1), hidden: group.hidden });
      groupChip.className = group.grouped ? 'chip accent' : 'chip';

      const hist = drawHistogram(pointerHist, mouseIv, mouse.medianMs);
      pointerNote.textContent = group.grouped
        ? t('rr.padGrouped', {
          mouse: formatHz(mouse.hz),
          frame: delivery.enough ? formatHz(delivery.hz) : '-',
          n: group.perDelivery.toFixed(1),
        })
        : describeHistogram(hist, mouse);
    }

    /* ------------------------- keyboard measurement ---------------------- */
    /* The pad takes the key away from the page — space would scroll, and the
       arrows would move the focus out of the very element being measured —
       but only bare keys. A pad that ate Ctrl+F, ⌘R or the application's own
       ⌥1–0 would hold the whole browser hostage for a measurement, and Tab is
       left alone so the focus can always get back out. */
    const measurable = (ev) => ev.key !== 'Tab' && !ev.ctrlKey && !ev.metaKey && !ev.altKey;

    function onKeyDown(ev) {
      if (!measurable(ev)) return;
      ev.preventDefault();
      const at = now();
      if (!ev.repeat) {
        keyStamps = [at];
        keyName = ev.key;
        keyHeld = true;
        refreshKeyboard();
        return;
      }
      if (!keyHeld || ev.key !== keyName) return;
      keyStamps = pushBounded(keyStamps, at, 600);
      refreshKeyboard();
    }

    function onKeyUp(ev) {
      if (!measurable(ev)) return;
      ev.preventDefault();
      keyHeld = false;
    }

    keyPad.addEventListener('keydown', onKeyDown);
    keyPad.addEventListener('keyup', onKeyUp);
    keyPad.addEventListener('blur', () => { keyHeld = false; });

    function refreshKeyboard() {
      const r = keyRepeatStats(keyStamps);
      keyChip.textContent = keyName === null ? t('rr.keyNone') : t('rr.keyHeld', { key: keyLabel(keyName), n: r.repeats });
      keyChip.className = keyName === null ? 'chip' : 'chip accent';

      keyDelay.textContent = r.delayMs === null ? '-' : `${Math.round(r.delayMs)} ms`;
      if (!r.stats.enough) {
        keyRate.textContent = '-';
        keyJitter.textContent = '-';
        keyJitter.className = 'chip';
        keyNote.textContent = r.delayMs === null ? t('rr.keyWaiting') : t('rr.keyHolding');
        return;
      }
      keyRate.textContent = `${formatHz(r.hz)} Hz`;
      keyJitter.textContent = t('rr.jitter', { ms: formatMs(r.stats.jitterMs), pct: formatPct(r.stats.jitterPct) });
      keyJitter.className = 'chip';
      keyNote.textContent = t('rr.keyResult', {
        delay: Math.round(r.delayMs), ms: formatMs(r.stats.medianMs), hz: formatHz(r.hz),
      });
    }

    /* A key name comes from the platform: it is drawn as text, so it cannot
       inject markup, but it is still cut down to something a label can hold. */
    const keyLabel = (name) => {
      const clean = String(name).replace(/[\0-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, "").slice(0, 24);
      return clean || '?';
    };

    /* ------------------------------ histogram ---------------------------- */
    const styleOf = (name, fallback) => {
      const v = getComputedStyle(root).getPropertyValue(name).trim();
      return v || fallback;
    };

    function drawHistogram(canvas, values, centre) {
      const g = canvas.getContext('2d');
      if (!g) return null;
      const { width, height } = canvas;
      g.clearRect(0, 0, width, height);
      if (!s.histogram) return null;

      const inset = { left: 6, right: 6, top: 10, bottom: 24 };
      const plotW = width - inset.left - inset.right;
      const plotH = height - inset.top - inset.bottom;

      g.strokeStyle = styleOf('--border-soft', '#8884');
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(inset.left, height - inset.bottom + 0.5);
      g.lineTo(width - inset.right, height - inset.bottom + 0.5);
      g.stroke();

      if (values.length < 2) return null;
      const hist = histogram(values, { centre, maxBins: 60 });
      if (hist.peakCount === 0) return hist;

      const barW = plotW / hist.bins.length;
      const accent = styleOf('--accent', '#59f');
      for (let i = 0; i < hist.bins.length; i += 1) {
        const bin = hist.bins[i];
        if (bin.count === 0) continue;
        const barH = Math.max(1, (bin.count / hist.peakCount) * plotH);
        // Bars past 1.5× the centre are the late frames: coloured apart, so
        // the second peak reads as a second peak and not as more of the same.
        const late = centre !== null && bin.from >= centre * 1.5;
        g.fillStyle = late ? styleOf('--warn', '#e9a23b') : accent;
        g.fillRect(inset.left + i * barW, height - inset.bottom - barH, Math.max(1, barW - 1), barH);
      }

      g.fillStyle = styleOf('--fg-dim', '#8a8a8a');
      g.font = '11px system-ui, sans-serif';
      g.textBaseline = 'top';
      g.textAlign = 'left';
      g.fillText(`${formatMs(hist.from)} ms`, inset.left, height - inset.bottom + 6);
      g.textAlign = 'right';
      g.fillText(`${formatMs(hist.to)} ms`, width - inset.right, height - inset.bottom + 6);
      if (centre !== null) {
        const x = inset.left + ((centre - hist.from) / (hist.to - hist.from)) * plotW;
        g.strokeStyle = styleOf('--ok', '#3fa66a');
        g.setLineDash([4, 3]);
        g.beginPath();
        g.moveTo(x, inset.top);
        g.lineTo(x, height - inset.bottom);
        g.stroke();
        g.setLineDash([]);
        g.textAlign = 'center';
        g.fillText(t('rr.median'), Math.min(width - 30, Math.max(30, x)), height - inset.bottom + 6);
      }
      if (hist.outliers > 0) {
        g.textAlign = 'right';
        g.fillStyle = styleOf('--warn', '#e9a23b');
        g.fillText(t('rr.outliers', { n: hist.outliers }), width - inset.right, inset.top);
      }
      return hist;
    }

    /* -------------------------------- reset ------------------------------ */
    function resetAll() {
      frames = [];
      wasHidden = false;
      pointerStamps = [];
      deliveryStamps = [];
      pointerCounts = { delivered: 0, coalesced: 0 };
      pointerActive = false;
      padHint.hidden = false;
      keyStamps = [];
      keyName = null;
      keyHeld = false;
      refresh();
    }

    /* ------------------------------ visibility --------------------------- */
    const onVisibility = () => {
      // Frames stop entirely in a background tab. What was collected before
      // and after the pause does not describe one continuous measurement, so
      // it is dropped rather than averaged into a plausible lie.
      if (document.visibilityState === 'hidden') {
        frames = [];
        wasHidden = true;
      } else {
        frames = [];
      }
      refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);

    /* ------------------------------- controls ---------------------------- */
    winSel.addEventListener('change', () => {
      const n = Number(winSel.value);
      s.window = WINDOWS.includes(n) ? n : DEFAULTS.window;
      winSel.value = String(s.window);
      frames = [];
      refresh();
    });

    loadRange.addEventListener('input', () => {
      const n = Number(loadRange.value);
      s.load = LOAD_LEVELS.includes(n) ? n : 0;
      buildSprites();
      // The load changes what is being measured: the old window described a
      // different page and is thrown away with it.
      frames = [];
      refresh();
    });

    /* ------------------------------- unmount ----------------------------- */
    root.addEventListener('sak:unmount', () => {
      mounted = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      document.removeEventListener('visibilitychange', onVisibility);
      if (hasRaw) pad.removeEventListener('pointerrawupdate', onRaw);
      pad.removeEventListener('pointermove', onMove);
      pad.removeEventListener('pointerleave', onLeave);
      keyPad.removeEventListener('keydown', onKeyDown);
      keyPad.removeEventListener('keyup', onKeyUp);
      frames = [];
      pointerStamps = [];
      deliveryStamps = [];
      keyStamps = [];
      sprites = [];
    });

    /* ------------------------------- layout ------------------------------ */
    const screenFacts = h('div.row.rr-facts', {}, claimChip, steadyChip, jitterChip, dropChip, sampleChip, clockChip);

    const screenPanel = h('div.stack', {},
      h('div.wb-group-title', { text: t('rr.screenTitle') }),
      hasRaf ? null : h('p.rr-warn', { text: t('rr.invalid.unsupported') }),
      h('div.rr-hero', {}, hzOut, hzRaw),
      screenFacts,
      invalid,
      frameHist,
      frameHistNote,
      loadCanvas);

    const pointerPanel = h('div.stack', {},
      h('div.wb-group-title', { text: t('rr.pointerTitle') }),
      hasPointer ? pad : h('p.rr-warn', { text: t('rr.noPointer') }),
      h('div.row.rr-cols', {},
        h('div.stack.tight', {}, mouseHz, h('span.rr-label', { text: t('rr.mouseRate') })),
        h('div.stack.tight', {}, frameHz, h('span.rr-label', { text: t('rr.deliveryRate') }))),
      h('div.row.rr-facts', {}, mouseClaim, mouseSteady, mouseJitter, groupChip, rawChip),
      pointerHist);

    const keyPanel = h('div.stack', {},
      h('div.wb-group-title', { text: t('rr.keyTitle') }),
      keyPad,
      h('div.row.rr-cols', {},
        h('div.stack.tight', {}, keyDelay, h('span.rr-label', { text: t('rr.keyDelay') })),
        h('div.stack.tight', {}, keyRate, h('span.rr-label', { text: t('rr.keyRate') }))),
      h('div.row.rr-facts', {}, keyChip, keyJitter));

    const panels = { screen: screenPanel, pointer: pointerPanel, key: keyPanel };
    // La zone de travail montre la mesure de l'onglet ouvert ; l'aide garde
    // la dernière mesure affichée.
    let shown = 'screen';
    const showPanel = (id) => {
      if (panels[id]) shown = id;
      for (const [key, panel] of Object.entries(panels)) panel.hidden = key !== shown;
    };
    const wb = workbench({
      id: 'refresh-rate',
      onSelect: showPanel,
      sections: [
        { id: 'screen', label: t('rr.secScreen'), icon: 'monitor', body: [
          field(t('rr.window'), winSel, t('rr.windowHint')),
          field(t('rr.load'), h('div.row.rr-load-row', {}, loadRange, loadOut), t('rr.loadHint')),
          h('p.rr-note', { text: t('rr.vrrNote') })] },
        { id: 'pointer', label: t('rr.secPointer'), icon: 'mouse', body: [
          h('p.rr-trap', { text: t('rr.trap') }),
          pointerNote] },
        { id: 'key', label: t('rr.secKey'), icon: 'keyboard', body: [
          h('p', { text: t('rr.keyIntro') }),
          keyNote,
          h('details.rr-settings', {},
            h('summary', { text: t('rr.keySettings') }),
            h('ul.rr-list', {},
              h('li', { text: t('rr.keySettingsWin') }),
              h('li', { text: t('rr.keySettingsMac') }),
              h('li', { text: t('rr.keySettingsLinux') })))] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('rr.intro') }),
          h('p', { text: t('rr.note') })] },
      ],
      actions: resetBtn,
      stage: h('div.stack', {}, screenPanel, pointerPanel, keyPanel),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    buildSprites();
    refresh();
    if (hasRaf) raf = requestAnimationFrame(tick);
  },
};
