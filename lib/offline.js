/* ------------------------------------------------------------------
   closet · lib/offline.js
   Archived articles you can read with no connection.

   The text of a saved article (`derived.content`, in the private
   vault) is read in this order:
     1. the outbox: archived by the extension, not pushed yet
     2. the Cache API: read here before
     3. the vault, through the GitHub API, then kept in the cache

   The cache is lib/private-media.js's (`closet-private-v1`), with
   its keys, so the service worker leaves it alone on upgrade and
   sign-out clears text and pictures together. After each sync the
   most recent articles are fetched ahead of time (`warm`), pictures
   included, so the newest saves are readable on the train, and so is
   every article in a space marked *keep offline* (up to 200).
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var WARM = 20;          /* the newest articles kept ready after a sync */
  var have = new Set();   /* content paths readable with no connection */
  var listeners = [];
  var loaded = null;
  var warming = null;

  function repoPath(p) { return String(p || '').replace(/^\//, ''); }
  function Media() { return global.ClosetMedia; }

  function cacheKey(path) {
    var M = Media();
    return M && M.cacheKey ? M.cacheKey(repoPath(path)) : null;
  }

  function changed() {
    listeners.forEach(function (fn) { try { fn(); } catch (e) { /* a listener's problem */ } });
  }

  function mark(path) {
    var p = repoPath(path);
    if (have.has(p)) return;
    have.add(p);
    changed();
  }

  /* ---------------- sources ---------------- */

  function fromOutbox(path) {
    var Store = global.ClosetStore;
    if (!Store) return Promise.resolve(null);
    return Store.blobs.get(repoPath(path)).then(function (r) {
      return r && r.blob ? r.blob.text() : null;
    }).catch(function () { return null; });
  }

  function fromCache(path) {
    var key = cacheKey(path);
    var M = Media();
    if (!key || !global.caches || !M) return Promise.resolve(null);
    return caches.open(M.CACHE).then(function (c) { return c.match(key); })
      .then(function (res) { return res ? res.text() : null; })
      .catch(function () { return null; });
  }

  function keep(path, text) {
    var key = cacheKey(path);
    var M = Media();
    if (!key || !global.caches || !M) return Promise.resolve();
    return caches.open(M.CACHE).then(function (c) {
      return c.put(key, new Response(text, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } }));
    }).catch(function () {});
  }

  function fromVault(path) {
    var V = global.ClosetVault;
    if (!V) return Promise.resolve(null);
    var M = Media();
    if (M && M.lowOnCalls && M.lowOnCalls()) return Promise.reject(new Error('GitHub API allowance low; try again in a while'));
    return V.readPrivate(path).then(function (blob) {
      if (!blob) return null;
      return blob.text().then(function (text) {
        return keep(path, text).then(function () { return text; });
      });
    });
  }

  /* Promise of the article's text; rejects when no copy is reachable. */
  function text(path) {
    return fromOutbox(path).then(function (t) {
      if (t != null) return t;
      return fromCache(path).then(function (hit) {
        if (hit != null) return hit;
        if (global.navigator && navigator.onLine === false) throw new Error('not saved on this device yet');
        return fromVault(path).then(function (got) {
          if (got == null) throw new Error('the archived copy is not in the vault');
          return got;
        });
      });
    }).then(function (t) { mark(path); return t; });
  }

  /* ---------------- what is here ---------------- */

  /* Read once which texts the cache and the outbox hold. */
  function ready() {
    if (loaded) return loaded;
    var M = Media();
    var Store = global.ClosetStore;
    var probe = cacheKey('content/');
    var fromCacheKeys = !global.caches || !M || !probe ? Promise.resolve([])
      : caches.open(M.CACHE).then(function (c) { return c.keys(); }).then(function (reqs) {
        return reqs.map(function (r) { return r.url; }).filter(function (u) { return u.indexOf(probe) === 0; })
          .map(function (u) { return 'content/' + decodeURIComponent(u.slice(probe.length)); });
      }).catch(function () { return []; });
    var fromStaged = !Store ? Promise.resolve([]) : Store.blobs.all().then(function (rows) {
      return rows.map(function (r) { return repoPath(r.path); }).filter(function (p) { return /^content\//.test(p); });
    }).catch(function () { return []; });
    loaded = Promise.all([fromCacheKeys, fromStaged]).then(function (r) {
      var before = have.size;
      r[0].concat(r[1]).forEach(function (p) { have.add(p); });
      if (have.size !== before) changed();
      return have;
    });
    return loaded;
  }

  function has(entry) {
    var d = (entry && entry.derived) || {};
    return !!d.content && have.has(repoPath(d.content));
  }

  /* ---------------- ahead of time ---------------- */

  /* The newest `n` archived articles not yet here, one at a time,
     with their pictures. Stops quietly at the first failure (offline,
     the API allowance low): the next sync picks up where it left. */
  var KEEP = 200;         /* at most this many from spaces kept offline */

  /* keep: entries of spaces marked keep offline, fetched first. */
  function warm(entries, n, keep) {
    if (warming) return warming;
    var V = global.ClosetVault;
    if (!V || !V.signedIn() || !V.config().vault) return Promise.resolve(0);
    var readable = function (e) { return e && !e.__deleted && e.derived && e.derived.content; };
    var newest = (entries || []).filter(readable).sort(function (a, b) {
      return String(b.created || '').localeCompare(String(a.created || ''));
    }).slice(0, n || WARM);
    var seen = new Set();
    var list = (keep || []).filter(readable).slice(0, KEEP).concat(newest).filter(function (e) {
      if (seen.has(e.id)) return false;
      seen.add(e.id);
      return true;
    });

    var got = 0;
    warming = ready().then(function () {
      return list.reduce(function (p, e) {
        return p.then(function (go) {
          if (!go) return false;
          var path = e.derived.content;
          if (have.has(repoPath(path))) return true;
          return text(path).then(function (t) {
            got++;
            return pictures(t);
          }).then(function () { return true; }, function () { return false; });
        });
      }, Promise.resolve(true));
    }).then(function () { warming = null; return got; }, function () { warming = null; return got; });
    return warming;
  }

  /* An article's archived pictures, into the same cache. */
  function pictures(t) {
    var M = Media();
    if (!M) return Promise.resolve();
    var paths = [];
    String(t || '').split('\n').forEach(function (line) {
      var m = line.match(/^!\[[^\]]*\]\((\/?uploads\/.+)\)$/);
      if (m) paths.push(m[1]);
    });
    var stub = { public: false, derived: {} };
    return paths.reduce(function (p, path) {
      return p.then(function () { return M.url(stub, path, 'full').catch(function () { return null; }); });
    }, Promise.resolve());
  }

  function onChange(fn) { listeners.push(fn); }

  /* Sign-out: private-media's clear() empties the cache itself. */
  function forget() {
    have.clear();
    loaded = null;
    changed();
  }

  global.ClosetOffline = { text: text, has: has, ready: ready, warm: warm, onChange: onChange, forget: forget, WARM: WARM };
})(typeof window !== 'undefined' ? window : this);
