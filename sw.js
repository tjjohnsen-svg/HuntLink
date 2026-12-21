// Cached files hash: 5f70a06337695879. Run python3 _qa/sw_version.py --update after changing a cached file.
const scope = self.registration.scope;
const shell = 'huntlink-offline-topo-v35:' + scope;
const viewer = new URL('offline.html', scope).href;
const files = ['offline.html', 'privacy.html', 'help.html', 'map-nav.css', 'location-guide.js', 'offline.js', 'waypoints.js', 'assistant.js', 'wind.js', 'public-land.js', 'offline-states.json', 'vendor/leaflet/leaflet.css',
  'vendor/leaflet/leaflet.js', 'vendor/qrcode/qrcode.js',
  ...['layers.png','layers-2x.png','marker-icon.png','marker-icon-2x.png','marker-shadow.png'].map(name=>'vendor/leaflet/images/'+name),
  'vendor/firebase/firebase-app.js', 'vendor/firebase/firebase-auth.js', 'vendor/firebase/firebase-database.js', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'manifest.webmanifest'];
const urls = new Set(files.map(file => new URL(file, scope).href));

// Map tiles viewed while online are kept on the phone, so an area panned ahead of time works with no signal.
// Kept in their own cache (an app update keeps them). Up to TILE_CAP tiles (about 60 MB at ~20 KB each);
// the least recently viewed go first, and the cache is trimmed harder if the browser's storage gets tight.
const tileCache = 'huntlinq-map-tiles:' + scope;
const TILE_CAP = 3000;
const isTile = url => url.hostname === 'basemap.nationalmap.gov' && /^\/arcgis\/rest\/services\/(USGSTopo|USGSImageryOnly)\/MapServer\/tile\/\d+\/\d+\/\d+$/.test(url.pathname);
let added = 0, trimming = null;
function trimTiles() {
  trimming ||= (async () => {
    const cache = await caches.open(tileCache), keys = await cache.keys();
    let keep = TILE_CAP;
    const room = await navigator.storage?.estimate?.().catch(() => null);
    if (room?.quota && room.usage > room.quota * 0.8) keep = Math.floor(keys.length * 0.75);
    for (const old of keys.slice(0, Math.max(0, keys.length - keep))) await cache.delete(old);
  })().finally(() => { trimming = null; });
  return trimming;
}
async function tile(event) {
  const cache = await caches.open(tileCache), key = event.request.url;
  const hit = await cache.match(key);
  if (hit) {
    // Re-add it so it counts as recently viewed (the cache keeps insertion order).
    const copy = hit.clone();
    event.waitUntil(cache.delete(key).then(() => cache.put(key, copy)).catch(() => {}));
    return hit;
  }
  const response = await fetch(event.request);
  if (response.ok && response.type === 'cors') {
    event.waitUntil(cache.put(key, response.clone()).then(() => (++added % 100 === 0 ? trimTiles() : null)).catch(() => trimTiles()));
  }
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(shell);
    await cache.addAll([...urls].map(url => new Request(url, {cache: 'reload'})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('huntlink-offline-topo-') && key.endsWith(':' + scope) && key !== shell) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = '';
  // Only map images the page shows; the offline-area downloader keeps its own copy.
  if (isTile(url) && request.destination === 'image') { event.respondWith(tile(event)); return; }
  if (urls.has(url.href)) {
    event.respondWith(caches.open(shell).then(async cache => (await cache.match(url.href)) || fetch(request)));
  } else if (request.mode === 'navigate' && [scope, new URL('index.html', scope).href].includes(url.href)) {
    // Only the map app falls back to saved offline maps. /about and /about/ stay on the network
    // so GitHub Pages can serve about/index.html, and a missed load is not sent to the map.
    event.respondWith((async () => {
      try { return await fetch(request); }
      catch { return Response.redirect(viewer); }
    })());
  }
});
