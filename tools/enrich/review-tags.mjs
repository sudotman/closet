#!/usr/bin/env node
/* Accept or dismiss suggested tags in bulk, from a text file.

     node review-tags.mjs           write tag-review.txt in the archive
     node review-tags.mjs --apply   apply your edits to entries.json

   In the file, each suggestion is one line:

     [x] deng-xiaoping-2 philosophy     keep [x] to accept the tag
     [ ] deng-xiaoping-2 philosophy     change to [ ] to dismiss it
                                        delete the line to decide later

   Accepted tags become your tags, which the local tagger learns from.
   Dismissed ones go in `dismissedTags` and are never suggested for that
   entry again. Works on whatever suggested them: the local tagger, the
   image model, or Claude (run `node index.mjs --all` with
   ANTHROPIC_API_KEY set first, for a one-off pass over everything). */

import { readFile, writeFile, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { CODE_ROOT, dataRoot, nowIso } from './lib/util.mjs';

const Schema = createRequire(import.meta.url)(join(CODE_ROOT, 'lib', 'schema.js'));
const ROOT = dataRoot();
const ENTRIES = join(ROOT, 'entries.json');
const REVIEW = join(ROOT, 'tag-review.txt');

const raw = await readFile(ENTRIES, 'utf8');
const parsed = JSON.parse(raw);
const entries = Array.isArray(parsed) ? parsed : parsed.root || [];
const byId = new Map(entries.map((e) => [e.id, e]));

if (!process.argv.includes('--apply')) {
  const lines = [
    '# Suggested tags. Keep [x] to accept, change to [ ] to dismiss,',
    '# delete a line to decide later. Then: node review-tags.mjs --apply',
    ''
  ];
  let n = 0;
  for (const e of entries) {
    const auto = (e.derived && e.derived.autoTags) || [];
    if (!auto.length) continue;
    const d = e.derived;
    lines.push(`# ${Schema.entryTitle(e).slice(0, 60)}` +
      ((e.tags || []).length ? ` · has: ${e.tags.join(' ')}` : '') +
      (d.summary ? `\n#   ${d.summary.slice(0, 110)}` : ''));
    auto.forEach((t) => { lines.push(`[x] ${e.id} ${t}`); n++; });
    lines.push('');
  }
  if (!n) {
    console.log('no suggestions to review');
    process.exit(0);
  }
  await writeFile(REVIEW, lines.join('\n'));
  console.log(`${n} suggestions written to ${REVIEW}`);
  process.exit(0);
}

if (!existsSync(REVIEW)) {
  console.error(`no ${REVIEW}; run without --apply first`);
  process.exit(1);
}

let accepted = 0, dismissed = 0, skipped = 0;
const stamp = nowIso();
for (const line of (await readFile(REVIEW, 'utf8')).split(/\r?\n/)) {
  const m = line.match(/^\[( |x|X)\]\s+(\S+)\s+(\S+)\s*$/);
  if (!m) continue;
  const [, mark, id, tag] = m;
  const e = byId.get(id);
  if (!e) { skipped++; continue; }
  const d = e.derived || (e.derived = {});
  d.autoTags = (d.autoTags || []).filter((t) => t !== tag);
  if (mark === ' ') {
    e.dismissedTags = [...new Set([...(e.dismissedTags || []), tag])];
    dismissed++;
  } else {
    e.tags = [...new Set([...(e.tags || []), tag])];
    accepted++;
  }
  /* A person decided this, so it is an edit: newer than the vault's
     copy when the browser next syncs. */
  e.updated = stamp;
}

const rows = entries.map(Schema.compact);
await writeFile(ENTRIES, JSON.stringify(Array.isArray(parsed) ? rows : { ...parsed, root: rows }, null, 2) + '\n');
await unlink(REVIEW);
console.log(`accepted ${accepted}, dismissed ${dismissed}` + (skipped ? `, ${skipped} for entries no longer there` : ''));
console.log('commit and push entries.json to keep it');
