/**
 * The gate's main page: puts `window.gate` there for the tests of tests/gate/*.spec.ts.
 * Loaded from app://renderer/gate/index.html inside the pinned Electron, so everything here
 * runs under the program's real Content-Security-Policy, with its real preload script.
 */
import addWasmUrl from './add.wasm?url';
import type { GateApi, InputRecord, MonitorResult, SelfCheck } from './protocol';
import { call, pyramidTile, startWorker, stopWorker } from './rasterClient';
import { probeEval } from './worker/evalProbe';

declare global {
  interface Window {
    gate?: GateApi;
    __gateInlineScriptRan?: boolean;
  }
}

// ---- main-thread responsiveness monitor (the raster spike's, web/harness.mjs) ----------------

const monitor = {
  long: [] as number[],
  gaps: [] as number[],
  lag: [] as number[],
  observer: null as PerformanceObserver | null,
  raf: 0,
  interval: 0,
  t0: 0,
  start(): void {
    this.long = [];
    this.gaps = [];
    this.lag = [];
    this.observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) this.long.push(entry.duration);
    });
    this.observer.observe({ entryTypes: ['longtask'] });
    let last = performance.now();
    const tick = (): void => {
      const now = performance.now();
      this.gaps.push(now - last);
      last = now;
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    let lastTimer = performance.now();
    this.interval = window.setInterval(() => {
      const now = performance.now();
      this.lag.push(now - lastTimer - 10);
      lastTimer = now;
    }, 10);
    this.t0 = performance.now();
  },
  stop(): MonitorResult {
    cancelAnimationFrame(this.raf);
    clearInterval(this.interval);
    for (const entry of this.observer?.takeRecords() ?? []) this.long.push(entry.duration);
    this.observer?.disconnect();
    const ms = performance.now() - this.t0;
    const sorted = (a: number[]): number[] => a.slice().sort((x, y) => x - y);
    const g = sorted(this.gaps);
    const l = sorted(this.lag);
    const lg = sorted(this.long);
    const r = (x: number): number => Math.round(x * 10) / 10;
    return {
      windowMs: r(ms),
      frames: g.length,
      rafGapMaxMs: r(g.at(-1) ?? 0),
      rafGapP99Ms: r(g[Math.floor(g.length * 0.99)] ?? 0),
      framesOver50ms: g.filter((v) => v > 50).length,
      longTasks: lg.length,
      longTaskMaxMs: r(lg.at(-1) ?? 0),
      longTaskTotalMs: r(lg.reduce((p, v) => p + v, 0)),
      timerLagMaxMs: r(l.at(-1) ?? 0),
    };
  },
};

// ---- the start-up self-checks (docs/spikes/electron-toolchain.md section 3, with ptk:) --------

const violations: string[] = [];
document.addEventListener('securitypolicyviolation', (event) => {
  violations.push(`${event.effectiveDirective} ${event.blockedURI}`);
});

/** Waits until a violation of `directive` against something starting with `blocked` was reported. */
async function violationSeen(directive: string, blocked: string): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    if (violations.some((v) => v.startsWith(`${directive} ${blocked}`))) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

async function selfChecks(ptkUrl: string, ptkThumbUrl: string): Promise<SelfCheck[]> {
  const out: SelfCheck[] = [];
  const check = async (name: string, run: () => Promise<[boolean, string]> | [boolean, string]): Promise<void> => {
    try {
      const [ok, detail] = await run();
      out.push({ name, ok, detail });
    } catch (err) {
      out.push({ name, ok: false, detail: `threw ${String(err)}` });
    }
  };
  const w = window as unknown as Record<string, unknown>;

  await check('preload bridge is there, frozen, and is all the page gets', () => {
    const native = w.ptkNative;
    const ok = typeof native === 'object' && native !== null && Object.isFrozen(native) && typeof w.electron === 'undefined' && typeof w.ipcRenderer === 'undefined';
    return [ok, `ptkNative=${typeof native} frozen=${String(Object.isFrozen(native))}`];
  });
  await check('no Node in the page', () => {
    const kinds = ['process', 'require', 'module', 'Buffer', 'global'].map((k) => `${k}=${typeof w[k]}`);
    return [kinds.every((k) => k.endsWith('=undefined')), kinds.join(' ')];
  });
  await check('secure context', () => [window.isSecureContext && location.origin === 'app://renderer', `origin=${location.origin} isSecureContext=${String(window.isSecureContext)}`]);

  await startWorker('selfcheck');
  const facts = await call('selfcheck', 'facts', undefined);
  await check('Web Worker (module worker)', () => [facts.isWorker, `the raster worker answered; pdf.js ${facts.pdfjsVersion} imported in it`]);
  await check('WebAssembly on the main thread (instantiateStreaming)', async () => {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(new URL(addWasmUrl, import.meta.url)));
    const sum = (instance.exports.add as (a: number, b: number) => number)(2, 3);
    return [sum === 5, `add(2,3)=${String(sum)}`];
  });
  await check('WebAssembly inside the worker', () => [facts.wasmAdd === 42, `add(40,2)=${String(facts.wasmAdd)}`]);
  const here = probeEval();
  await check('eval blocked in the page', () => [here.eval === 'EvalError', here.eval]);
  await check('new Function blocked in the page', () => [here.newFunction === 'EvalError', here.newFunction]);
  await check('eval blocked inside the worker', () => [facts.eval.eval === 'EvalError', facts.eval.eval]);
  await check('new Function blocked inside the worker', () => [facts.eval.newFunction === 'EvalError', facts.eval.newFunction]);
  await check('eval blocked inside the nested parse worker', () => [facts.nestedEval.eval === 'EvalError', facts.nestedEval.eval]);
  await check('new Function blocked inside the nested parse worker', () => [facts.nestedEval.newFunction === 'EvalError', facts.nestedEval.newFunction]);
  // The violation itself is reported before this module runs, so it cannot be seen from here;
  // the test reads it from the console.
  await check('inline <script> blocked', () => [window.__gateInlineScriptRan !== true, `ran=${String(window.__gateInlineScriptRan === true)}`]);
  await check('fetch to https://example.invalid blocked', async () => {
    let result: string;
    try {
      result = `status ${String((await fetch('https://example.invalid/gate-probe')).status)}`;
    } catch (err) {
      result = `blocked: ${err instanceof Error ? err.name : String(err)}`;
    }
    const seen = await violationSeen('connect-src', 'https://example.invalid');
    return [result.startsWith('blocked') && seen, `${result}; connect-src violation reported=${String(seen)}`];
  });
  await check('fetch to https://example.invalid blocked inside the worker', async () => {
    const probe = await call('selfcheck', 'fetchProbe', { url: ptkUrl });
    const after = await call('selfcheck', 'facts', undefined);
    const seen = after.violations.some((v) => v.startsWith('connect-src https://example.invalid'));
    return [probe.outside.startsWith('blocked') && seen, `${probe.outside}; connect-src violation reported in the worker=${String(seen)}`];
  });
  await check('remote <img> blocked', async () => {
    const loaded = await new Promise<boolean>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = 'https://example.invalid/gate-probe.png';
    });
    const seen = await violationSeen('img-src', 'https://example.invalid');
    return [!loaded && seen, `loaded=${String(loaded)}; img-src violation reported=${String(seen)}`];
  });
  await check('fetch of a file: address blocked', async () => {
    let result: string;
    try {
      result = `status ${String((await fetch('file:///etc/hostname')).status)}`;
    } catch (err) {
      result = `blocked: ${err instanceof Error ? err.name : String(err)}`;
    }
    return [result.startsWith('blocked'), result];
  });
  await check('worker from a blob: address blocked', async () => {
    const url = URL.createObjectURL(new Blob(['self.postMessage(1)'], { type: 'text/javascript' }));
    try {
      const result = await new Promise<string>((resolve) => {
        let worker: Worker;
        try {
          worker = new Worker(url);
        } catch (err) {
          resolve(`blocked: ${err instanceof Error ? err.name : String(err)}`);
          return;
        }
        worker.onmessage = () => resolve('ran');
        worker.onerror = () => resolve('blocked: error event');
        setTimeout(() => resolve('no answer'), 3000);
      });
      const seen = await violationSeen('worker-src', 'blob');
      return [result.startsWith('blocked') && seen, `${result}; worker-src violation reported=${String(seen)}`];
    } finally {
      URL.revokeObjectURL(url);
    }
  });
  await check('canvas 2D draw and pixel read-back', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return [false, 'no 2D context'];
    ctx.fillStyle = '#e11d8f';
    ctx.fillRect(0, 0, 2, 4);
    ctx.fillStyle = '#0a7f3f';
    ctx.fillRect(2, 0, 2, 4);
    const a = Array.from(ctx.getImageData(0, 0, 1, 1).data).join(',');
    const b = Array.from(ctx.getImageData(3, 3, 1, 1).data).join(',');
    return [a === '225,29,143,255' && b === '10,127,63,255', `${a} | ${b}`];
  });
  await check('4096 x 4096 canvas', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4096;
    canvas.height = 4096;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return [false, 'no 2D context'];
    ctx.fillStyle = '#123456';
    ctx.fillRect(4090, 4090, 6, 6);
    const px = Array.from(ctx.getImageData(4095, 4095, 1, 1).data).join(',');
    canvas.width = 0;
    return [px === '18,52,86,255', px];
  });

  // ---- with ptk: in the policy -----------------------------------------------------------
  await check('ptk: read from the page with fetch, whole and by byte range (connect-src ptk:)', async () => {
    const probe = await call('main', 'fetchProbe', { url: ptkUrl });
    const ok = probe.whole.status === 200 && probe.whole.bytes > 0 && probe.part.status === 206 && probe.part.bytes === 4 && probe.part.range === `bytes 2-5/${String(probe.whole.bytes)}`;
    return [ok, `whole ${String(probe.whole.status)} ${String(probe.whole.bytes)} B; part ${String(probe.part.status)} ${String(probe.part.bytes)} B "${probe.part.range ?? ''}"`];
  });
  await check('ptk: read from inside the worker with fetch, whole and by byte range', async () => {
    const probe = await call('selfcheck', 'fetchProbe', { url: ptkUrl });
    const ok = probe.whole.status === 200 && probe.whole.bytes > 0 && probe.part.status === 206 && probe.part.bytes === 4 && probe.part.range === `bytes 2-5/${String(probe.whole.bytes)}`;
    return [ok, `whole ${String(probe.whole.status)} ${String(probe.whole.bytes)} B; part ${String(probe.part.status)} ${String(probe.part.bytes)} B "${probe.part.range ?? ''}"`];
  });
  await check('ptk: an image element shows a thumbnail (img-src ptk:)', async () => {
    const size = await new Promise<string>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(`${String(img.naturalWidth)}x${String(img.naturalHeight)}`);
      img.onerror = () => resolve('error');
      img.src = ptkThumbUrl;
    });
    return [size !== 'error' && size !== '0x0', size];
  });
  await check('the policy arrives as a response header on both worker scripts', async () => {
    // The build lists the worker bundles in the pdf.js asset manifest (ARCHITECTURE 8.10).
    const manifest = (await (await fetch(new URL('/pdfjs/assets.json', location.origin))).json()) as { files: { path: string }[] };
    const scripts = manifest.files.map((f) => f.path).filter((p) => /Worker-[^/]+\.js$/.test(p));
    const headers: string[] = [];
    for (const script of scripts) headers.push((await fetch(new URL(`/${script}`, location.origin))).headers.get('Content-Security-Policy') ?? '');
    const ok = scripts.length === 2 && headers.every((h) => h.includes("script-src 'self' 'wasm-unsafe-eval'") && h.includes("connect-src 'self' ptk:"));
    return [ok, `${scripts.join(', ')}: ${headers[0] ?? ''}`];
  });
  stopWorker('selfcheck');
  return out;
}

// ---- the two input facts of ARCHITECTURE 9.11 ---------------------------------------------------

const inputLog: InputRecord[] = [];
const pad = document.getElementById('pad');
for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'] as const) {
  pad?.addEventListener(type, (event) => {
    inputLog.push({ type, clientX: event.clientX, clientY: event.clientY, detail: event.detail, button: event.button, offsetX: event.offsetX });
  });
}

window.gate = { startWorker, stopWorker, call, pyramidTile, monitorStart: () => monitor.start(), monitorStop: () => monitor.stop(), selfChecks, inputLog };
const status = document.getElementById('status');
if (status !== null) status.textContent = 'ready';
