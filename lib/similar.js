/* ------------------------------------------------------------------
   closet · lib/similar.js
   "More like this", from the vectors CI writes to index/: int8 rows
   in vectors.bin, their ids in vectors.json. No model in the browser
   — the entry's own vector is already in the file, so similarity is
   a dot product.

   Signed in with a vault, the vault's index is used (it covers the
   private entries too); otherwise the public site's.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var data = null;
  var loading = null;

  function parse(meta, buf) {
    if (!meta || !buf || !meta.dim || !meta.ids) return null;
    var rows = new Int8Array(buf);
    if (rows.length < meta.ids.length * meta.dim) return null;
    var index = new Map();
    meta.ids.forEach(function (id, i) { index.set(id, i); });
    return { ids: meta.ids, dim: meta.dim, rows: rows, index: index, model: meta.model };
  }

  function fromVault() {
    var Vault = global.ClosetVault;
    if (!Vault || !Vault.signedIn() || !Vault.vaultClient()) return Promise.resolve(null);
    return Promise.all([
      Vault.readPrivate('index/vectors.json'),
      Vault.readPrivate('index/vectors.bin')
    ]).then(function (r) {
      if (!r[0] || !r[1]) return null;
      return Promise.all([r[0].text(), r[1].arrayBuffer()]).then(function (x) {
        return parse(JSON.parse(x[0]), x[1]);
      });
    });
  }

  function fromSite() {
    var base = (global.CLOSET_BASE || '.') + '/index/';
    return Promise.all([
      fetch(base + 'vectors.json', { cache: 'no-cache' }),
      fetch(base + 'vectors.bin', { cache: 'no-cache' })
    ]).then(function (r) {
      if (!r[0].ok || !r[1].ok) return null;
      return Promise.all([r[0].json(), r[1].arrayBuffer()]).then(function (x) {
        return parse(x[0], x[1]);
      });
    });
  }

  function load() {
    if (data) return Promise.resolve(data);
    if (loading) return loading;
    loading = fromVault()
      .catch(function (err) { console.warn('[closet] vault vectors unavailable', err); return null; })
      .then(function (d) { return d || fromSite(); })
      .then(function (d) { data = d; loading = null; return d; })
      .catch(function (err) { loading = null; console.warn('[closet] no vectors', err); return null; });
    return loading;
  }

  function ready() { return !!data; }
  function has(id) { return !!data && data.index.has(id); }

  /* Map(id → similarity in 0..1) of the `n` nearest entries above
     `min`, the entry itself first (scored 2). Null when the vectors
     are not loaded; empty when this entry is not indexed yet. */
  function similar(id, n, min) {
    if (!data) return null;
    n = n || 24;
    min = min == null ? 0.18 : min;
    var out = new Map();
    var at = data.index.get(id);
    if (at == null) return out;

    var dim = data.dim, rows = data.rows;
    var off = at * dim;
    var scored = [];
    for (var r = 0; r < data.ids.length; r++) {
      if (r === at) continue;
      var o = r * dim, dot = 0;
      for (var j = 0; j < dim; j++) dot += rows[off + j] * rows[o + j];
      var s = dot / 16129;  /* 127² */
      if (s >= min) scored.push([data.ids[r], s]);
    }
    scored.sort(function (a, b) { return b[1] - a[1]; });
    out.set(id, 2);
    scored.slice(0, n).forEach(function (x) { out.set(x[0], x[1]); });
    return out;
  }

  /* Map(id → similarity) of the `n` entries nearest a vector made
     outside the index (lib/meaning.js: what you typed), above `min`. */
  function near(vec, n, min) {
    var out = new Map();
    if (!data || !vec || vec.length !== data.dim) return out;
    var dim = data.dim, rows = data.rows;
    var scored = [];
    for (var r = 0; r < data.ids.length; r++) {
      var o = r * dim, dot = 0;
      for (var j = 0; j < dim; j++) dot += vec[j] * rows[o + j];
      var s = dot / 127;
      if (s >= min) scored.push([data.ids[r], s]);
    }
    scored.sort(function (a, b) { return b[1] - a[1]; });
    scored.slice(0, n || 40).forEach(function (x) { out.set(x[0], x[1]); });
    return out;
  }

  /* Map(id → similarity) of the `n` entries nearest the middle of a
     group (a space's entries), the group itself left out. A space as
     a project: what you saved that belongs with it but isn't in it. */
  function around(ids, n, min) {
    var out = new Map();
    if (!data) return null;
    var dim = data.dim, rows = data.rows;
    var sum = new Float64Array(dim), k = 0;
    var members = new Set();
    (ids || []).forEach(function (id) {
      var at = data.index.get(id);
      members.add(id);
      if (at == null) return;
      for (var j = 0; j < dim; j++) sum[j] += rows[at * dim + j];
      k++;
    });
    if (!k) return out;
    var len = 0;
    for (var j = 0; j < dim; j++) len += sum[j] * sum[j];
    len = Math.sqrt(len) || 1;
    var vec = new Float32Array(dim);
    for (j = 0; j < dim; j++) vec[j] = sum[j] / len;
    near(vec, (n || 40) + members.size, min == null ? 0.2 : min).forEach(function (s, id) {
      if (!members.has(id) && out.size < (n || 40)) out.set(id, s);
    });
    return out;
  }

  /* After a sync CI may have rebuilt the index. */
  function reset() { data = null; }

  global.ClosetSimilar = { load: load, ready: ready, has: has, similar: similar, near: near, around: around, reset: reset };
})(typeof self !== 'undefined' ? self : this);
