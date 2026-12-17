// Smoke-runs a Windows build of the app under Wine and inspects it over the Chrome DevTools
// protocol. Linux-only convenience check: it is NOT evidence that the app works on Windows.
// Usage: xvfb-run -a -s "-screen 0 1280x1024x24" node scripts/wine-smoke.mjs <name> <exe> [extra app args...]
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const name = process.argv[2] ?? 'run';
const exe = path.resolve(process.argv[3] ?? path.join(here, 'release/win-unpacked/Pipe Takeoff.exe'));
const extra = process.argv.slice(4);
const outDir = path.join(here, 'tmp/results');
const port = 9333;
const waitMs = Number(process.env.WINE_SMOKE_WAIT_MS ?? 45000);
const env = { ...process.env, WINEPREFIX: process.env.WINEPREFIX ?? path.join(here, 'tmp/wineprefix'), WINEDEBUG: process.env.WINEDEBUG ?? '-all,err+all', WINEDLLOVERRIDES: 'winemenubuilder.exe=d' };
delete env.NODE_OPTIONS;
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return `ERROR: ${e.message}`; } };

const result = { name, exe, args: ['--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, ...extra], startedAt: new Date().toISOString() };
const t0 = Date.now();
const logPath = path.join(outDir, `wine-smoke-${name}.log`);
const logFd = fs.openSync(logPath, 'w');
const launcher = process.env.WINE_SMOKE_VIRTUAL_DESKTOP ? ['explorer', `/desktop=pt,${process.env.WINE_SMOKE_VIRTUAL_DESKTOP}`, exe] : [exe];
const child = spawn('wine', [...launcher, ...result.args], { env, stdio: ['ignore', logFd, logFd] });

let targets = null;
while (Date.now() - t0 < waitMs) {
  await new Promise((r) => setTimeout(r, 500));
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
    const list = await res.json();
    if (list.some((t) => t.type === 'page')) { targets = list; result.cdpReadyMs = Date.now() - t0; break; }
  } catch { /* not listening yet */ }
}
result.cdpTargets = targets?.map((t) => ({ type: t.type, url: t.url, title: t.title })) ?? null;

if (targets) {
  try {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 20000 });
    const page = browser.contexts()[0].pages()[0];
    result.pageUrl = page.url();
    result.userAgent = await page.evaluate(() => navigator.userAgent);
    result.platform = await page.evaluate(() => navigator.platform);
    try {
      await page.waitForFunction(() => document.querySelector('[data-testid="checks-summary"]')?.textContent?.includes('/'), null, { timeout: 30000 });
    } catch (e) { result.checksWaitError = String(e).slice(0, 200); }
    result.uiReadyMs = Date.now() - t0;
    result.checksSummary = await page.evaluate(() => document.querySelector('[data-testid="checks-summary"]')?.textContent ?? null);
    result.checks = await page.evaluate(() => [...document.querySelectorAll('[data-check]')].map((el) => el.textContent));
    result.appInfo = await page.evaluate(() => window.pt?.getInfo?.()).catch((e) => `ERROR ${e}`);
    result.preload = await page.evaluate(() => window.pt?.preloadSelfCheck?.()).catch((e) => `ERROR ${e}`);
    try { await page.click('[data-testid="count-button"]', { timeout: 5000 }); result.countText = await page.textContent('[data-testid="count-text"]'); } catch (e) { result.clickError = String(e).slice(0, 200); }
    try { await page.screenshot({ path: path.join(outDir, `wine-smoke-${name}-cdp.png`), timeout: 15000 }); result.cdpScreenshot = true; } catch (e) { result.cdpScreenshot = String(e).slice(0, 200); }
    await browser.close().catch(() => {});
  } catch (e) { result.cdpError = String(e).slice(0, 400); }
}
// What the X display shows, and which windows exist.
result.windows = sh('xwininfo', ['-root', '-tree']).split('\n').filter((l) => /Pipe Takeoff|DXGI/.test(l)).map((l) => l.trim());
result.mainWindowState = sh('xwininfo', ['-name', 'Pipe Takeoff']).split('\n').filter((l) => /Map State|Width|Height|Absolute/.test(l)).map((l) => l.trim());
sh('import', ['-window', 'root', path.join(outDir, `wine-smoke-${name}-x11.png`)]);
result.x11ScreenshotStats = sh('identify', ['-format', 'mean=%[fx:mean] stddev=%[fx:standard_deviation]', path.join(outDir, `wine-smoke-${name}-x11.png`)]);
// Shell wrappers whose command text merely mentions an .exe are not Wine processes: leave them out.
result.processes = sh('ps', ['-eo', 'pid,ppid,etimes,rss,args']).split('\n').filter((l) => /\.exe/i.test(l) && !/\/bin\/(ba)?sh -c /.test(l)).map((l) => l.trim().slice(0, 170));
result.mainProcessAlive = result.processes.some((l) => /(Pipe Takeoff|electron)\.exe/.test(l) && !/--type=/.test(l) && !/start\.exe/.test(l));
// A process whose first thread has exited while other threads live on shows up as "defunct" with no arguments.
result.defunct = sh('ps', ['-eo', 'pid,ppid,nlwp,stat,comm']).split('\n').filter((l) => /defunct|\sZ/.test(l)).map((l) => l.trim());
// Which module contains the address of the stack overflow that Wine reports?
try {
  const m = /stack overflow \d+ bytes addr (0x[0-9a-f]+)/.exec(fs.readFileSync(logPath, 'utf8'));
  const zpid = result.defunct.map((l) => l.split(/\s+/)[0])[0];
  if (m && zpid) {
    const addr = BigInt(m[1]);
    const tid = fs.readdirSync(`/proc/${zpid}/task`).find((t) => t !== zpid);
    const maps = fs.readFileSync(`/proc/${zpid}/task/${tid}/maps`, 'utf8').split('\n');
    result.overflowAddress = m[1];
    result.overflowModule = maps.filter((l) => { const r = /^([0-9a-f]+)-([0-9a-f]+)/.exec(l); return r && addr >= BigInt('0x' + r[1]) && addr < BigInt('0x' + r[2]); });
  }
} catch (e) { result.overflowModule = `ERROR ${e}`; }
// Stop everything this script started.
sh('wineserver', ['-k']);
await new Promise((r) => setTimeout(r, 1500));
child.kill('SIGKILL');
fs.closeSync(logFd);
const log = fs.readFileSync(logPath, 'utf8');
result.stackOverflowLines = log.split('\n').filter((l) => /stack overflow/.test(l)).length;
result.logErrors = log.split('\n').filter((l) => /ERROR:|FATAL|err:virtual|Unhandled|exception/.test(l)).map((l) => l.slice(0, 220)).slice(0, 12);
fs.writeFileSync(path.join(outDir, `wine-smoke-${name}.json`), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
