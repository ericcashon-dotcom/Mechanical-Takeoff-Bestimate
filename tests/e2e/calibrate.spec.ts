/**
 * The Calibrate distance dialog (docs/ui-notes.md, "Dialogs and notices"; docs/ARCHITECTURE.md
 * sections 5 and 10), on both backends and without a canvas: the two clicked points come
 * through the workspace session, exactly as the Calibrate tool hands them over, and the
 * distance is typed with the real keyboard.
 *
 * Owner decision: every length on screen is in feet and inches, never in decimal feet. A
 * typed decimal is decimal feet and is read back in feet and inches. Every length these
 * tests read from the screen is checked for that (`expectFeetAndInchesOnly`).
 */
import { expect, screenshotPath, test } from './support/fixtures';
import type { AppUnderTest } from './support/fixtures';
import { GOOD_CLICKS, calibrateThroughDialog, calibrationOf, expectFeetAndInchesOnly, openCalibrateDialog, projectWithSheets, workspaceFacts } from './support/workspace';

const EMPTY_PROMPT = `Type a distance, for example 40' 6" or 40.5.`;
const MIXED = `Use decimal feet or feet and inches, not both: 40.5 or 40' 6".`;

async function oneSheet(app: AppUnderTest, name: string): Promise<string> {
  const [sheet] = await projectWithSheets(app, name, { 'M-101.pdf': 1 });
  if (sheet === undefined) throw new Error('a sheet expected');
  return sheet.id;
}

test('the dialog reads the typed distance back live, in feet and inches, in larger type than the field', async ({ app }) => {
  const { page } = app;
  await oneSheet(app, 'Read Back');
  await openCalibrateDialog(app);
  const input = page.getByTestId('cal-distance-input');
  const echo = page.getByTestId('cal-parse-echo');

  await expect(page.getByTestId('cal-dialog')).toContainText('Calibrate distance');
  await expect(page.getByLabel('Real distance between the two points')).toBeFocused();
  await expect(input).toHaveAttribute('placeholder', `e.g. 40' 6"  or  40-6`);
  await expect(page.getByTestId('cal-apply')).toHaveText('Set scale');
  await expect(page.getByTestId('cal-cancel')).toHaveText('Cancel');

  // An empty field says what to type; it is not an error yet.
  await expect(echo).toHaveText(EMPTY_PROMPT);
  await expect(echo).toHaveAttribute('data-state', 'empty');

  // What is typed, what is shown back, and the unrounded feet behind it.
  const table: [typed: string, shown: string, feet: number][] = [
    ['10.5', `= 10'-6"`, 10.5],
    ['10-6', `= 10'-6"`, 10.5],
    [`10' 6"`, `= 10'-6"`, 10.5],
    [`125.50'`, `= 125'-6"`, 125.5],
    ['40', `= 40'-0"`, 40],
    ['40.5 ft', `= 40'-6"`, 40.5],
    [`40'-6 1/2"`, `= 40'-6 1/2"`, 40 + 6.5 / 12],
    ['40-6-1/2', `= 40'-6 1/2"`, 40 + 6.5 / 12],
    [`6"`, `= 0'-6"`, 0.5],
    // A decimal is decimal feet, never feet.inches.
    ['10.11', `= 10'-1 5/16"`, 10.11],
  ];
  for (const [typed, shown, feet] of table) {
    await input.fill(typed);
    await expect(echo, typed).toHaveText(shown);
    await expect(echo, typed).toHaveAttribute('data-state', 'ok');
    expect(Number(await echo.getAttribute('data-feet')), typed).toBe(feet);
    expectFeetAndInchesOnly((await echo.textContent()) ?? '');
  }

  // The reading is in larger type than the field it was typed in.
  await input.fill('10.5');
  const sizes = await page.evaluate(() => {
    const px = (testId: string): number => Number.parseFloat(getComputedStyle(document.querySelector(`[data-testid="${testId}"]`)!).fontSize);
    return { echo: px('cal-parse-echo'), input: px('cal-distance-input') };
  });
  expect(sizes.input).toBe(13);
  expect(sizes.echo).toBeGreaterThan(sizes.input);
  await page.screenshot({ path: screenshotPath(`${app.kind}-11-calibrate-read-back.png`), animations: 'disabled' });

  // A text that cannot be read says why, and Enter does not apply it.
  await input.fill(`40.5' 6"`);
  await expect(echo).toHaveText(MIXED);
  await expect(echo).toHaveAttribute('data-state', 'refused');
  expect(await echo.getAttribute('data-feet')).toBeNull();
  await page.screenshot({ path: screenshotPath(`${app.kind}-12-calibrate-refusal.png`), animations: 'disabled' });
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('cal-dialog')).toBeVisible();
  await expect(input).toBeFocused();
  for (const [typed, reason] of [
    ['0', 'The distance must be more than zero.'],
    ['-5', 'A distance cannot be negative.'],
    [`40' 12"`, 'Inches must be less than 12 when feet are given.'],
    ['forty', `That is not a distance this program can read. Try 40' 6", 40-6 or 40.5.`],
  ] as const) {
    await input.fill(typed);
    await expect(echo, typed).toHaveText(reason);
    await expect(echo, typed).toHaveAttribute('data-state', 'refused');
  }

  // Set scale with nothing typed stays open, and the prompt turns into the reason.
  await input.fill('');
  await expect(echo).toHaveAttribute('data-state', 'empty');
  await page.getByTestId('cal-apply').click();
  await expect(page.getByTestId('cal-dialog')).toBeVisible();
  await expect(echo).toHaveText(EMPTY_PROMPT);
  await expect(echo).toHaveAttribute('data-state', 'refused');
  await expect(input).toBeFocused();
  // Typing again takes the red away.
  await page.keyboard.type('1');
  await expect(echo).toHaveText(`= 1'-0"`);
  expect((await workspaceFacts(app)).calibrating).toBe(true);
});

test('Set scale and Enter apply exactly what the reading shows; Cancel and Esc change nothing', async ({ app }) => {
  const { page } = app;
  const sheetId = await oneSheet(app, 'Apply');
  const chip = page.getByTestId('scale-chip');

  // Esc, then Cancel: the dialog goes, nothing is set.
  await openCalibrateDialog(app);
  await page.getByTestId('cal-distance-input').fill('40-6');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  await openCalibrateDialog(app);
  // The dialog opens empty every time.
  await expect(page.getByTestId('cal-distance-input')).toHaveValue('');
  await page.getByTestId('cal-distance-input').fill('40-6');
  await page.getByTestId('cal-cancel').click();
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  expect(await calibrationOf(app, sheetId)).toBeNull();
  await expect(chip).toHaveText('No scale');
  await expect(page.getByTestId('notice')).toHaveCount(0);

  // Enter applies a typed decimal as decimal feet, and keeps what was typed word for word.
  await openCalibrateDialog(app);
  await page.keyboard.type(`125.50'`);
  await expect(page.getByTestId('cal-parse-echo')).toHaveText(`= 125'-6"`);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  const first = await calibrationOf(app, sheetId);
  expect(first).toMatchObject({ ...GOOD_CLICKS, distanceFt: 125.5, enteredText: `125.50'` });
  expect(first?.calibratedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  await expect(chip).toHaveText('Scale set');

  // The Set scale button does the same, with feet, inches and a fraction.
  await calibrateThroughDialog(app, `40'-6 1/2"`, { a: { x: 10, y: 10 }, b: { x: 10, y: 4010 }, aZoom: 2, bZoom: 4 });
  expect(await calibrationOf(app, sheetId)).toMatchObject({ a: { x: 10, y: 10 }, b: { x: 10, y: 4010 }, aZoom: 2, bZoom: 4, distanceFt: 40 + 6.5 / 12, enteredText: `40'-6 1/2"` });
  await app.idle();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
});

test('the precision notes: zoom in closer, short baseline, or none; neither blocks', async ({ app }) => {
  const { page } = app;
  const sheetId = await oneSheet(app, 'Notes');
  const zoomNote = page.getByTestId('cal-zoom-warning');
  const shortNote = page.getByTestId('cal-short-baseline');

  // 1875 px clicked at zoom 1: nothing to say.
  await openCalibrateDialog(app);
  await expect(zoomNote).toHaveCount(0);
  await expect(shortNote).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The same span clicked at zoom 0.125: one pixel at each end is 16 sheet pixels, 0.85 % of 1875.
  await openCalibrateDialog(app, { ...GOOD_CLICKS, aZoom: 0.125, bZoom: 0.125 });
  await expect(zoomNote).toHaveText('Zoom in closer on each end: at this zoom a one-pixel slip at each end can change every length by about 0.9 %.');
  expect(Number(await zoomNote.getAttribute('data-estimated-error-pct'))).toBeCloseTo(0.8533333333333334, 12);
  await expect(shortNote).toHaveCount(0);
  await page.getByTestId('cal-distance-input').fill(`40' 6"`);
  await expect(page.getByTestId('cal-parse-echo')).toHaveText(`= 40'-6"`);
  await page.screenshot({ path: screenshotPath(`${app.kind}-13-calibrate-zoom-note.png`), animations: 'disabled' });
  await page.keyboard.press('Escape');

  // 150 px clicked at the closest zoom: a short baseline.
  const short = { a: { x: 500, y: 500 }, b: { x: 650, y: 500 }, aZoom: 16, bZoom: 16 };
  await openCalibrateDialog(app, short);
  await expect(shortNote).toHaveText('Short baseline — small click errors are magnified. A longer dimension gives a better scale.');
  await expect(zoomNote).toHaveCount(0);
  // The amber of ui-notes: warning text on its background.
  expect(await shortNote.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor])).toEqual(['rgb(146, 64, 14)', 'rgb(255, 247, 230)']);
  await page.getByTestId('cal-distance-input').fill('3-0');
  await page.screenshot({ path: screenshotPath(`${app.kind}-14-calibrate-short-baseline.png`), animations: 'disabled' });

  // A note never blocks: Set scale applies.
  await page.getByTestId('cal-apply').click();
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  expect(await calibrationOf(app, sheetId)).toMatchObject({ ...short, distanceFt: 3, enteredText: '3-0' });
  await app.idle();
});

test('recalibrating a sheet that has runs shows the totals before and after, before anything is applied', async ({ app }) => {
  const { page } = app;
  const sheetId = await oneSheet(app, 'Impact');
  const span = { a: { x: 1000, y: 1000 }, b: { x: 1400, y: 1000 }, aZoom: 4, bZoom: 4 };
  const impact = page.getByTestId('cal-impact');

  // A sheet without runs has nothing to show, calibrated or not.
  await openCalibrateDialog(app, span);
  await page.getByTestId('cal-distance-input').fill('100');
  await expect(impact).toHaveCount(0);
  await page.getByTestId('cal-apply').click();
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  await openCalibrateDialog(app, span);
  await page.getByTestId('cal-distance-input').fill('125');
  await expect(impact).toHaveCount(0);
  await page.keyboard.press('Escape');

  // 100 ft over 400 px is 0.25 ft per pixel. One run of 500 px (3-4-5) and 600 px: 1100 px, 275 ft.
  await page.evaluate(() => window.__ptk?.workspace.drawRun([{ x: 0, y: 0 }, { x: 300, y: 400 }, { x: 300, y: 1000 }]));
  await openCalibrateDialog(app, span);
  await expect(impact).toHaveText(`1 run on this sheet totals 275'-0" now.`);
  await page.getByTestId('cal-distance-input').fill('125');
  // 125 ft over the same 400 px: every length grows by a quarter; 343.75 ft is 343 ft 9 in.
  await expect(impact).toHaveText(`1 run on this sheet totals 275'-0" now. With this scale it totals 343'-9" (+25.0 %).`);
  expect(await impact.evaluate((el) => [el.getAttribute('data-run-count'), el.getAttribute('data-before-ft'), el.getAttribute('data-after-ft'), el.getAttribute('data-change-pct')])).toEqual(['1', '275', '343.75', '25']);
  expectFeetAndInchesOnly((await impact.textContent()) ?? '');
  // The same distance as now: no change.
  await page.getByTestId('cal-distance-input').fill('100');
  await expect(impact).toHaveText(`1 run on this sheet totals 275'-0" now. With this scale it totals 275'-0" (no change).`);
  // Nothing has been applied by looking.
  expect((await calibrationOf(app, sheetId))?.distanceFt).toBe(100);
  await page.keyboard.press('Escape');

  // Two more runs, each 2000 px straight across: 500 ft each, 1275 ft in all.
  await page.evaluate(() => {
    window.__ptk?.workspace.drawRun([{ x: 100, y: 3000 }, { x: 2100, y: 3000 }]);
    window.__ptk?.workspace.drawRun([{ x: 100, y: 3500 }, { x: 2100, y: 3500 }]);
  });
  await openCalibrateDialog(app, span);
  await page.getByTestId('cal-distance-input').fill(`97' 9 5/8"`);
  // 97 ft 9 5/8 in is 97.802083... ft: 2.1979 % less. 5100 px at 0.244505... ft/px is 1246.9765625 ft: 1246 ft 11.72 in.
  await expect(impact).toHaveText(`3 runs on this sheet total 1275'-0" now. With this scale they total 1247'-0" (\u22122.2 %).`);
  expect(Number(await impact.getAttribute('data-after-ft'))).toBeCloseTo(1246.9765625, 9);
  expect(Number(await impact.getAttribute('data-change-pct'))).toBeCloseTo(-2.19791666666, 9);
  expectFeetAndInchesOnly((await impact.textContent()) ?? '');
  await page.screenshot({ path: screenshotPath(`${app.kind}-15-calibrate-impact.png`), animations: 'disabled' });

  // Set scale applies it: the runs are untouched, and their lengths follow from the new scale.
  const runsBefore = (await page.evaluate(() => window.__ptk?.document()?.runs)) ?? {};
  await page.getByTestId('cal-apply').click();
  await expect(page.getByTestId('cal-dialog')).toHaveCount(0);
  expect((await calibrationOf(app, sheetId))?.distanceFt).toBe(97 + 9.625 / 12);
  expect((await page.evaluate(() => window.__ptk?.document()?.runs)) ?? {}).toEqual(runsBefore);
  await openCalibrateDialog(app, span);
  await expect(impact).toHaveText(`3 runs on this sheet total 1247'-0" now.`);
  await page.keyboard.press('Escape');
  await app.idle();
});
