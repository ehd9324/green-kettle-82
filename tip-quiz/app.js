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

  var ENDINGS = ['스럽다', '스러운', '스럽게', '롭다', '로운', '롭게', '적이다', '적인', '적으로',
    '하다', '한다', '하는', '하게', '했다', '합니다', '하여', '해서', '해',
    '되다', '된다', '되는', '되었다', '된', '될', '되어', '되고',
    '이다', '였다', '입니다', '하는', '한다', '했다', '한', '할',
    '의', '게', '히', '로', '으로', '인', '다'];

  ENDINGS.sort(function (a, b) { return b.length - a.length; });

  function norm(s) {
    return String(s == null ? '' : s)
      .normalize('NFC')
      .replace(/[\s.,·ㆍ'"’“”()\[\]{}…!?~\-–—:;\/]/g, '')
      .toLowerCase();
  }

  function stem(s) {
    var cur = s, changed = true;
    while (changed) {
      changed = false;
      for (var i = 0; i < ENDINGS.length; i++) {
        var suf = ENDINGS[i];
        if (cur.length - suf.length >= 2 && cur.slice(-suf.length) === suf) {
          cur = cur.slice(0, -suf.length);
          changed = true;
          break;
        }
      }
    }
    return cur;
  }

  function isEndingOnly(s) {
    var cur = s, changed = true;
    while (changed && cur) {
      changed = false;
      for (var i = 0; i < ENDINGS.length; i++) {
        var suf = ENDINGS[i];
        if (cur === suf) { cur = ''; changed = true; break; }
        if (cur.length > suf.length && cur.slice(0, suf.length) === suf) {
          cur = cur.slice(suf.length); changed = true; break;
        }
      }
    }
    return cur === '';
  }

  function accepts(input, answers) {
    var u = norm(input);
    if (!u) return false;
    var us = stem(u);
    for (var i = 0; i < answers.length; i++) {
      var n = norm(answers[i]);
      if (!n) continue;
      if (u === n) return true;
      var as = stem(n);
      if (us === as) return true;
      if (us.length >= 2 && n.length > us.length && n.slice(0, us.length) === us && isEndingOnly(n.slice(us.length))) return true;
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

  function paint() {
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
    inp.autocomplete = 'off';
    inp.autocapitalize = 'off';
    inp.autocorrect = 'off';
    inp.spellcheck = false;
    inp.setAttribute('enterkeyhint', 'done');
    inp.setAttribute('aria-label', '빈칸에 뜻을 입력하세요');
    var n = Math.max(3, Math.min(12, (item.x || '').length));
    inp.style.width = 'calc(' + n + 'em + 14px)';
    inp.maxLength = 30;
    inp.placeholder = '빈칸';
    wrap.appendChild(inp);
    el.tip.appendChild(wrap);
    if (item.a) el.tip.appendChild(document.createTextNode(item.a));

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

    if (window.matchMedia && window.matchMedia('(pointer:fine)').matches) {
      setTimeout(function () { try { inp.focus(); inp.select(); } catch (e) {} }, 40);
    }
  }

  function currentInput() { return document.getElementById('blankInput'); }

  function fillBlank(kind, text) {
    var inp = currentInput();
    if (!inp) return;
    var span = document.createElement('span');
    span.className = 'blank ' + kind;
    span.textContent = text;
    inp.parentNode.replaceChild(span, inp);
  }

  function showFeedback(html, cls) {
    el.feedback.className = 'feedback ' + (cls || '');
    el.feedback.innerHTML = html;
  }

  /* ------------------------------------------------------------- actions */

  function submit() {
    if (phase !== 'ask') { next(); return; }
    var inp = currentInput();
    if (!inp) return;
    var v = inp.value;
    if (!norm(v)) { inp.focus(); pulse(); return; }
    if (accepts(v, cur.item.ans)) onRight();
    else onWrong();
  }

  function onRight() {
    phase = 'right';
    fillBlank('ok', cur.item.x);
    S.hist[cur.item.i] = 1;
    run.right++;
    save();
    var ms = '';
    showFeedback('<div class="fbRight"><span>정답</span><span class="mean">' + esc(cur.item.mean) + '</span></div>', '');
    el.hintRow.classList.remove('on');
    el.unknownBtn.classList.add('hide');
    el.checkBtn.textContent = '다음';
    el.checkBtn.classList.remove('off');
  }

  function onWrong() {
    wrongTries++;
    pulse();
    var inp = currentInput();
    if (inp) { inp.select(); }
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
    if (phase === 'shown') { next(); return; }
    if (phase === 'right') { next(); return; }
    phase = 'shown';
    fillBlank('shown', cur.item.x);
    S.hist[cur.item.i] = 0;
    run.wrong++;
    save();
    showFeedback(
      '<div class="fbRight"><span class="lbl">뜻</span>' +
      '<span class="mean">' + esc(cur.item.mean) + '</span></div>',
      '');
    el.hintRow.classList.add('on');
    el.hintBtn.disabled = true;
    el.revealBtn.disabled = true;
    el.unknownBtn.classList.add('hide');
    el.checkBtn.textContent = '다음';
  }

  function next() {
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
    loadCard();
  }

  function loadCard() {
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
    paint();
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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
      if (phase === 'ask') reveal(); else next();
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
      if (e.isComposing || e.keyCode === 229) return;
      if (!el.sheet.hidden) return;
      if (!el.done.hidden) return;
      e.preventDefault();
      if (phase === 'ask') submit(); else next();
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
            x: it.x, ans: it.ans || [], pron: pron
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
