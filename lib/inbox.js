/* ------------------------------------------------------------------
   closet · lib/inbox.js
   Saving with one request. Anything that can make a single GitHub
   API call (an iPhone Shortcut, a script, curl) drops a file into the
   vault's inbox/ folder:

     inbox/<name>.txt    a link, or text (a link inside it is cited)
     inbox/<name>.md     the same
     inbox/<name>.url    a Windows/macOS internet shortcut
     inbox/<name>.json   { url, text, title, tags, public }
     inbox/<name>.jpg    a picture, video or pdf, as it is
                         (jpg png gif webp avif mp4 mov webm pdf)

   The next CI run in the vault, or the next sync of any device,
   turns each into an entry by the same rules as the rest of capture
   (lib/capture.js) and deletes the inbox file in the same commit.
   The entry's id comes from the file's name, so if both get there,
   they make the same entry and nothing is doubled.

   Shared by the canvas and CI (tools/enrich/lib/inbox.mjs).
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var DIR = 'inbox/';
  var TEXT = /\.(txt|md|url|json|text)$/i;
  var MEDIA = /\.(jpe?g|png|gif|webp|avif|mp4|mov|m4v|webm|pdf)$/i;
  /* The inbox receives whole files through the GitHub API. */
  var MAX_BYTES = 100 * 1024 * 1024;

  function Schema() { return global.ClosetSchema; }
  function Capture() { return global.ClosetCapture; }
  function Notes() { return global.ClosetNotes; }

  function clean(p) { return String(p || '').replace(/^\//, ''); }
  function name(p) { return clean(p).split('/').pop(); }
  function stemOf(p) { return name(p).replace(/\.[^.]+$/, ''); }
  function extOf(p) { var m = name(p).match(/\.([^.]+)$/); return m ? m[1].toLowerCase() : ''; }

  function kind(path) {
    var p = clean(path);
    if (p.indexOf(DIR) !== 0 || name(p).charAt(0) === '.') return null;
    if (TEXT.test(p)) return 'text';
    if (MEDIA.test(p)) return 'media';
    return null;
  }

  /* The id, the same wherever it is worked out. */
  function idFor(path) {
    return (Schema().slugify(stemOf(path)) || 'item').slice(0, 40) + '-' + Notes().hash(clean(path)).slice(0, 5);
  }

  /* When it was saved: the name, if it is a date (the Shortcut's
     "2026-12-02-091403+0530"; no offset is read as UTC), else
     `fallback`. */
  function savedAt(path, fallback) {
    var s = stemOf(path);
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s_-]?(\d{2})[:.-]?(\d{2})(?:[:.-]?(\d{2}))?)?\s*(?:([+-])(\d{2}):?(\d{2})|Z)?/);
    if (m) {
      var t = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
      if (m[7]) t -= (m[7] === '-' ? -1 : 1) * ((+m[8]) * 60 + (+m[9])) * 60000;
      var d = new Date(t);
      if (!isNaN(d.getTime())) return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
    }
    return fallback || Schema().nowIso();
  }

  function tagsOf(v) {
    if (!v) return [];
    return Capture().normaliseTags(Array.isArray(v) ? v : String(v));
  }

  /* A text file's contents → an entry, or null for an empty file. */
  function fromText(path, text, opts) {
    opts = opts || {};
    var C = Capture();
    var raw = String(text || '').replace(/^﻿/, '').trim();
    var data = {};
    var ext = extOf(path);
    if (ext === 'json') {
      try { data = JSON.parse(raw) || {}; } catch (e) { data = { text: raw }; }
    } else if (ext === 'url') {
      var u = raw.match(/^URL=(.+)$/m);
      data = { url: u ? u[1].trim() : raw };
    } else {
      data = { text: raw };
    }
    var url = String(data.url || '').trim();
    var body = String(data.text || '').trim();
    var title = String(data.title || '').trim();
    var o = { source: 'inbox', title: title || undefined };
    var entry = null;
    if (url && body && body !== url) entry = C.fromSelection({ text: body, url: url, title: title }, o);
    else if (url) entry = C.fromUrl(url, o);
    else if (body) entry = C.fromText(body, o);
    if (!entry) return null;
    entry.id = idFor(path);
    var at = typeof data.at === 'string' ? Date.parse(data.at) : NaN;
    entry.created = entry.updated = isNaN(at) ? savedAt(path, opts.now)
      : new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');
    var tags = tagsOf(data.tags);
    if (tags.length) entry.tags = tags;
    if (data.public === true) delete entry.public;
    return entry;
  }

  /* A picture, video or pdf → { entry, to }: the entry, and where the
     file moves to under uploads/. */
  function fromMedia(path, opts) {
    opts = opts || {};
    var ext = extOf(path);
    var stem = Schema().slugify(stemOf(path)) || 'file';
    var to = 'uploads/' + stem + '-' + Notes().hash(clean(path)).slice(0, 5) + '.' + (ext === 'jpeg' ? 'jpg' : ext);
    var now = savedAt(path, opts.now);
    var isPdf = ext === 'pdf';
    var isVideo = /^(mp4|mov|m4v|webm)$/.test(ext);
    var title = opts.title || 'saved ' + now.slice(0, 10);
    var entry = {
      id: idFor(path),
      type: isPdf ? 'pdf' : isVideo ? 'video' : 'image',
      title: title,
      src: '/' + to,
      tags: [],
      public: false,
      created: now,
      updated: now,
      source: 'inbox',
      derived: { kind: isPdf ? 'pdf' : isVideo ? 'video' : 'image' }
    };
    if (opts.size) entry.size = opts.size;
    if (opts.size > Schema().MEDIA_PART_BYTES) entry.parts = Math.ceil(opts.size / Schema().MEDIA_PART_BYTES);
    if (isPdf) entry.title = stemOf(path).replace(/[-_]+/g, ' ');
    if (entry.type === 'image') entry.alt = '';
    return { entry: entry, to: to };
  }

  var MIME = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
    avif: 'image/avif', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', webm: 'video/webm',
    pdf: 'application/pdf'
  };

  /* ==============================================================
     the browser: whatever the last pull found in inbox/
     ============================================================== */

  var busy = null;

  /* Make entries of what is waiting, stage moved files, and queue the
     inbox files' removal for the next push. Resolves to the entries
     made. A file that will not read is left for next time. */
  function ingest() {
    if (busy) return busy;
    var Store = global.ClosetStore;
    var Vault = global.ClosetVault;
    if (!Store || !Vault || !Vault.signedIn() || !Vault.vaultClient()) return Promise.resolve([]);
    busy = Promise.all([
      Store.meta.get('inboxFiles', []),
      Store.meta.get('vaultRemovals', []),
      Store.entries.all()
    ]).then(function (r) {
      var done = new Set(r[1] || []);
      var have = new Set(r[2].map(function (e) { return e.id; }));
      var files = (r[0] || []).filter(function (f) {
        return kind(f.path) && !done.has(clean(f.path)) && (f.size || 0) <= MAX_BYTES;
      }).slice(0, 25);
      var made = [];
      return files.reduce(function (chain, f) {
        return chain.then(function () {
          return Vault.readPrivate(f.path).then(function (blob) {
            if (!blob) return Vault.removeLater([clean(f.path)]);   /* gone already: CI got it */
            if (kind(f.path) === 'text') {
              return blob.text().then(function (text) {
                var e = fromText(f.path, text);
                if (e && !have.has(e.id)) { made.push(e); return Capture().save([e], []); }
              });
            }
            var m = fromMedia(f.path, { size: blob.size });
            if (have.has(m.entry.id)) return null;
            var typed = new Blob([blob], { type: MIME[extOf(f.path)] || blob.type || '' });
            made.push(m.entry);
            return Capture().save([m.entry], [{ path: m.to, blob: typed, mime: typed.type, size: typed.size }]);
          }).then(function () {
            return Vault.removeLater([clean(f.path)]);
          }).catch(function (err) {
            console.warn('[closet] inbox: ' + f.path + ' not read', err);
          });
        });
      }, Promise.resolve()).then(function () { return made; });
    }).then(function (made) { busy = null; return made; }, function (err) { busy = null; throw err; });
    return busy;
  }

  var api = {
    DIR: DIR,
    MAX_BYTES: MAX_BYTES,
    kind: kind,
    idFor: idFor,
    savedAt: savedAt,
    fromText: fromText,
    fromMedia: fromMedia,
    ingest: ingest
  };

  global.ClosetInbox = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
