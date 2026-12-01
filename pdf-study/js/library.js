/* 라이브러리: PDF 불러오기, 목록, 백업/복원 */

import * as db from './db.js';
import { loadDocument } from './pdfjs.js';
import { toast, confirmDialog, promptDialog, openSheet, hideSheet, formatDate, formatBytes } from './ui.js';
import { exportBackup, importBackup, exportAnnotatedPdf } from './export.js';

let docs = [];
let onOpen = () => {};
let longPressTimer = null;

const els = {};

export function initLibrary(handlers = {}) {
  onOpen = handlers.onOpen || (() => {});

  Object.assign(els, {
    list: document.getElementById('docList'),
    empty: document.getElementById('emptyState'),
    storage: document.getElementById('storageInfo'),
    fileInput: document.getElementById('fileInput'),
    restoreInput: document.getElementById('restoreInput'),
    sheet: document.getElementById('sheet'),
    scroll: document.querySelector('.lib-scroll'),
    dropHint: document.getElementById('dropHint'),
  });

  document.getElementById('importBtn').addEventListener('click', () => els.fileInput.click());
  document.getElementById('emptyImportBtn').addEventListener('click', () => els.fileInput.click());
  document.getElementById('libMenuBtn').addEventListener('click', openLibMenu);

  els.fileInput.addEventListener('change', async () => {
    /* FileList는 input.value를 비우면 함께 비워지므로 먼저 배열로 복사한다 */
    const files = [...(els.fileInput.files || [])];
    els.fileInput.value = '';
    if (files.length) await importFiles(files);
  });

  els.restoreInput.addEventListener('change', async () => {
    const file = els.restoreInput.files?.[0];
    els.restoreInput.value = '';
    if (!file) return;
    try {
      toast('백업을 복원하는 중…', 8000);
      const n = await importBackup(file);
      await refresh();
      toast(`문제집 ${n}개를 복원했습니다.`);
    } catch (err) {
      console.error(err);
      toast(err.message || '복원에 실패했습니다.');
    }
  });

  els.list.addEventListener('click', (e) => {
    const menuBtn = e.target.closest('[data-menu]');
    if (menuBtn) {
      e.stopPropagation();
      openDocMenu(menuBtn.dataset.menu);
      return;
    }
    const card = e.target.closest('.doc-card');
    if (card) onOpen(card.dataset.id);
  });

  /* 길게 누르면 관리 메뉴 */
  els.list.addEventListener('pointerdown', (e) => {
    const card = e.target.closest('.doc-card');
    if (!card) return;
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => openDocMenu(card.dataset.id), 550);
  });
  ['pointerup', 'pointermove', 'pointercancel', 'pointerleave'].forEach((ev) =>
    els.list.addEventListener(ev, () => clearTimeout(longPressTimer)));

  /* 드래그 앤 드롭 */
  const stage = document.getElementById('libraryView');
  stage.addEventListener('dragover', (e) => {
    e.preventDefault();
    if ([...e.dataTransfer.types].includes('Files')) els.dropHint.hidden = false;
  });
  stage.addEventListener('dragleave', (e) => {
    if (e.target === stage) els.dropHint.hidden = true;
  });
  stage.addEventListener('drop', async (e) => {
    e.preventDefault();
    els.dropHint.hidden = true;
    if (e.dataTransfer.files?.length) await importFiles(e.dataTransfer.files);
  });

  refresh();
}

/* ============================ 목록 ============================ */

export async function refresh() {
  try {
    docs = await db.listDocs();
  } catch (err) {
    console.error(err);
    docs = [];
    toast('저장소를 읽지 못했습니다. 브라우저 설정을 확인해 주세요.', 4000);
  }
  renderList();
  renderStorage();
  backfillCovers();
}

/* 표지가 없는 문제집(예전 백업 복원 등)은 표지를 다시 만들어 둔다 */
let backfilling = false;
async function backfillCovers() {
  if (backfilling) return;
  const missing = docs.filter((d) => !d.cover).slice(0, 3);
  if (!missing.length) return;
  backfilling = true;
  let changed = false;
  for (const doc of missing) {
    try {
      const file = await db.getFile(doc.id);
      if (!file) continue;
      const pdf = await loadDocument(file.data.slice(0));
      const cover = await makeCover(pdf);
      try { await pdf.destroy(); } catch { /* 무시 */ }
      await db.updateDoc(doc.id, { cover });
      doc.cover = cover;
      changed = true;
    } catch { /* 표지는 없어도 동작 */ }
  }
  backfilling = false;
  if (changed) renderList();
}

function renderList() {
  els.empty.hidden = docs.length > 0;
  els.list.innerHTML = docs.map((doc) => {
    const progress = doc.pageCount > 1
      ? Math.min(100, Math.round(((doc.lastPage || 1) / doc.pageCount) * 100))
      : 100;
    const cover = doc.cover
      ? `<img src="${doc.cover}" alt="" loading="lazy" decoding="async">`
      : `<svg class="ic-xl cover-fallback"><use href="#i-book"/></svg>`;
    return `
      <div class="doc-card" data-id="${doc.id}" role="button" tabindex="0">
        <div class="doc-cover">
          ${cover}
          <span class="doc-badge">${doc.pageCount}쪽</span>
          <button class="doc-more" data-menu="${doc.id}" aria-label="문제집 관리">
            <svg class="ic"><use href="#i-more"/></svg>
          </button>
        </div>
        <div class="doc-body">
          <div class="doc-name">${escapeHtml(doc.name)}</div>
          <div class="doc-meta">
            <span>${doc.lastPage || 1}쪽까지 봄</span>
            <span>${formatDate(doc.updatedAt || doc.addedAt)}</span>
          </div>
          <div class="doc-progress"><i style="width:${progress}%"></i></div>
        </div>
      </div>`;
  }).join('');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function renderStorage() {
  const u = await db.usage();
  const count = docs.length;
  if (!u) {
    els.storage.textContent = `문제집 ${count}권 · 기기 저장소에 보관`;
    return;
  }
  const total = docs.reduce((sum, d) => sum + (d.size || 0), 0);
  els.storage.textContent = `문제집 ${count}권 · PDF 약 ${formatBytes(total)} · 저장소 ${formatBytes(u.used)} 사용`;
}

/* ============================ 불러오기 ============================ */

export async function importFiles(fileList) {
  const files = [...fileList].filter((f) => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name));
  if (!files.length) { toast('PDF 파일만 불러올 수 있습니다.'); return 0; }

  let added = 0;
  for (const file of files) {
    try {
      toast(`${file.name} 불러오는 중…`, 6000);
      const buffer = await file.arrayBuffer();
      const pdf = await loadDocument(buffer.slice(0));
      const pageCount = pdf.numPages;
      let cover = null;
      try { cover = await makeCover(pdf); } catch { /* 표지만 실패해도 계속 */ }
      const doc = {
        id: crypto.randomUUID(),
        name: file.name.replace(/\.pdf$/i, '') || '문제집',
        size: file.size,
        addedAt: Date.now(),
        updatedAt: Date.now(),
        pageCount,
        lastPage: 1,
        zoom: 1,
        memo: '',
        cover,
      };
      await db.addDoc(doc, buffer);
      try { await pdf.destroy(); } catch { /* 무시 */ }
      added++;
    } catch (err) {
      console.error(err);
      toast(`"${file.name}"을(를) 읽지 못했습니다. PDF 파일인지 확인해 주세요.`);
    }
  }
  await refresh();
  if (added) toast(`문제집 ${added}개를 추가했습니다.`);
  if (added === 1) {
    const fresh = docs.find((d) => Date.now() - (d.addedAt || 0) < 8000);
    if (fresh) onOpen(fresh.id);
  }
  return added;
}

async function makeCover(pdf) {
  const page = await pdf.getPage(1);
  const vp1 = page.getViewport({ scale: 1 });
  const scale = Math.min(1.1, 320 / vp1.width);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return canvas.toDataURL('image/jpeg', 0.72);
}

/* ============================ 메뉴 ============================ */

function openDocMenu(id) {
  const doc = docs.find((d) => d.id === id);
  if (!doc) return;
  els.sheet.innerHTML = `
    <div class="sheet-grip"></div>
    <div class="sheet-head"><h2>${escapeHtml(doc.name)}</h2>
      <button class="icon-btn" data-sheet-close aria-label="닫기">
        <svg class="ic"><use href="#i-close"/></svg></button></div>
    <div class="menu-list">
      <button class="menu-item" data-act="open"><svg class="ic"><use href="#i-book"/></svg>
        <span>이어서 풀기<span class="sub">${doc.lastPage || 1}쪽부터</span></span></button>
      <button class="menu-item" data-act="export"><svg class="ic"><use href="#i-download"/></svg>
        <span>필기 합친 PDF 내보내기</span></button>
      <button class="menu-item" data-act="rename"><svg class="ic"><use href="#i-pen"/></svg>
        <span>이름 바꾸기</span></button>
      <button class="menu-item danger" data-act="delete"><svg class="ic"><use href="#i-close"/></svg>
        <span>삭제</span></button>
    </div>`;
  els.sheet.querySelector('[data-sheet-close]').addEventListener('click', hideSheet);
  els.sheet.querySelectorAll('[data-act]').forEach((b) => {
    b.addEventListener('click', async () => {
      const act = b.dataset.act;
      hideSheet();
      if (act === 'open') onOpen(doc.id);
      else if (act === 'export') {
        toast('필기를 합치는 중…', 8000);
        try {
          const res = await exportAnnotatedPdf(doc.id);
          toast(`필기 ${res.strokes}개를 합친 PDF를 저장했습니다.`);
        } catch (err) {
          console.error(err);
          toast(err.message || '내보내기에 실패했습니다.');
        }
      } else if (act === 'rename') {
        const name = await promptDialog({ title: '이름 바꾸기', value: doc.name, okText: '저장' });
        if (!name) return;
        await db.updateDoc(doc.id, { name });
        await refresh();
        toast('이름을 바꿨습니다.');
      } else if (act === 'delete') {
        const ok = await confirmDialog({
          title: '문제집을 삭제할까요?',
          message: `"${doc.name}"\n파일과 필기가 이 기기에서 모두 삭제됩니다.`,
          okText: '삭제', danger: true,
        });
        if (!ok) return;
        await db.deleteDoc(doc.id);
        await refresh();
        toast('문제집을 삭제했습니다.');
      }
    });
  });
  openSheet(els.sheet);
}

function openLibMenu() {
  els.sheet.innerHTML = `
    <div class="sheet-grip"></div>
    <div class="sheet-head"><h2>보관함</h2>
      <button class="icon-btn" data-sheet-close aria-label="닫기">
        <svg class="ic"><use href="#i-close"/></svg></button></div>
    <div class="menu-list">
      <button class="menu-item" data-act="backup"><svg class="ic"><use href="#i-download"/></svg>
        <span>전체 백업 내보내기<span class="sub">문제집·필기를 JSON 파일로 보관</span></span></button>
      <button class="menu-item" data-act="restore"><svg class="ic"><use href="#i-upload"/></svg>
        <span>백업 복원<span class="sub">백업한 JSON 파일 불러오기</span></span></button>
      <button class="menu-item" data-act="persist"><svg class="ic"><use href="#i-book"/></svg>
        <span>저장 공간 지키기<span class="sub">브라우저가 파일을 지우지 않도록 요청</span></span></button>
      <button class="menu-item" data-act="install"><svg class="ic"><use href="#i-download"/></svg>
        <span>홈 화면에 추가<span class="sub">앱처럼 전체 화면으로 설치</span></span></button>
    </div>`;
  els.sheet.querySelector('[data-sheet-close]').addEventListener('click', hideSheet);
  els.sheet.querySelectorAll('[data-act]').forEach((b) => {
    b.addEventListener('click', async () => {
      const act = b.dataset.act;
      hideSheet();
      if (act === 'backup') {
        toast('백업 파일을 만드는 중…', 6000);
        try {
          const n = await exportBackup(docs);
          toast(`문제집 ${n}개를 백업했습니다.`);
        } catch (err) {
          console.error(err);
          toast('백업에 실패했습니다.');
        }
      } else if (act === 'restore') {
        els.restoreInput.click();
      } else if (act === 'persist') {
        const ok = await db.requestPersistence();
        toast(ok ? '이제 브라우저가 저장 공간을 임의로 지우지 않습니다.' : '브라우저가 요청을 받아들이지 않았습니다. 홈 화면에 추가하면 더 안전합니다.');
      } else if (act === 'install') {
        document.dispatchEvent(new CustomEvent('app:install-hint'));
      }
    });
  });
  openSheet(els.sheet);
}
