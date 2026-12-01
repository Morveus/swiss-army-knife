/* Heavy local persistence: images and other blobs that would overflow the
   ~5 MB of localStorage go to IndexedDB, in one key-value object store.
   Same promise as store.js: nothing ever leaves the browser.

   Every call tolerates an unavailable database (private browsing, storage
   refused, quota full): reads resolve to `undefined`, writes to `false`, and
   the tool simply keeps working without its draft. */

const DB = 'sak.v1';
const STORE = 'drafts';
let opening = null;

function open() {
  if (!opening) {
    opening = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => { db.close(); opening = null; };
          resolve(db);
        };
        req.onerror = req.onblocked = () => { opening = null; resolve(null); };
      } catch { opening = null; resolve(null); }
    });
  }
  return opening;
}

async function run(mode, action, fallback) {
  const db = await open();
  if (!db) return fallback;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(mode === 'readonly' ? req.result : true);
      tx.onerror = tx.onabort = () => resolve(fallback);
      // Commit now rather than when the event loop idles: a write started while
      // the page is being closed must not wait for a turn that never comes.
      if (mode === 'readwrite') tx.commit?.();
    } catch { resolve(fallback); }
  });
}

/** The value stored under `id`, or `undefined`. */
export const blobGet = (id) => run('readonly', (s) => s.get(id), undefined);
/** Stores any structured-cloneable value (Blob, ArrayBuffer, plain object…). */
export const blobSet = (id, value) => run('readwrite', (s) => s.put(value, id), false);
export const blobDelete = (id) => run('readwrite', (s) => s.delete(id), false);
/** Wipes every draft (Settings › Clear all data). */
export const blobClear = () => run('readwrite', (s) => s.clear(), false);

/**
 * A draft written after a quiet period, and at once when the page is hidden or
 * closed (`visibilitychange`, `pagehide`).
 * `collect(urgent)` builds the value; return `undefined` to skip a write, for
 * example while a gesture is in progress. `urgent` is true when the page is
 * going away: there is no time left for slow asynchronous work (a PNG
 * encoding, say), so the value must be built without waiting, and the write
 * then starts before the page is torn down.
 * Returns `{ schedule, flush, dispose }`.
 */
export function blobDraft(id, collect, delay = 600) {
  let timer = null, writing = null, again = false;
  const write = async (urgent) => {
    try {
      const value = await collect(urgent);
      if (value !== undefined) await blobSet(id, value);
    } catch { /* a failed draft never breaks the tool */ }
  };
  const flush = async (urgent = false) => {
    clearTimeout(timer); timer = null;
    if (urgent) return write(true);         // never queued behind a slow write
    if (writing) { again = true; return writing; }
    writing = write(false);
    await writing; writing = null;
    if (again) { again = false; return flush(); }
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(flush, delay); };
  // A change not yet on disk: scheduled, or still being encoded and written.
  const dirty = () => timer !== null || writing !== null;
  const onHide = () => { if (dirty()) flush(true); };
  const onVisibility = () => { if (document.visibilityState === 'hidden' && dirty()) flush(true); };
  addEventListener('pagehide', onHide);
  document.addEventListener('visibilitychange', onVisibility);
  const dispose = () => {
    removeEventListener('pagehide', onHide);
    document.removeEventListener('visibilitychange', onVisibility);
    if (timer !== null) flush();
  };
  return { schedule, flush, dispose };
}
