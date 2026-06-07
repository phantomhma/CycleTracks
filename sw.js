// Minimal app-shell service worker.
// Static assets: cache-first. API + tiles: network (with offline fallback to cache).
const CACHE = 'cyclingtracks-v7';
const SHELL = [
    './',
    './index.html',
    './style.css',
    './app.js',
    './flags.js',
    './analyze-client.js',
    './manifest.webmanifest',
    './icons/icon.svg',
    'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
    'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
    'https://unpkg.com/rbush@4.0.1/rbush.min.js',
];

self.addEventListener('install', (e) => {
    e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (e) => {
    const url = new URL(e.request.url);
    // never cache the analysis API
    if (url.pathname.startsWith('/api/')) return;

    // map tiles (OSM + Esri satellite): cache-first, populate on demand
    if (url.hostname.endsWith('tile.openstreetmap.org') || url.hostname.endsWith('arcgisonline.com')) {
        e.respondWith(
            caches.open(CACHE).then((c) =>
                c.match(e.request).then((hit) =>
                    hit || fetch(e.request).then((resp) => { c.put(e.request, resp.clone()); return resp; })
                )
            )
        );
        return;
    }

    // shell + everything else: network-first (fresh during dev), cache fallback offline
    e.respondWith(
        fetch(e.request)
            .then((resp) => {
                const copy = resp.clone();
                caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
                return resp;
            })
            .catch(() => caches.match(e.request))
    );
});
