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

- **Re-archive on demand.** A page saved before the extension kept
  articles, or saved from a phone, has only CI's copy. The extension could
  offer *archive this page again* when you open a saved page, replacing
  `content/<id>.md` with the browser's (`derived.contentFrom: 'browser'`).
- **Pictures CI can't fetch are dropped.** A browser copy points at the
  site's own pictures until CI copies them; a site that blocks bots for its
  images too loses them. The extension could fetch them in the tab and
  stage them under `uploads/content/<id>/` like any upload.
- **Offline is the 20 newest.** `WARM` in `lib/offline.js`. A space could
  be marked *keep offline* instead.

## Highlights

- **The bookmarklet doesn't save the page.** A highlight from the
  bookmarklet is filed under its page only when that page is already in
  the browser's copy of the archive. The extension saves the page too.
- **The marker reads the page once.** Single-page sites that swap content
  without a reload aren't marked again; nor are passages the page rewords.
- **No notes on a highlight.** A highlight is a quote; a note on it waits
  for Phase 3's notes on any entry.
