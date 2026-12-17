// Bundles the main process and the preload script with esbuild.
//   node scripts/build-main.mjs            one-off production build
//   node scripts/build-main.mjs --watch    rebuild on change (development)
//
// Both outputs are single CommonJS files:
//  - a sandboxed preload script MUST be CommonJS and cannot require local files;
//  - CommonJS for the main process keeps __dirname and avoids ESM start-up ordering rules.
// 'electron' is provided by the runtime and is never bundled.
import { build, context } from 'esbuild';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const common = {
  absWorkingDir: root,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  // Electron 45.8.1 embeds Node 24.24.0.
  target: 'node24',
  external: ['electron'],
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'info',
};

/** @type {import('esbuild').BuildOptions[]} */
const targets = [
  { ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main/main.cjs' },
  { ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload/preload.cjs' },
];

if (watch) {
  for (const options of targets) (await context(options)).watch();
} else {
  await Promise.all([rm(path.join(root, 'dist/main'), { recursive: true, force: true }), rm(path.join(root, 'dist/preload'), { recursive: true, force: true })]);
  const t0 = performance.now();
  await Promise.all(targets.map((options) => build(options)));
  console.log(`main + preload bundled in ${(performance.now() - t0).toFixed(0)} ms`);
}
