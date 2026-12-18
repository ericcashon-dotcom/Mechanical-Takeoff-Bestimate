/**
 * Screenshots for people to look at, saved under `<tmp>/screens/` (one set per backend):
 * Home empty, Home with two projects, the New project dialog, the workspace, and the
 * shared controls. The test only checks that each screen is there; whether it looks right
 * is judged by eye.
 */
import { createProject, expect, screenshotPath, test } from './support/fixtures';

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
