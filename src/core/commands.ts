/**
 * Commands: every change to the document, as a named, undoable mutation.
 *
 * A command is a small object `{ type, label, apply }` made by one of the
 * factory functions below. The document store (`store.ts`) runs
 * `apply(draft)` on an Immer draft of the document, records the patches for
 * undo and redo, and publishes the new immutable document. There is no other
 * way to change a document.
 *
 * ## Rules every command obeys
 *
 * 1. **Factories check nothing.** A factory never throws, never looks at any
 *    document and never changes anything: it only packages its arguments.
 *    Whatever is wrong with them is reported when the command is applied.
 *    The arguments are read when `apply` runs, so they must not be changed
 *    between making the command and dispatching it.
 * 2. **`apply` checks everything first.** It validates its arguments against
 *    the draft and throws a `CoreError` *before the first mutation*. A thrown
 *    error therefore leaves the document untouched — through the store, and
 *    also when `apply` is called directly on a plain mutable copy.
 * 3. **A valid document stays valid.** Applied to a valid document, a
 *    command either throws or produces a valid document. Commands are
 *    written to keep it so, and the store enforces it: a result that fails
 *    `validateProjectDoc` is refused with `INVALID_DOCUMENT` and never
 *    reaches the saved file.
 * 4. **Nothing of the caller's is kept.** What a command stores are fresh
 *    plain objects holding exactly the documented fields, copied from the
 *    arguments. An argument object is never put into the document (the store
 *    deep-freezes the document, which would freeze the caller's object), and
 *    properties other than the documented ones are ignored, never stored.
 *    (The one exception is the patch of {@link updateProjectInfo}, where an
 *    unknown property is an error.) **Nothing of the draft is kept in a
 *    second place either:** a value taken from the draft is copied, field
 *    by field, before it is stored somewhere else. Putting a draft object
 *    that the same command has changed into a newly built object or array
 *    makes Immer record only half of the change, and undo would then bring
 *    back a wrong document; the store refuses such a change with
 *    `INVALID_DOCUMENT` (`store.ts`, "Undo is exact").
 * 5. **No `-0`.** A coordinate or other number given as `-0` is stored as `0`.
 * 6. **No change, no trace.** When the requested state is what the document
 *    already holds, `apply` assigns nothing, so that the store sees no
 *    change: no history entry, no notification. Each command lists its
 *    "no change" cases. (Immer treats assigning a new but equal array or
 *    object as a change, so `apply` must compare before it assigns.)
 * 7. **Error precedence is not specified.** When arguments break several
 *    rules at once, any one of the corresponding codes may be thrown. Tests
 *    should break one rule per case.
 * 8. **Types are checked too.** Unlike the math modules, commands do not
 *    trust the declared types of their arguments: a value of the wrong type
 *    is reported (`INVALID_ARGUMENT` unless a more specific code is listed).
 * 9. **Ids are looked up among own properties only.** "Is a key of
 *    `doc.sheets`" means `Object.hasOwn(doc.sheets, id)`; inherited names
 *    such as `'toString'` are unknown ids like any other.
 * 10. **An id is new only if nothing in the document has it.** Wherever a
 *    command adds an id, `DUPLICATE_ID` is thrown if that id is already in
 *    use anywhere in the document — as the document's own id or as the id
 *    of any source, sheet, run or vertex (rule V8 in `model.ts`) — or if the
 *    command itself gives the same id twice.
 *
 * `label` is the short action name shown after "Undo" and "Redo" in the
 * interface ("Undo Draw run"). It is fixed per command type, see
 * {@link COMMAND_LABELS}.
 */

import { castDraft, current, isDraft } from 'immer';
import type { Draft } from 'immer';
import {
  describeId,
  describeValue,
  hasOwnKey,
  isNonNegativeSafeInteger,
  isOrientationTag,
  isPageIndex,
  isPositiveSafeInteger,
  isRecord,
  isRotation,
  isSegmentTooShort,
  isSha256Hex,
  isSourceFileName,
  isSourceKind,
  isWithinCalibrationBounds,
  plusZero,
  requireFinite,
} from './checks';
import { CoreError } from './errors';
import { isValidId } from './ids';
import { MIN_SEGMENT_LENGTH_PX, SOURCE_KINDS, isIsoTimestamp } from './model';
import type {
  Calibration,
  Id,
  PdfPageRecord,
  Point,
  ProjectDoc,
  ProjectInfo,
  Run,
  Sheet,
  SheetRaster,
  SheetSourceRef,
  Source,
  Vertex,
} from './model';
import { feetPerPixel } from './scale';

/** The `type` values of the Phase 1 commands, one per factory. */
export const COMMAND_TYPES = [
  'importSheets',
  'renameSheet',
  'reorderSheets',
  'deleteSheets',
  'rotateSheet',
  'setCalibration',
  'createRun',
  'appendVertex',
  'removeLastVertex',
  'deleteRuns',
  'updateProjectInfo',
] as const;

/** The `type` of a Phase 1 command. */
export type CommandType = (typeof COMMAND_TYPES)[number];

/**
 * The `label` of each command type: the action name shown in the Undo and
 * Redo tooltips. A factory's command always carries exactly this label.
 */
export const COMMAND_LABELS: Readonly<Record<CommandType, string>> = {
  importSheets: 'Add sheets',
  renameSheet: 'Rename sheet',
  reorderSheets: 'Reorder sheets',
  deleteSheets: 'Delete sheets',
  rotateSheet: 'Rotate sheet',
  setCalibration: 'Set scale',
  createRun: 'Draw run',
  appendVertex: 'Draw segment',
  removeLastVertex: 'Remove last segment',
  deleteRuns: 'Delete runs',
  updateProjectInfo: 'Edit project info',
};

/**
 * One change to the document.
 *
 * `type` is a plain string so that later phases, and tests, can define
 * commands of their own; the factories in this file use the values of
 * {@link COMMAND_TYPES}.
 */
export interface Command {
  /** What kind of command this is, e.g. `'createRun'`. */
  readonly type: string;
  /** The action name for the Undo / Redo tooltips, e.g. `'Draw run'`. */
  readonly label: string;
  /**
   * Performs the change on a writable draft of the document. Must validate
   * before mutating and throw (normally a `CoreError`) to refuse; must be
   * synchronous. Its return value is ignored.
   */
  readonly apply: (draft: Draft<ProjectDoc>) => void;
}

/**
 * A sheet as handed to {@link importSheets}: a `Sheet` without `rotation`,
 * `calibration` and `nextRunNumber`. A sheet always enters the document
 * unrotated (`rotation: 0`), uncalibrated (`calibration: null`) and with its
 * run numbers starting at 1 (`nextRunNumber: 1`); a calibration can only
 * ever come from {@link setCalibration}, and a run number from
 * {@link createRun}.
 */
export interface NewSheet {
  readonly id: Id;
  /** Display name; stored trimmed; must not be empty after trimming. */
  readonly name: string;
  readonly source: SheetSourceRef;
  readonly raster: SheetRaster;
}

/** The argument of {@link importSheets}. */
export interface ImportSheetsArgs {
  /** New source files. May be empty when the sheets refer to sources already in the document. */
  readonly sources: readonly Source[];
  /** New sheets, in the order they are to appear at the end of the sheet list. */
  readonly sheets: readonly NewSheet[];
}

/**
 * The argument of {@link createRun}. It has no run number: the number comes
 * from the sheet's `nextRunNumber` and is never passed in by the caller.
 */
export interface CreateRunArgs {
  /** The new run's id. */
  readonly id: Id;
  /** The sheet to draw on. It must be calibrated. */
  readonly sheetId: Id;
  /** At least two vertices, in drawing order. */
  readonly vertices: readonly Vertex[];
}

/**
 * The argument of {@link updateProjectInfo}: any of the four editable
 * fields. `createdAt` is not among them; it never changes.
 */
export type ProjectInfoPatch = Partial<Pick<ProjectInfo, 'name' | 'jobNumber' | 'takeoffBy' | 'notes'>>;

/**
 * Adds imported files and their sheets in one undoable step.
 *
 * **Effect.** Every source is added to `doc.sources` (a copy of its eight
 * properties). Every sheet is added to `doc.sheets` as
 * `{ id, name: name.trim(), source: { sourceId, pageIndex }, raster: {
 * widthPx, heightPx, pxPerInch, pxPerPoint, orientationTag,
 * orientationApplied: false, pdfPage }, rotation: 0, calibration: null,
 * nextRunNumber: 1 }` (`pdfPage` a fresh copy `{ view: [4 numbers], rotate,
 * userUnit }`, or `null`) and its id is appended to `doc.sheetOrder`, in the
 * order given. A sheet may refer to a source of this same command or to one
 * already in the document. Sources without sheets are allowed.
 *
 * **No change** when both lists are empty.
 *
 * Command: `type` `'importSheets'`, `label` `'Add sheets'`.
 *
 * @throws CoreError (from `apply`)
 * - `INVALID_ARGUMENT` — `sources` or `sheets` is not an array; a source's
 *   `kind` is not `'pdf'`, `'image'` or `'tiff'`; `file` is not exactly
 *   `<id>.<ext>` with the source's own id and the lower-case extension of
 *   its kind (`pdf`; `png` or `jpg`; `tif`); `originalName` is not a string;
 *   `byteLength` is not a non-negative safe integer; `sha256` is not a string
 *   of exactly 64 characters from `[0-9a-f]`; `pageCount` is not a positive
 *   safe integer; a sheet's `name` is not a string; `pxPerInch` or
 *   `pxPerPoint` is neither `null` nor a number greater than 0;
 *   `orientationTag` is neither `null` nor an integer from 0 to 65535;
 *   `orientationApplied` is not exactly `false`; `pdfPage` is neither `null`
 *   nor an object with exactly the properties `view`, `rotate` and
 *   `userUnit`; `view` is not an array of four numbers; `rotate` is not 0,
 *   90, 180 or 270; `userUnit` is not a number greater than 0; `pdfPage` is
 *   `null` while `pxPerPoint` is not, or the reverse; `orientationTag` is not
 *   `null` while `pdfPage` is not `null`; `pxPerPoint` is `null` on a sheet
 *   of a `pdf` source or given on a sheet of an `image` or `tiff` source; a
 *   PDF page's `pxPerInch` is not exactly `72 × pxPerPoint` (C103).
 * - `INVALID_ID` — a source id or sheet id is not a well-formed id.
 * - `DUPLICATE_ID` — a source id or a sheet id is already in use anywhere
 *   in the document (rule 10 above), or the same id occurs twice among the
 *   ids this command adds (source ids and sheet ids taken together).
 * - `INVALID_TIMESTAMP` — a source's `importedAt` is not a canonical
 *   timestamp.
 * - `EMPTY_NAME` — a sheet's name is empty after trimming.
 * - `UNKNOWN_SOURCE` — a sheet's `source.sourceId` is neither in
 *   `doc.sources` nor among `sources`.
 * - `PAGE_INDEX_OUT_OF_RANGE` — a sheet's `source.pageIndex` is not an
 *   integer with `0 <= pageIndex < pageCount` of its source.
 * - `INVALID_RASTER_SIZE` — `raster.widthPx` or `raster.heightPx` is not a
 *   positive safe integer.
 * - `NON_FINITE` — `pxPerInch`, `pxPerPoint`, a number of `pdfPage.view` or
 *   `pdfPage.userUnit` is `NaN` or `±Infinity`.
 *
 * @example
 * ```ts
 * const raster = {
 *   widthPx: 14400, heightPx: 10800, pxPerInch: 300, pxPerPoint: 300 / 72,
 *   orientationTag: null, orientationApplied: false,
 *   pdfPage: { view: [0, 0, 3456, 2592], rotate: 0, userUnit: 1 },
 * };
 * store.dispatch(importSheets({
 *   sources: [{ id: 'SrcAAAAAAAA1', kind: 'pdf', file: 'SrcAAAAAAAA1.pdf', originalName: 'M-101.pdf',
 *               byteLength: 1048576, sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
 *               pageCount: 2, importedAt: '2026-12-17T20:55:45.000Z' }],
 *   sheets: [
 *     { id: 'ShtAAAAAAAA1', name: ' M-101 ', source: { sourceId: 'SrcAAAAAAAA1', pageIndex: 0 }, raster },
 *     { id: 'ShtAAAAAAAA2', name: 'M-102', source: { sourceId: 'SrcAAAAAAAA1', pageIndex: 1 }, raster },
 *   ],
 * }));
 * // doc.sheets.ShtAAAAAAAA1 is { id, name: 'M-101', source, raster, rotation: 0, calibration: null, nextRunNumber: 1 }
 * // doc.sheetOrder ends with 'ShtAAAAAAAA1', 'ShtAAAAAAAA2'
 * // pageIndex 2 instead of 1 would throw CoreError PAGE_INDEX_OUT_OF_RANGE and change nothing
 * ```
 */
export function importSheets(args: ImportSheetsArgs): Command {
  return makeCommand('importSheets', (draft) => {
    const doc = documentToRead(draft);
    const input: unknown = args;
    if (!isRecord(input)) {
      throw invalidArgument(
        `importSheets: the argument must be an object { sources, sheets }, got ${describeValue(input)}`,
      );
    }
    const sources = requireArray(input.sources, 'importSheets: sources');
    const sheets = requireArray(input.sheets, 'importSheets: sheets');

    // Check everything and build every object to store, before the first mutation.
    const usedIds = idsInUse(doc);
    const newSources = new Map<Id, Source>();
    for (const [index, entry] of sources.entries()) {
      const source = readNewSource(entry, `importSheets: sources[${index}]`, usedIds);
      newSources.set(source.id, source);
    }
    const newSheets: Sheet[] = [];
    for (const [index, entry] of sheets.entries()) {
      newSheets.push(readNewSheet(entry, `importSheets: sheets[${index}]`, usedIds, doc, newSources));
    }

    // Both lists empty: the loops assign nothing (no change, no trace; rule 6).
    for (const source of newSources.values()) draft.sources[source.id] = source;
    for (const sheet of newSheets) {
      // `castDraft` only changes the declared type (the read-only `pdfPage.view` becomes writable in a draft).
      draft.sheets[sheet.id] = castDraft(sheet);
      draft.sheetOrder.push(sheet.id);
    }
  });
}

/**
 * Renames a sheet.
 *
 * **Effect.** `doc.sheets[sheetId].name` becomes `name.trim()` (white space
 * at both ends removed; white space inside is kept).
 *
 * **No change** when the trimmed name equals the current name.
 *
 * Command: `type` `'renameSheet'`, `label` `'Rename sheet'`.
 *
 * @throws CoreError (from `apply`)
 * - `UNKNOWN_SHEET` — `sheetId` is not a key of `doc.sheets`.
 * - `INVALID_ARGUMENT` — `name` is not a string.
 * - `EMPTY_NAME` — `name` is empty after trimming.
 *
 * @example
 * ```ts
 * store.dispatch(renameSheet(sheetId, '  P-101 Level 1 '));  // name becomes 'P-101 Level 1'
 * store.dispatch(renameSheet(sheetId, '   '));               // throws CoreError EMPTY_NAME
 * ```
 */
export function renameSheet(sheetId: Id, name: string): Command {
  return makeCommand('renameSheet', (draft) => {
    const doc = documentToRead(draft);
    const sheet = ownEntry(doc.sheets, sheetId);
    if (sheet === undefined) throw unknownSheet('renameSheet', sheetId);
    if (typeof name !== 'string') {
      throw invalidArgument(`renameSheet: name must be a string, got ${describeValue(name)}`);
    }
    const trimmedName = name.trim();
    if (trimmedName === '') {
      throw new CoreError('EMPTY_NAME', 'renameSheet: the name must not be empty or only white space');
    }
    if (trimmedName === sheet.name) return; // no change, no trace (rule 6)

    writableSheet(draft, sheetId).name = trimmedName;
  });
}

/**
 * Puts the sheets in a new order.
 *
 * **Effect.** `doc.sheetOrder` becomes a copy of `order`.
 *
 * **No change** when `order` lists the sheets in the order they already have.
 *
 * Command: `type` `'reorderSheets'`, `label` `'Reorder sheets'`.
 *
 * @throws CoreError (from `apply`) `NOT_A_PERMUTATION` — `order` is not an
 *   array holding exactly the ids of the current `doc.sheetOrder`, each
 *   exactly once (an id missing, an id twice, an unknown id, a different
 *   length, or not an array of strings at all).
 *
 * @example
 * ```ts
 * // doc.sheetOrder is ['A', 'B', 'C'] (ids shortened for the example)
 * reorderSheets(['C', 'A', 'B']);   // sheetOrder becomes ['C', 'A', 'B']
 * reorderSheets(['A', 'B']);        // apply throws CoreError NOT_A_PERMUTATION
 * reorderSheets(['A', 'B', 'B']);   // apply throws CoreError NOT_A_PERMUTATION
 * ```
 */
export function reorderSheets(order: readonly Id[]): Command {
  return makeCommand('reorderSheets', (draft) => {
    const doc = documentToRead(draft);
    const currentOrder = doc.sheetOrder;
    const requested: unknown = order;
    if (!Array.isArray(requested)) {
      throw new CoreError(
        'NOT_A_PERMUTATION',
        `reorderSheets: order must be an array, got ${describeValue(requested)}`,
      );
    }
    const entries: readonly unknown[] = requested;
    if (entries.length !== currentOrder.length) {
      throw new CoreError(
        'NOT_A_PERMUTATION',
        `reorderSheets: order lists ${entries.length} ids but the document has ${currentOrder.length} sheets`,
      );
    }
    // Same length, every entry a current id, no entry twice: then every current id occurs exactly once.
    const currentIds = new Set(currentOrder);
    const met = new Set<Id>();
    const newOrder: Id[] = [];
    for (const [index, id] of entries.entries()) {
      if (typeof id !== 'string' || !currentIds.has(id)) {
        throw new CoreError('NOT_A_PERMUTATION', `reorderSheets: order[${index}] is not the id of a sheet`);
      }
      if (met.has(id)) {
        throw new CoreError('NOT_A_PERMUTATION', `reorderSheets: order[${index}] repeats the id ${id}`);
      }
      met.add(id);
      newOrder.push(id);
    }
    if (newOrder.every((id, index) => id === currentOrder[index])) return; // no change, no trace (rule 6)

    draft.sheetOrder = newOrder;
  });
}

/**
 * Deletes sheets together with everything drawn on them.
 *
 * **Effect.** Each listed sheet is removed from `doc.sheets` and
 * `doc.sheetOrder`. Every run whose `sheetId` is one of them is removed from
 * `doc.runs` and `doc.runOrder`. The remaining sheets and runs keep their
 * relative order. `doc.sources` is not touched: the source file must still
 * be there if the deletion is undone. An id listed more than once is deleted
 * once.
 *
 * **No change** when the list is empty.
 *
 * Command: `type` `'deleteSheets'`, `label` `'Delete sheets'`.
 *
 * @throws CoreError (from `apply`)
 * - `INVALID_ARGUMENT` — `sheetIds` is not an array.
 * - `UNKNOWN_SHEET` — an id is not a key of `doc.sheets` (nothing is
 *   deleted).
 *
 * @example
 * ```ts
 * // sheet S has runs R1 and R2; sheet T has run R3
 * store.dispatch(deleteSheets([S]));
 * // sheets: T only; sheetOrder: [T]; runs: R3 only; runOrder: [R3]; sources unchanged
 * store.undo();   // S, R1 and R2 are back, in their old places
 * ```
 */
export function deleteSheets(sheetIds: readonly Id[]): Command {
  return makeCommand('deleteSheets', (draft) => {
    const doc = documentToRead(draft);
    const doomedSheetIds = new Set<Id>(); // a set: an id listed twice is deleted once
    for (const id of requireArray(sheetIds, 'deleteSheets: sheetIds')) {
      if (!hasOwnKey(doc.sheets, id)) throw unknownSheet('deleteSheets', id);
      doomedSheetIds.add(id);
    }
    if (doomedSheetIds.size === 0) return; // an empty list: no change, no trace (rule 6)

    const doomedRunIds = new Set<Id>();
    for (const [runId, run] of Object.entries(doc.runs)) {
      if (doomedSheetIds.has(run.sheetId)) doomedRunIds.add(runId);
    }
    const remainingSheetOrder = doc.sheetOrder.filter((id) => !doomedSheetIds.has(id));
    const remainingRunOrder = doc.runOrder.filter((id) => !doomedRunIds.has(id));

    for (const id of doomedSheetIds) delete draft.sheets[id];
    draft.sheetOrder = remainingSheetOrder;
    // The run list is replaced only if it changes: an equal new array would count as a change (rule 6).
    if (doomedRunIds.size > 0) {
      for (const id of doomedRunIds) delete draft.runs[id];
      draft.runOrder = remainingRunOrder;
    }
  });
}

/**
 * Turns a sheet by quarter turns; positive is clockwise as seen on screen.
 * Rotation is a display matter only: no coordinate and no calibration
 * changes.
 *
 * **Effect.** With `k = ((quarterTurns % 4) + 4) % 4`, the sheet's rotation
 * becomes `(rotation + 90 * k) % 360`.
 *
 * **No change** when `quarterTurns` is a multiple of 4 (including 0).
 *
 * Command: `type` `'rotateSheet'`, `label` `'Rotate sheet'`.
 *
 * @throws CoreError (from `apply`)
 * - `UNKNOWN_SHEET` — `sheetId` is not a key of `doc.sheets`.
 * - `NON_INTEGER_TURNS` — `quarterTurns` is not an integer
 *   (`Number.isInteger` is false; this includes `NaN` and `±Infinity`).
 *
 * @example
 * ```ts
 * rotateSheet(sheetId, 1);    // 0 -> 90,  270 -> 0
 * rotateSheet(sheetId, -1);   // 0 -> 270, 90 -> 0
 * rotateSheet(sheetId, 2);    // 90 -> 270
 * rotateSheet(sheetId, 4);    // no change
 * rotateSheet(sheetId, 0.5);  // apply throws CoreError NON_INTEGER_TURNS
 * ```
 */
export function rotateSheet(sheetId: Id, quarterTurns: number): Command {
  return makeCommand('rotateSheet', (draft) => {
    const doc = documentToRead(draft);
    const sheet = ownEntry(doc.sheets, sheetId);
    if (sheet === undefined) throw unknownSheet('rotateSheet', sheetId);
    if (!Number.isInteger(quarterTurns)) {
      throw new CoreError(
        'NON_INTEGER_TURNS',
        `rotateSheet: quarterTurns must be an integer, got ${describeValue(quarterTurns)}`,
      );
    }
    const k = ((quarterTurns % 4) + 4) % 4;
    if (k === 0) return; // whole turns only: no change, no trace (rule 6)

    const rotation = (sheet.rotation + 90 * k) % 360;
    if (!isRotation(rotation)) {
      // Only a document that already breaks rule V4 gets here.
      throw invalidArgument(
        `rotateSheet: the sheet's rotation ${describeValue(sheet.rotation)} is not 0, 90, 180 or 270`,
      );
    }
    writableSheet(draft, sheetId).rotation = rotation;
  });
}

/**
 * Sets a sheet's calibration, or replaces the one it has. (There is no
 * command that removes a calibration; undo is the way back.)
 *
 * **Effect.** `doc.sheets[sheetId].calibration` becomes
 * `{ a: { x, y }, b: { x, y }, aZoom, bZoom, distanceFt, enteredText,
 * calibratedAt }`, copied from the argument. Runs are not touched: their
 * lengths follow, because lengths are always derived from geometry and the
 * current calibration. The two zooms record how closely each end was
 * clicked; they never feed a length.
 *
 * **No change** when the sheet already has a calibration equal in all seven
 * fields. Two calibrations that differ only in a zoom are different, so
 * setting the second is a change.
 *
 * Command: `type` `'setCalibration'`, `label` `'Set scale'`.
 *
 * @throws CoreError (from `apply`)
 * - `UNKNOWN_SHEET` — `sheetId` is not a key of `doc.sheets`.
 * - `NON_FINITE` — a coordinate of `a` or `b`, `aZoom`, `bZoom` or
 *   `distanceFt` is not a finite number.
 * - `DEGENERATE_CALIBRATION` — exactly when `feetPerPixel(calibration)`
 *   (`scale.ts`) would throw it: `distanceFt` is not greater than 0, the
 *   points are closer than 1 px, or the feet-per-pixel quotient rounds to 0.
 * - `CALIBRATION_OUT_OF_BOUNDS` — `a` or `b` lies more than 1 px outside the
 *   sheet rectangle; that is, unless `-1 <= x <= widthPx + 1` and
 *   `-1 <= y <= heightPx + 1` for both points.
 * - `INVALID_ARGUMENT` — `aZoom` or `bZoom` is not greater than 0;
 *   `enteredText` is not a string.
 * - `INVALID_TIMESTAMP` — `calibratedAt` is not a canonical timestamp.
 *
 * @example
 * ```ts
 * // a 14400 × 10800 px sheet; the user clicked the ends of a 40'-6" dimension, zoomed in to 200 %
 * store.dispatch(setCalibration(sheetId, {
 *   a: { x: 1200, y: 800 }, b: { x: 2718.75, y: 800 },   // 1518.75 px apart
 *   aZoom: 2, bZoom: 2,
 *   distanceFt: 40.5, enteredText: `40' 6"`, calibratedAt: '2026-12-17T20:55:45.000Z',
 * }));
 * // sheetFeetPerPixel(sheet) is now 40.5 / 1518.75 = 0.02666666666666667
 * // b: { x: 14401, y: 800 } is still allowed (1 px outside); b: { x: 14402, y: 800 } throws CALIBRATION_OUT_OF_BOUNDS
 * ```
 */
export function setCalibration(sheetId: Id, calibration: Calibration): Command {
  return makeCommand('setCalibration', (draft) => {
    const doc = documentToRead(draft);
    const sheet = ownEntry(doc.sheets, sheetId);
    if (sheet === undefined) throw unknownSheet('setCalibration', sheetId);
    const newCalibration = readCalibration(calibration, sheet.raster);
    if (sheet.calibration !== null && sameCalibration(sheet.calibration, newCalibration)) {
      return; // no change, no trace (rule 6)
    }

    writableSheet(draft, sheetId).calibration = newCalibration;
  });
}

/**
 * Adds a run. This is the first committed segment of a drawn run; later
 * segments are added with {@link appendVertex}.
 *
 * **Effect.** `doc.runs[id]` becomes
 * `{ id, sheetId, number, vertices: [{ id, x, y }, ...], props: null }` (each
 * vertex a fresh copy, in the order given) and `id` is appended to
 * `doc.runOrder`. Vertices may lie anywhere, also outside the sheet
 * rectangle.
 *
 * **Run number.** `number` is the sheet's `nextRunNumber`, and the same
 * command raises `nextRunNumber` by 1. The caller never passes a number. The
 * first run on a sheet is number 1. Deleting runs never lowers the counter
 * (neither `deleteRuns` nor a `removeLastVertex` that deletes its run), so a
 * number is never used twice on a sheet; undo restores run and counter
 * together.
 *
 * The sheet must be calibrated. This is the command-level half of the
 * guardrail "an uncalibrated sheet cannot be drawn on" (the interface also
 * disables the Draw tool).
 *
 * Command: `type` `'createRun'`, `label` `'Draw run'`.
 *
 * @throws CoreError (from `apply`)
 * - `INVALID_ARGUMENT` — `vertices` is not an array; or the sheet's
 *   `nextRunNumber` is already the largest safe integer, so that there is no
 *   number left to count up to (no real project gets there).
 * - `INVALID_ID` — the run id or a vertex id is not a well-formed id.
 * - `DUPLICATE_ID` — the run id or a vertex id is already in use anywhere in
 *   the document (rule 10 above), or the same id occurs twice among the ids
 *   this command adds (the run id and its vertex ids taken together).
 * - `UNKNOWN_SHEET` — `sheetId` is not a key of `doc.sheets`.
 * - `SHEET_NOT_CALIBRATED` — that sheet's `calibration` is `null`.
 * - `TOO_FEW_VERTICES` — fewer than 2 vertices.
 * - `NON_FINITE` — a vertex's `x` or `y` is not a finite number.
 * - `ZERO_LENGTH_SEGMENT` — two consecutive vertices are closer than
 *   `MIN_SEGMENT_LENGTH_PX` (`Math.hypot(dx, dy) < 1e-6`). Vertices that are
 *   not consecutive may coincide.
 *
 * @example
 * ```ts
 * store.dispatch(createRun({
 *   id: 'RunAAAAAAAA1', sheetId,
 *   vertices: [{ id: 'VtxAAAAAAAA1', x: 100, y: 100 }, { id: 'VtxAAAAAAAA2', x: 400, y: 500 }],
 * }));
 * // on a sheet whose nextRunNumber was 1:
 * // doc.runs.RunAAAAAAAA1 is { id: 'RunAAAAAAAA1', sheetId, number: 1, vertices: [...2 vertices], props: null }
 * // doc.sheets[sheetId].nextRunNumber is 2
 * // doc.runOrder ends with 'RunAAAAAAAA1'
 * // on a sheet without calibration the same dispatch throws CoreError SHEET_NOT_CALIBRATED
 * ```
 */
export function createRun(args: CreateRunArgs): Command {
  return makeCommand('createRun', (draft) => {
    const doc = documentToRead(draft);
    const input: unknown = args;
    if (!isRecord(input)) {
      throw invalidArgument(
        `createRun: the argument must be an object { id, sheetId, vertices }, got ${describeValue(input)}`,
      );
    }
    const { id, sheetId } = input;
    const vertices = requireArray(input.vertices, 'createRun: vertices');

    const usedIds = idsInUse(doc);
    claimNewId(usedIds, id, 'createRun: the run id');

    const sheet = ownEntry(doc.sheets, sheetId);
    // (`ownEntry` finds nothing for an id that is not a string; the second test tells the compiler so.)
    if (sheet === undefined || typeof sheetId !== 'string') throw unknownSheet('createRun', sheetId);
    if (sheet.calibration === null) {
      throw new CoreError(
        'SHEET_NOT_CALIBRATED',
        `createRun: sheet ${sheetId} has no scale yet; a run cannot be drawn on an uncalibrated sheet`,
      );
    }

    // The run takes the sheet's next number and the counter goes up by one.
    // Both must stay safe integers (rules V4 and V7).
    const number = sheet.nextRunNumber;
    if (!isPositiveSafeInteger(number) || !Number.isSafeInteger(number + 1)) {
      throw invalidArgument(
        `createRun: sheet ${sheetId} cannot number another run (its nextRunNumber is ${describeValue(number)})`,
      );
    }

    if (vertices.length < 2) {
      throw new CoreError('TOO_FEW_VERTICES', `createRun: a run needs at least 2 vertices, got ${vertices.length}`);
    }
    const newVertices: Vertex[] = [];
    for (const [index, entry] of vertices.entries()) {
      const vertex = readNewVertex(entry, `createRun: vertices[${index}]`, usedIds);
      const previous = newVertices[newVertices.length - 1];
      if (previous !== undefined && isSegmentTooShort(previous, vertex)) {
        throw new CoreError(
          'ZERO_LENGTH_SEGMENT',
          `createRun: vertices[${index}] is closer than ${MIN_SEGMENT_LENGTH_PX} px to the vertex before it`,
        );
      }
      newVertices.push(vertex);
    }

    draft.runs[id] = { id, sheetId, number, vertices: newVertices, props: null };
    draft.runOrder.push(id);
    writableSheet(draft, sheetId).nextRunNumber = number + 1;
  });
}

/**
 * Adds one more vertex — one more segment — to the end of a run.
 *
 * **Effect.** `{ id, x, y }` (a fresh copy) is appended to
 * `doc.runs[runId].vertices`.
 *
 * Command: `type` `'appendVertex'`, `label` `'Draw segment'`.
 *
 * @throws CoreError (from `apply`)
 * - `UNKNOWN_RUN` — `runId` is not a key of `doc.runs`.
 * - `INVALID_ID` — the vertex id is not a well-formed id.
 * - `DUPLICATE_ID` — the vertex id is already in use anywhere in the
 *   document (rule 10 above), for example by another vertex of this run.
 * - `NON_FINITE` — `x` or `y` is not a finite number.
 * - `ZERO_LENGTH_SEGMENT` — the new vertex is closer than
 *   `MIN_SEGMENT_LENGTH_PX` (1e-6 px) to the run's current last vertex.
 *
 * @example
 * ```ts
 * store.dispatch(appendVertex('RunAAAAAAAA1', { id: 'VtxAAAAAAAA3', x: 400, y: 900 }));
 * // the run now has 3 vertices and 2 segments
 * store.dispatch(appendVertex('RunAAAAAAAA1', { id: 'VtxAAAAAAAA4', x: 400, y: 900 }));
 * // throws CoreError ZERO_LENGTH_SEGMENT (same place as the last vertex)
 * ```
 */
export function appendVertex(runId: Id, vertex: Vertex): Command {
  return makeCommand('appendVertex', (draft) => {
    const doc = documentToRead(draft);
    const run = ownEntry(doc.runs, runId);
    if (run === undefined) throw unknownRun('appendVertex', runId);
    const newVertex = readNewVertex(vertex, 'appendVertex: the vertex', idsInUse(doc));
    const last = run.vertices[run.vertices.length - 1];
    if (last !== undefined && isSegmentTooShort(last, newVertex)) {
      throw new CoreError(
        'ZERO_LENGTH_SEGMENT',
        `appendVertex: the vertex is closer than ${MIN_SEGMENT_LENGTH_PX} px to the last vertex of the run`,
      );
    }

    writableRun(draft, runId).vertices.push(newVertex);
  });
}

/**
 * Removes the last vertex — the last segment — of a run: one step back
 * while drawing.
 *
 * **Effect.** If the run has more than 2 vertices, its last vertex is
 * removed. If it has exactly 2, the whole run is deleted (from `doc.runs`
 * and `doc.runOrder`), because a run needs at least one segment. The
 * sheet's `nextRunNumber` is not lowered: the deleted run's number is not
 * used again.
 *
 * Command: `type` `'removeLastVertex'`, `label` `'Remove last segment'`.
 *
 * @throws CoreError (from `apply`) `UNKNOWN_RUN` — `runId` is not a key of
 *   `doc.runs`.
 *
 * @example
 * ```ts
 * // a run with vertices v1, v2, v3
 * store.dispatch(removeLastVertex(runId));   // vertices: v1, v2
 * store.dispatch(removeLastVertex(runId));   // the run is gone
 * store.dispatch(removeLastVertex(runId));   // throws CoreError UNKNOWN_RUN
 * ```
 */
export function removeLastVertex(runId: Id): Command {
  return makeCommand('removeLastVertex', (draft) => {
    const doc = documentToRead(draft);
    const run = ownEntry(doc.runs, runId);
    if (run === undefined) throw unknownRun('removeLastVertex', runId);

    if (run.vertices.length > 2) {
      writableRun(draft, runId).vertices.pop();
      return;
    }
    // Two vertices (never fewer in a valid document): removing one would leave
    // no segment, so the whole run goes.
    const remainingRunOrder = doc.runOrder.filter((id) => id !== runId);
    delete draft.runs[runId];
    draft.runOrder = remainingRunOrder;
  });
}

/**
 * Deletes runs.
 *
 * **Effect.** Each listed run is removed from `doc.runs` and `doc.runOrder`;
 * the remaining runs keep their relative order and their numbers. An id
 * listed more than once is deleted once. No sheet's `nextRunNumber` is
 * lowered: a deleted run's number is not used again.
 *
 * **No change** when the list is empty.
 *
 * Command: `type` `'deleteRuns'`, `label` `'Delete runs'`.
 *
 * @throws CoreError (from `apply`)
 * - `INVALID_ARGUMENT` — `runIds` is not an array.
 * - `UNKNOWN_RUN` — an id is not a key of `doc.runs` (nothing is deleted).
 *
 * @example
 * ```ts
 * // runOrder is [R1, R2, R3]
 * store.dispatch(deleteRuns([R2]));        // runOrder: [R1, R3]
 * store.dispatch(deleteRuns([R1, 'nope'])); // throws CoreError UNKNOWN_RUN; R1 is still there
 * ```
 */
export function deleteRuns(runIds: readonly Id[]): Command {
  return makeCommand('deleteRuns', (draft) => {
    const doc = documentToRead(draft);
    const doomedRunIds = new Set<Id>(); // a set: an id listed twice is deleted once
    for (const id of requireArray(runIds, 'deleteRuns: runIds')) {
      if (!hasOwnKey(doc.runs, id)) throw unknownRun('deleteRuns', id);
      doomedRunIds.add(id);
    }
    if (doomedRunIds.size === 0) return; // an empty list: no change, no trace (rule 6)

    const remainingRunOrder = doc.runOrder.filter((id) => !doomedRunIds.has(id));
    for (const id of doomedRunIds) delete draft.runs[id];
    draft.runOrder = remainingRunOrder;
  });
}

/**
 * Changes project details.
 *
 * **Effect.** For each of `name`, `jobNumber`, `takeoffBy` and `notes` that
 * the patch gives (a property that is absent or `undefined` is skipped), the
 * field of `doc.info` becomes the given string, trimmed at both ends. Fields
 * the patch does not give, and `createdAt`, stay as they are.
 *
 * **No change** when every given value, trimmed, equals what is already
 * stored (and for an empty patch).
 *
 * Command: `type` `'updateProjectInfo'`, `label` `'Edit project info'`.
 *
 * @throws CoreError (from `apply`)
 * - `INVALID_ARGUMENT` — `patch` is not an object; it has a property other
 *   than the four above (a misspelt field must not be dropped silently, and
 *   `createdAt` cannot be changed); or a given value is not a string.
 * - `EMPTY_NAME` — `name` is given and is empty after trimming. (The other
 *   three fields may be empty.)
 *
 * @example
 * ```ts
 * store.dispatch(updateProjectInfo({ jobNumber: ' 24-117 ', notes: '' }));
 * // info.jobNumber is '24-117', info.notes is ''; name, takeoffBy and createdAt unchanged
 * store.dispatch(updateProjectInfo({ name: '  ' }));  // throws CoreError EMPTY_NAME
 * ```
 */
export function updateProjectInfo(patch: ProjectInfoPatch): Command {
  return makeCommand('updateProjectInfo', (draft) => {
    const doc = documentToRead(draft);
    const input: unknown = patch;
    if (!isRecord(input)) {
      throw invalidArgument(`updateProjectInfo: the patch must be an object, got ${describeValue(input)}`);
    }
    // A misspelt field must not be dropped silently, and `createdAt` never changes.
    for (const key of Object.keys(input)) {
      if (!(EDITABLE_INFO_FIELDS as readonly string[]).includes(key)) {
        throw invalidArgument(
          `updateProjectInfo: the patch must not have the property ${JSON.stringify(key)}; ` +
            `only ${EDITABLE_INFO_FIELDS.join(', ')} can be changed`,
        );
      }
    }

    const changes: Array<readonly [field: EditableInfoField, value: string]> = [];
    for (const field of EDITABLE_INFO_FIELDS) {
      const value = input[field];
      if (value === undefined) continue; // not given
      if (typeof value !== 'string') {
        throw invalidArgument(`updateProjectInfo: ${field} must be a string, got ${describeValue(value)}`);
      }
      const trimmed = value.trim();
      if (field === 'name' && trimmed === '') {
        throw new CoreError('EMPTY_NAME', 'updateProjectInfo: the project name must not be empty or only white space');
      }
      if (trimmed !== doc.info[field]) changes.push([field, trimmed]);
    }

    // Nothing differs: nothing is assigned (no change, no trace; rule 6).
    for (const [field, value] of changes) draft.info[field] = value;
  });
}


// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/** The fields of `ProjectInfo` that {@link updateProjectInfo} may change, in the order they are checked. */
const EDITABLE_INFO_FIELDS = ['name', 'jobNumber', 'takeoffBy', 'notes'] as const satisfies ReadonlyArray<
  keyof ProjectInfoPatch
>;

type EditableInfoField = (typeof EDITABLE_INFO_FIELDS)[number];

/** Packages an `apply` function with the fixed `type` and `label` of its factory. */
function makeCommand(type: CommandType, apply: (draft: Draft<ProjectDoc>) => void): Command {
  return { type, label: COMMAND_LABELS[type], apply };
}

/**
 * The document as it is when `apply` starts, as plain data to check the
 * arguments against.
 *
 * `apply` normally receives an Immer draft, but may also be called on a plain
 * mutable copy (rule 2). Reading through a draft makes Immer wrap every object
 * that is touched, which is slow for the checks that look at the whole
 * document (rule 10). `current` gives the plain data behind a draft: for a
 * draft nobody has written to yet that is the store's own document, without
 * any copying; for a draft that was already written to (a command made of
 * several commands) it is a snapshot of the state so far.
 *
 * Every `apply` reads from this and writes to the draft, and finishes reading
 * before its first write, so what it read cannot have gone stale.
 */
function documentToRead(draft: Draft<ProjectDoc>): ProjectDoc {
  return isDraft(draft) ? current(draft) : draft;
}

function invalidArgument(message: string): CoreError {
  return new CoreError('INVALID_ARGUMENT', message);
}

function unknownSheet(commandName: string, sheetId: unknown): CoreError {
  return new CoreError('UNKNOWN_SHEET', `${commandName}: there is no sheet with the id ${describeId(sheetId)}`);
}

function unknownRun(commandName: string, runId: unknown): CoreError {
  return new CoreError('UNKNOWN_RUN', `${commandName}: there is no run with the id ${describeId(runId)}`);
}

/** `value` as a list of entries that are still to be checked; `INVALID_ARGUMENT` if it is not an array. */
function requireArray(value: unknown, what: string): readonly unknown[] {
  if (!Array.isArray(value)) throw invalidArgument(`${what} must be an array, got ${describeValue(value)}`);
  return value;
}

/**
 * The entry stored under `key` among the own properties of `map`, or
 * `undefined` if there is none (rule 9). A `key` that is not a string finds
 * nothing.
 */
function ownEntry<T>(map: Readonly<Record<Id, T>>, key: unknown): T | undefined {
  return hasOwnKey(map, key) ? map[key] : undefined;
}

/**
 * The writable sheet with the id `sheetId`. Only called after the id has been
 * found in the document, so the error cannot happen; the test is there
 * because the compiler cannot know that.
 */
function writableSheet(draft: Draft<ProjectDoc>, sheetId: Id): Draft<Sheet> {
  const sheet = draft.sheets[sheetId];
  if (sheet === undefined) throw unknownSheet('apply', sheetId);
  return sheet;
}

/** The writable run with the id `runId`. As {@link writableSheet}. */
function writableRun(draft: Draft<ProjectDoc>, runId: Id): Draft<Run> {
  const run = draft.runs[runId];
  if (run === undefined) throw unknownRun('apply', runId);
  return run;
}

/**
 * Every id the document uses (rule V8): its own, and those of all its
 * sources, sheets, runs and vertices.
 */
function idsInUse(doc: ProjectDoc): Set<Id> {
  const used = new Set<Id>();
  used.add(doc.id);
  for (const id of Object.keys(doc.sources)) used.add(id);
  for (const id of Object.keys(doc.sheets)) used.add(id);
  for (const [id, run] of Object.entries(doc.runs)) {
    used.add(id);
    for (const vertex of run.vertices) used.add(vertex.id);
  }
  return used;
}

/**
 * Checks an id that a command is about to add, and records it as used
 * (rule 10): `INVALID_ID` unless it is well formed; `DUPLICATE_ID` if it is
 * already in `usedIds`, whether the document has it or this same command
 * claimed it a moment ago.
 */
function claimNewId(usedIds: Set<Id>, id: unknown, what: string): asserts id is Id {
  if (!isValidId(id)) {
    throw new CoreError('INVALID_ID', `${what} must be 12 characters of 0-9, A-Z, a-z, got ${describeId(id)}`);
  }
  if (usedIds.has(id)) {
    throw new CoreError('DUPLICATE_ID', `${what} ${id} is already in use`);
  }
  usedIds.add(id);
}

/** Checks one source handed to {@link importSheets} (rule V3) and returns the copy to store. */
function readNewSource(input: unknown, where: string, usedIds: Set<Id>): Source {
  if (!isRecord(input)) throw invalidArgument(`${where} must be an object, got ${describeValue(input)}`);
  const { id, kind, file, originalName, byteLength, sha256, pageCount, importedAt } = input;

  claimNewId(usedIds, id, `${where}.id`);
  if (!isSourceKind(kind)) {
    throw invalidArgument(`${where}.kind must be one of ${SOURCE_KINDS.join(', ')}, got ${describeValue(kind)}`);
  }
  if (!isSourceFileName(file, id, kind)) {
    throw invalidArgument(
      `${where}.file must be the source's own id, a dot and the extension of its kind ` +
        '(pdf; png or jpg; tif), in lower case',
    );
  }
  if (typeof originalName !== 'string') {
    throw invalidArgument(`${where}.originalName must be a string, got ${describeValue(originalName)}`);
  }
  if (!isNonNegativeSafeInteger(byteLength)) {
    throw invalidArgument(`${where}.byteLength must be an integer of 0 or more, got ${describeValue(byteLength)}`);
  }
  if (!isSha256Hex(sha256)) {
    throw invalidArgument(`${where}.sha256 must be 64 characters of 0-9 and a-f, got ${describeValue(sha256)}`);
  }
  if (!isPositiveSafeInteger(pageCount)) {
    throw invalidArgument(`${where}.pageCount must be an integer of 1 or more, got ${describeValue(pageCount)}`);
  }
  if (!isIsoTimestamp(importedAt)) {
    throw new CoreError('INVALID_TIMESTAMP', `${where}.importedAt must have the form YYYY-MM-DDTHH:mm:ss.sssZ`);
  }

  return { id, kind, file, originalName, byteLength: plusZero(byteLength), sha256, pageCount, importedAt };
}

/**
 * Checks one sheet handed to {@link importSheets} (rule V4) and returns the
 * sheet to store: unrotated, uncalibrated, and with its run numbers starting
 * at 1.
 *
 * @param newSources - The sources this same command adds, by id; a sheet may
 *   show a page of one of them or of a source already in the document.
 */
function readNewSheet(
  input: unknown,
  where: string,
  usedIds: Set<Id>,
  doc: ProjectDoc,
  newSources: ReadonlyMap<Id, Source>,
): Sheet {
  if (!isRecord(input)) throw invalidArgument(`${where} must be an object, got ${describeValue(input)}`);
  const { id, name, source, raster } = input;

  claimNewId(usedIds, id, `${where}.id`);

  if (typeof name !== 'string') throw invalidArgument(`${where}.name must be a string, got ${describeValue(name)}`);
  const trimmedName = name.trim();
  if (trimmedName === '') {
    throw new CoreError('EMPTY_NAME', `${where}.name must not be empty or only white space`);
  }

  if (!isRecord(source)) {
    throw invalidArgument(`${where}.source must be an object { sourceId, pageIndex }, got ${describeValue(source)}`);
  }
  const { sourceId, pageIndex } = source;
  const shownSource =
    typeof sourceId === 'string' ? (newSources.get(sourceId) ?? ownEntry(doc.sources, sourceId)) : undefined;
  if (shownSource === undefined || typeof sourceId !== 'string') {
    throw new CoreError(
      'UNKNOWN_SOURCE',
      `${where}.source.sourceId: there is no source with the id ${describeId(sourceId)}`,
    );
  }
  if (!isPageIndex(pageIndex, shownSource.pageCount)) {
    throw new CoreError(
      'PAGE_INDEX_OUT_OF_RANGE',
      `${where}.source.pageIndex must be an integer from 0 to ${shownSource.pageCount - 1}, ` +
        `got ${describeValue(pageIndex)}`,
    );
  }

  if (!isRecord(raster)) {
    throw invalidArgument(`${where}.raster must be an object, got ${describeValue(raster)}`);
  }
  const { widthPx, heightPx, orientationTag, orientationApplied } = raster;
  if (!isPositiveSafeInteger(widthPx)) {
    throw new CoreError(
      'INVALID_RASTER_SIZE',
      `${where}.raster.widthPx must be an integer of 1 or more, got ${describeValue(widthPx)}`,
    );
  }
  if (!isPositiveSafeInteger(heightPx)) {
    throw new CoreError(
      'INVALID_RASTER_SIZE',
      `${where}.raster.heightPx must be an integer of 1 or more, got ${describeValue(heightPx)}`,
    );
  }

  const pxPerInch = readResolution(raster.pxPerInch, `${where}.raster.pxPerInch`);
  const pxPerPoint = readResolution(raster.pxPerPoint, `${where}.raster.pxPerPoint`);
  if (orientationTag !== null && !isOrientationTag(orientationTag)) {
    throw invalidArgument(
      `${where}.raster.orientationTag must be null or an integer from 0 to 65535, got ${describeValue(orientationTag)}`,
    );
  }
  if (orientationApplied !== false) {
    throw invalidArgument(
      `${where}.raster.orientationApplied must be false, got ${describeValue(orientationApplied)}`,
    );
  }
  const pdfPage = readPdfPage(raster.pdfPage, `${where}.raster.pdfPage`);
  // The ties between the fields (rule V4): a PDF page has both pxPerPoint and
  // pdfPage and no orientation tag; an image has neither of the two.
  if ((pdfPage === null) !== (pxPerPoint === null)) {
    throw invalidArgument(
      `${where}.raster: pdfPage and pxPerPoint must both be null (an image) or both be given (a PDF page)`,
    );
  }
  if (pdfPage !== null && orientationTag !== null) {
    throw invalidArgument(`${where}.raster.orientationTag must be null for a PDF page (pdfPage is given)`);
  }
  // The ties to the source (rule V4, C103): a sheet of a PDF source is a PDF page, a sheet of
  // an image or TIFF source is not, and a PDF page's pxPerInch is exactly 72 x pxPerPoint.
  if ((shownSource.kind === 'pdf') !== (pxPerPoint !== null)) {
    throw invalidArgument(
      shownSource.kind === 'pdf'
        ? `${where}.raster.pxPerPoint must be given for a page of a PDF source`
        : `${where}.raster.pxPerPoint must be null for a sheet of a ${shownSource.kind} source`,
    );
  }
  if (pxPerPoint !== null && pxPerInch !== 72 * pxPerPoint) {
    throw invalidArgument(
      `${where}.raster.pxPerInch must be exactly 72 x pxPerPoint (${describeValue(72 * pxPerPoint)}) for a PDF page, got ${describeValue(pxPerInch)}`,
    );
  }

  return {
    id,
    name: trimmedName,
    source: { sourceId, pageIndex: plusZero(pageIndex) },
    raster: {
      widthPx,
      heightPx,
      pxPerInch,
      pxPerPoint,
      orientationTag: orientationTag === null ? null : plusZero(orientationTag),
      orientationApplied: false,
      pdfPage,
    },
    rotation: 0,
    calibration: null,
    nextRunNumber: 1,
  };
}

/** Checks a `pxPerInch` or `pxPerPoint` (rule V4): `null`, or a finite number greater than 0. */
function readResolution(value: unknown, what: string): number | null {
  if (value === null) return null;
  if (typeof value !== 'number') {
    throw invalidArgument(`${what} must be null or a number greater than 0, got ${describeValue(value)}`);
  }
  if (!Number.isFinite(value)) throw new CoreError('NON_FINITE', `${what} must be a finite number, got ${value}`);
  if (!(value > 0)) throw invalidArgument(`${what} must be greater than 0, got ${value}`);
  return value;
}

/** The properties of a `pdfPage` (rule V4); anything else in it is refused. */
const PDF_PAGE_PROPERTIES: readonly string[] = ['view', 'rotate', 'userUnit'] satisfies ReadonlyArray<
  keyof PdfPageRecord
>;

/**
 * Checks a `raster.pdfPage` handed to {@link importSheets} (rule V4): `null`,
 * or an object with exactly `view` (four finite numbers), `rotate` (0, 90,
 * 180 or 270) and `userUnit` (finite, greater than 0). Returns the copy to
 * store (`-0` as `0`).
 */
function readPdfPage(input: unknown, what: string): PdfPageRecord | null {
  if (input === null) return null;
  if (!isRecord(input)) {
    throw invalidArgument(`${what} must be null or an object { view, rotate, userUnit }, got ${describeValue(input)}`);
  }
  for (const key of Object.keys(input)) {
    if (!PDF_PAGE_PROPERTIES.includes(key)) {
      throw invalidArgument(`${what} must not have the property ${JSON.stringify(key)}`);
    }
  }
  const { view, rotate, userUnit } = input;
  if (!Array.isArray(view) || view.length !== 4) {
    throw invalidArgument(`${what}.view must be an array of four numbers, got ${describeValue(view)}`);
  }
  // Read by index, not with `map`: `map` skips a hole, and a hole is an entry
  // whose value is `undefined`, refused like any entry that is not a number
  // (C104).
  const numbers: readonly unknown[] = view;
  const entry = (index: number): number => {
    const value = numbers[index];
    if (typeof value !== 'number') {
      throw invalidArgument(`${what}.view[${index}] must be a number, got ${describeValue(value)}`);
    }
    return plusZero(requireFinite(value, `${what}.view[${index}]`));
  };
  const x0 = entry(0);
  const y0 = entry(1);
  const x1 = entry(2);
  const y1 = entry(3);
  if (!isRotation(rotate)) {
    throw invalidArgument(`${what}.rotate must be 0, 90, 180 or 270, got ${describeValue(rotate)}`);
  }
  if (typeof userUnit !== 'number') {
    throw invalidArgument(`${what}.userUnit must be a number greater than 0, got ${describeValue(userUnit)}`);
  }
  if (!Number.isFinite(userUnit)) {
    throw new CoreError('NON_FINITE', `${what}.userUnit must be a finite number, got ${userUnit}`);
  }
  if (!(userUnit > 0)) throw invalidArgument(`${what}.userUnit must be greater than 0, got ${userUnit}`);

  // `rotate === 0` is also true for -0, which is stored as 0.
  return { view: [x0, y0, x1, y1], rotate: rotate === 0 ? 0 : rotate, userUnit };
}

/**
 * Checks a calibration handed to {@link setCalibration} against rule V5 and
 * the raster of its sheet, and returns the copy to store.
 */
function readCalibration(input: unknown, raster: SheetRaster): Calibration {
  if (!isRecord(input)) {
    throw invalidArgument(`setCalibration: the calibration must be an object, got ${describeValue(input)}`);
  }
  const a = readCalibrationPoint(input.a, 'a');
  const b = readCalibrationPoint(input.b, 'b');
  const aZoom = readCalibrationZoom(input.aZoom, 'aZoom');
  const bZoom = readCalibrationZoom(input.bZoom, 'bZoom');
  const distanceFt = requireFinite(input.distanceFt, 'setCalibration: distanceFt');
  const { enteredText, calibratedAt } = input;
  if (typeof enteredText !== 'string') {
    throw invalidArgument(`setCalibration: enteredText must be a string, got ${describeValue(enteredText)}`);
  }
  if (!isIsoTimestamp(calibratedAt)) {
    throw new CoreError(
      'INVALID_TIMESTAMP',
      'setCalibration: calibratedAt must have the form YYYY-MM-DDTHH:mm:ss.sssZ',
    );
  }
  const calibration: Calibration = { a, b, aZoom, bZoom, distanceFt, enteredText, calibratedAt };

  // The bounds come before the scale: two points on the sheet are never so
  // far apart that their distance overflows, so `feetPerPixel` below can only
  // report a degenerate calibration.
  for (const [name, point] of [['a', a], ['b', b]] as const) {
    if (!isWithinCalibrationBounds(point, raster)) {
      throw new CoreError(
        'CALIBRATION_OUT_OF_BOUNDS',
        `setCalibration: point ${name} (${point.x}, ${point.y}) lies more than 1 px outside the sheet ` +
          `(${raster.widthPx} x ${raster.heightPx} px)`,
      );
    }
  }
  // DEGENERATE_CALIBRATION exactly when `feetPerPixel` reports it: ask it.
  feetPerPixel(calibration);
  return calibration;
}

/** One end of a calibration: an object with finite `x` and `y`, copied (and `-0` stored as `0`). */
function readCalibrationPoint(input: unknown, name: 'a' | 'b'): Point {
  if (!isRecord(input)) {
    throw invalidArgument(`setCalibration: point ${name} must be an object { x, y }, got ${describeValue(input)}`);
  }
  return {
    x: plusZero(requireFinite(input.x, `setCalibration: ${name}.x`)),
    y: plusZero(requireFinite(input.y, `setCalibration: ${name}.y`)),
  };
}

/**
 * The zoom at which one end of a calibration was clicked (rule V5): finite
 * (`NON_FINITE`) and greater than 0 (`INVALID_ARGUMENT`).
 */
function readCalibrationZoom(input: unknown, name: 'aZoom' | 'bZoom'): number {
  const zoom = requireFinite(input, `setCalibration: ${name}`);
  if (!(zoom > 0)) throw invalidArgument(`setCalibration: ${name} must be greater than 0, got ${zoom}`);
  return zoom;
}

/** Whether two calibrations are equal in all seven fields. */
function sameCalibration(first: Calibration, second: Calibration): boolean {
  return (
    first.a.x === second.a.x &&
    first.a.y === second.a.y &&
    first.b.x === second.b.x &&
    first.b.y === second.b.y &&
    first.aZoom === second.aZoom &&
    first.bZoom === second.bZoom &&
    first.distanceFt === second.distanceFt &&
    first.enteredText === second.enteredText &&
    first.calibratedAt === second.calibratedAt
  );
}

/**
 * Checks one vertex handed to {@link createRun} or {@link appendVertex}: a
 * new id and finite coordinates. Returns the copy to store (`-0` as `0`).
 * How far it is from its neighbour is for the caller to check.
 */
function readNewVertex(input: unknown, where: string, usedIds: Set<Id>): Vertex {
  if (!isRecord(input)) throw invalidArgument(`${where} must be an object { id, x, y }, got ${describeValue(input)}`);
  const { id, x, y } = input;
  claimNewId(usedIds, id, `${where}.id`);
  return {
    id,
    x: plusZero(requireFinite(x, `${where}.x`)),
    y: plusZero(requireFinite(y, `${where}.y`)),
  };
}
