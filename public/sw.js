/* Service worker: makes the application usable offline.
   The version is aligned with the image's, which purges the cache on every
   deployment instead of serving a stale bundle. */

const VERSION = 'sak-v1.125.0';
const CORE = [
  '/', '/index.html', '/manifest.webmanifest',
  '/css/themes.css', '/css/app.css',
  '/js/boot.js', '/js/main.js', '/js/ui.js', '/js/store.js', '/js/blob-store.js', '/js/theme.js',
  '/js/icons.js', '/js/trusted.js', '/js/registry.js', '/js/settings-view.js',
  '/js/offline.js', '/js/privacy-view.js', '/js/lib/privacy.js',
  '/js/home-view.js', '/js/lib/home.js',
  '/js/i18n.js', '/js/i18n/en.js', '/js/i18n/fr.js',
  '/icons/icon.svg',
  '/js/workbench.js', '/js/image-canvas.js', '/js/lib/image-meta.js',
  '/js/tools/signature.js', '/js/lib/ballpoint.js',
];

/* `cache: 'reload'` goes past the HTTP cache of the browser: nginx lets it keep
   scripts for ten minutes, and without it a fresh worker could fill its brand
   new cache with the files of the version it replaces. */
const fresh = (url) => new Request(url, { cache: 'reload' });

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE.map(fresh))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;          // nothing external: the app calls nobody

  // Navigation: network first to pick up a new version, cache as a fallback.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/index.html')));
    return;
  }

  e.respondWith(caches.match(req).then((hit) => {
    const network = fetch(hit ? req : new Request(req, { cache: 'no-cache' })).then((res) => {
      if (res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => hit);
    return hit || network;
  }));
});
