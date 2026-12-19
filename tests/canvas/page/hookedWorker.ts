/**
 * The program's raster worker with ONE thing added, for the ink-check test of
 * docs/ARCHITECTURE.md 8.12 ("a test hook blanks one block after rendering"): after pdf.js
 * has drawn a block and before the worker checks it, the block's picture is wiped.
 *
 *   #blank         every block is painted white        (8.11 Q5: no ink where the overview has ink)
 *   #transparent   every block is replaced by a canvas that was never drawn on
 *                                                      (8.11 Q2: what a canvas above the limit gives)
 *
 * Everything else is the program's own worker, imported unchanged.
 */
import '../../../src/raster/worker/capture';
// (The capture above has to be evaluated before pdf.js: keep it the first import.)
import { setAfterBlockRender } from '../../../src/raster/worker/pipeline';
import '../../../src/raster/worker/rasterWorker';

const mode = self.location.hash;

setAfterBlockRender((_blockIndex, canvas) => {
  // pdf.js draws a block through an opaque context, so the block itself can never read back
  // transparent while its canvas is sound; a canvas nothing was ever drawn on does, as a
  // canvas above Chromium's size limit does [PR Q5].
  if (mode === '#transparent') return new OffscreenCanvas(canvas.width, canvas.height);
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('no 2D context');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return undefined;
});
