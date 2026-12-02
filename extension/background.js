/* ------------------------------------------------------------------
   closet extension - background.js
   Saving, without leaving the page. Uses the site's own code, copied
   into vendor/ by scripts/extension.mjs:

     lib/capture.js   what a page, link, image or selection becomes
     lib/vault.js     the push -- per entry, onto whatever the repos
                      hold, vault first, published entries to the site
     lib/store.js     this extension's outbox (its own IndexedDB)

   Ways in: the toolbar button (opens popup.html, which calls `save`),
   Alt+Shift+S (the same), Alt+Shift+D (save quietly), the
   right-click menu on a page, a link, an image or a selection, and
   the highlight button highlights.js shows on pages you saved.

   Saving a page with a vault set also archives the article as you
   see it, logged in and rendered: vendor/readability.js and
   vendor/article.js run in the tab, and the text is committed as
   content/<id>.md, to the vault only, in the same push as the entry.

   X bookmarks and Instagram saved posts come in through social.js:
   all at once from import.html, then the new ones once a day from
   the alarm below.
   ------------------------------------------------------------------ */
'use strict';

/* Chrome runs this as a service worker and needs the libraries
   imported; Firefox and Safari load them first from the manifest. */
if (typeof importScripts === 'function' && typeof self.ClosetCapture === 'undefined') {
  importScripts(
    'boot.js', 'vendor/schema.js', 'vendor/blurhash.js', 'vendor/enrich-local.js', 'vendor/card.js',
    'vendor/store.js', 'vendor/archive.js', 'vendor/github.js', 'settings.js', 'vendor/vault.js', 'vendor/notes.js', 'vendor/capture.js',
    'social.js'
  );
}

var ext = self.browser || self.chrome;
var Schema = self.ClosetSchema;
var Store = self.ClosetStore;
var Vault = self.ClosetVault;
var Capture = self.ClosetCapture;
var Settings = self.ClosetSettings;
var Social = self.ClosetSocial;

var PULL_EVERY = 6 * 3600 * 1000;
/* Opening the popup pulls a copy older than this, so tags added
   elsewhere show up as suggestions sooner. */
var PULL_ON_OPEN = 3600 * 1000;
/* How long a save holds its push for the article to be read, so both
   go in one commit. The entry is saved before this starts. */
var ARTICLE_WAIT = 4000;
var MAX_ARTICLE = 1500000;   /* characters; beyond this, CI's fetch is the copy */

/* ==================================================================
   reading the page
   ================================================================== */

/* Tracking parameters say nothing about what was saved. Nor does a
   text fragment the page was opened with (a highlight's own is added
   back by Capture.fromSelection, pointing at the new passage). */
function cleanUrl(raw) {
  try {
    var u = new URL(raw);
    Array.from(u.searchParams.keys()).forEach(function (k) {
      if (/^(utm_|fbclid$|gclid$|mc_|igshid$|ref_src$|si$)/i.test(k)) u.searchParams.delete(k);
    });
    u.hash = u.hash.split(':~:')[0].replace(/^#$/, '');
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

/* The article in the tab, read by Readability as the page stands
   now: { file, words, images } (file is content/<id>.md's text), or
   null when there is no article or the page will not let us in. */
function pageArticle(tabId, meta) {
  var target = { tabId: tabId };
  return ext.scripting.executeScript({
    target: target,
    files: ['vendor/readability.js', 'vendor/article.js']
  }).then(function () {
    return ext.scripting.executeScript({
      target: target,
      args: [meta],
      func: function (meta) {
        /* Runs in the page, next to the two files above. Readability
           takes the document apart, so it gets a copy. */
        if (typeof Readability !== 'function' || !self.ClosetArticle) return null;
        var A = self.ClosetArticle;
        var art = new Readability(document.cloneNode(true), { serializer: function (el) { return el; } }).parse();
        if (!art || !art.content) return null;
        var words = A.countWords(art.textContent);
        if (words <= 200) return null;
        var md = A.markdown(art.content, location.href);
        return {
          words: words,
          images: md.images.length,
          file: A.fileText({
            title: meta.title || art.title || meta.id,
            url: meta.url,
            date: meta.date,
            author: A.clean(art.byline || '', 120),
            text: md.text
          })
        };
      }
    });
  }).then(function (res) {
    var got = res && res[0] && res[0].result;
    return got && got.file && got.file.length <= MAX_ARTICLE ? got : null;
  }).catch(function (err) {
    console.warn('[closet] article not read', err);
    return null;
  });
}

/* Read the page's article into a saved entry: the text staged in the
   outbox beside it, the entry pointed at it. Only with a vault: an
   archived copy of someone else's article never goes to the public
   site, published entry or not (lib/vault.js sends it to the vault
   alone). Resolves when done or given up; never rejects. */
function archiveArticle(entry, tabId, settings) {
  if (!settings.vault || !tabId || !/^(article|link)$/.test(entry.type) || !/^https?:/i.test(entry.url || '')) {
    return Promise.resolve(null);
  }
  var path = 'content/' + entry.id + '.md';
  var read = pageArticle(tabId, { id: entry.id, title: entry.title, url: entry.url, date: entry.created });
  var timeout = new Promise(function (resolve) { setTimeout(function () { resolve(null); }, ARTICLE_WAIT); });
  return Promise.race([read, timeout]).then(function (got) {
    if (!got) return null;
    return Store.blobs.put({
      path: path,
      blob: new Blob([got.file], { type: 'text/markdown' }),
      mime: 'text/markdown',
      size: got.file.length
    }).then(function () {
      /* The entry as it is now: the popup may have changed it. */
      return serial(function () {
        return Store.entries.get(entry.id).then(function (held) {
          if (!held || held.__deleted) return null;
          held.derived = held.derived || {};
          held.derived.content = '/' + path;
          held.derived.contentFrom = 'browser';
          held.derived.words = got.words;
          held.__dirty = true;
          return Store.entries.put(held).then(function () { return held; });
        });
      });
    });
  }).catch(function (err) {
    console.warn('[closet] article not archived', err);
    return null;
  });
}

/* ==================================================================
   building and saving an entry
   ================================================================== */

function visibility(entry, settings) {
  if (settings.publish) delete entry.public; else entry.public = false;
  return entry;
}

/* kind: page - selection - link - image */
function build(kind, info, click, settings) {
  var opts = { source: 'extension' };
  var entry;

  if (kind === 'selection') {
    opts.fragment = true;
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

/* A highlight is filed under the page it came from (`of`). When the
   page is not saved yet it is saved too, privately whatever the
   publish setting: you kept a passage, not necessarily the page.
   Resolves to the page entry if one was made here. */
function homeFor(quote, info, settings) {
  return Capture.linkHighlight(quote).then(function (page) {
    if (page || !/^https?:/i.test(info.url || '')) return null;
    var made = Capture.fromUrl(cleanUrl(info.url), { source: 'extension', title: info.title, text: info.description });
    if (!made) return null;
    made.public = false;
    quote.of = made.id;
    return made;
  });
}

/* Save, or find what is already there. Returns { entry, existing,
   page }. `given` stands in for reading the tab (the highlight
   button, which already knows the text). */
function save(kind, tab, click, given) {
  return Settings.apply().then(function (settings) {
    return (given ? Promise.resolve(Object.assign({ description: '' }, given)) : pageInfo(tab)).then(function (info) {
      if (kind === 'page' && info.selection) kind = 'selection';
      var entry = build(kind, info, click || {}, settings);
      var home = kind === 'selection' ? homeFor(entry, info, settings) : Promise.resolve(null);
      return home.then(function (page) {
        var batch = page ? [page, entry] : [entry];
        return Capture.save(batch, []).then(function (saved) {
          pageIndex = null;
          var held = saved[saved.length - 1];
          var source = kind === 'page' ? held : page && saved[0];
          if (source && settings.vault && (source.derived || {}).contentFrom !== 'browser') {
            var job = archiveArticle(source, tab && tab.id, settings);
            reading.add(job);
            job.then(function () { reading.delete(job); });
          }
          schedulePush();
          return { entry: held, previous: held.__capturePrevious || null, existing: !!held.__capturePrevious, page: page && saved[0] };
        });
      });
    });
  });
}

/* ==================================================================
   sync
   ================================================================== */

var sync = { busy: false, again: false, timer: null, error: null, at: null, pushed: 0 };
/* Articles still being read off their tab (archiveArticle). A push
   waits for them, at most ARTICLE_WAIT, so a quick edit in the popup
   does not send the entry ahead of its text. */
var reading = new Set();

function schedulePush(delay) {
  clearTimeout(sync.timer);
  sync.timer = setTimeout(runPush, delay == null ? 400 : delay);
}

function runPush() {
  if (sync.busy) { sync.again = true; return Promise.resolve(); }
  sync.busy = true;
  sync.error = null;
  return Promise.all(Array.from(reading)).then(function () {
    return Settings.apply();
  }).then(function (s) {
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
function maybePull(force, maxAge) {
  return Store.meta.get('pullCheckedAt').then(function (at) {
    if (!force && at && Date.now() - Date.parse(at) < (maxAge || PULL_EVERY)) return;
    return Settings.apply().then(function (s) {
      if (!s.token) return;
      return Vault.pull({ changedOnly: !force }).then(function (pulled) {
        if (pulled) pageIndex = null;
      });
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

/* ---------------- x and instagram, daily ----------------
   Opens each source you turned on in a background tab, brings in
   what is new since last time, and closes the tab again. */

var SOCIAL_ALARM = 'closet-social';
var SOCIAL_EVERY = 24 * 60;   /* minutes */

function pushOrThrow() {
  return runPush().then(function () {
    pageIndex = null;
    if (sync.error) throw new Error(sync.error);
  });
}

function syncSocialAlarm() {
  if (!ext.alarms || !Social) return Promise.resolve();
  return Social.settings().then(function (s) {
    var on = s.x.daily || s.instagram.daily;
    return Promise.resolve(ext.alarms.get(SOCIAL_ALARM)).then(function (have) {
      if (on && !have) return ext.alarms.create(SOCIAL_ALARM, { delayInMinutes: 5, periodInMinutes: SOCIAL_EVERY });
      if (!on && have) return ext.alarms.clear(SOCIAL_ALARM);
    });
  }).catch(function (err) { console.warn('[closet] social alarm', err); });
}

function dailySocial() {
  return Promise.all([Social.settings(), Settings.apply()]).then(function (r) {
    var s = r[0];
    if (!r[1].token) return;
    var chain = Promise.resolve();
    ['x', 'instagram'].forEach(function (name) {
      if (!s[name].daily) return;
      chain = chain.then(function () {
        return Social.run(name, { mode: 'new', videos: s.videos, active: false, push: pushOrThrow })
          .then(function (st) { console.log('[closet] ' + name + ': ' + st.saved + ' new'); })
          .catch(function (err) { console.warn('[closet] ' + name + ' sync failed', err); });
      });
    });
    return chain;
  });
}

if (ext.alarms) {
  ext.alarms.onAlarm.addListener(function (alarm) {
    if (alarm.name === SOCIAL_ALARM) dailySocial();
  });
  syncSocialAlarm();
}

/* ---------------- the popup and the options page ---------------- */

/* Read-modify-writes of one entry, one at a time: the popup's edits
   and the article landing a moment after a save would otherwise each
   write back a copy without the other's change. */
var writes = Promise.resolve();
function serial(fn) {
  var next = writes.then(fn, fn);
  writes = next.catch(function () {});
  return next;
}

function update(id, patch) {
  return serial(function () {
    return Store.entries.get(id).then(function (entry) {
      if (!entry) throw new Error('That entry is gone.');
      if ('title' in patch) entry.title = String(patch.title || '').trim() || entry.title;
      if ('tags' in patch) entry.tags = Capture.normaliseTags(patch.tags || []);
      if ('public' in patch) { if (patch.public) delete entry.public; else entry.public = false; }
      return Vault.touch(entry).then(function () {
        pageIndex = null;
        schedulePush(900);
        return { entry: entry };
      });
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

/* ---------------- highlights on the page ----------------
   highlights.js asks, on every page it runs on, whether you saved it
   and what you highlighted there. The answer comes from this
   browser's copy of the archive; nothing leaves the browser. The
   index is rebuilt after anything changes it. */

var pageIndex = null;   /* Promise<{ pages: Map(key → entry), quotes: Map(key → [quote]) }> */

function pagesNow() {
  if (pageIndex) return pageIndex;
  pageIndex = Store.entries.all().then(function (all) {
    var pages = new Map();
    var quotes = new Map();
    var byId = new Map(all.map(function (e) { return [e.id, e]; }));
    all.forEach(function (e) {
      if (e.__deleted) return;
      if (e.type === 'quote') {
        /* Filed under its page, or wherever it was lifted from. */
        var home = e.of && byId.get(e.of);
        var k = Schema.pageKey((home && home.url) || e.url);
        if (!k) return;
        if (!quotes.has(k)) quotes.set(k, []);
        quotes.get(k).push(e);
        return;
      }
      var pk = Schema.pageKey(e.url);
      if (pk && !pages.has(pk)) pages.set(pk, e);
    });
    return { pages: pages, quotes: quotes };
  });
  pageIndex.catch(function () { pageIndex = null; });
  return pageIndex;
}

function pageHighlights(url) {
  var k = Schema.pageKey(url);
  if (!k) return Promise.resolve({ saved: false, quotes: [] });
  return pagesNow().then(function (ix) {
    return {
      saved: ix.pages.has(k),
      quotes: (ix.quotes.get(k) || []).map(function (q) { return q.text || ''; }).filter(Boolean)
    };
  });
}

/* The content script runs on every site, so it is off until you turn
   it on in the options (an optional permission), and registered
   here, not in the manifest. */
var MARKER_ORIGINS = ['https://*/*', 'http://*/*'];
var MARKER = {
  id: 'closet-highlights',
  matches: MARKER_ORIGINS,
  js: ['highlights.js'],
  css: ['highlights.css'],
  runAt: 'document_idle'
};

function syncMarker() {
  if (!ext.permissions || !ext.scripting.registerContentScripts) return Promise.resolve({ marker: false });
  return Promise.resolve(ext.permissions.contains({ origins: MARKER_ORIGINS })).then(function (granted) {
    return Promise.resolve(ext.scripting.getRegisteredContentScripts({ ids: [MARKER.id] })).then(function (have) {
      var on = !!(have && have.length);
      if (granted && !on) return ext.scripting.registerContentScripts([MARKER]);
      if (!granted && on) return ext.scripting.unregisterContentScripts({ ids: [MARKER.id] });
    }).then(function () { return { marker: granted }; });
  }).catch(function (err) {
    console.warn('[closet] highlight marker', err);
    return { marker: false, error: err.message };
  });
}

if (ext.permissions && ext.permissions.onAdded) {
  ext.permissions.onAdded.addListener(function () { syncMarker(); });
  ext.permissions.onRemoved.addListener(function () { syncMarker(); });
}
syncMarker();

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
      if (m.previous && m.previous.id === e.id) e.__capturePrevious = m.previous;
      return Capture.undo(e).then(function () { pageIndex = null; schedulePush(200); return {}; });
    });
  },
  status: function () { return status(); },
  /* The popup's tag suggestions: from a copy at most an hour old,
     unless the pull takes long, when the copy here will do. */
  tags: function () {
    var pulled = maybePull(false, PULL_ON_OPEN);
    var enough = new Promise(function (resolve) { setTimeout(resolve, 2500); });
    return Promise.race([pulled, enough]).then(knownTags).then(function (t) { return { tags: t }; });
  },
  'page-highlights': function (m, sender) {
    return pageHighlights((sender && sender.tab && sender.tab.url) || m.url);
  },
  /* The highlight button on a saved page: the text comes with it. */
  'highlight-add': function (m, sender) {
    var tab = sender && sender.tab;
    if (!tab) throw new Error('No tab.');
    var text = String(m.text || '').trim();
    if (!text) throw new Error('Nothing selected.');
    return save('selection', tab, {}, { url: tab.url || m.url, title: m.title || tab.title || '', selection: text })
      .then(function (r) { return { id: r.entry.id }; });
  },
  marker: function () { return syncMarker(); },
  sync: function () { return runPush().then(function () { return maybePull(true); }).then(status); },
  /* The import page: send what it saved, and say if that failed. */
  push: function () {
    return pushOrThrow().then(status, function (err) {
      return status().then(function (st) { st.pushError = err.message; return st; });
    });
  },
  'social-alarm': function () { return syncSocialAlarm().then(function () { return {}; }); },
  verify: function () { return verify(); }
};

/* What highlights.js, running inside web pages, may ask for. The
   popup and the options page are the extension's own pages. */
var FROM_PAGES = { 'page-highlights': 1, 'highlight-add': 1 };

function ownPage(sender) {
  var base = ext.runtime.getURL('');
  return !!sender && !!sender.url && sender.url.indexOf(base) === 0;
}

ext.runtime.onMessage.addListener(function (msg, sender, reply) {
  var fn = msg && HANDLERS[msg.type];
  if (!fn) return false;
  if (!ownPage(sender) && !FROM_PAGES[msg.type]) return false;
  Promise.resolve().then(function () { return fn(msg, sender); }).then(function (r) {
    reply(Object.assign({ ok: true }, r || {}));
  }, function (err) {
    reply({ ok: false, error: (err && err.message) || String(err) });
  });
  return true;   /* reply arrives asynchronously */
});
