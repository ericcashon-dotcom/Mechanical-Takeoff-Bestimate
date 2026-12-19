/**
 * The Lengths panel's numbers (src/ui/workspace/lengthsWords.ts), the Calibrate dialog's
 * refusal of a distance that reads back as 0'-0", the history words, and the two new rules
 * of the shortcut gate (Ctrl+S everywhere; Space over the drawing beats a focused button).
 */
import { describe, expect, it } from 'vitest';
import { historyNotice, historyTooltip } from '../../../src/app/workspace';
import { createDocStore, createRun, deleteRuns, formatFeetInches, importSheets, newProjectDoc, projectTotalFt, runLengthFt, setCalibration, sheetTotalFt } from '../../../src/core/index';
import type { ProjectDoc } from '../../../src/core/index';
import { mayFireShortcut } from '../../../src/ui/common/shortcuts';
import { DISTANCE_READS_AS_ZERO, readDistance } from '../../../src/ui/workspace/calibrateWords';
import { EMPTY_PROJECT, EMPTY_SHEET, ROUNDING_NOTE, lengthsOf } from '../../../src/ui/workspace/lengthsWords';
import { measureText } from '../../../src/ui/workspace/StatusBar';

const NOW = '2026-12-19T00:00:00.000Z';
const SRC = 'SourceAAAAAA';
const A = 'SheetAAAAAAA';
const B = 'SheetBBBBBBB';
const C = 'SheetCCCCCCC';
const raster = { widthPx: 4000, heightPx: 3000, pxPerInch: null, pxPerPoint: null, orientationTag: null, orientationApplied: false, pdfPage: null } as const;

function run(id: string, sheetId: string, points: readonly [number, number][]) {
  return createRun({ id, sheetId, vertices: points.map(([x, y], i) => ({ id: `Vx${id.slice(3, 9)}${id.slice(-2)}${String(i).padStart(2, '0')}`, x, y })) });
}

/** A at 0.05 ft/px, B at 1/30 ft/px, C with no scale; runs whose rounded rows do not add up to the rounded total. */
function makeDoc(): ProjectDoc {
  const store = createDocStore(newProjectDoc({ name: 'Lengths' }, () => 'DocIdAAAAAAA', NOW));
  store.dispatch(
    importSheets({
      sources: [{ id: SRC, kind: 'image', file: `${SRC}.png`, originalName: 'a.png', byteLength: 1, sha256: 'ab'.repeat(32), pageCount: 3, importedAt: NOW }],
      sheets: [A, B, C].map((id, pageIndex) => ({ id, name: `P-10${String(pageIndex + 1)}`, source: { sourceId: SRC, pageIndex }, raster })),
    }),
  );
  store.dispatch(setCalibration(A, { a: { x: 0, y: 0 }, b: { x: 1000, y: 0 }, aZoom: 1, bZoom: 1, distanceFt: 50, enteredText: '50', calibratedAt: NOW }));
  store.dispatch(setCalibration(B, { a: { x: 0, y: 0 }, b: { x: 3000, y: 0 }, aZoom: 1, bZoom: 1, distanceFt: 100, enteredText: '100', calibratedAt: NOW }));
  // 10.4 in each (17.333 px at 0.05 ft/px = 0.8667 ft): each row reads 0'-10", the sum 31.2 in reads 2'-7".
  for (const [i, id] of ['RunAAAAAA001', 'RunAAAAAA002', 'RunAAAAAA003'].entries()) store.dispatch(run(id, A, [[0, i * 100], [10.4 / 12 / 0.05, i * 100]]));
  // On B: 300 px + 400 px = 700 px at 1/30 ft/px.
  store.dispatch(run('RunBBBBBB001', B, [[0, 0], [300, 0], [300, 400]]));
  return store.getState();
}

describe('the Lengths panel', () => {
  it('this sheet: one row per run in number order, lengths and total from the core, feet and inches only', () => {
    const doc = makeDoc();
    const view = lengthsOf(doc, 'sheet', A);
    expect(view.groups).toHaveLength(1);
    const rows = view.groups[0]?.rows ?? [];
    expect(rows.map((r) => r.number)).toEqual([1, 2, 3]);
    expect(rows.map((r) => r.text)).toEqual([`0'-10"`, `0'-10"`, `0'-10"`]);
    for (const r of rows) expect(r.lengthFt).toBe(runLengthFt(doc, r.runId));
    expect(view.totalFt).toBe(sheetTotalFt(doc, A).totalFt);
    // The total is the exact sum, rounded once: 31.2 in is 2'-7", not 3 x 10" = 2'-6".
    expect(view.totalText).toBe(`2'-7"`);
    expect(view.runCount).toBe(3);
    expect(view.empty).toBeNull();
    expect(ROUNDING_NOTE).toBe('Rows are rounded to the inch; the total is the exact sum.');
    const b = lengthsOf(doc, 'sheet', B);
    expect(b.groups[0]?.rows.map((r) => [r.text, r.segmentCount])).toEqual([[`23'-4"`, 2]]);
  });

  it('whole project: a group per sheet with runs, in sheet order, and the project total from the core', () => {
    const doc = makeDoc();
    const view = lengthsOf(doc, 'project', C);
    expect(view.groups.map((g) => g.sheetName)).toEqual(['P-101', 'P-102']);
    expect(view.groups.map((g) => g.totalFt)).toEqual([sheetTotalFt(doc, A).totalFt, sheetTotalFt(doc, B).totalFt]);
    expect(view.totalFt).toBe(projectTotalFt(doc).totalFt);
    expect(view.totalText).toBe(formatFeetInches(projectTotalFt(doc).totalFt));
    expect(view.runCount).toBe(4);
  });

  it('the empty text, for a sheet and for a project', () => {
    const doc = makeDoc();
    expect(lengthsOf(doc, 'sheet', C)).toMatchObject({ groups: [], runCount: 0, empty: EMPTY_SHEET, totalFt: 0 });
    expect(EMPTY_SHEET).toBe('Nothing drawn on this sheet yet.');
    const none = createDocStore(doc);
    none.dispatch(deleteRuns(doc.runOrder));
    expect(lengthsOf(none.getState(), 'project', A)).toMatchObject({ groups: [], runCount: 0, empty: EMPTY_PROJECT });
    expect(lengthsOf(none.getState(), 'sheet', null)).toMatchObject({ empty: EMPTY_SHEET });
  });

  it('a run number stays when an earlier run is deleted', () => {
    const doc = makeDoc();
    const store = createDocStore(doc);
    store.dispatch(deleteRuns(['RunAAAAAA002']));
    expect(lengthsOf(store.getState(), 'sheet', A).groups[0]?.rows.map((r) => r.number)).toEqual([1, 3]);
  });
});

describe('words', () => {
  it('the Calibrate dialog refuses a distance whose read-back is 0\'-0"', () => {
    expect(readDistance('0.001')).toEqual({ kind: 'refused', message: DISTANCE_READS_AS_ZERO });
    expect(readDistance('1/64"')).toEqual({ kind: 'refused', message: DISTANCE_READS_AS_ZERO });
    expect(DISTANCE_READS_AS_ZERO).toContain(`0'-0"`);
    // 1/32 inch rounds up to 1/16: it can be read back, so it is not refused here.
    expect(readDistance('1/32"')).toMatchObject({ kind: 'ok', echo: `= 0'-0 1/16"` });
    expect(readDistance('10.5')).toMatchObject({ kind: 'ok', feet: 10.5, echo: `= 10'-6"` });
  });

  it('history: one notice format and the tooltips', () => {
    expect(historyNotice('undo', 'Draw run', 'P-102')).toBe('Undid Draw run on P-102');
    expect(historyNotice('redo', 'Add sheets', null)).toBe('Redid Add sheets');
    expect(historyTooltip('undo', { label: 'Draw run', otherSheetName: null })).toBe('Undo Draw run');
    expect(historyTooltip('undo', { label: 'Draw run', otherSheetName: 'P-102' })).toBe('Undo Draw run (P-102)');
    expect(historyTooltip('redo', null)).toBe('Nothing to redo');
  });

  it('the measurement in the status bar is feet and inches', () => {
    expect(measureText({ kind: 'length', feet: 28 })).toBe(`Measured 28'-0"`);
    expect(measureText({ kind: 'length', feet: 10.5 })).toBe(`Measured 10'-6"`);
    expect(measureText({ kind: 'no-scale' })).toBe('No scale on this sheet: calibrate it to measure in feet');
  });
});

describe('the shortcut gate: Ctrl+S and Space', () => {
  const free = { target: { tagName: 'BODY' }, overlayOpen: false };
  it('a shortcut that works everywhere fires in a text box and under a dialog, but not while composing', () => {
    expect(mayFireShortcut({ ...free, target: { tagName: 'INPUT', type: 'text' }, everywhere: true })).toBe(true);
    expect(mayFireShortcut({ ...free, overlayOpen: true, everywhere: true })).toBe(true);
    expect(mayFireShortcut({ ...free, composing: true, everywhere: true })).toBe(false);
  });
  it('Space claimed over the drawing beats a focused button, never a text box or a dialog', () => {
    const button = { ...free, target: { tagName: 'BUTTON' }, key: ' ' };
    expect(mayFireShortcut(button)).toBe(false);
    expect(mayFireShortcut({ ...button, controlKeyClaimed: true })).toBe(true);
    expect(mayFireShortcut({ ...button, target: { tagName: 'INPUT', type: 'text' }, controlKeyClaimed: true })).toBe(false);
    expect(mayFireShortcut({ ...button, overlayOpen: true, controlKeyClaimed: true })).toBe(false);
  });
});
