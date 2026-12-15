# closet · to be done

Design notes for changes not started; `docs/parity-plan.md` says when each
is built. Each says what happens today, what falls short, and what the
change would be.

The notes that were here (articles archived in the browser, their
pictures, reading offline, highlights linked, grouped and marked on the
page, the extension pulling on open) are built; the README describes them.
What they left:

---

## Articles

- ~~Re-archive on demand.~~ Built: the popup's *archive this page again*.
- ~~Pictures CI can't fetch.~~ Built: fetched in the tab and staged under
  `uploads/content/<id>/`. Safari can't make webp, so there they are left
  to CI.
- ~~Offline is the 20 newest.~~ Built: a space can be marked *keep
  offline*, and any search or set of things kept as a pack.
- Offline packs left out: "more like this" and search by meaning (the
  vectors come from the vault through the API, the model is 33 MB), and
  YouTube videos (they play only from YouTube). Reading position is per
  device; putting it in `seen.json` would carry it across.

## Highlights

- ~~The bookmarklet doesn't save the page.~~ Built: it saves it, privately.
- ~~The marker reads the page once.~~ Built: it marks again on address
  changes and large content swaps.
- ~~No notes on a highlight.~~ Built with notes on any entry (*your note*).

---

## From archive to second brain

Where things stood in December 2026, after the Instagram and X imports:
about 2,400 saves, more than half of them video (nearly all the vault's
6 GB). Saving and filing are strong. Getting things back out is weak. In
order:

1. **Media out of the vault.** The vault is near the size where GitHub
   starts warning (about 5 GB), and every clone, CI checkout and sync
   gets heavier with it. Rather than a bucket (another service and a
   bill), video goes to **private media repos** (`closet-media-1`, `-2`,
   …, each kept under ~4 GB), with entries, notes and posters staying in
   the vault. An entry keeps `src: /uploads/…` and gains the repo it lives
   in. `lib/private-media.js` reads from there. Publishing still copies to
   the site. CI needs a fine-grained token that can read the media repos
   (the workflow's own token sees only its repo). The export becomes
   "clone the vault and its media repos". Two catches: invariant 7 changes,
   and the vault only *shrinks* if its history is rewritten (`git
   filter-repo` and a force push), which can't be undone. Split by how
   full a repo is, not by the site a video came from.

   Built first: **keep a copy** (`keep: true`, `Schema.copyState`,
   `is:kept` / `is:keeping` / `is:unkept`, the detail view's *a copy*,
   the bar's *keep a copy*). A direct video link is copied by CI unasked.
   Left, in order: the extension fetching marked X and Instagram posts
   saved by link (from a logged-in tab, as the import does); then a
   script you run yourself for YouTube and other video sites (yt-dlp: CI
   runners are refused by YouTube, and its terms forbid downloading, so
   it never runs unasked).
2. ~~Transcripts for video.~~ Built: whisper.cpp, run once on a laptop
   for the first 1,259 videos and by CI for new ones
   (`tools/enrich/transcribe.mjs`). Left: non-English speech is
   transcribed in its own script (Hindi in Devanagari, Urdu in Arabic
   script), so an English search misses it. Whisper's translate mode
   could add an English line beside it, for about a fifth more time.
3. **Resurfacing.** Built: Resurface's *today* (this day in other years,
   a tag you're into lately, never opened), *years ago*, `seen.json` in
   the vault, and a space's **≈ related**. Left: the daily
   notification (`docs/parity-plan.md`, Phase 4.2: Web Push from a
   scheduled workflow, VAPID keys as secrets). Until then an iOS
   Shortcuts automation can open `/?resurface=1` each morning.
4. ~~Connections.~~ Built: **use this in** (a save into a note, as an
   embed), `![[…]]` embeds in notes, and a save into a *list* (spaces
   that hold ids, below).
5. ~~Triage.~~ Built: Resurface's *triage* mode (keep, someday, drop), with a tray of words and piles on the number row and the one under it, swipes on a phone, and ← to take any verdict back.

---

## Contents, not types; the console into the canvas

Built (December 2026). Nothing about an entry is a choice beyond what a
person wrote: how a card is drawn follows from what it holds
(`Schema.layoutOf`), what it is can be corrected (`kind`), and the console
is gone into the canvas. The README describes each piece; what is worth
knowing beyond it:

- **`type` goes in two steps.** Every reader computes the layout, but an
  entry that still carries a `type` is drawn by it, so nothing changes on
  screen until `scripts/migrate.mjs --write` runs. That run drops `type`
  wherever the fields draw the same card and lists the rest (the public
  archive has one: a note that also holds a picture, left by the old
  console's type switch). Those keep `type` until someone settles them in
  *as json*.
- **Pages a post links to** (`derived.shares`) are picked up by their own
  check (`wantsLinks`), not an `ENRICH_VERSION` bump, so turning this on
  reads the links without redoing everything else. Up to three per entry.
  X, Instagram, Threads, Facebook and LinkedIn links are kept as links,
  not read: they answer CI with a login wall.
- **Import save time.** New imports stamp `savedAt` in bookmark order.
  `migrate.mjs --saved` can backfill old ones from the day each id first
  reached the vault's git history. On the vault (December 2026) that day
  was the same for all 2,357 imports, the day of the one big import, so
  it was not written: it would bunch them together and lose the spread
  that sorting by post date gives. File order was no help either: a
  push writes new rows in id order, not import order.
- **Migrated** (December 2026): `type` dropped from 2,385 of 2,386 vault
  entries and 26 of 27 public ones; nothing else changed. The one kept
  is a note that also holds a picture.
- **Files** are written oldest saved first by `migrate.mjs`; the sharded
  manifest no longer writes `order` (an old one is still read).
- **Lists** are spaces with `ids`. Edits are steps replayed onto the
  vault's copy on push (`mergeSpaces`); the set of spaces and their
  settings still go as the browser has them. Public lists are written to
  the site as `lists.json` after each spaces push.

Left:

- **Choosing on a phone** is *choose all*, then tapping to drop; there is
  no long-press to start choosing one.
- ~~Renaming a list.~~ Built: a rename is a step (`op: 'rename'`), so a
  renamed pile still finds the vault's copy under its old name.
- **The publish review** in settings is informational: the canvas pushes
  a moment after each edit, so by the time you look, most changes have
  gone. A *hold public changes until reviewed* switch would make it a
  gate, at the cost of a second kind of pending change in `lib/vault.js`.

---

## Words, piles, lenses; names and looks

Built (December 2026); the README's *Words, piles, lenses* and *With
Claude* describe them. Tags are shown as words, lists as piles and
spaces as lenses; the files and fields keep their old names (`tags`,
`spaces.json`, `list:`), so nothing in the vault moved. Left:

- **Spaces that are one word** are not converted for you: which name wins
  (the space's or the tag's) is yours to say, from the space's own bar
  (*make it a pile*, *just the word*, *rename tag*).
- **Frames for video looks** need ffmpeg, which CI installs only when
  there are videos to transcribe; otherwise a video is judged by its
  poster alone.
- **Looks in "more like this"**: `look` feeds search but not the vectors
  (`tools/enrich/lib/embed.mjs`), so the tagger's numbers stay
  comparable. Worth trying once `npm run eval-tags` can say it doesn't
  hurt.

---

## Later: from a pile to a mind

Ideas from December 2026, after words, piles and lenses. Not started.
Each is derived or optional, so none asks you to file anything.

- **Trails.** Saves come in bursts: a Tuesday-night rabbit hole of nine
  things about one idea. Group saves made close together *and* close in
  meaning (`savedAt` plus `index/vectors.bin`) into a trail, drawn as one
  thread on the wall and as *saved in the same breath* in an open entry.
  "I found it while I was looking at…" is the strongest cue people have,
  and today it is thrown away.
- **Done.** A thing in a pile like *to watch* can be marked done with one
  optional tap, and leaves the pile. The date goes in `seen.json`, not on
  the entry (invariant 3), and gives a log for free: films watched this
  year.
- **A monthly letter.** A scheduled run writes a private note: what you
  were into, what's new, what faded, and one old save that connects to
  this month. Resurfacing for themes, not single things. Haiku, cents.
- **A map.** CI lays the vectors out in two dimensions (`index/map.json`)
  and the canvas draws a field of tiles you can zoom, regions named by
  their words. For when you remember the neighbourhood, not a word.
- **Ambient return.** The extension knows the page you're on: a quiet
  "3 things you kept from here", saved results marked on a search page,
  "you saved this in 2024, and here's your note". Comes back when it's
  relevant, not when it's scheduled; worth doing before Web Push.
- **Asking.** A note that starts with `?` is answered by CI on its next
  run, from the archive, citing saves with `[[links]]`, into `derived`.
  A minute's wait for a question you otherwise couldn't ask, with no
  server.
- **Receding.** Saves never opened, in no pile or note, never given a
  word by hand, fade from the default wall after a year or so: still
  searchable (`is:faded`), back the moment they're touched. Keeps the
  wall about what's alive, and says which videos are worth a copy.
