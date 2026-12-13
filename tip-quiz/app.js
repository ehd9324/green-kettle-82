/* 암기팁 빈칸 · 편입 어휘 6,808
 * 단어카드 + 암기팁 뜻 빈칸 입력 퀴즈
 */
(function () {
  'use strict';

  var LS_KEY = 'tipquiz.v1';
  var CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';

  var ITEMS = [];
  var BYID = new Map();
  var DEFS = [];
  var S = null;                 // persisted state
  var cur = null;               // { item, ids, p }
  var phase = 'ask';            // ask | right | shown
  var wrongTries = 0;
  var IME_STALE = false;       // 아이패드 한글 IME 지연 조합 표시
  var run = { right: 0, wrong: 0 };

  var $ = function (id) { return document.getElementById(id); };
  var el = {};

  /* ---------------------------------------------------------------- state */

  function defaultState() {
    return { deck: 'all', order: 'seq', pos: {}, hist: {}, seed: {}, frozen: {} };
  }

  function loadState() {
    var s = defaultState();
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) {
        var o = JSON.parse(raw);
        if (o && typeof o === 'object') {
          if (typeof o.deck === 'string') s.deck = o.deck;
          if (o.order === 'rand' || o.order === 'seq') s.order = o.order;
          if (o.pos && typeof o.pos === 'object') s.pos = o.pos;
          if (o.hist && typeof o.hist === 'object') s.hist = o.hist;
          if (o.seed && typeof o.seed === 'object') s.seed = o.seed;
          if (o.frozen && typeof o.frozen === 'object') s.frozen = o.frozen;
        }
      }
    } catch (e) { /* ignore corrupt storage */ }
    return s;
  }

  var saveTimer = null;
  function save() {
    if (saveTimer) return;
    saveTimer = setTimeout(function () {
      saveTimer = null;
      try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch (e) {}
    }, 120);
  }
  function saveNow() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch (e) {}
  }

  /* ---------------------------------------------------------------- decks */

  function buildDefs() {
    var total = ITEMS.length;
    DEFS = [
      { k: 'all', label: '전체', short: '전체', range: [1, total] },
      { k: 'h1868', label: '고빈출 1~1868', short: '1~1868', range: [1, Math.min(1868, total)] },
      { k: 'h2500', label: '고빈출 1~2500', short: '1~2500', range: [1, Math.min(2500, total)] },
      { k: 't2501', label: '2501~6808', short: '2501~6808', range: [2501, total] }
    ];
    for (var s = 1; s <= total; s += 500) {
      var e = Math.min(s + 499, total);
      DEFS.push({ k: 'b' + s, label: s + '~' + e, short: s + '~' + e, range: [s, e], bucket: true });
    }
    DEFS.push({ k: 'wrong', label: '틀린 단어만', short: '틀린 단어', wrong: true });
  }

  function defOf(key) {
    for (var i = 0; i < DEFS.length; i++) if (DEFS[i].k === key) return DEFS[i];
    return DEFS[0];
  }

  function wrongIds() {
    var out = [];
    for (var k in S.hist) if (S.hist[k] === 0) out.push(Number(k));
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  function deckIds(def) {
    if (def.wrong) return wrongIds();
    var out = [];
    for (var i = def.range[0]; i <= def.range[1]; i++) out.push(i);
    return out;
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffled(ids, seed) {
    var r = mulberry32(seed), a = ids.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(r() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function posKey() { return S.deck + ':' + S.order; }

  function activeIds() {
    var def = defOf(S.deck);
    var key = posKey();
    var ids;
    if (def.wrong) {
      if (S.frozen[key] && S.frozen[key].length) ids = S.frozen[key].slice();
      else { ids = deckIds(def); S.frozen[key] = ids.slice(); save(); }
    } else {
      ids = deckIds(def);
    }
    if (S.order === 'rand') {
      if (!S.seed[key]) { S.seed[key] = Math.floor(Math.random() * 1e9); save(); }
      ids = shuffled(ids, S.seed[key]);
    }
    return ids;
  }

  /* -------------------------------------------------------------- grading */

  /* -------------------------------------------------------------- grading
   * 단어장(memorization) 암기팁 빈칸과 똑같은 규칙 — 두 앱의 '정답 처리'가 같아야 해요.
   * ① 그대로 적기 ② 어미만 다른 형태 ③ 조사·일반 꼬리만 빠진 짧은 형태
   * ④ 동사 어미만 붙은 긴 형태 · 흔한 말(하다·것)·반의어·부정형은 정답이 아니에요 */
  var ENDINGS = ['스럽다', '스러운', '스러움', '스럽게', '적이다', '적으로', '하게도', '합니다', '되었다', '입니다',
    '스럽', '롭다', '로운', '롭게', '적인', '하다', '한다', '하는', '하게', '했다', '하여', '해서', '되다', '된다',
    '되는', '되어', '되고', '이다', '였다', '이며', '롭', '적', '해', '된', '될', '다', '게', '히'];
  var TAIL_VERB = ['시키다', '스럽다', '스러운', '스러움', '스럽게', '합니다', '되었다', '입니다', '습니다', 'ㅂ니다',
    '적으로', '시키', '스럽', '스러', '러운', '러움', '하다', '한다', '하는', '하게', '했다', '하여', '해서', '되다',
    '된다', '되는', '되어', '되고', '이다', '였다', '이며', '해요', '네요', '었다', '았다', '였다', '적인', '해',
    '요', '죠', '적', '인', '히', '게', '음', '함', '됨', '임', '기', '한', '할', '하', '다'];
  var TAIL_GENERIC = ['수없다', '수있다', '만하다', '해지다', '해진다', '으로', '에서', '부터', '까지', '처럼',
    '보다', '수없', '수있', '만한', '만하', '하는', '하기', '가다', '간다', '갔다', '지다', '진다', '경우', '정도',
    '하던', '이며', '에는', '만큼', '의', '이', '가', '은', '는', '을', '를', '에', '와', '과', '도', '만', '로',
    '께', '것', '중', '등', '때', '듯', '채', '한', '할', '인', '음', '함', '됨', '임', '기', '적'];
  var TAIL_USER = TAIL_VERB.concat(TAIL_GENERIC);
  var GENERIC = {};
  ('강하다 강한 같게 같다 같은 것 경우 그 그냥 그런 나쁜 나타내 나타내다 너무 다르다 다른 다시 대하다 대한 더 ' +
   '되고 되는 되다 되어 되었다 된다 듯 따른 때 만하다 만한 많다 많은 매우 모두 못 밖 부분 사람 수 쉬운 시키다 ' +
   '시킨 싶다 싶은 아니 아니다 아주 안 않는 않다 약한 어려운 없는 없다 여기 여기다 여러 였다 위하다 위한 위해 ' +
   '이 이다 이런 이며 입니다 있는 있다 잘 저 저런 적다 적은 정도 좋다 좋은 채 크다 큰 통한 통해 하게 하나 ' +
   '하는 하다 하여 한다 합니다 해 해서 했다').split(' ').forEach(function (w) { if (w) GENERIC[w] = 1; });
  var GENERIC_PREFIX = ['하', '있', '없', '되', '시키', '많', '좋', '나타내', '대하', '위하', '같', '다르', '크', '아니', '않', '못하', '싶'];
  var NEG = ['모르', '못하', '반대', '아니', '않', '없'];

  function norm(s) {
    return String(s == null ? '' : s)
      .normalize('NFC')
      .toLowerCase()
      .replace(/[^0-9a-z가-힣ㄱ-ㅎㅏ-ㅣ]/g, '');
  }

  function stem(s) {
    var cur = s, changed = true, i, suf;
    while (changed) {
      changed = false;
      for (i = 0; i < ENDINGS.length; i++) {
        suf = ENDINGS[i];
        if (cur.length - suf.length >= 2 && cur.slice(-suf.length) === suf) {
          cur = cur.slice(0, -suf.length);
          changed = true;
          break;
        }
      }
    }
    return cur;
  }
  function isGeneric(s) {
    if (GENERIC[s]) return true;
    if (s.length <= 1 && GENERIC_PREFIX.indexOf(s) !== -1) return true;
    return false;
  }
  function isNeg(s) {
    for (var i = 0; i < NEG.length; i++) if (s.indexOf(NEG[i]) !== -1) return true;
    return false;
  }
  function tailOk(tail, table) {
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

  function accepts(input, answers) {
    var u0 = norm(input);
    if (!u0) return false;
    var i, n;
    for (i = 0; i < answers.length; i++) {
      n = norm(answers[i]);
      if (n && n === u0) return true;
    }
    if (u0.length < 2) return false;
    var us = stem(u0);
    if (isGeneric(u0) || isGeneric(us)) return false;
    for (i = 0; i < answers.length; i++) {
      n = norm(answers[i]);
      if (!n) continue;
      if (isNeg(u0) !== isNeg(n)) continue;
      var ns = stem(n);
      if (us.length >= 2 && us === ns) return true;
      if (ns.length >= 2 && us.indexOf(ns) === 0 && tailOk(us.slice(ns.length), TAIL_USER)) return true;
      if (us.length >= 2 && ns.indexOf(us) === 0 && tailOk(ns.slice(us.length), TAIL_GENERIC)) return true;
    }
    return false;
  }

  function chosung(s) {
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === ' ') continue;
      var c = ch.charCodeAt(0) - 0xAC00;
      out.push(c >= 0 && c < 11172 ? CHO[Math.floor(c / 588)] : ch);
    }
    return out.join(' ');
  }

  /* --------------------------------------------------------------------- */

  function fmt(n) { return Number(n).toLocaleString('ko-KR'); }

  function paint(focusNow) {
    var item = cur.item, ids = cur.ids, p = cur.p;

    el.word.textContent = item.w;
    var longest = 0;
    item.w.split(/\s+/).forEach(function (t) { longest = Math.max(longest, t.length); });
    el.word.className = 'word' + (longest >= 19 ? ' sz4' : longest >= 16 ? ' sz3' : longest >= 13 ? ' sz2' : '');
    el.pos.textContent = item.pos || '';
    el.pos.style.display = item.pos ? '' : 'none';
    el.pron.textContent = item.pron || '';
    el.counter.textContent = '#' + fmt(p + 1) + ' / ' + fmt(ids.length);
    el.bar.style.width = (ids.length ? (p / ids.length) * 100 : 0) + '%';

    // tip sentence with one inline blank
    el.tip.textContent = '';
    if (item.b) el.tip.appendChild(document.createTextNode(item.b));

    var wrap = document.createElement('span');
    wrap.className = 'blankWrap';
    var inp = document.createElement('input');
    inp.type = 'text';
    inp.id = 'blankInput';
    inp.className = 'blank';
    /* iOS 자동 수정·자동 대문자·맞춤법 검사를 꺼요 — 지운 글자가 되살아나는 원인이에요.
       (프로퍼티 대입은 속성으로 안 내려가서 setAttribute로 확실히) */
    inp.setAttribute('autocomplete', 'off');
    inp.setAttribute('autocapitalize', 'off');
    inp.setAttribute('autocorrect', 'off');
    inp.setAttribute('spellcheck', 'false');
    inp.setAttribute('inputmode', 'text');
    inp.setAttribute('enterkeyhint', 'done');
    inp.setAttribute('aria-label', '빈칸에 뜻을 입력하세요');
    var n = Math.max(4, Math.min(10, (item.x || '').length + 1));
    inp.style.width = 'calc(' + n + 'em + 14px)';
    inp.maxLength = 30;
    inp.placeholder = '빈칸';
    wrap.appendChild(inp);
    el.tip.appendChild(wrap);
    if (item.a) el.tip.appendChild(document.createTextNode(item.a));

    /* 입력은 폭만 조절해요 — 값(value)은 절대 다시 쓰지 않아서 지우다 글자가 되살아나지 않아요
       + 아이패드 한글 IME: 이전 카드의 조합 잔여가 새 카드에 늦게 들어오면 지워요. */
    var rafId = 0;
    inp._t0 = Date.now();
    inp._keyed = false;
    /* 이 카드로 넘어오기 직전 Enter가 한글 조합 중이었으면, 그 잔여가 이 빈칸에 늦게 들어올 수 있어요 */
    inp._imeStale = IME_STALE;
    IME_STALE = false;
    inp.addEventListener('compositionstart', function () { inp._composing = true; }, true);
    inp.addEventListener('compositionend', function () { inp._composing = false; }, true);
    inp.addEventListener('keydown', function (ev) {
      inp._keyed = true;
      inp._imeStale = false;
      /* 정답을 본 뒤 잠가 둔 입력창을 다시 치려고 하면 잠금을 풀고 새로 받아요 */
      if (inp.readOnly && !ev.isComposing) {
        var kk = ev.key || '';
        if (kk === 'Backspace' || kk.length === 1) {
          unfreezeInput(inp);
          if (phase !== 'ask' && inp.value !== '') {
            inp.value = '';
            inp.classList.remove('ok', 'shown');
          }
        }
      }
    }, true);
    inp.addEventListener('input', function () {
      if (inp._imeStale && !inp._keyed && Date.now() - inp._t0 < 1500) {
        inp._imeStale = false;
        inp.value = '';
        return;
      }
      if (rafId) return;
      rafId = requestAnimationFrame(function () {
        rafId = 0;
        var w = Math.max(4, Math.min(13, String(inp.value || '').length + 1));
        inp.style.width = 'calc(' + w + 'em + 14px)';
      });
    });

    el.feedback.textContent = '';
    el.hintRow.classList.remove('on');
    el.hintBtn.disabled = false;
    el.revealBtn.disabled = false;
    el.unknownBtn.classList.remove('hide');
    el.unknownBtn.textContent = '모르겠어요';
    el.checkBtn.textContent = '확인';
    el.speak.classList.remove('on');

    phase = 'ask';
    wrongTries = 0;

    if (focusNow) {
      /* 다음 카드로 넘어온 그 순간(사용자 제스처 안)에 바로 포커스 — iOS 키보드가 계속 열려 있어요 */
      try { inp.focus({ preventScroll: true }); } catch (e) { try { inp.focus(); } catch (e2) {} }
      try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e3) {}
      focusNow = false;
    } else if (window.matchMedia && window.matchMedia('(pointer:fine)').matches) {
      setTimeout(function () { try { inp.focus(); inp.select(); } catch (e) {} }, 40);
    }
  }

  function currentInput() { return document.getElementById('blankInput'); }

  /* ---- 아이패드 한글 IME 안전장치 ----
     채점·정답 공개 순간에 입력창을 readOnly로 잠가 조합 버퍼가 끼어들지 못하게 하고,
     다음 카드로 넘어갈 때는 옛 입력창을 비우고 blur()로 IME 세션을 끊은 뒤
     새 입력창 DOM을 만들어 포커스를 넣어요. */
  function freezeInput(inp) {
    if (!inp) return;
    try { inp.readOnly = true; } catch (e) {}
  }
  /* 한글 조합이 남아 있을 때만 잠가요 — 그렇지 않은 흐름(iPhone 가상 키보드)은 예전 그대로 둬요. */
  function freezeIfIme(inp) {
    if (!inp) return;
    if (!(inp._composing || IME_STALE)) return;
    freezeInput(inp);
  }
  function unfreezeInput(inp) {
    if (!inp) return;
    try { inp.readOnly = false; } catch (e) {}
  }
  function killIme() {
    var inp = currentInput();
    if (!inp) return;
    try { inp.value = ''; } catch (e) {}
    try { inp.readOnly = true; } catch (e) {}
    try { inp.blur(); } catch (e) {}
  }

  /* 정답을 보여 줄 때도 입력창을 그대로 두고 색만 바꿔요.
     DOM에서 없애면 포커스가 풀리며 iOS 가상 키보드가 내려가요. */
  function fillBlank(kind, text) {
    var inp = currentInput();
    if (!inp) return;
    inp.value = String(text == null ? '' : text);
    inp.classList.add(kind);
    var w = Math.max(4, Math.min(13, inp.value.length + 1));
    inp.style.width = 'calc(' + w + 'em + 14px)';
  }

  function showFeedback(html, cls) {
    el.feedback.className = 'feedback ' + (cls || '');
    el.feedback.innerHTML = html;
  }

  /* ------------------------------------------------------------- actions */

  function submit() {
    if (phase !== 'ask') { next(true); return; }
    var inp = currentInput();
    if (!inp) return;
    var v = inp.value;
    if (!norm(v)) { inp.focus(); pulse(); return; }
    if (accepts(v, cur.item.ans)) onRight();
    else onWrong();
  }

  function onRight() {
    phase = 'right';
    /* 채점 직전에 입력창을 잠가요 — 남은 한글 조합은 여기서 확정되고 바로 덮어써져요 */
    freezeIfIme(currentInput());
    fillBlank('ok', cur.item.x);
    S.hist[cur.item.i] = 1;
    run.right++;
    save();
    showFeedback(fbAnswerHtml(cur.item, '정답'), '');
    el.hintRow.classList.remove('on');
    el.unknownBtn.classList.add('hide');
    el.checkBtn.textContent = '다음';
    el.checkBtn.classList.remove('off');
  }

  function onWrong() {
    wrongTries++;
    pulse();
    var inp = currentInput();
    if (inp) {
      unfreezeInput(inp);
      inp.value = '';
      try { inp.focus(); } catch (e) {}
    }   /* 한 번만 비워요 — 입력창은 그대로 */
    el.hintRow.classList.add('on');
    if (wrongTries === 1) {
      showFeedback('<div class="fbWrong">아쉬워요, 한 번 더</div>', '');
    }
  }

  function pulse() {
    el.card.classList.remove('shake');
    void el.card.offsetWidth;
    el.card.classList.add('shake');
  }

  function showHint() {
    if (phase !== 'ask') return;
    var h = chosung(cur.item.x);
    showFeedback('<div class="fbHint">초성 · <b>' + esc(h) + '</b></div>', '');
    el.hintBtn.disabled = true;
  }

  function reveal() {
    if (phase === 'shown') { next(true); return; }
    if (phase === 'right') { next(true); return; }
    phase = 'shown';
    freezeIfIme(currentInput());
    fillBlank('shown', cur.item.x);
    S.hist[cur.item.i] = 0;
    run.wrong++;
    save();
    showFeedback(fbAnswerHtml(cur.item, '뜻'), '');
    el.hintRow.classList.add('on');
    el.hintBtn.disabled = true;
    el.revealBtn.disabled = true;
    el.unknownBtn.classList.add('hide');
    el.checkBtn.textContent = '다음';
    /* 정답을 본 뒤에도 키보드를 닫지 않아요 — Enter(또는 다음) 한 번이면 다음 빈칸으로 이어져요 */
    var rin = currentInput();
    if (rin) {
      try { rin.focus({ preventScroll: true }); } catch (e) { try { rin.focus(); } catch (e2) {} }
      try { rin.select(); } catch (e3) {}
    }
  }

  /* focusNow=true → 다음 카드를 그리자마자 빈칸에 포커스 (Enter·버튼을 누른 제스처 안에서 동기 실행) */
  function next(focusNow) {
    /* 옛 입력창을 비우고 blur()로 한글 IME 세션을 끊어요 — 남은 조합이 새 카드로 새지 않게 */
    killIme();
    var key = posKey();
    var p = (S.pos[key] || 0) + 1;
    if (p >= cur.ids.length) {
      S.pos[key] = cur.ids.length;
      saveNow();
      showDone();
      return;
    }
    S.pos[key] = p;
    save();
    loadCard(!!focusNow);
  }

  function loadCard(focusNow) {
    var def = defOf(S.deck);
    var ids = activeIds();
    var key = posKey();
    var p = S.pos[key];
    if (typeof p !== 'number' || p < 0) p = 0;
    if (p >= ids.length) { showDone(); return; }
    var item = BYID.get(ids[p]);
    if (!item) { p = 0; item = BYID.get(ids[0]); }
    cur = { item: item, ids: ids, p: p };
    hideDone();
    paint(focusNow);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* 정답 공개 — 뜻 전체 + 비슷한 말 */
  function fbAnswerHtml(item, label) {
    var html = '<div class="fbRight"><span class="lbl">' + esc(label) + '</span>'
      + '<span class="mean">' + esc(item.mean) + '</span>';
    var sy = item.sy || [], parts = [];
    sy.forEach(function (t) {
      var p = String(t).split('|');
      if (p.length > 1) parts.push('<b>' + esc(p[0]) + '</b> ' + esc(p[1]));
    });
    if (parts.length) html += '<span class="syn">비슷한 말 · ' + parts.join(' · ') + '</span>';
    return html + '</div>';
  }

  function speak() {
    if (!cur) return;
    var w = cur.item.w;
    try {
      if (!window.speechSynthesis) return;
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(w);
      u.lang = 'en-US';
      u.rate = 0.88;
      el.speak.classList.add('on');
      u.onend = function () { el.speak.classList.remove('on'); };
      u.onerror = function () { el.speak.classList.remove('on'); };
      window.speechSynthesis.speak(u);
    } catch (e) { el.speak.classList.remove('on'); }
  }

  /* ---------------------------------------------------------------- sheet */

  function openSheet() {
    buildDeckChips();
    buildStatLine();
    el.sheet.hidden = false;
    el.overlay.hidden = false;
    var seg = el.orderSeg.querySelectorAll('button');
    for (var i = 0; i < seg.length; i++) seg[i].classList.toggle('sel', seg[i].getAttribute('data-order') === S.order);
  }

  function closeSheet() {
    el.sheet.hidden = true;
    el.overlay.hidden = true;
  }

  function buildDeckChips() {
    el.deckChips.textContent = '';
    var wrongCount = wrongIds().length;

    function mk(def) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = def.short;
      if (def.wrong) {
        b.textContent = '틀린 단어만' + (wrongCount ? ' ' + fmt(wrongCount) : '');
        if (!wrongCount) b.disabled = true;
      }
      if (def.k === S.deck) b.classList.add('sel');
      b.addEventListener('click', function () {
        if (S.deck !== def.k) run = { right: 0, wrong: 0 };
        S.deck = def.k;
        closeSheet();
        loadCard();
        updateDeckName();
        save();
      });
      el.deckChips.appendChild(b);
    }

    DEFS.filter(function (d) { return !d.bucket; }).forEach(mk);

    var divider = document.createElement('div');
    divider.className = 'groupTitle wide';
    divider.style.cssText = 'margin:16px 0 0;color:#B0B8C1';
    divider.textContent = '500단어 단위';
    el.deckChips.appendChild(divider);

    var wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;width:100%';
    wrap.className = 'wide';
    DEFS.filter(function (d) { return d.bucket; }).forEach(function (def) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = def.short;
      if (def.k === S.deck) b.classList.add('sel');
      b.addEventListener('click', function () {
        if (S.deck !== def.k) run = { right: 0, wrong: 0 };
        S.deck = def.k;
        closeSheet();
        loadCard();
        updateDeckName();
        save();
      });
      wrap.appendChild(b);
    });
    el.deckChips.appendChild(wrap);
  }

  function buildStatLine() {
    var hist = S.hist, right = 0, wrong = 0;
    for (var k in hist) { if (hist[k] === 1) right++; else if (hist[k] === 0) wrong++; }
    el.statLine.innerHTML =
      '맞힌 단어 <b>' + fmt(right) + '</b> · 틀린 단어 <b>' + fmt(wrong) + '</b>' +
      (right + wrong ? ' <span style="color:#B0B8C1">/ 전체 ' + fmt(ITEMS.length) + '</span>' : '');
  }

  function updateDeckName() {
    var def = defOf(S.deck);
    var ids = activeIds();
    el.deckName.textContent = def.wrong ? '틀린 단어만' : def.short;
    el.counter.textContent = '#' + fmt(Math.min((S.pos[posKey()] || 0) + 1, ids.length)) + ' / ' + fmt(ids.length);
  }

  /* ----------------------------------------------------------------- done */

  function showDone() {
    var key = posKey();
    var def = defOf(S.deck);
    var ids = def.wrong && S.frozen[key] ? S.frozen[key] : deckIds(def);
    var total = ids.length;
    var right = 0, wrong = 0;
    for (var i = 0; i < total; i++) {
      var h = S.hist[ids[i]];
      if (h === 1) right++; else if (h === 0) wrong++;
    }
    el.doneTitle.textContent = total ? '구간 끝까지 왔어요' : '이 구간은 비어 있어요';
    el.doneStat.innerHTML = total
      ? '이번 구간 ' + fmt(total) + '개 · 맞힌 <b style="color:#191F28">' + fmt(right) + '</b> · 틀린 <b style="color:#191F28">' + fmt(wrong) + '</b>'
      : '다른 구간을 골라 주세요.';
    var wc = wrongIds().length;
    el.doneWrong.textContent = wc ? '틀린 단어 ' + fmt(wc) + '개 복습' : '틀린 단어 없음';
    el.doneWrong.disabled = !wc;
    el.doneWrong.style.opacity = wc ? '1' : '.45';
    el.done.hidden = false;
  }

  function hideDone() { el.done.hidden = true; }

  /* ----------------------------------------------------------------- init */

  function wire() {
    el.checkBtn.addEventListener('click', function () { submit(); });
    el.unknownBtn.addEventListener('click', function () {
      if (phase === 'ask') reveal(); else next(true);
    });
    el.hintBtn.addEventListener('click', showHint);
    el.revealBtn.addEventListener('click', reveal);
    el.speak.addEventListener('click', speak);
    el.deckBtn.addEventListener('click', openSheet);
    el.sheetClose.addEventListener('click', closeSheet);
    el.overlay.addEventListener('click', closeSheet);
    el.orderSeg.addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-order]');
      if (!b) return;
      S.order = b.getAttribute('data-order');
      var seg = el.orderSeg.querySelectorAll('button');
      for (var i = 0; i < seg.length; i++) seg[i].classList.toggle('sel', seg[i] === b);
      saveNow();
      closeSheet();
      loadCard();
      updateDeckName();
    });
    el.resetBtn.addEventListener('click', function () {
      if (!window.confirm('진도와 틀린 단어 기록을 모두 지울까요?')) return;
      S = defaultState();
      saveNow();
      closeSheet();
      run = { right: 0, wrong: 0 };
      loadCard();
      updateDeckName();
    });
    el.doneWrong.addEventListener('click', function () {
      if (!wrongIds().length) return;
      S.deck = 'wrong';
      S.frozen['wrong:' + S.order] = null;
      delete S.frozen['wrong:' + S.order];
      S.pos['wrong:' + S.order] = 0;
      run = { right: 0, wrong: 0 };
      saveNow();
      hideDone();
      loadCard();
      updateDeckName();
    });
    el.doneAgain.addEventListener('click', function () {
      S.pos[posKey()] = 0;
      if (defOf(S.deck).wrong) delete S.frozen[posKey()];
      run = { right: 0, wrong: 0 };
      saveNow();
      hideDone();
      loadCard();
    });
    el.doneDeck.addEventListener('click', function () {
      hideDone();
      S.pos[posKey()] = 0;
      run = { right: 0, wrong: 0 };
      openSheet();
    });
    el.tip.addEventListener('click', function () {
      if (phase !== 'ask') return;
      var inp = currentInput();
      if (inp) inp.focus();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      if (e.isComposing || e.keyCode === 229) { IME_STALE = true; return; }
      if (!el.sheet.hidden) return;
      if (!el.done.hidden) return;
      e.preventDefault();
      if (phase === 'ask') submit(); else next(true);
    });
  }

  function boot() {
    el = {
      card: $('card'), word: $('word'), pos: $('pos'), pron: $('pron'), tip: $('tip'),
      feedback: $('feedback'), hintRow: document.querySelector('.hintRow'),
      hintBtn: $('hintBtn'), revealBtn: $('revealBtn'), speak: $('speak'),
      counter: $('counter'), bar: $('barFill'), deckBtn: $('deckBtn'), deckName: $('deckName'),
      unknownBtn: $('unknownBtn'), checkBtn: $('checkBtn'),
      sheet: $('sheet'), overlay: $('overlay'), sheetClose: $('sheetClose'),
      deckChips: $('deckChips'), orderSeg: $('orderSeg'), statLine: $('statLine'), resetBtn: $('resetBtn'),
      done: $('done'), doneTitle: $('doneTitle'), doneStat: $('doneStat'),
      doneWrong: $('doneWrong'), doneAgain: $('doneAgain'), doneDeck: $('doneDeck'),
      loading: $('loading')
    };

    wire();

    fetch('tips_data.json', { cache: 'no-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        var src = data.items || [];
        ITEMS = src;
        src.forEach(function (it) {
          var pron = extractPron(it);
          BYID.set(it.i, {
            i: it.i, w: it.w, pos: it.pos, mean: it.mean, b: it.b, a: it.a,
            x: it.x, ans: it.ans || [], pron: it.pr || pron, sy: it.sy || []
          });
        });
        buildDefs();
        S = loadState();
        if (!defOf(S.deck) ) S.deck = 'all';
        el.loading.classList.add('hide');
        loadCard();
        updateDeckName();
        window.__tipquiz = { items: ITEMS, state: S, defs: DEFS, accepts: accepts, stem: stem, norm: norm };
      })
      .catch(function (err) {
        el.loading.innerHTML = '<div class="loadingText">데이터를 불러오지 못했어요.<br>' + esc(String(err && err.message || err)) + '</div>';
        window.__tipquizError = String(err && err.message || err);
      });
  }

  function extractPron(it) {
    var m = String(it.b + '___' + it.a).match(/\(([가-힣\s·]{2,20})\)/);
    return m ? m[1].trim() : '';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
