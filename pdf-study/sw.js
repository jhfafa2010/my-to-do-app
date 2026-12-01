/* PDF 문제집 — 오프라인 캐시 서비스 워커 */

const VERSION = 'pdf-study-v17';
const CACHE = `${VERSION}-shell`;

const CORE = [
  './',
  './index.html',
  './css/app.css',
  './js/app.js',
  './js/ui.js',
  './js/db.js',
  './js/pdfjs.js',
  './js/ink.js',
  './js/reader.js',
  './js/library.js',
  './js/export.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './vendor/pdf.min.mjs',
  './vendor/pdf.worker.min.mjs',
  './vendor/pdf-lib.min.js',
  './cmaps/Adobe-Korea1-0.bcmap',
  './cmaps/Adobe-Korea1-1.bcmap',
  './cmaps/Adobe-Korea1-2.bcmap',
  './cmaps/Adobe-Korea1-UCS2.bcmap',
  './cmaps/H.bcmap',
  './cmaps/V.bcmap',
  './cmaps/Hankaku.bcmap',
  './cmaps/KSC-EUC-H.bcmap',
  './cmaps/KSC-EUC-V.bcmap',
  './cmaps/KSC-H.bcmap',
  './cmaps/KSC-V.bcmap',
  './cmaps/KSC-Johab-H.bcmap',
  './cmaps/KSC-Johab-V.bcmap',
  './cmaps/KSCms-UHC-H.bcmap',
  './cmaps/KSCms-UHC-HW-H.bcmap',
  './cmaps/KSCms-UHC-HW-V.bcmap',
  './cmaps/KSCms-UHC-V.bcmap',
  './cmaps/KSCpc-EUC-H.bcmap',
  './cmaps/KSCpc-EUC-V.bcmap',
  './cmaps/UniKS-UCS2-H.bcmap',
  './cmaps/UniKS-UCS2-V.bcmap',
  './cmaps/UniKS-UTF8-H.bcmap',
  './cmaps/UniKS-UTF8-V.bcmap',
  './cmaps/UniKS-UTF16-H.bcmap',
  './cmaps/UniKS-UTF16-V.bcmap',
  './cmaps/UniKS-UTF32-H.bcmap',
  './cmaps/UniKS-UTF32-V.bcmap',
  './standard_fonts/FoxitDingbats.pfb',
  './standard_fonts/FoxitFixed.pfb',
  './standard_fonts/FoxitFixedBold.pfb',
  './standard_fonts/FoxitFixedBoldItalic.pfb',
  './standard_fonts/FoxitFixedItalic.pfb',
  './standard_fonts/FoxitSerif.pfb',
  './standard_fonts/FoxitSerifBold.pfb',
  './standard_fonts/FoxitSerifBoldItalic.pfb',
  './standard_fonts/FoxitSerifItalic.pfb',
  './standard_fonts/FoxitSymbol.pfb',
  './standard_fonts/LiberationSans-Bold.ttf',
  './standard_fonts/LiberationSans-BoldItalic.ttf',
  './standard_fonts/LiberationSans-Italic.ttf',
  './standard_fonts/LiberationSans-Regular.ttf',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    /* 일부 파일이 없더라도 설치가 실패하지 않도록 개별 처리 */
    await Promise.all(CORE.map((url) =>
      cache.add(url).catch((err) => console.warn('캐시 실패', url, err))));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('pdf-study-') && k !== CACHE)
      .map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const scopePath = new URL(self.registration.scope).pathname;
  const isAppEntry = url.pathname === scopePath || url.pathname === `${scopePath}index.html`;

  /* 앱 첫 화면: 캐시 우선(빠른 실행) + 백그라운드 갱신 */
  if (request.mode === 'navigate' && isAppEntry) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match('./index.html');
      if (cached) {
        fetch(request).then((res) => { if (res.ok) cache.put('./index.html', res.clone()); }).catch(() => {});
        return cached;
      }
      try { return await fetch(request); }
      catch { return new Response('오프라인 상태입니다.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }); }
    })());
    return;
  }

  /* 그 밖의 페이지 이동은 네트워크 우선, 실패하면 캐시 */
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try { return await fetch(request); }
      catch {
        const cache = await caches.open(CACHE);
        return (await cache.match(request)) ||
          (await cache.match('./index.html')) ||
          new Response('오프라인 상태입니다.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
    })());
    return;
  }

  /* 정적 파일: 캐시 우선 + 백그라운드 갱신 */
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    const network = fetch(request).then((res) => {
      if (res && res.ok) cache.put(request, res.clone());
      return res;
    }).catch(() => null);
    if (cached) return cached;
    const res = await network;
    if (res) return res;
    return new Response('', { status: 504, statusText: 'offline' });
  })());
});
