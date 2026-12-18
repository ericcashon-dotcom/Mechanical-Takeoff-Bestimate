/**
 * Scale: from a sheet's calibration to feet per pixel, how precisely the
 * calibration was clicked, and the paper-scale name shown as a sanity check.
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
import { MAX_FORMAT_FEET, formatFeetInches } from './units';
import { MAX_ZOOM } from './view';

/**
 * The two calibration points must be at least this many sheet pixels apart.
 * Closer than this, a calibration is degenerate (`DEGENERATE_CALIBRATION`).
 */
export const MIN_CALIBRATION_BASELINE_PX = 1;

/**
 * A calibration baseline shorter than this many sheet pixels gets a warning
 * (`'short-baseline'` of {@link calibrationPrecision}): a short baseline
 * magnifies click error. It is still allowed.
 */
export const SHORT_BASELINE_PX = 200;

/**
 * The aim error assumed for one calibration click, in CSS pixels: how far
 * from the intended point a careful click lands. Provisional: an engineering
 * choice the owner has not confirmed.
 */
export const CLICK_AIM_ERROR_CSS_PX = 1;

/**
 * A calibration whose estimated click error is above this many percent of
 * its distance gets the `'zoomed-out'` warning of
 * {@link calibrationPrecision} (strictly above: exactly this much does not).
 * Provisional: an engineering choice the owner has not confirmed.
 */
export const CALIBRATION_ERROR_WARN_PCT = 0.25;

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
  /** The line shown to the user, e.g. `≈ 1/8" = 1'-0"` or `≈ 1" = 9'-4" (not a standard scale)`. */
  readonly text: string;
}

/**
 * Feet per sheet pixel for a calibration:
 * `cal.distanceFt / distance(cal.a, cal.b)`, where `distance` is
 * `Math.hypot(b.x - a.x, b.y - a.y)`.
 *
 * Only `a`, `b` and `distanceFt` are read; in particular the result is the
 * same whatever `aZoom` and `bZoom` are. The result is always a finite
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
 *   aZoom: 2, bZoom: 2,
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
 *                    Math.abs(12 / s.inchesPerFoot - feetPerPaperInch * 12);
 *                    on a tie, the entry that comes first in the table
 *                    (so architectural wins over engineering)
 * deviationPct     = (inchesPerFoot - nearest.inchesPerFoot) / nearest.inchesPerFoot * 100
 * isStandard       = Math.abs(deviationPct) <= 2
 * text             = '≈ ' + nearest.label                               when isStandard
 *                  = '≈ 1" = ' + shown + ' (not a standard scale)'      otherwise, where
 * toTheInch        = formatFeetInches(feetPerPaperInch, { precision: 1 })
 * standardItself   = formatFeetInches(1 / nearest.inchesPerFoot, { precision: 1 })
 * shown            = toTheInch                                          when toTheInch !== standardItself
 *                  = formatFeetInches(feetPerPaperInch, { precision: 1 / 16 })   otherwise
 * ```
 *
 * The nearest scale is the one with the smallest relative difference
 * `Math.abs(inchesPerFoot - s.inchesPerFoot) / s.inchesPerFoot`. That
 * quotient equals `Math.abs(1 / s.inchesPerFoot - feetPerPaperInch) /
 * feetPerPaperInch`, and the divisor is the same for every entry, so the
 * comparison is made on the real inches that one paper inch stands for:
 * `12 / s.inchesPerFoot` is an exact whole number for every entry of the
 * table (4 to 384, and 120 to 1,200), which a relative difference is not. A
 * scale exactly half way between two entries is therefore a tie in the
 * arithmetic too, and the first entry of the table gets it: 9 ft, 18 ft and
 * 36 ft to the paper inch are `1/8"`, `1/16"` and `1/32" = 1'-0"`, never an
 * engineering scale.
 *
 * `≈` is U+2248, followed by one space. `formatFeetInches` is the one in
 * `units.ts`: the feet per paper inch are written in feet and inches,
 * rounded to the nearest inch (half an inch away from zero), so the
 * non-standard text reads like `≈ 1" = 9'-4" (not a standard scale)`. One
 * case is written finer. A scale that is more than 2 % off a large standard
 * scale can still round to that scale's own whole inches (4 % off
 * `1" = 1'-0"` is 11.54 in to the paper inch, "1'-0"" to the inch), and the
 * text would name the very scale it says this is not. Exactly then, and only
 * then, the value is written to the nearest 1/16 inch instead
 * (`≈ 1" = 0'-11 9/16" (not a standard scale)`). A scale is never named in
 * decimal feet, in metric units or as a ratio (owner decision OD2).
 * `isStandard` and `deviationPct` are decided on the unrounded numbers; the
 * rounding is in the text only.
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
 * // deviationPct ≈ 7.4114, isStandard: false, text: `≈ 1" = 9'-4" (not a standard scale)`
 *
 * describePaperScale(9 / 300, 300).nearest.label;      // `1/8" = 1'-0"`  (half way to 1" = 10': the first entry)
 * describePaperScale((1 / 1.04) / 300, 300).text;      // `≈ 1" = 0'-11 9/16" (not a standard scale)`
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

  // The nearest standard scale, compared in real inches per paper inch: 12 / inchesPerFoot is an
  // exact whole number for every entry of the table, so a scale half way between two entries is a
  // tie here too (a relative difference of the reciprocals is not: its rounding decided such ties).
  // Only a strictly smaller difference replaces the choice, so on a tie the earlier entry stays.
  const realInchesPerPaperInch = feetPerPaperInch * 12;
  let nearestEntry: StandardPaperScale | null = null;
  let smallestDifference = 0;
  for (const standard of STANDARD_PAPER_SCALES) {
    const difference = Math.abs(12 / standard.inchesPerFoot - realInchesPerPaperInch);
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
    // To the nearest inch, unless that would read exactly like the standard scale this is not.
    const toTheInch = formatFeetInches(feetPerPaperInch, { precision: 1 });
    const standardItself = formatFeetInches(1 / nearest.inchesPerFoot, { precision: 1 });
    const shown =
      toTheInch === standardItself ? formatFeetInches(feetPerPaperInch, { precision: 1 / 16 }) : toTheInch;
    text = `${APPROXIMATELY} 1" = ${shown} (not a standard scale)`;
  }
  return { inchesPerFoot, nearest, deviationPct, isStandard, text };
}

/** The result of {@link calibrationPrecision}. */
export interface CalibrationPrecision {
  /**
   * The share of the calibration distance that the assumed aim error of the
   * two clicks amounts to, in percent. Every length on the sheet may be off
   * by about this much because of how closely the two ends were clicked.
   */
  readonly estimatedErrorPct: number;
  /**
   * `'zoomed-out'` — the estimated error is above
   * {@link CALIBRATION_ERROR_WARN_PCT} and zooming in can bring it down to
   * it: the ends were clicked from too far out for this baseline.
   * `'short-baseline'` — the baseline is shorter than
   * {@link SHORT_BASELINE_PX}, and either the estimate is not above the line
   * or no zoom could bring it there. `null` — neither. A warning never
   * blocks.
   */
  readonly warning: 'zoomed-out' | 'short-baseline' | null;
}

/**
 * How precisely a calibration was clicked: an estimate of the error the two
 * clicks put into the scale, and whether to warn about it.
 *
 * Evaluated exactly as:
 *
 * ```
 * baselinePx        = Math.hypot(b.x - a.x, b.y - a.y)
 * estimatedErrorPct = 100 * CLICK_AIM_ERROR_CSS_PX * (1 / aZoom + 1 / bZoom) / baselinePx
 * bestPossiblePct   = 100 * CLICK_AIM_ERROR_CSS_PX * (1 / MAX_ZOOM + 1 / MAX_ZOOM) / baselinePx
 * warning           = 'short-baseline'  when baselinePx < SHORT_BASELINE_PX
 *                                       and bestPossiblePct > CALIBRATION_ERROR_WARN_PCT
 *                   = 'zoomed-out'      otherwise, when estimatedErrorPct > CALIBRATION_ERROR_WARN_PCT
 *                   = 'short-baseline'  otherwise, when baselinePx < SHORT_BASELINE_PX
 *                   = null              otherwise
 * ```
 *
 * A click is assumed to miss its mark by {@link CLICK_AIM_ERROR_CSS_PX} CSS
 * pixels. At zoom `z` (CSS pixels per sheet pixel) that is `1 / z` sheet
 * pixels, so the two ends together may be off by `1 / aZoom + 1 / bZoom`
 * sheet pixels, which is that share of the baseline.
 *
 * All comparisons are strict: an estimate of exactly 0.25 % gives no
 * `'zoomed-out'`, and a baseline of exactly 200 px gives no
 * `'short-baseline'`. When both reasons apply, the warning names the cure
 * that works. `MAX_ZOOM` (`view.ts`) is the largest zoom there is, so
 * `bestPossiblePct` is the estimate this baseline would get with both ends
 * clicked as closely as the program allows. Where even that is above the
 * line (a baseline under 50 px, with the constants as they are), "zoom in"
 * is advice that cannot be followed to the end and the warning is
 * `'short-baseline'`: use a longer dimension. Otherwise `'zoomed-out'` wins,
 * because zooming in is the cheaper cure. Neither warning blocks: the user
 * may have no longer dimension to calibrate from.
 *
 * Only `a`, `b`, `aZoom` and `bZoom` are read. The zooms never feed a
 * length: `feetPerPixel` does not read them, and nothing here changes a
 * scale.
 *
 * @param cal - A calibration as rule V5 of `model.ts` defines it.
 * @throws CoreError `NON_FINITE` — a coordinate of `a` or `b`, `aZoom` or
 *   `bZoom` is not finite (checked first); or the distance between the
 *   points, or the estimate, overflows.
 * @throws CoreError `INVALID_ARGUMENT` — `aZoom` or `bZoom` is not greater
 *   than 0.
 * @throws CoreError `DEGENERATE_CALIBRATION` — the points are closer than
 *   {@link MIN_CALIBRATION_BASELINE_PX} (`baselinePx < 1`; exactly 1 px is
 *   allowed), as {@link feetPerPixel}. So the function never divides by 0.
 *
 * @example
 * ```ts
 * const at = (zoom: number, px: number) => ({ ...cal, a: { x: 0, y: 0 }, b: { x: px, y: 0 }, aZoom: zoom, bZoom: zoom });
 * calibrationPrecision(at(0.125, 1875)); // { estimatedErrorPct: 0.8533333333333334, warning: 'zoomed-out' }
 * calibrationPrecision(at(1, 1875));     // { estimatedErrorPct: 0.10666666666666667, warning: null }
 * calibrationPrecision(at(16, 150));     // { estimatedErrorPct: 0.08333333333333333, warning: 'short-baseline' }
 * calibrationPrecision(at(1, 800));      // { estimatedErrorPct: 0.25, warning: null }       exactly 0.25 %
 * calibrationPrecision(at(16, 200));     // { estimatedErrorPct: 0.0625, warning: null }     exactly 200 px
 * calibrationPrecision(at(1, 100));      // { estimatedErrorPct: 2, warning: 'zoomed-out' }  both apply; zoom 16 would give 0.125 %
 * calibrationPrecision(at(16, 40));      // { estimatedErrorPct: 0.3125, warning: 'short-baseline' }  no zoom is enough
 * calibrationPrecision(at(1, 0.5));      // throws CoreError DEGENERATE_CALIBRATION
 * calibrationPrecision(at(0, 1875));     // throws CoreError INVALID_ARGUMENT
 * ```
 */
export function calibrationPrecision(cal: Calibration): CalibrationPrecision {
  requireFinitePoint(cal.a, 'calibrationPrecision: calibration point a');
  requireFinitePoint(cal.b, 'calibrationPrecision: calibration point b');
  requireFinite(cal.aZoom, 'calibrationPrecision: aZoom');
  requireFinite(cal.bZoom, 'calibrationPrecision: bZoom');
  if (!(cal.aZoom > 0) || !(cal.bZoom > 0)) {
    throw new CoreError('INVALID_ARGUMENT', 'calibrationPrecision: aZoom and bZoom must be greater than 0');
  }
  // distance() is Math.hypot(b.x - a.x, b.y - a.y), and NON_FINITE if that overflows.
  const baselinePx = distance(cal.a, cal.b);
  if (baselinePx < MIN_CALIBRATION_BASELINE_PX) {
    throw new CoreError(
      'DEGENERATE_CALIBRATION',
      `calibrationPrecision: the calibration points are ${baselinePx} px apart; they must be at least ${MIN_CALIBRATION_BASELINE_PX} px apart`,
    );
  }

  const estimatedErrorPct = finiteResult(
    (100 * CLICK_AIM_ERROR_CSS_PX * (1 / cal.aZoom + 1 / cal.bZoom)) / baselinePx,
    'calibrationPrecision: estimatedErrorPct',
  );
  // What this baseline would get with both ends clicked at the largest zoom there is.
  const bestPossiblePct = (100 * CLICK_AIM_ERROR_CSS_PX * (1 / MAX_ZOOM + 1 / MAX_ZOOM)) / baselinePx;
  const short = baselinePx < SHORT_BASELINE_PX;
  let warning: CalibrationPrecision['warning'] = null;
  if (short && bestPossiblePct > CALIBRATION_ERROR_WARN_PCT) warning = 'short-baseline';
  else if (estimatedErrorPct > CALIBRATION_ERROR_WARN_PCT) warning = 'zoomed-out';
  else if (short) warning = 'short-baseline';
  return { estimatedErrorPct, warning };
}
