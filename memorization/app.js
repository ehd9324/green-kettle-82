/* 단어 외우기 — 간격 반복 + 회상 우선 암기 앱 (오프라인 전용)
 * 연구 근거: Dunlosky 2013 / Karpicke & Roediger 2008 / Cepeda 2006·2008 /
 * Kim & Webb 2022 / Pashler 2005 / Mazza 2016 / Tinkham 1993·Nation 2000 /
 * González-Fernández & Webb 2024.
 * 모든 진도는 localStorage('memapp.v1')에만 저장돼요. 네트워크는 단어 파일 로딩과
 * 사용자가 직접 켠 기능(AI 튜터 Gemini API · BGM 음원)에만 써요.
 */
'use strict';

/* ---------- 시험 일정 ---------- */
var EXAMS = [
  { name: '국민대',   date: '2026-12-20' },
  { name: '건국대',   date: '2026-12-24' },
  { name: '경희대',   date: '2026-12-25' },
  { name: '세종대',   date: '2027-01-02' },
  { name: '숭실대',   date: '2027-01-05' },
  { name: '인하대',   date: '2027-01-08' },
  { name: '중앙대',   date: '2027-01-10' },
  { name: '동국대',   date: '2027-01-10' },
];
/* 간격(분): 10분 → 1일 → 3일 → 7일 → 시험 전날 최종 점검 */
var INTERVALS_MIN = [10, 1440, 4320, 10080];
var MASTER_SUCCESSES = 3;   /* 외웠다고 인정하려면 서로 다른 날 3번 성공 */
var LEECH_FAILS = 3;        /* 3번 틀리면 어려운 단어(leeches) */
/* 복습이 아무리 많이 쌓여도 새 단어는 고른 하루 목표(newPerDay) 그대로 냅니다.
 * (예전에는 복습 예상 200개를 넘으면 새 단어를 0개로 줄였는데, 그 상한을 없앴습니다.) */
var LS_KEY = 'memapp.v1';

/* 암기팁 '손쉬운 사용' 설정 — 켜면 보기 4개, 끄면 직접 입력 */
function isTqTouch() {
  try { return localStorage.getItem('memapp.tqTouch') !== '0'; } catch (e) { return true; }
}
function setTqTouch(on) {
  try { localStorage.setItem('memapp.tqTouch', on ? '1' : '0'); } catch (e) {}
}
var THEME_KEY = 'memapp.theme';

/* ---------- 날짜/시간 유틸 (순수 함수: 테스트 가능) ---------- */
function dayStr(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function parseDay(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
/* 목표 대학: state.targetExam이 'auto'면 가장 가까운 시험, 아니면 고른 대학 시험 */
function examByName(name) {
  for (var i = 0; i < EXAMS.length; i++) { if (EXAMS[i].name === name) return EXAMS[i]; }
  return null;
}
function targetExamName() {
  var t = (typeof state !== 'undefined' && state && state.targetExam) || 'auto';
  return examByName(t) ? t : 'auto';
}
function examTs(item) {
  var d = parseDay(item.date); d.setHours(9, 0, 0, 0);
  return d.getTime();
}
function nearestExam(now) {
  var target = targetExamName();
  if (target !== 'auto') {
    var picked = examByName(target);
    return { name: picked.name, date: picked.date, ts: examTs(picked) };
  }
  for (var i = 0; i < EXAMS.length; i++) {
    var d = parseDay(EXAMS[i].date); d.setHours(9, 0, 0, 0);
    if (d.getTime() >= now.getTime() - 86400000) return { name: EXAMS[i].name, date: EXAMS[i].date, ts: d.getTime() };
  }
  var last = EXAMS[EXAMS.length - 1]; var dd = parseDay(last.date); dd.setHours(9, 0, 0, 0);
  return { name: last.name, date: last.date, ts: dd.getTime() };
}
/* D-day는 헤더·홈 배너·대학 정보 화면이 모두 이 달력 날짜 차이 하나로 계산해요.
 * (예전에는 헤더가 '시험 시각까지 남은 시간 올림'이라 하루 더 크게 나왔고,
 *  정보 화면 배지는 하드코딩이라 날짜가 지나면 어긋났어요.) */
function examDayDiff(dateStr, now) {
  var a = parseDay(dateStr);
  var b = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((a.getTime() - b.getTime()) / 86400000);
}
function daysUntilExam(now) {
  var ex = nearestExam(now);
  return Math.max(0, examDayDiff(ex.date, now));
}
function isCramMode(now) {
  var ex = nearestExam(now);
  var d = examDayDiff(ex.date, now);
  return d >= 0 && d <= 14;   /* 시험이 이미 지났으면 벼락치기 모드를 유지하지 않아요 */
}
function sleepNudgeNeeded(now) { return false; }
function isEvening(now) { return now.getHours() >= 18; }

/* 다음 복습 시각: 단계별 간격, 시험 날짜를 넘지 않게 자름 */
function nextDue(nowMs, step, examTs) {
  var due;
  var examAhead = examTs && examTs > nowMs;
  if (step >= INTERVALS_MIN.length) {
    /* 마지막 단계: 시험 전날. 시험이 이미 지났으면 가장 긴 간격(7일)을 상한으로 써요
     * (과거 시험 전날로 잡으면 due가 과거가 돼 즉시 재출제 루프가 됩니다). */
    due = examAhead ? examTs - 86400000 : nowMs + INTERVALS_MIN[INTERVALS_MIN.length - 1] * 60000;
  } else {
    due = nowMs + INTERVALS_MIN[step] * 60000;
  }
  if (examAhead && due > examTs - 3600000) due = examTs - 3600000; /* 시험 1시간 전이 한계 */
  if (due <= nowMs) due = nowMs + 10 * 60000;   /* 어떤 경우에도 과거 due는 만들지 않아요 */
  return due;
}
/* 맞힌(알아요) 단어는 같은 날 다시 나오지 않아요.
 * 다음 복습은 아무리 짧은 간격이어도 '내일 오전 9시(KST)'보다 빠르지 않게 잡아요.
 * (새벽 1시에 맞혀도 그날 밤이 아니라 다음 날 아침 9시에 다시 봐요.) */
function nextMorningMs(nowMs) {
  var d = new Date(nowMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 9, 0, 0, 0).getTime();
}
/* 성공했을 때의 다음 복습 = 간격 반복 값과 '내일 오전 9시' 중 늦은 쪽.
 * 시험이 내일 9시보다 먼저면(시험 전날 밤)에는 시험 1시간 전 확인을 그대로 둬요. */
function successDue(now, step) {
  var ex = nearestExam(now);
  var due = nextDue(now.getTime(), step, ex.ts);
  var floor = nextMorningMs(now.getTime());
  /* 시험이 내일 9시보다 먼저면(시험 전날 밤) 시험 1시간 전 확인을 그대로 둬요.
   * 시험이 이미 지났으면 내일 아침 하한을 그대로 적용해요. */
  if (ex.ts <= now.getTime() || floor <= ex.ts - 3600000) due = Math.max(due, floor);
  return due;
}
function isMastered(p) {
  if (!p) return false;
  var days = {};
  (p.succDays || []).forEach(function (d) { days[d] = 1; });
  return Object.keys(days).length >= MASTER_SUCCESSES;
}
function isLeech(p) { return !!p && (p.fails || 0) >= LEECH_FAILS; }

/* ---------- 풀기 전 어원 힌트 ----------
 * 암기팁(tip)은 '어원 … → 정답' 꼴이라서 그대로 보여 주면 답이 새요.
 * 풀기 전에는 어원(접두사·어근)만 남기고, 정답이 되는 뒷부분(→ · — · =)을 자른 뒤
 * 앞부분에 남은 정답 낱말과 그 낱말이 든 주해(괄호)도 걸러요.
 * 남는 어원이 없으면 ''를 돌려주고, 그때는 경고 줄만 띄웁니다. */
var ETYM_CUT = /\s*(?:→|->|—|–|⇒|=)\s*/;
/* 풀기 전에 걸러야 할 낱말: 뜻에 흔히 붙는 군더더기 말은 빼고, 가르는 말만 남겨요 */
var HINT_STOP = {
  '있다': 1, '있는': 1, '없는': 1, '같은': 1, '하는': 1, '되는': 1, '위한': 1, '대한': 1,
  '관한': 1, '매우': 1, '아주': 1, '정도': 1, '것이': 1, '것을': 1, '무언': 1, '어떤': 1
};
function hintLeakTokens(entry) {
  var list = [((entry && entry.mean) || '')].concat((entry && entry.ms) || []);
  var src = list.join(' ');
  var raw = src.match(/[가-힣]{2,}/g) || [];
  var t = raw.filter(function (x) { return !HINT_STOP[x]; });
  /* 뜻이 한 글자("짐"·"황"·"숨")면 그 한 글자도 답이에요 */
  list.forEach(function (m) {
    var run = String(m || '').match(/[가-힣]+/g) || [];
    if (run.length === 1 && run[0].length === 1) t.push(run[0]);
  });
  /* '현상들'처럼 꼬리가 붙었거나 '비관적인'처럼 어미가 붙은 말은 어간으로도 걸러요 */
  var stems = [];
  t.slice().forEach(function (x) {
    var stem = x.replace(/(들|적인|적|하다|한|히|스러운|스러|이다)$/, '');
    if (stem.length >= 2 && stem !== x && !HINT_STOP[stem]) stems.push(stem);
    if (x.length >= 4) { var p3 = x.slice(0, 3); if (!HINT_STOP[p3]) stems.push(p3); }
  });
  return t.concat(stems).sort(function (a, b) { return b.length - a.length; });
}
function balancePair(s, open, close) {
  var o = s.split(open).length - 1, c = s.split(close).length - 1;
  while (o > c) { var i = s.lastIndexOf(open); s = s.slice(0, i) + s.slice(i + 1); o--; }
  while (c > o) { var j = s.lastIndexOf(close); s = s.slice(0, j) + s.slice(j + 1); c--; }
  return s;
}
function balanceQuotes(s, ch) {
  if ((s.split(ch).length - 1) % 2 === 0) return s;
  var i = s.lastIndexOf(ch);
  return s.slice(0, i) + s.slice(i + 1);
}
function etymHintOnly(entry) {
  var tip = String((entry && entry.tip) || '').trim();
  if (!tip) return '';
  var m = tip.match(ETYM_CUT);
  var out = (m ? tip.slice(0, m.index) : tip).trim();
  var toks = hintLeakTokens(entry);
  /* 1) 정답 낱말이 든 주해는 괄호째로 뺐다: optimum(가장 좋은) 같은 어원 주해는 남겨요 */
  for (var pass = 0; pass < 4; pass++) {
    var prev = out;
    out = out.replace(/\(([^()]*)\)/g, function (all, body) {
      for (var i = 0; i < toks.length; i++) { if (body.indexOf(toks[i]) > -1) return ''; }
      return all;
    });
    if (out === prev) break;
  }
  /* 2) 그래도 남은 정답 낱말은 지우고, 빈 접속 기호·깨진 괄호를 정리해요 */
  toks.forEach(function (t) { out = out.split(t).join(''); });
  out = out.replace(/\s+/g, ' ').replace(/\s*([+·,])\s*(?=[+·,]|$)/g, '');
  out = balancePair(out, '(', ')');
  out = balanceQuotes(out, "'");
  out = out.replace(/([A-Za-z)\]])\s*(?:에서|으로|부터|의|로|에)\s*$/, '$1');
  out = out.replace(/^[\s,;+·\-—–「」]+|[\s,;+·\-—–「」]+$/g, '');
  /* 어원 글자(라틴·영어)가 하나도 없으면 어원 힌트로 볼 수 없어요 */
  if (!/[A-Za-z]/.test(out) || out.length < 2) return '';
  /* 마지막 잠금장치: 정답 낱말이 한 개라도 남았으면 어원 줄을 아예 안 띄워요 */
  for (var k = 0; k < toks.length; k++) { if (out.indexOf(toks[k]) > -1) return ''; }
  return out;
}

/* ---------- 답 채점 (한국어 뜻, 관대하게) ---------- */
function normKo(s) {
  return (s || '').toLowerCase().replace(/[\s·.,!?~()\[\]"'“”…\-:;\/]/g, '');
}
/* 한국어 어미·조사 떼기 (유도리 있는 채점)
 * '명백한'·'명백하다' → '명백', '보존하다' → '보존', '신중히' → '신중'.
 * 활용형이 조금 달라도 같은 뜻이면 맞게 채점하려고 써요. 어근이 2글자 이상 남을 때만 뗍니다. */
var KO_ENDINGS = [
  '스러운', '스럽게', '스러워', '스럽다', '스러움',
  '적으로', '적인', '적',
  '하게', '하기', '하는', '하던', '하다', '한다', '하여', '해서', '하며', '하지', '했던', '했다', '했음',
  '시키다', '시키는', '시킨', '시켜',
  '되다', '된다', '되는', '되어',
  '한', '할', '함', '됨', '된', '될',
  '히',
  /* 조사 */
  '으로서', '으로써', '에서', '에게', '부터', '까지', '보다', '처럼', '마다',
  '으로', '을', '를', '은', '는', '이', '가', '에', '의', '로', '와', '과', '도', '만'
];
function koStem(s) {
  var t = normKo(s);
  if (!t) return '';
  for (var pass = 0; pass < 3; pass++) {
    var cut = false;
    for (var i = 0; i < KO_ENDINGS.length; i++) {
      var suf = KO_ENDINGS[i];
      if (t.length - suf.length < 2) continue;                 /* 어근 2글자 이상 남을 때만 */
      if (t.slice(t.length - suf.length) === suf) { t = t.slice(0, t.length - suf.length); cut = true; break; }
    }
    if (!cut) break;
  }
  return t;
}
/* 두 한국어 표현이 같은 뜻인가 — 완전일치 / 포함 / 어근 일치 */
function koMatch(typed, target) {
  var ta = normKo(typed), tb = normKo(target);
  if (!ta || !tb) return false;
  if (ta === tb) return true;                                   /* 한 글자 뜻도 완전일치는 인정 */
  if (ta.length < 2 || tb.length < 2) return false;              /* 한 글자 우연 일치는 막아요 */
  if (ta.indexOf(tb) !== -1 || tb.indexOf(ta) !== -1) return true;
  var sa = koStem(typed), sb = koStem(target);
  if (sa === sb) return true;
  if (sa.length >= 2 && sb.length >= 2 && (sa.indexOf(sb) !== -1 || sb.indexOf(sa) !== -1)) return true;
  return false;
}
function checkAnswer(typed, entry) {
  if (!entry) return false;
  var tn = normKo(typed);
  if (!tn) return false;
  /* '하다'·'것' 처럼 뜻이 없는 토막만 적은 건 정답으로 치지 않아요 */
  if (STOP_TOKENS[tn] || STOP_TOKENS[koStem(typed)]) return false;
  var cands = [entry.mean].concat(entry.ms || []);
  (entry.syn || []).forEach(function (s) { if (s && s[1]) cands.push(s[1]); });
  for (var i = 0; i < cands.length; i++) {
    var c = cands[i];
    if (!c) continue;
    if (koMatch(typed, c)) return true;
    /* 뜻을 이루는 낱말 단위로도 비교 ('보존(하다)' → '보존') */
    var tokens = String(c).split(/[,，、/()·;:\s]+/);
    for (var j = 0; j < tokens.length; j++) {
      var tok = normKo(tokens[j]);
      if (tok.length < 2 || STOP_TOKENS[tok]) continue;
      if (koMatch(typed, tokens[j])) return true;
    }
  }
  return false;
}
function checkSense2(typed, entry) {
  if (!entry || !entry.ms || !entry.ms.length) return false;
  var tn2 = normKo(typed);
  if (!tn2) return false;
  if (STOP_TOKENS[tn2] || STOP_TOKENS[koStem(typed)]) return false;
  var target = String(entry.ms[0]).replace(/^\s*\([^)]*\)\s*/, '');
  if (koMatch(typed, target)) return true;
  var tokens = target.split(/[,，、/()·\s]+/);
  for (var k = 0; k < tokens.length; k++) {
    var tok = normKo(tokens[k]);
    if (tok.length < 2 || STOP_TOKENS[tok]) continue;
    if (koMatch(typed, tokens[k])) return true;
  }
  return false;
}

/* ---------- 뜻 비교 도구 (객관식 오답 보기용) ---------- */
/* 무의미하게 겹치는 낱말은 빼고, 뜻을 가르는 핵심 낱말만 비교해요. */
var STOP_TOKENS = {
  '하다': 1, '되다': 1, '시키다': 1, '하게': 1, '하기': 1, '하는': 1, '되는': 1, '함': 1,
  '것': 1, '수': 1, '있는': 1, '없는': 1, '그': 1, '이': 1, '저': 1, '더': 1, '잘': 1, '못': 1,
  '안': 1, '매우': 1, '아주': 1, '정도': 1, '대한': 1, '관한': 1, '위한': 1,
  '스러운': 1, '스럽게': 1, '적인': 1, '적': 1, '이다': 1, '있게': 1, '없게': 1
};
function meaningTokens(s) {
  var raw = String(s == null ? '' : s).split(/[,，、/()·;:\s]+/);
  var out = [];
  for (var i = 0; i < raw.length; i++) {
    var t = normKo(raw[i]);
    if (t.length >= 2 && !STOP_TOKENS[t]) out.push(t);
  }
  return out;
}
/* 두 뜻이 사실상 같은가: 완전 일치하거나, 핵심 낱말이 하나라도 겹치면 같은 뜻으로 봐요. */
function meaningClash(a, b) {
  var na = normKo(a), nb = normKo(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  var ta = meaningTokens(a), tb = meaningTokens(b);
  for (var i = 0; i < ta.length; i++) {
    if (tb.indexOf(ta[i]) !== -1) return true;
  }
  return false;
}
/* 어떤 단어의 모든 뜻(대표 뜻 + 두 번째 뜻 + 유의어 뜻) */
function entryMeanings(entry) {
  var list = [entry.mean].concat(entry.ms || []);
  (entry.syn || []).forEach(function (s) { if (s && s[1]) list.push(s[1]); });
  return list.filter(function (x) { return !!x; });
}
/* 후보 뜻이 이 단어의 뜻과 겹치는가 (어느 하나라도) */
function clashesWithEntry(text, entry) {
  var list = entryMeanings(entry);
  for (var i = 0; i < list.length; i++) {
    if (meaningClash(text, list[i])) return true;
  }
  return false;
}

/* ---------- 헷갈리는 단어 묶음 (syn/ant으로 연결된 단어들) ---------- */
function buildGroups(words) {
  var byWord = {};
  words.forEach(function (w) { byWord[w.w.toLowerCase()] = w; });
  var groups = {};
  words.forEach(function (w) {
    var key = w.w.toLowerCase();
    var members = {};
    (w.syn || []).concat(w.ant || []).forEach(function (s) {
      var m = (s[0] || '').toLowerCase();
      if (byWord[m]) members[m] = 1;
    });
    groups[key] = Object.keys(members);
  });
  /* 역방향 연결 추가 */
  Object.keys(groups).forEach(function (k) {
    groups[k].forEach(function (m) {
      if (groups[m] && groups[m].indexOf(k) === -1) groups[m].push(k);
    });
  });
  return groups;
}

/* ---------- 난이도 ----------
 * 단어마다 붙은 z(Wordfreq Zipf 빈도)와 기출 겹침 수로 난이도를 나눠요.
 *   z ≥ 3.6                      → basic  기초·필수 (일상에서 자주 보는 단어)
 *   z < 3.0 또는 대학 기출 3개 이상 → hard   고난도·편입 핵심
 *   그 사이                       → mid    중급·실전
 * 근거: z(Wordfreq)는 실제 영어 사용 빈도, 기출 겹침은 여러 학교가 같은 단어를 냈다는 뜻이에요.
 */
/* 기출로 인정하는 학교 태그. 2026-12-10에 past-papers/data의 실제 기출 14개 대학 어휘를
 * 단어장에 반영하면서, 지원선 7개교 밖 대학(단국·이화·가천·한양·홍익·외대·서강·숙명·성균관·서울시립)의
 * 태그도 기출로 세도록 늘렸어요. (ssu=숭실, skku=성균관) */
var UNIV_SRC = { dongguk: 1, konkuk: 1, khu: 1, sejong: 1, cau: 1, inha: 1, ssu: 1,
  dankook: 1, ewha: 1, gachon: 1, hanyang: 1, hongik: 1, hufs: 1, sogang: 1, sookmyung: 1, skku: 1, uos: 1, kimyoung: 1,
  kookmin: 1 /* 국민대 — 아직 데이터에 태그가 없지만, 태깅되면 바로 기출로 세도록 미리 등록 */ };
/* 같은 대학의 다른 표기(영문 풀네임·한글)를 대표 태그로 정규화해요.
 * 데이터의 src를 고치지 않아도 soongsil/ssu 같은 이중 표기가 한 학교로 세어지고,
 * 별칭만 가진 단어가 기출 풀에서 빠지지 않아요. */
var UNIV_ALIAS = { soongsil: 'ssu', '숭실': 'ssu', sungkyunkwan: 'skku', '성균': 'skku', '성균관': 'skku',
  '홍익': 'hongik', '가천': 'gachon', '한양': 'hanyang', '단국': 'dankook', '서강': 'sogang',
  '외대': 'hufs', '숙명': 'sookmyung', '이화': 'ewha', '중앙': 'cau', '시립': 'uos', '서울시립': 'uos',
  '국민': 'kookmin', '국민대': 'kookmin', '경희': 'khu', '건국': 'konkuk', '인하': 'inha',
  '동국': 'dongguk', '세종': 'sejong' };
function univCanon(tag) { return UNIV_ALIAS[tag] || tag; }
var TIER_LABEL = { basic: '필수', hard: '고급', expl: '용어' };
var DIFFICULTIES = [
  { id: 'all', label: '전체' },
  { id: 'basic', label: '필수' },
  { id: 'hard', label: '고급' },
  { id: 'expl', label: '용어' }
];
function isExplWord(entry) { return !!(entry && entry.expl); }
function explCount() {
  var n = 0;
  for (var i = 0; i < WORDS.length; i++) if (isExplWord(WORDS[i])) n++;
  return n;
}
/* 독해 배경지식 1~26 주제(학원에서 정리한 259단어) — 단어마다 bg:[주제 번호]가 붙어 있어요.
 * 난이도(z·기출)와 별개로 '배경지식 28'만 모아서 볼 수 있게 하는 묶음이에요. */
var BG_TOPICS = {
  1: '확증편향', 2: '손실회피', 3: '매몰비용의 오류', 4: '넛지 vs 프레이밍 효과',
  5: '동조현상 vs 방관자 효과', 6: '공리주의 vs 의무론', 7: '문화상대주의 vs 자문화중심주의',
  8: '합리주의 vs 경험주의', 9: '개인주의 vs 집단주의', 10: '자본주의 vs 사회주의',
  11: '낙관주의 vs 비관주의', 12: '모더니즘 vs 포스트모더니즘', 13: '보편주의 vs 상대주의',
  14: '이민·배제·다양성', 15: '홀로코스트·전체주의·아이히만 재판', 16: '대중문화·사생활·팬덤',
  17: '세계화·정체성·국수주의', 18: '패러다임 쉬프트', 19: '고정관념·편견·차별',
  20: '근대·현대 사상과 AI 비판', 21: 'AI 불안과 인간 개입', 22: '안락사 찬반',
  23: '사형제도 찬반', 24: '낙태 찬반', 25: '난민 수용 찬반', 26: '양보하고 반박하기'
};
function isBgWord(entry) { return !!(entry && entry.bg && entry.bg.length); }
function bgTopicTitle(ids) {
  return (ids || []).map(function (id) { return BG_TOPICS[id] || ('주제 ' + id); }).join(' · ');
}
function bgCount() {
  var n = 0;
  for (var i = 0; i < WORDS.length; i++) { if (isBgWord(WORDS[i])) n++; }
  return n;
}
var ORDERS = [
  { id: 'week', label: '일주일 집중' },
  { id: 'freq', label: '기출 빈출' },
  { id: 'easy-first', label: '쉬운 순서' },
  { id: 'hard-first', label: '고난도부터' },
  { id: 'random', label: '랜덤' }
];
/* 빠른 퀴즈 유형·문항 수 — 0은 '전체'(지금 범위·유형에서 낼 수 있는 만큼 끝까지)예요 */
var QUIZ_TYPES = ['mean', 'write', 'spell', 'syn', 'conf', 'conf4', 'mix'];
var QUIZ_ALL = 0;
/* conf4 = 헷갈리는 단어 빈칸을 보기 4개 중에서 고르기, conf = 같은 빈칸을 보기 없이 직접 쓰기
 * (390px 폭에서 7개 버튼이 한 줄에 안 들어가므로 버튼 이름은 짧게 '빈칸 고르기'·'빈칸 쓰기'로 둬요.
 *  설명은 아래 HINT가 맡아요.) */
var QUIZ_TYPE_LABEL = { mean: '뜻 고르기', write: '뜻 적기', spell: '단어 적기', syn: '동의어',
  conf: '빈칸 쓰기', conf4: '빈칸 고르기', mix: '종합 믹스',
  mixw: '섞어서', blank: '대화 빈칸' };
var QUIZ_TYPE_HINT = {
  mean: '영단어를 보고 한국어 뜻을 골라요',
  write: '영단어를 보고 한국어 뜻을 직접 적어요. 핵심 뜻만 적어도 맞아요',
  spell: '한국어 뜻을 보고 영단어를 직접 써요. 막히면 첫 글자 힌트를 봐요',
  syn: '밑줄 친 단어와 뜻이 가장 가까운 영어 단어를 골라요',
  conf: '헷갈리는 단어 — 문장 빈칸에 알맞은 단어를 보기 없이 직접 써요',
  conf4: '헷갈리는 단어 — 문장 빈칸에 알맞은 단어를 4개 중에서 골라요',
  mix: '뜻 고르기·동의어·빈칸 고르기를 섞어서 나와요'
};
var QUIZ_COUNTS = [10, 20, 30, 50, 100, QUIZ_ALL];
function quizCountLabel(n) { return n === QUIZ_ALL ? '전체' : n + '문제'; }
function examCount(entry) {
  /* 별칭을 정규화한 뒤 학교 단위로 중복 없이 세요 (soongsil+ssu = 숭실 1곳) */
  var seen = {}, src = (entry && entry.src) || [];
  for (var i = 0; i < src.length; i++) {
    var c = univCanon(src[i]);
    if (UNIV_SRC[c]) seen[c] = 1;
  }
  return Object.keys(seen).length;
}
/* '기출 없는 단어 빼기': 켜면 대학 기출 태그가 없는 단어를 새 단어·퀴즈 후보에서 빼요.
 * 이미 학습 기록(state.prog)이 있는 단어는 복습 목록에서 빼지 않아요 (진도 유지).
 * 저장값이 없으면(예전 진도) 켜진 것으로 봐요. */
function examOnly() { return state.examOnly !== false; }
function hasExamTag(entry) { return examCount(entry) > 0; }

/* ---------- 일주일 집중 우선순위 ----------
 * 1순위: 기출 3곳 이상 겹침 또는 지원교 2곳 이상 겹침 (핵심어 약 1,100개)
 * 2순위: 경희·숭실·건국 기출 빈출어
 * 3순위: 반대 방향 쌍 (반의어가 단어장에 있고 양쪽 다 기출 태그 보유)
 * 4순위: 나머지 지원교(중앙·국민·인하)·타 대학 기출
 * 5순위: 김영·학원·top5, 6순위: 그 외
 * 학교 가중치는 지원 우선순위 경희>숭실>중앙>건국>국민>인하 순이에요.
 * 진도 키(단어)는 바꾸지 않고 순서·풀 구성만 바꿔요. */
var TARGET_WEIGHT = { khu: 6, ssu: 5, cau: 4, konkuk: 3, kookmin: 2, inha: 1 };
function canonSrcSet(entry) {
  var out = {}, src = (entry && entry.src) || [];
  for (var i = 0; i < src.length; i++) out[univCanon(src[i])] = 1;
  return out;
}
function targetCount(entry) {
  var set = canonSrcSet(entry), n = 0;
  for (var k in TARGET_WEIGHT) if (set[k]) n++;
  return n;
}
function targetWeight(entry) {
  var set = canonSrcSet(entry), n = 0;
  for (var k in TARGET_WEIGHT) if (set[k]) n += TARGET_WEIGHT[k];
  return n;
}
function antPartners(entry) {
  var out = [], ant = (entry && entry.ant) || [];
  for (var i = 0; i < ant.length; i++) {
    var w = Array.isArray(ant[i]) ? ant[i][0] : ant[i];
    var p = (typeof BY_WORD !== 'undefined') ? BY_WORD[String(w || '').toLowerCase()] : null;
    if (p) out.push(p);
  }
  return out;
}
function isOppositePairWord(entry) {
  if (!entry || examCount(entry) < 1) return false;
  var ps = antPartners(entry);
  for (var i = 0; i < ps.length; i++) if (examCount(ps[i]) >= 1) return true;
  return false;
}
function weekTier(entry) {
  if (!entry) return 6;
  var set = canonSrcSet(entry);
  if (examCount(entry) >= 3 || targetCount(entry) >= 2) return 1;
  if (set.khu || set.ssu || set.konkuk) return 2;
  if (isOppositePairWord(entry)) return 3;
  if (targetCount(entry) >= 1 || examCount(entry) >= 1) return 4;
  if (set.kimyoung || set.academy || set.top5) return 5;
  return 6;
}
function weekScore(entry) {
  var cluster = (typeof CL_BY_WORD !== 'undefined' && entry && CL_BY_WORD[String(entry.w || '').toLowerCase()]) ? 2 : 0;
  return examCount(entry) * 10 + targetWeight(entry) + cluster + sortZipf(entry);
}
function weekCompare(x, y) {
  var d = weekTier(x) - weekTier(y);
  if (d) return d;
  d = weekScore(y) - weekScore(x);
  if (d) return d;
  d = sortZipf(y) - sortZipf(x);           /* 같은 등급이면 자주 쓰는(쉬운) 단어 먼저 */
  if (d) return d;
  return ((x && x.num) || 0) - ((y && y.num) || 0);
}
function isWeekWord(entry) { return weekTier(entry) <= 3; }
function weekTierStats() {
  var out = { 1: { total: 0, left: 0 }, 2: { total: 0, left: 0 }, 3: { total: 0, left: 0 } };
  for (var i = 0; i < WORDS.length; i++) {
    var w = WORDS[i], t = weekTier(w);
    if (t > 3) continue;
    out[t].total++;
    var k = String(w.w).toLowerCase();
    if ((state.prog && state.prog[k]) || isKnown(k) || isStarred(k) || isUnknownBoxed(k)) continue;
    out[t].left++;
  }
  return out;
}
function weekTodayNew() {
  var today = todayStr(), n = 0;
  Object.keys(state.prog || {}).forEach(function (k) {
    var p = state.prog[k];
    if (p && p.introduced === today && BY_WORD[k] && isWeekWord(BY_WORD[k])) n++;
  });
  return n;
}
/* 반대 방향 쌍 목록 (중복 제거, 우선순위 순) */
function oppositePairs(limit) {
  var seen = {}, out = [];
  var sorted = WORDS.slice().sort(weekCompare);
  for (var i = 0; i < sorted.length && out.length < (limit || 200); i++) {
    var e = sorted[i];
    if (!isWeekWord(e)) continue;
    var ps = antPartners(e);
    for (var j = 0; j < ps.length; j++) {
      var a = String(e.w).toLowerCase(), b = String(ps[j].w).toLowerCase();
      var key = a < b ? a + '|' + b : b + '|' + a;
      if (seen[key]) continue;
      seen[key] = 1;
      out.push([e, ps[j]]);
      break;
    }
  }
  return out;
}
function examWordCount() {
  var n = 0;
  for (var i = 0; i < WORDS.length; i++) { if (hasExamTag(WORDS[i])) n++; }
  return n;
}
function wordZipf(entry) {
  if (!entry) return 0;
  if (typeof entry.z === 'number') return entry.z;
  /* z(빈도)가 없는 예전 단어 파일용 근사값 — 지금 단어 파일에는 모든 단어에 z가 있어요 */
  var r = entry.rank || 0;
  return r < 1638 ? 3.8 : (r < 3275 ? 3.2 : 2.6);
}
/* z=0은 빈도 0이 아니라 결측 인코딩이라, 정렬에서는 중앙값(약 3.13)으로 대체해요.
 * (그대로 쓰면 결측 232개가 '가장 어려운 단어'로 hard-first 맨 앞에 몰립니다.
 *  난이도 분류(tierOf)는 기존대로 둬서 출제 범위가 갑자기 바뀌지 않게 해요.) */
function sortZipf(entry) {
  var z = wordZipf(entry);
  return z > 0 ? z : 3.13;
}
function tierOf(entry) {
  if (!entry) return 'basic';
  if (entry.expl) return 'expl';
  var z = wordZipf(entry);
  if (z >= 3.1) return 'basic';
  return 'hard';
}
function isKimyoungWord(entry) {
  var src = (entry && entry.src) || [];
  return src.indexOf('kimyoung') !== -1;
}
function kyCount() {
  var n = 0;
  for (var i = 0; i < WORDS.length; i++) if (isKimyoungWord(WORDS[i])) n++;
  return n;
}
function tierMatch(entry, diff) {
  if (!diff || diff === 'all') return true;
  if (diff === 'bg28') return isBgWord(entry);   /* 배경지식 28: 주제 태그가 붙은 단어만 */
  if (diff === 'kimyoung') return isKimyoungWord(entry);
  if (diff === 'week') return isWeekWord(entry);   /* 일주일 집중: 1~3순위 풀만 */
  return tierOf(entry) === diff;
}
function diffLabel(id) {
  if (id === 'bg28') return '배경지식 28';
  if (id === 'kimyoung') return '김영편입 집중';
  if (id === 'week') return '일주일 집중';
  for (var i = 0; i < DIFFICULTIES.length; i++) { if (DIFFICULTIES[i].id === id) return DIFFICULTIES[i].label; }
  return '전체';
}
function diffHint(id) {
  if (id === 'basic') return '초급 + 실전 통합 · 자주 쓰이는 필수 단어';
  if (id === 'hard') return '빈도가 낮거나 변별력으로 나오는 고급 단어';
  if (id === 'expl') return '철학·과학·의학·시사 개념 및 용어 상세 설명';
  if (id === 'bg28') return '주제 1~26 · 지금 단어장에 있는 배경지식 ' + bgCount() + '단어';
  if (id === 'kimyoung') return '김영편입 모의고사 8회분 실제 출제 전체 어휘';
  if (id === 'week') return '1순위 기출 겹침 핵심어 → 2순위 경희·숭실·건국 빈출 → 3순위 반대 방향 쌍 순서로 나와요';
  return '모든 단어';
}
/* 고른 난이도의 전체/남은(아직 안 본) 단어 수 */
function poolStats(diff) {
  var total = 0, left = 0;
  for (var i = 0; i < WORDS.length; i++) {
    var w = WORDS[i];
    if (!tierMatch(w, diff)) continue;
    if (examOnly() && !hasExamTag(w)) continue;   /* 기출 없는 단어 빼기 — 남은 수·전체 수도 같이 줄여요 */
    total++;
    var k = String(w.w).toLowerCase();
    if ((state.prog && state.prog[k]) || isKnown(k) || isStarred(k) || isUnknownBoxed(k)) continue;   /* ★·📕 담은 단어는 일반 학습에서 빼요 */
    left++;
  }
  return { total: total, left: left };
}

/* ---------- 최근에 화면에 띄운 단어 (출제 순서 회전용) ----------
 * '기출 빈출'로 시작해도 매 세션 같은 단어만 맨 앞에 고정되지 않게, 최근에 띄운 단어는
 * 다음 세션에서 뒤로 밀아요. 세션을 끝까지 안 풀고 나가거나(진도에 안 남아도),
 * 애매함·틀림으로 진도가 남아도 '방금 본 단어가 바로 또 첫 카드'로 나오지 않아요.
 * 진도(state.prog·known)와는 완전히 따로 두는 가벼운 목록이에요 — 통계는 건드리지 않아요. */
var RECENT_MAX = 90;
function recentList() { return (state && Array.isArray(state.recent)) ? state.recent : []; }
function isRecentlyShown(key) {
  var k = String(key || '').toLowerCase();
  if (!k) return false;
  return recentList().indexOf(k) !== -1;
}
function markShown(key) {
  var k = String(key || '').toLowerCase();
  if (!k) return;
  if (!Array.isArray(state.recent)) state.recent = [];
  var at = state.recent.indexOf(k);
  if (at !== -1) state.recent.splice(at, 1);
  state.recent.unshift(k);
  if (state.recent.length > RECENT_MAX) state.recent.length = RECENT_MAX;
  saveRecentSoon();
}
/* 카드를 그릴 때마다 저장하면 무거우니 살짝 모아서 한 번만 저장해요 (답하면 어차피 저장돼요) */
var _recentSaveT = null;
function saveRecentSoon() {
  if (_recentSaveT) return;
  _recentSaveT = setTimeout(function () { _recentSaveT = null; saveState(state); }, 600);
}

/* ---------- 출제 순서 ----------
 * 기출 빈출(freq) = 대학 기출에 많이 나온 단어부터 / 고난도부터 = 빈도 낮은(z 작은) 단어부터 /
 * 랜덤 = 섞기.
 * 예전에는 freq가 examCount → wordZipf → rank로 '완전 고정 정렬'이라서, 세션을 다 풀지 않고
 * 나가면 매번 똑같은 상위 단어가 맨 앞에 다시 나왔아요. 이제는
 *   ① 기출 등급(examCount)은 그대로 두고
 *   ② 그 등급 안에서는 매번 무작위로 섞고(같은 단어만 고정되지 않게)
 *   ③ 최근에 띄운 단어는 등급과 상관없이 뒤로 밀어요 (방금 본 단어가 또 첫 카드가 되지 않게)
 * 로 계산해요. */
function orderWords(list, order) {
  var a = list.slice();
  if (order === 'week') {
    return a.sort(function (x, y) {
      var d = weekTier(x) - weekTier(y);
      if (d) return d;
      var sx = isRecentlyShown(String((x && x.w) || '').toLowerCase()) ? 1 : 0;
      var sy = isRecentlyShown(String((y && y.w) || '').toLowerCase()) ? 1 : 0;
      if (sx !== sy) return sx - sy;
      return weekCompare(x, y);
    });
  }
  if (order !== 'freq' && order !== 'hard-first' && order !== 'easy-first') return shuffle(a);
  var rk = {}, seen = {};
  a.forEach(function (e) {
    var k = String((e && e.w) || '').toLowerCase();
    rk[k] = Math.random();
    seen[k] = isRecentlyShown(k) ? 1 : 0;
  });
  return a.sort(function (x, y) {
    var kx = String((x && x.w) || '').toLowerCase();
    var ky = String((y && y.w) || '').toLowerCase();
    if (seen[kx] !== seen[ky]) return seen[kx] - seen[ky];   /* 방금 본 단어는 뒤로 */
    var d = (order === 'freq')
      ? (examCount(y) - examCount(x))                     /* ① 기출에 나온 학교 수 등급은 유지 */
      : (order === 'easy-first')
        ? (sortZipf(y) - sortZipf(x))                     /* 쉬운 순서: 자주 쓰는 쉬운 단어 먼저 */
        : (sortZipf(x) - sortZipf(y));                    /* 고난도부터: 드문 단어 먼저 (z 결측은 중앙값) */
    if (d) return d;
    return rk[kx] - rk[ky];                                /* ② 같은 등급 안은 섞기 */
  });
}

/* 고른 범위(난이도·배경지식 28) 안의 단어인가 — 복습·새 단어·퀴즈·진단 모두 이 기준을 씁니다 */
function inRangeKey(k) {
  var e = BY_WORD[String(k || '').toLowerCase()];
  if (!e) return false;   /* 단어장에 없는(삭제된) 단어는 어느 범위에도 넣지 않아요 */
  if (state.difficulty === 'week') return true;   /* 밤 복습 큐는 풀 밖 복습까지 전부 */
  return tierMatch(e, state.difficulty);
}

/* 최근에 띄운 단어를 뒤로 밀어요 (그 외 순서는 그대로) — 복습 목록에도 같은 규칙을 써요.
 * 예: 복습 7개 중 2개를 보고 나갔으면, 다음에는 안 본 5개가 먼저 나오고 본 2개가 뒤로 가요. */
function demoteRecentKeys(list) {
  if (!list || !list.length) return list;
  var fresh = [], seen = [];
  list.forEach(function (k) { (isRecentlyShown(k) ? seen : fresh).push(k); });
  return seen.length ? fresh.concat(seen) : list;
}

/* ---------- 새 단어 고르기: 고른 난이도·순서 + 오늘 이미 낸 헷갈림 묶음은 미룸 ---------- */
function pickNewWords(words, state, today, count, groups, diff, order) {
  var todayIntroduced = {};
  Object.keys(state.prog || {}).forEach(function (w) {
    if (state.prog[w].introduced === today) todayIntroduced[w] = 1;
  });
  var pool = [];
  for (var i = 0; i < words.length; i++) {
    var w = words[i];
    var key = String(w.w).toLowerCase();
    if (state.prog[key]) continue;                       /* 이미 시작한 단어 제외 */
    if (state.known && state.known[key]) continue;       /* 이미 안다고 표시한 단어 제외 */
    /* ★ 안 외워지는 단어는 일반 새 단어에 섞지 않아요 — 보관함에서만 따로 외워요 */
    if (state.star && state.star[key]) continue;
    if (state.unknownBox && state.unknownBox[key]) continue;  /* 📕 모르는 단어도 일반 새 단어에 안 섞여요 */
    if (state.diag[key] === 'known') continue;          /* 진단에서 아는 단어는 나중에 확인만 */
    if (!tierMatch(w, diff)) continue;                  /* 고른 난이도 밖 단어 제외 */
    if (examOnly() && !hasExamTag(w)) continue;          /* '기출 없는 단어 빼기' 켜짐 */
    var clash = false;
    (groups[key] || []).forEach(function (m) { if (todayIntroduced[m]) clash = true; });
    if (clash) continue;                                /* 헷갈리는 단어는 다른 날에 */
    pool.push(w);
  }
  return orderWords(pool, order || 'random').slice(0, count);
}

/* ---------- 복습 예상 (오늘 새 단어 N개 → 앞으로 복습 몇 개?) ---------- */
function forecastReviews(state, newCount, nowMs) {
  var due7 = 0;
  var horizon = nowMs + 7 * 86400000;
  Object.keys(state.prog || {}).forEach(function (w) {
    if (!BY_WORD[w]) return;   /* 삭제된 단어의 옛 진도는 세지 않아요 */
    var p = state.prog[w];
    if (p.due && p.due <= horizon && !isMastered(p)) due7++;
  });
  /* 새 단어 1개당 7일 안에 약 3번 복습 (10분/1일/3일) */
  var total = due7 + newCount * 3;
  return { due7: due7, total: total };
}
/* 오늘 낼 새 단어 수 = 고른 하루 목표 그대로. 복습이 쌓여도 줄이지 않아요.
 * (이름은 예전 코드·테스트와 맞추려고 그대로 두었습니다. 상한 없음) */
function cappedNewCount(state, want) {
  var n = parseInt(want, 10);
  if (!(n > 0)) n = 0;
  return n;
}

/* ---------- 객관식 보기 만들기 ---------- */
function shuffle(arr) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
/* 오답 보기 규칙
 * 1) 유의어(syn)는 오답 보기로 절대 쓰지 않아요. 유의어의 뜻은 정답과 사실상 같아서
 *    정답이 두 개처럼 보이기 때문이에요. (예: geology → ‘지질학’과 ‘지구에 대한 연구’)
 * 2) 1순위는 반의어(ant)의 실제 뜻 — 진짜 헷갈리는 보기예요.
 * 3) 부족하면 같은 품사의 다른 단어에서, 이 단어의 뜻(대표·두 번째·유의어)과
 *    완전히 같거나 핵심 낱말이 겹치지 않는 뜻만 골라요.
 * 4) 그래도 부족하면 서로 비슷한 오답을 피하는 조건만 풀고,
 *    마지막에는 품사 조건만 풀어요. (뜻이 겹치지 않는다는 규칙은 끝까지 지켜요.)
 */
function buildMcOptions(entry, words, byWord, nearOnly, targetMean) {
  /* targetMean을 주면 그 뜻을 정답으로 하는 보기를 만들어요 ('두 번째 뜻' 카드를 4지선다로 낼 때) */
  var correctText = targetMean || entry.mean;
  var kind = koFormKind(correctText);          /* 보기끼리 같은 형태로만 내요 */
  var opts = [{ text: correctText, correct: true, why: '정답이에요.' }];
  var usedExact = {};
  usedExact[normKo(correctText)] = 1;
  var usedTexts = [];
  var bannedWords = {};  /* 유의어와 자기 자신은 오답 보기의 주인이 될 수 없어요 */
  bannedWords[String(entry.w).toLowerCase()] = 1;
  (entry.syn || []).forEach(function (s) {
    if (s && s[0]) bannedWords[String(s[0]).toLowerCase()] = 1;
  });

  function acceptable(text) {
    if (!text) return false;
    var n = normKo(text);
    if (!n) return false;
    if (usedExact[n]) return false;
    if (kind && koFormKind(text) !== kind) return false;   /* 활용형·부사구 섞이지 않게 */
    if (clashesWithEntry(text, entry)) return false;
    return true;
  }
  function push(text, word) {
    opts.push({
      text: text, correct: false, word: word,
      why: '‘' + word + '’는 ‘' + text + '’라는 뜻이라 달라요.'
    });
    usedExact[normKo(text)] = 1;
    usedTexts.push(text);
  }
  function filled() { return opts.length >= 4; }

  /* 1순위: 반의어의 실제 뜻 */
  var antPool = [];
  (entry.ant || []).forEach(function (s) {
    var w = String((s && s[0]) || '').toLowerCase();
    var other = byWord && byWord[w];
    var text = (other && other.mean) || (s && s[1]) || '';
    if (!acceptable(text)) return;
    antPool.push({ text: text, word: (other && other.w) || (s && s[0]) || '' });
  });
  var antShuffled = shuffle(antPool);
  for (var a = 0; a < antShuffled.length && !filled(); a++) {
    if (!acceptable(antShuffled[a].text)) continue;
    /* 보기끼리 뜻이 겹치면 (예: ‘낙담한’과 ‘낙담한, 풀이 죽은’) 정답이 둘처럼 보여서 빼요 */
    var dup = false;
    for (var dt = 0; dt < usedTexts.length; dt++) {
      if (meaningClash(antShuffled[a].text, usedTexts[dt])) { dup = true; break; }
    }
    if (dup) continue;
    push(antShuffled[a].text, antShuffled[a].word);
  }

  /* 1.5순위: 같은 묶음(계열) 단어 — 악화시키다 문제에 완화·강화처럼 헷갈리는 보기 */
  function takeFromCluster() {
    var sib = tqClusterSiblings(entry.w);
    var cands = [];
    for (var i = 0; i < words.length && cands.length < 200; i++) {
      var w = words[i];
      if (!w || !w.w) continue;
      var key = String(w.w).toLowerCase();
      if (!sib[key]) continue;
      if (bannedWords[key]) continue;
      if (!w.mean || !acceptable(w.mean)) continue;
      var similar = false;
      for (var t = 0; t < usedTexts.length; t++) {
        if (meaningClash(w.mean, usedTexts[t])) { similar = true; break; }
      }
      if (similar) continue;
      cands.push(w);
    }
    var picked = shuffle(cands);
    for (var j = 0; j < picked.length && !filled(); j++) {
      if (acceptable(picked[j].mean)) push(picked[j].mean, picked[j].w);
    }
  }
  takeFromCluster();

  /* 2~4순위: 같은 품사의 다른 단어 → 조건을 차례로 풀어요 */
  function takeFromWords(samePos, avoidSimilar) {
    var cands = [];
    for (var i = 0; i < words.length && cands.length < 800; i++) {
      var w = words[i];
      if (!w || !w.w) continue;
      var key = String(w.w).toLowerCase();
      if (bannedWords[key]) continue;
      if (samePos && w.pos !== entry.pos) continue;
      if (!w.mean || !acceptable(w.mean)) continue;
      if (avoidSimilar) {
        var similar = false;
        for (var t = 0; t < usedTexts.length; t++) {
          if (meaningClash(w.mean, usedTexts[t])) { similar = true; break; }
        }
        if (similar) continue;
      }
      cands.push(w);
    }
    /* 같은 계열(끝 글자·길이·구/단어 모양) 먼저 — 보기를 더 헷갈리게 */
    cands.forEach(function (c) { c._fam = tqFamilyScore(correctText, c.mean); });
    cands.sort(function (a, b) {
      if (a._fam !== b._fam) return b._fam - a._fam;
      return Math.random() - 0.5;
    });
    var picked = shuffle(cands.slice(0, 16)).concat(cands.slice(16));
    for (var j = 0; j < picked.length && !filled(); j++) {
      if (acceptable(picked[j].mean)) push(picked[j].mean, picked[j].w);
    }
  }
  takeFromWords(true, true);
  if (!filled()) takeFromWords(true, false);
  if (!filled()) takeFromWords(false, false);

  return shuffle(opts);
}

/* ---------- 상태 ---------- */
function blankState() {
  return { v: 1, diagDone: false, diag: {}, diagCount: 20, prog: {}, known: {}, star: {}, unknownBox: {}, newPerDay: 300, goal300Migrated: 1,
    difficulty: 'all', order: 'freq', orderMigrated: 1, examOnly: true, targetExam: 'auto',
    quizType: 'mean', quizCount: 10,
    studyMode: 'mix', answerMode: 'write', preCount: 50, preSeen: {}, preProg: {}, autoSpeak: true,
    recent: [], subProg: { conf: {}, idiom: {}, prefix: {} },
    created: dayStr(new Date()) };
}
/* 진도 원본을 못 읽으면 조용히 지우지 않고 백업 키에 보관한 뒤 새로 시작해요.
 * 알림은 홈이 처음 그려질 때 한 번만 띄웁니다(STATE_RECOVERY_NOTICE). */
var STATE_RECOVERY_NOTICE = '';
function backupBrokenState(raw) {
  try {
    localStorage.setItem(LS_KEY + '.backup.' + Date.now(), raw);
    /* 백업이 무한히 쌓이지 않게 최근 3개만 남겨요 */
    var keys = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf(LS_KEY + '.backup.') === 0) keys.push(k);
    }
    keys.sort();
    while (keys.length > 3) localStorage.removeItem(keys.shift());
  } catch (e) {}
  STATE_RECOVERY_NOTICE = '저장된 진도를 읽지 못해 새 진도로 시작했어요. 원본은 백업으로 보관해 뒀어요.';
}
function loadState() {
  var raw = null;
  try { raw = localStorage.getItem(LS_KEY); } catch (e) {}
  if (raw) {
    var s = null;
    try { s = JSON.parse(raw); } catch (e) { backupBrokenState(raw); return blankState(); }
    if (!s || typeof s !== 'object' || s.v !== 1) { backupBrokenState(raw); return blankState(); }
    {
      if (s && s.v === 1) {
        /* 예전에 저장된 진도도 그대로 살려요 (구조는 건드리지 않고 빠진 칸만 채움) */
        if (!s.diag || typeof s.diag !== 'object') s.diag = {};
        if (!s.prog || typeof s.prog !== 'object') s.prog = {};
        if (!s.known || typeof s.known !== 'object') s.known = {};
        if (!s.star || typeof s.star !== 'object') s.star = {};
        if (!s.preSeen || typeof s.preSeen !== 'object') s.preSeen = {};
        /* 먼저 외우기 평가 기록(s: 0 모르겠어요 · 1 애매해요 · 2 알아요) — 예전 진도 파일에는 없어요 */
        if (!s.preProg || typeof s.preProg !== 'object') s.preProg = {};
        /* 카드가 바뀔 때 발음 자동 재생 — 저장값이 없으면 켜진 것으로 봐요 */
        if (typeof s.autoSpeak !== 'boolean') s.autoSpeak = true;
        /* 최근에 띄운 단어 목록(순서 회전용)과 암기카드 진도 — 예전 진도 파일에는 없어요 */
        if (!Array.isArray(s.recent)) s.recent = [];
        if (!s.subProg || typeof s.subProg !== 'object') s.subProg = {};
        ['conf', 'idiom', 'prefix'].forEach(function (k) {
          if (!s.subProg[k] || typeof s.subProg[k] !== 'object') s.subProg[k] = {};
        });
        if ([50, 100, 200, 300].indexOf(s.preCount) === -1) s.preCount = 50;
        if ([100, 150, 300, 500, 700].indexOf(s.newPerDay) === -1) s.newPerDay = 300;
        /* 하루 새 단어 목표 150 -> 300 (한 번만 옮기고, 오늘 진행도 기록은 그대로 둬요) */
        if (!s.goal300Migrated) { if (s.newPerDay === 150) s.newPerDay = 300; s.goal300Migrated = 1; }
        if (s.difficulty === 'mid') s.difficulty = 'basic';
        if (s.difficulty !== 'basic' && s.difficulty !== 'hard' && s.difficulty !== 'expl' && s.difficulty !== 'bg28' && s.difficulty !== 'kimyoung' && s.difficulty !== 'week') s.difficulty = 'all';
        /* 예전 기본 순서는 '랜덤'이었어요. 한 번만 '기출 빈출'로 옮기고,
         * 그 뒤에는 사용자가 고른 값(랜덤 포함)을 그대로 둬요. */
        if (!s.orderMigrated) {
          if (s.order !== 'hard-first' && s.order !== 'freq') s.order = 'freq';
          s.orderMigrated = 1;
        }
        if (typeof s.examOnly !== 'boolean') s.examOnly = true;   /* 기본 켜짐 */
        if (typeof s.targetExam !== 'string' || !examByName(s.targetExam)) s.targetExam = 'auto';
        if (QUIZ_TYPES.indexOf(s.quizType) === -1) s.quizType = 'mean';
        if (QUIZ_COUNTS.indexOf(s.quizCount) === -1) s.quizCount = 10;
        if (s.studyMode !== 'newOnly' && s.studyMode !== 'newFirst') s.studyMode = 'mix';
        if (s.answerMode !== 'mc' && s.answerMode !== 'mix') s.answerMode = 'write';
        if ([10, 20, 40].indexOf(s.diagCount) === -1) s.diagCount = 20;
        /* 나중에 생긴 칸들도 여기서 채워 둬요 (사용처 가드에만 기대지 않게) */
        if (!s.unknownBox || typeof s.unknownBox !== 'object') s.unknownBox = {};
        if (!s.perfect || typeof s.perfect !== 'object') s.perfect = {};
        if (!s.flagTips || typeof s.flagTips !== 'object') s.flagTips = {};
        if (!s.fcSeen || typeof s.fcSeen !== 'object') s.fcSeen = {};
        if (!Array.isArray(s.preOrderKeys)) s.preOrderKeys = [];
        return s;
      }
    }
  }
  return blankState();
}
var _saveFailNoticeAt = 0;
function saveState(s) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(s));
  } catch (e) {
    /* 저장 실패(용량 초과 등)를 삼키지 않아요. 다만 카드마다 토스트가 쏟아지지 않게 1분에 한 번만 알려요. */
    var nowMs = Date.now();
    if (nowMs - _saveFailNoticeAt > 60000) {
      _saveFailNoticeAt = nowMs;
      try { toast('⚠️ 진도를 저장하지 못했어요. 기기 저장 공간을 확인하고, 진도 파일로 백업해 주세요.'); } catch (e2) {}
    }
  }
  try { if (typeof pushCloudSync === 'function') pushCloudSync(false); } catch (e) {}
  try { goalMilestoneTick(); } catch (e) {}
}
/* ================= 무료 클라우드 자동 진도 동기화 (아이패드 <-> 갤럭시) =================
 * · 첫 pull이 끝나기 전(_cloudPullDone=false)에는 올리지 않아 기존 서버 진도를 지켜요.
 * · 서버 ts가 이 기기 ts보다 새로우면 서버 진도를 받아오고(덮어쓰기 전 옛 진도는 백업 키에 보관),
 *   이 기기 ts가 더 새롭고 진도가 있으면 서버를 최신으로 올려요.
 * · 빈 데이터로 서버를 덮어쓰지 않아요.
 */
/* v288: 무료 api.restful-api.dev(일일 50회·용량 제한) 대신 LaterNote의 Supabase(서울 리전) memo_sync 테이블을 써요.
 * 행 하나(id='dh')에 ts·state·tipq·fc를 통째로 넣고, GET(select)으로 읽고 POST(?on_conflict=id, merge-duplicates)로 upsert해요. */
var SUPABASE_SYNC_URL = 'https://oikzqlundprgbuylzgfd.supabase.co/rest/v1/memo_sync';
var SUPABASE_SYNC_ID = 'dh';
var SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9pa3pxbHVuZHByZ2J1eWx6Z2ZkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwMTE0ODgsImV4cCI6MjExMTU4NzQ4OH0.33sFo811JoIgs8a2viOB1HJkMLMYtPZ6bEGqg6ZMw8U';
var CLOUD_TS_LS = 'memapp.cloud_ts.v1';
var CLOUD_PULL_COOLDOWN = 30000;
var _cloudTimer = 0;
var _cloudPullDone = false;   /* 앱 시작 직후 첫 pull이 끝났는지 */
var _cloudPending = false;    /* pull 전에 생긴 저장 요청 */
var _cloudSyncing = false;
var _cloudLastErr = false;
var _cloudLastErrMsg = '';   /* 마지막 동기화 실패 사유(HTTP 4xx 등) — syncNow 토스트에 간단히 보여 줘요 */
var _cloudLastPullAt = 0;
var _cloudRestoreForced = false;  /* 덮어쓰기 전 백업에서 막 복구함 — 첫 pull 때 서버를 이 기기 진도로 덮어써요 */
var CLOUD_RESTORE_NOTICE = '';    /* 홈이 처음 그려질 때 한 번만 띄울 복구 알림 */

function getCloudTs() {
  try { return Number(localStorage.getItem(CLOUD_TS_LS) || 0) || 0; } catch (e) { return 0; }
}
function setCloudTs(ts) {
  try { localStorage.setItem(CLOUD_TS_LS, String(ts || 0)); } catch (e) {}
}

function cloudReadRaw() {
  var out = { state: '', tipq: '', fc: '' };
  try { out.state = localStorage.getItem(LS_KEY) || ''; } catch (e) {}
  try { out.tipq = localStorage.getItem(TIPQ_LS) || ''; } catch (e) {}
  try { out.fc = localStorage.getItem(FC_LS) || ''; } catch (e) {}
  return out;
}

/* 이 기기에 아직 올리지 못한 진도가 있는지 — 빈 데이터로 서버를 덮지 않기 위한 검사 */
function cloudHasLocalProgress() {
  try {
    var s = state;
    if (s && typeof s === 'object') {
      var maps = ['prog', 'known', 'star', 'unknownBox', 'perfect', 'preProg', 'preSeen', 'diag', 'flagTips', 'fcSeen'];
      for (var i = 0; i < maps.length; i++) {
        var m = s[maps[i]];
        if (m && typeof m === 'object' && Object.keys(m).length) return true;
      }
      if (Array.isArray(s.recent) && s.recent.length) return true;
      if (Array.isArray(s.preOrderKeys) && s.preOrderKeys.length) return true;
    }
    var rawTq = localStorage.getItem(TIPQ_LS) || '';
    if (rawTq) {
      var tq = JSON.parse(rawTq);
      if (tq && ((tq.hist && Object.keys(tq.hist).length) || (tq.pos && Object.keys(tq.pos).length))) return true;
    }
  } catch (e) {}
  return false;
}

/* 진도 점수: 사용자가 쌓은 기록 칸(단어) 수의 합 — 빈 진도와 덮어쓰기 사고를 구분하는 데 써요 */
function cloudProgressScore(st) {
  if (!st || typeof st !== 'object') return 0;
  var maps = ['prog', 'known', 'star', 'unknownBox', 'preSeen', 'preProg', 'diag'];
  var n = 0;
  for (var i = 0; i < maps.length; i++) {
    var m = st[maps[i]];
    if (m && typeof m === 'object') n += Object.keys(m).length;
  }
  return n;
}

/* 서버 응답의 state(문자열 또는 객체)를 유효한 진도 객체로만 돌려줘요 (아니면 null) */
function cloudParseState(raw) {
  if (!raw) return null;
  try {
    var o = (typeof raw === 'string') ? JSON.parse(raw) : raw;
    if (o && typeof o === 'object' && o.v === 1) return o;
  } catch (e) {}
  return null;
}

/* 덮어쓰기 직전에 남겨 둔 진도 백업(memapp.v1.cloudbackup.<ts>)을 자동 복구해요.
 * · 앱 초기화(loadState 이후·첫 pull 이전)에 한 번 실행해요.
 * · 현재 진도가 사실상 비었거나(<=5 그리고 백업이 더 큼), 백업이 확실히 더 많을 때만
 *   (10개 이상 차이 + 두 배 넘게) 가장 점수가 큰 유효 백업(v===1)을 되살려요.
 * · 복구에 쓴 백업은 이름을 memapp.v1.cloudbackup_restored.<ts>로 바꿔 다음 실행 때 다시 복구하지 않아요.
 * · 복구 직후 ts를 지금 시각으로 올리고 서버로 올려(pushCloudSync) 서버의 옛(적은) 진도를 덮어써요. */
function cloudRestoreBackupIfAny() {
  try {
    if (typeof localStorage === 'undefined') return 0;
    var cands = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (!k || k.indexOf('memapp.v1.cloudbackup.') !== 0) continue;
      var raw = localStorage.getItem(k);
      var st = cloudParseState(raw);
      if (!st) continue;
      cands.push({ key: k, raw: raw, score: cloudProgressScore(st) });
    }
    if (!cands.length) return 0;
    var curScore = cloudProgressScore(state);
    var best = null;
    for (var j = 0; j < cands.length; j++) {
      if (!best || cands[j].score > best.score) best = cands[j];
    }
    if (!best || best.score <= curScore) return 0;
    var clearlyWiped = (curScore <= 5 && best.score > curScore);
    var muchBigger = (best.score - curScore >= 10 && best.score >= curScore * 2 + 10);
    if (!clearlyWiped && !muchBigger) return 0;
    localStorage.setItem(LS_KEY, best.raw);
    /* 안전 사본 1개는 따로 남겨 둬요 (자동 복구 대상은 아니에요) */
    try { localStorage.setItem('memapp.v1.restored_backup', best.raw); } catch (e2) {}
    try { localStorage.setItem('memapp.v1.cloudbackup_restored.' + Date.now(), best.raw); } catch (e2) {}
    localStorage.removeItem(best.key);
    state = loadState();
    setCloudTs(Date.now());
    _cloudRestoreForced = true;
    CLOUD_RESTORE_NOTICE = '☁️ 덮어쓰기 전 원래 진도(' + best.score + '단어)로 복구했어요!';
    try { pushCloudSync(true); } catch (e2) {}
    return best.score;
  } catch (e) { return 0; }
}

function cloudFmtTime(ts) {
  try {
    var d = new Date(ts);
    var now = new Date();
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    var hm = p(d.getHours()) + ':' + p(d.getMinutes());
    if (dayStr(d) === dayStr(now)) return '오늘 ' + hm;
    var y = new Date(now.getTime() - 86400000);
    if (dayStr(d) === dayStr(y)) return '어제 ' + hm;
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
  } catch (e) { return ''; }
}

function cloudBadgeText() {
  if (_cloudSyncing) return { text: '동기화 중…', cls: 'syncing' };
  if (_cloudLastErr) return { text: '동기화 오류 · 다시 시도', cls: 'err' };
  var ts = getCloudTs();
  if (!ts) return { text: '클라우드 연결', cls: '' };
  return { text: '동기화됨 · ' + cloudFmtTime(ts), cls: '' };
}

function cloudBadgeHtml() {
  var t = cloudBadgeText();
  return '<button type="button" class="sync-chip' + (t.cls ? ' ' + t.cls : '') + '" id="cloud-sync-btn" data-act="cloud-sync" aria-busy="' + (_cloudSyncing ? 'true' : 'false') + '" title="탭해서 지금 동기화">'
    + '<span class="sync-ico" aria-hidden="true">☁️</span><span class="sync-txt">' + esc(t.text) + '</span></button>';
}

/* 홈의 동기화 배지 글자만 바꿔요 (화면 전체를 다시 그리지 않아요) */
function cloudUpdateBadge() {
  var btn = null;
  try { btn = document.getElementById('cloud-sync-btn'); } catch (e) {}
  if (!btn) return;
  var t = cloudBadgeText();
  var lab = btn.querySelector ? btn.querySelector('.sync-txt') : null;
  if (lab) lab.textContent = t.text;
  btn.className = 'sync-chip' + (t.cls ? ' ' + t.cls : '');
  btn.setAttribute('aria-busy', _cloudSyncing ? 'true' : 'false');
}

function pushCloudSync(immediate) {
  if (!SUPABASE_SYNC_URL) return;
  if (!_cloudPullDone) { _cloudPending = true; return; }   /* 첫 pull 전에는 서버 진도를 덮어쓰지 않아요 */
  clearTimeout(_cloudTimer);
  var run = function () {
    if (!_cloudPullDone) { _cloudPending = true; return; }
    var raw = cloudReadRaw();
    if (!raw.state && !raw.tipq) return;   /* 빈 데이터로 서버를 덮지 않아요 */
    var now = Date.now();
    /* 기기 시계가 서버 ts보다 뒤여도 새 ts가 반드시 더 크도록 한 칸 올려요 */
    if (now <= getCloudTs()) now = getCloudTs() + 1;
    setCloudTs(now);
    _cloudLastErr = false;
    var payload = {
      id: SUPABASE_SYNC_ID,
      ts: now,
      state: raw.state,
      tipq: raw.tipq,
      fc: raw.fc,
      updated_at: new Date().toISOString()
    };
    cloudUpdateBadge();
    fetch(SUPABASE_SYNC_URL + '?on_conflict=id', {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates,return=minimal'
      },
      body: JSON.stringify(payload)
    }).then(function (r) {
      if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : '?'));
      return null;
    }).then(function () {
      _cloudLastErr = false;
      _cloudLastErrMsg = '';
      cloudUpdateBadge();
    }).catch(function (err) {
      /* 실패해도 ts는 남아 있어요 — 다음 pull 때 이 기기 ts가 더 새롭고 진도가 있으면 다시 올려요 */
      _cloudLastErr = true;
      _cloudLastErrMsg = (err && err.message) ? err.message : 'network';
      cloudUpdateBadge();
    });
  };
  if (immediate) run();
  else _cloudTimer = setTimeout(run, 2000);
}

/* d를 이 기기에 적용해요. forcedOverwrite가 참이면 사용자가 확인 후 덮어쓴 것이라
 * 옛 진도를 memapp.v1.cloudoverwrite.<ts>에 보관해 자동 복구 대상(memapp.v1.cloudbackup.)으로 남기지 않아요. */
function cloudApplyServer(d, forcedOverwrite) {
  /* 덮어쓰기 전에 이 기기의 옛 진도는 백업 키에 남겨 둬요 (최근 3개만 보관) */
  try {
    var oldState = localStorage.getItem(LS_KEY) || '';
    if (oldState && cloudHasLocalProgress()) {
      var bpre = forcedOverwrite ? 'memapp.v1.cloudoverwrite.' : 'memapp.v1.cloudbackup.';
      localStorage.setItem(bpre + Date.now(), oldState);
      var bkeys = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(bpre) === 0) bkeys.push(k);
      }
      bkeys.sort();
      while (bkeys.length > 3) localStorage.removeItem(bkeys.shift());
    }
  } catch (e) {}
  if (d.state) {
    try {
      var stStr = (typeof d.state === 'string') ? d.state : JSON.stringify(d.state);
      var parsed = JSON.parse(stStr);
      if (parsed && typeof parsed === 'object' && parsed.v === 1) {
        localStorage.setItem(LS_KEY, stStr);
        state = loadState();
      }
    } catch (e) {}
  }
  if (d.tipq) {
    try {
      var tqStr = (typeof d.tipq === 'string') ? d.tipq : JSON.stringify(d.tipq);
      var tqObj = JSON.parse(tqStr);
      if (tqObj && typeof tqObj === 'object') {
        localStorage.setItem(TIPQ_LS, tqStr);
        if (typeof TIPQ !== 'undefined' && TIPQ) TIPQ.state = tqLoadState();
      }
    } catch (e) {}
  }
  if (d.fc) {
    try {
      var fcStr = (typeof d.fc === 'string') ? d.fc : JSON.stringify(d.fc);
      var fcObj = JSON.parse(fcStr);
      if (fcObj && typeof fcObj === 'object') {
        localStorage.setItem(FC_LS, fcStr);
        if (typeof FC !== 'undefined' && FC) FC.cfg = fcLoadCfg();
      }
    } catch (e) {}
  }
}

function pullCloudSync(cb) {
  if (!SUPABASE_SYNC_URL) { _cloudPullDone = true; if (cb) cb(false); return; }
  _cloudSyncing = true;
  cloudUpdateBadge();
  /* PostgREST는 모르는 쿼리 파라미터(예전 캐시 방지용 &t=)를 필터로 읽다가 400을 내요 — t를 빼고 cache:'no-store'로만 캐시를 막아요. */
  fetch(SUPABASE_SYNC_URL + '?id=eq.' + SUPABASE_SYNC_ID + '&select=id,ts,state,tipq,fc', {
    headers: {
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': 'Bearer ' + SUPABASE_ANON_KEY
    },
    cache: 'no-store'
  })
    .then(function (r) {
      if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : '?'));
      return r.json();
    })
    .then(function (res) {
      /* PostgREST는 배열 [row]로 돌려줘요 (옛 형식 {data:{...}}도 받아 둬요) */
      var d = Array.isArray(res) ? res[0] : (res && res.data);
      _cloudLastErr = false;
      _cloudLastErrMsg = '';
      if (!d || !d.ts) {
        /* 서버가 비어 있으면 이 기기 진도(있을 때만)로 채워요 */
        _cloudPullDone = true;
        _cloudSyncing = false;
        _cloudPending = false;
        _cloudRestoreForced = false;
        if (cloudHasLocalProgress()) pushCloudSync(true);
        else cloudUpdateBadge();
        if (cb) cb(false);
        return;
      }
      var serverTs = Number(d.ts) || 0;
      var localTs = getCloudTs();
      if (_cloudRestoreForced && cloudHasLocalProgress()) {
        /* 덮어쓰기 전 백업에서 막 복구한 기기: 서버가 옛(적은) 진도여도 복구한 진도로 서버를 덮어써요.
         * (기기 시계가 서버 ts보다 뒤인 경우까지 막으려고 ts는 서버 ts보다 크게 맞춘 뒤 올려요) */
        _cloudRestoreForced = false;
        if (serverTs >= localTs) setCloudTs(serverTs);
        _cloudPullDone = true;
        _cloudSyncing = false;
        _cloudPending = false;
        pushCloudSync(true);
        if (cb) cb(false, 'pushed');
        return;
      }
      if (serverTs > localTs) {
        /* 재발 방지 가드: 서버 ts가 더 새로워도 서버 진도가 이 기기보다 현저히 적으면
         * 자동으로 덮어쓰지 않고 한 번 물어봐요. 취소하면 이 기기 진도를 지키고 서버를 최신화해요. */
        var serverSt = cloudParseState(d.state);
        var localScore = cloudProgressScore(state);
        var serverScore = cloudProgressScore(serverSt);
        var riskyDowngrade = cloudHasLocalProgress() && localScore >= 10 &&
          (serverScore <= 5 || localScore > serverScore * 2 + 10);
        if (riskyDowngrade) {
          var doOverwrite = false;
          try {
            if (typeof confirm === 'function') {
              doOverwrite = !!confirm('클라우드 진도(' + serverScore + '단어)가 현재 기기 진도(' + localScore + '단어)보다 적습니다. 클라우드 데이터로 덮어쓸까요? (취소를 누르면 현재 기기 진도를 유지하고 클라우드에 올립니다)');
            }
          } catch (e) { doOverwrite = false; }
          if (!doOverwrite) {
            /* 이 기기 진도를 유지하고 서버를 이 기기 진도로 최신화 */
            if (serverTs >= Date.now()) setCloudTs(serverTs);
            _cloudPullDone = true;
            _cloudSyncing = false;
            _cloudPending = false;
            pushCloudSync(true);
            if (cb) cb(false, 'pushed');
            return;
          }
          cloudApplyServer(d, true);
        } else {
          cloudApplyServer(d);
        }
        setCloudTs(serverTs);
        _cloudPullDone = true;
        _cloudSyncing = false;
        _cloudPending = false;
        cloudUpdateBadge();
        if (cb) cb(true);
      } else if (localTs > serverTs && cloudHasLocalProgress()) {
        _cloudPullDone = true;
        _cloudSyncing = false;
        _cloudPending = false;
        pushCloudSync(true);
        if (cb) cb(false, 'pushed');
      } else {
        _cloudPullDone = true;
        _cloudSyncing = false;
        var pend = _cloudPending;
        _cloudPending = false;
        if (pend && cloudHasLocalProgress()) pushCloudSync(true);
        else cloudUpdateBadge();
        if (cb) cb(false);
      }
    })
    .catch(function (err) {
      /* 네트워크 오류: pull이 끝나지 않았으므로 이번에는 서버로 올리지 않아요 */
      _cloudSyncing = false;
      _cloudLastErr = true;
      _cloudLastErrMsg = (err && err.message) ? err.message : 'network';
      cloudUpdateBadge();
      if (cb) cb(false, 'error');
    });
}

/* 홈 배지 탭 — 지금 바로 서버와 맞춰요 */
function syncNow() {
  if (_cloudSyncing) return;
  if (!SUPABASE_SYNC_URL) { toast('클라우드 동기화를 쓸 수 없어요'); return; }
  toast('☁️ 클라우드와 맞추는 중…');
  _cloudLastPullAt = Date.now();
  pullCloudSync(function (updated, status) {
    if (status === 'error') { toast('⚠️ 동기화 실패' + (_cloudLastErrMsg ? ' (' + _cloudLastErrMsg + ')' : '') + ' — 인터넷 연결을 확인해 주세요'); return; }
    if (updated) {
      toast('☁️ 다른 기기의 최신 진도를 불러왔어요');
      if (UI.screen === 'home') renderHomeKeepScroll();
      return;
    }
    if (status === 'pushed') { toast('☁️ 이 기기 진도를 클라우드에 저장했어요'); cloudUpdateBadge(); return; }
    if (cloudHasLocalProgress()) {
      pushCloudSync(true);
      toast('☁️ 지금 진도를 클라우드에 저장했어요');
      cloudUpdateBadge();
    } else {
      toast('☁️ 동기화할 진도가 아직 없어요');
    }
  });
}

/* 앱으로 돌아올 때(탭 전환·화면 켜짐) 최신 진도 확인 — 30초에 한 번만 */
function cloudAutoPull() {
  var now = Date.now();
  if (now - _cloudLastPullAt < CLOUD_PULL_COOLDOWN) return;
  _cloudLastPullAt = now;
  pullCloudSync(function (updated) {
    if (updated) {
      if (UI.screen === 'home') renderHomeKeepScroll();
      else if (UI.screen !== 'boot') toast('☁️ 최신 진도를 불러왔어요');
    }
  });
}
document.addEventListener('visibilitychange', function () {
  if (!document.hidden) cloudAutoPull();
});
window.addEventListener('focus', function () { cloudAutoPull(); });

/* 앱 시작 시 클라우드에서 최신 진도 자동 불러오기 */
setTimeout(function () {
  _cloudLastPullAt = Date.now();
  pullCloudSync(function (updated) {
    if (updated && UI.screen === 'home') renderHome();
    cloudUpdateBadge();
  });
}, 800);

/* ---------- '완전 외움 · 제외' (다시 내지 않을 단어) ---------- */
function isKnown(key) { return !!(state.known && state.known[key]); }
function markKnown(key, now) {
  if (!state.known) state.known = {};
  state.known[key] = (now || new Date()).toISOString();
  /* 오늘 목표 게이지에도 잡히게 (오늘 처음 본 단어로 기록) */
  try {
    if (!state.fcSeen) state.fcSeen = {};
    var t = todayStr();
    Object.keys(state.fcSeen).forEach(function (k) { if (state.fcSeen[k] !== t) delete state.fcSeen[k]; });
    state.fcSeen[String(key).toLowerCase()] = t;
  } catch (e) {}
  saveState(state);
}
function unmarkKnown(key) {
  if (state.known) { delete state.known[key]; saveState(state); }
}
function isPerfect(key) { return !!(state.perfect && state.perfect[key]); }
function markPerfect(key) { if (!state.perfect) state.perfect = {}; state.perfect[key] = new Date().toISOString(); saveState(state); }
function perfectList() { return Object.keys(state.perfect || {}).filter(function (k) { return !!BY_WORD[k]; }); }
function knownList() {
  var list = Object.keys(state.known || {}).filter(function (k) { return !!BY_WORD[k] && !isPerfect(k); });
  list.sort(function (a, b) { return String(BY_WORD[a].w).localeCompare(String(BY_WORD[b].w)); });
  return list;
}

/* ---------- '★ 안 외워지는 단어' 보관함 ----------
 * '완전 외움(제외)'와는 따로 모아요. 문제 풀다 0을 누르면 여기 담기고,
 * 목록에서 이 단어들만 집중 공부·빠른 퀴즈로 돌릴 수 있어요. */
function isStarred(key) { return !!(state.star && state.star[key]); }

/* ---------- 📕 모르는 단어 (먼저 외우기 '모른다' 1번) ----------
 * ★ 안 외워지는 단어(state.star, 0번)와 ✅ 아는 단어(state.known)와는 완전히 따로 모아요.
 * 여기 담긴 단어는 일반 복습·새 단어·먼저 외우기·빠른 퀴즈에서 아예 빠지고,
 * 홈·먼저 외우기의 '📕 모르는 단어' 칸에서만 따로 공부해요. */
function isUnknownBoxed(key) {
  return !!(state.unknownBox && state.unknownBox[String(key == null ? '' : key).toLowerCase()]);
}
function unknownBoxStore() {
  if (!state.unknownBox || typeof state.unknownBox !== 'object') state.unknownBox = {};
  return state.unknownBox;
}
function unknownBoxKeys() {
  var m = state.unknownBox || {};
  var list = Object.keys(m).filter(function (k) { return !!BY_WORD[k]; });
  list.sort(function (a, b) {
    var ta = Date.parse(m[a] || '') || 0, tb = Date.parse(m[b] || '') || 0;
    if (tb !== ta) return tb - ta;
    return String(BY_WORD[a].w).localeCompare(String(BY_WORD[b].w));
  });
  return list;
}
function unknownBoxCount() { return unknownBoxKeys().length; }
function addUnknownBox(key) {
  key = String(key == null ? '' : key).toLowerCase();
  if (!BY_WORD[key]) return false;
  var m = unknownBoxStore();
  if (!m[key]) { m[key] = new Date().toISOString(); saveState(state); }
  return true;
}
function removeUnknownBox(key) {
  key = String(key == null ? '' : key).toLowerCase();
  var m = unknownBoxStore();
  if (m[key]) { delete m[key]; saveState(state); return true; }
  return false;
}
function starKeys() {
  var list = Object.keys(state.star || {}).filter(function (k) { return !!BY_WORD[k]; });
  list.sort(function (a, b) {
    var ta = Date.parse(state.star[a] || '') || 0, tb = Date.parse(state.star[b] || '') || 0;
    if (tb !== ta) return tb - ta; /* 나중에 담은 단어가 위로 */
    return String(BY_WORD[a].w).localeCompare(String(BY_WORD[b].w));
  });
  return list;
}
function starCount() { return starKeys().length; }
/* ⚠️ 표시한 단어 개수 — 오류 표시 목록(state.flagTips)과 같은 기준이에요 */
function markedCount() { return Object.keys(state.flagTips || {}).length; }
/* 담기 ⇄ 빼기. 담았으면 true, 뺐으면 false, 담을 수 없는 단어면 null */
function toggleStar(key) {
  key = String(key || '').toLowerCase();
  if (!BY_WORD[key]) return null;
  if (!state.star) state.star = {};
  var on;
  if (state.star[key]) { delete state.star[key]; on = false; }
  else { state.star[key] = new Date().toISOString(); on = true; }
  saveState(state);
  refreshStarButtons();
  return on;
}
/* 문제 화면·목록의 ★ 버튼 글자를 지금 상태에 맞춰 바꿔요 (화면을 다시 그리지 않아 흐름이 안 끊겨요) */
function refreshStarButtons() {
  var n = starCount();
  document.querySelectorAll('[data-starkey]').forEach(function (b) {
    var on = isStarred(String(b.getAttribute('data-starkey') || '').toLowerCase());
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (b.classList.contains('btn-star')) {
      b.innerHTML = '<span class="st">' + (on ? '★' : '☆') + '</span>'
        + '<span class="lbl">' + (on ? '담김' : '안 외워짐 담기') + '</span>'
        + '<span class="cnt">' + n + '개</span>';
    } else {
      b.textContent = on ? '★ 담김' : '☆ 담기';
    }
  });
  var hc = el('star-count');
  if (hc) hc.textContent = String(n);
}
function starToggleHtml(key, variant) {
  key = String(key || '').toLowerCase();
  var on = isStarred(key);
  if (variant === 'mini') {
    return '<button class="mini star-mini" type="button" data-startoggle="' + esc(key) + '" data-starkey="' + esc(key)
      + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + (on ? '★ 담김' : '☆ 담기') + '</button>';
  }
  return '<button class="btn-star" type="button" data-startoggle="' + esc(key) + '" data-starkey="' + esc(key)
    + '" aria-pressed="' + (on ? 'true' : 'false') + '" title="0 키로도 담고 뺄 수 있어요">'
    + '<span class="st">' + (on ? '★' : '☆') + '</span>'
    + '<span class="lbl">' + (on ? '담김' : '안 외워짐 담기') + '</span>'
    + '<span class="cnt">' + starCount() + '개</span></button>';
}
/* 지금 화면에서 ★로 담을 수 있는 단어 (문제 화면이 아니면 null) */
function currentStarKey() {
  if (UI.screen === 'pre' && pre) {
    var pcd = pre.cards[pre.idx];
    if (!pcd || !pcd.word) return null;
    var pk = String(pcd.word.w || '').toLowerCase();
    return BY_WORD[pk] ? pk : null;
  }
  if (UI.screen === 'card' && session) {
    var c = currentCard();
    return c ? String(c.word.w).toLowerCase() : null;
  }
  if (UI.screen === 'diag' && diag) {
    var dw = diag.words[diag.idx];
    return dw ? String(dw.w).toLowerCase() : null;
  }
  if (UI.screen === 'quiz' && quiz) {
    var q = quizItem(quiz.idx);
    if (q && q.entry && q.entry.exA) return null;   /* 회화 표현은 단어 보관함에 담지 않아요 */
    return q ? String(q.key).toLowerCase() : null;
  }
  if (UI.screen === 'confDrill' && confDrill) {
    var cw = confDrill.queue[confDrill.idx];
    return cw ? String(cw).toLowerCase() : null;
  }
  if (UI.screen === 'prefixQuiz' && prefixQuiz) {
    var pq = prefixQuiz.queue[prefixQuiz.idx];
    return pq && pq.target ? String(pq.target.w).toLowerCase() : null;
  }
  return null;
}
function toggleStarCurrent() {
  var key = currentStarKey();
  if (!key) return false;
  var on = toggleStar(key);
  if (on === null) return false;
  var entry = BY_WORD[key];
  toast(on ? '★ 안 외워지는 단어에 담았어요 · ' + (entry ? entry.w : '') : '★ 보관함에서 뺐어요 · ' + (entry ? entry.w : ''));
  return true;
}

/* ---------- 진도 내보내기 / 가져오기 ---------- */
/* 내보내기 형식 (안드로이드 앱과 동일):
 * {"version":1, "exportedAt":"ISO", "progress":{단어: 진도}}
 * progress는 localStorage의 state.prog와 같은 구조예요. 클라우드 없이 파일로만 주고받아요. */
function readLocalJson(key) {
  try { var v = JSON.parse(localStorage.getItem(key) || 'null'); return (v && typeof v === 'object') ? v : null; }
  catch (e) { return null; }
}
function buildExportObject(now) {
  function copyMap(m) { var o = {}; Object.keys(m || {}).forEach(function (k) { o[k] = m[k]; }); return o; }
  var theme = null;
  try { theme = localStorage.getItem(THEME_KEY); } catch (e) {}
  /* 기기 이전 때 진도가 빠지지 않게 먼저 외우기(preProg)·완벽·진단·설정·테마·
   * 암기팁 빈칸(tipq)·심플 암기카드 설정(fc)까지 함께 담아요. version은 1 유지
   * (옛 앱이 읽어도 모르는 칸은 무시하고, 새 앱은 옛 파일의 빠진 칸을 건너뜁니다). */
  return { version: 1, exportedAt: (now || new Date()).toISOString(),
    progress: state.prog || {}, known: copyMap(state.known), starred: copyMap(state.star),
    unknown: copyMap(state.unknownBox), perfect: copyMap(state.perfect),
    preProg: copyMap(state.preProg), diag: copyMap(state.diag), diagDone: !!state.diagDone,
    flagTips: copyMap(state.flagTips), fcSeen: copyMap(state.fcSeen),
    subProg: state.subProg || {}, pre: state.pre || {}, preSeen: state.preSeen || {},
    preOrderKeys: state.preOrderKeys || [], daily: state.daily || {},
    settings: { newPerDay: state.newPerDay, difficulty: state.difficulty, order: state.order,
      examOnly: state.examOnly, targetExam: state.targetExam, quizType: state.quizType,
      quizCount: state.quizCount, studyMode: state.studyMode, answerMode: state.answerMode,
      preCount: state.preCount, diagCount: state.diagCount, autoSpeak: state.autoSpeak },
    theme: (theme === 'dark' || theme === 'light') ? theme : null,
    tqTouch: isTqTouch(),
    tipq: readLocalJson('memapp.tipquiz.v1'),
    fc: readLocalJson('memapp.fc.v1') };
}
function exportProgress() {
  var data = buildExportObject(new Date());
  var json = JSON.stringify(data);
  var fname = 'memorization-progress-' + dayStr(new Date()) + '.json';
  var Plugins = (typeof window !== 'undefined' && window.Capacitor && window.Capacitor.Plugins) || {};
  if (Plugins.Filesystem && Plugins.Share) {
    /* APK(안드로이드): WebView에서는 파일 다운로드가 안 되니까, 캐시에 쓰고 공유 시트로 보내요 */
    Plugins.Filesystem.writeFile({ path: fname, data: json, directory: 'CACHE', encoding: 'utf8' })
      .then(function (r) { return Plugins.Share.share({ title: '진도 내보내기', dialogTitle: '진도 파일 보내기', url: r.uri }); })
      .catch(function () { fallbackDownload(json, fname); });
    return;
  }
  fallbackDownload(json, fname);
}
function fallbackDownload(json, fname) {
  var blob = new Blob([json], { type: 'application/json' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = fname;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
}
/* 단어별 최신 진도 고르기.
 * due만 보면 '성공(내일 due) → 이후 실패(10분 due)' 순서가 뒤집혀요(실패 쪽 due가 더 이름).
 * 그래서 ① updatedAt(있으면) ② lastDay ③ 누적 시도 횟수(succ+fails — 나중 기록일수록 큼)
 * ④ 성공한 날 수 ⑤ due 순으로 비교해요. */
function pickLatestProgress(a, b) {
  if (!a) return b;
  if (!b) return a;
  var ua = Date.parse(a.updatedAt || '') || 0, ub = Date.parse(b.updatedAt || '') || 0;
  if (ua && ub && ua !== ub) return ub > ua ? b : a;
  var la = a.lastDay || '', lb = b.lastDay || '';
  if (la && lb && la !== lb) return lb > la ? b : a;
  var ta = (a.succ || 0) + (a.fails || 0), tb = (b.succ || 0) + (b.fails || 0);
  if (tb !== ta) return tb > ta ? b : a;
  var sa = (a.succDays || []).length, sb = (b.succDays || []).length;
  if (sb !== sa) return sb > sa ? b : a;
  var da = a.due || 0, db = b.due || 0;
  if (db !== da) return db > da ? b : a;
  return a;
}
function mergeProgress(imported) {
  var added = 0, updated = 0, kept = 0;
  Object.keys(imported || {}).forEach(function (rawK) {
    var k = String(rawK).toLowerCase();
    if (!BY_WORD[k]) return;   /* 단어장에 없는 키는 가져오지 않아요 (삭제 단어 진도 재유입 방지) */
    var incoming = imported[rawK];
    if (!incoming || typeof incoming !== 'object') return;
    var cur = state.prog[k];
    if (!cur) { state.prog[k] = incoming; added++; return; }
    var winner = pickLatestProgress(cur, incoming);
    if (winner === incoming) { state.prog[k] = incoming; updated++; }
    else kept++;
  });
  return { added: added, updated: updated, kept: kept };
}
function importProgressFile(file, done) {
  var reader = new FileReader();
  reader.onload = function () {
    var result;
    try {
      var data = JSON.parse(reader.result);
      if (!data || data.version !== 1 || !data.progress || typeof data.progress !== 'object') {
        throw new Error('형식이 달라요');
      }
      var counts = mergeProgress(data.progress);
      var knownAdded = 0;
      /* '이미 알아요' 목록도 같이 옮겨요 (예전 파일에는 없어요 — 없으면 건너뜀) */
      if (data.known && typeof data.known === 'object') {
        if (!state.known) state.known = {};
        Object.keys(data.known).forEach(function (rawK) {
          var k = String(rawK).toLowerCase();
          if (!BY_WORD[k]) return;
          if (!state.known[k]) { state.known[k] = data.known[rawK] || new Date().toISOString(); knownAdded++; }
        });
      }
      /* ★ 안 외워지는 단어 보관함도 같이 옮겨요 (예전 파일에는 없어요 — 없으면 건너뜀) */
      var starAdded = 0;
      if (data.starred && typeof data.starred === 'object') {
        if (!state.star) state.star = {};
        Object.keys(data.starred).forEach(function (rawK) {
          var k = String(rawK).toLowerCase();
          if (!BY_WORD[k]) return;
          if (!state.star[k]) { state.star[k] = data.starred[rawK] || new Date().toISOString(); starAdded++; }
        });
      }
      /* 📕 모르는 단어도 같이 옮겨요 (예전 파일에는 없어요 — 없으면 건너뜀) */
      if (data.unknown && typeof data.unknown === 'object') {
        if (!state.unknownBox) state.unknownBox = {};
        Object.keys(data.unknown).forEach(function (rawK) {
          var k = String(rawK).toLowerCase();
          if (!BY_WORD[k]) return;
          if (!state.unknownBox[k]) state.unknownBox[k] = data.unknown[rawK] || new Date().toISOString();
        });
      }
      /* 🃏 암기카드 진도(헷갈리는 단어·회화·접두사)도 같이 옮겨요 (예전 파일에는 없어요 — 없으면 건너뜀) */
      var cardAdded = 0;
      if (data.subProg && typeof data.subProg === 'object') {
        ['conf', 'idiom', 'prefix'].forEach(function (kind) {
          var src = data.subProg[kind];
          if (!src || typeof src !== 'object') return;
          var dst = subStore(kind);
          Object.keys(src).forEach(function (k) {
            var inc = src[k];
            if (!inc || typeof inc !== 'object') return;
            var cur = dst[k];
            if (!cur || (inc.n || 0) > (cur.n || 0)) { dst[k] = inc; cardAdded++; }
          });
        });
      }
      if (data.pre && typeof data.pre === 'object') { if (!state.pre) state.pre = {}; Object.keys(data.pre).forEach(function (k) { if (state.pre[k] == null) state.pre[k] = data.pre[k]; }); }
      if (data.preSeen && typeof data.preSeen === 'object') { if (!state.preSeen) state.preSeen = {}; Object.keys(data.preSeen).forEach(function (rawK) { var k = String(rawK).toLowerCase(); if (BY_WORD[k] && !state.preSeen[k]) state.preSeen[k] = data.preSeen[rawK]; }); }
      if (Array.isArray(data.preOrderKeys) && data.preOrderKeys.length) {
        state.preOrderKeys = data.preOrderKeys.map(function (k) { return String(k).toLowerCase(); })
          .filter(function (k) { return !!BY_WORD[k]; });
      }
      /* 먼저 외우기 평가(preProg): 평가 횟수(n)가 더 많은 쪽을 최신으로 봐요 */
      if (data.preProg && typeof data.preProg === 'object') {
        if (!state.preProg) state.preProg = {};
        Object.keys(data.preProg).forEach(function (rawK) {
          var k = String(rawK).toLowerCase();
          if (!BY_WORD[k]) return;
          var inc = data.preProg[rawK];
          if (!inc || typeof inc !== 'object') return;
          var cur = state.preProg[k];
          if (!cur || (inc.n || 0) > (cur.n || 0)) state.preProg[k] = inc;
        });
      }
      /* 완벽으로 뺀 단어·진단 결과·오류 표시·오늘 본 기록: 합집합으로 옮겨요 */
      if (data.perfect && typeof data.perfect === 'object') {
        if (!state.perfect) state.perfect = {};
        Object.keys(data.perfect).forEach(function (rawK) {
          var k = String(rawK).toLowerCase();
          if (BY_WORD[k] && !state.perfect[k]) state.perfect[k] = data.perfect[rawK] || new Date().toISOString();
        });
      }
      if (data.diag && typeof data.diag === 'object') {
        if (!state.diag) state.diag = {};
        Object.keys(data.diag).forEach(function (rawK) {
          var k = String(rawK).toLowerCase();
          if (BY_WORD[k] && state.diag[k] == null) state.diag[k] = data.diag[rawK];
        });
      }
      if (data.diagDone) state.diagDone = true;
      if (data.flagTips && typeof data.flagTips === 'object') {
        if (!state.flagTips) state.flagTips = {};
        Object.keys(data.flagTips).forEach(function (k) {
          if (state.flagTips[k] == null) state.flagTips[k] = data.flagTips[k];
        });
      }
      if (data.fcSeen && typeof data.fcSeen === 'object') {
        if (!state.fcSeen) state.fcSeen = {};
        Object.keys(data.fcSeen).forEach(function (rawK) {
          var k = String(rawK).toLowerCase();
          if (BY_WORD[k] && !state.fcSeen[k]) state.fcSeen[k] = data.fcSeen[rawK];
        });
      }
      /* 설정: 허용 값만 골라 적용해요 (loadState의 검증 규칙과 같게) */
      if (data.settings && typeof data.settings === 'object') {
        var st = data.settings;
        if ([100, 150, 300, 500, 700].indexOf(st.newPerDay) !== -1) state.newPerDay = st.newPerDay;
        if (['all', 'basic', 'hard', 'expl', 'bg28', 'kimyoung'].indexOf(st.difficulty) !== -1) state.difficulty = st.difficulty;
        if (['freq', 'easy-first', 'hard-first', 'random'].indexOf(st.order) !== -1) { state.order = st.order; state.orderMigrated = 1; }
        if (typeof st.examOnly === 'boolean') state.examOnly = st.examOnly;
        if (st.targetExam === 'auto' || examByName(st.targetExam)) state.targetExam = st.targetExam;
        if (QUIZ_TYPES.indexOf(st.quizType) !== -1) state.quizType = st.quizType;
        if (QUIZ_COUNTS.indexOf(st.quizCount) !== -1) state.quizCount = st.quizCount;
        if (['mix', 'newOnly', 'newFirst'].indexOf(st.studyMode) !== -1) state.studyMode = st.studyMode;
        if (['write', 'mc', 'mix'].indexOf(st.answerMode) !== -1) state.answerMode = st.answerMode;
        if ([50, 100, 200, 300].indexOf(st.preCount) !== -1) state.preCount = st.preCount;
        if ([10, 20, 40].indexOf(st.diagCount) !== -1) state.diagCount = st.diagCount;
        if (typeof st.autoSpeak === 'boolean') state.autoSpeak = st.autoSpeak;
      }
      if (data.theme === 'dark' || data.theme === 'light') applyTheme(data.theme, true);
      if (typeof data.tqTouch === 'boolean') setTqTouch(data.tqTouch);
      /* 암기팁 빈칸 진도(tipq): 기존 기록이 있으면 hist는 합집합(기존 우선),
       * 위치(pos)는 더 진행된 쪽, 구간·순서는 지금 기기 설정을 유지해요. */
      if (data.tipq && typeof data.tipq === 'object') {
        try {
          var curTipq = readLocalJson('memapp.tipquiz.v1');
          if (!curTipq) {
            localStorage.setItem('memapp.tipquiz.v1', JSON.stringify(data.tipq));
          } else {
            var mergedTipq = curTipq;
            mergedTipq.hist = mergedTipq.hist || {};
            Object.keys(data.tipq.hist || {}).forEach(function (k) {
              if (mergedTipq.hist[k] == null) mergedTipq.hist[k] = data.tipq.hist[k];
            });
            mergedTipq.pos = mergedTipq.pos || {};
            Object.keys(data.tipq.pos || {}).forEach(function (k) {
              if ((data.tipq.pos[k] || 0) > (mergedTipq.pos[k] || 0)) mergedTipq.pos[k] = data.tipq.pos[k];
            });
            localStorage.setItem('memapp.tipquiz.v1', JSON.stringify(mergedTipq));
          }
          if (typeof TIPQ !== 'undefined' && TIPQ) TIPQ.state = tqLoadState();
        } catch (e) {}
      }
      /* 심플 암기카드 설정(fc): 설정값이라 가져온 값을 그대로 적용해요 */
      if (data.fc && typeof data.fc === 'object') {
        try { localStorage.setItem('memapp.fc.v1', JSON.stringify(data.fc)); } catch (e) {}
        if (typeof FC !== 'undefined' && FC) FC.cfg = fcLoadCfg();
      }
      saveState(state);
      result = { ok: true, added: counts.added, updated: counts.updated, kept: counts.kept, knownAdded: knownAdded, starAdded: starAdded, cardAdded: cardAdded, exportedAt: data.exportedAt || '' };
    } catch (e) {
      result = { ok: false, error: '이 파일은 진도 파일이 아니에요. 내보내기로 만든 JSON 파일을 골라 주세요.' };
    }
    if (done) done(result);
  };
  reader.onerror = function () { if (done) done({ ok: false, error: '파일을 읽을 수 없어요.' }); };
  reader.readAsText(file);
}

/* 단어장에서 삭제된 단어의 옛 진도를 정리해요 (데이터를 불러온 뒤 부팅 때 한 번).
 * prog가 남아 있으면 복습 카운트만 늘고 세션에는 안 나오는 모순이 생겼어요.
 * flagTips(오류 신고 목록)는 복사해 보낼 수 있게 그대로 둡니다. */
function pruneDeletedWordProgress() {
  if (!WORDS.length) return 0;
  var removed = 0;
  ['prog', 'known', 'star', 'unknownBox', 'perfect', 'preProg', 'preSeen', 'diag', 'fcSeen'].forEach(function (name) {
    var map = state[name];
    if (!map || typeof map !== 'object') return;
    Object.keys(map).forEach(function (k) {
      var lk = String(k).toLowerCase();
      if (!BY_WORD[lk]) { delete map[k]; removed++; }
      else if (k !== lk && map[lk] == null) { map[lk] = map[k]; delete map[k]; }
    });
  });
  if (Array.isArray(state.recent)) {
    var before = state.recent.length;
    state.recent = state.recent.filter(function (k) { return !!BY_WORD[String(k).toLowerCase()]; });
    removed += before - state.recent.length;
  }
  if (Array.isArray(state.preOrderKeys)) {
    state.preOrderKeys = state.preOrderKeys.filter(function (k) { return !!BY_WORD[String(k).toLowerCase()]; });
  }
  if (removed) saveState(state);
  return removed;
}

/* ---------- 화면 도구 ---------- */
var WORDS = [];
var BY_WORD = {};
var GROUPS = {};
var CONFUSABLES = []; /* 헷갈리는 단어 비교 묶음 (confusables.json, 못 불러오면 빈 채로) */
var PREFIXES = [];      /* 접두사 방향 지도 (prefixes.json) */
var PREFIX_ROOTS = [];  /* 같은 어근 짝꿍 세트 (prefixes.json) */
var confDrill = null; /* {group, queue:[단어], idx, correct} — 세션 전용, 저장 안 해요 */
var prefixUi = { tab: 'map', pid: '', page: 0, rid: '' }; /* 접두사 화면 상태 (세션 전용) */
var prefixQuiz = null; /* {queue, idx, correct, wrong, onlyId} — 세션 전용 */
var _prefixPool = {};  /* 접두사별 수록 단어 목록 캐시 */
var state = loadState();
/* 덮어쓰기 직전 백업(cloudbackup)이 남아 있으면 첫 pull 전에 자동 복구해요 */
try { if (typeof cloudRestoreBackupIfAny === 'function') cloudRestoreBackupIfAny(); } catch (e) {}
var session = null; /* {cards:[], idx:0, correct:0, total:0} */
var diag = null;
var UI = { screen: 'boot', answered: false, nextFn: null, hideMean: false, wrongFilter: 'all',
  starQuizType: 'mean', backFn: null, navFrom: 'home' };

function el(id) { return document.getElementById(id); }
/* 받침 유무에 따라 조사를 골라요 (‘여권’은 / ‘뜻’는 → ‘여권’은, ‘뜻’은) */
function josa(word, withBatchim, withoutBatchim) {
  var s = String(word || '');
  if (!s) return withoutBatchim;
  var c = s.charCodeAt(s.length - 1);
  if (c < 0xAC00 || c > 0xD7A3) return withoutBatchim; /* 한글 음절이 아니면 기본형 */
  return ((c - 0xAC00) % 28) ? withBatchim : withoutBatchim;
}
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function todayStr() { return dayStr(new Date()); }
function fmt(n) { try { return Number(n).toLocaleString('ko-KR'); } catch (e) { return String(n); } }

function toast(msg) {
  var t = el('toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite');
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(function () { t.classList.remove('show'); }, 3200);
}

/* 되돌리기가 붙은 토스트 — '완전 외움 · 제외'할 때 숨은 2번 뜻과 함께 잠깐 띄워요. */
function hideToastUndo() {
  var t = el('undotoast');
  if (t) t.classList.remove('show');
}
function toastUndo(msgHtml, actionLabel, onAction, ms) {
  var t = el('undotoast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'undotoast';
    t.setAttribute('role', 'status');
    t.setAttribute('aria-live', 'polite');
    document.body.appendChild(t);
  }
  t.innerHTML = '<span class="ut-msg">' + msgHtml + '</span>'
    + '<button class="ut-act" type="button">' + actionLabel + '</button>';
  /* 다음 프레임에 켜야 전환 효과가 보여요 */
  requestAnimationFrame(function () { t.classList.add('show'); });
  clearTimeout(toastUndo._timer);
  var btn = t.querySelector('.ut-act');
  if (btn) {
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      clearTimeout(toastUndo._timer);
      hideToastUndo();
      if (onAction) onAction();
    });
  }
  toastUndo._timer = setTimeout(hideToastUndo, ms || 4000);
}
/* '완전 외움 · 제외' 공통: 숨은 2번 뜻을 알려 주고, 바로 되돌릴 수 있게 해요. */
function excludeWithUndo(key, entry) {
  key = String(key || '').toLowerCase();
  var e = entry || BY_WORD[key];
  markKnown(key);
  var ms = (e && e.ms) || [];
  var msg = '<b>' + esc(e ? e.w : key) + '</b> 제외됨'
    + (ms.length ? '<span class="ut-sub">숨은 뜻: ' + esc(ms.map(function (m, i) { return (i + 2) + '. ' + m; }).join('  ')) + '</span>' : '');
  toastUndo(msg, '되돌리기', function () {
    unmarkKnown(key);
    toast('다시 출제에 넣었어요 · ' + (e ? e.w : key));
  }, ms.length ? 4200 : 3200);
}

/* ---------- 되돌리기 (버튼 전용, 단축키 없음) ----------
 * 잘못 눌렀을 때 전 단어로 돌아가고, 그 단어의 안다/모른다·SRS 기록까지
 * 누르기 전 상태로 되돌려 다시 선택할 수 있게 해요. */
function cloneJson(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
var UNDO_KEY_MAPS = ['prog', 'known', 'unknownBox', 'star', 'perfect', 'diag', 'preProg', 'fcSeen', 'preSeen'];
function snapshotKeyState(key) {
  key = String(key || '').toLowerCase();
  var s = { key: key, maps: {} };
  UNDO_KEY_MAPS.forEach(function (m) {
    var map = state[m];
    s.maps[m] = (map && Object.prototype.hasOwnProperty.call(map, key)) ? cloneJson(map[key]) : undefined;
  });
  return s;
}
function restoreKeyState(s) {
  if (!s) return;
  UNDO_KEY_MAPS.forEach(function (m) {
    if (!state[m] || typeof state[m] !== 'object') state[m] = {};
    if (s.maps[m] === undefined) delete state[m][s.key];
    else state[m][s.key] = cloneJson(s.maps[m]);
  });
}
/* 틀린 단어 재출제 공통: 몇 번 틀렸는지 + 암기팁을 같이 보여 주고,
 * 재출제에서 한 번 맞혀도 바로 없어지지 않고 연속 2번 맞혀야 큐에서 빠져요.
 * 틀리면 연속 정답은 0으로 돌아가고 틀린 횟수가 1 늘어요. */
function retryWrongN(item) { return item ? (item.wrongN || item.isRequeue || 0) : 0; }
function retryStreak(item) { return item ? (item.retryStreak || 0) : 0; }
function retryTipHtml(entry) {
  if (!entry || !entry.assoc) return assocOnlyHtml(entry);
  var a = maskMeaningInAssoc(entry, String(entry.assoc));
  /* 철자·단어 고르기 문제에서 영단어 자체가 팁에 그대로 보이지 않게 가려요 */
  var w = String(entry.w || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (w) a = a.replace(new RegExp(w, 'gi'), '○○○');
  return '<div class="assoc-tip"><b>💡 암기팁(연상) · 뜻은 가렸어요</b><span>' + esc(a) + '</span></div>';
}
function retryBannerHtml(entry, wrongN, streak, tipHtml) {
  if (!wrongN) return '';
  var msg = streak >= 1 ? '연속 정답 ' + streak + '/2 · 한 번 더 맞히면 완료' : '연속 2번 맞혀야 완료';
  return '<div class="leech"><span>🔁 틀렸던 단어 · <b>' + wrongN + '번 틀림</b> · ' + msg + '</span></div>'
    + (tipHtml != null ? tipHtml : retryTipHtml(entry));
}
function retryNoteHtml() {
  return '<p class="note">🔁 한 번 더 맞히면 완료예요 (연속 정답 1/2). 나머지 단어를 한 바퀴 돌고 나서 다시 나와요.</p>';
}
function undoBtnHtml(id, enabled) {
  return '<button class="mini undo-btn" type="button" id="' + id + '"' + (enabled ? '' : ' disabled')
    + ' style="margin:6px 0">↩ 되돌리기</button>';
}
function pushUndoStack(owner, snap) {
  if (!owner || !snap) return;
  if (!owner.undoStack) owner.undoStack = [];
  owner.undoStack.push(snap);
  if (owner.undoStack.length > 50) owner.undoStack.shift();
  ['card-undo', 'quiz-undo', 'ab-undo', 'conf-undo', 'prefix-undo', 'sub-undo', 'fc-undo'].forEach(function (id) {
    var b = el(id);
    if (b) b.disabled = false;
  });
}
/* 본세션 카드 되돌리기 */
function sessionPushUndo() {
  if (!session) return;
  var c = currentCard();
  if (!c) return;
  pushUndoStack(session, { idx: session.idx, cards: session.cards.slice(), correct: session.correct,
    total: session.total, wrongKeys: (session.wrongKeys || []).slice(), knownCount: session.knownCount || 0,
    hesitant: cloneJson(session.hesitant || {}), keyState: snapshotKeyState(c.word.w) });
}
function sessionUndo() {
  if (!session || !session.undoStack || !session.undoStack.length) { toast('되돌릴 이전 단어가 없어요'); return; }
  var u = session.undoStack.pop();
  session.cards = u.cards; session.idx = u.idx; session.correct = u.correct; session.total = u.total;
  session.wrongKeys = u.wrongKeys; session.knownCount = u.knownCount; session.hesitant = u.hesitant;
  restoreKeyState(u.keyState);
  saveState(state);
  toast('↩ 이전 단어로 되돌렸어요');
  renderCard();
}
/* 빠른 퀴즈 되돌리기 */
function quizPushUndo() {
  if (!quiz) return;
  var q = quizItem(quiz.idx);
  if (!q) return;
  pushUndoStack(quiz, { idx: quiz.idx, queue: quiz.queue.slice(), correct: quiz.correct,
    wrong: cloneJson(quiz.wrong || []), knownCount: quiz.knownCount || 0, total: quiz.total,
    allPool: quiz.all ? quiz.all.pool.slice() : null, allConf: quiz.all ? quiz.all.conf.slice() : null,
    allFlip: quiz.all ? quiz.all.kindFlip : 0, requeueTail: (quiz.requeueTail || []).slice(),
    keyState: snapshotKeyState(q.key) });
}
function quizUndo() {
  if (!quiz || !quiz.undoStack || !quiz.undoStack.length) { toast('되돌릴 이전 단어가 없어요'); return; }
  var u = quiz.undoStack.pop();
  quiz.queue = u.queue; quiz.idx = u.idx; quiz.correct = u.correct; quiz.wrong = u.wrong;
  quiz.knownCount = u.knownCount; quiz.total = u.total;
  if (quiz.all && u.allPool) { quiz.all.pool = u.allPool; quiz.all.conf = u.allConf; quiz.all.kindFlip = u.allFlip; }
  quiz.requeueTail = u.requeueTail || [];
  restoreKeyState(u.keyState);
  saveState(state);
  toast('↩ 이전 단어로 되돌렸어요');
  renderQuizCard();
}
/* 심플 암기카드 되돌리기 */
function fcPushUndo() {
  if (!FC || !FC.cur) return;
  pushUndoStack(FC, { idx: FC.idx, cards: FC.cards.slice(), flip: FC.flip, retry: cloneJson(FC.retry || {}),
    keyState: snapshotKeyState(FC.cur.w) });
}
function fcUndo() {
  if (!FC || !FC.undoStack || !FC.undoStack.length) { toast('되돌릴 이전 단어가 없어요'); return; }
  var u = FC.undoStack.pop();
  FC.cards = u.cards; FC.idx = u.idx; FC.flip = u.flip; FC.retry = u.retry || {};
  restoreKeyState(u.keyState);
  saveState(state);
  toast('↩ 이전 단어로 되돌렸어요');
  renderFlashcard();
}
/* 보조 암기카드(헷갈리는·관용·접두사) 되돌리기 */
function subPushUndo() {
  if (!subCard) return;
  var c = subCard.cards[subCard.idx];
  if (!c) return;
  var subMap = (state.subProg && state.subProg[subCard.kind]) || {};
  pushUndoStack(subCard, { idx: subCard.idx, cards: subCard.cards.slice(),
    rated: cloneJson(subCard.rated || { yes: 0, vague: 0, no: 0 }), flip: subCard.flip,
    subKey: c.key, subPrev: Object.prototype.hasOwnProperty.call(subMap, c.key) ? cloneJson(subMap[c.key]) : undefined,
    keyState: snapshotKeyState(c.key) });
}
function subUndo() {
  if (!subCard || !subCard.undoStack || !subCard.undoStack.length) { toast('되돌릴 이전 단어가 없어요'); return; }
  var u = subCard.undoStack.pop();
  subCard.cards = u.cards; subCard.idx = u.idx; subCard.rated = u.rated; subCard.flip = u.flip; subCard.hint = false;
  if (!state.subProg) state.subProg = {};
  if (!state.subProg[subCard.kind]) state.subProg[subCard.kind] = {};
  if (u.subPrev === undefined) delete state.subProg[subCard.kind][u.subKey];
  else state.subProg[subCard.kind][u.subKey] = cloneJson(u.subPrev);
  restoreKeyState(u.keyState);
  saveState(state);
  toast('↩ 이전 단어로 되돌렸어요');
  renderSubCard();
}
/* A vs B · 헷갈리는 단어 · 접두사 퀴즈 되돌리기 */
function abPushUndo() {
  if (!AB || !AB.cur) return;
  pushUndoStack(AB, { i: AB.i, qs: AB.qs.slice(), correct: AB.correct, keyState: snapshotKeyState(AB.cur.ask.w) });
}
function abUndo() {
  if (!AB || !AB.undoStack || !AB.undoStack.length) { toast('되돌릴 이전 단어가 없어요'); return; }
  var u = AB.undoStack.pop();
  AB.qs = u.qs; AB.i = u.i; AB.correct = u.correct; AB.answered = false;
  restoreKeyState(u.keyState);
  saveState(state);
  toast('↩ 이전 단어로 되돌렸어요');
  renderABQuestion();
}
function confPushUndo() {
  if (!confDrill) return;
  var w = confDrill.queue[confDrill.idx];
  if (!w) return;
  pushUndoStack(confDrill, { idx: confDrill.idx, queue: confDrill.queue.slice(), correct: confDrill.correct,
    wrong: (confDrill.wrong || []).slice(), requeue: cloneJson(confDrill.requeue || {}), retry: cloneJson(confDrill.retry || {}),
    keyState: snapshotKeyState(w) });
}
function confUndo() {
  if (!confDrill || !confDrill.undoStack || !confDrill.undoStack.length) { toast('되돌릴 이전 단어가 없어요'); return; }
  var u = confDrill.undoStack.pop();
  confDrill.queue = u.queue; confDrill.idx = u.idx; confDrill.correct = u.correct;
  confDrill.wrong = u.wrong; confDrill.requeue = u.requeue; confDrill.retry = u.retry || {};
  restoreKeyState(u.keyState);
  saveState(state);
  toast('↩ 이전 단어로 되돌렸어요');
  renderConfDrill();
}
function prefixPushUndo() {
  if (!prefixQuiz) return;
  var q = prefixQuiz.queue[prefixQuiz.idx];
  if (!q) return;
  pushUndoStack(prefixQuiz, { idx: prefixQuiz.idx, queue: prefixQuiz.queue.slice(), correct: prefixQuiz.correct,
    wrong: (prefixQuiz.wrong || []).slice(), keyState: snapshotKeyState(q.target.w) });
}
function prefixUndo() {
  if (!prefixQuiz || !prefixQuiz.undoStack || !prefixQuiz.undoStack.length) { toast('되돌릴 이전 단어가 없어요'); return; }
  var u = prefixQuiz.undoStack.pop();
  prefixQuiz.queue = u.queue; prefixQuiz.idx = u.idx; prefixQuiz.correct = u.correct; prefixQuiz.wrong = u.wrong;
  restoreKeyState(u.keyState);
  saveState(state);
  toast('↩ 이전 단어로 되돌렸어요');
  renderPrefixQuiz();
}

/* 피드백 아래 "다음" 버튼: 화면 아래에 고정해서, 해설이 길어도 항상 누를 수 있어요. */
function clearActionBar() {
  var bar = el('actionbar');
  if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  var ovl = el('assoc-overlay');
  if (ovl && ovl.parentNode) ovl.parentNode.removeChild(ovl);
  if (document.body) {
    document.body.classList.remove('has-bar');
    document.body.classList.remove('cardview');
  }
  /* 화면을 바꿀 때는 항상 맨 위에서 시작해요 */
  try { window.scrollTo(0, 0); } catch (e) {}
}
function showActionBar(label, fn) {
  clearActionBar();
  var bar = document.createElement('div');
  bar.className = 'actionbar';
  bar.id = 'actionbar';
  bar.innerHTML = '<div class="inner"><button class="cta" type="button" id="action-next">' + label + '</button>'
    + '<p class="kbd-hint bar-hint"><kbd>Space</kbd> / <kbd>Enter</kbd> 다음</p></div>';
  document.body.appendChild(bar);
  document.body.classList.add('has-bar');
  var btn = el('action-next');
  if (btn) btn.addEventListener('click', fn);
  UI.nextFn = fn;
}
/* 채점 피드백이 화면 아래로 밀려 있을 때 보이게 끌어 와요 (해설이 길어도 바로 보이게) */
function revealFeedback() {
  var fb = el('fb');
  if (!fb || !fb.innerHTML) return;
  /* 하단 버튼을 붙이면서 화면을 맨 위로 되돌리기 때문에, 그 뒤에 살짝 늦춰 끌어와요 */
  setTimeout(function () {
    try {
      var y = fb.getBoundingClientRect().top + window.pageYOffset - 80;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    } catch (e) {}
  }, 60);
}
function feedbackPanel(ok, statusHtml, answerHtml, bodyHtml) {
  return '<div class="feedback ' + (ok ? 'good' : 'bad') + '">'
    + '<div class="fb-top"><div class="fb-status"><span>' + (ok ? '✓' : '✕') + '</span>' + statusHtml + '</div>'
    + '<div class="fb-answer">' + answerHtml + '</div></div>'
    + (bodyHtml || '') + '</div>';
}

/* ---------- 4지선다 고르기: 채점 뒤 '보기 → 원래 단어' 표 ----------
 * 고르기 전에는 절대 그리지 않아요. 보기만 보고 정답을 찍을 수 있으면 안 되니까,
 * 채점(선택·모르겠어요) 뒤에만 '이 보기는 실제로 어느 단어의 뜻이었는지'를 보여 줘요.
 * (운으로 맞혔다 해도 다른 보기가 무슨 단어였는지 남아서 헷갈림이 그 자리에서 풀려요.)
 */
function mcSourceMapHtml(entry, opts, pickedIdx, sense2) {
  var rows = '';
  (opts || []).forEach(function (o, i) {
    if (o.correct) {
      rows += '<div class="r"><span class="mk2 ok">✓</span><span>‘' + esc(o.text) + '’ — <b class="qen">'
        + esc(entry.w) + '</b>' + (sense2 ? '의 두 번째 뜻' : '의 뜻') + '</span></div>';
      return;
    }
    if (!o.word) return;
    var mine = (i === pickedIdx);
    rows += '<div class="r' + (mine ? ' mine' : '') + '"><span class="mk2' + (mine ? ' no' : '') + '">'
      + (mine ? '✕' : '·') + '</span><span>‘' + esc(o.text) + '’ — 원래 <b class="qen">'
      + esc(o.word) + '</b>의 뜻</span></div>';
  });
  if (!rows) return '';
  return '<div class="fb-explain srcmap"><p class="srcmap-k">보기별 원래 단어</p>' + rows + '</div>';
}

/* '조금 애매했어요 · 다시 복습' — 맞혔지만 확실하지 않은 단어를 다시 잡는 버튼.
 * 맞힘으로 기록된 걸 되돌리고(내일 오전 9시 예약 취소) 10분 뒤 + 이번 세션 조금 뒤에 다시 물어요. */
function hesitantBoxHtml() {
  return '<div class="hesitant">'
    + '<button class="btn-hesitant" type="button" id="hesitant">조금 애매했어요 · 다시 복습</button>'
    + '<p class="note center">운으로 맞혔거나 뜻이 흐릿하면 눌러요. 잠시 뒤에 한 번 더 나와요.</p>'
    + '</div>';
}
function bindHesitant() {
  var b = el('hesitant');
  if (b) b.addEventListener('click', markHesitant);
}
function markHesitant() {
  if (!session || !UI.answered) return;
  var c = currentCard();
  if (!c) return;
  var key = String(c.word.w).toLowerCase();
  var now = new Date();
  if (!session.hesitant) session.hesitant = {};
  if (session.hesitant[key]) { toast('이미 다시 볼 단어에 넣었어요'); return; }
  session.hesitant[key] = 1;
  var p = ensureProg(key);
  if (c.kind === 'sense2' || c.mcSense2) {
    /* 두 번째 뜻은 1번 뜻 통과 상태(succ·step)를 건드리지 않고 그 카드만 다시 물어요 */
    delete p.sense2;
    p.sense2Need = 1;
  } else {
    p.succ = Math.max(0, (p.succ || 0) - 1);
    var d = todayStr();
    var at = (p.succDays || []).indexOf(d);
    if (at !== -1) p.succDays.splice(at, 1);
    p.step = Math.max(0, (p.step || 0) - 1);
  }
  p.due = nextDue(now.getTime(), 0, nearestExam(now).ts);   /* 10분 뒤 다시 */
  if (session.correct > 0) session.correct--;
  /* 이번 세션에서 세 장 뒤에 한 번 더 (마지막 카드면 바로 뒤) */
  var at2 = Math.min(session.cards.length, session.idx + 3);
  session.cards.splice(at2, 0, { word: c.word, kind: c.kind, isNew: c.isNew, isRetry: c.isRetry, mcSense2: c.mcSense2, mcByMode: c.mcByMode });
  session.total = session.cards.length;
  saveState(state);
  var b = el('hesitant');
  if (b) { b.disabled = true; b.classList.add('done'); b.textContent = '다시 볼 단어에 넣었어요 ✓'; }
  var wrap = el('app') ? el('app').querySelector('.hesitant') : null;
  var note = wrap ? wrap.querySelector('.note') : null;
  if (note) note.innerHTML = '곧 이 세션에서 한 번 더 나오고, 10분 뒤 복습에도 들어가요.';
  toast('조금 뒤에 한 번 더 나와요');
}

/* ---------- 테마 (라이트 / 다크) ---------- */
function currentTheme() { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }
function applyTheme(t, persist) {
  document.documentElement.setAttribute('data-theme', t);
  var m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', t === 'dark' ? '#101014' : '#F2F4F6');
  var btn = el('theme-toggle');
  if (btn) {
    btn.setAttribute('aria-pressed', t === 'dark' ? 'true' : 'false');
    btn.setAttribute('title', t === 'dark' ? '라이트 모드로 바꾸기' : '다크 모드로 바꾸기');
  }
  if (persist) { try { localStorage.setItem(THEME_KEY, t); } catch (e) {} }
}
function initTheme() {
  var saved = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch (e) {}
  var preferDark = false;
  try { preferDark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) {}
  applyTheme((saved === 'dark' || saved === 'light') ? saved : (preferDark ? 'dark' : 'light'), false);
  try {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onChange = function (ev) {
      var nowSaved = null;
      try { nowSaved = localStorage.getItem(THEME_KEY); } catch (e) {}
      if (nowSaved === 'dark' || nowSaved === 'light') return; /* 직접 고른 게 있으면 그대로 */
      applyTheme(ev.matches ? 'dark' : 'light', false);
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  } catch (e) {}
}
function toggleTheme() { applyTheme(currentTheme() === 'dark' ? 'light' : 'dark', true); }

/* ---------- 발음 듣기 (Web Speech API, en-US) ---------- */
function ttsSupported() {
  try { return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function'; }
  catch (e) { return false; }
}
function pickEnVoice() {
  try {
    var vs = window.speechSynthesis.getVoices() || [];
    var i;
    for (i = 0; i < vs.length; i++) { if (/^en[-_]US$/i.test(vs[i].lang)) return vs[i]; }
    for (i = 0; i < vs.length; i++) { if (/^en[-_]GB$/i.test(vs[i].lang)) return vs[i]; }
    for (i = 0; i < vs.length; i++) { if (/^en/i.test(vs[i].lang)) return vs[i]; }
  } catch (e) {}
  return null;
}
function speak(text, btn) {
  if (!ttsSupported() || !text) return;
  try {
    if (btn) {
      btn.classList.add('playing');
      setTimeout(function () { btn.classList.remove('playing'); }, 1200);
    }
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) window.speechSynthesis.cancel();
    if (window.speechSynthesis.resume) window.speechSynthesis.resume();
    var u = new window.SpeechSynthesisUtterance(String(text));
    u.lang = 'en-US';
    var voice = pickEnVoice();
    if (voice) u.voice = voice;
    u.rate = 0.92;
    u.pitch = 1;
    u.volume = 1;
    if (btn) {
      u.onend = function () { btn.classList.remove('playing'); };
      u.onerror = function () { btn.classList.remove('playing'); };
    }
    window.speechSynthesis.speak(u);
  } catch (e) { if (btn) btn.classList.remove('playing'); }
}
function speakBtn(word) {
  if (!ttsSupported()) return '';
  return '<button class="speak" type="button" data-speak="' + esc(word) + '" aria-label="발음 듣기" title="발음 듣기">'
    + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M11 5.5 6.8 9H3.6v6h3.2L11 18.5z"/><path d="M15.2 9.2a4 4 0 0 1 0 5.6"/><path d="M17.8 6.6a7.6 7.6 0 0 1 0 10.8"/></svg></button>';
}
function bindSpeak(root) {
  var r = root || el('app');
  if (!r) return;
  r.querySelectorAll('[data-speak]').forEach(function (b) {
    b.addEventListener('click', function () { speak(b.getAttribute('data-speak'), b); });
  });
}

/* ---------- 자동 발음 (카드가 바뀌면 영단어를 읽어 줘요) ----------
 * 기본 켜짐(state.autoSpeak). iOS Safari는 사용자 터치 전에는 speechSynthesis가 막혀 있어도
 * 에러를 던지지 않고 그냥 조용해요 — 첫 터치 뒤부터 자연스럽게 나와요.
 * 뒤집기·다시 그리기에서 같은 카드를 두 번 읽지 않게 '카드 토큰'이 바뀔 때만 읽어요. */
var _autoSpoke = '';
/* iOS Safari 음성 잠금 풀기 — 첫 터치 때 조용한 발화로 깨워 둬요 */
var _ttsUnlocked = false;
function unlockTts() {
  if (_ttsUnlocked || !ttsSupported()) return;
  _ttsUnlocked = true;
  try {
    if (window.speechSynthesis.getVoices) window.speechSynthesis.getVoices();
    if (window.speechSynthesis.resume) window.speechSynthesis.resume();
  } catch (e) {}
}
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', unlockTts, { capture: true });
  document.addEventListener('touchend', unlockTts, { capture: true });
  document.addEventListener('keydown', unlockTts, { capture: true });
}
function autoSpeakOn() { return state.autoSpeak !== false; }
function resetAutoSpeak() { _autoSpoke = ''; }
function autoSpeakOnce(token, text) {
  if (!autoSpeakOn()) return;
  if (!text || !ttsSupported()) return;
  if (token && token === _autoSpoke) return;
  _autoSpoke = token || '';
  try { speak(text); } catch (e) {}
}
/* 헤더의 🔊 버튼 — 카드마다 자동 발음 켜기/끄기 */
function syncAutoSpeakBtn() {
  var b = el('autospeak-toggle');
  if (!b) return;
  var on = autoSpeakOn();
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.setAttribute('aria-label', on ? '카드 바뀔 때 발음 자동 재생 끄기' : '카드 바뀔 때 발음 자동 재생 켜기');
  b.title = on ? '발음 자동 재생 켜짐' : '발음 자동 재생 꺼짐';
}
function toggleAutoSpeak() {
  state.autoSpeak = !autoSpeakOn();
  saveState(state);
  syncAutoSpeakBtn();
  toast(state.autoSpeak ? '🔊 카드가 바뀔 때 발음을 읽어 줄게요' : '🔇 발음 자동 재생을 껐어요');
  if (state.autoSpeak) {
    /* 방금 보고 있는 카드부터 다시 들어 볼 수 있게 */
    resetAutoSpeak();
    var t = '';
    if (UI.screen === 'card' && session) { var cc = currentCard(); t = cc ? cc.word.w : ''; }
    else if (UI.screen === 'pre' && pre) { var pcx = pre.cards[pre.idx]; t = pcx ? pcx.word.w : ''; }
    else if (UI.screen === 'starDeep' && starDeep) { var sd = starDeepEntry(); t = sd ? sd.w : ''; }
    if (t) autoSpeakOnce('resume|' + t, t);
  }
}

/* ---------- 🎧 연속 듣기 (단어 → 뜻 자동 재생) ----------
 * 홈에서 고른 범위(난이도 · 김영편입 집중 · 배경지식 28 · 개념용어 · 기출 없는 단어 빼기)의 단어를
 * '기출 빈출' 순서로 영단어(en-US) → 대표 뜻(ko-KR) 순서로 계속 읽어요.
 * 듣기만 하는 모드예요 — 안다·모른다·★·복습 진도(state.prog·known·star·unknownBox)는 건드리지 않아요.
 * iOS Safari는 잠금 화면·다른 앱으로 가면 speechSynthesis를 끊어서, 돌아오면 지금 단어부터 다시 읽어요.
 */
var LISTEN = null;    /* { queue, idx, tok, paused, done, stage, idle, _w } — 저장하지 않는 화면 상태 */
var _listenSeq = 0;   /* 발화 세대 — 취소·다시 읽기에서 옛 콜백이 다음 단어로 넘기지 않게 */
var LISTEN_ICON = {
  pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="7.2" y="5" width="3.4" height="14" rx="1.5"/><rect x="13.4" y="5" width="3.4" height="14" rx="1.5"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="margin-left:3px"><path d="M8.6 5.7a1.35 1.35 0 0 1 2.06-1.15l8.3 5.9a1.35 1.35 0 0 1 0 2.3l-8.3 5.9A1.35 1.35 0 0 1 8.6 17.5z"/></svg>'
};
function pickKoVoice() {
  try {
    var vs = window.speechSynthesis.getVoices() || [];
    var i;
    for (i = 0; i < vs.length; i++) { if (/^ko[-_]KR$/i.test(vs[i].lang)) return vs[i]; }
    for (i = 0; i < vs.length; i++) { if (/^ko/i.test(vs[i].lang)) return vs[i]; }
  } catch (e) {}
  return null;
}
/* '1. 똑바로'처럼 뜻 앞에 붙은 번호는 소리로 읽으면 '일 점 똑바로'가 돼서 떼어요 */
function listenMeanText(entry) {
  return String((entry && entry.mean) || '').replace(/^\s*\d+\.\s*/, '').trim();
}
/* 지금 홈 필터 그대로 + '기출 빈출' 순서 (orderWords가 기출 학교 수 등급 안에서 섞어요) */
function listenQueue() {
  var list = [];
  for (var i = 0; i < WORDS.length; i++) {
    var w = WORDS[i];
    if (!w || !w.w || !w.mean) continue;
    if (!tierMatch(w, state.difficulty)) continue;
    if (examOnly() && !hasExamTag(w)) continue;
    list.push(w);
  }
  return orderWords(list, 'freq');
}
function listenAlive(L, tok) {
  return LISTEN === L && !!L && L.tok === tok && UI.screen === 'listen';
}
/* 한 마디 읽고 끝나면 next(tok) — 끝 이벤트 기준이라 단어 사이가 끊기지 않아요 */
function listenSpeak(L, text, lang, next) {
  var tok = L.tok;
  var str = String(text || '').replace(/\s+/g, ' ').trim();
  if (!str || !ttsSupported()) { if (next) next(tok); return; }
  var syn = window.speechSynthesis;
  var u = new window.SpeechSynthesisUtterance(str);
  u.lang = lang;
  u.rate = lang === 'ko-KR' ? 1 : 0.9;
  u.pitch = 1;
  var v = lang === 'ko-KR' ? pickKoVoice() : pickEnVoice();
  if (v) u.voice = v;
  var settled = false;
  function ok() {
    if (settled) return;
    settled = true;
    if (!listenAlive(L, tok)) return;
    if (next) next(tok);
  }
  u.onend = ok;
  u.onerror = function (ev) {
    if (settled) return;
    var err = (ev && ev.error) || '';
    /* cancel()로 끊은 것은 우리가 시킨 일이에요 — 다음 단어로 넘기지 않아요 */
    if (err === 'interrupted' || err === 'canceled') { settled = true; return; }
    if (err === 'not-allowed' || err === 'audio-busy' || err === 'synthesis-failed') {
      settled = true;
      listenHalt(L, err);
      return;
    }
    ok();
  };
  try { syn.speak(u); } catch (e) { ok(); }
}
/* 브라우저가 소리를 막았을 때(첫 터치 전·오디오 잠김): ▶로 다시 시작할 수 있게 멈춰요 */
function listenHalt(L, err) {
  if (LISTEN !== L) return;
  L.paused = true;
  L.tok = ++_listenSeq;
  try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
  listenPaint(L);
  toast(err === 'not-allowed' ? '🔈 ▶ 를 한 번 눌러 주세요 — 브라우저가 소리를 막았어요' : '🔈 재생이 잠깐 막혔어요 — ▶ 를 눌러 주세요');
}
function listenPlay(L, stage) {
  if (LISTEN !== L || L.paused || L.done) return;
  var it = L.queue[L.idx];
  if (!it) { listenFinish(L); return; }
  L.stage = stage || 'word';
  listenPaint(L);
  if (L.stage === 'mean') {
    listenSpeak(L, listenMeanText(it), 'ko-KR', function (tok) { listenStep(L, tok); });
    return;
  }
  listenSpeak(L, it.w, 'en-US', function (tok) {
    if (!listenAlive(L, tok) || L.paused) return;
    L.stage = 'mean';
    listenSpeak(L, listenMeanText(it), 'ko-KR', function (tok2) { listenStep(L, tok2); });
  });
}
function listenStep(L, tok) {
  if (!listenAlive(L, tok) || L.paused) return;
  L.idx++;
  if (L.idx >= L.queue.length) { listenFinish(L); return; }
  listenPlay(L, 'word');
}
function listenFinish(L) {
  if (LISTEN !== L) return;
  L.done = true;
  L.idx = Math.max(0, L.queue.length - 1);
  listenPaint(L);
}
/* Safari가 아주 드물게 onend를 안 보내요 — 3초 넘게 조용하면 지금 단어부터 다시 읽어요 */
function listenWatch(L) {
  if (L._w) clearInterval(L._w);
  L._w = setInterval(function () {
    if (LISTEN !== L) { clearInterval(L._w); L._w = null; return; }
    if (L.paused || L.done || !L.queue.length) return;
    var syn = window.speechSynthesis;
    if (!syn) return;
    if (syn.speaking || syn.pending) { L.idle = 0; return; }
    L.idle = (L.idle || 0) + 1;
    if (L.idle < 3) return;
    L.idle = 0;
    L.tok = ++_listenSeq;
    listenPlay(L, 'word');
  }, 1000);
}
function listenPaint(L) {
  if (!L || LISTEN !== L) return;
  var it = L.queue[L.idx] || null;
  var wEl = el('ls-word');
  if (!it || !wEl) return;
  var pEl = el('ls-progress'), mEl = el('ls-mean');
  if (pEl) pEl.textContent = fmt(L.idx + 1) + ' / ' + fmt(L.queue.length);
  wEl.textContent = it.w;
  if (mEl) mEl.textContent = listenMeanText(it);
  var stopped = L.paused || L.done;
  var bEl = el('ls-toggle');
  if (bEl) {
    bEl.innerHTML = stopped ? LISTEN_ICON.play : LISTEN_ICON.pause;
    bEl.setAttribute('aria-label', stopped ? '계속 듣기' : '일시정지');
    bEl.setAttribute('aria-pressed', stopped ? 'true' : 'false');
  }
  var nEl = el('ls-note');
  if (nEl) nEl.textContent = L.done
    ? '끝까지 다 들었어요. ▶ 를 누르면 처음부터 다시 들어요.'
    : '화면을 켜 두면 계속 재생돼요 · 잠금 화면이나 다른 앱으로 가면 멈춰요.';
}
function renderListen() {
  UI.screen = 'listen';
  clearActionBar();
  setBack(renderHome);
  noteNav('listen');
  setDday();
  var L = LISTEN;
  var n = L ? L.queue.length : 0;
  var it = (L && n) ? L.queue[L.idx] : null;
  var stopped = !!(L && (L.paused || L.done));
  var html = '';
  html += '<section class="card ls-card">';
  html += '<p class="ls-head"><span>🎧 연속 듣기</span><span class="ls-num" id="ls-progress">'
    + (it ? fmt(L.idx + 1) + ' / ' + fmt(n) : '0 / 0') + '</span></p>';
  html += '<div class="ls-mid">';
  if (it) {
    html += '<div class="ls-word" id="ls-word">' + esc(it.w) + '</div>';
    html += '<div class="ls-mean" id="ls-mean">' + esc(listenMeanText(it)) + '</div>';
  } else {
    html += '<div class="ls-word" id="ls-word" style="font-size:23px">읽을 단어가 없어요</div>';
    html += '<div class="ls-mean" id="ls-mean">홈에서 난이도나 기출 설정을 바꾸면 읽을 단어가 생겨요.</div>';
  }
  html += '</div>';
  if (it) {
    html += '<button class="ls-play" type="button" id="ls-toggle" aria-label="' + (stopped ? '계속 듣기' : '일시정지')
      + '" aria-pressed="' + (stopped ? 'true' : 'false') + '">' + (stopped ? LISTEN_ICON.play : LISTEN_ICON.pause) + '</button>';
    html += '<p class="ls-note" id="ls-note">' + (L.done
      ? '끝까지 다 들었어요. ▶ 를 누르면 처음부터 다시 들어요.'
      : '화면을 켜 두면 계속 재생돼요 · 잠금 화면이나 다른 앱으로 가면 멈춰요.') + '</p>';
  }
  html += '</section>';
  el('app').innerHTML = html;
  var b = el('ls-toggle');
  if (b) b.addEventListener('click', listenToggle);
}
function startListen() {
  if (!ttsSupported()) { toast('이 브라우저는 음성 재생을 지원하지 않아요'); return; }
  stopListen();
  /* 듣는 동안 브금·카드 발음이 겹치지 않게 브금은 끄고 시작해요 */
  try { if (typeof window.__bgmStop === 'function') window.__bgmStop(); } catch (e) {}
  var queue = listenQueue();
  LISTEN = { queue: queue, idx: 0, tok: ++_listenSeq, paused: false, done: false, stage: 'word', idle: 0, _w: null };
  renderListen();
  if (!queue.length) { toast('이 범위에는 읽을 단어가 없어요'); return; }
  listenWatch(LISTEN);
  listenPlay(LISTEN, 'word');
}
function stopListen() {
  var L = LISTEN;
  LISTEN = null;
  if (L && L._w) { clearInterval(L._w); L._w = null; }
  try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
}
function listenToggle() {
  var L = LISTEN;
  if (!L) return;
  if (L.done) {
    L.done = false; L.idx = 0; L.paused = false; L.idle = 0; L.tok = ++_listenSeq;
    listenPlay(L, 'word');
    return;
  }
  if (L.paused) {
    L.paused = false; L.idle = 0; L.tok = ++_listenSeq;
    listenPlay(L, 'word');   /* 멈춘 단어부터 다시 읽어요 */
  } else {
    L.paused = true; L.tok = ++_listenSeq;
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
  }
  listenPaint(L);
}
/* 잠금 화면·다른 앱에 다녀오면 브라우저가 말을 끊어 놓아요 — 돌아오면 지금 단어부터 */
function listenOnVisibility() {
  var L = LISTEN;
  if (!L || UI.screen !== 'listen' || L.paused || L.done) return;
  if (document.hidden) {
    L.tok = ++_listenSeq;
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
    return;
  }
  setTimeout(function () {
    if (LISTEN !== L || L.paused || L.done || UI.screen !== 'listen') return;
    var syn = window.speechSynthesis;
    if (!syn || syn.speaking || syn.pending) return;
    L.tok = ++_listenSeq;
    listenPlay(L, 'word');
  }, 350);
}
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('visibilitychange', listenOnVisibility);
}

/* ---------- 진도 계산 ---------- */
function ensureProg(key) {
  return state.prog[key] || (state.prog[key] = { succ: 0, succDays: [], fails: 0, step: 0, due: null, introduced: todayStr(), sense2: 0, own: '' });
}
function recordSuccess(key, now) {
  var p = ensureProg(key);
  p.updatedAt = now.toISOString();
  p.succ++;
  var d = todayStr();
  p.lastDay = d;   /* 오늘 목표 게이지에 잡히게 */
  if (p.succDays.indexOf(d) === -1) p.succDays.push(d);
  p.step++;
  p.due = successDue(now, p.step);
}
/* 바로 다시 풀기(drill)에서 맞힌 경우: 성공으로 기록하고, 다음 확인은 내일 아침(같은 날 다시 안 나옴) */
function recordRetrySuccess(key, now) {
  var p = ensureProg(key);
  p.updatedAt = now.toISOString();
  p.succ++;
  var d = todayStr();
  if (p.succDays.indexOf(d) === -1) p.succDays.push(d);
  p.step = 0;
  p.due = successDue(now, 0);
}
function recordFail(key, now) {
  var p = ensureProg(key);
  p.updatedAt = now.toISOString();
  p.lastDay = todayStr();
  p.fails++;
  p.step = 0; /* 틀리면 처음 간격(10분)부터 다시 */
  p.due = nextDue(now.getTime(), 0, nearestExam(now).ts);
}
/* 2번 뜻 카드에서 틀렸을 때 — 1번 뜻 통과 상태(succ·step)는 그대로 두고 2번 뜻만 다시 물어요.
 * 여기서 recordFail을 쓰면 단계가 0으로 돌아가 1번 뜻부터 다시 하게 되니 쓰지 않아요. */
function recordSense2Fail(key, now) {
  var p = ensureProg(key);
  p.updatedAt = now.toISOString();
  p.lastDay = todayStr();
  p.fails = (p.fails || 0) + 1;
  p.sense2Need = 1;  /* 다음 재출제도 2번 뜻만 */
  p.due = nextDue(now.getTime(), 0, nearestExam(now).ts); /* 10분 뒤 다시 (step은 유지) */
}
function starsHtml(p) {
  var n = p ? new Set(p.succDays || []).size : 0;
  var s = '';
  for (var i = 0; i < MASTER_SUCCESSES; i++) s += '<span class="' + (i < n ? '' : 'off') + '">★</span>';
  return s;
}
function dueReviews(nowMs) {
  var list = [];
  Object.keys(state.prog).forEach(function (k) {
    var p = state.prog[k];
    if (isKnown(k)) return;
    if (isStarred(k)) return;                    /* ★ 안 외워지는 단어는 일반 복습에 끼지 않아요 (보관함에서만) */
    if (isUnknownBoxed(k)) return;              /* 📕 모르는 단어도 일반 복습에 끼지 않아요 (모르는 단어 칸에서만) */
    if (!inRangeKey(k)) return;                 /* 고른 난이도·배경지식 28 밖 단어는 오늘 복습에서 빼요 */
    if (p.due && p.due <= nowMs && !isMastered(p)) list.push(k);
  });
  list.sort(function (a, b) {
    var pa = state.prog[a], pb = state.prog[b];
    if ((pb.fails || 0) !== (pa.fails || 0)) return (pb.fails || 0) - (pa.fails || 0); /* 틀린 적 많은 단어 먼저 */
    return (pa.due || 0) - (pb.due || 0);
  });
  return list;
}
function endOfTodayMs(nowMs) {
  var d = new Date(nowMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();
}
/* 복습 예정 목록: 지금 / 오늘 중 / 내일 이후 */
function reviewBuckets(nowMs) {
  var end = endOfTodayMs(nowMs);
  var nowList = [], todayList = [], laterList = [];
  Object.keys(state.prog).forEach(function (k) {
    var p = state.prog[k];
    if (!p || !p.due || isMastered(p) || isKnown(k)) return;
    if (isStarred(k)) return;                    /* ★ 담은 단어는 복습 목록에도 넣지 않아요 */
    if (isUnknownBoxed(k)) return;              /* 📕 모르는 단어도 복습 목록에 넣지 않아요 */
    if (!inRangeKey(k)) return;                 /* 목록도 지금 고른 범위만 보여요 */
    if (p.due <= nowMs) nowList.push(k);
    else if (p.due <= end) todayList.push(k);
    else laterList.push(k);
  });
  function byDue(a, b) {
    var pa = state.prog[a], pb = state.prog[b];
    if ((pb.fails || 0) !== (pa.fails || 0)) return (pb.fails || 0) - (pa.fails || 0);
    return (pa.due || 0) - (pb.due || 0);
  }
  nowList.sort(byDue); todayList.sort(byDue); laterList.sort(byDue);
  return { now: nowList, today: todayList, later: laterList };
}
/* 틀린 적 있는 단어: minFails 1 = 한 번이라도, 3 = 집중 관리(어려운 단어) */
function wrongList(minFails) {
  var m = minFails || 1;
  var list = Object.keys(state.prog).filter(function (k) {
    return !!BY_WORD[k] && (state.prog[k].fails || 0) >= m && !isKnown(k) && !isStarred(k) && !isUnknownBoxed(k);
  });
  list.sort(function (a, b) {
    var f = (state.prog[b].fails || 0) - (state.prog[a].fails || 0);
    if (f) return f;
    return (state.prog[a].due || 0) - (state.prog[b].due || 0);
  });
  return list;
}
function masteredCount() {
  var n = 0;
  Object.keys(state.prog).forEach(function (k) { if (BY_WORD[k] && isMastered(state.prog[k])) n++; });
  return n;
}
function leechList() {
  return wrongList(LEECH_FAILS);
}
function setDday() {
  var now = new Date();
  var ex = nearestExam(now);
  var d = daysUntilExam(now);
  var node = el('dday');
  if (!node) return;
  node.innerHTML = '<span>' + esc(ex.name) + ' D-' + d + '</span><span class="cv" aria-hidden="true">▾</span>';
  node.setAttribute('aria-label', '목표 대학 바꾸기 — 지금은 ' + ex.name + ' D-' + d);
  node.title = '목표 대학 바꾸기';
}

/* ---------- 화면 이동: 상단 뒤로가기 · 브라우저 뒤로가기 제스처 ---------- */
var NAV = { depth: 0 };
var _backPending = false;

/* 헤더 왼쪽 뒤로가기 버튼. fn을 주면 보이고, null이면 숨겨요(홈). */
function setBack(fn) {
  UI.backFn = fn || null;
  var b = el('back-btn');
  if (!b) return;
  if (fn) b.classList.remove('hidden');
  else b.classList.add('hidden');
}

/* 화면을 그릴 때마다 호출: 홈에서 서브 화면으로 들어갈 때만 히스토리를 하나 쌓아요. */
function noteNav(name) {
  if (name === 'home') {
    UI.navFrom = 'home';
    if (NAV.depth > 0) { try { history.replaceState(null, ''); } catch (e) {} }
    NAV.depth = 0;
    return;
  }
  if (UI.navFrom !== 'home') return; /* 이미 서브 화면 안에서 움직이는 중 — 쌓지 않음 */
  UI.navFrom = 'sub';
  try { history.pushState({ memapp: 1 }, ''); NAV.depth++; } catch (e) {}
}

/* 뒤로가기 한 번: 현재 화면에 맞는 목적지로 */
function runBackAction() {
  var s = UI.screen;
  if (s === 'confCompare') { renderConfList(); return; }
  if (s === 'confDrill') { confDrillQuit(); return; }
  if (s === 'subIntro') {
    var subB = subIntro && subIntro.back;
    subIntro = null;
    if (typeof subB === 'function') subB(); else renderHome();
    return;
  }
  if (s === 'subCard') { subCardQuit(); return; }
  if (s === 'subDone') {
    var subB2 = (subCard && subCard.back) || (subIntro && subIntro.back);
    subCard = null;
    if (typeof subB2 === 'function') subB2(); else renderHome();
    return;
  }
  if (s === 'prefixRoot') { renderPrefixHome('roots'); return; }
  if (s === 'tipQuiz') { renderHome(); return; }
  if (s === 'listen') { stopListen(); renderHome(); return; }
  if (s === 'prefixQuiz') { prefixQuizQuit(); return; }
  if (s === 'prefixQuizResult') { renderPrefixHome(prefixUi.tab || 'map'); return; }
  if (s === 'pre') { preQuit(); return; }
  if (s === 'preDone') { pre = null; renderHome(); return; }
  if (s === 'starDeep') { starDeep = null; renderStarList(); return; }
  if (s === 'starDeepDone') { starDeep = null; renderStarList(); return; }
  if (s === 'unknownList') { renderHome(); return; }
  if (s === 'card') { finishSession(true); return; }
  if (s === 'diag') { diagQuit(); return; }
  renderHome();
}

function goBack() {
  if (UI.screen === 'home' || UI.screen === 'boot') return;
  if (NAV.depth > 0 && !_backPending) {
    _backPending = true;
    try { history.back(); } catch (e) { _backPending = false; }
    /* popstate가 오지 않는 브라우저를 위한 안전장치 */
    setTimeout(function () {
      if (!_backPending) return;
      _backPending = false;
      NAV.depth = Math.max(0, NAV.depth - 1);
      runBackAction();
    }, 320);
    return;
  }
  runBackAction();
}

function onPopState() {
  _backPending = false;
  if (NAV.depth > 0) NAV.depth--;
  /* 이미 홈이면 기본 동작(앱 밖으로) 을 막지 않아요 */
  if (UI.screen === 'home' || UI.screen === 'boot') return;
  runBackAction();
}

/* ---------- 목표 대학 선택 시트 ---------- */
function closeExamSheet() {
  var w = el('exam-sheet');
  if (w && w.parentNode) w.parentNode.removeChild(w);
}
function openExamSheet() {
  closeExamSheet();
  var cur = targetExamName();
  var wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.id = 'exam-sheet';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.setAttribute('aria-label', '목표 대학 바꾸기');
  var rows = '<button class="sheet-row" type="button" data-exam="auto" aria-checked="' + (cur === 'auto' ? 'true' : 'false') + '" role="menuitemradio">'
    + '<span>자동 (가장 빠른 시험)</span><span class="sr-d">' + esc(nearestExam(new Date()).name) + '</span></button>';
  EXAMS.forEach(function (e) {
    var d = parseDay(e.date);
    var md = (d.getMonth() + 1) + '/' + d.getDate();
    rows += '<button class="sheet-row" type="button" data-exam="' + esc(e.name) + '" aria-checked="' + (cur === e.name ? 'true' : 'false') + '" role="menuitemradio">'
      + '<span>' + esc(e.name) + '</span><span class="sr-d">' + md + '</span></button>';
  });
  wrap.innerHTML = '<div class="sheet-bd" data-close="1"></div>'
    + '<div class="sheet" role="document">'
    + '<div class="sheet-bar"></div>'
    + '<p class="sheet-h">목표 대학</p>'
    + '<p class="note">D-day와 복습 간격을 이 대학 시험 날짜에 맞춰요.</p>'
    + '<div class="sheet-list">' + rows + '</div>'
    + '</div>';
  document.body.appendChild(wrap);
  requestAnimationFrame(function () { wrap.classList.add('open'); });
  wrap.addEventListener('click', function (ev) {
    var t = ev.target;
    if (t && t.getAttribute && t.getAttribute('data-close')) { closeExamSheet(); return; }
    var row = t && t.closest ? t.closest('[data-exam]') : null;
    if (!row) return;
    chooseTargetExam(row.getAttribute('data-exam'));
  });
}
function chooseTargetExam(name) {
  var pick = name === 'auto' ? 'auto' : (examByName(name) ? name : 'auto');
  state.targetExam = pick;
  saveState(state);
  closeExamSheet();
  setDday();
  var label = pick === 'auto' ? '가장 빠른 시험' : pick;
  toast('목표 대학 · ' + label + ' 기준으로 바꿨어요');
  refreshCurrentScreen();
}
/* 목표 대학을 바꾼 뒤 보고 있던 화면을 다시 계산해서 보여 줘요 (카드·퀴즈 도중에는 배지만 갱신) */
function refreshCurrentScreen() {
  var s = UI.screen;
  if (s === 'home') renderHome();
  else if (s === 'reviewList') renderReviewList();
  else if (s === 'wrongList') renderWrongList();
  else if (s === 'knownList') renderKnownList();
  else if (s === 'starList') renderStarList();
  else if (s === 'confList') renderConfList();
  else if (s === 'prefixHome') renderPrefixHome(prefixUi.tab);
  else if (s === 'tipQuiz') renderTipQuiz();
  else if (s === 'idiomHome') renderIdiomHome();
  else if (s === 'prefixRoot' && prefixRootById(prefixUi.rid)) renderPrefixRoot(prefixUi.rid);
  else setDday();
}

/* ---------- 홈 ---------- */
function bannerHtml(icon, tone, text) {
  return '<div class="banner ' + tone + '"><span class="bi">' + icon + '</span><span>' + text + '</span></div>';
}
function tileHtml(k, v, unit, cls, act) {
  var inner = '<span class="t-k">' + k + '</span>'
    + '<span class="t-v' + (cls ? ' ' + cls : '') + '">' + v
    + (unit ? '<small>' + unit + '</small>' : '') + '</span>';
  if (act) return '<button class="tile" type="button" data-act="' + act + '">' + inner + '</button>';
  return '<div class="tile">' + inner + '</div>';
}
/* 홈 보조 메뉴 아이콘 (일관된 선 아이콘) */
var ICON = {
  review: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 8.2A6 6 0 0 0 4.6 6.1"/><path d="M4.4 3.2v3.2h3.2"/><path d="M4.5 11.8a6 6 0 0 0 10.9 2.1"/><path d="M15.6 16.8v-3.2h-3.2"/></svg>',
  alert: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.2 17.3 16H2.7z"/><path d="M10 8v3.4"/><path d="M10 14.1h.01"/></svg>',
  swap: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 7.5h11"/><path d="M11.2 4.5l3 3-3 3"/><path d="M16.8 12.5h-11"/><path d="M8.8 9.5l-3 3 3 3"/></svg>',
  check: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5l4 4L16 6"/></svg>',
  list: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h12"/><path d="M4 10h12"/><path d="M4 14h8"/></svg>',
  puzzle: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.6 3.6h4.2a1.8 1.8 0 1 0 3.6 0h2.4a1.2 1.2 0 0 1 1.2 1.2v3a1.8 1.8 0 1 1 0 3.6v3a1.2 1.2 0 0 1-1.2 1.2h-3a1.8 1.8 0 1 0-3.6 0h-3.6a1.2 1.2 0 0 1-1.2-1.2v-3a1.8 1.8 0 1 1 0-3.6v-3a1.2 1.2 0 0 1 1.2-1.2Z"/></svg>',
  chat: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 4.6h13.6v8.2H8.6L5 16.2v-3.4H3.2z"/><path d="M6.6 8.2h6.8"/></svg>',
  eye: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 10S5 4.8 10 4.8 17.8 10 17.8 10 15 15.2 10 15.2 2.2 10 2.2 10Z"/><circle cx="10" cy="10" r="2.4"/></svg>',
  reset: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M15.8 10a5.8 5.8 0 1 1-1.8-4.2"/><path d="M15.6 3.4v3.4h-3.4"/></svg>',
  out: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 12.5V3.4"/><path d="M6.6 6.8 10 3.4l3.4 3.4"/><path d="M3.6 12.6v2.8a1.4 1.4 0 0 0 1.4 1.4h10a1.4 1.4 0 0 0 1.4-1.4v-2.8"/></svg>',
  inn: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.4v9.1"/><path d="M6.6 9.1 10 12.5l3.4-3.4"/><path d="M3.6 12.6v2.8a1.4 1.4 0 0 0 1.4 1.4h10a1.4 1.4 0 0 0 1.4-1.4v-2.8"/></svg>'
  ,pen: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13.6 3.4l3 3-9.2 9.2-3.9.9.9-3.9z"/><path d="M12 5l3 3"/></svg>'
};
function menuRow(act, icon, label, hint, cls) {
  return '<button class="mrow' + (cls ? ' ' + cls : '') + '" type="button" data-act="' + act + '">'
    + '<span class="mi">' + icon + '</span><span class="ml">' + label
    + (hint ? ' <span class="mh">' + hint + '</span>' : '') + '</span>'
    + '<span class="chev">›</span></button>';
}

function modeNoteHtml(m, dueN, cap) {
  if (!cap && m === 'newOnly') return '이 범위에는 아직 안 본 새 단어가 없어요.';
  if (m === 'newOnly') return '복습 <b>' + dueN + '개</b>는 빼고, 새 단어 <b>' + cap + '개</b>만 봐요.';
  if (!cap) return dueN ? '새 단어는 이 범위에 더 없어요. 복습 <b>' + dueN + '개</b>를 봐요.' : '지금은 새로 볼 단어도, 복습할 단어도 없어요.';
  if (!dueN) return '오늘 복습할 단어는 없어요. 새 단어 <b>' + cap + '개</b>를 봐요.';
  if (m === 'newFirst') return '새 단어 <b>' + cap + '개</b>를 먼저 보고, 복습 <b>' + dueN + '개</b>를 봐요.';
  return '복습 <b>' + dueN + '개</b>를 먼저 하고, 새 단어 <b>' + cap + '개</b>를 봐요.';
}
/* 홈의 '오늘 공부' 카드 — 공부 방식을 고르고 바로 시작 */
/* 일주일 집중 카드: 하루 새 단어 300개 + 밤 복습, 1순위부터 순서대로 */
function weekCardHtml(dueN) {
  var st = weekTierStats();
  var todayNew = weekTodayNew();
  var goal = 300;
  var remainToday = Math.max(0, goal - todayNew);
  var pct = Math.max(0, Math.min(100, Math.round(todayNew / goal * 100)));
  var done1 = st[1].total - st[1].left;
  var html = '<section class="card" style="border:1px solid rgba(10,115,201,.35)">';
  html += '<p class="card-k">🗓️ 일주일 집중 암기</p>';
  html += '<p class="h2">하루 새 단어 300개 + 밤 복습</p>';
  html += '<p class="muted">1순위 기출 겹침 핵심어부터 순서대로 나와요. 일주일이면 약 2,100개예요.</p>';
  html += '<div style="display:flex;align-items:baseline;gap:6px;margin:8px 0 6px">'
    + '<b style="font-size:24px">' + fmt(todayNew) + '</b>'
    + '<span class="muted">/ ' + goal + '개 · 오늘 새 단어 ' + pct + '%</span></div>';
  html += '<div style="height:10px;border-radius:999px;background:rgba(120,130,150,.18);overflow:hidden">'
    + '<i style="display:block;height:100%;width:' + pct + '%;border-radius:999px;background:var(--blue)"></i></div>';
  html += '<p class="note" style="margin:10px 0 4px">'
    + '1순위 핵심어 <b>' + fmt(st[1].left) + '</b>개 남음 (시작 ' + fmt(done1) + '/' + fmt(st[1].total) + ') · '
    + '2순위 경희·숭실·건국 <b>' + fmt(st[2].left) + '</b>개 · '
    + '3순위 반대 방향 쌍 <b>' + fmt(st[3].left) + '</b>개</p>';
  html += '<p class="note" style="margin:0 0 10px">🌙 밤 복습 큐 <b>' + fmt(dueN) + '개</b> — 자기 전에 복습부터 비워요.</p>';
  html += '<button class="cta" type="button" data-act="week-start">' + (remainToday ? '🗓️ 오늘 새 단어 남은 ' + fmt(remainToday) + '개 시작하기 (목표 300개)' : '🎉 오늘 목표 300개 달성 · 밤 복습하기') + '</button>';
  html += '<div style="display:flex;gap:8px;margin-top:8px">'
    + '<button class="btn-secondary" type="button" data-act="week-review" style="flex:1">🌙 밤 복습 큐 (' + fmt(dueN) + '개)</button>'
    + '<button class="btn-secondary" type="button" data-act="week-pairs" style="flex:1">↔️ 반대 방향 쌍 묶음</button></div>';
  html += '</section>';
  return html;
}
function startWeekSession() {
  state.difficulty = 'week';
  state.order = 'week';
  state.newPerDay = 300;
  saveState(state);
  var remain = Math.max(0, 300 - weekTodayNew());
  if (!remain) { startSession(true); return; }   /* 오늘 300개 채웠으면 밤 복습으로 */
  startNewOnlySession(remain);
}
function renderWeekPairs() {
  state.difficulty = 'week';
  state.order = 'week';
  saveState(state);
  var pairs = oppositePairs(200);
  UI.screen = 'weekPairs';
  clearActionBar();
  setBack(renderHome);
  noteNav('weekPairs');
  setDday();
  var html = '<section class="card">';
  html += '<p class="card-k">↔️ 반대 방향 쌍</p>';
  html += '<p class="h2">반대 뜻끼리 묶어서 외워요</p>';
  html += '<p class="muted">논리 빈칸에서 방향이 반대인 선지가 함정이에요. 쌍을 누르면 두 단어만 카드로 풀어요. (우선순위 순 ' + pairs.length + '쌍)</p>';
  html += '</section><div class="menu">';
  pairs.forEach(function (pr, i) {
    html += '<button class="mrow" type="button" data-pair="' + i + '">'
      + '<span class="ml">' + esc(pr[0].w) + ' <span class="cnt">' + esc(pr[0].mean) + '</span>'
      + ' ↔ ' + esc(pr[1].w) + ' <span class="cnt">' + esc(pr[1].mean) + '</span></span>'
      + '<span class="chev">›</span></button>';
  });
  html += '</div>';
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button>';
  el('app').innerHTML = html;
  el('app').querySelectorAll('[data-pair]').forEach(function (b) {
    b.addEventListener('click', function () {
      var pr = pairs[parseInt(b.getAttribute('data-pair'), 10)];
      if (!pr) return;
      startKeySession([String(pr[0].w).toLowerCase(), String(pr[1].w).toLowerCase()],
        { label: '반대 방향 쌍', fullKinds: true });
    });
  });
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
}

function startCardHtml(dueN, cap) {
  var m = studyMode();
  var am = answerMode();
  var html = '<section class="card tight start-card">';
  html += '<p class="card-k">오늘 공부</p>';
  html += '<div class="seg dense" role="group" aria-label="공부 방식">';
  [['mix', '복습 + 새 단어'], ['newOnly', '새 단어만'], ['newFirst', '새 단어부터']].forEach(function (o) {
    html += '<button type="button" data-mode="' + o[0] + '" aria-pressed="' + (m === o[0] ? 'true' : 'false') + '">' + o[1] + '</button>';
  });
  html += '</div>';
  html += '<p class="note">' + modeNoteHtml(m, dueN, cap) + '</p>';
  html += '<div class="divider"></div>';
  html += '<p class="card-k">답하는 방식</p>';
  html += '<div class="seg answer" role="group" aria-label="답하는 방식">';
  ANSWER_MODES.forEach(function (o) {
    html += '<button type="button" data-answermode="' + o[0] + '" aria-pressed="' + (am === o[0] ? 'true' : 'false') + '">' + o[1] + '</button>';
  });
  html += '</div>';
  html += '<p class="note">' + answerModeNoteHtml() + '</p>';
  var none = m !== 'mix' && !cap;
  html += '<button class="cta" type="button" data-act="start"' + (none ? ' disabled' : '') + '>'
    + (m === 'newOnly' ? (cap ? '새 단어 ' + cap + '개 시작하기' : '새 단어가 없어요') : '오늘 공부 시작하기') + '</button>';
  if (m === 'newOnly' && !cap) {
    html += '<p class="note warn">난이도를 넓히거나 복습 + 새 단어로 바꾸면' + (dueN ? ' 복습 ' + dueN + '개를 볼 수 있어요.' : ' 계속할 수 있어요.') + '</p>';
  }
  html += '</section>';
  return html;
}

/* ---------- ★ 안 외워짐 칸 (홈 상단 전용 칸) ----------
 * 단어 화면 '안 외워짐 담기'(0키)로 담은 단어(state.star)가 여기 모여요.
 * 홈에서 바로 목록을 보고, 이 단어들만 모아 복습할 수 있어요. */
function starBoxCardHtml() {
  var keys = starKeys();
  var n = keys.length;
  var studyN = keys.filter(function (k) { return !isKnown(k); }).length;
  var html = '<section class="card star-box">';
  html += '<div class="sc-top"><span class="sc-k">★ 안 외워짐 칸</span>'
    + '<span class="sc-n"><span id="star-count">' + n + '</span><small>개</small></span></div>';
  if (n) {
    html += '<p class="sc-sub">안 외워져서 담아둔 단어예요. 일반 복습에 섞이지 않고 여기서만 따로 외워요.</p>';
    html += '<div class="star-chips">';
    keys.slice(0, 8).forEach(function (k) {
      html += '<span class="star-chip">' + esc(BY_WORD[k].w) + '</span>';
    });
    if (n > 8) html += '<span class="star-chip more">+' + (n - 8) + '개</span>';
    html += '</div>';
    html += '<div class="star-box-btns">'
      + '<button class="cta" type="button" data-act="star-review"' + (studyN ? '' : ' disabled') + '>★ 이 단어만 복습 (' + studyN + '개)</button>'
      + '<button class="btn-secondary" type="button" data-act="star-list">칸 열기 · 목록 보기</button>'
      + '</div>';
  } else {
    html += '<p class="sc-sub">아직 비어 있어요. 단어 풀다 안 외워지면 <b>안 외워짐 담기</b> 버튼(또는 <kbd>0</kbd>키)을 누르세요. 여기 모아서 따로 복습할 수 있어요.</p>';
    html += '<div class="star-box-btns">'
      + '<button class="btn-secondary" type="button" data-act="star-list">칸 열기</button>'
      + '</div>';
  }
  html += '</section>';
  return html;
}

function renderHome() {
  UI.screen = 'home'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(null);
  noteNav('home');
  setDday();
  var now = new Date();
  var nowMs = now.getTime();
  var dleft = daysUntilExam(now);
  var due = dueReviews(nowMs);
  var mastered = masteredCount();
  var total = WORDS.length || 1;
  var pct = Math.round(mastered / total * 1000) / 10;
  var doneToday = todayDoneCount();
  var goalN = state.newPerDay || 700;
  var pctG = Math.max(0, Math.min(100, Math.round(doneToday / goalN * 100)));
  var knT = countToday(state.known, todayStr());
  var unT = countToday(state.unknownBox, todayStr());

  var html = '';

  /* ☁️ 클라우드 동기화 상태 배지 (탭하면 지금 동기화) */
  html += '<div class="sync-row">' + cloudBadgeHtml() + '</div>';

  if (isCramMode(now)) {
    html += bannerHtml('⏰', 'warn', '시험이 <b>' + dleft + '일</b> 남았어요. 벼락치기 모드로 복습 간격을 시험 날짜에 맞췄어요.');
  }

  /* ================= 1. 오늘 목표 & 오늘의 현황 (통합 카드) ================= */
  html += '<section class="card">';
  html += '<p class="card-k">오늘 목표 & 현황</p>';
  html += '<div style="display:flex;align-items:baseline;gap:6px;margin:2px 0 8px">'
    + '<b style="font-size:28px;letter-spacing:-0.02em">' + fmt(doneToday) + '</b>'
    + '<span class="muted" style="font-size:14px">/ ' + fmt(goalN) + '개 · ' + pctG + '%</span></div>';
  html += '<div style="height:10px;border-radius:999px;background:rgba(120,130,150,.18);overflow:hidden">'
    + '<i style="display:block;height:100%;width:' + pctG + '%;border-radius:999px;background:var(--blue);transition:width .25s ease"></i></div>';
  html += '<p class="note" style="margin:8px 0 12px">' + (doneToday >= goalN
    ? '🎉 오늘 목표 달성! 남은 시간은 복습에 쓰면 좋아요.'
    : (goalN - doneToday) + '개 남았어요.') + '</p>';
  html += '<div class="seg answer" role="group" aria-label="하루 목표" style="margin-bottom:14px">';
  [100, 150, 300, 500, 700].forEach(function (n) {
    html += '<button type="button" data-goal="' + n + '" aria-pressed="' + (goalN === n ? 'true' : 'false') + '">' + n + '개</button>';
  });
  html += '</div>';

  /* 오늘의 현황 3칸 타일 */
  html += '<div class="tiles">';
  html += tileHtml('✅ 안다', fmt(knT), '개', knT ? 'blue' : '', 'known-list');
  html += tileHtml('📕 모른다', fmt(unT), '개', unT ? 'warn' : '', 'unknown-list');
  html += tileHtml('🔁 복습', fmt(due.length), '개', due.length ? 'blue' : '', 'review-only');
  html += '</div>';
  html += '</section>';

  /* ★ 안 외워짐 칸 — 홈에서 바로 보이게 상단에 */
  html += starBoxCardHtml();

  /* 상태 배너 */
  if (doneToday >= 100) html += bannerHtml('🔥', 'info', '오늘만 벌써 <b>' + doneToday + '단어</b> 클리어! 🏆 이 페이스면 시험장 가서 단어 다 보여요.');
  else if (doneToday >= 30) html += bannerHtml('🔥', 'info', '오늘 <b>' + doneToday + '단어</b>째 달리는 중! 꾸준히 쌓이고 있어요.');


  /* ================= 2. 1단계: 💡 먼저 외우기 (연상·어원 선행 학습) ================= */
  var preAvail = prePool().length;
  html += preCardHtml(preAvail);

  /* ================= 3. 2단계: ✍️ 암기팁 빈칸 채우기 ================= */
  html += '<section class="card" style="border:1px solid rgba(10,115,201,.28)">';
  html += '<div class="pre-badge" style="background:rgba(10,115,201,.1);color:var(--blue);font-weight:600">✍️ 2단계 · 암기팁 빈칸</div>';
  html += '<p class="h2">암기팁 빈칸 채우기</p>';
  html += '<p class="muted">방금 먼저 외운 단어를 빈칸 채우기로 바로 테스트해요. <b>기출 빈출 순서</b>로 1:1로 이어져요.</p>';
  html += '<button class="cta" type="button" id="home-tipquiz" style="margin-top:8px">✍️ 암기팁 빈칸 채우기 (' + fmt((state.preOrderKeys && state.preOrderKeys.length) ? state.preOrderKeys.length : WORDS.length) + '개)</button>';
  html += '<p class="note" style="margin:8px 0 0">암기팁만 보고 정답을 채워요. 👆 손쉬운 사용이면 보기 4개로 나와요.</p>';
  html += '</section>';

  /* ================= 3단계: 오늘 공부 (SRS 본세션 — 복습 + 새 단어) =================
   * 예전에는 startCardHtml이 정의만 있고 홈에 렌더링되지 않아 새 단어 세션에
   * 들어갈 길이 없었어요. 진단·헷갈리는 단어·틀린 단어·복습 목록도 함께 엽니다. */
  html += weekCardHtml(due.length);
  var poolNow = poolStats(state.difficulty);
  var capNow = Math.min(cappedNewCount(state, state.newPerDay), poolNow.left);
  html += startCardHtml(due.length, capNow);
  var bucketsNow = reviewBuckets(nowMs);
  var reviewTotal = bucketsNow.now.length + bucketsNow.today.length + bucketsNow.later.length;
  var wrongN = wrongList(1).filter(inRangeKey).length;
  html += '<div class="menu">';
  html += '<p class="menu-k">복습 · 점검</p>';
  html += menuRow('review-list', ICON.review, '복습 목록 (' + fmt(reviewTotal) + '개)');
  html += menuRow('wrong-list', ICON.alert, '틀린 단어 (' + fmt(wrongN) + '개)');
  if (CONFUSABLES.length) html += menuRow('confusables', ICON.swap, '헷갈리는 단어 (' + fmt(CONFUSABLES.length) + '묶음)');
  html += menuRow('diag', ICON.check, '실력 진단 (아는 단어 · 모르는 단어 가리기)');
  html += '</div>';
  html += '<div class="menu">';
  html += '<p class="menu-k">학교 기출 어휘</p>';
  ['건국대','숭실대','홍익대','인하대','경희대','국민대','중앙대'].forEach(function (name) {
    html += menuRow('school-words-' + name, '🏫', name + ' 기출 어휘');
  });
  html += '</div>';

  /* ================= 4단계: 단어 보관함 (모른다 · 안 외워짐 · 아는 단어) ================= */
  var unkHomeN = unknownBoxCount();
  html += '<button class="unknown-card" type="button" data-act="unknown-list">'
    + '<span class="sc-top"><span class="sc-k">📕 모르는 단어</span>'
    + '<span class="sc-n"><span id="unknown-count">' + unkHomeN + '</span><small>개</small></span></span>'
    + '<span class="sc-sub">' + (unkHomeN
      ? '‘모른다’로 담아둔 ' + fmt(unkHomeN) + '개예요. 일반 복습·퀴즈에 섞이지 않고 여기서만 공부해요.'
      : '먼저 외우기에서 <kbd>0</kbd> 모른다를 누르면 여기 담겨요.') + '</span>'
    + '<span class="sc-go">모르는 단어 공부하기 ›</span></button>';

  var knownHomeN = knownList().length;
  html += '<button class="known-card" type="button" data-act="known-list">'
    + '<span class="sc-top"><span class="sc-k">✅ 아는 단어</span>'
    + '<span class="sc-n"><span id="known-count">' + knownHomeN + '</span><small>개</small></span></span>'
    + '<span class="sc-sub">' + (knownHomeN
      ? '안다(<kbd>9</kbd>)로 뺀 ' + fmt(knownHomeN) + '개예요. 출제에서 제외되어 있어요.'
      : '안다(<kbd>9</kbd>)로 뺀 단어가 여기 모여요.') + '</span>'
    + '<span class="sc-go">아는 단어 보기 ›</span></button>';

  /* ================= 5. 추가 학습 및 설정 (빠른 퀴즈 & 학습 도구 & 출제 설정) ================= */
  /* 빠른 퀴즈 */
  html += '<section class="card tight">';
  html += '<p class="card-k">⚡ 빠른 퀴즈</p>';
  html += '<div class="seg dense wrap q7" role="group" aria-label="퀴즈 유형">';
  QUIZ_TYPES.forEach(function (t) {
    html += '<button type="button" data-quiztype="' + t + '" aria-pressed="' + (quizType() === t ? 'true' : 'false') + '">' + QUIZ_TYPE_LABEL[t] + '</button>';
  });
  html += '</div>';
  html += '<p class="note">' + QUIZ_TYPE_HINT[quizType()] + '</p>';
  html += '<div class="seg dense wrap" role="group" aria-label="퀴즈 문항 수">';
  QUIZ_COUNTS.forEach(function (n) {
    html += '<button type="button" data-quizcount="' + n + '" aria-pressed="' + (quizCount() === n ? 'true' : 'false') + '">' + quizCountLabel(n) + '</button>';
  });
  html += '</div>';
  html += '<button class="btn-quiz" type="button" data-act="quiz-start"' + (quizNowCount() ? '' : ' disabled') + '>'
    + '⚡ ' + QUIZ_TYPE_LABEL[quizType()] + ' ' + fmt(quizNowCount()) + '문제 풀기</button>';
  html += '</section>';

  /* 학습 도구 */
  {
    html += '<div class="menu">';
    html += '<p class="menu-k">학습 도구</p>';
    html += menuRow('flashcard', '🃏', '심플 암기카드 (전체 · 500개 · 100개 · 랜덤)');
    html += menuRow('home-ai', '🤖', 'AI 편입 튜터에게 질문');
    html += menuRow('clusters', '🔗', '비슷한 단어 묶음 (' + fmt(CLUSTERS.length) + '묶음)');
    html += menuRow('cluster-quiz', '🔍', 'A vs B 비교 퀴즈 (동의어·헷갈리는 단어)');
    html += menuRow('autoplay', '🎧', '연속 듣기 (단어 → 뜻 자동 재생)');
    if (PREFIXES.length) html += menuRow('prefixes', '🧩', '접두사별 모아 외우기 (' + PREFIXES.length + '개)');
    if (IDIOMS.length) html += menuRow('idioms', '💬', '회화 · 관용표현 (' + IDIOMS.length + '개)');
    html += menuRow('marked-words', '⚠️', '표시한 단어 (' + fmt(markedCount()) + '개)');
    html += menuRow('noti', '🔔', '시간 알림 켜기');
    html += menuRow('reset', ICON.reset, '진도 초기화');
    html += '</div>';
  }

  /* 출제 설정: 난이도 + 순서 */
  var pool = poolStats(state.difficulty);
  html += '<section class="card tight">';
  html += '<p class="card-k">출제 설정</p>';
  html += '<div class="seg dense" role="group" aria-label="난이도">';
  DIFFICULTIES.forEach(function (d) {
    html += '<button type="button" data-diff="' + d.id + '" aria-pressed="' + (state.difficulty === d.id ? 'true' : 'false') + '">' + d.label + '</button>';
  });
  html += '</div>';
  html += '<div style="margin-top:8px">';
  html += '<button class="seg-bg" type="button" data-diff="bg28" aria-pressed="' + (state.difficulty === 'bg28' ? 'true' : 'false') + '">📖 배경지식 28 <span class="cnt">' + fmt(bgCount()) + '단어</span></button>';
  html += '<button class="seg-bg" type="button" data-diff="kimyoung" aria-pressed="' + (state.difficulty === 'kimyoung' ? 'true' : 'false') + '">📝 김영편입 집중 <span class="cnt">' + fmt(kyCount()) + '단어</span></button>';
  html += '<button class="seg-bg" type="button" data-diff="week" aria-pressed="' + (state.difficulty === 'week' ? 'true' : 'false') + '">🗓️ 일주일 집중 <span class="cnt">1~3순위 순서대로</span></button>';
  html += '</div>';
  html += '<div class="divider"></div>';
  html += '<p class="card-k">새 단어 순서</p>';
  html += '<div class="seg" role="group" aria-label="새 단어 순서">';
  ORDERS.forEach(function (o) {
    html += '<button type="button" data-order="' + o.id + '" aria-pressed="' + (state.order === o.id ? 'true' : 'false') + '">' + o.label + '</button>';
  });
  html += '</div>';
  html += '</section>';

  el('app').innerHTML = html;
  bindHome();
  if (STATE_RECOVERY_NOTICE) { toast(STATE_RECOVERY_NOTICE); STATE_RECOVERY_NOTICE = ''; }
  if (CLOUD_RESTORE_NOTICE) { toast(CLOUD_RESTORE_NOTICE); CLOUD_RESTORE_NOTICE = ''; }
}

/* 설정(난이도·목표·순서·퀴즈)을 바꿔 다시 그릴 때는 보던 자리를 그대로 두어요.
 * 렌더할 때마다 맨 위로 튀면 '눌러도 안 바뀐 것처럼' 보이기 때문이에요. */
/* ---------- ⏰ 시간 알림 (앱을 열어 둔 동안) ---------- */
var NOTI_TIMES = ['09:30', '11:00', '12:30', '14:00', '19:00', '21:00'];
var NOTI_MSG = {
  '09:30': '오늘 200개 시작할 시간이에요',
  '11:00': '오전 몫 끝! 200개 더 가요',
  '12:30': '점심 전 마지막 200개',
  '14:00': '복습 시간이에요 — 오늘 틀린 것부터',
  '19:00': '저녁 200개 시작해요',
  '21:00': '마지막 200개, 지금 시작하면 10시 반에 끝나요'
};
var NOTI_FIRED = {};
/* ---------- 🎉 목표 돌파 (30% · 60% · 100%) ---------- */
function goalMilestoneTick() {
  try {
    var goal = (state && state.newPerDay) || 100;
    var done = todayDoneCount();
    if (!goal) return;
    var pct = done / goal;
    var lvl = pct >= 1 ? 3 : pct >= 0.6 ? 2 : pct >= 0.3 ? 1 : 0;
    var key = 'memapp.milestone.' + todayStr();
    var prev = parseInt(localStorage.getItem(key) || '0', 10) || 0;
    if (lvl <= prev) return;
    localStorage.setItem(key, String(lvl));
    var msg = lvl === 3 ? '🎉 100% 돌파! 오늘 ' + goal + '개 채웠어요'
            : lvl === 2 ? '🔥 60% 돌파! ' + done + '개 — 절반 넘었어요'
            : '⚡ 30% 돌파! ' + done + '개';
    toast(msg);
    notiBeep();
    try {
      if (window.Notification && Notification.permission === 'granted') new Notification('📚 단어 외우기', { body: msg });
    } catch (e) {}
  } catch (e) {}
}
function notiBeep() {
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    var c = new AC(), o = c.createOscillator(), g = c.createGain();
    o.connect(g); g.connect(c.destination);
    o.frequency.value = 880; g.gain.value = 0.05;
    o.start(); o.stop(c.currentTime + 0.18);
  } catch (e) {}
}
function notiTick() {
  var d = new Date();
  var hhmm = (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
  if (NOTI_TIMES.indexOf(hhmm) === -1) return;
  var key = todayStr() + ' ' + hhmm;
  if (NOTI_FIRED[key]) return;
  NOTI_FIRED[key] = 1;
  var body = NOTI_MSG[hhmm] || '단어 외울 시간이에요';
  try {
    if (window.Notification && Notification.permission === 'granted') {
      new Notification('📚 단어 외우기', { body: body, tag: key });
      notiBeep();
      return;
    }
  } catch (e) {}
  toast('⏰ ' + body);
  notiBeep();
}
setInterval(notiTick, 20000);

function renderHomeKeepScroll() {
  var y = 0;
  try { y = window.scrollY || window.pageYOffset || 0; } catch (e) {}
  renderHome();
  try {
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(function () { window.scrollTo(0, y); });
    } else { window.scrollTo(0, y); }
  } catch (e) {}
}

function bindHome() {
  el('app').querySelectorAll('[data-act]').forEach(function (b) {
    b.addEventListener('click', function () {
      var act = b.getAttribute('data-act');
      if (act === 'diag') startDiagIntro();
      else if (act === 'start') startToday();
      else if (act === 'week-start') startWeekSession();
      else if (act === 'week-review') startSession(true);
      else if (act === 'week-pairs') renderWeekPairs();
      else if (act === 'start-new-first') startNewFirstSession();
      else if (act === 'review-only') startSession(true);
      else if (act === 'review-list') renderReviewList();
      else if (act === 'wrong-list') renderWrongList();
      else if (act === 'known-list') renderKnownList();
      else if (act === 'star-list') renderStarList();
      else if (act === 'star-review') startStarSession();
      else if (act === 'unknown-list') renderUnknownBox();
      else if (act === 'expl-list') renderExplList();
      else if (act === 'leeches') renderWrongList('focus');
      else if (act === 'confusables') renderConfList();
      else if (act.indexOf('school-words-') === 0) { schoolUi.school = act.slice(13); schoolUi.cat = 'vocab'; schoolUi.show = 100; renderSchoolWords(); }
      else if (act === 'school-words') renderSchoolWords();
      else if (act === 'idioms') renderIdiomHome();
      else if (act === 'pre-start') startPreFromToday();
      else if (act === 'prestart-home') startPreFromStart();
      else if (act === 'pre-easy') startEasyPre();
      else if (act === 'pre-easy-write') startEasyWrite();
      else if (act === 'pre-important') startImportantPre();
      else if (act === 'pre-important-write') startImportantWrite();
      else if (act === 'pre-unknown-study') renderUnknownBox();
      else if (act === 'prefixes') renderPrefixHome(prefixUi.tab || 'map');
      else if (act === 'flashcard') renderFlashcardHome();
      else if (act === 'clusters') renderClusterList();
      else if (act === 'cluster-quiz' || act === 'abquiz') startABQuiz();
      else if (act === 'tipquiz') renderTipQuiz();
      else if (act === 'autoplay' || act === 'listen') startListen();
      else if (act === 'grammar') renderGrammar();
      else if (act === 'marked-words' || act === 'flag-list') openFlagSheet();
      else if (act === 'home-ai') openAiTutor(null);
      else if (act === 'cloud-sync') syncNow();
      else if (act === 'quiz-start') startQuiz(quizType(), quizCount() === QUIZ_ALL ? QUIZ_ALL : quizNowCount());
      else if (act === 'export') exportProgress();
      else if (act === 'import') { var f = el('import-file'); if (f) f.click(); }
      else if (act === 'noti') {
        if (window.Notification && Notification.permission !== 'granted') {
          Notification.requestPermission().then(function (r) {
            toast(r === 'granted' ? '🔔 시간 알림을 켰어요 — 앱을 열어 두면 그때 알려 드려요'
                                  : '알림이 막혀 있어요. 앱 열어 둔 동안은 화면에 띄울게요');
          });
        } else if (window.Notification) {
          toast('이미 켜져 있어요 — 앱을 열어 두면 그때 알려 드려요');
        } else {
          toast('이 브라우저는 알림을 지원 안 해서, 앱 열어 둔 동안 화면에 띄울게요');
        }
      }
      else if (act === 'reset') {
        if (confirm('지금까지의 진도를 모두 지우고 처음부터 시작할까요? 되돌릴 수 없어요.')) {
          state = blankState(); saveState(state); renderHome();
        }
      }
    });
  });
  el('app').querySelectorAll('[data-tqtouch]').forEach(function (b) {
    b.addEventListener('click', function () {
      setTqTouch(b.getAttribute('data-tqtouch') === '1');
      renderHomeKeepScroll();
    });
  });
  el('app').querySelectorAll('[data-quiztype]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.quizType = b.getAttribute('data-quiztype');
      saveState(state); renderHomeKeepScroll();
    });
  });
  el('app').querySelectorAll('[data-quizcount]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.quizCount = parseInt(b.getAttribute('data-quizcount'), 10);
      saveState(state); renderHomeKeepScroll();
    });
  });
  el('app').querySelectorAll('[data-newperday]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.newPerDay = parseInt(b.getAttribute('data-newperday'), 10);
      saveState(state); renderHomeKeepScroll();
    });
  });
  el('app').querySelectorAll('[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.studyMode = b.getAttribute('data-mode');
      saveState(state); renderHomeKeepScroll();
    });
  });
  var hq = el('home-tipquiz');
  if (hq) hq.addEventListener('click', function () { renderTipQuiz(); });
  el('app').querySelectorAll('[data-goal]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.newPerDay = parseInt(b.getAttribute('data-goal'), 10);
      saveState(state); renderHomeKeepScroll();
      toast('하루 목표 ' + state.newPerDay + '개로 바꿨어요');
    });
  });
  el('app').querySelectorAll('[data-answermode]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.answerMode = b.getAttribute('data-answermode');
      saveState(state); renderHomeKeepScroll();
    });
  });
  el('app').querySelectorAll('[data-diff]').forEach(function (b) {
    b.addEventListener('click', function () {
      var pick = b.getAttribute('data-diff');
      /* 배경지식 28 칩을 한 번 더 누르면 꺼져요 (전체로 돌아감) */
      if ((pick === 'bg28' || pick === 'kimyoung' || pick === 'week') && state.difficulty === pick) pick = 'all';
      if (pick === 'week') state.order = 'week';
      state.difficulty = pick;
      saveState(state); renderHomeKeepScroll();
      toast(pick === 'all' ? '전체 단어로 바뀌었어요' : diffLabel(pick) + ' 단어만 나와요');
    });
  });
  el('app').querySelectorAll('[data-prec]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.preCount = parseInt(b.getAttribute('data-prec'), 10);
      saveState(state); renderHomeKeepScroll();
    });
  });
  el('app').querySelectorAll('[data-order]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.order = b.getAttribute('data-order');
      saveState(state); renderHomeKeepScroll();
    });
  });
  el('app').querySelectorAll('[data-examonly]').forEach(function (b) {
    b.addEventListener('click', function () {
      var on = b.getAttribute('data-examonly') === '1';
      if (examOnly() === on) return;
      state.examOnly = on;
      saveState(state); renderHomeKeepScroll();
      toast(on ? '기출에 나온 단어만 봐요' : '전체 단어를 다 봐요');
    });
  });
  var fileInput = el('import-file');
  if (fileInput) {
    fileInput.addEventListener('change', function () {
      var f = fileInput.files && fileInput.files[0];
      if (!f) return;
      importProgressFile(f, function (res) {
        fileInput.value = '';
        if (res.ok) {
          toast('가져왔어요 · 새로 ' + res.added + '개, 바꾼 진도 ' + res.updated + '개' + (res.knownAdded ? ', 완전 외움 단어 ' + res.knownAdded + '개' : '') + (res.starAdded ? ', ★ 단어 ' + res.starAdded + '개' : '') + (res.cardAdded ? ', 암기카드 진도 ' + res.cardAdded + '장' : ''));
          renderHome();
        } else {
          toast(res.error);
        }
      });
    });
  }
}

/* ---------- 학습 카드 공통 조각 ---------- */
function topbarHtml(done, total, quitAct) {
  var rawPct = total ? Math.min(100, (done / total) * 100) : 0;
  var pct = Math.round(rawPct);
  var pctLabel = total ? (rawPct < 10 && rawPct > 0 ? rawPct.toFixed(1) : String(Math.round(rawPct))) + '%' : '0%';
  return '<div class="topbar">'
    + '<div class="prog"><i style="width:' + Math.max(pct, rawPct > 0 ? 1 : 0) + '%"></i></div>'
    + '<span class="pcount">' + (Math.min(done + 1, total)) + ' / ' + total + ' (' + pctLabel + ')</span>'
    + '<button class="quit" type="button" data-act="' + quitAct + '">그만하기</button>'
    + '</div>';
}
function infoRow(k, vHtml, vClass) {
  return '<div class="line"><span class="k">' + k + '</span><span class="v' + (vClass ? ' ' + vClass : '') + '">' + vHtml + '</span></div>';
}
/* 다른 뜻(다의어·추가 뜻) — 맞혔을 때·틀렸을 때·모르겠어요 모두 해설에 함께 보여 줘요.
 * 1번은 대표 뜻, 2번부터는 ms(다른 뜻) — 번호로 1·2·3이 이어지게 매겨요. */
function senseRowHtml(no, text) {
  if (!text) return '';
  return '<div class="line othermean"><span class="k">' + no + '.</span><span class="v">' + esc(text) + '</span></div>';
}
/* 정답 뜻 — 1번(대표 뜻)과 2·3번(ms: 다른 뜻)을 같은 크기·같은 굵기로 이어서 보여 줘요.
 * 뜻이 하나뿐이면 예전처럼 번호 없이 한 줄만 나와요. */
function sensesHtml(entry) {
  /* 뜻이 하나면 번호 없이 한 줄, 여럿이면 1. 대표 뜻 / 2. 뜻2 / 3. 뜻3 … 으로 줄을 나눠요.
   * (비슷한 뜻도 각각 번호를 매겨요. 화면에는 앞 6줄까지 보여 주고, 그 뒤는 '외 N개'로 줄여요.) */
  if (!entry) return '';
  var lines = [];
  var mean = String(entry.mean || '').trim();
  if (mean) lines.push(mean);
  (entry.ms || []).forEach(function (m) {
    m = String(m || '').trim();
    if (m && m !== mean && lines.indexOf(m) === -1) lines.push(m);
  });
  if (!lines.length) return '';
  if (lines.length === 1) {
    return '<div class="senses"><div class="sense"><span class="t lead">' + esc(lines[0]) + '</span></div></div>';
  }
  var rest = Math.max(0, lines.length - 6);
  lines = lines.slice(0, 6);
  var out = '<div class="senses">';
  lines.forEach(function (t, i) {
    out += '<div class="sense"><span class="no">' + (i + 1) + '.</span>'
      + '<span class="t ' + (i === 0 ? 'lead' : 'sub') + '">' + esc(t) + '</span></div>';
  });
  if (rest) {
    out += '<div class="sense"><span class="no"></span>'
      + '<span class="t sub" style="opacity:.55">외 ' + rest + '개 뜻</span></div>';
  }
  return out + '</div>';
}
/* 표제어를 뜻 목록 위에 함께 보여 줄 때 */
function answerWordHtml(word, quoted) {
  return '<span class="ans-head">' + (quoted ? '‘' : '') + esc(word) + (quoted ? '’' : '') + '</span>';
}
function meanRowsHtml(list, startNo) {
  var out = '', no = startNo || 2;
  (list || []).forEach(function (m) {
    if (!m) { no++; return; }
    out += senseRowHtml(no, m);
    no++;
  });
  return out;
}
/* skip 은 이미 문제로 물어본 뜻의 번호(두 번째 뜻 카드면 0)예요 — 같은 뜻을 두 번 보여 주지 않게. */
function otherMeansHtml(entry, skip) {
  var ms = (entry && entry.ms) || [];
  var out = '', no = 2;
  ms.forEach(function (m, i) {
    if (!m) { no++; return; }
    if (skip != null && i === skip) { no++; return; }
    out += senseRowHtml(no, m);
    no++;
  });
  return out;
}
/* 배경지식 28 단어의 '설명' — 뜻을 되풀이하지 않고, 그 개념이 실제로 무엇인지 풀어 주는 칸이에요.
 * bgDesc가 있는 단어에서만 나오고, 일반 단어에는 이 칸이 생기지 않아요. */
function bgDescHtml(entry) {
  if (!entry || !entry.bgDesc || !isBgWord(entry)) return '';
  return '<div class="bgdesc">'
    + '<div class="bgdesc-head"><span class="bgdesc-badge">설명</span>'
    + '<span class="bgdesc-topic">' + esc(bgTopicTitle(entry.bg)) + '</span></div>'
    + '<p class="bgdesc-body">' + esc(entry.bgDesc) + '</p>'
    + '</div>';
}
/* 어원·파생어·연상·예문 — 정답 확인할 때 함께 보여 줘요 */
function detailsHtml(entry, opts) {
  opts = opts || {};
  /* 대표 뜻 바로 아래에 다른 뜻을 먼저 (숨은 뜻을 놓치지 않게) */
  var otherRows = opts.otherRows != null ? opts.otherRows : otherMeansHtml(entry, opts.skipMean);
  var rows = otherRows;
  /* 배경지식 주제는 아래 '설명' 칸 머리에 이미 나오므로, 그 칸이 있으면 줄을 따로 두지 않아요 */
  if (isBgWord(entry) && !entry.bgDesc) rows += infoRow('배경지식 주제', esc(bgTopicTitle(entry.bg)));
  /* 암기팁(연상)을 맨 위에 — 어원·파생어보다 먼저 눈에 들어오게 */
  if (entry.assoc) rows += infoRow('연상', esc(entry.assoc));
  if (entry.tip) rows += infoRow('어원', esc(entry.tip));
  if (entry.der) rows += infoRow('파생어', esc(entry.der));
  /* 회화·관용표현은 A/B 대화로 따로 보여 주니 여기서는 빼요 */
  if (entry.ex && !entry.exA) {
    rows += infoRow('예문', '<span class="en">' + esc(entry.ex) + '</span>'
      + (entry.ko ? '<span class="sub">' + esc(entry.ko) + '</span>' : ''));
  }
  var descBox = bgDescHtml(entry);
  var infoBox = rows ? '<div class="info' + (otherRows ? ' othermean-box' : '') + '">' + rows + '</div>' : '';
  var out = descBox + dialogueHtml(entry) + infoBox + grammarTipHtml(entry) + pairHtml(entry);
  if (!descBox && !infoBox && !entry.exA && !entry.gt) return '';
  return out;
}
function leechBoxHtml(entry, key) {
  var p = state.prog[key];
  if (!isLeech(p)) return '';
  var own = (p && p.own) || '';
  return '<div class="leech"><span>💡 <b>연상</b> ' + esc(entry.assoc || entry.tip || '없어요') + '</span>'
    + '<div><label for="ownsent">내 문장 (직접 써 보면 더 잘 외워져요)</label>'
    + '<textarea id="ownsent" rows="2" placeholder="이 단어로 내 문장을 써 봐요">' + esc(own) + '</textarea></div></div>';
}
function saveOwnSentence(key) {
  var t = el('ownsent');
  if (t && state.prog[key]) { state.prog[key].own = t.value.trim(); saveState(state); }
}

/* ---------- 진단 (실력 확인: MC 인식 테스트) ----------
 * 답을 고르면 바로 정답·뜻을 보여 주고, 틀리거나 모르는 단어는 복습 목록에 넣어요.
 * 중간에 그만해도 그때까지 푼 결과가 저장되고 결과 화면으로 넘어가요.
 */
var DIAG_COUNTS = [10, 20, 40];
function diagCount() {
  var n = state.diagCount;
  return DIAG_COUNTS.indexOf(n) === -1 ? 20 : n;
}

/* 시작 화면: 문제 수를 고르고 시작해요 (한 번에 골라서 바로 시작) */
function startDiagIntro() {
  UI.screen = 'diagIntro'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(renderHome);
  noteNav('diagIntro');
  setDday();
  var html = '<section class="card">';
  html += '<p class="card-k">실력 확인</p>';
  html += '<p class="h2">아는 단어와 모르는 단어를 가려요</p>';
  html += '<p class="muted">답을 고르면 <b>바로 정답과 뜻</b>이 나와요. 중간에 그만해도 <b>그때까지 푼 결과</b>가 저장되고, 틀린 단어는 복습 목록에 들어가요.</p>';
  html += '<div class="divider"></div>';
  html += '<p class="card-k">문제 수</p>';
  DIAG_COUNTS.forEach(function (n) {
    var hint = n === 10 ? '약 2분' : (n === 20 ? '약 3분' : '약 5분');
    html += '<button class="btn-secondary" type="button" data-diagstart="' + n + '">'
      + n + '문제 · ' + hint + (n === diagCount() ? ' · 추천' : '') + '</button>';
  });
  html += '<p class="note">아는 단어로 나온 단어는 다시 내지 않아요. 나머지는 복습 목록에 쌓여요.</p>';
  if (state.difficulty && state.difficulty !== 'all') {
    html += '<p class="note">지금 고른 범위(<b>' + diffLabel(state.difficulty) + '</b>)의 단어로 나와요.</p>';
  }
  html += '</section>';
  el('app').innerHTML = html;
  el('app').querySelectorAll('[data-diagstart]').forEach(function (b) {
    b.addEventListener('click', function () { startDiag(parseInt(b.getAttribute('data-diagstart'), 10)); });
  });
}

function startDiag(count) {
  var n = DIAG_COUNTS.indexOf(count) === -1 ? diagCount() : count;
  state.diagCount = n; saveState(state);
  /* 실력 확인도 지금 고른 범위(난이도·배경지식 28) 안에서 나와요.
   * 범위가 좁아 n문제보다 적으면 그만큼만 내요 — 전체 단어로 되돌리지 않아요. */
  var source = (state.difficulty && state.difficulty !== 'all')
    ? WORDS.filter(function (w) { return tierMatch(w, state.difficulty); })
    : WORDS;
  var pool = shuffle(source.slice());
  /* 빈도 높은 단어 절반 + 나머지 절반 */
  var half = Math.ceil(n / 2);
  var top = pool.filter(function (w) { return w.rank < 1000; }).slice(0, half);
  var rest = pool.filter(function (w) { return w.rank >= 1000; }).slice(0, n - half);
  var sample = shuffle(top.concat(rest));
  diag = { words: sample, idx: 0, results: {}, correct: 0, wrongKeys: [], answered: false };
  renderDiagCard();
}

function renderDiagCard() {
  if (!diag) { renderHome(); return; }
  if (diag.idx >= diag.words.length) { finishDiag(false); return; }
  UI.screen = 'diag'; UI.answered = false; UI.nextFn = null; diag.answered = false;
  clearActionBar();
  setBack(diagQuit);
  noteNav('diag');
  document.body.classList.add('cardview');
  setDday();
  var w = diag.words[diag.idx];
  var opts = buildMcOptions(w, WORDS, BY_WORD, false);
  diag._opts = opts;
  var html = topbarHtml(diag.idx, diag.words.length, 'diag-quit');
  html += '<section class="card">';
  html += '<div class="study-head"><span class="kind blue">실력 확인</span></div>';
  html += starToggleHtml(w.w);
  html += '<div class="word-row"><span class="word">' + esc(w.w) + '</span>' + speakBtn(w.w) + '</div>';
  html += '<p class="pos center">' + esc(w.pos) + '</p>';
  html += '<p class="prompt">이 단어의 뜻을 골라요. 모르면 <b>모르겠어요</b>를 눌러요.</p>';
  html += '<div class="opts">';
  opts.forEach(function (o, i) {
    html += '<button class="opt" type="button" data-i="' + i + '"><span class="num">' + (i + 1) + '</span><span class="t">' + esc(o.text) + '</span></button>';
  });
  html += '</div>';
  html += '<div class="row"><button class="btn-secondary" type="button" data-skip="1">모르겠어요</button></div>';
  html += '<button class="btn-exclude" type="button" id="diag-exclude">🚫 완전 외움 · 제외 <span class="hk"><kbd>9</kbd></span></button>';
  html += '<p class="kbd-hint"><kbd>1</kbd>–<kbd>4</kbd> 보기 · <kbd>5</kbd> 또는 <kbd>.</kbd> 모르겠어요 · <kbd>9</kbd> 완전 외움 · <kbd>0</kbd> 안 외움 담기 · <kbd>/</kbd> 암기팁 · <kbd>Space</kbd> 다음</p>';
  html += '<div id="fb"></div>';
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelectorAll('.opt').forEach(function (b) {
    b.addEventListener('click', function () { diagAnswer(parseInt(b.getAttribute('data-i'), 10)); });
  });
  el('app').querySelector('[data-skip]').addEventListener('click', diagSkip);
  var dEx = el('diag-exclude');
  if (dEx) dEx.addEventListener('click', diagExclude);
  el('app').querySelector('[data-act="diag-quit"]').addEventListener('click', diagQuit);
}

/* 틀리거나 모르는 단어를 바로 복습 목록에 올려요 (지금 복습에 뜨도록 due = 지금) */
function addWrongToReview(key, now) {
  if (!key || !BY_WORD[key]) return;
  var p = ensureProg(key);
  p.fails = (p.fails || 0) + 1;
  p.step = 0;
  p.due = (now || new Date()).getTime();
}

/* 답을 고르거나 모르겠어요를 누르면 바로 정답·뜻을 보여 줘요 */
function diagReveal(w, picked, ok) {
  var key = String(w.w).toLowerCase();
  var now = new Date();
  UI.answered = true; diag.answered = true;
  diag.results[key] = ok ? 'known' : (picked ? 'partly' : 'unknown');
  state.diag[key] = diag.results[key];
  if (ok) {
    diag.correct++;
    /* 실력 확인에서 '알아요'로 맞힌 단어도 같은 날 다시 나오지 않게,
     * 다음 복습을 내일 오전 9시 이후로 잡고 진도를 만들어 둬요.
     * (진도가 없으면 오늘 새 단어·확인 카드로 또 나왔어요.) */
    if (!isMastered(state.prog[key])) {
      var p = ensureProg(key);
      var floor = nextMorningMs(now.getTime());
      if (!p.due || p.due < floor) p.due = floor;
    }
  } else {
    /* 틀린 단어는 진도에 넣어 홈의 틀린 단어·복습 목록에서 바로 이어서 풀 수 있게 해요 */
    addWrongToReview(key, now);
    if (diag.wrongKeys.indexOf(key) === -1) diag.wrongKeys.push(key);
  }
  saveState(state);
  el('app').querySelectorAll('.opt').forEach(function (b, bi) {
    b.disabled = true;
    var oo = diag._opts[bi];
    if (oo && oo.correct) b.classList.add('correct');
    else if (picked && oo === picked) b.classList.add('wrong');
    else b.classList.add('dim');
  });
  var skipBtn = el('app').querySelector('[data-skip]');
  if (skipBtn) skipBtn.disabled = true;
  var body = '';
  if (!ok && picked) {
    body += '<div class="fb-explain"><div class="r"><span class="mk2 no">✕</span><span>고른 보기 ‘' + esc(picked.text) + '’'
      + josa(picked.text, '은', '는') + ' ‘' + esc(picked.word || '') + '’의 뜻이에요.</span></div></div>';
  }
  body += detailsHtml(w, { otherRows: '' });
  var fb = el('fb');
  if (fb) {
    fb.innerHTML = feedbackPanel(ok,
      ok ? '맞았어요 — 아는 단어로 표시했어요' : (picked ? '틀렸어요 — 복습 목록에 넣었어요' : '괜찮아요 — 복습 목록에 넣었어요'),
      sensesHtml(w), body);
    revealFeedback();
  }
  showActionBar(diag.idx + 1 >= diag.words.length ? '결과 보기 →' : '다음 →', diagNext);
}

function diagAnswer(i) {
  if (!diag || UI.screen !== 'diag' || UI.answered) return;
  var w = diag.words[diag.idx];
  var o = diag._opts && diag._opts[i];
  if (!w || !o) return;
  diagReveal(w, o, !!o.correct);
}
function diagSkip() {
  if (!diag || UI.screen !== 'diag' || UI.answered) return;
  var w = diag.words[diag.idx];
  if (!w) return;
  diagReveal(w, null, false);
}
/* 실력 확인에서도 '완전 외움 · 제외' — 바로 다음 단어로 */
function diagExclude() {
  if (!diag || UI.screen !== 'diag') return;
  var w = diag.words[diag.idx];
  if (!w) return;
  var key = String(w.w).toLowerCase();
  excludeWithUndo(key, w);
  diag.excluded = (diag.excluded || 0) + 1;
  UI.answered = true;
  diag.answered = true;
  diagNext();
}
function diagNext() {
  if (!diag) return;
  diag.idx++;
  diag.answered = false;
  UI.answered = false;
  if (diag.idx >= diag.words.length) { finishDiag(false); return; }
  renderDiagCard();
}
/* 그만하기·뒤로가기: 푼 문제가 있으면 결과 화면(그때까지의 요약)으로 */
function diagQuit() {
  if (!diag) { renderHome(); return; }
  var done = diag.idx + (diag.answered ? 1 : 0);
  if (!done) { diag = null; renderHome(); return; }
  finishDiag(true);
}

function finishDiag(quit) {
  clearActionBar();
  if (!diag) { renderHome(); return; }
  var done = Math.min(diag.idx + (diag.answered ? 1 : 0), diag.words.length);
  if (!done) { diag = null; renderHome(); return; }
  var counts = { known: 0, partly: 0, unknown: 0 };
  Object.keys(diag.results).forEach(function (k) { counts[diag.results[k]] = (counts[diag.results[k]] || 0) + 1; });
  var wrongKeys = (diag.wrongKeys || []).filter(function (k) { return !!BY_WORD[k]; });
  /* 푼 문제는 그대로 저장해요 (지난 진단 결과는 지우지 않고 답한 단어만 덮어씀) */
  Object.keys(diag.results).forEach(function (k) { state.diag[k] = diag.results[k]; });
  state.diagDone = true;
  saveState(state);
  UI.screen = 'diagResult'; UI.answered = false; UI.nextFn = null;
  setBack(renderHome);
  noteNav('diagResult');
  setDday();
  var html = '<section class="card">';
  html += '<p class="card-k">실력 확인 결과' + (quit ? ' · 여기까지' : '') + '</p>';
  html += '<p class="result-num">' + counts.known + '<small>/ ' + done + ' 알았어요</small></p>';
  html += '<div class="result-row"><span>아는 단어</span><b>' + counts.known + '개</b></div>';
  html += '<div class="result-row"><span>애매한 단어 (뜻이 헷갈려요)</span><b' + (counts.partly ? ' class="red"' : '') + '>' + counts.partly + '개</b></div>';
  html += '<div class="result-row"><span>모르는 단어</span><b' + (counts.unknown ? ' class="red"' : '') + '>' + counts.unknown + '개</b></div>';
  if (diag.excluded) html += '<div class="result-row"><span>완전 외움으로 뺀 단어</span><b>' + diag.excluded + '개</b></div>';
  if (quit) html += '<p class="note">' + diag.words.length + '문제 중 ' + done + '문제만 보고 그만뒀어요. 여기까지의 답은 저장됐고, 틀린 단어는 복습 목록에 들어갔어요.</p>';
  else html += '<p class="muted">모르는 단어는 복습 목록에 넣었어요. 시험에 자주 나오는 순서대로 다시 나와요.</p>';
  html += '</section>';
  if (wrongKeys.length) {
    html += '<section class="card">';
    html += '<p class="card-k">다시 볼 단어 <span class="cnt">' + wrongKeys.length + '개</span></p>';
    html += wrongWordsHtml(wrongKeys);
    html += '<p class="note">지금 바로 한 번 더 풀어 보면 기억이 오래 가요. 한 번 더 맞히면 다음 날 아침 9시에 복습으로 나와요.</p>';
    html += '<button class="cta" type="button" data-act="diag-retry">틀린 단어 ' + wrongKeys.length + '개 바로 다시 풀기</button>';
    html += '</section>';
  }
  html += '<section class="card">';
  html += '<button class="' + (wrongKeys.length ? 'btn-secondary' : 'cta') + '" type="button" data-act="diag-start">오늘 공부 시작하기</button>';
  html += '<button class="btn-secondary" type="button" data-act="diag-review">복습 목록 보기</button>';
  html += '<button class="btn-quiet" type="button" data-act="home">홈으로</button>';
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
  el('app').querySelector('[data-act="diag-review"]').addEventListener('click', renderReviewList);
  el('app').querySelector('[data-act="diag-start"]').addEventListener('click', function () { diag = null; startToday(); });
  var retryBtn = el('app').querySelector('[data-act="diag-retry"]');
  if (retryBtn) retryBtn.addEventListener('click', function () {
    var keys = wrongKeys.slice();
    diag = null;
    startKeySession(keys, { retry: true, label: '다시 풀기' });
  });
  diag = null;
}

/* ---------- 🔗 비슷한 단어 묶음 (clusters.json) ---------- */
var CLUSTERS = [];
var CL_BY_WORD = {};
function clusterById(id) {
  for (var i = 0; i < CLUSTERS.length; i++) if (CLUSTERS[i].id === id) return CLUSTERS[i];
  return null;
}
function clusterOf(word) {
  return CL_BY_WORD[String(word || '').toLowerCase()] || '';
}
function sameClusterAs(a, b) {
  var ca = clusterOf(a);
  return !!ca && ca === clusterOf(b);
}
function clusterEntries(c) {
  var out = [];
  ((c && c.members) || []).forEach(function (w) {
    var e = BY_WORD[String(w).toLowerCase()];
    if (e) out.push(e);
  });
  return out;
}
function renderClusterList() {
  UI.screen = 'clusterList';
  clearActionBar();
  setBack(renderHome);
  noteNav('clusterList');
  setDday();
  var html = '<section class="card">';
  html += '<p class="card-k">🔗 비슷한 단어 묶음</p>';
  html += '<p class="h2">뜻이 비슷한 단어를 모아 봐요</p>';
  html += '<p class="muted">묶음 하나를 누르면 그 단어들만 카드로 넘겨 볼 수 있어요.</p>';
  html += '<button class="cta" type="button" data-act="ab-start">🔍 A vs B 비교 퀴즈 (10문제)</button>';
  html += '</section>';
  html += '<div class="menu">';
  CLUSTERS.forEach(function (c) {
    var n = clusterEntries(c).length;
    if (!n) return;
    html += '<button class="mrow" type="button" data-cl="' + esc(c.id) + '">'
      + '<span class="ml">' + esc(c.title) + ' <span class="cnt">' + n + '</span>'
      + '<span class="mh" style="display:block;margin-top:2px">' + esc(clusterEntries(c).slice(0, 4).map(function (e) { return e.w; }).join(' · ')) + (n > 4 ? ' …' : '') + '</span></span>'
      + '<span class="chev">›</span></button>';
  });
  html += '</div>';
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button>';
  el('app').innerHTML = html;
  el('app').querySelectorAll('[data-cl]').forEach(function (b) {
    b.addEventListener('click', function () { renderClusterCards(b.getAttribute('data-cl')); });
  });
  el('app').querySelector('[data-act="ab-start"]').addEventListener('click', function () { startABQuiz(); });
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
}

var CLUI = { id: '', idx: 0 };
function renderClusterCards(id) {
  var c = clusterById(id);
  if (!c) { renderClusterList(); return; }
  var list = clusterEntries(c);
  if (!list.length) { renderClusterList(); return; }
  if (CLUI.id !== id) { CLUI.id = id; CLUI.idx = 0; }
  if (CLUI.idx >= list.length) CLUI.idx = list.length - 1;
  if (CLUI.idx < 0) CLUI.idx = 0;
  var e = list[CLUI.idx];
  UI.screen = 'clusterCards'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(renderClusterList);
  noteNav('clusterCards');
  document.body.classList.add('cardview');
  setDday();
  var html = topbarHtml(CLUI.idx, list.length, 'clquit');
  html += '<section class="card">';
  html += '<div class="study-head"><span class="kind blue">🔗 ' + esc(c.title) + '</span>'
    + '<button class="kind" type="button" data-act="ab-one">A vs B</button></div>';
  html += '<div class="word-row"><span class="word' + (String(e.w).indexOf(' ') !== -1 ? ' word-phrase' : '') + '">'
    + esc(e.w) + '</span>' + speakBtn(e.w) + '</div>';
  html += '<p class="pos center">' + esc(e.pos || '') + '</p>';
  html += '<div class="fb-answer center">' + sensesHtml(e) + '</div>';
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  var qb = el('app').querySelector('[data-act="clquit"]');
  if (qb) qb.addEventListener('click', renderClusterList);
  var ab = el('app').querySelector('[data-act="ab-one"]');
  if (ab) ab.addEventListener('click', function () { startABQuiz(id); });
  var last = CLUI.idx + 1 >= list.length;
  clearActionBar();
  var bar = document.createElement('div');
  bar.className = 'actionbar';
  bar.id = 'actionbar';
  bar.innerHTML = '<div class="inner">'
    + '<div style="display:flex;gap:8px;align-items:stretch">'
    + '<button class="btn-secondary" type="button" id="cl-prev" style="flex:0 0 72px;margin:0">←</button>'
    + '<button class="cta" type="button" id="cl-next" style="flex:1">' + (last ? '목록으로 →' : '다음 →') + '</button>'
    + '</div><p class="kbd-hint bar-hint"><kbd>Space</kbd> / <kbd>Enter</kbd> 다음</p></div>';
  document.body.appendChild(bar);
  document.body.classList.add('has-bar');
  var nextFn = function () {
    if (last) { renderClusterList(); return; }
    CLUI.idx++;
    renderClusterCards(id);
  };
  UI.nextFn = nextFn;
  el('cl-next').addEventListener('click', nextFn);
  el('cl-prev').addEventListener('click', function () {
    if (CLUI.idx <= 0) { renderClusterList(); return; }
    CLUI.idx--;
    renderClusterCards(id);
  });
}

/* ---------- 🔍 A vs B 비교 퀴즈 (같은 묶음 안 두 단어 2지선다) ---------- */
var AB = null;
var AB_SKIP = { worsen: 1 };   /* 약화 쌍은 내지 않아요 */
/* 두 뜻이 사실상 같은가 — '악화시키다'와 '악화되다'처럼 어간이 같으면 비교 문제로 내지 않아요 */
function abStem(s) {
  return String(s || '').replace(/[\s~∼]/g, '').replace(/(하게 하다|시키다|하다|되다|한|된|인|운|는)$/, '');
}
function abTooClose(a, b) {
  var x = abStem(a), y = abStem(b);
  if (!x || !y) return true;
  return x === y || x.indexOf(y) !== -1 || y.indexOf(x) !== -1;
}
function abIsSynonymPair(a, b) {
  var aw = String(a.w || '').toLowerCase(), bw = String(b.w || '').toLowerCase();
  var asyn = (a.syn || []).map(function (s) { return String(s[0] || '').toLowerCase(); });
  var bsyn = (b.syn || []).map(function (s) { return String(s[0] || '').toLowerCase(); });
  if (asyn.indexOf(bw) !== -1 || bsyn.indexOf(aw) !== -1) return true;
  var ameans = [a.mean].concat(a.ms || []).concat((a.syn || []).map(function (s) { return s[1] || ''; }));
  var bmeans = [b.mean].concat(b.ms || []).concat((b.syn || []).map(function (s) { return s[1] || ''; }));
  for (var i = 0; i < ameans.length; i++) {
    if (!ameans[i]) continue;
    for (var j = 0; j < bmeans.length; j++) {
      if (!bmeans[j]) continue;
      if (abTooClose(ameans[i], bmeans[j])) return true;
    }
  }
  return false;
}
function abPool(onlyId) {
  var qs = [];
  CLUSTERS.forEach(function (c) {
    if (!onlyId && AB_SKIP[c.id]) return;
    var list = clusterEntries(c);
    for (var i = 0; i < list.length; i++) {
      for (var j = i + 1; j < list.length; j++) {
        var a = list[i], b = list[j];
        if (onlyId && c.id !== onlyId) continue;
        if (abTooClose(a.mean, b.mean)) continue;
        if (abIsSynonymPair(a, b)) continue;
        qs.push({ c: c, a: a, b: b });
      }
    }
  });
  return qs;
}
function startABQuiz(onlyId) {
  var pool = shuffle(abPool(onlyId));
  if (!pool.length && onlyId) pool = shuffle(abPool(''));   /* 이 묶음에 낼 문제가 없으면 전체에서 */
  if (!pool.length) { toast('낼 수 있는 비교 문제가 없어요'); return; }
  AB = { qs: pool.slice(0, Math.min(10, pool.length)), i: 0, correct: 0, answered: false };
  renderABQuestion();
}
function renderABQuestion() {
  if (!AB) { renderClusterList(); return; }
  if (AB.i >= AB.qs.length) { renderABResult(); return; }
  UI.screen = 'abQuiz'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(renderClusterList);
  noteNav('abQuiz');
  setDday();
  var q = AB.qs[AB.i];
  /* 묻는 쪽과 보기 순서를 매번 섞어요 */
  var askFirst = q.askW ? (q.a.w === q.askW) : Math.random() < 0.5;
  var ask = askFirst ? q.a : q.b;
  var other = askFirst ? q.b : q.a;
  var opts = shuffle([ask, other]);
  AB.cur = { ask: ask, other: other, opts: opts };
  var html = topbarHtml(AB.i, AB.qs.length, 'abquit');
  html += '<section class="card">';
  html += '<div class="study-head"><span class="kind blue">🔍 ' + esc(q.c.title) + '</span></div>';
  html += '<div class="row-mini">' + undoBtnHtml('ab-undo', !!(AB.undoStack && AB.undoStack.length)) + '</div>';
  if (q.isRequeue) html += retryBannerHtml(ask, retryWrongN(q), retryStreak(q));
  html += '<p class="prompt">다음 중 <b>' + esc(ask.mean) + '</b>에 해당하는 단어는?</p>';
  html += '<div class="opts">';
  opts.forEach(function (e, i) {
    html += '<button class="opt" type="button" data-i="' + i + '"><span class="num">' + (i + 1) + '</span><span class="t">' + esc(e.w) + '</span></button>';
  });
  html += '</div>';
  html += '<div id="fb"></div>';
  html += '</section>';
  el('app').innerHTML = html;
  el('app').querySelectorAll('.opt').forEach(function (b) {
    b.addEventListener('click', function () { answerAB(parseInt(b.getAttribute('data-i'), 10)); });
  });
  var abUndoBtn = el('ab-undo');
  if (abUndoBtn) abUndoBtn.addEventListener('click', abUndo);
  var qb = el('app').querySelector('[data-act="abquit"]');
  if (qb) qb.addEventListener('click', renderClusterList);
}
function answerAB(i) {
  if (!AB || AB.answered || !AB.cur) return;
  abPushUndo();
  AB.answered = true; UI.answered = true;
  var picked = AB.cur.opts[i];
  var ok = picked && picked.w === AB.cur.ask.w;
  var q0 = AB.qs[AB.i];
  var abConfirm = ok && q0.isRequeue && retryStreak(q0) < 1;
  if (ok) AB.correct++;
  if (abConfirm) requeueIn(AB.qs, AB.i, { a: q0.a, b: q0.b, c: q0.c, askW: AB.cur.ask.w, isRequeue: (q0.isRequeue || 0) + 1, wrongN: retryWrongN(q0), retryStreak: 1 });
  else if (!ok) requeueIn(AB.qs, AB.i, { a: q0.a, b: q0.b, c: q0.c, askW: AB.cur.ask.w, isRequeue: (q0.isRequeue || 0) + 1, wrongN: retryWrongN(q0) + 1, retryStreak: 0 });
  el('app').querySelectorAll('.opt').forEach(function (b, k) {
    b.classList.add('done');
    var e = AB.cur.opts[k];
    if (e.w === AB.cur.ask.w) b.classList.add('ok');
    else if (k === i) b.classList.add('no');
  });
  var box = el('fb');
  if (box) {
    box.innerHTML = '<div class="fb-card ' + (ok ? 'good' : 'bad') + '">'
      + '<p class="fb-title">' + (ok ? '✅ 맞았어요!' : '❌ 아쉬워요') + '</p>'
      + abWordLine(AB.cur.ask) + abWordLine(AB.cur.other) + (abConfirm ? retryNoteHtml() : '') + '</div>';
  }
  showActionBar(AB.i + 1 >= AB.qs.length ? '결과 보기 →' : '다음 →', function () {
    AB.i++;
    AB.answered = false;
    renderABQuestion();
  });
}
function abWordLine(e) {
  return '<div class="ab-line"><b>' + esc(e.w) + '</b>' + sensesHtml(e) + '</div>';
}
function renderABResult() {
  if (!AB) { renderClusterList(); return; }
  UI.screen = 'abResult';
  clearActionBar();
  setBack(renderClusterList);
  noteNav('abResult');
  setDday();
  var n = AB.qs.length, c = AB.correct;
  var html = '<section class="card">';
  html += '<p class="card-k">A vs B 비교 퀴즈 결과</p>';
  html += '<p class="result-num">' + c + '<small>/ ' + n + ' 맞았어요</small></p>';
  html += '<button class="cta" type="button" data-act="ab-again">한 번 더 (10문제)</button>';
  html += '<button class="btn-secondary" type="button" data-act="cluster-list">묶음 목록으로</button>';
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button>';
  html += '</section>';
  el('app').innerHTML = html;
  el('app').querySelector('[data-act="ab-again"]').addEventListener('click', function () { startABQuiz(); });
  el('app').querySelector('[data-act="cluster-list"]').addEventListener('click', renderClusterList);
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
  AB = null;
}

/* ---------- 헷갈리는 단어 비교 (confusables.json) ---------- */
function isConfGroupUnlocked(group) {
  return group.words.every(function (w) { return !!state.prog[w.toLowerCase()]; });
}
function confStudiedCount(group) {
  var n = 0;
  group.words.forEach(function (w) { if (state.prog[w.toLowerCase()]) n++; });
  return n;
}
function confGroupById(id) {
  for (var i = 0; i < CONFUSABLES.length; i++) if (CONFUSABLES[i].id === id) return CONFUSABLES[i];
  return null;
}

/* 비슷한 단어 전용 화면의 퀴즈 문항 수 (10·20·30·전체) */
var confQuizCount = 10;
function confQuizPick() {
  var avail = confQuizAvailable();
  if (confQuizCount === QUIZ_ALL) return avail;
  return Math.min(confQuizCount, avail);
}

function renderConfList() {
  UI.screen = 'confList';
  clearActionBar();
  setBack(renderHome);
  noteNav('confList');
  setDday();
  var html = '<section class="card">';
  html += '<p class="card-k">헷갈리는 단어 비교</p>';
  html += '<p class="h2">닮은 단어를 나란히 놓고 봐요</p>';
  html += '<p class="muted">공부를 안 했어도 <b>바로 열어 볼 수 있어요.</b> 비교 화면에서 구별 포인트를 읽고, 구별하기 연습으로 확인해요.</p>';
  var avail = confQuizAvailable();
  var pickN = confQuizPick();
  html += '<div class="seg dense" role="group" aria-label="비슷한 단어 퀴즈 문항 수">';
  [10, 20, 30, QUIZ_ALL].forEach(function (n) {
    html += '<button type="button" data-confcount="' + n + '" aria-pressed="' + (confQuizCount === n ? 'true' : 'false') + '">' + quizCountLabel(n) + '</button>';
  });
  html += '</div>';
  html += '<button class="btn-secondary" type="button" data-act="conf-quiz"' + (pickN ? '' : ' disabled') + '>비슷한 단어 랜덤 퀴즈 (' + pickN + '문제)</button>';
  html += '<p class="note">' + (pickN < (confQuizCount === QUIZ_ALL ? avail : confQuizCount)
    ? '지금 범위에서는 <b>' + avail + '문제</b>까지 낼 수 있어요.'
    : '지금 범위에서 낼 수 있는 비슷한 단어 문제는 모두 <b>' + avail + '문제</b>예요.') + '</p>';
  html += '</section>';
  /* 🃏 암기카드 — 묶음 하나가 카드 한 장 (앞면: 헷갈리는 단어 / 뒷면: 뜻·차이·예문) */
  var confSum = subSummary('conf', CONFUSABLES.map(function (g) { return g.id; }));
  html += '<section class="card tight">';
  html += '<p class="card-k">🃏 암기카드로 외우기</p>';
  html += '<p class="note">묶음 하나가 카드 한 장이에요. 앞면은 헷갈리는 단어만, 뒤집으면 <b>뜻 · 구별 포인트 · 예문</b>이 한 번에 나와요.</p>';
  html += '<button class="cta" type="button" data-act="conf-cards">🃏 헷갈리는 단어 암기카드 (' + fmt(CONFUSABLES.length) + '장)</button>';
  html += '<p class="note">안다 <b>' + fmt(confSum.yes) + '</b> · 모른다 <b>'
    + fmt(confSum.no + confSum.vague) + '</b> · 아직 안 봄 <b>' + fmt(confSum.none) + '</b></p>';
  html += '</section>';
  html += '<div class="menu">';
  CONFUSABLES.forEach(function (g) {
    var n = confStudiedCount(g);
    var all = n >= g.words.length;
    html += '<button class="mrow" type="button" data-conf="' + esc(g.id) + '">'
      + '<span class="ml">' + esc(g.words.join(' · '))
      + '<span class="mh" style="display:block;margin-top:2px">'
      + (all ? '다 공부했어요 — 눌러서 비교해요' : '눌러서 바로 비교·연습하기 (' + n + '/' + g.words.length + ' 공부)')
      + '</span></span><span class="chev">›</span></button>';
  });
  html += '</div>';
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button>';
  el('app').innerHTML = html;
  el('app').querySelectorAll('[data-conf]').forEach(function (b) {
    b.addEventListener('click', function () {
      var g = confGroupById(b.getAttribute('data-conf'));
      if (g) renderConfCompare(g);
    });
  });
  el('app').querySelectorAll('[data-confcount]').forEach(function (b) {
    b.addEventListener('click', function () {
      confQuizCount = parseInt(b.getAttribute('data-confcount'), 10);
      renderConfList();
    });
  });
  el('app').querySelector('[data-act="conf-quiz"]').addEventListener('click', function () {
    startQuiz('conf', confQuizCount === QUIZ_ALL ? QUIZ_ALL : confQuizPick());
  });
  var confCardBtn = el('app').querySelector('[data-act="conf-cards"]');
  if (confCardBtn) confCardBtn.addEventListener('click', startConfCards);
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
}

function renderConfCompare(g) {
  UI.screen = 'confCompare';
  clearActionBar();
  setBack(renderConfList);
  noteNav('confCompare');
  setDday();
  var html = '';
  g.words.forEach(function (w) {
    var e = BY_WORD[w.toLowerCase()];
    if (!e) return;
    html += '<section class="card">';
    html += '<div class="word-row" style="padding:0"><span class="comp-word">' + esc(e.w) + '</span>' + speakBtn(e.w) + '</div>';
    html += '<p class="pos center">' + esc(e.pos) + '</p>';
    html += '<div class="fb-answer center">' + sensesHtml(e) + '</div>';
    html += '<div class="diffbox"><b>구별 포인트</b>' + esc(g.diff[w] || '') + '</div>';
    html += detailsHtml(e, { otherRows: '' });
    html += '</section>';
  });
  /* 비교 화면은 목록이라 묶음 단어를 다 보여도 되지만, 구별 연습은 범위 안의 단어만 나와요 */
  var drillWords = g.words.filter(function (w) { return inRangeKey(w); });
  html += '<button class="cta" type="button" data-act="conf-cards-one">🃏 이 묶음 암기카드로 (' + g.words.length + '장)</button>';
  if (drillWords.length) {
    html += '<button class="btn-secondary" type="button" data-act="drill">구별하기 연습 시작</button>';
  } else if (state.difficulty && state.difficulty !== 'all') {
    html += '<p class="note">지금 고른 범위(<b>' + diffLabel(state.difficulty) + '</b>)에는 이 묶음의 단어가 없어서 구별 연습을 못 해요.</p>';
  }
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button>';
  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelector('[data-act="conf-cards-one"]').addEventListener('click', function () { startConfCardsOne(g); });
  var drBtn = el('app').querySelector('[data-act="drill"]');
  if (drBtn) drBtn.addEventListener('click', function () { startConfDrill(g); });
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
}

function startConfDrill(g) {
  /* 구별 연습 문제도 고른 범위 안의 단어만 — 보기(묶음 전체)는 그대로예요 */
  var queue = shuffle(g.words.filter(function (w) { return inRangeKey(w); }));
  if (!queue.length) { toast('지금 고른 범위에는 이 묶음의 단어가 없어요'); return; }
  confDrill = { group: g, queue: queue, idx: 0, correct: 0, wrong: [] };
  renderConfDrill();
}
/* 구별 연습에서도 '완전 외움 · 제외' */
function confDrillExclude() {
  if (!confDrill || UI.screen !== 'confDrill') return;
  var w = confDrill.queue[confDrill.idx];
  if (!w) return;
  if (!UI.answered) confPushUndo();
  excludeWithUndo(String(w).toLowerCase(), BY_WORD[String(w).toLowerCase()]);
  confDrill.idx++;
  renderConfDrill();
}

function renderConfDrill() {
  var g = confDrill.group;
  UI.screen = 'confDrill'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(confDrillQuit);
  noteNav('confDrill');
  document.body.classList.add('cardview');
  setDday();
  if (confDrill.idx >= confDrill.queue.length) { renderConfDrillResult(); return; }
  var w = confDrill.queue[confDrill.idx];
  var d = g.drill[w] || { en: '', ko: '' };
  var opts = shuffle(g.words.slice());
  confDrill._opts = opts;
  var html = topbarHtml(confDrill.idx, confDrill.queue.length, 'back');
  html += '<section class="card">';
  html += '<div class="study-head"><span class="kind blue">구별하기 연습</span></div>';
  html += '<div class="row-mini">' + undoBtnHtml('conf-undo', !!(confDrill.undoStack && confDrill.undoStack.length)) + '</div>';
  html += starToggleHtml(w);
  var confRetry = (confDrill.retry || {})[w];
  if (confRetry && confRetry.wrongN) html += retryBannerHtml(BY_WORD[String(w).toLowerCase()], confRetry.wrongN, confRetry.retryStreak || 0);
  html += '<p class="fb-answer center" style="font-family:var(--serif)">' + esc(d.en) + '</p>';
  html += '<p class="prompt">' + esc(d.ko) + '</p>';
  html += '<div class="opts">';
  opts.forEach(function (o, i) {
    html += '<button class="opt" type="button" data-i="' + i + '"><span class="num">' + (i + 1) + '</span><span class="t">' + esc(o) + '</span></button>';
  });
  html += '</div>';
  html += '<p class="kbd-hint"><kbd>1</kbd>–<kbd>' + opts.length + '</kbd> 보기 · <kbd>9</kbd> 완전 외움 · <kbd>0</kbd> 안 외움 담기 · <kbd>/</kbd> 암기팁 · <kbd>Space</kbd> 다음</p>';
  html += '<button class="btn-exclude" type="button" id="cd-exclude">🚫 완전 외움 · 제외 <span class="hk"><kbd>9</kbd></span></button>';
  html += '<div id="fb"></div>';
  html += '</section>';
  el('app').innerHTML = html;
  el('app').querySelectorAll('.opt').forEach(function (b) {
    b.addEventListener('click', function () { answerConfDrill(parseInt(b.getAttribute('data-i'), 10)); });
  });
  el('app').querySelector('[data-act="back"]').addEventListener('click', confDrillQuit);
  var confUndoBtn = el('conf-undo');
  if (confUndoBtn) confUndoBtn.addEventListener('click', confUndo);
  var cdEx = el('cd-exclude');
  if (cdEx) cdEx.addEventListener('click', confDrillExclude);
}

function answerConfDrill(i) {
  if (UI.answered) return;
  confPushUndo();  var g = confDrill.group;
  var picked = confDrill._opts[i];
  var correctWord = confDrill.queue[confDrill.idx];
  var correctEntry = BY_WORD[correctWord.toLowerCase()];
  var ok = picked === correctWord;
  if (!confDrill.retry) confDrill.retry = {};
  var confMeta = confDrill.retry[correctWord];
  var confConfirm = ok && confMeta && confMeta.wrongN && (confMeta.retryStreak || 0) < 1;
  if (ok) confDrill.correct++;
  if (confConfirm) {
    confMeta.retryStreak = 1;
    requeueIn(confDrill.queue, confDrill.idx, correctWord);   /* 한 번 더 맞혀야 완료 */
  } else if (ok && confMeta) {
    delete confDrill.retry[correctWord];
  } else if (!ok) {
    /* 틀린 단어는 틀린 단어 목록·복습으로 이어지게 진도에 기록해요 */
    if (!confDrill.wrong) confDrill.wrong = [];
    if (confDrill.wrong.indexOf(correctWord) === -1) confDrill.wrong.push(correctWord);
    var wkey = String(correctWord).toLowerCase();
    if (!confDrill.requeue) confDrill.requeue = {};
    if (BY_WORD[wkey] && !confDrill.requeue[wkey]) { recordFail(wkey, new Date()); saveState(state); }
    confDrill.requeue[wkey] = 1;
    confDrill.retry[correctWord] = { wrongN: ((confMeta && confMeta.wrongN) || 0) + 1, retryStreak: 0 };
    requeueIn(confDrill.queue, confDrill.idx, correctWord);
  }
  UI.answered = true;
  el('app').querySelectorAll('.opt').forEach(function (b, bi) {
    b.disabled = true;
    var w = confDrill._opts[bi];
    if (w === correctWord) b.classList.add('correct');
    else if (bi === i) b.classList.add('wrong');
    else b.classList.add('dim');
  });
  var lines = '<div class="fb-explain">';
  lines += '<div class="r"><span class="mk2 ok">✓</span><span>' + esc(correctWord) + ' — ' + esc(g.diff[correctWord] || '') + '</span></div>';
  confDrill._opts.forEach(function (w) {
    if (w === correctWord) return;
    var e = BY_WORD[w.toLowerCase()];
    lines += '<div class="r"><span class="mk2 no">✕</span><span>' + esc(w) + ' — ' + esc(e ? e.mean : '')
      + (g.diff[w] ? ' · ' + esc(g.diff[w]) : '') + '</span></div>';
  });
  lines += '</div>';
  lines += bgDescHtml(correctEntry);
  if (confConfirm) lines += retryNoteHtml();
  var answerText = answerWordHtml(correctWord, true) + sensesHtml(correctEntry);
  var fb = el('fb');
  fb.innerHTML = feedbackPanel(ok, ok ? '맞았어요' : '틀렸어요', answerText, lines);
  revealFeedback();
  showActionBar('다음 →', function () { confDrill.idx++; renderConfDrill(); });
}

/* 그만하기·뒤로가기: 푼 문제가 있으면 결과 화면으로 (결과가 사라지지 않게) */
function confDrillQuit() {
  if (!confDrill) { renderHome(); return; }
  var done = confDrill.idx + (UI.answered ? 1 : 0);
  if (!done) { renderConfCompare(confDrill.group); return; }
  renderConfDrillResult(true);
}

function renderConfDrillResult(quit) {
  if (!confDrill) { renderConfList(); return; }
  UI.screen = 'confDrillResult';
  clearActionBar();
  setBack(renderHome);
  noteNav('confDrillResult');
  var g = confDrill.group;
  var total = Math.min(confDrill.idx + (UI.answered ? 1 : 0), confDrill.queue.length);
  if (!total) { confDrill = null; renderConfCompare(g); return; }
  var correct = confDrill.correct;
  var wrong = (confDrill.wrong || []).filter(function (w) { return !!BY_WORD[String(w).toLowerCase()]; });
  var html = '<section class="card">';
  html += '<p class="card-k">구별하기 연습' + (quit ? ' · 여기까지' : '') + '</p>';
  html += '<p class="result-num">' + correct + '<small>/ ' + total + ' 맞았어요</small></p>';
  html += '<p class="muted">' + (correct === total
    ? '전부 맞았어요. 이제 이 단어들은 안 헷갈릴 거예요.'
    : '틀린 건 비교 화면에서 다시 봐요. 헷갈리는 단어는 몇 번 견줘 봐야 자리 잡아요.') + '</p>';
  if (wrong.length) {
    html += '<div class="divider"></div>';
    html += '<p class="card-k">틀린 단어 <span class="cnt">' + wrong.length + '개</span></p>';
    html += '<div class="wlist">';
    wrong.forEach(function (w) {
      var e = BY_WORD[String(w).toLowerCase()];
      html += '<div class="wrow"><div class="wrow-top"><span class="ww">' + esc(e.w) + '</span>' + speakBtn(e.w) + '</div>'
        + '<div class="wm">' + esc(e.mean) + '</div>'
        + '<p class="we">' + esc(g.diff[w] || '') + '</p></div>';
    });
    html += '</div>';
    html += '<p class="note">틀린 단어는 <b>틀린 단어</b> 목록에 쌓였어요.</p>';
  }
  html += '<button class="cta" type="button" data-act="compare">비교 다시 보기</button>';
  html += '<button class="btn-secondary" type="button" data-act="review-list">복습 목록 보기</button>';
  html += '<button class="btn-quiet" type="button" data-act="home">홈으로</button>';
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelector('[data-act="compare"]').addEventListener('click', function () { renderConfCompare(g); });
  var rv = el('app').querySelector('[data-act="review-list"]');
  if (rv) rv.addEventListener('click', renderReviewList);
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
}

/* ---------- 접두사·어근 정복 (prefixes.json) ---------- */
function prefixById(id) {
  for (var i = 0; i < PREFIXES.length; i++) if (PREFIXES[i].id === id) return PREFIXES[i];
  return null;
}
function prefixRootById(id) {
  for (var i = 0; i < PREFIX_ROOTS.length; i++) if (PREFIX_ROOTS[i].id === id) return PREFIX_ROOTS[i];
  return null;
}
/* 그 접두사로 시작하며 어원이 맞는 단어만 (prefixes.json에 손으로 검수해 둔 목록).
 * 예전에는 starts로 '철자만 보고' 모아서 desk→de-, desire→de- 같은 오탐이 섞였어요. */
function prefixPool(p) {
  if (!p) return [];
  if (_prefixPool[p.id]) return _prefixPool[p.id];
  var out = [];
  (p.words || []).forEach(function (w) {
    var e = BY_WORD[String(w).toLowerCase()];
    if (e && out.indexOf(e) === -1) out.push(e);
  });
  /* 자주 보는 단어부터 (빈도 z 높은 순) */
  out.sort(function (a, b) { return wordZipf(b) - wordZipf(a); });
  _prefixPool[p.id] = out;
  return out;
}
/* 보여 줄 목록: 검수한 단어 순서 그대로 (빈도 높은 순) */
function prefixShowList(p) { return prefixPool(p); }
/* 접두사 단어만 먼저 외우기 / 테스트 */
function prefixEntries(p) {
  return prefixPool(p).filter(function (e) { return !isKnown(String(e.w).toLowerCase()); });
}
function startPrefixStudy(p) {
  var es = shuffle(prefixEntries(p)).slice(0, 20);
  if (!es.length) { toast('이 접두사 단어를 다 외웠어요'); return; }
  startPreStudy(es, { label: p.chip + ' 접두사', source: 'prefix', testMode: 'mean' });
}
function startPrefixTest(p, mode) {
  var es = shuffle(prefixEntries(p)).slice(0, 15);
  if (!es.length) { toast('이 접두사 단어를 다 외웠어요'); return; }
  startPreTest(mode, es, p.chip + ' 접두사');
}
function pWordRow(e) {
  return '<div class="wrow"><div class="wrow-top"><span class="ww">' + esc(e.w) + '</span>' + speakBtn(e.w) + '</div>'
    + '<p class="wm">' + esc(e.mean) + '</p>'
    + (e.tip ? '<p class="we">' + esc(e.tip) + '</p>' : '') + '</div>';
}

function renderPrefixHome(tab) {
  UI.screen = 'prefixHome'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(renderHome);
  noteNav('prefixHome');
  setDday();
  var t = (tab === 'roots' || tab === 'map') ? tab : (prefixUi.tab || 'map');
  prefixUi.tab = t;
  var html = '<section class="card">'
    + '<p class="card-k">접두사·어근 정복</p>'
    + '<p class="h2">접두사는 방향 하나, 어근은 짝꿍으로</p>'
    + '<p class="muted">같은 어근에 접두사만 바뀐 단어를 나란히 놓고 봐요. <b>방향 → 함정 → 실제 단어 → 퀴즈</b> 순서로 한 묶음 3분이면 잡혀요.</p>'
    + '<button class="btn-quiz" type="button" data-act="pquiz">🧩 접두사 짝꿍 퀴즈 풀기 (10문제)</button>'
    + '</section>'
    + '<div class="seg" role="group" aria-label="접두사·어근 정복 탭">'
    + '<button type="button" data-ptab="map" aria-pressed="' + (t === 'map' ? 'true' : 'false') + '">접두사 방향 지도</button>'
    + '<button type="button" data-ptab="roots" aria-pressed="' + (t === 'roots' ? 'true' : 'false') + '">같은 어근 짝꿍</button>'
    + '</div>';
  html += (t === 'map') ? prefixMapHtml() : prefixRootsHtml();
  html += '<button class="btn-secondary" type="button" data-act="phome">홈으로</button>';
  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelectorAll('[data-ptab]').forEach(function (b) {
    b.addEventListener('click', function () { renderPrefixHome(b.getAttribute('data-ptab')); });
  });
  el('app').querySelectorAll('[data-ppfx]').forEach(function (b) {
    b.addEventListener('click', function () {
      prefixUi.pid = b.getAttribute('data-ppfx');
      prefixUi.page = 0;
      renderPrefixHome('map');
    });
  });
  el('app').querySelectorAll('[data-proot]').forEach(function (b) {
    b.addEventListener('click', function () { renderPrefixRoot(b.getAttribute('data-proot')); });
  });
  var qb = el('app').querySelector('[data-act="pquiz"]');
  if (qb) qb.addEventListener('click', function () { startPrefixQuiz(null, 10); });
  var mb = el('app').querySelector('[data-act="pmore"]');
  if (mb) mb.addEventListener('click', function () { prefixUi.page = (prefixUi.page || 0) + 1; renderPrefixHome('map'); });
  var sb = el('app').querySelector('[data-act="pstudy"]');
  if (sb) sb.addEventListener('click', function () { startPrefixStudy(prefixById(prefixUi.pid)); });
  var pcb = el('app').querySelector('[data-act="pfcards"]');
  if (pcb) pcb.addEventListener('click', function () { startPrefixCardsOf(prefixById(prefixUi.pid)); });
  el('app').querySelectorAll('[data-act="ptest"]').forEach(function (b) {
    b.addEventListener('click', function () { startPrefixTest(prefixById(prefixUi.pid), b.getAttribute('data-mode')); });
  });
  var hb = el('app').querySelector('[data-act="phome"]');
  if (hb) hb.addEventListener('click', renderHome);
}

function prefixMapHtml() {
  var p = prefixById(prefixUi.pid) || PREFIXES[0];
  if (!p) return '';
  prefixUi.pid = p.id;
  var pn = prefixEntries(p).length;

  /* ① 고른 접두사 상세 + 바로 학습·테스트 */
  var html = '<section class="card">';
  html += '<span class="pf-key">' + esc(p.key) + '</span>';
  html += '<p class="pf-form">' + esc(p.form) + '</p>';
  html += '<p class="pf-dir">' + esc(p.dir) + '</p>';
  html += '<p class="note">' + esc(p.sense) + '</p>';
  html += '<div class="diffbox"><b>함정 · 구별 포인트</b>' + esc(p.trap) + '</div>';
  html += '<div class="btn-row2">'
    + '<button class="btn-secondary" type="button" data-act="pstudy"' + (pn ? '' : ' disabled') + '>💡 먼저 외우기</button>'
    + '<button class="btn-secondary" type="button" data-act="ptest" data-mode="mean"' + (pn ? '' : ' disabled') + '>4지선다</button>'
    + '</div>'
    + '<button class="btn-quiet" type="button" data-act="ptest" data-mode="write"' + (pn ? '' : ' disabled') + '>뜻 적기 테스트</button>';
  html += '<button class="cta" type="button" data-act="pfcards"' + (pn ? '' : ' disabled') + '>🃏 암기카드로 외우기 (' + fmt(pn) + '장)</button>';
  html += '<p class="note">앞면은 단어 + 접두사, 뒤집으면 <b>접두사 방향 · 뜻 · 예문 · 같은 접두사 단어</b>가 나와요.</p>';
  html += '<p class="note">이 접두사 단어 <b>' + fmt(pn) + '개</b>만 모아서 외우고 바로 시험 볼 수 있어요.</p>';
  html += '</section>';

  /* ② 접두사 카드 32개 */
  html += '<div class="pgrid">';
  PREFIXES.forEach(function (x) {
    html += '<button class="pcard" type="button" data-ppfx="' + esc(x.id) + '" aria-pressed="' + (x.id === p.id ? 'true' : 'false') + '">'
      + '<span class="pcard-f">' + esc(x.chip) + '</span>'
      + '<span class="pcard-k">' + esc(x.key) + '</span>'
      + '<span class="pcard-n">' + fmt((x.words || []).length) + '단어</span></button>';
  });
  html += '</div>';
  html += '<p class="note" style="padding:0 2px">카드에 같이 적힌 철자는 같은 접두사가 뒤 철자에 맞춰 바뀐 모양이에요 (in / im, ob / of, con / com …).</p>';

  /* ③ 그 접두사 단어 목록 */
  var list = prefixShowList(p);
  var per = 8;
  var pages = Math.max(1, Math.ceil(list.length / per));
  var page = prefixUi.page || 0;
  if (page >= pages || page < 0) page = 0;
  prefixUi.page = page;
  var chunk = list.slice(page * per, page * per + per);
  html += '<section class="card tight">';
  html += '<p class="card-k">' + esc(p.chip) + ' 단어 <span class="cnt">' + fmt(list.length) + '개 · ' + (page + 1) + '/' + pages + '</span></p>';
  html += '<p class="note">어원이 ' + esc(p.form) + '으로 설명되는 단어만 골라 두었어요 (철자만 같은 단어는 뺐어요).</p>';
  html += '<div class="wlist">' + chunk.map(pWordRow).join('') + '</div>';
  if (pages > 1) html += '<button class="btn-quiet" type="button" data-act="pmore">다른 단어 보기</button>';
  html += '</section>';
  return html;
}

function prefixRootsHtml() {
  var html = '<section class="card tight">';
  html += '<p class="card-k">같은 어근 짝꿍 <span class="cnt">' + PREFIX_ROOTS.length + '세트</span></p>';
  html += '<p class="muted">접두사만 바뀌면 뜻은 <b>방향만큼만</b> 달라져요. 한 세트를 통째로 견줘 두면 개별 암기보다 훨씬 빨리 굳어요.</p>';
  html += '</section>';
  html += '<div class="menu">';
  PREFIX_ROOTS.forEach(function (r) {
    html += '<button class="mrow" type="button" data-proot="' + esc(r.id) + '">'
      + '<span class="ml"><span class="proot-name">' + esc(r.root) + '</span>'
      + '<span class="mh" style="display:block;margin-top:2px">' + esc(r.rootKo) + ' · ' + r.words.length + '개 단어</span></span>'
      + '<span class="chev">›</span></button>';
  });
  html += '</div>';
  return html;
}

/* 접두사(방향) + 어근(뜻) = 최종 뜻 */
function pDecomp(set, x) {
  var root = x.rt || set.root;
  var rootKo = x.rt ? '' : set.rootKo;
  return x.pf + '(' + x.pd + ') + ' + root + (rootKo ? '(' + rootKo + ')' : '');
}
function prefixLine(set, x) {
  return pDecomp(set, x) + ' → ' + x.mean;
}

function renderPrefixRoot(rid) {
  var r = prefixRootById(rid) || PREFIX_ROOTS[0];
  if (!r) { renderPrefixHome('roots'); return; }
  UI.screen = 'prefixRoot'; UI.answered = false; UI.nextFn = null;
  prefixUi.rid = r.id;
  clearActionBar();
  setBack(function () { renderPrefixHome('roots'); });
  noteNav('prefixRoot');
  setDday();
  var html = '<section class="card">';
  html += '<p class="card-k">같은 어근 짝꿍</p>';
  html += '<p class="proot-big">' + esc(r.root) + '</p>';
  html += '<span class="pf-key">' + esc(r.rootKo) + (r.origin ? ' · ' + esc(r.origin) : '') + '</span>';
  if (r.note) html += '<div class="diffbox"><b>한 번에 잡는 법</b>' + esc(r.note) + '</div>';
  if (r.words.length >= 4 && r.quiz !== false) {
    html += '<button class="btn-secondary" type="button" data-act="rquiz">이 어근만 짝꿍 퀴즈 (' + Math.min(10, r.words.length) + '문제)</button>';
  }
  html += '<button class="cta" type="button" data-act="rcards">🃏 이 어근 암기카드로 (' + r.words.length + '장)</button>';
  html += '<p class="note">앞면은 단어 + <b>접두사 + 어근</b>, 뒤집으면 방향 의미 · 뜻 · 같은 어근 단어가 나와요.</p>';
  html += '</section>';
  r.words.forEach(function (x) {
    var e = BY_WORD[String(x.w).toLowerCase()];
    html += '<section class="card tight">';
    html += '<div class="word-row" style="justify-content:flex-start;min-height:0;gap:10px"><span class="comp-word">' + esc(x.w) + '</span>' + speakBtn(x.w) + '</div>';
    html += '<div class="pdec"><span class="pp"><b>' + esc(x.pf) + '</b><i>' + esc(x.pd) + '</i></span>'
      + '<span class="pops">+</span><span class="pp"><b>' + esc(x.rt || r.root) + '</b><i>' + esc(x.rt ? '' : r.rootKo) + '</i></span></div>';
    html += '<p class="pmean"><span class="pops">→</span> ' + esc(x.mean) + '</p>';
    if (x.nu) html += '<p class="pnu">' + esc(x.nu) + '</p>';
    if (e && e.ex) {
      html += '<div class="info">' + infoRow('예문', '<span class="en">' + esc(e.ex) + '</span>'
        + (e.ko ? '<span class="sub">' + esc(e.ko) + '</span>' : '')) + '</div>';
    }
    html += '</section>';
  });
  html += '<button class="btn-secondary" type="button" data-act="phome">홈으로</button>';
  el('app').innerHTML = html;
  bindSpeak();
  var rb = el('app').querySelector('[data-act="rquiz"]');
  if (rb) rb.addEventListener('click', function () { startPrefixQuiz(r.id, Math.min(10, r.words.length)); });
  var rcb = el('app').querySelector('[data-act="rcards"]');
  if (rcb) rcb.addEventListener('click', function () { startPrefixCardsOfRoot(r); });
  var hb = el('app').querySelector('[data-act="phome"]');
  if (hb) hb.addEventListener('click', renderHome);
}

/* ---------- 접두사 짝꿍 퀴즈 ---------- */
function prefixQuizSets(onlyId) {
  return PREFIX_ROOTS.filter(function (r) {
    return r.words.length >= 4 && r.quiz !== false && (!onlyId || r.id === onlyId);
  });
}
/* 퀴즈 문제에는 대표 뜻(첫 번째 뜻)만 보여 줘요 — 보기끼리 뜻이 겹쳐 보이지 않게 */
function primaryMean(x) {
  return String((x && x.mean) || '').split(/[;,]/)[0].trim();
}
/* 같은 어근에 접두사만 다른 4개를 보기로. 뜻이 겹치는 보기는 피해요. */
function buildPrefixQuestions(count, onlyId) {
  var sets = prefixQuizSets(onlyId);
  var qs = [], used = {}, guard = 0;
  while (qs.length < count && sets.length && guard++ < 800) {
    var s = sets[Math.floor(Math.random() * sets.length)];
    var t = s.words[Math.floor(Math.random() * s.words.length)];
    /* 문제 단어(정답)는 고른 범위 안의 단어만 — 보기는 같은 어근 짝꿍 그대로예요 */
    if (!inRangeKey(t.w)) continue;
    var key = s.id + ':' + t.w;
    if (used[key]) continue;
    var others = shuffle(s.words.filter(function (x) { return x.w !== t.w; }));
    var opts = [t];
    var i, j;
    for (i = 0; i < others.length && opts.length < 4; i++) {
      var o = others[i];
      if (meaningClash(o.mean, t.mean)) continue;
      var bad = false;
      for (j = 0; j < opts.length; j++) { if (meaningClash(opts[j].mean, o.mean)) { bad = true; break; } }
      if (bad) continue;
      opts.push(o);
    }
    for (i = 0; i < others.length && opts.length < 4; i++) {
      if (opts.indexOf(others[i]) === -1) opts.push(others[i]);
    }
    if (opts.length < 4) continue;
    used[key] = 1;
    qs.push({ set: s, target: t, opts: shuffle(opts.slice()) });
  }
  return qs;
}

function startPrefixQuiz(onlyId, count) {
  var qs = buildPrefixQuestions(count || 10, onlyId || null);
  if (!qs.length) { toast('퀴즈를 만들 단어가 부족해요'); return; }
  prefixQuiz = { queue: qs, idx: 0, correct: 0, wrong: [], onlyId: onlyId || null };
  document.body.classList.add('cardview');
  renderPrefixQuiz();
}

function renderPrefixQuiz() {
  UI.screen = 'prefixQuiz'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  document.body.classList.add('cardview');
  setBack(function () { renderPrefixHome(prefixUi.tab); });
  noteNav('prefixQuiz');
  setDday();
  if (!prefixQuiz || prefixQuiz.idx >= prefixQuiz.queue.length) { renderPrefixQuizResult(); return; }
  var q = prefixQuiz.queue[prefixQuiz.idx];
  var html = topbarHtml(prefixQuiz.idx, prefixQuiz.queue.length, 'pquit');
  html += '<section class="card">';
  html += '<div class="row-mini">' + undoBtnHtml('prefix-undo', !!(prefixQuiz.undoStack && prefixQuiz.undoStack.length)) + '</div>';
  html += '<div class="study-head"><span class="kind blue">접두사 짝꿍</span><span class="kind">' + esc(q.set.root) + ' = ' + esc(q.set.rootKo) + '</span></div>';
  html += starToggleHtml(q.target.w);
  if (q.isRequeue) html += retryBannerHtml(BY_WORD[String(q.target.w).toLowerCase()] || q.target, retryWrongN(q), retryStreak(q));
  html += '<p class="prompt">같은 어근에 접두사만 다릅니다.<br>이 뜻이 되는 단어를 고르세요.</p>';
  html += '<p class="fb-answer center">‘' + esc(primaryMean(q.target)) + '’</p>';
  html += '<div class="opts">';
  q.opts.forEach(function (o, i) {
    html += '<button class="opt" type="button" data-i="' + i + '"><span class="num">' + (i + 1) + '</span><span class="t"><span class="qen">' + esc(o.w) + '</span></span></button>';
  });
  html += '</div>';
  html += '<p class="kbd-hint"><kbd>1</kbd>–<kbd>' + q.opts.length + '</kbd> 보기 · <kbd>0</kbd> 안 외움 담기 · <kbd>/</kbd> 암기팁 · <kbd>Space</kbd> 다음</p>';
  html += '<div id="fb"></div>';
  html += '</section>';
  el('app').innerHTML = html;
  el('app').querySelectorAll('.opt').forEach(function (b) {
    b.addEventListener('click', function () { answerPrefixQuiz(parseInt(b.getAttribute('data-i'), 10)); });
  });
  var prefixUndoBtn = el('prefix-undo');
  if (prefixUndoBtn) prefixUndoBtn.addEventListener('click', prefixUndo);
  var quit = el('app').querySelector('[data-act="pquit"]');
  if (quit) quit.addEventListener('click', prefixQuizQuit);
}

/* 그만하기: 푼 문제가 있으면 결과 화면으로 (점수가 사라지지 않게) */
function prefixQuizQuit() {
  if (!prefixQuiz) { renderPrefixHome(prefixUi.tab); return; }
  var done = prefixQuiz.idx + (UI.answered ? 1 : 0);
  if (!done) { prefixQuiz = null; renderPrefixHome(prefixUi.tab); return; }
  renderPrefixQuizResult(true);
}

function answerPrefixQuiz(i) {
  if (UI.answered || !prefixQuiz) return;
  prefixPushUndo();
  var q = prefixQuiz.queue[prefixQuiz.idx];
  var picked = q.opts[i];
  if (!picked) return;
  var ok = picked.w === q.target.w;
  UI.answered = true;
  var prefixConfirm = ok && q.isRequeue && retryStreak(q) < 1;
  if (ok) prefixQuiz.correct++;
  if (prefixConfirm) {
    requeueIn(prefixQuiz.queue, prefixQuiz.idx,
      { set: q.set, target: q.target, opts: shuffle(q.opts.slice()), isRequeue: (q.isRequeue || 0) + 1, wrongN: retryWrongN(q), retryStreak: 1 });
  } else if (!ok) {
    if (prefixQuiz.wrong.indexOf(q.target.w) === -1) prefixQuiz.wrong.push(q.target.w);
    /* 짝꿍을 헷갈린 단어도 틀린 단어 목록으로 */
    var tkey = String(q.target.w).toLowerCase();
    if (BY_WORD[tkey] && !q.isRequeue) { recordFail(tkey, new Date()); saveState(state); }
    requeueIn(prefixQuiz.queue, prefixQuiz.idx,
      { set: q.set, target: q.target, opts: shuffle(q.opts.slice()), isRequeue: (q.isRequeue || 0) + 1, wrongN: retryWrongN(q) + 1, retryStreak: 0 });
  }
  el('app').querySelectorAll('.opt').forEach(function (b, bi) {
    b.disabled = true;
    var o = q.opts[bi];
    if (o.w === q.target.w) b.classList.add('correct');
    else if (bi === i) b.classList.add('wrong');
    else b.classList.add('dim');
  });
  var lines = '<div class="fb-explain">';
  lines += '<div class="r"><span class="mk2 ok">✓</span><span><b class="qen">' + esc(q.target.w) + '</b> — ' + esc(prefixLine(q.set, q.target)) + '</span></div>';
  if (!ok) {
    lines += '<div class="r"><span class="mk2 no">✕</span><span><b class="qen">' + esc(picked.w) + '</b> — ' + esc(prefixLine(q.set, picked))
      + '<br>고른 단어의 접두사는 ‘' + esc(picked.pd) + '’, 정답의 접두사는 ‘' + esc(q.target.pd) + '’ — 방향이 다릅니다.</span></div>';
  }
  q.opts.forEach(function (o) {
    if (o.w === q.target.w) return;
    if (!ok && o.w === picked.w) return;
    lines += '<div class="r"><span class="mk2" style="color:var(--text-3)">·</span><span>' + esc(o.w) + ' — ' + esc(prefixLine(q.set, o)) + '</span></div>';
  });
  lines += '</div>';
  var pEntry = BY_WORD[String(q.target.w).toLowerCase()];
  lines += bgDescHtml(pEntry);
  if (prefixConfirm) lines += retryNoteHtml();
  var fb = el('fb');
  if (fb) fb.innerHTML = feedbackPanel(ok, ok ? '맞았어요' : '틀렸어요',
    answerWordHtml(q.target.w, true) + sensesHtml(q.target), lines);
  revealFeedback();
  showActionBar(prefixQuiz.idx + 1 >= prefixQuiz.queue.length ? '결과 보기 →' : '다음 →', function () {
    prefixQuiz.idx++;
    renderPrefixQuiz();
  });
}

function renderPrefixQuizResult(quit) {
  var wasAnswered = UI.answered;
  UI.screen = 'prefixQuizResult'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(function () { renderPrefixHome(prefixUi.tab); });
  noteNav('prefixQuizResult');
  setDday();
  var total = prefixQuiz ? Math.min(prefixQuiz.idx + (wasAnswered ? 1 : 0), prefixQuiz.queue.length) : 0;
  if (!total) { prefixQuiz = null; renderPrefixHome(prefixUi.tab); return; }
  var correct = prefixQuiz.correct;
  var wrong = prefixQuiz.wrong || [];
  var html = '<section class="card">';
  html += '<p class="card-k">접두사 짝꿍 퀴즈' + (quit ? ' · 여기까지' : '') + '</p>';
  html += '<p class="result-num">' + correct + '<small>/ ' + total + ' 맞았어요</small></p>';
  html += '<p class="muted">' + (correct === total
    ? '전부 맞았어요. 접두사 방향이 잡혔다는 뜻이에요.'
    : '틀린 건 아래 분해식으로 방향만 다시 확인해요. 같은 어근에 방향만 바뀐 것이라 금방 굳어요.') + '</p>';
  if (wrong.length) {
    html += '<div class="divider"></div>';
    html += '<p class="card-k">다시 볼 짝꿍</p>';
    html += '<div class="wlist">';
    var seen = {};
    PREFIX_ROOTS.forEach(function (r) {
      r.words.forEach(function (x) {
        if (wrong.indexOf(x.w) === -1 || seen[x.w]) return;
        seen[x.w] = 1;
        html += '<div class="wrow"><div class="wrow-top"><span class="ww">' + esc(x.w) + '</span>' + speakBtn(x.w) + '</div>'
          + '<p class="wm">' + esc(x.mean) + '</p>'
          + '<p class="we">' + esc(pDecomp(r, x)) + '</p></div>';
      });
    });
    html += '</div>';
  }
  html += '<button class="cta" type="button" data-act="pagain">한 번 더 풀기</button>';
  html += '<button class="btn-secondary" type="button" data-act="proots">어근 짝꿍 보기</button>';
  html += '<button class="btn-quiet" type="button" data-act="phome">홈으로</button>';
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelector('[data-act="pagain"]').addEventListener('click', function () { startPrefixQuiz(prefixQuiz ? prefixQuiz.onlyId : null, 10); });
  el('app').querySelector('[data-act="proots"]').addEventListener('click', function () { renderPrefixHome('roots'); });
  el('app').querySelector('[data-act="phome"]').addEventListener('click', renderHome);
}

/* ---------- 빠른 객관식 퀴즈 ---------- */
/* 유형: mean(뜻) · syn(동의어) · conf(비슷한 단어 빈칸) · mix(종합) */
var quiz = null; /* { type, count, queue:[문제], idx, correct, wrong:[{kind,key}] } */

function quizType() { return QUIZ_TYPES.indexOf(state.quizType) === -1 ? 'mean' : state.quizType; }
function quizCount() { return QUIZ_COUNTS.indexOf(state.quizCount) === -1 ? 10 : state.quizCount; }
/* 지금 범위(난이도·배경지식 28)에서 실제로 낼 수 있는 '비슷한 단어' 문제 수.
 * 범위를 좁히면 그 범위 단어가 들어 있는 묶음만 쓰니까, 10문제보다 적을 수 있어요.
 * 묶음 44개에 실제로 낼 수 있는 문제가 39개 정도라서, 세는 김에 진짜 문제를 하나씩 만들어 봐요 (1ms). */
function confQuizAvailable() {
  return buildQuizQueue('conf', CONFUSABLES.length).length;
}
/* 같은 문장을 보기 4개로 내는 유형 — 낼 수 있는 문제 수도 따로 세요 (범위를 좁히면 달라져요) */
function conf4QuizAvailable() {
  return buildQuizQueue('conf4', CONFUSABLES.length).length;
}
/* 지금 범위·유형에서 낼 수 있는 최대 문항 수 ('전체'를 골랐을 때 쓰는 수) */
function quizAvailable(type) {
  if (type === 'conf') return confQuizAvailable();
  if (type === 'conf4') return conf4QuizAvailable();
  var pool = quizPool();
  if (type === 'syn') {
    var synN = 0;
    for (var i = 0; i < pool.length; i++) if ((pool[i].syn || []).length) synN++;
    return synN;
  }
  if (type === 'spell') {
    var spN = 0;
    for (var j = 0; j < pool.length; j++) if (pool[j].w && pool[j].mean) spN++;
    return spN;
  }
  if (type === 'mix') return pool.length + conf4QuizAvailable();
  return pool.length; /* 뜻 고르기·뜻 적기 */
}
/* 버튼에 쓰는 실제 문제 수: 비슷한 단어·전체는 범위에 따라 달라져요 */
function quizNowCount() {
  var n = quizCount();
  var t = quizType();
  if (n === QUIZ_ALL) n = quizAvailable(t);
  if (t === 'conf' || t === 'conf4') n = Math.min(n, quizAvailable(t));
  return n;
}
function quizKindLabel(kind) {
  if (kind === 'syn') return '동의어';
  if (kind === 'conf') return '빈칸 쓰기';
  if (kind === 'conf4') return '빈칸 고르기';
  if (kind === 'blank') return '대화 빈칸';
  if (kind === 'spell') return '단어 적기';
  if (kind === 'write') return '뜻 적기';
  return '뜻 고르기';
}

/* 퀴즈 풀에서 빼는 것: 고른 난이도 밖 단어, '완전 외움'으로 뺀 단어, '기출 없는 단어 빼기'가 켜졌을 때 기출 없는 단어 */
function quizPool() {
  var pool = [];
  for (var i = 0; i < WORDS.length; i++) {
    var w = WORDS[i];
    if (!tierMatch(w, state.difficulty)) continue;
    if (examOnly() && !hasExamTag(w)) continue;
    if (isKnown(String(w.w).toLowerCase())) continue;
    if (isStarred(String(w.w).toLowerCase())) continue;   /* ★ 담은 단어는 일반 빠른 퀴즈에 섞지 않아요 */
    if (isUnknownBoxed(String(w.w).toLowerCase())) continue;   /* 📕 모르는 단어도 일반 퀴즈에 안 나와요 */
    pool.push(w);
  }
  return pool;
}

/* 동의어 고르기 보기 만들기 (편입 실전형)
 *  - 정답: entry.syn 중 하나의 영어 단어
 *  - 오답: 반의어(ant) 우선, 그다음 같은 품사의 다른 단어
 *  - 금지: 정답을 뺀 다른 동의어(뜻이 같아서 정답이 둘처럼 보임), 원 단어,
 *          정답의 뜻·원 단어의 뜻과 겹치는 뜻(마찬가지로 중복 정답이 됨)
 *  - 보기끼리도 뜻이 겹치지 않게 해요. 4개를 못 채우면 null.
 */
function buildSynOptions(entry, words, byWord) {
  var syns = (entry.syn || []).filter(function (s) {
    return s && s[0] && String(s[0]).toLowerCase() !== String(entry.w).toLowerCase();
  });
  if (!syns.length) return null;
  /* 보기 모양을 맞추려고 한 단어짜리 동의어를 먼저 쓰고, 없으면 구 동의어를 써요. */
  var single = syns.filter(function (s) { return String(s[0]).indexOf(' ') === -1; });
  var pickFrom = single.length ? single : syns;
  var pick = pickFrom[Math.floor(Math.random() * pickFrom.length)];
  var correctWord = String(pick[0]);
  var other = byWord && byWord[correctWord.toLowerCase()];
  var correctMean = pick[1] || (other && other.mean) || '';
  if (!correctMean) return null;

  var banned = {};
  banned[String(entry.w).toLowerCase()] = 1;
  syns.forEach(function (s) { banned[String(s[0]).toLowerCase()] = 1; });

  var opts = [{ text: correctWord, correct: true, mean: correctMean }];
  var used = {}; used[String(correctWord).toLowerCase()] = 1;

  function meaningOf(word) {
    var e = byWord && byWord[String(word).toLowerCase()];
    return e ? e.mean : '';
  }
  function fits(word, mean) {
    var k = String(word || '').toLowerCase();
    if (!k || used[k]) return false;
    if (banned[k]) return false;
    if (sameClusterAs(entry.w, word)) return false;   /* 같은 묶음 단어는 오답 보기로 쓰지 않아요 */
    if (!mean) return false;
    if (meaningClash(mean, correctMean)) return false;          /* 정답 뜻과 같으면 안 됨 */
    if (clashesWithEntry(mean, entry)) return false;            /* 원 단어 뜻(동의어 포함)과도 겹치면 안 됨 */
    for (var i = 1; i < opts.length; i++) {
      if (meaningClash(mean, opts[i].mean)) return false;       /* 보기끼리 뜻이 겹치지 않게 */
    }
    return true;
  }
  function push(word, mean) {
    opts.push({ text: word, correct: false, word: word, mean: mean });
    used[String(word).toLowerCase()] = 1;
  }

  /* 1순위: 반의어 */
  shuffle(entry.ant || []).forEach(function (s) {
    if (opts.length >= 4) return;
    var w = String((s && s[0]) || '');
    var mean = (byWord && byWord[w.toLowerCase()] && byWord[w.toLowerCase()].mean) || (s && s[1]) || '';
    if (fits(w, mean)) push(w, mean);
  });
  /* 2순위: 같은 품사의 다른 단어 */
  function takeWords(samePos) {
    if (opts.length >= 4) return;
    var cands = [];
    for (var i = 0; i < words.length && cands.length < 600; i++) {
      var w = words[i];
      if (!w || !w.w) continue;
      if (samePos && w.pos !== entry.pos) continue;
      var mean = w.mean || '';
      if (!fits(w.w, mean)) continue;
      cands.push({ text: w.w, mean: mean });
    }
    shuffle(cands).forEach(function (c) {
      if (opts.length >= 4) return;
      if (fits(c.text, c.mean)) push(c.text, c.mean);
    });
  }
  takeWords(true);
  if (opts.length < 4) takeWords(false);
  if (opts.length < 4) return null;
  return shuffle(opts).slice(0, 4);
}

/* 문제 한 개 만들기 */
function buildMeanQuestion(entry) {
  if (!entry) return null;
  var opts = buildMcOptions(entry, WORDS, BY_WORD, true);
  if (!opts || opts.length < 4) return null;
  return { kind: 'mean', key: String(entry.w).toLowerCase(), entry: entry, opts: opts };
}
function buildSynQuestion(entry) {
  if (!entry || !(entry.syn || []).length) return null;
  var opts = buildSynOptions(entry, WORDS, BY_WORD);
  if (!opts || opts.length < 4) return null;
  var correct = opts.filter(function (o) { return o.correct; })[0];
  return { kind: 'syn', key: String(entry.w).toLowerCase(), entry: entry, opts: opts, synWord: correct ? correct.text : '' };
}
function confGroupFor(word) {
  var k = String(word || '').toLowerCase();
  for (var i = 0; i < CONFUSABLES.length; i++) {
    var g = CONFUSABLES[i];
    for (var j = 0; j < g.words.length; j++) { if (String(g.words[j]).toLowerCase() === k) return g; }
  }
  return null;
}
/* 빈칸 쓰기(conf): 같은 묶음 단어를 보기로 내지 않고 직접 쓰게 해요.
 * opts는 보기별 뜻 표(해설)에 그대로 쓰고, 보기 4지선다는 conf4가 따로 만들어요. */
function buildConfQuestion(g, target) {
  if (!g) return null;
  var words = g.words.filter(function (w) { return !!BY_WORD[String(w).toLowerCase()]; });
  if (words.length < 2) return null;
  var t = target && words.filter(function (w) { return String(w).toLowerCase() === String(target).toLowerCase(); })[0];
  if (!t) t = words[Math.floor(Math.random() * words.length)];
  var d = (g.drill && g.drill[t]) || null;
  if (!d || !d.en) return null;
  var entry = BY_WORD[String(t).toLowerCase()];
  if (!entry) return null;
  var opts = shuffle(words).map(function (w) { return { text: w, correct: w === t, word: w, mean: (BY_WORD[String(w).toLowerCase()] || {}).mean || '' }; });
  return { kind: 'conf', key: String(t).toLowerCase(), entry: entry, group: g, target: t, sentence: d.en, ko: d.ko || '', opts: opts };
}

/* 빈칸 고르기(conf4): 같은 문장을 보기 4개로 내요.
 * 1) 정답  2) 같은 묶음의 다른 단어(진짜 헷갈리는 보기)  3) 다른 묶음 단어(같은 품사 먼저)로 채워요.
 * 정답의 동의어와 뜻이 겹치는 단어는 보기에서 빼요 — 정답이 둘처럼 보이는 버그를 막으려고요.
 * 4개를 못 채우면 3개까지만 내고, 2지선다는 만들지 않아요.
 */
function buildConf4Question(g, target) {
  if (!g) return null;
  var words = (g.words || []).filter(function (w) { return !!BY_WORD[String(w).toLowerCase()]; });
  if (words.length < 2) return null;
  var t = target && words.filter(function (w) { return String(w).toLowerCase() === String(target).toLowerCase(); })[0];
  if (!t) t = words[Math.floor(Math.random() * words.length)];
  var d = (g.drill && g.drill[t]) || null;
  if (!d || !d.en) return null;
  var entry = BY_WORD[String(t).toLowerCase()];
  if (!entry) return null;
  var tkey = String(t).toLowerCase();
  var opts = [{ text: t, correct: true, word: t, mean: entry.mean || '' }];
  var used = {}; used[tkey] = 1;
  var banned = {};                       /* 정답의 동의어는 뜻이 같아서 보기로 두면 정답이 둘 */
  (entry.syn || []).forEach(function (s) { if (s && s[0]) banned[String(s[0]).toLowerCase()] = 1; });
  function fits(w) {
    var k = String(w || '').toLowerCase();
    if (!k || used[k] || banned[k]) return false;
    var e2 = BY_WORD[k];
    if (!e2 || !e2.w) return false;
    if (clashesWithEntry(e2.mean, entry)) return false;   /* 뜻이 겹치는 보기는 정답이 둘처럼 보여요 */
    return true;
  }
  function push(w) {
    var e2 = BY_WORD[String(w).toLowerCase()];
    used[String(w).toLowerCase()] = 1;
    opts.push({ text: w, correct: false, word: w, mean: (e2 && e2.mean) || '' });
  }
  /* 1) 같은 묶음의 다른 단어 */
  shuffle(words.filter(function (w) { return String(w).toLowerCase() !== tkey; })).forEach(function (w) {
    if (opts.length >= 4) return;
    if (fits(w)) push(w);
  });
  /* 2) 다른 묶음 단어 — 같은 품사를 먼저 (품사가 다르면 너무 쉽게 걸러져요) */
  if (opts.length < 4) {
    var samePos = [], anyPos = [];
    CONFUSABLES.forEach(function (g2) {
      if (g2 === g) return;
      (g2.words || []).forEach(function (w) {
        var e2 = BY_WORD[String(w).toLowerCase()];
        if (!e2 || !e2.w) return;
        var k = String(w).toLowerCase();
        if (used[k] || banned[k]) return;
        if (clashesWithEntry(e2.mean, entry)) return;
        if (e2.pos === entry.pos) samePos.push(w); else anyPos.push(w);
      });
    });
    shuffle(samePos).concat(shuffle(anyPos)).forEach(function (w) {
      if (opts.length >= 4) return;
      if (fits(w)) push(w);
    });
  }
  if (opts.length < 3) return null;       /* 2지선다는 안 만들어요 */
  return { kind: 'conf4', key: tkey, entry: entry, group: g, target: t, sentence: d.en, ko: d.ko || '', opts: shuffle(opts) };
}

/* 문제 목록 만들기 (type: mean/write/spell/syn/conf/conf4/mix, count: 문항 수) */
var QUIZ_BUILDERS = {
  mean: function (w) { return buildMeanQuestion(w); },
  write: function (w) { return buildWriteQuestion(w); },
  spell: function (w) { return buildSpellQuestion(w); },
  syn: function (w) { return buildSynQuestion(w); },
  conf: function (w) { return buildConfQuestion(confGroupFor(w.w), w.w); },
  conf4: function (w) { return buildConf4Question(confGroupFor(w.w), w.w); }
};
function buildQuizQueue(type, count) {
  var out = [];
  var want = Math.max(1, count | 0);
  var pool = quizPool();
  var kinds = type === 'mix' ? ['mean', 'syn', 'conf4'] : [type];

  if (type === 'conf' || type === 'conf4' || type === 'mix') {
    /* 종합 믹스는 빠른 회상 위주로 고르기(conf4)를 섞고, 빈칸 쓰기는 따로 골랐을 때만 내요 */
    var confKind = type === 'mix' ? 'conf4' : type;
    var groups = shuffle(CONFUSABLES.slice());
    var confQueue = [];
    /* 난이도나 배경지식 28·기출 없는 단어 빼기를 골랐으면 그 범위 안의 단어만 문제로 내요 */
    var poolSet = null;
    if ((state.difficulty && state.difficulty !== 'all') || examOnly()) {
      poolSet = {};
      for (var pi = 0; pi < pool.length; pi++) poolSet[String(pool[pi].w).toLowerCase()] = 1;
    }
    groups.forEach(function (g) {
      var q;
      if (poolSet) {
        var targets = (g.words || []).filter(function (w) { return poolSet[String(w).toLowerCase()]; });
        if (!targets.length) return;
        var tgt = targets[Math.floor(Math.random() * targets.length)];
        q = confKind === 'conf4' ? buildConf4Question(g, tgt) : buildConfQuestion(g, tgt);
      } else {
        q = confKind === 'conf4' ? buildConf4Question(g) : buildConfQuestion(g);
      }
      if (q) confQueue.push(q);
    });
    if (type !== 'mix') return confQueue.slice(0, want);
    /* 믹스: 3개 중 1개꼴로 비슷한 단어 */
    var confShare = Math.ceil(want / 3);
    confQueue.slice(0, confShare).forEach(function (q) { out.push(q); });
    kinds = ['mean', 'syn'];
  }

  var need = want - out.length;
  var perKind = {};
  if (kinds.indexOf('mean') !== -1 && kinds.indexOf('syn') !== -1) {
    perKind.mean = Math.ceil(need / 2);
    perKind.syn = need - perKind.mean;
  } else {
    kinds.forEach(function (k) { perKind[k] = need; });
  }
  var shuffled = shuffle(pool);
  var made = {};
  kinds.forEach(function (k) { made[k] = []; });
  for (var i = 0; i < shuffled.length; i++) {
    var w = shuffled[i];
    for (var ki = 0; ki < kinds.length; ki++) {
      var k = kinds[ki];
      if (made[k].length >= perKind[k]) continue;
      if (made[k].length >= need) continue;
      var build = QUIZ_BUILDERS[k];
      var q = build ? build(w) : null;
      if (q) made[k].push(q);
    }
    var filled = 0;
    Object.keys(made).forEach(function (k) { filled += made[k].length; });
    if (filled >= need) break;
  }
  kinds.forEach(function (k) { out = out.concat(made[k]); });
  return shuffle(out).slice(0, want);
}

/* 뜻 적기 문제: 보기 없이 영단어만 주고 한국어 뜻을 입력받아요 */
function buildWriteQuestion(entry) {
  if (!entry || !entry.w || !entry.mean) return null;
  return { kind: 'write', key: String(entry.w).toLowerCase(), entry: entry };
}
/* 단어 적기 문제: 반대로 한국어 뜻(대표 뜻)과 품사만 보여 주고 영단어를 입력받아요 */
function buildSpellQuestion(entry) {
  if (!entry || !entry.w || !entry.mean) return null;
  return { kind: 'spell', key: String(entry.w).toLowerCase(), entry: entry, hintUsed: false };
}

/* ---------- '전체' 퀴즈: 문제를 그때그때 만들기 ----------
 * 동의어 전체는 6,000문제가 넘어요. 한 번에 다 만들면 휴대폰이 몇십 초 멈춰서
 * 지금 푸는 문제만 그때그때 만들어요. (진행 표시는 전체 개수로 보여 줘요) */
function quizAllPool(type) {
  var pool = shuffle(quizPool());
  if (type === 'syn') return pool.filter(function (w) { return (w.syn || []).length; });
  if (type === 'mean' || type === 'write' || type === 'spell') return pool.filter(function (w) { return !!(w && w.w && w.mean); });
  return pool;
}
function startAllQuiz(type) {
  var confKind = (type === 'conf' || type === 'conf4');
  var pool = confKind ? [] : quizAllPool(type);
  /* 믹스는 고르기 위주로 — 비슷한 단어는 conf4(보기 4개)로 섞어요 */
  var conf = (confKind || type === 'mix') ? buildQuizQueue(confKind ? type : 'conf4', CONFUSABLES.length) : [];
  var total = confKind ? conf.length : pool.length + conf.length;
  if (!total) { renderEmptySession(); return; }
  quiz = {
    type: type, count: QUIZ_ALL, queue: [], total: total,
    all: { pool: pool, conf: conf, kindFlip: 0 },
    idx: 0, correct: 0, wrong: [], answered: false
  };
  renderQuizCard();
}
/* '전체' 퀴즈의 다음 문제 하나 만들기 */
function buildQuizAllItem() {
  var a = quiz && quiz.all;
  if (!a) return null;
  if (quiz.type === 'conf' || quiz.type === 'conf4') return a.conf.length ? a.conf.shift() : null;
  if (quiz.type === 'mix' && a.conf.length && quiz.queue.length % 3 === 2) return a.conf.shift();
  var kind = quiz.type === 'mix' ? ((a.kindFlip++ % 2) ? 'syn' : 'mean') : quiz.type;
  var build = QUIZ_BUILDERS[kind];
  while (a.pool.length) {
    var q = build ? build(a.pool.shift()) : null;
    if (q) return q;
  }
  if (a.conf.length) return a.conf.shift();   /* 단어 풀이 먼저 떨어지면 남은 비슷한 단어 문제로 */
  if (quiz.requeueTail && quiz.requeueTail.length) return quiz.requeueTail.shift();   /* 틀린 단어는 한 바퀴 돌고 나서 */
  return null;
}
/* i번 문제 — '전체'는 아직 안 만든 문제를 그때 만듬 */
function quizItem(i) {
  if (!quiz) return null;
  if (i < quiz.queue.length) return quiz.queue[i] || null;
  if (!quiz.all) return null;
  while (quiz.queue.length <= i) {
    var q = buildQuizAllItem();
    if (!q) break;
    quiz.queue.push(q);
  }
  return quiz.queue[i] || null;
}
/* 진행 표시에 쓰는 전체 문제 수 */
function quizTotal() {
  if (!quiz) return 0;
  if (!quiz.all) return quiz.queue.length;
  return Math.max(quiz.total || 0, quiz.queue.length);
}

function startQuiz(type, count, retryItems) {
  /* 손쉬운 사용이 켜져 있으면 타이핑 문제는 보기 고르기로 바꿔요. */
  if (isTqTouch()) {
    if (type === 'write' || type === 'spell') type = 'mean';
    else if (type === 'conf') type = 'conf4';
  }
  var queue = [];
  if (retryItems && retryItems.length) {
    retryItems.forEach(function (it) {
      /* 다시 풀기도 고른 범위 안의 단어만 (퀴즈 친 뒤 난이도를 바꿨을 수 있어요) */
      if (!inRangeKey(it.key)) return;
      var entry = BY_WORD[it.key];
      if (!entry) return;
      var wantKind = it.kind;
      if (isTqTouch()) {
        if (wantKind === 'write' || wantKind === 'spell') wantKind = 'mean';
        else if (wantKind === 'conf') wantKind = 'conf4';
      }
      var q = wantKind === 'syn' ? buildSynQuestion(entry)
        : wantKind === 'conf' ? buildConfQuestion(confGroupFor(it.key), entry.w)
          : wantKind === 'conf4' ? buildConf4Question(confGroupFor(it.key), entry.w)
            : wantKind === 'spell' ? buildSpellQuestion(entry)
              : wantKind === 'write' ? buildWriteQuestion(entry)
                : buildMeanQuestion(entry);
      if (q) queue.push(q);
    });
  } else if (count === QUIZ_ALL) {
    startAllQuiz(type);
    return;
  } else {
    queue = buildQuizQueue(type, count);
  }
  if (!queue.length) {
    renderEmptySession();
    return;
  }
  quiz = { type: type, count: count, queue: queue, idx: 0, correct: 0, wrong: [], answered: false };
  renderQuizCard();
}

function renderQuizCard() {
  if (!quiz) { renderHome(); return; }
  var q = quizItem(quiz.idx);
  if (!q) { finishQuiz(); return; }
  UI.screen = 'quiz'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(renderHome);
  noteNav('quiz');
  document.body.classList.add('cardview');
  setDday();
  var e = q.entry;
  /* 직접 적는 유형: 뜻 적기(한국어) · 빈칸 쓰기(영단어) · 단어 적기(영단어) */
  var writing = q.kind === 'write';
  var typing = (q.kind === 'write' || q.kind === 'spell' || q.kind === 'conf');
  var blankKind = (q.kind === 'conf' || q.kind === 'conf4' || q.kind === 'blank');
  var html = topbarHtml(quiz.idx, quizTotal(), 'quiz-quit');
  html += '<section class="card">';
  var qk = (quiz && quiz.type === 'blank') ? '대화 빈칸' : quizKindLabel(q.kind);
  html += '<div class="study-head"><span class="kind blue">퀴즈 · ' + qk + '</span></div>';
  if (q.isRequeue) html += retryBannerHtml(e, retryWrongN(q), retryStreak(q));
  var idiomQ = !!(e && e.exA);
  if (!idiomQ) html += starToggleHtml(q.key);
  if (blankKind) {
    var sent = esc(q.sentence).replace(/_{2,}/g, '<b class="blank">______</b>');
    html += '<p class="quiz-sent">' + sent + '</p>';
    /* 문장 한국어 해석(q.ko)은 풀기 전에 보여 주지 않아요 — 해석이 곧 정답이 돼요.
     * 채점한 뒤 quizExplain에서 정답·보기 뜻과 함께 보여 줘요. */
    if (q.kind === 'conf') html += '<p class="prompt">빈칸에 알맞은 단어를 <b>직접 써요.</b> 보기는 없어요.</p>';
  } else if (q.kind === 'spell') {
    /* 영단어는 숨기고 한국어 뜻(대표 뜻)과 품사만 보여 줘요 */
    html += '<p class="quiz-ko">' + esc(e.mean) + '</p>';
    html += '<p class="pos center">' + esc(e.pos) + '</p>';
    html += '<p class="prompt">이 뜻의 <b>영단어</b>를 써 봐요.<br>막히면 첫 글자 힌트를 봐요.</p>';
    html += '<div id="letter-hint"></div>';
    if (!idiomQ) html += '<button class="btn-quiet" type="button" id="quiz-hint">🔤 첫 글자 보기</button>';
  } else {
    html += '<div class="word-row"><span class="word">' + esc(e.w) + '</span>' + speakBtn(e.w) + '</div>';
    html += '<p class="pos center">' + esc(e.pos) + '</p>';
  }
  /* 💡 암기팁만 보기 — '/' 또는 8. 정답·보기·평가 버튼은 함께 나오지 않아요. */
  html += tipToggleBtnHtml();
  html += tipBoxHtml('quiz-tip-box');
  html += '<div class="row-mini">' + undoBtnHtml('quiz-undo', !!(quiz.undoStack && quiz.undoStack.length)) + '</div>';
  if (typing) {
    if (writing) {
      html += '<p class="prompt">뜻을 한국말로 적어 봐요. <b>핵심 뜻만 적어도 맞아요.</b></p>';
      html += '<input type="text" id="answer" placeholder="뜻을 써 보세요" autocomplete="one-time-code" name="quiz_answer" data-lpignore="true" data-1p-ignore="true" data-form-type="other" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done">';
    } else if (q.kind === 'spell') {
      html += '<input type="text" id="answer" class="ans-en" placeholder="영단어를 써 보세요" autocomplete="one-time-code" name="quiz_answer" data-lpignore="true" data-1p-ignore="true" data-form-type="other" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done">';
    } else {
      html += '<input type="text" id="answer" class="ans-en" placeholder="빈칸에 들어갈 단어" autocomplete="one-time-code" name="quiz_answer" data-lpignore="true" data-1p-ignore="true" data-form-type="other" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done">';
    }
    html += '<div class="row"><button class="cta" type="button" id="quiz-check" style="min-height:52px;font-size:16px">답 확인</button>'
      + '<button class="btn-secondary" type="button" id="quiz-dontknow" style="flex:0 0 34%">몰라요</button></div>';
    if (!idiomQ) html += '<button class="btn-exclude" type="button" id="quiz-known">🚫 완전 외움 · 제외 <span class="hk"><kbd>9</kbd></span></button>';
    html += '<p class="kbd-hint"><kbd>Enter</kbd> 답 확인 · <kbd>.</kbd> 몰라요 · <kbd>9</kbd> 완전 외움 · <kbd>0</kbd> 안 외움 담기 · <kbd>/</kbd> 암기팁 · <kbd>Space</kbd> 다음</p>';
  } else {
    html += '<p class="prompt">' + (q.kind === 'syn'
      ? '밑줄 친 단어와 <b>뜻이 가장 가까운</b> 단어를 골라요.'
      : (q.kind === 'conf4'
        ? '빈칸에 알맞은 단어를 <b>4개 중에서</b> 골라요. 모르면 <b>모르겠어요</b>를 눌러요.'
        : (q.kind === 'blank'
          ? '빈칸에 알맞은 표현을 골라요. 모르면 <b>모르겠어요</b>를 눌러요.'
          : '이 단어의 뜻을 골라요. 모르면 <b>모르겠어요</b>를 눌러요.'))) + '</p>';
  }
  /* 보기가 있는 유형(뜻 고르기·동의어·빈칸 고르기·대화 빈칸) */
  if (!typing) {
    html += '<div class="opts">';
    q.opts.forEach(function (o, i) {
      html += '<button class="opt" type="button" data-i="' + i + '"><span class="num">' + (i + 1) + '</span><span class="t">' + esc(o.text) + '</span></button>';
    });
    html += '</div>';
    html += '<div class="row"><button class="btn-quiet" type="button" id="quiz-unknown">모르겠어요</button></div>';
    if (!idiomQ) html += '<button class="btn-exclude" type="button" id="quiz-known">🚫 완전 외움 · 제외 <span class="hk"><kbd>9</kbd></span></button>';
    html += '<p class="kbd-hint"><kbd>1</kbd>–<kbd>' + q.opts.length + '</kbd> 보기 · <kbd>.</kbd> 모르겠어요 · <kbd>9</kbd> 완전 외움 · <kbd>0</kbd> 안 외움 담기 · <kbd>/</kbd> 암기팁 · <kbd>Space</kbd> 다음</p>';
  }
  html += '<div id="fb"></div>';
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  var qTip = el('tip-toggle');
  if (qTip) qTip.addEventListener('click', function () { toggleAssocOnly('quiz-tip-box', e); });
  var qUndo = el('quiz-undo');
  if (qUndo) qUndo.addEventListener('click', quizUndo);
  el('app').querySelector('[data-act="quiz-quit"]').addEventListener('click', finishQuiz);
  if (typing) {
    var wInput = el('answer');
    /* 빈칸 쓰기는 문장을 먼저 읽어야 해서 키보드를 자동으로 띄우지 않아요 */
    if (wInput && q.kind !== 'conf') wInput.focus();
    var hintBtn = el('quiz-hint');
    if (hintBtn) hintBtn.addEventListener('click', function () {
      q.hintUsed = true;
      var box = el('letter-hint');
      if (box) box.innerHTML = spellHintHtml(e.w);
      /* 힌트를 한 번 보면 버튼은 숨겨요 (자리만 차지하지 않게) */
      hintBtn.style.display = 'none';
      var wIn = el('answer');
      if (wIn) wIn.focus();
    });
    el('quiz-check').addEventListener('click', function () { quizSubmitTyped(false); });
    el('quiz-dontknow').addEventListener('click', function () { quizSubmitTyped(true); });
    var kb1 = el('quiz-known');
    if (kb1) kb1.addEventListener('click', quizSkipKnown);
  } else {
    el('app').querySelectorAll('.opt').forEach(function (b) {
      b.addEventListener('click', function () { quizAnswer(parseInt(b.getAttribute('data-i'), 10)); });
    });
    el('app').querySelector('#quiz-unknown').addEventListener('click', quizUnknown);
    var kb2 = el('quiz-known');
    if (kb2) kb2.addEventListener('click', quizSkipKnown);
  }
}

/* 정답 확인 뒤 해설 */
function groupDiffOf(g, w) {
  if (!g || !g.diff) return '';
  var k = String(w || '').toLowerCase();
  var keys = Object.keys(g.diff);
  for (var i = 0; i < keys.length; i++) { if (keys[i].toLowerCase() === k) return g.diff[keys[i]]; }
  return '';
}
function quizExplain(q, picked, typed) {
  var e = q.entry;
  var body = '';
  if (q.kind === 'syn') {
    var others = (e.syn || []).filter(function (s) { return s && s[0]; });
    var ants = (e.ant || []).filter(function (s) { return s && s[0]; });
    body += '<div class="info">';
    body += infoRow('동의어', others.map(function (s) { return esc(s[0]) + (s[1] ? ' · ' + esc(s[1]) : ''); }).join('<br>'));
    if (ants.length) body += infoRow('반의어', ants.map(function (s) { return esc(s[0]) + (s[1] ? ' · ' + esc(s[1]) : ''); }).join('<br>'));
    body += '</div>';
  }
  /* 비슷한 단어(빈칸 쓰기·빈칸 고르기): 정답만이 아니라 보기마다 뜻을 한 표에 모아 보여 줘요 —
   * 헷갈리는 두 단어의 차이를 그 자리에서 비교할 수 있게. 맞혔든, 틀렸든,
   * 모르겠어요를 눌렀든 같은 표 + 문장 해석이 나와요. */
  if ((q.kind === 'conf' || q.kind === 'conf4') && q.group) {
    var gd = q.group.diff || {};
    var meanFor = function (w, fallback) {
      return gd[w] || fallback || ((BY_WORD[String(w).toLowerCase()] || {}).mean) || '';
    };
    var mineWord = picked ? String(picked.text || '') : String(typed || '');
    var isMine = function (w) {
      return !!mineWord && String(w).toLowerCase() === mineWord.toLowerCase() && mineWord.toLowerCase() !== String(q.target).toLowerCase();
    };
    var confRows = '<div class="r"><span class="mk2 ok">✓</span><span><b class="qen">' + esc(q.target)
      + '</b> · ' + esc(meanFor(q.target, e.mean)) + '</span></div>';
    (q.opts || []).forEach(function (o) {
      if (String(o.text).toLowerCase() === String(q.target).toLowerCase()) return;
      var mine = isMine(o.text);
      confRows += '<div class="r' + (mine ? ' mine' : '') + '"><span class="mk2' + (mine ? ' no' : '') + '">'
        + (mine ? '✕' : '·') + '</span><span><b class="qen">' + esc(o.text) + '</b> · '
        + esc(meanFor(o.text, o.mean)) + '</span></div>';
    });
    body += '<div class="fb-explain srcmap"><p class="srcmap-k">보기별 뜻</p>' + confRows + '</div>';
    /* 묶음에 없는 단어를 적었으면 그것도 따로 보여 줘요 (표에 이미 있는 단어는 또 쓰지 않아요) */
    var inOpts = false;
    (q.opts || []).forEach(function (o) { if (String(o.text).toLowerCase() === mineWord.toLowerCase()) inOpts = true; });
    if (mineWord && !inOpts) {
      body += '<div class="fb-explain"><div class="r"><span class="mk2 no">✕</span><span>'
        + (q.kind === 'conf4' ? '고른 보기 ‘' + esc(mineWord) + '’' : '내가 적은 답 · ' + esc(mineWord))
        + '</span></div></div>';
    }
    /* 문장 해석은 채점 뒤에만 — 정답 자리를 채운 문장과 한국어 해석을 같이 보여 줘요 */
    if (q.ko) {
      body += '<p class="note conf-ko">'
        + esc(q.sentence).replace(/_{2,}/g, '<b>' + esc(q.target) + '</b>')
        + '<br>' + esc(q.ko) + '</p>';
    }
  } else if (typed && String(typed).trim()) {
    /* 뜻 적기·단어 적기: 내가 적은 답 */
    body += '<div class="fb-explain"><div class="r"><span class="mk2 no">✕</span><span>내가 적은 답 · ' + esc(typed) + '</span></div></div>';
  }
  if (picked && !picked.correct && !((q.kind === 'conf' || q.kind === 'conf4') && q.group)) {
    body += '<div class="fb-explain"><div class="r"><span class="mk2 no">✕</span><span>고른 보기 ‘' + esc(picked.text) + '’'
      + josa(picked.text, '은', '는') + ' ' + esc(picked.mean || '다른 단어') + (/다$/.test(picked.mean || '') ? '' : '예요') + '.</span></div></div>';
  }
  body += detailsHtml(e, { otherRows: '' });
  if (q.kind === 'spell' && q.hintUsed) body += '<p class="note">첫 글자 힌트를 보고 풀었어요. 채점에는 영향이 없어요.</p>';
  return body;
}

/* 빠른 퀴즈 정답의 SRS 반영 (오답만 벌점인 비대칭 완화).
 * 설계: 직접 쓰기(회상) 정답은 본세션 카드와 같은 증거라 recordSuccess로 온전히 반영해요.
 * 4지선다 정답은 찍기 가능성이 있어 단계·성공일 수는 올리지 않고, 이미 잡힌 복습 due만
 * 내일 아침 이후로 가볍게 연장해요(진도가 없는 새 단어는 새 단어 풀에 그대로 둬요).
 * ✅ 아는 단어·완벽 단어는 건드리지 않습니다. */
function recordQuizSuccess(key, now, strong) {
  key = String(key || '').toLowerCase();
  if (!BY_WORD[key] || isKnown(key) || isPerfect(key)) return;
  if (strong) { recordSuccess(key, now); saveState(state); return; }
  var p = state.prog[key];
  if (!p) return;
  p.lastDay = todayStr();
  p.updatedAt = now.toISOString();
  var floor = successDue(now, Math.min(p.step || 0, 1));
  if (!p.due || p.due < floor) p.due = floor;
  saveState(state);
}
function buildQuizQuestionFor(kind, key) {
  var entry = BY_WORD[key];
  if (!entry) return null;
  if (isTqTouch()) {
    if (kind === 'write' || kind === 'spell') kind = 'mean';
    else if (kind === 'conf') kind = 'conf4';
  }
  return kind === 'syn' ? buildSynQuestion(entry)
    : kind === 'conf' ? buildConfQuestion(confGroupFor(key), entry.w)
      : kind === 'conf4' ? buildConf4Question(confGroupFor(key), entry.w)
        : kind === 'spell' ? buildSpellQuestion(entry)
          : kind === 'write' ? buildWriteQuestion(entry)
            : buildMeanQuestion(entry);
}
/* 퀴즈 틀린 단어 재출제: 맞힐 때까지, 나머지 문제를 한 바퀴 돌고 나서 새 보기로 다시 나와요 */
function quizRequeue(q, confirm) {
  if (!quiz || !q) return;
  var rq = buildQuizQuestionFor(q.kind, q.key);
  if (!rq) return;
  rq.isRequeue = (q.isRequeue || 0) + 1;
  rq.wrongN = confirm ? retryWrongN(q) : retryWrongN(q) + 1;
  rq.retryStreak = confirm ? 1 : 0;
  if (quiz.all) {
    /* '전체' 퀴즈는 아직 안 만든 문제가 뒤에 있어, 재출제는 꼬리 큐에 넣어 전부 돌고 나서 내요 */
    if (!quiz.requeueTail) quiz.requeueTail = [];
    quiz.requeueTail.push(rq);
    quiz.total = (quiz.total || quiz.queue.length) + 1;
  } else requeueIn(quiz.queue, quiz.idx, rq);
}
function quizMarkWrong(q, now) {
  if (!quiz.wrong.some(function (x) { return x.key === q.key; })) quiz.wrong.push({ kind: q.kind, key: q.key });
  if (!q.isRequeue) recordFail(q.key, now);
  saveState(state);
  quizRequeue(q);
}
function quizAnswer(i) {
  if (!quiz || UI.answered) return;
  var q = quizItem(quiz.idx);
  if (!q) return;
  var picked = q.opts[i];
  if (!picked) return;
  quizPushUndo();
  UI.answered = true;
  var ok = !!picked.correct;
  var now = new Date();
  var quizConfirm = ok && q.isRequeue && retryStreak(q) < 1;
  if (ok) {
    quiz.correct++;
    if (quizConfirm) quizRequeue(q, true);   /* 한 번 더 맞혀야 완료 — SRS 기록은 그때 */
    else recordQuizSuccess(q.key, now, false);
  }
  else quizMarkWrong(q, now);
  el('app').querySelectorAll('.opt').forEach(function (b, bi) {
    b.disabled = true;
    var o = q.opts[bi];
    if (o && o.correct) b.classList.add('correct');
    else if (bi === i) b.classList.add('wrong');
    else b.classList.add('dim');
  });
  var answerHtml = q.kind === 'mean' ? sensesHtml(q.entry) : (answerWordHtml(q.entry.w) + sensesHtml(q.entry));
  var fb = el('fb');
  fb.innerHTML = feedbackPanel(ok, ok ? '맞았어요' : '틀렸어요', answerHtml,
    quizExplain(q, picked) + (ok ? exampleBlockHtml(q.entry) : '') + (quizConfirm ? retryNoteHtml() : '')
    + (ok && quiz.preLabel === '✅ 아는 단어 4지선다' ? '<button class="btn-secondary" type="button" id="quiz-perfect" style="margin-top:12px;position:relative;z-index:5;">✨ 완벽으로 빼기 <kbd>`</kbd></button>' : ''));
  var pb = el('quiz-perfect');
  if (pb) pb.addEventListener('pointerup', function () { markPerfect(q.key); toast('✨ 완벽으로 뺐어요'); quizNext(); });
  revealFeedback();
  quizDisableControls();
  showActionBar('다음 →', quizNext);
}

function quizUnknown() {
  if (!quiz || UI.answered) return;
  var q = quizItem(quiz.idx);
  if (!q) return;
  quizPushUndo();
  UI.answered = true;
  quizMarkWrong(q, new Date());
  el('app').querySelectorAll('.opt').forEach(function (b, bi) {
    b.disabled = true;
    if (q.opts[bi] && q.opts[bi].correct) b.classList.add('correct');
    else b.classList.add('dim');
  });
  var answerHtml = q.kind === 'mean' ? sensesHtml(q.entry) : (answerWordHtml(q.entry.w) + sensesHtml(q.entry));
  var fb = el('fb');
  fb.innerHTML = feedbackPanel(false, '괜찮아요', answerHtml, quizExplain(q, null));
  revealFeedback();
  quizDisableControls();
  showActionBar('다음 →', quizNext);
}

function quizDisableControls() {
  ['quiz-unknown', 'quiz-known', 'quiz-check', 'quiz-dontknow'].forEach(function (id) {
    var b = el(id); if (b) b.disabled = true;
  });
  var input = el('answer'); if (input) input.disabled = true;
}

/* ---------- 직접 적기 채점: 뜻 적기(한국어) · 빈칸 쓰기·단어 적기(영단어) ---------- */
/* 영어 답 정리: 소문자 · 앞뒤 공백 · 연속 공백 1칸 · 끄트머리 마침표·따옴표 */
function normEn(s) {
  return String(s == null ? '' : s).toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.,!?;:'"\(\)]+|[.,!?;:'"\(\)]+$/g, '')
    .trim();
}
/* 아포스트로피·하이픈·띄어쓰기를 무시한 모양 (Alzheimer's disease ↔ alzheimersdisease) */
function looseEn(s) { return normEn(s).replace(/[^0-9a-z]/g, ''); }
function spellMatch(typed, target) {
  var a = normEn(typed), b = normEn(target);
  if (!a || !b) return false;
  if (a === b) return true;
  return looseEn(a) === looseEn(b);
}
function isTypedKind(kind) { return kind === 'write' || kind === 'spell' || kind === 'conf'; }
function gradeTyped(q, typed) {
  if (!q) return false;
  if (q.kind === 'write') return checkAnswer(typed, q.entry);   /* 기존 관대한 한국어 채점 */
  if (q.kind === 'spell') return spellMatch(typed, q.entry && q.entry.w);
  if (q.kind === 'conf') return spellMatch(typed, q.target);
  return false;
}
/* 첫 글자 힌트: 글자마다 자리를 보이고 첫 글자만 열어 줘요 (띄어쓴 단어는 낱말마다 첫 글자) */
function spellHintHtml(word) {
  var w = String(word == null ? '' : word);
  var parts = [];
  var prevGap = true;
  for (var i = 0; i < w.length; i++) {
    var c = w.charAt(i);
    if (/\s/.test(c)) { parts.push('<span class="lh-gap"></span>'); prevGap = true; continue; }
    if (prevGap) { parts.push('<span class="lh-c">' + esc(c) + '</span>'); prevGap = false; }
    else if (c === "'") parts.push('<span class="lh-c">’</span>');
    else parts.push('<span class="lh-b"></span>');
  }
  var letters = w.replace(/[^A-Za-z]/g, '').length;
  return '<p class="letter-hint">' + parts.join('')
    + '<span class="lh-n">' + letters + '글자</span></p>';
}
function quizSubmitTyped(dontKnow) {
  if (!quiz || UI.answered) return;
  var q = quizItem(quiz.idx);
  if (!q || !isTypedKind(q.kind)) return;
  var entry = q.entry;
  var input = el('answer');
  var typed = dontKnow ? '' : (input ? input.value.trim() : '');
  /* 입력창에 '.'만 치고 Enter를 누른 경우도 '몰라요'로 처리 (모바일 키보드) */
  if (!dontKnow && typed === '.') { dontKnow = true; typed = ''; }
  if (!dontKnow && !typed) {
    toast(q.kind === 'write' ? '뜻을 적어 보거나 몰라요를 눌러요' : '답을 적어 보거나 몰라요를 눌러요');
    if (input) input.focus();
    return;
  }
  var ok = !dontKnow && gradeTyped(q, typed);
  quizPushUndo();
  var now = new Date();
  UI.answered = true;
  var quizConfirmT = ok && q.isRequeue && retryStreak(q) < 1;
  if (ok) {
    quiz.correct++;
    if (quizConfirmT) quizRequeue(q, true);
    else if (q.isRequeue) { recordRetrySuccess(q.key, now); saveState(state); }
    else recordQuizSuccess(q.key, now, true);
  } else quizMarkWrong(q, now);
  var body = quizExplain(q, null, ok ? '' : typed);
  var answerHtml = q.kind === 'write' ? sensesHtml(entry) : (answerWordHtml(entry.w) + sensesHtml(entry));
  el('fb').innerHTML = feedbackPanel(ok, ok ? '맞았어요' : (dontKnow ? '괜찮아요' : '틀렸어요'), answerHtml,
    body + (ok ? exampleBlockHtml(entry) : '') + (quizConfirmT ? retryNoteHtml() : ''));
  revealFeedback();
  quizDisableControls();
  showActionBar('다음 →', quizNext);
}

function quizSkipKnown() {
  if (!quiz) return;
  var q = quizItem(quiz.idx);
  if (!q) return;
  if (!UI.answered) quizPushUndo();
  if (q.entry && q.entry.exA) return;   /* 회화 표현은 '완전 외움' 대상이 아니에요 */
  excludeWithUndo(q.key, q.entry);
  quiz.knownCount = (quiz.knownCount || 0) + 1;
  UI.answered = true;
  quizNext();
}

function quizNext() {
  if (!quiz) return;
  quiz.idx++;
  renderQuizCard();
}

function finishQuiz() {
  if (!quiz) { renderHome(); return; }
  clearActionBar();
  var total = quizTotal();
  var tried = Math.min(quiz.idx + (UI.answered ? 1 : 0), total);
  /* 한 문제도 안 풀었으면 결과 화면 없이 홈으로 */
  if (!tried) { quiz = null; renderHome(); return; }
  var wrong = quiz.wrong.slice();
  UI.screen = 'quizResult'; UI.answered = false; UI.nextFn = null;
  setBack(renderHome);
  noteNav('quizResult');
  setDday();
  var html = '<section class="card">';
  var qlabel = quiz.preLabel || QUIZ_TYPE_LABEL[quiz.type] || '퀴즈';
  html += '<p class="card-k">퀴즈 결과 · ' + qlabel + '</p>';
  html += '<p class="result-num">' + quiz.correct + '<small>/ ' + tried + ' 맞았어요</small></p>';
  html += '<div class="result-row"><span>푼 문제</span><b>' + tried + '개</b></div>';
  html += '<div class="result-row"><span>틀린 문제</span><b' + (wrong.length ? ' class="red"' : '') + '>' + wrong.length + '개</b></div>';
  html += '<p class="muted">' + (wrong.length ? '틀린 단어는 맞힐 때까지 이 세션에서 다시 나왔고, 복습 목록과 틀린 단어에도 쌓여요.' : '전부 맞았어요. 이 정도면 실전에서도 괜찮아요.') + '</p>';
  html += '</section>';
  if (wrong.length) {
    html += '<section class="card">';
    html += '<p class="card-k">틀린 단어 <span class="cnt">' + wrong.length + '개</span></p>';
    html += '<div class="wlist">';
    wrong.forEach(function (it) {
      var e = entryByKey(it.key);
      if (!e) return;
      html += '<div class="wrow"><div class="wrow-top"><span class="ww">' + esc(e.w) + '</span>'
        + '<span class="badge">' + quizKindLabel(it.kind) + '</span></div>'
        + '<div class="wm">' + esc(e.mean) + '</div></div>';
    });
    html += '</div>';
    html += '<button class="cta" type="button" data-act="quiz-retry">틀린 단어 ' + wrong.length + '개 바로 다시 풀기</button>';
    html += '</section>';
  }
  html += '<section class="card">';
  html += '<button class="' + (wrong.length ? 'btn-secondary' : 'cta') + '" type="button" data-act="quiz-again">'
    + (quiz.preMode ? '방금 단어로 한 번 더 (' + qlabel + ' ' + fmt(total) + '문제)' : '새 퀴즈 다시 풀기 (' + QUIZ_TYPE_LABEL[quiz.type] + ' ' + fmt(total) + '문제)') + '</button>';
  html += '<button class="btn-secondary" type="button" data-act="quiz-review">복습 목록 보기</button>';
  html += '<button class="btn-quiet" type="button" data-act="home">홈으로</button>';
  html += '</section>';
  el('app').innerHTML = html;
  var retryBtn = el('app').querySelector('[data-act="quiz-retry"]');
  if (retryBtn) retryBtn.addEventListener('click', function () {
    if (quiz && quiz.preMode) {
      var es = wrong.map(function (it) { return entryByKey(it.key); }).filter(Boolean);
      var m = quiz.type === 'mixw' ? 'mix' : quiz.type;
      startPreTest(m, es, quiz.preLabel);
      return;
    }
    startQuiz(quiz.type, quiz.count, wrong);
  });
  el('app').querySelector('[data-act="quiz-again"]').addEventListener('click', function () {
    /* ★ 보관함에서 시작한 퀴즈는 다시 풀어도 보관함 단어에서만 내요 */
    if (quiz && quiz.preMode) {
      var m = quiz.type === 'mixw' ? 'mix' : quiz.type;
      startPreTest(m, quiz.preEntries || [], quiz.preLabel);
      return;
    }
    if (quiz && quiz.starMode) startStarQuiz(quiz.type);
    else startQuiz(quiz.type, quiz.count);
  });
  var revBtn = el('app').querySelector('[data-act="quiz-review"]');
  if (revBtn) revBtn.addEventListener('click', renderReviewList);
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
}

/* ---------- 학습 세션 ---------- */
/* 1번 뜻을 통과했는데 2번 뜻은 아직 안 외운 단어인가요? */
function sense2Pending(entry, p) {
  return !!(entry && entry.ms && entry.ms.length && p && (p.succ || 0) >= 1 && !p.sense2);
}
/* 카드 종류: 지금 이 단어의 상태에 맞춰 고름 */
function cardKindFor(entry, p, dleft) {
  /* 두 번째 뜻: 첫 뜻을 1번 이상 맞혔고, 두 번째 뜻이 있고, 아직 안 배웠으면 별도 카드로 */
  if (sense2Pending(entry, p)) return 'sense2';
  /* 시험 3일 전이거나 외운 단어는 객관식으로 (실전 연습) */
  if (dleft <= 3 || isMastered(p)) return 'mc';
  if ((p.succ || 0) >= 2 && (entry.syn || entry.ant || []).length) return 'discrim';
  return 'recall';
}
/* 목록에서 바로 풀 때: 아직 2번 뜻이 남았으면 그것부터, 외운 단어만 객관식, 나머지는 직접 쓰기 */
function cardKindShort(entry, p) {
  if (sense2Pending(entry, p)) return 'sense2';
  return isMastered(p) ? 'mc' : 'recall';
}

function buildSessionCards(opts) {
  opts = opts || {};
  var now = new Date();
  var nowMs = now.getTime();
  var dleft = daysUntilExam(now);
  var cards = [];
  /* '새 단어만': 복습 카드는 하나도 섞지 않아요 (오늘 복습이 밀려 있어도 새 단어만) */
  var keys = opts.newOnly ? []
    : (opts.keys ? opts.keys.slice()
      : (opts.leechesOnly ? wrongList(LEECH_FAILS) : demoteRecentKeys(dueReviews(nowMs))));
  /* 고른 범위(난이도·배경지식 28) 안의 단어만 냅니다.
   * 목록(복습·틀린 단어·★보관함·진단 다시 풀기)에서 받아온 키도 여기서 걸러요.
   * (예전에는 목록으로 받은 키는 안 걸러서, 난이도를 바꿔도 범위 밖 단어가 나왔어요.) */
  if (!opts.keepKeys) keys = keys.filter(inRangeKey);
  /* 복습 카드와 새 단어 카드를 따로 모아 두었다가, '새 단어부터'일 때만 순서를 바꿔요 */
  var reviewCards = [];
  keys.forEach(function (k) {
    var entry = BY_WORD[k];
    if (!entry || isKnown(k)) return;
    var p = state.prog[k] || {};
    var kind;
    if (opts.retry) {
      /* 2번 뜻을 못 맞혀 다시 푸는 거면 또 2번 뜻을 물어요 (1번 뜻으로 되돌아가지 않게) */
      kind = (p.sense2Need && sense2Pending(entry, p)) ? 'sense2' : 'recall';
    } else {
      kind = (opts.keys && !opts.fullKinds) ? cardKindShort(entry, p) : cardKindFor(entry, p, dleft);
    }
    reviewCards.push({ word: entry, kind: kind, isRetry: !!opts.retry });
  });
  var freshCards = [];
  if (!opts.reviewOnly && !opts.keys) {
    var pool = poolStats(state.difficulty);
    /* '다음 세트 계속하기'는 하루 목표·복습 예상 상한과 상관없이 새 단어를 한 세트만큼 더 뽑아요.
     * (상한에 걸리면 세트가 1~2문제로 끝나 버려서요. 그 난이도에 남은 새 단어가 적으면 그만큼만) */
    var cap = opts.nextSet
      ? Math.min(state.newPerDay, pool.left)
      : Math.min(cappedNewCount(state, (typeof opts.newCount === 'number' ? opts.newCount : state.newPerDay)), pool.left);
    var fresh = pickNewWords(WORDS, state, todayStr(), cap, GROUPS, state.difficulty, state.order);
    fresh.forEach(function (entry) {
      freshCards.push({ word: entry, kind: 'recall', isNew: true });
    });
    /* 진단에서 '아는 단어' 중 아직 확인 안 한 단어: 고른 난이도 안에서 확인 카드.
     * '새 단어부터'에서도 새 단어 바로 뒤(복습 앞)에 넣어요.
     * '새 단어만'은 새 단어만 보는 거라 확인 카드도 넣지 않아요. */
    if (!opts.newOnly) {
      var confirm = [];
      Object.keys(state.diag).forEach(function (k) {
        if (state.diag[k] === 'known' && !state.prog[k] && !isKnown(k) && !isStarred(k) && !isUnknownBoxed(k) && BY_WORD[k]
          && tierMatch(BY_WORD[k], state.difficulty)
          && (!examOnly() || hasExamTag(BY_WORD[k]))) confirm.push(BY_WORD[k]);
      });
      shuffle(confirm).slice(0, 5).forEach(function (entry) {
        freshCards.push({ word: entry, kind: 'recall', isNew: true });
      });
    }
  }
  /* 기본은 복습 먼저, '새 단어부터'는 새 단어(확인 카드 포함) 먼저 */
  cards = opts.newFirst ? freshCards.concat(reviewCards) : reviewCards.concat(freshCards);
  /* 홈에서 고른 답하는 방식을 마지막에 입혀요 ('다음 세트'·목록에서 시작해도 같은 방식을 따라요) */
  cards = applyAnswerMode(cards, opts);
  return cards;
}

/* 홈에서 고른 답하는 방식을 카드에 입혀요.
 * - mc: 직접 쓰기 카드를 4지선다로 바꾸고, '두 번째 뜻' 카드도 그 뜻을 정답으로 하는 4지선다로 내요
 * - mix: 4지선다와 직접 쓰기를 번갈아 넣어요
 * 채점·해설은 그대로: 고른 뒤에만 보기별 원래 단어를 보여 주고, 맞혀도 '조금 애매했어요'로 되돌릴 수 있어요.
 */
function applyAnswerMode(cards, opts) {
  opts = opts || {};
  var mode = opts.answerMode || answerMode();
  if (mode === 'write') return cards;
  var n = 0;
  cards.forEach(function (c) {
    var isSense = c.kind === 'sense2';
    if (!isSense && (c.kind === 'mc' || c.kind === 'discrim')) { n++; return; }
    var wantMc = (mode === 'mc') || (n % 2 === 0);
    n++;
    if (!wantMc) return;
    if (isSense && !((c.word.ms || [])[0])) return;   /* 2번째 뜻이 없으면 그대로 둬요 */
    if (isSense) c.mcSense2 = 1;
    c.mcByMode = 1;   /* 답하는 방식 때문에 4지선다가 된 카드 (라벨을 '복습'으로) */
    c.kind = 'mc';
    /* 보기는 그릴 때 하나만 만들어요 (30장을 미리 만들면 시작이 느려져요).
     * 단어 6,557개 전수 확인 결과 보기를 4개 만들지 못하는 단어는 없었고,
     * 만에 하나 못 만들면 그 카드만 직접 쓰기로 그려요 (renderCard). */
  });
  return cards;
}

function renderEmptySession(opts) {
  UI.screen = 'empty';
  clearActionBar();
  setBack(renderHome);
  noteNav('empty');
  var narrowed = state.difficulty && state.difficulty !== 'all';
  var dueN = dueReviews(Date.now()).length;
  /* 틀린 단어 연습에서 낼 단어가 없을 때: 복습/새 단어 얘기가 아니라 틀린 단어가 없다는 뜻으로 보여요.
   * (오늘 공부·퀴즈 등 다른 빈 화면은 기존 문구 그대로예요.) */
  var wrongDrill = !!(opts && opts.label === '틀린 단어 연습');
  var newOnly = !!(opts && opts.newOnly);
  var html = '<section class="card center">';
  if (wrongDrill) {
    html += '<p class="h2">' + (narrowed ? '이 범위에는 지금 틀린 단어가 없어요' : '지금 틀린 단어가 없어요') + '</p>';
    html += '<p class="muted">' + (narrowed
      ? '<b>' + diffLabel(state.difficulty) + '</b> 범위에는 지금 틀린 단어가 없어요.'
      : '틀린 단어가 없어요. 아주 좋아요.') + '</p>';
  } else if (newOnly) {
    html += '<p class="h2">새로 배울 단어가 없어요</p>';
    html += '<p class="muted">' + (narrowed ? '<b>' + diffLabel(state.difficulty) + '</b> 범위에 ' : '')
      + '아직 안 본 새 단어가 없어요.<br>' + (dueN ? '복습할 단어 <b>' + dueN + '개</b>는 그대로 남아 있어요.' : '') + '</p>';
  } else {
    html += '<p class="h2">' + (narrowed ? '이 범위에는 지금 낼 단어가 없어요' : '오늘 할 공부가 없어요 🎉') + '</p>';
    html += '<p class="muted">' + (narrowed
      ? '<b>' + diffLabel(state.difficulty) + '</b> 범위에 지금 복습할 단어도, 새 단어도 없어요.<br>전체 범위로 바꾸면 바로 시작할 수 있어요.'
      : '복습할 시간이 되면 다시 알려드릴게요.<br>내일 아침에 다시 와요.') + '</p>';
  }
  if (narrowed && !wrongDrill) {
    html += '<button class="cta" type="button" data-act="all-start">전체 범위로 바꾸고 시작하기</button>';
  } else if (newOnly) {
    html += '<button class="cta" type="button" data-act="mix-start">복습 + 새 단어로 시작하기</button>';
  }
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button></section>';
  el('app').innerHTML = html;
  el('app').querySelectorAll('[data-act]').forEach(function (b) {
    b.addEventListener('click', function () {
      var act = b.getAttribute('data-act');
      if (act === 'all-start') {
        state.difficulty = 'all'; saveState(state);
        startToday();
      } else if (act === 'mix-start') {
        state.studyMode = 'mix'; saveState(state);
        startToday();
      } else renderHome();
    });
  });
}

function renderNightGate(cards, opts) {
  UI.screen = 'night';
  clearActionBar();
  setBack(renderHome);
  noteNav('night');
  el('app').innerHTML = '<section class="card">'
    + '<p class="h2">🌙 지금은 늦은 밤이에요</p>'
    + '<p class="muted"><b>잠도 공부예요 — 7~8시간 자요.</b><br>지금 외운 것보다, 자고 일어나서 복습하는 게 더 오래 남아요.</p>'
    + '<button class="cta" type="button" data-act="go">그래도 조금만 할래요</button>'
    + '<button class="btn-secondary" type="button" data-act="home">내일 아침에 할게요</button></section>';
  el('app').querySelector('[data-act="go"]').addEventListener('click', function () { beginSession(cards, opts); });
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
}

function beginSession(cards, opts) {
  opts = opts || {};
  resetAutoSpeak();
  session = {
    cards: cards, idx: 0, correct: 0, total: cards.length,
    wrongKeys: [], knownCount: 0,
    mode: opts.retry ? 'retry' : (opts.keys ? 'drill' : 'normal'),
    label: opts.label || ''
  };
  renderCard();
}

function launchSession(cards, opts) {
  opts = opts || {};
  if (!cards.length) { renderEmptySession(opts); return; }
  if (!opts.retry && sleepNudgeNeeded(new Date())) { renderNightGate(cards, opts); return; }
  beginSession(cards, opts);
}

function startSession(reviewOnly, leechesOnly) {
  var cards = buildSessionCards({ reviewOnly: !!reviewOnly, leechesOnly: !!leechesOnly });
  /* 복습은 같은 카드가 한 번 더 나와요 — 한 번 맞히고 끝내면 다음 날 다 잊어서요. */
  if (reviewOnly && !leechesOnly && cards.length) {
    cards = cards.concat(cards);
    for (var i = cards.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = cards[i]; cards[i] = cards[j]; cards[j] = t;
    }
  }
  launchSession(cards, { label: leechesOnly ? '집중 관리' : (reviewOnly ? '복습 · 한 번 더' : '') });
}
/* '새 단어부터 보기' — 새 단어(하루 목표 개수) 먼저, 그 다음 복습.
 * 새 단어도 복습도 없으면 빈 세션 화면(renderEmptySession)이 나와요. */
function startNewFirstSession() {
  launchSession(buildSessionCards({ newFirst: true }), { label: '새 단어부터' });
}
/* '새 단어만' — 복습 단어는 섞지 않고 새 단어 목표 개수만큼만 (고른 난이도·범위·순서 그대로) */
function startNewOnlySession(count) {
  launchSession(buildSessionCards({ newOnly: true, newCount: count }), { newOnly: true, label: '새 단어만' });
}
/* 홈에서 고른 공부 방식 (mix = 복습 + 새 단어, newOnly = 새 단어만, newFirst = 새 단어부터) */
function studyMode() {
  return (state.studyMode === 'newOnly' || state.studyMode === 'newFirst') ? state.studyMode : 'mix';
}
/* 답하는 방식: write = 뜻 직접 쓰기 · mc = 4지선다 고르기 · mix = 섞어서 */
var ANSWER_MODES = [['write', '뜻 직접 쓰기'], ['mc', '👆 4지선다 (키보드 X)'], ['mix', '섞어서']];
function answerMode() {
  /* 손쉬운 사용(암기팁 칸)이 켜져 있으면 오늘 공부도 전부 4지선다로 풀어요 */
  if (isTqTouch()) return 'mc';
  var m = state.answerMode;
  return (m === 'mc' || m === 'mix') ? m : 'write';
}
function answerModeNoteHtml() {
  var m = answerMode();
  if (m === 'mc') return '시험처럼 <b>네 개 중에 골라요</b>. 채점 뒤에 오답 보기가 원래 무슨 단어였는지 보여 줘요.';
  if (m === 'mix') return '한 문제씩 <b>직접 쓰기와 4지선다</b>가 번갈아 나와요.';
  return '뜻을 <b>직접 써 봐요</b>. 핵심 뜻만 맞아도 정답이에요.';
}
function startToday() {
  var m = studyMode();
  if (m === 'newOnly') startNewOnlySession();
  else if (m === 'newFirst') startNewFirstSession();
  else startSession(false);
}
/* 결과 화면의 '다음 세트 계속하기' — 하루 목표를 채웠어도 새 세트(새 단어 newPerDay개 + 복습)를 새로 시작해요. */
function startNextSet() {
  launchSession(buildSessionCards({ nextSet: true }), { label: '다음 세트' });
}

/* 목록·결과 화면에서 특정 단어만 풀기 */
function startKeySession(keys, opts) {
  opts = opts || {};
  launchSession(buildSessionCards({ keys: keys, retry: !!opts.retry, fullKinds: !!opts.fullKinds, keepKeys: !!opts.keepKeys, answerMode: opts.answerMode, reviewOnly: true }),
    { retry: !!opts.retry, keys: true, label: opts.label || (opts.retry ? '다시 풀기' : '틀린 단어 연습') });
}

function currentCard() { return session && session.cards[session.idx]; }

function renderCard() {
  if (!session) { renderHome(); return; }
  if (session.idx >= session.cards.length) { finishSession(false); return; }
  UI.screen = 'card'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(function () { finishSession(true); });
  noteNav('card');
  document.body.classList.add('cardview');
  setDday();
  var c = currentCard();
  var entry = c.word;
  var key = entry.w.toLowerCase();
  /* 아직 띄운 단어는 '최근에 띄운 단어'로 기록해요 — 다음 세션에서 뒤로 밀려요.
   * (복습 카드도 기록해요. 세션을 다 안 풀고 나가도 같은 카드가 또 맨 앞에 오지 않게) */
  markShown(key);
  /* 카드가 바뀔 때만 영단어 자동 발음 (뜻·보기는 읽지 않아요) */
  autoSpeakOnce('card|' + session.idx + '|' + key, entry.w);
  var p = state.prog[key];
  /* 4지선다 카드인지 먼저 정하고, 보기를 만들 수 없으면 뜻 직접 쓰기로 되돌려요.
   * (상단 라벨·키보드 1~4·보기 렌더가 모두 이 값 하나를 따라가게) */
  var opts = null;
  var isMc = (c.kind === 'mc' || c.kind === 'discrim');
  /* 두 번째 뜻을 4지선다로 내는 카드(mcSense2)는 정답이 entry.ms[0]이에요 */
  var askedMean = c.mcSense2 ? ((entry.ms || [])[0] || entry.mean) : entry.mean;
  if (isMc) {
    opts = (c._opts && c._opts.length === 4) ? c._opts : buildMcOptions(entry, WORDS, BY_WORD, true, c.mcSense2 ? askedMean : null);
    if (!opts || opts.length < 4) { isMc = false; opts = null; }
    c._opts = opts;
  }
  var kindLabel;
  if (c.isRequeue) kindLabel = '🔁 틀렸던 단어 다시';
  else if (c.isRetry) kindLabel = '다시 풀기';
  else if (session.mode === 'drill') kindLabel = '틀린 단어 연습';
  else if (c.kind === 'sense2' || c.mcSense2) kindLabel = '두 번째 뜻';
  else if (c.isNew) kindLabel = '새 단어';
  else if (c.mcByMode || !isMc) kindLabel = '복습';
  else kindLabel = (c.kind === 'mc' ? '실전 객관식' : '헷갈리는 단어');
  var kindClass = c.isNew ? 'blue' : (isMc ? '' : 'green');

  var html = topbarHtml(session.idx, session.total, 'quit');
  html += '<section class="card">';
  html += '<div class="study-head"><span class="kind ' + kindClass + '">' + kindLabel + '</span>'
    + '<span class="stars">' + starsHtml(p) + '</span></div>';
  html += starToggleHtml(key);
  html += '<div class="word-row"><span class="word">' + esc(entry.w) + '</span>' + speakBtn(entry.w) + '</div>';
  html += '<p class="pos center">' + esc(entry.pos) + '</p>';
  /* 💡 암기팁만 보기 — '/' 또는 8. 정답·보기·평가 버튼은 함께 나오지 않아요. */
  html += tipToggleBtnHtml();
  html += tipBoxHtml('card-tip-box');
  html += '<div class="row-mini">' + undoBtnHtml('card-undo', !!(session.undoStack && session.undoStack.length)) + '</div>';
  if (c.kind === 'sense2') {
    html += '<p class="prompt">1번 뜻은 <b>' + esc(entry.mean) + '</b>. 지금은 <b>두 번째 뜻</b>을 외워요.</p>';
  }
  /* 두 번 이상 틀린 단어는 풀기 전에 암기팁을 먼저 펼쳐 줘요.
   * (암기팁의 정답 구간은 ○○로 가려서 답이 새지 않아요) */
  var failsN = (p && p.fails) || 0;
  if (c.isRequeue) {
    html += retryBannerHtml(entry, retryWrongN(c), retryStreak(c));
  } else if (failsN >= 2) {
    html += '<div class="leech"><span>💡 ' + failsN + '번 틀린 단어 · 암기팁(뜻은 가렸어요)'
      + (entry.assoc ? ' <b>' + esc(maskMeaningInAssoc(entry, String(entry.assoc))) + '</b>' : '') + '</span></div>';
  }
  if (isMc) {
    html += '<p class="prompt">' + (c.mcSense2
      ? '1번 뜻은 <b>' + esc(entry.mean) + '</b>. 지금은 <b>두 번째 뜻</b>을 골라요.'
      : (c.kind === 'discrim' ? '뜻이 비슷한 단어들과 견줘 봐요.' : '시험처럼 4개 중에 골라요.')) + '</p>';
    html += '<div class="opts">';
    opts.forEach(function (o, i) {
      html += '<button class="opt" type="button" data-i="' + i + '"><span class="num">' + (i + 1) + '</span><span class="t">' + esc(o.text) + '</span></button>';
    });
    html += '</div>';
    html += '<div class="row"><button class="btn-quiet" type="button" id="mc-unknown">모르겠어요</button></div>';
    html += '<button class="btn-exclude" type="button" id="known">🚫 완전 외움 · 제외 <span class="hk"><kbd>9</kbd></span></button>';
    html += '<p class="kbd-hint"><kbd>1</kbd>–<kbd>4</kbd> 보기 · <kbd>.</kbd> 모르겠어요 · <kbd>9</kbd> 완전 외움 · <kbd>0</kbd> 안 외움 담기 · <kbd>/</kbd> 암기팁 · <kbd>Space</kbd> 다음</p>';
  } else {
    html += '<p class="prompt">뜻을 한국말로 써 봐요. <b>핵심 뜻만 적어도 맞아요.</b><br>모르면 <b>몰라요</b>를 눌러요.</p>';
    html += '<input type="text" id="answer" placeholder="뜻을 써 보세요" autocomplete="one-time-code" name="quiz_answer" data-lpignore="true" data-1p-ignore="true" data-form-type="other" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done">';
    html += '<div class="row"><button class="cta" type="button" id="check" style="min-height:52px;font-size:16px">답 확인</button>'
      + '<button class="btn-secondary" type="button" id="dontknow" style="flex:0 0 34%">몰라요</button></div>';
    html += '<button class="btn-exclude" type="button" id="known">🚫 완전 외움 · 제외 <span class="hk"><kbd>9</kbd></span></button>';
    html += '<p class="kbd-hint"><kbd>Enter</kbd> 답 확인 · <kbd>.</kbd> 몰라요 · <kbd>9</kbd> 완전 외움 · <kbd>0</kbd> 안 외움 담기 · <kbd>/</kbd> 암기팁 · <kbd>Space</kbd> 다음</p>';
  }
  html += '<div id="fb"></div>';
  html += '</section>';

  el('app').innerHTML = html;
  bindSpeak();
  var tipBtn = el('tip-toggle');
  if (tipBtn) tipBtn.addEventListener('click', function () { toggleAssocOnly('card-tip-box', entry); });
  el('app').querySelector('[data-act="quit"]').addEventListener('click', function () { finishSession(true); });
  var knownBtn = el('known');
  if (knownBtn) knownBtn.addEventListener('click', skipAsKnown);
  var undoBtn = el('card-undo');
  if (undoBtn) undoBtn.addEventListener('click', sessionUndo);
  if (isMc) {
    el('app').querySelectorAll('.opt').forEach(function (b) {
      b.addEventListener('click', function () { answerMc(parseInt(b.getAttribute('data-i'), 10), b); });
    });
    var unknownBtn = el('mc-unknown');
    if (unknownBtn) unknownBtn.addEventListener('click', answerMcUnknown);
  } else {
    var input = el('answer');
    if (input) input.focus();
    el('check').addEventListener('click', function () { submitTyped(false); });
    el('dontknow').addEventListener('click', function () { submitTyped(true); });
  }
}

var _advancing = false;
function advanceCard() {
  /* 버튼을 두 번 빠르게 눌러도 카드를 건너뛰지 않게 */
  if (_advancing) return;
  _advancing = true;
  setTimeout(function () { _advancing = false; }, 260);
  var c = currentCard();
  if (!c) { finishSession(false); return; }
  saveOwnSentence(c.word.w.toLowerCase());
  session.idx++;
  renderCard();
}

function showTypedFeedback(entry, key, ok, dontKnow, kind, hideHesitant) {
  var body = '';
  if (kind === 'sense2' && !ok) body += '<p class="note">이건 두 번째 뜻이에요. 1번 뜻도 함께 봐요.</p>';
  body += detailsHtml(entry, { otherRows: '' });
  if (ok && !hideHesitant) body += hesitantBoxHtml();
  return feedbackPanel(ok, ok ? '맞았어요' : (dontKnow ? '괜찮아요' : '틀렸어요'), sensesHtml(entry), body);
}

function addWrong(key) {
  if (!session) return;
  if (!session.wrongKeys) session.wrongKeys = [];
  if (session.wrongKeys.indexOf(key) === -1) session.wrongKeys.push(key);
}
/* 틀린 단어 재출제 큐: 맞힐 때까지, 세션 나머지 단어를 한 바퀴 돌고 나서 다시 나와요.
 * 오답 기록(recordFail)은 처음 틀렸을 때 한 번만 — 재출제에서 또 틀려도
 * 실패 횟수·SRS 단계가 중복으로 깎이지 않게 해요. 재출제를 맞히면
 * recordRetrySuccess(다음 날 아침 확인)로만 반영해요. */
function requeueCard(c, confirm) {
  if (!session || !c) return;
  var copy = { word: c.word, kind: c.kind, isNew: c.isNew, isRetry: c.isRetry,
    mcSense2: c.mcSense2, mcByMode: c.mcByMode, isRequeue: (c.isRequeue || 0) + 1,
    wrongN: confirm ? retryWrongN(c) : retryWrongN(c) + 1, retryStreak: confirm ? 1 : 0 };
  session.cards.push(copy);   /* 한 바퀴 돌고 나서 맨 뒤에서 다시 */
  session.total = session.cards.length;
}
function requeueIn(arr, idx, item) {
  arr.push(item);   /* 바로 다음이 아니라 한 바퀴(나머지 단어들) 돌고 나서 다시 */
}

function submitTyped(dontKnow) {
  if (UI.answered || !session) return;
  var c = currentCard();
  if (!c) return;
  var entry = c.word;
  var key = entry.w.toLowerCase();
  var input = el('answer');
  var typed = dontKnow ? '' : (input ? input.value.trim() : '');
  /* 입력창에 '.'만 치고 Enter를 누른 경우도 '몰라요'로 처리해요 (모바일 키보드) */
  if (!dontKnow && typed === '.') { dontKnow = true; typed = ''; }
  var ok = false;
  if (!dontKnow) ok = c.kind === 'sense2' ? checkSense2(typed, entry) : checkAnswer(typed, entry);
  sessionPushUndo();
  var now = new Date();
  UI.answered = true;
  var confirmPending = ok && c.isRequeue && retryStreak(c) < 1;
  if (ok) {
    session.correct++;
    if (confirmPending) {
      requeueCard(c, true);   /* 한 번 더 맞혀야 완료 — 기록은 그때 */
    } else if (c.kind === 'sense2') {
      var p = ensureProg(key);
      p.sense2 = 1;
      delete p.sense2Need;
      p.due = successDue(now, Math.max(p.step, 1));
    } else if (session.mode === 'retry' || c.isRequeue) {
      recordRetrySuccess(key, now);
    } else {
      recordSuccess(key, now);
    }
  } else if (c.kind === 'sense2') {
    /* 2번 뜻을 틀렸다고 1번 뜻으로 되돌리지 않아요 — 다음에도 2번 뜻만 나와요 */
    if (!c.isRequeue) recordSense2Fail(key, now);
    addWrong(key);
    requeueCard(c);
  } else {
    if (!c.isRequeue) recordFail(key, now);
    addWrong(key);
    requeueCard(c);
  }
  saveState(state);
  var fb = el('fb');
  fb.innerHTML = showTypedFeedback(entry, key, ok, dontKnow, c.kind, confirmPending) + (confirmPending ? retryNoteHtml() : '') + leechBoxHtml(entry, key);
  revealFeedback();
  bindHesitant();
  var checkBtn = el('check'); if (checkBtn) checkBtn.disabled = true;
  var dkBtn = el('dontknow'); if (dkBtn) dkBtn.disabled = true;
  var knBtn = el('known'); if (knBtn) knBtn.disabled = true;
  if (input) input.disabled = true;
  showActionBar('다음 →', advanceCard);
}

function answerMc(i, btn) {
  if (UI.answered || !session) return;
  var c = currentCard();
  if (!c) return;
  var entry = c.word;
  var key = entry.w.toLowerCase();
  var opts = c._opts || [];
  var picked = opts[i];
  if (!picked) return;
  sessionPushUndo();
  var now = new Date();
  var ok = picked.correct;
  UI.answered = true;
  el('app').querySelectorAll('.opt').forEach(function (b, bi) {
    b.disabled = true;
    if (opts[bi] && opts[bi].correct) b.classList.add('correct');
    else if (bi === i) b.classList.add('wrong');
    else b.classList.add('dim');
  });
  var confirmPendingMc = ok && c.isRequeue && retryStreak(c) < 1;
  var body = mcSourceMapHtml(entry, opts, i, !!c.mcSense2) + detailsHtml(entry, { otherRows: '' });
  if (ok && !confirmPendingMc) body += hesitantBoxHtml();
  if (confirmPendingMc) body += retryNoteHtml();
  var fb = el('fb');
  fb.innerHTML = feedbackPanel(ok, ok ? '맞았어요' : '틀렸어요',
    sensesHtml(entry), body) + leechBoxHtml(entry, key);
  revealFeedback();
  bindHesitant();
  if (ok) {
    session.correct++;
    if (confirmPendingMc) {
      requeueCard(c, true);
    } else if (c.mcSense2) {
      /* 두 번째 뜻을 맞혔어요 — 1번 뜻 진도(succ·step)는 그대로 두고 2번 뜻만 통과 처리 */
      var p2 = ensureProg(key);
      p2.sense2 = 1;
      delete p2.sense2Need;
      p2.due = successDue(now, Math.max(p2.step || 0, 1));
    } else if (session.mode === 'retry' || c.isRequeue) recordRetrySuccess(key, now);
    else recordSuccess(key, now);
  } else if (c.mcSense2) {
    if (!c.isRequeue) recordSense2Fail(key, now);
    addWrong(key);
    requeueCard(c);
  } else {
    if (!c.isRequeue) recordFail(key, now);
    addWrong(key);
    requeueCard(c);
  }
  saveState(state);
  disableCardButtons();
  showActionBar('다음 →', advanceCard);
}

/* 객과식에서 모르겠어요('.' 키): 오답 처리하고 정답·해설을 보여 줘요 */
function answerMcUnknown() {
  if (UI.answered || !session) return;
  var c = currentCard();
  if (!c) return;
  var entry = c.word;
  var key = entry.w.toLowerCase();
  var opts = c._opts || [];
  sessionPushUndo();
  var now = new Date();
  UI.answered = true;
  el('app').querySelectorAll('.opt').forEach(function (b, bi) {
    b.disabled = true;
    if (opts[bi] && opts[bi].correct) b.classList.add('correct');
    else b.classList.add('dim');
  });
  var fb = el('fb');
  fb.innerHTML = feedbackPanel(false, '괜찮아요',
    sensesHtml(entry),
    mcSourceMapHtml(entry, opts, -1, !!c.mcSense2) + detailsHtml(entry, { otherRows: '' })) + leechBoxHtml(entry, key);
  revealFeedback();
  if (!c.isRequeue) { if (c.mcSense2) recordSense2Fail(key, now); else recordFail(key, now); }
  addWrong(key);
  requeueCard(c);
  saveState(state);
  disableCardButtons();
  showActionBar('다음 →', advanceCard);
}

function disableCardButtons() {
  ['known', 'mc-unknown', 'check', 'dontknow'].forEach(function (id) {
    var b = el(id); if (b) b.disabled = true;
  });
  var input = el('answer'); if (input) input.disabled = true;
}

/* '완전 외움 · 제외': 이미 아는 단어로 표시해서 실력 확인·오늘 공부·빠른 퀴즈 어디에도 안 나오게 해요.
 * 채점 전에든 정답을 본 뒤든 누를 수 있고, 누르면 바로 다음 단어로 넘어가요. */
function skipAsKnown() {
  if (!session) return;
  var c = currentCard();
  if (!c) return;
  if (!UI.answered) sessionPushUndo();
  var key = c.word.w.toLowerCase();
  excludeWithUndo(key, c.word);
  session.knownCount = (session.knownCount || 0) + 1;
  UI.answered = true;
  advanceCard();
}

function finishSession(quit) {
  clearActionBar();
  var sess = session || { idx: 0, correct: 0, wrongKeys: [], cards: [] };
  var total = (sess.cards || []).length;
  /* 한 문제도 안 풀었으면 결과 화면 없이 홈으로 (답하고 바로 그만해도 푼 문제는 세요) */
  var done = Math.min(sess.idx + (UI.answered ? 1 : 0), total);
  if (!done) { session = null; renderHome(); return; }
  var correct = sess.correct;
  var mastered = masteredCount();
  var now = new Date();
  var dueTomorrow = 0;
  var tomorrow = now.getTime() + 86400000;
  Object.keys(state.prog).forEach(function (k) {
    var p = state.prog[k];
    if (isKnown(k)) return;
    if (p.due && p.due <= tomorrow && !isMastered(p)) dueTomorrow++;
  });
  var wrongKeys = (sess.wrongKeys || []).filter(function (k) { return !!BY_WORD[k]; });
  var skipped = sess.knownCount || 0;
  var hesitantN = sess.hesitant ? Object.keys(sess.hesitant).length : 0;
  UI.screen = 'result'; UI.answered = false; UI.nextFn = null;
  setBack(renderHome);
  noteNav('result');
  setDday();
  var html = '<section class="card">';
  html += '<p class="card-k">' + (sess.label === '새 단어부터' ? '새 단어부터 · ' : '') + (quit ? '오늘은 여기까지' : '오늘 공부 끝') + (total > done ? ' · ' + total + '개 중 ' + done + '개' : '') + '</p>';
  html += '<p class="result-num">' + correct + '<small>/ ' + done + ' 맞았어요</small></p>';
  html += '<div class="result-row"><span>푼 문제</span><b>' + done + '개</b></div>';
  html += '<div class="result-row"><span>외운 단어 (3일 성공)</span><b>' + mastered + '개</b></div>';
  html += '<div class="result-row"><span>내일 복습할 단어</span><b>약 ' + dueTomorrow + '개</b></div>';
  if (wrongKeys.length) html += '<div class="result-row"><span>이번에 틀린 단어</span><b class="red">' + wrongKeys.length + '개</b></div>';
  if (skipped) html += '<div class="result-row"><span>완전 외움으로 뺀 단어</span><b>' + skipped + '개</b></div>';
  if (hesitantN) html += '<div class="result-row"><span>애매해서 다시 보는 단어</span><b>' + hesitantN + '개</b></div>';
  if (quit) html += '<p class="note">여기까지 푼 결과는 그대로 저장됐어요. 틀린 단어는 복습 목록과 틀린 단어에 남아 있어요.</p>';
  if (hesitantN) html += '<p class="note">‘조금 애매했어요’로 표시한 ' + hesitantN + '개는 10분 뒤 복습에 다시 나와요.</p>';
  
  html += '</section>';

  if (wrongKeys.length) {
    html += '<section class="card">';
    html += '<p class="card-k">방금 틀린 단어 ' + wrongKeys.length + '개</p>';
    html += wrongWordsHtml(wrongKeys);
    html += '<p class="note">뜻을 다시 보고, 지금 바로 한 번 더 풀어 봐요. 한 번 더 맞히면 다음 날 아침 9시에 복습으로 다시 확인해요.</p>';
    html += '<button class="cta" type="button" data-act="retry">틀린 단어 ' + wrongKeys.length + '개 바로 다시 풀기</button>';
    html += '<button class="btn-secondary" type="button" data-act="next-set">다음 세트 계속하기</button>';
    html += '<button class="btn-secondary" type="button" data-act="review-list">복습 목록 보기</button>';
    html += '<button class="btn-quiet" type="button" data-act="home">홈으로</button>';
    html += '</section>';
  } else {
    html += '<section class="card">';
    html += '<button class="cta" type="button" data-act="next-set">다음 세트 계속하기</button>';
    html += '<button class="btn-secondary" type="button" data-act="review-list">복습 목록 보기</button>';
    html += '<button class="btn-quiet" type="button" data-act="home">홈으로</button>';
    html += '</section>';
  }

  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
  el('app').querySelector('[data-act="review-list"]').addEventListener('click', renderReviewList);
  el('app').querySelector('[data-act="next-set"]').addEventListener('click', startNextSet);
  var retryBtn = el('app').querySelector('[data-act="retry"]');
  if (retryBtn) retryBtn.addEventListener('click', function () {
    var keys = wrongKeys.slice();
    session = null;
    startKeySession(keys, { retry: true, label: '다시 풀기' });
  });
  session = null;
}

/* ---------- 목록 화면 공통 조각 ---------- */
function meanBadge(n) {
  if (!n) return '';
  return '<span class="badge warn">' + n + '회 틀림</span>';
}
function wordRowHtml(entry, p, opts) {
  opts = opts || {};
  var key = String(entry.w).toLowerCase();
  var sub = '';
  if (opts.when) sub = '<div class="we">' + esc(opts.when) + '</div>';
  else if (entry.assoc) sub = '<div class="we">연상 ' + esc(entry.assoc) + '</div>';
  else if (entry.ex) sub = '<div class="we">' + esc(entry.ex) + '</div>';
  return '<div class="wrow">'
    + '<div class="wrow-top"><span class="ww">' + esc(entry.w) + '</span>'
    + meanBadge(p ? (p.fails || 0) : 0)
    + '<span class="stars">' + starsHtml(p) + '</span></div>'
    + '<div class="wm' + (opts.hide ? ' veiled' : '') + '">' + (opts.hide ? '뜻 가림' : esc(entry.mean)) + '</div>'
    + sub
    + (opts.action || '')
    + '</div>';
}
function wrongWordsHtml(keys) {
  var h = '<div class="wlist">';
  keys.forEach(function (k) {
    var e = BY_WORD[k];
    if (!e) return;
    h += wordRowHtml(e, state.prog[k], {});
  });
  return h + '</div>';
}
function timeLabel(ms, nowMs) {
  var diff = ms - nowMs;
  if (diff <= 0) return '지금';
  if (diff < 3600000) return Math.max(1, Math.round(diff / 60000)) + '분 뒤';
  var d = new Date(ms);
  var hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  if (dayStr(d) === dayStr(new Date(nowMs))) return hm + '에';
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
}
function listSectionHtml(title, keys, hide, nowMs, emptyText, showWhen) {
  var h = '<section class="card">';
  h += '<p class="card-k">' + title + ' <span class="cnt">' + keys.length + '개</span></p>';
  if (!keys.length) {
    h += '<p class="note">' + emptyText + '</p></section>';
    return h;
  }
  h += '<div class="wlist">';
  keys.forEach(function (k) {
    var e = BY_WORD[k];
    if (!e) return;
    var p = state.prog[k] || {};
    h += wordRowHtml(e, p, { hide: hide, when: showWhen ? timeLabel(p.due, nowMs) : '', action: starToggleHtml(k, 'mini') });
  });
  h += '</div></section>';
  return h;
}

/* ---------- ★ 안 외워지는 단어 보관함 ---------- */
var STAR_QUIZ_TYPES = ['mean', 'write', 'spell', 'syn'];
function starQuizType() {
  return STAR_QUIZ_TYPES.indexOf(UI.starQuizType) === -1 ? 'mean' : UI.starQuizType;
}
/* 보관함 단어 중 그 유형으로 문제를 낼 수 있는 개수 */
function starQuizAvail(keys, type) {
  var n = 0;
  keys.forEach(function (k) {
    var e = BY_WORD[k];
    if (!e) return;
    if (type === 'syn') { if ((e.syn || []).length) n++; }
    else if (type === 'write') { if (e.mean) n++; }
    else if (type === 'spell') { if (e.w && e.mean) n++; }
    else n++;
  });
  return n;
}
function buildStarQuizQueue(keys, type) {
  var out = [];
  shuffle(keys.slice()).forEach(function (k) {
    var e = BY_WORD[k];
    if (!e) return;
    var q = type === 'syn' ? buildSynQuestion(e)
      : type === 'write' ? buildWriteQuestion(e)
        : type === 'spell' ? buildSpellQuestion(e)
          : buildMeanQuestion(e);
    if (q) out.push(q);
  });
  return out;
}
/* 보관함 단어만으로 빠른 퀴즈 (최대 10문제) */
/* 완전 외움(제외)한 단어는 보관함에 있어도 집중 공부·퀴즈에는 내지 않아요 */
function starStudyKeys() {
  return starKeys().filter(function (k) { return !isKnown(k); });
}
function startStarQuiz(type) {
  /* 보관함 퀴즈 문제도 고른 범위 안의 단어만 */
  var keys = starStudyKeys().filter(inRangeKey);
  if (!keys.length) {
    toast(starKeys().length ? '담아둔 단어가 모두 완전 외움(제외) 상태예요' : '담아둔 단어가 없어요. 문제 풀다 0을 누르면 담겨요.');
    return;
  }
  var qs = buildStarQuizQueue(keys, type);
  if (!qs.length) { toast('이 유형으로 낼 수 있는 단어가 없어요 — 다른 유형을 골라요.'); return; }
  var queue = qs.slice(0, Math.min(qs.length, 10));
  quiz = { type: type, count: queue.length, queue: queue, idx: 0, correct: 0, wrong: [], answered: false, starMode: true };
  renderQuizCard();
}
/* 보관함 단어만으로 집중 공부 (오늘 공부와 같은 카드 흐름) */
function startStarSession() {
  var keys = starStudyKeys();
  if (!keys.length) {
    toast(starKeys().length ? '담아둔 단어가 모두 완전 외움(제외) 상태예요' : '담아둔 단어가 없어요. 문제 풀다 0을 누르면 담겨요.');
    return;
  }
  startKeySession(keys, { fullKinds: true, label: '★ 집중' });
}
function renderStarList() {
  UI.screen = 'starList';
  clearActionBar();
  setBack(renderHome);
  noteNav('starList');
  setDday();
  var keys = starKeys();
  var studyKeys = keys.filter(function (k) { return !isKnown(k); });
  /* 버튼에 적히는 개수는 실제로 나오는(고른 범위 안) 단어 수예요 */
  var inRangeStudyKeys = studyKeys.filter(inRangeKey);
  var t = starQuizType();
  var avail = starQuizAvail(inRangeStudyKeys, t);
  var qn = Math.min(avail, 10);
  var html = '';
  html += '<section class="card">';
  html += '<p class="card-k">★ 안 외워짐 칸 <span class="cnt">' + keys.length + '개</span></p>';
  html += '<p class="muted">공부하다 <b>안다</b>를 누르면 ✅ 아는 단어 칸으로 옮겨져요.</p>';
  html += '<p class="h2">' + (keys.length ? keys.length + '개를 따로 모았어요' : '아직 담아둔 단어가 없어요') + '</p>';
  html += '<p class="muted">문제 풀다 <kbd>0</kbd>을 누르면 그 단어가 여기 담겨요. <b>✅ 아는 단어</b>·<b>📕 모르는 단어</b>와는 따로 모여요. 담아둔 단어는 <b>일반 복습·새 단어에 섞이지 않고</b> 여기서만 외워요.</p>';
  if (keys.length) {
    html += '<button class="cta" type="button" data-act="star-deep"' + (studyKeys.length ? '' : ' disabled') + '>🔬 집중 파헤치기 · 하나씩 깊게 (' + studyKeys.length + '개)</button>';
    html += '<button class="btn-secondary" type="button" data-act="star-study"' + (inRangeStudyKeys.length ? '' : ' disabled') + '>★ 이 단어들만 집중 공부 (' + inRangeStudyKeys.length + '개)</button>';
    html += '<div class="seg dense" role="group" aria-label="보관함 퀴즈 유형">';
    STAR_QUIZ_TYPES.forEach(function (x) {
      html += '<button type="button" data-starquiz="' + x + '" aria-pressed="' + (t === x ? 'true' : 'false') + '">' + QUIZ_TYPE_LABEL[x] + '</button>';
    });
    html += '</div>';
    html += '<button class="btn-quiz" type="button" data-act="star-quiz"' + (avail ? '' : ' disabled') + '>'
      + '★ 이 단어들만 빠른 퀴즈 · ' + QUIZ_TYPE_LABEL[t] + ' ' + qn + '문제</button>';
    if (!studyKeys.length) html += '<p class="note warn">담아둔 단어가 모두 완전 외움(제외) 상태예요. 되돌리면 다시 공부할 수 있어요.</p>';
    else if (!inRangeStudyKeys.length) html += '<p class="note warn">담아둔 단어가 지금 고른 범위(<b>' + diffLabel(state.difficulty) + '</b>)에는 없어요. 범위를 바꾸면 공부할 수 있어요.</p>';
    else if (!avail) html += '<p class="note warn">이 유형으로 낼 수 있는 단어가 없어요. 다른 유형을 골라요.</p>';
    else html += '<p class="star-note">담아둔 단어에서만 나와요. 다른 단어는 섞이지 않아요.</p>';
    if (studyKeys.length > inRangeStudyKeys.length) html += '<p class="note">지금 고른 범위 밖 담아둔 단어 ' + (studyKeys.length - inRangeStudyKeys.length) + '개는 빼고 나와요.</p>';
  }
  html += '</section>';
  if (keys.length) {
    html += '<section class="card tight">';
    html += '<p class="card-k">담아둔 단어 <span class="cnt">' + keys.length + '개</span></p>';
    html += '<div class="wlist">';
    keys.forEach(function (k) {
      var e = BY_WORD[k];
      if (!e) return;
      var p = state.prog[k];
      var sub = '';
      if (e.tip) sub += '<div class="we">어원 ' + esc(e.tip) + '</div>';
      if (e.der) sub += '<div class="we">파생어 ' + esc(e.der) + '</div>';
      if (e.assoc) sub += '<div class="we">연상 ' + esc(e.assoc) + '</div>';
      if (e.ex) sub += '<div class="we">' + esc(e.ex) + (e.ko ? '<br>' + esc(e.ko) : '') + '</div>';
      html += '<div class="wrow">'
        + '<div class="wrow-top"><span class="ww">' + esc(e.w) + '</span>' + speakBtn(e.w)
        + '<span class="stars">' + starsHtml(p) + '</span></div>'
        + '<div class="wm">' + esc(e.mean) + '</div>'
        + sub
        + '<button class="mini star-mini" type="button" data-startoggle="' + esc(k) + '" data-starkey="' + esc(k) + '" aria-pressed="true">★ 해제</button>'
        + '<button class="mini" type="button" data-knownfromstar="' + esc(k) + '">✅ 안다로 빼기</button>'
        + '</div>';
    });
    html += '</div></section>';
  }
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button>';
  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
  var st = el('app').querySelector('[data-act="star-study"]');
  if (st) st.addEventListener('click', startStarSession);
  var sd = el('app').querySelector('[data-act="star-deep"]');
  if (sd) sd.addEventListener('click', startStarDeep);
  var sq = el('app').querySelector('[data-act="star-quiz"]');
  if (sq) sq.addEventListener('click', function () { startStarQuiz(starQuizType()); });
  el('app').querySelectorAll('[data-starquiz]').forEach(function (b) {
    b.addEventListener('click', function () {
      UI.starQuizType = b.getAttribute('data-starquiz');
      renderStarList();
    });
  });
  el('app').querySelectorAll('[data-knownfromstar]').forEach(function (b) {
    b.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      var k = b.getAttribute('data-knownfromstar');
      if (isStarred(k)) toggleStar(k);
      removeUnknownBox(k);
      markKnown(k);
      toast('✅ 아는 단어로 옮겼어요 · ' + (BY_WORD[k] ? BY_WORD[k].w : k));
      renderStarList();
    });
  });
}

/* ============================================================
 * 🔬 안외움 집중 파헤치기 — ★ 보관함 단어를 하나씩 깊게 뜯어보고 바로 드릴로 확인해요.
 *   ① 깊게 뜯어보기: TTS · 품사 · 다의어 뜻 · 어원/연상 · 예문 · 동의어/반의어 · 파생어 · 헷갈리는 짝 비교
 *   ② 바로 확인 드릴: 방금 본 단어로 4지선다 / 예문 빈칸 / 뜻 쓰기 1문제
 *   ③ 졸업: 이제 외웠어요(보관함에서 빼기) / 아직 헷갈려요(남기고 다음 단어)
 * 단축키: 1–4 보기 · . 모르겠어요 · Enter/Space 다음 · 9 이제 외웠어요 · 0 아직 헷갈려요
 * ============================================================ */
var starDeep = null;   /* {keys, idx, drillMode, q, picked, answered, ok, typed, graduated[], kept[]} */

function starDeepKeys() { return starStudyKeys(); }
function starDeepEntry() {
  if (!starDeep) return null;
  var k = starDeep.keys[starDeep.idx];
  return k ? BY_WORD[k] : null;
}
function startStarDeep() {
  var keys = starDeepKeys();
  if (!keys.length) {
    toast(starKeys().length ? '담아둔 단어가 모두 완전 외움(제외) 상태예요' : '담아둔 단어가 없어요. 문제 풀다 0을 누르면 담겨요.');
    return;
  }
  starDeep = {
    keys: keys, idx: 0, drillMode: '', q: null, picked: null, answered: false, ok: false, typed: '',
    graduated: [], kept: []
  };
  resetAutoSpeak();
  renderStarDeep();
}
/* 드릴 방식 — 헷갈리는 단어 묶음이 있으면 '예문 빈칸'도 고를 수 있어요 */
function starDeepModes(entry) {
  var out = [['mean', '4지선다']];
  if (entry && confGroupFor(entry.w)) out.push(['blank', '예문 빈칸']);
  out.push(['write', '뜻 쓰기']);
  return out;
}
function starDeepBuildDrill(entry, mode) {
  if (!entry) return null;
  if (mode === 'blank') {
    var q = buildConf4Question(confGroupFor(entry.w), entry.w);
    if (q && q.opts && q.opts.length >= 3) return q;
    mode = 'mean';
  }
  if (mode === 'write') {
    var w = buildWriteQuestion(entry);
    if (w) return w;
  }
  var m = buildMeanQuestion(entry);
  if (m) return m;
  return buildWriteQuestion(entry);
}
/* 반의어 칩 — 동의어 칩(synChipsHtml)과 같은 모양 */
function antChipsHtml(entry) {
  var ant = (entry && entry.ant) || [];
  if (!ant.length) return '';
  return '<div class="pre-syn"><b>반의어</b> ' + ant.map(function (s) {
    return '<span class="chipx">' + esc(s[0]) + (s[1] ? ' · ' + esc(s[1]) : '') + '</span>';
  }).join('') + '</div>';
}
function detailDescHtml(entry) {
  if (!entry || !entry.detail) return '';
  return '<div class="pre-box" style="margin-top:8px;background:#f8fafc;border-color:#cbd5e1"><b>📖 개념·용어 상세 설명</b><p style="line-height:1.65;color:#1e293b">' + esc(entry.detail) + '</p></div>';
}
function renderExplList() {
  UI.screen = 'explList';
  clearActionBar();
  setBack(renderHome);
  noteNav('explList');
  var list = [];
  for (var i = 0; i < WORDS.length; i++) if (isExplWord(WORDS[i])) list.push(WORDS[i]);
  var html = '<section class="card">';
  html += '<div class="row-between"><div><p class="card-k">📖 개념·용어 설명</p><p class="h2" style="margin:2px 0 0">' + fmt(list.length) + '개 상세 해설</p></div>'
    + '<button class="btn-secondary" type="button" data-act="expl-study" style="width:auto;padding:8px 14px;margin:0">이 ' + fmt(list.length) + '단어 공부하기 ›</button></div>';
  html += '<p class="muted" style="margin-top:6px">철학·과학·의학·시사 개념어의 핵심 원리와 시험 함정을 2~3문장으로 풀어놨어요.</p>';
  html += '<input id="expl-q" type="search" placeholder="영어 단어나 뜻, 키워드로 검색..." style="width:100%;margin-top:10px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:10px;font-size:15px">';
  html += '<div id="expl-items" style="margin-top:12px"></div>';
  html += '</section>';
  el('app').innerHTML = html;
  el('app').querySelector('[data-act="expl-study"]').addEventListener('click', function () {
    state.difficulty = 'expl';
    saveState(state);
    renderHome();
  });
  function drawExpl(q) {
    var ql = (q || '').trim().toLowerCase();
    var filtered = !ql ? list.slice(0, 60) : list.filter(function (w) {
      return w.w.toLowerCase().indexOf(ql) !== -1 || (w.mean || '').toLowerCase().indexOf(ql) !== -1 || (w.detail || '').toLowerCase().indexOf(ql) !== -1;
    }).slice(0, 80);
    var out = '<p class="note" style="margin-bottom:8px">' + (ql ? '검색 결과 ' + filtered.length + '개' : '상위 60개 표시 (검색하면 전체 ' + fmt(list.length) + '개에서 찾아요)') + '</p>';
    for (var j = 0; j < filtered.length; j++) {
      var e = filtered[j];
      out += '<div style="padding:12px 0;border-top:1px solid #e2e8f0">'
        + '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">'
        + '<strong class="en" style="font-size:17px;color:#0f172a">' + esc(e.w) + '</strong>'
        + '<span style="font-size:13px;color:#334155;font-weight:600">' + esc(e.mean || '') + '</span></div>'
        + '<p style="margin:6px 0 0;font-size:14px;line-height:1.6;color:#334155">' + esc(e.detail || '') + '</p>'
        + '</div>';
    }
    el('expl-items').innerHTML = out;
  }
  drawExpl('');
  el('expl-q').addEventListener('input', function () { drawExpl(this.value); });
}
/* ① 깊게 뜯어보기 본문 */
function starDeepBodyHtml(entry) {
  if (!entry) return '';
  var html = '<div class="pre-mean">' + sensesHtml(entry) + '</div>';
  html += detailDescHtml(entry);
  html += '<div class="pre-two">'
    + '<div class="pre-box"><b>연상</b><p>' + esc(entry.assoc || '-') + '</p></div>'
    + '<div class="pre-box"><b>어원</b><p>' + esc(entry.tip || '-') + '</p></div>'
    + '</div>';
  html += derBlockHtml(entry);
  html += exampleBlockHtml(entry);
  html += synChipsHtml(entry);
  html += antChipsHtml(entry);
  html += grammarTipHtml(entry);
  html += pairHtml(entry);
  html += bgDescHtml(entry);
  var g = confGroupFor(entry.w);
  if (g) {
    html += '<div class="divider"></div><p class="card-k">헷갈리는 짝 단어 비교</p>';
    html += subBackHtml({ t: 'conf', g: g });
  }
  return html;
}
/* ② 바로 확인 드릴 본문 */
function starDeepDrillHtml(entry) {
  var q = starDeep.q;
  if (!q) return '<p class="note">이 단어로는 드릴 문제를 만들 수 없어요. 아래에서 졸업만 정해도 돼요.</p>';
  var opts = q.opts || null;
  var html = '';
  if (q.kind === 'conf4') {
    html += '<p class="quiz-sent">' + esc(q.sentence).replace(/_{2,}/g, '<b class="blank">______</b>') + '</p>';
  }
  if (q.kind === 'write') {
    html += '<p class="prompt">뜻을 한국말로 적어 봐요. <b>핵심 뜻만 적어도 맞아요.</b></p>';
    if (!starDeep.answered) {
      html += '<input type="text" id="deep-answer" placeholder="뜻을 써 보세요" autocomplete="one-time-code" name="quiz_answer" data-lpignore="true" data-1p-ignore="true" data-form-type="other" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done">';
      html += '<div class="row"><button class="cta" type="button" id="deep-check" style="min-height:52px;font-size:16px">답 확인</button>'
        + '<button class="btn-secondary" type="button" id="deep-dontknow" style="flex:0 0 34%">몰라요</button></div>';
    }
  }
  if (opts) {
    if (q.kind === 'conf4') html += '<p class="prompt">빈칸에 알맞은 단어를 <b>4개 중에서</b> 골라요.</p>';
    else html += '<p class="prompt">이 단어의 뜻을 골라요. 모르면 <b>모르겠어요</b>를 눌러요.</p>';
    html += '<div class="opts">';
    opts.forEach(function (o, i) {
      var cls = 'opt';
      if (starDeep.answered) {
        if (o.correct) cls += ' correct';
        else if (i === starDeep.picked) cls += ' wrong';
        else cls += ' dim';
      }
      html += '<button class="' + cls + '" type="button" data-deepopt="' + i + '"' + (starDeep.answered ? ' disabled' : '') + '>'
        + '<span class="num">' + (i + 1) + '</span><span class="t">' + esc(o.text) + '</span></button>';
    });
    html += '</div>';
    if (!starDeep.answered) html += '<div class="row"><button class="btn-quiet" type="button" id="deep-unknown">모르겠어요</button></div>';
  }
  if (starDeep.answered) {
    var ok = !!starDeep.ok;
    var ans = '<span class="ans-head">' + esc(entry.w) + '</span>' + sensesHtml(entry);
    var body = opts ? mcSourceMapHtml(entry, opts, starDeep.picked, false) : '';
    if (q.ko) body += '<p class="note">' + esc(q.ko) + '</p>';
    html += feedbackPanel(ok, ok ? '맞았어요' : (starDeep.picked == null ? '괜찮아요' : '틀렸어요'), ans, body);
    html += '<p class="kbd-hint"><kbd>Space</kbd> 다음 단어 · <kbd>9</kbd> 안다 · <kbd>0</kbd> 모른다 · <kbd>/</kbd> 암기팁</p>';
  }
  return html;
}

function renderStarDeep() {
  if (!starDeep) { renderStarList(); return; }
  if (starDeep.idx >= starDeep.keys.length) { renderStarDeepDone(); return; }
  var key = starDeep.keys[starDeep.idx];
  var entry = BY_WORD[key];
  if (!entry) { starDeep.idx++; renderStarDeep(); return; }
  var wasAnswered = !!UI.answered;   /* 드릴을 풀어 피드백이 나올 때는 맨 위로 튀지 않게 */
  UI.screen = 'starDeep'; UI.answered = !!starDeep.answered; UI.nextFn = null;
  clearActionBar();
  setBack(function () { starDeep = null; renderStarList(); });
  noteNav('starDeep');
  document.body.classList.add('cardview');
  setDday();
  autoSpeakOnce('deep|' + starDeep.idx + '|' + key, entry.w);
  var modes = starDeepModes(entry);
  if (!starDeep.drillMode) starDeep.drillMode = (modes.length > 2) ? 'blank' : 'mean';
  if (!starDeep.q) starDeep.q = starDeepBuildDrill(entry, starDeep.drillMode);
  var p = state.prog[key];
  var html = topbarHtml(starDeep.idx, starDeep.keys.length, 'deepquit');
  html += '<section class="card precard">';
  html += '<div class="study-head"><span class="kind blue">집중 파헤치기</span>'
    + (p && p.fails ? '<span class="kind">' + p.fails + '번 틀림</span>' : '') + '</div>';
  html += '<div class="word-row"><span class="word' + (String(entry.w).indexOf(' ') !== -1 ? ' word-phrase' : '') + '">'
    + esc(entry.w) + '</span>' + speakBtn(entry.w) + '</div>';
  html += '<p class="pos center">' + esc(entry.pos || '') + '</p>';
  html += starDeepBodyHtml(entry);
  html += '</section>';
  html += '<section class="card" id="deep-drill">';
  html += '<p class="card-k">바로 확인 드릴</p>';
  html += '<div class="seg dense" role="group" aria-label="드릴 방식">';
  modes.forEach(function (m) {
    html += '<button type="button" data-deepmode="' + m[0] + '" aria-pressed="' + (starDeep.drillMode === m[0] ? 'true' : 'false') + '">' + m[1] + '</button>';
  });
  html += '</div>';
  html += starDeepDrillHtml(entry);
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  var qb = el('app').querySelector('[data-act="deepquit"]');
  if (qb) qb.addEventListener('click', function () { starDeep = null; renderStarList(); });
  el('app').querySelectorAll('[data-deepmode]').forEach(function (b) {
    b.addEventListener('click', function () {
      starDeep.drillMode = b.getAttribute('data-deepmode');
      starDeep.q = starDeepBuildDrill(entry, starDeep.drillMode);
      starDeep.picked = null; starDeep.answered = false; starDeep.ok = false; starDeep.typed = '';
      renderStarDeep();
    });
  });
  el('app').querySelectorAll('[data-deepopt]').forEach(function (b) {
    b.addEventListener('click', function () { starDeepAnswer(parseInt(b.getAttribute('data-deepopt'), 10)); });
  });
  var ub = el('deep-unknown');
  if (ub) ub.addEventListener('click', starDeepReveal);
  var cb = el('deep-check');
  if (cb) cb.addEventListener('click', function () { starDeepSubmitTyped(false); });
  var db = el('deep-dontknow');
  if (db) db.addEventListener('click', function () { starDeepSubmitTyped(true); });
  var inp = el('deep-answer');
  if (inp) inp.focus();
  showStarDeepBar();
  /* 방금 답했으면 드릴·피드백이 보이게 그 자리로 */
  if (!wasAnswered && starDeep.answered) {
    var dd = el('deep-drill');
    if (dd) { try { dd.scrollIntoView({ block: 'start' }); } catch (e) {} }
  }
}

/* 졸업 바 — 아직 헷갈려요(0) · 이제 외웠어요(9) */
function showStarDeepBar() {
  var old = el('actionbar');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  var bar = document.createElement('div');
  bar.className = 'actionbar';
  bar.id = 'actionbar';
  var hint = '';
  var q = starDeep && starDeep.q;
  if (q && q.opts && !starDeep.answered) hint = '<kbd>1</kbd>–<kbd>' + q.opts.length + '</kbd> 보기 · <kbd>.</kbd> 몰라요 · ';
  else if (starDeep && starDeep.answered) hint = '<kbd>Space</kbd> 다음 · ';
  bar.innerHTML = '<div class="inner">'
    + '<div class="rate">'
    + '<button class="r-no" type="button" data-deepkeep><span>모른다 · 보관함에</span><span class="rk">0</span></button>'
    + '<button class="r-yes" type="button" data-deepgrad><span>안다 · ✅ 아는 단어로</span><span class="rk">9</span></button>'
    + '</div>'
    + '<p class="kbd-hint bar-hint prebar-hint">' + hint
    + '<kbd>/</kbd> 암기팁 · <kbd>9</kbd> 안다 · <kbd>0</kbd> 모른다</p></div>';
  document.body.appendChild(bar);
  document.body.classList.add('has-bar');
  var kb = bar.querySelector('[data-deepkeep]');
  if (kb) kb.addEventListener('click', function (ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); starDeepKeep(); });
  var gb = bar.querySelector('[data-deepgrad]');
  if (gb) gb.addEventListener('click', function (ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); starDeepGraduate(); });
  UI.nextFn = null;
}

function starDeepAnswer(i) {
  if (!starDeep || starDeep.answered) return;
  var q = starDeep.q;
  if (!q || !q.opts || !q.opts[i]) return;
  starDeep.picked = i;
  starDeep.answered = true;
  starDeep.ok = !!q.opts[i].correct;
  renderStarDeep();
}
function starDeepReveal() {
  if (!starDeep || starDeep.answered) return;
  starDeep.picked = null;
  starDeep.answered = true;
  starDeep.ok = false;
  renderStarDeep();
}
function starDeepSubmitTyped(dontKnow) {
  if (!starDeep || starDeep.answered) return;
  var q = starDeep.q;
  if (!q) return;
  var inp = el('deep-answer');
  var typed = dontKnow ? '' : (inp ? inp.value.trim() : '');
  starDeep.typed = typed;
  starDeep.answered = true;
  starDeep.ok = dontKnow ? false : checkAnswer(typed, q.entry || starDeepEntry());
  renderStarDeep();
}
/* 아직 헷갈려요 — 보관함에 남기고 다음 단어로 */
function starDeepKeep() {
  if (!starDeep) return;
  var key = starDeep.keys[starDeep.idx];
  if (key) starDeep.kept.push(key);
  starDeep.idx++;
  starDeep.q = null; starDeep.picked = null; starDeep.answered = false; starDeep.ok = false; starDeep.typed = ''; starDeep.drillMode = '';
  renderStarDeep();
}
/* 이제 외웠어요 — 보관함에서 빼고, 내일 아침 복습으로 넘겨요 */
function starDeepGraduate() {
  if (!starDeep) return;
  var key = starDeep.keys[starDeep.idx];
  if (!key) { renderStarDeep(); return; }
  /* ★ 보관함에서 빼고 ✅ 아는 단어로 졸업 — 복습·문제 어디에도 다시 안 나와요 */
  if (isStarred(key)) toggleStar(key);
  removeUnknownBox(key);
  markKnown(key);
  try { recordRetrySuccess(key, new Date()); } catch (e) {}
  starDeep.graduated.push(key);
  var entry = BY_WORD[key];
  toast('✅ 아는 단어로 옮겼어요 · ' + (entry ? entry.w : key));
  starDeep.idx++;
  starDeep.q = null; starDeep.picked = null; starDeep.answered = false; starDeep.ok = false; starDeep.typed = ''; starDeep.drillMode = '';
  renderStarDeep();
}
function renderStarDeepDone() {
  if (!starDeep) { renderStarList(); return; }
  UI.screen = 'starDeepDone'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(function () { starDeep = null; renderStarList(); });
  noteNav('starDeepDone');
  setDday();
  var g = starDeep.graduated.length, k = starDeep.kept.length;
  var html = '<section class="card">';
  html += '<p class="card-k">집중 파헤치기 · 끝</p>';
  html += '<p class="result-num">' + g + '<small>개 졸업</small></p>';
  html += '<div class="result-row"><span>안다 (✅ 아는 단어로 졸업)</span><b>' + g + '개</b></div>';
  html += '<div class="result-row"><span>모른다 (보관함에 남음)</span><b>' + k + '개</b></div>';
  html += '<p class="muted">안다로 졸업한 단어는 ✅ 아는 단어 칸으로 옮겼어요. 모른다로 남긴 단어는 ★ 보관함에 그대로 있어요.</p>';
  html += '</section>';
  html += '<section class="card tight">';
  if (starDeepKeys().length) {
    html += '<button class="cta" type="button" data-act="deepagain">남은 ' + starDeepKeys().length + '개 이어서 파헤치기</button>';
  }
  html += '<button class="btn-secondary" type="button" data-act="deepback">★ 보관함으로</button>';
  html += '<button class="btn-quiet" type="button" data-act="deephome">홈으로</button>';
  html += '</section>';
  el('app').innerHTML = html;
  el('app').querySelector('[data-act="deepback"]').addEventListener('click', function () { starDeep = null; renderStarList(); });
  el('app').querySelector('[data-act="deephome"]').addEventListener('click', function () { starDeep = null; renderHome(); });
  var ag = el('app').querySelector('[data-act="deepagain"]');
  if (ag) ag.addEventListener('click', startStarDeep);
}

/* ---------- 복습 목록 ---------- */
function renderReviewList() {
  UI.screen = 'reviewList';
  clearActionBar();
  setBack(renderHome);
  noteNav('reviewList');
  setDday();
  var nowMs = new Date().getTime();
  var b = reviewBuckets(nowMs);
  var hide = !!UI.hideMean;
  var html = '';
  html += '<section class="card">';
  html += '<p class="card-k">복습 목록</p>';
  html += '<p class="h2">지금 복습할 단어 <b>' + b.now.length + '개</b></p>';
  html += '<p class="muted">오늘 안에 다시 볼 단어 ' + b.today.length + '개 · 내일 이후 예정 ' + b.later.length + '개</p>';
  if (starCount()) {
    html += '<p class="note">★ 안 외워지는 단어 <b>' + starCount() + '개</b>는 복습에서 빼고 <b>보관함</b>에서만 외워요.</p>';
  }
  html += '<button class="cta" type="button" data-act="start-now"' + (b.now.length ? '' : ' disabled') + '>지금 복습 ' + b.now.length + '개 바로 시작</button>';
  if (b.now.length + b.today.length > b.now.length) {
    html += '<button class="btn-secondary" type="button" data-act="start-today">오늘 대기까지 미리 풀기 (' + (b.now.length + b.today.length) + '개)</button>';
  }
  html += '<button class="btn-quiet" type="button" data-act="toggle-mean">' + (hide ? '뜻 보기' : '뜻 가리기') + '</button>';
  var exN = knownList().length;
  if (exN) html += '<button class="btn-quiet" type="button" data-act="known-list">완전 외움(제외) 단어 ' + exN + '개 보기</button>';
  html += '</section>';
  html += listSectionHtml('지금 복습', b.now, hide, nowMs, '지금 복습할 단어가 없어요.');
  html += listSectionHtml('오늘 중 다시 볼 단어', b.today, hide, nowMs, '오늘 더 볼 단어가 없어요.', true);
  html += listSectionHtml('내일 이후 예정', b.later, hide, nowMs, '예정된 단어가 없어요.', true);
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button>';
  el('app').innerHTML = html;
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
  el('app').querySelector('[data-act="toggle-mean"]').addEventListener('click', function () {
    UI.hideMean = !UI.hideMean;
    renderReviewList();
  });
  var exBtn = el('app').querySelector('[data-act="known-list"]');
  if (exBtn) exBtn.addEventListener('click', renderKnownList);
  var startNow = el('app').querySelector('[data-act="start-now"]');
  if (startNow) startNow.addEventListener('click', function () {
    startKeySession(b.now, { fullKinds: true, label: '복습' });
  });
  var startToday = el('app').querySelector('[data-act="start-today"]');
  if (startToday) startToday.addEventListener('click', function () {
    startKeySession(b.now.concat(b.today), { fullKinds: true, label: '복습' });
  });
}

/* ---------- 틀린 단어 목록 ---------- */

/* ---------- 🏫 학교별 기출 단어 (실제 기출 2022~2026 5개년 · 동형 모의 제외) ----------
 * 데이터: school-words.json — 건국·숭실·홍익 실제 기출 지문·문항·보기를 세어
 * 어휘(동의어)/논리(빈칸 완성·문맥)/독해(지문 기반)/문법(어법)으로 나눈 순위예요.
 * 어휘·논리 순위는 출제 단어(밑줄·보기) 횟수를 우선해요. */
var SCHOOL_WORDS = null;
var schoolUi = { school: '건국대', cat: 'vocab', show: 100 };
var SCHOOL_CATS = [
  { id: 'vocab', label: '⭐ 어휘' },
  { id: 'logic', label: '논리' },
  { id: 'reading', label: '독해' },
  { id: 'grammar', label: '문법' },
  { id: 'all', label: '전체' }
];
var SCHOOL_CAT_KO = { vocab: '어휘', logic: '논리', reading: '독해', grammar: '문법' };

function renderSchoolWords() {
  UI.screen = 'schoolWords';
  clearActionBar();
  setBack(renderHome);
  noteNav('schoolWords');
  setDday();
  if (!SCHOOL_WORDS) {
    el('app').innerHTML = '<section class="card"><p class="muted center">학교별 기출 단어를 불러오는 중이에요…</p></section>';
    fetch('school-words.json?v=290').then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (data) {
      SCHOOL_WORDS = data;
      if (UI.screen === 'schoolWords') renderSchoolWords();
    }).catch(function () {
      if (UI.screen !== 'schoolWords') return;
      el('app').innerHTML = '<section class="card"><p class="h2">불러오지 못했어요</p>'
        + '<p class="muted">인터넷 연결을 확인하고 다시 열어 주세요.</p>'
        + '<button class="btn-secondary" type="button" data-act="home">홈으로</button></section>';
      el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
    });
    return;
  }
  var schools = Object.keys(SCHOOL_WORDS.schools || {});
  if (schools.indexOf(schoolUi.school) === -1) schoolUi.school = schools[0];
  var school = SCHOOL_WORDS.schools[schoolUi.school] || { cats: {} };
  var list = (school.cats && school.cats[schoolUi.cat]) || [];
  var catItems = (SCHOOL_WORDS.meta && SCHOOL_WORDS.meta.cat_items
    && SCHOOL_WORDS.meta.cat_items[schoolUi.school]) || {};
  var shown = list.slice(0, schoolUi.show);
  /* 단어장 미수록 단어도 학교 공부에서는 그대로 공부할 수 있게 임시 항목을 만들어요.
   * (가치 있는 미수록어는 단어장에도 추가했지만, 순위 하위 단어도 공부는 돼야 해요) */
  list.forEach(function (r) {
    if (!BY_WORD[r.w] && r.mean) {
      var tmp = { w: r.w, pos: '', mean: r.mean, ms: [], tip: '', assoc: '', der: '', ex: '', ko: '', syn: [], ant: [], src: ['school'], rank: 9999, z: 0, num: 0 };
      BY_WORD[r.w] = tmp; WORDS.push(tmp);
    }
  });
  var studyRows = list.filter(function (r) { return BY_WORD[r.w] && BY_WORD[r.w].mean && !isKnown(r.w) && !isPerfect(r.w); }).slice(0, 50);
  var studyKeys = studyRows.map(function (r) { return r.w; });

  var html = '<section class="card">';
  html += '<p class="card-k">🏫 학교별 기출 단어</p>';
  html += '<p class="h2">' + esc(schoolUi.school) + ' ' + esc(SCHOOL_CAT_KO[schoolUi.cat] || '전체') + ' 기출 단어</p>';
  html += '<p class="note">실제 기출 기준 · 2022~2026학년도 5개년 · 동형 모의고사 제외'
    + (schoolUi.school === '국민대' ? ' · 국민대는 실제 기출 원문이 공개되지 않아 아직 데이터가 없어요.' : '') + '. '
    + '어휘=동의어, 논리=빈칸 완성·문맥, 독해=지문 기반, 문법=어법이에요. '
    + '어휘·논리 순위는 출제 단어(밑줄·보기) 횟수 우선, 나머지는 등장 횟수 순이에요.</p>';
  html += '<div class="seg" role="group" aria-label="학교 선택">';
  schools.forEach(function (name) {
    html += '<button type="button" data-school="' + esc(name) + '" aria-pressed="'
      + (schoolUi.school === name ? 'true' : 'false') + '">' + esc(name) + '</button>';
  });
  html += '</div>';
  html += '<div class="seg dense wrap" role="group" aria-label="부분 선택" style="margin-top:8px">';
  SCHOOL_CATS.forEach(function (c) {
    var n = c.id === 'all' ? '' : ' ' + fmt(catItems[c.id] || 0) + '문항';
    html += '<button type="button" data-schoolcat="' + c.id + '" aria-pressed="'
      + (schoolUi.cat === c.id ? 'true' : 'false') + '">' + c.label + n + '</button>';
  });
  html += '</div>';
  if (studyKeys.length) {
    html += '<button class="cta" type="button" data-act="school-study" style="margin-top:12px">'
      + '✍️ 뜻 직접 쓰기로 공부하기 (상위 ' + studyKeys.length + '개)</button>';
    html += '<div class="btn-row2">'
      + '<button class="btn-secondary" type="button" data-act="school-spell">⌨️ 글쓰기 · 단어 적기</button>'
      + '<button class="btn-secondary" type="button" data-act="school-mc">👆 4지선다로 풀기</button></div>';
    html += '<p class="note">처음에는 영어 단어만 나와요. 틀리면 암기팁과 함께 다시 나오고, 맞출 때까지 반복해요.'
      + (isTqTouch() ? ' 지금 👆 손쉬운 사용이 켜져 있어 뜻 직접 쓰기도 4지선다로 나와요.' : '') + '</p>';
  } else if (!list.length) {
    html += '<p class="note warn">' + (school.note ? esc(school.note) : '이 부분은 실제 기출 문항이 없어요.')
      + ' 다른 부분이나 다른 학교를 골라 주세요.</p>';
  }
  html += '</section>';

  html += '<section class="card tight">';
  html += '<p class="card-k">' + esc(schoolUi.school) + ' · ' + esc(SCHOOL_CAT_KO[schoolUi.cat] || '전체')
    + ' <span class="cnt">' + fmt(list.length) + '개 중 ' + fmt(shown.length) + '개</span></p>';
  html += '<div class="wlist">';
  shown.forEach(function (r, i) {
    var entry = BY_WORD[r.w];
    var badges = '';
    ['vocab', 'logic', 'reading', 'grammar'].forEach(function (c) {
      if (r.cats && r.cats[c]) badges += '<span class="cnt">' + SCHOOL_CAT_KO[c] + ' ' + r.cats[c] + '</span> ';
    });
    var status = isPerfect(r.w) ? '✨ 완전 외움' : (isKnown(r.w) ? '✅ 안다' : '');
    html += '<div class="wrow">'
      + '<div class="wrow-top"><span class="cnt">' + (i + 1) + '</span> <span class="ww">' + esc(r.w) + '</span>'
      + speakBtn(r.w)
      + '<span class="stars">' + (status ? esc(status) + ' ' : '')
      + (r.secondary ? '다른 뜻 주의 · ' : '') + (r.inVocab ? '단어장 수록' : '단어장 미수록') + '</span></div>'
      + '<div class="wm">' + esc(r.mean || (entry && entry.mean) || '뜻 정보 없음') + '</div>'
      + '<div class="we">이 학교 전체 ' + fmt(r.total) + '회 · ' + fmt(r.exams) + '개 시험 등장'
      + (r.vocabExam ? ' · ⭐ 어휘 출제(밑줄·보기) ' + fmt(r.vocabExam) + '회' : '')
      + (r.underlined ? ' · 밑줄 ' + fmt(r.underlined) + '회' : '') + '</div>'
      + '<div class="we">' + badges + '</div>'
      + (entry && entry.assoc ? '<div class="we">💡 ' + esc(entry.assoc) + '</div>' : '')
      + '</div>';
  });
  html += '</div>';
  if (list.length > shown.length) {
    html += '<button class="btn-secondary" type="button" data-act="school-more">더 보기 ('
      + fmt(list.length - shown.length) + '개 남음)</button>';
  }
  html += '</section>';
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button>';
  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
  el('app').querySelectorAll('[data-school]').forEach(function (b) {
    b.addEventListener('click', function () {
      schoolUi.school = b.getAttribute('data-school');
      schoolUi.show = 100;
      renderSchoolWords();
    });
  });
  el('app').querySelectorAll('[data-schoolcat]').forEach(function (b) {
    b.addEventListener('click', function () {
      schoolUi.cat = b.getAttribute('data-schoolcat');
      schoolUi.show = 100;
      renderSchoolWords();
    });
  });
  var more = el('app').querySelector('[data-act="school-more"]');
  if (more) more.addEventListener('click', function () { schoolUi.show += 100; renderSchoolWords(); });
  var study = el('app').querySelector('[data-act="school-study"]');
  if (study) study.addEventListener('click', function () {
    startKeySession(studyKeys, { label: schoolUi.school + ' 기출 단어', keepKeys: true, fullKinds: true });
  });
  var mcBtn = el('app').querySelector('[data-act="school-mc"]');
  if (mcBtn) mcBtn.addEventListener('click', function () {
    startKeySession(studyKeys, { label: schoolUi.school + ' 기출 단어', keepKeys: true, fullKinds: true, answerMode: 'mc' });
  });
  var spellBtn = el('app').querySelector('[data-act="school-spell"]');
  if (spellBtn) spellBtn.addEventListener('click', function () {
    startPreTest('spell', studyRows.map(function (r) { return BY_WORD[r.w]; }),
      schoolUi.school + ' 기출 단어 · 단어 적기', true);
  });
}

function renderWrongList(filter) {
  UI.screen = 'wrongList';
  clearActionBar();
  setBack(renderHome);
  noteNav('wrongList');
  setDday();
  var f = filter || UI.wrongFilter || 'all';
  UI.wrongFilter = (f === 'focus') ? 'focus' : 'all';
  var all = wrongList(1).filter(inRangeKey);   /* 목록도 고른 난이도·배경지식 28 범위 안의 틀린 단어만 보여요 */
  var focus = wrongList(LEECH_FAILS).filter(inRangeKey);
  var keys = UI.wrongFilter === 'focus' ? focus : all;
  var hide = !!UI.hideMean;
  var html = '<section class="card">';
  html += '<p class="card-k">틀린 단어</p>';
  html += '<p class="h2">' + keys.length + '개 모았어요</p>';
  html += '<div class="seg" role="group" aria-label="틀린 단어 필터">';
  html += '<button type="button" data-wrong="all" aria-pressed="' + (UI.wrongFilter === 'all' ? 'true' : 'false') + '">전체 ' + all.length + '개</button>';
  html += '<button type="button" data-wrong="focus" aria-pressed="' + (UI.wrongFilter === 'focus' ? 'true' : 'false') + '">집중 관리 ' + focus.length + '개</button>';
  html += '</div>';
  html += '<p class="note">' + (UI.wrongFilter === 'focus'
    ? '3번 이상 틀린 단어예요. 한 번 더 틀리면 이 목록에 쌓여요.'
    : '한 번이라도 틀린 단어를 모두 모았어요. 틀린 횟수가 많은 순서예요.')
    + (starCount() ? ' ★ 담아둔 단어는 보관함에서 따로 외워요.' : '') + '</p>';
  html += '<button class="cta" type="button" data-act="drill"' + (keys.length ? '' : ' disabled') + '>틀린 단어 ' + keys.length + '개 바로 풀기</button>';
  if (keys.length > 10) {
    html += '<button class="btn-secondary" type="button" data-act="drill10">가장 많이 틀린 10개만 풀기</button>';
  }
  html += '<button class="btn-quiet" type="button" data-act="toggle-mean">' + (hide ? '뜻 보기' : '뜻 가리기') + '</button>';
  html += '</section>';
  html += listSectionHtml('틀린 단어', keys, hide, new Date().getTime(), '틀린 단어가 없어요. 아주 좋아요.');
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button>';
  el('app').innerHTML = html;
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
  el('app').querySelector('[data-act="toggle-mean"]').addEventListener('click', function () {
    UI.hideMean = !UI.hideMean;
    renderWrongList();
  });
  el('app').querySelectorAll('[data-wrong]').forEach(function (b) {
    b.addEventListener('click', function () { renderWrongList(b.getAttribute('data-wrong')); });
  });
  var drill = el('app').querySelector('[data-act="drill"]');
  if (drill) drill.addEventListener('click', function () { startKeySession(keys, { label: '틀린 단어 연습' }); });
  var drill10 = el('app').querySelector('[data-act="drill10"]');
  if (drill10) drill10.addEventListener('click', function () { startKeySession(keys.slice(0, 10), { label: '틀린 단어 연습' }); });
}

/* ---------- 완전 외움(제외) 단어 목록 · 되돌리기 ---------- */
function renderKnownList() {
  UI.screen = 'knownList';
  clearActionBar();
  setBack(renderHome);
  noteNav('knownList');
  setDday();
  var keys = knownList();
  var html = '<section class="card">';
  html += '<p class="card-k">✅ 아는 단어 <span class="cnt">' + keys.length + '개</span></p>';
  html += '<p class="h2">' + keys.length + '개는 다시 내지 않아요</p>';
  html += '<p class="muted"><b>안다</b>(<kbd>9</kbd>)를 누른 단어예요. 실력 확인·오늘 공부·복습·빠른 퀴즈·먼저 외우기 어디에도 나오지 않아요. 실수로 뺐다면 <b>다시 넣기</b>로 다시 출제에 넣어요.</p>';
  html += '<p class="note">📕 모르는 단어·★ 안 외워지는 단어와는 따로 모여요.</p>';
  html += '<div class="btn-row2">';
  html += '<button class="btn-secondary" type="button" data-act="to-unknown">📕 모르는 단어 (' + fmt(unknownBoxCount()) + ')</button>';
  html += '<button class="btn-secondary" type="button" data-act="to-star">★ 안 외워짐 (' + fmt(starCount()) + ')</button>';
  html += '</div>';
  var perf = perfectList();
  if (perf.length) html += '<p class="note" style="margin-top:12px;position:relative;z-index:5;">✨ 완벽으로 뺀 단어 ' + perf.length + '개: ' + perf.map(function (k) { return esc(BY_WORD[k].w); }).join(', ') + '</p>';
  if (keys.length) html += '<button class="cta" type="button" data-act="known-quiz" style="margin-top:12px;position:relative;z-index:5;">✅ 아는 단어 4지선다 (' + keys.length + '개)</button>';
  html += '</section>';
  if (keys.length) {
    html += '<section class="card tight"><div class="wlist">';
    keys.forEach(function (k) {
      var e = BY_WORD[k];
      if (!e) return;
      html += wordRowHtml(e, null, { action: '<button class="mini" type="button" data-unmark="' + esc(k) + '">되돌리기</button>' });
    });
    html += '</div></section>';
  }
  html += '<button class="btn-secondary" type="button" data-act="home">홈으로</button>';
  el('app').innerHTML = html;
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
  var tu = el('app').querySelector('[data-act="to-unknown"]');
  if (tu) tu.addEventListener('click', renderUnknownBox);
  var ts = el('app').querySelector('[data-act="to-star"]');
  if (ts) ts.addEventListener('click', renderStarList);
  var kq = el('app').querySelector('[data-act="known-quiz"]');
  if (kq) kq.addEventListener('click', function () {
    var entries = shuffle(knownList().map(function (k) { return BY_WORD[k]; }).filter(Boolean));
    startPreTest('mean', entries, '✅ 아는 단어 4지선다', false);
  });
  el('app').querySelectorAll('[data-unmark]').forEach(function (b) {
    b.addEventListener('click', function () {
      unmarkKnown(b.getAttribute('data-unmark'));
      toast('다시 출제에 넣었어요');
      renderKnownList();
    });
  });
}

/* ---------- 📕 모르는 단어 — 먼저 외우기 '모른다'(0)로 따로 담은 단어만 공부 ----------
 * ★ 안 외워지는 단어(state.star)와 ✅ 아는 단어(state.known)와는 별개예요.
 * 여기 단어는 일반 복습·새 단어·먼저 외우기·빠른 퀴즈에 나오지 않고 이 화면에서만 나와요.
 * 공부하다 '안다'를 누르면 ✅ 아는 단어로 옮겨지고 이 칸에서 빠져요. */
function renderUnknownBox() {
  UI.screen = 'unknownList';
  clearActionBar();
  setBack(renderHome);
  noteNav('unknownList');
  setDday();
  var keys = unknownBoxKeys();
  var unkWant = unkQuizCount();                 /* 30 · 100 · 'all' */
  var unkN = unkWant === 'all' ? keys.length : Math.min(unkWant, keys.length);
  var unkCapped = unkWant !== 'all' && keys.length < unkWant;
  var html = '<section class="card">';
  html += '<p class="card-k">📕 모르는 단어 <span class="cnt">' + keys.length + '개</span></p>';
  html += '<p class="h2">' + (keys.length ? keys.length + '개만 따로 모았어요' : '아직 담아둔 단어가 없어요') + '</p>';
  html += '<p class="muted">먼저 외우기에서 <b>모른다(<kbd>0</kbd>)</b>를 누른 단어예요. 일반 복습·새 단어·빠른 퀴즈에는 나오지 않고 <b>여기서만</b> 공부해요. 공부하며 <b>안다</b>를 누르면 ✅ 아는 단어로 옮겨져요.</p>';
  if (keys.length) {
    html += '<p class="note">추천 순서 — <b>① 암기카드</b>로 연상 익히기 → <b>② 뜻 쓰기</b>로 맞출 때까지 떠올리기 → <b>③ 4지선다</b>로 가볍게 확인하기</p>';
    html += '<button class="cta" type="button" data-act="unk-cards">① 📕 암기카드로 외우기 (' + fmt(keys.length) + '개)</button>';
    html += '<p class="card-k" style="margin-top:14px">문제 수</p>';
    html += '<div class="seg dense" role="group" aria-label="모르는 단어 문제 수">';
    [30, 100, 'all'].forEach(function (v) {
      html += '<button type="button" data-unkcount="' + v + '" aria-pressed="' + (String(unkWant) === String(v) ? 'true' : 'false') + '">'
        + (v === 'all' ? '전체' : v + '문제') + '</button>';
    });
    html += '</div>';
    if (unkCapped) html += '<p class="note">모르는 단어 ' + keys.length + '개 — ' + unkN + '문제</p>';
    else if (unkWant === 'all') html += '<p class="note">모르는 단어 ' + keys.length + '개 — 전체 ' + unkN + '문제</p>';
    html += '<div class="btn-row2" style="margin-top:10px">';
    html += '<button class="btn-secondary" type="button" data-act="unk-quiz" data-mode="write">② ✍️ 뜻 쓰기 ' + unkN + '문제</button>';
    html += '<button class="btn-secondary" type="button" data-act="unk-quiz" data-mode="mean">③ 4지선다 ' + unkN + '문제</button>';
    html += '</div>';
    html += '<p class="note">공부 화면에서 <kbd>/</kbd>를 누르면 정답 없이 <b>암기팁(연상)만</b> 볼 수 있어요.</p>';
  } else {
    html += '<p class="note">먼저 외우기에서 <b><kbd>0</kbd> 모른다</b>를 누르면 그 단어가 이 칸에 담겨요.</p>';
  }
  html += '<button class="btn-quiet" type="button" data-act="home">홈으로</button>';
  html += '</section>';
  if (keys.length) {
    html += '<section class="card tight">';
    html += '<p class="card-k">담아둔 단어 <span class="cnt">' + keys.length + '개</span></p><div class="wlist">';
    keys.forEach(function (k) {
      var e = BY_WORD[k];
      if (!e) return;
      html += '<div class="wrow">'
        + '<div class="wrow-top"><span class="ww">' + esc(e.w) + '</span>' + speakBtn(e.w) + '<span class="stars">' + starsHtml(state.prog[k]) + '</span></div>'
        + '<div class="wm">' + esc(e.mean) + '</div>'
        + (e.assoc ? '<div class="we">💡 ' + esc(e.assoc) + '</div>' : '')
        + '<div class="row-mini">'
        + '<button class="mini" type="button" data-unkknown="' + esc(k) + '">✅ 안다로 빼기</button>'
        + '<button class="mini" type="button" data-unkdel="' + esc(k) + '">목록에서 빼기</button>'
        + '</div>'
        + '</div>';
    });
    html += '</div></section>';
  }
  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelector('[data-act="home"]').addEventListener('click', renderHome);
  var cb = el('app').querySelector('[data-act="unk-cards"]');
  if (cb) cb.addEventListener('click', startUnknownCards);
  el('app').querySelectorAll('[data-act="unk-quiz"]').forEach(function (b) {
    b.addEventListener('click', function () { startUnknownQuiz(b.getAttribute('data-mode')); });
  });
  el('app').querySelectorAll('[data-unkcount]').forEach(function (b) {
    b.addEventListener('click', function () {
      var v = b.getAttribute('data-unkcount');
      state.unkQuizCount = v === 'all' ? 'all' : parseInt(v, 10);
      saveState(state);
      renderUnknownBox();
    });
  });
  el('app').querySelectorAll('[data-unkknown]').forEach(function (b) {
    b.addEventListener('click', function () {
      var k = b.getAttribute('data-unkknown');
      removeUnknownBox(k);
      markKnown(k);
      toast('✅ 아는 단어로 옮겼어요 · ' + (BY_WORD[k] ? BY_WORD[k].w : k));
      renderUnknownBox();
    });
  });
  el('app').querySelectorAll('[data-unkdel]').forEach(function (b) {
    b.addEventListener('click', function () {
      var k = b.getAttribute('data-unkdel');
      removeUnknownBox(k);
      toast('목록에서 뺐어요 · ' + (BY_WORD[k] ? BY_WORD[k].w : k));
      renderUnknownBox();
    });
  });
}
/* 📕 모르는 단어 암기카드 — 먼저 외우기와 같은 흐름(연상 먼저 → 뒤집기 → 모른다/안다) */
function startUnknownCards() {
  var keys = unknownBoxKeys().filter(function (k) { return !isKnown(k); });
  if (!keys.length) { toast('담아둔 단어가 없어요'); return; }
  startPreStudy(keys.map(function (k) { return BY_WORD[k]; }).filter(Boolean),
    { label: '📕 모르는 단어', source: 'unknownBox', back: renderUnknownBox });
}
/* 📕 모르는 단어만으로 뜻 쓰기·4지선다 — 문제 수는 30·100·전체에서 고른 값 */
function unkQuizCount() {
  var v = state && state.unkQuizCount;
  if (v === 'all' || v === 100 || v === 30) return v;
  return 30;                      /* 기본 30문제 */
}
function startUnknownQuiz(mode) {
  var keys = unknownBoxKeys().filter(function (k) { return !isKnown(k); });
  if (!keys.length) { toast('담아둔 단어가 없어요'); return; }
  var want = unkQuizCount();
  var n = want === 'all' ? keys.length : Math.min(want, keys.length);
  var es = keys.slice(0, n).map(function (k) { return BY_WORD[k]; }).filter(Boolean);
  startPreTest(mode === 'mean' ? 'mean' : 'write', es, '📕 모르는 단어', mode !== 'mean');   /* 뜻 쓰기만 맞출 때까지 다시 나와요 (4지선다는 제외) */
}

/* ---------- 키보드 단축키 (리스너는 한 번만 붙여요) ---------- */
/* 스페이스바: 아이패드 Safari + 외장 키보드에서는 key가 ' ', code가 'Space'로 와요. 둘 다 잡아요. */
function isSpaceKey(e) {
  return e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar' || e.keyCode === 32;
}
/* 피드백(정답·해설)이 뜬 뒤 '다음 →'로 넘어가는 키: Space · Enter · → */
function isAdvanceKey(e) {
  return e.key === 'Enter' || e.key === 'ArrowRight' || e.key === 'Right'
    || e.code === 'Enter' || e.code === 'NumpadEnter' || isSpaceKey(e);
}
/* '9' = 완전 외움 · 제외 (상단 숫자 9와 넘패드 9 둘 다) */
function isExcludeKey(e) {
  return e.key === '9' || e.code === 'Digit9' || e.code === 'Numpad9';
}
/* '0' = ★ 안 외워지는 단어 담기/해제 (상단 숫자 0과 넘패드 0 둘 다) */
function isStarKey(e) {
  return e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0';
}
/* '/' = 💡 암기팁(연상)만 보기 — '.' 몰라요 바로 옆 키. 보조로 8도 받아요. */
function isAssocSlashKey(e) {
  return e.key === '/' || e.code === 'Slash' || e.code === 'NumpadDivide';
}
function isAssocKey(e) {
  return isAssocSlashKey(e) || e.key === '8' || e.code === 'Digit8' || e.code === 'Numpad8';
}

/* ---------- 💡 암기팁(연상)만 보기 ----------
 * 연상(entry.assoc) 하나만 보여 줘요. 정답(mean)·어원(tip)·파생어·예문·평가 버튼은 절대 같이 나오지 않아요. */
/* 암기팁 속 뜻 단어를 가려요 — 정답 맞추기 전 스포 방지 */
function maskMeaningInAssoc(entry, a) {
  /* 정답 구간 가리기: 대표 뜻·다른 뜻뿐 아니라 동의어 뜻으로 풀어 쓴 부분도 스포라서 함께 가려요.
   * (예: condone 팁 '눈감아 준다'는 대표 뜻 '묵인하다'가 아니라 동의어 overlook의 뜻이에요)
   * 정의형 팁도 예외 없이 가려요 — 뜻 단어가 그대로 보이면 답이 새요. */
  var senses = [entry && entry.mean].concat((entry && entry.ms) || []);
  ((entry && entry.syn) || []).forEach(function (sy) {
    if (Array.isArray(sy) && sy[1]) senses.push(sy[1]);
    else if (typeof sy === 'string') senses.push(sy);
  });
  var stop = { '있다': 1, '있는': 1, '없는': 1, '같은': 1, '하는': 1, '되는': 1, '위한': 1,
    '대한': 1, '관한': 1, '매우': 1, '아주': 1, '정도': 1, '사람': 1, '상태': 1, '경우': 1, '모습': 1 };
  var cands = {};
  senses.forEach(function (m) {
    String(m || '').replace(/\([^)]*\)/g, ' ').split(/[·,\/\s]+/).forEach(function (t) {
      t = t.replace(/[^가-힣]/g, '');
      if (t.length < 2 || stop[t]) return;
      cands[t] = 1;
      var stem = t.replace(/(하다|되다|이다|적인|적|스럽게|스러|한|히|다)$/, '');
      if (stem.length >= 2 && !stop[stem]) cands[stem] = 1;
      if (t.length >= 3) cands[t.slice(0, -1)] = 1;
      if (t.length >= 4) cands[t.slice(0, 3)] = 1;
    });
  });
  Object.keys(cands).sort(function (x, y) { return y.length - x.length; }).forEach(function (t) {
    a = a.split(t).join('○'.repeat(Math.min(t.length, 4)));
  });
  return a;
}
function assocOnlyHtml(entry) {
  var a = (entry && entry.assoc) ? String(entry.assoc) : '';
  if (!a) return '<div class="assoc-tip none"><b>💡 암기팁</b><span>이 단어는 암기팁이 없어요</span></div>';
  return '<div class="assoc-tip"><b>💡 암기팁(연상) · 뜻은 가렸어요</b><span>' + esc(maskMeaningInAssoc(entry, a)) + '</span></div>';
}
function tipToggleBtnHtml() {
  return '<button class="tip-toggle" type="button" id="tip-toggle" aria-pressed="false">'
    + '<span class="tt-lbl">💡 암기팁만 보기</span> <kbd>/</kbd></button>';
}
function tipBoxHtml(boxId) {
  return '<div class="tip-box" id="' + boxId + '" data-open="0" hidden></div>';
}
/* 화면을 다시 그리지 않고 암기팁 상자만 켜고 꺼요 — 입력창 포커스·적던 답이 그대로 남아요. */
function toggleAssocOnly(boxId, entry) {
  var box = el(boxId);
  if (!box) return false;
  var open = box.getAttribute('data-open') === '1';
  var btn = el('tip-toggle');
  var lbl = btn ? btn.querySelector('.tt-lbl') : null;
  if (open) {
    box.innerHTML = '';
    box.hidden = true;
    box.setAttribute('data-open', '0');
    if (btn) btn.setAttribute('aria-pressed', 'false');
    if (lbl) lbl.textContent = '💡 암기팁만 보기';
    return true;
  }
  box.innerHTML = assocOnlyHtml(entry);
  box.hidden = false;
  box.setAttribute('data-open', '1');
  if (btn) btn.setAttribute('aria-pressed', 'true');
  if (lbl) lbl.textContent = '💡 암기팁 닫기';
  return true;
}
/* 지금 화면이 '암기팁만 보기'를 받아 줄 수 있는지 — 퀴즈 화면까지 넓게 */
function assocAnyEntry() {
  if (UI.answered) return null;
  if (UI.screen === 'card' && session) {
    var c = currentCard();
    return c ? c.word : null;
  }
  if (UI.screen === 'quiz' && quiz) {
    var q = quizItem(quiz.idx);
    return q ? q.entry : null;
  }
  if (UI.screen === 'diag' && diag) {
    return diag.words[diag.idx] || null;
  }
  if (UI.screen === 'confDrill' && confDrill) {
    var ck = confDrill.queue[confDrill.idx];
    return ck ? BY_WORD[String(ck).toLowerCase()] || null : null;
  }
  if (UI.screen === 'prefixQuiz' && prefixQuiz) {
    var pq = prefixQuiz.queue[prefixQuiz.idx];
    return pq && pq.target ? BY_WORD[String(pq.target.w).toLowerCase()] || null : null;
  }
  if (UI.screen === 'starDeep' && starDeep) {
    var sk = starDeep.keys[starDeep.idx];
    return sk ? BY_WORD[sk] || null : null;
  }
  return null;
}
/* 카드·퀴즈는 카드 안 상자로, 나머지 퀴즈 화면은 화면 위에 잠깐 뜨는 상자로 보여 줘요 */
function openAssocTip(entry) {
  var boxId = UI.screen === 'quiz' ? 'quiz-tip-box' : (UI.screen === 'card' ? 'card-tip-box' : '');
  if (boxId && el(boxId)) { toggleAssocOnly(boxId, entry); return true; }
  toggleAssocOverlay(entry);
  return true;
}
/* 다른 퀴즈 화면용 — 화면을 다시 그리지 않고 상자만 띄우고 닫아요. 연상만 나옵니다. */
function toggleAssocOverlay(entry) {
  var box = el('assoc-overlay');
  if (box) {
    if (box.parentNode) box.parentNode.removeChild(box);
    return;
  }
  box = document.createElement('div');
  box.id = 'assoc-overlay';
  box.className = 'assoc-overlay';
  box.setAttribute('role', 'status');
  box.innerHTML = assocOnlyHtml(entry) + '<button class="ao-close" type="button">닫기 <kbd>/</kbd></button>';
  box.addEventListener('click', function () { if (box.parentNode) box.parentNode.removeChild(box); });
  document.body.appendChild(box);
}
/* 답을 적는 중이어도 입력창이 비어 있으면 9는 단축키로 봐요 (쓰던 답을 방해하지 않게) */
function answerBoxEmpty() {
  var inp = el('answer');
  return !inp || !String(inp.value || '').trim();
}
/* '다음'으로 넘어가요. 키를 누르고 있어 반복 입력(e.repeat)돼도 한 문제만 넘어가요. */
function advanceAnswered(e) {
  e.preventDefault();
  if (e.repeat) return true;
  if (UI.nextFn) UI.nextFn();
  return true;
}
function onKeyDown(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  var k = e.key;
  var tag = ((e.target && e.target.tagName) || '').toLowerCase();
  var typing = tag === 'input' || tag === 'textarea';
  var space = isSpaceKey(e);
  if (k === 'Escape' && el('exam-sheet')) { closeExamSheet(); return; }

  /* 🎧 연속 듣기: Space·Enter 일시정지/계속 · Esc 나가기 (다른 단축키는 받지 않아요) */
  if (UI.screen === 'listen') {
    if (k === 'Escape') { e.preventDefault(); if (!e.repeat) goBack(); return; }
    if (isSpaceKey(e) || k === 'Enter') { e.preventDefault(); if (!e.repeat) listenToggle(); return; }
    return;
  }

  /* 💡 '/' 또는 8 = 암기팁(연상)만 보기 — 정답·보기·평가 버튼 없이 연상만 토글해요.
   * '/'는 입력창에 포커스가 있어도 글자가 안 들어가고 바로 토글, 8은 입력창이 빈 칸일 때만 받아요. */
  if (isAssocKey(e)) {
    if (UI.screen === 'pre' && pre) {
      var pcs = pre.cards[pre.idx];
      if (pcs && !pcs.flip) { e.preventDefault(); if (!e.repeat) preToggleHint(); return; }
    } else if (UI.screen === 'subCard' && subCard) {
      var scs = subCard.cards[subCard.idx];
      if (scs && !subCard.flip) { e.preventDefault(); if (!e.repeat) subToggleHint(); return; }
    } else if (isAssocSlashKey(e) || !typing || answerBoxEmpty()) {
      var aEntry = assocAnyEntry();
      if (aEntry) {
        e.preventDefault();
        if (!e.repeat) openAssocTip(aEntry);
        return;
      }
    }
  }

  /* 0 = ★ 안 외워지는 단어 담기/해제 — 담기만 하고 지금 흐름은 끊지 않아요.
   * 뜻 적기 입력창에 글자를 쓰는 중이면 숫자 0은 그대로 입력돼요. */
  if (isStarKey(e) && UI.screen !== 'pre' && currentStarKey() && !(typing && !answerBoxEmpty())) {
    e.preventDefault();
    if (!e.repeat) toggleStarCurrent();
    return;
  }

  /* 🃏 심플 암기카드: Space/Enter/→ 뒤집기 · 9 안다 · 0 모른다 */
  if (UI.screen === 'flashcard' && FC && FC.cur) {
    if (isExcludeKey(e)) { e.preventDefault(); if (!e.repeat) fcRate('known'); return; }
    if (isStarKey(e)) { e.preventDefault(); if (!e.repeat) fcRate('unknown'); return; }
    if (isSpaceKey(e) || k === 'Enter' || k === 'ArrowRight' || k === 'ArrowDown') {
      e.preventDefault();
      if (e.repeat) return;
      if (!FC.flip) fcFlip(); else fcMove(1);
      return;
    }
    if (k === 'ArrowLeft' || k === 'ArrowUp') { e.preventDefault(); if (!e.repeat) fcMove(-1); return; }
    return;
  }

  /* 🧩 암기팁 빈칸: Enter 확인/다음 · 0 모른다 · 9 안다 · / 어원 · Space 다음 */
  if (document.getElementById('ai-sheet-bg')) return;
  if (document.getElementById('flag-sheet-bg')) return;
  if (UI.screen === 'tipQuiz' && TIPQ && TIPQ.cur) {
    /* 아이패드 한글 IME: 마지막 음절이 아직 조합 중일 때 Enter·9·0·Space를 누르면
     * 조합 확정이 늦게 도착해, 그 글자가 다음 카드 빈칸 맨 앞에 찍혀요(예: '다도전').
     * 그래서 조합 중에는 바로 넘어가지 않고, 조합이 끝난 뒤(compositionend)에
     * 같은 동작을 실행해요. 확정 글자는 옛 입력창에 들어가고, 넘어갈 때 비워져요. */
    if (k === 'Process' || e.isComposing || e.keyCode === 229) {
      if (!e.repeat && k === 'Enter') {
        TQ_IME_STALE = true;
        tqDeferUntilImeEnd(function () {
          if (TIPQ.phase === 'ask') tqSubmit(); else tqNext(true);
        }, 'Enter');
      } else if (!e.repeat && isExcludeKey(e) && (TIPQ.phase !== 'ask' || !typing || tqInputEmpty())) {
        TQ_IME_STALE = true;
        tqDeferUntilImeEnd(function () { tqKnow(); }, '9');
      } else if (!e.repeat && isStarKey(e)) {
        TQ_IME_STALE = true;
        tqDeferUntilImeEnd(function () { tqDontKnow(); }, '0');
      } else if (!e.repeat && space && TIPQ.phase !== 'ask') {
        TQ_IME_STALE = true;
        tqDeferUntilImeEnd(function () { tqNext(true); }, ' ');
      }
      return;   /* 조합 확정 자체는 IME가 하게 둬요 (preventDefault 하지 않음) */
    }
    /* 조합 확정 뒤 늦게 도착한 같은 키가 한 번 더 동작하지 않게 걸러요 */
    if (tqConsumeSuppressedKey(k)) { e.preventDefault(); return; }
    /* 9 = 안다 · ✅ 아는 단어로, 0 = 모른다 · 📕 모르는 단어로 — 다른 화면과 통일 */
    if (isExcludeKey(e) && (TIPQ.phase !== 'ask' || !typing || tqInputEmpty())) { e.preventDefault(); if (!e.repeat) tqKnow(); return; }
    if (isStarKey(e)) { e.preventDefault(); if (!e.repeat) tqDontKnow(); return; }
    if (isAssocSlashKey(e)) { e.preventDefault(); if (!e.repeat) tqToggleTip(); return; }
    if (k === '5' && (TIPQ.phase !== 'ask' || !typing || tqInputEmpty())) { e.preventDefault(); if (!e.repeat) tqAgain(); return; }
    if (k === '7') { e.preventDefault(); if (!e.repeat && TIPQ.phase === 'ask') tqHint(); return; }
    if (k === '8') { e.preventDefault(); if (!e.repeat && TIPQ.phase === 'ask') tqReveal(false); return; }
    /* 한글 자판에서 x는 'ㅌ'이라 빈칸에 치는 글자와 겹쳐요.
     * 그래서 오류 표시는 [ ] 키에만 걸어요 — [ 와 ] 둘 다 표시/해제(토글)예요. */
    if (k === '[' || k === ']') {
      e.preventDefault();
      if (e.repeat) return;
      try {
        var _fb1 = el('tq-flag');
        if (_fb1 && typeof _fb1.click === 'function') _fb1.click();
        else if (TIPQ && TIPQ.cur) {
          var _L = (state.flagTips = state.flagTips || {});
          if (_L[TIPQ.cur.w]) delete _L[TIPQ.cur.w]; else _L[TIPQ.cur.w] = (TIPQ.cur.raw || '');
          saveState(state);
          toast(_L[TIPQ.cur.w] ? '⚠️ 표시했어요' : '표시를 풀었어요');
        }
      } catch (err) { toast('오류 표시는 ⚠️ 버튼으로 눌러 주세요'); }
      return;
    }
    /* 아이패드 한글 IME: 조합 중에 누른 Enter는 조합 확정과 함께 늦게 도착해서,
     * 그 사이 남은 글자가 다음 카드 빈칸에 찍히는 일이 있어요. 그 Enter를 표시해 두고
     * 새 카드에서 한 번 걸러요. */
    if (k === 'Enter' && (e.isComposing || e.keyCode === 229)) TQ_IME_STALE = true;
    if (k === 'Process' || e.isComposing || e.keyCode === 229) return;   /* 한글 조합 중에는 건드리지 않아요 */
    if (k === 'Enter') {
      e.preventDefault();
      if (e.repeat) return;
      /* 정답을 본 뒤 Enter 한 번이면 다음 카드로 넘어가고, 그 자리에서 바로 다음 빈칸에
       * 타이핑할 수 있게 해요 (focus는 이 키 이벤트 안에서 동기적으로 — iOS 키보드 유지) */
      if (TIPQ.phase === 'ask') tqSubmit(); else tqNext(true);
      return;
    }
    if (space) {
      if (typing && TIPQ.phase === 'ask') return;   /* 입력창에서는 띄어쓰기 그대로 */
      e.preventDefault();
      if (!e.repeat && TIPQ.phase !== 'ask') tqNext(true);
      return;
    }
    return;
  }

  /* 먼저 외우기: Space/Enter/→ 뒤집기, 9 안다 · 0 모른다 */
  if (UI.screen === 'pre' && pre) {
    var pc = pre.cards[pre.idx];
    if (!pc) return;
    if (k === '[' || k === ']') { e.preventDefault(); if (!e.repeat) preToggleFlag(); return; }
    /* 9 = 안다 · ✅ 아는 단어로, 0 = 모른다 · 📕 모르는 단어로 통일 */
    if (k === '5' || k === 'r' || k === 'R') { e.preventDefault(); if (!e.repeat && pc.flip) prePushAgain(); return; }
    if (isExcludeKey(e)) { e.preventDefault(); if (!e.repeat) { if (pc.flip) preRate(2); else preFrontKnow(); } return; }
    if (isStarKey(e)) { e.preventDefault(); if (!e.repeat) { if (pc.flip) preRate(0); else preFrontUnknown(); } return; }
    if (isSpaceKey(e) || k === 'Enter' || k === 'ArrowRight' || k === 'ArrowDown') {
      e.preventDefault();
      if (e.repeat) return;
      if (!pc.flip) preToggle();
      return;
    }
    return;
  }

  /* 🔬 집중 파헤치기: 9 이제 외웠어요 · 0 아직 헷갈려요 · 1–4 보기 · . 몰라요 · Space 다음 */
  if (UI.screen === 'starDeep' && starDeep) {
    if (isExcludeKey(e)) { e.preventDefault(); if (!e.repeat) starDeepGraduate(); return; }
    if (isStarKey(e)) { e.preventDefault(); if (!e.repeat) starDeepKeep(); return; }
    var dq = starDeep.q;
    if (dq && !starDeep.answered) {
      if (dq.opts && k.length === 1 && k >= '1' && k <= String(dq.opts.length)) {
        e.preventDefault();
        if (!e.repeat) starDeepAnswer(parseInt(k, 10) - 1);
        return;
      }
      if (k === '.') { e.preventDefault(); starDeepReveal(); return; }
      if (k === 'Enter' && dq.kind === 'write') { e.preventDefault(); starDeepSubmitTyped(false); return; }
      if (space) { e.preventDefault(); return; }
      return;
    }
    if (starDeep.answered && isAdvanceKey(e)) {
      e.preventDefault();
      if (!e.repeat) starDeepKeep();
      return;
    }
    return;
  }

  /* 🃏 암기카드(헷갈리는 단어 · 회화 · 접두사): Space/Enter 뒤집기, 1·2·3 평가 */
  if (UI.screen === 'subCard' && subCard) {
    var scc = subCard.cards[subCard.idx];
    if (!scc) return;
    if (isSpaceKey(e) || k === 'Enter') {
      e.preventDefault();
      if (e.repeat) return;
      if (!subCard.flip) subFlip();
      return;
    }
    if (subCard.flip && k.length === 1 && k >= '1' && k <= '2') {
      e.preventDefault();
      subRateCurrent(k === '1' ? 0 : 2);
      return;
    }
    return;
  }

  if (UI.screen === 'card' && session) {
    /* 9 = 완전 외움 · 제외 (답을 적는 중이면 그대로 입력, 비어 있으면 단축키) */
    if (isExcludeKey(e) && (!typing || answerBoxEmpty())) { e.preventDefault(); skipAsKnown(); return; }
    if (!UI.answered) {
      var c = currentCard();
      if (!c) return;
      var answerInput = el('answer');
      /* 스페이스바: 뜻을 적는 중(입력창)이면 띄어쓰기 그대로, 그 밖에는 화면이 흔들리지 않게만 */
      if (space) {
        if (typing) return;
        e.preventDefault();
        return;
      }
      if (k === 'K' || (k === 'k' && (e.shiftKey || !typing))) {
        /* ⇧K = 완전 외움 · 제외 (입력창에 k를 칠 때와 겹치지 않게 Shift를 같이) */
        e.preventDefault();
        skipAsKnown();
        return;
      }
      if (c.kind === 'mc' || c.kind === 'discrim') {
        if (k === '.') {
          /* '.' = 모르겠어요 (오답 처리 + 정답·해설) */
          e.preventDefault();
          answerMcUnknown();
        } else if (k.length === 1 && k >= '1' && k <= '4') {
          e.preventDefault();
          answerMc(parseInt(k, 10) - 1);
        }
      } else if (k === '.') {
        /* '.' = 몰라요. 답을 쓰는 중(입력값이 있음)이면 '.'은 그냥 글자로 둬요. */
        var typedNow = answerInput ? answerInput.value.trim() : '';
        if (!typing || !typedNow || typedNow === '.') {
          e.preventDefault();
          if (answerInput) answerInput.value = '';
          submitTyped(true);
        }
      } else if (k === 'Enter') {
        e.preventDefault();
        submitTyped(false);
      }
    } else if (isAdvanceKey(e)) {
      /* 피드백이 뜬 뒤에만 다음으로 — 한 번의 Enter·Space로 확인과 다음이 같이 눌리지 않아요 */
      advanceAnswered(e);
    }
    return;
  }

  /* 접두사 짝꿍 퀴즈: 1~4 보기 · Space/Enter 다음 */
  if (UI.screen === 'prefixQuiz' && prefixQuiz) {
    var pqq = prefixQuiz.queue[prefixQuiz.idx];
    if (!pqq) return;
    if (!UI.answered) {
      if (space) { e.preventDefault(); return; }
      if (k.length === 1 && k >= '1' && k <= String(pqq.opts.length)) {
        e.preventDefault();
        answerPrefixQuiz(parseInt(k, 10) - 1);
      }
    } else if (isAdvanceKey(e)) {
      advanceAnswered(e);
    }
    return;
  }

  if (UI.screen === 'diag' && diag) {
    if (isExcludeKey(e)) { e.preventDefault(); diagExclude(); return; }
    if (UI.answered) {
      /* 정답·뜻을 본 뒤에는 Space/Enter/→ 로 다음 문제로 */
      if (isAdvanceKey(e)) advanceAnswered(e);
      return;
    }
    if (space) { e.preventDefault(); return; }
    if (k === '.') {
      e.preventDefault();
      diagSkip();
    } else if (k.length === 1 && k >= '1' && k <= '4') {
      e.preventDefault();
      diagAnswer(parseInt(k, 10) - 1);
    } else if (k === '5') {
      e.preventDefault();
      diagSkip();
    } else if (k === 'Enter' && typing) {
      e.preventDefault();
    }
    return;
  }

  if (UI.screen === 'confDrill' && confDrill) {
    if (isExcludeKey(e)) { e.preventDefault(); confDrillExclude(); return; }
    if (!UI.answered) {
      if (space) { e.preventDefault(); return; }
      if (k.length === 1 && k >= '1' && k <= String(confDrill._opts ? confDrill._opts.length : 0)) {
        e.preventDefault();
        answerConfDrill(parseInt(k, 10) - 1);
      }
    } else if (isAdvanceKey(e)) {
      advanceAnswered(e);
    }
    return;
  }

  /* 빠른 객관식 퀴즈: 1~4 보기 · . 모르겠어요 · 9/k/⇧K 완전 외움 · Space/Enter 다음 */
  if (UI.screen === 'quiz' && quiz) {
    var qq = quizItem(quiz.idx);
    if (!qq) return;
    /* 9 = 완전 외움 · 제외 (답을 적는 중이면 그대로 입력, 비어 있으면 단축키) */
    if (isExcludeKey(e) && (!typing || answerBoxEmpty())) { e.preventDefault(); quizSkipKnown(); return; }
    if (!UI.answered) {
      /* 스페이스바: 뜻 적기 입력창에서는 띄어쓰기 그대로, 그 밖에는 화면 스크롤만 막아요 */
      if (space) {
        if (typing) return;
        e.preventDefault();
        return;
      }
      /* 한글 조합 중(Enter·.)에 건드리지 않아요 — 조합을 끝내는 키를 채점에 쓰지 않음 */
      if (isTypedKind(qq.kind)) {
        if (k === 'Process' || e.isComposing || e.keyCode === 229) return;
        if (k === 'K' || (k === 'k' && e.shiftKey)) { e.preventDefault(); quizSkipKnown(); return; }
        if (k === '.') {
          /* 입력창에 다른 답을 쓰는 중이면 '.'은 그냥 글자로 둬요 */
          var wIn = el('answer');
          var wTyped = wIn ? wIn.value.trim() : '';
          if (!typing || !wTyped || wTyped === '.') {
            e.preventDefault();
            if (wIn) wIn.value = '';
            quizSubmitTyped(true);
          }
          return;
        }
        if (k === 'Enter') { e.preventDefault(); quizSubmitTyped(false); return; }
        return;
      }
      if ((k === '`' || k === '~') && quiz && quiz.preLabel === '✅ 아는 단어 4지선다') { e.preventDefault(); markPerfect(qq.key); toast('✨ 완벽으로 뺐어요'); quizNext(); return; }
      if (k === 'K' || k === 'k') { e.preventDefault(); quizSkipKnown(); return; }
      if (k === '.') { e.preventDefault(); quizUnknown(); return; }
      if (k.length === 1 && k >= '1' && k <= String(qq.opts.length)) {
        e.preventDefault();
        quizAnswer(parseInt(k, 10) - 1);
      }
    } else if ((k === '`' || k === '~') && quiz && quiz.preLabel === '✅ 아는 단어 4지선다') {
      e.preventDefault(); markPerfect(qq.key); toast('✨ 완벽으로 뺐어요'); quizNext();
    } else if (isAdvanceKey(e)) {
      advanceAnswered(e);
    }
    return;
  }
}

/* ============================================================
 * ① 먼저 외우기 (연상·어원 선행 학습)
 * ② 접두사별 모아 외우기 + 집중 테스트
 * ③ 전치사·어법 짝 팁
 * ④ 회화·관용표현 (중앙대 대비)
 * ============================================================ */
var IDIOMS = [];              /* idioms.json 항목 */
var IDIOM_BY_WORD = {};
var pre = null;               /* {cards, idx, viewed:[], again, label} — 세션 전용 */
var idiomUi = { kind: 'all', page: 0 };

function entryByKey(k) {
  k = String(k || '').toLowerCase();
  return BY_WORD[k] || IDIOM_BY_WORD[k] || null;
}
function isIdiomEntry(e) { return !!(e && e.exA); }

/* ---------- 공통 조각: 대화 예문(A/B 줄 분리) · 어법 짝 · 짝 단어 ---------- */
function dialogueHtml(entry) {
  if (!entry || !entry.exA) return '';
  function row(who, en, ko) {
    return '<div class="dlg-row"><span class="dlg-who">' + who + '</span><span class="dlg-txt">' + esc(en)
      + (ko ? '<span class="dlg-ko">' + esc(ko) + '</span>' : '') + '</span></div>';
  }
  return '<div class="dlg"><div class="dlg-k">대화 예문</div>'
    + row('A', entry.exA, entry.koA || '')
    + (entry.exB ? row('B', entry.exB, entry.koB || '') : '')
    + '</div>';
}
function exampleBlockHtml(entry) {
  if (!entry) return '';
  if (entry.exA) return dialogueHtml(entry);
  if (!entry.ex) return '';
  return '<div class="pre-ex"><b>예문</b><p class="pre-en">' + esc(entry.ex) + '</p>'
    + (entry.ko ? '<p class="pre-ko">' + esc(entry.ko) + '</p>' : '') + '</div>';
}
function grammarTipHtml(entry) {
  if (!entry || !entry.gt) return '';
  return '<div class="gtip"><span class="gtip-k">🔗 전치사·어법 짝</span><p class="gtip-v">' + esc(entry.gt) + '</p></div>';
}
function pairHtml(entry) {
  var ps = (entry && entry.pair) || [];
  if (!ps.length) return '';
  var rows = '';
  ps.forEach(function (w) {
    var e = entryByKey(w);
    if (!e) return;
    rows += '<span class="chipx"><b>' + esc(e.w) + '</b> ' + esc(e.mean) + '</span>';
  });
  if (!rows) return '';
  return '<div class="pre-syn"><b>같이 외우기</b> ' + rows + '</div>';
}
/* 파생어 — 표제어에서 파생된 명사·동사·형용사형을 한 줄로 보여 줘요.
 * 뜻이 하나만 적힌 카드에서도 동사형·명사형을 같이 외울 수 있게 뒷면에 붙여요. */
function derBlockHtml(entry) {
  var d = String((entry && entry.der) || '').trim();
  if (!d) return '';
  /* '·' 뒤에 영어 표제어가 올 때만 갈라요 — '성향·배치'처럼 뜻 안에 든 가운뎃점은 그대로 둡니다. */
  var items = d.split(/\s*·\s*(?=[A-Za-z])/).map(function (s) { return s.trim(); }).filter(Boolean);
  if (!items.length) return '';
  var html = items.map(function (s) {
    var m = String(s).match(/^([A-Za-z][A-Za-z'\- ]*\([^)]*\))\s*(.*)$/);
    if (m) return '<span class="chipx"><b>' + esc(m[1]) + '</b>' + (m[2] ? ' ' + esc(m[2]) : '') + '</span>';
    return '<span class="chipx">' + esc(s) + '</span>';
  }).join('');
  return '<div class="pre-der"><b>파생어</b> ' + html + '</div>';
}
function synChipsHtml(entry) {
  var syn = (entry && entry.syn) || [];
  if (!syn.length) return '';
  return '<div class="pre-syn"><b>동의어</b> ' + syn.map(function (s) {
    return '<span class="chipx">' + esc(s[0]) + (s[1] ? ' · ' + esc(s[1]) : '') + '</span>';
  }).join('') + '</div>';
}

/* ---------- 먼저 외우기 평가 기록 (state.preProg) ----------
 * 암기카드(state.subProg)와 같은 모양(s: 0 모르겠어요 · 1 애매해요 · 2 알아요)으로 따로 쌓아요.
 * 단어 진도(state.prog)·완전 외움(state.known)은 건드리지 않아서 오늘 공부·통계는 그대로예요.
 * '알아요'로 넘긴 단어만 다음 먼저 외우기에서 빠지고, 모름·애매는 다시 나올 수 있어요. */
function preStore() {
  if (!state.preProg || typeof state.preProg !== 'object') state.preProg = {};
  return state.preProg;
}
function preGet(key) {
  var e = preStore()[String(key == null ? '' : key)];
  if (!e) return null;
  return (typeof e.s === 'number') ? e.s : 0;
}
function preMark(key, s, knownFlag) {
  var m = preStore(), k = String(key == null ? '' : key);
  var cur = m[k] || {};
  m[k] = { s: s, n: (cur.n || 0) + 1, t: new Date().toISOString() };   /* s: 0 모른다 · 2 안다 (1은 옛 '애매') */
  if (knownFlag) m[k].k = 1;   /* '안다'로 ✅ 아는 단어가 된 단어 — 되돌리기에서 같이 빼요 */
  saveState(state);
}
function preDoneKeys() {
  var m = preStore(), out = [];
  Object.keys(m).forEach(function (k) { if (m[k] && m[k].s === 2 && BY_WORD[k]) out.push(k); });
  return out;
}
function preUnmarkDone() {
  var m = preStore(), n = 0;
  Object.keys(m).forEach(function (k) {
    if (m[k] && m[k].s === 2) {
      if (m[k].k === 1) unmarkKnown(k);   /* '안다'로 ✅ 아는 단어가 된 단어는 아는 단어에서도 빼요 */
      delete m[k]; n++;
    }
  });
  saveState(state);
  return n;
}

/* ---------- 오늘 먼저 외울 단어 고르기 ----------
 * 먼저 외우기는 '오늘 공부' 전에 훑는 맛보기라서 진짜 빈출·독해/논리 핵심어만 봐요.
 *   ① 기출 2개 이상 대학에 나온 다회 출제 단어 — 최우선
 *   ② 기출 1개 이상 + 빈도 z ≥ 3.0 (독해·논리에 자주 쓰이는 단어)
 *   ③ 기출 태그가 없거나(ec = 0) 극히 드문 난해어(z < 2.8)는 먼저 외우기에서만 빼요.
 * (단어장 전체·오늘 공부·빠른 퀴즈에는 그대로 나와요.) */
var PRE_MIN_Z = 2.8;
var PRE_CORE_Z = 3.0;
function preTierOf(w) {
  if (!w) return 0;
  var ec = examCount(w), z = wordZipf(w);
  if (ec >= 2) return 2;                           /* ① 다회 출제 — 최우선 (빈도가 낮아도 기출 단어라 남겨요) */
  if (z < PRE_MIN_Z) return 0;                     /* ③ 극히 드문 난해어 */
  if (ec >= 1 && z >= PRE_CORE_Z) return 1;        /* ② 기출 1회 이상 + 독해 빈출 */
  return 0;                                        /* 기출 태그 없음 */
}
function preCoreWords() {
  var out = [];
  for (var i = 0; i < WORDS.length; i++) { if (preTierOf(WORDS[i])) out.push(WORDS[i]); }
  return out;
}
function preCountWanted() {
  var n = state.newPerDay || state.preCount;   /* 하루 목표와 똑같이 맞춰요 */
  return [100, 150, 300, 500, 700].indexOf(n) === -1 ? 500 : n;
}

/* 오늘 안다/모른다로 담은 개수 — 값이 ISO 시각이에요. */
function countToday(map, todayK) {
  var n = 0;
  Object.keys(map || {}).forEach(function (k) {
    var v = map[k];
    if (typeof v === 'string' && v.slice(0, 10) === todayK) n++;
  });
  return n;
}
function todayDoneCount() {
  var t = todayStr(), seen = {};
  Object.keys(state.preSeen || {}).forEach(function (w) { if (state.preSeen[w] === t) seen[w] = 1; });
  Object.keys(state.prog || {}).forEach(function (w) {
    var p = state.prog[w];
    if (p && p.lastDay === t) seen[w] = 1;
  });
  Object.keys(state.fcSeen || {}).forEach(function (w) { if (state.fcSeen[w] === t) seen[w] = 1; });
  /* 오늘 '안다'로 넘긴 단어도 오늘의 진도로 세요 (예전 기록까지 소급) */
  Object.keys(state.known || {}).forEach(function (w) {
    var ts = state.known[w];
    if (typeof ts !== 'string') return;
    var dk = new Date(ts);
    if (!isNaN(dk.getTime()) && dayStr(dk) === t) seen[w] = 1;
  });
  return Object.keys(seen).length;
}
function markTodayDone(word) {
  if (!word) return;
  if (!state.fcSeen) state.fcSeen = {};
  var t = todayStr();
  Object.keys(state.fcSeen).forEach(function (k) { if (state.fcSeen[k] !== t) delete state.fcSeen[k]; });
  state.fcSeen[String(word).toLowerCase()] = t;
  saveState(state);
}

function preTodaySeen() {
  var t = todayStr(), n = 0;
  Object.keys(state.preSeen || {}).forEach(function (k) { if (state.preSeen[k] === t) n++; });
  return n;
}
function markPreSeen(key) {
  if (!state.preSeen) state.preSeen = {};
  var t = todayStr();
  Object.keys(state.preSeen).forEach(function (k) { if (state.preSeen[k] !== t) delete state.preSeen[k]; });
  state.preSeen[key] = t;
  saveState(state);
}
function wordExamPriorityScore(w) {
  if (!w) return [0, 999999];
  /* src.length는 별칭 중복·비교재 태그까지 세서 부풀려져요 — 정규화된 기출 학교 수로 세요 */
  var rk = (typeof w.rank === 'number' && w.rank > 0) ? w.rank : (typeof w.num === 'number' ? w.num : 999999);
  return [examCount(w), rk];
}

function preFilteredBase() {
  var list = [];
  for (var i = 0; i < WORDS.length; i++) {
    var w = WORDS[i];
    if (!w || !w.w) continue;
    if (state.order === 'easy-first' && tierOf(w) !== 'basic') continue;   /* 쉬운 순서: 쉬운 단어만 거르기 */
    if (!tierMatch(w, state.difficulty)) continue;
    if (examOnly() && !hasExamTag(w)) continue;
    list.push(w);
  }
  return orderWords(list, state.order || 'freq');
}
function preOrderLabel() {
  var ord = state.order || 'freq';
  if (ord === 'hard' || ord === 'hard-first') return '고난도 순';
  if (ord === 'easy-first') return '쉬운 순서';
  if (ord === 'random') return '랜덤 순';
  if (ord === 'week') return '일주일 집중 순';
  return '기출 빈출 순';
}
function prePool() {
  var today = todayStr();
  var out = [], seenK = {};
  var sorted = preFilteredBase();
  function push(e) {
    if (!e || !e.w) return;
    var k = String(e.w).toLowerCase();
    if (seenK[k] || isKnown(k) || isStarred(k) || isUnknownBoxed(k)) return;
    if (preGet(k) === 2) return;
    if (state.preSeen && state.preSeen[k] === today) return;
    seenK[k] = 1; out.push(e);
  }
  for (var i = 0; i < sorted.length; i++) {
    push(sorted[i]);
  }
  return out;
}

var PRE_SESS_LS = "memapp.pre.session.v1";

function preSaveSession() {
  if (!pre || !pre.cards || !pre.cards.length) return;
  if (pre.source !== 'word') return;   /* 모르는 단어 등 다른 세션이 오늘 먼저 외우기 이어하기를 덮지 않게 */
  if (pre.idx >= pre.cards.length) {
    preClearSession();
    return;
  }
  var data = {
    date: todayStr(),
    idx: pre.idx,
    want: preCountWanted(),
    label: pre.label || "",
    source: pre.source || "word",
    testMode: pre.testMode || "mean",
    rated: pre.rated || { yes: 0, vague: 0, no: 0 },
    again: pre.again || 0,
    words: pre.cards.map(function (c) { return (c && c.word && c.word.w) || ""; }).filter(Boolean),
    retry: pre.cards.map(function (c) { return c && c.isRequeue ? [retryWrongN(c), retryStreak(c)] : null; })
  };
  try { localStorage.setItem(PRE_SESS_LS, JSON.stringify(data)); } catch (e) {}
}

function preGetSession() {
  try {
    var raw = localStorage.getItem(PRE_SESS_LS);
    if (!raw) return null;
    var d = JSON.parse(raw);
    if (!d || typeof d !== "object") return null;
    if (d.date !== todayStr()) return null;
    if (!Array.isArray(d.words) || !d.words.length) return null;
    if (d.idx >= d.words.length) return null;
    return d;
  } catch (e) {
    return null;
  }
}

function preClearSession() {
  try { localStorage.removeItem(PRE_SESS_LS); } catch (e) {}
}

function preToggleFlag() {
  if (!pre || !pre.cards || !pre.cards.length) return;
  var c = pre.cards[pre.idx];
  if (!c || !c.word) return;
  var w = c.word.w;
  var rawTip = c.word.assoc || c.word.tip || c.word.mean || "";
  var L = (state.flagTips = state.flagTips || {});
  if (L[w]) {
    delete L[w];
    toast("표시를 풀었어요");
  } else {
    L[w] = rawTip;
    toast("⚠️ 표시했어요 — 📋 표시한 단어에 모였어요");
  }
  saveState(state);
  prePaintFlag();
}

function prePaintFlag() {
  var btn = el("pre-flag");
  if (!btn || !pre || !pre.cards || !pre.cards[pre.idx]) return;
  var w = pre.cards[pre.idx].word.w;
  var L = (state.flagTips = state.flagTips || {});
  var on = !!L[w];
  btn.innerHTML = (on ? "⚠️ 표시됨" : "⚠️ 표시") + ' <kbd style="font-size:10px;">[ ]</kbd>';
  btn.style.color = on ? "#dc2626" : "#6b7280";
  btn.style.background = on ? "#fef2f2" : "#f9fafb";
  btn.style.borderColor = on ? "#fecaca" : "#e5e7eb";
}

function startPreFromToday() {
  var sess = preGetSession();
  if (sess && sess.source === 'word') {
    var list = [];
    for (var i = 0; i < sess.words.length; i++) {
      var wStr = sess.words[i];
      var k = String(wStr).toLowerCase();
      var entry = BY_WORD[k];
      if (!entry) {
        for (var j = 0; j < WORDS.length; j++) {
          if (String(WORDS[j].w).toLowerCase() === k) { entry = WORDS[j]; break; }
        }
      }
      if (entry) list.push(entry);
    }
    if (list.length) {
      pre = {
        cards: list.map(function (e, ci) {
          var card = { word: e, flip: false, hint: false };
          var rm = sess.retry && sess.retry[ci];
          if (rm) { card.isRequeue = rm[0] || 1; card.wrongN = rm[0] || 1; card.retryStreak = rm[1] || 0; }
          return card;
        }),
        idx: Math.max(0, Math.min(sess.idx || 0, list.length - 1)),
        viewed: [],
        again: sess.again || 0,
        label: sess.label || preOrderLabel(),
        source: 'word',
        testMode: sess.testMode || 'mean',
        rated: sess.rated || { yes: 0, vague: 0, no: 0 }
      };
      preUndoStack = [];   /* 지난 세션의 되돌리기가 새 세션에 섞이지 않게 */
      resetAutoSpeak();
      toast('이어서 시작해요 · ' + (pre.idx + 1) + ' / ' + pre.cards.length);
      renderPreCard();
      return;
    }
  }
  var entries = prePool().slice(0, preCountWanted());
  if (!entries.length) { toast('오늘 볼 새 단어가 없어요 · 처음부터 훑기를 눌러 보세요'); return; }
  startPreStudy(entries, { label: preOrderLabel(), source: 'word', back: renderHome });
}
function easyEntries() {
  return WORDS.filter(function (e) {
    if (!e || !e.w || tierOf(e) !== 'basic' || /\s/.test(e.w)) return false;   /* 쉬운 단어만, 두 단어 이상 표현 제외 */
    var k = String(e.w).toLowerCase();
    return !isKnown(k) && !isStarred(k) && !isUnknownBoxed(k) && preGet(k) !== 2;
  }).sort(function (a, b) { return wordZipf(b) - wordZipf(a); })   /* 쉬운 순서 */
    .slice(0, preCountWanted());
}
function startEasyPre() {
  var sess = preGetSession();
  if (sess && sess.label === '🌱 쉬운 순서') { startPreFromToday(); return; }
  var entries = easyEntries();
  if (!entries.length) { toast('볼 수 있는 쉬운 단어가 없어요'); return; }
  startPreStudy(entries, { label: '🌱 쉬운 순서', source: 'word', back: renderHome });
}
function startEasyWrite() {
  var entries = easyEntries();
  if (!entries.length) { toast('볼 수 있는 쉬운 단어가 없어요'); return; }
  state.preOrderKeys = entries.map(function (x) { return String(x.w || '').toLowerCase(); }).filter(Boolean);
  saveState(state);
  startPreTest('write', entries, '🌱 쉬운 순서 뜻 쓰기', true);   /* 틀리면 맞출 때까지 다시 */
}
function importantEntries() {
  return WORDS.filter(function (e) {
    if (!e || !e.w || !hasExamTag(e)) return false;
    var k = String(e.w).toLowerCase();
    return !isKnown(k) && !isStarred(k) && !isUnknownBoxed(k) && preGet(k) !== 2;
  }).sort(function (a, b) {
    var sa = examCount(a) * 2 + sortZipf(a);   /* 중요도: 기출 학교 수 + 자주 쓰이는 정도 (z 결측은 중앙값) */
    var sb = examCount(b) * 2 + sortZipf(b);
    return sb - sa;
  }).slice(0, preCountWanted());
}
function startImportantPre() {
  var sess = preGetSession();
  if (sess && sess.label === '⭐ 중요 순서') { startPreFromToday(); return; }
  var entries = importantEntries();
  if (!entries.length) { toast('볼 수 있는 단어가 없어요'); return; }
  startPreStudy(entries, { label: '⭐ 중요 순서', source: 'word', back: renderHome });
}
function startImportantWrite() {
  var entries = importantEntries();
  if (!entries.length) { toast('볼 수 있는 단어가 없어요'); return; }
  state.preOrderKeys = entries.map(function (x) { return String(x.w || '').toLowerCase(); }).filter(Boolean);
  saveState(state);
  startPreTest('write', entries, '⭐ 중요 순서 뜻 쓰기', true);
}
function startPreFromStart() {
  preClearSession();
  var sorted = preFilteredBase();
  var out = [];
  for (var i = 0; i < sorted.length; i++) {
    var e = sorted[i];
    if (!e || !e.w) continue;
    var k = String(e.w).toLowerCase();
    if (isKnown(k) || isStarred(k) || isUnknownBoxed(k)) continue;
    out.push(e);
  }
  var entries = out.slice(0, preCountWanted());
  if (!entries.length) { toast('볼 수 있는 단어가 없어요'); return; }
  startPreStudy(entries, { label: '처음부터 · ' + preOrderLabel(), source: 'word', back: renderHome });
}

/* ---------- 먼저 외우기 세션 ---------- */
function startPreStudy(entries, opts) {
  opts = opts || {};
  var list = (entries || []).filter(Boolean);
  if (!list.length) { toast('먼저 외울 단어가 없어요'); return; }
  if (opts.source === 'word') {
    state.preOrderKeys = list.map(function (x) { return String(x.w || '').toLowerCase(); }).filter(Boolean);
    saveState(state);
  }
  pre = {
    cards: list.map(function (e) { return { word: e, flip: false, hint: false }; }),
    idx: 0, viewed: [], again: 0, label: opts.label || '', source: opts.source || 'word',
    testMode: opts.testMode || 'mean', rated: { yes: 0, vague: 0, no: 0 }
  };
  preUndoStack = [];   /* 지난 세션의 되돌리기가 새 세션에 섞이지 않게 */
  resetAutoSpeak();
  renderPreCard();
  preSaveSession();
}

var preUndoStack = [];
function preSnapshot() {
  if (!pre || !pre.cards[pre.idx]) return;
  var k = String(pre.cards[pre.idx].word.w || '').toLowerCase();
  preUndoStack.push({ idx: pre.idx, key: k, cardsCopy: pre.cards.slice(), rated: JSON.parse(JSON.stringify(pre.rated || {})),
    viewedLen: pre.viewed.length, cardsLen: pre.cards.length, again: pre.again || 0,
    known: !!(state.known && state.known[k]), unknown: isUnknownBoxed(k),
    excluded: !!(pre.excluded && pre.excluded[k]),
    preSeen: (state.preSeen && state.preSeen[k]) || null,
    fcSeen: (state.fcSeen && state.fcSeen[k]) || null,
    preRec: (preStore()[k] ? JSON.parse(JSON.stringify(preStore()[k])) : null),
    keyState: snapshotKeyState(k) });
  if (preUndoStack.length > 50) preUndoStack.shift();
}
function preUndo() {
  var u = preUndoStack.pop();
  if (!u || !pre) { toast('되돌릴 게 없어요'); return; }
  pre.idx = u.idx; pre.rated = u.rated; pre.viewed.length = u.viewedLen;
  if (u.cardsCopy) pre.cards = u.cardsCopy; else pre.cards.length = u.cardsLen;
  pre.again = u.again || 0;
  if (u.known) { if (!state.known) state.known = {}; state.known[u.key] = new Date().toISOString(); }
  else if (state.known) delete state.known[u.key];
  if (u.unknown) addUnknownBox(u.key); else removeUnknownBox(u.key);
  if (!pre.excluded) pre.excluded = {};
  if (u.excluded) pre.excluded[u.key] = 1; else delete pre.excluded[u.key];
  if (!state.preSeen) state.preSeen = {};
  if (u.preSeen) state.preSeen[u.key] = u.preSeen; else delete state.preSeen[u.key];
  if (!state.fcSeen) state.fcSeen = {};
  if (u.fcSeen) state.fcSeen[u.key] = u.fcSeen; else delete state.fcSeen[u.key];
  if (u.preRec) preStore()[u.key] = u.preRec; else delete preStore()[u.key];
  if (pre.unknown) pre.unknown = pre.unknown.filter(function (x) { return x !== u.key; });
  if (u.keyState) restoreKeyState(u.keyState);
  saveState(state); preSaveSession();
  if (pre.cards[pre.idx]) pre.cards[pre.idx].flip = false;
  renderPreCard(); toast('되돌렸어요');
}
function showPreBar(flipped) {
  var old = el('actionbar');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  var bar = document.createElement('div');
  bar.className = 'actionbar';
  bar.id = 'actionbar';
  if (!flipped) {
    bar.innerHTML = '<div class="inner">'
      + '<div class="prebar3">'
      + '<button class="p3-no" type="button" data-act="pre-unknown"><span>📕 모름</span><span class="rk">0</span></button>'
      + '<button class="p3-flip" type="button" data-act="preflip">뒤집어서 뜻 보기</button>'
      + '<button class="p3-yes" type="button" data-act="pre-quick-know"><span>✅ 아는 단어</span><span class="rk">9</span></button>'
      + '</div>'
      + '<p class="kbd-hint bar-hint"><button type="button" data-act="pre-undo" style="font-weight:700;">↩️ 되돌리기</button> · <kbd>Space</kbd> 뒤집기 · <kbd>0</kbd> 모른다 · <kbd>9</kbd> 아는 단어</p></div>';
  } else {
    bar.innerHTML = '<div class="inner">'
      + '<div class="rate">'
      + '<button class="r-no" type="button" data-rate="0"><span>모른다</span><span class="rk">0</span></button>'
      + '<button class="r-vague" type="button" data-act="pre-again"><span>한 번 더</span><span class="rk">5</span></button>'
      + '<button class="r-yes" type="button" data-rate="2"><span>안다</span><span class="rk">9</span></button>'
      + '</div>'
      + '<p class="kbd-hint bar-hint"><button type="button" data-act="pre-undo" style="font-weight:700;">↩️ 되돌리기</button> · <kbd>0</kbd> 모른다 · <kbd>5</kbd> 한 번 더 · <kbd>9</kbd> 안다</p></div>';
  }
  document.body.appendChild(bar);
  document.body.classList.add('has-bar');
  var fb = bar.querySelector('[data-act="preflip"]');
  if (fb) fb.addEventListener('click', function (ev) { ev.stopPropagation(); preToggle(); });
  var un = bar.querySelector('[data-act="pre-unknown"]');
  if (un) un.addEventListener('click', function (ev) { ev.stopPropagation(); preFrontUnknown(); });
  var qk = bar.querySelector('[data-act="pre-quick-know"]');
  if (qk) qk.addEventListener('click', function (ev) { ev.stopPropagation(); preFrontKnow(); });
  var pa = bar.querySelector('[data-act="pre-again"]');
  if (pa) pa.addEventListener('click', function (ev) { ev.stopPropagation(); prePushAgain(); });
  var ub = bar.querySelector('[data-act="pre-undo"]'); if (ub) ub.addEventListener('click', function (ev) { ev.stopPropagation(); preUndo(); });
  bar.querySelectorAll('[data-rate]').forEach(function (b) {
    b.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      preRate(parseInt(b.getAttribute('data-rate'), 10));
    });
  });
  UI.nextFn = null;
}

function renderPreCard() {
  if (!pre) { renderHome(); return; }
  /* 이미 완전 외움으로 뺀 단어(state.known)는 이번 세션 카드에 남아 있어도 건너뛰어요 */
  while (pre.idx < pre.cards.length) {
    var skipCard = pre.cards[pre.idx];
    var sk = String((skipCard && skipCard.word && skipCard.word.w) || '').toLowerCase();
    /* 재출제 카드는 📕 모르는 단어에 담겼어도 연속 2번 맞힐 때까지 나와요 */
    if (sk && (isKnown(sk) || isStarred(sk) || (pre.source !== 'unknownBox' && !skipCard.isRequeue && isUnknownBoxed(sk)))) { pre.idx++; continue; }
    break;
  }
  if (pre.idx >= pre.cards.length) { renderPreDone(false); return; }
  UI.screen = 'pre'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(function () { preQuit(); });
  noteNav('pre');
  document.body.classList.add('cardview');
  setDday();
  var c = pre.cards[pre.idx];
  var e = c.word;
  /* 먼저 외우기도 같은 순서 설정을 쓰니 '최근에 띄운 단어'로 기록해요. */
  markShown(e.w);
  var idio = isIdiomEntry(e);
  /* 카드가 바뀔 때만 자동 발음 (뒤집었다고 또 읽지 않게) */
  autoSpeakOnce('pre|' + pre.idx + '|' + String(e.w).toLowerCase(), e.w);
  var html = topbarHtml(pre.idx, pre.cards.length, 'prequit');
  html += '<section class="card precard">';
  html += '<div class="study-head"><span class="kind blue">먼저 외우기</span>'
    + '<span class="kind">' + esc(pre.label || (idio ? '회화·관용표현' : '연상 · 어원')) + '</span></div>';
  /* ★ 안 외워짐 담기 — 단어 보관함에 있는 일반 단어만 (회화·관용표현은 BY_WORD에 없어요) */
  var preKey = String(e.w || '').toLowerCase();
  if (BY_WORD[preKey]) html += starToggleHtml(preKey);
  var isFlagged = !!(state.flagTips && state.flagTips[e.w]);
  html += '<div class="word-row"><span class="word' + (idio || String(e.w).indexOf(' ') !== -1 ? ' word-phrase' : '') + '">'
    + esc(e.w) + '</span>' + speakBtn(e.w) + (isFlagged ? '<span id="pre-flag" style="margin-left:6px;font-size:13px;" title="오류 표시됨">⚠️</span>' : '')
    + '<button class="mini" type="button" id="pre-ai-ask" style="margin-left:6px">🤖 AI 질문</button>'
    + '</div>';
  html += '<p class="pos center">' + esc(e.pos || '') + '</p>';
  if (c.isRequeue) html += retryBannerHtml(e, retryWrongN(c), retryStreak(c), c.flip ? '' : null);
  if (!c.flip) {
    html += '<button class="pre-hint-btn" type="button" data-act="prehint">'
      + (c.hint ? '💡 암기팁 닫기' : '💡 암기팁만 보기') + ' <kbd>/</kbd></button>';
    if (c.hint) html += assocOnlyHtml(e);
    html += '<p class="pre-flip"><kbd>Space</kbd> 또는 카드를 누르면 뜻 · 연상 · 어원이 나와요</p>';
    html += '<p class="kbd-hint"><kbd>/</kbd> 암기팁만 보기 · <kbd>Space</kbd> 뜻 보기 · <kbd>[</kbd> <kbd>]</kbd> 오류 표시</p>';
  } else {
    html += '<div class="pre-mean">' + sensesHtml(e) + '</div>';
    html += detailDescHtml(e);
    html += '<div class="pre-box pre-box-big"><b>💡 암기팁(연상)</b><p>' + esc(e.assoc || '-') + '</p></div>';
    html += '<div class="pre-box" style="margin-top:8px"><b>어원</b><p>' + esc(e.tip || '-') + '</p></div>';
    html += derBlockHtml(e);
    html += exampleBlockHtml(e);
    html += synChipsHtml(e);
    html += grammarTipHtml(e);
    html += pairHtml(e);
  }
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  var pfb = el('pre-flag');
  if (pfb) pfb.onclick = function (ev) { if (ev) ev.stopPropagation(); preToggleFlag(); };
  var cardEl = el('app').querySelector('.precard');
  if (cardEl) {
    cardEl.addEventListener('click', function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest('button')) return;
      preToggle();
    });
  }
  var hb = el('app').querySelector('[data-act="prehint"]');
  if (hb) hb.addEventListener('click', function (ev) { ev.stopPropagation(); preToggleHint(); });
  var qb = el('app').querySelector('[data-act="prequit"]');
  if (qb) qb.addEventListener('click', preQuit);
  var aib = el('pre-ai-ask');
  if (aib) aib.addEventListener('click', function (ev) {
    ev.stopPropagation();
    openAiTutor({ w: e.w, pos: e.pos || '', mean: e.mean || '', assoc: e.assoc || '' });
  });
  if (cardEl && !cardEl.dataset.swipeBound) {
    cardEl.dataset.swipeBound = '1';
    var sx = 0, sy = 0;
    cardEl.addEventListener('touchstart', function (ev) {
      if (ev.touches && ev.touches[0]) { sx = ev.touches[0].clientX; sy = ev.touches[0].clientY; }
    }, { passive: true });
    cardEl.addEventListener('touchend', function (ev) {
      if (!ev.changedTouches || !ev.changedTouches[0]) return;
      var dx = ev.changedTouches[0].clientX - sx;
      var dy = ev.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0) preRate(0);
        else preRate(2);
      }
    }, { passive: true });
  }
  showPreBar(!!c.flip);
}

function preToggle() {
  if (!pre) return;
  var c = pre.cards[pre.idx];
  if (!c) return;
  c.flip = !c.flip;
  if (c.flip && pre.viewed.indexOf(c.word) === -1) pre.viewed.push(c.word);
  renderPreCard();
}
function preToggleHint() {
  var c = pre && pre.cards[pre.idx];
  if (!c || c.flip) return;
  c.hint = !c.hint;
  renderPreCard();
}
/* 뜻을 본 뒤 평가 — 암기카드와 같은 0 모르겠어요 · 1 애매해요 · 2 알아요.
 * 알아요는 state.preProg에 남아 다음 먼저 외우기에서 확실히 빠지고,
 * 모르겠어요는 이번 세션 뒤에 한 번 더 나와요. */
function preRate(v) {
  if (!pre || !pre.cards.length) return;
  var c = pre.cards[pre.idx];
  if (!c) return;
  if (!c.flip) return;                     /* 뜻을 본 뒤에만 평가해요 */
  preSnapshot();
  var key = String(c.word.w || '').toLowerCase();
  var entry = BY_WORD[key] ? c.word : null;   /* 회화·관용표현은 BY_WORD에 없어요 */
  if (!pre.rated) pre.rated = { yes: 0, vague: 0, no: 0 };
  if (v === 2 && c.isRequeue && retryStreak(c) < 1) {
    /* 한 번 더 안다를 눌러야 완료 — 완전 외움 처리는 그때 */
    requeueIn(pre.cards, pre.idx, { word: c.word, flip: false, hint: false, isRequeue: (c.isRequeue || 0) + 1, wrongN: retryWrongN(c), retryStreak: 1 });
    toast('🔁 한 번 더 맞히면 완료예요 (연속 정답 1/2) · ' + c.word.w);
  } else if (v === 2) {
    if (!c.isRequeue) pre.rated.yes++;
    if (entry) {
      preMark(key, 2, 1);
      removeUnknownBox(key);
      if (!isKnown(key)) {
        markKnown(key);
        toast('✅ 완전 외움으로 바로 제외했어요 · ' + entry.w);
      }
    } else preMark(key, 2);
  } else {
    if (!c.isRequeue) pre.rated.no++;
    if (entry) {
      preMark(key, 0);
      addUnknownBox(key);
      toast('📕 모르는 단어에 담았어요 · 안다를 누를 때까지 다시 나와요 · ' + entry.w);
      if (!pre.unknown) pre.unknown = [];
      if (pre.unknown.indexOf(key) === -1) pre.unknown.push(key);
    } else preMark(key, 0);
    /* 틀린(모르는) 단어는 안다를 누를 때까지 같은 세션에서 다시 나와요 */
    requeueIn(pre.cards, pre.idx, { word: c.word, flip: false, hint: false, isRequeue: (c.isRequeue || 0) + 1, wrongN: retryWrongN(c) + 1, retryStreak: 0 });
  }
  markPreSeen(key);
  if (pre.viewed.indexOf(c.word) === -1) pre.viewed.push(c.word);
  pre.idx++;
  preSaveSession();
  renderPreCard();
}
/* 앞면 하단 바 0 = 📕 모름 — 뒤집지 않아도 모르는 단어함에 담고 다음 카드로 */
function preFrontUnknown() {
  if (!pre || UI.screen !== 'pre') return;
  var c = pre.cards[pre.idx];
  if (!c) return;
  preSnapshot();
  var key = String(c.word.w || '').toLowerCase();
  var entry = BY_WORD[key] ? c.word : null;
  if (!pre.rated) pre.rated = { yes: 0, vague: 0, no: 0 };
  if (!c.isRequeue) pre.rated.no++;
  if (entry) {
    preMark(key, 0);
    addUnknownBox(key);
    toast('📕 모르는 단어에 담았어요 · 안다를 누를 때까지 다시 나와요 · ' + entry.w);
    if (!pre.unknown) pre.unknown = [];
    if (pre.unknown.indexOf(key) === -1) pre.unknown.push(key);
  } else preMark(key, 0);
  requeueIn(pre.cards, pre.idx, { word: c.word, flip: false, hint: false, isRequeue: (c.isRequeue || 0) + 1, wrongN: retryWrongN(c) + 1, retryStreak: 0 });
  markPreSeen(key);
  if (pre.viewed.indexOf(c.word) === -1) pre.viewed.push(c.word);
  pre.idx++;
  preSaveSession();
  renderPreCard();
}
/* 앞면 하단 바 9 = ✅ 아는 단어 — 완전 외움으로 빼고(되돌리기 포함) 다음 카드로 */
function preFrontKnow() {
  if (!pre || UI.screen !== 'pre') return;
  var c = pre.cards[pre.idx];
  if (!c) return;
  preSnapshot();
  var key = String(c.word.w || '').toLowerCase();
  if (BY_WORD[key]) { preExclude(); return; }
  if (!pre.rated) pre.rated = { yes: 0, vague: 0, no: 0 };
  pre.rated.yes++;
  preMark(key, 2);
  markPreSeen(key);
  if (pre.viewed.indexOf(c.word) === -1) pre.viewed.push(c.word);
  pre.idx++;
  preSaveSession();
  renderPreCard();
}
/* 9 = 완전 외움 · 제외 — 메인 카드·퀴즈(skipAsKnown·quizSkipKnown)와 똑같이
 * state.known에 넣고(되돌리기 토스트 포함) 바로 다음 카드로 넘어가요. */
function preExclude() {
  if (!pre || UI.screen !== 'pre') return;
  var c = pre.cards[pre.idx];
  if (!c) return;
  var key = String(c.word.w || '').toLowerCase();
  if (!BY_WORD[key]) return;                 /* 회화·관용표현은 '완전 외움' 대상이 아니에요 */
  excludeWithUndo(key, c.word);
  if (!pre.excluded) pre.excluded = {};
  pre.excluded[key] = 1;                     /* 되돌리기가 눌린 단어는 결과에서 빠져요 */
  markPreSeen(key);
  pre.idx++;
  preSaveSession();
  renderPreCard();
}
/* 0 = ★ 안 외워짐 담기 — 새로 담았을 때만 보관함으로 빠지고 다음 카드로 넘어가요.
 * 이미 담긴 단어에서 다시 누르면 담기를 풀고 카드에 그대로 머물러요. */
function preStarNext() {
  if (!pre || UI.screen !== 'pre') return;
  var c = pre.cards[pre.idx];
  if (!c) return;
  var key = String(c.word.w || '').toLowerCase();
  if (!BY_WORD[key]) return;
  var was = isStarred(key);
  toggleStar(key);
  var entry = BY_WORD[key];
  toast(isStarred(key) ? '★ 안 외워지는 단어에 담았어요 · ' + (entry ? entry.w : '')
    : '★ 보관함에서 뺐어요 · ' + (entry ? entry.w : ''));
  if (!was) {                                /* 새로 담았을 때만 다음 카드로 */
    markPreSeen(key);
    pre.idx++;
    preSaveSession();
    renderPreCard();
  }
}
/* 예전 이름 — 다른 곳에서 부르는 곳이 있어 남겨 둬요 (이제 평가 바로 동작) */
function preAgain() { preRate(0); }
function prePushAgain() {
  if (!pre || !pre.cards.length) return;
  var c = pre.cards[pre.idx];
  if (!c) return;
  preSnapshot();   /* '한 번 더'를 잘못 눌러도 되돌릴 수 있게 */
  pre.cards.push({ word: c.word, flip: false });
  pre.again = (pre.again || 0) + 1;
  toast('🔁 단어 끝날 때 한 번 더 나와요');
  pre.idx++;
  preSaveSession();
  if (pre.idx >= pre.cards.length) renderPreDone(false);
  else renderPreCard();
}
function preKnown() { preRate(2); }
/* 먼저 외우기에서 완전 외움으로 뺀 단어 수 — 되돌린 단어는 빠지고 지금 state.known 기준으로 세요 */
function preExcludedCount() {
  var m = (pre && pre.excluded) || {};
  return Object.keys(m).filter(function (k) { return isKnown(k); }).length;
}
function preQuit() {
  if (!pre) { renderHome(); return; }
  preSaveSession();   /* 나갔다 와도 이어서 볼 수 있게 저장 */
  if (!pre.viewed.length && !preExcludedCount()) { pre = null; renderHome(); return; }
  renderPreDone(true);
}

function renderPreDone(quit) {
  if (!quit) preClearSession();
  if (!pre) { renderHome(); return; }
  UI.screen = 'preDone'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(function () { pre = null; renderHome(); });
  noteNav('preDone');
  setDday();
  var viewed = pre.viewed.slice();
  var mode = pre.testMode || 'mean';
  var modeLabel = mode === 'write' ? '뜻 적기' : (mode === 'mix' ? '섞어서' : '4지선다');
  var html = '<section class="card">';
  html += '<p class="card-k">먼저 외우기' + (quit ? ' · 여기까지' : '') + (pre.label ? ' · ' + esc(pre.label) : '') + '</p>';
  html += '<p class="result-num">' + viewed.length + '<small>개 봤어요</small></p>';
  var r = pre.rated || { yes: 0, vague: 0, no: 0 };
  if (r.yes || r.no) {
    html += '<div class="result-row"><span>안다 · ✅ 아는 단어로</span><b>' + r.yes + '개</b></div>';
    html += '<div class="result-row"><span>모른다 · 📕 모르는 단어로</span><b' + (r.no ? ' class="red"' : '') + '>' + r.no + '개</b></div>';
  }
  if (pre.again) html += '<div class="result-row"><span>한 번 더 본 단어</span><b>' + pre.again + '개</b></div>';
  var exN = preExcludedCount();
  if (exN) html += '<div class="result-row"><span>완전 외움으로 뺀 단어</span><b>' + exN + '개</b></div>';
  html += '<p class="muted">방금 본 단어로 바로 시험을 보면 기억이 오래 남아요. <b>안다</b>는 단어는 오늘 공부·복습·퀴즈에 다시 나오지 않고 ✅ 아는 단어로, <b>모른다</b>는 단어는 📕 모르는 단어 칸에서만 따로 공부해요.</p>';
  html += '</section>';
  html += '<section class="card tight">';
  html += '<p class="card-k">방금 본 단어 바로 시험 보기</p>';
  html += '<button class="cta" type="button" data-act="pre-to-tipq" style="margin-bottom:12px;">✍️ 암기팁 빈칸으로 바로 풀기</button>';
  html += '<div class="seg dense" role="group" aria-label="시험 방식">';
  [['write', '뜻 적기'], ['mean', '4지선다'], ['mix', '섞어서']].forEach(function (o) {
    html += '<button type="button" data-pretestmode="' + o[0] + '" aria-pressed="' + (mode === o[0] ? 'true' : 'false') + '">' + o[1] + '</button>';
  });
  html += '</div>';
  html += '<button class="cta" type="button" data-act="pretest"' + (viewed.length ? '' : ' disabled') + '>' + modeLabel + '로 ' + viewed.length + '문제 풀기</button>';
  if (!viewed.length) html += '<p class="note">카드를 뒤집어 뜻을 보면 그 단어로 바로 시험을 볼 수 있어요. 9·0으로 넘긴 단어는 시험에 안 넣어요.</p>';
  if (pre.source !== 'unknownBox') {
    html += '<button class="btn-secondary" type="button" data-act="premore">이어서 더 먼저 외우기</button>';
    html += '<button class="btn-secondary" type="button" data-act="prestart">처음부터 다시 먼저 외우기</button>';
  }
  var preUnkN = unknownBoxCount();
  html += '<button class="btn-secondary" type="button" data-act="pre-unknown-study"' + (preUnkN ? '' : ' disabled') + '>📕 모르는 단어만 따로 공부하기 (' + fmt(preUnkN) + '개)</button>';
  var preKnownN = knownList().length;
  if (preKnownN) html += '<button class="btn-quiet" type="button" data-act="pre-known-list">✅ 아는 단어 (' + fmt(preKnownN) + '개) 보기</button>';
  var doneN = preDoneKeys().length;
  if (doneN) html += '<button class="btn-quiet" type="button" data-act="preundo">안다로 뺀 단어 ' + doneN + '개 다시 넣기</button>';
  html += '<button class="btn-quiet" type="button" data-act="prehome">홈으로</button>';
  html += '</section>';
  el('app').innerHTML = html;
  el('app').querySelectorAll('[data-pretestmode]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (!pre) return;
      pre.testMode = b.getAttribute('data-pretestmode');
      renderPreDone(quit);
    });
  });
  el('app').querySelector('[data-act="pretest"]').addEventListener('click', function () {
    if (!pre) return;
    var es = pre.viewed.slice(), label = pre.label, m = pre.testMode || 'mean';
    pre = null;
    startPreTest(m, es, label);
  });
  var pmb = el('app').querySelector('[data-act="premore"]');
  if (pmb) pmb.addEventListener('click', function () {
    pre = null;
    startPreFromToday();
  });
  var psb = el('app').querySelector('[data-act="prestart"]');
  if (psb) psb.addEventListener('click', function () {
    pre = null;
    startPreFromStart();
  });
  var pus = el('app').querySelector('[data-act="pre-unknown-study"]');
  if (pus) pus.addEventListener('click', function () { pre = null; renderUnknownBox(); });
  var pkl = el('app').querySelector('[data-act="pre-known-list"]');
  if (pkl) pkl.addEventListener('click', function () { pre = null; renderKnownList(); });
  var ub = el('app').querySelector('[data-act="preundo"]');
  if (ub) ub.addEventListener('click', function () {
    var n = preUnmarkDone();
    toast(n ? '먼저 외우기에 ' + n + '개를 다시 넣었어요' : '되돌릴 단어가 없어요');
    renderPreDone(quit);
  });
  var ptq = el('app').querySelector('[data-act="pre-to-tipq"]');
  if (ptq) ptq.addEventListener('click', function () {
    pre = null;
    if (TIPQ && TIPQ.state) {
      TIPQ.state.pos[tqPosKey()] = 0;
      tqSaveNow();
    }
    tipqOpen();
  });
  el('app').querySelector('[data-act="prehome"]').addEventListener('click', function () { pre = null; renderHome(); });
}

/* ---------- 먼저 본 단어 시험 (기존 퀴즈 화면 그대로 사용) ---------- */
function startPreTest(mode, entries, label, retryWrong) {
  var list = (entries || []).filter(Boolean);
  if (!list.length) { toast('시험 볼 단어가 없어요'); return; }
  var queue = [];
  list.forEach(function (e, i) {
    var kind = mode === 'blank' ? 'blank' : (mode === 'mix' ? (i % 2 ? 'mean' : 'write') : mode);
    var q;
    if (kind === 'blank') q = buildIdiomBlankQuestion(e, IDIOMS);
    else if (kind === 'write') q = buildWriteQuestion(e);
    else if (kind === 'spell') q = buildSpellQuestion(e);
    else q = buildMeanQuestion(e);
    if (q) queue.push(q);
  });
  if (!queue.length) { toast('문제를 만들 수 없어요'); return; }
  var map = {};
  list.forEach(function (e) { map[String(e.w).toLowerCase()] = e; });
  quiz = {
    type: mode === 'mix' ? 'mixw' : mode, count: queue.length, queue: queue, idx: 0,
    correct: 0, wrong: [], answered: false,
    preMode: 1, preEntries: list.slice(), preMap: map,
    preLabel: label || '먼저 외우기 시험', retryWrong: !!retryWrong
  };
  renderQuizCard();
}

/* ---------- 회화·관용표현 대화 빈칸 문제 ---------- */
/* 표현이 문장에서 활용형으로 나와도(beating, carried out, put it off) 찾아내는 패턴 */
function idiomBlankRe(phrase) {
  var toks = String(phrase).toLowerCase().match(/[a-z']+/g) || [];
  if (!toks.length) return null;
  var first = toks[0];
  var stem = first.length >= 4 ? first.replace(/[ey]$/, '') : first;
  var escRe = function (t) { return t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
  var pat = '\\b' + escRe(stem) + '[a-z]*';
  var PRON = { "someone's": 1, "one's": 1, 'someone': 1, 'one': 1, 'oneself': 1 };
  for (var i = 1; i < toks.length; i++) {
    pat += "(?:\\s+[\\w'-]+)?\\s+" + (PRON[toks[i]] ? "[\\w']+" : escRe(toks[i]));
  }
  return new RegExp(pat + '\\b', 'i');
}
function buildIdiomBlankQuestion(entry, pool) {
  if (!entry || !entry.exA) return null;
  var src = entry.exB || entry.exA;
  var re = idiomBlankRe(entry.w);
  if (!re || !re.test(src)) return null;
  var sent = src.replace(re, '______');
  /* 회화 문제는 A/B 두 줄을 함께 보여 줘야 문맥이 살아요 (B만 있으면 정답이 뻔해지기도 해요) */
  var withA = false;
  if (entry.exA && entry.exA !== src) {
    sent = 'A: ' + entry.exA + '  B: ' + sent;
    withA = true;
  }
  var others = [];
  shuffle(pool.filter(function (x) { return x && x.w !== entry.w; })).forEach(function (x) {
    if (others.length >= 3) return;
    if (meaningClash(x.mean, entry.mean)) return;
    for (var i = 0; i < others.length; i++) if (meaningClash(others[i].mean, x.mean)) return;
    others.push(x);
  });
  if (others.length < 3) return null;
  var opts = [{ text: entry.w, correct: true, mean: entry.mean, word: entry.w }].concat(
    others.map(function (x) { return { text: x.w, correct: false, mean: x.mean, word: x.w }; }));
  return {
    /* 회화 빈칸은 보기에서 고르는 유형이라 빈칸 쓰기(conf)와 종류를 나눠요 (kind: 'blank') */
    kind: 'blank', key: String(entry.w).toLowerCase(), entry: entry,
    /* 문제 화면에서는 B의 해석을 감춰요 (해석이 곧 정답이 되니까) */
    opts: shuffle(opts), sentence: sent, ko: (!withA && entry.koA) ? 'A: ' + entry.koA : ''
  };
}

/* ---------- 회화·관용표현 화면 ---------- */
function idiomKinds() {
  var m = { all: IDIOMS.length };
  IDIOMS.forEach(function (e) { m[e.pos] = (m[e.pos] || 0) + 1; });
  return m;
}
function idiomList() {
  return IDIOMS.filter(function (e) { return idiomUi.kind === 'all' || e.pos === idiomUi.kind; });
}
function renderIdiomHome(kind) {
  UI.screen = 'idiomHome'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(renderHome);
  noteNav('idiomHome');
  setDday();
  if (kind) idiomUi.kind = kind;
  var k = idiomUi.kind;
  var list = idiomList();
  var counts = idiomKinds();
  var per = 20;
  var pages = Math.max(1, Math.ceil(list.length / per));
  if (idiomUi.page >= pages) idiomUi.page = 0;
  var chunk = list.slice(idiomUi.page * per, idiomUi.page * per + per);

  var html = '<section class="card">';
  html += '<p class="card-k">중앙대 대비 · 회화</p>';
  html += '<p class="h2">💬 회화 · 관용표현</p>';
  html += '<p class="muted">편입 회화에 자주 나오는 <b>관용표현 · 구동사 · 대화 응답</b>을 모았어요. 연상으로 뜻을 잡고, 대화 예문으로 쓰임을 확인한 뒤 바로 시험까지 봐요.</p>';
  html += '<div class="tiles">';
  html += '<div class="tile"><span class="t-k">전체</span><span class="t-v">' + fmt(counts.all || 0) + '<small>개</small></span></div>';
  html += '<div class="tile"><span class="t-k">관용표현</span><span class="t-v">' + fmt(counts['관용표현'] || 0) + '<small>개</small></span></div>';
  html += '<div class="tile"><span class="t-k">구동사</span><span class="t-v">' + fmt(counts['구동사'] || 0) + '<small>개</small></span></div>';
  html += '<div class="tile"><span class="t-k">회화 응답</span><span class="t-v">' + fmt(counts['회화'] || 0) + '<small>개</small></span></div>';
  html += '</div></section>';

  var n = Math.min(20, list.length);
  html += '<section class="card tight">';
  html += '<p class="card-k">먼저 외우기 · 암기카드 · 바로 시험</p>';
  var idiomSum = subSummary('idiom', list.map(function (e) { return String(e.w).toLowerCase(); }));
  html += '<button class="cta" type="button" data-act="idiom-cards"' + (list.length ? '' : ' disabled') + '>🃏 암기카드로 외우기 (' + fmt(list.length) + '장)</button>';
  html += '<p class="note">앞면은 표현만, 뒤집으면 <b>뜻 · 연상 · 대화 예문</b>이 나와요. 안다 <b>' + fmt(idiomSum.yes)
    + '</b> · 모른다 <b>' + fmt(idiomSum.no + idiomSum.vague) + '</b> · 아직 안 봄 <b>' + fmt(idiomSum.none) + '</b></p>';
  html += '<button class="btn-secondary" type="button" data-act="idiom-pre"' + (n ? '' : ' disabled') + '>💡 연상·어원으로 먼저 외우기 (' + n + '개)</button>';
  html += '<div class="btn-row2">';
  html += '<button class="btn-secondary" type="button" data-act="idiom-test" data-mode="mean"' + (n ? '' : ' disabled') + '>4지선다 ' + Math.min(15, list.length) + '문제</button>';
  html += '<button class="btn-secondary" type="button" data-act="idiom-test" data-mode="write"' + (n ? '' : ' disabled') + '>뜻 적기 ' + Math.min(15, list.length) + '문제</button>';
  html += '</div>';
  html += '<button class="btn-quiet" type="button" data-act="idiom-test" data-mode="blank"' + (n ? '' : ' disabled') + '>대화 빈칸 ' + Math.min(15, list.length) + '문제</button>';
  html += '</section>';

  html += '<div class="seg dense wrap quad" role="group" aria-label="표현 종류">';
  [['all', '전체'], ['관용표현', '관용표현'], ['구동사', '구동사'], ['회화', '회화 응답']].forEach(function (o) {
    html += '<button type="button" data-ikind="' + o[0] + '" aria-pressed="' + (k === o[0] ? 'true' : 'false') + '">'
      + o[1] + ' ' + (counts[o[0]] || 0) + '</button>';
  });
  html += '</div>';

  html += '<section class="card tight">';
  html += '<p class="card-k">표현 목록 <span class="cnt">' + fmt(list.length) + '개 · ' + (idiomUi.page + 1) + '/' + pages + '</span></p>';
  html += '<div class="wlist">';
  chunk.forEach(function (e) {
    html += '<div class="wrow"><div class="wrow-top"><span class="ww">' + esc(e.w) + '</span>' + speakBtn(e.w) + '</div>'
      + '<p class="wm">' + esc(e.mean) + '</p></div>';
  });
  html += '</div>';
  if (pages > 1) html += '<button class="btn-quiet" type="button" data-act="idiom-more">다른 표현 보기</button>';
  html += '</section>';
  html += '<button class="btn-secondary" type="button" data-act="idiom-home">홈으로</button>';

  el('app').innerHTML = html;
  bindSpeak();
  el('app').querySelectorAll('[data-ikind]').forEach(function (b) {
    b.addEventListener('click', function () { idiomUi.page = 0; renderIdiomHome(b.getAttribute('data-ikind')); });
  });
  var preBtn = el('app').querySelector('[data-act="idiom-pre"]');
  if (preBtn) preBtn.addEventListener('click', function () {
    var es = shuffle(list.slice()).slice(0, Math.min(20, list.length));
    startPreStudy(es, { label: '회화·관용표현', source: 'idiom', testMode: 'blank' });
  });
  var idiomCardBtn = el('app').querySelector('[data-act="idiom-cards"]');
  if (idiomCardBtn) idiomCardBtn.addEventListener('click', startIdiomCards);
  el('app').querySelectorAll('[data-act="idiom-test"]').forEach(function (b) {
    b.addEventListener('click', function () {
      var mode = b.getAttribute('data-mode');
      var es = shuffle(list.slice()).slice(0, Math.min(15, list.length));
      startPreTest(mode, es, '회화·관용표현');
    });
  });
  var more = el('app').querySelector('[data-act="idiom-more"]');
  if (more) more.addEventListener('click', function () { idiomUi.page += 1; renderIdiomHome(); });
  el('app').querySelector('[data-act="idiom-home"]').addEventListener('click', renderHome);
}

/* ============================================================
 * 🃏 암기카드 — 헷갈리는 단어 비교 · 회화·관용표현 · 접두사·어근
 * 메인 단어 암기카드와 같은 흐름(앞면 → 뒤집기 → 모르겠어요 / 애매해요 / 알아요)으로 외워요.
 * 진도는 state.subProg.{conf|idiom|prefix}에 따로 쌓아서 단어 진도(state.prog·통계)는 건드리지 않아요.
 * ============================================================ */
var SUB_LABEL = { conf: '헷갈리는 단어', idiom: '회화 · 관용표현', prefix: '접두사 · 어근' };
var subIntro = null;   /* {kind, cards, label, back} — 시작 전 화면 (세션 전용) */
var subCard = null;    /* {kind, label, cards, idx, flip, hint, rated, all, back} — 세션 전용 */
var subUi = { onlyTodo: true, mix: true };

function subStore(kind) {
  if (!state.subProg || typeof state.subProg !== 'object') state.subProg = {};
  if (!state.subProg[kind] || typeof state.subProg[kind] !== 'object') state.subProg[kind] = {};
  return state.subProg[kind];
}
function subGet(kind, key) {
  var m = subStore(kind);
  return m[String(key == null ? '' : key)] || null;
}
function subMark(kind, key, s) {
  var m = subStore(kind), k = String(key == null ? '' : key);
  var cur = m[k] || {};
  m[k] = { s: s, n: (cur.n || 0) + 1, t: new Date().toISOString() };   /* s: 0 모름 · 1 애매 · 2 알아요 */
  saveState(state);
}
function subSummary(kind, keys) {
  var out = { yes: 0, vague: 0, no: 0, none: 0, total: 0 };
  (keys || []).forEach(function (k) {
    out.total++;
    var e = subGet(kind, k);
    if (!e) out.none++;
    else if (e.s === 2) out.yes++;
    else if (e.s === 1) out.vague++;
    else out.no++;
  });
  return out;
}
function subWord(v) { return v === 2 ? '안다' : '모른다'; }

/* ---------- 카드 만들기 ---------- */
function confCards() {
  return (CONFUSABLES || []).map(function (g) {
    return { t: 'conf', key: g.id, g: g };
  });
}
function idiomCards(list) {
  return (list || IDIOMS || []).map(function (e) {
    return { t: 'idiom', key: String(e.w || '').toLowerCase(), e: e };
  });
}
/* 같은 어근 짝꿍(set)의 단어 하나가 카드 한 장 — 앞면에 접두사 + 어근을 보여 줘요 */
function prefixCardsOfRoot(r) {
  return ((r && r.words) || []).map(function (x) {
    return { t: 'prefix', key: 'r:' + r.id + ':' + String(x.w || '').toLowerCase(), set: r, x: x };
  });
}
/* 접두사 방향 지도에서 고른 접두사의 단어들 — 접두사 표시 + 방향 설명으로 카드를 만들어요 */
function prefixCardsOfPrefix(p) {
  return prefixPool(p).map(function (e) {
    var k = String(e.w || '').toLowerCase();
    return { t: 'prefix', key: 'p:' + p.id + ':' + k, p: p, e: e };
  });
}

/* ---------- 시작 화면 (미완료만 / 섞기 고르기) ---------- */
function openSubIntro(kind, cards, opts) {
  opts = opts || {};
  if (!cards || !cards.length) { toast('지금은 암기카드로 볼 항목이 없어요'); return; }
  subIntro = { kind: kind, cards: cards, label: opts.label || '', back: opts.back || null };
  renderSubIntro();
}
function renderSubIntro() {
  var s = subIntro;
  if (!s) { renderHome(); return; }
  UI.screen = 'subIntro'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(function () { var b = s.back; subIntro = null; if (typeof b === 'function') b(); else renderHome(); });
  noteNav('subIntro');
  setDday();
  var keys = s.cards.map(function (c) { return c.key; });
  var sum = subSummary(s.kind, keys);
  var todo = keys.length - sum.yes;
  var pickN = subUi.onlyTodo ? todo : keys.length;
  var html = '<section class="card">';
  html += '<p class="card-k">🃏 암기카드 · ' + esc(SUB_LABEL[s.kind] || '') + '</p>';
  html += '<p class="h2">' + esc(s.label || SUB_LABEL[s.kind] || '') + '</p>';
  html += '<p class="muted">앞면을 보고 <b>카드를 눌러 뒤집은 뒤</b> 모른다 · 안다를 눌러요. 뜻·차이·예문은 뒷면에 한 번에 나오고, <kbd>/</kbd>를 누르면 정답 없이 암기팁만 볼 수 있어요.</p>';
  html += '<div class="tiles">';
  html += tileHtml('안다', fmt(sum.yes), '개', 'blue');
  html += tileHtml('모른다', fmt(sum.no + sum.vague), '개', (sum.no + sum.vague) ? 'warn' : '');
  html += tileHtml('아직 안 봤어요', fmt(sum.none), '개');
  html += '</div>';
  html += '<div class="seg dense" role="group" aria-label="볼 카드 범위">';
  html += '<button type="button" data-subonly="1" aria-pressed="' + (subUi.onlyTodo ? 'true' : 'false') + '">미완료만 ' + fmt(todo) + '장</button>';
  html += '<button type="button" data-subonly="0" aria-pressed="' + (subUi.onlyTodo ? 'false' : 'true') + '">전체 ' + fmt(keys.length) + '장</button>';
  html += '</div>';
  html += '<div class="seg dense" role="group" aria-label="카드 순서">';
  html += '<button type="button" data-submix="1" aria-pressed="' + (subUi.mix ? 'true' : 'false') + '">섞어서</button>';
  html += '<button type="button" data-submix="0" aria-pressed="' + (subUi.mix ? 'false' : 'true') + '">순서대로</button>';
  html += '</div>';
  html += '<button class="cta" type="button" data-act="substart"' + (pickN ? '' : ' disabled') + '>🃏 암기카드 시작 (' + fmt(pickN) + '장)</button>';
  if (!pickN) html += '<p class="note">이 카드는 다 <b>안다</b>로 넘겼어요. <b>전체</b>로 바꾸면 한 번 더 볼 수 있어요.</p>';
  html += '<button class="btn-secondary" type="button" data-act="subback">돌아가기</button>';
  html += '</section>';
  el('app').innerHTML = html;
  el('app').querySelectorAll('[data-subonly]').forEach(function (b) {
    b.addEventListener('click', function () { subUi.onlyTodo = b.getAttribute('data-subonly') === '1'; renderSubIntro(); });
  });
  el('app').querySelectorAll('[data-submix]').forEach(function (b) {
    b.addEventListener('click', function () { subUi.mix = b.getAttribute('data-submix') === '1'; renderSubIntro(); });
  });
  el('app').querySelector('[data-act="substart"]').addEventListener('click', function () {
    if (!subIntro) return;
    if (!launchSubCards(subIntro.kind, subIntro.cards, { onlyTodo: subUi.onlyTodo, mix: subUi.mix, label: subIntro.label, back: subIntro.back })) {
      toast('미완료 카드가 없어요 — ‘전체’로 바꿔 보세요');
    }
  });
  el('app').querySelector('[data-act="subback"]').addEventListener('click', function () {
    var b = subIntro && subIntro.back;
    subIntro = null;
    if (typeof b === 'function') b(); else renderHome();
  });
}

function launchSubCards(kind, allCards, opts) {
  opts = opts || {};
  var pool = (allCards || []).filter(function (c) {
    if (!opts.onlyTodo) return true;
    var st = subGet(kind, c.key);
    return !st || st.s !== 2;
  });
  if (!pool.length) return false;
  subCard = {
    kind: kind, label: opts.label || '', cards: opts.mix ? shuffle(pool) : pool.slice(),
    idx: 0, flip: false, hint: false, rated: { yes: 0, vague: 0, no: 0 },
    all: allCards || [], back: opts.back || null
  };
  resetAutoSpeak();
  renderSubCard();
  return true;
}

/* ---------- 카드 화면 ---------- */
/* 회화 문구의 줄바꿈 — 'A: …  B: …'는 B 앞에서 한 줄 내려요 */
function subPhraseHtml(text) {
  var parts = String(text == null ? '' : text).split(/\s*\n\s*/);
  if (parts.length === 1) {
    var line = parts[0].replace(/\s+/g, ' ').trim();
    if (/(^|\s)B:\s/.test(line) && /(^|\s)A:\s/.test(line)) parts = line.split(/\s+(?=B:\s)/);
    else parts = [line];
  }
  return parts.map(function (p) { return esc(String(p).replace(/\s+/g, ' ').trim()); }).join('<br>');
}

function subFrontHtml(c) {
  if (c.t === 'conf') {
    var words = (c.g && c.g.words) || [];
    var html = '<div class="cf-list' + (words.length > 2 ? ' many' : '') + '">';
    words.forEach(function (w) {
      html += '<div class="cf-row"><span class="word">' + esc(w) + '</span></div>';
    });
    return html + '</div>';
  }
  if (c.t === 'idiom') {
    return '<div class="word-row"><span class="word word-phrase">' + subPhraseHtml(c.e.w) + '</span>' + speakBtn(c.e.w) + '</div>';
  }
  if (c.set) {
    var x = c.x, set = c.set;
    return '<div class="word-row"><span class="word">' + esc(x.w) + '</span>' + speakBtn(x.w) + '</div>'
      + '<div class="pdec"><span class="pp"><b>' + esc(x.pf) + '</b><i>' + esc(x.pd) + '</i></span>'
      + '<span class="pops">+</span><span class="pp"><b>' + esc(x.rt || set.root) + '</b><i>'
      + esc(x.rt ? '' : set.rootKo) + '</i></span></div>';
  }
  var p = c.p, e = c.e;
  return '<div class="word-row"><span class="word">' + esc(e.w) + '</span>' + speakBtn(e.w) + '</div>'
    + '<span class="pf-key">' + esc(p.chip) + '</span>';
}

function subHintHtml(c) {
  if (c.t === 'conf') {
    var rows = ((c.g && c.g.words) || []).map(function (w) {
      var e = BY_WORD[String(w).toLowerCase()];
      return e ? '<b>' + esc(w) + '</b> ' + esc(e.pos || '') : '';
    }).filter(Boolean);
    return '<div class="pre-hint"><b>품사 힌트</b>' + rows.join(' · ') + '</div>';
  }
  if (c.t === 'idiom') return '<div class="pre-hint"><b>연상</b> ' + esc(maskMeaningInAssoc(c.e, String(c.e.assoc || c.e.tip || '-'))) + '</div>';
  if (c.set) {
    return '<div class="pre-hint"><b>접두사 방향</b> ' + esc(c.x.pf) + ' = ' + esc(c.x.pd)
      + ' · 어근 ' + esc(c.set.root) + ' = ' + esc(c.set.rootKo) + '</div>';
  }
  return '<div class="pre-hint"><b>접두사 방향</b> ' + esc(c.p.key) + (c.p.dir ? ' — ' + esc(c.p.dir) : '') + '</div>';
}

function subBackHtml(c) {
  if (c.t === 'conf') {
    var g = c.g || {};
    var html = '';
    ((g.words) || []).forEach(function (w) {
      var e = BY_WORD[String(w).toLowerCase()];
      var d = (g.drill || {})[w] || {};
      html += '<div class="cf-block">';
      html += '<div class="cf-head"><span class="cf-w">' + esc(w) + '</span>'
        + (e && e.pos ? '<span class="pos">' + esc(e.pos) + '</span>' : '') + '</div>';
      html += '<div class="fb-answer">' + (e ? sensesHtml(e) : '') + '</div>';
      if ((g.diff || {})[w]) html += '<div class="diffbox"><b>구별 포인트</b>' + esc(g.diff[w]) + '</div>';
      if (d.en) html += '<div class="pre-ex"><b>예문</b><p class="pre-en">' + esc(d.en) + '</p>'
        + (d.ko ? '<p class="pre-ko">' + esc(d.ko) + '</p>' : '') + '</div>';
      html += '</div>';
    });
    return html;
  }
  if (c.t === 'idiom') {
    var ie = c.e;
    var out = '<div class="pre-mean">' + sensesHtml(ie) + '</div>';
    if (ie.assoc) out += '<div class="pre-box"><b>연상</b><p>' + esc(ie.assoc) + '</p></div>';
    out += dialogueHtml(ie);
    if (ie.tip) out += '<div class="pre-box"><b>유래 · 쓰임</b><p>' + esc(ie.tip) + '</p></div>';
    out += synChipsHtml(ie);
    return out;
  }
  if (c.set) {
    var x = c.x, set = c.set;
    /* 앞면에 이미 '접두사 + 어근' 칸이 있으니, 뒷면은 방향 의미부터 시작해요 */
    var b = '<div class="diffbox"><b>접두사 방향</b>' + esc(x.pf) + ' = ' + esc(x.pd)
      + ' · 어근 ' + esc(x.rt || set.root) + ' = ' + esc(x.rt ? '' : set.rootKo) + '</div>';
    b += '<p class="pmean"><span class="pops">→</span> ' + esc(x.mean) + '</p>';
    if (x.nu) b += '<p class="pnu">' + esc(x.nu) + '</p>';
    var xe = BY_WORD[String(x.w).toLowerCase()];
    if (xe && xe.ex) b += '<div class="pre-ex"><b>예문</b><p class="pre-en">' + esc(xe.ex) + '</p>'
      + (xe.ko ? '<p class="pre-ko">' + esc(xe.ko) + '</p>' : '') + '</div>';
    var sibs = (set.words || []).filter(function (o) { return o.w !== x.w; });
    if (sibs.length) {
      b += '<div class="pre-syn"><b>같은 어근 연결 단어</b> ' + sibs.map(function (o) {
        return '<span class="chipx"><b>' + esc(o.pf) + '</b> ' + esc(primaryMean(o)) + '</span>';
      }).join('') + '</div>';
    }
    return b;
  }
  /* 접두사 방향 지도에서 온 카드 */
  var p = c.p, e = c.e;
  var h = '<div class="diffbox"><b>접두사 방향</b>' + esc(p.chip) + ' = ' + esc(p.key)
    + (p.dir ? ' — ' + esc(p.dir) : '') + '</div>';
  h += '<div class="pre-mean">' + sensesHtml(e) + '</div>';
  if (e.ex) h += '<div class="pre-ex"><b>예문</b><p class="pre-en">' + esc(e.ex) + '</p>'
    + (e.ko ? '<p class="pre-ko">' + esc(e.ko) + '</p>' : '') + '</div>';
  var sib = prefixPool(p).filter(function (o) { return String(o.w).toLowerCase() !== String(e.w).toLowerCase(); }).slice(0, 6);
  if (sib.length) {
    h += '<div class="pre-syn"><b>같은 접두사 연결 단어</b> ' + sib.map(function (o) {
      return '<span class="chipx"><b>' + esc(o.w) + '</b> ' + esc(primaryMean(o)) + '</span>';
    }).join('') + '</div>';
  }
  return h;
}

function subRateHtml() {
  return '<div class="rate">'
    + '<button class="r-no" type="button" data-rate="0"><span>모른다</span><span class="rk">0</span></button>'
    + '<button class="r-yes" type="button" data-rate="2"><span>안다</span><span class="rk">9</span></button>'
    + '</div>';
}

/* 암기카드 앞면에서 읽어 줄 말 — 헷갈리는 단어는 첫 단어(또는 2~3개를 짧게), 회화는 표현 그대로 */
function subSpeakText(c) {
  if (!c) return '';
  if (c.t === 'conf') {
    var ws = ((c.g && c.g.words) || []).slice(0, 3);
    if (!ws.length) return '';
    var t = ws.join(', ');
    return t.length > 48 ? String(ws[0]) : t;   /* 너무 길면 첫 단어만 */
  }
  if (c.t === 'idiom') return String((c.e && c.e.w) || '');
  if (c.set) return String((c.x && c.x.w) || '');
  return String((c.e && c.e.w) || '');
}

function renderSubCard() {
  var s = subCard;
  if (!s) { renderHome(); return; }
  if (s.idx >= s.cards.length) { renderSubDone(false); return; }
  UI.screen = 'subCard'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(subCardQuit);
  noteNav('subCard');
  document.body.classList.add('cardview');
  setDday();
  var c = s.cards[s.idx];
  var prev = subGet(s.kind, c.key);
  autoSpeakOnce('sub|' + s.kind + '|' + s.idx + '|' + String(c.key).toLowerCase(), subSpeakText(c));
  var html = topbarHtml(s.idx, s.cards.length, 'subquit');
  html += '<section class="card subcard">';
  html += '<div class="study-head"><span class="kind blue">암기카드</span>'
    + '<span class="kind">' + esc(SUB_LABEL[s.kind] || '') + '</span>'
    + (prev ? '<span class="kind">지난번 ' + esc(subWord(prev.s)) + '</span>' : '')
    + '</div>';
  html += '<div class="row-mini">' + undoBtnHtml('sub-undo', !!(s.undoStack && s.undoStack.length)) + '</div>';
  if (c.isRequeue) {
    var subEntry = c.e || (c.x && BY_WORD[String(c.x.w).toLowerCase()]) || null;
    html += retryBannerHtml(subEntry, retryWrongN(c), retryStreak(c),
      s.flip ? '' : (subEntry && subEntry.assoc ? null : subHintHtml(c)));
  }
  html += subFrontHtml(c);
  if (!s.flip) {
    if (s.hint) html += subHintHtml(c);
    html += '<button class="pre-hint-btn" type="button" data-act="subhint">' + (s.hint ? '힌트 닫기' : '💡 힌트만 보기') + ' <kbd>/</kbd></button>';
    html += '<button class="cta" type="button" data-act="subflip">뒤집어서 뜻 보기</button>';
    html += '<p class="pre-flip"><kbd>Space</kbd> 또는 카드를 누르면 뒤집혀요</p>';
  } else {
    html += '<div class="divider"></div>';
    html += subBackHtml(c);
    html += '<p class="kbd-hint" style="margin-top:10px"><kbd>0</kbd> 모른다 · <kbd>9</kbd> 안다</p>';
  }
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  if (s.flip) showSubBar();   /* 평가 버튼은 화면 아래에 고정 — 해설이 길어도 바로 누를 수 있게 */
  var cardEl = el('app').querySelector('.subcard');
  if (cardEl) {
    cardEl.addEventListener('click', function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest('button')) return;
      subFlip();
    });
  }
  var subUndoBtn = el('sub-undo');
  if (subUndoBtn) subUndoBtn.addEventListener('click', subUndo);
  var qb = el('app').querySelector('[data-act="subquit"]');
  if (qb) qb.addEventListener('click', subCardQuit);
  var fb = el('app').querySelector('[data-act="subflip"]');
  if (fb) fb.addEventListener('click', function (ev) { ev.stopPropagation(); subFlip(); });
  var hb = el('app').querySelector('[data-act="subhint"]');
  if (hb) hb.addEventListener('click', function (ev) { ev.stopPropagation(); subToggleHint(); });
  el('app').querySelectorAll('[data-rate]').forEach(function (b) {
    b.addEventListener('click', function (ev) { ev.stopPropagation(); subRateCurrent(parseInt(b.getAttribute('data-rate'), 10)); });
  });
}

function subFlip() {
  if (!subCard) return;
  subCard.flip = !subCard.flip;
  renderSubCard();
}
/* 카드 아래에 고정하는 평가 버튼 줄 (모른다 · 안다) */
function showSubBar() {
  var old = el('actionbar');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  var bar = document.createElement('div');
  bar.className = 'actionbar';
  bar.id = 'actionbar';
  bar.innerHTML = '<div class="inner">' + subRateHtml()
    + '<p class="kbd-hint bar-hint"><kbd>0</kbd> 모른다 · <kbd>9</kbd> 안다</p></div>';
  document.body.appendChild(bar);
  document.body.classList.add('has-bar');
  var ub = bar.querySelector('[data-act="pre-undo"]'); if (ub) ub.addEventListener('click', function (ev) { ev.stopPropagation(); preUndo(); });
  bar.querySelectorAll('[data-rate]').forEach(function (b) {
    b.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      subRateCurrent(parseInt(b.getAttribute('data-rate'), 10));
    });
  });
  UI.nextFn = null;
}
function subToggleHint() {
  if (!subCard) return;
  subCard.hint = !subCard.hint;
  renderSubCard();
}
function subRateCurrent(v) {
  var sc = subCard;
  if (!sc) return;
  var c = sc.cards[sc.idx];
  if (!c) return;
  subPushUndo();
  var subConfirm = v === 2 && c.isRequeue && retryStreak(c) < 1;
  if (!subConfirm) subMark(sc.kind, c.key, v);   /* 완료 기록은 연속 2번째 안다에서 */
  if (!sc.rated) sc.rated = { yes: 0, vague: 0, no: 0 };
  if (!c.isRequeue) {
    if (v === 2) sc.rated.yes++;
    else if (v === 1) sc.rated.vague++;
    else sc.rated.no++;
  }
  if (v !== 2 || subConfirm) {
    var copy = {}; for (var kk in c) copy[kk] = c[kk];
    copy.isRequeue = (c.isRequeue || 0) + 1;
    copy.wrongN = subConfirm ? retryWrongN(c) : retryWrongN(c) + 1;
    copy.retryStreak = subConfirm ? 1 : 0;
    requeueIn(sc.cards, sc.idx, copy);
    if (subConfirm) toast('🔁 한 번 더 맞히면 완료예요 (연속 정답 1/2)');
  }
  sc.idx++;
  sc.flip = false;   /* 다음 카드는 항상 앞면부터 (답이 먼저 보이지 않게) */
  sc.hint = false;
  renderSubCard();
}
function subCardQuit() {
  var sc = subCard;
  if (!sc) { renderHome(); return; }
  if (!sc.idx) {
    subCard = null;
    if (typeof sc.back === 'function') sc.back(); else renderHome();
    return;
  }
  renderSubDone(true);
}

function renderSubDone(quit) {
  var sc = subCard;
  if (!sc) { renderHome(); return; }
  UI.screen = 'subDone'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(function () { subCard = null; if (typeof sc.back === 'function') sc.back(); else renderHome(); });
  noteNav('subDone');
  setDday();
  var r = sc.rated || { yes: 0, vague: 0, no: 0 };
  var done = Math.min(sc.idx, sc.cards.length);
  var rest = Math.max(0, sc.cards.length - done);
  var again = r.no;
  var html = '<section class="card">';
  html += '<p class="card-k">암기카드 · ' + esc(SUB_LABEL[sc.kind] || '') + (quit ? ' · 여기까지' : ' 끝') + '</p>';
  html += '<p class="result-num">' + done + '<small>장 봤어요</small></p>';
  html += '<div class="result-row"><span>안다</span><b>' + r.yes + '장</b></div>';
  html += '<div class="result-row"><span>모른다</span><b' + (r.no ? ' class="red"' : '') + '>' + r.no + '장</b></div>';
  if (quit && rest) html += '<p class="note">여기까지 누른 평가는 그대로 저장됐어요. 남은 <b>' + rest + '장</b>은 이어서 볼 수 있어요.</p>';
  html += '<p class="muted">모른다로 남긴 카드는 <b>미완료</b>로 남아서 다음에 다시 나와요.</p>';
  html += '</section>';
  html += '<section class="card">';
  if (rest) {
    html += '<button class="cta" type="button" data-act="submore">남은 ' + rest + '장 이어서</button>';
  } else if (again) {
    html += '<button class="cta" type="button" data-act="subagain">모른 카드 ' + again + '장 한 번 더</button>';
  }
  html += '<button class="btn-secondary" type="button" data-act="suball">전체 한 번 더 보기</button>';
  html += '<button class="btn-secondary" type="button" data-act="subbacklist">목록으로</button>';
  html += '<button class="btn-quiet" type="button" data-act="subhome">홈으로</button>';
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  function relaunch(onlyTodo) {
    var kind = sc.kind, all = sc.all, label = sc.label, back = sc.back;
    subCard = null;
    if (!launchSubCards(kind, all, { onlyTodo: onlyTodo, mix: subUi.mix, label: label, back: back })) {
      toast(onlyTodo ? '남은 카드가 없어요' : '카드가 없어요');
      renderSubIntro();
    }
  }
  var mb = el('app').querySelector('[data-act="submore"]');
  if (mb) mb.addEventListener('click', function () { relaunch(true); });
  var ab = el('app').querySelector('[data-act="subagain"]');
  if (ab) ab.addEventListener('click', function () { relaunch(true); });
  el('app').querySelector('[data-act="suball"]').addEventListener('click', function () { relaunch(false); });
  el('app').querySelector('[data-act="subbacklist"]').addEventListener('click', function () {
    subCard = null;
    if (typeof sc.back === 'function') sc.back(); else renderHome();
  });
  el('app').querySelector('[data-act="subhome"]').addEventListener('click', function () {
    subCard = null; subIntro = null; renderHome();
  });
}

/* ---------- 각 화면에서 암기카드 열기 ---------- */
function startConfCards() {
  openSubIntro('conf', confCards(), {
    label: '헷갈리는 단어 ' + fmt(CONFUSABLES.length) + '묶음',
    back: renderConfList
  });
}
function startConfCardsOne(g) {
  openSubIntro('conf', confCards().filter(function (c) { return c.g.id === g.id; }), {
    label: (g.words || []).join(' / '),
    back: function () { renderConfCompare(g); }
  });
}
function startIdiomCards() {
  var list = idiomList();
  openSubIntro('idiom', idiomCards(list), {
    label: '회화 · 관용표현 ' + fmt(list.length) + '개',
    back: function () { renderIdiomHome(); }
  });
}
function startPrefixCardsOf(p) {
  var cards = prefixCardsOfPrefix(p);
  openSubIntro('prefix', cards, {
    label: p.chip + ' · ' + p.key + ' ' + fmt(cards.length) + '단어',
    back: function () { renderPrefixHome('map'); }
  });
}
function startPrefixCardsOfRoot(r) {
  openSubIntro('prefix', prefixCardsOfRoot(r), {
    label: r.root + ' (' + r.rootKo + ') ' + fmt((r.words || []).length) + '단어',
    back: function () { renderPrefixRoot(r.id); }
  });
}

/* ---------- 홈: 먼저 외우기 카드 ---------- */
function preCardHtml(avail) {
  var want = preCountWanted();
  var sess = preGetSession();
  var isResume = sess && sess.words && sess.idx < sess.words.length;
  var n = isResume ? sess.words.length : Math.min(want, avail);
  var seenN = preTodaySeen();
  var html = '<section class="card precard-home">';
  html += '<div class="pre-badge">💡 연상 · 어원 먼저 외우기</div>';
  html += '<p class="h2">먼저 외우기</p>';
  html += '<p class="muted">뜻을 맞히기 전에 <b>연상법과 어원</b>부터 보고, 카드를 뒤집어 확인한 뒤 평가해요. 지금 출제 설정(난이도·기출 없는 단어 빼기) 안에서 골라 봐요.</p>';
  html += '<div class="seg dense" role="group" aria-label="먼저 외울 단어 수">';
  [100, 150, 300, 500, 700].forEach(function (k) {
    html += '<button type="button" data-prec="' + k + '" aria-pressed="' + (want === k ? 'true' : 'false') + '">' + k + '개</button>';
  });
  html += '</div>';
  html += '<button class="cta" type="button" data-act="pre-start"' + (n ? '' : ' disabled') + '>'
    + (isResume ? '이어서 먼저 외우기 (' + (sess.idx + 1) + ' / ' + sess.words.length + ')' : (seenN ? '이어서 먼저 외우기' : '연상·어원으로 먼저 외우기') + ' (' + n + '개)') + '</button>';
  if (isResume) {
    html += '<p class="note" style="color:var(--brand,#3182f6);font-weight:700;">진행 중인 ' + sess.words.length + '개 세트가 있어요 (' + (sess.idx + 1) + '번째 보는 중 · ' + sess.idx + '개 완료). 누르면 바로 이어서 나와요.</p>';
  }
  html += '<button class="btn-quiet" type="button" data-act="prestart-home">처음부터 훑기</button>';
  html += '<button class="btn-secondary" type="button" data-act="pre-easy">🌱 쉬운 단어 따로 외우기 · 쉬운 순서 (' + want + '개)</button>';
  html += '<button class="btn-secondary" type="button" data-act="pre-easy-write">✍️ 쉬운 단어 뜻 쓰기 · 타이핑 (' + want + '개)</button>';
  html += '<button class="btn-secondary" type="button" data-act="pre-important">⭐ 중요 순서로 외우기 (' + want + '개)</button>';
  html += '<button class="btn-secondary" type="button" data-act="pre-important-write">✍️ 중요 순서 뜻 쓰기 · 타이핑 (' + want + '개)</button>';
  html += '<button class="btn-secondary" type="button" data-act="export">💾 진도 파일로 저장하기</button>';
  html += '<button class="btn-secondary" type="button" data-act="import">📂 진도 파일 불러오기</button>';
  html += '<input id="import-file" type="file" accept=".json,application/json" style="display:none;">';
  var unkBtnN = unknownBoxCount();
  html += '<button class="btn-secondary" type="button" data-act="pre-unknown-study"' + (unkBtnN ? '' : ' disabled') + '>📕 모르는 단어만 따로 공부하기 (' + fmt(unkBtnN) + '개)</button>';
  var knownBtnN = knownList().length;
  if (knownBtnN) html += '<button class="btn-quiet" type="button" data-act="known-list">✅ 아는 단어 (' + fmt(knownBtnN) + '개) 보기</button>';
  html += '<p class="note">' + (seenN ? '오늘 <b>' + seenN + '개</b>를 이미 훑었어요. ' : '')
    + (avail ? '아직 안 본 빈출 단어 <b>' + fmt(avail) + '개</b>.' : '오늘 훑을 새 빈출 단어가 없어요 — 기출에 나온 복습 단어로 채워요.')
    + ' <b>처음부터 훑기</b>는 빈출 단어를 맨 앞부터 다시 봐요.</p>';
  var doneN = preDoneKeys().length;
  html += '<p class="note">아래 출제 설정(난이도·순서) 기준으로 나와요.'
    + (doneN ? ' <b>안다</b>로 뺀 <b>' + fmt(doneN) + '개</b>도 빼고 나와요.' : '') + '</p>';
  html += '</section>';
  return html;
}

/* ============================================================
 * 🃏 심플 암기카드 (전체 · 500개 · 100개 · 랜덤 · 안다/모른다 제외)
 * ============================================================ */
var FC_LS = 'memapp.fc.v1';
var FC = null;

function fcLoadCfg() {
  try {
    var d = JSON.parse(localStorage.getItem(FC_LS) || 'null');
    if (d && typeof d === 'object') return d;
  } catch (e) {}
  return { size: '500', chunk: 0, order: 'seq', filter: 'all', excludeKnown: true, excludeUnknown: false };
}
function fcSaveCfg() {
  if (!FC) return;
  try { localStorage.setItem(FC_LS, JSON.stringify(FC.cfg)); } catch (e) {}
  try { if (typeof pushCloudSync === 'function') pushCloudSync(false); } catch (e) {}
}

function fcPool(cfg) {
  var list = [];
  for (var i = 0; i < WORDS.length; i++) {
    var w = WORDS[i];
    var k = String(w.w).toLowerCase();
    if (cfg.filter === 'unknown') {
      if (!isUnknownBoxed(k)) continue;
    } else if (cfg.filter === 'star') {
      if (!isStarred(k)) continue;
    } else {
      if (cfg.excludeKnown && isKnown(k)) continue;
      if (cfg.excludeUnknown && isUnknownBoxed(k)) continue;
    }
    list.push(w);
  }
  return list;
}

function renderFlashcardHome() {
  UI.screen = 'flashcardHome'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(renderHome);
  noteNav('flashcardHome');
  document.body.classList.remove('cardview');
  setDday();
  var cfg = (FC && FC.cfg) || fcLoadCfg();
  if (!FC) FC = { cfg: cfg, cards: [], idx: 0, flip: false, cur: null };
  var pool = fcPool(cfg);
  var sz = cfg.size === 'all' ? pool.length : Math.max(1, parseInt(cfg.size, 10) || 500);
  var numChunks = cfg.size === 'all' ? 1 : Math.max(1, Math.ceil(pool.length / sz));
  if (cfg.chunk >= numChunks) cfg.chunk = 0;

  var html = '<section class="card">';
  html += '<p class="card-k">🃏 심플 암기카드</p>';
  html += '<p class="h2">앞면 단어 → 뒤집어 뜻 · 새 암기팁</p>';
  html += '<p class="muted">아는 단어는 빼고, 모르는 단어만 모아서 빠르게 넘겨 보세요. 진도도 그대로 연동돼요.</p>';

  html += '<p class="seg-k">카드 필터</p>';
  html += '<div class="seg dense" role="group" aria-label="카드 필터">';
  [['all', '전체'], ['unknown', '📕 모르는 단어만'], ['star', '★ 보관함만']].forEach(function (o) {
    html += '<button type="button" data-fcfilter="' + o[0] + '" aria-pressed="' + (cfg.filter === o[0] ? 'true' : 'false') + '">' + o[1] + '</button>';
  });
  html += '</div>';

  if (cfg.filter === 'all') {
    html += '<div class="seg dense" style="margin-top:8px" role="group" aria-label="제외 설정">';
    html += '<button type="button" data-fcexk="1" aria-pressed="' + (cfg.excludeKnown ? 'true' : 'false') + '">✅ 아는 단어 빼기</button>';
    html += '<button type="button" data-fcexu="1" aria-pressed="' + (cfg.excludeUnknown ? 'true' : 'false') + '">📕 모르는 단어 빼기</button>';
    html += '</div>';
  }

  html += '<p class="seg-k">볼 개수</p>';
  html += '<div class="seg dense" role="group" aria-label="볼 개수">';
  [['all', '전체 (' + fmt(pool.length) + ')'], ['500', '500개씩'], ['100', '100개씩']].forEach(function (o) {
    html += '<button type="button" data-fcsize="' + o[0] + '" aria-pressed="' + (cfg.size === o[0] ? 'true' : 'false') + '">' + o[1] + '</button>';
  });
  html += '</div>';

  if (cfg.size !== 'all' && numChunks > 1) {
    html += '<p class="seg-k">구간 고르기</p>';
    html += '<div class="seg dense" style="flex-wrap:wrap;gap:6px" role="group" aria-label="구간">';
    for (var c = 0; c < numChunks; c++) {
      var st = c * sz + 1, ed = Math.min(pool.length, (c + 1) * sz);
      html += '<button type="button" style="flex:0 0 auto;padding:7px 11px" data-fcchunk="' + c + '" aria-pressed="' + (cfg.chunk === c ? 'true' : 'false') + '">' + st + '~' + ed + '</button>';
    }
    html += '</div>';
  }

  html += '<p class="seg-k">순서</p>';
  html += '<div class="seg dense" role="group" aria-label="순서">';
  [['seq', '순서대로'], ['random', '🔀 랜덤 섞기']].forEach(function (o) {
    html += '<button type="button" data-fcorder="' + o[0] + '" aria-pressed="' + (cfg.order === o[0] ? 'true' : 'false') + '">' + o[1] + '</button>';
  });
  html += '</div>';

  var chunkCount = cfg.size === 'all' ? pool.length : Math.max(0, Math.min(pool.length, (cfg.chunk + 1) * sz) - cfg.chunk * sz);
  html += '<button class="cta" type="button" id="fc-start"' + (chunkCount ? '' : ' disabled') + '>암기카드 시작하기 (' + fmt(chunkCount) + '장)</button>';
  html += '<button class="btn-secondary" type="button" id="fc-home">홈으로</button>';
  html += '</section>';
  el('app').innerHTML = html;

  el('app').querySelectorAll('[data-fcfilter]').forEach(function (b) {
    b.addEventListener('click', function () { cfg.filter = b.getAttribute('data-fcfilter'); cfg.chunk = 0; fcSaveCfg(); renderFlashcardHome(); });
  });
  var exk = el('app').querySelector('[data-fcexk]');
  if (exk) exk.addEventListener('click', function () { cfg.excludeKnown = !cfg.excludeKnown; cfg.chunk = 0; fcSaveCfg(); renderFlashcardHome(); });
  var exu = el('app').querySelector('[data-fcexu]');
  if (exu) exu.addEventListener('click', function () { cfg.excludeUnknown = !cfg.excludeUnknown; cfg.chunk = 0; fcSaveCfg(); renderFlashcardHome(); });
  el('app').querySelectorAll('[data-fcsize]').forEach(function (b) {
    b.addEventListener('click', function () { cfg.size = b.getAttribute('data-fcsize'); cfg.chunk = 0; fcSaveCfg(); renderFlashcardHome(); });
  });
  el('app').querySelectorAll('[data-fcchunk]').forEach(function (b) {
    b.addEventListener('click', function () { cfg.chunk = parseInt(b.getAttribute('data-fcchunk'), 10) || 0; fcSaveCfg(); renderFlashcardHome(); });
  });
  el('app').querySelectorAll('[data-fcorder]').forEach(function (b) {
    b.addEventListener('click', function () { cfg.order = b.getAttribute('data-fcorder'); fcSaveCfg(); renderFlashcardHome(); });
  });
  var sb = el('fc-start');
  if (sb) sb.addEventListener('click', fcStart);
  var hb = el('fc-home');
  if (hb) hb.addEventListener('click', renderHome);
}

function fcStart() {
  var cfg = (FC && FC.cfg) || fcLoadCfg();
  var pool = fcPool(cfg);
  var sz = cfg.size === 'all' ? pool.length : Math.max(1, parseInt(cfg.size, 10) || 500);
  var slice = cfg.size === 'all' ? pool.slice() : pool.slice(cfg.chunk * sz, (cfg.chunk + 1) * sz);
  if (!slice.length) { toast('볼 카드가 없어요'); return; }
  if (cfg.order === 'random') slice = shuffle(slice);
  FC = { cfg: cfg, cards: slice, idx: 0, flip: false, cur: slice[0] };
  resetAutoSpeak();
  renderFlashcard();
}

function renderFlashcard() {
  if (!FC || !FC.cards.length) { renderFlashcardHome(); return; }
  if (FC.idx >= FC.cards.length) { FC.idx = 0; }
  if (FC.idx < 0) { FC.idx = FC.cards.length - 1; }
  FC.cur = FC.cards[FC.idx];
  var e = FC.cur;
  markTodayDone(e.w);
  UI.screen = 'flashcard'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(renderFlashcardHome);
  noteNav('flashcard');
  document.body.classList.add('cardview');
  setDday();
  autoSpeakOnce('fc|' + FC.idx + '|' + String(e.w).toLowerCase(), e.w);

  var html = topbarHtml(FC.idx, FC.cards.length, 'fcquit');
  html += '<section class="card precard" id="fc-card">';
  html += '<div class="study-head"><span class="kind blue">암기카드</span>'
    + '<button class="kind" type="button" id="fc-shuffle">' + (FC.cfg.order === 'random' ? '🔀 랜덤' : '순서대로') + '</button>'
    + '<button class="kind" type="button" id="fc-cfg">설정 ▾</button></div>';
  var key = String(e.w || '').toLowerCase();
  if (BY_WORD[key]) html += starToggleHtml(key);
  html += '<div class="word-row"><span class="word' + (String(e.w).indexOf(' ') !== -1 ? ' word-phrase' : '') + '">'
    + esc(e.w) + '</span>' + speakBtn(e.w) + '</div>';
  html += '<p class="pos center">' + esc(e.pos || '') + '</p>';
  var fcRetry = (FC.retry || {})[key];
  if (fcRetry && fcRetry.wrongN) html += retryBannerHtml(e, fcRetry.wrongN, fcRetry.retryStreak || 0, FC.flip ? '' : null);
  if (!FC.flip) {
    html += '<p class="pre-flip" style="margin-top:28px"><kbd>Space</kbd> 또는 카드를 눌러 뜻 · 새 암기팁 보기</p>';
  } else {
    html += '<div class="pre-mean">' + sensesHtml(e) + '</div>';
    html += detailDescHtml(e);
    html += '<div class="pre-two">'
      + '<div class="pre-box"><b>연상 암기팁</b><p>' + esc(e.assoc || '-') + '</p></div>'
      + '<div class="pre-box"><b>어원</b><p>' + esc(e.tip || '-') + '</p></div>'
      + '</div>';
    html += derBlockHtml(e);
    html += exampleBlockHtml(e);
    html += synChipsHtml(e);
  }
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();

  var cardEl = el('fc-card');
  if (cardEl) {
    cardEl.addEventListener('click', function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest('button')) return;
      fcFlip();
    });
  }
  var qb = el('app').querySelector('[data-act="fcquit"]');
  if (qb) qb.addEventListener('click', renderFlashcardHome);
  var cb = el('fc-cfg');
  if (cb) cb.addEventListener('click', function (ev) { ev.stopPropagation(); renderFlashcardHome(); });
  var shb = el('fc-shuffle');
  if (shb) shb.addEventListener('click', function (ev) {
    ev.stopPropagation();
    FC.cfg.order = FC.cfg.order === 'random' ? 'seq' : 'random';
    fcSaveCfg();
    fcStart();
    toast(FC.cfg.order === 'random' ? '🔀 카드를 랜덤으로 섞었어요' : '원래 순서대로 정렬했어요');
  });

  var old = el('actionbar');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  var bar = document.createElement('div');
  bar.className = 'actionbar';
  bar.id = 'actionbar';
  if (!FC.flip) {
    bar.innerHTML = '<div class="inner" style="display:flex;gap:8px">'
      + '<button class="btn-secondary" type="button" id="fc-undo" style="flex:0 0 auto;margin:0"' + ((FC.undoStack && FC.undoStack.length) ? '' : ' disabled') + '>↩ 되돌리기</button>'
      + '<button class="btn-secondary" type="button" id="fc-prev" style="flex:0 0 72px;margin:0">←</button>'
      + '<button class="cta" type="button" id="fc-flip-btn" style="flex:1;margin:0">뒤집어서 뜻 보기</button>'
      + '<button class="btn-secondary" type="button" id="fc-next" style="flex:0 0 72px;margin:0">→</button>'
      + '</div>';
  } else {
    bar.innerHTML = '<div class="inner" style="display:flex;gap:8px">'
      + '<button class="btn-secondary" type="button" id="fc-undo" style="flex:0 0 auto;margin:0"' + ((FC.undoStack && FC.undoStack.length) ? '' : ' disabled') + '>↩ 되돌리기</button>'
      + '<button class="btn-secondary" type="button" id="fc-unk" style="flex:1;margin:0;color:var(--red);border-color:rgba(240,68,82,.35)">📕 모른다 (1)</button>'
      + '<button class="cta" type="button" id="fc-knw" style="flex:1;margin:0;background:var(--green)">✅ 안다 (2)</button>'
      + '</div>';
  }
  document.body.appendChild(bar);
  document.body.classList.add('has-bar');
  var fcUndoBtn = el('fc-undo');
  if (fcUndoBtn) fcUndoBtn.addEventListener('click', fcUndo);
  if (!FC.flip) {
    el('fc-prev').addEventListener('click', function () { fcMove(-1); });
    el('fc-flip-btn').addEventListener('click', fcFlip);
    el('fc-next').addEventListener('click', function () { fcMove(1); });
  } else {
    el('fc-unk').addEventListener('click', function () { fcRate('unknown'); });
    el('fc-knw').addEventListener('click', function () { fcRate('known'); });
  }
}

function fcFlip() {
  if (!FC) return;
  FC.flip = !FC.flip;
  renderFlashcard();
}
function fcMove(delta) {
  if (!FC || !FC.cards.length) return;
  FC.idx = (FC.idx + delta + FC.cards.length) % FC.cards.length;
  FC.flip = false;
  renderFlashcard();
}
function fcRate(kind) {
  if (!FC || !FC.cur) return;
  fcPushUndo();
  var key = String(FC.cur.w).toLowerCase();
  if (!FC.retry) FC.retry = {};
  var fcMeta = FC.retry[key];
  if (kind === 'known' && fcMeta && fcMeta.wrongN && (fcMeta.retryStreak || 0) < 1) {
    /* 한 번 더 안다를 눌러야 완료 — 완전 외움 처리는 그때 */
    fcMeta.retryStreak = 1;
    toast('🔁 한 번 더 맞히면 완료예요 (연속 정답 1/2) · ' + FC.cur.w);
    var movedC = FC.cards.splice(FC.idx, 1)[0];
    FC.cards.push(movedC);   /* 한 바퀴 돌고 나서 다시 */
  } else if (kind === 'known') {
    delete FC.retry[key];
    markKnown(key);
    if (isUnknownBoxed(key)) { delete state.unknownBox[key]; saveState(state); }
    toast('✅ 아는 단어로 뺐어요 · ' + FC.cur.w);
    FC.cards.splice(FC.idx, 1);
  } else if (kind === 'unknown') {
    if (!state.unknownBox) state.unknownBox = {};
    state.unknownBox[key] = new Date().toISOString();
    saveState(state);
    FC.retry[key] = { wrongN: ((fcMeta && fcMeta.wrongN) || 0) + 1, retryStreak: 0 };
    toast('📕 모르는 단어에 담았어요 · 연속 2번 안다를 눌러야 완료예요 · ' + FC.cur.w);
    var moved = FC.cards.splice(FC.idx, 1)[0];
    FC.cards.push(moved);   /* 한 바퀴 돌고 나서 다시 */
  } else if (kind === 'star') {
    if (!state.star) state.star = {};
    state.star[key] = new Date().toISOString();
    saveState(state);
    toast('★ 보관함에 담았어요');
    FC.idx++;
  }
  FC.flip = false;
  if (!FC.cards.length) {
    toast('이 구간의 카드를 다 봤어요! 🎉');
    renderFlashcardHome();
    return;
  }
  if (FC.idx >= FC.cards.length) FC.idx = 0;
  renderFlashcard();
}

/* ============================================================
 * 🧩 암기팁 빈칸 (tips.json?v=284) — 단어장 안에서 여는 새 화면
 *   · 암기팁 문장의 뜻 자리를 직접 채워요 (6,808단어)
 *   · 채점은 넉넉하게 (뜻 조각·어간·동의어 뜻까지 인정, 흔한 말은 제외)
 *   · 모른다 = 📕 모르는 단어에 · 안다 = ✅ 아는 단어로 (단어장 본체와 다른 칸)
 * ============================================================ */
var TIPQ_LS = 'memapp.tipquiz.v1';
var TIPQ = null;   /* {items, byId, defs, state, ids, p, cur, phase, tries} */

/* ---- 채점 규칙 (gen_tips2.py / rules.py와 같은 표) ---- */
var TQ_SUF = ['스럽다', '스러운', '스러움', '스럽게', '적이다', '적으로', '하게도', '합니다', '되었다', '입니다',
  '스럽', '롭다', '로운', '롭게', '적인', '하다', '한다', '하는', '하게', '했다', '하여', '해서', '되다', '된다',
  '되는', '되어', '되고', '이다', '였다', '이며', '롭', '적', '해', '된', '될', '다', '게', '히'];
var TQ_TAIL_VERB = ['시키다', '스럽다', '스러운', '스러움', '스럽게', '합니다', '되었다', '입니다', '습니다', 'ㅂ니다',
  '적으로', '시키', '스럽', '스러', '러운', '러움', '하다', '한다', '하는', '하게', '했다', '하여', '해서', '되다',
  '된다', '되는', '되어', '되고', '이다', '였다', '이며', '해요', '네요', '었다', '았다', '였다', '적인', '해',
  '요', '죠', '적', '인', '히', '게', '음', '함', '됨', '임', '기', '한', '할', '하', '다'];
var TQ_TAIL_GENERIC = ['수없다', '수있다', '만하다', '해지다', '해진다', '으로', '에서', '부터', '까지', '처럼',
  '보다', '수없', '수있', '만한', '만하', '하는', '하기', '가다', '간다', '갔다', '지다', '진다', '경우', '정도',
  '하던', '이며', '에는', '만큼', '의', '이', '가', '은', '는', '을', '를', '에', '와', '과', '도', '만', '로',
  '께', '것', '중', '등', '때', '듯', '채', '한', '할', '인', '음', '함', '됨', '임', '기', '적'];
var TQ_TAIL_USER = TQ_TAIL_VERB.concat(TQ_TAIL_GENERIC);
var TQ_GENERIC = {};
('강하다 강한 같게 같다 같은 것 경우 그 그냥 그런 나쁜 나타내 나타내다 너무 다르다 다른 다시 대하다 대한 더 ' +
 '되고 되는 되다 되어 되었다 된다 듯 따른 때 만하다 만한 많다 많은 매우 모두 못 밖 부분 사람 수 쉬운 시키다 ' +
 '시킨 싶다 싶은 아니 아니다 아주 안 않는 않다 약한 어려운 없는 없다 여기 여기다 여러 였다 위하다 위한 위해 ' +
 '이 이다 이런 이며 입니다 있는 있다 잘 저 저런 적다 적은 정도 좋다 좋은 채 크다 큰 통한 통해 하게 하나 ' +
 '하는 하다 하여 한다 합니다 해 해서 했다').split(' ').forEach(function (w) { if (w) TQ_GENERIC[w] = 1; });
var TQ_GENERIC_PREFIX = ['하', '있', '없', '되', '시키', '많', '좋', '나타내', '대하', '위하', '같', '다르', '크', '아니', '않', '못하', '싶'];
var TQ_NEG = ['모르', '못하', '반대', '아니', '않', '없'];

function tqNorm(s) {
  return String(s == null ? '' : s).normalize('NFC').toLowerCase()
    .replace(/[^0-9a-z가-힣ㄱ-ㅎㅏ-ㅣ]/g, '');
}
function tqStem(s) {
  var cur = s, changed = true, i, suf;
  while (changed) {
    changed = false;
    for (i = 0; i < TQ_SUF.length; i++) {
      suf = TQ_SUF[i];
      if (cur.length - suf.length >= 2 && cur.slice(-suf.length) === suf) {
        cur = cur.slice(0, -suf.length);
        changed = true;
        break;
      }
    }
  }
  return cur;
}
function tqGeneric(s) {
  if (TQ_GENERIC[s]) return true;
  if (s.length <= 1 && TQ_GENERIC_PREFIX.indexOf(s) !== -1) return true;
  return false;
}
function tqNeg(s) {
  for (var i = 0; i < TQ_NEG.length; i++) if (s.indexOf(TQ_NEG[i]) !== -1) return true;
  return false;
}
function tqTailOk(tail, table) {
  if (!tail) return true;
  var cur = tail, changed = true, i, suf;
  while (changed && cur) {
    changed = false;
    for (i = 0; i < table.length; i++) {
      suf = table[i];
      if (cur.length >= suf.length && cur.slice(-suf.length) === suf) {
        cur = cur.slice(0, -suf.length);
        changed = true;
        break;
      }
    }
  }
  return cur === '';
}
/* 정답으로 인정할까 — 조금 다르게 적어도 맞게 (단, 흔한 말·반의어·부정형은 빼고) */
/* 동의어 매핑 테이블: 유의어도 정답 인정 */
var TQ_SYN_MAP = {
  '기력': ['활력', '원기', '생기', '기운', '에너지'],
  '활력': ['기력', '원기', '생기', '기운', '에너지'],
  '기운': ['활력', '기력', '원기', '생기', '힘'],
  '생기': ['활력', '기력', '생명력'],
  '분노': ['화', '격분', '분개'],
  '두려움': ['공포', '무서움', '겁'],
  '슬픔': ['비탄', '애도', '비애'],
  '기쁨': ['환희', '즐거움', '행복'],
  '혼란': ['어리둥절', '당황', '갈피'],
  '거짓': ['가짜', '허위', '위조'],
  '진실': ['진짜', '참', '사실'],
  '비난': ['질책', '힐책', '꾸짖음', '욕'],
  '칭찬': ['찬사', '호평', '극찬'],
  '도움': ['원조', '지원', '보조'],
  '방해': ['저해', '훼방', '장애'],
  '포기': ['단념', '철회'],
  '수용': ['받아들임', '용인', '승인'],
  '거부': ['거절', '배척', '사양'],
  '금지': ['제한', '억제', '차단'],
  '증가': ['상승', '확대', '증대'],
  '감소': ['하락', '축소', '저하'],
  '확인': ['점검', '검증', '확증'],
  '보호': ['방어', '수호', '지킴']
};

function tqAccepts(input, ans) {
  var u0 = tqNorm(input);
  if (!u0) return false;
  var i, n;
  for (i = 0; i < ans.length; i++) {
    n = tqNorm(ans[i]);
    if (n && n === u0) return true;
  }
  if (u0.length < 2) return false;
  var us = tqStem(u0);

  /* 유의어 확장 검사 */
  var uSyns = TQ_SYN_MAP[u0] || TQ_SYN_MAP[us] || [];

  for (i = 0; i < ans.length; i++) {
    n = tqNorm(ans[i]);
    if (!n) continue;
    if (tqNeg(u0) !== tqNeg(n)) continue;
    var ns = tqStem(n);

    /* 1. 어간 일치 */
    if (us.length >= 2 && us === ns) return true;
    if (ns.length >= 2 && us.indexOf(ns) === 0 && tqTailOk(us.slice(ns.length), TQ_TAIL_USER)) return true;
    if (us.length >= 2 && ns.indexOf(us) === 0 && tqTailOk(ns.slice(us.length), TQ_TAIL_GENERIC)) return true;

    /* 2. 부분 단어 일치 (2글자 이상 핵심 명사/단어가 포함된 경우 정답) */
    /* 예: 정답이 '활력을 주다'인데 사용자가 '활력' 입력 -> 통과 */
    if (us.length >= 2 && !tqGeneric(us)) {
      if (n.indexOf(us) !== -1 || ns.indexOf(us) !== -1) return true;
    }
    /* 3. 유의어 사전 매칭 */
    for (var sIdx = 0; sIdx < uSyns.length; sIdx++) {
      var synWord = uSyns[sIdx];
      if (n.indexOf(synWord) !== -1 || ns.indexOf(synWord) !== -1) return true;
    }
  }
  return false;
}
function tqChosung(s) {
  var CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ', out = [], i, ch, c;
  for (i = 0; i < String(s).length; i++) {
    ch = String(s)[i];
    if (ch === ' ') continue;
    c = ch.charCodeAt(0) - 0xAC00;
    out.push(c >= 0 && c < 11172 ? CHO[Math.floor(c / 588)] : ch);
  }
  return out.join(' ');
}

/* ---- 진도 저장 ---- */
function tqBlankState() { return { deck: 'all', order: 'freq', pos: {}, hist: {}, seed: {}, frozen: {}, again: [], againMeta: {} }; }
function tqLoadState() {
  var s = tqBlankState();
  try {
    var raw = localStorage.getItem(TIPQ_LS);
    if (raw) {
      var o = JSON.parse(raw);
      if (o && typeof o === 'object') {
        if (typeof o.deck === 'string') s.deck = o.deck;
        if (o.order === 'rand' || o.order === 'seq' || o.order === 'freq') s.order = o.order;
        if (s.order === 'seq') s.order = 'freq';   /* 예전 기본값은 기출 빈출 순으로 */
        if (o.pos && typeof o.pos === 'object') s.pos = o.pos;
        if (o.hist && typeof o.hist === 'object') s.hist = o.hist;
        if (o.seed && typeof o.seed === 'object') s.seed = o.seed;
        if (o.frozen && typeof o.frozen === 'object') s.frozen = o.frozen;
        if (Array.isArray(o.again)) s.again = o.again.filter(function (x) { return typeof x === 'number'; });
        if (o.againMeta && typeof o.againMeta === 'object') {
          Object.keys(o.againMeta).forEach(function (k) {
            var m = o.againMeta[k];
            if (m && typeof m === 'object') s.againMeta[k] = { wrongN: Math.max(0, m.wrongN | 0), retryStreak: Math.max(0, m.retryStreak | 0) };
          });
        }
      }
    }
  } catch (e) {}
  return s;
}
var tqSaveTimer = null;
function tqSave() {
  if (tqSaveTimer || !TIPQ) return;
  tqSaveTimer = setTimeout(function () { tqSaveTimer = null; tqSaveNow(); }, 150);
}
function tqSaveNow() {
  if (!TIPQ) return;
  try { localStorage.setItem(TIPQ_LS, JSON.stringify(TIPQ.state)); } catch (e) {}
  try { if (typeof pushCloudSync === 'function') pushCloudSync(false); } catch (e) {}
}

/* ---- 구간 ---- */
function tqBuildDefs(total) {
  var d = [
    { k: 'all', label: '전체', short: '전체', range: [0, total] },
    { k: 'h1868', label: '고빈출 1~1868', short: '1~1868', range: [1, Math.min(1868, total)] },
    { k: 'h2500', label: '고빈출 1~2500', short: '1~2500', range: [1, Math.min(2500, total)] },
    { k: 't2501', label: '2501~' + total, short: '2501~' + total, range: [2501, total] }
  ];
  for (var s = 1; s <= total; s += 500) {
    d.push({ k: 'b' + s, label: s + '~' + Math.min(s + 499, total), short: s + '~' + Math.min(s + 499, total), range: [s, Math.min(s + 499, total)], bucket: true });
  }
  d.push({ k: 'wrong', label: '틀린 단어만', short: '틀린 단어', wrong: true });
  return d;
}
function tqDefOf(key) {
  var defs = (TIPQ && TIPQ.defs) || [];
  for (var i = 0; i < defs.length; i++) if (defs[i].k === key) return defs[i];
  return defs[0];
}
function tqWrongIds() {
  var out = [], k;
  for (k in TIPQ.state.hist) if (TIPQ.state.hist[k] === 0) out.push(Number(k));
  out.sort(function (a, b) { return a - b; });
  return out;
}
function tqMulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tqShuffled(ids, seed) {
  var r = tqMulberry32(seed), a = ids.slice(), i, j, t;
  for (i = a.length - 1; i > 0; i--) {
    j = Math.floor(r() * (i + 1));
    t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
function tqPosKey() { var pk = (typeof state !== 'undefined' && state.preOrderKeys && state.preOrderKeys.length) ? ':pre' + state.preOrderKeys.length + ':' + state.preOrderKeys[0] : ''; return TIPQ.state.deck + ':' + TIPQ.state.order + pk; }
/* 이 모드에 내지 않는 단어: ✅ 아는 단어 · ★ 보관함 · 📕 모르는 단어 */
function tqSkipKey(key) {
  return isKnown(key) || isStarred(key) || isUnknownBoxed(key);
}
function tqDeckIds(def) {
  var out = [], i, it, key;
  if (def.wrong) return tqWrongIds().filter(function (n) {
    var x = TIPQ.byId[n];
    return x && !tqSkipKey(x.w.toLowerCase());
  });
  for (i = def.range[0]; i <= def.range[1]; i++) {
    it = TIPQ.byId[i];
    if (!it) continue;
    key = it.w.toLowerCase();
    if (tqSkipKey(key)) continue;
    out.push(i);
  }
  return out;
}
function tqExamPriorityScore(id) {
  var it = TIPQ.byId[id];
  if (!it) return [9, 0, id];
  var e = BY_WORD[it.w.toLowerCase()];
  if (!e) return [9, 0, id];
  return [weekTier(e), -weekScore(e), id];
}
function tqActiveIds() {
  var def = tqDefOf(TIPQ.state.deck);
  var key = tqPosKey();
  var ids = tqDeckIds(def);
  var ord = TIPQ.state.order || "exam";
  if (ord === "rand") {
    if (!TIPQ.state.seed[key]) { TIPQ.state.seed[key] = Math.floor(Math.random() * 1e9); tqSave(); }
    ids = tqShuffled(ids, TIPQ.state.seed[key]);
  } else if (ord === "num") {
    ids.sort(function (a, b) { return a - b; });
  } else {
    /* 기출 빈출 우선: 겹친 기출 학교 많은 순 -> 랭크 높은 순 */
    if (!def.wrong) {
      ids.sort(function (a, b) {
        var sa = tqExamPriorityScore(a), sb = tqExamPriorityScore(b);
        if (sa[0] !== sb[0]) return sa[0] - sb[0];
        if (sa[1] !== sb[1]) return sa[1] - sb[1];
        return sa[2] - sb[2];
      });
    }
  }
  /* 먼저 외우기에서 훑은 단어들이 있으면 큐의 맨 앞에 같은 순서로 배치 */
  if (!def.wrong && typeof state !== 'undefined' && state.preOrderKeys && state.preOrderKeys.length) {
    var preRank = {};
    state.preOrderKeys.forEach(function (k, idx) { preRank[k] = idx; });
    var inPre = [], restIds = [];
    ids.forEach(function (id) {
      var it = TIPQ.byId[id];
      var k = it ? it.w.toLowerCase() : '';
      if (Object.prototype.hasOwnProperty.call(preRank, k)) inPre.push({ id: id, r: preRank[k] });
      else restIds.push(id);
    });
    inPre.sort(function (a, b) { return a.r - b.r; });
    ids = inPre.map(function (x) { return x.id; });   /* 먼저 외운 그 묶음만 — 전체로 이어지지 않게 */
    if (!ids.length) {   /* 묶음이 전부 아는 단어 등으로 빠져 비면 묶음 그대로 다시 내요 */
      var byW = {};
      TIPQ.items.forEach(function (it) { byW[it.w.toLowerCase()] = it.i; });
      ids = state.preOrderKeys.map(function (k) { return byW[k]; }).filter(function (id) { return id != null; });
    }
  }
  /* 하루 목표는 넘으면 안 되는 한도가 아니에요 — 목표를 넘겨도 계속 풀 수 있게 큐를 자르지 않아요 */
  /* 🔁 한 번 더 보기한 단어는 세션이 끝날 때 맨 뒤에서 계속 나오게 붙임 */
  var againArr = (TIPQ && TIPQ.state && Array.isArray(TIPQ.state.again)) ? TIPQ.state.again : [];
  if (againArr.length) {
    var againSet = {};
    againArr.forEach(function (aid) { againSet[aid] = 1; });
    var filtered = ids.filter(function (id) { return !againSet[id]; });
    var validAgain = againArr.filter(function (aid) {
      var it = TIPQ.byId[aid];
      /* 재출제 큐 단어는 📕 모르는 단어에 담겼어도 맞힐 때까지 나와요 (✅·★만 제외) */
      return it && !isKnown(it.w.toLowerCase()) && !isStarred(it.w.toLowerCase());
    });
    ids = filtered.concat(validAgain);
  }
  return ids;
}

/* ---- 화면 ---- */
function tipqOpen() { renderTipQuiz(); }

function renderTipQuiz() {
  UI.screen = 'tipQuiz'; UI.answered = false; UI.nextFn = null;
  clearActionBar();
  setBack(renderHome);
  noteNav('tipQuiz');
  setDday();
  document.body.classList.add('cardview');
  if (!TIPQ) TIPQ = { items: [], byId: {}, defs: [], loading: false, err: '', state: tqLoadState(), ids: [], p: 0, cur: null, phase: 'ask', tries: 0 };
  if (!TIPQ.items.length) {
    if (TIPQ.err) {
      el('app').innerHTML = '<section class="card"><p class="h2">암기팁을 불러오지 못했어요</p>'
        + '<p class="muted">' + esc(TIPQ.err) + '</p>'
        + '<button class="cta" type="button" id="tq-retry">다시 불러오기</button>'
        + '<button class="btn-quiet" type="button" id="tq-home">홈으로</button></section>';
      var rb = el('tq-retry');
      if (rb) rb.addEventListener('click', function () { TIPQ.err = ''; TIPQ.loading = false; renderTipQuiz(); });
      var hb = el('tq-home');
      if (hb) hb.addEventListener('click', renderHome);
      return;
    }
    el('app').innerHTML = '<section class="card"><p class="card-k">암기팁 빈칸</p>'
      + '<p class="h2">' + fmt(WORDS.length) + '개 암기팁을 불러오는 중…</p>'
      + '<p class="note">처음 한 번만 받아요. 다음부터는 저장된 걸 바로 써요.</p></section>';
    if (!TIPQ.loading) {
      TIPQ.loading = true;
      fetch('tips.json?v=284').then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (data) {
        var items = (data && data.items) || [];
        if (!items.length) throw new Error('빈 파일이에요');
        TIPQ.items = items;
        TIPQ.byId = {};
        var maxId = 0;
        items.forEach(function (it) { TIPQ.byId[it.i] = it; if (it.i > maxId) maxId = it.i; });
        /* 구간은 개수가 아니라 실제 최대 id 기준이에요 — id에 결번이 있어
         * 개수(items.length)로 잡으면 뒤쪽 단어 800여 개가 덱에서 빠졌어요. */
        TIPQ.defs = tqBuildDefs(maxId);
        TIPQ.loading = false;
        if (UI.screen === 'tipQuiz') renderTipQuiz();
      }).catch(function (err) {
        TIPQ.loading = false;
        TIPQ.err = String((err && err.message) || err);
        if (UI.screen === 'tipQuiz') renderTipQuiz();
      });
    }
    return;
  }
  tqLoadCard();
}

function tqLoadCard(focusNow) {
  var def = tqDefOf(TIPQ.state.deck);
  var ids = tqActiveIds();
  var key = tqPosKey();
  var p = TIPQ.state.pos[key];
  if (typeof p !== 'number' || p < 0) p = 0;
  TIPQ.ids = ids;
  if (!ids.length) {
    var gl = (typeof state !== 'undefined' && state.newPerDay) ? state.newPerDay : 700;
    if (todayDoneCount() >= gl) { TIPQ.p = 0; TIPQ.cur = null; tqPaintDone(); return; }
    TIPQ.p = 0; TIPQ.cur = null; tqPaintEmpty(); return;
  }
  if (p >= ids.length) { TIPQ.p = ids.length; TIPQ.cur = null; tqPaintDone(); return; }
  TIPQ.p = p;
  TIPQ.cur = TIPQ.byId[ids[p]] || TIPQ.byId[ids[0]];
  TIPQ.phase = 'ask';
  TIPQ.tries = 0;
  tqPaint(focusNow);
}

function tqEntry(item) {
  var e = BY_WORD[String(item.w).toLowerCase()];
  return e || { w: item.w, pos: item.pos, mean: item.mean, ms: [], syn: [], tip: '', der: '', assoc: '' };
}
function tqSynHtml(entry) {
  var syn = (entry && entry.syn) || [];
  if (!syn.length) return '';
  var parts = [];
  syn.slice(0, 4).forEach(function (p) {
    if (!p) return;
    if (Array.isArray(p) && p.length > 1) parts.push('<b>' + esc(p[0]) + '</b> ' + esc(p[1]));
  });
  if (!parts.length) return '';
  return '<p class="fb-explain tq-syn">비슷한 말 · ' + parts.join(' · ') + '</p>';
}
function tqWordSizeClass(word) {
  var longest = 0;
  String(word).split(/\s+/).forEach(function (t) { longest = Math.max(longest, t.length); });
  var cls = String(word).indexOf(' ') !== -1 ? ' word-phrase' : '';
  if (longest >= 18) cls += ' tq-sz4';
  else if (longest >= 15) cls += ' tq-sz3';
  else if (longest >= 12) cls += ' tq-sz2';
  return cls;
}

/* 한국어 뜻의 '모양' — 보기끼리 같은 형태로만 내기 위해 써요.
 * 동사는 ~하다/…시키다, 형용사는 ~한/…운, 명사는 명사형끼리. 활용형(악화시켰다·마신다)·부사구(눈이 부시게)는 걸렀니다. */
function koFormKind(text) {
  var m = String(text || '').trim();
  if (!m) return '';
  /* 활용형(과거·현재)은 보기로 쓰지 않아요 — 악화시켰다 · 마신다 · 임는다 */
  if (/다$/.test(m)) {
    if (/(았|었|였|했|켰|겼|렸|났|쳤|렀|웠|줬|봤|갔|왔)다$/.test(m)) return 'x:활용';
    if (/[ㄴ는]다$/.test(m) && !/(있|없)다$/.test(m)) return 'x:활용';
    if (/(있|없)다$/.test(m)) return 'a';          /* 있다·없다 → 형용사 */
    return 'v';                                    /* ~하다 · ~시키다 · ~되다 */
  }
  if (/(한|운|든|린|긴|은)$/.test(m)) return 'a';  /* 형용사 ~한 */
  if (/(게|히|로)$/.test(m)) return 'adv';
  return 'n';                                      /* 명사·명사구 */
}
/* 같은 계열 점수 — 끝 글자가 같거나(악화↔완화·강화) 길이·구/단어 모양이 비슷한 보기를 먼저
 * 고르게 해서 보기가 헷갈리도록 만들어요. */
function tqFamilyScore(ans, cand) {
  var a = String(ans || ''), c = String(cand || '');
  var s = 0;
  if ((a.indexOf(' ') !== -1) === (c.indexOf(' ') !== -1)) s += 2;   /* 구·단어 모양 맞추기 */
  var sa = koStem(a), sc = koStem(c);
  if (sa && sc) {
    if (sa.slice(-1) === sc.slice(-1)) s += 2;
    if (sa.slice(0, 2) === sc.slice(0, 2)) s += 1;
    if (sa.length === sc.length) s += 1;
  }
  return s;
}
function tqClusterSiblings(word) {
  var out = {};
  var self = String(word || '').toLowerCase();
  try {
    (CLUSTERS || []).forEach(function (c) {
      var mem = (c.members || []).map(function (x) { return String(x).toLowerCase(); });
      if (mem.indexOf(self) === -1) return;
      mem.forEach(function (x) { if (x !== self) out[x] = 1; });
    });
  } catch (e) {}
  return out;
}
/* 터치 모드 보기 — 늘 사전형(대표 뜻) 그대로예요.
 *   · 정답 보기 = 그 단어의 mean 그대로 (활용형 금지)
 *   · 오답 = 같은 품사·같은 어미 모양, 같은 묶음(계열) 우선, 길이가 비슷한 것 우선
 *   · 뜻이 겹치는 보기(복수 정답)는 빼요 */
function tqBuildChoices(it) {
  var entry = tqEntry(it);
  var ans = String(entry.mean || it.x || '').trim();
  var out = [{ text: ans, ok: true }];
  var seen = {};
  seen[normKo(ans)] = 1;
  var pos = entry.pos || it.pos || '';
  var kind = koFormKind(ans);
  if (kind === 'x:활용') kind = 'v';          /* 정답이 활용형이면 동사 틀로 맞춰요 */
  var ansLen = ans.replace(/\s+/g, '').length;
  var banned = {};
  entryMeanings(entry).forEach(function (m) { banned[normKo(m)] = 1; });
  var sib = tqClusterSiblings(it.w);
  var cands = [];
  for (var i = 0; i < WORDS.length; i++) {
    var w = WORDS[i];
    if (!w || !w.w) continue;
    var k = String(w.w).toLowerCase();
    if (banned[normKo(w.w)]) continue;
    if (String(w.w).toLowerCase() === String(it.w || '').toLowerCase()) continue;
    if (pos && w.pos && w.pos !== pos) continue;          /* 같은 품사 */
    var m = String(w.mean || '').trim();
    if (!m || m.length < 2 || m.length > 16) continue;
    if (seen[normKo(m)]) continue;
    if (banned[normKo(m)]) continue;
    if (kind && koFormKind(m) !== kind) continue;          /* 같은 어미 모양 */
    if (clashesWithEntry(m, entry)) continue;              /* 뜻이 겹치면 복수 정답 */
    cands.push({ m: m, cl: sib[k] ? 1 : 0, fam: tqFamilyScore(ans, m), d: Math.abs(m.replace(/\s+/g, '').length - ansLen) });
  }
  /* 같은 계열 먼저 → 같은 묶음 → 길이 비슷한 순. 같은 조건끼리는 섞어 매번 달라지게 */
  cands.sort(function (a, b) {
    if (a.fam !== b.fam) return b.fam - a.fam;
    if (a.cl !== b.cl) return b.cl - a.cl;
    if (a.d !== b.d) return a.d - b.d;
    return Math.random() - 0.5;
  });
  var rest = cands;
  var order = [];
  /* 앞 12개 안에서 무작위로 — 너무 먼 동네 단어까지 가져오지 않게 */
  var near = rest.slice(0, 12);
  for (var s = near.length - 1; s > 0; s--) { var r = Math.floor(Math.random() * (s + 1)); var t = near[s]; near[s] = near[r]; near[r] = t; }
  order = near.concat(rest.slice(12));
  for (var j = 0; j < order.length && out.length < 4; j++) {
    var cand = order[j];
    var dup = false;
    for (var q = 1; q < out.length; q++) { if (meaningClash(cand.m, out[q].text)) { dup = true; break; } }
    if (dup) continue;
    out.push({ text: cand.m, ok: false });
  }
  /* 그래도 4개가 안 되면 길이·품사 조건만 풀고, 형태(품사 모양)와 뜻 겹침은 끝까지 지켜요 */
  if (out.length < 4) {
    for (var z = 0; z < WORDS.length && out.length < 4; z++) {
      var w2 = WORDS[z];
      if (!w2 || !w2.mean) continue;
      var m2 = String(w2.mean).trim();
      if (!m2 || seen[normKo(m2)] || banned[normKo(m2)]) continue;
      if (kind && koFormKind(m2) !== kind) continue;
      if (clashesWithEntry(m2, entry)) continue;
      var dup2 = false;
      for (var q2 = 1; q2 < out.length; q2++) { if (meaningClash(m2, out[q2].text)) { dup2 = true; break; } }
      if (dup2) continue;
      out.push({ text: m2, ok: false });
    }
  }
  for (var f = out.length - 1; f > 0; f--) {
    var rr = Math.floor(Math.random() * (f + 1));
    var tmp = out[f]; out[f] = out[rr]; out[rr] = tmp;
  }
  return out;
}

function tqPaint(focusNow) {
  var it = TIPQ.cur;
  var entry = tqEntry(it);
  var def = tqDefOf(TIPQ.state.deck);
  var total = TIPQ.ids.length;
  var p = TIPQ.p;
  var html = topbarHtml(p, total, 'tipquit');
  var td = todayDoneCount();
  var sk = TIPQ.streak || 0;
  var motiv = '';
  if (sk >= 5) motiv = '🔥 ' + sk + '연속 정답! 이 페이스면 합격권 금방이에요';
  else if (sk >= 2) motiv = '⚡ ' + sk + '연속 정답 중! 오늘 ' + td + '단어 클리어';
  else if (td >= 100) motiv = '🏆 오늘 ' + td + '단어 돌파! 실력이 확실히 쌓이고 있어요';
  else if (td >= 30) motiv = '✨ 오늘 ' + td + '단어 완료! 기출 핵심부터 차근차근 정복 중';
  else if (td > 0) motiv = '🔥 오늘 ' + td + '단어째 · 기출 빈출 단어부터 정복해 봐요!';
  else motiv = '🎯 기출 빈출 단어 우선 정렬 · 첫 단어부터 가볍게 시작해요!';
  /* 오늘 몇 개 했는지 항상 보이게 */
  var goalN2 = (state && state.newPerDay) || 700;
  motiv = '오늘 <b>' + td + '</b> / ' + goalN2 + '개 · ' + motiv;
  html += '<p class="note center" style="margin:0 0 8px;color:var(--blue);font-weight:600">' + motiv + '</p>';
  var touchOn = isTqTouch();
  html += '<section class="card tq-card" id="tq-card">';
  html += '<div class="study-head"><span class="kind blue">암기팁 빈칸</span>'
    + '<button class="kind" type="button" id="tq-deck">' + esc(def.short) + ' ▾</button>'
    + (it.t === 'f' ? '<span class="kind">어원 카드</span>' : '') + '</div>';
  html += '<div class="word-row"><span class="word' + tqWordSizeClass(it.w) + '" id="tq-word">' + esc(it.w) + '</span>'
    + speakBtn(it.w) + '</div>';
  html += '<p class="pos center">' + esc(entry.pos || it.pos || '')
    + (it.pr ? '<span class="tq-pron">' + esc(it.pr) + '</span>' : '') + '</p>';
  var tqMeta = (TIPQ.state.againMeta || {})[it.i];
  if (tqWasAgain(it.i) && tqMeta && tqMeta.wrongN) {
    html += retryBannerHtml(entry, tqMeta.wrongN, tqMeta.retryStreak || 0,
      '<p class="note center">💡 암기팁은 아래 빈칸 문장이에요.</p>');
  }
  html += '<p class="tq-tip" id="tq-tip"></p>';
  if (touchOn) html += '<div id="tq-choices" class="opts" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:10px 0 12px"></div>';
  html += '<div id="tq-fb" class="tq-fb" hidden></div>';
  html += '<div class="row-mini">'
    + '<button class="mini" type="button" id="tq-hint">초성 힌트 <kbd>7</kbd></button>'
    + '<button class="mini" type="button" id="tq-reveal">정답 보기 <kbd>8</kbd></button>'
    + '<button class="mini" type="button" id="tq-tiptoggle">💡 어원 <kbd>/</kbd></button>'
    + '<button class="mini" type="button" id="tq-ai-ask">🤖 AI 질문 <kbd>A+2</kbd></button>'
    + '<button class="mini" type="button" id="tq-undo"' + (TIPQ_UNDO ? '' : ' disabled') + '>↩ 되돌리기</button>'
    + '<button class="mini" type="button" id="tq-touch-toggle" aria-pressed="' + (touchOn ? 'true' : 'false') + '">' + (touchOn ? '👆 보기 4개' : '⌨️ 직접 입력') + '</button>'
    + '<button class="mini" type="button" id="tq-flag">⚠️ 오류 표시 <kbd>[</kbd> <kbd>]</kbd></button>'
    + '<button class="mini" type="button" id="tq-flagcopy">📋 표시한 단어 <b id="tq-flagcount">0</b></button>'
    + '</div>'
    + '<p class="kbd-hint"><kbd>[</kbd> 또는 <kbd>]</kbd> 오류 표시 · 📋 표시한 단어</p>';
  html += '<div class="tip-box" id="tq-tipbox" data-open="0" hidden></div>';
  html += '</section>';
  el('app').innerHTML = html;
  bindSpeak();
  tqBindFlag();

  /* 문장 + 인라인 입력창(또는 터치 모드 빈칸) */
  var tip = el('tq-tip');
  if (tip) tip.innerHTML = '';   /* 다시 그릴 때 앞서 붙은 조각이 겹치지 않게 */
  var inp = null;
  if (touchOn) {
    /* 터치 모드에서도 빈칸을 누르면 키보드로 직접 칠 수 있게 입력창을 둬요.
     * 자동 포커스는 하지 않아서(options만 눌러도 됨) 키보드가 저절로 올라오진 않아요. */
    var tfrm = document.createElement('form');
    tfrm.setAttribute('autocomplete', 'off');
    tfrm.style.display = 'inline';
    tfrm.addEventListener('submit', function (ev) { ev.preventDefault(); });
    inp = document.createElement('input');
    inp.type = 'text';
    inp.id = 'tq-input';
    inp.className = 'tq-blank';
    inp.name = 'q_blank_' + Math.random().toString(36).slice(2, 8);
    inp.setAttribute('autocomplete', 'one-time-code');
    inp.setAttribute('aria-autocomplete', 'none');
    inp.setAttribute('autocapitalize', 'off');
    inp.setAttribute('autocorrect', 'off');
    inp.setAttribute('spellcheck', 'false');
    inp.setAttribute('data-lpignore', 'true');
    inp.setAttribute('data-1p-ignore', 'true');
    inp.setAttribute('data-form-type', 'other');
    inp.setAttribute('inputmode', 'text');
    inp.setAttribute('enterkeyhint', 'done');
    inp.maxLength = 32;
    inp.placeholder = '___';
    var tw = Math.max(4, Math.min(10, String(it.x || '').length + 1));
    inp.style.width = tw + 'em';
    if (it.b) tip.appendChild(document.createTextNode(it.b));
    var tSp = document.createElement('span');
    tSp.id = 'tq-spoiler';
    tSp.className = 'tq-blank tq-blank-touch';
    tSp.style.display = 'inline-block';
    tSp.style.minWidth = '3em';
    tSp.style.textAlign = 'center';
    tSp.textContent = '____';
    tip.appendChild(tSp);
    if (it.a) tip.appendChild(document.createTextNode(it.a));
    tip.appendChild(document.createTextNode(' → '));
    tfrm.appendChild(inp);
    tip.appendChild(tfrm);
    var chBox = el('tq-choices');
    if (chBox) {
      var choices = tqBuildChoices(it);
      choices.forEach(function (c, idx) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'opt';
        btn.innerHTML = '<span class="num">' + (idx + 1) + '</span><span class="t">' + esc(c.text) + '</span>';
        btn.addEventListener('click', function () {
          if (!TIPQ || TIPQ.phase !== 'ask') return;
          if (c.ok) {
            btn.classList.add('ok');
            tqRight(c.text);
          } else {
            btn.classList.add('bad');
            btn.disabled = true;
            tqWrong(c.text);
          }
        });
        chBox.appendChild(btn);
      });
    }
  } else {
    var frm = document.createElement('form');
    frm.setAttribute('autocomplete', 'off');
    frm.style.display = 'inline';
    frm.addEventListener('submit', function (ev) { ev.preventDefault(); });
    inp = document.createElement('input');
    inp.type = 'text';
    inp.id = 'tq-input';
    inp.className = 'tq-blank';
    /* iOS Safari 연락처·주소 자동완성 바 및 자동 수정 차단 */
    inp.name = 'q_blank_' + Math.random().toString(36).slice(2, 8);
    inp.setAttribute('autocomplete', 'one-time-code');
    inp.setAttribute('aria-autocomplete', 'none');
    inp.setAttribute('autocapitalize', 'off');
    inp.setAttribute('autocorrect', 'off');
    inp.setAttribute('spellcheck', 'false');
    inp.setAttribute('data-lpignore', 'true');
    inp.setAttribute('data-1p-ignore', 'true');
    inp.setAttribute('data-form-type', 'other');
    inp.setAttribute('inputmode', 'text');
    inp.setAttribute('enterkeyhint', 'done');
    inp.maxLength = 32;
    inp.placeholder = '...';
    var w = Math.max(4, Math.min(10, String(it.x || '').length + 1));
    inp.style.width = w + 'em';
    if (it.b) tip.appendChild(document.createTextNode(it.b));
    var ySp = document.createElement('span');
    ySp.id = 'tq-spoiler';
    ySp.className = 'tq-blank';
    ySp.style.display = 'inline-block';
    ySp.style.minWidth = '3em';
    ySp.style.textAlign = 'center';
    ySp.textContent = '____';
    tip.appendChild(ySp);
    if (it.a) tip.appendChild(document.createTextNode(it.a));
    tip.appendChild(document.createTextNode(' → '));
    frm.appendChild(inp);
    tip.appendChild(frm);
  }

  if (inp) {
    /* 입력: 폭만 조정 (값은 절대 다시 쓰지 않아요)
     * + 아이패드에서는 이전 카드의 한글 조합 잔여가 늦게 들어올 수 있어요 —
     *   이 카드에서 아직 키를 누른 적이 없는데 글자가 들어오면 그건 잔여물이라 지워요. */
    var rafId = 0;
    inp._t0 = Date.now();
    inp._keyed = false;
    inp._imeStale = TQ_IME_STALE;
    TQ_IME_STALE = false;
    inp.addEventListener('compositionstart', function () {
      inp._composing = true;
      if (inp._imeStale && !inp._keyed && Date.now() - inp._t0 < 800) inp._staleComp = true;
    }, true);
    inp.addEventListener('compositionend', function () {
      inp._composing = false;
      if (inp._staleComp && !inp._keyed) {
        inp._staleComp = false;
        inp._imeStale = false;
        inp.value = '';
      }
    }, true);
    inp.addEventListener('keydown', function (ev) {
      if (!ev.isComposing && ev.keyCode !== 229) {
        inp._keyed = true;
        inp._imeStale = false;
      }
      if (inp.readOnly && !ev.isComposing) {
        var kk = ev.key || '';
        if (kk === 'Backspace' || kk.length === 1) {
          tqUnfreezeInput(inp);
          if (TIPQ && TIPQ.phase !== 'ask' && inp.value !== '') {
            inp.value = '';
            inp.classList.remove('tq-blank-fill', 'ok', 'shown', 'dont');
          }
        }
      }
    }, true);
    inp.addEventListener('input', function () {
      if (inp._imeStale && !inp._keyed && Date.now() - inp._t0 < 800) {
        if (!inp._composing) inp._imeStale = false;
        inp.value = '';
        return;
      }
      if (rafId) return;
      rafId = requestAnimationFrame(function () {
        rafId = 0;
        var n = Math.max(4, Math.min(13, String(inp.value || '').length + 1));
        inp.style.width = n + 'em';
      });
    });
    tip.addEventListener('click', function (ev) {
      if (ev.target === inp) return;
      if (TIPQ.phase !== 'ask') return;
      try { inp.focus(); } catch (e) {}
    });
  }

  var tToggle = el('tq-touch-toggle');
  if (tToggle) tToggle.addEventListener('click', function () {
    var next = !isTqTouch();
    setTqTouch(next);
    toast(next ? '👆 손쉬운 사용 ON — 보기 4개로 풀어요(빈칸을 누르면 직접 쳐도 돼요)' : '⌨️ 직접 입력으로 바꿨어요');
    renderTipQuiz(false);
  });
  var quit = el('app').querySelector('[data-act="tipquit"]');
  if (quit) quit.addEventListener('click', renderHome);
  var deck = el('tq-deck');
  if (deck) deck.addEventListener('click', tqOpenSheet);
  var hint = el('tq-hint');
  if (hint) hint.addEventListener('click', tqHint);
  var rev = el('tq-reveal');
  if (rev) rev.addEventListener('click', function () { tqReveal(false); });
  var tt = el('tq-tiptoggle');
  if (tt) tt.addEventListener('click', tqToggleTip);
  var aiBtn = el('tq-ai-ask');
  var undoBtn = el('tq-undo');
  if (undoBtn) undoBtn.addEventListener('click', tqUndo);
  if (aiBtn) aiBtn.addEventListener('click', function () {
    openAiTutor({ w: it.w, pos: entry.pos || it.pos, mean: entry.mean || it.x, assoc: entry.assoc || it.raw });
  });

  tqBar();
  tqShowExtra(entry, it);
  /* 새 카드에서 화면을 튀게 하지 않아요. 단어가 화면 밖으로 나갔을 때만 살짝 맞춰요. */
  (function () {
    try {
      var wEl = el('tq-word');
      if (!wEl) return;
      var r = wEl.getBoundingClientRect();
      if (r.top < 0 || r.bottom > (window.innerHeight || 0)) {
        wEl.scrollIntoView({ block: 'center' });
      }
    } catch (e) {}
  })();
  autoSpeakOnce('tq|' + it.i, it.w);
  /* 터치 모드일 때는 가상 키보드를 올리지 않아요 */
  if (!touchOn && inp) {
    if (focusNow) {
      setTimeout(function () { tqFocusInput(); }, 45);
    } else if (window.matchMedia && window.matchMedia('(pointer:fine)').matches) {
      setTimeout(function () { try { inp.focus(); } catch (e) {} }, 60);
    }
  }
}

/* 빈칸 입력창에 포커스를 넣고 커서를 끝에 둬요 — 누르자마자 이어서 칠 수 있게 */
function tqFocusInput() {
  if (!TIPQ || TIPQ.phase !== 'ask') return;
  var inp = tqInput();
  if (!inp) return;
  try {
    inp.focus({ preventScroll: true });
  } catch (e) {
    try { inp.focus(); } catch (e2) {}
  }
  try {
    var n = String(inp.value || '').length;
    inp.setSelectionRange(n, n);
  } catch (e3) {}
}

/* 어원 카드(fallback)는 문장만으로 답을 알기 어려워서 어원을 바로 펼쳐 둬요 */
function tqShowExtra(entry, it) {
  if (it.t !== 'f' || !entry.tip) return;
  tqShowTipBox(entry.tip, true);
}
function tqShowTipBox(text, noScroll) {
  var box = el('tq-tipbox');
  var btn = el('tq-tiptoggle');
  if (!box || !text) return;
  box.innerHTML = '<div class="assoc-tip"><b>💡 어원 · 암기팁</b><span>' + esc(text) + '</span></div>';
  box.hidden = false;
  box.setAttribute('data-open', '1');
  if (btn) btn.setAttribute('aria-pressed', 'true');
  /* 사용자가 직접 버튼을 눌렀을 때만 스크롤하고, 자동 오픈(어원 카드)일 때는 맨 위 단어가 안 잘리게 유지해요 */
  if (!noScroll) {
    setTimeout(function () {
      try {
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch (e) {
        try { box.scrollIntoView(false); } catch (e2) {}
      }
    }, 40);
  }
}
function tqToggleTip() {
  if (!TIPQ || !TIPQ.cur) return;
  var entry = tqEntry(TIPQ.cur);
  var box = el('tq-tipbox');
  var btn = el('tq-tiptoggle');
  if (!box) return;
  if (box.getAttribute('data-open') === '1') {
    box.hidden = true;
    box.innerHTML = '';
    box.setAttribute('data-open', '0');
    if (btn) btn.setAttribute('aria-pressed', 'false');
    return;
  }
  var text = entry.tip || entry.der || '';
  if (!text) { toast('이 단어는 어원이 없어요'); return; }
  tqShowTipBox(text);
}

/* ---- 하단 평가 바 (단어장 본체와 같은 모양) ---- */
function tqBar() {
  var old = el('actionbar');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  var bar = document.createElement('div');
  bar.className = 'actionbar';
  bar.id = 'actionbar';
  bar.innerHTML = '<div class="inner"><div class="rate">'
    + '<button class="r-no" type="button" id="tq-dont"><span>모른다 · 📕 모르는 단어에</span><span class="rk">0</span></button>'
    + '<button class="r-again" type="button" id="tq-again" style="flex:0 0 auto;min-width:82px;padding:0 8px;font-size:12.5px;font-weight:700;background:#dff0ff;color:#0a73c9;border:1px solid #b9ddff"><span>🔁 한 번 더</span><span class="rk">5</span></button>'
    + '<button class="r-yes" type="button" id="tq-know"><span>안다 · ✅ 아는 단어로</span><span class="rk">9</span></button>'
    + '</div><p class="kbd-hint bar-hint"><kbd>Enter</kbd> 확인/다음 · <kbd>5</kbd> 한 번 더 · <kbd>9</kbd> 안다 · <kbd>0</kbd> 모른다 · <kbd>/</kbd> 어원</p></div>';
  document.body.appendChild(bar);
  document.body.classList.add('has-bar');
  el('tq-dont').addEventListener('click', tqDontKnow);
  el('tq-know').addEventListener('click', tqKnow);
  var ag = el('tq-again');
  if (ag) ag.addEventListener('click', tqAgain);
  UI.nextFn = function () { if (TIPQ && TIPQ.phase !== 'ask') tqNext(true); };
}
/* 🔁 한 번 더 — 지금 카드를 바로 뒤에 한 장 더 끼워 넣어요. */
function tqAgain() {
  if (!TIPQ || !TIPQ.cur) return;
  if (!Array.isArray(TIPQ.state.again)) TIPQ.state.again = [];
  var cid = TIPQ.cur.i;
  TIPQ.state.again = TIPQ.state.again.filter(function (x) { return x !== cid; });
  TIPQ.state.again.push(cid);
  if (!TIPQ.state.againMeta) TIPQ.state.againMeta = {};
  if (!TIPQ.state.againMeta[cid]) TIPQ.state.againMeta[cid] = { wrongN: 0, retryStreak: 0 };
  tqSaveNow();
  toast('🔁 단어 끝날 때 한 번 더 나와요');
  tqNext(true);
}
function tqDisableRating(no, yes) {
  var a = el('tq-dont'), b = el('tq-know');
  if (a) a.disabled = !!no;
  if (b) b.disabled = !!yes;
}

/* ---- 채점 ---- */
/* ---- 아이패드 한글 IME 안전장치 ----
 * 채점·정답 공개 순간에 입력창을 readOnly로 잠가(조합 버퍼가 새로 끼어들지 못하게),
 * 다음 카드로 넘어갈 때는 옛 입력창을 비우고 blur()로 IME 세션을 완전히 끊은 뒤
 * 새 입력창 DOM을 만들어 포커스를 넣어요. */
var TQ_IME_STALE = false;
var TQ_IME_PENDING = false;        /* 조합 종료를 기다리는 동작이 이미 예약됐는지 */
var TQ_SUPPRESS = { key: '', until: 0 };
/* 조합이 끝난 뒤에 fn을 실행해요. 조합 중이 아니면 바로 실행해요.
 * 확정 글자가 옛 입력창에 들어간 뒤에야 카드가 바뀌므로, 다음 빈칸으로 새지 않아요. */
function tqDeferUntilImeEnd(fn, key) {
  var inp = tqInput();
  if (!inp || !inp._composing) { fn(); return; }
  if (TQ_IME_PENDING) return;
  TQ_IME_PENDING = true;
  TQ_IME_STALE = true;
  var done = false;
  function run() {
    if (done) return;
    done = true;
    TQ_IME_PENDING = false;
    inp._composing = false;
    /* 확정 뒤 늦게 오는 같은 키(Enter 등)가 한 번 더 먹지 않게 잠깐 막아요 */
    if (key) { TQ_SUPPRESS.key = key; TQ_SUPPRESS.until = Date.now() + 200; }
    fn();
  }
  inp.addEventListener('compositionend', function h() {
    inp.removeEventListener('compositionend', h, true);
    run();
  }, true);
  /* compositionend가 안 오는 기기 대비 — blur로 조합을 강제 확정하고, 그래도 안 오면 진행해요 */
  setTimeout(function () { try { inp.blur(); } catch (e) {} }, 0);
  setTimeout(run, 350);
}
function tqConsumeSuppressedKey(k) {
  if (TQ_SUPPRESS.key && k === TQ_SUPPRESS.key && Date.now() < TQ_SUPPRESS.until) {
    TQ_SUPPRESS.key = '';
    TQ_SUPPRESS.until = 0;
    return true;
  }
  return false;
}
function tqFreezeInput(inp) {
  if (!inp) return;
  try { inp.readOnly = true; } catch (e) {}
}
/* 한글 조합이 남아 있을 때만 잠가요 — 그렇지 않은 흐름(iPhone 가상 키보드)은 예전 그대로 둬요. */
function tqFreezeIfIme(inp) {
  if (!inp) return;
  if (!(inp._composing || TQ_IME_STALE)) return;
  tqFreezeInput(inp);
}
function tqUnfreezeInput(inp) {
  if (!inp) return;
  try { inp.readOnly = false; } catch (e) {}
}
function tqKillIme() {
  var inp = tqInput();
  if (!inp) return;
  if (inp._composing) TQ_IME_STALE = true;
  try { inp.value = ''; } catch (e) {}
  try { inp.disabled = true; } catch (e) {}
  try { inp.readOnly = true; } catch (e) {}
  try { inp.blur(); } catch (e) {}
}
function tqInput() { return el('tq-input'); }
function tqInputEmpty() {
  var inp = tqInput();
  return !inp || !String(inp.value || '').trim();
}
/* 정답을 보여 줄 때도 입력창을 지우지 않고 그 자리에서 색만 바꿔요.
 * 입력창을 DOM에서 없애면 그 순간 포커스가 풀리며 iOS 가상 키보드가 내려가요. */
function tqFillBlank(kind, text) {
  var inp = tqInput();
  if (inp) {
    inp.value = String(text == null ? '' : text);
    inp.classList.add('tq-blank-fill', kind);
    inp.setAttribute('aria-label', String(text == null ? '' : text));
    var w = Math.max(4, Math.min(13, inp.value.length + 1));
    inp.style.width = w + 'em';
  }

  /* 정답을 맞히면 문장 속 빈칸(스포 자리)도 같이 채워요. */
  var spy = el('tq-spoiler');
  if (spy) {
    spy.textContent = String(text == null ? '' : text);
    spy.classList.add('tq-blank-fill', kind);
  }
}
/* v288: 채점 결과(✓ 정답 · ✕ 아쉬워요 · 초성 힌트 등 #tq-fb)가 하단 고정 바(actionbar)에
 * 반쯤 가려지는 문제 — 그려진 다음 프레임에 정답 박스와 하단 바의 실제 높이를 재서,
 * 박스가 온전히 보이도록 아래로 부드럽게 스크롤해요. (아이패드 Safari·갤럭시 WebView 공통)
 * · 박스 전체가 보일 높이가 되면: 가려진 꼬리만큼만 올리고, 위가 잘리면 그만큼 되돌려요.
 * · 박스가 화면보다 길면: ✓ 정답 머리(박스 위)가 보이도록 위를 맞춰요. */
function tqScrollFeedbackIntoView() {
  var run = function () {
    try {
      var fb = el('tq-fb');
      if (!fb || fb.hidden) return;
      var rect = fb.getBoundingClientRect();
      if (!rect || !rect.height) return;
      var vh = window.innerHeight || document.documentElement.clientHeight || 0;
      if (!vh) return;
      var bar = el('actionbar');
      var barH = bar ? (bar.offsetHeight || 0) : 0;
      var topPad = 12, bottomPad = 12;
      var visTop = topPad;
      var visBottom = vh - barH - bottomPad;
      var avail = visBottom - visTop;
      var dy = 0;
      if (rect.height <= avail) {
        if (rect.bottom > visBottom) dy = rect.bottom - visBottom;
        if (rect.top - dy < visTop) dy = rect.top - visTop;
      } else {
        dy = rect.top - visTop;
      }
      if (Math.abs(dy) < 1) return;
      var doc = document.documentElement || {};
      var maxY = Math.max(0, ((doc.scrollHeight || (document.body && document.body.scrollHeight) || 0) - vh));
      var curY = window.pageYOffset || doc.scrollTop || (document.body && document.body.scrollTop) || 0;
      var target = Math.max(0, Math.min(maxY, curY + dy));
      var real = target - curY;
      if (Math.abs(real) < 1) return;
      try { window.scrollBy({ top: real, left: 0, behavior: 'smooth' }); }
      catch (e) { window.scrollBy(0, real); }
    } catch (e) {}
  };
  try {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 30);
  } catch (e) {}
}
function tqFeedback(kind, html) {
  var fb = el('tq-fb');
  if (!fb) return;
  fb.className = 'tq-fb' + (kind ? ' ' + kind : '');
  fb.innerHTML = html;
  fb.hidden = false;
  tqScrollFeedbackIntoView();
}
function tqSubmit() {
  if (!TIPQ || !TIPQ.cur || TIPQ.phase !== 'ask') return;
  var inp0 = tqInput();
  if (inp0 && inp0._composing) { tqDeferUntilImeEnd(function () { tqSubmit(); }); return; }
  var inp = tqInput();
  if (!inp) return;
  var v = inp.value;
  if (!tqNorm(v)) { try { inp.focus(); } catch (e) {} tqShake(); return; }
  if (tqAccepts(v, tqAnsList(TIPQ.cur))) tqRight(v);
  else tqWrong(v);
}
/* 빈칸 정답: 문장에 맞춘 말(tq.cur.x)뿐 아니라 그 단어의 사전 뜻 전부를 정답으로 받아요.
 * 예) esoteric = 어려운 / 아는 사람만 아는 / 소수만 아는 — 어느 것을 적어도 정답. */
function tqAnsList(it) {
  var out = [];
  function push(s) {
    s = String(s == null ? '' : s).replace(/\([^)]*\)/g, ' ').replace(/[\[\]{}]/g, ' ').trim();
    if (!s) return;
    if (out.indexOf(s) === -1) out.push(s);
  }
  if (!it) return out;
  push(it.x);
  var srcs = [it.ans, it.mean];
  for (var i = 0; i < srcs.length; i++) {
    var raw = String(srcs[i] == null ? '' : srcs[i]);
    if (!raw) continue;
    var parts = raw.split(/[,·／\/;]/);
    for (var j = 0; j < parts.length; j++) push(parts[j]);
  }
  var entry = tqEntry(it);
  /* v198: 카드에 보이는 새 대표 뜻(mean)·다른 뜻(ms)도 정답으로 인정해요.
   * 뜻 표기를 다듬어도 빈칸 채점이 예전 뜻에 묶여 있지 않게. */
  if (entry) {
    push(entry.mean);
    (entry.ms || []).forEach(function (m) { push(m); });
  }
  var syn = (entry && entry.syn) || [];
  for (var k = 0; k < syn.length; k++) {
    var p = syn[k];
    if (Array.isArray(p) && p.length > 1) push(p[0]);
  }
  return out;
}
function tqShake() {
  var card = el('tq-card');
  if (!card) return;
  card.classList.remove('tq-shake');
  void card.offsetWidth;
  card.classList.add('tq-shake');
}
/* 정답 표시용 대표 뜻: 문장에 맞춰 만든 말(it.x)이 아니라 사전 뜻(첫 항목)을 보여 줘요.
 * 예) 빈칸이 '신중하게 걷는다'여도 정답은 '신중하게'로 보여요. */
function tqPrimaryMean(it) {
  if (!it) return '';
  /* v198: 정답 표시도 카드의 대표 뜻과 같은 말로 — 빈칸 정답(x)이 옛 표기여도 카드와 어긋나지 않게 */
  var we = tqEntry(it);
  if (we && we.mean) return String(we.mean);
  var src = String(it.ans || it.mean || '');
  var first = String(src).split(/[,·／\/;]/)[0] || '';
  first = first.replace(/\([^)]*\)/g, ' ').replace(/[\[\]{}]/g, ' ').trim();
  if (first) return first;
  return String(it.x || '').trim();
}
function tqRight(typed) { tqSnapshotUndo(); TIPQ.streak = (TIPQ.streak || 0) + 1;
  var it = TIPQ.cur, entry = tqEntry(it);
  /* 채점 직전에 입력창을 잠가요 — 한글 조합이 남아 있으면 여기서 확정되고,
   * 바로 아래 tqFillBlank가 정답으로 덮어써요. */
  tqFreezeIfIme(tqInput());
  TIPQ.phase = 'right';
  var wasAgain = tqWasAgain(it.i);
  var tqMetaR = (TIPQ.state.againMeta || {})[it.i];
  var tqConfirm = wasAgain && tqMetaR && tqMetaR.wrongN > 0 && (tqMetaR.retryStreak || 0) < 1;
  if (tqConfirm) {
    /* 한 번 더 맞혀야 완료 — 큐 맨 뒤로 보내고 기록은 그때 */
    tqMetaR.retryStreak = 1;
    TIPQ.state.again = TIPQ.state.again.filter(function (x) { return x !== it.i; });
    TIPQ.state.again.push(it.i);
    if (TIPQ.p >= TIPQ.ids.length - 1) TIPQ.state.again.push(it.i);   /* 마지막 카드면 바로 다음에 확인 카드가 오게 */
  } else {
    tqClearAgain(it.i);
    TIPQ.state.hist[it.i] = 1;
  }
  /* 맞힌 것도 오늘의 진도로 남겨요 — 10분 뒤·하루 뒤·사흘 뒤 복습이 잡히게.
   * 본체 진도(state.prog)도 반드시 저장해요 (예전에는 메모리만 바뀌어 새로고침하면 사라졌어요). */
  try { if (!tqConfirm) { if (wasAgain) recordRetrySuccess(it.w.toLowerCase(), new Date()); else recordSuccess(it.w.toLowerCase(), new Date()); } saveState(state); } catch (e) {}
  tqSave();
  tqFillBlank('ok', tqPrimaryMean(it) || typed);
  tqFeedback('good', feedbackPanel(true, '정답', sensesHtml(entry), exampleBlockHtml(entry) + tqSynHtml(entry) + (tqConfirm ? retryNoteHtml() : '')));
  var hint = el('tq-hint'), rev = el('tq-reveal');
  if (hint) hint.disabled = true;
  if (rev) rev.disabled = true;
}
function tqWrong(typed) { TIPQ.streak = 0;
  if (!TIPQ.tries) tqSnapshotUndo();
  TIPQ.tries++;
  tqShake();
  if (TIPQ.tries === 1 && TIPQ.cur && !tqWasAgain(TIPQ.cur.i)) {
    /* 처음 틀린 순간을 '틀린 단어' 기록에도 남겨요 (재출제에서 또 틀리면 중복 기록 안 해요) */
    recordFail(TIPQ.cur.w.toLowerCase(), new Date());
    saveState(state);
  }
  var inp = tqInput();
  if (inp) {
    tqUnfreezeInput(inp);
    inp.value = '';            /* 한 번만 비워요 — 글자마다 값을 다시 쓰지 않아요 */
    /* focus()를 부르지 않아요 — 틀렸을 때 터치 모드에서 키보드가 저절로 올라오던 원인.
     * 키보드는 사용자가 빈칸을 직접 눌렀을 때만 올라와요. */
  }
  tqFeedback('bad', '<div class="fb-top"><div class="fb-status"><span>✕</span>아쉬워요, 한 번 더</div>'
    + '<div class="fb-note">‘' + esc(typed || '') + '’ 아니에요. 초성 힌트를 눌러도 돼요.</div></div>');
}
/* ⚠️ 오류 표시: 이 단어의 암기팁·뜻이 이상하다고 표시해 두면
 * 목록을 복사해 채팅에 붙여넣을 수 있어요(그대로 제가 고쳐요). */
function tqFlagList() {
  return (state.flagTips = state.flagTips || {});
}
function flagCount() { return Object.keys(tqFlagList()).length; }
/* 카드 하단 ⚠️ 버튼·📋 버튼의 숫자와 색을 지금 표시 상태에 맞춰요 */
function tqPaintFlag() {
  var btn = el('tq-flag'), cp = el('tq-flagcopy');
  var cur = TIPQ && TIPQ.cur;
  var n = flagCount();
  var c = el('tq-flagcount');
  if (c) c.textContent = n;
  if (cp) cp.style.display = '';
  if (btn && cur) {
    var on = !!tqFlagList()[cur.w];
    btn.innerHTML = (on ? '⚠️ 표시됨' : '⚠️ 오류 표시') + ' <kbd>[</kbd> <kbd>]</kbd>';
    btn.style.color = on ? '#f04452' : '';
  }
}
function tqBindFlag() {
  var btn = el('tq-flag'), cp = el('tq-flagcopy');
  var cur = TIPQ && TIPQ.cur;
  if (btn) btn.onclick = function () {
    if (!cur) return;
    var L = tqFlagList();
    if (L[cur.w]) delete L[cur.w];
    else L[cur.w] = (TIPQ.cur.raw || '');
    saveState(state);
    tqPaintFlag();
    toast(L[cur.w] ? '⚠️ 표시했어요 — 📋 표시한 단어에 모였어요' : '표시를 풀었어요');
  };
  if (cp) cp.onclick = function () { openFlagSheet(); };
  tqPaintFlag();
}

/* ---------- ⚠️ 표시한 단어 (오류 신고 목록) ----------
 * [ 또는 ] 로 표시한 단어를 한곳에 모아 두고, 📋 전체 복사로 한 번에
 * 채팅에 붙여넣어 저에게 보낼 수 있어요. 저장은 기존 state.flagTips 그대로예요. */
function flagRowsHtml() {
  var L = tqFlagList();
  var keys = Object.keys(L);
  if (!keys.length) {
    return '<p style="color:var(--mute,#8b95a1);font-size:14px;line-height:1.7;margin:22px 0">'
      + '표시한 단어가 없어요 — 카드에서 <b>[</b> 또는 <b>]</b>를 누르면 모여요.</p>';
  }
  var out = '';
  keys.forEach(function (w) {
    out += '<div style="display:flex;gap:10px;align-items:flex-start;padding:11px 0;border-top:1px solid var(--line,#eef1f4)">'
      + '<div style="flex:1;min-width:0">'
      + '<div style="font-weight:700;font-size:15px;word-break:break-word">' + esc(w) + '</div>'
      + '<div style="color:var(--mute,#8b95a1);font-size:13px;line-height:1.5;margin-top:2px;word-break:break-word">' + esc(L[w] || '') + '</div>'
      + '</div>'
      + '<button type="button" data-flagdel="' + esc(w) + '" aria-label="' + esc(w) + ' 표시 해제"'
      + ' style="flex:0 0 auto;border:0;background:transparent;color:var(--mute,#8b95a1);font-size:17px;line-height:1;padding:4px 8px;cursor:pointer">✕</button>'
      + '</div>';
  });
  out += '<p style="color:var(--mute,#8b95a1);font-size:12px;line-height:1.6;margin:14px 0 0">'
    + '📋 전체 복사를 누르면 <b style="color:var(--ink,#191f28)">단어 :: 암기팁</b> 형식으로 복사돼요. 채팅에 붙여넣어 주세요.</p>';
  return out;
}
function flagSheetHtml() {
  var n = flagCount();
  return '<div class="ai-sheet" role="dialog" aria-modal="true" aria-label="표시한 단어">'
    + '<div class="ai-head">'
    + '<div class="ai-title">⚠️ 표시한 단어 <span class="ai-word-tag">' + n + '</span></div>'
    + '<div style="display:flex;align-items:center;gap:8px">'
    + (n ? '<button type="button" class="ai-key-btn" id="flag-copy-all">📋 전체 복사</button>' : '')
    + '<button type="button" class="ai-close" id="flag-close" aria-label="닫기">✕</button>'
    + '</div></div>'
    + '<div id="flag-list-body" style="flex:1;overflow:auto;-webkit-overflow-scrolling:touch;padding:2px 16px 18px">'
    + flagRowsHtml()
    + '</div>'
    + '</div>';
}
var FLAG_SHEET_KEY = null;
function closeFlagSheet() {
  var bg = document.getElementById('flag-sheet-bg');
  if (bg) bg.remove();
  if (FLAG_SHEET_KEY) {
    document.removeEventListener('keydown', FLAG_SHEET_KEY, true);
    FLAG_SHEET_KEY = null;
  }
  if (UI.screen === 'tipQuiz') { try { tqPaintFlag(); } catch (e) {} }
}
function openFlagSheet() {
  var old = document.getElementById('flag-sheet-bg');
  if (old) old.remove();
  var bg = document.createElement('div');
  bg.id = 'flag-sheet-bg';
  bg.className = 'ai-sheet-bg';
  bg.innerHTML = flagSheetHtml();
  document.body.appendChild(bg);
  bg.addEventListener('click', function (ev) { if (ev.target === bg) closeFlagSheet(); });
  document.getElementById('flag-close').addEventListener('click', closeFlagSheet);
  var cp = document.getElementById('flag-copy-all');
  if (cp) cp.addEventListener('click', function () { copyFlagList(); });
  bg.querySelectorAll('[data-flagdel]').forEach(function (b) {
    b.addEventListener('click', function () {
      var w = b.getAttribute('data-flagdel');
      var L = tqFlagList();
      if (L[w] != null) delete L[w];
      saveState(state);
      tqPaintFlag();     /* 카드 버튼 숫자도 바로 맞춰요 */
      openFlagSheet();   /* 목록 다시 그리기(숫자·행 갱신) */
    });
  });
  /* 아이패드 키보드로 열었을 때 Esc로 닫아요. 앱 단축키는 모달이 떠 있는 동안 막혀요 */
  if (!FLAG_SHEET_KEY) {
    FLAG_SHEET_KEY = function (ev) {
      if (ev.key === 'Escape' || ev.key === 'Esc') { ev.preventDefault(); closeFlagSheet(); }
    };
    document.addEventListener('keydown', FLAG_SHEET_KEY, true);
  }
}
function flagListText() {
  var L = tqFlagList();
  var keys = Object.keys(L);
  if (!keys.length) return '';
  return '@표시한 암기팁 오류\n' + keys.map(function (w) { return w + ' :: ' + (L[w] || ''); }).join('\n');
}
function copyText(text, done) {
  function fallback() {
    /* 아이패드 사파리에서 clipboard API가 막힐 때: 글자를 선택해 복사 */
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
    document.body.appendChild(ta);
    ta.select();
    try { ta.setSelectionRange(0, text.length); } catch (e) {}
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove();
    if (ok) done(); else toast('복사가 안 됐어요 — 목록을 길게 눌러 선택해 주세요');
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else fallback();
  } catch (e) { fallback(); }
}
function copyFlagList() {
  var text = flagListText();
  if (!text) { toast('표시한 단어가 없어요 — 카드에서 [ 또는 ]를 눌러 주세요'); return; }
  copyText(text, function () { toast('복사했어요 — 채팅에 붙여넣어 주세요'); });
}
function tqHint() {
  if (!TIPQ || TIPQ.phase !== 'ask') return;
  var it = TIPQ.cur;
  tqFeedback('hint', '<div class="fb-top"><div class="fb-status"><span>💡</span>초성</div>'
    + '<div class="tq-chosung">' + esc(tqChosung(tqPrimaryMean(it) || it.x || '')) + '</div></div>');
  var b = el('tq-hint');
  if (b) b.disabled = true;
  var inp = tqInput();
  if (inp) try { inp.focus(); } catch (e) {}
}
/* 정답 보기 — 모른다와 같은 결과(오답 기록)로 처리하고 다음 카드로 */
function tqReveal(fromDont) { TIPQ.streak = 0;
  if (!TIPQ || !TIPQ.cur) return;
  if (TIPQ.phase === 'right' || TIPQ.phase === 'shown') { tqNext(true); return; }
  tqSnapshotUndo();
  var inp0 = tqInput();
  if (inp0 && inp0._composing) { tqDeferUntilImeEnd(function () { tqReveal(fromDont); }); return; }
  var it = TIPQ.cur, entry = tqEntry(it);
  var key = it.w.toLowerCase();
  /* 정답을 여는 순간에도 한글 조합이 남아 있으면 입력창을 잠가 끼어들지 못하게 해요 */
  tqFreezeIfIme(tqInput());
  /* fromDont(모른다)의 📕 모르는 단어 담기는 부른 쪽(tqDontKnow)에서 해요 */
  TIPQ.phase = 'shown';
  TIPQ.state.hist[it.i] = 0;
  if (!TIPQ.tries && !tqWasAgain(it.i)) recordFail(key, new Date());
  saveState(state);
  tqQueueWrong(it.i);   /* 맞힐 때까지 같은 세션 뒤에서 다시 나와요 */
  tqSave();
  tqFillBlank(fromDont ? 'dont' : 'shown', tqPrimaryMean(it) || it.x || '');
  tqFeedback('bad', feedbackPanel(false, fromDont ? '모른다 · 📕 모르는 단어에 담았어요' : '정답을 봤어요',
    sensesHtml(entry), tqSynHtml(entry) + '<p class="note">🔁 이 단어는 연속 2번 맞힐 때까지 이번 세션에서 다시 나와요.</p>'));
  var hint = el('tq-hint'), rev = el('tq-reveal');
  if (hint) hint.disabled = true;
  if (rev) rev.disabled = true;
  /* 정답을 본 뒤에도 키보드를 닫지 않아요 — Enter(또는 다음) 한 번이면 다음 빈칸으로 이어져요.
   * select()라서 그대로 치면 방금 채운 정답을 덮어써요. */
  var rin = tqInput();
  if (rin) {
    try { rin.focus({ preventScroll: true }); } catch (e) { try { rin.focus(); } catch (e2) {} }
    try { rin.select(); } catch (e3) {}
  }
  UI.nextFn = function () { if (TIPQ && TIPQ.phase !== 'ask') tqNext(true); };
}
function tqDontKnow() {
  if (!TIPQ || !TIPQ.cur) return;
  tqSnapshotUndo();
  if (TIPQ.phase !== 'ask') { tqNext(true); return; }
  var entry = tqEntry(TIPQ.cur);
  var wNow = TIPQ.cur.w;
  tqReveal(true);              /* 정답 공개 + hist 0 + recordFail(오답 기록) */
  addUnknownBox(wNow);         /* 📕 모르는 단어 칸에 담기 */
  tqSaveNow();
  toast('📕 모르는 단어에 담았어요 · ' + (entry ? entry.w : ''));
}
var TIPQ_UNDO = null;
function tqSnapshotUndo() {
  if (!TIPQ || !TIPQ.cur) return;
  var it = TIPQ.cur, w = it.w.toLowerCase();
  TIPQ_UNDO = {
    id: it.i,
    w: w,
    prevKnown: !!(state.known && state.known[w]),
    prevStar: !!(state.star && state.star[w]),
    prevUnknown: !!(state.unknownBox && state.unknownBox[w]),
    prevHist: TIPQ.state.hist[it.i],
    prevPos: TIPQ.state.pos[tqPosKey()] || 0,
    posKey: tqPosKey(),
    prevAgain: (TIPQ.state.again || []).slice(),
    prevAgainMeta: cloneJson(TIPQ.state.againMeta || {}),
    keyState: snapshotKeyState(w)
  };
}
function tqUndo() {
  if (!TIPQ || !TIPQ_UNDO) { toast('되돌릴 이전 단어가 없어요'); return; }
  var u = TIPQ_UNDO;
  TIPQ_UNDO = null;
  if (state.known) {
    if (u.prevKnown) state.known[u.w] = true;
    else delete state.known[u.w];
  }
  if (state.star) {
    if (u.prevStar) state.star[u.w] = true;
    else delete state.star[u.w];
  }
  /* 이번에 처음 담은 모르는 단어만 다시 빼요 (원래 있던 것은 그대로) */
  if (!u.prevUnknown) removeUnknownBox(u.w);
  if (u.keyState) restoreKeyState(u.keyState);
  if (u.prevAgain) TIPQ.state.again = u.prevAgain.slice();
  if (u.prevAgainMeta) TIPQ.state.againMeta = cloneJson(u.prevAgainMeta);
  saveState(state);
  if (u.prevHist === undefined) delete TIPQ.state.hist[u.id];
  else TIPQ.state.hist[u.id] = u.prevHist;
  /* 위치가 아니라 '그 단어'로 되돌아가요 — 필터·진도 때문에 인덱스가 밀려 2칸씩 가던 문제 */
  var idsU = tqActiveIds();
  var at = -1;
  for (var ui = 0; ui < idsU.length; ui++) { if (idsU[ui] === u.id) { at = ui; break; } }
  TIPQ.state.pos[u.posKey] = (at >= 0) ? at : Math.max(0, u.prevPos);
  tqSaveNow();
  toast('↩ ' + u.w + ' 단어로 되돌렸어요');
  tqLoadCard(true);
}

function tqWasAgain(id) {
  return !!(TIPQ && TIPQ.state && Array.isArray(TIPQ.state.again) && TIPQ.state.again.indexOf(id) !== -1);
}
function tqQueueWrong(id) {
  if (!TIPQ) return;
  if (!Array.isArray(TIPQ.state.again)) TIPQ.state.again = [];
  if (!TIPQ.state.againMeta) TIPQ.state.againMeta = {};
  var prev = TIPQ.state.againMeta[id];
  TIPQ.state.againMeta[id] = { wrongN: ((prev && prev.wrongN) || 0) + 1, retryStreak: 0 };
  TIPQ.state.again = TIPQ.state.again.filter(function (x) { return x !== id; });
  TIPQ.state.again.push(id);
  /* 마지막 카드에서 틀리면 확인 카드가 바로 다음에 오게 한 장 더 붙여요 */
  if (TIPQ.cur && TIPQ.cur.i === id && TIPQ.p >= TIPQ.ids.length - 1) TIPQ.state.again.push(id);
}
function tqClearAgain(id) {
  if (TIPQ && TIPQ.state && Array.isArray(TIPQ.state.again)) {
    TIPQ.state.again = TIPQ.state.again.filter(function (x) { return x !== id; });
  }
  if (TIPQ && TIPQ.state && TIPQ.state.againMeta) delete TIPQ.state.againMeta[id];
}
function tqKnow() {
  if (!TIPQ || !TIPQ.cur) return;
  tqSnapshotUndo();
  tqClearAgain(TIPQ.cur.i);
  var it = TIPQ.cur, entry = tqEntry(it);
  markKnown(it.w.toLowerCase());
  var pg = ensureProg(it.w.toLowerCase());
  pg.lastDay = todayStr();   /* 오늘 새 단어로 친다 — 하루 목표에 잡히게 */
  TIPQ.state.hist[it.i] = 1;
  tqSaveNow();
  toast('✅ 아는 단어로 옮겼어요 · ' + it.w);
  tqNext(true);
}
/* focusNow=true면 다음 카드를 그리자마자 그 입력창에 포커스를 넣어요
 * (Enter·Space·버튼을 누른 사용자 제스처 안에서 동기적으로 실행돼야 iOS 키보드가 열려요) */
function tqNext(focusNow) {
  if (!TIPQ) return;
  /* 버튼(안다·모른다)을 조합 중에 눌러도 마찬가지예요 — 조합이 끝난 뒤에 넘어가요 */
  var inp0 = tqInput();
  if (inp0 && inp0._composing) { tqDeferUntilImeEnd(function () { tqNext(focusNow); }); return; }
  /* 옛 입력창을 비우고 blur()로 한글 IME 세션을 끊어요 — 남은 조합이 새 카드로 새지 않게 */
  tqKillIme();
  var key = tqPosKey();
  var next = (TIPQ.state.pos[key] || 0) + 1;
  if (next >= TIPQ.ids.length) TIPQ.state.pos[key] = TIPQ.ids.length;
  else TIPQ.state.pos[key] = next;
  tqSaveNow();
  tqLoadCard(!!focusNow);
}

/* ---- 끝 / 빈 구간 ---- */
function tqPaintDone() {
  var def = tqDefOf(TIPQ.state.deck);
  var ids = TIPQ.ids;
  var right = 0, wrong = 0;
  ids.forEach(function (i) { var h = TIPQ.state.hist[i]; if (h === 1) right++; else if (h === 0) wrong++; });
  var html = '<section class="card"><p class="card-k">암기팁 빈칸 · ' + esc(def.short) + '</p>'
    + '<p class="h2">이 구간 끝까지 왔어요</p>'
    + '<p class="muted">' + fmt(ids.length) + '개 중 <b>맞힌 ' + fmt(right) + '</b> · <b>틀린 ' + fmt(wrong) + '</b></p>'
    + '<button class="cta" type="button" id="tq-again">같은 구간 처음부터</button>'
    + '<button class="btn-secondary" type="button" id="tq-deck2">다른 구간 고르기</button>'
    + (wrong ? '<button class="btn-quiet" type="button" id="tq-wrong">틀린 단어 ' + fmt(wrong) + '개만 다시</button>' : '')
    + '<button class="btn-quiet" type="button" id="tq-home">홈으로</button></section>';
  el('app').innerHTML = html;
  var again = el('tq-again');
  if (again) again.addEventListener('click', function () { TIPQ.state.pos[tqPosKey()] = 0; tqSaveNow(); tqLoadCard(true); });
  var d2 = el('tq-deck2');
  if (d2) d2.addEventListener('click', tqOpenSheet);
  var wb = el('tq-wrong');
  if (wb) wb.addEventListener('click', function () { TIPQ.state.deck = 'wrong'; TIPQ.state.pos['wrong:' + TIPQ.state.order] = 0; tqSaveNow(); tqLoadCard(true); });
  var hb = el('tq-home');
  if (hb) hb.addEventListener('click', renderHome);
}
function tqPaintEmpty() {
  var known = knownList().length, star = starCount();
  var html = '<section class="card"><p class="card-k">암기팁 빈칸</p>'
    + '<p class="h2">이 구간에 낼 단어가 없어요</p>'
    + '<p class="muted">✅ 아는 단어 <b>' + fmt(known) + '개</b> · ★ 보관함 <b>' + fmt(star) + '개</b>를 빼고 내요. '
    + '빼 둔 단어를 다시 넣으면 여기서 만날 수 있어요.</p>'
    + '<button class="cta" type="button" id="tq-known">✅ 아는 단어 다시 넣기</button>'
    + '<button class="btn-secondary" type="button" id="tq-deck3">다른 구간 고르기</button>'
    + '<button class="btn-quiet" type="button" id="tq-home2">홈으로</button></section>';
  el('app').innerHTML = html;
  var kb = el('tq-known');
  if (kb) kb.addEventListener('click', function () { renderKnownList(); });
  var d3 = el('tq-deck3');
  if (d3) d3.addEventListener('click', tqOpenSheet);
  var hb = el('tq-home2');
  if (hb) hb.addEventListener('click', renderHome);
}

/* ---- 구간·순서 시트 ---- */
function tqCloseSheet() {
  var w = el('tq-sheet');
  if (w && w.parentNode) w.parentNode.removeChild(w);
}
function tqOpenSheet() {
  tqCloseSheet();
  var s = TIPQ.state;
  var wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.id = 'tq-sheet';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.setAttribute('aria-label', '구간과 순서');
  var html = '<div class="sheet-bd" data-close="1"></div><div class="sheet">'
    + '<div class="sheet-bar"></div><p class="sheet-h">구간</p>'
    + '<p class="note">' + (s.deck === 'all' ? '전체 ' + fmt(TIPQ.items.length) + '개' : esc(tqDefOf(s.deck).label)) + '</p>'
    + '<div class="seg dense wrap tq-decks" role="group" aria-label="구간">';
  TIPQ.defs.forEach(function (d) {
    if (d.wrong && !tqWrongIds().length) return;
    html += '<button type="button" data-tqdeck="' + d.k + '" aria-pressed="' + (s.deck === d.k ? 'true' : 'false') + '">'
      + esc(d.short) + '</button>';
  });
  html += '</div><div class="divider"></div><p class="sheet-h">순서</p>'
    + '<div class="seg" role="group" aria-label="순서">'
    + '<button type="button" data-tqorder="exam" aria-pressed="' + ((s.order === "exam" || !s.order || s.order === "seq") ? "true" : "false") + '">기출 우선</button>'
    + '<button type="button" data-tqorder="num" aria-pressed="' + (s.order === "num" ? "true" : "false") + '">번호순</button>'
    + '<button type="button" data-tqorder="rand" aria-pressed="' + (s.order === "rand" ? "true" : "false") + '">랜덤</button>'
    + '</div><div class="divider"></div>'
    + '<button class="btn-quiet" type="button" data-tqreset="1">진도·기록 지우기</button>'
    + '</div>';
  wrap.innerHTML = html;
  document.body.appendChild(wrap);
  requestAnimationFrame(function () { wrap.classList.add('open'); });
  wrap.addEventListener('click', function (ev) {
    var t = ev.target;
    if (t && t.getAttribute && t.getAttribute('data-close')) { tqCloseSheet(); return; }
    var dk = t && t.closest ? t.closest('[data-tqdeck]') : null;
    if (dk) {
      var k = dk.getAttribute('data-tqdeck');
      TIPQ.state.deck = k;
      if (k === 'wrong') TIPQ.state.pos['wrong:' + TIPQ.state.order] = 0;
      tqSaveNow();
      tqCloseSheet();
      tqLoadCard(true);
      return;
    }
    var od = t && t.closest ? t.closest('[data-tqorder]') : null;
    if (od) {
      TIPQ.state.order = od.getAttribute('data-tqorder');
      tqSaveNow();
      tqCloseSheet();
      tqLoadCard();
      return;
    }
    var rs = t && t.closest ? t.closest('[data-tqreset]') : null;
    if (rs) {
      if (!confirm('암기팁 빈칸의 진도와 맞힌·틀린 기록을 지울까요? (단어장 본체의 ✅·★는 그대로예요)')) return;
      TIPQ.state = tqBlankState();
      tqSaveNow();
      tqCloseSheet();
      tqLoadCard();
    }
  });
}

/* ---------- 시작 ---------- */
function boot() {
  initTheme();
  var toggle = el('theme-toggle');
  if (toggle) toggle.addEventListener('click', toggleTheme);
  var asBtn = el('autospeak-toggle');
  if (asBtn) { syncAutoSpeakBtn(); asBtn.addEventListener('click', toggleAutoSpeak); }
  /* 헤더의 👆 손쉬운 사용 — 누르면 모든 문제가 보기 4개 / 직접 입력으로 */
  (function () {
    var eb = el('btn-easy');
    if (!eb) return;
    function paint() {
      var on = isTqTouch();
      eb.setAttribute('aria-pressed', on ? 'true' : 'false');
      eb.textContent = on ? '👆' : '⌨️';
      eb.title = on ? '손쉬운 사용 켜짐 — 누르면 직접 입력으로' : '직접 입력 — 누르면 보기 4개로';
    }
    paint();
    eb.addEventListener('click', function () {
      setTqTouch(!isTqTouch());
      paint();
      toast(isTqTouch() ? '👆 손쉬운 사용 ON — 모든 문제가 보기 4개예요' : '⌨️ 직접 입력으로 바꿨어요');
      if (UI.screen === 'home') renderHomeKeepScroll();
    });
  })();

  var backBtn = el('back-btn');
  if (backBtn) backBtn.addEventListener('click', goBack);
  var ddayBtn = el('dday');
  if (ddayBtn) ddayBtn.addEventListener('click', openExamSheet);
  document.addEventListener('keydown', onKeyDown);
  /* 목록·문제 화면의 ★ 버튼(마우스·터치) — 한 곳에서 받아 처리해요 */
  el('app').addEventListener('click', function (ev) {
    var t = ev.target;
    var b = t && t.closest ? t.closest('[data-startoggle]') : null;
    if (!b) return;
    ev.preventDefault();
    var key = b.getAttribute('data-startoggle');
    var on = toggleStar(key);
    if (on === null) return;
    var entry = BY_WORD[String(key).toLowerCase()];
    toast(on ? '★ 안 외워지는 단어에 담았어요 · ' + (entry ? entry.w : '') : '★ 보관함에서 뺐어요 · ' + (entry ? entry.w : ''));
    if (UI.screen === 'starList') renderStarList();
  });
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('popstate', onPopState);

  /* words.json은 한 번 실패해도 세 번까지 다시 받아요 (캐시가 어긋난 순간에 대비) */
  function fetchRetry(url, tries) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).catch(function (e) {
      if (tries <= 1) throw e;
      return new Promise(function (res) { setTimeout(res, 700); }).then(function () {
        return fetchRetry(url, tries - 1);
      });
    });
  }
  var wordsP = Promise.all([fetchRetry('words.json?v=290', 3), fetchRetry('words2.json?v=284', 3)]).then(function (parts) { return parts[0].concat(parts[1]); });
  /* 헷갈리는 단어 비교: 못 불러와도 본 공부는 그대로 돌아가요 */
  var confP = fetch('confusables.json?v=284').then(function (r) { return r.json(); }).catch(function () { return []; });
  /* 접두사·어근 정복: 못 불러와도 나머지는 그대로 돌아가요 */
  var preP = fetch('prefixes.json?v=284').then(function (r) { return r.json(); }).catch(function () { return null; });
  var idioP = fetch('idioms.json?v=284').then(function (r) { return r.json(); }).catch(function () { return null; });
  /* 비슷한 단어 묶음: 못 불러와도 나머지는 그대로 돌아가요 */
  var clP = fetch('clusters.json?v=284').then(function (r) { return r.json(); }).catch(function () { return null; });
  Promise.all([wordsP, confP, preP, idioP, clP]).then(function (res) {
    WORDS = res[0];
    WORDS.forEach(function (w) { BY_WORD[w.w.toLowerCase()] = w; });
    GROUPS = buildGroups(WORDS);
    CONFUSABLES = Array.isArray(res[1]) ? res[1] : [];
    var pre = res[2];
    PREFIXES = (pre && Array.isArray(pre.prefixes)) ? pre.prefixes : [];
    PREFIX_ROOTS = (pre && Array.isArray(pre.roots)) ? pre.roots : [];
    if (PREFIXES.length && !prefixById(prefixUi.pid)) prefixUi.pid = PREFIXES[0].id;
    var idio = res[3];
    IDIOMS = (idio && Array.isArray(idio.items)) ? idio.items : [];
    IDIOMS.forEach(function (x) { IDIOM_BY_WORD[String(x.w).toLowerCase()] = x; });
    var cl = res[4];
    CLUSTERS = (cl && Array.isArray(cl.clusters)) ? cl.clusters : [];
    CLUSTERS.forEach(function (c) {
      (c.members || []).forEach(function (w) { CL_BY_WORD[String(w).toLowerCase()] = c.id; });
    });
    pruneDeletedWordProgress();   /* 삭제된 단어의 옛 진도 정리 (데이터 로드 후에만) */
    renderHome();
  }).catch(function (e) {
    var msg = (e && (e.message || e.name)) ? String(e.message || e.name) : String(e);
    el('app').innerHTML = '<section class="card"><p class="h2">단어 파일을 못 불러왔어요 😢</p>'
      + '<p class="muted">' + esc(msg) + '</p>'
      + '<p class="muted" style="font-size:12px;opacity:.75">기기: ' + esc((navigator.userAgent || '').slice(-60)) + '</p>'
      + '<button class="cta" type="button" id="boot-retry">다시 시도</button></section>';
    var rb = el('boot-retry');
    if (rb) rb.addEventListener('click', function () { location.reload(); });
  });
  if ('serviceWorker' in navigator) {
    /* sw.js는 HTTP 캐시에서 꺼내지 않아요 (iOS Safari가 옛 워커를 붙들지 않게) */
    var hadController = !!navigator.serviceWorker.controller;
    var reloadedForNewWorker = false;
    /* 옛 워커가 새 워커로 교체되면, 홈 화면일 때 한 번만 새로고침해서 최신 words.json으로 다시 그려요.
     * 문제를 푸는 중이면 방해하지 않고 다음에 열 때 반영돼요. */
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController || reloadedForNewWorker) return;
      if (UI.screen !== 'home' && UI.screen !== 'boot') return;
      reloadedForNewWorker = true;
      location.reload();
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(function () {});
  }
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
}

/* Node/jsdom 테스트용 */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    EXAMS: EXAMS, INTERVALS_MIN: INTERVALS_MIN, MASTER_SUCCESSES: MASTER_SUCCESSES,
    LEECH_FAILS: LEECH_FAILS,
    dayStr: dayStr, parseDay: parseDay, nearestExam: nearestExam,
    daysUntilExam: daysUntilExam, isCramMode: isCramMode,
    sleepNudgeNeeded: sleepNudgeNeeded, isEvening: isEvening,
    nextDue: nextDue, isMastered: isMastered, isLeech: isLeech,
    normKo: normKo, checkAnswer: checkAnswer, checkSense2: checkSense2,
    koStem: koStem, koMatch: koMatch, KO_ENDINGS: KO_ENDINGS,
    buildGroups: buildGroups, pickNewWords: pickNewWords,
    forecastReviews: forecastReviews, cappedNewCount: cappedNewCount,
    buildMcOptions: buildMcOptions, shuffle: shuffle, blankState: blankState,
    isConfGroupUnlocked: isConfGroupUnlocked, confGroupById: confGroupById,
    buildExportObject: buildExportObject, pickLatestProgress: pickLatestProgress,
    mergeProgress: mergeProgress,
    meaningTokens: meaningTokens, meaningClash: meaningClash,
    examCount: examCount, examOnly: examOnly, hasExamTag: hasExamTag, examWordCount: examWordCount,
    examDayDiff: examDayDiff, sortZipf: sortZipf, markedCount: markedCount,
    pruneDeletedWordProgress: pruneDeletedWordProgress, recordQuizSuccess: recordQuizSuccess,
    wordZipf: wordZipf, tierOf: tierOf, tierMatch: tierMatch,
    diffLabel: diffLabel, poolStats: poolStats, orderWords: orderWords,
    weekTier: weekTier, weekScore: weekScore, isWeekWord: isWeekWord, oppositePairs: oppositePairs,
    isKnown: isKnown, markKnown: markKnown, unmarkKnown: unmarkKnown, knownList: knownList,
    reviewBuckets: reviewBuckets, wrongList: wrongList, endOfTodayMs: endOfTodayMs,
    cardKindFor: cardKindFor, cardKindShort: cardKindShort, recordRetrySuccess: recordRetrySuccess,
    timeLabel: timeLabel, DIFFICULTIES: DIFFICULTIES, ORDERS: ORDERS, TIER_LABEL: TIER_LABEL,
    examByName: examByName, targetExamName: targetExamName, examTs: examTs,
    buildSynOptions: buildSynOptions, buildMeanQuestion: buildMeanQuestion,
    buildWriteQuestion: buildWriteQuestion,
    buildSynQuestion: buildSynQuestion, buildConfQuestion: buildConfQuestion,
    buildConf4Question: buildConf4Question, buildSpellQuestion: buildSpellQuestion,
    spellHintHtml: spellHintHtml, spellMatch: spellMatch, gradeTyped: gradeTyped, normEn: normEn,
    quizKindLabel: quizKindLabel, QUIZ_BUILDERS: QUIZ_BUILDERS, groupDiffOf: groupDiffOf,
    buildQuizQueue: buildQuizQueue, confGroupFor: confGroupFor,
    prefixById: prefixById, prefixRootById: prefixRootById,
    prefixPool: prefixPool, buildPrefixQuestions: buildPrefixQuestions, prefixQuizSets: prefixQuizSets,
    prefixLine: prefixLine, pDecomp: pDecomp, primaryMean: primaryMean,
    QUIZ_TYPES: QUIZ_TYPES, QUIZ_COUNTS: QUIZ_COUNTS, QUIZ_TYPE_LABEL: QUIZ_TYPE_LABEL,
    buildIdiomBlankQuestion: buildIdiomBlankQuestion, prePool: prePool, preCountWanted: preCountWanted,
    isRecentlyShown: isRecentlyShown, markShown: markShown, recentList: recentList,
    subGet: subGet, subMark: subMark, subSummary: subSummary, subStore: subStore,
    confCards: confCards, idiomCards: idiomCards, prefixCardsOfRoot: prefixCardsOfRoot,
    prefixCardsOfPrefix: prefixCardsOfPrefix, launchSubCards: launchSubCards,
    subPhraseHtml: subPhraseHtml, SUB_LABEL: SUB_LABEL,
  };
}


/* ================= AI 튜터 (Gemini 무료 API 연동) ================= */
var AI_HIST = [];
var AI_CUR_WORD = '';

function getAiKey() {
  try { return localStorage.getItem('memo_gemini_key') || ''; } catch (e) { return ''; }
}
function setAiKey(k) {
  try { localStorage.setItem('memo_gemini_key', String(k || '').trim()); } catch (e) {}
}

function openAiTutor(wObj) {
  var w = (wObj && wObj.w) ? wObj.w : '';
  if (w !== AI_CUR_WORD) {
    AI_CUR_WORD = w;
    AI_HIST = [];
  }
  var old = document.getElementById('ai-sheet-bg');
  if (old) old.remove();

  var bg = document.createElement('div');
  bg.id = 'ai-sheet-bg';
  bg.className = 'ai-sheet-bg';
  bg.innerHTML =
    '<div class="ai-sheet" role="dialog" aria-modal="true">'
    + '<div class="ai-head">'
    + '<div class="ai-title">🤖 AI 편입 튜터' + (w ? ' <span class="ai-word-tag">' + esc(w) + '</span>' : '') + '</div>'
    + '<div style="display:flex;align-items:center;gap:8px">'
    + '<button type="button" class="ai-key-btn" id="ai-key-reset">API 키 설정</button>'
    + '<button type="button" class="ai-close" id="ai-close">✕</button>'
    + '</div></div>'
    + '<div id="ai-content" style="display:flex;flex-direction:column;flex:1;overflow:hidden"></div>'
    + '</div>';
  document.body.appendChild(bg);

  bg.addEventListener('click', function (ev) { if (ev.target === bg) closeAiTutor(); });
  document.getElementById('ai-close').addEventListener('click', closeAiTutor);
  document.getElementById('ai-key-reset').addEventListener('click', function () {
    renderAiKeySetup(wObj);
  });

  if (!getAiKey()) renderAiKeySetup(wObj);
  else renderAiChat(wObj);
}

function closeAiTutor() {
  var bg = document.getElementById('ai-sheet-bg');
  if (bg) bg.remove();
}

function renderAiKeySetup(wObj) {
  var box = document.getElementById('ai-content');
  if (!box) return;
  var hasKey = !!getAiKey();
  /* 저장된 키를 입력창 value에 다시 넣지 않아요 (DOM에 평문으로 남지 않게).
   * 바꿀 때만 새 키를 입력하고, 비워 두면 기존 키를 그대로 써요. */
  box.innerHTML =
    '<div class="ai-key-box">'
    + '<div><b>Google Gemini 무료 API 키</b>를 한 번만 입력해 두시면, 이 기기에서 돈 들지 않고 바로 질문할 수 있어요!</div>'
    + '<div style="font-size:12px;color:var(--mute)">1. aistudio.google.com 왼쪽 아래 열쇠(🔑) 클릭<br>2. Create API key 눌러서 나온 키를 복사<br>키는 이 기기(localStorage)에만 저장돼요.</div>'
    + (hasKey ? '<div style="font-size:12px;color:var(--mute)">저장된 키: •••••••• (바꾸려면 새 키를 입력하세요)</div>' : '')
    + '<input type="password" id="ai-key-inp" class="ai-inp" autocomplete="off" placeholder="' + (hasKey ? '새 키를 입력하면 교체돼요 (비우면 기존 키 유지)' : 'API 키 붙여넣기') + '" value="">'
    + '<button type="button" class="ai-send" id="ai-key-save" style="width:100%">' + (hasKey ? '저장하고 바로 질문하기' : '저장하고 바로 질문하기') + '</button>'
    + '</div>';
  document.getElementById('ai-key-save').addEventListener('click', function () {
    var val = (document.getElementById('ai-key-inp').value || '').trim();
    if (!val && !getAiKey()) { toast('API 키를 입력해 주세요'); return; }
    if (val) setAiKey(val);
    renderAiChat(wObj);
  });
}

function renderAiChat(wObj) {
  var box = document.getElementById('ai-content');
  if (!box) return;
  box.innerHTML =
    '<div class="ai-body" id="ai-body"></div>'
    + '<div class="ai-chips" id="ai-chips">'
    + (wObj && wObj.w
      ? '<button type="button" class="ai-chip">혼동어·반의어 구분해줘</button><button type="button" class="ai-chip">편입 시험 출제 포인트?</button><button type="button" class="ai-chip">쉬운 예문 2개만</button>'
      : '<button type="button" class="ai-chip">편입 빈출 혼동어 비교해줘</button><button type="button" class="ai-chip">도치·가정법 핵심만</button><button type="button" class="ai-chip">이 문장 해석 도와줘</button>')
    + '</div>'
    + '<div class="ai-foot">'
    + '<input type="text" id="ai-q-inp" class="ai-inp" placeholder="궁금한 걸 물어보세요...">'
    + '<button type="button" id="ai-q-send" class="ai-send">전송</button>'
    + '</div>';

  paintAiMsgs();

  var chips = document.querySelectorAll('#ai-chips .ai-chip');
  for (var i = 0; i < chips.length; i++) {
    chips[i].addEventListener('click', function (ev) {
      sendAiQuestion(ev.target.textContent, wObj);
    });
  }
  var sendBtn = document.getElementById('ai-q-send');
  var inp = document.getElementById('ai-q-inp');
  sendBtn.addEventListener('click', function () {
    var q = (inp.value || '').trim();
    if (q) { inp.value = ''; sendAiQuestion(q, wObj); }
  });
  inp.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && !ev.isComposing) {
      ev.preventDefault();
      var q = (inp.value || '').trim();
      if (q) { inp.value = ''; sendAiQuestion(q, wObj); }
    }
  });
  setTimeout(function () { try { inp.focus(); } catch (e) {} }, 60);
}

function paintAiMsgs() {
  var body = document.getElementById('ai-body');
  if (!body) return;
  if (!AI_HIST.length) {
    body.innerHTML = '<div class="ai-msg bot">이 단어에 대해 헷갈리는 점이나 예문, 시험 팁이 궁금하면 편하게 물어보세요!</div>';
    return;
  }
  var h = '';
  for (var i = 0; i < AI_HIST.length; i++) {
    var m = AI_HIST[i];
    h += '<div class="ai-msg ' + (m.role === 'user' ? 'user' : 'bot') + '">' + esc(m.text) + '</div>';
  }
  body.innerHTML = h;
  body.scrollTop = body.scrollHeight;
}

function sendAiQuestion(q, wObj) {
  var key = getAiKey();
  if (!key) { renderAiKeySetup(wObj); return; }
  /* 후속 질문 맥락 유지: 이전 대화(최근 10턴)를 함께 보내요.
   * '생각하는 중...'·오류 메시지는 히스토리에 넣지 않습니다. */
  var contents = [];
  AI_HIST.forEach(function (m) {
    if (!m || !m.text || m.text === '생각하는 중...') return;
    if (m.role === 'bot' && /^(오류가 났어요|네트워크 오류|답변을 가져오지|응답이 너무)/.test(m.text)) return;
    contents.push({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] });
  });
  contents = contents.slice(-20);
  while (contents.length && contents[0].role !== 'user') contents.shift();
  contents.push({ role: 'user', parts: [{ text: q }] });
  AI_HIST.push({ role: 'user', text: q });
  AI_HIST.push({ role: 'bot', text: '생각하는 중...' });
  paintAiMsgs();

  var sendBtn = document.getElementById('ai-q-send');
  if (sendBtn) sendBtn.disabled = true;

  var ctx = wObj && wObj.w
    ? ('[현재 학습 중인 영단어]\n단어: ' + wObj.w + '\n품사: ' + (wObj.pos || '') + '\n뜻: ' + (wObj.mean || '') + '\n암기팁: ' + (wObj.assoc || ''))
    : '';
  var sys = '너는 한국 인서울 편입 영어를 돕는 친절하고 똑똑한 AI 튜터야. 불필요한 서론 없이 핵심만 짧고 이해하기 쉽게 한국어로 설명해 줘.\n' + ctx;

  /* 키는 URL 쿼리(?key=)가 아니라 헤더로 보내요 (로그·히스토리에 남지 않게) */
  var url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent';
  var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 30000) : null;
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    signal: ctrl ? ctrl.signal : undefined,
    body: JSON.stringify({
      system_instruction: { parts: [{ text: sys }] },
      contents: contents
    })
  }).then(function (r) { return r.json(); })
    .then(function (d) {
      if (timer) clearTimeout(timer);
      if (sendBtn) sendBtn.disabled = false;
      var ans = '';
      if (d && d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) {
        ans = d.candidates[0].content.parts.map(function (p) { return p.text || ''; }).join('');
      } else if (d && d.error) {
        ans = '오류가 났어요: ' + (d.error.message || 'API 키를 확인해 주세요.');
      } else {
        ans = '답변을 가져오지 못했어요. 다시 시도해 주세요.';
      }
      AI_HIST[AI_HIST.length - 1] = { role: 'bot', text: ans };
      paintAiMsgs();
    })
    .catch(function (err) {
      if (timer) clearTimeout(timer);
      if (sendBtn) sendBtn.disabled = false;
      var timedOut = err && (err.name === 'AbortError' || err.code === 20);
      AI_HIST[AI_HIST.length - 1] = { role: 'bot', text: timedOut
        ? '응답이 너무 오래 걸려 중단했어요. 다시 시도해 주세요.'
        : '네트워크 오류: ' + String(err) };
      paintAiMsgs();
    });
}

/* ================= A + 2 동시 키로 AI 튜터 열기/닫기 (토글) =================
 * 빈칸 입력창·AI 질문 입력창에 포커스가 있어도 동작해요.
 * 입력창 안에서는 A를 누른 채 2를 누르는 동시 입력(chord)만 받아서,
 * 답을 적다가 ㅁ 다음에 2를 치는 경우와 헷갈리지 않게 해요.
 * 입력창 밖에서는 A 다음 2 연속 입력도 받아요. */
var _ka2 = { a: 0, n2: 0, downA: false, down2: false };
function _ka2IsA(ev) { return ev.code === 'KeyA' || String(ev.key || '').toLowerCase() === 'a' || ev.key === 'ㅁ'; }
function _ka2Is2(ev) { return ev.code === 'Digit2' || ev.code === 'Numpad2' || ev.key === '2' || ev.key === '@'; }
function _ka2Toggle(ev) {
  ev.preventDefault();
  if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
  if (ev.stopPropagation) ev.stopPropagation();
  _ka2.a = 0; _ka2.n2 = 0;
  /* 먼저 눌린 A(ㅁ)/2가 입력창에 찍혔으면 지워요 */
  var t = ev.target;
  if (t && t.tagName && t.tagName.toLowerCase() === 'input' && typeof t.value === 'string') {
    var pos = (typeof t.selectionStart === 'number') ? t.selectionStart : t.value.length;
    if (pos > 0 && /[aAㅁ2]/.test(t.value.charAt(pos - 1))) {
      t.value = t.value.slice(0, pos - 1) + t.value.slice(pos);
      try { t.setSelectionRange(pos - 1, pos - 1); } catch (e) {}
    }
    if (t.blur) { try { t.blur(); } catch (e) {} }
  }
  if (document.getElementById('ai-sheet-bg')) {
    closeAiTutor();
    if (UI.screen === 'tipQuiz') setTimeout(tqFocusInput, 30);
    return;
  }
  var curW = null;
  if (UI.screen === 'tipQuiz' && TIPQ && TIPQ.cur) {
    var en = tqEntry(TIPQ.cur);
    curW = { w: TIPQ.cur.w, pos: en.pos || TIPQ.cur.pos, mean: en.mean || TIPQ.cur.x, assoc: en.assoc || TIPQ.cur.raw };
  } else if (typeof assocAnyEntry === 'function') {
    var en2 = assocAnyEntry();
    if (en2) curW = { w: en2.w, pos: en2.pos || '', mean: en2.mean || '', assoc: en2.assoc || en2.tip || '' };
  }
  openAiTutor(curW);
}
document.addEventListener('keydown', function (ev) {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  var isA = _ka2IsA(ev), is2 = _ka2Is2(ev);
  if (!isA && !is2) return;
  var tag = ((ev.target && ev.target.tagName) || '').toLowerCase();
  var typing = tag === 'input' || tag === 'textarea' || (ev.target && ev.target.isContentEditable);
  if (ev.repeat) {
    if (isA) _ka2.downA = true;
    if (is2) _ka2.down2 = true;
    return;
  }
  var now = Date.now();
  if (isA) {
    var chordA = _ka2.down2;
    _ka2.downA = true; _ka2.a = now;
    if (chordA) { _ka2Toggle(ev); return; }
  }
  if (is2) {
    var chord2 = _ka2.downA;
    _ka2.down2 = true; _ka2.n2 = now;
    if (chord2) { _ka2Toggle(ev); return; }
  }
  if (!typing && _ka2.a && _ka2.n2 && Math.abs(_ka2.a - _ka2.n2) <= 500) _ka2Toggle(ev);
}, true);
document.addEventListener('keyup', function (ev) {
  if (_ka2IsA(ev)) _ka2.downA = false;
  if (_ka2Is2(ev)) _ka2.down2 = false;
}, true);
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('blur', function () { _ka2.downA = false; _ka2.down2 = false; });
}


/* ===== 편입 문법 마스터 (단어장 내부 SPA 통합) ===== */
var GR_THEMES = [{"id":"t1","title":"1. 주어-동사 수일치","badge":"출제 0순위","summary":"긴 수식어구(전치사구·관계사절·분사구)를 괄호로 묶어 진짜 주어를 찾으면 90%가 풀린다. of 뒤 명사, 상관접속사, 유도부사 세 가지가 반복 출제된다.","rules":[{"h":"of 뒤 명사가 진짜 주어 (부분·수량 표현)","b":"most / half / some / all / none / 분수·퍼센트 + of + 명사 → of 뒤 명사에 수일치. equipment, furniture, information, luggage, advice, evidence 같은 불가산명사는 무조건 단수.","ex":"Most of the equipment in the new laboratory is imported from Germany.","tr":"해석: 새 실험실 장비의 대부분은 독일에서 수입된다. 함정: Most에 끌려 are를 고르면 오답 — of 뒤 equipment가 불가산이라 is."},{"h":"the number of(단수) vs a number of(복수)","b":"the number of + 복수명사 = ~의 수 → 단수동사. a number of + 복수명사 = 많은 ~ → 복수동사. 뒤에 관계사절이 끼어들어도 주어는 바뀌지 않는다.","ex":"The number of applicants who failed the interview was surprisingly small.","tr":"해석: 면접에서 떨어진 지원자의 수는 놀랄 만큼 적었다. 함정: 바로 앞이 applicants라 were로 쓰기 쉽다 — 주어는 The number."},{"h":"each·every·either·neither + of 복수명사 = 단수","b":"each / every / either / neither / one of + 복수명사, 그리고 -one·-body·-thing, 동명사(V-ing), to부정사, that절이 주어면 전부 단수 취급. 'many a + 단수명사'도 단수.","ex":"Each of the three proposals has its own merits and drawbacks.","tr":"해석: 세 제안은 각각 나름의 장단점이 있다. 함정: three proposals에 끌리지 말 것 — 주어는 Each."},{"h":"상관접속사는 뒤(B)에, as well as는 앞(A)에 일치","b":"not A but B / either A or B / neither A nor B / not only A but also B → 동사는 B에 일치. 반대로 A as well as B, A together with B, A along with B는 동반 표현이라 동사는 A에 일치.","ex":"Not only the professor but also the students were asked to submit their essays online.","tr":"해석: 교수뿐 아니라 학생들도 에세이를 온라인으로 내라는 요청을 받았다. 함정: as well as가 나오면 규칙이 반대 — The professor, as well as the students, was ..."},{"h":"There / Here 도치 — 동사 뒤 주어에 일치","b":"There / Here + 동사 + 주어 어순이므로 동사 뒤의 진짜 주어를 찾아 수일치. There is + 단수·불가산. There is a pen and two notebooks처럼 가까운 첫 주어에 끌리는 형태도 시험에 나온다.","ex":"There exist several theories that explain the sudden collapse of the civilization.","tr":"해석: 그 문명의 갑작스러운 붕괴를 설명하는 이론이 여러 개 있다. 함정: 주어는 theories(복수) — exists가 아니다."},{"h":"수식어구를 걷어 내고 주어 찾기","b":"주어와 동사 사이에 전치사구·관계사절·분사구가 길게 끼어들면 괄호로 묶어 없앤 뒤 주어와 동사를 붙여 읽는다. 주절 동사와 종속절 동사를 구별하는 것이 핵심.","ex":"The list of items that were damaged during shipping was sent to the insurer.","tr":"해석: 배송 중 파손된 품목 목록이 보험사로 보내졌다. 함정: that절 동사 were는 items, 주절 동사는 The list → was."}]},{"id":"t2","title":"2. 능동·수동태 & 자동사/타동사","badge":"단골 함정","summary":"수동태(be+p.p.)가 불가능한 자동사와, 전치사를 붙이면 틀리는 타동사(혼동 타동사)가 편입 어법 최빈출. 감정 분사 -ing/-ed와 사역동사 수동태의 to 부활도 함께 나온다.","rules":[{"h":"수동태가 안 되는 완전자동사","b":"occur, happen, take place, appear, emerge, rise, remain, consist of, belong to, result from/in, break out, disappear → be + p.p. 절대 불가. 수동 의미가 필요하면 능동형을 그대로 쓴다.","ex":"The accident occurred shortly after midnight on a quiet road.","tr":"해석: 그 사고는 한적한 도로에서 자정 직후에 일어났다. 함정: was occurred / was happened는 대표 오답. take place도 같은 계열."},{"h":"전치사를 붙이면 틀리는 타동사","b":"discuss, mention, resemble, marry, enter, approach, reach, attend, inhabit, lack, contact, comprise + 목적어 (전치사 X). discuss about, resemble with, mention about은 편입 단골 오답.","ex":"The panel discussed the impact of automation on employment for two hours.","tr":"해석: 패널은 자동화가 고용에 미치는 영향을 두 시간 동안 논의했다. 함정: discuss about / mention about / marry with / attend at은 모두 비문."},{"h":"감정 분사 — 사물은 -ing, 사람은 -ed","b":"interest, surprise, disappoint, satisfy, bore, fascinate, embarrass, confuse, tire, alarm: 감정을 일으키는 대상(사물·상황)이 주어면 현재분사, 감정을 느끼는 사람이 주어면 과거분사.","ex":"The audience was bored by the long, repetitive introduction.","tr":"해석: 관객은 길고 반복적인 도입부에 지루해했다. 함정: 주어가 The audience(사람)라 bored. The introduction was boring이면 반대."},{"h":"사역·지각동사 수동태에서는 to가 살아난다","b":"make / see / hear / watch + 목적어 + 동사원형 → 수동태에서는 be made to V, be seen to V(또는 V-ing), be heard to V처럼 to가 살아난다. 단 let·have는 이 수동태가 되지 않는다(be let to V·be had to V 불가) — let은 be allowed to V로 바꿔 쓴다. help는 능동·수동 모두 to를 쓸 수 있다.","ex":"The interns were made to work overtime without any prior notice.","tr":"해석: 인턴들은 사전 통지도 없이 야근을 하도록 강요받았다. 함정: be made work는 오답 — 수동태에서 to가 반드시 부활."},{"h":"수동태 뒤 전치사 — by / with / at / in","b":"행위자는 by, 도구·재료는 with, 감정의 원인은 at(be surprised at, be alarmed at), 상태의 지속은 with(be covered with, be filled with). be interested in, be engaged in, be involved in도 세트로 외운다.","ex":"The old stone bridge is now covered with thick layers of ivy.","tr":"해석: 그 오래된 돌다리는 지금 두꺼운 담쟁이로 뒤덮여 있다. 함정: by를 쓰면 '담쟁이에 의해 덮인다'는 행위자 해석이 되어 어색 — 상태는 with."},{"h":"능동형 수동 의미 (중간태)","b":"sell / wash / read / cut / open / translate + well·easily·smoothly 같은 부사 → '잘 팔리다·잘 씻기다'처럼 수동 의미를 능동형으로 표현. 이때 주어는 사물.","ex":"This fabric washes well in cold water and never shrinks.","tr":"해석: 이 천은 찬물에서 잘 씻기고 절대 줄지 않는다. 함정: is washed well로 쓰면 '누군가 씻어 준다'는 뜻이 되어 부자연스럽다."}]},{"id":"t3","title":"3. 시제 & 가정법","badge":"건국·중앙 빈출","summary":"시간·조건 부사절의 현재시제 대용, 과거완료의 선후 관계, 가정법 세 가지(과거·과거완료·혼합), If 생략 도치가 한 묶음으로 출제된다.","rules":[{"h":"시간·조건 부사절은 현재시제로 미래를 대신","b":"when, before, after, until, till, as soon as, once, if, unless, in case, by the time 뒤에서는 will 대신 현재(완료)시제. 단, 명사절·형용사절의 when/if에는 will 가능.","ex":"I will call you as soon as the results are announced.","tr":"해석: 결과가 발표되는 대로 전화할게. 함정: will be announced는 오답. 'I don't know when he will come'은 명사절이라 will 가능."},{"h":"과거 시점이 있으면 현재완료 대신 과거","b":"yesterday, last year, in 1990, when she was a student처럼 과거의 특정 시점을 가리키는 표현과 함께는 현재완료를 쓰지 않고 과거시제를 쓴다.","ex":"She visited Rome three times when she was a college student.","tr":"해석: 그녀는 대학생 때 로마를 세 번 방문했다. 함정: has visited는 '지금까지'라는 뜻이라 when절(과거)과 충돌."},{"h":"대과거 — By the time / before + 과거","b":"By the time + 과거동사, 주절은 had p.p. Before + 과거, 주절도 had p.p. 두 사건의 선후를 드러내는 장치이므로 시제를 바꾸면 의미가 뒤집힌다.","ex":"By the time the guests arrived, the ceremony had already begun.","tr":"해석: 손님이 도착했을 때 이미 예식은 시작되어 있었다. 함정: already began은 선후 관계가 흐려져 오답."},{"h":"가정법 과거 / 과거완료 / 혼합","b":"현재 사실 반대: If S 과거동사, S would V. 과거 사실 반대: If S had p.p., S would have p.p. 혼합: 과거 원인 + 현재 결과면 주절에 would V(now).","ex":"If I had taken your advice then, I would be much happier now.","tr":"해석: 그때 네 조언을 들었더라면 지금 훨씬 행복할 텐데. 함정: 뒤에 now가 있으면 would have been이 아니라 would be."},{"h":"If 생략 도치 (Were / Had / Should)","b":"If가 생략되면 Were S ~, Had S p.p. ~, Should S V ~로 도치. Did S ~는 불가. Were it not for = But for(현재), Had it not been for = But for(과거).","ex":"Had it not been for your timely help, we would have lost the contract.","tr":"해석: 네 때맞춘 도움이 없었더라면 우리는 계약을 놓쳤을 것이다. 함정: 'If had it been for'는 이중 오류 — If를 살리려면 If it had not been for."},{"h":"I wish / as if / It is (high) time","b":"I wish + 과거(현재 반대) / had p.p.(과거 반대). as if + 과거·had p.p. It is (high) time (that) S + 과거동사. would rather + 과거도 같은 계열.","ex":"I wish I had listened to your advice back then.","tr":"해석: 그때 네 조언을 들었더라면 좋았을 텐데. 함정: listened는 현재 반대, had listened는 과거 반대 — back then이 있으니 과거완료."}]},{"id":"t4","title":"4. 조동사 & 당위성","badge":"빈출 정밀","summary":"조동사 + have p.p.의 추측·후회, must not과 need not의 구별, 제안·요구 동사 뒤 that절의 (should) 동사원형이 세트로 나온다.","rules":[{"h":"조동사 + have p.p. (과거 추측·후회)","b":"must have p.p.(~였음에 틀림없다) / may·might have p.p.(~였을지도) / can't have p.p.(~였을 리 없다) / should have p.p.(~했어야 했는데) / needn't have p.p.(할 필요 없었는데 했다).","ex":"He must have missed the train; he is never this late.","tr":"해석: 그는 기차를 놓쳤음에 틀림없다. 이렇게 늦는 법이 없으니까. 함정: can't have missed는 '놓쳤을 리 없다'라 뒤 문장과 모순."},{"h":"must not(금지) vs need not(불필요)","b":"must not = ~하면 안 된다(금지), need not = don't have to = ~할 필요 없다(불필요). 보기에서 이 둘을 바꿔 놓는 것이 단골이므로 문맥의 '금지'인지 '불필요'인지 먼저 판정한다.","ex":"You needn't bring a calculator; the exam room provides one.","tr":"해석: 계산기는 가져올 필요 없어요. 시험장에서 제공하니까. 함정: mustn't는 '가져오면 안 된다'는 금지라 문맥과 어긋난다."},{"h":"당위성 that절 — (should) 동사원형","b":"suggest, propose, recommend, insist, demand, require, request, order, urge, ask + that + S + (should) 동사원형. 명령·제안·요구의 뜻이면 주절 시제와 상관없이 원형.","ex":"The board recommended that the policy be revised before the next quarter.","tr":"해석: 이사회는 다음 분기 전에 정책을 개정하라고 권고했다. 함정: is revised는 오답. 단, insist가 '사실을 주장하다'면 시제 일치 — He insisted that he had seen it."},{"h":"추측의 강도 — must / may / can't","b":"확신: must(긍정) · can't(부정). 가능성: may / might / could. must의 부정 추측은 must not이 아니라 can't를 쓴다.","ex":"The lights are off, so she can't be at home right now.","tr":"해석: 불이 꺼져 있으니 그녀가 지금 집에 있을 리 없다. 함정: must not be at home은 '집에 있으면 안 된다'는 금지로 읽힌다."},{"h":"used to / would / be used to","b":"used to V = 과거의 상태·습관(지금은 아님). would V = 과거의 반복 습관만(상태동사 불가). be used to V-ing = ~에 익숙하다. be used to V = ~에 사용되다.","ex":"My grandfather would tell us the same war stories every winter night.","tr":"해석: 할아버지는 겨울밤마다 같은 전쟁 이야기를 들려주시곤 했다. 함정: was used to telling은 '익숙했다'는 뜻이라 어긋난다."}]},{"id":"t5","title":"5. to부정사 & 동명사","badge":"핵심 문법","summary":"동사의 목적어가 동명사인지 to부정사인지가 1차 관문. 전치사 to + V-ing, 지각·사역동사의 원형 보어, 수동·완료 부정사까지 이어진다.","rules":[{"h":"동명사만 취하는 동사","b":"enjoy, finish, mind, avoid, deny, admit, consider, postpone, suggest, quit, give up, put off, look forward to, be worth + V-ing. 전치사 뒤는 언제나 동명사.","ex":"The company postponed launching the new product until spring.","tr":"해석: 회사는 신제품 출시를 봄까지 미뤘다. 함정: postpone to launch는 오답 — postpone은 동명사만 취한다."},{"h":"to부정사만 취하는 동사","b":"decide, hope, plan, promise, refuse, fail, manage, afford, agree, tend, seem, appear, pretend, expect + to V. 이들은 동명사를 목적어로 쓰지 않는다.","ex":"She managed to finish the report ten minutes before the deadline.","tr":"해석: 그녀는 마감 십 분 전에 간신히 보고서를 끝냈다. 함정: managed finishing은 오답 — manage는 to부정사만."},{"h":"의미가 갈리는 동사 (stop / remember / try / regret)","b":"stop to V(하러 멈추다) vs stop V-ing(그만두다) / remember to V(할 일을 기억) vs remember V-ing(한 일을 기억) / try to V(애쓰다) vs try V-ing(시험 삼아 해 보다) / regret to V(유감스럽게 알리다) vs regret V-ing(후회).","ex":"He stopped smoking last year, and his cough disappeared.","tr":"해석: 그는 작년에 담배를 끊었고 기침이 사라졌다. 함정: stopped to smoke는 '담배 피우러 멈췄다'라 뒤 문장과 이어지지 않는다."},{"h":"전치사 to + V-ing","b":"look forward to, object to, be used(accustomed) to, be opposed to, devote / dedicate / commit oneself to, contribute to, when it comes to, in addition to, admit to, prefer A to B + 명사·V-ing.","ex":"We are looking forward to receiving your final confirmation.","tr":"해석: 최종 확인을 기다리고 있겠습니다. 함정: to receive는 오답 — 이 to는 전치사라 뒤에 동명사."},{"h":"목적격보어 — 원형 / to V / V-ing","b":"지각·사역동사(see, hear, watch, feel, make, let, have) + 목적어 + 동사원형. help + (to) V. 지각동사의 수동태에서는 to V 또는 V-ing. find / keep / leave + 목적어 + V-ing.","ex":"I saw him enter the building through the side door.","tr":"해석: 나는 그가 옆문으로 건물에 들어가는 것을 보았다. 함정: to enter는 오답 — 능동 지각동사는 원형. 수동이면 was seen to enter."},{"h":"수동·완료 부정사 (to have p.p. / to be p.p.)","b":"seem / appear / be said·believed·reported·known + to have p.p.(앞선 시점) · to be p.p.(수동) · to have been p.p.(앞선 시점 + 수동). be to V는 예정·의무.","ex":"The manuscript is believed to have been written in the twelfth century.","tr":"해석: 그 사본은 12세기에 쓰인 것으로 여겨진다. 함정: to have written은 능동이라 필사본이 주어일 때 어긋난다 — to have been written."}]},{"id":"t6","title":"6. 분사 & 분사구문","badge":"오답률 1위","summary":"능동이면 V-ing, 수동이면 p.p. 단 하나의 기준으로 정리된다. 다만 분사의 의미상 주어가 주절 주어와 같은지부터 확인해야 한다.","rules":[{"h":"명사를 꾸미는 분사 (능동 V-ing / 수동 p.p.)","b":"현재분사 V-ing = 능동·진행, 과거분사 p.p. = 수동·완료. 명사 뒤에서 수식할 때는 절로 풀어 의미 관계를 확인한다. a developing country / a developed country.","ex":"The window broken in the storm has finally been repaired.","tr":"해석: 폭풍에 깨진 창문이 마침내 수리되었다. 함정: breaking은 '창문이 깨는' 능동이라 불가 — broken."},{"h":"분사구문의 의미상 주어 = 주절 주어","b":"분사구문 맨 앞 V-ing의 행위자는 반드시 주절의 주어. 주절 주어와 수동 관계면 p.p.(Being p.p.)로 시작한다. 주어가 다르면 독립분사구문으로 쓴다.","ex":"Walking along the beach, I found a wallet half buried in the sand.","tr":"해석: 해변을 걷다가 나는 모래에 반쯤 묻힌 지갑을 발견했다. 함정: Walked는 '내가 걸려졌다'가 되어 불가."},{"h":"수동 분사구문 (Being) p.p.","b":"주절 주어가 분사의 행위를 당하는 입장이면 (Being) p.p. Being은 보통 생략한다. 접속사를 남길 때는 While / When / Though + p.p. 형태.","ex":"Written in plain English, the guide is easy for beginners to follow.","tr":"해석: 쉬운 영어로 쓰여 있어서 그 안내서는 초보자가 따라 하기 쉽다. 함정: Writing은 '안내서가 쓴다'가 되어 의미상 주어 불일치."},{"h":"with 분사구문 (동시 상황·상태)","b":"with + 목적어 + V-ing(목적어가 능동으로 하는 중) / p.p.(목적어가 당한 상태) / to V(앞으로 할 일). 형용사·전치사구도 올 수 있다.","ex":"She fell asleep with the television turned on.","tr":"해석: 그녀는 TV를 켜 둔 채 잠들었다. 함정: turning on은 'TV가 켜는' 능동이라 불가."},{"h":"독립분사구문 — 주어가 다를 때","b":"분사의 의미상 주어를 따로 남긴다: Weather permitting, All things considered. Generally speaking·Judging from·Considering·Granting that은 자체 주어가 없는 관용적 분사구/접속 표현이라 독립분사구문과 구분한다.","ex":"Weather permitting, the ceremony will be held in the garden.","tr":"해석: 날씨가 허락한다면 예식은 정원에서 열릴 것이다. 함정: permitted는 '날씨가 허락받는다'가 되어 불가."}]},{"id":"t7","title":"7. 관계사 & 접속사","badge":"출제 0순위","summary":"뒤 절이 완전하면 접속사·관계부사, 불완전하면 관계대명사. what과 that, 콤마 뒤 which, 전치사+관계대명사가 매년 나온다.","rules":[{"h":"what vs that","b":"what = 선행사를 포함한 관계대명사(앞에 명사 없음, 뒤 불완전). that = 접속사(뒤 완전) 또는 관계대명사(앞 선행사 있음, 뒤 불완전).","ex":"What surprised the committee most was his calm explanation.","tr":"해석: 위원회를 가장 놀라게 한 것은 그의 침착한 설명이었다. 함정: That surprised ~는 지시대명사 주어가 되어 '그것이 놀라게 했다'로 의미가 달라진다."},{"h":"계속적 용법 — 콤마 뒤에는 which","b":"콤마 + which는 앞 명사 또는 앞 절 전체를 받는다. 콤마 뒤 that·what은 절대 불가. 앞 절 전체를 받을 때 which는 단수 취급.","ex":"He was late again, which annoyed his manager a great deal.","tr":"해석: 그는 또 지각했고, 그것이 매니저를 몹시 짜증 나게 했다. 함정: ', that'은 비문 — 계속적 용법에는 that을 쓸 수 없다."},{"h":"전치사 + 관계대명사","b":"전치사 + which / whom 뒤에는 완전한 절. 전치사 + that은 불가. in which = where, for which = why로 바꿔 쓸 수 있다.","ex":"The theory about which they argued for years has finally been disproved.","tr":"해석: 그들이 수년간 논쟁한 이론이 마침내 반박되었다. 함정: argue about the theory(목적어 없음) → about which. about that은 불가."},{"h":"관계부사 vs 관계대명사","b":"뒤가 완전하면 관계부사(where, when, why), 불완전하면 관계대명사(which, who, that). the reason why(뒤 완전) / the reason which·that(뒤 불완전).","ex":"The city where he was born has changed beyond recognition.","tr":"해석: 그가 태어난 도시는 알아볼 수 없을 만큼 변했다. 함정: he was born은 완전한 절이라 which가 아니라 where."},{"h":"복합관계사 — whoever / whatever / however","b":"whoever, whatever, whichever = 명사절·양보부사절. however, whenever, wherever = 부사절(뒤 완전). however + 형용사·부사 + S + V 어순을 지킨다.","ex":"However hard he tried, he could not persuade the board.","tr":"해석: 아무리 애써도 그는 이사회를 설득하지 못했다. 함정: Whatever hard는 품사·어순 모두 어긋난다."},{"h":"that만 쓰는 경우 · 관계대명사 생략","b":"선행사가 최상급·서수·all / every / any / no / only / the same일 때 that. 목적격 관계대명사는 생략 가능하지만 주격은 불가. 동격 that(the fact that, the idea that)도 함께 구별한다.","ex":"This is the best solution that we have come up with so far.","tr":"해석: 이것이 지금까지 우리가 내놓은 최선의 해결책이다. 함정: 최상급 뒤에는 that을 정답으로 두는 문제가 많다. what은 선행사가 있어 불가."}]},{"id":"t8","title":"8. 병렬구조 & 비교구문","badge":"실전 빈출","summary":"and·or·than·as 양쪽의 형태를 맞추고, 비교 대상이 실제로 같은 종류인지 확인한다. 라틴어 비교급의 to와 the 비교급 어순이 단골.","rules":[{"h":"and / or / not only의 양쪽은 같은 형태","b":"명사-명사, V-ing-V-ing, to V-to V, 절-절로 형태를 맞춘다. 앞이 명사면 뒤도 명사 — to부정사나 동명사를 섞으면 병렬이 깨진다.","ex":"The job requires patience, creativity, and flexibility.","tr":"해석: 그 일에는 인내심, 창의성, 유연성이 필요하다. 함정: to be flexible이나 being flexible을 섞으면 병렬 오류."},{"h":"비교 대상 일치 — that / those","b":"단수 명사는 that, 복수 명사는 those로 받는다. 소유격은 that of / those of. 비교 대상이 같은 종류인지 반드시 확인한다.","ex":"The wages of factory workers are lower than those of office clerks.","tr":"해석: 공장 노동자의 임금은 사무직의 임금보다 낮다. 함정: that은 단수라 wages(복수)와 맞지 않는다."},{"h":"the 비교급, the 비교급","b":"The + 비교급 + S + V, the + 비교급 + S + V. 비교급이 the 바로 뒤에 와야 한다. more를 붙이는 경우도 the more ~ 어순.","ex":"The more carefully you read the passage, the more likely you are to spot the trap.","tr":"해석: 지문을 꼼꼼히 읽을수록 함정을 찾아낼 가능성이 높아진다. 함정: 'the likely you are'는 비교급이 빠진 형태."},{"h":"라틴어 비교급은 than 대신 to","b":"superior, inferior, senior, junior, prior, preferable, anterior + to. than을 쓰면 오답. senior / junior는 사람 비교에 자주 나온다.","ex":"Her second novel is clearly superior to her first in both plot and style.","tr":"해석: 그녀의 두 번째 소설은 구성과 문체 모두 첫 번째보다 분명히 낫다. 함정: superior than은 편입 최다 오답 중 하나."},{"h":"원급·배수 비교","b":"as + 원급 + as, not so(as) + 원급 + as, 배수 + as + 원급 + as(twice as large as). 배수 + 비교급 + than(three times larger than)도 가능하지만 as와 larger를 섞으면 오류.","ex":"This lecture hall is twice as large as the one on the second floor.","tr":"해석: 이 강당은 2층 강당보다 두 배 크다. 함정: twice larger as는 배수·비교급·as를 섞은 오류."},{"h":"부정 비교·양보 관용 (not so much A as B)","b":"not so much A as B(A라기보다 B), no more than(~에 불과), not more than(~이하), no less than(~만큼이나 많음), cannot ~ too ...(아무리 ~해도 지나치지 않다).","ex":"He is not so much a scholar as a politician.","tr":"해석: 그는 학자라기보다 정치인이다. 함정: as를 than으로 바꾸면 비교 구조가 깨져 의미가 통하지 않는다."}]},{"id":"t9","title":"9. 도치 · 강조 · 특수구문","badge":"고득점 포인트","summary":"부정어·Only 부사구가 문두에 오면 의문문 어순. No sooner ~ than, It is ~ that 강조, 장소부사구 도치까지 묶어서 나온다.","rules":[{"h":"부정어·준부정어 문두 도치","b":"Never, Rarely, Seldom, Hardly, Scarcely, Little, Nowhere, Not only + 조동사/be동사 + 주어. 일반동사면 do / does / did를 앞세운다.","ex":"Seldom have I seen such dedication in a junior employee.","tr":"해석: 신입 직원에게서 이런 헌신을 본 적이 거의 없다. 함정: I have seen은 도치 누락."},{"h":"Only + 부사(구·절) 문두 도치","b":"Only after / before / when / if / once + 부사절이 문두에 오면 주절에서 도치. 단, Only + 주어는 도치하지 않는다(Only he knew the answer.).","ex":"Only after the meeting did she learn the truth.","tr":"해석: 회의가 끝난 뒤에야 그녀는 진실을 알았다. 함정: she learned는 주절 도치 누락. Only he knew는 도치 없는 형태가 맞다."},{"h":"No sooner ~ than / Hardly ~ when","b":"No sooner had S p.p. than S 과거동사. Hardly(Scarcely) had S p.p. when(before) S 과거동사. than과 when의 짝을 바꿔 놓는 것이 단골 함정.","ex":"No sooner had the bell rung than the students rushed out.","tr":"해석: 종이 울리자마자 학생들이 뛰어나갔다. 함정: when은 No sooner와 짝이 아니다 — Hardly와 짝."},{"h":"It is ~ that 강조 / 가주어 it","b":"강조구문은 It is와 that을 빼도 나머지 문장이 성립. not until ~ that(그때서야)도 같은 틀. 가주어 it은 뒤의 to부정사·that절이 진주어.","ex":"It was not until midnight that he finally finished the report.","tr":"해석: 자정이 되어서야 그는 마침내 보고서를 끝냈다. 함정: when을 쓰면 강조구문이 아니라 시간 부사절이 되어 어색하다."},{"h":"장소부사구·보어 도치","b":"장소 부사구가 문두에 오면 주어-동사가 도치(At the top of the hill stands ~). 보어 강조도 도치(Such was his fame that ~). There / Here 유도부사도 같은 계열.","ex":"At the foot of the mountain lies a small fishing village.","tr":"해석: 산기슭에 작은 어촌이 있다. 함정: 주어는 a small fishing village(단수)라 lie가 아니라 lies."}]},{"id":"t10","title":"10. 전치사 & 접속부사","badge":"전치사 1순위","summary":"뒤에 명사가 오면 전치사, 절이 오면 접속사. however·therefore 같은 접속부사는 두 절을 스스로 잇지 못한다는 점이 핵심.","rules":[{"h":"전치사 vs 접속사 — 뒤에 명사냐 절이냐","b":"because of / due to / owing to / on account of / despite / in spite of / during + 명사. because / although / though / while / whereas / since + 절. despite of는 비문.","ex":"Because of the heavy snow, all morning flights were canceled.","tr":"해석: 폭설 때문에 오전 항공편이 모두 결항되었다. 함정: Because 뒤에 명사만 오면 비문 — Because the snow was heavy라야 한다."},{"h":"접속부사는 접속사가 아니다","b":"however, therefore, thus, moreover, furthermore, nevertheless, otherwise, meanwhile은 부사라서 두 절을 스스로 잇지 못한다. 세미콜론·마침표 뒤에서 접속부사로 쓰고, 접속사 자리에는 although / but / so를 쓴다.","ex":"The plan seemed risky; nevertheless, the board approved it.","tr":"해석: 그 계획은 위험해 보였다. 그럼에도 이사회는 승인했다. 함정: comma + however만으로 두 절을 잇는 형태는 편입 어법에서 오답."},{"h":"시간·장소 전치사의 기본값","b":"at + 시점·좁은 장소, on + 요일·날짜·표면, in + 월·연도·넓은 공간. for + 기간(숫자), during + 특정 시기, since + 시작점, within + 기간 내.","ex":"He has worked at this firm for five years.","tr":"해석: 그는 이 회사에서 5년째 일하고 있다. 함정: during five years는 부자연스럽다 — 기간의 길이는 for."},{"h":"전치사 관용구 — 통째로 외우기","b":"on behalf of(~을 대신하여), in terms of(~의 관점에서), by means of(~을 통해), in light of(~을 고려하여), regardless of(~과 관계없이), at the expense of(~을 희생하여), in favor of(~에 찬성하여), on the verge of(~하기 직전).","ex":"She accepted the award on behalf of the entire research team.","tr":"해석: 그녀는 연구팀 전체를 대신해 상을 받았다. 함정: in behalf of는 '~의 이익을 위해'라는 별개 표현이라 '대신하여' 뜻에는 on behalf of가 맞다. on place of는 오답."},{"h":"동사·형용사에 딸린 전치사는 짝으로 외운다","b":"comply with, conform to, refrain from, deprive A of B, attribute A to B, accuse A of B, compensate for, stem from, be prone to, be immune to, be indifferent to, be compatible with — 뜻이 아니라 짝으로 기억해야 보기에서 흔들리지 않는다.","ex":"All staff members must comply with the new safety guidelines.","tr":"해석: 모든 직원은 새 안전 지침을 준수해야 한다. 함정: comply to는 오답 — conform·adhere가 to, comply는 with."}]},{"id":"t11","title":"11. 대명사 & 한정사","badge":"헷갈림 주의","summary":"재귀대명사, that/those로 받는 비교, another/other/others, few/little의 가산성, 인칭대명사의 격 — 다섯 가지가 반복된다.","rules":[{"h":"재귀대명사 — 주어와 목적어가 같을 때","b":"pride oneself on, devote oneself to, avail oneself of, absent oneself from, by oneself(혼자), in itself(그 자체로). 주어와 목적어가 다르면 목적격을 쓴다.","ex":"The manager prides himself on the loyalty of his team.","tr":"해석: 그 매니저는 자기 팀의 충성심을 자랑스러워한다. 함정: prides him은 주어와 목적어가 같아 비문."},{"h":"that / those로 받는 지시대명사","b":"앞에 나온 명사를 반복하지 않고 that(단수)·those(복수)로 받는다. it / they는 같은 대상, that / those는 같은 종류(다른 대상)를 가리킨다.","ex":"The climate of this region is milder than that of the neighboring province.","tr":"해석: 이 지역의 기후는 이웃 지역의 기후보다 온화하다. 함정: it은 같은 기후를 가리켜 비교가 성립하지 않는다."},{"h":"another / other / the other / others","b":"another = 하나 더(불특정), other + 복수명사 = 다른 ~들, the other = 둘 중 나머지, the others = 나머지 전부, others = 다른 것들(불특정).","ex":"Some students prefer online lectures; others favor face-to-face classes.","tr":"해석: 어떤 학생들은 온라인 강의를, 다른 학생들은 대면 수업을 선호한다. 함정: other는 형용사라 단독으로 주어가 될 수 없다 — others."},{"h":"수량 한정사 — few / a few / little / a little","b":"few·a few + 셀 수 있는 복수명사, little·a little + 불가산명사. a가 붙으면 '조금 있다'(긍정), 없으면 '거의 없다'(부정). only a few, quite a little도 세트.","ex":"There is little hope that the missing climbers will be found alive.","tr":"해석: 실종된 등반가들이 생존해 발견될 희망은 거의 없다. 함정: few는 복수명사용 — hope는 불가산이라 little."},{"h":"인칭대명사의 격 — 전치사·동사 뒤는 목적격","b":"전치사 뒤, 타동사 뒤는 목적격(me, him, them). Both of them, between you and me, Let us. 주격은 동사의 주어 자리에만 온다.","ex":"Both of them were invited, but neither of them showed up.","tr":"해석: 둘 다 초대받았지만 둘 다 나타나지 않았다. 함정: Both of they는 격 오류."}]},{"id":"t12","title":"12. 형용사 · 부사 · 어순","badge":"어순 감각","summary":"2형식 동사 뒤는 형용사, -ly가 붙으면 뜻이 달라지는 부사, so/such와 enough의 자리, 형용사 나열 순서까지 한 테마로 정리한다.","rules":[{"h":"2형식·감각동사 뒤는 형용사","b":"look, sound, smell, taste, feel, seem, appear, remain, become, stay, grow + 형용사 보어. 부사를 쓰면 동작을 꾸미는 뜻이 되어 어색해진다.","ex":"The soup tastes delicious even without any salt.","tr":"해석: 그 수프는 소금 없이도 맛있다. 함정: tastes deliciously는 '맛보는 방식이 훌륭하다'가 되어 어색."},{"h":"-ly가 붙으면 뜻이 달라지는 부사","b":"hard(열심히) / hardly(거의 ~않다), late(늦게) / lately(최근에), near(가까이) / nearly(거의), high(높이) / highly(매우), close(가까이) / closely(면밀히).","ex":"She works hard every day but hardly ever complains.","tr":"해석: 그녀는 매일 열심히 일하지만 좀처럼 불평하지 않는다. 함정: hardly를 '열심히'로 읽으면 의미가 정반대가 된다."},{"h":"so vs such 어순","b":"so + 형용사·부사 + a(n) + 명사 / such + a(n) + 형용사 + 명사. so many·so much + 명사, such + 복수·불가산명사(such careful plans).","ex":"It was such a moving speech that half the audience wept.","tr":"해석: 너무나 감동적인 연설이라 관객 절반이 울었다. 함정: so a moving speech는 어순 오류 — so moving a speech라야 한다."},{"h":"enough / too / very의 자리","b":"enough는 형용사·부사 뒤(strong enough), 명사 앞(enough money). too + 형용사 + to V, too ~ for A to V. very는 형용사·부사만 수식한다.","ex":"The evidence was not strong enough to convict the defendant.","tr":"해석: 그 증거는 피고에게 유죄를 선고하기에 충분히 강하지 않았다. 함정: enough strong은 어순 오류."},{"h":"형용사 어순 — 의견 → 크기 → 나이 → 색 → 재료","b":"의견(nice) → 크기(big) → 모양 → 나이(old) → 색(red) → 출처 → 재료(wooden) → 명사 순. 편입에서는 두세 개만 섞어 어순을 묻는다.","ex":"They live in a lovely little old brick house near the river.","tr":"해석: 그들은 강 근처의 사랑스럽고 작고 오래된 벽돌집에 산다. 함정: old lovely little brick 순서는 어순 오류."}]}];
var GR_QUIZ = [{"q":"The number of students enrolling in online courses (has / have) increased dramatically.","opts":["has","have"],"ans":0,"tag":"수일치","exp":"the number of + 복수명사(~의 수)는 단수 취급하므로 단수동사 has가 정답! (a number of는 복수)"},{"q":"Not only the manager but also his assistants (was / were) surprised by the announcement.","opts":["was","were"],"ans":1,"tag":"수일치","exp":"not only A but also B 구문에서는 동사를 B(his assistants, 복수)에 일치시킵니다."},{"q":"The professor, as well as her graduate students, (is / are) attending the conference.","opts":["is","are"],"ans":0,"tag":"수일치","exp":"A as well as B 구문에서는 동사를 앞의 주어 A(The professor, 단수)에 일치시킵니다."},{"q":"Three-fourths of the earth's surface (is / are) covered with water.","opts":["is","are"],"ans":0,"tag":"수일치","exp":"부분/분수 + of + 명사 구문은 of 뒤 명사(surface, 단수)에 수일치합니다."},{"q":"Each of the applicants (was / were) required to submit two letters of recommendation.","opts":["was","were"],"ans":0,"tag":"수일치","exp":"Each of + 복수명사라도 주어는 단수인 Each이므로 단수동사 was가 옵니다."},{"q":"A serious traffic accident (was occurred / occurred) at the intersection last night.","opts":["was occurred","occurred"],"ans":1,"tag":"자동사 수동불가","exp":"occur, happen, take place, appear 등은 대표적인 완전자동사로 수동태(be+p.p.)가 절대 불가능합니다."},{"q":"The committee will discuss (about the budget / the budget) at tomorrow's meeting.","opts":["about the budget","the budget"],"ans":1,"tag":"혼동 타동사","exp":"discuss는 전치사 없이 바로 목적어를 취하는 타동사입니다 (discuss about X)."},{"q":"Her daughter closely resembles (with her / her) in both appearance and temperament.","opts":["with her","her"],"ans":1,"tag":"혼동 타동사","exp":"resemble은 '~을 닮다'라는 타동사이므로 전치사 with 없이 바로 목적어를 씁니다."},{"q":"The new policy consists (of / is consisted of) three major guidelines.","opts":["of","is consisted of"],"ans":0,"tag":"자동사 수동불가","exp":"consist of(~로 구성되다)는 자동사구이므로 수동태로 쓸 수 없습니다."},{"q":"I am looking forward to (hear / hearing) from you as soon as possible.","opts":["hear","hearing"],"ans":1,"tag":"전치사 to + V-ing","exp":"look forward to의 to는 전치사이므로 뒤에 동명사(hearing)나 명사가 와야 합니다."},{"q":"She devoted her entire career to (improve / improving) public healthcare.","opts":["improve","improving"],"ans":1,"tag":"전치사 to + V-ing","exp":"devote A to B의 to는 전치사이므로 뒤에 동명사 improving이 옵니다."},{"q":"We must object to (change / changing) the schedule without prior notice.","opts":["change","changing"],"ans":1,"tag":"전치사 to + V-ing","exp":"object to(~에 반대하다)의 to 역시 전치사이므로 동명사 changing이 옵니다."},{"q":"The doctor insisted that the patient (take / takes) the medicine immediately.","opts":["take","takes"],"ans":0,"tag":"당위성 should 생략","exp":"insist(주장하다) + that + S + (should) 동사원형: '~해야 한다'는 당위성이므로 원형 take가 정답!"},{"q":"The witness insisted that he (had seen / see) the suspect near the bank.","opts":["had seen","see"],"ans":0,"tag":"단순 사실 주장","exp":"'목격했다'는 과거 사실의 진술(당위성 X)이므로 시제 일치에 따라 had seen이 맞습니다."},{"q":"If I had taken your advice back then, I (would be / would have been) much happier now.","opts":["would be","would have been"],"ans":0,"tag":"혼합 가정법","exp":"과거 사실 반대(had p.p.)이지만 뒤에 현재 시점 'now'가 있으므로 혼합 가정법 주절(would + 동사원형)이 정답!"},{"q":"(Were / If were) I in your position, I would accept the job offer immediately.","opts":["Were","If were"],"ans":0,"tag":"If 생략 도치","exp":"가정법에서 If가 생략되면 Were I ~ 처럼 주어와 동사가 도치됩니다."},{"q":"(Had / Did) he known the truth earlier, he would never have trusted them.","opts":["Had","Did"],"ans":0,"tag":"If 생략 도치","exp":"If he had known에서 If가 생략되면 Had he known으로 도치됩니다."},{"q":"(Written / Writing) in simple language, the manual is easy for beginners to read.","opts":["Written","Writing"],"ans":0,"tag":"분사구문 능동/수동","exp":"주절 주어 'the manual'이 쓰여진(수동) 대상이므로 과거분사 Written이 정답!"},{"q":"He sat on the sofa with his arms (folded / folding) tightly across his chest.","opts":["folded","folding"],"ans":0,"tag":"with 분사구문","exp":"팔(his arms)은 접혀진(수동) 상태이므로 과거분사 folded가 맞습니다."},{"q":"The results of the experiment were far more (disappointed / disappointing) than expected.","opts":["disappointed","disappointing"],"ans":1,"tag":"감정 분사","exp":"주어(The results)가 실망감을 유발하는 사물이므로 현재분사 disappointing이 정답!"},{"q":"This is the exact museum (which / where) the stolen painting was recovered.","opts":["which","where"],"ans":1,"tag":"관계부사 vs 대명사","exp":"뒷문장(the stolen painting was recovered)이 수동태로 완전하므로 관계부사 where가 정답!"},{"q":"She gave me a gift, (which / that) made me feel deeply appreciated.","opts":["which","that"],"ans":0,"tag":"계속적 용법","exp":"콤마(,) 뒤 계속적 용법의 관계대명사로 that은 절대 쓸 수 없고 which만 가능합니다."},{"q":"He couldn't understand (that / what) the speaker was trying to imply.","opts":["that","what"],"ans":1,"tag":"what vs that","exp":"앞에 선행사가 없고 뒤 목적어(imply의 목적어)가 빠져 불완전하므로 선행사 포함 관계사 what이 정답!"},{"q":"The reason why he resigned was (because / that) he wanted to start his own business.","opts":["because","that"],"ans":1,"tag":"보어절 that","exp":"The reason ~ is 다음에는 이유를 나타내는 보어절 접속사 that을 씁니다 (is because X)."},{"q":"The population of Tokyo is much larger than (Seoul / that of Seoul).","opts":["Seoul","that of Seoul"],"ans":1,"tag":"비교 대상 일치","exp":"도쿄의 '인구(population, 단수)'와 비교해야 하므로 that of Seoul로 받아야 합니다."},{"q":"The more you practice speaking, (the fluently / the more fluently) you will communicate.","opts":["the fluently","the more fluently"],"ans":1,"tag":"the 비교급","exp":"the + 비교급 구문이므로 부사 fluently의 비교급 more fluently가 the 바로 뒤에 와야 합니다."},{"q":"This updated software is far superior (than / to) the previous version.","opts":["than","to"],"ans":1,"tag":"라틴어 비교급","exp":"superior, inferior, senior, junior, prior 뒤에는 than이 아닌 전치사 to를 씁니다."},{"q":"Never (I have seen / have I seen) such a breathtaking performance in my life.","opts":["I have seen","have I seen"],"ans":1,"tag":"부정어 문두 도치","exp":"부정어 Never가 문장 맨 앞에 오면 조동사(have)가 주어(I) 앞으로 도치됩니다."},{"q":"No sooner had she arrived at the station (when / than) the train departed.","opts":["when","than"],"ans":1,"tag":"No sooner ~ than","exp":"No sooner ~ than (~하자마자 ...했다) 세트입니다. (Hardly/Scarcely는 when/before와 짝)"},{"q":"Only after reading the report twice (he realized / did he realize) the severity of the issue.","opts":["he realized","did he realize"],"ans":1,"tag":"Only 부사구 도치","exp":"Only + 부사구/부사절이 문두에 오면 주절의 주어-동사가 의문문 어순(did he realize)으로 도치됩니다."},{"q":"(Despite / Although) the heavy rain, the outdoor concert proceeded as scheduled.","opts":["Despite","Although"],"ans":0,"tag":"전치사 vs 접속사","exp":"뒤에 명사구(the heavy rain)만 왔으므로 전치사 Despite가 정답! (Although 뒤에는 주어+동사)"},{"q":"The soup tasted so (delicious / deliciously) that everyone asked for a second bowl.","opts":["delicious","deliciously"],"ans":0,"tag":"감각동사 보어","exp":"taste, look, sound, smell, feel 뒤에는 주격 보어로 형용사(delicious)만 올 수 있습니다."},{"q":"There has been (hard / hardly) any progress in the negotiations since last month.","opts":["hard","hardly"],"ans":1,"tag":"혼동 부사","exp":"any와 함께 쓰여 '거의 ~않다'라는 부정의 뜻을 만드는 부사 hardly가 정답입니다."},{"q":"She is (so / such) a talented pianist that audiences worldwide admire her.","opts":["so","such"],"ans":1,"tag":"so vs such 어순","exp":"such + a(n) + 형용사 + 명사 어순입니다! (so를 쓰려면 so talented a pianist 순서)"},{"q":"He didn't have (money enough / enough money) to afford the tuition fee.","opts":["money enough","enough money"],"ans":1,"tag":"enough 어순","exp":"enough가 명사를 수식할 때는 명사 앞(enough money), 형용사·부사를 수식할 때는 뒤(rich enough)에 옵니다."},{"q":"The building (in which / which) they work was constructed in 1920.","opts":["in which","which"],"ans":0,"tag":"전치사+관계대명사","exp":"work는 자동사이므로 뒷문장(they work)이 완전합니다. 따라서 전치사+관계대명사 in which가 정답!"},{"q":"Avoid (to make / making) the same grammatical errors on the actual exam.","opts":["to make","making"],"ans":1,"tag":"동명사 목적어","exp":"avoid, enjoy, finish, mind, deny, admit 등은 목적어로 동명사(V-ing)만 취합니다."},{"q":"The manager asked the staff to refrain (from using / to use) personal phones during work.","opts":["from using","to use"],"ans":0,"tag":"동사+전치사 짝","exp":"refrain from V-ing (~하는 것을 삼가다/자제하다)는 필수 암기 동사구입니다."},{"q":"It is high time that the government (takes / took) decisive action against pollution.","opts":["takes","took"],"ans":1,"tag":"It is time 가정법","exp":"It is (high) time (that) S + 과거동사: '마땅히 ~해야 할 때이다'라는 가정법 과거 구문!"},{"q":"Neither the students nor the teacher (was / were) aware of the sudden schedule change.","opts":["was","were"],"ans":0,"tag":"상관접속사 수일치","exp":"Neither A nor B에서는 동사를 가까운 B(the teacher, 단수)에 일치시킵니다."},{"q":"I will let you know as soon as the final decision (is / will be) made.","opts":["is","will be"],"ans":0,"tag":"시간 부사절 시제","exp":"as soon as(~하자마자) 시간 부사절에서는 미래 대신 현재시제(is)를 씁니다."},{"q":"The company prides (it / itself) on providing exceptional customer service.","opts":["it","itself"],"ans":1,"tag":"재귀대명사","exp":"주어(The company)와 목적어가 동일하므로 재귀대명사 itself를 써야 합니다 (pride oneself on)."},{"q":"This medicine is known to be effective not only in relieving pain (but also / and) reducing fever.","opts":["but also","and"],"ans":0,"tag":"상관접속사 짝","exp":"not only A but (also) B 짝을 맞춰야 합니다!"},{"q":"The movie was (so / too) boring for me to watch until the very end.","opts":["so","too"],"ans":1,"tag":"too ~ to 구문","exp":"too + 형용사 + for 의미상주어 + to V (~하기에는 너무 ...하다) 구문입니다."},{"q":"Please remind me (calling / to call) the admissions office before 5 p.m.","opts":["calling","to call"],"ans":1,"tag":"remind A to V","exp":"remind A to V (~에게 앞으로 V할 것을 상기시키다) 구문입니다."},{"q":"The problem (discussing / being discussed) at the seminar requires immediate attention.","opts":["discussing","being discussed"],"ans":1,"tag":"명사 수식 분사","exp":"문제(The problem)가 논의되는(진행·수동) 대상이므로 being discussed가 정답!"},{"q":"Little (she knew / did she know) that her research would win the Nobel Prize.","opts":["she knew","did she know"],"ans":1,"tag":"부정어 도치","exp":"준부정어 Little이 문두에 오면 의문문 어순(did she know)으로 도치됩니다."},{"q":"The climate of coastal cities is milder than (those / that) of inland areas.","opts":["those","that"],"ans":1,"tag":"비교 대명사","exp":"단수 명사(The climate)를 대신하므로 단수 지시대명사 that이 정답!"},{"q":"When (asking / asked) about his future plans, he remained silent.","opts":["asking","asked"],"ans":1,"tag":"접속사+분사구문","exp":"주어(he)가 질문을 '받은' 수동 관계이므로 When (he was) asked가 정답!"},{"q":"Whatever happens, we must remain (calm / calmly) and stick to our strategy.","opts":["calm","calmly"],"ans":0,"tag":"2형식 동사 보어","exp":"remain(~한 상태로 남아있다) 뒤에는 형용사 보어(calm)가 옵니다."},{"q":"The number of people who ____ part in the survey was surprisingly high.","opts":["took","takes","taking","has taken"],"ans":0,"tag":"수일치 · the number of","exp":"주어는 The number(단수)라 주절 동사는 was. 관계사 who의 선행사는 people(복수)라 who절 동사는 took. ② takes는 people에 수일치 오류, ③ taking은 동사 자리에 준동사, ④ has taken은 선행사 people(복수)과 수일치가 안 돼 have taken이어야 한다."},{"q":"Neither the CEO nor the employees ____ aware of the merger until last week.","opts":["were","was","is","has been"],"ans":0,"tag":"수일치 · neither A nor B","exp":"neither A nor B는 동사를 가까운 B(the employees, 복수)에 일치 → were. ② was는 A에 끌린 오류, ③ is는 시제·수일치 모두 오류, ④ has been은 단수이면서 until last week(과거)와 충돌."},{"q":"Each of the three candidates ____ required to give a five-minute presentation.","opts":["is","are","were","have been"],"ans":0,"tag":"수일치 · each of","exp":"Each of + 복수명사의 주어는 단수 Each → is. ② are·③ were·④ have been은 모두 three candidates에 끌린 복수 오류."},{"q":"Here ____ the documents you asked me to prepare last week.","opts":["are","is","was","has been"],"ans":0,"tag":"수일치 · Here 도치","exp":"Here + 동사 + 주어 어순이라 동사 뒤 the documents(복수)에 일치 → are. ② is·③ was·④ has been은 모두 복수 주어에 맞지 않는 단수 형태."},{"q":"The quality of the goods ____ significantly since the new manager arrived.","opts":["has improved","have improved","have been improved","improve"],"ans":0,"tag":"수일치 · of 수식","exp":"주어는 The quality(단수)이고 since절이 있어 현재완료 → has improved. ② have improved는 goods에 끌린 수일치 오류, ③은 수일치와 태(수동) 모두 오류, ④ improve는 시제 오류."},{"q":"Half of the students ____ the exam last semester.","opts":["failed","was failed","has failed","failing"],"ans":0,"tag":"수일치 · 분수 of","exp":"half of + 복수명사 → 복수 취급, last semester가 있어 과거시제 failed. ② was failed는 주어가 복수(students)라 수일치 오류이고 이 문맥은 학생이 스스로 낙제한 능동 의미라 failed가 맞다(fail은 타동사로도 쓰여 fail a student처럼 수동이 가능한 경우도 있다), ③ has failed는 단수·현재완료 오류, ④ failing은 동사 자리에 올 수 없다."},{"q":"What she wants most ____ a chance to start over.","opts":["is","are","were","have been"],"ans":0,"tag":"수일치 · what절 주어","exp":"what절이 주어일 때는 단수 취급이 원칙이고 보어도 a chance(단수) → is. ② are·③ were·④ have been은 모두 복수 취급 오류."},{"q":"Bread and butter ____ all he asked for after the long trip.","opts":["was","were","have been","are"],"ans":0,"tag":"수일치 · 하나의 개념","exp":"bread and butter(생계 수단)처럼 두 명사가 한 덩어리의 개념이면 단수 → was. ② were·③ have been·④ are는 복수 취급 오류."},{"q":"The annual meeting will ____ place in the main auditorium tomorrow morning.","opts":["take","be taken","taken","taking"],"ans":0,"tag":"자동사 수동불가","exp":"take place(~열리다)는 자동사구라 수동태 불가 → will take place. ② be taken은 수동 오류, ③ taken은 조동사 뒤 원형이 아님, ④ taking도 조동사 뒤에 올 수 없다."},{"q":"The new regulations ____ all employees regardless of rank or seniority.","opts":["apply to","apply for","are applied to","applies to"],"ans":0,"tag":"동사+전치사","exp":"apply to(~에 적용되다)이고 주어가 복수 regulations라 apply to. ② apply for는 '지원하다'라 의미 오류, ③ are applied to도 문장 자체는 가능하지만 규정의 일반적 적용을 말할 때는 능동형 apply to가 표준이라 정답으로 고르지 않고, ④ applies to는 수일치 오류."},{"q":"The suspect was ____ entering the building at around nine o'clock.","opts":["seen","saw","seeing","see"],"ans":0,"tag":"지각동사 수동태","exp":"be seen V-ing(~하는 것이 목격되다) → was seen entering. ② saw는 be동사 뒤 과거동사, ③ seeing은 진행형이 되어 '목격되고 있는 중'이라는 어색한 뜻, ④ see는 원형이라 be동사와 결합 불가."},{"q":"The junior staff were ____ to work through the holiday season.","opts":["made","make","making","makes"],"ans":0,"tag":"사역동사 수동태","exp":"make의 수동태는 be made to V → were made to work. ② make·③ making·④ makes는 be동사 뒤에 올 수 없는 형태이고, 무엇보다 수동태에서 to가 살아난 점이 핵심."},{"q":"The twin brothers closely ____ each other in appearance and temperament.","opts":["resemble","resemble with","are resembled","resemble to"],"ans":0,"tag":"혼동 타동사","exp":"resemble은 타동사라 전치사 없이 목적어를 취한다 → resemble each other. ② with·④ to는 전치사 오류, ③ are resembled는 resemble이 수동태로 쓰이지 않아 오류."},{"q":"The committee members ____ the budget proposal for more than three hours.","opts":["discussed","discussed about","were discussed","discussing"],"ans":0,"tag":"혼동 타동사","exp":"discuss는 타동사라 about 없이 목적어를 바로 받는다 → discussed the proposal. ② about은 대표 오답, ③은 위원들이 논의'당한' 것이 되어 의미 오류, ④ discussing은 동사 자리에 준동사."},{"q":"The audience was deeply ____ by the closing scene of the documentary.","opts":["moved","moving","move","moves"],"ans":0,"tag":"감정 분사","exp":"감정을 느끼는 주어(The audience, 사람)에는 과거분사 moved. ② moving은 '감동을 주는' 쪽이 주어일 때, ③·④는 be동사 뒤에 올 수 없는 형태."},{"q":"This type of cotton cloth ____ easily and never loses its shape.","opts":["washes","is washed","washing","wash"],"ans":0,"tag":"중간태","exp":"wash + well/easily는 '잘 씻기다'라는 수동 의미의 능동형(중간태) → washes. ② is washed도 가능은 하지만 천 자체의 성질을 나타내는 중간태 washes가 이 문맥의 표준 표현이고, ③ washing은 동사 자리 오류, ④ wash는 단수 주어에 수일치 오류."},{"q":"By the time we finally arrived at the theater, the movie ____.","opts":["had already started","has already started","will already start","is already starting"],"ans":0,"tag":"대과거","exp":"By the time + 과거(arrived) → 주절은 과거완료 had already started. ② 현재완료는 과거 기준 시점과 충돌, ③ 미래는 문맥 오류, ④ 현재진행도 시제 오류."},{"q":"I will lend you the book as soon as I ____ reading it.","opts":["have finished","will finish","finished","am finishing"],"ans":0,"tag":"시간 부사절 현재시제","exp":"as soon as 시간 부사절에서는 미래 대신 현재(완료)시제 → have finished. ② will finish는 부사절 미래 오류, ③ finished는 미래 시점과 어긋나고, ④ 진행형은 '읽는 중'이라는 뜻이라 어색."},{"q":"If it ____ tomorrow, the outdoor ceremony will be moved indoors.","opts":["rains","will rain","rained","has rained"],"ans":0,"tag":"조건 부사절 현재시제","exp":"조건 부사절 if 뒤에서는 미래를 현재시제로 → rains. ② will rain은 대표 오답, ③ rained는 가정법 과거가 되어 주절 will과 충돌, ④ 현재완료는 문맥상 불필요."},{"q":"If she ____ the truth, she would never have lied to us.","opts":["had known","knew","knows","has known"],"ans":0,"tag":"가정법 과거완료","exp":"주절이 would never have lied이므로 과거 사실 반대 → If she had known. ② knew는 가정법 과거라 주절 would have p.p.와 시제 불일치, ③·④는 직설법이라 가정법 주절과 어울리지 않는다."},{"q":"____ I your teacher, I would insist on much stricter rules.","opts":["Were","Was","If","Had"],"ans":0,"tag":"If 생략 도치","exp":"If I were ~에서 If가 생략되면 Were I ~로 도치. ② Was I는 도치 형태가 아니고, ③ If만 남기면 동사가 없어 비문, ④ Had는 뒤에 p.p.가 와야 한다."},{"q":"I wish I ____ more attention to the lecture yesterday.","opts":["had paid","paid","pay","have paid"],"ans":0,"tag":"I wish 가정법","exp":"yesterday가 있어 과거 사실 반대 → I wish I had paid. ② paid는 현재 사실 반대, ③ pay·④ have paid는 가정법 형태가 아니다."},{"q":"It is high time you ____ this habit of putting things off.","opts":["gave up","give up","will give up","have given up"],"ans":0,"tag":"It is time 가정법","exp":"It is (high) time (that) S + 과거동사 → gave up. ② give up은 should가 생략된 형태로만 가능해 이 틀에서는 오답, ③·④는 시제 오류."},{"q":"She ____ in Seoul for ten years when she finally moved to Busan.","opts":["had lived","has lived","lives","was living"],"ans":0,"tag":"대과거","exp":"moved(과거)보다 앞선 10년간의 거주라 과거완료 had lived. ② has lived는 현재까지 이어지는 뜻이라 moved와 충돌, ③ 현재형은 시제 오류, ④ was living도 문법적으로는 가능하지만, 10년 거주가 이동 시점에 끝난 완료된 기간임을 강조하는 이 문장에서는 과거완료 had lived가 최선이다."},{"q":"You ____ have told me about the deadline earlier; I could have helped you.","opts":["should","would","must","need"],"ans":0,"tag":"should have p.p.","exp":"과거에 하지 않은 일에 대한 후회·유감 → should have told. ② would have told는 가정법 주절이라 홀로 쓰일 수 없고, ③ must have told는 '틀림없이 말했다'라 뒤 문장과 모순, ④ need have told는 형태 오류(needn't have told)."},{"q":"The doctor insisted that the patient ____ in bed for at least a week.","opts":["stay","stays","stayed","is staying"],"ans":0,"tag":"당위성 should 생략","exp":"insist가 '요구하다'라 that절에 (should) 동사원형 → stay. ② stays·③ stayed·④ is staying은 모두 당위성 구문에서 원형을 쓰지 않은 오류."},{"q":"The audit committee recommended that the report ____ by Friday.","opts":["be submitted","is submitted","will be submitted","submits"],"ans":0,"tag":"당위성 수동","exp":"recommend + that + S + (should) be p.p. → be submitted. ② is submitted는 원형이 아니고, ③ will be는 당위성 구문에 오는 시제 오류, ④ submits는 태·수일치 모두 오류."},{"q":"You ____ bring your own pencil; the test center provides one for every candidate.","opts":["needn't","mustn't","shouldn't","can't"],"ans":0,"tag":"need not vs must not","exp":"뒤 문장이 '제공하니 가져올 필요 없다'는 뜻이라 needn't. ② mustn't는 금지('가져오면 안 된다'), ③ shouldn't는 '가져오지 않는 게 좋다'로 어긋나고, ④ can't는 능력 부정이라 문맥과 맞지 않는다."},{"q":"He ____ the meeting yesterday; nobody even mentioned it to him.","opts":["can't have attended","must have attended","should have attended","needn't have attended"],"ans":0,"tag":"부정 추측","exp":"아무도 언급하지 않았다 → '참석했을 리 없다'는 강한 부정 추측 can't have attended. ② must have attended는 '틀림없이 참석했다'라 모순, ③ should have attended는 '참석했어야 했다'는 후회, ④ needn't have attended는 '참석할 필요 없었는데 했다'라 사실과 다르다."},{"q":"My father ____ fishing every Sunday when I was a child.","opts":["would go","was used to go","used to going","is used to go"],"ans":0,"tag":"would vs used to","exp":"과거의 반복 습관은 would V → would go. ② was used to go는 형태 오류(be used to V-ing), ③ used to going도 형태 오류, ④ is used to go는 현재형이라 when I was a child와 충돌."},{"q":"You ____ to submit the form in person; an email attachment is perfectly acceptable.","opts":["don't have","haven't","needn't","mustn't"],"ans":0,"tag":"don't have to","exp":"뒤에 to가 있으므로 have to의 부정 → don't have to(~할 필요 없다). ② haven't는 to와 결합해 '가지고 있지 않다'가 되어 의미 오류, ③ needn't는 뒤에 to를 쓰지 않는다, ④ mustn't to도 형태 오류."},{"q":"She avoided ____ eye contact with the interviewer throughout the meeting.","opts":["making","to make","make","made"],"ans":0,"tag":"동명사 목적어","exp":"avoid는 동명사만 목적어로 취한다 → making. ② to make는 대표 오답, ③ make는 동사원형이라 목적어 자리 불가, ④ made도 마찬가지."},{"q":"The company has decided ____ its headquarters to Busan next year.","opts":["to relocate","relocating","relocate","relocated"],"ans":0,"tag":"to부정사 목적어","exp":"decide는 to부정사만 취한다 → to relocate. ② relocating은 오답, ③ relocate는 목적어 자리에 올 수 없고, ④ relocated는 과거분사라 의미가 통하지 않는다."},{"q":"He stopped ____ cigarettes three years ago, and his health has improved since.","opts":["smoking","to smoke","smoke","smoked"],"ans":0,"tag":"stop V-ing","exp":"stop V-ing는 '그만두다' → stopped smoking. ② stopped to smoke는 '담배 피우려고 멈췄다'라 뒤 문장(건강이 좋아졌다)과 이어지지 않는다. ③·④는 목적어 자리 형태 오류."},{"q":"I am looking forward to ____ from you at your earliest convenience.","opts":["hearing","hear","heard","be heard"],"ans":0,"tag":"전치사 to + V-ing","exp":"look forward to의 to는 전치사라 동명사 → hearing. ② hear는 전치사 뒤에 올 수 없고, ③ heard·④ be heard는 형태 오류."},{"q":"The teacher had the students ____ the passage twice before the discussion.","opts":["read","to read","reading","reads"],"ans":0,"tag":"사역동사 원형","exp":"have + 목적어 + 동사원형 → read. ② to read는 사역동사 have에서 오답, ③ reading은 '읽고 있는 상태'라는 뜻이라 어색, ④ reads는 목적격보어 자리에 올 수 없다."},{"q":"The ancient manuscript is believed ____ in the twelfth century.","opts":["to have been written","to write","to be writing","writing"],"ans":0,"tag":"수동 완료 부정사","exp":"필사본이 '쓰인' 대상이고 시점이 앞서므로 to have been written. ② to write는 능동이라 필사본이 주어일 때 불가, ③ to be writing은 진행 능동, ④ writing은 be believed 뒤에 올 수 없다."},{"q":"____ by the sudden noise, the baby burst into tears.","opts":["Disturbed","Disturbing","Disturb","To disturb"],"ans":0,"tag":"분사구문 수동","exp":"주어 the baby가 소음에 '방해받은' 쪽이라 과거분사 Disturbed. ② Disturbing은 '아기가 방해하는' 능동, ③ Disturb는 분사가 아니고, ④ To disturb는 의미가 어긋난다."},{"q":"The marketing manager is responsible for ____ new staff members.","opts":["training","train","to train","trained"],"ans":0,"tag":"전치사 + V-ing","exp":"responsible for의 for는 전치사라 동명사 training. ② train·④ trained는 전치사 뒤에 올 수 없고, ③ to train도 전치사 for 뒤에는 불가."},{"q":"The ____ bridge was closed for repairs for nearly a month.","opts":["damaged","damaging","damage","damages"],"ans":0,"tag":"명사 수식 분사","exp":"다리가 '손상된' 대상이라 과거분사 damaged. ② damaging은 '손상을 입히는' 능동, ③ damage는 동사원형, ④ damages는 명사·동사라 명사 수식 불가."},{"q":"____ the instructions carefully, he assembled the furniture without help.","opts":["Following","Followed","To following","Follow"],"ans":0,"tag":"분사구문 능동","exp":"주어 he가 지시서를 '따르는' 능동이라 Following. ② Followed는 수동, ③ To following은 형태 오류, ④ Follow는 분사가 아니어서 접속사 없이 쓸 수 없다."},{"q":"____ in a hurry, the report contained several careless errors.","opts":["Written","Writing","To write","Write"],"ans":0,"tag":"수동 분사구문","exp":"보고서가 '쓰인' 대상이라 Written. ② Writing은 보고서가 쓰는 주체가 되어 의미상 주어 불일치, ③·④는 분사구문 형태가 아니다."},{"q":"She waited in the lobby with her arms ____ tightly across her chest.","opts":["folded","folding","fold","to fold"],"ans":0,"tag":"with 분사구문","exp":"팔이 '접혀진' 상태라 과거분사 folded. ② folding은 팔이 스스로 접는다는 능동, ③ fold·④ to fold는 상태를 나타내지 못한다."},{"q":"Weather ____, the ceremony will be held in the garden behind the chapel.","opts":["permitting","permitted","permits","to permit"],"ans":0,"tag":"독립분사구문","exp":"날씨가 '허락하는' 능동이라 Weather permitting. ② permitted는 날씨가 허락받는다는 뜻이 되어 불가, ③ permits는 접속사 없이 쓸 수 없고, ④ to permit은 관용 표현이 아니다."},{"q":"The students sat ____ their notes one last time before the exam began.","opts":["reviewing","reviewed","review","to review"],"ans":0,"tag":"V-ing 동시 동작","exp":"sit + V-ing는 '~하면서 앉아 있다'는 동시 동작 → sat reviewing. ② reviewed는 수동, ③ review는 분사가 아니고, ④ sat to review는 '검토하려고 앉았다'는 뜻이라 one last time과 어색하게 결합한다."},{"q":"____ impressed me most during the interview was her quiet confidence.","opts":["What","That","Which","It"],"ans":0,"tag":"what vs that","exp":"선행사가 없고 was 앞 주어절이 필요하며 impressed의 목적어가 빠져 있으므로 What. ② That은 지시대명사라 '그것이 감명을 줬다'로 의미가 달라지고, ③ Which는 선행사가 필요, ④ It을 쓰면 뒤 was와 충돌."},{"q":"He was late for the third time this week, ____ annoyed everyone in the office.","opts":["which","that","what","it"],"ans":0,"tag":"계속적 용법","exp":"콤마 뒤에서 앞 절 전체를 받는 which → , which. ② 콤마 뒤 that은 비문, ③ what은 선행사를 포함해 불가, ④ it은 접속사 없이 두 절을 이을 수 없다."},{"q":"The theory ____ they argued for years has finally been disproved.","opts":["about which","about that","which about","that about"],"ans":0,"tag":"전치사+관계대명사","exp":"argue about the theory → 전치사가 관계사 앞으로 → about which. ② about that은 전치사 뒤에 that이 올 수 없어 불가, ③·④는 어순 오류."},{"q":"This is the small town ____ the famous novelist spent his childhood.","opts":["where","which","that","what"],"ans":0,"tag":"관계부사","exp":"뒤 절(the famous novelist spent his childhood)이 완전하므로 관계부사 where. ② which·③ that은 목적어가 빠져 있어야 쓸 수 있고, ④ what은 선행사가 있어 불가."},{"q":"The company ____ products are sold in over forty countries is based in Seoul.","opts":["whose","which","that","what"],"ans":0,"tag":"소유격 관계대명사","exp":"products 앞에 '그 회사의'라는 소유격이 필요 → whose. ② which·③ that은 products와의 소유 관계를 표현하지 못하고, ④ what은 선행사가 있어 불가."},{"q":"____ hard he tried, he could not persuade the board to change its decision.","opts":["However","Whatever","Whoever","Wherever"],"ans":0,"tag":"복합관계부사","exp":"however + 형용사·부사(hard) + S + V(~아무리 해도) → However. ② Whatever는 명사절·양보절에서 형용사 hard를 받지 못하고, ③ Whoever는 사람 주어, ④ Wherever는 장소라 의미 오류."},{"q":"This is the most convincing explanation ____ we have heard so far.","opts":["that","what","whose","where"],"ans":0,"tag":"최상급 + that","exp":"선행사가 최상급(the most convincing explanation)일 때 관계대명사는 that을 쓴다. ② what은 선행사가 있어 불가, ③ whose는 소유격이라 explanation 뒤에 명사가 와야 하고, ④ where는 장소 선행사에만."},{"q":"The position requires patience, creativity, and ____.","opts":["flexibility","to be flexible","being flexible","flexible"],"ans":0,"tag":"병렬구조","exp":"patience, creativity가 명사이므로 셋째도 명사 flexibility. ② to be flexible·③ being flexible는 형태 불일치, ④ flexible은 형용사라 명사 목록에 섞일 수 없다."},{"q":"Airfare to Jeju is considerably cheaper than ____ to Seoul during the holidays.","opts":["that","those","it","this"],"ans":0,"tag":"비교 대상 일치","exp":"비교 대상은 Airfare(단수)라 that으로 받는다 → than that to Seoul. ② those는 복수라 불가, ③ it은 같은 항공료를 가리켜 비교가 성립하지 않고, ④ this는 지시대명사라 비교 구조에 맞지 않는다."},{"q":"The more you read in English, ____ you will write.","opts":["the better","the best","better","the good"],"ans":0,"tag":"the 비교급","exp":"the + 비교급, the + 비교급 구문 → the better. ② the best는 최상급, ③ better는 the가 빠졌고, ④ the good은 비교급이 아니다."},{"q":"Her latest novel is generally regarded as inferior ____ her first one.","opts":["to","than","of","with"],"ans":0,"tag":"라틴어 비교급","exp":"inferior는 라틴어 비교급이라 than 대신 to → inferior to. ② than은 최다 오답, ③ of·④ with는 비교 표현과 결합하지 않는다."},{"q":"This lecture hall is twice as ____ as the one on the second floor.","opts":["large","larger","largest","more large"],"ans":0,"tag":"배수 비교","exp":"배수 + as + 원급 + as → twice as large as. ② larger는 as ~ as 사이에 비교급이 와서 오류, ③ largest는 최상급, ④ more large는 형태 오류."},{"q":"He is not so much a critic ____ a supporter of the new policy.","opts":["as","than","that","like"],"ans":0,"tag":"not so much A as B","exp":"not so much A as B(A라기보다 B)의 짝 → as. ② than은 비교급과만, ③ that은 이 관용구에 오지 않으며, ④ like는 전치사라 so much와 결합하지 않는다."},{"q":"The new screening process proved more effective ____ the previous one.","opts":["than","to","as","from"],"ans":0,"tag":"비교급 + than","exp":"effective의 비교급 more effective 뒤에는 than. ② to는 superior·inferior 같은 라틴어 비교급에만, ③ as는 원급과 짝이고, ④ from은 비교 표현이 아니다."},{"q":"Seldom ____ such dedication in a junior employee.","opts":["have I seen","I have seen","I saw","did I saw"],"ans":0,"tag":"부정어 도치","exp":"Seldom이 문두에 오면 조동사가 주어 앞으로 → have I seen. ②는 도치 누락, ③은 도치도 시제도 오류, ④ did와 saw가 중복돼 비문."},{"q":"Only after the board meeting ____ the full extent of the losses.","opts":["did she learn","she learned","she did learn","learned she"],"ans":0,"tag":"Only 도치","exp":"Only + 부사절이 문두에 오면 주절이 의문문 어순 → did she learn. ②는 도치 누락, ③은 강조 어순으로 도치가 아니고, ④는 조동사 없이 도치한 형태라 비문."},{"q":"No sooner ____ the door than the telephone rang.","opts":["had I opened","I had opened","did I open","I opened"],"ans":0,"tag":"No sooner ~ than","exp":"No sooner + had S p.p. ~ than → had I opened. ②는 도치 누락, ③ did I open은 p.p.가 아니라 오답, ④도 도치·시제 모두 오류."},{"q":"Hardly ____ down when the lights went out.","opts":["had we sat","we had sat","did we sit","we sat"],"ans":0,"tag":"Hardly ~ when","exp":"Hardly + had S p.p. + when → had we sat. ②는 도치 누락, ③ did we sit은 p.p.가 아니고, ④는 도치가 없다."},{"q":"It was not until noon ____ the store finally opened its doors.","opts":["that","when","which","then"],"ans":0,"tag":"It ~ that 강조","exp":"not until ~ that 강조구문 → that. ② when을 쓰면 강조구문이 깨져 어색하고, ③ which는 강조구문에 오지 않으며, ④ then은 접속사가 아니다."},{"q":"At the foot of the mountain ____ a small fishing village.","opts":["lies","lie","does lie","is lying"],"ans":0,"tag":"장소부사구 도치","exp":"장소부사구 도치에서 주어는 a small fishing village(단수) → lies. ② lie는 수일치 오류, ③ does lie는 도치 어순이 아니고, ④ is lying도 비문은 아니지만, 마을의 위치를 나타내는 고정 표현으로는 lies가 표준이다."},{"q":"____ heavy traffic on the expressway, we managed to arrive on time.","opts":["Despite","Although","However","Because"],"ans":0,"tag":"전치사 vs 접속사","exp":"뒤에 명사구(heavy traffic)만 왔으므로 전치사 Despite. ② Although·③ However는 절이 필요하고, ④ Because는 뒤 명사구와 결합할 수 없다(Because of라야)."},{"q":"The plan looked risky; ____, the board decided to go ahead with it.","opts":["nevertheless","although","despite","whereas"],"ans":0,"tag":"접속부사","exp":"세미콜론 뒤에서 양보의 접속부사 → nevertheless. ② although·④ whereas는 접속사라 세미콜론 뒤에 단독으로 쓰면 비문, ③ despite는 전치사다."},{"q":"He has been working at the same laboratory ____ five years.","opts":["for","during","since","within"],"ans":0,"tag":"기간 for","exp":"숫자로 된 기간 앞에는 for → for five years. ② during은 특정 시기(행사·계절)와, ③ since는 시작점과, ④ within은 '기간 안에'라 현재완료 진행과 어긋난다."},{"q":"The award was accepted ____ behalf of the entire research team.","opts":["on","in","by","at"],"ans":0,"tag":"전치사 관용구","exp":"on behalf of(~을 대신하여) → on. ② in behalf of는 '~의 이익을 위해'라는 별개 표현이라 이 문장(대신 수령)에는 맞지 않고, ③ by behalf of·④ at behalf of는 관용구가 아니다."},{"q":"____ the bad weather, the final match was canceled at the last minute.","opts":["Because of","Because","Although","Despite"],"ans":0,"tag":"전치사 vs 접속사","exp":"뒤가 명사구(the bad weather)이고 원인이므로 Because of. ② Because는 절이 필요, ③ Although는 양보라 의미 반대, ④ Despite도 양보."},{"q":"The company attributed the sharp drop in sales ____ poor inventory management.","opts":["to","for","with","of"],"ans":0,"tag":"attribute A to B","exp":"attribute A to B(A를 B의 탓으로 돌리다) → to. ② for는 blame·compensate 계열, ③ with는 comply·tamper 계열, ④ of는 deprive·accuse 계열."},{"q":"The manager prides ____ on the loyalty of his team.","opts":["himself","him","his","he"],"ans":0,"tag":"재귀대명사","exp":"주어 The manager와 목적어가 같은 대상이라 재귀대명사 himself. ② him은 다른 사람을 가리키게 되어 오류, ③ his는 소유격, ④ he는 주격이라 목적어 자리 불가."},{"q":"Some people enjoy horror films; ____ prefer light comedies.","opts":["others","other","another","the other"],"ans":0,"tag":"another/other/others","exp":"불특정한 '다른 사람들'이 주어 → others. ② other는 형용사라 단독 주어 불가, ③ another는 단수, ④ the other는 둘 중 나머지 하나라 문맥과 어긋난다."},{"q":"There is ____ hope that the missing climbers will be found alive.","opts":["little","few","a few","many"],"ans":0,"tag":"little vs few","exp":"hope는 불가산명사라 little(거의 없다). ② few·③ a few·④ many는 모두 셀 수 있는 복수명사용이라 불가."},{"q":"The soup tastes ____ even though it contains almost no salt.","opts":["delicious","deliciously","deliciousness","more deliciously"],"ans":0,"tag":"감각동사 보어","exp":"taste는 2형식 감각동사라 형용사 보어 → tastes delicious. ② deliciously·④ more deliciously는 부사라 보어 불가, ③ deliciousness는 명사다."},{"q":"He works ____ than anyone else in the office.","opts":["harder","more hard","hardly","hardest"],"ans":0,"tag":"부사 비교급","exp":"hard의 비교급은 harder이고 than과 짝 → works harder than. ② more hard는 형태 오류, ③ hardly는 '거의 ~않다'라 의미 반대, ④ hardest는 최상급이라 than과 결합 불가."},{"q":"It was ____ a touching film that half the audience was in tears.","opts":["such","so","too","very"],"ans":0,"tag":"so vs such","exp":"such + a(n) + 형용사 + 명사 어순 → such a touching film. ② so는 so touching a film 어순이라야 하고, ③ too는 that절 결과 구문과 결합하지 않으며, ④ very는 that절을 이끌지 못한다."}];
var GR_STATE = { tab: 'notes', qi: 0, ok: 0, bad: 0, answered: false, openId: 't1',
  pqi: 0, pok: 0, pbad: 0, pAnswered: false, pMode: 'list', pFilter: '전체' };
var PREP_PAIRS = [{"w":"comply with","ko":"~을 준수하다","t":"동사","n":"conform to / adhere to와 구별 — comply는 with"},{"w":"conform to","ko":"~에 따르다 · 일치하다","t":"동사"},{"w":"adhere to","ko":"~을 고수하다","t":"동사"},{"w":"refrain from","ko":"~을 삼가다","t":"동사","n":"뒤에 동명사 (refrain from V-ing)"},{"w":"abstain from","ko":"~을 자제하다 · 기권하다","t":"동사"},{"w":"prohibit A from B","ko":"A가 B하는 것을 금하다","t":"동사","n":"수동: be prohibited from V-ing"},{"w":"prevent A from B","ko":"A가 B하지 못하게 하다","t":"동사"},{"w":"deter A from B","ko":"A가 B하지 못하게 하다","t":"동사"},{"w":"attribute A to B","ko":"A를 B의 탓으로 돌리다","t":"동사","n":"수동: be attributed to B"},{"w":"contribute to","ko":"~에 기여하다","t":"동사","n":"to는 전치사 → contribute to V-ing"},{"w":"deprive A of B","ko":"A에게서 B를 빼앗다","t":"동사"},{"w":"rob A of B","ko":"A에게서 B를 강탈하다","t":"동사"},{"w":"accuse A of B","ko":"A를 B로 고발하다","t":"동사"},{"w":"suspect A of B","ko":"A를 B로 의심하다","t":"동사"},{"w":"convince A of B","ko":"A에게 B를 확신시키다","t":"동사"},{"w":"remind A of B","ko":"A에게 B를 상기시키다","t":"동사"},{"w":"inform A of B","ko":"A에게 B를 알리다","t":"동사"},{"w":"coincide with","ko":"~와 동시에 일어나다 · 일치하다","t":"동사"},{"w":"compensate for","ko":"~을 보상하다","t":"동사","n":"compensate A for B(A에게 B를 보상하다) · compensate for B(B를 보상하다)"},{"w":"account for","ko":"~을 설명하다 · 차지하다","t":"동사"},{"w":"stem from","ko":"~에서 비롯되다","t":"동사"},{"w":"result from","ko":"~에서 비롯되다","t":"동사","n":"result in은 '~을 초래하다' — 방향이 반대"},{"w":"result in","ko":"~을 초래하다","t":"동사"},{"w":"derive from","ko":"~에서 유래하다","t":"동사"},{"w":"dispense with","ko":"~을 없애다 · 생략하다","t":"동사"},{"w":"part with","ko":"~을 (아쉽지만) 처분하다","t":"동사"},{"w":"resort to","ko":"~에 의존하다 · 호소하다","t":"동사","n":"to는 전치사 → resort to V-ing"},{"w":"yield to","ko":"~에 굴복하다 · 양보하다","t":"동사"},{"w":"tamper with","ko":"~을 함부로 건드리다","t":"동사"},{"w":"subscribe to","ko":"~을 구독하다 · 동의하다","t":"동사"},{"w":"object to","ko":"~에 반대하다","t":"동사","n":"to는 전치사 → object to V-ing"},{"w":"consent to","ko":"~에 동의하다","t":"동사"},{"w":"amount to","ko":"~에 이르다 · 상당하다","t":"동사"},{"w":"apologize to A for B","ko":"A에게 B를 사과하다","t":"동사","n":"사람은 to, 사건은 for"},{"w":"blame A for B","ko":"A를 B로 비난하다","t":"동사","n":"blame B on A로도 가능"},{"w":"substitute A for B","ko":"A를 B 대신 쓰다","t":"동사"},{"w":"replace A with B","ko":"A를 B로 대체하다","t":"동사"},{"w":"cope with","ko":"~에 대처하다","t":"동사"},{"w":"interfere with","ko":"~을 방해하다","t":"동사"},{"w":"distinguish A from B","ko":"A를 B와 구별하다","t":"동사"},{"w":"recover from","ko":"~에서 회복하다","t":"동사"},{"w":"suffer from","ko":"~로 고통받다","t":"동사"},{"w":"insist on","ko":"~을 주장하다","t":"동사"},{"w":"rely on","ko":"~에 의존하다","t":"동사"},{"w":"count on","ko":"~을 믿다 · 기대다","t":"동사"},{"w":"embark on","ko":"~을 시작하다","t":"동사"},{"w":"impose A on B","ko":"A를 B에게 부과하다","t":"동사"},{"w":"focus on","ko":"~에 집중하다","t":"동사"},{"w":"engage in","ko":"~에 참여하다 · 종사하다","t":"동사"},{"w":"participate in","ko":"~에 참여하다","t":"동사"},{"w":"invest in","ko":"~에 투자하다","t":"동사"},{"w":"specialize in","ko":"~을 전공하다","t":"동사"},{"w":"consist of","ko":"~로 구성되다","t":"동사","n":"수동태 불가 — is consisted of는 오답"},{"w":"approve of","ko":"~에 찬성하다","t":"동사","n":"approve 단독(타동사)은 ~을 승인하다"},{"w":"dispose of","ko":"~을 처분하다","t":"동사"},{"w":"take advantage of","ko":"~을 이용하다","t":"동사"},{"w":"look forward to","ko":"~을 기대하다","t":"동사","n":"to는 전치사 → look forward to V-ing"},{"w":"adapt to","ko":"~에 적응하다","t":"동사","n":"adapt A to B(맞추다)도 같은 to"},{"w":"adjust to","ko":"~에 적응하다","t":"동사"},{"w":"appeal to","ko":"~에 호소하다 · 마음에 들다","t":"동사"},{"w":"refer to","ko":"~을 언급하다 · 참조하다","t":"동사"},{"w":"be prone to","ko":"~하기 쉬운","t":"형용사","n":"prone to V-ing/명사뿐 아니라 prone to V(to부정사, ~하기 쉬운)도 표준"},{"w":"be susceptible to","ko":"~에 취약한","t":"형용사"},{"w":"be subject to","ko":"~의 대상이 되는","t":"형용사"},{"w":"be liable to","ko":"~하기 쉬운","t":"형용사","n":"be liable for(~에 법적 책임이 있는)와 구별"},{"w":"be indifferent to","ko":"~에 무관심한","t":"형용사"},{"w":"be immune to","ko":"~에 면역인","t":"형용사"},{"w":"be oblivious to","ko":"~을 의식하지 못하는","t":"형용사"},{"w":"be compatible with","ko":"~와 양립하는","t":"형용사"},{"w":"be consistent with","ko":"~와 일치하는","t":"형용사"},{"w":"be acquainted with","ko":"~을 잘 아는","t":"형용사"},{"w":"be familiar with","ko":"~에 익숙한(주어가 사람)","t":"형용사","n":"be familiar to는 '사람에게 익숙한' — 방향이 반대"},{"w":"be eligible for","ko":"~의 자격이 있는","t":"형용사"},{"w":"be responsible for","ko":"~에 책임이 있는","t":"형용사"},{"w":"be capable of","ko":"~할 수 있는","t":"형용사"},{"w":"be aware of","ko":"~을 인식하는","t":"형용사"},{"w":"be devoid of","ko":"~이 없는","t":"형용사"},{"w":"be short of","ko":"~이 부족한","t":"형용사"},{"w":"be superior to","ko":"~보다 우수한","t":"형용사","n":"than이 아니라 to"},{"w":"be relevant to","ko":"~와 관련된","t":"형용사"},{"w":"be exposed to","ko":"~에 노출된","t":"형용사"},{"w":"be dependent on","ko":"~에 의존하는","t":"형용사"},{"w":"be intent on","ko":"~에 몰두한","t":"형용사"},{"w":"insight into","ko":"~에 대한 통찰","t":"명사"},{"w":"access to","ko":"~에 대한 접근","t":"명사"},{"w":"approach to","ko":"~에 대한 접근법","t":"명사","n":"동사 approach는 전치사 없이 목적어를 취함"},{"w":"solution to","ko":"~에 대한 해결책","t":"명사","n":"answer to도 같은 to"},{"w":"tendency to","ko":"~하는 경향","t":"명사"},{"w":"objection to","ko":"~에 대한 반대","t":"명사"},{"w":"correlation with","ko":"~와의 상관관계","t":"명사"},{"w":"discrepancy between","ko":"~ 사이의 불일치","t":"명사"},{"w":"substitute for","ko":"~의 대체물","t":"명사"},{"w":"preference for","ko":"~에 대한 선호","t":"명사"},{"w":"impact on","ko":"~에 대한 영향","t":"명사"},{"w":"demand for","ko":"~에 대한 수요","t":"명사"},{"w":"on behalf of","ko":"~을 대신하여","t":"구"},{"w":"in terms of","ko":"~의 관점에서","t":"구"},{"w":"by means of","ko":"~을 통해","t":"구"},{"w":"in light of","ko":"~을 고려하여","t":"구"},{"w":"regardless of","ko":"~과 관계없이","t":"구"},{"w":"at the expense of","ko":"~을 희생하여","t":"구"},{"w":"in favor of","ko":"~에 찬성하여","t":"구"},{"w":"with respect to","ko":"~에 관하여","t":"구"},{"w":"on the verge of","ko":"~하기 직전인","t":"구"},{"w":"in compliance with","ko":"~을 준수하여","t":"구"}];
var PREP_QUIZ = [{"s":"All employees must comply ____ the new safety regulations by next Monday.","opts":["with","to","for","of"],"ans":0,"ka":"모든 직원은 다음 주 월요일까지 새 안전 규정을 준수해야 한다.","exp":"comply with(~을 준수하다). to는 conform·adhere·yield, for는 compensate·account, of는 deprive·accuse 계열이 쓴다."},{"s":"Please refrain ____ using your mobile phone during the examination.","opts":["from","to","of","against"],"ans":0,"ka":"시험 중에는 휴대전화 사용을 삼가 주세요.","exp":"refrain from V-ing(~을 삼가다). to는 object·resort, of는 approve·accuse, against는 protest 계열과 결합한다."},{"s":"The flight delay was attributed ____ the heavy snowfall overnight.","opts":["to","for","with","of"],"ans":0,"ka":"항공편 지연은 밤사이 폭설 탓으로 돌려졌다.","exp":"attribute A to B(A를 B의 탓으로). for는 blame·compensate, with는 comply·coincide, of는 deprive 계열."},{"s":"The new law will deprive many temporary workers ____ their overtime pay.","opts":["of","from","to","with"],"ans":0,"ka":"새 법은 많은 임시직 노동자에게서 초과근무 수당을 빼앗을 것이다.","exp":"deprive A of B(A에게서 B를 빼앗다). from은 prevent·prohibit 계열, to는 attribute, with는 comply 계열."},{"s":"Her arrival in Seoul coincided ____ the start of the monsoon season.","opts":["with","to","for","in"],"ans":0,"ka":"그녀의 서울 도착은 장마 시작과 동시에 일어났다.","exp":"coincide with(~와 동시에 일어나다). to·for·in은 이 동사와 짝을 이루지 않는다."},{"s":"Young children are especially prone ____ imitate the behavior they observe.","opts":["to","for","of","at"],"ans":0,"ka":"어린아이들은 특히 관찰한 행동을 따라 하기 쉽다.","exp":"be prone to(~하기 쉬운). for는 eligible·responsible, of는 capable·aware, at은 good·surprised 계열."},{"s":"The construction firm agreed to compensate the residents ____ the noise.","opts":["for","to","with","of"],"ans":0,"ka":"그 건설사는 소음에 대해 주민들에게 보상하기로 했다.","exp":"compensate (A) for B(~에 대해 보상하다). to는 apologize·attribute, with는 comply, of는 deprive 계열."},{"s":"Most of his difficulties in writing stem ____ a lack of confidence.","opts":["from","of","to","out"],"ans":0,"ka":"그의 글쓰기 어려움은 대부분 자신감 부족에서 비롯된다.","exp":"stem from(~에서 비롯되다). of·to·out은 이 동사와 결합하지 않는다(out of는 별도 표현)."},{"s":"He made a firm promise to abstain ____ alcohol for a full year.","opts":["from","of","to","with"],"ans":0,"ka":"그는 꼬박 1년 동안 술을 자제하겠다고 굳게 약속했다.","exp":"abstain from(~을 자제하다·기권하다). of는 accuse·deprive, to는 object·resort, with는 comply 계열."},{"s":"Every product we ship must conform ____ the international safety standards.","opts":["to","for","of","on"],"ans":0,"ka":"우리가 출하하는 모든 제품은 국제 안전 기준을 따라야 한다.","exp":"conform to(~에 따르다). for·of·on은 이 동사와 짝을 이루지 않는다."},{"s":"Modern offices can dispense ____ paper almost entirely.","opts":["with","of","from","to"],"ans":0,"ka":"현대 사무실은 종이를 거의 완전히 없앨 수 있다.","exp":"dispense with(~을 없애다·생략하다). of는 dispose, from은 refrain, to는 resort 계열과 헷갈리지 말 것."},{"s":"When negotiations failed, the union resorted ____ legal action.","opts":["to","for","on","into"],"ans":0,"ka":"협상이 결렬되자 노조는 법적 조치에 의존했다.","exp":"resort to(~에 의존하다). for·on·into는 이 동사와 결합하지 않는다."},{"s":"The manager refused to yield ____ the union's unrealistic demands.","opts":["to","on","from","at"],"ans":0,"ka":"그 관리자는 노조의 비현실적인 요구에 굴복하기를 거부했다.","exp":"yield to(~에 굴복하다). on·from·at은 이 동사와 짝을 이루지 않는다."},{"s":"Someone had clearly tampered ____ the lock on the back door.","opts":["with","on","to","at"],"ans":0,"ka":"누군가 뒷문 잠금장치를 분명히 함부로 건드린 흔적이 있었다.","exp":"tamper with(~을 함부로 건드리다). on·to·at은 이 동사와 결합하지 않는다."},{"s":"I do not subscribe ____ the view that talent is purely inherited.","opts":["to","for","in","on"],"ans":0,"ka":"나는 재능이 순전히 유전된다는 견해에 동의하지 않는다.","exp":"subscribe to(~에 동의하다·구독하다). for·in·on은 이 동사와 짝을 이루지 않는다."},{"s":"He remained curiously indifferent ____ the criticism around him.","opts":["to","for","of","with"],"ans":0,"ka":"그는 주변의 비판에 이상하리만치 무관심했다.","exp":"be indifferent to(~에 무관심한). for는 eligible·responsible, of는 aware·capable, with는 compatible 계열."},{"s":"This software is not compatible ____ the older operating systems.","opts":["with","to","for","on"],"ans":0,"ka":"이 소프트웨어는 구형 운영체제와 호환되지 않는다.","exp":"be compatible with(~와 양립하는). to·for·on은 이 형용사와 결합하지 않는다."},{"s":"A single vaccination does not make you immune ____ every strain of the virus.","opts":["to","with","of","for"],"ans":0,"ka":"백신 한 번으로 모든 바이러스 변이에 면역이 되는 것은 아니다.","exp":"be immune to(~에 면역인). with·of·for는 이 형용사와 짝을 이루지 않는다."},{"s":"The driver seemed completely oblivious ____ the warning signs along the road.","opts":["to","for","with","at"],"ans":0,"ka":"그 운전자는 도로변 경고 표지를 전혀 의식하지 못하는 듯했다.","exp":"be oblivious to(~을 의식하지 못하는). for·with·at은 이 형용사와 결합하지 않는다."},{"s":"The regulation prohibits companies ____ dumping industrial waste into the river.","opts":["from","to","of","against"],"ans":0,"ka":"그 규정은 기업이 산업 폐기물을 강에 버리는 것을 금한다.","exp":"prohibit A from V-ing. to는 prohibit와 결합하지 않고, of는 deprive, against는 protest 계열."},{"s":"Nothing could deter him ____ pursuing a career in medicine.","opts":["from","to","of","for"],"ans":0,"ka":"그가 의학 분야의 진로를 추구하는 것을 막을 수 있는 것은 없었다.","exp":"deter A from V-ing(~하지 못하게 하다). to·of·for는 이 동사와 결합하지 않는다."},{"s":"The junior researcher accused her colleague ____ stealing the idea.","opts":["of","for","with","from"],"ans":0,"ka":"그 신입 연구원은 동료가 아이디어를 훔쳤다고 고발했다.","exp":"accuse A of B(A를 B로 고발하다). for는 blame, with는 charge, from은 prevent 계열과 헷갈리지 말 것."},{"s":"The new evidence finally convinced the jury ____ his innocence.","opts":["of","about","to","for"],"ans":0,"ka":"새 증거가 마침내 배심원들에게 그의 무죄를 확신시켰다.","exp":"convince A of B(A에게 B를 확신시키다). about·to·for는 이 동사와 짝을 이루지 않는다."},{"s":"This old photograph always reminds me ____ my grandmother's kitchen.","opts":["of","to","about","for"],"ans":0,"ka":"이 오래된 사진은 늘 할머니의 부엌을 떠올리게 한다.","exp":"remind A of B(A에게 B를 상기시키다). to는 remind A to V(할 일을 일깨우다) 형태로만 쓴다."},{"s":"The police suspect the accountant ____ involvement in the fraud.","opts":["of","for","with","on"],"ans":0,"ka":"경찰은 그 회계사가 사기 사건에 연루된 것으로 의심한다.","exp":"suspect A of B(A를 B로 의심하다). for·with·on은 이 동사와 결합하지 않는다."},{"s":"The auditor could not account ____ the missing funds.","opts":["for","of","to","with"],"ans":0,"ka":"감사관은 사라진 자금을 설명하지 못했다.","exp":"account for(~을 설명하다). of·to·with는 이 동사와 짝을 이루지 않는다."},{"s":"The defective wiring resulted ____ a fire that destroyed the entire warehouse.","opts":["in","from","of","to"],"ans":0,"ka":"불량 배선이 창고 전체를 태운 화재를 초래했다.","exp":"result in(~을 초래하다). result from은 반대로 '~에서 비롯되다'라 원인과 결과의 자리가 바뀐다."},{"s":"The sudden drop in sales resulted ____ a change in consumer habits.","opts":["from","in","of","to"],"ans":0,"ka":"매출의 급감은 소비 습관의 변화에서 비롯되었다.","exp":"result from(~에서 비롯되다). 결과가 주어이고 원인이 뒤에 오는 구조라 in이 아니라 from."},{"s":"His success as a translator derives largely ____ years of reading abroad.","opts":["from","of","to","by"],"ans":0,"ka":"번역가로서의 그의 성공은 여러 해의 해외 독서에서 크게 비롯된다.","exp":"derive from(~에서 유래하다). of·to·by는 이 동사와 결합하지 않는다."},{"s":"Let us focus ____ the issues we can actually control.","opts":["on","to","at","for"],"ans":0,"ka":"우리가 실제로 통제할 수 있는 문제에 집중하자.","exp":"focus on(~에 집중하다). to·at·for는 이 동사와 짝을 이루지 않는다."},{"s":"She specializes ____ corporate law and cross-border contracts.","opts":["in","on","at","for"],"ans":0,"ka":"그녀는 기업법과 국경 간 계약을 전공한다.","exp":"specialize in(~을 전공하다). on·at·for는 이 동사와 결합하지 않는다."},{"s":"The selection committee consists ____ five professors and two industry experts.","opts":["of","in","with","from"],"ans":0,"ka":"선발 위원회는 교수 다섯 명과 업계 전문가 두 명으로 구성된다.","exp":"consist of(~로 구성되다). 수동태(is consisted of)로 쓰면 안 되고 in·with·from도 불가."},{"s":"The board finally approved ____ the merger after a long debate.","opts":["of","to","with","at"],"ans":0,"ka":"이사회는 긴 논의 끝에 마침내 합병에 찬성했다.","exp":"approve of(~에 찬성하다; approve 단독 타동사는 ~을 승인하다). to·with·at은 이 동사와 짝을 이루지 않는다."},{"s":"The company properly disposed ____ its old electronic equipment.","opts":["of","with","off","from"],"ans":0,"ka":"회사는 오래된 전자 장비를 적절히 처분했다.","exp":"dispose of(~을 처분하다). with는 dispense, off·from은 이 동사와 결합하지 않는다."},{"s":"She took full advantage ____ her opponent's momentary hesitation.","opts":["of","for","on","to"],"ans":0,"ka":"그녀는 상대의 순간적인 망설임을 충분히 이용했다.","exp":"take advantage of(~을 이용하다). for·on·to는 이 관용구에 오지 않는다."},{"s":"We are looking forward ____ meeting you at the conference next month.","opts":["to","for","at","on"],"ans":0,"ka":"다음 달 학회에서 뵙기를 기대하겠습니다.","exp":"look forward to에서 to는 전치사라 뒤에 동명사가 온다. for·at·on은 이 표현과 결합하지 않는다."},{"s":"It took him almost a year to adapt ____ the harsh northern climate.","opts":["to","for","with","on"],"ans":0,"ka":"그가 혹독한 북부 기후에 적응하는 데 거의 1년이 걸렸다.","exp":"adapt to(~에 적응하다). for·with·on은 이 동사와 짝을 이루지 않는다."},{"s":"The lawyer appealed ____ the court to reconsider the sentence.","opts":["to","for","on","at"],"ans":0,"ka":"변호사는 법원에 형량 재심을 호소했다.","exp":"appeal to(~에 호소하다). for·on·at은 이 동사와 결합하지 않는다."},{"s":"The report refers ____ the incident only once, in a footnote.","opts":["to","for","on","about"],"ans":0,"ka":"그 보고서는 그 사건을 각주에서 한 번만 언급한다.","exp":"refer to(~을 언급하다). for·on·about은 이 동사와 짝을 이루지 않는다."},{"s":"The coastal region is highly susceptible ____ drought in early spring.","opts":["to","for","of","at"],"ans":0,"ka":"그 해안 지역은 이른 봄 가뭄에 매우 취약하다.","exp":"be susceptible to(~에 취약한). for·of·at은 이 형용사와 결합하지 않는다."},{"s":"All prices are subject ____ change without prior notice.","opts":["to","for","of","on"],"ans":0,"ka":"모든 가격은 사전 통지 없이 변경될 수 있다.","exp":"be subject to(~의 대상이 되는). for·of·on은 이 형용사와 짝을 이루지 않는다."},{"s":"Only students with a GPA above 3.5 are eligible ____ the scholarship.","opts":["for","to","of","at"],"ans":0,"ka":"평점 3.5를 넘는 학생만 장학금을 받을 자격이 있다.","exp":"be eligible for(~의 자격이 있는). to는 eligible to V(할 자격이 있는) 형태로만 쓴다."},{"s":"The project manager is responsible ____ the entire development team.","opts":["for","with","of","on"],"ans":0,"ka":"그 프로젝트 매니저는 개발팀 전체에 책임이 있다.","exp":"be responsible for(~에 책임이 있는). responsible to는 '상관에게 보고할 의무가 있는'이라는 별도 의미."},{"s":"She is perfectly capable ____ handling several projects at once.","opts":["of","for","to","in"],"ans":0,"ka":"그녀는 여러 프로젝트를 동시에 처리할 능력이 충분하다.","exp":"be capable of V-ing(~할 수 있는). for·to·in은 이 형용사와 결합하지 않는다."},{"s":"The soil in this area is almost completely devoid ____ nutrients.","opts":["of","from","with","in"],"ans":0,"ka":"이 지역의 토양은 영양분이 거의 완전히 결여되어 있다.","exp":"be devoid of(~이 없는). from·with·in은 이 형용사와 짝을 이루지 않는다."},{"s":"Her previous experience is directly relevant ____ the position we are filling.","opts":["to","for","with","on"],"ans":0,"ka":"그녀의 이전 경력은 우리가 채우려는 자리에 직접 관련이 있다.","exp":"be relevant to(~와 관련된). for·with·on은 이 형용사와 결합하지 않는다."},{"s":"Children raised in cities are far less exposed ____ nature than rural children.","opts":["to","for","with","at"],"ans":0,"ka":"도시에서 자란 아이들은 시골 아이들보다 자연에 훨씬 덜 노출된다.","exp":"be exposed to(~에 노출된). for·with·at은 이 형용사와 짝을 이루지 않는다."},{"s":"His explanation was entirely consistent ____ the physical evidence.","opts":["with","to","for","on"],"ans":0,"ka":"그의 설명은 물리적 증거와 완전히 일치했다.","exp":"be consistent with(~와 일치하는). to·for·on은 이 형용사와 결합하지 않는다."},{"s":"New employees should become well acquainted ____ the safety procedures.","opts":["with","to","of","for"],"ans":0,"ka":"신입 직원은 안전 절차를 잘 알아 두어야 한다.","exp":"be acquainted with(~을 잘 아는). to·of·for는 이 형용사와 짝을 이루지 않는다."},{"s":"This narrow street is very familiar ____ me; I grew up here.","opts":["to","with","for","of"],"ans":0,"ka":"이 좁은 길은 나에게 매우 익숙하다. 여기서 자랐으니까.","exp":"be familiar to + 사람(~에게 익숙한). be familiar with는 반대로 '사람이 ~을 잘 아는'이라 주어가 사람이어야 한다."},{"s":"The village economy is heavily dependent ____ seasonal rainfall.","opts":["on","to","of","for"],"ans":0,"ka":"그 마을의 경제는 계절 강우량에 크게 의존한다.","exp":"be dependent on(~에 의존하는). to·of·for는 이 형용사와 결합하지 않는다."},{"s":"He was so intent ____ finishing the project that he skipped lunch again.","opts":["on","to","of","at"],"ans":0,"ka":"그는 프로젝트를 끝내는 데 너무 몰두한 나머지 또 점심을 거렀다.","exp":"be intent on(~에 몰두한). to·of·at은 이 형용사와 짝을 이루지 않는다."},{"s":"The book offers valuable insight ____ how children acquire language.","opts":["into","to","for","of"],"ans":0,"ka":"그 책은 아이들이 언어를 습득하는 방식에 대한 귀중한 통찰을 준다.","exp":"insight into(~에 대한 통찰). to·for·of는 이 명사와 결합하지 않는다."},{"s":"Every student has free access ____ the online journal archive.","opts":["to","for","of","on"],"ans":0,"ka":"모든 학생은 온라인 학술지 아카이브에 무료로 접근할 수 있다.","exp":"access to(~에 대한 접근). for·of·on은 이 명사와 짝을 이루지 않는다."},{"s":"There is no simple solution ____ this long-standing problem.","opts":["to","for","of","on"],"ans":0,"ka":"이 오래된 문제에는 간단한 해결책이 없다.","exp":"solution to(~에 대한 해결책). answer to도 같은 to를 쓴다. for·of·on은 이 명사와 결합하지 않는다."},{"s":"The committee raised a strong objection ____ the proposed budget cut.","opts":["to","for","of","on"],"ans":0,"ka":"위원회는 제안된 예산 삭감에 강하게 반대했다.","exp":"objection to(~에 대한 반대). 동사 object to와 같은 짝이다. for·of·on은 불가."},{"s":"There is a clear discrepancy ____ the two financial reports.","opts":["between","of","with","from"],"ans":0,"ka":"두 재무 보고서 사이에는 분명한 불일치가 있다.","exp":"discrepancy between A and B(~ 사이의 불일치). of·with·from은 이 명사와 짝을 이루지 않는다."},{"s":"She accepted the prize ____ behalf of her entire department.","opts":["on","in","at","by"],"ans":0,"ka":"그녀는 자기 부서 전체를 대신해 상을 받았다.","exp":"on behalf of(~을 대신하여). in behalf of는 '~의 이익을 위해'라는 별개 표현이라 이 문장에는 맞지 않고, at·by는 이 관용구에 오지 않는다."},{"s":"____ terms of cost, the second option is clearly the better one.","opts":["In","On","At","By"],"ans":0,"ka":"비용 면에서 두 번째 선택지가 분명히 더 낫다.","exp":"in terms of(~의 관점에서). on·at·by는 이 관용구와 결합하지 않는다."},{"s":"The sample was delivered to the lab ____ means of a small drone.","opts":["by","in","with","at"],"ans":0,"ka":"그 시료는 소형 드론을 통해 실험실로 배달되었다.","exp":"by means of(~을 통해). in·with·at은 이 관용구에 오지 않는다."},{"s":"____ light of the recent data, the team revised its original conclusion.","opts":["In","On","At","By"],"ans":0,"ka":"최근 자료를 고려하여 팀은 원래 결론을 수정했다.","exp":"in light of(~을 고려하여). on·at·by는 이 관용구와 결합하지 않는다."},{"s":"____ of his age, he remains remarkably flexible and strong.","opts":["Regardless","Despite","Because","Although"],"ans":0,"ka":"나이와 관계없이 그는 놀랄 만큼 유연하고 힘이 세다.","exp":"regardless of(~과 관계없이)가 필요하다. Despite는 of 없이 명사를 받고, Because·Although는 절이 필요하다."},{"s":"The firm cut production costs ____ the expense of product quality.","opts":["at","in","on","by"],"ans":0,"ka":"그 회사는 제품 품질을 희생하면서 생산 비용을 줄였다.","exp":"at the expense of(~을 희생하여). in·on·by는 이 관용구에 오지 않는다."},{"s":"Most members voted ____ favor of the proposed amendment.","opts":["in","on","at","with"],"ans":0,"ka":"대부분의 회원이 제안된 수정안에 찬성표를 던졌다.","exp":"in favor of(~에 찬성하여). on·at·with는 이 관용구와 결합하지 않는다."},{"s":"After weeks without rain, the crops are ____ the verge of failure.","opts":["on","at","in","by"],"ans":0,"ka":"몇 주째 비가 오지 않아 농작물은 실패 직전이다.","exp":"on the verge of(~하기 직전인). at·in·by는 이 관용구에 오지 않는다."},{"s":"All contractors must act ____ compliance with local environmental law.","opts":["in","on","at","with"],"ans":0,"ka":"모든 도급업체는 지역 환경법을 준수하여 행동해야 한다.","exp":"in compliance with(~을 준수하여). on·at·with는 이 관용구와 결합하지 않는다."},{"s":"He was exempted ____ military service because of a chronic illness.","opts":["from","of","to","for"],"ans":0,"ka":"그는 만성 질환 때문에 병역을 면제받았다.","exp":"be exempted from(~을 면제받다). of·to·for는 이 동사와 짝을 이루지 않는다."}];


/* ---------- ✏️ 문법 애플펜슬 · 손글씨 필기 엔진 ---------- */
var GR_PEN = {
  fingerDraw: false,
  tool: 'pen',      /* 'pen' | 'eraser' */
  color: '#1971c2', /* 기본 파랑 */
  width: 2.6,
  strokesByKey: {}, /* key -> [ { tool, color, width, pts:[{x,y}] } ] */
  activePid: null,
  curStroke: null
};
function grCanvasKey() {
  if (GR_STATE.tab === 'quiz') return 'q:' + GR_STATE.qi;
  if (GR_STATE.tab === 'prep') {
    if (GR_STATE.pMode === 'quiz') return 'pq:' + GR_STATE.pqi;
    return 'pl:' + (GR_STATE.pFilter || '전체');
  }
  return 'n:' + (GR_STATE.openId || 'all');
}
function grGetStrokes() {
  var k = grCanvasKey();
  if (!GR_PEN.strokesByKey[k]) GR_PEN.strokesByKey[k] = [];
  return GR_PEN.strokesByKey[k];
}
function grRedrawCanvas() {
  var cv = document.getElementById('gr-canvas');
  var wrap = document.getElementById('gr-canvas-wrap');
  if (!cv || !wrap) return;
  var w = wrap.clientWidth || 320;
  var h = wrap.scrollHeight || wrap.clientHeight || 400;
  var dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    cv.style.width = w + 'px';
    cv.style.height = h + 'px';
  }
  var ctx = cv.getContext('2d');
  if (!ctx) return;   /* 캔버스를 못 쓰는 환경에서는 필기만 건너뛰어요 */
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  var list = grGetStrokes();
  for (var i = 0; i < list.length; i++) {
    var st = list[i];
    if (!st.pts || !st.pts.length) continue;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (st.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
      ctx.lineWidth = st.width || 16;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = st.color || '#1971c2';
      ctx.lineWidth = st.width || 2.6;
    }
    ctx.beginPath();
    ctx.moveTo(st.pts[0].x, st.pts[0].y);
    if (st.pts.length === 1) {
      ctx.lineTo(st.pts[0].x + 0.1, st.pts[0].y + 0.1);
    } else {
      for (var j = 1; j < st.pts.length - 1; j++) {
        var mx = (st.pts[j].x + st.pts[j + 1].x) / 2;
        var my = (st.pts[j].y + st.pts[j + 1].y) / 2;
        ctx.quadraticCurveTo(st.pts[j].x, st.pts[j].y, mx, my);
      }
      var last = st.pts[st.pts.length - 1];
      ctx.lineTo(last.x, last.y);
    }
    ctx.stroke();
    ctx.restore();
  }
}
function grSetupCanvas() {
  var wrap = document.getElementById('gr-canvas-wrap');
  var cv = document.getElementById('gr-canvas');
  if (!wrap || !cv) return;
  grRedrawCanvas();
  function ptFromEvent(e) {
    var r = wrap.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function shouldDraw(e) {
    if (e.pointerType === 'pen') return true;
    return !!GR_PEN.fingerDraw;
  }
  wrap.style.touchAction = GR_PEN.fingerDraw ? 'none' : 'pan-y';
  wrap.onpointerdown = function (e) {
    if (!shouldDraw(e)) return;
    if (GR_PEN.activePid !== null) return;
    e.preventDefault();
    GR_PEN.activePid = e.pointerId;
    try { wrap.setPointerCapture(e.pointerId); } catch (err) {}
    var st = {
      tool: GR_PEN.tool,
      color: GR_PEN.color,
      width: GR_PEN.tool === 'eraser' ? 18 : GR_PEN.width,
      pts: [ptFromEvent(e)]
    };
    GR_PEN.curStroke = st;
    grGetStrokes().push(st);
    grRedrawCanvas();
  };
  wrap.onpointermove = function (e) {
    if (GR_PEN.activePid !== e.pointerId || !GR_PEN.curStroke) return;
    e.preventDefault();
    var p = ptFromEvent(e);
    var pts = GR_PEN.curStroke.pts;
    var prev = pts[pts.length - 1];
    if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) < 1.2) return;
    pts.push(p);
    grRedrawCanvas();
  };
  function endStroke(e) {
    if (GR_PEN.activePid !== e.pointerId) return;
    GR_PEN.activePid = null;
    GR_PEN.curStroke = null;
    try { wrap.releasePointerCapture(e.pointerId); } catch (err) {}
  }
  wrap.onpointerup = endStroke;
  wrap.onpointercancel = endStroke;
}
window.grPenTool = function (t) { GR_PEN.tool = t; renderGrammar(); };
window.grPenColor = function (c) { GR_PEN.tool = 'pen'; GR_PEN.color = c; renderGrammar(); };
window.grPenFinger = function () { GR_PEN.fingerDraw = !GR_PEN.fingerDraw; renderGrammar(); };
window.grPenUndo = function () {
  var list = grGetStrokes();
  if (list.length) { list.pop(); grRedrawCanvas(); }
};
window.grPenClear = function () {
  GR_PEN.strokesByKey[grCanvasKey()] = [];
  grRedrawCanvas();
};

/* 문법·전치사 퀴즈 보기 셔플 — 데이터는 정답이 1번에 몰려 있어 그대로 내면
 * 1번만 눌러도 만점이었어요. 문항마다 보기 순서를 섞고(2지선다 포함),
 * 같은 문항을 다시 그릴 때(펜 색 변경 등)는 순서를 유지해요. */
function grOptOrder(item, slot) {
  if (GR_STATE[slot + 'Item'] !== item || !GR_STATE[slot + 'Opts']) {
    GR_STATE[slot + 'Item'] = item;
    GR_STATE[slot + 'Opts'] = shuffle(item.opts.map(function (_, i) { return i; }));
  }
  return GR_STATE[slot + 'Opts'];
}
/* 해설 속 ②③④는 원래 보기 번호라, 섞인 화면 번호로 바꿔 보여 줘요 */
function grExpRemap(exp, order) {
  var circled = ['①', '②', '③', '④', '⑤'];
  return String(exp || '').replace(/[①②③④⑤]/g, function (ch) {
    var orig = circled.indexOf(ch);
    var pos = order.indexOf(orig);
    return pos === -1 ? ch : circled[pos];
  });
}
window.renderGrammar = function () {
  UI.screen = 'grammar';
  UI.answered = false;
  UI.nextFn = null;
  clearActionBar();
  setBack(renderHome);
  noteNav('grammar');

  var tab = GR_STATE.tab;
  var segStyle = 'font-size:12px;letter-spacing:-0.04em;white-space:nowrap;';

  var html = '';
  html += '<div class="seg dense" style="margin-bottom:10px;">';
  html += '<button type="button" aria-pressed="' + (tab === 'notes' ? 'true' : 'false') + '" onclick="grTab(\'notes\')" style="' + segStyle + '">핵심 공식 12테마</button>';
  html += '<button type="button" aria-pressed="' + (tab === 'quiz' ? 'true' : 'false') + '" onclick="grTab(\'quiz\')" style="' + segStyle + '">실전 어법 ' + GR_QUIZ.length + '제</button>';
  html += '<button type="button" aria-pressed="' + (tab === 'prep' ? 'true' : 'false') + '" onclick="grTab(\'prep\')" style="' + segStyle + '">전치사 짝맞추기</button>';
  html += '</div>';

  /* 필기 툴바 (애플펜슬 · 손글씨) */
  html += '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:10px;padding:8px 10px;border-radius:12px;background:var(--card,#fff);border:1px solid var(--line,#e5e8eb);">';
  html += '<button type="button" onclick="grPenTool(\'pen\')" style="padding:5px 10px;border-radius:8px;font-size:12.5px;font-weight:700;cursor:pointer;border:1.5px solid ' + (GR_PEN.tool === 'pen' ? 'var(--blue,#3182f6)' : 'var(--line,#e5e8eb)') + ';background:' + (GR_PEN.tool === 'pen' ? 'rgba(49,130,246,.12)' : 'transparent') + ';color:var(--ink,#191f28);">✏️ 펜</button>';
  [['#1971c2','파랑'],['#191f28','검정'],['#e03131','빨강']].forEach(function (pair) {
    var on = (GR_PEN.tool === 'pen' && GR_PEN.color === pair[0]);
    html += '<button type="button" aria-label="' + pair[1] + '" onclick="grPenColor(\'' + pair[0] + '\')" style="width:22px;height:22px;border-radius:999px;background:' + pair[0] + ';border:' + (on ? '2.5px solid var(--ink,#191f28)' : '2px solid #fff') + ';box-shadow:0 0 0 1px rgba(0,0,0,.2);cursor:pointer;"></button>';
  });
  html += '<button type="button" onclick="grPenTool(\'eraser\')" style="padding:5px 10px;border-radius:8px;font-size:12.5px;font-weight:700;cursor:pointer;border:1.5px solid ' + (GR_PEN.tool === 'eraser' ? 'var(--blue,#3182f6)' : 'var(--line,#e5e8eb)') + ';background:' + (GR_PEN.tool === 'eraser' ? 'rgba(49,130,246,.12)' : 'transparent') + ';color:var(--ink,#191f28);">🧽 지우개</button>';
  html += '<button type="button" onclick="grPenFinger()" style="padding:5px 10px;border-radius:8px;font-size:12.5px;font-weight:700;cursor:pointer;border:1.5px solid ' + (GR_PEN.fingerDraw ? 'var(--blue,#3182f6)' : 'var(--line,#e5e8eb)') + ';background:' + (GR_PEN.fingerDraw ? 'rgba(49,130,246,.12)' : 'transparent') + ';color:var(--ink,#191f28);">' + (GR_PEN.fingerDraw ? '👆 손가락 필기 ON' : '🍏 펜슬 전용') + '</button>';
  html += '<button type="button" onclick="grPenUndo()" style="margin-left:auto;padding:5px 9px;border-radius:8px;font-size:12.5px;border:1px solid var(--line,#e5e8eb);background:transparent;color:var(--ink,#191f28);cursor:pointer;">↩️</button>';
  html += '<button type="button" onclick="grPenClear()" style="padding:5px 9px;border-radius:8px;font-size:12.5px;border:1px solid var(--line,#e5e8eb);background:transparent;color:var(--ink,#191f28);cursor:pointer;">🗑️</button>';
  html += '</div>';
  html += '<div id="gr-canvas-wrap" style="position:relative;">';

  if (tab === 'notes') {
    html += '<p class="muted" style="margin:0 0 10px;font-size:12.5px;line-height:1.5;">12개 테마 · 규칙 ' + GR_RULE_COUNT() + '개 · 모든 규칙에 실제 기출 수준 <b>영문 예문 + 해석 + 함정 포인트</b></p>';
    GR_THEMES.forEach(function (t) {
      var isOpen = (GR_STATE.openId === t.id);
      html += '<div class="card" style="padding:16px;margin-bottom:10px;">';
      html += '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;" onclick="grToggle(\'' + t.id + '\')">';
      html += '<b style="font-size:16px;letter-spacing:-0.02em;">' + esc(t.title) + '</b>';
      html += '<span class="dday" style="font-size:11px;flex:0 0 auto;">' + esc(t.badge) + '</span>';
      html += '</div>';
      html += '<p class="muted" style="margin:8px 0 0;font-size:13.5px;line-height:1.5;">' + esc(t.summary) + '</p>';
      if (isOpen) {
        html += '<div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line,#e5e8eb);">';
        t.rules.forEach(function (r) {
          html += '<div class="gr-rule">';
          html += '<div class="gr-rule-h">▪ ' + esc(r.h) + '</div>';
          html += '<div class="gr-rule-b">' + esc(r.b) + '</div>';
          if (r.ex) html += '<div class="gr-ex">' + esc(r.ex) + '</div>';
          if (r.tr) html += '<div class="gr-tr">' + esc(r.tr) + '</div>';
          html += '</div>';
        });
        html += '</div>';
      } else {
        html += '<p class="muted" style="margin:8px 0 0;font-size:12px;">규칙 ' + t.rules.length + '개 · 눌러서 펼치기</p>';
      }
      html += '</div>';
    });
  } else if (tab === 'prep') {
    /* 🔗 전치사 짝맞추기 — 정리 / 퀴즈 */
    html += '<div class="seg" style="margin-bottom:10px;">';
    html += '<button type="button" aria-pressed="' + (GR_STATE.pMode !== 'quiz' ? 'true' : 'false') + '" onclick="grPrepMode(\'list\')">📚 짝 정리 ' + PREP_PAIRS.length + '</button>';
    html += '<button type="button" aria-pressed="' + (GR_STATE.pMode === 'quiz' ? 'true' : 'false') + '" onclick="grPrepMode(\'quiz\')">🎯 짝 퀴즈 ' + PREP_QUIZ.length + '</button>';
    html += '</div>';

    if (GR_STATE.pMode === 'quiz') {
      var pq = PREP_QUIZ[GR_STATE.pqi];
      html += '<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--sub,#6b7684);margin-bottom:8px;font-weight:600;">';
      html += '<span>' + (GR_STATE.pqi + 1) + ' / ' + PREP_QUIZ.length + '</span>';
      html += '<span>정답 ' + GR_STATE.pok + ' · 오답 ' + GR_STATE.pbad + '</span>';
      html += '</div>';
      html += '<div class="card" style="padding:18px;">';
      html += '<span class="dday" style="display:inline-block;margin-bottom:10px;">전치사 빈칸</span>';
      html += '<p class="gr-q">' + esc(pq.s).replace(/____/g, '<span style="display:inline-block;min-width:52px;border-bottom:2px solid var(--blue,#3182f6);text-align:center;color:var(--blue,#3182f6);">( )</span>') + '</p>';
      html += '<div id="grp-opts" style="display:flex;flex-direction:column;gap:10px;">';
      grOptOrder(pq, 'p').forEach(function (origIdx, idx) {
        html += '<button type="button" style="width:100%;text-align:left;padding:14px 16px;font-size:15.5px;font-weight:600;border-radius:12px;border:1.5px solid var(--line,#e5e8eb);background:var(--bg2,#f8f9fa);color:var(--ink,#191f28);cursor:pointer;" onclick="grPPick(' + idx + ', this)">' + (idx + 1) + '. ' + esc(pq.opts[origIdx]) + '</button>';
      });
      html += '</div>';
      html += '<div id="grp-exp" style="display:none;margin-top:14px;padding:13px;border-radius:12px;background:var(--bg2,#f8f9fa);border-left:4px solid var(--blue,#3182f6);font-size:13.5px;line-height:1.6;"></div>';
      html += '<div style="display:flex;gap:8px;margin-top:14px;">';
      html += '<button type="button" style="flex:1;padding:12px;border-radius:12px;border:1.5px solid var(--line,#e5e8eb);background:var(--bg2,#f8f9fa);color:var(--ink,#191f28);font-weight:600;font-size:14px;cursor:pointer;" onclick="grPPrev()">← 이전</button>';
      html += '<button type="button" style="flex:1;padding:12px;border-radius:12px;border:1.5px solid var(--line,#e5e8eb);background:var(--bg2,#f8f9fa);color:var(--ink,#191f28);font-weight:600;font-size:14px;cursor:pointer;" onclick="grPShuffle()">🔀 랜덤</button>';
      html += '<button type="button" style="flex:1;padding:12px;border-radius:12px;border:none;background:var(--blue,#3182f6);color:#fff;font-weight:700;font-size:14px;cursor:pointer;" onclick="grPNext()">다음 →</button>';
      html += '</div>';
      html += '</div>';
    } else {
      var types = ['전체', '동사', '형용사', '명사', '구'];
      var curF = GR_STATE.pFilter || '전체';
      html += '<div class="seg dense wrap" style="margin-bottom:10px;">';
      types.forEach(function (ty) {
        var n = (ty === '전체') ? PREP_PAIRS.length : PREP_PAIRS.filter(function (p) { return p.t === ty; }).length;
        html += '<button type="button" aria-pressed="' + (curF === ty ? 'true' : 'false') + '" onclick="grPrepFilter(\'' + ty + '\')" style="font-size:12.5px;">' + ty + ' ' + n + '</button>';
      });
      html += '</div>';
      var shown = (curF === '전체') ? PREP_PAIRS : PREP_PAIRS.filter(function (p) { return p.t === curF; });
      html += '<div class="card" style="padding:6px 14px 10px;">';
      shown.forEach(function (p) {
        html += '<div class="gr-pair">';
        html += '<div class="gr-pair-w">' + esc(p.w) + '</div>';
        html += '<div class="gr-pair-k">' + esc(p.ko) + '</div>';
        if (p.n) html += '<div class="gr-pair-n">' + esc(p.n) + '</div>';
        html += '</div>';
      });
      html += '</div>';
      html += '<p class="muted" style="margin:10px 2px 0;font-size:12px;line-height:1.5;">뜻만 외우지 말고 <b>동사·전치사 짝</b>을 통째로 기억하세요. 🎯 짝 퀴즈에서 바로 확인할 수 있어요.</p>';
    }
  } else {
    var item = GR_QUIZ[GR_STATE.qi];
    html += '<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--sub,#6b7684);margin-bottom:8px;font-weight:600;">';
    html += '<span>' + (GR_STATE.qi + 1) + ' / ' + GR_QUIZ.length + '</span>';
    html += '<span>정답 ' + GR_STATE.ok + ' · 오답 ' + GR_STATE.bad + '</span>';
    html += '</div>';
    html += '<div class="card" style="padding:18px;">';
    html += '<span class="dday" style="display:inline-block;margin-bottom:10px;">' + esc(item.tag) + '</span>';
    html += '<p class="gr-q" style="font-size:17.5px;">' + esc(item.q) + '</p>';
    html += '<div id="gr-opts" style="display:flex;flex-direction:column;gap:10px;">';
    grOptOrder(item, 'q').forEach(function (origIdx, idx) {
      html += '<button type="button" style="width:100%;text-align:left;padding:14px 16px;font-size:15.5px;font-weight:600;border-radius:12px;border:1.5px solid var(--line,#e5e8eb);background:var(--bg2,#f8f9fa);color:var(--ink,#191f28);cursor:pointer;" onclick="grPick(' + idx + ', this)">' + (idx + 1) + '. ' + esc(item.opts[origIdx]) + '</button>';
    });
    html += '</div>';
    html += '<div id="gr-exp" style="display:none;margin-top:14px;padding:13px;border-radius:12px;background:var(--bg2,#f8f9fa);border-left:4px solid var(--blue,#3182f6);font-size:13.5px;line-height:1.6;"></div>';
    html += '<div style="display:flex;gap:8px;margin-top:14px;">';
    html += '<button type="button" style="flex:1;padding:12px;border-radius:12px;border:1.5px solid var(--line,#e5e8eb);background:var(--bg2,#f8f9fa);color:var(--ink,#191f28);font-weight:600;font-size:14px;cursor:pointer;" onclick="grPrev()">← 이전</button>';
    html += '<button type="button" style="flex:1;padding:12px;border-radius:12px;border:1.5px solid var(--line,#e5e8eb);background:var(--bg2,#f8f9fa);color:var(--ink,#191f28);font-weight:600;font-size:14px;cursor:pointer;" onclick="grShuffle()">🔀 랜덤</button>';
    html += '<button type="button" style="flex:1;padding:12px;border-radius:12px;border:none;background:var(--blue,#3182f6);color:#fff;font-weight:700;font-size:14px;cursor:pointer;" onclick="grNext()">다음 →</button>';
    html += '</div>';
    html += '</div>';
  }
  html += '</div>';
  el('app').innerHTML = html;
  var _wrap = document.getElementById('gr-canvas-wrap');
  if (_wrap) {
    var _cv = document.createElement('canvas');
    _cv.id = 'gr-canvas';
    _cv.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:20;';
    _wrap.appendChild(_cv);
    grSetupCanvas();
  }
};

function GR_RULE_COUNT() {
  var n = 0;
  GR_THEMES.forEach(function (t) { n += (t.rules || []).length; });
  return n;
}

window.grTab = function (t) {
  GR_STATE.tab = t;
  GR_STATE.answered = false;
  GR_STATE.pAnswered = false;
  renderGrammar();
};
window.grToggle = function (id) { GR_STATE.openId = (GR_STATE.openId === id) ? '' : id; renderGrammar(); };
window.grNext = function () { GR_STATE.qi = (GR_STATE.qi + 1) % GR_QUIZ.length; GR_STATE.answered = false; renderGrammar(); };
window.grPrev = function () { GR_STATE.qi = (GR_STATE.qi - 1 + GR_QUIZ.length) % GR_QUIZ.length; GR_STATE.answered = false; renderGrammar(); };
window.grShuffle = function () {
  for (var i = GR_QUIZ.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var tmp = GR_QUIZ[i]; GR_QUIZ[i] = GR_QUIZ[j]; GR_QUIZ[j] = tmp;
  }
  GR_STATE.qi = 0; GR_STATE.answered = false; renderGrammar();
};
window.grPick = function (idx, btn) {
  if (GR_STATE.answered) return;
  GR_STATE.answered = true;
  var item = GR_QUIZ[GR_STATE.qi];
  var order = grOptOrder(item, 'q');
  var ansPos = order.indexOf(item.ans);   /* 화면에서 정답이 몇 번인지 */
  var btns = document.querySelectorAll('#gr-opts button');
  if (idx === ansPos) {
    btn.style.background = '#e6fcf5'; btn.style.borderColor = '#0ca678'; btn.style.color = '#0ca678';
    GR_STATE.ok++;
  } else {
    btn.style.background = '#fff5f5'; btn.style.borderColor = '#f03e3e'; btn.style.color = '#f03e3e';
    if (btns[ansPos]) {
      btns[ansPos].style.background = '#e6fcf5'; btns[ansPos].style.borderColor = '#0ca678'; btns[ansPos].style.color = '#0ca678';
    }
    GR_STATE.bad++;
  }
  var exp = document.getElementById('gr-exp');
  if (exp) { exp.innerHTML = '<b>해설:</b> ' + esc(grExpRemap(item.exp, order)); exp.style.display = 'block'; }
};

/* ---------- 🔗 전치사 짝맞추기 ---------- */
window.grPrepMode = function (m) {
  GR_STATE.pMode = (m === 'quiz') ? 'quiz' : 'list';
  GR_STATE.pAnswered = false;
  renderGrammar();
};
window.grPrepFilter = function (f) { GR_STATE.pFilter = f || '전체'; renderGrammar(); };
window.grPNext = function () { GR_STATE.pqi = (GR_STATE.pqi + 1) % PREP_QUIZ.length; GR_STATE.pAnswered = false; renderGrammar(); };
window.grPPrev = function () { GR_STATE.pqi = (GR_STATE.pqi - 1 + PREP_QUIZ.length) % PREP_QUIZ.length; GR_STATE.pAnswered = false; renderGrammar(); };
window.grPShuffle = function () {
  for (var i = PREP_QUIZ.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var tmp = PREP_QUIZ[i]; PREP_QUIZ[i] = PREP_QUIZ[j]; PREP_QUIZ[j] = tmp;
  }
  GR_STATE.pqi = 0; GR_STATE.pAnswered = false; renderGrammar();
};
window.grPPick = function (idx, btn) {
  if (GR_STATE.pAnswered) return;
  GR_STATE.pAnswered = true;
  var item = PREP_QUIZ[GR_STATE.pqi];
  var order = grOptOrder(item, 'p');
  var ansPos = order.indexOf(item.ans);
  var btns = document.querySelectorAll('#grp-opts button');
  if (idx === ansPos) {
    btn.style.background = '#e6fcf5'; btn.style.borderColor = '#0ca678'; btn.style.color = '#0ca678';
    GR_STATE.pok++;
  } else {
    btn.style.background = '#fff5f5'; btn.style.borderColor = '#f03e3e'; btn.style.color = '#f03e3e';
    if (btns[ansPos]) {
      btns[ansPos].style.background = '#e6fcf5'; btns[ansPos].style.borderColor = '#0ca678'; btns[ansPos].style.color = '#0ca678';
    }
    GR_STATE.pbad++;
  }
  var exp = document.getElementById('grp-exp');
  if (exp) {
    exp.innerHTML = '<b>정답:</b> ' + esc(item.opts[item.ans]) + '<br><b>해석:</b> ' + esc(item.ka)
      + '<br><b>해설:</b> ' + esc(grExpRemap(item.exp, order));
    exp.style.display = 'block';
  }
};


/* ===== 지원 대학별 실전 정보 (김영편입 출제경향·경쟁률·시험장 팁 통합) ===== */
var UNI_LIST = [
  {
    name: "1. 국민대 (경영학부 · 지원완료)",
    badge: "12/20 (일)",
    items: [
      ["2027 경쟁률", "학사 경영 4명 모집 / 130명 지원 → 32.50:1 (김영 모의지원 5.50:1 · 작년 38.75:1 대비 하락)"],
      ["고사장 발표", "12월 16일(수) 14:00 입학처 홈페이지"],
      ["전형 & 배수", "1단계 영어 100%(학사 무려 15배수!) → 2단계 1단계 70% + 전적대 30%(기본 200점+백분위 100점 → 감점 극소)"],
      ["시험 구성", "40문항 60분 (객관식 4지선다) · 어휘·문법·논리·독해 균형 출제"],
      ["작년 공식 추합", "학사 경영 4명 모집 → 충원예비 29번까지 합격! (공식 PDF)"],
      ["시험장 팁", "파본검사 없음 · 시험 시작 후 OMR 인적사항 작성 · 컴싸 배부 + 수정테이프 사용 가능 · 아날로그 시계만 가능"]
    ]
  },
  {
    name: "2. 건국대 (경영학과 · 지원완료)",
    badge: "12/24 (목)",
    items: [
      ["2027 경쟁률", "학사 경영 5명 모집 / 183명 지원 → 36.60:1 (김영 모의지원 6.33:1 · 작년 49.67:1 대비 대폭 하락)"],
      ["2026 출제경향", "40문항 60분 · C1·C2 어휘 18.8% · 3점 고배점 어법 3문항 & 역접(but/although/부정) 반전 문항이 당락 가름"],
      ["시험장 팁", "파본검사 없음 · 수정테이프 사용 가능 · 시험지는 끝나고 회수해 감"]
    ]
  },
  {
    name: "3. 경희대 (Hospitality경영 · 지원완료)",
    badge: "12/25 (금)",
    items: [
      ["전형 & 경쟁률", "1단계 없이 최종 선발 (필답 90% + 토익 10%) · 2027 경쟁률 13.67:1 (3명/41명, 김영 모의지원 2.33:1)"],
      ["2026 출제경향", "40문항 90분 · 어휘 7문항(18%)·빈칸/논리 7문항·독해 26문항 · 동의어 고비중 + C1·C2 어휘 21.8%"],
      ["시험장 팁", "수정테이프 사용 불가! (실수 시 OMR 전체 교체) · 파본검사 있음 · 회기역 교통체증 심해 1시간 전 도착 권장"]
    ]
  },
  {
    name: "4. 숭실대 (사학과 · 지원완료)",
    badge: "1/5 (화)",
    items: [
      ["2027 경쟁률", "학사 사학과 1명 모집 / 34명 지원 → 34.00:1 (김영 모의지원 2.00:1)"],
      ["출제 경향", "40문항 60분 · C1·C2 어휘 18.3%로 상대적으로 평이 · 앞 1~10번 어휘·문법 만점 확보 후 중반 2~3점 독해 싸움"],
      ["작년 공식 추합", "학사 전체 충원 415%이나 사학과(1명)는 작년 예비 0명(공란) → 최초합 목표"],
      ["시험장 팁", "수정테이프 사용 가능 · A/B형 구분 없고 책상 간격 좁은 편 (집중력 유지 필수)"]
    ]
  },
  {
    name: "5. 인하대 (영미유럽인문융합 · 지원완료)",
    badge: "1/8 (금) 15:00",
    items: [
      ["2027 전형 & 경쟁률", "1단계 필기 100%(올해 10배수 확대!) → 2단계 필기 70% + 전적대 30%(최고30~최저27점, 3점 차) · 김영 모의지원 0.67:1 · 마감 전날 학사 전체 7.24:1"],
      ["시험 구성", "인문 영어 40문항 70점 · 80분 진행 · 어휘·논리·장문 독해 중심"],
      ["전략 포인트", "1단계 10배수 통과 후 2단계 동점자 처리도 영어 필기 성적 > 고배점 문항 다득점 순이라 영어가 절대적"]
    ]
  },
  {
    name: "6. 중앙대 (경영학부 경영 · 지원완료)",
    badge: "1/10 (일)",
    items: [
      ["2027 경쟁률", "학사 경영 15명 모집 / 252명 지원 → 16.80:1 (김영 모의지원 1.67:1)"],
      ["2026 출제경향", "40문항 60분 · 지원 대학 중 C1·C2 고급 어휘 비중 최고(23.7%) · 동의어 6~7문항 + 고난도 논리·장문 독해"],
      ["시험장 팁", "310관(100주년기념관) 등 대형 강의실 · 수정테이프 사용 가능 · 시험 후 수험표 회수 & 전자기기 보안봉투 밀봉(개봉 검사)"],
      ["전략 포인트", "단어장의 고난도 어휘와 회화/관용표현 집중 복습"]
    ]
  },
  {
    name: "⏳ 세종대 (접수 고민 중)",
    badge: "12/14 10시 ~ 12/17 17시",
    items: [
      ["시험일 & 전형", "1월 4일(일) · 학사편입은 서류 없이 필답 100% · 40~50문항 60분"],
      ["경쟁률 참고", "작년 학사 경상계열 28.25:1 / 호텔관광 27.00:1 · C1·C2 어휘 23.3% (고난도)"],
      ["결정 기준", "12/17(목) 14:00 실시간 경쟁률 확인 후 숭실대(1/5) 전날 보험으로 넣을지 결정"]
    ]
  },
  {
    name: "⏳ 동국대 (접수 예정)",
    badge: "12/21 ~ 12/23 접수 · 1/10 시험",
    items: [
      ["경쟁률 참고", "작년 서울 학사 인문 평균 26.86:1 · 2025 학사 충원율 경영 100%·경제 66.7% · C1·C2 어휘 20.5%"],
      ["주의사항", "중앙대와 시험일(1/10)이 같으므로 오전/오후 시험 시간대 겹침 여부 확인 필수"]
    ]
  }
];

window.renderUniInfo = function () {
  UI.screen = 'uni';
  UI.answered = false;
  UI.nextFn = null;
  clearActionBar();
  setBack(renderHome);
  noteNav('uni');

  var html = '';
  html += bannerHtml('🎒', 'info', '<b>시험장 필수템:</b> 수험표, 실물 신분증(모바일X), 아날로그 손목시계, 수정테이프, 검정 볼펜·컴싸');
  UNI_LIST.forEach(function (u) {
    html += '<div class="card" style="padding:16px;margin-bottom:10px;">';
    html += '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">';
    html += '<b style="font-size:15.5px;">' + esc(u.name) + '</b>';
    /* D-day는 하드코딩하지 않고 헤더와 같은 계산(examDayDiff)으로 그때그때 구해요 */
    var badge = u.badge;
    var examHit = null;
    ['국민대', '건국대', '경희대', '숭실대', '인하대', '중앙대'].forEach(function (nm) {
      if (u.name.indexOf(nm) !== -1) examHit = examByName(nm);
    });
    if (examHit) {
      var dd = examDayDiff(examHit.date, new Date());
      var dlabel = dd > 0 ? 'D-' + dd : (dd === 0 ? 'D-Day' : '시험 종료');
      badge = /D-\d+/.test(badge) ? badge.replace(/D-\d+/, dlabel) : badge + ' · ' + dlabel;
    }
    html += '<span class="dday" style="font-size:11px;white-space:nowrap;">' + esc(badge) + '</span>';
    html += '</div>';
    u.items.forEach(function (row) {
      html += '<div style="margin-bottom:8px;font-size:13.5px;line-height:1.5;">';
      html += '<span style="font-weight:700;color:var(--blue,#3182f6);margin-right:6px;">' + esc(row[0]) + '</span>';
      html += '<span>' + esc(row[1]) + '</span>';
      html += '</div>';
    });
    html += '</div>';
  });
  el('app').innerHTML = html;
};


/* ---------- 🎧 집중 사운드 칸 (아침·딥집중·브금·마무리·빗소리·장작·시험장) ---------- */
(function () {
  var TRACKS = [
    { id: 'off', icon: '🎧', label: '사운드 끄기', type: 'off' },
    { id: 'morning', icon: '☀️', label: '아침 힘내기 (5곡)', type: 'list', srcs: ['bgm/morning_1.mp3','bgm/morning_2.mp3','bgm/morning_3.mp3','bgm/morning_4.mp3','bgm/morning_5.mp3'] },
    { id: 'deep', icon: '🎯', label: '딥 집중 (5곡)', type: 'list', srcs: ['bgm/deep_1.mp3','bgm/deep_2.mp3','bgm/deep_3.mp3','bgm/deep_4.mp3','bgm/deep_5.mp3'] },
    { id: 'chill', icon: '🎵', label: '기분 좋은 브금 (7곡)', type: 'list', srcs: ['bgm/happy_1.mp3','bgm/happy_2.mp3','bgm/happy_3.mp3','bgm/happy_4.mp3','bgm/happy_5.mp3','bgm/happy_6.mp3','focus_bgm.mp3'] },
    { id: 'classic', icon: '🎼', label: '클래식 (21곡)', type: 'list', srcs: ['bgm/mozart_1.mp3','bgm/mozart_2.mp3','bgm/classic_1.mp3','bgm/classic_2.mp3','bgm/classic_3.mp3','bgm/classic_4.mp3','bgm/vivaldi_spring.mp3','bgm/vivaldi_summer.mp3','bgm/vivaldi_autumn.mp3','bgm/vivaldi_winter.mp3','bgm/classic2_1.mp3','bgm/classic2_2.mp3','bgm/classic2_3.mp3','bgm/classic2_4.mp3','bgm/classic2_5.mp3','bgm/classic2_6.mp3','bgm/classic2_7.mp3','bgm/classic2_8.mp3','bgm/classic2_9.mp3','bgm/classic2_10.mp3','bgm/classic2_11.mp3'] },
    { id: 'lofi', icon: '🎹', label: '잔잔한 로파이 (6곡)', type: 'list', srcs: ['bgm/lofi_1.mp3','bgm/lofi_2.mp3','bgm/lofi_3.mp3','bgm/lofi_4.mp3','bgm/lofi_5.mp3','bgm/lofi_6.mp3'] },
    { id: 'evening', icon: '🌙', label: '하루 마무리 (5곡)', type: 'list', srcs: ['bgm/evening_1.mp3','bgm/evening_2.mp3','bgm/evening_3.mp3','bgm/evening_4.mp3','bgm/evening_5.mp3'] },
    { id: 'rain', icon: '🌧️', label: '빗소리', type: 'rain' },
    { id: 'fire', icon: '🔥', label: '장작 타는 소리', type: 'fire' },
    { id: 'exam', icon: '📝', label: '시험장 소리', type: 'exam' }
  ];
  var curId = 'off';
  var ctx = null, master = null, nodes = [], timers = [], bgmAudio = null, gapTimer = null;

  function getCtx() {
    if (!ctx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.28;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function stopAll() {
    stopBgmAudio();
    if (gapTimer) { clearTimeout(gapTimer); gapTimer = null; }
    try { if (typeof bgmAudio !== 'undefined' && bgmAudio) { bgmAudio.pause(); bgmAudio.onended = null; bgmAudio = null; } } catch (e) {}
    if (typeof BGM_PLAYER !== 'undefined' && BGM_PLAYER) { try { BGM_PLAYER.pause(); } catch (e) {} }
    timers.forEach(function (t) { clearInterval(t); clearTimeout(t); });
    timers = [];
    nodes.forEach(function (n) { try { if (n.stop) n.stop(); n.disconnect(); } catch (e) {} });
    nodes = [];
  }

  /* 끊김 방지: 곡을 통째로 받아(블롭) 재생해요 — 재생 도중 네트워크를 다시 타지 않아요.
   * 다음 곡도 미리 받아 두고, 끝나면 바로 이어 붙여요. */
  var BGM_URL = {};
  function bgmLoad(src) {
    if (BGM_URL[src]) return BGM_URL[src];
    BGM_URL[src] = fetch(src).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    }).then(function (b) {
      return URL.createObjectURL(b);
    }).catch(function () { return src; });
    return BGM_URL[src];
  }
  /* iOS는 사용자 제스처로 한 번 재생을 시작한 '그 오디오 요소'만 계속 재생을 허용해요.
   * 그래서 곡마다 새 Audio를 만들지 않고, 요소 하나를 두고 src만 갈아 끼워요. */
  /* 곡 사이가 끊기지 않게 Web Audio로 미리 디코딩해 두고, 다음 곡을 정확한 시각에 붙여 재생해요.
   * (예전엔 Audio 요소의 src를 갈아 끼워 곡 사이에 버퍼링 같은 공백이 생겼어요.) */
  var BGM = { buf: {}, gain: null, src: null, timer: null, pre: null, order: [], at: 0, stopAt: 0, seedHour: -1, loading: {} };

  function bgmCtx() {
    try { return getCtx(); } catch (e) { return null; }
  }
  function bgmOut(c) {
    if (!BGM.gain) {
      BGM.gain = c.createGain();
      BGM.gain.gain.value = 0.42;
      BGM.gain.connect(c.destination);
    }
    return BGM.gain;
  }
  function loadBuf(url) {
    if (BGM.buf[url]) return Promise.resolve(BGM.buf[url]);
    if (BGM.loading[url]) return BGM.loading[url];
    var c = bgmCtx();
    if (!c) return Promise.reject(new Error('no audio ctx'));
    BGM.loading[url] = fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.arrayBuffer();
    }).then(function (ab) {
      return new Promise(function (res, rej) {
        c.decodeAudioData(ab, function (b) { BGM.buf[url] = b; res(b); }, rej);
      });
    }).catch(function (e) { delete BGM.loading[url]; throw e; });
    return BGM.loading[url];
  }

  /* 한 시간마다 순서를 새로 섞어서 같은 곡이 계속 반복되지 않게 해요. */
  function buildOrder(list) {
    var hour = Math.floor(Date.now() / 3600000);
    BGM.seedHour = hour;
    var pool = list.slice();
    var out = [];
    /* 섞기 (같은 곡이 연달아 나오지 않게) */
    while (pool.length) {
      var k = Math.floor(Math.random() * pool.length);
      if (out.length && pool.length > 1 && pool[k] === out[out.length - 1]) {
        k = (k + 1) % pool.length;
      }
      out.push(pool.splice(k, 1)[0]);
    }
    BGM.order = out;
    BGM.at = 0;
  }
  function nextUrl(list) {
    var hour = Math.floor(Date.now() / 3600000);
    if (!BGM.order.length || BGM.seedHour !== hour) buildOrder(list);
    var u = BGM.order[BGM.at % BGM.order.length];
    BGM.at = (BGM.at + 1) % BGM.order.length;
    return u;
  }

  function stopBgmAudio() {
    if (BGM.timer) { clearTimeout(BGM.timer); BGM.timer = null; }
    if (BGM.pre) { clearTimeout(BGM.pre); BGM.pre = null; }
    if (BGM.el) { try { BGM.el.pause(); BGM.el.onended = null; } catch (e) {} }
    BGM.fail = 0;
    if (BGM.src) {
      try { BGM.src.onended = null; BGM.src.stop(); } catch (e) {}
      BGM.src = null;
    }
    BGM.stopAt = 0;
  }

  function startPlaylist(srcs) {
    stopBgmAudio();
    var list = srcs.slice();
    if (!list.length) return;
    /* 기기 호환을 위해 오디오 요소 방식으로 먼저 재생해요 (Web Audio 디코딩이 막히는 기기가 있어요) */
    try { startHtmlPlaylist(list); return; } catch (e) {}
    var c = bgmCtx();
    if (!c) return;
    try { if (c.state === 'suspended') c.resume(); } catch (e) {}
    bgmOut(c);
    /* 곡을 전부 미리 디코딩하면 메모리가 터져서(곡당 30MB) 끊겨요.
     * 지금 곡만 디코딩하고, 다음 곡은 흐르는 동안 미리 받아 둬요. */
    /* (loadBuf는 필요한 순간에만 불러요) */

    var seq = 0;
    function schedule(url, when) {
      if (curId === 'off') return;
      loadBuf(url).then(function (buf) {
        if (curId === 'off') return;
        var cc = bgmCtx(); if (!cc) return;
        var s2 = cc.createBufferSource();
        s2.buffer = buf;
        s2.connect(bgmOut(cc));
        var at = Math.max(when, cc.currentTime + 0.06);
        try { s2.start(at); } catch (e) { s2.start(); at = cc.currentTime; }
        BGM.src = s2;
        /* 메모리: 지금 곡 + 다음 곡 버퍼만 남겨요 */
        (function () {
          var keys = Object.keys(BGM.buf);
          if (keys.length > 3) {
            keys.forEach(function (k) {
              if (k !== url && k !== BGM.order[BGM.at % BGM.order.length]) delete BGM.buf[k];
            });
          }
        })();
        BGM.stopAt = at + buf.duration;
        window.__bgmNow = { at: BGM.stopAt, url: url, seq: seq };
        /* 끝나기 1.2초 전에 다음 곡을 예약해 붙여요 */
        var lead = Math.max(1200, Math.min(4000, (BGM.stopAt - cc.currentTime) * 1000 - 1200));
        if (BGM.timer) clearTimeout(BGM.timer);
        BGM.timer = setTimeout(function () {
          if (curId === 'off') return;
          schedule(nextUrl(list), BGM.stopAt);
        }, Math.max(200, lead));
        seq++;
        /* 다음 곡은 이 곡이 60%쯤 흐를 때 미리 디코딩해요 (메모리 절약 + 무끊김) */
        if (BGM.pre) { clearTimeout(BGM.pre); BGM.pre = null; }
        var remainMs = Math.max(0, (BGM.stopAt - cc.currentTime) * 1000);
        BGM.pre = setTimeout(function () {
          if (curId === 'off') return;
          var nu = BGM.order[BGM.at % BGM.order.length];
          loadBuf(nu).catch(function () {});
        }, Math.max(500, remainMs * 0.6));
      }).catch(function () {
        if (curId === 'off') return;
        /* Web Audio가 막히는 기기(iOS 등)면 오디오 요소 방식으로 넘어가요 */
        BGM.fail = (BGM.fail || 0) + 1;
        if (BGM.fail >= 1) { startHtmlPlaylist(list); return; }
        BGM.timer = setTimeout(function () {
          if (curId === 'off') return;
          schedule(nextUrl(list), 0);
        }, 1000);
      });
    }
    var first = nextUrl(list);
    schedule(first, 0);
  }

  /* 폴백: 오디오 요소 하나로 곡을 이어 재생 (Web Audio가 안 되는 기기용) */
  function startHtmlPlaylist(list) {
    stopBgmAudio();
    var a = bgmPlayerEl();
    var i = 0, nextBlob = null, lastPlayed = null;
    /* 한 바퀴 돌면 순서를 다시 섞어서 같은 순서로 반복되지 않게 해요 */
    var queue = list.slice();
    function shuffle(arr) {
      for (var k = arr.length - 1; k > 0; k--) {
        var j = Math.floor(Math.random() * (k + 1));
        var tmp = arr[k]; arr[k] = arr[j]; arr[j] = tmp;
      }
      return arr;
    }
    function nextSrc() {
      if (i >= queue.length) { queue = shuffle(list.slice()); i = 0; }
      var v = queue[i]; i++;
      if (queue.length > 1 && v === lastPlayed) { v = queue[i % queue.length]; i++; }
      lastPlayed = v;
      return v;
    }
    bgmAudio = a;
    var curBlobUrl = null;
    function load(u) {
      return fetch(u).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);   /* 404 HTML을 음원으로 재생 시도하지 않게 */
        return r.blob();
      }).then(function (b) { return URL.createObjectURL(b); })
        .catch(function () { return u; });
    }
    function play(u) {
      if (curId === 'off') return;
      var prevBlobUrl = curBlobUrl;
      curBlobUrl = (typeof u === 'string' && u.indexOf('blob:') === 0) ? u : null;
      try { a.src = u; } catch (e) {}
      if (prevBlobUrl && prevBlobUrl !== curBlobUrl) {
        try { URL.revokeObjectURL(prevBlobUrl); } catch (e) {}   /* 다 쓴 곡의 blob 해제 */
      }
      window.__bgmNow = a;
      var pr = a.play();
      if (pr && pr.catch) pr.catch(function (er) { toast('재생 실패: ' + ((er && er.name) || 'blocked')); });
      a.onerror = function () { toast('음원 오류 ' + ((a.error && a.error.code) || '?')); };
      var nx = nextSrc();
      nextBlob = null;
      load(nx).then(function (v) { nextBlob = v; });
    }
    a.onended = function () {
      if (curId === 'off') return;
      if (nextBlob) { play(nextBlob); return; }
      load(nextSrc()).then(play);
    };
    /* 재생이 시작되지 않았으면(자동재생 차단) 안내 */
    setTimeout(function () {
      if (curId === 'off') return;
      if (!a.currentTime && a.paused) { /* 자동재생 차단은 조용히 넘어가요 */ }
    }, 1200);
    /* 첫 곡은 클릭(사용자 제스처) 안에서 바로 재생해야 모바일이 막지 않아요 */
    play(nextSrc());
  }
  function bgmPlayerEl() {
    if (!BGM.el) {
      BGM.el = new Audio();
      BGM.el.preload = 'auto';
      BGM.el.setAttribute('playsinline', '');
      BGM.el.volume = 0.42;
    }
    return BGM.el;
  }

  function makeNoiseBuffer(c, seconds, brown) {
    var len = Math.floor(c.sampleRate * seconds);
    var buf = c.createBuffer(1, len, c.sampleRate);
    var d = buf.getChannelData(0), last = 0;
    for (var i = 0; i < len; i++) {
      var w = Math.random() * 2 - 1;
      if (brown) {
        d[i] = (last + 0.025 * w) / 1.025;
        last = d[i];
        d[i] *= 2.2;
      } else {
        d[i] = w;
      }
    }
    return buf;
  }

  function startRain() {
    var c = getCtx(); if (!c) return;
    var src = c.createBufferSource();
    src.buffer = makeNoiseBuffer(c, 3, true); src.loop = true;
    var f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 700;
    var g = c.createGain(); g.gain.value = 0.5;
    src.connect(f); f.connect(g); g.connect(master);
    src.start();
    nodes.push(src, f, g);
  }

  function startFire() {
    var c = getCtx(); if (!c) return;
    // Warm low flame rumble
    var src = c.createBufferSource();
    src.buffer = makeNoiseBuffer(c, 3, true); src.loop = true;
    var lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 260;
    var g = c.createGain(); g.gain.value = 0.65;
    src.connect(lp); lp.connect(g); g.connect(master);
    src.start();
    nodes.push(src, lp, g);
    // Random wood crackles
    function crackle() {
      if (curId !== 'fire') return;
      var burstLen = Math.floor(c.sampleRate * (0.012 + Math.random() * 0.028));
      var b = c.createBuffer(1, burstLen, c.sampleRate);
      var dd = b.getChannelData(0);
      for (var i = 0; i < burstLen; i++) dd[i] = (Math.random() * 2 - 1) * Math.exp(-i / (burstLen * 0.28));
      var bs = c.createBufferSource(); bs.buffer = b;
      var bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400 + Math.random() * 2400; bp.Q.value = 1.6;
      var bg = c.createGain(); bg.gain.value = 0.25 + Math.random() * 0.45;
      bs.connect(bp); bp.connect(bg); bg.connect(master);
      bs.start();
      timers.push(setTimeout(crackle, 90 + Math.random() * 680));
    }
    crackle();
  }

  function startExamHall() {
    var c = getCtx(); if (!c) return;
    // Quiet exam room air
    var room = c.createBufferSource();
    room.buffer = makeNoiseBuffer(c, 3, true); room.loop = true;
    var lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320;
    var rg = c.createGain(); rg.gain.value = 0.22;
    room.connect(lp); lp.connect(rg); rg.connect(master);
    room.start();
    nodes.push(room, lp, rg);

    // Soft wall clock tick every 1s
    timers.push(setInterval(function () {
      if (curId !== 'exam') return;
      var osc = c.createOscillator(), og = c.createGain();
      osc.type = 'triangle'; osc.frequency.value = 950;
      og.gain.setValueAtTime(0.035, c.currentTime);
      og.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.025);
      osc.connect(og); og.connect(master);
      osc.start(); osc.stop(c.currentTime + 0.03);
    }, 1000));

    // Pencil scribble & occasional paper flip
    function pencilOrPage() {
      if (curId !== 'exam') return;
      var isPage = Math.random() < 0.22;
      var dur = isPage ? 0.24 : (0.07 + Math.random() * 0.14);
      var len = Math.floor(c.sampleRate * dur);
      var b = c.createBuffer(1, len, c.sampleRate);
      var dd = b.getChannelData(0);
      for (var i = 0; i < len; i++) {
        var env = Math.sin(Math.PI * i / len);
        dd[i] = (Math.random() * 2 - 1) * env;
      }
      var bs = c.createBufferSource(); bs.buffer = b;
      var bp = c.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = isPage ? 1900 : (2600 + Math.random() * 1100);
      bp.Q.value = isPage ? 0.8 : 2.2;
      var bg = c.createGain(); bg.gain.value = isPage ? 0.14 : (0.08 + Math.random() * 0.09);
      bs.connect(bp); bp.connect(bg); bg.connect(master);
      bs.start();
      timers.push(setTimeout(pencilOrPage, isPage ? (1400 + Math.random() * 2000) : (180 + Math.random() * 650)));
    }
    pencilOrPage();
  }

  /* 연속 듣기를 시작할 때 브금을 끄는 데 쓰는 손잡이 — 이미 꺼져 있으면 토스트도 안 띄워요 */
  window.__bgmStop = function () {
    if (curId === 'off') return;
    selectTrack('off');
  };

  function updateBtn() {
    var b = document.getElementById('btn-bgm');
    if (!b) return;
    var t = TRACKS.filter(function (x) { return x.id === curId; })[0] || TRACKS[0];
    b.textContent = t.icon;
    b.style.background = curId === 'off' ? '' : 'rgba(49,130,246,0.12)';
  }

  function selectTrack(id) {
    try {
      curId = id;
      stopAll();
      var t = TRACKS.filter(function (x) { return x.id === id; })[0] || TRACKS[0];
      if (t.type === 'list') startPlaylist(t.srcs);
      else if (t.type === 'rain') startRain();
      else if (t.type === 'fire') startFire();
      else if (t.type === 'exam') startExamHall();
      updateBtn();
      /* 토스트 없이 조용히 전환해요 */
    } catch (e) {
      toast('브금 오류: ' + ((e && e.message) || e));
    }
  }

  window.toggleFocusBgm = function () {
    var old = document.getElementById('bgm-mini-panel');
    if (old) { old.remove(); return; }
    var p = document.createElement('div');
    p.id = 'bgm-mini-panel';
    p.style.cssText = 'position:fixed;top:56px;right:12px;z-index:9990;width:210px;background:var(--card,#fff);color:var(--ink,#191f28);border:1px solid var(--line,#e5e8eb);border-radius:16px;padding:8px;box-shadow:0 12px 30px rgba(0,0,0,0.18);';
    var h = '<div style="font-size:11.5px;font-weight:700;color:var(--sub,#6b7684);padding:4px 8px 6px;">🎧 집중 사운드 선택</div>';
    TRACKS.forEach(function (t) {
      var active = t.id === curId;
      h += '<button type="button" data-tid="' + t.id + '" style="width:100%;display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;border:none;background:' + (active ? 'rgba(49,130,246,0.12)' : 'transparent') + ';color:' + (active ? '#3182f6' : 'var(--ink,#191f28)') + ';font-size:13px;font-weight:' + (active ? '700' : '600') + ';cursor:pointer;text-align:left;">';
      h += '<span>' + t.icon + '</span><span>' + t.label + '</span></button>';
    });
    h += '<div style="height:1px;background:var(--line,#e5e8eb);margin:6px 4px;"></div>';
    h += '<button type="button" data-cred="1" style="width:100%;display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;border:none;background:transparent;color:var(--sub,#6b7684);font-size:12px;font-weight:600;cursor:pointer;text-align:left;"><span>🎼</span><span>음원 출처</span></button>';
    p.innerHTML = h;
    document.body.appendChild(p);
    setTimeout(function () {
      function outside(e) {
        if (!p.contains(e.target) && e.target.id !== 'btn-bgm') {
          p.remove();
          document.removeEventListener('click', outside);
        }
      }
      document.addEventListener('click', outside);
    }, 20);
    p.querySelectorAll('[data-tid]').forEach(function (btn) {
      btn.onclick = function () {
        var tid = btn.getAttribute('data-tid');
        p.remove();
        selectTrack(tid);
      };
    });
    var credBtn = p.querySelector('[data-cred]');
    if (credBtn) credBtn.onclick = function () { p.remove(); window.showBgmCredits(); };
  };

  /* ---------- 🎼 음원 출처 (클래식 추가분은 대부분 위키미디어 공용 퍼블릭 도메인/CC0 연주) ---------- */
  var BGM_CREDITS = [
    ['짐노페디 1번', '에릭 사티 · 마이클 로크(기타)', '퍼블릭 도메인', 'https://commons.wikimedia.org/wiki/File:Satie_Gymnopedie_No_1_performed_by_Michael_Laucke.flac'],
    ['짐노페디 3번', '에릭 사티 · 마이클 로크(기타)', '퍼블릭 도메인', 'https://commons.wikimedia.org/wiki/File:Satie_Gymnopedie_No_3_performed_by_Michael_Laucke.flac'],
    ['달빛(클레르 드 륀)', '드뷔시', '퍼블릭 도메인', 'https://commons.wikimedia.org/wiki/File:Clair_de_Lune_by_Claude_Debussy_(1905,_piano_solo).opus'],
    ['월광 소나타 1악장', '베토벤 · 폴 핏먼(피아노), Musopen', '퍼블릭 도메인', 'https://commons.wikimedia.org/wiki/File:Ludwig_van_Beethoven_-_sonata_no._14_in_c_sharp_minor_%27moonlight%27,_op._27_no._2_-_i._adagio_sostenuto.ogg'],
    ['G선상의 아리아', '바흐 · 미 공군 밴드 Air Force Strings', '퍼블릭 도메인', 'https://commons.wikimedia.org/wiki/File:Air_-_Air_Force_Strings_-_United_States_Air_Force_Band.mp3'],
    ['전주곡 1번 다장조 BWV 846', '바흐 · 이시자카 기미코(피아노)', 'CC0', 'https://commons.wikimedia.org/wiki/File:Kimiko_Ishizaka_-_Bach_-_Well-Tempered_Clavier,_Book_1_-_01_Prelude_No._1_in_C_major,_BWV_846.ogg'],
    ['아침(페르 귄트)', '그리그 · Musopen Symphony Orchestra', '퍼블릭 도메인', 'https://commons.wikimedia.org/wiki/File:Musopen_-_Morning.ogg'],
    ['트로이메라이', '슈만 · Musopen', '퍼블릭 도메인', 'https://commons.wikimedia.org/wiki/File:Robert_Schumann_-_scenes_from_childhood,_op._15_-_vii._dreaming.ogg'],
    ['캐논', '파헬벨 · 케빈 맥클라우드', 'CC BY 3.0', 'https://commons.wikimedia.org/wiki/File:Canon_in_D_Major_(ISRC_USUAN1100301).mp3'],
    ['왈츠 Op.39 15번', '브람스 · eldüendesüarez(피아노)', 'CC BY-SA 4.0', 'https://commons.wikimedia.org/wiki/File:Brahms_-_Waltz_in_A-flat_Op-39_No-15_(Piano_Performance_by_eld%C3%BCendes%C3%BCarez).wav'],
    ['헝가리 무곡 1번', '브람스 · 미 공군 밴드 Strolling Strings', '퍼블릭 도메인', 'https://commons.wikimedia.org/wiki/File:Hungarian_Dance_No._1_-_Strolling_Strings_-_United_States_Air_Force_Band.mp3'],
    ['잔잔한 로파이 1~6', '이 앱을 위해 새로 만든 곡', '', '']
  ];

  window.showBgmCredits = function () {
    var old = document.getElementById('bgm-cred-modal');
    if (old) { old.remove(); return; }
    var rows = BGM_CREDITS.map(function (c) {
      var line = '<div style="padding:7px 0;border-bottom:1px solid var(--line,#eceff2);">'
        + '<div style="font-size:13px;font-weight:700;">' + c[0] + '</div>'
        + '<div style="font-size:11.5px;color:var(--sub,#6b7684);line-height:1.5;">' + c[1]
        + (c[2] ? ' · ' + c[2] : '') + '</div>'
        + (c[3] ? '<a href="' + c[3] + '" target="_blank" rel="noopener" style="font-size:10.5px;color:#3182f6;word-break:break-all;">원본 보기</a>' : '')
        + '</div>';
      return line;
    }).join('');
    var wrap = document.createElement('div');
    wrap.id = 'bgm-cred-modal';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:9995;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;padding:18px;';
    wrap.innerHTML = '<div style="width:100%;max-width:420px;max-height:78vh;overflow:auto;background:var(--card,#fff);color:var(--ink,#191f28);border-radius:18px;padding:18px 18px 10px;box-shadow:0 18px 40px rgba(0,0,0,0.25);">'
      + '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">'
      + '<div style="font-size:15px;font-weight:800;">🎼 음원 출처</div>'
      + '<button type="button" id="bgm-cred-close" style="border:none;background:none;font-size:19px;line-height:1;color:var(--sub,#6b7684);cursor:pointer;">✕</button></div>'
      + '<p style="font-size:11.5px;color:var(--sub,#6b7684);line-height:1.55;margin:0 0 6px;">새로 넣은 클래식은 위키미디어 공용의 연주를 64kbps로 줄여 담았고, 표기된 라이선스를 따릅니다. 원곡 작곡가는 모두 퍼블릭 도메인입니다.</p>'
      + rows + '<div style="height:8px;"></div></div>';
    wrap.onclick = function (e) { if (e.target === wrap) wrap.remove(); };
    document.body.appendChild(wrap);
    var cb = document.getElementById('bgm-cred-close');
    if (cb) cb.onclick = function () { wrap.remove(); };
  };
})();


/* ---------- ⏱️ 집중 타이머 (15분 → 25분 → 50분 → 끄기 + 이탈 감지) ---------- */
(function () {
  var presets = [0, 15, 25, 50];
  var pIdx = 0;
  var leftSec = 0;
  var iv = null;
  var awayCount = 0;
  var hiddenAt = 0;
  function fmtT(sec) {
    var m = Math.floor(sec / 60), sc = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (sc < 10 ? '0' : '') + sc;
  }
  function paintTimer() {
    var b = document.getElementById('btn-focus-timer');
    if (!b) return;
    if (leftSec > 0) {
      b.textContent = '⏱️ ' + fmtT(leftSec);
      b.style.background = 'rgba(49,130,246,0.12)';
      b.style.color = '#3182f6';
    } else {
      b.textContent = '⏱️';
      b.style.background = '';
      b.style.color = '';
    }
  }
  function stopTimer() {
    if (iv) { clearInterval(iv); iv = null; }
    leftSec = 0;
    paintTimer();
  }
  function startFocusMins(mins) {
    if ('Notification' in window && Notification.permission === 'default') {
      try { Notification.requestPermission(); } catch (e) {}
    }
    if (iv) { clearInterval(iv); iv = null; }
    leftSec = mins * 60;
    awayCount = 0;
    paintTimer();
    toast('⏱️ ' + mins + '분 집중 타이머 시작! (끄려면 연속 5문제)');
    iv = setInterval(function () {
      if (document.hidden) return;
      leftSec--;
      if (leftSec <= 0) {
        stopTimer(); pIdx = 0;
        toast('🎉 ' + mins + '분 집중 완주! 고생했어요!');
      } else {
        paintTimer();
      }
    }, 1000);
  }
  window.cycleFocusTimer = function () {
    if (leftSec > 0) {
      window.focusExitChallenge(function () {});
      return;
    }
    var old = document.getElementById('focus-pick-modal');
    if (old) { old.remove(); return; }
    var m = document.createElement('div');
    m.id = 'focus-pick-modal';
    m.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,0.55);display:flex;align-items:center;justify-content:center;padding:18px;backdrop-filter:blur(3px);';
    var h = '<div style="width:100%;max-width:320px;background:var(--card,#fff);color:var(--ink,#191f28);border-radius:18px;padding:18px;box-shadow:0 16px 36px rgba(0,0,0,0.24);">';
    h += '<div style="font-size:15px;font-weight:800;margin-bottom:4px;">⏱️ 집중 타이머 시작</div>';
    h += '<div style="font-size:12.5px;color:var(--sub,#6b7684);margin-bottom:14px;">켜지면 그만하기·정지 시 오늘 단어 연속 5문제!</div>';
    h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">';
    [15, 25, 30, 50, 60].forEach(function (mins) {
      h += '<button type="button" class="fp-btn" data-m="' + mins + '" style="padding:13px 10px;border-radius:12px;border:1.5px solid var(--line,#e5e8eb);background:var(--bg2,#f8f9fa);color:var(--ink,#191f28);font-size:15px;font-weight:700;cursor:pointer;">' + mins + '분</button>';
    });
    h += '</div>';
    h += '<button type="button" id="fp-cancel" style="width:100%;margin-top:10px;padding:10px;border-radius:12px;border:none;background:transparent;color:var(--sub,#6b7684);font-size:13.5px;font-weight:600;cursor:pointer;">취소</button>';
    h += '</div>';
    m.innerHTML = h;
    document.body.appendChild(m);
    m.onclick = function (e) { if (e.target === m) m.remove(); };
    m.querySelector('#fp-cancel').onclick = function () { m.remove(); };
    m.querySelectorAll('.fp-btn').forEach(function (b) {
      b.onclick = function () {
        var mins = parseInt(b.getAttribute('data-m'), 10);
        m.remove();
        startFocusMins(mins);
      };
    });
  };

  window.isFocusTimerRunning = function () { return leftSec > 0; };
  window.focusExitChallenge = function (onPass) {
    if (leftSec <= 0) { onPass(); return; }
    var old = document.getElementById('focus-exit-modal');
    if (old) old.remove();
    var need = 5, solved = 0;
    var modal = document.createElement('div');
    modal.id = 'focus-exit-modal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,0.65);display:flex;align-items:center;justify-content:center;padding:18px;backdrop-filter:blur(4px);';
    document.body.appendChild(modal);

    function nextQ() {
      if (solved >= need) {
        modal.remove();
        toast('🔓 연속 5문제 통과! 집중 타이머를 종료했어요.');
        stopTimer(); pIdx = 0;
        onPass();
        return;
      }
      var allWords = (typeof WORDS !== 'undefined' && WORDS.length) ? WORDS : [];
      if (allWords.length < 4) { modal.remove(); onPass(); return; }
      var todayStr = new Date().toISOString().slice(0, 10);
      var todayKeys = {};
      if (typeof state !== 'undefined' && state) {
        if (state.known) Object.keys(state.known).forEach(function (k) { if (String(state.known[k] || '').slice(0, 10) === todayStr) todayKeys[k] = 1; });
        if (state.prog) Object.keys(state.prog).forEach(function (k) { var p = state.prog[k]; if (p && p.last && String(p.last).slice(0, 10) === todayStr) todayKeys[k] = 1; });
        if (state.preSeen) Object.keys(state.preSeen).forEach(function (k) { if (state.preSeen[k] === todayStr) todayKeys[k] = 1; });
      }
      var todayPool = allWords.filter(function (w) { return todayKeys[String(w.w).toLowerCase()]; });
      var pool = todayPool.length >= 1 ? todayPool : allWords.slice(0, Math.min(500, allWords.length));
      var target = pool[Math.floor(Math.random() * pool.length)];
      var distPool = allWords.slice(0, Math.min(500, allWords.length));
      var opts = [target];
      while (opts.length < 4) {
        var c = distPool[Math.floor(Math.random() * distPool.length)];
        if (opts.indexOf(c) === -1) opts.push(c);
      }
      for (var i = opts.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var t = opts[i]; opts[i] = opts[j]; opts[j] = t;
      }
      var box = '<div style="width:100%;max-width:380px;background:var(--card,#fff);color:var(--ink,#191f28);border-radius:18px;padding:20px;box-shadow:0 18px 40px rgba(0,0,0,0.28);">';
      box += '<div style="font-size:12px;font-weight:700;color:#3182f6;margin-bottom:6px;">🔒 집중 타이머 탈출 미션 (' + (solved + 1) + ' / ' + need + ')</div>';
      box += '<div style="font-size:13px;color:var(--sub,#6b7684);margin-bottom:14px;">그만하려면 영단어 ' + need + '문제를 연속으로 맞혀야 해요!</div>';
      box += '<div style="font-size:24px;font-weight:800;text-align:center;margin:10px 0 16px;font-family:Georgia,serif;">' + esc(target.w) + '</div>';
      box += '<div style="display:flex;flex-direction:column;gap:8px;">';
      opts.forEach(function (o, idx) {
        box += '<button type="button" class="fex-opt" data-ok="' + (o === target ? '1' : '0') + '" style="width:100%;text-align:left;padding:12px 14px;border-radius:12px;border:1.5px solid var(--line,#e5e8eb);background:var(--bg2,#f8f9fa);color:var(--ink,#191f28);font-size:14.5px;font-weight:600;cursor:pointer;">' + (idx + 1) + '. ' + esc(o.mean) + '</button>';
      });
      box += '</div>';
      box += '<button type="button" id="fex-stay" style="width:100%;margin-top:12px;padding:11px;border-radius:12px;border:none;background:#3182f6;color:#fff;font-weight:700;font-size:14px;cursor:pointer;">계속 공부할게요 💪</button>';
      box += '</div>';
      modal.innerHTML = box;
      modal.querySelector('#fex-stay').onclick = function () { modal.remove(); };
      modal.querySelectorAll('.fex-opt').forEach(function (b) {
        b.onclick = function () {
          if (b.getAttribute('data-ok') === '1') {
            solved++;
            nextQ();
          } else {
            solved = 0;
            toast('❌ 틀렸어요! 처음(1/' + need + ')부터 다시!');
            nextQ();
          }
        };
      });
    }
    nextQ();
  };


  document.addEventListener('click', function (ev) {
    if (leftSec <= 0) return;
    var qbtn = ev.target && ev.target.closest ? ev.target.closest('button.quit') : null;
    if (!qbtn) return;
    if (qbtn.dataset.fexBypass === '1') { delete qbtn.dataset.fexBypass; return; }
    ev.preventDefault();
    ev.stopImmediatePropagation();
    window.focusExitChallenge(function () {
      qbtn.dataset.fexBypass = '1';
      qbtn.click();
    });
  }, true);

  function showAwayPopup() {
    awayCount++;
    var old = document.getElementById('focus-away-modal');
    if (old) old.remove();
    var m = document.createElement('div');
    m.id = 'focus-away-modal';
    m.style.cssText = 'position:fixed;inset:0;z-index:9998;background:rgba(15,23,42,0.55);display:flex;align-items:center;justify-content:center;padding:18px;backdrop-filter:blur(3px);';
    var punish = (awayCount > 0 && awayCount % 10 === 0);   /* 10회마다 문제 풀기 */
    m.innerHTML = '<div style="width:100%;max-width:320px;background:var(--card,#fff);color:var(--ink,#191f28);border-radius:18px;padding:20px;text-align:center;box-shadow:0 16px 36px rgba(0,0,0,0.25);">'
      + '<div style="font-size:32px;margin-bottom:6px;">' + (punish ? '🎯' : '👀') + '</div>'
      + '<div style="font-size:16px;font-weight:800;margin-bottom:6px;">' + (punish ? '딴짓 10회 — 문제 풀 차례!' : '딴짓 감지! (' + awayCount + '회)') + '</div>'
      + '<div style="font-size:13.5px;color:var(--sub,#6b7684);margin-bottom:14px;">'
      + (punish ? '10번 딴짓했으니 문제 10개 풀고 다시 가요 💪' : '집중 타이머가 돌아가고 있어요.<br>다시 단어로 돌아와요 💪')
      + '</div>'
      + '<button type="button" id="fa-ok" style="width:100%;padding:11px;border-radius:12px;border:none;background:#3182f6;color:#fff;font-size:14px;font-weight:700;cursor:pointer;">'
      + (punish ? '문제 10개 풀기' : '다시 집중하기') + '</button>'
      + '</div>';
    document.body.appendChild(m);
    m.onclick = function (e) { if (e.target === m) m.remove(); };
    m.querySelector('#fa-ok').onclick = function () {
      m.remove();
      if (punish) { try { startQuiz(quizType(), 10); } catch (e) {} }
    };
  }
  document.addEventListener('visibilitychange', function () {
    if (leftSec <= 0) return;
    if (document.hidden) {
      hiddenAt = Date.now();
      if ('Notification' in window && Notification.permission === 'granted') {
        try {
          new Notification('👀 딴짓 감지!', {
            body: '집중 타이머가 돌아가고 있어요! 다시 단어로 돌아와요 💪',
            tag: 'focus-away'
          });
        } catch (e) {}
      }
    } else if (hiddenAt) {
      hiddenAt = 0;
      showAwayPopup();
    }
  });
  window.addEventListener('blur', function () {
    if (leftSec <= 0) return;
    if (!hiddenAt) hiddenAt = Date.now();
  });
  window.addEventListener('focus', function () {
    if (leftSec <= 0) return;
    if (hiddenAt && Date.now() - hiddenAt >= 800) {
      hiddenAt = 0;
      showAwayPopup();
    } else {
      hiddenAt = 0;
    }
  });
})();
