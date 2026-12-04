/* ------------------------------------------------------------------
   closet · tools/enrich/lib/media.mjs
   Pictures: fetched, shrunk, measured, read. Palette and blurhash
   come from ../../lib/, the same code the browser runs at capture.
   ------------------------------------------------------------------ */

import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, extname } from 'node:path';
import { optional, fetchWithLimit, slugify, CODE_ROOT, UA } from './util.mjs';

const require = createRequire(import.meta.url);

/* Order matters: enrich-local reads ClosetBlur off the global. */
const Schema = require('../../../lib/schema.js');
const Blur = require('../../../lib/blurhash.js');
const Local = require('../../../lib/enrich-local.js');

const EXT_FOR = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
  'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg',
  'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico'
};

const VIDEO_EXT_FOR = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v'
};

/* A video file saved by its url, brought into the archive: streamed,
   capped at `maxBytes`, and written as one file, or as numbered parts
   (name.mp4.001, .002…) above `partBytes`, which is how an upload too
   big for one git file is kept (Schema.mediaPaths). Writes nothing
   when `dry`. Returns { ok, name, files, bytes, parts } or
   { ok: false, error, status, unreachable, tooBig }. */
export async function downloadVideo(url, destDir, stem, { maxBytes, partBytes, dry = false, timeout = 600000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    let res;
    try {
      res = await fetch(url, {
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': UA, Accept: 'video/*,*/*;q=0.5' }
      });
    } catch (err) {
      return { ok: false, unreachable: true, error: err.message };
    }
    if (!res.ok) return { ok: false, status: res.status, error: 'HTTP ' + res.status };
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    /* A page, not a file (a login wall, an expired link): leave it. */
    if (type && !/^video\//.test(type) && type !== 'application/octet-stream') {
      res.body && res.body.cancel().catch(() => {});
      return { ok: false, error: 'not a video file (' + type + ')' };
    }
    const length = Number(res.headers.get('content-length') || 0);
    if (length > maxBytes) {
      res.body && res.body.cancel().catch(() => {});
      return { ok: false, tooBig: true, error: 'too big (' + Math.round(length / 1048576) + ' MB)' };
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of res.body) {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        controller.abort();
        return { ok: false, tooBig: true, error: 'too big (over ' + Math.round(maxBytes / 1048576) + ' MB)' };
      }
      chunks.push(chunk);
    }
    if (!bytes) return { ok: false, error: 'empty file' };
    const buffer = Buffer.concat(chunks, bytes);
    const ext = VIDEO_EXT_FOR[type] || extname(new URL(url).pathname).replace('.', '').toLowerCase() || 'mp4';
    const name = `${slugify(stem) || 'video'}.${ext}`;
    const count = bytes > partBytes ? Math.ceil(bytes / partBytes) : 1;
    const files = count === 1 ? [name]
      : Array.from({ length: count }, (_, i) => name + '.' + String(i + 1).padStart(3, '0'));
    if (!dry) {
      await mkdir(destDir, { recursive: true });
      for (let i = 0; i < count; i++) {
        await writeFile(join(destDir, files[i]), count === 1 ? buffer : buffer.subarray(i * partBytes, (i + 1) * partBytes));
      }
    }
    return { ok: true, name, files, bytes, parts: count };
  } finally {
    clearTimeout(timer);
  }
}

export async function readUpload(entry, root) {
  const names = Schema.mediaPaths(entry);
  if (!names.length) return null;
  const paths = names.map((name) => join(root, name));
  if (!paths.every(existsSync)) return null;
  if (paths.length === 1) return readFile(paths[0]);
  const bytes = Buffer.concat(await Promise.all(paths.map((path) => readFile(path))));
  if (bytes.length !== entry.size) throw new Error('incomplete upload ' + entry.src);
  return bytes;
}

export async function download(url, destDir, stem) {
  let fetched;
  try {
    fetched = await fetchWithLimit(url, { accept: 'image/*,*/*;q=0.8' });
  } catch (err) {
    return { ok: false, error: err.message };
  }

  const { res, buffer, tooBig } = fetched;
  if (!res.ok || tooBig || !buffer || !buffer.length) {
    return { ok: false, error: tooBig ? 'too big' : `HTTP ${res.status}` };
  }

  const type = (res.headers.get('content-type') || '').split(';')[0].trim();
  const ext = EXT_FOR[type] || extname(new URL(url).pathname).replace('.', '') || 'jpg';
  const name = `${slugify(stem) || 'file'}.${ext}`;
  const path = join(destDir, name);

  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buffer);
  return { ok: true, path, buffer, type, bytes: buffer.length };
}

/* One picture from inside an article, saved for the archive as a
   webp no wider than 1280px. `dest` is the path without extension.
   Skips what is too small to be content (icons, trackers) once its
   real size is known. Returns { ok, path, bytes } or { ok: false }. */
export async function archiveImage(url, dest, { minWidth = 120 } = {}) {
  const sharpMod = await optional('sharp');
  if (!sharpMod) return { ok: false, error: 'no sharp' };
  const sharp = sharpMod.default || sharpMod;
  let fetched;
  try {
    fetched = await fetchWithLimit(url, { accept: 'image/avif,image/webp,image/*;q=0.8' });
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const { res, buffer, tooBig } = fetched;
  if (!res.ok || tooBig || !buffer || !buffer.length) {
    return { ok: false, error: tooBig ? 'too big' : `HTTP ${res.status}` };
  }
  try {
    const img = sharp(buffer, { failOn: 'none', animated: false });
    const meta = await img.metadata();
    if (!meta.width || meta.width < minWidth) return { ok: false, error: 'too small' };
    const path = `${dest}.webp`;
    await mkdir(dirname(path), { recursive: true });
    const info = await img.rotate()
      .resize(1280, null, { withoutEnlargement: true })
      .webp({ quality: 76 })
      .toFile(path);
    return { ok: true, path, bytes: info.size };
  } catch (err) {
    return { ok: false, error: 'not an image: ' + err.message };
  }
}

/* ---------------- measurement ----------------
   sharp's raw RGBA is the same shape as the browser's getImageData,
   so the shared functions take it unmodified. */

export async function describe(buffer) {
  const out = { dims: null, palette: [], blur: '' };
  const sharpMod = await optional('sharp');
  if (!sharpMod) return out;
  const sharp = sharpMod.default || sharpMod;

  try {
    const image = sharp(buffer, { failOn: 'none' });
    const meta = await image.metadata();
    out.dims = meta.width && meta.height ? [meta.width, meta.height] : null;

    const small = await sharp(buffer, { failOn: 'none' })
      .resize(48, 48, { fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    out.palette = Local.palette(
      { data: new Uint8ClampedArray(small.data) },
      5
    );

    const tiny = await sharp(buffer, { failOn: 'none' })
      .resize(32, 32, { fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    out.blur = Blur.encode(
      new Uint8ClampedArray(tiny.data),
      tiny.info.width,
      tiny.info.height,
      4, 3
    );
  } catch (err) {
    console.warn('  ~ could not describe image:', err.message);
  }
  return out;
}

/* ---------------- derivatives ----------------
   webp at 640 and 1280 wide next to the original (never upscaled).
   Returns every width that exists afterwards, including ones an
   earlier run made; the card builds its srcset from that list. */
export async function derivatives(buffer, path) {
  const sharpMod = await optional('sharp');
  if (!sharpMod) return [];
  const sharp = sharpMod.default || sharpMod;

  const base = path.replace(/\.[^.]+$/, '');
  const have = [];

  let sourceWidth = 0;
  try {
    const meta = await sharp(buffer, { failOn: 'none' }).metadata();
    sourceWidth = meta.width || 0;
  } catch { return []; }

  for (const width of [640, 1280]) {
    const dest = `${base}@${width}.webp`;
    if (existsSync(dest)) { have.push(width); continue; }
    if (sourceWidth && sourceWidth <= width) continue;   /* never upscale */
    try {
      await sharp(buffer, { failOn: 'none' })
        .resize(width, null, { withoutEnlargement: true })
        .webp({ quality: 78 })
        .toFile(dest);
      have.push(width);
    } catch (err) {
      console.warn('  ~ derivative failed:', err.message);
    }
  }
  return have;
}

/* ---------------- OCR ----------------
   Text inside screenshots and scans, so search can find it. */

let worker = null;

export async function ocr(buffer) {
  const tess = await optional('tesseract.js');
  if (!tess) return '';

  try {
    if (!worker) {
      /* ~5 MB of language data, fetched once into a cached dir. */
      const cachePath = process.env.CLOSET_TESS_CACHE || join(CODE_ROOT, '.cache', 'tesseract');
      await mkdir(cachePath, { recursive: true });
      worker = await tess.createWorker('eng', 1, { logger: () => {}, cachePath });
    }
    /* Upscale small images; tesseract is much better above ~300dpi. */
    const sharpMod = await optional('sharp');
    let input = buffer;
    if (sharpMod) {
      const sharp = sharpMod.default || sharpMod;
      const meta = await sharp(buffer, { failOn: 'none' }).metadata();
      if (meta.width && meta.width < 1000) {
        input = await sharp(buffer, { failOn: 'none' })
          .resize(Math.round(meta.width * 2), null)
          .grayscale()
          .toBuffer();
      }
    }

    const { data } = await worker.recognize(input);
    const text = String(data.text || '').replace(/\s+/g, ' ').trim();

    /* Tesseract on a photograph returns confident nonsense. Low mean
       confidence or a soup of one-character "words" means there was
       no text there, and a bad OCR string poisons search. */
    if (!text || text.length < 6) return '';
    if (typeof data.confidence === 'number' && data.confidence < 60) return '';
    const words = text.split(' ');
    const junk = words.filter((w) => w.length <= 2).length / words.length;
    if (junk > 0.5) return '';

    return text.slice(0, 2000);
  } catch (err) {
    console.warn('  ~ ocr failed:', err.message);
    return '';
  }
}

export async function closeOcr() {
  if (worker) {
    try { await worker.terminate(); } catch { /* nothing to do */ }
    worker = null;
  }
}

