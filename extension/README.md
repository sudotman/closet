# closet · the extension

Save without leaving the page. One folder, three browsers: Chrome/Edge and
Firefox load it as is; Safari wraps it in a small Mac app built with Xcode.
Nothing is published to any store.

| | |
|---|---|
| toolbar button · <kbd>Alt</kbd><kbd>Shift</kbd><kbd>S</kbd> | saves the page, then lets you fix the title, add tags, publish, or undo |
| <kbd>Alt</kbd><kbd>Shift</kbd><kbd>D</kbd> | saves quietly; the badge shows `+` saved, `=` saved again, `!` failed |
| right-click | save the page, a link, an image, or the selected text (as a quote) |
| select text, then the button | saves the selection as a quote, filed under its page |
| **highlight** on a page you saved | saves the selection as a quote (needs the marker, below) |

Saves are **private** unless you tick "publish new saves by default" in the
options, or flip them in the popup. Saving a page again moves its existing
entry to the top of the newest view. Tracking parameters (`utm_*`,
`fbclid`…) are stripped from the url.

It uses the site's own code (`lib/capture.js`, `lib/vault.js`), so a save
lands exactly as one from the capture page would: in the vault, and on the
site if published, merged entry by entry. CI enriches it a minute later.

**Articles.** With a vault set, saving a page also reads its article in the
tab with Readability (`vendor/readability.js`, `vendor/article.js`), as you
see it: logged in, past the paywall, after its scripts ran. The text goes
to the vault as `content/<id>.md` in the same commit as the entry, never to
the public site. The popup doesn't wait for it; a push waits up to four
seconds. Pages the browser won't let extensions read (stores, settings,
some PDFs) fall back to CI's fetch.

**Highlights.** A quote's address points at the passage
(`#:~:text=start,end`), so opening it scrolls there and marks it. It is
filed under the page it came from (`of`); a page you haven't saved is
saved too, privately.

**The marker** (off by default). Tick *mark my highlights on pages i saved*
in the options and the browser asks for permission to run on every site.
On a page you saved, your highlights are marked where they stand (the CSS
Custom Highlight API: Chrome 105+, Safari 17.2+, Firefox 140+; nothing in
the page is changed) and selecting text shows a **highlight** button. The
check happens against the extension's own copy of the archive; no address
leaves the browser. Untick it to give the permission back.

The popup pulls a fresh copy of the archive when the one it has is more
than an hour old, so tags you added elsewhere are suggested.

**X and Instagram** (`import.html`, from the options). *Bring in all* reads
every X bookmark or Instagram saved post in a tab you're logged in to and
saves it privately, pictures and (optionally) videos included. By default it
only saves in this browser; **push to vault** on the same page sends the lot
(or tick *push to the vault as it goes* to push every ten posts). Pushes run
from that page rather than the background, because Safari suspends an
extension's background during a long upload and the push dies with it
(it showed up as `Invalid call to storageArea.get()`).
*Only new* stops at the first posts it already has. *Check every
day* does that from an alarm, in a background tab that closes when it's
done. Each site asks for its own permission the first time (x.com and
`*.twimg.com`; instagram.com and its two picture hosts). Leave the X tab in
front while it scrolls: browsers slow down tabs you can't see. Which posts
came in, and which collection tags each one got, is remembered in this
browser, so a deleted post or a removed tag doesn't come back. A second
browser doesn't know that and starts its own list.

## Setup (every browser)

1. Make a [fine-grained token](https://github.com/settings/personal-access-tokens/new)
   for **only** `sudotman/closet` and `sudotman/closet-vault`, with
   **Contents: Read and write** and an expiry date.
2. Install it in your browser (below). The options page opens: enter the
   vault (`sudotman/closet-vault`) and the token, then **save and connect**.
   It checks the token, refuses a public vault, and takes a copy of the
   archive (for spotting duplicates and suggesting your tags).

## Chrome, Edge, Brave

1. `chrome://extensions` (or `edge://extensions`) → turn on **Developer mode**.
2. **Load unpacked** → choose this `extension/` folder.
3. Pin it to the toolbar. Change the shortcuts at `chrome://extensions/shortcuts`.

It stays installed across restarts. After `git pull`, press ↻ on its card.

## Firefox

Firefox only keeps unsigned extensions until it quits:
`about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → pick
`manifest.json`. To keep it permanently, sign it for yourself (free, never
listed publicly):

```
npm install --global web-ext
web-ext sign --channel=unlisted --api-key=… --api-secret=…   # keys from addons.mozilla.org → Developer Hub → API keys
```

and open the `.xpi` it writes. If saving fails with a permissions error,
allow it in `about:addons` → closet → Permissions → "Access your data for
api.github.com".

## Zen (and other Firefox forks that don't force signing)

Zen is built without `MOZ_REQUIRE_SIGNING`, so it can keep an unsigned
extension permanently, loaded straight from this folder:

1. Quit Zen. Find your profile folder at `about:support` → *Profile Folder*,
   e.g. `%APPDATA%\zen\Profiles\xxxx.Default (release)`.
2. Add a `user.js` there (or append to it):
   `user_pref("xpinstall.signatures.required", false);`
3. In the profile's `extensions` folder, create a file named exactly
   `closet@satyam.lol` (no extension) whose only content is the absolute path
   to this `extension/` folder, ending with a separator.
4. Start Zen and enable closet when asked (or in `about:addons`).

After `git pull`, restart Zen to pick up the changes. To remove it, delete
the `closet@satyam.lol` file and the `user.js` line.

## Safari on your Mac

Needs Xcode (free, from the App Store) and your normal Apple ID. No paid
developer account.

```
cd closet
git pull
xcrun safari-web-extension-converter extension \
  --app-name closet --bundle-identifier lol.satyam.closet \
  --macos-only --copy-resources --no-open \
  --project-location ~/closet-safari
open ~/closet-safari/closet/closet.xcodeproj
```

In Xcode:

1. Select the **closet** project → each target (the app *and* the extension)
   → *Signing & Capabilities* → Team: **your name (Personal Team)**. Add your
   Apple ID under Xcode → Settings → Accounts if it is not listed.
2. Product → **Run** (⌘R). A small "closet" app opens; you can quit it.
3. Safari → Settings → **Extensions** → tick **closet**, and allow it on
   api.github.com when asked ("Always Allow on Every Website" is not needed).
4. Options are at Safari → Settings → Extensions → closet → Settings.

If closet does not appear under Extensions, turn on Safari → Settings →
Advanced → "Show features for web developers", then Develop → **Allow
Unsigned Extensions**. That one resets each time Safari quits; signing with
your Personal Team (step 1) is what avoids it.

`--copy-resources` copies the files into the Xcode project, so after the
extension changes: `git pull`, run the converter again with `--force`, and
Run again.

## When the shared code changes

The extension carries copies of the site's libraries in `vendor/`
(an extension cannot load files outside its folder). After changing
anything in `lib/`, `card.js` or `admin/github.js`:

```
node scripts/extension.mjs          # refresh vendor/ and the icons
node scripts/extension.mjs --check  # exits 1 if vendor/ is stale
```

## Files

| file | |
|---|---|
| `manifest.json` | Manifest V3; a service worker in Chrome and Safari, background scripts in Firefox |
| `background.js` | reads the page and its article, builds the entry, saves, pushes; the menus and shortcuts; registers the marker |
| `highlights.js` · `highlights.css` | the marker: your highlights on pages you saved, and the highlight button |
| `social.js` · `social-page.js` · `import.*` | X bookmarks and Instagram saved posts: the importer, the reader injected into the site's tab, and the import page |
| `settings.js` | settings in extension storage, handed to `lib/vault.js` |
| `popup.*` · `options.*` · `ui.css` | the two pages |
| `vendor/` | copies of the site's shared code, Readability included — don't edit here |

The token lives in the extension's own storage and is sent only to
api.github.com. Anything that can run code inside the extension could read
it, so keep the token scoped to the two repos and give it an expiry.
