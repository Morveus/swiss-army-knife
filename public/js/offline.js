/* Offline availability: service worker registration, and broadcasting of the
   state to the interface pieces that display it (sidebar badge, Privacy
   screen). No network is used beyond the cache. */

import { scriptURL } from './trusted.js';

const listeners = new Set();
const updateListeners = new Set();
let ready = false;
let reloading = false;

/* A new version found this soon after the page started is applied by
   reloading at once: the person has just opened the app or pressed F5, there
   is nothing on screen to lose. Later on, the interface is only told, and
   offers the reload itself: a silent reload in the middle of a form or of a
   game would throw away what was being typed. */
const FRESH_MS = 8000;
/** A new version is looked for at most this often when the tab comes back. */
const CHECK_EVERY_MS = 60 * 1000;
const CHECK_PERIOD_MS = 30 * 60 * 1000;

/** Can the browser cache the application for offline use? */
export function swSupported() {
  return 'serviceWorker' in navigator && window.isSecureContext;
}

/** Is the application already usable without a network? */
export function offlineReady() {
  return ready;
}

/** Subscribe to state changes. Returns the unsubscribe function. */
export function onOfflineChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function announce() {
  for (const fn of listeners) { try { fn(); } catch { /* one broken subscriber must not block the others */ } }
}

function setReady(value) {
  if (ready === value) return;
  ready = value;
  announce();
}

/** Subscribe to "a new version is in place, this page still runs the old
    one". Returns the unsubscribe function. */
export function onUpdateReady(fn) {
  updateListeners.add(fn);
  return () => updateListeners.delete(fn);
}

/** Reloads onto the new version, once. */
export function applyUpdate() {
  if (reloading) return;
  reloading = true;
  location.reload();
}

function updated() {
  if (reloading) return;
  if (performance.now() < FRESH_MS) { applyUpdate(); return; }
  for (const fn of updateListeners) { try { fn(); } catch { /* idem */ } }
}

/** To be called once at start-up. */
export function initOffline() {
  window.addEventListener('online', announce);
  window.addEventListener('offline', announce);
  if (!swSupported()) return;

  setReady(!!navigator.serviceWorker.controller);
  /* The first `controllerchange` of a page that had no worker is the very
     first install: the page is already the current version. Any other one
     means a new worker took over while this page runs the old modules. */
  let controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    setReady(true);
    if (!controlled) { controlled = true; return; }
    updated();
  });
  navigator.serviceWorker.register(scriptURL('/sw.js'))
    .then((reg) => {
      /* The browser checks for a new worker on navigation only. An app left
         open on a phone and brought back from the background never navigates:
         it is checked when it becomes visible again, and every half hour. */
      let lastCheck = performance.now();
      const check = () => {
        if (performance.now() - lastCheck < CHECK_EVERY_MS) return;
        lastCheck = performance.now();
        reg.update().catch(() => { /* offline: the next check will do */ });
      };
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
      setInterval(check, CHECK_PERIOD_MS);
      // Already active on the first load: the cache is in place even though
      // this document is not controlled yet.
      if (reg.active) setReady(true);
      reg.addEventListener('updatefound', () => {
        reg.installing?.addEventListener('statechange', function () {
          if (this.state === 'activated' || this.state === 'installed') setReady(true);
        });
      });
    })
    .catch(() => { /* offline unavailable: the application still works online */ });
}
