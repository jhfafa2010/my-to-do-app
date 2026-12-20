// 화면 전환 · 파일 열기 · 최근 문서 · 보기 상태 기억
import { APP_ID, dbGet, dbPut, dbAll, dbKeys, deleteDocument, makeDocId, saveLocal, loadLocal } from './db.js';
import { Search, Bookmarks, buildOutline, renderInkedList } from './find.js';
import { exportAnnotatedPdf, exportBackup, importBackup, download, BIG_FILE } from './export.js';
import { Viewer, loadPdf } from './viewer.js';
import { Thumbnails, FastScrollbar, bindPageJump } from './nav.js';
import { Ink, PEN_COLORS, HL_COLORS, PEN_SIZES, HL_SIZES } from './ink.js';
import { detectDocKind, convertToPdf, unsupportedMessage } from './convert.js';

const $ = (id) => document.getElementById(id);
const DEBUG = /debug/.test(location.hash);
const settings = Object.assign({
  theme: 'auto', panelOpen: true, panelTab: 'thumbs',
  tool: 'hand', penColor: PEN_COLORS[0], hlColor: HL_COLORS[0], penSize: 1, hlSize: 1,
  eraserMode: 'stroke', penOnly: false, dockSide: 'left',
}, loadLocal('settings', {}));
const saveSettings = () => saveLocal('settings', settings);

// 저장소 삭제 방지 요청
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

// ---------- 테마 ----------
function applyTheme() {
  if (settings.theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = settings.theme;
}
applyTheme();
$('themeBtn').addEventListener('click', () => {
  settings.theme = settings.theme === 'auto' ? 'dark' : settings.theme === 'dark' ? 'light' : 'auto';
  saveSettings(); applyTheme();
  toast({ auto: '테마: 기기 설정 따름', dark: '테마: 어둡게', light: '테마: 밝게' }[settings.theme]);
});

// ---------- 안내 ----------
let toastTimer = 0;
function toast(msg, ms = 2200) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}
function loading(on, text = '여는 중…') {
  $('loading').hidden = !on; $('loadingText').textContent = text;
  if (!on) { const bar = $('loadingBar'); bar.hidden = true; bar.classList.remove('indeterminate'); $('loadingFill').style.width = '0%'; }
}
function setProgress(text, ratio) {
  $('loadingText').textContent = text;
  const bar = $('loadingBar'), fill = $('loadingFill');
  bar.hidden = false;
  if (typeof ratio === 'number' && isFinite(ratio)) {
    bar.classList.remove('indeterminate');
    fill.style.width = Math.max(2, Math.round(Math.max(0, Math.min(1, ratio)) * 100)) + '%';
  } else { bar.classList.add('indeterminate'); fill.style.width = '100%'; }
}
function showMessage(title, text) {
  $('msgTitle').textContent = title;
  $('msgText').textContent = text;
  $('msgDlg').hidden = false;
}
$('msgOk').addEventListener('click', () => { $('msgDlg').hidden = true; });
$('msgDlg').addEventListener('click', (e) => { if (e.target === $('msgDlg')) $('msgDlg').hidden = true; });

// ---------- 뷰어 ----------
let currentDoc = null, currentBlob = null;
let openedAt = 0, firstPageMs = 0;

const viewer = new Viewer({
  scroller: $('scroller'),
  pagesEl: $('pages'),
  onPageChange: (p) => {
    $('pageIndicator').textContent = `${p} / ${viewer.sizes.length}`;
    thumbs.setCurrent(p);
    updateBmBtn();
    rememberView();
  },
  onZoomChange: (z) => { $('zoomLabel').textContent = Math.round(z * 100) + '%'; rememberView(); },
  onTap: () => $('reader').classList.toggle('immersive'),
  onPageRendered: (p, canvas) => {
    if (!firstPageMs && openedAt) {
      firstPageMs = performance.now() - openedAt;
      if (DEBUG) showDebug();
    }
    if (p === 1 && currentDoc && !currentDoc.cover) saveCover(canvas);
  },
  onViewCreated: (v) => { ink.attach(v); search.decorate(v); },
  onViewRendered: (v) => ink.render(v),
  onViewReleased: (v) => ink.detach(v),
  tapEnabled: () => settings.tool === 'hand',
});
const ink = new Ink({
  viewer, settings, saveSettings, toast,
  onStatus: (st) => {
    const el = $('saveStatus');
    el.className = 'save-status ' + st;
    el.textContent = st === 'saving' ? '저장 중…' : st === 'error' ? '저장 실패 ⚠' : '저장됨 ✓';
  },
  onInkPagesChange: (set) => { thumbs.setInked(set); if (settings.panelTab === 'ink') renderInkedList($('inkList'), ink, viewer); },
  onUndoChange: (u, r) => { $('undoBtn').disabled = !u; $('redoBtn').disabled = !r; },
  openMemo: (text) => openMemoDialog(text),
});
const search = new Search({ viewer, listEl: $('searchList'), inputEl: $('searchInput'), statusEl: $('searchStatus') });
const bookmarks = new Bookmarks({ listEl: $('bmList'), viewer, onChange: () => updateBmBtn() });
const thumbs = new Thumbnails({ listEl: $('thumbList'), viewer, onPick: (p) => viewer.goTo(p) });
new FastScrollbar({ trackEl: $('fastTrack'), thumbEl: $('fastThumb'), bubbleEl: $('fastBubble'), viewer });
const jump = bindPageJump({ indicatorBtn: $('pageIndicator'), inputEl: $('pageInput'), viewer });

$('zoomIn').addEventListener('click', () => viewer.setZoom(viewer.zoom * 1.2));
$('zoomOut').addEventListener('click', () => viewer.setZoom(viewer.zoom / 1.2));
$('zoomLabel').addEventListener('click', () => viewer.setZoom(1));
$('panelBtn').addEventListener('click', () => {
  settings.panelOpen = $('panel').hidden;
  saveSettings();
  $('panel').hidden = !settings.panelOpen;
  if (settings.panelOpen) showTab(settings.panelTab);
});

// ---------- 패널 탭 ----------
let tocBuiltFor = null;
function showTab(tab) {
  settings.panelTab = tab; saveSettings();
  document.querySelectorAll('#panel .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('#panel .tab-body').forEach((b) => { b.hidden = b.dataset.body !== tab; });
  if (tab === 'thumbs') { thumbs.activate(); thumbs.setCurrent(viewer.current); }
  if (tab === 'toc' && viewer.pdf && tocBuiltFor !== viewer.pdf) { tocBuiltFor = viewer.pdf; buildOutline(viewer.pdf, $('tocList'), viewer); }
  if (tab === 'ink') renderInkedList($('inkList'), ink, viewer);
  if (tab === 'search') setTimeout(() => $('searchInput').focus(), 30);
}
document.querySelectorAll('#panel .tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
function openSearch() {
  $('panel').hidden = false; settings.panelOpen = true;
  showTab('search');
}
$('searchBtn').addEventListener('click', openSearch);

// ---------- 북마크 ----------
function updateBmBtn() {
  const on = bookmarks.has(viewer.current);
  $('bmBtn').textContent = on ? '★' : '☆';
  $('bmBtn').classList.toggle('on', on);
}
$('bmBtn').addEventListener('click', async () => {
  await bookmarks.toggle(viewer.current);
  toast(bookmarks.has(viewer.current) ? `${viewer.current}쪽을 북마크했습니다` : '북마크를 해제했습니다');
});

// ---------- 필기 포함 PDF 저장 ----------
$('exportBtn').addEventListener('click', () => {
  if (!currentDoc || !viewer.pdf) return;
  const pages = ink.inkPages();
  if (!pages.length) return toast('아직 필기가 없습니다. 필기한 뒤 저장해 주세요.');
  const big = (currentBlob?.size || 0) > BIG_FILE;
  $('exportInfo').textContent = big
    ? `이 PDF는 ${fmtSize(currentBlob.size)}로 큽니다. 전체 저장은 태블릿 메모리가 부족해 실패할 수 있어, 필기한 ${pages.length}쪽만 모아 저장하기를 권장합니다.`
    : `필기가 있는 페이지는 ${pages.length}쪽입니다. 원본 PDF는 바뀌지 않고 새 파일로 저장됩니다.`;
  const inkedBtn = $('expInked'), allBtn = $('expAll'), box = $('exportBtns');
  inkedBtn.textContent = `필기한 페이지만 저장 (${pages.length}쪽)${big ? ' — 권장' : ''}`;
  allBtn.textContent = `전체 페이지 저장 (${viewer.sizes.length}쪽)${big ? '' : ' — 권장'}`;
  inkedBtn.classList.toggle('primary', big); allBtn.classList.toggle('primary', !big);
  if (big) box.prepend(inkedBtn); else box.prepend(allBtn);
  $('exportDlg').hidden = false;
});
$('expCancel').addEventListener('click', () => { $('exportDlg').hidden = true; });
$('expInked').addEventListener('click', () => runExport(true));
$('expAll').addEventListener('click', () => runExport(false));
async function runExport(onlyInked) {
  $('exportDlg').hidden = true;
  await ink.flushNow();
  loading(true, '준비 중…');
  try {
    const blob = await exportAnnotatedPdf({ blob: currentBlob, pdfjsDoc: viewer.pdf, ink, onlyInked, progress: (t) => { $('loadingText').textContent = t; } });
    const base = currentDoc.name.replace(/\.(pdf|docx|pptx|hwpx|hwp|doc|ppt)$/i, '');
    download(blob, `${base}-${onlyInked ? '필기페이지' : '필기'}.pdf`);
    toast(`저장했습니다 (${fmtSize(blob.size)})`, 3000);
  } catch (err) {
    console.error(err);
    toast(onlyInked ? 'PDF를 만들지 못했습니다: ' + (err?.message || '') : '메모리가 부족해 전체 저장에 실패했을 수 있습니다. "필기한 페이지만 저장"을 이용해 주세요.', 6000);
  } finally { loading(false); }
}
$('backBtn').addEventListener('click', () => closeReader());

// 표지 썸네일(최근 문서 목록용)
function saveCover(canvas) {
  const w = 240, h = Math.round(canvas.height * (w / canvas.width));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(canvas, 0, 0, w, h);
  c.toBlob((blob) => {
    if (!blob || !currentDoc) return;
    currentDoc.cover = blob;
    dbPut('docs', currentDoc).catch(() => {});
  }, 'image/jpeg', 0.75);
}

// 마지막 페이지·확대 비율 기억(1초 묶어서 저장)
let viewTimer = 0;
function rememberView(now = false) {
  if (!currentDoc || !viewer.pdf) return;
  currentDoc.lastPage = viewer.current;
  currentDoc.zoom = Math.round(viewer.zoom * 1000) / 1000;
  clearTimeout(viewTimer);
  const save = () => dbPut('docs', currentDoc).catch(() => {});
  if (now) save(); else viewTimer = setTimeout(save, 1000);
}
addEventListener('pagehide', () => { rememberView(true); ink.flushNow(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { rememberView(true); ink.flushNow(); } });

// ---------- 열기 ----------
$('fileInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) openFile(file);
});

async function openFile(file) {
  const kind = detectDocKind(file);
  if (kind === 'doc' || kind === 'ppt') { const m = unsupportedMessage(kind); showMessage(m.title, m.text); return; }
  if (kind === 'unknown') return toast('PDF · 한글 · 워드 · PPT 문서만 열 수 있어요');
  loading(true, kind === 'pdf' ? '여는 중…' : '문서를 PDF로 변환 중…');
  openedAt = performance.now(); firstPageMs = 0;
  try {
    const id = await makeDocId(file);
    const old = await dbGet('docs', id);
    let sourceBlob = file, doc;
    if (kind === 'pdf') {
      doc = old || { id, name: file.name, size: file.size, pages: 0, lastPage: 1, zoom: 1, created: Date.now() };
      // 원본은 뒤에서 저장(화면 표시를 기다리게 하지 않음)
      dbGet('files', id).then((has) => has ? null : dbPut('files', file, id)).catch(() => {
        toast('저장 공간이 부족해 원본을 보관하지 못했습니다. 다음에 열 때 파일을 다시 골라 주세요.', 4000);
      });
    } else {
      // 이미 변환해 둔 같은 파일이 있으면 다시 변환하지 않고 보관된 변환본을 씁니다.
      const cached = old && old.converted === kind ? await dbGet('files', id) : null;
      if (cached) {
        sourceBlob = cached; doc = old;
      } else {
        const res = await convertToPdf(file, kind, (text, ratio) => setProgress(text, ratio));
        sourceBlob = res.blob;
        doc = old ? { ...old, name: file.name, size: file.size } : { id, name: file.name, size: file.size, pages: 0, lastPage: 1, zoom: 1, created: Date.now() };
        doc.converted = kind;
        doc.convWarning = res.warning || '';
        doc.convNoticeShown = false;
        dbPut('files', sourceBlob, id).catch(() => {
          toast('저장 공간이 부족해 변환본을 보관하지 못했습니다. 다음에 열 때 다시 변환합니다.', 4000);
        });
      }
    }
    await openBlob(sourceBlob, doc);
    if (doc.converted && !doc.convNoticeShown) {
      toast(doc.convWarning || '기기 내 자동 변환본이에요. 복잡한 표·글꼴은 원본과 다를 수 있어요.', 5200);
      doc.convNoticeShown = true;
      dbPut('docs', doc).catch(() => {});
    }
  } catch (err) {
    showOpenError(err);
  }
}

async function openRecent(id) {
  loading(true);
  openedAt = performance.now(); firstPageMs = 0;
  try {
    const doc = await dbGet('docs', id);
    const blob = await dbGet('files', id);
    if (!doc || !blob) {
      loading(false);
      toast(`원본이 이 기기에 없습니다. "${doc?.name || 'PDF'}" 파일을 골라 주세요. 같은 파일이면 필기가 그대로 붙습니다.`, 5000);
      $('fileInput').click();
      return;
    }
    await openBlob(blob, doc);
  } catch (err) {
    showOpenError(err);
  }
}

async function openBlob(blob, doc) {
  const pdf = await loadPdf(blob, (wrong) => prompt(wrong ? '비밀번호가 틀렸습니다. 다시 입력하세요.' : '이 PDF는 비밀번호가 필요합니다.'));
  doc.pages = pdf.numPages;
  doc.lastOpened = Date.now();
  currentDoc = doc; currentBlob = blob;
  await dbPut('docs', doc);
  showScreen('reader');
  $('docTitle').textContent = doc.name;
  $('panel').hidden = !settings.panelOpen;
  $('zoomLabel').textContent = Math.round((doc.zoom || 1) * 100) + '%';
  await ink.load(doc.id);
  await bookmarks.load(doc.id);
  search.reset(pdf);
  search.converted = !!doc.converted;
  thumbs.setInked(new Set(ink.inkPages()));
  await viewer.open(pdf, { page: doc.lastPage || 1, zoom: doc.zoom || 1 });
  $('pageIndicator').textContent = `${viewer.current} / ${pdf.numPages}`;
  thumbs.build(pdf, viewer.sizes);
  thumbs.setCurrent(viewer.current);
  updateBmBtn();
  if (settings.panelOpen) showTab(settings.panelTab);
  loading(false);
  if (DEBUG) startDebugLoop();
}

function showOpenError(err) {
  loading(false);
  const name = err?.name || '';
  if (name === 'ConvertError' || err?.userMessage) {
    console.warn(err);
    showMessage('문서를 변환하지 못했어요', err.userMessage || '파일을 변환할 수 없어요.');
    return;
  }
  console.error(err);
  if (name === 'PasswordException') toast('비밀번호가 없어 열지 않았습니다');
  else if (name === 'InvalidPDFException') toast('PDF 파일이 손상되었거나 PDF가 아닙니다', 3500);
  else toast('파일을 열지 못했습니다: ' + (err?.message || '알 수 없는 오류'), 4000);
}

async function closeReader() {
  rememberView(true);
  await ink.close();
  viewer.close();
  thumbs.clear();
  search.reset(null);
  currentDoc = null; currentBlob = null; tocBuiltFor = null;
  $('reader').classList.remove('immersive');
  showScreen('home');
  renderRecent();
}

function showScreen(name) {
  $('home').hidden = name !== 'home';
  $('reader').hidden = name !== 'reader';
}

// ---------- 최근 문서 ----------
let coverUrls = [];
async function renderRecent() {
  coverUrls.forEach((u) => URL.revokeObjectURL(u)); coverUrls = [];
  const docs = (await dbAll('docs')).sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0));
  const hasFile = new Set(await dbKeys('files'));
  const list = $('recentList');
  list.replaceChildren();
  $('recentEmpty').hidden = docs.length > 0;
  for (const d of docs) {
    const li = document.createElement('li');
    li.className = 'recent-item';
    const open = document.createElement('button');
    open.type = 'button'; open.className = 'recent-open'; open.title = `${d.name} 열기`;
    const cover = document.createElement('div');
    cover.className = 'recent-cover';
    if (!hasFile.has(d.id)) {
      cover.classList.add('nofile');
      cover.append(document.createTextNode('📄'), Object.assign(document.createElement('span'), { textContent: '원본 없음 · 눌러서 파일 다시 고르기' }));
    } else if (d.cover) {
      const img = new Image(); img.alt = '';
      img.src = URL.createObjectURL(d.cover); coverUrls.push(img.src);
      cover.appendChild(img);
    } else { cover.textContent = '📄'; }
    const meta = document.createElement('div'); meta.className = 'recent-meta';
    const nm = document.createElement('div'); nm.className = 'recent-name'; nm.textContent = d.name;
    const sub = document.createElement('div'); sub.className = 'recent-sub';
    sub.textContent = `p.${d.lastPage || 1}/${d.pages || '?'} · ${fmtDate(d.lastOpened)} · ${fmtSize(d.size)}${d.converted ? ` · 변환본(${d.converted})` : ''}`;
    meta.append(nm, sub);
    open.append(cover, meta);
    open.addEventListener('click', () => openRecent(d.id));
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'btn recent-del'; del.textContent = '✕';
    del.title = '이 문서와 필기를 기기에서 삭제';
    del.addEventListener('click', async () => {
      if (!confirm(`"${d.name}"을(를) 삭제할까요?\n원본과 필기, 북마크가 모두 지워집니다.`)) return;
      await deleteDocument(d.id);
      renderRecent();
    });
    li.append(open, del);
    list.appendChild(li);
  }
}
const fmtDate = (t) => (t ? new Date(t).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }) : '');
const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');

// ---------- 키보드 단축키(PC) ----------
document.addEventListener('keydown', (e) => {
  if ($('reader').hidden || e.target.matches('input,textarea') || !$('memoDlg').hidden) return;
  const k = e.key.toLowerCase();
  const toolKeys = { v: 'hand', p: 'pen', h: 'hl', e: 'eraser', l: 'lasso', t: 'text' };
  if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); ink.undo(); return; }
  if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); ink.redo(); return; }
  if (!e.ctrlKey && !e.metaKey && !e.altKey && toolKeys[k]) { e.preventDefault(); selectTool(toolKeys[k]); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { if (ink.sel) { e.preventDefault(); ink.deleteSelection(); } return; }
  if (e.key === 'Escape') { ink.clearSelection(); $('opts').hidden = true; return; }
  if ((e.ctrlKey || e.metaKey) && k === 'f') { e.preventDefault(); openSearch(); return; }
  if (k === 'b' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); $('bmBtn').click(); return; }
  if (k === 'g') { e.preventDefault(); jump.open(); }
  else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) { e.preventDefault(); viewer.setZoom(viewer.zoom * 1.2); }
  else if ((e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); viewer.setZoom(viewer.zoom / 1.2); }
  else if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); viewer.setZoom(1); }
  else if (e.key === 'PageDown') { e.preventDefault(); viewer.goTo(viewer.current + 1); }
  else if (e.key === 'PageUp') { e.preventDefault(); viewer.goTo(viewer.current - 1); }
  else if (e.key === 'Home' && e.ctrlKey) { viewer.goTo(1); }
  else if (e.key === 'End' && e.ctrlKey) { viewer.goTo(viewer.sizes.length); }
});

// ---------- 성능 확인 모드(주소 끝에 #debug) ----------
function showDebug() {
  const mem = performance.memory ? ` · JS메모리 ${(performance.memory.usedJSHeapSize / 1048576).toFixed(0)}MB` : '';
  $('debug').hidden = false;
  $('debug').textContent = `첫 페이지 ${(firstPageMs / 1000).toFixed(2)}초\n살아있는 캔버스 ${viewer.liveCanvasCount()}장${mem}`;
}
let dbgTimer = 0;
function startDebugLoop() { clearInterval(dbgTimer); dbgTimer = setInterval(showDebug, 500); }

// ---------- 도구 독 · 옵션 ----------
const dock = $('dock'), opts = $('opts');
function selectTool(t) {
  if (t === 'eraser' && settings.tool === 'eraser') {
    settings.eraserMode = settings.eraserMode === 'part' ? 'stroke' : 'part';
    saveSettings();
    toast(settings.eraserMode === 'part' ? '지우개: 부분 지우기' : '지우개: 선 단위 지우기');
  }
  ink.setTool(t);
  renderDock();
  if (!opts.hidden) renderOpts();
}
function renderDock() {
  dock.querySelectorAll('.tool[data-tool]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === settings.tool);
    if (b.dataset.tool === 'eraser') b.classList.toggle('part', settings.eraserMode === 'part');
  });
  const hl = settings.tool === 'hl';
  $('optSwatch').style.background = hl ? settings.hlColor : settings.penColor;
  dock.classList.toggle('right', settings.dockSide === 'right');
  opts.classList.toggle('right', settings.dockSide === 'right');
}
function renderOpts() {
  const hl = settings.tool === 'hl';
  const showInk = settings.tool === 'pen' || hl || settings.tool === 'hand' || settings.tool === 'text';
  const colorRow = $('colorRow'), sizeRow = $('sizeRow');
  colorRow.replaceChildren(); sizeRow.replaceChildren();
  colorRow.hidden = sizeRow.hidden = !showInk || settings.tool === 'text';
  if (showInk) {
    const colors = hl ? HL_COLORS : PEN_COLORS, cur = hl ? settings.hlColor : settings.penColor;
    const names = hl ? ['노랑', '초록', '분홍', '파랑', '주황', '보라'] : ['검정', '파랑', '빨강', '초록', '주황', '보라'];
    colors.forEach((c, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'color' + (c === cur ? ' active' : '');
      b.style.background = c; b.title = (hl ? '형광펜 ' : '펜 ') + names[i];
      b.addEventListener('click', () => { if (hl) settings.hlColor = c; else settings.penColor = c; saveSettings(); renderOpts(); renderDock(); });
      colorRow.appendChild(b);
    });
    const sizes = hl ? HL_SIZES : PEN_SIZES, curS = hl ? settings.hlSize : settings.penSize;
    ['가늘게', '보통', '굵게'].forEach((name, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'size' + (i === curS ? ' active' : ''); b.title = name;
      const dot = document.createElement('span');
      const d = Math.min(24, 4 + i * 6); dot.style.width = dot.style.height = d + 'px';
      b.appendChild(dot);
      b.addEventListener('click', () => { if (hl) settings.hlSize = i; else settings.penSize = i; saveSettings(); renderOpts(); });
      sizeRow.appendChild(b);
    });
  }
  $('eraserRow').hidden = settings.tool !== 'eraser';
  $('eraserRow').querySelectorAll('.chip').forEach((b) => b.classList.toggle('active', b.dataset.eraser === settings.eraserMode));
  opts.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('active', b.dataset.side === settings.dockSide));
  $('penOnly').checked = !!settings.penOnly;
}
dock.querySelectorAll('.tool[data-tool]').forEach((b) => b.addEventListener('click', () => selectTool(b.dataset.tool)));
$('optBtn').addEventListener('click', () => { opts.hidden = !opts.hidden; if (!opts.hidden) renderOpts(); });
$('eraserRow').querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => { settings.eraserMode = b.dataset.eraser; saveSettings(); renderOpts(); renderDock(); }));
opts.querySelectorAll('[data-side]').forEach((b) => b.addEventListener('click', () => { settings.dockSide = b.dataset.side; saveSettings(); renderOpts(); renderDock(); }));
$('penOnly').addEventListener('change', (e) => {
  settings.penOnly = e.target.checked; saveSettings(); ink.applyTouchAction();
  toast(settings.penOnly ? '펜으로만 필기: 손가락은 스크롤·확대만 합니다' : '손가락으로도 필기할 수 있습니다');
});
$('scroller').addEventListener('pointerdown', () => { if (!opts.hidden) opts.hidden = true; });
$('undoBtn').addEventListener('click', () => ink.undo());
$('redoBtn').addEventListener('click', () => ink.redo());
renderDock();

// ---------- 메모 창 ----------
function openMemoDialog(text) {
  return new Promise((resolve) => {
    const dlg = $('memoDlg'), ta = $('memoText');
    ta.value = text || '';
    $('memoDel').hidden = !text;
    dlg.hidden = false;
    setTimeout(() => ta.focus(), 30);
    const done = (res) => {
      dlg.hidden = true;
      $('memoOk').onclick = $('memoCancel').onclick = $('memoDel').onclick = ta.onkeydown = null;
      resolve(res);
    };
    $('memoOk').onclick = () => done({ text: ta.value });
    $('memoCancel').onclick = () => done(null);
    $('memoDel').onclick = () => done({ remove: true, text: '' });
    ta.onkeydown = (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) done({ text: ta.value });
      else if (e.key === 'Escape') done(null);
    };
  });
}

// ---------- 백업 ----------
$('backupBtn').addEventListener('click', async () => {
  try {
    await ink.flushNow();
    const r = await exportBackup();
    toast(`백업 파일을 내려받았습니다 (문서 ${r.docs}개 · 필기 페이지 ${r.pages}쪽 · 북마크 ${r.bookmarks}개)`, 4000);
  } catch (e) { toast('백업에 실패했습니다: ' + (e?.message || ''), 4000); }
});
$('restoreInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (!confirm('백업을 가져올까요?\n같은 문서·페이지의 필기는 백업 내용으로 바뀝니다.')) return;
  try {
    const r = await importBackup(file);
    Object.assign(settings, loadLocal('settings', {}));
    applyTheme(); renderDock();
    await renderRecent();
    toast(`가져왔습니다 (문서 ${r.docs}개 · 필기 페이지 ${r.pages}쪽). 원본이 없는 문서는 눌러서 PDF를 다시 골라 주세요.`, 5000);
  } catch (err) { toast(err?.message || '백업 파일을 읽을 수 없습니다', 4000); }
});

// ---------- 앱 설치 배너 ----------
let deferredPrompt = null;
const bar = $('installBar');
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const installHidden = () => { try { return localStorage.getItem(APP_ID + ':hideInstall') === '1'; } catch (e) { return false; } };
function showInstallBar() { bar.hidden = isStandalone() || installHidden() || !/^https?:$/.test(location.protocol); }
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; showInstallBar(); });
addEventListener('appinstalled', () => { deferredPrompt = null; bar.hidden = true; toast('설치했습니다. 홈 화면의 아이콘으로 여세요.'); });
$('installBtn').addEventListener('click', async () => {
  if (deferredPrompt) { deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; showInstallBar(); return; }
  alert(isIOS()
    ? '사파리 아래 공유 버튼 → "홈 화면에 추가"를 눌러 주세요.'
    : '크롬 오른쪽 위 ⋮ → "앱 설치" 또는 "홈 화면에 추가" → "설치"를 눌러 주세요.\n(바로가기가 아니라 설치를 고르세요. 크롬 주소창에서 직접 연 경우에만 설치할 수 있어요.)');
});
$('installClose').addEventListener('click', () => { try { localStorage.setItem(APP_ID + ':hideInstall', '1'); } catch (e) {} bar.hidden = true; });
showInstallBar();

// ---------- 오프라인(서비스워커) ----------
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}

renderRecent();
window.__pdfnote = { viewer, thumbs, ink, search, bookmarks };   // 시험용
