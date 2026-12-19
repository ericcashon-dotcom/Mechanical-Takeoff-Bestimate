/**
 * The canvas tests' page: puts `window.canvasTest` there for tests/canvas/*.spec.ts. Loaded
 * from app://renderer/canvas/index.html inside the pinned Electron, so the raster pipeline
 * of src/raster runs here exactly as in the product: its worker and pdf.js's files come
 * from app:// under the program's real Content-Security-Policy, and drawings are read over
 * ptk:// by byte ranges. Only the Platform is the tests' own (testPlatform.ts).
 */
import { createIdGenerator } from '../../../src/core/index';
import type { Bounds, Sheet, Source, TileCoord } from '../../../src/core/index';
import type { PickedFile, ProjectHandle } from '../../../src/platform/types';
import { createRasterService } from '../../../src/raster/api';
import type { FileImportResult, ImportProgress, RasterService, RasterStatus, SheetRasterHandle } from '../../../src/raster/api';
import type { CanvasTestApi, GreyWindow, HandleEvent, HandleReport, ImportReport, InitOptions, MonitorResult, SheetFacts, TileStoreReport, WindowsResult } from './protocol';
import hookedWorkerUrl from './hookedWorker?worker&url';
import stuckWorkerUrl from './stuckWorker?worker&url';
import { TestStore, makeTestPlatform } from './testPlatform';
import type { Host } from './testPlatform';

declare global {
  interface Window {
    canvasTest?: CanvasTestApi;
    /** Put there by the test process (Playwright `exposeFunction`). */
    __canvasHost?: Host;
  }
}

const TILE = 512;

interface Opened {
  readonly handle: SheetRasterHandle;
  readonly t0: number;
  readonly events: HandleEvent[];
  readonly listeners: Set<() => void>;
  settledMs: number | null;
}

interface State {
  readonly options: InitOptions;
  readonly store: TestStore;
  readonly service: RasterService;
  readonly project: ProjectHandle;
  readonly sheets: Map<string, { sheet: Sheet; source: Source }>;
  readonly handles: Opened[];
  running: Promise<ImportReport> | null;
  /** The import started last: pages reported, whether it ended, and who waits for a page. */
  importPages: number;
  importEnded: boolean;
  readonly importWaiters: Set<() => void>;
}

let state: State | null = null;

function need(): State {
  if (state === null) throw new Error('canvasTest.init was not called');
  return state;
}

function opened(index: number): Opened {
  const found = need().handles[index];
  if (found === undefined) throw new Error(`no handle ${String(index)}`);
  return found;
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function facts(sheet: Sheet, source: Source): SheetFacts {
  return {
    id: sheet.id,
    name: sheet.name,
    sourceId: source.id,
    sourceFile: source.file,
    sourceByteLength: source.byteLength,
    pageCount: source.pageCount,
    pageIndex: sheet.source.pageIndex,
    widthPx: sheet.raster.widthPx,
    heightPx: sheet.raster.heightPx,
    pxPerInch: sheet.raster.pxPerInch,
    pxPerPoint: sheet.raster.pxPerPoint,
    pdfPage: sheet.raster.pdfPage,
  };
}

function allTiles(handle: SheetRasterHandle): TileCoord[] {
  const out: TileCoord[] = [];
  for (const lv of handle.pyramid().levels) {
    for (let row = 0; row < lv.rows; row++) for (let col = 0; col < lv.cols; col++) out.push({ level: lv.level, col, row });
  }
  return out;
}

function tileCounts(handle: SheetRasterHandle): { final: number; provisional: number; missing: number } {
  const counts = { final: 0, provisional: 0, missing: 0 };
  for (const coord of allTiles(handle)) counts[handle.has(coord)]++;
  return counts;
}

/** The job is at rest: every tile final, or a status that ends the job. */
function atRest(o: Opened): boolean {
  const status = o.handle.status();
  if (status.kind === 'failed' || status.kind === 'source-missing' || status.kind === 'source-unreadable' || status.kind === 'program-damaged') return true;
  if (status.kind === 'rendering') return false;
  const counts = tileCounts(o.handle);
  return counts.provisional === 0 && counts.missing === 0;
}

function report(o: Opened): HandleReport {
  const info = o.handle.pyramid();
  return {
    sheetId: o.handle.sheetId,
    status: o.handle.status(),
    pyramid: { maxLevel: info.maxLevel, levels: info.levels.map((lv) => ({ width: lv.width, height: lv.height, cols: lv.cols, rows: lv.rows })) },
    notes: o.handle.notes(),
    events: o.events.slice(),
    tiles: tileCounts(o.handle),
    settledMs: o.settledMs,
  };
}

/** Waits, on the handle's own change events, until `done` holds. */
function when(o: Opened, done: () => boolean): Promise<void> {
  return new Promise<void>((resolve) => {
    const check = (): void => {
      if (!done()) return;
      o.listeners.delete(check);
      resolve();
    };
    o.listeners.add(check);
    check();
  });
}

async function runImport(names: readonly string[], stopAfterPages: number | undefined): Promise<ImportReport> {
  const s = need();
  const host = window.__canvasHost;
  if (host === undefined) throw new Error('the test process has not installed its host function');
  const picked: PickedFile[] = names.map((name) => ({ token: name, name, byteLength: 0 }));
  const progress: ImportProgress[] = [];
  const onFile: string[] = [];
  const sheets: SheetFacts[] = [];
  const controller = new AbortController();
  let pages = 0;
  const t0 = performance.now();
  const results = await s.service.importFiles(
    s.project,
    picked,
    createIdGenerator(),
    (p) => {
      progress.push(p);
      if (p.page > 0) {
        pages++;
        s.importPages = pages;
        for (const waiter of [...s.importWaiters]) waiter();
      }
      if (stopAfterPages !== undefined && pages >= stopAfterPages) controller.abort();
    },
    (r: FileImportResult) => {
      onFile.push(r.outcome);
      if (r.outcome !== 'imported') return;
      // What the caller of importFiles does with the command: here, keep the records.
      const source = r.command.sources[0];
      if (source === undefined) throw new Error('an import command without a source');
      for (const added of r.command.sheets) {
        const sheet: Sheet = { id: added.id, name: added.name, source: added.source, raster: added.raster, rotation: 0, calibration: null, nextRunNumber: 1 };
        s.sheets.set(sheet.id, { sheet, source });
        sheets.push(facts(sheet, source));
      }
    },
    controller.signal,
  );
  return { results, onFile, progress, sheets, ms: performance.now() - t0 };
}

// ---- main-thread responsiveness monitor (the Stage 1a gate's, tests/gate/page/main.ts) ---------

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
      framesOver50ms: g.filter((v) => v > 50).length,
      longTasks: lg.length,
      longTaskMaxMs: r(lg.at(-1) ?? 0),
      longTaskTotalMs: r(lg.reduce((p, v) => p + v, 0)),
      timerLagMaxMs: r(l.at(-1) ?? 0),
    };
  },
};

// ---- pictures ------------------------------------------------------------------------------------

async function turnedPng(bytes: ArrayBuffer, op: 'turn180' | 'mirror'): Promise<ArrayBuffer> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('no 2D context');
  ctx.imageSmoothingEnabled = false;
  if (op === 'turn180') {
    ctx.translate(bitmap.width, bitmap.height);
    ctx.scale(-1, -1);
  } else {
    ctx.translate(bitmap.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

/** Grey windows round points, composed from the handle's own tiles (decode, draw, read). */
async function windowsFrom(handle: SheetRasterHandle, level: number, points: readonly (readonly [number, number])[], half: number): Promise<WindowsResult> {
  const n = 2 * half + 1;
  const canvas = new OffscreenCanvas(n, n);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx === null) throw new Error('no 2D context');
  const never = new AbortController().signal;
  // The points of a sheet are spread over it; a few tiles are kept decoded at a time.
  const cache = new Map<string, ImageBitmap | null>();
  let missingTiles = 0;
  const states = { final: 0, provisional: 0 };
  const bitmap = async (col: number, row: number): Promise<ImageBitmap | null> => {
    const key = `${String(col)},${String(row)}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const coord = { level, col, row };
    const state = handle.has(coord);
    const bm = state === 'missing' ? null : await handle.getTile(coord, never);
    if (bm === null) missingTiles++;
    else states[state === 'provisional' ? 'provisional' : 'final']++;
    cache.set(key, bm);
    if (cache.size > 24) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined && oldest !== key) {
        cache.get(oldest)?.close();
        cache.delete(oldest);
      }
    }
    return bm;
  };
  const wins: GreyWindow[] = [];
  let straddle = 0;
  for (const [x, y] of points) {
    const x0 = Math.floor(x) - half;
    const y0 = Math.floor(y) - half;
    // Magenta where no tile covers: a missing tile cannot pass for paper.
    ctx.fillStyle = '#f0f';
    ctx.fillRect(0, 0, n, n);
    const tx0 = Math.floor(x0 / TILE);
    const tx1 = Math.floor((x0 + n - 1) / TILE);
    const ty0 = Math.floor(y0 / TILE);
    const ty1 = Math.floor((y0 + n - 1) / TILE);
    if (tx0 !== tx1 || ty0 !== ty1) straddle++;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        if (tx < 0 || ty < 0) continue;
        const bm = await bitmap(tx, ty);
        if (bm !== null) ctx.drawImage(bm, tx * TILE - x0, ty * TILE - y0);
      }
    }
    const d = ctx.getImageData(0, 0, n, n).data;
    const g = new Uint8Array(n * n);
    for (let i = 0; i < n * n; i++) g[i] = Math.round(0.299 * (d[4 * i] ?? 0) + 0.587 * (d[4 * i + 1] ?? 0) + 0.114 * (d[4 * i + 2] ?? 0));
    wins.push([x0, y0, b64(g)]);
  }
  for (const bm of cache.values()) bm?.close();
  return { wins, straddle, missingTiles, states };
}

// ---- the API ---------------------------------------------------------------------------------------

const api: CanvasTestApi = {
  init: (options: InitOptions) => {
    const host = window.__canvasHost;
    if (host === undefined) throw new Error('the test process has not installed its host function');
    const previous = options.keep === true ? state : null;
    const store = previous?.store ?? new TestStore();
    const platform = makeTestPlatform(store, { sourceMode: options.sourceMode ?? 'url', host });
    const service = createRasterService(platform, {
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.worker === 'stuck' ? { workerUrl: new URL(stuckWorkerUrl, import.meta.url) } : {}),
      ...(options.worker === 'blank-blocks' ? { workerUrl: new URL(`${hookedWorkerUrl}#blank`, import.meta.url) } : {}),
      ...(options.worker === 'transparent-blocks' ? { workerUrl: new URL(`${hookedWorkerUrl}#transparent`, import.meta.url) } : {}),
    });
    state = { options, store, service, project: options.handle as ProjectHandle, sheets: previous?.sheets ?? new Map<string, { sheet: Sheet; source: Source }>(), handles: [], running: null, importPages: 0, importEnded: false, importWaiters: new Set() };
    return Promise.resolve();
  },
  selfTest: () => need().service.selfTest(),
  importFixtures: (names, options) => runImport(names, options?.stopAfterPages),
  importStart: (names) => {
    const s = need();
    s.importPages = 0;
    s.importEnded = false;
    s.running = runImport(names, undefined).finally(() => {
      s.importEnded = true;
      for (const waiter of [...s.importWaiters]) waiter();
    });
    // The report is asked for later; a failure is reported then.
    s.running.catch(() => undefined);
    return Promise.resolve();
  },
  importReachedPage: (page) => {
    const s = need();
    return new Promise<void>((resolve, reject) => {
      const check = (): void => {
        if (s.importPages >= page) {
          s.importWaiters.delete(check);
          resolve();
        } else if (s.importEnded) {
          s.importWaiters.delete(check);
          reject(new Error(`the import ended after ${String(s.importPages)} pages, before page ${String(page)}`));
        }
      };
      s.importWaiters.add(check);
      check();
    });
  },
  importSoFar: () => Promise.resolve({ pages: need().importPages, ended: need().importEnded }),
  adoptSheets: (sheets) => {
    const s = need();
    for (const f of sheets) {
      if (f.pxPerPoint === null || f.pdfPage === null) throw new Error('only PDF sheets can be adopted');
      const source: Source = { id: f.sourceId, kind: 'pdf', file: f.sourceFile, originalName: f.name, byteLength: f.sourceByteLength, sha256: '0'.repeat(64), pageCount: f.pageCount, importedAt: new Date().toISOString() };
      const sheet: Sheet = {
        id: f.id,
        name: f.name,
        source: { sourceId: f.sourceId, pageIndex: f.pageIndex },
        raster: { widthPx: f.widthPx, heightPx: f.heightPx, pxPerInch: f.pxPerInch, pxPerPoint: f.pxPerPoint, orientationTag: null, orientationApplied: false, pdfPage: f.pdfPage },
        rotation: 0,
        calibration: null,
        nextRunNumber: 1,
      };
      s.sheets.set(sheet.id, { sheet, source });
    }
    return Promise.resolve();
  },
  importResult: () => {
    const running = need().running;
    if (running === null) throw new Error('no import was started');
    return running;
  },
  patchSheet: (sheetId, patch) => {
    const s = need();
    const entry = s.sheets.get(sheetId);
    if (entry === undefined) throw new Error(`no sheet ${sheetId}`);
    const raster = entry.sheet.raster;
    const pdfPage = raster.pdfPage !== null && patch.view !== undefined ? { ...raster.pdfPage, view: patch.view } : raster.pdfPage;
    const sheet: Sheet = { ...entry.sheet, raster: { ...raster, widthPx: patch.widthPx ?? raster.widthPx, heightPx: patch.heightPx ?? raster.heightPx, pdfPage } };
    const source: Source = patch.sourceFile !== undefined ? { ...entry.source, file: patch.sourceFile } : entry.source;
    s.sheets.set(sheetId, { sheet, source });
    return Promise.resolve();
  },
  open: (sheetId, view?: Bounds) => {
    const s = need();
    const entry = s.sheets.get(sheetId);
    if (entry === undefined) throw new Error(`no sheet ${sheetId}`);
    const handle = s.service.openSheet(s.project, s.options.projectId, entry.sheet, entry.source);
    const o: Opened = { handle, t0: performance.now(), events: [], listeners: new Set(), settledMs: null };
    if (view !== undefined) handle.prioritize(view);
    handle.onChange((change: { tiles?: readonly TileCoord[]; status?: RasterStatus }) => {
      o.events.push({
        t: Math.round(performance.now() - o.t0),
        ...(change.status !== undefined ? { status: change.status } : {}),
        ...(change.tiles !== undefined ? { tileLevels: change.tiles.map((t) => t.level) } : {}),
      });
      if (o.settledMs === null && atRest(o)) o.settledMs = Math.round(performance.now() - o.t0);
      for (const listener of [...o.listeners]) listener();
    });
    s.handles.push(o);
    return Promise.resolve(s.handles.length - 1);
  },
  settle: async (index) => {
    const o = opened(index);
    await when(o, () => atRest(o));
    o.settledMs ??= Math.round(performance.now() - o.t0);
    return report(o);
  },
  firstSign: async (index) => {
    const o = opened(index);
    await when(o, () => o.handle.status().kind !== 'rendering' || o.events.some((e) => e.tileLevels !== undefined));
    return report(o);
  },
  until: async (index, what) => {
    const o = opened(index);
    await when(o, () => (what === 'block' ? o.events.some((e) => e.tileLevels?.includes(0) === true) : o.handle.status().kind === 'rendering'));
    return report(o);
  },
  report: (index) => Promise.resolve(report(opened(index))),
  prioritize: (index, view) => {
    opened(index).handle.prioritize(view);
    return Promise.resolve();
  },
  closeHandle: (index) => {
    opened(index).handle.close();
    return Promise.resolve();
  },
  windows: (index, level, points, half) => windowsFrom(opened(index).handle, level, points, half),
  tileSize: async (index, coord) => {
    const bm = await opened(index).handle.getTile(coord, new AbortController().signal);
    if (bm === null) return null;
    const size = { width: bm.width, height: bm.height };
    bm.close();
    return size;
  },
  thumbnail: async (index) => {
    const got = await opened(index).handle.getThumbnail();
    if (got === null) return null;
    const out = { level: got.level, width: got.bitmap.width, height: got.bitmap.height };
    got.bitmap.close();
    return out;
  },
  thumbOp: async (sheetId, op) => {
    const s = need();
    const bytes = s.store.thumbs.get(sheetId);
    if (bytes === undefined) throw new Error(`no stored thumbnail for ${sheetId}`);
    if (op === 'delete') s.store.thumbs.delete(sheetId);
    else s.store.thumbs.set(sheetId, await turnedPng(bytes, op));
  },
  clearTiles: () => {
    need().store.sets.clear();
    return Promise.resolve();
  },
  spoilTile: (index, coord) => {
    const s = need();
    const prefix = `${String(coord.level)}/${String(coord.col)}_${String(coord.row)}.`;
    let spoiled = 0;
    for (const set of s.store.sets.values()) {
      if (set.key.sheetId !== opened(index).handle.sheetId) continue;
      for (const name of set.files.keys()) {
        if (name.startsWith(prefix)) {
          set.files.set(name, new TextEncoder().encode('this is not a picture').buffer);
          spoiled++;
        }
      }
    }
    if (spoiled === 0) throw new Error(`no stored tile ${prefix}*`);
    return Promise.resolve();
  },
  store: () => {
    const s = need();
    const out: TileStoreReport = {
      writes: s.store.writes.slice(),
      reads: s.store.reads,
      indexCalls: s.store.indexCalls,
      clears: s.store.clears,
      sets: [...s.store.sets.values()].map((set) => {
        const manifestBytes = set.files.get('manifest.json');
        let bytes = 0;
        for (const file of set.files.values()) bytes += file.byteLength;
        return { sheetId: set.key.sheetId, recipeId: set.key.recipeId, files: set.files.size, bytes, manifest: manifestBytes === undefined ? null : (JSON.parse(new TextDecoder().decode(manifestBytes)) as unknown) };
      }),
      thumbWrites: Object.fromEntries(s.store.thumbWrites),
    };
    return Promise.resolve(out);
  },
  monitorStart: () => {
    monitor.start();
    return Promise.resolve();
  },
  monitorStop: () => Promise.resolve(monitor.stop()),
  logs: () => Promise.resolve(need().store.logs.slice()),
};

window.canvasTest = api;
const status = document.getElementById('status');
if (status !== null) status.textContent = 'ready';
