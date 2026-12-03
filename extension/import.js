/* closet extension · import.js
   The import page: one run at a time, its progress, the daily
   switches, and the push. The work itself is social.js. Pushes run
   here, not in the background: Safari suspends an extension's
   background during a long upload, and the push dies with it. */
(function () {
  'use strict';

  var ext = window.browser || window.chrome;
  var Social = window.ClosetSocial;
  var running = null;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function section(name) { return $('.source[data-source="' + name + '"]'); }
  function part(name, role) { return $('[data-role="' + role + '"]', section(name)); }

  function ago(iso) {
    if (!iso) return '';
    var m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (m < 2) return 'just now';
    if (m < 90) return m + ' min ago';
    var h = Math.round(m / 60);
    return h < 36 ? h + ' h ago' : Math.round(h / 24) + ' days ago';
  }

  function paint() {
    return Social.summary().then(function (s) {
      $('#videos').checked = s.settings.videos;
      ['x', 'instagram'].forEach(function (name) {
        var info = s[name];
        part(name, 'count').textContent = info.count
          ? info.count + ' in closet' + (info.last ? ' · checked ' + ago(info.last) : '')
          : '';
        part(name, 'daily').checked = !!s.settings[name].daily;
        var busy = running === name;
        part(name, 'all').disabled = !!running;
        part(name, 'new').disabled = !!running;
        part(name, 'stop').hidden = !busy;
      });
    });
  }

  function describe(st) {
    var bits = [st.phase];
    if (st.found) bits.push(st.found + ' read');
    if (st.saved) bits.push(st.saved + ' new');
    if (st.known) bits.push(st.known + ' already here');
    if (st.retagged) bits.push(st.retagged + ' retagged');
    if (st.missing) bits.push(st.missing + ' media gone');
    return bits.join(' · ') + (st.note ? ' — ' + st.note : '');
  }

  var Vault = window.ClosetVault;
  var Store = window.ClosetStore;
  var pushing = null;

  /* One push at a time from this page; a second asks for one more
     pass after it, which picks up whatever was saved meanwhile. */
  function push() {
    if (pushing) return pushing;
    pushing = window.ClosetSettings.apply().then(function (s) {
      if (!s.token) throw new Error('add a GitHub token in the extension\u2019s options first');
      return Vault.push();
    }).then(function (r) {
      pushing = null;
      paintOutbox();
      if (r && r.localOnly) throw new Error(r.localOnly + ' private saves need a vault to go to');
      return r;
    }, function (err) {
      pushing = null;
      paintOutbox();
      throw err;
    });
    return pushing;
  }

  function paintOutbox() {
    return Promise.all([Store.entries.dirty(), Store.blobs.all()]).then(function (r) {
      var n = r[0].filter(function (e) { return !e.__draft; }).length;
      var bytes = r[1].reduce(function (t, b) { return t + (b.size || 0); }, 0);
      $('#outboxCount').textContent = n
        ? n + ' entries \u00b7 ' + (bytes / 1e6).toFixed(bytes > 1e8 ? 0 : 1) + ' MB'
        : 'nothing';
      $('#pushBtn').disabled = !n || !!pushing;
    }).catch(function () {});
  }

  $('#pushBtn').addEventListener('click', function () {
    var st = $('#pushState');
    st.textContent = 'pushing\u2026 large videos take a while';
    st.dataset.kind = '';
    $('#pushBtn').disabled = true;
    var t0 = Date.now();
    push().then(function (r) {
      st.textContent = 'pushed ' + ((r && r.pushed) || 0) + ' in ' + Math.round((Date.now() - t0) / 1000) + ' s';
      st.dataset.kind = 'ok';
    }, function (err) {
      st.textContent = 'push failed: ' + (err.message || err) + ' (still saved here; press again)';
      st.dataset.kind = 'bad';
    });
  });

  function start(name, mode) {
    if (running) return;
    var stopAsked = false;
    var state = part(name, 'state');
    /* The permission prompt has to come from this click. */
    Social.askAccess(name).then(function (ok) {
      if (!ok) throw new Error('closet needs access to ' + Social.SOURCES[name].site + ' to read what you saved');
      running = name;
      part(name, 'stop').onclick = function () { stopAsked = true; state.textContent = 'stopping after this post…'; };
      return paint().then(function () {
        return Social.run(name, {
          mode: mode,
          videos: $('#videos').checked,
          active: true,
          keepTab: true,
          /* Off: saved here only, pushed with the button below. */
          push: $('#pushAsYouGo').checked ? push : null,
          stop: function () { return stopAsked; },
          progress: function (st) {
            state.textContent = describe(st);
            if (st.phase === 'saving' || st.phase === 'done') paintOutbox();
            state.dataset.kind = st.phase === 'failed' ? 'bad' : st.phase === 'done' ? 'ok' : '';
          }
        });
      });
    }).catch(function (err) {
      state.textContent = err.message || String(err);
      state.dataset.kind = 'bad';
    }).then(function () {
      running = null;
      return paint();
    });
  }

  ['x', 'instagram'].forEach(function (name) {
    part(name, 'all').addEventListener('click', function () { start(name, 'all'); });
    part(name, 'new').addEventListener('click', function () { start(name, 'new'); });
    part(name, 'daily').addEventListener('change', function (ev) {
      var on = ev.target.checked;
      var ask = on ? Social.askAccess(name) : Promise.resolve(true);
      ask.then(function (ok) {
        if (!ok) { ev.target.checked = false; return null; }
        var patch = {};
        patch[name] = { daily: on };
        return Social.saveSettings(patch).then(function () { return ext.runtime.sendMessage({ type: 'social-alarm' }); });
      }).catch(function (err) {
        ev.target.checked = !on;
        part(name, 'state').textContent = err.message;
      });
    });
  });

  try { $('#pushAsYouGo').checked = localStorage.getItem('closet.import.push') === '1'; } catch (e) { /* default off */ }
  $('#pushAsYouGo').addEventListener('change', function (ev) {
    try { localStorage.setItem('closet.import.push', ev.target.checked ? '1' : '0'); } catch (e) { /* not kept */ }
  });

  $('#videos').addEventListener('change', function (ev) {
    Social.saveSettings({ videos: ev.target.checked });
  });

  /* Leaving mid-import loses nothing saved so far, but stops it. */
  window.addEventListener('beforeunload', function (ev) {
    if (running) { ev.preventDefault(); ev.returnValue = ''; }
  });

  paint();
  paintOutbox();
})();
