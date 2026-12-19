/**
 * The project file: making a new document, writing a project as JSON text,
 * reading one back with strict validation and step-by-step migration, and
 * the one check of a document ({@link validateProjectDoc}) that the reader,
 * the writer and the store share.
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
 * | a source `file` that is not its own id with the extension of its kind | `doc.sources.<id>.file` |
 * | a `sha256` that is not 64 lower-case hex digits | `doc.sources.<id>.sha256` |
 * | a sheet whose source does not exist | `doc.sheets.<id>.source.sourceId` |
 * | a page index outside the source's pages | `doc.sheets.<id>.source.pageIndex` |
 * | a `pdfPage.view` that does not have exactly four entries | `doc.sheets.<id>.raster.pdfPage.view` |
 * | an entry of `pdfPage.view` that is not a finite number | `doc.sheets.<id>.raster.pdfPage.view.<index>` |
 * | a hole in an array (`pdfPage.view`, `vertices`, an order list): an entry whose value is `undefined` (C104) | the entry: `<array path>.<index>` |
 * | `pdfPage` given while `pxPerPoint` is `null`, or `null` while it is not | `doc.sheets.<id>.raster.pdfPage` (the later of the two places) |
 * | an `orientationTag` on a PDF page (`pdfPage` is not `null`) | `doc.sheets.<id>.raster.pdfPage` (the later of the two places) |
 * | a calibration zoom that is not greater than 0 | `doc.sheets.<id>.calibration.aZoom` or `.bZoom` |
 * | a calibration distance that is not greater than 0 | `doc.sheets.<id>.calibration.distanceFt` |
 * | calibration points closer than 1 px (or a scale that rounds to 0) | `doc.sheets.<id>.calibration` |
 * | a calibration point more than 1 px outside the sheet | `doc.sheets.<id>.calibration.a` or `.b` |
 * | an order entry that is not an id of the map, or occurs a second time | `doc.sheetOrder.<index>`, `doc.runOrder.<index>` |
 * | a sheet or run missing from its order list | `doc.sheetOrder`, `doc.runOrder` |
 * | a run on a sheet that does not exist, or is not calibrated | `doc.runs.<id>.sheetId` |
 * | a run number at or above its sheet's `nextRunNumber` | `doc.runs.<id>.number` |
 * | a run number that an earlier run of the same sheet has (earlier in the walk) | the later one: `doc.runs.<id>.number` |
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

import {
  SOURCE_FILE_EXTENSIONS,
  describeValue,
  everyEntry,
  isFiniteNumber,
  isNonBlankString,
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
} from './checks';
import { CoreError } from './errors';
import { isValidId } from './ids';
import type { IdGenerator } from './ids';
import { MIN_SEGMENT_LENGTH_PX, SOURCE_KINDS, isIsoTimestamp } from './model';
import type {
  Calibration,
  DocValidationResult,
  Id,
  IsoTimestamp,
  PdfPageRecord,
  Point,
  ProjectDoc,
  ProjectInfo,
  Run,
  Sheet,
  SheetRaster,
  SheetSourceRef,
  Source,
  SourceKind,
  Vertex,
} from './model';
import { feetPerPixel } from './scale';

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
  const input: unknown = info;
  if (!isRecord(input)) {
    throw new CoreError('INVALID_ARGUMENT', `newProjectDoc: info must be an object, got ${describeValue(input)}`);
  }
  const { name } = input;
  if (typeof name !== 'string') {
    throw new CoreError('INVALID_ARGUMENT', `newProjectDoc: info.name must be a string, got ${describeValue(name)}`);
  }
  const jobNumber = optionalInfoText(input.jobNumber, 'jobNumber');
  const takeoffBy = optionalInfoText(input.takeoffBy, 'takeoffBy');
  const notes = optionalInfoText(input.notes, 'notes');
  if (typeof makeId !== 'function') {
    throw new CoreError('INVALID_ARGUMENT', `newProjectDoc: makeId must be a function, got ${describeValue(makeId)}`);
  }
  const trimmedName = name.trim();
  if (trimmedName === '') {
    throw new CoreError('EMPTY_NAME', 'newProjectDoc: the project name must not be empty or only white space');
  }
  if (!isIsoTimestamp(nowIso)) {
    throw new CoreError('INVALID_TIMESTAMP', 'newProjectDoc: nowIso must have the form YYYY-MM-DDTHH:mm:ss.sssZ');
  }

  // Everything else is in order; only now is the id made, exactly once.
  const id: unknown = makeId();
  if (!isValidId(id)) {
    throw new CoreError('INVALID_ID', `newProjectDoc: makeId must return ${WELL_FORMED_ID}, got ${describeValue(id)}`);
  }

  return {
    id,
    info: { name: trimmedName, jobNumber, takeoffBy, notes, createdAt: nowIso },
    sources: {},
    sheets: {},
    sheetOrder: [],
    runs: {},
    runOrder: [],
  };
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
 *   source    id, kind, file, originalName, byteLength, sha256, pageCount, importedAt
 * sheets      entries in sheetOrder order
 *   sheet     id, name, source, raster, rotation, calibration, nextRunNumber
 *   source    sourceId, pageIndex
 *   raster    widthPx, heightPx, pxPerInch, pxPerPoint, orientationTag,
 *             orientationApplied, pdfPage
 *   pdfPage   view, rotate, userUnit                                (or null)
 *   calibration   a, b, aZoom, bZoom, distanceFt, enteredText, calibratedAt   (or null)
 *   a, b      x, y
 * runs        entries in runOrder order
 *   run       id, sheetId, number, vertices, props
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
  let canonical: ProjectFile;
  try {
    const input: unknown = file;
    if (!isRecord(input)) fail('file', `must be an object, is ${describeValue(input)}`);
    canonical = checkFile(input);
  } catch (error) {
    if (error instanceof FileProblem) throw new CoreError('INVALID_PROJECT_FILE', error.message);
    throw error;
  }
  // `canonical` has every property in its fixed place, so the text depends on the content only.
  return JSON.stringify(canonical, null, 2) + '\n';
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
 * 4. `schemaVersion` must be there once and be an integer of at least 0,
 *    otherwise `INVALID` (path `schemaVersion`; this includes a missing one,
 *    and one that the top-level object has twice: which version the file is
 *    would be a guess). If it is greater than
 *    {@link CURRENT_SCHEMA_VERSION}: `NEWER_VERSION`, and nothing else
 *    in the file is looked at — a newer file is refused, never opened and
 *    damaged.
 * 4a. No object of the text may have a property name twice: `INVALID`, with
 *    the path of the first such property in the order of the text
 *    (`doc.sheets.<id>.calibration.distanceFt`, `doc.runs.<id>`, `doc`).
 *    `JSON.parse` keeps the last of two equal names and says nothing, so a
 *    file with two calibration distances, two runs of one id or two
 *    documents would be opened as one of its two readings. The writer never
 *    writes such a text; a file that has one was damaged or edited by hand,
 *    and it is refused rather than guessed at. Names are compared as the
 *    strings they stand for (`"x"` and `"\u0078"` are one name).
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
 * parseProjectFile(text.replace('"distanceFt": 100', '"distanceFt": 100, "distanceFt": 10'));
 * // INVALID — 'doc.sheets.Ab3xK9mQ2pLw.calibration.distanceFt: ...' (there twice)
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
  if (typeof text !== 'string') {
    throw new CoreError('INVALID_ARGUMENT', `parseProjectFile: text must be a string, got ${describeValue(text)}`);
  }
  const steps = migrationsToUse(options);

  // 1. One byte-order mark at the very start is skipped.
  const json = text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text;

  // 2. JSON.
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return refused('NOT_JSON', 'This is not a Pipe Takeoff project file: its content is not JSON.');
  }

  // 3. A project at all?
  if (!isRecord(parsed) || ownProperty(parsed, 'format') !== PROJECT_FILE_FORMAT) {
    return refused('NOT_A_PROJECT', 'This is not a Pipe Takeoff project file.');
  }

  // 4. Which version? (Not a guess: a version that is there twice is no version.)
  const repeated = findRepeatedNames(json);
  if (repeated.versionTwice) {
    return invalid('schemaVersion', 'is in the file twice; which version the file has cannot be told');
  }
  const versionInText = ownProperty(parsed, 'schemaVersion');
  if (typeof versionInText !== 'number' || !Number.isInteger(versionInText) || versionInText < 0) {
    return invalid('schemaVersion', `must be an integer of 0 or more, is ${describeValue(versionInText)}`);
  }
  if (versionInText > CURRENT_SCHEMA_VERSION) {
    // Nothing else in a newer file is looked at.
    return refused(
      'NEWER_VERSION',
      `This project was saved by a newer version of Pipe Takeoff (file version ${versionInText}; ` +
        `this program reads up to version ${CURRENT_SCHEMA_VERSION}). Update the program to open it.`,
    );
  }

  // 4a. A property that is in one object twice: JSON.parse kept the last and dropped the other.
  if (repeated.first !== null) {
    return invalid(
      repeated.first,
      'is in the file twice; the file was damaged or edited by hand, and which of the two is meant cannot be told',
    );
  }

  // 5. Older: one migration step per version.
  let file: Record<string, unknown> = parsed;
  let version = plusZero(versionInText);
  while (version < CURRENT_SCHEMA_VERSION) {
    const from = version;
    const step = steps.find((candidate) => candidate.fromVersion === from);
    if (step === undefined) {
      return invalid('schemaVersion', `is ${from}, and this program cannot convert a file of that version`);
    }
    let migrated: unknown;
    try {
      migrated = step.migrate(file);
    } catch (error) {
      const reason = error instanceof Error && error.message !== '' ? `: ${error.message}` : '';
      return invalid(
        'schemaVersion',
        `is ${from}, and converting the file to version ${from + 1} failed${reason}`,
      );
    }
    if (!isRecord(migrated) || ownProperty(migrated, 'schemaVersion') !== from + 1) {
      return invalid('schemaVersion', `is ${from}, and converting the file did not give version ${from + 1}`);
    }
    file = migrated;
    version = from + 1;
  }

  // 6. and 7. Everything is checked; what is returned is a fresh, canonical copy.
  let checked: ProjectFile;
  try {
    checked = checkFile(file);
  } catch (error) {
    if (error instanceof FileProblem) return { ok: false, code: 'INVALID', message: error.message };
    throw error;
  }
  return versionInText < CURRENT_SCHEMA_VERSION
    ? { ok: true, file: checked, migratedFrom: plusZero(versionInText) }
    : { ok: true, file: checked };
}

/**
 * Checks a document against the one definition of a valid document: rules V1
 * to V10 of `model.ts`. It is exactly the document part of what
 * {@link parseProjectFile} and {@link serializeProjectFile} check (rule F4),
 * done by the same code, so the three can never disagree.
 *
 * The result is `{ ok: true }`, or the first problem met:
 * `{ ok: false, path, problem }`. `path` is the path the same problem has in
 * a project file, so it starts with `doc` (`doc.runs.Ab3xK9mQ2pLw.vertices`,
 * `doc.sheets.Ab3xK9mQ2pLw.raster.widthPx`; see "Paths in messages" at the
 * top of this file, which also gives the order in which the document is
 * walked). A value that is not an object at all has the path `doc`. The
 * wording of `problem` is free. `parseProjectFile` reports the same problem
 * as `INVALID` with the message `<path>: <problem>`.
 *
 * The argument is only read: it is not modified, not frozen and not kept. A
 * `-0` is not a problem. Never throws.
 *
 * This is the function the app hands to `createDocStore` as its `validate`
 * option, so that a command which would leave the document invalid is
 * refused when it is dispatched instead of when the project is saved.
 *
 * @param doc - The value to check; normally a `ProjectDoc`.
 *
 * @example
 * ```ts
 * validateProjectDoc(newProjectDoc({ name: 'Riverside Clinic' }, makeId, nowIso));   // { ok: true }
 * validateProjectDoc({ ...doc, runOrder: [] });   // with one run R in doc.runs:
 * // { ok: false, path: 'doc.runOrder', problem: 'does not list the run "R..."' }
 * validateProjectDoc(null);                       // { ok: false, path: 'doc', problem: 'must be an object, is null' }
 * ```
 */
export function validateProjectDoc(doc: unknown): DocValidationResult {
  try {
    if (!isRecord(doc)) fail(DOC_PATH, `must be an object, is ${describeValue(doc)}`);
    checkDoc(doc, DOC_PATH);
  } catch (error) {
    if (error instanceof FileProblem) return { ok: false, path: error.path, problem: error.problem };
    throw error;
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Private helpers: arguments and results
// ---------------------------------------------------------------------------

/** The path of the document inside a project file; {@link validateProjectDoc} reports its paths from here too. */
const DOC_PATH = 'doc';

/** U+FEFF, which some Windows editors put at the start of a text file. */
const BYTE_ORDER_MARK = '\uFEFF';

/** How a message describes what an id has to look like. */
const WELL_FORMED_ID = 'a well-formed id (12 characters of 0-9, A-Z, a-z)';

/** `jobNumber`, `takeoffBy` or `notes` of {@link newProjectDoc}: trimmed, or `''` when not given. */
function optionalInfoText(value: unknown, name: string): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') {
    throw new CoreError(
      'INVALID_ARGUMENT',
      `newProjectDoc: info.${name} must be a string if it is given, got ${describeValue(value)}`,
    );
  }
  return value.trim();
}

/** The migration steps a call of {@link parseProjectFile} uses: the given ones, or the built-in list. */
function migrationsToUse(options: unknown): readonly Migration[] {
  if (options === undefined) return migrations;
  if (!isRecord(options)) {
    throw new CoreError(
      'INVALID_ARGUMENT',
      `parseProjectFile: the options must be an object, got ${describeValue(options)}`,
    );
  }
  const given: unknown = options.migrations;
  if (given === undefined) return migrations;
  if (!Array.isArray(given)) {
    throw new CoreError(
      'INVALID_ARGUMENT',
      `parseProjectFile: options.migrations must be an array, got ${describeValue(given)}`,
    );
  }
  const steps: readonly unknown[] = given;
  if (!everyEntry(steps, isMigration)) {
    throw new CoreError(
      'INVALID_ARGUMENT',
      'parseProjectFile: every migration must be an object with a number fromVersion and a function migrate',
    );
  }
  return steps;
}

function isMigration(value: unknown): value is Migration {
  return isRecord(value) && typeof value.fromVersion === 'number' && typeof value.migrate === 'function';
}

/** The own property `key` of `object`, or `undefined` if it has none. */
function ownProperty(object: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

/** What {@link findRepeatedNames} found in a JSON text. */
interface RepeatedNames {
  /**
   * The path of the first property, in the order of the text, whose name its
   * object already has; `null` when no object has a name twice.
   */
  readonly first: string | null;
  /** Whether the top-level object has the name `schemaVersion` more than once. */
  readonly versionTwice: boolean;
}

/**
 * Looks for an object that has one property name twice, which `JSON.parse`
 * does not report (it keeps the last). `json` must be a text that
 * `JSON.parse` accepted: the scan relies on it being well-formed, and only
 * tells strings, brackets and commas apart.
 *
 * Names are compared as the strings they stand for, so `"x"` and `"\u0078"`
 * are the same name. The scan keeps its own stack, so it goes as deep as the
 * text does without using the call stack.
 */
function findRepeatedNames(json: string): RepeatedNames {
  const QUOTE = 0x22;
  const BACKSLASH = 0x5c;
  // One entry per object or array that is open at this point of the text:
  // for an object the names it has so far, for an array `null`;
  const namesOf: (Set<string> | null)[] = [];
  // and where the scan is in it: the name of the property being read, or the index of the element.
  const place: (string | number)[] = [];
  let expectName = false;
  let first: string | null = null;
  let versionTwice = false;

  for (let i = 0; i < json.length; i += 1) {
    switch (json.charCodeAt(i)) {
      case 0x7b: // {
        namesOf.push(new Set());
        place.push('');
        expectName = true;
        break;
      case 0x5b: // [
        namesOf.push(null);
        place.push(0);
        expectName = false;
        break;
      case 0x7d: // }
      case 0x5d: // ]
        namesOf.pop();
        place.pop();
        expectName = false;
        break;
      case 0x2c: {
        // , : the next element of an array, or the next property of an object
        const depth = namesOf.length - 1;
        const index = place[depth];
        if (typeof index === 'number') place[depth] = index + 1;
        else expectName = true;
        break;
      }
      case QUOTE: {
        const start = i;
        let hasEscape = false;
        i += 1;
        while (i < json.length && json.charCodeAt(i) !== QUOTE) {
          if (json.charCodeAt(i) === BACKSLASH) {
            hasEscape = true;
            i += 1; // the character after a backslash is never the end of the string
          }
          i += 1;
        }
        if (!expectName) break; // a string that is a value
        expectName = false;
        const name = hasEscape ? String(JSON.parse(json.slice(start, i + 1))) : json.slice(start + 1, i);
        const depth = namesOf.length - 1;
        const names = namesOf[depth];
        if (names === null || names === undefined) break; // cannot happen in well-formed JSON
        if (names.has(name)) {
          if (depth === 0 && name === 'schemaVersion') versionTwice = true;
          if (first === null) first = [...place.slice(0, depth), name].join('.');
        } else {
          names.add(name);
        }
        place[depth] = name;
        break;
      }
      default:
        break; // white space, a colon, a number, true, false, null
    }
  }
  return { first, versionTwice };
}

/** The result of {@link parseProjectFile} for a text that is no project this program can open. */
function refused(code: ProjectFileErrorCode, message: string): ParseProjectFileResult {
  return { ok: false, code, message };
}

/** The `INVALID` result of {@link parseProjectFile}: `<path>: <problem>`. */
function invalid(path: string, problem: string): ParseProjectFileResult {
  return { ok: false, code: 'INVALID', message: `${path}: ${problem}` };
}

// ---------------------------------------------------------------------------
// Private helpers: the one check of a project file
//
// `checkFile` walks a value in the order described at the top of this file
// and stops at the first problem by throwing a `FileProblem`, which never
// leaves this module: `parseProjectFile` turns it into an `INVALID` result,
// `serializeProjectFile` into an `INVALID_PROJECT_FILE` error, and
// `validateProjectDoc` (which runs `checkDoc`, the document part) into its
// `{ ok: false, path, problem }`. Reading, writing and the store's check
// therefore apply the same rules.
//
// What the `check...` functions return is a new copy of what they checked:
// plain objects and arrays holding exactly the properties of the types, with
// the properties and the map entries in the canonical order of
// `serializeProjectFile`, and with `0` for any `-0`. Nothing of the input is
// kept and the input is not modified.
// ---------------------------------------------------------------------------

/** The first problem found in a project file: where it is, and what it is. */
class FileProblem extends Error {
  /** Leads from the root of the file to the offending value. */
  readonly path: string;
  /** What is wrong with that value; free wording. */
  readonly problem: string;

  /** The message is `<path>: <problem>`. */
  constructor(path: string, problem: string) {
    super(`${path}: ${problem}`);
    this.name = 'FileProblem';
    this.path = path;
    this.problem = problem;
  }
}

/** Reports a problem. Never returns. */
function fail(path: string, problem: string): never {
  throw new FileProblem(path, problem);
}

/** The path of the property, map entry or array element `key` of the value at `parentPath`. */
function at(parentPath: string, key: string | number): string {
  return parentPath === '' ? String(key) : `${parentPath}.${key}`;
}

/** Any object of a project file before it has been checked. */
type Unchecked = Readonly<Record<string, unknown>>;

/**
 * The names of the properties of `T`. The argument has one entry per
 * property, and the compiler refuses it if a property of `T` is missing or a
 * name is not a property of `T`; so these lists cannot fall out of step with
 * the types they describe.
 */
function propertyNames<T>(names: Readonly<Record<keyof T, true>>): readonly string[] {
  return Object.keys(names);
}

const FILE_PROPERTIES = propertyNames<ProjectFile>({
  format: true,
  schemaVersion: true,
  appVersion: true,
  savedAt: true,
  doc: true,
  view: true,
});
const DOC_PROPERTIES = propertyNames<ProjectDoc>({
  id: true,
  info: true,
  sources: true,
  sheets: true,
  sheetOrder: true,
  runs: true,
  runOrder: true,
});
const INFO_PROPERTIES = propertyNames<ProjectInfo>({
  name: true,
  jobNumber: true,
  takeoffBy: true,
  notes: true,
  createdAt: true,
});
const SOURCE_PROPERTIES = propertyNames<Source>({
  id: true,
  kind: true,
  file: true,
  originalName: true,
  byteLength: true,
  sha256: true,
  pageCount: true,
  importedAt: true,
});
const SHEET_PROPERTIES = propertyNames<Sheet>({
  id: true,
  name: true,
  source: true,
  raster: true,
  rotation: true,
  calibration: true,
  nextRunNumber: true,
});
const SHEET_SOURCE_PROPERTIES = propertyNames<SheetSourceRef>({ sourceId: true, pageIndex: true });
const RASTER_PROPERTIES = propertyNames<SheetRaster>({
  widthPx: true,
  heightPx: true,
  pxPerInch: true,
  pxPerPoint: true,
  orientationTag: true,
  orientationApplied: true,
  pdfPage: true,
});
const PDF_PAGE_PROPERTIES = propertyNames<PdfPageRecord>({ view: true, rotate: true, userUnit: true });
const CALIBRATION_PROPERTIES = propertyNames<Calibration>({
  a: true,
  b: true,
  aZoom: true,
  bZoom: true,
  distanceFt: true,
  enteredText: true,
  calibratedAt: true,
});
const POINT_PROPERTIES = propertyNames<Point>({ x: true, y: true });
const RUN_PROPERTIES = propertyNames<Run>({ id: true, sheetId: true, number: true, vertices: true, props: true });
const VERTEX_PROPERTIES = propertyNames<Vertex>({ id: true, x: true, y: true });
const VIEW_PROPERTIES = propertyNames<ProjectFileView>({ currentSheetId: true, sheets: true });
const VIEW_STATE_PROPERTIES = propertyNames<SheetViewState>({ zoom: true, cx: true, cy: true });

/** The own property `key` of `object`. A missing property is a problem, at the path it would have. */
function property(object: Unchecked, objectPath: string, key: string): unknown {
  if (!Object.hasOwn(object, key)) fail(at(objectPath, key), 'is missing');
  return object[key];
}

function textProperty(object: Unchecked, objectPath: string, key: string): string {
  const value = property(object, objectPath, key);
  if (typeof value !== 'string') fail(at(objectPath, key), `must be a string, is ${describeValue(value)}`);
  return value;
}

function timestampProperty(object: Unchecked, objectPath: string, key: string): IsoTimestamp {
  const value = property(object, objectPath, key);
  if (!isIsoTimestamp(value)) {
    fail(at(objectPath, key), 'must be a date and time of the form YYYY-MM-DDTHH:mm:ss.sssZ');
  }
  return value;
}

/** A finite number; a `-0` is returned as `0`. */
function finiteProperty(object: Unchecked, objectPath: string, key: string): number {
  const value = property(object, objectPath, key);
  if (!isFiniteNumber(value)) fail(at(objectPath, key), `must be a finite number, is ${describeValue(value)}`);
  return plusZero(value);
}

function objectProperty(object: Unchecked, objectPath: string, key: string): Unchecked {
  const value = property(object, objectPath, key);
  if (!isRecord(value)) fail(at(objectPath, key), `must be an object, is ${describeValue(value)}`);
  return value;
}

function arrayProperty(object: Unchecked, objectPath: string, key: string): readonly unknown[] {
  const value: unknown = property(object, objectPath, key);
  if (!Array.isArray(value)) fail(at(objectPath, key), `must be an array, is ${describeValue(value)}`);
  return value;
}

/**
 * A property the types do not list is a problem, at the path of that
 * property: it must never be dropped silently on the next save. Called after
 * the known properties of `object` have been checked.
 */
function rejectUnknownProperties(object: Unchecked, objectPath: string, known: readonly string[]): void {
  for (const key of Object.keys(object)) {
    if (!known.includes(key)) fail(at(objectPath, key), 'is not a property this version of the program knows');
  }
}

/**
 * Walks a map of objects by id (`doc.sources`, `doc.sheets`, `doc.runs`,
 * `view.sheets`), entry by entry in the order of its keys: every key must be
 * a well-formed id and every value an object, which `checkEntry` checks and
 * copies.
 */
function checkEntries<T>(
  map: Unchecked,
  mapPath: string,
  checkEntry: (entry: Unchecked, entryPath: string, key: Id) => T,
): Map<Id, T> {
  const entries = new Map<Id, T>();
  for (const key of Object.keys(map)) {
    const entryPath = at(mapPath, key);
    if (!isValidId(key)) fail(entryPath, `is stored under a key that is not ${WELL_FORMED_ID}`);
    const entry = map[key];
    if (!isRecord(entry)) fail(entryPath, `must be an object, is ${describeValue(entry)}`);
    entries.set(key, checkEntry(entry, entryPath, key));
  }
  return entries;
}

/** A plain object holding `entries` under their ids, its properties in the order of `ids`. */
function recordInOrder<T>(ids: readonly Id[], entries: ReadonlyMap<Id, T>): Record<Id, T> {
  const record: Record<Id, T> = {};
  for (const id of ids) {
    const entry = entries.get(id);
    if (entry !== undefined) record[id] = entry;
  }
  return record;
}

/** The ids of `entries` in ascending order: plain string order by UTF-16 code unit. */
function ascendingIds(entries: ReadonlyMap<Id, unknown>): Id[] {
  return [...entries.keys()].sort();
}

/** Rules F1 to F5 and, through {@link checkDoc}, V1 to V10. */
function checkFile(file: Unchecked): ProjectFile {
  const root = '';
  if (property(file, root, 'format') !== PROJECT_FILE_FORMAT) {
    fail(at(root, 'format'), `must be "${PROJECT_FILE_FORMAT}"`);
  }
  if (property(file, root, 'schemaVersion') !== CURRENT_SCHEMA_VERSION) {
    fail(at(root, 'schemaVersion'), `must be ${CURRENT_SCHEMA_VERSION}`);
  }
  const appVersion = textProperty(file, root, 'appVersion');
  const savedAt = timestampProperty(file, root, 'savedAt');
  const doc = checkDoc(objectProperty(file, root, 'doc'), at(root, 'doc'));
  const view = checkView(objectProperty(file, root, 'view'), at(root, 'view'));
  rejectUnknownProperties(file, root, FILE_PROPERTIES);

  return { format: PROJECT_FILE_FORMAT, schemaVersion: CURRENT_SCHEMA_VERSION, appVersion, savedAt, doc, view };
}

/** Rules V1 to V10 of `model.ts`. */
function checkDoc(doc: Unchecked, path: string): ProjectDoc {
  // Rule V8: every id met so far in the walk. An id met again is reported where it recurs.
  const usedIds = new Set<Id>();

  const id = property(doc, path, 'id');
  if (!isValidId(id)) fail(at(path, 'id'), `must be ${WELL_FORMED_ID}`);
  usedIds.add(id);

  const info = checkInfo(objectProperty(doc, path, 'info'), at(path, 'info'));
  const sources = checkEntries(objectProperty(doc, path, 'sources'), at(path, 'sources'), (source, sourcePath, key) =>
    checkSource(source, sourcePath, key, usedIds),
  );
  const sheets = checkEntries(objectProperty(doc, path, 'sheets'), at(path, 'sheets'), (sheet, sheetPath, key) =>
    checkSheet(sheet, sheetPath, key, sources, usedIds),
  );
  const sheetOrder = checkOrder(arrayProperty(doc, path, 'sheetOrder'), at(path, 'sheetOrder'), sheets, 'sheet');
  // Rule V7: the run numbers met so far in the walk, by sheet. A number met again is reported where it recurs.
  const usedRunNumbers = new Map<Id, Set<number>>();
  const runs = checkEntries(objectProperty(doc, path, 'runs'), at(path, 'runs'), (run, runPath, key) =>
    checkRun(run, runPath, key, sheets, usedIds, usedRunNumbers),
  );
  const runOrder = checkOrder(arrayProperty(doc, path, 'runOrder'), at(path, 'runOrder'), runs, 'run');
  rejectUnknownProperties(doc, path, DOC_PROPERTIES);

  return {
    id,
    info,
    sources: recordInOrder(ascendingIds(sources), sources),
    sheets: recordInOrder(sheetOrder, sheets),
    sheetOrder,
    runs: recordInOrder(runOrder, runs),
    runOrder,
  };
}

/** Rule V2. A name is not trimmed here: the file is taken as it is, or refused. */
function checkInfo(info: Unchecked, path: string): ProjectInfo {
  const name = property(info, path, 'name');
  if (!isNonBlankString(name)) fail(at(path, 'name'), 'must be a string that is not empty or only white space');
  const jobNumber = textProperty(info, path, 'jobNumber');
  const takeoffBy = textProperty(info, path, 'takeoffBy');
  const notes = textProperty(info, path, 'notes');
  const createdAt = timestampProperty(info, path, 'createdAt');
  rejectUnknownProperties(info, path, INFO_PROPERTIES);

  return { name, jobNumber, takeoffBy, notes, createdAt };
}

/**
 * The `id` of a source, sheet or run stored under `key`: it must be that key
 * (rule V1) and must not have been met before (rule V8). Records it as met.
 */
function checkOwnId(entity: Unchecked, entityPath: string, key: Id, usedIds: Set<Id>): Id {
  if (property(entity, entityPath, 'id') !== key) {
    fail(at(entityPath, 'id'), `must be the id the entry is stored under, "${key}"`);
  }
  if (usedIds.has(key)) fail(at(entityPath, 'id'), `"${key}" is already the id of something else in this project`);
  usedIds.add(key);
  return key;
}

/** Rule V3. */
function checkSource(source: Unchecked, path: string, key: Id, usedIds: Set<Id>): Source {
  const id = checkOwnId(source, path, key, usedIds);
  const kind = property(source, path, 'kind');
  if (!isSourceKind(kind)) fail(at(path, 'kind'), `must be one of ${SOURCE_KINDS.join(', ')}`);
  const file = property(source, path, 'file');
  if (!isSourceFileName(file, id, kind)) {
    fail(
      at(path, 'file'),
      `must be the source's own id, a dot and the extension of its kind in lower case ` +
        `(for kind ${kind}: ${sourceFileNames(id, kind)})`,
    );
  }
  const originalName = textProperty(source, path, 'originalName');
  const byteLength = property(source, path, 'byteLength');
  if (!isNonNegativeSafeInteger(byteLength)) {
    fail(at(path, 'byteLength'), `must be an integer of 0 or more, is ${describeValue(byteLength)}`);
  }
  const sha256 = property(source, path, 'sha256');
  if (!isSha256Hex(sha256)) fail(at(path, 'sha256'), 'must be 64 characters of 0-9 and a-f (lower case)');
  const pageCount = property(source, path, 'pageCount');
  if (!isPositiveSafeInteger(pageCount)) {
    fail(at(path, 'pageCount'), `must be an integer of 1 or more, is ${describeValue(pageCount)}`);
  }
  const importedAt = timestampProperty(source, path, 'importedAt');
  rejectUnknownProperties(source, path, SOURCE_PROPERTIES);

  return { id, kind, file, originalName, byteLength: plusZero(byteLength), sha256, pageCount, importedAt };
}

/** The file names rule V3 allows for a source, for a message: `"<id>.png" or "<id>.jpg"`. */
function sourceFileNames(id: Id, kind: SourceKind): string {
  return SOURCE_FILE_EXTENSIONS[kind].map((extension) => `"${id}.${extension}"`).join(' or ');
}

/** Rule V4. `sources` are the sources of the document, already checked. */
function checkSheet(
  sheet: Unchecked,
  path: string,
  key: Id,
  sources: ReadonlyMap<Id, Source>,
  usedIds: Set<Id>,
): Sheet {
  const id = checkOwnId(sheet, path, key, usedIds);
  const name = property(sheet, path, 'name');
  if (!isNonBlankString(name)) fail(at(path, 'name'), 'must be a string that is not empty or only white space');
  const source = checkSheetSource(objectProperty(sheet, path, 'source'), at(path, 'source'), sources);
  const raster = checkRaster(objectProperty(sheet, path, 'raster'), at(path, 'raster'));
  checkRasterAgainstSource(raster, at(path, 'raster'), sources.get(source.sourceId));
  const rotation = property(sheet, path, 'rotation');
  if (!isRotation(rotation)) fail(at(path, 'rotation'), `must be 0, 90, 180 or 270, is ${describeValue(rotation)}`);
  const calibrationPath = at(path, 'calibration');
  const calibrationValue = property(sheet, path, 'calibration');
  let calibration: Calibration | null = null;
  if (calibrationValue !== null) {
    if (!isRecord(calibrationValue)) {
      fail(calibrationPath, `must be null or an object, is ${describeValue(calibrationValue)}`);
    }
    calibration = checkCalibration(calibrationValue, calibrationPath, raster);
  }
  const nextRunNumber = property(sheet, path, 'nextRunNumber');
  if (!isPositiveSafeInteger(nextRunNumber)) {
    fail(at(path, 'nextRunNumber'), `must be an integer of 1 or more, is ${describeValue(nextRunNumber)}`);
  }
  rejectUnknownProperties(sheet, path, SHEET_PROPERTIES);

  // `rotation === 0` is also true for -0, which is stored as 0.
  return { id, name, source, raster, rotation: rotation === 0 ? 0 : rotation, calibration, nextRunNumber };
}

/**
 * The ties of a raster to its source (rule V4, C103): a sheet of a PDF source is a PDF page
 * (`pxPerPoint` given) and a sheet of an image or TIFF source is not; a PDF page's
 * `pxPerInch` is exactly `72 x pxPerPoint`, the value the import writes (8.4).
 */
function checkRasterAgainstSource(raster: SheetRaster, path: string, source: Source | undefined): void {
  if (source === undefined) return;
  if (source.kind === 'pdf' && raster.pxPerPoint === null) {
    fail(at(path, 'pxPerPoint'), 'must not be null for a page of a PDF source');
  }
  if (source.kind !== 'pdf' && raster.pxPerPoint !== null) {
    fail(at(path, 'pxPerPoint'), `must be null for a sheet of a ${source.kind} source (only a PDF page has it)`);
  }
  if (raster.pxPerPoint !== null && raster.pxPerInch !== 72 * raster.pxPerPoint) {
    fail(at(path, 'pxPerInch'), `must be exactly 72 x pxPerPoint (${describeValue(72 * raster.pxPerPoint)}) for a PDF page, is ${describeValue(raster.pxPerInch)}`);
  }
}

function checkSheetSource(ref: Unchecked, path: string, sources: ReadonlyMap<Id, Source>): SheetSourceRef {
  const sourceId = property(ref, path, 'sourceId');
  const source = typeof sourceId === 'string' ? sources.get(sourceId) : undefined;
  if (source === undefined || typeof sourceId !== 'string') {
    fail(at(path, 'sourceId'), 'is not the id of a source of this project');
  }
  const pageIndex = property(ref, path, 'pageIndex');
  if (!isPageIndex(pageIndex, source.pageCount)) {
    fail(
      at(path, 'pageIndex'),
      `must be an integer from 0 to ${source.pageCount - 1} (the source has ${source.pageCount} pages), ` +
        `is ${describeValue(pageIndex)}`,
    );
  }
  rejectUnknownProperties(ref, path, SHEET_SOURCE_PROPERTIES);

  return { sourceId, pageIndex: plusZero(pageIndex) };
}

function checkRaster(raster: Unchecked, path: string): SheetRaster {
  const widthPx = property(raster, path, 'widthPx');
  if (!isPositiveSafeInteger(widthPx)) {
    fail(at(path, 'widthPx'), `must be an integer of 1 or more, is ${describeValue(widthPx)}`);
  }
  const heightPx = property(raster, path, 'heightPx');
  if (!isPositiveSafeInteger(heightPx)) {
    fail(at(path, 'heightPx'), `must be an integer of 1 or more, is ${describeValue(heightPx)}`);
  }
  const pxPerInch = resolutionProperty(raster, path, 'pxPerInch');
  const pxPerPoint = resolutionProperty(raster, path, 'pxPerPoint');
  const orientationTag = property(raster, path, 'orientationTag');
  if (orientationTag !== null && !isOrientationTag(orientationTag)) {
    fail(at(path, 'orientationTag'), `must be null or an integer from 0 to 65535, is ${describeValue(orientationTag)}`);
  }
  if (property(raster, path, 'orientationApplied') !== false) {
    fail(at(path, 'orientationApplied'), 'must be false: an orientation tag is recorded, never applied');
  }
  const pdfPagePath = at(path, 'pdfPage');
  const pdfPageValue = property(raster, path, 'pdfPage');
  let pdfPage: PdfPageRecord | null = null;
  if (pdfPageValue !== null) {
    if (!isRecord(pdfPageValue)) fail(pdfPagePath, `must be null or an object, is ${describeValue(pdfPageValue)}`);
    pdfPage = checkPdfPage(pdfPageValue, pdfPagePath);
  }
  // The ties between the fields relate two places, so they are reported at the later one: pdfPage.
  if (pdfPage !== null && pxPerPoint === null) {
    fail(pdfPagePath, 'must be null when pxPerPoint is null (only a PDF page has it)');
  }
  if (pdfPage === null && pxPerPoint !== null) {
    fail(pdfPagePath, 'must not be null when pxPerPoint is given (a PDF page records its page)');
  }
  if (pdfPage !== null && orientationTag !== null) {
    fail(pdfPagePath, 'must be null when orientationTag is given (a PDF page has no orientation tag)');
  }
  rejectUnknownProperties(raster, path, RASTER_PROPERTIES);

  return {
    widthPx,
    heightPx,
    pxPerInch,
    pxPerPoint,
    orientationTag: orientationTag === null ? null : plusZero(orientationTag),
    orientationApplied: false,
    pdfPage,
  };
}

/** The `pdfPage` of a raster (rule V4): what the PDF page said about itself at import. */
function checkPdfPage(pdfPage: Unchecked, path: string): PdfPageRecord {
  const viewPath = at(path, 'view');
  const viewList = arrayProperty(pdfPage, path, 'view');
  if (viewList.length !== 4) fail(viewPath, `must have exactly 4 entries, has ${viewList.length}`);
  // Read by index, not with `map`: `map` skips a hole, and a hole is an entry
  // whose value is `undefined`, refused at its own index (C104).
  const entry = (index: number): number => {
    const value = viewList[index];
    if (!isFiniteNumber(value)) fail(at(viewPath, index), `must be a finite number, is ${describeValue(value)}`);
    return plusZero(value);
  };
  const x0 = entry(0);
  const y0 = entry(1);
  const x1 = entry(2);
  const y1 = entry(3);
  const rotate = property(pdfPage, path, 'rotate');
  if (!isRotation(rotate)) fail(at(path, 'rotate'), `must be 0, 90, 180 or 270, is ${describeValue(rotate)}`);
  const userUnit = finiteProperty(pdfPage, path, 'userUnit');
  if (!(userUnit > 0)) fail(at(path, 'userUnit'), `must be greater than 0, is ${userUnit}`);
  rejectUnknownProperties(pdfPage, path, PDF_PAGE_PROPERTIES);

  // `rotate === 0` is also true for -0, which is stored as 0.
  return { view: [x0, y0, x1, y1], rotate: rotate === 0 ? 0 : rotate, userUnit };
}

/** `pxPerInch` or `pxPerPoint`: `null`, or a finite number greater than 0. */
function resolutionProperty(raster: Unchecked, rasterPath: string, key: string): number | null {
  const value = property(raster, rasterPath, key);
  if (value === null) return null;
  if (!isFiniteNumber(value) || !(value > 0)) {
    fail(at(rasterPath, key), `must be null or a number greater than 0, is ${describeValue(value)}`);
  }
  return value;
}

/** Rule V5. `raster` is the raster of the calibration's sheet, already checked. */
function checkCalibration(calibration: Unchecked, path: string, raster: SheetRaster): Calibration {
  const a = checkCalibrationPoint(objectProperty(calibration, path, 'a'), at(path, 'a'), raster);
  const b = checkCalibrationPoint(objectProperty(calibration, path, 'b'), at(path, 'b'), raster);
  const aZoom = zoomProperty(calibration, path, 'aZoom');
  const bZoom = zoomProperty(calibration, path, 'bZoom');
  const distanceFt = finiteProperty(calibration, path, 'distanceFt');
  if (!(distanceFt > 0)) fail(at(path, 'distanceFt'), `must be greater than 0, is ${distanceFt}`);
  const enteredText = textProperty(calibration, path, 'enteredText');
  const calibratedAt = timestampProperty(calibration, path, 'calibratedAt');
  rejectUnknownProperties(calibration, path, CALIBRATION_PROPERTIES);

  const checked: Calibration = { a, b, aZoom, bZoom, distanceFt, enteredText, calibratedAt };
  // What is left of rule V5 is exactly "`feetPerPixel` does not throw", so it
  // is asked. With the checks above passed it can only object to points that
  // are closer than 1 px or to a scale that rounds to 0.
  try {
    feetPerPixel(checked);
  } catch (error) {
    if (!(error instanceof CoreError)) throw error;
    fail(path, 'must have its two points at least 1 px apart and give a scale greater than 0');
  }
  return checked;
}

/** `aZoom` or `bZoom` of a calibration (rule V5): a finite number greater than 0. */
function zoomProperty(calibration: Unchecked, calibrationPath: string, key: string): number {
  const zoom = finiteProperty(calibration, calibrationPath, key);
  if (!(zoom > 0)) fail(at(calibrationPath, key), `must be greater than 0, is ${zoom}`);
  return zoom;
}

function checkCalibrationPoint(point: Unchecked, path: string, raster: SheetRaster): Point {
  const checked: Point = { x: finiteProperty(point, path, 'x'), y: finiteProperty(point, path, 'y') };
  rejectUnknownProperties(point, path, POINT_PROPERTIES);
  if (!isWithinCalibrationBounds(checked, raster)) {
    fail(
      path,
      `(${checked.x}, ${checked.y}) lies more than 1 px outside the sheet of ${raster.widthPx} x ${raster.heightPx} px`,
    );
  }
  return checked;
}

/**
 * Rules V6 and V9: an order list holds every id of its map exactly once and
 * nothing else. `entries` is the map, already checked.
 */
function checkOrder(list: readonly unknown[], path: string, entries: ReadonlyMap<Id, unknown>, noun: string): Id[] {
  const order: Id[] = [];
  const met = new Set<Id>();
  for (const [index, id] of list.entries()) {
    if (typeof id !== 'string' || !entries.has(id)) fail(at(path, index), `is not the id of a ${noun} of this project`);
    if (met.has(id)) fail(at(path, index), `lists the ${noun} "${id}" a second time`);
    met.add(id);
    order.push(id);
  }
  // Every entry of the list is an id of the map and none occurs twice. What
  // can still be wrong is an id of the map that the list leaves out.
  for (const id of entries.keys()) {
    if (!met.has(id)) fail(path, `does not list the ${noun} "${id}"`);
  }
  return order;
}

/**
 * Rule V7. `sheets` are the sheets of the document, already checked.
 * `usedRunNumbers` holds, by sheet, the run numbers of the runs checked so
 * far; this run's number is added to it.
 */
function checkRun(
  run: Unchecked,
  path: string,
  key: Id,
  sheets: ReadonlyMap<Id, Sheet>,
  usedIds: Set<Id>,
  usedRunNumbers: Map<Id, Set<number>>,
): Run {
  const id = checkOwnId(run, path, key, usedIds);

  const sheetId = property(run, path, 'sheetId');
  const sheet = typeof sheetId === 'string' ? sheets.get(sheetId) : undefined;
  if (sheet === undefined || typeof sheetId !== 'string') {
    fail(at(path, 'sheetId'), 'is not the id of a sheet of this project');
  }
  if (sheet.calibration === null) {
    fail(at(path, 'sheetId'), 'names a sheet that has no scale; a run can only be on a calibrated sheet');
  }

  const number = property(run, path, 'number');
  if (!isPositiveSafeInteger(number)) {
    fail(at(path, 'number'), `must be an integer of 1 or more, is ${describeValue(number)}`);
  }
  if (number >= sheet.nextRunNumber) {
    fail(at(path, 'number'), `is ${number}, but must be less than its sheet's nextRunNumber, ${sheet.nextRunNumber}`);
  }
  let numbersOnSheet = usedRunNumbers.get(sheetId);
  if (numbersOnSheet === undefined) {
    numbersOnSheet = new Set<number>();
    usedRunNumbers.set(sheetId, numbersOnSheet);
  }
  if (numbersOnSheet.has(number)) fail(at(path, 'number'), `is ${number}, which another run on the same sheet has already`);
  numbersOnSheet.add(number);

  const verticesPath = at(path, 'vertices');
  const vertexList = arrayProperty(run, path, 'vertices');
  if (vertexList.length < 2) fail(verticesPath, 'needs at least 2 entries');
  const vertices: Vertex[] = [];
  for (const [index, entry] of vertexList.entries()) {
    const vertexPath = at(verticesPath, index);
    if (!isRecord(entry)) fail(vertexPath, `must be an object, is ${describeValue(entry)}`);
    const vertex = checkVertex(entry, vertexPath, usedIds);
    const previous = vertices[vertices.length - 1];
    if (previous !== undefined && isSegmentTooShort(previous, vertex)) {
      fail(vertexPath, `is closer than ${MIN_SEGMENT_LENGTH_PX} px to the vertex before it`);
    }
    vertices.push(vertex);
  }

  if (property(run, path, 'props') !== null) fail(at(path, 'props'), 'must be null');
  rejectUnknownProperties(run, path, RUN_PROPERTIES);

  return { id, sheetId, number, vertices, props: null };
}

function checkVertex(vertex: Unchecked, path: string, usedIds: Set<Id>): Vertex {
  const id = property(vertex, path, 'id');
  if (!isValidId(id)) fail(at(path, 'id'), `must be ${WELL_FORMED_ID}`);
  if (usedIds.has(id)) fail(at(path, 'id'), `"${id}" is already the id of something else in this project`);
  usedIds.add(id);
  const x = finiteProperty(vertex, path, 'x');
  const y = finiteProperty(vertex, path, 'y');
  rejectUnknownProperties(vertex, path, VERTEX_PROPERTIES);

  return { id, x, y };
}

/** Rule F5. The ids in the view do not have to be ids of sheets of the document. */
function checkView(view: Unchecked, path: string): ProjectFileView {
  const currentSheetId = property(view, path, 'currentSheetId');
  if (currentSheetId !== null && !isValidId(currentSheetId)) {
    fail(at(path, 'currentSheetId'), `must be null or ${WELL_FORMED_ID}`);
  }
  const sheets = checkEntries(objectProperty(view, path, 'sheets'), at(path, 'sheets'), checkSheetViewState);
  rejectUnknownProperties(view, path, VIEW_PROPERTIES);

  return { currentSheetId, sheets: recordInOrder(ascendingIds(sheets), sheets) };
}

function checkSheetViewState(state: Unchecked, path: string): SheetViewState {
  const zoom = finiteProperty(state, path, 'zoom');
  if (!(zoom > 0)) fail(at(path, 'zoom'), `must be greater than 0, is ${zoom}`);
  const cx = finiteProperty(state, path, 'cx');
  const cy = finiteProperty(state, path, 'cy');
  rejectUnknownProperties(state, path, VIEW_STATE_PROPERTIES);

  return { zoom, cx, cy };
}
