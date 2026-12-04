/* ------------------------------------------------------------------
   closet \u00b7 lib/archive.js
   The flat archive and its year shards share one reader and writer.
   A sharded entries.json is a manifest listing its shards. The
   archive has no order of its own (every order is a sort or a list),
   so shards are read one after another; an `order` written before is
   still honoured when read.
   Reading the manifest and its shards at one commit gives a snapshot.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var FILE = 'entries.json';
  var LIMIT = 1000000;
  var SHARD = /^entries\/(?:[0-9]{4}|undated)\.json$/;

  function json(value) { return JSON.stringify(value, null, 2) + '\n'; }

  function list(data) {
    var rows = Array.isArray(data) ? data : data && data.root;
    if (!Array.isArray(rows)) throw new Error('invalid entries list');
    return rows;
  }

  function shards(data) {
    if (!data || !Array.isArray(data.shards)) return null;
    if (new Set(data.shards).size !== data.shards.length ||
        data.shards.some(function (path) { return typeof path !== 'string' || !SHARD.test(path); })) {
      throw new Error('invalid archive shard path');
    }
    return data.shards;
  }

  function load(read) {
    return Promise.resolve().then(function () { return read(FILE); }).then(function (root) {
      var files = new Map();
      if (!root) return { data: { root: [] }, rows: [], files: files };
      files.set(FILE, root);
      var data = JSON.parse(root.text);
      var paths = shards(data);
      if (!paths) return { data: data, rows: list(data), files: files };
      return Promise.all(paths.map(read)).then(function (parts) {
        var buckets = new Map();
        parts.forEach(function (file, i) {
          if (!file) throw new Error('missing ' + paths[i]);
          files.set(paths[i], file);
          buckets.set(paths[i], { rows: list(JSON.parse(file.text)), next: 0 });
        });
        var rows = [];
        (data.order || []).forEach(function (year) {
          var bucket = buckets.get('entries/' + year + '.json');
          if (!bucket || bucket.next >= bucket.rows.length) throw new Error('invalid archive order');
          rows.push(bucket.rows[bucket.next++]);
        });
        buckets.forEach(function (bucket) {
          rows = rows.concat(bucket.rows.slice(bucket.next));
        });
        return { data: data, rows: rows, files: files };
      });
    });
  }

  function fetchArchive(base) {
    return load(function (path) {
      return fetch(base + path, { cache: 'no-store' }).then(function (res) {
        if (!res.ok) throw new Error('could not read ' + path + ' (HTTP ' + res.status + ')');
        return res.text().then(function (text) { return { text: text }; });
      });
    });
  }

  function stamp(snapshot) {
    return Array.from(snapshot.files.values(), function (file) { return file.sha || file.text; }).join('|');
  }

  function plan(snapshot, rows, opts) {
    opts = opts || {};
    var data = snapshot.data;
    var extras = Array.isArray(data) ? {} : Object.assign({}, data);
    delete extras.root;
    delete extras.order;
    delete extras.shards;
    var flatArray = Array.isArray(data) || (Array.isArray(data.shards) && data.flatFormat === 'array');
    delete extras.flatFormat;
    var flat = flatArray ? rows : Object.assign({}, extras, { root: rows });
    var flatText = json(flat);
    var split = opts.layout === 'sharded' || (opts.layout !== 'flat' &&
      (Array.isArray(data.shards) || new TextEncoder().encode(flatText).length > LIMIT));
    var files = new Map();
    if (split) {
      var buckets = new Map();
      rows.forEach(function (entry) {
        var match = String(entry.created || '').match(/^([0-9]{4})-/);
        var path = 'entries/' + (match ? match[1] : 'undated') + '.json';
        if (!buckets.has(path)) buckets.set(path, []);
        buckets.get(path).push(entry);
      });
      var paths = Array.from(buckets.keys()).sort();
      paths.forEach(function (path) { files.set(path, json(buckets.get(path))); });
      if (flatArray) extras.flatFormat = 'array';
      files.set(FILE, json(Object.assign({}, extras, { shards: paths })));
    } else {
      files.set(FILE, flatText);
    }
    var changes = [];
    files.forEach(function (text, path) {
      var old = snapshot.files.get(path);
      if (!old || old.text.replace(/\r\n/g, '\n') !== text) changes.push({ path: path, text: text });
    });
    snapshot.files.forEach(function (_, path) {
      if (!files.has(path)) changes.push({ path: path, remove: true });
    });
    return changes;
  }

  var api = { FILE: FILE, LIMIT: LIMIT, load: load, fetch: fetchArchive, stamp: stamp, plan: plan, shards: shards };
  global.ClosetArchive = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
