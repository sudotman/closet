/* ------------------------------------------------------------------
   closet extension - background.js
   Saving, without leaving the page. Uses the site's own code, copied
   into vendor/ by scripts/extension.mjs:

     lib/capture.js   what a page, link, image or selection becomes
     lib/vault.js     the push -- per entry, onto whatever the repos
                      hold, vault first, published entries to the site
     lib/store.js     this extension's outbox (its own IndexedDB)

   Ways in: the toolbar button (opens popup.html, which calls `save`),
   Alt+Shift+S (the same), Alt+Shift+D (save quietly), and the
   right-click menu on a page, a link, an image or a selection.
   ------------------------------------------------------------------ */
'use strict';

/* Chrome runs this as a service worker and needs the libraries
   imported; Firefox and Safari load them first from the manifest. */
if (typeof importScripts === 'function' && typeof self.ClosetCapture === 'undefined') {
  importScripts(
    'boot.js', 'vendor/schema.js', 'vendor/blurhash.js', 'vendor/enrich-local.js', 'vendor/card.js',
    'vendor/store.js', 'vendor/github.js', 'settings.js', 'vendor/vault.js', 'vendor/capture.js'
  );
}

var ext = self.browser || self.chrome;
var Schema = self.ClosetSchema;
var Store = self.ClosetStore;
var Vault = self.ClosetVault;
var Capture = self.ClosetCapture;
var Settings = self.ClosetSettings;

var PULL_EVERY = 6 * 3600 * 1000;

/* ==================================================================
   reading the page
   ================================================================== */

/* Tracking parameters say nothing about what was saved. */
function cleanUrl(raw) {
  try {
    var u = new URL(raw);
    Array.from(u.searchParams.keys()).forEach(function (k) {
      if (/^(utm_|fbclid$|gclid$|mc_|igshid$|ref_src$|si$)/i.test(k)) u.searchParams.delete(k);
    });
    u.hash = /^#:~:text=/.test(u.hash) ? '' : u.hash;
    return u.toString();
  } catch (e) { return raw; }
}

/* What the tab is: its real title, description and any selection.
   Pages the browser will not let extensions read (settings, stores,
   PDFs in some browsers) fall back to the tab's own title and url. */
function pageInfo(tab) {
  var base = { url: tab.url || '', title: tab.title || '', selection: '', description: '' };
  if (!/^https?:/i.test(base.url)) return Promise.resolve(base);
  return ext.scripting.executeScript({
    target: { tabId: tab.id },
    func: function () {
      function meta(n) {
        var el = document.querySelector('meta[property="' + n + '"], meta[name="' + n + '"]');
        return (el && el.content) || '';
      }
      return {
        url: location.href,
        title: meta('og:title') || document.title,
        description: meta('og:description') || meta('description'),
        selection: String(window.getSelection ? window.getSelection() : '').trim()
      };
    }
  }).then(function (res) {
    var got = res && res[0] && res[0].result;
    return Object.assign(base, got || {});
  }).catch(function () { return base; });
}

/* ==================================================================
   building and saving an entry
   ================================================================== */

function visibility(entry, settings) {
  if (settings.publish) delete entry.public; else entry.public = false;
  return entry;
}

/* An entry already in the closet for this url, if any. */
function existing(url) {
  if (!url) return Promise.resolve(null);
  var want = cleanUrl(url).replace(/\/$/, '');
  return Store.entries.all().then(function (all) {
    return all.filter(function (e) {
      if (e.__deleted) return false;
      var have = e.url || e.src || (e.youtubeId ? 'https://www.youtube.com/watch?v=' + e.youtubeId : '');
      return have && cleanUrl(have).replace(/\/$/, '') === want;
    })[0] || null;
  });
}

/* kind: page - selection - link - image */
function build(kind, info, click, settings) {
  var opts = { source: 'extension' };
  var entry;

  if (kind === 'selection') {
    entry = Capture.fromSelection({ text: info.selection, url: cleanUrl(info.url), title: info.title }, opts);
  } else if (kind === 'link') {
    entry = Capture.fromUrl(cleanUrl(click.linkUrl), Object.assign({ title: click.linkText || '' }, opts));
  } else if (kind === 'image') {
    if (!/^https?:/i.test(click.srcUrl || '')) throw new Error('That image has no address to save (it is embedded in the page).');
    entry = Capture.blank('extension');
    entry.type = 'image';
    entry.src = click.srcUrl;
    entry.title = info.title || '';
    entry.alt = info.title || '';
    entry.derived.kind = 'image';
    entry.derived.site = (Capture && self.ClosetCard.hostOf(info.url)) || '';
    entry.id = Capture.makeId(entry.title || 'image');
  } else {
    entry = Capture.fromUrl(cleanUrl(info.url), Object.assign({ title: info.title, text: info.description }, opts));
  }
  if (!entry) throw new Error('Nothing to save here.');
  return visibility(entry, settings);
}

/* Save, or find what is already there. Returns { entry, existing }. */
function save(kind, tab, click) {
  return Settings.apply().then(function (settings) {
    return pageInfo(tab).then(function (info) {
      if (kind === 'page' && info.selection) kind = 'selection';
      var key = kind === 'link' ? click.linkUrl : kind === 'image' ? click.srcUrl : kind === 'page' ? info.url : null;
      return existing(key).then(function (found) {
        if (found) return { entry: found, existing: true };
        var entry = build(kind, info, click || {}, settings);
        return Capture.save([entry], []).then(function () {
          schedulePush();
          return { entry: entry, existing: false };
        });
      });
    });
  });
}

/* ==================================================================
   sync
   ================================================================== */

var sync = { busy: false, again: false, timer: null, error: null, at: null, pushed: 0 };

function schedulePush(delay) {
  clearTimeout(sync.timer);
  sync.timer = setTimeout(runPush, delay == null ? 400 : delay);
}

function runPush() {
  if (sync.busy) { sync.again = true; return Promise.resolve(); }
  sync.busy = true;
  sync.error = null;
  return Settings.apply().then(function (s) {
    if (!s.token) throw new Error('Add a GitHub token in the extension\u2019s options.');
    return Vault.push();
  }).then(function (r) {
    sync.at = Date.now();
    sync.pushed = (r && r.pushed) || 0;
    sync.localOnly = (r && r.localOnly) || 0;
    badgeAll(sync.localOnly ? '\u2022' : '\u2713', sync.localOnly ? '#ffb26b' : '#b9ff66', 2500);
    return maybePull();
  }).catch(function (err) {
    sync.error = err.message || String(err);
    badgeAll('!', '#ff7a6b', 0);
    console.warn('[closet] push failed', err);
  }).then(function () {
    sync.busy = false;
    if (sync.again) { sync.again = false; return runPush(); }
  });
}

/* Keep a recent copy of the whole archive here: it is what spots a
   page you already saved, and where the tag list comes from. */
function maybePull(force) {
  return Store.meta.get('pulledAt').then(function (at) {
    if (!force && at && Date.now() - Date.parse(at) < PULL_EVERY) return;
    return Settings.apply().then(function (s) {
      if (!s.token) return;
      return Vault.pull();
    });
  }).catch(function (err) { console.warn('[closet] pull failed', err); });
}

function status() {
  return Promise.all([Settings.read(), Store.entries.dirty()]).then(function (r) {
    var s = r[0];
    return {
      configured: !!s.token,
      vault: s.vault,
      site: s.site,
      canvas: s.canvas,
      publish: s.publish,
      busy: sync.busy,
      error: sync.error,
      at: sync.at,
      dirty: r[1].length,
      localOnly: s.vault ? 0 : r[1].filter(function (e) { return !e.__deleted && !Schema.isPublic(e); }).length
    };
  });
}

/* ==================================================================
   the badge
   ================================================================== */

var badgeTimer = null;
function badgeAll(text, color, ms) {
  try {
    ext.action.setBadgeBackgroundColor({ color: color });
    if (ext.action.setBadgeTextColor) ext.action.setBadgeTextColor({ color: '#060608' });
    ext.action.setBadgeText({ text: text });
    clearTimeout(badgeTimer);
    if (ms) badgeTimer = setTimeout(function () { ext.action.setBadgeText({ text: '' }); }, ms);
  } catch (e) { /* no badge in this browser */ }
}

/* ==================================================================
   ways in
   ================================================================== */

function quietSave(kind, tab, click) {
  badgeAll('\u2026', '#9cd6ff', 0);
  return save(kind, tab, click).then(function (r) {
    badgeAll(r.existing ? '=' : '+', r.existing ? '#9d9da5' : '#b9ff66', r.existing ? 2500 : 0);
  }).catch(function (err) {
    console.warn('[closet] save failed', err);
    badgeAll('!', '#ff7a6b', 4000);
  });
}

var MENUS = [
  { id: 'closet-page', title: 'Save page to closet', contexts: ['page'] },
  { id: 'closet-selection', title: 'Save selection to closet', contexts: ['selection'] },
  { id: 'closet-link', title: 'Save link to closet', contexts: ['link'] },
  { id: 'closet-image', title: 'Save image to closet', contexts: ['image'] }
];

ext.runtime.onInstalled.addListener(function (details) {
  Promise.resolve(ext.contextMenus.removeAll()).then(function () {
    MENUS.forEach(function (m) { ext.contextMenus.create(m); });
  });
  if (details && details.reason === 'install') ext.runtime.openOptionsPage();
});

ext.contextMenus.onClicked.addListener(function (click, tab) {
  var kind = String(click.menuItemId).replace('closet-', '');
  quietSave(kind, tab, click);
});

ext.commands.onCommand.addListener(function (command, tab) {
  if (command !== 'save-quietly') return;
  var withTab = tab ? Promise.resolve(tab)
    : ext.tabs.query({ active: true, currentWindow: true }).then(function (t) { return t[0]; });
  withTab.then(function (t) { if (t) quietSave('page', t, {}); });
});

/* ---------------- the popup and the options page ---------------- */

function update(id, patch) {
  return Store.entries.get(id).then(function (entry) {
    if (!entry) throw new Error('That entry is gone.');
    if ('title' in patch) entry.title = String(patch.title || '').trim() || entry.title;
    if ('tags' in patch) entry.tags = Capture.normaliseTags(patch.tags || []);
    if ('public' in patch) { if (patch.public) delete entry.public; else entry.public = false; }
    return Vault.touch(entry).then(function () {
      schedulePush(900);
      return { entry: entry };
    });
  });
}

function knownTags() {
  return Store.entries.all().then(function (all) {
    var n = {};
    all.forEach(function (e) {
      if (e.__deleted) return;
      (e.tags || []).forEach(function (t) { n[t] = (n[t] || 0) + 1; });
    });
    return Object.keys(n).sort(function (a, b) { return n[b] - n[a] || a.localeCompare(b); });
  });
}

/* Options: check the token reaches both repos, the vault is private,
   and take a first copy of the archive. */
function verify() {
  return Settings.apply().then(function (s) {
    if (!s.token) throw new Error('Paste a token first.');
    var site = Vault.clientFor(s.site);
    if (!site) throw new Error('The site must look like owner/repo.');
    return site.verify().then(function (info) {
      if (!info.canPush) throw new Error('The token can read ' + s.site + ' but not write to it.');
      return Vault.checkVault(true);
    }).then(function () {
      return Vault.pull();
    }).then(function (pulled) {
      return { login: null, total: pulled.total, vault: s.vault };
    });
  });
}

var HANDLERS = {
  save: function (m) { return save('page', m.tab, {}); },
  update: function (m) { return update(m.id, m.patch || {}); },
  remove: function (m) {
    return Store.entries.get(m.id).then(function (e) {
      if (!e) return {};
      return Vault.remove(e).then(function () { schedulePush(200); return {}; });
    });
  },
  status: function () { return status(); },
  tags: function () { return knownTags().then(function (t) { return { tags: t }; }); },
  sync: function () { return runPush().then(function () { return maybePull(true); }).then(status); },
  verify: function () { return verify(); }
};

ext.runtime.onMessage.addListener(function (msg, sender, reply) {
  var fn = msg && HANDLERS[msg.type];
  if (!fn) return false;
  Promise.resolve().then(function () { return fn(msg); }).then(function (r) {
    reply(Object.assign({ ok: true }, r || {}));
  }, function (err) {
    reply({ ok: false, error: (err && err.message) || String(err) });
  });
  return true;   /* reply arrives asynchronously */
});
