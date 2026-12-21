/* Keeps the reader itself (page, icons, fonts) on the device so it opens without internet.
   Articles are not stored here. They are saved by the app only when you switch on "Available offline". */
var SHELL = 'bookmark-shell-v1';
var FONTS = 'bookmark-fonts-v1';
var FILES = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(SHELL).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== SHELL && k !== FONTS; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function swr(event, cacheName, fallbackUrl) {
  var req = event.request;
  event.respondWith(
    caches.open(cacheName).then(function (cache) {
      return cache.match(req, { ignoreSearch: req.mode === 'navigate' }).then(function (hit) {
        var net = fetch(req).then(function (res) {
          if (res && (res.ok || res.type === 'opaque')) { cache.put(req, res.clone()); }
          return res;
        }).catch(function () { return null; });
        if (hit) { event.waitUntil(net); return hit; }
        return net.then(function (res) {
          if (res) { return res; }
          if (fallbackUrl) { return cache.match(fallbackUrl); }
          return Response.error();
        });
      });
    })
  );
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') { return; }
  var url = new URL(req.url);
  if (url.origin === self.location.origin) {
    swr(event, SHELL, './index.html');
  } else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    swr(event, FONTS, null);
  }
});
