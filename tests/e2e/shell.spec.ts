/**
 * The Electron shell beyond security (docs/ARCHITECTURE.md sections 2, 7 and 13): where it
 * keeps its files, the single running copy, what it does when its page crashes, the strict
 * open of the bare slice, the atomic save through the page's own channel, and the log.
 *
 * Electron only.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseProjectFile } from '../../src/core/index';
import type { IpcReply, LoadResult, ProjectSummary, PtkNativeApi } from '../../src/shared/ipc';
import { repoRoot } from '../../scripts/paths.mjs';
import { createProject, electronBinary, electronCommand, electronEnv, expect, rootArgs, test } from './support/fixtures';
import type { AppUnderTest, StoragePaths } from './support/fixtures';

const CRASH_NOTICE = 'Pipe Takeoff had a problem and reopened its window. Everything up to the last save is kept.';

test.beforeEach(({ app }) => {
  test.skip(app.kind !== 'electron', 'these are properties of the Electron program');
});

function need<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`no ${what}`);
  return value;
}

/** Every file under a folder with its content: to show that nothing changed. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (folder: string): void => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = `${fs.readFileSync(full).toString('base64')} @${String(fs.statSync(full).mtimeMs)}`;
    }
  };
  walk(dir);
  return out;
}

/** Starts a second copy of the program on the same storage and waits for it to end. */
async function startSecondCopy(storage: StoragePaths): Promise<{ code: number | null; ms: number }> {
  const { args } = electronCommand(storage);
  const t0 = Date.now();
  const child = spawn(electronBinary(), [...args, ...rootArgs()], { cwd: repoRoot, env: electronEnv(storage), stdio: 'ignore' });
  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('the second copy was still running after 30 s'));
    }, 30_000);
    child.once('exit', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });
  return { code, ms: Date.now() - t0 };
}

const native = async <T>(app: AppUnderTest, call: (api: PtkNativeApi) => Promise<IpcReply<T>>): Promise<T> => {
  // The function is sent to the page as text; it may only use its argument.
  const reply = await app.page.evaluate(`(${call.toString()})(window.ptkNative)`);
  const typed = reply as IpcReply<T>;
  if (typed.kind !== 'value') throw new Error(`native call failed: ${typed.error.message}`);
  return typed.value;
};

test('all storage is where the test put it: projects, tile cache, settings, Chromium data and the log', async ({ app }) => {
  const storage = need(app.storage, 'storage');
  const electronApp = need(app.electronApp, 'Electron application');
  const paths = await electronApp.evaluate(({ app: a }) => ({
    userData: a.getPath('userData'),
    sessionData: a.getPath('sessionData'),
    name: a.getName(),
    locale: a.getLocale(),
  }));
  expect(paths.name).toBe('Pipe Takeoff');
  expect(paths.userData).toBe(storage.userDataDir);
  // Chromium's own data sits apart from the settings, and still inside the test's folder.
  expect(paths.sessionData).toBe(path.join(storage.userDataDir, 'Local', 'Chromium'));
  expect(fs.existsSync(storage.logFile)).toBe(true);
  // The default projects folder is created when it is missing.
  expect(fs.statSync(storage.libraryDir).isDirectory()).toBe(true);
  const log = app.readLog();
  expect(log).toContain(`projects folder: ${storage.libraryDir}`);
  expect(log).toMatch(/Pipe Takeoff \d+\.\d+\.\d+ starting \(Electron 45\.8\.1, Chromium 156\./);
});

test('a second launch does not start a second copy; it leaves the running one with its one window', async ({ app }) => {
  const storage = need(app.storage, 'storage');
  const electronApp = need(app.electronApp, 'Electron application');
  await createProject(app, 'Still Here');
  const second = await startSecondCopy(storage);
  expect(second.code).toBe(0);
  // The first copy is untouched: same page, same project, one window.
  await expect(app.page.getByTestId('project-name')).toHaveText('Still Here');
  expect(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect(fs.readdirSync(storage.libraryDir)).toEqual(['Still Here']);
});

test('a second launch while there is no window yet creates the window, once', async ({ app }) => {
  const storage = need(app.storage, 'storage');
  await app.close();
  // Start with the window held back for a few seconds, and launch a second copy meanwhile.
  const relaunching = app.relaunch({ env: { PTK_TEST_DELAY_WINDOW_MS: '4000' }, noWait: true });
  const deadline = Date.now() + 30_000;
  // The log already has the first start of this test; wait for the second.
  while (app.readLog().split('projects folder:').length < 3) {
    if (Date.now() > deadline) throw new Error('the program did not start');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const second = await startSecondCopy(storage);
  expect(second.code).toBe(0);
  await relaunching;
  await app.idle();
  await expect(app.page.getByTestId('home-screen')).toBeVisible();
  expect(app.readLog()).toContain('second launch with no window open: creating one');
  // Wait past the held-back start: it must not add a second window.
  await app.page.waitForTimeout(4500);
  const electronApp = need(app.electronApp, 'Electron application');
  expect(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});

test('when the page crashes, the window is reloaded to Home with a notice, shown once', async ({ app }) => {
  const electronApp = need(app.electronApp, 'Electron application');
  await createProject(app, 'Survives a Crash');

  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.forcefullyCrashRenderer());

  // The crashed page is gone for the test tool; the reloaded page is read through the main process.
  const readPage = (script: string): Promise<unknown> =>
    electronApp.evaluate(async ({ BrowserWindow }, js) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      if (contents === undefined || contents.isCrashed() || contents.isLoading()) return null;
      try {
        return (await contents.executeJavaScript(js)) as unknown;
      } catch {
        return null;
      }
    }, script);
  const state = `(() => ({
    home: document.querySelector('[data-testid="home-screen"]') !== null,
    workspace: document.querySelector('[data-testid="workspace"]') !== null,
    notices: Array.from(document.querySelectorAll('[data-testid="notice"]')).map((n) => n.textContent),
    cards: Array.from(document.querySelectorAll('[data-testid="project-card"]')).map((n) => n.getAttribute('data-project-name')),
    idle: window.__ptk ? window.__ptk.isIdle() : false,
  }))()`;
  await expect
    .poll(async () => readPage(state), { timeout: 30_000 })
    .toEqual({ home: true, workspace: false, notices: [CRASH_NOTICE], cards: ['Survives a Crash'], idle: true });
  expect(app.readLog()).toMatch(/ERROR \[main\] the window's page is gone: reason=(crashed|killed)/);
  expect(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

  // The notice is for that one reload: after a normal restart it is not shown again.
  await app.relaunch();
  await expect(app.page.getByTestId('project-card')).toHaveCount(1);
  await expect(app.page.getByTestId('notice')).toHaveCount(0);
});

test('a project file that is not in order is refused with a plain message, and nothing in its folder is changed', async ({ app }) => {
  const storage = need(app.storage, 'storage');
  await createProject(app, 'Damaged');
  await app.page.getByTestId('back-to-projects').click();
  await createProject(app, 'From The Future');
  await app.page.getByTestId('back-to-projects').click();
  await createProject(app, 'Healthy');
  await app.close();

  const damaged = path.join(storage.libraryDir, 'Damaged');
  const future = path.join(storage.libraryDir, 'From The Future');
  // Damaged: the file is cut off in the middle; a perfectly good backup lies next to it.
  const good = fs.readFileSync(path.join(damaged, 'project.json'), 'utf8');
  fs.writeFileSync(path.join(damaged, 'project.json.bak'), good);
  fs.writeFileSync(path.join(damaged, 'project.json'), good.slice(0, Math.floor(good.length / 2)));
  // From the future: a higher schema version.
  const futureFile = JSON.parse(fs.readFileSync(path.join(future, 'project.json'), 'utf8')) as Record<string, unknown>;
  futureFile.schemaVersion = 999;
  futureFile.appVersion = '9.9.9';
  fs.writeFileSync(path.join(future, 'project.json'), JSON.stringify(futureFile));
  // A folder without project.json is not a project and is not listed.
  fs.mkdirSync(path.join(storage.libraryDir, 'Just A Folder'));
  fs.writeFileSync(path.join(storage.libraryDir, 'Just A Folder', 'notes.txt'), 'x');
  // A stale temp file of a crashed save, old enough to be cleared; it must stay where the open is refused.
  const staleName = '.project.json.123-deadbeef.tmp';
  for (const folder of [damaged, path.join(storage.libraryDir, 'Healthy')]) {
    const stale = path.join(folder, staleName);
    fs.writeFileSync(stale, 'half a save');
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(stale, old, old);
  }
  const before = snapshot(storage.libraryDir);

  await app.relaunch();
  const { page } = app;
  const cards = page.getByTestId('project-card');
  await expect(cards).toHaveCount(3);
  await expect(page.locator('[data-project-name="Healthy"]')).toHaveAttribute('data-status', 'opens');
  const damagedCard = page.locator('[data-project-name="Damaged"]');
  const futureCard = page.locator('[data-project-name="From The Future"]');
  await expect(damagedCard).toHaveAttribute('data-status', 'cannot-open');
  await expect(damagedCard).toContainText('This project cannot be opened: the project file is damaged and cannot be read. Nothing has been deleted.');
  await expect(futureCard).toHaveAttribute('data-status', 'cannot-open');
  // Listing alone changes nothing.
  expect(snapshot(storage.libraryDir)).toEqual(before);

  // Clicking a refused project says why and stays on Home.
  await damagedCard.click();
  const notice = page.getByTestId('notice');
  await expect(notice).toHaveText('This project cannot be opened: the project file is damaged and cannot be read. Nothing has been deleted.');
  await expect(notice).toHaveAttribute('data-kind', 'error');
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await expect(page.getByTestId('workspace')).toHaveCount(0);
  await notice.getByTestId('notice-close').click();

  await futureCard.click();
  await expect(notice).toContainText(/This project was saved by (a newer version of Pipe Takeoff|Pipe Takeoff 9\.9\.9)\. This is \d+\.\d+\.\d+\. Install (the newer|that) version( or newer)? to open it\./);
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await app.idle();

  // Nothing was written, renamed or deleted: not the damaged file, not the backup, not the stale temp file.
  expect(snapshot(storage.libraryDir)).toEqual(before);
  expect(app.readLog()).toContain('open refused for "Damaged": unreadable');
  expect(app.readLog()).toContain('open refused for "From The Future": newer-version');

  // A refused project cannot be saved over, even with a valid file and its real handle.
  const summaries = await native<ProjectSummary[]>(app, (api) => api.libraryList());
  const healthy = need(summaries.find((s) => s.name === 'Healthy'), 'healthy project');
  const refusedOne = need(summaries.find((s) => s.folderName === 'Damaged'), 'damaged project');
  const loaded: IpcReply<LoadResult> = await app.page.evaluate(async (h) => (window as unknown as { ptkNative: PtkNativeApi }).ptkNative.projectLoad(h), healthy.handle);
  if (loaded.kind !== 'value' || !loaded.value.ok) throw new Error('the healthy project did not load');
  const overwrite = await app.page.evaluate(
    async ([h, file]) => (window as unknown as { ptkNative: PtkNativeApi }).ptkNative.projectSave(h, file),
    [refusedOne.handle, loaded.value.file] as const,
  );
  expect(overwrite).toMatchObject({ kind: 'error', error: { code: 'refused' } });
  expect(fs.readFileSync(path.join(damaged, 'project.json'), 'utf8')).toBe(good.slice(0, Math.floor(good.length / 2)));

  // The healthy project opened (above): only there was the stale temp file cleared.
  expect(fs.existsSync(path.join(storage.libraryDir, 'Healthy', staleName))).toBe(false);
  expect(fs.existsSync(path.join(damaged, staleName))).toBe(true);
});

test('saving through the page writes project.json atomically and keeps the previous save as the backup', async ({ app }) => {
  const storage = need(app.storage, 'storage');
  await createProject(app, 'Saved Twice', 'J-7');
  const folder = path.join(storage.libraryDir, 'Saved Twice');
  const first = fs.readFileSync(path.join(folder, 'project.json'), 'utf8');

  const result = await app.page.evaluate(async () => {
    const api = (window as unknown as { ptkNative: PtkNativeApi }).ptkNative;
    const listed = await api.libraryList();
    if (listed.kind !== 'value') throw new Error('list failed');
    const handle = listed.value[0]?.handle;
    if (handle === undefined) throw new Error('no project');
    const loaded = await api.projectLoad(handle);
    if (loaded.kind !== 'value' || !loaded.value.ok) throw new Error('load failed');
    const file = loaded.value.file;
    // Five saves at once, each with a later time: they must be written one after the other, the last one last.
    const saves = [1, 2, 3, 4, 5].map((n) => api.projectSave(handle, { ...file, savedAt: `2027-01-0${String(n)}T00:00:00.000Z` }));
    return Promise.all(saves);
  });
  expect(result).toEqual(Array.from({ length: 5 }, () => ({ kind: 'value', value: { ok: true } })));

  const parsed = parseProjectFile(fs.readFileSync(path.join(folder, 'project.json'), 'utf8'));
  expect(parsed.ok).toBe(true);
  if (parsed.ok) expect(parsed.file.savedAt).toBe('2027-01-05T00:00:00.000Z');
  // The previous save is the backup; no temp file is left.
  const backup = parseProjectFile(fs.readFileSync(path.join(folder, 'project.json.bak'), 'utf8'));
  expect(backup.ok).toBe(true);
  if (backup.ok) expect(backup.file.savedAt).toBe('2027-01-04T00:00:00.000Z');
  expect(fs.readdirSync(folder).sort()).toEqual(['project.json', 'project.json.bak']);
  expect(first).toContain('"name": "Saved Twice"');
});

test('errors of the page reach the log file: console errors, uncaught errors, and shell.log', async ({ app }) => {
  app.allowConsoleError(/a console error for the log test/);
  app.allowPageError(/an uncaught error for the log test/);
  const { page } = app;
  await page.evaluate(() => {
    console.error('a console error for the log test');
    const api = (window as unknown as { ptkNative: PtkNativeApi }).ptkNative;
    void api.shellLog('warn', 'a warning sent through shell.log\nwith a second line');
    setTimeout(() => {
      throw new Error('an uncaught error for the log test');
    }, 0);
  });
  // The uncaught error is shown, not swallowed.
  await expect(page.getByTestId('error-dialog')).toBeVisible();
  await expect(page.getByTestId('error-message')).toHaveText('an uncaught error for the log test');
  await page.getByTestId('error-close').click();

  await expect.poll(() => app.readLog()).toContain('an uncaught error for the log test');
  const log = app.readLog();
  expect(log).toMatch(/ERROR \[page-console\] a console error for the log test/);
  expect(log).toMatch(/WARN {2}\[page\] a warning sent through shell\.log/);
  expect(log).toMatch(/ERROR \[page\] an uncaught error: an uncaught error for the log test/);
  // One entry per line: a line break in a message cannot forge a second entry.
  for (const line of log.split('\n').filter((l) => l !== '')) expect(line).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z (DEBUG|INFO |WARN |ERROR) \[[a-z-]+\] /);
});

test('a window whose page main has replaced closes at once: nobody is left to ask', async ({ app }) => {
  const electronApp = need(app.electronApp, 'Electron application');
  await createProject(app, 'Replaced Page');
  await app.idle();
  // The page loaded below is one the program does not have; what matters is that it is not the program's page.
  app.allowConsoleError(/Failed to load resource: the server responded with a status of 404/);
  // The program's page is waiting to be asked before the window closes. Main then loads
  // another page into the window (as it does after a crash, and as the Stage 1a gate does
  // with its own pages): the page that was waiting is gone and can never answer.
  await electronApp.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win === undefined) throw new Error('no window');
    await win.loadURL('app://renderer/assets/').catch(() => undefined);
  });
  const exited = new Promise<void>((resolve) => electronApp.process().once('exit', () => resolve()));
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await exited;
  const log = app.readLog();
  expect(log).toContain('quit (exit code 0)');
  expect(log).not.toContain('did not answer the close request');
});
