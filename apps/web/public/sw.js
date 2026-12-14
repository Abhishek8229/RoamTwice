/* RoamTwice service worker: app shell and static assets for offline use.
 * API data is NOT cached here — the offline pack lives in IndexedDB, scoped by account and trip. */
const VERSION = 'v1';
const STATIC = `roamtwice-static-${VERSION}`;
const PAGES = `roamtwice-pages-${VERSION}`;
const PRECACHE = [
  '/',
  '/manifest.webmanifest',
  '/icon.svg',
  '/geo/land.geojson',
  '/geo/lakes.geojson',
  '/geo/cities.geojson',
  '/maplibre/maplibre-gl-worker.mjs',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC)
      .then((c) => c.addAll(PRECACHE).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !k.endsWith(VERSION)).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws') return; // never cache private API data
  const isStatic =
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/geo/') ||
    url.pathname.startsWith('/fonts/') ||
    url.pathname.startsWith('/maplibre/') ||
    /\.(svg|png|webmanifest)$/.test(url.pathname);
  if (isStatic) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) caches.open(STATIC).then((c) => c.put(req, res.clone()));
            return res;
          }),
      ),
    );
    return;
  }
  if (req.mode === 'navigate') {
    // Network first; fall back to the last copy of this page so Travel Mode reopens offline.
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(PAGES).then((c) => c.put(req, res.clone()));
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/'))),
    );
  }
});
