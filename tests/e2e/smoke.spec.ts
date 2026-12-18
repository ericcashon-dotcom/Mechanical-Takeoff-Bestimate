/**
 * The smoke test of the shell, on both backends: Home with its empty state, create a
 * project, the workspace with its regions, back to Home, the card is there. On Electron it
 * also looks at the disk: project.json exists in the temporary projects folder, reads `ok`
 * with the core's own reader, and the card is still there after the program is restarted.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProjectFile } from '../../src/core/index';
import { createProject, expect, test } from './support/fixtures';

test('create a project, see its workspace, go back, find its card', async ({ app }) => {
  const { page } = app;

  // Home, empty: never a blank window.
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await expect(page.getByTestId('home-empty')).toContainText('Create a project, then add your drawing PDFs');
  await expect(page.getByTestId('project-card')).toHaveCount(0);
  expect(await page.evaluate(() => window.__ptk?.platformKind)).toBe(app.kind);

  // New project.
  await page.getByTestId('home-empty-new-project').click();
  await expect(page.getByTestId('new-project-dialog')).toBeVisible();
  await expect(page.getByTestId('new-project-name')).toBeFocused();
  await page.keyboard.type('North Wing Bid 2/14');
  await page.getByTestId('new-project-job').fill('24-117');
  await page.getByTestId('new-project-create').click();

  // The workspace and its regions.
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(page.getByTestId('project-name')).toHaveText('North Wing Bid 2/14');
  await expect(page.getByTestId('back-to-projects')).toBeVisible();
  await expect(page.getByTestId('sheet-rail')).toContainText('Sheets (0)');
  await expect(page.getByTestId('canvas-host')).toBeVisible();
  await expect(page.getByTestId('status-hint')).toBeAttached();
  await expect(page).toHaveTitle('North Wing Bid 2/14 - Pipe Takeoff');

  // Back to Home: the card is there.
  await page.getByTestId('back-to-projects').click();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  const card = page.getByTestId('project-card');
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute('data-project-name', 'North Wing Bid 2/14');
  await expect(card).toHaveAttribute('data-status', 'opens');
  await expect(card).toContainText('Job 24-117');
  await expect(card).toContainText('Saved just now');
  await expect(card).toContainText('No sheets yet');
  await expect(page.getByTestId('home-empty')).toHaveCount(0);

  // Click to open.
  await card.click();
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(page.getByTestId('project-name')).toHaveText('North Wing Bid 2/14');

  if (app.kind !== 'electron' || app.storage === null) return;

  // Electron: the project is a real folder with a project.json the core reads as ok.
  const folder = path.join(app.storage.libraryDir, 'North Wing Bid 2-14');
  const file = path.join(folder, 'project.json');
  expect(fs.existsSync(file), `${file} exists`).toBe(true);
  const parsed = parseProjectFile(fs.readFileSync(file, 'utf8'));
  expect(parsed.ok).toBe(true);
  if (parsed.ok) {
    expect(parsed.file.doc.info.name).toBe('North Wing Bid 2/14');
    expect(parsed.file.doc.info.jobNumber).toBe('24-117');
    expect(parsed.file.doc.sheetOrder).toEqual([]);
  }
  // Nothing but the project file: no temp file left behind, no backup of a first save.
  expect(fs.readdirSync(folder)).toEqual(['project.json']);

  // Still there after the program is closed and started again on the same storage.
  await app.relaunch();
  const again = app.page.getByTestId('project-card');
  await expect(again).toHaveCount(1);
  await expect(again).toHaveAttribute('data-project-name', 'North Wing Bid 2/14');
  await again.click();
  await expect(app.page.getByTestId('project-name')).toHaveText('North Wing Bid 2/14');
});

test('two projects are listed newest first, and a second project of the same name gets its own folder', async ({ app }) => {
  const { page } = app;
  await createProject(app, 'Boiler Room');
  await page.getByTestId('back-to-projects').click();
  await expect(page.getByTestId('project-card')).toHaveCount(1);
  // savedAt has millisecond resolution; make sure the second save is later.
  await page.waitForTimeout(20);
  await createProject(app, 'boiler room');
  await page.getByTestId('back-to-projects').click();

  const cards = page.getByTestId('project-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toHaveAttribute('data-project-name', 'boiler room');
  await expect(cards.nth(1)).toHaveAttribute('data-project-name', 'Boiler Room');

  if (app.kind === 'electron' && app.storage !== null) {
    expect(fs.readdirSync(app.storage.libraryDir).sort()).toEqual(['Boiler Room', 'boiler room (2)']);
  }
});

test('the New project dialog asks for a name, and Esc leaves everything as it was', async ({ app }) => {
  const { page } = app;
  await page.getByTestId('home-new-project').click();
  await page.getByTestId('new-project-create').click();
  await expect(page.getByTestId('new-project-dialog')).toContainText('Type a name for the project.');
  await expect(page.getByTestId('new-project-dialog')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('new-project-dialog')).toHaveCount(0);
  await expect(page.getByTestId('home-new-project')).toBeFocused();
  await expect(page.getByTestId('home-empty')).toBeVisible();
  if (app.kind === 'electron' && app.storage !== null) expect(fs.readdirSync(app.storage.libraryDir)).toEqual([]);

  // Enter in the name box creates.
  await page.getByTestId('home-new-project').click();
  await page.getByTestId('new-project-name').fill('Typed and Enter');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(page.getByTestId('project-name')).toHaveText('Typed and Enter');
});
