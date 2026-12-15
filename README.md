# closet

**Save anything, from wherever you are, whenever it crosses your path.
closet files it for you, and gives it back when you go looking, or when you've
forgotten it was there.**

**[Explore the closet](https://closet.satyam.lol/)** · **[Capture](https://closet.satyam.lol/capture/)** · **[Settings](https://closet.satyam.lol/admin/)**

![The closet's spatial archive](docs/images/closet-overview.jpg)

closet is a personal knowledge archive. It started as a page of links and
grew into a PKMS for the things you *keep*: links, articles, quotes, images,
screenshots, videos, PDFs, and the notes you write about them, as markdown Obsidian can open. It keeps
the parts of a PKMS that pay for themselves and drops the rest. There are no
folders to maintain, no server to run, no app to install, and no format you
can't leave.

---

## The idea

Five rules, and what each one costs to keep.

| rule | how closet keeps it |
|---|---|
| **Saving takes a second.** If saving is slow, you stop doing it. | A save button in every place you already are: browser extension, share sheet, bookmarklet, iOS Shortcut, paste. A save lands on the device first, so the network never blocks it. |
| **You never file anything.** Folders are a decision made at the worst moment. | CI classifies, titles, summarises, tags, reads text out of images, and checks links later. You can correct it, and you never have to. |
| **Search is the navigation.** You remember fragments, not locations. | Find things by word, kind, site, date, colour, text inside a picture, how it's shot, or "more like this". Instead of folders: words (what a thing is to you), piles (where it is right now) and lenses (searches you keep). |
| **Old things come back.** An archive you never revisit is a landfill. | Resurface brings back a few each day (this day in other years, a tag you're into lately, what you never opened), and triage goes through a big import once. |
| **It stays yours.** Private by default, readable forever. | Plain JSON and files in git repositories you own. Publishing is a per-entry choice. Cloning the repo is the export. |

One constraint sits under all five: **no server and no build step.** GitHub
holds the data, GitHub Actions does the work that needs a network or a model,
and the browser does everything else. Every file in this repo is served
exactly as it sits on disk.

---

## How it fits together

```
  save (anywhere) ──► this device ──push──► vault ───────────► site
  extension, share     IndexedDB             private repo       this repo, on Pages
  sheet, bookmarklet,  instant, works        every entry and    only what you chose
  Shortcut, paste      offline               every file         to publish
                                               │                   │
                                               └─ CI enriches each, commits back
                                                  (kind, tags, summary, OCR, sizes,
                                                   search vectors, article text)

  find · resurface · read · edit · publish ◄── canvas (/), settings (/admin/)
```

| stage | where it happens | what you see |
|---|---|---|
| **Save** | the browser, at once | the card exists immediately, even offline |
| **Sync** | the browser → GitHub API | the sync chip by the wordmark; failures retry, nothing is lost |
| **Understand** | GitHub Actions, about a minute later | kind, words (dashed until you accept them), a name, summary, OCR, how it's shot |
| **Find** | the canvas, in the browser | search, chips, words, piles, lenses, "more like this" |
| **Revisit** | the canvas | Resurface, the reader in an open entry, dead links flagged |
| **Publish** | the canvas (*published* in an open entry, or *publish* for many) | the entry and its files are copied to the public site |

---

## Get started

**Look at it locally.** Nothing to install, nothing to compile:

```bash
python -m http.server 4000      # http://localhost:4000 · settings at /admin/
```

**Make it yours.**

1. **Host it.** Fork this repo, enable Pages for the repository root, and put
   your domain in `CNAME`. Pushing to `main` deploys.
2. **Make a vault** (recommended). A private repo, e.g. `closet-vault`, with a
   README so it has a branch. Copy `tools/enrich/vault-workflow.yml` into it as
   `.github/workflows/enrich.yml`. Without a vault, private saves stay in the
   one browser that made them. They aren't backed up and they don't reach
   your other devices.
3. **Make a token.** A [fine-grained token](https://github.com/settings/personal-access-tokens/new)
   for **only** the site and vault repos, with **Contents: Read and write** and
   an expiry date.
4. **Connect.** On `/capture/` → vault, enter the vault and the token. A
   public repo is refused. The canvas, settings, capture page and installed
   app all share this sign-in. The extension has its own copy.
5. **Install the capture points you'll use** ([below](#save-from-wherever)).

---

## Save from wherever

| where you are | how you save |
|---|---|
| **desktop browser**: Chrome, Edge, Brave, Firefox, Zen, Safari | the [extension](extension/README.md): toolbar button or <kbd>Alt</kbd><kbd>Shift</kbd><kbd>S</kbd>, <kbd>Alt</kbd><kbd>Shift</kbd><kbd>D</kbd> to save without opening anything, or right-click a page, link, image or selection |
| **any browser, nothing installed** | the [bookmarklet](https://closet.satyam.lol/bookmarklet/), which saves the page or your selection as a quote (filed under its page, which is saved too, privately, if it isn't yet) |
| **Android, desktop Chrome** | install closet as an app, then *Share → closet* from anywhere |
| **iPhone, iPad** | a Shortcut in the share sheet, because Safari has no share targets ([the recipe](https://closet.satyam.lol/bookmarklet/)). Links and text save at once; pictures are copied by the Shortcut and saved with one tap on *paste the picture* |
| **the closet itself** | signed in, or in the installed app: the first tile is a composer. Paste (<kbd>⌘V</kbd>) or drop a link, text, image, video or PDF **anywhere on the page** and it's saved, with an undo. On a phone, **+** opens the same composer, with a button that saves what's on the clipboard. |
| **anywhere else** | `/capture/`: paste or drop a url, text, image, video or PDF, or just type |

There is no type picker. closet decides what you gave it. Selected text
becomes a quote whose address points at the passage (a text fragment,
`#:~:text=…`), filed under the page it came from. From the extension, a
page you haven't saved is saved with it, privately. Saving an item again
keeps its entry and moves it to the top of the newest view. The canvas,
capture page, share target, and extension use the same matching rules.

**The extension keeps the article as you see it.** With a vault set, saving
a page also runs Readability in the tab, logged in and fully rendered, and
commits the text as `content/<id>.md` to the vault, in the same push as the
entry. Paywalled pages, pages behind a login and sites that turn bots away
are kept too. Its pictures are fetched in the tab as well (up to 30,
saved as webp under `uploads/content/<id>/`), so sites that block bots
don't lose them; if any can't be read, they are all left to CI. CI's own
fetch is the fallback for everything else, and never overwrites a copy
your browser made. On a page you saved before, the popup offers **archive
this page again**: the article as this tab shows it replaces the vault's
copy. Turn on *mark my highlights on pages i saved* in the extension's
options and your highlights show where they stand when you come back to a
page, with a **highlight** button for adding more. Single-page sites are
marked again as you move between their pages. Tracking parameters (`utm_*`,
`fbclid`…) are stripped from urls.

**X bookmarks and Instagram saved posts come in too.** The extension's
*import* page (linked from its options) brings in everything you saved on
either site, then checks for new saves once a day. It reads them in a tab
you're logged in to, the way you'd scroll it yourself, and keeps the
pictures and, if you like, the videos, because both sites' media links
expire. A post becomes an image or video entry, or a quote if it's only words.
A link in a post is read by CI and shown inside it (below). Imports keep when
you saved each post (`savedAt`, in bookmark order), so *newest* means newest
saved, not newest posted. A
carousel becomes one entry per picture, grouped, so the wall shows it as
one tile (`group` under *An entry*). Its id comes from the site's own
id (`x-<tweet id>`, `ig-<media id>`), so nothing comes in twice, and a post
you delete isn't brought back. Each Instagram collection becomes a tag, and
posts added to a collection later get that tag on the next check. Everything
else is left to CI. X bookmark folders aren't read. Both readers use the
sites' own web pages, not published APIs, so a site redesign can break them:
the file to fix is `extension/social-page.js`.

**Everything is private** unless you flip "publish" (per save, or as the
default in the extension's options).

**Nothing asks before it saves.** A share from another app, a bookmarklet
click and a paste are saved the moment they arrive. Tags are offered
afterwards ("add tags, if you like"), and every save has an undo. The push
waits a few seconds, so tags and an undo land in the same commit.

### …whenever

A save is written to the browser's IndexedDB and returns. The push to GitHub
follows, and it can fail without losing anything: the save waits in an
outbox and goes out on the next sync. The canvas and capture page ask the
browser to keep local storage on the first save and at sign-in. If the browser
declines, the sync chip says when unpushed work is in unprotected storage.
The service worker precaches the canvas and the capture page, so both open with no connection. An Android share made
offline is parked by the worker and picked up when the page opens.

Files over 90 MiB are stored in numbered parts. The reader joins them
locally, including published videos. Capture warns over 300 MiB because a
single file that size uses a large share of a repository.

Before any network request, the browser works out what it can on its own:

- for an image: its size, palette, blurhash and EXIF date. It never keeps
  GPS, because anything on an entry can end up published.
- for a url: its domain, a kind guessed from its shape (YouTube → video,
  `github.com/a/b` → repo…), and a title from the most word-like part of its
  path

On the canvas: <kbd>n</kbd> opens the composer, <kbd>⌘⏎</kbd> saves it. On
`/capture/`: <kbd>⌘⏎</kbd> saves, <kbd>⌘S</kbd> syncs, <kbd>n</kbd> jumps
to the note field. On small screens the text field comes first.

---

## Understand: the filing you don't do

`.github/workflows/enrich.yml` runs `tools/enrich/` when archive or
enrichment inputs change, or when started by hand. Scheduled vault checks
skip enrichment when the archive inputs have already been processed. It enriches every entry
behind `ENRICH_VERSION` and commits the result. The vault runs the same job
by calling this workflow.

| at save, in the browser | after the push, in CI |
|---|---|
| palette, dimensions, blurhash | fetches the page: title, author, summary from its metadata and Readability |
| EXIF date | YouTube: the video's own title, channel, description, keywords, category |
| domain, guessed title and kind | kind: site rules, then JSON-LD / `og:type`, then word count |
| | tag suggestions |
| | OCR on images |
| | what each saved video says (whisper.cpp; see *Videos* below) |
| | with a key: what's in each picture (caption, objects, text, kind) |
| | webp sizes at 640 and 1280 |
| | `index/vectors.bin`: one embedding per entry, for "more like this" |
| | the text of every saved page (any page with 40 words or more, not only long reads) in `content/`, with its pictures, **private repos only** |
| | the pages a post or note links to (`derived.shares`): read like a saved page, archived in full where text is, drawn inside the post and searchable |
| | run enrichment manually to re-check links |

**No API key is needed.** The defaults are rules and small local models.

### Kinds

A **kind** is what a thing is: `note quote image photo screenshot meme diagram
link article product book recipe repo movie post audio video pdf`. It's the
corner label on the card, and `is:` in search. A kind is worked out in order:

1. **Site rules**, shared by capture and CI (`DOMAIN_RULES` in
   `lib/enrich-local.js`): YouTube/Vimeo → video, GitHub/GitLab repos → repo,
   Amazon/Etsy/eBay → product, Goodreads → book, IMDb/Letterboxd → movie,
   Spotify/SoundCloud/Bandcamp → audio, Reddit/X/Bluesky/HN → post,
   Wikipedia/arXiv/Substack/Medium → article. One line covers a new site.
2. The page's own **structured data** (JSON-LD `@type`, `og:type`).
3. More than 400 words of readable prose → article. Otherwise it's a link.

The card's **type**, meaning which renderer draws it, is set at save and
never changes, so cards don't change shape under you. CI refines the kind,
never the type, and never a title you wrote.

### Tags

**Tags are topics, not formats.** The kind already says video, photo or link.
The current set is `cyber`, `film`, `games`, `history`, `home`, `music`,
`philosophy`, `reading` and `work`. Each one is described in one line in
`glossary.json`. Keep tags few and distinct. If two tags always appear
together, neither you nor the tagger can tell them apart.

The local tagger (`tools/enrich/lib/tags.mjs`, all-MiniLM-L6-v2 on the
runner) only suggests tags you already use. It combines three signals:

- **neighbours:** the three hand-tagged entries most like this one vote
- **habits:** a tag that's on nearly every entry of a kind
- **glossary:** what each tag means, which lets a tag you've used only once or
  twice still be suggested

It currently scores **88% precision and 72% recall** (`npm run eval-tags`:
hide each entry's tags, predict them, compare). The tuning history and the
December 2026 tag migration are in [docs/tagging.md](docs/tagging.md).

Suggestions show **dashed** in an entry's detail view on the signed-in
canvas (its tile carries a small **+n** badge) and on the capture page,
never on the public canvas. Click one to accept it, or
**×** to dismiss it. A dismissed tag is recorded on the entry
(`dismissedTags`) and is never suggested again. Accepted tags are what the
tagger learns from.

After CI's suggestions, the *words* section also offers the words on things
like it (sharing words or a site), so adding one is a tap, not a word to
type. Choosing several things offers the same in the bar at the bottom,
next to the piles they might go in. A word is only ever offered as a word,
never again as a pile or a space.

**In bulk:** in `tools/enrich`, `npm run review-tags` writes `tag-review.txt`
with one line per suggestion. Keep `[x]` to accept, change it to `[ ]` to
dismiss, or delete the line to decide later. Then run
`node review-tags.mjs --apply`.

**With Claude:** put `ANTHROPIC_API_KEY` in the repo's secrets (the vault's,
if you have one) and Claude joins in (model: `CLOSET_MODEL`, default
`claude-haiku-5-5`):

- **Summaries** are always Claude's: what a thing says or shows, in 25–50
  words, for notes and quotes too.
- **Tags** stay with the local tagger, which has learned how *you* tag
  (85% precise against Haiku's 57%, measured with `npm run eval-model`).
  Claude's guesses fill in only on an untagged entry the local tagger
  can't place, and only from tags you already use.
- **Names:** everything gets a short plain name (`derived.title`, 3–8
  words: *goat on a himalayan meadow*). It shows only where nobody named
  the thing: no title, or an import's title, which is only the first line
  of someone else's post. **A title you wrote always stays on top**; the
  name then sits quietly under it in the open entry. A note is named by its
  own first line. Names are searchable either way. Typing a title makes it
  yours.
- **Pictures** are looked at: a one-line caption (used as alt text), the
  things in it (`object:goat`), the text it can read in any script (kept
  over OCR when longer), and whether it's a photo, screenshot, meme or
  diagram. Each open picture lists what's in it, each a search. Captions
  and objects feed search and "more like this", so pictures link to each
  other and to notes by meaning. Claude is told never to name people from
  their faces or guess where a photo was taken, since anything on an entry
  may be published.
- **How it looks:** pictures and videos are described the way a
  cinematographer would (`derived.look`): shot size, angle, light, lens and
  depth, colour, composition (*close-up · low key · shallow focus*). A
  video is judged from its poster, plus two frames when ffmpeg and the file
  are in the checkout; a YouTube video from its thumbnail. Each phrase in
  an open entry is a search, so shot references find each other.
  Pictures leave GitHub for Anthropic's API. The repository variable
  `CLOSET_IMAGES` limits that: `all` (default), `public` (published
  pictures only) or `off`.

Names and looks are worked out once (`namedAt`, `lookAt`), by their own
check rather than an `ENRICH_VERSION` bump: up to 300 entries a run beyond
those due anyway (`CLOSET_NAME_CAP`), so a big archive is named over a few
runs. A run that leaves some unnamed keeps its inputs open for the next.

A text item costs about $0.0002 and a picture about $0.0004 on Haiku:
pennies a month at ten saves a day, under a dollar to redo a few thousand
entries. Every run's log prints what it spent. `npm run eval-model` (or
*Actions → eval model*) scores Claude against the local tagger on your own
entries, shows its summaries, the names it would give and what it saw in
your pictures, and writes nothing. A manual enrich run with *missing* ticked fills in only entries
with no summary yet.

### Images (optional)

Set the repository variable `CLOSET_VISION` to `true`, or tick *vision* on a
manual run, and CI also looks at pictures with CLIP (`clip-vit-base-patch32`,
~150 MB, cached):

- It tells a **photo**, **screenshot**, **meme** or **diagram** apart
  (`PHO` / `SCR` / `MEM` / `DIA`). When it's unsure, the kind stays `image`.
- It scores the picture against your tags, and a confident match joins the
  suggestions.

It's off by default. Keep it on only if it beats the text tagger on your own
images; `npm run eval-vision` measures that. Five hand-tagged images is too
few to trust yet. See [docs/tagging.md](docs/tagging.md).

### Videos

A link straight to a video file (`…/clip.mp4`, `.webm`, `.mov`, `.m4v`) is
saved as a video that plays at once from where it is. The vault's CI then
copies the file into `uploads/`, so it outlives the server it came from:
over 90 MB it is kept in numbered parts, over 300 MB it stays a link
(`derived.tooBig`), and a link that no longer answers is marked dead. The
address it came from is kept in `derived.fetchedFrom`, so pasting it again
finds the same entry. The public site's CI never copies videos; a published
one gets its file from the vault like any upload. YouTube links stay embeds,
and other video sites stay links to the page.

**Keeping a copy.** A YouTube video, or a post saved by its link, plays or
shows only from where it came from: if it goes there, it's gone here. The
detail view's *a copy* says which an entry is, and *keep a copy* asks for
its own file (`keep: true`). To ask for many at once, search for them
(`is:unkept site:vimeo.com`, `list:"best of film"`), choose all, and press
*keep a copy* on the bar. Search `is:kept` (its file is here), `is:keeping`
(asked for, or a file CI is about to copy) or `is:unkept`. Nothing fetches
from those sites yet, so for now asking marks it, and CI's log lists what is
waiting by site. X and Instagram imports carry their files already.

CI transcribes each saved video once with [whisper.cpp](https://github.com/ggml-org/whisper.cpp)
(`large-v3-turbo`, any language, with voice detection so music isn't read as
words). What it hears goes in `derived.transcript`: searchable, part of
"more like this", fed to the summary, and shown under *said in the video*
when you're signed in. Whisper makes up short lines over music ("Thank you."),
so anything that short is dropped; a video with no speech gets only
`transcriptAt`, so it isn't tried again.

A run transcribes for up to ten minutes and leaves the rest for the next.
For a large backlog, run it on your own machine first (Apple Silicon is much
faster than a CI runner), then push:

```bash
brew install whisper-cpp ffmpeg
# models in ~/.cache/closet-whisper/: ggml-large-v3-turbo-q5_0.bin and
# ggml-silero-v5.1.2.bin from huggingface.co/ggerganov/whisper.cpp and
# huggingface.co/ggml-org/whisper-vad
CLOSET_ROOT=../closet-vault node tools/enrich/transcribe.mjs
```

### Running it by hand

```bash
cd tools/enrich
npm install
node index.mjs --dry      # report, write nothing
node index.mjs            # enrich what is stale
node index.mjs --all      # redo everything
npm run eval-tags         # how good are the tag suggestions?
npm run eval-vision       # …with CLIP looking at the images too?
npm run review-tags       # accept or dismiss suggestions in bulk
```

---

## Find

The canvas (`/`) is the archive: a big search box, a strip of chips under
it, and a wall of tiles, newest first. Each tile is the thing itself (the
picture, the video's frame, the note on a sheet of paper, the page's image)
with its title and site underneath. Tiles are drawn forty at a time as you
scroll, so the wall stays quick however much you save. **list** (in the
**⋯** menu, or <kbd>v</kbd>) shows one row per thing instead, for going
through a lot at once.

The chips are one tap each: **everything**, your piles (▤), your lenses
(◎), each kind you have (notes, images, links, articles, videos…), each
word, and colours. A kind or a colour chip is just a piece of the query
(`is:image`, `color:teal`), so it shows in the search box and can be kept
as a lens. A word that's new lately (on three or more things, the first
of them saved this month) has a small dot.

**Open** a tile and it fills the screen: the thing itself on the left (the
picture at full size, the video playing, the note to write in, the archived
article to read) and what's known about it on the right: title, link, words
and suggestions, piles, the lenses it's *seen through*, published or
private, kind, site, colours, what's in the picture and *how it looks*.
<kbd>←</kbd> <kbd>→</kbd> (or a swipe on a phone) go to the previous and
next thing; <kbd>esc</kbd> or the back gesture closes it.

| | |
|---|---|
| <kbd>/</kbd>, <kbd>⌘K</kbd>, or just start typing | search |
| arrows | move between tiles |
| <kbd>⏎</kbd> | open the held tile |
| <kbd>n</kbd> | save something |
| <kbd>⌘V</kbd> | save what you copied |
| <kbd>r</kbd> | resurface |
| <kbd>v</kbd> | grid or list |
| <kbd>?</kbd> | shortcuts |
| <kbd>esc</kbd> | back out of anything |

The **⋯** menu holds the view, the order (newest, oldest, yours, a–z) and
the theme (auto, light, dark; remembered per browser).

### Search

Search filters the canvas as you type. Every plain word must appear somewhere:
in the title, words, its name, summary, text, OCR, what a video says, how
it's shot, the pages a post links to, site or url. Title matches rank first.
You can add filters in any order, and any filter can be negated with a
leading `-`:

| | |
|---|---|
| `"two words"` · `-word` | exact phrase · must not appear |
| `is:book` | any kind (above) or card type, or a state: `private public dead unsynced untagged suggested`, `highlight` (a quote filed under a saved page), `dupe` (the same page or video saved twice), `unenriched` (CI hasn't read it yet), or `kept` / `keeping` / `unkept` (whether its own file is here: *Videos*), or `offline` (it opens on this device with no connection) |
| `pile:today` · `list:"a name"` | what a pile holds, in the pile's own order (`list:` and `pile:` are the same) |
| `tag:cyber` · `-tag:work` · `tag:cyb*` | your words |
| `site:youtube.com` | where it links, subdomains included |
| `before:2025` · `after:2024-06` · `on:2025-03-14` · `after:30d` | when it was saved (`after:` includes the period named) |
| `has:ocr` | `ocr summary text url image tags suggestions content palette author objects caption transcript highlights look name` |
| `object:goat` · `object:chair*` | something Claude saw in a picture (plurals work) |
| `color:#c04` · `color:teal` | near the picture's palette. Colour names cover a region of colour. |
| `like:<id>` | more like this. **≈ more like this** in an open entry does the same. |
| `like:"space:<name>"` | saves near a pile's or lens's but not in it. Its **≈ related** chip. |

There's no search index, because a scan over a few thousand entries takes
about a millisecond. "More like this" reads `index/vectors.bin`, which CI
already writes, so no model runs in the browser. Typed words are not searched
by meaning. Add that only if plain words keep missing things.

**Grid or list:** the button by the menu (or <kbd>v</kbd>) switches the wall
between tiles and one line per thing.

**Searches are links.** `?q=is:image`, `?tag=cyber,film`, `?view=list` and
`?sort=title` are read on load and kept in the URL as you change them.
`#some-entry-id` opens that entry.

**Order** is always a sort: *newest* (when you kept it, the default),
*oldest*, *a–z* or *kind*. The archive has no order of its own, so every
device shows the same wall.

### Words, piles, lenses

Everything you save is one pool, with no areas and no folders. There are
three light ways to hold on to things, each answering its own question,
and none of them is required.

| | answers | how it works |
|---|---|---|
| **words** | what is this, to me? | Any word: a subject (`#mumbai`), a use (`#milieu`), a mood. They stay on the thing (stored as `tags`). CI suggests them, dashed; you keep or dismiss them. |
| **piles** | where is it, right now? | A day, a mood, a project, a queue: *today*, *when i'm done*, *to watch*. Things come and go, and the order is yours. Private. |
| **lenses** | how do I want to look? | A search you keep: words, kinds, piles and colours crossed (`tag:milieu tag:mumbai`). It holds nothing, so nothing is put in one. |

If it will still be true next year, it's a word. If it's about now, or
about you, it's a pile. If it's a way of looking, it's a lens. Machines
only ever suggest words.

**Piles** are where you arrange things by hand: *piles* in an open entry
(today is always offered first; a new name makes a pile), *to pile* on the
bar for everything chosen, or *make a pile of these* on a search's results
as they stand. **→** on a pile in an open entry moves the thing to another
pile; with a pile open, the bar's piles are moves too. Open a pile and it's
in its own order: drag tiles, or <kbd>alt</kbd> + arrows on the one you're
on. *rename* renames it. Taking the last thing out ends the pile.

**today** is a working pile. *end the day* (under the chips, with today
open) asks where each thing goes: kept for tomorrow, to *when i'm done*,
or back to the pool, the default. Nothing is deleted, and today starts
empty unless you keep something.

A post's pictures go in as one item (`group:<name>`), so taking a picture
out of the post leaves the rest in the pile. Edits to a pile sync as steps
(add, remove, move, rename), so two devices adding to the same pile both
keep what they added, and a renamed pile still finds its old copy. *make
public* puts a pile on the site as `lists.json`, with only its published
things; the public wall shows it as a chip.

**Lenses:** type a query, choose *keep as a lens* under the chips, and name
it. It becomes a chip of its own, with a **≈ related** chip beside it when
it's open. Choose *open with this* and the closet opens on it. An open entry
lists the lenses it's *seen through*. Piles and lenses are stored in the
vault as `spaces.json` (a pile is a space that holds ids), because what you
search for and keep together is private. Without a vault they stay in the
browser.

**A space that is only one word** (`tag:film`), made before piles and
lenses, shows with the words under the name you gave it. Opening it offers
*make it a pile* (a pile holding what it shows now; the word stays on them)
or *just the word* (the space goes and the word keeps its chip).

---

## Come back to it

- **Resurface** (bottom left, or <kbd>r</kbd>) shows old things one at a
  time. Go on with <kbd>→</kbd>, back with <kbd>←</kbd>, open one with
  <kbd>⏎</kbd>, or delete it with <kbd>⌫</kbd>. Opening one is a peek: close it and you're back where
  you were in Resurface. It has three modes:
  - **today**: a few picked for today. Things you saved around this day
    in an earlier year, an old save from a tag you've been saving lately,
    and something you've never opened, then whatever you've seen least
    recently. Each says why it came up.
  - **years ago**: everything saved around this day in earlier years.
  - **triage** (signed in): every save once (a post's pictures as one),
    the tags you used most recently first. It's for going through a big
    import once, so what's left is filed and worth keeping. Under the
    card sit its words and piles, one key each, so nothing needs the
    pointer:
    - <kbd>1</kbd>–<kbd>9</kbd> put a word on or take it off: the ones
      it has, then the likeliest. <kbd>0</kbd> types any word.
    - <kbd>q</kbd>–<kbd>o</kbd>, the row under, put it in a pile or take
      it out. <kbd>p</kbd> names a new one.
    - **keep** (<kbd>→</kbd> or space), **someday** (<kbd>s</kbd>, tags it
      `someday`) or **drop** (<kbd>⌫</kbd>), and the next one comes up.
    - <kbd>←</kbd> takes the last verdict back, a drop included: drops
      happen when you leave triage, never before.

    The rows are the keys where they sit, so they hold on any keyboard
    layout. On a phone, tap the chips and swipe the card: right keeps
    it, left drops it.

  **keep next 50 offline** (top right) keeps what comes next on this
  device; in triage, **or 50 at random** keeps fifty of what's left picked
  at random, for a pass not led by your latest tags. With no connection, Resurface draws only from what opens here,
  and every choice waits on the device until the next sync.

  What you've seen, opened and triaged is stored in the vault as
  `seen.json`, so every device agrees. It's pushed at most every ten
  minutes, and without a vault it stays in the browser.
- **A space as a project:** open a space and a **≈ related** chip appears
  beside it. It shows saves that sit close to the space's contents but
  aren't in it yet (`like:"space:<name>"`), the ones you forgot you had.
- **The reader:** open an article and its archived text is right there
  under it, pictures included, with your highlights listed at the top and
  marked in the text. It works for vault entries only, because public
  repos never archive someone else's article.
- **Offline:** an article you open is kept on the device, and after each
  sync the 20 newest are fetched ahead of time. For more, keep a **pack**:
  everything in it is fetched whole (archived text and the pages it
  shares, notes, pictures at the sizes the wall and the detail view use,
  PDFs, and videos if you tick them) and opens with no connection. Make one
  from a search (**keep offline** beside the count; it stays live, so new
  saves that match join it), from things you've chosen (**offline** in the
  bar), from Resurface (**keep next 50 offline**), or one thing at a time
  (**offline** in its detail view). A space marked **keep offline** is a
  pack too (up to 200). **offline…** in the menu lists the packs, how much
  each holds, how full the device is, and asks the browser not to clear
  it; **free up space** drops pictures seen in passing that no pack keeps.
  Packs belong to the device, not the vault. Kept tiles say *offline*, and
  `is:offline` finds everything that opens here with no connection. Fetching
  stops when the connection or the API allowance runs out, and carries on
  after the next sync.
- **Reading position:** an archived article opens where you stopped on
  this device, and reaching its end counts it as seen for Resurface.
- **Highlights:** a page's tile counts its highlights, and its detail view
  lists them; a highlight's says which page it came from. The ↗ beside
  each opens the page scrolled to the passage. Signed in, you can also
  highlight in the archived copy: select a passage and press
  **highlight**. It's saved like one from the extension (private, filed
  under the page, pointing at the passage) and marked at once.
- **Dead links** are struck through and badged *dead link*. `is:dead`
  finds them all.

### Write and link

- <kbd>w</kbd> starts a **note**. Notes are markdown files in the vault
  (`notes/<name>.md`), so the vault opens as it is in Obsidian.
- `[[` links to anything by title or id, and every open entry lists what
  is **linked from** it.
- A line that is only `![[…]]` **embeds** the save: the note shows its
  card.
- **use this in** (in any open save, signed in) adds the save to the end
  of a note you pick, as an embed, or starts a new note with it.
- **your note** on a save (a link, a picture, a highlight) is your
  thinking about it. It's always private, in `notes/on/<id>.md`.

---

## Edit and publish

### On the canvas

Signed in, the canvas becomes your whole archive:

- It shows **everything**, including private entries (badged *private*),
  from the local copy at once, then merged from both repos.
- Private images come through the GitHub API only when their card nears the
  screen: the small webp first, three at a time, each cached so it's fetched
  only once. Fetching pauses when the hourly API allowance (5,000 calls) runs
  low.
- Open any tile to edit it in place: the title, the note itself, the link
  or description, tags (accept or dismiss suggestions), its lists,
  published or private, or delete. Everything else is under *as json*.
- **What a post shares:** an open post lists the pages it links to.
  *read the archived copy* opens one in the big space, with
  *← back to the post* above it.
- **What it is** (top of an open entry) is the machines' guess until you
  pick another kind. Your pick is kept as `kind` and CI never overrules it.
  Nothing else about an entry is a choice: how its card is drawn follows
  from what it holds, so a save can't be the wrong type.
- **Many at once:** shift- or ⌘-click tiles, or *choose all* over a search
  (<kbd>⌘A</kbd>). While anything is chosen, a click chooses. The bar at the
  bottom adds or takes off words, puts them in a pile (or, with a pile
  open, moves them to another), publishes, makes private, groups, ungroups
  or deletes them (a post's pictures go together). <kbd>esc</kbd> lets go.
  With one word on, *rename tag* renames it everywhere, or merges it into a
  word you already use.
- **Fix-ups** are searches: `is:dead`, `is:dupe`, `is:untagged`,
  `is:unenriched`. Keep the ones you use as lenses.
- Edits are saved locally and pushed a moment later. The chip by the search
  box shows where things stand (synced, *n to sync*, offline, failed), and
  clicking it syncs. Opening or returning to the canvas checks the branch heads
  quietly. A changed head triggers a pull, and reconnecting sends queued edits.

### Settings

`/admin/` is for the system, not for entries (those are edited on the
canvas):

- **Where it lives:** the site and vault repositories, the branch and the
  token, shared with the canvas and the capture page. The token is kept in
  `localStorage`, or only for the tab if you untick "keep me signed in". It
  is sent nowhere but `api.github.com`.
- **What goes public:** every change waiting in this browser, set against
  the site as it is now: what will appear, change (field by field) or leave
  on the next sync.
- **Public lists**, and taking one off the site.
- **The machines:** the Actions secrets and variables CI reads.
- **Take it with you:** the archive as this browser holds it, as one
  `entries.json`.

### On your phone

Install closet from the home screen (*Add to Home screen* in Chrome on
Android or Safari on iPhone). The installed app is **your vault, not the
public canvas**: two columns of tiles, newest first, a **+** to save, and a
**sign in** chip until you've connected. Things saved before you sign in
stay on the phone (the chip counts them) and go out once you do.

- **Share → closet** from any app (Android) saves at once and shows what
  was saved, with tags to add and an undo.
- **+** opens the composer as a sheet: type, pick a photo, or **paste** the
  clipboard in one tap.
- Long-press the app icon for **save something** and **resurface**.
- An open entry closes with the back gesture; swipe sideways for the next.
- It works offline: the wall comes from the phone's copy, saves queue, and
  the chip says *offline* until the connection is back. Packs (*Come back
  to it → Offline*) keep pictures, articles and videos for a flight.
- The icon's badge counts changes not yet on GitHub.
- After a deploy it says *closet has a new version*; **reload** when it
  suits you.

On iPhone the installed app keeps its own storage, separate from Safari, so
sign in inside the app itself. `?app=1` previews this in a normal tab.

---

## Where your data lives

| copy | holds | why |
|---|---|---|
| **this device** (IndexedDB) | a cache of everything, plus saves and edits not yet pushed | instant saves, offline |
| **the vault** (private repo) | every entry and every file | the archive itself, backed up and on every device |
| **the site** (this repo) | published entries and their files | the public canvas |

This repo can't hold private entries even if you made it private, because
Pages would still serve `entries.json` to anyone.

**Sync never overwrites.** A push reads `entries.json` at the branch head,
applies only the entries changed on this device, and commits onto that head.
If CI or another device moved the branch in the meantime, it reads again and
reapplies. A pull merges both repos and leaves unsent work alone.
Machine-written fields (`derived`) merge by whichever copy was enriched last.
If two devices edit the *same* entry before syncing, the last push wins.

**Publishing** copies an entry's files out of the vault to the site.
**Unpublishing** removes them from the site, but only after the vault has a
copy. **Deleting** removes the entry from both repos, along with any file
nothing else uses. Until it's pushed, a delete is a tombstone, so a pull can't
bring the entry back. A new vault starts as a copy of the site's
`entries.json`.

### An entry

Small archives use `{ "root": [...] }` in `entries.json`. Beyond 1 MB,
`entries.json` lists the year files in `entries/`. Rows are kept oldest saved
first; the archive has no hand-made order. Sync commits only the shards that
changed. Each entry looks like this:

| field | |
|---|---|
| `kind` | what it is, when you've said so (the detail view's kind). Wins over `derived.kind`, the machines' guess. |
| *(no type)* | how the card is drawn follows from the fields: `src` → picture, video file or PDF · `youtubeId` → video · `text` + `url` → quote (when its kind is `quote`) or a note citing a link · `url` → page · `text` → note. Entries saved before carry a `type`; `scripts/migrate.mjs` drops it wherever the fields say the same thing and lists the rest. |
| `id` | a stable slug, used by `#deep-links`. Generated if absent. |
| `title` | the small label above the content, when a person wrote it (or it's the page's own). An import's caption line counts as a guess, and `derived.title` shows instead. |
| `tags` · `dismissedTags` | your tags · suggestions you turned down |
| `of` | a highlight's page: the id of the entry it was lifted from. Older quotes are matched to their page by address instead. |
| `keep` | `true`: you asked for the thing's own file (a YouTube video, a post saved by its link), not only a way to it. CI never writes it. `is:keeping` finds the ones still waiting. |
| `group` | entries that are one thing together, like the pictures of one post or a comic's panels: the same string on each. The wall shows a group as one tile with a count; opening it shows every member. A tag added or removed in the detail view applies to the whole group. Each member is still its own entry, so one can be deleted, or taken out of the group (*take this one out*). |
| what it holds | a picture: `src`, `alt` · a note: `text` · a page: `url`, `linkText` · a quote or a note citing a link: `text`, `url`, `linkText` · YouTube: `youtubeId` · a PDF or video file: `src` |
| `public` | only ever `false`, and only in the vault. Absent means published. |
| `created` / `savedAt` / `updated` | when it was made (for an import, when the post was written), when you kept it (an import's bookmark time; a repeat save), and the latest human edit. *newest* sorts by `savedAt`, falling back to `created`. |
| `size` / `parts` | file size in bytes and, for a split upload, the number of numbered files |
| `fingerprint` | content hash used to recognise repeated file or long-text captures |
| `note` | markdown path for a file-backed note. The `text` field holds its opening. |
| `source` | where it came from: `capture` · `share` · `bookmarklet` · `extension` · `reader` (highlighted in the archived copy) · `x` · `instagram` · `inbox` |
| `derived` | **machine-written only**: `kind`, `site`, `summary`, `autoTags`, `palette`, `blur`, `dims`, `ocr`, `transcript` (what a video says, with `transcriptLang` and `transcriptAt`), `srcset`, `dead`, `content` (and `contentFrom: browser` for a copy the extension made), `noText` (CI read the page and there was nothing to archive), `fetchedFrom` (where CI copied a picture or video saved by its address from), `tooBig`, `links` (ids a note links to with `[[…]]`), `shares` (the pages a post or note links to: `url`, `title`, `site`, `kind`, `summary`, and `content`, the page archived in full), `visionAt`, `title` (a short name, shown only where no person named it) and `namedAt`, `look` (how a picture or video is shot) and `lookAt`, … Fields appear only when they have a value. |

Alongside it are `uploads/` (files, plus generated `@640`/`@1280` webp
sizes), `index/` (embeddings), `content/` (article text as markdown, vault
only), `spaces.json` (lenses and piles, vault only), `lists.json` (public
lists, site only) and `glossary.json`.

---

## The code

| path | what |
|---|---|
| `index.html` · `script.js` · `panels.js` · `styles.css` | the canvas (wall, chips, search, composer), and its panels: detail view with the reader, Spaces, Resurface, sync chip |
| `card.js` · `card.css` | the one renderer for an entry, shared by every surface: the full card (capture's preview), the tile (canvas, capture) and the list row |
| `tokens.css` | design tokens: colour, type, motion. Light and dark for pages marked `data-themed` (the canvas and the capture page); settings is dark only. |
| `capture/` | the capture page |
| `admin/` | settings and the publish review. `admin/github.js` is the GitHub client everything shares. |
| `bookmarklet/` | the bookmarklet and the iOS Shortcut recipe |
| `extension/` | the browser extension ([its README](extension/README.md)) |
| `lib/` | shared modules: `schema`, `store`, `vault`, `capture`, `enrich-local`, `query`, `similar`, `private-media`, `offline`, `article`, `blurhash`, and `vendor/readability.js` (Mozilla Readability, for the extension) |
| `tools/enrich/` | the enrichment pipeline. It runs in CI, never in a browser. |
| `scripts/` | `migrate.mjs` · `icons.mjs` · `extension.mjs` |
| `sw.js` · `manifest.webmanifest` | offline, installable, share target |
| `docs/` | [the plan](docs/parity-plan.md) · [what's next](docs/tbd.md) · [tagging notes](docs/tagging.md) |

### Maintenance

```bash
node scripts/migrate.mjs                    # report entries not in the current shape
node scripts/migrate.mjs --write            # fix them (idempotent)
node scripts/migrate.mjs --dates --write    # also backfill `created` from git
node scripts/migrate.mjs --shard --write    # split a copy into year files
node scripts/migrate.mjs --unshard --write   # fold a copy back into one file
node scripts/icons.mjs                      # PWA icons from favicon.svg
node scripts/extension.mjs                  # refresh extension/vendor/ after changing lib/, card.js or admin/github.js
node scripts/extension.mjs --check          # exit 1 if it's stale
```

Set `CLOSET_ROOT` when running migration against a copy. Add `--vault` to
move private note bodies longer than 2 KiB into `notes/` in a private archive.

Vault enrichment keeps one run active and coalesces pending pushes. The
vault workflow can check for changes every 15 minutes and still allows manual runs. Set
`CLOSET_ENRICH_SCHEDULE_ONLY=true` to make that switch manually, or set
`CLOSET_ACTIONS_MONTHLY_CREDIT` to your monthly Actions compute allowance in
USD and add the `CLOSET_BILLING_TOKEN` secret. The token needs billing read
access for the owner and Variables write access for the vault. At half the
allowance, the workflow records the current billing month. The next UTC
month clears the marker.

Bump `ENRICH_VERSION` in `lib/schema.js` to make CI redo every entry.

---

## Trade-offs, on purpose

| trade-off | why it stays |
|---|---|
| **The GitHub token lives in the browser.** Anything that runs script on the page, or anyone with your unlocked device, can read and write both repos. | Limit the damage instead: a fine-grained token for just the two repos, *Contents* only, with an expiry date. Untick "keep me signed in" on devices that aren't yours. The site loads no third-party scripts, and must not start. This is a design for one person, not one to hand to others. |
| **Enrichment takes a minute or two.** | The card appears at once from the device's copy. The enriched version arrives on the next sync. |
| **The same entry edited on two devices before syncing: the last push wins.** | That's rare with one person. Edits to different entries merge fine. |
| **Published entries are enriched twice**, once in each repo. | It costs only Actions minutes, and a run takes a few minutes at most. |

What's next, and why: [docs/parity-plan.md](docs/parity-plan.md), with
design notes in [docs/tbd.md](docs/tbd.md).
