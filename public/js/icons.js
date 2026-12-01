/* Minimal icon set, 24x24 stroke, `currentColor`. Inner content of the <svg>
   only: `icon(name)` produces the complete <svg>. */

const P = {
  /* Solid Swiss cross: official proportions (arms 7 long by 6 wide).
     Local `fill`/`stroke` win over the ones set by icon(). */
  'swiss-cross': '<path d="M9 2h6v7h7v6h-7v7H9v-7H2V9h7Z" fill="currentColor" stroke="none"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
  star: '<path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/>',
  monitor: '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 7.5 19.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3 15a2 2 0 1 1 0-4 1.6 1.6 0 0 0 1.6-1.1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 9 4.6 2 2 0 1 1 13 3v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1.3Z"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  clipboard: '<rect x="8" y="3" width="8" height="4" rx="1"/><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  trash: '<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6"/>',
  download: '<path d="M12 3v13M7 11l5 5 5-5M4 21h16"/>',
  upload: '<path d="M12 21V8M7 13l5-5 5 5M4 3h16"/>',
  play: '<path d="M7 4.5v15l13-7.5Z"/>',
  pause: '<path d="M9 4v16M15 4v16"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  forward: '<path d="m4 5 10 7-10 7Z"/><path d="M19 5v14"/>',
  hash: '<path d="M5 9h14M5 15h14M10 3 8 21M16 3l-2 18"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9 2 2-2 2 2 2-3 3-2-2-2 2"/>',
  unlock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 7.7-1.5"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  shuffle: '<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  grip: '<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
  duplicate: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M4 16V5a1 1 0 0 1 1-1h11M14.5 11.5v6M11.5 14.5h6"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>',
  shield: '<path d="M12 2.5 20 6v6c0 5-3.4 8.6-8 9.5-4.6-.9-8-4.5-8-9.5V6Z"/>',
  link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.5 1.5"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7L12.5 19.5"/>',
  code: '<path d="m9 17-5-5 5-5M15 7l5 5-5 5"/>',
  braces: '<path d="M8 3H7a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h1"/><path d="M16 3h1a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-1"/>',
  type: '<path d="M4 6V4h16v2M12 4v16M8 20h8"/>',
  palette: '<path d="M12 21a9 9 0 1 1 9-9c0 1.7-1.3 3-3 3h-1.5a2 2 0 0 0-1.4 3.4A1.9 1.9 0 0 1 12 21Z"/><circle cx="7.5" cy="12" r="1.1"/><circle cx="9.8" cy="7.8" r="1.1"/><circle cx="14.5" cy="7.3" r="1.1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.2l3.2 2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  timer: '<circle cx="12" cy="14" r="7.5"/><path d="M12 10.5V14l2.4 1.6M9 2h6"/>',
  qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14h1M14 20h3M20 17v4"/>',
  barcode: '<path d="M4 5v14M7 5v14M10 5v10M13 5v14M16 5v10M20 5v14"/>',
  terminal: '<path d="m5 7 5 5-5 5M13 17h6"/>',
  network: '<rect x="8.5" y="3" width="7" height="6" rx="1.5"/><rect x="2" y="15" width="7" height="6" rx="1.5"/><rect x="15" y="15" width="7" height="6" rx="1.5"/><path d="M12 9v3M5.5 15v-3h13v3"/>',
  file: '<path d="M14 3v5h5"/><path d="M19 8v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7Z"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 17 5-5 4.5 4.5L16.5 14l3.5 3.5"/>',
  camera: '<path d="M4 7h3l1.6-2.2h6.8L17 7h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="4"/>',
  video: '<rect x="2.5" y="6" width="13" height="12" rx="2"/><path d="m15.5 10 6-3v10l-6-3Z"/>',
  scissors: '<circle cx="6" cy="6" r="2.6"/><circle cx="6" cy="18" r="2.6"/><path d="M8 7.6 20 18M20 6 8 16.4"/>',
  percent: '<path d="M19 5 5 19"/><circle cx="7.5" cy="7.5" r="2.5"/><circle cx="16.5" cy="16.5" r="2.5"/>',
  sigma: '<path d="M18 4H6l7 8-7 8h12v-3"/>',
  diff: '<path d="M12 4v10M7 9h10M7 19h10"/>',
  dice: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.2"/><circle cx="15.5" cy="15.5" r="1.2"/><circle cx="12" cy="12" r="1.2"/>',
  wand: '<path d="m14.5 4.5 5 5M3 21 16 8l-.5-.5 3-3 2 2-3 3-.5-.5"/><path d="M5 4v3M3.5 5.5h3M19 15v3M17.5 16.5h3"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8Z"/>',
  binary: '<rect x="4" y="3" width="6" height="8" rx="2"/><rect x="14" y="13" width="6" height="8" rx="2"/><path d="M14 3h3v8M4 21h6M7 13v8"/>',
  ruler: '<path d="M3.5 12.5 12.5 3.5a2 2 0 0 1 2.8 0l5.2 5.2a2 2 0 0 1 0 2.8l-9 9a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8Z"/><path d="m8 8 2 2M11 5l2 2M5 11l2 2"/>',
  checklist: '<path d="m3.5 7 1.8 1.8L8.8 5"/><path d="m3.5 16.2 1.8 1.8 3.5-3.8"/><path d="M12.5 7.5h8M12.5 17h8"/>',
  calculator: '<rect x="5" y="2.5" width="14" height="19" rx="2"/><path d="M8.5 6.5h7M9 11h.01M12 11h.01M15 11h.01M9 14.5h.01M12 14.5h.01M15 14.5h.01M9 18h.01M12 18h.01M15 18h.01"/>',
  counter: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h4M9 9v6M14 15h3M15.5 9v6"/>',
  book: '<path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v16H6.5A2.5 2.5 0 0 0 4 20.5Z"/><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v4H6.5"/>',
  mail: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3Z"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2h-4v-6H9v6H5a2 2 0 0 1-2-2Z"/>',
  eye: '<path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  'shield-check': '<path d="M12 2.5 20 6v6c0 5-3.4 8.6-8 9.5-4.6-.9-8-4.5-8-9.5V6Z"/><path d="m8.6 12.2 2.4 2.4 4.4-4.8"/>',
  'wifi-off': '<path d="m2 3 19 19"/><path d="M8.6 15.6a5 5 0 0 1 6 0"/><path d="M5.2 12.2a10 10 0 0 1 4-2.4M18.8 12.2a10 10 0 0 0-4.6-2.5"/><path d="M1.8 8.8A15 15 0 0 1 7 5.8M22.2 8.8a15 15 0 0 0-9.7-3.6"/><path d="M12 19.5h.01"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/><path d="M9 9.5h.01M15 9.5h.01"/>',
  activity: '<path d="M3 12h4l3 8 4-16 3 8h4"/>',
  archive: '<path d="M3 5.5h18v3.5H3Z"/><path d="M5 9v10.5h14V9"/><path d="M10 13h4"/>',
  alert: '<path d="M12 4 2.5 20h19Z"/><path d="M12 10v4.5"/><path d="M12 17.5h.01"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  radio: '<path d="M4.9 5.2a10 10 0 000 13.6M19.1 5.2a10 10 0 010 13.6M8.2 8.6a5.5 5.5 0 000 6.8M15.8 8.6a5.5 5.5 0 010 6.8"/><circle cx="12" cy="12" r="1.5"/>',
  phone: '<path d="M7.5 3.5h9a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z"/><path d="M10.5 17.5h3"/>',
  /* Capsule, arc and stand: the shape everyone reads as a microphone. */
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5Z"/>',
  keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M18 13h.01M9 16h6"/>',
  gamepad: '<path d="M17.5 7h-11a4.5 4.5 0 0 0-4.4 3.6l-.9 4.6A3.2 3.2 0 0 0 4.3 19c1.1 0 2.1-.6 2.7-1.5L8 16h8l1 1.5c.6.9 1.6 1.5 2.7 1.5a3.2 3.2 0 0 0 3.1-3.8l-.9-4.6A4.5 4.5 0 0 0 17.5 7Z"/><path d="M7 11.5v2.5M5.7 12.7h2.6M15.5 11.5h.01M17.5 13.5h.01"/>',
  mic: '<rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5M8.5 21.5h7"/>',
  /* A speaker seen head on: the cabinet, the woofer, the tweeter. */
  speaker: '<rect x="5" y="2.5" width="14" height="19" rx="2"/><circle cx="12" cy="15" r="3.5"/><circle cx="12" cy="7" r="1.3"/>',
  /* An open hand, index raised: the index is the finger that touches, the
     other three folded so the shape reads at 24 pixels. */
  hand: '<path d="M9 11V4.5a1.5 1.5 0 0 1 3 0V10"/><path d="M12 10V6a1.5 1.5 0 0 1 3 0v4.5"/><path d="M15 10.5V8a1.5 1.5 0 0 1 3 0v6.5a7 7 0 0 1-7 7h-.6a5 5 0 0 1-3.8-1.8L4 15.6a1.6 1.6 0 0 1 2.3-2.2L9 15.5V11"/>',
  /* A mouse seen from above: the body, and the wheel between the two
     buttons. Two strokes, because a third would close up at 24 pixels. */
  mouse: '<rect x="6.5" y="2.5" width="11" height="19" rx="5.5"/><path d="M12 6.5v4"/>',
  /* Un stylo tenu en biais, et le paraphe qu'il laisse : deux traits, parce
     qu'un troisième se refermerait à 24 pixels. */
  eraser: '<path d="m7 21-4.3-4.3a1.5 1.5 0 0 1 0-2.1L13.6 3.7a1.5 1.5 0 0 1 2.1 0l4.6 4.6a1.5 1.5 0 0 1 0 2.1L11 21Z"/><path d="M7 21h14M9 11.3l6.4 6.4"/>',
  fit: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
  pen: '<path d="M16.5 3.3a2 2 0 0 1 2.8 0l1.4 1.4a2 2 0 0 1 0 2.8L9.5 19.2l-4.8 1.3 1.3-4.8Z"/><path d="M3 22h18"/>',
};

export const ICON_NAMES = Object.keys(P);

/** @returns {string} SVG markup for the requested icon (fixed key, never user input). */
export function icon(name) {
  const body = P[name] || P.wand;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

/* --- Trusted Types: the application's only HTML sink ------------------------
   `ui.js` inserts this markup with insertAdjacentHTML. Under the CSP
   `require-trusted-types-for 'script'`, that sink no longer accepts a string:
   it demands a TrustedHTML produced by a policy named in the `trusted-types`
   directive (here `sak-icons`). The contract holds because the markup comes
   from a frozen table, never from user input: `createHTML` can therefore
   return the string as is.

   The point is not to protect this call, which is already safe, but every
   other one: any HTML insertion added elsewhere some day — carrying, unlike
   this one, user data — will throw instead of executing.

   Browsers without Trusted Types (Firefox, Safari) and Node (the tests) expose
   no `trustedTypes`: we then fall back to the plain string, which is exactly
   today's behaviour. */
const policy = globalThis.trustedTypes?.createPolicy
  ? globalThis.trustedTypes.createPolicy('sak-icons', { createHTML: (s) => s })
  : null;

/** @returns {TrustedHTML|string} the same as `icon()`, ready for an HTML sink. */
export function iconHTML(name) {
  const markup = icon(name);
  return policy ? policy.createHTML(markup) : markup;
}
