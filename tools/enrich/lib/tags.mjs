/* ------------------------------------------------------------------
   closet · tools/enrich/lib/tags.mjs
   Tag suggestions without a model API. Only ever tags you already
   use; nothing is invented.

     neighbours  the hand-tagged entries closest to this one (by
                 embedding) vote for their tags, weighted by similarity
     habits      a tag you put on nearly every entry of a kind (say,
                 `video` on every YouTube link) is suggested for new
                 entries of that kind

   Tuned by leave-one-out over the archive (see `npm run eval-tags`):
   hide an entry's tags, predict them, compare. Thresholds favour
   precision — a missing suggestion costs nothing, a wrong one is
   noise you have to dismiss. A tag you did dismiss (`dismissedTags`)
   is never suggested for that entry again.
   ------------------------------------------------------------------ */

import { cosine } from './embed.mjs';
import { excludedTags } from './util.mjs';

export const PARAMS = {
  k: 4,             // neighbours consulted
  minSim: 0.2,      // a neighbour further than this does not vote
  minVote: 0.5,     // share of the neighbours' weight a tag needs
  habitShare: 0.8,  // share of a kind's entries that must carry a tag
  habitMin: 3,      // …out of at least this many
  max: 3
};

/* pool: [{ e: entry, v: vector }] — the hand-tagged entries to learn
   from, excluding the one being tagged. */
export function rank(entry, v, pool, params = PARAMS) {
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
export function suggest(entries, vectors, todo, params = PARAMS) {
  const pool = entries
    .map((e, i) => ({ e, v: vectors ? vectors[i] : null }))
    .filter((x) => (x.e.tags || []).length);
  const out = new Map();
  entries.forEach((entry, i) => {
    if (todo.has(entry.id)) out.set(entry.id, rank(entry, vectors ? vectors[i] : null, pool, params));
  });
  return out;
}
