/* ------------------------------------------------------------------
   closet · script.js
   The canvas: everything you kept, as a wall of tiles that scrolls.

     wall       a masonry of tiles (or a list of rows), drawn a page
                at a time as you scroll, so ten thousand saves cost
                what forty do
     find       the search box, plus a strip of chips for spaces,
                kinds, tags and colours; all of it lives in the URL
     save       the first tile is a composer; paste or drop anywhere
                saves at once. A save lands in IndexedDB and returns;
                the push follows (lib/vault.js)
     sync       pull on open, push a moment after any change; then
                whatever waits in the vault's inbox/ (lib/inbox.js)
     notes      which notes exist (lib/notes.js), and what links to
                what, for "linked from"

   The detail view (with the note editor), spaces, resurface and the
   sync chip are in panels.js, which talks to this file through
   window.ClosetCanvas.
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
  var Offline = window.ClosetOffline;
  var Capture = window.ClosetCapture;
  var Notes = window.ClosetNotes;
  var Inbox = window.ClosetInbox;
  var Meaning = window.ClosetMeaning;
  var Import = window.ClosetImport;
  var Panels = function () { return window.ClosetPanels || null; };

  var wallEl    = $('wall');
  var colsEl    = $('cols');
  var listEl    = $('list');
  var moreEl    = $('more');
  var chipsEl   = $('chips');
  var qInput    = $('q');
  var qClear    = $('qClear');
  var metaEl    = $('meta');
  var countEl   = $('count');
  var statusEl  = $('status');
  var statusLine = $('statusLine');
  var statusNote = $('statusNote');
  var statusBtn = $('statusAction');
  var sheetEl   = $('sheet');
  var menuEl    = $('menu');
  var menuBtn   = $('menuBtn');
  var addEl     = $('add');
  var addField  = $('addField');
  var addSave   = $('addSave');

  var VIEWS = ['grid', 'list'];
  /* Every order is a sort, or a list's own (lists live in spaces). */
  var SORTS = ['newest', 'oldest', 'title', 'type'];
  var PAGE = 40;              /* tiles drawn per batch */

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Opened as the installed app (from the home screen) rather than as a
     web page. `?app=1` previews that in a normal browser tab. */
  var appMode = window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true ||
    new URLSearchParams(location.search).get('app') === '1';
  var phoneQuery = window.matchMedia('(max-width: 720px)');
  function phone() { return phoneQuery.matches; }
  document.documentElement.classList.toggle('is-app', appMode);

  var state = {
    entries: [],          // every entry, in archive order
    highlights: new Map(),  // page id → its highlights (Schema.highlights)
    groups: new Map(),      // group → its members, in order (Schema.groups)
    visible: [],          // what the wall shows, in the order shown
    view: 'grid',
    sort: 'newest',
    tags: [],
    query: '',
    compiled: null,       // the parsed query (lib/query.js)
    store: false,         // IndexedDB is usable here
    signedIn: false,      // a GitHub token is held; edits are possible
    activeUid: null,      // held by the keyboard
    fresh: new Set(),     // ids saved this session, for the glow
    kinds: [],            // [{ key, label, n }] for the chips
    tagCounts: new Map(),
    noteFiles: {},        // the vault's note files at the last pull: path → sha
    annotated: new Set(), // ids with a note of yours on them (notes/on/<id>.md)
    noteIndex: null,      // CI's index/notes.json: links in notes on entries
    localLinks: {},       // the same, for notes on entries written here since
    backlinks: null,      // target id → [{ id, on }], worked out when asked
    fulltext: null,       // CI's index/words.json, loaded on the first search
    meaning: null         // { text, map } from lib/meaning.js, for this query
  };

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function debounce(fn, wait) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      if (t) clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  function notify(msg, kind, ms, action) {
    var P = Panels();
    if (P && P.toast) P.toast(msg, kind, ms, action);
    else console.log('[closet]', msg);
  }

  /* ==============================================================
     the wall
     Tiles go into N column elements, each into whichever column is
     shortest. Columns (rather than absolute positions) mean a picture
     that loads late just pushes its own column down: nothing
     overlaps and nothing has to be re-measured.
     ============================================================== */

  var wall = {
    cols: [],
    heights: [],
    n: 0,
    gap: 20,
    drawn: 0,          // how many of state.visible are on the page
    els: new Map(),    // uid -> { sig, tile, row }
    observer: null
  };

  function canSave() { return state.store && (state.signedIn || appMode); }

  /* The composer is the first tile of the grid on a wide screen,
     a sheet from the bottom on a phone. */
  function composerInGrid() {
    return canSave() && !phone() && state.view === 'grid' && !addEl.classList.contains('is-sheet');
  }

  function columnCount() {
    var w = wallEl.clientWidth;
    if (!w) return 0;
    if (phone()) { wall.gap = 12; return w < 300 ? 1 : 2; }
    var min = 236;
    wall.gap = w > 1400 ? 24 : 20;
    return clamp(Math.floor((w + wall.gap) / (min + wall.gap)), 2, 8);
  }

  function groupSize(e) {
    var list = e.group ? state.groups.get(e.group) : null;
    return list ? list.length : 0;
  }

  function signature(e) {
    return JSON.stringify(Schema.compact(e)) + (e.__dirty ? '*' : '') + (state.signedIn ? 's' : '') + 'g' + groupSize(e) +
      '|' + highlightCount(e) + (readableOffline(e) ? 'o' : '') + (state.annotated.has(e.id) ? 'n' : '');
  }

  /* Why this entry is on the wall for the search that is on, when the
     tile would not show it. */
  function snippetFor(e) {
    if (!state.compiled || !state.compiled.words || !state.compiled.words.length) return null;
    /* Found by meaning alone: no word of the search is in it. */
    if (state.meaning && state.meaning.only && state.meaning.only.has(e.id)) {
      return { label: 'close in meaning', before: '', hit: '', after: '' };
    }
    return Query.explain(e, state.compiled);
  }

  function highlightCount(e) {
    var list = state.highlights.get(e.id);
    return list ? list.length : 0;
  }

  /* Only worth saying to someone who could read it at all. */
  function readableOffline(e) {
    if (!state.signedIn || !Offline) return false;
    /* Said only where something had to be fetched: a plain note opens
       anywhere, and a YouTube video plays only from YouTube. */
    return Offline.has(e) || (Offline.kept(e) && Schema.layoutOf(e) !== 'youtube' && Offline.needs(e, true).length > 0);
  }

  function today() {
    return new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' }).toLowerCase();
  }

  /* The tile (or row) for an entry: the same element every time,
     until the entry changes, so its picture loads once. */
  function elementFor(entry, which) {
    var snip = snippetFor(entry);
    var sig = signature(entry) + (snip ? '|' + JSON.stringify(snip) : '');
    var held = wall.els.get(entry.__uid);
    if (!held || held.sig !== sig) {
      held = { sig: sig, tile: null, row: null };
      wall.els.set(entry.__uid, held);
    }
    if (!held[which]) {
      var node = which === 'tile'
        ? Card.createTile(entry, {
          suggestions: state.signedIn, showPrivate: state.signedIn,
          highlights: highlightCount(entry), offline: readableOffline(entry),
          annotated: state.annotated.has(entry.id), snippet: snip,
          group: groupSize(entry)
        })
        : Card.createRow(entry, { snippet: snip });
      node.dataset.uid = entry.__uid;
      node.tabIndex = 0;
      node.addEventListener('focus', function () { setActive(entry.__uid, false); });
      node.setAttribute('role', 'button');
      held[which] = node;
    }
    var el = held[which];
    el.classList.toggle('is-active', entry.__uid === state.activeUid);
    el.classList.toggle('is-selected', sel.ids.has(entry.id));
    if (state.fresh.has(entry.id)) {
      el.classList.add('is-new');
      state.fresh.delete(entry.id);
      setTimeout(function () { el.classList.remove('is-new'); }, 1700);
    }
    return el;
  }

  /* ==============================================================
     many at once
     Shift- or ⌘-click a tile (or *select all* over a search) to
     choose; while anything is chosen a click chooses too. The bar at
     the bottom acts on all of them: tags, lists, published or
     private, grouped, deleted. A post's pictures go together.

     Viewing one of your lists, its tiles can be dragged into the
     order you want, or moved with alt + arrows.
     ============================================================== */

  var sel = { ids: new Set(), bar: null, input: null, sugg: null, count: null, confirm: false };

  function chosen() {
    var out = [];
    var seen = new Set();
    state.entries.forEach(function (e) {
      if (!sel.ids.has(e.id)) return;
      var all = e.group && state.groups.get(e.group) ? state.groups.get(e.group) : [e];
      all.forEach(function (m) { if (!seen.has(m.id)) { seen.add(m.id); out.push(m); } });
    });
    return out;
  }

  /* The tiles chosen, one per group, as the wall shows them. */
  function chosenTiles() {
    return state.visible.filter(function (e) { return sel.ids.has(e.id); });
  }

  function paintSelection() {
    wall.els.forEach(function (held, uid) {
      var e = byUid(uid);
      var on = !!e && sel.ids.has(e.id);
      if (held.tile) held.tile.classList.toggle('is-selected', on);
      if (held.row) held.row.classList.toggle('is-selected', on);
    });
    document.documentElement.classList.toggle('is-selecting', sel.ids.size > 0);
    if (!sel.bar) return;
    sel.bar.hidden = !sel.ids.size;
    var n = chosenTiles().length || sel.ids.size;
    sel.count.textContent = n === 1 ? '1 chosen' : n.toLocaleString() + ' chosen';
    sel.confirm = false;
    sel.bar.querySelector('[data-act="delete"]').textContent = 'delete';
    paintListSuggestions();
  }

  /* Words the chosen ones might take, and piles they might go in, one
     tap each; each offered once, as what it is. Looking at a pile,
     its piles are moves: out of this one, into that. */
  function paintListSuggestions() {
    if (!sel.sugg) return;
    sel.sugg.innerHTML = '';
    var P = Panels();
    var can = sel.ids.size && canEdit() && P && P.offerPiles;
    var from = can ? arranging() : null;
    var names = can ? P.offerPiles(chosenTiles()).filter(function (s) { return !from || s.name !== from.name; }).slice(0, 3) : [];
    var tags = can ? P.suggestTags(chosen(), 3) : [];
    sel.sugg.hidden = !names.length && !tags.length;
    tags.forEach(function (s) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'selbar__btn selbar__btn--list';
      b.textContent = '+ #' + s.tag;
      b.title = 'give them the word ' + s.tag;
      b.addEventListener('click', function () {
        updateMany(chosen(), function (e) {
          if (e.tags.indexOf(s.tag) === -1) e.tags.push(s.tag);
          if (e.dismissedTags) e.dismissedTags = e.dismissedTags.filter(function (x) { return x !== s.tag; });
        }).then(function () {
          paintListSuggestions();
          notify('#' + s.tag + ' on them', 'ok');
        }).catch(function (err) { notify(err.message, 'bad'); });
      });
      sel.sugg.appendChild(b);
    });
    names.forEach(function (s) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'selbar__btn selbar__btn--list selbar__btn--pile';
      b.textContent = (from ? '→ ' : '+ ') + s.name;
      b.title = from ? 'move them from ' + from.name + ' to ' + s.name : 'put them in ' + s.name;
      b.addEventListener('click', function () {
        var r = from ? ACTS.move(b, s, from) : ACTS.list(b, s);
        r.catch(function (err) { notify(err.message, 'bad'); });
      });
      sel.sugg.appendChild(b);
    });
  }

  function toggleChosen(entry) {
    if (sel.ids.has(entry.id)) sel.ids.delete(entry.id); else sel.ids.add(entry.id);
    paintSelection();
  }

  function clearChosen() {
    if (!sel.ids.size) return false;
    sel.ids.clear();
    paintSelection();
    return true;
  }

  /* Change many entries, then redraw once. */
  function updateMany(list, fn) {
    if (!canEdit()) return Promise.reject(new Error('sign in to edit'));
    var now = Schema.nowIso();
    return Promise.all(list.map(function (entry) {
      fn(entry);
      Schema.normalise(entry);
      entry.updated = now;
      entry.__dirty = true;
      Query.forget(entry);
      return Store.entries.put(storable(entry));
    })).then(function () {
      countFacets();
      refresh({ keepScroll: true });
      schedulePush();
    });
  }

  function words() {
    return sel.input.value.split(',').map(function (s) { return s.trim().toLowerCase().replace(/^#/, ''); }).filter(Boolean);
  }

  var ACTS = {
    tag: function () {
      var add = words();
      if (!add.length) { sel.input.focus(); return notify('type the tags to add', 'bad'); }
      return updateMany(chosen(), function (e) {
        add.forEach(function (t) {
          if (e.tags.indexOf(t) === -1) e.tags.push(t);
          if (e.dismissedTags) e.dismissedTags = e.dismissedTags.filter(function (x) { return x !== t; });
        });
      }).then(function () { sel.input.value = ''; notify('tagged ' + add.join(', '), 'ok'); });
    },
    untag: function () {
      var drop = words();
      if (!drop.length) { sel.input.focus(); return notify('type the tags to take off', 'bad'); }
      return updateMany(chosen(), function (e) {
        e.tags = e.tags.filter(function (t) { return drop.indexOf(t) === -1; });
      }).then(function () { sel.input.value = ''; notify('took off ' + drop.join(', '), 'ok'); });
    },
    list: function (b, picked) {
      var name = picked ? picked.name : sel.input.value.trim();
      var P = Panels();
      if (!name) { sel.input.focus(); return notify('type a pile’s name: a new one is made', 'bad'); }
      var same = P.spaces().filter(function (s) { return s.name.toLowerCase() === name.toLowerCase() && !Array.isArray(s.ids); })[0];
      if (same) return Promise.resolve(notify('“' + same.name + '” is a lens or a word, not a pile', 'bad'));
      var tiles = chosenTiles();
      return tiles.reduce(function (chain, e) {
        return chain.then(function () { return P.stepList(name, { op: 'add', id: P.listId(e) }); });
      }, Promise.resolve()).then(function () {
        if (!picked) sel.input.value = '';
        paintListSuggestions();
        notify(tiles.length + ' into ' + name, 'ok', 3000, { label: 'open', fn: function () { setQuery(Panels().listQuery(name), { now: true }); } });
      });
    },
    /* Out of the pile on show, into another: steps, so it merges. */
    move: function (b, picked, from) {
      var tiles = chosenTiles();
      return Panels().movePile(tiles, from.name, picked.name).then(function () {
        clearChosen();
        notify(tiles.length + ' moved to ' + picked.name, 'ok', 3000, { label: 'open', fn: function () { setQuery(Panels().listQuery(picked.name), { now: true }); } });
      });
    },
    publish: function () {
      return updateMany(chosen(), function (e) { delete e.public; })
        .then(function () { notify('published: on the site after the sync', 'ok'); });
    },
    /* Ask for a copy of each that plays or shows only from elsewhere
       (Schema.copyState). The rest are skipped: kept already, or with
       nothing to copy. */
    keep: function () {
      var list = chosen();
      var want = list.filter(function (e) { return Schema.copyState(e) === 'away' && !e.keep; });
      var here = list.filter(function (e) { return Schema.copyState(e) === 'kept'; }).length;
      var also = [here ? here + ' already here' : '', (list.length - want.length - here) ? (list.length - want.length - here) + ' with nothing to copy or on its way' : '']
        .filter(Boolean).join(', ');
      if (!want.length) return notify('nothing to ask for' + (also ? ': ' + also : ''), 'bad', 3200);
      return updateMany(want, function (e) { e.keep = true; })
        .then(function () { notify(want.length + ' to keep: is:keeping finds them' + (also ? ' (' + also + ')' : ''), 'ok', 4200); });
    },
    /* Keep these on this device, to open with no connection: a pack
       of their own (lib/offline.js), named for the day. */
    offline: function () {
      var list = chosen();
      if (!Offline || !list.length) return;
      if (!state.signedIn || !Vault.config().vault) return notify('sign in to keep things offline', 'bad');
      var P = Panels();
      if (P && P.offerPack) P.offerPack({ ids: list.map(function (e) { return e.id; }), name: list.length + ' chosen · ' + today() });
    },
    hide: function () {
      return updateMany(chosen(), function (e) { e.public = false; })
        .then(function () { notify('private: off the site after the sync', 'ok'); });
    },
    group: function () {
      var list = chosen();
      if (list.length < 2) return notify('choose two or more to group', 'bad');
      var key = list[0].group || list[0].id;
      return updateMany(list, function (e) { e.group = key; })
        .then(function () { notify('grouped: one tile now', 'ok'); });
    },
    ungroup: function () {
      return updateMany(chosen().filter(function (e) { return !!e.group; }), function (e) { delete e.group; })
        .then(function () { notify('ungrouped', 'ok'); });
    },
    delete: function (btn) {
      var list = chosen();
      if (!sel.confirm) {
        sel.confirm = true;
        btn.textContent = 'delete ' + list.length + ' for good?';
        return;
      }
      return list.reduce(function (chain, e) {
        return chain.then(function () { return deleteEntry(e); });
      }, Promise.resolve()).then(function () {
        clearChosen();
        notify('deleted ' + list.length + ': gone from GitHub after the sync', 'ok');
      });
    },
    all: function () {
      state.visible.forEach(function (e) { sel.ids.add(e.id); });
      paintSelection();
    },
    none: function () { clearChosen(); }
  };

  function buildSelectBar() {
    var bar = document.createElement('div');
    bar.className = 'selbar';
    bar.id = 'selBar';
    bar.hidden = true;
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'act on what is chosen');
    sel.count = document.createElement('span');
    sel.count.className = 'selbar__n';
    bar.appendChild(sel.count);
    sel.input = document.createElement('input');
    sel.input.className = 'selbar__input';
    sel.input.placeholder = 'words, or a pile';
    sel.input.autocomplete = 'off';
    sel.input.spellcheck = false;
    sel.input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); ACTS.tag(); }
      if (ev.key === 'Escape') { ev.preventDefault(); sel.input.blur(); }
    });
    bar.appendChild(sel.input);
    sel.sugg = document.createElement('span');
    sel.sugg.className = 'selbar__sugg';
    sel.sugg.hidden = true;
    bar.appendChild(sel.sugg);
    [['tag', '+ word', 'give every one these words'],
     ['untag', '− word', 'take these words off every one'],
     ['list', 'to pile', 'put them in this pile, in the order shown (a new name makes a pile)'],
     ['publish', 'publish', 'put them on the site'],
     ['hide', 'private', 'take them off the site, keep them in the vault'],
     ['keep', 'keep a copy', 'ask for each video or post’s own file, not only the link'],
     ['offline', 'offline', 'keep every one on this device, to open with no connection'],
     ['group', 'group', 'make them one tile'],
     ['ungroup', 'ungroup', 'each its own tile again'],
     ['delete', 'delete', 'delete every one, with files only they use'],
     ['all', 'all', 'choose everything shown'],
     ['none', 'done', 'choose nothing']
    ].forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'selbar__btn' + (a[0] === 'delete' ? ' selbar__btn--bad' : '');
      b.dataset.act = a[0];
      b.textContent = a[1];
      b.title = a[2];
      b.addEventListener('click', function () {
        var r = ACTS[a[0]](b);
        if (r && r.catch) r.catch(function (err) { notify(err.message, 'bad'); });
      });
      bar.appendChild(b);
    });
    document.body.appendChild(bar);
    sel.bar = bar;
  }

  /* ---------------- arranging a list ---------------- */

  /* The list on show, if it is one of yours to arrange. */
  function arranging() {
    var q = state.compiled;
    var P = Panels();
    if (!q || !q.list || !q.listRank || !canEdit() || !P || !P.lists) return null;
    var n = q.list.toLowerCase();
    return P.lists().filter(function (s) { return s.name.toLowerCase() === n; })[0] || null;
  }

  /* Move a tile to sit just before `before` (null: to the end). */
  function moveInList(list, entry, before) {
    var P = Panels();
    var order = state.visible.filter(function (e) { return e !== entry; });
    var at = before ? order.indexOf(before) : order.length;
    var prev = at > 0 ? order[at - 1] : null;
    return P.stepList(list.name, {
      op: 'move',
      id: P.heldId(list, entry),
      after: prev ? P.heldId(list, prev) : null
    });
  }

  var TILE_DRAG = 'application/x-closet-tile';

  function wireArranging() {
    var dragging = null;
    [colsEl, listEl].forEach(function (host) {
      host.addEventListener('pointerdown', function (ev) {
        var node = ev.target.closest('.tile, .row');
        if (node) node.draggable = !!arranging();
      });
      host.addEventListener('dragstart', function (ev) {
        var node = ev.target.closest('.tile, .row');
        if (!node || !arranging()) return;
        dragging = byUid(node.dataset.uid);
        node.classList.add('is-dragging');
        ev.dataTransfer.effectAllowed = 'move';
        /* Its own type, never text: the page saves any text dropped on it. */
        ev.dataTransfer.setData(TILE_DRAG, dragging ? dragging.id : '');
      });
      host.addEventListener('dragover', function (ev) {
        if (!dragging) return;
        var node = ev.target.closest('.tile, .row');
        if (!node) return;
        ev.preventDefault();
        host.querySelectorAll('.is-drop').forEach(function (n) { if (n !== node) n.classList.remove('is-drop'); });
        node.classList.add('is-drop');
      });
      host.addEventListener('drop', function (ev) {
        var list = arranging();
        var node = ev.target.closest('.tile, .row');
        host.querySelectorAll('.is-drop, .is-dragging').forEach(function (n) { n.classList.remove('is-drop', 'is-dragging'); });
        if (!dragging) return;
        /* A tile being arranged is never a thing to save. */
        ev.preventDefault();
        ev.stopPropagation();
        if (!list || !node) { dragging = null; return; }
        var target = byUid(node.dataset.uid);
        var moved = dragging;
        dragging = null;
        if (!target || target === moved) return;
        /* Dropped on a later tile: after it; on an earlier one: before. */
        var from = state.visible.indexOf(moved);
        var to = state.visible.indexOf(target);
        var before = to > from ? state.visible[to + 1] || null : target;
        moveInList(list, moved, before);
      });
      host.addEventListener('dragend', function () {
        dragging = null;
        host.querySelectorAll('.is-drop, .is-dragging').forEach(function (n) { n.classList.remove('is-drop', 'is-dragging'); });
      });
    });
  }

  /* alt + ↑/← or ↓/→ on the active tile: one place up or down. */
  function nudgeInList(dir) {
    var list = arranging();
    var entry = state.activeUid && byUid(state.activeUid);
    if (!list || !entry) return false;
    var i = state.visible.indexOf(entry);
    if (i === -1) return false;
    var before = dir < 0 ? state.visible[i - 1] : state.visible[i + 2] || null;
    if (dir < 0 && i === 0) return true;
    if (dir > 0 && i === state.visible.length - 1) return true;
    moveInList(list, entry, before).then(function () { setActive(entry.__uid, true); });
    return true;
  }

  /* ---------------- a tag, everywhere ---------------- */

  /* Rename a tag on every entry; renaming onto a tag in use merges. */
  function renameTag(from) {
    var P = Panels();
    if (!P || !P.ask) return;
    P.ask({ value: from, placeholder: 'new name for #' + from, ok: 'rename', max: 60, done: function (to) { retag(from, to); } });
  }

  function retag(from, to) {
    to = to.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-');
    if (!to || to === from) return;
    var hit = state.entries.filter(function (e) {
      return (e.tags || []).indexOf(from) !== -1 || (e.dismissedTags || []).indexOf(from) !== -1;
    });
    var merging = state.tagCounts.has(to);
    updateMany(hit, function (e) {
      e.tags = Array.from(new Set(e.tags.map(function (t) { return t === from ? to : t; })));
      if (e.dismissedTags) e.dismissedTags = Array.from(new Set(e.dismissedTags.map(function (t) { return t === from ? to : t; })));
    }).then(function () {
      state.tags = state.tags.map(function (t) { return t === from ? to : t; });
      refresh();
      notify((merging ? 'merged into #' : 'renamed to #') + to + ' on ' + hit.length, 'ok');
    }).catch(function (err) { notify(err.message, 'bad'); });
  }

  /* Start the wall over: a new filter, order, view or width. */
  function renderWall() {
    var grid = state.view === 'grid';
    colsEl.hidden = !grid;
    listEl.hidden = grid;
    wall.drawn = 0;

    /* Keep the composer out of the way of the wipe below. */
    if (addEl.parentNode === colsEl || (addEl.parentNode && addEl.parentNode.parentNode === colsEl) ||
        addEl.parentNode === listEl) {
      document.body.appendChild(addEl);
    }

    if (grid) {
      var n = columnCount() || 2;
      wall.n = n;
      colsEl.innerHTML = '';
      colsEl.style.setProperty('--gap', wall.gap + 'px');
      wall.cols = [];
      wall.heights = [];
      for (var i = 0; i < n; i++) {
        var col = document.createElement('div');
        col.className = 'col';
        colsEl.appendChild(col);
        wall.cols.push(col);
        wall.heights.push(0);
      }
    } else {
      listEl.innerHTML = '';
    }
    placeComposer();
    drawMore();
  }

  /* The next page of tiles. */
  function drawMore() {
    var grid = state.view === 'grid';
    var end = Math.min(wall.drawn + PAGE, state.visible.length);
    if (wall.drawn >= end) { paintMore(); return; }

    if (grid) {
      /* Pictures that arrived since the last page made their columns
         taller than we counted; start from what is really there. */
      wall.cols.forEach(function (c, i) { wall.heights[i] = c.offsetHeight; });
    }

    for (var i = wall.drawn; i < end; i++) {
      var entry = state.visible[i];
      if (grid) {
        var tile = elementFor(entry, 'tile');
        var c = 0;
        for (var k = 1; k < wall.n; k++) if (wall.heights[k] < wall.heights[c] - 1) c = k;
        wall.cols[c].appendChild(tile);
        wall.heights[c] += tile.offsetHeight + wall.gap;
        markLong(tile);
      } else {
        listEl.appendChild(elementFor(entry, 'row'));
      }
    }
    wall.drawn = end;
    paintMore();
  }

  /* Notes that run past the tile fade out instead of stopping dead. */
  function markLong(tile) {
    var box = tile.querySelector('.tile__note, .tile__quote');
    if (box) tile.classList.toggle('is-long', box.scrollHeight > box.clientHeight + 4);
  }

  function paintMore() {
    var left = state.visible.length - wall.drawn;
    moreEl.hidden = left <= 0;
    moreEl.textContent = left > 0 ? 'more…' : '';
  }

  function watchMore() {
    if (!('IntersectionObserver' in window)) return;
    wall.observer = new IntersectionObserver(function (seen) {
      if (seen.some(function (s) { return s.isIntersecting; })) {
        drawMore();
        /* A tall screen can swallow a whole page and still see the end. */
        requestAnimationFrame(function () {
          var r = moreEl.getBoundingClientRect();
          if (!moreEl.hidden && r.top < window.innerHeight + 800) drawMore();
        });
      }
    }, { rootMargin: '1200px 0px' });
    wall.observer.observe(moreEl);
  }

  /* Make sure the entry at `index` in the visible list is drawn. */
  function drawThrough(index) {
    var guard = 0;
    while (wall.drawn <= index && wall.drawn < state.visible.length && guard++ < 500) drawMore();
  }

  function placeComposer() {
    var on = canSave();
    $('addBtn').hidden = !on || phone();
    $('fab').hidden = !on || !phone();
    if (!on) { addEl.hidden = true; return; }
    if (addEl.classList.contains('is-sheet')) return;   /* open as a sheet; leave it */
    if (composerInGrid()) {
      addEl.hidden = false;
      addEl.classList.add('is-tile');
      if (wall.cols[0]) wall.cols[0].insertBefore(addEl, wall.cols[0].firstChild);
    } else if (!phone() && state.view === 'list') {
      addEl.hidden = false;
      addEl.classList.add('is-tile');
      listEl.insertBefore(addEl, listEl.firstChild);
    } else {
      addEl.hidden = true;
      addEl.classList.remove('is-tile');
    }
  }

  /* ==============================================================
     filtering and ordering
     ============================================================== */

  /* A group is one tile: whichever member comes first in this order
     (for a search, the first that matched). */
  function computeVisible() {
    /* Here, not where entries load: an edit can take one out. */
    state.groups = Schema.groups(state.entries);
    var seen = new Set();
    return matching().filter(function (e) {
      if (!e.group || !state.groups.has(e.group)) return true;
      if (seen.has(e.group)) return false;
      seen.add(e.group);
      return true;
    });
  }

  function matching() {
    var list = state.entries;
    state.compiled = null;
    var ranked = false;

    if (state.query.trim()) {
      var res = Query.run(state.query, list, { similar: similarMap, fulltext: fulltextFor });
      state.compiled = res.query;
      list = res.entries;
      ranked = res.query.ranked;
      if (res.query.pending) {
        /* like: needs the vectors; refresh once they are here. */
        Similar.load().then(function (d) { if (d) refresh(); });
      }
      if (res.query.words.length) {
        loadFulltext();
        list = withMeaning(res);
      }
    }

    if (state.tags.length) {
      list = list.filter(function (e) {
        return (e.tags || []).some(function (t) { return state.tags.indexOf(t) !== -1; });
      });
    }

    /* A ranked search is already in its best order, and a list is in
       its own. */
    if (ranked || (state.compiled && state.compiled.listRank)) return list.slice();

    /* newest: when you kept it, not when it was written. */
    if (state.sort === 'newest') return list.slice().sort(function (a, b) { return Schema.byTime(b, a); });
    if (state.sort === 'oldest') return list.slice().sort(Schema.byTime);
    if (state.sort === 'title') {
      return list.slice().sort(function (a, b) {
        return Card.entryTitle(a).localeCompare(Card.entryTitle(b));
      });
    }
    if (state.sort === 'type') {
      return list.slice().sort(function (a, b) {
        return Schema.kindOf(a).localeCompare(Schema.kindOf(b)) ||
          Card.entryTitle(a).localeCompare(Card.entryTitle(b));
      });
    }
    return list.slice();
  }

  /* After a sync: the newest articles, then whatever the packs (a
     space marked keep offline among them) are missing. Not on a
     connection that asks to save data. */
  function warmOffline() {
    if (!Offline) return;
    var c = navigator.connection;
    if (c && c.saveData) return;
    Offline.warm(state.entries, 0);
  }

  /* like:"space:<name>" → what sits near a space's entries. */
  var aroundCache = { key: '', map: null };
  function similarMap(id) {
    if (!Similar) return null;
    var m = /^space:(.+)$/i.exec(id);
    if (!m) return Similar.similar(id, 30);
    var P = Panels();
    var space = (P && P.spaces ? P.spaces() : []).filter(function (s) {
      return s.name.toLowerCase() === m[1].trim().toLowerCase();
    })[0];
    if (!Similar.ready()) return null;
    if (!space) return new Map();
    var key = space.query + '|' + state.entries.length;
    if (aroundCache.key !== key) {
      var members = Query.run(space.query, state.entries, { similar: function (x) { return /^space:/i.test(x) ? new Map() : Similar.similar(x, 30); } })
        .entries.map(function (e) { return e.id; });
      aroundCache = { key: key, map: Similar.around(members, 40, 0.2) };
    }
    return aroundCache.map;
  }

  /* ---- the full text of notes and archived articles ----
     CI's index/words.json, in the vault only. Read once, the first
     time a search has words in it, and again after a sync. */

  var fulltextLoading = null;

  function fulltextFor(stem) {
    var ft = state.fulltext;
    if (!ft || !Object.prototype.hasOwnProperty.call(ft.words, stem)) return null;
    var out = new Map();
    ft.words[stem].forEach(function (i) {
      var d = ft.docs[i];
      if (d && !out.has(d[0])) out.set(d[0], d[1]);
    });
    return out;
  }

  function loadFulltext() {
    if (state.fulltext || fulltextLoading || !state.signedIn || !Vault || !Vault.config().vault) return;
    fulltextLoading = Vault.readPrivate('index/words.json').then(function (blob) {
      return blob ? blob.text() : null;
    }).then(function (text) {
      state.fulltext = text ? JSON.parse(text) : { docs: [], words: {} };
      if (state.query.trim()) refresh({ keepScroll: true, top: false });
    }).catch(function (err) {
      console.warn('[closet] no word index', err);
    }).then(function () { fulltextLoading = null; });
  }

  /* ---- search by meaning (lib/meaning.js) ----
     Once turned on, every search with words in it is also compared by
     meaning: things matched both ways rise, and things close in
     meaning that share no word follow the word matches. */

  var meaningSoon = debounce(function () { runMeaning(); }, 350);

  function plainWords(q) {
    return Query.tokens(q).filter(function (t) { return !t.key && !t.neg; })
      .map(function (t) { return t.value; }).join(' ').trim();
  }

  /* Keep every filter and exclusion when adding semantic matches. */
  function filtersOnly(q) {
    return Query.tokens(q).filter(function (t) { return t.key || t.neg; }).map(function (t) {
      var v = t.phrase || /\s/.test(t.value) ? '"' + t.value + '"' : t.value;
      return (t.neg ? '-' : '') + (t.key ? t.key + ':' : '') + v;
    }).join(' ');
  }

  function runMeaning() {
    var text = plainWords(state.query);
    if (!text || !Meaning || !Meaning.wanted()) return;
    if (state.meaning && state.meaning.text === text) return;
    Meaning.search(text).then(function (map) {
      if (plainWords(state.query) !== text) return;
      state.meaning = { text: text, map: map, only: null };
      refresh({ keepScroll: true, top: false });
    }).catch(function (err) {
      notify('search by meaning did not load: ' + (err.message || err), 'bad', 5000);
    });
  }

  function withMeaning(res) {
    var text = plainWords(state.query);
    if (!Meaning || !Meaning.wanted() || !text) return res.entries;
    if (!state.meaning || state.meaning.text !== text) { meaningSoon(); return res.entries; }
    var sims = state.meaning.map;
    var scored = res.scores.map(function (x) {
      return { e: x.e, s: x.s + (sims.get(x.e.id) || 0) * 15, i: x.i };
    });
    var have = new Set(res.entries.map(function (e) { return e.id; }));
    var only = new Set();
    var f = filtersOnly(state.query);
    var allowed = f ? new Set(Query.run(f, state.entries, { similar: similarMap }).entries.map(function (e) { return e.id; })) : null;
    state.entries.forEach(function (e, i) {
      var sim = sims.get(e.id);
      if (sim == null || have.has(e.id) || (allowed && !allowed.has(e.id))) return;
      only.add(e.id);
      scored.push({ e: e, s: sim * 15, i: i });
    });
    state.meaning.only = only;
    scored.sort(function (a, b) { return b.s - a.s || a.i - b.i; });
    return scored.map(function (x) { return x.e; });
  }

  /* opts.keepScroll  stay where you are (an edit, a sync) */
  function refresh(opts) {
    opts = opts || {};
    var scrollY = window.scrollY;
    state.visible = computeVisible();
    renderWall();
    if (opts.keepScroll) {
      /* Draw down to where the reader was, then put them back. */
      var guard = 0;
      while (document.documentElement.scrollHeight < scrollY + window.innerHeight &&
             wall.drawn < state.visible.length && guard++ < 200) drawMore();
      window.scrollTo(0, scrollY);
    } else if (opts.top !== false && window.scrollY > 0) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }

    paintChips();
    paintMeta();
    syncUrl();
    showStatus(state.visible.length ? null : state.entries.length ? 'empty' : 'void');
    var P = Panels();
    if (P && P.onRefresh) P.onRefresh();
  }

  /* ==============================================================
     chips: spaces · kinds · tags · colours
     Each one is a shortcut for a piece of the query (or, for tags,
     the tag filter), so whatever the chips say is also in the URL
     and can be saved as a space.
     ============================================================== */

  var KIND_LABEL = {
    note: 'notes', quote: 'quotes', image: 'images', video: 'videos',
    link: 'links', article: 'articles', product: 'products', book: 'books',
    recipe: 'recipes', repo: 'repos', movie: 'films', post: 'posts',
    audio: 'audio', pdf: 'pdfs'
  };
  var KIND_ORDER = ['note', 'image', 'link', 'article', 'video', 'quote', 'post', 'product',
    'book', 'movie', 'repo', 'recipe', 'audio', 'pdf'];
  var COLOURS = [
    ['red', '#e0473a'], ['orange', '#f08c2e'], ['yellow', '#efcb3a'], ['green', '#4fa64a'],
    ['teal', '#2aa198'], ['blue', '#3b78d8'], ['purple', '#8a5ad6'], ['pink', '#e46aa8'],
    ['brown', '#8a5a3c'], ['black', '#1b1b1b'], ['white', '#f4f4f2']
  ];

  /* What the chip strip offers, worked out when the archive changes. */
  function countFacets() {
    var kinds = {};
    var tags = new Map();
    var colours = 0;
    state.entries.forEach(function (e) {
      var k = Schema.kindOf(e);
      if (Schema.IMAGE_KINDS[k]) k = 'image';
      if (Schema.layoutOf(e) === 'youtube' || Schema.layoutOf(e) === 'video') k = 'video';
      kinds[k] = (kinds[k] || 0) + 1;
      /* is:link takes in every kind of page, as the query does */
      if (Schema.LINK_KINDS[k] && k !== 'link') kinds.link = (kinds.link || 0) + 1;
      (e.tags || []).forEach(function (t) { tags.set(t, (tags.get(t) || 0) + 1); });
      if (e.derived && e.derived.palette && e.derived.palette.length) colours++;
    });
    state.kinds = KIND_ORDER.filter(function (k) { return kinds[k]; })
      .map(function (k) { return { key: k, label: KIND_LABEL[k], n: kinds[k] }; });
    state.tagCounts = tags;
    state.hasColour = colours >= 3;
  }

  /* The query as terms, quoted phrases kept whole. */
  function terms(q) { return String(q || '').match(/-?[a-z]+:"[^"]*"|"[^"]*"|\S+/gi) || []; }

  function hasTerm(key, value) {
    var want = (key + ':' + value).toLowerCase();
    return terms(state.query).some(function (t) { return t.toLowerCase() === want; });
  }

  /* Turn key:value on or off; `family` is the set of values that
     replace one another (one kind at a time, one colour at a time). */
  function toggleTerm(key, value, family) {
    var want = (key + ':' + value).toLowerCase();
    var on = hasTerm(key, value);
    var kept = terms(state.query).filter(function (t) {
      var low = t.toLowerCase();
      if (low === want) return false;
      if (family && low.indexOf(key + ':') === 0 && family.indexOf(low.slice(key.length + 1)) !== -1) return false;
      return true;
    });
    if (!on) kept.push(key + ':' + value);
    setQuery(kept.join(' '), { now: true });
  }

  function chip(label, opts) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (opts.on ? ' is-on' : '') + (opts.cls ? ' ' + opts.cls : '');
    b.setAttribute('aria-pressed', opts.on ? 'true' : 'false');
    if (opts.title) b.title = opts.title;
    if (opts.swatch) {
      var sw = document.createElement('span');
      sw.className = 'chip__swatch';
      sw.style.background = opts.swatch;
      b.appendChild(sw);
      b.setAttribute('aria-label', label);
    } else {
      if (opts.glyph) {
        var g = document.createElement('span');
        g.className = 'chip__glyph';
        g.textContent = opts.glyph;
        b.appendChild(g);
      }
      b.appendChild(document.createTextNode(label));
      if (opts.n != null) {
        var n = document.createElement('span');
        n.className = 'chip__n';
        n.textContent = opts.n;
        b.appendChild(n);
      }
    }
    b.addEventListener('click', opts.onClick);
    return b;
  }

  function rule() {
    var r = document.createElement('span');
    r.className = 'chips__rule';
    r.setAttribute('aria-hidden', 'true');
    return r;
  }

  function paintChips() {
    var keepScroll = chipsEl.scrollLeft;
    chipsEl.innerHTML = '';
    var q = state.query.trim();
    var P = Panels();
    var spaces = P && P.spaces ? P.spaces() : [];

    chipsEl.appendChild(chip('everything', {
      on: !q && !state.tags.length,
      onClick: function () { state.tags = []; setQuery('', { now: true }); }
    }));

    /* Piles first (where things are now), then lenses (ways of
       looking). A space that is one word is drawn with the words. */
    var word = P && P.spaceTag ? P.spaceTag : function () { return ''; };
    var named = {};
    spaces.forEach(function (s) { var t = word(s); if (t && !named[t]) named[t] = s; });
    var piles = spaces.filter(function (s) { return Array.isArray(s.ids); });
    var looks = spaces.filter(function (s) { return !Array.isArray(s.ids) && !word(s); });
    piles.concat(looks).forEach(function (s) {
      var related = 'like:"space:' + s.name + '"';
      var pile = Array.isArray(s.ids);
      chipsEl.appendChild(chip(s.name, {
        on: q === s.query,
        glyph: s.pinned ? '◆' : pile ? '▤' : '◎',
        cls: pile ? 'chip--pile' : 'chip--lens',
        n: pile ? s.ids.length : null,
        title: pile ? 'the pile ' + s.name : 'look through ' + s.name + ': ' + s.query,
        onClick: function () { setQuery(q === s.query ? '' : s.query, { now: true }); }
      }));
      /* Open a space and what belongs with it is one tap away. */
      if ((q === s.query || q === related) && Similar) {
        chipsEl.appendChild(chip('related', {
          on: q === related,
          glyph: '≈',
          title: 'saves near this space’s, not in it yet',
          onClick: function () { setQuery(q === related ? s.query : related, { now: true }); }
        }));
      }
    });

    if (state.kinds.length > 1) {
      chipsEl.appendChild(rule());
      var family = state.kinds.map(function (k) { return k.key; });
      state.kinds.forEach(function (k) {
        chipsEl.appendChild(chip(k.label, {
          on: hasTerm('is', k.key),
          n: k.n,
          onClick: function () { toggleTerm('is', k.key, family); }
        }));
      });
    }

    var tagNames = Array.from(state.tagCounts.keys()).sort(function (a, b) {
      return state.tagCounts.get(b) - state.tagCounts.get(a) || a.localeCompare(b);
    });
    if (tagNames.length) {
      chipsEl.appendChild(rule());
      var fresh = newWords();
      tagNames.forEach(function (t) {
        var s = named[t];
        /* A word you gave a name to (a space that is only this word)
           shows by that name, once. */
        if (s) {
          chipsEl.appendChild(chip(s.name, {
            on: q === s.query,
            glyph: s.pinned ? '◆' : '#',
            cls: 'chip--tag',
            title: '#' + t + ', named ' + s.name,
            onClick: function () { setQuery(q === s.query ? '' : s.query, { now: true }); }
          }));
          return;
        }
        chipsEl.appendChild(chip(t, {
          on: state.tags.indexOf(t) !== -1,
          glyph: '#',
          cls: 'chip--tag' + (fresh.has(t) ? ' chip--new' : ''),
          title: fresh.has(t) ? 'new lately: on ' + state.tagCounts.get(t) + ' things, all in the last month' : null,
          onClick: function () { toggleTag(t); }
        }));
      });
    }
    /* A named word nothing carries yet still has its chip. */
    Object.keys(named).forEach(function (t) {
      if (state.tagCounts.has(t)) return;
      var s = named[t];
      chipsEl.appendChild(chip(s.name, {
        on: q === s.query,
        glyph: s.pinned ? '◆' : '#',
        cls: 'chip--tag',
        title: '#' + t + ', named ' + s.name + ': on nothing yet',
        onClick: function () { setQuery(q === s.query ? '' : s.query, { now: true }); }
      }));
    });

    if (state.hasColour) {
      chipsEl.appendChild(rule());
      var names = COLOURS.map(function (c) { return c[0]; });
      COLOURS.forEach(function (c) {
        chipsEl.appendChild(chip(c[0], {
          on: hasTerm('color', c[0]),
          swatch: c[1],
          cls: 'chip--swatch',
          title: 'things in ' + c[0],
          onClick: function () { toggleTerm('color', c[0], names); }
        }));
      });
    }
    chipsEl.scrollLeft = keepScroll;
  }

  /* Words that are new lately: on three or more things, the first of
     them saved in the last month. What you are starting to keep. */
  function newWords() {
    var first = new Map();
    state.entries.forEach(function (e) {
      if (e.__deleted) return;
      var at = Date.parse(e.savedAt || e.created || '') || 0;
      (e.tags || []).forEach(function (t) {
        if (!first.has(t) || at < first.get(t)) first.set(t, at);
      });
    });
    var since = Date.now() - 30 * 86400000;
    /* The three newest at most: a quiet mark, not a second strip. */
    var fresh = [];
    first.forEach(function (at, t) {
      if (at > since && (state.tagCounts.get(t) || 0) >= 3) fresh.push([t, at]);
    });
    fresh.sort(function (a, b) { return b[1] - a[1]; });
    return new Set(fresh.slice(0, 3).map(function (x) { return x[0]; }));
  }

  function toggleTag(name) {
    var i = state.tags.indexOf(name);
    if (i === -1) state.tags = state.tags.concat(name);
    else state.tags = state.tags.filter(function (t) { return t !== name; });
    refresh();
  }

  /* The line under the chips while a filter is on: how many, and
     what you can do with this search. */
  function paintMeta() {
    var q = state.query.trim();
    var filtered = !!q || state.tags.length > 0;
    metaEl.hidden = !filtered;
    if (!filtered) return;
    var n = state.visible.length;
    countEl.textContent = n === 1 ? '1 thing' : n.toLocaleString() + ' things';
    var P = Panels();
    var acts = $('metaActs');
    if (P && P.paintMeta) P.paintMeta(acts, q);
    else acts.innerHTML = '';
    if (P && P.asking && P.asking()) return;   /* a name is being typed */
    if (canEdit() && state.visible.length) {
      var choose = document.createElement('button');
      choose.type = 'button';
      choose.className = 'text-btn';
      choose.textContent = 'choose all';
      choose.title = 'choose everything shown, to act on it at once (shift-click picks one)';
      choose.addEventListener('click', ACTS.all);
      acts.insertBefore(choose, acts.firstChild);
    }
    /* What is shown, kept on this device: the search itself (so new
       saves that match join it), or with tag chips on, these things. */
    if (state.signedIn && Offline && Vault.config().vault && state.visible.length) {
      var off = document.createElement('button');
      off.type = 'button';
      off.className = 'text-btn';
      off.textContent = 'keep offline';
      off.title = 'keep what is shown on this device, to open with no connection';
      off.addEventListener('click', function () {
        if (!P || !P.offerPack) return;
        if (state.tags.length) {
          P.offerPack({ ids: state.visible.map(function (e) { return e.id; }), name: (q ? q + ' ' : '') + state.tags.map(function (t) { return '#' + t; }).join(' ') });
        } else P.offerPack({ query: q, name: q });
      });
      acts.appendChild(off);
    }
    /* One tag on: it can be renamed, or merged into another. */
    var one = state.tags.length === 1 && !q ? state.tags[0]
      : (!state.tags.length && /^tag:[^\s*]+$/.test(q) ? q.slice(4) : '');
    if (canEdit() && one) {
      var ren = document.createElement('button');
      ren.type = 'button';
      ren.className = 'text-btn';
      ren.textContent = 'rename tag';
      ren.title = 'rename #' + one + ' everywhere, or merge it into another tag';
      ren.addEventListener('click', function () { renameTag(one); });
      acts.appendChild(ren);
    }
  }

  /* ==============================================================
     search
     ============================================================== */

  var searchSoon = debounce(function () { refresh(); }, 120);

  function setQuery(raw, opts) {
    opts = opts || {};
    state.query = String(raw || '');
    if (qInput.value !== state.query) qInput.value = state.query;
    qClear.hidden = !state.query;
    if (opts.now) refresh(); else searchSoon();
  }

  function showSimilar(entry) {
    setQuery('like:' + entry.id, { now: true });
  }

  function emptyReason() {
    var q = state.compiled;
    if (q && q.like) {
      if (q.pending) return 'loading the search index…';
      if (!Similar.ready()) return 'no search index here yet. CI writes index/ on its first run.';
      if (!Similar.has(q.like)) return 'that one is not in the search index yet. CI adds it on its next run.';
    }
    return null;
  }

  /* ==============================================================
     saving: the composer, paste and drop
     Every path ends in saveThings(): IndexedDB first, the wall at
     once, the push a few seconds later (so an undo costs nothing).
     ============================================================== */

  function saveThings(res) {
    var entries = (res && res.entries) || [];
    if (!entries.length) {
      if (res && res.skipped) notify('only pictures, videos and pdfs can be saved as files', 'bad', 4000);
      return Promise.resolve([]);
    }
    if (!canSave()) { notify('sign in to save here', 'bad'); return Promise.resolve([]); }

    Store.persist().then(paintSync);
    return Capture.save(entries, res.blobs || []).then(function (saved) {
      saved.forEach(function (e) { state.fresh.add(e.id); });
      var savedIds = new Set(saved.map(function (e) { return e.id; }));
      setEntries(state.entries.filter(function (e) { return !savedIds.has(e.id); }).concat(saved));
      countFacets();
      /* A new thing should be in view: newest first, nothing hiding it. */
      if (state.sort !== 'newest' || state.query || state.tags.length) {
        state.sort = 'newest';
        state.tags = [];
        state.query = '';
        qInput.value = '';
        qClear.hidden = true;
        paintSegs();
      }
      refresh();
      schedulePush(4000);
      var n = saved.length;
      var kind = Schema.kindOf(saved[0]);
      var what = n > 1 ? n + ' things' : (/^[aeiou]/.test(kind) ? 'an ' : 'a ') + kind;
      notify('saved ' + what + (res.skipped ? ' · ' + res.skipped + ' skipped' : ''), 'ok', 5000, {
        label: 'undo',
        fn: function () { undoSave(saved); }
      });
      return saved;
    }).catch(function (err) {
      console.error(err);
      notify(err.message || 'could not save', 'bad', 5000);
      return [];
    });
  }

  /* Save without leaving where you are: a highlight made in the
     reader. Local first, pushed a moment later, like every save. */
  function keepQuietly(entries) {
    if (!canSave()) return Promise.reject(new Error('sign in to save here'));
    Store.persist().then(paintSync);
    return Capture.save(entries, []).then(function (saved) {
      var ids = new Set(saved.map(function (e) { return e.id; }));
      setEntries(state.entries.filter(function (e) { return !ids.has(e.id); }).concat(saved));
      countFacets();
      refresh({ keepScroll: true });
      schedulePush(4000);
      return saved;
    });
  }

  function undoSave(saved) {
    var ids = new Set(saved.map(function (e) { return e.id; }));
    Promise.all(saved.map(Capture.undo)).then(function (restored) {
      setEntries(state.entries.filter(function (e) { return !ids.has(e.id); }).concat(restored.filter(Boolean)));
      countFacets();
      refresh({ keepScroll: true });
      schedulePush();
      notify('taken back', '', 2000);
    }).catch(function (err) { notify(err.message, 'bad'); });
  }

  function saveText(text) {
    var t = String(text || '').trim();
    if (!t) return Promise.resolve([]);
    var e = Capture.fromText(t, { source: 'capture' });
    return saveThings({ entries: e ? [e] : [], blobs: [] });
  }

  function saveFiles(files) {
    var list = Array.prototype.slice.call(files || []);
    if (list.some(function (f) { return f.size > Schema.LARGE_MEDIA_BYTES; })) {
      notify('over 300 mb: this file takes a large share of the vault', '', 7000);
    }
    if (!list.length) return Promise.resolve([]);
    return Promise.all(list.map(function (f) {
      return Capture.fromFile(f, { source: 'capture' }).catch(function () { return null; });
    })).then(function (results) {
      var out = { entries: [], blobs: [], skipped: 0 };
      results.forEach(function (r) {
        if (!r) { out.skipped++; return; }
        out.entries.push(r.entry);
        out.blobs.push(r.blob);
      });
      return saveThings(out);
    });
  }

  function paintComposer() {
    addSave.disabled = !addField.value.trim();
    addEl.classList.toggle('has-text', !!addField.value.trim());
    /* grow with what you write, up to a point */
    addField.style.height = 'auto';
    addField.style.height = Math.min(addField.scrollHeight, phone() ? 260 : 320) + 'px';
  }

  function commitComposer() {
    var text = addField.value;
    if (!text.trim()) return;
    addField.value = '';
    paintComposer();
    try { sessionStorage.removeItem('closet.draft'); } catch (e) {}
    saveText(text).then(function (saved) {
      if (saved.length && addEl.classList.contains('is-sheet')) closeSheet();
    });
  }

  function openSheet() {
    if (!canSave()) return;
    $('addHint').textContent = 'paste a link or write a note. from another app, share it to closet.';
    addEl.hidden = false;
    addEl.classList.remove('is-tile');
    addEl.classList.add('is-sheet');
    document.body.appendChild(addEl);
    $('addScrim').hidden = false;
    document.documentElement.classList.add('has-sheet');
    requestAnimationFrame(function () {
      addEl.classList.add('is-open');
      addField.focus();
    });
  }

  function closeSheet() {
    $('addHint').textContent = 'paste a link, write a note, or drop a file. paste works anywhere.';
    addEl.classList.remove('is-open', 'is-sheet');
    $('addScrim').hidden = true;
    document.documentElement.classList.remove('has-sheet');
    addField.blur();
    placeComposer();
  }

  function focusComposer() {
    if (!canSave()) return;
    if (phone() || !composerInGrid()) { openSheet(); return; }
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    addField.focus();
  }

  function isBareUrl(text) { return Capture.isBareUrl(String(text || '').trim()); }

  function filesOf(dt) {
    var out = [];
    if (!dt) return out;
    if (dt.files && dt.files.length) return Array.prototype.slice.call(dt.files);
    var items = dt.items || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'file') {
        var f = items[i].getAsFile();
        if (f) out.push(f);
      }
    }
    return out;
  }

  function wireComposer() {
    /* Keep a half-written note across a reload. */
    try { addField.value = sessionStorage.getItem('closet.draft') || ''; } catch (e) {}
    var keepDraft = debounce(function () {
      try { sessionStorage.setItem('closet.draft', addField.value); } catch (e) {}
    }, 300);

    addField.addEventListener('input', function () { paintComposer(); keepDraft(); });
    addField.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); commitComposer(); }
      else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        if (addEl.classList.contains('is-sheet')) closeSheet(); else addField.blur();
      }
    });
    addSave.addEventListener('click', commitComposer);
    $('addCancel').addEventListener('click', function () {
      if (addEl.classList.contains('is-sheet')) closeSheet();
      else { addField.value = ''; paintComposer(); addField.blur(); }
    });
    $('addScrim').addEventListener('click', closeSheet);
    ['addFile', 'addCamera'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        var input = $(id);
        saveFiles(input.files).then(function (saved) {
          input.value = '';
          if (saved.length && addEl.classList.contains('is-sheet')) closeSheet();
        });
      });
    });
    /* What is typed so far, opened as a note to keep writing. */
    $('addWrite').addEventListener('click', function () {
      var text = addField.value;
      addField.value = '';
      paintComposer();
      try { sessionStorage.removeItem('closet.draft'); } catch (e) {}
      if (addEl.classList.contains('is-sheet')) closeSheet();
      newNote(text);
    });

    /* Phones have no ⌘V outside a text field: a button reads the
       clipboard instead, where the browser allows it. */
    var paste = $('addPaste');
    if (navigator.clipboard && navigator.clipboard.readText) {
      paste.hidden = false;
      paste.addEventListener('click', function () {
        readClipboard().then(function (r) {
          if (r.files.length) return saveFiles(r.files);
          if (r.text) return saveText(r.text);
          notify('the clipboard is empty', '', 2000);
          return [];
        }).then(function (saved) {
          if (saved && saved.length && addEl.classList.contains('is-sheet')) closeSheet();
        }).catch(function () { notify('the browser would not share the clipboard', 'bad'); });
      });
    }

    $('addBtn').addEventListener('click', focusComposer);
    $('fab').addEventListener('click', function () {
      if (addEl.classList.contains('is-sheet')) closeSheet(); else openSheet();
    });

    /* ---- paste anywhere: it is saved, no questions ---- */
    document.addEventListener('paste', function (ev) {
      if (!canSave()) return;
      var t = ev.target;
      var inComposer = t === addField;
      if (!inComposer && editing()) return;
      var files = filesOf(ev.clipboardData);
      if (files.length) {
        ev.preventDefault();
        saveFiles(files);
        return;
      }
      var text = ev.clipboardData ? ev.clipboardData.getData('text/plain') : '';
      if (!text || !text.trim()) return;
      if (inComposer) {
        /* A lone link into an empty composer is a save, not a draft. */
        if (!addField.value.trim() && isBareUrl(text)) {
          ev.preventDefault();
          saveText(text).then(function (s) { if (s.length && addEl.classList.contains('is-sheet')) closeSheet(); });
        }
        return;
      }
      ev.preventDefault();
      saveText(text);
    });

    /* ---- drop anywhere ---- */
    var depth = 0;
    var veil = $('dropVeil');
    function carries(ev) {
      var types = (ev.dataTransfer && ev.dataTransfer.types) || [];
      return Array.prototype.indexOf.call(types, 'Files') !== -1 ||
        Array.prototype.indexOf.call(types, 'text/uri-list') !== -1;
    }
    document.addEventListener('dragenter', function (ev) {
      if (!canSave() || !carries(ev)) return;
      ev.preventDefault();
      depth++;
      veil.hidden = false;
    });
    document.addEventListener('dragover', function (ev) {
      if (!canSave() || !carries(ev)) return;
      ev.preventDefault();
    });
    document.addEventListener('dragleave', function () {
      depth = Math.max(0, depth - 1);
      if (!depth) veil.hidden = true;
    });
    document.addEventListener('drop', function (ev) {
      if (!canSave()) return;
      var dragged = (ev.dataTransfer && ev.dataTransfer.types) || [];
      if (Array.prototype.indexOf.call(dragged, TILE_DRAG) !== -1) return;   /* a tile moved, not a save */
      depth = 0;
      veil.hidden = true;
      var files = filesOf(ev.dataTransfer);
      if (files.length) { ev.preventDefault(); saveFiles(files); return; }
      if (ev.target === addField) return;   /* text dropped into the field stays a draft */
      var uri = ev.dataTransfer && (ev.dataTransfer.getData('text/uri-list') || ev.dataTransfer.getData('text/plain'));
      if (uri) {
        ev.preventDefault();
        saveText(uri.split('\n').filter(function (l) { return l && l.charAt(0) !== '#'; })[0] || uri);
      }
    });
  }

  function readClipboard() {
    var C = navigator.clipboard;
    if (C.read) {
      return C.read().then(function (items) {
        var files = [];
        var jobs = items.map(function (item) {
          var img = item.types.filter(function (t) { return /^image\//.test(t); })[0];
          if (img) {
            return item.getType(img).then(function (blob) {
              var ext = img.split('/')[1].replace('jpeg', 'jpg');
              files.push(new File([blob], 'pasted-' + Date.now() + '.' + ext, { type: img }));
            });
          }
          return null;
        });
        return Promise.all(jobs).then(function () {
          if (files.length) return { files: files, text: '' };
          return C.readText().then(function (text) { return { files: [], text: text }; });
        });
      }).catch(function () {
        return C.readText().then(function (text) { return { files: [], text: text }; });
      });
    }
    return C.readText().then(function (text) { return { files: [], text: text }; });
  }

  /* ==============================================================
     editing: signed in only. Every change lands in IndexedDB at
     once, marked dirty, and is pushed a moment later; lib/vault.js
     decides which repo gets what.
     ============================================================== */

  /* The entry as IndexedDB should hold it: no wall bookkeeping, but
     the sync flags kept. */
  function storable(entry) {
    var out = {};
    Object.keys(entry).forEach(function (k) {
      if (k === '__uid' || k === '__index') return;
      out[k] = entry[k];
    });
    return out;
  }

  function canEdit() { return state.signedIn && state.store; }

  /* Change one entry: `fn` mutates it. Saved locally, then pushed. */
  function updateEntry(entry, fn) {
    if (!canEdit()) return Promise.reject(new Error('sign in to edit'));
    Store.persist().then(paintSync);
    fn(entry);
    Schema.normalise(entry);
    entry.updated = Schema.nowIso();
    entry.__dirty = true;
    Query.forget(entry);
    return Store.entries.put(storable(entry)).then(function () {
      countFacets();
      refresh({ keepScroll: true });
      schedulePush();
      return entry;
    });
  }

  function deleteEntry(entry) {
    if (!canEdit()) return Promise.reject(new Error('sign in to delete'));
    /* Your note on it goes with it. */
    var on = Notes ? Notes.annotationPath(entry.id) : '';
    var dropNote = on && state.annotated.has(entry.id)
      ? Vault.removeLater([on]).then(function () { state.annotated.delete(entry.id); })
      : Promise.resolve();
    if (on && Store) Store.blobs.remove(on).catch(function () {});
    return dropNote.then(function () { return Vault.remove(storable(entry)); }).then(function () {
      setEntries(state.entries.filter(function (e) { return e !== entry; }));
      if (state.activeUid === entry.__uid) state.activeUid = null;
      countFacets();
      refresh({ keepScroll: true });
      schedulePush();
    });
  }

  /* ---------------- sync ---------------- */

  var sync = { running: false, busy: false, again: '', error: null, last: null, checked: null, timer: null, files: 0, checkingFiles: false };

  function schedulePush(wait) {
    if (!state.signedIn) { paintSync(); return; }
    clearTimeout(sync.timer);
    sync.timer = setTimeout(function () { runSync('push'); }, wait || 1500);
    paintSync();
  }

  /* An automatic check is quiet until it finds something to pull or
     push. Only saves and manual requests need another pass queued. */
  function runSync(kind) {
    if (!state.signedIn || !Vault) return Promise.resolve();
    if (sync.running) {
      if (kind === 'sync' || (kind === 'push' && !sync.again)) sync.again = kind;
      return Promise.resolve();
    }
    if (navigator.onLine === false) { paintSync(); return Promise.resolve(); }

    sync.running = true;
    if (kind !== 'push') sync.checked = Date.now();
    function start() {
      sync.busy = true;
      sync.error = null;
      paintSync();
    }

    var pulled = false;
    var job = kind === 'push' ? Vault.pendingWork().then(function (pending) {
      if (!pending.push) return null;
      start();
      return Vault.push().then(function (pushed) { return { pushed: pushed, changed: true }; });
    }) : Vault.sync({ changedOnly: kind === 'auto', scope: 'canvas', onWork: start });

    return job.then(function (r) {
      if (!r || !r.changed) return null;
      sync.last = Date.now();
      pulled = !!r.pulled;
      if (r.pushed && r.pushed.conflicts) {
        notify(r.pushed.conflicts === 1
          ? 'a note changed elsewhere too: both versions kept'
          : r.pushed.conflicts + ' notes changed elsewhere too: both versions kept', '', 7000);
      }
      if (pulled) {
        if (Similar) Similar.reset();
        state.fulltext = null;
        /* Spaces and lists came with the pull: chips follow. */
        var P = Panels();
        if (P && P.reloadSpaces) P.reloadSpaces();
      }
      return reloadFromStore();
    }).then(function () {
      if (!pulled || !Inbox) return null;
      return Inbox.ingest().then(function (made) {
        if (!made.length) return null;
        made.forEach(function (e) { state.fresh.add(e.id); });
        notify(made.length === 1 ? 'saved 1 thing from your inbox' : 'saved ' + made.length + ' things from your inbox', 'ok', 4000);
        if (!sync.again) sync.again = 'push';
        return reloadFromStore();
      }).catch(function (err) { console.warn('[closet] inbox', err); });
    }).then(function () {
      if (pulled) return loadNoteState(true);
    }).then(function () {
      if (pulled && Offline) warmOffline();
      if (pulled) warmNotes();
    }).catch(function (err) {
      if (sync.busy || kind !== 'auto') sync.error = err;
      console.warn('[closet] sync failed', err);
    }).then(function () {
      sync.running = false;
      sync.busy = false;
      paintSync();
      var again = sync.again;
      sync.again = '';
      if (again) return runSync(again);
    });
  }

  /* The installed app's icon counts what has not reached GitHub. */
  var badged = -1;
  function paintBadge(n) {
    if (!appMode || !navigator.setAppBadge || n === badged) return;
    badged = n;
    (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(function () {});
  }

  function paintSync() {
    var P = Panels();
    if (!P || !P.paintSync) return;
    var now = syncState();
    P.paintSync(now);
    paintBadge(now.signedIn ? now.dirty : 0);
    if (!state.store || !Vault || sync.checkingFiles) return;
    sync.checkingFiles = true;
    Vault.pendingFiles().then(function (count) {
      sync.files = count;
      var later = syncState();
      P.paintSync(later);
      paintBadge(later.signedIn ? later.dirty : 0);
    }).catch(function () {}).then(function () { sync.checkingFiles = false; });
  }

  function syncState() {
    var dirty = state.entries.filter(function (e) { return e.__dirty && !e.__draft; }).length;
    return {
      signedIn: state.signedIn,
      app: appMode,
      store: state.store,
      vault: state.signedIn && Vault ? Vault.config().vault : '',
      busy: sync.busy,
      error: sync.error,
      dirty: dirty + sync.files,
      storageUnprotected: state.store && Store.persistent() === false,
      offline: navigator.onLine === false,
      last: sync.last
    };
  }

  /* A #entry-id link followed from inside the page (or typed into the
     address bar) opens that entry, as it does on load. */
  window.addEventListener('hashchange', function () {
    var id = decodeURIComponent(location.hash.replace(/^#/, ''));
    var P = Panels();
    if (!id || !P || (P.isOpen() && P.current && P.current() === id)) return;
    var target = state.entries.find(function (e) { return e.id === id; });
    if (target) openEntry(target, { fromHash: true });
  });

  /* Reconnect can flush the outbox without pulling an unchanged archive. */
  window.addEventListener('online', function () { sync.error = null; if (state.signedIn) runSync('auto'); else paintSync(); });
  window.addEventListener('offline', paintSync);

  /* Coming back to the app after a while: catch up with CI. */
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible' || !state.signedIn) return;
    if (!sync.checked || Date.now() - sync.checked > 5 * 60 * 1000) runSync('auto');
  });

  /* ==============================================================
     status overlay
     ============================================================== */

  function showStatus(kind, detail) {
    delete statusEl.dataset.offer;
    if (!kind) { statusEl.hidden = true; return; }
    statusEl.hidden = false;
    statusBtn.hidden = true;

    if (kind === 'loading') {
      statusLine.textContent = 'opening the closet';
      statusNote.textContent = '';
    } else if (kind === 'empty') {
      statusLine.textContent = 'nothing here';
      var why = emptyReason();
      statusNote.textContent = why || (state.query.trim()
        ? 'nothing matches “' + state.query.trim() + '”' + (state.tags.length ? ' with ' + (state.tags.length > 1 ? 'those tags' : 'that tag') : '') + '.'
        : 'nothing carries ' + (state.tags.length > 1 ? 'any of those tags.' : 'that tag.'));
      statusBtn.hidden = false;
      statusBtn.textContent = 'show everything';
      /* No word matched: offer to look by meaning (a one-off download). */
      if (Meaning && Meaning.supported() && !Meaning.wanted() && plainWords(state.query)) {
        statusNote.textContent += ' look for things that mean it instead? it downloads the search model once (' + Meaning.SIZE_MB + ' MB).';
        statusBtn.textContent = 'search by meaning';
        statusEl.dataset.offer = 'meaning';
      } else if (Meaning && Meaning.wanted() && plainWords(state.query) && !state.meaning) {
        statusNote.textContent = 'looking by meaning…';
      }
    } else if (kind === 'void') {
      statusLine.textContent = 'the closet is empty';
      statusNote.textContent = canSave() ? 'paste a link, or tap + to save something.' : 'nothing has been published yet.';
    } else if (kind === 'error') {
      statusLine.textContent = 'could not read entries.json';
      statusNote.textContent = detail || 'check the file and reload.';
      statusBtn.hidden = false;
      statusBtn.textContent = 'retry';
    }
    statusEl.dataset.kind = kind;
  }

  statusBtn.addEventListener('click', function () {
    if (statusEl.dataset.kind === 'error') { location.reload(); return; }
    if (statusEl.dataset.offer === 'meaning') {
      delete statusEl.dataset.offer;
      setMeaning(true);
      return;
    }
    state.tags = [];
    setQuery('', { now: true });
  });

  /* ==============================================================
     url state: shareable filters, and a link to one entry
     ============================================================== */

  function syncUrl() {
    var p = new URLSearchParams();
    if (state.tags.length) p.set('tag', state.tags.join(','));
    if (state.view !== 'grid') p.set('view', state.view);
    if (state.sort !== 'newest') p.set('sort', state.sort);
    if (state.query.trim()) p.set('q', state.query.trim());
    if (new URLSearchParams(location.search).get('app') === '1') p.set('app', '1');
    var qs = p.toString();
    history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  }

  function readUrl() {
    var p = new URLSearchParams(location.search);
    var tag = p.get('tag');
    if (tag) state.tags = tag.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var view = p.get('view');
    /* `compact` was the old catalogue view; the list replaces it. */
    if (view === 'compact') view = 'list';
    if (VIEWS.indexOf(view) !== -1) state.view = view;
    else {
      try { var v = localStorage.getItem('closet.view'); if (VIEWS.indexOf(v) !== -1) state.view = v; } catch (e) {}
    }
    var sort = p.get('sort');
    if (SORTS.indexOf(sort) !== -1) state.sort = sort;
    var q = p.get('q');
    if (q) { state.query = q; qInput.value = q; qClear.hidden = false; }
  }

  /* ==============================================================
     chrome
     ============================================================== */

  function paintSegs() {
    /* The button shows the view it switches to. */
    var vb = $('viewBtn');
    if (vb) {
      var other = state.view === 'grid' ? 'list' : 'grid';
      vb.dataset.to = other;
      vb.title = other + ' view (v)';
      vb.setAttribute('aria-label', other + ' view');
    }
    var theme = document.documentElement.dataset.theme || 'auto';
    var meaning = Meaning && Meaning.wanted() ? 'on' : 'off';
    [['#viewSeg', 'view', state.view], ['#sortSeg', 'sort', state.sort], ['#themeSeg', 'theme', theme], ['#meaningSeg', 'meaning', meaning]]
      .forEach(function (s) {
        document.querySelectorAll(s[0] + ' button').forEach(function (b) {
          var on = b.dataset[s[1]] === s[2];
          b.classList.toggle('is-on', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      });
  }

  function setMeaning(on) {
    if (!Meaning) return;
    Meaning.want(on);
    state.meaning = null;
    paintSegs();
    if (!on) { refresh({ keepScroll: true }); return; }
    notify('loading the search model, once (' + Meaning.SIZE_MB + ' MB)…', '', 8000);
    Meaning.load().then(function () {
      notify('search by meaning is on', 'ok', 2500);
      refresh({ keepScroll: true });
    }).catch(function (err) {
      Meaning.want(false);
      paintSegs();
      notify('the search model did not load: ' + (err.message || err), 'bad', 6000);
    });
  }

  function setView(v) {
    if (VIEWS.indexOf(v) === -1 || v === state.view) return;
    state.view = v;
    try { localStorage.setItem('closet.view', v); } catch (e) {}
    paintSegs();
    refresh({ keepScroll: false });
  }

  function setTheme(t) {
    var root = document.documentElement;
    if (t === 'light' || t === 'dark') root.dataset.theme = t;
    else delete root.dataset.theme;
    try {
      if (t === 'auto') localStorage.removeItem('closet.theme');
      else localStorage.setItem('closet.theme', t);
    } catch (e) {}
    /* The browser chrome follows the page, not just the system. */
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    metas.forEach(function (m) {
      if (t === 'auto') {
        m.media = m.content === '#0d0d0f' ? '(prefers-color-scheme: dark)' : '(prefers-color-scheme: light)';
      } else {
        m.media = m.content === (t === 'dark' ? '#0d0d0f' : '#f4f3ef') ? 'all' : 'not all';
      }
    });
    paintSegs();
  }

  function toggleMenu(force) {
    var open = force != null ? force : menuEl.hidden;
    menuEl.hidden = !open;
    menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    menuBtn.classList.toggle('is-on', open);
    if (open) {
      var connect = $('menuConnect');
      connect.textContent = state.signedIn ? 'sync settings' : 'sign in & sync';
      if (sheetEl.hidden === false) toggleSheet(false);
    }
  }

  function toggleSheet(force) {
    var open = force != null ? force : sheetEl.hidden;
    sheetEl.hidden = !open;
    if (open) toggleMenu(false);
  }

  function wireChrome() {
    document.querySelectorAll('#viewSeg button').forEach(function (b) {
      b.addEventListener('click', function () { setView(b.dataset.view); });
    });
    $('viewBtn').addEventListener('click', function () { setView(state.view === 'grid' ? 'list' : 'grid'); });
    document.querySelectorAll('#sortSeg button').forEach(function (b) {
      b.addEventListener('click', function () {
        state.sort = b.dataset.sort;
        paintSegs();
        refresh();
      });
    });
    document.querySelectorAll('#themeSeg button').forEach(function (b) {
      b.addEventListener('click', function () { setTheme(b.dataset.theme); });
    });
    document.querySelectorAll('#meaningSeg button').forEach(function (b) {
      b.addEventListener('click', function () { setMeaning(b.dataset.meaning === 'on'); });
    });
    if (!Meaning || !Meaning.supported()) $('meaningGroup').hidden = true;
    $('importBtn').addEventListener('click', function () {
      toggleMenu(false);
      if (!canSave()) { notify('sign in to import', 'bad'); return; }
      $('importFile').click();
    });
    $('importFile').addEventListener('change', function () {
      var f = $('importFile').files[0];
      $('importFile').value = '';
      if (f) startImport(f);
    });
    $('importCancel').addEventListener('click', function () { $('importDlg').hidden = true; pendingImport = null; });
    $('importGo').addEventListener('click', runImport);

    menuBtn.addEventListener('click', function (ev) { ev.stopPropagation(); toggleMenu(); });
    document.addEventListener('click', function (ev) {
      if (!menuEl.hidden && !menuEl.contains(ev.target) && ev.target !== menuBtn) toggleMenu(false);
    });
    $('helpBtn').addEventListener('click', function () { toggleSheet(true); });
    $('offlineBtn').addEventListener('click', function () {
      toggleMenu(false);
      var P = Panels();
      if (P && P.openOffline) P.openOffline();
    });
    $('sheetClose').addEventListener('click', function () { toggleSheet(false); });

    qInput.addEventListener('input', function (e) { setQuery(e.target.value); });
    qInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        qInput.blur();
        /* Enter opens the best match when there is exactly one. */
        if (state.visible.length === 1) openEntry(state.visible[0]);
        else if (state.visible.length) setActive(state.visible[0].__uid, true);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        qInput.blur();
        if (state.visible.length) setActive(state.visible[0].__uid, true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (qInput.value) setQuery('', { now: true });
        else qInput.blur();
      }
    });
    qClear.addEventListener('click', function () { setQuery('', { now: true }); qInput.focus(); });

    /* One listener for every tile and row: open it, or, with shift
       or ⌘ held or anything already chosen, choose it. */
    function onPick(ev) {
      var node = ev.target.closest('.tile, .row');
      if (!node || !node.dataset.uid) return;
      var entry = byUid(node.dataset.uid);
      if (!entry) return;
      if (canEdit() && (ev.shiftKey || ev.metaKey || ev.ctrlKey || sel.ids.size)) {
        ev.preventDefault();
        toggleChosen(entry);
        return;
      }
      openEntry(entry);
    }
    colsEl.addEventListener('click', onPick);
    listEl.addEventListener('click', onPick);
    /* A shift-click chooses; it should not also select text. */
    [colsEl, listEl].forEach(function (host) {
      host.addEventListener('mousedown', function (ev) {
        if (ev.shiftKey && canEdit() && ev.target.closest('.tile, .row')) ev.preventDefault();
      });
    });

    /* The column count follows the width; nothing else needs a redraw. */
    var lastW = 0;
    var onResize = debounce(function () {
      var w = wallEl.clientWidth;
      if (!w || w === lastW) return;
      lastW = w;
      if (state.view === 'grid' && columnCount() !== wall.n) refresh({ keepScroll: true });
      else placeComposer();
    }, 120);
    if (window.ResizeObserver) new ResizeObserver(onResize).observe(wallEl);
    window.addEventListener('resize', onResize);

    var onPhoneChange = function () {
      if (addEl.classList.contains('is-sheet') && !phone()) closeSheet();
      refresh({ keepScroll: true });
    };
    if (phoneQuery.addEventListener) phoneQuery.addEventListener('change', onPhoneChange);
    else if (phoneQuery.addListener) phoneQuery.addListener(onPhoneChange);

    /* The header gets a hairline once the wall scrolls under it. */
    var top = $('top');
    var onScroll = function () { top.classList.toggle('is-scrolled', window.scrollY > 4); };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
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

  function byUid(uid) {
    return state.visible.find(function (e) { return e.__uid === uid; }) ||
      state.entries.find(function (e) { return e.__uid === uid; }) || null;
  }

  function nodeOf(uid) {
    var held = wall.els.get(uid);
    if (!held) return null;
    return state.view === 'grid' ? held.tile : held.row;
  }

  function setActive(uid, scroll) {
    var prev = state.activeUid && nodeOf(state.activeUid);
    if (prev) prev.classList.remove('is-active');
    state.activeUid = uid;
    var i = state.visible.findIndex(function (e) { return e.__uid === uid; });
    if (i !== -1) drawThrough(i);
    var next = uid && nodeOf(uid);
    if (next) {
      next.classList.add('is-active');
      if (scroll) {
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
      }
    }
  }

  /* Arrow keys move to the nearest tile in that direction, by where
     the tiles actually sit on screen. */
  function stepFocus(dir) {
    if (!state.visible.length) return;
    var cur = state.activeUid && nodeOf(state.activeUid);
    if (!cur || !cur.isConnected) {
      /* start with the first tile that is on screen */
      var first = state.visible.slice(0, wall.drawn).find(function (e) {
        var n = nodeOf(e.__uid);
        if (!n || !n.isConnected) return false;
        var r = n.getBoundingClientRect();
        return r.bottom > 80 && r.top < window.innerHeight;
      }) || state.visible[0];
      setActive(first.__uid, true);
      return;
    }
    if (state.view === 'list') {
      var i = state.visible.findIndex(function (e) { return e.__uid === state.activeUid; });
      var j = clamp(i + (dir === 'down' || dir === 'right' ? 1 : -1), 0, state.visible.length - 1);
      setActive(state.visible[j].__uid, true);
      return;
    }
    if (dir === 'down') drawThrough(wall.drawn);
    var a = cur.getBoundingClientRect();
    var cx = a.left + a.width / 2, cy = a.top + a.height / 2;
    var vec = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[dir];
    var best = null, bestScore = Infinity;
    state.visible.slice(0, wall.drawn).forEach(function (e) {
      if (e.__uid === state.activeUid) return;
      var n = nodeOf(e.__uid);
      if (!n || !n.isConnected) return;
      var r = n.getBoundingClientRect();
      var dx = r.left + r.width / 2 - cx;
      var dy = r.top + r.height / 2 - cy;
      if (dx * vec[0] + dy * vec[1] <= 4) return;
      var off = vec[0] !== 0 ? Math.abs(dy) : Math.abs(dx);
      var score = Math.hypot(dx, dy) + off * 2;
      if (score < bestScore) { bestScore = score; best = e.__uid; }
    });
    if (best) setActive(best, true);
  }

  function openEntry(entry, opts) {
    var P = Panels();
    if (!P || !entry) return;
    setActive(entry.__uid, false);
    P.open(entry, opts);
  }

  function focusSearch(seed) {
    toggleMenu(false);
    qInput.focus();
    if (seed) setQuery(seed);
    else qInput.select();
  }

  window.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || e.metaKey;
    var P1 = Panels();
    if (P1 && P1.isOpen()) return;   /* the open entry has the keys */

    if (mod && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); focusSearch(); return; }

    if (e.key === 'Escape') {
      if (!menuEl.hidden) { toggleMenu(false); return; }
      if (!editing() && clearChosen()) return;
      if (!sheetEl.hidden) { toggleSheet(false); return; }
      if (P1 && P1.offlineOpen && P1.offlineOpen()) { P1.closeOffline(); return; }
      if (addEl.classList.contains('is-sheet')) { closeSheet(); return; }
      if (qInput.value) { setQuery('', { now: true }); qInput.blur(); return; }
      if (state.tags.length) { state.tags = []; refresh(); return; }
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      return;
    }

    if (e.altKey && !editing() && /^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
      if (nudgeInList(e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1)) { e.preventDefault(); return; }
    }
    if (mod && (e.key === 'a' || e.key === 'A') && !editing() && canEdit() && state.visible.length) {
      e.preventDefault();
      ACTS.all();
      return;
    }

    if (editing() || mod || e.altKey) return;

    switch (e.key) {
      case 'ArrowLeft':  e.preventDefault(); stepFocus('left');  return;
      case 'ArrowRight': e.preventDefault(); stepFocus('right'); return;
      case 'ArrowUp':    e.preventDefault(); stepFocus('up');    return;
      case 'ArrowDown':  e.preventDefault(); stepFocus('down');  return;
      case 'Enter': case ' ': {
        var held = state.activeUid && byUid(state.activeUid);
        var node = e.target.closest && e.target.closest('.tile, .row');
        if (held && (node || e.target === document.body)) { e.preventDefault(); openEntry(held); }
        return;
      }
      case '/': e.preventDefault(); focusSearch(); return;
      case '?': e.preventDefault(); toggleSheet(); return;
    }
    if (e.key === 'n' && canSave()) { e.preventDefault(); focusComposer(); return; }
    if (e.key === 'w' && canEdit()) { e.preventDefault(); newNote(''); return; }
    if (e.key === 'r') { e.preventDefault(); var P = Panels(); if (P) P.resurface(); return; }
    if (e.key === 'v') { e.preventDefault(); setView(state.view === 'grid' ? 'list' : 'grid'); return; }

    /* Type anywhere to search. */
    if (e.key.length === 1 && /\S/.test(e.key)) {
      e.preventDefault();
      focusSearch(e.key);
    }
  });

  /* ==============================================================
     where the entries come from
       signed out   the published entries.json, plus anything saved
                    in this browser that has not been pushed
       signed in    the local copy in IndexedDB at once, then a pull
                    of both repos (lib/vault.js), merged in
     ============================================================== */

  function fetchSite() {
    return window.ClosetArchive.fetch('./').then(function (snapshot) {
      var rows = snapshot.rows;
      rows.forEach(function (e, i) { Schema.normalise(e, i); });
      return rows;
    });
  }

  function storeUsable() {
    if (!Store || !window.indexedDB) return Promise.resolve(false);
    return Store.open().then(function () { return true; }).catch(function () { return false; });
  }

  /* The archive has no order of its own: oldest kept first, the
     same on every device (Schema.byTime). */
  function readStore() {
    return Store.entries.all().then(function (all) {
      var live = all.filter(function (e) { return !e.__deleted; });
      live.forEach(function (e, i) { Schema.normalise(e, i); });
      return live.sort(Schema.byTime);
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

  /* Replace the archive with `list`. Unchanged entries keep their
     objects (and so their tiles); changed ones get drawn afresh the
     next time they are shown. */
  function setEntries(list) {
    var old = new Map(state.entries.map(function (e) { return [e.id, e]; }));
    var used = new Set();
    var next = list.map(function (e, i) {
      var uid = e.id;
      if (used.has(uid)) uid = e.id + '~' + i;
      used.add(uid);
      var prev = old.get(e.id);
      if (prev && prev !== e && prev.__uid === uid && signature(prev) === signature(e)) {
        prev.__index = i;
        return prev;
      }
      e.__uid = uid;
      e.__index = i;
      return e;
    });
    /* Tiles of entries that are gone. */
    var live = new Set(next.map(function (e) { return e.__uid; }));
    wall.els.forEach(function (_, uid) { if (!live.has(uid)) wall.els.delete(uid); });
    state.entries = next;
    state.highlights = Schema.highlights(next);
    state.backlinks = null;
    linkResolver = null;
  }

  /* ==============================================================
     notes
     ============================================================== */

  var linkResolver = null;
  function resolver() {
    if (!linkResolver && Notes) linkResolver = Notes.resolver(state.entries);
    return linkResolver;
  }

  /* Which notes exist and what notes on entries link to: from the
     last pull, plus CI's index/notes.json (vault) when `fresh`. */
  function loadNoteState(fresh) {
    if (!state.store || !Notes) return Promise.resolve();
    return Promise.all([
      Store.meta.get('noteFiles', {}),
      Store.meta.get('notesIndex', null),
      Store.meta.get('annotationLinks', {})
    ]).then(function (r) {
      state.noteFiles = r[0] || {};
      state.noteIndex = r[1];
      state.localLinks = r[2] || {};
      var before = state.annotated.size;
      state.annotated = new Set(Object.keys(state.noteFiles).map(Notes.annotationOf).filter(Boolean));
      return Store.blobs.all().then(function (rows) {
        rows.forEach(function (b) { var id = Notes.annotationOf(b.path); if (id) state.annotated.add(id); });
      }).then(function () {
        state.backlinks = null;
        if (state.annotated.size !== before) refresh({ keepScroll: true, top: false });
        if (!fresh || !state.signedIn || !Vault.config().vault) return null;
        return Vault.readPrivate('index/notes.json').then(function (blob) {
          return blob ? blob.text() : null;
        }).then(function (text) {
          if (!text) return null;
          state.noteIndex = JSON.parse(text);
          state.backlinks = null;
          return Store.meta.set('notesIndex', state.noteIndex);
        }).catch(function (err) { console.warn('[closet] no notes index', err); });
      });
    });
  }

  /* target id → [{ id, on }]: what links here. `on` marks your note
     on that entry rather than the entry itself. */
  function backlinks(id) {
    if (!state.backlinks) {
      var map = new Map();
      var add = function (to, from, on) {
        if (!to || to === from) return;
        if (!map.has(to)) map.set(to, []);
        var list = map.get(to);
        if (!list.some(function (x) { return x.id === from && x.on === on; })) list.push({ id: from, on: on });
      };
      var resolve = resolver();
      state.entries.forEach(function (e) {
        var d = e.derived || {};
        (d.links || []).forEach(function (to) { add(to, e.id, false); });
        if (!e.note && e.text && e.text.indexOf('[[') !== -1 && Notes) {
          Notes.linkIds(e.text, resolve).forEach(function (to) { add(to, e.id, false); });
        }
      });
      var ann = Object.assign({}, (state.noteIndex && state.noteIndex.annotations) || {});
      Object.keys(state.localLinks).forEach(function (k) { ann[k] = { links: state.localLinks[k] }; });
      Object.keys(ann).forEach(function (from) {
        if (!state.annotated.has(from)) return;
        (ann[from].links || []).forEach(function (to) { add(to, from, true); });
      });
      state.backlinks = map;
    }
    return state.backlinks.get(id) || [];
  }

  /* A note on an entry was written or cleared here. */
  function annotationSaved(id, text) {
    if (!Notes) return Promise.resolve();
    Store.persist().then(paintSync);
    if (text) state.annotated.add(id); else state.annotated.delete(id);
    state.localLinks[id] = text ? Notes.linkIds(text, resolver()) : [];
    state.backlinks = null;
    return Store.meta.set('annotationLinks', state.localLinks).then(function () {
      refresh({ keepScroll: true, top: false });
      schedulePush();
    });
  }

  /* The newest notes, read ahead so they open with no connection. */
  function warmNotes() {
    if (!Notes || !state.signedIn || !Vault.config().vault) return;
    var list = state.entries.filter(function (e) { return e.note; })
      .sort(function (a, b) { return String(b.updated || '').localeCompare(String(a.updated || '')); })
      .slice(0, 20).map(function (e) { return e.note; });
    Object.keys(state.noteFiles).filter(function (p) { return Notes.isAnnotation(p); }).slice(0, 40)
      .forEach(function (p) { list.push(p); });
    list.reduce(function (chain, p) {
      return chain.then(function (go) {
        if (!go) return false;
        return Notes.read(p, { prefetch: true }).then(function () { return true; }, function () { return false; });
      });
    }, Promise.resolve(true));
  }

  /* A new note, open to write in. It is kept only once something is
     written in it (an empty one is dropped when closed). */
  function newNote(text) {
    if (!canEdit()) { notify('sign in to write notes', 'bad'); return; }
    var now = Schema.nowIso();
    var body = String(text || '');
    var entry = {
      id: Capture.makeId(body.trim() ? body.split('\n')[0].replace(/^#+\s*/, '') : 'note'),
      title: '',
      text: body,
      tags: [],
      public: false,
      created: now,
      updated: now,
      source: 'canvas',
      derived: { kind: 'note' },
      __dirty: true,
      __draft: !body.trim()
    };
    Store.entries.put(storable(entry)).then(function () {
      state.fresh.add(entry.id);
      setEntries(state.entries.concat([entry]));
      countFacets();
      refresh({ keepScroll: true, top: false });
      openEntry(entry, { write: true, body: body });
      if (body.trim()) schedulePush(4000);
    });
  }

  /* Closing an empty new note: it was never anything. */
  function dropDraft(entry) {
    if (!entry || !entry.__draft) return Promise.resolve(false);
    return Store.entries.remove(entry.id).then(function () {
      setEntries(state.entries.filter(function (e) { return e.id !== entry.id; }));
      countFacets();
      refresh({ keepScroll: true, top: false });
      return true;
    });
  }

  /* ==============================================================
     import (lib/import.js)
     ============================================================== */

  var pendingImport = null;

  function startImport(file) {
    Import.read(file).then(function (got) {
      var plan = Import.plan(got.items, state.entries, got.format);
      pendingImport = { plan: plan, label: got.label };
      var n = plan.entries.length;
      $('importTitle').textContent = n
        ? 'import ' + n.toLocaleString() + (n === 1 ? ' thing' : ' things') + ' from ' + got.label
        : 'nothing new in that file';
      var bits = [];
      if (plan.skipped) bits.push(plan.skipped.toLocaleString() + ' already here or empty, skipped');
      if (plan.notes.length) {
        bits.push(Vault.config().vault
          ? plan.notes.length + ' with your notes, kept as notes on them'
          : plan.notes.length + ' notes left behind: there is no vault to keep them');
      }
      bits.push('they keep the dates they were first saved, and stay private.');
      if (n > 20) {
        bits.push('CI then reads each one: with the Claude key that is about $' +
          Math.max(0.01, n * 0.0002).toFixed(2) + ', over ' + Math.max(1, Math.ceil(n / 400)) + ' run' + (n > 400 ? 's' : '') + '.');
      }
      $('importNote').textContent = bits.join(' · ');
      $('importGo').hidden = !n;
      $('importDlg').hidden = false;
      $('importGo').focus();
    }).catch(function (err) { notify(err.message || 'could not read that file', 'bad', 6000); });
  }

  function runImport() {
    var job = pendingImport;
    pendingImport = null;
    $('importDlg').hidden = true;
    if (!job || !job.plan.entries.length) return;
    var plan = job.plan;
    var keepNotes = Notes && Vault.config().vault;
    Store.persist().then(paintSync);
    notify('importing ' + plan.entries.length.toLocaleString() + '…', '', 4000);
    var batches = [];
    for (var i = 0; i < plan.entries.length; i += 250) batches.push(plan.entries.slice(i, i + 250));
    batches.reduce(function (chain, batch) {
      return chain.then(function () { return Capture.save(batch, []); });
    }, Promise.resolve()).then(function () {
      if (!keepNotes || !plan.notes.length) return null;
      return plan.notes.reduce(function (chain, n) {
        return chain.then(function () { return Notes.write(Notes.annotationPath(n.id), n.text); });
      }, Promise.resolve());
    }).then(function () {
      return reloadFromStore();
    }).then(function () {
      return loadNoteState(false);
    }).then(function () {
      schedulePush(1500);
      notify('imported ' + plan.entries.length.toLocaleString() + ' from ' + job.label, 'ok', 5000);
    }).catch(function (err) { notify(err.message || 'the import stopped', 'bad', 6000); });
  }

  function reloadFromStore() {
    if (!state.store) return Promise.resolve();
    return readStore().then(function (list) {
      setEntries(list);
      countFacets();
      refresh({ keepScroll: true });
      paintSync();
    });
  }

  /* The pinned space opens first, unless the address already says
     what to show. */
  function applyPinnedSpace() {
    var P = Panels();
    if (!P || !P.pinnedSpace || state.query || state.tags.length || location.hash) return Promise.resolve();
    return P.pinnedSpace().then(function (space) {
      if (space) { state.query = space.query; qInput.value = space.query; qClear.hidden = false; }
    }).catch(function () {});
  }

  async function init() {
    var asked = new URLSearchParams(location.search);
    showStatus('loading');
    wireChrome();
    buildSelectBar();
    wireArranging();
    wireComposer();
    watchMore();
    readUrl();
    setTheme(document.documentElement.dataset.theme || 'auto');
    paintSegs();

    state.store = await storeUsable();
    state.signedIn = !!(state.store && Vault && Vault.signedIn());
    if (state.store) Store.checkPersistence().then(paintSync);
    document.documentElement.classList.toggle('is-signed-in', state.signedIn);
    $('offlineBtn').hidden = !(state.signedIn && Offline && Vault.config().vault);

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
    countFacets();
    if (state.signedIn) await loadNoteState(false);
    await applyPinnedSpace();
    showStatus(null);
    refresh({ top: false });
    paintComposer();
    paintSync();

    /* #some-entry-id opens that entry. */
    var hash = decodeURIComponent(location.hash.replace(/^#/, ''));
    if (hash) {
      var target = state.entries.find(function (e) { return e.id === hash; });
      if (target) openEntry(target);
    }

    /* The app icon's long-press shortcuts (manifest.webmanifest),
       read before syncUrl() dropped them from the address bar. */
    if (!hash && asked.get('add') === '1' && canSave()) requestAnimationFrame(focusComposer);
    else if (!hash && asked.get('resurface') === '1') {
      var P0 = Panels();
      if (P0) P0.resurface();
    }

    /* Late-loading fonts change every note's height. */
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        if (state.view === 'grid' && wall.drawn <= PAGE) refresh({ keepScroll: true });
      });
    }

    /* Which archived articles this device already holds; their tiles
       say so. */
    if (state.signedIn && Offline) {
      var idIndex = { of: null, map: null };
      Offline.configure({
        match: function (q) { return Query.run(q, state.entries, { similar: similarMap }).entries; },
        byId: function (id) {
          if (idIndex.of !== state.entries) {
            idIndex = { of: state.entries, map: new Map() };
            state.entries.forEach(function (e) { idIndex.map.set(e.id, e); });
          }
          return idIndex.map.get(id) || null;
        },
        group: function (e) { return e.group ? state.groups.get(e.group) || null : null; },
        spaces: function () { var P1 = Panels(); return P1 && P1.spaces ? P1.spaces() : []; },
        annotated: function (id) { return state.annotated.has(id); }
      });
      Query.useOffline(function (e) { return Offline.readable(e); });
      var offlineTimer = null;
      Offline.onChange(function () {
        clearTimeout(offlineTimer);
        offlineTimer = setTimeout(function () { refresh({ keepScroll: true }); }, 400);
      });
      Offline.ready();
    }

    /* Signed in: what the repos hold now, both of them. */
    if (state.signedIn) runSync('auto');
  }

  /* What panels.js works through. */
  window.ClosetCanvas = {
    entries: function () { return state.entries; },
    visible: function () { return state.visible; },
    byId: function (id) { return state.entries.find(function (e) { return e.id === id; }) || null; },
    /* The members of the group an entry is in, in order, or null. */
    group: function (entry) { return entry && entry.group ? state.groups.get(entry.group) || null : null; },
    query: function () { return state.query; },
    setQuery: function (q) { setQuery(q, { now: true }); },
    toggleTag: function (t) { state.tags = [t]; setQuery('', { now: true }); },
    clearFilters: function () { state.tags = []; setQuery('', { now: true }); },
    showSimilar: showSimilar,
    setActive: setActive,
    open: openEntry,
    update: updateEntry,
    remove: deleteEntry,
    keep: keepQuietly,
    canEdit: canEdit,
    canSave: canSave,
    refresh: function () { refresh({ keepScroll: true }); },
    signedIn: function () { return state.signedIn; },
    sync: function () { return runSync('sync'); },
    syncState: syncState,
    repaintChips: function () { paintChips(); paintMeta(); },
    highlights: function (id) { return state.highlights.get(id) || []; },
    /* The page a highlight belongs to, if it is saved. */
    pageOf: function (quote) {
      var found = null;
      state.highlights.forEach(function (list, id) {
        if (!found && list.some(function (q) { return q.id === quote.id; })) found = id;
      });
      return found ? state.entries.find(function (e) { return e.id === found; }) || null : null;
    },
    match: function (q) { return Query.run(q, state.entries, { similar: similarMap }).entries; },
    /* Whether a search shows `entry` (the lenses an entry is seen through). */
    matches: function (q, entry) { return Query.compile(q, { entries: state.entries, similar: similarMap }).test(entry) >= 0; },
    knownTags: function () { return Array.from(state.tagCounts.keys()).sort(); },
    /* notes */
    resolver: resolver,
    backlinks: backlinks,
    annotated: function (id) { return state.annotated.has(id); },
    annotationSaved: annotationSaved,
    noteFiles: function () { return state.noteFiles; },
    hasVault: function () { return !!(state.signedIn && Vault && Vault.config().vault); },
    newNote: newNote,
    warmOffline: warmOffline,
    dropDraft: dropDraft
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
