/**
 * Block and tile arithmetic (docs/ARCHITECTURE.md 8.6, 8.7): 4096 px blocks, the tiles
 * inside them, the overview and thumbnail levels, the order of rendering.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { levelSize, pyramidInfo, tileKey } from '../../../src/core/index';
import { blockFootprintAtLevel, blockGrid, blockOfTile, blockRect, blockTiles, blockTilesAtLevel, blockTopLevel, levelTiles, orderBlocks, overviewLevel, overviewLevels, thumbnailLevel, upperLevels } from '../../../src/raster/blocks';

describe('blocks', () => {
  it('a 10900 x 7351 sheet is 3 x 2 blocks, the edge ones cropped', () => {
    expect(blockGrid(10900, 7351)).toEqual({ cols: 3, rows: 2, count: 6 });
    expect(blockRect(10900, 7351, 0)).toEqual({ x: 0, y: 0, width: 4096, height: 4096 });
    expect(blockRect(10900, 7351, 2)).toEqual({ x: 8192, y: 0, width: 2708, height: 4096 });
    expect(blockRect(10900, 7351, 5)).toEqual({ x: 8192, y: 4096, width: 2708, height: 3255 });
    expect(() => blockRect(10900, 7351, 6)).toThrow(RangeError);
    expect(() => blockRect(10900, 7351, -1)).toThrow(RangeError);
  });

  it('a sheet of exactly 4096 x 4096 is one block; one pixel more is two', () => {
    expect(blockGrid(4096, 4096).count).toBe(1);
    expect(blockGrid(4097, 4096)).toEqual({ cols: 2, rows: 1, count: 2 });
    expect(blockRect(4097, 4096, 1)).toEqual({ x: 4096, y: 0, width: 1, height: 4096 });
  });

  it('the blocks tile the sheet exactly', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20000 }), fc.integer({ min: 1, max: 20000 }), (w, h) => {
        const grid = blockGrid(w, h);
        let area = 0;
        for (let i = 0; i < grid.count; i++) {
          const r = blockRect(w, h, i);
          expect(r.x % 4096).toBe(0);
          expect(r.y % 4096).toBe(0);
          expect(r.width).toBeGreaterThan(0);
          expect(r.height).toBeGreaterThan(0);
          expect(r.x + r.width).toBeLessThanOrEqual(w);
          expect(r.y + r.height).toBeLessThanOrEqual(h);
          area += r.width * r.height;
        }
        expect(area).toBe(w * h);
      }),
      { numRuns: 200 },
    );
  });
});

describe('tiles of a block', () => {
  it('a full block is 64 + 16 + 4 + 1 tiles of levels 0 to 3', () => {
    const info = pyramidInfo(10900, 7351);
    expect([0, 1, 2, 3].map((k) => blockTilesAtLevel(info, 10900, 7351, 0, k).length)).toEqual([64, 16, 4, 1]);
    expect(blockTilesAtLevel(info, 10900, 7351, 0, 4)).toEqual([]);
    // Block 4 (column 1, row 1) starts at tile 8,8 of level 0 and is tile 1,1 of level 3.
    expect(blockTilesAtLevel(info, 10900, 7351, 4, 0)[0]).toEqual({ level: 0, col: 8, row: 8 });
    expect(blockTilesAtLevel(info, 10900, 7351, 4, 3)).toEqual([{ level: 3, col: 1, row: 1 }]);
  });

  it('every tile of levels 0 to 3 belongs to exactly one block, and blockOfTile names it', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 15000 }), fc.integer({ min: 1, max: 15000 }), (w, h) => {
        const info = pyramidInfo(w, h);
        const grid = blockGrid(w, h);
        const seen = new Map<string, number>();
        for (let b = 0; b < grid.count; b++) {
          for (const t of blockTiles(info, w, h, b)) {
            const key = tileKey(t.level, t.col, t.row);
            expect(seen.has(key)).toBe(false);
            seen.set(key, b);
            expect(blockOfTile(w, h, t)).toBe(b);
          }
        }
        let expected = 0;
        for (let k = 0; k <= blockTopLevel(info); k++) {
          const tiles = levelTiles(info, k);
          expected += tiles.length;
          for (const t of tiles) expect(seen.has(tileKey(t.level, t.col, t.row))).toBe(true);
        }
        expect(seen.size).toBe(expected);
      }),
      { numRuns: 60 },
    );
  });

  it('a tile above level 3 belongs to no block', () => {
    expect(blockOfTile(20000, 20000, { level: 4, col: 0, row: 0 })).toBeNull();
    expect(blockOfTile(10900, 7351, { level: 0, col: 24, row: 0 })).toBeNull();
  });

  it('a small sheet has its whole pyramid inside its one block', () => {
    const info = pyramidInfo(1650, 1275);
    expect(info.maxLevel).toBe(2);
    expect(blockTopLevel(info)).toBe(2);
    expect(blockTiles(info, 1650, 1275, 0).map((t) => t.level)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2]);
    expect(upperLevels(info)).toEqual([]);
  });

  it('the levels made at the end are 4 to the top', () => {
    expect(upperLevels(pyramidInfo(14400, 10800))).toEqual([4, 5]);
    expect(upperLevels(pyramidInfo(5400, 3600))).toEqual([4]);
    expect(upperLevels(pyramidInfo(4096, 4096))).toEqual([]);
  });
});

describe('overview and thumbnail levels (8.6)', () => {
  it('the overview level is the smallest with both sides at most 2048', () => {
    expect(overviewLevel(10900, 7351)).toBe(3); // 1363 x 919
    expect(overviewLevel(14400, 10800)).toBe(3); // 1800 x 1350
    expect(overviewLevel(16385, 100)).toBe(4);
    expect(overviewLevel(16384, 16384)).toBe(3);
    expect(overviewLevel(2048, 2048)).toBe(0);
    expect(overviewLevel(2049, 10)).toBe(1);
    expect(overviewLevels(10900, 7351)).toEqual([3, 4, 5]);
    expect(overviewLevels(1650, 1275)).toEqual([0, 1, 2]);
  });

  it('the thumbnail level is the smallest with both sides at most 256, and may lie above the top of the pyramid', () => {
    expect(thumbnailLevel(10900, 7351)).toBe(6); // 171 x 115
    expect(thumbnailLevel(14400, 10800)).toBe(6); // 225 x 169
    expect(levelSize(14400, 10800, 6)).toEqual({ width: 225, height: 169 });
    expect(thumbnailLevel(1650, 1275)).toBe(3);
    expect(pyramidInfo(1650, 1275).maxLevel).toBe(2);
    expect(thumbnailLevel(256, 256)).toBe(0);
    expect(thumbnailLevel(257, 1)).toBe(1);
  });

  it('never below the overview level, for any sheet', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 40000 }), fc.integer({ min: 1, max: 40000 }), (w, h) => {
        const ko = overviewLevel(w, h);
        const kt = thumbnailLevel(w, h);
        expect(kt).toBeGreaterThanOrEqual(ko);
        expect(ko).toBeLessThanOrEqual(pyramidInfo(w, h).maxLevel);
        const o = levelSize(w, h, ko);
        expect(Math.max(o.width, o.height)).toBeLessThanOrEqual(2048);
        if (ko > 0) {
          const below = levelSize(w, h, ko - 1);
          expect(Math.max(below.width, below.height)).toBeGreaterThan(2048);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe('the order of blocks (8.7)', () => {
  it('nearest the view first, then by distance, ties by number', () => {
    // 3 x 2 blocks. A view in the bottom right corner.
    const view = { minX: 10000, minY: 7000, maxX: 10900, maxY: 7351 };
    // Its centre is (10450, 7175.5): block 5 holds it; block 4 is 2258 px to the left, block 2
    // 3079.5 px above, block 1 both (3818.6), block 3 6354 to the left, block 0 both (7061).
    expect(orderBlocks(10900, 7351, [0, 1, 2, 3, 4, 5], view)).toEqual([5, 4, 2, 1, 3, 0]);
    // The remaining blocks only.
    expect(orderBlocks(10900, 7351, [0, 3], view)).toEqual([3, 0]);
  });

  it('with no view the centre of the sheet stands in', () => {
    // The centre (5450, 3675) lies in block 1; block 4 is next (421 px below).
    expect(orderBlocks(10900, 7351, [0, 1, 2, 3, 4, 5], null).slice(0, 2)).toEqual([1, 4]);
  });

  it('gives back exactly the blocks it was given', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20000 }), fc.integer({ min: 1, max: 20000 }), fc.double({ min: -5000, max: 25000, noNaN: true }), fc.double({ min: -5000, max: 25000, noNaN: true }), (w, h, x, y) => {
        const all = Array.from({ length: blockGrid(w, h).count }, (_, i) => i);
        const ordered = orderBlocks(w, h, all, { minX: x, minY: y, maxX: x + 100, maxY: y + 100 });
        expect(ordered.slice().sort((a, b) => a - b)).toEqual(all);
      }),
      { numRuns: 100 },
    );
  });
});

describe('the part of the overview a block covers (for the ink check, 8.11 Q5)', () => {
  it('at level 3 a full block is 512 x 512 and an edge block is rounded up', () => {
    expect(blockFootprintAtLevel(10900, 7351, 0, 3)).toEqual({ x: 0, y: 0, width: 512, height: 512 });
    expect(blockFootprintAtLevel(10900, 7351, 5, 3)).toEqual({ x: 1024, y: 512, width: 339, height: 407 });
    expect(levelSize(10900, 7351, 3)).toEqual({ width: 1363, height: 919 });
  });

  it('the footprints of all blocks cover the overview level exactly', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 30000 }), fc.integer({ min: 1, max: 30000 }), (w, h) => {
        const ko = overviewLevel(w, h);
        const size = levelSize(w, h, ko);
        let area = 0;
        for (let b = 0; b < blockGrid(w, h).count; b++) {
          const f = blockFootprintAtLevel(w, h, b, ko);
          expect(f.x + f.width).toBeLessThanOrEqual(size.width);
          expect(f.y + f.height).toBeLessThanOrEqual(size.height);
          area += f.width * f.height;
        }
        expect(area).toBe(size.width * size.height);
      }),
      { numRuns: 100 },
    );
  });
});
