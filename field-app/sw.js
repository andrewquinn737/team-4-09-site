// Field app service worker: keeps the app itself on the phone so it opens with no signal,
// and finishes uploads in the background (Background Sync) where the phone supports it.
// Only the app's own files are cached. API calls always go to the network.
importScripts("/field/idb.js", "/field/sync.js");
var CACHE = "srca-field-v11"; // bump when app files change so phones pick up the new version
var CACHE = "srca-field-v12"; // bump when app files change so phones pick up the new version
var SHELL = ["/field/", "/field/app.js", "/field/app.css", "/field/idb.js", "/field/sync.js", "/field/manifest.webmanifest", "/field/icon-192.png", "/field/logo.png", "/field/wave.svg"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf("srca-field-") === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
// App files: answer from the phone instantly, refresh the copy in the background when online.
self.addEventListener("fetch", function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.indexOf("/field/api/") === 0) return;
  var key = url.pathname === "/field" || url.pathname === "/field/index.html" ? "/field/" : url.pathname;
  e.respondWith(caches.open(CACHE).then(function (cache) {
    return cache.match(key).then(function (cached) {
      var fresh = fetch(e.request).then(function (res) { if (res.ok) cache.put(key, res.clone()); return res; }).catch(function () { return cached; });
      return cached || fresh;
    });
  }));
});
self.addEventListener("sync", function (e) {
  if (e.tag === "field-sync") e.waitUntil(FieldSync.run());
});
