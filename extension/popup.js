/* closet extension · popup.js — saves the moment it opens, then lets
   you fix the title, add tags, publish, or take it back. On a page
   saved before, it offers to archive the article again from the tab
   (background.js, rearchive). */
(function () {
  'use strict';

  var ext = window.browser || window.chrome;
  var $ = function (id) { return document.getElementById(id); };
  var entry = null;
  var previous = null;
  var status = null;
  var tab = null;

  /* Promise form: the only one Firefox's browser.* takes, and what
     Chrome (MV3) and Safari return too. */
  function send(msg) {
    return Promise.resolve(ext.runtime.sendMessage(msg)).then(function (res) {
      if (!res || !res.ok) throw new Error((res && res.error) || 'no answer from closet');
      return res;
    });
  }

  function setState(kind, text) {
    $('state').dataset.kind = kind;
    $('stateText').textContent = text;
  }

  function showError(msg) {
    $('error').hidden = !msg;
    $('error').textContent = msg || '';
  }

  function ago(iso) {
    var t = Date.parse(iso || '');
    if (isNaN(t)) return '';
    var d = Math.floor((Date.now() - t) / 86400000);
    if (d < 1) return 'today';
    if (d < 2) return 'yesterday';
    if (d < 60) return d + ' days ago';
    if (d < 730) return Math.round(d / 30) + ' months ago';
    return Math.round(d / 365) + ' years ago';
  }

  /* ---------------- painting ---------------- */

  function paintVisibility() {
    var pub = entry.public !== false;
    document.querySelectorAll('#visSeg button').forEach(function (b) {
      b.classList.toggle('is-on', (b.dataset.public === 'true') === pub);
    });
    $('visHint').textContent = pub
      ? 'On the public site after it syncs.'
      : status && status.vault ? 'In your vault only.'
        : 'Private with no vault set: it stays in this browser.';
  }

  function paintChips(all) {
    var mine = $('tags').value.toLowerCase().split(/[,\s]+/).filter(Boolean);
    var box = $('chips');
    box.innerHTML = '';
    (all || []).filter(function (t) { return mine.indexOf(t) === -1; }).slice(0, 10).forEach(function (t) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = t;
      b.addEventListener('click', function () {
        var v = $('tags').value.trim();
        $('tags').value = (v ? v.replace(/[,\s]*$/, '') + ', ' : '') + t;
        pushPatch({ tags: $('tags').value });
        paintChips(all);
      });
      box.appendChild(b);
    });
  }

  function paintSync(s) {
    status = s;
    if (s.error) { setState('bad', 'not synced'); showError(s.error); return; }
    showError('');
    if (s.busy || s.dirty) { setState('busy', 'saved · syncing…'); return; }
    if (s.localOnly) { setState('warn', 'saved here only'); return; }
    setState('ok', 'saved ✓');
  }

  /* Keep the state honest while the popup is open. */
  function poll() {
    send({ type: 'status' }).then(function (s) {
      paintSync(s);
      if (entry) paintVisibility();
      if (s.busy || s.dirty) setTimeout(poll, 700);
    }).catch(function () {});
  }

  /* ---------------- editing ---------------- */

  var timers = {};
  function pushPatch(patch, wait) {
    var key = Object.keys(patch).join();
    clearTimeout(timers[key]);
    timers[key] = setTimeout(function () {
      setState('busy', 'saved · syncing…');
      send({ type: 'update', id: entry.id, patch: patch }).then(function (r) {
        entry = r.entry;
        setTimeout(poll, 300);
      }).catch(function (err) { showError(err.message); });
    }, wait == null ? 450 : wait);
  }

  function wire(tags) {
    $('title').addEventListener('input', function () { pushPatch({ title: $('title').value }, 700); });
    $('tags').addEventListener('input', function () { pushPatch({ tags: $('tags').value }, 700); paintChips(tags); });
    $('tags').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); pushPatch({ tags: $('tags').value }, 0); window.close(); }
    });
    $('title').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); $('tags').focus(); }
    });
    document.querySelectorAll('#visSeg button').forEach(function (b) {
      b.addEventListener('click', function () {
        var pub = b.dataset.public === 'true';
        if (pub) delete entry.public; else entry.public = false;
        paintVisibility();
        pushPatch({ public: pub }, 0);
      });
    });
    $('undoBtn').addEventListener('click', function () {
      send({ type: 'remove', id: entry.id, previous: previous }).then(function () {
        setState('ok', previous ? 'saved position restored' : 'removed');
        $('saved').hidden = true;
        setTimeout(function () { window.close(); }, 700);
      }).catch(function (err) { showError(err.message); });
    });
  }

  /* ---------------- archive again ----------------
     A page saved before: its article as this tab shows it now
     replaces the vault's copy. Not offered while a save is already
     reading it (a page whose copy came from CI). */

  function offerAgain(r) {
    var can = r.existing && !r.archiving && status && status.vault &&
      /^(article|link)$/.test(ClosetSchema.layoutOf(entry)) && /^https?:/i.test((tab && tab.url) || '');
    $('again').hidden = !can;
  }

  $('againBtn').addEventListener('click', function () {
    var b = $('againBtn');
    b.disabled = true;
    b.textContent = 'archiving…';
    $('againHint').textContent = 'reading the article in this tab.';
    send({ type: 'rearchive', id: entry.id, tab: { id: tab.id, url: tab.url } }).then(function (r) {
      b.textContent = 'archived again';
      $('againHint').textContent = r.words + ' words' +
        (r.pictures == null ? '; pictures follow from CI.' : ', ' + r.pictures + (r.pictures === 1 ? ' picture.' : ' pictures.'));
      setTimeout(poll, 300);
    }).catch(function (err) {
      b.disabled = false;
      b.textContent = 'archive this page again';
      $('againHint').textContent = err.message;
    });
  });

  /* ---------------- open ---------------- */

  $('optionsBtn').addEventListener('click', function () { ext.runtime.openOptionsPage(); window.close(); });
  $('setupBtn').addEventListener('click', function () { ext.runtime.openOptionsPage(); window.close(); });

  send({ type: 'status' }).then(function (s) {
    status = s;
    if (!s.configured) {
      setState('warn', 'not set up');
      $('setup').hidden = false;
      return;
    }
    return ext.tabs.query({ active: true, currentWindow: true }).then(function (tabs) {
      tab = tabs[0];
      if (!tab) throw new Error('No tab to save.');
      return send({ type: 'save', tab: { id: tab.id, url: tab.url, title: tab.title } });
    }).then(function (r) {
      entry = r.entry;
      previous = r.previous || null;
      $('saved').hidden = false;
      $('title').value = entry.title || '';
      $('tags').value = (entry.tags || []).join(', ');
      $('note').textContent = r.existing
        ? 'Saved again. First saved ' + ago(entry.created) + '.'
        : ClosetSchema.layoutOf(entry) === 'quote'
          ? (r.page ? 'Saved the selection, and the page with it (private).'
            : entry.of ? 'Saved the selection, filed under the page.' : 'Saved the selection as a quote.')
          : '';
      $('note').hidden = !$('note').textContent;
      $('openBtn').href = s.canvas + '#' + encodeURIComponent(entry.id);
      paintVisibility();
      offerAgain(r);
      setState('busy', r.existing ? 'saved again' : 'saved');
      return send({ type: 'tags' }).then(function (t) {
        wire(t.tags);
        paintChips(t.tags);
        $('tags').focus();
        setTimeout(poll, 400);
      });
    });
  }).catch(function (err) {
    setState('bad', 'not saved');
    showError(err.message);
  });
})();
