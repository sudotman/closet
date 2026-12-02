#!/usr/bin/env node
/* ------------------------------------------------------------------
   closet · scripts/migrate.mjs
   Bring entries.json to the current shape. Idempotent: a second
   run changes nothing.

     node scripts/migrate.mjs            report what would change
     node scripts/migrate.mjs --write    write it
     --shard | --unshard                 change layout only
     --vault                             also migrate private note bodies
     CLOSET_ROOT                         path to a separate archive
     --dates                             backfill `created` from the
                                         file's git history
   ------------------------------------------------------------------ */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { CODE_ROOT, dataRoot } from '../tools/enrich/lib/util.mjs';
import { Archive, readArchive, writeArchive } from '../tools/enrich/lib/archive.mjs';
import { packNote } from '../tools/enrich/lib/vaultfiles.mjs';

const root = dataRoot();
const Schema = createRequire(import.meta.url)(join(CODE_ROOT, 'lib', 'schema.js'));
const write = process.argv.includes('--write');
const dates = process.argv.includes('--dates');
const vault = process.argv.includes('--vault');
const shard = process.argv.includes('--shard');
const unshard = process.argv.includes('--unshard');
if (shard && unshard) throw new Error('choose one archive layout');
const layout = shard ? 'sharded' : unshard ? 'flat' : undefined;

const snapshot = await readArchive(root);
if (!snapshot.files.size) throw new Error('entries.json is missing');
const list = snapshot.rows;
let packed = 0;

/* ---------- optional: when did each id first appear? ---------- */
async function firstSeenDates() {
  const seen = new Map();
  let log;
  try {
    log = execFileSync(
      'git',
      ['log', '--reverse', '--format=%H %cI', '--', 'entries.json', 'entries'],
      { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }
    );
  } catch {
    console.warn('! git log unavailable — skipping date backfill');
    return seen;
  }

  for (const line of log.trim().split('\n').filter(Boolean)) {
    const [sha, when] = line.split(' ');
    let old;
    try {
      old = await Archive.load((path) => ({
        text: execFileSync('git', ['show', sha + ':' + path], {
          cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore']
        })
      }));
    } catch { continue; }
    const rows = old.rows;
    for (const row of rows) {
      const id = row.id || Schema.slugify(Schema.entryTitle(row));
      if (id && !seen.has(id)) seen.set(id, when);
    }
  }
  return seen;
}

const dateMap = dates ? await firstSeenDates() : new Map();

/* ---------- the walk ---------- */
const changes = [];

/* Fields earlier versions wrote that mean nothing now. */
const DROP_TOP = ['x', 'y', 'lastSeen', 'seenCount'];
const DROP_DERIVED = ['vec', 'gps'];
/* Only the article card draws these. */
const ARTICLE_ONLY = ['hero', 'favicon'];

for (let i = 0; i < list.length && (!layout || dates); i++) {
  const entry = list[i];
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

  if (await packNote(entry, { root, dry: !write, vault })) packed++;
  list[i] = Schema.compact(entry);
  if (JSON.stringify(list[i]) !== was) changes.push(entry.id);
}

const files = Archive.plan(snapshot, list, { layout });

/* ---------- report ---------- */
console.log(`entries   ${list.length}`);
console.log('changed   ' + changes.length);
console.log('files     ' + files.length + (packed ? ' (' + packed + ' note bodies)' : ''));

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

if (!files.length) {
  console.log('\nalready current');
  process.exit(0);
}
await writeArchive(root, files);
console.log('\nwrote ' + files.length + ' archive file(s)');
