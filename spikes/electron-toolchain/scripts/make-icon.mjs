// Generates a placeholder application icon: build/icon.ico with 16, 24, 32, 48, 64, 128
// and 256 px images (PNG-compressed entries, which Windows Vista and later read), plus
// build/icon.png (256 px). No dependencies: a tiny software rasteriser and PNG encoder.
// The real icon will replace these two files; nothing else has to change.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function encodePng(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** A blue rounded square with a white pipe elbow. Drawn in unit coordinates, 4x4 supersampled. */
function draw(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const SS = 4;
  const inside = (u, v) => {
    // rounded square, radius 0.18
    const r = 0.18;
    const dx = Math.max(r - u, 0, u - (1 - r));
    const dy = Math.max(r - v, 0, v - (1 - r));
    return dx * dx + dy * dy <= r * r;
  };
  const pipe = (u, v) => {
    const w = 0.16; // pipe thickness
    const horizontal = v >= 0.62 && v <= 0.62 + w && u >= 0.2 && u <= 0.72;
    const vertical = u >= 0.56 && u <= 0.56 + w && v >= 0.2 && v <= 0.78;
    const flangeA = u >= 0.2 && u <= 0.26 && v >= 0.57 && v <= 0.83;
    const flangeB = v >= 0.2 && v <= 0.26 && u >= 0.51 && u <= 0.77;
    return horizontal || vertical || flangeA || flangeB;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let cover = 0;
      let white = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / size;
          const v = (y + (sy + 0.5) / SS) / size;
          if (inside(u, v)) {
            cover++;
            if (pipe(u, v)) white++;
          }
        }
      }
      const n = SS * SS;
      const a = cover / n;
      const wmix = cover ? white / cover : 0;
      const o = (y * size + x) * 4;
      rgba[o] = Math.round(21 + (255 - 21) * wmix);
      rgba[o + 1] = Math.round(101 + (255 - 101) * wmix);
      rgba[o + 2] = Math.round(192 + (255 - 192) * wmix);
      rgba[o + 3] = Math.round(a * 255);
    }
  }
  return rgba;
}

const pngs = SIZES.map((size) => ({ size, png: encodePng(size, draw(size)) }));

// ICO container: ICONDIR (6 bytes) + one ICONDIRENTRY (16 bytes) per image + the image data.
const header = Buffer.alloc(6 + 16 * pngs.length);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(pngs.length, 4);
let offset = header.length;
pngs.forEach(({ size, png }, i) => {
  const e = 6 + 16 * i;
  header[e] = size === 256 ? 0 : size; // 0 means 256
  header[e + 1] = size === 256 ? 0 : size;
  header[e + 2] = 0; // palette
  header[e + 3] = 0; // reserved
  header.writeUInt16LE(1, e + 4); // colour planes
  header.writeUInt16LE(32, e + 6); // bits per pixel
  header.writeUInt32LE(png.length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += png.length;
});

await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'icon.ico'), Buffer.concat([header, ...pngs.map((p) => p.png)]));
await writeFile(path.join(outDir, 'icon.png'), pngs[pngs.length - 1].png);
console.log(`build/icon.ico: ${pngs.length} sizes (${SIZES.join(', ')}), ${offset} bytes`);
