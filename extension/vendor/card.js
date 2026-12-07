/* ------------------------------------------------------------------
   closet \u00b7 card.js
   The shared entry model + renderer. Loaded as a classic script by
   the canvas (index.html), the settings page (admin/) and the capture
   surface (capture/), so every preview is the real card, not an
   approximation.

   Three shapes of the same entry:
     createCard   the full card: head, body, tags (capture's preview)
     createTile   the canvas's card: the thing itself, caption below
     createRow    one line, for the canvas's list view

   The renderer follows from what the entry holds (Schema.layoutOf);
   its kind (lib/schema.js kindOf) refines the sigil. Pages a post or
   note links to (derived.shares) are drawn inside it.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var Schema = global.ClosetSchema || null;

  /* Every renderer (Schema.layoutOf picks one) and its three-letter
     fallback sigil. */
  var TYPES = {
    text:      { sigil: 'TXT', label: 'text' },
    image:     { sigil: 'IMG', label: 'image' },
    link:      { sigil: 'LNK', label: 'link' },
    text_link: { sigil: 'REF', label: 'text + link' },
    youtube:   { sigil: 'VID', label: 'youtube' },
    article:   { sigil: 'ART', label: 'article' },
    quote:     { sigil: 'QUO', label: 'quote' },
    pdf:       { sigil: 'PDF', label: 'pdf' },
    video:     { sigil: 'MOV', label: 'video file' }
  };

  function typeInfo(type) {
    return TYPES[type] || { sigil: '???', label: type || 'unknown' };
  }

  /* Which renderer draws this entry: worked out from what it holds. */
  function renderType(entry) {
    if (Schema) return Schema.layoutOf(entry);
    return (entry && TYPES[entry.type]) ? entry.type : 'text';
  }

  /* The type's sigil, except that a link CI identified as a repo, a
     book, a product\u2026 says so. */
  function sigilFor(entry) {
    var type = renderType(entry);
    var k = Schema ? Schema.kindOf(entry) : (entry && entry.derived && entry.derived.kind);
    if (Schema && (type === 'link' || type === 'article') && Schema.LINK_KINDS[k]) {
      return Schema.KINDS[k].sigil;
    }
    /* \u2026and a picture CI recognised as a screenshot, a meme\u2026 */
    if (Schema && type === 'image' && Schema.IMAGE_KINDS[k] && Schema.KINDS[k]) {
      return Schema.KINDS[k].sigil;
    }
    return typeInfo(type).sigil;
  }

  /* Point `img` at `path`: directly when the site serves it, through
     lib/private-media.js when it is private or not pushed yet. */
  function setImage(img, entry, path, variant) {
    var M = global.ClosetMedia;
    if (M && M.handles(entry, path)) {
      M.attach(img, entry, path, { variant: variant });
      return;
    }
    img.src = resolveSrc(path);
    /* CI makes @640/@1280 copies of pictures, never of favicons. */
    if (variant !== 'icon') applySrcset(img, entry, path);
  }

  function entryTitle(entry) {
    if (Schema) return Schema.entryTitle(entry);
    if (!entry) return '';
    return entry.title || entry.linkText || entry.alt ||
      (entry.text ? entry.text.split('\n')[0].slice(0, 64) : '') ||
      entry.url || entry.id || 'untitled';
  }

  /* The title a card heads with, when it has one: yours, or the
     machine's quiet name where nobody named it (Schema.machineTitle). */
  function namedTitle(entry) {
    var mt = Schema && Schema.machineTitle ? Schema.machineTitle(entry) : '';
    return mt || entry.title || '';
  }

  /* Everything searchable about an entry, lowercased once. */
  function searchText(entry) {
    if (Schema) return Schema.searchDoc(entry);
    return [
      entry.title, entry.text, entry.alt, entry.linkText, entry.url,
      entry.id, (entry.tags || []).join(' ')
    ].filter(Boolean).join(' ').toLowerCase();
  }

  function slugify(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
  }

  function parseYouTubeId(input) {
    var s = String(input || '').trim();
    if (!s) return '';
    if (/^[\w-]{11}$/.test(s)) return s;
    var m =
      s.match(/[?&]v=([\w-]{11})/) ||
      s.match(/youtu\.be\/([\w-]{11})/) ||
      s.match(/\/(?:embed|shorts|live|v)\/([\w-]{11})/);
    return m ? m[1] : s;
  }

  /* Resolve an upload path against wherever the page is served from, so
     /uploads/x.jpg works from /, /admin/ and /capture/ alike. */
  function resolveSrc(src) {
    var s = String(src || '');
    if (!s) return '';
    if (/^(https?:|data:|blob:)/i.test(s)) return s;
    if (s.charAt(0) === '/') return (global.CLOSET_BASE || '') + s;
    return s;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function derivedOf(entry) {
    return (entry && entry.derived) || {};
  }

  /* A frame that already has the right colour before the image loads:
     the blurhash if CI has written one, the dominant colour if not.
     Kills the white-flash-then-reflow the canvas does today. */
  function paintPlaceholder(frame, entry) {
    var d = derivedOf(entry);
    if (d.blur && global.ClosetBlur) {
      try {
        frame.style.backgroundImage = 'url(' + global.ClosetBlur.toDataURL(d.blur) + ')';
        frame.style.backgroundSize = 'cover';
        frame.style.backgroundPosition = 'center';
        return;
      } catch (e) { /* fall through to the flat colour */ }
    }
    if (d.palette && d.palette.length) frame.style.background = d.palette[0];
  }

  /* Reserve the right box before the bytes arrive, so masonry does not
     jump when images settle. */
  function reserveRatio(frame, entry) {
    var d = derivedOf(entry);
    if (d.dims && d.dims[0] && d.dims[1]) {
      frame.style.aspectRatio = d.dims[0] + ' / ' + d.dims[1];
    }
  }

  /* The canvas draws a card around 320px wide and the archive holds
     full-size photographs. CI writes @640 and @1280 webp next to
     every original; this points the browser at them and lets it
     choose. Entries with no derivatives are unaffected. */
  function applySrcset(img, entry, path) {
    var d = derivedOf(entry);
    var widths = d.srcset || [];
    if (!widths.length || !path || /^(https?:|data:|blob:)/i.test(path)) return;

    var base = String(path).replace(/\.[^.]+$/, '');
    img.srcset = widths.map(function (w) {
      return resolveSrc(base + '@' + w + '.webp') + ' ' + w + 'w';
    }).join(', ');
    /* Cards are one of three widths depending on the view; 640px is
       the widest a card's image is ever laid out at. */
    img.sizes = '(max-width: 720px) 90vw, 400px';
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); }
    catch (e) { return ''; }
  }

  function readingTime(words) {
    if (!words) return '';
    var mins = Math.max(1, Math.round(words / 220));
    return mins + ' min';
  }

  /* ---------------- the renderer ----------------
     opts:
       index        number shown in the corner (1-based); omit to hide
       compact      render the single-line catalogue row
       interactive  wire up the lightbox / expand behaviours
       lazyVideo    poster image instead of a live iframe
       onImageClick(entry, imgEl)
       onLoad()     fired when media settles, so layout can re-measure
  */
  function createCard(entry, opts) {
    opts = opts || {};
    var rt = renderType(entry);
    var d = derivedOf(entry);

    var card = el('article', 'card card--' + rt);
    card.dataset.type = rt;
    if (d.kind) card.dataset.kind = d.kind;
    if (entry.id) card.dataset.id = entry.id;
    if (entry.public === false) card.classList.add('card--private');
    if (opts.compact) card.classList.add('card--compact');

    /* head: index \u00b7 sigil \u00b7 title */
    var head = el('header', 'card__head');
    var meta = el('div', 'card__meta');
    if (opts.index != null) {
      meta.appendChild(el('span', 'card__idx', String(opts.index).padStart(3, '0')));
    }
    meta.appendChild(el('span', 'card__sigil', sigilFor(entry)));
    if (entry.public === false) {
      meta.appendChild(el('span', 'card__lock', '\u00b7private'));
    }
    if (d.dead) {
      card.classList.add('card--dead');
      var dead = el('span', 'card__dead', '\u00b7dead');
      dead.title = 'the link no longer answers';
      meta.appendChild(dead);
    }
    if (entry.__dirty) {
      var dot = el('span', 'card__unsynced');
      dot.title = 'not synced yet';
      meta.appendChild(dot);
    }
    head.appendChild(meta);

    var titleText = namedTitle(entry) || (opts.compact ? entryTitle(entry) : '');
    if (titleText) head.appendChild(el('h3', 'card__title', titleText));

    /* Small actions in the head: more like this, edit, read\u2026 */
    if (opts.actions && opts.actions.length) {
      var acts = el('div', 'card__acts');
      opts.actions.forEach(function (a) {
        var b = el('button', 'card__act card__act--' + a.key, a.label);
        b.type = 'button';
        b.title = a.title || a.key;
        b.setAttribute('aria-label', a.title || a.key);
        b.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (opts.isDragging && opts.isDragging()) return;
          a.onClick(entry, card);
        });
        acts.appendChild(b);
      });
      head.appendChild(acts);
    }
    card.appendChild(head);

    /* body */
    var body = el('div', 'card__body');
    var content = buildContent(entry, rt, opts);
    if (content) body.appendChild(content);
    var inside = linksEl(entry, 'card__links');
    if (inside) body.appendChild(inside);
    card.appendChild(body);

    /* Your tags, then \u2014 only where asked for, never on the public
       canvas \u2014 the ones CI suggested. */
    var yours = entry.tags || [];
    var auto = !opts.suggestions ? [] : (Schema ? Schema.suggestedTags(entry) :
      (d.autoTags || []).filter(function (t) { return yours.indexOf(t) === -1; }));
    if (yours.length || auto.length) {
      var tags = el('footer', 'card__tags');
      yours.forEach(function (t) {
        if (!opts.onTagClick) { tags.appendChild(el('span', 'card__tag', t)); return; }
        var b = el('button', 'card__tag card__tag--link', t);
        b.type = 'button';
        b.title = 'show everything tagged ' + t;
        b.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (opts.isDragging && opts.isDragging()) return;
          opts.onTagClick(t);
        });
        tags.appendChild(b);
      });
      auto.forEach(function (t) {
        /* Read-only (the console's preview), or accept / dismiss. */
        if (!opts.onSuggestion) {
          var chip = el('span', 'card__tag card__tag--auto', t);
          chip.title = 'suggested';
          tags.appendChild(chip);
          return;
        }
        var wrap = el('span', 'card__tag card__tag--auto card__tag--live');
        var yes = el('button', 'card__tag-yes', t);
        yes.type = 'button';
        yes.title = 'add the suggested tag \u201c' + t + '\u201d';
        var no = el('button', 'card__tag-no', '\u00d7');
        no.type = 'button';
        no.title = 'dismiss \u201c' + t + '\u201d for good';
        no.setAttribute('aria-label', 'dismiss ' + t);
        [[yes, true], [no, false]].forEach(function (pair) {
          pair[0].addEventListener('click', function (ev) {
            ev.stopPropagation();
            if (opts.isDragging && opts.isDragging()) return;
            opts.onSuggestion(entry, t, pair[1]);
          });
        });
        wrap.append(yes, no);
        tags.appendChild(wrap);
      });
      card.appendChild(tags);
    }

    if (opts.compact && opts.interactive) wireCompact(card, opts);
    return card;
  }

  /* ---------------- per-type content ---------------- */

  function buildContent(entry, rt, opts) {
    var onLoad = opts.onLoad || function () {};
    var d = derivedOf(entry);

    if (rt === 'image') {
      var frame = el('div', 'card__frame');
      reserveRatio(frame, entry);
      paintPlaceholder(frame, entry);
      var img = el('img', 'card__img');
      setImage(img, entry, entry.src, 'card');
      img.alt = entry.alt || (entry.derived && entry.derived.caption) || entry.title || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.draggable = false;
      img.addEventListener('load', function () {
        frame.classList.add('is-loaded');
        onLoad();
      });
      img.addEventListener('error', function () {
        if (frame.classList.contains('is-broken')) return;
        frame.classList.add('is-broken');
        var why = img.dataset.why === 'rate' ? 'GitHub API limit \u2014 try later'
          : entry.public === false ? 'private image unavailable' : 'image not found';
        frame.appendChild(el('div', 'card__broken', why));
        onLoad();
      });
      if (opts.interactive && opts.onImageClick) {
        frame.classList.add('is-zoomable');
        frame.addEventListener('click', function (ev) {
          ev.stopPropagation();
          opts.onImageClick(entry, img);
        });
      }
      frame.appendChild(img);
      return frame;
    }

    if (rt === 'text') {
      return el('div', 'card__text', entry.text || '');
    }

    if (rt === 'quote') {
      var quote = el('blockquote', 'card__quote');
      quote.appendChild(el('p', 'card__quote-body', entry.text || ''));
      if (entry.url) {
        var cite = el('a', 'card__link card__link--inline',
          entry.linkText || d.author || hostOf(entry.url));
        cite.href = entry.url;
        cite.target = '_blank';
        cite.rel = 'noopener noreferrer';
        cite.appendChild(el('span', 'card__link-arrow', '\u2197'));
        quote.appendChild(cite);
      } else if (d.author) {
        quote.appendChild(el('span', 'card__cite', d.author));
      }
      return quote;
    }

    if (rt === 'link') {
      var a = el('a', 'card__link', entry.linkText || entry.title || entry.url || '');
      a.href = entry.url || '#';
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.appendChild(el('span', 'card__link-arrow', '\u2197'));
      return a;
    }

    if (rt === 'text_link') {
      var wrap = el('div', 'card__text');
      if (entry.text) wrap.appendChild(document.createTextNode(entry.text));
      var ref = el('a', 'card__link card__link--inline', entry.linkText || entry.url || '');
      ref.href = entry.url || '#';
      ref.target = '_blank';
      ref.rel = 'noopener noreferrer';
      ref.appendChild(el('span', 'card__link-arrow', '\u2197'));
      wrap.appendChild(el('span', 'card__text-break'));
      wrap.appendChild(ref);
      return wrap;
    }

    /* The rich link: what a bare url becomes once CI has read it. */
    if (rt === 'article') {
      var art = el('a', 'card__article');
      art.href = entry.url || '#';
      art.target = '_blank';
      art.rel = 'noopener noreferrer';

      if (d.hero) {
        var hf = el('div', 'card__frame card__frame--hero');
        reserveRatio(hf, entry);
        paintPlaceholder(hf, entry);
        var hero = el('img', 'card__img');
        setImage(hero, entry, d.hero, 'card');
        hero.alt = '';
        hero.loading = 'lazy';
        hero.decoding = 'async';
        hero.addEventListener('load', function () {
          hf.classList.add('is-loaded');
          onLoad();
        });
        hero.addEventListener('error', function () { hf.remove(); onLoad(); });
        hf.appendChild(hero);
        art.appendChild(hf);
      }

      var line = el('div', 'card__source');
      if (d.favicon) {
        var fav = el('img', 'card__favicon');
        setImage(fav, entry, d.favicon, 'icon');
        fav.alt = '';
        fav.loading = 'lazy';
        fav.addEventListener('error', function () { fav.remove(); });
        line.appendChild(fav);
      }
      var bits = [d.site || hostOf(entry.url), d.author, readingTime(d.words), d.price]
        .filter(Boolean);
      line.appendChild(el('span', 'card__source-text', bits.join(' \u00b7 ')));
      line.appendChild(el('span', 'card__link-arrow', '\u2197'));
      art.appendChild(line);

      if (d.summary) art.appendChild(el('p', 'card__summary', d.summary));
      return art;
    }

    if (rt === 'pdf') {
      var doc = el('a', 'card__doc');
      var pdfMedia = global.ClosetMedia;
      if (pdfMedia && pdfMedia.handles(entry, entry.src)) {
        doc.href = '#';
        doc.addEventListener('click', function (event) {
          if (doc.getAttribute('href') !== '#') return;
          event.preventDefault();
          var tab = global.open('about:blank', '_blank');
          if (tab) tab.opener = null;
          pdfMedia.url(entry, entry.src, 'full').then(function (u) {
            if (u) doc.href = u;
            if (!tab) return;
            if (u) tab.location.replace(u);
            else tab.close();
          }).catch(function () { if (tab) tab.close(); });
        });
      } else doc.href = resolveSrc(entry.src || entry.url || '#');
      doc.target = '_blank';
      doc.rel = 'noopener noreferrer';
      doc.appendChild(el('span', 'card__doc-mark', 'PDF'));
      var docMeta = el('div', 'card__doc-meta');
      docMeta.appendChild(el('span', 'card__doc-name',
        entry.linkText || entryTitle(entry)));
      if (d.words) {
        docMeta.appendChild(el('span', 'card__doc-size',
          d.words.toLocaleString() + ' words'));
      }
      doc.appendChild(docMeta);
      if (d.summary) doc.appendChild(el('p', 'card__summary', d.summary));
      return doc;
    }

    /* An uploaded video file, as opposed to an embed. */
    if (rt === 'video') {
      var vframe = el('div', 'card__frame card__frame--video');
      reserveRatio(vframe, entry);
      var vid = document.createElement('video');
      vid.className = 'card__video';
      var videoMedia = global.ClosetMedia;
      if (videoMedia && videoMedia.handles(entry, entry.src)) videoMedia.attach(vid, entry, entry.src, { variant: 'full' });
      else vid.src = resolveSrc(entry.src);
      vid.controls = true;
      vid.preload = 'metadata';
      vid.playsInline = true;
      if (d.hero) vid.poster = resolveSrc(d.hero);
      vid.addEventListener('loadedmetadata', onLoad);
      vid.addEventListener('error', function () {
        vframe.classList.add('is-broken');
        vframe.appendChild(el('div', 'card__broken', 'video not found'));
        onLoad();
      });
      vframe.appendChild(vid);
      return vframe;
    }

    if (rt === 'youtube') {
      var id = parseYouTubeId(entry.youtubeId);
      var media = el('div', 'card__frame card__frame--video');
      if (!id) {
        media.classList.add('is-broken');
        media.appendChild(el('div', 'card__broken', 'no video id'));
        return media;
      }
      if (opts.lazyVideo) {
        /* poster-first: the console previews many cards at once and does
           not need that many live iframes. */
        var poster = el('img', 'card__img');
        poster.src = 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg';
        poster.alt = entry.title || 'video thumbnail';
        poster.loading = 'lazy';
        poster.addEventListener('load', onLoad);
        media.appendChild(poster);
        media.appendChild(el('div', 'card__play', '\u25b6'));
        return media;
      }
      var iframe = el('iframe', 'card__video');
      iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture';
      iframe.allowFullscreen = true;
      iframe.loading = 'lazy';
      iframe.title = entry.title || 'video';
      iframe.src = 'https://www.youtube-nocookie.com/embed/' + id;
      iframe.addEventListener('load', onLoad);
      media.appendChild(iframe);
      return media;
    }

    return el('div', 'card__text card__text--muted', 'nothing to show');
  }

  /* The pages a post or note links to, as CI read them: each a small
     plate inside the card, linking out. */
  function linksOf(entry) {
    var list = derivedOf(entry).shares;
    return Array.isArray(list) ? list.filter(function (l) { return l && l.url; }) : [];
  }

  function linksEl(entry, cls) {
    var list = linksOf(entry);
    if (!list.length) return null;
    var box = el('div', cls);
    list.forEach(function (l) {
      var a = el('a', cls + '-item');
      a.href = l.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.appendChild(el('span', cls + '-site', [l.site || hostOf(l.url), l.author].filter(Boolean).join(' \u00b7 ')));
      a.appendChild(el('span', cls + '-title', l.title || l.url));
      if (l.summary) a.appendChild(el('span', cls + '-sum', l.summary));
      box.appendChild(a);
    });
    return box;
  }

  /* Compact rows open on click; links inside keep working. */
  function wireCompact(card, opts) {
    card.addEventListener('click', function (ev) {
      if (opts.isDragging && opts.isDragging()) return;
      if (ev.target.closest('a')) return;
      card.classList.toggle('is-open');
      if (opts.onToggle) opts.onToggle(card);
    });
  }

  /* ==============================================================
     tiles: the canvas's card
     The thing itself, with as little around it as possible: a
     picture is a picture, a note is a sheet of paper, a link is its
     page's image. Title and site sit underneath, quietly. Nothing on
     a tile is a link or a button, so a click anywhere opens the
     entry and the grid stays one tap target per thing.
     ============================================================== */

  /* The picture that stands for an entry, if it has one. */
  function pictureOf(entry) {
    var rt = renderType(entry);
    var d = derivedOf(entry);
    if (rt === 'image' && entry.src) return { path: entry.src };
    if (rt === 'youtube') {
      var id = parseYouTubeId(entry.youtubeId);
      return id && /^[\w-]{11}$/.test(id)
        ? { path: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg', ratio: '16 / 9', remote: true }
        : null;
    }
    if (d.hero) return { path: d.hero };
    return null;
  }

  function mediaImg(entry, pic, variant, onLoad, onFail) {
    var img = el('img', 'tile__img');
    img.alt = entry.alt || (entry.derived && entry.derived.caption) || '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    img.addEventListener('load', function () { if (onLoad) onLoad(img); });
    img.addEventListener('error', function () { if (onFail) onFail(img); });
    if (pic.remote) img.src = pic.path;
    else setImage(img, entry, pic.path, variant);
    return img;
  }

  /* A framed picture with its box reserved before the bytes land. */
  function tileFrame(entry, pic, opts) {
    var d = derivedOf(entry);
    var frame = el('div', 'tile__frame');
    if (pic.ratio) frame.style.aspectRatio = pic.ratio;
    else if (d.dims && d.dims[0] && d.dims[1]) {
      /* Very tall screenshots would eat a whole column. */
      var r = d.dims[0] / d.dims[1];
      frame.style.aspectRatio = Math.max(r, 0.42) + '';
    } else frame.classList.add('is-free');
    paintPlaceholder(frame, entry);
    var img = mediaImg(entry, pic, 'card', function () {
      frame.classList.add('is-loaded');
      if (opts.onLoad) opts.onLoad();
    }, function (im) {
      if (frame.classList.contains('is-broken')) return;
      frame.classList.add('is-broken');
      frame.style.aspectRatio = '';
      var why = im.dataset.why === 'rate' ? 'GitHub API limit, try later'
        : entry.public === false ? 'private image unavailable' : 'image not found';
      frame.appendChild(el('span', 'tile__broken', why));
      if (opts.onLoad) opts.onLoad();
    });
    frame.appendChild(img);
    return frame;
  }

  function faviconEl(entry) {
    var d = derivedOf(entry);
    if (!d.favicon) return null;
    var fav = el('img', 'tile__fav');
    fav.alt = '';
    fav.loading = 'lazy';
    fav.addEventListener('error', function () { fav.remove(); });
    setImage(fav, entry, d.favicon, 'icon');
    return fav;
  }

  function siteOf(entry) {
    var d = derivedOf(entry);
    if (renderType(entry) === 'youtube') return d.site || 'youtube.com';
    return d.site || hostOf(entry.url) || '';
  }

  function createTile(entry, opts) {
    opts = opts || {};
    var rt = renderType(entry);
    var d = derivedOf(entry);
    var kind = Schema ? Schema.kindOf(entry) : rt;

    var tile = el('article', 'tile tile--' + rt);
    tile.dataset.type = rt;
    tile.dataset.kind = kind;
    if (entry.id) tile.dataset.id = entry.id;
    if (entry.public === false) tile.classList.add('is-private');
    if (d.dead) tile.classList.add('is-dead');

    var box = el('div', 'tile__box');
    tile.appendChild(box);
    var pic = pictureOf(entry);
    var title = entryTitle(entry);
    var site = siteOf(entry);
    var caption = true;

    if (rt === 'image') {
      box.appendChild(pic ? tileFrame(entry, pic, opts) : el('div', 'tile__broken', 'no image'));
      /* Pictures speak for themselves; the title shows on hover. */
      caption = false;
      if (namedTitle(entry)) box.appendChild(el('span', 'tile__overlay', namedTitle(entry)));
    } else if (rt === 'youtube' || rt === 'video') {
      if (pic) box.appendChild(tileFrame(entry, pic, opts));
      else {
        var vf = el('div', 'tile__frame tile__frame--video');
        vf.style.aspectRatio = '16 / 9';
        box.appendChild(vf);
      }
      box.appendChild(el('span', 'tile__play', '\u25b6'));
    } else if ((rt === 'article' || rt === 'link') && pic) {
      box.appendChild(tileFrame(entry, pic, opts));
    } else if (rt === 'article' || rt === 'link') {
      /* A page with no picture: a plate with its name on it. */
      tile.classList.add('tile--plate');
      var plate = el('div', 'tile__plate');
      var top = el('div', 'tile__plate-site');
      var fav = faviconEl(entry);
      if (fav) top.appendChild(fav);
      top.appendChild(el('span', null, site || 'link'));
      plate.appendChild(top);
      plate.appendChild(el('h3', 'tile__plate-title', title));
      if (d.summary) plate.appendChild(el('p', 'tile__plate-sum', d.summary));
      box.appendChild(plate);
      caption = false;
    } else if (rt === 'quote') {
      tile.classList.add('tile--paper');
      var q = el('blockquote', 'tile__quote');
      q.appendChild(el('p', null, entry.text || ''));
      var by = d.author || entry.linkText || site;
      if (by) q.appendChild(el('cite', 'tile__cite', by));
      box.appendChild(q);
      caption = false;
    } else if (rt === 'pdf') {
      tile.classList.add('tile--plate');
      var doc = el('div', 'tile__doc');
      doc.appendChild(el('span', 'tile__doc-mark', 'PDF'));
      doc.appendChild(el('h3', 'tile__plate-title', entry.linkText || title));
      if (d.summary) doc.appendChild(el('p', 'tile__plate-sum', d.summary));
      else if (d.words) doc.appendChild(el('p', 'tile__plate-sum', d.words.toLocaleString() + ' words'));
      box.appendChild(doc);
      caption = false;
    } else {
      /* text, text_link: a sheet of paper. */
      tile.classList.add('tile--paper');
      var note = el('div', 'tile__note');
      /* Markdown shown as what it says: no # or ** on the paper. */
      var text = String(entry.text || '')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g, '$1$2')
        .replace(/^(\s*)[-*+]\s+\[( |x|X)\]\s+/gm, function (_, sp, x) { return sp + (x === ' ' ? '\u2610 ' : '\u2611 '); })
        .replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, function (_, t, label) { return label || t; });
      /* A human title that is not just the first line gets a line of its own. */
      if (entry.title && text.indexOf(entry.title.replace(/\u2026$/, '')) !== 0) {
        note.appendChild(el('h3', 'tile__note-title', entry.title));
      }
      note.appendChild(el('p', 'tile__note-text', text || title));
      if (entry.url) {
        var cite = el('span', 'tile__note-link', entry.linkText || site || entry.url);
        note.appendChild(cite);
      }
      box.appendChild(note);
      caption = false;
    }

    /* A post or note that shares a page shows the page under it. */
    var shared = linksOf(entry)[0];
    if (shared && (rt === 'quote' || rt === 'text' || rt === 'text_link')) {
      var sp = el('div', 'tile__shared');
      sp.appendChild(el('span', 'tile__shared-site', shared.site || hostOf(shared.url)));
      sp.appendChild(el('span', 'tile__shared-title', shared.title || shared.url));
      box.appendChild(sp);
    }

    /* small marks in the corner: private, dead, unsynced */
    var flags = el('span', 'tile__flags');
    if (entry.public === false && opts.showPrivate !== false) {
      var lock = el('span', 'tile__flag tile__flag--private', 'private');
      lock.title = 'private: in the vault only';
      flags.appendChild(lock);
    }
    if (d.dead) {
      var dead = el('span', 'tile__flag tile__flag--dead', 'dead link');
      dead.title = 'the link no longer answers';
      flags.appendChild(dead);
    }
    /* A copy asked for that has not arrived: shown to its owner. */
    if (entry.keep && opts.showPrivate !== false && Schema && Schema.copyState(entry) === 'keeping') {
      var kp = el('span', 'tile__flag tile__flag--keeping', 'keeping');
      kp.title = 'a copy is asked for and not here yet';
      flags.appendChild(kp);
    }
    if (entry.__dirty) {
      var dot = el('span', 'tile__flag tile__flag--dirty');
      dot.title = 'not synced yet';
      dot.setAttribute('aria-label', 'not synced yet');
      flags.appendChild(dot);
    }
    /* opts.highlights: how many highlights came off this page.
       opts.offline: its archived text is on this device. */
    if (opts.highlights) {
      var hl = el('span', 'tile__flag tile__flag--hl', opts.highlights + (opts.highlights === 1 ? ' highlight' : ' highlights'));
      hl.title = 'passages you saved from this page';
      flags.appendChild(hl);
    }
    if (opts.offline) {
      var off = el('span', 'tile__flag tile__flag--offline', 'offline');
      off.title = 'the archived copy is on this device: readable with no connection';
      flags.appendChild(off);
    }
    if (opts.suggestions && Schema && Schema.suggestedTags(entry).length) {
      var sg = el('span', 'tile__flag tile__flag--sugg', '+' + Schema.suggestedTags(entry).length);
      sg.title = 'suggested tags waiting';
      flags.appendChild(sg);
    }
    /* opts.group: how many things are in its group; the wall shows
       one tile for all of them. */
    if (opts.group > 1) {
      var gp = el('span', 'tile__flag tile__flag--group', String(opts.group));
      gp.title = opts.group + ' together: open to see them all';
      gp.setAttribute('aria-label', opts.group + ' together');
      flags.appendChild(gp);
    }
    /* opts.annotated: you wrote a note on it (vault only). */
    if (opts.annotated) {
      var an = el('span', 'tile__flag tile__flag--note', 'your note');
      an.title = 'you wrote a note on this: private, in your vault';
      flags.appendChild(an);
    }
    if (flags.childNodes.length) box.appendChild(flags);

    if (caption) {
      var cap = el('div', 'tile__cap');
      cap.appendChild(el('span', 'tile__title', title));
      if (site) {
        var s = el('span', 'tile__site');
        var f2 = faviconEl(entry);
        if (f2) s.appendChild(f2);
        s.appendChild(document.createTextNode(site));
        cap.appendChild(s);
      }
      tile.appendChild(cap);
    }

    /* opts.snippet: why it matched the search, when that is
       somewhere the tile does not show (lib/query.js explain). */
    if (opts.snippet) tile.appendChild(snippetEl(opts.snippet, 'tile__snip'));

    tile.setAttribute('aria-label', kind + ': ' + title);
    return tile;
  }

  function snippetEl(sn, cls) {
    var p = el('span', cls);
    p.appendChild(el('span', cls + '-where', sn.label));
    if (sn.hit || sn.before || sn.after) {
      p.appendChild(document.createTextNode(' ' + (sn.before || '')));
      if (sn.hit) p.appendChild(el('mark', cls + '-hit', sn.hit));
      p.appendChild(document.createTextNode(sn.after || ''));
    }
    return p;
  }

  /* ==============================================================
     rows: the list view. One line per thing, for going through a
     lot of them quickly.
     ============================================================== */

  function shortDate(iso) {
    var t = Date.parse(iso || '');
    if (isNaN(t)) return '';
    var dt = new Date(t);
    var sameYear = dt.getFullYear() === new Date().getFullYear();
    return dt.toLocaleDateString(undefined, sameYear
      ? { month: 'short', day: 'numeric' }
      : { year: 'numeric', month: 'short' });
  }

  function createRow(entry, opts) {
    opts = opts || {};
    var d = derivedOf(entry);
    var kind = Schema ? Schema.kindOf(entry) : renderType(entry);
    var row = el('article', 'row');
    row.dataset.id = entry.id || '';
    row.dataset.kind = kind;
    if (entry.public === false) row.classList.add('is-private');
    if (d.dead) row.classList.add('is-dead');

    var thumb = el('span', 'row__thumb');
    var pic = pictureOf(entry);
    if (pic) {
      paintPlaceholder(thumb, entry);
      var img = mediaImg(entry, pic, 'card', null, function (im) { im.remove(); });
      thumb.appendChild(img);
    } else {
      thumb.classList.add('row__thumb--glyph');
      thumb.textContent = sigilFor(entry);
    }
    row.appendChild(thumb);

    var main = el('span', 'row__main');
    main.appendChild(el('span', 'row__title', entryTitle(entry)));
    var firstLink = linksOf(entry)[0];
    var sub = [siteOf(entry), d.summary || (firstLink && ('\u2197 ' + (firstLink.title || firstLink.url))) ||
      (entry.text && entry.text !== entry.title ? entry.text : '')]
      .filter(Boolean).join(' \u00b7 ');
    if (opts.snippet) main.appendChild(snippetEl(opts.snippet, 'row__snip'));
    else if (sub) main.appendChild(el('span', 'row__sub', sub.replace(/\s+/g, ' ').slice(0, 180)));
    row.appendChild(main);

    var tags = el('span', 'row__tags');
    (entry.tags || []).slice(0, 3).forEach(function (t) { tags.appendChild(el('span', 'row__tag', t)); });
    row.appendChild(tags);

    var end = el('span', 'row__end');
    if (entry.__dirty) {
      var dot = el('span', 'tile__flag tile__flag--dirty');
      dot.title = 'not synced yet';
      end.appendChild(dot);
    }
    if (entry.public === false) end.appendChild(el('span', 'row__private', 'private'));
    end.appendChild(el('span', 'row__kind', kind));
    end.appendChild(el('span', 'row__date', shortDate(entry.created)));
    row.appendChild(end);
    return row;
  }

  global.ClosetCard = {
    TYPES: TYPES,
    typeInfo: typeInfo,
    renderType: renderType,
    sigilFor: sigilFor,
    entryTitle: entryTitle,
    searchText: searchText,
    slugify: slugify,
    parseYouTubeId: parseYouTubeId,
    resolveSrc: resolveSrc,
    createCard: createCard,
    createTile: createTile,
    createRow: createRow,
    pictureOf: pictureOf,
    linksOf: linksOf,
    linksEl: linksEl,
    siteOf: siteOf,
    shortDate: shortDate,
    setImage: setImage,
    paintPlaceholder: paintPlaceholder,
    hostOf: hostOf
  };
})(typeof window !== 'undefined' ? window : this);
