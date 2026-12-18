/**
 * Tile pyramid math: levels, tile rectangles, which tiles a view needs, and
 * tile keys. Pure arithmetic on integers; nothing here loads or draws a tile.
 *
 * ## The pyramid
 *
 * - Level 0 is the sheet's full-resolution raster, `w × h` pixels.
 * - Level `k` is `ceil(w / 2^k) × ceil(h / 2^k)` pixels. One level-`k` pixel
 *   covers `2^k × 2^k` sheet pixels; the last pixel of a row or column may
 *   hang over the sheet's edge.
 * - `maxLevel` is the smallest `k` whose level fits in a single tile (width
 *   and height both at most `tileSize`).
 * - Every level is cut into tiles of `tileSize × tileSize` level pixels,
 *   counted from the top-left: column `col`, row `row`. Tiles on the right and
 *   bottom edges are **cropped** to the level's size; they are not padded.
 *
 * ## Registration warning for whoever draws tiles
 *
 * A tile's image must be drawn at exactly `2^level` sheet pixels per level
 * pixel, positioned from {@link tileRectLevel} × `2^level`. Do **not** stretch
 * a tile's image into {@link tileRectSheet}: that rectangle is clipped to the
 * sheet, so for an edge tile it can be up to one level pixel smaller than the
 * image really covers, and stretching into it would shift everything on that
 * tile. Use `tileRectSheet` for deciding what is visible, not for placement.
 *
 * Shared rules (see `errors.ts`): real-valued inputs must be finite, else
 * `NON_FINITE`; nothing returns `NaN`, `±Infinity` or `-0`; results are new
 * objects. A `PyramidInfo` argument must be a value returned by
 * {@link pyramidInfo}.
 */

import { describeValue, isNonNegativeSafeInteger, isPositiveSafeInteger, plusZero, requireFinite } from './checks';
import { CoreError } from './errors';
import type { Bounds, Size } from './geometry';

/** The tile edge length used by the app, in level pixels. */
export const DEFAULT_TILE_SIZE = 512;

/** One level of a pyramid. */
export interface PyramidLevel {
  /** The level number; 0 is full resolution. */
  readonly level: number;
  /** Width of the level in level pixels: `ceil(w / 2^level)`. */
  readonly width: number;
  /** Height of the level in level pixels: `ceil(h / 2^level)`. */
  readonly height: number;
  /** Number of tile columns: `ceil(width / tileSize)`. */
  readonly cols: number;
  /** Number of tile rows: `ceil(height / tileSize)`. */
  readonly rows: number;
}

/** The shape of a whole pyramid, as returned by {@link pyramidInfo}. */
export interface PyramidInfo {
  /** The tile edge length this pyramid was computed for. */
  readonly tileSize: number;
  /** The coarsest level: the smallest level that fits in one tile. */
  readonly maxLevel: number;
  /** All levels, `levels[k].level === k`, from 0 to `maxLevel` (so `maxLevel + 1` entries). `levels[0]` has the sheet's own size. */
  readonly levels: readonly PyramidLevel[];
}

/** A rectangle: top-left corner and size. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The address of one tile. */
export interface TileCoord {
  readonly level: number;
  readonly col: number;
  readonly row: number;
}

/** The result of {@link ancestorTile}. */
export interface AncestorTile {
  /** The coarser tile that covers the requested one. */
  readonly tile: TileCoord;
  /**
   * The part of that coarser tile's image that shows the same area as the
   * requested tile, in the coarser tile's own pixels (origin at its top-left).
   * Its numbers can be fractional.
   */
  readonly rect: Rect;
}

/**
 * Computes the levels of the pyramid for a raster of `widthPx × heightPx`.
 *
 * For `k = 0, 1, 2, ...` until the level fits in one tile:
 *
 * ```
 * width  = Math.ceil(widthPx  / 2 ** k)
 * height = Math.ceil(heightPx / 2 ** k)
 * cols   = Math.ceil(width  / tileSize)
 * rows   = Math.ceil(height / tileSize)
 * maxLevel = the first k with width <= tileSize and height <= tileSize
 * ```
 *
 * @param widthPx - Level-0 width in pixels: a positive safe integer.
 * @param heightPx - Level-0 height in pixels: a positive safe integer.
 * @param tileSize - Tile edge length: a positive safe integer. Default
 *   {@link DEFAULT_TILE_SIZE} (512), also when `undefined` is passed.
 * @throws CoreError `INVALID_RASTER_SIZE` — `widthPx` or `heightPx` is not a
 *   positive safe integer (this covers 0, negatives, fractions, `NaN` and
 *   `±Infinity`).
 * @throws CoreError `INVALID_ARGUMENT` — `tileSize` is not a positive safe
 *   integer.
 *
 * @example
 * ```ts
 * pyramidInfo(14400, 10800);   // a 48 × 36 in sheet at 300 dpi
 * // { tileSize: 512, maxLevel: 5, levels: [
 * //   { level: 0, width: 14400, height: 10800, cols: 29, rows: 22 },
 * //   { level: 1, width: 7200,  height: 5400,  cols: 15, rows: 11 },
 * //   { level: 2, width: 3600,  height: 2700,  cols: 8,  rows: 6 },
 * //   { level: 3, width: 1800,  height: 1350,  cols: 4,  rows: 3 },
 * //   { level: 4, width: 900,   height: 675,   cols: 2,  rows: 2 },
 * //   { level: 5, width: 450,   height: 338,   cols: 1,  rows: 1 } ] }
 * pyramidInfo(512, 512);       // { tileSize: 512, maxLevel: 0, levels: [{ level: 0, width: 512, height: 512, cols: 1, rows: 1 }] }
 * pyramidInfo(513, 100).maxLevel;   // 1   (level 1 is 257 × 50)
 * pyramidInfo(1001, 700, 256);
 * // { tileSize: 256, maxLevel: 2, levels: [
 * //   { level: 0, width: 1001, height: 700, cols: 4, rows: 3 },
 * //   { level: 1, width: 501,  height: 350, cols: 2, rows: 2 },
 * //   { level: 2, width: 251,  height: 175, cols: 1, rows: 1 } ] }
 * pyramidInfo(0, 100);         // throws CoreError INVALID_RASTER_SIZE
 * ```
 */
export function pyramidInfo(widthPx: number, heightPx: number, tileSize = DEFAULT_TILE_SIZE): PyramidInfo {
  if (!isPositiveSafeInteger(widthPx) || !isPositiveSafeInteger(heightPx)) {
    throw new CoreError(
      'INVALID_RASTER_SIZE',
      `pyramidInfo: the raster size must be positive whole numbers of pixels, got ${describeValue(widthPx)} by ${describeValue(heightPx)}`,
    );
  }
  if (!isPositiveSafeInteger(tileSize)) {
    throw new CoreError('INVALID_ARGUMENT', 'pyramidInfo: tileSize must be a positive whole number');
  }

  const levels: PyramidLevel[] = [];
  // The loop ends: each level is half the one before, rounded up, so the size
  // comes down to 1 × 1 after at most 53 levels, and tileSize is at least 1.
  for (let k = 0; ; k++) {
    const width = Math.ceil(widthPx / 2 ** k);
    const height = Math.ceil(heightPx / 2 ** k);
    levels.push({
      level: k,
      width,
      height,
      cols: Math.ceil(width / tileSize),
      rows: Math.ceil(height / tileSize),
    });
    if (width <= tileSize && height <= tileSize) {
      return { tileSize, maxLevel: k, levels };
    }
  }
}

/**
 * The size, in level pixels, of level `k` of the pyramid of a raster of
 * `widthPx × heightPx`:
 *
 * ```
 * { width: Math.ceil(widthPx / 2 ** k), height: Math.ceil(heightPx / 2 ** k) }
 * ```
 *
 * for **any** integer `k >= 0` — also above `maxLevel`, where
 * {@link pyramidInfo} lists no level and the other level functions throw
 * `TILE_OUT_OF_RANGE`. The thumbnail level of a sheet may lie there. For
 * every level that `pyramidInfo` does list, the result equals that level's
 * `width` and `height`. `k = 0` gives the raster size itself. Each level is
 * `ceil` of half the one below, so the size comes down to 1 × 1 and stays
 * there: no level is ever 0 pixels wide or high, however large `k` is.
 *
 * It needs no tile size: the size of a level does not depend on it.
 *
 * @param widthPx - Level-0 width in pixels: a positive safe integer.
 * @param heightPx - Level-0 height in pixels: a positive safe integer.
 * @param k - The level: an integer of at least 0. There is no upper limit.
 * @returns A new `Size` (`geometry.ts`) in level pixels.
 * @throws CoreError `INVALID_RASTER_SIZE` — `widthPx` or `heightPx` is not a
 *   positive safe integer (this covers 0, negatives, fractions, `NaN` and
 *   `±Infinity`).
 * @throws CoreError `INVALID_ARGUMENT` — `k` is not an integer of at least 0
 *   (a fraction, a negative number, `NaN`, `±Infinity`, not a number).
 *
 * @example
 * ```ts
 * levelSize(14400, 10800, 0);    // { width: 14400, height: 10800 }
 * levelSize(14400, 10800, 5);    // { width: 450, height: 338 }    pyramidInfo's maxLevel for 512 px tiles
 * levelSize(14400, 10800, 6);    // { width: 225, height: 169 }    above maxLevel: the thumbnail level
 * levelSize(14400, 10800, 14);   // { width: 1, height: 1 }
 * levelSize(14400, 10800, 5000); // { width: 1, height: 1 }
 * levelSize(1001, 700, 1);       // { width: 501, height: 350 }
 * levelSize(0, 700, 1);          // throws CoreError INVALID_RASTER_SIZE
 * levelSize(1001, 700, 1.5);     // throws CoreError INVALID_ARGUMENT
 * ```
 */
export function levelSize(widthPx: number, heightPx: number, k: number): Size {
  if (!isPositiveSafeInteger(widthPx) || !isPositiveSafeInteger(heightPx)) {
    throw new CoreError(
      'INVALID_RASTER_SIZE',
      `levelSize: the raster size must be positive whole numbers of pixels, got ${describeValue(widthPx)} by ${describeValue(heightPx)}`,
    );
  }
  if (typeof k !== 'number' || !Number.isInteger(k) || k < 0) {
    throw new CoreError('INVALID_ARGUMENT', `levelSize: the level must be an integer of 0 or more, got ${describeValue(k)}`);
  }
  // 2 ** k is exact up to k = 1023 and Infinity from 1024 on. The quotient of
  // a positive size and a finite power of two is greater than 0, so its ceil
  // is at least 1; with Infinity the quotient is 0, and the level is still
  // 1 pixel (the ceil of halving 1 is 1). Hence the lower bound of 1.
  const scale = 2 ** k;
  return {
    width: Math.max(Math.ceil(widthPx / scale), 1),
    height: Math.max(Math.ceil(heightPx / scale), 1),
  };
}

/**
 * The entry of `info.levels` for `level`.
 *
 * @param functionName - The calling function, for the error message only.
 * @throws CoreError `TILE_OUT_OF_RANGE` — `level` is not an integer in `[0, info.maxLevel]`.
 */
function requireLevel(info: PyramidInfo, level: number, functionName: string): PyramidLevel {
  const isLevel = Number.isInteger(level) && level >= 0 && level <= info.maxLevel;
  const entry = isLevel ? info.levels[level] : undefined;
  if (entry === undefined) {
    throw new CoreError(
      'TILE_OUT_OF_RANGE',
      `${functionName}: level ${describeValue(level)} does not exist (the levels are 0 to ${info.maxLevel})`,
    );
  }
  return entry;
}

/**
 * The entry of `info.levels` for the level of an existing tile.
 *
 * @param functionName - The calling function, for the error message only.
 * @throws CoreError `TILE_OUT_OF_RANGE` — the tile does not exist: `level` is
 *   not a level of the pyramid, `col` is not an integer in `[0, cols)` or
 *   `row` is not an integer in `[0, rows)` of that level.
 */
function requireTile(info: PyramidInfo, level: number, col: number, row: number, functionName: string): PyramidLevel {
  const entry = requireLevel(info, level, functionName);
  if (!Number.isInteger(col) || col < 0 || col >= entry.cols) {
    throw new CoreError(
      'TILE_OUT_OF_RANGE',
      `${functionName}: column ${describeValue(col)} does not exist (level ${level} has ${entry.cols} columns)`,
    );
  }
  if (!Number.isInteger(row) || row < 0 || row >= entry.rows) {
    throw new CoreError(
      'TILE_OUT_OF_RANGE',
      `${functionName}: row ${describeValue(row)} does not exist (level ${level} has ${entry.rows} rows)`,
    );
  }
  return entry;
}

/**
 * The rectangle a tile occupies in its level, in level pixels:
 *
 * ```
 * T = info.tileSize;  L = info.levels[level]
 * { x: col * T, y: row * T,
 *   width:  Math.min(T, L.width  - col * T),
 *   height: Math.min(T, L.height - row * T) }
 * ```
 *
 * The width and height are the size of the tile's image: `tileSize` except
 * for cropped tiles on the right and bottom edges.
 *
 * @throws CoreError `TILE_OUT_OF_RANGE` — the tile does not exist: `level` is
 *   not an integer in `[0, info.maxLevel]`, `col` is not an integer in
 *   `[0, cols)`, or `row` is not an integer in `[0, rows)` of that level.
 *
 * @example
 * ```ts
 * const info = pyramidInfo(14400, 10800);
 * tileRectLevel(info, 0, 0, 0);    // { x: 0, y: 0, width: 512, height: 512 }
 * tileRectLevel(info, 0, 28, 21);  // { x: 14336, y: 10752, width: 64, height: 48 }   cropped corner tile
 * tileRectLevel(info, 3, 3, 2);    // { x: 1536, y: 1024, width: 264, height: 326 }
 * tileRectLevel(info, 5, 0, 0);    // { x: 0, y: 0, width: 450, height: 338 }
 * tileRectLevel(info, 0, 29, 0);   // throws CoreError TILE_OUT_OF_RANGE
 * ```
 */
export function tileRectLevel(info: PyramidInfo, level: number, col: number, row: number): Rect {
  const L = requireTile(info, level, col, row, 'tileRectLevel');
  const T = info.tileSize;
  return {
    x: plusZero(col * T),
    y: plusZero(row * T),
    width: Math.min(T, L.width - col * T),
    height: Math.min(T, L.height - row * T),
  };
}

/**
 * The part of the sheet a tile covers, in sheet pixels: its level rectangle
 * times `2^level`, clipped to the sheet.
 *
 * ```
 * T = info.tileSize;  s = 2 ** level
 * W = info.levels[0].width;  H = info.levels[0].height
 * x = col * T * s;  y = row * T * s
 * { x, y,
 *   width:  Math.min((col + 1) * T * s, W) - x,
 *   height: Math.min((row + 1) * T * s, H) - y }
 * ```
 *
 * Use this to decide what is visible. Do not use it to place a tile's image;
 * see the registration warning at the top of this file.
 *
 * @throws CoreError `TILE_OUT_OF_RANGE` — the tile does not exist (as
 *   {@link tileRectLevel}).
 *
 * @example
 * ```ts
 * const info = pyramidInfo(14400, 10800);
 * tileRectSheet(info, 0, 28, 21);  // { x: 14336, y: 10752, width: 64, height: 48 }
 * tileRectSheet(info, 2, 1, 1);    // { x: 2048, y: 2048, width: 2048, height: 2048 }
 * tileRectSheet(info, 3, 3, 2);    // { x: 12288, y: 8192, width: 2112, height: 2608 }
 * tileRectSheet(info, 5, 0, 0);    // { x: 0, y: 0, width: 14400, height: 10800 }   the whole sheet
 *
 * // An odd-sized sheet: level 1 of a 1001 px wide sheet is 501 px, which would cover 1002.
 * const odd = pyramidInfo(1001, 700, 256);
 * tileRectLevel(odd, 1, 1, 1);     // { x: 256, y: 256, width: 245, height: 94 }
 * tileRectSheet(odd, 1, 1, 1);     // { x: 512, y: 512, width: 489, height: 188 }   489, not 2 × 245 = 490
 * ```
 */
export function tileRectSheet(info: PyramidInfo, level: number, col: number, row: number): Rect {
  requireTile(info, level, col, row, 'tileRectSheet');
  const sheet = requireLevel(info, 0, 'tileRectSheet'); // level 0 has the sheet's own size
  const T = info.tileSize;
  const s = 2 ** level;
  const W = sheet.width;
  const H = sheet.height;
  const x = col * T * s;
  const y = row * T * s;
  return {
    x: plusZero(x),
    y: plusZero(y),
    width: Math.min((col + 1) * T * s, W) - x,
    height: Math.min((row + 1) * T * s, H) - y,
  };
}

/**
 * Which pyramid level to draw at a given zoom: the **coarsest** level that
 * still gives at least one level pixel per device pixel. A level is therefore
 * always drawn at a scale in (0.5, 1] and never enlarged — except level 0
 * when zoomed in past 100 %.
 *
 * Evaluated exactly as:
 *
 * ```
 * Math.min(Math.max(Math.floor(Math.log2(1 / (zoom * devicePixelRatio)) + 1e-9), 0), maxLevel)
 * ```
 *
 * The `1e-9` keeps an exact power of two (zoom 0.25 → level 2) from slipping
 * to the level below through rounding in `log2`.
 *
 * @param zoom - CSS pixels per sheet pixel; finite, greater than 0.
 * @param devicePixelRatio - Device pixels per CSS pixel; finite, greater than 0.
 * @param maxLevel - The pyramid's coarsest level; an integer, at least 0.
 * @returns An integer level in `[0, maxLevel]`.
 * @throws CoreError `NON_FINITE` — `zoom` or `devicePixelRatio` is not finite.
 * @throws CoreError `INVALID_ARGUMENT` — `zoom` or `devicePixelRatio` is not
 *   greater than 0, or `maxLevel` is not an integer of at least 0.
 *
 * @example
 * ```ts
 * // devicePixelRatio 1, maxLevel 9:
 * chooseLevel(4, 1, 9);     // 0
 * chooseLevel(1, 1, 9);     // 0
 * chooseLevel(0.6, 1, 9);   // 0
 * chooseLevel(0.5, 1, 9);   // 1
 * chooseLevel(0.3, 1, 9);   // 1
 * chooseLevel(0.25, 1, 9);  // 2
 * chooseLevel(0.1, 1, 9);   // 3
 * // devicePixelRatio 2:
 * chooseLevel(0.5, 2, 9);   // 0
 * chooseLevel(0.25, 2, 9);  // 1
 * // never past the coarsest level:
 * chooseLevel(0.001, 1, 5); // 5
 * ```
 */
export function chooseLevel(zoom: number, devicePixelRatio: number, maxLevel: number): number {
  requireFinite(zoom, 'chooseLevel: zoom');
  requireFinite(devicePixelRatio, 'chooseLevel: devicePixelRatio');
  if (!(zoom > 0)) {
    throw new CoreError('INVALID_ARGUMENT', 'chooseLevel: zoom must be greater than 0');
  }
  if (!(devicePixelRatio > 0)) {
    throw new CoreError('INVALID_ARGUMENT', 'chooseLevel: devicePixelRatio must be greater than 0');
  }
  if (!Number.isInteger(maxLevel) || maxLevel < 0) {
    throw new CoreError('INVALID_ARGUMENT', 'chooseLevel: maxLevel must be an integer of at least 0');
  }
  // A product that overflows or underflows gives -Infinity or +Infinity inside
  // the formula, which the clamp turns into level 0 or maxLevel: the right answers.
  const level = Math.min(Math.max(Math.floor(Math.log2(1 / (zoom * devicePixelRatio)) + 1e-9), 0), maxLevel);
  return plusZero(level);
}

/**
 * The tiles of `level` needed to show `sheetBounds`, nearest to the centre
 * first.
 *
 * A tile is the half-open square `[col·T, (col+1)·T) × [row·T, (row+1)·T)` in
 * level pixels; `sheetBounds` is a closed rectangle in sheet pixels. The
 * tiles that share at least one point with the bounds are selected, the
 * selection is widened by `marginTiles` whole tiles on every side, and it is
 * then clipped to the tiles the level actually has. Evaluated exactly as:
 *
 * ```
 * T = info.tileSize;  s = 2 ** level;  L = info.levels[level]
 * minXl = sheetBounds.minX / s;  maxXl = sheetBounds.maxX / s      // bounds in level pixels
 * minYl = sheetBounds.minY / s;  maxYl = sheetBounds.maxY / s
 * colFirst = Math.max(Math.floor(minXl / T) - marginTiles, 0)
 * colLast  = Math.min(Math.floor(maxXl / T) + marginTiles, L.cols - 1)
 * rowFirst = Math.max(Math.floor(minYl / T) - marginTiles, 0)
 * rowLast  = Math.min(Math.floor(maxYl / T) + marginTiles, L.rows - 1)
 * result   = every { level, col, row } with colFirst <= col <= colLast
 *            and rowFirst <= row <= rowLast            (none if either range is empty)
 * ```
 *
 * **Order.** Tiles are sorted by the squared distance, in level pixels, from
 * the tile's nominal centre to the centre of the bounds, smallest first:
 *
 * ```
 * dx = (col + 0.5) * T - (minXl + maxXl) / 2
 * dy = (row + 0.5) * T - (minYl + maxYl) / 2
 * key = dx * dx + dy * dy
 * ```
 *
 * Tiles with equal keys come in ascending `row`, then ascending `col`. The
 * order is therefore fully determined by the arguments.
 *
 * Note that a tile whose left or top edge lies exactly on the bounds' right
 * or bottom edge is included (it costs a little work and can never leave a
 * gap), and that bounds lying wholly outside the sheet give an empty list
 * unless the margin reaches back onto it.
 *
 * @param info - The pyramid.
 * @param level - The level to draw; an integer in `[0, info.maxLevel]`.
 * @param sheetBounds - The area to cover, in sheet pixels (for example from
 *   `visibleSheetBounds`); finite, with `minX <= maxX` and `minY <= maxY`.
 * @param marginTiles - Extra rings of tiles to include; an integer, at least 0.
 * @returns A new array of tile addresses; possibly empty.
 * @throws CoreError `NON_FINITE` — a bound is not finite.
 * @throws CoreError `TILE_OUT_OF_RANGE` — `level` is not an integer in
 *   `[0, info.maxLevel]`.
 * @throws CoreError `INVALID_ARGUMENT` — `minX > maxX` or `minY > maxY`, or
 *   `marginTiles` is not an integer of at least 0.
 *
 * @example
 * ```ts
 * const info = pyramidInfo(14400, 10800);
 * visibleTiles(info, 0, { minX: 600, minY: 100, maxX: 1500, maxY: 700 }, 0);
 * // [ {level:0,col:2,row:0}, {level:0,col:1,row:0}, {level:0,col:2,row:1}, {level:0,col:1,row:1} ]
 *
 * // the same with a margin of one tile (written col_row):
 * // 2_0 1_0 2_1 1_1 3_0 0_0 3_1 0_1 2_2 1_2 3_2 0_2
 *
 * // level 2 (one level pixel = 4 sheet pixels); ties broken by row, then col:
 * visibleTiles(info, 2, { minX: 0, minY: 0, maxX: 4096, maxY: 2048 }, 0);
 * // 0_0 1_0 0_1 1_1 2_0 2_1      (keys 65536, 65536, 327680, 327680, 589824, 851968)
 *
 * visibleTiles(info, 5, { minX: 0, minY: 0, maxX: 14400, maxY: 10800 }, 0); // [ {level:5,col:0,row:0} ]
 * visibleTiles(info, 0, { minX: -3000, minY: 0, maxX: -100, maxY: 500 }, 0); // []   off the sheet
 * visibleTiles(info, 0, { minX: -3000, minY: 0, maxX: -100, maxY: 500 }, 1); // 0_0 0_1   reached by the margin
 * ```
 */
export function visibleTiles(info: PyramidInfo, level: number, sheetBounds: Bounds, marginTiles: number): TileCoord[] {
  requireFinite(sheetBounds.minX, 'visibleTiles: sheetBounds.minX');
  requireFinite(sheetBounds.minY, 'visibleTiles: sheetBounds.minY');
  requireFinite(sheetBounds.maxX, 'visibleTiles: sheetBounds.maxX');
  requireFinite(sheetBounds.maxY, 'visibleTiles: sheetBounds.maxY');
  const L = requireLevel(info, level, 'visibleTiles');
  if (sheetBounds.minX > sheetBounds.maxX || sheetBounds.minY > sheetBounds.maxY) {
    throw new CoreError('INVALID_ARGUMENT', 'visibleTiles: sheetBounds must have minX <= maxX and minY <= maxY');
  }
  if (!Number.isInteger(marginTiles) || marginTiles < 0) {
    throw new CoreError('INVALID_ARGUMENT', 'visibleTiles: marginTiles must be an integer of at least 0');
  }

  const T = info.tileSize;
  const s = 2 ** level;
  // The bounds in level pixels.
  const minXl = sheetBounds.minX / s;
  const maxXl = sheetBounds.maxX / s;
  const minYl = sheetBounds.minY / s;
  const maxYl = sheetBounds.maxY / s;
  const colFirst = Math.max(Math.floor(minXl / T) - marginTiles, 0);
  const colLast = Math.min(Math.floor(maxXl / T) + marginTiles, L.cols - 1);
  const rowFirst = Math.max(Math.floor(minYl / T) - marginTiles, 0);
  const rowLast = Math.min(Math.floor(maxYl / T) + marginTiles, L.rows - 1);
  const centreX = (minXl + maxXl) / 2;
  const centreY = (minYl + maxYl) / 2;

  // Each selected tile with its sorting key: the squared distance from its nominal centre to the centre of the bounds.
  const selected: Array<{ readonly tile: TileCoord; readonly key: number }> = [];
  for (let row = rowFirst; row <= rowLast; row++) {
    for (let col = colFirst; col <= colLast; col++) {
      const dx = (col + 0.5) * T - centreX;
      const dy = (row + 0.5) * T - centreY;
      selected.push({ tile: { level: plusZero(level), col, row }, key: dx * dx + dy * dy });
    }
  }
  // Nearest first; equal keys by row, then by column. The keys are compared,
  // not subtracted, so the order is defined even if a key overflowed.
  selected.sort((a, b) => {
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    if (a.tile.row !== b.tile.row) return a.tile.row - b.tile.row;
    return a.tile.col - b.tile.col;
  });
  return selected.map((entry) => entry.tile);
}

/**
 * The text key of a tile: `` `${level}/${col}_${row}` ``, each number written
 * in plain decimal digits.
 *
 * The key is not checked against any pyramid.
 *
 * @throws CoreError `INVALID_ARGUMENT` — `level`, `col` or `row` is not a
 *   non-negative safe integer.
 *
 * @example
 * ```ts
 * tileKey(2, 3, 1);    // '2/3_1'
 * tileKey(0, 0, 0);    // '0/0_0'
 * tileKey(0, 28, 21);  // '0/28_21'
 * tileKey(0, -1, 0);   // throws CoreError INVALID_ARGUMENT
 * ```
 */
export function tileKey(level: number, col: number, row: number): string {
  if (!isNonNegativeSafeInteger(level) || !isNonNegativeSafeInteger(col) || !isNonNegativeSafeInteger(row)) {
    throw new CoreError('INVALID_ARGUMENT', 'tileKey: level, col and row must be whole numbers of at least 0');
  }
  // String() writes a safe integer in plain decimal digits, and -0 as "0".
  return `${String(level)}/${String(col)}_${String(row)}`;
}

/** The canonical text of a tile key: three decimal numbers without signs, spaces or leading zeros. */
const TILE_KEY_FORM = /^(0|[1-9][0-9]*)\/(0|[1-9][0-9]*)_(0|[1-9][0-9]*)$/;

/**
 * Reads a tile key back: the exact inverse of {@link tileKey}.
 *
 * Only the canonical form is accepted: the whole text must match
 * `^(0|[1-9][0-9]*)/(0|[1-9][0-9]*)_(0|[1-9][0-9]*)$` — no spaces, no signs,
 * no leading zeros, nothing before or after — and each number must be a safe
 * integer. Hence `parseTileKey(tileKey(l, c, r))` gives `{ level: l, col: c,
 * row: r }`, and `tileKey` of the result gives the same text back for every
 * accepted key.
 *
 * @throws CoreError `INVALID_TILE_KEY` — anything else, including a value
 *   that is not a string.
 *
 * @example
 * ```ts
 * parseTileKey('2/3_1');    // { level: 2, col: 3, row: 1 }
 * parseTileKey('0/28_21');  // { level: 0, col: 28, row: 21 }
 * parseTileKey('2/3');      // throws CoreError INVALID_TILE_KEY
 * parseTileKey('02/3_1');   // throws (leading zero)
 * parseTileKey(' 2/3_1');   // throws (space)
 * parseTileKey('2/-3_1');   // throws (sign)
 * parseTileKey('2/3_1.0');  // throws
 * parseTileKey('');         // throws
 * ```
 */
export function parseTileKey(key: string): TileCoord {
  const match = typeof key === 'string' ? TILE_KEY_FORM.exec(key) : null;
  if (match === null) {
    throw new CoreError('INVALID_TILE_KEY', 'parseTileKey: the text is not a tile key such as "2/3_1"');
  }
  const level = Number(match[1]);
  const col = Number(match[2]);
  const row = Number(match[3]);
  if (!Number.isSafeInteger(level) || !Number.isSafeInteger(col) || !Number.isSafeInteger(row)) {
    throw new CoreError('INVALID_TILE_KEY', 'parseTileKey: a number in the tile key is too large');
  }
  return { level, col, row };
}

/**
 * The coarser tile that can stand in for a tile while it loads: the tile
 * `upLevels` levels up that covers it, and the part of that tile's image
 * showing the same area.
 *
 * Evaluated exactly as:
 *
 * ```
 * T = info.tileSize;  f = 2 ** upLevels
 * tile = { level: level + upLevels, col: Math.floor(col / f), row: Math.floor(row / f) }
 * r    = tileRectLevel(info, level, col, row)               // the requested tile, in its own level's pixels
 * rect = { x: r.x / f - tile.col * T, y: r.y / f - tile.row * T,
 *          width: r.width / f, height: r.height / f }
 * ```
 *
 * `rect` is in the coarser tile's own image pixels and always lies inside
 * that image. Its numbers can be fractional (for cropped edge tiles, and
 * whenever `tileSize / f` is not whole); a canvas can draw from a fractional
 * source rectangle. Because it is cropped exactly like the requested tile,
 * drawing `rect` into the requested tile's place keeps the stand-in in
 * register.
 *
 * `upLevels` 0 returns the tile itself with `rect` covering its whole image.
 *
 * @param info - The pyramid.
 * @param level - Level of the requested tile.
 * @param col - Column of the requested tile.
 * @param row - Row of the requested tile.
 * @param upLevels - How many levels coarser to go; an integer, at least 0.
 * @throws CoreError `TILE_OUT_OF_RANGE` — the requested tile does not exist
 *   (as {@link tileRectLevel}), or `level + upLevels` is greater than
 *   `info.maxLevel`.
 * @throws CoreError `INVALID_ARGUMENT` — `upLevels` is not an integer of at
 *   least 0.
 *
 * @example
 * ```ts
 * const info = pyramidInfo(14400, 10800);
 * ancestorTile(info, 0, 5, 3, 1);
 * // { tile: { level: 1, col: 2, row: 1 }, rect: { x: 256, y: 256, width: 256, height: 256 } }
 * ancestorTile(info, 0, 5, 3, 2);
 * // { tile: { level: 2, col: 1, row: 0 }, rect: { x: 128, y: 384, width: 128, height: 128 } }
 * ancestorTile(info, 0, 28, 21, 1);   // the cropped 64 × 48 corner tile
 * // { tile: { level: 1, col: 14, row: 10 }, rect: { x: 0, y: 256, width: 32, height: 24 } }
 * ancestorTile(info, 4, 1, 1, 1);     // fractional: level 4 is 675 px high
 * // { tile: { level: 5, col: 0, row: 0 }, rect: { x: 256, y: 256, width: 194, height: 81.5 } }
 * ancestorTile(info, 3, 3, 2, 0);
 * // { tile: { level: 3, col: 3, row: 2 }, rect: { x: 0, y: 0, width: 264, height: 326 } }
 * ancestorTile(info, 4, 1, 1, 2);     // throws CoreError TILE_OUT_OF_RANGE (level 6 does not exist)
 * ```
 */
export function ancestorTile(info: PyramidInfo, level: number, col: number, row: number, upLevels: number): AncestorTile {
  if (!Number.isInteger(upLevels) || upLevels < 0) {
    throw new CoreError('INVALID_ARGUMENT', 'ancestorTile: upLevels must be an integer of at least 0');
  }
  const r = tileRectLevel(info, level, col, row); // TILE_OUT_OF_RANGE if the requested tile does not exist
  if (level + upLevels > info.maxLevel) {
    throw new CoreError(
      'TILE_OUT_OF_RANGE',
      `ancestorTile: level ${level + upLevels} does not exist (the levels are 0 to ${info.maxLevel})`,
    );
  }

  const T = info.tileSize;
  const f = 2 ** upLevels;
  const tile: TileCoord = {
    level: plusZero(level + upLevels),
    col: plusZero(Math.floor(col / f)),
    row: plusZero(Math.floor(row / f)),
  };
  return {
    tile,
    rect: {
      x: plusZero(r.x / f - tile.col * T),
      y: plusZero(r.y / f - tile.row * T),
      width: r.width / f,
      height: r.height / f,
    },
  };
}
