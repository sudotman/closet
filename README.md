# closet

A drifting canvas of things. Static files, no build step, served by GitHub Pages.

**[Explore the closet](https://closet.satyam.lol/)** · **[Open the console](https://closet.satyam.lol/admin/)**

![The closet's spatial archive](docs/images/closet-overview.jpg)

---

## Run it locally

```bash
python -m http.server 4000
```

Then open <http://localhost:4000>. The console lives at `/admin/`.

There is nothing to install and nothing to compile — every file in this repo is
served exactly as it sits on disk.

## Deploy

Push to `main`. Pages is enabled for the repository root, and the custom domain
comes from `CNAME`.

---

## The canvas

| | |
|---|---|
| drag | pan |
| scroll | pan · <kbd>⌘</kbd>/<kbd>ctrl</kbd>+scroll or pinch to zoom |
| arrows | step between entries |
| <kbd>⏎</kbd> | open the held entry |
| <kbd>⌘K</kbd>, or just start typing | search |
| <kbd>0</kbd> | frame everything |
| <kbd>+</kbd> <kbd>−</kbd> | zoom |
| <kbd>\\</kbd> | collapse the index drawer |
| <kbd>esc</kbd> | back out of anything |

Three ways to look at the same archive: **grid** (masonry), **list** (one wide
column), **index** (a dense catalogue of collapsed rows).

Filters are shareable. `?q=is:image`, `?tag=cyber,film`, `?view=list` and
`?sort=title` are read on load and kept in the URL as you change them;
`#some-entry-id` centres the canvas on one entry.

### Search

The search box filters the canvas as you type. Plain words must all appear
somewhere — title, tags, summary, text, OCR, site, url — and title matches rank
first. Add filters in any order; any of them takes a leading `-` to negate it:

| | |
|---|---|
| `"two words"` · `-word` | exact phrase · must not appear |
| `is:book` | kind or card type: `note quote image photo screenshot meme diagram link article product book recipe repo movie video pdf` — or a state: `private public dead unsynced untagged suggested` |
| `tag:cyber` · `-tag:work` · `tag:cyb*` | your tags |
| `site:youtube.com` | where it links, subdomains included |
| `before:2025` · `after:2024-06` · `on:2025-03-14` · `after:30d` | when it was saved (`after:` includes the period named) |
| `has:ocr` | `ocr summary text url image tags suggestions content palette author` |
| `color:#c04` · `color:teal` | near the picture's palette; names cover a region of colour |
| `like:<id>` | more like this — what the **≈** on every card does |

There is no search index: a scan over a few thousand entries takes about a
millisecond. "More like this" reads `index/vectors.bin`, which CI already
writes, so no model runs in the browser. Typed words are not searched by
meaning; add that only if plain words keep missing things.

**Spaces** are saved searches: type a query, *save search*, name it. Pin one
and the closet opens on it. They live in the vault as `spaces.json` (what you
search for is private), or in the browser when there is no vault.

**Resurface** (bottom left) shows old cards one at a time, the ones you have
seen least recently first — keep (<kbd>→</kbd>) or delete (<kbd>⌫</kbd>).
"Seen" is kept in the browser, not in git.

### On your phone

Install it: *Add to Home screen* (Chrome on Android, Safari on iPhone). Opened
from the home screen on a phone, closet is your vault rather than the public
canvas:

- It opens as a **list, newest first** (a link can still ask for another view).
- Until you sign in, a **sign in** chip by the wordmark takes you to the
  capture page's connect panel and, once connected, straight back.
- On iPhone the installed app keeps its own storage, separate from Safari, so
  sign in once inside the app itself.
- The capture page puts the text field first on small screens.

`?app=1` shows the installed-app behaviour in a normal browser tab.

### Signed in

Sign in on `/capture/` (the token is shared) and the canvas changes:

- It shows **everything** — the vault's private entries too, marked
  `·private` — from the local copy at once, then from both repos.
- Private images come through the GitHub API, only when their card nears the
  screen, the small webp first, three at a time, and are cached in the browser
  so each is fetched once. Fetching pauses if the hourly allowance (5,000
  calls) runs low.
- Each card gets **✎**: title, text, link, tags, published or private, delete.
  Suggested tags show dashed on the card — click to accept, **×** to dismiss.
  A dismissed tag is recorded on the entry (`dismissedTags`) and CI stops
  suggesting it.
- Edits save locally and push a moment later; the chip by the wordmark says
  where things stand and syncs on click.
- Articles CI archived get **¶**, a full-screen reader for the saved text
  (vault only — public repos don't archive text).
- Links that stopped answering are struck through and marked `·dead`
  (`is:dead` finds them all).

### Files

| file | what it is |
|---|---|
| `index.html` · `styles.css` · `script.js` | the canvas |
| `panels.js` | the canvas's panels: sync chip, spaces, inspector, reader, resurface |
| `tokens.css` | design tokens — colour, type, motion. Shared. |
| `card.css` · `card.js` | the card itself, shared by every surface |
| `entries.json` | all the content |
| `glossary.json` | one line per tag saying what it means; the tagger reads it |
| `uploads/` | images, and anything else captured as a file |
| `content/` | article text, one markdown file per entry, its pictures in `uploads/content/<id>/` (private vault only, even for published entries) |
| `index/` | `vectors.bin` + `vectors.json` — one embedding per entry |
| `admin/` | the console |
| `capture/` | the capture surface |
| `bookmarklet/` | the bookmarklet, and the iOS Shortcut recipe |
| `lib/` | shared modules: schema, store, vault, capture, enrichment, query (search), similar (more like this), private-media |
| `spaces.json` | saved searches — in the vault, never this repo |
| `tools/enrich/` | the enrichment pipeline — runs in CI, never in a browser |
| `scripts/` | `migrate.mjs`, `icons.mjs` |
| `sw.js` · `manifest.webmanifest` | offline, installable, share target |

`card.js` is the single renderer for an entry, which is why the console's
preview is the real card rather than an approximation of it.

---

## Capture

`/capture/` is where things arrive. There is no type picker: paste or drop a
url, text, an image, a video or a PDF and it decides what that is.

| from | how |
|---|---|
| **any desktop browser** | the [bookmarklet](https://closet.satyam.lol/bookmarklet/) — saves the page, or your selection as a quote |
| **Android, desktop Chrome** | install closet, then share to it from anywhere |
| **iOS** | a Shortcut, because Safari has no share targets — [the recipe](https://closet.satyam.lol/bookmarklet/) |
| **anywhere** | paste or drop onto the page, or just type |

Captures are **private** unless you flip "publish to the canvas".

Saving writes to IndexedDB and returns; the push to GitHub follows and can fail
without losing anything. In the browser, before any network: an image's size,
palette, blurhash and EXIF date (never its GPS — anything on an entry can end
up published), and for a url its domain, a kind guessed from its shape, and a
title taken from the most word-like part of its path.

<kbd>⌘⏎</kbd> saves · <kbd>⌘S</kbd> syncs · <kbd>n</kbd> jumps to the note field

---

## The vault

Two repositories:

```
closet-vault (private, optional)        closet (this repo, public Pages)
  every entry and every file              published entries and their files
```

A push goes to the vault first, then writes the published subset to the site.
Publishing an entry later copies its files out of the vault; unpublishing
removes the entry and its files from the site — after the vault has a copy of
them. A new vault starts as a copy of the site's `entries.json` on its first
push, and takes each older entry's files from the site the first time that
entry changes.

Deleting removes the entry from both repos, with any file nothing else uses.
Until it is pushed, a delete is a tombstone in the browser, so a pull cannot
bring the entry back.

**Without a vault, private captures stay in that browser only** — not backed up,
not on your other devices. The capture page says so. A private repository is
the only place they can go: this repo can't hold them even if made private,
because Pages would still serve `entries.json` to anyone.

Setting one up:

1. Create a private repo (e.g. `closet-vault`) with a README so it has a branch.
2. Copy `tools/enrich/vault-workflow.yml` to `.github/workflows/enrich.yml` in it.
3. Give your fine-grained token *Contents: read and write* on both repos.
4. On `/capture/` → vault, enter it and connect. A public repo is refused.

A push never overwrites `entries.json` with the browser's copy. It reads the
file at the branch head, applies only the entries changed in this browser, and
commits on that head; if CI or the console moved the branch meanwhile, it reads
again and reapplies. Machine-written fields (`derived`) merge by whichever copy
was enriched last.

Sign-in is shared with the console.

---

## Enrichment

`.github/workflows/enrich.yml` runs `tools/enrich/` when `entries.json`
changes (and weekly, to re-check links), enriches entries behind
`ENRICH_VERSION`, and commits the result. The vault runs the same job by
calling this workflow.

| in the browser, at capture | in CI, after the push |
|---|---|
| palette, dimensions, blurhash | fetch the page; title, author, summary from its metadata and Readability |
| EXIF date | YouTube: the video's own title, channel, description, keywords, category |
| domain, guessed title and kind | kind: site rules, then JSON-LD / `og:type`, then word count |
| | tag suggestions |
| | OCR on images |
| | webp sizes at 640 and 1280 |
| | `index/vectors.bin`: one embedding per entry, for search |
| | full article text in `content/` — **private repos only** |

**No API key is needed.** Kinds come from rules, not a model:

1. **Site rules**, shared by capture and CI (`DOMAIN_RULES` in
   `lib/enrich-local.js`): YouTube/Vimeo → video, GitHub/GitLab repos → repo,
   Amazon/Etsy/eBay listings → product, Goodreads → book, IMDb/Letterboxd →
   movie, Spotify/SoundCloud/Bandcamp → audio, Reddit/X/Bluesky/HN → post,
   Wikipedia/arXiv/Substack/Medium → article. Add a line to cover a new site.
2. The page's own **structured data** (JSON-LD `@type`, `og:type`).
3. More than 400 words of readable prose → article; otherwise link.

YouTube entries store only the video id, so CI reads YouTube's public oEmbed
(title, channel) and the watch page (description, keywords, category). Your
title stays; the video's own goes in `derived.originalTitle`, where search and
the tagger read it.

**Tags** come from a local tagger (`lib/tags.mjs`), using an embedding model
(all-MiniLM-L6-v2) run on the runner. Three signals, all limited to tags you
already use:

- **neighbours:** the three hand-tagged entries most like the new one vote
- **habits:** a tag on nearly every entry of a kind (`video` on YouTube links)
- **glossary:** `glossary.json` says in one line what each tag means to you.
  Edit it freely; add a line when you add a tag. It's what lets a tag you've
  used once or twice be suggested at all.

`npm run eval-tags` checks it against your archive: hide each entry's tags,
predict them, compare. Currently 88% precision, 72% recall. Made-up example entries per tag were tried and measured
worse; descriptions are enough.

**Tags are topics, not formats.** Whether something is a video, a photo, a
link or a note is its kind (the corner label, `is:video` in search), so no tag
repeats it. The current set is `cyber`, `film`, `games`, `history`, `home`,
`music`, `philosophy`, `reading`, `work`, each described in `glossary.json`. Keep tags
few and distinct: two tags that always appear together can't be told apart,
by you or by the tagger.

The scheme changed in December 2026. Old tags were mapped like this, so a
search or link using one of them may need updating:

| old | now |
|---|---|
| `life`, `wisdom` | `philosophy` |
| `useful` | removed (always appeared with `cyber`) |
| `social` | `work` |
| `art` | `film` or `games`, per entry |
| `video`, `photo`, `link`, `note` | removed: the entry's kind says this |

Tuning history, measured with `npm run eval-tags` on the same archive:

| setup | precision | recall |
|---|---|---|
| old 15 tags, neighbours only | 65% | 51% |
| old tags, videos read properly | 70% | 51% |
| old tags + glossary | 81% | 57% |
| old tags + glossary + made-up examples | 70% | 55% (dropped) |
| 8 topic tags, neighbours only | 72% | 46% |
| 8 topic tags + glossary | 71% | 71% |
| after a first review round, + `history` (current) | 88% | 72% |

The old-tag numbers look better than they were: `video` on every YouTube link
and `cyber`/`useful` always together were easy, uninformative hits.

With `ANTHROPIC_API_KEY` in the repo's secrets, Claude writes the tags and
summaries instead (model: `CLOSET_MODEL`, default `claude-opus-5-5`).

**Reviewing suggestions in bulk.** `npm run review-tags` writes
`tag-review.txt` with one line per suggestion. Keep `[x]` to accept, change to
`[ ]` to dismiss, delete a line to decide later, then
`node review-tags.mjs --apply`. Accepted tags become yours, which is what the
tagger learns from. For a one-off pass with Claude over everything, run
`node index.mjs --all` with `ANTHROPIC_API_KEY` set first (well under a dollar
at this size), then review.

Suggested tags show dashed in the console, on the capture page and on the
signed-in canvas, never on the public one. Neither tagger suggests a tag you
dismissed. CI never changes an entry's `type`, or a title you wrote — only one
capture guessed from the url.

### Images (optional)

Set the repository variable `CLOSET_VISION` to `true` (or tick *vision* when
running the workflow by hand) and CI also looks at pictures with CLIP
(`clip-vit-base-patch32`, ~150 MB, cached like the text model):

- it tells a **photo**, **screenshot**, **meme** or **diagram** apart (the card
  says `PHO` / `SCR` / `MEM` / `DIA`, and `is:screenshot` works); unsure, it
  leaves the kind as `image`
- it scores the picture against your tags, and a confident match joins the
  text tagger's suggestions

It is off by default: keep it only if it beats the text tagger on your images.
`npm run eval-vision` measures that the same way `eval-tags` does. On this
archive's five hand-tagged images (8-tag scheme): text only 50% precision /
43% recall, CLIP alone 60% / 43%, both 50% / 71%. Five images is too few to
trust much; re-measure as the archive grows.

### Running it by hand

```bash
cd tools/enrich
npm install
node index.mjs --dry      # report, write nothing
node index.mjs            # enrich what is stale
node index.mjs --all      # redo everything
npm run eval-tags         # how good are the local tag suggestions?
npm run review-tags       # accept or dismiss suggestions in bulk
npm run eval-vision       # …and with CLIP looking at the images?
```

---

## Migrating

`scripts/migrate.mjs` brings `entries.json` to the current shape (and drops
empty fields); it is idempotent.

```bash
node scripts/migrate.mjs            # report
node scripts/migrate.mjs --write    # apply
node scripts/migrate.mjs --dates --write   # also backfill `created` from git
```

`node scripts/icons.mjs` regenerates the PWA icons from `favicon.svg`.

---

## Content

`entries.json` holds one array under `root`. Each entry:

| field | notes |
|---|---|
| `type` | which card draws it: `image` · `text` · `link` · `text_link` · `youtube` · `article` · `quote` · `pdf` · `video` |
| `id` | stable slug, used by `#deep-links`. Generated if absent. |
| `title` | the small label above the content |
| `tags` | array of lowercase strings |
| `dismissedTags` | suggestions you turned down; CI never offers them again |
| per type | image: `src`, `alt` · text: `text` · link/article: `url`, `linkText` · text_link/quote: `text`, `url`, `linkText` · youtube: `youtubeId` · pdf/video: `src` |
| `public` | only ever `false`, and only in the vault |
| `created` · `updated` | when it was saved, and last edited by a person |
| `source` | where a capture came from: `capture` · `share` · `bookmarklet` |
| `derived` | written by machines only: `kind`, `site`, `summary`, `autoTags`, `palette`, `blur`, `dims`, `ocr`, `srcset`, `dead`, `content`, `visionAt`, … Fields appear only when they have a value. |

Order in the file is the order on the canvas, and the index number printed on
each card.

---

## The console

`/admin/` is a static page that talks to the GitHub API directly from your
browser. No server, no Netlify Identity, no OAuth proxy — the previous Decap
setup and its `admin/config.yml` are gone.

### Signing in

1. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new)
   scoped to **this repository only**.
2. Give it **Contents: Read and write**.
3. Add **Pull requests: Read and write** if you want to open PRs instead of
   committing straight to `main`.
4. Paste it into the console. It is kept in `localStorage` (or only for the tab,
   if you untick "keep me signed in") and sent nowhere but `api.github.com`.

A browser-held token is readable by anything that can run script on the page.
Scope it to one repository, and revoke it if you are ever unsure. A classic
token with the `repo` scope also works, but grants far more than this needs.

### What it does

- **Edit** every field, with the form shaped by the entry's type.
- **Preview** the real card, live, beside the form.
- **Reorder** by dragging a row's grip, or <kbd>alt</kbd> + <kbd>↑</kbd>/<kbd>↓</kbd>.
- **Tags** as chips, with every existing tag one click away.
- **Images**: drop one in. It is staged locally, shown in the preview
  immediately, and committed alongside `entries.json` when you publish — so a
  pull request never points at a file that isn't there yet.
- **YouTube**: paste any watch, share, shorts or embed URL; the id is extracted.
- **Review** a field-level diff of everything you changed before it leaves the
  browser.
- **Publish** as a direct commit, or as a new branch with a pull request opened
  against `main`.
- **Drafts** survive a refresh; unpublished work is kept in `localStorage`.
- **Offline**: skip the token entirely to edit the local `entries.json`, review
  the diff, and download or copy the result.

Before writing, the console re-reads `entries.json` and refuses to publish if
the blob changed since you loaded it, so two tabs cannot quietly overwrite each
other.

**With a vault** configured for this site (on `/capture/`), the console edits
the vault — private entries included — and publishes through the same sync as
everything else: changed entries go to the vault, the published ones to the
site, merged entry by entry onto whatever is there, with your order kept. Pull
requests are not offered in this mode.

<kbd>⌘S</kbd> opens review · <kbd>⌘K</kbd> jumps to the filter.

