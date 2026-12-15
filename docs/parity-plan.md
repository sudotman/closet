# closet: the plan

Goal: go past [mymind](https://mymind.com). Keep everything it does well
(saving in a second, never filing, search as navigation, old things coming
back) and add a PKMS on top: your own notes, links between anything, and an
archive that outlives any company, closet included. Still no server, no build
step, no native app. GitHub holds the data, Actions does the work that needs a
network, the browser does the rest.

The loop every phase serves: **save → sync → understand → find → revisit →
publish**, now with **write** and **link** in it.

`docs/tbd.md` holds design notes for what comes after; this file says what
gets built, in what order, and why.

---

## Where closet is now (December 2026)

Built and running:

- **Capture:** the extension, the bookmarklet, the Android share target, an
  iOS Shortcut, `/capture/`, and the canvas itself (paste or drop anywhere,
  composer tile, phone sheet). Shares, bookmarklet clicks and pastes save at
  once, with tags offered afterwards and an undo.
- **The canvas:** a wall of tiles drawn forty at a time, a list view, chips
  for spaces, kinds, tags and colours, a full-screen detail view with editing,
  the reader, Resurface, and light and dark themes. The installed PWA has app
  shortcuts and works offline.
- **Sync:** IndexedDB first, then a merge-and-retry push to the site and the
  private vault. Deletes are tombstones until pushed.
- **Understanding, in CI:** kind detection, the local tagger (embedding
  neighbours vote; 85% precise), OCR, webp sizes, `index/vectors.bin`,
  article text in the vault, link checks on demand, and optionally CLIP.
- **Claude, in CI** (with `ANTHROPIC_API_KEY`, `claude-haiku-5-5`):
  - **Summaries** for everything, notes and quotes included.
  - **Pictures:** a caption (used as alt text), the objects in them, readable
    text, and their kind. `CLOSET_IMAGES` (`all`, `public`, `off`) limits
    which pictures leave GitHub.
  - **Tags:** only on an untagged entry the local tagger can't place (Haiku
    scored 57% precise against the local tagger's 85%). *Actions → eval
    model* scores any prompt or model change first.
- **Search:** operators (`is:`, `tag:`, `site:`, dates, `has:`, `color:`,
  `like:`, and now `object:`). Captions and objects feed both search and the
  "more like this" vectors.
- **iPhone pictures:** the Shortcut copies a picture and opens
  `capture/?paste=1`, which saves it in one tap, with a plain paste as the
  fallback because Safari only reads PNG off the clipboard. This works, but
  it is a workaround. Phase 1 replaces it.

Numbers that shape the plan:

- `entries.json` now runs about **1 KB per entry**, up from ~840 bytes, since
  summaries and captions arrived. That is about 1 MB per 1,000 entries.
- **23 enrich runs** in the last 30 days, up from 12. Every one in the vault
  counts against 2,000 private Actions minutes a month.
- GitHub rejects any single file over **100 MB**, and nothing handles that
  today.
- Nothing calls `navigator.storage.persist()`, so Safari may clear saves that
  haven't been pushed yet.

---

## Decided

| question | decision |
|---|---|
| Notes you write | **Written in closet, and Obsidian-compatible.** closet gets a light editor. Notes are plain markdown in the vault, so the vault opens in Obsidian for heavier writing, and closet indexes, links and resurfaces notes wherever they were written. The README line "Notes you write go in another tool" goes. |
| Wayback for private entries | **On.** Every link is snapshotted, private ones too. `CLOSET_WAYBACK` (`all`, `public`, `off`; default `all`) works like `CLOSET_IMAGES`, and the README says plainly that this tells the Internet Archive what you saved. |
| Search by meaning in the browser | **Yes.** About 25 MB of model files are vendored in the repo and downloaded on first use. |
| Data shape | **Yes.** JSON for metadata, markdown for long text, entries split by year once big. Invariant 7 becomes "JSON plus markdown plus `uploads/`". |
| CI creating entries from `inbox/` | **Yes, on push** (recommended; say if you'd rather the app alone do it). CI copies what was sent into a new entry and enriches it in the same run. Invariant 4 gains this one exception. |
| Trash, bulk select | **Not now.** |
| Big files | **Split into parts** in the repo. GitHub Releases is not used. |

---

## Phase 0: foundations

Notes raise the stakes: losing an essay costs far more than losing a
bookmark. This phase makes the ground safe before anything is written on it.

1. **Keep storage.** Call `navigator.storage.persist()` on the first save
   and at sign-in. If the browser refuses, and there is unpushed work, the
   sync chip says so. Files: `script.js`, `capture/capture.js`.
2. **Files over 100 MB.** Split anything over 90 MB into
   `uploads/<name>.001`, `.002`… The entry records `size` and `parts`. Every
   reader joins the parts: `lib/private-media.js`, the reader, the service
   worker's media cache, and CI's image steps. On the public site, a split
   video plays from a joined blob URL rather than streaming. Warn before
   saving anything over 300 MB, since the repo's soft limit is 1 GB. Files:
   `lib/vault.js`, `admin/github.js`, `lib/private-media.js`,
   `lib/schema.js`, `tools/enrich/`.
3. **Saving something again moves it to the top**, from the canvas, capture,
   share and the extension alike. The existing entry is updated, never
   duplicated. File: `lib/capture.js`, so every capture point gets it.
4. **Room for scale (data shape).**
   - Long text leaves the JSON: a note's body over ~2 KB lives in
     `notes/<file>.md` (Phase 3 uses the same files). Archived articles are
     already `content/<id>.md`.
   - Once `entries.json` passes 1 MB (~1,000 entries), entries split into
     `entries/<year>.json`, and a push touches only the years it changed.
   - `scripts/migrate.mjs` does the move, and stays idempotent.
   - Update `lib/vault.js`, `admin/github.js`, the canvas loader, CI and
     `sw.js` (which precaches `entries.json`).
5. **Fewer Actions minutes.** One vault run already handles every stale
   entry, so pushes in quick succession should collapse. Skip queued runs
   when one is already running. If a month passes half the allowance, the
   vault switches to a 15-minute schedule plus manual runs. Files:
   `.github/workflows/enrich.yml`, `tools/enrich/vault-workflow.yml`.
6. **Test on real devices.** The paths never tried on hardware:
   - signed-in edits syncing
   - saving a Space
   - private picture tiles
   - delete from the detail view
   - basic share-target POST in Chromium (Android handset testing deferred)
   - an offline launch of the installed app
   - the iPhone picture Shortcut (pushed in `7661507`, not yet tried)
7. **Accessibility.** Tiles reachable with Tab, a visible focus ring, and
   the light theme's grey text (`--fg-3`, 3.15:1) raised to at least 4.5:1.
8. **Housekeeping.** ~~Refresh `extension/vendor/`~~: done; `--check`
   passes.

**Done when:** a 150 MB video saves, plays and survives a sync; the
remaining real-device paths above have each been tried once; and `migrate.mjs` can shard and
un-shard a copy of the archive with no diff.

---

## Phase 1: capture everywhere

1. **`inbox/`: saving with one request.** Anything that can make one GitHub
   API call drops a file into the vault's `inbox/`:
   - `inbox/<id>.json` with `url` or `text`, an optional `title`, and `at`;
   - `inbox/<id>.<ext>` for a picture or file, sent as it is.

   A push to `inbox/` starts the enrich workflow. It builds the entry by the
   same rules as `lib/capture.js`, enriches it, and in the same commit
   removes the inbox file. The app does the same on pull if it gets there
   first. Because the filename is the entry id, doing it twice changes
   nothing.

   - **The iPhone Shortcut** uses it directly: one *Get Contents of URL* (a
     PUT to the contents API) and the share sheet closes in about a second.
     Pictures go too, as base64, so the clipboard and Safari steps go away.
     So does the separate Safari sign-in.
   - The Shortcut needs its own token: fine-grained, the **vault only**,
     *Contents* only, with an expiry date. The recipe in
     `bookmarklet/index.html` says so.
   - The `?paste=1` path stays as the fallback for anyone who would rather
     not keep a token in Shortcuts.
   - Without a connection a Shortcut save fails. That is the Shortcut's
     limit: the app and the share sheet still save offline.
2. **Camera** on the phone's **+**: `<input capture>`, then the usual save.
3. **Importers**, under the **⋯** menu. Each parses in the browser and saves
   through `Capture.save` in batches, with one push at the end:
   - Pocket export
   - Raindrop CSV
   - browser bookmark HTML
   - Readwise CSV (as quotes)
   - mymind's `cards.csv`

   Before a big import starts, show what it will cost: Haiku runs about
   $0.0002 an item, so 5,000 items is about $1, plus a few long CI runs.
4. **Article text from the extension.** *Built.* The extension has the
   page open, rendered and logged in. It runs vendored Readability there
   (`lib/vendor/readability.js`, converted by `lib/article.js`, which CI
   shares) and commits `content/<id>.md` with the entry, vault only. CI's
   own fetch is the fallback and never overwrites a browser copy
   (`derived.contentFrom: 'browser'`); it only copies its pictures.

---

## Phase 2: find

In order, cheapest first:

1. **Forgiving words.** Word endings (chairs finds chair) and one-letter
   typos on words of five letters or more, in `lib/query.js`. `object:`
   already folds plurals; this extends that to everything.
2. **Show why it matched.** A short snippet on the tile and the row: the OCR
   line, the caption or the sentence from the note that contained the word.
3. **Search everything you wrote and kept.** CI writes a small word index of
   notes and archived articles, `index/words.json`, to the vault only. The
   browser loads it the first time a search finds nothing better.
4. **Search by meaning.** Vendor `all-MiniLM-L6-v2` (quantised) and its
   runtime under `lib/vendor/`: the same model CI uses for `vectors.bin`. It
   downloads once, on the first search with no exact hit. A typed phrase is
   embedded and compared with every entry's vector, and the result is ranked
   with word scores together. Captions and objects are already in those
   vectors, so "a goat on a roof" finds the picture. Vendored code served
   from this origin and pinned by version is consistent with invariant 6;
   that is written down in AGENTS.md when it lands.

`object:` (planned here in the sketch) shipped in `945108d`.

---

## Phase 3: the PKMS layer

1. **Notes are markdown files.** `notes/<slug>.md` in the vault, where
   `slug` is taken from the title when the note is made and never renamed,
   so links and Obsidian both stay stable. The entry keeps the metadata
   (id, title, tags, created, public) and the path to its file.
   - A note made in Obsidian is a file with no entry. The next CI run or app
     pull gives it one, the same way `inbox/` does.
   - A note edited in Obsidian and pushed is picked up by its git sha.
2. **A light editor.** It stays plain markdown underneath. It starts as a
   textarea with a rendered view. Headings, lists, checkboxes and links
   render as you type later, with no editor library.
3. **A note on any entry.** Your thinking about a link or picture, in
   `notes/<entry-id>.md`. It is **always private**: it lives in the vault as
   a file, not on the entry, and `lib/vault.js` never copies `notes/` to the
   site. That keeps invariant 3 ("anything on an entry may be published")
   true.
4. **`[[links]]` between anything.** Autocomplete from titles, links that
   resolve by title or id, and a **linked from** list in every open entry,
   computed in the browser at load. A link opens the entry in place:
   `#id` navigation already works since `44f44d8`.
5. **Highlights grouped under their article**, linked back to the passage
   with text fragments, and marked in the reader. *Built,* with `of` on the
   quote, `is:highlight` and `has:highlights`, and the extension's opt-in
   marker on pages you saved. What's left is in `docs/tbd.md`.
6. **Offline notes and articles.** Opened notes and articles are cached on
   the device, and the most recent N are cached after each sync. Tiles show
   which ones are available offline. *Built* (`lib/offline.js`): the 20
   newest articles, and packs (a search, chosen things, the next fifty in
   Resurface, one at a time, or a space) kept whole: text, notes,
   pictures, PDFs, and videos when asked. Resurface goes offline-only with
   no connection; `is:offline`; reading position per device.
7. **Conflict copies.** Each note remembers the sha it was edited from. If
   the vault's copy moved meanwhile, the push writes
   `notes/<slug> (conflict <device> <date>).md` beside it and flags both.
   It never overwrites. This closes the "last push wins" weakness for the
   one place it matters.

**Rules that change here:** the README's opening paragraph, and AGENTS.md's
*What you're working on* and invariant 7.

---

## Phase 4: things come back

1. **Wayback snapshots.** As CI enriches a link, it asks the Internet
   Archive's Save Page Now for a snapshot and records it in
   `derived.archived` (`url`, `at`). The weekly dead-link run retries
   failures. A dead link's detail view offers *archived copy*. Save Page Now
   rate-limits anonymous callers, so an archive.org key goes in an optional
   `WAYBACK_KEY` secret.
2. **A daily resurface notification.**
   - The installed app subscribes to Web Push. That works on iOS 16.4+ from
     the Home Screen, on Android and on desktop. Each device's subscription
     goes in the vault (`push.json`).
   - A scheduled workflow picks the day's thing and sends it with VAPID. The
     private key is an Actions secret; the public key is in the page.
     Tapping the notification opens `/#<id>`.
   - Fallback, documented in the README: an iOS Shortcuts automation that
     opens `/?resurface=1` each morning.
3. **Seen-state in the vault** (`seen.json`), so Resurface and the
   notification agree across devices.
4. **Review your own words.** Highlights and notes come back too, not just
   saves.

---

## Not now

| idea | why |
|---|---|
| Bulk select and organising | not needed yet |
| Trash | deletes stay final; the undo after a save covers mistakes |
| Collaboration, sharing a space | closet is one person's |
| Chat over the library | search by meaning plus "more like this" first |
| GitHub Releases for big files | browser upload is unverified (CORS); parts work everywhere |
| A real search index for words | a scan stays fast at this size; `index/words.json` covers long text |

---

## Known weaknesses

| weakness | decision |
|---|---|
| **The GitHub token lives in the browser**, and with Phase 1 a second one lives in Shortcuts. | Keep both narrow: fine-grained tokens, *Contents* only, with an expiry date. The Shortcut's token reaches the vault only. No third-party scripts, ever. |
| **Two devices editing the same entry: last push wins.** | Fine for metadata. Notes get conflict copies (Phase 3.7). |
| **Things leave GitHub:** pictures go to Anthropic, links to the Internet Archive. | Each has a switch (`CLOSET_IMAGES`, `CLOSET_WAYBACK`), and the README names both. |
| **CI takes a minute or two.** | Keep. The tile appears at once, and the enriched version arrives on the next sync. |
| **Published entries are enriched twice**, once per repo. | Keep. The site's runs are free; Phase 0.5 limits the vault's. |
| **A tile's type is fixed at capture.** | Keep. CI corrects `derived.kind`, and search uses it. |
