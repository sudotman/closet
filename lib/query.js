/* ------------------------------------------------------------------
   closet · lib/query.js
   Search. No index: a plain scan over a few thousand entries takes
   about a millisecond, so every keystroke re-runs the whole thing.

   A query is plain words plus filters, in any order:

     word "two words"     must appear (title, tags, summary, text,
                          OCR, site, url…); title matches rank first
     -word                must not appear
     is:book              kind or card type — note quote image photo
                          screenshot meme diagram link article product
                          book recipe repo movie video pdf — or a state:
                          private public dead unsynced untagged suggested
                          highlight (a quote filed under a saved page)
     tag:cyber  -tag:work tag:cyb*
     site:youtube.com     the link's host, subdomains included
     before:2025          created before the start of that period
     after:2024-06        created in or after that period
     on:2025-03-14        created in that period
     after:30d            relative: d w m y
     has:ocr              ocr summary text url image tags suggestions
                          content palette author objects caption
                          highlights (a page you kept passages from)
     object:chair         a thing the model saw in a picture
     color:#c04           close to the image's palette; names work too
                          (red, orange, yellow, green, teal, blue,
                          purple, pink, brown, black, white, grey)
     like:<id>            more like this entry (needs the vectors)

   Any filter takes a leading `-` to negate it.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var Schema = global.ClosetSchema;

  var FILTERS = ['is', 'tag', 'site', 'before', 'after', 'on', 'has', 'color', 'colour', 'like', 'kind', 'type', 'object'];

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

  /* ---------------- per-entry fields, cached ---------------- */

  var cache = new WeakMap();

  /* Each field with the weight a hit in it is worth. */
  function fieldsOf(entry) {
    var hit = cache.get(entry);
    if (hit && hit.updated === entry.updated && hit.d === entry.derived) return hit.fields;
    var d = entry.derived || {};
    var fields = [
      [fold(Schema.entryTitle(entry)), 10],
      [fold((entry.tags || []).join(' ')), 6],
      [fold([d.originalTitle, (d.keywords || []).join(' ')].filter(Boolean).join(' ')), 5],
      [fold([entry.linkText, d.site, d.author].filter(Boolean).join(' ')), 4],
      [fold([d.summary, entry.alt, d.caption].filter(Boolean).join(' ')), 3],
      [fold((d.objects || []).join(' ')), 3],
      [fold(entry.text), 3],
      [fold((d.autoTags || []).join(' ')), 1.5],
      [fold(d.ocr), 1.5],
      [fold([entry.url, entry.id].filter(Boolean).join(' ')), 1]
    ].filter(function (f) { return f[0]; });
    cache.set(entry, { updated: entry.updated, d: entry.derived, fields: fields });
    return fields;
  }

  function forget(entry) { cache.delete(entry); }

  /* A word's score in one entry: the best field it appears in, a bit
     more when it starts a word. 0 when absent. */
  function wordScore(entry, word) {
    var best = 0;
    fieldsOf(entry).forEach(function (f) {
      var at = f[0].indexOf(word);
      if (at === -1) return;
      var boundary = at === 0 || /[^a-z0-9]/.test(f[0].charAt(at - 1));
      var s = f[1] * (boundary ? 1.5 : 1);
      if (s > best) best = s;
    });
    return best;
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
    suggested: function (e) { return Schema.suggestedTags(e).length > 0; }
  };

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
    if (v === 'highlight' || v === 'highlights') {
      return function (e) { return e.type === 'quote' && highlightIds(ctx).has(e.id); };
    }
    return function (e) {
      var kind = Schema.kindOf(e);
      if (kind === v || e.type === v) return true;
      /* is:image takes in photos, screenshots, memes and diagrams. */
      if (v === 'image' && Schema.IMAGE_KINDS[kind]) return true;
      if (v === 'video' && e.type === 'youtube') return true;
      if (v === 'link' && Schema.LINK_KINDS[kind]) return true;
      if (v === 'note' && (e.type === 'text' || e.type === 'text_link')) return true;
      return false;
    };
  }

  var HAS = {
    ocr: function (e, d) { return !!d.ocr; },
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
    caption: function (e, d) { return !!d.caption; }
  };

  /* One filter → a predicate, or a scorer for color: and like:.
     Unparseable values match nothing rather than everything, so a
     typo shows an empty canvas instead of a misleadingly full one. */
  function predicate(t, ctx) {
    var v = t.value.toLowerCase();
    switch (t.key) {
      case 'is': return isTest(v, ctx);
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
        (t.neg ? notWords : words).push(w);
        return;
      }
      if (t.key === 'like' && !t.neg) like = t.value;
      var p = predicate(t, ctx);
      preds.push({ neg: t.neg, fn: p });
    });

    var scorers = preds.filter(function (p) { return p.fn.scores && !p.neg; });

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
      like: like,
      pending: preds.some(function (p) { return p.fn.pending; }),
      /* Worth ordering by score rather than by the chosen sort. */
      ranked: words.length > 0 || scorers.length > 0,
      test: test
    };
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
    return { query: q, entries: out.map(function (x) { return x.e; }), scores: out };
  }

  var api = {
    tokens: tokens,
    compile: compile,
    run: run,
    forget: forget,
    fold: fold,
    period: period,
    parseColour: parseColour,
    colourScore: colourScore,
    FILTERS: FILTERS
  };

  global.ClosetQuery = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
