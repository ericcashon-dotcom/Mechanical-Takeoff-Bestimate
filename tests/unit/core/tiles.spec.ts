// Black-box tests of src/core/tiles.ts, written from the contract only
// (docs/core-notes.md "tiles.ts" and the TSDoc of each function).
//
// The pyramid: level 0 is the sheet, level k is ceil(w / 2^k) x ceil(h / 2^k),
// maxLevel is the first level that fits in one tile, and every level is cut
// into tileSize squares from the top-left with the right and bottom tiles
// cropped. All expected numbers are worked out by hand in the comments.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TILE_SIZE,
  ancestorTile,
  chooseLevel,
  levelSize,
  parseTileKey,
  pyramidInfo,
  tileKey,
  tileRectLevel,
  tileRectSheet,
  visibleTiles,
} from '../../../src/core/index';
import type { Bounds, PyramidInfo, TileCoord } from '../../../src/core/index';
import { deepFreeze, expectCoreError, expectNoNegativeZero } from './helpers';

const RUNS = { seed: 20261217, numRuns: 500 };

/** Tile addresses written the way the contract's examples write them: col_row. */
const names = (tiles: readonly TileCoord[]): string => tiles.map((t) => `${t.col}_${t.row}`).join(' ');
const bounds = (minX: number, minY: number, maxX: number, maxY: number): Bounds => ({ minX, minY, maxX, maxY });

describe('DEFAULT_TILE_SIZE', () => {
  it('is 512', () => {
    expect(DEFAULT_TILE_SIZE).toBe(512);
  });
});

// ---------------------------------------------------------------------------
// pyramidInfo
// ---------------------------------------------------------------------------

describe('pyramidInfo', () => {
  it('1 x 1: a single level with a single 1 x 1 tile', () => {
    expect(pyramidInfo(1, 1)).toStrictEqual({
      tileSize: 512,
      maxLevel: 0,
      levels: [{ level: 0, width: 1, height: 1, cols: 1, rows: 1 }],
    });
  });

  it('512 x 512: exactly one full tile, one level', () => {
    expect(pyramidInfo(512, 512)).toStrictEqual({
      tileSize: 512,
      maxLevel: 0,
      levels: [{ level: 0, width: 512, height: 512, cols: 1, rows: 1 }],
    });
  });

  it('513 x 512: one pixel too wide for a tile, so two levels', () => {
    // level 1: ceil(513 / 2) = 257 by 256
    expect(pyramidInfo(513, 512)).toStrictEqual({
      tileSize: 512,
      maxLevel: 1,
      levels: [
        { level: 0, width: 513, height: 512, cols: 2, rows: 1 },
        { level: 1, width: 257, height: 256, cols: 1, rows: 1 },
      ],
    });
  });

  it('1024 x 1025: one pixel too high at level 1, so three levels', () => {
    // level 1: 512 x ceil(1025 / 2) = 513 (two rows); level 2: 256 x ceil(1025 / 4) = 257
    expect(pyramidInfo(1024, 1025)).toStrictEqual({
      tileSize: 512,
      maxLevel: 2,
      levels: [
        { level: 0, width: 1024, height: 1025, cols: 2, rows: 3 },
        { level: 1, width: 512, height: 513, cols: 1, rows: 2 },
        { level: 2, width: 256, height: 257, cols: 1, rows: 1 },
      ],
    });
  });

  it('14400 x 10800: a 48 x 36 in sheet at 300 dpi', () => {
    expect(pyramidInfo(14400, 10800)).toStrictEqual({
      tileSize: 512,
      maxLevel: 5,
      levels: [
        { level: 0, width: 14400, height: 10800, cols: 29, rows: 22 }, // 28.1 and 21.1 tiles
        { level: 1, width: 7200, height: 5400, cols: 15, rows: 11 }, // 14.1 and 10.5
        { level: 2, width: 3600, height: 2700, cols: 8, rows: 6 }, // 7.03 and 5.3
        { level: 3, width: 1800, height: 1350, cols: 4, rows: 3 }, // 3.5 and 2.6
        { level: 4, width: 900, height: 675, cols: 2, rows: 2 }, // 1.8 and 1.3
        { level: 5, width: 450, height: 338, cols: 1, rows: 1 }, // 10800 / 32 = 337.5 -> 338
      ],
    });
  });

  it('19200 x 14400: a 48 x 36 in sheet at 400 dpi', () => {
    expect(pyramidInfo(19200, 14400)).toStrictEqual({
      tileSize: 512,
      maxLevel: 6,
      levels: [
        { level: 0, width: 19200, height: 14400, cols: 38, rows: 29 }, // 37.5 and 28.1 tiles
        { level: 1, width: 9600, height: 7200, cols: 19, rows: 15 }, // 18.75 and 14.1
        { level: 2, width: 4800, height: 3600, cols: 10, rows: 8 }, // 9.4 and 7.03
        { level: 3, width: 2400, height: 1800, cols: 5, rows: 4 }, // 4.7 and 3.5
        { level: 4, width: 1200, height: 900, cols: 3, rows: 2 }, // 2.3 and 1.8
        { level: 5, width: 600, height: 450, cols: 2, rows: 1 }, // 1.2 and 0.9
        { level: 6, width: 300, height: 225, cols: 1, rows: 1 },
      ],
    });
  });

  it('matches the other documented examples', () => {
    expect(pyramidInfo(513, 100).maxLevel).toBe(1);
    expect(pyramidInfo(1001, 700, 256)).toStrictEqual({
      tileSize: 256,
      maxLevel: 2,
      levels: [
        { level: 0, width: 1001, height: 700, cols: 4, rows: 3 },
        { level: 1, width: 501, height: 350, cols: 2, rows: 2 },
        { level: 2, width: 251, height: 175, cols: 1, rows: 1 },
      ],
    });
  });

  it('a very long, one pixel wide strip: the width stays 1, the height halves and rounds up', () => {
    // 100000 -> 50000 -> 25000 -> 12500 -> 6250 -> 3125 -> 1563 (1562.5) -> 782 (781.25) -> 391 (390.6)
    const info = pyramidInfo(1, 100000);
    expect(info.maxLevel).toBe(8);
    expect(info.levels.map((l) => l.width)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(info.levels.map((l) => l.height)).toEqual([100000, 50000, 25000, 12500, 6250, 3125, 1563, 782, 391]);
    expect(info.levels.map((l) => l.cols)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1]);
    // 195.3, 97.7, 48.8, 24.4, 12.2, 6.1, 3.05, 1.5, 0.76 tiles
    expect(info.levels.map((l) => l.rows)).toEqual([196, 98, 49, 25, 13, 7, 4, 2, 1]);
    expect(info.levels.map((l) => l.level)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('works with a tile size of 1 and with a custom tile size', () => {
    expect(pyramidInfo(3, 2, 1)).toStrictEqual({
      tileSize: 1,
      maxLevel: 2,
      levels: [
        { level: 0, width: 3, height: 2, cols: 3, rows: 2 },
        { level: 1, width: 2, height: 1, cols: 2, rows: 1 },
        { level: 2, width: 1, height: 1, cols: 1, rows: 1 },
      ],
    });
    // 14400 x 10800 with 256 px tiles: one level more than with 512 px tiles
    const small = pyramidInfo(14400, 10800, 256);
    expect(small.tileSize).toBe(256);
    expect(small.maxLevel).toBe(6);
    expect(small.levels[0]).toStrictEqual({ level: 0, width: 14400, height: 10800, cols: 57, rows: 43 }); // 56.25, 42.2
    expect(small.levels[6]).toStrictEqual({ level: 6, width: 225, height: 169, cols: 1, rows: 1 }); // 168.75 -> 169
    // a tile larger than the sheet: one level
    expect(pyramidInfo(14400, 10800, 16384).maxLevel).toBe(0);
  });

  it('uses 512 when the tile size is absent or undefined', () => {
    expect(pyramidInfo(2000, 1000).tileSize).toBe(512);
    expect(pyramidInfo(2000, 1000, undefined)).toStrictEqual(pyramidInfo(2000, 1000, 512));
    expect(pyramidInfo(2000, 1000, undefined).maxLevel).toBe(2); // 2000 -> 1000 -> 500
  });

  it('handles sizes beyond 32 bits', () => {
    // 2^31 + 1 wide: level 22 is ceil((2^31 + 1) / 2^22) = 513 px, one too many; level 23 is 257.
    const a = pyramidInfo(2 ** 31 + 1, 1);
    expect(a.maxLevel).toBe(23);
    expect(a.levels[22]).toStrictEqual({ level: 22, width: 513, height: 1, cols: 2, rows: 1 });
    expect(a.levels[23]).toStrictEqual({ level: 23, width: 257, height: 1, cols: 1, rows: 1 });
    // exactly 2^31 wide fits at level 22
    expect(pyramidInfo(2 ** 31, 1).maxLevel).toBe(22);
    // 2^40 wide: 2^31 tile columns at level 0, and level 31 is 512 px
    const b = pyramidInfo(2 ** 40, 1);
    expect(b.maxLevel).toBe(31);
    expect(b.levels[0]).toStrictEqual({ level: 0, width: 1099511627776, height: 1, cols: 2147483648, rows: 1 });
    expect(b.levels[31]).toStrictEqual({ level: 31, width: 512, height: 1, cols: 1, rows: 1 });
    // the largest safe integer: 2^53 - 1; level k is 2^(53-k) px for k >= 1; 512 at level 44
    const c = pyramidInfo(Number.MAX_SAFE_INTEGER, 1);
    expect(c.maxLevel).toBe(44);
    expect(c.levels[43]?.width).toBe(1024);
    expect(c.levels[44]?.width).toBe(512);
    expect(c.levels[0]?.cols).toBe(17592186044416); // 2^44
  });

  it('throws INVALID_RASTER_SIZE unless both sizes are positive safe integers', () => {
    for (const bad of [0, -1, -14400, 0.5, 14400.5, NaN, Infinity, -Infinity, 2 ** 53, '14400', null]) {
      expectCoreError(() => pyramidInfo(bad as never, 10800), 'INVALID_RASTER_SIZE');
      expectCoreError(() => pyramidInfo(14400, bad as never), 'INVALID_RASTER_SIZE');
    }
    expectCoreError(() => pyramidInfo(0, 100), 'INVALID_RASTER_SIZE');
  });

  it('throws INVALID_ARGUMENT unless the tile size is a positive safe integer', () => {
    for (const bad of [0, -512, 0.5, 511.5, NaN, Infinity, 2 ** 53, '512', null]) {
      expectCoreError(() => pyramidInfo(14400, 10800, bad as never), 'INVALID_ARGUMENT');
    }
  });

  it('returns a new object each time', () => {
    const first = pyramidInfo(14400, 10800);
    const second = pyramidInfo(14400, 10800);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
    expect(second.levels).not.toBe(first.levels);
  });

  it('follows the definition for any size (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200000 }),
        fc.integer({ min: 1, max: 200000 }),
        fc.constantFrom(1, 2, 7, 64, 256, 512, 1000, 1024),
        (w, h, tileSize) => {
          const info = pyramidInfo(w, h, tileSize);
          expect(info.tileSize).toBe(tileSize);
          expect(info.levels).toHaveLength(info.maxLevel + 1);
          info.levels.forEach((level, k) => {
            // integer arithmetic for ceil(n / d): floor((n + d - 1) / d)
            const width = Math.floor((w + 2 ** k - 1) / 2 ** k);
            const height = Math.floor((h + 2 ** k - 1) / 2 ** k);
            expect(level).toStrictEqual({
              level: k,
              width,
              height,
              cols: Math.floor((width + tileSize - 1) / tileSize),
              rows: Math.floor((height + tileSize - 1) / tileSize),
            });
            const fits = width <= tileSize && height <= tileSize;
            // only the last level fits in one tile
            expect(fits).toBe(k === info.maxLevel);
          });
          const top = info.levels[info.maxLevel];
          expect(top?.cols).toBe(1);
          expect(top?.rows).toBe(1);
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// tileRectLevel
// ---------------------------------------------------------------------------

describe('tileRectLevel', () => {
  const info = pyramidInfo(14400, 10800);

  it('matches the documented examples', () => {
    expect(tileRectLevel(info, 0, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 512, height: 512 });
    expect(tileRectLevel(info, 0, 28, 21)).toStrictEqual({ x: 14336, y: 10752, width: 64, height: 48 });
    expect(tileRectLevel(info, 3, 3, 2)).toStrictEqual({ x: 1536, y: 1024, width: 264, height: 326 });
    expect(tileRectLevel(info, 5, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 450, height: 338 });
  });

  it('crops only the tiles on the right and bottom edges', () => {
    // level 0: 14400 = 28 * 512 + 64, 10800 = 21 * 512 + 48
    expect(tileRectLevel(info, 0, 27, 20)).toStrictEqual({ x: 13824, y: 10240, width: 512, height: 512 }); // last full one
    expect(tileRectLevel(info, 0, 28, 0)).toStrictEqual({ x: 14336, y: 0, width: 64, height: 512 }); // right edge
    expect(tileRectLevel(info, 0, 0, 21)).toStrictEqual({ x: 0, y: 10752, width: 512, height: 48 }); // bottom edge
    // level 1: 7200 = 14 * 512 + 32, 5400 = 10 * 512 + 280
    expect(tileRectLevel(info, 1, 14, 10)).toStrictEqual({ x: 7168, y: 5120, width: 32, height: 280 });
    // level 2: 3600 = 7 * 512 + 16, 2700 = 5 * 512 + 140
    expect(tileRectLevel(info, 2, 7, 5)).toStrictEqual({ x: 3584, y: 2560, width: 16, height: 140 });
    // level 4: 900 = 512 + 388, 675 = 512 + 163
    expect(tileRectLevel(info, 4, 1, 1)).toStrictEqual({ x: 512, y: 512, width: 388, height: 163 });
    expect(tileRectLevel(info, 4, 0, 1)).toStrictEqual({ x: 0, y: 512, width: 512, height: 163 });
  });

  it('gives one-pixel edge tiles where the sheet is one pixel over', () => {
    const wide = pyramidInfo(513, 512);
    expect(tileRectLevel(wide, 0, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 512, height: 512 });
    expect(tileRectLevel(wide, 0, 1, 0)).toStrictEqual({ x: 512, y: 0, width: 1, height: 512 });
    expect(tileRectLevel(wide, 1, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 257, height: 256 });
    const tall = pyramidInfo(1024, 1025);
    expect(tileRectLevel(tall, 0, 1, 1)).toStrictEqual({ x: 512, y: 512, width: 512, height: 512 });
    expect(tileRectLevel(tall, 0, 0, 2)).toStrictEqual({ x: 0, y: 1024, width: 512, height: 1 });
    expect(tileRectLevel(tall, 0, 1, 2)).toStrictEqual({ x: 512, y: 1024, width: 512, height: 1 });
    expect(tileRectLevel(tall, 1, 0, 1)).toStrictEqual({ x: 0, y: 512, width: 512, height: 1 });
    expect(tileRectLevel(tall, 2, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 256, height: 257 });
  });

  it('covers the small and the large documented pyramids', () => {
    expect(tileRectLevel(pyramidInfo(1, 1), 0, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 1, height: 1 });
    expect(tileRectLevel(pyramidInfo(512, 512), 0, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 512, height: 512 });
    const big = pyramidInfo(19200, 14400);
    // level 0: 19200 = 37 * 512 + 256, 14400 = 28 * 512 + 64
    expect(tileRectLevel(big, 0, 37, 28)).toStrictEqual({ x: 18944, y: 14336, width: 256, height: 64 });
    // level 3 (2400 x 1800): 2400 = 4 * 512 + 352, 1800 = 3 * 512 + 264
    expect(tileRectLevel(big, 3, 4, 3)).toStrictEqual({ x: 2048, y: 1536, width: 352, height: 264 });
    // level 4 (1200 x 900)
    expect(tileRectLevel(big, 4, 2, 1)).toStrictEqual({ x: 1024, y: 512, width: 176, height: 388 });
    // level 5 (600 x 450): two columns, one row
    expect(tileRectLevel(big, 5, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 512, height: 450 });
    expect(tileRectLevel(big, 5, 1, 0)).toStrictEqual({ x: 512, y: 0, width: 88, height: 450 });
    expect(tileRectLevel(big, 6, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 300, height: 225 });
    // the odd-sized example with 256 px tiles
    expect(tileRectLevel(pyramidInfo(1001, 700, 256), 1, 1, 1)).toStrictEqual({ x: 256, y: 256, width: 245, height: 94 });
  });

  it('throws TILE_OUT_OF_RANGE for a tile that does not exist', () => {
    expectCoreError(() => tileRectLevel(info, 0, 29, 0), 'TILE_OUT_OF_RANGE'); // 29 columns: 0..28
    expectCoreError(() => tileRectLevel(info, 0, 0, 22), 'TILE_OUT_OF_RANGE'); // 22 rows: 0..21
    expectCoreError(() => tileRectLevel(info, 0, -1, 0), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectLevel(info, 0, 0, -1), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectLevel(info, 6, 0, 0), 'TILE_OUT_OF_RANGE'); // levels 0..5
    expectCoreError(() => tileRectLevel(info, -1, 0, 0), 'TILE_OUT_OF_RANGE');
    // the column exists at level 0 but not at level 5
    expectCoreError(() => tileRectLevel(info, 5, 1, 0), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectLevel(info, 4, 2, 0), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectLevel(info, 4, 0, 2), 'TILE_OUT_OF_RANGE');
  });

  it('throws TILE_OUT_OF_RANGE for a level, column or row that is not an integer', () => {
    for (const bad of [0.5, 1.5, NaN, Infinity, -Infinity, '0', null, undefined]) {
      expectCoreError(() => tileRectLevel(info, bad as never, 0, 0), 'TILE_OUT_OF_RANGE');
      expectCoreError(() => tileRectLevel(info, 0, bad as never, 0), 'TILE_OUT_OF_RANGE');
      expectCoreError(() => tileRectLevel(info, 0, 0, bad as never), 'TILE_OUT_OF_RANGE');
    }
  });
});

// ---------------------------------------------------------------------------
// tileRectSheet
// ---------------------------------------------------------------------------

describe('tileRectSheet', () => {
  const info = pyramidInfo(14400, 10800);

  it('matches the documented examples', () => {
    expect(tileRectSheet(info, 0, 28, 21)).toStrictEqual({ x: 14336, y: 10752, width: 64, height: 48 });
    expect(tileRectSheet(info, 2, 1, 1)).toStrictEqual({ x: 2048, y: 2048, width: 2048, height: 2048 });
    expect(tileRectSheet(info, 3, 3, 2)).toStrictEqual({ x: 12288, y: 8192, width: 2112, height: 2608 });
    expect(tileRectSheet(info, 5, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 14400, height: 10800 });
    const odd = pyramidInfo(1001, 700, 256);
    expect(tileRectSheet(odd, 1, 1, 1)).toStrictEqual({ x: 512, y: 512, width: 489, height: 188 });
  });

  it('is the level rectangle times 2^level for tiles that are not on an edge', () => {
    expect(tileRectSheet(info, 0, 3, 2)).toStrictEqual({ x: 1536, y: 1024, width: 512, height: 512 });
    expect(tileRectSheet(info, 1, 3, 2)).toStrictEqual({ x: 3072, y: 2048, width: 1024, height: 1024 });
    expect(tileRectSheet(info, 3, 1, 1)).toStrictEqual({ x: 4096, y: 4096, width: 4096, height: 4096 });
    expect(tileRectSheet(info, 4, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 8192, height: 8192 });
  });

  it('clips edge tiles to the sheet, also where the level pixel hangs over the edge', () => {
    // level 4 (900 x 675 level px, 16 sheet px each): 675 * 16 = 10800 exactly; 900 * 16 = 14400 exactly.
    expect(tileRectSheet(info, 4, 1, 1)).toStrictEqual({ x: 8192, y: 8192, width: 6208, height: 2608 });
    // level 5 is 338 px high, which would cover 338 * 32 = 10816 sheet px; clipped to 10800.
    expect(tileRectSheet(info, 5, 0, 0).height).toBe(10800);
    // 513 px wide sheet at level 1: 257 level px would cover 514; clipped to 513.
    const wide = pyramidInfo(513, 512);
    expect(tileRectSheet(wide, 1, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 513, height: 512 });
    expect(tileRectSheet(wide, 0, 1, 0)).toStrictEqual({ x: 512, y: 0, width: 1, height: 512 });
    // 1025 px high sheet: the second row of level 1 covers just the last sheet row.
    const tall = pyramidInfo(1024, 1025);
    expect(tileRectSheet(tall, 1, 0, 1)).toStrictEqual({ x: 0, y: 1024, width: 1024, height: 1 });
    expect(tileRectSheet(tall, 1, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 1024, height: 1024 });
    expect(tileRectSheet(tall, 2, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 1024, height: 1025 });
    expect(tileRectSheet(tall, 0, 1, 2)).toStrictEqual({ x: 512, y: 1024, width: 512, height: 1 });
  });

  it('covers the small and the large documented pyramids', () => {
    expect(tileRectSheet(pyramidInfo(1, 1), 0, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 1, height: 1 });
    expect(tileRectSheet(pyramidInfo(512, 512), 0, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 512, height: 512 });
    const big = pyramidInfo(19200, 14400);
    expect(tileRectSheet(big, 6, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 19200, height: 14400 });
    // level 5: one tile is 512 * 32 = 16384 sheet px; the second column is what is left: 19200 - 16384.
    expect(tileRectSheet(big, 5, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 16384, height: 14400 });
    expect(tileRectSheet(big, 5, 1, 0)).toStrictEqual({ x: 16384, y: 0, width: 2816, height: 14400 });
    // level 3: one tile is 4096 sheet px; column 4 starts at 16384, row 3 at 12288.
    expect(tileRectSheet(big, 3, 4, 3)).toStrictEqual({ x: 16384, y: 12288, width: 2816, height: 2112 });
    expect(tileRectSheet(big, 0, 37, 28)).toStrictEqual({ x: 18944, y: 14336, width: 256, height: 64 });
    // beyond 32 bits: the single top tile of a 2^40 px wide strip
    expect(tileRectSheet(pyramidInfo(2 ** 40, 1), 31, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 2 ** 40, height: 1 });
  });

  it('throws TILE_OUT_OF_RANGE for a tile that does not exist', () => {
    expectCoreError(() => tileRectSheet(info, 0, 29, 0), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectSheet(info, 0, 0, 22), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectSheet(info, 6, 0, 0), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectSheet(info, -1, 0, 0), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectSheet(info, 5, 0, 1), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectSheet(info, 0.5, 0, 0), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectSheet(info, 0, NaN, 0), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => tileRectSheet(info, 0, 0, 1.5), 'TILE_OUT_OF_RANGE');
  });

  it('the tiles of every level cover the sheet exactly once (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 3000 }),
        fc.integer({ min: 1, max: 3000 }),
        fc.constantFrom(64, 100, 256, 512),
        (w, h, tileSize) => {
          const p = pyramidInfo(w, h, tileSize);
          for (const level of p.levels) {
            let sheetArea = 0;
            let levelArea = 0;
            for (let row = 0; row < level.rows; row += 1) {
              for (let col = 0; col < level.cols; col += 1) {
                const inLevel = tileRectLevel(p, level.level, col, row);
                const onSheet = tileRectSheet(p, level.level, col, row);
                // level rectangle: on the tile grid, never empty, never larger than a tile, inside the level
                expect(inLevel.x).toBe(col * tileSize);
                expect(inLevel.y).toBe(row * tileSize);
                expect(inLevel.width).toBeGreaterThan(0);
                expect(inLevel.height).toBeGreaterThan(0);
                expect(inLevel.width).toBeLessThanOrEqual(tileSize);
                expect(inLevel.height).toBeLessThanOrEqual(tileSize);
                expect(inLevel.x + inLevel.width).toBeLessThanOrEqual(level.width);
                expect(inLevel.y + inLevel.height).toBeLessThanOrEqual(level.height);
                // only the last column and row may be cropped
                if (col < level.cols - 1) expect(inLevel.width).toBe(tileSize);
                if (row < level.rows - 1) expect(inLevel.height).toBe(tileSize);
                // sheet rectangle: the same place in sheet pixels, never empty, inside the sheet
                const s = 2 ** level.level;
                expect(onSheet.x).toBe(inLevel.x * s);
                expect(onSheet.y).toBe(inLevel.y * s);
                expect(onSheet.width).toBeGreaterThan(0);
                expect(onSheet.height).toBeGreaterThan(0);
                expect(onSheet.x + onSheet.width).toBeLessThanOrEqual(w);
                expect(onSheet.y + onSheet.height).toBeLessThanOrEqual(h);
                // at most one level pixel is lost to clipping
                expect(inLevel.width * s - onSheet.width).toBeGreaterThanOrEqual(0);
                expect(inLevel.width * s - onSheet.width).toBeLessThan(s);
                expect(inLevel.height * s - onSheet.height).toBeGreaterThanOrEqual(0);
                expect(inLevel.height * s - onSheet.height).toBeLessThan(s);
                sheetArea += onSheet.width * onSheet.height;
                levelArea += inLevel.width * inLevel.height;
              }
            }
            // grid cells that do not overlap and add up to the whole: an exact cover
            expect(sheetArea).toBe(w * h);
            expect(levelArea).toBe(level.width * level.height);
          }
        },
      ),
      { ...RUNS, numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// chooseLevel
// ---------------------------------------------------------------------------

describe('chooseLevel', () => {
  it('matches the documented examples', () => {
    expect(chooseLevel(4, 1, 9)).toBe(0);
    expect(chooseLevel(1, 1, 9)).toBe(0);
    expect(chooseLevel(0.6, 1, 9)).toBe(0);
    expect(chooseLevel(0.5, 1, 9)).toBe(1);
    expect(chooseLevel(0.3, 1, 9)).toBe(1);
    expect(chooseLevel(0.25, 1, 9)).toBe(2);
    expect(chooseLevel(0.1, 1, 9)).toBe(3);
    expect(chooseLevel(0.5, 2, 9)).toBe(0);
    expect(chooseLevel(0.25, 2, 9)).toBe(1);
    expect(chooseLevel(0.001, 1, 5)).toBe(5);
  });

  describe('switches level exactly where one level pixel becomes one device pixel', () => {
    // Level k is used from zoom * dpr = 2^-k downwards, so its boundary zoom is 2^-k / dpr.
    for (const dpr of [1, 1.25, 1.5, 2]) {
      it(`device pixel ratio ${dpr}: at, just above and just below each of the ten boundaries`, () => {
        for (let k = 0; k <= 9; k += 1) {
          const boundary = 2 ** -k / dpr;
          expect(chooseLevel(boundary, dpr, 9), `dpr ${dpr}, zoom ${boundary} (boundary of level ${k})`).toBe(k);
          // a little more zoomed in: the finer level (there is none finer than 0)
          expect(chooseLevel(boundary * 1.001, dpr, 9), `dpr ${dpr}, just above level ${k}`).toBe(Math.max(k - 1, 0));
          expect(chooseLevel(boundary * 1.4, dpr, 9), `dpr ${dpr}, well above level ${k}`).toBe(Math.max(k - 1, 0));
          // a little more zoomed out: still level k
          expect(chooseLevel(boundary * 0.999, dpr, 9), `dpr ${dpr}, just below level ${k}`).toBe(k);
          expect(chooseLevel(boundary * 0.51, dpr, 9), `dpr ${dpr}, well below level ${k}`).toBe(k);
        }
      });
    }
  });

  it('worked values for the fractional device pixel ratios', () => {
    // dpr 1.25: zoom * dpr = 1, 0.5, 0.25, 0.125 at zoom 0.8, 0.4, 0.2, 0.1
    expect(chooseLevel(0.8, 1.25, 9)).toBe(0);
    expect(chooseLevel(0.4, 1.25, 9)).toBe(1);
    expect(chooseLevel(0.2, 1.25, 9)).toBe(2);
    expect(chooseLevel(0.1, 1.25, 9)).toBe(3);
    expect(chooseLevel(0.41, 1.25, 9)).toBe(0); // 0.5125 device px per sheet px
    expect(chooseLevel(0.39, 1.25, 9)).toBe(1); // 0.4875
    // dpr 1.5: boundaries at zoom 2/3, 1/3, 1/6, 1/12
    expect(chooseLevel(2 / 3, 1.5, 9)).toBe(0);
    expect(chooseLevel(1 / 3, 1.5, 9)).toBe(1);
    expect(chooseLevel(1 / 6, 1.5, 9)).toBe(2);
    expect(chooseLevel(1 / 12, 1.5, 9)).toBe(3);
    expect(chooseLevel(0.34, 1.5, 9)).toBe(0); // 0.51
    expect(chooseLevel(0.33, 1.5, 9)).toBe(1); // 0.495
    // dpr 2
    expect(chooseLevel(1, 2, 9)).toBe(0);
    expect(chooseLevel(0.26, 2, 9)).toBe(0); // 0.52
    expect(chooseLevel(0.24, 2, 9)).toBe(1); // 0.48
    expect(chooseLevel(0.125, 2, 9)).toBe(2);
    expect(chooseLevel(0.0625, 2, 9)).toBe(3);
    // a 4K laptop at 250 % and a phone-like 3: dpr 2.5 and 3
    expect(chooseLevel(0.2, 2.5, 9)).toBe(1); // 0.5
    expect(chooseLevel(0.21, 2.5, 9)).toBe(0); // 0.525
    expect(chooseLevel(1 / 3, 3, 9)).toBe(0); // 1
    expect(chooseLevel(1 / 6, 3, 9)).toBe(1); // 0.5
  });

  it('keeps an exact power of two on its level, with a tolerance of about 1e-9', () => {
    // 0.25 * (1 + 1e-12): log2(1 / zoom) = 2 - 1.4e-12; plus 1e-9 it is still above 2: level 2.
    expect(chooseLevel(0.25 * (1 + 1e-12), 1, 9)).toBe(2);
    // 0.25 * (1 + 1e-8): 2 - 1.4e-8 + 1e-9 is below 2: level 1.
    expect(chooseLevel(0.25 * (1 + 1e-8), 1, 9)).toBe(1);
  });

  it('never goes below level 0 or above the coarsest level', () => {
    expect(chooseLevel(16, 1, 9)).toBe(0);
    expect(chooseLevel(16, 2, 9)).toBe(0);
    expect(chooseLevel(1000, 3, 9)).toBe(0);
    expect(chooseLevel(0.001, 1, 9)).toBe(9); // log2(1000) = 9.97
    expect(chooseLevel(0.0001, 1, 9)).toBe(9);
    expect(chooseLevel(0.0001, 1, 20)).toBe(13); // log2(10000) = 13.3
    expect(chooseLevel(0.03, 1, 5)).toBe(5); // log2(33.3) = 5.06
    expect(chooseLevel(0.04, 1, 5)).toBe(4); // log2(25) = 4.6
    expect(chooseLevel(0.03, 1, 0)).toBe(0);
    expect(chooseLevel(0.03, 1, 1)).toBe(1);
    expect(chooseLevel(1e-300, 1, 6)).toBe(6);
  });

  it('never returns -0', () => {
    expect(Object.is(chooseLevel(1, 1, 9), 0)).toBe(true);
    expect(Object.is(chooseLevel(16, 2, 0), 0)).toBe(true);
    expect(Object.is(chooseLevel(0.75, 1, 9), 0)).toBe(true);
  });

  it('throws NON_FINITE for a zoom or ratio that is not finite, before the other checks', () => {
    expectCoreError(() => chooseLevel(NaN, 1, 9), 'NON_FINITE');
    expectCoreError(() => chooseLevel(Infinity, 1, 9), 'NON_FINITE');
    expectCoreError(() => chooseLevel(0.5, NaN, 9), 'NON_FINITE');
    expectCoreError(() => chooseLevel(0.5, -Infinity, 9), 'NON_FINITE');
    expectCoreError(() => chooseLevel(NaN, 1, -1), 'NON_FINITE');
  });

  it('throws INVALID_ARGUMENT for a zoom or ratio that is not above zero, or a bad coarsest level', () => {
    expectCoreError(() => chooseLevel(0, 1, 9), 'INVALID_ARGUMENT');
    expectCoreError(() => chooseLevel(-0.5, 1, 9), 'INVALID_ARGUMENT');
    expectCoreError(() => chooseLevel(0.5, 0, 9), 'INVALID_ARGUMENT');
    expectCoreError(() => chooseLevel(0.5, -2, 9), 'INVALID_ARGUMENT');
    for (const bad of [-1, 0.5, 5.5, NaN, Infinity, -Infinity, '5', null]) {
      expectCoreError(() => chooseLevel(0.5, 1, bad as never), 'INVALID_ARGUMENT');
    }
  });

  it('draws the chosen level at a scale in (0.5, 1], except where it is clamped (property)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.001, max: 16, noNaN: true }),
        fc.constantFrom(1, 1.25, 1.5, 1.75, 2, 2.5, 3),
        fc.integer({ min: 0, max: 12 }),
        (zoom, dpr, maxLevel) => {
          const level = chooseLevel(zoom, dpr, maxLevel);
          expect(Number.isInteger(level)).toBe(true);
          expect(level).toBeGreaterThanOrEqual(0);
          expect(level).toBeLessThanOrEqual(maxLevel);
          // device pixels per level pixel
          const scale = zoom * dpr * 2 ** level;
          const slack = 1e-8; // the documented 1e-9 nudge, generously
          if (level > 0) expect(scale).toBeLessThanOrEqual(1 + slack); // never enlarged, unless it is level 0
          if (level < maxLevel) expect(scale).toBeGreaterThan(0.5 - slack); // never the coarser one too early
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// visibleTiles
// ---------------------------------------------------------------------------

describe('visibleTiles', () => {
  const info = pyramidInfo(14400, 10800);

  it('matches the documented example, nearest to the centre first', () => {
    // Centre (1050, 400). Tile centres: cols 1, 2 at x 768, 1280; rows 0, 1 at y 256, 768.
    // Keys: 2_0 = 230^2 + 144^2 = 73636; 1_0 = 282^2 + 144^2 = 100260; 2_1 = 188324; 1_1 = 214948.
    expect(visibleTiles(info, 0, bounds(600, 100, 1500, 700), 0)).toStrictEqual([
      { level: 0, col: 2, row: 0 },
      { level: 0, col: 1, row: 0 },
      { level: 0, col: 2, row: 1 },
      { level: 0, col: 1, row: 1 },
    ]);
  });

  it('adds whole rings of tiles for a margin, clipped to the level, in distance order', () => {
    // The same bounds with one ring: cols 0..3, rows 0..2 (row -1 does not exist).
    expect(names(visibleTiles(info, 0, bounds(600, 100, 1500, 700), 1))).toBe(
      '2_0 1_0 2_1 1_1 3_0 0_0 3_1 0_1 2_2 1_2 3_2 0_2',
    );
    // Two rings: cols 0..4 (col -1 does not exist), rows 0..3: 20 tiles.
    const two = visibleTiles(info, 0, bounds(600, 100, 1500, 700), 2);
    expect(two).toHaveLength(20);
    expect(names(two.slice(0, 4))).toBe('2_0 1_0 2_1 1_1');
    // Farthest: col 4 (centre x 2304, 1254 away) with row 3 (centre y 1792, 1392 away).
    expect(names(two.slice(-1))).toBe('4_3');
  });

  it('breaks ties by row, then column (documented level-2 example)', () => {
    // Level 2: bounds in level pixels 0..1024 by 0..512, centre (512, 256).
    // Keys: 0_0 and 1_0 both 65536; 0_1 and 1_1 both 327680; 2_0 589824; 2_1 851968.
    const tiles = visibleTiles(info, 2, bounds(0, 0, 4096, 2048), 0);
    expect(names(tiles)).toBe('0_0 1_0 0_1 1_1 2_0 2_1');
    expect(tiles.every((t) => t.level === 2)).toBe(true);
  });

  it('breaks a tie between a row neighbour and a column neighbour by row first', () => {
    // Bounds 0..512 square at level 0: centre (256, 256) is the centre of tile 0_0.
    // 1_0 and 0_1 are both 512 away: row 0 comes first. The right and bottom edges touch tiles 1 and are included.
    expect(names(visibleTiles(info, 0, bounds(0, 0, 512, 512), 0))).toBe('0_0 1_0 0_1 1_1');
    // A hair less and only the one tile is touched.
    expect(names(visibleTiles(info, 0, bounds(0, 0, 511.999, 511.999), 0))).toBe('0_0');
  });

  it('orders a whole level by distance from the centre of the sheet (worked by hand, level 3)', () => {
    // Level 3 is 1800 x 1350 level px: 4 x 3 tiles; centre (900, 675).
    // dx^2 for cols 0..3: 414736, 17424, 144400, 795664; dy^2 for rows 0..2: 175561, 8649, 366025.
    const tiles = visibleTiles(info, 3, bounds(0, 0, 14400, 10800), 0);
    expect(names(tiles)).toBe('1_1 2_1 1_0 2_0 1_2 0_1 2_2 0_0 0_2 3_1 3_0 3_2');
    expect(tiles.every((t) => t.level === 3)).toBe(true);
  });

  it('returns every tile of level 0 for the whole sheet, the middle one first and a far corner last', () => {
    const tiles = visibleTiles(info, 0, bounds(0, 0, 14400, 10800), 0);
    expect(tiles).toHaveLength(29 * 22);
    expect(new Set(tiles.map((t) => `${t.col}_${t.row}`)).size).toBe(29 * 22);
    // Centre (7200, 5400): the nearest tile centre is (7424, 5376) = tile 14_10.
    expect(tiles[0]).toStrictEqual({ level: 0, col: 14, row: 10 });
    // Farthest: 28_21, whose centre (14592, 11008) is (7392, 5608) away; 0_0 is (6944, 5144) away.
    expect(tiles[tiles.length - 1]).toStrictEqual({ level: 0, col: 28, row: 21 });
  });

  it('returns the single top tile for the coarsest level', () => {
    expect(visibleTiles(info, 5, bounds(0, 0, 14400, 10800), 0)).toStrictEqual([{ level: 5, col: 0, row: 0 }]);
    expect(visibleTiles(info, 5, bounds(7000, 5000, 7001, 5001), 3)).toStrictEqual([{ level: 5, col: 0, row: 0 }]);
  });

  it('clips to the tiles the level has when the bounds run past the right and bottom edges', () => {
    // cols 27..39 -> 27..28; rows 20..29 -> 20..21. Centre (17000, 12850) is beyond the corner,
    // so the corner tile 28_21 is nearest: keys 9191428, 11339780, 11919364, 14067716.
    expect(names(visibleTiles(info, 0, bounds(14000, 10700, 20000, 15000), 0))).toBe('28_21 28_20 27_21 27_20');
  });

  it('clips to the tiles the level has when the bounds run past the left and top edges', () => {
    expect(names(visibleTiles(info, 0, bounds(-100, -100, 100, 100), 0))).toBe('0_0');
    // -600..600: cols and rows would be -2..1; only 0 and 1 exist. Centre (0, 0): 0_0 nearest, then the
    // tie between 1_0 and 0_1 by row, then 1_1.
    expect(names(visibleTiles(info, 0, bounds(-600, -600, 600, 600), 0))).toBe('0_0 1_0 0_1 1_1');
  });

  it('returns nothing for bounds wholly off the sheet, unless the margin reaches back', () => {
    expect(visibleTiles(info, 0, bounds(-3000, 0, -100, 500), 0)).toStrictEqual([]);
    expect(names(visibleTiles(info, 0, bounds(-3000, 0, -100, 500), 1))).toBe('0_0 0_1');
    // beyond the right edge: first column would be 39, the level has 0..28
    expect(visibleTiles(info, 0, bounds(20000, 0, 21000, 500), 0)).toStrictEqual([]);
    expect(visibleTiles(info, 0, bounds(20000, 0, 21000, 500), 10)).toStrictEqual([]);
    // eleven rings reach column 28; rows 0..11, nearest row first
    expect(names(visibleTiles(info, 0, bounds(20000, 0, 21000, 500), 11))).toBe(
      '28_0 28_1 28_2 28_3 28_4 28_5 28_6 28_7 28_8 28_9 28_10 28_11',
    );
    // below the bottom edge
    expect(visibleTiles(info, 0, bounds(0, 12000, 500, 13000), 0)).toStrictEqual([]);
    // above the top edge
    expect(visibleTiles(info, 0, bounds(0, -5000, 500, -1), 0)).toStrictEqual([]);
  });

  it('accepts bounds that are a single point', () => {
    expect(names(visibleTiles(info, 0, bounds(700, 700, 700, 700), 0))).toBe('1_1');
    // a point exactly on a tile corner belongs to the tile it is the top-left corner of
    expect(names(visibleTiles(info, 0, bounds(512, 512, 512, 512), 0))).toBe('1_1');
    expect(names(visibleTiles(info, 0, bounds(0, 0, 0, 0), 0))).toBe('0_0');
    // the far corner of the sheet lies in the last tile
    expect(names(visibleTiles(info, 0, bounds(14400, 10800, 14400, 10800), 0))).toBe('28_21');
  });

  it('converts the bounds to level pixels before choosing tiles', () => {
    // Level 2: 4 sheet px per level px. Sheet x 2047.9 is level x 511.975 (tile 0); 2048 is 512 (tile 1).
    expect(names(visibleTiles(info, 2, bounds(100, 100, 2047.9, 2047.9), 0))).toBe('0_0');
    expect(names(visibleTiles(info, 2, bounds(2048, 2048, 2100, 2100), 0))).toBe('1_1');
    // Level 4: 16 sheet px per level px; tile 1 starts at sheet 8192.
    expect(names(visibleTiles(info, 4, bounds(8192, 0, 8200, 10), 0))).toBe('1_0');
    expect(names(visibleTiles(info, 4, bounds(8000, 0, 8191, 10), 0))).toBe('0_0');
  });

  it('works on the edge-case pyramids', () => {
    expect(visibleTiles(pyramidInfo(1, 1), 0, bounds(0, 0, 1, 1), 0)).toStrictEqual([{ level: 0, col: 0, row: 0 }]);
    expect(visibleTiles(pyramidInfo(1, 1), 0, bounds(0, 0, 1, 1), 5)).toStrictEqual([{ level: 0, col: 0, row: 0 }]);
    // 513 x 512, level 0: two columns; the centre (256.5, 256) is nearest tile 0
    expect(names(visibleTiles(pyramidInfo(513, 512), 0, bounds(0, 0, 513, 512), 0))).toBe('0_0 1_0');
    // 1024 x 1025, level 0: 2 x 3 tiles; centre (512, 512.5): rows 0 and 1 are 256.5 and 255.5 away
    expect(names(visibleTiles(pyramidInfo(1024, 1025), 0, bounds(0, 0, 1024, 1025), 0))).toBe(
      '0_1 1_1 0_0 1_0 0_2 1_2',
    );
  });

  it('returns a new array of new objects each time and leaves its arguments alone', () => {
    const b = deepFreeze(bounds(600, 100, 1500, 700));
    const frozenInfo = deepFreeze(pyramidInfo(14400, 10800));
    const first = visibleTiles(frozenInfo, 0, b, 0);
    const second = visibleTiles(frozenInfo, 0, b, 0);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
    expect(second[0]).not.toBe(first[0]);
    expectNoNegativeZero(first);
  });

  it('throws NON_FINITE for a bound that is not finite, before the other checks', () => {
    expectCoreError(() => visibleTiles(info, 0, bounds(NaN, 0, 100, 100), 0), 'NON_FINITE');
    expectCoreError(() => visibleTiles(info, 0, bounds(0, -Infinity, 100, 100), 0), 'NON_FINITE');
    expectCoreError(() => visibleTiles(info, 0, bounds(0, 0, Infinity, 100), 0), 'NON_FINITE');
    expectCoreError(() => visibleTiles(info, 0, bounds(0, 0, 100, NaN), 0), 'NON_FINITE');
    expectCoreError(() => visibleTiles(info, 99, bounds(NaN, 0, 100, 100), 0), 'NON_FINITE');
  });

  it('throws TILE_OUT_OF_RANGE for a level the pyramid does not have', () => {
    for (const bad of [-1, 6, 0.5, NaN, Infinity, '0', null]) {
      expectCoreError(() => visibleTiles(info, bad as never, bounds(0, 0, 100, 100), 0), 'TILE_OUT_OF_RANGE');
    }
  });

  it('throws INVALID_ARGUMENT for inverted bounds or a bad margin', () => {
    expectCoreError(() => visibleTiles(info, 0, bounds(100, 0, 99, 100), 0), 'INVALID_ARGUMENT');
    expectCoreError(() => visibleTiles(info, 0, bounds(0, 100, 100, 99.999), 0), 'INVALID_ARGUMENT');
    for (const bad of [-1, 0.5, NaN, Infinity, '1', null]) {
      expectCoreError(() => visibleTiles(info, 0, bounds(0, 0, 100, 100), bad as never), 'INVALID_ARGUMENT');
    }
  });

  it('selects exactly the tiles that touch the bounds, widened by the margin, in the documented order (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1500 }),
        fc.integer({ min: 1, max: 1500 }),
        fc.constantFrom(64, 100, 256),
        // Bounds on a grid of eighths of a sheet pixel: edges land exactly on tile edges often, and no
        // coordinate is so tiny that dividing it by the tile size underflows (there the formula, which is
        // what the contract makes binding, and the touching rule would part ways).
        fc.integer({ min: -4000, max: 16000 }).map((n) => n / 8),
        fc.integer({ min: -4000, max: 16000 }).map((n) => n / 8),
        fc.integer({ min: 0, max: 12000 }).map((n) => n / 8),
        fc.integer({ min: 0, max: 12000 }).map((n) => n / 8),
        fc.integer({ min: 0, max: 2 }),
        fc.nat(),
        (w, h, tileSize, minX, minY, spanX, spanY, margin, levelSeed) => {
          const p = pyramidInfo(w, h, tileSize);
          const level = levelSeed % (p.maxLevel + 1);
          const L = p.levels[level];
          if (L === undefined) throw new Error('test bug');
          const b = bounds(minX, minY, minX + spanX, minY + spanY);
          const got = visibleTiles(p, level, b, margin);

          // The definition, by brute force over every tile of the level: a tile is the half-open square
          // [col * T, (col + 1) * T); it touches the closed bounds (in level pixels) when it starts at or
          // before the bounds' end and ends after the bounds' start. The margin widens the touched range.
          const s = 2 ** level;
          const lo = { x: b.minX / s, y: b.minY / s };
          const hi = { x: b.maxX / s, y: b.maxY / s };
          const touchedCols: number[] = [];
          const touchedRows: number[] = [];
          // scan a generous range of columns and rows, including ones off the level
          for (let i = -40; i <= 80; i += 1) {
            if (i * tileSize <= hi.x && (i + 1) * tileSize > lo.x) touchedCols.push(i);
            if (i * tileSize <= hi.y && (i + 1) * tileSize > lo.y) touchedRows.push(i);
          }
          const want: { level: number; col: number; row: number; key: number }[] = [];
          if (touchedCols.length > 0 && touchedRows.length > 0) {
            const colFirst = Math.min(...touchedCols) - margin;
            const colLast = Math.max(...touchedCols) + margin;
            const rowFirst = Math.min(...touchedRows) - margin;
            const rowLast = Math.max(...touchedRows) + margin;
            for (let row = 0; row < L.rows; row += 1) {
              for (let col = 0; col < L.cols; col += 1) {
                if (col < colFirst || col > colLast || row < rowFirst || row > rowLast) continue;
                const dx = (col + 0.5) * tileSize - (lo.x + hi.x) / 2;
                const dy = (row + 0.5) * tileSize - (lo.y + hi.y) / 2;
                want.push({ level, col, row, key: dx * dx + dy * dy });
              }
            }
          }
          want.sort((a, c) => a.key - c.key || a.row - c.row || a.col - c.col);
          expect(got).toStrictEqual(want.map(({ level: lv, col, row }) => ({ level: lv, col, row })));
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// tileKey / parseTileKey
// ---------------------------------------------------------------------------

describe('tileKey', () => {
  it('writes level/col_row in plain decimal digits', () => {
    expect(tileKey(2, 3, 1)).toBe('2/3_1');
    expect(tileKey(0, 0, 0)).toBe('0/0_0');
    expect(tileKey(0, 28, 21)).toBe('0/28_21');
    expect(tileKey(10, 123, 4567)).toBe('10/123_4567');
    expect(tileKey(31, 2147483648, 0)).toBe('31/2147483648_0');
    expect(tileKey(0, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)).toBe('0/9007199254740991_9007199254740991');
    expect(tileKey(-0, -0, -0)).toBe('0/0_0');
  });

  it('is not checked against any pyramid', () => {
    expect(tileKey(99, 5, 5)).toBe('99/5_5');
  });

  it('throws INVALID_ARGUMENT unless all three are non-negative safe integers', () => {
    for (const bad of [-1, 0.5, 1.5, NaN, Infinity, -Infinity, 2 ** 53, 1e21, '1', null, undefined]) {
      expectCoreError(() => tileKey(bad as never, 0, 0), 'INVALID_ARGUMENT');
      expectCoreError(() => tileKey(0, bad as never, 0), 'INVALID_ARGUMENT');
      expectCoreError(() => tileKey(0, 0, bad as never), 'INVALID_ARGUMENT');
    }
  });
});

describe('parseTileKey', () => {
  it('reads the documented examples', () => {
    expect(parseTileKey('2/3_1')).toStrictEqual({ level: 2, col: 3, row: 1 });
    expect(parseTileKey('0/28_21')).toStrictEqual({ level: 0, col: 28, row: 21 });
  });

  it('reads zeros, long numbers and the largest safe integer', () => {
    expect(parseTileKey('0/0_0')).toStrictEqual({ level: 0, col: 0, row: 0 });
    expect(parseTileKey('10/123_4567')).toStrictEqual({ level: 10, col: 123, row: 4567 });
    expect(parseTileKey('31/2147483648_0')).toStrictEqual({ level: 31, col: 2147483648, row: 0 });
    expect(parseTileKey('0/9007199254740991_9007199254740991')).toStrictEqual({
      level: 0,
      col: 9007199254740991,
      row: 9007199254740991,
    });
    expect(parseTileKey('100/10_1000')).toStrictEqual({ level: 100, col: 10, row: 1000 });
  });

  it('round-trips with tileKey, both ways', () => {
    const coords: readonly (readonly [number, number, number])[] = [
      [0, 0, 0],
      [5, 0, 0],
      [0, 28, 21],
      [3, 3, 2],
      [12, 4095, 4095],
      [44, 0, 1],
    ];
    for (const [level, col, row] of coords) {
      const key = tileKey(level, col, row);
      expect(parseTileKey(key)).toStrictEqual({ level, col, row });
      const back = parseTileKey(key);
      expect(tileKey(back.level, back.col, back.row)).toBe(key);
    }
  });

  describe('throws INVALID_TILE_KEY for anything but the canonical form', () => {
    const rejected: readonly string[] = [
      '',
      ' ',
      '2/3',
      '2/3_',
      '/3_1',
      '2/_1',
      '2_3_1',
      '2/3/1',
      '2_3/1',
      '2/3_1_4',
      '1/2/3_4',
      '02/3_1', // leading zeros
      '2/03_1',
      '2/3_01',
      '00/0_0',
      '0/00_0',
      ' 2/3_1', // spaces
      '2/3_1 ',
      '2 /3_1',
      '2/ 3_1',
      '2/3 _1',
      '2/3_ 1',
      '2/3_1\n', // a trailing line break is still "something after"
      '\n2/3_1',
      '2/3_1\r\n',
      '\t2/3_1',
      '2/-3_1', // signs
      '-2/3_1',
      '2/3_-1',
      '+2/3_1',
      '2/+3_1',
      '2/3_1.0', // not plain integers
      '2.0/3_1',
      '2/3.5_1',
      '1e2/3_1',
      '2/1e2_1',
      '0x2/3_1',
      '2/3_1n',
      'a/b_c',
      'level/col_row',
      '2/3_x',
      'NaN/NaN_NaN',
      'Infinity/0_0',
      '2\\3_1',
      '2/3-1',
      '2/3,1',
      '2:3_1',
      '2//3_1',
      '2/3__1',
      '2/3_1/',
      '/2/3_1',
      '2/3_1_',
      '_2/3_1',
      '\uFF12/3_1', // a full-width digit
      '2/\u0663_1', // an Arabic-Indic digit
      '2/3_1\u0000',
      '0/9007199254740992_0', // 2^53: not a safe integer
      '9007199254740992/0_0',
      '0/0_9007199254740993',
      '0/99999999999999999999999999_0',
    ];
    for (const key of rejected) {
      it(JSON.stringify(key), () => {
        expectCoreError(() => parseTileKey(key), 'INVALID_TILE_KEY');
      });
    }

    it('a value that is not a string', () => {
      for (const bad of [null, undefined, 231, 2.3, true, { level: 2, col: 3, row: 1 }, ['2/3_1'], Symbol('2/3_1')]) {
        expectCoreError(() => parseTileKey(bad as never), 'INVALID_TILE_KEY');
      }
    });
  });

  it('returns a new object each time', () => {
    const first = parseTileKey('2/3_1');
    const second = parseTileKey('2/3_1');
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
  });

  it('round-trips any tile address (property)', () => {
    const safe = fc.oneof(fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }));
    fc.assert(
      fc.property(safe, safe, safe, (level, col, row) => {
        const key = tileKey(level, col, row);
        expect(key).toBe(`${level}/${col}_${row}`);
        expect(key).toMatch(/^(0|[1-9][0-9]*)\/(0|[1-9][0-9]*)_(0|[1-9][0-9]*)$/);
        expect(parseTileKey(key)).toStrictEqual({ level, col, row });
      }),
      RUNS,
    );
  });

  it('never accepts a text that tileKey would not have written (property)', () => {
    const piece = fc.constantFrom('0', '1', '2', '9', '10', '/', '_', ' ', '-', '.', '+', 'e', '00');
    fc.assert(
      fc.property(fc.array(piece, { minLength: 0, maxLength: 7 }), (pieces) => {
        const text = pieces.join('');
        const canonical = /^(0|[1-9][0-9]*)\/(0|[1-9][0-9]*)_(0|[1-9][0-9]*)$/.test(text);
        if (canonical) {
          const t = parseTileKey(text);
          expect(tileKey(t.level, t.col, t.row)).toBe(text);
        } else {
          expectCoreError(() => parseTileKey(text), 'INVALID_TILE_KEY');
        }
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// ancestorTile
// ---------------------------------------------------------------------------

describe('ancestorTile', () => {
  const info = pyramidInfo(14400, 10800);

  it('matches the documented examples', () => {
    expect(ancestorTile(info, 0, 5, 3, 1)).toStrictEqual({
      tile: { level: 1, col: 2, row: 1 },
      rect: { x: 256, y: 256, width: 256, height: 256 },
    });
    expect(ancestorTile(info, 0, 5, 3, 2)).toStrictEqual({
      tile: { level: 2, col: 1, row: 0 },
      rect: { x: 128, y: 384, width: 128, height: 128 },
    });
    expect(ancestorTile(info, 0, 28, 21, 1)).toStrictEqual({
      tile: { level: 1, col: 14, row: 10 },
      rect: { x: 0, y: 256, width: 32, height: 24 },
    });
    expect(ancestorTile(info, 4, 1, 1, 1)).toStrictEqual({
      tile: { level: 5, col: 0, row: 0 },
      rect: { x: 256, y: 256, width: 194, height: 81.5 },
    });
    expect(ancestorTile(info, 3, 3, 2, 0)).toStrictEqual({
      tile: { level: 3, col: 3, row: 2 },
      rect: { x: 0, y: 0, width: 264, height: 326 },
    });
  });

  it('maps the four children of a tile to its four quarters', () => {
    // Level 1 tile 2_1 covers level 0 tiles 4_2, 5_2, 4_3, 5_3.
    const parent = { level: 1, col: 2, row: 1 };
    expect(ancestorTile(info, 0, 4, 2, 1)).toStrictEqual({ tile: parent, rect: { x: 0, y: 0, width: 256, height: 256 } });
    expect(ancestorTile(info, 0, 5, 2, 1)).toStrictEqual({
      tile: parent,
      rect: { x: 256, y: 0, width: 256, height: 256 },
    });
    expect(ancestorTile(info, 0, 4, 3, 1)).toStrictEqual({
      tile: parent,
      rect: { x: 0, y: 256, width: 256, height: 256 },
    });
    expect(ancestorTile(info, 0, 5, 3, 1)).toStrictEqual({
      tile: parent,
      rect: { x: 256, y: 256, width: 256, height: 256 },
    });
  });

  it('goes up several levels at once', () => {
    // Level 0 tile 13_9 (x 6656, y 4608). Three levels up, one tile spans 8 x 8 level-0 tiles:
    // tile (1, 1) of level 3, whose origin is level-0 tile 8_8; offset (5, 1) tiles of 64 px each.
    expect(ancestorTile(info, 0, 13, 9, 3)).toStrictEqual({
      tile: { level: 3, col: 1, row: 1 },
      rect: { x: 320, y: 64, width: 64, height: 64 },
    });
    // Five levels up everything is in the single top tile: 6656 / 32 = 208, 4608 / 32 = 144, 512 / 32 = 16.
    expect(ancestorTile(info, 0, 13, 9, 5)).toStrictEqual({
      tile: { level: 5, col: 0, row: 0 },
      rect: { x: 208, y: 144, width: 16, height: 16 },
    });
    // From level 2 up to level 5: tile 7_5 is the cropped corner (x 3584, y 2560, 16 x 140): divided by 8.
    expect(ancestorTile(info, 2, 7, 5, 3)).toStrictEqual({
      tile: { level: 5, col: 0, row: 0 },
      rect: { x: 448, y: 320, width: 2, height: 17.5 },
    });
  });

  it('maps cropped edge tiles to a correspondingly cropped part, fractional where needed', () => {
    // 513 x 512: the 1 px wide edge tile of level 0 is half a pixel wide in level 1.
    const wide = pyramidInfo(513, 512);
    expect(ancestorTile(wide, 0, 1, 0, 1)).toStrictEqual({
      tile: { level: 1, col: 0, row: 0 },
      rect: { x: 256, y: 0, width: 0.5, height: 256 },
    });
    expect(ancestorTile(wide, 0, 0, 0, 1)).toStrictEqual({
      tile: { level: 1, col: 0, row: 0 },
      rect: { x: 0, y: 0, width: 256, height: 256 },
    });
    // 1024 x 1025: the 1 px high bottom tile 1_2 of level 0.
    const tall = pyramidInfo(1024, 1025);
    expect(ancestorTile(tall, 0, 1, 2, 1)).toStrictEqual({
      tile: { level: 1, col: 0, row: 1 },
      rect: { x: 256, y: 0, width: 256, height: 0.5 },
    });
    expect(ancestorTile(tall, 0, 1, 2, 2)).toStrictEqual({
      tile: { level: 2, col: 0, row: 0 },
      rect: { x: 128, y: 256, width: 128, height: 0.25 },
    });
    // level 1 tile 0_1 (512 x 1) seen in level 2
    expect(ancestorTile(tall, 1, 0, 1, 1)).toStrictEqual({
      tile: { level: 2, col: 0, row: 0 },
      rect: { x: 0, y: 256, width: 256, height: 0.5 },
    });
  });

  it('maps the far corner tile of the 19200 x 14400 pyramid (worked by hand)', () => {
    const big = pyramidInfo(19200, 14400);
    // Level 0 tile 37_28 is at (18944, 14336), 256 x 64.
    // Three levels up: tile (floor(37 / 8), floor(28 / 8)) = (4, 3); 18944 / 8 - 4 * 512 = 320; 14336 / 8 - 3 * 512 = 256.
    expect(ancestorTile(big, 0, 37, 28, 3)).toStrictEqual({
      tile: { level: 3, col: 4, row: 3 },
      rect: { x: 320, y: 256, width: 32, height: 8 },
    });
    // Six levels up: the single top tile; everything divided by 64.
    expect(ancestorTile(big, 0, 37, 28, 6)).toStrictEqual({
      tile: { level: 6, col: 0, row: 0 },
      rect: { x: 296, y: 224, width: 4, height: 1 },
    });
    // One level up: tile (18, 14); 9472 - 9216 = 256; 7168 - 7168 = 0.
    expect(ancestorTile(big, 0, 37, 28, 1)).toStrictEqual({
      tile: { level: 1, col: 18, row: 14 },
      rect: { x: 256, y: 0, width: 128, height: 32 },
    });
  });

  it('returns the tile itself for zero levels up', () => {
    expect(ancestorTile(info, 0, 0, 0, 0)).toStrictEqual({
      tile: { level: 0, col: 0, row: 0 },
      rect: { x: 0, y: 0, width: 512, height: 512 },
    });
    expect(ancestorTile(info, 0, 28, 21, 0)).toStrictEqual({
      tile: { level: 0, col: 28, row: 21 },
      rect: { x: 0, y: 0, width: 64, height: 48 },
    });
    expect(ancestorTile(info, 5, 0, 0, 0)).toStrictEqual({
      tile: { level: 5, col: 0, row: 0 },
      rect: { x: 0, y: 0, width: 450, height: 338 },
    });
    expectNoNegativeZero(ancestorTile(info, 0, 0, 0, 0));
    expectNoNegativeZero(ancestorTile(info, 0, 0, 0, 5));
  });

  it('throws TILE_OUT_OF_RANGE when the requested tile or the coarser level does not exist', () => {
    expectCoreError(() => ancestorTile(info, 4, 1, 1, 2), 'TILE_OUT_OF_RANGE'); // level 6 does not exist
    expectCoreError(() => ancestorTile(info, 5, 0, 0, 1), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => ancestorTile(info, 0, 0, 0, 6), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => ancestorTile(info, 0, 29, 0, 1), 'TILE_OUT_OF_RANGE'); // no such column
    expectCoreError(() => ancestorTile(info, 0, 0, 22, 1), 'TILE_OUT_OF_RANGE'); // no such row
    expectCoreError(() => ancestorTile(info, 6, 0, 0, 0), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => ancestorTile(info, -1, 0, 0, 1), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => ancestorTile(info, 0, 0.5, 0, 1), 'TILE_OUT_OF_RANGE');
    expectCoreError(() => ancestorTile(info, 0, 0, NaN, 1), 'TILE_OUT_OF_RANGE');
  });

  it('throws INVALID_ARGUMENT unless upLevels is an integer of at least 0', () => {
    for (const bad of [-1, 0.5, 1.5, NaN, Infinity, -Infinity, '1', null]) {
      expectCoreError(() => ancestorTile(info, 0, 0, 0, bad as never), 'INVALID_ARGUMENT');
    }
  });

  it('keeps the stand-in in register for every tile of random pyramids (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 40000 }),
        fc.integer({ min: 1, max: 40000 }),
        fc.constantFrom(64, 100, 256, 512),
        fc.nat(),
        fc.nat(),
        fc.nat(),
        fc.nat(),
        (w, h, tileSize, levelSeed, colSeed, rowSeed, upSeed) => {
          const p: PyramidInfo = pyramidInfo(w, h, tileSize);
          const level = levelSeed % (p.maxLevel + 1);
          const L = p.levels[level];
          if (L === undefined) throw new Error('test bug');
          const col = colSeed % L.cols;
          const row = rowSeed % L.rows;
          const up = upSeed % (p.maxLevel - level + 1);
          const f = 2 ** up;

          const a = ancestorTile(p, level, col, row, up);
          expectNoNegativeZero(a);
          // the coarser tile: `up` levels up, at the column and row that contain the requested tile
          expect(a.tile).toStrictEqual({ level: level + up, col: Math.floor(col / f), row: Math.floor(row / f) });
          // it exists, and the stand-in part lies inside its image
          const coarse = tileRectLevel(p, a.tile.level, a.tile.col, a.tile.row);
          expect(a.rect.x).toBeGreaterThanOrEqual(0);
          expect(a.rect.y).toBeGreaterThanOrEqual(0);
          expect(a.rect.width).toBeGreaterThan(0);
          expect(a.rect.height).toBeGreaterThan(0);
          expect(a.rect.x + a.rect.width).toBeLessThanOrEqual(coarse.width);
          expect(a.rect.y + a.rect.height).toBeLessThanOrEqual(coarse.height);
          // register: scaled back up by 2^up, the part is exactly where the requested tile is in its level
          const own = tileRectLevel(p, level, col, row);
          expect((coarse.x + a.rect.x) * f).toBe(own.x);
          expect((coarse.y + a.rect.y) * f).toBe(own.y);
          expect(a.rect.width * f).toBe(own.width);
          expect(a.rect.height * f).toBe(own.height);
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// levelSize (C86): the size of any level, also above maxLevel
// ---------------------------------------------------------------------------

describe('levelSize', () => {
  /** ceil(n / 2^k) in whole-number arithmetic, with no floating point anywhere. */
  const ceilHalvings = (n: number, k: number): number => {
    const shift = BigInt(k);
    return Number((BigInt(n) + (1n << shift) - 1n) >> shift);
  };

  it('matches the documented examples', () => {
    expect(levelSize(14400, 10800, 0)).toStrictEqual({ width: 14400, height: 10800 });
    expect(levelSize(14400, 10800, 5)).toStrictEqual({ width: 450, height: 338 }); // 10800 / 32 = 337.5
    expect(levelSize(14400, 10800, 6)).toStrictEqual({ width: 225, height: 169 }); // 168.75
    expect(levelSize(14400, 10800, 14)).toStrictEqual({ width: 1, height: 1 }); // 2^14 = 16384 exceeds both sides
    expect(levelSize(14400, 10800, 5000)).toStrictEqual({ width: 1, height: 1 });
    expect(levelSize(1001, 700, 1)).toStrictEqual({ width: 501, height: 350 }); // 500.5 rounds up
  });

  it('level 0 is the raster itself', () => {
    for (const [w, h] of [
      [1, 1],
      [1, 5000],
      [14400, 10800],
      [513, 512],
      [Number.MAX_SAFE_INTEGER, 1],
      [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    ] as const) {
      expect(levelSize(w, h, 0)).toStrictEqual({ width: w, height: h });
    }
  });

  it('walks a 14400 x 10800 sheet down to 1 x 1, each side on its own', () => {
    // Halving and rounding up by hand: 14400 is 2^6 * 225, 10800 is 2^4 * 675.
    const widths = [14400, 7200, 3600, 1800, 900, 450, 225, 113, 57, 29, 15, 8, 4, 2, 1, 1, 1];
    const heights = [10800, 5400, 2700, 1350, 675, 338, 169, 85, 43, 22, 11, 6, 3, 2, 1, 1, 1];
    for (let k = 0; k < widths.length; k += 1) {
      expect(levelSize(14400, 10800, k), `level ${k}`).toStrictEqual({ width: widths[k], height: heights[k] });
    }
  });

  it('rounds up at every odd size: one pixel more than a power of two never disappears', () => {
    expect(levelSize(513, 512, 1)).toStrictEqual({ width: 257, height: 256 });
    expect(levelSize(1025, 1024, 10)).toStrictEqual({ width: 2, height: 1 }); // 1025 / 1024 is just over 1
    expect(levelSize(1024, 1025, 10)).toStrictEqual({ width: 1, height: 2 });
    expect(levelSize(1024, 1024, 10)).toStrictEqual({ width: 1, height: 1 });
    expect(levelSize(1025, 1025, 11)).toStrictEqual({ width: 1, height: 1 });
    expect(levelSize(3, 1, 1)).toStrictEqual({ width: 2, height: 1 });
    expect(levelSize(1, 3, 2)).toStrictEqual({ width: 1, height: 1 });
    // a long thin strip keeps one side at 1 while the other still halves
    expect(levelSize(100000, 1, 3)).toStrictEqual({ width: 12500, height: 1 });
    expect(levelSize(1, 100001, 3)).toStrictEqual({ width: 1, height: 12501 }); // 12500.125
  });

  it('equals every level pyramidInfo lists, for any tile size', () => {
    for (const [w, h] of [
      [14400, 10800],
      [1, 1],
      [512, 512],
      [513, 512],
      [1024, 1025],
      [10800, 14400],
      [7, 100000],
      [99999, 3],
    ] as const) {
      for (const tileSize of [512, 256, 1, 100, 4096]) {
        const info = pyramidInfo(w, h, tileSize);
        for (const level of info.levels) {
          expect(levelSize(w, h, level.level), `${w}x${h} level ${level.level}`).toStrictEqual({
            width: level.width,
            height: level.height,
          });
        }
        // and it goes on above maxLevel, where pyramidInfo lists nothing: each step is ceil of half the one below
        let below = levelSize(w, h, info.maxLevel);
        for (let k = info.maxLevel + 1; k <= info.maxLevel + 25; k += 1) {
          const here = levelSize(w, h, k);
          expect(here, `${w}x${h} level ${k}`).toStrictEqual({
            width: Math.ceil(below.width / 2),
            height: Math.ceil(below.height / 2),
          });
          below = here;
        }
      }
    }
  });

  it('never gives a side below 1, however large the level is', () => {
    // 2 ** 1024 is no longer a finite double; the size still has to be 1 x 1, not 0 x 0.
    expect(2 ** 1024).toBe(Infinity);
    const levels = [53, 54, 64, 1000, 1022, 1023, 1024, 1025, 1074, 1075, 1076, 2000, 5000, 1e9, 2 ** 31, 2 ** 32, 2 ** 53 - 1];
    for (const k of levels) {
      expect(levelSize(14400, 10800, k), `level ${k}`).toStrictEqual({ width: 1, height: 1 });
      expect(levelSize(1, 1, k), `level ${k}`).toStrictEqual({ width: 1, height: 1 });
      expect(levelSize(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, k), `level ${k}`).toStrictEqual({ width: 1, height: 1 });
    }
    // integers beyond the safe range are still integers of at least 0: "there is no upper limit"
    expect(levelSize(14400, 10800, 2 ** 53)).toStrictEqual({ width: 1, height: 1 });
    expect(levelSize(14400, 10800, 1e300)).toStrictEqual({ width: 1, height: 1 });
    expect(levelSize(14400, 10800, Number.MAX_VALUE)).toStrictEqual({ width: 1, height: 1 });
  });

  it('is exact for the largest rasters', () => {
    const max = Number.MAX_SAFE_INTEGER; // 2^53 - 1
    expect(levelSize(max, max, 1)).toStrictEqual({ width: 2 ** 52, height: 2 ** 52 });
    expect(levelSize(max, 1, 52)).toStrictEqual({ width: 2, height: 1 });
    expect(levelSize(max, 2, 53)).toStrictEqual({ width: 1, height: 1 });
    expect(levelSize(2 ** 52 + 1, 2 ** 52, 52)).toStrictEqual({ width: 2, height: 1 });
    expect(levelSize(2 ** 52 + 1, 2 ** 52, 1)).toStrictEqual({ width: 2 ** 51 + 1, height: 2 ** 51 });
  });

  it('reads a level of -0 as 0 (C9) and never returns -0', () => {
    const size = levelSize(14400, 10800, -0);
    expect(size).toStrictEqual({ width: 14400, height: 10800 });
    expectNoNegativeZero(size);
  });

  it('returns a new plain object with exactly width and height each time', () => {
    const first = levelSize(1001, 700, 1);
    const second = levelSize(1001, 700, 1);
    expect(Object.keys(first).sort()).toEqual(['height', 'width']);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
  });

  describe('refuses', () => {
    it('a width or height that is not a positive safe integer: INVALID_RASTER_SIZE', () => {
      const badSides: readonly unknown[] = [
        0,
        -0,
        -1,
        -14400,
        0.5,
        1000.5,
        14400.000000000002,
        NaN,
        Infinity,
        -Infinity,
        Number.MAX_SAFE_INTEGER + 1,
        2 ** 60,
        1e300,
        '14400',
        '',
        null,
        undefined,
        true,
        [14400],
        {},
        14400n,
      ];
      for (const side of badSides) {
        expectCoreError(() => levelSize(side as never, 10800, 0), 'INVALID_RASTER_SIZE');
        expectCoreError(() => levelSize(14400, side as never, 0), 'INVALID_RASTER_SIZE');
        expectCoreError(() => levelSize(side as never, 10800, 3), 'INVALID_RASTER_SIZE');
        expectCoreError(() => levelSize(14400, side as never, 5000), 'INVALID_RASTER_SIZE');
      }
      expectCoreError(() => levelSize(0, 700, 1), 'INVALID_RASTER_SIZE'); // the documented example
      expectCoreError(() => levelSize(0, 0, 0), 'INVALID_RASTER_SIZE');
    });

    it('a level that is not an integer of at least 0: INVALID_ARGUMENT', () => {
      const badLevels: readonly unknown[] = [
        1.5,
        0.5,
        5e-324,
        0.9999999999999999,
        -1,
        -5,
        -0.5,
        -5e-324,
        NaN,
        Infinity,
        -Infinity,
        '1',
        '',
        null,
        undefined,
        true,
        false,
        [1],
        {},
        1n,
      ];
      for (const k of badLevels) {
        expectCoreError(() => levelSize(14400, 10800, k as never), 'INVALID_ARGUMENT');
        expectCoreError(() => levelSize(1, 1, k as never), 'INVALID_ARGUMENT');
      }
      expectCoreError(() => levelSize(1001, 700, 1.5), 'INVALID_ARGUMENT'); // the documented example
    });
  });

  it('agrees with whole-number arithmetic for any raster and any level (property)', () => {
    const side = fc.oneof(
      fc.integer({ min: 1, max: 200000 }),
      fc.integer({ min: 1, max: 64 }),
      fc.maxSafeNat().filter((n) => n >= 1),
      fc.integer({ min: 0, max: 52 }).chain((e) => fc.constantFrom(2 ** e, 2 ** e + 1, Math.max(1, 2 ** e - 1))),
    );
    const level = fc.oneof(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 3000 }));
    fc.assert(
      fc.property(side, side, level, (w, h, k) => {
        const size = levelSize(w, h, k);
        expect(size).toStrictEqual({ width: ceilHalvings(w, k), height: ceilHalvings(h, k) });
        expect(size.width).toBeGreaterThanOrEqual(1);
        expect(size.height).toBeGreaterThanOrEqual(1);
        // each level is ceil of half the one below
        const up = levelSize(w, h, k + 1);
        expect(up).toStrictEqual({ width: Math.ceil(size.width / 2), height: Math.ceil(size.height / 2) });
        // the width does not depend on the height, nor the height on the width
        expect(levelSize(w, 1, k).width).toBe(size.width);
        expect(levelSize(1, h, k).height).toBe(size.height);
      }),
      RUNS,
    );
  });

  it('agrees with pyramidInfo on every listed level (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 300000 }),
        fc.integer({ min: 1, max: 300000 }),
        fc.constantFrom(512, 256, 1024, 64, 1, 300),
        (w, h, tileSize) => {
          const info = pyramidInfo(w, h, tileSize);
          for (const level of info.levels) {
            expect(levelSize(w, h, level.level)).toStrictEqual({ width: level.width, height: level.height });
          }
          // maxLevel is the smallest level that fits one tile: the one below it (if any) does not fit
          const top = levelSize(w, h, info.maxLevel);
          expect(Math.max(top.width, top.height)).toBeLessThanOrEqual(tileSize);
          if (info.maxLevel > 0) {
            const under = levelSize(w, h, info.maxLevel - 1);
            expect(Math.max(under.width, under.height)).toBeGreaterThan(tileSize);
          }
        },
      ),
      RUNS,
    );
  });
});
