/**
 * Scale: from a sheet's calibration to feet per pixel, and the paper-scale
 * name shown as a sanity check.
 *
 * Feet per pixel is the one number that converts everything on a sheet. It is
 * always computed from the calibration the user entered and is never stored.
 * The paper-scale name is display only and never feeds a calculation.
 *
 * Shared rules (see `errors.ts`): real-valued inputs must be finite, otherwise
 * `NON_FINITE` (checked first); nothing returns `NaN`, `±Infinity` or `-0`.
 */

import { finiteResult, requireFinite, requireFinitePoint } from './checks';
import { CoreError } from './errors';
import { distance } from './geometry';
import type { Calibration, Sheet } from './model';
import { MAX_FORMAT_FEET, formatDecimalFeet } from './units';

/**
 * The two calibration points must be at least this many sheet pixels apart.
 * Closer than this, a calibration is degenerate (`DEGENERATE_CALIBRATION`).
 */
export const MIN_CALIBRATION_BASELINE_PX = 1;

/**
 * A calibration baseline shorter than this many sheet pixels gets a warning:
 * a short baseline magnifies click error. It is still allowed.
 */
export const SHORT_BASELINE_PX = 200;

/**
 * A measured paper scale counts as a standard one when it is within this many
 * percent of it (inclusive).
 */
export const STANDARD_SCALE_TOLERANCE_PCT = 2;

/** The two families of standard drawing scales. */
export type PaperScaleKind = 'architectural' | 'engineering';

/** One standard drawing scale. */
export interface StandardPaperScale {
  /** How the scale is written, e.g. `1/8" = 1'-0"` or `1" = 20'`. */
  readonly label: string;
  readonly kind: PaperScaleKind;
  /** Paper inches per real foot, e.g. 0.125 for `1/8" = 1'-0"` and 0.05 for `1" = 20'`. */
  readonly inchesPerFoot: number;
}

/**
 * The standard scales a measured scale is compared with, in the order used to
 * break ties: the twelve architectural scales from largest to smallest, then
 * the seven engineering scales from largest to smallest.
 */
export const STANDARD_PAPER_SCALES: readonly StandardPaperScale[] = [
  { label: `3" = 1'-0"`, kind: 'architectural', inchesPerFoot: 3 },
  { label: `1-1/2" = 1'-0"`, kind: 'architectural', inchesPerFoot: 1.5 },
  { label: `1" = 1'-0"`, kind: 'architectural', inchesPerFoot: 1 },
  { label: `3/4" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.75 },
  { label: `1/2" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.5 },
  { label: `3/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.375 },
  { label: `1/4" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.25 },
  { label: `3/16" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.1875 },
  { label: `1/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.125 },
  { label: `3/32" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.09375 },
  { label: `1/16" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.0625 },
  { label: `1/32" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.03125 },
  { label: `1" = 10'`, kind: 'engineering', inchesPerFoot: 1 / 10 },
  { label: `1" = 20'`, kind: 'engineering', inchesPerFoot: 1 / 20 },
  { label: `1" = 30'`, kind: 'engineering', inchesPerFoot: 1 / 30 },
  { label: `1" = 40'`, kind: 'engineering', inchesPerFoot: 1 / 40 },
  { label: `1" = 50'`, kind: 'engineering', inchesPerFoot: 1 / 50 },
  { label: `1" = 60'`, kind: 'engineering', inchesPerFoot: 1 / 60 },
  { label: `1" = 100'`, kind: 'engineering', inchesPerFoot: 1 / 100 },
];

/** The result of {@link describePaperScale}. */
export interface PaperScaleDescription {
  /** The measured scale: paper inches per real foot, `1 / (feetPerPx * pxPerInch)`. */
  readonly inchesPerFoot: number;
  /** The nearest standard scale: equal in value to one entry of {@link STANDARD_PAPER_SCALES}. */
  readonly nearest: StandardPaperScale;
  /** How far the measured scale is from `nearest`, in percent, signed; positive when the measured scale is larger. */
  readonly deviationPct: number;
  /** Whether `|deviationPct| <= 2`. */
  readonly isStandard: boolean;
  /** The line shown to the user, e.g. `≈ 1/8" = 1'-0"` or `≈ 1" = 9.31 ft (not a standard scale)`. */
  readonly text: string;
}

/**
 * Feet per sheet pixel for a calibration:
 * `cal.distanceFt / distance(cal.a, cal.b)`, where `distance` is
 * `Math.hypot(b.x - a.x, b.y - a.y)`.
 *
 * Only `a`, `b` and `distanceFt` are read. The result is always a finite
 * number greater than 0.
 *
 * @throws CoreError `NON_FINITE` — a coordinate of `a` or `b`, or
 *   `distanceFt`, is not finite (checked first); or the distance between the
 *   points overflows.
 * @throws CoreError `DEGENERATE_CALIBRATION` — `distanceFt` is not greater
 *   than 0; or the points are closer than
 *   {@link MIN_CALIBRATION_BASELINE_PX} (`distance < 1`; exactly 1 px is
 *   allowed); or the quotient is so small that it rounds to 0.
 *
 * @example
 * ```ts
 * const cal = {
 *   a: { x: 100, y: 100 }, b: { x: 400, y: 500 },   // 500 px apart
 *   distanceFt: 100, enteredText: "100'", calibratedAt: '2026-12-17T20:55:45.000Z',
 * };
 * feetPerPixel(cal);                              // 0.2
 * feetPerPixel({ ...cal, distanceFt: 0 });        // throws CoreError DEGENERATE_CALIBRATION
 * feetPerPixel({ ...cal, b: { x: 100.5, y: 100 } }); // throws CoreError DEGENERATE_CALIBRATION (0.5 px)
 * feetPerPixel({ ...cal, distanceFt: NaN });      // throws CoreError NON_FINITE
 * ```
 */
export function feetPerPixel(cal: Calibration): number {
  requireFinitePoint(cal.a, 'feetPerPixel: calibration point a');
  requireFinitePoint(cal.b, 'feetPerPixel: calibration point b');
  requireFinite(cal.distanceFt, 'feetPerPixel: distanceFt');
  const baselinePx = distance(cal.a, cal.b); // NON_FINITE if the distance overflows

  if (!(cal.distanceFt > 0)) {
    throw new CoreError('DEGENERATE_CALIBRATION', 'feetPerPixel: the calibration distance must be greater than 0 ft');
  }
  if (baselinePx < MIN_CALIBRATION_BASELINE_PX) {
    throw new CoreError(
      'DEGENERATE_CALIBRATION',
      `feetPerPixel: the calibration points are ${baselinePx} px apart; they must be at least ${MIN_CALIBRATION_BASELINE_PX} px apart`,
    );
  }
  const feetPerPx = cal.distanceFt / baselinePx;
  if (!(feetPerPx > 0)) {
    // A distance so small that the quotient rounds to 0: every length on the sheet would become 0.
    throw new CoreError('DEGENERATE_CALIBRATION', 'feetPerPixel: the scale is too small to be represented');
  }
  return feetPerPx;
}

/**
 * Feet per sheet pixel for a sheet: `null` when the sheet is not calibrated
 * (`sheet.calibration === null`), otherwise
 * `feetPerPixel(sheet.calibration)`.
 *
 * @throws CoreError `NON_FINITE`, `DEGENERATE_CALIBRATION` — as
 *   {@link feetPerPixel}, for a calibration that breaks the document rules.
 *
 * @example
 * ```ts
 * sheetFeetPerPixel(uncalibratedSheet); // null
 * sheetFeetPerPixel(calibratedSheet);   // e.g. 0.2
 * ```
 */
export function sheetFeetPerPixel(sheet: Sheet): number | null {
  return sheet.calibration === null ? null : feetPerPixel(sheet.calibration);
}

/** The sign that starts the text of {@link describePaperScale}: `≈` (U+2248, "almost equal to"). */
const APPROXIMATELY = '\u2248';

/**
 * Names the paper scale that a calibration amounts to, as a sanity check for
 * the user ("does this look like the scale printed on the sheet?").
 *
 * Evaluated exactly as:
 *
 * ```
 * feetPerPaperInch = feetPerPx * pxPerInch
 * inchesPerFoot    = 1 / feetPerPaperInch
 * nearest          = the entry s of STANDARD_PAPER_SCALES with the smallest
 *                    Math.abs(inchesPerFoot - s.inchesPerFoot) / s.inchesPerFoot;
 *                    on a tie, the entry that comes first in the table
 *                    (so architectural wins over engineering)
 * deviationPct     = (inchesPerFoot - nearest.inchesPerFoot) / nearest.inchesPerFoot * 100
 * isStandard       = Math.abs(deviationPct) <= 2
 * text             = '≈ ' + nearest.label                               when isStandard
 *                  = '≈ 1" = ' + formatDecimalFeet(feetPerPaperInch, 2)
 *                    + ' (not a standard scale)'                         otherwise
 * ```
 *
 * `≈` is U+2248, followed by one space. `formatDecimalFeet` is the one in
 * `units.ts`, so the non-standard text reads like
 * `≈ 1" = 9.31 ft (not a standard scale)`.
 *
 * @param feetPerPx - Feet per sheet pixel (from {@link feetPerPixel}); finite, greater than 0.
 * @param pxPerInch - The raster's paper resolution in pixels per inch
 *   (`sheet.raster.pxPerInch`); finite, greater than 0. When the sheet does
 *   not know it (`null`), there is nothing to describe: do not call this.
 * @throws CoreError `NON_FINITE` — an argument is not finite; or
 *   `feetPerPx * pxPerInch` overflows or rounds to 0.
 * @throws CoreError `INVALID_ARGUMENT` — an argument is not greater than 0;
 *   or the scale is not standard and `feetPerPaperInch` is above
 *   `MAX_FORMAT_FEET` (it cannot be written).
 *
 * @example
 * ```ts
 * describePaperScale(8 / 300, 300);
 * // { inchesPerFoot: 0.125,
 * //   nearest: { label: `1/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.125 },
 * //   deviationPct: 0, isStandard: true, text: `≈ 1/8" = 1'-0"` }
 *
 * describePaperScale(20 / 200, 200).text;       // `≈ 1" = 20'`
 *
 * describePaperScale((1 / 37.5) * 1.015, 300);  // 1.5 % off 1/8": still standard
 * // deviationPct ≈ -1.4778, isStandard: true, text: `≈ 1/8" = 1'-0"`
 *
 * describePaperScale(9.31 / 300, 300);
 * // inchesPerFoot ≈ 0.107411, nearest: { label: `1" = 10'`, kind: 'engineering', inchesPerFoot: 0.1 },
 * // deviationPct ≈ 7.4114, isStandard: false, text: `≈ 1" = 9.31 ft (not a standard scale)`
 *
 * describePaperScale(0, 300);                   // throws CoreError INVALID_ARGUMENT
 * ```
 */
export function describePaperScale(feetPerPx: number, pxPerInch: number): PaperScaleDescription {
  requireFinite(feetPerPx, 'describePaperScale: feetPerPx');
  requireFinite(pxPerInch, 'describePaperScale: pxPerInch');
  if (!(feetPerPx > 0)) {
    throw new CoreError('INVALID_ARGUMENT', 'describePaperScale: feetPerPx must be greater than 0');
  }
  if (!(pxPerInch > 0)) {
    throw new CoreError('INVALID_ARGUMENT', 'describePaperScale: pxPerInch must be greater than 0');
  }

  const feetPerPaperInch = feetPerPx * pxPerInch;
  if (!Number.isFinite(feetPerPaperInch) || feetPerPaperInch === 0) {
    throw new CoreError('NON_FINITE', 'describePaperScale: feetPerPx * pxPerInch overflows or rounds to 0');
  }
  const inchesPerFoot = finiteResult(1 / feetPerPaperInch, 'describePaperScale: inchesPerFoot');

  // The nearest standard scale by relative difference. Only a strictly smaller
  // difference replaces the choice, so on a tie the earlier table entry stays.
  let nearestEntry: StandardPaperScale | null = null;
  let smallestDifference = 0;
  for (const standard of STANDARD_PAPER_SCALES) {
    const difference = Math.abs(inchesPerFoot - standard.inchesPerFoot) / standard.inchesPerFoot;
    if (nearestEntry === null || difference < smallestDifference) {
      nearestEntry = standard;
      smallestDifference = difference;
    }
  }
  if (nearestEntry === null) {
    // Cannot happen: the table is a non-empty constant. Stated for the type checker and for the reader.
    throw new CoreError('INVALID_ARGUMENT', 'describePaperScale: the table of standard scales is empty');
  }
  // A copy: the caller must not be handed an entry of the shared table.
  const nearest: StandardPaperScale = {
    label: nearestEntry.label,
    kind: nearestEntry.kind,
    inchesPerFoot: nearestEntry.inchesPerFoot,
  };

  const deviationPct = finiteResult(
    ((inchesPerFoot - nearest.inchesPerFoot) / nearest.inchesPerFoot) * 100,
    'describePaperScale: deviationPct',
  );
  const isStandard = Math.abs(deviationPct) <= STANDARD_SCALE_TOLERANCE_PCT;

  let text: string;
  if (isStandard) {
    text = `${APPROXIMATELY} ${nearest.label}`;
  } else {
    if (feetPerPaperInch > MAX_FORMAT_FEET) {
      throw new CoreError(
        'INVALID_ARGUMENT',
        'describePaperScale: the scale is not a standard one and is too small to be written out',
      );
    }
    text = `${APPROXIMATELY} 1" = ${formatDecimalFeet(feetPerPaperInch, 2)} (not a standard scale)`;
  }
  return { inchesPerFoot, nearest, deviationPct, isStandard, text };
}

/**
 * Whether a calibration's baseline is short enough to warn about: true when
 * `distance(cal.a, cal.b) < SHORT_BASELINE_PX` (200 sheet pixels). Exactly
 * 200 px gives false. Only `a` and `b` are read; a degenerate calibration
 * (points closer than 1 px) simply gives true.
 *
 * The warning never blocks: a short baseline magnifies click error, but the
 * user may have no longer dimension to calibrate from.
 *
 * @throws CoreError `NON_FINITE` — a coordinate of `a` or `b` is not finite.
 *
 * @example
 * ```ts
 * calibrationBaselineWarning({ ...cal, a: { x: 0, y: 0 }, b: { x: 199.9, y: 0 } }); // true
 * calibrationBaselineWarning({ ...cal, a: { x: 0, y: 0 }, b: { x: 200, y: 0 } });   // false
 * calibrationBaselineWarning({ ...cal, a: { x: 0, y: 0 }, b: { x: 120, y: 160 } }); // false (exactly 200 px)
 * ```
 */
export function calibrationBaselineWarning(cal: Calibration): boolean {
  requireFinitePoint(cal.a, 'calibrationBaselineWarning: calibration point a');
  requireFinitePoint(cal.b, 'calibrationBaselineWarning: calibration point b');
  // Math.hypot directly rather than distance(): for finite coordinates this
  // function always answers. A baseline too long for a double gives Infinity
  // here, which is "not short".
  return Math.hypot(cal.b.x - cal.a.x, cal.b.y - cal.a.y) < SHORT_BASELINE_PX;
}
