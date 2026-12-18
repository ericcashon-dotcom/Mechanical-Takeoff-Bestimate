// Builds the program for the Stage 1a gate (docs/PLAN.md, "Gate before 1b"):
//   node scripts/build-gate.mjs
//
// The result, in <tmp>/gate/dist (scripts/paths.mjs, `gate.outDir`), is the program exactly
// as `npm run build` makes it (the same main process, preload script and page, from the
// same sources) with two folders added to its page folder:
//
//   renderer/gate/     the gate's own pages and workers (tests/gate/page, built by Vite)
//   renderer/pdfjs/    the pdf.js files the program ships, with their manifest
//                      (scripts/pdfjs-assets.mjs; docs/ARCHITECTURE.md section 8.10)
//
// So the gate's pages are served by the program's real app:// handler under its real
// Content-Security-Policy, and nothing of the gate ever reaches dist/ or a package.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { gate, repoRoot } from './paths.mjs';
import { writePdfjsAssets } from './pdfjs-assets.mjs';

const require = createRequire(import.meta.url);
const viteCli = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
const env = { ...process.env, PTK_OUT_DIR: gate.outDir };
const rendererDir = path.join(gate.outDir, 'renderer');

/** @param {string} what @param {string[]} args */
function run(what, args) {
  const result = spawnSync(process.execPath, args, { cwd: repoRoot, env, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`The gate build stopped: ${what} failed (exit code ${String(result.status)}).`);
    process.exit(1);
  }
}

const t0 = performance.now();
run('bundling main and preload', [path.join(repoRoot, 'scripts', 'build-main.mjs')]);
run('building the page', [viteCli, 'build']);
run("building the gate's pages", [viteCli, 'build', '--config', path.join('tests', 'gate', 'page', 'vite.config.ts')]);

// The worker bundles Vite made for the gate are listed in the manifest next to the pdf.js
// files, as the raster worker bundle and the parse-worker script will be in the product.
const workerBundles = readdirSync(path.join(rendererDir, 'gate', 'assets'))
  .filter((name) => /Worker-[^.]+\.js$/.test(name))
  .map((name) => `gate/assets/${name}`)
  .sort();
const assets = await writePdfjsAssets({ rendererDir, extraFiles: workerBundles });
console.log(
  `gate build in ${((performance.now() - t0) / 1000).toFixed(1)} s: ${gate.outDir}\n` +
    `  pdf.js ${assets.pdfjsVersion}: ${String(assets.files)} files, ${(assets.bytes / 1048576).toFixed(1)} MB listed in ${path.relative(repoRoot, assets.manifestFile)}\n` +
    `  worker bundles: ${workerBundles.join(', ')}`,
);
