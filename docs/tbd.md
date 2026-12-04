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
  offline*.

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
5. ~~Triage.~~ Built: Resurface's *triage* mode (keep, someday, drop).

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
- **Renaming a list**: there is none yet. Forget it and make it again,
  or add a rename step to `lib/vault.js`.
- **The publish review** in settings is informational: the canvas pushes
  a moment after each edit, so by the time you look, most changes have
  gone. A *hold public changes until reviewed* switch would make it a
  gate, at the cost of a second kind of pending change in `lib/vault.js`.
