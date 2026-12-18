// Type-checks every TypeScript project of the repository, one after the other, and fails if
// any of them fails. All of them are always run, so one command shows every error.
//
//   tsconfig.core.json   src/core alone, with neither DOM nor Node typings (the purity gate)
//   tsconfig.node.json   main process, preload, shared contract, scripts, tool configuration
//   tsconfig.web.json    everything that runs in the page (DOM, no Node typings)
//   tsconfig.test.json   unit tests (Vitest)
//   tsconfig.e2e.json    end-to-end tests (Playwright)
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { repoRoot } from './paths.mjs';

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const projects = ['tsconfig.core.json', 'tsconfig.node.json', 'tsconfig.web.json', 'tsconfig.test.json', 'tsconfig.e2e.json'];
let failed = 0;
for (const project of projects) {
  const t0 = performance.now();
  const result = spawnSync(process.execPath, [tsc, '--noEmit', '-p', project], { cwd: repoRoot, stdio: 'inherit' });
  const ok = result.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${project} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
}
process.exit(failed === 0 ? 0 : 1);
