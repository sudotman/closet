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
     --saved                             backfill `savedAt` of X and
                                         Instagram imports from the
                                         day each first appeared in
                                         git history (run it on a
                                         clone of the vault)

   Every run also drops `type` where the layout worked out from the
   entry's fields (Schema.layoutOf) draws the same card, and lists the
   entries where it would not: those keep their `type` until a person
   settles them. Rows are written oldest saved first, then by id: the
   archive has no hand-made order. */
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
const savedFlag = process.argv.includes('--saved');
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

const dateMap = dates || savedFlag ? await firstSeenDates() : new Map();

/* Imports carry when the post was written (`created`), not when you
   kept it. The day it first reached the archive is the nearest thing
   on record; within that day the post date orders them. */
const IMPORTED = { x: 1, instagram: 1 };
function savedDay(id) {
  const when = dateMap.get(id);
  return when ? when.slice(0, 10) + 'T12:00:00Z' : '';
}

/* Old renderer names that the computed layout draws as the same
   card. */
const SAME = { link: 'article' };
const mismatched = [];
let typesDropped = 0;
let quotesKinded = 0;
let savedFilled = 0;

/* ---------- the walk ---------- */
const changes = [];

/* Fields earlier versions wrote that mean nothing now. */
const DROP_TOP = ['x', 'y', 'lastSeen', 'seenCount'];
const DROP_DERIVED = ['vec', 'gps'];
/* A page's picture and icon. Cards that draw words only never show
   them; every other card may (a video file's poster is its hero), so
   they stay there. */
const PICTURES = ['hero', 'favicon'];
const WORDS_ONLY = { text: 1, quote: 1, text_link: 1 };

for (let i = 0; i < list.length && (!layout || dates); i++) {
  const entry = list[i];
  const was = JSON.stringify(entry);
  Schema.normalise(entry, i);

  if (dates && !entry.created && dateMap.has(entry.id)) {
    entry.created = dateMap.get(entry.id).replace(/\.\d{3}/, '');
  }
  if (savedFlag && !entry.savedAt && IMPORTED[entry.source] && savedDay(entry.id)) {
    const day = savedDay(entry.id);
    if (day > String(entry.created || '')) { entry.savedAt = day; savedFilled++; }
  }

  /* The card it is drawn as now, before `type` is touched. */
  const drawnAs = Schema.layoutOf(entry);

  /* `type` goes where the fields already say the same thing. A quote
     is the one layout a field cannot show, so its kind says it. */
  if (entry.type) {
    if (entry.type === 'quote' && Schema.kindOf(entry) !== 'quote' && !entry.kind) {
      entry.derived.kind = 'quote';
      quotesKinded++;
    }
    const bare = Object.assign({}, entry);
    delete bare.type;
    const would = Schema.layoutFromFields(bare);
    if (would === entry.type || SAME[entry.type] === would) { delete entry.type; typesDropped++; }
    else mismatched.push(`${entry.id}  ${entry.type} -> ${would}`);
  }
  DROP_TOP.forEach((k) => delete entry[k]);
  DROP_DERIVED.forEach((k) => delete entry.derived[k]);
  if (WORDS_ONLY[drawnAs]) PICTURES.forEach((k) => delete entry.derived[k]);

  /* `updated` marks a human edit. Earlier versions also stamped it on
     every machine write, so values from before now carry no meaning. */
  if (entry.updated && (entry.updated === entry.created || entry.updated === entry.derived.enrichedAt)) {
    delete entry.updated;
  }

  if (await packNote(entry, { root, dry: !write, vault })) packed++;
  list[i] = Schema.compact(entry);
  if (JSON.stringify(list[i]) !== was) changes.push(entry.id);
}

/* No hand-made order: oldest saved first, then by id, so a new save
   lands at the end and two devices write the same file. */
list.sort((a, b) => Schema.savedTime(a) - Schema.savedTime(b) ||
  String(a.created || '').localeCompare(String(b.created || '')) ||
  String(a.id).localeCompare(String(b.id)));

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

if (typesDropped) console.log(`type      dropped from ${typesDropped}` + (quotesKinded ? ` (${quotesKinded} quotes given their kind)` : ''));
if (savedFilled) console.log(`savedAt   filled for ${savedFilled} imports`);
if (mismatched.length) {
  console.log(`type kept ${mismatched.length}: the fields would draw a different card`);
  mismatched.slice(0, 40).forEach((m) => console.log('  ' + m));
  if (mismatched.length > 40) console.log(`  … ${mismatched.length - 40} more`);
}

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
