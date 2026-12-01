/* ------------------------------------------------------------------
   closet · tools/enrich/lib/tags.mjs
   Tag suggestions without a model API. Only ever tags you already
   use; nothing is invented.

     neighbours  the hand-tagged entries closest to this one (by
                 embedding) vote for their tags, weighted by similarity
     habits      a tag you put on nearly every entry of a kind (say,
                 `video` on every YouTube link) is suggested for new
                 entries of that kind
     glossary    glossary.json, one line per tag saying what it means
                 to you. Each entry is compared with every description;
                 a tag whose description is close to the entry's best
                 match gets a boost. Lets a tag you rarely use, or a
                 brand new one, be suggested without many examples.

   Tuned by leave-one-out over the archive (see `npm run eval-tags`):
   hide an entry's tags, predict them, compare. Thresholds favour
   precision — a missing suggestion costs nothing, a wrong one is
   noise you have to dismiss. A tag you did dismiss (`dismissedTags`)
   is never suggested for that entry again.
   ------------------------------------------------------------------ */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { cosine, embed } from './embed.mjs';
import { excludedTags, dataRoot, CODE_ROOT } from './util.mjs';

/* Measured on 25 hand-tagged entries and 8 topic tags (December
   2026): 71% precision, 71% recall; without the glossary 72%, 46%.
   After a first round of reviewing suggestions: 88%, 72%.
   glossWeight equal to minVote means the glossary alone can suggest
   only an entry's single best-matching tag; glossMin keeps a weak best
   match from counting. Small sample: re-run `npm run eval-tags --
   --sweep` as the archive grows. */
export const PARAMS = {
  k: 6,             // neighbours consulted
  minSim: 0.2,      // a neighbour further than this does not vote
  minVote: 0.6,     // score a tag needs to be suggested
  habitShare: 0.8,  // share of a kind's entries that must carry a tag
  habitMin: 3,      // …out of at least this many
  glossWeight: 0.6, // most the glossary can add to a tag's score
  glossMin: 0.25,   // a description less similar than this adds nothing
  max: 3
};

/* glossary.json from the archive (the vault's own, if it has one),
   else this repo's: { tag: "what it means" }. Returns Map(tag →
   vector), empty when there is no glossary or no model.

   Tried and dropped (December 2026): a few made-up example entries per
   tag as extra neighbours. At every setting they matched or lost to
   one-line descriptions, adding wrong tags without finding more right
   ones. */
export async function loadGlossary(root = dataRoot()) {
  const path = [join(root, 'glossary.json'), join(CODE_ROOT, 'glossary.json')].find((p) => existsSync(p));
  if (!path) return new Map();
  let gloss;
  try { gloss = JSON.parse(await readFile(path, 'utf8')); } catch { return new Map(); }
  const tags = Object.keys(gloss).filter((t) => typeof gloss[t] === 'string' && gloss[t].trim());
  const vecs = await embed(tags.map((t) => `${t}: ${gloss[t]}`));
  if (!vecs) return new Map();
  return new Map(tags.map((t, i) => [t, vecs[i]]).filter(([, v]) => v));
}

/* pool: [{ e: entry, v: vector }] — the hand-tagged entries to learn
   from, excluding the one being tagged. */
export function rank(entry, v, pool, params = PARAMS, gloss = new Map()) {
  /* Its own tags, and the ones its owner dismissed: never again. */
  const no = excludedTags(entry);
  const scores = new Map();

  if (v) {
    const near = pool
      .filter((x) => x.v && x.e.id !== entry.id)
      .map((x) => ({ e: x.e, s: cosine(v, x.v) }))
      .filter((x) => x.s >= params.minSim)
      .sort((a, b) => b.s - a.s)
      .slice(0, params.k);
    const total = near.reduce((n, x) => n + x.s, 0);
    near.forEach((x) => (x.e.tags || []).forEach((t) => {
      scores.set(t, (scores.get(t) || 0) + x.s / total);
    }));
  }

  const kind = kindOf(entry);
  const sameKind = pool.filter((x) => x.e.id !== entry.id && kindOf(x.e) === kind);
  if (sameKind.length >= params.habitMin) {
    const count = new Map();
    sameKind.forEach((x) => (x.e.tags || []).forEach((t) => count.set(t, (count.get(t) || 0) + 1)));
    count.forEach((n, t) => {
      if (n / sameKind.length >= params.habitShare) scores.set(t, Math.max(scores.get(t) || 0, 1));
    });
  }

  /* Relative to the entry's best match, so a vague entry whose every
     similarity is low does not get nothing, and a clear one does not
     get everything. */
  if (v && gloss.size && params.glossWeight) {
    const g = [...gloss].map(([t, gv]) => [t, cosine(v, gv)]);
    const best = Math.max(...g.map(([, s]) => s));
    if (best >= params.glossMin) {
      g.forEach(([t, s]) => {
        if (s < params.glossMin) return;
        scores.set(t, (scores.get(t) || 0) + params.glossWeight * (s / best));
      });
    }
  }

  return [...scores]
    .filter(([t, s]) => !no.has(t) && s >= params.minVote)
    .sort((a, b) => b[1] - a[1])
    .slice(0, params.max)
    .map(([t]) => t);
}

function kindOf(e) {
  return (e.derived && e.derived.kind) || e.type || '';
}

/* vectors[i] belongs to entries[i]. Returns Map(id → [tags]) for the
   ids in `todo`. */
export function suggest(entries, vectors, todo, params = PARAMS, gloss = new Map()) {
  const pool = entries
    .map((e, i) => ({ e, v: vectors ? vectors[i] : null }))
    .filter((x) => (x.e.tags || []).length);
  const out = new Map();
  entries.forEach((entry, i) => {
    if (todo.has(entry.id)) out.set(entry.id, rank(entry, vectors ? vectors[i] : null, pool, params, gloss));
  });
  return out;
}
