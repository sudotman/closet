/* ------------------------------------------------------------------
   closet · panels.js
   Everything on the canvas that is not the wall itself:

     sync chip    the state of this browser against GitHub
     spaces       saved searches; one can be pinned to open first
     inspector    edit one entry — tags, suggestions, title, text,
                  published or private, delete
     reader       an article's archived text, full screen (vault only)
     resurface    old cards one at a time, least recently seen first

   Talks to the canvas only through window.ClosetCanvas (script.js).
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

  /* ==============================================================
     toast
     ============================================================== */

  var toastTimer = null;
  function toast(msg, kind, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast u-mono' + (kind ? ' is-' + kind : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 3200);
  }

  /* ==============================================================
     sync chip — shown only once there is something to say: signed
     in, work in this browser not pushed yet, or the installed app
     not signed in yet (then it offers sign-in). A visitor to the
     public site never sees it.
     ============================================================== */

  function paintSync(s) {
    var chip = $('syncChip');
    var text = $('syncText');
    if (!s || !s.store || (!s.signedIn && !s.dirty && !s.app)) { chip.hidden = true; return; }
    chip.hidden = false;
    var kind, label, title;
    if (!s.signedIn && !s.dirty) {
      kind = 'warn'; label = 'sign in';
      title = 'sign in to see your vault: private entries, editing, sync';
    } else if (!s.signedIn) {
      kind = 'warn'; label = s.dirty + ' local';
      title = s.dirty + ' saved in this browser only. Sign in on the capture page to push them.';
    } else if (s.busy) {
      kind = 'busy'; label = 'syncing';
      title = 'talking to GitHub…';
    } else if (s.error) {
      kind = 'bad'; label = 'sync failed';
      title = (s.error.message || String(s.error)) + ' — click to retry';
    } else if (s.dirty) {
      kind = 'warn'; label = s.dirty + ' to sync';
      title = s.dirty + ' change' + (s.dirty === 1 ? '' : 's') + ' not on GitHub yet — click to sync';
    } else {
      kind = 'ok'; label = 'synced';
      title = 'in sync' + (s.vault ? ' with ' + s.vault + ' and the site' : ' with the site (no vault: private entries stay here)') +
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
      paintSpaces();
      return list;
    }).catch(function () { return []; });
  }

  function saveSpaces(list) {
    spaces.list = list;
    paintSpaces();
    return Vault.setSpaces(list).then(function (r) {
      spaces.list = r.list;
      paintSpaces();
    }).catch(function (err) {
      toast('space kept here; not synced: ' + err.message, 'bad', 5000);
    });
  }

  function pinnedSpace() {
    return (spaces.loaded ? Promise.resolve(spaces.list) : loadSpaces()).then(function (list) {
      return list.filter(function (s) { return s.pinned; })[0] || null;
    });
  }

  function paintSpaces() {
    var canvas = C();
    if (!canvas) return;
    var q = canvas.query().trim();
    var list = spaces.list;
    var drawer = $('spacesDrawer');
    var listEl = $('spaceList');
    var formOpen = !$('spaceForm').hidden;
    var exists = list.some(function (s) { return s.query === q; });

    drawer.hidden = !list.length && !q && !formOpen;
    $('spaceSave').hidden = !q || exists || formOpen;

    var note = $('spacesNote');
    var noVault = !(Vault && Vault.config().vault && C().signedIn());
    note.hidden = !list.length || !noVault;
    note.textContent = 'kept in this browser · a vault syncs them';

    listEl.innerHTML = '';
    list.forEach(function (space, i) {
      var li = el('li', 'space-row');
      var on = space.query === q;
      var go = button('tag-row' + (on ? ' is-on' : ''), null, space.query, function () {
        canvas.setQuery(on ? '' : space.query);
      });
      var pin = el('span', 'space-row__pin' + (space.pinned ? ' is-pinned' : ''), space.pinned ? '◆' : '◇');
      var name = el('span', 'tag-row__name', space.name);
      var leader = el('span', 'u-leader');
      var count = el('span', 'tag-row__count', String(canvas.match(space.query).length).padStart(2, '0'));
      go.append(pin, name, leader, count);

      var pinBtn = button('space-row__act', space.pinned ? 'unpin' : 'pin',
        space.pinned ? 'stop opening with this space' : 'open the closet on this space', function () {
          saveSpaces(list.map(function (s, j) {
            var copy = Object.assign({}, s);
            copy.pinned = j === i ? !s.pinned : false;
            return copy;
          }));
        });
      var del = button('space-row__act space-row__act--del', '×', 'forget this space', function () {
        saveSpaces(list.filter(function (_, j) { return j !== i; }));
      });
      del.setAttribute('aria-label', 'forget ' + space.name);
      li.append(go, pinBtn, del);
      listEl.appendChild(li);
    });
  }

  $('spaceSave').addEventListener('click', function () {
    var form = $('spaceForm');
    form.hidden = false;
    var input = $('spaceName');
    input.value = C().query().trim().replace(/^like:.*/, 'more like this').slice(0, 40);
    paintSpaces();
    input.focus();
    input.select();
  });

  $('spaceForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = $('spaceName').value.trim();
    var query = C().query().trim();
    $('spaceForm').hidden = true;
    if (!name || !query) { paintSpaces(); return; }
    saveSpaces(spaces.list.concat([{ name: name, query: query }]));
    toast('saved “' + name + '”', 'ok');
  });

  $('spaceName').addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      $('spaceForm').hidden = true;
      paintSpaces();
    }
  });

  /* ==============================================================
     inspector
     ============================================================== */

  var inspecting = null;   /* entry id */
  var confirmDelete = false;

  function current() {
    return inspecting ? C().byId(inspecting) : null;
  }

  function inspect(entry) {
    if (!C().canEdit()) { toast('sign in on the capture page to edit', 'bad'); return; }
    inspecting = entry.id;
    confirmDelete = false;
    paintInspector();
    $('inspector').hidden = false;
    document.body.classList.add('is-inspecting');
    var first = $('inspector').querySelector('input, textarea');
    if (first && window.matchMedia('(pointer: fine)').matches) first.focus();
  }

  function closeInspector() {
    inspecting = null;
    $('inspector').hidden = true;
    document.body.classList.remove('is-inspecting');
  }

  /* Apply a change through the canvas, then redraw the inspector —
     keeping focus where it was when that is the tag field. */
  function change(fn, opts) {
    var entry = current();
    if (!entry) return Promise.resolve();
    return C().update(entry, fn).then(function () {
      if (opts && opts.quiet) return;
      var refocus = document.activeElement && document.activeElement.id === 'inTagInput';
      paintInspector();
      if (refocus) $('inTagInput').focus();
    }).catch(function (err) { toast(err.message, 'bad'); });
  }

  function field(label, control, hint) {
    var wrap = el('label', 'in-field');
    wrap.appendChild(el('span', 'in-field__label u-label', label));
    wrap.appendChild(control);
    if (hint) wrap.appendChild(el('span', 'in-field__hint', hint));
    return wrap;
  }

  function textControl(entry, key, multiline) {
    var c = el(multiline ? 'textarea' : 'input', 'in-input');
    if (!multiline) c.type = key === 'url' ? 'url' : 'text';
    else c.rows = Math.min(10, Math.max(3, String(entry[key] || '').split('\n').length + 1));
    c.value = entry[key] || '';
    c.spellcheck = key !== 'url';
    var commit = function () {
      var v = c.value;
      if ((entry[key] || '') === v) return;
      change(function (e) {
        if (v.trim()) e[key] = v; else delete e[key];
      }, { quiet: true });
    };
    c.addEventListener('change', commit);
    c.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && (!multiline || ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); c.blur(); }
    });
    return c;
  }

  function paintInspector() {
    var box = $('inspector');
    var entry = current();
    if (!entry) { closeInspector(); return; }
    var d = entry.derived || {};
    var vault = Vault && Vault.config().vault;
    box.innerHTML = '';

    /* head */
    var head = el('div', 'in-head');
    head.appendChild(el('span', 'card__sigil u-mono', Card.sigilFor(entry)));
    head.appendChild(el('span', 'in-head__id u-mono', entry.id));
    if (entry.__dirty) head.appendChild(el('span', 'in-head__dirty u-mono', 'unsynced'));
    head.appendChild(button('sheet__close', '×', 'close (esc)', closeInspector));
    box.appendChild(head);

    var body = el('div', 'in-body');
    box.appendChild(body);

    /* text fields this type has */
    var fields = Card.typeInfo(entry.type).fields;
    body.appendChild(field('title', textControl(entry, 'title')));
    if (fields.indexOf('text') !== -1) body.appendChild(field('text', textControl(entry, 'text', true)));
    if (fields.indexOf('url') !== -1) body.appendChild(field('link', textControl(entry, 'url')));
    if (fields.indexOf('alt') !== -1) body.appendChild(field('description', textControl(entry, 'alt')));

    /* tags */
    var tagsBox = el('div', 'in-tags');
    (entry.tags || []).forEach(function (t) {
      var chip = el('span', 'in-chip');
      chip.appendChild(el('span', null, t));
      var x = button('in-chip__x', '×', 'remove ' + t, function () {
        change(function (e) { e.tags = e.tags.filter(function (x) { return x !== t; }); });
      });
      chip.appendChild(x);
      tagsBox.appendChild(chip);
    });
    var tagInput = el('input', 'in-chip-input');
    tagInput.id = 'inTagInput';
    tagInput.placeholder = entry.tags.length ? 'add' : 'add a tag';
    tagInput.setAttribute('list', 'inTagList');
    tagInput.autocomplete = 'off';
    tagInput.spellcheck = false;
    var dl = el('datalist');
    dl.id = 'inTagList';
    C().knownTags().forEach(function (t) {
      if (entry.tags.indexOf(t) === -1) { var o = el('option'); o.value = t; dl.appendChild(o); }
    });
    tagInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ',') {
        ev.preventDefault();
        var raw = tagInput.value;
        tagInput.value = '';
        var add = raw.split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
        if (!add.length) return;
        change(function (e) {
          add.forEach(function (t) {
            if (e.tags.indexOf(t) === -1) e.tags.push(t);
            if (e.dismissedTags) e.dismissedTags = e.dismissedTags.filter(function (x) { return x !== t; });
          });
        });
      } else if (ev.key === 'Backspace' && !tagInput.value && entry.tags.length) {
        change(function (e) { e.tags = e.tags.slice(0, -1); });
      }
    });
    tagsBox.append(tagInput, dl);
    body.appendChild(field('tags', tagsBox));

    /* suggestions from CI */
    var sugg = Schema.suggestedTags(entry);
    if (sugg.length) {
      var sBox = el('div', 'in-tags in-tags--suggested');
      sugg.forEach(function (t) {
        var chip = el('span', 'in-chip in-chip--auto');
        chip.appendChild(button('in-chip__yes', '+ ' + t, 'add “' + t + '”', function () {
          change(function (e) { if (e.tags.indexOf(t) === -1) e.tags.push(t); });
        }));
        chip.appendChild(button('in-chip__x', '×', 'dismiss “' + t + '” — it will not be suggested again', function () {
          change(function (e) {
            e.dismissedTags = (e.dismissedTags || []).filter(function (x) { return x !== t; }).concat(t);
          });
        }));
        sBox.appendChild(chip);
      });
      if (sugg.length > 1) {
        sBox.appendChild(button('in-link u-mono', 'accept all', null, function () {
          change(function (e) { sugg.forEach(function (t) { if (e.tags.indexOf(t) === -1) e.tags.push(t); }); });
        }));
      }
      body.appendChild(field('suggested', sBox));
    }
    if ((entry.dismissedTags || []).length) {
      var dBox = el('div', 'in-dismissed u-mono');
      dBox.appendChild(el('span', null, 'dismissed: '));
      entry.dismissedTags.forEach(function (t, i) {
        if (i) dBox.appendChild(document.createTextNode(' · '));
        dBox.appendChild(button('in-link', t, 'let CI suggest “' + t + '” again', function () {
          change(function (e) { e.dismissedTags = e.dismissedTags.filter(function (x) { return x !== t; }); });
        }));
      });
      body.appendChild(dBox);
    }

    /* published / private */
    var pub = Schema.isPublic(entry);
    var seg = el('div', 'seg in-seg');
    [['published', true], ['private', false]].forEach(function (opt) {
      var b = button(pub === opt[1] ? 'is-on' : '', opt[0], null, function () {
        if (pub === opt[1]) return;
        change(function (e) {
          if (opt[1]) delete e.public; else e.public = false;
        }).then(function () {
          toast(opt[1] ? 'published — on the site after the next sync'
            : vault ? 'private — leaves the site on the next sync'
              : 'private — with no vault it stays in this browser', 'ok', 4200);
        });
      });
      b.setAttribute('aria-pressed', pub === opt[1] ? 'true' : 'false');
      seg.appendChild(b);
    });
    body.appendChild(field('visibility', seg,
      pub ? 'On the public site.' : vault ? 'In the vault only.' : 'In this browser only — there is no vault to hold it.'));

    /* what CI worked out */
    var facts = [
      ['kind', Schema.kindOf(entry)],
      ['site', d.site],
      ['author', d.author],
      ['words', d.words ? d.words.toLocaleString() : ''],
      ['saved', day(entry.created)],
      ['edited', entry.updated ? ago(entry.updated) : ''],
      ['enriched', d.enrichedAt ? ago(d.enrichedAt) : 'not yet'],
      ['link', d.dead ? 'dead — the page no longer answers' : '']
    ].filter(function (f) { return f[1]; });
    var dlFacts = el('dl', 'in-facts');
    facts.forEach(function (f) {
      var row = el('div');
      row.appendChild(el('dt', 'u-label', f[0]));
      var dd = el('dd', f[0] === 'link' ? 'is-bad' : null, f[1]);
      row.appendChild(dd);
      dlFacts.appendChild(row);
    });
    if (d.summary) {
      var row = el('div', 'in-facts__summary');
      row.appendChild(el('dt', 'u-label', 'summary'));
      row.appendChild(el('dd', null, d.summary));
      dlFacts.appendChild(row);
    }
    body.appendChild(dlFacts);

    /* actions */
    var acts = el('div', 'in-acts');
    acts.appendChild(button('ghost-btn', '≈ similar', 'more like this', function () { C().showSimilar(entry); }));
    if (d.content && vault) acts.appendChild(button('ghost-btn', '¶ read', 'archived text', function () { read(entry); }));
    if (entry.url) {
      var open = el('a', 'ghost-btn', 'open ↗');
      open.href = entry.url;
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      acts.appendChild(open);
    }
    acts.appendChild(button('ghost-btn', 'find', 'centre it on the canvas', function () { C().centerOn(entry); }));
    body.appendChild(acts);

    var danger = el('div', 'in-danger');
    if (!confirmDelete) {
      danger.appendChild(button('ghost-btn ghost-btn--bad', 'delete', 'delete from both repos', function () {
        confirmDelete = true;
        paintInspector();
      }));
    } else {
      danger.appendChild(el('p', 'in-danger__note',
        'Delete “' + Card.entryTitle(entry) + '”' + (vault ? ' from the vault' : '') +
        (pub ? (vault ? ' and the site' : ' from the site') : '') +
        ', with any file only it uses? Git history keeps a copy; nothing else does.'));
      danger.appendChild(button('ghost-btn', 'keep it', null, function () { confirmDelete = false; paintInspector(); }));
      danger.appendChild(button('ghost-btn ghost-btn--bad', 'delete for good', null, function () {
        var e = current();
        closeInspector();
        C().remove(e).then(function () { toast('deleted — gone from GitHub after the sync', 'ok'); })
          .catch(function (err) { toast(err.message, 'bad'); });
      }));
    }
    body.appendChild(danger);
  }

  /* ==============================================================
     reader
     ============================================================== */

  var texts = new Map();

  /* Readability's text, as written by tools/enrich: a title line, a
     quoted provenance line, then paragraphs. Rendered as plain
     blocks — never as HTML. */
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

  function read(entry) {
    var d = entry.derived || {};
    if (!d.content) { toast('no archived text for this one', 'bad'); return; }
    var page = $('readerPage');
    page.innerHTML = '';
    var head = el('header', 'reader__head');
    head.appendChild(el('p', 'reader__site u-mono',
      [d.site || Card.hostOf(entry.url), d.author, d.words ? Math.max(1, Math.round(d.words / 220)) + ' min' : '']
        .filter(Boolean).join(' · ')));
    head.appendChild(el('h1', 'reader__title', Card.entryTitle(entry)));
    if (entry.url) {
      var src = el('a', 'reader__src u-mono', 'original ↗');
      src.href = entry.url;
      src.target = '_blank';
      src.rel = 'noopener noreferrer';
      head.appendChild(src);
    }
    page.appendChild(head);
    var body = el('div', 'reader__body');
    body.appendChild(el('p', 'reader__loading u-mono', 'fetching the archived copy…'));
    page.appendChild(body);

    $('reader').hidden = false;
    $('reader').scrollTop = 0;
    $('readerClose').focus();

    var got = texts.has(d.content) ? Promise.resolve(texts.get(d.content))
      : Vault.readPrivate(d.content).then(function (blob) {
        if (!blob) throw new Error('the archived copy is not in the vault');
        return blob.text();
      }).then(function (t) { texts.set(d.content, t); return t; });

    got.then(function (text) {
      body.innerHTML = '';
      renderText(body, text);
    }).catch(function (err) {
      body.innerHTML = '';
      body.appendChild(el('p', 'reader__loading u-mono', err.message));
    });
  }

  function closeReader() { $('reader').hidden = true; }
  $('readerClose').addEventListener('click', closeReader);

  /* ==============================================================
     resurface — "seen" lives in this browser, not in git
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
    showResurfaced();
  }

  function showResurfaced() {
    rs.confirm = false;
    var stage = $('resurfaceStage');
    stage.innerHTML = '';
    var entry = rs.queue[rs.at];
    var canEdit = C().canEdit();
    $('resurfaceDelete').hidden = !canEdit;
    $('resurfaceDelete').textContent = 'delete';
    $('resurfaceDelete').classList.remove('ghost-btn--bad');

    if (!entry) {
      stage.appendChild(el('p', 'resurface__done', 'that’s everything for now'));
      $('resurfaceWhen').textContent = 'come back another day';
      $('resurfaceCount').textContent = '';
      $('resurfaceActs').hidden = true;
      return;
    }
    $('resurfaceActs').hidden = false;
    var seen = seenMap()[entry.id];
    $('resurfaceCount').textContent = (rs.at + 1) + ' / ' + rs.queue.length;
    $('resurfaceWhen').textContent = 'saved ' + (ago(entry.created) || 'at some point') +
      ' · ' + (seen ? 'last seen ' + ago(new Date(seen).toISOString()) : 'not seen here before');

    var card = Card.createCard(entry, {
      interactive: true,
      onImageClick: function (e) { C().openLightbox(e); },
      suggestions: false
    });
    card.classList.add('resurface__card');
    stage.appendChild(card);
    markSeen(entry.id);
    $('resurfaceKeep').focus();
  }

  function keepResurfaced() { rs.at++; showResurfaced(); }

  function deleteResurfaced() {
    var entry = rs.queue[rs.at];
    if (!entry || !C().canEdit()) return;
    if (!rs.confirm) {
      rs.confirm = true;
      var b = $('resurfaceDelete');
      b.textContent = 'really delete?';
      b.classList.add('ghost-btn--bad');
      return;
    }
    C().remove(entry).then(function () {
      rs.queue.splice(rs.at, 1);
      showResurfaced();
      toast('deleted', 'ok');
    }).catch(function (err) { toast(err.message, 'bad'); });
  }

  function closeResurface() { $('resurface').hidden = true; $('resurfaceStage').innerHTML = ''; }

  $('resurfaceBtn').addEventListener('click', resurface);
  $('resurfaceKeep').addEventListener('click', keepResurfaced);
  $('resurfaceDelete').addEventListener('click', deleteResurfaced);
  $('resurfaceClose').addEventListener('click', closeResurface);
  $('resurfaceShow').addEventListener('click', function () {
    var entry = rs.queue[rs.at];
    closeResurface();
    if (entry) C().centerOn(entry);
  });

  /* ==============================================================
     keyboard — while a panel is open it owns the keys, so the
     canvas's type-to-search and Escape do not fire underneath
     ============================================================== */

  window.addEventListener('keydown', function (ev) {
    var lb = $('lightbox');
    if (lb && !lb.hidden) return;  /* the lightbox handles its own */

    if (!$('reader').hidden) {
      if (ev.key === 'Escape') { ev.preventDefault(); closeReader(); }
      ev.stopImmediatePropagation();
      return;
    }
    if (!$('resurface').hidden) {
      var k = ev.key;
      if (k === 'Escape') { ev.preventDefault(); closeResurface(); }
      else if (k === 'ArrowRight' || k === ' ' || k === 'Enter') {
        if (ev.target.tagName === 'BUTTON' && k !== 'ArrowRight') return;
        ev.preventDefault(); keepResurfaced();
      }
      else if (k === 'Backspace' || k === 'Delete') { ev.preventDefault(); deleteResurfaced(); }
      ev.stopImmediatePropagation();
      return;
    }
    if (!$('inspector').hidden && ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (document.activeElement && $('inspector').contains(document.activeElement)) document.activeElement.blur();
      closeInspector();
    }
  }, true);

  /* ==============================================================
     hooks the canvas calls
     ============================================================== */

  function onRefresh() {
    paintSpaces();
    if (inspecting && !$('inspector').hidden) {
      var a = document.activeElement;
      /* Never redraw under someone typing. */
      if (!(a && $('inspector').contains(a) && /INPUT|TEXTAREA/.test(a.tagName))) {
        if (current()) paintInspector(); else closeInspector();
      }
    }
  }

  window.ClosetPanels = {
    toast: toast,
    paintSync: paintSync,
    onRefresh: onRefresh,
    inspect: inspect,
    read: read,
    resurface: resurface,
    pinnedSpace: pinnedSpace
  };

  loadSpaces();
})();
