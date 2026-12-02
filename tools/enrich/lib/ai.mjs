/* ------------------------------------------------------------------
   closet · tools/enrich/lib/ai.mjs
   Optional: tags and one-paragraph summaries from Claude, used only
   when ANTHROPIC_API_KEY is set (a repo secret). Without it, tags
   come from lib/tags.mjs and summaries from the page's own
   description; nothing else in the pipeline needs a key.

   The summary is always the model's. Its tags only fill in where the
   local tagger found nothing (see describeAll), and only from the
   tags you already use. Tags an item already has, or that its owner
   dismissed, are named per item and dropped from whatever comes back.
   ------------------------------------------------------------------ */

import { optional, clean, excludedTags } from './util.mjs';

const MODEL = process.env.CLOSET_MODEL || 'claude-haiku-5-5';
const BATCH = 8;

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
const spent = { calls: 0, input: 0, output: 0 };

export function usage() {
  const price = PRICES[MODEL];
  const cost = price ? (spent.input * price[0] + spent.output * price[1]) / 1e6 : null;
  return { model: MODEL, ...spent, cost };
}

const SYSTEM = `You tag items for a personal archive. You get the owner's existing tag vocabulary and a batch of items.

For each item:
- tags: 1 to 4 lowercase tags. Use the vocabulary. Add at most one tag that is not in it, and only when nothing there fits. No generic filler ("interesting", "misc", "web", "content", "article", "link").
  Never return a tag listed in the item's "has" (it already carries it) or "dismissed" (the owner rejected it for this item).
- summary: 25 to 50 words saying what the thing actually says or shows, plainly. No preamble ("this article discusses"). Never talk about the excerpt, the item or what is missing from it ("the excerpt says little else"): say only what it says. Empty string if the excerpt is too thin to summarise honestly.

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
          summary: { type: 'string' }
        },
        required: ['id', 'tags', 'summary'],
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
    excerpt: clean((page && page.text) || entry.text || d.ocr || d.summary || '', 1200)
  };
  if ((entry.tags || []).length) item.has = entry.tags;
  if ((entry.dismissedTags || []).length) item.dismissed = entry.dismissedTags;
  return item;
}

async function describeBatch(items, vocabulary) {
  const api = await getClient();
  if (!api) return null;
  try {
    const res = await api.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: SCHEMA }
      },
      system: SYSTEM,
      messages: [{ role: 'user', content: JSON.stringify({ vocabulary, items }) }]
    });
    const u = res.usage || {};
    spent.calls++;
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

/* Writes the summary onto each job's entry, and returns the model's
   tag guesses (id → tags) without applying them.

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
    const results = await describeBatch(slice.map(({ entry, page }) => itemFor(entry, page)), vocab.slice(0, 150));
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
      handled.set(entry.id, picked);
    }
  }
  return handled;
}
