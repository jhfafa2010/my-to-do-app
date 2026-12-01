/* IndexedDB 저장소: PDF 원본, 문제집 정보, 페이지별 필기 */

const DB_NAME = 'pdf-study-db';
const DB_VERSION = 1;

let dbPromise = null;

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('트랜잭션이 취소되었습니다.'));
  });
}

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('pages')) {
        const pages = db.createObjectStore('pages', { keyPath: ['docId', 'page'] });
        pages.createIndex('byDoc', 'docId');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('저장소가 다른 창에서 사용 중입니다.'));
  });
  return dbPromise;
}

/* ---------- 문제집 ---------- */

export async function listDocs() {
  const db = await openDB();
  const all = await req(db.transaction('docs', 'readonly').objectStore('docs').getAll());
  return all.sort((a, b) => (b.updatedAt || b.addedAt || 0) - (a.updatedAt || a.addedAt || 0));
}

export async function getDoc(id) {
  const db = await openDB();
  return req(db.transaction('docs', 'readonly').objectStore('docs').get(id));
}

export async function addDoc(doc, buffer) {
  const db = await openDB();
  const tx = db.transaction(['docs', 'files'], 'readwrite');
  tx.objectStore('docs').put(doc);
  tx.objectStore('files').put({ id: doc.id, data: buffer });
  await txDone(tx);
  return doc.id;
}

export async function updateDoc(id, patch) {
  const db = await openDB();
  const tx = db.transaction('docs', 'readwrite');
  const store = tx.objectStore('docs');
  const doc = await req(store.get(id));
  if (!doc) { await txDone(tx); return null; }
  const next = { ...doc, ...patch, id, updatedAt: Date.now() };
  store.put(next);
  await txDone(tx);
  return next;
}

export async function touchDoc(id) {
  const db = await openDB();
  const tx = db.transaction('docs', 'readwrite');
  const store = tx.objectStore('docs');
  const doc = await req(store.get(id));
  if (!doc) { await txDone(tx); return null; }
  doc.updatedAt = Date.now();
  store.put(doc);
  await txDone(tx);
  return doc;
}

export async function deleteDoc(id) {
  const db = await openDB();
  const tx = db.transaction(['docs', 'files', 'pages'], 'readwrite');
  tx.objectStore('docs').delete(id);
  tx.objectStore('files').delete(id);
  const idx = tx.objectStore('pages').index('byDoc');
  const keys = await req(idx.getAllKeys(IDBKeyRange.only(id)));
  for (const key of keys) tx.objectStore('pages').delete(key);
  await txDone(tx);
}

export async function getFile(id) {
  const db = await openDB();
  return req(db.transaction('files', 'readonly').objectStore('files').get(id));
}

/* ---------- 페이지 필기 ---------- */

export async function getPage(docId, page) {
  const db = await openDB();
  return req(db.transaction('pages', 'readonly').objectStore('pages').get([docId, page]));
}

export async function putPage(docId, page, strokes) {
  const db = await openDB();
  const tx = db.transaction('pages', 'readwrite');
  const store = tx.objectStore('pages');
  if (!strokes || !strokes.length) {
    store.delete([docId, page]);
  } else {
    store.put({ docId, page, strokes, updatedAt: Date.now() });
  }
  await txDone(tx);
}

export async function allPages(docId) {
  const db = await openDB();
  const idx = db.transaction('pages', 'readonly').objectStore('pages').index('byDoc');
  const rows = await req(idx.getAll(IDBKeyRange.only(docId)));
  const map = new Map();
  for (const row of rows) if (row.strokes && row.strokes.length) map.set(row.page, row.strokes);
  return map;
}

/* ---------- 기타 ---------- */

export async function getMeta(k, fallback = null) {
  try {
    const db = await openDB();
    const row = await req(db.transaction('meta', 'readonly').objectStore('meta').get(k));
    return row ? row.v : fallback;
  } catch { return fallback; }
}

export async function setMeta(k, v) {
  try {
    const db = await openDB();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ k, v });
    await txDone(tx);
  } catch { /* 무시 */ }
}

export async function usage() {
  try {
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      return { used: est.usage || 0, quota: est.quota || 0 };
    }
  } catch { /* 무시 */ }
  return null;
}

export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch { /* 무시 */ }
  return false;
}
