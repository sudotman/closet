/* closet extension - boot.js
   Loaded before everything else in the background. If one of the
   scripts after it fails to load, the reason is kept here so the
   popup can show it (see `need()` in lib/capture.js) instead of the
   error only living in the background console. */
'use strict';
self.__closetLoadErrors = [];
self.addEventListener('error', function (e) {
  var where = String(e.filename || '').split('/').slice(-2).join('/');
  self.__closetLoadErrors.push((e.message || 'error') + (where ? ' -- ' + where + ':' + e.lineno : ''));
});
