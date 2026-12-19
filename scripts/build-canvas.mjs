// Builds the program for the canvas tests (tests/canvas; `npm run test:canvas`):
//   node scripts/build-canvas.mjs
//
// The result, in <tmp>/canvas/dist, is the program exactly as `npm run build` makes it (the
// same main process, preload script and page, with the pdf.js files in renderer/pdfjs/)
// with one folder added to its page folder:
//
//   renderer/canvas/   the canvas tests' own page (tests/canvas/page, built by Vite): it
//                      runs the raster pipeline of src/raster on a small Platform of its own
//
// So that page is served by the program's real app:// handler under its real
// Content-Security-Policy, and nothing of the tests ever reaches dist/ or a package. The
// manifest renderer/pdfjs/assets.json is written again at the end, so that it also lists
// the raster worker bundle, the parse-worker script and the canary PDF of the test page.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { repoRoot, tmpDir } from './paths.mjs';
import { writePdfjsAssets } from './pdfjs-assets.mjs';
import { listedBuildFiles } from './vite-pdfjs-assets.mjs';

export const canvasDir = path.join(tmpDir, 'canvas');
export const canvasOutDir = path.join(canvasDir, 'dist');

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const require = createRequire(import.meta.url);
  const viteCli = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
  const env = { ...process.env, PTK_OUT_DIR: canvasOutDir };
  const rendererDir = path.join(canvasOutDir, 'renderer');

  /** @param {string} what @param {string[]} args */
  const run = (what, args) => {
    const result = spawnSync(process.execPath, args, { cwd: repoRoot, env, stdio: 'inherit' });
    if (result.status !== 0) {
      console.error(`The canvas-test build stopped: ${what} failed (exit code ${String(result.status)}).`);
      process.exit(1);
    }
  };

  const t0 = performance.now();
  run('bundling main and preload', [path.join(repoRoot, 'scripts', 'build-main.mjs')]);
  run('building the page', [viteCli, 'build']);
  run("building the canvas tests' page", [viteCli, 'build', '--config', path.join('tests', 'canvas', 'page', 'vite.config.ts')]);

  const listed = listedBuildFiles(rendererDir, ['assets', 'canvas/assets']);
  if (!listed.some((name) => /rasterWorker-/.test(name)) || !listed.some((name) => /parseWorker-/.test(name)) || !listed.some((name) => /canary-/.test(name))) {
    console.error(`The canvas-test build stopped: the raster worker, the parse worker or the canary is missing from the build (found: ${listed.join(', ') || 'nothing'}).`);
    process.exit(1);
  }
  const assets = await writePdfjsAssets({ rendererDir, extraFiles: listed });
  console.log(
    `canvas-test build in ${((performance.now() - t0) / 1000).toFixed(1)} s: ${canvasOutDir}\n` +
      `  pdf.js ${assets.pdfjsVersion}: ${String(assets.files)} files, ${(assets.bytes / 1048576).toFixed(1)} MB listed in ${path.relative(repoRoot, assets.manifestFile)}\n` +
      `  also listed: ${listed.join(', ')}`,
  );
}
