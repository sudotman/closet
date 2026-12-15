/* ------------------------------------------------------------------
   closet · panels.js
   Everything on the canvas that is not the wall itself:

     detail       one thing, open: itself on the left (the picture,
                  the video, the note to write, the archived article)
                  and what is known about it on the right: title,
                  what it is (yours to correct), the pages it shares,
                  tags and suggestions, your note on it, what links
                  to it, its lists, published or private, facts, and
                  the entry as JSON
     notes        a note is markdown (lib/notes.js): written in a
                  plain text box, read rendered, with [[links]] to
                  anything, offered as you type
     spaces       saved searches and lists (things in an order you
                  set); one can be pinned to open first, and a list
                  can be public
     resurface    old things one at a time, least recently seen first;
                  with no connection, only what this device can open
     offline      packs kept on this device for no connection
                  (lib/offline.js): what each holds, making one,
                  letting one go, how full the device is
     reading      where you stopped in an archived text, per device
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
  var Notes = window.ClosetNotes;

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

  /* What a field could be finished with, as chips under it while you
     type. Instead of a <datalist>: a phone draws one as a picker, so
     a tap on the field sometimes opened it and sometimes the keyboard.
     `source()` gives the choices, `pick(value)` takes one (the field
     already holds it). ↓ ↑ choose, ⏎ takes the chosen, tab completes
     the first. A tap on a chip keeps the keyboard up. `lead` goes
     before each choice shown ('#' for words). Returns the
     list's element, for the caller to place. */
  function suggester(input, source, pick, lead) {
    var box = el('div', 'sugg-list');
    box.hidden = true;
    var hits = [];
    var at = -1;
    function term() {
      var v = input.value;
      return v.slice(v.lastIndexOf(',') + 1).trim().toLowerCase().replace(/^#/, '');
    }
    function fill(h) {
      var v = input.value;
      var i = v.lastIndexOf(',');
      input.value = (i === -1 ? '' : v.slice(0, i + 1) + ' ') + h;
    }
    function paint() {
      var t = term();
      box.innerHTML = '';
      at = -1;
      hits = !t ? [] : source().filter(function (s) {
        var l = s.toLowerCase();
        return l !== t && l.indexOf(t) !== -1;
      }).sort(function (a, b) {
        return a.toLowerCase().indexOf(t) - b.toLowerCase().indexOf(t) || a.length - b.length;
      }).slice(0, 6);
      hits.forEach(function (h) {
        var b = button('sugg-list__item', (lead || '') + h, null, function () {
          fill(h);
          box.hidden = true;
          pick(input.value);
          input.focus();
        });
        b.tabIndex = -1;
        b.addEventListener('pointerdown', function (ev) { ev.preventDefault(); });
        box.appendChild(b);
      });
      box.hidden = !hits.length;
    }
    function mark() {
      Array.prototype.forEach.call(box.children, function (b, i) { b.classList.toggle('is-on', i === at); });
    }
    input.addEventListener('input', paint);
    input.addEventListener('keydown', function (ev) {
      if (box.hidden || !hits.length) return;
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        at = (at + (ev.key === 'ArrowDown' ? 1 : hits.length - 1 + (at === -1 ? 1 : 0))) % hits.length;
        mark();
      } else if (ev.key === 'Enter' && at !== -1) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        fill(hits[at]);
        box.hidden = true;
        pick(input.value);
      } else if (ev.key === 'Tab' && !ev.shiftKey) {
        ev.preventDefault();
        fill(hits[at === -1 ? 0 : at]);
        paint();
      } else if (ev.key === 'Escape') {
        box.hidden = true;
      }
    });
    input.addEventListener('blur', function () { setTimeout(function () { box.hidden = true; }, 120); });
    return box;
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
    if (s.dirty && s.storageUnprotected) {
      label += ' \u00b7 storage unprotected';
      title += ' Your browser may clear unpushed work.';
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

  var spaces = { list: [], loaded: false, open: [] };

  function isList(s) { return !!s && Array.isArray(s.ids); }
  function listQuery(name) { return 'list:"' + String(name).replace(/"/g, '') + '"'; }

  /* Lists answer list:"name" searches; the public ones come from the
     site for whoever is not signed in. */
  function allLists() {
    return spaces.list.filter(isList).concat(spaces.open);
  }
  if (window.ClosetQuery) {
    window.ClosetQuery.useLists(function (name) {
      var n = String(name).toLowerCase();
      var hit = allLists().filter(function (s) { return s.name.toLowerCase() === n; })[0];
      return hit ? hit.ids : null;
    });
  }

  function loadOpenLists() {
    return fetch('lists.json', { cache: 'no-cache' }).then(function (res) {
      return res.ok ? res.json() : { lists: [] };
    }).then(function (data) {
      spaces.open = ((data && data.lists) || []).filter(function (s) {
        return s && s.name && Array.isArray(s.ids);
      }).map(function (s) { return { name: String(s.name), ids: s.ids.map(String), public: true, readOnly: true }; });
    }).catch(function () { spaces.open = []; });
  }

  function loadSpaces() {
    var mine = Vault && window.ClosetStore
      ? Vault.spaces().catch(function () { return []; })
      : Promise.resolve([]);
    return Promise.all([mine, loadOpenLists()]).then(function (r) {
      spaces.list = r[0];
      /* Your own lists win over the site's copy of them. */
      var own = new Set(r[0].map(function (s) { return s.name.toLowerCase(); }));
      spaces.open = spaces.open.filter(function (s) { return !own.has(s.name.toLowerCase()); });
      spaces.loaded = true;
      if (C()) C().repaintChips();
      return r[0];
    });
  }

  /* Every space as the wall uses it: a list searches as list:"name". */
  function shownSpaces() {
    return spaces.list.concat(spaces.open).map(function (s) {
      return isList(s) ? Object.assign({}, s, { query: listQuery(s.name) }) : s;
    });
  }

  function listsHolding(entry) {
    return spaces.list.filter(function (s) { return isList(s) && Schema.listIndex(s.ids, entry) !== -1; });
  }

  /* A space that is only one tag (tag:humor). It is a word with a
     name, not a place: nothing is put in it, and the detail view
     never offers it. Its bar offers to make it a pile or let it go.
     The tag, or ''. */
  function spaceTag(s) {
    var m = s && !isList(s) && String(s.query || '').trim().match(/^tag:(?:"([^"]+)"|(\S+))$/i);
    return m ? (m[1] || m[2]).toLowerCase() : '';
  }

  /* Lenses: saved searches worth looking through, the spaces that
     are neither piles nor a single word. */
  function lenses() {
    return spaces.list.filter(function (s) { return !isList(s) && !spaceTag(s); });
  }

  /* The lenses that show `entry`. "More like this" lenses need the
     vectors and are left out: they would say little. */
  function lensesShowing(entry) {
    if (!C().matches) return [];
    return lenses().filter(function (s) {
      if (/(^|\s)-?like:/i.test(s.query)) return false;
      try { return C().matches(s.query, entry); } catch (err) { return false; }
    });
  }

  var TODAY = 'today';

  /* Piles `entries` could go in, best first: the ones whose members
     share tags or a site with them, then the newest, so there is
     something to tap instead of a name to type. Piles already holding
     every entry are left out. Each is { name }. Only piles: a word is
     offered as a word, never as a place. */
  function suggestLists(entries, max) {
    entries = (entries || []).filter(Boolean);
    if (!entries.length) return [];
    function feats(e) {
      var f = {};
      var d = e.derived || {};
      (d.autoTags || []).forEach(function (t) { f['t:' + t] = 1; });
      (e.tags || []).forEach(function (t) { f['t:' + t] = 2; });
      if (d.site) f['s:' + d.site] = 1;
      return f;
    }
    var want = {};
    entries.forEach(function (e) {
      var f = feats(e);
      Object.keys(f).forEach(function (k) { want[k] = Math.max(want[k] || 0, f[k]); });
    });
    var all = C().entries().filter(function (e) { return !e.__deleted; });
    var byKey = new Map();
    all.forEach(function (e) {
      byKey.set(e.id, e);
      if (e.group && !byKey.has('group:' + e.group)) byKey.set('group:' + e.group, e);
    });
    var scored = [];
    spaces.list.forEach(function (s, i) {
      if (!isList(s)) return;
      if (entries.every(function (e) { return Schema.listIndex(s.ids, e) !== -1; })) return;
      /* The newest forty say what it is about now. */
      var members = s.ids.slice(-40).map(function (id) { return byKey.get(id); }).filter(Boolean);
      var sum = 0;
      members.forEach(function (m) {
        var f = feats(m);
        Object.keys(f).forEach(function (k) { if (want[k]) sum += Math.min(want[k], f[k]); });
      });
      var score = members.length ? sum / Math.sqrt(members.length) : 0;
      scored.push({ name: s.name, score: score, at: i });
    });
    /* Ties keep the order you gave your spaces. */
    scored.sort(function (a, b) { return b.score - a.score || a.at - b.at; });
    return scored.slice(0, max || scored.length).map(function (x) { return { name: x.name }; });
  }

  /* Piles to offer `entries`: today first, when not every one is in
     it already (made on the first tap), then the likeliest. */
  function offerPiles(entries, max) {
    var out = suggestLists(entries).filter(function (s) { return s.name !== TODAY; });
    var today = spaces.list.filter(function (s) { return isList(s) && s.name === TODAY; })[0];
    var inToday = today && entries.every(function (e) { return Schema.listIndex(today.ids, e) !== -1; });
    if (!inToday) out.unshift({ name: TODAY });
    return max ? out.slice(0, max) : out;
  }

  /* Take `entries` out of one pile and into another, as steps, so the
     move merges like any other change. */
  function movePile(entries, from, to) {
    var src = spaces.list.filter(function (s) { return isList(s) && s.name === from; })[0];
    var chain = Promise.resolve();
    entries.forEach(function (e) {
      var id = listId(e);
      var held = src ? heldId(src, e) : id;
      chain = chain.then(function () { return Vault.stepList(to, { op: 'add', id: id }); })
        .then(function () { return Vault.stepList(from, { op: 'remove', id: held }); });
    });
    return chain.then(function () {
      return Vault.spaces();
    }).then(function (list) {
      return settleSpaces(list, from);
    }).catch(function (err) { toast(err.message, 'bad'); });
  }

  /* After steps: an emptied pile ends, then the wall catches up. */
  function settleSpaces(list, name) {
    spaces.list = list;
    var emptied = list.filter(function (s) { return s.name === name && isList(s) && !s.ids.length; })[0];
    if (emptied) {
      return saveSpaces(list.filter(function (s) { return s !== emptied; })).then(function () {
        C().refresh();
        return spaces.list;
      });
    }
    C().repaintChips();
    C().refresh();
    return Promise.resolve(list);
  }

  /* Rename a pile everywhere, as a step: the vault's copy is found
     under its old name. */
  function renamePile(from, to) {
    return Vault.stepList(from, { op: 'rename', to: to }).then(function (list) {
      spaces.list = list;
      if (C().query().trim() === listQuery(from)) C().setQuery(listQuery(to));
      C().repaintChips();
      toast('renamed to “' + to + '”', 'ok');
      return list;
    }).catch(function (err) { toast(err.message, 'bad'); });
  }

  /* Tags worth offering for `entries`, best first, so a tag is a tap
     instead of a word to type: the ones CI suggested, then the tags
     on things that share tags or a site with them, then the ones you
     use most. Tags every one of
     them already has, or has dismissed, are left out. Each is
     { tag, ci } (ci when CI suggested it for one of them). */
  function suggestTags(entries, max) {
    entries = (entries || []).filter(Boolean);
    if (!entries.length) return [];
    var own = {};
    entries.forEach(function (e) { own[e.id] = 1; });
    function done(t) { return entries.every(function (e) { return (e.tags || []).indexOf(t) !== -1 || (e.dismissedTags || []).indexOf(t) !== -1; }); }
    var groups = {};
    entries.forEach(function (e) { if (e.group) groups[e.group] = 1; });
    var want = {};
    var score = {};
    var ci = {};
    entries.forEach(function (e) {
      var d = e.derived || {};
      (d.autoTags || []).forEach(function (t) { want['t:' + t] = Math.max(want['t:' + t] || 0, 1); });
      (e.tags || []).forEach(function (t) { want['t:' + t] = 2; });
      if (d.site) want['s:' + d.site] = 1;
      Schema.suggestedTags(e).forEach(function (t) {
        ci[t] = 1;
        score[t] = (score[t] || 0) + 100 / entries.length;
      });
    });
    /* Things like these: what they are tagged, weighed by how alike
       they are, and damped for tags on everything. */
    var near = {};
    var count = {};
    C().entries().forEach(function (e) {
      if (e.__deleted || own[e.id] || (e.group && groups[e.group])) return;
      var tags = e.tags || [];
      tags.forEach(function (t) { count[t] = (count[t] || 0) + 1; });
      if (!tags.length) return;
      var d = e.derived || {};
      var alike = 0;
      tags.forEach(function (t) { if (want['t:' + t]) alike += Math.min(want['t:' + t], 2); });
      (d.autoTags || []).forEach(function (t) { if (want['t:' + t]) alike += Math.min(want['t:' + t], 1); });
      if (d.site && want['s:' + d.site]) alike += 1;
      if (!alike) return;
      tags.forEach(function (t) { near[t] = (near[t] || 0) + alike; });
    });
    Object.keys(near).forEach(function (t) { score[t] = (score[t] || 0) + near[t] / Math.sqrt(count[t]); });
    /* Then the ones you use most, so there is always something. */
    Object.keys(count).forEach(function (t) { score[t] = (score[t] || 0) + count[t] / 1e4; });
    return Object.keys(score)
      .filter(function (t) { return !done(t); })
      .sort(function (a, b) { return score[b] - score[a] || (a < b ? -1 : 1); })
      .slice(0, max || 12)
      .map(function (t) { return { tag: t, ci: !!ci[t] }; });
  }

  /* Add to, take out of, or move within a list; made if new. */
  function stepList(name, step) {
    return Vault.stepList(name, step).then(function (list) {
      /* Taking the last thing out of a list ends it: an empty list
         is only ever a leftover. */
      return settleSpaces(list, step.op === 'remove' ? name : null);
    }).catch(function (err) { toast(err.message, 'bad'); });
  }

  /* The id a list keeps for an entry: a post's pictures go in as one
     (Schema.listKey). */
  function listId(entry) { return Schema.listKey(entry); }

  /* The id `list` holds for `entry`: its own, or its group's. */
  function heldId(list, entry) {
    var i = Schema.listIndex(list.ids, entry);
    return i === -1 ? listId(entry) : list.ids[i];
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
    return (spaces.loaded ? Promise.resolve() : loadSpaces()).then(function () {
      return shownSpaces().filter(function (s) { return s.pinned; })[0] || null;
    });
  }

  /* What you can do with the search that is on: save it, or pin or
     forget the space it already is. */
  function paintMeta(host, q) {
    host.innerHTML = '';
    var ending = document.getElementById('endDay');
    if (ending && q !== listQuery(TODAY)) ending.remove();
    var form = $('spaceForm');
    if (!form.hidden) return;
    var shown = shownSpaces();
    var i = spaces.list.findIndex(function (s, j) { return shown[j].query === q; });
    var openList = spaces.open.filter(function (s) { return listQuery(s.name) === q; })[0];
    if (openList) {
      /* A public list, read from the site: nothing to change here. */
    } else if (q && i === -1 && window.ClosetStore) {
      host.appendChild(button('text-btn', 'keep as a lens', 'keep this search, a way of looking you can come back to', function () {
        ask({ value: q.replace(/^like:.*/, 'more like this').slice(0, 40), placeholder: 'name this lens' });
      }));
      /* A search's results, as they stand, become a pile to arrange. */
      if (C().canEdit()) {
        host.appendChild(button('text-btn', 'make a pile of these', 'keep what this search finds now, in an order you can change', function () {
          ask({ value: q.replace(/^like:.*/, 'more like this').slice(0, 40), placeholder: 'name the pile', ok: 'make pile', done: makeList });
        }));
      }
    } else if (i !== -1) {
      var space = spaces.list[i];
      var word = spaceTag(space);
      if (isList(space) && C().canEdit()) {
        if (space.name === TODAY && space.ids.length) {
          host.appendChild(button('text-btn', 'end the day', 'for each thing in today: keep it, wind down with it, or let it go back', function () {
            endTheDay();
          }));
        }
        host.appendChild(button('text-btn', 'rename', 'rename this pile', function () {
          ask({ value: space.name, placeholder: 'the pile’s new name', ok: 'rename', done: function (to) { renamePile(space.name, to); } });
        }));
      }
      /* A space that is one word was a way to name a tag. Make it the
         pile it was meant to be, or let the word stand on its own. */
      if (word && C().canEdit()) {
        host.appendChild(button('text-btn', 'make it a pile', 'a pile called ' + space.name + ', holding what it shows now; #' + word + ' stays on them', function () {
          var ids = [];
          var seen = new Set();
          C().visible().forEach(function (e) {
            var id = listId(e);
            if (!seen.has(id)) { seen.add(id); ids.push(id); }
          });
          saveSpaces(spaces.list.map(function (s, j) {
            return j === i ? { name: space.name, ids: ids, pinned: space.pinned, offline: space.offline } : s;
          })).then(function () {
            C().setQuery(listQuery(space.name));
            toast('“' + space.name + '” is a pile now. #' + word + ' is still on them: untag from the bar if you like', 'ok', 5200);
          });
        }));
        host.appendChild(button('text-btn', 'just the word', 'forget this space: #' + word + ' has its own chip', function () {
          saveSpaces(spaces.list.filter(function (_, j) { return j !== i; })).then(function () {
            C().toggleTag(word);
            toast('#' + word + ' is a word again', 'ok');
          });
        }));
      }
      if (isList(space) && C().canEdit()) {
        host.appendChild(button('text-btn', space.public ? '● public pile' : '○ make public',
          space.public ? 'take this pile off the site' : 'show this pile on the site: only its published things', function () {
            saveSpaces(spaces.list.map(function (s, j) {
              var copy = Object.assign({}, s);
              if (j === i) { if (s.public) delete copy.public; else copy.public = true; }
              return copy;
            })).then(function () {
              toast(space.public ? 'off the site after the sync' : 'on the site after the sync, with only what is published', 'ok', 4200);
            });
          }));
      }
      host.appendChild(button('text-btn', space.pinned ? '◆ opens first' : '◇ open with this',
        space.pinned ? 'stop opening with this space' : 'open the closet on this space', function () {
          saveSpaces(spaces.list.map(function (s, j) {
            var copy = Object.assign({}, s);
            copy.pinned = j === i ? !s.pinned : false;
            return copy;
          }));
        }));
      if (hasVault() && C().signedIn()) {
        host.appendChild(button('text-btn', space.offline ? '● kept offline' : '○ keep offline',
          space.offline ? 'stop keeping it on this device' : 'keep what it holds on this device (up to 200, pictures and all), after each sync', function () {
            setSpaceOffline(space.name, !space.offline);
          }));
      }
      host.appendChild(button('text-btn', isList(space) ? 'forget pile' : word ? 'forget space' : 'forget lens', 'forget ' + space.name + ' (what it holds stays)', function () {
        saveSpaces(spaces.list.filter(function (_, j) { return j !== i; }));
      }));
    }
    host.appendChild(button('text-btn', 'clear', 'show everything', function () { C().clearFilters(); }));
  }

  /* What the search on show finds now, as a list to arrange. */
  function makeList(name) {
    if (spaces.list.some(function (s) { return s.name.toLowerCase() === name.toLowerCase(); })) {
      toast('there is already a pile or lens called “' + name + '”', 'bad');
      return;
    }
    var ids = [];
    var seen = new Set();
    C().visible().forEach(function (e) {
      var id = listId(e);
      if (!seen.has(id)) { seen.add(id); ids.push(id); }
    });
    saveSpaces(spaces.list.concat([{ name: name, ids: ids }])).then(function () {
      C().setQuery(listQuery(name));
      toast('made the pile “' + name + '”', 'ok');
    });
  }

  /* End of the day: everything in today either stays for tomorrow,
     goes to the wind-down pile, or goes back to the pool (out of
     every pile, never deleted). Back to the pool is the default, so
     today starts empty unless you keep something. */
  var WIND_DOWN = 'when i\'m done';

  function endTheDay() {
    var today = spaces.list.filter(function (s) { return isList(s) && s.name === TODAY; })[0];
    var old = document.getElementById('endDay');
    if (old) old.remove();
    if (!today || !today.ids.length) return;
    var seen = new Set();
    var held = C().entries().filter(function (e) {
      if (e.__deleted || Schema.listIndex(today.ids, e) === -1) return false;
      var id = listId(e);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    var choice = {};
    var box = el('div', 'endday');
    box.id = 'endDay';
    box.appendChild(el('p', 'endday__head', 'end of the day: where does each go?'));
    held.forEach(function (e) {
      choice[e.id] = 'pool';
      var row = el('div', 'endday__row');
      row.appendChild(el('span', 'endday__title', Card.entryTitle(e)));
      var seg = el('div', 'seg endday__seg');
      [['keep', 'keep for tomorrow'], ['wind', WIND_DOWN], ['pool', 'back to the pool']].forEach(function (o) {
        var b = button(o[0] === 'pool' ? 'is-on' : '', o[1], null, function () {
          choice[e.id] = o[0];
          Array.prototype.forEach.call(seg.children, function (x) { x.classList.toggle('is-on', x === b); });
        });
        seg.appendChild(b);
      });
      row.appendChild(seg);
      box.appendChild(row);
    });
    var acts = el('div', 'endday__acts');
    acts.appendChild(button('pill-btn', 'done', 'move them as chosen', function () {
      var chain = Promise.resolve();
      var back = 0;
      var wind = 0;
      held.forEach(function (e) {
        var c = choice[e.id];
        if (c === 'keep') return;
        if (c === 'wind') { wind++; chain = chain.then(function () { return Vault.stepList(WIND_DOWN, { op: 'add', id: listId(e) }); }); }
        else back++;
        chain = chain.then(function () { return Vault.stepList(TODAY, { op: 'remove', id: heldId(today, e) }); });
      });
      box.remove();
      chain.then(function () { return Vault.spaces(); })
        .then(function (list) { return settleSpaces(list, TODAY); })
        .then(function () {
          toast([back ? back + ' back to the pool' : '', wind ? wind + ' to ' + WIND_DOWN : ''].filter(Boolean).join(', ') || 'all kept for tomorrow', 'ok', 3200);
        }).catch(function (err) { toast(err.message, 'bad'); });
    }));
    acts.appendChild(button('text-btn', 'not now', null, function () { box.remove(); }));
    box.appendChild(acts);
    var meta = $('meta');
    meta.parentNode.insertBefore(box, meta.nextSibling);
  }

  /* The one field under the chips, for whatever needs a name: a new
     space, a new list, a tag's new name. `done(value)` gets the text;
     with no `done`, it saves the search on show as a space. */
  var asking = null;

  function ask(opts) {
    var form = $('spaceForm');
    var input = $('spaceName');
    asking = opts.done || null;
    $('metaActs').innerHTML = '';
    form.hidden = false;
    input.placeholder = opts.placeholder || 'name this space';
    input.setAttribute('aria-label', opts.placeholder || 'space name');
    input.maxLength = opts.max || 40;
    form.querySelector('button[type=submit]').textContent = opts.ok || 'save';
    input.value = opts.value || '';
    input.focus();
    input.select();
  }

  $('spaceForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = $('spaceName').value.trim();
    var done = asking;
    asking = null;
    $('spaceForm').hidden = true;
    if (done) { C().repaintChips(); if (name) done(name); return; }
    var query = C().query().trim();
    if (!name || !query) { C().repaintChips(); return; }
    saveSpaces(spaces.list.concat([{ name: name, query: query }]));
    toast('saved “' + name + '”', 'ok');
  });
  function cancelSpace() { asking = null; $('spaceForm').hidden = true; C().repaintChips(); }
  $('spaceCancel').addEventListener('click', cancelSpace);
  $('spaceName').addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelSpace(); }
  });

  /* ==============================================================
     detail
     ============================================================== */

  var detail = {
    id: null,
    shared: null,       // the url of a shared page being read in the stage
    pushed: false,      // we added a history entry, so back closes us
    confirm: false,     // delete asked once
    reading: false,
    opts: null          // how it was opened: { write, body } for a new note
  };
  var texts = new Map();
  var bodies = new Map();     // note id → its text as last typed or read
  var annoTexts = new Map();  // entry id → your note on it, as last typed or read

  function current() { return detail.id ? C().byId(detail.id) : null; }
  function isOpen() { return !$('detail').hidden; }

  function open(entry, opts) {
    opts = opts || {};
    /* Following a link while peeking from Resurface is still a peek. */
    if (rs.peeking && isOpen() && detail.opts && detail.opts.peek) opts.peek = true;
    var was = isOpen();
    var leaving = detail.id && detail.id !== entry.id ? current() : null;
    if (detail.id !== entry.id) detail.shared = null;
    detail.id = entry.id;
    detail.confirm = false;
    if (Vault && !entry.__draft) markSeen(entry.id, 'opened');
    detail.opts = opts;
    if (leaving) dropIfEmpty(leaving);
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

  /* A new note nobody wrote in is not kept. */
  function dropIfEmpty(entry) {
    if (entry && entry.__draft && !String(bodies.get(entry.id) || '').trim() && C().dropDraft) C().dropDraft(entry);
  }

  function close(fromPop) {
    if (!isOpen()) return;
    hideHlButton();
    var id = detail.id;
    var a = document.activeElement;
    if (a && $('detail').contains(a)) a.blur();   /* saves what was being typed */
    dropIfEmpty(current());
    $('detail').hidden = true;
    $('detailStage').innerHTML = '';   /* stops a playing video */
    document.documentElement.classList.remove('has-detail');
    detail.id = null;
    if (!fromPop) {
      if (detail.pushed) history.back();
      else history.replaceState(history.state, '', location.pathname + location.search);
    }
    detail.pushed = false;
    var peek = detail.opts && detail.opts.peek;
    detail.opts = null;
    if (peek && rs.peeking) { backToResurface(); return; }
    var e = C().byId(id);
    if (e) C().setActive(e.__uid, true);
  }

  window.addEventListener('popstate', function () {
    if (isOpen() && !(history.state && history.state.closet === 'detail')) close(true);
  });

  /* Where an entry is on the wall; a group member that is not the
     tile shown counts as being where its group's tile is. */
  function wallIndex(list, entry) {
    var i = list.findIndex(function (e) { return e.id === entry.id; });
    if (i === -1 && entry.group) i = list.findIndex(function (e) { return e.group === entry.group; });
    return i;
  }

  function step(dir) {
    if (detail.opts && detail.opts.peek) return;
    var list = C().visible();
    var entry = current();
    var i = entry ? wallIndex(list, entry) : -1;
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

  /* Tags belong to the whole group: a post's pictures are one thing. */
  function changeGroup(fn) {
    var entry = current();
    if (!entry) return Promise.resolve();
    var all = C().group(entry) || [entry];
    var refocus = document.activeElement && document.activeElement.id === 'dTagInput';
    return Promise.all(all.map(function (e) { return C().update(e, fn); })).then(function () {
      paintSide();
      if (refocus) $('dTagInput').focus();
    }).catch(function (err) { toast(err.message, 'bad'); });
  }

  /* The other things in its group, small, to move between; and, for
     whoever can edit, taking this one out. Deleting it is the usual
     delete below. */
  function groupStrip(entry, members, edit) {
    var box = el('div', 'd-group');
    var strip = el('div', 'd-group__strip');
    members.forEach(function (m, i) {
      var b = button('d-group__item' + (m.id === entry.id ? ' is-current' : ''), null,
        (i + 1) + ' of ' + members.length, function () { if (m.id !== entry.id) open(m); });
      var pic = Card.pictureOf(m);
      if (pic) {
        var img = el('img');
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        Card.setImage(img, m, pic.path, 'card');
        b.appendChild(img);
      } else {
        b.appendChild(el('span', 'd-group__n', String(i + 1)));
      }
      if (Card.renderType(m) === 'video') b.appendChild(el('span', 'd-group__play', '\u25B6'));
      if (m.id === entry.id) b.setAttribute('aria-current', 'true');
      strip.appendChild(b);
    });
    box.appendChild(strip);
    if (edit) {
      box.appendChild(button('text-btn', 'take this one out', 'keep it, but as a thing of its own', function () {
        change(function (e) { delete e.group; });
      }));
    }
    return box;
  }

  function paintDetail() {
    var entry = current();
    if (!entry) { close(); return; }
    detail.reading = false;
    paintStage(entry);
    paintSide();
    var list = C().visible();
    var i = wallIndex(list, entry);
    $('detailPrev').disabled = i <= 0;
    $('detailNext').disabled = i === -1 || i >= list.length - 1;
    /* A peek from Resurface steps through Resurface, not the wall. */
    var peek = !!(detail.opts && detail.opts.peek);
    $('detailPrev').hidden = peek;
    $('detailNext').hidden = peek;
    $('detail').dataset.type = Card.renderType(entry);
  }

  /* ---------------- the stage: the thing itself ---------------- */

  function autosize(t) {
    t.style.height = 'auto';
    t.style.height = t.scrollHeight + 'px';
  }

  /* A text field that saves itself when you stop typing or leave it. */
  /* `shown`, when given, is what the field starts with instead of the
     stored value (a title that is only a guess starts empty, with the
     machine's name as its placeholder); nothing is written until the
     text differs from it. */
  function liveText(entry, key, cls, placeholder, shown) {
    var t = el('textarea', cls);
    var start = shown != null ? shown : entry[key] || '';
    t.value = start;
    t.placeholder = placeholder || '';
    t.spellcheck = true;
    t.rows = 1;
    var timer = null;
    var commit = function () {
      clearTimeout(timer);
      var v = t.value;
      var e = current();
      if (!e || v === start || (e[key] || '') === v) return;
      start = v;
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

    /* A page the post shares, read in the big space; the post is one
       click back. */
    var shared = detail.shared && Card.linksOf(entry).filter(function (l) { return l.url === detail.shared && l.content; })[0];
    if (shared) { stage.appendChild(sharedPage(entry, shared)); return; }
    detail.shared = null;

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
        M.url(entry, entry.src, 'full').then(function (u) {
          if (u) vid.src = u;
          else vbox.appendChild(el('p', 'd-hint', 'video is unavailable'));
        }).catch(function () { vbox.appendChild(el('p', 'd-hint', 'video is unavailable')); });
      } else vid.src = Card.resolveSrc(entry.src);
      vbox.appendChild(vid);
      stage.appendChild(vbox);
      return;
    }

    /* A quote kept as a note file is read from the file: the entry
       holds only its opening. */
    if ((rt === 'text' || rt === 'text_link' || (rt === 'quote' && entry.note)) && Notes) {
      stage.appendChild(noteStage(entry, rt));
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
      var media = window.ClosetMedia;
      var handled = media && media.handles(entry, entry.src);
      if (handled || (entry.src && entry.public !== false && !entry.__dirty)) {
        var pdf = el('iframe', 'd-pdf');
        pdf.title = Card.entryTitle(entry);
        if (!handled) pdf.src = href;
        else media.url(entry, entry.src, 'full').then(function (u) {
          if (u) pdf.src = u;
          else stage.appendChild(el('p', 'd-hint', 'pdf is unavailable'));
        }).catch(function () { stage.appendChild(el('p', 'd-hint', 'pdf is unavailable')); });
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

  function sharedPage(entry, l) {
    var page = el('div', 'd-page d-page--plate d-page--shared');
    page.appendChild(button('text-btn d-page__back', '← back to the post', 'the post that shared this', function () {
      detail.shared = null;
      paintStage(entry);
      paintSide();
    }));
    page.appendChild(el('p', 'd-page__site', [l.site || Card.hostOf(l.url), l.author,
      l.words ? Math.max(1, Math.round(l.words / 220)) + ' min read' : ''].filter(Boolean).join(' · ')));
    page.appendChild(el('h2', 'd-page__title', l.title || l.url));
    if (l.summary) page.appendChild(el('p', 'd-page__sum', l.summary));
    var acts = el('div', 'd-page__acts');
    acts.appendChild(linkButton(l.url, 'open ' + (l.site || Card.hostOf(l.url) || 'the page') + ' ↗', 'pill-btn pill-btn--primary'));
    page.appendChild(acts);
    var body = el('div', 'reader');
    page.appendChild(body);
    readArchived(entry, l.content, body);
    return page;
  }

  /* ---------------- a note: write it, read it ---------------- */

  function firstLineOf(text) {
    var line = String(text || '').replace(/^\s+/, '').split('\n')[0].replace(/^#+\s*/, '').trim();
    return line.length > 64 ? line.slice(0, 60).replace(/\s+\S*$/, '') + '…' : line;
  }

  /* Markdown worth reading rendered: structure or links, not just
     paragraphs. */
  function looksMarked(text) {
    return /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```)|\[\[|\*\*|\]\(/.test(String(text || ''));
  }

  /* Every note file in use or in the vault, so a new one gets a name
     of its own. */
  function takenPaths() {
    var taken = new Set(Object.keys((C().noteFiles && C().noteFiles()) || {}));
    C().entries().forEach(function (e) { if (e.note) taken.add(String(e.note).replace(/^\//, '')); });
    return taken;
  }

  /* Save a note's text. With a vault it is a file (notes/<slug>.md,
     named once, from its first line); without one it stays in the
     entry. Either way the entry keeps the opening and the links. */
  function saveNote(id, body) {
    var entry = C().byId(id);
    if (!entry) return Promise.resolve();
    bodies.set(id, body);
    if (entry.__draft && !body.trim()) return Promise.resolve();
    var resolve = C().resolver ? C().resolver() : null;
    var links = resolve ? Notes.linkIds(body, resolve).filter(function (x) { return x !== id; }) : [];
    if (!C().hasVault() && !entry.note) {
      return C().update(entry, function (x) {
        x.text = body;
        x.derived = Object.assign({}, x.derived, { links: links });
        delete x.__draft;
      }).catch(function (err) { toast(err.message, 'bad'); });
    }
    var path = entry.note || Notes.pathFor(entry.title || firstLineOf(body) || 'note', takenPaths());
    return Notes.write(path, body).then(function () { return Notes.gitSha(body); }).then(function (sha) {
      return C().update(entry, function (x) {
        x.note = path;
        x.text = Notes.preview(body);
        delete x.fingerprint;
        x.derived = Object.assign({}, x.derived, { links: links, noteSha: sha });
        delete x.derived.noteMissing;
        delete x.__draft;
      });
    }).catch(function (err) { toast('the note is not saved: ' + (err.message || err), 'bad', 6000); });
  }

  /* ![[save]] in a note: the save's own card. */
  function embedTile(e) {
    var t = Card.createTile(e, { showPrivate: C().signedIn() });
    t.classList.add('md-embed__tile');
    t.addEventListener('click', function (ev) { ev.preventDefault(); open(e); });
    return t;
  }

  /* How a note names a save: by title when that is unique, else by id. */
  function linkTo(entry) {
    var t = Card.entryTitle(entry).replace(/[\[\]|#]/g, '').trim();
    var same = t ? C().entries().filter(function (e) { return Card.entryTitle(e).toLowerCase() === t.toLowerCase(); }).length : 0;
    return same === 1 ? '[[' + t + ']]' : '[[' + entry.id + (t ? '|' + t : '') + ']]';
  }

  function isNoteEntry(e) { return (Schema.layoutOf(e) === 'text' || Schema.layoutOf(e) === 'text_link') && !e.__deleted && !e.__draft; }

  /* "use this in…": put a save into a note you are writing (as an
     embedded card, at the end) or start a note with it. */
  function useIn(entry) {
    var box = el('div', 'd-use');
    var input = el('input', 'd-field d-use__find');
    input.type = 'search';
    input.placeholder = 'add to a note…';
    input.setAttribute('aria-label', 'add to a note');
    var list = el('ul', 'd-use__list');
    var fresh = button('text-btn', 'new note with it', 'start a note with this in it', function () {
      if (C().newNote) C().newNote('![' + linkTo(entry) + ']\n\n');
    });
    box.append(input, list, fresh);

    function paint() {
      list.innerHTML = '';
      var q = input.value.trim().toLowerCase();
      var notes = C().entries().filter(function (e) {
        return isNoteEntry(e) && e.id !== entry.id && (!q || Card.entryTitle(e).toLowerCase().indexOf(q) !== -1);
      }).sort(function (a, b) { return String(b.updated || b.created).localeCompare(String(a.updated || a.created)); });
      notes.slice(0, q ? 8 : 4).forEach(function (n) {
        var li = el('li');
        li.appendChild(button('text-btn', Card.entryTitle(n) || 'untitled note', 'add it at the end of this note', function () { addTo(n); }));
        list.appendChild(li);
      });
      if (q && !notes.length) list.appendChild(el('li', 'd-use__none', 'no note called that'));
    }

    function addTo(n) {
      var line = '![' + linkTo(entry) + ']';
      var have = bodies.has(n.id) ? Promise.resolve(bodies.get(n.id))
        : n.note ? Notes.read(n.note).then(function (t) { return t != null ? t : n.text || ''; })
        : Promise.resolve(n.text || '');
      have.then(function (body) {
        if (body.indexOf(line) !== -1) { toast('already in ' + (Card.entryTitle(n) || 'that note')); return; }
        return saveNote(n.id, String(body).replace(/\s+$/, '') + (body.trim() ? '\n\n' : '') + line + '\n').then(function () {
          input.value = '';
          paint();
          toast('added to ' + (Card.entryTitle(n) || 'the note'), 'ok');
          paintSide();
        });
      }).catch(function (err) { toast(err.message || String(err), 'bad'); });
    }

    input.addEventListener('input', paint);
    paint();
    return box;
  }

  /* [[ in a text box offers what to link to. */
  function wikiAssist(area, pick) {
    var items = [];
    var at = 0;
    var start = -1;
    function shut() { pick.hidden = true; start = -1; items = []; }
    function title(e) { return Card.entryTitle(e).replace(/…$/, '').trim(); }
    function update() {
      var v = area.value;
      var caret = area.selectionStart;
      var open = v.lastIndexOf('[[', caret);
      var typed = open === -1 ? '' : v.slice(open + 2, caret);
      if (open === -1 || /\]\]|\n/.test(typed) || typed.length > 60) { shut(); return; }
      var q = typed.toLowerCase();
      var list = C().entries().filter(function (e) { return !e.__deleted && !e.__draft && e.id !== detail.id; })
        .map(function (e) { return { e: e, t: title(e), i: title(e).toLowerCase().indexOf(q) }; })
        .filter(function (x) { return x.t && x.i !== -1; })
        .sort(function (a, b) { return a.i - b.i || a.t.length - b.t.length; })
        .slice(0, 7);
      if (!list.length) { shut(); return; }
      start = open;
      items = list;
      at = Math.min(at, list.length - 1);
      paint();
    }
    function paint() {
      pick.innerHTML = '';
      items.forEach(function (x, i) {
        var li = el('li', 'wiki-pick__item' + (i === at ? ' is-on' : ''));
        li.appendChild(el('span', 'wiki-pick__kind', Schema.kindOf(x.e)));
        li.appendChild(el('span', 'wiki-pick__title', x.t));
        li.addEventListener('mousedown', function (ev) { ev.preventDefault(); choose(i); });
        pick.appendChild(li);
      });
      pick.hidden = false;
    }
    function choose(i) {
      var x = items[i];
      if (!x || start < 0) return;
      var t = x.t.replace(/[\[\]|#]/g, '').trim();
      var same = C().entries().filter(function (e) { return title(e).toLowerCase() === x.t.toLowerCase(); }).length;
      var link = same > 1 || !t ? '[[' + x.e.id + '|' + (t || x.e.id) + ']]' : '[[' + t + ']]';
      var v = area.value;
      var caret = area.selectionStart;
      var after = v.slice(caret).replace(/^[^\[\]\n]*\]\]/, '');
      area.value = v.slice(0, start) + link + after;
      var pos = start + link.length;
      area.setSelectionRange(pos, pos);
      shut();
      area.dispatchEvent(new Event('input'));
    }
    area.addEventListener('input', update);
    area.addEventListener('click', update);
    area.addEventListener('keydown', function (ev) {
      if (pick.hidden) return;
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        at = (at + (ev.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        paint();
      } else if (ev.key === 'Enter' || ev.key === 'Tab') {
        ev.preventDefault();
        choose(at);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        shut();
      }
    });
    area.addEventListener('blur', function () { setTimeout(shut, 150); });
  }

  function noteStage(entry, rt) {
    var id = entry.id;
    var edit = C().canEdit();
    var opts = detail.opts || {};
    var d = entry.derived || {};
    var sheet = el('div', 'd-sheet d-note' + (rt === 'quote' ? ' d-sheet--quote' : ''));

    var bar = el('div', 'd-note__bar');
    var seg = el('div', 'seg d-note__seg');
    var writeB = button('', 'write', 'edit the text');
    var readB = button('', 'read', 'see it rendered, links and all');
    seg.append(writeB, readB);
    if (edit) bar.appendChild(seg);
    var where = el('span', 'd-note__where');
    if (entry.note) where.textContent = String(entry.note).replace(/^notes\//, '').replace(/\.md$/, '');
    bar.appendChild(where);
    sheet.appendChild(bar);

    if (d.conflictOf) {
      var orig = C().byId(d.conflictOf);
      var hint = el('p', 'd-note__hint', 'a copy kept because this note changed in two places at once. ');
      if (orig) hint.appendChild(button('text-btn', 'open the other one', null, function () { open(orig); }));
      hint.appendChild(document.createTextNode(' keep the one you want, delete the other.'));
      sheet.appendChild(hint);
    }
    if (d.noteMissing) sheet.appendChild(el('p', 'd-note__hint', 'the file of this note is gone from the vault. what is shown is its opening.'));

    var area = el('textarea', 'd-sheet__text d-note__text');
    area.placeholder = 'write…  [[ links to anything';
    area.spellcheck = true;
    area.rows = 6;
    var pick = el('ul', 'wiki-pick');
    pick.hidden = true;
    var write = el('div', 'd-note__write');
    write.append(area, pick);
    var view = el('div', 'd-note__view md');
    sheet.append(write, view);

    if (entry.url) sheet.appendChild(linkButton(entry.url, (entry.linkText || Card.siteOf(entry) || entry.url) + ' ↗', 'd-sheet__link'));

    var body = '';
    var mode = 'read';
    function paintView() {
      view.innerHTML = '';
      if (!body.trim()) { view.appendChild(el('p', 'd-note__empty', edit ? 'nothing written yet' : '')); return; }
      Notes.render(view, body, {
        resolve: C().resolver ? C().resolver() : null,
        open: function (e) { open(e); },
        embed: embedTile,
        toggle: edit ? function (line) {
          body = Notes.toggleTask(body, line);
          area.value = body;
          saved = body;
          saveNote(id, body);
          paintView();
        } : null
      });
    }
    function setMode(m) {
      mode = edit ? m : 'read';
      write.hidden = mode !== 'write';
      view.hidden = mode !== 'read';
      writeB.classList.toggle('is-on', mode === 'write');
      readB.classList.toggle('is-on', mode === 'read');
      writeB.setAttribute('aria-pressed', mode === 'write' ? 'true' : 'false');
      readB.setAttribute('aria-pressed', mode === 'read' ? 'true' : 'false');
      if (mode === 'read') paintView();
      else requestAnimationFrame(function () { autosize(area); });
    }
    writeB.addEventListener('click', function () { setMode('write'); area.focus(); });
    readB.addEventListener('click', function () { setMode('read'); });

    var timer = null;
    var saved = null;   /* the text as last saved */
    function commit() {
      clearTimeout(timer);
      if (area.value === saved) return;
      body = area.value;
      saved = body;
      saveNote(id, body);
    }
    area.addEventListener('input', function () {
      autosize(area);
      bodies.set(id, area.value);
      clearTimeout(timer);
      timer = setTimeout(commit, 900);
    });
    area.addEventListener('blur', commit);
    area.addEventListener('keydown', function (ev) {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') { ev.preventDefault(); commit(); setMode('read'); }
    });
    if (edit) wikiAssist(area, pick);

    function start(text) {
      body = text == null ? '' : String(text);
      area.value = body;
      bodies.set(id, body);
      /* A new note (or one handed over from the composer) is saved
         on its first change or when left, whatever is in it. */
      saved = entry.__draft || opts.body != null ? null : body;
      var m = opts.write || !body.trim() ? 'write' : looksMarked(body) ? 'read' : 'write';
      setMode(m);
      if (mode === 'write' && (opts.write || entry.__draft)) {
        requestAnimationFrame(function () {
          area.focus();
          area.setSelectionRange(area.value.length, area.value.length);
        });
      }
    }

    if (opts.body != null) start(opts.body);
    else if (bodies.has(id) && entry.__dirty) start(bodies.get(id));
    else if (entry.note) {
      view.appendChild(el('p', 'd-note__empty', 'opening the note…'));
      write.hidden = true;
      Notes.read(entry.note).then(function (text) {
        if (detail.id !== id) return;
        start(text != null ? text : entry.text || '');
      }).catch(function (err) {
        if (detail.id !== id) return;
        start(entry.text || '');
        toast('only the opening is here: ' + (err.message || err), 'bad', 5000);
      });
    } else start(entry.text || '');
    return sheet;
  }

  /* Your note on another entry: private, a file in the vault. */
  function annotationBox(entry) {
    var id = entry.id;
    var path = Notes.annotationPath(id);
    var wrap = el('div', 'd-anno');
    var area = el('textarea', 'd-field d-anno__text');
    area.placeholder = 'what you make of it. [[ links to anything';
    area.rows = 2;
    var pick = el('ul', 'wiki-pick');
    pick.hidden = true;
    wrap.append(area, pick);
    wrap.appendChild(el('p', 'd-hint', Schema.isPublic(entry)
      ? 'only in your vault, even though this is published.'
      : 'only in your vault.'));

    function fill(text) {
      area.value = text || '';
      requestAnimationFrame(function () { autosize(area); });
    }
    if (annoTexts.has(id)) fill(annoTexts.get(id));
    else if (C().annotated(id)) {
      area.disabled = true;
      area.placeholder = 'opening your note…';
      Notes.read(path).then(function (text) {
        annoTexts.set(id, text || '');
        if (detail.id === id) fill(text);
      }).catch(function () {
        area.placeholder = 'your note is not reachable right now';
      }).then(function () {
        area.disabled = false;
        if (area.placeholder.indexOf('opening') === 0) area.placeholder = 'what you make of it. [[ links to anything';
      });
    }

    var timer = null;
    function commit() {
      clearTimeout(timer);
      var text = area.value;
      if (text === (annoTexts.get(id) || '') && (text || !C().annotated(id))) return;
      annoTexts.set(id, text);
      var job = text.trim()
        ? Notes.write(path, text)
        : window.ClosetStore.blobs.remove(path).catch(function () {}).then(function () {
          return Vault.removeLater([path]);
        });
      job.then(function () { return C().annotationSaved(id, text.trim() ? text : ''); })
        .catch(function (err) { toast('your note is not saved: ' + (err.message || err), 'bad', 6000); });
    }
    area.addEventListener('input', function () {
      autosize(area);
      clearTimeout(timer);
      timer = setTimeout(commit, 1200);
    });
    area.addEventListener('blur', commit);
    wikiAssist(area, pick);
    return wrap;
  }

  /* What links here: notes, and your notes on other things. */
  function linkedFrom(entry) {
    var back = C().backlinks ? C().backlinks(entry.id) : [];
    var rows = back.map(function (b) { return { e: C().byId(b.id), on: b.on }; }).filter(function (x) { return x.e; });
    if (!rows.length) return null;
    var list = el('ul', 'd-links');
    rows.forEach(function (x) {
      var li = el('li', 'd-links__item');
      li.appendChild(el('span', 'd-links__kind', x.on ? 'your note on' : Schema.kindOf(x.e)));
      li.appendChild(button('d-links__go', Card.entryTitle(x.e), 'open it', function () { open(x.e); }));
      list.appendChild(li);
    });
    return list;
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

  /* ---------------- highlighting in the reader ----------------
     Select a passage in an archived copy and a **highlight** button
     appears over it. It saves the passage as the extension would: a
     quote pointing at the passage (#:~:text=…), filed under this page
     by `of`, private like every new save, saved locally first. */

  var hlPick = { btn: null, entry: null, text: '' };

  function hlButton() {
    if (hlPick.btn) return hlPick.btn;
    var b = el('button', 'reader-hl-btn', 'highlight');
    b.type = 'button';
    b.hidden = true;
    b.title = 'keep this passage, filed under this page';
    /* Keep the selection: a mousedown would clear it before the click. */
    b.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    b.addEventListener('click', function () { keepHighlight(); });
    document.body.appendChild(b);
    hlPick.btn = b;
    document.addEventListener('selectionchange', function () {
      var sel = window.getSelection();
      if (!sel || sel.isCollapsed) hideHlButton();
    });
    $('detailStage').addEventListener('scroll', hideHlButton, { passive: true });
    return b;
  }

  function hideHlButton() {
    if (hlPick.btn) hlPick.btn.hidden = true;
  }

  function readerHighlights(entry, body) {
    if (!C().canEdit() || !window.ClosetCapture || !entry.url) return;
    var check = function () {
      setTimeout(function () {
        var sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.rangeCount) { hideHlButton(); return; }
        /* Only what lies in the article: a triple-click runs on past it. */
        var range = sel.getRangeAt(0).cloneRange();
        if (!range.intersectsNode(body)) { hideHlButton(); return; }
        if (!body.contains(range.startContainer)) range.setStart(body, 0);
        if (!body.contains(range.endContainer)) range.setEnd(body, body.childNodes.length);
        var text = range.toString().replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
        if (text.length < 3) { hideHlButton(); return; }
        var r = range.getBoundingClientRect();
        var b = hlButton();
        hlPick.entry = entry;
        hlPick.text = text;
        b.hidden = false;
        var w = b.offsetWidth || 90;
        var x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
        var y = r.top > 56 ? r.top - 44 : r.bottom + 10;
        b.style.left = Math.round(x) + 'px';
        b.style.top = Math.round(y) + 'px';
      }, 0);
    };
    body.addEventListener('mouseup', check);
    body.addEventListener('keyup', check);
    body.addEventListener('touchend', check);
  }

  function keepHighlight() {
    var entry = hlPick.entry;
    var text = hlPick.text;
    hideHlButton();
    if (!entry || !text || detail.id !== entry.id) return;
    var q = window.ClosetCapture.fromSelection(
      { text: text, url: entry.url, title: Card.entryTitle(entry) },
      { source: 'reader', fragment: true }
    );
    q.of = entry.id;
    C().keep([q]).then(function (saved) {
      var sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      if (detail.id === entry.id) paintDetail();
      var made = saved && saved[0];
      toast('highlighted', 'ok', 4500, made ? {
        label: 'undo',
        fn: function () {
          C().remove(made).then(function () { if (detail.id === entry.id) paintDetail(); });
        }
      } : null);
    }).catch(function (err) { toast(err.message || 'could not save the highlight', 'bad'); });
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
      readerHighlights(entry, body);
      followReading(entry, d.content, body, label);
    }).catch(function (err) {
      host.innerHTML = '';
      host.appendChild(el('p', 'reader__loading', err.message));
    });
  }

  /* ---------------- where you stopped reading ----------------
     Per archived text, on this device (meta `reading`): how far down
     the reader you were, as a share of its length, so it holds on a
     phone and a laptop alike. Opening it again goes back there;
     reaching the end counts the entry as seen, for Resurface. */

  var reading = { map: null, timer: null, off: null };
  var READING_MAX = 500;

  function readingMap() {
    var S = window.ClosetStore;
    if (reading.map) return Promise.resolve(reading.map);
    if (!S) return Promise.resolve({});
    return S.meta.get('reading', {}).then(function (m) { reading.map = m || {}; return reading.map; });
  }

  function saveReading() {
    var S = window.ClosetStore;
    var m = reading.map;
    if (!S || !m) return;
    var keys = Object.keys(m);
    if (keys.length > READING_MAX) {
      keys.sort(function (a, b) { return (m[a].t || 0) - (m[b].t || 0); })
        .slice(0, keys.length - READING_MAX).forEach(function (k) { delete m[k]; });
    }
    S.meta.set('reading', m).catch(function () {});
  }

  /* The stage scrolls on its own on a wide screen; on a phone the
     whole detail view does. */
  function readerScroller() {
    var stage = $('detailStage');
    return getComputedStyle(stage).overflowY === 'visible' ? $('detail') : stage;
  }

  function followReading(entry, path, body, label) {
    if (reading.off) reading.off();
    if (!path || !window.ClosetStore) return;
    var sc = readerScroller();
    function span() {
      var top = body.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
      return { top: top, len: Math.max(1, body.offsetHeight - sc.clientHeight * 0.6) };
    }
    readingMap().then(function (m) {
      if (detail.id !== entry.id || !body.isConnected) return;
      var was = m[path];
      if (was && was.r > 0.02 && was.r < 0.97) {
        var place = function () { var s = span(); sc.scrollTop = s.top + was.r * s.len - 80; };
        requestAnimationFrame(place);
        setTimeout(function () { if (detail.id === entry.id && sc.scrollTop < 10) place(); }, 400);
        var note = el('span', 'reader__offline', ' · back where you stopped, ' + Math.round(was.r * 100) + '% in · ');
        note.appendChild(button('text-btn reader__top', 'from the top', 'start reading from the beginning', function () {
          sc.scrollTop = Math.max(0, span().top - 120);
        }));
        label.appendChild(note);
      } else if (was && was.done) {
        label.appendChild(el('span', 'reader__offline', ' · read'));
      }
      var onScroll = function () {
        clearTimeout(reading.timer);
        reading.timer = setTimeout(function () {
          if (detail.id !== entry.id || !body.isConnected) return;
          var s = span();
          var r = Math.min(1, Math.max(0, (sc.scrollTop - s.top + 80) / s.len));
          var end = r >= 0.97;
          var before = m[path] || {};
          m[path] = { r: Math.round(r * 1000) / 1000, t: Date.now() };
          if (end || before.done) m[path].done = true;
          saveReading();
          if (end && !before.done) markSeen(entry.id, 'seen');
        }, 400);
      };
      sc.addEventListener('scroll', onScroll, { passive: true });
      reading.off = function () { sc.removeEventListener('scroll', onScroll); clearTimeout(reading.timer); reading.off = null; };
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

    /* what it is, and when: the kind is yours to correct */
    var top = el('p', 'd-kicker');
    if (edit) top.appendChild(kindPicker(entry));
    else top.appendChild(el('span', 'd-kicker__kind', Schema.kindOf(entry)));
    if (entry.created) top.appendChild(el('span', null, 'saved ' + day(entry.created)));
    if (entry.public === false && C().signedIn()) top.appendChild(el('span', 'd-badge', 'private'));
    if (entry.__dirty) top.appendChild(el('span', 'd-badge d-badge--warn', 'not synced'));
    if (d.dead) top.appendChild(el('span', 'd-badge d-badge--bad', 'dead link'));
    side.appendChild(top);

    /* title */
    if (edit) {
      /* A note with no title yet is named by its first line. */
      var untitled = (rt === 'text' || rt === 'text_link') && !entry.title;
      /* A guessed title (an import's caption line) gives way to the
         machine's name: the field starts empty, the name shows as its
         placeholder, and typing makes the title yours. */
      var named = Schema.machineTitle(entry);
      var title = liveText(entry, 'title', 'd-title', untitled
        ? (firstLineOf(entry.text) || 'untitled note') : Card.entryTitle(entry), named ? '' : null);
      title.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); title.blur(); }
      });
      side.appendChild(title);
    } else {
      side.appendChild(el('h2', 'd-title', Card.entryTitle(entry)));
    }
    /* Your title stays on top; what the machines would call it sits
       quietly under it, and search finds both. */
    if (d.title && entry.title && !Schema.titleIsGuess(entry) &&
        String(d.title).trim().toLowerCase() !== String(entry.title).trim().toLowerCase() && C().signedIn()) {
      side.appendChild(el('p', 'd-aka', d.title));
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

    /* the rest of its group */
    var members = C().group(entry);
    if (members) side.appendChild(section((members.indexOf(entry) + 1) + ' of ' + members.length, groupStrip(entry, members, edit)));

    /* what the machines read off it */
    var plate = (rt === 'article' || rt === 'link') && !Card.pictureOf(entry);
    if (d.summary && !plate) side.appendChild(el('p', 'd-summary', d.summary));

    /* the pages it shares, as CI read them */
    var shares = sharesOf(entry);
    if (shares) side.appendChild(section(Card.linksOf(entry).length === 1 ? 'shares' : 'shares these', shares));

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

    /* your note on it, and what links here */
    var isNote = rt === 'text' || rt === 'text_link';
    if (Notes && edit && !isNote && C().hasVault && C().hasVault()) {
      side.appendChild(section('your note', annotationBox(entry), 'd-sec--note'));
    }
    var back = Notes ? linkedFrom(entry) : null;
    if (back) side.appendChild(section('linked from', back));
    if (Notes && edit && !isNote && !entry.__draft) side.appendChild(section('use this in', useIn(entry)));

    /* words: what it is to you. Any word, a subject, a use or a mood;
       stored as tags. */
    var tags = el('div', 'd-tags');
    (entry.tags || []).forEach(function (t) {
      var chipEl = el('span', 'd-tag');
      chipEl.appendChild(button('d-tag__name', '#' + t, 'everything with the word ' + t, function () {
        close();
        C().toggleTag(t);
      }));
      if (edit) {
        var x = button('d-tag__x', '×', 'remove ' + t, function () {
          changeGroup(function (e) { e.tags = e.tags.filter(function (y) { return y !== t; }); });
        });
        x.setAttribute('aria-label', 'remove ' + t);
        chipEl.appendChild(x);
      }
      tags.appendChild(chipEl);
    });
    /* Words it might take, one tap each: CI's first, then the words on
       things like it. Never shown to a visitor. Dismissing one means
       neither CI nor this offers it again. */
    if (edit) {
      var sugg = suggestTags(C().group(entry) || [entry]);
      var shown = Math.max(4, sugg.filter(function (s) { return s.ci; }).length);
      var hiddenTags = [];
      sugg.forEach(function (s, i) {
        var t = s.tag;
        var chipEl = el('span', 'd-tag d-tag--sugg');
        chipEl.appendChild(button('d-tag__name', '+ #' + t, s.ci ? 'add “' + t + '”: suggested from what it is' : 'add “' + t + '”: on things like it', function () {
          changeGroup(function (e) {
            if (e.tags.indexOf(t) === -1) e.tags.push(t);
            if (e.dismissedTags) e.dismissedTags = e.dismissedTags.filter(function (x) { return x !== t; });
          });
        }));
        var no = button('d-tag__x', '×', 'dismiss “' + t + '”: it will not be suggested again', function () {
          change(function (e) {
            e.dismissedTags = (e.dismissedTags || []).filter(function (x) { return x !== t; }).concat(t);
          });
        });
        no.setAttribute('aria-label', 'dismiss ' + t);
        chipEl.appendChild(no);
        if (i >= shown) { chipEl.hidden = true; hiddenTags.push(chipEl); }
        tags.appendChild(chipEl);
      });
      if (hiddenTags.length) {
        var moreTags = button('text-btn', hiddenTags.length + ' more', 'other words it might take', function () {
          hiddenTags.forEach(function (c) { c.hidden = false; });
          moreTags.remove();
        });
        tags.appendChild(moreTags);
      }
      var fromCi = sugg.filter(function (s) { return s.ci; }).map(function (s) { return s.tag; });
      if (fromCi.length > 1) {
        tags.appendChild(button('text-btn', 'accept suggested', 'add every word suggested from what it is', function () {
          changeGroup(function (e) { fromCi.forEach(function (t) { if (e.tags.indexOf(t) === -1) e.tags.push(t); }); });
        }));
      }
    }
    if (edit) {
      var input = el('input', 'd-tag-input');
      input.id = 'dTagInput';
      input.placeholder = 'any word';
      input.autocomplete = 'off';
      input.autocapitalize = 'off';
      input.spellcheck = false;
      input.enterKeyHint = 'done';
      var commitTags = function () {
        var add = input.value.split(',').map(function (s) { return s.trim().toLowerCase().replace(/^#/, ''); }).filter(Boolean);
        input.value = '';
        if (!add.length) return;
        changeGroup(function (e) {
          add.forEach(function (t) {
            if (e.tags.indexOf(t) === -1) e.tags.push(t);
            if (e.dismissedTags) e.dismissedTags = e.dismissedTags.filter(function (x) { return x !== t; });
          });
        });
      };
      var tagSugg = suggester(input, function () {
        return C().knownTags().filter(function (t) { return entry.tags.indexOf(t) === -1; });
      }, commitTags, '#');
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ',') { ev.preventDefault(); commitTags(); }
        else if (ev.key === 'Backspace' && !input.value && entry.tags.length) {
          var last = entry.tags[entry.tags.length - 1];
          changeGroup(function (e) { e.tags = e.tags.filter(function (y) { return y !== last; }); });
        }
      });
      input.addEventListener('change', commitTags);
      tags.append(input, tagSugg);
    }
    if ((entry.tags || []).length || edit) side.appendChild(section('words', tags));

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

    /* piles: where it is right now */
    if (edit && !entry.__draft) side.appendChild(section('piles', listsBox(entry)));

    /* the lenses that show it: nothing to do, just where it turns up */
    if (C().signedIn() && !entry.__draft) {
      var through = lensesShowing(entry);
      if (through.length) {
        var lbox = el('div', 'd-tags');
        through.forEach(function (s) {
          var chipEl = el('span', 'd-tag d-tag--lens');
          chipEl.appendChild(button('d-tag__name', '◎ ' + s.name, 'look through ' + s.name, function () {
            close();
            C().setQuery(s.query);
          }));
          lbox.appendChild(chipEl);
        });
        side.appendChild(section('seen through', lbox));
      }
    if (window.ClosetOffline && C().hasVault && C().hasVault() && !entry.__draft) {
      side.appendChild(section('offline', offlineBox(entry)));
    }
    }

    /* its own file: here, on its way, or only where it came from */
    if (edit && !entry.__draft && Schema.copyState(entry)) side.appendChild(section('a copy', copyBox(entry, vault)));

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

    /* How it is shot, in camera words: each one a search, so shot
       references find each other ("close-up", "low key"). */
    if ((d.look || []).length) {
      var looks = el('div', 'd-tags');
      d.look.forEach(function (w) {
        var chipEl = el('span', 'd-tag d-tag--object');
        chipEl.appendChild(button('d-tag__name', w, 'everything shot like this: ' + w, function () {
          close();
          C().setQuery('"' + w + '"');
        }));
        looks.appendChild(chipEl);
      });
      side.appendChild(section('how it looks', looks));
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
    if (d.transcript && C().signedIn()) {
      var said = el('p', 'd-ocr d-transcript', d.transcript.length > 1200 ? d.transcript.slice(0, 1200) + '…' : d.transcript);
      side.appendChild(section('said in the video', said));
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

    /* the entry itself, for anything the panel does not reach */
    if (edit && !entry.__draft) side.appendChild(rawBox(entry));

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
          /* Next: the rest of its group first, then the wall. */
          var kin = (C().group(e) || []).filter(function (x) { return x.id !== e.id; });
          var at = (C().group(e) || []).indexOf(e);
          var list = C().visible();
          var i = wallIndex(list, e);
          var after = kin.length ? kin[Math.min(at, kin.length - 1)] : list[i + 1] || list[i - 1] || null;
          C().remove(e).then(function () {
            toast('deleted: gone from GitHub after the sync', 'ok');
            if (detail.opts && detail.opts.peek) close();
            else if (after) open(after); else close();
          }).catch(function (err) { toast(err.message, 'bad'); });
        }));
      }
      side.appendChild(danger);
    } else if (!C().signedIn() && window.ClosetStore && document.documentElement.classList.contains('is-app')) {
      side.appendChild(el('p', 'd-hint', 'sign in to edit, tag and publish.'));
    }
  }

  /* What it is. The machines' guess until you say otherwise; saying
     so is kept as `kind` and CI never overrules it. */
  function kindPicker(entry) {
    var d = entry.derived || {};
    var guess = d.kind && Schema.KINDS[d.kind] ? d.kind : '';
    var sel = el('select', 'd-kind');
    sel.title = entry.kind ? 'what you said it is' : 'what the machines think it is: change it if they are wrong';
    sel.setAttribute('aria-label', 'what it is');
    Object.keys(Schema.KINDS).forEach(function (k) {
      var o = el('option', null, k + (k === guess && entry.kind && entry.kind !== guess ? ' (guessed)' : ''));
      o.value = k;
      sel.appendChild(o);
    });
    sel.value = Schema.kindOf(entry);
    if (entry.kind) sel.classList.add('is-yours');
    sel.addEventListener('change', function () {
      var v = sel.value;
      /* The kind can change the card (a note becomes a quote), so the
         stage is drawn again, not only the side. */
      change(function (e) {
        if (v === guess) delete e.kind;
        else e.kind = v;
      }, { quiet: true }).then(function () {
        if (current()) paintDetail();
      });
    });
    return sel;
  }

  /* Whether the thing itself is in the archive. A file saved by its
     address is copied by CI unasked; a video on a site, or a post
     saved by its link, only when you ask (`keep`). Nothing fetches
     from those sites yet, so asking marks it to be found
     (is:keeping) when something does. */
  function copyBox(entry, vault) {
    var state = Schema.copyState(entry);
    var d = entry.derived || {};
    var host = entry.youtubeId ? 'youtube.com' : Card.hostOf(entry.url || d.fetchedFrom || entry.src || '') || 'the site';
    var box = el('div');
    if (state === 'kept') {
      box.appendChild(el('p', 'd-hint d-hint--top', (entry.url || d.fetchedFrom)
        ? 'its file is in the archive: it stays if ' + host + ' takes it down.'
        : 'its file is in the archive.'));
      return box;
    }
    if (/^https?:/i.test(entry.src || '')) {
      box.appendChild(el('p', 'd-hint d-hint--top',
        d.dead ? 'gone from ' + host + ': there is nothing left to copy.'
          : d.tooBig ? 'too big to copy (over ' + Math.round(Schema.LARGE_MEDIA_BYTES / 1048576) + ' MB). to keep it, download it and drop the file in.'
            : vault ? 'plays from ' + host + ' until CI copies it into the vault, on its next run.'
              : 'plays from ' + host + ': with no vault, nothing copies it.'));
      return box;
    }
    var keep = !!entry.keep;
    var seg = el('div', 'seg d-seg');
    [['link only', false], ['keep a copy', true]].forEach(function (opt) {
      var b = button(keep === opt[1] ? 'is-on' : '', opt[0], null, function () {
        if (keep === opt[1]) return;
        change(function (e) { if (opt[1]) e.keep = true; else delete e.keep; })
          .then(function () { C().refresh(); });
      });
      b.setAttribute('aria-pressed', keep === opt[1] ? 'true' : 'false');
      seg.appendChild(b);
    });
    box.appendChild(seg);
    box.appendChild(el('p', 'd-hint', keep
      ? 'asked for. nothing copies from ' + host + ' yet: it waits, and is:keeping finds it.'
      : 'only on ' + host + '. if it goes from there, it is gone here too.'));
    return box;
  }

  /* The pages a post or note links to: each with its archived copy,
     when there is one, readable here. */
  function sharesOf(entry) {
    var links = Card.linksOf(entry);
    if (!links.length) return null;
    var box = el('div', 'd-shares');
    links.forEach(function (l) {
      var item = el('div', 'd-share');
      var a = el('a', 'd-share__link');
      a.href = l.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.appendChild(el('span', 'd-share__site', [l.site || Card.hostOf(l.url), l.author, l.dead ? 'dead link' : ''].filter(Boolean).join(' · ')));
      a.appendChild(el('span', 'd-share__title', (l.title || l.url) + ' ↗'));
      item.appendChild(a);
      if (l.summary) item.appendChild(el('p', 'd-share__sum', l.summary));
      if (l.content && C().signedIn()) {
        var reading = detail.shared === l.url;
        if (reading) item.classList.add('is-reading');
        item.appendChild(button('text-btn', reading ? 'reading it ←' : 'read the archived copy',
          reading ? 'back to the post' : 'read the page as it was kept, in the big space', function () {
            detail.shared = reading ? null : l.url;
            paintStage(entry);
            paintSide();
            $('detailStage').scrollTop = 0;
          }));
      }
      box.appendChild(item);
    });
    return box;
  }

  function readArchived(entry, path, host) {
    var O = window.ClosetOffline;
    host.appendChild(el('p', 'reader__loading', 'fetching the archived copy…'));
    var got = texts.has(path) ? Promise.resolve(texts.get(path))
      : O ? O.text(path)
        : Vault.readPrivate(path).then(function (blob) {
          if (!blob) throw new Error('the archived copy is not in the vault');
          return blob.text();
        });
    got.then(function (text) {
      texts.set(path, text);
      if (detail.id !== entry.id) return;
      host.innerHTML = '';
      var label = el('p', 'reader__label', 'archived copy, kept by CI');
      host.appendChild(label);
      var body = el('div', 'reader__body');
      host.appendChild(body);
      renderText(body, text);
      followReading(entry, path, body, label);
    }).catch(function (err) {
      host.innerHTML = '';
      host.appendChild(el('p', 'reader__loading', err.message));
    });
  }

  /* Its piles: each one a way back to the pile, out of it, or on to
     another; then the piles it could go in (today first), one tap
     each; and a field for a new one. A word is never offered here:
     words have their own row. */
  var pileMove = { id: null, from: null };

  function listsBox(entry) {
    var box = el('div', 'd-tags');
    var id = listId(entry);
    var group = C().group(entry) || [entry];
    var moving = pileMove.id === entry.id ? pileMove.from : null;
    listsHolding(entry).forEach(function (s) {
      var chipEl = el('span', 'd-tag d-tag--list' + (moving === s.name ? ' is-moving' : ''));
      chipEl.appendChild(button('d-tag__name', s.name, 'open the pile ' + s.name, function () {
        close();
        C().setQuery(listQuery(s.name));
      }));
      var mv = button('d-tag__x d-tag__mv', '→', 'move it from ' + s.name + ' to another pile', function () {
        pileMove = moving === s.name ? { id: null, from: null } : { id: entry.id, from: s.name };
        paintSide();
      });
      mv.setAttribute('aria-label', 'move out of ' + s.name);
      chipEl.appendChild(mv);
      var x = button('d-tag__x', '×', 'take it out of ' + s.name, function () {
        var held = heldId(s, entry);
        stepList(s.name, { op: 'remove', id: held }).then(function () { paintSide(); });
      });
      x.setAttribute('aria-label', 'take out of ' + s.name);
      chipEl.appendChild(x);
      box.appendChild(chipEl);
    });
    function putIn(name) {
      return stepList(name, { op: 'add', id: id }).then(function () {
        toast('into ' + name, 'ok', 1800);
        paintSide();
      });
    }
    var offers = offerPiles(group);
    if (moving) {
      /* Moving: every other pile, today first. */
      var row = el('div', 'd-move');
      row.appendChild(el('span', 'd-move__lead', 'move from ' + moving + ' to'));
      offers.filter(function (s) { return s.name !== moving; }).forEach(function (s) {
        var chipEl = el('span', 'd-tag d-tag--sugg d-tag--pile');
        chipEl.appendChild(button('d-tag__name', '→ ' + s.name, 'move it from ' + moving + ' to ' + s.name, function () {
          var from = moving;
          pileMove = { id: null, from: null };
          movePile([entry], from, s.name).then(function () {
            toast('moved from ' + from + ' to ' + s.name, 'ok', 2200);
            paintSide();
          });
        }));
        row.appendChild(chipEl);
      });
      row.appendChild(button('text-btn', 'cancel', null, function () { pileMove = { id: null, from: null }; paintSide(); }));
      box.appendChild(row);
      return box;
    }
    /* The likeliest four, and the rest a tap away. */
    var rest = [];
    offers.forEach(function (s, i) {
      var chipEl = el('span', 'd-tag d-tag--sugg d-tag--pile');
      chipEl.appendChild(button('d-tag__name', '+ ' + s.name, s.name === TODAY && !spaces.list.some(function (x) { return x.name === TODAY; })
        ? 'start today: a pile for what you want at hand' : 'put it in ' + s.name, function () {
        putIn(s.name);
      }));
      if (i >= 4) { chipEl.hidden = true; rest.push(chipEl); }
      box.appendChild(chipEl);
    });
    if (rest.length) {
      var more = button('text-btn', 'all ' + (rest.length + 4), 'every pile it could go in', function () {
        rest.forEach(function (c) { c.hidden = false; });
        more.remove();
      });
      box.appendChild(more);
    }
    var input = el('input', 'd-tag-input');
    input.placeholder = 'a new pile';
    input.autocomplete = 'off';
    input.enterKeyHint = 'done';
    var holding = listsHolding(entry).map(function (s) { return s.name; });
    var commit = function () {
      var name = input.value.trim();
      input.value = '';
      if (!name) return;
      var same = spaces.list.filter(function (s) { return s.name.toLowerCase() === name.toLowerCase(); })[0];
      if (same && !isList(same)) {
        toast('“' + same.name + '” is ' + (spaceTag(same) ? 'a word (#' + spaceTag(same) + '), not a pile' : 'a lens, not a pile'), 'bad');
        return;
      }
      stepList(same ? same.name : name, { op: 'add', id: id }).then(function () {
        toast(same ? 'into ' + same.name : 'made the pile “' + name + '”', 'ok', 1800);
        paintSide();
      });
    };
    var pileSugg = suggester(input, function () {
      return spaces.list.filter(function (s) { return isList(s) && holding.indexOf(s.name) === -1; }).map(function (s) { return s.name; });
    }, commit);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
    });
    input.addEventListener('change', commit);
    box.append(input, pileSugg);
    return box;
  }

  /* The entry as JSON: the escape hatch for anything the panel does
     not reach. The id stays; what the machines worked out (derived)
     is shown but kept as they wrote it. */
  function rawBox(entry) {
    var box = el('details', 'd-raw');
    box.appendChild(el('summary', null, 'as json'));
    var area = el('textarea', 'd-raw__text');
    area.spellcheck = false;
    var shown = Schema.compact(entry);
    area.value = JSON.stringify(shown, null, 2);
    area.rows = Math.min(24, area.value.split('\n').length + 1);
    var note = el('p', 'd-hint', 'edit and apply. the id and derived stay as they are.');
    var apply = button('pill-btn', 'apply', 'replace this entry with the json above', function () {
      var next;
      try { next = JSON.parse(area.value); } catch (err) { toast('not json: ' + err.message, 'bad'); return; }
      if (!next || typeof next !== 'object' || Array.isArray(next)) { toast('an entry is one json object', 'bad'); return; }
      change(function (e) {
        Object.keys(e).forEach(function (k) {
          if (k !== 'id' && k !== 'derived' && k.indexOf('__') !== 0) delete e[k];
        });
        Object.keys(next).forEach(function (k) {
          if (k !== 'id' && k !== 'derived' && k.indexOf('__') !== 0) e[k] = next[k];
        });
        Schema.normalise(e);
      }).then(function () {
        toast('applied', 'ok', 1500);
        C().refresh();
        paintDetail();
      });
    });
    box.append(area, note, apply);
    return box;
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
     resurface: three ways back in
       today      a few for today: saved around this day in an earlier
                  year, one from a tag you have been saving lately,
                  one never opened, then the longest unseen
       years ago  everything saved around this day in earlier years
       triage     every save once, newest tags first: keep, someday
                  (tagged `someday`) or drop. Imports bring in
                  everything ever saved; this is the pass over them.
                  Under the card, a tray: the words it might take on
                  the number row (1–9, 0 for any word) and the piles
                  it might go in on the row under it (q–o, p for a
                  new pile), so a save is filed without a pointer.
     What was shown, opened and kept is Vault.seenState(): seen.json
     in the vault, so every device agrees. Choices made with no
     connection wait in this browser and go with the next sync.

     With no connection the queue holds only what opens here
     (Offline.readable), and *keep offline* keeps the next fifty in a
     pack of their own, to go through on a plane.
     ============================================================== */

  var OLD_DAYS = 14;
  var DAY = 86400000;
  var rs = { queue: [], at: 0, confirm: false, mode: 'today', state: null, lean: false };
  var PACK_NEXT = 50;
  var MODE_NAMES = { today: 'resurface', year: 'years ago', triage: 'triage' };

  function canPack() {
    return !!(window.ClosetOffline && C().hasVault && C().hasVault());
  }

  /* Triage's own state. Words and piles change at once, like in the
     detail view. A verdict waits in `history` until you leave triage,
     so ← takes back anything, a drop included: a delete is pushed
     within seconds and could not be. `words` and `piles` are the
     tray's rows for the card on show, fixed while it is there so a
     key always means the same chip. */
  var tri = {
    history: [], tally: { keep: 0, someday: 0, drop: 0 },
    words: [], piles: [], typing: '', chain: Promise.resolve(), labels: null
  };
  var PILE_CODES = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO'];
  var HISTORY_MAX = 40;

  function seenNow() {
    if (rs.state) return Promise.resolve(rs.state);
    return Vault.seenState().then(function (st) {
      /* Before seen.json, "seen" lived in this browser only. */
      try {
        var old = JSON.parse(localStorage.getItem('closet.seen.v1') || 'null');
        if (old) {
          Object.keys(old).forEach(function (id) { if (!(st.seen[id] >= old[id])) { st.seen[id] = old[id]; markSeen(id, 'seen'); } });
          localStorage.removeItem('closet.seen.v1');
        }
      } catch (e) {}
      rs.state = st;
      return st;
    });
  }

  /* One at a time: each mark reads seen.json's row and writes it back,
     so two at once would lose one. Triage marks many in a burst. */
  var seenChain = Promise.resolve();
  function markSeen(id, kind, value) {
    if (rs.state) {
      if (kind === 'triaged') rs.state.triaged[id] = value; else rs.state[kind][id] = Date.now();
    }
    seenChain = seenChain.then(function () { return Vault.markSeen(id, kind, value); }).catch(function () {});
    return seenChain;
  }

  function made(e) { return Date.parse(e.created || '') || 0; }
  function shuffled(list) {
    return list.map(function (e) { return { e: e, r: Math.random() }; })
      .sort(function (a, b) { return a.r - b.r; }).map(function (k) { return k.e; });
  }

  /* Days between two dates' month-day, across the year boundary. */
  function dayGap(a, b) {
    var x = new Date(a), y = new Date(b);
    y.setFullYear(x.getFullYear());
    var d = Math.abs(x - y) / DAY;
    return Math.min(d, 365 - d);
  }

  function yearsAgo(e, now) {
    var t = made(e);
    if (!t || now - t < 300 * DAY || dayGap(now, t) > 3) return 0;
    return Math.max(1, Math.round((now - t) / (365.25 * DAY)));
  }

  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  function todayQueue(all, st) {
    var now = Date.now();
    var last = function (e) { return Math.max(st.seen[e.id] || 0, st.opened[e.id] || 0); };
    var byLeastSeen = function (a, b) { return last(a) - last(b); };
    var old = all.filter(function (e) { return made(e) < now - OLD_DAYS * DAY; });
    if (old.length < 3) old = all;
    var picked = [], used = new Set();
    function take(e, why) { if (e && !used.has(e.id)) { used.add(e.id); picked.push({ e: e, why: why }); } }

    /* Around this day, in earlier years: the two least seen. */
    shuffled(old.filter(function (e) { return yearsAgo(e, now); })).sort(byLeastSeen).slice(0, 2).forEach(function (e) {
      take(e, plural(yearsAgo(e, now), 'year') + ' ago this week');
    });

    /* A tag you have been saving lately, from long before. */
    var counts = {};
    all.forEach(function (e) {
      if (made(e) > now - 30 * DAY) (e.tags || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    });
    var hot = Object.keys(counts).filter(function (t) { return counts[t] >= 3; })
      .sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, 3);
    hot.forEach(function (t) {
      var from = shuffled(old.filter(function (e) {
        return !used.has(e.id) && made(e) < now - 60 * DAY && (e.tags || []).indexOf(t) !== -1;
      })).sort(byLeastSeen)[0];
      if (from && picked.length < 4) take(from, '#' + t + ', which you have been saving lately');
    });

    /* Never opened, never shown. */
    shuffled(old.filter(function (e) { return !used.has(e.id) && !st.opened[e.id] && !st.seen[e.id]; }))
      .slice(0, 2).forEach(function (e) { take(e, 'never opened'); });

    /* Then the longest unseen, never seen first. */
    shuffled(old).sort(byLeastSeen).forEach(function (e) { take(e, ''); });
    return picked;
  }

  function yearQueue(all) {
    var now = Date.now();
    return all.filter(function (e) { return yearsAgo(e, now); })
      .sort(function (a, b) { return made(a) - made(b); })
      .map(function (e) { return { e: e, why: plural(yearsAgo(e, now), 'year') + ' ago this week' }; });
  }

  /* Untriaged saves, the tags you used most recently first, each
     tag's saves newest first. Untagged ones come last. A post's
     pictures come up once: they are one thing. */
  function triageQueue(all, st) {
    var groups = {};
    all = all.filter(function (e) {
      if (st.triaged[e.id]) return false;
      if (!e.group) return true;
      if (groups[e.group]) return false;
      return (groups[e.group] = true);
    });
    var lastUse = {};
    all.forEach(function (e) {
      (e.tags || []).forEach(function (t) { if (!(lastUse[t] >= made(e))) lastUse[t] = made(e); });
    });
    var lead = function (e) {
      var best = null;
      (e.tags || []).forEach(function (t) { if (t !== 'someday' && (!best || lastUse[t] > lastUse[best])) best = t; });
      return best;
    };
    return all.filter(function (e) { return !st.triaged[e.id]; }).map(function (e) {
      var t = lead(e);
      return { e: e, t: t, k: t ? lastUse[t] : -1 };
    }).sort(function (a, b) {
      return b.k - a.k || (a.t || '').localeCompare(b.t || '') || made(b.e) - made(a.e);
    }).map(function (x) { return { e: x.e, why: x.t ? '#' + x.t : 'no tags' }; });
  }

  function resurface(mode) {
    if (typeof mode !== 'string') mode = rs.mode;
    if (mode === 'triage' && !C().canEdit()) mode = 'today';
    /* Leaving triage, or starting it over, settles what it decided. */
    settleTriage().then(function () {
      rs.mode = mode;
      var all = C().entries().filter(function (e) { return !e.__deleted && !e.__draft; });
      if (!all.length) { toast('nothing to resurface yet'); return; }
      /* No connection: only what opens here, so nothing comes up blank. */
      rs.lean = canPack() && navigator.onLine === false;
      if (rs.lean) all = all.filter(function (e) { return window.ClosetOffline.readable(e); });
      if (!all.length) { toast('nothing here opens with no connection. keep some offline first', 'bad', 4200); return; }
      return seenNow().then(function (st) {
        rs.queue = mode === 'year' ? yearQueue(all) : mode === 'triage' ? triageQueue(all, st) : todayQueue(all, st);
        rs.at = 0;
        tri.tally = { keep: 0, someday: 0, drop: 0 };
        Array.prototype.forEach.call($('resurfaceModes').children, function (b) {
          b.classList.toggle('is-on', b.getAttribute('data-mode') === mode);
          if (b.getAttribute('data-mode') === 'triage') b.hidden = !C().canEdit();
        });
        $('resurface').hidden = false;
        $('resurface').classList.toggle('is-triage', mode === 'triage');
        document.documentElement.classList.add('has-detail');
        trail('');
        if (mode === 'triage') keyLabels();
        showResurfaced();
      });
    });
  }

  function triaging() { return rs.mode === 'triage' && C().canEdit(); }

  /* The entry on show, as the canvas has it now: a sync may have
     swapped the object since the queue was made. */
  function shownEntry() {
    var item = rs.queue[rs.at];
    if (!item) return null;
    var now = C().byId(item.e.id);
    if (now) item.e = now;
    return item.e;
  }

  function membersOf(e) { return C().group(e) || [e]; }

  /* `how`: 'keep', 'someday', 'drop' or 'back', for the way the card
     on show leaves; nothing when it is shown fresh. */
  function showResurfaced(how) {
    rs.confirm = false;
    var stage = $('resurfaceStage');
    var leaving = stage.querySelector('.rs-card:not(.is-leaving)');
    stage.querySelectorAll('.resurface__done').forEach(function (n) { n.remove(); });
    if (leaving && how) {
      leaving.classList.add('is-leaving', 'is-' + how);
      leaving.addEventListener('animationend', function () { leaving.remove(); });
      setTimeout(function () { leaving.remove(); }, 600);
    } else {
      stage.innerHTML = '';
    }
    var entry = shownEntry();
    var item = rs.queue[rs.at];
    var canEdit = C().canEdit();
    var triage = triaging();
    var del = $('resurfaceDelete');
    del.hidden = !canEdit;
    del.textContent = '';
    del.classList.remove('pill-btn--bad');
    if (triage) del.append(el('kbd', null, '⌫'), document.createTextNode(' drop'));
    else del.textContent = 'delete';
    $('resurfaceLater').hidden = !triage;
    $('resurfaceBack').hidden = !(triage ? tri.history.length : rs.at > 0);
    paintProgress();

    if (!entry) {
      $('resurfacePack').hidden = true;
      $('resurfaceRandom').hidden = true;
      var done = el('div', 'resurface__done');
      done.appendChild(el('p', 'resurface__done-line', rs.mode === 'year' && !rs.queue.length
        ? 'nothing saved around this day before' : 'that’s everything for now'));
      var said = tally();
      if (triage && said) done.appendChild(el('p', 'resurface__tally', said));
      stage.appendChild(done);
      $('resurfaceWhen').textContent = triage && tri.history.length ? '← to take the last one back' : 'come back another day';
      $('resurfaceCount').textContent = '';
      $('resurfaceActs').hidden = !(triage && tri.history.length);
      Array.prototype.forEach.call($('resurfaceActs').children, function (b) { if (b.id !== 'resurfaceBack') b.hidden = true; });
      $('triage').hidden = true;
      return;
    }
    $('resurfaceActs').hidden = false;
    $('resurfaceShow').hidden = false;
    $('resurfaceKeep').hidden = false;
    var st = rs.state;
    var seen = Math.max(st.seen[entry.id] || 0, st.opened[entry.id] || 0);
    $('resurfaceCount').textContent = (triage
      ? (rs.queue.length - rs.at).toLocaleString() + ' left'
      : (rs.at + 1) + ' of ' + rs.queue.length) + (rs.lean ? ' on this device' : '');
    paintPackButton();
    var when = $('resurfaceWhen');
    when.textContent = '';
    if (item.why) when.appendChild(el('span', 'resurface__why', item.why));
    when.appendChild(document.createTextNode('saved ' + (ago(entry.created) || 'at some point') +
      ' · ' + (seen ? 'last seen ' + ago(new Date(seen).toISOString()) : 'not seen before')));

    /* The card, and in triage the rest of the pile under it. */
    var card = el('div', 'rs-card' + (how === 'back' ? ' is-returning' : how ? ' is-coming' : ''));
    if (triage && rs.queue.length - rs.at > 1) card.classList.add('is-deck');
    var tile = Card.createTile(entry, { showPrivate: C().signedIn() });
    tile.classList.add('resurface__tile');
    tile.addEventListener('click', function (ev) {
      if (card.dataset.swiped) { ev.preventDefault(); ev.stopPropagation(); delete card.dataset.swiped; return; }
      openResurfaced();
    });
    /* The face moves under a finger; the pile under it stays. */
    var face = el('div', 'rs-card__face');
    face.appendChild(tile);
    face.appendChild(el('span', 'rs-card__stamp rs-card__stamp--keep', 'keep'));
    face.appendChild(el('span', 'rs-card__stamp rs-card__stamp--drop', 'drop'));
    card.appendChild(face);
    if (triage) swipeable(card);
    stage.appendChild(card);
    markSeen(entry.id, 'seen');

    var keep = $('resurfaceKeep');
    keep.textContent = triage ? 'keep →' : 'next →';
    tri.typing = '';
    paintTray(true);
    if (!stage.contains(document.activeElement)) keep.focus({ preventScroll: true });
  }

  function paintProgress() {
    var n = rs.queue.length;
    $('resurfaceProgress').style.transform = 'scaleX(' + (n ? Math.min(1, rs.at / n) : 1) + ')';
  }

  function tally() {
    var t = tri.tally;
    return [t.keep ? t.keep + ' kept' : '', t.someday ? t.someday + ' for someday' : '', t.drop ? t.drop + ' dropped' : '']
      .filter(Boolean).join(' · ');
  }

  /* The line under the buttons: what the last verdict did, and how to
     take it back. */
  function trail(text) {
    var p = $('triTrail');
    p.textContent = text;
    p.classList.remove('is-new');
    if (text) { void p.offsetWidth; p.classList.add('is-new'); }
  }

  /* ---- the tray: words and piles, one key each ---- */

  /* Each physical key's name in the keyboard layout in use, where the
     browser says (Chromium); QWERTY's otherwise. */
  function keyLabels() {
    if (tri.labels || !navigator.keyboard || !navigator.keyboard.getLayoutMap) return;
    navigator.keyboard.getLayoutMap().then(function (map) {
      tri.labels = {};
      PILE_CODES.concat('KeyP').forEach(function (c) { if (map.get(c)) tri.labels[c] = map.get(c); });
      paintTray(false);
    }).catch(function () {});
  }
  function keyName(code) { return (tri.labels && tri.labels[code]) || code.slice(3).toLowerCase(); }

  function pileHolds(name, e) {
    var s = spaces.list.filter(function (x) { return isList(x) && x.name === name; })[0];
    return !!s && Schema.listIndex(s.ids, e) !== -1;
  }

  /* `fresh`: work the rows out again, for a new card. Otherwise only
     what is on and off changes, so nothing moves under a key. */
  function paintTray(fresh) {
    var box = $('triage');
    var e = shownEntry();
    if (!triaging() || !e) { box.hidden = true; return; }
    box.hidden = false;
    Array.prototype.forEach.call(box.querySelectorAll('.sugg-list'), function (n) { n.remove(); });
    /* A chip reached with Tab keeps the focus through the redraw. */
    var had = document.activeElement;
    var hadRow = !fresh && had && had.classList.contains('tri__chip') && had.matches(':focus-visible') ? had.parentNode : null;
    var hadAt = hadRow ? Array.prototype.indexOf.call(hadRow.children, had) : -1;
    var group = membersOf(e);
    if (fresh) {
      var own = (e.tags || []).filter(function (t) { return t !== 'someday'; });
      var offered = suggestTags(group, 12).map(function (s) { return s.tag; })
        .filter(function (t) { return t !== 'someday' && own.indexOf(t) === -1; });
      tri.words = own.concat(offered).slice(0, Math.max(9, own.length + 3));
      var holding = listsHolding(e).map(function (s) { return s.name; });
      var piles = offerPiles(group).map(function (s) { return s.name; })
        .filter(function (n) { return holding.indexOf(n) === -1; });
      tri.piles = holding.concat(piles).slice(0, Math.max(9, holding.length + 3));
    }

    var words = $('triWords');
    words.innerHTML = '';
    words.appendChild(el('span', 'tri__lead', 'words'));
    tri.words.forEach(function (t, i) {
      var on = (e.tags || []).indexOf(t) !== -1;
      words.appendChild(trayChip('#' + t, i < 9 ? String(i + 1) : '', on,
        (on ? 'take off #' : 'add #') + t, function () { toggleWord(t); }));
    });
    words.appendChild(tri.typing === 'word' ? trayInput('word') :
      trayChip('+ any word', '0', false, 'type a word (0)', function () { startTyping('word'); }, 'tri__chip--new'));

    var piles = $('triPiles');
    piles.innerHTML = '';
    piles.appendChild(el('span', 'tri__lead', 'piles'));
    tri.piles.forEach(function (n, i) {
      var on = pileHolds(n, e);
      piles.appendChild(trayChip(n, i < 9 ? keyName(PILE_CODES[i]) : '', on,
        (on ? 'take it out of ' : 'put it in ') + n, function () { togglePile(n); }, 'tri__chip--pile'));
    });
    piles.appendChild(tri.typing === 'pile' ? trayInput('pile') :
      trayChip('+ new pile', keyName('KeyP'), false, 'name a pile (' + keyName('KeyP') + ')', function () { startTyping('pile'); }, 'tri__chip--new'));
    if (hadRow && hadRow.children[hadAt] && hadRow.children[hadAt].tagName === 'BUTTON') hadRow.children[hadAt].focus({ preventScroll: true });
  }

  function trayChip(label, key, on, title, fn, cls) {
    var b = button('tri__chip' + (on ? ' is-on' : '') + (cls ? ' ' + cls : ''), null, title, fn);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (key) b.appendChild(el('kbd', 'tri__key', key));
    b.appendChild(el('span', 'tri__label', label));
    return b;
  }

  /* A word or a pile by name: Enter puts it on and keeps the field
     for another, Esc (or an empty Enter) goes back to the keys. */
  function trayInput(what) {
    var wrap = el('span', 'tri__field');
    var input = el('input', 'tri__input');
    input.id = 'triInput';
    input.placeholder = what === 'word' ? 'any word' : 'a new pile';
    input.autocomplete = 'off';
    input.autocapitalize = 'off';
    input.spellcheck = false;
    input.enterKeyHint = 'done';
    /* Its suggestions get a line of their own under the tray: on a
       phone the rows scroll sideways and would hide them. */
    var sugg = suggester(input, function () {
      var e = shownEntry();
      if (!e) return [];
      return what === 'word' ? C().knownTags().filter(function (t) { return (e.tags || []).indexOf(t) === -1; })
        : spaces.list.filter(function (s) { return isList(s) && !pileHolds(s.name, e); }).map(function (s) { return s.name; });
    }, function (v) {
      input.value = '';
      if (what === 'word') addWords(v); else addPile(v);
    }, what === 'word' ? '#' : '');
    sugg.classList.add('sugg-list--tray');
    $('triage').appendChild(sugg);
    input.addEventListener('keydown', function (ev) {
      /* The wall's keys (esc clears its search) are not for this. */
      ev.stopPropagation();
      if (ev.key === 'Escape') { ev.preventDefault(); stopTyping(); }
      else if (ev.key === 'Enter' || (what === 'word' && ev.key === ',')) {
        ev.preventDefault();
        var v = input.value.trim();
        if (!v) { stopTyping(); return; }
        input.value = '';
        if (what === 'word') addWords(v); else addPile(v);
      }
    });
    wrap.appendChild(input);
    return wrap;
  }

  function startTyping(what) {
    tri.typing = what;
    paintTray(false);
    var input = $('triInput');
    if (input) input.focus();
  }

  function stopTyping() {
    tri.typing = '';
    paintTray(false);
    $('resurfaceKeep').focus({ preventScroll: true });
  }

  /* The next fifty, kept offline in a pack named for the mode and
     the day; in triage, or fifty of what is left picked at random, for
     a pass that is not led by your latest tags. Offered only with a
     connection to fetch them over. */
  function paintPackButton() {
    var b = $('resurfacePack');
    var left = rs.queue.length - rs.at;
    b.hidden = !canPack() || rs.lean || navigator.onLine === false || left < 1;
    b.textContent = 'keep ' + (left > PACK_NEXT ? 'next ' + PACK_NEXT : left > 1 ? 'these ' + left : 'it') + ' offline';
    $('resurfaceRandom').hidden = b.hidden || rs.mode !== 'triage' || left <= PACK_NEXT;
    $('resurfaceRandom').textContent = 'or ' + PACK_NEXT + ' at random';
  }

  function packResurfaced(random) {
    var O = window.ClosetOffline;
    var rest = rs.queue.slice(rs.at);
    var next = (random === true ? shuffled(rest) : rest).slice(0, PACK_NEXT).map(function (it) { return it.e.id; });
    if (!O || !next.length) return;
    var day = (random === true ? 'random · ' : '') + new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' }).toLowerCase();
    var list = O.entriesOf({ ids: next });
    var est = O.estimate(list, false);
    O.make({ name: MODE_NAMES[rs.mode] + ' · ' + day, ids: next, videos: false }).then(function () {
      toast('keeping ' + next.length + ' offline' + (est.bytes ? ', about ' + size(est.bytes) : ''), 'ok', 4200,
        { label: 'see', fn: function () { closeResurface(); openOffline(); } });
    });
  }

  /* Words belong to the whole group, as in the detail view. */
  function setWord(t, on) {
    var e = shownEntry();
    if (!e) return;
    membersOf(e).forEach(function (m) {
      C().update(m, function (x) {
        x.tags = (x.tags || []).filter(function (y) { return y !== t; });
        if (on) {
          x.tags.push(t);
          if (x.dismissedTags) x.dismissedTags = x.dismissedTags.filter(function (y) { return y !== t; });
        }
      }).catch(function (err) { toast(err.message, 'bad'); });
    });
  }

  function toggleWord(t) {
    var e = shownEntry();
    if (!e || !t) return;
    setWord(t, (e.tags || []).indexOf(t) === -1);
    paintTray(false);
    if (tri.typing) { var input = $('triInput'); if (input) input.focus(); }
  }

  function addWords(text) {
    var e = shownEntry();
    text.split(',').map(function (s) { return s.trim().toLowerCase().replace(/^#/, ''); }).filter(Boolean).forEach(function (t) {
      if (tri.words.indexOf(t) === -1) tri.words.push(t);
      if ((e.tags || []).indexOf(t) === -1) setWord(t, true);
    });
    paintTray(false);
    var input = $('triInput');
    if (input) input.focus();
  }

  /* Pile steps go one at a time: each reads the list the last wrote. */
  function stepPile(name, step) {
    tri.chain = tri.chain.then(function () { return stepList(name, step); }).then(function () { paintTray(false); });
    return tri.chain;
  }

  function togglePile(name) {
    var e = shownEntry();
    if (!e || !name) return;
    var s = spaces.list.filter(function (x) { return isList(x) && x.name === name; })[0];
    var inIt = !!s && Schema.listIndex(s.ids, e) !== -1;
    stepPile(name, inIt ? { op: 'remove', id: heldId(s, e) } : { op: 'add', id: listId(e) });
  }

  function addPile(name) {
    var e = shownEntry();
    var same = spaces.list.filter(function (s) { return s.name.toLowerCase() === name.toLowerCase(); })[0];
    if (same && !isList(same)) {
      toast('“' + same.name + '” is ' + (spaceTag(same) ? 'a word (#' + spaceTag(same) + '), not a pile' : 'a lens, not a pile'), 'bad');
      return;
    }
    name = same ? same.name : name;
    if (tri.piles.indexOf(name) === -1) tri.piles.push(name);
    tri.typing = '';
    if (!pileHolds(name, e)) {
      stepPile(name, { op: 'add', id: listId(e) }).then(function () {
        if (!same) toast('made the pile “' + name + '”', 'ok', 1800);
      });
    }
    paintTray(false);
    $('resurfaceKeep').focus({ preventScroll: true });
  }

  /* ---- verdicts ---- */

  var VERB = { keep: 'kept', someday: 'someday', drop: 'dropped' };

  function decide(verdict) {
    var e = shownEntry();
    if (!e || !triaging()) return;
    var members = membersOf(e);
    var had = (e.tags || []).indexOf('someday') !== -1;
    if (verdict === 'someday' && !had) setWord('someday', true);
    tri.history.push({ item: rs.queue[rs.at], verdict: verdict, ids: members.map(function (m) { return m.id; }), had: had });
    tri.tally[verdict]++;
    /* Far enough back, a verdict is settled. */
    while (tri.history.length > HISTORY_MAX) settle([tri.history.shift()]);
    var title = Card.entryTitle(e) || 'that one';
    if (title.length > 48) title = title.slice(0, 47) + '…';
    var on = (e.tags || []).filter(function (t) { return t !== 'someday'; });
    var into = listsHolding(e).map(function (s) { return s.name; });
    trail(VERB[verdict] + ' “' + title + '”' +
      (verdict !== 'drop' && on.length ? ' · ' + on.slice(0, 4).map(function (t) { return '#' + t; }).join(' ') : '') +
      (verdict !== 'drop' && into.length ? ' · in ' + into.slice(0, 2).join(', ') : '') +
      ' · ← back');
    rs.at++;
    showResurfaced(verdict);
  }

  /* ← in triage takes the last verdict back; elsewhere it is the one
     before. */
  function backResurfaced() {
    if (!triaging()) {
      if (rs.at > 0) { rs.at--; showResurfaced('back'); }
      return;
    }
    var h = tri.history.pop();
    if (!h) return;
    tri.tally[h.verdict]--;
    var i = rs.queue.indexOf(h.item);
    if (i === -1 || !C().byId(h.item.e.id)) { backResurfaced(); return; }
    rs.at = i;
    if (h.verdict === 'someday' && !h.had) setWord('someday', false);
    trail('');
    showResurfaced('back');
  }

  /* Verdicts become real: keep and someday are marked in seen.json,
     drops are deleted. One at a time, so deletes do not race. */
  function settle(list) {
    var drops = 0;
    var chain = Promise.resolve();
    list.forEach(function (h) {
      h.ids.forEach(function (id) {
        if (h.verdict !== 'drop') { markSeen(id, 'triaged', h.verdict); return; }
        chain = chain.then(function () {
          var x = C().byId(id);
          if (!x) return;
          drops++;
          return C().remove(x);
        });
      });
    });
    return chain.then(function () { return drops; }).catch(function (err) { toast(err.message, 'bad'); return 0; });
  }

  function settleTriage() {
    var list = tri.history;
    tri.history = [];
    if (!list.length) return Promise.resolve();
    var dropped = list.filter(function (h) { return h.verdict === 'drop'; }).length;
    return settle(list).then(function () {
      if (dropped) toast(dropped + ' dropped', 'ok', 2400);
    });
  }

  /* A phone: drag the card right to keep it, left to drop it. */
  function swipeable(card) {
    var face = card.firstChild;
    var x0 = 0, y0 = 0, dx = 0, id = null, live = false;
    card.addEventListener('pointerdown', function (ev) {
      delete card.dataset.swiped;
      if (ev.pointerType === 'mouse' || ev.button) return;
      id = ev.pointerId; x0 = ev.clientX; y0 = ev.clientY; dx = 0; live = false;
    });
    card.addEventListener('pointermove', function (ev) {
      if (ev.pointerId !== id) return;
      var mx = ev.clientX - x0, my = ev.clientY - y0;
      if (!live) {
        if (Math.abs(mx) < 12 || Math.abs(my) > Math.abs(mx)) { if (Math.abs(my) > 12) id = null; return; }
        live = true;
        try { card.setPointerCapture(id); } catch (err) {}
        card.classList.add('is-dragging');
      }
      dx = mx;
      face.style.transform = 'translateX(' + dx + 'px) rotate(' + (dx / 24) + 'deg)';
      card.style.setProperty('--keep', Math.max(0, Math.min(1, dx / 110)));
      card.style.setProperty('--drop', Math.max(0, Math.min(1, -dx / 110)));
    });
    function end(ev) {
      if (ev.pointerId !== id) return;
      id = null;
      if (!live) return;
      card.dataset.swiped = '1';
      card.classList.remove('is-dragging');
      if (Math.abs(dx) > 110 && ev.type === 'pointerup') {
        decide(dx > 0 ? 'keep' : 'drop');
        return;
      }
      face.style.transform = '';
      card.style.removeProperty('--keep');
      card.style.removeProperty('--drop');
    }
    card.addEventListener('pointerup', end);
    card.addEventListener('pointercancel', end);
  }

  function keepResurfaced() {
    if (triaging()) { decide('keep'); return; }
    rs.at++;
    showResurfaced('keep');
  }

  function laterResurfaced() { decide('someday'); }

  /* A peek: the entry opens over Resurface, which waits where it was
     and comes back when the entry closes. */
  function openResurfaced() {
    var item = rs.queue[rs.at];
    if (!item) return;
    $('resurface').hidden = true;
    rs.peeking = true;
    C().open(item.e, { peek: true });
  }

  /* Back from a peek: the same place in the queue, without what was
     deleted while looking. */
  function backToResurface() {
    rs.peeking = false;
    var at = rs.queue[rs.at];
    rs.queue = rs.queue.filter(function (it) { return !!C().byId(it.e.id); });
    if (!rs.queue.length) { closeResurface(); toast('that was the last one', 'ok'); return; }
    var i = rs.queue.indexOf(at);
    rs.at = i !== -1 ? i : Math.min(rs.at, rs.queue.length - 1);
    $('resurface').hidden = false;
    document.documentElement.classList.add('has-detail');
    showResurfaced();
  }

  function deleteResurfaced() {
    var item = rs.queue[rs.at];
    if (!item || !C().canEdit()) return;
    /* Triage drops at once: ← takes it back until you leave. */
    if (triaging()) { decide('drop'); return; }
    if (!rs.confirm) {
      rs.confirm = true;
      var b = $('resurfaceDelete');
      b.textContent = 'really delete?';
      b.classList.add('pill-btn--bad');
      return;
    }
    C().remove(item.e).then(function () {
      rs.queue.splice(rs.at, 1);
      showResurfaced();
      toast('deleted', 'ok');
    }).catch(function (err) { toast(err.message, 'bad'); });
  }

  function closeResurface() {
    rs.peeking = false;
    settleTriage();
    $('resurface').hidden = true;
    $('resurfaceStage').innerHTML = '';
    tri.typing = '';
    trail('');
    if ($('detail').hidden) document.documentElement.classList.remove('has-detail');
  }

  /* Hidden (another app, a closed lid) is as good as leaving: what
     was decided should not wait on a tab that may never come back. */
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden' && tri.history.length) {
      settleTriage().then(function () {
        if (!$('resurface').hidden && !rs.peeking) { $('resurfaceBack').hidden = true; trail(''); }
      });
    }
  });

  $('resurfaceModes').addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-mode]');
    if (b) resurface(b.getAttribute('data-mode'));
  });
  $('resurfaceLater').addEventListener('click', laterResurfaced);
  $('resurfacePack').addEventListener('click', function () { packResurfaced(false); });
  $('resurfaceRandom').addEventListener('click', function () { packResurfaced(true); });
  $('resurfaceBtn').addEventListener('click', function () { resurface(); });
  $('resurfaceKeep').addEventListener('click', keepResurfaced);
  $('resurfaceDelete').addEventListener('click', deleteResurfaced);
  $('resurfaceClose').addEventListener('click', closeResurface);
  $('resurfaceShow').addEventListener('click', openResurfaced);
  $('resurfaceBack').addEventListener('click', backResurfaced);

  /* ==============================================================
     offline: what this device keeps for no connection
     A pack is a search or a set of things (lib/offline.js). Made
     from what is shown, what is chosen, the next ones in Resurface,
     or one at a time from the detail view; a space marked keep
     offline is listed with them.
     ============================================================== */

  var Offline = window.ClosetOffline;
  var off = { offer: null, usage: null, timer: null };

  function size(bytes) {
    var n = bytes || 0;
    if (n < 1048576) return Math.max(n ? 1 : 0, Math.round(n / 1024)) + ' KB';
    if (n < 1073741824) return (n < 10485760 ? (n / 1048576).toFixed(1) : Math.round(n / 1048576)) + ' MB';
    return (n / 1073741824).toFixed(1) + ' GB';
  }

  function offlineOpen() { return !$('offline').hidden; }

  function openOffline() {
    if (!Offline) return;
    $('sheet').hidden = true;
    $('offline').hidden = false;
    Offline.loadPacks().then(paintOffline);
    refreshUsage();
  }

  function closeOffline() {
    $('offline').hidden = true;
    off.offer = null;
  }

  function refreshUsage() {
    if (!Offline) return Promise.resolve();
    return Offline.usage().then(function (u) { off.usage = u; paintOffline(); });
  }

  /* opts: { query, name } or { ids, name }: offered, not made yet. */
  function offerPack(opts) {
    off.offer = { name: opts.name || '', query: opts.query, ids: opts.ids, videos: false };
    openOffline();
  }

  function packLine(st, p) {
    var parts = [];
    if (!st.total) parts.push('nothing in it now');
    else if (st.ready === st.total) parts.push((st.total === 1 ? '1 thing' : st.total.toLocaleString() + ' things') + ', all here');
    else parts.push(st.ready.toLocaleString() + ' of ' + st.total.toLocaleString() + ' here');
    parts.push(size(st.bytes));
    if (st.missing) parts.push(st.missing + ' missing a piece');
    if (st.away) parts.push(st.away + ' play' + (st.away === 1 ? 's' : '') + ' only on youtube');
    if (p.videos) parts.push('with videos');
    else if (st.videoBytes) parts.push('videos left out (' + size(st.videoBytes) + ')');
    return parts.join(' · ');
  }

  function offerForm(o) {
    var box = el('div', 'offline__new');
    var list = Offline.entriesOf({ query: o.query, ids: o.ids });
    box.appendChild(el('p', 'offline__label', 'keep on this device'));
    var name = el('input', 'offline__input');
    name.type = 'text';
    name.maxLength = 60;
    name.placeholder = 'name it';
    name.value = o.name || (o.query ? o.query : 'offline · ' + new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' }).toLowerCase());
    name.addEventListener('input', function () { o.name = name.value; });
    box.appendChild(name);
    var est = Offline.estimate(list, o.videos);
    var what = el('p', 'offline__meta');
    what.textContent = (list.length === 1 ? '1 thing' : list.length.toLocaleString() + ' things') +
      (est.bytes ? ' · about ' + size(est.bytes) : '') +
      (o.query ? ' · the search stays live: new saves that match join it' : '');
    box.appendChild(what);
    if (est.videos) {
      var lab = el('label', 'offline__check');
      var cb = el('input');
      cb.type = 'checkbox';
      cb.checked = !!o.videos;
      cb.addEventListener('change', function () { o.videos = cb.checked; paintOffline(); });
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(' with ' + (est.videos === 1 ? 'its video' : 'the ' + est.videos + ' videos') + (o.videos ? '' : ' (+' + size(est.videoBytes) + ')')));
      box.appendChild(lab);
    }
    if (navigator.onLine === false) box.appendChild(el('p', 'offline__meta', 'no connection now: it fetches once you are back.'));
    var acts = el('div', 'offline__acts');
    acts.appendChild(button('text-btn', 'cancel', null, function () { off.offer = null; paintOffline(); }));
    var go = button('pill-btn pill-btn--primary', 'keep offline', null, function () {
      if (!list.length) { toast('nothing to keep', 'bad'); return; }
      off.offer = null;
      Offline.make({ name: name.value.trim() || 'offline', query: o.query, ids: o.ids, videos: o.videos }).then(function () {
        toast('keeping ' + (list.length === 1 ? 'it' : list.length.toLocaleString() + ' things') + ' offline', 'ok');
        paintOffline();
      });
    });
    go.disabled = !list.length;
    acts.appendChild(go);
    box.appendChild(acts);
    setTimeout(function () { if (document.activeElement === document.body) name.focus({ preventScroll: true }); }, 0);
    return box;
  }

  function setSpaceOffline(spaceName, on) {
    saveSpaces(spaces.list.map(function (s) {
      var copy = Object.assign({}, s);
      if (s.name === spaceName) { if (on) copy.offline = true; else delete copy.offline; }
      return copy;
    }));
    if (on) C().warmOffline();
    else Offline.remove('space:' + spaceName);
  }

  function paintOffline() {
    if (!Offline || !offlineOpen()) return;
    var body = $('offlineBody');
    var keepFocus = document.activeElement && body.contains(document.activeElement) && document.activeElement.classList.contains('offline__input');
    body.innerHTML = '';

    var S = window.ClosetStore;
    var u = off.usage;
    var dev = el('p', 'offline__device');
    dev.appendChild(document.createTextNode(u && u.quota
      ? 'this device holds ' + size(u.usage) + ' of the ' + size(u.quota) + ' the browser allows'
      : 'this device'));
    var persisted = S && S.persistent();
    if (persisted) dev.appendChild(document.createTextNode(' · kept even when space runs low'));
    else if (persisted === false) {
      dev.appendChild(document.createTextNode(' · the browser may clear it when space runs low. '));
      dev.appendChild(button('text-btn', 'ask to keep it', 'ask the browser not to clear what is here', function () {
        S.persist(true).then(function (ok) {
          toast(ok ? 'the browser will keep it' : 'the browser said no. installing the app usually changes its mind', ok ? 'ok' : 'bad', 4200);
          paintOffline();
        });
      }));
    }
    body.appendChild(dev);

    if (off.offer) body.appendChild(offerForm(off.offer));

    var job = Offline.progress();
    if (job) {
      var j = el('p', 'offline__job' + (job.error ? ' is-bad' : ''));
      j.textContent = job.error
        ? (job.error === 'offline' ? 'paused: no connection. it carries on after the next sync.' : 'paused: ' + job.error)
        : 'fetching ' + Math.min(job.done + 1, job.total) + ' of ' + job.total + '…';
      body.appendChild(j);
    }

    var list = Offline.packs();
    if (!list.length && !off.offer) {
      body.appendChild(el('p', 'offline__empty',
        'nothing kept yet. search, or choose things, and press keep offline. in resurface, keep offline takes the next fifty, to triage on a plane.'));
    }
    var ul = el('ul', 'offline__packs');
    list.forEach(function (p) {
      var st = Offline.status(p);
      var li = el('li', 'offline__pack');
      var title = (p.space ? 'space · ' : '') + (p.name || 'everything');
      if (p.query != null && !p.ids) {
        li.appendChild(button('offline__name', title, 'show what it holds', function () {
          closeOffline();
          C().setQuery(p.query);
        }));
      } else li.appendChild(el('span', 'offline__name', title));
      li.appendChild(el('p', 'offline__meta', packLine(st, p)));
      var acts = el('div', 'offline__acts');
      if (!p.space && st.videoBytes) {
        acts.appendChild(button('text-btn', 'add videos', 'keep its videos too (' + size(st.videoBytes) + ')', function () {
          Offline.update(p.id, function (x) { x.videos = true; });
        }));
      }
      if (st.ready < st.total || st.missing) {
        acts.appendChild(button('text-btn', 'fetch again', 'fetch what it missed, and what changed', function () {
          Offline.refresh(p.id);
          paintOffline();
        }));
      }
      if (p.space) {
        acts.appendChild(button('text-btn', 'stop', 'stop keeping this space offline', function () { setSpaceOffline(p.name, false); }));
      } else {
        acts.appendChild(button('text-btn', 'remove', 'let it go from this device', function () {
          Offline.remove(p.id).then(refreshUsage);
        }));
      }
      li.appendChild(acts);
      ul.appendChild(li);
    });
    body.appendChild(ul);

    var foot = el('div', 'offline__foot');
    foot.appendChild(button('text-btn', 'free up space', 'drop pictures and videos seen in passing that no pack keeps', function () {
      Offline.tidy().then(function (n) {
        toast(n ? 'freed ' + size(n) : 'nothing to free', 'ok');
        return refreshUsage();
      });
    }));
    foot.appendChild(el('span', 'offline__hint', 'search is:offline for everything that opens here with no connection'));
    body.appendChild(foot);
    if (keepFocus) { var again = body.querySelector('.offline__input'); if (again) again.focus({ preventScroll: true }); }
  }

  if (Offline) {
    Offline.onChange(function () {
      if (!offlineOpen() || off.timer) return;
      off.timer = setTimeout(function () {
        off.timer = null;
        /* Not while a name is being typed: the form is redrawn. */
        if (off.offer && document.activeElement && document.activeElement.classList.contains('offline__input')) return;
        paintOffline();
      }, 300);
    });
    window.addEventListener('online', paintOffline);
    window.addEventListener('offline', paintOffline);
  }
  $('offlineClose').addEventListener('click', closeOffline);

  /* The detail view: this one, on this device. */
  function offlineBox(entry) {
    var box = el('div', 'd-offline');
    var alone = Offline.keptAlone(entry);
    var kept = Offline.kept(entry);
    var line = kept ? 'on this device: it opens with no connection'
      : Offline.has(entry) ? 'its archived text is on this device'
        : alone ? 'fetching…'
          : Offline.readable(entry) ? 'nothing to fetch: it opens anywhere'
            : 'needs a connection';
    box.appendChild(el('span', 'd-hint', line));
    box.appendChild(button('text-btn', alone ? '● kept offline' : '○ keep offline',
      alone ? 'let it go from this device (packs that hold it still keep it)' : 'keep it on this device, video and all', function () {
        Offline.keepAlone(entry, !alone).then(function () { if (detail.id === entry.id) paintSide(); });
        setTimeout(function () { if (detail.id === entry.id) paintSide(); }, 50);
      }));
    return box;
  }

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
      /* The tray's field keeps its own keys (⏎, esc). */
      if (typing()) return;
      var k = ev.key;
      /* ⌘R and the like are the browser's. */
      if (ev.metaKey || ev.ctrlKey || ev.altKey) { ev.stopImmediatePropagation(); return; }
      /* Physical keys, so the rows hold on any layout: the number row
         is words, the row under it piles. */
      var digit = /^(?:Digit|Numpad)([0-9])$/.exec(ev.code || '');
      var pile = PILE_CODES.indexOf(ev.code);
      if (k === 'Escape') { ev.preventDefault(); closeResurface(); }
      else if (k === 'ArrowRight' || k === ' ') {
        if (ev.target.tagName === 'BUTTON' && k !== 'ArrowRight') return;
        ev.preventDefault(); keepResurfaced();
      }
      else if (k === 'ArrowLeft') { ev.preventDefault(); backResurfaced(); }
      else if (k === 'Enter') {
        if (ev.target.tagName === 'BUTTON') return;
        ev.preventDefault(); openResurfaced();
      }
      else if (k === 'Backspace' || k === 'Delete') { ev.preventDefault(); deleteResurfaced(); }
      else if (triaging() && digit && !ev.shiftKey) {
        ev.preventDefault();
        if (digit[1] === '0') startTyping('word'); else toggleWord(tri.words[+digit[1] - 1]);
      }
      else if (triaging() && pile !== -1 && !ev.shiftKey) { ev.preventDefault(); togglePile(tri.piles[pile]); }
      else if (triaging() && ev.code === 'KeyP' && !ev.shiftKey) { ev.preventDefault(); startTyping('pile'); }
      else if (triaging() && ev.code === 'KeyS') { ev.preventDefault(); laterResurfaced(); }
      ev.stopImmediatePropagation();
      return;
    }
    if (isOpen()) {
      /* A text box keeps its own keys (the [[ picker, ⌘⏎); the wall
         ignores keys while the detail is open. */
      if (typing() && ev.key !== 'Escape') return;
      if (ev.key === 'Escape' && typing() && document.querySelector('#detail .wiki-pick:not([hidden])')) return;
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
    spaces: shownSpaces,
    lists: function () { return spaces.list.filter(isList); },
    suggestLists: suggestLists,
    offerPiles: offerPiles,
    movePile: movePile,
    spaceTag: spaceTag,
    suggestTags: suggestTags,
    reloadSpaces: loadSpaces,
    stepList: stepList,
    listId: listId,
    heldId: heldId,
    listQuery: listQuery,
    ask: ask,
    asking: function () { return !$('spaceForm').hidden; },
    offerPack: offerPack,
    openOffline: openOffline,
    closeOffline: closeOffline,
    offlineOpen: offlineOpen
  };

  loadSpaces();
})();
