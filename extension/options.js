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

  ext.storage.local.get('settings').then(function (got) {
    var s = Object.assign({
      site: 'sudotman/closet', vault: '', branch: 'main', token: '',
      publish: false, canvas: 'https://closet.satyam.lol/'
    }, (got && got.settings) || {});
    FIELDS.forEach(function (k) { $(k).value = s[k] || ''; });
    $('publish').checked = !!s.publish;
    if (!s.token) $('token').focus();
  });

  $('form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var next = { publish: $('publish').checked };
    FIELDS.forEach(function (k) { next[k] = $(k).value.trim(); });
    if (next.canvas && !/\/$/.test(next.canvas)) next.canvas += '/';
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
