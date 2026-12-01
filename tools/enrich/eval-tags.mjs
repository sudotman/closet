#!/usr/bin/env node
/* Leave-one-out check of the local tagger: for every hand-tagged
   entry, hide its tags, predict them from the rest, and score.

     node eval-tags.mjs                    summary + per-entry guesses
     node eval-tags.mjs --no-glossary      the same without glossary.json
     node eval-tags.mjs --sweep            try a grid of thresholds
     node eval-tags.mjs --vision           images only: text tagger vs
                                           CLIP vs both, plus CLIP's
                                           kind guess for each picture
     node eval-tags.mjs --vision --sweep   …and a grid of CLIP thresholds

   --vision downloads the CLIP model (~150 MB) on first use, whatever
   CLOSET_VISION says. Phase 7's rule: keep vision only if "both"
   beats "text" here.                                                 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { embed, textFor } from './lib/embed.mjs';
import { rank, PARAMS, loadGlossary } from './lib/tags.mjs';
import { dataRoot } from './lib/util.mjs';

const ROOT = dataRoot();
const SWEEP = process.argv.includes('--sweep');
const VISION = process.argv.includes('--vision');

const parsed = JSON.parse(await readFile(join(ROOT, 'entries.json'), 'utf8'));
const entries = Array.isArray(parsed) ? parsed : parsed.root;

const full = await embed(entries.map((e) => textFor(e)));
const blind = await embed(entries.map((e) => textFor(e, { tags: false })));
if (!full) { console.error('embedding model unavailable'); process.exit(1); }
/* --no-glossary measures the tagger without it. Note the glossary was
   written by someone who has seen these entries, so it scores a little
   better here than on entries it has never seen. */
const GLOSS = process.argv.includes('--no-glossary') ? new Map() : await loadGlossary(ROOT);

/* The tagger's guess for entry i with its own tags hidden. */
function textGuess(i, params = PARAMS) {
  const e = entries[i];
  const pool = entries
    .map((x, j) => ({ e: x, v: full[j] }))
    .filter((x) => x.e.id !== e.id && (x.e.tags || []).length);
  return rank({ ...e, tags: [] }, blind[i], pool, params, GLOSS);
}

function score(rows) {
  let tp = 0, fp = 0, fn = 0;
  rows.forEach(({ guess, truth }) => {
    const t = new Set(truth);
    guess.forEach((g) => (t.has(g) ? tp++ : fp++));
    t.forEach((x) => { if (!guess.includes(x)) fn++; });
  });
  return {
    precision: +(tp / Math.max(1, tp + fp)).toFixed(2),
    recall: +(tp / Math.max(1, tp + fn)).toFixed(2),
    tp, fp, fn
  };
}

const label = (e) => String(e.title || e.id).slice(0, 36).padEnd(38);

function run(params, show) {
  const rows = [];
  entries.forEach((e, i) => {
    if (!(e.tags || []).length) return;
    const guess = textGuess(i, params);
    rows.push({ guess, truth: e.tags });
    if (show) console.log(label(e), JSON.stringify(e.tags).padEnd(30), '→', JSON.stringify(guess));
  });
  return score(rows);
}

async function runVision() {
  const vision = await import('./lib/vision.mjs');

  /* Hand-tagged pictures whose file is in the repo. */
  const images = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.type !== 'image' || !(e.tags || []).length || !e.src || /^https?:/i.test(e.src)) continue;
    const path = join(ROOT, e.src.replace(/^\//, ''));
    if (existsSync(path)) images.push({ i, e, buffer: await readFile(path) });
  }
  if (!images.length) { console.error('no hand-tagged image entries with a local file'); process.exit(1); }

  /* CLIP once per picture, against the vocabulary of every *other*
     entry: a tag only this picture uses is not one CLIP could know. */
  for (const im of images) {
    const vocab = [...new Set(entries.filter((x) => x.id !== im.e.id).flatMap((x) => x.tags || []))].sort();
    im.seen = await vision.look(im.buffer, vocab, { force: true });
    if (!im.seen) { console.error('vision model unavailable'); process.exit(1); }
    im.text = textGuess(im.i);
  }

  const hidden = (e) => ({ ...e, tags: [] });
  const evaluate = (params) => {
    const text = [], clip = [], both = [];
    for (const im of images) {
      const c = vision.pickTags(im.seen, hidden(im.e), params);
      text.push({ guess: im.text, truth: im.e.tags });
      clip.push({ guess: c, truth: im.e.tags });
      both.push({ guess: vision.combine(im.text, c, hidden(im.e)), truth: im.e.tags });
    }
    return { text: score(text), clip: score(clip), both: score(both) };
  };

  console.log(`model ${vision.model}, ${images.length} hand-tagged images\n`);
  for (const im of images) {
    const c = vision.pickTags(im.seen, hidden(im.e));
    const top = im.seen.tags.slice(0, 4).map((r) => `${r.tag || '(baseline)'} ${r.score.toFixed(2)}`).join(', ');
    const kinds = im.seen.kinds.map((k) => `${k.kind} ${k.score.toFixed(2)}`).join(', ');
    console.log(label(im.e) + JSON.stringify(im.e.tags));
    console.log(`  kind   ${vision.pickKind(im.seen)}   [${kinds}]`);
    console.log(`  text → ${JSON.stringify(im.text)}`);
    console.log(`  clip → ${JSON.stringify(c)}   [${top}]`);
    console.log(`  both → ${JSON.stringify(vision.combine(im.text, c, hidden(im.e)))}`);
  }
  console.log('');
  console.table(evaluate(vision.PARAMS));

  if (SWEEP) {
    const rows = [];
    for (const tagMin of [0.1, 0.2, 0.3, 0.4, 0.5])
      for (const tagMargin of [0, 0.05, 0.1, 0.2]) {
        const r = evaluate({ ...vision.PARAMS, tagMin, tagMargin });
        rows.push({ tagMin, tagMargin, clipP: r.clip.precision, clipR: r.clip.recall, bothP: r.both.precision, bothR: r.both.recall, bothFp: r.both.fp });
      }
    rows.sort((a, b) => b.bothP - a.bothP || b.bothR - a.bothR);
    console.table(rows);
  }
}

if (VISION) {
  await runVision();
} else if (SWEEP) {
  const rows = [];
  for (const k of [3, 4, 6])
    for (const minVote of [0.4, 0.5, 0.6])
      for (const glossWeight of GLOSS.size ? [0, 0.3, 0.6, 0.7, 0.8] : [0])
        for (const glossMin of GLOSS.size ? [0.2, 0.23, 0.25, 0.28, 0.33] : [0])
          rows.push({ k, minVote, glossWeight, glossMin, ...run({ ...PARAMS, k, minVote, glossWeight, glossMin }) });
  rows.sort((a, b) => b.precision - a.precision || b.recall - a.recall);
  console.table(rows);
} else {
  console.log(run(PARAMS, true));
}
process.exit(0);
