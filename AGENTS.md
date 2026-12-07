# AGENTS.md

Guidance for coding agents. `README.md` describes the product and how to use
it. This file covers what you must not break and how to change things safely.

## What you're working on

closet is a **personal knowledge archive** (a PKMS for things you keep): save
anything from anywhere, at any time, and let machines do the filing. It is
plain static files on GitHub Pages (`closet.satyam.lol`, see `CNAME`), with
git as the database, the GitHub API as the write path, and GitHub Actions as
the only backend.

The loop every change should serve: **save → sync → understand → find →
revisit → publish.**

## Invariants

These come from the product's rules (README → *The idea*). Treat breaking one
as a design change to raise with the user, not an implementation detail.

1. **Saving never waits on the network.** A save writes to IndexedDB
   (`lib/store.js`) and returns. The push (`lib/vault.js`) follows and may
   fail without losing anything. Don't put a fetch, a model or a confirmation
   step in front of a save.
2. **The user never has to file anything.** Classification, tags and
   summaries are suggestions written to `derived`. Don't add required fields,
   folders or type pickers to capture. There is no stored type: how a card
   is drawn follows from what the entry holds (`Schema.layoutOf`), so a save
   can't be the wrong type. Don't add one back.
3. **Private by default; anything on an entry may be published.** New saves
   are private (`public: false`, vault only). Never store data that mustn't
   go public on an entry: no EXIF GPS, no tokens, no personal metadata. Never
   write private data to this repo. Pages serves all of it.
4. **People's words win over machines'.** CI writes only `derived`. It never
   changes `kind` (a person's correction of `derived.kind`), `keep` (a
   person asking for a copy), a human-written title, or `tags`, and never re-suggests a tag in `dismissedTags`.
5. **Sync merges and never overwrites.** Pushes read the archive at the
   branch head and apply only changed entries, retrying if the branch moved.
   Deletes are tombstones (`__deleted`) until pushed. Unpublishing copies
   files to the vault *before* the site drops them. Lists sync as steps
   replayed onto the vault's copy. Keep all of this intact in
   `lib/vault.js` and `admin/github.js`.
6. **No server, no build step, no third-party scripts.** Every file is served
   exactly as it is on disk. Don't add a bundler, a framework, a CDN script
   or a backend. The GitHub token lives in the page, so any third-party
   script could read it.
7. **The data stays plain.** Archive metadata is JSON in `entries.json` or
   year shards, notes are markdown, and media files live in `uploads/`.
   Cloning the repo is the export.

## Run it

```bash
python -m http.server 4000      # http://localhost:4000 · /capture/ · /admin/
```

`.claude/launch.json` defines this as the `closet` preview server. There is
no package.json at the root. Only `tools/enrich/` has dependencies.

## Map

| area | files | notes |
|---|---|---|
| save | `capture/`, `lib/capture.js`, `lib/enrich-local.js`, `bookmarklet/`, `extension/`, `sw.js` (share target) | every capture point builds entries through `lib/capture.js`. The extension also archives the article in the tab (`lib/article.js` + `lib/vendor/readability.js`) and marks highlights on saved pages (`extension/highlights.js`, optional permission). X bookmarks and Instagram saved posts come in through `extension/social.js` (reader: `social-page.js`, page: `import.html`) |
| sync | `lib/store.js` (IndexedDB), `lib/vault.js` (two-repo push/pull, spaces and lists), `admin/github.js` (API client) | shared by canvas, settings, capture page and extension |
| understand | `tools/enrich/` (`index.mjs`, `lib/{page,video,media,embed,tags,vision,ai}.mjs`), `.github/workflows/enrich.yml`, `glossary.json` | Node ESM, CI only, never in a browser. Links inside a post or note are read into `derived.shares` (`enrichLinks` in `index.mjs`) |
| find / revisit | `index.html`, `script.js`, `panels.js`, `lib/query.js`, `lib/similar.js`, `lib/private-media.js`, `lib/offline.js` | search is a scan; "more like this" reads `index/vectors.bin`; archived text is cached on the device by `lib/offline.js`. Every order is a sort (`Schema.byTime`) or a list's own |
| render | `card.js`, `card.css`, `tokens.css`, `styles.css` | `card.js` is the **only** entry renderer: change cards there |
| edit / publish | `panels.js` (the detail view: one entry, its kind, lists, json), `script.js` (choosing many, the bar, arranging a list), `admin/` (settings and the publish review) | there is no entry form outside the canvas |
| schema | `lib/schema.js`, `lib/archive.js` | entry fields, `layoutOf` / `kindOf` / `byTime`, and archive layout shared by browser, scripts and CI |
| data | `entries.json`, `uploads/`, `index/`, `glossary.json` | `content/` and `spaces.json` exist only in the vault |
| docs | `docs/parity-plan.md`, `docs/tbd.md`, `docs/tagging.md` | roadmap, next changes, tagger measurements |

## Code conventions

- **Browser code is classic scripts, not ES modules.** `lib/*.js` are IIFEs,
  `(function (global) { 'use strict'; … })`, that attach a global (e.g.
  `ClosetStore`) and also work under `require` (scripts and CI load
  `lib/schema.js` through `createRequire`). Pages load them with ordered
  `<script>` tags, so keep dependency order valid in `index.html`,
  `capture/index.html`, `admin/index.html` and the extension manifest's
  `background.scripts`.
- Use ES5-style syntax (`var`, `function`) in shared browser files, to match
  the existing code and keep Safari's extension loader happy.
- Node code (`tools/`, `scripts/`) is ESM `.mjs`, Node ≥ 20 (CI uses 22).
- Use relative paths throughout, so the site works on a custom domain or a
  project subpath.
- Every file opens with a `closet · <path>` header comment saying what it is.
  Read it before you change the file. Comments explain *why*.
- UI copy is lowercase, terse and plain.
- The UI says **words, piles, lenses**; the code and files say tags,
  lists and spaces (`tags`, `list:`, `spaces.json`). Keep both: renaming
  the data would move everything in the vault. A word is never offered as
  a place, and a space that is only one tag is drawn as a word.

## Keep these in sync

| when you change… | also |
|---|---|
| `lib/article.js` (the article → markdown converter) | it runs in CI (`tools/enrich/lib/page.mjs`) and in the page you save (the extension); keep it DOM-only, with no other globals |
| `lib/vendor/readability.js` | the same version as `@mozilla/readability` in `tools/enrich/package.json`, copied unchanged under its header |
| `lib/*`, `card.js`, `admin/github.js` | `node scripts/extension.mjs` to refresh `extension/vendor/` (written as pure ASCII for Safari). Never edit `vendor/` by hand. `--check` exits 1 if it's stale. It compares bytes, so on a Windows checkout (`core.autocrlf=true`) it can flag files that differ only in CRLF. |
| files the canvas or capture page need offline | `PRECACHE` in `sw.js`, and bump `VERSION` there |
| the entry shape | `lib/schema.js`, plus `scripts/migrate.mjs` (must stay idempotent), plus the README's *An entry* table |
| how fields map to a card (`Schema.layoutOf`) | `card.js` renderers, `SAME` in `scripts/migrate.mjs` (old types the new rule draws alike), the README's *An entry* table |
| what enrichment produces | bump `ENRICH_VERSION` in `lib/schema.js` so CI redoes stale entries |
| the tag set | `glossary.json` (one line per tag), plus `docs/tagging.md` if you migrate old tags |
| kind detection for a site | `DOMAIN_RULES` in `lib/enrich-local.js` (shared by capture and CI) |
| search syntax | `lib/query.js` header comment, plus the README's search table |
| the shape of `spaces.json` or `lists.json` | `cleanSpaces` and `mergeSpaces` in `lib/vault.js`, `loadOpenLists` in `panels.js` |
| a user-facing feature | the README section for its stage of the loop |

## Working alongside CI and devices

`entries.json`, `uploads/` and `index/` are written by more than people.
Commits titled `closet: enrich` come from the Actions bot. `closet: 1 change`
(and similar) come from a browser sync. Pull before editing data files, and
don't hand-format `entries.json`: key order comes from `KEY_ORDER` in
`lib/schema.js`, and `migrate.mjs` normalises it.

CI options: the `ANTHROPIC_API_KEY` secret (Claude writes summaries, looks
at pictures, and fills tags only where the local tagger can't; model
`CLOSET_MODEL`, default `claude-haiku-5-5`), the `CLOSET_IMAGES` variable
(`all`, `public` or `off`: which pictures go to the API) and the
`CLOSET_VISION=true` variable (CLIP image kinds and tags). Before changing
the prompt or model in `tools/enrich/lib/ai.mjs`, run *Actions → eval
model*: it scores against the local tagger and writes nothing.

## Checking your work

There is no test suite or linter. Use these instead:

```bash
node scripts/extension.mjs --check                   # vendor copies current
node scripts/migrate.mjs                             # should report no changes
cd tools/enrich && npm install && node index.mjs --dry   # enrichment, writes nothing
npm run eval-tags                                    # tagger precision/recall; don't regress it
```

For UI changes, serve the site and check the canvas, `/capture/` and
`/admin/` signed out (the public view). Check light and dark themes, and
phone width. For extension changes, see `extension/README.md` for loading it
in Chrome, Firefox/Zen or Safari.

## Deploy

Push to `main`; Pages serves the repo root. Commit or push only when the user
asks. The extension is not published to any store.
