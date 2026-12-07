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
   Its pictures are fetched in the tab too and staged under
   uploads/content/<id>/ as CI would name them (articlePictures).
   The popup can archive a page saved before again (rearchive).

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
   now: { file, words, images } (file is content/<id>.md's text,
   images the picture urls it points at, in reading order), or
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
          images: md.images,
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

/* ---------------- the article's pictures ----------------
   CI copies an article's pictures into uploads/content/<id>/ (as
   webp, at most 1280 wide), but a site that turns bots away for its
   pictures too loses them there. So the tab fetches them itself,
   with the page's cookies and referrer, and they are staged under
   the same names CI would use (01.webp, 02.webp, ...). With
   derived.contentImages set, CI takes them as already copied.

   All or nothing: when the tab cannot read some pictures (another
   site without CORS, and no permission here to fetch them instead)
   or cannot make webp (Safari), the text keeps its links and CI
   copies every picture as before, so its numbering never meets
   ours. A picture that would not come at all is dropped, caption
   and all, as CI drops one. */

var PICTURES = {
  count: 30,                       /* as CI's MAX_IMAGES */
  maxBytes: 5 * 1024 * 1024,       /* one picture, as fetched */
  maxTotal: 8 * 1024 * 1024,       /* all of them, as webp (CI's MAX_IMAGE_BYTES) */
  width: 1280,
  minWidth: 120,
  quality: 0.76,
  timeout: 15000                   /* one fetch */
};
/* How much longer than the text a save holds its push for pictures. */
var PICTURE_WAIT = 20000;

/* Runs in the tab (scripting.executeScript) or, for what the tab
   could not reach, here. Self-contained: it is serialised. Resolves
   to one result per url, in order: { url, data | blob, bytes } or
   { url, error }, with `blocked` for a fetch the browser refused
   (CORS) and `unsupported` when there is no webp encoder. */
function grabPictures(urls, o) {
  function base64(buf) {
    var bytes = new Uint8Array(buf);
    var out = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(out);
  }
  function canvas(w, h) {
    if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(w, h);
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  function encode(c) {
    if (c.convertToBlob) return c.convertToBlob({ type: 'image/webp', quality: o.quality });
    return new Promise(function (resolve) { c.toBlob(resolve, 'image/webp', o.quality); });
  }
  function one(url) {
    var init = { credentials: 'include' };
    if (!o.here) {
      var same = false;
      try { same = new URL(url, location.href).origin === location.origin; } catch (e) { /* not a url */ }
      /* Another site's pictures: only readable here if it allows any
         origin, which it never does for a request with cookies. */
      if (!same) init = { mode: 'cors', credentials: 'omit' };
    }
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = null;
    if (ctl) { init.signal = ctl.signal; timer = setTimeout(function () { ctl.abort(); }, o.timeout); }
    return fetch(url, init).then(function (res) {
      if (!res.ok) return { url: url, error: 'HTTP ' + res.status };
      var type = (res.headers.get('content-type') || '').toLowerCase();
      if (/svg/.test(type) || (type && !/^(image\/|application\/octet-stream)/.test(type))) return { url: url, error: 'not a picture' };
      if (Number(res.headers.get('content-length') || 0) > o.maxBytes) return { url: url, error: 'too big' };
      return res.blob().then(function (blob) {
        if (blob.size > o.maxBytes) return { url: url, error: 'too big' };
        if (/svg/.test(blob.type)) return { url: url, error: 'not a picture' };
        return createImageBitmap(blob).then(function (bmp) {
          if (!bmp.width || bmp.width < o.minWidth) { if (bmp.close) bmp.close(); return { url: url, error: 'too small' }; }
          var scale = Math.min(1, o.width / bmp.width);
          var w = Math.max(1, Math.round(bmp.width * scale));
          var h = Math.max(1, Math.round(bmp.height * scale));
          var c = canvas(w, h);
          c.getContext('2d').drawImage(bmp, 0, 0, w, h);
          if (bmp.close) bmp.close();
          return encode(c).then(function (out) {
            if (!out || out.type !== 'image/webp') return { url: url, unsupported: true };
            if (!o.base64) return { url: url, blob: out, bytes: out.size };
            return out.arrayBuffer().then(function (buf) { return { url: url, data: base64(buf), bytes: out.size }; });
          });
        });
      });
    }, function (err) {
      var aborted = err && err.name === 'AbortError';
      return { url: url, error: aborted ? 'timed out' : 'refused', blocked: !aborted };
    }).catch(function () {
      return { url: url, error: 'not a picture' };
    }).then(function (r) { clearTimeout(timer); return r; });
  }

  var out = new Array(urls.length);
  var total = 0;
  var next = 0;
  function worker() {
    if (next >= urls.length) return Promise.resolve();
    var at = next++;
    if (total > o.maxTotal) { out[at] = { url: urls[at], error: 'over the total' }; return worker(); }
    return one(urls[at]).then(function (r) {
      if (r.bytes) total += r.bytes;
      out[at] = r;
      return worker();
    });
  }
  return Promise.all([worker(), worker(), worker(), worker()]).then(function () { return out; });
}

/* lib/vault.js sends staged files under uploads/content/<id>/ with
   a browser copy's text. Until it does, pictures are left to CI:
   staged here, they would never leave the outbox. */
function vaultTakesPictures() {
  try {
    var path = 'uploads/content/probe/01.webp';
    var probe = { id: 'probe', type: 'article', derived: { content: '/content/probe.md', contentFrom: 'browser' } };
    return Vault.vaultFilesOf(probe, new Map([[path, {}]])).indexOf(path) >= 0;
  } catch (e) { return false; }
}

function fromBase64(data) {
  var bin = atob(data);
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/webp' });
}

/* What the tab refused, fetched from here instead, where the
   extension may read any site it has permission for (the marker's,
   when it is on). */
function refetchHere(results) {
  var origins = {};
  results.forEach(function (r) {
    if (!r.blocked) return;
    try { origins[new URL(r.url).origin + '/*'] = 1; } catch (e) { /* not a url */ }
  });
  var want = Object.keys(origins);
  if (!want.length || !ext.permissions) return Promise.resolve(results);
  return Promise.resolve(ext.permissions.contains({ origins: want })).then(function (granted) {
    if (!granted) return results;
    var urls = results.filter(function (r) { return r.blocked; }).map(function (r) { return r.url; });
    return grabPictures(urls, Object.assign({ here: true, base64: false }, PICTURES)).then(function (again) {
      var byUrl = new Map(again.map(function (r) { return [r.url, r]; }));
      return results.map(function (r) { return r.blocked ? byUrl.get(r.url) || r : r; });
    });
  }).catch(function () { return results; });
}

/* The markdown pointed at the copies, the rest dropped, the caption
   line after a dropped picture with it (CI's archiveImages). */
function pointAtCopies(text, local) {
  var out = [];
  var dropCaption = false;
  text.split('\n').forEach(function (line) {
    var m = line.match(/^!\[([^\]]*)\]\((.+)\)$/);
    if (m) {
      dropCaption = !local.has(m[2]);
      if (!dropCaption) out.push('![' + m[1] + '](' + local.get(m[2]) + ')');
      return;
    }
    if (dropCaption && /^> /.test(line)) { dropCaption = false; return; }
    if (line.trim()) dropCaption = false;
    out.push(line);
  });
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/* { file, count, blobs } with the pictures in hand, or null to
   leave them to CI. */
function articlePictures(id, tabId, file, urls) {
  urls = (urls || []).filter(function (u) {
    return /^https?:/i.test(u) && !/\.svg(?:[?#]|$)/i.test(u);
  }).slice(0, PICTURES.count);
  if (!urls.length || !vaultTakesPictures()) return Promise.resolve(null);
  return ext.scripting.executeScript({
    target: { tabId: tabId },
    func: grabPictures,
    args: [urls, Object.assign({ base64: true }, PICTURES)]
  }).then(function (res) {
    var got = res && res[0] && res[0].result;
    if (!got || got.length !== urls.length) return null;
    return refetchHere(got);
  }).then(function (got) {
    if (!got || got.some(function (r) { return !r || r.unsupported || r.blocked; })) return null;
    var local = new Map();
    var blobs = [];
    got.forEach(function (r) {
      if (!r.data && !r.blob) return;
      var path = 'uploads/content/' + id + '/' + String(blobs.length + 1).padStart(2, '0') + '.webp';
      var blob = r.blob || fromBase64(r.data);
      blobs.push({ path: path, blob: blob, mime: 'image/webp', size: blob.size });
      local.set(r.url, '/' + path);
    });
    return { file: pointAtCopies(file, local).replace(/\n*$/, '\n'), count: blobs.length, blobs: blobs };
  }).catch(function (err) {
    console.warn('[closet] pictures left to CI', err);
    return null;
  });
}

function within(promise, ms) {
  var timeout = new Promise(function (resolve) { setTimeout(function () { resolve(null); }, ms); });
  return Promise.race([promise, timeout]);
}

/* Read the page's article into a saved entry: the text (and its
   pictures, see above) staged in the outbox beside it, the entry
   pointed at it. Only with a vault: an archived copy of someone
   else's article never goes to the public site, published entry or
   not (lib/vault.js sends it to the vault alone). Replaces any copy
   there was, CI's or an earlier one from here. Only `derived`
   changes. Resolves to the entry, or null when there was no article
   or it was given up; never rejects. */
function archiveArticle(entry, tabId, settings) {
  if (!settings.vault || !tabId || !/^(article|link)$/.test(Schema.layoutOf(entry)) || !/^https?:/i.test(entry.url || '')) {
    return Promise.resolve(null);
  }
  var path = 'content/' + entry.id + '.md';
  var read = pageArticle(tabId, { id: entry.id, title: entry.title, url: entry.url, date: entry.created });
  return within(read, ARTICLE_WAIT).then(function (got) {
    if (!got) return null;
    var pics = null;
    return within(articlePictures(entry.id, tabId, got.file, got.images), PICTURE_WAIT).then(function (p) {
      pics = p;
      var file = pics ? pics.file : got.file;
      var staged = [{
        path: path,
        blob: new Blob([file], { type: 'text/markdown' }),
        mime: 'text/markdown',
        size: file.length
      }].concat(pics ? pics.blobs : []);
      /* Pictures an earlier, unpushed copy staged go with it. */
      var dir = 'uploads/content/' + entry.id + '/';
      return Store.blobs.paths().then(function (paths) {
        return Promise.all(paths.filter(function (p) { return String(p).indexOf(dir) === 0; })
          .map(function (p) { return Store.blobs.remove(p); }));
      }).then(function () {
        return Promise.all(staged.map(function (b) { return Store.blobs.put(b); }));
      });
    }).then(function () {
      /* The entry as it is now: the popup may have changed it. */
      return serial(function () {
        return Store.entries.get(entry.id).then(function (held) {
          if (!held || held.__deleted) return null;
          held.derived = held.derived || {};
          held.derived.content = '/' + path;
          held.derived.contentFrom = 'browser';
          held.derived.words = got.words;
          /* Set: CI takes the pictures as copied. Unset: CI copies
             the ones the text still links to. */
          if (pics) held.derived.contentImages = pics.count; else delete held.derived.contentImages;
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

/* Every save starts private. Publishing is a choice made for one
   thing, in the popup or the canvas, never a default. (An old
   `publish` setting from before is ignored.) */
function visibility(entry) {
  entry.public = false;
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
  return visibility(entry);
}

/* A highlight is filed under the page it came from (`of`). When the
   page is not saved yet it is saved too, privately like every
   save: you kept a passage, not necessarily the page.
   Resolves to the page entry if one was made here. */
function homeFor(quote, info, settings) {
  return Capture.linkHighlight(quote).then(function (page) {
    if (page || !/^https?:/i.test(info.url || '')) return null;
    var made = Capture.pageOf(quote, { url: cleanUrl(info.url), source: 'extension', title: info.title, text: info.description });
    if (!made) return null;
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
          var archiving = !!(source && settings.vault && (source.derived || {}).contentFrom !== 'browser');
          if (archiving) whileReading(archiveArticle(source, tab && tab.id, settings));
          schedulePush();
          return {
            entry: held, previous: held.__capturePrevious || null, existing: !!held.__capturePrevious,
            page: page && saved[0], archiving: archiving
          };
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

function whileReading(job) {
  reading.add(job);
  job.then(function () { reading.delete(job); });
  return job;
}

/* The popup's "archive this page again": the article in the tab
   replaces the vault's copy of a page already saved (CI's, or an
   older one from here). The tab must still be that page. */
function rearchive(id, tab) {
  if (!tab || !tab.id) return Promise.reject(new Error('No tab to read.'));
  return Promise.all([Settings.apply(), Store.entries.get(id)]).then(function (r) {
    var settings = r[0];
    var entry = r[1];
    if (!settings.vault) throw new Error('Archiving needs a vault (options).');
    if (!entry || entry.__deleted) throw new Error('That entry is gone.');
    var key = Schema.pageKey(cleanUrl(tab.url || ''));
    if (!key || key !== Schema.pageKey(cleanUrl(entry.url || ''))) {
      throw new Error('This tab is no longer that page.');
    }
    return whileReading(archiveArticle(entry, tab.id, settings)).then(function (held) {
      if (!held) throw new Error('No article to read on this page.');
      pageIndex = null;
      schedulePush();
      var d = held.derived || {};
      return { words: d.words || 0, pictures: d.contentImages == null ? null : d.contentImages };
    });
  });
}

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
      if (Schema.layoutOf(e) === 'quote') {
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

function sameSite(a, b) {
  try { return new URL(a).origin === new URL(b).origin; } catch (e) { return false; }
}

/* A single-page site changes its address without loading a page,
   so the marker there would keep the old page's answer: tell it.
   A tab with no marker in it just doesn't answer. The url is only
   reported for sites the marker's permission covers. */
if (ext.tabs && ext.tabs.onUpdated) {
  ext.tabs.onUpdated.addListener(function (tabId, change) {
    if (!change || !change.url || !/^https?:/i.test(change.url)) return;
    try {
      Promise.resolve(ext.tabs.sendMessage(tabId, { type: 'closet-moved', url: change.url })).catch(function () {});
    } catch (e) { /* no receiver */ }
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
  /* The page's own address when it is on the tab's site: a single-
     page site moves with pushState, and the tab's url can lag. */
  'page-highlights': function (m, sender) {
    var tabUrl = (sender && sender.tab && sender.tab.url) || '';
    return pageHighlights(sameSite(m.url, tabUrl) ? m.url : tabUrl || m.url);
  },
  /* The highlight button on a saved page: the text comes with it. */
  'highlight-add': function (m, sender) {
    var tab = sender && sender.tab;
    if (!tab) throw new Error('No tab.');
    var text = String(m.text || '').trim();
    if (!text) throw new Error('Nothing selected.');
    var url = sameSite(m.url, tab.url) ? m.url : tab.url || m.url;
    return save('selection', tab, {}, { url: url, title: m.title || tab.title || '', selection: text })
      .then(function (r) { return { id: r.entry.id }; });
  },
  marker: function () { return syncMarker(); },
  rearchive: function (m) { return rearchive(m.id, m.tab); },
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
