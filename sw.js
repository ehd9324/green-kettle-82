/* 편입영어 올인원 마스터 서비스워커 — 오프라인 단일 캐시 */
const CACHE = 'transfer-master-v16';
// 이 서비스워커가 서빙하는 기준 경로 (예: '/transfer-master/')
const BASE = self.location.pathname.replace(/[^/]*$/, '');
const ASSETS = ['./', './index.html', './manifest.webmanifest',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // 루트 캐시만 정리한다. khu-/cau- 캐시는 각 앱의 서비스워커가 관리한다.
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('transfer-master-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // 경로 판정은 아래 모든 예외 규칙보다 먼저 필요하다(예전에는 선언보다 위에서 썼다).
  const reqPath = new URL(req.url).pathname;
  // /reading-topics/ 는 독립 학습 페이지다. 루트 SW가 탐색·캐시를 가로채지 않는다.
  if (reqPath.startsWith(BASE + 'reading-topics/')) return;
  // /diagnosis/ 는 이 앱과 별도로 배포되는 페이지다. 탐색·캐시를 가로채지 않는다.
  if (reqPath.startsWith(BASE + 'diagnosis/')) return;
  // /vocab-lab/ 은 독립 앱이다. 루트 SW가 탐색을 가로채 index.html을 돌려주지 않는다.
  if (reqPath.startsWith(BASE + 'vocab-lab/')) return;
  // /univ-diagnosis/ 는 독립 앱이다. 루트 SW가 탐색을 가로채지 않는다.
  if (reqPath.startsWith(BASE + 'univ-diagnosis/')) return;
  // /vocab-new/·/logic-drill/ 도 각자 서비스워커를 쓴다. 루트 SW가 탐색을 가로채면
  // 그 화면이 루트 index.html 캐시에 들어가므로 건드리지 않는다.
  if (reqPath.startsWith(BASE + 'vocab-new/')) return;
  if (reqPath.startsWith(BASE + 'logic-drill/')) return;
    // /kau/ 는 독립 앱이다. 루트 SW가 탐색을 가로채 index.html을 돌려주지 않는다.
  if (reqPath.startsWith(BASE + 'kau/')) return;
// /gachon/ 은 독립 앱이다. 루트 SW가 탐색을 가로채 index.html을 돌려주지 않는다.
  if (reqPath.startsWith(BASE + 'gachon/')) return;
  // /inha/, /khu/ 는 독립 앱이다. 루트 SW가 탐색을 가로채지 않는다.
  if (reqPath.startsWith(BASE + 'inha/')) return;
  if (reqPath.startsWith(BASE + 'khu/')) return;
  // /cau/ 는 자체 서비스워커(cau/sw.js)를 쓴다. 루트 SW가 탐색을 가로채 cau 화면을 루트 캐시에 넣지 않게 한다.
  if (reqPath.startsWith(BASE + 'cau/')) return;
  if (reqPath.startsWith(BASE + 'sejong/')) return;
  // /kookmin/ 도 자체 페이지다. 루트 SW가 탐색을 가로채 kookmin 화면을 루트 index.html 캐시에
  // 넣으면 오프라인 때 엉뚱한 앱이 열리므로 건드리지 않는다.
  if (reqPath.startsWith(BASE + 'kookmin/')) return;
  // /kookmin-d1/ 은 국민대 D-1 전용 독립 앱이다. 루트 SW가 탐색·캐시를 가로채지 않는다.
  if (reqPath.startsWith(BASE + 'kookmin-d1/')) return;
  // /exams/ 는 9개 학교를 iframe 으로 묶은 통합 시험 앱이다. 루트 SW 가 탐색을 가로채면
  // exams 화면이 루트 index.html 캐시를 덮어쓰므로 건드리지 않는다.
  if (reqPath.startsWith(BASE + 'exams/')) return;
  // /dongguk/·/ssu/·/kimyoung-mock/ 도 독립 앱이고 exams 가 iframe 으로 띄운다.
  // 루트 SW 가 그 탐색을 캐시에 넣으면 오프라인 루트 화면이 엉뚱한 앱으로 바뀐다.
  if (reqPath.startsWith(BASE + 'dongguk/')) return;
  if (reqPath.startsWith(BASE + 'ssu/')) return;
  if (reqPath.startsWith(BASE + 'kimyoung-mock/')) return;
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const c = await caches.open(CACHE);
        c.put('./index.html', fresh.clone());
        return fresh;
      } catch (err) {
        const c = await caches.open(CACHE);
        return (await c.match('./index.html')) || (await c.match('./')) || Response.error();
      }
    })());
    return;
  }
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
