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
 * 3. **A valid document stays valid.** Applied to a valid document (see
 *    "Valid document" in `model.ts`), a command either throws or produces a
 *    valid document. This is what guarantees that anything the app can do
 *    can be saved and reopened.
 * 4. **Nothing of the caller's is kept.** What a command stores are fresh
 *    plain objects holding exactly the documented fields, copied from the
 *    arguments. An argument object is never put into the document (the store
 *    deep-freezes the document, which would freeze the caller's object), and
 *    properties other than the documented ones are ignored, never stored.
 *    (The one exception is the patch of {@link updateProjectInfo}, where an
 *    unknown property is an error.)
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

import type { Draft } from 'immer';
import type { Calibration, Id, ProjectDoc, ProjectInfo, SheetRaster, SheetSourceRef, Source, Vertex } from './model';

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
 * A sheet as handed to {@link importSheets}: a `Sheet` without `rotation` and
 * `calibration`. A sheet always enters the document unrotated (`rotation: 0`)
 * and uncalibrated (`calibration: null`); a calibration can only ever come
 * from {@link setCalibration}.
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

/** The argument of {@link createRun}. */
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
 * **Effect.** Every source is added to `doc.sources` (a copy of its seven
 * fields). Every sheet is added to `doc.sheets` as
 * `{ id, name: name.trim(), source: { sourceId, pageIndex }, raster: {
 * widthPx, heightPx, pxPerInch, pxPerPoint }, rotation: 0, calibration: null }`
 * and its id is appended to `doc.sheetOrder`, in the order given. A sheet may
 * refer to a source of this same command or to one already in the document.
 * Sources without sheets are allowed.
 *
 * **No change** when both lists are empty.
 *
 * Command: `type` `'importSheets'`, `label` `'Add sheets'`.
 *
 * @throws CoreError (from `apply`)
 * - `INVALID_ARGUMENT` — `sources` or `sheets` is not an array; a source's
 *   `kind` is not `'pdf'`, `'image'` or `'tiff'`; `file` is not a bare file
 *   name (a non-empty string without `/` or `\` that is neither `.` nor
 *   `..`); `originalName` is not a string; `byteLength` is not a non-negative
 *   safe integer; `pageCount` is not a positive safe integer; a sheet's
 *   `name` is not a string; `pxPerInch` or `pxPerPoint` is neither `null` nor
 *   a number greater than 0.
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
 * - `NON_FINITE` — `pxPerInch` or `pxPerPoint` is `NaN` or `±Infinity`.
 *
 * @example
 * ```ts
 * store.dispatch(importSheets({
 *   sources: [{ id: 'SrcAAAAAAAA1', kind: 'pdf', file: 'SrcAAAAAAAA1.pdf', originalName: 'M-101.pdf',
 *               byteLength: 1048576, pageCount: 2, importedAt: '2026-12-17T20:55:45.000Z' }],
 *   sheets: [
 *     { id: 'ShtAAAAAAAA1', name: ' M-101 ', source: { sourceId: 'SrcAAAAAAAA1', pageIndex: 0 },
 *       raster: { widthPx: 14400, heightPx: 10800, pxPerInch: 300, pxPerPoint: 300 / 72 } },
 *     { id: 'ShtAAAAAAAA2', name: 'M-102', source: { sourceId: 'SrcAAAAAAAA1', pageIndex: 1 },
 *       raster: { widthPx: 14400, heightPx: 10800, pxPerInch: 300, pxPerPoint: 300 / 72 } },
 *   ],
 * }));
 * // doc.sheets.ShtAAAAAAAA1 is { id, name: 'M-101', source, raster, rotation: 0, calibration: null }
 * // doc.sheetOrder ends with 'ShtAAAAAAAA1', 'ShtAAAAAAAA2'
 * // pageIndex 2 instead of 1 would throw CoreError PAGE_INDEX_OUT_OF_RANGE and change nothing
 * ```
 */
export function importSheets(args: ImportSheetsArgs): Command {
  throw new Error('not implemented');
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
  throw new Error('not implemented');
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
  throw new Error('not implemented');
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
  throw new Error('not implemented');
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
  throw new Error('not implemented');
}

/**
 * Sets a sheet's calibration, or replaces the one it has. (There is no
 * command that removes a calibration; undo is the way back.)
 *
 * **Effect.** `doc.sheets[sheetId].calibration` becomes
 * `{ a: { x, y }, b: { x, y }, distanceFt, enteredText, calibratedAt }`,
 * copied from the argument. Runs are not touched: their lengths follow,
 * because lengths are always derived from geometry and the current
 * calibration.
 *
 * **No change** when the sheet already has a calibration equal in all five
 * fields.
 *
 * Command: `type` `'setCalibration'`, `label` `'Set scale'`.
 *
 * @throws CoreError (from `apply`)
 * - `UNKNOWN_SHEET` — `sheetId` is not a key of `doc.sheets`.
 * - `NON_FINITE` — a coordinate of `a` or `b`, or `distanceFt`, is not a
 *   finite number.
 * - `DEGENERATE_CALIBRATION` — exactly when `feetPerPixel(calibration)`
 *   (`scale.ts`) would throw it: `distanceFt` is not greater than 0, the
 *   points are closer than 1 px, or the feet-per-pixel quotient rounds to 0.
 * - `CALIBRATION_OUT_OF_BOUNDS` — `a` or `b` lies more than 1 px outside the
 *   sheet rectangle; that is, unless `-1 <= x <= widthPx + 1` and
 *   `-1 <= y <= heightPx + 1` for both points.
 * - `INVALID_ARGUMENT` — `enteredText` is not a string.
 * - `INVALID_TIMESTAMP` — `calibratedAt` is not a canonical timestamp.
 *
 * @example
 * ```ts
 * // a 14400 × 10800 px sheet; the user clicked the ends of a 40'-6" dimension
 * store.dispatch(setCalibration(sheetId, {
 *   a: { x: 1200, y: 800 }, b: { x: 2718.75, y: 800 },   // 1518.75 px apart
 *   distanceFt: 40.5, enteredText: `40' 6"`, calibratedAt: '2026-12-17T20:55:45.000Z',
 * }));
 * // sheetFeetPerPixel(sheet) is now 40.5 / 1518.75 = 0.02666666666666667
 * // b: { x: 14401, y: 800 } is still allowed (1 px outside); b: { x: 14402, y: 800 } throws CALIBRATION_OUT_OF_BOUNDS
 * ```
 */
export function setCalibration(sheetId: Id, calibration: Calibration): Command {
  throw new Error('not implemented');
}

/**
 * Adds a run. This is the first committed segment of a drawn run; later
 * segments are added with {@link appendVertex}.
 *
 * **Effect.** `doc.runs[id]` becomes
 * `{ id, sheetId, vertices: [{ id, x, y }, ...], props: null }` (each vertex
 * a fresh copy, in the order given) and `id` is appended to `doc.runOrder`.
 * Vertices may lie anywhere, also outside the sheet rectangle.
 *
 * The sheet must be calibrated. This is the command-level half of the
 * guardrail "an uncalibrated sheet cannot be drawn on" (the interface also
 * disables the Draw tool).
 *
 * Command: `type` `'createRun'`, `label` `'Draw run'`.
 *
 * @throws CoreError (from `apply`)
 * - `INVALID_ARGUMENT` — `vertices` is not an array.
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
 * // doc.runs.RunAAAAAAAA1 is { id: 'RunAAAAAAAA1', sheetId, vertices: [...2 vertices], props: null }
 * // doc.runOrder ends with 'RunAAAAAAAA1'
 * // on a sheet without calibration the same dispatch throws CoreError SHEET_NOT_CALIBRATED
 * ```
 */
export function createRun(args: CreateRunArgs): Command {
  throw new Error('not implemented');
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
  throw new Error('not implemented');
}

/**
 * Removes the last vertex — the last segment — of a run: one step back
 * while drawing.
 *
 * **Effect.** If the run has more than 2 vertices, its last vertex is
 * removed. If it has exactly 2, the whole run is deleted (from `doc.runs`
 * and `doc.runOrder`), because a run needs at least one segment.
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
  throw new Error('not implemented');
}

/**
 * Deletes runs.
 *
 * **Effect.** Each listed run is removed from `doc.runs` and `doc.runOrder`;
 * the remaining runs keep their relative order. An id listed more than once
 * is deleted once.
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
  throw new Error('not implemented');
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
  throw new Error('not implemented');
}
