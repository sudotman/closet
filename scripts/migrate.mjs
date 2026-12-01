#!/usr/bin/env node
/* ------------------------------------------------------------------
   closet · scripts/migrate.mjs
   Bring entries.json to the current shape. Idempotent: a second
   run changes nothing.

     node scripts/migrate.mjs            report what would change
     node scripts/migrate.mjs --write    write it
     --dates                             backfill `created` from the
                                         file's git history
   ------------------------------------------------------------------ */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const Schema = require(join(root, 'lib', 'schema.js'));

const FILE = join(root, 'entries.json');
const write = process.argv.includes('--write');
const dates = process.argv.includes('--dates');

const raw = readFileSync(FILE, 'utf8');
const before = JSON.parse(raw);
const list = Array.isArray(before) ? before : before.root || [];

/* ---------- optional: when did each id first appear? ---------- */
function firstSeenDates() {
  const seen = new Map();
  let log;
  try {
    log = execFileSync(
      'git',
      ['log', '--reverse', '--format=%H %cI', '--', 'entries.json'],
      { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }
    );
  } catch {
    console.warn('! git log unavailable — skipping date backfill');
    return seen;
  }

  for (const line of log.trim().split('\n').filter(Boolean)) {
    const [sha, when] = line.split(' ');
    let blob;
    try {
      blob = execFileSync('git', ['show', `${sha}:entries.json`], {
        cwd: root, encoding: 'utf8', maxBuffer: 1 << 26
      });
    } catch { continue; }

    let parsed;
    try { parsed = JSON.parse(blob); } catch { continue; }
    const rows = Array.isArray(parsed) ? parsed : parsed.root || [];
    for (const row of rows) {
      const id = row.id || Schema.slugify(Schema.entryTitle(row));
      if (id && !seen.has(id)) seen.set(id, when);
    }
  }
  return seen;
}

const dateMap = dates ? firstSeenDates() : new Map();

/* ---------- the walk ---------- */
const changes = [];

/* Fields earlier versions wrote that mean nothing now. */
const DROP_TOP = ['x', 'y', 'lastSeen', 'seenCount'];
const DROP_DERIVED = ['vec', 'gps'];
/* Only the article card draws these. */
const ARTICLE_ONLY = ['hero', 'favicon'];

list.forEach((entry, i) => {
  const was = JSON.stringify(entry);
  Schema.normalise(entry, i);

  if (!entry.created && dateMap.has(entry.id)) {
    entry.created = dateMap.get(entry.id).replace(/\.\d{3}/, '');
  }
  DROP_TOP.forEach((k) => delete entry[k]);
  DROP_DERIVED.forEach((k) => delete entry.derived[k]);
  if (entry.type !== 'article') ARTICLE_ONLY.forEach((k) => delete entry.derived[k]);

  /* `updated` marks a human edit. Earlier versions also stamped it on
     every machine write, so values from before now carry no meaning. */
  if (entry.updated && (entry.updated === entry.created || entry.updated === entry.derived.enrichedAt)) {
    delete entry.updated;
  }

  list[i] = Schema.compact(entry);
  if (JSON.stringify(list[i]) !== was) changes.push(entry.id);
});

const out = Array.isArray(before) ? list : { ...before, root: list };
const text = JSON.stringify(out, null, 2) + '\n';

/* ---------- report ---------- */
console.log(`entries   ${list.length}`);
console.log(`changed   ${changes.length}`);

const byKind = {};
for (const e of list) {
  const k = Schema.kindOf(e);
  byKind[k] = (byKind[k] || 0) + 1;
}
console.log('kinds     ' + Object.entries(byKind)
  .sort((a, b) => b[1] - a[1])
  .map(([k, n]) => `${k} ${n}`)
  .join(' · '));

const undated = list.filter((e) => !e.created).length;
if (undated) console.log(`undated   ${undated}${dates ? '' : '  (try --dates)'}`);

if (!write) {
  console.log('\ndry run — pass --write to apply');
  process.exit(0);
}

if (text === raw) {
  console.log('\nalready current — nothing written');
  process.exit(0);
}

writeFileSync(FILE, text);
console.log(`\nwrote ${FILE}`);
