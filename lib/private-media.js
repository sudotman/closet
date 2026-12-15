/* ------------------------------------------------------------------
   closet · lib/private-media.js
   Pictures the public site does not serve: a private entry's files
   live only in the vault, and a fresh capture's only in this
   browser's outbox.

   Order of preference:
     1. the outbox (staged here, not pushed yet)
     2. the public site, for a published entry
     3. the vault, through the GitHub API — once. The bytes go into
        the Cache API and every later view is local.

   API calls count against 5,000 an hour, so nothing is fetched until
   its card is near the screen, three at a time, the small @640 webp
   is preferred when CI made one, and fetching stops if the allowance
   runs low. keep() fetches ahead of time, for lib/offline.js.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var Schema = global.ClosetSchema;
  var CACHE = 'closet-private-v1';
  var PARALLEL = 3;
  var RESERVE = 40;   /* leave this many API calls for sync */

  var urls = new Map();     /* cache key → Promise<objectURL|null> */
  var queue = [];
  var active = 0;
  var observer = null;

  var TYPES = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png',
    gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
    ico: 'image/x-icon', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4',
    webm: 'video/webm', pdf: 'application/pdf'
  };

  function repoPath(p) { return String(p || '').replace(/^\//, ''); }
  function isUpload(p) { return /^\/?uploads\//.test(String(p || '')); }

  function typeFor(path) {
    var ext = String(path).split('.').pop().toLowerCase();
    return TYPES[ext] || 'application/octet-stream';
  }

  function vaultSlug() {
    var V = global.ClosetVault;
    return V && V.signedIn() ? V.config().vault : '';
  }

  /* Does this entry's file need more than a plain <img src>? */
  function handles(entry, path) {
    if (!isUpload(path)) return false;
    return splitPaths(entry, path).length > 1 ||
      !!global.ClosetStore && (entry.public === false || !!entry.__dirty);
  }

  /* ---------------- sources ---------------- */

  function fromOutbox(path) {
    var Store = global.ClosetStore;
    var p = repoPath(path);
    if (!Store) return Promise.resolve(null);
    return Store.blobs.get(p).then(function (r) {
      return r || Store.blobs.get('/' + p);
    }).then(function (r) { return r && r.blob ? r.blob : null; })
      .catch(function () { return null; });
  }

  function cacheKey(path) {
    return 'https://closet.private/' + vaultSlug() + '/' + repoPath(path);
  }

  function fromCache(path) {
    if (!global.caches) return Promise.resolve(null);
    return caches.open(CACHE).then(function (c) { return c.match(cacheKey(path)); })
      .then(function (res) { return res ? res.blob() : null; })
      .catch(function () { return null; });
  }

  function lowOnCalls() {
    var GH = global.ClosetGitHub;
    var rate = GH && GH.Client && GH.Client.rate;
    return !!rate && rate.remaining != null && rate.remaining < RESERVE;
  }

  function fromVault(path) {
    var V = global.ClosetVault;
    if (!vaultSlug()) return Promise.resolve(null);
    if (lowOnCalls()) {
      var e = new Error('GitHub API allowance low; private images paused');
      e.rate = true;
      return Promise.reject(e);
    }
    return V.readPrivate(path).then(function (blob) {
      if (!blob) return null;
      var typed = new Blob([blob], { type: typeFor(path) });
      if (global.caches) {
        caches.open(CACHE).then(function (c) {
          return c.put(cacheKey(path), new Response(typed, { headers: { 'Content-Type': typed.type } }));
        }).catch(function () {});
      }
      return typed;
    });
  }

  function splitPaths(entry, path) {
    return Schema && repoPath(path) === repoPath(entry.src) ? Schema.mediaPaths(entry) : [];
  }

  function fromPublic(path) {
    return fetch(global.ClosetCard.resolveSrc(path)).then(function (res) {
      return res.ok ? res.blob() : null;
    });
  }

  function joined(entry, paths) {
    var chunks = [];
    return paths.reduce(function (chain, name) {
      return chain.then(function () {
        var read = entry.public !== false ? fromPublic(name) : fromCache(name).then(function (hit) {
          return hit || throttled(function () { return fromVault(name); });
        });
        return read.then(function (chunk) {
          if (!chunk) throw new Error('could not read ' + name);
          chunks.push(chunk);
        });
      });
    }, Promise.resolve()).then(function () {
      var blob = new Blob(chunks, { type: typeFor(entry.src) });
      if (blob.size !== entry.size) throw new Error('incomplete media');
      return blobUrl(blob);
    });
  }

  /* Candidates for one picture, smallest useful first. */
  function candidates(entry, path, variant) {
    var d = entry.derived || {};
    var widths = d.srcset || [];
    var base = repoPath(path).replace(/\.[^.]+$/, '');
    var out = [];
    if (variant === 'full') {
      if (widths.indexOf(1280) !== -1) out.push(base + '@1280.webp');
    } else if (variant !== 'icon' && widths.indexOf(640) !== -1) {
      out.push(base + '@640.webp');
    }
    out.push(repoPath(path));
    return out;
  }

  function throttled(fn) {
    return new Promise(function (resolve, reject) {
      queue.push(function () {
        active++;
        fn().then(resolve, reject).then(function () {
          active--;
          pump();
        });
      });
      pump();
    });
  }

  function pump() {
    while (active < PARALLEL && queue.length) queue.shift()();
  }

  function blobUrl(blob) { return blob ? URL.createObjectURL(blob) : null; }

  /* Promise of a URL an <img> can use, or null. */
  function url(entry, path, variant) {
    var key = vaultSlug() + '|' + repoPath(path) + '|' + (variant || 'card');
    if (urls.has(key)) return urls.get(key);

    var p = fromOutbox(path).then(function (staged) {
      if (staged) return blobUrl(staged);
      var paths = splitPaths(entry, path);
      var list = candidates(entry, path, variant);
      if (entry.public !== false && paths.length < 2) return global.ClosetCard.resolveSrc(path);
      if (entry.public !== false && list.length > 1) return global.ClosetCard.resolveSrc(list[0]);
      if (entry.public !== false) return joined(entry, paths);
      /* Try each candidate: cache, then the vault. */
      return list.reduce(function (prev, cand) {
        return prev.then(function (found) {
          if (found) return found;
          if (paths.length > 1 && cand === repoPath(path)) return joined(entry, paths);
          return fromCache(cand).then(function (hit) {
            if (hit) return blobUrl(hit);
            return throttled(function () { return fromVault(cand); }).then(blobUrl);
          });
        });
      }, Promise.resolve(null));
    });
    /* A failure is not remembered, so the next render tries again. */
    p.then(function (u) { if (!u) urls.delete(key); }, function () { urls.delete(key); });
    urls.set(key, p);
    return p;
  }

  /* ---------------- attaching to an <img> ---------------- */

  function load(img) {
    var job = img.__closetMedia;
    if (!job) return;
    delete img.__closetMedia;
    url(job.entry, job.path, job.variant).then(function (u) {
      if (u) img.src = u;
      else img.dispatchEvent(new Event('error'));
    }).catch(function (err) {
      img.dataset.why = err && err.rate ? 'rate' : 'error';
      img.dispatchEvent(new Event('error'));
    });
  }

  function watch(img) {
    if (!('IntersectionObserver' in global)) { load(img); return; }
    if (!observer) {
      observer = new IntersectionObserver(function (seen) {
        seen.forEach(function (rec) {
          if (!rec.isIntersecting) return;
          observer.unobserve(rec.target);
          load(rec.target);
        });
      }, { rootMargin: '900px' });
    }
    observer.observe(img);
  }

  /* Give `img` its picture when it nears the screen. The img's own
     load/error listeners fire as usual. */
  function attach(img, entry, path, opts) {
    img.__closetMedia = { entry: entry, path: path, variant: (opts && opts.variant) || 'card' };
    img.removeAttribute('src');
    watch(img);
  }

  /* ---------------- ahead of time ----------------
     lib/offline.js keeps things for a flight: the bytes go into the
     cache with no object URL made (a pack of videos must not sit in
     memory). Each resolves to [{ key, bytes }] for what is now held,
     or rejects (offline, the allowance low, not in the vault). */

  function sizeOf(res) {
    var n = Number(res.headers.get('X-Closet-Bytes') || res.headers.get('Content-Length'));
    return n > 0 ? Promise.resolve(n) : res.blob().then(function (b) { return b.size; });
  }

  function ensure(path) {
    var key = cacheKey(path);
    if (!global.caches || !vaultSlug()) return Promise.reject(new Error('no vault'));
    return caches.open(CACHE).then(function (c) {
      return c.match(key).then(function (hit) {
        if (hit) return sizeOf(hit).then(function (n) { return { key: key, bytes: n }; });
        if (lowOnCalls()) {
          var e = new Error('GitHub API allowance low; try again in a while');
          e.rate = true;
          throw e;
        }
        return throttled(function () { return global.ClosetVault.readPrivate(path); }).then(function (blob) {
          if (!blob) throw new Error('not in the vault: ' + repoPath(path));
          var typed = new Blob([blob], { type: typeFor(path) });
          return c.put(key, new Response(typed, {
            headers: { 'Content-Type': typed.type, 'X-Closet-Bytes': String(typed.size) }
          })).then(function () { return { key: key, bytes: typed.size }; });
        });
      });
    });
  }

  /* One picture at `variant` (the first candidate the vault has), or
     a whole file with its parts (variant 'file'). */
  function keep(entry, path, variant) {
    if (variant === 'file') {
      var parts = splitPaths(entry, path);
      if (!parts.length) parts = [repoPath(path)];
      return parts.reduce(function (p, part) {
        return p.then(function (got) { return ensure(part).then(function (one) { return got.concat(one); }); });
      }, Promise.resolve([]));
    }
    var list = variant === 'icon' ? [repoPath(path)] : candidates(entry, path, variant);
    return list.reduce(function (p, cand, i) {
      return p.then(function (got) {
        if (got) return got;
        return ensure(cand).then(function (one) { return [one]; }, function (err) {
          if (err && err.rate || i === list.length - 1) throw err;
          return null;
        });
      });
    }, Promise.resolve(null));
  }

  /* Forget cached bytes, e.g. on sign-out. */
  function clear() {
    urls.forEach(function (p) {
      p.then(function (u) { if (u && u.indexOf('blob:') === 0) URL.revokeObjectURL(u); }).catch(function () {});
    });
    urls.clear();
    if (global.caches) return caches.delete(CACHE);
    return Promise.resolve();
  }

  /* lib/offline.js keeps archived article text in the same cache,
     under the same keys, so sign-out clears both. */
  global.ClosetMedia = {
    handles: handles, attach: attach, url: url, clear: clear, keep: keep,
    candidates: candidates, CACHE: CACHE, cacheKey: cacheKey, lowOnCalls: lowOnCalls
  };
})(typeof window !== 'undefined' ? window : this);
