/* 뷰어: PDF 렌더링, 필기, 페이지 이동, 자동저장 */

import {
  COLORS, PEN_WIDTHS, HL_WIDTHS, newStroke,
  drawStrokes, drawStroke, clearCanvas, prepare, findHits,
} from './ink.js';
import { loadDocument } from './pdfjs.js';
import * as db from './db.js';
import { toast, confirmDialog, promptDialog, openSheet, hideSheet } from './ui.js';
import { exportAnnotatedPdf, exportBackup } from './export.js';

const ZOOM_STEPS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4, 5];

const S = {
  docId: null,
  doc: null,
  pdf: null,
  pageNo: 1,
  pageCount: 1,
  pdfPage: null,
  vp1: null,
  fit: 1,
  zoom: 1,
  k: 1,                 /* 캔버스 픽셀 / PDF 포인트 */
  mode: 'hand',
  tool: 'pen',
  color: COLORS[0].hex,
  penWidth: PEN_WIDTHS[1].value,
  hlWidth: HL_WIDTHS[1].value,
  stylusAlways: true,
  pages: new Map(),
  dirty: new Set(),
  history: [],
  future: [],
  current: null,
  erasing: false,
  erased: 0,
  pageBefore: null,
  pan: null,
  pinch: null,
  navToken: 0,
  renderTask: null,
  inkTimer: null,
  docTimer: null,
  rerenderTimer: null,
  saveJobs: 0,
};

const els = {};
let onExit = () => {};

export function initReader(handlers = {}) {
  onExit = handlers.onExit || (() => {});

  Object.assign(els, {
    libView: document.getElementById('libraryView'),
    view: document.getElementById('readerView'),
    name: document.getElementById('rdDocName'),
    pageLabel: document.getElementById('rdPageLabel'),
    saveChip: document.getElementById('saveChip'),
    saveText: document.getElementById('saveText'),
    stage: document.getElementById('stage'),
    wrap: document.getElementById('pageWrap'),
    pdf: document.getElementById('pdfCanvas'),
    ink: document.getElementById('inkCanvas'),
    live: document.getElementById('liveCanvas'),
    hint: document.getElementById('stageHint'),
    zoomBadge: document.getElementById('zoomBadge'),
    pageChip: document.getElementById('pageChip'),
    zoomLabel: document.getElementById('zoomLabel'),
    prev: document.getElementById('prevBtn'),
    next: document.getElementById('nextBtn'),
    undo: document.getElementById('undoBtn'),
    redo: document.getElementById('redoBtn'),
    palette: document.getElementById('palette'),
    colorChip: document.getElementById('colorChip'),
    colorRow: document.getElementById('colorRow'),
    widthRow: document.getElementById('widthRow'),
    seek: document.getElementById('seek'),
    seekTrack: document.getElementById('seekTrack'),
    seekFill: document.getElementById('seekFill'),
    seekThumb: document.getElementById('seekThumb'),
    seekLabel: document.getElementById('seekLabel'),
    seekTotal: document.getElementById('seekTotal'),
    jumpSheet: document.getElementById('jumpSheet'),
    jumpInput: document.getElementById('jumpInput'),
    jumpRange: document.getElementById('jumpRange'),
    jumpTotal: document.getElementById('jumpTotal'),
    jumpQuick: document.getElementById('jumpQuick'),
    sheet: document.getElementById('sheet'),
  });

  els.pdfCtx = els.pdf.getContext('2d');
  els.inkCtx = els.ink.getContext('2d');
  els.liveCtx = els.live.getContext('2d');

  buildPalette();
  bindEvents();
  setChip('saved');

  db.getMeta('stylusAlways', true).then((v) => { S.stylusAlways = !!v; });
}

/* ============================ 문서 열기/닫기 ============================ */

export async function openDoc(id) {
  try {
    const doc = await db.getDoc(id);
    if (!doc) throw new Error('문제집을 찾을 수 없습니다.');
    const file = await db.getFile(id);
    if (!file) throw new Error('PDF 파일을 찾을 수 없습니다.');

    els.libView.hidden = true;
    els.view.hidden = false;
    els.hint.hidden = false;
    els.hint.textContent = 'PDF 불러오는 중…';

    S.docId = id;
    S.doc = doc;
    S.pages.clear();
    S.history.length = 0;
    S.future.length = 0;
    S.dirty.clear();
    S.pageNo = doc.lastPage || 1;
    S.zoom = Math.min(5, Math.max(1, doc.zoom || 1));
    S.mode = 'hand';
    S.current = null;

    els.name.textContent = doc.name;
    updateSaveChip('saved');

    if (S.pdf) { try { await S.pdf.destroy(); } catch { /* 무시 */ } }
    S.pdf = await loadDocument(file.data.slice(0));
    S.pageCount = S.pdf.numPages;
    paintSeek(1, false);

    setMode('hand');
    updateZoomUi();
    updateUndoButtons();
    els.stage.scrollTop = 0;
    els.stage.scrollLeft = 0;

    await goto(S.pageNo, { initial: true });
    requestAnimationFrame(() => {
      if (S.zoom > 1) { applySizes(); }
    });
  } catch (err) {
    console.error(err);
    toast(err.message || '문제집을 열지 못했습니다.');
    closeToLibrary();
  }
}

export async function closeDoc() {
  await flushInk();
  if (S.docId) {
    try { await db.updateDoc(S.docId, { lastPage: S.pageNo, zoom: S.zoom }); } catch { /* 무시 */ }
  }
  if (S.pdf) { try { await S.pdf.destroy(); } catch { /* 무시 */ } }
  S.pdf = null;
  S.docId = null;
  S.doc = null;
  S.pages.clear();
  S.history.length = 0;
  S.future.length = 0;
  S.dirty.clear();
  hideSheet();
  closePalette();
}

function closeToLibrary() {
  closeDoc().finally(() => {
    els.view.hidden = true;
    els.libView.hidden = false;
    onExit();
  });
}

export function isOpen() { return !!S.docId; }

/* ============================ 페이지 ============================ */

async function goto(n, { initial = false } = {}) {
  if (!S.pdf) return;
  const target = Math.min(Math.max(1, Math.round(n)), S.pageCount);
  const token = ++S.navToken;

  if (!initial) await flushInk();

  let page;
  try {
    page = await S.pdf.getPage(target);
  } catch (err) {
    console.error(err);
    toast('페이지를 불러오지 못했습니다.');
    return;
  }
  if (token !== S.navToken) return;

  S.pageNo = target;
  S.pdfPage = page;
  S.vp1 = page.getViewport({ scale: 1 });
  els.hint.hidden = true;

  await renderPage();
  if (token !== S.navToken) return;

  await showInkFor(target);
  if (token !== S.navToken) return;

  els.stage.scrollTop = 0;
  els.stage.scrollLeft = 0;
  updatePageUi();
  scheduleDocSave();
  prefetch(target + 1);
  if (target > 1) prefetch(target - 1);
}

function prefetch(n) {
  if (!S.pdf || n < 1 || n > S.pageCount) return;
  S.pdf.getPage(n).catch(() => {});
  if (!S.pages.has(n)) {
    db.getPage(S.docId, n).then((row) => {
      if (!S.pages.has(n)) S.pages.set(n, row?.strokes ? row.strokes : []);
    }).catch(() => {});
  }
}

async function showInkFor(n) {
  if (!S.pages.has(n)) {
    const row = await db.getPage(S.docId, n);
    S.pages.set(n, row?.strokes ? row.strokes : []);
  }
  redrawInk();
}

async function renderPage() {
  if (!S.pdfPage) return;
  const token = ++S.renderToken;
  const vp1 = S.vp1;

  const availW = els.stage.clientWidth - 18;
  S.fit = Math.min(Math.max(availW, 120) / vp1.width, 2);

  applySizes();

  const cssW = parseFloat(els.pdf.style.width);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let pxPerPt = (cssW / vp1.width) * dpr;
  const pixels = (vp1.width * pxPerPt) * (vp1.height * pxPerPt);
  const MAX_PIX = 10e6;
  if (pixels > MAX_PIX) pxPerPt *= Math.sqrt(MAX_PIX / pixels);

  const cw = Math.max(1, Math.round(vp1.width * pxPerPt));
  const ch = Math.max(1, Math.round(vp1.height * pxPerPt));
  for (const c of [els.pdf, els.ink, els.live]) {
    c.width = cw;
    c.height = ch;
  }
  S.k = cw / vp1.width;

  const viewport = S.pdfPage.getViewport({ scale: pxPerPt });
  if (S.renderTask) { try { S.renderTask.cancel(); } catch { /* 무시 */ } }
  S.renderTask = S.pdfPage.render({ canvasContext: els.pdfCtx, viewport });
  try {
    await S.renderTask.promise;
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.error(err);
    return;
  }
  if (token !== S.renderToken) return;
  redrawInk();
}

/* CSS 크기만 갱신 (확대/축소 중)
   anchor 를 주면 그 화면 좌표(손가락 두 개의 가운데)가 가리키던 페이지 지점을 그 자리에 그대로 둔다. */
function applySizes(anchor) {
  if (!S.vp1) return;
  const stageRect = els.stage.getBoundingClientRect();
  const before = els.wrap.getBoundingClientRect();
  const ax = anchor ? anchor.cx : stageRect.left + stageRect.width / 2;
  const ay = anchor ? anchor.cy : stageRect.top + stageRect.height / 2;
  const fx = before.width ? (ax - before.left) / before.width : 0.5;
  const fy = before.height ? (ay - before.top) / before.height : 0.5;

  const cssW = Math.round(S.vp1.width * S.fit * S.zoom);
  const cssH = Math.round(S.vp1.height * S.fit * S.zoom);
  for (const c of [els.pdf, els.ink, els.live]) {
    c.style.width = `${cssW}px`;
    c.style.height = `${cssH}px`;
  }
  els.wrap.style.width = `${cssW}px`;
  els.wrap.style.height = `${cssH}px`;

  const after = els.wrap.getBoundingClientRect();
  if (S.zoom > 1.001) {
    const contentX = (after.left - stageRect.left) + els.stage.scrollLeft + fx * after.width;
    const contentY = (after.top - stageRect.top) + els.stage.scrollTop + fy * after.height;
    els.stage.scrollLeft = contentX - (ax - stageRect.left);
    els.stage.scrollTop = contentY - (ay - stageRect.top);
  } else if (!anchor) {
    els.stage.scrollLeft = 0;
    els.stage.scrollTop = 0;
  }
}

function redrawInk() {
  if (!els.ink.width) return;
  drawStrokes(els.inkCtx, S.pages.get(S.pageNo) || [], S.k, els.ink.width, els.ink.height);
  clearCanvas(els.liveCtx, els.live.width, els.live.height);
}

function updatePageUi() {
  const label = `${S.pageNo} / ${S.pageCount}`;
  els.pageLabel.textContent = label;
  els.pageChip.textContent = label;
  els.prev.disabled = S.pageNo <= 1;
  els.next.disabled = S.pageNo >= S.pageCount;
  els.jumpInput.value = S.pageNo;
  els.jumpRange.value = S.pageNo;
  els.jumpTotal.textContent = S.pageCount;
  if (seekDrag) paintSeek(seekDrag.page, true);
  else paintSeek(S.pageNo, false);
}

function updateZoomUi() {
  const pct = `${Math.round(S.zoom * 100)}%`;
  els.zoomLabel.textContent = pct;
  els.zoomBadge.textContent = pct;
  els.zoomBadge.hidden = S.zoom <= 1.001;
}

/* ============================ 필기 입력 ============================ */

function isDrawingPointer(e) {
  if (!S.pdf) return false;
  if (e.pointerType === 'pen') return S.stylusAlways || S.mode === 'pen';
  if (S.mode !== 'pen') return false;
  return e.pointerType !== 'mouse' || e.buttons === 1;
}

function toPagePoint(e) {
  const r = els.ink.getBoundingClientRect();
  return {
    x: ((e.clientX - r.left) / r.width) * S.vp1.width,
    y: ((e.clientY - r.top) / r.height) * S.vp1.height,
  };
}

function onPointerDown(e) {
  if (!isDrawingPointer(e)) return;
  if (S.current || S.erasing) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (e.pointerType === 'touch' && e.isPrimary === false) return;
  e.preventDefault();
  closePalette();
  try { els.ink.setPointerCapture(e.pointerId); } catch { /* 무시 */ }

  const p = toPagePoint(e);
  const strokes = S.pages.get(S.pageNo) || [];
  S.pageBefore = strokes.slice();

  if (S.tool === 'eraser') {
    S.erasing = true;
    S.erased = 0;
    eraseAt(p);
    return;
  }

  const width = S.tool === 'hl' ? S.hlWidth : S.penWidth;
  const stroke = newStroke(S.tool, S.color, width, p.x, p.y);
  strokes.push(stroke);
  S.pages.set(S.pageNo, strokes);
  S.current = stroke;
  drawLiveStroke();
}

function onPointerMove(e) {
  if (!S.current && !S.erasing) return;
  if (e.pointerType === 'touch' && S.mode !== 'pen') return;
  e.preventDefault();
  const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
  if (!events.length) return;

  if (S.current) {
    const pts = S.current.points;
    const minDist = 0.6 / (S.fit * S.zoom || 1);
    for (const ev of events) {
      const p = toPagePoint(ev);
      const lx = pts[pts.length - 2];
      const ly = pts[pts.length - 1];
      if (Math.hypot(p.x - lx, p.y - ly) < minDist) continue;
      pts.push(p.x, p.y);
    }
    drawLiveStroke();
  } else if (S.erasing) {
    for (const ev of events) eraseAt(toPagePoint(ev));
  }
}

function drawLiveStroke() {
  if (!S.current) return;
  clearCanvas(els.liveCtx, els.live.width, els.live.height);
  prepare(els.liveCtx, S.k);
  drawStroke(els.liveCtx, S.current);
}

function eraseAt(p) {
  const strokes = S.pages.get(S.pageNo);
  if (!strokes || !strokes.length) return;
  const tol = 9 / (S.fit * S.zoom || 1);
  const hits = findHits(strokes, p.x, p.y, tol);
  if (!hits.length) return;
  hits.sort((a, b) => b - a).forEach((i) => strokes.splice(i, 1));
  S.erased += hits.length;
  redrawInk();
}

function onPointerUp(e) {
  if (!S.current && !S.erasing) return;
  const strokes = S.pages.get(S.pageNo) || [];

  if (S.current) {
    S.current = null;
    clearCanvas(els.liveCtx, els.live.width, els.live.height);
    redrawInk();
    pushHistory({ page: S.pageNo, before: S.pageBefore, after: strokes.slice() });
    markDirty(S.pageNo);
  } else if (S.erasing) {
    const changed = S.erased > 0;
    S.erasing = false;
    if (changed) {
      pushHistory({ page: S.pageNo, before: S.pageBefore, after: strokes.slice() });
      markDirty(S.pageNo);
    }
  }
  try { els.ink.releasePointerCapture(e.pointerId); } catch { /* 무시 */ }
}

/* ============================ 실행 취소 ============================ */

function pushHistory(entry) {
  if (!entry) return;
  S.history.push(entry);
  if (S.history.length > 80) S.history.shift();
  S.future.length = 0;
  updateUndoButtons();
}

function updateUndoButtons() {
  els.undo.disabled = S.history.length === 0;
  els.redo.disabled = S.future.length === 0;
}

async function undo() {
  const entry = S.history.pop();
  if (!entry) return;
  S.future.push(entry);
  if (entry.page !== S.pageNo) await goto(entry.page);
  S.pages.set(entry.page, entry.before.slice());
  redrawInk();
  markDirty(entry.page);
  updateUndoButtons();
}

async function redo() {
  const entry = S.future.pop();
  if (!entry) return;
  S.history.push(entry);
  if (entry.page !== S.pageNo) await goto(entry.page);
  S.pages.set(entry.page, entry.after.slice());
  redrawInk();
  markDirty(entry.page);
  updateUndoButtons();
}

async function clearCurrentPage() {
  closePalette();
  const strokes = S.pages.get(S.pageNo) || [];
  if (!strokes.length) { toast('이 페이지에는 필기가 없습니다.'); return; }
  const ok = await confirmDialog({
    title: '이 페이지 필기 지우기',
    message: '현재 페이지에 쓴 필기를 모두 지웁니다.\n실행 취소로 되돌릴 수 있습니다.',
    okText: '지우기',
    danger: true,
  });
  if (!ok) return;
  const before = strokes.slice();
  S.pages.set(S.pageNo, []);
  redrawInk();
  pushHistory({ page: S.pageNo, before, after: [] });
  markDirty(S.pageNo);
}

/* ============================ 저장 ============================ */

function updateSaveChip(state) {
  els.saveChip.dataset.state = state;
  els.saveText.textContent = state === 'saving' ? '저장 중…' : state === 'error' ? '저장 실패' : '자동저장됨';
}

function setChip(state) { updateSaveChip(state); }

function markDirty(page) {
  S.dirty.add(page);
  setChip('saving');
  clearTimeout(S.inkTimer);
  S.inkTimer = setTimeout(flushInk, 350);
}

async function flushInk() {
  clearTimeout(S.inkTimer);
  if (!S.docId || !S.dirty.size) return;
  const pages = [...S.dirty];
  S.dirty.clear();
  setChip('saving');
  try {
    for (const p of pages) {
      await db.putPage(S.docId, p, S.pages.get(p) || []);
    }
    updateSaveChip('saved');
  } catch (err) {
    console.error(err);
    pages.forEach((p) => S.dirty.add(p));
    updateSaveChip('error');
  }
}

let docSaveTimer = null;
function scheduleDocSave() {
  clearTimeout(docSaveTimer);
  docSaveTimer = setTimeout(async () => {
    if (!S.docId) return;
    try {
      await db.updateDoc(S.docId, { lastPage: S.pageNo, zoom: S.zoom });
      if (S.dirty.size === 0) updateSaveChip('saved');
    } catch (err) {
      console.error(err);
      updateSaveChip('error');
    }
  }, 600);
}

/* ============================ 도구/팔레트 ============================ */

function buildPalette() {
  els.colorRow.innerHTML = '';
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.style.background = c.hex;
    b.dataset.color = c.hex;
    b.setAttribute('aria-label', c.name);
    b.addEventListener('click', () => {
      S.color = c.hex;
      if (S.tool === 'eraser') setTool('pen');
      updatePalette();
    });
    els.colorRow.appendChild(b);
  }
  updatePalette();
}

function updatePalette() {
  for (const b of els.colorRow.querySelectorAll('.swatch')) {
    b.classList.toggle('is-active', b.dataset.color === S.color);
  }
  const widths = S.tool === 'hl' ? HL_WIDTHS : PEN_WIDTHS;
  const active = S.tool === 'hl' ? S.hlWidth : S.penWidth;
  els.widthRow.innerHTML = widths.map((w) => {
    const size = S.tool === 'hl' ? Math.min(20, 4 + w.value / 2) : Math.max(3, w.value * 2.6);
    return `<button class="wdot${w.value === active ? ' is-active' : ''}" data-width="${w.value}" aria-label="${w.name}">
      <i style="width:${size}px;height:${S.tool === 'hl' ? 10 : Math.min(6, Math.max(2, w.value))}px"></i>
    </button>`;
  }).join('');
  els.colorChip.style.background = S.tool === 'hl' ? 'rgba(250,204,21,.9)' : S.color;
  els.colorChip.dataset.tool = S.tool;
}

/* DOM 조회를 캐시해 매번 다시 읽지 않는다 */

function setTool(tool) {
  S.tool = tool;
  for (const b of document.querySelectorAll('.tool[data-tool]')) {
    b.classList.toggle('is-active', b.dataset.tool === tool);
  }
  if (tool !== 'eraser' && S.mode !== 'pen') setMode('pen');
  updatePalette();
  if (tool === 'eraser') closePalette();
}

function setMode(mode) {
  S.mode = mode;
  for (const b of document.querySelectorAll('#modeSeg .seg-btn')) {
    b.classList.toggle('is-active', b.dataset.mode === mode);
  }
  els.ink.style.touchAction = 'none';
  if (mode !== 'pen') closePalette();
}

function openPalette() {
  updatePalette();
  els.palette.hidden = false;
}

function closePalette() { els.palette.hidden = true; }

function togglePalette() {
  if (els.palette.hidden) openPalette(); else closePalette();
}

/* ============================ 확대 ============================ */

function setZoom(z, { rerender = true } = {}) {
  const next = Math.min(5, Math.max(1, z));
  if (Math.abs(next - S.zoom) < 0.001) return;
  S.zoom = next;
  applySizes();
  updateZoomUi();
  scheduleDocSave();
  if (rerender) scheduleRerender();
}

function stepZoom(dir) {
  const cur = S.zoom;
  let next;
  if (dir > 0) next = ZOOM_STEPS.find((v) => v > cur + 0.001) ?? 5;
  else next = [...ZOOM_STEPS].reverse().find((v) => v < cur - 0.001) ?? 1;
  setZoom(next);
}

function scheduleRerender() {
  clearTimeout(S.rerenderTimer);
  S.rerenderTimer = setTimeout(() => { renderPage(); }, 200);
}

/* ============================ 손가락 이동(패닝)과 확대 ============================
   브라우저 기본 스크롤에 기대지 않고 포인터 이벤트로 직접 옮긴다.
   - 한 손가락(또는 마우스) 드래그: 페이지를 붙잡고 이동(확대 시 상하좌우)
   - 두 손가락: 벌리면 확대, 오므리면 축소 (두 손가락 가운데 지점 기준)
   - 스타일러스 펜은 기존처럼 필기 레이어가 처리한다. */

const pointers = new Map();

function pairDist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y) || 1;
}

function beginPinch() {
  const [a, b] = [...pointers.values()];
  S.pan = null;
  S.pinch = {
    d0: pairDist(a, b),
    z0: S.zoom,
    mx: (a.x + b.x) / 2,
    my: (a.y + b.y) / 2,
  };
  els.stage.classList.add('is-panning');
}

function onStageDown(e) {
  if (!S.pdf) return;
  if (S.current || S.erasing) return;   /* 펜으로 쓰는 중에는 손바닥이 닿아도 멈추지 않게 */
  if (isDrawingPointer(e)) return;
  if (S.mode !== 'hand') return;
  if (e.pointerType === 'pen') return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;

  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { els.stage.setPointerCapture(e.pointerId); } catch { /* 무시 */ }

  if (pointers.size === 1) {
    S.pinch = null;
    S.pan = {
      x0: e.clientX, y0: e.clientY,
      sx: els.stage.scrollLeft, sy: els.stage.scrollTop,
      moved: 0,
    };
    els.stage.classList.add('is-panning');
  } else if (pointers.size === 2) {
    beginPinch();
  }
}

function onStageMove(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (S.pinch && pointers.size >= 2) {
    e.preventDefault();
    const [a, b] = [...pointers.values()];
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const z = Math.min(5, Math.max(1, S.pinch.z0 * (pairDist(a, b) / S.pinch.d0)));
    if (Math.abs(z - S.zoom) > 0.004) {
      S.zoom = z;
      updateZoomUi();
      applySizes({ cx: mx, cy: my });
    }
    const dx = mx - S.pinch.mx;
    const dy = my - S.pinch.my;
    if (dx || dy) {
      els.stage.scrollLeft -= dx;
      els.stage.scrollTop -= dy;
      S.pinch.mx = mx;
      S.pinch.my = my;
    }
    return;
  }

  if (!S.pan) return;
  e.preventDefault();
  const dx = e.clientX - S.pan.x0;
  const dy = e.clientY - S.pan.y0;
  S.pan.moved = Math.max(S.pan.moved, Math.hypot(dx, dy));
  els.stage.scrollLeft = S.pan.sx - dx;
  els.stage.scrollTop = S.pan.sy - dy;
  if (S.pan.moved > 6) els.stage.classList.add('is-panning');
}

function onStageUp(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  try { els.stage.releasePointerCapture(e.pointerId); } catch { /* 무시 */ }

  if (pointers.size === 0) {
    const wasPinch = !!S.pinch;
    const moved = S.pan ? S.pan.moved : 0;
    S.pan = null;
    if (S.pinch) {
      S.pinch = null;
      scheduleRerender();
      scheduleDocSave();
    }
    els.stage.classList.remove('is-panning');
    if (!wasPinch && moved <= 6) detectDoubleTap(e);
  } else if (pointers.size === 1) {
    /* 두 손가락 중 하나를 떼면 남은 손가락으로 계속 이동 */
    const [p] = [...pointers.values()];
    if (S.pinch) { S.pinch = null; scheduleRerender(); scheduleDocSave(); }
    S.pan = { x0: p.x, y0: p.y, sx: els.stage.scrollLeft, sy: els.stage.scrollTop, moved: 0 };
  }
}

/* 두 번 두드리면 확대/원래 크기 (핸드폰에서 핀치가 어려울 때 대비) */
let lastTap = { t: 0, x: 0, y: 0 };
function detectDoubleTap(e) {
  if (e.pointerType !== 'touch' || S.mode !== 'hand') return;
  const now = Date.now();
  const near = Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 32;
  if (now - lastTap.t < 300 && near) {
    setZoom(S.zoom > 1.05 ? 1 : 2);
    lastTap = { t: 0, x: 0, y: 0 };
  } else {
    lastTap = { t: now, x: e.clientX, y: e.clientY };
  }
}


/* ============================ 페이지 시크바 ============================ */

let seekDrag = null;
let seekPreviewTimer = null;

function seekRatio(page) {
  return S.pageCount > 1 ? (page - 1) / (S.pageCount - 1) : 0;
}

function paintSeek(page, dragging = false) {
  const t = Math.max(0, Math.min(1, seekRatio(page)));
  els.seekFill.style.width = `${t * 100}%`;
  els.seekThumb.style.left = `${t * 100}%`;
  els.seekLabel.textContent = String(page);
  els.seekTotal.textContent = String(S.pageCount);
  els.seekTrack.setAttribute('aria-valuemax', String(S.pageCount));
  els.seekTrack.setAttribute('aria-valuenow', String(page));
  els.seek.classList.toggle('is-dragging', dragging);
  els.seek.classList.toggle('is-disabled', S.pageCount <= 1);
}

function pageFromSeekX(clientX) {
  const r = els.seekTrack.getBoundingClientRect();
  const t = Math.min(1, Math.max(0, (clientX - r.left) / (r.width || 1)));
  return Math.min(S.pageCount, Math.max(1, Math.round(1 + t * (S.pageCount - 1))));
}

function scheduleSeekPreview() {
  clearTimeout(seekPreviewTimer);
  seekPreviewTimer = setTimeout(() => {
    if (seekDrag && seekDrag.page !== S.pageNo) goto(seekDrag.page);
  }, 220);
}

function onSeekDown(e) {
  if (!S.pdf) return;
  e.preventDefault();
  seekDrag = { id: e.pointerId, page: pageFromSeekX(e.clientX) };
  try { els.seekTrack.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
  paintSeek(seekDrag.page, true);
  scheduleSeekPreview();
}

function onSeekMove(e) {
  if (!seekDrag || e.pointerId !== seekDrag.id) return;
  e.preventDefault();
  const page = pageFromSeekX(e.clientX);
  if (page === seekDrag.page) return;
  seekDrag.page = page;
  paintSeek(page, true);
  scheduleSeekPreview();
}

function onSeekUp(e) {
  if (!seekDrag || e.pointerId !== seekDrag.id) return;
  const page = seekDrag.page;
  seekDrag = null;
  clearTimeout(seekPreviewTimer);
  try { els.seekTrack.releasePointerCapture(e.pointerId); } catch { /* 무시 */ }
  paintSeek(page, false);
  if (page !== S.pageNo) goto(page);
}

/* ============================ 시트/메뉴 ============================ */

function openJump() {
  els.jumpInput.value = S.pageNo;
  els.jumpRange.max = S.pageCount;
  els.jumpRange.value = S.pageNo;
  els.jumpTotal.textContent = S.pageCount;
  buildQuickPages();
  openSheet(els.jumpSheet);
}

function buildQuickPages() {
  const total = S.pageCount;
  const count = Math.min(12, total);
  const step = Math.max(1, Math.floor(total / count));
  const pages = [];
  for (let i = 0; i < count; i++) {
    const p = Math.min(total, 1 + i * step);
    if (!pages.includes(p)) pages.push(p);
  }
  els.jumpQuick.innerHTML = pages.map((p) =>
    `<button data-page="${p}" class="${p === S.pageNo ? 'is-current' : ''}">${p}</button>`).join('');
}

function openMenu() {
  els.sheet.innerHTML = `
    <div class="sheet-grip"></div>
    <div class="sheet-head"><h2>문제집</h2>
      <button class="icon-btn" data-sheet-close aria-label="닫기">
        <svg class="ic"><use href="#i-close"/></svg></button></div>
    <div class="menu-list">
      <button class="menu-item" data-act="export-pdf">
        <svg class="ic"><use href="#i-download"/></svg>
        <span>필기 합친 PDF 내보내기<span class="sub">지금까지 쓴 필기를 PDF에 담아 저장</span></span></button>
      <button class="menu-item" data-act="backup">
        <svg class="ic"><use href="#i-upload"/></svg>
        <span>백업 파일 내보내기<span class="sub">문제집·필기를 JSON으로 보관</span></span></button>
      <button class="menu-item" data-act="rename">
        <svg class="ic"><use href="#i-book"/></svg>
        <span>이름 바꾸기</span></button>
      <button class="menu-item" data-act="stylus">
        <svg class="ic"><use href="#i-pen"/></svg>
        <span>스타일러스는 항상 필기<span class="sub">이동 모드에서도 펜으로 바로 씁니다 · ${S.stylusAlways ? '켜짐' : '꺼짐'}</span></span></button>
      <button class="menu-item danger" data-act="delete">
        <svg class="ic"><use href="#i-close"/></svg>
        <span>문제집 삭제</span></button>
    </div>`;
  els.sheet.querySelector('[data-sheet-close]').addEventListener('click', hideSheet);
  els.sheet.querySelectorAll('[data-act]').forEach((b) => {
    b.addEventListener('click', () => handleMenuAction(b.dataset.act));
  });
  openSheet(els.sheet);
}

async function handleMenuAction(act) {
  if (act === 'export-pdf') {
    hideSheet();
    toast('필기를 합치는 중…', 8000);
    await flushInk();
    try {
      const res = await exportAnnotatedPdf(S.docId);
      toast(`필기 ${res.strokes}개를 합친 PDF를 저장했습니다.`);
    } catch (err) {
      console.error(err);
      toast(err.message || '내보내기에 실패했습니다.');
    }
  } else if (act === 'backup') {
    hideSheet();
    toast('백업 파일을 만드는 중…', 6000);
    await flushInk();
    try {
      const docs = await db.listDocs();
      const n = await exportBackup(docs);
      toast(`문제집 ${n}개를 백업했습니다.`);
    } catch (err) {
      console.error(err);
      toast('백업에 실패했습니다.');
    }
  } else if (act === 'rename') {
    hideSheet();
    const name = await promptDialog({
      title: '이름 바꾸기', value: S.doc?.name || '', okText: '저장', placeholder: '문제집 이름',
    });
    if (!name) return;
    const updated = await db.updateDoc(S.docId, { name });
    if (updated) { S.doc = updated; els.name.textContent = name; }
    toast('이름을 바꿨습니다.');
  } else if (act === 'stylus') {
    S.stylusAlways = !S.stylusAlways;
    await db.setMeta('stylusAlways', S.stylusAlways);
    toast(S.stylusAlways ? '스타일러스는 항상 필기로 설정했습니다.' : '스타일러스는 선택한 모드를 따릅니다.');
    openMenu();
  } else if (act === 'delete') {
    hideSheet();
    const ok = await confirmDialog({
      title: '문제집을 삭제할까요?',
      message: `"${S.doc?.name || ''}"\n파일과 필기가 이 기기에서 모두 삭제됩니다.`,
      okText: '삭제', danger: true,
    });
    if (!ok) return;
    try {
      await db.deleteDoc(S.docId);
      toast('문제집을 삭제했습니다.');
      closeToLibrary();
    } catch (err) {
      console.error(err);
      toast('삭제하지 못했습니다.');
    }
  }
}

/* ============================ 이벤트 연결 ============================ */

function bindEvents() {
  document.getElementById('backBtn').addEventListener('click', () => closeToLibrary());
  els.prev.addEventListener('click', () => goto(S.pageNo - 1));
  els.next.addEventListener('click', () => goto(S.pageNo + 1));
  els.pageChip.addEventListener('click', openJump);
  els.zoomInBtn = document.getElementById('zoomInBtn');
  els.zoomOutBtn = document.getElementById('zoomOutBtn');
  els.zoomInBtn.addEventListener('click', () => stepZoom(1));
  els.zoomOutBtn.addEventListener('click', () => stepZoom(-1));
  els.undo.addEventListener('click', undo);
  els.redo.addEventListener('click', redo);

  for (const b of document.querySelectorAll('#modeSeg .seg-btn')) {
    b.addEventListener('click', () => {
      setMode(b.dataset.mode);
      if (b.dataset.mode === 'pen' && S.tool === 'eraser') setTool('pen');
    });
  }
  for (const b of document.querySelectorAll('.tool[data-tool]')) {
    b.addEventListener('click', () => setTool(b.dataset.tool));
  }

  document.getElementById('rdMenuBtn').addEventListener('click', openMenu);
  els.colorChip.addEventListener('click', togglePalette);

  els.widthRow.addEventListener('click', (e) => {
    const b = e.target.closest('[data-width]');
    if (!b) return;
    const v = parseFloat(b.dataset.width);
    if (S.tool === 'hl') S.hlWidth = v; else S.penWidth = v;
    updatePalette();
  });
  els.colorRow.addEventListener('click', (e) => {
    const b = e.target.closest('[data-color]');
    if (!b) return;
    S.color = b.dataset.color;
    if (S.tool === 'eraser') setTool('pen');
    updatePalette();
  });
  document.getElementById('clearPageBtn').addEventListener('click', clearCurrentPage);

  els.ink.addEventListener('pointerdown', onPointerDown);
  els.ink.addEventListener('pointermove', onPointerMove);
  els.ink.addEventListener('pointerup', onPointerUp);
  els.ink.addEventListener('pointercancel', onPointerUp);

  els.stage.addEventListener('pointerdown', onStageDown);
  els.stage.addEventListener('pointermove', onStageMove);
  els.stage.addEventListener('pointerup', onStageUp);
  els.stage.addEventListener('pointercancel', onStageUp);

  /* 하단 페이지 시크바 */
  els.seekTrack.addEventListener('pointerdown', onSeekDown);
  els.seekTrack.addEventListener('pointermove', onSeekMove);
  els.seekTrack.addEventListener('pointerup', onSeekUp);
  els.seekTrack.addEventListener('pointercancel', onSeekUp);

  /* 팔레트 바깥을 누르면 닫기 */
  document.addEventListener('pointerdown', (e) => {
    if (els.palette.hidden) return;
    if (els.palette.contains(e.target) || els.colorChip.contains(e.target)) return;
    closePalette();
  }, true);

  /* 페이지 이동 시트 */
  document.getElementById('jumpGo').addEventListener('click', () => {
    const v = parseInt(els.jumpInput.value, 10);
    hideSheet();
    if (Number.isFinite(v)) goto(v);
  });
  els.jumpInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); document.getElementById('jumpGo').click(); }
  });
  els.jumpRange.addEventListener('input', () => { els.jumpInput.value = els.jumpRange.value; });
  els.jumpRange.addEventListener('change', () => {
    const v = parseInt(els.jumpRange.value, 10);
    hideSheet();
    if (Number.isFinite(v)) goto(v);
  });
  els.jumpQuick.addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (!b) return;
    hideSheet();
    goto(parseInt(b.dataset.page, 10));
  });

  /* 키보드 */
  document.addEventListener('keydown', (e) => {
    if (els.view.hidden) return;
    if (e.target && /input|textarea/i.test(e.target.tagName)) return;
    if (e.key === 'ArrowRight') { goto(S.pageNo + 1); }
    else if (e.key === 'ArrowLeft') { goto(S.pageNo - 1); }
    else if (e.key === 'Escape') closePalette();
  });

  /* 창 크기가 바뀌면 다시 맞춤 */
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (els.view.hidden || !S.pdfPage) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { renderPage(); }, 250);
  });

  /* 앱이 백그라운드로 갈 때 저장 */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && S.docId) {
      flushInk();
      db.updateDoc(S.docId, { lastPage: S.pageNo, zoom: S.zoom }).catch(() => {});
    }
  });
}

/* ============================ 디버그용 ============================ */
export function debugState() {
  return {
    docId: S.docId,
    pageNo: S.pageNo,
    pageCount: S.pageCount,
    zoom: S.zoom,
    mode: S.mode,
    tool: S.tool,
    pagesWithInk: [...S.pages.entries()].filter(([, v]) => v && v.length).map(([k, v]) => [k, v.length]),
    dirty: [...S.dirty],
    history: S.history.length,
  };
}
