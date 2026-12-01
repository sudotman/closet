# closet → mymind: the plan

Goal: the useful parts of [mymind](https://mymind.com) without a server, a
build step or a native app. GitHub holds the data, GitHub Actions does the
work that needs a network, the browser does the rest.

## What mymind does that matters

1. **Saving takes a second.** Share sheet, extension, paste.
2. **You never file anything.** Every save is classified, tagged, summarised.
3. **Search is the navigation.** By word, tag, colour, date, text in images.
   "Spaces" are saved searches.
4. **Old things come back.** Serendipity shows you old saves one at a time.

---

## Where closet is now

Phases 0–2 of the old plan are built, and so are Phases 4–7 below. Phase 3
— shipping it to real GitHub — is the one step left, and the only one that
needs you. The README explains how to use all of it.

**Capture** — `/capture/`, the Android share sheet, a bookmarklet, an iOS
Shortcut. Paste or drop anything. Captures are private unless you publish them.

**Storage** — three copies:

| where | holds |
|---|---|
| the browser (IndexedDB) | a cache, plus captures not yet sent |
| the vault (a private repo, optional) | everything |
| the site (this repo) | published entries only |

Without a vault, private captures never leave the browser.

**Sync** — a push reads each repo's `entries.json`, swaps in only the entries
changed in this browser, and commits. If the repo changed in between, it reads
again and retries. A pull merges both repos into the browser and leaves unsent
work alone.

**Classification** — no machine learning:

- At capture, from the URL's shape: YouTube → video, `github.com/a/b` → repo,
  deep path → article, bare domain → link. This picks the card (`type`) and
  never changes.
- In CI, from the page's own metadata (JSON-LD, `og:type`, word count). This
  refines `derived.kind`, which only changes the corner label for now.

**Tags** — in CI. An embedding model finds the entries you tagged by hand that
are most similar, and their tags vote. Only suggests tags you already use.
Claude does it instead if `ANTHROPIC_API_KEY` is set.

**Also in CI** — summaries, OCR, webp sizes, a search vector per entry
(`index/vectors.bin`), article text (private repos only), weekly dead-link
check.

### Known gaps, and where each is fixed

| gap | fixed in | status |
|---|---|---|
| None of it has run on real GitHub yet. | Phase 3 | **open** — needs a push and a vault repo |
| You can't see private entries. Nothing displays the vault. | Phase 4 | built |
| Captures can't be edited or deleted. The capture page only adds. | Phase 4 | built |
| The console only edits the site repo, so its edits never reach the vault. | Phase 4 | built |
| Suggested tags can't be accepted or dismissed. | Phase 4 | built |
| Search only matches the exact typed text: no filters, no ranking, nothing by colour or meaning. | Phase 5 | built (colour and "more like this"; typed words are not searched by meaning, as decided) |
| Dead links are recorded but not shown. | Phase 6 | built |
| Images aren't understood. Photo, screenshot and meme are all "image". | Phase 7 | built, off by default (`CLOSET_VISION`) |

### How 4–7 were built, briefly

- **Signed-in canvas** (`script.js`, `panels.js`): reads IndexedDB at once, then
  pulls both repos and merges, keeping unchanged cards on screen. Every edit
  is saved locally, marked dirty and pushed 1.5 s later through `lib/vault.js`.
- **Private images** (`lib/private-media.js`): outbox, then site, then the
  vault through the contents API with `Accept: application/vnd.github.raw`
  (one call per file at any size), cached in the Cache API. Lazy by
  IntersectionObserver, three at a time, `@640.webp` first, paused below 40
  remaining calls.
- **Deletes** are tombstones (`__deleted`) until pushed. Unpublishing copies
  any file the vault lacks from the site *before* the site drops it — older
  entries' images only ever lived on the site.
- **Console** with a vault configured: loads the vault (plus site-only rows),
  publishes by staging its diff as dirty entries and calling `Vault.push`
  with its order.
- **Search** (`lib/query.js`): tokens → predicates and scorers; a scan per
  keystroke. The canvas renders every card once and filters by hiding, so
  typing never reloads an embed.
- **More like this** (`lib/similar.js`): int8 dot products over
  `vectors.bin`; the vault's index when signed in, else the site's.
- **Spaces**: `spaces.json` in the vault, or browser-only without one.
- **Vision** (`tools/enrich/lib/vision.mjs`): CLIP zero-shot. Kind needs ≥ 0.85
  (a scanned page and an illustration are given their own prompts, so they
  don't get forced into "screenshot"). A tag needs to beat a neutral baseline,
  score ≥ 0.2 and lead the next by 0.1. On 5 hand-tagged images, with the
  8 topic tags: text only 50 % precision / 43 % recall, CLIP alone 60 % / 43 %,
  combined 50 % / 71 %.
  Thresholds come from 5 images — re-run `npm run eval-vision` as the archive
  grows.

---

## Next phases

### Phase 3 — Ship it · small

1. Commit and push.
2. Watch the first Actions run: install, model download, commit back.
3. Create the vault repo and add its workflow (`tools/enrich/vault-workflow.yml`).
4. Save something from your phone.

**Done when:** a phone capture shows up in the vault and on the site, CI
enriches it in both, and the card updates on the canvas.

### Phase 4 — See and edit your private entries · medium

Without this the vault is write-only.

- **Signed-in canvas.** With a token, the canvas reads the vault and shows
  everything; private cards are marked.
- **Private images.** They aren't on the public site, so fetch them through the
  GitHub API and cache them in the browser. Watch the API limit: 5,000
  requests an hour.
- **Editing on the card:** accept or dismiss a suggested tag, publish or
  unpublish, change the title or text, delete.
- **Dismissed tags stay dismissed.** Record them so the tagger stops suggesting
  them.
- **Deletes** remove the entry and its files from both repos.
- **Console edits and deletes go to both repos.** Route them through the same
  sync code when a vault is set. Today a console delete leaves the vault's
  copy behind.

**Done when:** you can find a private capture, fix its tags and publish it,
all from the canvas.

### Phase 5 — Search · medium

- **Query syntax:** `is:book`, `tag:cyber`, `-tag:work`, `site:youtube.com`,
  `before:2025`, `after:2024-06`, `has:ocr`, `is:dead`, `is:private`,
  `color:#c04`. Plain words match title, tags, summary, OCR text and body,
  with title matches ranked first.
- **No search index.** A plain scan over a few thousand entries takes about a
  millisecond.
- **"More like this"** on every card, using `vectors.bin`. No model needed in
  the browser.
- **Colour search** compares against each image's palette.

**Decide before starting:** should typed phrases search by meaning? That
needs the same embedding model running in the browser, about 25 MB downloaded
once. Recommendation: ship without it and add it only if plain-word search
keeps missing things.

**Done when:** you can find any entry by what you remember about it, and the
current substring search is deleted.

### Phase 6 — Spaces, resurfacing, reading · small each

- **Spaces** are saved searches, stored in the vault (`spaces.json`). One can
  be pinned to open first.
- **Serendipity:** one old card at a time, least-recently-seen first. Keep or
  delete. "Seen" lives in the browser, not in git.
- **Dead links:** a badge on the card, plus `is:dead`. Detection already exists.
- **Reading mode:** shows the archived article text full-screen. Vault entries
  only, since public repos don't archive text.

### Phase 7 — Understand images · medium, optional

Add an image model (CLIP) to CI, cached like the text model. It compares each
picture against your tag list and a few labels (photo, screenshot, meme,
diagram).

Keep it only if it beats the current tagger on your own images. Measure the
same way `npm run eval-tags` does.

---

## Cut

| idea | why it's cut |
|---|---|
| Splitting the archive into monthly files | ~600 bytes per entry, so 5,000 entries is ~3 MB. It would complicate sync to fix a problem that doesn't exist yet. |
| A real search index | A scan is fast enough at this size. |
| Backlinks, stacks, "top of mind" | Vague, little use in a bookmark archive. A pinned Space covers "top of mind". |
| An export button | It's already a git repo; cloning it is the export. |
| A browser extension | The bookmarklet does the job. Revisit only if a site you use blocks it. |

---

## Known weaknesses, and what we do about them

None of these is planned to change. Each is either cheap to live with or
cheaper to live with than to fix.

| weakness | decision |
|---|---|
| **Your GitHub token lives in the browser.** Anyone with your unlocked device, or any script running on the site, can read and write both repos. | Keep. Limit the damage instead: a fine-grained token for just the two repos, *Contents* permission only, with an expiry date. Untick "keep me signed in" on any device that isn't yours, so the token is forgotten when the tab closes. The site loads no third-party scripts, and must not start. Not a design to hand to other people. |
| **CI takes a minute or two.** | Keep. The card appears at once from the browser's copy; the enriched version arrives on the next sync. |
| **If two devices edit the same entry before syncing, the last push wins.** Edits to different entries merge fine. | Keep. Rare with one person. If it starts losing edits, merge field by field instead of entry by entry. |
| **Published entries are enriched twice**, once in each repo. | Keep. It costs only Actions minutes, which are free on public repos. The vault's runs count against the private-repo allowance (2,000 minutes a month on a free account), and a run takes a few minutes at most. |
| **A card's type is fixed at capture.** A bare domain that turns out to be an article stays a plain link card. | Keep. The alternative is cards changing shape under you. CI still corrects the kind, so search (Phase 5) finds it. |
| **One `entries.json` per repo.** | Keep until about 5,000 entries (~3 MB). Revisit only if the canvas loads slowly. |
