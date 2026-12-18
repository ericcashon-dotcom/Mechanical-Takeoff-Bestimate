// Black-box test of the whole measuring chain of src/core, through its public
// API only (src/core/index.ts), written from the contract (docs/core-notes.md):
// a typed length -> a calibration -> drawn runs -> lengths and totals -> what
// is shown -> the project file and back.
//
// The other specs test each module on its own. This one follows one small
// take-off from start to finish, the way the bare slice will drive the core,
// and checks every number against ground truth worked out by hand from the
// drawing scale, never against another call of the function under test.
//
// The drawing: a 48 x 36 in PDF page rendered at 300 px per inch (14400 x
// 10800 px), drawn at 1/8" = 1'-0". One paper inch is 8 ft, so 300 px are 8 ft
// and one foot is 37.5 px. A dimension line that reads 40'-0" is 5 paper
// inches long: 1500 px.
//
// Owner decision OD1 (final wording): lengths are typed in feet and inches
// (10-6, 10' 6", 10 6); a typed decimal is decimal feet (10.5 is 10'-6") and
// is never read as feet.inches; whatever is shown is in feet and inches.
// OD2: a scale is named the imperial way.

import { describe, expect, it } from 'vitest';
import {
  calibrationImpact,
  calibrationPrecision,
  createDocStore,
  createRun,
  appendVertex,
  deleteRuns,
  describePaperScale,
  distanceFt,
  formatFeetInches,
  importSheets,
  newProjectDoc,
  parseFeetInches,
  parseProjectFile,
  projectFolderName,
  projectTotalFt,
  removeLastVertex,
  rotateSheet,
  runLengthFt,
  segmentLengthsFt,
  serializeProjectFile,
  setCalibration,
  sheetFeetPerPixel,
  sheetTotalFt,
  validateProjectDoc,
} from '../../../src/core/index';
import type { DocStore, ProjectDoc, ProjectFile, Sheet } from '../../../src/core/index';
import {
  SHA_A,
  SHA_B,
  T_CALIBRATED,
  T_CREATED,
  T_IMPORTED,
  T_SAVED,
  expectClose,
  expectCoreError,
  expectSameData,
  imageRaster,
  mkId,
  pdfRaster,
} from './helpers';

const APPROX = '\u2248';

const DOC = mkId('Job', 1);
const SRC_PDF = mkId('SrcP', 1);
const SRC_PNG = mkId('SrcI', 1);
const PLAN = mkId('Plan', 1); // the PDF page, 1/8" = 1'-0"
const SCAN = mkId('Scan', 1); // an image whose header gives no resolution
const RUN = (n: number): string => mkId('Pipe', n);
const V = (n: number): string => mkId('Node', n);

/** The feet a typed text stands for; the test fails at once if the core refuses it. */
function typed(text: string): number {
  const result = parseFeetInches(text);
  if (!result.ok) throw new Error(`"${text}" was refused: ${result.code}`);
  return result.feet;
}

function sheetOf(doc: ProjectDoc, id: string): Sheet {
  const sheet = doc.sheets[id];
  if (sheet === undefined) throw new Error(`no sheet ${id}`);
  return sheet;
}

/** A new project with the plan and the scan imported, on a store that checks every result (C87). */
function openProject(): DocStore {
  const doc = newProjectDoc({ name: 'Boiler Room Rev.', jobNumber: 'S-100' }, () => DOC, T_CREATED);
  const store = createDocStore(doc, { validate: validateProjectDoc });
  store.dispatch(
    importSheets({
      sources: [
        { id: SRC_PDF, kind: 'pdf', file: `${SRC_PDF}.pdf`, originalName: 'M-101.pdf', byteLength: 250000, sha256: SHA_A, pageCount: 1, importedAt: T_IMPORTED },
        { id: SRC_PNG, kind: 'image', file: `${SRC_PNG}.png`, originalName: 'scan.png', byteLength: 90000, sha256: SHA_B, pageCount: 1, importedAt: T_IMPORTED },
      ],
      sheets: [
        { id: PLAN, name: 'M-101', source: { sourceId: SRC_PDF, pageIndex: 0 }, raster: pdfRaster(14400, 10800) },
        { id: SCAN, name: 'Scan', source: { sourceId: SRC_PNG, pageIndex: 0 }, raster: imageRaster(4000, 3000, null, null) },
      ],
    }),
  );
  return store;
}

/** Calibrates the plan on its 40'-0" dimension line: 1500 px, clicked at 100 % zoom at both ends. */
function calibratePlan(store: DocStore, text = `40'`): void {
  store.dispatch(
    setCalibration(PLAN, {
      a: { x: 1000, y: 2000 },
      b: { x: 2500, y: 2000 },
      aZoom: 1,
      bZoom: 1,
      distanceFt: typed(text),
      enteredText: text,
      calibratedAt: T_CALIBRATED,
    }),
  );
}

/** Draws the three runs of the plan. In feet at 37.5 px per foot: 24 + 32, 40 (a 3-4-5 diagonal), and 10.5. */
function drawPlan(store: DocStore): void {
  store.dispatch(createRun({ id: RUN(1), sheetId: PLAN, vertices: [{ id: V(1), x: 300, y: 300 }, { id: V(2), x: 1200, y: 300 }] }));
  store.dispatch(appendVertex(RUN(1), { id: V(3), x: 1200, y: 1500 }));
  store.dispatch(createRun({ id: RUN(2), sheetId: PLAN, vertices: [{ id: V(4), x: 0, y: 0 }, { id: V(5), x: 900, y: 1200 }] }));
  store.dispatch(createRun({ id: RUN(3), sheetId: PLAN, vertices: [{ id: V(6), x: 3000, y: 3000 }, { id: V(7), x: 3000, y: 3393.75 }] }));
}

describe('a take-off from the typed scale to the shown total', () => {
  it('names the project folder, and starts with nothing to measure', () => {
    const store = openProject();
    const doc = store.getState();
    expect(projectFolderName(doc.info.name, [])).toBe('Boiler Room Rev');
    expect(doc.sheetOrder).toEqual([PLAN, SCAN]);
    expect(sheetFeetPerPixel(sheetOf(doc, PLAN))).toBeNull();
    expect(projectTotalFt(doc)).toStrictEqual({ runCount: 0, totalFt: 0, uncalibratedSheetsWithRuns: [] });
    // the guardrail: nothing can be drawn before the scale is set
    expectCoreError(
      () => store.dispatch(createRun({ id: RUN(1), sheetId: PLAN, vertices: [{ id: V(1), x: 0, y: 0 }, { id: V(2), x: 10, y: 0 }] })),
      'SHEET_NOT_CALIBRATED',
    );
    expectCoreError(() => distanceFt(sheetOf(doc, PLAN), { x: 0, y: 0 }, { x: 10, y: 0 }), 'SHEET_NOT_CALIBRATED');
  });

  it('turns the typed dimension into the scale of the drawing: 40 ft over 1500 px is 1/8" = 1\'-0"', () => {
    const store = openProject();
    calibratePlan(store);
    const sheet = sheetOf(store.getState(), PLAN);
    // 40 ft / 1500 px: one foot is 37.5 px
    expect(sheetFeetPerPixel(sheet)).toBe(40 / 1500);
    expectClose(1 / (sheetFeetPerPixel(sheet) ?? NaN), 37.5);
    const scale = describePaperScale(sheetFeetPerPixel(sheet) ?? NaN, sheet.raster.pxPerInch ?? NaN);
    expect(scale.text).toBe(`${APPROX} 1/8" = 1'-0"`);
    expect(scale.isStandard).toBe(true);
    expectClose(scale.inchesPerFoot, 0.125);
    expect(Math.abs(scale.deviationPct)).toBeLessThan(1e-9);
    // two clicks of 1 CSS px each at 100 % over 1500 px: 2 / 1500 = 0.1333 %, under the 0.25 % line, and not short
    if (sheet.calibration === null) throw new Error('not calibrated');
    const precision = calibrationPrecision(sheet.calibration);
    expectClose(precision.estimatedErrorPct, 200 / 1500);
    expect(precision.warning).toBeNull();
  });

  it('measures the drawn runs in feet: 24 + 32, 40 and 10.5, shown as feet and inches', () => {
    const store = openProject();
    calibratePlan(store);
    drawPlan(store);
    const doc = store.getState();

    // 900 px and 1200 px at 37.5 px per foot
    const first = segmentLengthsFt(doc, RUN(1));
    expect(first).toHaveLength(2);
    expectClose(first[0] ?? NaN, 24);
    expectClose(first[1] ?? NaN, 32);
    expectClose(runLengthFt(doc, RUN(1)), 56);
    // the 3-4-5 diagonal: 900 across, 1200 down is 1500 px, the length of the dimension line itself
    expectClose(runLengthFt(doc, RUN(2)), 40);
    // 393.75 px is ten and a half feet
    expectClose(runLengthFt(doc, RUN(3)), 10.5);

    const total = sheetTotalFt(doc, PLAN);
    expect(total.runCount).toBe(3);
    expect(total.segmentCount).toBe(4);
    expectClose(total.totalFt ?? NaN, 106.5);
    const project = projectTotalFt(doc);
    expect(project.runCount).toBe(3);
    expectClose(project.totalFt, 106.5);
    expect(project.uncalibratedSheetsWithRuns).toEqual([]);

    // what the user sees (OD1 b): feet and inches, no decimal point and no "ft"
    const shown = [runLengthFt(doc, RUN(1)), runLengthFt(doc, RUN(2)), runLengthFt(doc, RUN(3)), total.totalFt ?? NaN].map((feet) =>
      formatFeetInches(feet, { precision: 1 / 16 }),
    );
    expect(shown).toEqual([`56'-0"`, `40'-0"`, `10'-6"`, `106'-6"`]);
    for (const text of shown) expect(text).not.toMatch(/\.|ft/i);

    // the Measure tool and the labels go through distanceFt, which is the segment length bit for bit (C90)
    const sheet = sheetOf(doc, PLAN);
    expect(distanceFt(sheet, { x: 300, y: 300 }, { x: 1200, y: 300 })).toBe(first[0]);
    expect(distanceFt(sheet, { x: 1200, y: 300 }, { x: 1200, y: 1500 })).toBe(first[1]);
    // measuring the dimension line gives back the typed 40 ft
    expectClose(distanceFt(sheet, { x: 1000, y: 2000 }, { x: 2500, y: 2000 }), 40);

    // the runs carry the numbers the user sees, in the order drawn (C85)
    expect([RUN(1), RUN(2), RUN(3)].map((id) => doc.runs[id]?.number)).toEqual([1, 2, 3]);
    expect(sheet.nextRunNumber).toBe(4);
  });

  it('gives the same lengths however the same distance is typed: 10-6, 10\' 6", 10 6, 10.5 and 126"', () => {
    // The scan: 1050 px between two points known to be ten and a half feet apart, so 100 px per foot.
    // Two runs: 1200 px straight down (12 ft) and a 300-400-500 diagonal (5 ft). 17 ft in all.
    const totals: number[] = [];
    for (const text of [`10-6`, `10' 6"`, `10 6`, `10'-6"`, `10.5`, `10.50'`, `126"`]) {
      const store = openProject();
      store.dispatch(
        setCalibration(SCAN, { a: { x: 0, y: 0 }, b: { x: 1050, y: 0 }, aZoom: 2, bZoom: 2, distanceFt: typed(text), enteredText: text, calibratedAt: T_CALIBRATED }),
      );
      store.dispatch(createRun({ id: RUN(1), sheetId: SCAN, vertices: [{ id: V(1), x: 100, y: 100 }, { id: V(2), x: 100, y: 1300 }] }));
      store.dispatch(createRun({ id: RUN(2), sheetId: SCAN, vertices: [{ id: V(3), x: 0, y: 0 }, { id: V(4), x: 300, y: 400 }] }));
      const doc = store.getState();
      expect(sheetOf(doc, SCAN).calibration?.distanceFt, text).toBe(10.5);
      expect(sheetOf(doc, SCAN).calibration?.enteredText, text).toBe(text); // kept as typed, never interpreted again
      expectClose(runLengthFt(doc, RUN(1)), 12);
      expectClose(runLengthFt(doc, RUN(2)), 5);
      const total = sheetTotalFt(doc, SCAN).totalFt ?? NaN;
      expectClose(total, 17);
      expect(formatFeetInches(total), text).toBe(`17'-0"`);
      totals.push(total);
    }
    // not merely close: the same number to the last bit, whichever way it was typed
    expect(new Set(totals).size).toBe(1);
  });

  it('reads a typed 10.11 as 10.11 ft, never as 10 ft 11 in, and says what that does to the lengths', () => {
    const store = openProject();
    const calibration = (text: string) => ({ a: { x: 0, y: 0 }, b: { x: 1050, y: 0 }, aZoom: 2, bZoom: 2, distanceFt: typed(text), enteredText: text, calibratedAt: T_CALIBRATED });
    store.dispatch(setCalibration(SCAN, calibration('10-6')));
    store.dispatch(createRun({ id: RUN(1), sheetId: SCAN, vertices: [{ id: V(1), x: 100, y: 100 }, { id: V(2), x: 100, y: 1300 }] }));
    store.dispatch(createRun({ id: RUN(2), sheetId: SCAN, vertices: [{ id: V(3), x: 0, y: 0 }, { id: V(4), x: 300, y: 400 }] }));

    // The confirmation shown before the scale changes: 1700 px at 10.11 ft per 1050 px.
    const next = calibration('10.11');
    expect(next.distanceFt).toBe(10.11);
    const impact = calibrationImpact(store.getState(), SCAN, next);
    expect(impact.runCount).toBe(2);
    expectClose(impact.beforeFt ?? NaN, 17);
    expectClose(impact.afterFt, (1700 * 10.11) / 1050); // 16.3686 ft
    expectClose(impact.changePct ?? NaN, ((10.11 - 10.5) / 10.5) * 100, 1e-9); // -3.714 %: every length a little shorter

    store.dispatch(setCalibration(SCAN, next));
    const total = sheetTotalFt(store.getState(), SCAN).totalFt ?? NaN;
    expect(total).toBe(impact.afterFt); // what was announced is what is measured, bit for bit (C70)
    // 16.3686 ft is 196.42 in: 16 ft 4 7/16 in to the nearest sixteenth
    expect(formatFeetInches(total, { precision: 1 / 16 })).toBe(`16'-4 7/16"`);
    // Under the withdrawn feet.inches reading the scale would be 10 ft 11 in per 1050 px and the total
    // 1700 * (10 + 11/12) / 1050 = 17.67 ft, 1.3 ft more. It is not.
    const withdrawn = (1700 * (10 + 11 / 12)) / 1050;
    expect(Math.abs(total - withdrawn)).toBeGreaterThan(1.3);
    expect(total).toBeLessThan(17);
  });

  it('names a scale that is not a standard one in feet and inches: 37\'-4" over 4 paper inches is 1" = 9\'-4"', () => {
    // 1200 px at 300 px per inch is 4 in of paper; 37 ft 4 in over 4 in is 9 ft 4 in per paper inch (OD2's example).
    const store = openProject();
    store.dispatch(
      setCalibration(PLAN, { a: { x: 600, y: 600 }, b: { x: 1800, y: 600 }, aZoom: 1, bZoom: 1, distanceFt: typed('37-4'), enteredText: '37-4', calibratedAt: T_CALIBRATED }),
    );
    const sheet = sheetOf(store.getState(), PLAN);
    const scale = describePaperScale(sheetFeetPerPixel(sheet) ?? NaN, sheet.raster.pxPerInch ?? NaN);
    expect(scale.isStandard).toBe(false);
    expect(scale.text).toBe(`${APPROX} 1" = 9'-4" (not a standard scale)`);
    expect(scale.nearest.label).toBe(`1" = 10'`); // 12 / 112 = 0.1071 inches per foot, 7.1 % over 0.1
    expectClose(scale.deviationPct, ((12 / 112 - 0.1) / 0.1) * 100, 1e-9);
    expect(scale.text).not.toMatch(/\.|ft/i);
    // typed as a decimal, the same distance gives the same name: 37.3333 ft is 37'-4" to the nearest sixteenth
    expect(formatFeetInches(typed('37.3333'), { precision: 1 / 16 })).toBe(`37'-4"`);
  });

  it('keeps every length through rotating the sheet, undo and redo, and saving and reopening the project', () => {
    const store = openProject();
    calibratePlan(store);
    drawPlan(store);
    const drawn = store.getState();
    const lengths = (doc: ProjectDoc): number[] => [...doc.runOrder.flatMap((id) => segmentLengthsFt(doc, id)), sheetTotalFt(doc, PLAN).totalFt ?? NaN, projectTotalFt(doc).totalFt];
    const before = lengths(drawn);
    expect(before).toHaveLength(6);

    // turning the sheet on screen moves no vertex and changes no length
    store.dispatch(rotateSheet(PLAN, 1));
    expect(sheetOf(store.getState(), PLAN).rotation).toBe(90);
    expect(lengths(store.getState())).toEqual(before);
    expect(store.getState().runs).toBe(drawn.runs);

    // stepping the last segment back and deleting a run shorten the total by exactly those lengths
    store.dispatch(removeLastVertex(RUN(1))); // run 1 loses its 32 ft
    expectClose(sheetTotalFt(store.getState(), PLAN).totalFt ?? NaN, 74.5);
    store.dispatch(deleteRuns([RUN(2)])); // 40 ft
    expectClose(sheetTotalFt(store.getState(), PLAN).totalFt ?? NaN, 34.5);
    expect(sheetOf(store.getState(), PLAN).nextRunNumber).toBe(4); // numbers are never given out twice
    expect(store.undo()).toBe(true);
    expect(store.undo()).toBe(true);
    expect(lengths(store.getState())).toEqual(before);

    // all the way back to the empty project, and forward again
    let steps = 2;
    while (store.undo()) steps += 1;
    expect(projectTotalFt(store.getState())).toStrictEqual({ runCount: 0, totalFt: 0, uncalibratedSheetsWithRuns: [] });
    expect(store.getState().sheetOrder).toEqual([]);
    while (store.redo()) steps -= 1;
    expect(steps).toBe(0);
    expect(store.getState().runOrder).toEqual([RUN(1), RUN(3)]);
    store.undo();
    store.undo();
    const final = store.getState();
    expect(lengths(final)).toEqual(before);

    // save and reopen: the same document, and so the same lengths to the last bit
    const file: ProjectFile = { format: 'pipe-takeoff-project', schemaVersion: 1, appVersion: '0.1.0', savedAt: T_SAVED, doc: final, view: { currentSheetId: PLAN, sheets: {} } };
    const text = serializeProjectFile(file);
    const reopened = parseProjectFile(text);
    if (!reopened.ok) throw new Error(`the file was refused: ${reopened.code} ${reopened.message}`);
    expectSameData(reopened.file.doc, JSON.parse(JSON.stringify(final)));
    expect(lengths(reopened.file.doc)).toEqual(before);
    expect(serializeProjectFile(reopened.file)).toBe(text);

    // Geometry is the source of truth: the file holds the vertices and the typed scale, and no length, total or
    // count that can be derived from them. The only "feet" in it is the distance the user typed.
    const names = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
          if (!/^[0-9A-Za-z]{12}$/.test(key)) names.add(key);
          walk(item);
        }
      }
    };
    walk(JSON.parse(text));
    const derived = [...names].filter((name) => /length|total|count|feet|ft/i.test(name));
    // a file's size in bytes, the typed distance and a PDF's page count: none of them is derived from the drawing
    expect(derived.sort()).toEqual(['byteLength', 'distanceFt', 'pageCount']);
    const run = (JSON.parse(text) as { doc: { runs: Record<string, object> } }).doc.runs[RUN(1)];
    expect(Object.keys(run ?? {})).toEqual(['id', 'sheetId', 'number', 'vertices', 'props']);
    expect(text).not.toContain('106.5');
  });
});
