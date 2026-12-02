// Tiny IndexedDB wrapper for the field app. Everything a field worker records is saved
// here first, on the phone, so nothing depends on having a signal.
//   kv:      token, user, catalog, last sync time
//   entries: one record per entry (key: client_uuid), with its sync state
//   photos:  compressed photo files and their consent records (key: uuid)
(function (root) {
  var DB_NAME = "srca-field";
  var dbPromise = null;

  function open() {
    if (!dbPromise) {
      dbPromise = new Promise(function (resolve, reject) {
        var req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = function () {
          var db = req.result;
          db.createObjectStore("kv");
          db.createObjectStore("entries", { keyPath: "client_uuid" });
          var photos = db.createObjectStore("photos", { keyPath: "uuid" });
          photos.createIndex("entry_uuid", "entry_uuid");
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
    }
    return dbPromise;
  }

  function run(store, mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, mode);
        var result;
        Promise.resolve(fn(tx.objectStore(store), function (r) { result = r; })).catch(reject);
        tx.oncomplete = function () { resolve(result); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error || new Error("Storage write was cancelled (the phone may be full).")); };
      });
    });
  }
  function req(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }

  root.FieldDB = {
    get: function (store, key) { return run(store, "readonly", function (s, done) { return req(s.get(key)).then(done); }); },
    put: function (store, value, key) { return run(store, "readwrite", function (s) { s.put(value, key); }); },
    del: function (store, key) { return run(store, "readwrite", function (s) { s.delete(key); }); },
    all: function (store) { return run(store, "readonly", function (s, done) { return req(s.getAll()).then(done); }); },
    byEntry: function (entryUuid) {
      return run("photos", "readonly", function (s, done) { return req(s.index("entry_uuid").getAll(entryUuid)).then(done); });
    },
    clear: function () {
      return open().then(function (db) {
        return Promise.all(["kv", "entries", "photos"].map(function (n) {
          return new Promise(function (res, rej) { var tx = db.transaction(n, "readwrite"); tx.objectStore(n).clear(); tx.oncomplete = res; tx.onerror = function () { rej(tx.error); }; });
        }));
      });
    },
  };
})(self);
