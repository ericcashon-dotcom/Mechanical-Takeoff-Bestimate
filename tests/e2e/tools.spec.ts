/**
 * The screens and tools after the owner's first try (docs/PLAN.md, the fixes after the
 * first run on the owner's PC), on the real canvas with a real PDF, driven only by the real
 * mouse and keyboard:
 *
 *  - Space held over the drawing pans, whatever was clicked last, and a press while Space
 *    is held never adds a point (with Calibrate and with Draw);
 *  - Esc and pressing C again clear a half-done calibration;
 *  - Measure on a sheet without a scale says why there is no length, and creates nothing;
 *  - the last chosen tool comes back on a calibrated sheet;
 *  - Backspace while drawing takes back a segment;
 *  - the Lengths panel: a row per run, the sheet and project totals, a row click goes to
 *    the run's sheet and highlights it; every length checked against the ground truth;
 *  - Select and Delete, with its notice; Ctrl+S saves at once;
 *  - Undo and Redo follow the sheet the change was on, with the buttons' words;
 *  - "+ Add" on the sheet rail adds a second file and leaves the calibrated sheet alone.
 */
import fs from 'node:fs';
import path from 'node:path';
import { formatFeetInches, parseFeetInches, runLengthFt, sheetTotalFt } from '../../src/core/index';
import type { Point, ProjectDoc, Run } from '../../src/core/index';
import { tmpDir } from '../../scripts/paths.mjs';
import { createProject, expect, test } from './support/fixtures';
import type { AppUnderTest } from './support/fixtures';
import { canvasFacts, canvasIdle, clickSheet, clientOf, fixtureMissing, fixturePath, loadTruth, pointOf, truthPoints, viewAt } from './support/canvas';
import type { TruthPage } from './support/canvas';
import { chooseFiles, documentNow, expectFeetAndInchesOnly } from './support/workspace';

const FIXTURE = 'mixed-orientation.pdf';
const SECOND_FILE = 'blank-page.pdf';
const HINT_DRAW = 'Click to start a run';
const HINT_DRAWING = 'Click to add a segment · double-click or Enter to finish · Backspace takes back a segment · Esc to stop';
const MEASURE_NO_SCALE = 'No scale on this sheet: calibrate it to measure in feet';

const missing = fixtureMissing(FIXTURE) ?? fixtureMissing(SECOND_FILE);
test.skip(missing !== null, missing ?? '');

function shot(app: AppUnderTest, name: string): string {
  const dir = path.join(tmpDir, 'shots');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${app.kind}-${name}.png`);
}

function runsOn(doc: ProjectDoc, sheetId: string): Run[] {
  return doc.runOrder.map((id) => doc.runs[id]).filter((r): r is Run => r?.sheetId === sheetId);
}

/** A new project with the six pages of the fixture, the first sheet calibrated on its 11'-6" dimension by real clicks. */
async function calibratedProject(app: AppUnderTest, name: string): Promise<{ doc: ProjectDoc; first: string; second: string; tp: TruthPage; at: Map<string, Point> }> {
  const { page } = app;
  const tp = loadTruth(FIXTURE).pages[0];
  if (tp === undefined) throw new Error('the fixture has no first page');
  await createProject(app, name);
  await chooseFiles(app, [fixturePath(FIXTURE)]);
  await expect(page.getByTestId('sheet-item')).toHaveCount(6, { timeout: 120_000 });
  await app.idle();
  const imported = await documentNow(app);
  const first = imported.sheetOrder[0] ?? '';
  const second = imported.sheetOrder[1] ?? '';
  const sheet = imported.sheets[first];
  if (sheet === undefined) throw new Error('no first sheet');
  await canvasIdle(app);
  const at = truthPoints(tp, sheet.raster);
  const dim = tp.distances.find((d) => d.name === 'room-width');
  if (dim === undefined) throw new Error('no room-width dimension in the truth');
  await viewAt(app, pointOf(at, dim.a), 2);
  await clickSheet(app, pointOf(at, dim.a));
  await viewAt(app, pointOf(at, dim.b), 2);
  await clickSheet(app, pointOf(at, dim.b));
  await expect(page.getByTestId('cal-distance-input')).toBeFocused();
  await page.keyboard.type(`11' 6"`);
  await page.getByTestId('cal-apply').click();
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  await expect(page.getByTestId('scale-chip')).toHaveText('Scale set');
  // Close the notice after Set scale (it stays until it is closed).
  const scaleNotice = page.getByTestId('notice').filter({ hasText: 'Scale set.' });
  await scaleNotice.getByTestId('notice-close').click();
  await expect(scaleNotice).toHaveCount(0);
  return { doc: await documentNow(app), first, second, tp, at };
}

/** The middle of the canvas, as a window position. */
async function middleOfCanvas(app: AppUnderTest): Promise<Point> {
  const facts = await canvasFacts(app);
  return { x: facts.host.left + facts.host.width / 2 + 0.37, y: facts.host.top + facts.host.height / 2 + 0.29 };
}

/**
 * The exact sequence of the trap the owner fell into: click a sheet in the rail, hold
 * Space, drag on the drawing with the left button, let go. The view must move with the
 * pointer, and no point may be added.
 */
async function spaceDragAfterRailClick(app: AppUnderTest, railIndex: number, tool: 'calibrate' | 'draw'): Promise<void> {
  const { page } = app;
  const item = page.getByTestId('sheet-item').nth(railIndex);
  await item.click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', tool);
  await canvasIdle(app);
  // The rail item gave the keyboard back: Space cannot press it again.
  await expect(item).not.toBeFocused();
  const before = await canvasFacts(app);
  const docBefore = await documentNow(app);
  expect(before.tool).toEqual({ id: tool, state: 'idle' });

  await page.keyboard.down('Space');
  const from = await middleOfCanvas(app);
  const delta = { x: 143.6, y: -71.8 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + (delta.x * i) / 8, from.y + (delta.y * i) / 8);
  await page.mouse.up();
  await page.keyboard.up('Space');
  await canvasIdle(app);

  const after = await canvasFacts(app);
  expect(after.view.cx - before.view.cx, `${tool}: Space and a left drag move the sheet with the pointer (x)`).toBeCloseTo(-delta.x / before.view.zoom, 3);
  expect(after.view.cy - before.view.cy, `${tool}: Space and a left drag move the sheet with the pointer (y)`).toBeCloseTo(-delta.y / before.view.zoom, 3);
  expect(after.tool, `${tool}: no point was added`).toEqual({ id: tool, state: 'idle' });
  expect(await documentNow(app), `${tool}: nothing was stored`).toEqual(docBefore);
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  // The rail did not switch sheets on the Space either.
  await expect(page.getByTestId('sheet-item').nth(railIndex)).toHaveAttribute('aria-current', 'true');
}

test('Space pans whatever was clicked last and never adds a point; Esc and C clear a half-done calibration; Measure without a scale; the tool comes back; + Add', async ({ app }) => {
  test.setTimeout(300_000);
  const { page } = app;
  const { first, second } = await calibratedProject(app, 'Tools check');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'measure');

  // ---- The Space trap, with Calibrate chosen, on the second sheet (it has no scale) -----------------
  await page.keyboard.press('c');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'calibrate');
  await spaceDragAfterRailClick(app, 1, 'calibrate');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', second);

  // ---- Esc and C clear a half-done calibration ------------------------------------------------------
  const mid = await middleOfCanvas(app);
  await page.mouse.click(mid.x, mid.y);
  expect((await canvasFacts(app)).tool).toEqual({ id: 'calibrate', state: 'first' });
  await page.keyboard.press('Escape');
  expect((await canvasFacts(app)).tool).toEqual({ id: 'calibrate', state: 'idle' });
  await page.mouse.click(mid.x + 40.5, mid.y + 20.5);
  expect((await canvasFacts(app)).tool).toEqual({ id: 'calibrate', state: 'first' });
  await page.keyboard.press('c');
  expect((await canvasFacts(app)).tool).toEqual({ id: 'calibrate', state: 'idle' });
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'calibrate');
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  expect((await documentNow(app)).sheets[second]?.calibration).toBeNull();

  // ---- A typed distance that reads back as 0'-0" is refused in plain words ------------------------
  const raster = (await documentNow(app)).sheets[second]?.raster;
  if (raster === undefined) throw new Error('no second sheet');
  await clickSheet(app, { x: raster.widthPx * 0.3 + 0.25, y: raster.heightPx * 0.5 + 0.5 });
  await clickSheet(app, { x: raster.widthPx * 0.7 + 0.25, y: raster.heightPx * 0.5 + 0.5 });
  await expect(page.getByTestId('cal-distance-input')).toBeFocused();
  await page.keyboard.type('0.001');
  const echo = page.getByTestId('cal-parse-echo');
  await expect(echo).toHaveAttribute('data-state', 'refused');
  await expect(echo).toHaveText(`That distance reads as ${formatFeetInches(0, { precision: 1 / 16 })}: it is less than 1/32 of an inch. Type the real distance between the two points, for example 40' 6".`);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('cal-dialog')).toBeVisible();
  expect((await documentNow(app)).sheets[second]?.calibration, 'no scale from a distance of 0').toBeNull();
  await page.screenshot({ path: shot(app, 'distance-reads-as-zero') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  expect((await canvasFacts(app)).tool).toEqual({ id: 'calibrate', state: 'idle' });

  // ---- Measure on a sheet without a scale: why there is no length, and nothing made ----------------
  const docBeforeMeasure = await documentNow(app);
  await page.keyboard.press('m');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'measure');
  await page.mouse.click(mid.x - 120.25, mid.y + 10.5);
  await page.mouse.click(mid.x + 130.75, mid.y - 30.5);
  const measured = page.getByTestId('status-measure');
  await expect(measured).toHaveText(MEASURE_NO_SCALE);
  await expect(measured).toHaveAttribute('data-kind', 'no-scale');
  expect(await documentNow(app), 'Measure creates nothing').toEqual(docBeforeMeasure);
  await page.screenshot({ path: shot(app, 'measure-no-scale') });
  await page.keyboard.press('Escape');
  await expect(measured).toHaveCount(0);

  // ---- The last chosen tool comes back on a calibrated sheet ---------------------------------------
  await page.getByTestId('sheet-item').nth(0).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'measure');
  await page.keyboard.press('d');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');
  await page.getByTestId('sheet-item').nth(1).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'calibrate');
  // ---- The Space trap, with Draw (back on the calibrated sheet, Draw comes back) --------------------
  await spaceDragAfterRailClick(app, 0, 'draw');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);

  // ---- Space while a tool button has the keyboard also pans -----------------------------------------
  await page.getByTestId('tool-draw').click();
  await expect(page.getByTestId('tool-draw')).not.toBeFocused();
  const before = await canvasFacts(app);
  const from = await middleOfCanvas(app);
  await page.mouse.move(from.x, from.y);
  await page.keyboard.down('Space');
  await page.mouse.down();
  await page.mouse.move(from.x - 60.5, from.y + 30.5, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  await canvasIdle(app);
  const after = await canvasFacts(app);
  expect(after.view.cx - before.view.cx).toBeCloseTo(60.5 / before.view.zoom, 3);
  expect(after.tool).toEqual({ id: 'draw', state: 'idle' });

  // ---- "+ Add" on the rail adds a second file; the calibrated sheet keeps its scale and runs -------
  const docBeforeAdd = await documentNow(app);
  await expect(page.getByTestId('add-sheets')).toBeVisible();
  await chooseFiles(app, [fixturePath(SECOND_FILE)], 'add-sheets');
  const added = loadTruth(SECOND_FILE).pages.length;
  await expect(page.getByTestId('sheet-item')).toHaveCount(6 + added, { timeout: 120_000 });
  await app.idle();
  const docAfterAdd = await documentNow(app);
  expect(docAfterAdd.sheets[first]?.calibration, 'the scale of the calibrated sheet is unchanged').toEqual(docBeforeAdd.sheets[first]?.calibration);
  expect(runsOn(docAfterAdd, first), 'the runs of the calibrated sheet are unchanged').toEqual(runsOn(docBeforeAdd, first));
  expect(docAfterAdd.sheetOrder.slice(0, 6)).toEqual(docBeforeAdd.sheetOrder);
  expect(Object.keys(docAfterAdd.sources)).toHaveLength(2);
  await expect(page.getByTestId('sheet-item').nth(0)).toHaveAttribute('data-calibrated', 'true');
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');

  // ---- Undo of the import while another sheet is open (C91 (c)): the sheet stays, the notice names no file
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);
  await expect(page.getByTestId('btn-undo')).toHaveAttribute('data-label', /^Undo Add sheets/);
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('sheet-item')).toHaveCount(6);
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);
  await expect(page.getByTestId('notice').filter({ hasText: 'Undid' }).getByTestId('notice-text')).toHaveText('Undid Add sheets');
  expect((await documentNow(app)).sheets[first]?.calibration).toEqual(docBeforeAdd.sheets[first]?.calibration);
});

test('Backspace while drawing, the Lengths panel against the ground truth, Select and Delete, Ctrl+S, and undo and redo that follow their sheet', async ({ app }) => {
  test.setTimeout(300_000);
  const { page } = app;
  const { first, second, tp, at } = await calibratedProject(app, 'Lengths check');
  await page.keyboard.press('d');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');
  await expect(page.getByTestId('lengths-empty')).toHaveText('Nothing drawn on this sheet yet.');

  const run2 = tp.runs.find((r) => r.name === 'RUN-2');
  const run3 = tp.runs.find((r) => r.name === 'RUN-3');
  if (run2 === undefined || run3 === undefined) throw new Error('runs missing from the truth');

  // Run 1: RUN-2 of the truth, seven points, ended with a double-click.
  const run2Points = run2.points.map((n) => pointOf(at, n));
  await viewAt(app, { x: (611.25 + 930) / 2, y: (532.5 + 701.25) / 2 }, 2);
  for (const [i, p] of run2Points.entries()) await clickSheet(app, p, i === run2Points.length - 1 ? 2 : 1);
  await expect(page.getByTestId('status-hint')).toHaveText(HINT_DRAW);

  // Run 2: RUN-3 of the truth, with a wrong fifth click taken back by Backspace.
  const run3Points = run3.points.map((n) => pointOf(at, n));
  await viewAt(app, { x: (1042.5 + 1323.75) / 2, y: (541.875 + 654.375) / 2 }, 2);
  for (const p of run3Points.slice(0, 4)) await clickSheet(app, p);
  await expect(page.getByTestId('status-hint')).toHaveText(HINT_DRAWING);
  const last = run3Points[4];
  if (last === undefined) throw new Error('RUN-3 has five points');
  await clickSheet(app, { x: last.x - 20.5, y: last.y + 15.25 });
  let doc = await documentNow(app);
  let drawing = runsOn(doc, first)[1];
  expect(drawing?.vertices).toHaveLength(5);
  await page.keyboard.press('Backspace');
  doc = await documentNow(app);
  drawing = runsOn(doc, first)[1];
  expect(drawing?.vertices, 'Backspace took back the wrong segment').toHaveLength(4);
  expect((await canvasFacts(app)).tool?.state).not.toBe('idle');
  await clickSheet(app, last);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('status-hint')).toHaveText(HINT_DRAW);
  doc = await documentNow(app);
  const runs = runsOn(doc, first);
  expect(runs.map((r) => r.vertices.length)).toEqual([7, 5]);
  const lastStored = runs[1]?.vertices[4];
  expect(Math.hypot((lastStored?.x ?? 0) - last.x, (lastStored?.y ?? 0) - last.y), 'the run ends on the right point, sheet px').toBeLessThan(0.01);

  // ---- The Lengths panel, This sheet -------------------------------------------------------------
  const rows = page.getByTestId('lengths-row');
  await expect(rows).toHaveCount(2);
  const truthFeet = [run2.totalFeet, run3.totalFeet];
  for (const [i, run] of runs.entries()) {
    const row = rows.nth(i);
    await expect(row).toHaveAttribute('data-run-id', run.id);
    await expect(row).toContainText(`Run ${String(i + 1)}`);
    const shownFt = Number(await row.getAttribute('data-length-ft'));
    expect(shownFt, 'the row is the core length of the run').toBe(runLengthFt(doc, run.id));
    const truth = truthFeet[i] ?? 0;
    expect(Math.abs(shownFt - truth) * 12, `Run ${String(i + 1)} against the truth, inches`).toBeLessThanOrEqual(0.001 * truth * 12 + 0.5);
    const text = (await row.getByTestId('lengths-row-length').textContent()) ?? '';
    expectFeetAndInchesOnly(text);
    expect(text).toBe(formatFeetInches(shownFt));
    const read = parseFeetInches(text);
    if (!read.ok) throw new Error(`the row's length "${text}" does not read back`);
    expect(Math.abs(read.feet - shownFt) * 12, 'the row is rounded to the inch').toBeLessThanOrEqual(0.5 + 1e-9);
  }
  const total = page.getByTestId('lengths-total');
  const sheetTotal = sheetTotalFt(doc, first).totalFt ?? Number.NaN;
  expect(Number(await total.getAttribute('data-total-ft'))).toBe(sheetTotal);
  await expect(total).toContainText('Sheet total');
  await expect(total).toContainText(formatFeetInches(sheetTotal));
  await expect(total).toHaveAttribute('data-run-count', '2');
  expect(Math.abs(sheetTotal - (run2.totalFeet + run3.totalFeet)) * 12, 'the sheet total against the truth, inches').toBeLessThanOrEqual(0.001 * (run2.totalFeet + run3.totalFeet) * 12 + 0.5);
  await expect(page.getByTestId('lengths-panel')).toContainText('Rows are rounded to the inch; the total is the exact sum.');
  await page.screenshot({ path: shot(app, 'lengths-sheet') });

  // ---- Whole project, seen from another sheet; a row click goes back to the run's sheet ---------------
  await page.getByTestId('lengths-scope-project').click();
  await expect(page.getByTestId('lengths-panel')).toHaveAttribute('data-scope', 'project');
  await page.getByTestId('sheet-item').nth(1).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', second);
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId('lengths-subtotal')).toHaveCount(1);
  await expect(page.getByTestId('lengths-subtotal')).toContainText('P-001');
  await expect(page.getByTestId('lengths-total')).toContainText('Project total');
  expect(Number(await page.getByTestId('lengths-total').getAttribute('data-total-ft'))).toBe(sheetTotal);
  await rows.nth(1).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(rows.nth(1)).not.toBeFocused();
  await canvasIdle(app);
  await page.screenshot({ path: shot(app, 'lengths-project-highlight') });
  await page.getByTestId('lengths-scope-sheet').click();

  // ---- Select (V) and Delete, with its notice; Ctrl+S saves at once ---------------------------------
  await page.keyboard.press('v');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'select');
  const target = runs[1];
  const a = target?.vertices[0];
  const b = target?.vertices[1];
  if (target === undefined || a === undefined || b === undefined) throw new Error('no second run');
  const onSegment = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  await viewAt(app, onSegment, 2);
  await clickSheet(app, onSegment);
  await expect(rows.nth(1)).toHaveAttribute('data-selected', 'true');
  await expect(rows.nth(0)).toHaveAttribute('data-selected', 'false');
  await canvasIdle(app);
  await page.screenshot({ path: shot(app, 'select-halo') });
  // A click on empty paper clears the selection.
  const facts = await canvasFacts(app);
  const empty = clientOf(facts, { x: onSegment.x, y: onSegment.y - 90 });
  await page.mouse.click(empty.x, empty.y);
  await expect(rows.nth(1)).toHaveAttribute('data-selected', 'false');
  await clickSheet(app, onSegment);
  await expect(rows.nth(1)).toHaveAttribute('data-selected', 'true');
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');

  const started = Date.now();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+s');
  await expect.poll(async () => (await page.evaluate(() => window.__ptk?.saveState()))?.kind, { timeout: 5_000, intervals: [20] }).toBe('saved');
  const tookMs = Date.now() - started;
  // Without Ctrl+S the save would wait for the 1-second pause after the last change.
  expect(tookMs, 'Ctrl+S saved before the pause of the autosave was over, ms').toBeLessThan(900);
  await expect(page.getByTestId('notice').filter({ hasText: 'Deleted Run 2' }).getByTestId('notice-text')).toHaveText('Deleted Run 2. Ctrl+Z brings it back.');
  await expect(rows).toHaveCount(1);
  expect(runsOn(await documentNow(app), first).map((r) => r.id)).toEqual([runs[0]?.id]);

  // ---- Undo and redo follow their sheet ---------------------------------------------------------------
  await page.getByTestId('sheet-item').nth(1).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', second);
  await expect(page.getByTestId('btn-undo')).toHaveAttribute('data-label', 'Undo Delete runs (P-001)');
  await expect(page.getByTestId('btn-redo')).toHaveAttribute('data-label', 'Nothing to redo');
  await expect(page.getByTestId('btn-redo')).toBeDisabled();
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);
  await expect(page.getByTestId('notice').filter({ hasText: 'Undid' }).getByTestId('notice-text')).toHaveText('Undid Delete runs on P-001');
  expect(runsOn(await documentNow(app), first).map((r) => r.id)).toEqual(runs.map((r) => r.id));
  await expect(rows).toHaveCount(2);
  await page.screenshot({ path: shot(app, 'undo-followed-sheet') });

  await page.getByTestId('sheet-item').nth(1).click();
  await expect(page.getByTestId('btn-redo')).toHaveAttribute('data-label', 'Redo Delete runs (P-001)');
  await page.getByTestId('btn-redo').click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);
  await expect(page.getByTestId('notice').filter({ hasText: 'Redid' }).getByTestId('notice-text')).toHaveText('Redid Delete runs on P-001');
  await expect(page.getByTestId('btn-redo')).not.toBeFocused();
  expect(runsOn(await documentNow(app), first).map((r) => r.id)).toEqual([runs[0]?.id]);

  // On the sheet the change was on, Ctrl+Y and Ctrl+Z stay on it.
  await page.keyboard.press('Control+z');
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);
  // The next undo is a change on this sheet: its words name no other sheet.
  await expect(page.getByTestId('btn-undo')).toHaveAttribute('data-label', /^Undo [^(]+$/);

  // A drawing change undone from another sheet (C91 (a)): its sheet comes back, with the notice.
  await page.getByTestId('sheet-item').nth(1).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', second);
  const words = (await page.getByTestId('btn-undo').getAttribute('data-label')) ?? '';
  const step = /^Undo (.+) \(P-001\)$/.exec(words);
  if (step === null) throw new Error(`the undo button says "${words}"`);
  const revisionBefore = runsOn(await documentNow(app), first);
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', first);
  await expect(page.getByTestId('notice').filter({ hasText: `Undid ${step[1] ?? ''} on P-001` })).toHaveCount(1);
  expect(runsOn(await documentNow(app), first), 'the undo changed the runs of P-001').not.toEqual(revisionBefore);
});

test('a file called .pdf that is not a PDF is told it is damaged or not a PDF; another file is told this version adds PDF files only', async ({ app }) => {
  const { page } = app;
  const NOT_A_PDF = 'not-a-pdf.pdf';
  test.skip(fixtureMissing(NOT_A_PDF) !== null, fixtureMissing(NOT_A_PDF) ?? '');
  await createProject(app, 'Refusals');
  await chooseFiles(app, [fixturePath(NOT_A_PDF), fixturePath('plan-g4.tif')]);
  const notices = page.locator('[data-testid="notice"][data-kind="error"]');
  await expect(notices).toHaveCount(2);
  await expect(notices.filter({ hasText: NOT_A_PDF }).getByTestId('notice-text')).toHaveText(`${NOT_A_PDF}: This file is damaged or is not a PDF, so it could not be added.`);
  await expect(notices.filter({ hasText: 'plan-g4.tif' }).getByTestId('notice-text')).toHaveText('plan-g4.tif: This version can only add PDF files.');
  await app.idle();
  expect(Object.keys((await documentNow(app)).sources)).toEqual([]);
});
