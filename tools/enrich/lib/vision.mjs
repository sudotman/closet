/* ------------------------------------------------------------------
   closet · tools/enrich/lib/vision.mjs
   Optional (Phase 7): look at a picture with CLIP, run locally on the
   runner through transformers.js. Off unless CLOSET_VISION=true; the
   model is ~150 MB quantised, cached by the workflow like the text one.

   Two questions per image entry:

     kind   photo, screenshot, meme or diagram? Set only when CLIP is
            sure; otherwise the entry stays a plain `image`.
     tags   which of the owner's existing tags the picture is about.
            Only candidates: the local tagger stays in charge, and a
            CLIP tag is added only when it is clearly ahead (see
            PARAMS and `npm run eval-vision`).

   Fails soft like embed.mjs: anything missing means "no opinion".
   ------------------------------------------------------------------ */

import { optional, excludedTags } from './util.mjs';

export const model = process.env.CLOSET_VISION_MODEL || 'Xenova/clip-vit-base-patch32';

export function enabled() {
  return process.env.CLOSET_VISION === 'true';
}

/* The prompts CLIP compares a picture against, and the kind each
   votes for. `image` is the way out: art, scanned pages, anything
   that is none of the four. Without it a page of a book gets called
   a screenshot, having nowhere better to go. */
const KIND_PROMPTS = [
  ['photo', 'a photograph'],
  ['screenshot', 'a screenshot of a computer or phone screen'],
  ['meme', 'a meme with caption text'],
  ['diagram', 'a diagram or chart'],
  ['image', 'a painting, drawing or illustration'],
  ['image', 'a scanned page of printed text']
];

const TAG_PROMPT = (tag) => `a picture about ${tag}`;

/* A "none of the above": a tag has to beat a picture about nothing in
   particular, or it is not what this picture is about. */
const BASELINE = 'a picture';

/* Precision first, like lib/tags.mjs. Probabilities are a softmax
   over the labels offered, so they are relative to the vocabulary:
   as it grows, the same tagMin gets stricter, which is the safe way
   round. Set from `npm run eval-vision -- --sweep` on the archive's
   five hand-tagged pictures (Dec 2026), so: a starting point.

     kindMin    CLIP called a photo of someone holding a phone a
                screenshot at 0.76; its right calls were all 0.9+
     tagMin     share of the probability over vocabulary + baseline;
                0.2 is ~3× an even split of 15 tags
     tagMargin  lead over the next label down; a tag that only just
                edges out its neighbour is a guess
     max        tags CLIP may contribute                              */
export const PARAMS = {
  kindMin: 0.85,
  tagMin: 0.2,
  tagMargin: 0.1,
  max: 3
};

let loading = null;
let queue = Promise.resolve();

function getClassifier() {
  if (loading) return loading;
  loading = (async () => {
    const t = await optional('@xenova/transformers');
    if (!t) return null;
    try {
      t.env.allowLocalModels = false;
      if (process.env.TRANSFORMERS_CACHE) t.env.cacheDir = process.env.TRANSFORMERS_CACHE;
      const classify = await t.pipeline('zero-shot-image-classification', model, { quantized: true });
      return { t, classify };
    } catch (err) {
      console.warn('  ~ vision model unavailable:', err.message);
      return null;
    }
  })();
  return loading;
}

export async function available() {
  return enabled() && !!(await getClassifier());
}

/* One model, one call at a time: the enrich pool runs four entries at
   once, and the onnx session is not ours to share concurrently. */
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

async function rankLabels(c, img, prompts) {
  const out = await c.classify(img, prompts, { hypothesis_template: '{}' });
  return Array.isArray(out[0]) ? out[0] : out;
}

/* What CLIP sees in an image file's bytes, against `vocabulary`.
   Returns null when vision is off or unavailable, else
     { kinds: [{ kind, score }], tags: [{ tag, score, margin }] }
   both sorted best first. `tags` covers the whole vocabulary; pick
   from it with pickTags. */
export async function look(buffer, vocabulary, { force = false } = {}) {
  if (!force && !enabled()) return null;
  const c = await getClassifier();
  if (!c || !buffer) return null;

  return serial(async () => {
    try {
      const img = await c.t.RawImage.fromBlob(new Blob([buffer]));

      /* A kind's score is the sum over its prompts. */
      const byKind = new Map();
      for (const r of await rankLabels(c, img, KIND_PROMPTS.map(([, p]) => p))) {
        const kind = KIND_PROMPTS.find(([, p]) => p === r.label)[0];
        byKind.set(kind, (byKind.get(kind) || 0) + r.score);
      }
      const kinds = [...byKind].map(([kind, score]) => ({ kind, score })).sort((a, b) => b.score - a.score);

      let tags = [];
      const vocab = [...new Set(vocabulary || [])];
      if (vocab.length) {
        const prompts = [...vocab.map(TAG_PROMPT), BASELINE];
        const ranked = await rankLabels(c, img, prompts);
        tags = ranked.map((r, i) => ({
          tag: r.label === BASELINE ? null : vocab[prompts.indexOf(r.label)],
          score: r.score,
          margin: r.score - (ranked[i + 1] ? ranked[i + 1].score : 0)
        }));
      }
      return { kinds, tags };
    } catch (err) {
      console.warn('  ~ vision failed:', err.message);
      return null;
    }
  });
}

/* The kind to record, or 'image' when CLIP is not sure. Always one of
   Schema.IMAGE_KINDS. */
export function pickKind(seen, params = PARAMS) {
  const top = seen && seen.kinds && seen.kinds[0];
  return top && top.score >= params.kindMin ? top.kind : 'image';
}

/* CLIP's tag candidates for `entry`: ahead of the baseline, a decent
   share, a clear lead, and never one the owner already has or
   dismissed. */
export function pickTags(seen, entry, params = PARAMS) {
  if (!seen || !seen.tags) return [];
  const no = excludedTags(entry);
  const out = [];
  for (const r of seen.tags) {
    if (r.tag === null) break;              /* below the baseline: done */
    if (r.score < params.tagMin) break;     /* sorted, so nothing further passes */
    if (r.margin < params.tagMargin || no.has(r.tag)) continue;
    out.push(r.tag);
  }
  return out.slice(0, params.max);
}

/* The local tagger's suggestions first (it stays the default path),
   then CLIP's, capped. */
export function combine(textTags, clipTags, entry, max = 3) {
  const no = excludedTags(entry);
  return [...new Set([...(textTags || []), ...(clipTags || [])])]
    .filter((t) => !no.has(t))
    .slice(0, max);
}
