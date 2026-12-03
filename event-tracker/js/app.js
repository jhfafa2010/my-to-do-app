/* 응모 이벤트 관리 — 화면과 동작 */
(function () {
  'use strict';

  var DAY = 86400000;
  var APP_ID = 'event-tracker';
  // 같은 도메인의 다른 앱과 저장 키가 겹치지 않도록 '앱ID:키이름' 형식을 쓴다
  var KEY = function (name) { return APP_ID + ':' + name; };
  var LS_NOTIFY = KEY('notify');
  var LS_NOTIFIED = KEY('notified');
  var WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  var state = {
    events: [],
    filter: 'pending',
    editingId: null,
    draftImage: null,     // Blob | null  (새로 고른 사진)
    removeImage: false,   // 수정 중 기존 사진 지우기
    oldImageUrl: null,
    urls: [],             // 화면에 붙인 objectURL (해제용)
    confirmId: null,
    saving: false,
    viewerUrl: null
  };

  var el = {};

  /* ---------- 날짜 유틸 ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function toYMD(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function todayYMD() { return toYMD(new Date()); }
  function parseYMD(s) {
    var p = String(s || '').split('-');
    if (p.length !== 3) return null;
    var y = Number(p[0]), m = Number(p[1]), d = Number(p[2]);
    if (!y || !m || !d) return null;
    var dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return dt;
  }
  function isYMD(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !!parseYMD(s); }
  function daysUntil(ymd) {
    var t = parseYMD(ymd);
    if (!t) return null;
    return Math.round((t.getTime() - parseYMD(todayYMD()).getTime()) / DAY);
  }
  function formatKo(ymd) {
    var d = parseYMD(ymd);
    if (!d) return '';
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + WEEKDAYS[d.getDay()] + ')';
  }
  function rangeKo(start, end) {
    if (!start && !end) return '';
    if (start && end) return formatKo(start) + ' ~ ' + formatKo(end);
    return formatKo(start || end);
  }
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'ev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
  }

  /* ---------- 알림 텍스트 ---------- */
  function ddayLabel(ev) {
    var d = daysUntil(ev.announceDate);
    if (d === null) return { text: '—', cls: '' };
    if (ev.status !== 'pending') return { text: '완료', cls: 'is-done' };
    if (d === 0) return { text: '오늘 발표', cls: 'is-today' };
    if (d > 0 && d <= 3) return { text: 'D-' + d, cls: 'is-soon' };
    if (d > 0) return { text: 'D-' + d, cls: '' };
    return { text: 'D+' + Math.abs(d), cls: 'is-past' };
  }

  var STATUS_TEXT = { pending: '발표 대기', won: '당첨', lost: '미당첨' };

  /* ---------- 토스트 ---------- */
  var toastTimer = null;
  function toast(msg) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 2200);
  }

  /* ---------- 사진 ---------- */
  function compressImage(file, maxSide, quality) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          var scale = Math.min(1, maxSide / Math.max(w, h));
          var cw = Math.max(1, Math.round(w * scale));
          var ch = Math.max(1, Math.round(h * scale));
          var canvas = document.createElement('canvas');
          canvas.width = cw;
          canvas.height = ch;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, cw, ch);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, cw, ch);
          canvas.toBlob(function (blob) {
            URL.revokeObjectURL(url);
            if (!blob) { reject(new Error('사진 변환에 실패했습니다.')); return; }
            resolve(blob);
          }, 'image/jpeg', quality);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('사진을 읽지 못했습니다. 다른 사진으로 시도해 주세요.'));
      };
      img.src = url;
    });
  }

  function prepareImage(file) {
    return compressImage(file, 1600, 0.74).then(function (blob) {
      if (blob.size <= 850 * 1024) return blob;
      return compressImage(file, 1200, 0.6).then(function (smaller) {
        return smaller.size < blob.size ? smaller : blob;
      });
    });
  }

  function blobToDataURL(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
      r.readAsDataURL(blob);
    });
  }

  function dataURLToBlob(dataUrl) {
    return fetch(dataUrl).then(function (res) { return res.blob(); });
  }

  function objectUrl(blob) {
    var u = URL.createObjectURL(blob);
    state.urls.push(u);
    return u;
  }

  function releaseUrls() {
    state.urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
    state.urls = [];
  }

  /* ---------- 렌더 ---------- */
  function sortForList(list) {
    return list.slice().sort(function (a, b) {
      var ap = a.status === 'pending' ? 0 : 1;
      var bp = b.status === 'pending' ? 0 : 1;
      if (ap !== bp) return ap - bp;
      if (ap === 0) {
        if (a.announceDate !== b.announceDate) return a.announceDate < b.announceDate ? -1 : 1;
        return (a.createdAt || '') < (b.createdAt || '') ? -1 : 1;
      }
      if (a.announceDate !== b.announceDate) return a.announceDate > b.announceDate ? -1 : 1;
      return (a.createdAt || '') > (b.createdAt || '') ? -1 : 1;
    });
  }

  function filtered() {
    var evs = state.events;
    if (state.filter === 'pending') return sortForList(evs.filter(function (e) { return e.status === 'pending'; }));
    if (state.filter === 'done') return sortForList(evs.filter(function (e) { return e.status !== 'pending'; }));
    return sortForList(evs);
  }

  function render() {
    var evs = state.events;
    var pending = evs.filter(function (e) { return e.status === 'pending'; });
    var done = evs.filter(function (e) { return e.status !== 'pending'; });

    el.statPending.textContent = String(pending.length);
    el.statTotal.textContent = String(evs.length);
    el.cntPending.textContent = String(pending.length);
    el.cntDone.textContent = String(done.length);
    el.cntAll.textContent = String(evs.length);

    /* 가장 가까운 발표 */
    var upcoming = pending.filter(function (e) { return daysUntil(e.announceDate) >= 0; });
    el.statNearest.classList.remove('is-today', 'is-soon');
    if (upcoming.length) {
      var nearest = upcoming.sort(function (a, b) {
        return daysUntil(a.announceDate) - daysUntil(b.announceDate);
      })[0];
      var d = daysUntil(nearest.announceDate);
      el.statNearest.textContent = d === 0 ? '오늘' : 'D-' + d;
      el.statNearest.classList.add(d === 0 ? 'is-today' : (d <= 3 ? 'is-soon' : ''));
      el.statNearestNote.textContent = nearest.name;
    } else if (pending.length) {
      var latest = pending.slice().sort(function (a, b) {
        return daysUntil(b.announceDate) - daysUntil(a.announceDate);
      })[0];
      el.statNearest.textContent = 'D+' + Math.abs(daysUntil(latest.announceDate));
      el.statNearestNote.textContent = '지난 발표 미확인 · ' + latest.name;
    } else {
      el.statNearest.textContent = '—';
      el.statNearestNote.textContent = '예정된 발표가 없어요';
    }

    /* 필터 탭 */
    Array.prototype.forEach.call(el.tabs, function (tab) {
      var on = tab.getAttribute('data-filter') === state.filter;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    /* 목록 */
    releaseUrls();
    var list = filtered();
    el.list.textContent = '';
    list.forEach(function (ev) { el.list.appendChild(buildCard(ev)); });

    el.empty.hidden = list.length > 0;
    if (!list.length) {
      if (state.filter === 'pending') {
        el.emptyTitle.textContent = '발표를 기다리는 이벤트가 없어요';
        el.emptyBody.textContent = '발표일이 지난 응모는 상태를 바꿔 정리해 주세요.';
      } else if (state.filter === 'done') {
        el.emptyTitle.textContent = '정리된 발표가 아직 없어요';
        el.emptyBody.textContent = '당첨·미당첨으로 표시하면 여기에 모입니다.';
      } else {
        el.emptyTitle.textContent = '아직 등록한 이벤트가 없어요';
        el.emptyBody.textContent = '아래 "이벤트 추가"를 눌러 첫 응모를 기록해 보세요.';
      }
    }

    renderDueBanner(pending);
    renderNotifyButton();
  }

  function buildCard(ev) {
    var li = document.createElement('li');
    li.className = 'card';
    li.setAttribute('data-id', ev.id);

    var d = daysUntil(ev.announceDate);
    if (ev.status === 'pending') {
      if (d === 0) li.classList.add('is-today');
      else if (d > 0 && d <= 3) li.classList.add('is-soon');
    }

    /* 썸네일 */
    var thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'thumb';
    thumb.setAttribute('data-act', 'view');
    thumb.setAttribute('aria-label', ev.name + ' 캡처 사진 보기');
    if (ev.image) {
      var img = document.createElement('img');
      img.alt = '';
      img.src = objectUrl(ev.image);
      thumb.appendChild(img);
      if (ev.image.size > 0) {
        var hint = document.createElement('span');
        hint.className = 'zoom-hint';
        hint.textContent = '확대';
        thumb.appendChild(hint);
      }
    } else {
      var ph = document.createElement('span');
      ph.className = 'thumb-ph';
      ph.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-image"/></svg>';
      thumb.appendChild(ph);
      thumb.setAttribute('aria-label', '사진 없음 · ' + ev.name);
    }

    /* 본문 */
    var body = document.createElement('div');
    body.className = 'card-body';

    var top = document.createElement('div');
    top.className = 'card-top';

    var name = document.createElement('h2');
    name.className = 'card-name';
    name.textContent = ev.name;

    var badge = document.createElement('span');
    var lab = ddayLabel(ev);
    badge.className = 'dday ' + lab.cls;
    badge.textContent = lab.text;

    top.appendChild(name);
    top.appendChild(badge);
    body.appendChild(top);

    var meta = document.createElement('p');
    meta.className = 'card-meta';
    var ann = document.createElement('span');
    ann.appendChild(document.createTextNode('발표 '));
    var annB = document.createElement('b');
    annB.textContent = formatKo(ev.announceDate);
    ann.appendChild(annB);
    meta.appendChild(ann);
    var rng = rangeKo(ev.startDate, ev.endDate);
    if (rng) {
      var rngSpan = document.createElement('span');
      rngSpan.textContent = '응모 ' + rng;
      meta.appendChild(rngSpan);
    }
    body.appendChild(meta);

    if (ev.prize) {
      var prize = document.createElement('p');
      prize.className = 'card-prize';
      prize.textContent = ev.prize;
      body.appendChild(prize);
    }

    var foot = document.createElement('div');
    foot.className = 'card-foot';

    var pill = document.createElement('span');
    pill.className = 'pill st-' + ev.status;
    pill.textContent = STATUS_TEXT[ev.status] || '발표 대기';

    var actions = document.createElement('div');
    actions.className = 'actions';

    var icsBtn = document.createElement('button');
    icsBtn.type = 'button';
    icsBtn.className = 'act primary-act';
    icsBtn.setAttribute('data-act', 'ics');
    icsBtn.setAttribute('aria-label', ev.name + ' 발표일을 캘린더에 추가');
    icsBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-cal"/></svg>알림';

    var editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'act icon-only';
    editBtn.setAttribute('data-act', 'edit');
    editBtn.setAttribute('aria-label', ev.name + ' 수정');
    editBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-pencil"/></svg>';

    var delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'act icon-only is-danger';
    delBtn.setAttribute('data-act', 'delete');
    delBtn.setAttribute('aria-label', ev.name + ' 삭제');
    delBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-trash"/></svg>';

    actions.appendChild(icsBtn);
    actions.appendChild(editBtn);
    actions.appendChild(delBtn);

    foot.appendChild(pill);
    foot.appendChild(actions);
    body.appendChild(foot);

    li.appendChild(thumb);
    li.appendChild(body);

    /* 삭제 확인 (인라인) */
    if (state.confirmId === ev.id) {
      var bar = document.createElement('div');
      bar.className = 'confirm-bar';
      var txt = document.createElement('span');
      txt.className = 'confirm-text';
      txt.textContent = '이 이벤트를 지울까요?';
      var yes = document.createElement('button');
      yes.type = 'button';
      yes.className = 'act is-danger';
      yes.setAttribute('data-act', 'delete-confirm');
      yes.textContent = '삭제';
      var no = document.createElement('button');
      no.type = 'button';
      no.className = 'act';
      no.setAttribute('data-act', 'delete-cancel');
      no.textContent = '취소';
      bar.appendChild(txt);
      bar.appendChild(no);
      bar.appendChild(yes);
      li.appendChild(bar);
    }

    return li;
  }

  /* ---------- 오늘/내일 발표 배너 ---------- */
  function dueEvents(pending) {
    return pending.filter(function (e) {
      var d = daysUntil(e.announceDate);
      return d === 0 || d === 1;
    }).sort(function (a, b) { return daysUntil(a.announceDate) - daysUntil(b.announceDate); });
  }

  function renderDueBanner(pending) {
    var due = dueEvents(pending || state.events.filter(function (e) { return e.status === 'pending'; }));
    if (!due.length) {
      el.banner.hidden = true;
      return;
    }
    var today = due.filter(function (e) { return daysUntil(e.announceDate) === 0; });
    var tomorrow = due.filter(function (e) { return daysUntil(e.announceDate) === 1; });
    var parts = [];
    if (today.length) parts.push('오늘 발표 ' + today.length + '건');
    if (tomorrow.length) parts.push('내일 발표 ' + tomorrow.length + '건');
    el.bannerTitle.textContent = parts.join(' · ');
    var names = due.slice(0, 3).map(function (e) { return e.name; }).join(', ');
    el.bannerBody.textContent = due.length > 3 ? names + ' 외 ' + (due.length - 3) + '건' : names;
    el.banner.hidden = false;
  }

  /* ---------- 알림 ---------- */
  function notifyPref() {
    try { return localStorage.getItem(LS_NOTIFY) === '1'; } catch (e) { return false; }
  }
  function setNotifyPref(on) {
    try { localStorage.setItem(LS_NOTIFY, on ? '1' : '0'); } catch (e) {}
  }
  function permission() {
    return ('Notification' in window) ? Notification.permission : 'unsupported';
  }
  function notifyActive() {
    return notifyPref() && permission() === 'granted';
  }

  function renderNotifyButton() {
    var on = notifyActive();
    if (!el.btnNotify) return;
    el.btnNotify.classList.toggle('is-on', on);
    el.btnNotify.setAttribute('aria-pressed', on ? 'true' : 'false');
    el.btnNotify.setAttribute('aria-label', on ? '브라우저 알림 끄기' : '브라우저 알림 켜기');
    var use = el.notifyUse;
    if (use) use.setAttribute('href', on ? '#i-bell' : '#i-bell-off');
    if (el.notifySwitch) el.notifySwitch.checked = on;
    if (el.notifyDesc) {
      if (permission() === 'denied') {
        el.notifyDesc.textContent = '브라우저에서 알림이 차단되어 있어요. 크롬 설정에서 허용해 주세요.';
      } else if (permission() === 'unsupported') {
        el.notifyDesc.textContent = '이 브라우저는 알림을 지원하지 않아요. 앱 안 배너로 알려 드립니다.';
      } else {
        el.notifyDesc.textContent = on ? '켜짐 · 앱을 열 때 오늘·내일 발표를 알려 드려요'
          : '켜면 오늘·내일 발표 이벤트를 알려 드려요';
      }
    }
  }

  function requestPermission() {
    if (!('Notification' in window)) return Promise.resolve('unsupported');
    try {
      var res = Notification.requestPermission(function (p) { return p; });
      if (res && typeof res.then === 'function') return res.catch(function () { return Notification.permission; });
      return Promise.resolve(Notification.permission);
    } catch (e) {
      return Promise.resolve(permission());
    }
  }

  function showSystemNotification(title, body, tag) {
    return navigator.serviceWorker.getRegistration().then(function (reg) {
      if (!reg) throw new Error('no-registration');
      return reg.showNotification(title, {
        body: body,
        tag: tag,
        icon: 'icons/icon-192.png',
        badge: 'icons/icon-192.png',
        lang: 'ko',
        data: { url: './' }
      });
    }).then(function () { return true; }).catch(function () { return false; });
  }

  function alreadyNotified() {
    var today = todayYMD();
    try {
      var raw = localStorage.getItem(LS_NOTIFIED);
      var obj = raw ? JSON.parse(raw) : null;
      if (!obj || obj.date !== today) return { date: today, ids: [] };
      if (!Array.isArray(obj.ids)) return { date: today, ids: [] };
      return obj;
    } catch (e) {
      return { date: today, ids: [] };
    }
  }

  function saveNotified(obj) {
    try { localStorage.setItem(LS_NOTIFIED, JSON.stringify(obj)); } catch (e) {}
  }

  function sendDueNotifications() {
    if (!notifyActive()) return;
    var due = dueEvents(state.events.filter(function (e) { return e.status === 'pending'; }));
    if (!due.length) return;
    var store = alreadyNotified();
    var targets = due.filter(function (e) { return store.ids.indexOf(e.id) === -1; });
    if (!targets.length) return;
    targets.forEach(function (ev) {
      var d = daysUntil(ev.announceDate);
      var title = d === 0 ? '오늘 발표: ' + ev.name : '내일 발표: ' + ev.name;
      var body = (ev.prize ? ev.prize + ' · ' : '') + formatKo(ev.announceDate) + ' 발표';
      showSystemNotification(title, body, 'announce-' + ev.id).then(function (ok) {
        if (ok) {
          store.ids.push(ev.id);
          saveNotified(store);
        }
      });
    });
  }

  async function toggleNotify() {
    if (notifyActive()) {
      setNotifyPref(false);
      renderNotifyButton();
      toast('브라우저 알림을 껐어요');
      return;
    }
    if (!('Notification' in window)) {
      setNotifyPref(false);
      renderNotifyButton();
      toast('이 브라우저는 알림을 지원하지 않아요. 앱 안 배너로 알려 드릴게요.');
      return;
    }
    var perm = await requestPermission();
    if (perm === 'granted') {
      setNotifyPref(true);
      renderNotifyButton();
      toast('알림을 켰어요. 앱을 열 때 챙겨 드릴게요.');
      sendDueNotifications();
    } else if (perm === 'denied') {
      setNotifyPref(false);
      renderNotifyButton();
      toast('브라우저에서 알림이 차단되어 있어요. 크롬 설정 → 알림에서 허용해 주세요.');
    } else {
      setNotifyPref(false);
      renderNotifyButton();
      toast('알림 권한이 허용되지 않았어요.');
    }
  }

  /* ---------- 캘린더 파일 ---------- */
  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      if (a.parentNode) a.parentNode.removeChild(a);
    }, 1500);
  }

  function addToCalendar(ev) {
    var text = window.IcsFile.build(ev);
    var blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
    downloadBlob(blob, window.IcsFile.fileName(ev));
    toast('캘린더 파일을 내려받았어요. 열어서 일정을 추가하세요.');
  }

  /* ---------- 시트 ---------- */
  function openSheet(mode, ev) {
    state.editingId = ev ? ev.id : null;
    state.draftImage = null;
    state.removeImage = false;
    state.saving = false;

    el.sheetTitle.textContent = ev ? '이벤트 수정' : '이벤트 추가';
    el.form.reset();
    el.fName.value = ev ? ev.name : '';
    el.fPrize.value = ev ? (ev.prize || '') : '';
    el.fStart.value = ev ? (ev.startDate || '') : '';
    el.fEnd.value = ev ? (ev.endDate || '') : '';
    el.fAnnounce.value = ev ? (ev.announceDate || '') : '';
    el.fNote.value = ev ? (ev.note || '') : '';
    var status = ev ? ev.status : 'pending';
    var radio = el.form.querySelector('input[name="status"][value="' + status + '"]');
    if (radio) radio.checked = true;

    clearErrors();
    setPreview(ev && ev.image ? ev.image : null, true);

    el.backdrop.hidden = false;
    el.sheet.hidden = false;
    document.body.classList.add('is-locked');
    el.sheet.scrollTop = 0;
    if (!ev) {
      setTimeout(function () { el.fName.focus(); }, 120);
    }
  }

  function closeSheet() {
    el.sheet.hidden = true;
    if (el.menuSheet.hidden) el.backdrop.hidden = true;
    document.body.classList.remove('is-locked');
    state.editingId = null;
    state.draftImage = null;
    state.removeImage = false;
    revokePreview();
  }

  function revokePreview() {
    if (state.oldImageUrl) {
      try { URL.revokeObjectURL(state.oldImageUrl); } catch (e) {}
      state.oldImageUrl = null;
    }
  }

  function setPreview(blob, revokeOld) {
    if (revokeOld) revokePreview();
    el.photoRemove.hidden = true;
    if (blob) {
      state.oldImageUrl = URL.createObjectURL(blob);
      el.photoPreview.src = state.oldImageUrl;
      el.photoPreview.hidden = false;
      el.photoEmpty.hidden = true;
      el.photoRemove.hidden = false;
      el.photoHint.textContent = '탭해서 다른 사진으로 바꿀 수 있어요.';
    } else {
      el.photoPreview.removeAttribute('src');
      el.photoPreview.hidden = true;
      el.photoEmpty.hidden = false;
      el.photoHint.textContent = '캡처 사진은 자동으로 줄여서 저장해요.';
    }
  }

  function clearErrors() {
    el.errName.hidden = true;
    el.errAnnounce.hidden = true;
    el.errName.parentElement.classList.remove('has-error');
    el.errAnnounce.parentElement.classList.remove('has-error');
    el.formError.hidden = true;
  }

  function currentFormEvent() {
    var id = state.editingId;
    var prev = null;
    if (id) {
      for (var i = 0; i < state.events.length; i++) {
        if (state.events[i].id === id) { prev = state.events[i]; break; }
      }
    }
    var statusInput = el.form.querySelector('input[name="status"]:checked');
    return {
      id: id || uid(),
      name: el.fName.value.trim(),
      prize: el.fPrize.value.trim(),
      startDate: el.fStart.value || '',
      endDate: el.fEnd.value || '',
      announceDate: el.fAnnounce.value || '',
      status: statusInput ? statusInput.value : 'pending',
      note: el.fNote.value.trim(),
      createdAt: prev ? prev.createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  }

  function saveEvent(e) {
    e.preventDefault();
    if (state.saving) return;
    clearErrors();

    var data = currentFormEvent();
    var bad = false;
    if (!data.name) {
      el.errName.hidden = false;
      el.errName.parentElement.classList.add('has-error');
      bad = true;
    }
    if (!isYMD(data.announceDate)) {
      el.errAnnounce.hidden = false;
      el.errAnnounce.parentElement.classList.add('has-error');
      bad = true;
    }
    if (bad) {
      el.formError.hidden = false;
      el.formError.textContent = '표시된 항목을 확인해 주세요.';
      return;
    }
    if (data.startDate && data.endDate && data.startDate > data.endDate) {
      var tmp = data.startDate;
      data.startDate = data.endDate;
      data.endDate = tmp;
    }

    var editing = state.editingId;
    var existing = editing ? state.events.filter(function (x) { return x.id === editing; })[0] : null;

    state.saving = true;
    el.btnSave.disabled = true;
    el.saveState.hidden = false;

    var imagePromise;
    if (state.draftImage) {
      imagePromise = Promise.resolve(state.draftImage);
    } else if (state.removeImage) {
      imagePromise = Promise.resolve(null);
    } else {
      imagePromise = Promise.resolve(existing && existing.image ? existing.image : null);
    }

    imagePromise.then(function (image) {
      data.image = image || null;
      return EventDB.put(data);
    }).then(function () {
      return EventDB.all();
    }).then(function (all) {
      state.events = all;
      state.saving = false;
      el.btnSave.disabled = false;
      el.saveState.hidden = true;
      var wasNew = !editing;
      closeSheet();
      render();
      toast(wasNew ? '이벤트를 추가했어요' : '수정 내용을 저장했어요');
    }).catch(function (err) {
      state.saving = false;
      el.btnSave.disabled = false;
      el.saveState.hidden = true;
      el.formError.hidden = false;
      el.formError.textContent = '저장하지 못했어요: ' + (err && err.message ? err.message : '알 수 없는 오류');
    });
  }

  /* ---------- 사진 크게 보기 ---------- */
  function openViewer(ev) {
    if (!ev || !ev.image) {
      toast('등록된 사진이 없어요.');
      return;
    }
    if (state.viewerUrl) URL.revokeObjectURL(state.viewerUrl);
    state.viewerUrl = URL.createObjectURL(ev.image);
    el.viewerImg.src = state.viewerUrl;
    el.viewerCap.textContent = ev.name + ' · ' + formatKo(ev.announceDate) + ' 발표';
    el.viewer.hidden = false;
    document.body.classList.add('is-locked');
  }

  function closeViewer() {
    el.viewer.hidden = true;
    el.viewerImg.removeAttribute('src');
    document.body.classList.remove('is-locked');
  }

  /* ---------- 더보기 메뉴 ---------- */
  function openMenu() {
    el.backdrop.hidden = false;
    el.menuSheet.hidden = false;
    document.body.classList.add('is-locked');
    renderNotifyButton();
    updateMenuNote();
  }
  function closeMenu() {
    el.menuSheet.hidden = true;
    if (el.sheet.hidden) el.backdrop.hidden = true;
    document.body.classList.remove('is-locked');
  }
  function updateMenuNote() {
    var n = state.events.length;
    el.menuNote.textContent = '이 기기에 ' + n + '건이 저장되어 있어요. 폰을 바꾸기 전에 백업 파일을 내려받아 두세요.';
  }

  /* ---------- 백업 ---------- */
  function exportBackup() {
    if (!state.events.length) {
      toast('내보낼 이벤트가 없어요.');
      return;
    }
    el.menuExport.disabled = true;
    var tasks = state.events.map(function (ev) {
      var copy = {
        id: ev.id,
        name: ev.name,
        prize: ev.prize || '',
        startDate: ev.startDate || '',
        endDate: ev.endDate || '',
        announceDate: ev.announceDate,
        status: ev.status,
        note: ev.note || '',
        createdAt: ev.createdAt || '',
        updatedAt: ev.updatedAt || '',
        image: null
      };
      if (ev.image) {
        return blobToDataURL(ev.image).then(function (url) { copy.image = url; return copy; });
      }
      return Promise.resolve(copy);
    });
    Promise.all(tasks).then(function (events) {
      var payload = {
        app: APP_ID,
        version: 1,
        savedAt: new Date().toISOString(),
        events: events
      };
      var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      var name = APP_ID + '-backup-' + todayYMD() + '.json';
      downloadBlob(blob, name);
      el.menuExport.disabled = false;
      toast('백업 파일을 내려받았어요 (' + events.length + '건)');
    }).catch(function (err) {
      el.menuExport.disabled = false;
      toast('백업을 만들지 못했어요: ' + (err && err.message ? err.message : '오류'));
    });
  }

  function importBackup(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var payload;
      try {
        payload = JSON.parse(String(reader.result));
      } catch (err) {
        toast('JSON 파일을 읽지 못했어요.');
        return;
      }
      if (!payload || payload.app !== APP_ID) {
        toast('다른 앱의 백업 파일이에요. 이 앱은 "event-tracker" 백업만 가져올 수 있어요.');
        return;
      }
      var list = Array.isArray(payload.events) ? payload.events : null;
      if (!list) {
        toast('백업 파일 형식이 아니에요.');
        return;
      }
      var cleaned = [];
      list.forEach(function (raw) {
        if (!raw || typeof raw.name !== 'string' || !isYMD(raw.announceDate)) return;
        var status = (raw.status === 'won' || raw.status === 'lost') ? raw.status : 'pending';
        cleaned.push({
          id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
          name: raw.name.slice(0, 120),
          prize: typeof raw.prize === 'string' ? raw.prize.slice(0, 200) : '',
          startDate: isYMD(raw.startDate) ? raw.startDate : '',
          endDate: isYMD(raw.endDate) ? raw.endDate : '',
          announceDate: raw.announceDate,
          status: status,
          note: typeof raw.note === 'string' ? raw.note.slice(0, 2000) : '',
          createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          image: null,
          _image: typeof raw.image === 'string' && raw.image.indexOf('data:image/') === 0 ? raw.image : null
        });
      });
      if (!cleaned.length) {
        toast('가져올 이벤트가 없어요.');
        return;
      }
      var imageTasks = cleaned.map(function (ev) {
        var src = ev._image;
        delete ev._image;
        if (!src) return Promise.resolve(ev);
        return dataURLToBlob(src).then(function (blob) { ev.image = blob; return ev; })
          .catch(function () { ev.image = null; return ev; });
      });
      Promise.all(imageTasks).then(function (events) {
        return EventDB.bulkPut(events);
      }).then(function (count) {
        return EventDB.all().then(function (all) {
          state.events = all;
          render();
          closeMenu();
          updateMenuNote();
          toast(count + '건을 가져왔어요');
        });
      }).catch(function (err) {
        toast('가져오지 못했어요: ' + (err && err.message ? err.message : '오류'));
      });
    };
    reader.onerror = function () { toast('파일을 읽지 못했어요.'); };
    reader.readAsText(file);
  }

  /* ---------- 삭제 ---------- */
  function askDelete(id) {
    state.confirmId = id;
    render();
  }
  function cancelDelete() {
    state.confirmId = null;
    render();
  }
  function doDelete(id) {
    EventDB.remove(id).then(function () {
      state.confirmId = null;
      return EventDB.all();
    }).then(function (all) {
      state.events = all;
      render();
      toast('이벤트를 지웠어요');
    }).catch(function (err) {
      toast('지우지 못했어요: ' + (err && err.message ? err.message : '오류'));
    });
  }

  /* ---------- 이벤트 연결 ---------- */
  function cacheEls() {
    el.statPending = document.getElementById('stat-pending');
    el.statTotal = document.getElementById('stat-total');
    el.statNearest = document.getElementById('stat-nearest');
    el.statNearestNote = document.getElementById('stat-nearest-note');
    el.cntPending = document.getElementById('cnt-pending');
    el.cntDone = document.getElementById('cnt-done');
    el.cntAll = document.getElementById('cnt-all');
    el.list = document.getElementById('list');
    el.empty = document.getElementById('empty');
    el.emptyTitle = document.getElementById('empty-title');
    el.emptyBody = document.getElementById('empty-body');
    el.tabs = document.querySelectorAll('.tab');
    el.banner = document.getElementById('due-banner');
    el.bannerTitle = document.getElementById('due-banner-title');
    el.bannerBody = document.getElementById('due-banner-body');
    el.toast = document.getElementById('toast');

    el.btnNotify = document.getElementById('btn-notify');
    el.notifyUse = document.getElementById('notify-use');
    el.btnMenu = document.getElementById('btn-menu');

    el.backdrop = document.getElementById('sheet-backdrop');
    el.sheet = document.getElementById('sheet');
    el.sheetTitle = document.getElementById('sheet-title');
    el.sheetClose = document.getElementById('sheet-close');
    el.form = document.getElementById('event-form');
    el.fName = document.getElementById('f-name');
    el.fPrize = document.getElementById('f-prize');
    el.fStart = document.getElementById('f-start');
    el.fEnd = document.getElementById('f-end');
    el.fAnnounce = document.getElementById('f-announce');
    el.fNote = document.getElementById('f-note');
    el.errName = document.getElementById('err-name');
    el.errAnnounce = document.getElementById('err-announce');
    el.formError = document.getElementById('form-error');
    el.btnSave = document.getElementById('btn-save');
    el.btnCancel = document.getElementById('btn-cancel');
    el.saveState = document.getElementById('save-state');

    el.photoPick = document.getElementById('photo-pick');
    el.photoPreview = document.getElementById('photo-preview');
    el.photoEmpty = document.getElementById('photo-empty');
    el.photoRemove = document.getElementById('photo-remove');
    el.photoHint = document.getElementById('photo-hint');
    el.photoInput = document.getElementById('photo-input');

    el.menuSheet = document.getElementById('menu-sheet');
    el.menuClose = document.getElementById('menu-close');
    el.menuExport = document.getElementById('menu-export');
    el.menuImport = document.getElementById('menu-import');
    el.menuNote = document.getElementById('menu-note');
    el.notifySwitch = document.getElementById('notify-switch');
    el.notifyDesc = document.getElementById('notify-desc');
    el.backupInput = document.getElementById('backup-input');

    el.viewer = document.getElementById('viewer');
    el.viewerImg = document.getElementById('viewer-img');
    el.viewerCap = document.getElementById('viewer-cap');
    el.viewerClose = document.getElementById('viewer-close');

    el.fab = document.getElementById('fab');
    el.topbar = document.querySelector('.topbar');
  }

  function bind() {
    /* 필터 */
    Array.prototype.forEach.call(el.tabs, function (tab) {
      tab.addEventListener('click', function () {
        state.filter = tab.getAttribute('data-filter');
        state.confirmId = null;
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    /* 카드 동작 */
    el.list.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn) return;
      var card = e.target.closest('.card');
      if (!card) return;
      var id = card.getAttribute('data-id');
      var ev = state.events.filter(function (x) { return x.id === id; })[0];
      if (!ev) return;
      var act = btn.getAttribute('data-act');
      if (act === 'view') openViewer(ev);
      else if (act === 'ics') addToCalendar(ev);
      else if (act === 'edit') openSheet('edit', ev);
      else if (act === 'delete') askDelete(id);
      else if (act === 'delete-cancel') cancelDelete();
      else if (act === 'delete-confirm') doDelete(id);
    });

    /* 추가/시트 */
    el.fab.addEventListener('click', function () { openSheet('add', null); });
    el.sheetClose.addEventListener('click', closeSheet);
    el.btnCancel.addEventListener('click', closeSheet);
    el.backdrop.addEventListener('click', function () {
      if (!el.sheet.hidden) closeSheet();
      else if (!el.menuSheet.hidden) closeMenu();
    });
    el.form.addEventListener('submit', saveEvent);

    /* 사진 */
    el.photoPick.addEventListener('click', function () { el.photoInput.click(); });
    el.photoInput.addEventListener('change', function () {
      var file = el.photoInput.files && el.photoInput.files[0];
      el.photoInput.value = '';
      if (!file) return;
      if (!/^image\//.test(file.type)) {
        toast('사진 파일만 넣을 수 있어요.');
        return;
      }
      el.photoHint.textContent = '사진 준비 중…';
      prepareImage(file).then(function (blob) {
        state.draftImage = blob;
        state.removeImage = false;
        setPreview(blob, true);
        var kb = Math.round(blob.size / 1024);
        el.photoHint.textContent = '사진 준비 완료 (' + kb + 'KB) · 탭해서 바꾸기';
      }).catch(function (err) {
        el.photoHint.textContent = '캡처 사진은 자동으로 줄여서 저장해요.';
        toast(err && err.message ? err.message : '사진을 준비하지 못했어요.');
      });
    });
    el.photoRemove.addEventListener('click', function (e) {
      e.stopPropagation();
      state.draftImage = null;
      state.removeImage = true;
      setPreview(null, true);
    });

    /* 알림 */
    el.btnNotify.addEventListener('click', toggleNotify);
    el.notifySwitch.addEventListener('change', function () {
      if (el.notifySwitch.checked) toggleNotify();
      else toggleNotify();
    });

    /* 더보기 */
    el.btnMenu.addEventListener('click', openMenu);
    el.menuClose.addEventListener('click', closeMenu);
    el.menuExport.addEventListener('click', exportBackup);
    el.menuImport.addEventListener('click', function () { el.backupInput.click(); });
    el.backupInput.addEventListener('change', function () {
      var file = el.backupInput.files && el.backupInput.files[0];
      el.backupInput.value = '';
      importBackup(file);
    });

    /* 사진 확대 */
    el.viewerClose.addEventListener('click', closeViewer);
    el.viewer.addEventListener('click', function (e) {
      if (e.target === el.viewer || e.target === el.viewerImg) closeViewer();
    });

    /* 키보드/뒤로가기 */
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!el.viewer.hidden) closeViewer();
      else if (!el.sheet.hidden) closeSheet();
      else if (!el.menuSheet.hidden) closeMenu();
    });
    window.addEventListener('popstate', function () {
      if (!el.viewer.hidden) { closeViewer(); return; }
      if (!el.sheet.hidden) { closeSheet(); return; }
      if (!el.menuSheet.hidden) closeMenu();
    });

    /* 스크롤 시 상단 경계선 */
    window.addEventListener('scroll', function () {
      el.topbar.classList.toggle('is-stuck', window.scrollY > 2);
    }, { passive: true });

    /* 앱으로 돌아오면 날짜가 바뀌었을 수 있으니 다시 계산 */
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        render();
        sendDueNotifications();
      }
    });
  }

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').then(function (reg) {
        reg.addEventListener('updatefound', function () {
          var sw = reg.installing;
          if (!sw) return;
          sw.addEventListener('statechange', function () {
            if (sw.state === 'installed' && navigator.serviceWorker.controller) {
              toast('새 버전이 준비됐어요. 앱을 다시 열면 적용됩니다.');
            }
          });
        });
      }).catch(function () { /* 오프라인 설치 없이도 동작 */ });
    });
  }

  function boot() {
    cacheEls();
    bind();
    registerSW();

    // 브라우저가 저장 공간을 비우지 않도록 영구 보관을 요청한다(지원 시)
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(function () {});
    }

    EventDB.all().then(function (all) {
      state.events = all;
      render();
      renderNotifyButton();
      sendDueNotifications();
    }).catch(function (err) {
      render();
      toast('저장소를 열지 못했어요: ' + (err && err.message ? err.message : '오류'));
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
