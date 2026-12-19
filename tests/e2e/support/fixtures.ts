/**
 * The end-to-end harness: one fixture, `app`, that gives a test the program on either
 * backend. The spec files are the same for both; a test that only makes sense on one
 * backend starts with `test.skip(app.kind !== 'electron', '...')`.
 *
 *   browser    the built page from a static server on a free port, in the preinstalled
 *              Chromium, on the in-memory browser backend (`?ptk-test`);
 *   electron   the built program through Playwright's Electron support, started with
 *              `--ptk-test`, with ALL of its storage in a fresh temporary folder per test:
 *              the projects folder, the tile cache and Chromium's own data.
 *
 * Every test fails if the page threw an uncaught error or wrote an error to the console,
 * unless the test said beforehand that it expects it (`app.allowConsoleError`,
 * `app.allowPageError`).
 *
 * docs/dev-notes.md, "Writing an end-to-end test", has a worked example.
 */
import { _electron, chromium, expect, test as base } from '@playwright/test';
import type { Browser, BrowserContext, ConsoleMessage, ElectronApplication, Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { built, repoRoot, tmpDir } from '../../../scripts/paths.mjs';
import { CACHE_DIR_ENV, LIBRARY_DIR_ENV, TEST_DELAY_WINDOW_ENV, TEST_SWITCH } from '../../../src/shared/identity';
// For the type of `window.__ptk` in the functions handed to page.evaluate().
import type {} from '../../../src/shared/testHook';
import { startStaticServer } from './staticServer';
import type { StaticServer } from './staticServer';

export type BackendKind = 'browser' | 'electron';

/** Where an Electron test's storage is. Every path is inside one temporary folder. */
export interface StoragePaths {
  readonly root: string;
  /** Chromium's --user-data-dir. Electron's userData; the log is in it. */
  readonly userDataDir: string;
  /** The projects folder (PTK_LIBRARY_DIR). */
  readonly libraryDir: string;
  /** The tile cache (PTK_CACHE_DIR). */
  readonly cacheDir: string;
  /** The program's log file. */
  readonly logFile: string;
}

export interface LaunchExtras {
  /** More command-line switches for the Electron program. */
  readonly args?: readonly string[];
  /** More environment variables for the Electron program. */
  readonly env?: Readonly<Record<string, string>>;
  /** Do not wait for the page to be idle (the test does its own waiting). */
  readonly noWait?: boolean;
  /**
   * Electron: start WITHOUT the test switch, as a user does. There is then no test hook, so
   * nothing waits for idle. The program is then reached through Chromium's debugging port,
   * not through Playwright's Electron support, so `electronApp` is null (see
   * `launchThroughDebuggingPort`).
   */
  readonly noTestSwitch?: boolean;
}

export interface AppUnderTest {
  readonly kind: BackendKind;
  /** The page of the program. After `relaunch()` it is a new page: read it again. */
  readonly page: Page;
  /** Electron only; null on the browser backend. */
  readonly storage: StoragePaths | null;
  /** Electron only; null on the browser backend, and when started with `noTestSwitch`. */
  readonly electronApp: ElectronApplication | null;
  /**
   * Closes the program and starts it again. Electron: on the same storage, so everything
   * saved is still there. Browser: a new page; the in-memory backend starts empty.
   */
  relaunch(extras?: LaunchExtras): Promise<void>;
  /** Closes the program (Electron) or the page (browser) without starting it again. */
  close(): Promise<void>;
  /** Resolves when start-up has finished and no platform call is in flight. */
  idle(): Promise<void>;
  /** An error on the console that matches is expected by this test. */
  allowConsoleError(pattern: RegExp): void;
  /** An uncaught error in the page that matches is expected by this test. */
  allowPageError(pattern: RegExp): void;
  /** Everything the page wrote to the console so far, as "[type] text". */
  readonly consoleLines: readonly string[];
  /** The text of the log file (Electron), or '' when there is none. */
  readLog(): string;
}

interface WorkerFixtures {
  /** Started on first use and shared by the tests of one worker. */
  readonly staticServer: { get(): Promise<StaticServer> };
  readonly sharedBrowser: { get(): Promise<Browser> };
}

interface TestFixtures {
  readonly app: AppUnderTest;
  /** Options a spec may set with `test.use({ launch: ... })` for the first launch. */
  readonly launch: LaunchExtras;
}

const E2E_TMP = path.join(tmpDir, 'e2e');

function freshStorage(): StoragePaths {
  fs.mkdirSync(E2E_TMP, { recursive: true });
  const root = fs.mkdtempSync(path.join(E2E_TMP, 'run-'));
  const userDataDir = path.join(root, 'user-data');
  return {
    root,
    userDataDir,
    libraryDir: path.join(root, 'library'),
    cacheDir: path.join(root, 'cache'),
    logFile: path.join(userDataDir, 'logs', 'main.log'),
  };
}

/**
 * `PTK_E2E_EXECUTABLE` names a PACKAGED program to test instead of the build in the
 * checkout: its absolute path (a relative one is taken from the root of the checkout), or
 * null when the variable is not set.
 */
export function packagedExecutable(): string | null {
  const value = process.env.PTK_E2E_EXECUTABLE;
  if (value === undefined || value.trim() === '') return null;
  const file = path.resolve(repoRoot, value);
  if (!fs.existsSync(file)) throw new Error(`PTK_E2E_EXECUTABLE names a program that is not there: ${file}. Package it first (npm run dist:win).`);
  return file;
}

/**
 * How long a packaged program waits before its first window when the tests drive it.
 * MEASURED in the toolchain spike (docs/spikes/electron-toolchain.md section 4): Playwright
 * attaching to a packaged build while its window appears hung 11 launches of 62; with this
 * delay, 0 of 100. The program honours the variable only under the test switch.
 */
const PACKAGED_WINDOW_DELAY_MS = '400';

/** The environment for the Electron program: the caller's, without what would disturb it. */
export function electronEnv(storage: StoragePaths, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  // Electron refuses most NODE_OPTIONS flags; the build container sets some.
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  env[LIBRARY_DIR_ENV] = storage.libraryDir;
  env[CACHE_DIR_ENV] = storage.cacheDir;
  if (packagedExecutable() !== null) env[TEST_DELAY_WINDOW_ENV] = PACKAGED_WINDOW_DELAY_MS;
  return { ...env, ...extra };
}

/** The command line for the Electron program: the build in the checkout, or the packaged program under test. */
export function electronCommand(
  storage: StoragePaths,
  extraArgs: readonly string[] = [],
  testSwitch = true,
): { executablePath: string | undefined; args: string[] } {
  const executablePath = packagedExecutable() ?? undefined;
  const args = [...(executablePath !== undefined ? [] : [built.main]), ...(testSwitch ? [`--${TEST_SWITCH}`] : []), `--user-data-dir=${storage.userDataDir}`, ...extraArgs];
  return { executablePath, args };
}

/** The Electron binary of this checkout's node_modules: Electron with no program in it. */
export function bareElectronBinary(): string {
  return createRequire(import.meta.url)('electron') as string;
}

/** The binary that starts the program: the packaged program under test, or this checkout's Electron. */
export function electronBinary(): string {
  return packagedExecutable() ?? bareElectronBinary();
}

/** Chromium refuses to start as root with its sandbox on (the Linux build container). Playwright adds this itself. */
export function rootArgs(): string[] {
  return process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : [];
}

/** A program started outside Playwright's Electron support and reached through its debugging port. */
interface DebugPortLaunch {
  readonly child: ChildProcess;
  readonly browser: Browser;
  readonly page: Page;
}

/**
 * Starts the program as a user does (no test switch) and attaches through Chromium's
 * debugging port (`--remote-debugging-port=0`, the port the program picks itself, read from
 * its "DevTools listening on" line), with `chromium.connectOverCDP`.
 *
 * Why not `_electron.launch()`: without the test switch the program does not honour the
 * 400 ms window delay (`TEST_DELAY_WINDOW_ENV`; a user never gets it), and attaching
 * Playwright's Electron support to a packaged build whose window appears during the attach
 * hung 11 launches of 62 in the toolchain spike, and once on the Windows runner (a 60 s
 * timeout in security.spec.ts). The debugging-port route attaches after the program has
 * started, so there is no such race: 6 of 6 in the spike (docs/spikes/electron-toolchain.md,
 * section 4). It cannot reach the main process, which the tests that use it do not need.
 */
async function launchThroughDebuggingPort(storage: StoragePaths, extras: LaunchExtras, onStderr: (text: string) => void): Promise<DebugPortLaunch> {
  const { args } = electronCommand(storage, [...(extras.args ?? []), '--remote-debugging-port=0'], false);
  const child = spawn(electronBinary(), [...args, ...rootArgs()], { cwd: repoRoot, env: electronEnv(storage, extras.env), stdio: ['ignore', 'ignore', 'pipe'] });
  let seen = '';
  const endpoint = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the program did not open its debugging port within 60 s')), 60_000);
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      onStderr(text);
      seen += text;
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(seen);
      if (match?.[1] !== undefined) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`the program ended (exit code ${String(code)}) before it opened its debugging port`));
    });
  });
  try {
    const ws = await endpoint;
    // Attach only once the window's page exists: attaching while it is being created is the
    // race that hangs (it hung 1 launch in 30 here when the attach came at once).
    const port = new URL(ws).port;
    const deadline = Date.now() + 60_000;
    while (!(await debugTargets(port)).some((t) => t.type === 'page' && t.url.startsWith('app://'))) {
      if (Date.now() > deadline) throw new Error('the program did not open its window within 60 s');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const browser = await chromium.connectOverCDP(ws, { timeout: 60_000 });
    const context = browser.contexts()[0];
    if (context === undefined) throw new Error('the program has no browser context');
    let page = context.pages().find((p) => p.url().startsWith('app://'));
    while (page === undefined) {
      if (Date.now() > deadline) throw new Error('the program did not open its window within 60 s');
      await new Promise((resolve) => setTimeout(resolve, 50));
      page = context.pages().find((p) => p.url().startsWith('app://'));
    }
    return { child, browser, page };
  } catch (err) {
    // Never leave a half-started Electron behind.
    child.kill('SIGKILL');
    throw err;
  }
}

/** The debugging port's list of targets (pages, workers), or [] when it does not answer yet. Local only. */
function debugTargets(port: string): Promise<{ type: string; url: string }[]> {
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port: Number(port), path: '/json/list', timeout: 5_000 }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => {
        try {
          resolve(JSON.parse(body) as { type: string; url: string }[]);
        } catch {
          resolve([]);
        }
      });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve([]));
  });
}

/** Ends a program started by `launchThroughDebuggingPort`: disconnects, then ends the process (10 s, then by force). */
async function endDebugPortLaunch(launch: DebugPortLaunch): Promise<void> {
  await launch.browser.close().catch(() => undefined);
  const { child } = launch;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill();
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await exited;
  clearTimeout(timer);
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  staticServer: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form
    async ({}, use) => {
      let server: Promise<StaticServer> | null = null;
      await use({ get: () => (server ??= startStaticServer(built.rendererDir)) });
      if (server !== null) await (await (server as Promise<StaticServer>)).close();
    },
    { scope: 'worker' },
  ],

  sharedBrowser: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form
    async ({}, use) => {
      let browser: Promise<Browser> | null = null;
      // The preinstalled Chromium (PLAYWRIGHT_BROWSERS_PATH); nothing is downloaded.
      await use({ get: () => (browser ??= chromium.launch()) });
      if (browser !== null) await (await (browser as Promise<Browser>)).close();
    },
    { scope: 'worker' },
  ],

  launch: [{}, { option: true }],

  app: async ({ staticServer, sharedBrowser, launch }, use, testInfo) => {
    // The backend is named by the project's metadata (playwright.config.ts), so that a
    // project with another name (the Stage 1a gate) can run on one of the two backends.
    const kind = (testInfo.project.metadata as { backend?: unknown }).backend as BackendKind;
    if (kind !== 'browser' && kind !== 'electron') throw new Error(`project "${testInfo.project.name}" names no backend (metadata.backend must be "browser" or "electron")`);

    const consoleLines: string[] = [];
    const problems: string[] = [];
    const allowedConsole: RegExp[] = [];
    const allowedPage: RegExp[] = [];
    const storage = kind === 'electron' ? freshStorage() : null;
    let page: Page | null = null;
    let electronApp: ElectronApplication | null = null;
    let context: BrowserContext | null = null;
    let debugPort: DebugPortLaunch | null = null;
    let stderr = '';

    const watch = (p: Page): void => {
      p.on('console', (message: ConsoleMessage) => {
        const line = `[${message.type()}] ${message.text()}`;
        consoleLines.push(line);
        if (message.type() === 'error' && !allowedConsole.some((re) => re.test(message.text()))) problems.push(`console error: ${message.text()}`);
      });
      p.on('pageerror', (error) => {
        consoleLines.push(`[pageerror] ${error.message}`);
        if (!allowedPage.some((re) => re.test(error.message))) problems.push(`uncaught page error: ${error.message}`);
      });
    };

    const idle = async (): Promise<void> => {
      if (page === null) throw new Error('the program is not running');
      await page.waitForFunction(() => window.__ptk !== undefined, undefined, { timeout: 60_000 });
      await page.evaluate(() => window.__ptk?.whenIdle());
    };

    const start = async (extras: LaunchExtras): Promise<void> => {
      if (kind === 'electron' && storage !== null && extras.noTestSwitch === true) {
        debugPort = await launchThroughDebuggingPort(storage, extras, (text) => (stderr += text));
        page = debugPort.page;
        watch(page);
      } else if (kind === 'electron' && storage !== null) {
        const { executablePath, args } = electronCommand(storage, extras.args, extras.noTestSwitch !== true);
        electronApp = await _electron.launch({
          ...(executablePath !== undefined ? { executablePath } : {}),
          args,
          cwd: repoRoot,
          env: electronEnv(storage, extras.env),
          timeout: 60_000,
        });
        electronApp.process().stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        try {
          page = await electronApp.firstWindow({ timeout: 60_000 });
        } catch (err) {
          // Never leave a half-started Electron behind.
          electronApp.process().kill('SIGKILL');
          throw new Error(`${String(err).split('\n')[0] ?? ''}\n--- stderr (last lines) ---\n${stderr.split('\n').slice(-10).join('\n')}`, { cause: err });
        }
        watch(page);
      } else {
        const server = await staticServer.get();
        const browser = await sharedBrowser.get();
        context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        page = await context.newPage();
        watch(page);
        await page.goto(`${server.url}index.html?${TEST_SWITCH}`);
      }
      if (extras.noWait !== true && extras.noTestSwitch !== true) await idle();
    };

    const close = async (): Promise<void> => {
      if (debugPort !== null) {
        const closing = debugPort;
        debugPort = null;
        await endDebugPortLaunch(closing);
      }
      if (electronApp !== null) {
        const closing = electronApp;
        electronApp = null;
        await closing.close().catch(() => undefined);
      }
      if (context !== null) {
        const closing = context;
        context = null;
        await closing.close().catch(() => undefined);
      }
      page = null;
    };

    const app: AppUnderTest = {
      kind,
      get page() {
        if (page === null) throw new Error('the program is not running');
        return page;
      },
      storage,
      get electronApp() {
        return electronApp;
      },
      relaunch: async (extras = {}) => {
        await close();
        await start(extras);
      },
      close,
      idle,
      allowConsoleError: (pattern) => void allowedConsole.push(pattern),
      allowPageError: (pattern) => void allowedPage.push(pattern),
      consoleLines,
      readLog: () => (storage !== null && fs.existsSync(storage.logFile) ? fs.readFileSync(storage.logFile, 'utf8') : ''),
    };

    await start(launch);
    await use(app);
    await close();

    const failed = testInfo.status !== testInfo.expectedStatus;
    if (failed || problems.length > 0) {
      await testInfo.attach('console', { body: consoleLines.join('\n'), contentType: 'text/plain' });
      if (storage !== null) await testInfo.attach('main.log', { body: app.readLog(), contentType: 'text/plain' });
      if (stderr !== '') await testInfo.attach('stderr', { body: stderr, contentType: 'text/plain' });
    }
    // A passed test leaves nothing behind; a failed one keeps its storage for a look.
    if (storage !== null && !failed && problems.length === 0) fs.rmSync(storage.root, { recursive: true, force: true });
    expect(problems, 'the page must not throw or write errors to the console').toEqual([]);
  },
});

export { expect };

/** Creates a project through the interface, exactly as a user does, and waits for its workspace. */
export async function createProject(app: AppUnderTest, name: string, jobNumber = ''): Promise<void> {
  const { page } = app;
  await page.getByTestId('home-new-project').click();
  await page.getByTestId('new-project-name').fill(name);
  if (jobNumber !== '') await page.getByTestId('new-project-job').fill(jobNumber);
  await page.getByTestId('new-project-create').click();
  await expect(page.getByTestId('workspace')).toBeVisible();
  await app.idle();
}

/** Where screenshots for people to look at go: `<tmp>/screens/`. */
export function screenshotPath(name: string): string {
  const dir = path.join(tmpDir, 'screens');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
}
