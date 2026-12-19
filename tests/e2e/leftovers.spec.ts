/**
 * Leftovers of an import (docs/ARCHITECTURE.md section 6): files in a project's
 * `sources/` and `thumbs/` that project.json does not name.
 *
 *   1. Closing the window while a real import is under way stops the import, waits for it
 *      (a bounded wait), and leaves no copy of the file and no thumbnail behind that the
 *      saved project does not name.
 *   2. Opening a project moves files that nothing names, and that are older than a minute,
 *      to the Recycle Bin (the clean-up); a file that is named, a young file, and a file
 *      whose name is not one the program gives are all left alone.
 *
 * Electron only: the folders on disk are the Electron program's.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProjectFile } from '../../src/core/index';
import type { ProjectDoc } from '../../src/core/index';
import { createProject, expect, test } from './support/fixtures';
import type { AppUnderTest } from './support/fixtures';
import { fixtureMissing, fixturePath } from './support/canvas';
import { chooseFiles } from './support/workspace';

const LONG = 'set-12-sheets.pdf';
const SHORT = 'blank-page.pdf';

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

function namesIn(folder: string, sub: 'sources' | 'thumbs'): string[] {
  const dir = path.join(folder, sub);
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}

/** What project.json names in each folder: the source copies, and a thumbnail per sheet. */
function namedBy(doc: ProjectDoc): { sources: string[]; thumbs: string[] } {
  return {
    sources: Object.values(doc.sources).map((s) => s.file).sort(),
    thumbs: Object.keys(doc.sheets).map((id) => `${id}.png`).sort(),
  };
}

async function openTheOnlyProject(app: AppUnderTest): Promise<void> {
  const card = app.page.getByTestId('project-card');
  await expect(card).toHaveCount(1);
  await card.click();
  await expect(app.page.getByTestId('workspace')).toBeVisible();
  await app.idle();
}

test('closing the window in the middle of a real import leaves no copy and no thumbnail that the project does not name', async ({ app }) => {
  test.skip(app.kind !== 'electron', 'the folders on disk are the Electron program\'s');
  const missing = fixtureMissing(LONG);
  test.skip(missing !== null, missing ?? '');
  const electronApp = app.electronApp;
  if (electronApp === null) throw new Error('no Electron application');
  const { page } = app;

  await createProject(app, 'Close During Import');
  const folder = projectFolder(app);
  await chooseFiles(app, [fixturePath(LONG)]);
  // Well into the file: the copy is in sources/, and some thumbnails are in thumbs/.
  await expect(page.getByTestId('import-progress')).toHaveText(/page ([3-9]|1[0-1]) of 12/, { timeout: 60_000 });
  await expect.poll(() => namesIn(folder, 'thumbs').length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(namesIn(folder, 'sources')).toHaveLength(1);

  const exited = new Promise<void>((resolve) => electronApp.process().once('exit', () => resolve()));
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
  await exited;

  const log = app.readLog();
  // The import stopped in time, and nothing was left unsaved.
  expect(log).not.toContain('did not stop within');
  expect(log).not.toContain('unsaved changes');
  expect(log).toMatch(/source \w+\.pdf discarded from "Close During Import"/);
  const doc = savedDocument(folder);
  const named = namedBy(doc);
  // The import did not finish, so the file is not in the project, and nothing of it is left.
  expect(Object.values(doc.sources).map((s) => s.originalName)).not.toContain(LONG);
  expect(namesIn(folder, 'sources')).toEqual(named.sources);
  expect(namesIn(folder, 'thumbs')).toEqual(named.thumbs);
  expect(log).toMatch(/thumbnail of sheet \w+ discarded/);
});

test('opening a project moves files nobody names, older than a minute, to the Recycle Bin, and leaves everything else', async ({ app }) => {
  test.skip(app.kind !== 'electron', 'the folders on disk are the Electron program\'s');
  const missing = fixtureMissing(SHORT);
  test.skip(missing !== null, missing ?? '');
  const { page } = app;

  await createProject(app, 'Clean Up');
  const folder = projectFolder(app);
  await chooseFiles(app, [fixturePath(SHORT)]);
  await expect(page.getByTestId('sheet-item')).toHaveCount(3, { timeout: 60_000 });
  await app.idle();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  const named = namedBy(savedDocument(folder));
  expect(named.sources).toHaveLength(1);
  expect(named.thumbs).toHaveLength(3);
  expect(namesIn(folder, 'sources')).toEqual(named.sources);
  expect(namesIn(folder, 'thumbs')).toEqual(named.thumbs);
  await app.close();

  // Leftovers of the kind a crash during an import leaves, two minutes old...
  const old = new Date(Date.now() - 2 * 60_000);
  const orphans = [path.join(folder, 'sources', 'S0rphanAAAAA.pdf'), path.join(folder, 'thumbs', 'T0rphanAAAAA.png')];
  // ...a leftover that is too young to touch (an import of another copy could be writing it)...
  const young = path.join(folder, 'sources', 'Y0ungAAAAAAA.pdf');
  // ...and a file whose name the program never gives, which is not the program's to remove.
  const foreign = path.join(folder, 'sources', 'notes.txt');
  for (const file of [...orphans, young, foreign]) fs.writeFileSync(file, 'leftover\n');
  for (const file of [...orphans, foreign]) fs.utimesSync(file, old, old);
  // The named files are made old too, so that only "named" keeps them.
  for (const name of named.sources) fs.utimesSync(path.join(folder, 'sources', name), old, old);
  for (const name of named.thumbs) fs.utimesSync(path.join(folder, 'thumbs', name), old, old);

  await app.relaunch();
  await openTheOnlyProject(app);
  await expect.poll(() => app.readLog(), { timeout: 20_000 }).toMatch(/clean-up of "[^"]+": removed thumbs\/T0rphanAAAAA\.png/);
  await expect.poll(() => app.readLog(), { timeout: 20_000 }).toMatch(/clean-up of "[^"]+": removed sources\/S0rphanAAAAA\.pdf/);
  const log = app.readLog();
  expect(log).not.toContain('was left in place');
  for (const file of orphans) expect(fs.existsSync(file), file).toBe(false);
  expect(fs.existsSync(young)).toBe(true);
  expect(fs.existsSync(foreign)).toBe(true);
  expect(namesIn(folder, 'sources')).toEqual([...named.sources, 'Y0ungAAAAAAA.pdf', 'notes.txt'].sort());
  expect(namesIn(folder, 'thumbs')).toEqual(named.thumbs);
  // The project is as it was.
  await expect(app.page.getByTestId('sheet-item')).toHaveCount(3);
});
