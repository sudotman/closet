#!/usr/bin/env node
/* ------------------------------------------------------------------
   closet · scripts/icons.mjs
   Rasterise favicon.svg's mark into the PNGs a PWA needs to be
   installable. Android will not offer to install without a 192 and a
   512, and it will not render an SVG icon on the home screen.

   Written by hand rather than reached for with a library: the mark is
   a hexagon, a dot and a rounded rectangle, and PNG is a header, a
   deflate stream and a CRC. zlib is in node. Nothing to install, and
   the icons regenerate deterministically from this file.

     node scripts/icons.mjs
   ------------------------------------------------------------------ */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'icons');

/* ---------------- the mark, in a 64×64 design space ---------------- */

const BG = [0x0b, 0x0b, 0x0d];
const ACID = [0xb9, 0xff, 0x66];
const ICE = [0x9c, 0xd6, 0xff];

const HEX = [
  [32, 12], [52, 24], [52, 40], [32, 52], [12, 40], [12, 24]
];
const STROKE = 3;
const DOT = { x: 32, y: 32, r: 5 };

function lerp(a, b, t) { return a + (b - a) * t; }

function gradientAt(x, y) {
  const t = Math.max(0, Math.min(1, (x / 64 + y / 64) / 2));
  return [
    lerp(ACID[0], ICE[0], t),
    lerp(ACID[1], ICE[1], t),
    lerp(ACID[2], ICE[2], t)
  ];
}

function distToSegment(px, py, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const wx = px - a[0], wy = py - a[1];
  const len2 = vx * vx + vy * vy;
  let t = len2 ? (wx * vx + wy * vy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const dx = px - (a[0] + t * vx);
  const dy = py - (a[1] + t * vy);
  return Math.hypot(dx, dy);
}

function distToHex(x, y) {
  let d = Infinity;
  for (let i = 0; i < HEX.length; i++) {
    d = Math.min(d, distToSegment(x, y, HEX[i], HEX[(i + 1) % HEX.length]));
  }
  return d;
}

/* Signed distance to a rounded rectangle, used for the tile itself. */
function insideRoundedRect(x, y, size, radius) {
  const cx = Math.min(Math.max(x, radius), size - radius);
  const cy = Math.min(Math.max(y, radius), size - radius);
  if (x >= radius && x <= size - radius) return y >= 0 && y <= size;
  if (y >= radius && y <= size - radius) return x >= 0 && x <= size;
  return Math.hypot(x - cx, y - cy) <= radius;
}

/* Colour of one point in design space. Returns [r,g,b,a] 0-255. */
function shade(x, y, { maskable }) {
  const tile = maskable
    ? true                                  /* maskable fills the whole square */
    : insideRoundedRect(x, y, 64, 14);
  if (!tile) return [0, 0, 0, 0];

  let out = [...BG, 255];

  /* The content is inset on maskable icons so the launcher can crop
     it to a circle without clipping the hexagon. */
  const scale = maskable ? 0.64 : 1;
  const mx = (x - 32) / scale + 32;
  const my = (y - 32) / scale + 32;

  const dHex = Math.abs(distToHex(mx, my) - 0) - STROKE / 2;
  const dDot = Math.hypot(mx - DOT.x, my - DOT.y) - DOT.r;
  const d = Math.min(dHex, dDot);

  if (d <= 0) out = [...gradientAt(mx, my), 255];
  return out;
}

/* ---------------- raster ---------------- */

function render(size, opts = {}) {
  const SS = 4;                               /* supersample for edges */
  const px = Buffer.alloc(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const dx = ((x + (sx + 0.5) / SS) / size) * 64;
          const dy = ((y + (sy + 0.5) / SS) / size) * 64;
          const c = shade(dx, dy, opts);
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
        }
      }
      const n = SS * SS;
      const i = (y * size + x) * 4;
      px[i] = a ? Math.round(r / a) : 0;
      px[i + 1] = a ? Math.round(g / a) : 0;
      px[i + 2] = a ? Math.round(b / a) : 0;
      px[i + 3] = Math.round(a / n);
    }
  }
  return px;
}

/* ---------------- PNG ---------------- */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(pixels, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;        /* bit depth */
  ihdr[9] = 6;        /* RGBA */
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  /* One filter byte (0 = none) in front of every scanline. */
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------------- write ---------------- */

const jobs = [
  ['icon-192.png', 192, {}],
  ['icon-512.png', 512, {}],
  ['icon-maskable-192.png', 192, { maskable: true }],
  ['icon-maskable-512.png', 512, { maskable: true }],
  ['apple-touch-icon.png', 180, { maskable: true }]
];

/* scripts/extension.mjs draws the toolbar icons with the same code. */
export function iconPng(size, opts = {}) {
  return png(render(size, opts), size);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(outDir, { recursive: true });
  for (const [name, size, opts] of jobs) {
    const buf = iconPng(size, opts);
    writeFileSync(join(outDir, name), buf);
    console.log(`${name.padEnd(26)} ${size}×${size}  ${(buf.length / 1024).toFixed(1)} KB`);
  }
  console.log(`\nwrote ${jobs.length} icons to icons/`);
}
