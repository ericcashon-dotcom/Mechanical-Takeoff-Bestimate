// Browser launch + memory sampling helpers for the pdf-raster spike. Not product code.
'use strict';
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { startServer } = require('./server.cjs');

const SPIKE = path.resolve(__dirname, '..');
const REPO = path.resolve(SPIKE, '..', '..');
const FIX = path.join(REPO, 'fixtures', 'generated');
const PDFJS = path.join(SPIKE, 'node_modules', 'pdfjs-dist');

function defaultRoots() {
  return {
    '/pdfjs/': PDFJS,
    '/fx/': FIX,
    '/web/': path.join(SPIKE, 'web'),
    '/tmp/': path.join(SPIKE, 'tmp'),
    '/nm/': path.join(SPIKE, 'node_modules'),
  };
}

// ---- process memory (Linux /proc) -------------------------------------------------------
function readStatus(pid) {
  try {
    const s = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const g = (k) => { const m = new RegExp('^' + k + ':\\s+(\\d+) kB', 'm').exec(s); return m ? Number(m[1]) * 1024 : 0; };
    return { rss: g('VmRSS'), hwm: g('VmHWM'), anon: g('RssAnon'), file: g('RssFile'), shmem: g('RssShmem') };
  } catch { return null; }
}
function cmdline(pid) {
  // Chromium children forked from the zygote rewrite their command line as ONE string with
  // spaces, so split on NUL and on whitespace.
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split(/[\0\s]+/).filter(Boolean); } catch { return []; }
}
function ppidOf(pid) {
  try { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[1]); } catch { return -1; }
}
function allPids() { return fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number); }
function findBrowserPid(marker) {
  for (const pid of allPids()) {
    const c = cmdline(pid);
    if (c.some((a) => a.includes(marker)) && !c.some((a) => a.startsWith('--type='))) return pid;
  }
  return null;
}
function descendants(root) {
  const pids = allPids();
  const kids = new Map();
  for (const p of pids) { const pp = ppidOf(p); if (!kids.has(pp)) kids.set(pp, []); kids.get(pp).push(p); }
  const out = [root];
  for (let i = 0; i < out.length; i++) for (const k of kids.get(out[i]) || []) out.push(k);
  return out;
}
function procType(pid) {
  const c = cmdline(pid);
  const t = c.find((a) => a.startsWith('--type='));
  if (!t) return 'browser';
  const sub = c.find((a) => a.startsWith('--utility-sub-type='));
  return t.slice(7) + (sub ? ':' + sub.slice(19).split('.').pop() : '');
}

/** Samples RSS of the whole browser process tree. peakTotal = max over samples of the sum. */
class MemSampler {
  constructor(rootPid, intervalMs = 50) {
    this.rootPid = rootPid; this.intervalMs = intervalMs; this.timer = null;
    this.reset();
  }
  reset() { this.peakTotal = 0; this.peakRenderer = 0; this.samples = 0; this.baseline = this.snapshot(); this.peakAt = null; }
  snapshot() {
    let total = 0, renderer = 0, gpu = 0; const per = [];
    for (const pid of descendants(this.rootPid)) {
      const st = readStatus(pid); if (!st) continue;
      const type = procType(pid);
      total += st.rss; per.push({ pid, type, rss: st.rss, hwm: st.hwm });
      if (type === 'renderer') renderer = Math.max(renderer, st.rss);
      if (type === 'gpu-process') gpu = st.rss;
    }
    return { total, renderer, gpu, per };
  }
  tick() {
    const s = this.snapshot(); this.samples++;
    if (s.total > this.peakTotal) { this.peakTotal = s.total; this.peakAt = s; }
    if (s.renderer > this.peakRenderer) this.peakRenderer = s.renderer;
  }
  start() { this.reset(); this.timer = setInterval(() => this.tick(), this.intervalMs); return this; }
  stop() {
    if (this.timer) clearInterval(this.timer); this.timer = null; this.tick();
    const MB = (b) => Math.round(b / 1048576);
    return {
      baselineTotalMB: MB(this.baseline.total), baselineRendererMB: MB(this.baseline.renderer),
      peakTotalMB: MB(this.peakTotal), peakLargestRendererMB: MB(this.peakRenderer), samples: this.samples,
      peakBreakdownMB: this.peakAt ? this.peakAt.per.filter((p) => p.rss > 20 * 1048576).map((p) => `${p.type}:${MB(p.rss)}`) : [],
    };
  }
}

/**
 * Launches a private Chromium for one experiment.
 * mode: 'shell' (Playwright default headless shell) | 'new' (full Chromium binary, --headless=new)
 */
async function launch({ mode = 'new', args = [], serverOpts = {}, pageOpts = {} } = {}) {
  const marker = 'ptkspike-' + process.pid + '-' + Math.random().toString(36).slice(2, 10);
  const userDataDir = path.join(SPIKE, 'tmp', 'profiles', marker);
  fs.mkdirSync(userDataDir, { recursive: true });
  const server = await startServer({ roots: defaultRoots(), ...serverOpts });
  const launchArgs = ['--no-sandbox', '--enable-precise-memory-info', '--js-flags=--expose-gc', ...args];
  const opts = { args: launchArgs, headless: true };
  if (mode === 'new') opts.channel = 'chromium';
  const context = await chromium.launchPersistentContext(userDataDir, { ...opts, viewport: { width: 1280, height: 800 }, ...pageOpts });
  const browser = context.browser();
  const pid = findBrowserPid(marker);
  const consoleLog = [];
  const page = context.pages()[0] || await context.newPage();
  const hook = (pg) => {
    pg.on('console', (m) => { if (consoleLog.length < 500) consoleLog.push(m.type() + ': ' + m.text().slice(0, 400)); });
    pg.on('pageerror', (e) => consoleLog.push('pageerror: ' + String(e).slice(0, 400)));
    pg.on('crash', () => consoleLog.push('PAGE CRASHED'));
  };
  hook(page); context.on('page', hook);
  const sampler = pid ? new MemSampler(pid) : null;
  return {
    context, browser, page, server, base: server.base, pid, sampler, consoleLog, userDataDir,
    version: browser ? browser.version() : null,
    async close() {
      try { await context.close(); } catch { /* already gone */ }
      await server.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

function stats(arr) {
  const a = arr.filter((x) => typeof x === 'number' && isFinite(x)).slice().sort((x, y) => x - y);
  if (!a.length) return { n: 0 };
  const med = a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
  const r = (x) => Math.round(x * 10) / 10;
  return { n: a.length, min: r(a[0]), median: r(med), max: r(a[a.length - 1]) };
}
function saveJson(name, obj) {
  const f = path.join(SPIKE, 'results', name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj, null, 1));
  return f;
}
function loadTruth(name) { return JSON.parse(fs.readFileSync(path.join(FIX, name + '.truth.json'), 'utf8')); }

module.exports = { launch, MemSampler, stats, saveJson, loadTruth, SPIKE, REPO, FIX, PDFJS, readStatus, descendants, procType };
