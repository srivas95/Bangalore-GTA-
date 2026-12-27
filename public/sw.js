// Offline support for the browser version: the game is all static files, so cache them as
// they're fetched and fall back to the cache when there's no network.
const CACHE = 'namma-bengaluru-v9';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(fetch(req).then((res) => {
    // Only complete, good answers: a server's error page must not replace a file that works.
    if (res.status === 200) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {})); // (storage full)
    }
    return res;
    // (The page itself is the same whatever options are in its address: ?detail=lite and so on.)
  }).catch(async () => (await caches.match(req, { ignoreSearch: req.mode === 'navigate' })) || Response.error()));
});
