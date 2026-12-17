// Generates the benchmark fixtures of this spike under tmp/fixtures (git-ignored):
//   tiles/tile-000.png ... tile-299.png   300 distinct 512x512 greyscale PNGs of roughly 60 KB
//   big/big-300mb.bin                     300 MB; the little-endian uint32 at offset o is o/4
// Deterministic: the same bytes on every run and every machine.
import { createWriteStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'tmp', 'fixtures');
const TILE_COUNT = 300;
const TILE_SIZE = 512;
const BIG_BYTES = 300 * 1024 * 1024;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** 8-bit greyscale PNG. `noisyRows` rows of noise make the file land near the wanted size. */
function makeTile(index, noisyRows) {
  const rnd = mulberry32(1000 + index);
  const raw = Buffer.alloc((TILE_SIZE + 1) * TILE_SIZE);
  for (let y = 0; y < TILE_SIZE; y++) {
    const row = y * (TILE_SIZE + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < TILE_SIZE; x++) {
      let v = 255; // paper
      if (y < noisyRows) v = Math.floor(rnd() * 256); // scanner speckle band
      if (x % 64 === (index * 7) % 64 || y % 64 === (index * 11) % 64) v = 0; // drawing lines
      raw[row + 1 + x] = v;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(TILE_SIZE, 0);
  ihdr.writeUInt32BE(TILE_SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // colour type: greyscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

await mkdir(path.join(root, 'tiles'), { recursive: true });
await mkdir(path.join(root, 'big'), { recursive: true });

let total = 0;
for (let i = 0; i < TILE_COUNT; i++) {
  const png = makeTile(i, 116);
  total += png.length;
  await writeFile(path.join(root, 'tiles', `tile-${String(i).padStart(3, '0')}.png`), png);
}
console.log(`${TILE_COUNT} tiles, mean ${(total / TILE_COUNT / 1024).toFixed(1)} KB, total ${(total / 1048576).toFixed(1)} MB`);

const bigPath = path.join(root, 'big', 'big-300mb.bin');
const existing = await stat(bigPath).catch(() => null);
if (existing?.size === BIG_BYTES) {
  console.log(`big file already present (${BIG_BYTES} bytes)`);
} else {
  const out = createWriteStream(bigPath);
  const CHUNK = 4 * 1024 * 1024;
  for (let offset = 0; offset < BIG_BYTES; offset += CHUNK) {
    const buf = Buffer.allocUnsafe(CHUNK);
    for (let i = 0; i < CHUNK; i += 4) buf.writeUInt32LE(((offset + i) / 4) >>> 0, i);
    if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve(undefined))));
  console.log(`big file written: ${(await stat(bigPath)).size} bytes`);
}
// A file OUTSIDE the served root, used by the path-traversal tests.
await writeFile(path.join(root, '..', 'outside-secret.txt'), 'this file is outside the served root\n');
