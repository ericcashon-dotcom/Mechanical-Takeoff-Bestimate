/**
 * Screenshots of the bare slice for the owner to look at, at device scale factor 2, in the
 * Electron program: Home with one project, the workspace with its rail and a sheet, the
 * Calibrate dialog with its read-back, drawn runs with their length labels, and the project
 * opened again after a restart.
 *
 * Not part of the checks: it runs only when PTK_OWNER_SHOTS names a folder to write them to
 * (keep it under tmp/, which git ignores), and it needs a virtual display large enough for
 * a 1280 x 800 window at 200 %:
 *
 *   PTK_OWNER_SHOTS=tmp/owner-shots PTK_XVFB_SCREEN=2600x1700x24 \
 *     node scripts/run-e2e.mjs --project=electron owner-shots
 */
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../../scripts/paths.mjs';
import { createProject, expect, test } from './support/fixtures';
import type { AppUnderTest } from './support/fixtures';
import { canvasIdle, clickSheet, fixtureMissing, fixturePath, loadTruth, pointOf, truthPoints, viewAt } from './support/canvas';
import { chooseFiles, documentNow } from './support/workspace';

const FIXTURE = 'mixed-orientation.pdf';
const outDir = process.env.PTK_OWNER_SHOTS ?? '';
const missing = fixtureMissing(FIXTURE);
test.skip(outDir === '', 'only when PTK_OWNER_SHOTS names a folder');
test.skip(missing !== null, missing ?? '');

async function shot(app: AppUnderTest, name: string): Promise<void> {
  const dir = path.resolve(repoRoot, outDir);
  fs.mkdirSync(dir, { recursive: true });
  // The fade of a dialog or notice finished first (the screenshot would show it half way).
  await app.page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity));
  await app.page.screenshot({ path: path.join(dir, name), scale: 'device' });
}

async function windowSize(app: AppUnderTest, w: number, h: number): Promise<void> {
  const electronApp = app.electronApp;
  if (electronApp === null) throw new Error('no Electron application');
  await electronApp.evaluate(({ BrowserWindow }, [width, height]) => {
    const win = BrowserWindow.getAllWindows()[0];
    // The window opens maximised (section 15); a maximised window keeps its size.
    if (win?.isMaximized() === true) win.unmaximize();
    win?.setContentSize(width, height);
  }, [w, h] as const);
  await app.page.waitForFunction(([width, height]) => window.innerWidth === width && window.innerHeight === height, [w, h] as const);
}

test('screenshots of the bare slice for the owner, at 200 %', async ({ app }) => {
  test.skip(app.kind !== 'electron', 'the Electron program at a real scale factor');
  test.setTimeout(300_000);
  await app.relaunch({ args: ['--force-device-scale-factor=2'] });
  await windowSize(app, 1280, 800);
  const { page } = app;
  const tp = loadTruth(FIXTURE).pages[0];
  if (tp === undefined) throw new Error('no truth page');

  await createProject(app, 'Sample job');
  await chooseFiles(app, [fixturePath(FIXTURE)]);
  await expect(page.getByTestId('sheet-item')).toHaveCount(6, { timeout: 120_000 });
  await app.idle();
  await canvasIdle(app);
  await page.getByTestId('notice-close').click();
  await expect(page.getByTestId('notice')).toHaveCount(0);
  await shot(app, '2-workspace-rail-and-sheet.png');

  const doc = await documentNow(app);
  const sheet = doc.sheets[doc.sheetOrder[0] ?? ''];
  if (sheet === undefined) throw new Error('no sheet');
  const at = truthPoints(tp, sheet.raster);
  const dim = tp.distances.find((d) => d.name === 'room-width');
  if (dim === undefined) throw new Error('no room-width');
  await viewAt(app, { x: (pointOf(at, dim.a).x + pointOf(at, dim.b).x) / 2, y: pointOf(at, dim.a).y }, 1.6);
  await clickSheet(app, pointOf(at, dim.a));
  await clickSheet(app, pointOf(at, dim.b));
  await expect(page.getByTestId('cal-distance-input')).toBeFocused();
  await page.keyboard.type(`11' 6"`);
  await expect(page.getByTestId('cal-parse-echo')).toHaveText(`= 11'-6"`);
  await shot(app, '3-calibrate-dialog-read-back.png');
  await page.getByTestId('cal-apply').click();
  await expect(page.getByTestId('scale-chip')).toHaveText('Scale set');
  // Measure is the tool after Set scale; Draw is chosen for the runs.
  await page.keyboard.press('d');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');

  for (const name of ['RUN-2', 'RUN-3']) {
    const run = tp.runs.find((r) => r.name === name);
    if (run === undefined) throw new Error(`no ${name}`);
    const points = run.points.map((n) => pointOf(at, n));
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    await viewAt(app, { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }, 1.2);
    for (const p of points) await clickSheet(app, p);
    await page.keyboard.press('Enter');
  }
  await viewAt(app, { x: 968, y: 617 }, 1.4);
  await page.mouse.move(5, 400);
  await canvasIdle(app);
  await shot(app, '4-runs-with-length-labels.png');

  await app.idle();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  await page.getByTestId('back-to-projects').click();
  await expect(page.getByTestId('project-card')).toHaveCount(1);
  await shot(app, '1-home-one-project.png');

  await app.relaunch({ args: ['--force-device-scale-factor=2'] });
  await windowSize(app, 1280, 800);
  await app.page.getByTestId('project-card').click();
  await expect(app.page.getByTestId('sheet-item')).toHaveCount(6);
  await canvasIdle(app);
  await app.page.mouse.move(5, 400);
  await shot(app, '5-reopened-project.png');
});
