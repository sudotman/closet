#!/usr/bin/env node
/* ------------------------------------------------------------------
   closet · tools/enrich/index.mjs
   The half of enrichment that needs a network: run by
   .github/workflows/enrich.yml after entries.json changes, and
   commits what it found.

     node index.mjs            enrich entries behind ENRICH_VERSION
     node index.mjs --all      redo everything
     node index.mjs --missing-summaries   only entries with no summary
     node index.mjs --dry      report, write nothing
     node index.mjs --limit 5  stop after five entries

   Environment:
     CLOSET_ROOT          the archive to work on (default: this repo)
     CLOSET_ARCHIVE_TEXT  "true" to keep a copy of each saved page's
                          text (any page with MIN_WORDS or more) and
                          its pictures in content/. The workflow sets it only for
                          private repositories: republishing other
                          people's articles on a public site is not
                          ours to do. A copy the extension made at save
                          time (derived.contentFrom: 'browser') is
                          kept as it is; CI only copies its pictures.
     ANTHROPIC_API_KEY    optional; better tags and summaries
     CLOSET_VISION        "true" to look at images with CLIP
                          (lib/vision.mjs): photo / screenshot / meme /
                          diagram, and tag candidates. Images it has
                          not looked at yet (no derived.visionAt) are
                          picked up even when otherwise current.
     CLOSET_VISION_MODEL  default Xenova/clip-vit-base-patch32

   Before enriching, the vault's other files (lib/vaultfiles.mjs):
   inbox/ files become entries, note files written outside closet
   get entries, and changed note files refresh their entry's preview.

   What CI may change: `derived`, an image's or video file's remote
   `src` (pulled into uploads/; a video only into a private vault), a title that capture guessed from the
   url, and a note's `text` preview when its file changed (the file
   is the person's words). It adds entries only from inbox/ and from
   note files, copying what they say. Never `type` or `kind`, never
   anything else a person wrote.

   A post or note that links to pages gets them read, and archived
   in full where text is archived, into derived.shares: the post stays
   what it is, and the page it shares is searchable and readable.
   ------------------------------------------------------------------ */

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';

import { optional, pool, clean, countWords, nowIso, excludedTags, CODE_ROOT, dataRoot } from './lib/util.mjs';
import { readPage } from './lib/page.mjs';
import { readYouTube } from './lib/video.mjs';
import * as media from './lib/media.mjs';
import * as ai from './lib/ai.mjs';
import * as embed from './lib/embed.mjs';
import * as tags from './lib/tags.mjs';
import * as vision from './lib/vision.mjs';
import { ingestInbox, syncNotes, writeIndexes } from './lib/vaultfiles.mjs';
import { Archive, readArchive, writeArchive } from './lib/archive.mjs';

const require = createRequire(import.meta.url);
const Schema = require(join(CODE_ROOT, 'lib', 'schema.js'));
require(join(CODE_ROOT, 'lib', 'blurhash.js'));
const Local = require(join(CODE_ROOT, 'lib', 'enrich-local.js'));
const Article = require(join(CODE_ROOT, 'lib', 'article.js'));

const ROOT = dataRoot();
const run = promisify(execFile);
const UPLOADS = join(ROOT, 'uploads');
const CONTENT = join(ROOT, 'content');
const INDEX = join(ROOT, 'index');

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const ALL = argv.includes('--all');
/* Only what has no summary yet: fills the gaps without touching a
   summary already written (a cheap one-off after adding a key). */
const MISSING = argv.includes('--missing-summaries');
const LIMIT = (() => {
  const i = argv.indexOf('--limit');
  return i >= 0 ? Number(argv[i + 1]) || Infinity : Infinity;
})();
const ARCHIVE_TEXT = process.env.CLOSET_ARCHIVE_TEXT === 'true';
const VISION = vision.enabled();
/* Entries named (or looked at) a run on top of those due anyway:
   about 40 model calls, a few minutes and a few cents. */
const NAME_CAP = Number(process.env.CLOSET_NAME_CAP) || 300;

/* Sources whose posts arrive whole (extension/social.js). */
const SOCIAL = { x: 1, instagram: 1 };

/* Fewer words than this is a page's furniture (a cookie notice, a
   "please enable JavaScript"), not its text. */
const MIN_WORDS = 40;

/* Every tag in use: what the taggers may suggest from. Set in main. */
let vocabulary = [];

const rel = (abs) => '/' + abs.slice(ROOT.length + 1).replace(/\\/g, '/');

/* ================================================================
   per entry
   ================================================================ */

/* A title capture made up from the url, which the page's real title
   may replace. Anything else was typed by someone and stays. */
function guessedTitle(entry) {
  if (!entry.title) return true;
  const guess = Local.fromUrl(entry.url);
  return entry.title === guess.title || entry.title === guess.site;
}

async function enrichLink(entry) {
  const d = entry.derived;
  /* The extension archived the page as you saw it. That copy wins,
     even when the fetch below is turned away (a login, a paywall, a
     site that blocks bots); all CI adds is its pictures. */
  if (ARCHIVE_TEXT && browserCopy(entry)) {
    try { await browserPictures(entry); }
    catch (err) { console.warn(`  ~ pictures of the browser copy: ${err.message}`); }
  }
  const page = await readPage(entry.url);

  /* A note citing a link, or a quote, is not about that page. */
  const layout = Schema.layoutOf(entry);
  const own = layout === 'link' || layout === 'article';

  if (page.unreachable) {
    console.log(`  unreachable (${page.error}), will retry`);
    /* Current otherwise, here only for its text: one try, or a host
       that is gone would be fetched on every run. */
    if (ARCHIVE_TEXT && own && !d.content && !Schema.needsEnrichment(entry)) d.noText = true;
    return page;
  }
  if (page.dead) {
    d.dead = true;
    console.log(`  dead: HTTP ${page.status}`);
    return page;
  }
  delete d.dead;
  /* Read, and nothing to keep (a login wall, a page that is all
     script): said once, so the backfill below does not ask again. */
  if (!page.ok) {
    if (ARCHIVE_TEXT && own && !d.content) d.noText = true;
    return page;
  }

  if (page.site) d.site = page.site;
  if (!own) return page;

  if (page.kind && Schema.LINK_KINDS[page.kind]) d.kind = page.kind;
  if (page.author) d.author = page.author;
  if (page.lang) d.lang = page.lang;
  if (page.price) d.price = page.price;
  /* A browser copy counted the words of the page as you saw it; a
     fetch that hit a paywall would count only the teaser. */
  if (page.words && !browserCopy(entry)) d.words = page.words;
  if (page.summary && !d.summary) d.summary = clean(page.summary, 400);
  if (page.title && guessedTitle(entry)) entry.title = clean(page.title, 140);
  else if (page.title && clean(page.title, 140) !== entry.title) d.originalTitle = clean(page.title, 140);

  /* Every page with words in it, not only long reads: a product, a
     recipe, a repo's readme are worth having when the site is gone or
     the plane is up. Its pictures come with it (archiveImages). */
  if (ARCHIVE_TEXT && !browserCopy(entry) && page.text && page.words >= MIN_WORDS) {
    const path = join(CONTENT, `${entry.id}.md`);
    const article = page.markdown
      ? await archiveImages(entry, page.markdown, page.images || [])
      : { text: page.text, images: 0 };
    const body = Article.fileText({
      title: entry.title || page.title || entry.id,
      url: page.canonical,
      date: nowIso(),
      author: page.author,
      text: article.text
    });
    d.contentImages = article.images;
    if (!DRY) {
      await mkdir(CONTENT, { recursive: true });
      await writeFile(path, body);
    }
    d.content = rel(path);
    delete d.contentFrom;
    delete d.noText;
  } else if (ARCHIVE_TEXT && !d.content) {
    d.noText = true;
  }

  /* Hero image and favicon only for the card that draws them. */
  if (layout === 'article') {
    await setHero(entry, page.hero || '');
    if (page.favicon && !isLocal(d.favicon)) {
      const dest = join(UPLOADS, 'favicons');
      const stem = Schema.slugify(page.site || 'site');
      const existing = ['png', 'ico', 'svg', 'jpg', 'webp', 'gif']
        .map((ext) => join(dest, `${stem}.${ext}`))
        .find((p) => existsSync(p));
      if (existing) d.favicon = rel(existing);
      else {
        const got = await media.download(page.favicon, dest, stem);
        if (got.ok) d.favicon = rel(got.path);
      }
    }
  }
  return page;
}

/* ---------------- a video saved by its url ----------------
   A link straight to a video file is saved as a video that plays from
   where it is. Here it is copied into the vault, so it outlives that
   server. Only into a private vault: the public site gets the file
   when the entry is published, like any upload. Over
   LARGE_MEDIA_BYTES it stays a link. CI's checkout leaves video files
   out, so a new one is staged by name (`git add --sparse`); the
   workflow's own `git add` would refuse it. */
async function pullVideo(entry) {
  const d = entry.derived;
  const from = entry.src;
  if (!ARCHIVE_TEXT) {
    console.log('  video stays a link here: files are copied into the vault');
    return null;
  }
  const got = await media.downloadVideo(from, UPLOADS, entry.id, {
    maxBytes: Schema.LARGE_MEDIA_BYTES, partBytes: Schema.MEDIA_PART_BYTES, dry: DRY
  });
  if (!got.ok) {
    console.log(`  video not copied: ${got.error}`);
    if (got.unreachable) return { unreachable: true, error: got.error };
    if (got.status === 404 || got.status === 410) d.dead = true;
    if (got.tooBig) d.tooBig = true;
    return null;
  }
  entry.src = '/uploads/' + got.name;
  entry.size = got.bytes;
  if (got.parts > 1) entry.parts = got.parts; else delete entry.parts;
  d.fetchedFrom = from;
  d.kind = d.kind || 'video';
  delete d.dead;
  delete d.tooBig;
  console.log(`  video     copied (${Math.round(got.bytes / 1048576)} MB${got.parts > 1 ? ', ' + got.parts + ' parts' : ''})`);
  if (!DRY) {
    const paths = got.files.map((f) => 'uploads/' + f);
    try { await run('git', ['add', '--sparse', '--', ...paths], { cwd: ROOT }); }
    catch (err) { console.warn(`  ~ not staged (${err.message.split('\n')[0]}); commit ${paths.join(', ')} by hand`); }
  }
  return null;
}

/* ---------------- pages a post or note links to ----------------
   An X post, a note, a quote that shares a link: the link is read
   like a saved page and kept in derived.shares, so the page is found
   by search and readable after it is gone, while the entry stays
   what was saved. */
const MAX_LINKS = 3;
const LINK_RE = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
/* The post's own pictures and short links, never worth a fetch. */
const MEDIA_HOSTS = /(^|\.)(t\.co|pic\.twitter\.com|twimg\.com|cdninstagram\.com|fbcdn\.net)$/;
/* Sites that answer a fetch from here with a login wall: kept as a
   link, not read. */
const WALLED = /(^|\.)(x\.com|twitter\.com|instagram\.com|threads\.(net|com)|facebook\.com|linkedin\.com)$/;

function hostName(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function outbound(entry) {
  const layout = Schema.layoutOf(entry);
  if (layout !== 'quote' && layout !== 'text' && layout !== 'text_link') return [];
  const own = Schema.pageKey(entry.url);
  const out = [];
  for (const m of String(entry.text || '').matchAll(LINK_RE)) {
    const url = m[0].replace(/[.,;:!?]+$/, '');
    const host = hostName(url);
    if (!host || MEDIA_HOSTS.test(host)) continue;
    if (/^(x|twitter)\.com$/.test(host) && /\/(photo|video)\/\d+/.test(url)) continue;
    const key = Schema.pageKey(url);
    if (key === own || out.some((u) => Schema.pageKey(u) === key)) continue;
    out.push(url);
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

/* Due when the links in the text differ from the links read, or one
   could not be reached last time. */
function wantsLinks(entry) {
  const want = outbound(entry);
  const have = (entry.derived && entry.derived.shares) || [];
  return want.join(' ') !== have.map((l) => l.url).join(' ') || have.some((l) => l.unreachable);
}

async function enrichLinks(entry) {
  const d = entry.derived;
  const urls = outbound(entry);
  if (!urls.length) { delete d.shares; return; }
  const before = new Map((d.shares || []).map((l) => [l.url, l]));
  const links = [];
  let i = 0;
  for (const url of urls) {
    i++;
    const kept = before.get(url);
    if (kept && !kept.unreachable) { links.push(kept); continue; }
    const local = Local.fromUrl(url);
    const link = { url, site: local.site || hostName(url), kind: local.kind };
    if (WALLED.test(hostName(url))) { links.push(link); continue; }
    const page = await readPage(url);
    if (page.unreachable) {
      console.log(`  link unreachable (${page.error}): ${url}`);
      link.unreachable = true;
      links.push(link);
      continue;
    }
    if (page.dead) { link.dead = true; links.push(link); continue; }
    if (page.ok) {
      if (page.title) link.title = clean(page.title, 140);
      if (page.site) link.site = page.site;
      if (page.kind && Schema.LINK_KINDS[page.kind]) link.kind = page.kind;
      if (page.author) link.author = page.author;
      if (page.summary) link.summary = clean(page.summary, 300);
      if (page.words) link.words = page.words;
      /* Archived in full, as a page saved on its own would be. */
      if (ARCHIVE_TEXT && page.text && page.words >= MIN_WORDS) {
        const key = `${entry.id}~${i}`;
        const path = join(CONTENT, `${key}.md`);
        const article = page.markdown
          ? await archiveImages(entry, page.markdown, page.images || [], key)
          : { text: page.text, images: 0 };
        const body = Article.fileText({
          title: link.title || page.title || url,
          url: page.canonical || url,
          date: nowIso(),
          author: page.author,
          text: article.text
        });
        if (!DRY) {
          await mkdir(CONTENT, { recursive: true });
          await writeFile(path, body);
        }
        link.content = rel(path);
      }
    }
    console.log(`  link      ${link.title || url}`);
    links.push(link);
  }
  d.shares = links;
}

/* A copy of the article the extension made at save time, committed
   with the entry. A fetch never overwrites it. */
function browserCopy(entry) {
  const d = entry.derived || {};
  return d.contentFrom === 'browser' && !!d.content &&
    existsSync(join(ROOT, String(d.content).replace(/^\//, '')));
}

/* A browser copy still points at the original site's pictures. Copy
   them under uploads/content/<id>/ once (contentImages records it),
   as for an article CI fetched itself. */
async function browserPictures(entry) {
  const d = entry.derived;
  if (d.contentImages != null) return;
  const path = join(ROOT, d.content.replace(/^\//, ''));
  const text = await readFile(path, 'utf8');
  const urls = Article.remoteImages(text);
  const article = urls.length ? await archiveImages(entry, text, urls) : { text, images: 0 };
  d.contentImages = article.images;
  if (!DRY && article.text !== text) await writeFile(path, article.text.replace(/\n*$/, '\n'));
}

/* Copy over only what was actually measured. */
function fill(d, shape) {
  if (shape.dims) d.dims = shape.dims;
  if (shape.palette && shape.palette.length) d.palette = shape.palette;
  if (shape.blur) d.blur = shape.blur;
}

/* A YouTube entry stores only the video id. Your title stays; the
   video's own title, channel, description and keywords go in
   `derived`, where search and the tagger can read them. */
async function enrichVideo(entry) {
  const d = entry.derived;
  const v = await readYouTube(entry.youtubeId);
  if (v.unreachable) {
    console.log(`  unreachable (${v.error}), will retry`);
    return v;
  }
  if (v.dead) {
    d.dead = true;
    console.log('  dead: removed from YouTube');
    return v;
  }
  delete d.dead;
  if (!v.ok) {
    if (v.status) console.log(`  not viewable (HTTP ${v.status})`);
    return v;
  }
  d.site = 'youtube.com';
  d.kind = 'video';
  if (v.title && v.title !== entry.title) d.originalTitle = v.title;
  if (v.channel) d.author = v.channel;
  if (v.description && !d.summary) d.summary = v.description;
  if (v.keywords.length) d.keywords = v.keywords;
  if (v.category) d.category = v.category;
  console.log(`  ${v.title} · ${v.channel}${v.category ? ' · ' + v.category : ''}`);
  return { text: [v.title, v.description, v.keywords.join(', ')].filter(Boolean).join('. ') };
}

/* An article's pictures, kept with its text: each is fetched once,
   saved as webp under uploads/content/<id>/ and the markdown pointed
   at the copy. A picture that will not come is dropped rather than
   left as a link — the reader would otherwise fetch it from the
   original site (which then sees you reading) every time. */
const MAX_IMAGES = 30;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;   /* per article, after webp */

async function archiveImages(entry, markdown, urls, key = entry.id) {
  const dir = join(UPLOADS, 'content', key);
  const local = new Map();
  let bytes = 0;
  for (const url of urls.slice(0, MAX_IMAGES)) {
    if (bytes > MAX_IMAGE_BYTES) break;
    const dest = join(dir, String(local.size + 1).padStart(2, '0'));
    if (DRY) { local.set(url, rel(dest + '.webp')); continue; }
    const got = await media.archiveImage(url, dest);
    if (!got.ok) { console.log(`  ~ picture skipped (${got.error}): ${url.slice(0, 80)}`); continue; }
    bytes += got.bytes;
    local.set(url, rel(got.path));
  }
  /* Point kept pictures at their copy; drop the rest, and the
     caption line that follows a dropped one. */
  const out = [];
  let dropCaption = false;
  for (const line of markdown.split('\n')) {
    const m = line.match(/^!\[([^\]]*)\]\((.+)\)$/);
    if (m) {
      dropCaption = !local.has(m[2]);
      if (!dropCaption) out.push(`![${m[1]}](${local.get(m[2])})`);
      continue;
    }
    if (dropCaption && /^> /.test(line)) { dropCaption = false; continue; }
    if (line.trim()) dropCaption = false;
    out.push(line);
  }
  const text = out.join('\n');
  if (local.size) console.log(`  pictures  ${local.size} archived (${Math.round(bytes / 1024)} KB)`);
  return { text: text.replace(/\n{3,}/g, '\n\n'), images: local.size };
}

/* An article card's picture follows what the page offers now
   (page.mjs picks it: the page's own og:image, else its first
   picture, else none). `heroFrom` remembers the source, so a card
   that got a site's logo before this rule gets its real picture —
   or loses the logo — the next time it is enriched. The new file
   lands before the old is removed, so a failed download changes
   nothing. */
const MIN_HERO_WIDTH = 200;

async function setHero(entry, want) {
  const d = entry.derived;
  const have = isLocal(d.hero) ? d.hero : '';
  if (have && d.heroFrom === want) return;
  if (!have && !want) return;

  if (!want) {
    console.log('  hero      removed (the page has no picture of its own)');
    await dropHero(d, have);
    return;
  }

  const got = await media.download(want, join(UPLOADS, 'hero'), entry.id);
  if (!got.ok) { console.log(`  ~ hero failed (${got.error})`); return; }
  const shape = await media.describe(got.buffer);
  if (!shape.dims || shape.dims[0] < MIN_HERO_WIDTH) {
    console.log('  hero      too small, none used');
    /* The download may have landed on the old file's name; either way
       neither is kept. */
    if (!DRY && rel(got.path) !== have) await rm(got.path, { force: true });
    await dropHero(d, have);
    return;
  }
  const next = rel(got.path);
  /* Old derivatives would be kept as current by derivatives(). */
  await removeHeroFiles(have, next);
  for (const w of [640, 1280]) await rm(got.path.replace(/\.[^.]+$/, '') + `@${w}.webp`, { force: true });
  d.hero = next;
  d.heroFrom = want;
  delete d.srcset;
  fill(d, shape);
  if (!DRY) d.srcset = await media.derivatives(got.buffer, got.path);
  if (have) console.log(`  hero      replaced (${want.slice(0, 70)})`);
}

async function dropHero(d, have) {
  await removeHeroFiles(have, '');
  for (const k of ['hero', 'heroFrom', 'srcset', 'dims', 'palette', 'blur']) delete d[k];
}

/* The old picture and its webp sizes, unless `keep` is the same file. */
async function removeHeroFiles(have, keep) {
  if (DRY || !have || have === keep) return;
  const abs = join(ROOT, have.replace(/^\//, ''));
  const base = abs.replace(/\.[^.]+$/, '');
  await Promise.all([abs, `${base}@640.webp`, `${base}@1280.webp`].map((p) => rm(p, { force: true })));
}

function isLocal(path) {
  return !!path && path.indexOf('/uploads/') === 0;
}

/* Returns what vision saw (or null), for the tagging pass. */
async function enrichImage(entry) {
  const d = entry.derived;
  let buffer = null;
  let localPath = null;

  if (/^https?:/i.test(entry.src || '')) {
    /* Saved by url: bring the picture into the repo, so the archive
       outlives the server it came from. */
    const got = await media.download(entry.src, UPLOADS, entry.id);
    if (got.ok) {
      d.fetchedFrom = entry.src;   /* so the same address saved again is the same entry */
      entry.src = rel(got.path);
      buffer = got.buffer;
      localPath = got.path;
    }
  } else if (entry.src) {
    localPath = join(ROOT, entry.src.replace(/^\//, ''));
    buffer = await media.readUpload(entry, ROOT);
  }
  if (!buffer) return null;

  if (!d.dims || !(d.palette || []).length || !d.blur) fill(d, await media.describe(buffer));

  if (!d.ocr) {
    const text = await media.ocr(buffer);
    if (text) {
      d.ocr = text;
      console.log(`  ocr: ${clean(text, 60)}`);
    }
  }
  if (!DRY && localPath) d.srcset = await media.derivatives(buffer, localPath);

  if (!VISION) return null;
  const seen = await vision.look(buffer, vocabulary);
  if (!seen) return null;
  const kind = vision.pickKind(seen);
  /* Only ever an image kind. Unsure means plain `image`, so a rerun
     with a stricter threshold can take a guess back. */
  if (kind !== 'image' && Schema.IMAGE_KINDS[kind]) d.kind = kind;
  else if (!d.kind || Schema.IMAGE_KINDS[d.kind]) delete d.kind;
  const top = seen.kinds[0];
  console.log(`  vision: ${kind} (best ${top.kind} ${top.score.toFixed(2)})`);
  return seen;
}

async function enrichPdf(entry) {
  const d = entry.derived;
  const buffer = await media.readUpload(entry, ROOT);
  if (!buffer) return null;

  const pdfjs = await optional('pdfjs-dist/legacy/build/pdf.mjs');
  if (!pdfjs) return null;

  try {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise;
    let text = '';
    for (let i = 1; i <= Math.min(doc.numPages, 40); i++) {
      const content = await (await doc.getPage(i)).getTextContent();
      text += content.items.map((it) => it.str).join(' ') + '\n';
    }
    text = text.replace(/\s+/g, ' ').trim();
    d.words = countWords(text);
    return { text };
  } catch (err) {
    console.warn('  ~ pdf failed:', err.message);
    return null;
  }
}

/* ================================================================
   the run
   ================================================================ */

async function main() {
  const snapshot = await readArchive(ROOT);
  if (!snapshot.files.size) throw new Error('entries.json is missing');
  const entries = snapshot.rows;
  entries.forEach((e, i) => Schema.normalise(e, i));

  /* The vault's other files first, so what they add is enriched in
     this same run. ARCHIVE_TEXT is set only for private repos. */
  const fromInbox = ARCHIVE_TEXT ? await ingestInbox(entries, { root: ROOT, dry: DRY }) : 0;
  const notes = await syncNotes(entries, { root: ROOT, dry: DRY, makeEntries: ARCHIVE_TEXT });
  if (fromInbox) console.log(`inbox     ${fromInbox} new`);

  /* With vision on, images it has never looked at are due too. No
     ENRICH_VERSION bump: turning vision on should not redo the rest. */
  const unseen = (e) => VISION && Schema.layoutOf(e) === 'image' && !(e.derived && e.derived.visionAt);
  /* Articles archived before pictures were kept: fetch them once more
     for their pictures (contentImages records that it happened). */
  const textOnly = (e) => ARCHIVE_TEXT && e.derived && e.derived.content && e.derived.contentImages == null;
  /* (A browser copy lands with contentImages unset too, so the same
     check brings its pictures home.) */
  /* Article cards whose picture predates the hero rule (no heroFrom):
     look once more, so a site's logo gives way to the article's own. */
  const oldHero = (e) => Schema.layoutOf(e) === 'article' && e.derived && isLocal(e.derived.hero) && e.derived.heroFrom == null;
  /* Pages read before every page was archived (only long reads
     were): read once more for their text and pictures. noText says
     it was tried and there was nothing to keep. */
  const unarchived = (e) => {
    const d = e.derived;
    const layout = Schema.layoutOf(e);
    return ARCHIVE_TEXT && d && d.enrichedAt && !d.content && !d.noText && !d.dead && e.url &&
      (layout === 'link' || layout === 'article') && !SOCIAL[e.source];
  };
  /* Anything due for its own sake; the rest are here only for the
     pages they link to, and get just those read. No ENRICH_VERSION
     bump: reading links should not redo everything else. */
  const due = (e) => ALL || Schema.needsEnrichment(e) || unseen(e) || textOnly(e) || oldHero(e) || unarchived(e);
  /* With a key, everything gets a name, and what is photographed or
     filmed gets a look, once (namedAt, lookAt). Their own check, like
     links: naming should not redo everything else. NAME_CAP a run, so
     a big archive is named over a few runs, not in one long one. */
  const unnamed = (e) => ai.available() && !(e.derived && e.derived.namedAt);
  const unlooked = (e) => !(e.derived && e.derived.lookAt) && ai.canLook(e);
  const wantsModel = (e) => !e.__deleted && (unnamed(e) || unlooked(e));
  const first = MISSING
    ? entries.filter((e) => !(e.derived && e.derived.summary))
    : entries.filter((e) => due(e) || wantsLinks(e));
  const inFirst = new Set(first);
  const naming = MISSING ? [] : entries.filter((e) => !inFirst.has(e) && wantsModel(e));
  const todo = first.concat(naming.slice(0, NAME_CAP)).slice(0, LIMIT);
  vocabulary = [...new Set(entries.flatMap((e) => e.tags || []))].sort();

  console.log(`archive   ${ROOT}`);
  console.log(`entries   ${entries.length}`);
  console.log(`to enrich ${todo.length}${ALL ? ' (--all)' : MISSING ? ' (no summary yet)' : ''}`);
  if (naming.length) {
    console.log(`to name   ${Math.min(naming.length, NAME_CAP)} for a name or a look` +
      (naming.length > NAME_CAP ? `, ${naming.length - NAME_CAP} on later runs` : ''));
  }
  /* CI keeps this run's inputs open while names are left to give. */
  if (process.env.CLOSET_NAME_LEFT && !DRY) {
    await writeFile(process.env.CLOSET_NAME_LEFT, String(Math.max(0, naming.length - NAME_CAP)));
  }
  console.log(`tags      ${ai.available() ? 'model ' + ai.model : 'local (embeddings)'}`);
  console.log(`vision    ${VISION ? 'on (model ' + vision.model + ')' : 'off'}`);
  console.log(`text      ${ARCHIVE_TEXT ? 'archived to content/' : 'not archived'}`);
  /* Copies a person asked for (`keep`) that CI cannot make: video on
     a site, a post behind a login. Listed so the wait is visible. */
  const waiting = entries.filter((e) => e.keep && Schema.copyState(e) === 'keeping' && !/^https?:/i.test(e.src || ''));
  if (waiting.length) {
    const hosts = {};
    for (const e of waiting) {
      const h = e.youtubeId ? 'youtube.com' : (e.url || '').replace(/^https?:\/\/(www\.)?/i, '').split('/')[0];
      hosts[h] = (hosts[h] || 0) + 1;
    }
    console.log(`keeping   ${waiting.length} asked for, not copied here: ` +
      Object.entries(hosts).map(([h, n]) => `${h} ${n}`).join(' · '));
  }
  if (DRY) console.log('mode      dry run');
  console.log('');

  if (!todo.length) {
    console.log('nothing to enrich');
    await finish(entries, snapshot, notes);
    return;
  }

  const jobs = [];
  /* Four at a time: hides latency without hammering any one host. */
  await pool(todo, 4, async (entry) => {
    const kind = Schema.kindOf(entry);
    const layout = Schema.layoutOf(entry);
    console.log(`· ${entry.id} (${layout}/${kind})`);
    let page = null;
    let seen = null;
    /* Here only for vision or pictures, not because it is stale. */
    const visionOnly = !ALL && !Schema.needsEnrichment(entry);
    if (!MISSING && !due(entry)) {
      if (wantsLinks(entry)) {
        try { await enrichLinks(entry); }
        catch (err) { console.warn(`  ! ${entry.id} links: ${err.message}`); }
      }
      /* Here for a name or a look: the model only, nothing fetched,
         its tags and stamps left as they are. */
      if (wantsModel(entry)) jobs.push({ entry, page: null, seen: null, visionOnly: true, nameOnly: true });
      return;
    }
    try {
      if (layout === 'youtube' && entry.youtubeId) page = await enrichVideo(entry);
      /* An X or Instagram post brought in by the extension already
         carries its words and media; both sites answer a fetch from
         here with a login wall. */
      else if (entry.url && layout !== 'image' && !SOCIAL[entry.source]) page = await enrichLink(entry);
      if (layout === 'image') seen = await enrichImage(entry);
      if (layout === 'pdf') page = (await enrichPdf(entry)) || page;
      if (layout === 'video' && /^https?:/i.test(entry.src || '')) page = (await pullVideo(entry)) || page;
      if (wantsLinks(entry)) await enrichLinks(entry);
    } catch (err) {
      console.warn(`  ! ${entry.id}: ${err.message}`);
    }
    jobs.push({ entry, page, seen, visionOnly });
  });

  /* Vectors for the whole archive: search needs them all, and the
     tagger learns from the entries you tagged yourself. */
  const vectors = await embed.embed(entries.map((e) => embed.textFor(e)));

  /* Summaries from the model when there is a key. Tags from the local
     tagger, which knows how you tag; the model's guesses only fill in
     where it found nothing (lib/ai.mjs says why). For a picture vision
     looked at, CLIP may add a tag it is clearly sure of. */
  const byModel = await ai.describeAll(jobs, vocabulary);
  /* Named only: its suggestions are not this run's business. */
  const ids = new Set(jobs.filter((j) => !j.nameOnly).map((j) => j.entry.id));
  const gloss = vectors ? await tags.loadGlossary(ROOT) : new Map();
  const local = tags.suggest(entries, vectors, ids, tags.PARAMS, gloss);
  const seenBy = new Map(jobs.filter((j) => j.seen).map((j) => [j.entry.id, j.seen]));
  let byVision = 0;
  let filled = 0;
  ids.forEach((id) => {
    const entry = entries.find((e) => e.id === id);
    let list = local.get(id) || [];
    /* Blank means untagged and the local tagger stuck. An entry you
       tagged yourself, with nothing more to suggest, is not blank. */
    if (!list.length && !(entry.tags || []).length && (byModel.get(id) || []).length) {
      list = byModel.get(id);
      filled++;
    }
    const seen = seenBy.get(id);
    if (seen) {
      const both = vision.combine(list, vision.pickTags(seen, entry), entry);
      const added = both.filter((t) => !list.includes(t));
      if (added.length) {
        byVision++;
        console.log(`  ${id}: vision adds ${added.join(', ')}`);
      }
      list = both;
    }
    entry.derived.autoTags = list;
  });
  console.log(`\ntagged    ${ids.size - filled} locally, ${filled} filled in by the model` +
    (VISION ? `, ${byVision} helped by vision` : ''));
  if (byModel.size) console.log(`summaries ${byModel.size} by model`);
  const spent = ai.usage();
  if (spent.calls) {
    console.log(`model     ${spent.model}: ${spent.calls} calls, ${spent.pictures} pictures, ${spent.input} in / ${spent.output} out tokens` +
      (spent.cost != null ? `, about $${spent.cost.toFixed(4)}` : ''));
  }

  /* Whatever wrote them, and whenever: a suggestion the owner has
     since accepted or dismissed is not a suggestion any more. Runs
     over every entry, not just this run's, so a dismissal sticks in
     the file and not only in the browser. */
  let scrubbed = 0;
  for (const entry of entries) {
    const auto = entry.derived.autoTags;
    if (!Array.isArray(auto) || !auto.length) continue;
    const no = excludedTags(entry);
    const kept = auto.filter((t) => !no.has(t));
    if (kept.length !== auto.length) { entry.derived.autoTags = kept; scrubbed++; }
  }
  if (scrubbed) console.log(`scrubbed  accepted/dismissed suggestions from ${scrubbed}`);

  /* Stamp. An unreachable entry keeps its old version so the next
     run tries again rather than writing it off. */
  const stamp = nowIso();
  let deferred = 0;
  for (const { entry, page, seen, visionOnly } of jobs) {
    if (page && page.unreachable) { deferred++; continue; }
    if (seen) entry.derived.visionAt = stamp;
    /* Picked up only for vision, which could not look (model or file
       missing): leave it as it was rather than churn the file. */
    if (visionOnly && !seen) continue;
    entry.derived.enrichedAt = stamp;
    entry.derived.enrichVersion = Schema.ENRICH_VERSION;
  }
  if (deferred) console.log(`deferred  ${deferred} unreachable`);
  /* CI keeps this run's inputs open for a retry when links failed. */
  if (process.env.CLOSET_DEFERRED_FILE && !DRY) await writeFile(process.env.CLOSET_DEFERRED_FILE, String(deferred));

  await media.closeOcr();

  if (DRY) {
    console.log('\ndry run, nothing written');
    return;
  }

  if (vectors) {
    const vec = await embed.writeIndex(entries, vectors, INDEX);
    console.log(`vectors   ${vec.count} × ${vec.dim} (${Math.round(vec.bytes / 1024)} KB)`);
  }

  await finish(entries, snapshot, notes, jobs.length);
}

/* The word and note indexes, then entries.json if anything changed. */
async function finish(entries, snapshot, notes, enriched = 0) {
  const idx = await writeIndexes(entries, notes, { root: ROOT, dry: DRY, privateRepo: ARCHIVE_TEXT });
  idx.wrote.forEach((w) => console.log('index     ' + w));
  if (DRY) return;
  const changes = Archive.plan(snapshot, entries.map(Schema.compact));
  if (!changes.length) {
    console.log('\narchive unchanged');
    return;
  }
  await writeArchive(ROOT, changes);
  console.log('\nwrote ' + changes.length + ' archive file(s) (' + enriched + ' enriched)');
}

/* onnxruntime and tesseract keep native threads alive after their
   work, and node will not exit while they are open. */
main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
