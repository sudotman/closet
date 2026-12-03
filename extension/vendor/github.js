/* ------------------------------------------------------------------
   closet \u00b7 admin/github.js
   A minimal GitHub client: read a file, write a file, open a pull
   request. No build step, no backend, no third-party SDK \u2014 the token
   goes straight from the browser to api.github.com and nowhere else.
   ------------------------------------------------------------------ */
(function (global) {
  'use strict';

  var API = 'https://api.github.com';

  /* ---------- base64 that survives non-ASCII ---------- */

  function encodeText(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function decodeText(b64) {
    var clean = String(b64 || '').replace(/\s/g, '');
    var bin = atob(clean);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  /* ---------- errors people can act on ---------- */

  function ApiError(status, message, body) {
    var e = new Error(message);
    e.name = 'ApiError';
    e.status = status;
    e.body = body;
    return e;
  }

  function explain(status, body) {
    var msg = (body && body.message) || 'Request failed';
    if (status === 401) return 'GitHub rejected the token. It may be expired or mistyped.';
    if (status === 403 && /rate limit/i.test(msg)) return 'GitHub rate limit reached. Wait a few minutes.';
    if (status === 403) return 'The token lacks permission for this repository. It needs Contents: read and write.';
    if (status === 404) return 'Not found. Check the owner/repo and that the token can see this repository.';
    if (status === 409) return 'The branch moved since this was loaded. Reload before publishing.';
    if (status === 422) return msg + ' (GitHub rejected the request as invalid.)';
    return msg;
  }

  function Client(config) {
    this.owner = config.owner;
    this.repo = config.repo;
    this.branch = config.branch || 'main';
    this.token = config.token || '';
  }

  Client.prototype.slug = function () {
    return this.owner + '/' + this.repo;
  };

  Client.prototype.request = async function (path, options) {
    options = options || {};
    var headers = {
      Accept: options.accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    if (options.body) headers['Content-Type'] = 'application/json';

    /* GitHub marks reads `max-age=60`, so the browser would answer a
       branch-head lookup from cache for a minute \u2014 and a push built on
       a stale head is "not a fast forward" on every retry (CI commits
       right after each push). `no-cache` asks GitHub every time; an
       unchanged answer is a 304, which costs no rate limit. */
    var res = await fetch(API + path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-cache'
    });
    noteRate(res);

    var text = await res.text();
    var data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }

    /* A big upload that runs long comes back as 401 "Bad credentials"
       although the token is fine. Say what it really is. */
    if (res.status === 401 && options.body && options.body.content && options.body.content.length > 10e6) {
      throw ApiError(res.status, 'GitHub gave up on a large upload (' +
        Math.round(options.body.content.length * 0.75 / 1e6) + ' MB). The token is fine; try again on a faster connection.', data);
    }
    if (!res.ok) throw ApiError(res.status, explain(res.status, data), data);
    return data;
  };

  /* Confirm the token works and report what it may do. */
  Client.prototype.verify = async function () {
    var repo = await this.request('/repos/' + this.owner + '/' + this.repo);
    var me = null;
    try { me = await this.request('/user'); } catch (e) { /* fine-grained tokens may not expose /user */ }
    return {
      login: me && me.login,
      canPush: !!(repo.permissions && repo.permissions.push),
      defaultBranch: repo.default_branch,
      private: repo.private
    };
  };

  var contentsPath = function (self, path, ref) {
    return '/repos/' + self.owner + '/' + self.repo + '/contents/' +
      path.split('/').map(encodeURIComponent).join('/') +
      '?ref=' + encodeURIComponent(ref || self.branch) +
      '&t=' + Date.now();   /* GitHub caches raw content aggressively */
  };

  /* Returns { text, sha } \u2014 or null when the file does not exist yet. */
  Client.prototype.readFile = async function (path, ref) {
    try {
      var data = await this.request(contentsPath(this, path, ref), { accept: 'application/vnd.github.object+json' });
      var text = typeof data.content === 'string' && data.encoding === 'base64'
        ? decodeText(data.content) : await (await this.readRaw(path, ref)).text();
      return { text: text, sha: data.sha, path: data.path };
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  };

  Client.prototype.readArchive = async function (ref) {
    var self = this;
    var head = ref || await self.headSha();
    return global.ClosetArchive.load(function (path) { return self.readFile(path, head); });
  };

  /* A file's bytes as base64, or null if it does not exist. The
     contents API stops inlining at 1 MB, so go through the blob. */
  Client.prototype.readBase64 = async function (path, ref) {
    var meta;
    try {
      meta = await this.request(contentsPath(this, path, ref));
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
    if (meta.content && meta.encoding === 'base64') return meta.content.replace(/\s/g, '');
    var blob = await this.request(
      '/repos/' + this.owner + '/' + this.repo + '/git/blobs/' + meta.sha
    );
    return String(blob.content || '').replace(/\s/g, '');
  };

  /* What the last response said about the hourly API allowance. */
  Client.rate = { remaining: null, reset: null };

  function noteRate(res) {
    var left = res.headers.get('x-ratelimit-remaining');
    if (left != null) {
      Client.rate.remaining = Number(left);
      Client.rate.reset = Number(res.headers.get('x-ratelimit-reset')) * 1000 || null;
    }
  }

  /* A file's raw bytes as a Blob in one request, any size up to
     100 MB \u2014 or null if it does not exist. Used for private images,
     the search vectors and archived article text. */
  Client.prototype.readRaw = async function (path, ref) {
    var res = await fetch(API + contentsPath(this, path, ref), {
      headers: {
        Accept: 'application/vnd.github.raw',
        'X-GitHub-Api-Version': '2022-11-28',
        Authorization: 'Bearer ' + this.token
      }
    });
    noteRate(res);
    if (res.status === 404) return null;
    if (!res.ok) {
      var body = null;
      try { body = await res.json(); } catch (e) {}
      throw ApiError(res.status, explain(res.status, body), body);
    }
    return res.blob();
  };

  Client.prototype.exists = async function (path, ref) {
    try {
      await this.request(contentsPath(this, path, ref), { accept: 'application/vnd.github.object+json' });
      return true;
    } catch (e) {
      if (e.status === 404) return false;
      throw e;
    }
  };

  Client.prototype.listDir = async function (path, ref) {
    try {
      var data = await this.request(contentsPath(this, path, ref));
      return Array.isArray(data) ? data : [];
    } catch (e) {
      if (e.status === 404) return [];
      throw e;
    }
  };

  /* Every file under a folder, however deep, with its blob sha:
     [{ path, sha, size }], paths from the repo root. Two or three
     requests whatever the size (the git trees API), where listing
     folder by folder would be one per folder. [] when the folder is
     not there. */
  Client.prototype.listTree = async function (dir, ref) {
    var base = '/repos/' + this.owner + '/' + this.repo;
    var parts = String(dir || '').replace(/^\/|\/$/g, '').split('/').filter(Boolean);
    var sha = ref || await this.headSha();
    try {
      var commit = await this.request(base + '/git/commits/' + sha);
      sha = commit.tree.sha;
    } catch (e) {
      if (e.status !== 404 && e.status !== 422) throw e;   /* a tree sha was passed */
    }
    for (var i = 0; i < parts.length; i++) {
      var tree = await this.request(base + '/git/trees/' + sha);
      var next = (tree.tree || []).filter(function (t) { return t.path === parts[i] && t.type === 'tree'; })[0];
      if (!next) return [];
      sha = next.sha;
    }
    var all = await this.request(base + '/git/trees/' + sha + '?recursive=1');
    var prefix = parts.length ? parts.join('/') + '/' : '';
    return (all.tree || []).filter(function (t) { return t.type === 'blob'; }).map(function (t) {
      return { path: prefix + t.path, sha: t.sha, size: t.size };
    });
  };

  /* Create or update one file. `sha` must be the blob's current sha
     when replacing, omitted when creating. */
  Client.prototype.writeFile = async function (opts) {
    var body = {
      message: opts.message,
      content: opts.base64 != null ? opts.base64 : encodeText(opts.text),
      branch: opts.branch || this.branch
    };
    if (opts.sha) body.sha = opts.sha;
    return this.request(
      '/repos/' + this.owner + '/' + this.repo + '/contents/' +
        opts.path.split('/').map(encodeURIComponent).join('/'),
      { method: 'PUT', body: body }
    );
  };

  /* Several files in ONE commit, via the git data API.

     `writeFile` above is the contents API: one file, one commit. That
     is fine for the console, which publishes deliberately. Capture
     needs an entry and the image it points at to land together, or a
     reader gets a card whose picture 404s for however long the second
     request takes. So: blobs, a tree on top of the current one, a
     commit, and a ref move.

     opts:
       message
       branch         defaults to the client's
       files          [{ path, text } | { path, base64 } | { path, loadBase64 } | { path, remove: true }]
       expectHeadSha  refuse if the branch moved since you looked
  */
  Client.prototype.commitFiles = async function (opts) {
    var branch = opts.branch || this.branch;
    var base = '/repos/' + this.owner + '/' + this.repo;
    var files = (opts.files || []).filter(Boolean);
    if (!files.length) throw new Error('commitFiles: nothing to commit');

    var ref = await this.request(base + '/git/ref/heads/' + encodeURIComponent(branch));
    var headSha = ref.object.sha;

    if (opts.expectHeadSha && opts.expectHeadSha !== headSha) {
      throw ApiError(409,
        'The branch moved since this was loaded. Pull before pushing.', null);
    }

    var headCommit = await this.request(base + '/git/commits/' + headSha);

    var tree = [];
    for (var i = 0; i < files.length; i++) {
      var file = files[i];

      /* A null sha in a tree entry is how the git API spells "delete". */
      if (file.remove) {
        tree.push({ path: file.path, mode: '100644', type: 'blob', sha: null });
        continue;
      }

      /* Large files load one part at a time so the commit never holds
         every encoded part in memory. */
      var base64 = file.loadBase64 ? await file.loadBase64() : file.base64;
      if (file.loadBase64 && base64 == null) {
        if (file.optional) continue;
        throw new Error('could not read ' + file.path);
      }
      var blob = await this.request(base + '/git/blobs', {
        method: 'POST',
        body: base64 != null
          ? { content: base64, encoding: 'base64' }
          : { content: file.text, encoding: 'utf-8' }
      });
      tree.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha });
    }

    var newTree = await this.request(base + '/git/trees', {
      method: 'POST',
      body: { base_tree: headCommit.tree.sha, tree: tree }
    });

    /* Restaging identical bytes should not create a commit or wake CI. */
    if (newTree.sha === headCommit.tree.sha) return null;

    var commit = await this.request(base + '/git/commits', {
      method: 'POST',
      body: { message: opts.message, tree: newTree.sha, parents: [headSha] }
    });

    await this.request(base + '/git/refs/heads/' + encodeURIComponent(branch), {
      method: 'PATCH',
      body: { sha: commit.sha }
    });

    return commit;
  };

  Client.prototype.headSha = async function (branch) {
    var ref = await this.request(
      '/repos/' + this.owner + '/' + this.repo +
      '/git/ref/heads/' + encodeURIComponent(branch || this.branch)
    );
    return ref.object.sha;
  };

  Client.prototype.createBranch = async function (name, fromBranch, expectedHead) {
    var sha = await this.headSha(fromBranch || this.branch);
    if (expectedHead && sha !== expectedHead) throw new Error('the base branch changed; reload before publishing');
    return this.request('/repos/' + this.owner + '/' + this.repo + '/git/refs', {
      method: 'POST',
      body: { ref: 'refs/heads/' + name, sha: sha }
    });
  };

  Client.prototype.openPullRequest = async function (opts) {
    return this.request('/repos/' + this.owner + '/' + this.repo + '/pulls', {
      method: 'POST',
      body: {
        title: opts.title,
        head: opts.head,
        base: opts.base || this.branch,
        body: opts.body || ''
      }
    });
  };

  global.ClosetGitHub = {
    Client: Client,
    encodeText: encodeText,
    decodeText: decodeText
  };
})(typeof self !== 'undefined' ? self : this);
