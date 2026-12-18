/**
 * Gate check: tile registration [PR Q3] inside the pinned Electron (docs/PLAN.md "Gate
 * before 1b"; docs/ARCHITECTURE.md 8.1 and 8.12).
 *
 * The method is the raster spike's (spikes/pdf-raster/exp/q03c-blocks-marks.cjs and
 * q03b-scales-rotation.cjs), with the pdf.js set-up of ARCHITECTURE 8.10 and every PDF read
 * by byte ranges over ptk://:
 *
 *   1. the recommended pipeline on the spike's 12 fixtures: 4096 px blocks -> 512 px tiles
 *      -> WebP lossless -> decoded -> reassembled round every truth mark -> mark finder.
 *      Requirement (8.12): every mark found, worst error within 1 px;
 *   2. tiles rendered one by one against a whole-page render, pixel by pixel: identical at
 *      the image's native resolution and at half of it;
 *   3. /Rotate: the page with /Rotate 90 against the same page stored sideways, pixel by
 *      pixel; every page of the two orientation fixtures measured through tiles.
 *
 * The 1 px bound is the architecture's. It is never loosened here: a mark further off, or
 * not found, is a result.
 */
import { attach, expect, halfFor, loadTruth, measureWindows, record, test } from './support/gateFixtures';
import type { Gate, TruthPage } from './support/gateFixtures';

const SCALE_300 = 300 / 72;

/** What the raster spike measured on Chromium 158 for the same fixture (docs/spikes/pdf-raster.md section 3): worst px. */
const SPIKE_WORST: Record<string, number> = {
  'plan-arch-d-g4.pdf': 0.437,
  'plan-arch-d-jpeg.pdf': 0.403,
  'plan-jbig2.pdf': 0.423,
  'plan-jpx.pdf': 0.531,
  'plan-flate-rgb.pdf': 0.124,
  'vector-cad.pdf': 0.008,
  'plan-sideways.pdf': 0.401,
  'plan-rotate-flag.pdf': 0.401,
  'plan-half-size.pdf': 0.299,
  'plan-arch-e-g4.pdf': 0.486,
  'plan-arch-e-400dpi-jpeg.pdf': 0.607,
  'quick-letter-skew.pdf': 0.663,
};

function nativeDpi(tp: TruthPage): number {
  return tp.image !== null ? tp.image.dpi : (tp.verifyDpi ?? 300);
}
function expectedLevel(tp: TruthPage, scale: number): [number, number] {
  if (tp.displayedSizePt === undefined) throw new Error('the truth page has no displayed size');
  return [Math.round(tp.displayedSizePt[0] * scale), Math.round(tp.displayedSizePt[1] * scale)];
}
function truthPoints(tp: TruthPage, W: number, H: number): { name: string; x: number; y: number }[] {
  return tp.points.map((p) => ({ name: p.name, x: p.xFrac * W, y: p.yFrac * H }));
}
async function start(gate: Gate): Promise<void> {
  await gate.open('index.html');
  await gate.startWorker('w1');
}

test('Q3: blocks cut into tiles put every truth mark within 1 px on the 12 fixtures', async ({ app }) => {
  const gate = await attach(app);
  await start(gate);
  const rows: Record<string, { level: number[]; expected: number[]; tiles: number; ms: number; straddling: number; found: number; n: number; max: number; rms: number; bias: number[]; over1: number; missing: readonly string[]; warnings: string[] }> = {};
  for (const name of Object.keys(SPIKE_WORST)) {
    const tp = loadTruth(name).pages[0];
    if (tp === undefined) throw new Error(`no truth page for ${name}`);
    await gate.call('w1', 'open', { url: gate.source(name) });
    const clearR = (tp.markClearRadiusPx * 300) / nativeDpi(tp);
    const half = halfFor(clearR);
    const [W, H] = expectedLevel(tp, SCALE_300);
    const points = truthPoints(tp, W, H);
    const st = await gate.call('w1', 'tileBlocks', { scale: SCALE_300, block: 4096, type: 'image/webp', quality: 1 });
    const wf = await gate.call('w1', 'windowsFromTiles', { half, points: points.map((p) => [p.x, p.y] as const) });
    const m = measureWindows(points, wf.wins, clearR);
    const warnings = await gate.call('w1', 'warnings', undefined);
    rows[name] = { level: [st.W, st.H], expected: [W, H], tiles: st.tiles, ms: Math.round(st.totalMs), straddling: wf.straddle, found: m.found, n: m.n, max: m.max, rms: m.rms, bias: [m.meanDx, m.meanDy], over1: m.over1.length, missing: m.missing, warnings };
    await gate.call('w1', 'close', undefined);
  }
  const worst = Math.max(...Object.values(rows).map((r) => r.max));
  record(
    'raster-registration-blocks',
    [
      `worst mark error over the 12 fixtures: ${String(worst)} px (requirement: within 1 px; the spike on Chromium 158: 0.663 px)`,
      ...Object.entries(rows).map(
        ([name, r]) =>
          `${name}: level 0 ${String(r.level[0])}x${String(r.level[1])}, marks ${String(r.found)}/${String(r.n)}, worst ${String(r.max)} px (spike ${String(SPIKE_WORST[name])}), rms ${String(r.rms)}, bias ${String(r.bias[0])}, ${String(r.bias[1])}, ${String(r.tiles)} tiles in ${String(r.ms)} ms, warnings ${String(r.warnings.length)}`,
      ),
    ],
    rows,
  );
  for (const [name, r] of Object.entries(rows)) {
    expect(r.level, `${name}: level size`).toEqual(r.expected);
    expect(r.missing, `${name}: every mark found`).toEqual([]);
    expect(r.found, name).toBe(r.n);
    expect(r.max, `${name}: worst mark error, px`).toBeLessThanOrEqual(1.0);
    expect(r.warnings, `${name}: no warning`).toEqual([]);
  }
});

test('Q3: tiles rendered one by one equal a whole-page render at the native resolution and at half of it', async ({ app }) => {
  const gate = await attach(app);
  await start(gate);
  // [fixture, native DPI, render DPIs]. A subset of the spike's sweep: its 400, 450 and 600 DPI
  // rows need whole-page canvases of 140 to 180 megapixels and are left to the spike.
  const sweep: [string, number, number[]][] = [
    ['plan-arch-d-g4.pdf', 300, [150, 200, 300]],
    ['plan-arch-d-jpeg.pdf', 200, [100, 200, 300]],
    ['plan-jpx.pdf', 200, [200, 300]],
    ['vector-cad.pdf', 300, [300]],
  ];
  const rows: { name: string; dpi: number; ratio: number; level: string; tiles: number; pixels: number; diffPixels: number; maxDiff: number; wholeWorst: number; tilesWorst: number; found: string }[] = [];
  for (const [name, native, dpis] of sweep) {
    const tp = loadTruth(name).pages[0];
    if (tp === undefined) throw new Error(`no truth page for ${name}`);
    await gate.call('w1', 'open', { url: gate.source(name) });
    for (const dpi of dpis) {
      const scale = dpi / 72;
      const [W, H] = expectedLevel(tp, scale);
      const clearR = (tp.markClearRadiusPx * dpi) / native;
      const half = halfFor(clearR);
      const points = truthPoints(tp, W, H);
      const pts = points.map((p) => [p.x, p.y] as const);
      const whole = await gate.call('w1', 'whole', { scale, half, points: pts });
      const st = await gate.call('w1', 'tileEach', { scale });
      const wf = await gate.call('w1', 'windowsFromTiles', { half, points: pts });
      const cmp = await gate.call('w1', 'compare', undefined);
      const mW = measureWindows(points, whole.wins, clearR);
      const mT = measureWindows(points, wf.wins, clearR);
      rows.push({ name, dpi, ratio: Number((dpi / native).toFixed(3)), level: `${String(st.W)}x${String(st.H)}`, tiles: st.tiles, pixels: cmp.pixels, diffPixels: cmp.diffPixels, maxDiff: cmp.maxDiff, wholeWorst: mW.max, tilesWorst: mT.max, found: `${String(mT.found)}/${String(mT.n)}` });
    }
    await gate.call('w1', 'close', undefined);
  }
  record(
    'raster-registration-tiles-vs-whole',
    rows.map((r) => `${r.name} at ${String(r.dpi)} DPI (x${String(r.ratio)}): ${String(r.diffPixels)} of ${String(r.pixels)} pixels differ (largest difference ${String(r.maxDiff)}); marks through tiles ${r.found}, worst ${String(r.tilesWorst)} px (whole page ${String(r.wholeWorst)} px)`),
    rows,
  );
  for (const r of rows) {
    const label = `${r.name} at ${String(r.dpi)} DPI`;
    // The native-resolution rule (8.4) rests on this: no difference at ratio 1 or 1/2 for scans.
    if (r.name !== 'vector-cad.pdf' && (r.ratio === 1 || r.ratio === 0.5)) expect(r.diffPixels, `${label}: tiles identical to the whole page`).toBe(0);
    expect(r.found.split('/')[0], `${label}: every mark found`).toBe(r.found.split('/')[1]);
    expect(r.tilesWorst, `${label}: worst mark error through tiles, px`).toBeLessThanOrEqual(1.0);
  }
});

test('Q3: /Rotate pages match pre-rotated pages pixel for pixel, and every page of the orientation fixtures registers', async ({ app }) => {
  const gate = await attach(app);
  await start(gate);
  const flag = await gate.call('w1', 'flagVsSideways', { scale: SCALE_300, sideways: gate.source('plan-sideways.pdf'), flag: gate.source('plan-rotate-flag.pdf') });
  const rows: { file: string; page: number; label: string; rotate: number; truthRotate: number; level: number[]; expected: number[]; found: number; n: number; max: number; rms: number }[] = [];
  for (const name of ['mixed-orientation.pdf', 'set-12-sheets.pdf']) {
    for (const tp of loadTruth(name).pages) {
      const info = await gate.call('w1', 'open', { url: gate.source(name), pageNumber: tp.index + 1 });
      const clearR = (tp.markClearRadiusPx * 300) / nativeDpi(tp);
      const half = halfFor(clearR);
      const [W, H] = expectedLevel(tp, SCALE_300);
      const points = truthPoints(tp, W, H);
      const st = await gate.call('w1', 'tileEach', { scale: SCALE_300 });
      const wf = await gate.call('w1', 'windowsFromTiles', { half, points: points.map((p) => [p.x, p.y] as const) });
      const m = measureWindows(points, wf.wins, clearR);
      rows.push({ file: name, page: tp.index + 1, label: tp.pageLabel ?? '', rotate: info.rotate, truthRotate: tp.rotate ?? 0, level: [st.W, st.H], expected: [W, H], found: m.found, n: m.n, max: m.max, rms: m.rms });
    }
  }
  const warnings = await gate.call('w1', 'warnings', undefined);
  await gate.call('w1', 'close', undefined);
  const worst = Math.max(...rows.map((r) => r.max));
  record(
    'raster-registration-rotation',
    [
      `plan-rotate-flag.pdf (/Rotate ${String(flag.pages[1]?.rotate)}) against plan-sideways.pdf at 300 DPI: ${String(flag.diffPixels)} of ${String(flag.pixels)} pixels differ (${String(flag.darkPixels)} dark), same size ${String(flag.sameSize)}`,
      `mixed-orientation.pdf (6 pages) and set-12-sheets.pdf (12 pages) through 300 DPI tiles: marks found on ${String(rows.filter((r) => r.found === r.n).length)} of ${String(rows.length)} pages, worst ${String(worst)} px (spike on Chromium 158: 0.707 px)`,
      ...rows.map((r) => `${r.file} page ${String(r.page)} ${r.label}: /Rotate ${String(r.rotate)}, level 0 ${String(r.level[0])}x${String(r.level[1])}, marks ${String(r.found)}/${String(r.n)}, worst ${String(r.max)} px`),
    ],
    { flag, rows, warnings },
  );
  expect(flag.sameSize).toBe(true);
  expect(flag.pages.map((p) => p.rotate)).toEqual([0, 90]);
  expect(flag.pixels).toBe(7200 * 10800);
  expect(flag.darkPixels).toBeGreaterThan(100_000);
  expect(flag.diffPixels).toBe(0);
  for (const r of rows) {
    const label = `${r.file} page ${String(r.page)}`;
    expect(r.rotate, `${label}: /Rotate as the truth file says`).toBe(r.truthRotate);
    expect(r.level, `${label}: level size`).toEqual(r.expected);
    expect(r.found, `${label}: every mark found`).toBe(r.n);
    expect(r.max, `${label}: worst mark error, px`).toBeLessThanOrEqual(1.0);
  }
  expect(warnings).toEqual([]);
});
