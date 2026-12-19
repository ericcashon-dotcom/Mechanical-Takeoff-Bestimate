/**
 * The one helper every canvas of the raster code is made through (docs/ARCHITECTURE.md
 * 8.11 Q2): a canvas above Chromium's limit draws nothing and reports nothing, so none is
 * ever asked for that is larger than a block.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blockRect } from '../../../src/raster/blocks';
import { BLOCK_SIZE, CANVAS_SILENT_LIMIT_PIXELS, MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE, MAX_LEVEL0_PIXELS, OVERVIEW_MAX_SIDE, TILE_SIZE } from '../../../src/raster/constants';
import { canvasSizeProblem, makeCanvas } from '../../../src/raster/worker/canvas';
import { RasterWorkerError } from '../../../src/raster/worker/protocol';

afterEach(() => vi.unstubAllGlobals());

describe('the canvas helper (8.11 Q2)', () => {
  it('allows a block, a tile, the overview and nothing above a block', () => {
    expect(canvasSizeProblem(BLOCK_SIZE, BLOCK_SIZE)).toBeNull();
    expect(canvasSizeProblem(TILE_SIZE, TILE_SIZE)).toBeNull();
    expect(canvasSizeProblem(OVERVIEW_MAX_SIDE, OVERVIEW_MAX_SIDE)).toBeNull();
    expect(canvasSizeProblem(1, 1)).toBeNull();
    expect(canvasSizeProblem(BLOCK_SIZE + 1, BLOCK_SIZE)).toMatch(/larger than the program can draw/);
    expect(canvasSizeProblem(BLOCK_SIZE, BLOCK_SIZE + 1)).toMatch(/larger than the program can draw/);
  });

  it('refuses a side above 32,767 even when the area is small', () => {
    expect(canvasSizeProblem(MAX_CANVAS_SIDE, 1)).toBeNull();
    expect(canvasSizeProblem(MAX_CANVAS_SIDE + 1, 1)).toMatch(/larger/);
    expect(canvasSizeProblem(1, MAX_CANVAS_SIDE + 1)).toMatch(/larger/);
  });

  it('refuses a canvas of no size, or of a size that is not whole pixels', () => {
    for (const [w, h] of [
      [0, 10],
      [10, 0],
      [-1, 10],
      [1.5, 10],
      [Number.NaN, 10],
      [10, Number.POSITIVE_INFINITY],
    ] as const) {
      expect(canvasSizeProblem(w, h), `${String(w)} x ${String(h)}`).toMatch(/no size/);
    }
  });

  it('stays far below the size at which a canvas goes quietly transparent', () => {
    expect(MAX_CANVAS_PIXELS).toBe(4096 * 4096);
    expect(MAX_CANVAS_PIXELS).toBeLessThan(CANVAS_SILENT_LIMIT_PIXELS / 8);
  });

  it('the whole-sheet level-3 picture of the largest sheet fits (8.7 step 5)', () => {
    // 200,000,000 px at level 0 is at most 200e6 / 64 px at level 3, whatever the shape.
    expect(Math.ceil(MAX_LEVEL0_PIXELS / 64)).toBeLessThan(MAX_CANVAS_PIXELS);
    // A 48 x 36 in sheet at 300 DPI: 1800 x 1350 at level 3.
    expect(canvasSizeProblem(Math.ceil(14400 / 8), Math.ceil(10800 / 8))).toBeNull();
    // Only a strip longer than 8 x 32,767 = 262,136 level-0 px (72 ft of paper at 300 DPI) has a
    // level-3 picture with a side above the limit; it is refused loudly, never drawn blank.
    expect(canvasSizeProblem(Math.ceil(262_136 / 8), 96)).toBeNull();
    expect(canvasSizeProblem(Math.ceil(262_137 / 8), 96)).toMatch(/larger/);
    // Every block of a sheet is at most 4096 x 4096.
    for (const index of [0, 1, 2, 3, 4, 5]) {
      const r = blockRect(10900, 7351, index);
      expect(canvasSizeProblem(r.width, r.height)).toBeNull();
    }
  });

  it('makes the canvas, or throws before one is made', () => {
    const made: [number, number][] = [];
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        constructor(
          readonly width: number,
          readonly height: number,
        ) {
          made.push([width, height]);
        }
      },
    );
    expect(makeCanvas(4096, 4096)).toMatchObject({ width: 4096, height: 4096 });
    expect(() => makeCanvas(4097, 4096)).toThrow(RasterWorkerError);
    expect(() => makeCanvas(16384, 16385)).toThrow(/larger than the program can draw/);
    expect(() => makeCanvas(0, 5)).toThrow(/no size/);
    expect(made).toEqual([[4096, 4096]]);
  });
});
