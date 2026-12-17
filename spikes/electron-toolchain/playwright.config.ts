import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'tmp/test-results',
  // One Electron at a time: start-up timings and benchmarks must not overlap.
  workers: 1,
  fullyParallel: false,
  // No retries: a flaky launch has to show up as a failure, not be retried away.
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['json', { outputFile: 'tmp/results/e2e-report.json' }]],
});
