/* 단어 외우기 — 오프라인용 서비스 워커 (v279)
 * 앱 셸과 단어 데이터(words.json, confusables.json, prefixes.json)는 모두 network-first:
 * 온라인이면 언제나 서버의 최신 파일을 받아요. (HTTP 캐시도 건너뛰어요)
 * 오프라인일 때만 캐시를 써요. 아이콘 png만 cache-first예요.
 *
 * v13까지는 단어 데이터를 cache-first로 줘서, 예전 캐시가 남은 기기에서는
 * 새 code가 떠도 옛 words.json(4,912단어)이 계속 내려왔어요.
 * v14는 업데이트로 새 워커가 켜질 때 이미 열려 있던 화면을 한 번 새로고침해서
 * 옛 캐시로 그려진 화면(4,912단어·배경지식 0단어)이 바로 최신 데이터로 바뀌게 해요.
 * v15는 단어장에서 너무 쉬운 단어 142개를 덜어 내 6,525단어로 맞췄어요.
 * v16은 공부 방식을 고르게 했어요 — 복습 + 새 단어 / 새 단어만 / 새 단어부터,
 * '알아요'로 맞힌 단어는 다음 날 오전 9시 이후에만 다시 나오고,
 * 빠른 퀴즈·비슷한 단어 퀴즈를 50·100·전체까지 고를 수 있어요.
 * v17은 빈 연상 134개와 어원만 적힌 팁 219개를 채우고, 동의어를 늘렸어요.
 * 비슷한 단어(헷갈리는 단어) 묶음을 44개에서 68개로 늘려 편입 단골 혼동어휘를 담았어요.
 * v19는 6,557단어 뜻을 다시 손봤어요 — 다의어를 1번·2번으로 나눠 보여 주고, 어려운 괄호 설명과
 * 영문 잔재를 덜어 냈어요. ('오늘 공부' 답 방식은 v18 그대로)
 * v20은 앞음절을 한글로 옮겨 붙이던 가짜 발음 연상법 6,294개를 장면·어원이 바로 보이는 문장으로 바꿨어요.
 * 어원(tip)에 남아 있던 발음 말장난 11개도 어근 설명으로 고치고, 뜻이 어긋난 동의어·반의어 20·16개를 바로잡았어요.
 * v21은 6,557단어의 연상법을 전부 해요체로 맞추고, 어색한 예문 번역 424개와
 * 동의어·반의어 265·76개를 다듬었어요. '반도자' 오타와 소문자로 시작하던 예문,
 * 뜻이 흐릿하던 distinction 예문도 바로잡았어요.
 * 4지선다는 채점 뒤에만 오답 보기의 원래 단어를 보여 주고(정답 티 없음),
 * 맞혔어도 '조금 애매했어요 · 다시 복습'을 누르면 10분 뒤·이번 세션에 다시 나와요.
 * v22는 연상 문장 3,173개에서 정답 뜻을 빼고 어원·장면으로 유추하게 다시 썼어요.
 * embroil·partnership의 어원 칸에 남아 있던 검수용 메모 문장도 바로잡았어요.
 * v23은 나머지 1,106개(두 번째 뜻 동의어·동사 어간까지 훑은 잔여분)도 같은 방식으로 다시 써서
 * 연상 문장 6,557개 전체에서 정답 뜻을 없앴어요. 3번 이상 틀린 단어의 풀기 전 힌트도 연상만 써요.
 * v24는 '먼저 외우기(연상·어원)' 칸, 접두사 32종 모아 외우기+집중 테스트, 전치사·어법 짝 팁,
 * 중앙대 대비 회화·관용표현 164개(idioms.json), 토스트를 화면 위쪽으로 옮긴 것까지 담았어요.
 * v26은 새 단어 순서 기본값을 '기출 빈출'(여러 학교 기출에 겹친 단어부터)로 바꾸고,
 * '기출 없는 단어 빼기' 토글(기본 켜짐 — 기출 태그가 있는 2,015단어만 새 단어·퀴즈에 나옴)을 넣었어요.
 * v27은 먼저 외우기에서 Space는 뜻 보기(뒤집기)만 하게 하고(뒤집힌 카드에서 한 번 더 눌러도 넘어가지 않음,
 * 다음은 Enter·→·2), 결과 화면과 홈 카드에 '처음부터' 시작(단어장 맨 앞부터, 이미 외운 단어 포함)을 더했어요.
 * v28은 '먼저 외우기' 풀기 전 힌트에서 정답·연상을 빼고 어원만 보여 줘요.
 * v29는 '먼저 외우기' 카드에도 ★ 안 외워짐 담기 버튼과 0 키를 더했어요.
 * v30은 past-papers/data의 실제 기출 14개 대학 어휘에서 빠져 있던 단어 152개(upshot·slipshod·upstart·amass·erudition·turpitude 등)를
 * 단어장에 넣고, 단어장에는 있었지만 기출 태그가 없어 숨겨져 있던 248개(vehement·abstemious·chasten 등)에 실제 출제 학교 태그를 붙였어요.
 * 그에 맞춰 기출로 인정하는 학교 태그를 17개 대학으로 늘렸어요(단국·이화·가천·한양·홍익·외대·서강·숙명·성균관·서울시립 추가).
 * v31은 기출 단어의 빠진 파생어를 채우고(52개) 동의어 대표 뜻을 통일했어요.
 * v32는 '퀴즈 · 비슷한 단어'에서 풀기 전에 나오던 한국어 해석을 감추고(해석이 곧 정답이 되니까),
 * 채점한 뒤에는 정답·오답 보기 뜻을 모두 표로 묶어 보여 주고 문장 해석도 함께 띄워요.
 * v33은 헷갈리는 단어 묶음을 69개에서 146개로 늘리고(deduce·induce, prescribe·proscribe,
 * counsel·council, palate·palette·pallet 등), 새 표제어 56개를 더했어요.
 * 동의어 대표 뜻 통일 2차 — 흩어져 있던 한국어 표현 210가지를 대표 표현으로 모았어요
 * (치명적인·사소한·신중한·열정적인·진정시키다·방해하다·조사하다·모으다 등 190단어의 대표 뜻,
 * 동의어 칩 282곳). lethal·deadly·fatal·mortal은 모두 '치명적인'으로 시작해요.
 * v34는 카드에서 1번 뜻과 2번 뜻의 글씨 크기를 같게 맞췄어요(예전에는 1번은 큰 글씨,
 * 2번은 14px 작은 글씨였어요). 뜻이 2개 이상이면 '1. 2. 3.' 번호를 붙여 같은 크기·같은
 * 굵기로 줄을 맞춰 보여 주고, 뜻이 하나면 번호 없이 한 줄로 나와요.
 * 같은 김에 6,808단어의 뜻을 다시 묶었어요 — 비슷한 뜻(유혹하다·꾀어내다, 암시하다·함축하다
 * 같은)은 한 줄로 합치고(1,190단어), 서로 다른 뜻(discretion의 분별·재량·입을 다물음 같은)은
 * 1·2·3번으로 나눴어요(324단어). 새 뜻을 지어내지 않고 있던 뜻만 다시 묶었어요.
 * v35는 퀴즈 유형을 늘렸어요 — 헷갈리는 단어 빈칸을 보기 없이 직접 쓰는 '빈칸 쓰기'(2지선다 → 회상),
 * 같은 문장을 보기 4개로 내는 '빈칸 고르기'(2지선다 찍기 1/2 → 1/4), 한국어 뜻을 보고 영단어를 쓰는
 * '단어 적기'(첫 글자 힌트). 종합 믹스는 고르기 위주로 섞고, ★ 보관함 빠른 퀴즈에 단어 적기를 넣었어요.
 * v36은 '기출 빈출'로 시작해도 매번 같은 단어만 맨 앞에 고정되지 않게 했어요 —
 * 기출 등급(examCount)은 유지하고 그 등급 안은 매번 섞으며, 최근에 띄운 단어(최대 90개)는
 * 다음 세션에서 뒤로 밀어요. 세션을 다 안 풀고 나가도 다음에는 다른 단어가 나와요.
 * 같은 김에 '헷갈리는 단어 비교 146묶음 · 회화·관용표현 · 접두사·어근'에도
 * 단어 카드와 같은 암기카드(앞면 → 뒤집기 → 모르겠어요/애매해요/알아요 + 진도 저장,
 * 미완료만 보기·섞기)를 붙였어요. 카드 진도는 state.subProg에 따로 쌓아 단어 통계는 안 건드려요.
 * v37은 암기카드 평가 버튼을 화면 아래 고정 바로 옮겨 해설이 길어도 바로 누를 수 있게 했어요.
 * v38은 접두사·어근 카드 뒷면에서 앞면과 겹치는 분해 칩을 덜어 냈어요.
 * v39는 네 가지를 한 번에 담았어요.
 *   ① 먼저 외우기 단축키를 암기카드와 똑같이 — Space/Enter/→ 뒤집기, 1 모르겠어요 · 2 애매해요 · 3 알아요(하단 고정 바).
 *   ② 먼저 외우기에서 알아요로 넘긴 단어는 state.preProg에 남겨 다음 먼저 외우기에서 확실히 빠지고,
 *      모름·애매는 다시 나와요. 같은 등급 안에서는 orderWords·최근 본 단어 뒤로 밀기가 그대로 적용돼요.
 *   ③ 먼저 외우기 풀을 진짜 빈출·독해/논리 핵심어로 — 기출 2곳 이상(최우선) + 기출 1곳·빈도 z≥3.0,
 *      기출 없는 단어와 극히 드문 난해어(z<2.8)는 먼저 외우기에서만 빼요(2,057단어).
 *   ④ ★ 안 외워지는 단어를 일반 복습·새 단어·빠른 퀴즈에서 완전 분리하고, 보관함에
 *      '🔬 집중 파헤치기'(깊게 뜯어보기 → 바로 확인 드릴 → 졸업)를 붙였어요.
 *   + 카드가 바뀔 때 발음 자동 재생(기본 켜짐, 헤더 🔊 버튼으로 끄고 켜기).
 * v40은 먼저 외우기 카드에도 메인 카드·퀴즈와 같은 '🚫 완전 외움 · 제외'를 붙였어요 —
 *   카드 버튼과 9 키(뒤집기 전/후 모두)로 state.known에 넣고 되돌리기 토스트를 띄운 뒤 바로 다음 카드로.
 *   0(★ 안 외움 담기)도 담으면 보관함으로 빠지고 다음 카드로 넘어가요.
 * v50은 '/' 또는 8 키로 '💡 암기팁(연상)만 보기'를 넣었어요 — 정답·어원·파생어·예문·평가 버튼 없이 연상만 토글되고,
 *   오늘 공부·먼저 외우기·빠른 퀴즈·실력 확인·헷갈리는 단어·접두사·집중 파헤치기 화면에서 똑같이 동작해요(입력 중인 답·포커스는 그대로).
 *   평가는 '모른다 · 안다' 두 개만 — '애매해요'를 없앴어요.
 *   세 칸을 완전히 나눠요: ✅ 아는 단어(state.known, 안다·9번) / 📕 모르는 단어(state.unknownBox, 먼저 외우기 모른다 1번) /
 *   ★ 안 외워지는 단어(state.star, 0번 — 그대로). 세 칸 모두 일반 복습·새 단어·빠른 퀴즈·먼저 외우기 풀에서 빠지고,
 *   각 칸에서만 따로 공부해요. 🕹 두 칸(★·📕)에서 공부하다 '안다'를 누르면 ✅ 아는 단어로 옮겨져요.
 *   바뀐 뒤 '안다'로 복습·문제에서 바로 빠지고, '모른다'는 📕 모르는 단어 칸에 담겨요.
 * v57은 6,808단어의 뜻을 품사 단위로 다시 세웠어요 — 동사·명사·형용사 뜻이 한 줄에
 *   뭉쳐 있던 것을 '1. 동사 / 2. 명사 / 3. 형용사' 순서의 번호 줄로 나누고,
 *   한쪽 품사 뜻만 있던 100여 단어(discipline·drift·implant·bear·project 등)에 빠진
 *   품사 뜻을 더했어요. 앞에 붙던 (동)·(명)·(형) 표시는 모두 걷어 냈어요.
 *   암기팁 빈칸 정답도 새 뜻에 맞춰 다시 만들었어요.
 *   + 아이패드 한글 IME: 채점 뒤 입력창을 잠그고, 다음 카드로 넘어갈 때 옛 입력창을
 *     비우고 blur()로 조합 세션을 끊은 뒤 새 입력창을 만들어, 직전 카드의 조합 잔여
 *     글자(예: '댕')가 새 빈칸에 찍히지 않게 했어요.
 * v59는 암기팁 빈칸에서 한글 조합 중 Enter·9·0·버튼을 눌러도 직전 카드의
 *   마지막 글자가 다음 빈칸에 딸려오지 않게, 조합이 끝난 뒤에 넘어가게 했어요.
 * v55는 홈 '학습 도구'에 🧩 암기팁 빈칸(tips.json, 6,808개)을 넣었어요 —
 *   암기팁 문장의 뜻 자리를 직접 채우고, 안다(9)·모른다(0)로 본체의 ✅·★ 칸에 바로 담겨요.
 *   채점은 넉넉하게(뜻 조각·어간·비슷한 말 인정, 흔한 말·반의어는 제외).
 * v180은 홈 '학습 도구'에 🎧 연속 듣기를 넣었어요 — 지금 홈 필터 범위(난이도·김영·배경지식 28·개념용어·
 *   기출 없는 단어 빼기)의 단어를 '기출 빌출' 순서로 영단어 → 대표 뜻 순서로 계속 읽어 줄니다.
 *   화면에는 지금 읽는 단어·뜻과 ⏸️/▶️ 단추 하나뿐이고, 안다·모른다 진도는 건드리지 않아요.
 * v197은 13,323단어의 뜻 표기를 MVP식으로 다시 세웠어요 —
 *   대표 뜻 하나만 mean에 짧게(평균 3.8자, 문장부호·쉼표 없음) 두고 나머지 뜻은 ms로 내렸어요.
 *   품사별 어미를 맞추고(형용사 ~한, 동사 ~하다/~시키다/~되다), 같은 계열(약화·악화·완화·강화·
 *   방해·비난·촉진·추정·감소·증가·시작·지지·경멸·짜증 등)의 표기를 한 단어로 모았어요.
 *   카드에서는 '대표 뜻 · 뜻2 · 뜻3'을 한 줄에 이어 붙여 보여 주고, 연속 듣기는 대표 뜻만 읽어요.
 *   암기팁 빈칸 채점은 tips.json의 x·ans를 그대로 써서 영향받지 않아요.
 * v198은 암기팁 빈칸 채점·정답 표시가 카드의 새 뜻(mean·ms)도 함께 인정하도록 맞췄어요.
 * v230은 문법 화면에 애플펜슬 필기 캔버스를 넣었어요.
 * v233은 📐 문법을 12테마 66규칙(모든 규칙에 영문 예문·해석·함정 포인트) + 실전 어법 127제
 *   (4지선다 77문항 추가)로 늘리고, 🔗 전치사 짝맞추기 탭(짝 105개 정리 + 빈칸 퀴즈 67문항)을
 *   새로 넣었어요. 필기 캔버스는 세 탭 모두에서 그대로 동작해요.
 *   먼저 외우기 앞면 하단 바는 📕 모름(0) / 뒤집어서 뜻 보기 / ✅ 아는 단어(9) 3칸으로 바꾸고,
 *   카드 안에 중복으로 있던 '완전 외움 · 제외' 버튼과 옛 안내 문구를 정리했어요.
 * v238은 카드에서 뜻을 앞 6줄까지 보여 줘요(그 뒤는 '외 N개 뜻' 한 줄) — 예전에는 앞 3줄만 보여서
 *   4번째 이후에 채운 반전 뜻이 화면에 안 나왔어요.
 * v237은 편입 기출 반전·2·3번 뜻을 전수 점검해 134개 단어에 159개 뜻을 채우고,
 *   잘려 있던 뜻 33곳(쉼표에서 끊긴 '(피부, 머리카락이) 흰' 같은 꼴)과 틀린 뜻 27곳을 바로잡았어요 —
 *   nurse(원한을 품다)·channel(노력을 돌리다)·press(강요하다)·term(관계)·mean(수단)·
 *   order(수도회·계급)·post(기둥·부임시키다)·promise(유망함)·subject(~하기 쉬운)·plastic(유연한)·
 *   minute(미세한)·cleave(달라붙다)·sanction(제재를 가하다)·merit(~할 만하다) 같은 뜻이에요.
 * v239은 뜻이 6줄을 넘던 23개 단어의 비슷한 뜻을 한 줄로 합쳐, 카드에 모든 뜻이 다 보이게 했어요.
 * v279는 캐시 정리 범위를 이 앱 캐시(tm-memo-*-memorization)로만 한정해 같은 오리진의
 * 다른 앱 캐시를 지우지 않고, precache 키를 실제 요청 URL(app.js?v=284 등)과 맞췄어요.
 * 오프라인 폴백은 화면 이동(navigate)에만 index.html을 주고, JSON·스크립트 요청에는
 * HTML을 주지 않아요. tips.json(4.47MB)은 precache하지 않고 첫 사용 때 런타임 캐시해요.
 * mp3는 캐시에 쌓지 않고 브라우저가 직접 받아요(용량·Range 요청 문제 방지).
 */
var CACHE = 'tm-memo-v284-memorization';
/* 이 앱 캐시만 골라 지우기 위한 접두사 패턴 (다른 앱 캐시 보존) */
var CACHE_OWN = /^tm-memo-v\d+-memorization$/;
/* 앱 셸: 설치 때 반드시 캐시 (새 버전이 빨리 켜지도록 작은 파일만 기다려요) */
/* precache 키는 실제 요청 URL과 똑같이 맞춰요 (쿼리까지 포함) */
var CORE = [
  'index.html', 'app.js?v=284', 'sw.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png'
];
/* 단어 데이터: 설치 때 CORE와 함께(같은 Promise.all 안에서) 캐시해요.
 * 한 파일이 실패해도 설치는 그대로 진행되고, 다음 접속의 fetch에서 다시 받아 갱신돼요. */
var DATA = ['words.json?v=284', 'words2.json?v=284', 'confusables.json?v=284', 'prefixes.json?v=284', 'idioms.json?v=284', 'clusters.json?v=284'];
/* tips.json은 4.47MB라 설치 때 받지 않아요 — 처음 열 때 network-first로 받아 런타임 캐시해요 */

function precache(cache, file) {
  return fetch(new Request(file, { cache: 'reload' })).then(function (res) {
    if (res && res.ok) return cache.put(file, res.clone());
  }).catch(function () {});
}

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      var files = CORE.concat(DATA);
      return Promise.all(files.map(function (f) { return precache(c, f); }));
    }).then(function () { return self.skipWaiting(); })
  );
});

/* 새 버전이 켜질 때: 옛 캐시를 지우고, 이미 열려 있던 화면은 한 번 새로고침해요.
 * (옛 캐시로 그려진 화면이 옛 words.json을 계속 보여 주는 걸 막아요.
 *  처음 설치일 때는 지울 옛 캐시가 없으니 새로고침하지 않아요.) */
self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      /* Cache Storage는 오리진 단위라, 이 앱의 옛 캐시만 지워요.
       * (예전에는 다른 학교 앱 캐시까지 전부 삭제했어요.)
       * 화면 새로고침은 앱 쪽 controllerchange 가드(홈/부팅 화면일 때만)가 맡아요 —
       * 문제 푸는 중에 강제 새로고침하지 않습니다. */
      var oldKeys = keys.filter(function (k) { return k !== CACHE && CACHE_OWN.test(k); });
      return Promise.all(oldKeys.map(function (k) { return caches.delete(k); }))
        .then(function () { return self.clients.claim(); });
    })
  );
});

/* network-first 대상: 앱 셸 + 단어 데이터 */
function isFresh(request) {
  if (request.mode === 'navigate') return true;
  var p = '';
  try { p = new URL(request.url).pathname; } catch (e) { return false; }
  return /(\/|^)(index\.html|app\.js|sw\.js|manifest\.webmanifest|words\.json|words2\.json|confusables\.json|prefixes\.json|idioms\.json|clusters\.json|tips\.json)$/.test(p);
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var sameOrigin = true;
  try { sameOrigin = new URL(req.url).origin === self.location.origin; } catch (err) { sameOrigin = false; }
  if (!sameOrigin) return;
  /* 음원 mp3는 캐시에 쌓지 않아요 (용량 압박·Range 요청) — 브라우저가 직접 받아요 */
  try { if (/\.mp3$/i.test(new URL(req.url).pathname)) return; } catch (err) {}

  if (isFresh(req)) {
    /* network-first: HTTP 캐시도 건너뛰고 서버의 최신 파일을 받아요 (새 배포가 바로 반영) */
    e.respondWith(
      fetch(req, { cache: 'no-store' }).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); }).catch(function () {});
        }
        return res;
      }).catch(function () {
        /* 쿼리 버전이 달라도 같은 파일이면 캐시를 써요 (오프라인 첫 재접속 대비) */
        return caches.match(req, { ignoreSearch: true }).then(function (hit) {
          if (hit) return hit;
          /* index.html 폴백은 화면 이동에만 — JSON·스크립트 요청에 HTML을 주면
           * 파싱 오류로 둔갑해 원인을 알 수 없어요. */
          if (req.mode === 'navigate') return caches.match('index.html', { ignoreSearch: true });
          return new Response('', { status: 504, statusText: 'Offline' });
        });
      })
    );
    return;
  }

  /* cache-first (아이콘 png만) */
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); }).catch(function () {});
        }
        return res;
      });
    })
  );
});
