/**
 * Small checks shared by the modules of the core.
 *
 * Internal: `index.ts` exports nothing from this file and no other folder
 * imports it. It holds
 *
 * - the guards for the conventions of `errors.ts` (finite numbers only, no
 *   negative zero), and
 * - the predicates behind the document rules of `model.ts` that more than one
 *   module has to apply. Commands (`commands.ts`) and the project-file reader
 *   (`projectFile.ts`) both call these, so that "what a command refuses" and
 *   "what a file may contain" cannot drift apart.
 *
 * Nothing here knows about paths, messages for the user or Immer.
 */

import { CoreError } from './errors';
import { CALIBRATION_EDGE_SLACK_PX, MIN_SEGMENT_LENGTH_PX, ROTATIONS, SOURCE_KINDS } from './model';
import type { Point, Rotation, SourceKind } from './model';

/** Whether `value` is a number other than `NaN` and `±Infinity`. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Returns `value` if it is a finite number; otherwise throws `NON_FINITE`.
 *
 * @param value - The input to check.
 * @param what - A name for the value, used in the error message only.
 */
export function requireFinite(value: unknown, what: string): number {
  if (!isFiniteNumber(value)) {
    throw new CoreError('NON_FINITE', `${what} must be a finite number, got ${describeValue(value)}`);
  }
  return value;
}

/**
 * Throws `NON_FINITE` unless both coordinates of `point` are finite numbers.
 *
 * @param point - The point to check.
 * @param what - A name for the point, used in the error message only.
 */
export function requireFinitePoint(point: Point, what: string): void {
  if (!isFiniteNumber(point.x) || !isFiniteNumber(point.y)) {
    throw new CoreError(
      'NON_FINITE',
      `${what} must have finite coordinates, got (${describeValue(point.x)}, ${describeValue(point.y)})`,
    );
  }
}

/**
 * For a computed result: throws `NON_FINITE` if the arithmetic overflowed
 * (the value is `±Infinity` or `NaN`), and returns `0` for `-0`.
 *
 * @param value - The computed number.
 * @param what - A name for the result, used in the error message only.
 */
export function finiteResult(value: number, what: string): number {
  if (!Number.isFinite(value)) {
    throw new CoreError('NON_FINITE', `${what} is too large to be represented (the calculation overflowed)`);
  }
  return plusZero(value);
}

/**
 * Turns `-0` into `0` and returns every other number unchanged.
 * (`-0 === 0` is true, so the comparison catches both zeros and the literal
 * that is returned is the positive one.)
 */
export function plusZero(value: number): number {
  return value === 0 ? 0 : value;
}

/** Whether `value` is an object that is neither `null` nor an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether `key` is a string naming an **own** property of `map`. Inherited
 * names such as `'toString'` or `'constructor'` are not keys, and a number is
 * never a key (it would otherwise be converted to text and could match).
 */
export function hasOwnKey(map: object, key: unknown): key is string {
  return typeof key === 'string' && Object.hasOwn(map, key);
}

/** Whether `value` is an integer of at least 1 that a double holds exactly. */
export function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/** Whether `value` is an integer of at least 0 that a double holds exactly. (`-0` counts as 0.) */
export function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Whether `value` is one of the four rotations 0, 90, 180, 270. */
export function isRotation(value: unknown): value is Rotation {
  return (ROTATIONS as readonly unknown[]).includes(value);
}

/** Whether `value` is one of the source kinds (rule V3). */
export function isSourceKind(value: unknown): value is SourceKind {
  return (SOURCE_KINDS as readonly unknown[]).includes(value);
}

/**
 * Whether `value` is a bare file name (rule V3): a non-empty string without
 * `/` or `\` that is neither `.` nor `..`. Such a name cannot point outside
 * the folder it is looked up in.
 */
export function isBareFileName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !value.includes('\\')
  );
}

/** Whether `value` is a string with at least one character that is not white space (rules V2, V4). */
export function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Whether `value` is a page index of a source with `pageCount` pages
 * (rule V4): an integer with `0 <= value < pageCount`.
 */
export function isPageIndex(value: unknown, pageCount: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < pageCount;
}

/**
 * Whether a calibration point lies inside the sheet rectangle enlarged by
 * {@link CALIBRATION_EDGE_SLACK_PX} on every side (rule V5):
 * `-1 <= x <= widthPx + 1` and `-1 <= y <= heightPx + 1`.
 *
 * The coordinates must already be known to be finite.
 */
export function isWithinCalibrationBounds(
  point: Point,
  raster: { readonly widthPx: number; readonly heightPx: number },
): boolean {
  return (
    point.x >= -CALIBRATION_EDGE_SLACK_PX &&
    point.x <= raster.widthPx + CALIBRATION_EDGE_SLACK_PX &&
    point.y >= -CALIBRATION_EDGE_SLACK_PX &&
    point.y <= raster.heightPx + CALIBRATION_EDGE_SLACK_PX
  );
}

/**
 * Whether two consecutive vertices are too close to form a segment (rule V7):
 * `Math.hypot(dx, dy) < MIN_SEGMENT_LENGTH_PX`.
 *
 * The coordinates must already be known to be finite.
 */
export function isSegmentTooShort(a: Point, b: Point): boolean {
  return Math.hypot(b.x - a.x, b.y - a.y) < MIN_SEGMENT_LENGTH_PX;
}

/** A short description of any value for an error message: its type, or the value itself for numbers. */
export function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return 'a string';
  return typeof value === 'object' ? 'an object' : typeof value;
}

/** An id for an error message: quoted if it is text, otherwise what kind of value it is. */
export function describeId(id: unknown): string {
  return typeof id === 'string' ? JSON.stringify(id) : describeValue(id);
}
