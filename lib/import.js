/* ------------------------------------------------------------------
   closet · lib/import.js
   Bringing a library from somewhere else. Every file is read in the
   browser; nothing is uploaded anywhere but your own repos.

     pocket     Pocket's export: the CSV (title,url,time_added,tags,
                status) or the older ril_export.html
     raindrop   Raindrop's CSV (title,note,excerpt,url,tags,created…)
     bookmarks  any browser's bookmark file (Netscape HTML)
     readwise   Readwise's CSV of highlights, as quotes
     mymind     mymind's export (cards.csv)
     csv        anything else with a url, title or text column

   Each item becomes an entry through lib/capture.js, keeping the
   date it was first saved. Things already in the closet (the same
   page, the same passage) are skipped. A note someone wrote on an
   item there becomes your note on it here (notes/on/<id>.md, lib/
   notes.js) when there is a vault to keep it.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  function Capture() { return global.ClosetCapture; }
  function Schema() { return global.ClosetSchema; }

  /* ---------------- csv ---------------- */

  /* RFC 4180: quoted fields, doubled quotes, newlines inside quotes. */
  function parseCsv(text) {
    var rows = [];
    var row = [];
    var field = '';
    var q = false;
    var s = String(text || '').replace(/^﻿/, '');
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (q) {
        if (c === '"') {
          if (s[i + 1] === '"') { field += '"'; i++; } else q = false;
        } else field += c;
        continue;
      }
      if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && s[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    if (!rows.length) return [];
    var head = rows[0].map(function (h) { return h.trim().toLowerCase(); });
    return rows.slice(1).map(function (r) {
      var o = {};
      head.forEach(function (h, j) { o[h] = (r[j] || '').trim(); });
      return o;
    });
  }

  function pick(o, names) {
    for (var i = 0; i < names.length; i++) {
      if (o[names[i]] != null && String(o[names[i]]).trim()) return String(o[names[i]]).trim();
    }
    return '';
  }

  /* Seconds, milliseconds or a date string → ISO, or ''. */
  function when(v) {
    if (!v) return '';
    var n = Number(v);
    var t = !isNaN(n) && /^\d+(\.\d+)?$/.test(String(v).trim())
      ? (n > 1e12 ? n : n * 1000)
      : Date.parse(v);
    if (isNaN(t) || t < 0) return '';
    return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  function tagList(v) {
    if (!v) return [];
    return String(v).split(/[,|;]/).map(function (t) {
      return t.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-');
    }).filter(Boolean);
  }

  /* ---------------- html ---------------- */

  /* Netscape bookmark files (every browser, Pocket's old export):
     <A HREF ADD_DATE TAGS|time_added tags>title</A>, folders in <H3>.
     Folders become tags: they were somebody's filing. */
  function parseBookmarks(text) {
    var doc = new DOMParser().parseFromString(String(text || ''), 'text/html');
    var out = [];
    function walk(node, folders) {
      var kids = node.children;
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        var tag = k.tagName;
        if (tag === 'DT') {
          var h3 = k.querySelector(':scope > h3');
          var dl = k.querySelector(':scope > dl');
          var a = k.querySelector(':scope > a');
          if (h3 && dl) { walk(dl, folders.concat(h3.textContent.trim())); continue; }
          if (a) push(a, folders);
          if (dl) walk(dl, folders);
        } else if (tag === 'DL' || tag === 'UL' || tag === 'OL' || tag === 'P' || tag === 'BODY') {
          walk(k, folders);
        } else if (tag === 'LI') {
          var a2 = k.querySelector('a');
          if (a2) push(a2, folders);
        } else if (tag === 'H1' && /unread|read archive/i.test(k.textContent)) {
          /* Pocket's sections */
        } else if (tag === 'A') {
          push(k, folders);
        }
      }
    }
    function push(a, folders) {
      var url = a.getAttribute('href') || '';
      if (!/^https?:/i.test(url)) return;
      var tags = tagList(a.getAttribute('tags'));
      folders.forEach(function (f) {
        var t = f.toLowerCase().replace(/\s+/g, '-');
        if (t && !/^(bookmarks?( bar| menu| toolbar)?|other bookmarks|mobile bookmarks|favorites|favourites)$/i.test(f) && tags.indexOf(t) === -1) tags.push(t);
      });
      out.push({
        kind: 'link',
        url: url,
        title: a.textContent.trim(),
        tags: tags,
        created: when(a.getAttribute('add_date') || a.getAttribute('time_added'))
      });
    }
    walk(doc.body, []);
    return out;
  }

  /* ---------------- formats ---------------- */

  function detect(name, text) {
    var n = String(name || '').toLowerCase();
    var head = String(text || '').slice(0, 600).toLowerCase();
    if (/<!doctype netscape-bookmark|<dl>|<dt>|ril_export|time_added=/.test(head) || /\.html?$/.test(n)) return 'bookmarks';
    if (!/\.csv$/.test(n) && head.indexOf(',') === -1) return null;
    var first = head.split(/\r?\n/)[0];
    if (/highlight/.test(first) && /book title/.test(first)) return 'readwise';
    if (/time_added/.test(first)) return 'pocket';
    if (/excerpt/.test(first) && /folder/.test(first)) return 'raindrop';
    if (/cards/.test(n) || /mymind/.test(n)) return 'mymind';
    return 'csv';
  }

  var LABEL = {
    bookmarks: 'bookmarks', pocket: 'Pocket', raindrop: 'Raindrop', readwise: 'Readwise',
    mymind: 'mymind', csv: 'a CSV file'
  };

  /* Items: { kind: link|quote|note, url, title, text, note, tags, created } */
  function parse(format, text) {
    if (format === 'bookmarks') return parseBookmarks(text);
    var rows = parseCsv(text);
    if (format === 'readwise') {
      return rows.map(function (r) {
        var t = pick(r, ['highlight']);
        if (!t) return null;
        return {
          kind: 'quote',
          text: t,
          title: pick(r, ['book title', 'title']),
          author: pick(r, ['book author', 'author']),
          url: pick(r, ['url', 'source url']),
          note: pick(r, ['note']),
          tags: tagList(pick(r, ['tags'])).concat(tagList(pick(r, ['document tags']))),
          created: when(pick(r, ['highlighted at', 'created']))
        };
      }).filter(Boolean);
    }
    return rows.map(function (r) {
      var url = pick(r, ['url', 'link', 'href', 'source', 'source url', 'original url']);
      var body = pick(r, ['content', 'text', 'body', 'description', 'excerpt', 'highlights']);
      var kind = pick(r, ['type', 'kind']).toLowerCase();
      var item = {
        kind: url ? (/quote|highlight/.test(kind) && body ? 'quote' : 'link') : 'note',
        url: url,
        title: pick(r, ['title', 'name']),
        text: body,
        note: pick(r, ['note', 'notes', 'comment']),
        tags: tagList(pick(r, ['tags', 'tag', 'labels'])),
        created: when(pick(r, ['created', 'created_at', 'time_added', 'date', 'added', 'saved', 'timestamp']))
      };
      if (format === 'raindrop') {
        var folder = pick(r, ['folder']);
        if (folder && !/^unsorted$/i.test(folder)) item.tags.push(folder.toLowerCase().replace(/\s+/g, '-'));
        /* An excerpt is the page's own blurb, not something kept. */
        if (item.kind === 'link') item.summary = item.text;
      }
      if (format === 'pocket' && item.kind === 'link') item.text = '';
      if (!item.url && !item.text && !item.title) return null;
      return item;
    }).filter(Boolean);
  }

  /* ---------------- into entries ---------------- */

  /* Entries for `items`, minus what `existing` already has. Returns
     { entries, notes: [{ id, text }], skipped }. */
  function plan(items, existing, format) {
    var C = Capture();
    var S = Schema();
    var pages = new Set();
    var passages = new Set();
    (existing || []).forEach(function (e) {
      if (e.__deleted) return;
      if (S.layoutOf(e) === 'quote') passages.add(String(e.text || '').trim().toLowerCase());
      else if (e.url) pages.add(S.pageKey(e.url));
    });
    var out = { entries: [], notes: [], skipped: 0 };
    var source = 'import:' + format;
    items.forEach(function (it) {
      var entry = null;
      if (it.kind === 'quote') {
        var key = String(it.text || '').trim().toLowerCase();
        if (!key || passages.has(key)) { out.skipped++; return; }
        passages.add(key);
        entry = C.fromSelection({ text: it.text, url: it.url, title: it.title }, { source: source });
        if (it.author) {
          entry.linkText = it.title ? it.title + ' · ' + it.author : it.author;
          entry.derived.author = it.author;
        }
      } else if (it.kind === 'link') {
        var k = S.pageKey(it.url);
        if (!k || pages.has(k)) { out.skipped++; return; }
        pages.add(k);
        entry = C.fromUrl(it.url, { source: source, title: it.title || undefined, text: it.summary || undefined });
      } else {
        var body = [it.title && it.text && it.text.indexOf(it.title) !== 0 ? it.title : '', it.text || it.title].filter(Boolean).join('\n\n');
        entry = C.fromText(body, { source: source, title: it.title || undefined });
      }
      if (!entry) { out.skipped++; return; }
      if (it.tags && it.tags.length) entry.tags = C.normaliseTags(it.tags);
      if (it.created) entry.created = entry.updated = it.created;
      out.entries.push(entry);
      if (it.note) out.notes.push({ id: entry.id, text: it.note });
    });
    return out;
  }

  function read(file) {
    return file.text().then(function (text) {
      var format = detect(file.name, text);
      if (!format) throw new Error('closet cannot read ' + (file.name || 'that file') + ': try a CSV or a bookmark file');
      var items = parse(format, text);
      return { format: format, label: LABEL[format], items: items };
    });
  }

  global.ClosetImport = {
    parseCsv: parseCsv,
    parseBookmarks: parseBookmarks,
    detect: detect,
    parse: parse,
    plan: plan,
    read: read,
    LABEL: LABEL
  };
})(typeof window !== 'undefined' ? window : this);
