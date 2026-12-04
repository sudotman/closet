/* ------------------------------------------------------------------
   closet extension - social.js
   Your X bookmarks and Instagram saved posts, brought into closet:
   all of them once (import.html), then the new ones every day (the
   alarm in background.js). The same code does both; a daily run
   simply stops at the first posts it has seen before.

     reading    social-page.js, injected into a logged-in x.com or
                instagram.com tab, hands back plain records.
     filling in X's public embed data (cdn.syndication.twimg.com)
                gives a tweet's full text and its video files.
     keeping    the pictures and videos are downloaded here and saved
                with the entry (Instagram's links expire within days).
                Videos can be left out: they are most of the bytes.
     saving     Capture.save, the same as every other way in. Private,
                like every capture. A post's id comes from the site's
                own id (x-<tweet id>, ig-<media id>), so nothing is
                saved twice, and a post you delete in closet is
                remembered here and not brought back.
     tags       an Instagram collection is a folder you made, so its
                name becomes a tag (a post added to one later gets it
                on the next pass). Everything else is left to CI,
                which suggests tags into `derived` as usual.

   Loaded by the background (with the other vendor scripts) and by
   import.html. Keep it ASCII: Safari reads background scripts as
   Windows-1252.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var ext = global.browser || global.chrome;
  function Schema() { return global.ClosetSchema; }
  function Store() { return global.ClosetStore; }
  function Capture() { return global.ClosetCapture; }
  function Local() { return global.ClosetEnrich; }

  var SOURCES = {
    x: {
      label: 'x bookmarks',
      home: 'https://x.com/i/bookmarks',
      /* /i/bookmarks redirects to /i/history, whose first tab it is. */
      tab: /^https:\/\/(x|twitter)\.com\/i\/(bookmarks|history)\/?(\?|#|$)/,
      origins: ['https://x.com/*', 'https://*.twimg.com/*'],
      prefix: 'x',
      site: 'x.com'
    },
    instagram: {
      label: 'instagram saved',
      home: 'https://www.instagram.com/',
      tab: /^https:\/\/www\.instagram\.com\//,
      origins: ['https://www.instagram.com/*', 'https://*.cdninstagram.com/*', 'https://*.fbcdn.net/*'],
      prefix: 'ig',
      site: 'instagram.com'
    }
  };

  /* Push after this many posts, so a long import lands in pieces and
     GitHub's limit on new content per hour is met gently. */
  var PUSH_EVERY = 10;
  /* The biggest video kept. GitHub's API turns away an upload that
     takes much over a minute (as a 401 "Bad credentials"), which on a
     home connection is somewhere past 25 MB. A smaller version is
     tried first; failing all, the video is kept as its poster. */
  var MAX_VIDEO = 20 * 1000 * 1000;
  /* A daily run stops after this many posts in a row it already has. */
  var KNOWN_STOP = 3;
  /* Another run holding the lock this recently is taken to be alive. */
  var LOCK_MS = 20 * 60 * 1000;
  var SETTINGS_KEY = 'social';

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function nowIso() { return Schema().nowIso(); }
  function iso(t) {
    var d = new Date(t);
    return isNaN(d.getTime()) ? '' : d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  /* ---------------- settings ---------------- */

  var DEFAULTS = { videos: true, x: { daily: false }, instagram: { daily: false } };

  function settings() {
    return ext.storage.local.get(SETTINGS_KEY).then(function (got) {
      var s = (got && got[SETTINGS_KEY]) || {};
      return {
        videos: s.videos !== false,
        x: Object.assign({}, DEFAULTS.x, s.x || {}),
        instagram: Object.assign({}, DEFAULTS.instagram, s.instagram || {})
      };
    });
  }

  function saveSettings(next) {
    return settings().then(function (cur) {
      var merged = {
        videos: 'videos' in next ? !!next.videos : cur.videos,
        x: Object.assign(cur.x, next.x || {}),
        instagram: Object.assign(cur.instagram, next.instagram || {})
      };
      var o = {};
      o[SETTINGS_KEY] = merged;
      return ext.storage.local.set(o).then(function () { return merged; });
    });
  }

  function hasAccess(name) {
    if (!ext.permissions || !ext.permissions.contains) return Promise.resolve(true);
    return Promise.resolve(ext.permissions.contains({ origins: SOURCES[name].origins }));
  }

  /* Only from a click on an extension page. */
  function askAccess(name) {
    if (!ext.permissions || !ext.permissions.request) return Promise.resolve(true);
    return Promise.resolve(ext.permissions.request({ origins: SOURCES[name].origins }));
  }

  /* ---------------- what has been seen ----------------
     meta 'social:<name>' = { seen: { <post id>: { n, t } }, last }
     n: how many entries the post made; t: collection tags applied,
     so a tag you remove is not put back. */

  function memory(name) {
    return Store().meta.get('social:' + name, null).then(function (m) {
      m = m || {};
      return { seen: m.seen || {}, names: m.names || {}, last: m.last || '', count: m.count || 0 };
    });
  }

  function remember(name, mem) {
    mem.count = Object.keys(mem.seen).length;
    return Store().meta.set('social:' + name, mem);
  }

  function lock(name, owner) {
    var key = 'social:lock';
    return Store().meta.get(key, null).then(function (held) {
      if (held && held.owner !== owner && Date.now() - held.at < LOCK_MS) {
        throw new Error('an import is already running (' + held.source + ')');
      }
      return Store().meta.set(key, { owner: owner, source: name, at: Date.now() });
    });
  }
  function unlock(owner) {
    return Store().meta.get('social:lock', null).then(function (held) {
      if (held && held.owner === owner) return Store().meta.remove('social:lock');
    });
  }

  /* ---------------- the tab ---------------- */

  function settle(tabId) {
    return new Promise(function (resolve) {
      var finished = false;
      function done() {
        if (finished) return;
        finished = true;
        ext.tabs.onUpdated.removeListener(listen);
        /* The sites draw after load; give them a moment. */
        setTimeout(resolve, 2500);
      }
      function listen(id, info) { if (id === tabId && info.status === 'complete') done(); }
      ext.tabs.onUpdated.addListener(listen);
      Promise.resolve(ext.tabs.get(tabId)).then(function (t) { if (t && t.status === 'complete') done(); });
      setTimeout(done, 30000);
    });
  }

  /* A tab already showing the place, or a new one. */
  function openTab(name, active) {
    var src = SOURCES[name];
    return Promise.resolve(ext.tabs.query({})).then(function (tabs) {
      var have = tabs.filter(function (t) { return src.tab.test(t.url || ''); })[0];
      /* X only draws more bookmarks while its tab is on screen. */
      if (have) {
        var show = active ? Promise.resolve(ext.tabs.update(have.id, { active: true })).catch(function () {}) : Promise.resolve();
        return show.then(function () { return { id: have.id, opened: false }; });
      }
      return Promise.resolve(ext.tabs.create({ url: src.home, active: !!active })).then(function (t) {
        return settle(t.id).then(function () { return { id: t.id, opened: true }; });
      });
    });
  }

  function inject(tabId) {
    return ext.scripting.executeScript({ target: { tabId: tabId }, files: ['social-page.js'] });
  }

  function call(tabId, source, fn, args) {
    return ext.scripting.executeScript({
      target: { tabId: tabId },
      args: [source, fn, args || []],
      func: function (source, fn, args) {
        var s = self.__closetSocial;
        if (!s) return { ok: false, error: 'the reader is not in this tab' };
        return Promise.resolve().then(function () { return s[source][fn].apply(null, args); })
          .then(function (r) { return { ok: true, r: r }; },
            function (e) { return { ok: false, error: String((e && e.message) || e) }; });
      }
    }).then(function (res) {
      var got = res && res[0] && res[0].result;
      if (!got) throw new Error('the tab stopped answering (closed, or it went to another page)');
      if (!got.ok) throw new Error(got.error);
      return got.r;
    });
  }

  /* ---------------- x ---------------- */

  /* The token X's own embed script sends with a tweet id. */
  function xToken(id) {
    return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  }

  function xDetail(id) {
    var url = 'https://cdn.syndication.twimg.com/tweet-result?id=' + encodeURIComponent(id) +
      '&lang=en&token=' + xToken(id);
    return fetch(url, { credentials: 'omit' }).then(function (res) {
      return res.ok ? res.json() : null;
    }).catch(function () { return null; });
  }

  /* Short links spelled out; the link to the tweet's own media gone. */
  function xText(t) {
    var text = String(t.text || '');
    ((t.entities && t.entities.urls) || []).forEach(function (u) {
      if (u.url && u.expanded_url) text = text.split(u.url).join(u.expanded_url);
    });
    ((t.entities && t.entities.media) || []).concat(t.mediaDetails || []).forEach(function (m) {
      if (m.url) text = text.split(m.url).join('');
    });
    return text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  }

  function xVariant(info) {
    var mp4 = ((info && info.variants) || []).filter(function (v) { return v.content_type === 'video/mp4'; });
    if (!mp4.length) return '';
    /* The best one up to about 720p. */
    mp4.sort(function (a, b) { return (b.bitrate || 0) - (a.bitrate || 0); });
    var pick = mp4.filter(function (v) { return (v.bitrate || 0) <= 2200000; })[0] || mp4[mp4.length - 1];
    return pick.url;
  }

  /* The lower-bitrate versions, best first: fallbacks for size. */
  function xAlts(info, chosen) {
    return ((info && info.variants) || []).filter(function (v) {
      return v.content_type === 'video/mp4' && v.url !== chosen;
    }).sort(function (a, b) { return (b.bitrate || 0) - (a.bitrate || 0); })
      .filter(function (v) { return (v.bitrate || 0) <= 2200000; })
      .map(function (v) { return v.url; });
  }

  function largePhoto(src) {
    if (/[?&]name=/.test(src)) return src.replace(/([?&]name=)\w+/, '$1large');
    return src + (src.indexOf('?') >= 0 ? '&' : '?') + 'name=large';
  }

  function xPost(dom, syn) {
    var handle = (syn && syn.user && syn.user.screen_name) || dom.handle;
    var post = {
      pid: dom.id,
      url: 'https://x.com/' + handle + '/status/' + dom.id,
      handle: handle,
      name: (syn && syn.user && syn.user.name) || dom.name || '',
      text: dom.text || '',
      at: iso((syn && syn.created_at) || dom.at),
      media: [],
      tags: []
    };
    if (syn) {
      var full = xText(syn);
      if (full.length >= post.text.length) post.text = full;
      post.media = (syn.mediaDetails || []).map(function (m) {
        var dims = m.original_info ? [m.original_info.width, m.original_info.height] : null;
        if (m.type === 'photo') return { kind: 'image', url: largePhoto(m.media_url_https), w: dims && dims[0], h: dims && dims[1] };
        var v = xVariant(m.video_info);
        if (!v) return { kind: 'image', url: largePhoto(m.media_url_https), w: dims && dims[0], h: dims && dims[1] };
        return { kind: 'video', url: v, alts: xAlts(m.video_info, v), poster: m.media_url_https, w: dims && dims[0], h: dims && dims[1] };
      });
    }
    /* Not in the embed data (a protected account, a deleted tweet):
       the photos the page showed, and no video. */
    if (!post.media.length && dom.photos && dom.photos.length) {
      post.media = dom.photos.map(function (src) { return { kind: 'image', url: largePhoto(src) }; });
    }
    return post;
  }

  /* ---------------- instagram ---------------- */

  function igPost(raw, tags) {
    return {
      pid: raw.id,
      url: 'https://www.instagram.com/' + (raw.reel ? 'reel' : 'p') + '/' + raw.code + '/',
      handle: raw.handle,
      name: raw.name,
      text: raw.text,
      at: raw.at,
      media: raw.media || [],
      tags: tags || []
    };
  }

  /* ---------------- entries ---------------- */

  function titleOf(post) {
    var line = String(post.text || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean)[0] || '';
    if (line.length > 90) line = line.slice(0, 88).replace(/\s+\S*$/, '') + '\u2026';
    return line || ('@' + post.handle);
  }

  function authorOf(post) {
    return post.name && post.name !== post.handle ? post.name + ' (@' + post.handle + ')' : '@' + post.handle;
  }

  function entryId(name, pid, i) {
    return SOURCES[name].prefix + '-' + pid + (i ? '-' + (i + 1) : '');
  }

  function extFor(mime, url) {
    if (/jpeg/.test(mime)) return 'jpg';
    if (/png/.test(mime)) return 'png';
    if (/webp/.test(mime)) return 'webp';
    if (/gif/.test(mime)) return 'gif';
    if (/mp4/.test(mime)) return 'mp4';
    var m = String(url).split('?')[0].match(/\.(jpe?g|png|webp|gif|mp4)$/i);
    return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : (/video/.test(mime) ? 'mp4' : 'jpg');
  }

  function download(url) {
    return fetch(url, { credentials: 'omit' }).then(function (res) {
      if (!res.ok) throw new Error('media answered ' + res.status);
      return res.blob();
    });
  }

  /* The first of these urls whose file fits under MAX_VIDEO, asked by
     size before it is downloaded where the server says. Null if none
     does. */
  function smallEnough(urls) {
    var i = 0;
    function next() {
      if (i >= urls.length) return Promise.resolve(null);
      var url = urls[i++];
      return fetch(url, { method: 'HEAD', credentials: 'omit' }).then(function (res) {
        var n = Number(res.headers.get('content-length'));
        return res.ok && n > MAX_VIDEO ? null : download(url);
      }).catch(function () { return download(url).catch(function () { return null; }); })
        .then(function (b) { return b && b.size <= MAX_VIDEO ? b : next(); });
    }
    return next();
  }

  function blobRecord(path, blob) {
    return { path: path, blob: blob, mime: blob.type || '', size: blob.size };
  }

  /* One picture or video of a post -> { entry, blob, extra } (extra:
     a video's poster, staged on its own), or null if it could not be
     fetched. */
  function mediaEntry(name, post, m, i, n, opts) {
    var id = entryId(name, post.pid, i);
    var wantVideo = m.kind === 'video' && opts.videos;
    var first = wantVideo ? smallEnough([m.url].concat(m.alts || [])) : Promise.resolve(null);
    return first.then(function (video) {
      var pictureUrl = m.kind === 'video' ? m.poster : m.url;
      var picture = pictureUrl ? download(pictureUrl).catch(function () { return null; }) : Promise.resolve(null);
      return picture.then(function (pic) {
        if (!video && !pic) return null;
        var e = Capture().blank(name);
        e.id = id;
        e.title = titleOf(post) + (n > 1 ? ' (' + (i + 1) + '/' + n + ')' : '');
        if (i === 0 && post.text) e.text = post.text;
        e.url = post.url;
        e.tags = post.tags.slice();
        e.created = post.at || nowIso();
        e.derived = { site: SOURCES[name].site, author: authorOf(post) };
        if (m.w && m.h) e.derived.dims = [m.w, m.h];
        var out = { entry: e, blob: null, extra: null };

        var picPath = pic ? 'uploads/' + id + (video ? '-poster' : '') + '.' + extFor(pic.type, pictureUrl) : '';
        if (video) {
          var vPath = 'uploads/' + id + '.' + extFor(video.type, m.url);
          e.derived.kind = 'video';
          e.src = '/' + vPath;
          e.size = video.size;
          if (video.size > Schema().MEDIA_PART_BYTES) e.parts = Math.ceil(video.size / Schema().MEDIA_PART_BYTES);
          out.blob = blobRecord(vPath, video);
          if (pic) { e.derived.hero = '/' + picPath; out.extra = blobRecord(picPath, pic); }
          return out;
        }
        /* A picture, or a video kept as its poster. */
        e.derived.kind = 'image';
        e.src = '/' + picPath;
        e.alt = titleOf(post);
        e.size = pic.size;
        out.blob = blobRecord(picPath, pic);
        var described = Local() && Local().fromImage ? Local().fromImage(pic).catch(function () { return null; }) : Promise.resolve(null);
        return described.then(function (local) {
          if (local) {
            if (local.dims) e.derived.dims = local.dims;
            if (local.palette && local.palette.length) e.derived.palette = local.palette;
            if (local.blur) e.derived.blur = local.blur;
          }
          return out;
        });
      });
    }).catch(function (err) {
      console.warn('[closet] ' + id + ': ' + err.message);
      return null;
    });
  }

  /* A post with no picture that could be kept: its words, as a quote
     of the post, or the bare link if it had none. */
  function textEntry(name, post) {
    var C = Capture();
    var id = entryId(name, post.pid, 0);
    var e = post.text
      ? C.fromSelection({ text: post.text, url: post.url, title: titleOf(post) }, { source: name, id: id })
      : C.fromUrl(post.url, { source: name, id: id, title: '@' + post.handle });
    e.id = id;
    e.source = name;
    if (Schema().isQuote(e)) e.linkText = '@' + post.handle;
    e.tags = post.tags.slice();
    e.created = post.at || nowIso();
    e.derived.site = SOURCES[name].site;
    e.derived.author = authorOf(post);
    return e;
  }

  function savePost(name, post, opts) {
    var n = post.media.length;
    return Promise.all(post.media.map(function (m, i) { return mediaEntry(name, post, m, i, n, opts); }))
      .then(function (made) {
        made = made.filter(Boolean);
        var entries = made.map(function (r) { return r.entry; });
        var blobs = made.map(function (r) { return r.blob; }).filter(Boolean);
        var extras = made.map(function (r) { return r.extra; }).filter(Boolean);
        if (!entries.length) entries = [textEntry(name, post)];
        /* When you kept it, not when it was posted: `created` is the
           post's date, and *newest* sorts by this. */
        if (post.savedAt) entries.forEach(function (e) { e.savedAt = post.savedAt; });
        /* A post's pictures are one thing: the wall shows them as one
           tile, and each can still be taken out or deleted. */
        if (entries.length > 1) {
          var group = entryId(name, post.pid, 0);
          entries.forEach(function (e) { e.group = group; });
        }
        /* Posters first: the entry pointing at one must never be
           pushed ahead of it. */
        return Promise.all(extras.map(function (b) { return Store().blobs.put(b); })).then(function () {
          return Capture().save(entries, blobs);
        }).then(function () {
          return { n: entries.length, media: made.length < n ? n - made.length : 0 };
        });
      });
  }

  /* Add collection tags to a post saved earlier: only tags never put
     there before and never dismissed. */
  function retag(name, mem, pid, tags) {
    var rec = mem.seen[pid];
    if (!rec || !tags.length) return Promise.resolve(false);
    var fresh = tags.filter(function (t) { return (rec.t || []).indexOf(t) === -1; });
    if (!fresh.length) return Promise.resolve(false);
    var ids = [];
    for (var i = 0; i < (rec.n || 1); i++) ids.push(entryId(name, pid, i));
    return Promise.all(ids.map(function (id) {
      return Store().entries.get(id).then(function (e) {
        if (!e || e.__deleted) return;
        var no = e.dismissedTags || [];
        var add = fresh.filter(function (t) { return (e.tags || []).indexOf(t) === -1 && no.indexOf(t) === -1; });
        if (!add.length) return;
        e.tags = (e.tags || []).concat(add);
        e.updated = nowIso();
        e.__dirty = true;
        return Store().entries.put(e);
      });
    })).then(function () {
      rec.t = (rec.t || []).concat(fresh);
      return true;
    });
  }

  /* ---------------- the run ---------------- */

  function isRateLimit(err) {
    return /rate limit|secondary|abuse|\b(403|429)\b/i.test(String((err && err.message) || err));
  }

  /* Push what is saved so far; wait out GitHub's limits rather than
     give up (everything is already saved here either way). */
  function pushNow(opts, state, report) {
    /* No push given: saving here only, pushed later by hand. */
    if (!opts.push) return Promise.resolve();
    function attempt(n) {
      return Promise.resolve(opts.push()).catch(function (err) {
        if (!isRateLimit(err) || n >= 12 || opts.stopped()) {
          state.note = 'push failed: ' + ((err && err.message) || err) + ' (saved here; it will go with the next sync)';
          report();
          return null;
        }
        var wait = Math.min(15, n * 2);
        state.note = 'github asked to slow down; waiting ' + wait + ' min';
        report();
        return sleep(wait * 60000).then(function () { state.note = ''; report(); return attempt(n + 1); });
      });
    }
    state.phase = 'pushing';
    report();
    return attempt(1).then(function () { state.phase = 'reading'; report(); });
  }

  /* opts: mode 'all' | 'new', videos, active (show the tab), push()
     (leave out to save here only), progress(state), stop() -> true to
     stop after the current post. */
  function run(name, opts) {
    opts = opts || {};
    var src = SOURCES[name];
    if (!src) return Promise.reject(new Error('unknown source ' + name));
    var owner = name + ':' + Math.random().toString(36).slice(2);
    var state = { source: name, mode: opts.mode || 'new', phase: 'starting', found: 0, saved: 0, known: 0, entries: 0, missing: 0, retagged: 0, note: '' };
    var report = function () { if (opts.progress) opts.progress(Object.assign({}, state)); };
    opts.stopped = function () { return !!(opts.stop && opts.stop()); };
    var tab = null;
    var mem = null;
    var sincePush = 0;
    /* Bookmarks and saved posts come newest first, with no date of
       their own: each is stamped a second before the one above it, so
       *newest* keeps the order you saved them in. */
    var runAt = Date.now();
    var nth = 0;
    function pause(ms) { return tab ? call(tab.id, 'util', 'wait', [ms]) : sleep(ms); }

    function keep(post) {
      state.found++;
      var pid = post.pid;
      return Store().entries.get(entryId(name, pid, 0)).then(function (have) {
        if (mem.seen[pid] || have) {
          state.known++;
          if (!mem.seen[pid]) mem.seen[pid] = { n: post.media.length || 1, t: post.tags.slice() };
          return retag(name, mem, pid, post.tags).then(function (did) {
            if (did) { state.retagged++; sincePush++; }
            return false;
          });
        }
        state.phase = 'saving';
        post.savedAt = new Date(runAt - (nth++) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
        report();
        return savePost(name, post, opts).then(function (r) {
          mem.seen[pid] = { n: r.n, t: post.tags.slice() };
          state.saved++;
          state.entries += r.n;
          state.missing += r.media;
          sincePush++;
          return remember(name, mem).then(function () { return true; });
        });
      }).then(function (isNew) {
        report();
        if (sincePush >= PUSH_EVERY) { sincePush = 0; return pushNow(opts, state, report).then(function () { return isNew; }); }
        return isNew;
      });
    }

    function runX() {
      var knownRun = 0;
      /* From the top, with a fresh memory of what the tab handed back:
         a tab kept from an earlier run is wherever that one stopped. */
      var begin = call(tab.id, 'x', 'start').catch(function () {});
      function step() {
        if (opts.stopped()) return null;
        state.phase = 'reading';
        report();
        return call(tab.id, 'x', 'next').then(function (got) {
          var chain = Promise.resolve(false);
          var stop = false;
          got.items.forEach(function (item) {
            chain = chain.then(function () {
              if (stop || opts.stopped()) return;
              return xDetail(item.id).then(function (syn) {
                return keep(xPost(item, syn));
              }).then(function (isNew) {
                knownRun = isNew ? 0 : knownRun + 1;
                if (state.mode === 'new' && knownRun >= KNOWN_STOP) stop = true;
              });
            });
          });
          return chain.then(function () {
            if (stop || got.done) return null;
            return step();
          });
        });
      }
      return begin.then(step);
    }

    /* Each saved post says which of your collections it is in, so
       every pass over the saved posts also picks up collections a post
       joined later (`keep` retags posts already here). Names are looked
       up once per collection and remembered. */
    function runInstagram() {
      var names = mem.names = mem.names || {};
      /* settings.instagram.renames: { collection tag: your tag }, for
         collections whose tag you renamed in closet; '' drops one. */
      var renames = {};
      var knownRun = 0;
      function nameAll(items) {
        var ids = {};
        items.forEach(function (raw) {
          (raw.collections || []).forEach(function (id) { if (!(id in names)) ids[id] = 1; });
        });
        var chain = Promise.resolve();
        Object.keys(ids).forEach(function (id) {
          chain = chain.then(function () {
            state.phase = 'reading collections';
            report();
            return call(tab.id, 'instagram', 'collectionName', [id]).catch(function () { return ''; }).then(function (n) {
              /* Tags are single words: "Recipes & Food" -> recipes-food.
                 A name that is only emoji gives no tag. Unknown names
                 are asked again on the next run. */
              if (n) names[id] = Schema().slugify(n);
              return pause(600);
            });
          });
        });
        return chain;
      }
      function tagsFor(raw) {
        var t = (raw.collections || []).map(function (id) {
          var n = names[id];
          return n && Object.prototype.hasOwnProperty.call(renames, n) ? renames[n] : n;
        });
        return Array.from(new Set(t.filter(Boolean)));
      }
      function page(maxId) {
        if (opts.stopped()) return null;
        state.phase = 'reading';
        report();
        return call(tab.id, 'instagram', 'saved', [maxId]).then(function (got) {
          return nameAll(got.items).then(function () {
            var chain = Promise.resolve();
            var stop = false;
            got.items.forEach(function (raw) {
              chain = chain.then(function () {
                if (stop || opts.stopped()) return;
                return keep(igPost(raw, tagsFor(raw))).then(function (isNew) {
                  knownRun = isNew ? 0 : knownRun + 1;
                  if (state.mode === 'new' && knownRun >= KNOWN_STOP) stop = true;
                });
              });
            });
            return chain.then(function () {
              if (stop || !got.next) return null;
              /* A person's pace, not a scraper's. */
              return pause(2000 + Math.random() * 1500).then(function () { return page(got.next); });
            });
          });
        });
      }
      return settings().then(function (s) { renames = s.instagram.renames || {}; }).then(function () { return page(''); });
    }

    return lock(name, owner).then(function () {
      return memory(name);
    }).then(function (m) {
      mem = m;
      return hasAccess(name);
    }).then(function (ok) {
      if (!ok) throw new Error('closet needs access to ' + src.site + ': allow it on the import page');
      state.phase = 'opening ' + src.site;
      report();
      return openTab(name, opts.active);
    }).then(function (t) {
      tab = t;
      return inject(tab.id);
    }).then(function () {
      return name === 'x' ? runX() : runInstagram();
    }).then(function () {
      mem.last = nowIso();
      return remember(name, mem);
    }).then(function () {
      if (sincePush || state.saved) return pushNow(opts, state, report);
    }).then(function () {
      state.phase = opts.stopped() ? 'stopped' : 'done';
      report();
      return state;
    }, function (err) {
      state.phase = 'failed';
      state.note = (err && err.message) || String(err);
      report();
      /* Whatever was saved before the failure still goes up. */
      return (mem ? remember(name, mem) : Promise.resolve()).then(function () {
        if (state.saved || sincePush) return pushNow(opts, state, report);
      }).then(function () { throw err; });
    }).then(function (st) {
      return cleanup().then(function () { return st; });
    }, function (err) {
      return cleanup().then(function () { throw err; });
    });

    /* Done before the run settles, so the next source can start. */
    function cleanup() {
      if (tab && tab.opened && !opts.keepTab) Promise.resolve(ext.tabs.remove(tab.id)).catch(function () {});
      return unlock(owner).catch(function () {});
    }
  }

  /* What the import page shows for each source. */
  function summary() {
    return Promise.all([settings(), memory('x'), memory('instagram'), hasAccess('x'), hasAccess('instagram')])
      .then(function (r) {
        return {
          settings: r[0],
          x: { count: r[1].count, last: r[1].last, access: r[3] },
          instagram: { count: r[2].count, last: r[2].last, access: r[4] }
        };
      });
  }

  global.ClosetSocial = {
    SOURCES: SOURCES,
    run: run,
    settings: settings,
    saveSettings: saveSettings,
    hasAccess: hasAccess,
    askAccess: askAccess,
    summary: summary
  };
})(typeof self !== 'undefined' ? self : this);
