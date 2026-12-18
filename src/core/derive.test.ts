/**
 * White-box tests for `derive.ts`: the documented examples, the fixed order
 * of summation (C68: segment by segment in feet, runs in runOrder order,
 * sheets in sheetOrder order — each case is chosen so that another order
 * gives a different double), the totals of uncalibrated sheets (C69), the
 * calibration impact (C70) and the errors for broken documents (C71).
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { setCalibration } from './commands';
import {
  calibrationImpact,
  distanceFt,
  projectTotalFt,
  runLengthFt,
  runLengthPx,
  segmentLengthsFt,
  sheetTotalFt,
} from './derive';
import { CoreError } from './errors';
import type { Calibration, ProjectDoc, Run, Sheet } from './model';
import { feetPerPixel } from './scale';
import { createDocStore } from './store';

const NOW = '2026-12-17T20:55:45.000Z';

/** The code of the CoreError `action` throws; fails when it does not throw one. */
function thrownCode(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof CoreError) return error.code;
    throw error;
  }
  throw new Error('expected a CoreError, but nothing was thrown');
}

/** A calibration of `distanceFt` over `px` pixels along the x axis, from (0, 0). */
function calibration(distanceFt: number, px: number): Calibration {
  return {
    a: { x: 0, y: 0 },
    b: { x: px, y: 0 },
    aZoom: 1,
    bZoom: 1,
    distanceFt,
    enteredText: String(distanceFt),
    calibratedAt: NOW,
  };
}

/** A well-formed 12-character id from a short name. */
function id(name: string): string {
  return name.padEnd(12, '0');
}

interface SheetSpec {
  readonly name: string;
  readonly calibration: Calibration | null;
}

interface RunSpec {
  readonly name: string;
  readonly sheet: string;
  readonly points: ReadonlyArray<readonly [number, number]>;
}

/**
 * A document with the given sheets and runs. The maps get their keys in the
 * order given; `sheetOrder` and `runOrder` default to the same order. Not
 * validated: tests of broken documents build them here too.
 */
function makeDoc(
  sheets: readonly SheetSpec[],
  runs: readonly RunSpec[],
  orders: { sheetOrder?: readonly string[]; runOrder?: readonly string[] } = {},
): ProjectDoc {
  const sheetMap: Record<string, Sheet> = {};
  for (const spec of sheets) {
    sheetMap[id(spec.name)] = {
      id: id(spec.name),
      name: spec.name,
      source: { sourceId: id('Src'), pageIndex: 0 },
      raster: {
        widthPx: 20000,
        heightPx: 20000,
        pxPerInch: null,
        pxPerPoint: null,
        orientationTag: null,
        orientationApplied: false,
        pdfPage: null,
      },
      rotation: 0,
      calibration: spec.calibration,
      nextRunNumber: runs.length + 1,
    };
  }
  const runMap: Record<string, Run> = {};
  let vertexCount = 0;
  for (const [index, spec] of runs.entries()) {
    runMap[id(spec.name)] = {
      id: id(spec.name),
      sheetId: id(spec.sheet),
      number: index + 1,
      vertices: spec.points.map(([x, y]) => ({ id: `V${String(vertexCount++).padStart(11, '0')}`, x, y })),
      props: null,
    };
  }
  return {
    id: id('Doc'),
    info: { name: 'Test', jobNumber: '', takeoffBy: '', notes: '', createdAt: NOW },
    sources: {
      [id('Src')]: {
        id: id('Src'),
        kind: 'image',
        file: `${id('Src')}.png`,
        originalName: 'a.png',
        byteLength: 1,
        sha256: 'ab'.repeat(32),
        pageCount: 1,
        importedAt: NOW,
      },
    },
    sheets: sheetMap,
    sheetOrder: (orders.sheetOrder ?? sheets.map((s) => s.name)).map(id),
    runs: runMap,
    runOrder: (orders.runOrder ?? runs.map((r) => r.name)).map(id),
  };
}

/** The contract's example: 0.2 ft per pixel, two runs on sheet A; sheet B at 0.05 ft per pixel; sheet C uncalibrated. */
function exampleDoc(): ProjectDoc {
  return makeDoc(
    [
      { name: 'A', calibration: { ...calibration(100, 500), a: { x: 100, y: 100 }, b: { x: 400, y: 500 } } },
      { name: 'B', calibration: calibration(50, 1000) },
      { name: 'C', calibration: null },
    ],
    [
      { name: 'R1', sheet: 'A', points: [[0, 0], [300, 400], [300, 1000]] },
      { name: 'R2', sheet: 'A', points: [[0, 0], [50, 0]] },
      { name: 'R3', sheet: 'B', points: [[0, 0], [1400, 0]] },
    ],
  );
}

describe('runLengthPx', () => {
  it('sums the pixel lengths of the segments', () => {
    const run = exampleDoc().runs[id('R1')]!;
    expect(runLengthPx(run)).toBe(1100);
  });

  it('is 0 for fewer than two vertices', () => {
    const run = exampleDoc().runs[id('R1')]!;
    expect(runLengthPx({ ...run, vertices: [] })).toBe(0);
    expect(runLengthPx({ ...run, vertices: run.vertices.slice(0, 1) })).toBe(0);
  });

  it('throws NON_FINITE for a non-finite coordinate, also in a run of one vertex, and on overflow', () => {
    const run = exampleDoc().runs[id('R1')]!;
    expect(thrownCode(() => runLengthPx({ ...run, vertices: [{ id: 'V00000000000', x: NaN, y: 0 }] }))).toBe('NON_FINITE');
    expect(
      thrownCode(() =>
        runLengthPx({
          ...run,
          vertices: [
            { id: 'V00000000000', x: -1.5e308, y: 0 },
            { id: 'V00000000001', x: 1.5e308, y: 0 },
          ],
        }),
      ),
    ).toBe('NON_FINITE');
  });
});

describe('distanceFt (C90)', () => {
  /** The sheet `name` of the contract's example document. */
  function sheetOf(doc: ProjectDoc, name: string): Sheet {
    const sheet = doc.sheets[id(name)];
    if (sheet === undefined) throw new Error(`no sheet ${name}`);
    return sheet;
  }

  it('gives the documented examples', () => {
    const sheet = sheetOf(exampleDoc(), 'A'); // 0.2 ft per pixel
    expect(distanceFt(sheet, { x: 0, y: 0 }, { x: 300, y: 400 })).toBe(100);
    expect(distanceFt(sheet, { x: 300, y: 400 }, { x: 0, y: 0 })).toBe(100);
    expect(distanceFt(sheet, { x: 5, y: 5 }, { x: 5, y: 5 })).toBe(0);
    expect(Object.is(distanceFt(sheet, { x: 5, y: 5 }, { x: 5, y: 5 }), 0)).toBe(true);
  });

  it('is exactly distance(a, b) * feetPerPixel(sheet.calibration)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 20000, noNaN: true }),
        fc.double({ min: 0.001, max: 100000, noNaN: true }),
        fc.double({ min: -1e5, max: 1e5, noNaN: true }),
        fc.double({ min: -1e5, max: 1e5, noNaN: true }),
        fc.double({ min: -1e5, max: 1e5, noNaN: true }),
        fc.double({ min: -1e5, max: 1e5, noNaN: true }),
        (px, feet, ax, ay, bx, by) => {
          const cal = calibration(feet, px);
          const sheet = sheetOf(makeDoc([{ name: 'A', calibration: cal }], []), 'A');
          const expected = Math.hypot(bx - ax, by - ay) * feetPerPixel(cal);
          expect(Object.is(distanceFt(sheet, { x: ax, y: ay }, { x: bx, y: by }), expected === 0 ? 0 : expected)).toBe(true);
        },
      ),
    );
  });

  it('equals segmentLengthsFt element by element on random runs, bit for bit', () => {
    const coordinate = fc.double({ min: -30000, max: 30000, noNaN: true });
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 20000, noNaN: true }),
        fc.double({ min: 0.001, max: 100000, noNaN: true }),
        fc.array(fc.tuple(coordinate, coordinate), { minLength: 2, maxLength: 12 }),
        (px, feet, points) => {
          const doc = makeDoc([{ name: 'A', calibration: calibration(feet, px) }], [{ name: 'R', sheet: 'A', points }]);
          const sheet = sheetOf(doc, 'A');
          const run = doc.runs[id('R')]!;
          const lengths = segmentLengthsFt(doc, id('R'));
          expect(lengths).toHaveLength(points.length - 1);
          for (const [i, length] of lengths.entries()) {
            const viaDistanceFt = distanceFt(sheet, run.vertices[i]!, run.vertices[i + 1]!);
            // Object.is compares the two doubles bit for bit (it tells -0 from 0 and does not round).
            expect(Object.is(viaDistanceFt, length)).toBe(true);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('on the fixed example too, where a scale of 0.1 makes the product inexact', () => {
    const doc = makeDoc(
      [{ name: 'A', calibration: calibration(0.1, 1) }],
      [{ name: 'R', sheet: 'A', points: [[0, 0], [3, 0], [3, 0.7], [10.3, 0.7]] }],
    );
    const run = doc.runs[id('R')]!;
    const lengths = segmentLengthsFt(doc, id('R'));
    expect(lengths).toEqual([3 * 0.1, 0.7 * 0.1, Math.hypot(10.3 - 3, 0) * 0.1]);
    lengths.forEach((length, i) => {
      expect(Object.is(distanceFt(sheetOf(doc, 'A'), run.vertices[i]!, run.vertices[i + 1]!), length)).toBe(true);
    });
  });

  it('takes plain points, also vertices, and points off the sheet', () => {
    const sheet = sheetOf(exampleDoc(), 'A');
    expect(distanceFt(sheet, { id: 'x', x: -1e6, y: 0 } as { x: number; y: number }, { x: 1e6, y: 0 })).toBe(2e6 * 0.2);
  });

  it('reads only the calibration of the sheet, and of that only a, b and distanceFt', () => {
    const cal = calibration(100, 500);
    const bare = { calibration: { a: cal.a, b: cal.b, distanceFt: cal.distanceFt } } as unknown as Sheet;
    expect(distanceFt(bare, { x: 0, y: 0 }, { x: 300, y: 400 })).toBe(100);
    const zoomed = sheetOf(makeDoc([{ name: 'A', calibration: { ...cal, aZoom: 0.125, bZoom: 16 } }], []), 'A');
    expect(distanceFt(zoomed, { x: 0, y: 0 }, { x: 300, y: 400 })).toBe(100);
  });

  it('does not change or keep its arguments', () => {
    const sheet = sheetOf(exampleDoc(), 'A');
    const a = Object.freeze({ x: 1, y: 2 });
    const b = Object.freeze({ x: 4, y: 6 });
    const before = structuredClone(sheet);
    expect(distanceFt(sheet, a, b)).toBe(5 * 0.2);
    expect(sheet).toEqual(before);
  });

  it('throws SHEET_NOT_CALIBRATED on an uncalibrated sheet', () => {
    const sheet = sheetOf(exampleDoc(), 'C');
    expect(thrownCode(() => distanceFt(sheet, { x: 0, y: 0 }, { x: 1, y: 1 }))).toBe('SHEET_NOT_CALIBRATED');
    expect(thrownCode(() => distanceFt(sheet, { x: 3, y: 3 }, { x: 3, y: 3 }))).toBe('SHEET_NOT_CALIBRATED');
  });

  it('throws NON_FINITE on a non-finite point, and on overflow', () => {
    const sheet = sheetOf(exampleDoc(), 'A');
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(thrownCode(() => distanceFt(sheet, { x: bad, y: 0 }, { x: 1, y: 1 }))).toBe('NON_FINITE');
      expect(thrownCode(() => distanceFt(sheet, { x: 0, y: bad }, { x: 1, y: 1 }))).toBe('NON_FINITE');
      expect(thrownCode(() => distanceFt(sheet, { x: 0, y: 0 }, { x: bad, y: 1 }))).toBe('NON_FINITE');
      expect(thrownCode(() => distanceFt(sheet, { x: 0, y: 0 }, { x: 1, y: bad }))).toBe('NON_FINITE');
    }
    // the pixel distance overflows
    expect(thrownCode(() => distanceFt(sheet, { x: -1.5e308, y: 0 }, { x: 1.5e308, y: 0 }))).toBe('NON_FINITE');
    // the pixel distance is finite, the feet are not
    const steep = sheetOf(makeDoc([{ name: 'A', calibration: calibration(1e10, 1) }], []), 'A');
    expect(thrownCode(() => distanceFt(steep, { x: 0, y: 0 }, { x: 1e300, y: 0 }))).toBe('NON_FINITE');
  });

  it('throws as feetPerPixel does for a calibration that breaks the document rules', () => {
    const degenerate = sheetOf(makeDoc([{ name: 'A', calibration: calibration(0, 500) }], []), 'A');
    expect(thrownCode(() => distanceFt(degenerate, { x: 0, y: 0 }, { x: 1, y: 1 }))).toBe('DEGENERATE_CALIBRATION');
    const close = sheetOf(makeDoc([{ name: 'A', calibration: calibration(10, 0.5) }], []), 'A');
    expect(thrownCode(() => distanceFt(close, { x: 0, y: 0 }, { x: 1, y: 1 }))).toBe('DEGENERATE_CALIBRATION');
    const broken = sheetOf(makeDoc([{ name: 'A', calibration: calibration(NaN, 500) }], []), 'A');
    expect(thrownCode(() => distanceFt(broken, { x: 0, y: 0 }, { x: 1, y: 1 }))).toBe('NON_FINITE');
  });
});

describe('segmentLengthsFt and runLengthFt', () => {
  it('give the documented examples', () => {
    const doc = exampleDoc();
    expect(segmentLengthsFt(doc, id('R1'))).toEqual([100, 120]);
    expect(runLengthFt(doc, id('R1'))).toBe(220);
    expect(runLengthFt(doc, id('R3'))).toBe(70);
  });

  it('return a new array on every call', () => {
    const doc = exampleDoc();
    expect(segmentLengthsFt(doc, id('R1'))).not.toBe(segmentLengthsFt(doc, id('R1')));
  });

  it('convert each segment to feet and then sum (not pixels summed, then converted)', () => {
    // 100 ft over 7 px; segments of 1, 2, 7 and 13 px
    const doc = makeDoc(
      [{ name: 'A', calibration: calibration(100, 7) }],
      [{ name: 'R', sheet: 'A', points: [[0, 0], [1, 0], [3, 0], [10, 0], [23, 0]] }],
    );
    const fpp = 100 / 7;
    const expected = 0 + 1 * fpp + 2 * fpp + 7 * fpp + 13 * fpp;
    expect(segmentLengthsFt(doc, id('R'))).toEqual([1 * fpp, 2 * fpp, 7 * fpp, 13 * fpp]);
    expect(runLengthFt(doc, id('R'))).toBe(expected);
    expect(expected).not.toBe(23 * fpp); // the other order would give another double
  });

  it('refuse an unknown run, including inherited names (UNKNOWN_RUN)', () => {
    const doc = exampleDoc();
    for (const runId of [id('Nope'), 'toString', '__proto__', 'constructor', id('A')]) {
      expect(thrownCode(() => segmentLengthsFt(doc, runId))).toBe('UNKNOWN_RUN');
      expect(thrownCode(() => runLengthFt(doc, runId))).toBe('UNKNOWN_RUN');
    }
  });

  it('report a broken document instead of measuring it', () => {
    const onMissingSheet = makeDoc([], [{ name: 'R', sheet: 'Gone', points: [[0, 0], [1, 0]] }]);
    expect(thrownCode(() => runLengthFt(onMissingSheet, id('R')))).toBe('UNKNOWN_SHEET');

    const uncalibrated = makeDoc([{ name: 'A', calibration: null }], [{ name: 'R', sheet: 'A', points: [[0, 0], [1, 0]] }]);
    expect(thrownCode(() => runLengthFt(uncalibrated, id('R')))).toBe('SHEET_NOT_CALIBRATED');
    expect(thrownCode(() => segmentLengthsFt(uncalibrated, id('R')))).toBe('SHEET_NOT_CALIBRATED');

    const degenerate = makeDoc([{ name: 'A', calibration: calibration(0, 100) }], [{ name: 'R', sheet: 'A', points: [[0, 0], [1, 0]] }]);
    expect(thrownCode(() => runLengthFt(degenerate, id('R')))).toBe('DEGENERATE_CALIBRATION');
    const tooClose = makeDoc([{ name: 'A', calibration: calibration(10, 0.5) }], [{ name: 'R', sheet: 'A', points: [[0, 0], [1, 0]] }]);
    expect(thrownCode(() => runLengthFt(tooClose, id('R')))).toBe('DEGENERATE_CALIBRATION');

    const nonFinite = makeDoc([{ name: 'A', calibration: calibration(10, 100) }], [{ name: 'R', sheet: 'A', points: [[0, 0], [Infinity, 0]] }]);
    expect(thrownCode(() => runLengthFt(nonFinite, id('R')))).toBe('NON_FINITE');
    const nonFiniteAlone = makeDoc([{ name: 'A', calibration: calibration(10, 100) }], [{ name: 'R', sheet: 'A', points: [[NaN, 0]] }]);
    expect(thrownCode(() => segmentLengthsFt(nonFiniteAlone, id('R')))).toBe('NON_FINITE');
  });

  it('throw NON_FINITE when a length overflows', () => {
    // 1e300 ft per pixel and a segment of 1e10 px
    const doc = makeDoc([{ name: 'A', calibration: calibration(1e300, 1) }], [{ name: 'R', sheet: 'A', points: [[0, 0], [1e10, 0]] }]);
    expect(thrownCode(() => segmentLengthsFt(doc, id('R')))).toBe('NON_FINITE');
    // each segment fits, their sum does not
    const sum = makeDoc(
      [{ name: 'A', calibration: calibration(1e300, 1) }],
      [{ name: 'R', sheet: 'A', points: [[0, 0], [1e8, 0], [0, 0], [1e8, 0]] }],
    );
    expect(segmentLengthsFt(sum, id('R'))).toEqual([1e308, 1e308, 1e308]);
    expect(thrownCode(() => runLengthFt(sum, id('R')))).toBe('NON_FINITE');
  });
});

describe('sheetTotalFt', () => {
  it('gives the documented example', () => {
    expect(sheetTotalFt(exampleDoc(), id('A'))).toEqual({ runCount: 2, segmentCount: 3, totalFt: 230 });
    expect(sheetTotalFt(exampleDoc(), id('B'))).toEqual({ runCount: 1, segmentCount: 1, totalFt: 70 });
  });

  it('is 0 for a sheet without runs, calibrated or not', () => {
    const doc = makeDoc([{ name: 'A', calibration: calibration(1, 10) }, { name: 'C', calibration: null }], []);
    expect(sheetTotalFt(doc, id('A'))).toEqual({ runCount: 0, segmentCount: 0, totalFt: 0 });
    expect(sheetTotalFt(doc, id('C'))).toEqual({ runCount: 0, segmentCount: 0, totalFt: 0 });
  });

  it('does not work out the scale of a sheet without runs', () => {
    const doc = makeDoc([{ name: 'A', calibration: calibration(0, 10) }], []);
    expect(sheetTotalFt(doc, id('A'))).toEqual({ runCount: 0, segmentCount: 0, totalFt: 0 });
  });

  it('is null for a sheet with runs but no calibration (a broken document), with the counts', () => {
    const doc = makeDoc(
      [{ name: 'C', calibration: null }],
      [{ name: 'R', sheet: 'C', points: [[0, 0], [1, 0], [2, 1]] }],
    );
    expect(sheetTotalFt(doc, id('C'))).toEqual({ runCount: 1, segmentCount: 2, totalFt: null });
  });

  it('sums the runs in runOrder order', () => {
    // 0.1 ft per pixel; runs of 1, 2 and 3 px; the map has them as a, b, c but runOrder is b, c, a
    const doc = makeDoc(
      [{ name: 'A', calibration: calibration(1, 10) }],
      [
        { name: 'a', sheet: 'A', points: [[0, 0], [1, 0]] },
        { name: 'b', sheet: 'A', points: [[0, 0], [2, 0]] },
        { name: 'c', sheet: 'A', points: [[0, 0], [3, 0]] },
      ],
      { runOrder: ['b', 'c', 'a'] },
    );
    const f = 1 / 10;
    const expected = 0 + 2 * f + 3 * f + 1 * f;
    expect(sheetTotalFt(doc, id('A')).totalFt).toBe(expected);
    expect(expected).toBe(0.6);
    expect(0 + 1 * f + 2 * f + 3 * f).not.toBe(expected); // the map's order would differ
    expect(6 * f).not.toBe(expected); // so would pixels summed first
  });

  it('counts only the runs on the sheet', () => {
    expect(sheetTotalFt(exampleDoc(), id('C'))).toEqual({ runCount: 0, segmentCount: 0, totalFt: 0 });
  });

  it('refuses a run list that is not exactly the runs, each once (C113)', () => {
    const example = exampleDoc();
    const [r1, r2, r3] = [id('R1'), id('R2'), id('R3')];
    // a run named twice would be measured twice: 450 ft on sheet A instead of 230 ft
    for (const runOrder of [[r1, r1, r2, r3], [r1, r2, r3, r1], [r1, r2, r3, r3], [r1, r1, r3]]) {
      const doubled = { ...example, runOrder };
      for (const sheet of ['A', 'B', 'C']) expect(thrownCode(() => sheetTotalFt(doubled, id(sheet)))).toBe('UNKNOWN_RUN');
      expect(thrownCode(() => projectTotalFt(doubled))).toBe('UNKNOWN_RUN');
      expect(thrownCode(() => calibrationImpact(doubled, id('A'), calibration(100, 500)))).toBe('UNKNOWN_RUN');
    }
    // a run that is not listed would be missing: 10 ft on sheet A, 80 ft in the project
    for (const runOrder of [[r2, r3], [r1, r2], []]) {
      const dropped = { ...example, runOrder };
      for (const sheet of ['A', 'B', 'C']) expect(thrownCode(() => sheetTotalFt(dropped, id(sheet)))).toBe('UNKNOWN_RUN');
      expect(thrownCode(() => projectTotalFt(dropped))).toBe('UNKNOWN_RUN');
      expect(thrownCode(() => calibrationImpact(dropped, id('B'), calibration(50, 1000)))).toBe('UNKNOWN_RUN');
    }
    // the message says which it is
    expect(() => sheetTotalFt({ ...example, runOrder: [r1, r1, r2, r3] }, id('A'))).toThrow(/twice/);
    expect(() => sheetTotalFt({ ...example, runOrder: [r2, r3] }, id('A'))).toThrow(/names 2 of the 3 runs/);
    // any order of all three is a valid list
    expect(sheetTotalFt({ ...example, runOrder: [r3, r2, r1] }, id('A')).totalFt).toBe(230);
    expect(projectTotalFt({ ...example, runOrder: [r3, r2, r1] }).totalFt).toBe(300);
    // one run asked for by its id does not read the list
    expect(runLengthFt({ ...example, runOrder: [] }, r1)).toBe(220);
  });

  it('refuses an unknown sheet and a runOrder that names a missing run', () => {
    expect(thrownCode(() => sheetTotalFt(exampleDoc(), id('Nope')))).toBe('UNKNOWN_SHEET');
    expect(thrownCode(() => sheetTotalFt(exampleDoc(), 'toString'))).toBe('UNKNOWN_SHEET');
    const broken = { ...exampleDoc(), runOrder: [id('R1'), id('Gone')] };
    expect(thrownCode(() => sheetTotalFt(broken, id('A')))).toBe('UNKNOWN_RUN');
  });
});

describe('projectTotalFt', () => {
  it('gives the documented example', () => {
    expect(projectTotalFt(exampleDoc())).toEqual({ runCount: 3, totalFt: 300, uncalibratedSheetsWithRuns: [] });
  });

  it('is all zero for an empty project', () => {
    expect(projectTotalFt(makeDoc([], []))).toEqual({ runCount: 0, totalFt: 0, uncalibratedSheetsWithRuns: [] });
  });

  it('sums the sheet totals in sheetOrder order', () => {
    const doc = makeDoc(
      [
        { name: 'S1', calibration: calibration(1, 10) },
        { name: 'S2', calibration: calibration(1, 10) },
        { name: 'S3', calibration: calibration(1, 10) },
      ],
      [
        { name: 'R1', sheet: 'S1', points: [[0, 0], [1, 0]] },
        { name: 'R2', sheet: 'S2', points: [[0, 0], [2, 0]] },
        { name: 'R3', sheet: 'S3', points: [[0, 0], [3, 0]] },
      ],
      { sheetOrder: ['S2', 'S3', 'S1'] },
    );
    const f = 1 / 10;
    expect(projectTotalFt(doc).totalFt).toBe(0 + 2 * f + 3 * f + 1 * f);
    expect(0 + 1 * f + 2 * f + 3 * f).not.toBe(0 + 2 * f + 3 * f + 1 * f);
  });

  it('leaves out sheets with runs but no calibration, and lists them in sheetOrder order', () => {
    const doc = makeDoc(
      [
        { name: 'A', calibration: calibration(1, 10) },
        { name: 'U1', calibration: null },
        { name: 'U2', calibration: null },
        { name: 'E', calibration: null },
      ],
      [
        { name: 'R1', sheet: 'U1', points: [[0, 0], [5, 0]] },
        { name: 'R2', sheet: 'A', points: [[0, 0], [10, 0]] },
        { name: 'R3', sheet: 'U2', points: [[0, 0], [5, 0]] },
      ],
      { sheetOrder: ['U2', 'A', 'E', 'U1'] },
    );
    expect(projectTotalFt(doc)).toEqual({ runCount: 3, totalFt: 1, uncalibratedSheetsWithRuns: [id('U2'), id('U1')] });
  });

  it('reports a broken document instead of a wrong total', () => {
    // a run on a sheet that the sheet list does not name
    const unlisted = makeDoc(
      [{ name: 'A', calibration: calibration(1, 10) }, { name: 'B', calibration: calibration(1, 10) }],
      [{ name: 'R', sheet: 'B', points: [[0, 0], [1, 0]] }],
      { sheetOrder: ['A'] },
    );
    expect(thrownCode(() => projectTotalFt(unlisted))).toBe('UNKNOWN_SHEET');
    // a run on a sheet that does not exist
    const orphan = makeDoc([{ name: 'A', calibration: calibration(1, 10) }], [{ name: 'R', sheet: 'Gone', points: [[0, 0], [1, 0]] }]);
    expect(thrownCode(() => projectTotalFt(orphan))).toBe('UNKNOWN_SHEET');
    // a sheet with runs listed twice
    const twice = makeDoc(
      [{ name: 'A', calibration: calibration(1, 10) }],
      [{ name: 'R', sheet: 'A', points: [[0, 0], [1, 0]] }],
      { sheetOrder: ['A', 'A'] },
    );
    expect(thrownCode(() => projectTotalFt(twice))).toBe('UNKNOWN_SHEET');
    // the sheet list names a missing sheet; the run list names a missing run
    expect(thrownCode(() => projectTotalFt({ ...exampleDoc(), sheetOrder: [id('A'), id('Gone')] }))).toBe('UNKNOWN_SHEET');
    expect(thrownCode(() => projectTotalFt({ ...exampleDoc(), runOrder: [id('R1'), id('Gone')] }))).toBe('UNKNOWN_RUN');
    // a degenerate calibration
    const degenerate = makeDoc([{ name: 'A', calibration: calibration(-1, 10) }], [{ name: 'R', sheet: 'A', points: [[0, 0], [1, 0]] }]);
    expect(thrownCode(() => projectTotalFt(degenerate))).toBe('DEGENERATE_CALIBRATION');
  });

  it('throws NON_FINITE when the total overflows', () => {
    const doc = makeDoc(
      [{ name: 'A', calibration: calibration(1e300, 1) }, { name: 'B', calibration: calibration(1e300, 1) }],
      [
        { name: 'R1', sheet: 'A', points: [[0, 0], [1e8, 0]] },
        { name: 'R2', sheet: 'B', points: [[0, 0], [1e8, 0]] },
      ],
    );
    expect(sheetTotalFt(doc, id('A')).totalFt).toBe(1e308);
    expect(thrownCode(() => projectTotalFt(doc))).toBe('NON_FINITE');
  });
});

describe('calibrationImpact', () => {
  it('gives the documented example', () => {
    const doc = makeDoc(
      [{ name: 'A', calibration: calibration(100, 400) }],
      [{ name: 'R', sheet: 'A', points: [[0, 0], [300, 400], [300, 1000]] }],
    );
    expect(calibrationImpact(doc, id('A'), calibration(125, 400))).toEqual({
      runCount: 1,
      beforeFt: 275,
      afterFt: 343.75,
      changePct: 25,
    });
  });

  it('has no before and no change for a sheet that is not calibrated yet', () => {
    const doc = makeDoc([{ name: 'C', calibration: null }], []);
    expect(calibrationImpact(doc, id('C'), calibration(125, 400))).toEqual({
      runCount: 0,
      beforeFt: null,
      afterFt: 0,
      changePct: null,
    });
  });

  it('gives the change in percent even without runs, and +0 for the same scale', () => {
    const doc = makeDoc([{ name: 'A', calibration: calibration(100, 400) }], []);
    expect(calibrationImpact(doc, id('A'), calibration(50, 400))).toEqual({ runCount: 0, beforeFt: 0, afterFt: 0, changePct: -50 });
    const same = calibrationImpact(doc, id('A'), calibration(200, 800)).changePct;
    expect(Object.is(same, 0)).toBe(true);
  });

  it('reads only a, b and distanceFt, and does not check the sheet bounds', () => {
    const doc = makeDoc([{ name: 'A', calibration: calibration(100, 400) }], [{ name: 'R', sheet: 'A', points: [[0, 0], [400, 0]] }]);
    const partial = { a: { x: -50000, y: 0 }, b: { x: -49600, y: 0 }, distanceFt: 10 } as unknown as Calibration;
    expect(calibrationImpact(doc, id('A'), partial)).toEqual({ runCount: 1, beforeFt: 100, afterFt: 10, changePct: -90 });
  });

  it('afterFt is what sheetTotalFt gives once the calibration is set', () => {
    const doc = makeDoc(
      [{ name: 'A', calibration: calibration(100, 400) }, { name: 'B', calibration: calibration(10, 400) }],
      [
        { name: 'R1', sheet: 'A', points: [[0, 0], [300, 400], [300, 1000], [17.25, 3.5]] },
        { name: 'R2', sheet: 'B', points: [[0, 0], [1, 1]] },
        { name: 'R3', sheet: 'A', points: [[5, 5], [6.125, 9.75]] },
      ],
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 20000 }),
        fc.integer({ min: 0, max: 20000 }),
        fc.integer({ min: 1, max: 20000 }),
        fc.double({ min: 0.01, max: 10000, noNaN: true }),
        (ax, ay, length, distanceFt) => {
          const next: Calibration = {
            a: { x: ax, y: ay },
            b: { x: Math.min(ax + length, 20000), y: ay === 0 ? 1 : 0 },
            aZoom: 1,
            bZoom: 1,
            distanceFt,
            enteredText: '',
            calibratedAt: NOW,
          };
          const impact = calibrationImpact(doc, id('A'), next);
          const store = createDocStore(structuredClone(doc));
          store.dispatch(setCalibration(id('A'), next));
          expect(impact.afterFt).toBe(sheetTotalFt(store.getState(), id('A')).totalFt);
          expect(impact.beforeFt).toBe(sheetTotalFt(doc, id('A')).totalFt);
          expect(impact.runCount).toBe(2);
        },
      ),
    );
  });

  it('refuses an unusable new calibration exactly as feetPerPixel does, and an unknown sheet', () => {
    const doc = makeDoc([{ name: 'A', calibration: calibration(100, 400) }], []);
    expect(thrownCode(() => calibrationImpact(doc, id('A'), calibration(0, 400)))).toBe('DEGENERATE_CALIBRATION');
    expect(thrownCode(() => calibrationImpact(doc, id('A'), calibration(10, 0.5)))).toBe('DEGENERATE_CALIBRATION');
    expect(thrownCode(() => calibrationImpact(doc, id('A'), calibration(NaN, 400)))).toBe('NON_FINITE');
    expect(thrownCode(() => calibrationImpact(doc, id('A'), calibration(10, Infinity)))).toBe('NON_FINITE');
    expect(thrownCode(() => calibrationImpact(doc, id('Nope'), calibration(10, 400)))).toBe('UNKNOWN_SHEET');
    expect(thrownCode(() => calibrationImpact(doc, '__proto__', calibration(10, 400)))).toBe('UNKNOWN_SHEET');
  });
});
