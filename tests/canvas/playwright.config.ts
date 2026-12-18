import { defineConfig } from '@playwright/test';
import path from 'node:path';
import { tmpDir } from '../../scripts/paths.mjs';

/**
 * The canvas tests (docs/ARCHITECTURE.md 8.12, the bare-slice part): the raster pipeline of
 * src/raster, run inside the pinned Electron under the program's real Content-Security-
 * Policy, on the tests' own page (tests/canvas/page) with a small Platform of its own.
 *
 * Run through `npm run test:canvas` (scripts/run-canvas.mjs), which builds the tests' copy
 * of the program first and sets PTK_OUT_DIR and PTK_TMP_DIR. The harness is the end-to-end
 * tests' (tests/e2e/support/fixtures.ts); the project names its backend in `metadata`.
 */
export default defineConfig({
  testDir: '.',
  outputDir: path.join(tmpDir, 'test-results'),
  // One program window and one rasterizer at a time (docs/dev-notes.md, "One program window
  // at a time"); one test times the UI thread.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: true,
  // Long: a test rasterizes several 36 x 48 inch sheets without a GPU, beside other builds.
  timeout: 1_200_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['json', { outputFile: path.join(tmpDir, 'results', 'e2e-report.json') }]],
  projects: [{ name: 'canvas', metadata: { backend: 'electron' } }],
});
