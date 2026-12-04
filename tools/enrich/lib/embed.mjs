/* ------------------------------------------------------------------
   closet · tools/enrich/lib/embed.mjs
   Sentence embeddings, run locally on the runner (no API key):
   all-MiniLM-L6-v2 through transformers.js, ~25 MB, cached by the
   workflow.

   Used twice: index/vectors.bin for search, and lib/tags.mjs for
   suggesting tags without a model API.
   ------------------------------------------------------------------ */

import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { optional, clean } from './util.mjs';

const MODEL = process.env.CLOSET_EMBED_MODEL || 'Xenova/all-MiniLM-L6-v2';

let extractor = null;

async function getExtractor() {
  if (extractor !== null) return extractor;
  const t = await optional('@xenova/transformers');
  if (!t) { extractor = false; return extractor; }
  try {
    t.env.allowLocalModels = false;
    if (process.env.TRANSFORMERS_CACHE) t.env.cacheDir = process.env.TRANSFORMERS_CACHE;
    extractor = await t.pipeline('feature-extraction', MODEL, { quantized: true });
  } catch (err) {
    console.warn('  ~ embedding model unavailable:', err.message);
    extractor = false;
  }
  return extractor;
}

export async function available() {
  return !!(await getExtractor());
}

/* Unit vectors, one per text; null where a text failed or was empty.
   Null overall when the model is not available. */
export async function embed(texts) {
  const run = await getExtractor();
  if (!run) return null;
  const out = [];
  for (const text of texts) {
    if (!text) { out.push(null); continue; }
    try {
      const result = await run(text, { pooling: 'mean', normalize: true });
      out.push(Float32Array.from(result.data));
    } catch (err) {
      console.warn('  ~ embed failed:', err.message);
      out.push(null);
    }
  }
  return out;
}

/* What an entry is about. The machine's own suggested tags are left
   out on purpose: they are derived from this vector, and feeding them
   back in would make every guess reinforce itself. */
export function textFor(entry, { tags = true } = {}) {
  const d = entry.derived || {};
  return clean([
    entry.title,
    d.originalTitle,
    tags ? (entry.tags || []).join(' ') : '',
    d.site,
    d.author,
    d.category,
    (d.keywords || []).join(', '),
    d.summary,
    d.caption,
    (d.objects || []).join(', '),
    entry.text,
    d.ocr,
    d.transcript,
    (d.shares || []).map((l) => [l.title, l.summary].filter(Boolean).join('. ')).join(' ')
  ].filter(Boolean).join('. '), 1400);
}

export function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/* index/vectors.bin: int8 rows, in the order of vectors.json `ids`.
   The vectors are unit length, so ×127 loses very little and ranking
   is unaffected. Rebuilt whole every run: it is small, and a partial
   rewrite could leave ids pointing at the wrong rows. */
export async function writeIndex(entries, vectors, outDir) {
  const ids = [];
  const rows = [];
  entries.forEach((entry, i) => {
    const v = vectors[i];
    if (!v) return;
    const row = Buffer.alloc(v.length);
    for (let j = 0; j < v.length; j++) row[j] = Math.round(Math.max(-1, Math.min(1, v[j])) * 127) & 0xff;
    ids.push(entry.id);
    rows.push(row);
  });
  const dim = rows.length ? rows[0].length : 0;

  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'vectors.bin'), Buffer.concat(rows));
  await writeFile(
    join(outDir, 'vectors.json'),
    JSON.stringify({ model: MODEL, dim, quantised: 'int8', ids }, null, 2) + '\n'
  );
  return { count: ids.length, dim, bytes: ids.length * dim };
}
