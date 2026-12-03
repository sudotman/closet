/* ------------------------------------------------------------------
   closet extension - social-page.js
   Injected into an x.com or instagram.com tab you are logged in to,
   by social.js. It reads what you saved there and hands back plain
   records; it saves nothing itself and talks to no other site.

     x          scrolls x.com/i/bookmarks and reads the tweets as the
                page draws them. social.js fills in the full text and
                the video files from X's public embed data.
     instagram  asks instagram.com's own web API (the one its pages
                use, with your session) for your saved posts, a page at
                a time. Each post lists the collections it is in; their
                names come from the collection pages' addresses.

   Both are what the sites' own pages do, at a person's pace. Neither
   is a published API, so when a site changes, this is the file to
   fix. Runs in the page's isolated world; keeps its state on
   `self.__closetSocial` between calls.
   ------------------------------------------------------------------ */
(function () {
  'use strict';
  if (self.__closetSocial) return;

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* ---------------- x ---------------- */

  function xTweet(article) {
    /* The tweet's own permalink is the one wrapping its time; a
       quoted tweet inside it has no link of its own around a time. */
    var time = article.querySelector('a[href*="/status/"] time');
    if (!time) return null;
    var m = (time.closest('a').getAttribute('href') || '').match(/^\/([^/]+)\/status\/(\d+)/);
    if (!m) return null;
    var textEl = article.querySelector('[data-testid="tweetText"]');
    var nameEl = article.querySelector('[data-testid="User-Name"] a span');
    var photos = Array.prototype.map.call(
      article.querySelectorAll('[data-testid="tweetPhoto"] img'),
      function (img) { return img.src; }
    ).filter(function (src) { return /pbs\.twimg\.com\/media\//.test(src); });
    return {
      id: m[2],
      handle: m[1],
      name: nameEl ? nameEl.textContent : '',
      text: textEl ? textEl.innerText : '',
      at: time.getAttribute('datetime') || '',
      photos: photos,
      video: !!article.querySelector('[data-testid="videoPlayer"], video')
    };
  }

  var xState = { seen: new Set(), idle: 0 };

  function xStart() {
    xState = { seen: new Set(), idle: 0 };
    window.scrollTo(0, 0);
    return sleep(1500);
  }

  /* One step: what is on screen and not handed back yet, then a
     scroll. `done` after several steps that found nothing new. */
  function xNext() {
    /* x.com/i/bookmarks now redirects to the Bookmarks tab of
       /i/history. Never the Likes tab next to it. */
    if (!/^\/i\/(bookmarks|history)\/?$/.test(location.pathname)) {
      return Promise.reject(new Error('open x.com/i/bookmarks in this tab'));
    }
    var wait = 0;
    function ready() {
      if (document.querySelector('article[data-testid="tweet"]') || wait > 30) return Promise.resolve();
      wait++;
      return sleep(500).then(ready);
    }
    return ready().then(function () {
      if (!document.querySelector('article[data-testid="tweet"]') && /\/login|\/i\/flow/.test(location.href)) {
        throw new Error('log in to x in this tab first');
      }
      var fresh = [];
      document.querySelectorAll('article[data-testid="tweet"]').forEach(function (a) {
        var t = xTweet(a);
        if (t && !xState.seen.has(t.id)) { xState.seen.add(t.id); fresh.push(t); }
      });
      xState.idle = fresh.length ? 0 : xState.idle + 1;
      window.scrollBy(0, Math.round(window.innerHeight * 0.85));
      return sleep(1600).then(function () {
        return { items: fresh, done: xState.idle >= 8 };
      });
    });
  }

  /* ---------------- instagram ---------------- */

  /* The web app's own id, sent by every request instagram.com makes. */
  var IG_APP = '936619743392459';

  function igGet(path) {
    return fetch(path, {
      credentials: 'include',
      headers: { 'X-IG-App-ID': IG_APP, 'X-Requested-With': 'XMLHttpRequest' }
    }).then(function (res) {
      var where = ' (' + path.split('?')[0] + ')';
      if (res.status === 401 || res.status === 403) throw new Error('log in to instagram in this tab first' + where);
      if (res.status === 429) throw new Error('instagram asked to slow down; try again in a while' + where);
      if (!res.ok) throw new Error('instagram answered ' + res.status + where);
      return res.json();
    }).then(function (j) {
      if (j && j.status === 'fail') throw new Error(j.message || 'instagram refused');
      return j;
    });
  }

  function bestImage(media) {
    var c = (media.image_versions2 && media.image_versions2.candidates) || [];
    /* The largest no wider than 1440: what the app shows full screen. */
    var pick = c.filter(function (x) { return x.width <= 1440; })
      .sort(function (a, b) { return b.width - a.width; })[0] || c[0];
    return pick ? { url: pick.url, w: pick.width, h: pick.height } : null;
  }

  function bestVideo(media) {
    var v = media.video_versions || [];
    if (!v.length) return null;
    /* Near 720 wide: sharp enough to watch, a fraction of the 1080. */
    var sorted = v.slice().sort(function (a, b) {
      return Math.abs((a.width || 720) - 720) - Math.abs((b.width || 720) - 720);
    });
    var pick = sorted[0];
    /* Instagram lists the same size at falling bitrates; the rest are
       fallbacks for a video too big to upload (social.js). */
    var urls = [];
    sorted.forEach(function (x) { if (x.url && urls.indexOf(x.url) === -1) urls.push(x.url); });
    return { url: pick.url, alts: urls.slice(1), w: pick.width, h: pick.height };
  }

  function igMediaItem(media) {
    var img = bestImage(media);
    var vid = media.media_type === 2 ? bestVideo(media) : null;
    if (!img && !vid) return null;
    return {
      kind: vid ? 'video' : 'image',
      url: vid ? vid.url : img.url,
      alts: vid ? vid.alts : [],
      poster: vid && img ? img.url : '',
      w: (vid || img).w || (img && img.w) || 0,
      h: (vid || img).h || (img && img.h) || 0
    };
  }

  function igPost(media) {
    if (!media || !media.code) return null;
    var parts = media.media_type === 8 ? (media.carousel_media || []) : [media];
    var user = media.user || media.owner || {};
    return {
      /* The string id: `pk` is a number too long for JavaScript and
         comes out rounded, so two posts could share it. */
      id: String(media.id || media.pk_id || media.strong_id__ || media.pk || '').split('_')[0],
      code: media.code,
      handle: user.username || '',
      name: user.full_name || '',
      text: (media.caption && media.caption.text) || '',
      at: media.taken_at ? new Date(media.taken_at * 1000).toISOString() : '',
      reel: media.product_type === 'clips',
      collections: (media.saved_collection_ids || []).map(String),
      media: parts.map(igMediaItem).filter(Boolean)
    };
  }

  function igPage(path, maxId) {
    var sep = path.indexOf('?') >= 0 ? '&' : '?';
    return igGet(path + (maxId ? sep + 'max_id=' + encodeURIComponent(maxId) : '')).then(function (j) {
      return {
        items: (j.items || []).map(function (it) { return igPost(it.media || it); }).filter(Boolean),
        next: j.more_available && j.next_max_id ? String(j.next_max_id) : ''
      };
    });
  }

  function igSaved(maxId) { return igPage('/api/v1/feed/saved/posts/', maxId); }

  /* Your username, from the profile link every instagram.com page
     shows. */
  function igUser() {
    var links = document.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      var label = (a.textContent || '') + ' ' + (a.getAttribute('aria-label') || '');
      var m = (a.getAttribute('href') || '').match(/^\/([\w.]+)\/$/);
      if (m && /profile/i.test(label)) return m[1];
    }
    return '';
  }

  /* A collection's name. instagram.com has no list of them for the
     web any more, but a collection's page redirects to an address
     with its name in it: /<you>/saved/<name>/<id>/. */
  function igCollectionName(id) {
    var user = igUser();
    if (!user) return Promise.resolve('');
    return fetch('/' + user + '/saved/x/' + encodeURIComponent(id) + '/', { credentials: 'include' })
      .then(function (res) {
        var m = String(res.url || '').match(/\/saved\/([^/]+)\/\d+\/?$/);
        return m && m[1] !== 'x' ? decodeURIComponent(m[1]) : '';
      }).catch(function () { return ''; });
  }

  self.__closetSocial = {
    /* Waits happen here, in the tab you are looking at: the import
       page sits in a background tab, where the browser slows timers
       to one a minute after a while. */
    util: { wait: function (ms) { return sleep(ms).then(function () { return true; }); } },
    x: { start: xStart, next: xNext },
    instagram: { saved: igSaved, collectionName: igCollectionName }
  };
})();
