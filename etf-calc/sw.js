/* ETF 적립 계산기 — 서비스 워커
   앱 화면은 캐시에서 바로 열고, prices.json·fear-greed.json 은 네트워크 우선으로 받아
   최신 종가·지수를 보여 주며, 오프라인이면 마지막으로 받은 값을 쓴다.
   ※ 코드를 수정하면 CACHE_VERSION 을 v3, v4 … 로 올려 주세요. */

const CACHE_VERSION = "v2";
const CACHE_NAME = "etf-calc-" + CACHE_VERSION;

// 앱 셸: 오프라인에서도 바로 열리도록 미리 받아 둔다
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png"
];

// 매일 바뀌는 데이터: 네트워크 우선, 실패하면 캐시
const DATA_FILES = ["./prices.json", "./fear-greed.json", "./ohlcv.json", "./macro.json"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        APP_SHELL.concat(DATA_FILES).map((url) =>
          cache.add(url).catch(() => {})
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith("etf-calc-") && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

function isDataRequest(url) {
  return DATA_FILES.some((p) => url.pathname.endsWith(p.replace("./", "/")));
}

function networkFirst(req, fallbackUrl) {
  return fetch(req)
    .then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    })
    .catch(() =>
      caches.match(req).then((hit) => hit || (fallbackUrl ? caches.match(fallbackUrl) : undefined))
    );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 화면 이동은 네트워크 우선(새 버전 반영), 오프라인이면 캐시된 index.html
  if (req.mode === "navigate") {
    event.respondWith(networkFirst(req, "./index.html"));
    return;
  }

  // 종가·공포탐욕 데이터는 네트워크 우선
  if (isDataRequest(url)) {
    event.respondWith(networkFirst(req));
    return;
  }

  // 나머지 파일은 캐시 우선 + 뒤에서 갱신
  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) {
        fetch(req)
          .then((res) => {
            if (res && res.ok) {
              caches.open(CACHE_NAME).then((c) => c.put(req, res.clone())).catch(() => {});
            }
          })
          .catch(() => {});
        return hit;
      }
      return fetch(req)
        .then((res) => {
          if (res && res.ok) {
            caches.open(CACHE_NAME).then((c) => c.put(req, res.clone())).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match("./index.html"));
    })
  );
});
