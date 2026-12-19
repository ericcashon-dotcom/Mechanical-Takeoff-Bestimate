/**
 * The program's life beyond one window (docs/ARCHITECTURE.md sections 2, 13 and 15):
 *
 *   - the window opens maximised on the primary display;
 *   - a second launch while the window is closing, or while the program is quitting,
 *     still ends in an open window (src/main/secondStart.ts);
 *   - Windows ending the session (log off, restart, shut down, an update) flushes the
 *     save and closes, and never waits for a question to be answered.
 *
 * Electron only. The two session-end events are Windows-only; here they are emitted on the
 * window by hand, which shows what the program does with them, not that Windows sends
 * them the way the program expects (ARCHITECTURE section 15, Windows checklist item 8).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { repoRoot } from '../../scripts/paths.mjs';
import { parseProjectFile } from '../../src/core/index';
import type { ProjectDoc } from '../../src/core/index';
import { createProject, electronBinary, electronCommand, electronEnv, expect, rootArgs, test } from './support/fixtures';
import type { AppUnderTest, StoragePaths } from './support/fixtures';
import { chooseFiles, drawingFile } from './support/workspace';

test.beforeEach(({ app }) => {
  test.skip(app.kind !== 'electron', 'these are properties of the Electron program');
});

function need<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`no ${what}`);
  return value;
}

/** Starts a second copy of the program on the same storage and waits for it to end. */
async function startSecondCopy(storage: StoragePaths): Promise<number | null> {
  const { args } = electronCommand(storage);
  const child = spawn(electronBinary(), [...args, ...rootArgs()], { cwd: repoRoot, env: electronEnv(storage), stdio: 'ignore' });
  return new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('the second copy was still running after 30 s'));
    }, 30_000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function projectFolder(app: AppUnderTest): string {
  const storage = need(app.storage, 'storage');
  const folders = fs.readdirSync(storage.libraryDir);
  expect(folders).toHaveLength(1);
  return path.join(storage.libraryDir, folders[0] ?? '');
}

function savedDocument(folder: string): ProjectDoc {
  const parsed = parseProjectFile(fs.readFileSync(path.join(folder, 'project.json'), 'utf8'));
  if (!parsed.ok) throw new Error(`project.json does not read ok: ${JSON.stringify(parsed)}`);
  return parsed.file.doc;
}

function windowCount(electronApp: ElectronApplication): Promise<number> {
  return electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
}

/**
 * A project whose latest change cannot be saved: a folder stands where project.json has to
 * go (a real refusal by the disk). Returns the project file's path; remove the folder there
 * to let saves through again.
 */
async function projectThatCannotSave(app: AppUnderTest, name: string): Promise<string> {
  const { page } = app;
  await createProject(app, name);
  await page.evaluate(() => window.__ptk?.useCopyOnlyImporter());
  const projectFile = path.join(projectFolder(app), 'project.json');
  fs.rmSync(projectFile);
  fs.mkdirSync(projectFile);
  await chooseFiles(app, [drawingFile(`${name}.pdf`)]);
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'not-saved');
  await app.idle();
  return projectFile;
}

/** Asks the window to close the way its close button does, and waits for the question. */
async function closeAndSeeQuestion(app: AppUnderTest, how: 'close' | 'quit'): Promise<void> {
  const electronApp = need(app.electronApp, 'Electron application');
  await electronApp.evaluate(({ app: program, BrowserWindow }, quit) => {
    if (quit) program.quit();
    else BrowserWindow.getAllWindows()[0]?.close();
  }, how === 'quit');
  await expect(app.page.getByTestId('unsaved-dialog')).toBeVisible();
  await expect(app.page.getByTestId('unsaved-message')).toHaveAttribute('data-leaving', 'window');
}

test('the window opens maximised on the primary display', async ({ app }) => {
  // Maximising is the window manager's work. Windows has one; the virtual display of the
  // Linux build machine has none unless one is started (PTK_E2E_WINDOW_MANAGER=1 says so).
  test.skip(process.platform === 'linux' && process.env.PTK_E2E_WINDOW_MANAGER !== '1', 'the virtual display has no window manager, so nothing can be maximised');
  const electronApp = need(app.electronApp, 'Electron application');
  const facts = await electronApp.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win === undefined) throw new Error('no window');
    const primary = screen.getPrimaryDisplay();
    return { maximized: win.isMaximized(), onPrimary: screen.getDisplayMatching(win.getBounds()).id === primary.id };
  });
  expect(facts).toEqual({ maximized: true, onPrimary: true });
});

test('a second launch while the window asks about unsaved changes: Stay keeps the one window; after Close anyway a new window opens', async ({ app }) => {
  test.setTimeout(120_000);
  const storage = need(app.storage, 'storage');
  const electronApp = need(app.electronApp, 'Electron application');
  const projectFile = await projectThatCannotSave(app, 'Second Launch');

  // Asked; a second launch meanwhile; the user stays. One window, still the project.
  await closeAndSeeQuestion(app, 'close');
  expect(await startSecondCopy(storage)).toBe(0);
  await expect.poll(() => app.readLog()).toContain('second launch while the window is closing: a new window is opened if it does close');
  await expect(app.page.getByTestId('unsaved-dialog')).toBeVisible();
  await app.page.getByTestId('unsaved-stay').click();
  await expect(app.page.getByTestId('workspace')).toBeVisible();
  expect(await windowCount(electronApp)).toBe(1);

  // Asked again, a second launch again, and this time Close anyway: the window closes and
  // a new one opens on Home instead of the program quitting.
  await closeAndSeeQuestion(app, 'close');
  expect(await startSecondCopy(storage)).toBe(0);
  await expect.poll(() => app.readLog().split('second launch while the window is closing').length).toBe(3);
  const opened = electronApp.waitForEvent('window', { timeout: 30_000 });
  // The window may be gone before the click has finished: the new window is what shows it worked.
  await app.page.getByTestId('unsaved-close-anyway').click().catch(() => undefined);
  const fresh: Page = await opened;
  await expect(fresh.getByTestId('home-screen')).toBeVisible({ timeout: 30_000 });
  expect(app.readLog()).toContain('the window closed after a second launch: opening a new one');
  expect(await windowCount(electronApp)).toBe(1);
  expect(electronApp.process().exitCode).toBeNull();
  fs.rmdirSync(projectFile);
});

test('after Stay, the second launch is forgotten: closing later quits as usual', async ({ app }) => {
  const storage = need(app.storage, 'storage');
  const electronApp = need(app.electronApp, 'Electron application');
  await projectThatCannotSave(app, 'Forgotten Launch');
  await closeAndSeeQuestion(app, 'close');
  expect(await startSecondCopy(storage)).toBe(0);
  await expect.poll(() => app.readLog()).toContain('second launch while the window is closing');
  await app.page.getByTestId('unsaved-stay').click();
  await expect(app.page.getByTestId('unsaved-dialog')).toHaveCount(0);

  await closeAndSeeQuestion(app, 'close');
  const exited = new Promise<void>((resolve) => electronApp.process().once('exit', () => resolve()));
  // The window may be gone before the click has finished: the exit is what shows it worked.
  await app.page.getByTestId('unsaved-close-anyway').click().catch(() => undefined);
  await exited;
  expect(app.readLog()).not.toContain('opening a new one');
  expect(app.readLog()).not.toContain('starting again once this copy has quit');
});

test('a second launch while the program is quitting and asking: if it does quit, it starts again', async ({ app }) => {
  const storage = need(app.storage, 'storage');
  const electronApp = need(app.electronApp, 'Electron application');
  await projectThatCannotSave(app, 'Quit Then Launch');
  // A real relaunch would start a program the test does not own. Main writes its log line,
  // then calls app.relaunch(), which is replaced here by one that only counts.
  await electronApp.evaluate(({ app: program }) => {
    (program as unknown as { relaunch: () => void }).relaunch = () => {
      (globalThis as unknown as { ptkRelaunches: number }).ptkRelaunches = ((globalThis as unknown as { ptkRelaunches?: number }).ptkRelaunches ?? 0) + 1;
      process.stderr.write(`e2e: app.relaunch called ${String((globalThis as unknown as { ptkRelaunches: number }).ptkRelaunches)} time(s)\n`);
    };
  });
  let stderr = '';
  electronApp.process().stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  await closeAndSeeQuestion(app, 'quit');
  expect(await startSecondCopy(storage)).toBe(0);
  await expect.poll(() => app.readLog()).toContain('second launch while the program is quitting: it starts again if it does quit');
  const exited = new Promise<void>((resolve) => electronApp.process().once('exit', () => resolve()));
  // The window may be gone before the click has finished: the exit is what shows it worked.
  await app.page.getByTestId('unsaved-close-anyway').click().catch(() => undefined);
  await exited;
  expect(app.readLog()).toContain('starting again once this copy has quit, for a second launch');
  expect(stderr).toContain('e2e: app.relaunch called 1 time(s)');
  expect(stderr).not.toContain('called 2 time(s)');
});

/** The event object Electron hands to the two session-end events, as Windows would have it filled. */
async function emitSessionEnd(electronApp: ElectronApplication, which: 'query-session-end' | 'session-end', reasons: string[]): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow }, [name, why]) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win === undefined) throw new Error('no window');
    const event = {
      reasons: why,
      defaultPrevented: false,
      preventDefault() {
        event.defaultPrevented = true;
        process.stderr.write(`e2e: ${String(name)} held off\n`);
      },
    };
    (win as unknown as { emit(n: string, e: unknown): boolean }).emit(name, event);
  }, [which, reasons] as const);
}

test('Windows ending the session with a change not yet saved: the change is saved, then the program quits', async ({ app }) => {
  const electronApp = need(app.electronApp, 'Electron application');
  const { page } = app;
  await createProject(app, 'Log Off');
  const folder = projectFolder(app);
  await page.evaluate(() => window.__ptk?.useCopyOnlyImporter());
  let stderr = '';
  electronApp.process().stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  // The session ends at once when the document has its new source: long before the save
  // that change schedules would run by itself (as in persistence.spec.ts, closing the window).
  await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win === undefined) throw new Error('no window');
    win.webContents.on('console-message', (event) => {
      if (!event.message.startsWith('e2e session-end:')) return;
      const ending = {
        reasons: ['logoff'],
        preventDefault() {
          process.stderr.write('e2e: query-session-end held off\n');
        },
      };
      (win as unknown as { emit(n: string, e: unknown): boolean }).emit('query-session-end', ending);
    });
  });
  await page.evaluate(() => {
    const look = (): void => {
      const hook = window.__ptk;
      if (hook === undefined || Object.keys(hook.document()?.sources ?? {}).length === 0) {
        requestAnimationFrame(look);
        return;
      }
      console.info(`e2e session-end: idle=${String(hook.isIdle())}`);
    };
    requestAnimationFrame(look);
  });
  const exited = new Promise<void>((resolve) => electronApp.process().once('exit', () => resolve()));
  await chooseFiles(app, [drawingFile('log-off.pdf')]);
  await exited;

  const log = app.readLog();
  expect(log).toContain('Windows is ending the session (query-session-end: logoff): saving and closing');
  expect(stderr).toContain('e2e: query-session-end held off');
  const asked = log.indexOf('the window is closing: saving what is not saved yet');
  expect(asked).toBeGreaterThan(-1);
  expect(log.indexOf('the window is closing: saved')).toBeGreaterThan(asked);
  expect(log).not.toContain('did not answer the close request');
  expect(log).toContain('quit (exit code 0)');
  expect(Object.values(savedDocument(folder).sources).map((s) => s.originalName)).toEqual(['log-off.pdf']);
});

test('Windows ending the session while the user is being asked: no waiting for the answer; the work is in the rescue copy', async ({ app }) => {
  const storage = need(app.storage, 'storage');
  const electronApp = need(app.electronApp, 'Electron application');
  const projectFile = await projectThatCannotSave(app, 'Shut Down');
  await closeAndSeeQuestion(app, 'close');
  const exited = new Promise<void>((resolve) => electronApp.process().once('exit', () => resolve()));
  await emitSessionEnd(electronApp, 'session-end', ['shutdown']);
  await exited;
  const log = app.readLog();
  expect(log).toContain('Windows is ending the session (session-end: shutdown): saving and closing');
  expect(log).toContain('the session is ending while the user is being asked about unsaved changes: closing the window');
  expect(log).not.toContain('starting again once this copy has quit');
  const rescued = fs.readdirSync(path.join(storage.userDataDir, 'rescue'));
  expect(rescued).toHaveLength(1);
  expect(rescued[0]).toMatch(/^Shut Down-\d{8}T\d{6}Z\.json$/);
  fs.rmdirSync(projectFile);
});
