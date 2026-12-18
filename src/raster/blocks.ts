/**
 * Block and tile arithmetic of the raster pipeline (docs/ARCHITECTURE.md 8.6 and 8.7). Pure
 * integers; the pyramid itself is the core's (`pyramidInfo`, `levelSize`).
 *
 *  - Level 0 is rendered in BLOCKS of 4096 x 4096 px, aligned to multiples of 4096, edge
 *    blocks cropped. A block is numbered row by row: `index = row * cols + col`.
 *  - Inside a block, levels 1, 2 and 3 are made by halving: 4096 / 2^3 = 512, so every tile
 *    of levels 0 to 3 lies inside exactly one block, and a block is one tile at level 3.
 *  - Levels 4 and up are made at the end, from the whole sheet's level-3 picture.
 *  - The OVERVIEW level is the smallest level with both sides at most 2048; the THUMBNAIL
 *    level the smallest with both sides at most 256 (it may lie above the pyramid's top).
 */
import { levelSize, pyramidInfo } from '../core/index';
import type { Bounds, PyramidInfo, Rect, TileCoord } from '../core/index';
import { BLOCK_SIZE, BLOCK_TOP_LEVEL, OVERVIEW_MAX_SIDE, THUMBNAIL_MAX_SIDE, TILE_SIZE } from './constants';

export interface BlockGrid {
  readonly cols: number;
  readonly rows: number;
  readonly count: number;
}

export function blockGrid(widthPx: number, heightPx: number): BlockGrid {
  const cols = Math.ceil(widthPx / BLOCK_SIZE);
  const rows = Math.ceil(heightPx / BLOCK_SIZE);
  return { cols, rows, count: cols * rows };
}

/** The level-0 rectangle of a block, cropped to the sheet. */
export function blockRect(widthPx: number, heightPx: number, index: number): Rect {
  const grid = blockGrid(widthPx, heightPx);
  if (!Number.isInteger(index) || index < 0 || index >= grid.count) throw new RangeError(`no block ${String(index)} in a sheet of ${String(widthPx)} x ${String(heightPx)}`);
  const col = index % grid.cols;
  const row = Math.floor(index / grid.cols);
  const x = col * BLOCK_SIZE;
  const y = row * BLOCK_SIZE;
  return { x, y, width: Math.min(BLOCK_SIZE, widthPx - x), height: Math.min(BLOCK_SIZE, heightPx - y) };
}

/** The highest level made inside a block for this pyramid: 3, or the top of a small pyramid. */
export function blockTopLevel(info: PyramidInfo): number {
  return Math.min(BLOCK_TOP_LEVEL, info.maxLevel);
}

/** The block that holds a tile of level 0 to 3; null for a tile of a higher level. */
export function blockOfTile(widthPx: number, heightPx: number, coord: TileCoord): number | null {
  if (coord.level > BLOCK_TOP_LEVEL) return null;
  const grid = blockGrid(widthPx, heightPx);
  const shift = BLOCK_TOP_LEVEL - coord.level;
  const col = coord.col >> shift;
  const row = coord.row >> shift;
  if (col >= grid.cols || row >= grid.rows) return null;
  return row * grid.cols + col;
}

/** Every tile of one level that lies inside a block (levels 0 to 3 of this pyramid). */
export function blockTilesAtLevel(info: PyramidInfo, widthPx: number, heightPx: number, index: number, level: number): TileCoord[] {
  if (level > blockTopLevel(info)) return [];
  const rect = blockRect(widthPx, heightPx, index);
  const lv = info.levels[level];
  if (lv === undefined) return [];
  // The block starts at a multiple of 4096, which is a multiple of the tile's footprint at
  // every level up to 3; its level-k part is ceil(size / 2^k) wide and high.
  const x0 = rect.x / 2 ** level;
  const y0 = rect.y / 2 ** level;
  const w = Math.ceil(rect.width / 2 ** level);
  const h = Math.ceil(rect.height / 2 ** level);
  const out: TileCoord[] = [];
  for (let y = 0; y < h; y += TILE_SIZE) {
    for (let x = 0; x < w; x += TILE_SIZE) out.push({ level, col: (x0 + x) / TILE_SIZE, row: (y0 + y) / TILE_SIZE });
  }
  return out;
}

/** Every tile a finished block contributes: its tiles of levels 0 to 3. */
export function blockTiles(info: PyramidInfo, widthPx: number, heightPx: number, index: number): TileCoord[] {
  const out: TileCoord[] = [];
  for (let level = 0; level <= blockTopLevel(info); level++) out.push(...blockTilesAtLevel(info, widthPx, heightPx, index, level));
  return out;
}

/** Every tile of one level of the pyramid. */
export function levelTiles(info: PyramidInfo, level: number): TileCoord[] {
  const lv = info.levels[level];
  if (lv === undefined) return [];
  const out: TileCoord[] = [];
  for (let row = 0; row < lv.rows; row++) for (let col = 0; col < lv.cols; col++) out.push({ level, col, row });
  return out;
}

/** The smallest level whose width and height are both at most `maxSide`. */
function smallestLevelWithin(widthPx: number, heightPx: number, maxSide: number): number {
  for (let k = 0; ; k++) {
    const size = levelSize(widthPx, heightPx, k);
    if (size.width <= maxSide && size.height <= maxSide) return k;
  }
}

/** The overview level `ko` (8.6). Never above the pyramid's top: the top fits in one tile. */
export function overviewLevel(widthPx: number, heightPx: number): number {
  return smallestLevelWithin(widthPx, heightPx, OVERVIEW_MAX_SIDE);
}

/** The thumbnail level `kt` (8.6). It may lie above the pyramid's top. */
export function thumbnailLevel(widthPx: number, heightPx: number): number {
  return smallestLevelWithin(widthPx, heightPx, THUMBNAIL_MAX_SIDE);
}

/** The levels the overview render makes: `ko` to the top of the pyramid. */
export function overviewLevels(widthPx: number, heightPx: number): number[] {
  const info = pyramidInfo(widthPx, heightPx);
  const out: number[] = [];
  for (let k = overviewLevel(widthPx, heightPx); k <= info.maxLevel; k++) out.push(k);
  return out;
}

/** The levels made at the end of a render job from the whole sheet's level-3 picture: 4 to the top. */
export function upperLevels(info: PyramidInfo): number[] {
  const out: number[] = [];
  for (let k = BLOCK_TOP_LEVEL + 1; k <= info.maxLevel; k++) out.push(k);
  return out;
}

/**
 * The blocks still to render, nearest the view first (8.7, Order): by the distance from the
 * block's rectangle to the centre of `view` (0 for the block under it), ties by index. With
 * no view, the centre of the sheet stands in.
 */
export function orderBlocks(widthPx: number, heightPx: number, remaining: readonly number[], view: Bounds | null): number[] {
  const cx = view === null ? widthPx / 2 : (view.minX + view.maxX) / 2;
  const cy = view === null ? heightPx / 2 : (view.minY + view.maxY) / 2;
  const distance = (index: number): number => {
    const r = blockRect(widthPx, heightPx, index);
    const dx = Math.max(r.x - cx, 0, cx - (r.x + r.width));
    const dy = Math.max(r.y - cy, 0, cy - (r.y + r.height));
    return Math.hypot(dx, dy);
  };
  return remaining
    .map((index) => ({ index, d: distance(index) }))
    .sort((a, b) => a.d - b.d || a.index - b.index)
    .map((e) => e.index);
}

/**
 * The part of a level-`level` picture that a block covers, in that level's pixels. A block
 * starts at a multiple of 4096 level-0 px, so for every level up to 12 the rectangle has
 * whole-pixel corners except at the sheet's right and bottom edge, where it is rounded up.
 */
export function blockFootprintAtLevel(widthPx: number, heightPx: number, index: number, level: number): Rect {
  const rect = blockRect(widthPx, heightPx, index);
  const f = 2 ** level;
  const x = Math.floor(rect.x / f);
  const y = Math.floor(rect.y / f);
  const size = levelSize(widthPx, heightPx, level);
  const x1 = Math.min(size.width, Math.ceil((rect.x + rect.width) / f));
  const y1 = Math.min(size.height, Math.ceil((rect.y + rect.height) / f));
  return { x, y, width: Math.max(0, x1 - x), height: Math.max(0, y1 - y) };
}
