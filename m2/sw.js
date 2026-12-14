/* 캐시가 꼬여서 새 버전이 안 보이는 문제를 끝내려고, 이 워커는 스스로를 지워요. */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) {
  e.waitUntil((async function () {
    try {
      var keys = await caches.keys();
      await Promise.all(keys.map(function (k) { return caches.delete(k); }));
      await self.registration.unregister();
      var cls = await self.clients.matchAll({ type: 'window' });
      cls.forEach(function (c) { try { c.navigate(c.url); } catch (err) {} });
    } catch (err) {}
  })());
});
self.addEventListener('fetch', function () {});
