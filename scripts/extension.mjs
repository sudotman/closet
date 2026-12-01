#!/usr/bin/env node
/* ------------------------------------------------------------------
   closet · scripts/extension.mjs
   An extension can only load files inside its own folder, so the
   site's shared code is copied into extension/vendor/. Run this
   after changing anything in lib/ or admin/github.js, then reload
   the extension (and, for Safari, rebuild in Xcode).

     node scripts/extension.mjs           copy + icons
     node scripts/extension.mjs --check   exit 1 if vendor/ is stale
   ------------------------------------------------------------------ */

import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { iconPng } from './icons.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ext = join(root, 'extension');
const vendor = join(ext, 'vendor');

const SHARED = {
  'schema.js': 'lib/schema.js',
  'blurhash.js': 'lib/blurhash.js',
  'enrich-local.js': 'lib/enrich-local.js',
  'card.js': 'card.js',
  'store.js': 'lib/store.js',
  'github.js': 'admin/github.js',
  'vault.js': 'lib/vault.js',
  'capture.js': 'lib/capture.js'
};

const check = process.argv.includes('--check');
let stale = 0;

mkdirSync(vendor, { recursive: true });
for (const [name, from] of Object.entries(SHARED)) {
  const src = join(root, from);
  const dest = join(vendor, name);
  const same = existsSync(dest) && readFileSync(dest).equals(readFileSync(src));
  if (same) continue;
  stale++;
  if (check) { console.log(`stale  vendor/${name}  (from ${from})`); continue; }
  copyFileSync(src, dest);
  console.log(`copied ${from.padEnd(22)} → extension/vendor/${name}`);
}

if (check) {
  if (stale) { console.log('\nrun: node scripts/extension.mjs'); process.exit(1); }
  console.log('extension/vendor is up to date');
  process.exit(0);
}

mkdirSync(join(ext, 'icons'), { recursive: true });
for (const size of [16, 32, 48, 128]) {
  writeFileSync(join(ext, 'icons', `icon-${size}.png`), iconPng(size));
}
console.log(`icons  16 32 48 128 → extension/icons/`);
console.log(stale ? `\n${stale} file(s) updated — reload the extension` : '\nvendor/ already current');
