/**
 * Derived quantities: everything that is computed from the drawn geometry
 * and a sheet's calibration, and therefore never stored. Phase 1: lengths.
 *
 * ## How lengths are computed
 *
 * - A segment's length in pixels is `Math.hypot(dx, dy)` between its two
 *   vertices.
 * - A segment's length in feet is that pixel length × feet per pixel of its
 *   sheet (`feetPerPixel(sheet.calibration)` from `scale.ts`).
 * - A run's length in feet is the sum of its segment lengths in feet, added
 *   in vertex order starting from 0.
 * - A sheet's total is the sum of its runs' lengths, added in `doc.runOrder`
 *   order starting from 0.
 * - The project total is the sum of the sheet totals, added in
 *   `doc.sheetOrder` order starting from 0.
 *
 * Nothing is rounded here. Lengths are carried in unrounded feet; totals are
 * summed unrounded and rounded once, by the formatters in `units.ts`, when
 * they become text. The sums are specified in this exact order so that an
 * implementation and a test agree to the last bit; when a test computes its
 * expectation some other way it should compare with a tolerance.
 *
 * These functions read a document that is valid by the rules of `model.ts`.
 * They do not re-validate it, but they never return a wrong number for a
 * broken one: a missing sheet or run, a missing calibration or a non-finite
 * coordinate is reported with a `CoreError`.
 *
 * Shared rules (see `errors.ts`): nothing returns `NaN`, `±Infinity` or `-0`;
 * a result that would overflow throws `NON_FINITE`.
 */

import { describeId, finiteResult, hasOwnKey, requireFinitePoint } from './checks';
import { CoreError } from './errors';
import { distance, polylineLength } from './geometry';
import type { Calibration, Id, ProjectDoc, Run, Sheet, Vertex } from './model';
import { feetPerPixel } from './scale';

/** The result of {@link sheetTotalFt}. */
export interface SheetTotal {
  /** How many runs are on the sheet. */
  readonly runCount: number;
  /** How many segments those runs have together (a run of `n` vertices has `n - 1`). */
  readonly segmentCount: number;
  /**
   * Their total length in feet, unrounded. 0 when the sheet has no runs
   * (calibrated or not). `null` when the sheet has runs but no calibration —
   * a state the commands never produce, reported rather than guessed at.
   */
  readonly totalFt: number | null;
}

/** The result of {@link projectTotalFt}. */
export interface ProjectTotal {
  /** How many runs the project has, on all sheets. */
  readonly runCount: number;
  /** The total length in feet, unrounded, of all runs on calibrated sheets. */
  readonly totalFt: number;
  /**
   * The ids of sheets that have runs but no calibration, in `doc.sheetOrder`
   * order. Their runs are counted in `runCount` but cannot be part of
   * `totalFt`. Empty for every document the commands can produce; if it is
   * not empty, the total is incomplete and the interface must say so.
   */
  readonly uncalibratedSheetsWithRuns: readonly Id[];
}

/** The result of {@link calibrationImpact}. */
export interface CalibrationImpact {
  /** How many runs are on the sheet. */
  readonly runCount: number;
  /** The sheet's total in feet with its current calibration; `null` when the sheet is not calibrated yet. */
  readonly beforeFt: number | null;
  /** The sheet's total in feet as it would be with the new calibration. */
  readonly afterFt: number;
  /**
   * By how many percent every length on the sheet would change, signed
   * (negative: lengths get shorter); `null` when the sheet is not calibrated
   * yet.
   */
  readonly changePct: number | null;
}

/**
 * The length of a run in sheet pixels: the sum of `Math.hypot(dx, dy)` over
 * its segments, added in vertex order starting from 0 (that is,
 * `polylineLength(run.vertices)` from `geometry.ts`).
 *
 * Needs no calibration. A run with fewer than two vertices gives 0.
 *
 * @throws CoreError `NON_FINITE` — a vertex coordinate is not finite, or the
 *   sum overflows.
 *
 * @example
 * ```ts
 * runLengthPx({ id, sheetId, props: null, vertices: [
 *   { id: v1, x: 0, y: 0 }, { id: v2, x: 300, y: 400 }, { id: v3, x: 300, y: 1000 },
 * ] }); // 1100   (500 + 600)
 * ```
 */
export function runLengthPx(run: Run): number {
  return polylineLength(run.vertices);
}

/**
 * The length in feet of each segment of a run, in vertex order:
 * entry `i` is `Math.hypot(dx, dy)` between `vertices[i]` and
 * `vertices[i + 1]`, times `feetPerPixel` of the run's sheet. The array has
 * `vertices.length - 1` entries and is new on every call.
 *
 * @throws CoreError `UNKNOWN_RUN` — `runId` is not a key of `doc.runs`.
 * @throws CoreError `UNKNOWN_SHEET` — the run's sheet is not in `doc.sheets`.
 * @throws CoreError `SHEET_NOT_CALIBRATED` — the run's sheet has no
 *   calibration.
 * @throws CoreError `DEGENERATE_CALIBRATION`, `NON_FINITE` — as
 *   `feetPerPixel`, for a calibration that breaks the document rules; also
 *   `NON_FINITE` for a non-finite vertex coordinate or an overflow.
 *
 * @example
 * ```ts
 * // the sheet's calibration gives 0.2 ft per pixel; the run goes (0,0) -> (300,400) -> (300,1000)
 * segmentLengthsFt(doc, runId); // [100, 120]
 * ```
 */
export function segmentLengthsFt(doc: ProjectDoc, runId: Id): number[] {
  const run = runById(doc, runId, 'segmentLengthsFt');
  const sheet = sheetById(doc, run.sheetId, 'segmentLengthsFt');
  if (sheet.calibration === null) {
    throw new CoreError(
      'SHEET_NOT_CALIBRATED',
      `segmentLengthsFt: the sheet of run ${describeId(runId)} has no scale, so its length in feet is not known`,
    );
  }
  return segmentLengthsAt(run, feetPerPixel(sheet.calibration));
}

/**
 * The length of a run in feet: the sum of its {@link segmentLengthsFt},
 * added in vertex order starting from 0. Unrounded.
 *
 * Note the order of operations: each segment is converted to feet and the
 * feet are summed (not: pixels summed, then converted).
 *
 * @throws CoreError `UNKNOWN_RUN`, `UNKNOWN_SHEET`, `SHEET_NOT_CALIBRATED`,
 *   `DEGENERATE_CALIBRATION`, `NON_FINITE` — as {@link segmentLengthsFt}.
 *
 * @example
 * ```ts
 * // 0.2 ft per pixel; the run goes (0,0) -> (300,400) -> (300,1000)
 * runLengthFt(doc, runId); // 220
 * ```
 */
export function runLengthFt(doc: ProjectDoc, runId: Id): number {
  return sumInOrder(segmentLengthsFt(doc, runId), 'runLengthFt: the length of the run');
}

/**
 * The runs on one sheet, counted and totalled.
 *
 * The sheet's runs are the entries of `doc.runOrder` whose run has this
 * `sheetId`, in that order.
 * - `runCount` is their number.
 * - `segmentCount` is the sum of `vertices.length - 1` over them.
 * - `totalFt` is the sum of {@link runLengthFt} over them, added in
 *   `runOrder` order starting from 0; it is 0 when there are no runs, and
 *   `null` when there are runs but the sheet is not calibrated.
 *
 * @throws CoreError `UNKNOWN_SHEET` — `sheetId` is not a key of `doc.sheets`.
 * @throws CoreError `UNKNOWN_RUN` — `doc.runOrder` names a run that is not in
 *   `doc.runs` (a broken document).
 * @throws CoreError `DEGENERATE_CALIBRATION`, `NON_FINITE` — as
 *   {@link segmentLengthsFt}.
 *
 * @example
 * ```ts
 * // sheet at 0.2 ft per pixel with two runs: (0,0)->(300,400)->(300,1000) and (0,0)->(50,0)
 * sheetTotalFt(doc, sheetId);        // { runCount: 2, segmentCount: 3, totalFt: 230 }
 * sheetTotalFt(doc, emptySheetId);   // { runCount: 0, segmentCount: 0, totalFt: 0 }   calibrated or not
 * ```
 */
export function sheetTotalFt(doc: ProjectDoc, sheetId: Id): SheetTotal {
  const sheet = sheetById(doc, sheetId, 'sheetTotalFt');
  return totalOfSheet(sheet, runsOnSheet(doc, sheetId, 'sheetTotalFt'));
}

/**
 * All runs of the project, counted and totalled.
 *
 * - `runCount` is the number of runs in the document (`doc.runOrder.length`),
 *   whatever sheet they are on.
 * - `totalFt` is the sum, over the sheets in `doc.sheetOrder` order starting
 *   from 0, of each sheet's {@link sheetTotalFt}`.totalFt`, leaving out the
 *   sheets where that is `null`.
 * - `uncalibratedSheetsWithRuns` lists the ids of those left-out sheets, in
 *   `sheetOrder` order.
 *
 * @throws CoreError `UNKNOWN_SHEET`, `UNKNOWN_RUN` — an order list names
 *   something that is not in its map (a broken document).
 * @throws CoreError `DEGENERATE_CALIBRATION`, `NON_FINITE` — as
 *   {@link segmentLengthsFt}.
 *
 * @example
 * ```ts
 * // sheet A: 230 ft in 2 runs; sheet B: 70 ft in 1 run; sheet C: no runs, not calibrated
 * projectTotalFt(doc); // { runCount: 3, totalFt: 300, uncalibratedSheetsWithRuns: [] }
 * ```
 */
export function projectTotalFt(doc: ProjectDoc): ProjectTotal {
  // The runs of each sheet, collected in one pass; every group keeps the runOrder order.
  const runsBySheet = new Map<Id, Run[]>();
  for (const runId of doc.runOrder) {
    const run = runById(doc, runId, 'projectTotalFt');
    const group = runsBySheet.get(run.sheetId);
    if (group === undefined) runsBySheet.set(run.sheetId, [run]);
    else group.push(run);
  }

  let totalFt = 0;
  let runsOnListedSheets = 0;
  const uncalibratedSheetsWithRuns: Id[] = [];
  for (const sheetId of doc.sheetOrder) {
    const sheet = sheetById(doc, sheetId, 'projectTotalFt');
    const sheetTotal = totalOfSheet(sheet, runsBySheet.get(sheetId) ?? []);
    runsOnListedSheets += sheetTotal.runCount;
    if (sheetTotal.totalFt === null) uncalibratedSheetsWithRuns.push(sheetId);
    else totalFt += sheetTotal.totalFt;
  }
  // In a valid document every run is on exactly one listed sheet. If the
  // counts differ, a run sits on a sheet the sheet list does not name (its
  // length would be missing from the total) or the list names a sheet twice
  // (its runs would be counted twice). Report it rather than return that total.
  if (runsOnListedSheets !== doc.runOrder.length) {
    throw new CoreError(
      'UNKNOWN_SHEET',
      'projectTotalFt: the runs and the sheet list do not match ' +
        '(a run on a sheet that is not listed, or a sheet listed twice)',
    );
  }

  return {
    runCount: doc.runOrder.length,
    totalFt: finiteResult(totalFt, 'projectTotalFt: the total'),
    uncalibratedSheetsWithRuns,
  };
}

/**
 * What recalibrating a sheet would do to its lengths, so the change can be
 * shown before it is applied ("14 runs on this sheet total 612'-4" now. With
 * this scale they total 598'-10" (−2.2 %).").
 *
 * Nothing is changed; the document is only read.
 *
 * - `runCount` — the number of runs on the sheet.
 * - `beforeFt` — `null` if the sheet has no calibration now; otherwise
 *   `sheetTotalFt(doc, sheetId).totalFt`.
 * - `afterFt` — the sheet's total computed exactly as in
 *   {@link sheetTotalFt}, but with `feetPerPixel(newCalibration)` in place of
 *   the sheet's own: what `sheetTotalFt` will return once
 *   `setCalibration(sheetId, newCalibration)` has been applied. 0 when the
 *   sheet has no runs.
 * - `changePct` — `null` if the sheet has no calibration now; otherwise
 *   `(newFpp - oldFpp) / oldFpp * 100`, where `oldFpp` and `newFpp` are the
 *   feet per pixel of the current and the new calibration. Every length on
 *   the sheet changes by exactly this percentage, and it is defined even
 *   when there are no runs (where a percentage of the totals would be 0/0).
 *
 * Only `a`, `b` and `distanceFt` of `newCalibration` are read. Whether the
 * points lie on the sheet is not checked here; `setCalibration` checks that.
 *
 * @throws CoreError `UNKNOWN_SHEET` — `sheetId` is not a key of `doc.sheets`.
 * @throws CoreError `NON_FINITE`, `DEGENERATE_CALIBRATION` — `newCalibration`
 *   (or the sheet's current calibration) is not usable, exactly as
 *   `feetPerPixel` reports it; also `NON_FINITE` for a non-finite vertex
 *   coordinate or an overflow.
 * @throws CoreError `UNKNOWN_RUN` — `doc.runOrder` names a run that is not in
 *   `doc.runs` (a broken document).
 *
 * @example
 * ```ts
 * // the sheet is calibrated at 0.25 ft per pixel (100 ft over 400 px) and has one run,
 * // (0,0) -> (300,400) -> (300,1000), 1100 px; the new calibration is 125 ft over the
 * // same 400 px: 0.3125 ft per pixel
 * calibrationImpact(doc, sheetId, newCalibration);
 * // { runCount: 1, beforeFt: 275, afterFt: 343.75, changePct: 25 }
 *
 * // the same sheet before it was ever calibrated (and so without runs)
 * calibrationImpact(doc, sheetId, newCalibration);
 * // { runCount: 0, beforeFt: null, afterFt: 0, changePct: null }
 * ```
 */
export function calibrationImpact(doc: ProjectDoc, sheetId: Id, newCalibration: Calibration): CalibrationImpact {
  const sheet = sheetById(doc, sheetId, 'calibrationImpact');
  const runs = runsOnSheet(doc, sheetId, 'calibrationImpact');
  const newFeetPerPx = feetPerPixel(newCalibration);
  const afterFt = totalFeetAt(runs, newFeetPerPx);
  if (sheet.calibration === null) {
    return { runCount: runs.length, beforeFt: null, afterFt, changePct: null };
  }

  const oldFeetPerPx = feetPerPixel(sheet.calibration);
  return {
    runCount: runs.length,
    beforeFt: totalFeetAt(runs, oldFeetPerPx),
    afterFt,
    changePct: finiteResult(
      ((newFeetPerPx - oldFeetPerPx) / oldFeetPerPx) * 100,
      'calibrationImpact: the change in percent',
    ),
  };
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/** The run with the id `runId` (own properties only), or `UNKNOWN_RUN`. */
function runById(doc: ProjectDoc, runId: Id, functionName: string): Run {
  const run = hasOwnKey(doc.runs, runId) ? doc.runs[runId] : undefined;
  if (run === undefined) {
    throw new CoreError('UNKNOWN_RUN', `${functionName}: there is no run with the id ${describeId(runId)}`);
  }
  return run;
}

/** The sheet with the id `sheetId` (own properties only), or `UNKNOWN_SHEET`. */
function sheetById(doc: ProjectDoc, sheetId: Id, functionName: string): Sheet {
  const sheet = hasOwnKey(doc.sheets, sheetId) ? doc.sheets[sheetId] : undefined;
  if (sheet === undefined) {
    throw new CoreError('UNKNOWN_SHEET', `${functionName}: there is no sheet with the id ${describeId(sheetId)}`);
  }
  return sheet;
}

/**
 * The runs drawn on a sheet, in `doc.runOrder` order. `UNKNOWN_RUN` if the
 * order list names a run that is not in `doc.runs`.
 */
function runsOnSheet(doc: ProjectDoc, sheetId: Id, functionName: string): Run[] {
  const runs: Run[] = [];
  for (const runId of doc.runOrder) {
    const run = runById(doc, runId, functionName);
    if (run.sheetId === sheetId) runs.push(run);
  }
  return runs;
}

/**
 * The length in feet of each segment of `run`, in vertex order, at
 * `feetPerPx` feet per pixel: pixel length times feet per pixel, segment by
 * segment. Every vertex is checked, also in a run too short to have a segment.
 */
function segmentLengthsAt(run: Run, feetPerPx: number): number[] {
  for (const vertex of run.vertices) requireFinitePoint(vertex, 'a vertex of the run');

  const lengths: number[] = [];
  let previous: Vertex | null = null;
  for (const vertex of run.vertices) {
    if (previous !== null) {
      lengths.push(finiteResult(distance(previous, vertex) * feetPerPx, 'the length of a segment'));
    }
    previous = vertex;
  }
  return lengths;
}

/** The sum of `values`, added in index order starting from 0. `NON_FINITE` if it overflows. */
function sumInOrder(values: readonly number[], what: string): number {
  let total = 0;
  for (const value of values) total += value;
  return finiteResult(total, what);
}

/**
 * The total length in feet of `runs` at `feetPerPx` feet per pixel: each
 * run's segments are summed first, then the runs are added in the order
 * given, starting from 0. No runs give 0.
 */
function totalFeetAt(runs: readonly Run[], feetPerPx: number): number {
  let total = 0;
  for (const run of runs) {
    total += sumInOrder(segmentLengthsAt(run, feetPerPx), 'the length of a run');
  }
  return finiteResult(total, 'the total length of the runs on a sheet');
}

/**
 * Counts and totals the runs of one sheet. `runs` are the runs on `sheet`,
 * in `runOrder` order.
 *
 * The sheet's scale is only worked out when there is something to measure:
 * a sheet without runs totals 0 whatever its calibration.
 */
function totalOfSheet(sheet: Sheet, runs: readonly Run[]): SheetTotal {
  const runCount = runs.length;
  let segmentCount = 0;
  // A run of n vertices has n - 1 segments; a run without vertices (which no
  // valid document has) has none, not minus one.
  for (const run of runs) segmentCount += Math.max(run.vertices.length - 1, 0);

  if (runCount === 0) return { runCount, segmentCount, totalFt: 0 };
  if (sheet.calibration === null) return { runCount, segmentCount, totalFt: null };
  return { runCount, segmentCount, totalFt: totalFeetAt(runs, feetPerPixel(sheet.calibration)) };
}
