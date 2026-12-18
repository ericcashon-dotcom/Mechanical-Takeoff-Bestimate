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
 * Whether every entry of `list` passes `test`, **holes included**: a hole is
 * read as an entry whose value is `undefined` (C104). `Array.prototype.every`
 * skips a hole, so a list of the right kind with an entry missing would pass
 * it and fail later with a `TypeError`.
 */
export function everyEntry<T>(list: readonly unknown[], test: (entry: unknown) => entry is T): list is readonly T[] {
  for (let index = 0; index < list.length; index++) {
    if (!test(list[index])) return false;
  }
  return true;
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
 * The file-name extensions a source of each kind may have (rule V3): lower
 * case, without the dot.
 */
export const SOURCE_FILE_EXTENSIONS: Readonly<Record<SourceKind, readonly string[]>> = {
  pdf: ['pdf'],
  image: ['png', 'jpg'],
  tiff: ['tif'],
};

/**
 * Whether `file` is the file name of the source with the id `id` and the
 * kind `kind` (rule V3): exactly `<id>.<ext>`, where `<ext>` is the
 * lower-case `pdf` for kind `pdf`, `png` or `jpg` for kind `image`, and
 * `tif` for kind `tiff`. The comparison is exact: no other case, nothing
 * before or after.
 *
 * Such a name cannot point outside the folder it is looked up in, cannot
 * name an alternate data stream (`a.pdf:evil`) or a drive (`D:x.pdf`), is
 * never a Windows device name, and never ends in a dot or a space.
 *
 * `id` must already be known to be a well-formed id and `kind` a source
 * kind; anything else gives `false`.
 */
export function isSourceFileName(file: unknown, id: unknown, kind: unknown): file is string {
  if (typeof file !== 'string' || typeof id !== 'string' || !isSourceKind(kind)) return false;
  return SOURCE_FILE_EXTENSIONS[kind].some((extension) => file === `${id}.${extension}`);
}

/** The outward form of a SHA-256 in the document (rule V3): 64 lower-case hexadecimal digits. */
const SHA256_FORM = /^[0-9a-f]{64}$/;

/** Whether `value` is a string of exactly 64 characters from `[0-9a-f]` (rule V3). */
export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_FORM.test(value);
}

/** The largest orientation tag (rule V4): the tag is a 16-bit unsigned number in the file. */
const MAX_ORIENTATION_TAG = 65535;

/** Whether `value` is an orientation tag as rule V4 allows one to be recorded: an integer from 0 to 65535. */
export function isOrientationTag(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_ORIENTATION_TAG;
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
