/**
 * Typed errors of the pure domain core.
 *
 * Every function in `src/core` is total over its documented domain and throws
 * a {@link CoreError} outside it. Callers and tests identify an error by its
 * stable {@link CoreError.code}; the wording of `message` is for logs and
 * developers and is NOT part of the contract (tests must not assert on it).
 *
 * Two functions report bad *user data* by returning a result object instead of
 * throwing, each with its own small code union: `parseFeetInches`
 * (`ParseErrorCode` in `units.ts`) and `parseProjectFile`
 * (`ProjectFileErrorCode` in `projectFile.ts`). Those codes are not
 * `CoreErrorCode`s.
 *
 * ## Conventions shared by every module
 *
 * 1. **Finite numbers only.** Wherever a parameter (or a field of a parameter)
 *    is a real quantity — a coordinate, a size, a zoom, a factor, feet,
 *    pixels — it must be a finite number: `Number.isFinite(v)` must be true.
 *    Otherwise the function throws `NON_FINITE`. In the math modules
 *    (`units`, `geometry`, `scale`, `view`, `tiles`) this check comes before
 *    every other check the function makes; in `derive` and `commands`, where
 *    something has to be looked up first, the order is not specified
 *    (rule 6). A function also throws `NON_FINITE` instead of returning when
 *    its result (or a field of it) would not be a finite number because the
 *    arithmetic overflowed. No function ever returns `NaN` or `±Infinity`.
 * 2. **Integers, indices and enumerations** (a rotation, a pyramid level, a
 *    tile column, a count of decimal places, a number of quarter turns ...)
 *    are checked by their own rule with their own code, stated on each
 *    function. That rule also covers `NaN` and `±Infinity`.
 * 3. **No negative zero.** No function returns `-0`, neither directly nor
 *    inside a returned object, and no command stores `-0` in the document: a
 *    zero is always `+0`. (`Object.is(-0, 0)` is false, so `-0` would make
 *    two equal results compare as different, and JSON cannot round-trip it.)
 * 4. **Inputs are never modified and never kept.** Functions return new
 *    objects and arrays; they do not mutate their arguments and do not return
 *    or store an argument object itself.
 * 5. **Declared types are assumed** in the pure math modules (`units`,
 *    `geometry`, `scale`, `view`, `tiles`, `derive`): passing something that
 *    is not of the declared TypeScript type (for example `null` for a point)
 *    is outside the contract, except where a function names a code for it.
 *    `commands`, `store` and `projectFile` treat their data as untrusted and
 *    validate types as well.
 * 6. **One violation at a time.** Unless a function documents an order, the
 *    code thrown when an input breaks several rules at once is not specified
 *    (apart from "finite first" in the math modules, rule 1). Tests should
 *    break one rule per case.
 * 7. **Floating point.** Formulas are given in the exact form in which they
 *    are to be evaluated (IEEE-754 doubles). Results documented as exact may
 *    be compared with `===`; everything else should be compared with a
 *    tolerance (a relative 1e-12 is ample).
 * 8. **Options.** An optional property that is present with the value
 *    `undefined` is treated exactly as if it were absent.
 * 9. **Looking something up by id** considers an object's own properties
 *    only (`Object.hasOwn`), never what it inherits. "Is a key of
 *    `doc.sheets`" is false for `'toString'`, `'constructor'` and
 *    `'__proto__'`, which are simply unknown ids.
 */

/**
 * Every code a {@link CoreError} can carry. The list is the single source of
 * truth for {@link CoreErrorCode}; codes are stable and are never reused with
 * a different meaning.
 *
 * | Code | Meaning | Thrown by |
 * |---|---|---|
 * | `NON_FINITE` | A real-valued input is `NaN`, `±Infinity` or not a number, or the result would overflow | every numeric function |
 * | `INVALID_ARGUMENT` | An argument is outside the documented domain and no more specific code applies | many functions; each lists its cases |
 * | `ZERO_LENGTH` | A direction was asked for between two identical points | `bearingDeg`, `turnDeg` |
 * | `EMPTY_INPUT` | A list that must not be empty is empty | `boundsOf` |
 * | `INVALID_ROTATION` | A rotation is not one of 0, 90, 180, 270 | `rotatePoint90`, `unrotatePoint90`, view functions |
 * | `INVALID_SIZE` | A width or height is negative, or is zero where a positive size is required | `rotatePoint90`, `unrotatePoint90`, view functions |
 * | `DEGENERATE_CALIBRATION` | Calibration points closer than 1 px, a distance that is not greater than zero, or a scale that rounds to zero | `feetPerPixel`, `sheetFeetPerPixel`, `calibrationPrecision`, `setCalibration`, `calibrationImpact`, derive functions |
 * | `INVALID_TILE_KEY` | Text is not a canonical tile key | `parseTileKey` |
 * | `TILE_OUT_OF_RANGE` | A level, column or row does not exist in the pyramid | `tileRectLevel`, `tileRectSheet`, `visibleTiles`, `ancestorTile` |
 * | `NO_RANDOM_SOURCE` | No injected random function and no `crypto.getRandomValues` | `createIdGenerator` |
 * | `INVALID_RANDOM` | The injected random function returned something outside [0, 1) | the function returned by `createIdGenerator` |
 * | `INVALID_ID` | An id is not 12 characters of `[0-9A-Za-z]` | commands, `newProjectDoc` |
 * | `DUPLICATE_ID` | An id that must be new is already in use anywhere in the document, or is given twice in one command | `importSheets`, `createRun`, `appendVertex` |
 * | `UNKNOWN_SOURCE` | A sheet refers to a source that does not exist | `importSheets` |
 * | `UNKNOWN_SHEET` | No sheet with that id | sheet commands, `createRun`, derive functions |
 * | `UNKNOWN_RUN` | No run with that id; or, for a total, a run list that is not exactly the runs, each once | run commands, derive functions |
 * | `PAGE_INDEX_OUT_OF_RANGE` | A page index is not an integer in `[0, pageCount)` | `importSheets` |
 * | `INVALID_RASTER_SIZE` | A raster width or height is not a positive integer | `importSheets`, `pyramidInfo`, `levelSize` |
 * | `EMPTY_NAME` | A name is empty after trimming | `importSheets`, `renameSheet`, `updateProjectInfo`, `newProjectDoc` |
 * | `NOT_A_PERMUTATION` | A new sheet order is not a rearrangement of the current one | `reorderSheets` |
 * | `NON_INTEGER_TURNS` | A number of quarter turns is not an integer | `rotateSheet`, `rotateBy` |
 * | `CALIBRATION_OUT_OF_BOUNDS` | A calibration point lies more than 1 px outside the sheet | `setCalibration` |
 * | `SHEET_NOT_CALIBRATED` | The sheet has no calibration (it cannot be drawn on or measured in feet) | `createRun`, `distanceFt`, `runLengthFt`, `segmentLengthsFt` |
 * | `TOO_FEW_VERTICES` | A run needs at least two vertices | `createRun` |
 * | `ZERO_LENGTH_SEGMENT` | Two consecutive vertices are closer than 1e-6 px | `createRun`, `appendVertex` |
 * | `INVALID_TIMESTAMP` | A timestamp is not in the canonical form `YYYY-MM-DDTHH:mm:ss.sssZ` | `importSheets`, `setCalibration`, `newProjectDoc` |
 * | `REENTRANT_DISPATCH` | `dispatch`, `undo` or `redo` was called while one of them was still running | the document store |
 * | `INVALID_PROJECT_FILE` | A project file that breaks the validity rules was about to be written | `serializeProjectFile` |
 * | `INVALID_DOCUMENT` | A command produced a document that breaks the validity rules, or a change that could not be undone exactly; the store refused it | `dispatch` (the validity rules only on a store made with the `validate` option) |
 */
export const CORE_ERROR_CODES = [
  'NON_FINITE',
  'INVALID_ARGUMENT',
  'ZERO_LENGTH',
  'EMPTY_INPUT',
  'INVALID_ROTATION',
  'INVALID_SIZE',
  'DEGENERATE_CALIBRATION',
  'INVALID_TILE_KEY',
  'TILE_OUT_OF_RANGE',
  'NO_RANDOM_SOURCE',
  'INVALID_RANDOM',
  'INVALID_ID',
  'DUPLICATE_ID',
  'UNKNOWN_SOURCE',
  'UNKNOWN_SHEET',
  'UNKNOWN_RUN',
  'PAGE_INDEX_OUT_OF_RANGE',
  'INVALID_RASTER_SIZE',
  'EMPTY_NAME',
  'NOT_A_PERMUTATION',
  'NON_INTEGER_TURNS',
  'CALIBRATION_OUT_OF_BOUNDS',
  'SHEET_NOT_CALIBRATED',
  'TOO_FEW_VERTICES',
  'ZERO_LENGTH_SEGMENT',
  'INVALID_TIMESTAMP',
  'REENTRANT_DISPATCH',
  'INVALID_PROJECT_FILE',
  'INVALID_DOCUMENT',
] as const;

/** The stable string code of a {@link CoreError}: one of {@link CORE_ERROR_CODES}. */
export type CoreErrorCode = (typeof CORE_ERROR_CODES)[number];

/**
 * The one error type thrown by `src/core`.
 *
 * - `code` is the stable, machine-readable reason. Tests assert on it.
 * - `message` is English text for logs and developers. It is never empty; its
 *   wording is not part of the contract. When no message is given it is the
 *   code itself.
 * - `name` is always `'CoreError'`.
 * - It is a real `Error` subclass: `instanceof CoreError` and
 *   `instanceof Error` are both true, and it has a stack trace.
 *
 * @example
 * ```ts
 * try {
 *   bearingDeg({ x: 1, y: 1 }, { x: 1, y: 1 });
 * } catch (e) {
 *   if (e instanceof CoreError && e.code === 'ZERO_LENGTH') {
 *     // the two points coincide
 *   }
 * }
 * ```
 */
export class CoreError extends Error {
  /** The stable reason; see {@link CORE_ERROR_CODES}. */
  readonly code: CoreErrorCode;

  /**
   * @param code - The stable reason.
   * @param message - Optional text for logs. Absent, `undefined` or empty: the
   *   message is the code.
   */
  constructor(code: CoreErrorCode, message?: string) {
    super(message === undefined || message === '' ? code : message);
    this.name = 'CoreError';
    this.code = code;
  }
}
