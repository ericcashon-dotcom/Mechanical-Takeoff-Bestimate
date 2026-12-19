/**
 * Saving and reopening (docs/ARCHITECTURE.md sections 6, 8.9 step 1 and 12), as far as it
 * goes without a canvas: create a project, add a file through "Add files…", see it saved,
 * close the program, start it again, and find the document and the stored file back.
 *
 * The rasterizer is not part of these tests. `__ptk.useCopyOnlyImporter()` makes "Add
 * files…" do the copy (the real `Platform.sources.add`) and add the source with no sheets,
 * so the drop zone stays on screen and nothing is drawn.
 *
 * How a file gets chosen:
 *   electron   main's own dialog is replaced, in the main process, by one that answers with
 *              the paths the test names. Everything after the dialog is the real program;
 *   browser    the file input that plays main's dialog is answered by the test tool.
 *
 * The files are made here, under tmp/: the copy looks at a file's first bytes and at
 * nothing else, so these tests need none of the generated test drawings (and run where
 * those are not generated, such as the Windows workflow).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../../scripts/paths.mjs';
import { parseProjectFile } from '../../src/core/index';
import type { ProjectDoc, Source } from '../../src/core/index';
import { createProject, expect, test } from './support/fixtures';
import type { AppUnderTest } from './support/fixtures';

const PLAN = 'Plan M-101.pdf';
const BLANK = 'blank page.pdf';
const PNG = 'scan.png';
const TEXT_NAMED_PDF = 'not-a-pdf.pdf';

/** Bytes that are the same in every run and never repeat in step with a read piece. */
function filler(size: number, seed: number): Buffer {
  const out = Buffer.alloc(size);
  let x = seed >>> 0;
  for (let i = 0; i < size; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

const CONTENT: Readonly<Record<string, () => Buffer>> = {
  // Larger than two of the pieces a source is read back in (256 KiB), and not a whole number of them.
  [PLAN]: () => Buffer.concat([Buffer.from('%PDF-1.7\n', 'latin1'), filler(700_001, 1)]),
  [BLANK]: () => Buffer.concat([Buffer.from('%PDF-1.4\n', 'latin1'), filler(11_590, 2)]),
  [PNG]: () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), filler(2_000, 3)]),
  [TEXT_NAMED_PDF]: () => Buffer.from('This is a text file that somebody named .pdf.\n', 'utf8'),
};

let filesDir: string | null = null;

/** The path of one of the files above, written on first use into a folder of this test worker. */
function fixture(name: string): string {
  const make = CONTENT[name];
  if (make === undefined) throw new Error(`no such test file: ${name}`);
  if (filesDir === null) {
    fs.mkdirSync(path.join(tmpDir, 'e2e'), { recursive: true });
    filesDir = fs.mkdtempSync(path.join(tmpDir, 'e2e', 'files-'));
  }
  const file = path.join(filesDir, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, make());
  return file;
}

/** SHA-256 by Node's own implementation: independent of the program's (main hashes while it copies; the page uses Web Crypto). */
function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Presses "Add files…" and chooses these files in the dialog. */
async function addFiles(app: AppUnderTest, files: readonly string[], options: { clickInPage?: boolean } = {}): Promise<void> {
  const { page } = app;
  if (app.kind === 'electron') {
    if (app.electronApp === null) throw new Error('no Electron application');
    await app.electronApp.evaluate(({ dialog }, paths) => {
      (dialog as unknown as { showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }> }).showOpenDialog = () => Promise.resolve({ canceled: paths.length === 0, filePaths: [...paths] });
    }, files);
    // After a navigation main refused, the test tool would wait for it to finish for ever:
    // the button is then pressed from inside the page.
    if (options.clickInPage === true) await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-testid="add-files"]')?.click());
    else await page.getByTestId('add-files').click();
  } else {
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('add-files').click();
    await (await chooser).setFiles([...files]);
  }
}

async function documentNow(app: AppUnderTest): Promise<ProjectDoc> {
  const doc = await app.page.evaluate(() => window.__ptk?.document() ?? null);
  if (doc === null) throw new Error('no project is open');
  return doc;
}

async function sourcesNow(app: AppUnderTest): Promise<Source[]> {
  return Object.values((await documentNow(app)).sources).sort((a, b) => a.originalName.localeCompare(b.originalName));
}

/** Waits until the open document has this many sources. Nothing is said about the save. */
async function waitForSources(app: AppUnderTest, count: number): Promise<void> {
  await app.page.waitForFunction((n) => Object.keys(window.__ptk?.document()?.sources ?? {}).length === n, count, { timeout: 60_000 });
}

/** The one project folder of an Electron test. */
function projectFolder(app: AppUnderTest): string {
  if (app.storage === null) throw new Error('no storage');
  const folders = fs.readdirSync(app.storage.libraryDir);
  expect(folders).toHaveLength(1);
  return path.join(app.storage.libraryDir, folders[0] ?? '');
}

function savedDocument(folder: string): ProjectDoc {
  const parsed = parseProjectFile(fs.readFileSync(path.join(folder, 'project.json'), 'utf8'));
  if (!parsed.ok) throw new Error(`project.json does not read ok: ${JSON.stringify(parsed)}`);
  return parsed.file.doc;
}

async function openTheOnlyProject(app: AppUnderTest): Promise<void> {
  const card = app.page.getByTestId('project-card');
  await expect(card).toHaveCount(1);
  await card.click();
  await expect(app.page.getByTestId('workspace')).toBeVisible();
  await app.idle();
}

test('add a file, see it saved, close the program, start it again: the document and the stored file are back', async ({ app }) => {
  const { page } = app;
  const planBytes = fs.readFileSync(fixture(PLAN));
  const blankBytes = fs.readFileSync(fixture(BLANK));

  await createProject(app, 'Persistence');
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  await expect(page.getByTestId('save-status')).toHaveText('✓ Saved');
  await expect(page.getByTestId('drop-zone')).toContainText('This project has no drawings yet');
  await page.evaluate(() => window.__ptk?.useCopyOnlyImporter());

  await addFiles(app, [fixture(PLAN), fixture(BLANK)]);
  await waitForSources(app, 2);
  await app.idle();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  await expect(page.getByTestId('import-progress')).toHaveCount(0);
  await expect(page.getByTestId('notice')).toHaveCount(0);

  // What the document says about the two files, against the files themselves.
  const added = await sourcesNow(app);
  expect(added.map((s) => s.originalName)).toEqual([BLANK, PLAN]);
  const [blank, plan] = added;
  if (blank === undefined || plan === undefined) throw new Error('two sources expected');
  expect(plan).toMatchObject({ kind: 'pdf', file: `${plan.id}.pdf`, byteLength: planBytes.byteLength, sha256: sha256(planBytes) });
  expect(blank).toMatchObject({ kind: 'pdf', file: `${blank.id}.pdf`, byteLength: blankBytes.byteLength, sha256: sha256(blankBytes) });
  expect(plan.id).not.toBe(blank.id);

  // Read back through the platform's byte-range reader, in pieces, as the rasterizer will.
  expect(await page.evaluate((file) => window.__ptk?.readSource(file), plan.file)).toEqual({ byteLength: planBytes.byteLength, sha256: sha256(planBytes) });
  expect(await page.evaluate((file) => window.__ptk?.readSource(file), blank.file)).toEqual({ byteLength: blankBytes.byteLength, sha256: sha256(blankBytes) });

  if (app.kind === 'electron') {
    // On disk: the copies under their stored names, byte for byte, nothing else beside
    // them, and a project.json that names them.
    const folder = projectFolder(app);
    // (project.json.bak is the file as it was before this save: the empty project.)
    expect(fs.readdirSync(folder).sort()).toEqual(['project.json', 'project.json.bak', 'sources']);
    expect(fs.readdirSync(path.join(folder, 'sources')).sort()).toEqual([blank.file, plan.file].sort());
    expect(fs.readFileSync(path.join(folder, 'sources', plan.file)).equals(planBytes)).toBe(true);
    expect(fs.readFileSync(path.join(folder, 'sources', blank.file)).equals(blankBytes)).toBe(true);
    expect(Object.values(savedDocument(folder).sources).sort((a, b) => a.originalName.localeCompare(b.originalName))).toEqual(added);
    // The original files were read, never changed.
    expect(fs.readFileSync(fixture(PLAN)).equals(planBytes)).toBe(true);

    // Close the program and start it again on the same storage.
    await app.relaunch();
  } else {
    // The in-memory backend does not outlive its page, so the browser's "again" is leaving
    // the project and opening it from Home.
    await page.getByTestId('back-to-projects').click();
    await expect(page.getByTestId('home-screen')).toBeVisible();
  }

  await openTheOnlyProject(app);
  await expect(app.page.getByTestId('project-name')).toHaveText('Persistence');
  await expect(app.page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  expect(await sourcesNow(app)).toEqual(added);
  expect(await app.page.evaluate((file) => window.__ptk?.readSource(file), plan.file)).toEqual({ byteLength: planBytes.byteLength, sha256: sha256(planBytes) });
  expect(await app.page.evaluate((file) => window.__ptk?.readSource(file), blank.file)).toEqual({ byteLength: blankBytes.byteLength, sha256: sha256(blankBytes) });
});

test('a file that is not a PDF is refused in words, whatever it is called, and nothing is copied or saved', async ({ app }) => {
  const { page } = app;
  await createProject(app, 'Refusals');
  await page.evaluate(() => window.__ptk?.useCopyOnlyImporter());
  const before = app.kind === 'electron' ? fs.readFileSync(path.join(projectFolder(app), 'project.json'), 'utf8') : '';

  // A PNG, a text file that somebody named .pdf, and one real PDF, in one batch.
  await addFiles(app, [fixture(PNG), fixture(TEXT_NAMED_PDF), fixture(BLANK)]);
  await waitForSources(app, 1);
  await app.idle();

  const notices = page.getByTestId('notice');
  await expect(notices).toHaveCount(2);
  await expect(notices.filter({ hasText: PNG })).toHaveText(new RegExp(`${PNG.replace('.', '\\.')}: This version can only add PDF files\\.`));
  await expect(notices.filter({ hasText: TEXT_NAMED_PDF })).toHaveText(new RegExp(`${TEXT_NAMED_PDF.replace(/\./g, '\\.')}: This version can only add PDF files\\.`));
  for (const kind of await notices.evaluateAll((list) => list.map((el) => el.getAttribute('data-kind')))) expect(kind).toBe('error');

  const sources = await sourcesNow(app);
  expect(sources.map((s) => s.originalName)).toEqual([BLANK]);
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');

  if (app.kind !== 'electron') return;
  const folder = projectFolder(app);
  // Only the PDF was copied: no copy, and no temp file, of the two that were refused.
  expect(fs.readdirSync(path.join(folder, 'sources'))).toEqual([sources[0]?.file]);
  expect(fs.readFileSync(path.join(folder, 'project.json'), 'utf8')).not.toBe(before);
  expect(Object.keys(savedDocument(folder).sources)).toEqual([sources[0]?.id]);
});

test('cancelling the dialog changes nothing', async ({ app }) => {
  test.skip(app.kind !== 'electron', 'the test tool cannot cancel the browser file dialog');
  const { page } = app;
  await createProject(app, 'Cancelled');
  await page.evaluate(() => window.__ptk?.useCopyOnlyImporter());
  const folder = projectFolder(app);
  const before = fs.readFileSync(path.join(folder, 'project.json'), 'utf8');
  await addFiles(app, []);
  await app.idle();
  await expect(page.getByTestId('add-files')).toBeEnabled();
  await expect(page.getByTestId('notice')).toHaveCount(0);
  expect(Object.keys((await documentNow(app)).sources)).toEqual([]);
  expect(fs.readdirSync(folder)).toEqual(['project.json']);
  expect(fs.readFileSync(path.join(folder, 'project.json'), 'utf8')).toBe(before);
});

for (const how of ['closing the window', 'quitting the program', 'closing the window after the page tried to navigate away'] as const) {
  test(`${how} while a change is still waiting to be saved writes it first`, async ({ app }) => {
    test.skip(app.kind !== 'electron', 'the window and the disk are the Electron program\'s');
    const { page } = app;
    const electronApp = app.electronApp;
    if (electronApp === null) throw new Error('no Electron application');
    await createProject(app, 'Close Flush');
    if (how === 'closing the window after the page tried to navigate away') {
      // A navigation that main refuses leaves the page where it is, still waiting to be
      // asked before the window closes: the close below must still flush (a regression:
      // the refused navigation used to make main forget the page, and the close skipped the flush).
      await page.evaluate(() => {
        window.location.href = 'https://example.invalid/away';
      });
      await expect.poll(() => app.readLog()).toContain('blocked navigation to https://example.invalid');
      expect(page.url()).toBe('app://renderer/index.html');
    }
    await page.evaluate(() => window.__ptk?.useCopyOnlyImporter());
    const folder = projectFolder(app);
    expect(Object.keys(savedDocument(folder).sources)).toEqual([]);

    // The window is closed the way its close button closes it (BrowserWindow.close() in the
    // main process; a page that calls window.close() itself is not asked first), and at once
    // when the document gets its source: long before the save that change schedules would
    // run by itself. The page says so on its console in that very frame; main, which hears
    // the page's console, closes the window on that word.
    // Quitting (section 13, before-quit) closes the window too, so it is asked the same way.
    await electronApp.evaluate(({ app: program, BrowserWindow }, quit) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win === undefined) throw new Error('no window');
      win.webContents.on('console-message', (event) => {
        if (!event.message.startsWith('e2e close-flush:')) return;
        if (quit) program.quit();
        else win.close();
      });
    }, how === 'quitting the program');
    await page.evaluate(() => {
      const native = (window as unknown as { ptkNative: { shellLog(level: string, message: string): Promise<unknown> } }).ptkNative;
      const look = (): void => {
        const hook = window.__ptk;
        if (hook === undefined || Object.keys(hook.document()?.sources ?? {}).length === 0) {
          requestAnimationFrame(look);
          return;
        }
        const line = `e2e close-flush: closing with idle=${String(hook.isIdle())} state=${hook.saveState()?.kind ?? 'none'}`;
        // To the log file, because the page is gone afterwards; then the word main closes on.
        void native.shellLog('info', line);
        console.info(line);
      };
      requestAnimationFrame(look);
    });
    const exited = new Promise<void>((resolve) => electronApp.process().once('exit', () => resolve()));
    await addFiles(app, [fixture(BLANK)], { clickInPage: how === 'closing the window after the page tried to navigate away' });
    await exited;

    // The program is gone. When the window was asked to close the change was not on disk
    // yet (the page said so, and the log has it), and now it is in the project file.
    const log = app.readLog();
    expect(log).toContain('e2e close-flush: closing with idle=false state=saving');
    const asked = log.indexOf('the window is closing: saving what is not saved yet');
    const done = log.indexOf('the window is closing: saved');
    expect(asked).toBeGreaterThan(-1);
    expect(done).toBeGreaterThan(asked);
    expect(log.indexOf('quit (exit code 0)')).toBeGreaterThan(done);
    expect(log).not.toContain('did not answer the close request');
    const saved = Object.values(savedDocument(folder).sources);
    expect(saved.map((s) => s.originalName)).toEqual([BLANK]);
    expect(fs.readdirSync(path.join(folder, 'sources'))).toEqual([saved[0]?.file]);
    expect(fs.readdirSync(folder).filter((name) => name.endsWith('.tmp'))).toEqual([]);

    // And it opens again with it.
    await app.relaunch();
    await openTheOnlyProject(app);
    expect((await sourcesNow(app)).map((s) => s.originalName)).toEqual([BLANK]);
    await expect(app.page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  });
}

test('a save that fails shows "Not saved" with its cause and stays until a save succeeds', async ({ app }) => {
  test.skip(app.kind !== 'electron', 'the disk is the Electron program\'s');
  const { page } = app;
  await createProject(app, 'Not Saved');
  await page.evaluate(() => window.__ptk?.useCopyOnlyImporter());
  const folder = projectFolder(app);
  const projectFile = path.join(folder, 'project.json');
  const goodText = fs.readFileSync(projectFile, 'utf8');

  // A folder stands where project.json has to go: the new file cannot take its place.
  fs.rmSync(projectFile);
  fs.mkdirSync(projectFile);

  await addFiles(app, [fixture(BLANK)]);
  await waitForSources(app, 1);
  const status = page.getByTestId('save-status');
  await expect(status).toHaveAttribute('data-state', 'not-saved');
  await expect(status).toHaveText(/^Not saved — \S/);
  await app.idle();
  // It does not go away by itself, and the document in the window is not rolled back.
  await expect(status).toHaveAttribute('data-state', 'not-saved');
  expect(Object.keys((await documentNow(app)).sources)).toHaveLength(1);
  expect(fs.statSync(projectFile).isDirectory()).toBe(true);
  expect(fs.readdirSync(folder).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  expect(app.readLog()).toContain('save failed for "Not Saved"');

  // The obstacle goes away; the next change is saved, and with it the one that was not.
  fs.rmdirSync(projectFile);
  fs.writeFileSync(projectFile, goodText);
  await addFiles(app, [fixture(PLAN)]);
  await waitForSources(app, 2);
  await expect(status).toHaveAttribute('data-state', 'saved');
  await app.idle();
  expect(Object.values(savedDocument(folder).sources).map((s) => s.originalName).sort()).toEqual([BLANK, PLAN].sort());
});

test('tiles, the tile manifest and a thumbnail go through the platform, come back byte for byte, and are still there after a restart', async ({ app }) => {
  await createProject(app, 'Stores');
  const projectId = (await documentNow(app)).id;
  // Ids in the core's form; the program makes such ids itself when a file is added.
  const sheetId = 'Sheet0000001';
  const set = { projectId, sheetId, recipeId: '0123456789abcdef' };
  const tileA = filler(40_000, 7).toString('hex');
  const tileB = filler(1_234, 8).toString('hex');
  const thumb = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), filler(5_000, 9)]).toString('hex');
  const manifest = {
    recipe: { rasterVersion: 1, renderer: 'pdfjs-dist@6.5.438', chromium: 156, source: { file: 'Source000001.pdf', byteLength: 700_010, pageIndex: 0 }, widthPx: 9600, heightPx: 7200, pxPerPoint: 200 / 72, tileSize: 512 },
    format: 'webp-lossless',
    complete: false,
    blocksDone: [0],
    provisionalLevels: [],
    notes: [],
    createdAt: '2026-12-18T10:00:00.000Z',
    lastUsedAt: '2026-12-18T10:00:00.000Z',
  };
  const manifestHex = Buffer.from(JSON.stringify(manifest), 'utf8').toString('hex');
  /** Runs one call of the two stores in the page; a refusal comes back as its message. */
  const stores = (call: string, ...args: unknown[]): Promise<unknown> =>
    app.page.evaluate(
      async ([name, list]) => {
        const hook = window.__ptk;
        if (hook === undefined) throw new Error('no test hook');
        const fn = (hook.stores as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name];
        if (fn === undefined) throw new Error(`no such call: ${name}`);
        try {
          return await fn(...list);
        } catch (err) {
          return { refused: err instanceof Error ? err.message : String(err) };
        }
      },
      [call, args] as const,
    );

  // Nothing is there before anything was written.
  expect(await stores('tilesIndex', set)).toBeNull();
  expect(await stores('tilesRead', { set, name: '0/0_0.webp' })).toBeNull();
  expect(await stores('thumbsRead', sheetId)).toBeNull();

  expect(await stores('tilesWrite', { set, name: '0/0_0.webp' }, tileA)).toBeUndefined();
  expect(await stores('tilesWrite', { set, name: '3/1_2.jpg' }, tileB)).toBeUndefined();
  expect(await stores('tilesWrite', { set, name: 'manifest.json' }, manifestHex)).toBeUndefined();
  expect(await stores('thumbsWrite', sheetId, thumb)).toBeUndefined();

  const check = async (): Promise<void> => {
    expect(await stores('tilesIndex', set)).toEqual(manifest);
    expect(await stores('tilesRead', { set, name: '0/0_0.webp' })).toEqual({ type: 'image/webp', hex: tileA });
    expect(await stores('tilesRead', { set, name: '3/1_2.jpg' })).toEqual({ type: 'image/jpeg', hex: tileB });
    expect(await stores('tilesRead', { set, name: '0/1_0.webp' })).toBeNull();
    expect(await stores('thumbsRead', sheetId)).toEqual({ type: 'image/png', hex: thumb });
  };
  await check();

  // A stored thumbnail is never replaced (it is the reference of the content check), and a
  // name or id that is not in the checked form is refused; the page's console stays clean
  // because the refusals come back as answers.
  expect(await stores('thumbsWrite', sheetId, '00')).toEqual({ refused: expect.stringContaining('already has a thumbnail') });
  expect(await stores('thumbsWrite', '..', '00')).toEqual({ refused: expect.stringContaining('not a well-formed id') });
  expect(await stores('tilesWrite', { set, name: '../0_0.webp' }, '00')).toEqual({ refused: expect.stringContaining('tile') });
  expect(await stores('tilesWrite', { set: { ...set, recipeId: '..' }, name: '0/0_0.webp' }, '00')).toEqual({ refused: expect.stringContaining('recipeId') });
  expect(await stores('tilesWrite', { set, name: 'manifest.json' }, Buffer.from('{}', 'utf8').toString('hex'))).toEqual({ refused: expect.stringContaining('manifest') });
  await check();

  if (app.kind === 'electron') {
    if (app.storage === null) throw new Error('no storage');
    // On disk where sections 7 and 8.8 put them, and nowhere else.
    const setDir = path.join(app.storage.cacheDir, projectId, sheetId, set.recipeId);
    expect(fs.readdirSync(setDir).sort()).toEqual(['0', '3', 'manifest.json']);
    expect(fs.readFileSync(path.join(setDir, '0', '0_0.webp')).toString('hex')).toBe(tileA);
    expect(fs.readFileSync(path.join(setDir, '3', '1_2.jpg')).toString('hex')).toBe(tileB);
    expect(JSON.parse(fs.readFileSync(path.join(setDir, 'manifest.json'), 'utf8'))).toEqual(manifest);
    const thumbsDir = path.join(projectFolder(app), 'thumbs');
    expect(fs.readdirSync(thumbsDir)).toEqual([`${sheetId}.png`]);
    expect(fs.readFileSync(path.join(thumbsDir, `${sheetId}.png`)).toString('hex')).toBe(thumb);

    // The program is closed and started again: both stores still answer the same.
    await app.relaunch();
    await openTheOnlyProject(app);
    await check();
  }

  // Clearing the set deletes its tiles and manifest; the thumbnail belongs to the project and stays.
  expect(await stores('tilesClear', set)).toBeUndefined();
  expect(await stores('tilesIndex', set)).toBeNull();
  expect(await stores('tilesRead', { set, name: '0/0_0.webp' })).toBeNull();
  expect(await stores('thumbsRead', sheetId)).toEqual({ type: 'image/png', hex: thumb });
  if (app.kind === 'electron' && app.storage !== null) expect(fs.existsSync(path.join(app.storage.cacheDir, projectId, sheetId, set.recipeId))).toBe(false);
});

/**
 * The cause the program gives when a folder stands where project.json must go. The same
 * obstacle fails differently on each system: on Linux the rename meets a folder (EISDIR); on
 * Windows the copy of the old file for the backup is refused (EPERM), which the program treats
 * as a sharing violation and retries. Seen on the Windows workflow, 2026-12-19.
 */
const BLOCKED_CAUSE =
  process.platform === 'win32'
    ? 'file in use by another program, or Windows did not allow the change (EPERM), retrying'
    : 'something else is in the way of the project file (EISDIR)';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('with the latest changes not saved, ← Projects and closing the window ask Try again / Close anyway / Stay; a rescue copy is kept; Try again saves and closes', async ({ app }) => {
  test.skip(app.kind !== 'electron', 'the window and the disk are the Electron program\'s');
  test.setTimeout(180_000);
  const { page } = app;
  const electronApp = app.electronApp;
  if (electronApp === null || app.storage === null) throw new Error('no Electron application');
  await createProject(app, 'Rescue Me');
  await page.evaluate(() => window.__ptk?.useCopyOnlyImporter());
  const folder = projectFolder(app);
  const projectFile = path.join(folder, 'project.json');
  const goodText = fs.readFileSync(projectFile, 'utf8');

  // A real refusal by the disk: a folder stands where project.json has to go.
  fs.rmSync(projectFile);
  fs.mkdirSync(projectFile);
  await addFiles(app, [fixture(BLANK)]);
  await waitForSources(app, 1);
  const status = page.getByTestId('save-status');
  await expect(status).toHaveAttribute('data-state', 'not-saved');
  await app.idle();

  // The rescue copy holds the work that the project file could not take.
  const rescueDir = path.join(app.storage.userDataDir, 'rescue');
  const rescued = fs.readdirSync(rescueDir);
  expect(rescued).toHaveLength(1);
  expect(rescued[0]).toMatch(/^Rescue Me-\d{8}T\d{6}Z\.json$/);
  const rescuedDoc = parseProjectFile(fs.readFileSync(path.join(rescueDir, rescued[0] ?? ''), 'utf8'));
  expect(rescuedDoc.ok && Object.values(rescuedDoc.file.doc.sources).map((s) => s.originalName)).toEqual([BLANK]);
  expect(app.readLog()).toContain(`was written to the rescue copy ${path.join(rescueDir, rescued[0] ?? '')}`);

  // ← Projects asks; Stay keeps the project open.
  const dialog = page.getByTestId('unsaved-dialog');
  await page.getByTestId('back-to-projects').click();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('unsaved-message')).toHaveText(
    `Your latest changes to Rescue Me are not saved in the project (${BLOCKED_CAUSE}). A copy is kept in Pipe Takeoff's rescue folder, next to its log files, as ${rescued[0] ?? ''}.`,
  );
  await expect(page.getByTestId('unsaved-message')).toHaveAttribute('data-leaving', 'project');
  await page.getByTestId('unsaved-stay').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('workspace')).toBeVisible();

  // Closing the window asks too, and main waits for the person, past its own 15 s limit.
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('unsaved-message')).toHaveAttribute('data-leaving', 'window');
  await page.waitForTimeout(16_000);
  expect(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await expect(dialog).toBeVisible();
  expect(app.readLog()).toContain('the page is asking the user before the window closes');
  expect(app.readLog()).not.toContain('did not answer the close request');
  // Stay: the window stays open.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

  // Asked again; the obstacle goes away; Try again saves, and the window closes.
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await expect(dialog).toBeVisible();
  fs.rmdirSync(projectFile);
  fs.writeFileSync(projectFile, goodText);
  const exited = new Promise<void>((resolve) => electronApp.process().once('exit', () => resolve()));
  await page.getByTestId('unsaved-try-again').click();
  await exited;
  expect(Object.values(savedDocument(folder).sources).map((s) => s.originalName)).toEqual([BLANK]);
  // The program never deletes a rescue copy.
  expect(fs.readdirSync(rescueDir)).toEqual(rescued);
});

test('Close anyway leaves the project with its work in the rescue copy only', async ({ app }) => {
  test.skip(app.kind !== 'electron', 'the window and the disk are the Electron program\'s');
  const { page } = app;
  if (app.storage === null) throw new Error('no storage');
  await createProject(app, 'Close Anyway');
  await page.evaluate(() => window.__ptk?.useCopyOnlyImporter());
  const folder = projectFolder(app);
  const projectFile = path.join(folder, 'project.json');
  fs.rmSync(projectFile);
  fs.mkdirSync(projectFile);
  await addFiles(app, [fixture(BLANK)]);
  await waitForSources(app, 1);
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'not-saved');
  await page.getByTestId('back-to-projects').click();
  await page.getByTestId('unsaved-close-anyway').click();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  expect(app.readLog()).toMatch(new RegExp(`left with changes that are not saved \\(${escapeRegExp(BLOCKED_CAUSE)}\\); rescue copy: Close Anyway-\\d{8}T\\d{6}Z\\.json`));
  expect(fs.readdirSync(path.join(app.storage.userDataDir, 'rescue'))).toHaveLength(1);
  fs.rmdirSync(projectFile);
});
