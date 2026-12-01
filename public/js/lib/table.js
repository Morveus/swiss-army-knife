/* The "on the table" groundwork, shared by the whole Board games family.

   The situation of use is what makes this family different from the rest of
   the application: the device is lying flat in the middle of several people,
   nobody has a keyboard, and the screen is read from an arm's length away. A
   tool of this family that goes dark in the middle of a hand, or whose figures
   need leaning over, is a failed tool even when its arithmetic is exact.

   Everything the fourteen tools share therefore lives here rather than being
   copied fourteen times: the screen lock, the giant readout, the touch
   primitives, and the synthesised sounds. This module touches the browser (it
   is the point of it), so unlike `lib/dice.js` or `lib/prng.js` it is not a
   pure module and carries no test of its own beyond the tools that use it. */

import { h } from '../ui.js';

/* ------------------------------- Wake lock ------------------------------- */

/**
 * Keeps the screen awake for as long as the tool is mounted.
 *
 * Three things make this less trivial than the one call it looks like:
 *
 * - the API does not exist everywhere (no Firefox on Android for a long time,
 *   no browser at all over plain http). Its absence degrades in silence: no
 *   throw, no error banner, no console line. A game is played all the same,
 *   the screen just dims.
 * - the lock is dropped by the browser whenever the tab is hidden, and it is
 *   *not* given back on return. Without the `visibilitychange` handler the
 *   lock silently stops working the first time someone answers a message.
 * - the release must happen on unmount, otherwise leaving the tool for another
 *   one keeps the phone burning.
 *
 * Returns a release function; it is also wired to `sak:unmount` when a root is
 * given, which is what every tool of the family does.
 */
export function keepAwake(root = null) {
  let sentinel = null;
  let live = true;

  const acquire = async () => {
    if (!live || sentinel) return;
    if (!globalThis.navigator?.wakeLock?.request) return;
    try {
      sentinel = await globalThis.navigator.wakeLock.request('screen');
      sentinel.addEventListener?.('release', () => { sentinel = null; });
    } catch {
      /* Refused (no user gesture yet, battery saver, insecure context): the
         tool works exactly the same, so there is nothing to report. */
      sentinel = null;
    }
  };

  const onVisible = () => { if (document.visibilityState === 'visible') acquire(); };
  /* Guarded rather than assumed: the same module is loaded by the tests under
     Node, where `document` is a handful of nodes and nothing else. */
  document.addEventListener?.('visibilitychange', onVisible);
  acquire();

  const release = () => {
    live = false;
    document.removeEventListener?.('visibilitychange', onVisible);
    try { sentinel?.release?.(); } catch { /* already gone */ }
    sentinel = null;
  };
  root?.addEventListener?.('sak:unmount', release);
  return release;
}

/* -------------------------------- Sounds --------------------------------- */

/* Not one audio file in the whole family: the application ships nothing it
   downloads, and a beep is three lines of Web Audio. The context is created on
   the first sound, never on mount — browsers refuse one made outside a user
   gesture, and a tool that asks for audio it never plays is rude. */
let audio = null;

function context() {
  if (audio) {
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    return audio;
  }
  const Ctor = typeof window === 'undefined' ? null : (window.AudioContext || window.webkitAudioContext);
  if (!Ctor) return null;
  try { audio = new Ctor(); } catch { audio = null; }
  return audio;
}

/**
 * One note.
 *
 * The envelope matters more than it looks: a square wave switched on and off
 * abruptly clicks, and around a table a click reads as a fault. The short
 * ramps at both ends cost nothing and remove it.
 */
export function tone({ freq = 660, ms = 140, type = 'sine', gain = 0.18, delay = 0 } = {}) {
  const ctx = context();
  if (!ctx) return;
  const at = ctx.currentTime + Math.max(0, delay) / 1000;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.min(Math.max(freq, 40), 12000), at);
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.exponentialRampToValueAtTime(Math.min(Math.max(gain, 0.001), 0.6), at + 0.012);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + Math.max(0.03, ms / 1000));
  osc.connect(amp).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + Math.max(0.05, ms / 1000) + 0.02);
}

/** A sequence of notes, each `[frequency, duration, gap]`. */
export function melody(notes, { type = 'sine', gain = 0.18 } = {}) {
  let at = 0;
  for (const [freq, ms = 140, gap = 20] of notes) {
    tone({ freq, ms, type, gain, delay: at });
    at += ms + gap;
  }
}

/** The four sounds the family uses, named by what they mean. */
export const SOUNDS = {
  tick: () => tone({ freq: 880, ms: 40, type: 'square', gain: 0.08 }),
  warn: () => melody([[660, 90], [660, 90]], { type: 'triangle' }),
  end: () => melody([[880, 120], [660, 120], [440, 260]], { type: 'triangle' }),
  win: () => melody([[523, 110], [659, 110], [784, 240]], { type: 'sine', gain: 0.22 }),
};

/** Eight distinguishable buzzer voices, so each zone sounds like itself. */
export const VOICES = [392, 523, 659, 784, 880, 330, 466, 587];

/* ------------------------------- Vibration -------------------------------- */

/** Vibrates when the device can. Missing support is not an error. */
export function buzz(pattern = 40) {
  try { globalThis.navigator?.vibrate?.(pattern); } catch { /* refused: nothing to say */ }
}

/* ------------------------------ Big readout ------------------------------- */

/**
 * The giant figure.
 *
 * Sized in `clamp()` against the width of the window rather than in fixed
 * `rem`: the same score has to be legible on a phone held by one player and on
 * a tablet lying in the middle of six. `min` and `max` are pixels, the middle
 * term is the share of the viewport width.
 */
export function big(text, { min = 32, vw = 14, max = 160, className = '' } = {}) {
  return h(`div.bg-big${className ? `.${className}` : ''}`, {
    text: String(text),
    style: { fontSize: `clamp(${min}px, ${vw}vw, ${max}px)` },
  });
}

/** Updates a node made by `big()` without rebuilding it. */
export function setBig(node, text) { node.textContent = String(text); return node; }

/* ---------------------------- Touch primitives ---------------------------- */

/**
 * A long press, the gesture the family uses whenever revealing something must
 * be deliberate: a secret role, a hidden word, a vote already cast.
 *
 * A button one taps is a button one taps by accident, and a role revealed
 * cannot be un-revealed. Holding is the whole safety mechanism, so the release
 * — including `pointercancel`, and including the pointer leaving the element —
 * hides again immediately.
 *
 * The pointer is captured so that a finger sliding off the button still ends
 * the press on this element rather than silently on another one.
 */
export function holdToReveal(el, { onStart, onEnd, delay = 0 } = {}) {
  let active = null;
  let timer = null;

  const end = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (active === null) return;
    try { el.releasePointerCapture?.(active); } catch { /* already released */ }
    active = null;
    onEnd?.();
  };

  el.addEventListener('pointerdown', (e) => {
    if (active !== null) return;
    active = e.pointerId;
    try { el.setPointerCapture?.(e.pointerId); } catch { /* not captured: still works */ }
    e.preventDefault();
    if (delay > 0) timer = setTimeout(() => { timer = null; onStart?.(); }, delay);
    else onStart?.();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    el.addEventListener(type, end);
  }
  /* A held finger must not select the label under it, nor raise the context
     menu that a long press means on a phone. */
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  return end;
}

/* -------------------------------- Colours --------------------------------- */

/**
 * Ten colours told apart at a glance and at a metre, used for fingers,
 * players, teams and buzzer zones alike. Fixed hues rather than a random walk:
 * the same seat keeps the same colour from one round to the next.
 */
export const COLORS = [
  '#e5484d', '#0090ff', '#30a46c', '#f76b15', '#8e4ec6',
  '#ffc53d', '#00a2c7', '#e93d82', '#46a758', '#7a7a85',
];

export const colorAt = (i) => COLORS[((i % COLORS.length) + COLORS.length) % COLORS.length];

/* --------------------------------- Time ----------------------------------- */

/** `m:ss` under an hour, `h:mm:ss` past it — never a bare pile of seconds. */
export function clockText(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0) / 1000);
  const s = Math.floor(total % 60);
  const m = Math.floor((total / 60) % 60);
  const hrs = Math.floor(total / 3600);
  const two = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** The same, one decimal, for the last ten seconds of a turn. */
export function clockPrecise(ms) {
  const total = Math.max(0, Number(ms) || 0) / 1000;
  return total < 10 ? total.toFixed(1) : clockText(ms);
}

/* ------------------------------ Frame loop -------------------------------- */

/**
 * A `requestAnimationFrame` loop that stops itself on unmount.
 * Every clock, countdown and progress ring of the family runs on this one:
 * forgetting to cancel a loop is the classic way to leave a tab spinning.
 */
export function ticker(root, fn) {
  let raf = 0;
  let live = true;
  /* Absent outside a browser — the tools are mounted under Node by the tests,
     where there is no frame to wait for. A loop that cannot run is a loop that
     never starts, not a crash on mount. */
  if (typeof requestAnimationFrame !== 'function') return () => {};
  const step = () => {
    if (!live) return;
    fn();
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  const stop = () => { live = false; cancelAnimationFrame(raf); };
  root?.addEventListener?.('sak:unmount', stop);
  return stop;
}
