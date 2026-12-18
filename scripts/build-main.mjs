// Bundles the main process and the preload script with esbuild.
//   node scripts/build-main.mjs
//
// Both outputs are single CommonJS files:
//  - a sandboxed preload script MUST be CommonJS and cannot require local files;
//  - CommonJS for the main process keeps __dirname and avoids ESM start-up ordering rules.
// 'electron' is provided by the runtime and is never bundled. Everything else the two files
// need (src/shared, src/core, immer) is bundled in, which is why every npm package of this
// project is a devDependency.
import { build } from 'esbuild';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { built, repoRoot } from './paths.mjs';

const pkg = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));

/** @type {import('esbuild').BuildOptions} */
const common = {
  absWorkingDir: repoRoot,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  // Electron 45.8.1 embeds Node 24.
  target: 'node24',
  external: ['electron'],
  // The version is compiled in, so it does not depend on how the app is started.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'info',
};

await Promise.all([
  rm(path.dirname(built.main), { recursive: true, force: true }),
  rm(path.dirname(built.preload), { recursive: true, force: true }),
]);
const t0 = performance.now();
await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts'], outfile: built.main }),
  build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: built.preload }),
]);
console.log(`main + preload bundled in ${(performance.now() - t0).toFixed(0)} ms`);
