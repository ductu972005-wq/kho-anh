// Lightweight Offline-Ready App-Shell Service Worker (< 1 MB on device).
// Scope-relative so it works identically at root (/) and GitHub Pages subpaths (/kho-anh/).
const CACHE_NAME = 'kho-anh-shell-v18';
const RELATIVE_SHELL_URLS = ['./', './manifest.webmanifest', './icon-192.png', './apple-touch-icon.png'];

function resolveScopeUrl(rel) {
  return new URL(rel, self.registration.scope).href;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          RELATIVE_SHELL_URLS.map((rel) => {
            const target = resolveScopeUrl(rel);
            return fetch(target, { cache: 'no-cache' })
              .then((res) => (res.ok ? cache.put(target, res) : undefined))
              .catch(() => undefined);
          })
        )
      )
      .then(() => self.skipWaiting())
  );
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
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isNav = request.mode === 'navigate';
  const isShellAsset =
    url.pathname.includes('/assets/') ||
    url.pathname.endsWith('/manifest.webmanifest') ||
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.svg');

  if (!isNav && !isShellAsset) return;

  const rootUrl = resolveScopeUrl('./');

  if (isNav) {
    // Always fetch fresh HTML when online, with instant offline fallback to cached app root
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(rootUrl, copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(rootUrl);
          return cached || Response.error();
        })
    );
    return;
  }

  // Cache-first for hashed JS/CSS bundle & icons so offline open is instantaneous
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
