/* ------------------------------------------------------------------
   closet extension · settings.js
   Where the extension keeps its settings (browser.storage.local),
   and the bridge to lib/vault.js, which reads its configuration from
   localStorage the way the website does.

   A background service worker has no localStorage, so one is made
   here in memory and filled from extension storage before every
   operation. In a background page (Firefox, Safari) the real one
   exists and is simply written to.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var ext = global.browser || global.chrome;

  /* Same keys the website uses, so lib/vault.js needs no changes. */
  var LS_TOKEN = 'closet.console.token';
  var LS_VAULT = 'closet.vault.config';

  var DEFAULTS = {
    site: 'sudotman/closet',
    vault: '',
    branch: 'main',
    token: '',
    publish: false,      /* new saves are private unless this is on */
    canvas: 'https://closet.satyam.lol/'
  };

  function memoryStorage() {
    var data = {};
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { data[k] = String(v); },
      removeItem: function (k) { delete data[k]; },
      clear: function () { data = {}; },
      key: function (i) { return Object.keys(data)[i] || null; },
      get length() { return Object.keys(data).length; }
    };
  }

  if (typeof global.localStorage === 'undefined') global.localStorage = memoryStorage();
  if (typeof global.sessionStorage === 'undefined') global.sessionStorage = memoryStorage();

  function read() {
    return ext.storage.local.get('settings').then(function (got) {
      return Object.assign({}, DEFAULTS, (got && got.settings) || {});
    });
  }

  function write(next) {
    return read().then(function (cur) {
      var merged = Object.assign(cur, next || {});
      merged.site = String(merged.site || '').trim();
      merged.vault = String(merged.vault || '').trim();
      merged.branch = String(merged.branch || 'main').trim() || 'main';
      merged.token = String(merged.token || '').trim();
      return ext.storage.local.set({ settings: merged }).then(function () { return merged; });
    });
  }

  /* Hand the settings to lib/vault.js. Call before every sync. */
  function apply() {
    return read().then(function (s) {
      global.localStorage.setItem(LS_VAULT, JSON.stringify({ site: s.site, vault: s.vault, branch: s.branch }));
      if (s.token) global.localStorage.setItem(LS_TOKEN, s.token);
      else global.localStorage.removeItem(LS_TOKEN);
      global.sessionStorage.removeItem(LS_TOKEN);
      return s;
    });
  }

  global.ClosetSettings = { read: read, write: write, apply: apply, DEFAULTS: DEFAULTS };
})(typeof self !== 'undefined' ? self : this);
