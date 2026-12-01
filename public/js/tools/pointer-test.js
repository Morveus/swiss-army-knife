/* Mouse and pointer test: three faults that are measurable and none of which
   can be diagnosed by eye.

   The first one carries the tool, and it gets the banner: the parasitic
   double click. A worn micro-switch bounces on contact and sends two presses
   for one; the hand feels nothing, the file gets opened twice, the shot gets
   fired twice. What separates it from a deliberate double click is not the
   nature of the event but the interval — thirty milliseconds is faster than a
   finger can lift and fall — so the tool measures every interval between two
   consecutive presses of the same button and draws them as a histogram. A
   healthy mouse has nothing under eighty milliseconds; a worn one has a spike
   at five. The threshold is shown, explained, and movable, because hiding it
   would turn a measurement into an opinion.

   The second fault is the sensor that lets go: the trace on the canvas shows
   it as an unnaturally straight, unnaturally long segment. `pointerrawupdate`
   is used when the browser has it, because coalesced moves would smooth over
   exactly the gap being looked for; where it is missing the tool falls back
   to `pointermove` and says the resolution is lower.

   The third is the wheel that counts backwards, or in the wrong unit: raw
   delta, `deltaMode`, direction and notches per second, with the horizontal
   wheel kept apart. On a trackpad the deltas are a continuous ramp rather
   than detents, and the tool says so instead of letting someone read a fault
   into a rate that means nothing there.

   Two decisions run through the file.

   Pointer events are the single source, `pointerdown` included: mixing them
   with `mousedown` would count the historical double dispatch twice, and a
   chatter counter that reports two presses for one is the very fault it is
   supposed to detect.

   And the page keeps its manners outside the test surface. The context menu
   is only suppressed inside it — a right click anywhere else opens the menu
   as usual — and leaving the capture mode is Escape, said on screen rather
   than left to be discovered.

   Nothing leaves the tab and nothing is recorded: the intervals live in an
   array, the trace in a canvas, and both are gone when the tool is. */

import { h, field, toast, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t } from '../i18n.js';
import {
  BUTTONS, CHATTER_THRESHOLDS, DEFAULTS, MAX_INTERVALS, TRACE_POINTS, WHEEL_SAMPLES,
  buttonName, chatterStats, deltaModeName, hasPointerLock, hasRawUpdate, heldButtons,
  histogram, isKnownType, normalizeSettings, notchRate, pushBounded, readPointer,
  readWheel, traceJumps, unsupportedKey, wheelDirection, wheelKind,
} from '../lib/pointer-test.js';

/** How many wheel timestamps the rate reads back over. */
const WHEEL_TIMES = 240;

export default {
  id: 'pointer-test',
  mount(root) {
    const { s } = store('tool.pointer-test', { ...DEFAULTS });
    // The persisted state is an input like any other: validated before it
    // decides anything, and written back clean.
    Object.assign(s, normalizeSettings(s));

    /* ------------------------------- state ------------------------------- */
    let intervals = [];               // ms between two presses of the same button
    let lastDown = new Map();         // button name -> timestamp of its last press
    let presses = 0;                  // every press of the session, chatter included
    let seen = new Set();             // buttons that have answered at least once
    let held = new Set();             // buttons held right now
    let trace = [];                   // points of the trajectory, surface coordinates
    let rawPoints = 0;                // how many of them came from pointerrawupdate
    let last = null;                  // the last pointer snapshot, for the readouts
    let wheelDeltas = [];             // vertical magnitudes, to tell detents from a ramp
    let wheelTimes = [];              // their timestamps, for the rate
    let lastWheel = null;
    let wheelSteps = 0;
    let locked = false;
    let lockSum = { x: 0, y: 0 };     // relative movement accumulated under capture
    let typesSeen = new Set();
    let raf = 0;
    let dirty = false;
    let refreshedAt = 0;
    let mounted = true;
    let box = { width: 0, height: 0 };

    const support = unsupportedKey({ hasPointerEvent: typeof PointerEvent === 'function' });
    const rawAvailable = hasRawUpdate(globalThis);

    /* -------------------------------- DOM -------------------------------- */
    const canvas = h('canvas.ptr-canvas', { 'aria-hidden': 'true' });
    const hint = h('p.ptr-hint', { text: t('ptr.surfaceHint') });
    const lockHint = h('p.ptr-lockhint', { hidden: true, text: t('ptr.lockEscape') });
    const surface = h('div.ptr-surface', {
      role: 'application',
      'aria-label': t('ptr.surfaceLabel'),
      tabindex: '0',
    }, canvas, hint, lockHint);

    const chatterOut = h('strong.ptr-count.bad', { text: '0' });
    const pressOut = h('strong.ptr-count', { text: '0' });
    const verdictChip = h('span.chip');
    const percentChip = h('span.chip');
    const fastestChip = h('span.chip');
    const histCanvas = h('canvas.ptr-hist', { width: 720, height: 160, 'aria-hidden': 'true' });
    const histLegend = h('div.row.ptr-facts');

    const thresholdSel = h('select', { 'aria-label': t('ptr.threshold') },
      ...CHATTER_THRESHOLDS.map((n) => h('option', {
        value: String(n), selected: s.threshold === n, text: t('ptr.thresholdMs', { n }),
      })));

    const pads = new Map();
    for (const name of BUTTONS) {
      pads.set(name, h('div.ptr-pad', {
        role: 'status', 'aria-label': t(`ptr.button.${name}`),
      }, h('span.ptr-pad-name', { text: t(`ptr.button.${name}`) }),
        h('span.ptr-pad-state', { text: t('ptr.padNever') })));
    }

    const wheelFacts = h('div.row.ptr-facts');
    const wheelKindChip = h('span.chip');
    const wheelNote = h('p.ptr-note', { text: t('ptr.wheelNote') });

    const coordGrid = h('div.ptr-coords');
    const traceChip = h('span.chip');
    const rawChip = h('span.chip');

    const lockBtn = h('button.btn', {
      type: 'button', icon: 'lock', onclick: () => toggleLock(),
    }, t('ptr.lock'));
    const lockOut = h('div.row.ptr-facts');

    const resetBtn = h('button.btn', {
      type: 'button', icon: 'refresh', onclick: () => { reset(); toast(t('ptr.resetDone')); },
    }, t('ptr.reset'));

    const options = h('div.stack.tight', {},
      toggleRow(t('ptr.optTrace'), s, 'trace'),
      toggleRow(t('ptr.optRaw'), s, 'raw'),
      toggleRow(t('ptr.optCoords'), s, 'coords', () => { coordGrid.hidden = !s.coords; }));
    coordGrid.hidden = !s.coords;

    /* ------------------------------- sizing ------------------------------ */
    function resize() {
      // A `ResizeObserver` can still fire once after the tool has been left.
      if (!mounted) return;
      const rect = surface.getBoundingClientRect();
      box = { width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) };
      const dpr = Math.min(3, Math.max(1, globalThis.devicePixelRatio || 1));
      canvas.width = Math.round(box.width * dpr);
      canvas.height = Math.round(box.height * dpr);
      canvas.style.width = `${box.width}px`;
      canvas.style.height = `${box.height}px`;
      const g = canvas.getContext('2d');
      if (g) g.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    const observer = globalThis.ResizeObserver ? new ResizeObserver(() => resize()) : null;

    /* ------------------------------ pointers ----------------------------- */
    /** Where the pointer is, in the surface's own coordinates. */
    function local(snap) {
      const rect = surface.getBoundingClientRect();
      if (snap.clientX === null || snap.clientY === null) return null;
      return { x: snap.clientX - rect.left, y: snap.clientY - rect.top };
    }

    const now = () => (globalThis.performance?.now ? performance.now() : Date.now());

    function onDown(ev) {
      if (support) return;
      // Only inside the surface, and only for what the test needs: the middle
      // button would otherwise start the browser's autoscroll, and the side
      // buttons would navigate away in the middle of a measurement.
      ev.preventDefault();
      surface.focus?.();
      const snap = readPointer(ev);
      const name = buttonName(snap.button);
      typesSeen.add(snap.type);
      last = snap;
      if (name) {
        presses += 1;
        seen.add(name);
        held.add(name);
        // The interval is measured between two presses of the *same* button:
        // left then right in quick succession is a hand, not a fault.
        const at = snap.time ?? now();
        const before = lastDown.get(name);
        if (typeof before === 'number' && at >= before) {
          intervals = pushBounded(intervals, at - before, MAX_INTERVALS);
        }
        lastDown.set(name, at);
      }
      try { surface.setPointerCapture(ev.pointerId); } catch { /* the pointer is gone already */ }
      hint.hidden = true;
      addPoint(snap, false);
      refresh();
    }

    function onUp(ev) {
      if (support) return;
      const snap = readPointer(ev);
      const name = buttonName(snap.button);
      if (name) held.delete(name);
      last = snap;
      try { surface.releasePointerCapture(ev.pointerId); } catch { /* never captured */ }
      refresh();
    }

    function onMove(ev) {
      if (support) return;
      const snap = readPointer(ev);
      last = snap;
      typesSeen.add(snap.type);
      // With the raw stream available and wanted, the coalesced moves are
      // dropped rather than drawn twice: `pointerrawupdate` already carries
      // every sample, and mixing the two would double the trace.
      if (!(rawAvailable && s.raw)) addPoint(snap, false);
      accumulate(snap);
      dirty = true;
    }

    function onRaw(ev) {
      if (support || !s.raw) return;
      const snap = readPointer(ev);
      last = snap;
      addPoint(snap, true);
      accumulate(snap);
      dirty = true;
    }

    function accumulate(snap) {
      if (!locked) return;
      lockSum = {
        x: lockSum.x + (snap.movementX ?? 0),
        y: lockSum.y + (snap.movementY ?? 0),
      };
    }

    function addPoint(snap, raw) {
      // Under capture there is no position to speak of — the cursor does not
      // move — so the trace would be a dot. The relative readout takes over.
      if (locked) return;
      const at = local(snap);
      if (!at) return;
      trace = pushBounded(trace, at, TRACE_POINTS);
      if (raw) rawPoints += 1;
    }

    surface.addEventListener('pointerdown', onDown);
    surface.addEventListener('pointerup', onUp);
    surface.addEventListener('pointercancel', onUp);
    surface.addEventListener('pointermove', onMove);
    if (rawAvailable) surface.addEventListener('pointerrawupdate', onRaw);
    surface.addEventListener('pointerleave', () => { held.clear(); refresh(); });
    // The right button has to be testable, so its menu is suppressed — here,
    // and nowhere else on the page.
    surface.addEventListener('contextmenu', (ev) => ev.preventDefault());
    // Chromium routes the back and forward buttons through `auxclick`, and
    // stopping the press alone is not enough to keep it from navigating.
    surface.addEventListener('auxclick', (ev) => ev.preventDefault());

    /* -------------------------------- wheel ------------------------------ */
    function onWheel(ev) {
      if (support) return;
      // Inside the surface the wheel is a measurement, not a scroll.
      ev.preventDefault();
      const w = readWheel(ev);
      lastWheel = w;
      wheelSteps += 1;
      const at = w.time ?? now();
      wheelTimes = pushBounded(wheelTimes, at, WHEEL_TIMES);
      const main = (w.y !== null && w.y !== 0) ? w.y : w.x;
      if (main !== null && main !== 0) wheelDeltas = pushBounded(wheelDeltas, main, WHEEL_SAMPLES);
      // The wheel panel is refreshed here rather than left to the frame loop:
      // a notch is a discrete event, a hundred a second at the very most, and
      // a reading that lags a quarter of a second behind the hand is exactly
      // what makes someone doubt the direction it reports.
      refreshWheel();
    }

    // `passive: false` or the browser ignores the `preventDefault` and scrolls
    // the page under the reading.
    surface.addEventListener('wheel', onWheel, { passive: false });

    thresholdSel.addEventListener('change', () => {
      const n = Number(thresholdSel.value);
      s.threshold = CHATTER_THRESHOLDS.includes(n) ? n : DEFAULTS.threshold;
      thresholdSel.value = String(s.threshold);
      refresh();
    });

    /* ----------------------------- pointer lock -------------------------- */
    function toggleLock() {
      const doc = globalThis.document;
      if (doc.pointerLockElement === surface) { doc.exitPointerLock?.(); return; }
      if (!hasPointerLock(surface)) { toast(t('ptr.errNoLock'), 'err'); return; }
      lockSum = { x: 0, y: 0 };
      try {
        Promise.resolve(surface.requestPointerLock()).catch(() => toast(t('ptr.errNoLock'), 'err'));
      } catch { toast(t('ptr.errNoLock'), 'err'); }
    }

    const onLockChange = () => {
      locked = document.pointerLockElement === surface;
      surface.dataset.lock = locked ? '1' : '';
      lockHint.hidden = !locked;
      lockBtn.textContent = locked ? t('ptr.lockExit') : t('ptr.lock');
      refresh();
    };
    document.addEventListener('pointerlockchange', onLockChange);
    const onLockError = () => toast(t('ptr.errNoLock'), 'err');
    document.addEventListener('pointerlockerror', onLockError);

    /* -------------------------------- reset ------------------------------ */
    function reset() {
      intervals = [];
      lastDown = new Map();
      presses = 0;
      seen = new Set();
      held = new Set();
      trace = [];
      rawPoints = 0;
      last = null;
      wheelDeltas = [];
      wheelTimes = [];
      lastWheel = null;
      wheelSteps = 0;
      lockSum = { x: 0, y: 0 };
      typesSeen = new Set();
      hint.hidden = false;
      refresh();
    }

    /* ------------------------------ readouts ----------------------------- */
    const typeLabel = (type) => (isKnownType(type) ? t(`ptr.type.${type}`) : t('ptr.type.other', { name: type }));
    const num = (v, digits = 0) => (v === null ? t('ptr.none') : v.toFixed(digits));

    function refresh() {
      dirty = false;
      const stats = chatterStats(intervals, s.threshold);
      chatterOut.textContent = String(stats.chatter);
      pressOut.textContent = String(presses);
      verdictChip.textContent = t(`ptr.verdict.${stats.verdict}`);
      verdictChip.className = `chip ${stats.verdict === 'clean' ? 'ok' : (stats.verdict === 'faulty' ? 'danger' : (stats.verdict === 'suspect' ? 'warn' : ''))}`;
      percentChip.textContent = stats.percent === null
        ? t('ptr.percentNone')
        : t('ptr.percent', { n: stats.percent, total: stats.total });
      fastestChip.hidden = stats.fastest === null;
      if (stats.fastest !== null) fastestChip.textContent = t('ptr.fastest', { n: stats.fastest.toFixed(1) });
      histLegend.replaceChildren(
        h('span.chip', { text: t('ptr.legendChatter', { n: s.threshold }) }),
        h('span.chip', { text: t('ptr.legendHuman') }),
        h('span.chip', { text: stats.suspect > 0 ? t('ptr.suspectCount', { n: stats.suspect }) : t('ptr.suspectNone') }));
      drawHistogram(stats);

      for (const name of BUTTONS) {
        const pad = pads.get(name);
        const state = pad.lastElementChild;
        const down = held.has(name);
        pad.dataset.down = down ? '1' : '';
        pad.dataset.seen = seen.has(name) ? '1' : '';
        state.textContent = down ? t('ptr.padDown') : (seen.has(name) ? t('ptr.padSeen') : t('ptr.padNever'));
      }

      refreshWheel();
      refreshCoords();

      const jump = traceJumps(trace);
      traceChip.textContent = jump.jumps.length === 0
        ? t('ptr.traceClean')
        : t('ptr.traceJumps', { n: jump.jumps.length, px: jump.jumps[jump.jumps.length - 1].length });
      traceChip.className = `chip ${jump.jumps.length === 0 ? 'ok' : 'warn'}`;
      rawChip.textContent = rawAvailable
        ? (s.raw ? t('ptr.rawOn', { n: rawPoints }) : t('ptr.rawOff'))
        : t('ptr.rawMissing');
      rawChip.className = `chip ${rawAvailable && s.raw ? 'ok' : ''}`;

      lockOut.replaceChildren(
        h('span.chip', { class: locked ? 'ok' : null, text: locked ? t('ptr.lockOn') : t('ptr.lockOff') }),
        h('span.chip', { text: t('ptr.lockSum', { x: lockSum.x.toFixed(0), y: lockSum.y.toFixed(0) }) }),
        h('span.chip', {
          text: t('ptr.movement', {
            x: num(last?.movementX ?? null),
            y: num(last?.movementY ?? null),
          }),
        }));
    }

    function refreshWheel() {
      const chips = [];
      const kind = wheelKind(wheelDeltas);
      if (!lastWheel) {
        chips.push(h('span.chip', { text: t('ptr.wheelNone') }));
      } else {
        const mode = deltaModeName(lastWheel.mode);
        chips.push(h('span.chip.accent', {
          text: mode ? t(`ptr.deltaMode.${mode}`) : t('ptr.deltaModeUnknown', { n: String(lastWheel.mode ?? '?') }),
        }));
        chips.push(h('span.chip', { text: t('ptr.deltaY', { n: num(lastWheel.y, 2) }) }));
        chips.push(h('span.chip', { text: t(`ptr.dirV.${wheelDirection(lastWheel.y)}`) }));
        if (lastWheel.x !== null && lastWheel.x !== 0) {
          chips.push(h('span.chip.warn', { text: t('ptr.deltaX', { n: num(lastWheel.x, 2) }) }));
          chips.push(h('span.chip.warn', { text: t(`ptr.dirH.${wheelDirection(lastWheel.x)}`) }));
        }
        if (lastWheel.z !== null && lastWheel.z !== 0) {
          chips.push(h('span.chip', { text: t('ptr.deltaZ', { n: num(lastWheel.z, 2) }) }));
        }
        chips.push(h('span.chip', { text: t('ptr.wheelSteps', { n: wheelSteps }) }));
        chips.push(h('span.chip', { text: t('ptr.wheelRate', { n: notchRate(wheelTimes, now()) }) }));
      }
      wheelFacts.replaceChildren(...chips);
      wheelKindChip.textContent = t(`ptr.wheelKind.${kind.kind}`);
      wheelKindChip.className = `chip ${kind.kind === 'continuous' ? 'warn' : (kind.kind === 'notched' ? 'ok' : '')}`;
    }

    function refreshCoords() {
      const snap = last;
      const rows = [
        ['ptr.client', snap ? `${num(snap.clientX)} , ${num(snap.clientY)}` : t('ptr.none')],
        ['ptr.page', snap ? `${num(snap.pageX)} , ${num(snap.pageY)}` : t('ptr.none')],
        ['ptr.screen', snap ? `${num(snap.screenX)} , ${num(snap.screenY)}` : t('ptr.none')],
        ['ptr.relative', snap ? `${num(snap.movementX)} , ${num(snap.movementY)}` : t('ptr.none')],
      ];
      const extra = [
        h('span.chip', { text: snap ? typeLabel(snap.type) : t('ptr.typeNone') }),
        h('span.chip', {
          text: heldButtons(snap?.buttons ?? 0).length
            ? t('ptr.heldList', { list: heldButtons(snap.buttons).map((b) => t(`ptr.button.${b}`)).join(', ') })
            : t('ptr.heldNone'),
        }),
        h('span.chip', { text: typesSeen.size ? t('ptr.typesSeen', { list: [...typesSeen].map(typeLabel).join(', ') }) : t('ptr.typesNone') }),
      ];
      coordGrid.replaceChildren(
        ...rows.flatMap(([key, value]) => [
          h('span.ptr-coord-key', { text: t(key) }),
          h('span.ptr-coord-val', { text: value }),
        ]),
        h('div.row.ptr-facts.ptr-coord-span', {}, ...extra));
    }

    /* ------------------------------ drawing ------------------------------ */
    const styleOf = (name, fallback) => {
      const v = getComputedStyle(surface).getPropertyValue(name).trim();
      return v || fallback;
    };

    function draw() {
      if (!mounted) return;
      raf = requestAnimationFrame(draw);
      const at = now();
      // A move fires up to a thousand times a second on a high-polling mouse,
      // and the readouts rebuild lists of chips: four refreshes a second is
      // already faster than anyone can read.
      if (dirty && at - refreshedAt >= 250) { refreshedAt = at; refresh(); }
      const g = canvas.getContext('2d');
      if (!g || box.width === 0) return;
      g.clearRect(0, 0, box.width, box.height);
      if (locked) { drawLocked(g); return; }
      if (s.trace) drawTrace(g);
      drawCursor(g);
    }

    function drawTrace(g) {
      if (trace.length < 2) return;
      const jump = traceJumps(trace);
      const flagged = new Set(jump.jumps.map((j) => j.index));
      g.lineCap = 'round';
      g.lineJoin = 'round';
      for (let i = 1; i < trace.length; i += 1) {
        const suspicious = flagged.has(i);
        g.strokeStyle = suspicious ? 'hsl(8 82% 55%)' : styleOf('--accent', '#59f');
        g.lineWidth = suspicious ? 3 : 1.5;
        g.beginPath();
        g.moveTo(trace[i - 1].x, trace[i - 1].y);
        g.lineTo(trace[i].x, trace[i].y);
        g.stroke();
      }
      // The samples themselves, so that a stream that thins out is visible
      // even where the line stays plausible.
      g.fillStyle = 'hsl(210 8% 55% / .55)';
      for (const p of trace) g.fillRect(p.x - 0.75, p.y - 0.75, 1.5, 1.5);
    }

    function drawCursor(g) {
      const p = trace[trace.length - 1];
      if (!p) return;
      g.strokeStyle = styleOf('--accent', '#59f');
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(p.x, p.y, 10, 0, Math.PI * 2);
      g.stroke();
    }

    function drawLocked(g) {
      // Under capture the cursor no longer exists: what is drawn is the
      // relative movement itself, from the centre, which is the only place
      // the system's acceleration curve can be seen at work.
      const cx = box.width / 2;
      const cy = box.height / 2;
      g.strokeStyle = styleOf('--border-soft', '#8884');
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(cx - 20, cy); g.lineTo(cx + 20, cy);
      g.moveTo(cx, cy - 20); g.lineTo(cx, cy + 20);
      g.stroke();
      const mx = last?.movementX ?? 0;
      const my = last?.movementY ?? 0;
      g.strokeStyle = styleOf('--accent', '#59f');
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.max(-cx, Math.min(cx, mx * 4)), cy + Math.max(-cy, Math.min(cy, my * 4)));
      g.stroke();
    }

    function drawHistogram(stats) {
      const g = histCanvas.getContext('2d');
      if (!g) return;
      const { width, height } = histCanvas;
      const pad = 26;
      g.clearRect(0, 0, width, height);
      const hist = histogram(intervals, s.threshold);
      g.strokeStyle = styleOf('--border-soft', '#8884');
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(0, height - pad + 0.5);
      g.lineTo(width, height - pad + 0.5);
      g.stroke();
      const n = hist.bins.length;
      const slot = width / n;
      g.font = '10px system-ui, sans-serif';
      g.textAlign = 'center';
      for (let i = 0; i < n; i += 1) {
        const bin = hist.bins[i];
        const x = i * slot;
        const tall = hist.max === 0 ? 0 : (bin.count / hist.max) * (height - pad - 16);
        g.fillStyle = bin.chatter ? 'hsl(8 82% 55% / .85)' : 'hsl(210 70% 55% / .75)';
        g.fillRect(x + 3, height - pad - tall, slot - 6, tall);
        g.fillStyle = styleOf('--fg-dim', '#888');
        g.fillText(Number.isFinite(bin.to) ? `<${bin.to}` : '400+', x + slot / 2, height - pad + 12);
        if (bin.count > 0) {
          g.fillStyle = styleOf('--fg', '#222');
          g.fillText(String(bin.count), x + slot / 2, height - pad - tall - 4);
        }
      }
      if (stats.total === 0) {
        g.fillStyle = styleOf('--fg-dim', '#888');
        g.font = '12px system-ui, sans-serif';
        g.fillText(t('ptr.histEmpty'), width / 2, (height - pad) / 2);
      }
    }

    /* ------------------------------- unmount ----------------------------- */
    root.addEventListener('sak:unmount', () => {
      mounted = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      observer?.disconnect();
      document.removeEventListener('pointerlockchange', onLockChange);
      document.removeEventListener('pointerlockerror', onLockError);
      // Leaving the tool with the pointer still captive would leave the whole
      // application without a cursor.
      if (document.pointerLockElement === surface) document.exitPointerLock?.();
      trace = [];
      intervals = [];
    });

    /* ------------------------------- layout ------------------------------ */
    const status = h('div.row.ptr-facts');
    status.replaceChildren(...(support
      ? [h('span.chip.danger', { text: t(support) })]
      : [h('span.chip', {
        class: rawAvailable ? 'ok' : 'warn',
        text: rawAvailable ? t('ptr.rawSupported') : t('ptr.rawMissing'),
      })]));

    const wb = workbench({
      id: 'pointer-test',
      sections: [
        { id: 'chatter', label: t('ptr.secChatter'), icon: 'mouse', body: [h('div.wb-group-title', { text: t('ptr.chatterTitle') }), 
          h('p.ptr-banner', { text: t('ptr.chatterLead') }),
          h('div.row.ptr-counters', {},
            h('div.stack.tight', {}, chatterOut, h('span.ptr-label', { text: t('ptr.chatterCount') })),
            h('div.stack.tight', {}, pressOut, h('span.ptr-label', { text: t('ptr.pressCount') }))),
          histLegend,
          field(t('ptr.threshold'), thresholdSel, t('ptr.thresholdHint')),
          h('p.ptr-note', { text: t('ptr.chatterNote') })] },
        { id: 'buttons', label: t('ptr.secButtons'), icon: 'target', body: [h('div.wb-group-title', { text: t('ptr.buttonsTitle') }), 
          h('div.ptr-pads', {}, ...BUTTONS.map((name) => pads.get(name))),
          h('p.ptr-note', { text: t('ptr.buttonsNote') }),
          wbGroup(t('ptr.wheelTitle'), wheelFacts, h('div.row.ptr-facts', {}, wheelKindChip), wheelNote)] },
        { id: 'details', label: t('wb.sec.details'), icon: 'activity', body: [
          wbGroup(t('ptr.traceTitle'),
            h('div.row.ptr-facts', {}, traceChip, rawChip),
            h('p.ptr-note', { text: t('ptr.traceNote') })),
          wbGroup(t('ptr.coordsTitle'), coordGrid),
          wbGroup(t('ptr.lockTitle'),
            h('div.row', {}, lockBtn),
            lockOut,
            h('p.ptr-note', { text: t('ptr.lockNote') })),
          wbGroup(t('ptr.optionsTitle'), options)] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('ptr.intro') }),
          h('p', { text: t('ptr.note') })] },
      ],
      actions: resetBtn,
      stage: h('div.ptr-stage', {},
        support ? h('p.ptr-warn', { text: t(support) }) : surface,
        h('div.ptr-stage-hist', {},
          h('div.row.ptr-facts', {}, verdictChip, percentChip, fastestChip),
          histCanvas)),
      bar: status,
    });
    root.append(wb.el);

    if (!support) {
      resize();
      observer?.observe(surface);
      raf = requestAnimationFrame(draw);
    }
    refresh();
  },
};
