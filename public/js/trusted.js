/* --- Trusted Types: the application's script-URL sinks ----------------------
   Sibling of `icons.js`, which covers the one HTML sink. This module covers
   the other kind: the sinks that take the URL of a script to execute.

   Under the CSP `require-trusted-types-for 'script'`, `new Worker(url)` and
   `serviceWorker.register(url)` no longer accept a string — nor a `URL`
   object, which is only a string once converted. They demand a
   TrustedScriptURL produced by a policy named in the `trusted-types`
   directive. A plain string throws:

       Failed to construct 'Worker': This document requires
       'TrustedScriptURL' assignment.

   Two policies, because there are two kinds of caller:

   - `sak-scripts`, used explicitly by our own code (`scriptURL()` below).
     Its allowlist is a frozen table of the repository's own files: a script
     URL built from user input can therefore never reach a sink, even by
     mistake.

   - `default`, which the browser consults on its own when a string reaches a
     sink without going through a policy. It exists for one reason only:
     ffmpeg.wasm builds its own workers (`new Worker(new URL(…))`) inside
     vendored code we do not write, so no call site of ours can be rewritten.
     It is deliberately narrow — same origin, and either the frozen table
     below or a `.js` file under `/vendor/` — and defines neither `createHTML`
     nor `createScript`, so every other sink keeps throwing exactly as before.

   A policy belongs to its realm, not to the page: a worker gets neither of
   these. That is why this module installs them on import rather than on call,
   and why `workers/ffmpeg-class-worker.js` imports it — inside the ffmpeg
   worker, the multi-threaded core spawns its own pthread workers, and without
   a `default` policy there they are blocked in turn.

   Browsers without Trusted Types (Firefox, Safari) and Node (the tests)
   expose no `trustedTypes`. The validation still runs there, through the
   plain-string fallback: a rule that only held in Chrome would be a rule the
   tests could not see. */

/** The repository's own scripts that may be handed to a script-URL sink. */
export const APP_SCRIPTS = Object.freeze([
  '/js/workers/bcrypt-worker.js',
  '/js/workers/palette-worker.js',
  '/js/workers/paintbrush-worker.js',
  '/js/workers/regex-worker.js',
  '/js/workers/qr-worker.js',
  '/js/workers/ffmpeg-class-worker.js',
  '/js/workers/pdfjs-worker.js',
  '/js/workers/spectrogram-worker.js',
  '/js/workers/selective-blur-worker.js',
  '/js/workers/synthid-worker.js',
  '/sw.js',
]);

const ALLOWED = new Set(APP_SCRIPTS);

/**
 * Validates one of the application's own script URLs.
 * @param {string} url
 * @returns {string} the same URL, when it is in the frozen table.
 */
export function appScript(url) {
  if (!ALLOWED.has(url)) throw new TypeError(`URL de script non autorisée : ${url}`);
  return url;
}

/**
 * Validates any script URL the browser hands to the `default` policy: the
 * vendored workers of ffmpeg.wasm, and our own relay among them. Unlike
 * {@link appScript} it sees absolute URLs, already resolved by `new URL()`.
 * @param {string} url
 * @param {string|undefined} origin the realm's origin, to measure it against.
 * @returns {string} the same URL, when it is one of ours.
 */
export function knownScript(url, origin = globalThis.location?.origin) {
  let u;
  // A relative URL needs a base; without an origin (Node) there is nothing to
  // compare against and the URL cannot be trusted.
  try { u = new URL(url, origin); } catch { throw new TypeError(`URL de script illisible : ${url}`); }
  if (!origin || u.origin !== origin) throw new TypeError(`Script hors origine : ${url}`);
  // `new URL()` has already resolved any `..`, so neither test below can be
  // walked out of.
  if (ALLOWED.has(u.pathname)) return url;
  if (u.pathname.startsWith('/vendor/') && u.pathname.endsWith('.js')) return url;
  throw new TypeError(`Script inconnu : ${url}`);
}

const policy = globalThis.trustedTypes?.createPolicy
  ? globalThis.trustedTypes.createPolicy('sak-scripts', { createScriptURL: appScript })
  : null;

/* The default policy is created for its side effect: the browser looks it up
   by name, nobody calls it. Creating it twice throws, hence the module-level
   guard that a module's single evaluation already provides. */
if (globalThis.trustedTypes?.createPolicy) {
  try {
    globalThis.trustedTypes.createPolicy('default', { createScriptURL: (url) => knownScript(url) });
  } catch { /* already created (a second copy of this module): the first one holds */ }
}

/**
 * @param {string} path one of {@link APP_SCRIPTS}.
 * @returns {TrustedScriptURL|string} ready for `new Worker` / `register`.
 */
export function scriptURL(path) {
  return policy ? policy.createScriptURL(path) : appScript(path);
}
