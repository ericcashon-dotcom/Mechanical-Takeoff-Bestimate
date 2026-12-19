/**
 * What every canvas spec needs: the program started from the tests' build, a project whose
 * real `sources` folder receives the test drawings (so that they are read over ptk://, as
 * the product reads a drawing), the tests' page loaded in the program's own window, and a
 * place to write down what was measured.
 *
 * The page (tests/canvas/page) runs the raster pipeline of src/raster on a small Platform of
 * its own. Its `sources.add` and `sources.discard` are done HERE, in the test process: the
 * copy into the project folder, and naming the type from the first bytes, as main does
 * (docs/ARCHITECTURE.md 8.9).
 */
import type { Page } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { built, fixturesDir, tmpDir } from '../../../scripts/paths.mjs';
import type { IpcReply } from '../../../src/shared/ipc';
import { createProject, expect, test } from '../../e2e/support/fixtures';
import type { AppUnderTest } from '../../e2e/support/fixtures';
import { halfFor, measureMarks } from '../../support/marks';
import type { MarkMeasurement } from '../../support/marks';
import type { CanvasTestApi, GreyWindow, HandleReport, InitOptions, SheetFacts } from '../page/protocol';
import type {} from '../page/main';

export { expect, halfFor, test };
export type { AppUnderTest, HandleReport, MarkMeasurement, SheetFacts };

/** One point of a truth file. */
export interface TruthPoint {
  readonly name: string;
  readonly xFrac: number;
  readonly yFrac: number;
}
/** The fields of a truth page the tests read (tools/fixtures/README.md describes them all). */
export interface TruthPage {
  readonly index: number;
  readonly pageLabel?: string | null;
  readonly rotate?: number;
  readonly blank?: boolean;
  readonly displayedSizePt?: readonly [number, number];
  readonly image: { readonly widthPx: number; readonly heightPx: number; readonly dpi: number } | null;
  readonly verifyDpi?: number;
  readonly markClearRadiusPx: number;
  readonly points: readonly TruthPoint[];
}
export interface Truth {
  readonly pages: readonly TruthPage[];
}

export function fixtureFile(name: string): string {
  const file = path.join(fixturesDir, name);
  if (!fs.existsSync(file)) throw new Error(`fixture missing: ${file}. Run: npm run fixtures (or set PTK_FIXTURES_DIR)`);
  return file;
}

export function loadTruth(name: string): Truth {
  return JSON.parse(fs.readFileSync(fixtureFile(`${name}.truth.json`), 'utf8')) as Truth;
}

/** What the main process saw of one request (address, status). */
export interface SeenRequest {
  readonly url: string;
  readonly status: number;
  readonly error: string;
}

export interface Canvas {
  readonly app: AppUnderTest;
  readonly page: Page;
  /** The project's handle in this run of the program. */
  readonly handle: string;
  /** The project's `sources` folder. */
  readonly sourcesDir: string;
  /** What the page's `sources.add` and `sources.discard` asked for, in order. */
  readonly hostCalls: { readonly op: string; readonly name: string; readonly file: string }[];
  /** Loads the tests' page afresh and starts a raster service in it. */
  start(options?: Omit<InitOptions, 'handle' | 'projectId'>): Promise<void>;
  /** Calls a function of the page's API (tests/canvas/page/protocol.ts). */
  call<K extends keyof CanvasTestApi>(method: K, ...args: Parameters<CanvasTestApi[K]>): Promise<Awaited<ReturnType<CanvasTestApi[K]>>>;
  /** Every request the main process has seen complete or fail since the last call. */
  takeRequests(): Promise<SeenRequest[]>;
}

/** The id the tests' tile sets carry as their project. */
export const PROJECT_ID = 'CanvasTest01';

/** The folder of the pdf.js decoders in the build under test, and where a test puts it to withhold it. */
export const wasmDir = path.join(built.rendererDir, 'pdfjs', 'wasm');
export const wasmWithheldDir = path.join(built.rendererDir, 'pdfjs', 'wasm.withheld');

/**
 * A test drawing named with this prefix is copied into the project with the data of its
 * scanned image damaged (8.12, warning capture): the file is still a sound PDF, and its one
 * image no longer decodes.
 */
export const DAMAGED_PREFIX = 'damaged-image:';

/** The bytes of a PDF with the first 256 bytes of its largest stream overwritten (same length, so no offset moves). */
export function damagedImageData(pdf: Uint8Array): Buffer {
  const bytes = Buffer.from(pdf);
  let best: { start: number; end: number } | null = null;
  for (let at = bytes.indexOf('stream'); at !== -1; at = bytes.indexOf('stream', at + 1)) {
    if (bytes.subarray(at - 3, at).toString('latin1') === 'end') continue;
    let start = at + 'stream'.length;
    if (bytes[start] === 0x0d) start++;
    if (bytes[start] === 0x0a) start++;
    const end = bytes.indexOf('endstream', start);
    if (end === -1) break;
    if (best === null || end - start > best.end - best.start) best = { start, end };
    at = end;
  }
  if (best === null || best.end - best.start < 1024) throw new Error('the drawing has no stream large enough to damage');
  for (let i = 0; i < 256; i++) bytes[best.start + i] = (i * 37 + 11) & 0xff;
  return bytes;
}

/** Puts the decoder folder back if a test that withheld it was cut short. */
export function restoreWasm(): void {
  if (fs.existsSync(wasmWithheldDir) && !fs.existsSync(wasmDir)) fs.renameSync(wasmWithheldDir, wasmDir);
}

/**
 * Attaches to the running program: makes the tests' project if the library is empty,
 * installs the host side of the page's Platform, and starts recording requests in the main
 * process. Call it again after `app.relaunch()`.
 */
export async function attach(app: AppUnderTest): Promise<Canvas> {
  const { storage, electronApp } = app;
  if (storage === null || electronApp === null) throw new Error('the canvas tests run on the Electron backend only');

  const list = async (): Promise<{ handle: string; folderName: string }[]> => {
    const reply = await app.page.evaluate(async () => {
      const native = (window as unknown as { ptkNative: { libraryList(): Promise<unknown> } }).ptkNative;
      return native.libraryList();
    });
    const typed = reply as IpcReply<{ handle: string; folderName: string }[]>;
    if (typed.kind !== 'value') throw new Error('library.list failed');
    return typed.value;
  };
  let listed = await list();
  if (listed.length === 0) {
    await createProject(app, 'Canvas tests');
    listed = await list();
  }
  const project = listed[0];
  if (project === undefined) throw new Error('no project');
  const sourcesDir = path.join(storage.libraryDir, project.folderName, 'sources');
  fs.mkdirSync(sourcesDir, { recursive: true });

  const hostCalls: { op: string; name: string; file: string }[] = [];
  // The page's `sources.add` and `sources.discard` (tests/canvas/page/testPlatform.ts).
  await app.page.exposeFunction('__canvasHost', (op: string, _handle: string, name: string, sourceId: string): unknown => {
    if (op === 'add') {
      const damage = name.startsWith(DAMAGED_PREFIX);
      const from = path.join(fixturesDir, damage ? name.slice(DAMAGED_PREFIX.length) : name);
      if (!fs.existsSync(from)) {
        hostCalls.push({ op: 'add-failed', name, file: '' });
        return { ok: false, reason: 'could-not-copy', detail: 'The file was not found.' };
      }
      const bytes = damage ? damagedImageData(fs.readFileSync(from)) : fs.readFileSync(from);
      // The type is named from the first bytes, never from the name (8.9).
      if (!bytes.subarray(0, 1024).includes('%PDF-')) {
        hostCalls.push({ op: 'add-refused', name, file: '' });
        return { ok: false, reason: 'unsupported', detail: 'The first bytes are not those of a PDF.' };
      }
      const file = `${sourceId}.pdf`;
      fs.writeFileSync(path.join(sourcesDir, file), bytes);
      hostCalls.push({ op: 'add', name, file });
      return { ok: true, file, kind: 'pdf', byteLength: bytes.byteLength, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
    }
    if (op === 'discard') {
      // `name` is the file inside sources\ here; only a copy this run made is removed.
      if (!hostCalls.some((c) => c.op === 'add' && c.file === name)) throw new Error(`discard of a file this run did not add: ${name}`);
      fs.rmSync(path.join(sourcesDir, name), { force: true });
      hostCalls.push({ op: 'discard', name, file: name });
      return null;
    }
    throw new Error(`unknown host call ${op}`);
  });

  await electronApp.evaluate(({ session }) => {
    const g = globalThis as unknown as { __canvasRequests?: { url: string; status: number; error: string }[] };
    if (g.__canvasRequests !== undefined) return;
    const seen: { url: string; status: number; error: string }[] = [];
    g.__canvasRequests = seen;
    session.defaultSession.webRequest.onCompleted((details) => {
      seen.push({ url: details.url, status: details.statusCode, error: '' });
    });
    session.defaultSession.webRequest.onErrorOccurred((details) => {
      seen.push({ url: details.url, status: 0, error: details.error });
    });
  });

  const canvas: Canvas = {
    app,
    get page() {
      return app.page;
    },
    handle: project.handle,
    sourcesDir,
    hostCalls,
    start: async (options = {}) => {
      // Main loads it: the page itself may not navigate (will-navigate is refused).
      await electronApp.evaluate(async ({ BrowserWindow }, target) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win === undefined) throw new Error('no window');
        await win.loadURL(target);
      }, 'app://renderer/canvas/index.html');
      await app.page.waitForFunction(() => window.canvasTest !== undefined, undefined, { timeout: 60_000 });
      await app.page.evaluate(
        async (init) => {
          await window.canvasTest?.init(init);
        },
        { ...options, handle: project.handle, projectId: PROJECT_ID },
      );
    },
    call: (method, ...args) =>
      app.page.evaluate(
        async ([m, a]) => {
          const api = window.canvasTest as unknown as Record<string, (...given: unknown[]) => Promise<unknown>> | undefined;
          const fn = api?.[m];
          if (api === undefined || fn === undefined) throw new Error("the canvas tests' page is not loaded");
          return fn(...a);
        },
        [method, args] as const,
      ) as Promise<never>,
    takeRequests: () =>
      electronApp.evaluate(() => {
        const g = globalThis as unknown as { __canvasRequests?: { url: string; status: number; error: string }[] };
        return (g.__canvasRequests ?? []).splice(0);
      }),
  };
  return canvas;
}

const unb64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));

/** Runs the mark finder over windows cut round the truth points. */
export function measureWindows(points: readonly { name: string; x: number; y: number }[], wins: readonly GreyWindow[], clearR: number): MarkMeasurement {
  return measureMarks(
    points.map((p, i) => {
      const win = wins[i];
      if (win === undefined) throw new Error(`no window for ${p.name}`);
      return { name: p.name, x: p.x, y: p.y, x0: win[0], y0: win[1], win: unb64(win[2]) };
    }),
    clearR,
  );
}

/** Where the tests write what they measured: `<tmp>/results/` (with `npm run test:canvas`, tmp/canvas/results/). */
export function resultsDir(): string {
  const dir = path.join(tmpDir, 'results');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Writes down what a test measured: `summary` is what `npm run test:canvas` prints at the
 * end, one line per fact; `data` is everything. Called BEFORE the expectations, so that a
 * failed test leaves its numbers behind.
 */
export function record(name: string, summary: readonly string[], data: unknown): void {
  fs.writeFileSync(path.join(resultsDir(), `${name}.json`), `${JSON.stringify({ check: name, summary, data }, null, 1)}\n`);
  for (const line of summary) console.log(`[canvas] ${name}: ${line}`);
}

/** Median of a list (the middle value; the upper of two). */
export function median(values: readonly number[]): number {
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

/** The level-0 size a truth page must be recorded at (docs/ARCHITECTURE.md 8.4), and its resolution. */
export function expectedLevel0(tp: TruthPage): { width: number; height: number; dpi: number; rule: 'native' | 'default' } {
  if (tp.displayedSizePt === undefined) throw new Error('the truth page has no displayed size');
  const [wPt, hPt] = tp.displayedSizePt;
  if (tp.image !== null && tp.image.dpi <= 400 && tp.image.widthPx * tp.image.heightPx <= 200_000_000) {
    // One image that covers the page: its own pixels, as the page is displayed.
    const turned = ((tp.rotate ?? 0) / 90) % 2 !== 0;
    return { width: turned ? tp.image.heightPx : tp.image.widthPx, height: turned ? tp.image.widthPx : tp.image.heightPx, dpi: tp.image.dpi, rule: 'native' };
  }
  return { width: Math.round((wPt * 300) / 72), height: Math.round((hPt * 300) / 72), dpi: 300, rule: 'default' };
}

/** The clear radius of a truth page's marks, in level-0 pixels. */
export function clearRadius(tp: TruthPage, level0Dpi: number): number {
  const nativeDpi = tp.image !== null ? tp.image.dpi : (tp.verifyDpi ?? 300);
  return (tp.markClearRadiusPx * level0Dpi) / nativeDpi;
}

export interface SheetMeasurement extends MarkMeasurement {
  readonly straddling: number;
  readonly missingTiles: number;
}

/** Measures every truth mark of a page through the level-0 tiles of an open handle. */
export async function measureSheet(canvas: Canvas, handle: number, tp: TruthPage, size: { width: number; height: number }, level0Dpi: number): Promise<SheetMeasurement> {
  const clearR = clearRadius(tp, level0Dpi);
  const half = halfFor(clearR);
  const points = tp.points.map((p) => ({ name: p.name, x: p.xFrac * size.width, y: p.yFrac * size.height }));
  const got = await canvas.call(
    'windows',
    handle,
    0,
    points.map((p) => [p.x, p.y] as const),
    half,
  );
  return { ...measureWindows(points, got.wins, clearR), straddling: got.straddle, missingTiles: got.missingTiles };
}
