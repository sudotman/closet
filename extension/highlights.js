/* ------------------------------------------------------------------
   closet extension - highlights.js
   On a page you saved: your highlights marked where they stand, and
   a small "highlight" button when you select more text.

   Runs on every site, so it is off until you turn it on in the
   options (an optional permission; background.js registers it).
   It asks the background, once per page, whether you saved this
   page; the answer comes from the extension's own copy of the
   archive and nothing is sent anywhere. On a page you did not save
   it does nothing more.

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

  /* Ranges for one highlight: each of its paragraphs, where found. */
  function rangesFor(ix, text) {
    var out = [];
    String(text).split(/\n+/).map(squash).filter(function (t) { return t.length > 2; }).forEach(function (want) {
      var at = ix.text.indexOf(want);
      if (at < 0) return;
      var last = at + want.length - 1;
      try {
        var r = document.createRange();
        r.setStart(ix.nodes[at], ix.offsets[at]);
        r.setEnd(ix.nodes[last], ix.offsets[last] + 1);
        out.push(r);
      } catch (e) { /* the page changed under us */ }
    });
    return out;
  }

  function paint() {
    if (!canMark || !document.body) return;
    if (!state.quotes.length) { CSS.highlights.delete(NAME); return; }
    var ix = textIndex();
    var ranges = [];
    state.quotes.forEach(function (q) { ranges = ranges.concat(rangesFor(ix, q)); });
    var hl = new Highlight();
    ranges.forEach(function (r) { hl.add(r); });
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
      state.quotes.push(got.text);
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

  function watchSelection() {
    document.addEventListener('mouseup', function () {
      setTimeout(function () {
        var got = selectedText();
        if (got) show(got.rect); else if (btn && !btn.disabled) hide();
      }, 0);
    });
    document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') hide(); });
    window.addEventListener('scroll', function () { if (btn && !btn.disabled) hide(); }, { passive: true });
  }

  /* ---------------- start ---------------- */

  send({ type: 'page-highlights', url: location.href }).then(function (r) {
    if (!r.saved && !(r.quotes || []).length) return;
    state.saved = r.saved;
    state.quotes = r.quotes || [];
    paint();
    /* Pages that build their text late: look once more. */
    if (state.quotes.length) setTimeout(paint, 2500);
    watchSelection();
  }).catch(function () { /* not set up, or reloaded: stay quiet */ });
})();
