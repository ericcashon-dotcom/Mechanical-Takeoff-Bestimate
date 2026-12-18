// The Stage 1a gate (docs/PLAN.md, "Gate before 1b: the pinned Electron"):
//   npm run gate                      builds the gate's copy of the program, then runs every gate check
//   node scripts/run-gate.mjs --no-build [Playwright arguments]     runs against the last gate build
//
// The checks are the Playwright project "gate" (tests/gate/*.spec.ts). They run inside the
// pinned Electron, started from the gate's own build (scripts/build-gate.mjs), with the
// generated test drawings of tools/fixtures. Measured values are written to
// <tmp>/gate/results/, one JSON file per check, and the summary is printed at the end.
//
// The virtual display is larger than the one the end-to-end tests use: the device-pixel
// checks start the program with a real scale factor of up to 2, and a 1600 x 900 window is
// then 3200 x 1800 device pixels.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fixturesDir, gate, repoRoot } from './paths.mjs';

const args = process.argv.slice(2);
const noBuild = args.includes('--no-build');
const passThrough = args.filter((a) => a !== '--no-build');

if (!existsSync(path.join(fixturesDir, 'manifest.json'))) {
  console.error(`fixture missing: ${fixturesDir} has no manifest.json. Run: npm run fixtures`);
  process.exit(1);
}

if (!noBuild) {
  const build = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'build-gate.mjs')], { cwd: repoRoot, env: process.env, stdio: 'inherit' });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const resultsDir = path.join(gate.dir, 'results');
// A full run starts from an empty results folder; a partial run (-g, a file name) keeps the others.
if (passThrough.every((a) => a.startsWith('--workers'))) rmSync(resultsDir, { recursive: true, force: true });
mkdirSync(resultsDir, { recursive: true });

const env = {
  ...process.env,
  PTK_OUT_DIR: gate.outDir,
  PTK_TMP_DIR: gate.dir,
  PTK_XVFB_SCREEN: '3840x2160x24',
};
// One check at a time: one of them times the UI thread and others send pointer input, and a
// second Electron window on the same display, or a second rasterizer on the same CPUs,
// would disturb both.
const workers = passThrough.some((a) => a === '--workers' || a.startsWith('--workers=') || a === '-j') ? [] : ['--workers=1'];
const run = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'run-e2e.mjs'), '--project=gate', ...workers, ...passThrough], { cwd: repoRoot, env, stdio: 'inherit' });

// The measured values, as the checks wrote them.
const files = existsSync(resultsDir) ? readdirSync(resultsDir).filter((name) => name.endsWith('.json') && name !== 'e2e-report.json').sort() : [];
if (files.length > 0) {
  console.log('\n--- gate: what was measured (also in ' + path.relative(repoRoot, resultsDir) + '/) ---');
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
console.log(run.status === 0 ? '\ngate: every check that ran passed' : `\ngate: FAILED (exit code ${String(run.status)})`);
process.exit(run.status ?? 1);
