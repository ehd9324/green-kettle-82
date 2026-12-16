/* 기출 통합 앱(exams/) 전용 서비스워커.
   범위를 ./ (= /exams/) 로 한정하고, 이 폴더 안의 껍데기 파일만 다룬다.
   학교별 앱(../kookmin/ 등)과 루트 단어장 SW 에는 손대지 않는다. */
const CACHE = 'exams-shell-v1';
const SHELL = ['./', './index.html', './manifest.webmanifest',
  '../icon-192.png', '../icon-512.png', '../icon-maskable-512.png'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('exams-shell-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;          // 다른 오리진은 그대로 통과
  const scope = self.location.pathname.replace(/[^/]*$/, '');
  if (!url.pathname.startsWith(scope)) return;              // 내 범위 밖은 건드리지 않는다

  // 껍데기 문서는 항상 네트워크 우선(새 배포가 바로 반영), 실패하면 캐시
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.status === 200) {
          const c = await caches.open(CACHE);
          c.put('./index.html', fresh.clone());
        }
        return fresh;
      } catch (err) {
        const c = await caches.open(CACHE);
        return (await c.match('./index.html')) || (await c.match('./')) || Response.error();
      }
    })());
    return;
  }

  // 그 밖의 파일은 캐시 우선, 없으면 네트워크
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req);
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res && res.status === 200) c.put(req, res.clone());
      return res;
    } catch (err) {
      return Response.error();
    }
  })());
});
