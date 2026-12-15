/* ------------------------------------------------------------------
   closet · lib/offline.js
   What you can open with no connection: archived articles, and packs
   of things kept for a flight.

   Articles. The text of a saved article (`derived.content`, in the
   private vault) is read in this order:
     1. the outbox: archived by the extension, not pushed yet
     2. the Cache API: read here before
     3. the vault, through the GitHub API, then kept in the cache
   After each sync the 20 newest are fetched ahead of time, pictures
   included (`warm`).

   Packs. A pack is a search, or a fixed set of ids (things chosen,
   the next fifty to triage), kept whole on this device: each entry's
   archived text and the pages it shares, its note, your note on it,
   its pictures at the sizes the wall and the detail view ask for,
   its PDF, and its video when the pack says so. A space marked
   *keep offline* is a pack too. Packs are this device's business:
   they live in IndexedDB (meta `packs`), not in the vault, and what
   each entry holds here is meta `offlineItems`:
     { <id>: { sig, bytes, keys: ['p|<cache key>' | 'm|<url>'], at, miss } }
   `sig` names what the entry needed when it was kept, so an entry CI
   gave a picture since is fetched again.

   Bytes go where the page already looks for them, so nothing renders
   differently offline: private files into lib/private-media.js's
   cache (`closet-private-v1`, cleared on sign-out), the site's own
   uploads into the service worker's (`closet-media-v1`, kept across
   deploys). Fetching is three at a time and stops at the first sign
   of no connection or a low API allowance; the next sync carries on.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var WARM = 20;          /* the newest articles kept ready after a sync */
  var SPACE_MAX = 200;    /* at most this many from a space kept offline */
  var PACK_MAX = 1000;    /* and from any other pack */
  var PARALLEL = 3;
  var MEDIA = 'closet-media-v1';   /* sw.js's cache for /uploads/ */
  var PICTURE_GUESS = 180 * 1024;  /* a picture we have not measured */

  var have = new Set();   /* content paths readable with no connection */
  var listeners = [];
  var loaded = null;
  var warming = null;

  var packs = [];         /* [{ id, name, query | ids, videos, made }] */
  var items = {};         /* entry id → what this device holds for it */
  var packsLoaded = null;
  var canvas = {};        /* match, byId, group, spaces, annotated */
  var job = null;         /* { total, done, error } while fetching */
  var running = null;
  var again = false;

  function repoPath(p) { return String(p || '').replace(/^\//, ''); }
  function Media() { return global.ClosetMedia; }
  function Schema() { return global.ClosetSchema; }
  function Store() { return global.ClosetStore; }
  function offline() { return !!global.navigator && navigator.onLine === false; }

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

  /* ================================================================
     article text
     ================================================================ */

  function fromOutbox(path) {
    var S = Store();
    if (!S) return Promise.resolve(null);
    return S.blobs.get(repoPath(path)).then(function (r) {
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

  function keepText(path, text) {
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
    if (M && M.lowOnCalls && M.lowOnCalls()) {
      var e = new Error('GitHub API allowance low; try again in a while');
      e.rate = true;
      return Promise.reject(e);
    }
    return V.readPrivate(path).then(function (blob) {
      if (!blob) return null;
      return blob.text().then(function (text) {
        return keepText(path, text).then(function () { return text; });
      });
    });
  }

  /* Promise of the article's text; rejects when no copy is reachable. */
  function text(path) {
    return fromOutbox(path).then(function (t) {
      if (t != null) return t;
      return fromCache(path).then(function (hit) {
        if (hit != null) return hit;
        if (offline()) throw new Error('not saved on this device yet');
        return fromVault(path).then(function (got) {
          if (got == null) throw new Error('the archived copy is not in the vault');
          return got;
        });
      });
    }).then(function (t) { mark(path); return t; });
  }

  /* Read once which texts the cache and the outbox hold. */
  function ready() {
    if (loaded) return loaded;
    var M = Media();
    var S = Store();
    var probe = cacheKey('content/');
    var fromCacheKeys = !global.caches || !M || !probe ? Promise.resolve([])
      : caches.open(M.CACHE).then(function (c) { return c.keys(); }).then(function (reqs) {
        return reqs.map(function (r) { return r.url; }).filter(function (u) { return u.indexOf(probe) === 0; })
          .map(function (u) { return 'content/' + decodeURIComponent(u.slice(probe.length)); });
      }).catch(function () { return []; });
    var fromStaged = !S ? Promise.resolve([]) : S.blobs.all().then(function (rows) {
      return rows.map(function (r) { return repoPath(r.path); }).filter(function (p) { return /^content\//.test(p); });
    }).catch(function () { return []; });
    loaded = Promise.all([fromCacheKeys, fromStaged, loadPacks()]).then(function (r) {
      var before = have.size;
      r[0].concat(r[1]).forEach(function (p) { have.add(p); });
      if (have.size !== before) changed();
      return have;
    });
    return loaded;
  }

  /* Its archived article is on this device. */
  function has(entry) {
    var d = (entry && entry.derived) || {};
    return !!d.content && have.has(repoPath(d.content));
  }

  /* An article's archived pictures, into the private cache. */
  function pictures(t) {
    var M = Media();
    if (!M || !M.keep) return Promise.resolve([]);
    var paths = [];
    String(t || '').split('\n').forEach(function (line) {
      var m = line.match(/^!\[[^\]]*\]\((\/?uploads\/.+)\)$/);
      if (m) paths.push(m[1]);
    });
    var stub = { public: false, derived: {} };
    return paths.reduce(function (p, path) {
      return p.then(function (got) {
        return M.keep(stub, path, 'full').then(function (one) { return got.concat(one || []); }, function (err) {
          if (err && err.rate) throw err;
          return got;
        });
      });
    }, Promise.resolve([]));
  }

  /* ================================================================
     what an entry needs
     ================================================================ */

  function isUpload(p) { return /^\/?uploads\//.test(String(p || '')); }

  /* Everything that has to be on this device for the entry to open
     as it does online. `videos`: its video file too. */
  function needs(entry, videos) {
    var S = Schema();
    var d = entry.derived || {};
    var out = [];
    var layout = S.layoutOf(entry);
    if (d.content) out.push({ t: 'text', path: d.content });
    (d.shares || []).forEach(function (l) { if (l && l.content) out.push({ t: 'text', path: l.content }); });
    if (entry.note) out.push({ t: 'note', path: entry.note });
    if (canvas.annotated && canvas.annotated(entry.id) && global.ClosetNotes) {
      out.push({ t: 'note', path: global.ClosetNotes.annotationPath(entry.id) });
    }
    if (isUpload(entry.src)) {
      if (layout === 'image') {
        out.push({ t: 'pic', path: entry.src, v: 'card' });
        out.push({ t: 'pic', path: entry.src, v: 'full' });
      } else if (layout === 'video') {
        if (videos) out.push({ t: 'file', path: entry.src, size: entry.size || 0 });
      } else {
        out.push({ t: 'file', path: entry.src, size: entry.size || 0 });
      }
    }
    if (isUpload(d.hero)) out.push({ t: 'pic', path: d.hero, v: 'card' });
    if (isUpload(d.favicon)) out.push({ t: 'pic', path: d.favicon, v: 'icon' });
    return out;
  }

  function sigOf(list) {
    return list.map(function (n) { return n.t + ':' + repoPath(n.path) + ':' + (n.v || ''); }).join('|');
  }

  function isVideo(entry) { return Schema().layoutOf(entry) === 'video' && isUpload(entry.src); }

  /* Kept whole: what it needs now is what was fetched. */
  function kept(entry) {
    var it = entry && items[entry.id];
    return !!it && it.sig === sigOf(needs(entry, !!it.videos));
  }

  /* Opens offline as it would online, or near enough to decide what
     to do with it: kept, waiting in the outbox, or needing nothing
     but what IndexedDB already holds (a note, a quote, a link with no
     picture). A YouTube video needs YouTube. */
  function readable(entry) {
    if (!entry) return false;
    if (kept(entry) || entry.__dirty) return true;
    if (Schema().layoutOf(entry) === 'youtube') return false;
    return !needs(entry, false).some(function (n) {
      return (n.t === 'pic' && n.v !== 'icon') || n.t === 'file' || (n.t === 'text' && !have.has(repoPath(n.path)));
    });
  }

  /* ================================================================
     fetching
     ================================================================ */

  function sizeOf(res) {
    var n = Number(res.headers.get('Content-Length') || res.headers.get('X-Closet-Bytes'));
    return n > 0 ? Promise.resolve(n) : res.blob().then(function (b) { return b.size; });
  }

  function absolute(path) {
    var Card = global.ClosetCard;
    var url = Card ? Card.resolveSrc('/' + repoPath(path)) : '/' + repoPath(path);
    return new URL(url, global.location.href).href;
  }

  /* The URLs the page will ask the site for. */
  function publicUrls(entry, n) {
    if (n.t === 'file') {
      var parts = Schema().mediaPaths(entry);
      return (parts.length ? parts : [n.path]).map(absolute);
    }
    var widths = (entry.derived || {}).srcset || [];
    if (n.v === 'card' && widths.length) {
      var base = repoPath(n.path).replace(/\.[^.]+$/, '');
      return widths.map(function (w) { return absolute(base + '@' + w + '.webp'); });
    }
    return [absolute(n.path)];
  }

  function ensurePublic(url) {
    return caches.open(MEDIA).then(function (c) {
      return c.match(url).then(function (hit) {
        if (hit) return sizeOf(hit).then(function (b) { return { key: 'm|' + url, bytes: b }; });
        if (offline()) throw new Error('offline');
        return fetch(url).then(function (res) {
          if (!res.ok) throw new Error('the site has no ' + url.split('/').pop());
          var copy = res.clone();
          return c.put(url, res).then(function () { return sizeOf(copy); })
            .then(function (b) { return { key: 'm|' + url, bytes: b }; });
        });
      });
    });
  }

  function fetchNeed(entry, n) {
    if (n.t === 'text') {
      return text(n.path).then(pictures).then(function (got) {
        return got.map(function (g) { return { key: 'p|' + g.key, bytes: g.bytes, shared: true }; });
      });
    }
    if (n.t === 'note') {
      var N = global.ClosetNotes;
      return N ? N.read(n.path, { prefetch: true }).then(function () { return []; }) : Promise.resolve([]);
    }
    if (entry.public === false) {
      var M = Media();
      if (!M || !M.keep) return Promise.reject(new Error('no media cache'));
      return M.keep(entry, n.path, n.t === 'file' ? 'file' : n.v).then(function (got) {
        return (got || []).map(function (g) { return { key: 'p|' + g.key, bytes: g.bytes }; });
      });
    }
    return publicUrls(entry, n).reduce(function (p, url) {
      return p.then(function (got) { return ensurePublic(url).then(function (one) { return got.concat(one); }); });
    }, Promise.resolve([]));
  }

  /* Fetch what one entry needs, and remember it. A piece the vault or
     the site does not have is counted (`miss`), not retried until the
     pack is refreshed; no connection or a low allowance stops it. */
  function keepEntry(entry, videos) {
    var list = needs(entry, videos);
    var keys = [];
    var bytes = 0;
    var miss = 0;
    return list.reduce(function (p, n) {
      return p.then(function () {
        if (offline()) throw new Error('offline');
        return fetchNeed(entry, n).then(function (got) {
          got.forEach(function (g) {
            if (!g.shared) keys.push(g.key);
            bytes += g.bytes || 0;
          });
        }, function (err) {
          if ((err && err.rate) || offline()) throw err;
          miss++;
        });
      });
    }, Promise.resolve()).then(function () {
      items[entry.id] = { sig: sigOf(list), videos: !!videos, bytes: bytes, keys: keys, at: Date.now() };
      if (miss) items[entry.id].miss = miss;
      saveItemsSoon();
    });
  }

  /* ================================================================
     packs
     ================================================================ */

  function loadPacks() {
    if (packsLoaded) return packsLoaded;
    var S = Store();
    packsLoaded = !S ? Promise.resolve() : Promise.all([
      S.meta.get('packs', []), S.meta.get('offlineItems', {})
    ]).then(function (r) {
      packs = Array.isArray(r[0]) ? r[0] : [];
      items = r[1] && typeof r[1] === 'object' ? r[1] : {};
      changed();
    }).catch(function () {});
    return packsLoaded;
  }

  function savePacks() {
    var S = Store();
    return S ? S.meta.set('packs', packs).catch(function () {}) : Promise.resolve();
  }

  var itemsTimer = null;
  function saveItemsSoon() {
    clearTimeout(itemsTimer);
    itemsTimer = setTimeout(saveItems, 800);
  }
  function saveItems() {
    clearTimeout(itemsTimer);
    var S = Store();
    return S ? S.meta.set('offlineItems', items).catch(function () {}) : Promise.resolve();
  }

  /* The canvas says how to find things: match(query), byId(id),
     group(entry), spaces(), annotated(id). */
  function configure(fns) { canvas = fns || {}; }

  /* Every pack: yours, then each space marked keep offline. */
  function allPacks() {
    var spaces = (canvas.spaces ? canvas.spaces() : []).filter(function (s) { return s.offline; }).map(function (s) {
      return { id: 'space:' + s.name, name: s.name, query: s.query, videos: false, space: true };
    });
    return packs.concat(spaces);
  }

  function entriesOf(pack) {
    var list = pack.ids
      ? pack.ids.map(function (id) { return canvas.byId ? canvas.byId(id) : null; })
      : (canvas.match ? canvas.match(pack.query || '') : []);
    list = list.filter(function (e) { return e && !e.__deleted && !e.__draft; })
      .slice(0, pack.space ? SPACE_MAX : PACK_MAX);
    var seen = new Set();
    var out = [];
    list.forEach(function (e) {
      ((canvas.group && canvas.group(e)) || [e]).forEach(function (m) {
        if (seen.has(m.id) || m.__deleted) return;
        seen.add(m.id);
        out.push(m);
      });
    });
    return out;
  }

  function enough(entry, videos) {
    var it = items[entry.id];
    if (!it) return false;
    if (videos && !it.videos && isVideo(entry)) return false;
    return it.sig === sigOf(needs(entry, !!it.videos));
  }

  /* { total, ready, bytes, videoBytes, missing, away } for one pack.
     away: YouTube videos, which play only from YouTube. */
  function status(pack) {
    var list = entriesOf(pack);
    var out = { total: list.length, ready: 0, bytes: 0, videoBytes: 0, missing: 0, away: 0 };
    list.forEach(function (e) {
      if (Schema().layoutOf(e) === 'youtube') out.away++;
      if (isVideo(e) && !pack.videos) out.videoBytes += e.size || 0;
      if (!enough(e, pack.videos)) return;
      out.ready++;
      out.bytes += items[e.id].bytes || 0;
      if (items[e.id].miss) out.missing++;
    });
    return out;
  }

  /* Roughly what keeping these would take, before anything is fetched. */
  function estimate(list, videos) {
    var out = { count: list.length, bytes: 0, videoBytes: 0, videos: 0 };
    list.forEach(function (e) {
      if (isVideo(e)) { out.videos++; out.videoBytes += e.size || 0; }
      if (enough(e, videos)) return;
      needs(e, videos).forEach(function (n) {
        if (n.t === 'pic') out.bytes += PICTURE_GUESS;
        else if (n.t === 'file') out.bytes += n.size || 0;
        else out.bytes += 20 * 1024;
      });
    });
    return out;
  }

  function idOf() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }

  /* opts: { name, query } or { name, ids }, plus videos. */
  function make(opts) {
    return loadPacks().then(function () {
      var pack = { id: idOf(), name: String(opts.name || 'offline').slice(0, 60), videos: !!opts.videos, made: Date.now() };
      if (opts.ids) pack.ids = opts.ids.slice(0, PACK_MAX);
      else pack.query = String(opts.query || '');
      packs.push(pack);
      var S = Store();
      if (S && S.persist) S.persist();
      return savePacks().then(function () { changed(); run(); return pack; });
    });
  }

  /* Things kept one at a time, from their detail view. */
  var SINGLES = 'one by one';
  function singles() { return packs.filter(function (p) { return p.single; })[0] || null; }

  function keptAlone(entry) {
    var p = singles();
    return !!p && p.ids.indexOf(entry.id) !== -1;
  }

  function keepAlone(entry, on) {
    return loadPacks().then(function () {
      var p = singles();
      if (!p && !on) return;
      if (!p) {
        p = { id: idOf(), name: SINGLES, single: true, ids: [], videos: true, made: Date.now() };
        packs.push(p);
      }
      p.ids = p.ids.filter(function (id) { return id !== entry.id; });
      if (on) p.ids.push(entry.id);
      if (!p.ids.length) packs = packs.filter(function (x) { return x !== p; });
      var S = Store();
      if (on && S && S.persist) S.persist();
      return savePacks().then(function () {
        changed();
        if (on) return run();
        return prune();
      });
    });
  }

  function update(id, change) {
    return loadPacks().then(function () {
      packs.forEach(function (p) { if (p.id === id) change(p); });
      return savePacks();
    }).then(function () { changed(); run(); });
  }

  function remove(id) {
    return loadPacks().then(function () {
      packs = packs.filter(function (p) { return p.id !== id; });
      return savePacks();
    }).then(function () { changed(); return prune(); });
  }

  /* Fetch again what a pack missed, and anything CI changed since. */
  function refresh(id) {
    var pack = allPacks().filter(function (p) { return p.id === id; })[0];
    if (!pack) return Promise.resolve();
    entriesOf(pack).forEach(function (e) { if (items[e.id] && items[e.id].miss) delete items[e.id]; });
    return saveItems().then(run);
  }

  /* Let go of what no pack wants any more: its record, and the bytes
     no other kept entry uses. */
  function prune() {
    var wanted = new Set();
    allPacks().forEach(function (p) { entriesOf(p).forEach(function (e) { wanted.add(e.id); }); });
    var drop = [];
    Object.keys(items).forEach(function (id) {
      if (wanted.has(id)) return;
      drop = drop.concat(items[id].keys || []);
      delete items[id];
    });
    var still = new Set();
    Object.keys(items).forEach(function (id) { (items[id].keys || []).forEach(function (k) { still.add(k); }); });
    drop = drop.filter(function (k) { return !still.has(k); });
    return saveItems().then(function () { return forgetKeys(drop); }).then(function () { changed(); });
  }

  function forgetKeys(keys) {
    var M = Media();
    if (!global.caches || !keys.length) return Promise.resolve();
    return Promise.all([caches.open(MEDIA), M ? caches.open(M.CACHE) : null]).then(function (c) {
      return Promise.all(keys.map(function (k) {
        var cache = k.charAt(0) === 'm' ? c[0] : c[1];
        return cache ? cache.delete(k.slice(2)) : false;
      }));
    }).catch(function () {});
  }

  /* Pictures and files seen in passing, which no pack keeps: the
     wall fetches them again when it needs them. Article texts, notes
     and their pictures stay (they are small, and the reader leans on
     them). Resolves to the bytes freed. */
  function tidy() {
    var still = new Set();
    Object.keys(items).forEach(function (id) { (items[id].keys || []).forEach(function (k) { still.add(k); }); });
    var M = Media();
    var freed = 0;
    function sweep(name, tag, spare) {
      return caches.open(name).then(function (c) {
        return c.keys().then(function (reqs) {
          return Promise.all(reqs.map(function (r) {
            if (still.has(tag + '|' + r.url) || spare(r.url)) return null;
            return c.match(r).then(function (res) { return res ? sizeOf(res) : 0; }).then(function (b) {
              freed += b || 0;
              return c.delete(r);
            });
          }));
        });
      });
    }
    if (!global.caches) return Promise.resolve(0);
    var privateSpare = function (url) {
      return /\/(content|notes|uploads\/content)\//.test(url) || !/\/uploads\//.test(url);
    };
    return Promise.all([
      sweep(MEDIA, 'm', function () { return false; }),
      M ? sweep(M.CACHE, 'p', privateSpare) : null
    ]).then(function () { return freed; }, function () { return freed; });
  }

  /* How full this device is: { usage, quota }, when the browser says. */
  function usage() {
    var s = global.navigator && navigator.storage;
    if (!s || !s.estimate) return Promise.resolve(null);
    return s.estimate().catch(function () { return null; });
  }

  /* Fetch whatever any pack is missing, three entries at a time. */
  function run() {
    if (running) { again = true; return running; }
    var V = global.ClosetVault;
    if (!V || !V.signedIn() || !global.caches) return Promise.resolve();
    again = false;
    running = loadPacks().then(function () {
      var want = new Map();
      allPacks().forEach(function (p) {
        entriesOf(p).forEach(function (e) {
          var w = want.get(e.id);
          if (!w) want.set(e.id, { e: e, videos: !!p.videos });
          else if (p.videos) w.videos = true;
        });
      });
      var todo = [];
      want.forEach(function (w) { if (!enough(w.e, w.videos)) todo.push(w); });
      if (!todo.length) { job = null; changed(); return; }
      job = { total: todo.length, done: 0, error: '' };
      changed();
      var at = 0;
      var stop = false;
      function worker() {
        if (stop || at >= todo.length) return Promise.resolve();
        var w = todo[at++];
        return keepEntry(w.e, w.videos).then(function () {
          job.done++;
          changed();
        }, function (err) {
          stop = true;
          job.error = offline() ? 'offline' : String((err && err.message) || err);
        }).then(worker);
      }
      var workers = [];
      for (var i = 0; i < PARALLEL; i++) workers.push(worker());
      return Promise.all(workers).then(saveItems).then(function () {
        if (!job.error) job = null;
        changed();
      });
    }).catch(function (err) {
      job = { total: 0, done: 0, error: String((err && err.message) || err) };
    }).then(function () {
      running = null;
      if (again && !offline()) return run();
    });
    return running;
  }

  function progress() { return job ? Object.assign({}, job) : null; }

  /* ================================================================
     after a sync
     ================================================================ */

  /* The newest `n` archived articles not yet here, one at a time,
     with their pictures, then whatever the packs are missing. Stops
     quietly at the first failure (offline, the API allowance low):
     the next sync picks up where it left. */
  function warm(entries, n) {
    if (warming) return warming;
    var V = global.ClosetVault;
    if (!V || !V.signedIn() || !V.config().vault) return Promise.resolve(0);
    var readableText = function (e) { return e && !e.__deleted && e.derived && e.derived.content; };
    var newest = (entries || []).filter(readableText).sort(function (a, b) {
      return String(b.created || '').localeCompare(String(a.created || ''));
    }).slice(0, n || WARM);

    var got = 0;
    warming = ready().then(function () {
      return newest.reduce(function (p, e) {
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
    }).then(run).then(function () { warming = null; return got; }, function () { warming = null; return got; });
    return warming;
  }

  function onChange(fn) { listeners.push(fn); }

  /* Sign-out: private-media's clear() empties the cache itself. */
  function forget() {
    have.clear();
    loaded = null;
    packs = [];
    items = {};
    packsLoaded = null;
    var S = Store();
    if (S) { S.meta.remove('packs').catch(function () {}); S.meta.remove('offlineItems').catch(function () {}); }
    if (global.caches) caches.delete(MEDIA).catch(function () {});
    changed();
  }

  global.ClosetOffline = {
    text: text, has: has, ready: ready, warm: warm, onChange: onChange, forget: forget, WARM: WARM,
    /* packs */
    configure: configure, kept: kept, readable: readable, needs: needs,
    packs: function () { return allPacks(); }, entriesOf: entriesOf, status: status, estimate: estimate,
    make: make, update: update, remove: remove, refresh: refresh, run: run, progress: progress,
    keptAlone: keptAlone, keepAlone: keepAlone, tidy: tidy, usage: usage, loadPacks: loadPacks,
    MEDIA: MEDIA
  };
})(typeof window !== 'undefined' ? window : this);
