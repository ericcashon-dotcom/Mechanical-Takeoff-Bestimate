/**
 * The project file: making a new document, writing a project as JSON text,
 * and reading one back with strict validation and step-by-step migration.
 *
 * This module turns objects into text and text into objects. It does no I/O:
 * reading and writing the file on disk is the platform layer's job.
 *
 * ## Valid project file
 *
 * A `ProjectFile` is **valid** when:
 *
 * - **F1** it is an object with exactly the properties `format`,
 *   `schemaVersion`, `appVersion`, `savedAt`, `doc` and `view`;
 * - **F2** `format` is `'pipe-takeoff-project'` and `schemaVersion` is
 *   {@link CURRENT_SCHEMA_VERSION};
 * - **F3** `appVersion` is a string and `savedAt` is a canonical timestamp
 *   (`isIsoTimestamp` in `model.ts`);
 * - **F4** `doc` is a valid document — rules V1 to V10 in `model.ts`;
 * - **F5** `view` has exactly the properties `currentSheetId` and `sheets`;
 *   `currentSheetId` is `null` or a well-formed id; `sheets` is an object
 *   whose keys are well-formed ids and whose values have exactly the
 *   properties `zoom`, `cx` and `cy`, all finite numbers, with `zoom > 0`.
 *   The ids in `view` do **not** have to be ids of existing sheets: the view
 *   block is not part of the undoable document and may be out of step with
 *   it (a deleted sheet's view is kept in case the deletion is undone).
 *   Readers ignore entries for sheets that do not exist.
 *
 * Unknown properties anywhere are an error, not something to skip: a field
 * this version does not understand must never be dropped silently on the
 * next save. A new field always comes with a new schema version.
 *
 * ## Paths in messages
 *
 * A validation problem is reported as `<path>: <problem>`. The path leads
 * from the file's root to the offending value: property names, map keys and
 * array indices joined by dots, e.g. `savedAt`,
 * `doc.sheets.Ab3xK9mQ2pLw.raster.widthPx`, `doc.runs.Ab3xK9mQ2pLw.vertices.1.x`,
 * `view.sheets.Ab3xK9mQ2pLw.zoom`. The wording of `<problem>` is free; tests
 * check the path and the separator `: ` only.
 *
 * | Problem | Path |
 * |---|---|
 * | a property is missing | the path the missing property would have (`doc.info.createdAt`) |
 * | a property the schema does not know | the path of that property (`doc.sheets.<id>.colour`) |
 * | a value of the wrong type, or outside its allowed values | the path of that value |
 * | a map key that is not a well-formed id | the path of the entry (`doc.sheets.<key>`) |
 * | an entity stored under another id than its own | `doc.sources.<key>.id`, `doc.sheets.<key>.id`, `doc.runs.<key>.id` |
 * | a sheet whose source does not exist | `doc.sheets.<id>.source.sourceId` |
 * | a page index outside the source's pages | `doc.sheets.<id>.source.pageIndex` |
 * | a calibration distance that is not greater than 0 | `doc.sheets.<id>.calibration.distanceFt` |
 * | calibration points closer than 1 px (or a scale that rounds to 0) | `doc.sheets.<id>.calibration` |
 * | a calibration point more than 1 px outside the sheet | `doc.sheets.<id>.calibration.a` or `.b` |
 * | an order entry that is not an id of the map, or occurs a second time | `doc.sheetOrder.<index>`, `doc.runOrder.<index>` |
 * | a sheet or run missing from its order list | `doc.sheetOrder`, `doc.runOrder` |
 * | a run on a sheet that does not exist, or is not calibrated | `doc.runs.<id>.sheetId` |
 * | a run with fewer than 2 vertices | `doc.runs.<id>.vertices` |
 * | two consecutive vertices closer than 1e-6 px | `doc.runs.<id>.vertices.<index of the second>` |
 * | an id that was already met earlier in the walk (rule V8) | the later one: `doc.sources.<key>.id`, `doc.sheets.<key>.id`, `doc.runs.<key>.id` or `doc.runs.<id>.vertices.<index>.id` |
 *
 * When a file has several problems, the one reported is the first met when
 * walking the file like this: an object's known properties in the order its
 * interface lists them, each checked completely (itself, then its contents)
 * before the next; then the object's unknown properties; map entries in the
 * order they appear in the text; array elements by index. Rules that relate
 * two places are checked at the later one (`sourceId` when the sheet is
 * visited, the order lists after their maps, a run's `sheetId` after the
 * sheets). Tests should nevertheless give a file one problem at a time.
 */

import type { IdGenerator } from './ids';
import type { Id, IsoTimestamp, ProjectDoc } from './model';

/** The value of `format` that marks a Pipe Takeoff project file. */
export const PROJECT_FILE_FORMAT = 'pipe-takeoff-project';

/**
 * The schema version this program writes, and the newest it can read. Older
 * versions are migrated on reading; newer ones are refused.
 */
export const CURRENT_SCHEMA_VERSION = 1;

/** Where a sheet was left: zoom and the sheet point at the centre of the viewport. Not undoable. */
export interface SheetViewState {
  /** CSS pixels per sheet pixel; greater than 0. */
  readonly zoom: number;
  /** Sheet x at the centre of the viewport. */
  readonly cx: number;
  /** Sheet y at the centre of the viewport. */
  readonly cy: number;
}

/** The saved view state: not part of the undoable document, but saved alongside it. See rule F5. */
export interface ProjectFileView {
  /** The sheet that was open, or `null`. */
  readonly currentSheetId: Id | null;
  /** Per-sheet view state by sheet id. Sheets without an entry open fitted to the window. */
  readonly sheets: Readonly<Record<Id, SheetViewState>>;
}

/** The content of `project.json`. See "Valid project file" at the top of this file. */
export interface ProjectFile {
  readonly format: typeof PROJECT_FILE_FORMAT;
  readonly schemaVersion: typeof CURRENT_SCHEMA_VERSION;
  /** The version of the program that wrote the file. Informational. */
  readonly appVersion: string;
  /** When the file was written. */
  readonly savedAt: IsoTimestamp;
  readonly doc: ProjectDoc;
  readonly view: ProjectFileView;
}

/** What {@link newProjectDoc} needs to know about a new project. A property that is `undefined` counts as absent. */
export interface NewProjectInfo {
  /** Project name. Must not be empty after trimming. */
  readonly name: string;
  /** Job number. Default `''`. */
  readonly jobNumber?: string;
  /** Who is taking the job off. Default `''`. */
  readonly takeoffBy?: string;
  /** Notes. Default `''`. */
  readonly notes?: string;
}

/**
 * Why {@link parseProjectFile} refused a text.
 *
 * - `NOT_JSON` — the text is not JSON at all.
 * - `NOT_A_PROJECT` — it is JSON, but not a Pipe Takeoff project (no or
 *   another `format`).
 * - `NEWER_VERSION` — it was written by a newer version of the program.
 * - `INVALID` — it is a project of a readable version, but breaks a rule;
 *   the message names where.
 */
export type ProjectFileErrorCode = 'NOT_JSON' | 'NOT_A_PROJECT' | 'NEWER_VERSION' | 'INVALID';

/** The result of {@link parseProjectFile}. */
export type ParseProjectFileResult =
  | {
      readonly ok: true;
      /** The valid, current-version project file. Plain objects and arrays, not frozen. */
      readonly file: ProjectFile;
      /**
       * The `schemaVersion` the text had, when it was older than
       * {@link CURRENT_SCHEMA_VERSION} and was migrated. The property is
       * absent (not `undefined`) when no migration ran.
       */
      readonly migratedFrom?: number;
    }
  | {
      readonly ok: false;
      readonly code: ProjectFileErrorCode;
      /**
       * English text for the user and the log. For `INVALID` it has the form
       * `<path>: <problem>`; see "Paths in messages" at the top of this file.
       * For the other codes its wording is free. Never empty.
       */
      readonly message: string;
    };

/**
 * One migration step: upgrades a file from schema version `fromVersion` to
 * `fromVersion + 1`.
 */
export interface Migration {
  /** The schema version this step reads. */
  readonly fromVersion: number;
  /**
   * Upgrades a file. It receives the parsed JSON value, already known to be a
   * (non-array) object whose `format` is right and whose `schemaVersion` is
   * `fromVersion`. It must return the upgraded file as an object whose
   * `schemaVersion` is `fromVersion + 1`; it may modify and return its
   * argument or return a new object. It does not validate: the result is
   * validated after the last step. If it throws, the file is reported as
   * `INVALID`.
   */
  readonly migrate: (file: Record<string, unknown>) => unknown;
}

/**
 * The migration steps of this program, ordered by `fromVersion`. Schema
 * version 1 is the first, so the list is empty; the mechanism exists (and is
 * tested with a made-up version 0) so that the first real change of the
 * format is a matter of adding one entry.
 */
export const migrations: readonly Migration[] = [];

/** Options of {@link parseProjectFile}. A property that is `undefined` counts as absent. */
export interface ParseProjectFileOptions {
  /**
   * The migration steps to use instead of the built-in {@link migrations}.
   * For tests of the migration mechanism; the app does not pass this.
   */
  readonly migrations?: readonly Migration[];
}

/**
 * Makes the document of a new, empty project:
 *
 * ```
 * { id: makeId(),
 *   info: { name: info.name.trim(), jobNumber, takeoffBy, notes, createdAt: nowIso },
 *   sources: {}, sheets: {}, sheetOrder: [], runs: {}, runOrder: [] }
 * ```
 *
 * where `jobNumber`, `takeoffBy` and `notes` are the given strings trimmed,
 * or `''` when not given. The result is a new plain object (not frozen) and
 * is a valid document.
 *
 * The core has neither a clock nor its own randomness: the id comes from
 * `makeId` and the creation time is handed in as text.
 *
 * @param info - Name and, optionally, the other project details.
 * @param makeId - The id generator (`createIdGenerator()` in the app). It is
 *   called exactly once, and only when the other arguments are valid.
 * @param nowIso - The current time as a canonical timestamp, i.e.
 *   `new Date().toISOString()`. A string, not a function.
 * @throws CoreError `INVALID_ARGUMENT` — `info` is not an object; `name` is
 *   not a string; `jobNumber`, `takeoffBy` or `notes` is given and is not a
 *   string; `makeId` is not a function.
 * @throws CoreError `EMPTY_NAME` — `info.name` is empty after trimming.
 * @throws CoreError `INVALID_TIMESTAMP` — `nowIso` is not a canonical
 *   timestamp.
 * @throws CoreError `INVALID_ID` — `makeId` returned something that is not a
 *   well-formed id.
 *
 * @example
 * ```ts
 * newProjectDoc({ name: ' Riverside Clinic ', jobNumber: '24-117' }, () => 'Ab3xK9mQ2pLw', '2026-12-17T20:55:45.000Z');
 * // { id: 'Ab3xK9mQ2pLw',
 * //   info: { name: 'Riverside Clinic', jobNumber: '24-117', takeoffBy: '', notes: '',
 * //           createdAt: '2026-12-17T20:55:45.000Z' },
 * //   sources: {}, sheets: {}, sheetOrder: [], runs: {}, runOrder: [] }
 * newProjectDoc({ name: '  ' }, makeId, nowIso);          // throws CoreError EMPTY_NAME
 * newProjectDoc({ name: 'A' }, makeId, 'yesterday');      // throws CoreError INVALID_TIMESTAMP
 * ```
 */
export function newProjectDoc(info: NewProjectInfo, makeId: IdGenerator, nowIso: IsoTimestamp): ProjectDoc {
  throw new Error('not implemented');
}

/**
 * Writes a project file as text: readable JSON, indented by 2 spaces, ending
 * with one line feed.
 *
 * **Validated first.** The file must be valid (rules F1–F5 above and V1–V10
 * in `model.ts`). An invalid file is not written: the function throws
 * `INVALID_PROJECT_FILE`, with a message of the form `<path>: <problem>` as
 * described at the top of this file. Writing something that could not be
 * read back would only postpone the failure to the day the project is
 * reopened.
 *
 * **Canonical.** The text depends only on the *content* of the file, not on
 * the order in which properties happen to have been added (which changes,
 * for example, when a deleted sheet is brought back by undo). Two files that
 * are deep-equal give the same text, byte for byte. The text is
 * `JSON.stringify(canonical, null, 2) + '\n'`, where `canonical` is a copy
 * of the file with every object's properties in this order:
 *
 * ```
 * file        format, schemaVersion, appVersion, savedAt, doc, view
 * doc         id, info, sources, sheets, sheetOrder, runs, runOrder
 * info        name, jobNumber, takeoffBy, notes, createdAt
 * sources     entries by ascending id
 *   source    id, kind, file, originalName, byteLength, pageCount, importedAt
 * sheets      entries in sheetOrder order
 *   sheet     id, name, source, raster, rotation, calibration
 *   source    sourceId, pageIndex
 *   raster    widthPx, heightPx, pxPerInch, pxPerPoint
 *   calibration   a, b, distanceFt, enteredText, calibratedAt      (or null)
 *   a, b      x, y
 * runs        entries in runOrder order
 *   run       id, sheetId, vertices, props
 *   vertex    id, x, y
 * view        currentSheetId, sheets
 *   sheets    entries by ascending id
 *   entry     zoom, cx, cy
 * ```
 *
 * "Ascending id" is plain string order by UTF-16 code unit, which is what
 * `Array.prototype.sort()` without a comparer does: digits before upper-case
 * before lower-case letters.
 *
 * **Lossless.** Numbers are written with the shortest digits that read back
 * to the same value, so every coordinate survives a round trip exactly:
 * `parseProjectFile(serializeProjectFile(file))` gives `{ ok: true, file }`
 * with a `file` deep-equal to the original, and serializing that again gives
 * the identical text. (One footnote: a `-0` is written as `0`, as JSON does.
 * It is not a reason to refuse a save. Documents made by commands or read
 * from a file never contain one.) Characters outside ASCII are written as
 * they are; the caller encodes the text as UTF-8 without a byte-order mark.
 *
 * The argument is not modified.
 *
 * @throws CoreError `INVALID_PROJECT_FILE` — the file is not valid.
 *
 * @example
 * ```ts
 * const doc = newProjectDoc({ name: 'Riverside Clinic' }, () => 'Ab3xK9mQ2pLw', '2026-12-17T20:55:45.000Z');
 * serializeProjectFile({
 *   format: 'pipe-takeoff-project', schemaVersion: 1, appVersion: '0.1.0',
 *   savedAt: '2026-12-17T21:00:00.000Z', doc, view: { currentSheetId: null, sheets: {} },
 * });
 * // The returned text, between the lines (it ends with one line feed):
 * // {
 * //   "format": "pipe-takeoff-project",
 * //   "schemaVersion": 1,
 * //   "appVersion": "0.1.0",
 * //   "savedAt": "2026-12-17T21:00:00.000Z",
 * //   "doc": {
 * //     "id": "Ab3xK9mQ2pLw",
 * //     "info": {
 * //       "name": "Riverside Clinic",
 * //       "jobNumber": "",
 * //       "takeoffBy": "",
 * //       "notes": "",
 * //       "createdAt": "2026-12-17T20:55:45.000Z"
 * //     },
 * //     "sources": {},
 * //     "sheets": {},
 * //     "sheetOrder": [],
 * //     "runs": {},
 * //     "runOrder": []
 * //   },
 * //   "view": {
 * //     "currentSheetId": null,
 * //     "sheets": {}
 * //   }
 * // }
 * ```
 */
export function serializeProjectFile(file: ProjectFile): string {
  throw new Error('not implemented');
}

/**
 * Reads the text of a project file.
 *
 * Never throws for a string: the result is either a valid, current-version
 * `ProjectFile` or a {@link ProjectFileErrorCode} with a message. The steps,
 * in order:
 *
 * 1. One byte-order mark (U+FEFF) at the very start of the text, if present,
 *    is skipped. (Editors on Windows add one.)
 * 2. The text is parsed as JSON. If that fails: `NOT_JSON`.
 * 3. If the value is not an object (it is `null`, an array, a string ...) or
 *    its `format` is not exactly `'pipe-takeoff-project'`: `NOT_A_PROJECT`.
 * 4. `schemaVersion` must be an integer of at least 0, otherwise `INVALID`
 *    (path `schemaVersion`; this includes a missing one). If it is greater
 *    than {@link CURRENT_SCHEMA_VERSION}: `NEWER_VERSION`, and nothing else
 *    in the file is looked at — a newer file is refused, never opened and
 *    damaged.
 * 5. While the version is lower than the current one, the migration step
 *    whose `fromVersion` equals it is applied (the first such step in the
 *    list). If there is none, or the step throws, or its result is not an
 *    object with `schemaVersion` exactly one higher: `INVALID` (path
 *    `schemaVersion`).
 * 6. The resulting value is validated completely against rules F1–F5 and
 *    V1–V10. The first problem found gives `INVALID` with the message
 *    `<path>: <problem>` (see the top of this file).
 * 7. Success: `{ ok: true, file }`, plus `migratedFrom` (the version the
 *    text had) if step 5 ran at least once. A JSON `-0` anywhere in the
 *    file is returned as `0`.
 *
 * The returned `file` consists of plain objects and arrays holding exactly
 * the properties the types list. It is not frozen (`createDocStore` freezes
 * the document it is given).
 *
 * @param text - The content of the project file.
 * @param options - Optional; only tests pass it. See {@link ParseProjectFileOptions}.
 * @throws CoreError `INVALID_ARGUMENT` — `text` is not a string.
 *
 * @example
 * ```ts
 * const text = serializeProjectFile(file);
 * parseProjectFile(text);                      // { ok: true, file: <deep-equal to file> }
 * parseProjectFile('\uFEFF' + text).ok;        // true
 *
 * parseProjectFile('not json');                // { ok: false, code: 'NOT_JSON', message: ... }
 * parseProjectFile('[]');                      // { ok: false, code: 'NOT_A_PROJECT', ... }
 * parseProjectFile('{"format":"something-else"}');            // NOT_A_PROJECT
 * parseProjectFile(text.replace('"schemaVersion": 1', '"schemaVersion": 2'));  // NEWER_VERSION
 * parseProjectFile(text.replace('"schemaVersion": 1', '"schemaVersion": 0'));  // INVALID, message starts 'schemaVersion: '
 * parseProjectFile(text.replace('"appVersion"', '"appVersoin"'));
 * // INVALID — 'appVersion: ...' (missing) is found before 'appVersoin: ...' (unknown)
 *
 * // a run with a single vertex:
 * // { ok: false, code: 'INVALID', message: 'doc.runs.Ab3xK9mQ2pLw.vertices: needs at least 2 entries' }
 * ```
 *
 * @example Migration (tests)
 * ```ts
 * // a made-up version 0 that called `appVersion` `program`
 * const v0: Migration = {
 *   fromVersion: 0,
 *   migrate: (f) => {
 *     const { program, ...rest } = f;
 *     return { ...rest, appVersion: program, schemaVersion: 1 };
 *   },
 * };
 * parseProjectFile(v0Text, { migrations: [v0] });   // { ok: true, file, migratedFrom: 0 }
 * parseProjectFile(v0Text);                         // INVALID: no migration from version 0
 * ```
 */
export function parseProjectFile(text: string, options?: ParseProjectFileOptions): ParseProjectFileResult {
  throw new Error('not implemented');
}
