/* ------------------------------------------------------------------
   closet · script.js
   A pan/zoom canvas over a masonry of cards.

   Transform model:  screen = world * zoom + pan   (origin 0 0)
   Everything measured in world units via offsetWidth/offsetHeight,
   which are immune to the ancestor scale.
   ------------------------------------------------------------------ */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var Card = window.ClosetCard;
  var Schema = window.ClosetSchema;
  var Query = window.ClosetQuery;
  var Similar = window.ClosetSimilar;
  var Store = window.ClosetStore;
  var Vault = window.ClosetVault;
  var Panels = function () { return window.ClosetPanels || null; };

  var viewport   = $('viewport');
  var world      = $('world');
  var gridEl     = $('grid');
  var consoleEl  = $('console');
  var qInput     = $('q');
  var resultsEl  = $('results');
  var tagIndexEl = $('tagIndex');
  var tagClearEl = $('tagClear');
  var countEl    = $('count');
  var coordEl    = $('coord');
  var zoomValEl  = $('zoomVal');
  var statusEl   = $('status');
  var statusLine = $('statusLine');
  var statusNote = $('statusNote');
  var statusBtn  = $('statusAction');
  var sheetEl    = $('sheet');
  var helpBtn    = $('helpBtn');
  var lightbox   = $('lightbox');
  var lightboxImg = $('lightboxImg');
  var lightboxCap = $('lightboxCap');

  var MIN_ZOOM = 0.22;
  var MAX_ZOOM = 2.6;
  var GRID_BASE = 28;
  var VIEWS = ['grid', 'list', 'compact'];
  var SORTS = ['original', 'newest', 'title', 'type'];

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Opened as the installed app (from the home screen) rather than as a
     web page. `?app=1` previews that in a normal browser tab. */
  var appMode = window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true ||
    new URLSearchParams(location.search).get('app') === '1';
  var phoneQuery = window.matchMedia('(max-width: 720px)');
  var phone = phoneQuery.matches;

  /* On a phone the wall is not a canvas: the cards sit in one column
     and the page scrolls natively — momentum, the address bar tucking
     away, taps that never get mistaken for drags. The canvas (pan,
     pinch, zoom, fit) is for screens with room to wander. */
  function flow() { return phoneQuery.matches; }
  document.documentElement.classList.toggle('is-flow', flow());

  var state = {
    entries: [],          // every entry, in file order
    visible: [],          // what is on the canvas right now
    nodes: new Map(),     // uid -> positioned .node element
    view: 'grid',
    sort: 'original',
    tags: [],
    query: '',
    compiled: null,       // the parsed query (lib/query.js)
    matched: null,        // entries the query matches, ignoring tags
    rendered: false,      // nodes exist for every entry
    store: false,         // IndexedDB is usable here
    signedIn: false,      // a GitHub token is held; edits are possible
    activeUid: null,
    cursor: -1,           // highlighted row in the results list
    results: [],
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    zoom: 1,
    zoomTarget: 1,
    vel: { x: 0, y: 0 },
    raf: null,
    dragging: false,
    moved: false,
    suppressClick: false,
    pointers: new Map(),
    pinch: null,
    touched: false   // has the reader taken over the view?
  };

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }

  function debounce(fn, wait) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      if (t) clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  /* ==============================================================
     transform + render loop
     ============================================================== */

  function applyTransform() {
    if (flow()) { world.style.transform = ''; return; }
    world.style.transform =
      'translate3d(' + state.pan.x + 'px,' + state.pan.y + 'px,0) scale(' + state.zoom + ')';
    paintGrid();
    paintHud();
  }

  /* The grid holds a constant on-screen density by jumping octaves,
     so it stays readable from 22% to 260%. */
  function paintGrid() {
    var step = GRID_BASE * state.zoom;
    while (step < 15) step *= 2;
    while (step > 60) step /= 2;
    gridEl.style.setProperty('--g1', step + 'px');
    gridEl.style.setProperty('--g2', step * 6 + 'px');
    gridEl.style.setProperty('--gx', state.pan.x + 'px');
    gridEl.style.setProperty('--gy', state.pan.y + 'px');
  }

  function paintHud() {
    var vp = viewportSize();
    var wx = Math.round((vp.w / 2 - state.pan.x) / state.zoom);
    var wy = Math.round((vp.h / 2 - state.pan.y) / state.zoom);
    var sign = function (n) { return (n < 0 ? '−' : '+') + Math.abs(n); };
    coordEl.textContent = sign(wx) + ' ' + sign(wy);
    zoomValEl.textContent = Math.round(state.zoom * 100) + '%';
  }

  function viewportSize() {
    return { w: viewport.clientWidth, h: viewport.clientHeight };
  }

  function ensureLoop() {
    if (state.raf != null) return;
    var SMOOTH = reduceMotion ? 1 : 0.19;
    var FRICTION = 0.86;
    var EPS = 0.05;

    function step() {
      if (!reduceMotion && (Math.abs(state.vel.x) > EPS || Math.abs(state.vel.y) > EPS)) {
        state.panTarget.x += state.vel.x;
        state.panTarget.y += state.vel.y;
        state.vel.x *= FRICTION;
        state.vel.y *= FRICTION;
      } else {
        state.vel.x = state.vel.y = 0;
      }

      state.pan.x = lerp(state.pan.x, state.panTarget.x, SMOOTH);
      state.pan.y = lerp(state.pan.y, state.panTarget.y, SMOOTH);
      state.zoom = lerp(state.zoom, state.zoomTarget, SMOOTH);
      applyTransform();

      var settled =
        Math.abs(state.pan.x - state.panTarget.x) < 0.3 &&
        Math.abs(state.pan.y - state.panTarget.y) < 0.3 &&
        Math.abs(state.zoom - state.zoomTarget) < 0.0015;
      var moving = state.dragging || Math.abs(state.vel.x) > EPS || Math.abs(state.vel.y) > EPS;

      if (settled && !moving) {
        state.pan.x = state.panTarget.x;
        state.pan.y = state.panTarget.y;
        state.zoom = state.zoomTarget;
        applyTransform();
        state.raf = null;
        return;
      }
      state.raf = requestAnimationFrame(step);
    }
    state.raf = requestAnimationFrame(step);
  }

  function panTo(x, y) {
    state.panTarget.x = x;
    state.panTarget.y = y;
    state.vel.x = state.vel.y = 0;
    ensureLoop();
  }

  /* Zoom while holding the world point under (sx, sy) still. */
  function zoomAt(next, sx, sy) {
    if (flow()) return;
    var z0 = state.zoomTarget;
    var z1 = clamp(next, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(z1 - z0) < 0.0001) return;
    state.touched = true;
    var wx = (sx - state.panTarget.x) / z0;
    var wy = (sy - state.panTarget.y) / z0;
    state.zoomTarget = z1;
    state.panTarget.x = sx - wx * z1;
    state.panTarget.y = sy - wy * z1;
    ensureLoop();
  }

  function zoomBy(factor) {
    var vp = viewportSize();
    zoomAt(state.zoomTarget * factor, vp.w / 2, vp.h / 2);
  }

  /* ==============================================================
     pointer input — drag to pan, two fingers to pinch
     ============================================================== */

  function isInteractive(ev) {
    var t = ev.target;
    return !!(t && t.closest && t.closest('a, button, input, textarea, select, iframe, .card--compact'));
  }

  viewport.addEventListener('pointerdown', function (ev) {
    if (flow()) return;   /* the page scrolls itself */
    state.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

    if (state.pointers.size === 2) { beginPinch(); return; }
    if (state.pointers.size > 2) return;
    if (isInteractive(ev)) return;

    ev.preventDefault();
    try { viewport.setPointerCapture(ev.pointerId); } catch (e) {}
    var sel = window.getSelection && window.getSelection();
    if (sel && sel.removeAllRanges) { try { sel.removeAllRanges(); } catch (e2) {} }

    state.dragging = true;
    state.moved = false;
    state.drag = {
      sx: ev.clientX, sy: ev.clientY,
      px: state.panTarget.x, py: state.panTarget.y,
      lx: ev.clientX, ly: ev.clientY, lt: performance.now()
    };
    state.vel.x = state.vel.y = 0;
    viewport.classList.add('is-dragging');
    ensureLoop();
  });

  window.addEventListener('pointermove', function (ev) {
    if (state.pointers.has(ev.pointerId)) {
      state.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    }
    if (state.pinch) { updatePinch(); return; }
    if (!state.dragging) return;

    ev.preventDefault();
    var d = state.drag;
    var dx = ev.clientX - d.sx;
    var dy = ev.clientY - d.sy;
    if (!state.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
      state.moved = true;
      state.touched = true;
    }

    state.panTarget.x = d.px + dx;
    state.panTarget.y = d.py + dy;

    var now = performance.now();
    var dt = Math.max(1, now - d.lt);
    state.vel.x = ((ev.clientX - d.lx) / dt) * 16;
    state.vel.y = ((ev.clientY - d.ly) / dt) * 16;
    d.lx = ev.clientX; d.ly = ev.clientY; d.lt = now;
    ensureLoop();
  }, { passive: false });

  function endPointer(ev) {
    state.pointers.delete(ev.pointerId);
    if (state.pointers.size < 2) state.pinch = null;
    if (!state.dragging) return;

    var moved = state.moved;
    state.dragging = false;
    viewport.classList.remove('is-dragging');
    if (moved) {
      /* swallow the click that a drag-release would otherwise fire */
      state.suppressClick = true;
      setTimeout(function () { state.suppressClick = false; }, 130);
    }
    ensureLoop();
  }
  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);

  function pinchPoints() {
    var pts = Array.from(state.pointers.values());
    var a = pts[0], b = pts[1];
    return {
      dist: Math.hypot(b.x - a.x, b.y - a.y),
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2
    };
  }

  function beginPinch() {
    state.dragging = false;
    viewport.classList.remove('is-dragging');
    var p = pinchPoints();
    state.pinch = { dist: p.dist || 1, zoom: state.zoomTarget };
  }

  function updatePinch() {
    var p = pinchPoints();
    if (!p.dist) return;
    zoomAt(state.pinch.zoom * (p.dist / state.pinch.dist), p.mx, p.my);
  }

  /* Wheel pans; ctrl/cmd-wheel (and trackpad pinch, which browsers
     report as ctrlKey) zooms. */
  document.addEventListener('wheel', function (ev) {
    if (flow()) return;
    var t = ev.target;
    if (t && t.closest && t.closest('.console, .sheet, .dock, .hud, .lightbox, .overlay')) return;
    ev.preventDefault();

    if (ev.ctrlKey || ev.metaKey) {
      zoomAt(state.zoomTarget * Math.exp(-ev.deltaY * 0.0022), ev.clientX, ev.clientY);
      return;
    }
    state.touched = true;
    var cap = 40, scale = 0.45;
    state.vel.x += -Math.sign(ev.deltaX) * Math.min(Math.abs(ev.deltaX), cap) * scale;
    state.vel.y += -Math.sign(ev.deltaY) * Math.min(Math.abs(ev.deltaY), cap) * scale;
    if (reduceMotion) {
      state.panTarget.x += state.vel.x * 6;
      state.panTarget.y += state.vel.y * 6;
      state.vel.x = state.vel.y = 0;
    }
    ensureLoop();
  }, { passive: false });

  /* ==============================================================
     rendering
     ============================================================== */

  /* Re-measure, then re-frame only while the view is still ours —
     once the reader has panned or zoomed, leave them where they are. */
  var scheduleLayout = debounce(function () {
    layout();
    if (!state.touched) frame(false);
  }, 70);

  /* Every entry gets a node once; a filter or a search only hides
     and shows them. Rebuilding on each keystroke would reload every
     video embed on the wall. */
  function renderAll() {
    world.innerHTML = '';
    state.nodes.clear();
    var frag = document.createDocumentFragment();
    var shown = 0;
    state.entries.forEach(function (entry) {
      var node = makeNode(entry);
      if (!reduceMotion && !state.rendered) {
        var card = node.firstChild;
        /* on the card, not the node — the node's transform is its position */
        card.style.animation = 'card-in 520ms var(--ease) both';
        card.style.animationDelay = Math.min(shown++ * 16, 380) + 'ms';
      }
      frag.appendChild(node);
    });
    world.appendChild(frag);
    state.rendered = true;
  }

  function makeNode(entry) {
    var node = document.createElement('div');
    node.className = 'node';
    node.dataset.uid = entry.__uid;
    node.appendChild(buildCard(entry));
    state.nodes.set(entry.__uid, node);
    return node;
  }

  function buildCard(entry) {
    var card = Card.createCard(entry, {
      index: entry.__index + 1,
      compact: state.view === 'compact',
      interactive: true,
      onLoad: scheduleLayout,
      isDragging: function () { return state.dragging || state.moved || state.suppressClick; },
      onToggle: scheduleLayout,
      onImageClick: function (e) { openLightbox(e); },
      onTagClick: function (t) { toggleTag(t); },
      actions: actionsFor(entry),
      suggestions: state.signedIn,
      onSuggestion: state.signedIn ? answerSuggestion : null
    });
    if (entry.__uid === state.activeUid) card.classList.add('is-active');
    return card;
  }

  /* Swap one card for a fresh render, e.g. after an edit. */
  function rebuildCard(entry) {
    var node = state.nodes.get(entry.__uid);
    if (!node) {
      node = makeNode(entry);
      world.appendChild(node);
      return;
    }
    node.replaceChild(buildCard(entry), node.firstChild);
  }

  function actionsFor(entry) {
    var acts = [{
      key: 'like', label: '≈', title: 'more like this',
      onClick: function (e) { showSimilar(e); }
    }];
    var d = entry.derived || {};
    if (state.signedIn && d.content && Vault && Vault.vaultClient()) {
      acts.push({
        key: 'read', label: '¶', title: 'read the archived text',
        onClick: function (e) { var P = Panels(); if (P) P.read(e); }
      });
    }
    if (state.signedIn) {
      acts.push({
        key: 'edit', label: '✎', title: 'edit',
        onClick: function (e) { var P = Panels(); if (P) P.inspect(e); }
      });
    }
    return acts;
  }

  function applyVisibility() {
    var on = new Set(state.visible.map(function (e) { return e.__uid; }));
    state.nodes.forEach(function (node, uid) { node.hidden = !on.has(uid); });
  }

  /* The strip of screen the canvas actually gets. An open drawer owns
     the left edge on desktop, so both layout and framing work against
     what is left — otherwise the wall is laid out under the panel and
     then zoomed out to compensate. */
  function contentArea() {
    var vp = viewportSize();
    var narrow = vp.w < 560;
    var insetL = (vp.w > 720 && consoleIsOpen()) ? consoleEl.offsetWidth + 28 : 0;
    var padX = narrow ? 20 : 48;
    return {
      vw: vp.w,
      vh: vp.h,
      narrow: narrow,
      left: insetL,
      width: Math.max(260, vp.w - insetL - padX * 2)
    };
  }

  /* Two passes: set the width, measure the real height, then place. */
  function layout(opts) {
    opts = opts || {};
    if (!state.visible.length) return;

    /* A hidden or not-yet-sized pane measures zero, which would bake
       nonsense positions in permanently. Wait for a real width. */
    if (!viewport.clientWidth) { scheduleLayout(); return; }

    var area = contentArea();
    var order = opts.shuffle ? shuffled(state.visible) : state.visible;

    /* Flow: CSS lays the column out; only the order is ours. `order`
       rather than moving nodes, since moving an iframe reloads it. */
    if (flow()) {
      order.forEach(function (entry, i) {
        var node = state.nodes.get(entry.__uid);
        if (!node) return;
        node.style.width = '';
        node.style.transform = '';
        node.style.order = String(i);
        entry.__x = 0;
        entry.__y = i;   /* arrow keys step through it in order */
      });
      return;
    }
    state.nodes.forEach(function (node) { node.style.order = ''; });

    if (state.view === 'list' || state.view === 'compact') {
      var colW = Math.min(state.view === 'list' ? 660 : 880, area.width);
      var gap = state.view === 'list' ? 28 : 12;
      var y = 0;
      order.forEach(function (entry) {
        var node = state.nodes.get(entry.__uid);
        if (!node) return;
        node.style.width = colW + 'px';
        entry.__x = Math.round(-colW / 2);
        entry.__y = Math.round(y);
        y += node.offsetHeight + gap;
      });
    } else {
      /* Pick the column count from how wide a card wants to be, then
         let the cards stretch to fill the row — so a wide screen gets
         more columns rather than more emptiness. */
      var gapX = area.narrow ? 28 : 56;
      var gapY = area.narrow ? 36 : 72;
      var TARGET = 340;
      var cols = clamp(
        Math.floor((area.width + gapX) / (TARGET + gapX)),
        area.narrow ? 1 : 2,
        6
      );
      var cardW = clamp(Math.floor((area.width - (cols - 1) * gapX) / cols), 280, 460);
      var totalW = cols * cardW + (cols - 1) * gapX;
      var x0 = -totalW / 2;
      var heights = new Array(cols).fill(0);

      order.forEach(function (entry) {
        var node = state.nodes.get(entry.__uid);
        if (!node) return;
        node.style.width = cardW + 'px';
        var h = node.offsetHeight;

        var col = 0;
        for (var i = 1; i < cols; i++) if (heights[i] < heights[col]) col = i;

        entry.__x = Math.round(x0 + col * (cardW + gapX));
        entry.__y = Math.round(heights[col]);
        heights[col] += h + gapY;
      });
    }

    place();
  }

  function place() {
    if (flow()) return;
    state.visible.forEach(function (entry) {
      var node = state.nodes.get(entry.__uid);
      if (!node) return;
      node.style.transform = 'translate3d(' + entry.__x + 'px,' + entry.__y + 'px,0)';
    });
  }

  function shuffled(list) {
    var out = list.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  /* World-space bounding box of everything currently placed. */
  function bounds() {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    state.visible.forEach(function (entry) {
      var node = state.nodes.get(entry.__uid);
      if (!node || entry.__x == null) return;
      minX = Math.min(minX, entry.__x);
      minY = Math.min(minY, entry.__y);
      maxX = Math.max(maxX, entry.__x + node.offsetWidth);
      maxY = Math.max(maxY, entry.__y + node.offsetHeight);
    });
    if (minX === Infinity) return null;
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  /* Frame the archive: fit its width, and top-align when the stack is
     taller than the screen. Fitting the *height* of a masonry wall
     means zooming to 12%, which shows nothing worth seeing. */
  function frame(animate) {
    /* A new filter or order starts from the top; a relayout (an image
       arriving, a resize) leaves the reader where they are. */
    if (flow()) {
      if (animate !== false) window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
      return;
    }
    var b = bounds();
    var vp = viewportSize();
    if (!b || !vp.w || !vp.h) return;

    var padY = 72;
    var area = contentArea();

    var bw = Math.max(1, b.maxX - b.minX);
    var bh = Math.max(1, b.maxY - b.minY);

    var z = clamp(Math.min(area.width / bw, 1), MIN_ZOOM, 1);
    var cx = (b.minX + b.maxX) / 2;
    var x = area.left + (vp.w - area.left) / 2 - cx * z;
    var y = bh * z <= vp.h - padY * 2
      ? vp.h / 2 - ((b.minY + b.maxY) / 2) * z   /* it all fits — centre it */
      : padY - b.minY * z;                        /* taller than the screen — start at the top */

    state.zoomTarget = z;
    state.panTarget.x = x;
    state.panTarget.y = y;
    state.vel.x = state.vel.y = 0;
    state.touched = false;

    if (animate === false) {
      state.pan.x = x;
      state.pan.y = y;
      state.zoom = z;
      applyTransform();
    } else {
      ensureLoop();
    }
  }

  /* Centre the viewport on one entry, keeping the current zoom. */
  function centerOn(uid, opts) {
    opts = opts || {};
    var entry = state.visible.find(function (e) { return e.__uid === uid; });
    var node = state.nodes.get(uid);
    if (!entry || !node || entry.__x == null) return;

    if (flow()) {
      node.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
      setActive(uid);
      return;
    }

    var z = opts.zoom != null ? clamp(opts.zoom, MIN_ZOOM, MAX_ZOOM) : state.zoomTarget;
    var vp = viewportSize();
    var cx = entry.__x + node.offsetWidth / 2;
    var cy = entry.__y + node.offsetHeight / 2;

    state.zoomTarget = z;
    state.touched = true;
    panTo(vp.w / 2 - cx * z, vp.h / 2 - cy * z);
    setActive(uid);
  }

  function setActive(uid) {
    if (state.activeUid === uid) return;
    var prev = state.nodes.get(state.activeUid);
    if (prev) prev.firstChild.classList.remove('is-active');
    state.activeUid = uid;
    var next = state.nodes.get(uid);
    if (next) next.firstChild.classList.add('is-active');
  }

  /* ==============================================================
     filtering, sorting, the list the canvas shows
     ============================================================== */

  /* What the query matches, ignoring the tag filter — the tag index
     greys out tags it cannot reach — then the tag filter on top. */
  function computeVisible() {
    var list = state.entries;
    state.compiled = null;
    state.matched = null;

    if (state.query.trim()) {
      var res = Query.run(state.query, list, { similar: similarMap });
      state.compiled = res.query;
      state.matched = res.entries;
      list = res.entries;
      if (res.query.pending) {
        /* like: needs the vectors; refresh once they are here. */
        Similar.load().then(function (d) { if (d) refresh(); });
      }
    }

    if (state.tags.length) {
      list = list.filter(function (e) {
        return (e.tags || []).some(function (t) { return state.tags.indexOf(t) !== -1; });
      });
    }

    if (state.sort === 'title') {
      list = list.slice().sort(function (a, b) {
        return Card.entryTitle(a).localeCompare(Card.entryTitle(b));
      });
    } else if (state.sort === 'type') {
      list = list.slice().sort(function (a, b) {
        var d = (a.type || '').localeCompare(b.type || '');
        return d !== 0 ? d : Card.entryTitle(a).localeCompare(Card.entryTitle(b));
      });
    } else if (state.sort === 'newest') {
      list = list.slice().sort(function (a, b) {
        return String(b.created || '').localeCompare(String(a.created || '')) || a.__index - b.__index;
      });
    } else {
      /* 'entered' — or, when the query ranks, best match first. */
      list = list.slice();
    }
    return list;
  }

  function similarMap(id) {
    return Similar ? Similar.similar(id, 30) : null;
  }

  /* opts.rerender   rebuild every card (view change, new data)
     opts.recenter   re-frame the wall (default true)
     opts.animate    animate the re-frame (default true) */
  function refresh(opts) {
    opts = opts || {};
    state.visible = computeVisible();
    if (opts.rerender || !state.rendered) renderAll();
    applyVisibility();
    layout({ shuffle: opts.shuffle });

    countEl.textContent = state.visible.length === state.entries.length
      ? state.entries.length + ' items'
      : state.visible.length + ' / ' + state.entries.length;

    paintTagIndex();
    paintResults();
    syncUrl();
    showStatus(state.visible.length ? null : (state.entries.length ? 'empty' : 'void'));
    var P = Panels();
    if (P && P.onRefresh) P.onRefresh();

    if (opts.recenter !== false) frame(opts.animate !== false);
    else place();
  }

  /* ==============================================================
     tag index
     ============================================================== */

  function tagCounts() {
    var counts = new Map();
    state.entries.forEach(function (e) {
      (e.tags || []).forEach(function (t) {
        counts.set(t, (counts.get(t) || 0) + 1);
      });
    });
    return counts;
  }

  function paintTagIndex() {
    var counts = tagCounts();
    var names = Array.from(counts.keys()).sort(function (a, b) { return a.localeCompare(b); });

    /* When a search is running, grey out tags it cannot reach. */
    var reachable = null;
    if (state.matched) {
      reachable = new Set();
      state.matched.forEach(function (e) { (e.tags || []).forEach(function (t) { reachable.add(t); }); });
    }

    tagIndexEl.innerHTML = '';
    names.forEach(function (name) {
      var on = state.tags.indexOf(name) !== -1;
      var reach = !reachable || reachable.has(name);

      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tag-row' + (on ? ' is-on' : '') + (reach ? '' : ' is-empty');
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');

      var mark = document.createElement('span');
      mark.className = 'tag-row__mark';
      var nameEl = document.createElement('span');
      nameEl.className = 'tag-row__name';
      nameEl.textContent = name;
      var leader = document.createElement('span');
      leader.className = 'u-leader';
      var count = document.createElement('span');
      count.className = 'tag-row__count';
      count.textContent = String(counts.get(name)).padStart(2, '0');

      btn.append(mark, nameEl, leader, count);
      btn.addEventListener('click', function () { toggleTag(name); });
      li.appendChild(btn);
      tagIndexEl.appendChild(li);
    });

    tagClearEl.hidden = state.tags.length === 0;
  }

  function toggleTag(name) {
    var i = state.tags.indexOf(name);
    if (i === -1) state.tags = state.tags.concat(name);
    else state.tags = state.tags.filter(function (t) { return t !== name; });
    refresh();
  }

  /* ==============================================================
     search — the query filters the canvas; the list under the box
     is the same result, for the keyboard
     ============================================================== */

  var searchSoon = debounce(function () { refresh(); }, 110);

  /* Set the query from anywhere: the box, a space, a card's ≈. */
  function setQuery(raw, opts) {
    opts = opts || {};
    state.query = String(raw || '');
    if (qInput.value !== state.query) qInput.value = state.query;
    document.querySelector('.search').classList.toggle('is-busy', !!state.query.trim());
    state.cursor = 0;
    if (opts.now) refresh(); else searchSoon();
  }

  function showSimilar(entry) {
    setConsoleOpen(true);
    setQuery('like:' + entry.id, { now: true });
  }

  function paintResults() {
    resultsEl.innerHTML = '';
    var q = state.compiled;
    if (!q || q.empty) {
      state.results = [];
      state.cursor = -1;
      resultsEl.classList.remove('is-open');
      return;
    }
    state.results = state.visible.slice(0, 24);
    if (state.cursor < 0 || state.cursor >= state.results.length) state.cursor = state.results.length ? 0 : -1;
    if (document.activeElement === qInput) resultsEl.classList.add('is-open');

    if (!state.results.length) {
      var none = document.createElement('li');
      none.className = 'results__empty';
      none.textContent = emptyReason();
      resultsEl.appendChild(none);
      return;
    }

    var word = q.words[0] || '';
    state.results.forEach(function (entry, i) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'result' + (i === state.cursor ? ' is-cursor' : '');

      var sigil = document.createElement('span');
      sigil.className = 'result__sigil';
      sigil.textContent = Card.sigilFor(entry);

      var title = document.createElement('span');
      title.className = 'result__title';
      highlight(title, Card.entryTitle(entry), word);

      btn.append(sigil, title);
      btn.addEventListener('click', function () { gotoResult(i); });
      btn.addEventListener('mouseenter', function () { moveCursor(i, false); });
      li.appendChild(btn);
      resultsEl.appendChild(li);
    });
  }

  function emptyReason() {
    var q = state.compiled;
    if (q && q.like) {
      if (q.pending) return 'loading the search index…';
      if (!Similar.ready()) return 'no search index here yet — CI writes index/ on its first run';
      if (!Similar.has(q.like)) return 'that entry is not in the search index yet — CI adds it on its next run';
    }
    return 'nothing in the closet matches that';
  }

  /* Mark the first hit of `q` in `text`, accent-insensitively. */
  function highlight(host, text, q) {
    var at = q ? Query.fold(text).indexOf(q) : -1;
    if (at === -1) { host.textContent = text; return; }
    host.appendChild(document.createTextNode(text.slice(0, at)));
    var mark = document.createElement('mark');
    mark.textContent = text.slice(at, at + q.length);
    host.appendChild(mark);
    host.appendChild(document.createTextNode(text.slice(at + q.length)));
  }

  function moveCursor(i, scroll) {
    if (!state.results.length) return;
    state.cursor = (i + state.results.length) % state.results.length;
    var rows = resultsEl.querySelectorAll('.result');
    rows.forEach(function (r, n) { r.classList.toggle('is-cursor', n === state.cursor); });
    if (scroll !== false && rows[state.cursor]) {
      rows[state.cursor].scrollIntoView({ block: 'nearest' });
    }
  }

  function gotoResult(i) {
    var entry = state.results[i];
    /* On a phone the drawer sits on top of what you just searched
       for: put it away, and "go" with nothing picked shows them all. */
    if (flow()) { qInput.blur(); setConsoleOpen(false); }
    if (!entry) return;
    resultsEl.classList.remove('is-open');
    centerOn(entry.__uid, { zoom: Math.max(state.zoomTarget, 0.8) });
  }

  /* ==============================================================
     editing — signed in only. Every change lands in IndexedDB at
     once, marked dirty, and is pushed a moment later; lib/vault.js
     decides which repo gets what.
     ============================================================== */

  /* The entry as IndexedDB should hold it: no layout bookkeeping,
     but the sync flags kept. */
  function storable(entry) {
    var out = {};
    Object.keys(entry).forEach(function (k) {
      if (k === '__uid' || k === '__index' || k === '__x' || k === '__y') return;
      out[k] = entry[k];
    });
    return out;
  }

  function canEdit() { return state.signedIn && state.store; }

  /* Change one entry: `fn` mutates it. Saved locally, then pushed. */
  function updateEntry(entry, fn) {
    if (!canEdit()) return Promise.reject(new Error('Sign in to edit.'));
    fn(entry);
    Schema.normalise(entry);
    entry.updated = Schema.nowIso();
    entry.__dirty = true;
    Query.forget(entry);
    return Store.entries.put(storable(entry)).then(function () {
      rebuildCard(entry);
      refresh({ recenter: false });
      schedulePush();
      return entry;
    });
  }

  function deleteEntry(entry) {
    if (!canEdit()) return Promise.reject(new Error('Sign in to delete.'));
    return Vault.remove(storable(entry)).then(function () {
      state.entries = state.entries.filter(function (e) { return e !== entry; });
      var node = state.nodes.get(entry.__uid);
      if (node) node.remove();
      state.nodes.delete(entry.__uid);
      if (state.activeUid === entry.__uid) state.activeUid = null;
      refresh({ recenter: false });
      schedulePush();
    });
  }

  /* A suggested tag, accepted (it becomes yours) or dismissed (CI
     will not suggest it again). */
  function answerSuggestion(entry, tag, accept) {
    return updateEntry(entry, function (e) {
      if (accept) {
        if (e.tags.indexOf(tag) === -1) e.tags.push(tag);
      } else {
        e.dismissedTags = (e.dismissedTags || []).filter(function (t) { return t !== tag; });
        e.dismissedTags.push(tag);
      }
    }).catch(function (err) { notify(err.message, 'bad'); });
  }

  /* ---------------- sync ---------------- */

  var sync = { busy: false, again: false, error: null, last: null, timer: null };

  function schedulePush() {
    clearTimeout(sync.timer);
    sync.timer = setTimeout(function () { runSync('push'); }, 1500);
    paintSync();
  }

  /* 'push' after an edit; 'sync' pulls first. Overlapping requests
     collapse into one more run. */
  function runSync(kind) {
    if (!state.signedIn || !Vault) return Promise.resolve();
    if (sync.busy) { sync.again = true; return Promise.resolve(); }
    sync.busy = true;
    sync.error = null;
    paintSync();
    var job = kind === 'sync' ? Vault.sync() : Vault.push();
    return job.then(function () {
      sync.last = Date.now();
      if (kind === 'sync' && Similar) Similar.reset();
      return reloadFromStore();
    }).catch(function (err) {
      sync.error = err;
      console.warn('[closet] sync failed', err);
    }).then(function () {
      sync.busy = false;
      paintSync();
      if (sync.again) { sync.again = false; return runSync('push'); }
    });
  }

  function paintSync() {
    var P = Panels();
    if (P && P.paintSync) P.paintSync(syncState());
  }

  function syncState() {
    var dirty = state.entries.filter(function (e) { return e.__dirty; }).length;
    return {
      signedIn: state.signedIn,
      app: appMode,
      store: state.store,
      vault: state.signedIn && Vault ? Vault.config().vault : '',
      busy: sync.busy,
      error: sync.error,
      dirty: dirty,
      last: sync.last
    };
  }

  function notify(msg, kind) {
    var P = Panels();
    if (P && P.toast) P.toast(msg, kind);
    else console.log('[closet]', msg);
  }

  /* ==============================================================
     lightbox
     ============================================================== */

  function openLightbox(entry) {
    if (state.suppressClick || state.moved) return;
    var M = window.ClosetMedia;
    if (M && M.handles(entry, entry.src)) {
      lightboxImg.removeAttribute('src');
      M.url(entry, entry.src, 'full').then(function (u) {
        if (u && !lightbox.hidden) lightboxImg.src = u;
      }).catch(function (err) { notify(err.message, 'bad'); });
    } else {
      lightboxImg.src = Card.resolveSrc(entry.src);
    }
    lightboxImg.alt = entry.alt || entry.title || '';
    lightboxCap.textContent = [entry.title, entry.alt].filter(Boolean).join(' · ');
    lightbox.hidden = false;
    $('lightboxClose').focus();
  }

  function closeLightbox() {
    lightbox.hidden = true;
    lightboxImg.src = '';
  }

  lightbox.addEventListener('click', function (ev) {
    if (ev.target === lightboxImg) return;
    closeLightbox();
  });

  /* ==============================================================
     status overlay
     ============================================================== */

  function showStatus(kind, detail) {
    if (!kind) { statusEl.hidden = true; return; }
    statusEl.hidden = false;
    statusBtn.hidden = true;

    if (kind === 'loading') {
      statusLine.textContent = 'opening the closet';
      statusNote.textContent = '';
    } else if (kind === 'empty') {
      statusLine.textContent = 'nothing here';
      statusNote.textContent = state.query.trim()
        ? (state.compiled && state.compiled.like ? emptyReason() : 'Nothing matches “' + state.query.trim() + '”' +
           (state.tags.length ? ' with ' + (state.tags.length > 1 ? 'those tags.' : 'that tag.') : '.'))
        : 'No entry carries ' + (state.tags.length > 1 ? 'any of those tags.' : 'that tag.');
      statusBtn.hidden = false;
      statusBtn.textContent = 'clear filters';
    } else if (kind === 'void') {
      statusLine.textContent = 'the closet is empty';
      statusNote.textContent = 'Save something from the + in the corner.';
    } else if (kind === 'error') {
      statusLine.textContent = 'could not read entries.json';
      statusNote.textContent = detail || 'Check the file and reload.';
      statusBtn.hidden = false;
      statusBtn.textContent = 'retry';
    }
    statusEl.dataset.kind = kind;
  }

  statusBtn.addEventListener('click', function () {
    if (statusEl.dataset.kind === 'error') { location.reload(); return; }
    state.tags = [];
    setQuery('', { now: true });
  });

  /* ==============================================================
     url state — shareable filters and a link to one entry
     ============================================================== */

  function syncUrl() {
    var p = new URLSearchParams();
    if (state.tags.length) p.set('tag', state.tags.join(','));
    /* On a phone the list is just how the grid looks; don't pin it. */
    if (state.view !== 'grid' && !(flow() && state.view === 'list')) p.set('view', state.view);
    if (state.sort !== 'original') p.set('sort', state.sort);
    if (state.query.trim()) p.set('q', state.query.trim());
    var qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  }

  function readUrl() {
    var p = new URLSearchParams(location.search);
    var tag = p.get('tag');
    if (tag) state.tags = tag.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var view = p.get('view');
    if (VIEWS.indexOf(view) !== -1) state.view = view;
    var sort = p.get('sort');
    if (SORTS.indexOf(sort) !== -1) state.sort = sort;
    /* The app on a phone is for going through your own things: a list,
       newest first, unless the link asked for something else. */
    if (appMode && phone) {
      if (!view) state.view = 'list';
      if (!sort) state.sort = 'newest';
    }
    /* One column has no grid: it is the list. */
    if (flow() && state.view === 'grid') { state.view = 'list'; state.gridAsList = true; }
    var q = p.get('q');
    if (q) { state.query = q; qInput.value = q; }
  }

  /* ==============================================================
     chrome wiring
     ============================================================== */

  function paintSegs() {
    document.querySelectorAll('#viewSeg button').forEach(function (b) {
      var on = b.dataset.view === state.view;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    document.querySelectorAll('#sortSeg button').forEach(function (b) {
      var on = b.dataset.sort === state.sort;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function setConsoleOpen(open) {
    consoleEl.dataset.open = open ? 'true' : 'false';
    $('consoleToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    $('consoleToggle').title = open ? 'collapse the index' : 'open the index';
  }

  function consoleIsOpen() { return consoleEl.dataset.open === 'true'; }

  function wireChrome() {
    $('consoleToggle').addEventListener('click', function () {
      setConsoleOpen(!consoleIsOpen());
      /* the drawer changes how much canvas there is, so re-flow;
         in flow it only floats over the column */
      if (flow()) return;
      layout();
      frame(true);
    });

    document.querySelectorAll('#viewSeg button').forEach(function (b) {
      b.addEventListener('click', function () {
        state.view = b.dataset.view;
        state.gridAsList = false;   /* a choice, not a stand-in */
        paintSegs();
        refresh({ rerender: true });
      });
    });

    document.querySelectorAll('#sortSeg button').forEach(function (b) {
      b.addEventListener('click', function () {
        state.sort = b.dataset.sort;
        paintSegs();
        refresh();
      });
    });

    $('shuffleBtn').addEventListener('click', function () {
      layout({ shuffle: true });
      frame(true);
    });
    $('fitBtn').addEventListener('click', function () { frame(true); });
    tagClearEl.addEventListener('click', function () { state.tags = []; refresh(); });

    document.querySelectorAll('[data-zoom]').forEach(function (b) {
      b.addEventListener('click', function () {
        zoomBy(b.dataset.zoom === 'in' ? 1.25 : 1 / 1.25);
      });
    });
    zoomValEl.addEventListener('click', function () {
      var vp = viewportSize();
      zoomAt(1, vp.w / 2, vp.h / 2);
    });

    qInput.addEventListener('input', function (e) { setQuery(e.target.value); });
    qInput.addEventListener('focus', function () {
      if (state.compiled && !state.compiled.empty) resultsEl.classList.add('is-open');
    });
    /* Late enough that a click on a result still lands. */
    qInput.addEventListener('blur', function () {
      setTimeout(function () {
        if (document.activeElement !== qInput) resultsEl.classList.remove('is-open');
      }, 180);
    });
    qInput.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveCursor(state.cursor + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveCursor(state.cursor - 1); }
      else if (e.key === 'Enter') { e.preventDefault(); gotoResult(state.cursor); }
      else if (e.key === 'Escape') {
        e.preventDefault();
        if (qInput.value) setQuery('', { now: true });
        else qInput.blur();
      }
    });

    helpBtn.addEventListener('click', function () { toggleSheet(); });
    $('sheetClose').addEventListener('click', function () { toggleSheet(false); });
    $('lightboxClose').addEventListener('click', closeLightbox);

    /* Observe the viewport, not the window: the pane can change size
       without a window resize event, and starts at zero width. */
    var lastW = 0, lastH = 0;
    var onResize = debounce(function () {
      var vp = viewportSize();
      if (!vp.w || (vp.w === lastW && vp.h === lastH)) return;
      lastW = vp.w; lastH = vp.h;
      layout();
      if (!state.touched) frame(false);
    }, 120);

    if (window.ResizeObserver) new ResizeObserver(onResize).observe(viewport);
    window.addEventListener('resize', onResize);

    /* Rotating a tablet, or a window dragged across 720px: swap
       between the column and the canvas. */
    var onFlowChange = function () {
      document.documentElement.classList.toggle('is-flow', flow());
      if (flow()) {
        if (state.view === 'grid') { state.view = 'list'; state.gridAsList = true; }
        state.pan = { x: 0, y: 0 }; state.panTarget = { x: 0, y: 0 };
        state.zoom = state.zoomTarget = 1;
        state.vel.x = state.vel.y = 0;
        applyTransform();
      } else if (state.gridAsList && state.view === 'list') {
        state.view = 'grid';
      }
      if (!flow()) state.gridAsList = false;
      state.touched = false;
      paintSegs();
      refresh({ rerender: true, animate: false });
    };
    /* On a phone the open drawer covers the column: a tap on the
       column behind it puts it away (a scroll is not a click). */
    viewport.addEventListener('click', function () {
      if (flow() && consoleIsOpen() && document.activeElement !== qInput) setConsoleOpen(false);
    });

    if (phoneQuery.addEventListener) phoneQuery.addEventListener('change', onFlowChange);
    else if (phoneQuery.addListener) phoneQuery.addListener(onFlowChange);
  }

  function toggleSheet(force) {
    var open = force != null ? force : sheetEl.hidden;
    sheetEl.hidden = !open;
    helpBtn.classList.toggle('is-on', open);
  }

  /* ==============================================================
     keyboard
     ============================================================== */

  function editing() {
    var el = document.activeElement;
    if (!el) return false;
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  /* Nearest entry to the middle of the screen, used as the starting
     point for arrow navigation. */
  function nearestToCenter() {
    var vp = viewportSize();
    var cx = (vp.w / 2 - state.pan.x) / state.zoom;
    var cy = (vp.h / 2 - state.pan.y) / state.zoom;
    var best = null, bestD = Infinity;
    state.visible.forEach(function (e) {
      var node = state.nodes.get(e.__uid);
      if (!node || e.__x == null) return;
      var dx = e.__x + node.offsetWidth / 2 - cx;
      var dy = e.__y + node.offsetHeight / 2 - cy;
      var d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = e.__uid; }
    });
    return best;
  }

  function stepFocus(dir) {
    if (!state.visible.length) return;
    if (!state.activeUid || !state.nodes.has(state.activeUid)) {
      var first = nearestToCenter();
      if (first) centerOn(first);
      return;
    }
    var cur = state.visible.find(function (e) { return e.__uid === state.activeUid; });
    var curNode = state.nodes.get(state.activeUid);
    if (!cur || !curNode) return;

    var vec = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[dir];
    var cx = cur.__x + curNode.offsetWidth / 2;
    var cy = cur.__y + curNode.offsetHeight / 2;

    var best = null, bestScore = Infinity;
    state.visible.forEach(function (e) {
      if (e.__uid === state.activeUid) return;
      var node = state.nodes.get(e.__uid);
      if (!node) return;
      var dx = e.__x + node.offsetWidth / 2 - cx;
      var dy = e.__y + node.offsetHeight / 2 - cy;
      if (dx * vec[0] + dy * vec[1] <= 0) return;      // wrong direction
      var offAxis = vec[0] !== 0 ? Math.abs(dy) : Math.abs(dx);
      var score = Math.hypot(dx, dy) + offAxis * 1.4;  // prefer staying in lane
      if (score < bestScore) { bestScore = score; best = e.__uid; }
    });
    if (best) centerOn(best);
  }

  /* Enter on the held entry does the obvious thing for its type. */
  function openActive() {
    var entry = state.visible.find(function (e) { return e.__uid === state.activeUid; });
    if (!entry) return;
    if (entry.type === 'image') { openLightbox(entry); return; }
    if (entry.url) { window.open(entry.url, '_blank', 'noopener'); return; }
    var node = state.nodes.get(entry.__uid);
    if (node && state.view === 'compact') {
      node.firstChild.classList.toggle('is-open');
      scheduleLayout();
    }
  }

  function focusSearch(seed) {
    setConsoleOpen(true);
    qInput.focus();
    if (seed) setQuery(seed);
    else qInput.select();
  }

  window.addEventListener('keydown', function (e) {
    if (!lightbox.hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeLightbox(); }
      return;
    }

    var mod = e.ctrlKey || e.metaKey;

    if (mod && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); focusSearch(); return; }

    if (e.key === 'Escape') {
      if (!sheetEl.hidden) { toggleSheet(false); return; }
      if (qInput.value) { setQuery('', { now: true }); qInput.blur(); return; }
      if (state.tags.length) { state.tags = []; refresh(); return; }
      if (document.activeElement !== document.body) document.activeElement.blur();
      return;
    }

    if (editing() || mod || e.altKey) return;

    switch (e.key) {
      case 'ArrowLeft':  e.preventDefault(); stepFocus('left');  return;
      case 'ArrowRight': e.preventDefault(); stepFocus('right'); return;
      case 'ArrowUp':    e.preventDefault(); stepFocus('up');    return;
      case 'ArrowDown':  e.preventDefault(); stepFocus('down');  return;
      case 'Enter':      e.preventDefault(); openActive();  return;
      case '0':          e.preventDefault(); frame(true);   return;
      case '+': case '=': e.preventDefault(); zoomBy(1.25); return;
      case '-': case '_': e.preventDefault(); zoomBy(1 / 1.25); return;
      case '\\':         e.preventDefault(); setConsoleOpen(!consoleIsOpen()); return;
      case '?':          e.preventDefault(); toggleSheet(); return;
    }

    /* Type anywhere to search — the README's original promise. */
    if (e.key.length === 1 && /\S/.test(e.key)) {
      e.preventDefault();
      focusSearch(e.key);
    }
  });

  /* ==============================================================
     boot
     ============================================================== */

  /* ---------------- where the entries come from ----------------

     signed out   the published entries.json, plus anything captured
                  in this browser that has not been pushed
     signed in    the local copy in IndexedDB at once, then a pull of
                  both repos (lib/vault.js) and the result merged in */

  function fetchSite() {
    return fetch('entries.json', { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (json) {
      var rows = Array.isArray(json) ? json : (json.root || []);
      rows.forEach(function (e, i) { Schema.normalise(e, i); });
      return rows;
    });
  }

  function storeUsable() {
    if (!Store || !window.indexedDB) return Promise.resolve(false);
    return Store.open().then(function () { return true; }).catch(function () { return false; });
  }

  /* Archive order: `order` (the files' own order) first, anything
     not in it after, oldest first. */
  function ordered(list, order) {
    var rank = new Map((order || []).map(function (id, i) { return [id, i]; }));
    return list.slice().sort(function (a, b) {
      var ra = rank.has(a.id) ? rank.get(a.id) : Infinity;
      var rb = rank.has(b.id) ? rank.get(b.id) : Infinity;
      if (ra !== rb) return ra < rb ? -1 : 1;
      return String(a.created || '').localeCompare(String(b.created || ''));
    });
  }

  function readStore() {
    return Promise.all([Store.entries.all(), Store.meta.get('order', [])]).then(function (r) {
      var live = r[0].filter(function (e) { return !e.__deleted; });
      live.forEach(function (e, i) { Schema.normalise(e, i); });
      return ordered(live, r[1]);
    });
  }

  /* The site's rows with this browser's unpushed work laid over. */
  function withLocalWork(rows) {
    if (!state.store) return Promise.resolve(rows);
    return Store.entries.dirty().then(function (dirty) {
      if (!dirty.length) return rows;
      var mine = new Map(dirty.map(function (e) { return [e.id, e]; }));
      var out = rows.filter(function (r) {
        var m = mine.get(r.id);
        return !(m && m.__deleted);
      }).map(function (r) {
        var m = mine.get(r.id);
        if (m) mine.delete(r.id);
        return m || r;
      });
      mine.forEach(function (e) { if (!e.__deleted) out.push(Schema.normalise(e)); });
      return out;
    }).catch(function () { return rows; });
  }

  /* What a card is drawn from; equal signatures need no redraw. */
  function signature(e) {
    return JSON.stringify(Schema.compact(e)) + (e.__dirty ? '*' : '');
  }

  /* Replace the archive with `list`, keeping the nodes of entries
     that did not change so nothing on screen reloads needlessly. */
  function setEntries(list) {
    var old = new Map(state.entries.map(function (e) { return [e.id, e]; }));
    var used = new Set();
    var next = list.map(function (e, i) {
      var uid = e.id;
      if (used.has(uid)) uid = e.id + '~' + i;
      used.add(uid);

      var prev = old.get(e.id);
      if (prev && prev.__uid === uid && signature(prev) === signature(e)) {
        prev.__index = i;
        old.delete(e.id);
        return prev;
      }
      e.__uid = uid;
      e.__index = i;
      if (prev) old.delete(e.id);
      if (state.rendered) {
        /* Changed or new: draw it fresh. */
        var node = state.nodes.get(uid);
        if (node) node.replaceChild(buildCard(e), node.firstChild);
        else world.appendChild(makeNode(e));
      }
      return e;
    });
    /* Gone since the last read. */
    old.forEach(function (e) {
      var node = state.nodes.get(e.__uid);
      if (node) node.remove();
      state.nodes.delete(e.__uid);
    });
    state.entries = next;
  }

  function reloadFromStore() {
    if (!state.store) return Promise.resolve();
    return readStore().then(function (list) {
      setEntries(list);
      refresh({ recenter: !state.touched, animate: false });
      paintSync();
    });
  }

  /* The pinned space opens first — unless the address already says
     what to show. */
  function applyPinnedSpace() {
    var P = Panels();
    if (!P || !P.pinnedSpace || state.query || state.tags.length || location.hash) return Promise.resolve();
    return P.pinnedSpace().then(function (space) {
      if (space) { state.query = space.query; qInput.value = space.query; }
    }).catch(function () {});
  }

  async function init() {
    showStatus('loading');
    wireChrome();
    readUrl();
    paintSegs();
    setConsoleOpen(window.innerWidth > 720);

    state.store = await storeUsable();
    state.signedIn = !!(state.store && Vault && Vault.signedIn());

    var list = [];
    try {
      if (state.signedIn) {
        list = await readStore();
        if (!list.length) list = await withLocalWork(await fetchSite());
      } else {
        list = await withLocalWork(await fetchSite());
      }
    } catch (err) {
      showStatus('error', String(err.message || err));
      return;
    }

    setEntries(list);
    await applyPinnedSpace();
    document.querySelector('.search').classList.toggle('is-busy', !!state.query.trim());

    if (!state.entries.length && !state.signedIn) {
      showStatus('void');
      countEl.textContent = '0 items';
      return;
    }

    showStatus(null);
    refresh({ animate: false });
    paintSync();

    /* #some-entry-id deep link */
    var hash = decodeURIComponent(location.hash.replace(/^#/, ''));
    if (hash) {
      var target = state.visible.find(function (e) { return e.id === hash; });
      if (target) {
        requestAnimationFrame(function () { centerOn(target.__uid, { zoom: 1 }); });
      }
    }

    /* Late-loading fonts change every card's height. */
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { layout(); });
    }

    /* Signed in: what the repos hold now, both of them. */
    if (state.signedIn) runSync('sync');
  }

  /* What panels.js works through. */
  window.ClosetCanvas = {
    entries: function () { return state.entries; },
    byId: function (id) { return state.entries.find(function (e) { return e.id === id; }) || null; },
    query: function () { return state.query; },
    setQuery: function (q) { setConsoleOpen(true); setQuery(q, { now: true }); },
    showSimilar: showSimilar,
    centerOn: function (entry) {
      if (!state.visible.some(function (e) { return e === entry; })) {
        state.tags = [];
        setQuery('', { now: true });
      }
      centerOn(entry.__uid, { zoom: Math.max(state.zoomTarget, 0.9) });
    },
    update: updateEntry,
    remove: deleteEntry,
    canEdit: canEdit,
    signedIn: function () { return state.signedIn; },
    sync: function () { return runSync('sync'); },
    syncState: syncState,
    openLightbox: openLightbox,
    match: function (q) { return Query.run(q, state.entries, { similar: similarMap }).entries; },
    knownTags: function () { return Array.from(tagCounts().keys()).sort(); }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
