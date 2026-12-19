/**
 * The one place where the raster code makes a canvas (docs/ARCHITECTURE.md 8.11 Q2). A
 * canvas above 268,435,456 px draws nothing and reports nothing [PR Q5], so no canvas of
 * the raster code is ever larger than a block (4096 x 4096) or has a side above 32,767:
 * blocks, the overview, the whole sheet's level-3 picture and tiles all fit. (The canvases
 * pdf.js makes for itself come from its CanvasFactory, pdf.ts.)
 */
import { MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE } from '../constants';
import { RasterWorkerError } from './protocol';

/** Why a canvas of this size must not be made; null when it may. */
export function canvasSizeProblem(width: number, height: number): string | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return 'A picture of no size was asked for';
  if (width * height > MAX_CANVAS_PIXELS || width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE) return 'A picture larger than the program can draw was asked for';
  return null;
}

export function makeCanvas(width: number, height: number): OffscreenCanvas {
  const problem = canvasSizeProblem(width, height);
  if (problem !== null) throw new RasterWorkerError('failed', problem, `canvas ${String(width)} x ${String(height)}`);
  return new OffscreenCanvas(width, height);
}
