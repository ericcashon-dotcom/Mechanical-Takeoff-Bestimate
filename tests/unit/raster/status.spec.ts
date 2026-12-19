/**
 * The status logic (docs/ARCHITECTURE.md 8.5, 8.8, 9.14): the three checks that run
 * whenever tiles are rendered, which statuses hide the takeoff, and which tiles of a set
 * may be trusted.
 */
import { describe, expect, it } from 'vitest';
import { pyramidInfo } from '../../../src/core/index';
import type { TileManifest } from '../../../src/platform/types';
import type { RasterStatus } from '../../../src/raster/api';
import { hidesTakeoff as hidesTakeoffFromApi } from '../../../src/raster/api';
import { IMPORT_MESSAGES, noteMessage, statusMessage, tooLargeMessage } from '../../../src/raster/messages';
import { makeManifest, pdfRecipe } from '../../../src/raster/recipe';
import { allBlocksDone, checkContent, checkPageBox, checkSize, darkPixelCount, hidesTakeoff, inkCentroid, mismatchStatus, remainingBlocks, tileState } from '../../../src/raster/status';
import type { GreyImage } from '../../../src/raster/status';

// ---- pictures ------------------------------------------------------------------------------

/**
 * A thumbnail-sized picture of a drawing: white paper with soft-edged black bars, given in
 * continuous coordinates and sampled per pixel by coverage, so that it can be moved by a
 * fraction of a pixel the way a renderer would move it.
 */
function drawing(width: number, height: number, dx = 0, dy = 0): GreyImage {
  const bars = [
    { x: 20.3, y: 15.2, w: 60.5, h: 3.4 },
    { x: 20.3, y: 15.2, w: 3.4, h: 70.1 },
    { x: 90.7, y: 40.6, w: 50.2, h: 2.2 },
    { x: 120.1, y: 60.9, w: 2.6, h: 40.3 },
    { x: 30.2, y: 100.4, w: 110.8, h: 1.7 },
  ];
  const data = new Uint8Array(width * height);
  const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let ink = 0;
      for (const b of bars) ink += overlap(x, x + 1, b.x + dx, b.x + dx + b.w) * overlap(y, y + 1, b.y + dy, b.y + dy + b.h);
      data[y * width + x] = Math.round(255 * (1 - Math.min(1, ink)));
    }
  }
  return { width, height, data };
}

function turned180(image: GreyImage): GreyImage {
  return { width: image.width, height: image.height, data: Uint8Array.from(image.data).reverse() };
}

function mirrored(image: GreyImage): GreyImage {
  const data = new Uint8Array(image.width * image.height);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) data[y * image.width + x] = image.data[y * image.width + (image.width - 1 - x)] ?? 255;
  return { width: image.width, height: image.height, data };
}

function blank(width: number, height: number, grey = 255): GreyImage {
  return { width, height, data: new Uint8Array(width * height).fill(grey) };
}

const W = 171;
const H = 115;

describe('step 2: size', () => {
  it('passes only when both sides are the recorded ones', () => {
    expect(checkSize({ width: 10900, height: 7351 }, { width: 10900, height: 7351 })).toEqual({ kind: 'ok' });
    expect(checkSize({ width: 10900, height: 7351 }, { width: 10901, height: 7351 })).toEqual({ kind: 'size-mismatch', recorded: { width: 10900, height: 7351 }, actual: { width: 10901, height: 7351 } });
    expect(checkSize({ width: 10900, height: 7351 }, { width: 10900, height: 7350 }).kind).toBe('size-mismatch');
  });
});

describe('step 3: page box', () => {
  const recorded = { view: [0, 0, 2616, 1764.24] as [number, number, number, number], rotate: 0 as const, userUnit: 1 };

  it('passes on exact equality', () => {
    expect(checkPageBox(recorded, { view: [0, 0, 2616, 1764.24], rotate: 0, userUnit: 1 })).toEqual({ kind: 'ok' });
  });

  it('a box moved without changing its size, a rotation, a unit: each is a mismatch that says what differs', () => {
    const moved = checkPageBox(recorded, { view: [10, 10, 2626, 1774.24], rotate: 0, userUnit: 1 });
    expect(moved).toMatchObject({ kind: 'content-mismatch', what: 'page-box' });
    expect(moved.kind === 'content-mismatch' ? moved.detail : '').toContain('[10, 10, 2626, 1774.24]');
    expect(checkPageBox(recorded, { view: [0, 0, 2616, 1764.24], rotate: 180, userUnit: 1 })).toMatchObject({ kind: 'content-mismatch', what: 'page-box' });
    expect(checkPageBox(recorded, { view: [0, 0, 2616, 1764.24], rotate: 0, userUnit: 2 })).toMatchObject({ kind: 'content-mismatch', what: 'page-box' });
    expect(checkPageBox(recorded, { view: [0, 0, 2616, 1764.2400000001], rotate: 0, userUnit: 1 }).kind).toBe('content-mismatch');
    expect(checkPageBox(recorded, { view: [0, 0, 2616], rotate: 0, userUnit: 1 }).kind).toBe('content-mismatch');
  });
});

describe('step 4: content against the stored thumbnail', () => {
  const stored = drawing(W, H);

  it('the same picture passes', () => {
    expect(checkContent(stored, drawing(W, H))).toEqual({ kind: 'ok' });
  });

  it('a picture that differs a little in tone but not in place passes (another renderer version)', () => {
    const lighter: GreyImage = { width: W, height: H, data: Uint8Array.from(stored.data, (g) => Math.min(255, g + 6)) };
    expect(checkContent(stored, lighter)).toEqual({ kind: 'ok' });
  });

  it('a 180 degree turn fails', () => {
    const got = checkContent(stored, turned180(stored));
    expect(got).toMatchObject({ kind: 'content-mismatch', what: 'content' });
  });

  it('a mirror image fails', () => {
    expect(checkContent(stored, mirrored(stored))).toMatchObject({ kind: 'content-mismatch', what: 'content' });
  });

  it('the centroid is that of the pixels darker than 200, each weighted by how much darker', () => {
    // Weights 200, 0 (white), 0 (grey 200 is not darker than 200), 1, 100.
    const row: GreyImage = { width: 5, height: 1, data: Uint8Array.from([0, 255, 200, 199, 100]) };
    const c = inkCentroid(row);
    expect(c?.weight).toBe(301);
    expect(c?.x).toBeCloseTo((200 * 0.5 + 1 * 3.5 + 100 * 4.5) / 301, 12);
    expect(c?.y).toBe(0.5);
    const column: GreyImage = { width: 1, height: 4, data: Uint8Array.from([255, 0, 255, 100]) };
    expect(inkCentroid(column)?.y).toBeCloseTo((200 * 1.5 + 100 * 3.5) / 300, 12);
  });

  /** One black pixel's worth of ink, split between a pixel and its neighbour: the centroid moves by `share`. */
  function split(share: number, axis: 'x' | 'y'): GreyImage {
    const image = blank(W, H);
    const at = (x: number, y: number, weight: number): void => {
      image.data[y * W + x] = 200 - weight;
    };
    at(80, 60, 200 * (1 - share));
    if (share > 0) at(axis === 'x' ? 81 : 80, axis === 'x' ? 60 : 61, 200 * share);
    return image;
  }

  it('ink that moves by exactly a quarter of a thumbnail pixel passes, by a hundredth more fails, in either axis', () => {
    // The tolerance is 0.25 thumbnail px (chosen in 8.5); "more than" is the rule.
    const one = split(0, 'x');
    for (const axis of ['x', 'y'] as const) {
      const quarter = inkCentroid(split(0.25, axis));
      expect((quarter?.[axis] ?? 0) - (axis === 'x' ? 80.5 : 60.5)).toBe(0.25);
      expect(checkContent(one, split(0.25, axis))).toEqual({ kind: 'ok' });
      expect(checkContent(split(0.25, axis), one)).toEqual({ kind: 'ok' });
      expect(checkContent(one, split(0.26, axis))).toMatchObject({ kind: 'content-mismatch', what: 'content' });
      expect(checkContent(split(0.26, axis), one)).toMatchObject({ kind: 'content-mismatch', what: 'content' });
    }
  });

  it('a drawing moved by one thumbnail pixel fails, in either axis and either direction', () => {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const got = checkContent(stored, drawing(W, H, dx, dy));
      expect(got).toMatchObject({ kind: 'content-mismatch', what: 'content' });
      expect(got.kind === 'content-mismatch' ? got.detail : '').toMatch(/^the ink of the drawing moved by /);
    }
  });

  it('a mean grey difference above 8 of 255 fails even when the ink has not moved', () => {
    // The whole picture darker by 9 (the ink clipped at black): the centroid stays, the tone does not.
    const darker: GreyImage = { width: W, height: H, data: Uint8Array.from(blank(W, H, 255).data, () => 246) };
    expect(checkContent(blank(W, H), darker)).toMatchObject({ kind: 'content-mismatch', what: 'content' });
    const within: GreyImage = blank(W, H, 247);
    expect(checkContent(blank(W, H), within)).toEqual({ kind: 'ok' });
  });

  it('a blank page skips the centroid test, and passes against a blank page', () => {
    expect(inkCentroid(blank(W, H))).toBeNull();
    expect(checkContent(blank(W, H), blank(W, H))).toEqual({ kind: 'ok' });
  });

  it('ink where there was none, or none where there was ink, fails', () => {
    expect(checkContent(blank(W, H), stored)).toMatchObject({ kind: 'content-mismatch', what: 'content' });
    expect(checkContent(stored, blank(W, H))).toMatchObject({ kind: 'content-mismatch', what: 'content' });
  });

  it('a thumbnail of another size fails', () => {
    expect(checkContent(stored, drawing(W + 1, H))).toMatchObject({ kind: 'content-mismatch', what: 'content' });
  });

  it('dark means darker than 200', () => {
    expect(darkPixelCount(Uint8Array.from([0, 199, 200, 255]))).toBe(2);
  });
});

describe('statuses', () => {
  const all: RasterStatus[] = [
    { kind: 'ready' },
    { kind: 'rendering', blocksDone: 1, blocksTotal: 6 },
    { kind: 'size-mismatch', recorded: { width: 10900, height: 7351 }, actual: { width: 10901, height: 7351 } },
    { kind: 'content-mismatch', what: 'page-box', detail: 'x' },
    { kind: 'content-mismatch', what: 'content', detail: 'x' },
    { kind: 'source-changed', what: 'sha256', recordedBytes: 1, actualBytes: 1 },
    { kind: 'source-missing', file: 'Ab3xK9mQ2pLw.pdf' },
    { kind: 'source-unreadable', file: 'Ab3xK9mQ2pLw.pdf', reason: 'Access is denied' },
    { kind: 'program-damaged' },
    { kind: 'failed', message: 'This drawing could not be drawn at full sharpness.' },
  ];

  it('exactly the three "the drawing changed" statuses hide the takeoff (9.14)', () => {
    expect(all.filter(hidesTakeoff).map((s) => s.kind)).toEqual(['size-mismatch', 'content-mismatch', 'content-mismatch', 'source-changed']);
    expect(hidesTakeoffFromApi).toBe(hidesTakeoff);
  });

  it('a check result becomes its status', () => {
    expect(mismatchStatus({ kind: 'ok' })).toBeNull();
    expect(mismatchStatus(checkSize({ width: 2, height: 2 }, { width: 3, height: 2 }))).toEqual({ kind: 'size-mismatch', recorded: { width: 2, height: 2 }, actual: { width: 3, height: 2 } });
    expect(mismatchStatus({ kind: 'content-mismatch', what: 'content', detail: 'd' })).toEqual({ kind: 'content-mismatch', what: 'content', detail: 'd' });
  });

  it('each status that needs words has them, in plain sentences without a path', () => {
    expect(statusMessage({ kind: 'ready' })).toBeNull();
    expect(statusMessage({ kind: 'rendering', blocksDone: 0, blocksTotal: 1 })).toBeNull();
    expect(statusMessage(all[2]!)).toBe(
      'This drawing now comes out at 10901 x 7351 pixels; the takeoff on it was drawn at 10900 x 7351. To keep lines from landing in the wrong place, the takeoff on this sheet is hidden and cannot be changed. Nothing has been lost.',
    );
    for (const status of all.slice(2)) {
      const text = statusMessage(status);
      expect(text).not.toBeNull();
      expect(text).not.toMatch(/[\\/]/);
      expect(text?.endsWith('.')).toBe(true);
    }
    expect(statusMessage({ kind: 'program-damaged' })).toBe('Pipe Takeoff is damaged and cannot show scanned drawings. Please reinstall it.');
  });

  it('the import messages are those of 8.9, with the bare slice\'s wording for other file types', () => {
    expect(IMPORT_MESSAGES.unsupported).toBe('This version can only add PDF files.');
    expect(IMPORT_MESSAGES.damaged).toBe('This file is damaged or is not a PDF, so it could not be added.');
    expect(tooLargeMessage(60000, 48000.4)).toBe('This drawing is too large to add (60000 x 48000 pixels). Save it at a lower resolution or as a PDF and add that.');
    expect(noteMessage({ kind: 'blank-page' })).toBe('Blank page?');
    expect(noteMessage({ kind: 'lowered-resolution', dpi: 212 })).toContain('shown at 212 DPI');
    expect(noteMessage({ kind: 'reduced-sharpness' })).toBe('This scan is very large; it is shown at reduced sharpness. Measurements are not affected.');
    expect(noteMessage({ kind: 'decode-warning', warning: 'w' })).toBe('Part of this drawing could not be decoded and is shown blank. Pipes in that part may be missing from the drawing as shown.');
  });
});

describe('which tiles of a set may be used (8.8)', () => {
  // 10900 x 7351: 3 x 2 blocks, levels 0 to 5, overview levels 3 to 5.
  const info = pyramidInfo(10900, 7351);
  const recipe = pdfRecipe({ chromium: 156, file: 'Ab3xK9mQ2pLw.pdf', byteLength: 1, pageIndex: 0, widthPx: 10900, heightPx: 7351, pxPerPoint: 10900 / 2616 });
  const manifest = (blocksDone: number[], provisionalLevels: number[], complete = false): TileManifest => makeManifest({ recipe, format: 'jpeg-0.9', complete, blocksDone, provisionalLevels, notes: [], createdAt: '2026-12-18T10:00:00.000Z', now: '2026-12-18T10:00:00.000Z' });

  it('without a manifest nothing exists', () => {
    expect(tileState(null, info, { level: 5, col: 0, row: 0 })).toBe('missing');
    expect(remainingBlocks(null, 10900, 7351)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('after the overview: its levels are provisional, everything below is missing', () => {
    const m = manifest([], [3, 4, 5]);
    expect(tileState(m, info, { level: 5, col: 0, row: 0 })).toBe('provisional');
    expect(tileState(m, info, { level: 4, col: 1, row: 0 })).toBe('provisional');
    expect(tileState(m, info, { level: 3, col: 2, row: 1 })).toBe('provisional');
    expect(tileState(m, info, { level: 2, col: 0, row: 0 })).toBe('missing');
    expect(tileState(m, info, { level: 0, col: 0, row: 0 })).toBe('missing');
  });

  it('a finished block makes its tiles of levels 0 to 3 final, and no other', () => {
    const m = manifest([4], [3, 4, 5]);
    expect(tileState(m, info, { level: 0, col: 8, row: 8 })).toBe('final');
    expect(tileState(m, info, { level: 0, col: 15, row: 14 })).toBe('final');
    expect(tileState(m, info, { level: 1, col: 4, row: 4 })).toBe('final');
    expect(tileState(m, info, { level: 3, col: 1, row: 1 })).toBe('final');
    expect(tileState(m, info, { level: 0, col: 7, row: 8 })).toBe('missing');
    expect(tileState(m, info, { level: 3, col: 0, row: 1 })).toBe('provisional');
    expect(tileState(m, info, { level: 4, col: 0, row: 0 })).toBe('provisional');
    expect(remainingBlocks(m, 10900, 7351)).toEqual([0, 1, 2, 3, 5]);
    expect(allBlocksDone(m)).toBe(false);
  });

  it('levels 4 and up stay provisional until they are written from the finished blocks', () => {
    const blocksOnly = manifest([0, 1, 2, 3, 4, 5], [3, 4, 5]);
    expect(allBlocksDone(blocksOnly)).toBe(true);
    expect(tileState(blocksOnly, info, { level: 3, col: 0, row: 0 })).toBe('final');
    expect(tileState(blocksOnly, info, { level: 4, col: 0, row: 0 })).toBe('provisional');
    expect(tileState(blocksOnly, info, { level: 5, col: 0, row: 0 })).toBe('provisional');
    const done = manifest([0, 1, 2, 3, 4, 5], [], true);
    for (const lv of info.levels) expect(tileState(done, info, { level: lv.level, col: lv.cols - 1, row: lv.rows - 1 })).toBe('final');
  });

  it('a set that was finished but never marked complete (a same-size mismatch) still hands out every tile', () => {
    const m = manifest([0, 1, 2, 3, 4, 5], [], false);
    expect(tileState(m, info, { level: 5, col: 0, row: 0 })).toBe('final');
    expect(tileState(m, info, { level: 0, col: 0, row: 0 })).toBe('final');
  });

  it('a tile outside the pyramid is missing, whatever the manifest says', () => {
    const done = manifest([0, 1, 2, 3, 4, 5], [], true);
    expect(tileState(done, info, { level: 0, col: 22, row: 0 })).toBe('missing');
    expect(tileState(done, info, { level: 0, col: 0, row: 15 })).toBe('missing');
    expect(tileState(done, info, { level: 6, col: 0, row: 0 })).toBe('missing');
    expect(tileState(done, info, { level: 0, col: -1, row: 0 })).toBe('missing');
    expect(tileState(done, info, { level: 0, col: 0.5, row: 0 })).toBe('missing');
  });
});
