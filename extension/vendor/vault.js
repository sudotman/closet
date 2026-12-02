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
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var Store = global.ClosetStore;
  var Schema = global.ClosetSchema;
  var GitHub = global.ClosetGitHub;

  var LS_TOKEN = 'closet.console.token';     /* shared with /admin/ */
  var LS_CONSOLE = 'closet.console.config';  /* shared with /admin/ */
  var LS_VAULT = 'closet.vault.config';

  var FILE = 'entries.json';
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

  function parseRows(text) {
    var json = JSON.parse(text);
    return Array.isArray(json) ? json : json.root || [];
  }

  function serialise(rows, originalText) {
    var compacted = rows.map(Schema.compact);
    var wrapped = true;
    try { wrapped = !Array.isArray(JSON.parse(originalText)); } catch (e) {}
    return JSON.stringify(wrapped ? { root: compacted } : compacted, null, 2) + '\n';
  }

  /* One repo's entries.json, via the API when signed in, or the
     published copy when not (site only). */
  function readRepo(slug) {
    var c = clientFor(slug);
    if (c) {
      return c.readFile(FILE).then(function (file) {
        return file ? parseRows(file.text) : [];
      });
    }
    if (slug !== config().site) return Promise.resolve([]);
    return fetch((global.CLOSET_BASE || '') + '/' + FILE, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(parseRows);
  }

  /* ---------------- pull ----------------
     Merge both repos into the local copy. Entries changed here and
     not yet pushed are left alone. */

  function pull() {
    var cfg = config();
    var reads = [readRepo(cfg.site)];
    if (cfg.vault && signedIn()) reads.push(checkVault().then(function () { return readRepo(cfg.vault); }));

    return Promise.all(reads).then(function (res) {
      var remote = new Map();
      res.forEach(function (rows) {
        rows.forEach(function (row, i) {
          Schema.normalise(row, i);
          remote.set(row.id, Schema.newer(remote.get(row.id), row));
        });
      });

      /* The archive's own order \u2014 vault first, then anything only the
         site has \u2014 so the canvas can show it as entered. */
      var order = [];
      var seenIds = new Set();
      res.slice().reverse().forEach(function (rows) {
        rows.forEach(function (row) {
          if (!seenIds.has(row.id)) { seenIds.add(row.id); order.push(row.id); }
        });
      });

      return Store.entries.all().then(function (local) {
        var mine = new Map(local.map(function (e) { return [e.id, e]; }));
        var writes = [];
        remote.forEach(function (row, id) {
          var held = mine.get(id);
          if (held && held.__dirty) return;
          writes.push(row);
        });
        var removals = local.filter(function (e) {
          return !e.__dirty && !remote.has(e.id);
        });
        return Store.entries.bulkPut(writes)
          .then(function () {
            return Promise.all(removals.map(function (e) { return Store.entries.remove(e.id); }));
          })
          .then(function () { return Store.meta.set('order', order); })
          .then(function () { return pullSpaces(); })
          .then(function () { return Store.meta.set('pulledAt', Schema.nowIso()); })
          .then(function () {
            return { total: remote.size, updated: writes.length, removed: removals.length };
          });
      });
    });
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
      out.push(p);
      (d.srcset || []).forEach(function (w) { out.push(p.replace(/\.[^.]+$/, '') + '@' + w + '.webp'); });
    });
    if (d.favicon && /^\/?uploads\//.test(d.favicon)) out.push(d.favicon.replace(/^\//, ''));
    /* Not d.content, nor its pictures under uploads/content/: an
       archived copy of someone else's article stays in the vault,
       published entry or not. */
    return out;
  }

  /* Files only the vault ever receives: an article's text archived
     in the browser at save time (the extension), committed with its
     entry. Only what is staged here; CI writes the rest in place. */
  function vaultFilesOf(entry) {
    var d = entry.derived || {};
    var p = d.content && d.contentFrom === 'browser' ? String(d.content).replace(/^\//, '') : '';
    return p && /^content\//.test(p) ? [p] : [];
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
  function gatherFiles(target, accepted, staged, vaultClient, siteClient) {
    var paths = [];
    accepted.forEach(function (e) {
      filesOf(e).forEach(function (p) { if (paths.indexOf(p) < 0) paths.push(p); });
    });
    var own = [];
    if (target.name === 'vault') {
      accepted.forEach(function (e) {
        vaultFilesOf(e).forEach(function (p) { if (staged.has(p) && own.indexOf(p) < 0) own.push(p); });
      });
    }

    var mine = Promise.all(own.map(function (path) {
      return blobToBase64(staged.get(path).blob).then(function (b64) { return { path: path, base64: b64 }; });
    }));

    return Promise.all([mine, Promise.all(paths.map(function (path) {
      var local = staged.get(path);
      if (local) {
        return blobToBase64(local.blob).then(function (b64) { return { path: path, base64: b64 }; });
      }
      var from = target.name === 'site' ? vaultClient : siteClient;
      if (!from || from === target.client) return null;
      return target.client.exists(path).then(function (have) {
        if (have) return null;
        return from.readBase64(path).then(function (b64) {
          return b64 ? { path: path, base64: b64 } : null;
        });
      });
    }))]).then(function (r) { return r[0].concat(r[1].filter(Boolean)); });
  }

  /* Apply `changed` onto one repo's entries.json and commit, retrying
     from a fresh read if the branch moves underneath. */
  function pushTo(target, changed, staged, vaultClient, opts) {
    opts = opts || {};
    var c = target.client;
    var branch = config().branch;
    var accepted = changed.filter(function (e) { return !e.__deleted && target.accepts(e); });
    var withdrawn = changed.filter(function (e) { return e.__deleted || !target.accepts(e); });

    function attempt(n) {
      return c.headSha(branch).then(function (head) {
        return c.readFile(FILE, head).then(function (file) {
          /* A new vault starts as a copy of the site, so it holds
             everything from its first push. (Their images stay on the
             site, where they are already public.) */
          if (file || target.name !== 'vault') return { file: file, seed: null };
          return readRepo(config().site).then(function (seed) { return { file: null, seed: seed }; });
        }).then(function (got) {
          var file = got.file;
          var original = file ? file.text : '{"root":[]}';
          var rows = got.seed
            ? got.seed.map(function (r, i) { return Schema.compact(Schema.normalise(r, i)); })
            : parseRows(original);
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

          var text = serialise(rows, original);
          if (text === original) return { commit: null, entries: 0, files: 0 };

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
          var removals = Promise.all(orphans.map(function (p) {
            return c.exists(p, head).then(function (yes) { return yes ? { path: p, remove: true } : null; });
          }));

          return Promise.all([gatherFiles(target, accepted, staged, vaultClient, opts.siteClient), removals]).then(function (r) {
            var files = r[0].concat(r[1].filter(Boolean));
            var n = accepted.length + withdrawn.length;
            return c.commitFiles({
              message: 'closet: ' + n + (n === 1 ? ' change' : ' changes') +
                (files.length ? ', ' + files.length + (files.length === 1 ? ' file' : ' files') : ''),
              branch: branch,
              expectHeadSha: head,
              files: files.concat([{ path: FILE, text: text }])
            }).then(function (commit) {
              return { commit: commit.sha, entries: n, files: files.length };
            });
          });
        });
      }).catch(function (err) {
        /* 409: moved before we started. 422: moved before the ref
           update ("not a fast forward"). Either way, read again. */
        if ((err.status === 409 || err.status === 422) && n < RETRIES) return attempt(n + 1);
        throw err;
      });
    }
    return attempt(1);
  }

  /* opts.order: the full id order to write (the console's reorder). */
  function push(opts) {
    opts = opts || {};
    if (!signedIn()) return Promise.reject(new Error('Not signed in.'));
    var list = targets();
    var vault = list.filter(function (t) { return t.name === 'vault'; })[0] || null;
    var site = list.filter(function (t) { return t.name === 'site'; })[0] || null;

    return checkVault().then(function () {
      return Promise.all([Store.entries.dirty(), Store.blobs.all()]);
    }).then(function (res) {
      var dirty = res[0];
      var staged = new Map(res[1].map(function (b) { return [String(b.path).replace(/^\//, ''), b]; }));
      if (!dirty.length && !opts.order) return { pushed: 0, localOnly: 0 };

      /* Without a vault there is nowhere private to put these. They
         stay dirty and stay here. A delete always goes, so the site
         loses its copy if it had one. */
      var sendable = vault ? dirty : dirty.filter(function (e) {
        return e.__deleted || Schema.isPublic(e);
      });
      var localOnly = dirty.length - sendable.length;
      if (!sendable.length && !opts.order) return { pushed: 0, localOnly: localOnly };

      /* Vault first: if the site commit then fails, nothing published
         exists that the private copy does not have. */
      var results = {};
      return list.reduce(function (p, t) {
        return p.then(function () {
          return pushTo(t, sendable, staged, vault && vault.client, { order: opts.order, siteClient: site && site.client }).then(function (r) {
            results[t.name] = r;
          });
        });
      }, Promise.resolve()).then(function () {
        var gone = sendable.filter(function (e) { return e.__deleted; });
        var kept = sendable.filter(function (e) { return !e.__deleted; });
        kept.forEach(function (e) { delete e.__dirty; });
        var sentFiles = new Set();
        sendable.forEach(function (e) {
          filesOf(e).concat(vault ? vaultFilesOf(e) : []).forEach(function (p) { sentFiles.add(p); });
        });
        return Store.entries.bulkPut(kept)
          .then(function () {
            return Promise.all(gone.map(function (e) { return Store.entries.remove(e.id); }));
          })
          .then(function () {
            return Promise.all(Array.from(sentFiles).filter(function (p) { return staged.has(p); })
              .map(function (p) { return Store.blobs.remove(staged.get(p).path); }));
          })
          .then(function () { return Store.meta.set('pushedAt', Schema.nowIso()); })
          .then(function () {
            return { pushed: sendable.length, localOnly: localOnly, results: results };
          });
      });
    });
  }

  /* Pull first so the local copy reflects what CI wrote. */
  function sync() {
    return pull().then(function (pulled) {
      return push().then(function (pushed) {
        return { pulled: pulled, pushed: pushed };
      });
    });
  }

  /* ---------------- status ---------------- */

  function status() {
    return Store.entries.all().then(function (all) {
      var cfg = config();
      var dirty = all.filter(function (e) { return e.__dirty; });
      return Promise.all([Store.meta.get('pushedAt'), Store.meta.get('pulledAt')])
        .then(function (t) {
          return {
            signedIn: signedIn(),
            config: cfg,
            total: all.length,
            dirty: dirty.length,
            /* Private and unpushable: no vault to receive them. */
            localOnly: cfg.vault ? 0 : dirty.filter(function (e) {
              return !e.__deleted && !Schema.isPublic(e);
            }).length,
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
      return out;
    });
  }

  function spaces() {
    return Store.meta.get('spaces', null).then(function (row) {
      return cleanSpaces(row && row.list);
    });
  }

  function pullSpaces() {
    var c = vaultClient();
    if (!c || !signedIn()) return Promise.resolve();
    return Store.meta.get('spaces', null).then(function (row) {
      if (row && row.dirty) return pushSpaces();
      return c.readFile(SPACES).then(function (file) {
        if (!file) return;
        var parsed = JSON.parse(file.text);
        return Store.meta.set('spaces', { list: cleanSpaces(parsed.spaces || parsed), dirty: false });
      });
    }).catch(function (err) { console.warn('[closet] spaces not read', err); });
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
    touch: touch,
    remove: remove,
    filesOf: filesOf,
    vaultFilesOf: vaultFilesOf,
    vaultClient: vaultClient,
    readPrivate: readPrivate,
    spaces: spaces,
    setSpaces: setSpaces
  };

  global.ClosetVault = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
