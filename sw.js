/* sw.js - keeps the portal page on the phone so it opens without network. */
var CACHE = 'portal-v1';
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

/* Own files: try network (max 3 s) for the newest copy, else the saved copy. Apps Script calls are not touched. */
self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  var net = fetch(e.request).then(function (r) {
    if (r.ok) { var copy = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copy); }); }
    return r;
  });
  var slow = new Promise(function (_, rej) { setTimeout(rej, 3000); });
  e.respondWith(Promise.race([net, slow]).catch(function () {
    return caches.match(e.request, { ignoreSearch: true }).then(function (r) {
      if (r) return r;
      return caches.match('./index.html').then(function (i) { return i || net; });
    });
  }));
});
