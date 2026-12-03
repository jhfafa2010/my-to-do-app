/* 에이전트룸 — 여러 AI에게 역할을 나눠 맡기는 개인용 협업 작업실
   · 빌드 도구 없음, 외부 라이브러리 없음
   · 모든 저장은 이 브라우저(localStorage)에만 남는다
   · 화면 표시는 전부 textContent / createElement 로만 한다 (innerHTML 금지) */
(function () {
  'use strict';

  /* ─────────── 기본값 ─────────── */
  var APP_ID = 'agent-room';
  var KEY = function (name) { return APP_ID + ':' + name; };

  var PROVIDERS = {
    prompt: { label: '프롬프트 복사 (키 불필요)', short: '프롬프트' },
    gemini: { label: 'Gemini API', short: 'Gemini' },
    openai: { label: 'OpenAI API', short: 'OpenAI' },
    claude: { label: 'Claude API', short: 'Claude' }
  };

  var KEY_INFO = {
    gemini: { title: 'Gemini', model: 'gemini-2.5-flash', placeholder: 'AIza...', issue: 'https://aistudio.google.com/apikey' },
    openai: { title: 'OpenAI', model: 'gpt-4o-mini', placeholder: 'sk-...', issue: 'https://platform.openai.com/api-keys' },
    claude: { title: 'Claude', model: 'claude-sonnet-4-5-20250929', placeholder: 'sk-ant-...', issue: 'https://console.anthropic.com/settings/keys' }
  };

  var CHAT_LINKS = [
    { name: '제미나이', url: 'https://gemini.google.com/app' },
    { name: '챗GPT', url: 'https://chatgpt.com/' },
    { name: '클로드', url: 'https://claude.ai/new' }
  ];

  var DEFAULT_AGENTS = [
    {
      id: 'ag-plan', name: '기획', connection: 'prompt',
      instruction: '너는 기획 담당이다. 사용자의 요청을 읽고 목표를 한 줄로 정리한 뒤, 할 일을 순서대로 나눠 제안한다. 범위를 함부로 넓히지 말고 지금 필요한 것부터 정리한다.'
    },
    {
      id: 'ag-write', name: '작성', connection: 'prompt',
      instruction: '너는 작성 담당이다. 앞에서 정한 계획이나 다른 AI의 답을 받아 실제로 쓸 수 있는 결과물(문장, 표, 목록, 코드)로 만든다. 쉬운 한국어로, 바로 복사해 쓸 수 있게 쓴다.'
    },
    {
      id: 'ag-review', name: '검토', connection: 'prompt',
      instruction: '너는 검토 담당이다. 나온 결과에서 빠진 점, 틀린 점, 위험한 점을 짚고 고칠 곳을 구체적으로 알려 준다. 칭찬보다 고칠 점을 먼저 쓴다.'
    }
  ];

  var MAX_CONTEXT = 18;      // 프롬프트에 넣는 최근 대화 수
  var API_TIMEOUT_MS = 90000;

  /* ─────────── 작은 도구들 ─────────── */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function uid(prefix) {
    return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function save(name, value) {
    try {
      localStorage.setItem(KEY(name), JSON.stringify(value));
      return true;
    } catch (e) {
      toast('저장 공간이 부족하거나 저장이 막혔어요. 설정에서 백업을 내려받아 주세요.');
      return false;
    }
  }
  function load(name, fallback) {
    try {
      var v = localStorage.getItem(KEY(name));
      return v ? JSON.parse(v) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2400);
  }

  function fmtWhen(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    var diff = Date.now() - ts;
    if (diff < 60 * 1000) return '방금 전';
    if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + '분 전';
    var today = new Date();
    var sameDay = d.toDateString() === today.toDateString();
    var hm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    if (sameDay) return '오늘 ' + hm;
    var y = new Date(today.getTime() - 86400000);
    if (d.toDateString() === y.toDateString()) return '어제 ' + hm;
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
  }

  /* ─────────── 상태 ─────────── */
  var state = {
    agents: [],
    rooms: [],
    messages: {},
    keys: {},
    settings: {}
  };

  var chain = null;        // 연속 호출 상태 { roomId, queue, requestText }
  var editingAgentId = null;
  var editingRoomId = null;

  function loadState() {
    state.agents = load('agents', null);
    if (!Array.isArray(state.agents) || !state.agents.length) {
      state.agents = DEFAULT_AGENTS.map(function (a) { return Object.assign({}, a); });
      save('agents', state.agents);
    }
    state.rooms = load('rooms', []);
    if (!Array.isArray(state.rooms)) state.rooms = [];
    state.messages = load('messages', {});
    if (!state.messages || typeof state.messages !== 'object') state.messages = {};
    state.keys = load('keys', {});
    if (!state.keys || typeof state.keys !== 'object') state.keys = {};
    var s = load('settings', {});
    state.settings = {
      userName: (s && s.userName) || '',
      models: Object.assign({
        gemini: KEY_INFO.gemini.model,
        openai: KEY_INFO.openai.model,
        claude: KEY_INFO.claude.model
      }, (s && s.models) || {})
    };
  }

  function saveAgents() { save('agents', state.agents); }
  function saveRooms() { save('rooms', state.rooms); }
  function saveMessages() { save('messages', state.messages); }
  function saveKeys() { save('keys', state.keys); }
  function saveSettings() { save('settings', state.settings); }

  function agentById(id) {
    for (var i = 0; i < state.agents.length; i++) if (state.agents[i].id === id) return state.agents[i];
    return null;
  }
  function roomById(id) {
    for (var i = 0; i < state.rooms.length; i++) if (state.rooms[i].id === id) return state.rooms[i];
    return null;
  }
  function currentRoom() {
    return editingRoomId ? roomById(editingRoomId) : null;
  }
  function roomMessages(roomId) {
    if (!Array.isArray(state.messages[roomId])) state.messages[roomId] = [];
    return state.messages[roomId];
  }
  function userName() {
    return state.settings.userName ? state.settings.userName + '님' : '사용자';
  }

  /* ─────────── 화면 전환 ─────────── */
  var VIEWS = { lobby: '#view-lobby', room: '#view-room', settings: '#view-settings' };

  function showView(name) {
    Object.keys(VIEWS).forEach(function (k) {
      $(VIEWS[k]).hidden = k !== name;
    });
    if (name === 'lobby') renderLobby();
    if (name === 'settings') renderSettings();
    if (name === 'room') renderRoom();
    window.scrollTo(0, 0);
  }

  /* ─────────── 로비 ─────────── */
  function renderLobby() {
    var list = $('#room-list');
    list.textContent = '';
    var rooms = state.rooms.slice().sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    $('#lobby-empty').hidden = rooms.length > 0;
    rooms.forEach(function (room) { list.appendChild(roomCard(room)); });
  }

  function roomCard(room) {
    var card = el('div', 'room-card');
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.dataset.room = room.id;

    var top = el('div', 'room-card__top');
    top.appendChild(el('span', 'room-card__title', room.title || '이름 없는 방'));
    top.appendChild(el('span', 'room-card__time', room.updatedAt ? fmtWhen(room.updatedAt) : '새 방'));
    card.appendChild(top);

    var msgs = state.messages[room.id] || [];
    var last = null;
    for (var mi = msgs.length - 1; mi >= 0; mi--) {
      if (msgs[mi].kind !== 'thinking') { last = msgs[mi]; break; }
    }
    var preview = '아직 대화가 없어요';
    if (last) {
      if (last.kind === 'handoff') preview = '@' + (last.agentName || 'AI') + ' 에게 보낼 프롬프트를 준비했어요';
      else if (last.kind === 'error') preview = '오류: ' + last.text;
      else if (last.kind === 'system') preview = last.text;
      else preview = (last.kind === 'user' ? '나: ' : '@' + (last.agentName || 'AI') + ': ') + last.text;
    }
    card.appendChild(el('p', 'room-card__preview', preview));

    var badges = el('div', 'badges');
    var names = room.agentIds.map(function (id) { var a = agentById(id); return a ? a.name : null; }).filter(Boolean);
    if (!names.length) {
      badges.appendChild(el('span', 'badge badge--none', 'AI 없음'));
    } else {
      names.forEach(function (n) { badges.appendChild(el('span', 'badge', '@' + n)); });
    }
    card.appendChild(badges);

    card.addEventListener('click', function () { openRoom(room.id); });
    card.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRoom(room.id); }
    });
    return card;
  }

  function openRoom(roomId) {
    editingRoomId = roomId;
    chain = null;
    showView('room');
    var room = currentRoom();
    if (room) {
      var box = $('#messages');
      setTimeout(function () { scrollToEnd(true); }, 0);
      if (box.scrollHeight) scrollToEnd(true);
    }
  }

  /* ─────────── 채팅방 ─────────── */
  function renderRoom() {
    var room = currentRoom();
    if (!room) { showView('lobby'); return; }
    $('#room-title').textContent = room.title || '이름 없는 방';
    var names = room.agentIds.map(function (id) { var a = agentById(id); return a ? '@' + a.name : null; }).filter(Boolean);
    $('#room-sub').textContent = names.length ? names.join(' · ') : 'AI 없음 — 방 설정에서 추가하세요';
    renderChips(room);
    renderMessages(room);
    updateOnlineBar();
  }

  function renderChips(room) {
    var box = $('#chips');
    box.textContent = '';
    room.agentIds.forEach(function (id) {
      var a = agentById(id);
      if (!a) return;
      var b = el('button', 'chip', '@' + a.name);
      b.type = 'button';
      b.dataset.mention = a.name;
      box.appendChild(b);
    });
    if (room.agentIds.length > 1) {
      var all = el('button', 'chip chip--all', '@전체');
      all.type = 'button';
      all.dataset.mention = '전체';
      box.appendChild(all);
    }
  }

  var drafts = {};   // 붙여넣기 상자에 쓰던 글 (다시 그려도 남게)

  function renderMessages(room) {
    var box = $('#messages');
    var near = window.innerHeight + window.scrollY >= document.body.scrollHeight - 180;
    box.textContent = '';
    var msgs = roomMessages(room.id);
    if (!msgs.length) {
      box.appendChild(emptyGuide(room));
    } else {
      msgs.forEach(function (m) { box.appendChild(messageEl(room, m)); });
    }
    if (near) setTimeout(function () { scrollToEnd(); }, 0);
  }

  function scrollToEnd(force) {
    var box = $('#messages');
    if (!box) return;
    if (force || window.innerHeight + window.scrollY >= document.body.scrollHeight - 220) {
      window.scrollTo(0, document.body.scrollHeight);
    }
  }

  function emptyGuide(room) {
    var box = el('div', 'msg msg--ai');
    var card = el('div', 'handoff');
    card.style.borderLeftColor = '#cbd5e1';
    card.appendChild(el('div', 'handoff__title', '이렇게 쓰면 돼요'));
    var ol = document.createElement('ol');
    ol.className = 'guide-list';
    ol.style.margin = '8px 0 0 0';
    ol.style.paddingLeft = '18px';
    ol.style.fontSize = '12.5px';
    ol.style.color = '#6b7280';
    ol.style.lineHeight = '1.9';
    ['아래 칩을 눌러 @기획 처럼 AI를 부릅니다.',
      '하고 싶은 일을 한 문장으로 적고 보냅니다.',
      '키가 없으면 나온 프롬프트를 제미나이·클로드에 붙여넣고, 받은 답을 다시 붙여넣으면 다음 AI가 이어받아요.'
    ].forEach(function (t) { ol.appendChild(el('li', null, t)); });
    card.appendChild(ol);
    box.appendChild(card);
    return box;
  }

  function messageEl(room, m) {
    if (m.kind === 'system') {
      var note = el('div', 'sys-note', m.text);
      return note;
    }

    var wrap = el('div', 'msg');
    wrap.dataset.msg = m.id;

    if (m.kind === 'user') {
      wrap.className = 'msg msg--user';
      wrap.appendChild(el('div', 'bubble', m.text));
      wrap.appendChild(el('div', 'msg__meta', fmtWhen(m.ts)));
      return wrap;
    }

    if (m.kind === 'thinking') {
      wrap.className = 'msg msg--ai msg--thinking';
      wrap.setAttribute('data-thinking', '1');
      wrap.appendChild(el('div', 'bubble', '@' + (m.agentName || 'AI') + ' 가 답을 쓰는 중…'));
      return wrap;
    }

    if (m.kind === 'error') {
      wrap.className = 'msg msg--error';
      var em = el('div', 'msg__meta');
      em.appendChild(el('span', 'msg__name', '@' + (m.agentName || 'AI')));
      wrap.appendChild(em);
      wrap.appendChild(el('div', 'bubble', m.text));
      var et = el('div', 'msg__tools');
      var retry = el('button', 'mini-btn', '다시 시도');
      retry.type = 'button';
      retry.dataset.act = 'retry';
      et.appendChild(retry);
      wrap.appendChild(et);
      return wrap;
    }

    if (m.kind === 'handoff') {
      wrap.className = 'msg msg--handoff';
      var card = el('div', 'handoff');
      var head = el('div', 'handoff__head');
      head.appendChild(el('span', 'tag', '프롬프트'));
      head.appendChild(el('span', 'handoff__title', '@' + (m.agentName || 'AI') + ' 에게 보낼 요청'));
      card.appendChild(head);

      var body = el('pre', 'handoff__body');
      body.textContent = m.text;
      card.appendChild(body);

      var acts = el('div', 'handoff__acts');
      var copy = el('button', 'mini-btn', '프롬프트 전체 복사');
      copy.type = 'button';
      copy.dataset.act = 'copy';
      acts.appendChild(copy);
      if (!m.answered) {
        CHAT_LINKS.forEach(function (link) {
          var a = document.createElement('a');
          a.className = 'mini-btn';
          a.href = link.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = link.name;
          acts.appendChild(a);
        });
      }
      card.appendChild(acts);

      if (m.answered) {
        card.appendChild(el('p', 'answered', '✓ 답을 받아 방에 넣었어요'));
      } else {
        var paste = el('div', 'paste');
        paste.appendChild(el('p', 'paste__label', '받은 답을 여기에 붙여넣으면 방에 들어갑니다'));
        var ta = document.createElement('textarea');
        ta.className = 'paste-input';
        ta.rows = 3;
        ta.placeholder = 'AI가 준 답변을 붙여넣으세요';
        ta.setAttribute('aria-label', 'AI 답변 붙여넣기');
        if (drafts[m.id]) ta.value = drafts[m.id];
        ta.addEventListener('input', function () { drafts[m.id] = ta.value; });
        paste.appendChild(ta);
        var row = el('div', 'paste__row');
        var add = el('button', 'btn btn--small', '방에 추가');
        add.type = 'button';
        add.dataset.act = 'paste-send';
        row.appendChild(add);
        paste.appendChild(row);
        card.appendChild(paste);
      }
      wrap.appendChild(card);
      return wrap;
    }

    /* AI 답변 */
    wrap.className = 'msg msg--ai';
    var meta = el('div', 'msg__meta');
    meta.appendChild(el('span', 'msg__name', '@' + (m.agentName || 'AI')));
    meta.appendChild(el('span', null, '· ' + fmtWhen(m.ts)));
    wrap.appendChild(meta);
    wrap.appendChild(el('div', 'bubble', m.text));
    var tools = el('div', 'msg__tools');
    var cbtn = el('button', 'mini-btn', '복사');
    cbtn.type = 'button';
    cbtn.dataset.act = 'copy';
    tools.appendChild(cbtn);
    wrap.appendChild(tools);
    return wrap;
  }

  /* ─────────── 대화 처리 ─────────── */
  function appendMsg(room, msg) {
    msg.id = msg.id || uid('m');
    if (!msg.ts) msg.ts = Date.now();
    roomMessages(room.id).push(msg);
    room.updatedAt = msg.ts;
    saveMessages();
    saveRooms();
    if (currentRoom() && currentRoom().id === room.id) renderMessages(room);
    return msg;
  }

  function removeMsg(room, id) {
    var list = roomMessages(room.id);
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i].id === id) { list.splice(i, 1); break; }
    }
    saveMessages();
    if (currentRoom() && currentRoom().id === room.id) renderMessages(room);
  }

  function findMsg(room, id) {
    var list = roomMessages(room.id);
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function resolveTargets(room, text) {
    var tokens = String(text).split(/\s+/);
    var picked = [];
    var broadcast = false;
    tokens.forEach(function (raw) {
      var tok = raw.replace(/^[([{'"“”‘’]+/, '').replace(/[)\]}.,!?~:;'"“”‘’]+$/, '');
      if (!tok || tok.charAt(0) !== '@') return;
      var name = tok.slice(1);
      if (name === '전체') { broadcast = true; return; }
      room.agentIds.forEach(function (id) {
        var a = agentById(id);
        if (a && a.name === name && picked.indexOf(id) === -1) picked.push(id);
      });
    });
    if (broadcast) {
      room.agentIds.forEach(function (id) { if (picked.indexOf(id) === -1) picked.push(id); });
    }
    return picked;
  }

  function sendMessage() {
    var room = currentRoom();
    if (!room) return;
    var input = $('#composer-input');
    var text = input.value.trim();
    if (!text) return;

    var targets = resolveTargets(room, text);
    appendMsg(room, { kind: 'user', text: text });
    input.value = '';
    autoGrow(input);

    if (!room.agentIds.length) {
      toast('이 방에는 AI가 없어요. 방 설정에서 AI를 골라 주세요.');
      return;
    }
    if (!targets.length) {
      toast('@이름을 붙이면 그 AI가 답해요. 예: @기획 …');
      return;
    }
    startChain(room, targets, text);
  }

  function startChain(room, ids, requestText) {
    chain = { roomId: room.id, queue: ids.slice(), requestText: requestText, busy: false };
    stepChain();
  }

  function stepChain() {
    if (!chain || chain.busy) return;
    var room = roomById(chain.roomId);
    if (!room) { chain = null; return; }
    if (!chain.queue.length) { chain = null; return; }

    var agentId = chain.queue.shift();
    var agent = agentById(agentId);
    if (!agent || room.agentIds.indexOf(agentId) === -1) { stepChain(); return; }

    var requestText = chain.requestText;

    /* 키가 없거나 '프롬프트 복사' 방식 → 이어주기 카드를 만들고 잠시 멈춘다 */
    if (agent.connection === 'prompt' || !state.keys[agent.connection]) {
      appendMsg(room, {
        kind: 'handoff',
        agentId: agent.id,
        agentName: agent.name,
        text: buildHandoffPrompt(agent, room, requestText),
        answered: false
      });
      chain.waitingAgentId = agent.id;
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      appendMsg(room, {
        kind: 'error',
        agentId: agent.id,
        agentName: agent.name,
        text: '오프라인 상태입니다. 인터넷이 연결되면 다시 시도해 주세요.',
        requestText: requestText
      });
      chain = null;
      return;
    }

    chain.busy = true;
    var thinking = appendMsg(room, { kind: 'thinking', agentId: agent.id, agentName: agent.name, text: '' });

    callAgent(agent, room, requestText).then(function (answer) {
      removeMsg(room, thinking.id);
      appendMsg(room, {
        kind: 'ai', agentId: agent.id, agentName: agent.name, text: answer
      });
      chain.busy = false;
      stepChain();
    }).catch(function (err) {
      removeMsg(room, thinking.id);
      appendMsg(room, {
        kind: 'error',
        agentId: agent.id,
        agentName: agent.name,
        text: err && err.message ? err.message : 'AI 호출에 실패했습니다.',
        requestText: requestText
      });
      chain = null;
    });
  }

  function submitPaste(msgId) {
    var room = currentRoom();
    if (!room) return;
    var msg = findMsg(room, msgId);
    if (!msg) return;
    var card = $('.msg[data-msg="' + msgId + '"]');
    var ta = card ? $('.paste-input', card) : null;
    var text = ta ? ta.value.trim() : '';
    if (!text) { toast('붙여넣은 답이 비어 있어요.'); return; }

    msg.answered = true;
    delete drafts[msgId];
    saveMessages();
    appendMsg(room, {
      kind: 'ai', agentId: msg.agentId, agentName: msg.agentName, text: text
    });

    if (chain && chain.waitingAgentId === msg.agentId) {
      chain.waitingAgentId = null;
      stepChain();
    }
    var composer = $('#composer-input');
    if (composer) composer.focus();
  }

  function retryMessage(room, msgId) {
    var msg = findMsg(room, msgId);
    if (!msg) return;
    var agent = agentById(msg.agentId);
    if (!agent) return;
    var requestText = msg.requestText || '';
    removeMsg(room, msg.id);
    startChain(room, [agent.id], requestText);
  }

  /* ─────────── 프롬프트 만들기 ─────────── */
  function buildContext(room, requestText) {
    var msgs = roomMessages(room.id).filter(function (m) {
      return m.kind === 'user' || m.kind === 'ai';
    }).slice(-MAX_CONTEXT);
    if (requestText && msgs.length) {
      var last = msgs[msgs.length - 1];
      if (last.kind === 'user' && last.text === requestText) msgs.pop();
    }
    if (!msgs.length) return '(아직 없음)';
    return msgs.map(function (m) {
      return (m.kind === 'user' ? userName() : '@' + (m.agentName || 'AI')) + ': ' + m.text;
    }).join('\n');
  }

  function buildSystem(agent, room) {
    return [
      '너는 "' + (room.title || '작업방') + '" 작업방에서 @' + agent.name + ' 역할을 맡은 AI다.',
      '역할 지시: ' + (agent.instruction || '정해진 역할에 맞게 돕는다.'),
      '규칙: 한국어로 답한다. 바로 붙여넣어 쓸 수 있는 최종 답만 쓴다. 결론을 먼저 쓰고 목록으로 정리한다.'
    ].join('\n');
  }

  function buildHandoffPrompt(agent, room, requestText) {
    return [
      '# 역할',
      '너는 "' + (room.title || '작업방') + '" 작업방에서 @' + agent.name + ' 역할을 맡았어.',
      '지시: ' + (agent.instruction || ''),
      '',
      '# 지금까지의 대화',
      buildContext(room, requestText),
      '',
      '# 이번 요청',
      requestText,
      '',
      '# 답변 규칙',
      '- 한국어로, 군더더기 없이 바로 붙여넣어 쓸 최종 답만 써.',
      '- 결론을 먼저 쓰고 필요한 목록·표·문장으로 정리해.',
      '- 마지막에 "남은 일" 한 줄을 남겨서 다음 AI가 이어받게 해.'
    ].join('\n');
  }

  function buildUserContent(room, requestText) {
    return [
      '# 지금까지의 대화',
      buildContext(room, requestText),
      '',
      '# 이번 요청',
      requestText
    ].join('\n');
  }

  /* ─────────── AI 호출 ─────────── */
  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        reject(new Error('응답이 너무 늦어요. 잠시 뒤 다시 시도해 주세요.'));
      }, ms);
      promise.then(function (v) { clearTimeout(timer); resolve(v); },
        function (e) { clearTimeout(timer); reject(e); });
    });
  }

  function readError(res) {
    return res.text().then(function (body) {
      var detail = '';
      try {
        var j = JSON.parse(body);
        if (j && j.error) detail = typeof j.error === 'string' ? j.error : (j.error.message || '');
      } catch (e) {
        detail = (body || '').slice(0, 160);
      }
      if (res.status === 401 || res.status === 403) {
        return 'API 키가 올바르지 않거나 권한이 없습니다. 설정에서 키를 확인해 주세요.';
      }
      if (res.status === 429) {
        return '요청이 너무 많습니다. 잠시 뒤 다시 시도해 주세요.';
      }
      if (res.status === 404) {
        return '모델 이름을 찾을 수 없어요. 설정의 모델 이름을 확인해 주세요.' + (detail ? ' (' + detail + ')' : '');
      }
      return 'AI 서버가 ' + res.status + ' 오류를 돌려줬어요.' + (detail ? ' ' + detail : '');
    });
  }

  function netError(e) {
    if (e && e.name === 'AbortError') return '응답이 너무 늦어 멈췄어요. 다시 시도해 주세요.';
    return 'AI 서버에 연결하지 못했어요. 인터넷 연결과 키를 확인해 주세요.';
  }

  function callAgent(agent, room, requestText) {
    var provider = agent.connection;
    var key = state.keys[provider];
    var system = buildSystem(agent, room);
    var userContent = buildUserContent(room, requestText);

    if (provider === 'gemini') {
      var gModel = state.settings.models.gemini || KEY_INFO.gemini.model;
      var url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
        encodeURIComponent(gModel) + ':generateContent?key=' + encodeURIComponent(key);
      return withTimeout(fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: userContent }] }],
          generationConfig: { temperature: 0.7, maxOutputTokens: 4096 }
        })
      }).then(function (res) {
        if (!res.ok) return readError(res).then(function (m) { throw new Error(m); });
        return res.json();
      }).then(function (data) {
        var cand = data && data.candidates && data.candidates[0];
        var parts = (cand && cand.content && cand.content.parts) || [];
        var text = parts.map(function (p) { return p.text || ''; }).join('').trim();
        if (!text) throw new Error('빈 응답을 받았어요. 모델 이름이나 키를 확인해 주세요.');
        return text;
      }), API_TIMEOUT_MS).catch(function (e) {
        throw new Error(e && /응답이|API 키|요청이|모델 이름|서버가|빈 응답/.test(e.message) ? e.message : netError(e));
      });
    }

    if (provider === 'openai') {
      var oModel = state.settings.models.openai || KEY_INFO.openai.model;
      return withTimeout(fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + key
        },
        body: JSON.stringify({
          model: oModel,
          temperature: 0.7,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: userContent }
          ]
        })
      }).then(function (res) {
        if (!res.ok) return readError(res).then(function (m) { throw new Error(m); });
        return res.json();
      }).then(function (data) {
        var choice = data && data.choices && data.choices[0];
        var text = (choice && choice.message && choice.message.content) || '';
        text = String(text).trim();
        if (!text) throw new Error('빈 응답을 받았어요. 모델 이름이나 키를 확인해 주세요.');
        return text;
      }), API_TIMEOUT_MS).catch(function (e) {
        throw new Error(e && /응답이|API 키|요청이|모델 이름|서버가|빈 응답/.test(e.message) ? e.message : netError(e));
      });
    }

    if (provider === 'claude') {
      var cModel = state.settings.models.claude || KEY_INFO.claude.model;
      return withTimeout(fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({
          model: cModel,
          max_tokens: 2048,
          system: system,
          messages: [{ role: 'user', content: userContent }]
        })
      }).then(function (res) {
        if (!res.ok) return readError(res).then(function (m) { throw new Error(m); });
        return res.json();
      }).then(function (data) {
        var blocks = (data && data.content) || [];
        var text = blocks.filter(function (b) { return b.type === 'text'; })
          .map(function (b) { return b.text || ''; }).join('\n').trim();
        if (!text) throw new Error('빈 응답을 받았어요. 모델 이름이나 키를 확인해 주세요.');
        return text;
      }), API_TIMEOUT_MS).catch(function (e) {
        throw new Error(e && /응답이|API 키|요청이|모델 이름|서버가|빈 응답/.test(e.message) ? e.message : netError(e));
      });
    }

    return Promise.reject(new Error('연결 방식이 없습니다.'));
  }

  /* ─────────── 설정 화면 ─────────── */
  function renderSettings() {
    $('#f-user-name').value = state.settings.userName || '';
    renderAgentList();
    renderKeyRows();
    var stateEl = $('#storage-state');
    if (navigator.storage && navigator.storage.persisted) {
      navigator.storage.persisted().then(function (ok) {
        stateEl.textContent = ok ? '영구 저장이 켜져 있어요' : '브라우저가 관리하는 저장소를 씁니다';
      }).catch(function () { stateEl.textContent = '저장소 상태를 알 수 없어요'; });
    } else {
      stateEl.textContent = '이 브라우저는 영구 저장 요청을 지원하지 않아요';
    }
  }

  function renderAgentList() {
    var list = $('#agent-list');
    list.textContent = '';
    state.agents.forEach(function (a) {
      var row = el('li', 'agent-row');
      var main = el('div', 'agent-row__main');
      var top = el('div', 'agent-row__top');
      top.appendChild(el('span', 'agent-row__name', '@' + a.name));
      top.appendChild(el('span', 'tag', (PROVIDERS[a.connection] || PROVIDERS.prompt).short));
      main.appendChild(top);
      main.appendChild(el('p', 'agent-row__desc', a.instruction || '지시문 없음'));
      row.appendChild(main);

      var acts = el('div', 'agent-row__acts');
      var edit = el('button', 'mini-btn', '수정');
      edit.type = 'button';
      edit.dataset.editAgent = a.id;
      var del = el('button', 'mini-btn', '삭제');
      del.type = 'button';
      del.dataset.delAgent = a.id;
      acts.appendChild(edit);
      acts.appendChild(del);
      row.appendChild(acts);
      list.appendChild(row);
    });
    if (!state.agents.length) {
      list.appendChild(el('li', 'hint', '역할이 없어요. 위의 "＋ 추가"로 만들어 주세요.'));
    }
  }

  function renderKeyRows() {
    var box = $('#key-rows');
    box.textContent = '';
    Object.keys(KEY_INFO).forEach(function (id) {
      var info = KEY_INFO[id];
      var row = el('div', 'key-row');

      var head = el('div', 'key-row__head');
      head.appendChild(el('span', 'key-row__name', info.title + ' API 키'));
      var st = el('span', 'key-row__state');
      st.id = 'state-' + id;
      head.appendChild(st);
      row.appendChild(head);

      var input = document.createElement('input');
      input.type = 'password';
      input.id = 'key-' + id;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.placeholder = info.placeholder;
      input.value = state.keys[id] || '';
      row.appendChild(input);

      var foot = el('div', 'key-row__foot');
      var model = document.createElement('input');
      model.type = 'text';
      model.className = 'model-input';
      model.id = 'model-' + id;
      model.spellcheck = false;
      model.value = state.settings.models[id] || info.model;
      model.setAttribute('aria-label', info.title + ' 모델 이름');
      foot.appendChild(model);

      var save1 = el('button', 'mini-btn', '저장');
      save1.type = 'button';
      save1.dataset.saveKey = id;
      foot.appendChild(save1);

      var clear = el('button', 'mini-btn', '키 삭제');
      clear.type = 'button';
      clear.dataset.clearKey = id;
      foot.appendChild(clear);
      row.appendChild(foot);

      var link = document.createElement('a');
      link.href = info.issue;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'hint';
      link.style.display = 'inline-block';
      link.style.marginTop = '6px';
      link.textContent = info.title + ' 키 발급 받기 ↗';
      row.appendChild(link);

      box.appendChild(row);
      updateKeyState(id);
    });
  }

  function updateKeyState(id) {
    var st = $('#state-' + id);
    if (!st) return;
    var k = state.keys[id];
    if (k) {
      st.textContent = '저장됨 · 끝 ' + k.slice(-4);
      st.className = 'key-row__state key-row__state--on';
    } else {
      st.textContent = '키 없음 (프롬프트 복사로 동작)';
      st.className = 'key-row__state';
    }
  }

  function saveKey(id) {
    var input = $('#key-' + id);
    var modelInput = $('#model-' + id);
    var val = input ? input.value.trim() : '';
    if (val) state.keys[id] = val; else delete state.keys[id];
    if (modelInput) {
      var m = modelInput.value.trim();
      state.settings.models[id] = m || KEY_INFO[id].model;
      modelInput.value = state.settings.models[id];
    }
    saveKeys();
    saveSettings();
    updateKeyState(id);
    toast(val ? KEY_INFO[id].title + ' 키를 이 기기에 저장했어요.' : KEY_INFO[id].title + ' 키를 지웠어요.');
  }

  /* ─────────── 시트 열고 닫기 ─────────── */
  function openSheet(id) {
    var sheet = document.getElementById(id);
    if (!sheet) return;
    sheet.hidden = false;
  }
  function closeSheet(id) {
    var sheet = document.getElementById(id);
    if (sheet) sheet.hidden = true;
  }

  function openNewRoom() {
    editingRoomId = null;
    $('#nr-title').value = '';
    buildPickList($('#nr-agents'), state.agents.map(function (a) { return a.id; }));
    openSheet('sheet-room');
    setTimeout(function () { $('#nr-title').focus(); }, 50);
  }

  function buildPickList(box, selectedIds) {
    box.textContent = '';
    state.agents.forEach(function (a) {
      var label = el('label', 'pick');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = a.id;
      cb.checked = selectedIds.indexOf(a.id) !== -1;
      label.appendChild(cb);
      label.appendChild(el('span', 'pick__name', '@' + a.name));
      label.appendChild(el('span', 'pick__desc', (PROVIDERS[a.connection] || PROVIDERS.prompt).short));
      box.appendChild(label);
    });
    if (!state.agents.length) {
      box.appendChild(el('p', 'hint', 'AI 역할이 없어요. 설정에서 먼저 만들어 주세요.'));
    }
  }

  function selectedFrom(box) {
    var out = [];
    Array.prototype.forEach.call(box.querySelectorAll('input[type=checkbox]'), function (cb) {
      if (cb.checked) out.push(cb.value);
    });
    return out;
  }

  function createRoom() {
    var title = $('#nr-title').value.trim();
    if (!title) { toast('방 제목을 적어 주세요.'); return; }
    var ids = selectedFrom($('#nr-agents'));
    var room = {
      id: uid('r'),
      title: title,
      agentIds: ids,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    state.rooms.push(room);
    state.messages[room.id] = [];
    saveRooms();
    saveMessages();
    closeSheet('sheet-room');
    openRoom(room.id);
  }

  function openRoomSettings() {
    var room = currentRoom();
    if (!room) return;
    editingRoomId = room.id;
    $('#rs-title').value = room.title || '';
    buildPickList($('#rs-agents'), room.agentIds);
    openSheet('sheet-room-settings');
  }

  function saveRoomSettings() {
    var room = currentRoom();
    if (!room) return;
    var title = $('#rs-title').value.trim();
    if (!title) { toast('방 제목을 적어 주세요.'); return; }
    room.title = title;
    room.agentIds = selectedFrom($('#rs-agents'));
    room.updatedAt = Date.now();
    saveRooms();
    closeSheet('sheet-room-settings');
    renderRoom();
    toast('방을 저장했어요.');
  }

  function deleteRoom() {
    var room = currentRoom();
    if (!room) return;
    if (!window.confirm('"' + room.title + '" 방과 대화 기록을 지울까요? 되돌릴 수 없어요.')) return;
    state.rooms = state.rooms.filter(function (r) { return r.id !== room.id; });
    delete state.messages[room.id];
    saveRooms();
    saveMessages();
    closeSheet('sheet-room-settings');
    editingRoomId = null;
    chain = null;
    showView('lobby');
    toast('방을 지웠어요.');
  }

  function openAgentSheet(agentId) {
    editingAgentId = agentId || null;
    var a = agentId ? agentById(agentId) : null;
    $('#ag-heading').textContent = a ? 'AI 역할 수정' : 'AI 역할 추가';
    $('#ag-name').value = a ? a.name : '';
    $('#ag-instruction').value = a ? a.instruction : '';
    $('#ag-connection').value = a ? a.connection : 'prompt';
    $('#ag-delete').hidden = !a;
    openSheet('sheet-agent');
    setTimeout(function () { $('#ag-name').focus(); }, 50);
  }

  function saveAgent() {
    var name = $('#ag-name').value.trim().replace(/^@+/, '');
    var instruction = $('#ag-instruction').value.trim();
    var connection = $('#ag-connection').value;

    if (!name) { toast('이름을 적어 주세요.'); return; }
    if (/\s/.test(name)) { toast('이름에는 띄어쓰기를 쓸 수 없어요.'); return; }
    var dup = state.agents.some(function (a) {
      return a.name.toLowerCase() === name.toLowerCase() && a.id !== editingAgentId;
    });
    if (dup) { toast('같은 이름의 AI가 이미 있어요.'); return; }

    if (editingAgentId) {
      var a = agentById(editingAgentId);
      if (a) {
        a.name = name;
        a.instruction = instruction;
        a.connection = connection;
      }
    } else {
      state.agents.push({
        id: uid('ag'),
        name: name,
        instruction: instruction,
        connection: connection
      });
    }
    saveAgents();
    closeSheet('sheet-agent');
    renderSettings();
    renderLobby();
    toast('AI 역할을 저장했어요.');
  }

  function deleteAgent() {
    if (!editingAgentId) return;
    var a = agentById(editingAgentId);
    if (!a) return;
    if (!window.confirm('@' + a.name + ' 역할을 지울까요? 이 AI가 들어 있던 방에서는 빠집니다.')) return;
    state.agents = state.agents.filter(function (x) { return x.id !== a.id; });
    state.rooms.forEach(function (room) {
      room.agentIds = room.agentIds.filter(function (id) { return id !== a.id; });
    });
    saveAgents();
    saveRooms();
    closeSheet('sheet-agent');
    renderSettings();
    renderLobby();
    if (currentRoom()) renderRoom();
    toast('AI 역할을 지웠어요.');
  }

  /* ─────────── 백업 ─────────── */
  function exportBackup() {
    var includeKeys = $('#f-include-keys').checked;
    var data = {};
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (!k || k.indexOf(APP_ID + ':') !== 0) continue;
      if (!includeKeys && k === KEY('keys')) continue;
      data[k] = localStorage.getItem(k);
    }
    var obj = {
      app: APP_ID,
      savedAt: new Date().toISOString(),
      includesApiKeys: includeKeys,
      data: data
    };
    var blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    var name = APP_ID + '-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    toast(includeKeys ? '키까지 포함해 백업했어요. 파일을 조심히 보관하세요.' : '백업 파일을 내려받았어요. (API 키는 빠짐)');
  }

  function importBackup(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var obj;
      try {
        obj = JSON.parse(reader.result);
      } catch (e) {
        toast('백업 파일을 읽을 수 없어요.');
        return;
      }
      if (!obj || obj.app !== APP_ID || !obj.data || typeof obj.data !== 'object') {
        toast('이 앱의 백업 파일이 아니에요.');
        return;
      }
      var keys = Object.keys(obj.data);
      if (!window.confirm('지금 기기의 기록을 백업 파일 내용으로 바꿀까요?\n(' + keys.length + '개 항목)')) return;
      var written = 0;
      keys.forEach(function (k) {
        if (k.indexOf(APP_ID + ':') !== 0) return;
        try {
          localStorage.setItem(k, obj.data[k]);
          written++;
        } catch (e) { /* 저장 실패는 아래 토스트로 안내 */ }
      });
      location.reload();
    };
    reader.onerror = function () { toast('백업 파일을 읽을 수 없어요.'); };
    reader.readAsText(file);
  }

  /* ─────────── 온라인 상태 ─────────── */
  function updateOnlineBar() {
    var bar = $('#offline-bar');
    if (!bar) return;
    bar.hidden = !(typeof navigator !== 'undefined' && navigator.onLine === false);
  }

  /* ─────────── 입력창 ─────────── */
  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
  }

  function insertMention(name) {
    var ta = $('#composer-input');
    var token = '@' + name + ' ';
    var start = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
    var end = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : ta.value.length;
    var before = ta.value.slice(0, start);
    var after = ta.value.slice(end);
    if (before && !/[\s]$/.test(before) && start === ta.value.length) {
      token = ' ' + token;
    }
    ta.value = before + token + after;
    var pos = (before + token).length;
    ta.focus();
    try { ta.setSelectionRange(pos, pos); } catch (e) { /* noop */ }
    autoGrow(ta);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('복사했어요.');
      }).catch(function () { fallbackCopy(text); });
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'readonly');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    toast(ok ? '복사했어요.' : '복사가 막혔어요. 글자를 길게 눌러 직접 복사해 주세요.');
  }

  /* ─────────── 이벤트 묶기 ─────────── */
  function bindEvents() {
    $('#btn-settings').addEventListener('click', function () { showView('settings'); });
    $('#btn-settings-back').addEventListener('click', function () { showView('lobby'); });
    $('#btn-back').addEventListener('click', function () {
      chain = null;
      editingRoomId = null;
      showView('lobby');
    });
    $('#btn-room-menu').addEventListener('click', openRoomSettings);
    $('#btn-new-room').addEventListener('click', openNewRoom);
    $('#nr-create').addEventListener('click', createRoom);
    $('#rs-save').addEventListener('click', saveRoomSettings);
    $('#rs-delete').addEventListener('click', deleteRoom);
    $('#btn-add-agent').addEventListener('click', function () { openAgentSheet(null); });
    $('#ag-save').addEventListener('click', saveAgent);
    $('#ag-delete').addEventListener('click', deleteAgent);

    $('#btn-save-name').addEventListener('click', function () {
      state.settings.userName = $('#f-user-name').value.trim().slice(0, 20);
      saveSettings();
      toast('호칭을 저장했어요.');
    });

    $('#btn-export').addEventListener('click', exportBackup);
    $('#btn-import').addEventListener('click', function () { $('#import-file').click(); });
    $('#import-file').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) importBackup(f);
      e.target.value = '';
    });

    $('#chips').addEventListener('click', function (e) {
      var chip = e.target.closest('[data-mention]');
      if (chip) insertMention(chip.dataset.mention);
    });

    $('#btn-send').addEventListener('click', sendMessage);

    var input = $('#composer-input');
    input.addEventListener('input', function () { autoGrow(input); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendMessage();
      }
    });

    $('#messages').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn) return;
      var msgEl = btn.closest('.msg');
      if (!msgEl) return;
      var msgId = msgEl.dataset.msg;
      var room = currentRoom();
      if (!room) return;
      var act = btn.dataset.act;

      if (act === 'copy') {
        var m = findMsg(room, msgId);
        if (m) copyText(m.text);
        return;
      }
      if (act === 'paste-send') { submitPaste(msgId); return; }
      if (act === 'retry') { retryMessage(room, msgId); return; }
    });

    $('#agent-list').addEventListener('click', function (e) {
      var edit = e.target.closest('[data-edit-agent]');
      if (edit) { openAgentSheet(edit.dataset.editAgent); return; }
      var del = e.target.closest('[data-del-agent]');
      if (del) {
        var a = agentById(del.dataset.delAgent);
        if (!a) return;
        if (!window.confirm('@' + a.name + ' 역할을 지울까요? 이 AI가 들어 있던 방에서는 빠집니다.')) return;
        state.agents = state.agents.filter(function (x) { return x.id !== a.id; });
        state.rooms.forEach(function (room) {
          room.agentIds = room.agentIds.filter(function (id) { return id !== a.id; });
        });
        saveAgents();
        saveRooms();
        renderSettings();
        renderLobby();
        toast('AI 역할을 지웠어요.');
      }
    });

    $('#key-rows').addEventListener('click', function (e) {
      var saveBtn = e.target.closest('[data-save-key]');
      if (saveBtn) { saveKey(saveBtn.dataset.saveKey); return; }
      var clearBtn = e.target.closest('[data-clear-key]');
      if (clearBtn) {
        var id = clearBtn.dataset.clearKey;
        var inputEl = $('#key-' + id);
        if (inputEl) inputEl.value = '';
        delete state.keys[id];
        saveKeys();
        updateKeyState(id);
        toast(KEY_INFO[id].title + ' 키를 지웠어요.');
      }
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (btn) {
      btn.addEventListener('click', function () { closeSheet(btn.dataset.close); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('.sheet'), function (sheet) {
      sheet.addEventListener('click', function (e) {
        if (e.target === sheet) closeSheet(sheet.id);
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        Array.prototype.forEach.call(document.querySelectorAll('.sheet'), function (s) { s.hidden = true; });
      }
    });

    window.addEventListener('online', updateOnlineBar);
    window.addEventListener('offline', updateOnlineBar);
  }

  /* ─────────── 시작 ─────────── */
  function init() {
    loadState();
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(function () { /* 무시 */ });
    }
    bindEvents();
    updateOnlineBar();
    showView('lobby');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
