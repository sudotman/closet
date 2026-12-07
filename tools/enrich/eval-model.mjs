#!/usr/bin/env node
/* ------------------------------------------------------------------
   closet · tools/enrich/eval-model.mjs
   The local tagger against Claude, on your own entries, writing
   nothing. For every hand-tagged entry, hide its tags and ask each
   to guess them; score both against what you actually chose. Also
   puts the summaries side by side and adds up what the model cost.

     ANTHROPIC_API_KEY=… node eval-model.mjs
     CLOSET_MODEL=claude-opus-5-5 node eval-model.mjs   another model

   Under GitHub Actions the report also goes to the run's summary
   page (.github/workflows/eval-model.yml runs it by hand).

   The model sees what CI gives it when no page is fetched: the
   entry's own text, OCR or saved summary. A real run also hands it
   the page's article text, so on links this understates it a little.
   ------------------------------------------------------------------ */

import { appendFile } from 'node:fs/promises';
import { embed, textFor } from './lib/embed.mjs';
import { rank, PARAMS, loadGlossary } from './lib/tags.mjs';
import { dataRoot, Schema } from './lib/util.mjs';
import { readArchive } from './lib/archive.mjs';
import * as ai from './lib/ai.mjs';

if (!ai.available()) {
  console.error('ANTHROPIC_API_KEY is not set: nothing to compare against');
  process.exit(1);
}

const ROOT = dataRoot();
const snapshot = await readArchive(ROOT);
const entries = snapshot.rows;
const tagged = entries.filter((e) => (e.tags || []).length);
if (!tagged.length) { console.error('no hand-tagged entries to score against'); process.exit(1); }

/* ---------- the local tagger, leave-one-out (as eval-tags.mjs) ---------- */

const full = await embed(entries.map((e) => textFor(e)));
const blind = await embed(entries.map((e) => textFor(e, { tags: false })));
if (!full) { console.error('embedding model unavailable'); process.exit(1); }
const gloss = await loadGlossary(ROOT);

function localGuess(e) {
  const i = entries.indexOf(e);
  const pool = entries
    .map((x, j) => ({ e: x, v: full[j] }))
    .filter((x) => x.e.id !== e.id && (x.e.tags || []).length);
  return rank({ ...e, tags: [] }, blind[i], pool, PARAMS, gloss);
}

/* ---------- the model, on copies with their tags hidden ---------- */

const vocabulary = [...new Set(entries.flatMap((e) => e.tags || []))].sort();
const copies = tagged.map((e) => ({
  ...e,
  tags: [],
  dismissedTags: [],
  derived: { ...(e.derived || {}) }
}));
const before = new Map(copies.map((c) => [c.id, c.derived.summary || '']));
const started = Date.now();
const handled = await ai.describeAll(copies.map((entry) => ({ entry, page: null })), vocabulary);
const seconds = (Date.now() - started) / 1000;

/* ---------- scoring ---------- */

function score(rows) {
  let tp = 0, fp = 0, fn = 0;
  rows.forEach(({ guess, truth }) => {
    const t = new Set(truth);
    guess.forEach((g) => (t.has(g) ? tp++ : fp++));
    t.forEach((x) => { if (!guess.includes(x)) fn++; });
  });
  const precision = tp / Math.max(1, tp + fp);
  const recall = tp / Math.max(1, tp + fn);
  return { precision, recall, tp, fp, fn };
}

const rows = tagged.map((e, k) => ({
  e,
  truth: e.tags,
  local: localGuess(e),
  model: handled.has(e.id) ? handled.get(e.id) : null,
  summaryBefore: before.get(e.id),
  summaryAfter: handled.has(e.id) ? copies[k].derived.summary || '' : ''
}));

const local = score(rows.map((r) => ({ guess: r.local, truth: r.truth })));
const model = score(rows.filter((r) => r.model).map((r) => ({ guess: r.model, truth: r.truth })));
/* What index.mjs ships: local tags, the model's only where local
   found nothing. */
const both = score(rows.map((r) => ({
  guess: r.local.length ? r.local : (r.model || []), truth: r.truth
})));
const u = ai.usage();

/* ---------- report ---------- */

const pct = (x) => Math.round(x * 100) + '%';
const money = (x) => x == null ? 'n/a' : x < 0.01 ? '$' + x.toFixed(5) : '$' + x.toFixed(3);
const tags = (list) => list == null ? '(failed)' : list.length ? list.join(', ') : '(none)';
const cell = (s) => String(s || '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
const perItem = u.cost != null && handled.size ? u.cost / handled.size : null;

const lines = [];
lines.push(`## local tagger vs ${u.model}`);
lines.push('');
lines.push(`${tagged.length} hand-tagged entries, tags hidden, each asked to guess them. ` +
  `${handled.size} answered by the model in ${seconds.toFixed(1)}s.`);
lines.push('');
lines.push('| | precision | recall | right | wrong | missed |');
lines.push('|---|---|---|---|---|---|');
lines.push(`| local tagger | ${pct(local.precision)} | ${pct(local.recall)} | ${local.tp} | ${local.fp} | ${local.fn} |`);
lines.push(`| ${u.model} | ${pct(model.precision)} | ${pct(model.recall)} | ${model.tp} | ${model.fp} | ${model.fn} |`);
lines.push(`| local, model fills blanks (shipped) | ${pct(both.precision)} | ${pct(both.recall)} | ${both.tp} | ${both.fp} | ${both.fn} |`);
lines.push('');
lines.push('### cost');
lines.push('');
lines.push(`- this run: ${u.calls} calls, ${u.pictures} pictures, ${u.input} input / ${u.output} output tokens, **${money(u.cost)}**`);
if (perItem != null) {
  lines.push(`- per entry: ${money(perItem)} (${Math.round(u.input / handled.size)} in / ${Math.round(u.output / handled.size)} out tokens)`);
  lines.push(`- 300 saves a month: ${money(perItem * 300)} · re-tag 3,000 entries: ${money(perItem * 3000)}`);
}
lines.push('');
lines.push('### per entry');
lines.push('');
lines.push('| entry | yours | local | model |');
lines.push('|---|---|---|---|');
rows.forEach((r) => {
  lines.push(`| ${cell(String(r.e.title || r.e.id).slice(0, 48))} | ${tags(r.truth)} | ${tags(r.local)} | ${tags(r.model)} |`);
});
lines.push('');
lines.push('### summaries');
lines.push('');
lines.push('| entry | now | from the model |');
lines.push('|---|---|---|');
rows.filter((r) => r.model).forEach((r) => {
  lines.push(`| ${cell(String(r.e.title || r.e.id).slice(0, 40))} | ${cell(r.summaryBefore) || '(none)'} | ${cell(r.summaryAfter) || '(left empty)'} |`);
});

/* The names it gave, beside the title each has now, for judging by
   eye. Only a guessed title (none, an import's caption line) would
   show the name. */
const named = copies.filter((c) => c.derived.title);
if (named.length) {
  lines.push('');
  lines.push('### names');
  lines.push('');
  lines.push('| title now | its name | shown instead |');
  lines.push('|---|---|---|');
  named.forEach((c) => {
    lines.push(`| ${cell(String(c.title || '(none)').slice(0, 60))} | ${cell(c.derived.title)} | ${Schema.titleIsGuess(c) ? 'yes' : 'no: a title you wrote'} |`);
  });
}

/* What it saw in the pictures, for judging by eye. */
const seen = copies.filter((c) => c.derived.seenAt || c.derived.lookAt);
if (seen.length) {
  lines.push('');
  lines.push('### pictures');
  lines.push('');
  lines.push('| entry | kind | caption | objects | how it looks | text it read |');
  lines.push('|---|---|---|---|---|---|');
  seen.forEach((c) => {
    const d = c.derived;
    lines.push(`| ${cell(String(c.title || c.id).slice(0, 36))} | ${d.kind || ''} | ${cell(d.caption)} | ${(d.objects || []).join(', ')} | ${(d.look || []).join(', ')} | ${cell(String(d.ocr || '').slice(0, 120))} |`);
  });
}

const report = lines.join('\n') + '\n';
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
