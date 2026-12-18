/**
 * White-box tests for `tiles.ts`: every example of the contract, and the
 * properties that keep tiles in register (the tiles of a level cover it
 * exactly once; a stand-in from a coarser level shows the same area).
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CoreError } from './errors';
import type { Bounds } from './geometry';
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
} from './tiles';
import type { PyramidInfo, TileCoord } from './tiles';

/** The code of the CoreError `action` throws; fails when it does not throw one. */
function thrownCode(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof CoreError) return error.code;
    throw error;
  }
  throw new Error('expected a CoreError, but nothing was thrown');
}

/** Whether any number in `value` (at any depth) is `-0`. */
function containsNegativeZero(value: unknown): boolean {
  if (typeof value === 'number') return Object.is(value, -0);
  if (typeof value === 'object' && value !== null) return Object.values(value).some(containsNegativeZero);
  return false;
}

/** Tiles written as the contract writes them: `col_row`, separated by spaces. */
function written(tiles: readonly TileCoord[]): string {
  return tiles.map((tile) => `${tile.col}_${tile.row}`).join(' ');
}

const NON_FINITE_VALUES = [NaN, Infinity, -Infinity] as const;
const info = pyramidInfo(14400, 10800); // the contract's 48 x 36 in sheet at 300 dpi
const odd = pyramidInfo(1001, 700, 256);

// A pyramid of moderate size, so that walking all of its tiles stays cheap.
const pyramidArb = fc
  .tuple(fc.integer({ min: 1, max: 3000 }), fc.integer({ min: 1, max: 3000 }), fc.constantFrom(64, 100, 128, 256, 257, 512))
  .map(([width, height, tileSize]) => pyramidInfo(width, height, tileSize));

/** Every tile address of one level. */
function allTiles(pyramid: PyramidInfo, level: number): TileCoord[] {
  const entry = pyramid.levels[level];
  if (entry === undefined) throw new Error(`no level ${level}`);
  const tiles: TileCoord[] = [];
  for (let row = 0; row < entry.rows; row++) {
    for (let col = 0; col < entry.cols; col++) tiles.push({ level, col, row });
  }
  return tiles;
}

describe('pyramidInfo', () => {
  it('gives the documented examples', () => {
    expect(info).toStrictEqual({
      tileSize: 512,
      maxLevel: 5,
      levels: [
        { level: 0, width: 14400, height: 10800, cols: 29, rows: 22 },
        { level: 1, width: 7200, height: 5400, cols: 15, rows: 11 },
        { level: 2, width: 3600, height: 2700, cols: 8, rows: 6 },
        { level: 3, width: 1800, height: 1350, cols: 4, rows: 3 },
        { level: 4, width: 900, height: 675, cols: 2, rows: 2 },
        { level: 5, width: 450, height: 338, cols: 1, rows: 1 },
      ],
    });
    expect(pyramidInfo(512, 512)).toStrictEqual({ tileSize: 512, maxLevel: 0, levels: [{ level: 0, width: 512, height: 512, cols: 1, rows: 1 }] });
    expect(pyramidInfo(513, 100).maxLevel).toBe(1);
    expect(odd).toStrictEqual({
      tileSize: 256,
      maxLevel: 2,
      levels: [
        { level: 0, width: 1001, height: 700, cols: 4, rows: 3 },
        { level: 1, width: 501, height: 350, cols: 2, rows: 2 },
        { level: 2, width: 251, height: 175, cols: 1, rows: 1 },
      ],
    });
    expect(thrownCode(() => pyramidInfo(0, 100))).toBe('INVALID_RASTER_SIZE');
  });

  it('uses the default tile size when none, or undefined, is given', () => {
    expect(DEFAULT_TILE_SIZE).toBe(512);
    expect(pyramidInfo(2000, 1000).tileSize).toBe(512);
    expect(pyramidInfo(2000, 1000, undefined)).toStrictEqual(pyramidInfo(2000, 1000, 512));
  });

  it('halves, rounding up, until the level fits in one tile', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200000 }),
        fc.integer({ min: 1, max: 200000 }),
        fc.integer({ min: 1, max: 4096 }),
        (width, height, tileSize) => {
          const pyramid = pyramidInfo(width, height, tileSize);
          expect(pyramid.tileSize).toBe(tileSize);
          expect(pyramid.levels).toHaveLength(pyramid.maxLevel + 1);
          pyramid.levels.forEach((entry, k) => {
            expect(entry.level).toBe(k);
            expect(entry.width).toBe(Math.ceil(width / 2 ** k));
            expect(entry.height).toBe(Math.ceil(height / 2 ** k));
            expect(entry.cols).toBe(Math.ceil(entry.width / tileSize));
            expect(entry.rows).toBe(Math.ceil(entry.height / tileSize));
            const fitsInOneTile = entry.width <= tileSize && entry.height <= tileSize;
            expect(fitsInOneTile).toBe(k === pyramid.maxLevel); // maxLevel is the first level that fits
            expect(entry.cols === 1 && entry.rows === 1).toBe(fitsInOneTile);
          });
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('handles the smallest and the largest rasters', () => {
    expect(pyramidInfo(1, 1)).toStrictEqual({ tileSize: 512, maxLevel: 0, levels: [{ level: 0, width: 1, height: 1, cols: 1, rows: 1 }] });
    expect(pyramidInfo(1, 1, 1).maxLevel).toBe(0);
    expect(pyramidInfo(2, 1, 1).maxLevel).toBe(1);
    expect(pyramidInfo(513, 1).maxLevel).toBe(1);
    expect(pyramidInfo(1, 1025).maxLevel).toBe(2);
    const huge = pyramidInfo(Number.MAX_SAFE_INTEGER, 1, 1);
    expect(huge.maxLevel).toBe(53);
    expect(huge.levels[53]).toStrictEqual({ level: 53, width: 1, height: 1, cols: 1, rows: 1 });
  });

  it('throws INVALID_RASTER_SIZE for a width or height that is not a positive safe integer', () => {
    for (const bad of [0, -0, -1, 1.5, NaN, Infinity, -Infinity, 2 ** 53, '100', null, undefined]) {
      expect(thrownCode(() => pyramidInfo(bad as never, 100)), String(bad)).toBe('INVALID_RASTER_SIZE');
      expect(thrownCode(() => pyramidInfo(100, bad as never)), String(bad)).toBe('INVALID_RASTER_SIZE');
    }
  });

  it('throws INVALID_ARGUMENT for a tile size that is not a positive safe integer', () => {
    for (const bad of [0, -1, 1.5, NaN, Infinity, 2 ** 53, '512', null]) {
      expect(thrownCode(() => pyramidInfo(100, 100, bad as never)), String(bad)).toBe('INVALID_ARGUMENT');
    }
  });

  it('returns a new object every time', () => {
    const first = pyramidInfo(2000, 1000);
    const second = pyramidInfo(2000, 1000);
    expect(first).toStrictEqual(second);
    expect(first).not.toBe(second);
    expect(first.levels).not.toBe(second.levels);
  });
});

describe('levelSize (C86)', () => {
  it('gives the documented examples', () => {
    expect(levelSize(14400, 10800, 0)).toEqual({ width: 14400, height: 10800 });
    expect(levelSize(14400, 10800, 5)).toEqual({ width: 450, height: 338 });
    expect(levelSize(14400, 10800, 6)).toEqual({ width: 225, height: 169 });
    expect(levelSize(14400, 10800, 14)).toEqual({ width: 1, height: 1 });
    expect(levelSize(14400, 10800, 5000)).toEqual({ width: 1, height: 1 });
    expect(levelSize(1001, 700, 1)).toEqual({ width: 501, height: 350 });
  });

  it('equals the width and height of every level pyramidInfo lists', () => {
    for (const [width, height, tileSize] of [
      [14400, 10800, 512],
      [1001, 700, 256],
      [513, 100, 512],
      [1, 1, 512],
      [7, 99999, 64],
      [2 ** 53 - 1, 3, 512],
    ] as const) {
      const info = pyramidInfo(width, height, tileSize);
      for (const level of info.levels) {
        expect(levelSize(width, height, level.level)).toEqual({ width: level.width, height: level.height });
      }
    }
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200000 }),
        fc.integer({ min: 1, max: 200000 }),
        fc.constantFrom(1, 7, 256, 512),
        (width, height, tileSize) => {
          const info = pyramidInfo(width, height, tileSize);
          for (const level of info.levels) {
            expect(levelSize(width, height, level.level)).toStrictEqual({ width: level.width, height: level.height });
          }
        },
      ),
    );
  });

  it('level 0 is the raster size', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 53 - 1 }), fc.integer({ min: 1, max: 2 ** 53 - 1 }), (width, height) => {
        expect(levelSize(width, height, 0)).toStrictEqual({ width, height });
        expect(levelSize(width, height, -0)).toStrictEqual({ width, height });
      }),
    );
  });

  it('above maxLevel each step is ceil of half the one below, down to 1 x 1', () => {
    // the thumbnail level of a 48 x 36 in sheet at 300 dpi: the smallest k with both sides at most 256
    const { maxLevel } = pyramidInfo(14400, 10800);
    expect(maxLevel).toBe(5);
    expect(levelSize(14400, 10800, maxLevel + 1)).toEqual({ width: 225, height: 169 });

    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2 ** 53 - 1 }),
        fc.integer({ min: 1, max: 2 ** 53 - 1 }),
        fc.integer({ min: 1, max: 80 }),
        (width, height, k) => {
          const below = levelSize(width, height, k - 1);
          expect(levelSize(width, height, k)).toStrictEqual({
            width: Math.ceil(below.width / 2),
            height: Math.ceil(below.height / 2),
          });
        },
      ),
    );
  });

  it('a large level is 1 x 1, never 0, however large', () => {
    for (const k of [53, 54, 100, 1023, 1024, 1025, 5000, 2 ** 31, 2 ** 53 - 1, 1e300, Number.MAX_VALUE]) {
      expect(levelSize(2 ** 53 - 1, 2 ** 53 - 1, k)).toStrictEqual({ width: 1, height: 1 });
      expect(levelSize(1, 1, k)).toStrictEqual({ width: 1, height: 1 });
    }
    expect(levelSize(2 ** 53 - 1, 1, 52)).toStrictEqual({ width: 2, height: 1 });
    expect(levelSize(1, 1, 0)).toStrictEqual({ width: 1, height: 1 });
  });

  it('returns a new object every time, with whole numbers and no -0', () => {
    const first = levelSize(1001, 700, 3);
    expect(first).toEqual({ width: 126, height: 88 });
    expect(levelSize(1001, 700, 3)).not.toBe(first);
    expect(containsNegativeZero(levelSize(5, 5, 2000))).toBe(false);
  });

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, 2 ** 53, '100', null, undefined])(
    'refuses a raster width or height of %j (INVALID_RASTER_SIZE)',
    (size) => {
      expect(thrownCode(() => levelSize(size as number, 100, 0))).toBe('INVALID_RASTER_SIZE');
      expect(thrownCode(() => levelSize(100, size as number, 0))).toBe('INVALID_RASTER_SIZE');
      expect(thrownCode(() => levelSize(size as number, 100, 3))).toBe('INVALID_RASTER_SIZE');
    },
  );

  it.each([-1, 0.5, 1.5, -0.5, NaN, Infinity, -Infinity, '1', null, undefined])(
    'refuses the level %j (INVALID_ARGUMENT)',
    (k) => {
      expect(thrownCode(() => levelSize(100, 100, k as number))).toBe('INVALID_ARGUMENT');
    },
  );
});

describe('tileRectLevel', () => {
  it('gives the documented examples', () => {
    expect(tileRectLevel(info, 0, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 512, height: 512 });
    expect(tileRectLevel(info, 0, 28, 21)).toStrictEqual({ x: 14336, y: 10752, width: 64, height: 48 });
    expect(tileRectLevel(info, 3, 3, 2)).toStrictEqual({ x: 1536, y: 1024, width: 264, height: 326 });
    expect(tileRectLevel(info, 5, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 450, height: 338 });
    expect(thrownCode(() => tileRectLevel(info, 0, 29, 0))).toBe('TILE_OUT_OF_RANGE');
    expect(tileRectLevel(odd, 1, 1, 1)).toStrictEqual({ x: 256, y: 256, width: 245, height: 94 });
  });

  it('cuts every level into tiles that cover it exactly once', () => {
    fc.assert(
      fc.property(pyramidArb, (pyramid) => {
        for (const entry of pyramid.levels) {
          let area = 0;
          for (const tile of allTiles(pyramid, entry.level)) {
            const rect = tileRectLevel(pyramid, tile.level, tile.col, tile.row);
            expect(rect.x).toBe(tile.col * pyramid.tileSize);
            expect(rect.y).toBe(tile.row * pyramid.tileSize);
            expect(rect.width).toBeGreaterThan(0);
            expect(rect.height).toBeGreaterThan(0);
            expect(rect.width).toBeLessThanOrEqual(pyramid.tileSize);
            expect(rect.height).toBeLessThanOrEqual(pyramid.tileSize);
            expect(rect.x + rect.width).toBeLessThanOrEqual(entry.width);
            expect(rect.y + rect.height).toBeLessThanOrEqual(entry.height);
            // only the last column and the last row are cropped
            if (tile.col < entry.cols - 1) expect(rect.width).toBe(pyramid.tileSize);
            if (tile.row < entry.rows - 1) expect(rect.height).toBe(pyramid.tileSize);
            area += rect.width * rect.height;
          }
          expect(area).toBe(entry.width * entry.height); // disjoint by construction, so equal area means an exact cover
        }
      }),
      { numRuns: 200 },
    );
  });

  it('throws TILE_OUT_OF_RANGE for a tile that does not exist', () => {
    for (const level of [-1, 6, 0.5, NaN, Infinity, '0', null, undefined]) {
      expect(thrownCode(() => tileRectLevel(info, level as never, 0, 0)), String(level)).toBe('TILE_OUT_OF_RANGE');
    }
    for (const col of [-1, 29, 0.5, NaN, Infinity, '0', null]) {
      expect(thrownCode(() => tileRectLevel(info, 0, col as never, 0)), String(col)).toBe('TILE_OUT_OF_RANGE');
    }
    for (const row of [-1, 22, 0.5, NaN, Infinity, '0', null]) {
      expect(thrownCode(() => tileRectLevel(info, 0, 0, row as never)), String(row)).toBe('TILE_OUT_OF_RANGE');
    }
    expect(thrownCode(() => tileRectLevel(info, 5, 1, 0))).toBe('TILE_OUT_OF_RANGE'); // level 5 is a single tile
    expect(thrownCode(() => tileRectLevel(info, 5, 0, 1))).toBe('TILE_OUT_OF_RANGE');
  });

  it('never returns -0', () => {
    expect(containsNegativeZero(tileRectLevel(info, -0, -0, -0))).toBe(false);
    expect(tileRectLevel(info, -0, -0, -0)).toStrictEqual({ x: 0, y: 0, width: 512, height: 512 });
  });
});

describe('tileRectSheet', () => {
  it('gives the documented examples', () => {
    expect(tileRectSheet(info, 0, 28, 21)).toStrictEqual({ x: 14336, y: 10752, width: 64, height: 48 });
    expect(tileRectSheet(info, 2, 1, 1)).toStrictEqual({ x: 2048, y: 2048, width: 2048, height: 2048 });
    expect(tileRectSheet(info, 3, 3, 2)).toStrictEqual({ x: 12288, y: 8192, width: 2112, height: 2608 });
    expect(tileRectSheet(info, 5, 0, 0)).toStrictEqual({ x: 0, y: 0, width: 14400, height: 10800 });
    expect(tileRectSheet(odd, 1, 1, 1)).toStrictEqual({ x: 512, y: 512, width: 489, height: 188 });
  });

  it('is the level rectangle times 2^level, clipped to the sheet, and covers the sheet exactly once', () => {
    fc.assert(
      fc.property(pyramidArb, (pyramid) => {
        const sheet = pyramid.levels[0];
        if (sheet === undefined) throw new Error('a pyramid has a level 0');
        for (const entry of pyramid.levels) {
          const s = 2 ** entry.level;
          let area = 0;
          for (const tile of allTiles(pyramid, entry.level)) {
            const inLevel = tileRectLevel(pyramid, tile.level, tile.col, tile.row);
            const inSheet = tileRectSheet(pyramid, tile.level, tile.col, tile.row);
            expect(inSheet.x).toBe(inLevel.x * s);
            expect(inSheet.y).toBe(inLevel.y * s);
            expect(inSheet.width).toBe(Math.min((inLevel.x + inLevel.width) * s, sheet.width) - inSheet.x);
            expect(inSheet.height).toBe(Math.min((inLevel.y + inLevel.height) * s, sheet.height) - inSheet.y);
            expect(inSheet.width).toBeGreaterThan(0);
            expect(inSheet.height).toBeGreaterThan(0);
            // clipped by less than one level pixel
            expect(inLevel.width * s - inSheet.width).toBeLessThan(s);
            expect(inLevel.height * s - inSheet.height).toBeLessThan(s);
            area += inSheet.width * inSheet.height;
          }
          expect(area).toBe(sheet.width * sheet.height);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('throws TILE_OUT_OF_RANGE for a tile that does not exist, and never returns -0', () => {
    expect(thrownCode(() => tileRectSheet(info, 6, 0, 0))).toBe('TILE_OUT_OF_RANGE');
    expect(thrownCode(() => tileRectSheet(info, 0, 29, 0))).toBe('TILE_OUT_OF_RANGE');
    expect(thrownCode(() => tileRectSheet(info, 0, 0, 22))).toBe('TILE_OUT_OF_RANGE');
    expect(thrownCode(() => tileRectSheet(info, 1.5, 0, 0))).toBe('TILE_OUT_OF_RANGE');
    expect(thrownCode(() => tileRectSheet(info, 0, -1, 0))).toBe('TILE_OUT_OF_RANGE');
    expect(containsNegativeZero(tileRectSheet(info, -0, -0, -0))).toBe(false);
  });
});

describe('chooseLevel', () => {
  it('gives the documented examples', () => {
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

  it('switches level exactly at the powers of two', () => {
    for (let level = 0; level <= 20; level++) {
      const zoom = 1 / 2 ** level;
      expect(chooseLevel(zoom, 1, 30)).toBe(level);
      expect(chooseLevel(zoom * 1.001, 1, 30)).toBe(Math.max(level - 1, 0)); // a little more zoom: one level finer
      expect(chooseLevel(zoom * 0.999, 1, 30)).toBe(level);
      expect(chooseLevel(zoom / 3, 3, 30)).toBe(level); // only zoom x devicePixelRatio matters
    }
  });

  it('draws the chosen level at a scale in (0.5, 1], except at the ends of the pyramid', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.001, max: 32, noNaN: true }),
        fc.constantFrom(1, 1.25, 1.5, 2, 3),
        fc.integer({ min: 0, max: 12 }),
        (zoom, devicePixelRatio, maxLevel) => {
          const level = chooseLevel(zoom, devicePixelRatio, maxLevel);
          expect(Number.isInteger(level)).toBe(true);
          expect(level).toBeGreaterThanOrEqual(0);
          expect(level).toBeLessThanOrEqual(maxLevel);
          expect(level).toBe(Math.min(Math.max(Math.floor(Math.log2(1 / (zoom * devicePixelRatio)) + 1e-9), 0), maxLevel));
          const scale = zoom * devicePixelRatio * 2 ** level; // device pixels per level pixel
          if (level < maxLevel) expect(scale).toBeGreaterThan(0.5); // the next coarser level would be too coarse
          if (level > 0) expect(scale).toBeLessThanOrEqual(1 + 1e-8); // never enlarged, unless it is level 0
        },
      ),
      { numRuns: 3000 },
    );
  });

  it('gives an end of the pyramid when zoom x devicePixelRatio overflows or underflows', () => {
    expect(chooseLevel(1e300, 1e300, 7)).toBe(0);
    expect(chooseLevel(1e-300, 1e-300, 7)).toBe(7);
    expect(chooseLevel(Number.MIN_VALUE, 1, 7)).toBe(7);
    expect(chooseLevel(Number.MAX_VALUE, 1, 7)).toBe(0);
    expect(chooseLevel(1, 1, 0)).toBe(0);
    expect(chooseLevel(0.001, 1, 0)).toBe(0);
    expect(Object.is(chooseLevel(4, 1, -0), 0)).toBe(true);
  });

  it('throws NON_FINITE first, for a zoom or a ratio that is not finite', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => chooseLevel(bad, 1, 9))).toBe('NON_FINITE');
      expect(thrownCode(() => chooseLevel(1, bad, 9))).toBe('NON_FINITE');
      expect(thrownCode(() => chooseLevel(0, bad, 9))).toBe('NON_FINITE');
      expect(thrownCode(() => chooseLevel(bad, 1, -1))).toBe('NON_FINITE');
    }
  });

  it('throws INVALID_ARGUMENT for the rest', () => {
    for (const bad of [0, -0, -1]) {
      expect(thrownCode(() => chooseLevel(bad, 1, 9))).toBe('INVALID_ARGUMENT');
      expect(thrownCode(() => chooseLevel(1, bad, 9))).toBe('INVALID_ARGUMENT');
    }
    for (const maxLevel of [-1, 1.5, NaN, Infinity, -Infinity, '9', null, undefined]) {
      expect(thrownCode(() => chooseLevel(1, 1, maxLevel as never)), String(maxLevel)).toBe('INVALID_ARGUMENT');
    }
  });
});

describe('visibleTiles', () => {
  it('gives the documented examples', () => {
    expect(visibleTiles(info, 0, { minX: 600, minY: 100, maxX: 1500, maxY: 700 }, 0)).toStrictEqual([
      { level: 0, col: 2, row: 0 },
      { level: 0, col: 1, row: 0 },
      { level: 0, col: 2, row: 1 },
      { level: 0, col: 1, row: 1 },
    ]);
    expect(written(visibleTiles(info, 0, { minX: 600, minY: 100, maxX: 1500, maxY: 700 }, 1))).toBe('2_0 1_0 2_1 1_1 3_0 0_0 3_1 0_1 2_2 1_2 3_2 0_2');
    expect(written(visibleTiles(info, 2, { minX: 0, minY: 0, maxX: 4096, maxY: 2048 }, 0))).toBe('0_0 1_0 0_1 1_1 2_0 2_1');
    expect(visibleTiles(info, 5, { minX: 0, minY: 0, maxX: 14400, maxY: 10800 }, 0)).toStrictEqual([{ level: 5, col: 0, row: 0 }]);
    expect(visibleTiles(info, 0, { minX: -3000, minY: 0, maxX: -100, maxY: 500 }, 0)).toStrictEqual([]);
    expect(written(visibleTiles(info, 0, { minX: -3000, minY: 0, maxX: -100, maxY: 500 }, 1))).toBe('0_0 0_1');
  });

  it('selects the tiles that share a point with the bounds, widened by the margin, in the documented order', () => {
    // Coordinates in 1024ths of a pixel: fractional, but dividing them by the
    // level scale and the tile size is exact, so the geometric reading below
    // ("shares a point") and the documented floor formula must agree to the tile.
    const fixed = (min: number, max: number) => fc.integer({ min: min * 1024, max: max * 1024 }).map((n) => n / 1024);
    const boundsArb = fc
      .tuple(fixed(-2000, 5000), fixed(-2000, 5000), fixed(0, 3000), fixed(0, 3000))
      .map(([minX, minY, width, height]): Bounds => ({ minX, minY, maxX: minX + width, maxY: minY + height }));

    fc.assert(
      fc.property(pyramidArb, fc.nat(20), boundsArb, fc.integer({ min: 0, max: 2 }), (pyramid, levelSeed, bounds, margin) => {
        const level = levelSeed % (pyramid.maxLevel + 1);
        const T = pyramid.tileSize;
        const s = 2 ** level;
        const tiles = visibleTiles(pyramid, level, bounds, margin);

        // Which tiles, found the slow way: a tile [col T, (col + 1) T) x [row T, (row + 1) T) in level
        // pixels is hit when the closed bounds share a point with it; then widen by the margin.
        const hit = (first: number, last: number, index: number): boolean => first < (index + 1) * T && last >= index * T;
        const colsHit = (col: number): boolean => hit(bounds.minX / s, bounds.maxX / s, col);
        const rowsHit = (row: number): boolean => hit(bounds.minY / s, bounds.maxY / s, row);
        const within = (index: number, isHit: (i: number) => boolean): boolean => {
          // within `margin` tiles of the hit range, which may lie partly or wholly outside the level
          for (let i = index - margin; i <= index + margin; i++) if (isHit(i)) return true;
          return false;
        };
        const reaches = (index: number, first: number, last: number): boolean => {
          // the hit range [floor(first / T), floor(last / T)] widened by the margin contains index
          return index >= Math.floor(first / T) - margin && index <= Math.floor(last / T) + margin;
        };
        const expected = allTiles(pyramid, level).filter(
          (tile) => reaches(tile.col, bounds.minX / s, bounds.maxX / s) && reaches(tile.row, bounds.minY / s, bounds.maxY / s),
        );
        expect(new Set(tiles.map((tile) => tileKey(tile.level, tile.col, tile.row)))).toStrictEqual(
          new Set(expected.map((tile) => tileKey(tile.level, tile.col, tile.row))),
        );
        expect(tiles).toHaveLength(expected.length); // no tile twice
        // the two ways of saying "hit" agree
        for (const tile of allTiles(pyramid, level)) {
          expect(within(tile.col, colsHit)).toBe(reaches(tile.col, bounds.minX / s, bounds.maxX / s));
          expect(within(tile.row, rowsHit)).toBe(reaches(tile.row, bounds.minY / s, bounds.maxY / s));
        }

        // The order: by squared distance from the tile's nominal centre to the centre of the bounds, then row, then col.
        const key = (tile: TileCoord): number => {
          const dx = (tile.col + 0.5) * T - (bounds.minX / s + bounds.maxX / s) / 2;
          const dy = (tile.row + 0.5) * T - (bounds.minY / s + bounds.maxY / s) / 2;
          return dx * dx + dy * dy;
        };
        for (let i = 0; i + 1 < tiles.length; i++) {
          const a = tiles[i] as TileCoord;
          const b = tiles[i + 1] as TileCoord;
          const inOrder = key(a) < key(b) || (key(a) === key(b) && (a.row < b.row || (a.row === b.row && a.col < b.col)));
          expect(inOrder).toBe(true);
        }
        for (const tile of tiles) expect(tile.level).toBe(level);
      }),
      { numRuns: 500 },
    );
  });

  it('includes a tile whose left or top edge lies exactly on the far edge of the bounds', () => {
    // bounds ending exactly at x = 1024 and y = 512: tiles 2_* and *_1 start there
    expect(written(visibleTiles(info, 0, { minX: 600, minY: 100, maxX: 1024, maxY: 512 }, 0).sort((a, b) => a.row - b.row || a.col - b.col))).toBe('1_0 2_0 1_1 2_1');
    // ending just before: they are left out
    expect(written(visibleTiles(info, 0, { minX: 600, minY: 100, maxX: 1023.999, maxY: 511.999 }, 0))).toBe('1_0');
    // a single point is still a closed rectangle
    expect(written(visibleTiles(info, 0, { minX: 700, minY: 700, maxX: 700, maxY: 700 }, 0))).toBe('1_1');
    // a point on a tile corner belongs to the tile that starts there
    expect(written(visibleTiles(info, 0, { minX: 512, minY: 512, maxX: 512, maxY: 512 }, 0))).toBe('1_1');
  });

  it('clips to the level and gives nothing for bounds beyond it', () => {
    const everything = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
    expect(visibleTiles(info, 0, everything, 0)).toHaveLength(29 * 22);
    expect(visibleTiles(info, 4, everything, 3)).toHaveLength(4);
    expect(visibleTiles(info, 0, { minX: 20000, minY: 0, maxX: 30000, maxY: 500 }, 0)).toStrictEqual([]); // to the right
    expect(visibleTiles(info, 0, { minX: 0, minY: 20000, maxX: 500, maxY: 30000 }, 0)).toStrictEqual([]); // below
    expect(visibleTiles(info, 0, { minX: 0, minY: -900, maxX: 500, maxY: -1 }, 0)).toStrictEqual([]); // above
    // the last level pixel of an odd-sized level hangs over the sheet edge: still tile 1_1 of level 1
    expect(written(visibleTiles(odd, 1, { minX: 1000, minY: 699, maxX: 1001, maxY: 700 }, 0))).toBe('1_1');
  });

  it('accepts any whole margin, however large', () => {
    const corner = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    expect(visibleTiles(info, 3, corner, 100)).toHaveLength(12);
    expect(visibleTiles(info, 3, corner, 1e300)).toHaveLength(12);
    expect(written(visibleTiles(info, 3, { minX: 1e9, minY: 1e9, maxX: 2e9, maxY: 2e9 }, 1e300).slice(0, 2))).toBe('3_2 2_2');
    // sorting keys that overflow are all equal: the order falls back to row, then column
    const overflowing = { minX: -1.5e308, minY: -1.5e308, maxX: -1.5e308, maxY: -1.5e308 };
    expect(written(visibleTiles(info, 4, overflowing, 1.7e308))).toBe('0_0 1_0 0_1 1_1');
  });

  it('returns a new array of new objects, without -0', () => {
    const bounds = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    const first = visibleTiles(info, 0, bounds, 0);
    const second = visibleTiles(info, 0, bounds, 0);
    expect(first).toStrictEqual(second);
    expect(first).not.toBe(second);
    expect(first[0]).not.toBe(second[0]);
    expect(containsNegativeZero(visibleTiles(info, -0, { minX: -0, minY: -0, maxX: -0, maxY: -0 }, -0))).toBe(false);
  });

  it('throws NON_FINITE first, for a bound that is not finite', () => {
    const bounds = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    for (const bad of NON_FINITE_VALUES) {
      for (const name of ['minX', 'minY', 'maxX', 'maxY'] as const) {
        expect(thrownCode(() => visibleTiles(info, 0, { ...bounds, [name]: bad }, 0))).toBe('NON_FINITE');
        expect(thrownCode(() => visibleTiles(info, 99, { ...bounds, [name]: bad }, -1))).toBe('NON_FINITE');
      }
    }
  });

  it('throws TILE_OUT_OF_RANGE for a level that does not exist', () => {
    const bounds = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    for (const level of [-1, 6, 0.5, NaN, '0', null]) {
      expect(thrownCode(() => visibleTiles(info, level as never, bounds, 0)), String(level)).toBe('TILE_OUT_OF_RANGE');
    }
  });

  it('throws INVALID_ARGUMENT for inverted bounds or a bad margin', () => {
    const bounds = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    expect(thrownCode(() => visibleTiles(info, 0, { ...bounds, minX: 101 }, 0))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => visibleTiles(info, 0, { ...bounds, minY: 100.001 }, 0))).toBe('INVALID_ARGUMENT');
    for (const margin of [-1, 0.5, NaN, Infinity, '1', null, undefined]) {
      expect(thrownCode(() => visibleTiles(info, 0, bounds, margin as never)), String(margin)).toBe('INVALID_ARGUMENT');
    }
  });
});

describe('tileKey and parseTileKey', () => {
  it('gives the documented examples', () => {
    expect(tileKey(2, 3, 1)).toBe('2/3_1');
    expect(tileKey(0, 0, 0)).toBe('0/0_0');
    expect(tileKey(0, 28, 21)).toBe('0/28_21');
    expect(thrownCode(() => tileKey(0, -1, 0))).toBe('INVALID_ARGUMENT');

    expect(parseTileKey('2/3_1')).toStrictEqual({ level: 2, col: 3, row: 1 });
    expect(parseTileKey('0/28_21')).toStrictEqual({ level: 0, col: 28, row: 21 });
    for (const key of ['2/3', '02/3_1', ' 2/3_1', '2/-3_1', '2/3_1.0', '']) {
      expect(thrownCode(() => parseTileKey(key)), key).toBe('INVALID_TILE_KEY');
    }
  });

  it('round-trips every address and every accepted key', () => {
    const index = fc.oneof(fc.nat(100), fc.nat(), fc.constantFrom(0, 9, 10, Number.MAX_SAFE_INTEGER));
    fc.assert(
      fc.property(index, index, index, (level, col, row) => {
        const key = tileKey(level, col, row);
        expect(key).toMatch(/^(0|[1-9][0-9]*)\/(0|[1-9][0-9]*)_(0|[1-9][0-9]*)$/);
        const parsed = parseTileKey(key);
        expect(parsed).toStrictEqual({ level, col, row });
        expect(tileKey(parsed.level, parsed.col, parsed.row)).toBe(key);
      }),
    );
    expect(tileKey(Number.MAX_SAFE_INTEGER, 0, 0)).toBe('9007199254740991/0_0');
    expect(tileKey(-0, -0, -0)).toBe('0/0_0');
  });

  it('tileKey throws INVALID_ARGUMENT unless all three are non-negative safe integers', () => {
    for (const bad of [-1, 0.5, NaN, Infinity, -Infinity, 2 ** 53, '1', null, undefined]) {
      expect(thrownCode(() => tileKey(bad as never, 0, 0)), String(bad)).toBe('INVALID_ARGUMENT');
      expect(thrownCode(() => tileKey(0, bad as never, 0)), String(bad)).toBe('INVALID_ARGUMENT');
      expect(thrownCode(() => tileKey(0, 0, bad as never)), String(bad)).toBe('INVALID_ARGUMENT');
    }
  });

  it('parseTileKey accepts only the canonical text', () => {
    for (const key of [
      '2/3',
      '2/3_',
      '/3_1',
      '2/_1',
      '2_3_1',
      '2/3/1',
      '2/3_1_4',
      '02/3_1',
      '2/03_1',
      '2/3_01',
      '00/0_0',
      ' 2/3_1',
      '2/3_1 ',
      '2/3_1\n',
      '\n2/3_1',
      '2 /3_1',
      '+2/3_1',
      '2/-3_1',
      '2/3_-1',
      '2/3_1.0',
      '2.0/3_1',
      '2e0/3_1',
      '0x2/3_1',
      'a/b_c',
      '\uFF12/3_1', // a full-width digit two
      '\u0662/3_1', // an Arabic-Indic digit two
      '9007199254740992/0_0', // 2^53: not a safe integer
      '0/9007199254740993_0',
      '0/0_99999999999999999999',
      '',
      '/',
      '_',
    ]) {
      expect(thrownCode(() => parseTileKey(key)), JSON.stringify(key)).toBe('INVALID_TILE_KEY');
    }
    for (const value of [undefined, null, 2, 2.3, {}, ['2/3_1'], true]) {
      expect(thrownCode(() => parseTileKey(value as never))).toBe('INVALID_TILE_KEY');
    }
    expect(parseTileKey('9007199254740991/9007199254740991_9007199254740991')).toStrictEqual({
      level: Number.MAX_SAFE_INTEGER,
      col: Number.MAX_SAFE_INTEGER,
      row: Number.MAX_SAFE_INTEGER,
    });
  });

  it('gives the same result when called again (the pattern keeps no state)', () => {
    expect(parseTileKey('2/3_1')).toStrictEqual(parseTileKey('2/3_1'));
    expect(thrownCode(() => parseTileKey('x'))).toBe('INVALID_TILE_KEY');
    expect(parseTileKey('2/3_1')).toStrictEqual({ level: 2, col: 3, row: 1 });
  });
});

describe('ancestorTile', () => {
  it('gives the documented examples', () => {
    expect(ancestorTile(info, 0, 5, 3, 1)).toStrictEqual({ tile: { level: 1, col: 2, row: 1 }, rect: { x: 256, y: 256, width: 256, height: 256 } });
    expect(ancestorTile(info, 0, 5, 3, 2)).toStrictEqual({ tile: { level: 2, col: 1, row: 0 }, rect: { x: 128, y: 384, width: 128, height: 128 } });
    expect(ancestorTile(info, 0, 28, 21, 1)).toStrictEqual({ tile: { level: 1, col: 14, row: 10 }, rect: { x: 0, y: 256, width: 32, height: 24 } });
    expect(ancestorTile(info, 4, 1, 1, 1)).toStrictEqual({ tile: { level: 5, col: 0, row: 0 }, rect: { x: 256, y: 256, width: 194, height: 81.5 } });
    expect(ancestorTile(info, 3, 3, 2, 0)).toStrictEqual({ tile: { level: 3, col: 3, row: 2 }, rect: { x: 0, y: 0, width: 264, height: 326 } });
    expect(thrownCode(() => ancestorTile(info, 4, 1, 1, 2))).toBe('TILE_OUT_OF_RANGE');
  });

  it('names an existing tile whose image contains the stand-in rectangle, showing the same area', () => {
    fc.assert(
      fc.property(pyramidArb, fc.nat(1000), fc.nat(1000), fc.nat(1000), fc.nat(1000), (pyramid, levelSeed, colSeed, rowSeed, upSeed) => {
        const level = levelSeed % (pyramid.maxLevel + 1);
        const entry = pyramid.levels[level];
        if (entry === undefined) throw new Error('the level exists');
        const col = colSeed % entry.cols;
        const row = rowSeed % entry.rows;
        const upLevels = upSeed % (pyramid.maxLevel - level + 1);
        const f = 2 ** upLevels;
        const T = pyramid.tileSize;

        const { tile, rect } = ancestorTile(pyramid, level, col, row, upLevels);
        expect(tile).toStrictEqual({ level: level + upLevels, col: Math.floor(col / f), row: Math.floor(row / f) });
        const ancestorImage = tileRectLevel(pyramid, tile.level, tile.col, tile.row); // throws if the ancestor did not exist
        const requested = tileRectLevel(pyramid, level, col, row);

        // inside the ancestor's image (the last level pixel of the ancestor may be only partly covered)
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.y).toBeGreaterThanOrEqual(0);
        expect(rect.width).toBeGreaterThan(0);
        expect(rect.height).toBeGreaterThan(0);
        expect(rect.x + rect.width).toBeLessThanOrEqual(ancestorImage.width);
        expect(rect.y + rect.height).toBeLessThanOrEqual(ancestorImage.height);
        // the same area of the level: ancestor origin + rect, scaled back up, is the requested tile's rectangle
        expect((ancestorImage.x + rect.x) * f).toBe(requested.x);
        expect((ancestorImage.y + rect.y) * f).toBe(requested.y);
        expect(rect.width * f).toBe(requested.width);
        expect(rect.height * f).toBe(requested.height);
        expect(ancestorImage.x).toBe(tile.col * T);
        expect(containsNegativeZero({ tile, rect })).toBe(false);
      }),
      { numRuns: 2000 },
    );
  });

  it('returns the tile itself for upLevels 0', () => {
    expect(ancestorTile(info, 0, 28, 21, 0)).toStrictEqual({ tile: { level: 0, col: 28, row: 21 }, rect: { x: 0, y: 0, width: 64, height: 48 } });
    expect(ancestorTile(info, 5, 0, 0, 0)).toStrictEqual({ tile: { level: 5, col: 0, row: 0 }, rect: { x: 0, y: 0, width: 450, height: 338 } });
    expect(containsNegativeZero(ancestorTile(info, -0, -0, -0, -0))).toBe(false);
  });

  it('reaches the single tile of the coarsest level from anywhere', () => {
    expect(ancestorTile(info, 0, 28, 21, 5)).toStrictEqual({
      tile: { level: 5, col: 0, row: 0 },
      rect: { x: 14336 / 32, y: 10752 / 32, width: 64 / 32, height: 48 / 32 },
    });
  });

  it('throws TILE_OUT_OF_RANGE for a missing tile or a level above the pyramid', () => {
    expect(thrownCode(() => ancestorTile(info, 0, 29, 0, 1))).toBe('TILE_OUT_OF_RANGE');
    expect(thrownCode(() => ancestorTile(info, 0, 0, 22, 1))).toBe('TILE_OUT_OF_RANGE');
    expect(thrownCode(() => ancestorTile(info, 6, 0, 0, 0))).toBe('TILE_OUT_OF_RANGE');
    expect(thrownCode(() => ancestorTile(info, -1, 0, 0, 1))).toBe('TILE_OUT_OF_RANGE');
    expect(thrownCode(() => ancestorTile(info, 5, 0, 0, 1))).toBe('TILE_OUT_OF_RANGE');
    expect(thrownCode(() => ancestorTile(info, 0, 0, 0, 6))).toBe('TILE_OUT_OF_RANGE');
    expect(thrownCode(() => ancestorTile(info, 0, 0, 0, 1e300))).toBe('TILE_OUT_OF_RANGE');
  });

  it('throws INVALID_ARGUMENT for upLevels that is not an integer of at least 0', () => {
    for (const upLevels of [-1, 0.5, NaN, Infinity, -Infinity, '1', null, undefined]) {
      expect(thrownCode(() => ancestorTile(info, 0, 0, 0, upLevels as never)), String(upLevels)).toBe('INVALID_ARGUMENT');
    }
  });
});
