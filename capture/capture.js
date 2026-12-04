/* ------------------------------------------------------------------
   closet · capture/capture.js
   The surface everything arrives through: the share sheet, the
   bookmarklet, a paste, a dropped file, or just typing.

   Something shared or sent by the bookmarklet is saved the moment
   it arrives; tags are offered afterwards, never asked for first.
   Saving writes to IndexedDB; the push to GitHub follows a few
   seconds later (so undo and tags cost no extra commit) and may
   fail without losing anything.
   ------------------------------------------------------------------ */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var Schema = window.ClosetSchema;
  var Store = window.ClosetStore;
  var Vault = window.ClosetVault;
  var Capture = window.ClosetCapture;
  var Card = window.ClosetCard;

  var el = {
    field: $('field'), drop: $('drop'), file: $('file'), kindTag: $('kindTag'),
    chips: $('chips'), tagInput: $('tagInput'), knownTags: $('knownTags'),
    pub: $('pub'), saveBtn: $('saveBtn'), clearBtn: $('clearBtn'),
    preview: $('preview'), previewCount: $('previewCount'),
    recent: $('recent'), totalCount: $('totalCount'),
    stateBtn: $('stateBtn'), stateDot: $('stateDot'), stateText: $('stateText'),
    syncBtn: $('syncBtn'), toast: $('toast'),
    connectPanel: $('connectPanel'), repoLabel: $('repoLabel'),
    cfgSite: $('cfgSite'), cfgVault: $('cfgVault'), cfgBranch: $('cfgBranch'),
    cfgToken: $('cfgToken'), cfgRemember: $('cfgRemember'),
    connectBtn: $('connectBtn'), forgetBtn: $('forgetBtn'), vaultNote: $('vaultNote'),
    saved: $('saved'), savedTitle: $('savedTitle'), savedTiles: $('savedTiles'),
    savedChips: $('savedChips'), savedTagInput: $('savedTagInput'), savedKnown: $('savedKnown'),
    savedUndo: $('savedUndo'), savedMore: $('savedMore'), compose: $('compose')
  };

  var state = {
    text: '',
    files: [],        // [{ entry, blob }] staged from drop / paste / picker
    tags: [],
    known: [],
    busy: false,
    seed: null,       // title/url handed over by the bookmarklet or share
    draftSuffix: '',  // holds the typed draft's id still while you type
    saved: [],        // what the last save wrote, for tags and undo
    pushTimer: null
  };

  /* ==============================================================
     toasts
     ============================================================== */

  var toastTimer = null;
  function toast(message, kind, ms) {
    el.toast.textContent = message;
    el.toast.dataset.kind = kind || '';
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, ms || 2600);
  }

  /* ==============================================================
     the draft
     ============================================================== */

  /* What would be saved right now. Files win; text becomes their
     title when there is exactly one. */
  function draft() {
    if (state.files.length) {
      return state.files.map(function (f) {
        var entry = f.entry;
        if (state.files.length === 1 && state.text.trim()) {
          entry.title = firstLine(state.text);
          if (Schema.layoutOf(entry) === 'image') entry.alt = entry.title;
        }
        entry.tags = state.tags.slice();
        entry.public = el.pub.checked;
        return entry;
      });
    }

    var text = state.text.trim();
    if (!text) return [];

    var opts = { source: state.seed ? state.seed.source : 'capture', tags: state.tags };
    var entry;

    if (state.seed && state.seed.url && state.seed.selection) {
      /* The bookmarklet read the text off that page, so the url can
         point at the passage. A share only says "this, about that". */
      entry = Capture.fromSelection({
        text: text, url: state.seed.url, title: state.seed.title
      }, Object.assign({ fragment: state.seed.source === 'bookmarklet' }, opts));
    } else if (state.seed && state.seed.url && text === state.seed.url) {
      entry = Capture.fromUrl(state.seed.url, Object.assign({ title: state.seed.title }, opts));
    } else {
      entry = Capture.fromText(text, opts);
    }

    if (!entry) return [];

    /* Keep one id for the whole draft. Without this the preview gets
       a fresh random id on every keystroke, and what you looked at is
       not quite what gets written. */
    if (!state.draftSuffix) {
      state.draftSuffix = Math.random().toString(36).slice(2, 7);
    }
    entry.id = Capture.makeId(entry.title || entry.derived.site, state.draftSuffix);

    entry.public = el.pub.checked;
    return [entry];
  }

  function firstLine(text) {
    return String(text).split('\n')[0].trim().slice(0, 72);
  }

  /* ==============================================================
     painting
     ============================================================== */

  var paintTimer = null;
  function schedulePaint() {
    clearTimeout(paintTimer);
    paintTimer = setTimeout(paint, 110);
  }

  function paint() {
    var entries = draft();

    el.preview.innerHTML = '';
    el.previewCount.textContent = entries.length
      ? entries.length + (entries.length === 1 ? ' card' : ' cards')
      : '';

    if (!entries.length) {
      var empty = document.createElement('p');
      empty.className = 'preview__empty';
      empty.textContent = 'nothing yet';
      el.preview.appendChild(empty);
      el.kindTag.textContent = 'note';
      el.saveBtn.disabled = true;
      return;
    }

    entries.forEach(function (entry, i) {
      var wrap = document.createElement('div');
      wrap.className = 'staged';

      /* A staged file's bytes are in memory, not at the path the
         entry points at — that path does not exist until the next
         push. Preview against an object URL so the card shows the
         actual picture rather than its own 404. */
      var staged = state.files[i];
      var view = (staged && staged.url)
        ? Object.assign({}, entry, { src: staged.url })
        : entry;

      wrap.appendChild(Card.createTile(view, { showPrivate: false }));

      /* Staged files can be taken back out; typed text just gets
         edited in place, so it needs no control. */
      if (state.files.length) {
        var drop = document.createElement('button');
        drop.type = 'button';
        drop.className = 'staged__drop';
        drop.textContent = '×';
        drop.title = 'unstage';
        drop.addEventListener('click', function () {
          var gone = state.files.splice(i, 1)[0];
          if (gone && gone.url) URL.revokeObjectURL(gone.url);
          paint();
        });
        wrap.appendChild(drop);
      }
      el.preview.appendChild(wrap);
    });

    el.kindTag.textContent = Schema.kindOf(entries[0]);
    el.saveBtn.disabled = false;
  }

  function paintChips() {
    el.chips.innerHTML = '';
    state.tags.forEach(function (tag, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = tag;
      b.title = 'remove';
      b.addEventListener('click', function () {
        state.tags.splice(i, 1);
        paintChips();
        schedulePaint();
      });
      el.chips.appendChild(b);
    });

    el.knownTags.innerHTML = '';
    state.known
      .filter(function (t) { return state.tags.indexOf(t) === -1; })
      .slice(0, 14)
      .forEach(function (tag) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = tag;
        b.addEventListener('click', function () { addTag(tag); });
        el.knownTags.appendChild(b);
      });
  }

  function addTag(raw) {
    var tags = Capture.normaliseTags(raw);
    tags.forEach(function (t) {
      if (t && state.tags.indexOf(t) === -1) state.tags.push(t);
    });
    paintChips();
    schedulePaint();
  }

  /* ==============================================================
     recent + status
     ============================================================== */

  function paintRecent() {
    return Store.entries.all().then(function (all) {
      all = all.filter(function (e) { return !e.__deleted; });
      /* Most recently touched first — captures, then whatever CI
         enriched while you were away. */
      all.sort(function (a, b) {
        return Schema.savedTime(b) - Schema.savedTime(a) || String(b.updated || '').localeCompare(String(a.updated || ''));
      });

      el.totalCount.textContent = all.length + ' in the closet';

      var seen = {};
      all.forEach(function (e) {
        (e.tags || []).forEach(function (t) { seen[t] = (seen[t] || 0) + 1; });
      });
      state.known = Object.keys(seen).sort(function (a, b) { return seen[b] - seen[a]; });
      paintChips();

      el.recent.innerHTML = '';
      all.slice(0, 12).forEach(function (entry) {
        var row = Card.createRow(entry, {});
        row.tabIndex = 0;
        row.setAttribute('role', 'link');
        var pub = Schema.isPublic(entry);
        var go = function () {
          /* The canvas opens an entry from its id; signed in, it
             shows private entries too. */
          if (pub || Vault.signedIn()) location.href = '../#' + encodeURIComponent(entry.id);
          else toast('private: sign in to see it in the closet');
        };
        row.addEventListener('click', go);
        row.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') go(); });
        el.recent.appendChild(row);
      });
    });
  }

  function esc(str) {
    return String(str).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function paintStatus(override) {
    return Vault.status().then(function (s) {
      var cfg = s.config;
      el.repoLabel.textContent = cfg.vault ? cfg.vault + ' + ' + cfg.site : cfg.site;
      if (document.activeElement !== el.cfgSite) el.cfgSite.value = cfg.site;
      if (document.activeElement !== el.cfgVault) el.cfgVault.value = cfg.vault;
      if (document.activeElement !== el.cfgBranch) el.cfgBranch.value = cfg.branch;

      var pending = s.dirty - s.localOnly;
      var mode = override ||
        (!s.signedIn ? 'local' : pending ? 'dirty' : s.localOnly ? 'local' : 'synced');
      el.stateBtn.dataset.state = mode;
      el.stateText.textContent =
        mode === 'busy'  ? 'syncing' :
        mode === 'error' ? 'sync failed' :
        mode === 'dirty' ? pending + ' unpushed' :
        s.localOnly      ? s.localOnly + ' only on this device' :
        mode === 'local' ? 'this browser' : 'synced';
      var unprotected = s.dirty && s.storageUnprotected;
      if (unprotected) el.stateText.textContent += ' \u00b7 storage unprotected';
      el.stateBtn.title = unprotected ? 'your browser may clear unpushed work' : '';
      el.vaultNote.innerHTML = cfg.vault
        ? 'Everything is pushed to <strong>' + esc(cfg.vault) + '</strong>; published entries ' +
          'also go to <strong>' + esc(cfg.site) + '</strong>.'
        : 'No vault set. Published entries go to <strong>' + esc(cfg.site) + '</strong>; ' +
          '<strong>private ones stay in this browser only</strong> (not backed up, not on ' +
          'your other devices) until you add a private vault repository.';

      el.syncBtn.disabled = !s.signedIn || state.busy;
      return s;
    });
  }

  /* ==============================================================
     saving
     ============================================================== */

  function save(opts) {
    opts = opts || {};
    var entries = draft();
    if (!entries.length) return Promise.resolve();
    Store.persist().then(function () { return paintStatus(); }).catch(function () {});

    var blobs = state.files.map(function (f) { return f.blob; });
    var urls = state.files.map(function (f) { return f.url; });

    /* A highlight from a page already in the closet is filed under it. */
    var linked = Promise.all(entries.map(function (e) {
      return Schema.isQuote(e) ? Capture.linkHighlight(e).catch(function () { return null; }) : null;
    }));

    return linked.then(function () { return Capture.save(entries, blobs); })
      .then(function (saved) {
        clearDraft();
        showSaved(saved, saved.map(function (row) {
          var at = entries.findIndex(function (entry) { return entry.src === row.src; });
          return at >= 0 ? urls[at] : null;
        }), opts);
        return paintRecent();
      })
      .then(function () { return paintStatus(); })
      .then(function () {
        /* Push shortly: soon enough that CI starts on it, late enough
           that tags or an undo land in the same commit. Failure is
           fine: the entry is already saved and the flag survives. */
        schedulePush(opts.arrival ? 6000 : 3000);
      })
      .catch(function (err) {
        console.error(err);
        toast(err.message || 'could not save', 'bad', 5000);
      });
  }

  function schedulePush(wait) {
    clearTimeout(state.pushTimer);
    if (!Vault.signedIn()) return;
    state.pushTimer = setTimeout(quietPush, wait || 0);
  }

  /* ---------- just saved: tags afterwards, and undo ---------- */

  function showSaved(entries, urls, opts) {
    state.saved = entries.slice();
    var n = entries.length;
    el.savedTitle.textContent = n === 1 ? 'saved' : 'saved ' + n + ' things';
    el.savedTiles.innerHTML = '';
    entries.forEach(function (entry, i) {
      /* Staged bytes are in memory; show those rather than a path
         that does not exist until the push. */
      var view = urls[i] ? Object.assign({}, entry, { src: urls[i] }) : entry;
      el.savedTiles.appendChild(Card.createTile(view, { showPrivate: false }));
    });
    paintSavedTags();
    el.saved.hidden = false;
    /* A share is done once it is saved; the composer is for more. */
    el.compose.hidden = !!opts.arrival;
    el.saved.scrollIntoView({ block: 'nearest' });
  }

  function savedTags() {
    var seen = {};
    state.saved.forEach(function (e) { (e.tags || []).forEach(function (t) { seen[t] = 1; }); });
    return Object.keys(seen);
  }

  function paintSavedTags() {
    var have = savedTags();
    el.savedChips.innerHTML = '';
    have.forEach(function (tag) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = tag;
      b.title = 'remove';
      b.addEventListener('click', function () {
        retagSaved(function (tags) { return tags.filter(function (t) { return t !== tag; }); });
      });
      el.savedChips.appendChild(b);
    });
    el.savedKnown.innerHTML = '';
    state.known.filter(function (t) { return have.indexOf(t) === -1; }).slice(0, 12).forEach(function (tag) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = tag;
      b.addEventListener('click', function () { retagSaved(function (tags) { return tags.concat(tag); }); });
      el.savedKnown.appendChild(b);
    });
  }

  /* Tags on what was just saved: rewritten in place, still unpushed. */
  function retagSaved(fn) {
    if (!state.saved.length) return;
    state.saved.forEach(function (e) {
      var next = fn((e.tags || []).slice());
      e.tags = next.filter(function (t, i) { return t && next.indexOf(t) === i; });
      e.updated = Schema.nowIso();
      e.__dirty = true;
    });
    Promise.all(state.saved.map(function (e) { return Store.entries.put(e); }))
      .then(function () {
        paintSavedTags();
        schedulePush(5000);
        return paintRecent();
      })
      .catch(function (err) { toast(err.message, 'bad'); });
  }

  function undoSaved() {
    var gone = state.saved;
    if (!gone.length) return;
    state.saved = [];
    Promise.all(gone.map(Capture.undo))
      .then(function () {
        el.saved.hidden = true;
        el.compose.hidden = false;
        toast('taken back');
        schedulePush(0);
        return paintRecent();
      })
      .then(function () { return paintStatus(); })
      .catch(function (err) { toast(err.message, 'bad'); });
  }

  function hideSaved() {
    el.saved.hidden = true;
    el.compose.hidden = false;
  }

  function clearDraft() {
    state.text = '';
    state.files = [];
    state.seed = null;
    state.draftSuffix = '';
    el.field.value = '';
    paint();
  }

  /* ==============================================================
     input
     ============================================================== */

  function warnLarge(files) {
    if (files.some(function (file) { return file.size > Schema.LARGE_MEDIA_BYTES; })) {
      toast('over 300 mb: this file takes a large share of the vault', '', 7000);
    }
  }

  function stageFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return Promise.resolve();
    warnLarge(files);

    return Promise.all(files.map(function (f) {
      return Capture.fromFile(f, { source: 'capture', tags: state.tags })
        .then(function (r) {
          if (!r) {
            toast((f.name || 'that file') + ': only images, videos and PDFs', 'bad', 4000);
            return null;
          }
          /* Kept in memory only, purely so the preview has something
             to draw; the committed entry still points at its path.
             Attached here rather than after the Promise.all, so a
             file that failed cannot shift the others' indices. */
          r.file = f;
          r.url = URL.createObjectURL(f);
          return r;
        })
        .catch(function (err) {
          console.error('[capture] file failed', f.name, err);
          toast('could not read ' + (f.name || 'that file'), 'bad');
          return null;
        });
    })).then(function (results) {
      results.filter(Boolean).forEach(function (r) { state.files.push(r); });
      paint();
    });
  }

  function wireInput() {
    el.field.addEventListener('input', function () {
      if (!el.saved.hidden && el.field.value) hideSaved();
      state.text = el.field.value;
      schedulePaint();
    });

    el.file.addEventListener('change', function () {
      stageFiles(el.file.files).then(function () { el.file.value = ''; });
    });

    /* ---- paste anywhere ---- */
    document.addEventListener('paste', function (ev) {
      var items = (ev.clipboardData && ev.clipboardData.items) || [];
      var files = [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file') {
          var f = items[i].getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length) {
        ev.preventDefault();
        /* Sent here by the iOS Shortcut: the picture is the share,
           so it is saved, not just staged. */
        if (state.awaitingPaste) {
          saveSharedPictures(files);
          return;
        }
        stageFiles(files).then(function () { toast('staged ' + files.length); });
        return;
      }
      /* Plain text pasted outside the textarea still lands in it —
         unless it's going into another field (vault setup, token, tags). */
      var active = document.activeElement;
      var editable = active && active !== el.field &&
        (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
      if (editable) return;
      if (active !== el.field) {
        var text = ev.clipboardData && ev.clipboardData.getData('text/plain');
        if (text) {
          ev.preventDefault();
          el.field.value = el.field.value ? el.field.value + '\n' + text : text;
          state.text = el.field.value;
          el.field.focus();
          paint();
        }
      }
    });

    /* ---- drop anywhere ---- */
    var depth = 0;
    document.addEventListener('dragenter', function (ev) {
      ev.preventDefault();
      depth++;
      el.drop.classList.add('is-over');
    });
    document.addEventListener('dragover', function (ev) { ev.preventDefault(); });
    document.addEventListener('dragleave', function () {
      depth = Math.max(0, depth - 1);
      if (!depth) el.drop.classList.remove('is-over');
    });
    document.addEventListener('drop', function (ev) {
      ev.preventDefault();
      depth = 0;
      el.drop.classList.remove('is-over');

      var dt = ev.dataTransfer;
      if (!dt) return;
      if (dt.files && dt.files.length) {
        stageFiles(dt.files).then(function () { toast('staged ' + dt.files.length); });
        return;
      }
      var uri = dt.getData('text/uri-list') || dt.getData('text/plain');
      if (uri) {
        el.field.value = uri.trim();
        state.text = el.field.value;
        paint();
      }
    });

    /* ---- tags ---- */
    el.tagInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ',') {
        ev.preventDefault();
        addTag(el.tagInput.value);
        el.tagInput.value = '';
      } else if (ev.key === 'Backspace' && !el.tagInput.value && state.tags.length) {
        state.tags.pop();
        paintChips();
        schedulePaint();
      }
    });
    el.tagInput.addEventListener('blur', function () {
      if (el.tagInput.value.trim()) { addTag(el.tagInput.value); el.tagInput.value = ''; }
    });

    el.pub.addEventListener('change', schedulePaint);
    el.saveBtn.addEventListener('click', function () { save(); });
    $('pasteBtn').addEventListener('click', pasteFromClipboard);

    el.savedUndo.addEventListener('click', undoSaved);
    el.savedMore.addEventListener('click', function () { hideSaved(); el.field.focus(); });
    var addSavedTags = function () {
      var add = Capture.normaliseTags(el.savedTagInput.value);
      el.savedTagInput.value = '';
      if (add.length) retagSaved(function (tags) { return tags.concat(add); });
    };
    el.savedTagInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ',') { ev.preventDefault(); addSavedTags(); }
    });
    el.savedTagInput.addEventListener('blur', addSavedTags);
    el.clearBtn.addEventListener('click', function () { clearDraft(); el.field.focus(); });

    el.syncBtn.addEventListener('click', function () {
      if (!Vault.signedIn()) { el.connectPanel.open = true; el.cfgToken.focus(); return; }
      state.busy = true;
      paintStatus('busy');
      Vault.sync()
        .then(function (res) {
          state.busy = false;
          toast('pulled ' + res.pulled.updated + ' · pushed ' + res.pushed.pushed, 'ok');
          return paintRecent().then(function () { return paintStatus(); });
        })
        .catch(function (err) {
          state.busy = false;
          toast(err.message || 'sync failed', 'bad', 5000);
          paintStatus('error');
        });
    });

    el.stateBtn.addEventListener('click', function () {
      el.connectPanel.open = !el.connectPanel.open;
    });

    /* ---- connect ---- */
    el.connectBtn.addEventListener('click', function () {
      var slug = /^[\w.-]+\/[\w.-]+$/;
      var site = el.cfgSite.value.trim();
      var vault = el.cfgVault.value.trim();
      if (!slug.test(site) || (vault && !slug.test(vault))) {
        toast('repositories are owner/name', 'bad');
        return;
      }
      if (vault && vault.toLowerCase() === site.toLowerCase()) {
        toast('the vault must be a different, private repository', 'bad', 5000);
        return;
      }
      Vault.setConfig({ site: site, vault: vault, branch: el.cfgBranch.value.trim() || 'main' });
      if (el.cfgToken.value.trim()) {
        Vault.setToken(el.cfgToken.value.trim(), el.cfgRemember.checked);
        el.cfgToken.value = '';
      }
      if (!Vault.signedIn()) {
        toast('a token is needed to connect', 'bad');
        return paintStatus();
      }

      state.busy = true;
      Store.persist(true).then(function () { return paintStatus(state.busy ? 'busy' : undefined); }).catch(function () {});
      paintStatus('busy');
      Vault.clientFor(site).verify()
        .then(function (info) {
          if (!info.canPush) throw new Error('the token cannot write to ' + site);
          return Vault.checkVault(true);
        })
        .then(function () { return Vault.sync(); })
        .then(function () {
          state.busy = false;
          toast(vault ? 'connected · vault + site' : 'connected · site only', 'ok');
          /* Sent here from the canvas to sign in: go back to it. */
          if (location.hash === '#connect') {
            setTimeout(function () { location.href = '../'; }, 700);
          }
          return paintRecent();
        })
        .then(function () { return paintStatus(); })
        .catch(function (err) {
          state.busy = false;
          toast(err.message || 'could not connect', 'bad', 6000);
          paintStatus('error');
        });
    });

    el.forgetBtn.addEventListener('click', function () {
      Vault.setToken('', false);
      toast('signed out — the vault stays in this browser');
      paintStatus();
    });

    /* ---- keyboard ---- */
    document.addEventListener('keydown', function (ev) {
      var mod = ev.metaKey || ev.ctrlKey;
      if (mod && ev.key === 'Enter') { ev.preventDefault(); save(); return; }
      if (ev.key === 'Escape' && !el.saved.hidden && !isEditing()) { hideSaved(); return; }
      if (mod && (ev.key === 's' || ev.key === 'S')) {
        ev.preventDefault();
        el.syncBtn.click();
        return;
      }
      if (ev.key === 'Escape' && document.activeElement === el.field) el.field.blur();
      /* `n` from anywhere but a field drops you into the note. */
      if (ev.key === 'n' && !mod && !isEditing()) {
        ev.preventDefault();
        el.field.focus();
      }
    });
  }

  function isEditing() {
    var a = document.activeElement;
    return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable);
  }

  /* ==============================================================
     arrivals: share sheet, bookmarklet, ?note=
     ============================================================== */

  /* Save whatever arrived, with no button to press. */
  function saveArrival() {
    if (!draft().length) { paint(); return Promise.resolve(); }
    return save({ arrival: true });
  }

  function readIncoming() {
    var params = new URLSearchParams(location.search);

    /* Clean the address bar: a reload must not re-import anything. */
    function scrub() {
      history.replaceState(null, '', location.pathname);
    }

    if (params.get('share')) {
      var key = params.get('share');
      if (key === 'failed') {
        toast('the share did not come through', 'bad', 5000);
        scrub();
        return Promise.resolve();
      }
      return Store.inbox.take(key).then(function (payload) {
        scrub();
        if (!payload) { toast('nothing in that share', 'bad'); return; }
        warnLarge(payload.files || []);
        return Capture.fromShare(payload, { source: 'share' }).then(function (res) {
          res.blobs.forEach(function (b, i) {
            state.files.push({ entry: res.entries[i], blob: b, url: URL.createObjectURL(b.blob) });
          });
          if (res.skipped) toast(res.skipped + ' shared file(s) skipped: only images, videos and PDFs', 'bad', 5000);
          if (!res.blobs.length && res.entries.length) {
            var e = res.entries[0];
            state.seed = {
              url: e.url || '', title: e.title || '',
              selection: Schema.isQuote(e), source: 'share'
            };
            el.field.value = e.text || e.url || e.title || '';
            state.text = el.field.value;
          }
          /* Shared means saved. Tags, if any, come after. */
          return saveArrival();
        });
      });
    }

    /* The bookmarklet: ?url=&title=&text= */
    if (params.get('url') || params.get('text')) {
      var url = params.get('url') || '';
      var title = params.get('title') || '';
      var text = params.get('text') || '';
      state.seed = {
        url: url, title: title,
        selection: !!text, source: 'bookmarklet'
      };
      el.field.value = text || url;
      state.text = el.field.value;
      if (params.get('tags')) addTag(params.get('tags'));
      scrub();
      return saveArrival();
    }

    /* The iOS Shortcut, for pictures: a link cannot carry a file, so
       the Shortcut copies the picture and sends us here to take it
       off the clipboard. Reading it needs a tap (and iOS's own
       "Paste" bubble), so this waits for one. */
    if (params.get('paste')) {
      scrub();
      showPastePrompt();
      return Promise.resolve();
    }

    if (params.get('note')) {
      scrub();
      setTimeout(function () { el.field.focus(); }, 60);
    }

    return Promise.resolve();
  }

  /* ---------- a picture on the clipboard (iOS Shortcut) ---------- */

  function showPastePrompt() {
    state.awaitingPaste = true;
    $('pastePrompt').hidden = false;
    $('pasteBtn').focus();
  }

  function hidePastePrompt() {
    state.awaitingPaste = false;
    $('pastePrompt').hidden = true;
  }

  /* Every picture on the clipboard, as files capture can stage. */
  /* Every picture on the clipboard, as files capture can stage, and
     every type the clipboard offered (to say what it held when it
     held no picture). Safari's web clipboard only exposes PNG: a
     HEIC or JPEG copied by a Shortcut is there, but not to us, which
     is why the Shortcut converts to PNG first. */
  function clipboardPictures() {
    if (!navigator.clipboard || !navigator.clipboard.read) return Promise.reject(new Error('no clipboard access'));
    return navigator.clipboard.read().then(function (items) {
      var jobs = [];
      var seen = [];
      items.forEach(function (item, i) {
        seen = seen.concat(item.types);
        var type = item.types.filter(function (t) { return /^image\//.test(t); })[0];
        if (!type) return;
        jobs.push(item.getType(type).then(function (blob) {
          var ext = type.split('/')[1].replace('jpeg', 'jpg').replace(/\+.*$/, '');
          var stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
          return new File([blob], 'shared-' + stamp + (i ? '-' + i : '') + '.' + ext, { type: type });
        }));
      });
      return Promise.all(jobs).then(function (files) { return { files: files, types: seen }; });
    });
  }

  /* A photo pasted as PNG can be 10 MB or more. Anything over 1.5 MB
     goes to JPEG at 2560px on the long edge, so the push stays sane;
     small pictures (most screenshots) keep their own format. */
  function shrink(file) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size < 1.5e6 || !window.createImageBitmap) {
      return Promise.resolve(file);
    }
    return createImageBitmap(file).then(function (bmp) {
      var scale = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
      var c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale);
      c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise(function (res) { c.toBlob(res, 'image/jpeg', 0.88); });
    }).then(function (blob) {
      if (!blob || blob.size >= file.size) return file;
      return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
    }).catch(function () { return file; });
  }

  function saveSharedPictures(files) {
    hidePastePrompt();
    return Promise.all(files.map(shrink)).then(stageFiles).then(saveArrival);
  }

  /* The read did not give us a picture: a plain paste often still
     does, and the paste handler saves it. */
  function askForPlainPaste(note) {
    $('pasteHint').textContent = (note ? note + ' ' : '') + 'tap the box below, then Paste.';
    el.field.focus();
  }

  function pasteFromClipboard() {
    clipboardPictures().then(function (r) {
      if (r.files.length) return saveSharedPictures(r.files);
      var held = r.types.filter(function (t, i) { return r.types.indexOf(t) === i; });
      askForPlainPaste(held.length
        ? 'the clipboard holds ' + held.join(', ') + ', no picture Safari can read.'
        : 'the clipboard looks empty to Safari.');
    }).catch(function () { askForPlainPaste(''); });
  }

  /* ==============================================================
     boot
     ============================================================== */

  function registerWorker() {
    if (!('serviceWorker' in navigator)) return;
    /* The worker is what makes the share target and offline work, so
       it is registered from here as well as the canvas. */
    navigator.serviceWorker.register('../sw.js', { scope: '../' })
      .catch(function (err) { console.warn('[capture] sw failed', err); });
  }

  function init() {
    registerWorker();
    wireInput();
    Store.checkPersistence().then(function () { return paintStatus(); }).catch(function () {});

    Store.open()
      .then(function () { return seedFromFileIfEmpty(); })
      .then(paintRecent)
      .then(readIncoming)
      .then(function () { return paintStatus(); })
      .then(function () {
        paint();
        /* The canvas sends you here to sign in. */
        if (location.hash === '#connect') {
          el.connectPanel.open = true;
          el.cfgToken.focus();
        } else if (el.saved.hidden && !state.awaitingPaste && !state.text && !state.files.length &&
                   !window.matchMedia('(pointer: coarse)').matches) {
          /* On a phone the keyboard would cover the page; wait for a tap. */
          el.field.focus();
        }
        /* Catch up with whatever CI wrote since last time. */
        if (Vault.signedIn()) {
          Vault.pull({ changedOnly: true })
            .then(function (pulled) { if (pulled) return paintRecent(); })
            .then(function () { return paintStatus(); })
            .catch(function (err) { console.warn('[capture] pull failed', err); });
        }
      })
      .catch(function (err) {
        console.error(err);
        toast(err.message || 'could not open the vault', 'bad', 6000);
      });
  }

  /* First run on a device: take the published archive as the starting
     point so the recent list and the tag suggestions are not empty. */
  function seedFromFileIfEmpty() {
    return Store.entries.count().then(function (n) {
      if (n > 0) return;
      return Vault.readRepo(Vault.config().site).then(function (rows) {
        rows.forEach(function (row, i) { Schema.normalise(row, i); });
        return Store.entries.bulkPut(rows);
      }).catch(function (err) {
        console.warn('[capture] could not seed from entries.json', err);
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
