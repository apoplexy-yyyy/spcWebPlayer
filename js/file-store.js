// Remembers dropped files in this browser (IndexedDB), so the playlist comes back on the next visit.
// Nothing leaves the browser. Each page keeps its own list ('spc' / 'psf' / 'mp3'); a file with the same name replaces the old one.
// 'mp3stems' keeps separation results of the Stem Player (one record per song and model, keyed by `name`).
(function () {
  'use strict';

  const DB = 'spcWebPlayer', VERSION = 3, STORES = ['spc', 'psf', 'mp3', 'mp3stems'];
  let dbPromise = null;

  function open() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) { reject(new Error('IndexedDB not available')); return; }
        const req = indexedDB.open(DB, VERSION);
        req.onupgradeneeded = () => {
          for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: 'name' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  }

  function run(store, mode, fn) {
    return open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const os = tx.objectStore(store);
      let result;
      const req = fn(os);
      if (req) req.onsuccess = () => { result = req.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    }));
  }

  // files: [{ name, buffer }]
  function put(store, files) {
    const now = Date.now();
    return run(store, 'readwrite', (os) => {
      files.forEach((f, i) => os.put({ name: f.name, buffer: f.buffer, added: now + i }));
    }).catch(() => {}); // full or unavailable (e.g. private mode): just don't remember
  }

  // Oldest first: [{ name, buffer, added }]
  function getAll(store) {
    return run(store, 'readonly', (os) => os.getAll())
      .then((list) => (list || []).sort((a, b) => a.added - b.added))
      .catch(() => []);
  }

  // One record by its name (undefined if none)
  function get(store, name) {
    return run(store, 'readonly', (os) => os.get(name)).catch(() => undefined);
  }

  // Stores one record ({ name, ... }); resolves true when it was saved
  function putRecord(store, rec) {
    return run(store, 'readwrite', (os) => { os.put(rec); }).then(() => true, () => false);
  }

  function clear(store) {
    return run(store, 'readwrite', (os) => { os.clear(); }).catch(() => {});
  }

  window.FileStore = { put, getAll, clear, get, putRecord };
})();
