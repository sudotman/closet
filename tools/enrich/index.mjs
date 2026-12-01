#!/usr/bin/env node
/* ------------------------------------------------------------------
   closet · tools/enrich/index.mjs
   The half of enrichment that needs a network: run by
   .github/workflows/enrich.yml after entries.json changes, and
   commits what it found.

     node index.mjs            enrich entries behind ENRICH_VERSION
     node index.mjs --all      redo everything
     node index.mjs --dry      report, write nothing
     node index.mjs --limit 5  stop after five entries

   Environment:
     CLOSET_ROOT          the archive to work on (default: this repo)
     CLOSET_ARCHIVE_TEXT  "true" to keep a copy of each article's text
                          in content/. The workflow sets it only for
                          private repositories: republishing other
                          people's articles on a public site is not
                          ours to do.
     ANTHROPIC_API_KEY    optional; better tags and summaries
     CLOSET_VISION        "true" to look at images with CLIP
                          (lib/vision.mjs): photo / screenshot / meme /
                          diagram, and tag candidates. Images it has
                          not looked at yet (no derived.visionAt) are
                          picked up even when otherwise current.
     CLOSET_VISION_MODEL  default Xenova/clip-vit-base-patch32

   What CI may change: `derived`, an `image` entry's remote `src`
   (pulled into uploads/), and a title that capture guessed from the
   url. Never `type`, never anything a person wrote.
   ------------------------------------------------------------------ */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { optional, pool, clean, countWords, nowIso, excludedTags, CODE_ROOT, dataRoot } from './lib/util.mjs';
import { readPage } from './lib/page.mjs';
import { readYouTube } from './lib/video.mjs';
import * as media from './lib/media.mjs';
import * as ai from './lib/ai.mjs';
import * as embed from './lib/embed.mjs';
import * as tags from './lib/tags.mjs';
import * as vision from './lib/vision.mjs';

const require = createRequire(import.meta.url);
const Schema = require(join(CODE_ROOT, 'lib', 'schema.js'));
require(join(CODE_ROOT, 'lib', 'blurhash.js'));
const Local = require(join(CODE_ROOT, 'lib', 'enrich-local.js'));

const ROOT = dataRoot();
const ENTRIES = join(ROOT, 'entries.json');
const UPLOADS = join(ROOT, 'uploads');
const CONTENT = join(ROOT, 'content');
const INDEX = join(ROOT, 'index');

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const ALL = argv.includes('--all');
const LIMIT = (() => {
  const i = argv.indexOf('--limit');
  return i >= 0 ? Number(argv[i + 1]) || Infinity : Infinity;
})();
const ARCHIVE_TEXT = process.env.CLOSET_ARCHIVE_TEXT === 'true';
const VISION = vision.enabled();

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
  const page = await readPage(entry.url);

  if (page.unreachable) {
    console.log(`  unreachable (${page.error}), will retry`);
    return page;
  }
  if (page.dead) {
    d.dead = true;
    console.log(`  dead: HTTP ${page.status}`);
    return page;
  }
  delete d.dead;
  if (!page.ok) return page;

  if (page.site) d.site = page.site;

  /* A note citing a link, or a quote, is not about that page. */
  if (entry.type !== 'link' && entry.type !== 'article') return page;

  if (page.kind && Schema.LINK_KINDS[page.kind]) d.kind = page.kind;
  if (page.author) d.author = page.author;
  if (page.lang) d.lang = page.lang;
  if (page.price) d.price = page.price;
  if (page.words) d.words = page.words;
  if (page.summary && !d.summary) d.summary = clean(page.summary, 400);
  if (page.title && guessedTitle(entry)) entry.title = clean(page.title, 140);
  else if (page.title && clean(page.title, 140) !== entry.title) d.originalTitle = clean(page.title, 140);

  if (ARCHIVE_TEXT && page.text && page.words > 200) {
    const path = join(CONTENT, `${entry.id}.md`);
    const body = [
      `# ${entry.title || page.title || entry.id}`,
      '',
      `> Archived from ${page.canonical} on ${nowIso().slice(0, 10)}`,
      page.author ? `> by ${page.author}` : '',
      '',
      page.text
    ].join('\n');
    if (!DRY) {
      await mkdir(CONTENT, { recursive: true });
      await writeFile(path, body + '\n');
    }
    d.content = rel(path);
  }

  /* Hero image and favicon only for the card that draws them. */
  if (entry.type === 'article') {
    if (page.hero && !isLocal(d.hero)) {
      const got = await media.download(page.hero, join(UPLOADS, 'hero'), entry.id);
      if (got.ok) {
        d.hero = rel(got.path);
        fill(d, await media.describe(got.buffer));
        if (!DRY) d.srcset = await media.derivatives(got.buffer, got.path);
      } else {
        console.log(`  ~ hero failed (${got.error})`);
      }
    }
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
      entry.src = rel(got.path);
      buffer = got.buffer;
      localPath = got.path;
    }
  } else if (entry.src) {
    localPath = join(ROOT, entry.src.replace(/^\//, ''));
    if (existsSync(localPath)) buffer = await readFile(localPath);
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
  const path = entry.src ? join(ROOT, entry.src.replace(/^\//, '')) : null;
  if (!path || !existsSync(path)) return null;

  const pdfjs = await optional('pdfjs-dist/legacy/build/pdf.mjs');
  if (!pdfjs) return null;

  try {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await readFile(path)), useSystemFonts: true }).promise;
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
  const raw = await readFile(ENTRIES, 'utf8');
  const parsed = JSON.parse(raw);
  const entries = Array.isArray(parsed) ? parsed : parsed.root || [];
  entries.forEach((e, i) => Schema.normalise(e, i));

  /* With vision on, images it has never looked at are due too. No
     ENRICH_VERSION bump: turning vision on should not redo the rest. */
  const unseen = (e) => VISION && e.type === 'image' && !(e.derived && e.derived.visionAt);
  const todo = entries.filter((e) => ALL || Schema.needsEnrichment(e) || unseen(e)).slice(0, LIMIT);
  vocabulary = [...new Set(entries.flatMap((e) => e.tags || []))].sort();

  console.log(`archive   ${ROOT}`);
  console.log(`entries   ${entries.length}`);
  console.log(`to enrich ${todo.length}${ALL ? ' (--all)' : ''}`);
  console.log(`tags      ${ai.available() ? 'model ' + ai.model : 'local (embeddings)'}`);
  console.log(`vision    ${VISION ? 'on (model ' + vision.model + ')' : 'off'}`);
  console.log(`text      ${ARCHIVE_TEXT ? 'archived to content/' : 'not archived'}`);
  if (DRY) console.log('mode      dry run');
  console.log('');

  if (!todo.length) {
    console.log('nothing to do');
    return;
  }

  const jobs = [];
  /* Four at a time: hides latency without hammering any one host. */
  await pool(todo, 4, async (entry) => {
    const kind = Schema.kindOf(entry);
    console.log(`· ${entry.id} (${entry.type}/${kind})`);
    let page = null;
    let seen = null;
    /* Here only for vision, not because it is stale. */
    const visionOnly = !ALL && !Schema.needsEnrichment(entry);
    try {
      if (entry.type === 'youtube' && entry.youtubeId) page = await enrichVideo(entry);
      else if (entry.url && entry.type !== 'image') page = await enrichLink(entry);
      if (entry.type === 'image') seen = await enrichImage(entry);
      if (entry.type === 'pdf') page = (await enrichPdf(entry)) || page;
    } catch (err) {
      console.warn(`  ! ${entry.id}: ${err.message}`);
    }
    jobs.push({ entry, page, seen, visionOnly });
  });

  /* Vectors for the whole archive: search needs them all, and the
     tagger learns from the entries you tagged yourself. */
  const vectors = await embed.embed(entries.map((e) => embed.textFor(e)));

  /* Tags and summaries: the model when there is a key, the local
     tagger for whatever it did not handle. For a picture vision
     looked at, CLIP may add a tag it is clearly sure of. */
  const byModel = await ai.describeAll(jobs, vocabulary);
  const rest = new Set(jobs.map((j) => j.entry.id).filter((id) => !byModel.has(id)));
  const gloss = vectors ? await tags.loadGlossary(ROOT) : new Map();
  const local = tags.suggest(entries, vectors, rest, tags.PARAMS, gloss);
  const seenBy = new Map(jobs.filter((j) => j.seen).map((j) => [j.entry.id, j.seen]));
  let byVision = 0;
  local.forEach((list, id) => {
    const entry = entries.find((e) => e.id === id);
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
  console.log(`\ntagged    ${byModel.size} by model, ${local.size} locally` +
    (VISION ? `, ${byVision} helped by vision` : ''));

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

  await media.closeOcr();

  if (DRY) {
    console.log('\ndry run, nothing written');
    return;
  }

  if (vectors) {
    const vec = await embed.writeIndex(entries, vectors, INDEX);
    console.log(`vectors   ${vec.count} × ${vec.dim} (${Math.round(vec.bytes / 1024)} KB)`);
  }

  const rows = entries.map(Schema.compact);
  const text = JSON.stringify(Array.isArray(parsed) ? rows : { ...parsed, root: rows }, null, 2) + '\n';
  if (text === raw) {
    console.log('\nentries.json unchanged');
    return;
  }
  await writeFile(ENTRIES, text);
  console.log(`\nwrote entries.json (${jobs.length} enriched)`);
}

/* onnxruntime and tesseract keep native threads alive after their
   work, and node will not exit while they are open. */
main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
