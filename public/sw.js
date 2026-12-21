// Lightweight Cache-First Service Worker for heavy 3D models (/models/*) & immutable Vite assets (/assets/*)
// Keeps index.html Network-First so new deployments always load immediately while 3D models load from disk in <50ms!

const CACHE_NAME = 'flexweb-crash-cache-v1';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Cache-First for heavy 3D models (/models/*) and content-hashed bundles (/assets/*)
  if (url.pathname.startsWith('/models/') || url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches
        .open(CACHE_NAME)
        .then(async (cache) => {
          const cached = await cache.match(req);
          if (cached) return cached;
          try {
            const fresh = await fetch(req);
            if (fresh && fresh.ok) {
              cache.put(req, fresh.clone()).catch(() => {});
            }
            return fresh;
          } catch {
            return Response.error();
          }
        })
        .catch(() => fetch(req).catch(() => Response.error()))
    );
  }
});
