// Runs the end-to-end tests (Playwright):
//   node scripts/run-e2e.mjs [--project=browser|electron] [any other Playwright argument]
//
// Without --project it runs the two end-to-end projects, browser and electron. The third
// project of playwright.config.ts, "gate", is the Stage 1a gate: it needs its own build and
// is run by `npm run gate` (scripts/run-gate.mjs), never by default.
//
// The program must be built first (the npm scripts e2e, e2e:browser and e2e:electron do
// that). On Linux without a display the run is wrapped in `xvfb-run -a`, which Electron
// needs; PTK_XVFB_SCREEN sets the size of that display (default 1600x1000x24). Nothing here
// uses a fixed port.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { built, repoRoot } from './paths.mjs';

if (!existsSync(built.main) || !existsSync(built.preload) || !existsSync(built.rendererIndex)) {
  console.error('The program is not built. Run: npm run build');
  process.exit(1);
}

const require = createRequire(import.meta.url);
const playwrightCli = require.resolve('@playwright/test/cli');

const given = process.argv.slice(2);
const namesProject = given.some((arg) => arg === '--project' || arg.startsWith('--project='));
const projects = namesProject ? [] : ['--project=browser', '--project=electron'];

let command = process.execPath;
let args = [playwrightCli, 'test', ...projects, ...given];
const needsDisplay = process.platform === 'linux' && (process.env.DISPLAY === undefined || process.env.DISPLAY === '');
if (needsDisplay) {
  const screen = /^\d+x\d+x\d+$/.test(process.env.PTK_XVFB_SCREEN ?? '') ? process.env.PTK_XVFB_SCREEN : '1600x1000x24';
  args = ['-a', `--server-args=-screen 0 ${screen}`, command, ...args];
  command = 'xvfb-run';
}

const child = spawn(command, args, { cwd: repoRoot, env: process.env, stdio: 'inherit' });
child.on('error', (err) => {
  console.error(needsDisplay ? `xvfb-run could not be started (${err.message}). Install xvfb or set DISPLAY.` : err.message);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal !== null) console.error(`The test run ended on signal ${signal}`);
  process.exit(code ?? 1);
});
