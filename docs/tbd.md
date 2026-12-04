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
   filter-repo` and a force push), which can't be undone.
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
4. **Connections.** Built: **use this in** (a save into a note, as an
   embed) and `![[…]]` embeds in notes. Left: a save into a *space*.
   Spaces are saved searches, so "add to a space" only means something
   for a space that is a tag (`tag:x`); for the rest it would need
   spaces that also hold a list of ids.
5. ~~Triage.~~ Built: Resurface's *triage* mode (keep, someday, drop).
