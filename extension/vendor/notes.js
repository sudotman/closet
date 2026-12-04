/* ------------------------------------------------------------------
   closet \u00b7 lib/notes.js
   Notes you write, as markdown files in the vault, so the vault is a
   folder Obsidian can open as it is.

     notes/<slug>.md      a note of its own. Its entry keeps the
                          metadata, the path (`note`) and a preview
                          (`text`), so tiles, search and CI work
                          without reading the file. `slug` comes from
                          the title when the note is first saved and
                          is never renamed: links and Obsidian both
                          rely on it.
     notes/on/<id>.md     your note on another entry. Always private:
                          it lives only in the vault, as a file, never
                          on the entry, so publishing the entry never
                          publishes the note.

   A file with no entry (written in Obsidian) gets one, with an id
   worked out from its path, so CI and every device agree on it.

   [[links]] point at anything by id, by title, or by a note's file
   name, Obsidian style: [[title]], [[title|shown as]], [[id]].

   The pure half (paths, previews, ids, links, front matter) also
   runs in CI under require(). The browser half reads and stages
   files, and renders markdown into DOM nodes, never HTML strings.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var Schema = global.ClosetSchema;

  var DIR = 'notes/';
  var ON = 'notes/on/';
  /* How much of a note its entry carries. Short notes fit whole. */
  var PREVIEW = 600;

  function S() { return Schema || (Schema = global.ClosetSchema); }

  /* ---------------- paths ---------------- */

  function clean(p) { return String(p || '').replace(/^\//, ''); }

  function isNote(p) {
    p = clean(p);
    return p.indexOf(DIR) === 0 && p.indexOf(ON) !== 0 && /\.md$/i.test(p);
  }

  function isAnnotation(p) {
    p = clean(p);
    return p.indexOf(ON) === 0 && /\.md$/i.test(p) && p.slice(ON.length).indexOf('/') === -1;
  }

  function annotationPath(id) { return ON + id + '.md'; }

  function annotationOf(path) {
    return isAnnotation(path) ? clean(path).slice(ON.length).replace(/\.md$/i, '') : '';
  }

  function stem(path) {
    var name = clean(path).split('/').pop();
    return name.replace(/\.md$/i, '');
  }

  /* A new note's file, from its title, not taken by anything in `taken`
     (a Set or array of paths). */
  function pathFor(title, taken) {
    var has = taken instanceof Set ? taken : new Set(taken || []);
    var base = S().slugify(title) || 'note';
    var p = DIR + base + '.md';
    for (var i = 2; has.has(p); i++) p = DIR + base + '-' + i + '.md';
    return p;
  }

  /* A short, stable hash (FNV-1a), for ids that must come out the same
   wherever they are worked out. */
  function hash(str) {
    var h = 0x811c9dc5;
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('00000' + h.toString(36)).slice(-6);
  }

  /* The entry id for a file nobody made an entry for. */
  function idForPath(path) {
    return (S().slugify(stem(path)) || 'note').slice(0, 40) + '-' + hash(clean(path)).slice(0, 5);
  }

  /* ---------------- text ---------------- */

  /* Front matter, Obsidian style. Only what closet uses is read:
     tags (a list, inline or one per line) and created. */
  function frontMatter(text) {
    var t = String(text || '').replace(/^\ufeff/, '');
    var m = t.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    if (!m) return { meta: {}, body: t };
    var meta = {};
    var lines = m[1].split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var kv = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
      if (!kv) continue;
      var key = kv[1].toLowerCase();
      var val = kv[2].trim();
      if (!val) {
        var list = [];
        while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
          list.push(lines[++i].replace(/^\s*-\s+/, '').trim());
        }
        meta[key] = list;
      } else if (/^\[.*\]$/.test(val)) {
        meta[key] = val.slice(1, -1).split(',').map(function (x) { return x.trim(); }).filter(Boolean);
      } else {
        meta[key] = val.replace(/^["']|["']$/g, '');
      }
    }
    return { meta: meta, body: t.slice(m[0].length) };
  }

  /* What an entry carries of a note: all of it when short, else the
     opening, cut at a word. */
  function preview(body) {
    var t = frontMatter(body).body.replace(/\r/g, '').trim();
    if (t.length <= PREVIEW) return t;
    var cut = t.slice(0, PREVIEW - 20);
    var at = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\n'));
    return (at > PREVIEW / 2 ? cut.slice(0, at) : cut).replace(/\s+$/, '') + '\u2026';
  }

  /* [[target]], [[target|label]], [[target#heading]]: the targets, in
     order, once each. */
  var LINK_RE = /\[\[([^\[\]|#\n]+)(?:#[^\[\]|\n]*)?(?:\|([^\[\]\n]*))?\]\]/g;

  function links(body) {
    var out = [];
    var m;
    var re = new RegExp(LINK_RE.source, 'g');
    while ((m = re.exec(String(body || '')))) {
      var t = m[1].trim();
      if (t && out.indexOf(t) === -1) out.push(t);
    }
    return out;
  }

  /* target \u2192 entry, by id, then title, then a note's file name. */
  function resolver(entries) {
    var byId = new Map();
    var byTitle = new Map();
    var byStem = new Map();
    (entries || []).forEach(function (e) {
      if (!e || e.__deleted) return;
      byId.set(e.id, e);
      var t = S().entryTitle(e).toLowerCase().replace(/\u2026$/, '').trim();
      if (t && !byTitle.has(t)) byTitle.set(t, e);
      if (e.note) {
        var s = stem(e.note).toLowerCase();
        if (!byStem.has(s)) byStem.set(s, e);
      }
    });
    return function (target) {
      var raw = String(target || '').trim();
      if (!raw) return null;
      var low = raw.toLowerCase();
      return byId.get(raw) || byTitle.get(low) || byStem.get(low) ||
        byStem.get(S().slugify(raw)) || null;
    };
  }

  /* The ids a body links to, given a resolver. */
  function linkIds(body, resolve) {
    var ids = [];
    links(body).forEach(function (t) {
      var e = resolve(t);
      if (e && ids.indexOf(e.id) === -1) ids.push(e.id);
    });
    return ids;
  }

  /* An entry for a note file that has none (written in Obsidian). */
  function entryForFile(path, text, opts) {
    opts = opts || {};
    var fm = frontMatter(text);
    var now = S().nowIso();
    var tags = fm.meta.tags;
    if (typeof tags === 'string') tags = tags.split(/[,\s]+/);
    var created = fm.meta.created || fm.meta.date || opts.created || now;
    if (isNaN(Date.parse(created))) created = opts.created || now;
    var entry = {
      id: idForPath(path),
      type: 'text',
      title: stem(path).replace(/[-_]+/g, ' ').trim() || 'note',
      text: preview(text),
      note: clean(path),
      tags: (tags || []).map(function (x) { return String(x).toLowerCase().replace(/^#/, '').trim(); }).filter(Boolean),
      public: false,
      created: new Date(created).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      updated: now,
      source: opts.source || 'notes',
      derived: { kind: 'note' }
    };
    if (opts.sha) entry.derived.noteSha = opts.sha;
    return entry;
  }

  /* ---------------- git blob ids ----------------
     The sha git gives a file's bytes, so a device can tell whether
     the vault's copy is still the one it last read. */

  function gitSha(bytes) {
    var data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
    var head = new TextEncoder().encode('blob ' + data.length + '\0');
    var all = new Uint8Array(head.length + data.length);
    all.set(head, 0);
    all.set(data, head.length);
    var hex = function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    };
    if (global.crypto && global.crypto.subtle) return global.crypto.subtle.digest('SHA-1', all).then(hex);
    try {
      var nodeCrypto = require('crypto');
      return Promise.resolve(nodeCrypto.createHash('sha1').update(all).digest('hex'));
    } catch (e) { return Promise.resolve(''); }
  }

  /* ==============================================================
     browser: reading and staging files
     ============================================================== */

  function Vault() { return global.ClosetVault; }
  function Store() { return global.ClosetStore; }
  var CACHE = 'closet-private-v1';   /* lib/private-media.js's; cleared on sign-out */

  function cacheKey(path) {
    var M = global.ClosetMedia;
    return M && M.cacheKey ? M.cacheKey(clean(path)) : null;
  }

  function fromCache(path) {
    var key = cacheKey(path);
    if (!key || !global.caches) return Promise.resolve(null);
    return caches.open(CACHE).then(function (c) { return c.match(key); }).then(function (res) {
      if (!res) return null;
      return res.text().then(function (text) { return { text: text, sha: res.headers.get('X-Closet-Sha') || '' }; });
    }).catch(function () { return null; });
  }

  function keep(path, text, sha) {
    var key = cacheKey(path);
    if (!key || !global.caches) return Promise.resolve();
    return caches.open(CACHE).then(function (c) {
      return c.put(key, new Response(text, {
        headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'X-Closet-Sha': sha || '' }
      }));
    }).catch(function () {});
  }

  /* Which version of each note file this device last read or wrote:
     the base its next edit is checked against. */
  function bases() { return Store().meta.get('noteBase', {}).then(function (m) { return m || {}; }); }
  function setBase(path, sha) {
    return Store().meta.update('noteBase', function (m) {
      m = m || {};
      if (sha) m[clean(path)] = sha; else delete m[clean(path)];
      return m;
    });
  }

  /* The vault's note files at the last pull: { path: sha }. */
  function files() {
    var S2 = Store();
    if (!S2) return Promise.resolve({});
    return S2.meta.get('noteFiles', {}).then(function (m) { return m || {}; });
  }

  /* A note file's text: what this device is about to push, else the
     cached copy if it is still the vault's version, else the vault
     (or, signed out, the public site). Remembers what it read as the
     base for the next edit. Resolves to null when there is no file. */
  function read(path, opts) {
    var p = clean(path);
    var St = Store();
    function use(hit) {
      if (!hit) return null;
      if (opts && opts.prefetch) return hit.text;
      return setBase(p, hit.sha).then(function () { return hit.text; });
    }
    var staged = St ? St.blobs.get(p).catch(function () { return null; }) : Promise.resolve(null);
    return staged.then(function (row) {
      if (row && row.blob) return row.blob.text();
      return Promise.all([fromCache(p), files()]).then(function (r) {
        var hit = r[0];
        var want = r[1][p];
        var offline = global.navigator && navigator.onLine === false;
        if (hit && (offline || !want || hit.sha === want)) return use(hit);
        var V = Vault();
        if (V && V.signedIn() && V.config().vault) {
          return V.readPrivate(p).then(function (blob) {
            if (!blob) return use(hit);
            return blob.arrayBuffer().then(function (buf) {
              var text = new TextDecoder().decode(buf);
              return gitSha(buf).then(function (sha) {
                return keep(p, text, sha).then(function () { return use({ text: text, sha: sha }); });
              });
            });
          }).catch(function (err) {
            if (hit) return use(hit);
            throw err;
          });
        }
        /* Signed out: a published note's file is on the site. */
        if (isNote(p)) {
          return fetch((global.CLOSET_BASE || '.') + '/' + p, { cache: 'no-cache' }).then(function (res) {
            return res.ok ? res.text() : (hit ? hit.text : null);
          }).catch(function () { return hit ? hit.text : null; });
        }
        return hit ? hit.text : null;
      });
    });
  }

  /* Stage a note file for the next push, and keep a copy to read
     offline meanwhile. */
  function write(path, text) {
    var p = clean(path);
    var blob = new Blob([text], { type: 'text/markdown' });
    return Store().blobs.put({ path: p, blob: blob, mime: 'text/markdown', size: blob.size })
      .then(function () { return keep(p, text, ''); });
  }

  /* ==============================================================
     browser: markdown \u2192 DOM
     Headings, paragraphs (single line breaks kept, as Obsidian does),
     lists and task lists, quotes, code, rules; inline bold, italic,
     code, links, bare urls and [[links]]. A line that is only
     ![[link]] (Obsidian's embed) shows the save itself, as a card.
     Nothing is parsed as HTML.

       opts.resolve(target) \u2192 entry | null
       opts.open(entry)
       opts.embed(entry) \u2192 node   the card for an embedded save
       opts.toggle(line)     a checkbox was clicked: its source line
     ============================================================== */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  var INLINE = /(`[^`\n]+`)|(\[\[[^\[\]\n]+\]\])|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)|(\[[^\]\n]+\]\((?:https?:\/\/|#)[^)\s]+\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

  function inline(host, text, opts) {
    var s = String(text);
    var last = 0;
    var m;
    /* A regex of its own per call: bold and italic recurse, and a
       shared one would lose its place. */
    var re = new RegExp(INLINE.source, 'g');
    while ((m = re.exec(s))) {
      if (m.index > last) host.appendChild(document.createTextNode(s.slice(last, m.index)));
      var tok = m[0];
      if (m[1]) host.appendChild(el('code', 'md-code', tok.slice(1, -1)));
      else if (m[2]) host.appendChild(wikiLink(tok, opts));
      else if (m[3]) inline(host.appendChild(el('strong')), tok.slice(2, -2), opts);
      else if (m[4]) inline(host.appendChild(el('em')), tok.slice(1, -1), opts);
      else if (m[5]) {
        var lm = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        var a = el('a', 'md-link');
        a.href = lm[2];
        if (/^https?:/.test(lm[2])) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
        inline(a, lm[1], opts);
        host.appendChild(a);
      } else if (m[6]) {
        var u = el('a', 'md-link', tok.replace(/^https?:\/\/(www\.)?/, ''));
        u.href = tok;
        u.target = '_blank';
        u.rel = 'noopener noreferrer';
        host.appendChild(u);
      }
      last = m.index + tok.length;
    }
    if (last < s.length) host.appendChild(document.createTextNode(s.slice(last)));
  }

  function wikiLink(tok, opts) {
    var m = new RegExp(LINK_RE.source).exec(tok);
    var target = m ? m[1].trim() : tok.slice(2, -2);
    var label = m && m[2] != null && m[2].trim() ? m[2].trim() : target;
    var entry = opts.resolve ? opts.resolve(target) : null;
    if (!entry) {
      var miss = el('span', 'md-wiki is-missing', label);
      miss.title = 'nothing called \u201c' + target + '\u201d yet';
      return miss;
    }
    var a = el('a', 'md-wiki', label);
    a.href = '#' + encodeURIComponent(entry.id);
    a.title = S().entryTitle(entry);
    a.addEventListener('click', function (ev) {
      if (!opts.open) return;
      ev.preventDefault();
      opts.open(entry);
    });
    return a;
  }

  function render(host, body, opts) {
    opts = opts || {};
    var lines = frontMatter(body).body.replace(/\r/g, '').split('\n');
    var offset = String(body || '').replace(/\r/g, '').split('\n').length - lines.length;
    var para = null;
    var list = null;
    var listKind = '';
    var quote = null;
    var fence = null;

    function end() { para = null; list = null; listKind = ''; quote = null; }

    lines.forEach(function (line, i) {
      var src = i + offset;
      if (fence) {
        if (/^\s*```/.test(line)) { fence = null; return; }
        fence.textContent += (fence.textContent ? '\n' : '') + line;
        return;
      }
      if (/^\s*```/.test(line)) {
        end();
        var pre = el('pre', 'md-pre');
        fence = el('code');
        pre.appendChild(fence);
        host.appendChild(pre);
        return;
      }
      if (!line.trim()) { end(); return; }
      var em = line.match(/^\s*!(\[\[[^\[\]\n]+\]\])\s*$/);
      if (em) {
        end();
        var lm = new RegExp(LINK_RE.source).exec(em[1]);
        var hit = lm && opts.resolve ? opts.resolve(lm[1].trim()) : null;
        var box = el('div', 'md-embed');
        if (hit && opts.embed) box.appendChild(opts.embed(hit));
        else box.appendChild(wikiLink(em[1], opts));
        host.appendChild(box);
        return;
      }
      var h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        end();
        var n = Math.min(4, h[1].length + 1);
        inline(host.appendChild(el('h' + n, 'md-h')), h[2], opts);
        return;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { end(); host.appendChild(el('hr', 'md-hr')); return; }
      var q = line.match(/^>\s?(.*)$/);
      if (q) {
        if (!quote) { end(); quote = el('blockquote', 'md-quote'); host.appendChild(quote); }
        else quote.appendChild(el('br'));
        inline(quote, q[1], opts);
        return;
      }
      var li = line.match(/^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/);
      if (li) {
        var kind = li[2] ? 'ol' : 'ul';
        if (!list || listKind !== kind) {
          para = null; quote = null;
          list = el(kind, 'md-list');
          listKind = kind;
          host.appendChild(list);
        }
        var item = el('li');
        var task = li[3].match(/^\[( |x|X)\]\s+(.*)$/);
        if (task) {
          item.className = 'md-task';
          var box = el('input');
          box.type = 'checkbox';
          box.checked = task[1] !== ' ';
          box.disabled = !opts.toggle;
          box.addEventListener('change', function () { if (opts.toggle) opts.toggle(src); });
          item.appendChild(box);
          var span = el('span');
          inline(span, task[2], opts);
          item.appendChild(span);
          if (box.checked) item.classList.add('is-done');
        } else {
          inline(item, li[3], opts);
        }
        list.appendChild(item);
        return;
      }
      list = null; quote = null;
      if (!para) { para = el('p', 'md-p'); host.appendChild(para); }
      else para.appendChild(el('br'));
      inline(para, line, opts);
    });
  }

  /* Flip the checkbox on one source line. */
  function toggleTask(body, line) {
    var lines = String(body || '').split('\n');
    var l = lines[line];
    if (l == null) return body;
    lines[line] = l.replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[)( |x|X)(\])/, function (_, a, b, c) {
      return a + (b === ' ' ? 'x' : ' ') + c;
    });
    return lines.join('\n');
  }

  var api = {
    DIR: DIR,
    ON: ON,
    PREVIEW: PREVIEW,
    isNote: isNote,
    isAnnotation: isAnnotation,
    annotationPath: annotationPath,
    annotationOf: annotationOf,
    stem: stem,
    pathFor: pathFor,
    hash: hash,
    idForPath: idForPath,
    frontMatter: frontMatter,
    preview: preview,
    links: links,
    resolver: resolver,
    linkIds: linkIds,
    entryForFile: entryForFile,
    gitSha: gitSha,
    files: files,
    bases: bases,
    setBase: setBase,
    read: read,
    write: write,
    keep: keep,
    render: render,
    toggleTask: toggleTask
  };

  global.ClosetNotes = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
