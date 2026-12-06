/* ------------------------------------------------------------------
   closet \u00b7 lib/enrich-local.js
   The half of enrichment that runs in the browser, at capture time,
   with no network and no API key.

   Only what the bytes in hand allow: an image's size, palette,
   blurhash and capture date; a url's domain, a title guessed from
   its path, and a kind guessed from its shape. Reading the page
   itself needs a cross-origin fetch, so that is CI's job
   (tools/enrich/), which reuses palette() and the blurhash encoder
   from here so both sides agree.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var Blur = global.ClosetBlur;

  /* ---------------- images ---------------- */

  function loadBitmap(blobOrUrl) {
    if (typeof blobOrUrl === 'string') {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = function () { resolve(img); };
        img.onerror = function () { reject(new Error('could not load image')); };
        img.src = blobOrUrl;
      });
    }
    if (global.createImageBitmap) return createImageBitmap(blobOrUrl);
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blobOrUrl);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }

  /* Draw into a small offscreen canvas once; everything else reads
     from that one ImageData rather than touching the full-size
     bitmap again. */
  function sample(bitmap, size) {
    size = size || 48;
    var w = bitmap.width || bitmap.naturalWidth;
    var h = bitmap.height || bitmap.naturalHeight;
    var scale = Math.min(size / w, size / h, 1);
    var sw = Math.max(1, Math.round(w * scale));
    var sh = Math.max(1, Math.round(h * scale));

    var canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0, sw, sh);
    return { data: ctx.getImageData(0, 0, sw, sh), w: sw, h: sh, fullW: w, fullH: h };
  }

  /* ---------------- palette ----------------
     k-means in RGB. Not the most perceptually correct space, but it
     is fifteen lines, it runs on 2 000 pixels, and the result is a
     colour you can search by \u2014 which is all the card needs. */

  function palette(imageData, k, iterations) {
    k = k || 5;
    iterations = iterations || 8;
    var px = imageData.data;

    var points = [];
    for (var i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 128) continue;            /* ignore transparency */
      points.push([px[i], px[i + 1], px[i + 2]]);
    }
    if (!points.length) return [];
    if (points.length <= k) {
      return points.map(function (p) { return toHex(p); });
    }

    /* k-means++ -ish seeding: spread the first centroids out rather
       than picking at random, which otherwise collapses two clusters
       onto the same colour on flat images. */
    var centroids = [points[0].slice()];
    while (centroids.length < k) {
      var best = null, bestDist = -1;
      for (var s = 0; s < points.length; s += Math.max(1, Math.floor(points.length / 256))) {
        var d = Infinity;
        for (var c = 0; c < centroids.length; c++) {
          d = Math.min(d, dist2(points[s], centroids[c]));
        }
        if (d > bestDist) { bestDist = d; best = points[s]; }
      }
      centroids.push(best.slice());
    }

    var counts = new Array(k).fill(0);
    for (var it = 0; it < iterations; it++) {
      var sums = centroids.map(function () { return [0, 0, 0]; });
      counts = new Array(k).fill(0);

      for (var p = 0; p < points.length; p++) {
        var nearest = 0, nd = Infinity;
        for (var q = 0; q < k; q++) {
          var dd = dist2(points[p], centroids[q]);
          if (dd < nd) { nd = dd; nearest = q; }
        }
        sums[nearest][0] += points[p][0];
        sums[nearest][1] += points[p][1];
        sums[nearest][2] += points[p][2];
        counts[nearest]++;
      }

      for (var m = 0; m < k; m++) {
        if (!counts[m]) continue;
        centroids[m] = [
          sums[m][0] / counts[m],
          sums[m][1] / counts[m],
          sums[m][2] / counts[m]
        ];
      }
    }

    /* Collapse centroids that landed on practically the same colour.
       A flat image drives every cluster into one corner of the space
       and you get five shades of the same green, which is useless to
       look at and worse to search by. */
    var kept = [];
    centroids
      .map(function (c, i) { return { rgb: c, n: counts[i] }; })
      .filter(function (c) { return c.n > 0; })
      .sort(function (a, b) { return b.n - a.n; })
      .forEach(function (c) {
        var near = kept.some(function (k) { return dist2(c.rgb, k.rgb) < MERGE_DIST2; });
        if (!near) kept.push(c);
      });

    return kept.map(function (c) { return toHex(c.rgb); });
  }

  /* ~34 units of RGB distance. Below this two swatches read as the
     same colour at the size a card shows them. */
  var MERGE_DIST2 = 1200;

  function dist2(a, b) {
    var dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
    return dr * dr + dg * dg + db * db;
  }

  function toHex(c) {
    return '#' + [c[0], c[1], c[2]].map(function (v) {
      var n = Math.max(0, Math.min(255, Math.round(v)));
      return (n < 16 ? '0' : '') + n.toString(16);
    }).join('');
  }

  /* ---------------- EXIF ----------------
     When the photograph was taken, and nothing else. GPS is not read
     on purpose: anything stored on an entry can end up published. */

  function exif(arrayBuffer) {
    var view = new DataView(arrayBuffer);
    if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return null;  /* not a JPEG */

    var offset = 2;
    var app1 = -1;
    while (offset < view.byteLength - 4) {
      if (view.getUint8(offset) !== 0xff) break;
      var marker = view.getUint8(offset + 1);
      var size = view.getUint16(offset + 2);
      if (marker === 0xe1) { app1 = offset + 4; break; }
      if (marker === 0xda) break;                      /* start of scan */
      offset += 2 + size;
    }
    if (app1 < 0) return null;

    /* "Exif\0\0" */
    if (view.getUint32(app1) !== 0x45786966) return null;
    var tiff = app1 + 6;

    var endian = view.getUint16(tiff);
    var little = endian === 0x4949;
    if (!little && endian !== 0x4d4d) return null;
    if (view.getUint16(tiff + 2, little) !== 0x002a) return null;

    var ifd0 = tiff + view.getUint32(tiff + 4, little);
    var tags = readIFD(view, ifd0, tiff, little);

    var out = { taken: null };

    var exifPtr = tags[0x8769];
    if (exifPtr) {
      var sub = readIFD(view, tiff + exifPtr, tiff, little);
      var when = sub[0x9003] || sub[0x9004] || tags[0x0132];
      if (when) out.taken = normaliseExifDate(when);
    } else if (tags[0x0132]) {
      out.taken = normaliseExifDate(tags[0x0132]);
    }

    return out;
  }

  function readIFD(view, start, tiff, little) {
    var tags = {};
    if (start + 2 > view.byteLength) return tags;
    var count = view.getUint16(start, little);
    for (var i = 0; i < count; i++) {
      var dir = start + 2 + i * 12;
      if (dir + 12 > view.byteLength) break;
      var tag = view.getUint16(dir, little);
      var type = view.getUint16(dir + 2, little);
      var num = view.getUint32(dir + 4, little);
      var valueOffset = dir + 8;
      var size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }[type] || 1;
      if (size * num > 4) valueOffset = tiff + view.getUint32(dir + 8, little);
      if (valueOffset + size * num > view.byteLength) continue;

      if (type === 2) {                                 /* ASCII */
        var str = '';
        for (var c = 0; c < num - 1; c++) {
          str += String.fromCharCode(view.getUint8(valueOffset + c));
        }
        tags[tag] = str;
      } else if (type === 3) {
        tags[tag] = view.getUint16(valueOffset, little);
      } else if (type === 4) {
        tags[tag] = view.getUint32(valueOffset, little);
      } else if (type === 5) {                          /* rationals */
        var vals = [];
        for (var r = 0; r < num; r++) {
          var n = view.getUint32(valueOffset + r * 8, little);
          var d = view.getUint32(valueOffset + r * 8 + 4, little);
          vals.push(d ? n / d : 0);
        }
        tags[tag] = num === 1 ? vals[0] : vals;
      }
    }
    return tags;
  }

  /* EXIF writes "2024:06:19 13:41:49" in the camera's local time with
     no zone, so it stays zoneless rather than pretending to be UTC. */
  function normaliseExifDate(str) {
    var m = String(str).match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
    if (!m || m[1] === '0000') return null;
    return m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6];
  }


  /* ---------------- the one call capture makes ---------------- */

  function fromImage(blob) {
    var out = { dims: null, palette: [], blur: '', taken: null };

    var exifRead = (blob && blob.arrayBuffer)
      ? blob.arrayBuffer().then(function (buf) {
          try { return exif(buf); } catch (e) { return null; }
        }).catch(function () { return null; })
      : Promise.resolve(null);

    return Promise.all([loadBitmap(blob), exifRead]).then(function (res) {
      var bitmap = res[0];
      var meta = res[1];

      var s = sample(bitmap, 48);
      out.dims = [s.fullW, s.fullH];
      try { out.palette = palette(s.data, 5); } catch (e) { out.palette = []; }

      /* The hash wants a smaller, squarer sample than the palette. */
      if (Blur) {
        try {
          var small = sample(bitmap, 32);
          out.blur = Blur.encode(small.data.data, small.w, small.h, 4, 3);
        } catch (e) { out.blur = ''; }
      }

      if (meta) out.taken = meta.taken;
      if (bitmap.close) bitmap.close();
      return out;
    });
  }

  /* ---------------- urls ----------------
     What a link says about itself without being fetched. */

  function fromUrl(raw) {
    var out = { site: '', title: '', kind: 'link' };
    var url;
    try { url = new URL(raw); } catch (e) { return out; }
    out.site = url.hostname.replace(/^www\./, '');
    out.kind = guessKind(url);
    out.title = out.kind === 'repo'
      ? url.pathname.split('/').filter(Boolean).slice(0, 2).join('/')
      : titleFromPath(url.pathname);
    return out;
  }

  /* The most sentence-like path segment, as words. News sites put the
     headline in the path and an id at the end
     (/news/dmk-delimitation-stand-how-it-departs/article71761447.ece),
     so the last segment is often the wrong one. Empty when nothing
     reads like words; the caller falls back to the domain. CI calls
     this too, to recognise a title it is allowed to replace. */
  function titleFromPath(pathname) {
    var best = '', bestScore = 0;
    String(pathname || '').split('/').forEach(function (seg) {
      var text;
      try { text = decodeURIComponent(seg); } catch (e) { text = seg; }
      text = text.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[-_+.]+/g, ' ').trim();
      var words = text.split(/\s+/).filter(function (w) {
        /* Escaped, not literal: Safari reads extension scripts as
           Windows-1252, which turns a literal range backwards. */
        return /^[a-z\u00c0-\uffff']{2,}$/i.test(w);
      });
      if (words.length > bestScore) { bestScore = words.length; best = text; }
    });
    if (bestScore < 2) return '';
    best = best.replace(/(\s+\d+)+$/, '').toLowerCase();
    if (best.length > 90) best = best.slice(0, 90).replace(/\s+\S*$/, '') + '\u2026';
    return best;
  }

  var IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|bmp|svg|heic)(\?|#|$)/i;
  var VIDEO_EXT = /\.(mp4|webm|mov|m4v)(\?|#|$)/i;
  var AUDIO_EXT = /\.(mp3|wav|m4a|ogg|flac)(\?|#|$)/i;

  /* Sites whose urls say what they point at. [kind, host, path]: the
     host regex is tested against the hostname without `www.`, the path
     regex (optional) against the pathname. First match wins. CI uses
     the same table, before it looks at the page. */
  var DOMAIN_RULES = [
    ['video',   /(^|\.)youtube\.com$|^youtu\.be$/, null],
    ['video',   /(^|\.)vimeo\.com$/, /^\/\d+/],
    ['video',   /(^|\.)twitch\.tv$/, /^\/videos\//],
    ['video',   /(^|\.)tiktok\.com$/, /\/video\/\d+/],
    ['video',   /(^|\.)dailymotion\.com$/, /^\/video\//],
    ['repo',    /^(github\.com|gitlab\.com|codeberg\.org)$/, /^\/[^/]+\/[^/]+/],
    ['product', /(^|\.)amazon\.[a-z.]+$/, /\/(dp|gp\/product)\//],
    ['product', /(^|\.)etsy\.com$/, /^\/listing\//],
    ['product', /(^|\.)ebay\.[a-z.]+$/, /^\/itm\//],
    ['book',    /(^|\.)goodreads\.com$/, /^\/book\/show\//],
    ['book',    /(^|\.)openlibrary\.org$/, /^\/(works|books)\//],
    ['movie',   /(^|\.)imdb\.com$/, /^\/title\//],
    ['movie',   /(^|\.)letterboxd\.com$/, /^\/film\//],
    ['audio',   /^open\.spotify\.com$/, /^\/(track|album|episode|show|playlist)\//],
    ['audio',   /(^|\.)soundcloud\.com$/, /^\/[^/]+\/[^/]+/],
    ['audio',   /\.bandcamp\.com$/, /^\/(track|album)\//],
    ['audio',   /^(music|podcasts)\.apple\.com$/, null],
    ['post',    /(^|\.)reddit\.com$/, /\/comments\//],
    ['post',    /^(x|twitter)\.com$/, /\/status\/\d+/],
    ['post',    /^bsky\.app$/, /\/post\//],
    ['post',    /^news\.ycombinator\.com$/, /^\/item/],
    ['post',    /^threads\.(net|com)$/, /\/post\//],
    ['post',    /(^|\.)instagram\.com$/, /^\/(p|reel|reels|tv)\/[\w-]+/],
    ['article', /\.wikipedia\.org$/, /^\/wiki\/[^:]+$/],
    ['article', /^arxiv\.org$/, /^\/abs\//],
    ['article', /(^|\.)medium\.com$/, /\/[^/]*-[0-9a-f]{8,}$/],
    ['article', /\.substack\.com$/, /^\/p\//]
  ];

  /* The kind a site rule gives this url, or null. Accepts a URL or a
     string. */
  function kindFromDomain(url) {
    if (typeof url === 'string') {
      try { url = new URL(url); } catch (e) { return null; }
    }
    var host = url.hostname.replace(/^www\./, '').toLowerCase();
    for (var i = 0; i < DOMAIN_RULES.length; i++) {
      var r = DOMAIN_RULES[i];
      if (r[1].test(host) && (!r[2] || r[2].test(url.pathname))) return r[0];
    }
    return null;
  }

  function guessKind(url) {
    var path = url.pathname;
    var byDomain = kindFromDomain(url);
    if (byDomain) return byDomain;
    if (IMAGE_EXT.test(path)) return 'image';
    if (VIDEO_EXT.test(path)) return 'video';
    if (AUDIO_EXT.test(path)) return 'audio';
    if (/\.pdf(\?|#|$)/i.test(path)) return 'pdf';

    /* A path with some depth is usually a piece of writing; a bare
       domain usually is not. CI corrects this either way. */
    if (path.split('/').filter(Boolean).length >= 2) return 'article';
    return 'link';
  }

  /* ---------------- text ---------------- */

  /* Whether pasted words read as a quote: they open with a quotation
     mark and end with who said it (\u201c\u2026\u201d \u2014 Brian Eno), or are
     wrapped whole in quotation marks. Long passages count; a note
     that only starts with a quoted word does not. Invisible
     direction marks (copied off some sites) are ignored. */
  var OPEN_Q = /^["\u201c\u201e\u00ab\u2018'\u300c]/;
  var CLOSE_Q = /["\u201d\u00bb\u2019'\u300d]$/;
  var BY = /(?:^|\n|["\u201d\u00bb\u2019'\u300d.!?\u2026]\s*)[-\u2013\u2014\u2015~]{1,2}\s*([^\n\-\u2013\u2014\u2015~"\u201c\u201d]{2,80})$/;

  function looksLikeQuote(text) {
    var t = String(text || '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim();
    if (t.length < 12 || t.length > 6000 || !OPEN_Q.test(t)) return false;
    var by = t.match(BY);
    if (by) {
      var who = by[1].trim();
      return who.split(/\s+/).length <= 8 && !/[.!?]$/.test(who) && !/https?:/i.test(who);
    }
    /* No attribution: the whole thing in one pair of marks. */
    return CLOSE_Q.test(t) && !/["\u201c\u201d]/.test(t.slice(1, -1).replace(/\n/g, ' ')) && t.indexOf('\n\n') === -1;
  }

  var api = {
    looksLikeQuote: looksLikeQuote,
    fromImage: fromImage,
    fromUrl: fromUrl,
    guessKind: guessKind,
    kindFromDomain: kindFromDomain,
    titleFromPath: titleFromPath,
    palette: palette,
    exif: exif,
    sample: sample,
    loadBitmap: loadBitmap,
    toHex: toHex,
    IMAGE_EXT: IMAGE_EXT,
    VIDEO_EXT: VIDEO_EXT,
    AUDIO_EXT: AUDIO_EXT
  };

  global.ClosetEnrich = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
