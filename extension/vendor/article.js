/* ------------------------------------------------------------------
   closet \u00b7 lib/article.js
   An article, as the markdown the reader understands: headings,
   paragraphs, lists, quotes, and `![alt](url)` on a line of its own
   where a picture stood. Shared by CI (tools/enrich/lib/page.mjs,
   on Readability's output in jsdom) and the extension (injected into
   the page you save, after vendor/readability.js), so an article
   reads the same whichever of them archived it.

   DOM only, no other globals: in the extension it runs inside
   someone else's page.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var BLOCKS = { P: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, LI: 1, BLOCKQUOTE: 1, PRE: 1, FIGURE: 1, IMG: 1, PICTURE: 1, TABLE: 1 };

  function clean(text, max) {
    var s = String(text || '').replace(/\s+/g, ' ').trim();
    return max && s.length > max ? s.slice(0, max - 1).replace(/\s+$/, '') + '\u2026' : s;
  }

  function absolute(base, maybeRelative) {
    if (!maybeRelative) return '';
    try { return new URL(maybeRelative, base).href; } catch (e) { return ''; }
  }

  function countWords(text) {
    var t = String(text || '').trim();
    return t ? t.split(/\s+/).length : 0;
  }

  /* The biggest real picture an <img> offers: srcset beats src, and
     lazy loaders hide the real url in data-* while src is a
     placeholder. */
  function imageUrl(img, base) {
    var pic = img.closest && img.closest('picture');
    var sets = [img.getAttribute('srcset'), img.getAttribute('data-srcset')];
    if (pic) {
      Array.prototype.forEach.call(pic.querySelectorAll('source'), function (s) {
        sets.push(s.getAttribute('srcset') || s.getAttribute('data-srcset'));
      });
    }
    var best = null, bestW = 0;
    sets.filter(Boolean).forEach(function (set) {
      set.split(/,\s+(?=\S)/).forEach(function (part) {
        var bits = part.trim().split(/\s+/);
        var u = bits[0], size = bits[1];
        var w = size && /w$/.test(size) ? parseInt(size, 10) : size && /x$/.test(size) ? parseFloat(size) * 1000 : 1;
        if (u && w >= bestW) { best = u; bestW = w; }
      });
    });
    var raw = best || img.getAttribute('data-src') || img.getAttribute('data-original') ||
      img.getAttribute('data-lazy-src') || img.getAttribute('src') || '';
    if (!raw || /^data:/.test(raw)) return '';
    var abs = absolute(base, raw);
    return /^https?:/.test(abs) ? abs : '';
  }

  /* A 1x1 tracker, a spacer, an avatar-sized icon: not worth keeping. */
  function tooSmall(img) {
    var w = parseInt(img.getAttribute('width') || '0', 10);
    var h = parseInt(img.getAttribute('height') || '0', 10);
    return (w && w < 80) || (h && h < 80);
  }

  function inline(node) {
    return clean(node.textContent || '');
  }

  /* Readability's cleaned HTML (as a document or element) \u2192 markdown.
     Pictures keep their reading order; `images` lists their urls once
     each. */
  function markdown(root, base) {
    var lines = [];
    var images = [];
    function push(line) { if (line) lines.push(line, ''); }

    function picture(img, caption) {
      if (tooSmall(img)) return;
      var u = imageUrl(img, base);
      if (!u) return;
      if (images.indexOf(u) < 0) images.push(u);
      /* Its own alt only: the caption follows as text already. */
      var alt = clean(img.getAttribute('alt') || '', 200).replace(/[\[\]]/g, '');
      push('![' + alt + '](' + u + ')');
      if (caption) push('> ' + caption);
    }

    function walk(node) {
      Array.prototype.slice.call(node.children).forEach(function (el) {
        var tag = el.tagName;
        if (tag === 'IMG') { picture(el, ''); return; }
        if (tag === 'FIGURE' || tag === 'PICTURE') {
          var cap = el.querySelector('figcaption');
          var caption = cap ? inline(cap) : '';
          var imgs = el.querySelectorAll('img');
          if (imgs.length) {
            Array.prototype.forEach.call(imgs, function (img, i) { picture(img, i === imgs.length - 1 ? caption : ''); });
          } else if (caption) push(caption);
          return;
        }
        if (/^H[1-6]$/.test(tag)) {
          push(new Array(Math.min(4, Number(tag[1]) + 1) + 1).join('#') + ' ' + inline(el));
          return;
        }
        if (tag === 'LI') {
          lines.push((el.parentElement && el.parentElement.tagName === 'OL' ? '1. ' : '- ') + inline(el));
          Array.prototype.forEach.call(el.querySelectorAll('img'), function (img) { picture(img, ''); });
          return;
        }
        if (tag === 'BLOCKQUOTE') { push('> ' + inline(el)); return; }
        if (tag === 'PRE' || tag === 'TABLE') { push(inline(el)); return; }
        if (tag === 'P') {
          /* A paragraph that holds a picture: the text, then the picture. */
          var pimgs = Array.prototype.slice.call(el.querySelectorAll('img'));
          pimgs.forEach(function (img) { img.parentNode.removeChild(img); });
          push(inline(el));
          pimgs.forEach(function (img) { picture(img, ''); });
          return;
        }
        /* A wrapper (div, section, ul, ol\u2026): its blocks, or its text. */
        var hasBlocks = Array.prototype.some.call(el.querySelectorAll('*'), function (c) { return BLOCKS[c.tagName]; });
        if (hasBlocks) {
          walk(el);
          if (tag === 'UL' || tag === 'OL') lines.push('');
        } else {
          push(inline(el));
        }
      });
    }

    walk(root.body || root);
    return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), images: images };
  }

  /* The file written to content/<id>.md, by either side: a title
     line, a quoted provenance line, then the article. The reader
     skips the first `# ` line and shows the `>` lines as a note. */
  function fileText(o) {
    return [
      '# ' + (o.title || o.id || ''),
      '',
      '> Archived from ' + o.url + ' on ' + String(o.date || new Date().toISOString()).slice(0, 10),
      o.author ? '> by ' + o.author : '',
      '',
      o.text
    ].join('\n') + '\n';
  }

  /* The remote pictures a content file still points at (a browser
     capture, before CI has made its own copies). */
  function remoteImages(text) {
    var out = [];
    String(text || '').split('\n').forEach(function (line) {
      var m = line.match(/^!\[[^\]]*\]\((https?:\/\/.+)\)$/);
      if (m && out.indexOf(m[1]) < 0) out.push(m[1]);
    });
    return out;
  }

  var api = {
    markdown: markdown,
    imageUrl: imageUrl,
    fileText: fileText,
    remoteImages: remoteImages,
    countWords: countWords,
    clean: clean
  };

  global.ClosetArticle = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
