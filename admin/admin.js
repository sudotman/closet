/* ------------------------------------------------------------------
   closet · admin/admin.js
   Settings and the publish review. Editing an entry, or many, happens
   on the canvas (panels.js, script.js); this page is for the system:
   which repositories closet writes to, signing in and out, what the
   next sync will put on the public site (field by field), the lists
   that are public, and a copy of the archive to take away.

   It reads the same local copy (lib/store.js) and config
   (lib/vault.js) as the canvas and the capture page, so a sign-in
   here is a sign-in everywhere.
   ------------------------------------------------------------------ */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var Schema = window.ClosetSchema;
  var Store = window.ClosetStore;
  var Vault = window.ClosetVault;
  var Card = window.ClosetCard;

  /* Fields that change on every save and say nothing about content. */
  var QUIET = { updated: 1, savedAt: 1 };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  var toastTimer = null;
  function toast(msg, kind, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (kind ? ' is-' + kind : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 3200);
  }

  function ago(iso) {
    var t = Date.parse(iso || '');
    if (isNaN(t)) return '';
    var s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' days ago';
  }

  /* ---------------- where it lives ---------------- */

  function fillConfig() {
    var cfg = Vault.config();
    $('cfgSite').value = cfg.site || '';
    $('cfgVault').value = cfg.vault || '';
    $('cfgBranch').value = cfg.branch || 'main';
    var where = Vault.signedIn()
      ? (cfg.vault ? cfg.vault + ' + ' + cfg.site : cfg.site) + ' · ' + (cfg.branch || 'main')
      : 'not signed in';
    $('where').textContent = where;
    var slug = cfg.vault || cfg.site;
    var link = $('actionsLink');
    link.innerHTML = '';
    if (slug) {
      var a = el('a', null, 'open ' + slug + ' → settings → secrets and variables → actions');
      a.href = 'https://github.com/' + slug + '/settings/variables/actions';
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      link.appendChild(a);
    }
  }

  function paintState() {
    return Vault.status().then(function (s) {
      var bits = [];
      bits.push(s.signedIn ? 'signed in' : 'signed out');
      bits.push(s.total.toLocaleString() + ' in this browser');
      if (s.dirty) bits.push(s.dirty + ' to sync');
      if (s.pushedAt) bits.push('pushed ' + ago(s.pushedAt));
      if (s.pulledAt) bits.push('pulled ' + ago(s.pulledAt));
      if (s.localOnly) bits.push(s.localOnly + ' private with no vault to hold them');
      $('state').textContent = bits.join(' · ');
      $('syncBtn').disabled = !s.signedIn;
      $('forgetBtn').disabled = !s.signedIn;
    });
  }

  function connect() {
    var slug = /^[\w.-]+\/[\w.-]+$/;
    var site = $('cfgSite').value.trim();
    var vault = $('cfgVault').value.trim();
    if (!slug.test(site) || (vault && !slug.test(vault))) return toast('repositories are owner/name', 'bad');
    if (vault && vault.toLowerCase() === site.toLowerCase()) {
      return toast('the vault must be a different, private repository', 'bad', 5000);
    }
    Vault.setConfig({ site: site, vault: vault, branch: $('cfgBranch').value.trim() || 'main' });
    var token = $('cfgToken').value.trim();
    if (token) {
      Vault.setToken(token, $('cfgRemember').checked);
      $('cfgToken').value = '';
    }
    if (!Vault.signedIn()) { fillConfig(); return toast('a token is needed to connect', 'bad'); }
    $('connectBtn').disabled = true;
    Store.persist(true).catch(function () {});
    Vault.clientFor(site).verify().then(function (info) {
      if (!info.canPush) throw new Error('the token cannot write to ' + site);
      return Vault.checkVault(true);
    }).then(function () {
      return Vault.sync();
    }).then(function () {
      toast(vault ? 'connected · vault and site' : 'connected · site only', 'ok');
    }).catch(function (err) {
      toast(err.message || 'could not connect', 'bad', 6000);
    }).then(function () {
      $('connectBtn').disabled = false;
      refreshAll();
    });
  }

  function syncNow() {
    $('syncBtn').disabled = true;
    Vault.sync().then(function (res) {
      toast('pulled ' + ((res.pulled && res.pulled.updated) || 0) + ' · pushed ' + ((res.pushed && res.pushed.pushed) || 0), 'ok');
    }).catch(function (err) {
      toast(err.message || 'sync failed', 'bad', 5000);
    }).then(refreshAll);
  }

  /* ---------------- what goes public ----------------
     Every change waiting in this browser, set against the site as it
     is now: what appears, what changes (field by field), what leaves. */

  function shown(entry) {
    var c = Schema.compact(entry);
    Object.keys(QUIET).forEach(function (k) { delete c[k]; });
    return c;
  }

  function fieldDiff(before, after) {
    var keys = Array.from(new Set(Object.keys(before).concat(Object.keys(after))));
    return keys.filter(function (k) {
      return JSON.stringify(before[k]) !== JSON.stringify(after[k]);
    }).map(function (k) { return { key: k, before: before[k], after: after[k] }; });
  }

  function brief(v) {
    if (v === undefined) return '—';
    var s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length > 160 ? s.slice(0, 160) + '…' : s;
  }

  function changeCard(kind, entry, fields) {
    var box = el('article', 'chg chg--' + kind);
    var head = el('header', 'chg__head');
    head.appendChild(el('span', 'chg__kind', kind));
    var a = el('a', 'chg__title', Card.entryTitle(entry));
    a.href = '../#' + encodeURIComponent(entry.id);
    head.appendChild(a);
    head.appendChild(el('span', 'chg__id', entry.id));
    box.appendChild(head);
    if (fields && fields.length) {
      var dl = el('dl', 'chg__fields');
      fields.forEach(function (f) {
        var row = el('div');
        row.appendChild(el('dt', null, f.key));
        var dd = el('dd');
        dd.appendChild(el('del', null, brief(f.before)));
        dd.appendChild(el('ins', null, brief(f.after)));
        row.appendChild(dd);
        dl.appendChild(row);
      });
      box.appendChild(dl);
    }
    return box;
  }

  function paintReview() {
    var host = $('review');
    var tally = $('tally');
    if (!Vault.signedIn()) {
      tally.textContent = '';
      host.innerHTML = '';
      host.appendChild(el('p', 'empty', 'sign in to see what is waiting.'));
      return Promise.resolve();
    }
    host.innerHTML = '';
    host.appendChild(el('p', 'empty', 'reading the site…'));
    return Promise.all([Store.entries.dirty(), Vault.readRepo(Vault.config().site)]).then(function (r) {
      var onSite = new Map(r[1].map(function (row) { return [row.id, row]; }));
      var appear = [], change = [], leave = [];
      r[0].forEach(function (e) {
        var there = onSite.get(e.id);
        if (e.__deleted) { if (there) leave.push({ e: there, why: 'deleted' }); return; }
        if (!Schema.isPublic(e)) { if (there) leave.push({ e: e, why: 'made private' }); return; }
        if (!there) { appear.push(e); return; }
        var fields = fieldDiff(shown(there), shown(e));
        if (fields.length) change.push({ e: e, fields: fields });
      });
      tally.textContent = [
        appear.length + ' to appear', change.length + ' to change', leave.length + ' to leave'
      ].join(' · ');
      host.innerHTML = '';
      if (!appear.length && !change.length && !leave.length) {
        host.appendChild(el('p', 'empty', 'nothing waiting: the site is as this browser has it.'));
        return;
      }
      appear.forEach(function (e) { host.appendChild(changeCard('appears', e, fieldDiff({}, shown(e)).filter(function (f) { return f.key !== 'derived'; }))); });
      change.forEach(function (c) { host.appendChild(changeCard('changes', c.e, c.fields)); });
      leave.forEach(function (l) { host.appendChild(changeCard('leaves', l.e, [{ key: 'why', before: undefined, after: l.why }])); });
    }).catch(function (err) {
      host.innerHTML = '';
      host.appendChild(el('p', 'empty', 'could not read the site: ' + err.message));
    });
  }

  /* ---------------- public lists ---------------- */

  function paintLists() {
    var host = $('lists');
    return Promise.all([Vault.spaces(), Store.entries.all()]).then(function (r) {
      var open = new Set(r[1].filter(function (e) { return !e.__deleted && Schema.isPublic(e); }).map(function (e) { return e.id; }));
      var lists = r[0].filter(function (s) { return Array.isArray(s.ids) && s.public; });
      host.innerHTML = '';
      if (!lists.length) { host.appendChild(el('p', 'empty', 'none.')); return; }
      lists.forEach(function (s) {
        var row = el('div', 'list-row');
        var a = el('a', 'list-row__name', s.name);
        a.href = '../?q=' + encodeURIComponent('list:"' + s.name + '"');
        row.appendChild(a);
        var shownN = s.ids.filter(function (id) { return open.has(id); }).length;
        row.appendChild(el('span', 'list-row__n', shownN + ' of ' + s.ids.length + ' on the site'));
        var off = el('button', 'btn btn--quiet', 'take off the site');
        off.type = 'button';
        off.addEventListener('click', function () {
          Vault.setSpaces(r[0].map(function (x) {
            if (x !== s) return x;
            var copy = Object.assign({}, x);
            delete copy.public;
            return copy;
          })).then(function () { toast('off the site', 'ok'); paintLists(); })
            .catch(function (err) { toast(err.message, 'bad'); });
        });
        row.appendChild(off);
        host.appendChild(row);
      });
    });
  }

  /* ---------------- out ---------------- */

  function download() {
    Store.entries.all().then(function (all) {
      var rows = all.filter(function (e) { return !e.__deleted; }).sort(Schema.byTime).map(Schema.compact);
      var blob = new Blob([JSON.stringify(rows, null, 2) + '\n'], { type: 'application/json' });
      var a = el('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'entries.json';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    });
  }

  function refreshAll() {
    fillConfig();
    return Promise.all([paintState(), paintReview(), paintLists()]).catch(function (err) {
      toast(err.message, 'bad');
    });
  }

  function init() {
    $('connectBtn').addEventListener('click', connect);
    $('syncBtn').addEventListener('click', syncNow);
    $('forgetBtn').addEventListener('click', function () {
      Vault.setToken('', false);
      toast('signed out: the vault stays in this browser');
      refreshAll();
    });
    $('downloadBtn').addEventListener('click', download);
    Store.open().then(refreshAll).catch(function (err) {
      $('state').textContent = 'this browser cannot keep a local copy: ' + err.message;
      fillConfig();
    });
  }

  init();
})();
