import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

export const APP_ROOT = path.resolve(import.meta.dirname, '..', '..');
export const TMP_ROOT = path.join(APP_ROOT, 'tmp', 'e2e');
export const RESULTS_DIR = path.join(APP_ROOT, 'tmp', 'results');
export const FIXTURES_ROOT = path.join(APP_ROOT, 'tmp', 'fixtures');

export type RendererMode = 'app' | 'file' | 'source';

export interface LaunchOptions {
  readonly mode?: RendererMode;
  /** Extra Chromium/Electron command-line switches. */
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly filesRoot?: string;
  readonly writeRoot?: string;
  /** How long to wait for the first window (default 30 s). */
  readonly windowTimeoutMs?: number;
}

export interface Launched {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userDataDir: string;
  /** Everything the Electron process wrote to stderr. */
  readonly stderr: () => string;
  readonly consoleMessages: string[];
  readonly timings: { readonly spawnedAt: number; readonly launchMs: number; readonly windowMs: number; readonly readyMs: number };
  close(): Promise<void>;
}

export function freshDir(prefix: string): string {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(TMP_ROOT, `${prefix}-`));
}

/**
 * Launches the BUILT app (dist/, not a dev server) with Playwright's Electron support.
 * Every launch gets its own empty user-data folder, so tests cannot leak state into each
 * other and the single-instance lock never collides.
 *
 * Note: on Linux Playwright itself adds --no-sandbox (required when running as root).
 */
export async function launchApp(options: LaunchOptions = {}): Promise<Launched> {
  const userDataDir = freshDir('userdata');
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env.PT_RENDERER_MODE = options.mode ?? 'app';
  if (options.filesRoot) env.PT_FILES_ROOT = options.filesRoot;
  if (options.writeRoot) env.PT_WRITE_ROOT = options.writeRoot;
  Object.assign(env, options.env);

  const spawnedAt = Date.now();
  const t0 = performance.now();
  // PT_E2E_APP_DIR: run another build of the same app (used to compare bundlers).
  // PT_E2E_EXECUTABLE: run a PACKAGED app (electron-builder output) instead of `electron .`.
  const appDir = process.env.PT_E2E_APP_DIR ?? '.';
  const executablePath = process.env.PT_E2E_EXECUTABLE;
  const app = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : [appDir]), `--user-data-dir=${userDataDir}`, ...(options.args ?? [])],
    cwd: APP_ROOT,
    env,
  });
  const launchMs = performance.now() - t0;
  let stderr = '';
  app.process().stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  let page: Page;
  let windowMs: number;
  let readyMs: number;
  const consoleMessages: string[] = [];
  try {
    page = await app.firstWindow({ timeout: options.windowTimeoutMs ?? 30_000 });
    windowMs = performance.now() - t0;
    page.on('console', (m) => consoleMessages.push(`[${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => consoleMessages.push(`[pageerror] ${e.message}`));
    // "Ready" = React rendered AND every self-check (worker, wasm, canvas ...) finished.
    await page.getByTestId('checks-summary').filter({ hasText: /self-checks (passed|FAILED)/ }).waitFor();
    readyMs = performance.now() - t0;
  } catch (err) {
    // Never leave a half-started Electron behind.
    app.process().kill('SIGKILL');
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw new Error(`${String(err).split('\n')[0] ?? ''}\n--- stderr (last lines) ---\n${stderr.split('\n').slice(-8).join('\n')}`, { cause: err });
  }

  return {
    app,
    page,
    userDataDir,
    stderr: () => stderr,
    consoleMessages,
    timings: { spawnedAt, launchMs, windowMs, readyMs },
    close: async () => {
      await app.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

export interface CheckRow {
  readonly name: string;
  readonly ok: boolean;
  readonly text: string;
}

export async function readChecks(page: Page): Promise<CheckRow[]> {
  return page.locator('[data-check]').evaluateAll((nodes) =>
    nodes.map((n) => ({ name: n.getAttribute('data-check') ?? '', ok: n.getAttribute('data-ok') === 'true', text: n.textContent ?? '' })),
  );
}

export function stats(values: readonly number[]): { min: number; median: number; max: number; mean: number } {
  if (values.length === 0) throw new Error('stats() of nothing');
  const sorted = [...values].sort((a, b) => a - b);
  const at = (i: number): number => sorted[i] ?? Number.NaN;
  const mid = Math.floor(sorted.length / 2);
  return {
    min: at(0),
    median: sorted.length % 2 ? at(mid) : (at(mid - 1) + at(mid)) / 2,
    max: at(sorted.length - 1),
    mean: values.reduce((a, b) => a + b, 0) / values.length,
  };
}

export function round(n: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function saveResult(name: string, data: unknown): void {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(RESULTS_DIR, `${name}.json`), `${JSON.stringify(data, null, 2)}\n`);
}

/** Width and height from a PNG's IHDR chunk. */
export function pngSize(png: Buffer): { width: number; height: number } {
  if (png.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}
