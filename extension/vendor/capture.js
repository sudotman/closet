/* ------------------------------------------------------------------
   closet \u00b7 lib/capture.js
   Anything you can throw at closet, turned into an entry.

   No type picker: hand it a string, a file, a share payload or a
   selection and it decides what that is: the fields it fills decide
   how the card is drawn (Schema.layoutOf), and `derived.kind` is a
   first guess CI may refine.

   Captures are private unless the caller says otherwise.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var Schema = global.ClosetSchema;
  var Store = global.ClosetStore;
  var Local = global.ClosetEnrich;
  var Card = global.ClosetCard;

  var URL_RE = /\bhttps?:\/\/[^\s<>"')]+/i;

  /* ---------------- ids ---------------- */

  function shortId() {
    return Math.random().toString(36).slice(2, 7);
  }

  /* The suffix is separable so a draft being typed can keep ONE id
     while its title (and therefore its slug) is still changing. */
  function makeId(seed, suffix) {
    var base = Schema.slugify(seed) || 'item';
    return base + '-' + (suffix || shortId());
  }

  /* ---------------- the blank ---------------- */

  function blank(source) {
    var now = Schema.nowIso();
    return {
      id: '',
      title: '',
      tags: [],
      public: false,
      created: now,
      updated: now,
      source: source || 'capture',
      derived: {}
    };
  }

  /* ---------------- text ---------------- */

  function isBareUrl(text) {
    var t = String(text || '').trim();
    if (/\s/.test(t)) return false;
    return /^https?:\/\/\S+$/i.test(t);
  }

  /* A paste that is only a link is a link. A paste that is prose
     containing a link is a note that cites one. */
  function fromText(text, opts) {
    opts = opts || {};
    var raw = String(text || '').trim();
    if (!raw) return null;

    if (isBareUrl(raw)) return fromUrl(raw, opts);

    var entry = blank(opts.source);
    var found = raw.match(URL_RE);

    if (found && opts.allowCitation !== false) {
      entry.text = raw.replace(found[0], '').trim();
      entry.url = found[0];
      entry.linkText = Card.hostOf(found[0]) || found[0];
      entry.derived.kind = 'note';
      entry.derived.site = Card.hostOf(found[0]);
    } else {
      entry.text = raw;
      entry.derived.kind = 'note';
    }
    /* Words in quotation marks, signed, are a quote: kept whole in
       the entry and drawn as one. A guess, like any derived kind. */
    if (Local.looksLikeQuote && Local.looksLikeQuote(entry.text)) entry.derived.kind = 'quote';

    entry.title = opts.title || firstLine(raw);
    entry.id = opts.id || makeId(entry.title);
    if (opts.tags) entry.tags = normaliseTags(opts.tags);
    return entry;
  }

  function firstLine(text) {
    var line = String(text).split('\n')[0].trim();
    if (line.length <= 56) return line;
    var cut = line.slice(0, 56);
    var space = cut.lastIndexOf(' ');
    return (space > 24 ? cut.slice(0, space) : cut) + '\u2026';
  }

  /* ---------------- a quote lifted off a page ---------------- */

  /* A text fragment for a passage (#:~:text=start,end): opening the
     address scrolls to the passage and marks it, in Chrome, Edge,
     Safari and Firefox 131+. Built from the first and last few
     words, so a long passage still makes a short address; a short
     one is quoted whole. */
  var FRAGMENT_WORDS = 4;

  function fragmentPart(words) {
    return encodeURIComponent(words.join(' ')).replace(/-/g, '%2D').replace(/,/g, '%2C');
  }

  function textFragment(text) {
    var words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    if (!words.length) return '';
    if (words.length <= FRAGMENT_WORDS * 2) return ':~:text=' + fragmentPart(words);
    return ':~:text=' + fragmentPart(words.slice(0, FRAGMENT_WORDS)) + ',' +
      fragmentPart(words.slice(-FRAGMENT_WORDS));
  }

  /* The page's address pointing at the passage. Any fragment
     directive already there (from following another highlight) is
     replaced; an ordinary #anchor is kept. */
  function withFragment(url, text) {
    var frag = textFragment(text);
    if (!frag || !/^https?:/i.test(url || '')) return url || '';
    var at = url.indexOf('#');
    var base = at < 0 ? url : url.slice(0, at);
    var hash = at < 0 ? '' : url.slice(at + 1).split(':~:')[0];
    return base + '#' + hash + frag;
  }

  /* opts.fragment: point the url at the passage (the extension and
     the bookmarklet, which know the text came off that page). */
  function fromSelection(payload, opts) {
    opts = opts || {};
    var entry = blank(opts.source || 'bookmarklet');
    entry.text = String(payload.text || '').trim();
    entry.url = payload.url || '';
    if (opts.fragment && entry.url) entry.url = withFragment(entry.url, entry.text);
    entry.title = payload.title || '';
    entry.linkText = payload.title || Card.hostOf(entry.url);
    entry.derived.kind = 'quote';

    if (entry.url) entry.derived.site = Local.fromUrl(entry.url).site;
    entry.id = opts.id || makeId(entry.title || entry.text.slice(0, 40));
    if (opts.tags) entry.tags = normaliseTags(opts.tags);
    return entry;
  }

  /* The address a highlight points at, without the passage: the
     page itself (an ordinary #anchor is kept). */
  function withoutFragment(url) {
    var raw = String(url || '');
    var at = raw.indexOf('#');
    if (at < 0) return raw;
    var hash = raw.slice(at + 1).split(':~:')[0];
    return raw.slice(0, at) + (hash ? '#' + hash : '');
  }

  /* The page a highlight came from, as the link entry saving that
     address would make. Private whatever the caller's publish
     setting: you kept a passage, not necessarily the page. Not
     saved here. opts: url (instead of the quote's), title, text,
     source. */
  function pageOf(quote, opts) {
    opts = opts || {};
    var url = opts.url || withoutFragment(quote && quote.url);
    if (!/^https?:/i.test(url)) return null;
    var page = fromUrl(url, {
      source: opts.source || (quote && quote.source),
      title: opts.title || (quote && quote.title) || '',
      text: opts.text || ''
    });
    if (!page) return null;
    page.public = false;
    return page;
  }

  /* The entry a highlight belongs to, from what this browser holds:
     the page saved at the same address. Sets the quote's `of` and
     resolves to that entry, or null when the page is not saved.

     A highlight from the bookmarklet has nothing else to file it
     under, so its page is saved here first when it is missing
     (privately, as pageOf makes it). The extension builds its own
     page instead, to save both in one batch. */
  function linkHighlight(quote) {
    var key = Schema.pageKey(quote && quote.url);
    if (!key) return Promise.resolve(null);
    return Store.entries.all().then(function (all) {
      var page = all.filter(function (e) {
        return !e.__deleted && Schema.layoutOf(e) !== 'quote' && e.id !== quote.id && Schema.pageKey(e.url) === key;
      })[0] || null;
      if (page) { quote.of = page.id; return page; }
      if (quote.source !== 'bookmarklet') return null;
      var made = pageOf(quote);
      if (!made) return null;
      return save([made]).then(function (saved) {
        var row = saved[0] || null;
        if (row) quote.of = row.id;
        return row;
      });
    });
  }

  /* ---------------- urls ---------------- */

  function fromUrl(url, opts) {
    opts = opts || {};
    var entry = blank(opts.source);
    var clean = String(url).trim();
    var meta = Local.fromUrl(clean);

    entry.url = clean;
    entry.derived.kind = meta.kind;
    entry.derived.site = meta.site;
    entry.title = opts.title || meta.title || meta.site;
    entry.linkText = meta.site;

    if (meta.kind === 'video' && Card.parseYouTubeId(clean) !== clean) {
      entry.youtubeId = Card.parseYouTubeId(clean);
      delete entry.linkText;
    } else if (meta.kind === 'image') {
      entry.src = clean;
      entry.alt = entry.title;
      delete entry.url;
      delete entry.linkText;
    } else if (meta.kind === 'video' && Local.VIDEO_EXT.test(clean)) {
      /* A link straight to a video file: a video that plays at once
         from where it is, and that CI copies into the vault, so it
         outlives the server it came from. */
      entry.src = clean;
      delete entry.url;
      delete entry.linkText;
    }
    /* Anything else is a page: the rich link card, which looks like a
       plain link until CI fills in the rest. A PDF's kind makes it a
       document card. */

    if (opts.text) {
      entry.derived.summary = String(opts.text).trim().slice(0, 400);
    }
    entry.id = opts.id || makeId(entry.title || meta.site);
    if (opts.tags) entry.tags = normaliseTags(opts.tags);
    return entry;
  }

  /* ---------------- files ---------------- */

  function extOf(name, mime) {
    var m = String(name || '').match(/\.([a-z0-9]{1,5})$/i);
    if (m) return m[1].toLowerCase();
    if (/jpeg/.test(mime)) return 'jpg';
    if (/png/.test(mime)) return 'png';
    if (/gif/.test(mime)) return 'gif';
    if (/webp/.test(mime)) return 'webp';
    if (/pdf/.test(mime)) return 'pdf';
    if (/mp4/.test(mime)) return 'mp4';
    return 'bin';
  }

  /* Returns { entry, blob }, or null for a file closet has no card
     for. The blob record is committed with the entry on push. */
  function fromFile(file, opts) {
    opts = opts || {};
    var entry = blank(opts.source);
    var mime = file.type || '';
    var ext = extOf(file.name, mime);
    var stem = Schema.slugify((file.name || '').replace(/\.[^.]+$/, '')) || 'file';
    var path = 'uploads/' + stem + '-' + shortId() + '.' + ext;

    entry.id = opts.id || makeId(stem);
    entry.title = opts.title || prettify(stem);
    entry.src = '/' + path;
    if (file.size) entry.size = file.size;
    if (file.size > Schema.MEDIA_PART_BYTES) entry.parts = Math.ceil(file.size / Schema.MEDIA_PART_BYTES);
    if (opts.tags) entry.tags = normaliseTags(opts.tags);

    var isImage = /^image\//.test(mime) || Local.IMAGE_EXT.test(file.name || '');
    var isVideo = /^video\//.test(mime) || Local.VIDEO_EXT.test(file.name || '');
    var isPdf = /pdf$/.test(mime) || /\.pdf$/i.test(file.name || '');

    if (isImage) { entry.derived.kind = 'image'; entry.alt = entry.title; }
    else if (isVideo) { entry.derived.kind = 'video'; }
    else if (isPdf) { entry.derived.kind = 'pdf'; }
    else return Promise.resolve(null);

    var described = isImage
      ? Local.fromImage(file).catch(function () { return null; })
      : Promise.resolve(null);

    return described.then(function (local) {
      if (local) {
        entry.derived.dims = local.dims;
        entry.derived.palette = local.palette;
        entry.derived.blur = local.blur;
        /* When the photo was taken, kept apart from when it was saved.
           Location is deliberately not read: it would be published
           with the entry. */
        if (local.taken) entry.derived.taken = local.taken;
      }
      return {
        entry: entry,
        blob: { path: path, blob: file, mime: mime, size: file.size || 0 }
      };
    });
  }

  function prettify(stem) {
    return String(stem).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  /* ---------------- the share sheet ----------------
     Android hands over some combination of title, text, url and
     files, and which fields are populated varies by the app doing
     the sharing \u2014 Chrome puts the url in `text`, some apps put it in
     `url`, a few put it in both. Be generous about it. */

  function fromShare(payload, opts) {
    opts = opts || {};
    var source = opts.source || 'share';
    var files = payload.files || [];
    var text = (payload.text || '').trim();
    var url = (payload.url || '').trim();
    var title = (payload.title || '').trim();

    /* A url hiding in the text field. */
    if (!url && text) {
      var found = text.match(URL_RE);
      if (found && isBareUrl(text)) { url = found[0]; text = ''; }
      else if (found) { url = found[0]; }
    }

    var jobs = files.map(function (f) {
      return fromFile(f, { source: source, title: title, tags: opts.tags });
    });

    return Promise.all(jobs).then(function (fileResults) {
      var out = { entries: [], blobs: [], skipped: 0 };

      fileResults.forEach(function (r) {
        if (!r) { out.skipped++; return; }
        out.entries.push(r.entry);
        out.blobs.push(r.blob);
      });

      if (!out.entries.length) {
        var entry = null;
        if (url && text && text !== url) {
          /* Shared with a comment, or a selection from a reader app. */
          entry = fromSelection(
            { text: text, url: url, title: title },
            { source: source, tags: opts.tags }
          );
        } else if (url) {
          entry = fromUrl(url, { source: source, title: title, tags: opts.tags });
        } else if (text) {
          entry = fromText(text, { source: source, title: title, tags: opts.tags });
        } else if (title) {
          entry = fromText(title, { source: source, tags: opts.tags });
        }
        if (entry) out.entries.push(entry);
      } else if (title && out.entries.length === 1) {
        out.entries[0].title = title;
      }

      return out;
    });
  }

  /* ---------------- anything at all ----------------
     The one entry point the paste and drop handlers call. */

  function fromAnything(input, opts) {
    opts = opts || {};
    if (!input) return Promise.resolve({ entries: [], blobs: [] });

    if (typeof input === 'string') {
      var e = fromText(input, opts);
      return Promise.resolve({ entries: e ? [e] : [], blobs: [] });
    }
    if (typeof Blob !== 'undefined' && input instanceof Blob) {
      return fromFile(input, opts).then(function (r) {
        return r ? { entries: [r.entry], blobs: [r.blob] } : { entries: [], blobs: [], skipped: 1 };
      });
    }
    if (input.files || input.url || input.text || input.title) {
      return fromShare(input, opts);
    }
    return Promise.resolve({ entries: [], blobs: [] });
  }

  function normaliseTags(tags) {
    var list = Array.isArray(tags) ? tags : String(tags).split(/[,\s]+/);
    return list.map(function (t) {
      return String(t).toLowerCase().replace(/^#/, '').trim();
    }).filter(Boolean);
  }

  /* ---------------- landing it ----------------
     Local store only; the caller pushes afterwards. */

  function cleanUrl(raw) {
    try {
      var url = new URL(raw);
      Array.from(url.searchParams.keys()).forEach(function (key) {
        if (/^(utm_|fbclid$|gclid$|mc_|igshid$|ref_src$)/i.test(key)) url.searchParams.delete(key);
      });
      url.searchParams.sort();
      url.hash = url.hash.split(':~:')[0];
      return url.href;
    } catch (err) { return String(raw || ''); }
  }

  function captureKey(entry) {
    /* A picture or video saved by its address is that address, before
       CI copies it in (a remote src) and after (derived.fetchedFrom). */
    var media = /^(image|video)$/.test(Schema.layoutOf(entry));
    var url = entry.url ||
      (media && /^https?:/i.test(entry.src || '') ? entry.src : '') ||
      (media && entry.derived && entry.derived.fetchedFrom) || '';
    if (entry.youtubeId) return 'youtube:' + entry.youtubeId;
    if (Schema.layoutOf(entry) === 'quote') return JSON.stringify(['quote', Schema.pageKey(url), entry.text]);
    if (entry.fingerprint) return JSON.stringify(['file', entry.fingerprint]);
    if (entry.note || entry.__draft) return '';
    if (Schema.layoutOf(entry) === 'text' || Schema.layoutOf(entry) === 'text_link') {
      return JSON.stringify(['text', cleanUrl(url), String(entry.text || '').trim()]);
    }
    return url ? 'url:' + cleanUrl(url) : '';
  }

  /* Hash bounded slices to match the same file under a different name
     without reading an entire video into an ArrayBuffer. */
  function fingerprint(blob) {
    var crypto = global.crypto && global.crypto.subtle;
    if (!crypto) return Promise.resolve('');
    var stride = 4 * 1024 * 1024;
    var digests = new Uint8Array(Math.max(1, Math.ceil(blob.size / stride)) * 32);
    function hash(at) {
      if (at >= digests.length) return crypto.digest('SHA-256', digests);
      var offset = at / 32 * stride;
      return blob.slice(offset, offset + stride).arrayBuffer().then(function (bytes) {
        return crypto.digest('SHA-256', bytes);
      }).then(function (digest) {
        digests.set(new Uint8Array(digest), at);
        return hash(at + 32);
      });
    }
    return hash(0).then(function (digest) {
      return Array.from(new Uint8Array(digest), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }

  function save(entries, blobs) {
    entries = entries || [];
    var files = new Map((blobs || []).map(function (b) { return [b.path, b]; }));
    var previous = new Map();
    return Promise.all(entries.map(function (entry, i) {
      Schema.normalise(entry, i);
      var file = files.get(String(entry.src || '').replace(/^\//, ''));
      if (!file) return noteFingerprint(entry);
      if (entry.fingerprint) return;
      return fingerprint(file.blob).then(function (key) { if (key) entry.fingerprint = key; });
    })).then(function () {
      return Store.capture(function (local) {
        var byKey = new Map();
        var byId = new Map();
        var saved = new Map();
        var uploads = [];
        local.forEach(function (entry) {
          if (entry.__deleted || entry.__draft) return;
          var key = captureKey(entry);
          if (key && (!byKey.has(key) || Schema.savedTime(entry) > Schema.savedTime(byKey.get(key)))) {
            byKey.set(key, entry);
          }
          byId.set(entry.id, entry);
        });
        entries.forEach(function (entry) {
          var key = captureKey(entry);
          var found = byId.get(entry.id) || (key && byKey.get(key));
          var row = Object.assign({}, found || entry);
          if (found) {
            if (!saved.has(row.id)) previous.set(row.id, found);
            row.tags = Array.from(new Set((row.tags || []).concat(entry.tags || [])));
            row.savedAt = new Date().toISOString();
            row.updated = Schema.nowIso();
          } else {
            var file = files.get(String(entry.src || '').replace(/^\//, ''));
            if (file) uploads.push(file);
            var note = externalNote(row, global.ClosetVault && global.ClosetVault.config().vault);
            if (note) uploads.push(note);
          }
          row.__dirty = true;
          if (key) byKey.set(key, row);
          byId.set(row.id, row);
          saved.set(row.id, row);
        });
        return { entries: Array.from(saved.values()), blobs: uploads };
      });
    }).then(function (saved) {
      saved.forEach(function (entry) {
        if (previous.has(entry.id)) Object.defineProperty(entry, '__capturePrevious', { value: previous.get(entry.id) });
      });
      return saved;
    });
  }

  /* Keep a short preview in JSON. Without a vault, an unpublished
     note remains a single local entry until it has somewhere to go. */
  function noteFingerprint(entry) {
    if (entry.fingerprint || entry.note || (Schema.layoutOf(entry) !== 'text' && Schema.layoutOf(entry) !== 'text_link') || !entry.text) {
      return Promise.resolve();
    }
    if (new Blob([entry.text]).size <= 2048) return Promise.resolve();
    return fingerprint(new Blob([JSON.stringify([cleanUrl(entry.url), entry.text])])).then(function (key) {
      if (key) entry.fingerprint = 'note:' + key;
    });
  }

  function externalNote(entry, vault) {
    var Notes = global.ClosetNotes;
    if (!Notes || (!vault && !Schema.isPublic(entry)) || entry.note ||
        (Schema.layoutOf(entry) !== 'text' && Schema.layoutOf(entry) !== 'text_link') || !entry.text) return null;
    var blob = new Blob([entry.text], { type: 'text/markdown' });
    if (blob.size <= 2048) return null;
    var path = 'notes/' + (Schema.slugify(entry.id) || 'note') + '-' + Notes.hash(entry.id) + '.md';
    entry.note = path;
    entry.text = Notes.preview(entry.text);
    return { path: path, blob: blob, mime: blob.type, size: blob.size };
  }

  function undo(entry) {
    if (!entry.__capturePrevious) return global.ClosetVault.remove(entry).then(function () { return null; });
    var before = Object.assign({}, entry.__capturePrevious, { __dirty: true, updated: Schema.nowIso() });
    return Store.entries.put(before);
  }

  var api = {
    blank: blank,
    makeId: makeId,
    fromText: fromText,
    fromUrl: fromUrl,
    fromFile: fromFile,
    fromSelection: fromSelection,
    textFragment: textFragment,
    withFragment: withFragment,
    linkHighlight: linkHighlight,
    pageOf: pageOf,
    fromShare: fromShare,
    fromAnything: fromAnything,
    isBareUrl: isBareUrl,
    normaliseTags: normaliseTags,
    save: save,
    undo: undo,
    externalNote: externalNote,
    noteFingerprint: noteFingerprint,
    URL_RE: URL_RE
  };

  /* The libraries above are read when this file loads. A host that
     runs scripts out of order (Safari's extension background, given
     a manifest with both `scripts` and `service_worker`) can leave
     one undefined for good; look again on every call, and say which
     is missing rather than failing on `undefined.fromUrl`. */
  function need() {
    Schema = Schema || global.ClosetSchema;
    Store = Store || global.ClosetStore;
    Local = Local || global.ClosetEnrich;
    Card = Card || global.ClosetCard;
    var missing = [['schema', Schema], ['store', Store], ['enrich-local', Local]]
      .filter(function (d) { return !d[1]; }).map(function (d) { return d[0]; });
    if (missing.length) {
      var why = (global.__closetLoadErrors || []).join('; ');
      if (global.__closetLoadErrors) {
        why = (typeof global.importScripts === 'function' ? 'worker' : 'page') +
          (why ? ': ' + why : ', no load error recorded');
      }
      throw new Error('closet: ' + missing.join(', ') + ' did not load' + (why ? ' (' + why + ')' : ''));
    }
  }
  Object.keys(api).forEach(function (k) {
    var fn = api[k];
    if (typeof fn !== 'function') return;
    api[k] = function () { need(); return fn.apply(this, arguments); };
  });

  global.ClosetCapture = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
