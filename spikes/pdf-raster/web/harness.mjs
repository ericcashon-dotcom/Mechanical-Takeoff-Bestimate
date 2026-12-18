// harness.mjs — main-thread side of the spike's test page. Exposes window.H to Playwright.
import * as core from './raster-core.mjs';

const H = {
  core,
  state: {},
  /** Run `src` (source of async (core, state, args) => result) on the main thread. */
  run(src, args) { return (0, eval)('(' + src + ')')(core, H.state, args); },

  workers: new Map(),
  /** Start a raster worker (whole pdf.js display layer inside it). */
  async startWorker(name = 'w') {
    const w = new Worker('/web/raster-worker.mjs', { type: 'module', name });
    const rec = { w, seq: 1, pending: new Map(), errors: [] };
    await new Promise((resolve, reject) => {
      w.addEventListener('error', (e) => { rec.errors.push(String(e.message)); reject(new Error('worker error: ' + e.message)); });
      w.addEventListener('message', (ev) => {
        const m = ev.data;
        if (!m || m.targetName !== undefined) return;         // pdf.js's own traffic
        if (m.hello) { resolve(); return; }
        const p = rec.pending.get(m.id);
        if (!p) return;
        rec.pending.delete(m.id);
        if (m.ok) p.resolve(m.result); else { const e = new Error(m.error.message); e.name = m.error.name; e.workerStack = m.error.stack; p.reject(e); }
      });
    });
    H.workers.set(name, rec);
    return true;
  },
  /** Run `src` inside the named raster worker. */
  runIn(name, src, args, transfer = []) {
    const rec = H.workers.get(name);
    return new Promise((resolve, reject) => {
      const id = rec.seq++;
      rec.pending.set(id, { resolve, reject });
      rec.w.postMessage({ id, op: 'run', src, args }, transfer);
    });
  },
  stopWorker(name = 'w') { const rec = H.workers.get(name); if (rec) { rec.w.terminate(); H.workers.delete(name); } },

  // ---- main-thread responsiveness monitor ------------------------------------------------
  monitor: {
    start() {
      this.long = [];
      this.po = new PerformanceObserver((l) => { for (const e of l.getEntries()) this.long.push(e.duration); });
      this.po.observe({ entryTypes: ['longtask'] });
      this.gaps = []; let last = performance.now();
      const tick = () => { const now = performance.now(); this.gaps.push(now - last); last = now; this.raf = requestAnimationFrame(tick); };
      this.raf = requestAnimationFrame(tick);
      this.lag = []; let lt = performance.now();
      this.iv = setInterval(() => { const n = performance.now(); this.lag.push(n - lt - 10); lt = n; }, 10);
      this.t0 = performance.now();
    },
    stop() {
      cancelAnimationFrame(this.raf); clearInterval(this.iv);
      const rec = this.po.takeRecords(); for (const e of rec) this.long.push(e.duration);
      this.po.disconnect();
      const ms = performance.now() - this.t0;
      const s = (a) => a.slice().sort((x, y) => x - y);
      const g = s(this.gaps), l = s(this.lag), lg = s(this.long);
      const r = (x) => Math.round(x * 10) / 10;
      const sum = (a) => a.reduce((p, v) => p + v, 0);
      return {
        windowMs: r(ms), frames: g.length, fps: r(g.length / (ms / 1000)),
        rafGapMaxMs: r(g.at(-1) ?? 0), rafGapP99Ms: r(g[Math.floor(g.length * 0.99)] ?? 0), rafGapMedianMs: r(g[Math.floor(g.length / 2)] ?? 0),
        framesOver33ms: g.filter((v) => v > 33.4).length, framesOver50ms: g.filter((v) => v > 50).length, framesOver100ms: g.filter((v) => v > 100).length,
        longTasks: lg.length, longTaskMaxMs: r(lg.at(-1) ?? 0), longTaskTotalMs: r(sum(lg)),
        timerLagMaxMs: r(l.at(-1) ?? 0), timerLagP99Ms: r(l[Math.floor(l.length * 0.99)] ?? 0),
      };
    },
  },
};
window.H = H;
window.HReady = true;
