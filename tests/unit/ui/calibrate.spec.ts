import { describe, expect, it } from 'vitest';
import { STAND_IN_RASTER } from '../../../src/app/standInImporter';
import { PARSE_ERROR_MESSAGES, createDocStore, createRun, formatFeetInches, importSheets, newProjectDoc, setCalibration } from '../../../src/core/index';
import type { ProjectDoc } from '../../../src/core/index';
import { CLICKS_UNUSABLE, POINTS_UNUSABLE, SHORT_BASELINE_NOTE, changeText, impactWords, precisionNote, readDistance, zoomNote } from '../../../src/ui/workspace/calibrateWords';

/**
 * The words of the Calibrate distance dialog (docs/ui-notes.md; docs/ARCHITECTURE.md
 * sections 5 and 10). The expected values are written out by hand from the documents:
 * a typed decimal is decimal feet and is read back in feet and inches (owner decision OD1),
 * and no length is ever shown in decimal feet.
 */
const WHEN = '2026-12-18T10:00:00.000Z';
const SHEET = 'Sheet0000001';

/** A length on screen is feet and inches: never a decimal point in a number of feet, never "ft". */
function expectFeetAndInchesOnly(text: string): void {
  expect(text, text).not.toMatch(/\.\d*\s*(ft|feet|foot)/i);
  expect(text, text).not.toMatch(/\bft\b/i);
  expect(text, text).not.toMatch(/\d\.\d+\s*'/);
}

describe('the live reading of a typed distance', () => {
  it("reads the forms of section 5 back in feet and inches", () => {
    const table: [typed: string, echo: string, feet: number][] = [
      ['10.5', `= 10'-6"`, 10.5],
      ['10-6', `= 10'-6"`, 10.5],
      [`10' 6"`, `= 10'-6"`, 10.5],
      [`125.50'`, `= 125'-6"`, 125.5],
      ['40', `= 40'-0"`, 40],
      [`40'`, `= 40'-0"`, 40],
      ['40 ft', `= 40'-0"`, 40],
      ['40.5 ft', `= 40'-6"`, 40.5],
      [`6"`, `= 0'-6"`, 0.5],
      [`40'-6 1/2"`, `= 40'-6 1/2"`, 40 + 6.5 / 12],
      ['40 6 1/2', `= 40'-6 1/2"`, 40 + 6.5 / 12],
      ['40-6-1/2', `= 40'-6 1/2"`, 40 + 6.5 / 12],
      // A decimal is decimal feet, never feet.inches: 10.11 ft is 10 ft 1.32 in.
      ['10.11', `= 10'-1 5/16"`, 10.11],
      ['  40’ 6”  ', `= 40'-6"`, 40.5],
    ];
    for (const [typed, echo, feet] of table) {
      const reading = readDistance(typed);
      expect(reading, typed).toEqual({ kind: 'ok', feet, echo });
      expectFeetAndInchesOnly(echo);
    }
  });

  it('says what to type for an empty field, and why for a text it cannot read', () => {
    expect(readDistance('')).toEqual({ kind: 'empty', message: `Type a distance, for example 40' 6" or 40.5.` });
    expect(readDistance('   ')).toEqual({ kind: 'empty', message: PARSE_ERROR_MESSAGES.EMPTY });
    expect(readDistance(`40.5' 6"`)).toEqual({ kind: 'refused', message: `Use decimal feet or feet and inches, not both: 40.5 or 40' 6".` });
    expect(readDistance('0')).toEqual({ kind: 'refused', message: 'The distance must be more than zero.' });
    expect(readDistance('-5')).toEqual({ kind: 'refused', message: 'A distance cannot be negative.' });
    expect(readDistance(`40' 12"`)).toEqual({ kind: 'refused', message: 'Inches must be less than 12 when feet are given.' });
    expect(readDistance('forty')).toEqual({ kind: 'refused', message: PARSE_ERROR_MESSAGES.NOT_A_LENGTH });
    expect(readDistance('40 1/2')).toEqual({ kind: 'refused', message: PARSE_ERROR_MESSAGES.AMBIGUOUS });
  });

  it('never reads a decimal back as decimal feet: every value with up to two decimals', () => {
    for (let hundredths = 1; hundredths <= 30_000; hundredths += 7) {
      const typed = (hundredths / 100).toFixed(2);
      const reading = readDistance(typed);
      if (reading.kind !== 'ok') throw new Error(`${typed} was not read`);
      expect(reading.feet).toBe(Number(typed));
      expect(reading.echo).toBe(`= ${formatFeetInches(Number(typed), { precision: 1 / 16 })}`);
      expectFeetAndInchesOnly(reading.echo);
      expect(reading.echo).toMatch(/^= \d+'-\d{1,2}( \d{1,2}\/\d{1,2})?"$/);
    }
  });
});

describe('the precision notes (section 10, Calibrate step 4)', () => {
  const at = (zoom: number, px: number) => ({ a: { x: 0, y: 0 }, b: { x: px, y: 0 }, aZoom: zoom, bZoom: zoom });

  it('zoomed out: the estimate is filled in to one decimal', () => {
    // The core's own example: 1875 px clicked at zoom 0.125 is 0.8533 %.
    expect(precisionNote(at(0.125, 1875))).toEqual({
      kind: 'zoomed-out',
      estimatedErrorPct: 0.8533333333333334,
      text: 'Zoom in closer on each end: at this zoom a one-pixel slip at each end can change every length by about 0.9 %.',
    });
    expect(zoomNote(0.26)).toContain('by about 0.3 %.');
    expect(zoomNote(2)).toContain('by about 2.0 %.');
  });

  it('short baseline, and neither', () => {
    expect(precisionNote(at(16, 150))).toEqual({ kind: 'short-baseline', text: 'Short baseline — small click errors are magnified. A longer dimension gives a better scale.' });
    expect(SHORT_BASELINE_NOTE).toMatch(/^Short baseline — /);
    expect(precisionNote(at(1, 1875))).toEqual({ kind: 'none' });
    // Exactly at the two lines: no note.
    expect(precisionNote(at(1, 800))).toEqual({ kind: 'none' });
    expect(precisionNote(at(16, 200))).toEqual({ kind: 'none' });
    // Both reasons apply and zooming in would cure it: the zoom note.
    expect(precisionNote(at(1, 100)).kind).toBe('zoomed-out');
    // No zoom is enough for 40 px: the short-baseline note.
    expect(precisionNote(at(16, 40)).kind).toBe('short-baseline');
  });

  it('points that cannot give a scale are said to be unusable, without throwing', () => {
    // Closer than a pixel: too close together.
    expect(precisionNote(at(1, 0.5))).toEqual({ kind: 'unusable', text: POINTS_UNUSABLE });
    expect(POINTS_UNUSABLE).toContain('too close together');
    // A zoom or a coordinate that is not a usable number is not blamed on the distance between the points.
    expect(precisionNote(at(0, 500))).toEqual({ kind: 'unusable', text: CLICKS_UNUSABLE });
    expect(precisionNote({ a: { x: Number.NaN, y: 0 }, b: { x: 5, y: 0 }, aZoom: 1, bZoom: 1 })).toEqual({ kind: 'unusable', text: CLICKS_UNUSABLE });
    expect(precisionNote({ a: { x: 0, y: 0 }, b: { x: 500, y: 0 }, aZoom: Number.POSITIVE_INFINITY, bZoom: 1 })).toEqual({ kind: 'unusable', text: CLICKS_UNUSABLE });
    expect(CLICKS_UNUSABLE).not.toContain('close');
  });
});

describe('the totals before and after (the spec guardrail for a sheet that has runs)', () => {
  /** A sheet calibrated at 100 ft over 400 px (0.25 ft per pixel), with `runs` runs of 1100 px each. */
  function sheetWithRuns(runs: number): ProjectDoc {
    let n = 0;
    const id = (): string => `Id${String(++n).padStart(10, '0')}`;
    const store = createDocStore(newProjectDoc({ name: 'Impact' }, () => 'DocId0000001', WHEN));
    store.dispatch(
      importSheets({
        sources: [{ id: 'Source000001', kind: 'pdf', file: 'Source000001.pdf', originalName: 'a.pdf', byteLength: 10, sha256: 'b'.repeat(64), pageCount: 1, importedAt: WHEN }],
        sheets: [{ id: SHEET, name: 'M-101', source: { sourceId: 'Source000001', pageIndex: 0 }, raster: STAND_IN_RASTER }],
      }),
    );
    if (runs > 0) store.dispatch(setCalibration(SHEET, { a: { x: 1000, y: 1000 }, b: { x: 1400, y: 1000 }, aZoom: 1, bZoom: 1, distanceFt: 100, enteredText: '100', calibratedAt: WHEN }));
    for (let i = 0; i < runs; i++) {
      // 3-4-5: 500 px, then 600 px straight down.
      store.dispatch(createRun({ id: id(), sheetId: SHEET, vertices: [{ id: id(), x: 0, y: 0 }, { id: id(), x: 300, y: 400 }, { id: id(), x: 300, y: 1000 }] }));
    }
    return store.getState();
  }
  const sameSpan = { a: { x: 1000, y: 1000 }, b: { x: 1400, y: 1000 }, aZoom: 1, bZoom: 1 };

  it('says what the runs total now and what they would total, with the change in percent', () => {
    // One run: 1100 px at 0.25 ft/px = 275 ft; at 125 ft over the same 400 px it is 343.75 ft, +25 %.
    const one = impactWords(sheetWithRuns(1), SHEET, sameSpan, 125);
    expect(one).toEqual({ runCount: 1, beforeFt: 275, afterFt: 343.75, changePct: 25, text: `1 run on this sheet totals 275'-0" now. With this scale it totals 343'-9" (+25.0 %).` });

    // Three runs, and a scale 2.2 % smaller: 825 ft becomes 806.85 ft.
    const three = impactWords(sheetWithRuns(3), SHEET, sameSpan, 97.8);
    expect(three?.runCount).toBe(3);
    expect(three?.beforeFt).toBe(825);
    expect(three?.afterFt).toBeCloseTo(806.85, 9);
    expect(three?.changePct).toBeCloseTo(-2.2, 9);
    expect(three?.text).toBe(`3 runs on this sheet total 825'-0" now. With this scale they total 806'-10" (\u22122.2 %).`);
    expectFeetAndInchesOnly(three?.text ?? '');
  });

  it('shows only the total as it is now until the text reads as a distance', () => {
    expect(impactWords(sheetWithRuns(2), SHEET, sameSpan, null)).toEqual({ runCount: 2, beforeFt: 550, afterFt: null, changePct: null, text: `2 runs on this sheet total 550'-0" now.` });
  });

  it('says nothing for a sheet without runs, calibrated or not, or a sheet that is not there', () => {
    expect(impactWords(sheetWithRuns(0), SHEET, sameSpan, 125)).toBeNull();
    const calibratedNoRuns = createDocStore(sheetWithRuns(0));
    calibratedNoRuns.dispatch(setCalibration(SHEET, { ...sameSpan, distanceFt: 100, enteredText: '100', calibratedAt: WHEN }));
    expect(impactWords(calibratedNoRuns.getState(), SHEET, sameSpan, 125)).toBeNull();
    expect(impactWords(sheetWithRuns(1), 'Nowhere00001', sameSpan, 125)).toBeNull();
  });

  it('writes the change in plain words', () => {
    expect(changeText(0)).toBe('no change');
    expect(changeText(25)).toBe('+25.0 %');
    expect(changeText(-2.2)).toBe('\u22122.2 %');
    expect(changeText(0.04)).toBe('under 0.1 % longer');
    expect(changeText(-0.04)).toBe('under 0.1 % shorter');
    expect(changeText(300)).toBe('+300.0 %');
  });
});
