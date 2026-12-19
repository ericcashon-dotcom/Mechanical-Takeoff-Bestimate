/**
 * The workspace frame of the bare slice, without a canvas (docs/PLAN.md 1b, docs/ui-notes.md
 * "Workspace"): the empty workspace with "Add files…", the progress line and the notice for
 * a file that was not added; the sheet rail and switching sheets; Draw disabled until the
 * sheet has a scale; the keys; the save state going red and back.
 *
 * The sheets are made by the stand-in import (`__ptk.useStandInImporter`): the real copy
 * of the chosen file, then sheets with no drawing behind them. What the canvas would do is
 * done through the workspace session (`__ptk.workspace`), and a stand-in for the canvas
 * writes down what the workspace tells it. Everything the user does is done with the real
 * mouse and keyboard.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createProject, expect, test } from './support/fixtures';
import {
  attachCanvasProbe,
  calibrateThroughDialog,
  calibrationOf,
  chooseFiles,
  documentNow,
  drawingFile,
  openCalibrateDialog,
  probeEvents,
  projectWithSheets,
  releaseImport,
  useStandInImport,
  withoutCanvas,
  workspaceFacts,
} from './support/workspace';

const HINT_CALIBRATE = 'Click one end of a long dimension you can read (one running straight across or straight up and down is best)';
const HINT_DRAW = 'Click to start a run';
const DRAW_NEEDS_SCALE = 'Calibrate this sheet first (C)';
const HINT_MEASURE = 'Click where the measurement starts. Nothing is drawn or counted';
const SCALE_SET = 'Scale set. Check it: measure another dimension you know that runs the other way from the one you used.';

test('the empty workspace: Add files…, the progress line page by page, and a notice for each file that was not added', async ({ app }) => {
  const { page } = app;
  // The browser backend writes its log to the console; a file that is not added is logged as a warning only.
  await createProject(app, 'Riverside Clinic');

  // The frame of a project without sheets.
  await expect(page.getByTestId('project-name')).toHaveText('Riverside Clinic');
  await expect(page.getByTestId('save-status')).toHaveText('✓ Saved');
  await expect(page.getByTestId('sheet-rail')).toContainText('Sheets (0)');
  await expect(page.getByTestId('sheet-rail')).toContainText('No sheets yet');
  await expect(page.getByTestId('drop-zone')).toContainText('This project has no drawings yet');
  await expect(page.getByTestId('add-files')).toHaveText('Add files…');
  await expect(page.getByTestId('canvas-stage')).toHaveCount(0);
  await expect(page.getByTestId('status-hint')).toHaveText('');
  await expect(page.getByTestId('status-zoom')).toHaveCount(0);
  // No sheet: no tool can be chosen and there is no scale to show.
  await expect(page.getByTestId('tool-calibrate')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('tool-draw')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('scale-chip')).toHaveCount(0);

  await useStandInImport(app, {
    hold: true,
    pages: { 'Bid Set.pdf': 3 },
    refuse: { 'locked.pdf': { outcome: 'password', message: 'PasswordException: No password given' } },
  });
  await chooseFiles(app, [drawingFile('locked.pdf'), drawingFile('scan.png'), drawingFile('Bid Set.pdf')]);

  // The two files that are not added say why, each in a notice that stays (the table of 8.9; PLAN 1b for the image).
  const errors = page.locator('[data-testid="notice"][data-kind="error"]');
  await expect(errors).toHaveCount(2);
  await expect(errors.nth(0).getByTestId('notice-text')).toHaveText(
    'locked.pdf: This PDF is locked with a password. Open it in your PDF program, save a copy without the password, and add that copy.',
  );
  await expect(errors.nth(1).getByTestId('notice-text')).toHaveText('scan.png: This version can only add PDF files.');

  // The third file is added page by page, and the rail says where it is.
  const progress = page.getByTestId('import-progress');
  await expect(progress).toHaveText('Adding Bid Set.pdf: page 1 of 3');
  // The status bar says the same words, wherever the owner is looking.
  await expect(page.getByTestId('status-import')).toHaveText('Adding Bid Set.pdf: page 1 of 3');
  await expect(page.getByTestId('add-files')).toBeDisabled();
  await expect(page.getByTestId('sheet-item')).toHaveCount(0);
  await releaseImport(app);
  await expect(progress).toHaveText('Adding Bid Set.pdf: page 2 of 3');
  await expect(page.getByTestId('status-import')).toHaveText('Adding Bid Set.pdf: page 2 of 3');
  await releaseImport(app);
  await expect(progress).toHaveText('Adding Bid Set.pdf: page 3 of 3');
  await releaseImport(app);

  // The file's sheets appear when the file is finished: one per page.
  await expect(page.getByTestId('sheet-item')).toHaveCount(3);
  await expect(progress).toHaveCount(0);
  await expect(page.getByTestId('status-import')).toHaveCount(0);
  await expect(page.getByTestId('sheet-rail')).toContainText('Sheets (3)');
  await expect(page.locator('[data-testid="notice"][data-kind="info"]').getByTestId('notice-text')).toHaveText('3 sheets added.');
  await expect(page.getByTestId('sheet-item').nth(0)).toHaveAttribute('data-sheet-name', 'Bid Set p. 1');
  await expect(page.getByTestId('sheet-item').nth(2)).toHaveAttribute('data-sheet-name', 'Bid Set p. 3');
  // The way to add files gives way to the element the canvas is mounted in.
  await expect(page.getByTestId('drop-zone')).toHaveCount(0);
  await expect(page.getByTestId('canvas-stage')).toBeVisible();
  await expect(errors).toHaveCount(2);
  await app.idle();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');

  // Only the file that was added has a copy in the project.
  const doc = await documentNow(app);
  expect(Object.values(doc.sources).map((s) => s.originalName)).toEqual(['Bid Set.pdf']);
  if (app.kind === 'electron' && app.storage !== null) {
    const folders = fs.readdirSync(app.storage.libraryDir);
    expect(fs.readdirSync(path.join(app.storage.libraryDir, folders[0] ?? '', 'sources'))).toEqual(Object.values(doc.sources).map((s) => s.file));
  }
});

test('the sheet rail: one item per sheet with thumbnail or placeholder, name and scale mark; a click switches sheets the one way', async ({ app }) => {
  const { page } = app;
  const sheets = await projectWithSheets(app, 'Rail', { 'M-100 Plans.pdf': 2, 'P-201.pdf': 1 }, { thumbnails: ['M-100 Plans.pdf'] });
  const [first, second, third] = sheets.map((s) => s.id);
  if (first === undefined || second === undefined || third === undefined) throw new Error('three sheets expected');
  await attachCanvasProbe(app);
  // The stand-in for the canvas meets the host element: it is told the sheet and the tool.
  expect(await probeEvents(app)).toEqual(['host:on', `sheet:${first}:fit`, 'tool:calibrate']);

  const items = page.getByTestId('sheet-item');
  await expect(items).toHaveCount(3);
  expect(await items.evaluateAll((all) => all.map((el) => [el.getAttribute('data-sheet-id'), el.getAttribute('data-sheet-name'), el.getAttribute('data-calibrated'), el.getAttribute('aria-current')]))).toEqual([
    [first, 'M-100 Plans p. 1', 'false', 'true'],
    [second, 'M-100 Plans p. 2', 'false', null],
    [third, 'P-201', 'false', null],
  ]);
  // The sheets of the file with thumbnails show them; the other shows a placeholder with its name, never an empty box.
  for (const index of [0, 1]) {
    const image = items.nth(index).getByTestId('sheet-thumb');
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(256);
  }
  await expect(items.nth(2).getByTestId('sheet-thumb')).toHaveCount(0);
  await expect(items.nth(2).getByTestId('sheet-placeholder')).toContainText('P-201');
  // No sheet has a scale yet: every item carries the amber mark, and so does the chip.
  for (const index of [0, 1, 2]) await expect(items.nth(index).getByTestId('sheet-scale-mark')).toHaveText('No scale');
  await expect(page.getByTestId('scale-chip')).toHaveText('No scale');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);

  // The canvas reports the view of the first sheet; the status bar shows its zoom.
  await page.evaluate(() => window.__ptk?.workspace.viewChanged({ zoom: 0.62, cx: 4800.5, cy: 3600.25 }));
  await expect(page.getByTestId('status-zoom')).toHaveText('62%');
  await expect(page.getByTestId('status-zoom')).toHaveAttribute('data-zoom', '0.62');

  // A click on the third sheet: the tool is cancelled, then that sheet is shown (it has no saved view: fit).
  await items.nth(2).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', third);
  await expect(items.nth(2)).toHaveAttribute('aria-current', 'true');
  await expect(items.nth(0)).not.toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('status-zoom')).toHaveCount(0);
  expect((await probeEvents(app)).slice(3)).toEqual(['cancel', `sheet:${third}:fit`]);
  await page.evaluate(() => window.__ptk?.workspace.viewChanged({ zoom: 2, cx: 100, cy: 200 }));
  await expect(page.getByTestId('status-zoom')).toHaveText('200%');

  // Back to the first: it opens where it was left.
  await items.nth(0).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);
  await expect(page.getByTestId('status-zoom')).toHaveText('62%');
  expect((await probeEvents(app)).slice(5)).toEqual(['cancel', `sheet:${first}:0.62@4800.5,3600.25`]);
  // A click on the sheet that is already shown does nothing.
  await items.nth(0).click();
  expect(await probeEvents(app)).toHaveLength(7);

  // The sheet it was left on, and each sheet's view, come back with the project.
  await items.nth(2).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', third);
  await page.getByTestId('back-to-projects').click();
  await expect(page.getByTestId('project-card')).toHaveCount(1);
  if (app.kind === 'electron') {
    await app.relaunch();
    await withoutCanvas(app);
  }
  const again = app.page;
  await again.getByTestId('project-card').click();
  await expect(again.getByTestId('workspace')).toHaveAttribute('data-current-sheet', third);
  await expect(again.getByTestId('sheet-item').nth(2)).toHaveAttribute('aria-current', 'true');
  await expect(again.getByTestId('status-zoom')).toHaveText('200%');
  await app.idle();
  expect((await workspaceFacts(app)).savedView).toEqual({ currentSheetId: third, sheets: { [first]: { zoom: 0.62, cx: 4800.5, cy: 3600.25 }, [third]: { zoom: 2, cx: 100, cy: 200 } } });
  // The stored thumbnails are read again from the project.
  await expect(again.getByTestId('sheet-item').nth(0).getByTestId('sheet-thumb')).toBeVisible();
});

test('when an undo removes the sheet on screen, a neighbouring sheet becomes current; with no sheet left, the way to add files is back', async ({ app }) => {
  const { page } = app;
  const sheets = await projectWithSheets(app, 'Undo Import', { 'A.pdf': 2, 'B.pdf': 2 });
  const ids = sheets.map((s) => s.id);
  await attachCanvasProbe(app);
  await page.getByTestId('sheet-item').nth(3).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', ids[3] ?? '');
  const before = (await probeEvents(app)).length;

  // Ctrl+Z takes back the second file (each file is one undo step): the sheet before it becomes current.
  await page.getByTestId('canvas-stage').click();
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('sheet-item')).toHaveCount(2);
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', ids[1] ?? '');
  await expect(page.getByTestId('sheet-item').nth(1)).toHaveAttribute('aria-current', 'true');
  expect((await probeEvents(app)).slice(before)).toEqual(['key:Ctrl+z', 'cancel', `sheet:${ids[1] ?? ''}:fit`, 'document']);

  // Once more: no sheet is left, and the workspace is the empty one again.
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('sheet-item')).toHaveCount(0);
  await expect(page.getByTestId('add-files')).toBeVisible();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', '');
  await expect(page.getByTestId('scale-chip')).toHaveCount(0);
  expect((await probeEvents(app)).slice(before + 4)).toEqual(['key:Ctrl+z', 'cancel', 'sheet:none:fit', 'document', 'host:off']);

  // Ctrl+Y brings the first file back, and its first sheet is shown.
  await page.keyboard.press('Control+y');
  await expect(page.getByTestId('sheet-item')).toHaveCount(2);
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', ids[0] ?? '');
  await app.idle();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
});

test('Draw is disabled, with its message, until the sheet has a scale; after Set scale the chip reads "Scale set" and Measure is the tool', async ({ app }) => {
  const { page } = app;
  const sheets = await projectWithSheets(app, 'Scale', { 'M-101.pdf': 1, 'M-102.pdf': 1 });
  const [first, second] = sheets.map((s) => s.id);
  if (first === undefined || second === undefined) throw new Error('two sheets expected');
  const draw = page.getByTestId('tool-draw');
  const calibrate = page.getByTestId('tool-calibrate');
  const chip = page.getByTestId('scale-chip');
  const hint = page.getByTestId('status-hint');

  // A sheet without a scale: Calibrate is the tool, Draw is visibly not available and says why.
  await expect(calibrate).toHaveAttribute('aria-pressed', 'true');
  await expect(calibrate).not.toHaveAttribute('aria-disabled', 'true');
  await expect(draw).toHaveAttribute('aria-disabled', 'true');
  await expect(draw).toBeDisabled();
  await expect(draw).toHaveAttribute('aria-pressed', 'false');
  await expect(hint).toHaveText(HINT_CALIBRATE);
  await expect(chip).toHaveText('No scale');
  await expect(chip).toHaveAttribute('data-calibrated', 'false');
  await draw.hover();
  await expect(page.getByRole('tooltip', { name: DRAW_NEEDS_SCALE, includeHidden: true })).toBeVisible();
  await calibrate.hover();
  await expect(page.getByRole('tooltip', { name: 'Calibrate (C)', includeHidden: true })).toBeVisible();

  // A click on it, and the D key, put the same sentence in the status bar and flash the chip. Nothing is chosen.
  await draw.click({ force: true });
  await expect(hint).toHaveText(DRAW_NEEDS_SCALE);
  await expect(chip).toHaveAttribute('data-flash', '1');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'calibrate');
  await page.getByTestId('canvas-stage').click();
  await page.keyboard.press('d');
  await expect(chip).toHaveAttribute('data-flash', '2');
  await expect(hint).toHaveText(DRAW_NEEDS_SCALE);
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'calibrate');
  // The chip starts the Calibrate tool: its own hint is back.
  await chip.click();
  await expect(hint).toHaveText(HINT_CALIBRATE);
  // The command enforces it as well: a run cannot be made on this sheet.
  const refused = await page.evaluate(() => {
    try {
      window.__ptk?.workspace.drawRun([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
      return 'made a run';
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  });
  expect(refused).not.toBe('made a run');
  expect(Object.keys((await documentNow(app)).runs)).toEqual([]);

  // Calibrate it: the two points come from the session, the distance is typed.
  await calibrateThroughDialog(app, `40' 6"`);
  expect(await calibrationOf(app, first)).toMatchObject({ a: { x: 1000.25, y: 2000.5 }, b: { x: 2875.25, y: 2000.5 }, aZoom: 1, bZoom: 1, distanceFt: 40.5, enteredText: `40' 6"` });
  await expect(chip).toHaveText('Scale set');
  await expect(chip).toHaveAttribute('data-calibrated', 'true');
  // Measure is the tool, so the check the notice asks for can be made at once (ARCHITECTURE.md section 10).
  await expect(page.getByTestId('tool-measure')).toHaveAttribute('aria-pressed', 'true');
  await expect(draw).toHaveAttribute('aria-pressed', 'false');
  await expect(draw).not.toHaveAttribute('aria-disabled', 'true');
  await expect(draw).toBeEnabled();
  await expect(hint).toHaveText(HINT_MEASURE);
  await expect(page.getByTestId('sheet-item').nth(0)).toHaveAttribute('data-calibrated', 'true');
  await expect(page.getByTestId('sheet-item').nth(0).getByTestId('sheet-scale-mark')).toHaveAccessibleName('Scale set');
  await expect(page.getByTestId('sheet-item').nth(1)).toHaveAttribute('data-calibrated', 'false');
  // The scale notice, whatever other notice ("1 sheet added.") is still on screen.
  const notice = page.getByTestId('notice').filter({ hasText: 'Scale set.' });
  await expect(notice.getByTestId('notice-text')).toHaveText(SCALE_SET);
  await draw.hover();
  await expect(page.getByRole('tooltip', { name: 'Draw (D)', includeHidden: true })).toBeVisible();

  // Draw is chosen; the other sheet has no scale: there Draw gives way to Calibrate, and the
  // chosen tool comes back on the first sheet.
  await page.keyboard.press('d');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');
  await expect(hint).toHaveText(HINT_DRAW);
  await page.getByTestId('sheet-item').nth(1).click();
  await expect(draw).toHaveAttribute('aria-disabled', 'true');
  await expect(chip).toHaveText('No scale');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'calibrate');
  await page.getByTestId('sheet-item').nth(0).click();
  await expect(chip).toHaveText('Scale set');
  await expect(draw).not.toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');
  await expect(draw).toHaveAttribute('aria-pressed', 'true');
  // The rail item gave the keyboard back after the click.
  await expect(page.getByTestId('sheet-item').nth(0)).not.toBeFocused();
  await page.keyboard.press('c');
  await expect(calibrate).toHaveAttribute('aria-pressed', 'true');
  await expect(hint).toHaveText(HINT_CALIBRATE);

  // Saved, and still there when the project is opened again.
  await app.idle();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  if (app.kind === 'electron') {
    await app.relaunch();
    await withoutCanvas(app);
    await app.page.getByTestId('project-card').click();
    await expect(app.page.getByTestId('scale-chip')).toHaveText('Scale set');
    await expect(app.page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');
    expect(await calibrationOf(app, first)).toMatchObject({ distanceFt: 40.5, enteredText: `40' 6"` });
  }
});

test('the notice after Set scale has an Undo link, and stays until it is closed or the sheet is clicked', async ({ app }) => {
  const { page } = app;
  const [sheet] = await projectWithSheets(app, 'Undo Scale', { 'M-101.pdf': 1 });
  if (sheet === undefined) throw new Error('a sheet expected');
  // The scale notice, whatever other notice ("1 sheet added.") is still on screen.
  const notice = page.getByTestId('notice').filter({ hasText: 'Scale set.' });
  const chip = page.getByTestId('scale-chip');

  await calibrateThroughDialog(app, '100');
  await expect(notice).toHaveCount(1);
  await expect(notice.getByTestId('notice-text')).toHaveText(SCALE_SET);
  await expect(notice.getByTestId('notice-action')).toHaveText('Undo');

  // Undo in the notice takes the calibration back; Draw is not available again, Measure stays and says why.
  await notice.getByTestId('notice-action').click();
  await expect(notice).toHaveCount(0);
  await expect(chip).toHaveText('No scale');
  await expect(page.getByTestId('tool-draw')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'measure');
  await expect(page.getByTestId('status-hint')).toHaveText(`No scale on this sheet: calibrate it to measure in feet · ${HINT_MEASURE}`);
  expect(await calibrationOf(app, sheet.id)).toBeNull();

  // Set again: this time a click on the sheet sends the notice away, and the scale stays.
  await calibrateThroughDialog(app, '100');
  await expect(notice).toHaveCount(1);
  await page.getByTestId('canvas-stage').click();
  await expect(notice).toHaveCount(0);
  await expect(chip).toHaveText('Scale set');
  expect((await calibrationOf(app, sheet.id))?.distanceFt).toBe(100);
  await app.idle();
});

test('the keys go through the one gate: to the tool first, then undo and redo; never from a text box or under a dialog', async ({ app }) => {
  const { page } = app;
  const [sheet] = await projectWithSheets(app, 'Keys', { 'M-101.pdf': 1 });
  if (sheet === undefined) throw new Error('a sheet expected');
  // The stand-in's "tool" uses Enter and Escape, as a run in progress does.
  await attachCanvasProbe(app, ['Enter', 'Escape']);
  await calibrateThroughDialog(app, '100');
  await page.getByTestId('canvas-stage').click();
  const start = (await probeEvents(app)).length;
  const since = async (): Promise<string[]> => (await probeEvents(app)).slice(start);

  // Enter and Esc are the tool's; Backspace is offered to it.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');
  expect(await since()).toEqual(['key:Enter', 'key:Escape', 'key:Backspace']);
  expect((await calibrationOf(app, sheet.id))?.distanceFt).toBe(100);

  // Ctrl+Z undoes (the tool did not use it), Ctrl+Y and Ctrl+Shift+Z redo.
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('scale-chip')).toHaveText('No scale');
  expect(await calibrationOf(app, sheet.id)).toBeNull();
  await page.keyboard.press('Control+y');
  await expect(page.getByTestId('scale-chip')).toHaveText('Scale set');
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('scale-chip')).toHaveText('No scale');
  await page.keyboard.press('Control+Shift+Z');
  await expect(page.getByTestId('scale-chip')).toHaveText('Scale set');
  expect((await calibrationOf(app, sheet.id))?.distanceFt).toBe(100);
  const afterUndo = (await since()).filter((e) => e.startsWith('key:'));
  expect(afterUndo).toEqual(['key:Enter', 'key:Escape', 'key:Backspace', 'key:Ctrl+z', 'key:Ctrl+y', 'key:Ctrl+z', 'key:Ctrl+Shift+Z']);

  // Space is the canvas's own key (pan while it is held): it is handed over through the same gate.
  await page.keyboard.press('Space');
  expect((await since()).filter((e) => e.startsWith('key:')).at(-1)).toBe('key: ');
  expect((await since()).filter((e) => e.startsWith('key:'))).toHaveLength(8);

  // Space held over the drawing is the canvas's even while a button has the keyboard: the
  // button is not pressed (a review found Space pressing the rail item and the left press
  // becoming a Calibrate point).
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'measure');
  await page.getByTestId('tool-calibrate').focus();
  await expect(page.getByTestId('canvas-stage')).toBeVisible();
  const stage = await page.getByTestId('canvas-stage').boundingBox();
  if (stage === null) throw new Error('no stage');
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await page.keyboard.press('Space');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'measure');
  expect((await since()).filter((e) => e.startsWith('key:'))).toHaveLength(9);
  expect((await since()).filter((e) => e.startsWith('key:')).at(-1)).toBe('key: ');

  // Away from the drawing, Enter or Space on a button presses the button; it is not also the tool's Enter or the canvas's Space.
  const rail = await page.getByTestId('sheet-rail').boundingBox();
  if (rail === null) throw new Error('no rail');
  await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height - 20);
  await page.getByTestId('tool-draw').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');
  await page.getByTestId('tool-calibrate').focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'calibrate');
  await page.getByTestId('tool-draw').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');
  expect((await since()).filter((e) => e.startsWith('key:'))).toHaveLength(9);

  // A press on the drawing takes the keyboard from the button, also when the canvas keeps
  // the press to itself (as an engine that pans by dragging does): Enter is the tool's again.
  await page.getByTestId('canvas-stage').evaluate((stage) => {
    stage.addEventListener('pointerdown', (event) => { event.preventDefault(); });
    stage.addEventListener('mousedown', (event) => { event.preventDefault(); });
  });
  await expect(page.getByTestId('tool-draw')).toBeFocused();
  await page.getByTestId('canvas-stage').click();
  await expect(page.getByTestId('tool-draw')).not.toBeFocused();
  await page.keyboard.press('Enter');
  expect((await since()).filter((e) => e.startsWith('key:')).at(-1)).toBe('key:Enter');
  expect((await since()).filter((e) => e.startsWith('key:'))).toHaveLength(10);

  // Under the dialog and in its text box, no shortcut fires: the letters and the space are typed, Ctrl+Z is the box's own.
  await openCalibrateDialog(app);
  await page.keyboard.type('d c');
  await expect(page.getByTestId('cal-distance-input')).toHaveValue('d c');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Backspace');
  expect((await calibrationOf(app, sheet.id))?.distanceFt).toBe(100);
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');
  // Esc belongs to the dialog: it closes, and the tool is cancelled (not handed the key).
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  expect((await since()).filter((e) => e.startsWith('key:'))).toHaveLength(10);
  expect((await since()).at(-1)).toBe('cancel');
  expect((await workspaceFacts(app)).calibrating).toBe(false);
  await app.idle();
});

test('a failed save turns the save state red with its cause, it stays, and a save that succeeds turns it back', async ({ app }) => {
  const { page } = app;
  const [sheet] = await projectWithSheets(app, 'Not Saved', { 'M-101.pdf': 1 });
  if (sheet === undefined) throw new Error('a sheet expected');
  const status = page.getByTestId('save-status');
  await expect(status).toHaveAttribute('data-state', 'saved');
  await expect(status).toHaveText('✓ Saved');

  // Something stands in the way of the save.
  let clear: () => Promise<void>;
  if (app.kind === 'electron' && app.storage !== null) {
    const folders = fs.readdirSync(app.storage.libraryDir);
    const projectFile = path.join(app.storage.libraryDir, folders[0] ?? '', 'project.json');
    const goodText = fs.readFileSync(projectFile, 'utf8');
    // A folder stands where project.json has to go: the new file cannot take its place.
    fs.rmSync(projectFile);
    fs.mkdirSync(projectFile);
    clear = () => {
      fs.rmdirSync(projectFile);
      fs.writeFileSync(projectFile, goodText);
      return Promise.resolve();
    };
  } else {
    // The browser backend writes its log to the console: the failed save is logged as an error.
    app.allowConsoleError(/save of revision \d+ failed: disk full/);
    await page.evaluate(() => window.__ptk?.failBrowserSaves('disk full'));
    clear = () => page.evaluate(() => window.__ptk?.failBrowserSaves(null));
  }

  await calibrateThroughDialog(app, '100');
  await expect(status).toHaveAttribute('data-state', 'not-saved');
  await expect(status).toHaveText(/^Not saved — \S/);
  if (app.kind === 'browser') await expect(status).toHaveText('Not saved — disk full');
  expect(await status.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(198, 40, 40)');
  await app.idle();
  // It does not go away by itself, and the work in the window is not rolled back.
  await expect(status).toHaveAttribute('data-state', 'not-saved');
  await expect(page.getByTestId('scale-chip')).toHaveText('Scale set');
  expect((await calibrationOf(app, sheet.id))?.distanceFt).toBe(100);

  // The obstacle goes; the next change is saved, and the state turns back.
  await clear();
  await page.getByTestId('canvas-stage').click();
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('scale-chip')).toHaveText('No scale');
  await expect(status).toHaveAttribute('data-state', 'saved');
  await expect(status).toHaveText('✓ Saved');
  await page.keyboard.press('Control+y');
  await expect(page.getByTestId('scale-chip')).toHaveText('Scale set');
  await app.idle();
  await expect(status).toHaveAttribute('data-state', 'saved');
  if (app.kind === 'electron' && app.storage !== null) {
    const folders = fs.readdirSync(app.storage.libraryDir);
    const saved = JSON.parse(fs.readFileSync(path.join(app.storage.libraryDir, folders[0] ?? '', 'project.json'), 'utf8')) as { doc: { sheets: Record<string, { calibration: { distanceFt: number } | null }> } };
    expect(saved.doc.sheets[sheet.id]?.calibration?.distanceFt).toBe(100);
    expect(app.readLog()).toContain('save failed for "Not Saved"');
  }
});
