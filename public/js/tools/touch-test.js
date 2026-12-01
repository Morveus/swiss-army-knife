/* Touch and stylus test: how many fingers does this panel really follow,
   where are its dead spots, and what does the pen send besides its position?

   Everything on screen serves those three questions. The counter answers the
   first — and the figure that matters is not the live count but the maximum
   reached, because a panel sold as ten-point that never gets past five is
   either faulty or throttled by its driver. The edge target answers the
   second: a worn digitiser gives up along its borders first, and nothing in
   ordinary use ever goes looking there. The stylus panel answers the third,
   pressure and tilt and twist and the barrel button, each one reported as
   transmitted or not rather than smoothed into a plausible number.

   Two decisions run through the whole file.

   Pointer events are the single source. Mixing `touch` and `mouse` events
   means counting the historical double dispatch twice, and a multi-touch
   counter that reads three for two fingers is worse than no counter at all.

   And the surface takes the gestures away from the browser — `touch-action:
   none`, `overscroll-behavior: contain`, `preventDefault` on the way down —
   because otherwise the first downward swipe of the first test reloads the
   page. Outside the surface, everything behaves normally: the page still
   scrolls, the sidebar still works.

   Nothing leaves the tab, and nothing is recorded: the traces live in a
   canvas, the contacts in a `Map`, and both are gone when the tool is. */

import { h, field, toast, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t } from '../i18n.js';
import {
  DEFAULTS, EDGE_BANDS, MAX_CONTACTS,
  buttonList, contactEllipse, deviceTouch, edgeZones, formatDeg, isEraser,
  normalizeSettings, pressurePercent, pressureVerdict, pushBounded,
  readPointer, strokeWidth, tally, tiltBearing, unsupportedKey, zoneAt, zoneProgress,
} from '../lib/touch-test.js';

/** How many points of a trace are kept per contact. Long enough to draw a
    gesture, short enough that ten of them do not slow the frame down. */
const TRAIL_POINTS = 600;
/** How many pressure samples the curve holds — a few seconds of writing. */
const PRESSURE_POINTS = 480;

/* One colour per contact slot, taken in order rather than at random: the
   fourth finger keeps the same colour between two sessions, which is what
   makes a trace comparable. */
const HUES = [8, 210, 140, 44, 280, 320, 176, 96, 248, 20, 190, 120];

export default {
  id: 'touch-test',
  mount(root) {
    const { s } = store('tool.touch-test', { ...DEFAULTS });
    // The persisted state is an input like any other: it is validated before
    // it decides anything, and written back clean.
    Object.assign(s, normalizeSettings(s));

    /* ------------------------------- state ------------------------------- */
    /** Live contacts, keyed by `pointerId`: snapshot, trail, colour slot. */
    const contacts = new Map();
    let slots = new Map();        // pointerId -> colour slot, freed on release
    let counts = { live: 0, max: 0 };
    let cancels = 0;              // contacts lost to `pointercancel`
    let covered = new Set();      // edge cells that have answered
    let pressures = [];           // samples of the current session, for the verdict
    let curve = [];               // { t, p } for the live curve
    let hover = null;             // the hovering pointer, or null
    let lastPen = null;           // the last pen snapshot seen, for the panel
    let eraserSeen = false;
    let typesSeen = new Set();
    let raf = 0;
    let dirty = false;            // a move happened; the readouts owe a refresh
    let refreshedAt = 0;
    let mounted = true;
    let box = { width: 0, height: 0 };

    const support = unsupportedKey({ hasPointerEvent: typeof PointerEvent === 'function' });
    const device = deviceTouch({
      maxTouchPoints: navigator.maxTouchPoints,
      coarsePointer: globalThis.matchMedia ? matchMedia('(pointer: coarse)').matches : false,
    });

    /* -------------------------------- DOM -------------------------------- */
    const canvas = h('canvas.touch-canvas', { 'aria-hidden': 'true' });
    const hint = h('p.touch-hint', { text: t('touch.surfaceHint') });
    const surface = h('div.touch-surface', {
      role: 'application',
      'aria-label': t('touch.surfaceLabel'),
      tabindex: '0',
    }, canvas, hint);

    const liveOut = h('strong.touch-count', { text: '0' });
    const maxOut = h('strong.touch-count.max', { text: '0' });
    const cancelChip = h('span.chip.warn', { hidden: true });
    const typesChip = h('span.chip');
    const claimChip = h('span.chip');

    const detail = h('div.touch-detail');
    const zoneChip = h('span.chip');
    const zoneMissing = h('span.chip', { hidden: true });

    const penState = h('div.row.touch-facts');
    const penVerdict = h('span.chip');
    const pressureBar = h('span.touch-press-fill');
    const pressureMeter = h('div.touch-press', {
      role: 'meter', 'aria-label': t('touch.pressure'),
      'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0',
    }, pressureBar);
    const pressureCanvas = h('canvas.touch-curve', { width: 640, height: 120, 'aria-hidden': 'true' });
    const hoverChip = h('span.chip');

    const resetBtn = h('button.btn', {
      type: 'button', icon: 'refresh', onclick: () => { reset(); toast(t('touch.resetDone')); },
    }, t('touch.reset'));

    const fsBtn = h('button.btn.ghost', { type: 'button', icon: 'monitor', onclick: () => toggleFullscreen() }, t('touch.fullscreen'));

    const bandSel = h('select', { 'aria-label': t('touch.band') },
      ...EDGE_BANDS.map((n) => h('option', { value: String(n), selected: s.band === n, text: t('touch.bandPx', { n }) })));

    const rows = h('div.stack.tight', {},
      toggleRow(t('touch.trails'), s, 'trails'),
      toggleRow(t('touch.labels'), s, 'labels'),
      toggleRow(t('touch.edges'), s, 'edges', () => { edgeBox.hidden = !s.edges; edgesOff.hidden = s.edges; }),
      toggleRow(t('touch.pressureWidth'), s, 'pressureWidth'));

    const edgesOff = h('p', { hidden: s.edges, text: t('touch.edgesOff') });
    const edgeBox = h('div.stack.tight', { hidden: !s.edges },
      h('p', { style: { margin: '0', fontSize: '13px', color: 'var(--fg-muted)' }, text: t('touch.edgesIntro') }),
      h('div.row', {}, zoneChip, zoneMissing),
      field(t('touch.band'), bandSel, t('touch.bandHint')),
      h('p.touch-warn', { text: t('touch.fullscreenWarn') }));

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
    function slotOf(id) {
      if (slots.has(id)) return slots.get(id);
      const used = new Set(slots.values());
      let free = 0;
      while (free < HUES.length && used.has(free)) free += 1;
      const slot = free < HUES.length ? free : slots.size % HUES.length;
      slots.set(id, slot);
      return slot;
    }

    /** Where the pointer is, in the surface's own coordinates. */
    function local(snap) {
      const rect = surface.getBoundingClientRect();
      if (snap.x === null || snap.y === null) return null;
      return { x: snap.x - rect.left, y: snap.y - rect.top };
    }

    function onDown(ev) {
      if (support) return;
      // The browser's own gestures stop here, and only here: without this the
      // first downward swipe pulls the page to refresh.
      ev.preventDefault();
      const snap = readPointer(ev);
      if (snap.id === null) return;
      if (contacts.size >= MAX_CONTACTS && !contacts.has(snap.id)) return;
      try { surface.setPointerCapture(ev.pointerId); } catch { /* the pointer is gone already */ }
      const at = local(snap);
      contacts.set(snap.id, {
        snap, slot: slotOf(snap.id), trail: at ? [at] : [],
        eraser: isEraser(snap, ev.button), at,
      });
      typesSeen.add(snap.type);
      if (isEraser(snap, ev.button)) eraserSeen = true;
      if (snap.type === 'pen') lastPen = snap;
      hint.hidden = true;
      track(snap, at);
      counts = tally(counts, contacts.size);
      refresh();
    }

    function onMove(ev) {
      if (support) return;
      const snap = readPointer(ev);
      if (snap.id === null) return;
      const at = local(snap);
      const live = contacts.get(snap.id);
      if (live) {
        ev.preventDefault();
        live.snap = snap;
        live.at = at;
        live.eraser = live.eraser || isEraser(snap, ev.button);
        if (at) live.trail = pushBounded(live.trail, at, TRAIL_POINTS);
        if (snap.type === 'pen') lastPen = snap;
        track(snap, at);
      } else if (snap.type === 'pen' || snap.type === 'mouse') {
        // No contact: this is a hover, which is exactly what the pen panel
        // wants to report when the digitiser transmits it.
        hover = snap;
        if (snap.type === 'pen') lastPen = snap;
      }
      // A move can fire 240 times a second on a good digitiser, and the
      // readouts rebuild a list of chips: they are refreshed from the frame
      // loop instead, four times a second. A figure that changes 240 times a
      // second is a figure nobody can read anyway.
      dirty = true;
    }

    function track(snap, at) {
      if (snap.down && snap.pressure !== null) {
        pressures = pushBounded(pressures, snap.pressure, PRESSURE_POINTS);
        curve = pushBounded(curve, { p: snap.pressure, type: snap.type }, PRESSURE_POINTS);
      }
      if (at && s.edges) {
        const zone = zoneAt(at.x, at.y, box, s.band);
        if (zone) covered.add(zone);
      }
    }

    function release(ev, cancelled) {
      const id = readPointer(ev).id;
      if (id === null) return;
      if (!contacts.has(id)) { if (hover && hover.id === id) hover = null; return; }
      contacts.delete(id);
      slots.delete(id);
      try { surface.releasePointerCapture(ev.pointerId); } catch { /* never captured */ }
      if (cancelled) cancels += 1;
      counts = tally(counts, contacts.size);
      refresh();
    }

    const onUp = (ev) => release(ev, false);
    const onCancel = (ev) => release(ev, true);
    const onOut = (ev) => { const id = readPointer(ev).id; if (hover && hover.id === id) { hover = null; refresh(); } };
    const onOver = (ev) => {
      const snap = readPointer(ev);
      if (!snap.down && (snap.type === 'pen' || snap.type === 'mouse')) hover = snap;
      if (snap.type === 'pen') lastPen = snap;
      refresh();
    };

    surface.addEventListener('pointerdown', onDown);
    surface.addEventListener('pointermove', onMove);
    surface.addEventListener('pointerup', onUp);
    surface.addEventListener('pointercancel', onCancel);
    surface.addEventListener('pointerover', onOver);
    surface.addEventListener('pointerout', onOut);
    surface.addEventListener('pointerleave', onOut);
    // A context menu on a long press would swallow the fifth second of a
    // held contact, which is precisely when a panel starts dropping it.
    surface.addEventListener('contextmenu', (ev) => ev.preventDefault());

    bandSel.addEventListener('change', () => {
      const n = Number(bandSel.value);
      s.band = EDGE_BANDS.includes(n) ? n : DEFAULTS.band;
      bandSel.value = String(s.band);
      covered = new Set();
      refresh();
    });

    /* -------------------------------- reset ------------------------------ */
    function reset() {
      contacts.clear();
      slots = new Map();
      counts = { live: 0, max: 0 };
      cancels = 0;
      covered = new Set();
      pressures = [];
      curve = [];
      hover = null;
      lastPen = null;
      eraserSeen = false;
      typesSeen = new Set();
      hint.hidden = false;
      refresh();
    }

    /* ------------------------------ readouts ----------------------------- */
    function refresh() {
      dirty = false;
      liveOut.textContent = String(counts.live);
      maxOut.textContent = String(counts.max);
      cancelChip.hidden = cancels === 0;
      cancelChip.textContent = t('touch.cancelled', { n: cancels });
      typesChip.textContent = typesSeen.size
        ? t('touch.typesSeen', { list: [...typesSeen].map(typeLabel).join(', ') })
        : t('touch.typesNone');
      const claimed = device.points;
      if (claimed === null || claimed === 0) {
        claimChip.textContent = t('touch.claimUnknown');
        claimChip.className = 'chip';
      } else {
        claimChip.textContent = t('touch.claim', { n: claimed });
        claimChip.className = counts.max >= claimed ? 'chip ok' : 'chip accent';
      }

      const list = [...contacts.values()];
      detail.replaceChildren(...(list.length
        ? list.map(contactRow)
        : [h('p.touch-empty', { text: t('touch.noContact') })]));

      const prog = zoneProgress(covered, box, s.band);
      zoneChip.textContent = t('touch.zones', { done: prog.done, total: prog.total });
      zoneChip.className = prog.complete ? 'chip ok' : 'chip accent';
      zoneMissing.hidden = prog.complete || prog.missing.length === 0;
      zoneMissing.textContent = t('touch.zonesMissing', { n: prog.missing.length });

      refreshPen();
    }

    const typeLabel = (type) => (['touch', 'pen', 'mouse'].includes(type) ? t(`touch.type.${type}`) : t('touch.type.other', { name: type }));

    function contactRow(c) {
      const { snap } = c;
      const el = contactEllipse(snap);
      const chips = [
        h('span.chip.accent', { text: typeLabel(snap.type) }),
        h('span.chip', { text: t('touch.pointerId', { n: snap.id }) }),
      ];
      if (snap.isPrimary) chips.push(h('span.chip', { text: t('touch.primary') }));
      const pct = pressurePercent(snap.pressure);
      chips.push(h('span.chip', { text: pct === null ? t('touch.pressureNone') : t('touch.pressurePct', { n: pct }) }));
      if (el.known) {
        chips.push(h('span.chip', {
          text: t('touch.radius', { x: el.radiusX.toFixed(1), y: el.radiusY.toFixed(1) }),
        }));
        chips.push(h('span.chip', { class: el.kind === 'palm' ? 'warn' : '', text: t(`touch.kind.${el.kind}`) }));
        if (el.rotation !== null) chips.push(h('span.chip', { text: t('touch.rotation', { n: formatDeg(el.rotation) }) }));
      } else {
        chips.push(h('span.chip', { text: t('touch.radiusNone') }));
      }
      if (snap.tiltX !== null || snap.tiltY !== null) {
        chips.push(h('span.chip', { text: t('touch.tilt', { x: formatDeg(snap.tiltX), y: formatDeg(snap.tiltY) }) }));
      }
      const buttons = buttonList(snap.buttons).filter((b) => b !== 'contact');
      for (const b of buttons) chips.push(h('span.chip.warn', { text: t(`touch.button.${b}`) }));
      if (c.eraser) chips.push(h('span.chip.danger', { text: t('touch.eraser') }));
      const dot = h('span.touch-swatch', { style: { background: `hsl(${HUES[c.slot]} 78% 52%)` } });
      return h('div.row.touch-row', {}, dot, ...chips);
    }

    /** The bar and the curve are painted on every frame — a pressure curve
        that updates four times a second is not a curve in real time. The
        chips beside them are not: they are text, and text has to be read. */
    function paintPressure() {
      const pct = lastPen ? pressurePercent(lastPen.pressure) : null;
      pressureBar.style.width = `${pct === null ? 0 : pct}%`;
      pressureMeter.setAttribute('aria-valuenow', String(pct === null ? 0 : pct));
      drawCurve();
    }

    function refreshPen() {
      const snap = lastPen;
      const pct = snap ? pressurePercent(snap.pressure) : null;
      paintPressure();

      const v = pressureVerdict(pressures);
      penVerdict.textContent = t(`touch.press.${v.verdict}`);
      penVerdict.className = `chip ${v.verdict === 'varying' ? 'ok' : (v.verdict === 'unknown' ? '' : 'warn')}`;

      const chips = [];
      if (!snap) {
        chips.push(h('span.chip', { text: t('touch.penNone') }));
      } else {
        chips.push(h('span.chip.accent', { text: typeLabel(snap.type) }));
        chips.push(h('span.chip', { text: pct === null ? t('touch.pressureNone') : t('touch.pressurePct', { n: pct }) }));
        const bearing = tiltBearing(snap.tiltX, snap.tiltY);
        chips.push(h('span.chip', {
          text: snap.tiltX === null && snap.tiltY === null
            ? t('touch.tiltNone')
            : t('touch.tilt', { x: formatDeg(snap.tiltX), y: formatDeg(snap.tiltY) }),
        }));
        if (bearing && !bearing.upright) {
          chips.push(h('span.chip', { text: t('touch.lean', { n: bearing.degrees, a: bearing.angle }) }));
        }
        chips.push(h('span.chip', {
          text: snap.twist === null ? t('touch.twistNone') : t('touch.twist', { n: formatDeg(snap.twist) }),
        }));
        const buttons = buttonList(snap.buttons).filter((b) => b !== 'contact');
        for (const b of buttons) chips.push(h('span.chip.warn', { text: t(`touch.button.${b}`) }));
        if (eraserSeen) chips.push(h('span.chip.danger', { text: t('touch.eraserSeen') }));
      }
      penState.replaceChildren(...chips);

      if (!hover) {
        hoverChip.textContent = t('touch.hoverNone');
        hoverChip.className = 'chip';
      } else {
        hoverChip.textContent = hover.distance === null
          ? t('touch.hover', { type: typeLabel(hover.type) })
          : t('touch.hoverDistance', { type: typeLabel(hover.type), n: hover.distance.toFixed(1) });
        hoverChip.className = 'chip ok';
      }
    }

    /* ------------------------------ drawing ------------------------------ */
    const styleOf = (name, fallback) => {
      const v = getComputedStyle(surface).getPropertyValue(name).trim();
      return v || fallback;
    };

    function draw() {
      if (!mounted) return;
      raf = requestAnimationFrame(draw);
      const at = (globalThis.performance?.now ? performance.now() : Date.now());
      if (dirty && at - refreshedAt >= 250) { refreshedAt = at; dirty = false; refresh(); }
      const g = canvas.getContext('2d');
      if (!g || box.width === 0) return;
      g.clearRect(0, 0, box.width, box.height);

      if (s.edges) drawZones(g);
      // The verdict is read once per frame, not once per contact: it walks
      // the whole sample buffer, and ten fingers would walk it ten times.
      const live = s.pressureWidth && pressureVerdict(pressures).verdict === 'varying';
      for (const c of contacts.values()) {
        if (s.trails) drawTrail(g, c, live);
      }
      for (const c of contacts.values()) drawContact(g, c);
      if (hover) drawHover(g);
      paintPressure();
    }

    function drawZones(g) {
      const zones = edgeZones(box, s.band);
      const line = styleOf('--border-soft', '#8884');
      for (const z of zones) {
        const hit = covered.has(z.id);
        g.fillStyle = hit ? 'hsl(140 62% 45% / .30)' : 'hsl(210 8% 55% / .12)';
        g.fillRect(z.x, z.y, z.w, z.h);
        g.strokeStyle = line;
        g.lineWidth = 1;
        g.strokeRect(z.x + 0.5, z.y + 0.5, Math.max(0, z.w - 1), Math.max(0, z.h - 1));
      }
    }

    function drawTrail(g, c, live) {
      if (c.trail.length < 2) return;
      const hue = HUES[c.slot];
      g.strokeStyle = `hsl(${hue} 78% 52% / .75)`;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      // With a real pressure reading the stroke thickens under the hand,
      // which is the fastest way to read the curve; with a flat one it keeps
      // an even width rather than faking a taper.
      g.lineWidth = strokeWidth(c.snap.pressure, { live });
      g.beginPath();
      g.moveTo(c.trail[0].x, c.trail[0].y);
      for (let i = 1; i < c.trail.length; i += 1) g.lineTo(c.trail[i].x, c.trail[i].y);
      g.stroke();
    }

    function drawContact(g, c) {
      if (!c.at) return;
      const hue = HUES[c.slot];
      const el = contactEllipse(c.snap);
      const rx = el.known ? Math.max(10, el.radiusX) : 22;
      const ry = el.known ? Math.max(10, el.radiusY) : 22;
      const rot = ((el.rotation ?? 0) * Math.PI) / 180;

      g.save();
      g.translate(c.at.x, c.at.y);
      g.rotate(rot);
      g.fillStyle = `hsl(${hue} 78% 52% / .22)`;
      g.strokeStyle = `hsl(${hue} 78% 52%)`;
      g.lineWidth = 2;
      g.beginPath();
      g.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.restore();

      // The crosshair marks the reported point, which is not the centre of
      // the ellipse on every digitiser.
      g.strokeStyle = `hsl(${hue} 78% 52%)`;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(c.at.x - 9, c.at.y); g.lineTo(c.at.x + 9, c.at.y);
      g.moveTo(c.at.x, c.at.y - 9); g.lineTo(c.at.x, c.at.y + 9);
      g.stroke();

      if (!s.labels) return;
      g.fillStyle = `hsl(${hue} 78% 42%)`;
      g.font = '600 13px system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(c.slot + 1), c.at.x, c.at.y - ry - 12);
      g.font = '11px system-ui, sans-serif';
      g.fillText(typeLabel(c.snap.type), c.at.x, c.at.y + ry + 12);
    }

    function drawHover(g) {
      const at = local(hover);
      if (!at) return;
      g.strokeStyle = styleOf('--accent', '#59f');
      g.setLineDash([4, 4]);
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(at.x, at.y, 16, 0, Math.PI * 2);
      g.stroke();
      g.setLineDash([]);
    }

    function drawCurve() {
      const g = pressureCanvas.getContext('2d');
      if (!g) return;
      const { width, height } = pressureCanvas;
      g.clearRect(0, 0, width, height);
      g.strokeStyle = styleOf('--border-soft', '#8884');
      g.lineWidth = 1;
      for (const frac of [0.25, 0.5, 0.75]) {
        g.beginPath();
        g.moveTo(0, height * frac);
        g.lineTo(width, height * frac);
        g.stroke();
      }
      if (curve.length < 2) return;
      const step = width / (PRESSURE_POINTS - 1);
      const first = PRESSURE_POINTS - curve.length;
      g.strokeStyle = styleOf('--accent', '#59f');
      g.lineWidth = 2;
      g.lineJoin = 'round';
      g.beginPath();
      for (let i = 0; i < curve.length; i += 1) {
        const x = (first + i) * step;
        const y = height - curve[i].p * height;
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
    }

    /* ----------------------------- fullscreen ---------------------------- */
    function toggleFullscreen() {
      const doc = globalThis.document;
      if (doc.fullscreenElement === surface) { doc.exitFullscreen?.(); return; }
      if (!surface.requestFullscreen) { toast(t('touch.errNoFullscreen'), 'err'); return; }
      Promise.resolve(surface.requestFullscreen()).catch(() => toast(t('touch.errNoFullscreen'), 'err'));
    }

    const onFsChange = () => {
      const on = document.fullscreenElement === surface;
      surface.dataset.fs = on ? '1' : '';
      fsBtn.textContent = on ? t('touch.fullscreenExit') : t('touch.fullscreen');
      // The surface changes size the moment it fills the screen, and the edge
      // cells are computed from that size: recomputing them keeps the target
      // honest, at the cost of forgetting what was covered at the old size.
      resize();
      covered = new Set();
      refresh();
    };
    document.addEventListener('fullscreenchange', onFsChange);

    /* ------------------------------- unmount ----------------------------- */
    root.addEventListener('sak:unmount', () => {
      mounted = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      observer?.disconnect();
      document.removeEventListener('fullscreenchange', onFsChange);
      contacts.clear();
      if (document.fullscreenElement === surface) document.exitFullscreen?.();
    });

    /* ------------------------------- layout ------------------------------ */
    const status = h('div.row.touch-facts');
    const chips = [];
    if (support) {
      chips.push(h('span.chip.danger', { text: t(support) }));
    } else if (device.kind === 'none') {
      chips.push(h('span.chip.warn', { text: t('touch.noTouchScreen') }));
    } else if (device.kind === 'touch') {
      chips.push(h('span.chip.ok', { text: t('touch.touchScreen', { n: device.points }) }));
    } else {
      chips.push(h('span.chip', { text: t('touch.claimUnknown') }));
    }
    status.replaceChildren(...chips);

    const wb = workbench({
      id: 'touch-test',
      sections: [
        { id: 'contacts', label: t('touch.secContacts'), icon: 'hand', body: [h('div.wb-group-title', { text: t('touch.countTitle') }), 
          h('div.row.touch-counters', {},
            h('div.stack.tight', {}, liveOut, h('span.touch-label', { text: t('touch.live') })),
            h('div.stack.tight', {}, maxOut, h('span.touch-label', { text: t('touch.max') }))),
          h('div.row.touch-facts', {}, claimChip, typesChip, cancelChip),
          h('p', { text: t('touch.maxHint') }),
          wbGroup(t('touch.contactsTitle'), detail)] },
        { id: 'pen', label: t('touch.secPen'), icon: 'pen', body: [h('div.wb-group-title', { text: t('touch.penTitle') }), 
          h('div.row', {}, penVerdict, hoverChip),
          pressureMeter,
          pressureCanvas,
          penState,
          h('p', { text: t('touch.penNote') })] },
        { id: 'edges', label: t('touch.secEdges'), icon: 'fit', body: [h('div.wb-group-title', { text: t('touch.edgesTitle') }), 
          edgeBox,
          edgesOff] },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [h('div.wb-group-title', { text: t('touch.optionsTitle') }), rows] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('touch.intro') }),
          h('p', { text: t('touch.note') })] },
      ],
      railWidth: 340,
      actions: [resetBtn, fsBtn],
      stage: support ? h('p.touch-warn', { text: t(support) }) : surface,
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
