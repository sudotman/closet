/* ------------------------------------------------------------------
   closet · sw.js
   The service worker. Two jobs, and they are unrelated to each other:

   1. Offline. The canvas, the capture surface and everything they
      need are precached, so the closet opens on a train. Images are
      cached as they are seen, and packs (lib/offline.js) put the
      uploads they keep in the same cache ahead of time. That cache
      outlives deploys, and answers a video's Range requests, which
      Safari will not play without.

   2. The share target. Android POSTs the shared payload to
      /capture/share, which does not exist on a static host; the
      worker catches it, parks it in IndexedDB and redirects to the
      capture page with a key to pick it up.
   ------------------------------------------------------------------ */

importScripts('./lib/store.js', './lib/archive.js');

var VERSION = 'closet-v20';
var SHELL = VERSION + '-shell';
/* Uploads keep their bytes for as long as they keep their name, so
   this survives a deploy: a pack fetched for a flight must not vanish
   because the code changed. lib/offline.js writes here too. */
var MEDIA = 'closet-media-v1';
/* Private images fetched through the GitHub API by the page itself
   (lib/private-media.js). Not this worker's to clear on upgrade. */
var PRIVATE = 'closet-private-v1';
/* The search model and its runtime (lib/vendor/, ~33 MB): fetched
   the first time search by meaning is turned on, then kept across
   deploys. Bump this when the vendored model changes. */
var MODEL = 'closet-model-v1';

var Store = self.ClosetStore;

/* Everything resolved against the registration scope, so this works
   from a custom domain root and a project subpath alike. */
var SCOPE = new URL(self.registration.scope).pathname.replace(/\/$/, '');
function at(path) { return SCOPE + '/' + String(path).replace(/^\//, ''); }

var PRECACHE = [
  at(''),
  at('index.html'),
  at('capture/'),
  at('capture/index.html'),
  at('capture/capture.css'),
  at('capture/capture.js'),
  at('tokens.css'),
  at('card.css'),
  at('styles.css'),
  at('card.js'),
  at('script.js'),
  at('lib/schema.js'),
  at('lib/archive.js'),
  at('lib/store.js'),
  at('lib/blurhash.js'),
  at('lib/enrich-local.js'),
  at('lib/capture.js'),
  at('lib/vault.js'),
  at('lib/query.js'),
  at('lib/similar.js'),
  at('lib/private-media.js'),
  at('lib/offline.js'),
  at('lib/notes.js'),
  at('lib/inbox.js'),
  at('lib/import.js'),
  at('lib/meaning.js'),
  at('panels.js'),
  at('admin/github.js'),
  at('entries.json'),
  at('favicon.svg'),
  at('manifest.webmanifest'),
  at('icons/icon-192.png'),
  at('icons/icon-512.png')
];

/* ---------------- lifecycle ---------------- */

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL).then(function (cache) {
      /* One missing file must not fail the whole install, or a typo
         in this list silently turns the worker off. */
      function add(url) {
        return cache.add(new Request(url, { cache: 'reload' })).catch(function (err) {
          console.warn('[sw] skipped', url, err && err.message);
        });
      }
      return Promise.all(PRECACHE.map(add)).then(async function () {
        var manifest = await cache.match(at(ClosetArchive.FILE));
        if (!manifest) return;
        var paths = ClosetArchive.shards(await manifest.json()) || [];
        await Promise.all(paths.map(function (path) { return add(at(path)); }));
      }).catch(function (err) { console.warn('[sw] archive not warmed', err); });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== SHELL && k !== MEDIA && k !== PRIVATE && k !== MODEL) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (event) {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

/* ---------------- the share target ---------------- */

function shareKey() {
  return 'share-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
}

async function handleShare(request) {
  var key = shareKey();
  try {
    var form = await request.formData();
    var files = form.getAll('files').filter(function (f) {
      return f && typeof f !== 'string' && f.size > 0;
    });

    /* File objects survive structured clone, so the blob goes into
       IndexedDB as-is and the page reads it back a moment later. */
    await Store.inbox.put({
      key: key,
      title: String(form.get('title') || ''),
      text: String(form.get('text') || ''),
      url: String(form.get('url') || ''),
      files: files,
      at: new Date().toISOString()
    });
  } catch (err) {
    console.error('[sw] share failed', err);
    return Response.redirect(at('capture/?share=failed'), 303);
  }

  /* 303 so the browser follows with a GET and the page is not stuck
     replaying a POST on reload. */
  return Response.redirect(at('capture/?share=' + encodeURIComponent(key)), 303);
}

/* ---------------- fetch strategies ---------------- */

function isMedia(url) {
  return /\/(uploads|icons)\//.test(url.pathname) ||
    /\.(png|jpe?g|gif|webp|avif|svg|mp4|webm|woff2?)$/i.test(url.pathname);
}

/* A cached whole file, cut to the bytes a Range header asks for. */
async function ranged(request, hit) {
  var m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  if (!m) return hit;
  var blob = await hit.blob();
  var size = blob.size;
  var start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  var end = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  }
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': hit.headers.get('Content-Type') || blob.type || 'application/octet-stream',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes'
    }
  });
}

async function cacheFirst(request, cacheName, event) {
  var cache = await caches.open(cacheName);
  var hit = await cache.match(request, { ignoreVary: true });
  if (hit) return request.headers.has('range') ? ranged(request, hit) : hit;
  var res = await fetch(request);
  if (res && res.status === 200 && res.type === 'basic') {
    event.waitUntil(cache.put(request, res.clone()).catch(function () {}));
  }
  return res;
}

/* entries.json must be fresh when the network is there — a stale one
   would hide whatever CI enriched since. */
async function networkFirst(request, cacheName) {
  var cache = await caches.open(cacheName);
  try {
    var res = await fetch(request, { cache: 'no-store' });
    if (res && res.ok) await cache.put(request, res.clone()).catch(function () {});
    return res;
  } catch (err) {
    var hit = await cache.match(request);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  var url;
  try { url = new URL(request.url); } catch (e) { return; }

  /* The share sheet. Must be checked before anything else, and it is
     the only POST this worker ever handles. */
  if (request.method === 'POST' && url.pathname === at('capture/share')) {
    event.respondWith(handleShare(request));
    return;
  }

  if (request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;

  /* Never cache the GitHub API, obviously, but also never cache a
     navigation to it going wrong. */
  if (url.pathname.indexOf('/api/') === 0) return;

  /* A PDF opened in a tab is a navigation, but it is media. */
  if (request.mode === 'navigate' && isMedia(url) && url.pathname.indexOf(at('uploads/')) === 0) {
    event.respondWith(cacheFirst(request, MEDIA, event));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      networkFirst(request, SHELL).catch(function () {
        /* The same page with any query (?add=1, ?q=…, the app's
           shortcuts), then the canvas, then the capture page. */
        return caches.match(request, { ignoreSearch: true })
          .then(function (hit) {
            if (hit) return hit;
            var wantsCapture = url.pathname.indexOf(at('capture')) === 0;
            return caches.match(at(wantsCapture ? 'capture/index.html' : 'index.html'));
          })
          .then(function (hit) { return hit || caches.match(at('capture/index.html')); })
          .then(function (hit) {
            return hit || new Response(
              '<!doctype html><meta charset=utf-8><title>closet · offline</title>' +
              '<body style="background:#0d0d0f;color:#a4a3aa;font:14px/1.6 ui-monospace,monospace;' +
              'display:grid;place-items:center;height:100vh;margin:0">' +
              'the closet is offline, and this page was never cached',
              { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
            );
          });
      })
    );
    return;
  }

  if (url.pathname.indexOf(at('lib/vendor/transformers/')) === 0 || url.pathname.indexOf(at('lib/vendor/models/')) === 0) {
    event.respondWith(cacheFirst(request, MODEL, event));
    return;
  }

  /* Media is content-addressed in practice — an upload keeps its
     bytes for as long as it keeps its name — so it can come from
     cache without asking. */
  if (isMedia(url)) {
    event.respondWith(cacheFirst(request, MEDIA, event));
    return;
  }

  /* Everything else is this site's own code and data, served from
     filenames with no version in them. Stale-while-revalidate would
     mean every visitor runs the previous deploy's JavaScript for one
     load after each push — and a capture surface running against the
     wrong schema is a bad way to find that out. Network first, cache
     only as the offline fallback. */
  event.respondWith(networkFirst(request, SHELL));
});
