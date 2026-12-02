# closet · to be done

Suggested next changes, not started. Each says what happens today, what is
missing next to mymind, and what the change would be. Ordered by value for
effort within each section.

---

## Saved articles: a real offline copy

### Today

About a minute after a save, CI on GitHub's servers fetches the page, extracts
the article with Readability, and writes it to the vault as
`content/<id>.md` (`tools/enrich/index.mjs`, `enrichLink`). On the signed-in
canvas, opening the entry shows it under the page's picture (the reader,
in `panels.js`).

### What falls short

- **GitHub fetches it, not you.** Pages behind a login or paywall, sites that
  block automated visitors (two existing links already fail this way), and
  pages that build their text with JavaScript come back empty or partial.
- **Text only.** No images; formatting is flattened to paragraphs, headings
  and lists.
- **Not offline.** The text lives in the private repo and the reader
  downloads it through the GitHub API every time. Nothing is kept on the
  device.
- **Only articles.** Pages under ~200 words, and anything not typed `link` or
  `article`, are not archived.

### To do

1. **Capture the text in the browser at save time.** The extension has the
   page open, logged in and fully rendered. Run Readability (vendored, like
   `lib/`) in the page via `scripting.executeScript`, send the text with the
   entry, and commit it as `content/<id>.md` in the same push as the entry.
   CI keeps its own fetch as the fallback and must not overwrite a copy the
   browser made (mark it, e.g. `derived.contentFrom: 'browser'`).
   - Files: `extension/background.js`, `lib/vault.js` (stage the content
     file like an upload), `tools/enrich/index.mjs` (skip when present).
   - Private repos only, as now: never publish someone else's article.
2. **Keep the article's images.** Same pass: collect the article's `<img>`
   addresses, rewrite them to `uploads/content/<id>/…`, and let CI download
   them (it already downloads remote image `src`s). The reader then renders
   them, through `lib/private-media.js`.
3. **Read with no connection.** Cache archived text (and its images) in the
   browser — Cache API, like private images — when the reader opens it, and
   optionally pre-cache the N most recent saves after each sync. Show which
   cards are available offline.

---

## Highlights

### Today

Selecting text and saving (extension button, right-click, bookmarklet) makes
a separate `quote` entry with the text and the page's address
(`lib/capture.js`, `fromSelection`).

### What falls short

- **No way back to the passage.** The quote links to the top of the page.
  `cleanUrl` in `extension/background.js` even strips `#:~:text=…`.
- **Not grouped.** Five highlights from one article are five unrelated cards.
- **Not on the page.** Revisiting the article shows nothing.
- **Not in the reader.** The archived text doesn't mark them.

### To do

1. **Jump to the passage.** Store the quote's url with a text fragment
   (`#:~:text=<start>,<end>`, built from the selection's first and last few
   words, percent-encoded). Opening it scrolls to the passage and marks it in
   Chrome, Edge, Safari and Firefox 131+. Stop stripping `#:~:text=` in
   `cleanUrl` for quotes. *Small.*
2. **Group highlights under their article.** Give a quote a link to the
   entry it came from (e.g. `of: <article id>`; when the page isn't saved
   yet, save it too, privately). Show an article's highlights on its tile
   and in its detail view, list them at the top of the reader, and mark them
   in the reader's text.
   - Schema: new human field `of` in `KEY_ORDER`; search `is:highlight`,
     `has:highlights`.
3. **See them again on the page.** A content script on pages you've saved
   marks your highlights when you come back (CSS Custom Highlight API, no
   DOM changes), and lets you add more in place. Needs permission to run on
   every site, since it has to check each page you open — ask for it as an
   optional permission, off until you turn it on.

---

## Smaller

- **iOS: save without opening a page.** Upgrade the Shortcut to commit
  straight to GitHub in the background, so the share sheet takes about a
  second. (`bookmarklet/index.html` holds the recipe.)
- **Extension: pull on open.** The popup suggests tags from the copy pulled
  at setup and every six hours; pull when it is older than an hour so new
  tags show up sooner.
- **Re-vendor the extension** once the in-progress enrichment changes
  (`lib/schema.js`, `lib/enrich-local.js`) are committed:
  `node scripts/extension.mjs`.
