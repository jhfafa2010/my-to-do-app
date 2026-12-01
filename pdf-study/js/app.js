/* 앱 시작점: 화면 연결, PWA 설치, 서비스 워커 */

import { initUi, toast } from './ui.js';
import { initLibrary, refresh } from './library.js';
import { initReader, openDoc, closeDoc, isOpen, debugState } from './reader.js';
import * as db from './db.js';

const APP_VERSION = '1.0.0';
document.documentElement.dataset.appVersion = APP_VERSION;

/* 진단용: 콘솔 오류를 모아 둔다(개발 확인용, 외부로 전송하지 않음) */
window.__pdfStudyErrors = [];
window.addEventListener('error', (e) => {
  window.__pdfStudyErrors.push(String(e.message || e.error || 'error'));
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  window.__pdfStudyErrors.push(String(r?.message || r || 'rejection'));
});

const installBtn = document.getElementById('installBtn');
let deferredPrompt = null;

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
}

function showInstallButton() {
  if (installBtn && !isStandalone()) installBtn.hidden = false;
}

async function promptInstall() {
  if (isStandalone()) {
    toast('이미 앱으로 설치되어 있습니다.');
    return;
  }
  if (!deferredPrompt) {
    toast('크롬 오른쪽 위 ⋮ 메뉴 → "앱 설치" 또는 "홈 화면에 추가"를 선택해 주세요.', 4200);
    return;
  }
  deferredPrompt.prompt();
  try {
    const choice = await deferredPrompt.userChoice;
    if (choice?.outcome === 'accepted') toast('앱을 설치했습니다.');
  } catch { /* 무시 */ }
  deferredPrompt = null;
  installBtn.hidden = true;
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  showInstallButton();
});
window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  if (installBtn) installBtn.hidden = true;
  toast('홈 화면에 추가했습니다.');
});
document.addEventListener('app:install-hint', promptInstall);

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (!/^https?:/.test(location.protocol)) return;
  try {
    const swUrl = new URL('../sw.js', import.meta.url);
    const reg = await navigator.serviceWorker.register(swUrl, { scope: new URL('../', import.meta.url).pathname });
    reg.addEventListener('updatefound', () => { /* 다음 실행 때 새 버전 사용 */ });
  } catch (err) {
    console.warn('서비스 워커 등록 실패', err);
  }
}

async function boot() {
  initUi();
  initReader({ onExit: () => refresh() });
  initLibrary({
    onOpen: async (id) => {
      await openDoc(id);
      if (isOpen()) history.pushState({ view: 'reader' }, '');
    },
  });

  installBtn.addEventListener('click', promptInstall);
  if (isStandalone()) installBtn.hidden = true;
  else showInstallButton();

  try {
    await db.openDB();
    db.requestPersistence();
  } catch (err) {
    console.error(err);
    toast('이 브라우저에서는 저장소를 쓸 수 없습니다. 크롬에서 열어 주세요.', 4000);
  }

  registerServiceWorker();

  /* 앱으로 열린 상태에서 뒤로 가기: 뷰어 → 목록 */
  history.replaceState({ view: 'library' }, '');
  window.addEventListener('popstate', () => {
    if (!document.getElementById('readerView').hidden) {
      closeDoc().finally(() => {
        document.getElementById('readerView').hidden = true;
        document.getElementById('libraryView').hidden = false;
        refresh();
      });
    }
  });

  window.PDFStudy = {
    version: APP_VERSION,
    openDoc,
    debugState,
    errors: window.__pdfStudyErrors,
  };
}

boot();
