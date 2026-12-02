/* ------------------------------------------------------------------
   closet \u00b7 lib/store.js
   IndexedDB, wrapped thinly. A cache of the archive plus an outbox \u2014
   GitHub is the source of truth.

     entries   the local copy of the archive, keyed by id; `__dirty`
               marks one that has not reached GitHub yet
     blobs     files waiting to be committed, stored as Blobs
     inbox     share-target payloads the service worker caught
     meta      sync timestamps and cached repo facts

   Loaded as a classic script by the capture surface, the canvas and
   the service worker alike.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var DB_NAME = 'closet';
  var DB_VERSION = 1;
  var dbPromise = null;
  var persistence = null;
  var persistenceRequest = null;

  /* A permission prompt can outlive a save. Callers launch it separately. */
  function persist(retry) {
    if (persistenceRequest && (!retry || persistence === null || persistence)) return persistenceRequest;
    var storage = global.navigator && global.navigator.storage;
    persistenceRequest = Promise.resolve().then(function () {
      return !!storage && typeof storage.persist === 'function' && storage.persist();
    }).then(function (granted) {
      persistence = !!granted;
      return persistence;
    }, function () {
      persistence = false;
      return persistence;
    });
    return persistenceRequest;
  }

  function checkPersistence() {
    var storage = global.navigator && global.navigator.storage;
    if (persistenceRequest) return persistenceRequest;
    return Promise.resolve().then(function () {
      return !!storage && typeof storage.persisted === 'function' && storage.persisted();
    }).then(function (granted) {
      if (!persistenceRequest) persistence = !!granted;
      return persistence;
    }, function () { return persistence; });
  }

  function persistent() { return persistence; }

  /* A push holds a snapshot while it talks to GitHub. Mark each local write
     so its acknowledgement cannot clear an edit made after that snapshot. */
  function versioned(row) {
    return Object.assign({}, row, { __revision: Date.now().toString(36) + Math.random().toString(36).slice(2) });
  }

  function putEntry(store, entry) {
    return store.put(entry.__dirty ? versioned(entry) : entry);
  }

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = function (ev) {
        var db = req.result;

        if (!db.objectStoreNames.contains('entries')) {
          var entries = db.createObjectStore('entries', { keyPath: 'id' });
          entries.createIndex('updated', 'updated');
          entries.createIndex('created', 'created');
          entries.createIndex('kind', 'derived.kind');
          entries.createIndex('dirty', '__dirty');
        }
        if (!db.objectStoreNames.contains('blobs')) {
          db.createObjectStore('blobs', { keyPath: 'path' });
        }
        if (!db.objectStoreNames.contains('inbox')) {
          db.createObjectStore('inbox', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'k' });
        }
        void ev;
      };

      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
      req.onblocked = function () {
        reject(new Error('closet: the database is open in another tab'));
      };
    });
    return dbPromise;
  }

  /* One transaction, one promise. `fn` gets the store and may return
     a request whose result becomes the resolution value. */
  function tx(storeName, mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(storeName, mode);
        var store = t.objectStore(storeName);
        var out;
        try { out = fn(store, t); } catch (e) { reject(e); return; }

        t.oncomplete = function () {
          resolve(out && typeof out.result !== 'undefined' ? out.result : out);
        };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error || new Error('transaction aborted')); };
      });
    });
  }

  function req(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
    });
  }

  /* ---------------- entries ---------------- */

  var entries = {
    put: function (entry) {
      return tx('entries', 'readwrite', function (s) { return putEntry(s, entry); })
        .then(function () { return entry; });
    },

    /* Write many without one transaction per row. */
    bulkPut: function (list) {
      return tx('entries', 'readwrite', function (s) {
        list.forEach(function (e) { putEntry(s, e); });
      }).then(function () { return list.length; });
    },

    get: function (id) {
      return open().then(function (db) {
        return req(db.transaction('entries').objectStore('entries').get(id));
      });
    },

    all: function () {
      return open().then(function (db) {
        return req(db.transaction('entries').objectStore('entries').getAll());
      });
    },

    count: function () {
      return open().then(function (db) {
        return req(db.transaction('entries').objectStore('entries').count());
      });
    },

    remove: function (id) {
      return tx('entries', 'readwrite', function (s) { return s.delete(id); });
    },

    clear: function () {
      return tx('entries', 'readwrite', function (s) { return s.clear(); });
    },

    /* Recheck dirty flags inside the write transaction, since a save may
       have landed while the remote archive was being downloaded. */
    mergeRemote: function (remote) {
      var updated = 0;
      var removed = 0;
      return tx('entries', 'readwrite', function (s) {
        var read = s.getAll();
        read.onsuccess = function () {
          var dirty = new Set();
          read.result.forEach(function (entry) {
            if (entry.__dirty) dirty.add(entry.id);
            else if (!remote.has(entry.id)) { s.delete(entry.id); removed++; }
          });
          remote.forEach(function (entry) {
            if (!dirty.has(entry.id)) { s.put(entry); updated++; }
          });
        };
      }).then(function () { return { updated: updated, removed: removed }; });
    },

    /* Everything not yet pushed. `__dirty` is a local-only flag; the
       sync layer strips it before anything reaches GitHub. */
    dirty: function () {
      return entries.all().then(function (list) {
        return list.filter(function (e) { return e.__dirty; });
      });
    }
  };

  /* ---------------- staged files ---------------- */

  var blobs = {
    put: function (record) {
      return tx('blobs', 'readwrite', function (s) { return s.put(versioned(record)); })
        .then(function () { return record; });
    },
    get: function (path) {
      return open().then(function (db) {
        return req(db.transaction('blobs').objectStore('blobs').get(path));
      });
    },
    all: function () {
      return open().then(function (db) {
        return req(db.transaction('blobs').objectStore('blobs').getAll());
      });
    },
    paths: function () {
      return open().then(function (db) {
        return req(db.transaction('blobs').objectStore('blobs').getAllKeys());
      });
    },
    remove: function (path) {
      return tx('blobs', 'readwrite', function (s) { return s.delete(path); });
    },
    clear: function () {
      return tx('blobs', 'readwrite', function (s) { return s.clear(); });
    }
  };

  /* ---------------- the share-target inbox ----------------
     The service worker cannot open a window, so a POST from the
     system share sheet lands here and the capture page picks it up
     by key on the redirect that follows. */

  var inbox = {
    put: function (record) {
      return tx('inbox', 'readwrite', function (s) { return s.put(record); })
        .then(function () { return record; });
    },
    /* Read once and delete \u2014 a share should never be imported twice. */
    take: function (key) {
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var t = db.transaction('inbox', 'readwrite');
          var s = t.objectStore('inbox');
          var get = s.get(key);
          get.onsuccess = function () {
            var value = get.result;
            if (value) s.delete(key);
            t.oncomplete = function () { resolve(value || null); };
          };
          get.onerror = function () { reject(get.error); };
          t.onerror = function () { reject(t.error); };
        });
      });
    },
    all: function () {
      return open().then(function (db) {
        return req(db.transaction('inbox').objectStore('inbox').getAll());
      });
    }
  };

  /* ---------------- meta ---------------- */

  var meta = {
    get: function (k, fallback) {
      return open().then(function (db) {
        return req(db.transaction('meta').objectStore('meta').get(k));
      }).then(function (row) {
        return row && 'v' in row ? row.v : fallback;
      });
    },
    set: function (k, v) {
      return tx('meta', 'readwrite', function (s) { return s.put({ k: k, v: v }); })
        .then(function () { return v; });
    },
    update: function (k, change) {
      return tx('meta', 'readwrite', function (s) {
        var read = s.get(k);
        read.onsuccess = function () { s.put({ k: k, v: change(read.result && read.result.v) }); };
      });
    },
    remove: function (k) {
      return tx('meta', 'readwrite', function (s) { return s.delete(k); });
    }
  };

  /* ---------------- whole-vault helpers ---------------- */

  function outboxTransaction(write) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(['entries', 'blobs'], 'readwrite');
        var result = write(t.objectStore('entries'), t.objectStore('blobs'));
        t.oncomplete = function () { resolve(result && result()); };
        t.onabort = function () { reject(t.error || new Error('transaction aborted')); };
      });
    });
  }

  function capture(prepare) {
    return outboxTransaction(function (entryStore, blobStore) {
      var saved;
      var read = entryStore.getAll();
      read.onsuccess = function () {
        saved = prepare(read.result);
        saved.entries.forEach(function (entry) { putEntry(entryStore, entry); });
        saved.blobs.forEach(function (blob) { blobStore.put(versioned(blob)); });
      };
      return function () { return saved.entries; };
    });
  }

  function sameWrite(row, snapshot) {
    return row && row.__revision === snapshot.__revision;
  }

  function finishPush(sentEntries, sentBlobs) {
    return outboxTransaction(function (entryStore, blobStore) {
      sentEntries.forEach(function (entry) {
        var read = entryStore.get(entry.id);
        read.onsuccess = function () {
          var current = read.result;
          if (!sameWrite(current, entry) || !current.__dirty) return;
          if (current.__deleted) entryStore.delete(current.id);
          else {
            delete current.__dirty;
            delete current.__revision;
            entryStore.put(current);
          }
        };
      });
      sentBlobs.forEach(function (blob) {
        var read = blobStore.get(blob.path);
        read.onsuccess = function () {
          if (sameWrite(read.result, blob)) blobStore.delete(blob.path);
        };
      });
    });
  }

  /* Keep the conflict copy and retire the old write in one transaction. */
  function keepNoteConflict(baseBlob, baseEntry, copyBlob, copyEntry, original) {
    return outboxTransaction(function (entryStore, blobStore) {
      var kept = false;
      var blob = blobStore.get(baseBlob.path);
      var entry = baseEntry && entryStore.get(baseEntry.id);
      function check() {
        if (kept || blob.readyState !== 'done' || (entry && entry.readyState !== 'done')) return;
        if (!sameWrite(blob.result, baseBlob) ||
            (entry && (!sameWrite(entry.result, baseEntry) || !entry.result.__dirty))) return;
        blobStore.put(versioned(copyBlob));
        blobStore.delete(baseBlob.path);
        putEntry(entryStore, copyEntry);
        if (original) putEntry(entryStore, original);
        kept = true;
      }
      blob.onsuccess = check;
      if (entry) entry.onsuccess = check;
      return function () { return kept; };
    });
  }

  /* Strip the local-only bookkeeping before anything is written out. */
  function clean(entry) {
    var copy = {};
    Object.keys(entry).forEach(function (k) {
      if (k.indexOf('__') === 0) return;
      copy[k] = entry[k];
    });
    return copy;
  }

  function wipe() {
    return Promise.all([
      entries.clear(), blobs.clear(), meta.remove('pulledHeads'), meta.remove('canvasPulledHeads'), meta.remove('pullCheckedAt')
    ]);
  }

  var api = {
    open: open,
    persist: persist,
    checkPersistence: checkPersistence,
    persistent: persistent,
    capture: capture,
    finishPush: finishPush,
    keepNoteConflict: keepNoteConflict,
    entries: entries,
    blobs: blobs,
    inbox: inbox,
    meta: meta,
    clean: clean,
    wipe: wipe,
    DB_NAME: DB_NAME
  };

  global.ClosetStore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
