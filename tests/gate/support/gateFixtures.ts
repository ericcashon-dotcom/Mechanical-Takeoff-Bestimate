/**
 * What every gate spec needs: the program started from the gate's build, a project whose
 * `sources` folder holds the test drawings (so that they are read over ptk://, as the
 * product reads a drawing), the gate's page loaded in the program's own window, and a place
 * to write down what was measured.
 *
 * docs/dev-notes.md, "The Stage 1a gate", says how the pieces fit.
 */
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fixturesDir, tmpDir } from '../../../scripts/paths.mjs';
import type { IpcReply } from '../../../src/shared/ipc';
import { createProject, expect, test } from '../../e2e/support/fixtures';
import type { AppUnderTest } from '../../e2e/support/fixtures';
import { halfFor, measureMarks } from '../../support/marks';
import type { MarkMeasurement } from '../../support/marks';
import type { GateApi, GreyWindow, OpName, Ops } from '../page/protocol';
import type {} from '../page/main';

export { expect, test };

/** One point of a truth file. */
export interface TruthPoint {
  readonly name: string;
  readonly xFrac: number;
  readonly yFrac: number;
  readonly xPx?: number;
  readonly yPx?: number;
}
/** The fields of a truth page the gate reads (tools/fixtures/README.md describes them all). */
export interface TruthPage {
  readonly index: number;
  readonly pageLabel?: string | null;
  readonly rotate?: number;
  readonly displayedSizePt?: readonly [number, number];
  readonly image: { readonly widthPx: number; readonly heightPx: number; readonly dpi: number } | null;
  readonly verifyDpi?: number;
  readonly markClearRadiusPx: number;
  readonly points: readonly TruthPoint[];
}
export interface Truth {
  readonly pages: readonly TruthPage[];
}

function fixtureFile(name: string): string {
  const file = path.join(fixturesDir, name);
  if (!fs.existsSync(file)) throw new Error(`fixture missing: ${file}. Run: npm run fixtures`);
  return file;
}

export function loadTruth(name: string): Truth {
  return JSON.parse(fs.readFileSync(fixtureFile(`${name}.truth.json`), 'utf8')) as Truth;
}

/** What the main process saw of one request (scheme, address, status). */
export interface SeenRequest {
  readonly url: string;
  readonly status: number;
  readonly error: string;
}

export interface Gate {
  readonly app: AppUnderTest;
  readonly page: Page;
  /** Copies a fixture into the project's `sources` folder (once) and returns its ptk:// address. */
  source(fixtureName: string): string;
  /** A 1 x 1 PNG in the project's `thumbs` folder, as a ptk:// address. */
  thumb(): string;
  /** Loads a page of the gate in the program's window: "index.html" or "viewer.html", with a query. */
  open(file: 'index.html' | 'viewer.html', query?: string): Promise<void>;
  /** Sets the size of the window's content, in CSS pixels. */
  resize(width: number, height: number): Promise<void>;
  /** Runs an operation in a raster worker of the gate page (or on its main thread: "main"). */
  call<K extends OpName>(where: string, op: K, args: Ops[K][0]): Promise<Ops[K][1]>;
  startWorker(name: string): Promise<void>;
  /** Every request the main process has seen complete or fail since the last call. */
  takeRequests(): Promise<SeenRequest[]>;
}

const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/**
 * Attaches to the running program: makes the gate's project if the library is empty, and
 * starts recording requests in the main process. Call it again after `app.relaunch()`.
 */
export async function attach(app: AppUnderTest): Promise<Gate> {
  const { storage, electronApp } = app;
  if (storage === null || electronApp === null) throw new Error('the gate runs on the Electron backend only');
  // The policy checks of the gate provoke violations on purpose; Chromium reports each on the console.
  app.allowConsoleError(/Content Security Policy|Refused to|Failed to load resource|net::ERR|violates the following/i);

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
    await createProject(app, 'Gate');
    listed = await list();
  }
  const project = listed[0];
  if (project === undefined) throw new Error('no project');
  const folder = path.join(storage.libraryDir, project.folderName);
  fs.mkdirSync(path.join(folder, 'sources'), { recursive: true });
  fs.mkdirSync(path.join(folder, 'thumbs'), { recursive: true });

  // A source id is 12 characters of the id alphabet; the gate derives one from the fixture's
  // position in its own list, so the same fixture keeps its address.
  const ids = new Map<string, string>();
  const source = (fixtureName: string): string => {
    let id = ids.get(fixtureName);
    const ext = path.extname(fixtureName).toLowerCase();
    if (id === undefined) {
      let n = ids.size + 1;
      id = '';
      for (let i = 0; i < 12; i++) {
        id = (ID_ALPHABET[n % 32] ?? '0') + id;
        n = Math.floor(n / 32);
      }
      ids.set(fixtureName, id);
    }
    const target = path.join(folder, 'sources', `${id}${ext}`);
    if (!fs.existsSync(target)) fs.copyFileSync(fixtureFile(fixtureName), target);
    return `ptk://project/${project.handle}/sources/${id}${ext}`;
  };
  const thumb = (): string => {
    const id = 'gatethumb000';
    const target = path.join(folder, 'thumbs', `${id}.png`);
    // The smallest PNG: one white pixel.
    if (!fs.existsSync(target)) fs.writeFileSync(target, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP6DwABBAEAGOpD2wAAAABJRU5ErkJggg==', 'base64'));
    return `ptk://project/${project.handle}/thumbs/${id}.png`;
  };

  await electronApp.evaluate(({ session }) => {
    const g = globalThis as unknown as { __gateRequests?: { url: string; status: number; error: string }[] };
    if (g.__gateRequests !== undefined) return;
    const seen: { url: string; status: number; error: string }[] = [];
    g.__gateRequests = seen;
    session.defaultSession.webRequest.onCompleted((details) => {
      seen.push({ url: details.url, status: details.statusCode, error: '' });
    });
    session.defaultSession.webRequest.onErrorOccurred((details) => {
      seen.push({ url: details.url, status: 0, error: details.error });
    });
  });

  const gate: Gate = {
    app,
    get page() {
      return app.page;
    },
    source,
    thumb,
    open: async (file, query = '') => {
      const url = `app://renderer/gate/${file}${query === '' ? '' : `?${query}`}`;
      // Main loads it: the page itself may not navigate (will-navigate is refused).
      await electronApp.evaluate(async ({ BrowserWindow }, target) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win === undefined) throw new Error('no window');
        await win.loadURL(target);
      }, url);
      if (file === 'index.html') {
        await app.page.waitForFunction(() => window.gate !== undefined, undefined, { timeout: 60_000 });
      } else {
        await app.page.waitForFunction(() => window.__boot !== undefined || window.__bootError !== undefined, undefined, { timeout: 300_000 });
        const error = await app.page.evaluate(() => window.__bootError);
        if (error !== undefined) throw new Error(`the viewer page did not start: ${error}`);
        await app.page.evaluate(() => window.V?.idle());
      }
    },
    resize: async (width, height) => {
      await electronApp.evaluate(
        ({ BrowserWindow }, size) => {
          const win = BrowserWindow.getAllWindows()[0];
          if (win === undefined) throw new Error('no window');
          // The program's own minimum is larger than the square view one check needs.
          win.setMinimumSize(320, 240);
          win.setContentSize(size.width, size.height);
        },
        { width, height },
      );
      await expect.poll(() => app.page.evaluate(() => [window.innerWidth, window.innerHeight]), { timeout: 15_000 }).toEqual([width, height]);
    },
    call: (where, op, args) =>
      app.page.evaluate(
        async ([w, o, a]) => {
          const api: GateApi | undefined = window.gate;
          if (api === undefined) throw new Error('the gate page is not loaded');
          return api.call(w, o, a as never) as Promise<unknown>;
        },
        [where, op, args] as const,
      ) as Promise<Ops[typeof op][1]>,
    startWorker: (name) =>
      app.page.evaluate(async (n) => {
        if (window.gate === undefined) throw new Error('the gate page is not loaded');
        await window.gate.startWorker(n);
      }, name),
    takeRequests: () =>
      electronApp.evaluate(() => {
        const g = globalThis as unknown as { __gateRequests?: { url: string; status: number; error: string }[] };
        return (g.__gateRequests ?? []).splice(0);
      }),
  };
  return gate;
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
export { halfFor };

/** Where the gate writes what it measured: `<tmp>/results/` (with `npm run gate`, tmp/gate/results/). */
export function resultsDir(): string {
  const dir = path.join(tmpDir, 'results');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Writes down what a check measured: `summary` is what `npm run gate` prints at the end, one
 * line per fact; `data` is everything. Called BEFORE the expectations, so that a failed
 * check leaves its numbers behind.
 */
export function record(name: string, summary: readonly string[], data: unknown): void {
  fs.writeFileSync(path.join(resultsDir(), `${name}.json`), `${JSON.stringify({ check: name, summary, data }, null, 1)}\n`);
  for (const line of summary) console.log(`[gate] ${name}: ${line}`);
}

/** Median of a list (the middle value; the upper of two). */
export function median(values: readonly number[]): number {
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

export function versions(app: AppUnderTest): Promise<{ electron: string; chrome: string }> {
  if (app.electronApp === null) throw new Error('not Electron');
  return app.electronApp.evaluate(() => ({ electron: process.versions.electron ?? '', chrome: process.versions.chrome ?? '' }));
}
