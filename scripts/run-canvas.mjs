// The canvas tests (docs/ARCHITECTURE.md 8.12, the bare-slice part):
//   npm run test:canvas               builds the tests' copy of the program, then runs every canvas test
//   node scripts/run-canvas.mjs --no-build [Playwright arguments]     runs against the last build
//
// The tests are the Playwright project "canvas" (tests/canvas/*.spec.ts, configured by
// tests/canvas/playwright.config.ts). They run inside the pinned Electron, started from the
// tests' own build (scripts/build-canvas.mjs), with the generated test drawings of
// tools/fixtures (PTK_FIXTURES_DIR, default fixtures/generated). Measured values are
// written to <tmp>/canvas/results/, one JSON file per check, and printed at the end.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { canvasDir, canvasOutDir } from './build-canvas.mjs';
import { fixturesDir, repoRoot } from './paths.mjs';

const args = process.argv.slice(2);
const noBuild = args.includes('--no-build');
const passThrough = args.filter((a) => a !== '--no-build');

if (!existsSync(path.join(fixturesDir, 'manifest.json'))) {
  console.error(`fixture missing: ${fixturesDir} has no manifest.json. Run: npm run fixtures (or set PTK_FIXTURES_DIR)`);
  process.exit(1);
}

if (!noBuild) {
  const build = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'build-canvas.mjs')], { cwd: repoRoot, env: process.env, stdio: 'inherit' });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const resultsDir = path.join(canvasDir, 'results');
// A full run starts from an empty results folder; a partial run (-g, a file name) keeps the others.
if (passThrough.length === 0) rmSync(resultsDir, { recursive: true, force: true });
mkdirSync(resultsDir, { recursive: true });

const env = { ...process.env, PTK_OUT_DIR: canvasOutDir, PTK_TMP_DIR: canvasDir };
// One test at a time: one of them times the UI thread, and a second rasterizer on the same
// CPUs would disturb it (the project sets workers: 1 as well).
const run = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'run-e2e.mjs'), `--config=${path.join('tests', 'canvas', 'playwright.config.ts')}`, '--project=canvas', ...passThrough], { cwd: repoRoot, env, stdio: 'inherit' });

const files = existsSync(resultsDir) ? readdirSync(resultsDir).filter((name) => name.endsWith('.json') && name !== 'e2e-report.json').sort() : [];
if (files.length > 0) {
  console.log('\n--- canvas tests: what was measured (also in ' + path.relative(repoRoot, resultsDir) + '/) ---');
  for (const name of files) {
    try {
      /** @type {{ summary?: string[] }} */
      const data = JSON.parse(readFileSync(path.join(resultsDir, name), 'utf8'));
      for (const line of data.summary ?? []) console.log(`${name.replace(/\.json$/, '')}: ${line}`);
    } catch {
      console.log(`${name}: (unreadable)`);
    }
  }
}
console.log(run.status === 0 ? '\ntest:canvas: every test that ran passed' : `\ntest:canvas: FAILED (exit code ${String(run.status)})`);
process.exit(run.status ?? 1);
