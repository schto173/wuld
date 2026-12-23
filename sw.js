// App shell cache. Files are versioned per build (?v=…), so Cloudflare and browser caches never serve an old app.
const V = 'wuld-__V__';
const SHELL = ['./', 'index.html', 'util.js', 'api.js', 'core.js', 'lines.js', 'ride.js', 'platforms.json', 'stations.json', 'views.js', 'interact.js', 'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/leaflet.polylineoffset.js', 'icon.svg', 'manifest.webmanifest'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // live data and tiles: straight to the network
  // network first, cache only as offline fallback
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
