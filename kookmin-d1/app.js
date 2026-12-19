/* 국민대 D-1 핵심 전용 웹앱 — app.js */
(function () {
  'use strict';
  var D = window.KD1_DATA;
  if (!D) return;

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* ── 저장소 ─────────────────────────────────────────── */
  var store = {
    get: function (k, def) { try { var v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  var K = {
    prep: 'kd1.prep.v1', plan: 'kd1.plan.v1', words: 'kd1.words.v1', quiz: 'kd1.quiz.v1', theme: 'kd1.theme'
  };

  /* ── 테마 ───────────────────────────────────────────── */
  function readTheme() {
    try { var t = localStorage.getItem(K.theme); return (t === 'dark' || t === 'light') ? t : null; } catch (e) { return null; }
  }
  function writeTheme(t) { try { localStorage.setItem(K.theme, t); } catch (e) {} }
  function currentTheme() { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }
  function setTheme(t, save) {
    if (t !== 'dark' && t !== 'light') t = 'light';
    document.documentElement.setAttribute('data-theme', t);
    var m = document.getElementById('themeColor');
    if (m) m.setAttribute('content', t === 'dark' ? '#0f1115' : '#f4f6f8');
    var b = document.getElementById('themeBtn');
    if (b) {
      b.setAttribute('aria-label', t === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환');
      b.setAttribute('aria-pressed', t === 'dark' ? 'true' : 'false');
    }
    if (save) writeTheme(t);
  }

  /* ── 상태 ───────────────────────────────────────────── */
  var prepState = store.get(K.prep, {});
  if (!prepState || typeof prepState !== 'object') prepState = {};
  var planState = store.get(K.plan, {});
  if (!planState || typeof planState !== 'object') planState = {};

  var wordState = store.get(K.words, null);
  if (!wordState || typeof wordState !== 'object') wordState = {};
  if (!wordState.status || typeof wordState.status !== 'object') wordState.status = {};
  if (wordState.filter !== 'unknown') wordState.filter = 'all';
  if (typeof wordState.pos !== 'number' || wordState.pos < 0 || wordState.pos !== Math.floor(wordState.pos)) wordState.pos = 0;
  if (wordState.phase !== 'done') wordState.phase = 'card';
  wordState.flipped = false;

  var KINDS = ['ox', 'logic', 'reading'];
  var QMAP = {
    ox: { qs: D.ox, byId: {} },
    logic: { qs: D.logicQuiz, byId: {} },
    reading: { qs: D.readingQuiz, byId: {} }
  };
  KINDS.forEach(function (k) { QMAP[k].qs.forEach(function (q) { QMAP[k].byId[q.id] = q; }); });

  var QZ = store.get(K.quiz, null);
  if (!QZ || typeof QZ !== 'object') QZ = {};
  KINDS.forEach(function (k) {
    if (!QZ[k] || typeof QZ[k] !== 'object') QZ[k] = {};
    if (!QZ[k].answers || typeof QZ[k].answers !== 'object') QZ[k].answers = {};
    if (!Array.isArray(QZ[k].wrong)) QZ[k].wrong = [];
    QZ[k].wrong = QZ[k].wrong.map(Number).filter(function (id) { return !!QMAP[k].byId[id]; });
  });
  function saveQZ() { store.set(K.quiz, QZ); }

  var sessions = {};
  var TABS = ['home', 'words', 'grammar', 'logic', 'reading'];
  var currentTab = 'home';
  var readingField = 'all';

  /* ── 공용 헬퍼 ──────────────────────────────────────── */
  function countStatus(val) {
    var n = 0;
    for (var k in wordState.status) {
      if (Object.prototype.hasOwnProperty.call(wordState.status, k) && wordState.status[k] === val) n++;
    }
    return n;
  }
  function saveWords() {
    store.set(K.words, { status: wordState.status, pos: wordState.pos, filter: wordState.filter, phase: wordState.phase });
  }
  function wordList() {
    var all = D.words.map(function (_, i) { return i; });
    if (wordState.filter === 'unknown') {
      return all.filter(function (i) { return wordState.status[i] === 'no'; });
    }
    return all;
  }

  /* ── 상단 배너 ──────────────────────────────────────── */
  function renderTopbar() {
    var m = D.meta;
    var ex = $('#topExam'); if (ex) ex.textContent = m.date + ' ' + m.checkin + ' · ' + m.room;
    var no = $('#topNo'); if (no) no.textContent = '수험번호 ' + m.examNo;
    var pills = $('#timePills');
    if (pills) {
      pills.innerHTML = m.timeGuide.map(function (g, i) {
        return '<span class="tpill t' + i + '">' + esc(g.label) + ' ' + g.min + '분</span>';
      }).join('');
    }
  }
  function prepChipsHtml() {
    return D.meta.prep.map(function (name, i) {
      var on = !!prepState[i];
      return '<label class="prep-chip' + (on ? ' on' : '') + '"><input type="checkbox" data-prep="' + i + '"' + (on ? ' checked' : '') + '><span>' + esc(name) + '</span></label>';
    }).join('');
  }
  function updatePrepCount() {
    var n = 0;
    D.meta.prep.forEach(function (_, i) { if (prepState[i]) n++; });
    $$('.prep-count').forEach(function (el) { el.textContent = n + ' / ' + D.meta.prep.length; });
  }
  function renderPrep() {
    var a = $('#prepTop'); if (a) a.innerHTML = prepChipsHtml();
    var b = $('#prepReading'); if (b) b.innerHTML = prepChipsHtml();
    updatePrepCount();
  }

  /* ── 홈: 딱 하루 완성 플랜 ──────────────────────────── */
  function renderHome() {
    var el = $('#tab-home'); if (!el) return;
    var total = D.plan.length;
    var checked = 0;
    D.plan.forEach(function (p) { if (planState[p.id]) checked++; });
    var pct = Math.round(checked / total * 100);
    var stats = [
      { label: '모르겠어요 단어', val: countStatus('no'), goto: 'words', filter: 'unknown' },
      { label: '틀린 OX', val: QZ.ox.wrong.length, goto: 'grammar', scroll: '#oxQuiz' },
      { label: '틀린 논리', val: QZ.logic.wrong.length, goto: 'logic', scroll: '#logicQuiz' },
      { label: '틀린 독해', val: QZ.reading.wrong.length, goto: 'reading', scroll: '#readingQuiz' }
    ];
    var planHtml = D.plan.map(function (p) {
      var done = !!planState[p.id];
      var jump;
      if (p.tab) {
        jump = '<button type="button" class="pjump" data-goto="' + p.tab + '">' + esc(p.jump) + ' →</button>';
      } else {
        jump = '<div class="pjumps">'
          + '<button type="button" class="pjump" data-goto="words" data-filter="unknown">모르는 단어 →</button>'
          + '<button type="button" class="pjump" data-goto="grammar" data-scroll="#oxQuiz">틀린 OX →</button>'
          + '<button type="button" class="pjump" data-goto="logic" data-scroll="#logicQuiz">틀린 논리 →</button>'
          + '</div>';
      }
      return '<div class="pcard' + (done ? ' done' : '') + '" data-pcard="' + p.id + '">'
        + '<button type="button" class="pcheck" data-plan="' + p.id + '" aria-pressed="' + (done ? 'true' : 'false') + '" aria-label="' + esc(p.step) + ' 완료 체크">'
        + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        + '</button>'
        + '<div class="pbody">'
        + '<div class="pmeta"><span class="pstep">' + esc(p.step) + '</span><span class="ptime">' + esc(p.time) + '</span></div>'
        + '<div class="ptitle">' + esc(p.icon) + ' ' + esc(p.title) + '</div>'
        + '<div class="pdesc">' + esc(p.desc) + '</div>'
        + '</div>' + jump + '</div>';
    }).join('');
    var statHtml = stats.map(function (s) {
      return '<button type="button" class="stat" data-goto="' + s.goto + '"'
        + (s.filter ? ' data-filter="' + s.filter + '"' : '')
        + (s.scroll ? ' data-scroll="' + s.scroll + '"' : '') + '>'
        + '<span>' + esc(s.label) + '</span><b>' + s.val + '</b><small>바로 가기 →</small></button>';
    }).join('');
    el.innerHTML =
      '<div class="hero">'
      + '<div class="hero-kicker">2026.12.19 토요일 · 국민대 D-1</div>'
      + '<h1>오늘(12/19) 딱 하루 완성 플랜</h1>'
      + '<p class="hero-sub">Step 1→4 낮 2시간 + 밤 30분 · 체크는 이 기기에 자동 저장</p>'
      + '<div class="hprog"><div class="hbar"><i style="width:' + pct + '%"></i></div><b>' + checked + ' / ' + total + '</b></div>'
      + '</div>'
      + '<div class="plan-list">' + planHtml + '</div>'
      + '<div class="stat-head"><h2>오늘 남은 것</h2><span>눌러서 바로 가기</span></div>'
      + '<div class="stat-grid">' + statHtml + '</div>'
      + '<div class="hometip"><b>60분 배분</b> — 문법·어휘·논리 14분 → 독해 42분 → 검토 4분. 앞 14문항(30점)은 빠르게, 독해 26문항(70점)에 시간을 남기세요.</div>';
  }

  /* ── 단어: 동의어 40 플래시카드 ─────────────────────── */
  function renderWords() {
    var el = $('#tab-words'); if (!el) return;
    var list = wordList();
    if (list.length === 0 && wordState.filter === 'unknown') wordState.phase = 'done';
    if (wordState.phase !== 'done' && wordState.pos >= list.length) wordState.phase = 'done';
    var okCount = countStatus('ok');
    var noCount = countStatus('no');

    var html = '<div class="sechead first"><h2>🔤 동의어 40 치트키</h2><span class="sdesc">국민대 동의어 6문항 — 고빈출 40개</span></div>';
    html += '<div class="wfilters">'
      + '<button type="button" class="seg' + (wordState.filter === 'all' ? ' on' : '') + '" data-wfilter="all">전체 40</button>'
      + '<button type="button" class="seg' + (wordState.filter === 'unknown' ? ' on' : '') + '" data-wfilter="unknown">모르겠어요 ' + noCount + '</button>'
      + '<button type="button" class="wreset" data-wreset="1">진행 초기화</button>'
      + '</div>';

    if (wordState.phase === 'done') {
      html += '<div class="donecard"><div class="done-kicker">🔤 동의어 40</div>'
        + '<div class="done-num">' + okCount + '<small> / ' + D.words.length + '</small></div>'
        + '<div class="done-msg">' + (noCount ? ('모르겠어요 ' + noCount + '개만 다시 보면 돼요.') : '모르는 단어 0개 — 완벽!') + '</div>'
        + '<div class="done-btns">'
        + (noCount ? '<button type="button" class="btn btn-primary" data-wfilter="unknown">모르겠어요만 다시 보기 (' + noCount + ')</button>' : '')
        + '<button type="button" class="btn btn-ghost" data-wrestart="1">처음부터 다시</button>'
        + '</div></div>';
      el.innerHTML = html;
      return;
    }

    var wi = list[wordState.pos];
    var w = D.words[wi];
    html += '<div class="wc-head"><span class="wc-count"><b>' + (wordState.pos + 1) + '</b> / ' + list.length + '</span>'
      + '<span class="wc-meta"><i class="dot ok"></i>알겠어요 ' + okCount + '<i class="dot no"></i>모르겠어요 ' + noCount + '</span></div>'
      + '<div class="fc-wrap"><div class="fc' + (wordState.flipped ? ' flipped' : '') + '" id="flashcard" role="button" tabindex="0" aria-pressed="' + (wordState.flipped ? 'true' : 'false') + '" aria-label="' + esc(w.w) + ' 카드 — 눌러서 뜻 보기">'
      + '<div class="fc-face fc-front"' + (wordState.flipped ? ' aria-hidden="true"' : '') + '><span class="fc-pos">' + esc(w.pos) + '</span><div class="fc-word">' + esc(w.w) + '</div><div class="fc-ipa">' + esc(w.ipa) + '</div></div>'
      + '<div class="fc-face fc-back"' + (wordState.flipped ? '' : ' aria-hidden="true"') + '><div class="fc-backlabel">' + esc(w.w) + '<span>' + esc(w.pos) + ' ' + esc(w.ipa) + '</span></div>'
      + '<div class="fc-mean">' + esc(w.mean) + '</div>'
      + '<div class="fc-syn"><span>동의어</span>' + esc(w.syn) + '</div>'
      + '<div class="fc-tip">💡 ' + esc(w.tip) + '</div></div></div></div>'
      + '<p class="fc-caption">카드를 눌러 앞 ↔ 뒤 뒤집기</p>'
      + '<div class="wc-actions"><button type="button" class="btn btn-no" data-mark="no">모르겠어요</button><button type="button" class="btn btn-ok" data-mark="ok">알겠어요</button></div>';
    el.innerHTML = html;
  }
  function toggleFlip() {
    if (wordState.phase === 'done') return;
    wordState.flipped = !wordState.flipped;
    var fc = document.getElementById('flashcard');
    if (fc) {
      fc.classList.toggle('flipped', wordState.flipped);
      fc.setAttribute('aria-pressed', wordState.flipped ? 'true' : 'false');
      var fr = fc.querySelector('.fc-front'), bk = fc.querySelector('.fc-back');
      if (fr) fr.setAttribute('aria-hidden', wordState.flipped ? 'true' : 'false');
      if (bk) bk.setAttribute('aria-hidden', wordState.flipped ? 'false' : 'true');
    }
  }
  function markWord(val) {
    var list = wordList();
    if (!list.length || wordState.phase === 'done') return;
    var wi = list[wordState.pos];
    if (wi == null) return;
    wordState.status[wi] = val;
    wordState.flipped = false;
    if (wordState.filter === 'all') {
      if (wordState.pos + 1 >= list.length) wordState.phase = 'done';
      else wordState.pos += 1;
    } else {
      var nl = wordList();
      if (!nl.length) { wordState.phase = 'done'; wordState.pos = 0; }
      else if (val === 'ok') wordState.pos = wordState.pos % nl.length;      // 지워진 자리로 다음 단어가 당겨짐
      else wordState.pos = (wordState.pos + 1) % nl.length;                  // 그대로 남으니 다음 단어로
    }
    saveWords();
    renderWords();
  }
  function setWordFilter(f) {
    wordState.filter = (f === 'unknown') ? 'unknown' : 'all';
    wordState.pos = 0;
    wordState.phase = 'card';
    wordState.flipped = false;
    if (wordState.filter === 'unknown' && wordList().length === 0) wordState.phase = 'done';
    saveWords();
    renderWords();
  }
  function restartWords() {
    wordState.filter = 'all'; wordState.pos = 0; wordState.phase = 'card'; wordState.flipped = false;
    saveWords(); renderWords();
  }
  function resetWords() {
    wordState = { status: {}, pos: 0, filter: 'all', phase: 'card', flipped: false };
    store.del(K.words);
    renderWords();
  }

  /* ── 문법 정적 셸 ───────────────────────────────────── */
  function grammarPointsHtml() {
    return D.grammar.map(function (g) {
      var num = g.id < 10 ? '0' + g.id : String(g.id);
      return '<div class="gp"><div class="gp-top"><span class="gp-num">' + num + '</span><b>' + esc(g.title) + '</b><span class="gp-en">' + esc(g.en) + '</span></div>'
        + '<div class="gp-row"><span class="tg f">공식</span><p>' + esc(g.formula) + '</p></div>'
        + '<div class="gp-row"><span class="tg t">함정</span><p>' + esc(g.trap) + '</p></div></div>';
    }).join('');
  }
  function buildGrammarShell() {
    var el = $('#tab-grammar'); if (!el) return;
    el.innerHTML =
      '<div class="sechead first"><h2>📐 문법 킬러 12</h2><span class="sdesc">국민대 문법 4문항 — 판단 공식 1줄 + 함정 1줄</span></div>'
      + '<div class="gp-grid">' + grammarPointsHtml() + '</div>'
      + '<div class="sechead"><h2>✅ OX 12제</h2><span class="sdesc">밑줄 친 부분이 올바른가 — 바로 채점</span><button type="button" class="ghostmini" data-qreset="ox">초기화</button></div>'
      + '<div id="oxQuiz" data-quiz="ox"></div>';
  }

  /* ── 논리 정적 셸 ───────────────────────────────────── */
  function signalsHtml() {
    return D.logicSignals.map(function (s) {
      var num = s.id < 10 ? '0' + s.id : String(s.id);
      return '<div class="sig"><div class="sig-h"><span class="sig-n">' + num + '</span><b>' + esc(s.name) + '</b><span class="sig-en">' + esc(s.en) + '</span></div>'
        + '<div class="sig-w">' + esc(s.words) + '</div>'
        + '<div class="sig-f">' + esc(s.formula) + '</div></div>';
    }).join('');
  }
  function buildLogicShell() {
    var el = $('#tab-logic'); if (!el) return;
    el.innerHTML =
      '<div class="sechead first"><h2>🧩 논리 4대 시그널</h2><span class="sdesc">역접·인과·재진술·시간 — 빈칸의 방향을 잡는 열쇠</span></div>'
      + '<div class="sig-grid">' + signalsHtml() + '</div>'
      + '<div class="sechead"><h2>🧠 실전 논리 6제</h2><span class="sdesc">빈칸에 알맞은 것 — 바로 채점 + 1줄 근거</span><button type="button" class="ghostmini" data-qreset="logic">초기화</button></div>'
      + '<div id="logicQuiz" data-quiz="logic"></div>';
  }

  /* ── 독해 정적 셸 ───────────────────────────────────── */
  function scanHtml() {
    return D.readingScan.map(function (s, i) {
      return '<div class="rl-item"><span class="rl-n">' + (i + 1) + '</span><div><div class="rl-t">' + esc(s.t) + '</div><div class="rl-d">' + esc(s.d) + '</div></div></div>';
    }).join('');
  }
  function trapsHtml() {
    return D.readingTraps.map(function (s) {
      return '<div class="rl-item trap"><span class="rl-n">' + s.n + '</span><div><div class="rl-t">' + esc(s.t) + '</div><div class="rl-d">' + esc(s.d) + '</div></div></div>';
    }).join('');
  }
  function timeCardHtml() {
    var tg = D.meta.timeGuide;
    return '<div class="timecard"><div class="timebar"><span class="seg1"></span><span class="seg2"></span><span class="seg3"></span></div>'
      + '<div class="time-list">'
      + '<div class="time-item"><i class="tdot d1"></i><b>' + esc(tg[0].label) + ' ' + tg[0].min + '분</b><span>문법 4 + 동의어 6 + 논리 4 — 1문항 1분 페이스</span></div>'
      + '<div class="time-item"><i class="tdot d2"></i><b>' + esc(tg[1].label) + ' ' + tg[1].min + '분</b><span>26문항·70점 — 지문당 3~4분, 첫·끝 문장 먼저</span></div>'
      + '<div class="time-item"><i class="tdot d3"></i><b>' + esc(tg[2].label) + ' ' + tg[2].min + '분</b><span>마킹 누락·답 옮김 확인</span></div>'
      + '</div></div>';
  }
  function buildReadingShell() {
    var el = $('#tab-reading'); if (!el) return;
    el.innerHTML =
      '<div class="sechead first"><h2>📖 실전 스캐닝 5법</h2><span class="sdesc">국민대 독해 26문항·70점 — 지문을 읽기 전에 이 5법만</span></div>'
      + '<div class="rl">' + scanHtml() + '</div>'
      + '<div class="sechead"><h2>🚫 오답 선지 5대 함정</h2><span class="sdesc">이 모양이면 먼저 소거</span></div>'
      + '<div class="rl">' + trapsHtml() + '</div>'
      + '<div class="sechead"><h2>📚 국민대 소재 30선</h2><span class="sdesc">11분야 · 핵심 키워드와 2줄 배경</span></div>'
      + '<div class="chips" id="topicChips"></div>'
      + '<div class="topic-grid" id="topicList"></div>'
      + '<div class="sechead"><h2>🧪 실전 독해 미니 4제</h2><span class="sdesc">주제·추론·지시어·태도 — 바로 채점</span><button type="button" class="ghostmini" data-qreset="reading">초기화</button></div>'
      + '<div id="readingQuiz" data-quiz="reading"></div>'
      + '<div class="sechead"><h2>⏱ 60분 실전 배분</h2><span class="sdesc">40문항 · 100점</span></div>'
      + timeCardHtml()
      + '<div class="sechead"><h2>🎒 시험장 준비물</h2><span class="sdesc prep-count">0 / 5</span></div>'
      + '<div class="prep-list" id="prepReading"></div>'
      + '<p class="footnote">국민대 D-1 전용 · 오늘 하루만 쓰는 핵심 압축 노트</p>';
    renderTopics();
  }

  function renderTopics() {
    var chipsEl = $('#topicChips'), listEl = $('#topicList');
    if (!chipsEl || !listEl) return;
    var chips = '<button type="button" class="chip' + (readingField === 'all' ? ' on' : '') + '" data-field="all">전체 ' + D.topics.length + '</button>'
      + D.fields.map(function (f) {
        return '<button type="button" class="chip' + (readingField === f.id ? ' on' : '') + '" data-field="' + f.id + '">' + esc(f.name) + ' ' + f.n + '</button>';
      }).join('');
    chipsEl.innerHTML = chips;
    var list = readingField === 'all' ? D.topics : D.topics.filter(function (t) { return t.f === readingField; });
    listEl.innerHTML = list.map(function (t) {
      var num = t.id < 10 ? '0' + t.id : String(t.id);
      var freq = t.freq === '높음' ? '빈출 높음' : '빈출 보통';
      return '<div class="topic"><div class="tp-top"><span class="tp-num">' + num + '</span><span class="tp-field">' + esc(t.field) + '</span><span class="tp-freq' + (t.freq === '높음' ? ' high' : '') + '">' + freq + '</span></div>'
        + '<div class="tp-ko">' + esc(t.ko) + '</div>'
        + '<div class="tp-en">' + esc(t.en) + '</div>'
        + '<div class="tp-def">' + esc(t.def) + '</div>'
        + '<div class="tp-kw">' + esc(t.kw.join(' · ')) + '</div></div>';
    }).join('');
  }

  /* ── 퀴즈: OX 12제 ──────────────────────────────────── */
  function renderOx() {
    var box = $('#oxQuiz'); if (!box) return;
    var s = sessions.ox;
    if (!s) return;
    if (s.phase === 'done') { box.innerHTML = doneHtml('ox', s); return; }
    var q = QMAP.ox.byId[s.list[s.pos]];
    var pt = D.grammar[q.point - 1];
    var oCls = 'oxbtn o', xCls = 'oxbtn x';
    if (s.revealed) {
      if (q.answer === true) oCls += ' correct'; else xCls += ' correct';
      if (s.selected !== q.answer) {
        if (s.selected === true) oCls += ' wrong';
        else if (s.selected === false) xCls += ' wrong';
      }
    }
    var fb = '';
    if (s.revealed) {
      var ok = s.selected === q.answer;
      fb = '<div class="fb ' + (ok ? 'ok' : 'no') + '"><span class="fb-res">'
        + (ok ? '정답 ✅' : '오답 ❌ — 정답은 ' + (q.answer ? 'O' : 'X')) + '</span>' + esc(q.expl) + '</div>'
        + '<div class="qfoot"><button type="button" class="nextbtn" data-qact="next">'
        + (s.pos + 1 >= s.list.length ? '결과 보기 →' : '다음 문제 →') + '</button></div>';
    }
    box.innerHTML = '<div class="qcard">'
      + '<div class="qmeta"><span class="qcount">' + (s.pos + 1) + ' / ' + s.list.length + '</span><span class="qtag">' + esc(pt ? pt.title : '') + '</span></div>'
      + '<div class="qsent">' + esc(q.pre) + '<span class="hl">' + esc(q.hl) + '</span>' + esc(q.post) + '</div>'
      + '<p class="qx-hint">밑줄 친 부분이 올바른가?</p>'
      + '<div class="oxbtns">'
      + '<button type="button" class="' + oCls + '" data-ox="1"' + (s.revealed ? ' disabled' : '') + '>O 맞다</button>'
      + '<button type="button" class="' + xCls + '" data-ox="0"' + (s.revealed ? ' disabled' : '') + '>X 틀리다</button>'
      + '</div>' + fb + '</div>';
  }
  function answerOx(val) {
    var s = sessions.ox;
    if (!s || s.phase !== 'quiz' || s.revealed) return;
    var q = QMAP.ox.byId[s.list[s.pos]];
    var correct = (val === q.answer);
    s.selected = val;
    s.revealed = true;
    recordAnswer('ox', q.id, correct);
    renderOx();
    revealFeedback($('#oxQuiz'));
  }

  /* ── 퀴즈: 논리·독해 4지선다 ────────────────────────── */
  var NUMERALS = ['①', '②', '③', '④'];
  function renderChoice(kind) {
    var box = $(kind === 'logic' ? '#logicQuiz' : '#readingQuiz'); if (!box) return;
    var s = sessions[kind];
    if (!s) return;
    if (s.phase === 'done') { box.innerHTML = doneHtml(kind, s); return; }
    var q = QMAP[kind].byId[s.list[s.pos]];
    var optsHtml = q.options.map(function (o, i) {
      var cls = 'opt';
      if (s.revealed) {
        if (i === q.answer) cls += ' correct';
        if (s.selected === i && i !== q.answer) cls += ' wrong';
      }
      return '<button type="button" class="' + cls + '" data-qopt="' + i + '"' + (s.revealed ? ' disabled' : '') + '><span class="onum">' + NUMERALS[i] + '</span><span>' + esc(o) + '</span></button>';
    }).join('');
    var body = '<div class="qmeta"><span class="qcount">' + (s.pos + 1) + ' / ' + s.list.length + '</span><span class="qtag">' + esc(q.tag) + '</span></div>';
    if (kind === 'logic') {
      body += '<p class="qpassage">' + esc(q.text).replace(/______/g, '<span class="blank">______</span>') + '</p>';
    } else {
      body += '<p class="qpassage">' + esc(q.passage) + '</p>'
        + '<p class="qline">' + esc(q.q) + '</p>';
    }
    var fb = '';
    if (s.revealed) {
      var ok = s.selected === q.answer;
      var ansTxt = NUMERALS[q.answer] + ' ' + esc(q.options[q.answer]);
      fb = '<div class="fb ' + (ok ? 'ok' : 'no') + '"><span class="fb-res">'
        + (ok ? '정답 ✅' : '오답 ❌ — 정답은 ' + ansTxt) + '</span>' + esc(q.expl) + '</div>'
        + '<div class="qfoot"><button type="button" class="nextbtn" data-qact="next">'
        + (s.pos + 1 >= s.list.length ? '결과 보기 →' : '다음 문제 →') + '</button></div>';
    }
    box.innerHTML = '<div class="qcard">' + body + '<div class="opts">' + optsHtml + '</div>' + fb + '</div>';
  }
  function answerChoice(kind, idx) {
    var s = sessions[kind];
    if (!s || s.phase !== 'quiz' || s.revealed) return;
    var q = QMAP[kind].byId[s.list[s.pos]];
    var correct = (idx === q.answer);
    s.selected = idx;
    s.revealed = true;
    recordAnswer(kind, q.id, correct);
    renderChoice(kind);
    revealFeedback($('#' + kind + 'Quiz'));
  }
  function revealFeedback(container) {
    setTimeout(function () {
      if (!container) return;
      var foot = container.querySelector('.qfoot');
      if (foot && foot.scrollIntoView) foot.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 30);
  }

  /* ── 퀴즈 공통: 기록·이동·완료 ──────────────────────── */
  function recordAnswer(kind, id, correct) {
    var st = QZ[kind];
    st.answers[id] = correct ? 'c' : 'w';
    var w = st.wrong.map(Number).filter(function (x) { return x !== id; });
    if (!correct) w.push(id);
    w.sort(function (a, b) { return a - b; });
    st.wrong = w;
    saveQZ();
  }
  function initSession(kind, mode) {
    var qs = QMAP[kind].qs, byId = QMAP[kind].byId, st = QZ[kind];
    if (mode === 'wrong') {
      var ids = st.wrong.map(Number).filter(function (id) { return !!byId[id]; });
      ids.sort(function (a, b) { return a - b; });
      sessions[kind] = { mode: 'wrong', list: ids, pos: 0, phase: ids.length ? 'quiz' : 'done', revealed: false, selected: null };
      return;
    }
    var all = qs.map(function (q) { return q.id; });
    var pos = -1;
    for (var i = 0; i < all.length; i++) {
      if (st.answers[all[i]] == null) { pos = i; break; }
    }
    if (pos < 0) sessions[kind] = { mode: 'all', list: all, pos: all.length, phase: 'done', revealed: false, selected: null };
    else sessions[kind] = { mode: 'all', list: all, pos: pos, phase: 'quiz', revealed: false, selected: null };
  }
  function doneHtml(kind, s) {
    var byId = QMAP[kind].byId;
    var total = s.list.length;
    var correct = 0;
    s.list.forEach(function (id) { if (QZ[kind].answers[id] === 'c') correct++; });
    var wrong = QZ[kind].wrong.map(Number).filter(function (id) { return !!byId[id]; });
    wrong.sort(function (a, b) { return a - b; });
    var titles = { ox: '📐 OX 12제 완료', logic: '🧩 논리 실전 6제 완료', reading: '📖 독해 미니 4제 완료' };
    var left = wrong.length;
    var msg = total === 0 ? '다시 풀 문제가 없어요.' : (left ? ('틀린 ' + left + '개만 다시 보면 돼요.') : '전부 맞혔어요 — 완벽!');
    var wrongLine = (left && total > 0) ? '<div class="done-wrong">틀린 번호: ' + wrong.join(', ') + '</div>' : '';
    var btns = '';
    if (left) btns += '<button type="button" class="btn btn-primary" data-qact="wrong">틀린 문제만 다시 풀기 (' + left + ')</button>';
    btns += '<button type="button" class="btn btn-ghost" data-qact="restart">처음부터 다시</button>';
    return '<div class="donecard"><div class="done-kicker">' + titles[kind] + '</div>'
      + '<div class="done-num">' + correct + '<small> / ' + total + '</small></div>'
      + '<div class="done-msg">' + msg + '</div>' + wrongLine
      + '<div class="done-btns">' + btns + '</div></div>';
  }
  function renderQuiz(kind) {
    if (kind === 'ox') renderOx();
    else if (kind === 'logic' || kind === 'reading') renderChoice(kind);
  }
  function nextQuestion(kind) {
    var s = sessions[kind];
    if (!s || s.phase !== 'quiz') return;
    if (s.pos + 1 >= s.list.length) s.phase = 'done';
    else { s.pos += 1; s.revealed = false; s.selected = null; }
    renderQuiz(kind);
  }
  function restartQuiz(kind) {
    QZ[kind] = { answers: {}, wrong: [] };
    saveQZ();
    initSession(kind, 'all');
    renderQuiz(kind);
  }
  function handleQuizAct(kind, act) {
    if (act === 'next') nextQuestion(kind);
    else if (act === 'wrong') {
      initSession(kind, 'wrong');
      renderQuiz(kind);
      var host = $('[data-quiz="' + kind + '"]');
      if (host && host.scrollIntoView) host.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (act === 'restart') {
      restartQuiz(kind);
    }
  }

  /* ── 탭 전환 ────────────────────────────────────────── */
  function showTab(name, opts) {
    opts = opts || {};
    if (TABS.indexOf(name) < 0) name = 'home';
    currentTab = name;
    $$('.tab').forEach(function (sec) { sec.hidden = (sec.id !== 'tab-' + name); });
    $$('.navbtn').forEach(function (b) {
      var on = b.getAttribute('data-tab') === name;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    try { history.replaceState(null, '', '#' + name); } catch (e) { location.hash = name; }

    if (name === 'home') renderHome();
    else if (name === 'words') renderWords();
    else if (name === 'grammar') renderOx();
    else if (name === 'logic') renderChoice('logic');
    else if (name === 'reading') renderChoice('reading');

    if (!opts.keepScroll) window.scrollTo(0, 0);
    if (opts.scrollTo) {
      setTimeout(function () {
        var target = document.querySelector(opts.scrollTo);
        if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  }

  /* ── 이벤트 바인딩 ──────────────────────────────────── */
  function bindEvents() {
    /* 테마 */
    var tb = $('#themeBtn');
    if (tb) tb.addEventListener('click', function () { setTheme(currentTheme() === 'dark' ? 'light' : 'dark', true); });

    /* 하단 탭 */
    $$('.navbtn').forEach(function (b) {
      b.addEventListener('click', function () { showTab(b.getAttribute('data-tab')); });
    });
    window.addEventListener('hashchange', function () {
      var h = (location.hash || '#home').replace('#', '');
      if (TABS.indexOf(h) >= 0 && h !== currentTab) showTab(h);
    });

    /* 홈: 플랜 체크·점프 */
    var home = $('#tab-home');
    if (home) home.addEventListener('click', function (e) {
      var t = e.target;
      if (!(t && t.closest)) return;
      var c = t.closest('[data-plan]');
      if (c) {
        var id = c.getAttribute('data-plan');
        if (planState[id]) delete planState[id]; else planState[id] = true;
        store.set(K.plan, planState);
        renderHome();
        return;
      }
      var g = t.closest('[data-goto]');
      if (g) {
        var tab = g.getAttribute('data-goto');
        var filter = g.getAttribute('data-filter');
        var scroll = g.getAttribute('data-scroll');
        if (tab === 'words' && filter === 'unknown') {
          wordState.filter = 'unknown'; wordState.pos = 0; wordState.phase = 'card'; wordState.flipped = false;
          saveWords();
        }
        showTab(tab, { scrollTo: scroll });
      }
    });

    /* 단어 탭 */
    var words = $('#tab-words');
    if (words) words.addEventListener('click', function (e) {
      var t = e.target;
      if (!(t && t.closest)) return;
      var mk = t.closest('[data-mark]');
      if (mk) { markWord(mk.getAttribute('data-mark')); return; }
      var wf = t.closest('[data-wfilter]');
      if (wf) { setWordFilter(wf.getAttribute('data-wfilter')); return; }
      var wr = t.closest('[data-wrestart]');
      if (wr) { restartWords(); return; }
      var wrst = t.closest('[data-wreset]');
      if (wrst) { resetWords(); return; }
      var fc = t.closest('#flashcard');
      if (fc) { toggleFlip(); return; }
    });

    /* 준비물 체크박스(상단 배너 ↔ 독해 탭 동기화) */
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (!(t && t.matches && t.matches('input[data-prep]'))) return;
      var i = Number(t.getAttribute('data-prep'));
      if (t.checked) prepState[i] = true; else delete prepState[i];
      store.set(K.prep, prepState);
      $$('input[data-prep="' + i + '"]').forEach(function (inp) {
        inp.checked = t.checked;
        var lab = inp.closest('.prep-chip');
        if (lab) lab.classList.toggle('on', inp.checked);
      });
      updatePrepCount();
    });

    /* 독해 탭: 소재 분야 필터 */
    var reading = $('#tab-reading');
    if (reading) reading.addEventListener('click', function (e) {
      var t = e.target;
      var f = t && t.closest ? t.closest('[data-field]') : null;
      if (f) { readingField = f.getAttribute('data-field'); renderTopics(); }
    });

    /* 퀴즈 버튼 전역 위임 */
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!(t && t.closest)) return;
      var ox = t.closest('[data-ox]');
      if (ox) { answerOx(ox.getAttribute('data-ox') === '1'); return; }
      var opt = t.closest('[data-qopt]');
      if (opt) {
        var host = opt.closest('[data-quiz]');
        if (host) answerChoice(host.getAttribute('data-quiz'), Number(opt.getAttribute('data-qopt')));
        return;
      }
      var act = t.closest('[data-qact]');
      if (act) {
        var h = act.closest('[data-quiz]');
        if (h) handleQuizAct(h.getAttribute('data-quiz'), act.getAttribute('data-qact'));
        return;
      }
      var rst = t.closest('[data-qreset]');
      if (rst) { restartQuiz(rst.getAttribute('data-qreset')); return; }
    });

    /* 카드 키보드 뒤집기 */
    document.addEventListener('keydown', function (e) {
      if (currentTab !== 'words') return;
      if (e.key !== ' ' && e.key !== 'Enter') return;
      var fc = document.getElementById('flashcard');
      if (fc && document.activeElement === fc) { e.preventDefault(); toggleFlip(); }
    });
  }

  /* ── 시작 ───────────────────────────────────────────── */
  function init() {
    setTheme(readTheme() || currentTheme(), false);
    buildGrammarShell();
    buildLogicShell();
    buildReadingShell();
    renderTopbar();
    renderPrep();
    KINDS.forEach(function (k) { initSession(k, 'all'); });
    bindEvents();
    var h = (location.hash || '#home').replace('#', '');
    showTab(TABS.indexOf(h) >= 0 ? h : 'home', { keepScroll: true });
  }
  init();
})();
