// Starts the built program:  npm start  (which builds first), or
//   node scripts/run-electron.mjs [arguments for the program]
//
// NODE_OPTIONS is removed from the environment: Electron refuses most of its flags and
// quits. On Linux as root (the build container) Chromium needs --no-sandbox; there is no
// display there either, so use `xvfb-run -a npm start`.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { built, repoRoot } from './paths.mjs';

if (!existsSync(built.main) || !existsSync(built.rendererIndex)) {
  console.error(`The program is not built (${built.main} or ${built.rendererIndex} is missing). Run: npm run build`);
  process.exit(1);
}

const require = createRequire(import.meta.url);
/** The path of the Electron binary (the `electron` package exports it as a string). */
const electronPath = /** @type {string} */ (/** @type {unknown} */ (require('electron')));

const env = { ...process.env };
delete env.NODE_OPTIONS;
delete env.ELECTRON_RUN_AS_NODE;

const args = [built.main, ...process.argv.slice(2)];
if (process.platform === 'linux' && process.getuid?.() === 0) args.splice(1, 0, '--no-sandbox');

const child = spawn(electronPath, args, { cwd: repoRoot, env, stdio: 'inherit' });
child.on('exit', (code, signal) => {
  if (signal !== null) console.error(`Electron ended on signal ${signal}`);
  process.exit(code ?? 1);
});
