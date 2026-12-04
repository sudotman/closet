/* ------------------------------------------------------------------
   closet · tools/enrich/lib/util.mjs
   Small shared things. Notably `optional()`, which is how every
   heavy dependency in this pipeline is loaded: lazily, and in a way
   that degrades to "skip that enricher" rather than "the run died".
   ------------------------------------------------------------------ */

import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

/* Where this code lives, and where the archive it works on lives.
   The same unless CLOSET_ROOT points elsewhere, which is how a vault
   repository runs this code against its own entries.json. */
export const CODE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export function dataRoot() {
  return process.env.CLOSET_ROOT ? resolve(process.env.CLOSET_ROOT) : CODE_ROOT;
}

/* lib/schema.js, the one entry model the browser uses too. */
export const Schema = createRequire(import.meta.url)(join(CODE_ROOT, 'lib', 'schema.js'));

const loaded = new Map();

/* Import a module that may not be installed, and may be enormous.
   Returns null instead of throwing, exactly once per module. */
export async function optional(name) {
  if (loaded.has(name)) return loaded.get(name);
  let mod = null;
  try {
    mod = await import(name);
  } catch (err) {
    console.warn(`  ~ ${name} unavailable — skipping what needs it`);
    mod = null;
  }
  loaded.set(name, mod);
  return mod;
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return ''; }
}

export function absolute(base, maybeRelative) {
  if (!maybeRelative) return '';
  try { return new URL(maybeRelative, base).href; }
  catch { return ''; }
}

export function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function clean(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return max && s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

/* Tags never to suggest for an entry: the ones it already has, and the
   ones its owner dismissed (`dismissedTags`, written by the canvas). */
export function excludedTags(entry) {
  const norm = (t) => String(t).toLowerCase().replace(/^#/, '').trim();
  return new Set([
    ...((entry && entry.tags) || []),
    ...((entry && entry.dismissedTags) || [])
  ].map(norm).filter(Boolean));
}

export function countWords(text) {
  const t = String(text || '').trim();
  return t ? t.split(/\s+/).length : 0;
}

/* Honest about being a bot, and carries nothing that identifies
   whoever owns the archive. */
export const UA =
  'Mozilla/5.0 (compatible; closet-enrich/1.0; +https://github.com/topics/bookmarking)';

const MAX_BYTES = 8 * 1024 * 1024;

export async function fetchWithLimit(url, { timeout = 20000, accept } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': UA,
        Accept: accept || 'text/html,application/xhtml+xml,*/*;q=0.8',
        'Accept-Language': 'en'
      }
    });

    const length = Number(res.headers.get('content-length') || 0);
    if (length > MAX_BYTES) {
      return { res, tooBig: true, buffer: null };
    }

    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MAX_BYTES) return { res, tooBig: true, buffer: null };
    return { res, tooBig: false, buffer };
  } finally {
    clearTimeout(timer);
  }
}

/* Run jobs with a ceiling on how many are in flight. Politeness as
   much as anything: this walks other people's servers. */
export async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function run() {
    while (cursor < items.length) {
      const i = cursor++;
      try {
        results[i] = await worker(items[i], i);
      } catch (err) {
        results[i] = { error: err };
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, run)
  );
  return results;
}
