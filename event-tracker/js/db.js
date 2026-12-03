/* IndexedDB 저장소 — 이벤트와 압축된 캡처 사진(Blob)을 함께 보관한다. */
(function (global) {
  'use strict';

  var DB_NAME = 'event-tracker-db';
  var DB_VERSION = 1;
  var STORE = 'events';
  var _db = null;

  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise(function (resolve, reject) {
      if (!('indexedDB' in global)) {
        reject(new Error('이 브라우저는 IndexedDB를 지원하지 않습니다.'));
        return;
      }
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (e) {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          var store = db.createObjectStore(STORE, { keyPath: 'id' });
          store.createIndex('announceDate', 'announceDate', { unique: false });
          store.createIndex('status', 'status', { unique: false });
        }
      };
      req.onsuccess = function () {
        _db = req.result;
        _db.onversionchange = function () { try { _db.close(); } catch (err) {} _db = null; };
        resolve(_db);
      };
      req.onerror = function () { reject(req.error || new Error('저장소를 열지 못했습니다.')); };
      req.onblocked = function () { reject(new Error('다른 탭에서 앱을 쓰고 있어요. 그 탭을 닫고 다시 시도해 주세요.')); };
    });
  }

  function tx(mode) {
    return open().then(function (db) {
      return db.transaction(STORE, mode).objectStore(STORE);
    });
  }

  function wrap(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
    });
  }

  var DB = {
    all: function () {
      return tx('readonly').then(function (store) { return wrap(store.getAll()); });
    },
    get: function (id) {
      return tx('readonly').then(function (store) { return wrap(store.get(id)); });
    },
    put: function (event) {
      return tx('readwrite').then(function (store) {
        return wrap(store.put(event)).then(function () { return event; });
      });
    },
    bulkPut: function (events) {
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var t = db.transaction(STORE, 'readwrite');
          var store = t.objectStore(STORE);
          events.forEach(function (ev) { store.put(ev); });
          t.oncomplete = function () { resolve(events.length); };
          t.onerror = function () { reject(t.error); };
          t.onabort = function () { reject(t.error || new Error('저장이 취소되었습니다.')); };
        });
      });
    },
    remove: function (id) {
      return tx('readwrite').then(function (store) {
        return wrap(store.delete(id));
      });
    },
    clear: function () {
      return tx('readwrite').then(function (store) { return wrap(store.clear()); });
    },
    count: function () {
      return tx('readonly').then(function (store) { return wrap(store.count()); });
    }
  };

  global.EventDB = DB;
})(window);
