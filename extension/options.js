/* closet extension · options.js */
(function () {
  'use strict';

  var ext = window.browser || window.chrome;
  var $ = function (id) { return document.getElementById(id); };
  var FIELDS = ['site', 'vault', 'branch', 'token', 'canvas'];

  function result(text, kind) {
    $('result').textContent = text;
    $('result').dataset.kind = kind || '';
  }

  /* Says what is wrong with a token without showing it. */
  function tokenShape(t) {
    if (!t) return 'Paste a token first.';
    if (/^github_pat_/.test(t)) {
      return t.length >= 82 ? '' : 'That token is cut short: ' + t.length +
        ' characters, a fine-grained token has 93. Copy it again from GitHub.';
    }
    if (/^gh[pousr]_/.test(t)) return t.length >= 40 ? '' : 'That token is cut short. Copy it again from GitHub.';
    return 'That isn’t a GitHub token (they start github_pat_ or ghp_). ' +
      'If Safari offered to fill the field, it may have put a saved password there.';
  }

  ext.storage.local.get('settings').then(function (got) {
    var s = Object.assign({
      site: 'sudotman/closet', vault: '', branch: 'main', token: '',
      publish: false, canvas: 'https://closet.satyam.lol/'
    }, (got && got.settings) || {});
    FIELDS.forEach(function (k) { $(k).value = s[k] || ''; });
    $('publish').checked = !!s.publish;
    if (!s.token) $('token').focus();
  });

  /* The highlight marker: an optional permission to run on every
     site, asked for here, on the click. background.js registers the
     content script when the permission arrives. */
  var ORIGINS = { origins: ['https://*/*', 'http://*/*'] };
  if (ext.permissions && ext.permissions.contains) {
    Promise.resolve(ext.permissions.contains(ORIGINS)).then(function (on) { $('marker').checked = !!on; });
    $('marker').addEventListener('change', function () {
      var want = $('marker').checked;
      var ask = want ? ext.permissions.request(ORIGINS) : ext.permissions.remove(ORIGINS);
      Promise.resolve(ask).then(function (ok) {
        if (!ok) $('marker').checked = !want;
        return ext.runtime.sendMessage({ type: 'marker' });
      }).catch(function (err) {
        $('marker').checked = !want;
        $('markerHint').textContent = err.message;
      });
    });
  } else {
    $('marker').disabled = true;
    $('markerHint').textContent = 'This browser cannot turn this on.';
  }

  $('form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var next = { publish: $('publish').checked };
    FIELDS.forEach(function (k) { next[k] = $(k).value.trim(); });
    if (next.canvas && !/\/$/.test(next.canvas)) next.canvas += '/';
    /* A token is letters, digits and underscores. Anything else came
       along with the copy (a space, a line break, a zero-width
       character) or from AutoFill. */
    next.token = next.token.replace(/[^A-Za-z0-9_]/g, '');
    $('token').value = next.token;
    var shape = tokenShape(next.token);
    if (shape) { result(shape, 'bad'); return; }
    $('saveBtn').disabled = true;
    result('checking…');

    ext.storage.local.get('settings').then(function (got) {
      var merged = Object.assign({}, (got && got.settings) || {}, next);
      return ext.storage.local.set({ settings: merged });
    }).then(function () {
      return ext.runtime.sendMessage({ type: 'verify' });
    }).then(function (res) {
      if (!res || !res.ok) throw new Error((res && res.error) || 'no answer');
      result('connected · ' + res.total + ' entries' + (res.vault ? ' · vault is private ✓' : ' · no vault'), 'ok');
    }).catch(function (err) {
      result(err.message, 'bad');
    }).then(function () {
      $('saveBtn').disabled = false;
    });
  });
})();
