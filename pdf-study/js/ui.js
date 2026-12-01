/* 공용 UI: 토스트, 시트, 다이얼로그 */

const $ = (sel) => document.querySelector(sel);

let toastTimer = null;
export function toast(message, ms = 2200) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

/* ---------- 시트 ---------- */
let activeSheet = null;

export function openSheet(el) {
  if (activeSheet && activeSheet !== el) hideSheet();
  activeSheet = el;
  el.hidden = false;
  $('#scrim').hidden = false;
  el.style.animation = 'none';
  void el.offsetHeight;
  el.style.animation = '';
}

export function hideSheet() {
  if (!activeSheet) return;
  activeSheet.hidden = true;
  activeSheet = null;
  if ($('#dialog').hidden) $('#scrim').hidden = true;
}

export function sheetIsOpen() { return !!activeSheet; }

export function initUi() {
  $('#scrim').addEventListener('click', () => hideSheet());
  document.querySelectorAll('[data-sheet-close]').forEach((b) =>
    b.addEventListener('click', () => hideSheet()));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#dialog').hidden) return; /* 다이얼로그가 자체 처리 */
      if (activeSheet) hideSheet();
    }
  });
}

/* ---------- 다이얼로그 ---------- */
let dlgResolve = null;

export function confirmDialog({ title, message = '', okText = '확인', cancelText = '취소', danger = false }) {
  return new Promise((resolve) => {
    const dlg = $('#dialog');
    const ok = $('#dlgOk');
    const cancel = $('#dlgCancel');
    $('#dlgTitle').textContent = title;
    $('#dlgMessage').textContent = message;
    $('#dlgMessage').hidden = !message;
    $('#dlgInput').hidden = true;
    ok.textContent = okText;
    cancel.textContent = cancelText;
    ok.className = danger ? 'primary-btn danger' : 'primary-btn';
    dlgResolve = resolve;
    dlg.hidden = false;
    $('#scrim').hidden = false;

    const finish = (value) => {
      dlg.hidden = true;
      if (!activeSheet) $('#scrim').hidden = true;
      ok.onclick = null; cancel.onclick = null; dlg.onclick = null;
      dlgResolve = null;
      resolve(value);
    };
    ok.onclick = () => finish(true);
    cancel.onclick = () => finish(false);
    dlg.onclick = (e) => { if (e.target === dlg) finish(false); };
    ok.focus();
  });
}

export function promptDialog({ title, message = '', value = '', okText = '저장', placeholder = '' }) {
  return new Promise((resolve) => {
    const dlg = $('#dialog');
    const input = $('#dlgInput');
    $('#dlgTitle').textContent = title;
    $('#dlgMessage').textContent = message;
    $('#dlgMessage').hidden = !message;
    input.hidden = false;
    input.value = value;
    input.placeholder = placeholder;
    $('#dlgOk').textContent = okText;
    $('#dlgCancel').textContent = '취소';
    $('#dlgOk').className = 'primary-btn';
    dlg.hidden = false;
    $('#scrim').hidden = false;

    const finish = (v) => {
      dlg.hidden = true;
      if (!activeSheet) $('#scrim').hidden = true;
      $('#dlgOk').onclick = null; $('#dlgCancel').onclick = null; dlg.onclick = null;
      input.onkeydown = null;
      resolve(v);
    };
    const commit = () => { const v = input.value.trim(); finish(v || null); };
    $('#dlgOk').onclick = commit;
    $('#dlgCancel').onclick = () => finish(null);
    dlg.onclick = (e) => { if (e.target === dlg) finish(null); };
    input.onkeydown = (e) => { if (e.key === 'Enter') commit(); };
    setTimeout(() => { input.hidden = false; input.focus(); input.select(); }, 30);
  });
}

export function formatDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `오늘 ${hh}:${mm}`;
  const diff = (now - d) / 86400000;
  if (diff < 7) return `${Math.floor(diff)}일 전`;
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
}

export function formatBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export const $el = $;
