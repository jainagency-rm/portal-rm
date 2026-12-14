/* sw.js - keeps the portal page on the phone so it opens without network. */
var CACHE = 'portal-v3';
var FILES = ['./', './index.html', './shim.js', './manifest.json'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }));
  self.skipWaiting();
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

/* Own files: saved copy at once (fast open). The newest copy is fetched in the background;
   if the page itself changed, open pages are told to reload once. Apps Script calls are not touched. */
self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  var isPage = e.request.mode === 'navigate';
  var net = fetch(e.request, { cache: 'no-store' }).then(function (r) {
    if (!r.ok) return r;
    var copy = r.clone();
    caches.open(CACHE).then(function (c) {
      return c.match(e.request, { ignoreSearch: true }).then(function (old) {
        var before = old ? old.text() : Promise.resolve(null);
        return Promise.all([before, copy.clone().text()]).then(function (t) {
          c.put(e.request, copy);
          if (isPage && t[0] !== null && t[0] !== t[1]) {
            self.clients.matchAll({ type: 'window' }).then(function (cs) { cs.forEach(function (cl) { cl.postMessage('portal-updated'); }); });
          }
        });
      });
    });
    return r;
  });
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(function (hit) {
    if (hit) { net.catch(function () {}); return hit; }
    return net.catch(function () { return caches.match('./index.html'); });
  }));
});
