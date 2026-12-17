import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { IPC, type AppInfo, type SaveResult } from '../shared/api';
import { buildCsp } from '../shared/csp';
import { atomicWriteFile, removeStaleTempFiles } from './atomicSave';
import { localFileStats, serveLocalFile, type ServeMode } from './localFiles';
import { resolveInsideRoot, resolveRelPathInsideRoot } from './pathGuard';

// ---------------------------------------------------------------------------------------
// Spike / test switches. All are environment variables so the same build can be launched
// in every configuration by the automated tests. None of them exists in the product.
// ---------------------------------------------------------------------------------------
type RendererMode = 'file' | 'app' | 'source';
const RENDERER_MODE: RendererMode = (['file', 'app', 'source'] as const).find((m) => m === process.env.PT_RENDERER_MODE) ?? 'app';
const FILES_ROOT = process.env.PT_FILES_ROOT ? path.resolve(process.env.PT_FILES_ROOT) : null;
const CSP_NO_WASM = process.env.PT_TEST_CSP_NO_WASM === '1';
const ENABLE_APP_SANDBOX = process.env.PT_ENABLE_APP_SANDBOX === '1';
const DISABLE_HW_ACCEL_INFO = process.env.PT_DISABLE_HW_ACCEL === '1';
/** Test-only negative control: leave the spellchecker alone so the network sink sees its request. */
const KEEP_SPELLCHECK = process.env.PT_TEST_KEEP_SPELLCHECK === '1';
/**
 * Test hook for driving a PACKAGED build with Playwright: wait this many milliseconds before
 * creating the first window. Playwright cannot inject its start-up loader into a packaged
 * app, so it attaches while the app is already starting; if the window appears during the
 * attach, `electron.launch()` sometimes never resolves (measured in the toolchain spike).
 */
const TEST_DELAY_WINDOW_MS = Math.min(Math.max(Number(process.env.PT_TEST_DELAY_WINDOW_MS ?? 0) || 0, 0), 5000);

const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const PRELOAD_FILE = path.join(__dirname, '..', 'preload', 'preload.cjs');
const APP_ORIGIN = 'app://renderer';
const CSP_HEADER = buildCsp({ forHeader: true, allowWasm: !CSP_NO_WASM });

/** Inspectable from tests through electronApp.evaluate(() => globalThis.__ptStats). */
const stats = {
  blockedRequests: [] as string[],
  deniedPermissions: [] as string[],
  deniedNavigations: [] as string[],
  ipcWrites: 0,
  ipcWriteDataType: '',
  localFiles: localFileStats,
  /** Wall-clock times (Date.now()); the tests subtract the moment they spawned the process. */
  timeline: { mainScriptAt: Date.now(), appReadyAt: 0, loadFinishedAt: 0, readyToShowAt: 0 },
};
(globalThis as unknown as { __ptStats: typeof stats }).__ptStats = stats;

// Must run before 'ready'. 'standard' gives the scheme real origins and relative URL
// resolution; 'secure' makes it a secure context (needed for workers, createImageBitmap,
// crypto.subtle ...); 'supportFetchAPI' allows fetch(); 'corsEnabled' lets the page origin
// fetch() the file scheme cross-origin; 'stream' is for media elements and large bodies.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
  { scheme: 'ptfile', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'ptsrc', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

if (ENABLE_APP_SANDBOX) app.enableSandbox();
// Spike switch: the documented way to turn the GPU off from inside the app (must run before 'ready').
if (DISABLE_HW_ACCEL_INFO) app.disableHardwareAcceleration();

const APP_MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Serves the bundled renderer (inside app.asar when packaged) on app://renderer/. */
async function serveRenderer(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const securityHeaders = {
    'Content-Security-Policy': CSP_HEADER,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (url.host !== 'renderer' || (request.method !== 'GET' && request.method !== 'HEAD')) {
    return new Response('not found', { status: 404, headers: securityHeaders });
  }
  const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
  const guard = resolveInsideRoot(RENDERER_DIR, pathname);
  if (!guard.ok) return new Response('not found', { status: 404, headers: securityHeaders });
  try {
    // fs in the main process reads transparently from app.asar.
    const body = await fs.readFile(guard.path);
    const type = APP_MIME[path.extname(guard.path).toLowerCase()] ?? 'application/octet-stream';
    return new Response(request.method === 'HEAD' ? null : body, {
      status: 200,
      headers: { ...securityHeaders, 'Content-Type': type, 'Content-Length': String(body.byteLength) },
    });
  } catch {
    return new Response('not found', { status: 404, headers: securityHeaders });
  }
}

function registerProtocols(): void {
  if (RENDERER_MODE === 'app') {
    protocol.handle('app', serveRenderer);
  } else if (RENDERER_MODE === 'source') {
    // Electron 45, marked @experimental: serve a directory with no JavaScript handler.
    protocol.registerSource('app', {
      routes: [
        {
          match: { host: 'renderer' },
          source: {
            type: 'directory',
            root: RENDERER_DIR,
            headers: { 'Content-Security-Policy': CSP_HEADER, 'X-Content-Type-Options': 'nosniff' },
          },
        },
      ],
    });
  }

  if (FILES_ROOT) {
    const root = FILES_ROOT;
    // ptfile://<mode>/<relative path>  - the host picks the implementation being measured.
    protocol.handle('ptfile', (request) => {
      const host = new URL(request.url).host;
      const mode: ServeMode | null = host === 'stream' || host === 'buffer' || host === 'netfetch' ? host : null;
      if (!mode) return new Response('unknown host', { status: 404 });
      return serveLocalFile(request, root, mode);
    });
    protocol.registerSource('ptsrc', {
      routes: [
        {
          match: { host: 'files' },
          source: {
            type: 'directory',
            root,
            index: '',
            headers: {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range, Content-Length',
              'X-Content-Type-Options': 'nosniff',
            },
          },
        },
      ],
    });
  }
}

function rendererUrl(): string {
  return RENDERER_MODE === 'file' ? pathToFileURL(path.join(RENDERER_DIR, 'index.html')).toString() : `${APP_ORIGIN}/index.html`;
}

function isTrustedUrl(url: string): boolean {
  if (RENDERER_MODE === 'file') return url.startsWith(pathToFileURL(RENDERER_DIR).toString());
  return url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`);
}

/** Rule 4 of the project: the app never talks to the network. Enforced, not just intended. */
function lockDownSession(): void {
  const ses = session.defaultSession;
  // Chromium's spellchecker downloads hunspell dictionaries from redirector.gvt1.com as soon
  // as the session exists. MEASURED in this spike: neither webPreferences.spellcheck=false nor
  // setSpellCheckerEnabled(false) stops that request; an empty language list does.
  if (!KEEP_SPELLCHECK) {
    ses.setSpellCheckerLanguages([]);
    ses.setSpellCheckerEnabled(false);
  }
  const allowed = new Set(['app:', 'ptfile:', 'ptsrc:', 'file:', 'blob:', 'data:', 'devtools:', 'chrome:', 'about:']);
  ses.webRequest.onBeforeRequest((details, callback) => {
    let scheme = '';
    try {
      scheme = new URL(details.url).protocol;
    } catch {
      // unparsable URL: block
    }
    if (allowed.has(scheme)) {
      callback({});
    } else {
      stats.blockedRequests.push(details.url);
      callback({ cancel: true });
    }
  });
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    stats.deniedPermissions.push(permission);
    callback(false);
  });
  ses.setPermissionCheckHandler(() => false);
}

function hardenWebContents(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      stats.deniedNavigations.push(`window.open ${url}`);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedUrl(url)) {
        stats.deniedNavigations.push(`navigate ${url}`);
        event.preventDefault();
      }
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url ?? '';
  if (!isTrustedUrl(url)) throw new Error(`IPC from untrusted frame: ${url}`);
}

function writeRoot(): string {
  return process.env.PT_WRITE_ROOT ? path.resolve(process.env.PT_WRITE_ROOT) : path.join(app.getPath('userData'), 'spike-out');
}

function registerIpc(): void {
  const handle = <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R | Promise<R>): void => {
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedSender(event);
      return fn(event, ...(args as A));
    });
  };

  handle(IPC.getInfo, (): AppInfo => ({
    versions: { electron: process.versions.electron ?? '', chrome: process.versions.chrome ?? '', node: process.versions.node },
    rendererMode: RENDERER_MODE === 'file' ? 'file' : 'app',
    isPackaged: app.isPackaged,
    userDataDir: app.getPath('userData'),
    filesRoot: FILES_ROOT,
    writeRoot: writeRoot(),
    platform: process.platform,
  }));

  handle(IPC.openFileDialog, async (event): Promise<string[]> => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: 'Add drawings',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Drawings', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'tif', 'tiff'] }],
    };
    // Looked up on the module at call time, so tests can replace dialog.showOpenDialog.
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return result.canceled ? [] : result.filePaths;
  });

  const resolveRead = (relPath: string): string => {
    if (!FILES_ROOT) throw new Error('no files root configured');
    const guard = resolveRelPathInsideRoot(FILES_ROOT, relPath);
    if (!guard.ok) throw new Error(`refused: ${guard.reason}`);
    return guard.path;
  };

  handle(IPC.readFile, async (_event, relPath: string): Promise<Uint8Array> => fs.readFile(resolveRead(relPath)));

  handle(IPC.readRange, async (_event, relPath: string, start: number, length: number): Promise<Uint8Array> => {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0 || length > 64 * 1024 * 1024) {
      throw new Error('bad range');
    }
    const handleFile = await fs.open(resolveRead(relPath), 'r');
    try {
      const buf = Buffer.allocUnsafe(length);
      const { bytesRead } = await handleFile.read(buf, 0, length, start);
      return bytesRead === length ? buf : buf.subarray(0, bytesRead);
    } finally {
      await handleFile.close();
    }
  });

  const madeDirs = new Set<string>();
  handle(IPC.writeFile, async (_event, relPath: string, data: ArrayBuffer): Promise<number> => {
    const guard = resolveRelPathInsideRoot(writeRoot(), relPath);
    if (!guard.ok) throw new Error(`refused: ${guard.reason}`);
    if (!stats.ipcWriteDataType) stats.ipcWriteDataType = Object.prototype.toString.call(data);
    if (!(data instanceof ArrayBuffer)) throw new Error('expected an ArrayBuffer');
    const dir = path.dirname(guard.path);
    if (!madeDirs.has(dir)) {
      await fs.mkdir(dir, { recursive: true });
      madeDirs.add(dir);
    }
    await fs.writeFile(guard.path, new Uint8Array(data));
    stats.ipcWrites++;
    return data.byteLength;
  });

  handle(IPC.saveProject, async (_event, json: string): Promise<SaveResult> => {
    if (typeof json !== 'string') throw new Error('expected a string');
    const target = path.join(writeRoot(), 'project.json');
    await fs.mkdir(path.dirname(target), { recursive: true });
    await removeStaleTempFiles(target);
    const result = await atomicWriteFile(target, json);
    return { ok: true, bytes: result.bytes, attempts: result.retried + 1 };
  });

  handle(IPC.memory, () => {
    const metrics = app.getAppMetrics();
    const totalWorkingSet = metrics.reduce((sum, m) => sum + m.memory.workingSetSize * 1024, 0);
    return { mainRss: process.memoryUsage().rss, totalWorkingSet };
  });
}

async function createWindow(): Promise<void> {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    title: 'Pipe Takeoff',
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: PRELOAD_FILE,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      // The spellchecker downloads dictionaries from a Google CDN on Windows and Linux.
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => {
    stats.timeline.readyToShowAt = Date.now();
    win.show();
  });
  await win.loadURL(rendererUrl());
  stats.timeline.loadFinishedAt = Date.now();
}

// One running copy only: a second launch must not write the same project files.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  hardenWebContents();
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(async () => {
    stats.timeline.appReadyAt = Date.now();
    // The default menu carries Help links that open web pages; the product has its own UI.
    Menu.setApplicationMenu(null);
    lockDownSession();
    registerProtocols();
    registerIpc();
    if (TEST_DELAY_WINDOW_MS > 0) await new Promise((resolve) => setTimeout(resolve, TEST_DELAY_WINDOW_MS));
    await createWindow();
  });
}
