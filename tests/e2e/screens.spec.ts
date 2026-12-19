/**
 * Screenshots for people to look at, saved under `<tmp>/screens/` (one set per backend):
 * Home empty, Home with two projects, the New project dialog, the empty workspace, the
 * shared controls, and the workspace with sheets in its rail. (The Calibrate distance
 * dialog is photographed by calibrate.spec.ts, numbers 11 to 15.) The test only checks
 * that each screen is there; whether it looks right is judged by eye.
 */
import { createProject, expect, screenshotPath, test } from './support/fixtures';
import { calibrateThroughDialog, chooseFiles, drawingFile, projectWithSheets, releaseImport, useStandInImport } from './support/workspace';

test('screenshots of Home, the New project dialog and the workspace', async ({ app }) => {
  const { page } = app;
  const shot = (name: string): Promise<Buffer> => page.screenshot({ path: screenshotPath(`${app.kind}-${name}.png`), animations: 'disabled' });

  await expect(page.getByTestId('home-empty')).toBeVisible();
  await shot('1-home-empty');

  await page.getByTestId('home-new-project').click();
  await page.getByTestId('new-project-name').fill('Riverside Clinic');
  await page.getByTestId('new-project-job').fill('24-117');
  await shot('2-new-project-dialog');
  await page.getByTestId('new-project-create').click();
  await expect(page.getByTestId('workspace')).toBeVisible();
  await app.idle();
  await shot('3-workspace');

  await page.getByTestId('back-to-projects').click();
  await expect(page.getByTestId('project-card')).toHaveCount(1);
  await createProject(app, 'North Wing Bid 2/14 with a long name that has to be cut off somewhere');
  await page.getByTestId('back-to-projects').click();
  await expect(page.getByTestId('project-card')).toHaveCount(2);
  await app.idle();
  await shot('4-home-two-projects');
});

test('screenshots of the shared controls', async ({ app }) => {
  const { page } = app;
  const shot = (name: string): Promise<Buffer> => page.screenshot({ path: screenshotPath(`${app.kind}-${name}.png`), animations: 'disabled' });
  // The browser backend writes its log to the console; the error dialog below logs one error.
  app.allowConsoleError(/A test error from the controls screen/);
  await page.evaluate(() => window.__ptk?.showControls());
  await expect(page.getByTestId('controls-screen')).toBeVisible();

  await page.getByTestId('controls-notice').click();
  await page.getByTestId('controls-notice-error').click();
  await page.getByTestId('controls-icon-button').hover();
  await expect(page.getByRole('tooltip', { name: 'More (M)', includeHidden: true })).toBeVisible();
  await shot('5-controls');

  await page.getByTestId('controls-open-confirm').click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await shot('6-confirm-dialog');
  await page.keyboard.press('Escape');

  await page.getByTestId('controls-error').click();
  await expect(page.getByTestId('error-dialog')).toBeVisible();
  await shot('7-error-dialog');
  await page.getByTestId('error-close').click();

  await page.getByTestId('controls-menu-area').click({ button: 'right' });
  await expect(page.getByTestId('controls-menu')).toBeVisible();
  await shot('8-context-menu');
  await page.keyboard.press('Escape');
});

test('screenshots of the workspace with three sheets in the rail', async ({ app }) => {
  const { page } = app;
  const shot = (name: string): Promise<Buffer> => page.screenshot({ path: screenshotPath(`${app.kind}-${name}.png`), animations: 'disabled' });

  // Three sheets without a canvas: two of them have a thumbnail, the third a placeholder.
  await projectWithSheets(app, 'Riverside Clinic', { 'M-100 Mechanical Plans.pdf': 2, 'P-201 Plumbing Riser.pdf': 1 }, { thumbnails: ['M-100 Mechanical Plans.pdf'] });
  await expect(page.getByTestId('sheet-item')).toHaveCount(3);
  await expect.poll(() => page.getByTestId('sheet-thumb').evaluateAll((all) => all.every((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0))).toBe(true);
  // What the canvas reports once a sheet is on it: the zoom in the status bar.
  await page.evaluate(() => window.__ptk?.workspace.viewChanged({ zoom: 0.62, cx: 4800, cy: 3600 }));
  await expect(page.getByTestId('status-zoom')).toHaveText('62%');
  // No scale yet: the amber chip, Draw disabled.
  await expect(page.getByTestId('scale-chip')).toHaveText('No scale');
  await page.getByTestId('tool-draw').hover();
  await expect(page.getByRole('tooltip', { name: 'Calibrate this sheet first (C)', includeHidden: true })).toBeVisible();
  await shot('9-workspace-three-sheets-no-scale');

  // The first sheet with its scale set: the chip, the mark in the rail, Draw, and the notice with Undo.
  await calibrateThroughDialog(app, `40' 6"`);
  await expect(page.getByTestId('scale-chip')).toHaveText('Scale set');
  await expect(page.getByTestId('notice-action')).toBeVisible();
  await page.getByTestId('sheet-item').nth(2).hover();
  await shot('10-workspace-three-sheets-scale-set');
  await app.idle();
});

test('screenshots of an import in progress and of a file that was not added', async ({ app }) => {
  const { page } = app;
  const shot = (name: string): Promise<Buffer> => page.screenshot({ path: screenshotPath(`${app.kind}-${name}.png`), animations: 'disabled' });

  await createProject(app, 'North Wing');
  await useStandInImport(app, { pages: { 'M-100 Mechanical Plans.pdf': 3 }, refuse: { 'Specs.pdf': { outcome: 'password', message: 'PasswordException: No password given' } }, hold: true });
  await chooseFiles(app, [drawingFile('Specs.pdf'), drawingFile('M-100 Mechanical Plans.pdf')]);
  const progress = page.getByTestId('import-progress');
  await expect(progress).toHaveText('Adding M-100 Mechanical Plans.pdf: page 1 of 3');
  await releaseImport(app);
  await expect(progress).toHaveText('Adding M-100 Mechanical Plans.pdf: page 2 of 3');
  await shot('16-import-progress');
  await releaseImport(app);
  await expect(progress).toHaveText('Adding M-100 Mechanical Plans.pdf: page 3 of 3');
  await releaseImport(app);
  await expect(page.getByTestId('sheet-item')).toHaveCount(3);
  await expect(progress).toHaveCount(0);
  await expect(page.locator('[data-testid="notice"][data-kind="error"]')).toHaveCount(1);
  await shot('17-file-not-added');
  await app.idle();
});
