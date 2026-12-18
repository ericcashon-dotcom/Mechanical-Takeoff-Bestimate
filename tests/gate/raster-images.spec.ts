/**
 * Gate check: the image decode checks [PR Q10] inside the pinned Electron (docs/PLAN.md
 * "Gate before 1b"; docs/ARCHITECTURE.md 8.1, "PNG, JPEG and G4 TIFF (also multi-page)
 * decode and tile with every truth mark found").
 *
 * The raster spike's experiment (spikes/pdf-raster/exp/q10-images.cjs), inside the raster
 * worker, each file read over ptk://: PNG and JPEG through `createImageBitmap`, TIFF through
 * utif2 4.1.0, which here is BUNDLED INTO THE WORKER AS A MODULE (the spike fetched its text
 * and evaluated it, which the program's policy forbids; ARCHITECTURE 8.10 marked the
 * bundling UNVERIFIED). Every page is cut into 512 px WebP-lossless tiles.
 *
 * The truth marks are measured twice: in the decoded picture, as the spike did, and in the
 * decoded TILES, which is what the program will show. Requirement (8.12): every mark found,
 * worst error within 1 px.
 *
 * Not repeated here: reading the resolution from the file's header bytes (the spike's
 * web/image-dpi.mjs). It is byte arithmetic, not a browser decode.
 */
import path from 'node:path';
import { attach, expect, halfFor, loadTruth, measureWindows, record, test } from './support/gateFixtures';

const FILES = ['plan.png', 'plan-no-dpi.png', 'plan.jpg', 'quick-letter.jpg', 'plan-g4.tif', 'set-3-pages.tif', 'quick-letter-g4.tif'];
/** The spike's worst mark error per page on Chromium 158 (docs/spikes/pdf-raster.md section 10). */
const SPIKE: Record<string, number[]> = { 'plan.png': [0.401], 'plan-no-dpi.png': [0.006], 'plan.jpg': [0.07], 'quick-letter.jpg': [0.065], 'plan-g4.tif': [0.454], 'set-3-pages.tif': [0.331, 0.791, 0.44], 'quick-letter-g4.tif': [0.354] };

test('Q10: PNG, JPEG and G4 TIFF decode and tile with every truth mark within 1 px', async ({ app }) => {
  const gate = await attach(app);
  await gate.open('index.html');
  await gate.startWorker('w1');
  const rows: { file: string; page: number; size: string; expectedSize: string; compression: number | null; decodeMs: number; tiles: number; tileMs: number; found: number; n: number; max: number; tilesFound: number; tilesMax: number; spike: number | undefined }[] = [];
  for (const file of FILES) {
    const truth = loadTruth(file);
    const points = truth.pages.map((tp) => {
      if (tp.image === null) throw new Error(`${file}: the truth page has no image`);
      const { widthPx, heightPx } = tp.image;
      return tp.points.map((p) => ({ name: p.name, x: p.xPx ?? p.xFrac * widthPx, y: p.yPx ?? p.yFrac * heightPx }));
    });
    const half = truth.pages.map((tp) => halfFor(tp.markClearRadiusPx));
    const ext = path.extname(file).slice(1) as 'png' | 'jpg' | 'tif';
    const r = await gate.call('w1', 'image', { url: gate.source(file), kind: ext, points: points.map((list) => list.map((p) => [p.x, p.y] as const)), half });
    expect(r.pages.length, `${file}: pages decoded`).toBe(truth.pages.length);
    r.pages.forEach((page, i) => {
      const tp = truth.pages[i];
      const pts = points[i];
      if (tp?.image == null || pts === undefined) throw new Error('truth page missing');
      const m = measureWindows(pts, page.wins, tp.markClearRadiusPx);
      const mt = measureWindows(pts, page.tileWins, tp.markClearRadiusPx);
      rows.push({ file, page: i + 1, size: `${String(page.w)}x${String(page.h)}`, expectedSize: `${String(tp.image.widthPx)}x${String(tp.image.heightPx)}`, compression: page.compression, decodeMs: Math.round(page.decodeMs), tiles: page.tiles, tileMs: Math.round(page.tileMs), found: m.found, n: m.n, max: m.max, tilesFound: mt.found, tilesMax: mt.max, spike: SPIKE[file]?.[i] });
    });
  }
  const warnings = await gate.call('w1', 'warnings', undefined);
  const facts = await gate.call('w1', 'facts', undefined);
  record(
    'raster-images',
    [
      `worst mark error over ${String(rows.length)} pages of ${String(FILES.length)} files: ${String(Math.max(...rows.map((r) => Math.max(r.max, r.tilesMax))))} px (requirement: within 1 px; the spike on Chromium 158: 0.791 px)`,
      ...rows.map(
        (r) =>
          `${r.file} page ${String(r.page)}: ${r.size}${r.compression !== null ? ` (TIFF compression ${String(r.compression)}, utif2 bundled as a module)` : ''}, decode ${String(r.decodeMs)} ms, marks in the decoded picture ${String(r.found)}/${String(r.n)} worst ${String(r.max)} px (spike ${String(r.spike)}), ` +
          `through ${String(r.tiles)} WebP-lossless tiles ${String(r.tilesFound)}/${String(r.n)} worst ${String(r.tilesMax)} px`,
      ),
      `policy violations in the worker: ${String(facts.violations.length)}; warnings: ${String(warnings.length)}`,
    ],
    { rows, warnings, violations: facts.violations },
  );
  for (const r of rows) {
    const label = `${r.file} page ${String(r.page)}`;
    expect(r.size, `${label}: decoded size`).toBe(r.expectedSize);
    expect(r.found, `${label}: every mark found in the decoded picture`).toBe(r.n);
    expect(r.tilesFound, `${label}: every mark found through the tiles`).toBe(r.n);
    expect(r.max, `${label}: worst mark error in the decoded picture, px`).toBeLessThanOrEqual(1.0);
    expect(r.tilesMax, `${label}: worst mark error through the tiles, px`).toBeLessThanOrEqual(1.0);
  }
  expect(facts.violations).toEqual([]);
});
