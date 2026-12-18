import { defineConfig } from '@playwright/test';
import path from 'node:path';
import { tmpDir } from './scripts/paths.mjs';

/**
 * One set of spec files (tests/e2e/*.spec.ts), two projects:
 *
 *   browser    the built page from a small static server on a free port, in the
 *              preinstalled Chromium, on the in-memory browser backend;
 *   electron   the built program through Playwright's Electron support, with its storage
 *              in a fresh temporary folder per test. One test at a time (see below).
 *
 * Run through `npm run e2e`, `npm run e2e:browser` or `npm run e2e:electron`
 * (scripts/run-e2e.mjs supplies a display on Linux). docs/dev-notes.md has the details.
 *
 * A third project, "gate", is the Stage 1a gate (docs/PLAN.md, "Gate before 1b"): the spike
 * checks the architecture names, repeated inside the pinned Electron. Its spec files are in
 * tests/gate/, it needs its own build of the program, and only `npm run gate`
 * (scripts/run-gate.mjs) runs it: scripts/run-e2e.mjs leaves it out unless it is named.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: path.join(tmpDir, 'test-results'),
  // Each test has its own storage and its own port, so tests may run side by side. Two
  // workers in all: the build machine has four CPUs and other builds share it. The projects
  // that start the program take one of them at most (below).
  workers: 2,
  fullyParallel: false,
  // No retries: a flaky launch has to show up as a failure, not be retried away.
  retries: 0,
  forbidOnly: true,
  // Generous: other builds run on the same machine.
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['json', { outputFile: path.join(tmpDir, 'results', 'e2e-report.json') }]],
  projects: [
    // Headless Chromium: no window on the display, so these may run beside anything.
    { name: 'browser', metadata: { backend: 'browser' } },
    // One program window on the display at a time. Every window of a run is on the one
    // display (one desktop on Windows, one virtual display on Linux), where the real pointer
    // rests in the middle. A window that opens or closes there sends the other windows under
    // it a real pointer event at that spot, which ends a hover begun by the test and would
    // land in the middle of a drag. Shown on 2026-12-18 (docs/dev-notes.md, "One program
    // window at a time"). So never raise this, and never start a second copy of the program
    // on the same display while a test is using the pointer.
    { name: 'electron', metadata: { backend: 'electron' }, workers: 1 },
    // Long timeout: one check rasterizes a 36 x 48 inch sheet several times without a GPU.
    { name: 'gate', testDir: 'tests/gate', metadata: { backend: 'electron' }, timeout: 900_000, workers: 1 },
  ],
});
