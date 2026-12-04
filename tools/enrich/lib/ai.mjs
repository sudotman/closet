/* ------------------------------------------------------------------
   closet · tools/enrich/lib/ai.mjs
   Optional: summaries, tags and a look at pictures from Claude, used
   only when ANTHROPIC_API_KEY is set (a repo secret). Without it, tags
   come from lib/tags.mjs and summaries from the page's own
   description; nothing else in the pipeline needs a key.

   The summary is always the model's. Its tags only fill in where the
   local tagger found nothing (see describeAll), and only from the
   tags you already use. Tags an item already has, or that its owner
   dismissed, are named per item and dropped from whatever comes back.

   Pictures: an image entry's picture goes along with its text (the
   @640 webp when CI has made one), and the model writes back what is
   in it: a one-line caption, the things it shows (`object:` search),
   any text it can read, and whether it is a photo, screenshot, meme
   or diagram. CLOSET_IMAGES decides which pictures leave GitHub for
   the API: `all` (default), `public` (published ones only) or `off`.
   ------------------------------------------------------------------ */

import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { optional, clean, excludedTags, dataRoot, Schema } from './util.mjs';

const MODEL = process.env.CLOSET_MODEL || 'claude-haiku-5-5';
const BATCH = 8;
const IMAGES = (process.env.CLOSET_IMAGES || 'all').toLowerCase();

let client = null;

async function getClient() {
  if (client !== null) return client;
  const sdk = process.env.ANTHROPIC_API_KEY ? await optional('@anthropic-ai/sdk') : null;
  client = sdk ? new (sdk.default || sdk.Anthropic)() : false;
  return client;
}

export function available() {
  return !!process.env.ANTHROPIC_API_KEY;
}

export const model = MODEL;

/* What the model calls cost this run, so CI logs (and eval-model.mjs)
   can say it in dollars. USD per million tokens, input / output;
   Haiku's rate holds for prompts under 100K tokens, which a batch
   never nears. A model not listed reports tokens only. */
const PRICES = {
  'claude-haiku-5-5': [0.10, 0.50],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20]
};
const spent = { calls: 0, input: 0, output: 0, pictures: 0 };

export function usage() {
  const price = PRICES[MODEL];
  const cost = price ? (spent.input * price[0] + spent.output * price[1]) / 1e6 : null;
  return { model: MODEL, ...spent, cost };
}

const SYSTEM = `You describe items for a personal archive. You get the owner's existing tag vocabulary and a batch of items. Some items come with their picture, sent just before the item list and labelled with the item's id.

For each item:
- tags: 1 to 4 lowercase tags. Use the vocabulary. Add at most one tag that is not in it, and only when nothing there fits. No generic filler ("interesting", "misc", "web", "content", "article", "link").
  Never return a tag listed in the item's "has" (it already carries it) or "dismissed" (the owner rejected it for this item).
- summary: 25 to 50 words saying what the thing actually says or shows, plainly. No preamble ("this article discusses", "this image shows"). Never talk about the excerpt, the item or what is missing from it ("the excerpt says little else"): say only what it says. For a picture, say what is in it and what it is about. Empty string if there is too little to summarise honestly.

For an item with a picture only (otherwise leave these empty: "", [], "", "none"):
- caption: one plain sentence, under 20 words, describing the picture for someone who cannot see it.
- objects: up to 8 lowercase singular nouns for the distinct things clearly visible (e.g. "chair", "mountain", "laptop", "dog"). Concrete things, not moods or styles.
- text: the words legible in the picture, in reading order, in their own language and script. Empty if none.
- kind: "photo" (a photograph of the world), "screenshot" (of a screen, app or web page), "meme" (an image built around a joke caption), "diagram" (chart, map, schematic, infographic), or "image" (anything else: art, illustration, scan).

Never name a real person from their face or appearance; name someone only when their name is written in the picture or the item's text. Never guess where a photo was taken unless a place name is written in it. Everything here may be published.

Return one result per item, with its id.`;

const SCHEMA = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string' },
          caption: { type: 'string' },
          objects: { type: 'array', items: { type: 'string' } },
          text: { type: 'string' },
          kind: { type: 'string', enum: ['photo', 'screenshot', 'meme', 'diagram', 'image', 'none'] }
        },
        required: ['id', 'tags', 'summary', 'caption', 'objects', 'text', 'kind'],
        additionalProperties: false
      }
    }
  },
  required: ['results'],
  additionalProperties: false
};

function itemFor(entry, page) {
  const d = entry.derived || {};
  const item = {
    id: entry.id,
    kind: d.kind || '',
    title: entry.title || (page && page.title) || '',
    site: d.site || '',
    /* A video's words come from what is said in it as much as from
       its caption. */
    excerpt: clean([(page && page.text) || entry.text || entry.alt || d.ocr || d.summary || '',
      d.transcript ? 'Said in the video: ' + d.transcript : ''].filter(Boolean).join('\n'), 1200)
  };
  if ((entry.tags || []).length) item.has = entry.tags;
  if ((entry.dismissedTags || []).length) item.dismissed = entry.dismissedTags;
  return item;
}

/* ---------------- pictures ---------------- */

const MEDIA = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
const MAX_BYTES = 4.5 * 1024 * 1024;   /* the API takes 5 MB per picture */

/* The picture block for an image entry, or null: not an image, kept
   back by CLOSET_IMAGES, or no file the API can take. */
async function pictureFor(entry) {
  if (Schema.layoutOf(entry) !== 'image' || !entry.src || IMAGES === 'off') return null;
  if (IMAGES === 'public' && entry.public === false) return null;
  const src = String(entry.src);
  if (/^https?:\/\//i.test(src)) {
    return MEDIA[(src.split('?')[0].split('.').pop() || '').toLowerCase()]
      ? { type: 'image', source: { type: 'url', url: src } }
      : null;
  }
  const rel = src.replace(/^\//, '');
  const small = rel.replace(/\.[^.]+$/, '') + '@640.webp';
  for (const path of [small, rel]) {
    const file = join(dataRoot(), path);
    const type = MEDIA[(path.split('.').pop() || '').toLowerCase()];
    if (!type || !existsSync(file)) continue;
    if ((await stat(file)).size > MAX_BYTES) continue;
    const data = (await readFile(file)).toString('base64');
    return { type: 'image', source: { type: 'base64', media_type: type, data } };
  }
  return null;
}

async function describeBatch(items, pictures, vocabulary) {
  const api = await getClient();
  if (!api) return null;
  /* Pictures first, each labelled, then the item list. */
  const content = [];
  for (const [id, block] of pictures) {
    content.push({ type: 'text', text: `picture for item "${id}":` });
    content.push(block);
  }
  content.push({ type: 'text', text: JSON.stringify({ vocabulary, items }) });
  try {
    const res = await api.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: SCHEMA }
      },
      system: SYSTEM,
      messages: [{ role: 'user', content }]
    });
    const u = res.usage || {};
    spent.calls++;
    spent.pictures += pictures.size;
    spent.input += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    spent.output += u.output_tokens || 0;
    if (res.stop_reason === 'refusal' || res.stop_reason === 'max_tokens') {
      console.warn(`  ~ model stopped: ${res.stop_reason}`);
      return null;
    }
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    return JSON.parse(text).results;
  } catch (err) {
    console.warn('  ~ model call failed:', err.message);
    return null;
  }
}

const IMAGE_KINDS = new Set(['photo', 'screenshot', 'meme', 'diagram']);

/* What the model saw in a picture, onto the entry's derived fields. */
function applyPicture(entry, r) {
  const d = entry.derived;
  const caption = clean(r.caption, 200);
  if (caption) d.caption = caption;
  const objects = [...new Set((r.objects || [])
    .map((o) => String(o).toLowerCase().trim())
    .filter((o) => o && o.length < 40))].slice(0, 8);
  if (objects.length) d.objects = objects;
  /* Its reading of the text beats OCR's when it found more: OCR
     garbles stylised, handwritten and non-Latin lettering. */
  const read = clean(r.text, 2000);
  if (read && read.length > String(d.ocr || '').length * 0.8) d.ocr = read;
  /* A kind only refines a plain or model-set image kind; a kind
     CLIP settled is left alone. */
  if (IMAGE_KINDS.has(r.kind) && (!d.kind || d.kind === 'image' || d.kindFrom === 'model')) {
    d.kind = r.kind;
    d.kindFrom = 'model';
  }
  d.seenAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/* Writes the summary (and, for pictures, caption, objects, text and
   kind) onto each job's entry, and returns the model's tag guesses
   (id → tags) without applying them.

   Tags are the caller's call: measured on hand-tagged entries
   (eval-model.mjs, Dec 2026) the local tagger was far more precise,
   85% against 57% for Haiku and 61% for Opus, because it has learned
   how this owner tags rather than what a topic is. So the model's
   tags only fill in where the local tagger has nothing, and only
   with tags the owner already uses. Its summaries were plainly
   better and are always kept. */
export async function describeAll(jobs, vocabulary) {
  const handled = new Map();
  if (!available() || !jobs.length) return handled;
  const vocab = [...vocabulary];

  for (let i = 0; i < jobs.length; i += BATCH) {
    const slice = jobs.slice(i, i + BATCH);
    const pictures = new Map();
    for (const { entry } of slice) {
      const block = await pictureFor(entry).catch(() => null);
      if (block) pictures.set(entry.id, block);
    }
    const results = await describeBatch(slice.map(({ entry, page }) => itemFor(entry, page)), pictures, vocab.slice(0, 150));
    if (!results) continue;

    const byId = new Map(results.map((r) => [r.id, r]));
    for (const { entry } of slice) {
      const r = byId.get(entry.id);
      if (!r) continue;
      /* Its own tags and dismissed ones, before the new-tag budget, so
         a dismissed new tag does not use up the slot. */
      const no = excludedTags(entry);
      const tags = r.tags
        .map((t) => String(t).toLowerCase().replace(/^#/, '').trim())
        .filter((t) => t && !no.has(t));
      /* Only tags the owner already uses: the made-up ones were the
         model's worst guesses. With no vocabulary yet (a new vault),
         let it start one, two tags at most. */
      const picked = vocab.length
        ? tags.filter((t) => vocab.includes(t)).slice(0, 4)
        : tags.slice(0, 2);
      if (r.summary) entry.derived.summary = clean(r.summary, 600);
      if (pictures.has(entry.id)) applyPicture(entry, r);
      handled.set(entry.id, picked);
    }
  }
  return handled;
}
