/**
 * The Electron main process: application lifecycle, the one window, and the wiring of the
 * modules next to this file (docs/ARCHITECTURE.md sections 2, 7, 12, 13 and 15).
 *
 * What this file guarantees:
 *  - the page is sandboxed and isolated, served from app://renderer with the policy as a
 *    response header, and can neither navigate nor open windows;
 *  - there is no application menu, so reload, close-window, developer-tools and page-zoom
 *    keys do not exist;
 *  - one running copy: a second launch focuses the window, or creates one when none exists,
 *    and ends in an open window even when it comes while the window is closing or the
 *    program is quitting (src/main/secondStart.ts);
 *  - the window opens maximised (section 15);
 *  - a Windows session end (log off, shut down) flushes the save and closes (section 13);
 *  - when the window's page crashes, main logs it and reloads the window to Home with a notice;
 *  - before the window closes, the page is asked, so that it can flush its save first
 *    (src/main/closeGate.ts); quitting goes the same way, because it closes the window;
 *  - nothing here reads a path from the page. The one file dialog is main's own.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { APP_ENTRY_URL, APP_NAME, APP_ORIGIN, APP_SCHEME, LOCAL_SCHEME, TEST_DELAY_WINDOW_ENV, TEST_SWITCH } from '../shared/identity';
import type { AppInfo, CloseAnswer, CloseReason, StartupNotice } from '../shared/ipc';
import { createAppProtocolHandler } from './appProtocol';
import { createCloseGate } from './closeGate';
import type { CloseGate } from './closeGate';
import { createHandleTable } from './handles';
import type { ProjectEntry } from './handles';
import { createHandlers, registerIpcHandlers } from './ipcHandlers';
import { createLibrary, MAX_PROJECT_FILE_BYTES } from './library';
import { createLocalFileHandler } from './localFiles';
import { createFileLogger, describeError } from './log';
import type { Logger } from './log';
import { relaunchAtQuit, secondStartAction, secondStartLogLine } from './secondStart';
import type { ProgramState, WindowPhase } from './secondStart';
import { createRealPathGuard } from './pathGuard';
import { createRescueWriter, RESCUE_DIR_NAME } from './rescue';
import { sweepUnreferenced } from './sweep';
import { createKeyedQueue } from './saveQueue';
import { describeBlockedUrl, lockDownSession } from './session';
import { createSourceStore } from './sources';
import { resolveStorageRoots } from './storageRoots';
import { createThumbStore } from './thumbs';
import { createTileStore } from './tileStore';

/** Compiled in by scripts/build-main.mjs from package.json. */
declare const __APP_VERSION__: string;

const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const PRELOAD_FILE = path.join(__dirname, '..', 'preload', 'preload.cjs');

/** The window's page crashed this often within `CRASH_WINDOW_MS`: stop reopening it. */
const CRASH_RELOAD_LIMIT = 3;
const CRASH_WINDOW_MS = 60_000;

/** The test switch (section 7): given on the command line, never read from the environment. */
const TEST_MODE = app.commandLine.hasSwitch(TEST_SWITCH);

// ---------------------------------------------------------------------------------------
// Before 'ready'
// ---------------------------------------------------------------------------------------

// The product name decides the settings folder: <AppData>\Pipe Takeoff.
app.setName(APP_NAME);

// 'standard' gives the scheme real origins and relative URL resolution; 'secure' makes it a
// secure context (workers, createImageBitmap, crypto.subtle); 'supportFetchAPI' allows
// fetch(); 'corsEnabled' lets the page origin fetch() ptk:// cross-origin; 'stream' is for
// large bodies.
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
  { scheme: LOCAL_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

function documentsDir(): string {
  try {
    return app.getPath('documents');
  } catch {
    return path.join(app.getPath('home'), 'Documents');
  }
}

const roots = resolveStorageRoots({
  env: process.env,
  documents: documentsDir(),
  userData: app.getPath('userData'),
  localAppData: process.platform === 'win32' ? (process.env.LOCALAPPDATA ?? null) : null,
  userDataDirSwitch: app.commandLine.hasSwitch('user-data-dir'),
  packaged: app.isPackaged,
  testMode: TEST_MODE,
});
// Chromium's own caches go under LocalAppData, not next to the settings (section 7).
app.setPath('sessionData', roots.sessionDataDir);

let mainWindow: BrowserWindow | null = null;
let startupNotice: StartupNotice = null;
/** True once app:// and ptk:// are served and the IPC handlers are registered: a window can be created. */
let protocolsReady = false;
const crashTimes: number[] = [];
/** How the page is asked before the window closes. Made in `start`, before the first window. */
let closeGate: CloseGate | null = null;
/** True from the window's close request until it is called off ('stay') or the window is gone. */
let windowClosing = false;
/** before-quit was seen and the quit was not called off since (a window that stays calls it off). */
let quitting = false;
/** Windows is ending the session (log off, restart, shut down, an update): nothing starts again. */
let sessionEnding = false;
/** A second launch came while the window was closing: if it does close, a new window opens instead of quitting. */
let reopenAfterClose = false;
/** app.relaunch() was called once already. */
let relaunchRequested = false;

function isAppUrl(url: string): boolean {
  return url.startsWith(`${APP_ORIGIN}/`);
}

/** A call counts only when it comes from the top frame of the program's own window, showing the program's own page. */
function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  if (frame === null || mainWindow === null || mainWindow.isDestroyed()) return false;
  return event.sender === mainWindow.webContents && frame === mainWindow.webContents.mainFrame && isAppUrl(frame.url);
}

/** Section 13: the page crashed or ran out of memory. Log it, then reload the window to Home with a notice. */
function onRenderProcessGone(win: BrowserWindow, details: Electron.RenderProcessGoneDetails, logger: Logger): void {
  logger.error(`the window's page is gone: reason=${details.reason} exitCode=${String(details.exitCode)}`);
  // The page that was waiting for a close request is gone and cannot answer one: forget its
  // wait first, so that closing the window (below, or by the user) never waits for it. A
  // reloaded page waits anew.
  closeGate?.pageGone();
  if (details.reason === 'clean-exit' || win.isDestroyed()) return;

  const now = Date.now();
  crashTimes.push(now);
  while (crashTimes.length > 0 && now - (crashTimes[0] ?? now) > CRASH_WINDOW_MS) crashTimes.shift();
  if (crashTimes.length >= CRASH_RELOAD_LIMIT) {
    // Not in the architecture: a guard against reloading for ever when the page cannot start.
    logger.error(`the page was lost ${String(crashTimes.length)} times within a minute: closing instead of reopening`);
    dialog.showErrorBox(APP_NAME, `Pipe Takeoff keeps having a problem and cannot reopen its window. Everything up to the last save is kept.\n\nThe log file is at:\n${logger.file}`);
    app.quit();
    return;
  }
  startupNotice = { kind: 'window-reopened' };
  win.loadURL(APP_ENTRY_URL).catch((err: unknown) => logger.error(`reloading the window failed: ${describeError(err)}`));
}

async function createWindow(logger: Logger): Promise<void> {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: APP_NAME,
    backgroundColor: '#f3f4f6',
    webPreferences: {
      preload: PRELOAD_FILE,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      spellcheck: false,
      // No developer tools in the program; under the test switch they stay available for debugging.
      devTools: TEST_MODE,
      // How the preload script learns that the program was started with the test switch.
      additionalArguments: TEST_MODE ? [`--${TEST_SWITCH}`] : [],
    },
  });
  mainWindow = win;
  // Section 15: the window opens maximised on the primary display, every time; its size and
  // position are not remembered in Phase 1. (A new window opens on the primary display.)
  // The width and height above are what "Restore down" gives.
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });
  // Section 6: the save is flushed before the window closes. The page is asked first and
  // main closes only on its answer 'close' (which, in the bare slice, it always gives once
  // the save has been flushed). Quitting closes the window, so it comes through here too.
  // (A page that calls window.close() itself is closed by Chromium without this event; the
  // program's page never does.)
  let closeAllowed = false;
  let asking = false;
  const onAnswer = (answer: CloseAnswer): void => {
    if (closeAllowed || win.isDestroyed()) return;
    asking = false;
    if (answer === 'close') {
      closeAllowed = true;
      win.close();
      return;
    }
    // The user stays: the window is not closing after all, a quit that asked for this close
    // is called off (Electron does so itself when a close is prevented), and a second launch
    // that came meanwhile has its open window.
    if (mainWindow === win) windowClosing = false;
    quitting = false;
    reopenAfterClose = false;
  };
  const requestClose = (reason: CloseReason): void => {
    if (closeAllowed || closeGate === null) return;
    // A close while one is under way joins it. A session end does not: the gate ends a
    // question that is open (the user cannot be waited for while Windows shuts down).
    if (asking && reason !== 'session-end') return;
    asking = true;
    if (mainWindow === win) windowClosing = true;
    void closeGate.request(reason).then(onAnswer);
  };
  win.on('close', (event) => {
    if (closeAllowed || closeGate === null) return;
    event.preventDefault();
    requestClose('close');
  });
  // Section 13: Windows is ending the session (log off, restart, shut down, or an update that
  // restarts the computer). The save is flushed first, within the close gate's limit, and
  // the window then closes, so that the program has quit before the session ends. The page
  // never asks a question then. On 'query-session-end' the end is held off (preventDefault)
  // only until that is done; Windows goes on when the program quits. 'session-end' cannot be
  // held off: it gets the same request, in case 'query-session-end' did not come first.
  // UNVERIFIED on Windows: these events have only been emitted by hand in the tests.
  const onSessionEnd = (which: 'query-session-end' | 'session-end', event: Electron.WindowSessionEndEvent): void => {
    if (!sessionEnding) logger.info(`Windows is ending the session (${which}: ${event.reasons.join(', ') || 'no reason given'}): saving and closing`);
    sessionEnding = true;
    reopenAfterClose = false;
    if (closeAllowed || closeGate === null) return;
    if (which === 'query-session-end') event.preventDefault();
    requestClose('session-end');
  };
  win.on('query-session-end', (event) => onSessionEnd('query-session-end', event));
  win.on('session-end', (event) => onSessionEnd('session-end', event));
  win.on('closed', () => {
    closeGate?.pageGone();
    if (mainWindow === win) {
      mainWindow = null;
      windowClosing = false;
    }
  });

  const contents = win.webContents;
  contents.on('render-process-gone', (_event, details) => onRenderProcessGone(win, details, logger));
  // Another page has replaced the one in the window (only main loads one: the reload after a
  // crash): the page that was waiting to be asked before the window closes is gone with it
  // and can never answer, so its wait is forgotten. The new page waits anew.
  //
  // Only a navigation that COMMITTED counts ('did-navigate'). One that merely starts may
  // still be refused (every navigation the page itself asks for is blocked in
  // 'will-navigate'), and then the page is still there, still waiting, and must still be
  // asked: forgetting it on a start would let the next close skip the flush of the save.
  contents.on('did-navigate', () => closeGate?.pageGone());
  contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame) logger.error(`the page failed to load: ${description} (${String(code)})`);
  });
  contents.on('preload-error', (_event, _preloadPath, error) => logger.error(`the preload script failed: ${describeError(error)}`));
  // Errors the page prints to its console are kept in the log file too (section 13: nothing fails silently).
  contents.on('console-message', (event) => {
    if (event.level === 'error') logger.log('error', 'page-console', event.message);
  });

  await win.loadURL(APP_ENTRY_URL);
}

/** The creation of the window that is under way, so that two callers never make two windows. */
let windowCreation: Promise<void> | null = null;

/** Creates the window unless there is one, or one is being created. */
function ensureWindow(logger: Logger): Promise<void> {
  if (mainWindow !== null && !mainWindow.isDestroyed()) return Promise.resolve();
  windowCreation ??= createWindow(logger).finally(() => {
    windowCreation = null;
  });
  return windowCreation;
}

function programState(): ProgramState {
  const win = mainWindow;
  const window: WindowPhase = win === null || win.isDestroyed() ? 'none' : windowClosing ? 'closing' : 'open';
  return { window, quitting, sessionEnding, ready: protocolsReady };
}

function bringToFront(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/**
 * A second launch (section 2, src/main/secondStart.ts): it always ends in an open window.
 * The window is brought to the front, or created; when it is closing, a new one opens if it
 * does close; when the program is quitting, it starts again once it has quit.
 */
function onSecondStart(logger: Logger): void {
  const state = programState();
  const action = secondStartAction(state);
  logger.info(secondStartLogLine(action, state));
  const win = mainWindow;
  switch (action) {
    case 'focus':
      if (win !== null) bringToFront(win);
      return;
    case 'focus-and-remember':
      reopenAfterClose = true;
      if (win !== null) bringToFront(win);
      return;
    case 'create':
      ensureWindow(logger).catch((err: unknown) => logger.error(`creating the window failed: ${describeError(err)}`));
      return;
    case 'relaunch':
      relaunchOnce(logger);
      return;
    case 'nothing':
      return;
  }
}

/** Starts the program again once this one has quit (Electron's app.relaunch(), with this copy's command line). */
function relaunchOnce(logger: Logger): void {
  if (relaunchRequested) return;
  relaunchRequested = true;
  logger.info('starting again once this copy has quit, for a second launch');
  app.relaunch();
}

/** The last window has closed: quit, unless a second launch asked for a window meanwhile. */
function onAllWindowsClosed(logger: Logger): void {
  if (reopenAfterClose && !quitting && !sessionEnding) {
    reopenAfterClose = false;
    logger.info('the window closed after a second launch: opening a new one');
    ensureWindow(logger).catch((err: unknown) => {
      logger.error(`creating the window failed: ${describeError(err)}`);
      app.quit();
    });
    return;
  }
  app.quit();
}

/** Navigation, new windows and embedded pages are refused for every page the program ever creates. */
function hardenWebContents(logger: Logger): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      logger.warn(`blocked a new window to ${describeBlockedUrl(url)}`);
      return { action: 'deny' };
    });
    // The program is one page that never navigates; main reloads it itself after a crash.
    contents.on('will-navigate', (event, url) => {
      logger.warn(`blocked navigation to ${describeBlockedUrl(url)}`);
      event.preventDefault();
    });
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

function testWindowDelayMs(): number {
  // Playwright attaches to a packaged build while it starts; a window that appears during
  // the attach sometimes hangs the launch (toolchain spike, section 4). Test switch only.
  if (!TEST_MODE) return 0;
  const value = Number(process.env[TEST_DELAY_WINDOW_ENV] ?? 0);
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 5000) : 0;
}

/**
 * Main's own Add files dialog (section 12 rule 1): the only way a path of the user's
 * choosing enters the program, and it never reaches the page. The bare slice offers PDF
 * files (docs/PLAN.md stage 1b).
 */
async function pickFiles(): Promise<string[]> {
  const options: Electron.OpenDialogOptions = {
    title: 'Add files',
    buttonLabel: 'Add',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'PDF files', extensions: ['pdf'] }],
  };
  const win = mainWindow;
  const result = win !== null && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
}

async function start(logger: Logger): Promise<void> {
  logger.info(
    `Pipe Takeoff ${__APP_VERSION__} starting (Electron ${process.versions.electron ?? '?'}, Chromium ${process.versions.chrome ?? '?'}, ${process.platform}, ${app.isPackaged ? 'packaged' : 'unpackaged'}${TEST_MODE ? ', test switch' : ''})`,
  );
  for (const name of roots.ignoredOverrides) logger.warn(`${name} is set but ignored: storage overrides count only when unpackaged or under the test switch`);
  logger.info(`projects folder: ${roots.libraryDir}`);

  // Before the window exists (section 15): Electron's default menu carries Ctrl+R, Ctrl+W,
  // Ctrl+Shift+I and the page-zoom keys.
  Menu.setApplicationMenu(null);
  lockDownSession(session.defaultSession, { testMode: TEST_MODE, log: logger });

  const handles = createHandleTable();
  const guard = createRealPathGuard();
  const queue = createKeyedQueue();
  // Copies of unsaved work after a failed save go to <AppData>\Pipe Takeoff\rescue (section 6).
  const rescue = createRescueWriter({ root: roots.userDataDir, guard, log: logger });
  const sources = createSourceStore({ libraryDir: roots.libraryDir, handles, guard, log: logger, queue, pickFiles });
  const thumbs = createThumbStore({ libraryDir: roots.libraryDir, handles, guard, log: logger, queue });
  // When a project opens, the files of an import that was cut short (a full copy of a
  // drawing, thumbnails) are cleared out, to the Recycle Bin, behind the project's saves.
  const afterOpen = (entry: ProjectEntry): void => {
    queue
      .run(entry.folderPath, () =>
        sweepUnreferenced({
          libraryDir: roots.libraryDir,
          folderPath: entry.folderPath,
          folderName: entry.folderName,
          guard,
          log: logger,
          rescueDir: path.join(roots.userDataDir, RESCUE_DIR_NAME),
          maxReferenceBytes: MAX_PROJECT_FILE_BYTES,
          protectedNames: { sources: sources.discardableIn(entry.folderPath), thumbs: thumbs.discardable(entry.folderPath) },
          importRunning: () => sources.busy(entry.folderPath) || thumbs.busy(entry.folderPath),
          remove: (file) => shell.trashItem(file),
        }),
      )
      .catch((err: unknown) => logger.error(`clean-up of "${entry.folderName}" failed: ${describeError(err)}`));
  };
  const library = createLibrary({ libraryDir: roots.libraryDir, appVersion: __APP_VERSION__, log: logger, guard, handles, queue, rescue, afterOpen });
  const tiles = createTileStore({ cacheDir: roots.cacheDir, guard, log: logger });
  const gate = createCloseGate({ log: logger });
  closeGate = gate;

  protocol.handle(APP_SCHEME, createAppProtocolHandler(RENDERER_DIR));
  protocol.handle(LOCAL_SCHEME, createLocalFileHandler({ libraryDir: roots.libraryDir, handles, guard, log: logger }));

  const appInfo: AppInfo = {
    appVersion: __APP_VERSION__,
    testMode: TEST_MODE,
    packaged: app.isPackaged,
    logLocation: logger.file,
    versions: { electron: process.versions.electron ?? '', chrome: process.versions.chrome ?? '', node: process.versions.node },
  };
  registerIpcHandlers(
    ipcMain,
    createHandlers({
      appInfo,
      library,
      sources,
      tiles,
      thumbs,
      closeGate: gate,
      log: logger,
      isOpenProject: (projectId) => handles.isOpenProject(projectId),
      takeStartupNotice: () => {
        const notice = startupNotice;
        startupNotice = null;
        return notice;
      },
    }),
    isTrustedSender,
    logger,
  );

  protocolsReady = true;
  const delay = testWindowDelayMs();
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  await ensureWindow(logger);
}

// ---------------------------------------------------------------------------------------
// One running copy only: a second launch must not write the same project files.
// ---------------------------------------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const logger = createFileLogger(roots.logsDir, { echo: app.isPackaged ? undefined : (line) => void process.stderr.write(line) });
  process.on('uncaughtException', (err) => {
    logger.error(`uncaught exception in the main process: ${describeError(err)}`);
    // A modal box would only hang an automated run; the log line above is what tests read.
    if (!TEST_MODE) dialog.showErrorBox(APP_NAME, `Something went wrong. Everything up to the last save is kept.\n\nThe log file is at:\n${logger.file}`);
  });
  process.on('unhandledRejection', (reason) => logger.error(`unhandled rejection in the main process: ${describeError(reason)}`));

  app.on('second-instance', () => onSecondStart(logger));
  hardenWebContents(logger);
  app.on('window-all-closed', () => onAllWindowsClosed(logger));
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    if (relaunchAtQuit({ reopenAfterClose, sessionEnding })) relaunchOnce(logger);
  });
  app.on('child-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') logger.warn(`a helper process is gone: type=${details.type} reason=${details.reason}`);
  });
  app.on('quit', (_event, exitCode) => logger.info(`quit (exit code ${String(exitCode)})`));

  app
    .whenReady()
    .then(() => start(logger))
    .catch((err: unknown) => {
      logger.error(`start-up failed: ${describeError(err)}`);
      dialog.showErrorBox(APP_NAME, `Pipe Takeoff could not start.\n\nThe log file is at:\n${logger.file}`);
      app.quit();
    });
}
