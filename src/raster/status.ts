/**
 * The status logic of the raster pipeline: the reproducibility check of
 * docs/ARCHITECTURE.md 8.5 (steps 2 to 4; step 1, the source identity, is later in Phase 1)
 * and which tiles of a set may be trusted (8.8). Pure: no canvas, no worker.
 */
import type { PdfPageRecord, PyramidInfo, Size, TileCoord } from '../core/index';
import type { TileManifest } from '../platform/types';
import type { RasterStatus } from './api';
import { blockGrid, blockOfTile } from './blocks';
import { BLOCK_TOP_LEVEL, CONTENT_CENTROID_TOLERANCE_PX, CONTENT_MEAN_DIFF_TOLERANCE, DARK_BELOW } from './constants';

/** The statuses on which the engine hides the takeoff by itself (9.14). */
export function hidesTakeoff(status: RasterStatus): boolean {
  return status.kind === 'size-mismatch' || status.kind === 'content-mismatch' || status.kind === 'source-changed';
}

/** What the reproducibility check found. */
export type CheckResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'size-mismatch'; readonly recorded: Size; readonly actual: Size }
  | { readonly kind: 'content-mismatch'; readonly what: 'page-box' | 'content'; readonly detail: string };

/** Step 2: the size that came out against the recorded one. */
export function checkSize(recorded: Size, actual: Size): CheckResult {
  if (recorded.width === actual.width && recorded.height === actual.height) return { kind: 'ok' };
  return { kind: 'size-mismatch', recorded: { width: recorded.width, height: recorded.height }, actual: { width: actual.width, height: actual.height } };
}

/** Step 3: `page.view`, `page.rotate` and `page.userUnit` against the record, by exact equality. */
export function checkPageBox(recorded: PdfPageRecord, actual: { readonly view: readonly number[]; readonly rotate: number; readonly userUnit: number }): CheckResult {
  const differences: string[] = [];
  const sameView = actual.view.length === 4 && recorded.view.every((v, i) => v === actual.view[i]);
  if (!sameView) differences.push(`the page box is [${actual.view.join(', ')}], recorded [${recorded.view.join(', ')}]`);
  if (recorded.rotate !== actual.rotate) differences.push(`the page's rotation is ${String(actual.rotate)}, recorded ${String(recorded.rotate)}`);
  if (recorded.userUnit !== actual.userUnit) differences.push(`the page's unit is ${String(actual.userUnit)}, recorded ${String(recorded.userUnit)}`);
  return differences.length === 0 ? { kind: 'ok' } : { kind: 'content-mismatch', what: 'page-box', detail: differences.join('; ') };
}

/** A grey picture: one byte per pixel, row by row, 0 = black. */
export interface GreyImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}

/** The ink of a picture: pixels darker than 200, each weighted by how much darker. */
export function inkCentroid(image: GreyImage): { readonly x: number; readonly y: number; readonly weight: number } | null {
  let weight = 0;
  let sx = 0;
  let sy = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const g = image.data[y * image.width + x] ?? 255;
      if (g < DARK_BELOW) {
        const w = DARK_BELOW - g;
        weight += w;
        sx += w * (x + 0.5);
        sy += w * (y + 0.5);
      }
    }
  }
  return weight === 0 ? null : { x: sx / weight, y: sy / weight, weight };
}

export function darkPixelCount(data: Uint8Array | Uint8ClampedArray): number {
  let n = 0;
  for (const g of data) if (g < DARK_BELOW) n++;
  return n;
}

/**
 * Step 4: the thumbnail-level picture rendered now against the stored thumbnail, the
 * reference. Fails when the ink centroid moved more than a quarter of a thumbnail pixel in
 * either axis, or the mean absolute grey difference is above 8 of 255. A page without ink
 * on both sides skips the centroid test.
 */
export function checkContent(stored: GreyImage, rendered: GreyImage): CheckResult {
  if (stored.width !== rendered.width || stored.height !== rendered.height) {
    return { kind: 'content-mismatch', what: 'content', detail: `the stored thumbnail is ${String(stored.width)} x ${String(stored.height)} pixels, the drawing now gives ${String(rendered.width)} x ${String(rendered.height)}` };
  }
  const n = stored.width * stored.height;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs((stored.data[i] ?? 255) - (rendered.data[i] ?? 255));
  const meanDiff = n === 0 ? 0 : sum / n;
  const a = inkCentroid(stored);
  const b = inkCentroid(rendered);
  if ((a === null) !== (b === null)) {
    return { kind: 'content-mismatch', what: 'content', detail: a === null ? 'the stored thumbnail is blank and the drawing now has ink' : 'the stored thumbnail has ink and the drawing now comes out blank' };
  }
  if (a !== null && b !== null) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (Math.abs(dx) > CONTENT_CENTROID_TOLERANCE_PX || Math.abs(dy) > CONTENT_CENTROID_TOLERANCE_PX) {
      return { kind: 'content-mismatch', what: 'content', detail: `the ink of the drawing moved by ${dx.toFixed(2)}, ${dy.toFixed(2)} thumbnail pixels` };
    }
  }
  if (meanDiff > CONTENT_MEAN_DIFF_TOLERANCE) {
    return { kind: 'content-mismatch', what: 'content', detail: `the drawing differs from its stored thumbnail by ${meanDiff.toFixed(1)} of 255 on average` };
  }
  return { kind: 'ok' };
}

/** The status a check result gives a sheet; null when the check passed. */
export function mismatchStatus(check: CheckResult): RasterStatus | null {
  if (check.kind === 'size-mismatch') return { kind: 'size-mismatch', recorded: check.recorded, actual: check.actual };
  if (check.kind === 'content-mismatch') return { kind: 'content-mismatch', what: check.what, detail: check.detail };
  return null;
}

/**
 * Whether a tile of a set may be used (8.8): a tile file is trusted only if the manifest
 * lists its block (levels 0 to 3) or its level as finished (levels 4 and up, written once
 * every block is done); otherwise it may be one of the provisional overview tiles.
 */
export function tileState(manifest: TileManifest | null, info: PyramidInfo, coord: TileCoord): 'final' | 'provisional' | 'missing' {
  if (manifest === null) return 'missing';
  const lv = info.levels[coord.level];
  if (lv === undefined || !Number.isInteger(coord.col) || !Number.isInteger(coord.row) || coord.col < 0 || coord.row < 0 || coord.col >= lv.cols || coord.row >= lv.rows) return 'missing';
  const provisional = manifest.provisionalLevels.includes(coord.level) ? 'provisional' : 'missing';
  if (manifest.complete) return 'final';
  if (coord.level <= BLOCK_TOP_LEVEL) {
    const block = blockOfTile(manifest.recipe.widthPx, manifest.recipe.heightPx, coord);
    return block !== null && manifest.blocksDone.includes(block) ? 'final' : provisional;
  }
  // Levels 4 and up: final once every block is done AND the upper levels were written, which
  // is when the provisional list is emptied (the overview always reaches the top level, so
  // the list is not empty before that).
  if (provisional === 'provisional') return 'provisional';
  return manifest.provisionalLevels.length === 0 && allBlocksDone(manifest) ? 'final' : 'missing';
}

export function allBlocksDone(manifest: TileManifest): boolean {
  const total = blockGrid(manifest.recipe.widthPx, manifest.recipe.heightPx).count;
  if (manifest.blocksDone.length < total) return false;
  const done = new Set(manifest.blocksDone);
  for (let i = 0; i < total; i++) if (!done.has(i)) return false;
  return true;
}

/** The blocks of a sheet that the manifest does not list as done. */
export function remainingBlocks(manifest: TileManifest | null, widthPx: number, heightPx: number): number[] {
  const total = blockGrid(widthPx, heightPx).count;
  const done = new Set(manifest?.blocksDone ?? []);
  const out: number[] = [];
  for (let i = 0; i < total; i++) if (!done.has(i)) out.push(i);
  return out;
}
