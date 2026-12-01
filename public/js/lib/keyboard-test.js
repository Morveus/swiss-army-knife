/* Pure logic of the keyboard test: the drawn layouts, the reading of a
   `KeyboardEvent`, the policy of what may legitimately be swallowed, and the
   formatting of the log.

   The tool module keeps what only a browser can do: listening for keys,
   lighting a cap up, going full screen. What lives here is what a test can
   pin down, and it is the part where a mistake would be silent.

   Three things are decided here rather than in the interface.

   A layout is a drawing, never an interpretation. `ansi`, `iso`, `jis` and
   `compact` change which caps are shown and where; they change nothing about
   what an event means. A key pressed while another template is displayed is
   still reported in full, it simply has no cap to light up, and the tool says
   so instead of dropping it.

   What may be swallowed is a closed list. `preventDefault()` on Tab, on
   Space, on the arrows and on F1 to F12 is what makes the test usable at all,
   because otherwise the first Tab leaves the page. Everything else goes
   through untouched: Escape always leaves, a combination carrying Meta is
   never intercepted, and the switch that turns the capture on is visible and
   off by default.

   And an event is hostile input. `code`, `key` and the modifier states are
   written by a driver and a browser, not by this application; they end up
   drawn as text and copied into a log, so they are bounded in length and
   stripped of the characters that would make a log line lie: control
   characters, and the bidirectional overrides that reverse what follows. */

/* --------------------------------- Numbers -------------------------------- */

/* `Number(null)` is 0: coercion turns "nothing" into a plausible reading. A
   keyCode is a number or it is nothing. */
const numOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A finite integer inside `[lo, hi]`, or `null`. No coercion. */
export function boundedInt(value, lo, hi) {
  const n = numOf(value);
  if (n === null || !Number.isInteger(n) || n < lo || n > hi) return null;
  return n;
}

/* --------------------------------- Strings -------------------------------- */

/* Control characters, the zero-width family and the bidirectional overrides.
   A `code` is drawn as text, so it cannot inject markup, but U+202E alone is
   enough to make a whole log line read backwards. */
const UNPRINTABLE = /[\0-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;

/** The longest `code` or `key` the tool keeps. The specification's longest
    name is `MediaTrackPrevious`, at eighteen; a driver may invent worse. */
export const MAX_NAME = 32;

/** A `code` or `key` made safe to draw and to copy: no control character, no
    direction override, never longer than `MAX_NAME`. An empty result becomes
    `null`, which the interface reports as "nothing transmitted" rather than
    as an empty string that looks like a missing feature. */
export function safeName(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.replace(UNPRINTABLE, '').slice(0, MAX_NAME);
  return clean === '' ? null : clean;
}

/* -------------------------------- Templates ------------------------------- */

/** The four drawings the tool can show. */
export const LAYOUTS = ['ansi', 'iso', 'jis', 'compact'];

/** How many physical keys each standard template has. The figure is the one
    printed on the box, and it is what makes the drawing checkable. */
export const LAYOUT_KEY_COUNTS = Object.freeze({ ansi: 104, iso: 105, jis: 109 });

/* A cap: `code` is the physical position the browser reports, `glyph` the
   legend printed on it (US legends, because that is what the position means),
   `alt` the shifted legend, `cap` the name of a translated label, and `w` the
   width in key units. An entry with `gap` is a hole in the row, not a key. */
const k = (code, glyph, alt = null, w = 1) => ({ code, glyph, alt, cap: null, w });
const named = (code, cap, w = 1) => ({ code, glyph: null, alt: null, cap, w });
const gap = (w) => ({ gap: true, w });

const fnKeys = () => Array.from({ length: 12 }, (_, i) => k(`F${i + 1}`, `F${i + 1}`));

const FN_ROW = () => {
  const f = fnKeys();
  return [
    named('Escape', 'escape'), gap(0.5),
    ...f.slice(0, 4), gap(0.5),
    ...f.slice(4, 8), gap(0.5),
    ...f.slice(8, 12), gap(0.5),
    named('PrintScreen', 'printscreen'), named('ScrollLock', 'scrolllock'), named('Pause', 'pause'),
  ];
};

const DIGITS = [
  ['Digit1', '1', '!'], ['Digit2', '2', '@'], ['Digit3', '3', '#'], ['Digit4', '4', '$'],
  ['Digit5', '5', '%'], ['Digit6', '6', '^'], ['Digit7', '7', '&'], ['Digit8', '8', '*'],
  ['Digit9', '9', '('], ['Digit0', '0', ')'],
];

const LETTERS_TOP = ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'];
const LETTERS_HOME = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'];
const LETTERS_LOW = ['Z', 'X', 'C', 'V', 'B', 'N', 'M'];

const digitRow = () => DIGITS.map(([code, glyph, alt]) => k(code, glyph, alt));
const topRow = () => LETTERS_TOP.map((c) => k(`Key${c}`, c));
const homeRow = () => LETTERS_HOME.map((c) => k(`Key${c}`, c));
const lowRow = () => LETTERS_LOW.map((c) => k(`Key${c}`, c));
const punctLow = () => [k('Comma', ',', '<'), k('Period', '.', '>'), k('Slash', '/', '?')];

const BOTTOM_ROW = () => [
  named('ControlLeft', 'ctrl', 1.25), named('MetaLeft', 'meta', 1.25), named('AltLeft', 'alt', 1.25),
  named('Space', 'space', 6.25),
  named('AltRight', 'alt', 1.25), named('MetaRight', 'meta', 1.25),
  named('ContextMenu', 'menu', 1.25), named('ControlRight', 'ctrl', 1.25),
];

/* The main block, per template. The differences between ANSI, ISO and JIS are
   exactly the three that matter in practice: where the backslash sits, whether
   there is an extra key next to the left shift, and the Japanese keys around
   the space bar. */
const MAIN = {
  ansi: () => [
    [k('Backquote', '`', '~'), ...digitRow(), k('Minus', '-', '_'), k('Equal', '=', '+'), named('Backspace', 'backspace', 2)],
    [named('Tab', 'tab', 1.5), ...topRow(), k('BracketLeft', '[', '{'), k('BracketRight', ']', '}'), k('Backslash', '\\', '|', 1.5)],
    [named('CapsLock', 'caps', 1.75), ...homeRow(), k('Semicolon', ';', ':'), k('Quote', "'", '"'), named('Enter', 'enter', 2.25)],
    [named('ShiftLeft', 'shift', 2.25), ...lowRow(), ...punctLow(), named('ShiftRight', 'shift', 2.75)],
    BOTTOM_ROW(),
  ],
  iso: () => [
    [k('Backquote', '`', '~'), ...digitRow(), k('Minus', '-', '_'), k('Equal', '=', '+'), named('Backspace', 'backspace', 2)],
    [named('Tab', 'tab', 1.5), ...topRow(), k('BracketLeft', '[', '{'), k('BracketRight', ']', '}')],
    [named('CapsLock', 'caps', 1.75), ...homeRow(), k('Semicolon', ';', ':'), k('Quote', "'", '"'), k('Backslash', '\\', '|'), named('Enter', 'enter', 1.25)],
    [named('ShiftLeft', 'shift', 1.25), k('IntlBackslash', '\\', '|'), ...lowRow(), ...punctLow(), named('ShiftRight', 'shift', 2.75)],
    BOTTOM_ROW(),
  ],
  jis: () => [
    [named('Backquote', 'hankaku'), ...digitRow(), k('Minus', '-', '='), k('Equal', '^', '~'), k('IntlYen', '¥', '|'), named('Backspace', 'backspace', 1.5)],
    [named('Tab', 'tab', 1.5), ...topRow(), k('BracketLeft', '@', '`'), k('BracketRight', '[', '{')],
    [named('CapsLock', 'caps', 1.75), ...homeRow(), k('Semicolon', ';', '+'), k('Quote', ':', '*'), k('Backslash', ']', '}'), named('Enter', 'enter', 1.25)],
    [named('ShiftLeft', 'shift', 2.25), ...lowRow(), ...punctLow(), k('IntlRo', '\\', '_'), named('ShiftRight', 'shift', 1.75)],
    [named('ControlLeft', 'ctrl', 1.25), named('MetaLeft', 'meta'), named('AltLeft', 'alt'), named('NonConvert', 'nonconvert'),
      named('Space', 'space', 3),
      named('Convert', 'convert'), named('KanaMode', 'kana'), named('AltRight', 'alt'), named('MetaRight', 'meta'),
      named('ContextMenu', 'menu'), named('ControlRight', 'ctrl', 1.25)],
  ],
  compact: () => [
    [k('Backquote', '`', '~'), ...digitRow(), k('Minus', '-', '_'), k('Equal', '=', '+'), named('Backspace', 'backspace', 2)],
    [named('Tab', 'tab', 1.5), ...topRow(), k('BracketLeft', '[', '{'), k('BracketRight', ']', '}'), k('Backslash', '\\', '|', 1.5)],
    [named('CapsLock', 'caps', 1.75), ...homeRow(), k('Semicolon', ';', ':'), k('Quote', "'", '"'), named('Enter', 'enter', 2.25)],
    [named('ShiftLeft', 'shift', 2.25), ...lowRow(), ...punctLow(), named('ShiftRight', 'shift', 1.75), k('ArrowUp', '↑')],
    [named('ControlLeft', 'ctrl', 1.25), named('MetaLeft', 'meta', 1.25), named('AltLeft', 'alt', 1.25),
      named('Space', 'space', 6),
      named('AltRight', 'alt'), named('ControlRight', 'ctrl'),
      k('ArrowLeft', '←'), k('ArrowDown', '↓'), k('ArrowRight', '→')],
  ],
};

const NAV_ROWS = () => [
  [named('Insert', 'insert'), named('Home', 'home'), named('PageUp', 'pageup')],
  [named('Delete', 'delete'), named('End', 'end'), named('PageDown', 'pagedown')],
  [gap(3)],
  [gap(1), k('ArrowUp', '↑'), gap(1)],
  [k('ArrowLeft', '←'), k('ArrowDown', '↓'), k('ArrowRight', '→')],
];

const PAD_ROWS = () => [
  [named('NumLock', 'numlock'), k('NumpadDivide', '/'), k('NumpadMultiply', '*'), k('NumpadSubtract', '-')],
  [k('Numpad7', '7'), k('Numpad8', '8'), k('Numpad9', '9'), k('NumpadAdd', '+')],
  [k('Numpad4', '4'), k('Numpad5', '5'), k('Numpad6', '6')],
  [k('Numpad1', '1'), k('Numpad2', '2'), k('Numpad3', '3'), named('NumpadEnter', 'enter')],
  [k('Numpad0', '0', null, 2), k('NumpadDecimal', '.')],
];

/** A template, as blocks of rows of caps. `compact` has neither the
    navigation island nor the numeric pad: that is what makes it compact, and
    pretending otherwise would invite the user to hunt for a key their laptop
    does not have. */
export function layoutBlocks(layout) {
  const id = LAYOUTS.includes(layout) ? layout : 'ansi';
  if (id === 'compact') {
    return [
      { id: 'fn', rows: [[named('Escape', 'escape'), gap(0.5), ...fnKeys(), gap(0.5), named('Delete', 'delete')]] },
      { id: 'main', rows: MAIN.compact() },
    ];
  }
  return [
    { id: 'fn', rows: [FN_ROW()] },
    { id: 'main', rows: MAIN[id]() },
    { id: 'nav', rows: NAV_ROWS() },
    { id: 'pad', rows: PAD_ROWS() },
  ];
}

/** Every `code` a template draws, in reading order. */
export function layoutCodes(layout) {
  const out = [];
  for (const block of layoutBlocks(layout)) {
    for (const row of block.rows) for (const cap of row) if (!cap.gap) out.push(cap.code);
  }
  return out;
}

/** How many keys a template draws. */
export const layoutSize = (layout) => layoutCodes(layout).length;

/** Is this position drawn by the template on screen? A key that is not is
    still reported: it simply has no cap to light. */
export const hasCode = (layout, code) => layoutCodes(layout).includes(code);

/* ------------------------------- Modifiers -------------------------------- */

/** The four modifiers every event carries, plus the three locks that are only
    knowable through `getModifierState`. */
export const MODIFIERS = ['Control', 'Shift', 'Alt', 'Meta'];
export const LOCKS = ['CapsLock', 'NumLock', 'ScrollLock'];

/** The state of a lock: `true`, `false`, or `null` when the browser does not
    answer for it. `null` is not `false`: a keyboard without a numeric pad and
    a browser that keeps quiet are two different things. */
export function lockState(ev, name) {
  if (!ev || typeof ev.getModifierState !== 'function') return null;
  try {
    const v = ev.getModifierState(name);
    return typeof v === 'boolean' ? v : null;
  } catch { return null; }
}

/* --------------------------------- Events --------------------------------- */

/** The location values `KeyboardEvent` defines. */
export const LOCATIONS = ['standard', 'left', 'right', 'numpad'];

export const locationName = (n) => LOCATIONS[boundedInt(n, 0, 3) ?? 0];

/**
 * A `KeyboardEvent` reduced to what the tool shows, with every field bounded.
 * `at` is the timestamp in milliseconds, taken from the event when it carries
 * one: `timeStamp` is the moment the browser saw the key, which is what makes
 * the repeat delay measurable at all.
 */
export function readKey(ev, now = 0) {
  const at = numOf(ev?.timeStamp);
  return {
    type: ev?.type === 'keyup' ? 'keyup' : 'keydown',
    code: safeName(ev?.code),
    key: safeName(ev?.key),
    keyCode: boundedInt(ev?.keyCode, 0, 65535),
    location: locationName(ev?.location),
    repeat: ev?.repeat === true,
    ctrl: ev?.ctrlKey === true,
    shift: ev?.shiftKey === true,
    alt: ev?.altKey === true,
    meta: ev?.metaKey === true,
    caps: lockState(ev, 'CapsLock'),
    num: lockState(ev, 'NumLock'),
    scroll: lockState(ev, 'ScrollLock'),
    at: at === null ? (numOf(now) ?? 0) : at,
  };
}

/** The modifiers held down, in a stable order. */
export function heldModifiers(snap) {
  const held = [];
  if (snap?.ctrl) held.push('Control');
  if (snap?.shift) held.push('Shift');
  if (snap?.alt) held.push('Alt');
  if (snap?.meta) held.push('Meta');
  return held;
}

/** How `event.key` is worth showing. A space is a character like any other
    and would be invisible; `Dead` is the whole point of the accent story; an
    empty key is what a browser sends when it has nothing to say. */
export function keyShape(key) {
  if (typeof key !== 'string' || key === '') return 'none';
  if (key === ' ') return 'space';
  if (key === 'Dead') return 'dead';
  if (key === 'Unidentified') return 'unidentified';
  return [...key].length === 1 ? 'char' : 'named';
}

/** Is this the moment a dead key was pressed? The `keydown` of a circumflex
    in AZERTY produces no character at all, and saying so is the point. */
export const isDeadKey = (snap) => keyShape(snap?.key) === 'dead';

/* ------------------------------- The capture ------------------------------ */

/** The positions the tool may legitimately swallow. Tab and the arrows move
    the focus, Space scrolls, and the function keys are the ones a browser
    hands over. Nothing else is on this list, and Escape never will be: it has
    to stay the way out. */
export const PREVENTABLE = Object.freeze([
  'Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
]);

/**
 * May this event be swallowed? Only with the capture switched on, only for a
 * position on the list above, and never when Meta is held: a combination
 * carrying the system key belongs to the system, and taking it would mean
 * intercepting a window switch in order to draw a cap.
 */
export function shouldPrevent(snap, capture) {
  if (capture !== true || !snap || typeof snap.code !== 'string') return false;
  if (snap.meta === true) return false;
  return PREVENTABLE.includes(snap.code);
}

/* The elements for which Space, Enter and the arrows are how the keyboard
   works at all: a button is activated with Space, a list is walked with the
   arrows. Swallowing a key over one of them would be exactly the loss of
   accessibility the capture is not allowed to cause. */
const INTERACTIVE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'OPTION', 'SUMMARY']);

/** Is the event aimed at a control that needs the key itself? */
export function onControl(target) {
  const tag = typeof target?.tagName === 'string' ? target.tagName.toUpperCase() : '';
  return INTERACTIVE_TAGS.has(tag) || target?.isContentEditable === true;
}

/* The combinations that never reach a page, with what recovers them. `lock`
   marks the ones the Keyboard Lock interface gets back once the page is full
   screen; the others belong to the system and stay out of reach whatever the
   page does. Each entry carries its literal combination, which reads the same
   in every language, and a scope the interface translates. */
export const SHORTCUTS = Object.freeze([
  { id: 'ctrlAltDel', combo: 'Ctrl + Alt + Del', scope: 'os', lock: false },
  { id: 'altTab', combo: 'Alt + Tab', scope: 'os', lock: false },
  { id: 'metaTab', combo: 'Meta + Tab', scope: 'os', lock: false },
  { id: 'meta', combo: 'Meta', scope: 'os', lock: false },
  { id: 'metaSpace', combo: 'Meta + Space', scope: 'os', lock: false },
  { id: 'printScreen', combo: 'PrintScreen', scope: 'os', lock: false },
  { id: 'f12', combo: 'F12', scope: 'browser', lock: false },
  { id: 'ctrlShiftI', combo: 'Ctrl + Shift + I', scope: 'browser', lock: false },
  { id: 'ctrlW', combo: 'Ctrl + W', scope: 'browser', lock: true },
  { id: 'ctrlT', combo: 'Ctrl + T', scope: 'browser', lock: true },
  { id: 'ctrlN', combo: 'Ctrl + N', scope: 'browser', lock: true },
  { id: 'ctrlShiftT', combo: 'Ctrl + Shift + T', scope: 'browser', lock: true },
  { id: 'ctrlTab', combo: 'Ctrl + Tab', scope: 'browser', lock: true },
  { id: 'f11', combo: 'F11', scope: 'browser', lock: true },
]);

/** What a full screen with a keyboard lock gets back (`true`), and what stays
    out of reach whatever the page does (`false`). */
export const recoverable = (locked) => SHORTCUTS.filter((s) => s.lock === (locked === true));

/* --------------------------------- Counts --------------------------------- */

/** The live count and the highest reached. The maximum never goes down: it is
    the figure that answers the rollover question, and a counter that forgets
    it answers nothing. */
export function tally(counts, live) {
  const now = boundedInt(live, 0, 512) ?? 0;
  const max = boundedInt(counts?.max, 0, 512) ?? 0;
  return { live: now, max: Math.max(max, now) };
}

/* ---------------------------------- Time ---------------------------------- */

/** `m:ss.mmm` from a duration in milliseconds. The millisecond is not
    decoration: the initial delay before the automatic repeat is a few hundred
    of them, and the whole point is to see it. */
export function formatStamp(ms) {
  const n = Math.max(0, Math.round(numOf(ms) ?? 0));
  const minutes = Math.floor(n / 60000);
  const seconds = Math.floor((n % 60000) / 1000);
  const millis = n % 1000;
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

/* ---------------------------------- Log ----------------------------------- */

/** How many lines the log keeps. Long enough to hold a sweep of the whole
    board, short enough that the copy stays a copy and not a download. */
export const LOG_MAX = 500;

/** A bounded log: the newest line last, the oldest dropped. */
export function pushLog(list, entry, max = LOG_MAX) {
  const limit = boundedInt(max, 1, 100000) ?? LOG_MAX;
  const out = Array.isArray(list) ? list.slice(-(limit - 1)) : [];
  out.push(entry);
  return out;
}

const SHOW = (v) => (v === null || v === undefined ? '-' : String(v));

/**
 * One line of the log, safe to paste anywhere. Both `code` and `key` appear,
 * in that order, because that is the distinction the tool exists to make
 * visible.
 */
export function logLine(entry) {
  const parts = [
    formatStamp(entry?.elapsed),
    entry?.type === 'keyup' ? 'up' : (entry?.type === 'keydown' ? 'down' : safeName(entry?.type) ?? '?'),
    `code=${SHOW(entry?.code)}`,
    `key=${entry?.key === ' ' ? 'Space' : SHOW(entry?.key)}`,
    `keyCode=${SHOW(entry?.keyCode)}`,
    `location=${SHOW(entry?.location)}`,
  ];
  if (entry?.repeat === true) parts.push('repeat');
  const mods = heldModifiers(entry);
  if (mods.length) parts.push(`mods=${mods.join('+')}`);
  return parts.join(' ');
}

/** The whole log as text, one line each, ready for the clipboard. */
export const logText = (list) => (Array.isArray(list) ? list.map(logLine).join('\n') : '');

/* ------------------------------- Preferences ------------------------------ */

export const DEFAULTS = Object.freeze({
  layout: 'ansi',
  capture: false,
  logging: true,
  showKeys: true,
  // `false` until a template has been decided once, either by the guess below
  // or by the user. Without it the guess would fight the choice at every
  // visit, and a chosen template has to win.
  touched: false,
});

/** A stored preference is an input like any other: it is validated before it
    decides anything. A template read from a modified `localStorage` cannot
    make the drawing disappear. */
export function normalizeSettings(s) {
  return {
    layout: LAYOUTS.includes(s?.layout) ? s.layout : DEFAULTS.layout,
    capture: s?.capture === true,
    // Absent, the switch takes its default; present, only a real boolean
    // decides. A `0` read from a modified storage is not `false`, it is
    // something that is not a switch at all.
    logging: s?.logging === undefined ? DEFAULTS.logging : s.logging === true,
    showKeys: s?.showKeys === undefined ? DEFAULTS.showKeys : s.showKeys === true,
    touched: s?.touched === true,
  };
}

/** The template a machine most likely carries, guessed from the platform and
    the language. A guess, and named as one in the interface: it only picks
    the first drawing, and the choice stays in the user's hands. */
export function guessLayout(info) {
  const platform = typeof info?.platform === 'string' ? info.platform.toLowerCase() : '';
  const language = typeof info?.language === 'string' ? info.language.toLowerCase() : '';
  if (language.startsWith('ja')) return 'jis';
  if (platform.includes('mac') || platform.includes('iphone') || platform.includes('ipad')) return 'compact';
  if (/^(fr|de|es|it|pt|nl|pl|sv|da|fi|nb|nn|no|cs|sk|hu|tr|ro|el|ru|uk|hr|sl|lt|lv|et|bg)/.test(language)) return 'iso';
  return 'ansi';
}
