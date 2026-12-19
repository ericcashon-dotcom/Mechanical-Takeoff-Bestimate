/**
 * The words of the Calibrate distance dialog (docs/ui-notes.md, "Dialogs and notices";
 * docs/ARCHITECTURE.md sections 5 and 10). Plain functions, unit-tested without a page.
 *
 * Every number here comes from the core: the typed text is read by `parseFeetInches`, the
 * read-back is the `normalized` text it returns (`formatFeetInches` at 1/16 inch), the
 * notes come from `calibrationPrecision` and the totals from `calibrationImpact` and
 * `sheetTotalFt`. Nothing in this file converts or measures, and no length is ever written
 * in decimal feet (owner decision OD1).
 */
import { CoreError, calibrationImpact, calibrationPrecision, formatFeetInches, parseFeetInches, sheetTotalFt } from '../../core/index';
import type { Calibration, Id, Point, ProjectDoc } from '../../core/index';

/** The two clicks as the dialog gets them. */
export interface CalibrationClicks {
  readonly a: Point;
  readonly b: Point;
  readonly aZoom: number;
  readonly bZoom: number;
}

/** What the dialog shows under the field for the text typed so far. */
export type DistanceReading =
  /** The text reads as a distance: `echo` is `= 40'-6"`, `feet` the unrounded value. */
  | { readonly kind: 'ok'; readonly feet: number; readonly echo: string }
  /** Nothing typed yet: what to type. */
  | { readonly kind: 'empty'; readonly message: string }
  /** The text cannot be read, or cannot be used with these two points: why. */
  | { readonly kind: 'refused'; readonly message: string };

/** The read-back of a length that rounds to nothing at 1/16 inch. */
const ZERO_READ_BACK = formatFeetInches(0, { precision: 1 / 16 });

/**
 * For a typed distance so small that its read-back is 0'-0" (0.001, say): a scale cannot be
 * set from a distance the dialog cannot show. `parseFeetInches` itself accepts it (any
 * number above zero is a length); the dialog refuses it.
 */
export const DISTANCE_READS_AS_ZERO = `That distance reads as ${ZERO_READ_BACK}: it is less than 1/32 of an inch. Type the real distance between the two points, for example 40' 6".`;

export function readDistance(text: string): DistanceReading {
  const parsed = parseFeetInches(text);
  if (parsed.ok && parsed.normalized === ZERO_READ_BACK) return { kind: 'refused', message: DISTANCE_READS_AS_ZERO };
  if (parsed.ok) return { kind: 'ok', feet: parsed.feet, echo: `= ${parsed.normalized}` };
  if (parsed.code === 'EMPTY') return { kind: 'empty', message: parsed.message };
  return { kind: 'refused', message: parsed.message };
}

/**
 * A calibration for the core's read-only functions. `calibrationPrecision` reads only the
 * points and the zooms, `calibrationImpact` only the points and the distance; the text and
 * the time are filled in by whoever applies the calibration.
 */
function candidate(clicks: CalibrationClicks, distanceFt: number): Calibration {
  return { a: clicks.a, b: clicks.b, aZoom: clicks.aZoom, bZoom: clicks.bZoom, distanceFt, enteredText: '', calibratedAt: '1970-01-01T00:00:00.000Z' };
}

export const SHORT_BASELINE_NOTE = 'Short baseline — small click errors are magnified. A longer dimension gives a better scale.';
export const POINTS_UNUSABLE = 'These two points cannot be used: they are too close together. Cancel and click two points farther apart.';
/** For two clicks that did not arrive as usable numbers (a fault of the program, not of the clicks). */
export const CLICKS_UNUSABLE = 'These two points cannot be used. Cancel and click the two points again.';
export const DISTANCE_UNUSABLE = 'This distance cannot be used with these two points.';

/** "…can change every length by about 0.9 %." with the estimate to one decimal. */
export function zoomNote(estimatedErrorPct: number): string {
  return `Zoom in closer on each end: at this zoom a one-pixel slip at each end can change every length by about ${estimatedErrorPct.toFixed(1)} %.`;
}

/** The precision note for the two clicks, if any; and whether the points can be used at all. */
export type PrecisionNote =
  | { readonly kind: 'none' }
  | { readonly kind: 'zoomed-out'; readonly text: string; readonly estimatedErrorPct: number }
  | { readonly kind: 'short-baseline'; readonly text: string }
  | { readonly kind: 'unusable'; readonly text: string };

export function precisionNote(clicks: CalibrationClicks): PrecisionNote {
  try {
    const precision = calibrationPrecision(candidate(clicks, 1));
    if (precision.warning === 'zoomed-out') return { kind: 'zoomed-out', text: zoomNote(precision.estimatedErrorPct), estimatedErrorPct: precision.estimatedErrorPct };
    if (precision.warning === 'short-baseline') return { kind: 'short-baseline', text: SHORT_BASELINE_NOTE };
    return { kind: 'none' };
  } catch (err) {
    // No scale can come of these clicks. Points closer than a pixel are said to be too close;
    // anything else (a coordinate or a zoom that is not a usable number) is not blamed on
    // the distance between them.
    const tooClose = err instanceof CoreError && err.code === 'DEGENERATE_CALIBRATION';
    return { kind: 'unusable', text: tooClose ? POINTS_UNUSABLE : CLICKS_UNUSABLE };
  }
}

/** "−2.2 %", "+12.0 %", "no change": how much every length on the sheet changes. */
export function changeText(changePct: number): string {
  if (changePct === 0) return 'no change';
  const size = Math.abs(changePct);
  if (size < 0.05) return changePct > 0 ? 'under 0.1 % longer' : 'under 0.1 % shorter';
  return `${changePct > 0 ? '+' : '\u2212'}${size.toFixed(1)} %`;
}

function runsText(count: number): string {
  return count === 1 ? '1 run' : `${String(count)} runs`;
}

/** What Set scale would change on a sheet that already has runs; null when it has none. */
export interface ImpactWords {
  readonly runCount: number;
  /** Unrounded feet. */
  readonly beforeFt: number;
  /** Unrounded feet; null until the typed text reads as a distance. */
  readonly afterFt: number | null;
  readonly changePct: number | null;
  /** "14 runs on this sheet total 612'-4" now. With this scale they total 598'-10" (−2.2 %)." */
  readonly text: string;
}

/**
 * The before-and-after totals for a sheet that already has runs (the spec's guardrail:
 * the change is shown before it is applied). `distanceFt` is null while the typed text does
 * not read as a distance: then only the total as it is now is shown.
 *
 * @throws whatever the core throws for a calibration that cannot be used.
 */
export function impactWords(doc: ProjectDoc, sheetId: Id, clicks: CalibrationClicks, distanceFt: number | null): ImpactWords | null {
  const sheet = Object.hasOwn(doc.sheets, sheetId) ? doc.sheets[sheetId] : undefined;
  if (sheet === undefined || sheet.calibration === null) return null;
  const now = sheetTotalFt(doc, sheetId);
  // A sheet with runs always has a scale; a total that cannot be worked out is not shown.
  if (now.runCount === 0 || now.totalFt === null) return null;
  const one = now.runCount === 1;
  const first = `${runsText(now.runCount)} on this sheet ${one ? 'totals' : 'total'} ${formatFeetInches(now.totalFt)} now.`;
  if (distanceFt === null) return { runCount: now.runCount, beforeFt: now.totalFt, afterFt: null, changePct: null, text: first };
  const impact = calibrationImpact(doc, sheetId, candidate(clicks, distanceFt));
  const change = impact.changePct !== null ? ` (${changeText(impact.changePct)})` : '';
  const second = `With this scale ${one ? 'it totals' : 'they total'} ${formatFeetInches(impact.afterFt)}${change}.`;
  return { runCount: impact.runCount, beforeFt: impact.beforeFt ?? now.totalFt, afterFt: impact.afterFt, changePct: impact.changePct, text: `${first} ${second}` };
}
