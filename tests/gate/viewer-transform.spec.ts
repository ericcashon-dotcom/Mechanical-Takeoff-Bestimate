/**
 * Gate check: the transform checks [CV B7] inside the pinned Electron (docs/PLAN.md "Gate
 * before 1b"; docs/ARCHITECTURE.md 9.1: "Transform precision: screen -> sheet -> screen
 * worst 4e-11 CSS px over 800,000 cases, zoom 2 %-1,600 %, all rotations, using core/view.ts
 * itself; tiles and geometry stay registered under rotation").
 *
 *   1. Precision: a port of spikes/canvas-viewer/bench/b7-precision.cjs (same seeds, same
 *      cases), run INSIDE the page, in the pinned Chromium's own JavaScript engine (the
 *      spike ran it in Node). Both implementations: `src/core/view.ts`, bundled into the
 *      gate page unchanged, and the viewer's own formulas.
 *   2. Registration under rotation: spikes/canvas-viewer/bench/b7c-rotation.cjs and
 *      tools/analyse_rotation.py (ported below). The same view at rotation 90, 180 and 270
 *      is turned back and compared with rotation 0, in a square 800 px window, at 100 %,
 *      37.5 % and 400 %, tiles and 5,000 polylines. The best alignment must be no shift.
 *
 * Not repeated: the spike's side measurement of where a software canvas puts a 1 px line
 * (bench/b7b-f32.cjs); it stays a "Chromium 158 only" figure.
 */
import { decodePng } from './support/png';
import type { Picture } from './support/png';
import { attach, expect, record, test } from './support/gateFixtures';

/** A bound far below anything a person or a measurement could notice: a billionth of a CSS pixel. */
const PRECISION_BOUND_CSS_PX = 1e-9;
/** The spike's worst figures (docs/spikes/canvas-viewer.md section 9), for comparison in the record. */
const SPIKE = { screenRoundTripCssPx: 3.97e-11, sheetRoundTripAsCssPx: 6.0e-11, zoomFixedPointCssPx: 6.6e-11, backAndForthCssPx: 2.7e-10 };

test('B7: the view transform is exact to a billionth of a pixel inside the pinned Chromium', async ({ app }) => {
  const gate = await attach(app);
  await gate.resize(1600, 900);
  await gate.open('viewer.html', `src=${encodeURIComponent(gate.source('quick-letter.pdf'))}&n=10`);
  const result = await gate.page.evaluate(() => window.gateViewer?.precision());
  if (result === undefined) throw new Error('no result');
  const worst = (impl: string, key: keyof typeof SPIKE): number => Math.max(...Object.values(result[impl] ?? {}).map((row) => row[key]));
  const summary: string[] = [];
  for (const impl of ['core', 'spike']) {
    const cases = Object.values(result[impl] ?? {}).reduce((n, row) => n + row.cases, 0);
    summary.push(
      `${impl === 'core' ? 'src/core/view.ts' : "the viewer's own formulas"}, ${String(cases)} cases over 4 rotations: screen->sheet->screen ${worst(impl, 'screenRoundTripCssPx').toExponential(3)} CSS px (spike ${String(SPIKE.screenRoundTripCssPx)}), ` +
        `sheet->screen->sheet ${worst(impl, 'sheetRoundTripAsCssPx').toExponential(3)} CSS px (spike ${String(SPIKE.sheetRoundTripAsCssPx)}), zoom about the cursor ${worst(impl, 'zoomFixedPointCssPx').toExponential(3)} CSS px (spike ${String(SPIKE.zoomFixedPointCssPx)}), ` +
        `100,000 zoom/pan steps and back ${worst(impl, 'backAndForthCssPx').toExponential(3)} CSS px (spike ${String(SPIKE.backAndForthCssPx)})`,
    );
  }
  record('viewer-transform-precision', summary, result);
  for (const impl of ['core', 'spike']) {
    expect(Object.keys(result[impl] ?? {}).sort()).toEqual(['0', '180', '270', '90']);
    for (const [rotation, row] of Object.entries(result[impl] ?? {})) {
      const label = `${impl}, rotation ${rotation}`;
      expect(row.cases, label).toBe(200000);
      expect(row.screenRoundTripCssPx, `${label}: screen -> sheet -> screen, CSS px`).toBeLessThan(PRECISION_BOUND_CSS_PX);
      expect(row.sheetRoundTripAsCssPx, `${label}: sheet -> screen -> sheet, as CSS px`).toBeLessThan(PRECISION_BOUND_CSS_PX);
      expect(row.zoomFixedPointCssPx, `${label}: zoom about the cursor, CSS px`).toBeLessThan(PRECISION_BOUND_CSS_PX);
      expect(row.backAndForthCssPx, `${label}: 100,000 steps and back, CSS px`).toBeLessThan(PRECISION_BOUND_CSS_PX);
    }
  }
});

/** numpy.rot90(a, k): k quarter turns counter-clockwise, for a square picture. */
function rot90(p: Picture, k: number): Picture {
  let { rgb } = p;
  const n = p.width;
  for (let t = 0; t < k; t++) {
    const out = new Uint8Array(rgb.length);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let c = 0; c < 3; c++) out[3 * (i * n + j) + c] = rgb[3 * (j * n + (n - 1 - i)) + c] ?? 0;
    rgb = out;
  }
  return { width: n, height: n, rgb };
}

test('B7: tiles and geometry stay registered under rotation', async ({ app }) => {
  const gate = await attach(app);
  await gate.resize(800, 800);
  await gate.open('viewer.html', `src=${encodeURIComponent(gate.source('plan-arch-e-g4.pdf'))}&n=5000&labels=off&lw=1`);
  const { page } = gate;
  const rows: { zoom: number; rotation: number; shareOver40AtNoShift: number; meanDiffAtNoShift: number; bestShift: [number, number]; shareOver40AtBest: number }[] = [];
  for (const zoom of [1, 0.375, 4]) {
    let reference: Picture | null = null;
    for (const rotation of [0, 90, 180, 270] as const) {
      await page.evaluate(
        async ([z, rot]) => {
          const V = window.V;
          if (V === undefined) throw new Error('no viewer');
          V.setViewNow({ zoom: z, rotation: rot, cx: 7000.5, cy: 5000.5 });
          await V.idle();
          await V.drive('redraw', 3);
          await V.idle();
        },
        [zoom, rotation] as const,
      );
      const shot = decodePng(await page.screenshot());
      expect([shot.width, shot.height]).toEqual([800, 800]);
      // View rotation R clockwise on screen: undone by R/90 counter-clockwise quarter turns.
      const back = rot90(shot, rotation / 90);
      if (rotation === 0) {
        reference = back;
        continue;
      }
      if (reference === null) throw new Error('no reference');
      const ref = reference;
      const n = 800;
      const diffAt = (ox: number, oy: number): { over40: number; mean: number } => {
        // numpy.roll(b, oy, 0) then (ox, 1): rolled[y][x] = b[y - oy][x - ox]; the 4 px border is left out.
        let over = 0;
        let sum = 0;
        let count = 0;
        for (let y = 4; y < n - 4; y++) {
          for (let x = 4; x < n - 4; x++) {
            const a = 3 * (((y - oy + n) % n) * n + ((x - ox + n) % n));
            const b = 3 * (y * n + x);
            const d = Math.max(Math.abs((back.rgb[a] ?? 0) - (ref.rgb[b] ?? 0)), Math.abs((back.rgb[a + 1] ?? 0) - (ref.rgb[b + 1] ?? 0)), Math.abs((back.rgb[a + 2] ?? 0) - (ref.rgb[b + 2] ?? 0)));
            if (d > 40) over++;
            sum += d;
            count++;
          }
        }
        return { over40: over / count, mean: sum / count };
      };
      const none = diffAt(0, 0);
      let best: { share: number; ox: number; oy: number } | null = null;
      for (const oy of [-1, 0, 1]) {
        for (const ox of [-1, 0, 1]) {
          const d = diffAt(ox, oy);
          if (best === null || d.over40 < best.share) best = { share: d.over40, ox, oy };
        }
      }
      if (best === null) throw new Error('unreachable');
      rows.push({ zoom, rotation, shareOver40AtNoShift: Number(none.over40.toFixed(5)), meanDiffAtNoShift: Number(none.mean.toFixed(3)), bestShift: [best.ox, best.oy], shareOver40AtBest: Number(best.share.toFixed(5)) });
    }
  }
  record(
    'viewer-transform-rotation',
    [
      `best alignment is no shift in ${String(rows.filter((r) => r.bestShift[0] === 0 && r.bestShift[1] === 0).length)} of ${String(rows.length)} cases; pixels differing by more than 40 levels: ${String(Math.min(...rows.map((r) => r.shareOver40AtNoShift)) * 100)} % to ${(Math.max(...rows.map((r) => r.shareOver40AtNoShift)) * 100).toFixed(3)} % (spike on Chromium 158: 0 to 0.8 %)`,
      ...rows.map((r) => `zoom ${String(r.zoom)}, rotation ${String(r.rotation)}: best shift ${JSON.stringify(r.bestShift)}, pixels over 40 levels with no shift ${(r.shareOver40AtNoShift * 100).toFixed(3)} %`),
    ],
    rows,
  );
  expect(rows.length).toBe(9);
  for (const r of rows) expect(r.bestShift, `zoom ${String(r.zoom)}, rotation ${String(r.rotation)}: best alignment`).toEqual([0, 0]);
});
