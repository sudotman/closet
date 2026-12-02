/* ------------------------------------------------------------------
   closet · lib/meaning.js
   Search by meaning, in the browser, with no server.

   CI already embeds every entry with all-MiniLM-L6-v2 for "more like
   this" (index/vectors.bin). This runs the same model, the same
   version, on what you type, and compares it with those vectors, so
   "a goat on a roof" finds the picture whose caption says so.

   The model (~23 MB) and its runtime (~10 MB) are files in this repo
   (lib/vendor/), loaded from this site and nowhere else, and only
   once someone asks for it: the first search that finds nothing
   offers it; after that it runs on every search, and the service
   worker keeps the files.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var MODEL = 'Xenova/all-MiniLM-L6-v2';
  var KEY = 'closet.meaning';
  var SIZE_MB = 33;

  var pipe = null;
  var loading = null;
  var failed = null;
  var cache = new Map();   /* query → Float32Array, for the last few */

  function base() {
    /* Relative to the page, so a project subpath works too. */
    return new URL((global.CLOSET_BASE || '.') + '/lib/vendor/', global.location.href).href;
  }

  function supported() {
    return typeof WebAssembly === 'object' && !failed;
  }

  /* Asked for once, remembered per browser. */
  function wanted() {
    try { return localStorage.getItem(KEY) === 'on'; } catch (e) { return false; }
  }

  function want(on) {
    try {
      if (on) localStorage.setItem(KEY, 'on'); else localStorage.removeItem(KEY);
    } catch (e) {}
  }

  function ready() { return !!pipe; }

  function load() {
    if (pipe) return Promise.resolve(pipe);
    if (loading) return loading;
    if (!supported()) return Promise.reject(failed || new Error('this browser cannot run the search model'));
    var root = base();
    loading = import(root + 'transformers/transformers.min.js').then(function (t) {
      t.env.allowRemoteModels = false;
      t.env.allowLocalModels = true;
      t.env.localModelPath = root + 'models/';
      t.env.useBrowserCache = false;   /* the service worker keeps the files */
      var wasm = t.env.backends.onnx.wasm;
      wasm.wasmPaths = root + 'transformers/';
      /* Threads need a cross-origin-isolated page, which GitHub Pages
         cannot serve; one thread is fast enough for one sentence. */
      wasm.numThreads = 1;
      wasm.simd = true;
      return t.pipeline('feature-extraction', MODEL, { quantized: true });
    }).then(function (p) {
      pipe = p;
      loading = null;
      return p;
    }, function (err) {
      loading = null;
      failed = err;
      console.warn('[closet] search by meaning unavailable', err);
      throw err;
    });
    return loading;
  }

  /* A unit vector for `text`. */
  function embed(text) {
    var key = String(text || '').trim().toLowerCase();
    if (cache.has(key)) return Promise.resolve(cache.get(key));
    return load().then(function (p) {
      return p(key, { pooling: 'mean', normalize: true });
    }).then(function (out) {
      var v = Float32Array.from(out.data);
      cache.set(key, v);
      if (cache.size > 20) cache.delete(cache.keys().next().value);
      return v;
    });
  }

  /* Map(id → similarity) of the entries closest in meaning to `text`,
     from lib/similar.js's vectors. */
  function search(text, n, min) {
    var Similar = global.ClosetSimilar;
    if (!Similar) return Promise.resolve(new Map());
    return Promise.all([embed(text), Similar.load()]).then(function (r) {
      if (!r[1]) return new Map();
      return Similar.near(r[0], n || 40, min == null ? 0.3 : min);
    });
  }

  global.ClosetMeaning = {
    SIZE_MB: SIZE_MB,
    supported: supported,
    wanted: wanted,
    want: want,
    ready: ready,
    load: load,
    embed: embed,
    search: search
  };
})(typeof window !== 'undefined' ? window : this);
