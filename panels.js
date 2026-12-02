/* ------------------------------------------------------------------
   closet · panels.js
   Everything on the canvas that is not the wall itself:

     detail       one thing, open: itself on the left (the picture,
                  the video, the note to edit, the archived article)
                  and what is known about it on the right: title,
                  tags and suggestions, published or private, facts
     spaces       saved searches; one can be pinned to open first
     resurface    old things one at a time, least recently seen first
     sync chip    the state of this browser against GitHub
     toast        one line, sometimes with an undo

   Talks to the wall only through window.ClosetCanvas (script.js).
   ------------------------------------------------------------------ */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var C = function () { return window.ClosetCanvas; };
  var Card = window.ClosetCard;
  var Schema = window.ClosetSchema;
  var Vault = window.ClosetVault;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function button(cls, text, title, onClick) {
    var b = el('button', cls, text);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  function ago(iso) {
    var t = Date.parse(iso || '');
    if (isNaN(t)) return '';
    var s = (Date.now() - t) / 1000;
    var units = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
    for (var i = 0; i < units.length; i++) {
      var n = Math.floor(s / units[i][0]);
      if (n >= 1) return n + ' ' + units[i][1] + (n > 1 ? 's' : '') + ' ago';
    }
    return 'just now';
  }

  function day(iso) {
    var t = Date.parse(iso || '');
    return isNaN(t) ? '' : new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function hasVault() { return !!(Vault && Vault.config().vault); }

  /* ==============================================================
     toast
     ============================================================== */

  var toastTimer = null;
  function toast(msg, kind, ms, action) {
    var t = $('toast');
    $('toastMsg').textContent = msg;
    t.className = 'toast' + (kind ? ' is-' + kind : '');
    var act = $('toastAct');
    act.hidden = !action;
    act.onclick = null;
    if (action) {
      act.textContent = action.label;
      act.onclick = function () { t.hidden = true; action.fn(); };
    }
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 3200);
  }

  /* ==============================================================
     sync chip: shown only once there is something to say. A visitor
     to the public site never sees it.
     ============================================================== */

  function paintSync(s) {
    var chip = $('syncChip');
    var text = $('syncText');
    if (!s || !s.store || (!s.signedIn && !s.dirty && !s.app)) { chip.hidden = true; return; }
    chip.hidden = false;
    var kind, label, title;
    if (!s.signedIn && !s.dirty) {
      kind = 'warn'; label = 'sign in';
      title = 'sign in to see your vault: private things, editing, sync';
    } else if (!s.signedIn) {
      kind = 'warn'; label = s.dirty + ' on this device';
      title = s.dirty + ' saved in this browser only. Sign in to push them.';
    } else if (s.offline) {
      kind = 'warn'; label = s.dirty ? 'offline · ' + s.dirty + ' waiting' : 'offline';
      title = 'no connection. Saves stay here and go out when you are back online.';
    } else if (s.busy) {
      kind = 'busy'; label = 'syncing';
      title = 'talking to GitHub…';
    } else if (s.error) {
      kind = 'bad'; label = 'sync failed';
      title = (s.error.message || String(s.error)) + ': click to retry';
    } else if (s.dirty) {
      kind = 'warn'; label = s.dirty + ' to sync';
      title = s.dirty + ' change' + (s.dirty === 1 ? '' : 's') + ' not on GitHub yet: click to sync';
    } else {
      kind = 'ok'; label = 'synced';
      title = 'in sync' + (s.vault ? ' with ' + s.vault + ' and the site' : ' with the site (no vault: private things stay here)') +
        (s.last ? ' · ' + ago(new Date(s.last).toISOString()) : '');
    }
    chip.dataset.kind = kind;
    text.textContent = label;
    chip.title = title;
  }

  $('syncChip').addEventListener('click', function () {
    if (!C().signedIn()) { location.href = 'capture/#connect'; return; }
    C().sync();
  });

  /* ==============================================================
     spaces
     ============================================================== */

  var spaces = { list: [], loaded: false };

  function loadSpaces() {
    if (!Vault || !window.ClosetStore) return Promise.resolve([]);
    return Vault.spaces().then(function (list) {
      spaces.list = list;
      spaces.loaded = true;
      if (C()) C().repaintChips();
      return list;
    }).catch(function () { return []; });
  }

  function saveSpaces(list) {
    spaces.list = list;
    C().repaintChips();
    return Vault.setSpaces(list).then(function (r) {
      spaces.list = r.list;
      C().repaintChips();
    }).catch(function (err) {
      toast('space kept here, not synced: ' + err.message, 'bad', 5000);
    });
  }

  function pinnedSpace() {
    return (spaces.loaded ? Promise.resolve(spaces.list) : loadSpaces()).then(function (list) {
      return list.filter(function (s) { return s.pinned; })[0] || null;
    });
  }

  /* What you can do with the search that is on: save it, or pin or
     forget the space it already is. */
  function paintMeta(host, q) {
    host.innerHTML = '';
    var form = $('spaceForm');
    if (!form.hidden) return;
    var i = spaces.list.findIndex(function (s) { return s.query === q; });
    if (q && i === -1 && window.ClosetStore) {
      host.appendChild(button('text-btn', 'save as a space', 'keep this search, like a folder that fills itself', function () {
        form.hidden = false;
        host.innerHTML = '';
        var input = $('spaceName');
        input.value = q.replace(/^like:.*/, 'more like this').slice(0, 40);
        input.focus();
        input.select();
      }));
    } else if (i !== -1) {
      var space = spaces.list[i];
      host.appendChild(button('text-btn', space.pinned ? '◆ opens first' : '◇ open with this',
        space.pinned ? 'stop opening with this space' : 'open the closet on this space', function () {
          saveSpaces(spaces.list.map(function (s, j) {
            var copy = Object.assign({}, s);
            copy.pinned = j === i ? !s.pinned : false;
            return copy;
          }));
        }));
      host.appendChild(button('text-btn', 'forget space', 'forget ' + space.name, function () {
        saveSpaces(spaces.list.filter(function (_, j) { return j !== i; }));
      }));
    }
    host.appendChild(button('text-btn', 'clear', 'show everything', function () { C().clearFilters(); }));
  }

  $('spaceForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = $('spaceName').value.trim();
    var query = C().query().trim();
    $('spaceForm').hidden = true;
    if (!name || !query) { C().repaintChips(); return; }
    saveSpaces(spaces.list.concat([{ name: name, query: query }]));
    toast('saved “' + name + '”', 'ok');
  });
  function cancelSpace() { $('spaceForm').hidden = true; C().repaintChips(); }
  $('spaceCancel').addEventListener('click', cancelSpace);
  $('spaceName').addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelSpace(); }
  });

  /* ==============================================================
     detail
     ============================================================== */

  var detail = {
    id: null,
    pushed: false,      // we added a history entry, so back closes us
    confirm: false,     // delete asked once
    reading: false
  };
  var texts = new Map();

  function current() { return detail.id ? C().byId(detail.id) : null; }
  function isOpen() { return !$('detail').hidden; }

  function open(entry, opts) {
    opts = opts || {};
    var was = isOpen();
    detail.id = entry.id;
    detail.confirm = false;
    paintDetail();
    $('detail').hidden = false;
    document.documentElement.classList.add('has-detail');
    $('detail').scrollTop = 0;
    $('detailStage').scrollTop = 0;
    $('detailSide').scrollTop = 0;

    /* A link to this entry, and the back gesture closes it. */
    var hash = '#' + encodeURIComponent(entry.id);
    if (!was && !opts.fromHash) {
      history.pushState({ closet: 'detail' }, '', location.pathname + location.search + hash);
      detail.pushed = true;
    } else {
      history.replaceState(history.state, '', location.pathname + location.search + hash);
    }
    if (!was) $('detailClose').focus({ preventScroll: true });
  }

  function close(fromPop) {
    if (!isOpen()) return;
    var id = detail.id;
    $('detail').hidden = true;
    $('detailStage').innerHTML = '';   /* stops a playing video */
    document.documentElement.classList.remove('has-detail');
    detail.id = null;
    if (!fromPop) {
      if (detail.pushed) history.back();
      else history.replaceState(history.state, '', location.pathname + location.search);
    }
    detail.pushed = false;
    var e = C().byId(id);
    if (e) C().setActive(e.__uid, true);
  }

  window.addEventListener('popstate', function () {
    if (isOpen() && !(history.state && history.state.closet === 'detail')) close(true);
  });

  function step(dir) {
    var list = C().visible();
    var i = list.findIndex(function (e) { return e.id === detail.id; });
    if (i === -1) return;
    var next = list[i + dir];
    if (next) open(next);
  }

  /* Apply a change through the canvas, then redraw the side panel,
     keeping focus where it was when that is the tag field. */
  function change(fn, opts) {
    var entry = current();
    if (!entry) return Promise.resolve();
    return C().update(entry, fn).then(function () {
      if (opts && opts.quiet) return;
      var refocus = document.activeElement && document.activeElement.id === 'dTagInput';
      paintSide();
      if (refocus) $('dTagInput').focus();
    }).catch(function (err) { toast(err.message, 'bad'); });
  }

  function paintDetail() {
    var entry = current();
    if (!entry) { close(); return; }
    detail.reading = false;
    paintStage(entry);
    paintSide();
    var list = C().visible();
    var i = list.findIndex(function (e) { return e.id === entry.id; });
    $('detailPrev').disabled = i <= 0;
    $('detailNext').disabled = i === -1 || i >= list.length - 1;
    $('detail').dataset.type = Card.renderType(entry);
  }

  /* ---------------- the stage: the thing itself ---------------- */

  function autosize(t) {
    t.style.height = 'auto';
    t.style.height = t.scrollHeight + 'px';
  }

  /* A text field that saves itself when you stop typing or leave it. */
  function liveText(entry, key, cls, placeholder) {
    var t = el('textarea', cls);
    t.value = entry[key] || '';
    t.placeholder = placeholder || '';
    t.spellcheck = true;
    t.rows = 1;
    var timer = null;
    var commit = function () {
      clearTimeout(timer);
      var v = t.value;
      var e = current();
      if (!e || (e[key] || '') === v) return;
      change(function (x) { if (v.trim()) x[key] = v; else delete x[key]; }, { quiet: true });
    };
    t.addEventListener('input', function () {
      autosize(t);
      clearTimeout(timer);
      timer = setTimeout(commit, 900);
    });
    t.addEventListener('blur', commit);
    requestAnimationFrame(function () { autosize(t); });
    return t;
  }

  function stageImage(entry, path) {
    var wrap = el('div', 'd-media');
    var img = el('img', 'd-img');
    img.alt = entry.alt || (entry.derived && entry.derived.caption) || entry.title || '';
    img.decoding = 'async';
    var M = window.ClosetMedia;
    Card.paintPlaceholder(wrap, entry);
    img.addEventListener('load', function () { wrap.classList.add('is-loaded'); });
    img.addEventListener('error', function () {
      wrap.classList.add('is-broken');
      wrap.appendChild(el('p', 'd-broken', entry.public === false ? 'the private copy is not reachable right now' : 'the picture is not there'));
    });
    if (M && M.handles(entry, path)) {
      M.url(entry, path, 'full').then(function (u) {
        if (u) img.src = u; else img.dispatchEvent(new Event('error'));
      }).catch(function () { img.dispatchEvent(new Event('error')); });
    } else {
      img.src = Card.resolveSrc(path);
    }
    /* Click to see it at its own size. */
    img.addEventListener('click', function () { wrap.classList.toggle('is-zoomed'); });
    wrap.appendChild(img);
    return wrap;
  }

  function linkButton(href, text, cls) {
    var a = el('a', cls || 'pill-btn', text);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }

  function paintStage(entry) {
    var stage = $('detailStage');
    stage.innerHTML = '';
    var rt = Card.renderType(entry);
    var d = entry.derived || {};
    var edit = C().canEdit();

    if (rt === 'image') {
      stage.appendChild(stageImage(entry, entry.src));
      return;
    }

    if (rt === 'youtube') {
      var id = Card.parseYouTubeId(entry.youtubeId);
      var box = el('div', 'd-video');
      var frame = el('iframe');
      frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture';
      frame.allowFullscreen = true;
      frame.title = entry.title || 'video';
      frame.src = 'https://www.youtube-nocookie.com/embed/' + id + '?rel=0';
      box.appendChild(frame);
      stage.appendChild(box);
      return;
    }

    if (rt === 'video') {
      var vbox = el('div', 'd-video d-video--file');
      var vid = document.createElement('video');
      vid.controls = true;
      vid.playsInline = true;
      vid.preload = 'metadata';
      var M = window.ClosetMedia;
      if (M && M.handles(entry, entry.src)) {
        M.url(entry, entry.src, 'full').then(function (u) { if (u) vid.src = u; });
      } else vid.src = Card.resolveSrc(entry.src);
      vbox.appendChild(vid);
      stage.appendChild(vbox);
      return;
    }

    if (rt === 'text' || rt === 'text_link' || rt === 'quote') {
      var sheet = el('div', 'd-sheet' + (rt === 'quote' ? ' d-sheet--quote' : ''));
      if (edit) {
        var t = liveText(entry, 'text', 'd-sheet__text', 'write something…');
        sheet.appendChild(t);
      } else {
        sheet.appendChild(el('div', 'd-sheet__text', entry.text || ''));
      }
      if (entry.url) {
        var src = linkButton(entry.url, (entry.linkText || Card.siteOf(entry) || entry.url) + ' ↗', 'd-sheet__link');
        sheet.appendChild(src);
      }
      stage.appendChild(sheet);
      return;
    }

    if (rt === 'pdf') {
      var href = Card.resolveSrc(entry.src || entry.url || '');
      var served = entry.src && entry.public !== false && !entry.__dirty;
      if (served) {
        var pdf = el('iframe', 'd-pdf');
        pdf.title = Card.entryTitle(entry);
        pdf.src = href;
        stage.appendChild(pdf);
      } else {
        var plate = el('div', 'd-page');
        plate.appendChild(el('span', 'tile__doc-mark', 'PDF'));
        plate.appendChild(el('h2', 'd-page__title', Card.entryTitle(entry)));
        if (entry.url) plate.appendChild(linkButton(entry.url, 'open the pdf ↗'));
        stage.appendChild(plate);
      }
      return;
    }

    /* A page: its picture, its name, what it says, and the archived
       copy when there is one. */
    var page = el('div', 'd-page');
    var pic = Card.pictureOf(entry);
    if (pic) {
      var hero = stageImage(entry, pic.path);
      hero.classList.add('d-media--hero');
      page.appendChild(hero);
    }
    var site = el('p', 'd-page__site', [Card.siteOf(entry), d.author, d.words ? Math.max(1, Math.round(d.words / 220)) + ' min read' : '']
      .filter(Boolean).join(' · '));
    page.appendChild(site);
    /* With a picture, the title is the side panel's job; without
       one, the page's name is the thing to look at. */
    if (!pic) {
      page.classList.add('d-page--plate');
      page.appendChild(el('h2', 'd-page__title', Card.entryTitle(entry)));
      if (d.summary) page.appendChild(el('p', 'd-page__sum', d.summary));
    }
    var acts = el('div', 'd-page__acts');
    if (entry.url) acts.appendChild(linkButton(entry.url, 'open ' + (Card.siteOf(entry) || 'the page') + ' ↗', 'pill-btn pill-btn--primary'));
    page.appendChild(acts);
    stage.appendChild(page);

    if (d.content && C().signedIn() && hasVault()) {
      var body = el('div', 'reader');
      page.appendChild(body);
      loadReader(entry, body);
    }
  }

  /* ---------------- the archived article ---------------- */

  /* Readability's text, as written by tools/enrich: a title line, a
     quoted provenance line, then paragraphs. Rendered as plain
     blocks, never as HTML. */
  function renderText(host, text) {
    var lines = String(text).replace(/\r/g, '').split('\n');
    var para = [];
    var quote = [];
    var list = null;
    var first = true;
    var figure = null;   /* the last picture, until text follows it */

    function flush() {
      if (para.length) { host.appendChild(el('p', null, para.join(' '))); para = []; }
      if (quote.length) {
        /* A quote right under a picture is its caption. */
        if (figure && !figure.querySelector('figcaption')) figure.appendChild(el('figcaption', 'reader__cap', quote.join(' ')));
        else host.appendChild(el('blockquote', 'reader__note', quote.join(' ')));
        quote = [];
      }
      list = null;
    }

    lines.forEach(function (raw) {
      var line = raw.trim();
      if (!line) { flush(); return; }
      var pic = line.match(/^!\[([^\]]*)\]\((.+)\)$/);
      if (pic) {
        flush();
        figure = el('figure', 'reader__fig');
        var img = document.createElement('img');
        img.className = 'reader__img';
        img.alt = pic[1];
        img.decoding = 'async';
        img.addEventListener('load', function () { img.classList.add('is-loaded'); });
        img.addEventListener('error', function () { figure.classList.add('is-broken'); });
        figure.appendChild(img);
        host.appendChild(figure);
        /* Archived pictures live in the private vault, like the text. */
        if (/^\/?uploads\//.test(pic[2]) && window.ClosetMedia) {
          window.ClosetMedia.attach(img, { public: false, derived: {} }, pic[2], { variant: 'full' });
        } else {
          img.loading = 'lazy';
          img.src = pic[2];
        }
        return;
      }
      if (!/^>\s?/.test(line)) figure = null;
      var h = line.match(/^(#{1,4})\s+(.*)$/);
      if (h) {
        flush();
        if (first && h[1].length === 1) { first = false; return; }  /* the title, shown above */
        host.appendChild(el(h[1].length <= 2 ? 'h2' : 'h3', null, h[2]));
        return;
      }
      first = false;
      if (/^>\s?/.test(line)) { if (para.length) flush(); quote.push(line.replace(/^>\s?/, '')); return; }
      var li = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
      if (li) {
        if (para.length || quote.length) flush();
        if (!list) { list = el(/^\d/.test(line) ? 'ol' : 'ul'); host.appendChild(list); }
        list.appendChild(el('li', null, li[1]));
        return;
      }
      if (quote.length) flush();
      list = null;
      para.push(line);
    });
    flush();
  }

  /* Your highlights in the archived text: each passage (each of its
     paragraphs, for one that spans several) wrapped in a <mark>
     where it is found. A passage the page has since reworded is
     simply not marked. */
  function squash(s) { return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(); }

  /* One passage in one text node: wrapped and true, or false. Matched
     on squashed text, then mapped back to the node's own offsets. */
  function markNode(node, want, q) {
    var raw = node.nodeValue;
    var flat = '';
    var at = [];
    for (var k = 0; k < raw.length; k++) {
      var ch = /\s/.test(raw[k]) ? ' ' : raw[k].toLowerCase();
      if (ch === ' ' && (!flat.length || flat[flat.length - 1] === ' ')) continue;
      flat += ch;
      at.push(k);
    }
    var hit = flat.indexOf(want);
    if (hit < 0) return false;
    var start = at[hit];
    var end = at[hit + want.length - 1] + 1;
    var mark = el('mark', 'reader__hl', raw.slice(start, end));
    mark.title = 'your highlight';
    mark.addEventListener('click', function () { C().open(q); });
    var tail = node.splitText(start);
    tail.nodeValue = raw.slice(end);
    node.parentNode.insertBefore(mark, tail);
    return true;
  }

  function markIn(host, quotes) {
    var blocks = Array.prototype.slice.call(host.querySelectorAll('p, li, h2, h3, blockquote, figcaption'));
    quotes.forEach(function (q) {
      String(q.text || '').split(/\n+/).map(squash).filter(function (t) { return t.length > 2; }).forEach(function (want) {
        blocks.some(function (b) {
          return Array.prototype.slice.call(b.childNodes).some(function (n) {
            return n.nodeType === 3 && markNode(n, want, q);
          });
        });
      });
    });
  }

  function highlightList(quotes, cls) {
    var list = el('ul', 'hl-list' + (cls ? ' ' + cls : ''));
    quotes.forEach(function (q) {
      var li = el('li', 'hl-list__item');
      li.appendChild(button('hl-list__text', q.text || '', 'open this highlight', function () { C().open(q); }));
      if (q.url) {
        var go = el('a', 'hl-list__go', '↗');
        go.href = q.url;
        go.target = '_blank';
        go.rel = 'noopener noreferrer';
        go.title = 'the passage on the page';
        go.setAttribute('aria-label', 'the passage on the page');
        li.appendChild(go);
      }
      list.appendChild(li);
    });
    return list;
  }

  function highlightsOf(entry) {
    return (C().highlights && C().highlights(entry.id)) || [];
  }

  function loadReader(entry, host) {
    var d = entry.derived || {};
    var O = window.ClosetOffline;
    host.appendChild(el('p', 'reader__loading', 'fetching the archived copy…'));
    var got = texts.has(d.content) ? Promise.resolve(texts.get(d.content))
      : O ? O.text(d.content)
        : Vault.readPrivate(d.content).then(function (blob) {
          if (!blob) throw new Error('the archived copy is not in the vault');
          return blob.text();
        });

    got.then(function (text) {
      texts.set(d.content, text);
      if (detail.id !== entry.id) return;
      host.innerHTML = '';
      var label = el('p', 'reader__label', 'archived copy');
      if (d.contentFrom === 'browser') label.textContent += ', saved from your browser';
      if (O && O.has(entry)) label.appendChild(el('span', 'reader__offline', ' · on this device'));
      host.appendChild(label);
      var quotes = highlightsOf(entry);
      if (quotes.length) {
        var top = el('div', 'reader__hls');
        top.appendChild(el('p', 'reader__label', quotes.length === 1 ? 'your highlight' : 'your ' + quotes.length + ' highlights'));
        top.appendChild(highlightList(quotes));
        host.appendChild(top);
      }
      var body = el('div', 'reader__body');
      host.appendChild(body);
      renderText(body, text);
      if (quotes.length) markIn(body, quotes);
    }).catch(function (err) {
      host.innerHTML = '';
      host.appendChild(el('p', 'reader__loading', err.message));
    });
  }

  /* ---------------- the side: what is known about it ---------------- */

  function section(label, body, cls) {
    var s = el('section', 'd-sec' + (cls ? ' ' + cls : ''));
    if (label) s.appendChild(el('h3', 'd-sec__label', label));
    s.appendChild(body);
    return s;
  }

  function paintSide() {
    var side = $('detailSide');
    var entry = current();
    if (!entry) return;
    var d = entry.derived || {};
    var edit = C().canEdit();
    var vault = hasVault();
    var rt = Card.renderType(entry);
    side.innerHTML = '';

    /* what it is, and when */
    var top = el('p', 'd-kicker');
    top.appendChild(el('span', 'd-kicker__kind', Schema.kindOf(entry)));
    if (entry.created) top.appendChild(el('span', null, 'saved ' + day(entry.created)));
    if (entry.public === false && C().signedIn()) top.appendChild(el('span', 'd-badge', 'private'));
    if (entry.__dirty) top.appendChild(el('span', 'd-badge d-badge--warn', 'not synced'));
    if (d.dead) top.appendChild(el('span', 'd-badge d-badge--bad', 'dead link'));
    side.appendChild(top);

    /* title */
    if (edit) {
      var title = liveText(entry, 'title', 'd-title', Card.entryTitle(entry));
      title.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); title.blur(); }
      });
      side.appendChild(title);
    } else {
      side.appendChild(el('h2', 'd-title', Card.entryTitle(entry)));
    }

    /* where it lives */
    if (entry.url) {
      var src = el('a', 'd-url');
      src.href = entry.url;
      src.target = '_blank';
      src.rel = 'noopener noreferrer';
      if (d.favicon) {
        var fav = el('img', 'tile__fav');
        fav.alt = '';
        fav.addEventListener('error', function () { fav.remove(); });
        Card.setImage(fav, entry, d.favicon, 'icon');
        src.appendChild(fav);
      }
      src.appendChild(el('span', null, entry.url.replace(/^https?:\/\/(www\.)?/, '')));
      src.appendChild(el('span', 'd-url__arrow', '↗'));
      side.appendChild(src);
    }

    /* what the machines read off it */
    var plate = (rt === 'article' || rt === 'link') && !Card.pictureOf(entry);
    if (d.summary && !plate) side.appendChild(el('p', 'd-summary', d.summary));

    /* highlights: a page's, or the page a highlight came from */
    var hls = highlightsOf(entry);
    if (hls.length) side.appendChild(section(hls.length === 1 ? 'highlight' : hls.length + ' highlights', highlightList(hls, 'hl-list--side')));
    if (rt === 'quote') {
      var home = C().pageOf && C().pageOf(entry);
      if (home) {
        var from = el('p', 'd-from');
        from.appendChild(document.createTextNode('from '));
        from.appendChild(button('text-btn', Card.entryTitle(home), 'open the page this came from', function () { C().open(home); }));
        side.appendChild(from);
      }
    }

    /* tags */
    var tags = el('div', 'd-tags');
    (entry.tags || []).forEach(function (t) {
      var chipEl = el('span', 'd-tag');
      chipEl.appendChild(button('d-tag__name', '#' + t, 'everything tagged ' + t, function () {
        close();
        C().toggleTag(t);
      }));
      if (edit) {
        var x = button('d-tag__x', '×', 'remove ' + t, function () {
          change(function (e) { e.tags = e.tags.filter(function (y) { return y !== t; }); });
        });
        x.setAttribute('aria-label', 'remove ' + t);
        chipEl.appendChild(x);
      }
      tags.appendChild(chipEl);
    });
    if (edit) {
      var input = el('input', 'd-tag-input');
      input.id = 'dTagInput';
      input.placeholder = (entry.tags || []).length ? 'add a tag' : 'add tags';
      input.setAttribute('list', 'dTagList');
      input.autocomplete = 'off';
      input.autocapitalize = 'off';
      input.spellcheck = false;
      input.enterKeyHint = 'done';
      var dl = el('datalist');
      dl.id = 'dTagList';
      C().knownTags().forEach(function (t) {
        if (entry.tags.indexOf(t) === -1) { var o = el('option'); o.value = t; dl.appendChild(o); }
      });
      var commitTags = function () {
        var add = input.value.split(',').map(function (s) { return s.trim().toLowerCase().replace(/^#/, ''); }).filter(Boolean);
        input.value = '';
        if (!add.length) return;
        change(function (e) {
          add.forEach(function (t) {
            if (e.tags.indexOf(t) === -1) e.tags.push(t);
            if (e.dismissedTags) e.dismissedTags = e.dismissedTags.filter(function (x) { return x !== t; });
          });
        });
      };
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ',') { ev.preventDefault(); commitTags(); }
        else if (ev.key === 'Backspace' && !input.value && entry.tags.length) {
          change(function (e) { e.tags = e.tags.slice(0, -1); });
        }
      });
      input.addEventListener('change', commitTags);
      tags.append(input, dl);
    }
    if ((entry.tags || []).length || edit) side.appendChild(section('tags', tags));

    /* suggestions from CI: never shown to a visitor */
    var sugg = C().signedIn() ? Schema.suggestedTags(entry) : [];
    if (sugg.length && edit) {
      var sBox = el('div', 'd-tags');
      sugg.forEach(function (t) {
        var chipEl = el('span', 'd-tag d-tag--sugg');
        chipEl.appendChild(button('d-tag__name', '+ ' + t, 'add “' + t + '”', function () {
          change(function (e) { if (e.tags.indexOf(t) === -1) e.tags.push(t); });
        }));
        var no = button('d-tag__x', '×', 'dismiss “' + t + '”: it will not be suggested again', function () {
          change(function (e) {
            e.dismissedTags = (e.dismissedTags || []).filter(function (x) { return x !== t; }).concat(t);
          });
        });
        no.setAttribute('aria-label', 'dismiss ' + t);
        chipEl.appendChild(no);
        sBox.appendChild(chipEl);
      });
      if (sugg.length > 1) {
        sBox.appendChild(button('text-btn', 'accept all', null, function () {
          change(function (e) { sugg.forEach(function (t) { if (e.tags.indexOf(t) === -1) e.tags.push(t); }); });
        }));
      }
      side.appendChild(section('suggested', sBox));
    }
    if (edit && (entry.dismissedTags || []).length) {
      var dBox = el('p', 'd-dismissed');
      dBox.appendChild(document.createTextNode('dismissed: '));
      entry.dismissedTags.forEach(function (t, i) {
        if (i) dBox.appendChild(document.createTextNode(' · '));
        dBox.appendChild(button('text-btn', t, 'let CI suggest “' + t + '” again', function () {
          change(function (e) { e.dismissedTags = e.dismissedTags.filter(function (x) { return x !== t; }); });
        }));
      });
      side.appendChild(dBox);
    }

    /* text fields a picture or a page has that the stage does not edit */
    if (edit && rt === 'image') {
      side.appendChild(section('description', liveText(entry, 'alt', 'd-field', 'what is in the picture')));
    }
    if (edit && entry.url !== undefined && (rt === 'article' || rt === 'link' || rt === 'pdf')) {
      var u = liveText(entry, 'url', 'd-field d-field--url', 'https://…');
      u.spellcheck = false;
      side.appendChild(section('link', u));
    }

    /* published or private */
    if (edit) {
      var pub = Schema.isPublic(entry);
      var seg = el('div', 'seg d-seg');
      [['private', false], ['published', true]].forEach(function (opt) {
        var b = button(pub === opt[1] ? 'is-on' : '', opt[0], null, function () {
          if (pub === opt[1]) return;
          change(function (e) {
            if (opt[1]) delete e.public; else e.public = false;
          }).then(function () {
            toast(opt[1] ? 'published: on the site after the next sync'
              : vault ? 'private: leaves the site on the next sync'
                : 'private: with no vault it stays in this browser', 'ok', 4200);
          });
        });
        b.setAttribute('aria-pressed', pub === opt[1] ? 'true' : 'false');
        seg.appendChild(b);
      });
      var vis = el('div');
      vis.appendChild(seg);
      vis.appendChild(el('p', 'd-hint', pub ? 'anyone can see it on the site.'
        : vault ? 'only in your vault.' : 'only in this browser: there is no vault to hold it.'));
      side.appendChild(section('who sees it', vis));
    }

    /* what CI worked out */
    var facts = [
      ['site', d.site],
      ['author', d.author],
      ['length', d.words ? d.words.toLocaleString() + ' words' : ''],
      ['taken', d.taken ? day(d.taken) : ''],
      ['saved', day(entry.created)],
      ['edited', entry.updated && entry.updated !== entry.created ? ago(entry.updated) : ''],
      ['understood', C().signedIn() ? (d.enrichedAt ? ago(d.enrichedAt) : 'not yet, CI is on it') : '']
    ].filter(function (f) { return f[1]; });
    if (d.palette && d.palette.length) facts.push(['colours', d.palette]);

    /* What CI saw in a picture: each one a search for everything else
       that has it, which is how pictures find each other. */
    if ((d.objects || []).length) {
      var objs = el('div', 'd-tags');
      d.objects.forEach(function (o) {
        var chipEl = el('span', 'd-tag d-tag--object');
        chipEl.appendChild(button('d-tag__name', o, 'everything with a ' + o + ' in it', function () {
          close();
          C().setQuery('object:' + o);
        }));
        objs.appendChild(chipEl);
      });
      side.appendChild(section('in it', objs));
    }

    if (facts.length) {
      var dl2 = el('dl', 'd-facts');
      facts.forEach(function (f) {
        var row = el('div');
        row.appendChild(el('dt', null, f[0]));
        var dd = el('dd');
        if (f[0] === 'colours') {
          f[1].slice(0, 6).forEach(function (hex) {
            dd.appendChild(button('d-swatch', '', 'things in this colour', function () {
              close();
              C().setQuery('color:' + hex);
            })).style.background = hex;
          });
        } else dd.textContent = f[1];
        row.appendChild(dd);
        dl2.appendChild(row);
      });
      side.appendChild(section('about', dl2));
    }
    if (d.ocr && C().signedIn()) {
      var ocr = el('p', 'd-ocr', d.ocr.length > 600 ? d.ocr.slice(0, 600) + '…' : d.ocr);
      side.appendChild(section('text in the picture', ocr));
    }

    /* actions */
    var acts = el('div', 'd-acts');
    acts.appendChild(button('pill-btn', '≈ more like this', 'things like this one', function () {
      var e = current();
      close();
      C().showSimilar(e);
    }));
    var shareUrl = location.origin + location.pathname + '#' + encodeURIComponent(entry.id);
    if (navigator.share && Schema.isPublic(entry)) {
      acts.appendChild(button('pill-btn', 'share', 'share a link to this', function () {
        navigator.share({ title: Card.entryTitle(entry), url: entry.url || shareUrl }).catch(function () {});
      }));
    } else if (navigator.clipboard) {
      acts.appendChild(button('pill-btn', 'copy link', entry.url ? 'copy the link it points to' : 'copy a link to this', function () {
        navigator.clipboard.writeText(entry.url || shareUrl).then(function () { toast('copied', 'ok', 1500); });
      }));
    }
    side.appendChild(acts);

    if (edit) {
      var danger = el('div', 'd-danger');
      if (!detail.confirm) {
        danger.appendChild(button('text-btn text-btn--bad', 'delete', 'delete from both repos', function () {
          detail.confirm = true;
          paintSide();
        }));
      } else {
        danger.appendChild(el('p', 'd-hint',
          'delete “' + Card.entryTitle(entry) + '”' + (vault ? ' from the vault' : '') +
          (Schema.isPublic(entry) ? (vault ? ' and the site' : ' from the site') : '') +
          ', with any file only it uses? git history keeps a copy; nothing else does.'));
        danger.appendChild(button('pill-btn', 'keep it', null, function () { detail.confirm = false; paintSide(); }));
        danger.appendChild(button('pill-btn pill-btn--bad', 'delete for good', null, function () {
          var e = current();
          var list = C().visible();
          var i = list.findIndex(function (x) { return x.id === e.id; });
          var after = list[i + 1] || list[i - 1] || null;
          C().remove(e).then(function () {
            toast('deleted: gone from GitHub after the sync', 'ok');
            if (after) open(after); else close();
          }).catch(function (err) { toast(err.message, 'bad'); });
        }));
      }
      side.appendChild(danger);
    } else if (!C().signedIn() && window.ClosetStore && document.documentElement.classList.contains('is-app')) {
      side.appendChild(el('p', 'd-hint', 'sign in to edit, tag and publish.'));
    }
  }

  $('detailClose').addEventListener('click', function () { close(); });
  $('detailPrev').addEventListener('click', function () { step(-1); });
  $('detailNext').addEventListener('click', function () { step(1); });
  /* A click on the empty stage around a picture closes, like a lightbox. */
  $('detailStage').addEventListener('click', function (ev) {
    if (ev.target === $('detailStage')) close();
  });

  /* Swipe left and right on a phone to go through things. */
  (function () {
    var x0 = null, y0 = null;
    var stage = $('detailStage');
    stage.addEventListener('touchstart', function (ev) {
      if (ev.touches.length !== 1) { x0 = null; return; }
      x0 = ev.touches[0].clientX; y0 = ev.touches[0].clientY;
    }, { passive: true });
    stage.addEventListener('touchend', function (ev) {
      if (x0 == null) return;
      var t = ev.changedTouches[0];
      var dx = t.clientX - x0, dy = t.clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.6 && !ev.target.closest('textarea, iframe, video')) {
        step(dx < 0 ? 1 : -1);
      }
    }, { passive: true });
  })();

  /* ==============================================================
     resurface: "seen" lives in this browser, not in git
     ============================================================== */

  var SEEN = 'closet.seen.v1';
  var OLD_DAYS = 14;
  var rs = { queue: [], at: 0, confirm: false };

  function seenMap() {
    try { return JSON.parse(localStorage.getItem(SEEN) || '{}') || {}; } catch (e) { return {}; }
  }

  function markSeen(id) {
    var m = seenMap();
    m[id] = Date.now();
    try { localStorage.setItem(SEEN, JSON.stringify(m)); } catch (e) {}
  }

  function resurface() {
    var all = C().entries().slice();
    var cutoff = Date.now() - OLD_DAYS * 86400000;
    var old = all.filter(function (e) { return (Date.parse(e.created || '') || 0) < cutoff; });
    if (old.length < 3) old = all;
    if (!old.length) { toast('nothing to resurface yet'); return; }

    var seen = seenMap();
    /* Never seen first, in random order; then the longest unseen. */
    var keyed = old.map(function (e) { return { e: e, s: seen[e.id] || 0, r: Math.random() }; });
    keyed.sort(function (a, b) { return a.s - b.s || a.r - b.r; });
    rs.queue = keyed.map(function (k) { return k.e; });
    rs.at = 0;
    $('resurface').hidden = false;
    document.documentElement.classList.add('has-detail');
    showResurfaced();
  }

  function showResurfaced() {
    rs.confirm = false;
    var stage = $('resurfaceStage');
    stage.innerHTML = '';
    var entry = rs.queue[rs.at];
    var canEdit = C().canEdit();
    var del = $('resurfaceDelete');
    del.hidden = !canEdit;
    del.textContent = 'delete';
    del.classList.remove('pill-btn--bad');

    if (!entry) {
      stage.appendChild(el('p', 'resurface__done', 'that’s everything for now'));
      $('resurfaceWhen').textContent = 'come back another day';
      $('resurfaceCount').textContent = '';
      $('resurfaceActs').hidden = true;
      return;
    }
    $('resurfaceActs').hidden = false;
    var seen = seenMap()[entry.id];
    $('resurfaceCount').textContent = (rs.at + 1) + ' of ' + rs.queue.length;
    $('resurfaceWhen').textContent = 'saved ' + (ago(entry.created) || 'at some point') +
      ' · ' + (seen ? 'last seen ' + ago(new Date(seen).toISOString()) : 'not seen here before');

    var tile = Card.createTile(entry, { showPrivate: C().signedIn() });
    tile.classList.add('resurface__tile');
    tile.addEventListener('click', openResurfaced);
    stage.appendChild(tile);
    markSeen(entry.id);
    $('resurfaceKeep').focus({ preventScroll: true });
  }

  function keepResurfaced() { rs.at++; showResurfaced(); }

  function openResurfaced() {
    var entry = rs.queue[rs.at];
    closeResurface();
    if (entry) C().open(entry);
  }

  function deleteResurfaced() {
    var entry = rs.queue[rs.at];
    if (!entry || !C().canEdit()) return;
    if (!rs.confirm) {
      rs.confirm = true;
      var b = $('resurfaceDelete');
      b.textContent = 'really delete?';
      b.classList.add('pill-btn--bad');
      return;
    }
    C().remove(entry).then(function () {
      rs.queue.splice(rs.at, 1);
      showResurfaced();
      toast('deleted', 'ok');
    }).catch(function (err) { toast(err.message, 'bad'); });
  }

  function closeResurface() {
    $('resurface').hidden = true;
    $('resurfaceStage').innerHTML = '';
    if ($('detail').hidden) document.documentElement.classList.remove('has-detail');
  }

  $('resurfaceBtn').addEventListener('click', resurface);
  $('resurfaceKeep').addEventListener('click', keepResurfaced);
  $('resurfaceDelete').addEventListener('click', deleteResurfaced);
  $('resurfaceClose').addEventListener('click', closeResurface);
  $('resurfaceShow').addEventListener('click', openResurfaced);

  /* ==============================================================
     keyboard: while a panel is open it owns the keys, so the wall's
     type-to-search and arrows do not fire underneath
     ============================================================== */

  function typing() {
    var a = document.activeElement;
    return a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);
  }

  window.addEventListener('keydown', function (ev) {
    if (!$('resurface').hidden) {
      var k = ev.key;
      if (k === 'Escape') { ev.preventDefault(); closeResurface(); }
      else if (k === 'ArrowRight' || k === ' ') {
        if (ev.target.tagName === 'BUTTON' && k !== 'ArrowRight') return;
        ev.preventDefault(); keepResurfaced();
      }
      else if (k === 'Enter') {
        if (ev.target.tagName === 'BUTTON') return;
        ev.preventDefault(); openResurfaced();
      }
      else if (k === 'Backspace' || k === 'Delete') { ev.preventDefault(); deleteResurfaced(); }
      ev.stopImmediatePropagation();
      return;
    }
    if (isOpen()) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        if (typing()) document.activeElement.blur();
        else close();
      } else if (!typing() && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
        ev.preventDefault();
        step(ev.key === 'ArrowLeft' ? -1 : 1);
      }
      ev.stopImmediatePropagation();
    }
  }, true);

  /* ==============================================================
     hooks the canvas calls
     ============================================================== */

  function onRefresh() {
    if (!isOpen()) return;
    var a = document.activeElement;
    /* Never redraw under someone typing. */
    if (a && $('detail').contains(a) && /INPUT|TEXTAREA/.test(a.tagName)) return;
    if (!current()) { close(); return; }
    paintSide();
  }

  window.ClosetPanels = {
    toast: toast,
    paintSync: paintSync,
    paintMeta: paintMeta,
    onRefresh: onRefresh,
    open: function (entry, opts) {
      if (!$('resurface').hidden) closeResurface();
      open(entry, opts || (location.hash.replace(/^#/, '') === encodeURIComponent(entry.id) && !isOpen() ? { fromHash: true } : null));
    },
    close: close,
    isOpen: isOpen,
    current: function () { return detail.id; },
    resurface: resurface,
    pinnedSpace: pinnedSpace,
    spaces: function () { return spaces.list; }
  };

  loadSpaces();
})();
