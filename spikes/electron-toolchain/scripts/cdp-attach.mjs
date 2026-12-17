// Drives a PACKAGED build without Playwright's Electron launcher: starts the executable
// with --remote-debugging-port and attaches to its page over the Chrome DevTools protocol.
//
//   xvfb-run -a node scripts/cdp-attach.mjs <packaged executable> [port]
//
// Why this exists: Playwright's _electron.launch() needs the Electron fuse
// "enableNodeCliInspectArguments" to be on (it attaches to the main process with --inspect).
// This route works with that fuse OFF, at the price of having no access to the main
// process (so no dialog stubbing from the test).
// Prints one JSON line: { ok, readyMs, url, summary, count, screenshotBytes } or { ok:false, error }.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [exe, portArg] = process.argv.slice(2);
if (!exe) {
  console.error('usage: node scripts/cdp-attach.mjs <packaged executable> [port]');
  process.exit(2);
}
const port = Number(portArg ?? 9334);
fs.mkdirSync(path.join(here, 'tmp', 'e2e'), { recursive: true });
const userData = fs.mkdtempSync(path.join(here, 'tmp', 'e2e', 'userdata-cdp-'));
const env = { ...process.env };
delete env.NODE_OPTIONS;

const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${userData}`];
// Chromium refuses to start as root with its sandbox on.
if (process.platform === 'linux' && process.getuid?.() === 0) args.unshift('--no-sandbox');

const t0 = Date.now();
const child = spawn(path.resolve(exe), args, { env, stdio: 'ignore' });
let out;
try {
  let ready = false;
  while (Date.now() - t0 < 15000 && !ready) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
      const list = await res.json();
      ready = list.some((t) => t.type === 'page');
    } catch {
      // not listening yet
    }
  }
  if (!ready) throw new Error('no page target within 15 s');
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 10000 });
  const page = browser.contexts()[0].pages()[0];
  await page.getByTestId('checks-summary').filter({ hasText: /self-checks (passed|FAILED)/ }).waitFor({ timeout: 10000 });
  const summary = await page.getByTestId('checks-summary').textContent();
  await page.getByTestId('count-button').click();
  const count = await page.getByTestId('count-text').textContent();
  const shot = await page.screenshot();
  out = { ok: true, readyMs: Date.now() - t0, url: page.url(), summary, count, screenshotBytes: shot.length };
  await browser.close().catch(() => {});
} catch (e) {
  out = { ok: false, error: String(e).slice(0, 300) };
}
child.kill('SIGKILL');
await new Promise((r) => setTimeout(r, 300));
fs.rmSync(userData, { recursive: true, force: true });
console.log(JSON.stringify(out));
process.exit(out.ok ? 0 : 1);
