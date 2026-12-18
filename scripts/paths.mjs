// Where build output, packages and temporary files go. One definition for every script and
// tool configuration, so two checkouts (or two runs in one checkout) never share a folder.
//
//   PTK_OUT_DIR       built app (main, preload, renderer)      default  dist
//   PTK_RELEASE_DIR   electron-builder output                  default  release
//   PTK_TMP_DIR       test results, scratch files              default  tmp
//   PTK_FIXTURES_DIR  the generated test drawings              default  fixtures/generated
//
// A relative value is taken from the root of this checkout. Every default is git-ignored.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The root of this checkout (the folder that holds package.json). */
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} name @param {string} fallback */
function dirFromEnv(name, fallback) {
  const value = process.env[name];
  return path.resolve(repoRoot, value !== undefined && value.trim() !== '' ? value : fallback);
}

export const outDir = dirFromEnv('PTK_OUT_DIR', 'dist');
export const releaseDir = dirFromEnv('PTK_RELEASE_DIR', 'release');
export const tmpDir = dirFromEnv('PTK_TMP_DIR', 'tmp');

/** The files a build produces. */
export const built = {
  main: path.join(outDir, 'main', 'main.cjs'),
  preload: path.join(outDir, 'preload', 'preload.cjs'),
  rendererDir: path.join(outDir, 'renderer'),
  rendererIndex: path.join(outDir, 'renderer', 'index.html'),
};

/** The synthetic test drawings and their truth files (tools/fixtures/generate.py writes them). */
export const fixturesDir = dirFromEnv('PTK_FIXTURES_DIR', path.join('fixtures', 'generated'));

/**
 * The Stage 1a gate (docs/PLAN.md, "Gate before 1b"; scripts/run-gate.mjs). It has its own
 * build of the program, so that the gate's pages never get into `dist/` or into a package:
 * the program as built, plus `renderer/gate/` and `renderer/pdfjs/`. A gate run sets
 * PTK_OUT_DIR to `outDir` and PTK_TMP_DIR to `dir` for its tests, so its results
 * (`<dir>/results/`) stay apart from those of the end-to-end tests.
 */
export const gate = {
  /** Everything the gate writes. */
  dir: path.join(tmpDir, 'gate'),
  /** The gate's build of the program. */
  outDir: path.join(tmpDir, 'gate', 'dist'),
};
