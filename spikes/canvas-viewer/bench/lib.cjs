'use strict';
// Shared Playwright helpers for the canvas-viewer benches.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { start } = require('./serve.cjs');

const ARGS = ['--no-sandbox', '--disable-background-networking', '--disable-component-update', '--enable-precise-memory-info'];

async function launch(extraArgs = [], realDpr = null) {
  const server = await start(0);
  if (realDpr) extraArgs = [...extraArgs, `--force-device-scale-factor=${realDpr}`, '--window-size=1600,900'];
  const port = server.address().port;
  const browser = await chromium.launch({ headless: true, channel: 'chromium', args: [...ARGS, ...extraArgs] });
  return { browser, server, base: `http://127.0.0.1:${port}`, realDpr };
}

async function openViewer(env, query, { width = 1600, height = 900, dpr = 1 } = {}) {
  // realDpr: the browser was launched with --force-device-scale-factor; use the real window (no emulation),
  // because emulated deviceScaleFactor does NOT reach ResizeObserver device-pixel-content-box (found in this spike)
  const ctx = await env.browser.newContext(env.realDpr ? { viewport: null } : { viewport: { width, height }, deviceScaleFactor: dpr });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text()); });
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));
  await page.goto(`${env.base}/web/index.html?${query}`);
  await page.waitForFunction(() => window.__boot || window.__bootError, null, { timeout: 60000 });
  const err = await page.evaluate(() => window.__bootError);
  if (err) throw new Error(err);
  await page.evaluate(() => window.V.idle());
  return { ctx, page };
}

function summarize(arr) {
  if (!arr || !arr.length) return { n: 0 };
  const s = arr.slice().sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
  return { n: s.length, min: +s[0].toFixed(2), median: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), max: +s[s.length - 1].toFixed(2), mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2) };
}

function frameSummary(r) {
  return {
    frames: summarize(r.intervals), render: summarize(r.renderMs),
    longtasks: { n: r.longtasks.length, total: +r.longtasks.reduce((a, b) => a + b, 0).toFixed(1), max: +(Math.max(0, ...r.longtasks)).toFixed(1) },
    loaf: { n: r.loaf.length, max: +(Math.max(0, ...r.loaf.map((x) => x.d))).toFixed(1) },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Input scenarios driven through Playwright (CDP Input.dispatch*), paced in wall-clock time.
async function scenario(page, name, opts = {}) {
  const W = opts.width || 1600, H = opts.height || 900;
  const pace = opts.pace || 8;
  const t0 = Date.now(); let i = 0;
  const tick = async () => { i++; const wait = t0 + i * pace - Date.now(); if (wait > 0) await sleep(wait); };
  if (name === 'mousemove') { // rubber band follows the mouse
    await page.mouse.move(W * 0.3, H * 0.5); await page.mouse.down(); await page.mouse.up();
    for (let k = 0; k < (opts.n || 240); k++) { const a = k / 30; await page.mouse.move(W / 2 + Math.cos(a) * W * 0.3, H / 2 + Math.sin(a * 1.3) * H * 0.35); await tick(); }
  } else if (name === 'pan') { // middle-button drag back and forth
    await page.mouse.move(W / 2, H / 2); await page.mouse.down({ button: 'middle' });
    for (let k = 0; k < (opts.n || 240); k++) { const a = k / 20; await page.mouse.move(W / 2 + Math.sin(a) * W * 0.35, H / 2 + Math.sin(a * 0.7) * H * 0.3); await tick(); }
    await page.mouse.up({ button: 'middle' });
  } else if (name === 'zoom') { // wheel zoom in then out about moving cursor points
    const n = opts.n || 120;
    for (let k = 0; k < n; k++) {
      await page.mouse.move(W * (0.3 + 0.4 * ((k * 7) % 10) / 10), H * (0.3 + 0.4 * ((k * 3) % 10) / 10));
      await page.mouse.wheel(0, k < n / 2 ? -100 : 100); await tick();
    }
  }
}

async function measure(page, name, opts) {
  await page.evaluate(() => window.V.rec.start());
  await scenario(page, name, opts);
  await sleep(100);
  const r = await page.evaluate(() => window.V.rec.stop());
  return frameSummary(r);
}

async function procMem(browser) {
  // RSS of every process in this browser (by CDP SystemInfo.getProcessInfo), in MB
  const s = await browser.newBrowserCDPSession();
  const { processInfo } = await s.send('SystemInfo.getProcessInfo');
  const out = {};
  for (const p of processInfo) {
    try {
      const st = fs.readFileSync(`/proc/${p.id}/status`, 'utf8');
      const rss = Number(/VmRSS:\s+(\d+)/.exec(st)[1]) / 1024;
      out[p.type] = +((out[p.type] || 0) + rss).toFixed(1);
    } catch { /* gone */ }
  }
  await s.detach();
  return out;
}

function save(name, data) {
  const p = path.join(__dirname, '..', 'results', name);
  fs.writeFileSync(p, JSON.stringify(data, null, 1));
  console.log('wrote', p);
}

module.exports = { launch, openViewer, summarize, frameSummary, scenario, measure, procMem, save, sleep };
