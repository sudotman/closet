#!/usr/bin/env node
/* ------------------------------------------------------------------
   closet · tools/enrich/transcribe.mjs
   What is said in saved videos, as text: `derived.transcript` (and
   `transcriptLang`), searched and embedded like OCR is for pictures.
   Run by .github/workflows/enrich.yml before index.mjs, so a new
   video's summary can use what it says.

     node transcribe.mjs              transcribe videos that have none yet
     node transcribe.mjs --count      print how many are waiting, write nothing
     node transcribe.mjs --budget 600 stop starting new ones after ~600 s
     node transcribe.mjs --import DIR take whisper.cpp JSON already made
                                      (DIR/<id>.json), e.g. a first pass
                                      run on a faster machine
     node transcribe.mjs --dry        report, write nothing

   Uses whisper.cpp (`whisper-cli`) with its voice-activity model and
   ffmpeg. Environment:
     CLOSET_ROOT           the archive (default: this repo)
     CLOSET_WHISPER_BIN    default whisper-cli on PATH
     CLOSET_WHISPER_MODEL  default ~/.cache/closet-whisper/ggml-large-v3-turbo-q5_0.bin
     CLOSET_WHISPER_VAD    default ~/.cache/closet-whisper/ggml-silero-v5.1.2.bin
     CLOSET_TRANSCRIBE_LEFT  file to write the number left over to (CI
                           keeps the run open for a retry when it isn't 0)

   A video file in a CI checkout is left out (sparse checkout); its
   blob is fetched on demand with `git show`, used and deleted.

   Every video tried gets `transcriptAt`, even one with no speech, so
   it is not tried again. Whisper invents short lines over music and
   silence ("Thank you.") — those are dropped, not stored.
   Writes only `derived`.
   ------------------------------------------------------------------ */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

import { CODE_ROOT, dataRoot, nowIso } from './lib/util.mjs';
import { Archive, readArchive, writeArchive } from './lib/archive.mjs';

const run = promisify(execFile);
const Schema = createRequire(import.meta.url)(join(CODE_ROOT, 'lib', 'schema.js'));

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const ROOT = dataRoot();
const DRY = flag('--dry');
const COUNT = flag('--count');
const IMPORT = value('--import');
const BUDGET = Number(value('--budget') || 0) * 1000;

const CACHE = join(homedir(), '.cache', 'closet-whisper');
const BIN = process.env.CLOSET_WHISPER_BIN || 'whisper-cli';
const MODEL = process.env.CLOSET_WHISPER_MODEL || join(CACHE, 'ggml-large-v3-turbo-q5_0.bin');
const VAD = process.env.CLOSET_WHISPER_VAD || join(CACHE, 'ggml-silero-v5.1.2.bin');

const VIDEO = /\.(mp4|webm|mov|m4v)$/i;

/* Lines Whisper is known to make up over music, applause or silence. */
const PHANTOMS = [
  /^(thank you|thanks)( (so much|very much|for watching))?[.!]*$/i,
  /^(please )?(like (and|&) )?subscribe[.!]*$/i,
  /^you[.!]*$/i,
  /^(bye|okay|oh)[.!]*$/i,
  /^[\s.♪♫*-]*$/,
  /^\[?(music|applause|laughter|silence|no speech)\]?[.!]*$/i,
  /^\(?(music|applause|laughter)\)?[.!]*$/i
];

/* whisper.cpp's JSON (-oj) → { text, lang }, or text '' when what it
   heard is not speech worth keeping. */
export function fromWhisper(json) {
  const lang = (json && json.result && json.result.language) || '';
  const lines = ((json && json.transcription) || [])
    .map((s) => String(s.text || '').replace(/\s+/g, ' ').trim())
    .filter((t) => t && !PHANTOMS.some((re) => re.test(t)));
  /* The same line over and over is the other way it fails on music. */
  const sentences = lines.join(' ').split(/(?<=[.!?।])\s+/).map((t) => t.trim()).filter(Boolean);
  const kept = sentences.filter((t, i) => t.toLowerCase() !== String(sentences[i - 1] || '').toLowerCase());
  const text = kept.join(' ').replace(/\s+/g, ' ').trim();
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const distinct = new Set(words.map((w) => w.toLowerCase())).size;
  if (words.length < 6) return { text: '', lang };
  if (words.length >= 20 && distinct / words.length < 0.25) return { text: '', lang };
  return { text: text.slice(0, 6000), lang };
}

function apply(entry, heard) {
  const d = (entry.derived = entry.derived || {});
  if (heard.text) {
    d.transcript = heard.text;
    if (heard.lang) d.transcriptLang = heard.lang;
  }
  d.transcriptAt = nowIso();
}

function waiting(entry) {
  const d = entry.derived || {};
  return Schema.layoutOf(entry) === 'video' && !entry.__deleted && VIDEO.test(entry.src || '') &&
    String(entry.src).startsWith('/uploads/') && !d.transcriptAt;
}

async function hear(entry, work) {
  const rel = entry.src.slice(1);
  const video = join(work, 'v');
  const wav = join(work, 'a.wav');
  let file = join(ROOT, rel);
  if (!existsSync(file)) {
    /* Out of the sparse checkout: read the blob (fetched on demand). */
    const { stdout } = await run('git', ['show', 'HEAD:' + rel], { cwd: ROOT, encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 });
    await writeFile(video, stdout);
    file = video;
  }
  try {
    await run('ffmpeg', ['-loglevel', 'error', '-y', '-i', file, '-vn', '-ar', '16000', '-ac', '1', wav]);
  } catch {
    return { text: '', lang: '' };   // no audio track
  }
  await run(BIN, ['-m', MODEL, '--vad', '-vm', VAD, '-l', 'auto', '-oj', '-np', '-of', join(work, 'a'), wav],
    { maxBuffer: 64 * 1024 * 1024 });
  const heard = fromWhisper(JSON.parse(await readFile(join(work, 'a.json'), 'utf8')));
  await rm(video, { force: true }); await rm(wav, { force: true }); await rm(join(work, 'a.json'), { force: true });
  return heard;
}

async function main() {
  const snapshot = await readArchive(ROOT);
  const entries = snapshot.rows.map((r, i) => Schema.normalise(r, i));
  const todo = entries.filter(waiting);
  if (COUNT) { console.log(todo.length); return; }
  console.log(`to transcribe ${todo.length}`);

  let done = 0, spoken = 0;
  if (IMPORT) {
    const have = new Set((await readdir(IMPORT)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)));
    for (const entry of todo) {
      if (!have.has(entry.id)) continue;
      const heard = fromWhisper(JSON.parse(await readFile(join(IMPORT, entry.id + '.json'), 'utf8')));
      apply(entry, heard);
      done++; if (heard.text) spoken++;
    }
  } else if (todo.length) {
    if (!existsSync(MODEL) || !existsSync(VAD)) {
      console.log(`no whisper model at ${MODEL}; skipping`);
      return;
    }
    const started = Date.now();
    const work = await mkdtemp(join(tmpdir(), 'closet-whisper-'));
    for (const entry of todo) {
      if (BUDGET && Date.now() - started > BUDGET) break;
      try {
        const heard = await hear(entry, work);
        apply(entry, heard);
        done++; if (heard.text) spoken++;
        console.log(`  ${entry.id}: ${heard.text ? heard.lang + ' · ' + heard.text.slice(0, 60) : '(no speech)'}`);
      } catch (err) {
        console.warn(`  ! ${entry.id}: ${String(err.message).split('\n')[0]}`);
      }
    }
    await rm(work, { recursive: true, force: true });
  }

  const left = todo.length - done;
  console.log(`transcribed ${done} (${spoken} with speech), ${left} left`);
  if (process.env.CLOSET_TRANSCRIBE_LEFT && !DRY) await writeFile(process.env.CLOSET_TRANSCRIBE_LEFT, String(left));
  if (DRY || !done) return;
  await writeArchive(ROOT, Archive.plan(snapshot, entries.map(Schema.compact)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
