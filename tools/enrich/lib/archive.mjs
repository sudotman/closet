/* ------------------------------------------------------------------
   closet · tools/enrich/lib/archive.mjs
   File access for the shared archive format, used by CI and migration.
   ------------------------------------------------------------------ */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { CODE_ROOT } from './util.mjs';

const require = createRequire(import.meta.url);
export const Archive = require(join(CODE_ROOT, 'lib', 'archive.js'));

export async function readArchive(root) {
  return Archive.load(async (path) => {
    try { return { text: await readFile(join(root, path), 'utf8') }; }
    catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  });
}

export async function writeArchive(root, changes) {
  for (const file of changes) {
    if (file.remove) await rm(join(root, file.path), { force: true });
    else {
      const path = join(root, file.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.text);
    }
  }
}
