const CACHE = 'taxi-pay-v13-beta-dev-20260722-1';

const FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './tax-table-2026.js',
  './manifest.json',
  './firebase-config.js',
  './firebase-auth.js',
  './admin.html',
  './admin.js',
  './access-control.js',
  './audit-log.js',
  './preregistration-import.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        return response;
      })
      .catch(() =>
        caches
          .match(event.request)
          .then((response) => response || caches.match('./index.html'))
      )
  );
});
