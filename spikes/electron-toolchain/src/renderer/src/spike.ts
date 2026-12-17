/**
 * Self-checks and benchmarks of the toolchain spike. Everything here runs in the
 * renderer and is driven by the Playwright tests through window.__spike.
 */
import addWasmUrl from './add.wasm?url';
import type { WorkerReply, WorkerRequest } from './echo.worker';

export interface CheckResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface CspViolation {
  readonly directive: string;
  readonly blocked: string;
}

// ------------------------------------------------------------------ CSP violation log
const violations: CspViolation[] = [];
document.addEventListener('securitypolicyviolation', (event) => {
  violations.push({ directive: event.effectiveDirective, blocked: event.blockedURI });
});

// ------------------------------------------------------------------ worker plumbing
let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (reply: WorkerReply) => void>();

function getWorker(): Worker {
  if (!worker) {
    // This exact form is what Vite recognises and bundles as a separate worker file.
    worker = new Worker(new URL('./echo.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      pending.get(event.data.id)?.(event.data);
      pending.delete(event.data.id);
    };
  }
  return worker;
}

type WorkerCall =
  | { readonly kind: 'ping'; readonly value: number }
  | { readonly kind: 'wasm'; readonly url: string; readonly a: number; readonly b: number }
  | { readonly kind: 'eval' };

function callWorker(call: WorkerCall, timeoutMs = 5000): Promise<WorkerReply> {
  const w = getWorker();
  const id = nextId++;
  const request: WorkerRequest = { id, ...call };
  return new Promise<WorkerReply>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ id, ok: false, error: `no reply from worker within ${timeoutMs} ms` });
    }, timeoutMs);
    pending.set(id, (reply) => {
      clearTimeout(timer);
      resolve(reply);
    });
    w.addEventListener('error', (e) => resolve({ id, ok: false, error: `worker error: ${e.message}` }), { once: true });
    w.postMessage(request);
  });
}

// ------------------------------------------------------------------ checks
async function check(name: string, fn: () => Promise<string> | string): Promise<CheckResult> {
  try {
    return { name, ok: true, detail: await fn() };
  } catch (err) {
    return { name, ok: false, detail: String(err) };
  }
}

function expectEqual<T>(actual: T, expected: T, what: string): void {
  if (actual !== expected) throw new Error(`${what}: expected ${String(expected)}, got ${String(actual)}`);
}

function waitForViolation(directivePrefix: string, timeoutMs = 2000): Promise<CspViolation> {
  const started = violations.length;
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const tick = (): void => {
      const hit = violations.slice(started).find((v) => v.directive.startsWith(directivePrefix));
      if (hit) resolve(hit);
      else if (performance.now() - t0 > timeoutMs) reject(new Error(`no ${directivePrefix} violation reported`));
      else setTimeout(tick, 10);
    };
    tick();
  });
}

export function canvasCheck(canvas: HTMLCanvasElement): string {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2d context');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(10, 10, 50, 50);
  ctx.strokeStyle = '#0000ff';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(0, 100);
  ctx.lineTo(canvas.width, 100);
  ctx.stroke();
  ctx.setLineDash([8, 6]);
  ctx.strokeStyle = '#008000';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(80, 20);
  ctx.lineTo(280, 60);
  ctx.stroke();
  const px = (x: number, y: number): string => Array.from(ctx.getImageData(x, y, 1, 1).data).join(',');
  expectEqual(px(30, 30), '255,0,0,255', 'red square pixel');
  expectEqual(px(200, 130), '255,255,255,255', 'background pixel');
  expectEqual(px(150, 100), '0,0,255,255', 'blue line pixel');
  return `red=${px(30, 30)} white=${px(200, 130)} blue=${px(150, 100)}`;
}

function largeCanvasCheck(): string {
  const size = 4096;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  ctx.fillStyle = '#102030';
  ctx.fillRect(size - 8, size - 8, 8, 8);
  const d = ctx.getImageData(size - 1, size - 1, 1, 1).data;
  expectEqual(Array.from(d).join(','), '16,32,48,255', 'far-corner pixel');
  return `${size}x${size} canvas, far corner = ${Array.from(d).join(',')}`;
}

async function runChecks(canvas: HTMLCanvasElement | null): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const push = async (name: string, fn: () => Promise<string> | string): Promise<void> => {
    results.push(await check(name, fn));
  };

  await push('preload-bridge', () => {
    const self = window.pt.preloadSelfCheck();
    if (!self.sandboxed) throw new Error(`preload is not sandboxed: ${JSON.stringify(self)}`);
    if (!self.contextIsolated) throw new Error('context isolation is off');
    if (!self.requireFs.startsWith('blocked')) throw new Error(`preload could require node:fs: ${self.requireFs}`);
    return JSON.stringify(self);
  });
  await push('no-node-in-page', () => {
    const g = globalThis as unknown as Record<string, unknown>;
    expectEqual(typeof g.require, 'undefined', 'typeof require');
    expectEqual(typeof g.process, 'undefined', 'typeof process');
    expectEqual(typeof g.Buffer, 'undefined', 'typeof Buffer');
    return 'require, process and Buffer are undefined in the page';
  });
  await push('secure-context', () => {
    expectEqual(window.isSecureContext, true, 'isSecureContext');
    return `origin=${window.origin} isSecureContext=true crossOriginIsolated=${String(window.crossOriginIsolated)}`;
  });
  await push('worker', async () => {
    const reply = await callWorker({ kind: 'ping', value: 21 });
    if (!reply.ok) throw new Error(reply.error);
    expectEqual(reply.value, 42, 'worker reply');
    return 'module worker replied 42';
  });
  await push('wasm-main-thread', async () => {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(addWasmUrl));
    const add = instance.exports.add as (a: number, b: number) => number;
    expectEqual(add(2, 3), 5, 'add(2,3)');
    return `instantiateStreaming(${addWasmUrl.split('/').pop() ?? ''}) -> add(2,3)=5`;
  });
  await push('wasm-in-worker', async () => {
    const reply = await callWorker({ kind: 'wasm', url: new URL(addWasmUrl, location.href).href, a: 40, b: 2 });
    if (!reply.ok) throw new Error(reply.error);
    expectEqual(reply.value, 42, 'add(40,2) in worker');
    return 'instantiateStreaming inside the worker -> add(40,2)=42';
  });
  await push('csp-blocks-eval', () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval -- deliberate: the CSP must block it
      const fn = new Function('return 1') as () => number;
      fn();
    } catch (err) {
      return `blocked: ${(err as Error).name}`;
    }
    throw new Error('new Function() was allowed');
  });
  await push('csp-blocks-eval-in-worker', async () => {
    const reply = await callWorker({ kind: 'eval' });
    if (reply.ok) throw new Error('new Function() was allowed inside the worker');
    return `blocked: ${reply.error ?? ''}`;
  });
  await push('csp-blocks-inline-script', async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const waiting = waitForViolation('script-src');
    const s = document.createElement('script');
    s.textContent = 'globalThis.__inlineRan = true';
    document.head.appendChild(s);
    const v = await waiting;
    s.remove();
    if (g.__inlineRan === true) throw new Error('inline script ran');
    return `blocked by ${v.directive}`;
  });
  await push('csp-blocks-remote-fetch', async () => {
    const waiting = waitForViolation('connect-src');
    let outcome = 'resolved';
    try {
      await fetch('https://example.invalid/ping');
    } catch (err) {
      outcome = (err as Error).name;
    }
    const v = await waiting;
    if (outcome === 'resolved') throw new Error('remote fetch resolved');
    return `fetch rejected (${outcome}); violation ${v.directive} ${v.blocked}`;
  });
  await push('csp-blocks-remote-image', async () => {
    const waiting = waitForViolation('img-src');
    const img = new Image();
    img.src = 'https://example.invalid/pixel.png';
    const v = await waiting;
    return `violation ${v.directive} ${v.blocked}`;
  });
  await push('canvas-2d-readback', () => {
    if (!canvas) throw new Error('canvas element missing');
    return canvasCheck(canvas);
  });
  await push('canvas-large', largeCanvasCheck);
  return results;
}

// ------------------------------------------------------------------ benchmarks
export interface TimingResult {
  readonly count: number;
  readonly totalMs: number;
  readonly perItemMs: number;
  readonly bytes: number;
  readonly note?: string;
}

async function mapLimit<T>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      await fn(items[i] as T, i);
    }
  });
  await Promise.all(runners);
}

/** fetch() each URL, decode it with createImageBitmap, close the bitmap. */
async function fetchAndDecode(urls: readonly string[], concurrency: number): Promise<TimingResult> {
  let bytes = 0;
  let pixels = 0;
  const t0 = performance.now();
  await mapLimit(urls, concurrency, async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
    const blob = await response.blob();
    bytes += blob.size;
    const bitmap = await createImageBitmap(blob);
    pixels += bitmap.width * bitmap.height;
    bitmap.close();
  });
  const totalMs = performance.now() - t0;
  return { count: urls.length, totalMs, perItemMs: totalMs / urls.length, bytes, note: `${pixels} px decoded` };
}

/** Same work, but the bytes come through ipcRenderer.invoke. */
async function ipcAndDecode(relPaths: readonly string[], concurrency: number): Promise<TimingResult> {
  let bytes = 0;
  let pixels = 0;
  const t0 = performance.now();
  await mapLimit(relPaths, concurrency, async (rel) => {
    const data = await window.pt.readFile(rel);
    bytes += data.byteLength;
    const bitmap = await createImageBitmap(new Blob([data], { type: 'image/png' }));
    pixels += bitmap.width * bitmap.height;
    bitmap.close();
  });
  const totalMs = performance.now() - t0;
  return { count: relPaths.length, totalMs, perItemMs: totalMs / relPaths.length, bytes, note: `${pixels} px decoded` };
}

/** Bytes of the big fixture file: the little-endian uint32 at offset o (o % 4 == 0) is o / 4. */
function expectedByte(position: number): number {
  return (Math.floor(position / 4) >>> (8 * (position % 4))) & 0xff;
}

function verifyPattern(data: Uint8Array, start: number): string | null {
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== expectedByte(start + i)) return `byte ${start + i}: expected ${expectedByte(start + i)}, got ${String(data[i])}`;
  }
  return null;
}

export interface RangeProbe {
  readonly requested: string;
  readonly status: number;
  readonly contentRange: string | null;
  readonly contentLength: string | null;
  readonly acceptRanges: string | null;
  readonly received: number;
  readonly contentError: string | null;
  readonly ms: number;
}

async function fetchRange(url: string, rangeHeader: string, verifyFrom: number | null): Promise<RangeProbe> {
  const t0 = performance.now();
  const response = await fetch(url, { headers: { Range: rangeHeader } });
  const data = new Uint8Array(await response.arrayBuffer());
  return {
    requested: rangeHeader,
    status: response.status,
    contentRange: response.headers.get('content-range'),
    contentLength: response.headers.get('content-length'),
    acceptRanges: response.headers.get('accept-ranges'),
    received: data.byteLength,
    contentError: verifyFrom === null ? null : verifyPattern(data, verifyFrom),
    ms: performance.now() - t0,
  };
}

/**
 * Many random ranges of `length` bytes out of a file of `fileSize` bytes; every byte is verified.
 * `strictHeaders` also requires status 206 and the exact Content-Range for every response.
 */
async function fetchRandomRanges(
  url: string,
  fileSize: number,
  length: number,
  count: number,
  concurrency: number,
  seed: number,
  strictHeaders: boolean,
): Promise<TimingResult> {
  const starts = randomStarts(fileSize, length, count, seed);
  let bytes = 0;
  const statuses = new Set<number>();
  const t0 = performance.now();
  await mapLimit(starts, concurrency, async (start) => {
    const probe = await fetchRange(url, `bytes=${start}-${start + length - 1}`, start);
    statuses.add(probe.status);
    if (strictHeaders) {
      if (probe.status !== 206) throw new Error(`expected 206, got ${probe.status}`);
      const expected = `bytes ${start}-${start + length - 1}/${fileSize}`;
      if (probe.contentRange !== expected) throw new Error(`Content-Range: expected "${expected}", got "${String(probe.contentRange)}"`);
    }
    if (probe.received !== length) throw new Error(`expected ${length} bytes, got ${probe.received}`);
    if (probe.contentError) throw new Error(probe.contentError);
    bytes += probe.received;
  });
  const totalMs = performance.now() - t0;
  return { count, totalMs, perItemMs: totalMs / count, bytes, note: `statuses ${[...statuses].join(',')}` };
}

async function ipcRandomRanges(relPath: string, fileSize: number, length: number, count: number, concurrency: number, seed: number): Promise<TimingResult> {
  const starts = randomStarts(fileSize, length, count, seed);
  let bytes = 0;
  const t0 = performance.now();
  await mapLimit(starts, concurrency, async (start) => {
    const data = await window.pt.readRange(relPath, start, length);
    if (data.byteLength !== length) throw new Error(`expected ${length} bytes, got ${data.byteLength}`);
    const bad = verifyPattern(data, start);
    if (bad) throw new Error(bad);
    bytes += data.byteLength;
  });
  const totalMs = performance.now() - t0;
  return { count, totalMs, perItemMs: totalMs / count, bytes };
}

function randomStarts(fileSize: number, length: number, count: number, seed: number): number[] {
  // mulberry32: deterministic, so every transport is asked for the same ranges
  let a = seed >>> 0;
  const rnd = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: count }, () => Math.floor(rnd() * (fileSize - length)));
}

/** Sends `count` ArrayBuffers of `size` bytes to the main process, which writes each to disk. */
async function ipcWriteMany(prefix: string, count: number, size: number, concurrency: number): Promise<TimingResult> {
  const buffers: ArrayBuffer[] = [];
  for (let i = 0; i < count; i++) {
    const u8 = new Uint8Array(size);
    // cheap, deterministic, incompressible-looking content; first 4 bytes carry the index
    let x = (i + 1) * 2654435761;
    for (let j = 0; j < size; j++) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      u8[j] = x >>> 24;
    }
    new DataView(u8.buffer).setUint32(0, i, true);
    buffers.push(u8.buffer);
  }
  let bytes = 0;
  const t0 = performance.now();
  await mapLimit(buffers, concurrency, async (buffer, i) => {
    const written = await window.pt.writeFile(`${prefix}/${String(i).padStart(4, '0')}.bin`, buffer);
    bytes += written; // not "bytes += await ...": that reads `bytes` before the await and loses updates
  });
  const totalMs = performance.now() - t0;
  return { count, totalMs, perItemMs: totalMs / count, bytes, note: `${((bytes / 1048576 / totalMs) * 1000).toFixed(1)} MB/s` };
}

export interface SpikeApi {
  runChecks(): Promise<CheckResult[]>;
  violations(): CspViolation[];
  fetchAndDecode: typeof fetchAndDecode;
  ipcAndDecode: typeof ipcAndDecode;
  fetchRange: typeof fetchRange;
  fetchRandomRanges: typeof fetchRandomRanges;
  ipcRandomRanges: typeof ipcRandomRanges;
  ipcWriteMany: typeof ipcWriteMany;
}

export function installSpikeApi(getCanvas: () => HTMLCanvasElement | null): SpikeApi {
  const api: SpikeApi = {
    runChecks: () => runChecks(getCanvas()),
    violations: () => violations.slice(),
    fetchAndDecode,
    ipcAndDecode,
    fetchRange,
    fetchRandomRanges,
    ipcRandomRanges,
    ipcWriteMany,
  };
  window.__spike = api;
  return api;
}
