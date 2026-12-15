/* ------------------------------------------------------------------
   closet · lib/query.js
   Search. No index: a plain scan over a few thousand entries takes
   about a millisecond, so every keystroke re-runs the whole thing.

   A query is plain words plus filters, in any order:

     word "two words"     must appear (title, tags, summary, text,
                          OCR, site, url…); title matches rank first.
                          Forgiving: word endings fold (chairs finds
                          chair, running finds run), and a word of five
                          letters or more may be one letter off
                          (recieve finds receive). Phrases are exact.
                          With ctx.fulltext, a word also matches the
                          full text of notes and archived articles
                          (CI's index/words.json, the vault's only).
     -word                must not appear
     is:book              kind or card type — note quote image photo
                          screenshot meme diagram link article product
                          book recipe repo movie video pdf — or a state:
                          private public dead unsynced untagged suggested
                          highlight (a quote filed under a saved page)
                          dupe (the same page or video saved twice)
                          unenriched (CI has not read it yet)
                          kept (its own file is here) keeping (a copy is
                          on its way) unkept (it plays or shows only from
                          where it came from) offline (it opens on this
                          device with no connection: kept in a pack, or
                          needing nothing it does not have)
     list:reading         what a pile holds, in the pile's own order
     pile:today           the same (piles are lists)
     tag:cyber  -tag:work tag:cyb*
     site:youtube.com     the link's host, subdomains included
     before:2025          created before the start of that period
     after:2024-06        created in or after that period
     on:2025-03-14        created in that period
     after:30d            relative: d w m y
     has:ocr              ocr summary text url image tags suggestions
                          content palette author objects caption
                          transcript (what a video says)
                          look (how a picture or video is shot)
                          name (a name the machines gave it)
                          highlights (a page you kept passages from)
     object:chair         a thing the model saw in a picture
     color:#c04           close to the image's palette; names work too
                          (red, orange, yellow, green, teal, blue,
                          purple, pink, brown, black, white, grey)
     like:<id>            more like this entry (needs the vectors)
     like:"space:<name>"  saves near a space's, not in it yet

   Any filter takes a leading `-` to negate it.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var Schema = global.ClosetSchema;

  var FILTERS = ['is', 'tag', 'site', 'before', 'after', 'on', 'has', 'color', 'colour', 'like', 'kind', 'type', 'object', 'list', 'pile'];

  /* name → the ids a list holds, or null: set by whoever knows the
     lists (the canvas), or passed per search as ctx.lists. */
  var listsOf = null;
  function useLists(fn) { listsOf = fn; }

  /* entry → readable with no connection: set by the canvas, which
     knows what this device holds (lib/offline.js). */
  var offlineOf = null;
  function useOffline(fn) { offlineOf = fn; }
  function listIds(name, ctx) {
    var fn = (ctx && ctx.lists) || listsOf;
    var ids = fn ? fn(name) : null;
    return ids ? ids : null;
  }

  /* ---------------- tokenising ---------------- */

  function tokens(str) {
    var out = [];
    var re = /(-?)(?:([a-z]+):)?(?:"([^"]*)"?|(\S+))/gi;
    var m;
    str = String(str || '');
    while ((m = re.exec(str))) {
      if (!m[0]) { re.lastIndex++; continue; }
      var neg = m[1] === '-';
      var key = m[2] ? m[2].toLowerCase() : '';
      var value = m[3] != null ? m[3] : m[4];
      if (key && FILTERS.indexOf(key) === -1) {
        /* "re:thinking" is a word, not an unknown filter. */
        value = m[2] + ':' + value;
        key = '';
      }
      /* A filter still being typed ("tag:") narrows nothing yet. */
      if (!key && /^[a-z]+:$/i.test(value) && FILTERS.indexOf(value.slice(0, -1).toLowerCase()) !== -1) continue;
      if (key === 'colour') key = 'color';
      if (key === 'kind' || key === 'type') key = 'is';
      if (value == null || value === '') continue;
      out.push({ neg: neg, key: key, value: value, phrase: m[3] != null });
    }
    return out;
  }

  function fold(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  }

  /* ---------------- forgiving words ----------------
     A light stemmer, the same here and in CI's word index: plurals,
     -ing and -ed. Both sides of every comparison go through it, so
     it only has to be consistent, not right. */

  function stem(w) {
    w = String(w || '');
    if (w.length > 4 && /ies$/.test(w)) return w.slice(0, -3) + 'y';
    if (w.length > 4 && /(ss|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
    if (w.length > 3 && /[^su]s$/.test(w)) return w.slice(0, -1);
    if (w.length > 5 && /ing$/.test(w)) return undouble(w.slice(0, -3));
    if (w.length > 4 && /ed$/.test(w)) return undouble(w.slice(0, -2));
    return w;
  }
  function undouble(w) { return /([bdgmnprt])\1$/.test(w) ? w.slice(0, -1) : w; }

  /* Words in folded text. */
  function wordsOf(text) { return fold(text).match(/[a-z0-9]+/g) || []; }

  /* One edit apart (a letter added, dropped, changed or two swapped). */
  function near(a, b) {
    var la = a.length, lb = b.length;
    if (Math.abs(la - lb) > 1 || a === b) return a === b;
    var i = 0;
    while (i < la && i < lb && a[i] === b[i]) i++;
    if (la === lb) {
      if (a.slice(i + 1) === b.slice(i + 1)) return true;
      return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
    }
    return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  }

  /* ---------------- per-entry fields, cached ---------------- */

  var cache = new WeakMap();

  /* Each field: [folded text, weight, label, raw text]. The label is
     how a match there is described under a tile; none for the fields
     a tile already shows (title, tags, site, address). */
  function fieldsOf(entry) {
    var hit = cache.get(entry);
    if (hit && hit.updated === entry.updated && hit.d === entry.derived) return hit.fields;
    var d = entry.derived || {};
    var raw = [
      [Schema.entryTitle(entry), 10, ''],
      [(entry.tags || []).join(' '), 6, ''],
      /* The machines' name for it, when a title you wrote is on top,
         and what a picture looks like, in camera terms. */
      [d.title && d.title !== Schema.entryTitle(entry) ? d.title : '', 6, 'its name'],
      [(d.look || []).join(', '), 3, 'how it looks'],
      [[d.originalTitle, (d.keywords || []).join(', ')].filter(Boolean).join(' · '), 5, 'on the page'],
      [[entry.linkText, d.site, d.author].filter(Boolean).join(' · '), 4, ''],
      [[d.summary, entry.alt, d.caption].filter(Boolean).join(' · '), 3, 'summary'],
      [(d.objects || []).join(', '), 3, 'in the picture'],
      [entry.text, 3, entry.note ? 'in the note' : 'text'],
      [(d.autoTags || []).join(' '), 1.5, 'suggested tags'],
      [d.ocr, 1.5, 'text in the picture'],
      [d.transcript, 1.5, 'said in the video'],
      [(d.shares || []).map(function (l) {
        return [l.title, l.site, l.author, l.summary].filter(Boolean).join(' · ');
      }).join(' · '), 3, 'the page it shares'],
      [[entry.url, entry.id].filter(Boolean).join(' '), 1, '']
    ];
    var fields = raw.filter(function (f) { return f[0]; }).map(function (f) {
      return [fold(f[0]), f[1], f[2], String(f[0])];
    });
    cache.set(entry, { updated: entry.updated, d: entry.derived, fields: fields, words: null });
    return fields;
  }

  /* Each field's words, stemmed, worked out the first time an exact
     match fails. */
  function fieldWords(entry) {
    fieldsOf(entry);
    var c = cache.get(entry);
    if (!c.words) {
      c.words = c.fields.map(function (f) {
        var list = f[0].match(/[a-z0-9]+/g) || [];
        return { list: list, stems: new Set(list.map(stem)) };
      });
    }
    return c.words;
  }

  function forget(entry) { cache.delete(entry); }

  /* A word's score in one entry: the best field it appears in, a bit
     more when it starts a word; less for a match by word ending or
     by one letter off. 0 when absent. `w` is { text, stem, loose }. */
  function wordScore(entry, w) {
    var word = w.text;
    var best = 0;
    var fields = fieldsOf(entry);
    fields.forEach(function (f) {
      var at = f[0].indexOf(word);
      if (at === -1) return;
      var boundary = at === 0 || /[^a-z0-9]/.test(f[0].charAt(at - 1));
      var s = f[1] * (boundary ? 1.5 : 1);
      if (s > best) best = s;
    });
    if (best || !w.loose) return best;
    var fw = fieldWords(entry);
    for (var i = 0; i < fields.length; i++) {
      var s2 = 0;
      if (fw[i].stems.has(w.stem)) s2 = fields[i][1] * 0.8;
      else if (word.length >= 5) {
        for (var j = 0; j < fw[i].list.length; j++) {
          var t = fw[i].list[j];
          if (t.length >= 4 && near(t, word)) { s2 = fields[i][1] * 0.5; break; }
        }
      }
      if (s2 > best) best = s2;
    }
    return best;
  }

  /* Where a word was found, for a line under the tile:
     { label, before, hit, after }, or null when the best place is one
     the tile already shows. */
  function where(entry, w) {
    var fields = fieldsOf(entry);
    var fw = null;
    var found = null;
    fields.forEach(function (f, i) {
      if (found && found.weight >= f[1]) return;
      var at = f[0].indexOf(w.text);
      var len = w.text.length;
      if (at === -1 && w.loose) {
        fw = fw || fieldWords(entry);
        var tok = fw[i].list.filter(function (t) {
          return stem(t) === w.stem || (w.text.length >= 5 && t.length >= 4 && near(t, w.text));
        })[0];
        if (tok) {
          var re = new RegExp('(^|[^a-z0-9])' + tok + '(?![a-z0-9])');
          var m = re.exec(f[0]);
          if (m) { at = m.index + m[1].length; len = tok.length; }
        }
      }
      if (at === -1) return;
      found = { weight: f[1], label: f[2], folded: f[0], raw: f[3], at: at, len: len };
    });
    if (!found || !found.label) return null;
    var text = found.raw.length === found.folded.length ? found.raw : found.folded;
    var from = Math.max(0, found.at - 40);
    var to = Math.min(text.length, found.at + found.len + 70);
    if (from > 0) { var sp = text.indexOf(' ', from); if (sp !== -1 && sp < found.at) from = sp + 1; }
    if (to < text.length) { var sp2 = text.lastIndexOf(' ', to); if (sp2 > found.at + found.len) to = sp2; }
    return {
      label: found.label,
      before: (from > 0 ? '…' : '') + text.slice(from, found.at).replace(/\s+/g, ' '),
      hit: text.slice(found.at, found.at + found.len),
      after: text.slice(found.at + found.len, to).replace(/\s+/g, ' ') + (to < text.length ? '…' : '')
    };
  }

  /* ---------------- dates ---------------- */

  /* [start, end) in ms for 2025, 2025-06, 2025-06-14 or 30d / 2w / 6m / 1y
     (relative: from that long ago until now). */
  function period(value) {
    var v = String(value).trim().toLowerCase();
    var rel = v.match(/^(\d+)([dwmy])$/);
    if (rel) {
      var n = Number(rel[1]);
      var now = new Date();
      var from = new Date(now);
      if (rel[2] === 'd') from.setDate(now.getDate() - n);
      if (rel[2] === 'w') from.setDate(now.getDate() - n * 7);
      if (rel[2] === 'm') from.setMonth(now.getMonth() - n);
      if (rel[2] === 'y') from.setFullYear(now.getFullYear() - n);
      return [from.getTime(), now.getTime() + 1];
    }
    var m = v.match(/^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/);
    if (!m) return null;
    var y = Number(m[1]);
    if (m[3]) {
      var day = new Date(y, Number(m[2]) - 1, Number(m[3]));
      return [day.getTime(), new Date(y, Number(m[2]) - 1, Number(m[3]) + 1).getTime()];
    }
    if (m[2]) return [new Date(y, Number(m[2]) - 1, 1).getTime(), new Date(y, Number(m[2]), 1).getTime()];
    return [new Date(y, 0, 1).getTime(), new Date(y + 1, 0, 1).getTime()];
  }

  function createdAt(entry) {
    var t = Date.parse(entry.created || '');
    return isNaN(t) ? null : t;
  }

  /* ---------------- colour ---------------- */

  var NAMED = {
    red: '#d23a2f', orange: '#e8862a', yellow: '#e9cf3a', green: '#4f9a3e',
    teal: '#2f9a94', cyan: '#3cc3d6', blue: '#3466c9', navy: '#1f2f63',
    purple: '#7b47b8', violet: '#7b47b8', pink: '#e27aa6', brown: '#7a5134',
    black: '#101010', white: '#f4f4f2', grey: '#8a8a8a', gray: '#8a8a8a',
    beige: '#d9c9a8'
  };

  function hexToRgb(hex) {
    var h = String(hex || '').replace(/^#/, '').toLowerCase();
    if (/^[0-9a-f]{3}$/.test(h)) h = h.replace(/(.)/g, '$1$1');
    if (!/^[0-9a-f]{6}$/.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  function toLab(rgb) {
    var c = rgb.map(function (v) {
      v /= 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    var x = (c[0] * 0.4124 + c[1] * 0.3576 + c[2] * 0.1805) / 0.95047;
    var y = (c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722);
    var z = (c[0] * 0.0193 + c[1] * 0.1192 + c[2] * 0.9505) / 1.08883;
    var f = function (t) { return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; };
    var fx = f(x), fy = f(y), fz = f(z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }

  function labDist(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }

  function lch(lab) {
    var h = Math.atan2(lab[2], lab[1]) * 180 / Math.PI;
    return [lab[0], Math.hypot(lab[1], lab[2]), h < 0 ? h + 360 : h];
  }

  function hueGap(a, b) {
    var d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  /* A name is a region of colour space; a hex is a point with a
     radius. Each returns a closeness in (0, 1], or 0. */
  var NEUTRAL = {
    black: function (c) { return c[0] < 22 && c[1] < 16 ? 1 - c[0] / 22 : 0; },
    white: function (c) { return c[0] > 86 && c[1] < 12 ? (c[0] - 86) / 14 : 0; },
    grey:  function (c) { return c[1] < 9 && c[0] >= 22 && c[0] <= 86 ? 1 - c[1] / 9 : 0; },
    brown: function (c) {
      return c[0] < 55 && c[1] > 10 && c[2] > 25 && c[2] < 85 ? Math.min(1, c[1] / 40) : 0;
    },
    beige: function (c) {
      return c[0] > 65 && c[1] > 6 && c[1] < 32 && c[2] > 55 && c[2] < 100 ? 0.8 : 0;
    }
  };
  NEUTRAL.gray = NEUTRAL.grey;

  function parseColour(value) {
    var v = String(value).toLowerCase();
    if (NEUTRAL[v]) return { region: NEUTRAL[v] };
    if (NAMED[v]) {
      var hue = lch(toLab(hexToRgb(NAMED[v])))[2];
      return {
        region: function (c) {
          if (c[1] < 18 || c[0] < 18) return 0;
          var gap = hueGap(c[2], hue);
          return gap > 28 ? 0 : (1 - gap / 28) * Math.min(1, c[1] / 45);
        }
      };
    }
    var rgb = hexToRgb(v);
    if (!rgb) return null;
    return { lab: toLab(rgb), radius: 24 };
  }

  /* 0 when no palette colour is near, up to 1 for an exact match on
     the dominant colour. */
  function colourScore(entry, col) {
    var palette = (entry.derived && entry.derived.palette) || [];
    var best = 0;
    palette.slice(0, 4).forEach(function (hex, i) {
      var rgb = hexToRgb(hex);
      if (!rgb) return;
      var lab = toLab(rgb);
      var s = col.region
        ? col.region(lch(lab))
        : Math.max(0, 1 - labDist(lab, col.lab) / col.radius);
      s *= 1 - i * 0.15;
      if (s > best) best = s;
    });
    return best;
  }

  /* ---------------- filters ---------------- */

  function host(entry) {
    var d = entry.derived || {};
    var h = '';
    try { h = new URL(entry.url).hostname; } catch (e) {}
    if (!h && entry.youtubeId) h = 'youtube.com';
    return (h || d.site || '').toLowerCase().replace(/^www\./, '');
  }

  function globTest(pattern, value) {
    if (pattern.slice(-1) === '*') return value.indexOf(pattern.slice(0, -1)) === 0;
    return value === pattern;
  }

  var STATES = {
    private: function (e) { return e.public === false; },
    public: function (e) { return e.public !== false; },
    dead: function (e) { return !!(e.derived && e.derived.dead); },
    unsynced: function (e) { return !!e.__dirty; },
    dirty: function (e) { return !!e.__dirty; },
    untagged: function (e) { return !(e.tags || []).length; },
    tagged: function (e) { return !!(e.tags || []).length; },
    suggested: function (e) { return Schema.suggestedTags(e).length > 0; },
    unenriched: function (e) { return !(e.derived && e.derived.enrichedAt); },
    kept: function (e) { return Schema.copyState(e) === 'kept'; },
    keeping: function (e) { return Schema.copyState(e) === 'keeping'; },
    unkept: function (e) { return Schema.copyState(e) === 'away'; },
    offline: function (e) { return !!offlineOf && !!offlineOf(e); }
  };

  /* The same page or video saved more than once (a quote of a page is
     not a second copy of it). */
  function dupeKey(e) {
    if (e.youtubeId) return 'yt:' + e.youtubeId;
    if (Schema.isQuote(e)) return '';
    return Schema.pageKey(e.url);
  }
  function dupes(ctx) {
    if (!ctx) return new Map();
    if (!ctx.__dupes) {
      var n = new Map();
      (ctx.entries || []).forEach(function (e) {
        var k = !e.__deleted && dupeKey(e);
        if (k) n.set(k, (n.get(k) || 0) + 1);
      });
      ctx.__dupes = n;
    }
    return ctx.__dupes;
  }

  /* Highlights grouped under their pages (Schema.highlights), worked
     out once per search from the whole archive in ctx.entries. */
  function grouped(ctx) {
    if (!ctx) return new Map();
    if (!ctx.__grouped) ctx.__grouped = Schema.highlights(ctx.entries || []);
    return ctx.__grouped;
  }

  function highlightIds(ctx) {
    if (!ctx) return new Set();
    if (!ctx.__hlIds) {
      var ids = new Set();
      grouped(ctx).forEach(function (list) { list.forEach(function (q) { ids.add(q.id); }); });
      ctx.__hlIds = ids;
    }
    return ctx.__hlIds;
  }

  function isTest(value, ctx) {
    var v = value.toLowerCase();
    if (STATES[v]) return STATES[v];
    if (v === 'dupe' || v === 'dupes' || v === 'duplicate') {
      return function (e) { var k = dupeKey(e); return !!k && dupes(ctx).get(k) > 1; };
    }
    if (v === 'highlight' || v === 'highlights') {
      return function (e) { return Schema.layoutOf(e) === 'quote' && highlightIds(ctx).has(e.id); };
    }
    return function (e) {
      var kind = Schema.kindOf(e);
      if (kind === v || Schema.layoutOf(e) === v) return true;
      /* is:image takes in photos, screenshots, memes and diagrams. */
      if (v === 'image' && Schema.IMAGE_KINDS[kind]) return true;
      if (v === 'video' && Schema.layoutOf(e) === 'youtube') return true;
      if (v === 'link' && Schema.LINK_KINDS[kind]) return true;
      if (v === 'note' && (Schema.layoutOf(e) === 'text' || Schema.layoutOf(e) === 'text_link')) return true;
      return false;
    };
  }

  var HAS = {
    ocr: function (e, d) { return !!d.ocr; },
    transcript: function (e, d) { return !!d.transcript; },
    summary: function (e, d) { return !!d.summary; },
    text: function (e) { return !!e.text; },
    url: function (e) { return !!e.url; },
    link: function (e) { return !!e.url; },
    image: function (e, d) { return !!(e.src || d.hero); },
    tags: function (e) { return !!(e.tags || []).length; },
    suggestions: function (e) { return Schema.suggestedTags(e).length > 0; },
    content: function (e, d) { return !!d.content; },
    palette: function (e, d) { return !!(d.palette || []).length; },
    author: function (e, d) { return !!d.author; },
    objects: function (e, d) { return !!(d.objects || []).length; },
    caption: function (e, d) { return !!d.caption; },
    look: function (e, d) { return !!(d.look || []).length; },
    name: function (e, d) { return !!d.title; }
  };

  /* One filter → a predicate, or a scorer for color: and like:.
     Unparseable values match nothing rather than everything, so a
     typo shows an empty canvas instead of a misleadingly full one. */
  function predicate(t, ctx) {
    var v = t.value.toLowerCase();
    switch (t.key) {
      case 'is': return isTest(v, ctx);
      /* A list holds ids; a group's tile counts as all of it. */
      case 'list': case 'pile': {
        var held = listIds(t.value, ctx);
        if (!held) return function () { return false; };
        return function (e) { return Schema.listIndex(held, e) !== -1; };
      }
      case 'tag': return function (e) {
        return (e.tags || []).some(function (tag) { return globTest(v, tag); });
      };
      /* What the model saw in a picture; chairs finds chair. */
      case 'object': {
        var one = v.replace(/(ies)$/, 'y').replace(/([^s])s$/, '$1');
        return function (e) {
          return ((e.derived && e.derived.objects) || []).some(function (o) {
            return globTest(v, o) || globTest(one, o);
          });
        };
      }
      case 'site': return function (e) {
        var h = host(e);
        return !!h && (h === v || h.slice(-(v.length + 1)) === '.' + v);
      };
      case 'has': {
        if (v === 'highlights' || v === 'highlight') {
          return function (e) { return grouped(ctx).has(e.id); };
        }
        var fn = HAS[v];
        return fn ? function (e) { return fn(e, e.derived || {}); } : function () { return false; };
      }
      case 'before': case 'after': case 'on': {
        var p = period(v);
        if (!p) return function () { return false; };
        return function (e) {
          var at = createdAt(e);
          if (at == null) return false;
          if (t.key === 'before') return at < p[0];
          if (t.key === 'after') return at >= p[0];
          return at >= p[0] && at < p[1];
        };
      }
      case 'color': {
        var col = parseColour(v);
        if (!col) return function () { return false; };
        var fnc = function (e) { return colourScore(e, col); };
        fnc.scores = true;
        return fnc;
      }
      case 'like': {
        var near = ctx && ctx.similar ? ctx.similar(t.value) : null;
        var fnl = function (e) {
          if (!near) return 0;
          var s = near.get(e.id);
          return s == null ? 0 : s;
        };
        fnl.scores = true;
        fnl.pending = !near;
        return fnl;
      }
    }
    return function () { return true; };
  }

  /* ---------------- compile ----------------
     Returns { test(entry) → score ≥ 0 or -1, words, ranked, … }.
     ctx.similar(id) → Map(id → similarity) or null when the vectors
     are not loaded yet. */
  function compile(str, ctx) {
    var list = tokens(str);
    var words = [];
    var notWords = [];
    var preds = [];
    var like = null;

    list.forEach(function (t) {
      if (!t.key) {
        var w = fold(t.value);
        if (!w) return;
        /* A phrase, or a word of one or two letters, is taken as typed. */
        var loose = !t.phrase && w.length > 2 && /^[a-z0-9]+$/.test(w);
        (t.neg ? notWords : words).push({ text: w, stem: stem(w), loose: loose && !t.neg });
        return;
      }
      if (t.key === 'like' && !t.neg) like = t.value;
      var p = predicate(t, ctx);
      preds.push({ neg: t.neg, fn: p });
    });

    var scorers = preds.filter(function (p) { return p.fn.scores && !p.neg; });
    /* One list and nothing that ranks: shown in the list's order. */
    var lists = list.filter(function (t) { return (t.key === 'list' || t.key === 'pile') && !t.neg; });
    var listName = lists.length === 1 ? lists[0].value : null;
    var listHeld = listName ? (listIds(listName, ctx) || []) : null;
    /* Per word: Map(id → where) from the full-text index, or null. */
    var full = words.map(function (w) {
      return w.loose && ctx && ctx.fulltext ? ctx.fulltext(w.stem) : null;
    });

    function test(entry) {
      for (var i = 0; i < preds.length; i++) {
        var p = preds[i];
        var r = p.fn(entry);
        var ok = p.fn.scores ? r > 0 : !!r;
        if (ok === p.neg) return -1;
      }
      for (var j = 0; j < notWords.length; j++) {
        if (wordScore(entry, notWords[j]) > 0) return -1;
      }
      var score = 0;
      for (var k = 0; k < words.length; k++) {
        var s = wordScore(entry, words[k]);
        /* Not in anything the entry carries: maybe in its full text. */
        if (!s && full[k] && full[k].has(entry.id)) s = 1;
        if (!s) return -1;
        score += s;
      }
      scorers.forEach(function (p) { score += p.fn(entry) * 20; });
      return score;
    }

    return {
      raw: String(str || ''),
      empty: !list.length,
      words: words,
      full: full,
      like: like,
      pending: preds.some(function (p) { return p.fn.pending; }),
      /* Worth ordering by score rather than by the chosen sort. */
      ranked: words.length > 0 || scorers.length > 0,
      list: listName,
      /* A list's own order: where an entry (or its group) sits. */
      listRank: listHeld ? function (e) {
        var i = Schema.listIndex(listHeld, e);
        return i === -1 ? Infinity : i;
      } : null,
      test: test
    };
  }

  /* Why an entry matched the words of a compiled query: the first
     word found somewhere the tile does not show, or in the full
     text. Null when there is nothing to add. */
  function explain(entry, q) {
    if (!q || !q.words || !q.words.length) return null;
    for (var i = 0; i < q.words.length; i++) {
      var w = q.words[i];
      if (!wordScore(entry, w) && q.full[i] && q.full[i].has(entry.id)) {
        return { label: q.full[i].get(entry.id), before: '', hit: '', after: '' };
      }
      var got = where(entry, w);
      if (got) return got;
    }
    return null;
  }

  /* Entries matching `str`, best first when the query ranks. */
  function run(str, entries, ctx) {
    ctx = Object.assign({ entries: entries }, ctx || {});
    var q = compile(str, ctx);
    var out = [];
    entries.forEach(function (e, i) {
      var s = q.test(e);
      if (s >= 0) out.push({ e: e, s: s, i: i });
    });
    if (q.ranked) out.sort(function (a, b) { return b.s - a.s || a.i - b.i; });
    else if (q.listRank) out.sort(function (a, b) { return q.listRank(a.e) - q.listRank(b.e) || a.i - b.i; });
    return { query: q, entries: out.map(function (x) { return x.e; }), scores: out };
  }

  var api = {
    tokens: tokens,
    compile: compile,
    run: run,
    useLists: useLists,
    useOffline: useOffline,
    forget: forget,
    fold: fold,
    stem: stem,
    wordsOf: wordsOf,
    near: near,
    explain: explain,
    period: period,
    parseColour: parseColour,
    colourScore: colourScore,
    FILTERS: FILTERS
  };

  global.ClosetQuery = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
