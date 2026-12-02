/* ------------------------------------------------------------------
   closet · tools/enrich/lib/vaultfiles.mjs
   What CI does with the vault's files besides enriching entries:

     inbox/    each file becomes an entry (lib/inbox.js, the same code
               the canvas runs) and is deleted. Pictures move to
               uploads/.
     notes/    a note file with no entry (written in Obsidian) gets
               one; a note whose file changed gets a fresh preview in
               `text` and is enriched again; every note's [[links]]
               are resolved into derived.links.
     index/    words.json: every word of every note, note on an entry
               and archived article, for search (private repos only);
               notes.json: the links in notes on entries, for
               "linked from".

   The browser libraries are loaded here under require(), with the
   two globals capture.js expects but CI has no use for.
   ------------------------------------------------------------------ */

import { readFile, writeFile, readdir, rm, rename, mkdir, stat } from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createRequire } from 'node:module';
import { join, dirname, relative } from 'node:path';
import { CODE_ROOT } from './util.mjs';

const require = createRequire(import.meta.url);

export function shared() {
  const Schema = require(join(CODE_ROOT, 'lib', 'schema.js'));
  require(join(CODE_ROOT, 'lib', 'blurhash.js'));
  globalThis.ClosetEnrich = globalThis.ClosetEnrich || require(join(CODE_ROOT, 'lib', 'enrich-local.js'));
  const card = require(join(CODE_ROOT, 'card.js'));
  globalThis.ClosetCard = globalThis.ClosetCard || card.ClosetCard || card;
  /* capture.js checks for a store before every call; CI never saves
     through it, it only builds entries. */
  globalThis.ClosetStore = globalThis.ClosetStore || {};
  require(join(CODE_ROOT, 'lib', 'capture.js'));
  const Notes = require(join(CODE_ROOT, 'lib', 'notes.js'));
  const Inbox = require(join(CODE_ROOT, 'lib', 'inbox.js'));
  const Query = require(join(CODE_ROOT, 'lib', 'query.js'));
  return { Schema, Notes, Inbox, Query, Capture: globalThis.ClosetCapture };
}

const posix = (p) => p.replace(/\\/g, '/');

async function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const d of await readdir(dir, { withFileTypes: true })) {
    if (d.name.startsWith('.')) continue;
    const p = join(dir, d.name);
    if (d.isDirectory()) out.push(...await walk(p));
    else out.push(p);
  }
  return out;
}

/* ================================================================
   inbox/
   ================================================================ */

export async function packNote(entry, { root, dry, vault }) {
  const { Capture, Notes } = shared();
  if (!vault && entry.public === false) return false;
  await Capture.noteFingerprint(entry);
  const file = Capture.externalNote(entry, vault);
  if (!file) return false;
  const bytes = Buffer.from(await file.blob.arrayBuffer());
  entry.derived = entry.derived || {};
  entry.derived.noteSha = await Notes.gitSha(bytes);
  let path = file.path;
  for (let n = 2; existsSync(join(root, path)); n++) {
    if ((await readFile(join(root, path))).equals(bytes)) {
      entry.note = path;
      return true;
    }
    path = file.path.replace(/\.md$/, '-' + n + '.md');
  }
  entry.note = path;
  if (!dry) {
    const dest = join(root, path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, bytes);
  }
  return true;
}

export async function ingestInbox(entries, { root, dry }) {
  const { Inbox, Schema } = shared();
  const dir = join(root, 'inbox');
  if (!existsSync(dir)) return 0;
  const ids = new Set(entries.map((e) => e.id));
  let made = 0;
  for (const abs of await walk(dir)) {
    const rel = posix(relative(root, abs));
    const kind = Inbox.kind(rel);
    if (!kind) continue;
    const size = (await stat(abs)).size;
    if (size > Inbox.MAX_BYTES) { console.log(`  inbox: ${rel} is over 100 MB, left where it is`); continue; }
    try {
      if (kind === 'text') {
        const entry = Inbox.fromText(rel, await readFile(abs, 'utf8'));
        if (entry && !ids.has(entry.id)) {
          await packNote(entry, { root, dry, vault: true });
          entries.push(entry);
          ids.add(entry.id);
          made++;
        }
        if (!dry) await rm(abs, { force: true });
        console.log(`  inbox: ${rel} → ${entry ? entry.id : 'empty, dropped'}`);
      } else {
        const { entry, to } = Inbox.fromMedia(rel, { size });
        if (!dry) {
          const dest = join(root, to);
          await mkdir(dirname(dest), { recursive: true });
          const paths = Schema.mediaPaths(entry);
          if (paths.length > 1) {
            for (let i = 0; i < paths.length; i++) {
              const start = i * Schema.MEDIA_PART_BYTES;
              await pipeline(createReadStream(abs, {
                start, end: Math.min(size, start + Schema.MEDIA_PART_BYTES) - 1
              }), createWriteStream(join(root, paths[i])));
            }
            await rm(abs, { force: true });
          } else if (existsSync(dest)) await rm(abs, { force: true });
          else await rename(abs, dest);
        }
        if (!ids.has(entry.id)) { entries.push(entry); ids.add(entry.id); made++; }
        console.log(`  inbox: ${rel} → ${entry.id} (${to})`);
      }
    } catch (err) {
      console.warn(`  ! inbox ${rel}: ${err.message}`);
    }
  }
  return made;
}

/* ================================================================
   notes/
   ================================================================ */

/* Returns what the indexes need: every note body by entry id, and
   every note on an entry. `makeEntries` is false on a public repo,
   whose note files are only ever published notes that already have
   their entries. */
export async function syncNotes(entries, { root, dry, makeEntries }) {
  const { Notes } = shared();
  const files = (await walk(join(root, 'notes'))).filter((p) => /\.md$/i.test(p));
  const byNote = new Map(entries.filter((e) => e.note).map((e) => [String(e.note).replace(/^\//, ''), e]));
  const bodies = [];
  const notesOn = [];
  let made = 0;
  let changed = 0;
  const seen = new Set();

  for (const abs of files) {
    const rel = posix(relative(root, abs));
    const buf = await readFile(abs);
    const text = buf.toString('utf8');
    const sha = await Notes.gitSha(buf);
    if (Notes.isAnnotation(rel)) {
      notesOn.push({ id: Notes.annotationOf(rel), path: rel, sha, text });
      continue;
    }
    if (!Notes.isNote(rel)) continue;
    seen.add(rel);
    let entry = byNote.get(rel);
    if (!entry) {
      if (!makeEntries) continue;
      const id = Notes.idForPath(rel);
      if (entries.some((e) => e.id === id)) continue;
      entry = Notes.entryForFile(rel, text, { sha, source: 'notes' });
      entries.push(entry);
      byNote.set(rel, entry);
      made++;
      console.log(`  notes: ${rel} → new entry ${entry.id}`);
    } else if ((entry.derived || {}).noteSha !== sha) {
      /* Edited somewhere that is not closet (Obsidian, git): the file
         is the person's words, so the preview follows it, and the
         note is understood again. */
      entry.text = Notes.preview(text);
      if (entry.derived && entry.derived.noteSha) delete entry.fingerprint;
      entry.derived = entry.derived || {};
      entry.derived.noteSha = sha;
      entry.derived.enrichVersion = 0;
      delete entry.derived.noteMissing;
      changed++;
      console.log(`  notes: ${rel} changed, preview refreshed`);
    }
    bodies.push({ id: entry.id, text });
  }

  /* A note whose file is gone: said so, never deleted here. */
  for (const [rel, entry] of byNote) {
    if (seen.has(rel)) continue;
    if (!existsSync(join(root, rel)) && makeEntries) {
      entry.derived = entry.derived || {};
      if (!entry.derived.noteMissing) console.log(`  notes: ${rel} is missing`);
      entry.derived.noteMissing = true;
    }
  }

  /* Links, resolved against the whole archive as it now is. */
  const resolve = Notes.resolver(entries);
  for (const { id, text } of bodies) {
    const entry = entries.find((e) => e.id === id);
    const ids = Notes.linkIds(text, resolve).filter((x) => x !== id);
    entry.derived = entry.derived || {};
    entry.derived.links = ids;
  }
  /* Inline notes link too ([[…]] typed in a short note). */
  for (const entry of entries) {
    if (entry.note || !entry.text || entry.text.indexOf('[[') === -1) continue;
    entry.derived = entry.derived || {};
    entry.derived.links = Notes.linkIds(entry.text, resolve).filter((x) => x !== entry.id);
  }
  const annotations = {};
  for (const n of notesOn) {
    annotations[n.id] = { sha: n.sha, links: Notes.linkIds(n.text, resolve).filter((x) => x !== n.id) };
  }

  if (made || changed) console.log(`notes     ${made} new from files, ${changed} changed`);
  return { bodies, notesOn, annotations };
}

/* ================================================================
   index/words.json and index/notes.json
   ================================================================ */

const STOP = new Set(('the and for are but not you all any can had her was one our out has him his how its may new now old see two way who did get let put say she too use that this with from have they will your what when were there their which them then than into been more some such only also just very about after other could would should these those where while because').split(' '));

/* { v, docs: [[id, where]], words: { stem: [doc, …] } }: every word
   of the long text closet keeps, folded and stemmed as lib/query.js
   does, so a search for a word deep inside a note or an article
   finds it. Private repos only. */
export async function writeIndexes(entries, notes, { root, dry, privateRepo }) {
  const { Query, Notes } = shared();
  const out = { wrote: [] };
  const index = join(root, 'index');
  const docs = [];
  const words = new Map();

  function add(id, where, text) {
    const at = docs.length;
    docs.push([id, where]);
    const seen = new Set();
    for (const w of Query.wordsOf(text)) {
      if (w.length < 3 || w.length > 30 || STOP.has(w) || /^\d+$/.test(w)) continue;
      const s = Query.stem(w);
      if (seen.has(s)) continue;
      seen.add(s);
      if (!words.has(s)) words.set(s, []);
      words.get(s).push(at);
    }
  }

  if (privateRepo) {
    for (const b of notes.bodies) add(b.id, 'in the note', Notes.frontMatter(b.text).body);
    for (const n of notes.notesOn) add(n.id, 'in your note on it', Notes.frontMatter(n.text).body);
    for (const e of entries) {
      const p = e.derived && e.derived.content;
      if (!p) continue;
      const abs = join(root, String(p).replace(/^\//, ''));
      if (existsSync(abs)) add(e.id, 'in the archived article', await readFile(abs, 'utf8'));
    }
  }

  if (dry) return out;
  await mkdir(index, { recursive: true });
  if (privateRepo && docs.length) {
    const sorted = {};
    [...words.keys()].sort().forEach((k) => { sorted[k] = words.get(k); });
    const text = JSON.stringify({ v: 1, docs, words: sorted }) + '\n';
    await writeFile(join(index, 'words.json'), text);
    out.wrote.push(`words.json (${docs.length} texts, ${words.size} words, ${Math.round(text.length / 1024)} KB)`);
  }
  if (privateRepo) {
    const text = JSON.stringify({ v: 1, annotations: notes.annotations }, null, 1) + '\n';
    await writeFile(join(index, 'notes.json'), text);
    out.wrote.push(`notes.json (${Object.keys(notes.annotations).length} notes on entries)`);
  }
  return out;
}
