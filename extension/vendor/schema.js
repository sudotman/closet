/* ------------------------------------------------------------------
   closet \u00b7 lib/schema.js
   What an entry is. Shared by the canvas, the console, the capture
   page, the service worker, the migration script and CI.

     type     which renderer draws the card. Written by a person or by
              capture; CI never changes it.
     derived  everything a machine worked out. Sparse: a field is only
              present when it has a value.
     public   absent means published. Only `public: false` is stored.
     of       a highlight's article: the id of the entry it was lifted
              from. Written by capture; a person may change it.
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
    'id', 'type', 'title', 'text', 'note', 'url', 'linkText', 'src', 'alt', 'youtubeId',
    'size', 'parts', 'fingerprint', 'of', 'group', 'tags', 'dismissedTags', 'public', 'created', 'savedAt', 'updated', 'source', 'derived'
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

  function kindOf(entry) {
    var k = entry && entry.derived && entry.derived.kind;
    if (k && KINDS[k]) return k;
    return (entry && LEGACY_KIND[entry.type]) || 'note';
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

  function entryTitle(entry) {
    if (!entry) return '';
    var d = entry.derived || {};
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
    if (!entry.id) entry.id = slugify(entryTitle(entry)) || 'item-' + (i || 0);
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

  function isHighlight(entry) {
    return !!entry && entry.type === 'quote' && !!(entry.of || entry.url);
  }

  /* Map of page entry id \u2192 its highlights, oldest first. */
  function highlights(entries) {
    var byId = new Map();
    var byUrl = new Map();
    (entries || []).forEach(function (e) {
      if (!e || e.__deleted || e.type === 'quote') return;
      byId.set(e.id, e);
      var k = pageKey(e.url);
      if (k && !byUrl.has(k)) byUrl.set(k, e.id);
    });
    var out = new Map();
    (entries || []).forEach(function (q) {
      if (!q || q.__deleted || q.type !== 'quote') return;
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

  function needsEnrichment(entry) {
    var d = entry && entry.derived;
    return !d || (d.enrichVersion || 0) < ENRICH_VERSION;
  }

  /* Everything searchable, lowercased once. */
  function searchDoc(entry) {
    var d = entry.derived || {};
    return [
      entry.title, entry.text, entry.alt, entry.linkText, entry.url, entry.id,
      entry.type, d.kind, d.summary, d.caption, (d.objects || []).join(' '), d.ocr, d.transcript, d.author, d.site, d.originalTitle,
      (d.keywords || []).join(' '),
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
    kindOf: kindOf,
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
    slugify: slugify
  };

  global.ClosetSchema = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
