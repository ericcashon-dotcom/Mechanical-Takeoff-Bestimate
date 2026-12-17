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

import type { Calibration, Id, ProjectDoc, Run } from './model';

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
  throw new Error('not implemented');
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
  throw new Error('not implemented');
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
  throw new Error('not implemented');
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
  throw new Error('not implemented');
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
  throw new Error('not implemented');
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
  throw new Error('not implemented');
}
