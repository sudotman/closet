/* ------------------------------------------------------------------
   closet \u00b7 lib/schema.js
   What an entry is. Shared by the canvas, the console, the capture
   page, the service worker, the migration script and CI.

     layout   which renderer draws the card. Not stored: it follows
              from what the entry holds (layoutOf). Entries written
              before carry a `type`; it is honoured until
              scripts/migrate.mjs drops it.
     kind     what a thing is, when a person says so. Wins over
              derived.kind, which is the machines' opinion; CI never
              writes it.
     derived  everything a machine worked out. Sparse: a field is only
              present when it has a value. derived.shares: the pages a
              post or note links to, read and archived by CI
              ([{ url, title, site, kind, summary, content, \u2026 }]).
     public   absent means published. Only `public: false` is stored.
     of       a highlight's article: the id of the entry it was lifted
              from. Written by capture; a person may change it.
     keep     true: a person wants the thing's own file in the archive
              (a YouTube video, a post saved by its link), not only a
              way to it. See copyState. CI never writes it.
     group    entries that are one thing together (the pictures of one
              Instagram post, a comic's panels): the same string on
              each. The wall shows a group as one tile. Each member is
              still a whole entry, so one can be deleted, or taken out
              by dropping its `group`.
     note     a note kept as a markdown file in the vault
              (notes/<slug>.md, lib/notes.js). The file is the note;
              `text` holds its opening, so the entry stays readable
              without it.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  /* Bump to make CI redo every entry. Each entry records the version
     it was last enriched at; anything behind is picked up. */
  var ENRICH_VERSION = 4;

  /* What a thing is, the sigil it shows, and the renderer a newly
     captured one gets. */
  var KINDS = {
    note:    { sigil: 'TXT', render: 'text' },
    quote:   { sigil: 'QUO', render: 'quote' },
    image:   { sigil: 'IMG', render: 'image' },
    link:    { sigil: 'LNK', render: 'link' },
    article: { sigil: 'ART', render: 'article' },
    product: { sigil: 'BUY', render: 'article' },
    book:    { sigil: 'BOK', render: 'article' },
    recipe:  { sigil: 'RCP', render: 'article' },
    repo:    { sigil: 'GIT', render: 'article' },
    movie:   { sigil: 'FLM', render: 'article' },
    post:    { sigil: 'PST', render: 'article' },
    audio:   { sigil: 'AUD', render: 'article' },
    video:   { sigil: 'VID', render: 'youtube' },
    pdf:     { sigil: 'PDF', render: 'pdf' },
    /* What CI's image model (Phase 7) can tell a picture is. Only
       ever set on an `image` entry; the card stays an image card. */
    photo:      { sigil: 'PHO', render: 'image' },
    screenshot: { sigil: 'SCR', render: 'image' },
    meme:       { sigil: 'MEM', render: 'image' },
    diagram:    { sigil: 'DIA', render: 'image' }
  };

  /* Kinds an image may be refined into. */
  var IMAGE_KINDS = { image: 1, photo: 1, screenshot: 1, meme: 1, diagram: 1 };

  /* Kinds a page fetch is allowed to reclassify between. A note that
     cites a link, or a quote, stays what it is. */
  var LINK_KINDS = { link: 1, article: 1, product: 1, book: 1, recipe: 1, repo: 1, movie: 1, post: 1, audio: 1 };

  /* The original five renderers, in the new vocabulary. */
  var LEGACY_KIND = {
    image: 'image',
    text: 'note',
    link: 'link',
    text_link: 'note',
    youtube: 'video'
  };

  /* Field order when an entry is written, so diffs stay readable. */
  var KEY_ORDER = [
    'id', 'type', 'kind', 'title', 'text', 'note', 'url', 'linkText', 'src', 'alt', 'youtubeId',
    'size', 'parts', 'fingerprint', 'of', 'group', 'keep', 'tags', 'dismissedTags', 'public', 'created', 'savedAt', 'updated', 'source', 'derived'
  ];

  var MEDIA_PART_BYTES = 90 * 1024 * 1024;
  var LARGE_MEDIA_BYTES = 300 * 1024 * 1024;

  function mediaPaths(entry) {
    var path = String(entry.src || '').replace(/^\//, '');
    if (!/^uploads\//.test(path)) return [];
    var count = Math.ceil(entry.size / MEDIA_PART_BYTES);
    if (!Number.isSafeInteger(entry.size) || count < 2 || count !== entry.parts) return [path];
    return Array.from({ length: count }, function (_, i) {
      return path + '.' + String(i + 1).padStart(3, '0');
    });
  }

  /* group \u2192 its members, in order: by id, numbers as numbers, so
     post-2 comes before post-10. Only groups of two or more. */
  function groups(entries) {
    var by = new Map();
    (entries || []).forEach(function (e) {
      if (!e || !e.group || e.__deleted) return;
      if (!by.has(e.group)) by.set(e.group, []);
      by.get(e.group).push(e);
    });
    var out = new Map();
    by.forEach(function (list, key) {
      if (list.length < 2) return;
      list.sort(function (a, b) { return String(a.id).localeCompare(String(b.id), 'en', { numeric: true }); });
      out.set(key, list);
    });
    return out;
  }

  function nowIso() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  function savedTime(entry) { return Date.parse(entry.savedAt || entry.created || '') || 0; }

  /* The archive has no order of its own: this is the one every file
     and every untouched list falls back to. Oldest kept first; ties
     on when it was made, then on id, so every device agrees. */
  function byTime(a, b) {
    return savedTime(a) - savedTime(b) ||
      String(a.created || '').localeCompare(String(b.created || '')) ||
      String(a.id || '').localeCompare(String(b.id || ''));
  }

  /* What a thing is: a person's word, else the machines', else a
     guess from what it holds. */
  function kindOf(entry) {
    if (!entry) return 'note';
    if (entry.kind && KINDS[entry.kind]) return entry.kind;
    var k = entry.derived && entry.derived.kind;
    if (k && KINDS[k]) return k;
    if (LEGACY_KIND[entry.type]) return LEGACY_KIND[entry.type];
    if (entry.youtubeId) return 'video';
    if (entry.src) return mediaOf(entry.src) || 'image';
    if (entry.url && !entry.text) return 'link';
    return 'note';
  }

  /* A file's kind by its extension: the pictures, videos and PDFs an
     entry can point at. */
  function mediaOf(path) {
    var ext = (String(path || '').split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i) || [])[1];
    ext = (ext || '').toLowerCase();
    if (ext === 'pdf') return 'pdf';
    if (/^(mp4|webm|mov|m4v|ogv)$/.test(ext)) return 'video';
    if (/^(jpe?g|png|gif|webp|avif|svg|jfif|heic)$/.test(ext)) return 'image';
    return '';
  }

  /* ---------------- a copy of its own ----------------
     Whether the thing itself (its picture, video or file) is in the
     archive, or only a way to it. A file saved by its address is
     copied in by CI unasked; a video that plays from a site, or a post
     saved by its link, is copied only when a person asks (`keep`).
     Notes and pages need none: their words are the archive.

       'kept'     its file is here (uploads/)
       'keeping'  on its way: CI is to copy it, or a person asked for
                  a copy that has not arrived
       'away'     it plays or shows only from where it came from
       ''         nothing to copy */
  var FILE_KINDS = { video: 1, post: 1, audio: 1, image: 1 };

  function copyState(entry) {
    if (!entry) return '';
    var src = String(entry.src || '');
    if (/^\/?uploads\//.test(src)) return 'kept';
    var d = entry.derived || {};
    if (/^https?:/i.test(src)) {
      /* CI copies these anyway; one it could not (too big, gone) waits
         for a person. */
      return d.tooBig || d.dead ? 'away' : 'keeping';
    }
    if (entry.youtubeId || (!src && entry.url && FILE_KINDS[kindOf(entry)])) {
      return entry.keep ? 'keeping' : 'away';
    }
    return '';
  }

  /* The renderers: text, quote, text_link (a note citing a link),
     article (any page), image, video (a file), youtube, pdf. `link`
     survives only on entries that still carry it as their `type`. */
  var LAYOUTS = { text: 1, quote: 1, text_link: 1, link: 1, article: 1, image: 1, video: 1, youtube: 1, pdf: 1 };

  /* Which renderer draws an entry, from what it holds. Nobody picks
     it, so nothing can be the wrong type: change what an entry holds
     and its card follows. */
  function layoutOf(entry) {
    if (!entry) return 'text';
    if (entry.type && LAYOUTS[entry.type]) return entry.type;
    return layoutFromFields(entry);
  }

  function layoutFromFields(entry) {
    var k = kindOf(entry);
    if (entry.youtubeId) return 'youtube';
    if (entry.src) {
      var m = mediaOf(entry.src);
      if (m === 'pdf' || (!m && k === 'pdf')) return 'pdf';
      if (m === 'video' || (!m && k === 'video')) return 'video';
      return 'image';
    }
    if (entry.text) {
      if (k === 'quote') return 'quote';
      return entry.url ? 'text_link' : 'text';
    }
    if (entry.url) return k === 'pdf' ? 'pdf' : 'article';
    return 'text';
  }

  function isPublic(entry) {
    return !!entry && entry.public !== false;
  }

  function slugify(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
  }

  /* Whether `title` is a person's: typed, or the page's own (CI puts
     that in place of a guess). An import's title is the first line of
     the post, someone else's words, so it counts as a guess, as does
     an import named only by its @handle or numbered as one picture of
     a carousel. */
  var IMPORTS = { x: 1, instagram: 1 };
  function captionLine(text) {
    var line = String(text || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean)[0] || '';
    if (line.length > 90) line = line.slice(0, 88).replace(/\s+\S*$/, '') + '\u2026';
    return line;
  }
  function titleIsGuess(entry) {
    var t = entry && entry.title ? String(entry.title).trim() : '';
    if (!t) return true;
    if (!IMPORTS[entry.source]) return false;
    /* "(2/10)": the import numbering a carousel's pictures, never typed. */
    if (/\s\(\d+\/\d+\)$/.test(t)) return true;
    var bare = t;
    if (/^@[\w.]+$/.test(bare)) return true;
    return bare === captionLine(entry.text) || bare === captionLine(entry.alt);
  }

  /* The machine's name for it (derived.title), used only where no
     person named it: never over a title you wrote, and never for a
     note, which is named by its own first line. */
  function machineTitle(entry) {
    var d = (entry && entry.derived) || {};
    if (!d.title || !titleIsGuess(entry)) return '';
    var l = layoutOf(entry);
    return l === 'text' || l === 'text_link' ? '' : String(d.title);
  }

  /* The title to show: yours (or the page's), else the machine's
     name, else whatever names it best. */
  function entryTitle(entry) {
    if (!entry) return '';
    var d = entry.derived || {};
    var mt = machineTitle(entry);
    if (mt) return mt;
    return (
      entry.title ||
      entry.linkText ||
      entry.alt ||
      (entry.text ? String(entry.text).replace(/^\s+/, '').split('\n')[0].replace(/^#{1,6}\s+/, '').slice(0, 64) : '') ||
      d.site ||
      entry.url ||
      entry.id ||
      'untitled'
    );
  }

  /* Fill the gaps every reader relies on. Idempotent, and adds nothing
     that would be written back as noise. */
  function normalise(entry, i) {
    if (!entry || typeof entry !== 'object') return entry;
    if (!entry.id) entry.id = slugify(entry.title || entryTitle(entry)) || 'item-' + (i || 0);
    if (!Array.isArray(entry.tags)) entry.tags = entry.tags ? [entry.tags] : [];
    entry.tags = entry.tags
      .map(function (t) { return String(t).toLowerCase().trim(); })
      .filter(Boolean);
    if (!entry.derived || typeof entry.derived !== 'object') entry.derived = {};
    return entry;
  }

  /* Counts where 0 is an answer, not a gap: contentImages: 0 says CI
     already looked for an article's pictures and found none, so it
     is not fetched again on every run. */
  var KEEP_ZERO = { contentImages: 1 };

  function isEmpty(v) {
    return v == null || v === '' || v === false || v === 0 ||
      (Array.isArray(v) && !v.length);
  }

  /* The entry as it should be written to a file: no local bookkeeping
     (`__` keys), no empty derived fields, `public` only when false,
     keys in a stable order. */
  function compact(entry) {
    var out = {};
    var keys = Object.keys(entry).filter(function (k) { return k.indexOf('__') !== 0; });
    keys.sort(function (a, b) {
      var ia = KEY_ORDER.indexOf(a), ib = KEY_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    keys.forEach(function (k) {
      var v = entry[k];
      if (k === 'public') { if (v === false) out.public = false; return; }
      if (k === 'derived') {
        var d = {};
        Object.keys(v || {}).forEach(function (dk) {
          if (!isEmpty(v[dk]) || (dk in KEEP_ZERO && v[dk] === 0)) d[dk] = v[dk];
        });
        if (Object.keys(d).length) out.derived = d;
        return;
      }
      if (v == null) return;
      out[k] = v;
    });
    return out;
  }

  /* Two copies of the same entry, one possibly enriched by CI since.
     Returns `human`'s own fields with whichever `derived` is fresher,
     gaps filled from the other \u2014 so a palette worked out at capture
     survives a CI run that did not touch images. */
  function withFresherDerived(human, other) {
    var out = Object.assign({}, human);
    var a = (human && human.derived) || {};
    var b = (other && other.derived) || {};
    var aNewer = String(a.enrichedAt || '') >= String(b.enrichedAt || '');
    out.derived = aNewer ? Object.assign({}, b, a) : Object.assign({}, a, b);
    return out;
  }

  /* The newer human edit of two copies, by `updated`; ties go to `b`. */
  function newer(a, b) {
    if (!a) return b;
    if (!b) return a;
    var human = String(a.updated || '') > String(b.updated || '') ? a : b;
    return withFresherDerived(human, human === a ? b : a);
  }

  /* CI's suggestions minus the ones already accepted or dismissed. */
  function suggestedTags(entry) {
    var d = (entry && entry.derived) || {};
    var own = entry.tags || [];
    var no = entry.dismissedTags || [];
    return (d.autoTags || []).filter(function (t) {
      return own.indexOf(t) === -1 && no.indexOf(t) === -1;
    });
  }

  /* ---------------- highlights ----------------
     A quote belongs to the page it came from: the entry its `of`
     names, or, for one saved before `of` existed, the entry saved at
     the same address. */

  /* An address as a page, whatever fragment it carries: no hash, no
     trailing slash, no www., host lowercased. */
  function pageKey(url) {
    var raw = String(url || '').trim();
    if (!/^https?:/i.test(raw)) return '';
    try {
      var u = new URL(raw);
      u.hash = '';
      return (u.protocol + '//' + u.host.toLowerCase().replace(/^www\./, '') + u.pathname.replace(/\/+$/, '') + u.search);
    } catch (e) { return raw.split('#')[0].replace(/\/+$/, ''); }
  }

  function isQuote(entry) {
    return !!entry && layoutOf(entry) === 'quote';
  }

  function isHighlight(entry) {
    return isQuote(entry) && !!(entry.of || entry.url);
  }

  /* Map of page entry id \u2192 its highlights, oldest first. */
  function highlights(entries) {
    var byId = new Map();
    var byUrl = new Map();
    (entries || []).forEach(function (e) {
      if (!e || e.__deleted || isQuote(e)) return;
      byId.set(e.id, e);
      var k = pageKey(e.url);
      if (k && !byUrl.has(k)) byUrl.set(k, e.id);
    });
    var out = new Map();
    (entries || []).forEach(function (q) {
      if (!q || q.__deleted || !isQuote(q)) return;
      var home = q.of && byId.has(q.of) ? q.of : byUrl.get(pageKey(q.url));
      if (!home) return;
      if (!out.has(home)) out.set(home, []);
      out.get(home).push(q);
    });
    out.forEach(function (list) {
      list.sort(function (a, b) { return String(a.created || '').localeCompare(String(b.created || '')); });
    });
    return out;
  }

  /* ---------------- lists ----------------
     A list holds ids. A group (a post's pictures) is held as one, by
     `group:<name>`, so taking one picture out of the group, or out of
     the list, never takes the rest with it. */
  function listKey(entry) {
    return entry && entry.group ? 'group:' + entry.group : (entry && entry.id) || '';
  }

  /* Where `entry` sits in `ids` (an array): its own id, else its
     group's; -1 when the list does not hold it. */
  function listIndex(ids, entry) {
    if (!entry || !ids) return -1;
    var i = ids.indexOf(entry.id);
    if (i === -1 && entry.group) i = ids.indexOf('group:' + entry.group);
    return i;
  }

  function needsEnrichment(entry) {
    var d = entry && entry.derived;
    return !d || (d.enrichVersion || 0) < ENRICH_VERSION;
  }

  /* Everything searchable, lowercased once. */
  function searchDoc(entry) {
    var d = entry.derived || {};
    return [
      entry.title, entry.text, entry.alt, entry.linkText, entry.url, entry.id,
      kindOf(entry), d.title, d.summary, d.caption, (d.objects || []).join(' '), (d.look || []).join(' '), d.ocr, d.transcript, d.author, d.site, d.originalTitle,
      (d.keywords || []).join(' '),
      (d.shares || []).map(function (l) { return [l.title, l.site, l.url, l.summary, l.author].join(' '); }).join(' '),
      (entry.tags || []).join(' '),
      (d.autoTags || []).join(' ')
    ].filter(Boolean).join(' ').toLowerCase();
  }

  var api = {
    ENRICH_VERSION: ENRICH_VERSION,
    KINDS: KINDS,
    LINK_KINDS: LINK_KINDS,
    IMAGE_KINDS: IMAGE_KINDS,
    suggestedTags: suggestedTags,
    LEGACY_KIND: LEGACY_KIND,
    KEY_ORDER: KEY_ORDER,
    MEDIA_PART_BYTES: MEDIA_PART_BYTES,
    LARGE_MEDIA_BYTES: LARGE_MEDIA_BYTES,
    mediaPaths: mediaPaths,
    groups: groups,
    nowIso: nowIso,
    savedTime: savedTime,
    byTime: byTime,
    kindOf: kindOf,
    mediaOf: mediaOf,
    LAYOUTS: LAYOUTS,
    layoutOf: layoutOf,
    layoutFromFields: layoutFromFields,
    isQuote: isQuote,
    copyState: copyState,
    listKey: listKey,
    listIndex: listIndex,
    isPublic: isPublic,
    normalise: normalise,
    compact: compact,
    withFresherDerived: withFresherDerived,
    newer: newer,
    needsEnrichment: needsEnrichment,
    searchDoc: searchDoc,
    pageKey: pageKey,
    isHighlight: isHighlight,
    highlights: highlights,
    entryTitle: entryTitle,
    machineTitle: machineTitle,
    titleIsGuess: titleIsGuess,
    slugify: slugify
  };

  global.ClosetSchema = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
