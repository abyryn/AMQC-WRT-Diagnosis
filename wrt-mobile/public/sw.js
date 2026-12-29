// WRT Garage — Service Worker (PWA Offline & Fast Cache Support)
const CACHE_NAME = 'wrt-garage-v2.6';
const CACHE_NAME = 'wrt-garage-v2.7';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/styles.css',
  '/manifest.json'
];

self.addEventListener('install', (event) => {
  // Force active immediately
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[SW v2.5] Caching core app shell assets');
      console.log('[SW v2.7] Caching core app shell assets');
      return cache.addAll(ASSETS_TO_CACHE);
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            console.log('[SW v2.5] Purging obsolete cache:', key);
            console.log('[SW v2.7] Purging obsolete cache:', key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const urlObj = new URL(event.request.url);

  // 1. Backend API & config.js must NEVER be cached by ServiceWorker
  if (urlObj.pathname.includes('/api/') || urlObj.pathname.includes('config.js') || event.request.url.includes(':9898')) {
    return;
  }

  // 2. JavaScript, HTML, and root navigation MUST always be Network-First (with cache fallback)
  if (urlObj.pathname.endsWith('.js') || urlObj.pathname.endsWith('.html') || urlObj.pathname === '/') {
  // 2. JavaScript, CSS, HTML, and root navigation MUST always be Network-First (with cache fallback)
  if (
    urlObj.pathname.endsWith('.js') ||
    urlObj.pathname.endsWith('.css') ||
    urlObj.pathname.endsWith('.html') ||
    urlObj.pathname === '/'
  ) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return networkResponse;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // 3. Static assets (CSS, fonts, images) -> Cache-first
  // 3. Static assets (fonts, images) -> Cache-first
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      return cachedResponse || fetch(event.request);
    })
  );
});
