/* ------------------------------------------------------------------
   closet extension - highlights.js
   On a page you saved: your highlights marked where they stand, and
   a small "highlight" button when you select more text.

   Runs on every site, so it is off until you turn it on in the
   options (an optional permission; background.js registers it).
   It asks the background whether you saved this page; the answer
   comes from the extension's own copy of the archive and nothing is
   sent anywhere. It asks again when the address changes without a
   reload (a single-page site: history, the Navigation API, or the
   background's word that the tab moved). On a page you did not save
   it does nothing more until then. On one you did, a large change
   to the page's content marks it again, debounced. Every paint
   starts over, so a passage is never marked twice.

   Marks use the CSS Custom Highlight API: no element is added to or
   changed in the page. The button lives in a shadow root of its own
   and only while text is selected. Where the API is missing (older
   browsers), the button still works and nothing is marked.
   ------------------------------------------------------------------ */
(function () {
  'use strict';

  if (window.__closetHighlights || window.top !== window) return;
  window.__closetHighlights = true;

  var ext = self.browser || self.chrome;
  var canMark = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function';
  var NAME = 'closet';
  var state = { saved: false, quotes: [] };
  var host = null;
  var btn = null;

  function send(msg) {
    try {
      return Promise.resolve(ext.runtime.sendMessage(msg)).then(function (res) {
        if (!res || !res.ok) throw new Error((res && res.error) || 'no answer from closet');
        return res;
      });
    } catch (e) { return Promise.reject(e); }   /* the extension was reloaded */
  }

  /* ---------------- finding a passage ----------------
     The page's text, whitespace squashed and lowercased, with where
     each character came from, so a match maps back to a Range. */

  function textIndex() {
    var skip = /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|TEMPLATE)$/;
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        return n.parentNode && skip.test(n.parentNode.nodeName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      }
    });
    var flat = [];
    var nodes = [];
    var offsets = [];
    var space = true;
    var n;
    while ((n = walker.nextNode())) {
      var v = n.nodeValue;
      for (var k = 0; k < v.length; k++) {
        var ch = /\s/.test(v[k]) ? ' ' : v[k].toLowerCase();
        if (ch === ' ' && space) continue;
        flat.push(ch);
        nodes.push(n);
        offsets.push(k);
        space = ch === ' ';
      }
      /* Blocks often meet with no whitespace between them. */
      if (!space) { flat.push(' '); nodes.push(n); offsets.push(v.length); space = true; }
    }
    return { text: flat.join(''), nodes: nodes, offsets: offsets };
  }

  function squash(s) { return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(); }

  /* Spans of the flat text for one highlight: each of its
     paragraphs, where found. */
  function spansFor(ix, text) {
    var out = [];
    String(text).split(/\n+/).map(squash).filter(function (t) { return t.length > 2; }).forEach(function (want) {
      var at = ix.text.indexOf(want);
      if (at >= 0) out.push({ at: at, last: at + want.length - 1 });
    });
    return out;
  }

  /* Every highlight's spans, overlaps dropped (a quote saved twice,
     or one inside another), as Ranges. */
  function paint() {
    if (!canMark || !document.body) return;
    if (!state.quotes.length) { CSS.highlights.delete(NAME); return; }
    var ix = textIndex();
    var spans = [];
    state.quotes.forEach(function (q) {
      spansFor(ix, q).forEach(function (s) {
        var taken = spans.some(function (o) { return s.at <= o.last && o.at <= s.last; });
        if (!taken) spans.push(s);
      });
    });
    var hl = new Highlight();
    spans.forEach(function (s) {
      try {
        var r = document.createRange();
        r.setStart(ix.nodes[s.at], ix.offsets[s.at]);
        r.setEnd(ix.nodes[s.last], ix.offsets[s.last] + 1);
        hl.add(r);
      } catch (e) { /* the page changed under us */ }
    });
    CSS.highlights.set(NAME, hl);
  }

  /* ---------------- adding one ---------------- */

  function selectedText() {
    var sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    var a = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentNode);
    if (a && a.closest && a.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) return null;
    var text = String(sel).trim();
    return text.length > 2 ? { text: text, rect: sel.getRangeAt(0).getBoundingClientRect() } : null;
  }

  function button() {
    if (btn) return btn;
    host = document.createElement('closet-highlight');
    var root = host.attachShadow({ mode: 'closed' });
    var style = document.createElement('style');
    style.textContent =
      'button{all:initial;position:fixed;z-index:2147483647;padding:5px 10px;border-radius:999px;' +
      'font:500 12px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#0b0b0d;' +
      'background:#b9ff66;box-shadow:0 2px 10px rgba(0,0,0,.25);cursor:pointer;user-select:none}' +
      'button[disabled]{opacity:.7;cursor:default}';
    btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'highlight';
    btn.hidden = true;
    /* Keep the selection: a click would otherwise clear it first. */
    btn.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    btn.addEventListener('click', add);
    root.appendChild(style);
    root.appendChild(btn);
    document.documentElement.appendChild(host);
    return btn;
  }

  function hide() {
    if (!btn) return;
    btn.hidden = true;
    btn.style.display = 'none';
  }

  function show(rect) {
    var b = button();
    b.disabled = false;
    b.textContent = 'highlight';
    b.hidden = false;
    b.style.display = '';
    var top = rect.top - 34;
    b.style.top = Math.max(6, top < 6 ? rect.bottom + 8 : top) + 'px';
    b.style.left = Math.max(6, Math.min(window.innerWidth - 90, rect.left + rect.width / 2 - 36)) + 'px';
  }

  function add() {
    var got = selectedText();
    if (!got) { hide(); return; }
    btn.disabled = true;
    btn.textContent = 'saving…';
    send({ type: 'highlight-add', text: got.text, url: location.href, title: document.title }).then(function () {
      state.saved = true;
      if (state.quotes.indexOf(got.text) < 0) state.quotes.push(got.text);
      observe();
      paint();
      btn.textContent = 'saved';
      var sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      setTimeout(hide, 900);
    }).catch(function () {
      btn.textContent = 'not saved';
      setTimeout(hide, 1600);
    });
  }

  /* Only on a page you saved, or one with highlights. */
  function active() { return state.saved || state.quotes.length > 0; }

  var selecting = false;
  function watchSelection() {
    if (selecting) return;
    selecting = true;
    document.addEventListener('mouseup', function () {
      setTimeout(function () {
        var got = active() && selectedText();
        if (got) show(got.rect); else if (btn && !btn.disabled) hide();
      }, 0);
    });
    document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') hide(); });
    window.addEventListener('scroll', function () { if (btn && !btn.disabled) hide(); }, { passive: true });
  }

  /* ---------------- the page changing under us ---------------- */

  var REPAINT_WAIT = 700;     /* quiet time after a change before marking again */
  var REPAINT_MAX = 3000;     /* a page that never stops changing still gets marked */
  var LARGE = 300;            /* characters of new text that count as new content */
  var observer = null;
  var added = 0;
  var timer = null;
  var since = 0;

  function repaintSoon() {
    var now = Date.now();
    if (!timer) since = now;
    clearTimeout(timer);
    timer = setTimeout(function () {
      timer = null;
      added = 0;
      paint();
    }, now - since > REPAINT_MAX ? 0 : REPAINT_WAIT);
  }

  function changed(records) {
    if (here() !== asked) { check(); return; }
    for (var i = 0; i < records.length && added < LARGE; i++) {
      var nodes = records[i].addedNodes;
      for (var k = 0; k < nodes.length && added < LARGE; k++) {
        var n = nodes[k];
        if (n === host) continue;
        added += n.nodeType === 3 ? n.nodeValue.length : n.nodeType === 1 ? (n.textContent || '').length : 0;
      }
    }
    if (added >= LARGE) repaintSoon();
  }

  /* Watch the content only where there is something to mark. */
  function observe() {
    if (observer || !canMark || typeof MutationObserver !== 'function' || !document.body) return;
    observer = new MutationObserver(changed);
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function unobserve() {
    if (observer) observer.disconnect();
    observer = null;
    clearTimeout(timer);
    timer = null;
    added = 0;
  }

  /* ---------------- asking ---------------- */

  function here() { return location.href.split('#')[0]; }

  var asked = '';   /* the address (without its #) the answer is for */
  var asking = 0;

  function check() {
    var url = here();
    if (url === asked) return;
    asked = url;
    var mine = ++asking;
    send({ type: 'page-highlights', url: location.href }).then(function (r) {
      if (mine !== asking) return;   /* moved on since */
      state.saved = !!r.saved;
      state.quotes = (r.quotes || []).filter(function (q, i, all) { return all.indexOf(q) === i; });
      if (!active()) {
        unobserve();
        hide();
        if (canMark) CSS.highlights.delete(NAME);
        return;
      }
      paint();
      observe();
      watchSelection();
      /* Pages that build their text late: look once more. */
      if (state.quotes.length) setTimeout(function () { if (mine === asking) paint(); }, 2500);
    }).catch(function () {
      if (mine === asking) asked = '';   /* not set up, or reloaded: stay quiet, try on the next move */
    });
  }

  /* A move settles a moment after the address changes. */
  var moveTimer = null;
  function moved() {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(check, 150);
  }

  /* ---------------- start ---------------- */

  window.addEventListener('popstate', moved);
  window.addEventListener('hashchange', moved);
  if (window.navigation && typeof window.navigation.addEventListener === 'function') {
    window.navigation.addEventListener('navigatesuccess', moved);
  }
  try {
    ext.runtime.onMessage.addListener(function (msg) {
      if (msg && msg.type === 'closet-moved') moved();
    });
  } catch (e) { /* the extension was reloaded */ }

  check();
})();
