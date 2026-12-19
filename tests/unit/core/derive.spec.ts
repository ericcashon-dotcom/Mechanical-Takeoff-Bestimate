// Black-box tests of src/core/derive.ts, written from the contract only
// (docs/core-notes.md "derive.ts", clarifications C68 to C71 and C90, and the
// TSDoc of the six functions).
//
// The contract fixes the order of every sum "so that an implementation and a
// test agree to the last bit". The reference below is that order written out
// a second time, independently; where a test compares against it, it compares
// with `toBe`, not with a tolerance. Where an expectation is worked out some
// other way (by hand, in whole feet), the numbers are chosen so that every
// step is exact in binary, or the comparison uses the suite's 1e-12.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  calibrationImpact,
  createDocStore,
  createIdGenerator,
  createRun,
  distanceFt,
  formatDecimalFeet,
  formatFeetInches,
  importSheets,
  newProjectDoc,
  polylineLength,
  projectTotalFt,
  runLengthFt,
  runLengthPx,
  segmentLengthsFt,
  setCalibration,
  sheetTotalFt,
  validateProjectDoc,
} from '../../../src/core/index';
import type { Calibration, DocStore, Id, ProjectDoc, Run, Sheet } from '../../../src/core/index';
import { docArb } from './docModel';
import type { MutableCalibration, MutableDoc } from './helpers';
import {
  ID,
  T_CALIBRATED,
  baseDoc,
  clone,
  deepFreeze,
  emptyDoc,
  expectClose,
  expectCoreError,
  expectNoNegativeZero,
  mkId,
  pdfRaster,
} from './helpers';

const RUNS = { seed: 20261218, numRuns: 300 };

type Pt = readonly [number, number];

function must<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`fixture bug: no ${what}`);
  return value;
}

/** A calibration of `distanceFt` between two points; the zooms and the rest are valid filler. */
function cal(ax: number, ay: number, bx: number, by: number, feet: number, aZoom = 1, bZoom = 1): MutableCalibration {
  return { a: { x: ax, y: ay }, b: { x: bx, y: by }, aZoom, bZoom, distanceFt: feet, enteredText: 'typed', calibratedAt: T_CALIBRATED };
}

/** A run from a list of points, with made-up vertex ids. */
function run(id: string, sheetId: string, points: readonly Pt[], number = 1): MutableDoc['runs'][string] {
  return {
    id,
    sheetId,
    number,
    vertices: points.map(([x, y], i) => ({ id: mkId(`${id.slice(0, 5)}v`, i + 1), x, y })),
    props: null,
  };
}

/** The document with one more run, appended to `runOrder`. */
function withRun(doc: MutableDoc, id: string, sheetId: string, points: readonly Pt[]): MutableDoc {
  doc.runs[id] = run(id, sheetId, points, 99);
  doc.runOrder.push(id);
  return doc;
}

/**
 * A document made for the derive functions: sheets with the given
 * calibrations in `sheetOrder` order, and runs in `runOrder` order.
 */
function docOf(
  sheets: readonly (readonly [string, MutableCalibration | null])[],
  runs: readonly (readonly [string, string, readonly Pt[]])[],
): MutableDoc {
  const doc = emptyDoc();
  const base = baseDoc();
  doc.sources[ID.srcA] = must(base.sources[ID.srcA], 'source');
  sheets.forEach(([id, calibration], i) => {
    doc.sheets[id] = {
      id,
      name: `Sheet ${i + 1}`,
      source: { sourceId: ID.srcA, pageIndex: i % 3 },
      raster: pdfRaster(),
      rotation: 0,
      calibration,
      nextRunNumber: 1000,
    };
    doc.sheetOrder.push(id);
  });
  for (const [id, sheetId, points] of runs) withRun(doc, id, sheetId, points);
  return doc;
}

// --- the reference: the contract's sums, written out independently ----------

const refFpp = (c: Calibration): number => c.distanceFt / Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);

function refSegmentsPx(r: Run): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < r.vertices.length; i += 1) {
    const p = must(r.vertices[i], 'vertex');
    const q = must(r.vertices[i + 1], 'vertex');
    out.push(Math.hypot(q.x - p.x, q.y - p.y));
  }
  return out;
}

function refRunPx(r: Run): number {
  let sum = 0;
  for (const px of refSegmentsPx(r)) sum += px;
  return sum;
}

/** Each segment converted to feet, then the feet summed in vertex order from 0 (C68). */
function refRunFt(r: Run, fpp: number): number {
  let sum = 0;
  for (const px of refSegmentsPx(r)) sum += px * fpp;
  return sum;
}

function refSheet(doc: ProjectDoc, sheetId: string, fppOverride?: number) {
  const sheet = must(doc.sheets[sheetId], 'sheet');
  const fpp = fppOverride ?? (sheet.calibration === null ? null : refFpp(sheet.calibration));
  let runCount = 0;
  let segmentCount = 0;
  let totalFt = 0;
  for (const runId of doc.runOrder) {
    const r = must(doc.runs[runId], 'run');
    if (r.sheetId !== sheetId) continue;
    runCount += 1;
    segmentCount += r.vertices.length - 1;
    if (fpp !== null) totalFt += refRunFt(r, fpp);
  }
  return { runCount, segmentCount, totalFt: runCount > 0 && fpp === null ? null : totalFt };
}

function refProject(doc: ProjectDoc) {
  let totalFt = 0;
  const uncalibratedSheetsWithRuns: string[] = [];
  for (const sheetId of doc.sheetOrder) {
    const t = refSheet(doc, sheetId).totalFt;
    if (t === null) uncalibratedSheetsWithRuns.push(sheetId);
    else totalFt += t;
  }
  return { runCount: doc.runOrder.length, totalFt, uncalibratedSheetsWithRuns };
}

// --- fixtures for the order of summation -----------------------------------

// 33.25 ft over (0,0)-(640,480), which is 800 px: 0.0415625 ft per pixel, not a binary fraction.
const ODD_CAL = (): MutableCalibration => cal(0, 0, 640, 480, 33.25);
const ODD_FPP = 33.25 / 800;
const SH_A = mkId('ShtA', 1);
const SH_B = mkId('ShtB', 1);
const SH_C = mkId('ShtC', 1);
const RN_A = mkId('RunA', 1);
const RN_B = mkId('RunB', 1);
const RN_C = mkId('RunC', 1);
const RN_D = mkId('RunD', 1);
// Segment lengths in px: A 7, 11, 13, 19; B 5, 13, 47; C 1, 1; D 1000, 1, 1.
const PTS_A: readonly Pt[] = [[0, 0], [7, 0], [7, 11], [20, 11], [20, 30]];
const PTS_B: readonly Pt[] = [[100, 100], [103, 104], [103, 117], [150, 117]];
const PTS_C: readonly Pt[] = [[5, 5], [5, 6], [6, 6]];
const PTS_D: readonly Pt[] = [[0, 0], [1000, 0], [1000, 1], [1001, 1]];

// ---------------------------------------------------------------------------
// runLengthPx
// ---------------------------------------------------------------------------

describe('runLengthPx', () => {
  it('matches the documented example: 500 px + 600 px', () => {
    expect(runLengthPx(run(ID.run1, ID.sht1, [[0, 0], [300, 400], [300, 1000]]))).toBe(1100);
  });

  it('measures the fixture runs', () => {
    const doc = baseDoc();
    expect(runLengthPx(must(doc.runs[ID.run1], 'run'))).toBe(1100);
    expect(runLengthPx(must(doc.runs[ID.run2], 'run'))).toBe(50);
    expect(runLengthPx(must(doc.runs[ID.run3], 'run'))).toBe(280);
  });

  it('needs no calibration and no document: only the vertices are read', () => {
    expect(runLengthPx({ vertices: [{ x: 0, y: 0 }, { x: 3, y: 4 }] } as never)).toBe(5);
    expect(runLengthPx(run(ID.run1, 'NoSuchSheet1', [[2.5, 7], [10.25, 7]]))).toBe(7.75);
  });

  it('gives 0 for fewer than two vertices', () => {
    expect(runLengthPx(run(ID.run1, ID.sht1, []))).toBe(0);
    expect(runLengthPx(run(ID.run1, ID.sht1, [[123.5, -7]]))).toBe(0);
  });

  it('counts a path that doubles back or repeats a point by its full length', () => {
    expect(runLengthPx(run(ID.run1, ID.sht1, [[0, 0], [100, 0], [0, 0]]))).toBe(200);
    expect(runLengthPx(run(ID.run1, ID.sht1, [[5, 5], [5, 5], [5, 5]]))).toBe(0);
    expect(runLengthPx(run(ID.run1, ID.sht1, [[-300, -400], [0, 0], [300, 400]]))).toBe(1000);
  });

  it('adds the segments in vertex order starting from 0', () => {
    // 0.1 + 0.2 + 0.3 is 0.6000000000000001 from the left and 0.6 from the right.
    const forward = run(ID.run1, ID.sht1, [[0, 0], [0.1, 0], [0.1, 0.2], [0.1, 0.5]]);
    const px = refSegmentsPx(forward);
    let fromLeft = 0;
    for (const p of px) fromLeft += p;
    let fromRight = 0;
    for (const p of [...px].reverse()) fromRight += p;
    expect(fromLeft).not.toBe(fromRight); // the case can tell the two orders apart
    expect(runLengthPx(forward)).toBe(fromLeft);
  });

  it('refuses a coordinate that is not finite, and a length that overflows: NON_FINITE', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      expectCoreError(() => runLengthPx(run(ID.run1, ID.sht1, [[0, 0], [bad, 0]])), 'NON_FINITE');
      expectCoreError(() => runLengthPx(run(ID.run1, ID.sht1, [[0, bad], [1, 0], [2, 0]])), 'NON_FINITE');
      expectCoreError(() => runLengthPx(run(ID.run1, ID.sht1, [[0, 0], [1, 0], [2, bad]])), 'NON_FINITE');
      // "fewer than two points give 0 (their coordinates are still checked)"
      expectCoreError(() => runLengthPx(run(ID.run1, ID.sht1, [[bad, 0]])), 'NON_FINITE');
    }
    // one segment longer than the largest double
    expectCoreError(() => runLengthPx(run(ID.run1, ID.sht1, [[-1e308, 0], [1e308, 0]])), 'NON_FINITE');
    // two segments that are each finite, with a sum that is not
    expect(1.5e308 + 1.5e308).toBe(Infinity);
    expectCoreError(() => runLengthPx(run(ID.run1, ID.sht1, [[0, 0], [1.5e308, 0], [0, 0]])), 'NON_FINITE');
  });

  it('never returns -0 and does not modify the run', () => {
    const r = deepFreeze(run(ID.run1, ID.sht1, [[-0, -0], [-0, -0]]));
    expect(Object.is(runLengthPx(r), 0)).toBe(true);
    const frozen = deepFreeze(run(ID.run1, ID.sht1, [[0, 0], [300, 400], [300, 1000]]));
    expect(runLengthPx(frozen)).toBe(1100);
  });
});

// ---------------------------------------------------------------------------
// distanceFt (C90)
// ---------------------------------------------------------------------------

describe('distanceFt', () => {
  const sheet1 = (): Sheet => must(baseDoc().sheets[ID.sht1], 'sheet') as Sheet; // 0.2 ft per pixel
  const sheet3 = (): Sheet => must(baseDoc().sheets[ID.sht3], 'sheet') as Sheet; // not calibrated

  it('matches the documented examples', () => {
    expect(distanceFt(sheet1(), { x: 0, y: 0 }, { x: 300, y: 400 })).toBe(100);
    expect(distanceFt(sheet1(), { x: 5, y: 5 }, { x: 5, y: 5 })).toBe(0);
    expectCoreError(() => distanceFt(sheet3(), { x: 0, y: 0 }, { x: 300, y: 400 }), 'SHEET_NOT_CALIBRATED');
    expectCoreError(() => distanceFt(sheet1(), { x: NaN, y: 0 }, { x: 300, y: 400 }), 'NON_FINITE');
  });

  it('is the pixel distance times the feet per pixel of the sheet, evaluated in that form', () => {
    const sheet = { ...sheet1(), calibration: ODD_CAL() } as Sheet;
    const cases: readonly (readonly [Pt, Pt])[] = [
      [[0, 0], [1000, 0]],
      [[0, 0], [0, 1]],
      [[3, 4], [0, 0]],
      [[100, 100], [103, 104]],
      [[12.5, 0.75], [9000.125, 4321.0625]],
      [[-50, -50], [20000, 30000]], // points may lie outside the sheet
      [[0.1, 0.2], [0.3, 0.7]],
    ];
    for (const [[ax, ay], [bx, by]] of cases) {
      const expected = Math.hypot(bx - ax, by - ay) * ODD_FPP;
      expect(distanceFt(sheet, { x: ax, y: ay }, { x: bx, y: by })).toBe(expected);
    }
    // by hand: 1000 px at 0.0415625 ft per pixel is 41.5625 ft
    expect(distanceFt(sheet, { x: 0, y: 0 }, { x: 1000, y: 0 })).toBe(41.5625);
  });

  it('is symmetric, and 0 exactly when the points coincide', () => {
    const sheet = sheet1();
    expect(distanceFt(sheet, { x: 300, y: 400 }, { x: 0, y: 0 })).toBe(100);
    expect(distanceFt(sheet, { x: 0, y: 0 }, { x: -300, y: -400 })).toBe(100);
    const zero = distanceFt(sheet, { x: -0, y: -0 }, { x: -0, y: -0 });
    expect(Object.is(zero, 0)).toBe(true);
    expect(distanceFt(sheet, { x: 1e6, y: -1e6 }, { x: 1e6, y: -1e6 })).toBe(0);
  });

  it('reads only the calibration of the sheet, and of that only a, b and distanceFt', () => {
    const bare = { calibration: { a: { x: 100, y: 100 }, b: { x: 400, y: 500 }, distanceFt: 100 } };
    expect(distanceFt(bare as never, { x: 0, y: 0 }, { x: 300, y: 400 })).toBe(100);
    // the zooms never feed a length (C83), and neither does the rotation of the sheet
    for (const zoom of [0.125, 1, 16, 1e9]) {
      const sheet = { ...sheet1(), rotation: 270, calibration: cal(100, 100, 400, 500, 100, zoom, 1 / zoom) } as Sheet;
      expect(distanceFt(sheet, { x: 0, y: 0 }, { x: 300, y: 400 })).toBe(100);
    }
    // extra properties on the points (a vertex has an id) do not matter
    expect(distanceFt(sheet1(), { id: ID.v11, x: 0, y: 0 } as never, { id: ID.v12, x: 300, y: 400 } as never)).toBe(100);
  });

  it('refuses an uncalibrated sheet: SHEET_NOT_CALIBRATED, also for coincident points', () => {
    expectCoreError(() => distanceFt(sheet3(), { x: 0, y: 0 }, { x: 1, y: 1 }), 'SHEET_NOT_CALIBRATED');
    expectCoreError(() => distanceFt(sheet3(), { x: 5, y: 5 }, { x: 5, y: 5 }), 'SHEET_NOT_CALIBRATED');
    expectCoreError(() => distanceFt({ calibration: null } as never, { x: 0, y: 0 }, { x: 1, y: 1 }), 'SHEET_NOT_CALIBRATED');
  });

  it('refuses a point that is not finite: NON_FINITE', () => {
    const good = { x: 10, y: 10 };
    for (const bad of [NaN, Infinity, -Infinity]) {
      expectCoreError(() => distanceFt(sheet1(), { x: bad, y: 0 }, good), 'NON_FINITE');
      expectCoreError(() => distanceFt(sheet1(), { x: 0, y: bad }, good), 'NON_FINITE');
      expectCoreError(() => distanceFt(sheet1(), good, { x: bad, y: 0 }), 'NON_FINITE');
      expectCoreError(() => distanceFt(sheet1(), good, { x: 0, y: bad }), 'NON_FINITE');
      expectCoreError(() => distanceFt(sheet1(), { x: bad, y: bad }, { x: bad, y: bad }), 'NON_FINITE');
    }
  });

  it('refuses a result that overflows: NON_FINITE', () => {
    // the pixel distance itself
    expectCoreError(() => distanceFt(sheet1(), { x: -1e308, y: 0 }, { x: 1e308, y: 0 }), 'NON_FINITE');
    // a finite distance times a large scale: 100,000 ft over 1 px, and 1e304 px
    const steep = { ...sheet1(), calibration: cal(0, 0, 1, 0, 100000) } as Sheet;
    expect(1e304 * 100000).toBe(Infinity);
    expectCoreError(() => distanceFt(steep, { x: 0, y: 0 }, { x: 1e304, y: 0 }), 'NON_FINITE');
    expect(distanceFt(steep, { x: 0, y: 0 }, { x: 1e300, y: 0 })).toBe(1e300 * 100000);
  });

  it('refuses a calibration that breaks the document rules, as feetPerPixel does', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 300, y: 400 };
    const withCal = (c: MutableCalibration): Sheet => ({ ...sheet1(), calibration: c }) as Sheet;
    expectCoreError(() => distanceFt(withCal(cal(100, 100, 400, 500, 0)), a, b), 'DEGENERATE_CALIBRATION');
    expectCoreError(() => distanceFt(withCal(cal(100, 100, 400, 500, -5)), a, b), 'DEGENERATE_CALIBRATION');
    expectCoreError(() => distanceFt(withCal(cal(100, 100, 100.5, 100, 100)), a, b), 'DEGENERATE_CALIBRATION');
    expectCoreError(() => distanceFt(withCal(cal(100, 100, 100, 100, 100)), a, b), 'DEGENERATE_CALIBRATION');
    expectCoreError(() => distanceFt(withCal(cal(100, 100, 400, 500, NaN)), a, b), 'NON_FINITE');
    expectCoreError(() => distanceFt(withCal(cal(NaN, 100, 400, 500, 100)), a, b), 'NON_FINITE');
    expectCoreError(() => distanceFt(withCal(cal(100, 100, 400, Infinity, 100)), a, b), 'NON_FINITE');
    // ... also when the two points coincide: a broken calibration is reported, not measured (C71)
    expectCoreError(() => distanceFt(withCal(cal(100, 100, 400, 500, 0)), a, a), 'DEGENERATE_CALIBRATION');
    // a baseline of exactly 1 px is a calibration
    expect(distanceFt(withCal(cal(7, 7, 8, 7, 2.5)), a, b)).toBe(1250);
  });

  it('does not modify its arguments', () => {
    const sheet = deepFreeze(sheet1());
    const a = deepFreeze({ x: 0, y: 0 });
    const b = deepFreeze({ x: 300, y: 400 });
    expect(distanceFt(sheet, a, b)).toBe(100);
  });

  it('equals segmentLengthsFt element by element, bit for bit, on random runs (property)', () => {
    let compared = 0;
    fc.assert(
      fc.property(docArb, (doc) => {
        for (const runId of doc.runOrder) {
          const r = must(doc.runs[runId], 'run');
          const sheet = must(doc.sheets[r.sheetId], 'sheet') as Sheet;
          const lengths = segmentLengthsFt(doc as ProjectDoc, runId);
          expect(lengths).toHaveLength(r.vertices.length - 1);
          lengths.forEach((length, i) => {
            const p = must(r.vertices[i], 'vertex');
            const q = must(r.vertices[i + 1], 'vertex');
            const viaDistance = distanceFt(sheet, { x: p.x, y: p.y }, { x: q.x, y: q.y });
            expect(Object.is(viaDistance, length)).toBe(true);
            // the vertex objects themselves serve as points
            expect(Object.is(distanceFt(sheet, p, q), length)).toBe(true);
            // and both are the documented product
            expect(length).toBe(Math.hypot(q.x - p.x, q.y - p.y) * refFpp(must(sheet.calibration, 'calibration')));
            compared += 1;
          });
        }
      }),
      RUNS,
    );
    expect(compared).toBeGreaterThan(300);
  });

  it('equals the documented product for any two points and any calibration (property)', () => {
    const coord = fc.oneof(fc.integer({ min: -20000, max: 20000 }), fc.double({ min: -1e6, max: 1e6, noNaN: true }));
    fc.assert(
      fc.property(coord, coord, coord, coord, coord, coord, coord, coord, fc.double({ min: 0.001, max: 100000, noNaN: true }), (ax, ay, bx, by, cax, cay, cbx, cby, feet) => {
        fc.pre(Math.hypot(cbx - cax, cby - cay) >= 1);
        const sheet = { calibration: cal(cax, cay, cbx, cby, feet) } as unknown as Sheet;
        const expected = Math.hypot(bx - ax, by - ay) * (feet / Math.hypot(cbx - cax, cby - cay));
        const got = distanceFt(sheet, { x: ax, y: ay }, { x: bx, y: by });
        expect(got).toBe(expected);
        expect(got).toBeGreaterThanOrEqual(0);
        expect(Object.is(got, -0)).toBe(false);
        expect(distanceFt(sheet, { x: bx, y: by }, { x: ax, y: ay })).toBe(got);
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// segmentLengthsFt and runLengthFt
// ---------------------------------------------------------------------------

describe('segmentLengthsFt', () => {
  it('matches the documented example and the fixture', () => {
    const doc = baseDoc();
    expect(segmentLengthsFt(doc, ID.run1)).toStrictEqual([100, 120]);
    expect(segmentLengthsFt(doc, ID.run2)).toStrictEqual([10]);
    expect(segmentLengthsFt(doc, ID.run3)).toStrictEqual([70]); // sheet 2: 0.25 ft per pixel
  });

  it('has one entry per segment, in vertex order, each the hypot times the feet per pixel', () => {
    const doc = docOf([[SH_A, ODD_CAL()]], [[RN_A, SH_A, PTS_A], [RN_D, SH_A, PTS_D]]);
    expect(segmentLengthsFt(doc, RN_A)).toStrictEqual([7 * ODD_FPP, 11 * ODD_FPP, 13 * ODD_FPP, 19 * ODD_FPP]);
    expect(segmentLengthsFt(doc, RN_D)).toStrictEqual([1000 * ODD_FPP, 1 * ODD_FPP, 1 * ODD_FPP]);
    expect(segmentLengthsFt(doc, RN_D)).toStrictEqual([41.5625, 0.0415625, 0.0415625]);
  });

  it('uses the calibration of the run\'s own sheet', () => {
    const doc = baseDoc();
    // the same polyline on sheet 1 (0.2) and on sheet 2 (0.25)
    withRun(doc, RN_A, ID.sht1, [[0, 0], [300, 400]]);
    withRun(doc, RN_B, ID.sht2, [[0, 0], [300, 400]]);
    expect(segmentLengthsFt(doc, RN_A)).toStrictEqual([100]);
    expect(segmentLengthsFt(doc, RN_B)).toStrictEqual([125]);
  });

  it('gives a zero-length segment as 0, never -0', () => {
    const doc = withRun(baseDoc(), RN_A, ID.sht1, [[5, 5], [5, 5], [8, 9]]);
    const lengths = segmentLengthsFt(doc, RN_A);
    expect(lengths).toStrictEqual([0, 1]);
    expectNoNegativeZero(lengths);
  });

  it('returns a new array on every call and does not modify the document', () => {
    const doc = deepFreeze(baseDoc());
    const first = segmentLengthsFt(doc, ID.run1);
    const second = segmentLengthsFt(doc, ID.run1);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
    expect(Array.isArray(first)).toBe(true);
    first.push(1); // a plain, writable array
    expect(segmentLengthsFt(doc, ID.run1)).toStrictEqual([100, 120]);
  });

  it('refuses a run id that is not a key of doc.runs: UNKNOWN_RUN', () => {
    const doc = baseDoc();
    const ids: readonly unknown[] = [
      'NoSuchRun001',
      '',
      ID.sht1, // a sheet id is not a run id
      ID.v11,
      ID.run1.toLowerCase(),
      `${ID.run1} `,
      // names every object inherits: the lookup must not find them (own properties only)
      'constructor',
      'toString',
      'hasOwnProperty',
      '__proto__',
      'valueOf',
      undefined,
      null,
      0,
    ];
    for (const id of ids) {
      expectCoreError(() => segmentLengthsFt(doc, id as never), 'UNKNOWN_RUN');
      expectCoreError(() => runLengthFt(doc, id as never), 'UNKNOWN_RUN');
    }
    expectCoreError(() => segmentLengthsFt(emptyDoc(), ID.run1), 'UNKNOWN_RUN');
  });

  it('refuses a run whose sheet is not in doc.sheets: UNKNOWN_SHEET', () => {
    for (const sheetId of ['NoSuchSheet1', 'constructor', '__proto__', 'toString', '']) {
      const doc = baseDoc();
      must(doc.runs[ID.run1], 'run').sheetId = sheetId;
      expectCoreError(() => segmentLengthsFt(doc, ID.run1), 'UNKNOWN_SHEET');
      expectCoreError(() => runLengthFt(doc, ID.run1), 'UNKNOWN_SHEET');
    }
    const gone = baseDoc();
    delete gone.sheets[ID.sht2];
    expectCoreError(() => segmentLengthsFt(gone, ID.run3), 'UNKNOWN_SHEET');
  });

  it('refuses a run on a sheet without calibration: SHEET_NOT_CALIBRATED', () => {
    const doc = withRun(baseDoc(), RN_A, ID.sht3, [[0, 0], [30, 40]]);
    expectCoreError(() => segmentLengthsFt(doc, RN_A), 'SHEET_NOT_CALIBRATED');
    expectCoreError(() => runLengthFt(doc, RN_A), 'SHEET_NOT_CALIBRATED');
    const lost = baseDoc();
    must(lost.sheets[ID.sht1], 'sheet').calibration = null;
    expectCoreError(() => segmentLengthsFt(lost, ID.run1), 'SHEET_NOT_CALIBRATED');
    expectCoreError(() => runLengthFt(lost, ID.run2), 'SHEET_NOT_CALIBRATED');
    // the other sheet is not affected
    expect(runLengthFt(lost, ID.run3)).toBe(70);
  });

  it('refuses a calibration that breaks the document rules: DEGENERATE_CALIBRATION or NON_FINITE', () => {
    const broken = (c: MutableCalibration): MutableDoc => {
      const doc = baseDoc();
      must(doc.sheets[ID.sht1], 'sheet').calibration = c;
      return doc;
    };
    for (const fn of [segmentLengthsFt, runLengthFt]) {
      expectCoreError(() => fn(broken(cal(100, 100, 400, 500, 0)), ID.run1), 'DEGENERATE_CALIBRATION');
      expectCoreError(() => fn(broken(cal(100, 100, 400, 500, -100)), ID.run1), 'DEGENERATE_CALIBRATION');
      expectCoreError(() => fn(broken(cal(100, 100, 100.25, 100, 100)), ID.run1), 'DEGENERATE_CALIBRATION');
      expectCoreError(() => fn(broken(cal(100, 100, 400, 500, Infinity)), ID.run1), 'NON_FINITE');
      expectCoreError(() => fn(broken(cal(100, NaN, 400, 500, 100)), ID.run1), 'NON_FINITE');
    }
  });

  it('refuses a vertex coordinate that is not finite, and an overflow: NON_FINITE', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      for (const at of [0, 1, 2]) {
        const doc = baseDoc();
        must(must(doc.runs[ID.run1], 'run').vertices[at], 'vertex').y = bad;
        expectCoreError(() => segmentLengthsFt(doc, ID.run1), 'NON_FINITE');
        expectCoreError(() => runLengthFt(doc, ID.run1), 'NON_FINITE');
      }
    }
    const far = withRun(baseDoc(), RN_A, ID.sht1, [[-1e308, 0], [1e308, 0]]);
    expectCoreError(() => segmentLengthsFt(far, RN_A), 'NON_FINITE');
    // segments that are finite in feet, with a sum that is not: 0.2 ft per pixel, three times 4e308 px... is not
    // representable, so use a steep scale instead: 100,000 ft over 1 px, two segments of 1e303 px (1e308 ft each)
    const steep = docOf([[SH_A, cal(0, 0, 1, 0, 100000)]], [[RN_A, SH_A, [[0, 0], [1e303, 0], [0, 0]]]]);
    expect(segmentLengthsFt(steep, RN_A)).toStrictEqual([1e303 * 100000, 1e303 * 100000]);
    expect(1e303 * 100000 + 1e303 * 100000).toBe(Infinity);
    expectCoreError(() => runLengthFt(steep, RN_A), 'NON_FINITE');
  });
});

describe('runLengthFt', () => {
  it('matches the documented example and the fixture', () => {
    const doc = baseDoc();
    expect(runLengthFt(doc, ID.run1)).toBe(220);
    expect(runLengthFt(doc, ID.run2)).toBe(10);
    expect(runLengthFt(doc, ID.run3)).toBe(70);
  });

  it('converts each segment to feet and sums the feet, not the pixels (C68)', () => {
    const doc = docOf([[SH_A, ODD_CAL()]], [[RN_D, SH_A, PTS_D]]);
    let feetSummed = 0;
    for (const px of [1000, 1, 1]) feetSummed += px * ODD_FPP;
    const pixelsSummed = (1000 + 1 + 1) * ODD_FPP;
    expect(feetSummed).not.toBe(pixelsSummed); // the case can tell the two apart
    expect(runLengthFt(doc, RN_D)).toBe(feetSummed);
    expect(runLengthPx(must(doc.runs[RN_D], 'run')) * ODD_FPP).toBe(pixelsSummed);
    expectClose(runLengthFt(doc, RN_D), 1002 * 0.0415625); // 41.645625 ft, to the suite's tolerance
  });

  it('adds the segments in vertex order starting from 0 (C68)', () => {
    const doc = docOf([[SH_A, ODD_CAL()]], [[RN_B, SH_A, PTS_B]]);
    let forward = 0;
    for (const px of [5, 13, 47]) forward += px * ODD_FPP;
    let backward = 0;
    for (const px of [47, 13, 5]) backward += px * ODD_FPP;
    expect(forward).not.toBe(backward); // the case can tell the two orders apart
    expect(runLengthFt(doc, RN_B)).toBe(forward);
    // the same run drawn from the other end is added from its own first vertex
    const reversed = docOf([[SH_A, ODD_CAL()]], [[RN_B, SH_A, [...PTS_B].reverse()]]);
    expect(runLengthFt(reversed, RN_B)).toBe(backward);
  });

  it('is the sum of segmentLengthsFt, and is not rounded', () => {
    const doc = docOf([[SH_A, cal(0, 0, 3, 0, 1)]], [[RN_A, SH_A, [[0, 0], [1, 0], [1, 1], [2, 1]]]]);
    // a third of a foot per pixel: nothing here is a round number, and nothing is rounded
    const third = 1 / 3;
    expect(segmentLengthsFt(doc, RN_A)).toStrictEqual([third, third, third]);
    expect(runLengthFt(doc, RN_A)).toBe(third + third + third);
  });

  it('does not modify the document and never returns -0', () => {
    const doc = deepFreeze(withRun(baseDoc(), RN_A, ID.sht1, [[7, 7], [7, 7]]));
    expect(runLengthFt(doc, ID.run1)).toBe(220);
    expect(Object.is(runLengthFt(doc, RN_A), 0)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// sheetTotalFt
// ---------------------------------------------------------------------------

describe('sheetTotalFt', () => {
  it('matches the documented example: the fixture sheets', () => {
    const doc = baseDoc();
    expect(sheetTotalFt(doc, ID.sht1)).toStrictEqual({ runCount: 2, segmentCount: 3, totalFt: 230 });
    expect(sheetTotalFt(doc, ID.sht2)).toStrictEqual({ runCount: 1, segmentCount: 1, totalFt: 70 });
    expect(sheetTotalFt(doc, ID.sht3)).toStrictEqual({ runCount: 0, segmentCount: 0, totalFt: 0 });
  });

  it('gives 0 for a sheet without runs, calibrated or not', () => {
    const doc = baseDoc();
    delete doc.runs[ID.run3];
    doc.runOrder = [ID.run1, ID.run2];
    expect(sheetTotalFt(doc, ID.sht2)).toStrictEqual({ runCount: 0, segmentCount: 0, totalFt: 0 }); // calibrated
    expect(sheetTotalFt(doc, ID.sht3)).toStrictEqual({ runCount: 0, segmentCount: 0, totalFt: 0 }); // not calibrated
    expectNoNegativeZero(sheetTotalFt(doc, ID.sht2));
  });

  it('gives a total of null, with the counts, when the sheet has runs but no calibration', () => {
    const doc = withRun(withRun(baseDoc(), RN_A, ID.sht3, [[0, 0], [30, 40], [30, 100]]), RN_B, ID.sht3, [[1, 1], [2, 2]]);
    expect(sheetTotalFt(doc, ID.sht3)).toStrictEqual({ runCount: 2, segmentCount: 3, totalFt: null });
    const lost = baseDoc();
    must(lost.sheets[ID.sht1], 'sheet').calibration = null;
    expect(sheetTotalFt(lost, ID.sht1)).toStrictEqual({ runCount: 2, segmentCount: 3, totalFt: null });
    expect(sheetTotalFt(lost, ID.sht2)).toStrictEqual({ runCount: 1, segmentCount: 1, totalFt: 70 });
  });

  it('adds the runs in runOrder order starting from 0, whatever the order of the runs map (C68)', () => {
    const runsOf = (order: readonly string[]): MutableDoc => {
      // the map is always filled A, B, C, D; only runOrder changes
      const doc = docOf([[SH_A, ODD_CAL()]], [[RN_A, SH_A, PTS_A], [RN_B, SH_A, PTS_B], [RN_C, SH_A, PTS_C], [RN_D, SH_A, PTS_D]]);
      doc.runOrder = [...order];
      return doc;
    };
    const lengthOf: Record<string, number> = {};
    for (const [id, px] of [[RN_A, [7, 11, 13, 19]], [RN_B, [5, 13, 47]], [RN_C, [1, 1]], [RN_D, [1000, 1, 1]]] as const) {
      let sum = 0;
      for (const p of px) sum += p * ODD_FPP;
      lengthOf[id] = sum;
    }
    const totalIn = (order: readonly string[]): number => {
      let sum = 0;
      for (const id of order) sum += must(lengthOf[id], 'length');
      return sum;
    };
    const abcd = [RN_A, RN_B, RN_C, RN_D];
    const dcba = [RN_D, RN_C, RN_B, RN_A];
    expect(totalIn(abcd)).not.toBe(totalIn(dcba)); // the case can tell the two orders apart
    expect(sheetTotalFt(runsOf(abcd), SH_A)).toStrictEqual({ runCount: 4, segmentCount: 12, totalFt: totalIn(abcd) });
    expect(sheetTotalFt(runsOf(dcba), SH_A)).toStrictEqual({ runCount: 4, segmentCount: 12, totalFt: totalIn(dcba) });
    for (const order of [[RN_B, RN_A, RN_D, RN_C], [RN_C, RN_A, RN_B, RN_D], [RN_D, RN_A, RN_B, RN_C]]) {
      expect(sheetTotalFt(runsOf(order), SH_A).totalFt).toBe(totalIn(order));
    }
    // 46.5084375 ft by hand (1119 px at 0.0415625), to the suite's tolerance in every order
    expectClose(totalIn(abcd), 1119 * 0.0415625);
    expectClose(must(sheetTotalFt(runsOf(dcba), SH_A).totalFt, 'total'), 46.5084375);
  });

  it('counts only the runs of this sheet, and a run only through runOrder', () => {
    const doc = baseDoc();
    // interleave: a run of sheet 2 between the two of sheet 1
    doc.runOrder = [ID.run2, ID.run3, ID.run1];
    expect(sheetTotalFt(doc, ID.sht1)).toStrictEqual({ runCount: 2, segmentCount: 3, totalFt: 230 });
    expect(sheetTotalFt(doc, ID.sht2)).toStrictEqual({ runCount: 1, segmentCount: 1, totalFt: 70 });
    // "the sheet's runs are the entries of doc.runOrder whose run has this sheetId": the list decides
    // the order. A list that leaves a run out is a broken document, and the total it would give
    // (10 ft, with the 220 ft of run 1 silently missing) is a wrong number: it is reported (C113).
    doc.runOrder = [ID.run2, ID.run3];
    expectCoreError(() => sheetTotalFt(doc, ID.sht1), 'UNKNOWN_RUN');
  });

  it('counts segments as vertices minus one per run', () => {
    const points: Pt[] = [];
    for (let i = 0; i <= 200; i += 1) points.push([i * 5, 0]);
    const doc = withRun(baseDoc(), RN_A, ID.sht2, points); // 200 segments of 5 px at 0.25 ft per pixel
    expect(sheetTotalFt(doc, ID.sht2)).toStrictEqual({ runCount: 2, segmentCount: 201, totalFt: 70 + 250 });
  });

  it('refuses a sheet id that is not a key of doc.sheets: UNKNOWN_SHEET', () => {
    const doc = baseDoc();
    const ids: readonly unknown[] = ['NoSuchSheet1', '', ID.run1, ID.srcA, 'constructor', 'toString', '__proto__', 'hasOwnProperty', undefined, null, 0];
    for (const id of ids) {
      expectCoreError(() => sheetTotalFt(doc, id as never), 'UNKNOWN_SHEET');
    }
    expectCoreError(() => sheetTotalFt(emptyDoc(), ID.sht1), 'UNKNOWN_SHEET');
  });

  it('reports a broken document instead of measuring it (C71)', () => {
    // runOrder names a run that is not in runs
    const ghost = baseDoc();
    ghost.runOrder.push('NoSuchRun001');
    expectCoreError(() => sheetTotalFt(ghost, ID.sht1), 'UNKNOWN_RUN');
    const inherited = baseDoc();
    inherited.runOrder.unshift('constructor');
    expectCoreError(() => sheetTotalFt(inherited, ID.sht1), 'UNKNOWN_RUN');
    // a degenerate or non-finite calibration on a sheet with runs
    const flat = baseDoc();
    must(flat.sheets[ID.sht1], 'sheet').calibration = cal(100, 100, 400, 500, 0);
    expectCoreError(() => sheetTotalFt(flat, ID.sht1), 'DEGENERATE_CALIBRATION');
    const short = baseDoc();
    must(short.sheets[ID.sht1], 'sheet').calibration = cal(100, 100, 100.5, 100.5, 100);
    expectCoreError(() => sheetTotalFt(short, ID.sht1), 'DEGENERATE_CALIBRATION');
    const nan = baseDoc();
    must(nan.sheets[ID.sht1], 'sheet').calibration = cal(100, 100, 400, 500, NaN);
    expectCoreError(() => sheetTotalFt(nan, ID.sht1), 'NON_FINITE');
    // a non-finite vertex
    const vertex = baseDoc();
    must(must(vertex.runs[ID.run2], 'run').vertices[1], 'vertex').x = Infinity;
    expectCoreError(() => sheetTotalFt(vertex, ID.sht1), 'NON_FINITE');
    expect(sheetTotalFt(vertex, ID.sht2).totalFt).toBe(70); // the other sheet is sound
    // a total that overflows: two runs of 1e308 ft each
    const steep = docOf(
      [[SH_A, cal(0, 0, 1, 0, 100000)]],
      [[RN_A, SH_A, [[0, 0], [1e303, 0]]], [RN_B, SH_A, [[0, 0], [0, 1e303]]]],
    );
    expect(runLengthFt(steep, RN_A)).toBe(1e303 * 100000);
    expectCoreError(() => sheetTotalFt(steep, SH_A), 'NON_FINITE');
  });

  it('returns a new object with exactly the three documented properties, and does not modify the document', () => {
    const doc = deepFreeze(baseDoc());
    const first = sheetTotalFt(doc, ID.sht1);
    const second = sheetTotalFt(doc, ID.sht1);
    expect(Object.keys(first).sort()).toEqual(['runCount', 'segmentCount', 'totalFt']);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
  });
});

// ---------------------------------------------------------------------------
// projectTotalFt
// ---------------------------------------------------------------------------

describe('projectTotalFt', () => {
  it('matches the documented example: the fixture', () => {
    expect(projectTotalFt(baseDoc())).toStrictEqual({ runCount: 3, totalFt: 300, uncalibratedSheetsWithRuns: [] });
  });

  it('gives zeros for a project with nothing in it, and for sheets without runs', () => {
    expect(projectTotalFt(emptyDoc())).toStrictEqual({ runCount: 0, totalFt: 0, uncalibratedSheetsWithRuns: [] });
    const doc = baseDoc();
    doc.runs = {};
    doc.runOrder = [];
    const total = projectTotalFt(doc);
    expect(total).toStrictEqual({ runCount: 0, totalFt: 0, uncalibratedSheetsWithRuns: [] });
    expectNoNegativeZero(total);
  });

  it('counts every run, totals the calibrated sheets and lists the others in sheetOrder order (C69)', () => {
    const doc = withRun(baseDoc(), RN_A, ID.sht3, [[0, 0], [30, 40]]);
    expect(projectTotalFt(doc)).toStrictEqual({ runCount: 4, totalFt: 300, uncalibratedSheetsWithRuns: [ID.sht3] });
    // sheet 1 loses its calibration as well: only sheet 2's 70 ft can be totalled
    must(doc.sheets[ID.sht1], 'sheet').calibration = null;
    expect(projectTotalFt(doc)).toStrictEqual({ runCount: 4, totalFt: 70, uncalibratedSheetsWithRuns: [ID.sht1, ID.sht3] });
    doc.sheetOrder = [ID.sht3, ID.sht2, ID.sht1];
    expect(projectTotalFt(doc)).toStrictEqual({ runCount: 4, totalFt: 70, uncalibratedSheetsWithRuns: [ID.sht3, ID.sht1] });
    // nothing calibrated at all
    must(doc.sheets[ID.sht2], 'sheet').calibration = null;
    expect(projectTotalFt(doc)).toStrictEqual({ runCount: 4, totalFt: 0, uncalibratedSheetsWithRuns: [ID.sht3, ID.sht2, ID.sht1] });
  });

  it('does not list an uncalibrated sheet that has no runs', () => {
    const doc = baseDoc();
    expect(must(doc.sheets[ID.sht3], 'sheet').calibration).toBeNull();
    expect(projectTotalFt(doc).uncalibratedSheetsWithRuns).toStrictEqual([]);
  });

  it('adds the sheet totals in sheetOrder order starting from 0 (C68)', () => {
    // One run on each of three sheets at 0.0415625 ft per pixel: 1002 px in three segments, 65 px, and 2 px.
    const build = (order: readonly string[]): MutableDoc => {
      const doc = docOf(
        [[SH_A, ODD_CAL()], [SH_B, ODD_CAL()], [SH_C, ODD_CAL()]],
        [[RN_D, SH_A, PTS_D], [RN_B, SH_B, PTS_B], [RN_C, SH_C, PTS_C], [RN_A, SH_B, PTS_A]],
      );
      doc.sheetOrder = [...order];
      return doc;
    };
    const ft = (px: readonly number[]): number => {
      let sum = 0;
      for (const p of px) sum += p * ODD_FPP;
      return sum;
    };
    // sheet B holds runs B and A, in that runOrder order
    const totals: Record<string, number> = {
      [SH_A]: 0 + ft([1000, 1, 1]),
      [SH_B]: 0 + ft([5, 13, 47]) + ft([7, 11, 13, 19]),
      [SH_C]: 0 + ft([1, 1]),
    };
    const totalIn = (order: readonly string[]): number => {
      let sum = 0;
      for (const id of order) sum += must(totals[id], 'total');
      return sum;
    };
    const orders = [
      [SH_A, SH_B, SH_C],
      [SH_C, SH_B, SH_A],
      [SH_B, SH_A, SH_C],
      [SH_C, SH_A, SH_B],
    ];
    // at least two of these orders give different doubles, so the order is observable
    expect(new Set(orders.map(totalIn)).size).toBeGreaterThan(1);
    for (const order of orders) {
      expect(projectTotalFt(build(order))).toStrictEqual({ runCount: 4, totalFt: totalIn(order), uncalibratedSheetsWithRuns: [] });
    }
    // sheets first, then the project: not all runs in runOrder order across sheets
    const flat = 0 + ft([1000, 1, 1]) + ft([5, 13, 47]) + ft([1, 1]) + ft([7, 11, 13, 19]);
    expectClose(flat, totalIn([SH_A, SH_B, SH_C]));
    expectClose(projectTotalFt(build([SH_A, SH_B, SH_C])).totalFt, 1119 * 0.0415625);
  });

  it('counts runs as doc.runOrder.length', () => {
    const doc = baseDoc();
    for (let i = 0; i < 40; i += 1) withRun(doc, mkId('Many', i), i % 2 === 0 ? ID.sht1 : ID.sht2, [[0, 0], [0, 20]]);
    // 20 more runs of 20 px on sheet 1 (4 ft each) and 20 on sheet 2 (5 ft each)
    expect(projectTotalFt(doc)).toStrictEqual({ runCount: 43, totalFt: 300 + 80 + 100, uncalibratedSheetsWithRuns: [] });
  });

  it('reports a broken document instead of measuring it (C71)', () => {
    const ghostSheet = baseDoc();
    ghostSheet.sheetOrder.push('NoSuchSheet1');
    expectCoreError(() => projectTotalFt(ghostSheet), 'UNKNOWN_SHEET');
    const inheritedSheet = baseDoc();
    inheritedSheet.sheetOrder.unshift('toString');
    expectCoreError(() => projectTotalFt(inheritedSheet), 'UNKNOWN_SHEET');
    const ghostRun = baseDoc();
    ghostRun.runOrder.push('NoSuchRun001');
    expectCoreError(() => projectTotalFt(ghostRun), 'UNKNOWN_RUN');
    const flat = baseDoc();
    must(flat.sheets[ID.sht2], 'sheet').calibration = cal(0, 0, 400, 0, 0);
    expectCoreError(() => projectTotalFt(flat), 'DEGENERATE_CALIBRATION');
    const nan = baseDoc();
    must(must(nan.runs[ID.run3], 'run').vertices[0], 'vertex').x = NaN;
    expectCoreError(() => projectTotalFt(nan), 'NON_FINITE');
    // two sheets of 1e308 ft each: every sheet total is finite, the project total is not
    const steep = docOf(
      [[SH_A, cal(0, 0, 1, 0, 100000)], [SH_B, cal(0, 0, 1, 0, 100000)]],
      [[RN_A, SH_A, [[0, 0], [1e303, 0]]], [RN_B, SH_B, [[0, 0], [0, 1e303]]]],
    );
    expect(sheetTotalFt(steep, SH_A).totalFt).toBe(1e303 * 100000);
    expectCoreError(() => projectTotalFt(steep), 'NON_FINITE');
  });

  it('returns new objects with exactly the three documented properties, and does not modify the document', () => {
    const doc = deepFreeze(withRun(baseDoc(), RN_A, ID.sht3, [[0, 0], [30, 40]]));
    const first = projectTotalFt(doc);
    const second = projectTotalFt(doc);
    expect(Object.keys(first).sort()).toEqual(['runCount', 'totalFt', 'uncalibratedSheetsWithRuns']);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
    expect(second.uncalibratedSheetsWithRuns).not.toBe(first.uncalibratedSheetsWithRuns);
    expect(first.uncalibratedSheetsWithRuns).not.toBe(doc.sheetOrder);
  });
});

// ---------------------------------------------------------------------------
// calibrationImpact (C70)
// ---------------------------------------------------------------------------

describe('calibrationImpact', () => {
  /** The TSDoc example: sheet 2 at 0.25 ft per pixel with one run of 1100 px. */
  const exampleDoc = (): MutableDoc => {
    const doc = baseDoc();
    doc.runs[ID.run3] = run(ID.run3, ID.sht2, [[0, 0], [300, 400], [300, 1000]]);
    return doc;
  };
  /** 125 ft over the same 400 px: 0.3125 ft per pixel. */
  const newCal = (): MutableCalibration => cal(0, 0, 400, 0, 125);

  it('matches the documented example', () => {
    expect(calibrationImpact(exampleDoc(), ID.sht2, newCal())).toStrictEqual({
      runCount: 1,
      beforeFt: 275,
      afterFt: 343.75,
      changePct: 25,
    });
    // the same sheet before it was ever calibrated (and so without runs)
    const before = exampleDoc();
    must(before.sheets[ID.sht2], 'sheet').calibration = null;
    delete before.runs[ID.run3];
    before.runOrder = [ID.run1, ID.run2];
    expect(calibrationImpact(before, ID.sht2, newCal())).toStrictEqual({ runCount: 0, beforeFt: null, afterFt: 0, changePct: null });
    expect(calibrationImpact(baseDoc(), ID.sht3, newCal())).toStrictEqual({ runCount: 0, beforeFt: null, afterFt: 0, changePct: null });
  });

  it('shows shorter lengths with a negative percentage', () => {
    // sheet 2: 0.25 ft per pixel, 70 ft. New: 50 ft over 400 px = 0.125 ft per pixel: half of everything.
    expect(calibrationImpact(baseDoc(), ID.sht2, cal(0, 0, 400, 0, 50))).toStrictEqual({
      runCount: 1,
      beforeFt: 70,
      afterFt: 35,
      changePct: -50,
    });
    // four times the scale: +300 %
    expect(calibrationImpact(baseDoc(), ID.sht2, cal(0, 0, 100, 0, 100))).toStrictEqual({
      runCount: 1,
      beforeFt: 70,
      afterFt: 280,
      changePct: 300,
    });
  });

  it('shows no change, as 0 and not -0, when the new calibration gives the same scale', () => {
    // sheet 1 is 100 ft over 500 px; 60 ft over 300 px elsewhere on the sheet is the same 0.2 ft per pixel
    const impact = calibrationImpact(baseDoc(), ID.sht1, cal(1000, 2000, 1000, 2300, 60));
    expect(impact).toStrictEqual({ runCount: 2, beforeFt: 230, afterFt: 230, changePct: 0 });
    expectNoNegativeZero(impact);
  });

  it('computes changePct from the two scales, exactly as documented', () => {
    // sheet 1: 0.2 ft per pixel now; new 0.25 ft per pixel
    const oldFpp = 100 / 500;
    const newFpp = 125 / 500;
    const impact = calibrationImpact(baseDoc(), ID.sht1, cal(100, 100, 400, 500, 125));
    expect(impact.changePct).toBe(((newFpp - oldFpp) / oldFpp) * 100);
    expectClose(must(impact.changePct, 'changePct'), 25);
    expect(impact.beforeFt).toBe(230);
    // 500 px, 600 px and 50 px at 0.25: 125 + 150, and 12.5
    expect(impact.afterFt).toBe(287.5);
    expect(impact.runCount).toBe(2);
  });

  it('defines changePct even when the sheet has no runs', () => {
    const doc = baseDoc();
    delete doc.runs[ID.run3];
    doc.runOrder = [ID.run1, ID.run2];
    expect(calibrationImpact(doc, ID.sht2, newCal())).toStrictEqual({ runCount: 0, beforeFt: 0, afterFt: 0, changePct: 25 });
  });

  it('gives afterFt as sheetTotalFt will return it once the calibration is set, bit for bit', () => {
    const doc = docOf([[SH_A, cal(0, 0, 3, 0, 1)]], [[RN_D, SH_A, PTS_D], [RN_B, SH_A, PTS_B], [RN_A, SH_A, PTS_A]]);
    const impact = calibrationImpact(doc, SH_A, ODD_CAL());
    const after = clone(doc);
    must(after.sheets[SH_A], 'sheet').calibration = ODD_CAL();
    expect(impact.afterFt).toBe(sheetTotalFt(after, SH_A).totalFt);
    // and that is the documented sum: runs in runOrder order, each the sum of its segments in feet
    const ft = (px: readonly number[]): number => {
      let sum = 0;
      for (const p of px) sum += p * ODD_FPP;
      return sum;
    };
    expect(impact.afterFt).toBe(0 + ft([1000, 1, 1]) + ft([5, 13, 47]) + ft([7, 11, 13, 19]));
    expect(impact.beforeFt).toBe(sheetTotalFt(doc, SH_A).totalFt);
    expect(impact.runCount).toBe(3);
    // nothing was changed
    expect(must(doc.sheets[SH_A], 'sheet').calibration).toStrictEqual(cal(0, 0, 3, 0, 1));
  });

  it('reads only a, b and distanceFt of the new calibration, and does not check the sheet bounds', () => {
    const bare = { a: { x: 0, y: 0 }, b: { x: 400, y: 0 }, distanceFt: 125 };
    const expected = { runCount: 1, beforeFt: 275, afterFt: 343.75, changePct: 25 };
    expect(calibrationImpact(exampleDoc(), ID.sht2, bare as never)).toStrictEqual(expected);
    const odd = { ...bare, aZoom: -1, bZoom: NaN, enteredText: '', calibratedAt: 'not a timestamp' };
    expect(calibrationImpact(exampleDoc(), ID.sht2, odd as never)).toStrictEqual(expected);
    // points far outside the 14400 x 10800 sheet: setCalibration would refuse them, this function does not look
    expect(calibrationImpact(exampleDoc(), ID.sht2, cal(-50000, 90000, -50000, 90400, 125))).toStrictEqual(expected);
    // nor does it mind which zooms the current calibration was clicked at
    const zoomed = exampleDoc();
    const current = must(must(zoomed.sheets[ID.sht2], 'sheet').calibration, 'calibration');
    current.aZoom = 0.125;
    current.bZoom = 16;
    expect(calibrationImpact(zoomed, ID.sht2, newCal())).toStrictEqual(expected);
  });

  it('gives null before and percentage, and the new total, for an uncalibrated sheet that has runs', () => {
    // A state the commands never produce; the definitions still say what each field is.
    const doc = withRun(baseDoc(), RN_A, ID.sht3, [[0, 0], [300, 400]]);
    expect(calibrationImpact(doc, ID.sht3, newCal())).toStrictEqual({ runCount: 1, beforeFt: null, afterFt: 156.25, changePct: null });
  });

  it('refuses a sheet id that is not a key of doc.sheets: UNKNOWN_SHEET', () => {
    for (const id of ['NoSuchSheet1', '', ID.run1, 'constructor', '__proto__', 'toString', undefined, null] as const) {
      expectCoreError(() => calibrationImpact(baseDoc(), id as never, newCal()), 'UNKNOWN_SHEET');
    }
  });

  it('refuses a new calibration that is not usable, exactly as feetPerPixel reports it', () => {
    const doc = exampleDoc();
    for (const sheetId of [ID.sht2, ID.sht3]) {
      expectCoreError(() => calibrationImpact(doc, sheetId, cal(0, 0, 400, 0, 0)), 'DEGENERATE_CALIBRATION');
      expectCoreError(() => calibrationImpact(doc, sheetId, cal(0, 0, 400, 0, -125)), 'DEGENERATE_CALIBRATION');
      expectCoreError(() => calibrationImpact(doc, sheetId, cal(0, 0, 0.5, 0, 125)), 'DEGENERATE_CALIBRATION');
      expectCoreError(() => calibrationImpact(doc, sheetId, cal(7, 7, 7, 7, 125)), 'DEGENERATE_CALIBRATION');
      expectCoreError(() => calibrationImpact(doc, sheetId, cal(0, 0, 400, 0, NaN)), 'NON_FINITE');
      expectCoreError(() => calibrationImpact(doc, sheetId, cal(0, 0, 400, 0, Infinity)), 'NON_FINITE');
      expectCoreError(() => calibrationImpact(doc, sheetId, cal(NaN, 0, 400, 0, 125)), 'NON_FINITE');
      expectCoreError(() => calibrationImpact(doc, sheetId, cal(0, 0, 400, -Infinity, 125)), 'NON_FINITE');
      // not finite and degenerate at once: not finite is checked first (feetPerPixel)
      expectCoreError(() => calibrationImpact(doc, sheetId, cal(NaN, 0, 400, 0, 0)), 'NON_FINITE');
    }
    // a baseline of exactly 1 px is allowed
    expect(calibrationImpact(doc, ID.sht2, cal(0, 0, 0, 1, 0.3125)).afterFt).toBe(343.75);
  });

  it('reports a broken document instead of measuring it (C71)', () => {
    const flat = exampleDoc();
    must(flat.sheets[ID.sht2], 'sheet').calibration = cal(0, 0, 400, 0, 0);
    expectCoreError(() => calibrationImpact(flat, ID.sht2, newCal()), 'DEGENERATE_CALIBRATION');
    const nanCal = exampleDoc();
    must(nanCal.sheets[ID.sht2], 'sheet').calibration = cal(0, 0, NaN, 0, 100);
    expectCoreError(() => calibrationImpact(nanCal, ID.sht2, newCal()), 'NON_FINITE');
    const ghost = exampleDoc();
    ghost.runOrder.push('NoSuchRun001');
    expectCoreError(() => calibrationImpact(ghost, ID.sht2, newCal()), 'UNKNOWN_RUN');
    const vertex = exampleDoc();
    must(must(vertex.runs[ID.run3], 'run').vertices[2], 'vertex').y = NaN;
    expectCoreError(() => calibrationImpact(vertex, ID.sht2, newCal()), 'NON_FINITE');
    // the new total overflows although the current one does not
    const far = docOf([[SH_A, cal(0, 0, 1, 0, 1)]], [[RN_A, SH_A, [[0, 0], [1e304, 0]]]]);
    expect(sheetTotalFt(far, SH_A).totalFt).toBe(1e304);
    expectCoreError(() => calibrationImpact(far, SH_A, cal(0, 0, 1, 0, 100000)), 'NON_FINITE');
  });

  it('returns a new object with exactly the four documented properties, and changes nothing', () => {
    const doc = deepFreeze(exampleDoc());
    const calibration = deepFreeze(newCal());
    const first = calibrationImpact(doc, ID.sht2, calibration);
    const second = calibrationImpact(doc, ID.sht2, calibration);
    expect(Object.keys(first).sort()).toEqual(['afterFt', 'beforeFt', 'changePct', 'runCount']);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
    expect(sheetTotalFt(doc, ID.sht2).totalFt).toBe(275);
  });
});

// ---------------------------------------------------------------------------
// All of it against the reference, on random valid documents
// ---------------------------------------------------------------------------

describe('derive: random valid documents (properties)', () => {
  it('every length and total equals the documented sums, bit for bit', () => {
    let runsSeen = 0;
    fc.assert(
      fc.property(docArb, (drawn) => {
        const doc = deepFreeze(drawn) as ProjectDoc;
        for (const runId of doc.runOrder) {
          const r = must(doc.runs[runId], 'run');
          const sheet = must(doc.sheets[r.sheetId], 'sheet');
          const fpp = refFpp(must(sheet.calibration, 'calibration')); // the commands only draw on calibrated sheets
          expect(runLengthPx(r)).toBe(refRunPx(r));
          expect(segmentLengthsFt(doc, runId)).toStrictEqual(refSegmentsPx(r).map((px) => px * fpp));
          expect(runLengthFt(doc, runId)).toBe(refRunFt(r, fpp));
          runsSeen += 1;
        }
        let runCount = 0;
        for (const sheetId of doc.sheetOrder) {
          const total = sheetTotalFt(doc, sheetId);
          expect(total).toStrictEqual(refSheet(doc, sheetId));
          expect(total.totalFt).not.toBeNull();
          runCount += total.runCount;
        }
        const project = projectTotalFt(doc);
        expect(project).toStrictEqual(refProject(doc));
        expect(project.runCount).toBe(runCount);
        expect(project.uncalibratedSheetsWithRuns).toStrictEqual([]); // C69: empty for every document the commands produce
        expectNoNegativeZero(project);
      }),
      RUNS,
    );
    expect(runsSeen).toBeGreaterThan(100);
  });

  it('a length never depends on anything but the geometry and the calibration: scaling the calibration scales every length', () => {
    fc.assert(
      fc.property(docArb, fc.constantFrom(2, 4, 0.5, 0.25, 8), (drawn, factor) => {
        // a power of two times distanceFt changes every product by exactly that factor
        const doc = drawn as ProjectDoc;
        const scaled = clone(drawn);
        for (const sheetId of scaled.sheetOrder) {
          const c = must(scaled.sheets[sheetId], 'sheet').calibration;
          if (c !== null) c.distanceFt *= factor;
        }
        for (const runId of doc.runOrder) {
          expect(runLengthFt(scaled, runId)).toBe(runLengthFt(doc, runId) * factor);
        }
        expect(projectTotalFt(scaled).totalFt).toBe(projectTotalFt(doc).totalFt * factor);
        expect(projectTotalFt(scaled).runCount).toBe(projectTotalFt(doc).runCount);
      }),
      RUNS,
    );
  });

  it('calibrationImpact agrees with setting the calibration and totalling again', () => {
    const coord = fc.integer({ min: 0, max: 1000 });
    fc.assert(
      fc.property(docArb, fc.nat(), coord, coord, coord, coord, fc.double({ min: 0.01, max: 5000, noNaN: true }), (drawn, pick, ax, ay, bx, by, feet) => {
        fc.pre(drawn.sheetOrder.length > 0);
        fc.pre(ax !== bx || ay !== by);
        const doc = deepFreeze(drawn) as ProjectDoc;
        const sheetId = must(doc.sheetOrder[pick % doc.sheetOrder.length], 'sheet id');
        const sheet = must(doc.sheets[sheetId], 'sheet');
        const calibration = cal(ax, ay, bx, by, feet);
        const newFpp = feet / Math.hypot(bx - ax, by - ay);
        const impact = calibrationImpact(doc, sheetId, calibration);

        const now = refSheet(doc, sheetId);
        const then = refSheet(doc, sheetId, newFpp);
        expect(impact.runCount).toBe(now.runCount);
        expect(impact.afterFt).toBe(then.totalFt);
        if (sheet.calibration === null) {
          expect(impact.beforeFt).toBeNull();
          expect(impact.changePct).toBeNull();
        } else {
          const oldFpp = refFpp(sheet.calibration);
          expect(impact.beforeFt).toBe(now.totalFt);
          expect(impact.changePct).toBe(((newFpp - oldFpp) / oldFpp) * 100);
          // every length on the sheet changes by the ratio of the two scales (compared with a tolerance: the two
          // totals are separate sums and differ in rounding). The ratio is used rather than 1 + changePct / 100,
          // which loses digits when the new scale is a tiny fraction of the old one.
          if (now.totalFt !== null && now.totalFt > 0) {
            expectClose(impact.afterFt, now.totalFt * (newFpp / oldFpp), 1e-9);
          }
        }
        expectNoNegativeZero(impact);

        // what sheetTotalFt returns once the calibration is set
        const after = clone(drawn);
        must(after.sheets[sheetId], 'sheet').calibration = calibration;
        expect(sheetTotalFt(after, sheetId).totalFt).toBe(impact.afterFt);
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// Totals at the size of a real takeoff, against ground truth (core review, C118)
// ---------------------------------------------------------------------------
//
// Every length below is a whole number of feet at a scale that is a power of
// two in pixels per foot, so every product and every sum is exact in binary:
// the expected totals are whole numbers and are compared with `toEqual` /
// `toBe`, with no tolerance. A total that stopped after some number of runs
// or segments would be short by a whole number of feet.

describe('totals at the size of a real takeoff (ground truth, exact)', () => {
  const NOW = '2026-12-18T10:00:00.000Z';

  /** A deterministic id generator: a linear congruential sequence fed to the injected-random form. */
  function ids(seed: number): () => Id {
    let state = seed >>> 0;
    return createIdGenerator(() => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    });
  }

  /**
   * A store holding `sheetCount` sheets of 10,000 x 8,000 px, each calibrated
   * over a 1,000 px baseline so that `pxPerFoot` pixels are one foot. (The
   * store is made without the check, which would be run 1,800 times here;
   * each test checks its finished document once instead.)
   */
  function storeWithSheets(makeId: () => Id, sheetCount: number, pxPerFoot: number): { store: DocStore; sheetIds: Id[] } {
    const store = createDocStore(newProjectDoc({ name: 'Scale' }, makeId, NOW));
    const sourceId = makeId();
    const sheetIds = Array.from({ length: sheetCount }, () => makeId());
    store.dispatch(
      importSheets({
        sources: [
          {
            id: sourceId,
            // A TIFF: its pages are image-shaped rasters (rule V4, C103).
            kind: 'tiff',
            file: `${sourceId}.tif`,
            originalName: 'set.tif',
            byteLength: 1,
            sha256: '0'.repeat(64),
            pageCount: sheetCount,
            importedAt: NOW,
          },
        ],
        sheets: sheetIds.map((id, index) => ({
          id,
          name: `S-${index + 1}`,
          source: { sourceId, pageIndex: index },
          raster: {
            widthPx: 10000,
            heightPx: 8000,
            pxPerInch: null,
            pxPerPoint: null,
            orientationTag: null,
            orientationApplied: false as const,
            pdfPage: null,
          },
        })),
      }),
    );
    for (const id of sheetIds) {
      store.dispatch(
        setCalibration(id, {
          a: { x: 0, y: 0 },
          b: { x: 1000, y: 0 },
          aZoom: 4,
          bZoom: 4,
          distanceFt: 1000 / pxPerFoot,
          enteredText: 'x',
          calibratedAt: NOW,
        }),
      );
    }
    return { store, sheetIds };
  }

  it(
    '600 runs on each of 3 sheets: no run is left out of a sheet total, the project total or a calibration impact',
    () => {
      const makeId = ids(12345);
      const { store, sheetIds } = storeWithSheets(makeId, 3, 8); // 8 px = 1 ft
      const RUN_COUNT = 600;
      const runIdsBySheet = new Map<Id, Id[]>();
      for (const sheetId of sheetIds) {
        const runIds: Id[] = [];
        for (let i = 0; i < RUN_COUNT; i += 1) {
          // 10 ft to the right, then 5 ft down the screen: 15 ft per run
          const x = 8 + (i % 100) * 96;
          const y = 8 + Math.floor(i / 100) * 96;
          const id = makeId();
          runIds.push(id);
          store.dispatch(
            createRun({
              id,
              sheetId,
              vertices: [
                { id: makeId(), x, y },
                { id: makeId(), x: x + 80, y },
                { id: makeId(), x: x + 80, y: y + 40 },
              ],
            }),
          );
        }
        runIdsBySheet.set(sheetId, runIds);
      }
      const doc = store.getState();
      expect(validateProjectDoc(doc)).toEqual({ ok: true });
      expect(doc.runOrder).toHaveLength(3 * RUN_COUNT);

      for (const sheetId of sheetIds) {
        expect(sheetTotalFt(doc, sheetId)).toEqual({
          runCount: RUN_COUNT,
          segmentCount: 2 * RUN_COUNT,
          totalFt: 15 * RUN_COUNT, // 9,000 ft
        });
        // every single run, the last one included, measures 15 ft
        for (const runId of must(runIdsBySheet.get(sheetId), 'run ids')) expect(runLengthFt(doc, runId)).toBe(15);
      }
      expect(projectTotalFt(doc)).toEqual({
        runCount: 3 * RUN_COUNT,
        totalFt: 3 * 15 * RUN_COUNT, // 27,000 ft
        uncalibratedSheetsWithRuns: [],
      });

      // the first sheet at 4 px per foot instead of 8: every length doubles
      const impact = calibrationImpact(doc, must(sheetIds[0], 'sheet'), {
        a: { x: 0, y: 0 },
        b: { x: 1000, y: 0 },
        aZoom: 4,
        bZoom: 4,
        distanceFt: 250,
        enteredText: 'x',
        calibratedAt: NOW,
      });
      expect(impact).toEqual({ runCount: RUN_COUNT, beforeFt: 15 * RUN_COUNT, afterFt: 30 * RUN_COUNT, changePct: 100 });

      // and after really setting it, the totals are what the impact said
      store.dispatch(
        setCalibration(must(sheetIds[0], 'sheet'), {
          a: { x: 0, y: 0 },
          b: { x: 1000, y: 0 },
          aZoom: 4,
          bZoom: 4,
          distanceFt: 250,
          enteredText: 'x',
          calibratedAt: NOW,
        }),
      );
      expect(sheetTotalFt(store.getState(), must(sheetIds[0], 'sheet')).totalFt).toBe(30 * RUN_COUNT);
      expect(projectTotalFt(store.getState()).totalFt).toBe(30 * RUN_COUNT + 2 * 15 * RUN_COUNT); // 36,000 ft
    },
    120_000,
  );

  it(
    'one run of 3,000 segments: no segment is left out of its length, in pixels or in feet',
    () => {
      const makeId = ids(777);
      const { store, sheetIds } = storeWithSheets(makeId, 1, 8);
      const sheetId = must(sheetIds[0], 'sheet');
      const SEGMENTS = 3000;
      // a staircase: 2 ft to the right, then 1 ft down, alternating (16 px and 8 px)
      const vertices = [{ id: makeId(), x: 0, y: 0 }];
      let x = 0;
      let y = 0;
      for (let i = 0; i < SEGMENTS; i += 1) {
        if (i % 2 === 0) x += 16;
        else y += 8;
        vertices.push({ id: makeId(), x, y });
      }
      const runId = makeId();
      store.dispatch(createRun({ id: runId, sheetId, vertices }));
      const doc = store.getState();
      expect(validateProjectDoc(doc)).toEqual({ ok: true });
      const run = must(doc.runs[runId], 'run');
      expect(run.vertices).toHaveLength(SEGMENTS + 1);

      const expectedPx = (SEGMENTS / 2) * 16 + (SEGMENTS / 2) * 8; // 36,000 px
      expect(polylineLength(run.vertices)).toBe(expectedPx);
      expect(runLengthPx(run)).toBe(expectedPx);
      const lengths = segmentLengthsFt(doc, runId);
      expect(lengths).toHaveLength(SEGMENTS);
      expect(lengths.every((ft, i) => ft === (i % 2 === 0 ? 2 : 1))).toBe(true);
      expect(runLengthFt(doc, runId)).toBe(expectedPx / 8); // 4,500 ft
      expect(sheetTotalFt(doc, sheetId)).toEqual({ runCount: 1, segmentCount: SEGMENTS, totalFt: expectedPx / 8 });
      expect(projectTotalFt(doc)).toEqual({ runCount: 1, totalFt: expectedPx / 8, uncalibratedSheetsWithRuns: [] });
    },
    120_000,
  );
});

// ---------------------------------------------------------------------------
// Core review (2026-12-18): a run list that does not match the runs (C71, C113)
// ---------------------------------------------------------------------------

describe('a run list that does not match the runs is reported, not totalled (C71, C113)', () => {
  // baseDoc: sheet 1 has run 1 (220 ft) and run 2 (10 ft), sheet 2 has run 3 (70 ft); project 300 ft.
  // A run named twice in runOrder would be measured twice (sheet 1: 450 ft, project: 520 ft); a run
  // that runOrder leaves out would be missing (sheet 1: 10 ft, project: 80 ft). Both documents
  // break the document rules, and a total of either is a wrong number, not a report.
  const listedTwice = (): MutableDoc => {
    const doc = baseDoc();
    doc.runOrder = [ID.run1, ID.run1, ID.run2, ID.run3];
    return doc;
  };
  const leftOut = (): MutableDoc => {
    const doc = baseDoc();
    doc.runOrder = [ID.run2, ID.run3];
    return doc;
  };

  it('the fixtures: valid totals are 230 ft and 300 ft, and both broken documents fail validation', () => {
    expect(sheetTotalFt(baseDoc(), ID.sht1)).toStrictEqual({ runCount: 2, segmentCount: 3, totalFt: 230 });
    expect(projectTotalFt(baseDoc()).totalFt).toBe(300);
    expect(validateProjectDoc(baseDoc())).toStrictEqual({ ok: true });
    expect(validateProjectDoc(listedTwice()).ok).toBe(false);
    expect(validateProjectDoc(leftOut()).ok).toBe(false);
  });

  it('a run listed twice: no sheet total, no project total, no calibration impact', () => {
    expectCoreError(() => sheetTotalFt(listedTwice(), ID.sht1), 'UNKNOWN_RUN');
    expectCoreError(() => projectTotalFt(listedTwice()), 'UNKNOWN_RUN');
    const doc = listedTwice();
    const current = must(must(doc.sheets[ID.sht1], 'sheet').calibration, 'calibration');
    expectCoreError(() => calibrationImpact(doc, ID.sht1, current), 'UNKNOWN_RUN');
    // also for a sheet the doubled run is not on: the document is broken as a whole
    expectCoreError(() => sheetTotalFt(listedTwice(), ID.sht2), 'UNKNOWN_RUN');
    expectCoreError(() => sheetTotalFt(listedTwice(), ID.sht3), 'UNKNOWN_RUN');
  });

  it('a run listed twice, not next to itself and in every position', () => {
    for (const order of [
      [ID.run1, ID.run2, ID.run1, ID.run3],
      [ID.run1, ID.run2, ID.run3, ID.run1],
      [ID.run1, ID.run2, ID.run3, ID.run3],
      [ID.run2, ID.run2, ID.run2],
      [ID.run1, ID.run1, ID.run3], // as long as the list of a valid document: run 2 replaced by run 1 again
    ]) {
      const doc = baseDoc();
      doc.runOrder = [...order];
      expectCoreError(() => sheetTotalFt(doc, ID.sht1), 'UNKNOWN_RUN');
      expectCoreError(() => projectTotalFt(doc), 'UNKNOWN_RUN');
    }
  });

  it('a run that the list leaves out: nothing is silently dropped from a total', () => {
    expectCoreError(() => projectTotalFt(leftOut()), 'UNKNOWN_RUN');
    expectCoreError(() => sheetTotalFt(leftOut(), ID.sht1), 'UNKNOWN_RUN');
    expectCoreError(() => sheetTotalFt(leftOut(), ID.sht2), 'UNKNOWN_RUN');
    const doc = leftOut();
    const current = must(must(doc.sheets[ID.sht1], 'sheet').calibration, 'calibration');
    expectCoreError(() => calibrationImpact(doc, ID.sht1, current), 'UNKNOWN_RUN');
    // an empty list over three runs
    const none = baseDoc();
    none.runOrder = [];
    expectCoreError(() => projectTotalFt(none), 'UNKNOWN_RUN');
    expectCoreError(() => sheetTotalFt(none, ID.sht1), 'UNKNOWN_RUN');
  });

  it('the length of one run, asked for by its id, is still its own length', () => {
    // these read one run and its sheet, not the list
    expect(runLengthFt(listedTwice(), ID.run1)).toBe(220);
    expect(runLengthFt(leftOut(), ID.run1)).toBe(220);
  });

  it('never returns a total for any list that is not exactly the runs, each once (property)', () => {
    const ids = [ID.run1, ID.run2, ID.run3];
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...ids), { maxLength: 6 }), (order) => {
        const doc = baseDoc();
        doc.runOrder = [...order];
        const exact = order.length === 3 && new Set(order).size === 3;
        if (exact) {
          // any order of the three: the totals are those of the valid document (exact values, so
          // the order of adding does not show: 220 + 10 and 10 + 220 are both 230)
          expect(sheetTotalFt(doc, ID.sht1).totalFt).toBe(230);
          expect(projectTotalFt(doc).totalFt).toBe(300);
        } else {
          expectCoreError(() => sheetTotalFt(doc, ID.sht1), 'UNKNOWN_RUN');
          expectCoreError(() => projectTotalFt(doc), 'UNKNOWN_RUN');
        }
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// Core review (2026-12-18): a valid document whose total is too large (C114)
// ---------------------------------------------------------------------------

describe('a valid document whose lengths are beyond a number or beyond the formatters (C8, C71, C114)', () => {
  // "Vertices may lie anywhere": a run far off the sheet is a valid document. Its lengths are then
  // reported, never mis-measured: an overflow throws NON_FINITE, and a finite total above
  // MAX_FORMAT_FEET (1e12 ft) is a number the formatters refuse. Neither is ever a wrong figure.
  const storeWith = (x1: number, x2: number): DocStore => {
    const store = createDocStore(baseDoc() as ProjectDoc, { validate: validateProjectDoc });
    store.dispatch(
      createRun({
        id: mkId('RnFar', 1),
        sheetId: ID.sht1,
        vertices: [
          { id: mkId('VxFar', 1), x: x1, y: 0 },
          { id: mkId('VxFar', 2), x: x2, y: 0 },
        ],
      }),
    );
    return store;
  };

  it('a segment longer than a double can hold: the document is valid, every total throws NON_FINITE', () => {
    const doc = storeWith(-1.7e308, 1.7e308).getState();
    expect(validateProjectDoc(doc)).toStrictEqual({ ok: true });
    expectCoreError(() => runLengthFt(doc, mkId('RnFar', 1)), 'NON_FINITE');
    expectCoreError(() => sheetTotalFt(doc, ID.sht1), 'NON_FINITE');
    expectCoreError(() => projectTotalFt(doc), 'NON_FINITE');
    // the other sheet is not affected
    expect(sheetTotalFt(doc, ID.sht2).totalFt).toBe(70);
  });

  it('a finite total above 1e12 ft: the total is exact, and the formatters refuse to write it', () => {
    // 1e13 px at 0.2 ft per pixel is 2e12 ft; with the 230 ft already on the sheet
    const doc = storeWith(0, 1e13).getState();
    expect(validateProjectDoc(doc)).toStrictEqual({ ok: true });
    const total = must(sheetTotalFt(doc, ID.sht1).totalFt, 'total');
    expect(total).toBe(230 + 2e12);
    expectCoreError(() => formatFeetInches(total), 'INVALID_ARGUMENT');
    expectCoreError(() => formatDecimalFeet(total, 2), 'INVALID_ARGUMENT');
    // exactly the limit can still be written
    expect(formatFeetInches(1e12)).toBe(`1000000000000'-0"`);
  });
});
