/* ------------------------------------------------------------------
   closet \u00b7 lib/vault.js
   Sync between this browser and GitHub.

   Two repositories:

     site    the public repo GitHub Pages serves (sudotman/closet).
             Receives published entries only.
     vault   an optional PRIVATE repo. Receives everything, published
             or not, plus every uploaded file. Its own copy of the
             enrich workflow runs there.

   Without a vault, private captures cannot leave this browser, and
   the UI says so.

   A push never writes the local copy over the remote file. For each
   repo it reads entries.json at the branch head, applies only the
   entries changed here, and commits on top of that head; if the
   branch moved in between (CI, the console, another device) it
   reads again and reapplies. Nothing on the remote is lost because
   this browser had not seen it.

   A delete is a tombstone until it is pushed: the local copy keeps
   `__deleted` and `__dirty`, so a pull cannot bring it back, and the
   push drops it \u2014 and the files only it used \u2014 from both repos.

   Notes (lib/notes.js) are files: a note of its own goes wherever
   its entry goes, like a picture; a note on another entry
   (notes/on/<id>.md) only ever goes to the vault. Before a note file
   is written, the vault's copy is checked against the one this
   device last read: if it moved (another device, Obsidian), ours is
   written beside it as a conflict copy, never over it.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var Store = global.ClosetStore;
  var Schema = global.ClosetSchema;
  var GitHub = global.ClosetGitHub;
  var Archive = global.ClosetArchive;

  var LS_TOKEN = 'closet.console.token';     /* shared with /admin/ */
  var LS_CONSOLE = 'closet.console.config';  /* shared with /admin/ */
  var LS_VAULT = 'closet.vault.config';

  var RETRIES = 3;

  /* ---------------- configuration ---------------- */

  function readJson(storage, key) {
    try { return JSON.parse(storage.getItem(key) || 'null') || {}; }
    catch (e) { return {}; }
  }

  /* { site: 'owner/repo', vault: 'owner/repo' | '', branch } */
  function config() {
    var saved = readJson(localStorage, LS_VAULT);
    var con = readJson(localStorage, LS_CONSOLE);
    var site = saved.site ||
      (con.owner && con.repo ? con.owner + '/' + con.repo : 'sudotman/closet');
    return {
      site: site,
      vault: saved.vault || '',
      branch: saved.branch || con.branch || 'main'
    };
  }

  function setConfig(next) {
    var merged = Object.assign(config(), next || {});
    merged.vault = String(merged.vault || '').trim();
    try { localStorage.setItem(LS_VAULT, JSON.stringify(merged)); } catch (e) {}
    return merged;
  }

  function token() {
    try {
      return sessionStorage.getItem(LS_TOKEN) || localStorage.getItem(LS_TOKEN) || '';
    } catch (e) { return ''; }
  }

  function setToken(value, remember) {
    try {
      sessionStorage.removeItem(LS_TOKEN);
      localStorage.removeItem(LS_TOKEN);
      if (value) (remember ? localStorage : sessionStorage).setItem(LS_TOKEN, value);
    } catch (e) {}
  }

  function signedIn() { return !!token(); }

  function clientFor(slug) {
    var t = token();
    var parts = String(slug || '').split('/');
    if (!t || !GitHub || parts.length !== 2) return null;
    return new GitHub.Client({
      owner: parts[0], repo: parts[1], branch: config().branch, token: t
    });
  }

  /* The repos a push goes to, each with the rule for what it takes. */
  function targets() {
    var cfg = config();
    var list = [{
      name: 'site',
      slug: cfg.site,
      client: clientFor(cfg.site),
      accepts: Schema.isPublic
    }];
    if (cfg.vault) {
      list.unshift({
        name: 'vault',
        slug: cfg.vault,
        client: clientFor(cfg.vault),
        accepts: function () { return true; }
      });
    }
    return list;
  }

  /* A vault that turns out to be public is refused outright \u2014 that is
     the one misconfiguration that would leak everything. */
  function checkVault(force) {
    var cfg = config();
    if (!cfg.vault) return Promise.resolve(null);
    var key = 'private:' + cfg.vault;
    return Store.meta.get(key).then(function (cached) {
      if (!force && cached === true) return true;
      var c = clientFor(cfg.vault);
      if (!c) throw new Error('Sign in to use the vault.');
      return c.verify().then(function (info) {
        return Store.meta.set(key, !!info.private).then(function () {
          if (!info.private) {
            throw new Error(cfg.vault + ' is public. A vault must be a private repository.');
          }
          return true;
        });
      });
    });
  }

  /* ---------------- reading ---------------- */

  function readRepo(slug) {
    var c = clientFor(slug);
    if (c) return c.readArchive().then(function (snapshot) { return snapshot.rows; });
    if (slug !== config().site) return Promise.resolve([]);
    var base = String(global.CLOSET_BASE || '.').replace(/\/$/, '') + '/';
    return Archive.fetch(base).then(function (snapshot) { return snapshot.rows; });
  }

  /* ---------------- pull ----------------
     Merge both repos into the local copy. Entries changed here and
     not yet pushed are left alone. */

  function pull(opts) {
    opts = opts || {};
    var cfg = config();
    var site = clientFor(cfg.site);
    var vault = vaultClient();
    var key = opts.scope === 'canvas' ? 'canvasPulledHeads' : 'pulledHeads';

    return (vault ? checkVault() : Promise.resolve()).then(function () {
      return Promise.all([site && site.headSha(), vault && vault.headSha(), Store.meta.get(key)]);
    }).then(function (heads) {
      var stamp = site && JSON.stringify([cfg.site, cfg.vault, cfg.branch, heads[0], heads[1]]);
      if (opts.changedOnly && stamp && stamp === heads[2]) return null;
      if (opts.onWork) opts.onWork();

      var reads = [site ? site.readArchive(heads[0]).then(function (snapshot) { return snapshot.rows; }) : readRepo(cfg.site)];
      if (vault) reads.push(vault.readArchive(heads[1]).then(function (snapshot) { return snapshot.rows; }));
      return Promise.all(reads).then(function (res) {
        return mergePull(res, vault, heads[1], key, stamp);
      });
    }).then(function (result) {
      return Store.meta.set('pullCheckedAt', Schema.nowIso()).then(function () { return result; });
    });
  }

  function mergePull(res, vault, head, key, stamp) {
    var remote = new Map();
    res.forEach(function (rows) {
      rows.forEach(function (row, i) {
        Schema.normalise(row, i);
        remote.set(row.id, Schema.newer(remote.get(row.id), row));
      });
    });

    /* Vault order first, then anything only the site still holds. */
    var order = Array.from(new Set(res.slice().reverse().reduce(function (ids, rows) {
      return ids.concat(rows.map(function (row) { return row.id; }));
    }, [])));

    return Store.entries.mergeRemote(remote).then(function (merged) {
      return Store.meta.set('order', order).then(function () {
        return Promise.all([pullSpaces(vault, head), pullListings(vault, head), pullSeen(vault, head)]);
      }).then(function (read) {
        if (stamp && read.every(function (ok) { return ok !== false; })) return Store.meta.set(key, stamp);
      }).then(function () {
        return Store.meta.set('pulledAt', Schema.nowIso());
      }).then(function () {
        return { total: remote.size, updated: merged.updated, removed: merged.removed };
      });
    });
  }

  /* What the vault holds besides entries: its note files with their
     shas (which notes exist, which changed elsewhere), and anything
     waiting in inbox/ (lib/inbox.js turns those into entries). */
  function pullListings(c, head) {
    if (!c) return Promise.resolve();
    return Promise.all([
      c.listTree('notes', head).then(function (list) {
        var map = {};
        list.forEach(function (f) { if (/\.md$/i.test(f.path)) map[f.path] = f.sha; });
        return Store.meta.set('noteFiles', map);
      }),
      c.listDir('inbox', head).then(function (list) {
        return Store.meta.set('inboxFiles', list.filter(function (f) { return f.type === 'file'; })
          .map(function (f) { return { path: f.path, sha: f.sha, size: f.size }; }));
      })
    ]).catch(function (err) { console.warn('[closet] vault listings not read', err); return false; });
  }

  /* ---------------- push ---------------- */

  function blobToBase64(blob) {
    /* No FileReader in a service worker (the extension, in Chrome). */
    if (typeof FileReader === 'undefined') {
      return blob.arrayBuffer().then(function (buf) {
        var bytes = new Uint8Array(buf);
        var bin = '';
        for (var i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return btoa(bin);
      });
    }
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var s = String(reader.result);
        resolve(s.slice(s.indexOf(',') + 1));
      };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(blob);
    });
  }

  /* Every repo file an entry points at, CI's webp sizes included. */
  function filesOf(entry) {
    var d = entry.derived || {};
    var out = [];
    [entry.src, d.hero].forEach(function (p) {
      if (!p || !/^\/?uploads\//.test(p)) return;
      p = String(p).replace(/^\//, '');
      if (p === String(entry.src || '').replace(/^\//, '')) out = out.concat(Schema.mediaPaths(entry));
      else out.push(p);
      (d.srcset || []).forEach(function (w) { out.push(p.replace(/\.[^.]+$/, '') + '@' + w + '.webp'); });
    });
    if (d.favicon && /^\/?uploads\//.test(d.favicon)) out.push(d.favicon.replace(/^\//, ''));
    /* A note of its own is its file: published with the entry, taken
       off the site with it. (A note ON an entry is not the entry's,
       and never leaves the vault.) */
    if (isNoteFile(entry.note)) out.push(String(entry.note).replace(/^\//, ''));
    /* Not d.content, nor its pictures under uploads/content/: an
       archived copy of someone else's article stays in the vault,
       published entry or not. */
    return out;
  }

  function isNoteFile(p) {
    p = String(p || '').replace(/^\//, '');
    return /^notes\/.+\.md$/i.test(p) && p.indexOf('notes/on/') !== 0;
  }
  function isAnnotationFile(p) { return /^notes\/on\/[^/]+\.md$/i.test(String(p || '').replace(/^\//, '')); }

  /* Files only the vault ever receives: an article's text archived
     in the browser at save time (the extension), committed with its
     entry. Only what is staged here; CI writes the rest in place. */
  /* A browser copy of an article: its text, and the pictures the
     extension fetched in the tab and staged beside it
     (uploads/content/<id>/, CI's own naming). Only staged pictures
     are named; ones CI copied are already in the repo. */
  function vaultFilesOf(entry, staged) {
    var d = entry.derived || {};
    var p = d.content && d.contentFrom === 'browser' ? String(d.content).replace(/^\//, '') : '';
    if (!p || !/^content\//.test(p)) return [];
    var out = [p];
    if (staged && entry.id) {
      var dir = 'uploads/content/' + entry.id + '/';
      staged.forEach(function (v, path) { if (String(path).indexOf(dir) === 0) out.push(path); });
    }
    return out;
  }

  /* Bytes for every file the accepted entries point at that the
     target does not already have: from the local outbox if staged
     here, otherwise copied across from the other repo \u2014
       to the site:  out of the vault (captured privately, published
                     later)
       to the vault: out of the site (an entry from before the vault
                     existed). The vault is pushed first, so this
                     happens before an unpublish takes the file off
                     the site. */
  function gatherFiles(target, accepted, staged, vaultClient, siteClient, head) {
    var paths = new Set();
    var parts = new Map();
    var required = new Set();
    accepted.forEach(function (entry) {
      filesOf(entry).forEach(function (p) { paths.add(p); });
      var p = String(entry.src || '').replace(/^\//, '');
      var local = staged.get(p);
      var names = Schema.mediaPaths(entry);
      if (names.length > 1) names.forEach(function (name) { required.add(name); });
      if (local && names.length > 1) names.forEach(function (name, i) {
        var start = i * Schema.MEDIA_PART_BYTES;
        parts.set(name, local.blob.slice(start, start + Schema.MEDIA_PART_BYTES));
      });
      if (target.name === 'vault') vaultFilesOf(entry, staged).forEach(function (name) {
        if (staged.has(name)) paths.add(name);
      });
    });

    var from = target.name === 'site' ? vaultClient : siteClient;
    return Promise.all(Array.from(paths, function (path) {
      var blob = parts.get(path) || (staged.get(path) || {}).blob;
      if (blob) return { path: path, loadBase64: function () { return blobToBase64(blob); } };
      if (!from || from === target.client) return null;
      return target.client.exists(path, head).then(function (have) {
        if (have) return null;
        return { path: path, optional: !required.has(path), loadBase64: function () {
          return from.readRaw(path).then(function (held) { return held ? blobToBase64(held) : null; });
        } };
      });
    })).then(function (files) { return files.filter(Boolean); });
  }

  /* Apply `changed` onto one repo's entries.json and commit, retrying
     from a fresh read if the branch moves underneath. */
  function pushTo(target, changed, staged, vaultClient, opts) {
    opts = opts || {};
    var c = target.client;
    /* Files that go with this commit whatever the entries do: notes
       on entries, and inbox files now entries (vault only). */
    var extra = target.name === 'vault' ? (opts.extra || []) : [];
    var branch = config().branch;
    var accepted = changed.filter(function (e) { return !e.__deleted && target.accepts(e); });
    var withdrawn = changed.filter(function (e) { return e.__deleted || !target.accepts(e); });

    function attempt(n) {
      return (opts.head ? Promise.resolve(opts.head) : c.headSha(branch)).then(function (head) {
        return c.readArchive(head).then(function (snapshot) {
          /* A new vault starts as a copy of the public archive. */
          if (snapshot.files.size || target.name !== 'vault') return snapshot;
          return readRepo(config().site).then(function (seed) {
            snapshot.rows = seed.map(function (row, i) { return Schema.normalise(row, i); });
            return snapshot;
          });
        }).then(function (snapshot) {
          var rows = snapshot.rows.map(Schema.normalise);
          var index = new Map(rows.map(function (r, i) { return [r.id, i]; }));

          accepted.forEach(function (e) {
            var clean = Schema.compact(e);
            if (index.has(e.id)) {
              var i = index.get(e.id);
              rows[i] = Schema.withFresherDerived(clean, rows[i]);
            } else {
              rows.push(clean);
            }
          });
          var drop = new Set(withdrawn.map(function (e) { return e.id; }));
          var dropped = rows.filter(function (r) { return drop.has(r.id); });
          rows = rows.filter(function (r) { return !drop.has(r.id); });

          /* The console can reorder; nothing else touches order. */
          if (opts.order && opts.order.length) {
            var rank = new Map(opts.order.map(function (id, i) { return [id, i]; }));
            var was = new Map(rows.map(function (r, i) { return [r.id, i]; }));
            rows.sort(function (a, b) {
              var ra = rank.has(a.id) ? rank.get(a.id) : Infinity;
              var rb = rank.has(b.id) ? rank.get(b.id) : Infinity;
              if (ra !== rb) return ra < rb ? -1 : 1;
              return was.get(a.id) - was.get(b.id);
            });
          }

          var archiveChanges = Archive.plan(snapshot, rows.map(Schema.compact));
          var fileEdits = accepted.some(function (e) {
            return staged.has(String(e.src || '').replace(/^\//, '')) ||
              filesOf(e).concat(vaultFilesOf(e, staged)).some(function (p) { return staged.has(p); });
          });
          if (!archiveChanges.length && !extra.length && !fileEdits) return { commit: null, entries: 0, files: 0 };

          /* Unpublishing takes the entry's files off the public site
             too, unless something still published uses them. */
          var stillUsed = new Set();
          rows.forEach(function (r) { filesOf(r).forEach(function (p) { stillUsed.add(p); }); });
          var orphans = [];
          dropped.forEach(function (r) {
            filesOf(r).forEach(function (p) {
              if (!stillUsed.has(p) && orphans.indexOf(p) < 0) orphans.push(p);
            });
          });
          var gone = orphans.concat(extra.filter(function (f) { return f.remove; }).map(function (f) { return f.path; }));
          var removals = Promise.all(gone.map(function (p) {
            return c.exists(p, head).then(function (yes) { return yes ? { path: p, remove: true } : null; });
          }));
          var adds = Promise.all(extra.filter(function (f) { return !f.remove; }).map(function (f) {
            return blobToBase64(f.blob).then(function (b64) { return { path: f.path, base64: b64 }; });
          }));

          return Promise.all([gatherFiles(target, accepted, staged, vaultClient, opts.siteClient, head), removals, adds]).then(function (r) {
            var files = r[0].concat(r[1].filter(Boolean), r[2]);
            if (!files.length && !archiveChanges.length) return { commit: null, entries: 0, files: 0 };
            var n = accepted.length + withdrawn.length;
            return c.commitFiles({
              message: 'closet: ' + (n ? n + (n === 1 ? ' change' : ' changes') : 'notes') +
                (files.length ? ', ' + files.length + (files.length === 1 ? ' file' : ' files') : ''),
              branch: branch,
              expectHeadSha: head,
              files: files.concat(archiveChanges)
            }).then(function (commit) {
              return { commit: commit ? commit.sha : null, entries: n, files: files.length };
            });
          });
        });
      }).catch(function (err) {
        /* 409: moved before we started. 422: moved before the ref
           update ("not a fast forward"). The vault must also recheck notes. */
        if (err.status === 409 || err.status === 422) {
          if (opts.head) err.recheckNotes = true;
          else if (n < RETRIES) return attempt(n + 1);
        }
        throw err;
      });
    }
    return attempt(1);
  }

  /* opts.order: the full id order to write (the console's reorder). */
  function push(opts) {
    var progress = { conflicts: 0 };
    function attempt(n) {
      return pushAttempt(opts || {}, progress).catch(function (err) {
        if (err.recheckNotes && n < RETRIES) return attempt(n + 1);
        throw err;
      });
    }
    return attempt(1);
  }

  function pushAttempt(opts, progress) {
    if (!signedIn()) return Promise.reject(new Error('Not signed in.'));
    var list = targets();
    var vault = list.filter(function (t) { return t.name === 'vault'; })[0] || null;
    var site = list.filter(function (t) { return t.name === 'site'; })[0] || null;

    var head;
    function snapshot() {
      return Promise.all([
        Store.entries.dirty().then(function (rows) { return rows.filter(function (e) { return !e.__draft; }); }),
        Store.blobs.all(),
        Store.meta.get('vaultRemovals', [])
      ]);
    }
    function checkNotes(res, pass) {
      return settleNotes(res[0], res[1], vault.client, head).then(function (count) {
        progress.conflicts += count;
        if (!count) return res;
        if (pass >= RETRIES) throw new Error('notes are still changing during sync');
        return snapshot().then(function (latest) { return checkNotes(latest, pass + 1); });
      });
    }

    return snapshot().then(function (res) {
      var hasFiles = res[1].some(function (blob) { return isAnnotationFile(blob.path); });
      if (!vault || (!res[0].length && !hasFiles && !res[2].length && !opts.order)) return res;
      return checkVault().then(function () { return vault.client.headSha(config().branch); })
        .then(function (sha) {
          head = sha;
          return checkNotes(res, 1);
        });
    }).then(function (res) {
      var dirty = res[0];
      var staged = new Map(res[1].map(function (b) { return [String(b.path).replace(/^\//, ''), b]; }));
      /* Notes on entries, and inbox files already made into entries:
         they ride along with the vault's commit. */
      var extra = !vault ? [] : res[1].filter(function (b) { return isAnnotationFile(b.path); })
        .map(function (b) { return { path: String(b.path).replace(/^\//, ''), blob: b.blob }; })
        .concat(res[2].map(function (p) { return { path: p, remove: true }; }));
      if (!dirty.length && !opts.order && !extra.length) return { pushed: 0, localOnly: 0 };

      /* Without a vault there is nowhere private to put these. They
         stay dirty and stay here. A delete always goes, so the site
         loses its copy if it had one. */
      var sendable = vault ? dirty : dirty.filter(function (e) {
        return e.__deleted || Schema.isPublic(e);
      });
      var localOnly = dirty.length - sendable.length;
      if (!sendable.length && !opts.order && !extra.length) return { pushed: 0, localOnly: localOnly };

      var sentFiles = new Set();
      sendable.filter(function (e) { return !e.__deleted; }).forEach(function (e) {
        filesOf(e).concat(vault ? vaultFilesOf(e, staged) : []).forEach(function (p) { sentFiles.add(p); });
        if (Schema.mediaPaths(e).length > 1) sentFiles.add(String(e.src).replace(/^\//, ''));
      });
      extra.forEach(function (f) { if (!f.remove) sentFiles.add(f.path); });
      var sentBlobs = Array.from(sentFiles).filter(function (p) { return staged.has(p); });
      var notePaths = sentBlobs.filter(function (p) { return isNoteFile(p) || isAnnotationFile(p); });

      /* Vault first. Remember its note versions even if publishing fails. */
      var results = {};
      return list.reduce(function (chain, target) {
        return chain.then(function () {
          return pushTo(target, sendable, staged, vault && vault.client, {
            order: opts.order, siteClient: site && site.client, extra: extra,
            head: target === vault ? head : null
          }).then(function (result) {
            results[target.name] = result;
            if (target === vault) return rememberNotes(notePaths, staged);
          });
        });
      }, Promise.resolve()).then(function () {
        if (!vault) return rememberNotes(notePaths, staged);
      }).then(function () {
        if (!vault || !res[2].length) return;
        return Store.meta.update('vaultRemovals', function (queued) {
          return (queued || []).filter(function (p) { return res[2].indexOf(p) === -1; });
        });
      }).then(function () {
        return Store.finishPush(sendable, sentBlobs.map(function (p) { return staged.get(p); }));
      }).then(function () {
        return Store.meta.set('pushedAt', Schema.nowIso());
      }).then(function () {
        return { pushed: sendable.length, localOnly: localOnly, results: results, conflicts: progress.conflicts };
      });
    });
  }

  /* ---------------- notes: never write over another version ----------------
     For every note file about to be written, compare the vault's copy
     with the one this device last read (its base). The same, or not
     there: write. Moved: keep both. Ours becomes a new note beside it,
     titled as a conflict; the original keeps the vault's version.
     Resolves to the number of conflicts. */

  function device() {
    var key = 'closet.device';
    var name = '';
    try { name = localStorage.getItem(key) || ''; } catch (e) {}
    if (!name) {
      var ua = (global.navigator && navigator.userAgent) || '';
      name = /iPhone/.test(ua) ? 'iphone' : /iPad/.test(ua) ? 'ipad' : /Android/.test(ua) ? 'android'
        : /Mac/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'windows' : /Linux/.test(ua) ? 'linux' : 'device';
      name += '-' + Math.random().toString(36).slice(2, 5);
      try { localStorage.setItem(key, name); } catch (e) {}
    }
    return name;
  }

  function settleNotes(dirty, blobs, client, head) {
    var Notes = global.ClosetNotes;
    if (!Notes || !client) return Promise.resolve(0);
    var owned = new Map();
    dirty.forEach(function (e) { if (!e.__deleted && isNoteFile(e.note)) owned.set(String(e.note).replace(/^\//, ''), e); });
    var writing = blobs.filter(function (b) {
      var p = String(b.path).replace(/^\//, '');
      return isAnnotationFile(p) || owned.has(p);
    });
    if (!writing.length) return Promise.resolve(0);

    return Promise.all([client.listTree('notes', head), Notes.bases()]).then(function (r) {
      var remote = new Map(r[0].map(function (f) { return [f.path, f.sha]; }));
      var base = r[1];
      var taken = new Set(remote.keys());
      blobs.forEach(function (b) { taken.add(String(b.path).replace(/^\//, '')); });
      var clashes = 0;
      return writing.reduce(function (chain, blob) {
        return chain.then(function () {
          var path = String(blob.path).replace(/^\//, '');
          var sha = remote.get(path);
          if (!sha || sha === base[path]) return;
          return blob.blob.arrayBuffer().then(Notes.gitSha).then(function (stagedSha) {
            /* A previous push may have committed these bytes before failing. */
            if (sha === stagedSha) return;
            return keepBoth(blob, owned, taken, client, Notes, head, sha).then(function (kept) {
              if (!kept) {
                var err = new Error('note changed locally during sync');
                err.recheckNotes = true;
                throw err;
              }
              clashes++;
            });
          });
        });
      }, Promise.resolve()).then(function () { return clashes; });
    });
  }

  function keepBoth(b, owned, taken, client, Notes, head, sha) {
    var p = String(b.path).replace(/^\//, '');
    var mine = owned.get(p);
    var onId = Notes.annotationOf(p);
    var when = Schema.nowIso().slice(0, 16).replace('T', ' ').replace(':', '-');
    var stemName = Notes.stem(p) + ' (conflict ' + device() + ' ' + when + ')';
    var copy = 'notes/' + stemName + '.md';
    for (var i = 2; taken.has(copy); i++) copy = 'notes/' + stemName + ' ' + i + '.md';
    taken.add(copy);

    return b.blob.text().then(function (ours) {
      var body = onId ? ours.replace(/\s*$/, '') + '\n\non [[' + onId + ']]\n' : ours;
      var now = Schema.nowIso();
      var entry = {
        id: Notes.idForPath(copy),
        type: 'text',
        title: (onId ? 'note on ' + onId : Schema.entryTitle(mine || {})) + ' (conflict, ' + device() + ')',
        text: Notes.preview(body),
        note: copy,
        tags: mine ? (mine.tags || []).slice() : [],
        public: false,
        created: now,
        updated: now,
        source: 'conflict',
        derived: { kind: 'note', conflictOf: onId || (mine && mine.id) || '' },
        __dirty: true
      };
      var blob = new Blob([body], { type: 'text/markdown' });
      var copyBlob = { path: copy, blob: blob, mime: 'text/markdown', size: blob.size };
      return client.readRaw(p, head).then(function (theirs) {
        if (!theirs) throw new Error('could not read the note at the checked revision');
        return theirs.text();
      }).then(function (text) {
        var original = mine && Object.assign({}, mine, {
          text: Notes.preview(text),
          derived: Object.assign({}, mine.derived, { noteSha: sha })
        });
        return Store.keepNoteConflict(b, mine, copyBlob, entry, original).then(function (kept) {
          if (!kept) return false;
          return Promise.all([Notes.keep(p, text, sha), Notes.setBase(p, sha)])
            .then(function () { return true; });
        });
      });
    });
  }

  /* After a push: the versions just written are the base for the next
     edit, and the cache holds them under their real sha. */
  function rememberNotes(paths, staged) {
    var Notes = global.ClosetNotes;
    if (!Notes || !paths.length) return Promise.resolve();
    return paths.reduce(function (chain, p) {
      return chain.then(function () {
        var row = staged.get(p);
        return row.blob.arrayBuffer().then(function (buf) {
          return Notes.gitSha(buf).then(function (sha) {
            return Notes.setBase(p, sha)
              .then(function () { return Notes.keep(p, new TextDecoder().decode(buf), sha); })
              .then(function () {
                return Store.meta.update('noteFiles', function (files) {
                  files = files || {};
                  files[p] = sha;
                  return files;
                });
              });
          });
        });
      });
    }, Promise.resolve());
  }

  /* Paths to delete from the vault on the next push (inbox files once
     they are entries; a note on an entry that is gone). */
  function removeLater(paths) {
    return Store.meta.update('vaultRemovals', function (list) {
      list = list || [];
      (paths || []).forEach(function (p) { if (list.indexOf(p) === -1) list.push(p); });
      return list;
    });
  }

  /* This check uses the outbox only. In particular, private work on
     a site-only account and blank drafts cannot start a sync. */
  function pendingWork() {
    var hasVault = !!config().vault;
    return Promise.all([
      Store.entries.dirty(),
      hasVault ? pendingFiles() : 0,
      hasVault ? Store.meta.get('spaces', null) : null,
      hasVault ? Store.meta.get('seen', null) : null
    ]).then(function (r) {
      var dirty = r[0].filter(function (e) { return !e.__draft; });
      var localOnly = hasVault ? 0 : dirty.filter(function (e) { return !e.__deleted && !Schema.isPublic(e); }).length;
      /* Seen-state waits a while, so browsing is one commit, not one
         per card (each commit makes the next pull read everything). */
      var seen = !!(r[3] && r[3].dirty && Date.now() - (r[3].since || 0) > SEEN_WAIT);
      return { push: dirty.length > localOnly || r[1] > 0, spaces: !!(r[2] && r[2].dirty), seen: seen, localOnly: localOnly };
    });
  }

  /* Pull before pushing when GitHub has changed. A quiet check with
     unchanged refs and an empty outbox stops here. */
  function sync(opts) {
    opts = opts || {};
    return pull(opts).then(function (pulled) {
      return pendingWork().then(function (pending) {
        if (!pulled && (pending.push || pending.spaces) && opts.onWork) opts.onWork();
        var spacesJob = pending.spaces && !pulled ? pushSpaces() : null;
        return Promise.resolve(spacesJob).then(function () {
          /* Seen-state is merged on pull, so it is pushed either way. */
          return pending.seen ? pushSeen().catch(function (err) { console.warn('[closet] seen not pushed', err); }) : null;
        }).then(function () {
          return pending.push ? push() : { pushed: 0, localOnly: pending.localOnly };
        }).then(function (pushed) {
          return { pulled: pulled, pushed: pushed, changed: !!(pulled || pending.push || spacesJob) };
        });
      });
    });
  }

  /* ---------------- status ---------------- */

  function pendingFiles() {
    return Promise.all([Store.blobs.paths(), Store.meta.get('vaultRemovals', [])]).then(function (r) {
      return new Set(r[0].filter(isAnnotationFile).concat(r[1])).size;
    });
  }

  function status() {
    return Promise.all([Store.entries.all(), pendingFiles()]).then(function (r) {
      var all = r[0];
      var cfg = config();
      var dirty = all.filter(function (e) { return e.__dirty; });
      return Promise.all([Store.meta.get('pushedAt'), Store.meta.get('pulledAt')])
        .then(function (t) {
          return {
            signedIn: signedIn(),
            config: cfg,
            total: all.length,
            dirty: dirty.length + r[1],
            /* Private and unpushable: no vault to receive them. */
            localOnly: cfg.vault ? 0 : dirty.filter(function (e) {
              return !e.__deleted && !Schema.isPublic(e);
            }).length + r[1],
            storageUnprotected: Store.persistent() === false,
            pushedAt: t[0] || null,
            pulledAt: t[1] || null
          };
        });
    });
  }

  /* Mark an entry as changed here and owed to GitHub. */
  function touch(entry) {
    entry.updated = Schema.nowIso();
    entry.__dirty = true;
    return Store.entries.put(entry);
  }

  /* Delete everywhere: a tombstone the next push carries out, with
     any file nothing else uses. (One that never left this browser
     makes no commit \u2014 neither repo has anything to drop.) */
  function remove(entry) {
    return Store.entries.get(entry.id).then(function (held) {
      var row = held || entry;
      row.__deleted = true;
      row.__dirty = true;
      row.updated = Schema.nowIso();
      return Store.entries.put(row);
    });
  }

  function vaultClient() {
    var cfg = config();
    return cfg.vault ? clientFor(cfg.vault) : null;
  }

  /* ---------------- private files ----------------
     Read straight from the vault, for what the public site does not
     serve: private images, archived article text, the full search
     index. Null when there is no vault or the file is not there. */
  function readPrivate(path) {
    var c = vaultClient();
    if (!c || !signedIn()) return Promise.resolve(null);
    return c.readRaw(String(path).replace(/^\//, ''));
  }

  /* ---------------- spaces ----------------
     Saved searches. They live in the vault as spaces.json \u2014 private,
     because what you search for says a lot \u2014 and in this browser
     when there is no vault. */

  var SPACES = 'spaces.json';

  function cleanSpaces(list) {
    return (list || []).filter(function (s) { return s && s.name && s.query; }).map(function (s) {
      var out = { name: String(s.name), query: String(s.query) };
      if (s.pinned) out.pinned = true;
      if (s.offline) out.offline = true;
      return out;
    });
  }

  function spaces() {
    return Store.meta.get('spaces', null).then(function (row) {
      return cleanSpaces(row && row.list);
    });
  }

  function pullSpaces(c, head) {
    if (!c) return Promise.resolve();
    return Store.meta.get('spaces', null).then(function (row) {
      if (row && row.dirty) return pushSpaces();
      return c.readFile(SPACES, head).then(function (file) {
        if (!file) return;
        var parsed = JSON.parse(file.text);
        return Store.meta.set('spaces', { list: cleanSpaces(parsed.spaces || parsed), dirty: false });
      });
    }).catch(function (err) { console.warn('[closet] spaces not read', err); return false; });
  }

  function pushSpaces() {
    var c = vaultClient();
    if (!c || !signedIn()) return Promise.resolve({ pushed: false });
    return spaces().then(function (list) {
      var text = JSON.stringify({ spaces: list }, null, 2) + '\n';
      function attempt(n) {
        return c.commitFiles({
          message: 'closet: spaces',
          files: [{ path: SPACES, text: text }]
        }).catch(function (err) {
          if ((err.status === 409 || err.status === 422) && n < RETRIES) return attempt(n + 1);
          throw err;
        });
      }
      return attempt(1).then(function () {
        return Store.meta.set('spaces', { list: list, dirty: false });
      }).then(function () { return { pushed: true }; });
    });
  }

  /* Replace the list; pushed to the vault when there is one. */
  function setSpaces(list) {
    var clean = cleanSpaces(list);
    return Store.meta.set('spaces', { list: clean, dirty: true }).then(function () {
      if (!vaultClient() || !signedIn()) return { pushed: false, list: clean };
      return pushSpaces().then(function (r) { r.list = clean; return r; });
    });
  }

  /* ---------------- seen ----------------
     What Resurface and triage have shown you, so every device agrees:
     seen.json in the vault (private, like spaces.json), this browser's
     meta store otherwise. Two devices merge, never overwrite: the
     later time wins for each entry, and a triage choice is kept. CI
     ignores the file (enrich.yml runs on entries and notes only).

       { "seen":    { "<id>": <ms>, \u2026 },     last shown in Resurface
         "opened":  { "<id>": <ms>, \u2026 },     last opened in the detail view
         "triaged": { "<id>": "keep" | "someday", \u2026 } } */

  var SEEN = 'seen.json';
  var SEEN_WAIT = 10 * 60000;

  function cleanSeen(x) {
    x = x || {};
    var out = { seen: {}, opened: {}, triaged: {} };
    ['seen', 'opened'].forEach(function (k) {
      Object.keys(x[k] || {}).forEach(function (id) { var t = +x[k][id]; if (t > 0) out[k][id] = t; });
    });
    Object.keys(x.triaged || {}).forEach(function (id) {
      if (x.triaged[id] === 'keep' || x.triaged[id] === 'someday') out.triaged[id] = x.triaged[id];
    });
    return out;
  }

  /* b over a: later times win; b's triage choice wins (it is newer). */
  function mergeSeen(a, b) {
    var out = cleanSeen(a);
    b = cleanSeen(b);
    ['seen', 'opened'].forEach(function (k) {
      Object.keys(b[k]).forEach(function (id) { if (!(out[k][id] >= b[k][id])) out[k][id] = b[k][id]; });
    });
    Object.keys(b.triaged).forEach(function (id) { out.triaged[id] = b.triaged[id]; });
    return out;
  }

  function seenState() {
    return Store.meta.get('seen', null).then(function (row) { return cleanSeen(row && row.state); });
  }

  /* kind: 'seen' | 'opened' (value: now), or 'triaged' (value: choice). */
  function markSeen(id, kind, value) {
    if (!id) return Promise.resolve();
    return Store.meta.get('seen', null).then(function (row) {
      var state = cleanSeen(row && row.state);
      var patch = { seen: {}, opened: {}, triaged: {} };
      patch[kind][id] = kind === 'triaged' ? value : Date.now();
      var since = row && row.dirty && row.since ? row.since : Date.now();
      return Store.meta.set('seen', { state: mergeSeen(state, patch), dirty: true, since: since });
    });
  }

  function pullSeen(c, head) {
    if (!c) return Promise.resolve();
    return Promise.all([Store.meta.get('seen', null), c.readFile(SEEN, head)]).then(function (r) {
      var local = r[0] || { state: cleanSeen(null), dirty: false };
      var state = cleanSeen(local.state);
      if (!r[1]) {
        var any = Object.keys(state.seen).length + Object.keys(state.triaged).length > 0;
        return Store.meta.set('seen', { state: state, dirty: !!local.dirty || any, since: local.since || 0 });
      }
      /* Local choices are newer than what was pushed before them. */
      var merged = mergeSeen(JSON.parse(r[1].text), state);
      return Store.meta.set('seen', { state: merged, dirty: !!local.dirty, since: local.since || 0 });
    }).catch(function (err) { console.warn('[closet] seen not read', err); return false; });
  }

  function pushSeen() {
    var c = vaultClient();
    if (!c || !signedIn()) return Promise.resolve({ pushed: false });
    function attempt(n) {
      return Promise.all([seenState(), c.readFile(SEEN)]).then(function (r) {
        var merged = r[1] ? mergeSeen(JSON.parse(r[1].text), r[0]) : r[0];
        return c.commitFiles({
          message: 'closet: seen',
          files: [{ path: SEEN, text: JSON.stringify(merged) + '\n' }]
        }).then(function () { return merged; });
      }).catch(function (err) {
        if ((err.status === 409 || err.status === 422) && n < RETRIES) return attempt(n + 1);
        throw err;
      });
    }
    return attempt(1).then(function (merged) {
      /* Anything marked while the push ran stays dirty. */
      return seenState().then(function (now) {
        var same = JSON.stringify(mergeSeen(merged, now)) === JSON.stringify(merged);
        return Store.meta.set('seen', { state: mergeSeen(merged, now), dirty: !same, since: same ? 0 : Date.now() });
      });
    }).then(function () { return { pushed: true }; });
  }

  var api = {
    config: config,
    setConfig: setConfig,
    token: token,
    setToken: setToken,
    signedIn: signedIn,
    clientFor: clientFor,
    checkVault: checkVault,
    readRepo: readRepo,
    pull: pull,
    push: push,
    sync: sync,
    status: status,
    pendingFiles: pendingFiles,
    pendingWork: pendingWork,
    touch: touch,
    remove: remove,
    filesOf: filesOf,
    vaultFilesOf: vaultFilesOf,
    vaultClient: vaultClient,
    readPrivate: readPrivate,
    removeLater: removeLater,
    isNoteFile: isNoteFile,
    isAnnotationFile: isAnnotationFile,
    spaces: spaces,
    setSpaces: setSpaces,
    seenState: seenState,
    markSeen: markSeen
  };

  global.ClosetVault = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
