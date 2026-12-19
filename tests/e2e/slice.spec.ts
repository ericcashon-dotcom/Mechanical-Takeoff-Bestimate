/**
 * The bare slice, end to end, in the built program with its real canvas (docs/PLAN.md,
 * "Bare clickable slice"). Everything is done with the real mouse and keyboard; what is
 * checked is read from the screen (the length labels the engine drew, the dialog's
 * read-back, the chip, the notice, the rail) and from the saved document.
 *
 *   1. a new project; a fixture PDF of six pages is added: six sheets in the rail, each
 *      with its thumbnail, and the first one on the canvas;
 *   2. zoom with the wheel (the point under the pointer stays), pan with the middle button;
 *   3. Calibrate: two clicks on the ends of a dimension whose true length the fixture's
 *      ground truth gives, the length typed in feet and inches, the read-back, Set scale:
 *      the notice, the chip, Measure is the tool;
 *   4. Measure: the dimension the notice asks for, read from the status bar, and nothing is
 *      stored; Draw: a run ended with a double-click, a run
 *      ended with Enter, a run stopped with Esc before its first segment; every label on
 *      screen against the ground truth (0.1 % + 0.5 in), feet and inches only;
 *   5. a click at a fractional window position stores the point at that unrounded position
 *      (9.13), and Ctrl+Z takes the run back; Space with the left button pans;
 *   6. 10.5 typed in the Calibrate dialog reads back 10'-6" (decimal feet, never feet.inches);
 *   7. another sheet and back: the view is kept; back to Projects and open it again;
 *   8. Electron: the program closed and started again, the project opened: sheets, scale,
 *      runs and the labels on screen are the same; then a run, a save, SIGKILL, start
 *      again: the project opens with that run in it.
 *
 * The browser backend runs 1 to 7 (its storage is in memory: nothing outlives the page).
 *
 * PTK_WRITE_GOLDEN=<file> (Electron only) copies the project.json of the finished flow to
 * that file: tests/golden/v1/project.json was made that way.
 */
import fs from 'node:fs';
import path from 'node:path';
import { distance, parseFeetInches, sheetFeetPerPixel } from '../../src/core/index';
import type { Point, ProjectDoc, Run } from '../../src/core/index';
import type { CanvasFacts } from '../../src/shared/testHook';
import { createProject, expect, test } from './support/fixtures';
import type { AppUnderTest } from './support/fixtures';
import { canvasFacts, canvasIdle, clickSheet, clientOf, dragBy, expectStoredAtClick, fixtureMissing, fixturePath, labelOn, loadTruth, pointOf, sheetAt, truthPoints, viewAt } from './support/canvas';
import type { SentClick } from './support/canvas';
import { chooseFiles, documentNow, expectFeetAndInchesOnly } from './support/workspace';

const FIXTURE = 'mixed-orientation.pdf';
const SCALE_SET = 'Scale set. Check it: measure another dimension you know that runs the other way from the one you used.';
const HINT_MEASURE = 'Click where the measurement starts. Nothing is drawn or counted';
const HINT_DRAW = 'Click to start a run';
const HINT_DRAWING = 'Click to add a segment · double-click or Enter to finish · Backspace takes back a segment · Esc to stop';

const missing = fixtureMissing(FIXTURE);
test.skip(missing !== null, missing ?? '');

/** What one label on screen was measured against. */
interface LengthRow {
  readonly what: string;
  readonly shown: string;
  readonly shownIn: number;
  readonly truthIn: number;
  /** The unrounded length of the drawn segment (from the document and the calibration), inches. */
  readonly drawnIn: number;
}

function runsOn(doc: ProjectDoc, sheetId: string): Run[] {
  return Object.values(doc.runs).filter((r) => r.sheetId === sheetId);
}

function newRun(before: ProjectDoc, after: ProjectDoc): Run {
  const made = Object.values(after.runs).filter((r) => before.runs[r.id] === undefined);
  expect(made, 'one new run').toHaveLength(1);
  const run = made[0];
  if (run === undefined) throw new Error('no new run');
  return run;
}

function inches(text: string): number {
  const parsed = parseFeetInches(text);
  if (!parsed.ok) throw new Error(`the label "${text}" is not a length`);
  return parsed.feet * 12;
}

/**
 * Reads the label of every segment of a run from the screen and checks it against the
 * ground truth: within 0.1 % + 0.5 in (a label is to the nearest inch), feet and inches only.
 */
async function readRunLabels(app: AppUnderTest, doc: ProjectDoc, run: Run, truthFeet: readonly number[], zoom: number, what: string, rows: LengthRow[]): Promise<string[]> {
  const sheet = doc.sheets[run.sheetId];
  if (sheet === undefined) throw new Error('the run has no sheet');
  const fpp = sheetFeetPerPixel(sheet);
  if (fpp === null) throw new Error('the sheet has no scale');
  const xs = run.vertices.map((v) => v.x);
  const ys = run.vertices.map((v) => v.y);
  await viewAt(app, { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }, zoom);
  await canvasIdle(app);
  const facts = await canvasFacts(app);
  expect(run.vertices.length - 1, `${what}: segments`).toBe(truthFeet.length);
  const texts: string[] = [];
  for (const [i, feet] of truthFeet.entries()) {
    const a = run.vertices[i];
    const b = run.vertices[i + 1];
    if (a === undefined || b === undefined) throw new Error('missing vertex');
    const label = labelOn(facts, a, b);
    expect(label, `${what}, segment ${String(i + 1)}: a length label is on screen over its middle`).not.toBeNull();
    const text = label?.text ?? '';
    expectFeetAndInchesOnly(text);
    const row = { what: `${what}, segment ${String(i + 1)}`, shown: text, shownIn: inches(text), truthIn: feet * 12, drawnIn: distance(a, b) * fpp * 12 };
    rows.push(row);
    expect(Math.abs(row.shownIn - row.truthIn), `${row.what}: "${text}" against the truth ${String(feet)} ft`).toBeLessThanOrEqual(0.001 * row.truthIn + 0.5);
    texts.push(text);
  }
  return texts;
}

/** Draws a run through truth points with real clicks; `end` is how it is finished. Returns the clicks. */
async function drawRun(app: AppUnderTest, points: readonly Point[], end: 'double-click' | 'Enter'): Promise<SentClick[]> {
  const clicks: SentClick[] = [];
  for (const [i, p] of points.entries()) {
    const last = i === points.length - 1;
    clicks.push(await clickSheet(app, p, last && end === 'double-click' ? 2 : 1));
    if (i === 0) await expect(app.page.getByTestId('status-hint')).toHaveText(HINT_DRAWING);
  }
  if (end === 'Enter') await app.page.keyboard.press('Enter');
  await expect(app.page.getByTestId('status-hint')).toHaveText(HINT_DRAW);
  return clicks;
}

function sameView(a: CanvasFacts['view'], b: CanvasFacts['view']): boolean {
  return Math.abs(a.zoom - b.zoom) <= 1e-9 * a.zoom && Math.abs(a.cx - b.cx) <= 1e-6 && Math.abs(a.cy - b.cy) <= 1e-6 && a.rotation === b.rotation;
}

test('the bare slice end to end: import, pan and zoom, calibrate, draw, lengths against the ground truth, sheets, reopen, kill', async ({ app }) => {
  test.setTimeout(420_000);
  const truth = loadTruth(FIXTURE);
  const tp = truth.pages[0];
  if (tp === undefined) throw new Error('the fixture has no first page');
  const lengths: LengthRow[] = [];
  const clickErrors: number[] = [];
  let page = app.page;

  // ---- 1. a project, and a PDF of six pages --------------------------------------------------------
  await createProject(app, 'Slice check');
  await chooseFiles(app, [fixturePath(FIXTURE)]);
  await expect(page.getByTestId('sheet-item')).toHaveCount(6, { timeout: 120_000 });
  await app.idle();
  await expect(page.getByTestId('sheet-item').getByTestId('sheet-placeholder')).toHaveCount(0);
  await expect(page.getByTestId('sheet-thumb')).toHaveCount(6);
  const thumbs = await page.getByTestId('sheet-thumb').evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0));
  expect(thumbs, 'every thumbnail is a picture that loaded').toEqual([true, true, true, true, true, true]);
  const imported = await documentNow(app);
  expect(imported.sheetOrder.map((id) => imported.sheets[id]?.name)).toEqual(['P-001', 'P-002', 'P-003', 'P-004', 'P-005', 'P-006']);
  const sheetId = imported.sheetOrder[0] ?? '';
  const otherId = imported.sheetOrder[1] ?? '';
  const sheet = imported.sheets[sheetId];
  if (sheet === undefined) throw new Error('no first sheet');
  expect(sheet.raster).toMatchObject({ widthPx: 1650, heightPx: 1275, pxPerInch: 150 });
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', sheetId);
  await canvasIdle(app);
  let facts = await canvasFacts(app);
  expect(facts.sheetId).toBe(sheetId);
  expect(facts.raster, 'the sheet is drawn sharp').toBe('ready');
  expect(facts.blankTilePositions, 'no tile position was drawn without a picture').toBe(0);
  expect(facts.warnings, 'no engine warning').toEqual([]);
  await expect(page.getByTestId('status-raster')).toHaveCount(0);
  const at = truthPoints(tp, sheet.raster);

  // ---- 2. zoom with the wheel, pan with the middle button --------------------------------------------
  const pointer = { x: facts.host.left + 431.37, y: facts.host.top + 287.61 };
  const under = sheetAt(facts, pointer);
  const zoomText = await page.getByTestId('status-zoom').textContent();
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.wheel(0, -200);
  await canvasIdle(app);
  let after = await canvasFacts(app);
  expect(after.view.zoom / facts.view.zoom, 'one wheel step of 200 px zooms by exp(0.3)').toBeCloseTo(Math.exp(0.3), 9);
  const stays = sheetAt(after, pointer);
  expect(Math.hypot(stays.x - under.x, stays.y - under.y), 'the point under the pointer stays under it, sheet px').toBeLessThan(0.01);
  await expect(page.getByTestId('status-zoom')).not.toHaveText(zoomText ?? '');
  facts = after;
  await dragBy(app, pointer, { x: -83.4, y: 41.7 }, 'middle');
  await canvasIdle(app);
  after = await canvasFacts(app);
  expect(after.view.cx - facts.view.cx, 'a middle drag moves the sheet with the pointer (x)').toBeCloseTo(83.4 / facts.view.zoom, 3);
  expect(after.view.cy - facts.view.cy, 'a middle drag moves the sheet with the pointer (y)').toBeCloseTo(-41.7 / facts.view.zoom, 3);
  expect(after.tool).toEqual({ id: 'calibrate', state: 'idle' });

  // ---- 3. Calibrate on a dimension of known length -----------------------------------------------------
  const dim = tp.distances.find((d) => d.name === 'room-width');
  if (dim === undefined) throw new Error('no room-width dimension in the truth');
  expect(dim.label).toBe(`11'-6"`);
  const calA = pointOf(at, dim.a);
  const calB = pointOf(at, dim.b);
  await viewAt(app, calA, 2);
  const clickA = await clickSheet(app, calA);
  expect((await canvasFacts(app)).tool).toEqual({ id: 'calibrate', state: 'first' });
  await viewAt(app, calB, 2);
  const clickB = await clickSheet(app, calB);
  const dialog = page.getByTestId('cal-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('cal-distance-input')).toBeFocused();
  await page.keyboard.type(`11' 6"`);
  await expect(page.getByTestId('cal-parse-echo')).toHaveText(`= 11'-6"`);
  await expect(page.getByTestId('cal-zoom-warning')).toHaveCount(0);
  await expect(page.getByTestId('cal-short-baseline')).toHaveCount(0);
  await app.page.screenshot({ path: path.join(test.info().outputDir, 'calibrate-dialog.png') });
  await page.getByTestId('cal-apply').click();
  await expect(dialog).toHaveCount(0);
  const notice = page.getByTestId('notice').filter({ hasText: 'Scale set.' });
  await expect(notice.getByTestId('notice-text')).toHaveText(SCALE_SET);
  await expect(page.getByTestId('scale-chip')).toHaveText('Scale set');
  await expect(page.getByTestId('tool-measure')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'measure');
  await expect(page.getByTestId('status-hint')).toHaveText(HINT_MEASURE);
  const afterCal = await documentNow(app);
  const cal = afterCal.sheets[sheetId]?.calibration;
  if (cal === null || cal === undefined) throw new Error('no calibration');
  expect(cal).toMatchObject({ distanceFt: 11.5, enteredText: `11' 6"` });
  expect(cal.aZoom).toBeCloseTo(2, 1);
  clickErrors.push(expectStoredAtClick(clickA, cal.a, 'calibration point a'), expectStoredAtClick(clickB, cal.b, 'calibration point b'));
  expect(Math.hypot(cal.a.x - calA.x, cal.a.y - calA.y), 'calibration point a on its truth point, sheet px').toBeLessThan(0.01);
  expect(Math.hypot(cal.b.x - calB.x, cal.b.y - calB.y), 'calibration point b on its truth point, sheet px').toBeLessThan(0.01);
  await expect(page.getByTestId('sheet-item').nth(0)).toHaveAttribute('data-calibrated', 'true');

  // ---- 4. Measure the check the notice asks for, then Draw ------------------------------------------
  // A dimension that is known (28'-0"), measured with Measure: its length is read from the
  // status bar, and nothing is drawn, counted or stored.
  const check = tp.distances.find((d) => d.name === 'overall-width');
  if (check === undefined) throw new Error('no overall-width dimension in the truth');
  // Let the save of the scale finish first, so a save started by Measure would show.
  await expect.poll(async () => (await app.page.evaluate(() => window.__ptk?.saveState()))?.kind).toBe('saved');
  let before = await documentNow(app);
  const revisionBefore = await app.page.evaluate(() => window.__ptk?.saveState());
  await viewAt(app, pointOf(at, check.a), 1);
  await clickSheet(app, pointOf(at, check.a));
  await viewAt(app, pointOf(at, check.b), 1);
  await clickSheet(app, pointOf(at, check.b));
  const measured = page.getByTestId('status-measure');
  await expect(measured).toHaveText(`Measured 28'-0"`);
  const measuredFt = Number(await measured.getAttribute('data-length-ft'));
  expect(Math.abs(measuredFt - check.feet) * 12, 'the measurement against the truth, inches').toBeLessThanOrEqual(0.001 * check.feet * 12 + 0.5);
  expectFeetAndInchesOnly((await measured.textContent()) ?? '');
  expect(await documentNow(app), 'Measure creates nothing').toEqual(before);
  expect(await app.page.evaluate(() => window.__ptk?.saveState())).toEqual(revisionBefore);
  await expect(page.getByTestId('lengths-empty')).toHaveText('Nothing drawn on this sheet yet.');
  await page.keyboard.press('Escape');
  await expect(measured).toHaveCount(0);
  await page.keyboard.press('d');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');
  await expect(page.getByTestId('status-hint')).toHaveText(HINT_DRAW);

  // A run of seven points, ended with a double-click on the last.
  const run2 = tp.runs.find((r) => r.name === 'RUN-2');
  const run3 = tp.runs.find((r) => r.name === 'RUN-3');
  const run1 = tp.runs.find((r) => r.name === 'RUN-1');
  if (run2 === undefined || run3 === undefined || run1 === undefined) throw new Error('runs missing from the truth');
  const run2Points = run2.points.map((n) => pointOf(at, n));
  await viewAt(app, { x: (611.25 + 930) / 2, y: (532.5 + 701.25) / 2 }, 2);
  before = await documentNow(app);
  const run2Clicks = await drawRun(app, run2Points, 'double-click');
  const afterRun2 = await documentNow(app);
  const drawn2 = newRun(before, afterRun2);
  expect(drawn2.vertices, 'a double-click ends the run without a stub segment').toHaveLength(7);
  const run2Texts = await readRunLabels(app, afterRun2, drawn2, run2.segmentFeet, 2, 'RUN-2 (double-click)', lengths);

  // A run of five points, ended with Enter.
  const run3Points = run3.points.map((n) => pointOf(at, n));
  await viewAt(app, { x: (1042.5 + 1323.75) / 2, y: (541.875 + 654.375) / 2 }, 2);
  before = await documentNow(app);
  const run3Clicks = await drawRun(app, run3Points, 'Enter');
  const afterRun3 = await documentNow(app);
  const drawn3 = newRun(before, afterRun3);
  expect(drawn3.vertices).toHaveLength(5);
  const run3Texts = await readRunLabels(app, afterRun3, drawn3, run3.segmentFeet, 2, 'RUN-3 (Enter)', lengths);

  for (const [clicks, run] of [
    [run2Clicks, drawn2],
    [run3Clicks, drawn3],
  ] as const) {
    for (const [i, click] of clicks.entries()) {
      const v = run.vertices[i];
      if (v === undefined) throw new Error('missing vertex');
      clickErrors.push(expectStoredAtClick(click, v, `vertex ${String(i + 1)}`));
    }
  }

  // A run stopped with Esc after its start point: nothing is stored, the tool is ready again.
  const r1a = pointOf(at, run1.points[0] ?? '');
  const r1b = pointOf(at, run1.points[1] ?? '');
  await viewAt(app, r1a, 1);
  before = await documentNow(app);
  await clickSheet(app, r1a);
  await expect(page.getByTestId('status-hint')).toHaveText(HINT_DRAWING);
  facts = await canvasFacts(app);
  const towardClient = clientOf(facts, { x: (r1a.x + r1b.x) / 2, y: r1a.y });
  await page.mouse.move(Math.min(towardClient.x, facts.host.left + facts.host.width - 10), towardClient.y);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('status-hint')).toHaveText(HINT_DRAW);
  expect((await canvasFacts(app)).tool).toEqual({ id: 'draw', state: 'idle' });
  expect(Object.keys((await documentNow(app)).runs).sort(), 'Esc before the first segment stores nothing').toEqual(Object.keys(before.runs).sort());

  // ---- 5. a click at a fractional position (9.13), Ctrl+Z, and Space with the left button pans --------
  facts = await viewAt(app, { x: 700, y: 1000 }, 1.37);
  const frac = [
    { x: facts.host.left + 300.37, y: facts.host.top + 400.61 },
    { x: facts.host.left + 511.73, y: facts.host.top + 400.29 },
  ];
  before = await documentNow(app);
  const fracClicks: SentClick[] = [];
  for (const [i, client] of frac.entries()) {
    await page.mouse.move(client.x, client.y);
    if (i === 0) {
      await page.mouse.down();
      await page.mouse.up();
    } else {
      await page.mouse.click(client.x, client.y, { clickCount: 2 });
    }
    fracClicks.push({ client, facts });
  }
  await expect(page.getByTestId('status-hint')).toHaveText(HINT_DRAW);
  const afterFrac = await documentNow(app);
  const fracRun = newRun(before, afterFrac);
  expect(fracRun.vertices).toHaveLength(2);
  for (const [i, click] of fracClicks.entries()) {
    const v = fracRun.vertices[i];
    if (v === undefined) throw new Error('missing vertex');
    clickErrors.push(expectStoredAtClick(click, v, `fractional click ${String(i + 1)}`));
    // Not what a click rounded to whole CSS pixels would have stored.
    const rounded = sheetAt(facts, { x: Math.round(click.client.x), y: Math.round(click.client.y) });
    expect(Math.hypot(v.x - rounded.x, v.y - rounded.y), 'the position was not rounded to whole pixels').toBeGreaterThan(0.2 / facts.view.zoom);
  }
  await page.keyboard.press('Control+z');
  await expect.poll(async () => Object.keys((await documentNow(app)).runs).length, 'Ctrl+Z takes the whole run back').toBe(Object.keys(before.runs).length);

  facts = await canvasFacts(app);
  const spaceFrom = { x: facts.host.left + 400.5, y: facts.host.top + 300.5 };
  await page.keyboard.down('Space');
  await dragBy(app, spaceFrom, { x: 57.25, y: -33.5 }, 'left');
  await page.keyboard.up('Space');
  await canvasIdle(app);
  after = await canvasFacts(app);
  expect(after.view.cx - facts.view.cx, 'Space and a left drag pan (x)').toBeCloseTo(-57.25 / facts.view.zoom, 3);
  expect(after.view.cy - facts.view.cy, 'Space and a left drag pan (y)').toBeCloseTo(33.5 / facts.view.zoom, 3);
  expect(after.tool, 'and draw nothing').toEqual({ id: 'draw', state: 'idle' });
  expect(Object.keys((await documentNow(app)).runs).length).toBe(Object.keys(before.runs).length);

  // ---- 6. 10.5 typed is decimal feet: 10'-6" -----------------------------------------------------------
  await page.getByTestId('tool-calibrate').click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'calibrate');
  const bay = tp.distances.find((d) => d.name === 'bay-x-1');
  if (bay === undefined) throw new Error('no bay-x-1 in the truth');
  await viewAt(app, pointOf(at, bay.a), 1.5);
  await clickSheet(app, pointOf(at, bay.a));
  await clickSheet(app, pointOf(at, bay.b));
  await expect(dialog).toBeVisible();
  await page.keyboard.type('10.5');
  await expect(page.getByTestId('cal-parse-echo')).toHaveText(`= 10'-6"`);
  await expect(page.getByTestId('cal-impact')).toContainText('2 runs on this sheet total');
  expectFeetAndInchesOnly((await dialog.textContent()) ?? '');
  await page.getByTestId('cal-cancel').click();
  await expect(dialog).toHaveCount(0);
  expect((await documentNow(app)).sheets[sheetId]?.calibration?.distanceFt, 'Cancel leaves the scale as it was').toBe(11.5);
  await page.keyboard.press('d');
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-tool', 'draw');
  expectFeetAndInchesOnly(await page.locator('body').innerText());

  // ---- 7. another sheet and back: the view is kept; Projects and back ---------------------------------
  await viewAt(app, { x: 870, y: 600 }, 1.2);
  const kept = (await canvasFacts(app)).view;
  await page.getByTestId('sheet-item').nth(1).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', otherId);
  await canvasIdle(app);
  facts = await canvasFacts(app);
  expect(facts.sheetId).toBe(otherId);
  expect(facts.raster).toBe('ready');
  await expect(page.getByTestId('scale-chip')).toHaveText('No scale');
  await page.getByTestId('sheet-item').nth(0).click();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-current-sheet', sheetId);
  await canvasIdle(app);
  facts = await canvasFacts(app);
  expect(sameView(facts.view, kept), `the view of the sheet is kept: ${JSON.stringify(facts.view)} against ${JSON.stringify(kept)}`).toBe(true);
  await expect(page.getByTestId('scale-chip')).toHaveText('Scale set');
  await app.idle();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  const labelsBefore = facts.labels.map((l) => l.text).sort();
  expect(labelsBefore.length, 'labels on screen at this view').toBeGreaterThan(0);

  await page.getByTestId('back-to-projects').click();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await page.getByTestId('project-card').click();
  await expect(page.getByTestId('sheet-item')).toHaveCount(6);
  await canvasIdle(app);
  facts = await canvasFacts(app);
  expect(facts.sheetId).toBe(sheetId);
  expect(sameView(facts.view, kept), 'the view is the saved one after opening the project again').toBe(true);
  expect(facts.labels.map((l) => l.text).sort()).toEqual(labelsBefore);

  const summary = [
    `lengths read from the screen: ${String(lengths.length)} labels; worst label against the truth ${Math.max(...lengths.map((r) => Math.abs(r.shownIn - r.truthIn))).toFixed(3)} in; worst drawn (unrounded) length against the truth ${Math.max(...lengths.map((r) => Math.abs(r.drawnIn - r.truthIn))).toExponential(3)} in`,
    `stored points against screenToSheet of the unrounded clicks: worst ${Math.max(...clickErrors).toExponential(3)} sheet px over ${String(clickErrors.length)} clicks`,
    ...lengths.map((r) => `  ${r.what}: shown ${r.shown}, truth ${String(r.truthIn)} in, drawn ${r.drawnIn.toFixed(4)} in`),
  ];
  await test.info().attach('slice-lengths', { body: summary.join('\n'), contentType: 'text/plain' });
  console.log(`[${app.kind}] ${summary.slice(0, 2).join('\n')}`);

  if (app.kind !== 'electron') return;

  // ---- 8. close the program, start it again, open the project -------------------------------------------
  const docBefore = await documentNow(app);
  await app.relaunch();
  page = app.page;
  await page.getByTestId('project-card').click();
  await expect(page.getByTestId('sheet-item')).toHaveCount(6);
  await expect(page.getByTestId('sheet-thumb')).toHaveCount(6);
  await expect(page.getByTestId('scale-chip')).toHaveText('Scale set');
  await canvasIdle(app);
  facts = await canvasFacts(app);
  expect(facts.sheetId).toBe(sheetId);
  expect(sameView(facts.view, kept), 'the view is the saved one after a restart').toBe(true);
  expect(facts.labels.map((l) => l.text).sort(), 'the same lengths on screen after a restart').toEqual(labelsBefore);
  const reopened = await documentNow(app);
  expect(reopened.sheets).toEqual(docBefore.sheets);
  expect(reopened.runs).toEqual(docBefore.runs);
  expect(runsOn(reopened, sheetId)).toHaveLength(2);
  // The labels of each run, read again.
  expect(await readRunLabels(app, reopened, drawn2, run2.segmentFeet, 2, 'RUN-2 after a restart', [])).toEqual(run2Texts);
  expect(await readRunLabels(app, reopened, drawn3, run3.segmentFeet, 2, 'RUN-3 after a restart', [])).toEqual(run3Texts);

  // A run, its save, and the program killed at once.
  await page.keyboard.press('d');
  await viewAt(app, { x: (r1a.x + r1b.x) / 2, y: r1a.y }, 0.9);
  before = await documentNow(app);
  await drawRun(app, [r1a, r1b], 'Enter');
  const afterRun1 = await documentNow(app);
  const lastRun = newRun(before, afterRun1);
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  const electronApp = app.electronApp;
  if (electronApp === null) throw new Error('no Electron application');
  electronApp.process().kill('SIGKILL');
  await app.relaunch();
  page = app.page;
  await page.getByTestId('project-card').click();
  await expect(page.getByTestId('sheet-item')).toHaveCount(6);
  await canvasIdle(app);
  const afterKill = await documentNow(app);
  expect(afterKill.runs[lastRun.id], 'the run saved just before the kill is there').toEqual(lastRun);
  expect(runsOn(afterKill, sheetId)).toHaveLength(3);
  expect(await readRunLabels(app, afterKill, lastRun, run1.segmentFeet, 0.9, 'RUN-1 after SIGKILL', lengths)).toEqual([`24'-0"`]);

  const golden = process.env.PTK_WRITE_GOLDEN;
  if (golden !== undefined && golden !== '' && app.storage !== null) {
    await app.idle();
    const folders = fs.readdirSync(app.storage.libraryDir).filter((name) => fs.existsSync(path.join(app.storage?.libraryDir ?? '', name, 'project.json')));
    expect(folders).toHaveLength(1);
    fs.copyFileSync(path.join(app.storage.libraryDir, folders[0] ?? '', 'project.json'), golden);
  }
});
