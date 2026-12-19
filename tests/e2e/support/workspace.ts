/**
 * Helpers for the end-to-end tests of the workspace screens without a canvas
 * (tests/e2e/workspace.spec.ts, calibrate.spec.ts): files to choose, the stand-in import
 * that makes sheets with no drawing behind them (`__ptk.useStandInImporter`), and the
 * workspace session as the canvas side drives it (`__ptk.workspace`).
 *
 * Everything the user does is still done with the real mouse and keyboard. What the
 * canvas would do (report a view, hand over the two points of a calibration) is done
 * through the session, because there is no canvas in these tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../../../scripts/paths.mjs';
import type { Calibration, ProjectDoc, Sheet } from '../../../src/core/index';
import type { StandInImportScript, WorkspaceFacts } from '../../../src/shared/testHook';
import { createProject, expect } from './fixtures';
import type { AppUnderTest } from './fixtures';

let filesDir: string | null = null;

/**
 * The path of a small file under tmp/ whose first bytes say PDF (or PNG for a name that
 * ends in .png). The copy looks at nothing else, and the stand-in import never opens it.
 */
export function drawingFile(name: string): string {
  if (filesDir === null) {
    fs.mkdirSync(path.join(tmpDir, 'e2e'), { recursive: true });
    filesDir = fs.mkdtempSync(path.join(tmpDir, 'e2e', 'drawings-'));
  }
  const file = path.join(filesDir, name);
  if (!fs.existsSync(file)) {
    const head = name.toLowerCase().endsWith('.png') ? Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) : Buffer.from('%PDF-1.7\n', 'latin1');
    // The name is part of the bytes, so that two files never have the same content.
    fs.writeFileSync(file, Buffer.concat([head, Buffer.from(`stand-in drawing ${name}\n`.repeat(40), 'utf8')]));
  }
  return file;
}

/**
 * Presses "Add files…" (or another button that adds files, such as "+ Add" on the sheet
 * rail) and chooses these files in the dialog (main's dialog on Electron, the file input on
 * the browser backend).
 */
export async function chooseFiles(app: AppUnderTest, files: readonly string[], button = 'add-files'): Promise<void> {
  const { page } = app;
  if (app.kind === 'electron') {
    if (app.electronApp === null) throw new Error('no Electron application');
    await app.electronApp.evaluate(({ dialog }, paths) => {
      (dialog as unknown as { showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }> }).showOpenDialog = () => Promise.resolve({ canceled: paths.length === 0, filePaths: [...paths] });
    }, files);
    await page.getByTestId(button).click();
  } else {
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId(button).click();
    await (await chooser).setFiles([...files]);
  }
}

/** Makes "Add files…" use the stand-in import from now on (until the program is started again). */
export async function useStandInImport(app: AppUnderTest, script: StandInImportScript = {}): Promise<void> {
  await app.page.evaluate((s) => window.__ptk?.useStandInImporter(s), script);
}

/** Lets an import that is held (`hold: true`) go on by one page, once it is waiting. */
export async function releaseImport(app: AppUnderTest): Promise<void> {
  await app.page.waitForFunction(() => window.__ptk?.importWaiting() === true, undefined, { timeout: 60_000 });
  await app.page.evaluate(() => window.__ptk?.releaseImport());
}

/**
 * A new project with sheets in it: one per page of each file, made by the stand-in
 * import. Resolves when the sheets are in the rail and everything is saved.
 */
export async function projectWithSheets(app: AppUnderTest, name: string, files: Readonly<Record<string, number>>, script: StandInImportScript = {}): Promise<Sheet[]> {
  await createProject(app, name);
  await useStandInImport(app, { ...script, pages: files });
  await chooseFiles(app, Object.keys(files).map(drawingFile));
  const count = Object.values(files).reduce((sum, pages) => sum + pages, 0);
  await expect(app.page.getByTestId('sheet-item')).toHaveCount(count);
  await app.idle();
  const doc = await documentNow(app);
  return doc.sheetOrder.map((id) => doc.sheets[id]).filter((sheet): sheet is Sheet => sheet !== undefined);
}

export async function documentNow(app: AppUnderTest): Promise<ProjectDoc> {
  const doc = await app.page.evaluate(() => window.__ptk?.document() ?? null);
  if (doc === null) throw new Error('no project is open');
  return doc;
}

export async function workspaceFacts(app: AppUnderTest): Promise<WorkspaceFacts> {
  const facts = await app.page.evaluate(() => window.__ptk?.workspace.state() ?? null);
  if (facts === null) throw new Error('no project is open');
  return facts;
}

/**
 * Keeps the canvas away from the workspaces that open from now on. The sheets of these
 * tests have no drawing behind them, so a project that holds them is opened without a
 * canvas; call this after a restart of the program, before the project is opened. (The
 * stand-in import does the same when it is switched on.)
 */
export async function withoutCanvas(app: AppUnderTest): Promise<void> {
  await app.page.evaluate(() => window.__ptk?.workspace.detachCanvas());
}

/** Connects the stand-in for the canvas, which writes down what the workspace tells it. */
export async function attachCanvasProbe(app: AppUnderTest, handledKeys: readonly string[] = []): Promise<void> {
  await app.page.evaluate((keys) => window.__ptk?.workspace.attachProbe(keys), handledKeys);
}

export async function probeEvents(app: AppUnderTest): Promise<string[]> {
  return app.page.evaluate(() => window.__ptk?.workspace.probeEvents() ?? []);
}

export interface TwoClicks {
  readonly a: { readonly x: number; readonly y: number };
  readonly b: { readonly x: number; readonly y: number };
  readonly aZoom: number;
  readonly bZoom: number;
}

/** Two clicks 1875 sheet pixels apart, made at zoom 1: no precision note. */
export const GOOD_CLICKS: TwoClicks = { a: { x: 1000.25, y: 2000.5 }, b: { x: 2875.25, y: 2000.5 }, aZoom: 1, bZoom: 1 };

/** What the Calibrate tool does after its second click: the Calibrate distance dialog opens. */
export async function openCalibrateDialog(app: AppUnderTest, clicks: TwoClicks = GOOD_CLICKS): Promise<void> {
  await app.page.evaluate((points) => window.__ptk?.workspace.requestCalibration(points), clicks);
  await expect(app.page.getByTestId('cal-dialog')).toBeVisible();
  await expect(app.page.getByTestId('cal-distance-input')).toBeFocused();
}

/** Calibrates the current sheet through the dialog: opens it, types the distance, presses Set scale. */
export async function calibrateThroughDialog(app: AppUnderTest, typed: string, clicks: TwoClicks = GOOD_CLICKS): Promise<void> {
  await openCalibrateDialog(app, clicks);
  await app.page.getByTestId('cal-distance-input').fill(typed);
  await app.page.getByTestId('cal-apply').click();
  await expect(app.page.getByTestId('cal-dialog')).toHaveCount(0);
}

export async function calibrationOf(app: AppUnderTest, sheetId: string): Promise<Calibration | null> {
  return (await documentNow(app)).sheets[sheetId]?.calibration ?? null;
}

/**
 * Every length read from the screen is in feet and inches: there is never a decimal point
 * in a number of feet, and never "ft" (owner decision: decimal feet are never shown).
 */
export function expectFeetAndInchesOnly(text: string): void {
  expect(text, `"${text}" shows decimal feet`).not.toMatch(/\.\d*\s*(ft|feet|foot)/i);
  expect(text, `"${text}" says ft`).not.toMatch(/\bft\b/i);
  expect(text, `"${text}" has a decimal number of feet`).not.toMatch(/\d\.\d+\s*'/);
}
