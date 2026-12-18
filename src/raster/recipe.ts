/**
 * The tile recipe, its key, tile file names and the manifest (docs/ARCHITECTURE.md 8.8).
 *
 * A tile set lives in `<cacheRoot>/<projectId>/<sheetId>/<recipeId>/`. `recipeId` is the
 * first 16 hex digits of the SHA-256 of the canonical JSON of the recipe WITHOUT its
 * `format` (the format is decided while rendering and recorded in the manifest). Anything
 * that could change a pixel is in the recipe, so a change of it is a new folder.
 */
import { tileKey } from '../core/index';
import type { Id, TileCoord } from '../core/index';
import type { TileManifest, TileRecipe, TileSetKey } from '../platform/types';
import { PDF_RENDERER, RASTER_VERSION, TILE_SIZE } from './constants';
import type { SheetNote } from './api';

export type TileFormat = TileRecipe['format'];
export type RecipeKey = Omit<TileRecipe, 'format'>;

/** JSON with the keys of every object in code-unit order and no white space: one text per value. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('canonicalJson: a number that is not finite has no JSON form');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  throw new TypeError(`canonicalJson: a ${typeof value} has no JSON form`);
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * SHA-256 of a text's UTF-8 bytes, as 64 lower-case hex digits. Written out because the
 * recipe key is needed synchronously (the browser's `crypto.subtle` only answers later); a
 * unit test compares it with Node's implementation.
 */
export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLength = bytes.length * 8;
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(padded.length - 4, bitLength >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + 4 * i);
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }
    let [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, hh = 0] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + (K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = ((h[0] ?? 0) + a) >>> 0;
    h[1] = ((h[1] ?? 0) + b) >>> 0;
    h[2] = ((h[2] ?? 0) + c) >>> 0;
    h[3] = ((h[3] ?? 0) + d) >>> 0;
    h[4] = ((h[4] ?? 0) + e) >>> 0;
    h[5] = ((h[5] ?? 0) + f) >>> 0;
    h[6] = ((h[6] ?? 0) + g) >>> 0;
    h[7] = ((h[7] ?? 0) + hh) >>> 0;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}

/** The recipe of a PDF page's tiles at a size (the recorded one, or the one that came out, 8.5). */
export function pdfRecipe(args: { chromium: number; file: string; byteLength: number; pageIndex: number; widthPx: number; heightPx: number; pxPerPoint: number }): RecipeKey {
  return {
    rasterVersion: RASTER_VERSION,
    renderer: PDF_RENDERER,
    chromium: args.chromium,
    source: { file: args.file, byteLength: args.byteLength, pageIndex: args.pageIndex },
    widthPx: args.widthPx,
    heightPx: args.heightPx,
    pxPerPoint: args.pxPerPoint,
    tileSize: TILE_SIZE,
  };
}

/** The folder name of a recipe: 16 hex digits. */
export function recipeId(recipe: RecipeKey): string {
  // `format` is never part of the key, also when a caller hands over a whole TileRecipe.
  const { format: _format, ...key } = recipe as RecipeKey & { format?: unknown };
  void _format;
  return sha256Hex(canonicalJson(key)).slice(0, 16);
}

export function tileSetKey(projectId: Id, sheetId: Id, recipe: RecipeKey): TileSetKey {
  return { projectId, sheetId, recipeId: recipeId(recipe) };
}

/** The major version of Chromium from a user-agent text; 0 when it names none. */
export function chromiumMajor(userAgent: string): number {
  const match = /(?:Chrome|Chromium)\/(\d+)\./.exec(userAgent);
  return match?.[1] !== undefined ? Number(match[1]) : 0;
}

export const MANIFEST_NAME = 'manifest.json';

export function formatExtension(format: TileFormat): 'webp' | 'jpg' {
  return format === 'webp-lossless' ? 'webp' : 'jpg';
}

/** The file name of a tile inside its set: `${tileKey(level, col, row)}.webp|.jpg`. */
export function tileFileName(coord: TileCoord, format: TileFormat): string {
  return `${tileKey(coord.level, coord.col, coord.row)}.${formatExtension(format)}`;
}

/**
 * Notes go into the manifest as text: the manifest type of the IPC contract lists them as
 * plain strings. Each is the note's JSON.
 */
export function encodeNote(note: SheetNote): string {
  return canonicalJson(note);
}

export function decodeNote(text: string): SheetNote | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  switch (v.kind) {
    case 'blank-page':
    case 'reduced-sharpness':
      return { kind: v.kind };
    case 'lowered-resolution':
      return typeof v.dpi === 'number' ? { kind: 'lowered-resolution', dpi: v.dpi } : null;
    case 'orientation-not-applied':
      return typeof v.tag === 'number' ? { kind: 'orientation-not-applied', tag: v.tag } : null;
    case 'decode-warning':
      return typeof v.warning === 'string' ? { kind: 'decode-warning', warning: v.warning } : null;
    default:
      return null;
  }
}

/** Two notes are the same note when their canonical texts are equal. */
export function mergeNotes(existing: readonly SheetNote[], more: readonly SheetNote[]): SheetNote[] {
  const seen = new Set(existing.map(encodeNote));
  const out = existing.slice();
  for (const note of more) {
    const text = encodeNote(note);
    if (!seen.has(text)) {
      seen.add(text);
      out.push(note);
    }
  }
  return out;
}

export function sameRecipe(a: RecipeKey, b: RecipeKey): boolean {
  return recipeId(a) === recipeId(b) && canonicalJson({ ...a, format: undefined }) === canonicalJson({ ...b, format: undefined });
}

export function makeManifest(args: {
  recipe: RecipeKey;
  format: TileFormat;
  complete: boolean;
  blocksDone: readonly number[];
  provisionalLevels: readonly number[];
  notes: readonly SheetNote[];
  createdAt: string;
  now: string;
}): TileManifest {
  return {
    recipe: args.recipe,
    format: args.format,
    complete: args.complete,
    blocksDone: args.blocksDone.slice().sort((a, b) => a - b),
    provisionalLevels: args.provisionalLevels.slice().sort((a, b) => a - b),
    notes: args.notes.map(encodeNote),
    createdAt: args.createdAt,
    lastUsedAt: args.now,
  };
}

export function manifestBytes(manifest: TileManifest): ArrayBuffer {
  const bytes = new TextEncoder().encode(`${JSON.stringify(manifest, null, 1)}\n`);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
