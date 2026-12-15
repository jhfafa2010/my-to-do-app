// IndexedDB 접근 (앱 ID: pdfnote)
// stores: docs(문서 정보) · files(PDF 원본 Blob) · pages(페이지별 필기) · bookmarks(북마크)

export const APP_ID = 'pdfnote';
const DB_NAME = APP_ID;
const DB_VERSION = 1;
let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
      if (!d.objectStoreNames.contains('pages')) {
        d.createObjectStore('pages', { keyPath: ['docId', 'page'] }).createIndex('byDoc', 'docId');
      }
      if (!d.objectStoreNames.contains('bookmarks')) {
        d.createObjectStore('bookmarks', { keyPath: ['docId', 'page'] }).createIndex('byDoc', 'docId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function run(store, mode, fn) {
  return openDB().then((d) => new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    let out;
    Promise.resolve(fn(tx.objectStore(store))).then((r) => { out = r; });
    tx.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('저장이 취소되었습니다'));
  }));
}

export const dbGet = (store, key) => run(store, 'readonly', (s) => s.get(key));
export const dbPut = (store, value, key) => run(store, 'readwrite', (s) => (key === undefined ? s.put(value) : s.put(value, key)));
export const dbDel = (store, key) => run(store, 'readwrite', (s) => s.delete(key));
export const dbAll = (store) => run(store, 'readonly', (s) => s.getAll());
export const dbAllByDoc = (store, docId) => run(store, 'readonly', (s) => s.index('byDoc').getAll(docId));

export function dbDelByDoc(store, docId) {
  return run(store, 'readwrite', (s) => {
    const req = s.index('byDoc').openKeyCursor(IDBKeyRange.only(docId));
    req.onsuccess = () => { const c = req.result; if (c) { s.delete(c.primaryKey); c.continue(); } };
  });
}

// 문서 전체 삭제 (원본·필기·북마크)
export async function deleteDocument(docId) {
  await dbDel('docs', docId);
  await dbDel('files', docId);
  await dbDelByDoc('pages', docId);
  await dbDelByDoc('bookmarks', docId);
}

// 문서 ID: SHA-256(파일명 + 크기 + 앞 1MB) 앞 16자리
export async function makeDocId(file) {
  const head = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer());
  const meta = new TextEncoder().encode(`${file.name}|${file.size}|`);
  const buf = new Uint8Array(meta.length + head.length);
  buf.set(meta, 0); buf.set(head, meta.length);
  if (crypto.subtle) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    return 'd' + [...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // https가 아닌 환경 대비(파일로 열기 등): 간단 해시
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < buf.length; i++) { h1 = Math.imul(h1 ^ buf[i], 16777619); h2 = Math.imul(h2 + buf[i], 2246822519); }
  return 'd' + (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

// 작은 설정은 localStorage (키 접두어 pdfnote:)
const KEY = (name) => `${APP_ID}:${name}`;
export function saveLocal(name, value) {
  try { localStorage.setItem(KEY(name), JSON.stringify(value)); return true; } catch (e) { return false; }
}
export function loadLocal(name, fallback) {
  try { const v = localStorage.getItem(KEY(name)); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
}
export const dbKeys = (store) => run(store, 'readonly', (s) => s.getAllKeys());
