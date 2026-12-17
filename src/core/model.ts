/**
 * The document model: the types of `docs/ARCHITECTURE.md` section 4, the two
 * constants that belong to its validity rules, and the definition of a
 * *valid document*.
 *
 * The shapes are exactly those of the architecture document. Every property is
 * additionally declared `readonly` (deeply): the document is immutable
 * (architecture section 6) and the store keeps it deep-frozen, so the types
 * say what is true at run time. The only way to change a document is a command
 * (`commands.ts`), which receives a writable Immer draft.
 *
 * ## Geometry is the source of truth
 *
 * Nothing that can be computed is stored: no segment length, no run length, no
 * total, no feet-per-pixel, no paper-scale name. Those come from `derive.ts`
 * and `scale.ts`.
 *
 * ## Valid document
 *
 * A `ProjectDoc` is **valid** when all of the following hold. Commands keep a
 * valid document valid; `parseProjectFile` accepts a file only if its document
 * is valid; `serializeProjectFile` refuses to write one that is not. There is
 * one set of rules, so whatever a command refuses cannot be smuggled in
 * through a file, and whatever a command produces can always be reopened.
 *
 * - **V1 ids.** `doc.id`, every key of `doc.sources`, `doc.sheets` and
 *   `doc.runs`, and every vertex id is a well-formed id (`isValidId` in
 *   `ids.ts`: exactly 12 characters of `[0-9A-Za-z]`). Every entity is stored
 *   under its own id: `doc.sources[k].id === k`, `doc.sheets[k].id === k`,
 *   `doc.runs[k].id === k`.
 * - **V2 info.** `info.name`, `jobNumber`, `takeoffBy` and `notes` are
 *   strings; `info.name` has at least one non-white-space character
 *   (`name.trim() !== ''`); `info.createdAt` is a canonical timestamp
 *   ({@link isIsoTimestamp}).
 * - **V3 sources.** `kind` is one of {@link SOURCE_KINDS}. `file` is a bare
 *   file name: a non-empty string that contains neither `/` nor `\` and is
 *   neither `.` nor `..`. `originalName` is a string. `byteLength` is a
 *   non-negative safe integer. `pageCount` is a positive safe integer.
 *   `importedAt` is a canonical timestamp.
 * - **V4 sheets.** `name` is a string with at least one non-white-space
 *   character. `source.sourceId` is a key of `doc.sources`, and
 *   `source.pageIndex` is an integer with `0 <= pageIndex < pageCount` of that
 *   source. `raster.widthPx` and `raster.heightPx` are positive safe integers.
 *   `raster.pxPerInch` and `raster.pxPerPoint` are each `null` or a finite
 *   number greater than 0. `rotation` is one of {@link ROTATIONS}.
 *   `calibration` is `null` or satisfies V5.
 * - **V5 calibration.** The coordinates of `a` and `b` and `distanceFt` are
 *   finite. `distanceFt > 0`. The points are at least 1 px apart
 *   (`Math.hypot(b.x - a.x, b.y - a.y) >= 1`). The scale they give,
 *   `distanceFt / distance`, does not round to 0. (These three are exactly
 *   the conditions under which `feetPerPixel` in `scale.ts` does not throw.)
 *   Both points lie inside the sheet rectangle enlarged by
 *   {@link CALIBRATION_EDGE_SLACK_PX} on every side: `-1 <= x <= widthPx + 1`
 *   and `-1 <= y <= heightPx + 1`. `enteredText` is a string. `calibratedAt`
 *   is a canonical timestamp.
 * - **V6 sheet order.** `doc.sheetOrder` is an array that contains every key
 *   of `doc.sheets` exactly once and nothing else.
 * - **V7 runs.** `sheetId` is a key of `doc.sheets` and that sheet is
 *   calibrated (there are no runs on an uncalibrated sheet). `vertices` has at
 *   least 2 entries. Every vertex has finite `x` and `y`. Any two consecutive
 *   vertices are at least {@link MIN_SEGMENT_LENGTH_PX} apart
 *   (`Math.hypot(dx, dy) >= 1e-6`). `props` is `null`. Vertices may lie
 *   anywhere, also outside the sheet rectangle.
 * - **V8 unique ids.** No id is used twice in a document. The document's own
 *   id, the source ids, the sheet ids, the run ids and the vertex ids of all
 *   runs are all different from one another — across kinds as well: a run
 *   cannot have the id of a sheet, nor a vertex the id of its own run.
 *   (Architecture section 4: an id is "unique within a project". Random
 *   12-character ids do not clash by chance; the rule catches mistakes such
 *   as using one id for two things.)
 * - **V9 run order.** `doc.runOrder` is an array that contains every key of
 *   `doc.runs` exactly once and nothing else.
 * - **V10 nothing else.** No object has a property that its type does not
 *   list, and no number is `NaN` or `±Infinity`.
 *
 * A negative zero is not an error, but it is never kept: commands store `0`
 * for `-0`, the file writer writes `0` and the file reader returns `0`. A
 * document made by commands or read from a file therefore never contains
 * `-0`.
 */

/**
 * An identifier: exactly 12 characters from `[0-9A-Za-z]`, random, URL-safe.
 * Made by `createIdGenerator` (`ids.ts`) and checked by `isValidId`.
 *
 * @example `'Ab3xK9mQ2pLw'`
 */
export type Id = string;

/**
 * A timestamp in the one canonical form the document uses:
 * `YYYY-MM-DDTHH:mm:ss.sssZ` (UTC, milliseconds, a literal `Z`) — exactly what
 * `new Date().toISOString()` produces for years 0000 to 9999. See
 * {@link isIsoTimestamp}.
 *
 * The core has no clock: every timestamp is handed in by the caller.
 *
 * @example `'2026-12-17T20:55:45.000Z'`
 */
export type IsoTimestamp = string;

/**
 * A point. In the document a point is always in **sheet pixels**: the
 * unrotated level-0 raster of its sheet, origin top-left, x to the right,
 * y down, 64-bit floats. View functions also use `Point` for screen positions
 * (CSS pixels relative to the viewport's top-left); each function says which.
 */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The four sheet rotations, in degrees, clockwise as seen on screen. */
export const ROTATIONS = [0, 90, 180, 270] as const;

/**
 * How a sheet is turned for display: degrees clockwise as seen on screen
 * (y down). Rotation is a view matter only; it never changes stored geometry
 * or the calibration.
 */
export type Rotation = (typeof ROTATIONS)[number];

/** The kinds of imported source file. */
export const SOURCE_KINDS = ['pdf', 'image', 'tiff'] as const;

/** The kind of an imported source file. */
export type SourceKind = (typeof SOURCE_KINDS)[number];

/**
 * Two consecutive vertices of a run must be at least this far apart, in sheet
 * pixels (rule V7). A shorter segment has no usable direction, and is always a
 * double click rather than pipe.
 */
export const MIN_SEGMENT_LENGTH_PX = 1e-6;

/**
 * A calibration point may lie at most this many sheet pixels outside the sheet
 * rectangle (rule V5). The slack absorbs a click on the very edge of the
 * raster.
 */
export const CALIBRATION_EDGE_SLACK_PX = 1;

/** Project details the user types. See rule V2. */
export interface ProjectInfo {
  /** Project name. Never empty or only white space. */
  readonly name: string;
  /** Job number; may be empty. */
  readonly jobNumber: string;
  /** Who is taking the job off; may be empty. */
  readonly takeoffBy: string;
  /** Free notes; may be empty and may contain line breaks. */
  readonly notes: string;
  /** When the project was created. Never changes afterwards. */
  readonly createdAt: IsoTimestamp;
}

/** An imported file (a PDF, an image or a TIFF), copied into the project. See rule V3. */
export interface Source {
  readonly id: Id;
  readonly kind: SourceKind;
  /** File name inside the project's `sources` folder. A bare name, never a path. */
  readonly file: string;
  /** The name the file had where the user picked it. */
  readonly originalName: string;
  /** Size of the file in bytes: an integer, 0 or more. */
  readonly byteLength: number;
  /** Number of pages (1 for a plain image): an integer, 1 or more. */
  readonly pageCount: number;
  readonly importedAt: IsoTimestamp;
}

/** Which page of which source a sheet shows. */
export interface SheetSourceRef {
  readonly sourceId: Id;
  /** Zero-based page number: an integer in `[0, pageCount)` of the source. */
  readonly pageIndex: number;
}

/** The level-0 raster of a sheet. Its pixels are the sheet coordinate system. */
export interface SheetRaster {
  /** Level-0 width in pixels: a positive integer, fixed for the life of the sheet. */
  readonly widthPx: number;
  /** Level-0 height in pixels: a positive integer, fixed for the life of the sheet. */
  readonly heightPx: number;
  /** Paper resolution of level 0 in pixels per inch, or `null` if unknown (an image without metadata). */
  readonly pxPerInch: number | null;
  /** PDF only: the exact render scale used for level 0, in pixels per PDF point; otherwise `null`. */
  readonly pxPerPoint: number | null;
}

/** One drawing sheet. See rule V4. */
export interface Sheet {
  readonly id: Id;
  /** Display name; defaults to the PDF page label or file name; editable. Never empty. */
  readonly name: string;
  readonly source: SheetSourceRef;
  readonly raster: SheetRaster;
  /** Clockwise, display only. */
  readonly rotation: Rotation;
  /** The user's scale for this sheet, or `null` while it is not calibrated. */
  readonly calibration: Calibration | null;
}

/**
 * The user's calibration inputs for a sheet. Feet-per-pixel is **derived**
 * from these (`feetPerPixel` in `scale.ts`) and never stored. See rule V5.
 */
export interface Calibration {
  /** First clicked point, sheet pixels. */
  readonly a: Point;
  /** Second clicked point, sheet pixels. */
  readonly b: Point;
  /** The real distance between `a` and `b` in feet: the parsed value of what was typed. Greater than 0. */
  readonly distanceFt: number;
  /** Exactly what the user typed, kept for audit. Never interpreted again. */
  readonly enteredText: string;
  readonly calibratedAt: IsoTimestamp;
}

/**
 * A corner or end of a run, in sheet pixels. Every vertex has its own stable
 * id (architecture decision D9) so that later per-vertex facts survive edits.
 * A `Vertex` can be used wherever a {@link Point} is expected.
 */
export interface Vertex {
  readonly id: Id;
  readonly x: number;
  readonly y: number;
}

/** A run of pipe: a chain of straight segments through its vertices. See rule V7. */
export interface Run {
  readonly id: Id;
  /** The sheet the run is drawn on. That sheet is always calibrated. */
  readonly sheetId: Id;
  /** At least 2, in drawing order. Segment `i` joins `vertices[i]` and `vertices[i + 1]`. */
  readonly vertices: readonly Vertex[];
  /** Phase 2 will hold system, material, schedule, size and joining method here. Always `null` in Phase 1. */
  readonly props: null;
}

/**
 * The undoable document of one project. See "Valid document" at the top of
 * this file for the rules it obeys.
 */
export interface ProjectDoc {
  readonly id: Id;
  readonly info: ProjectInfo;
  /** Imported files by id. A source may be referenced by no sheet (they are swept when a project is opened). */
  readonly sources: Readonly<Record<Id, Source>>;
  /** Sheets by id. */
  readonly sheets: Readonly<Record<Id, Sheet>>;
  /** The order of the sheets in the sheet list: every key of `sheets` exactly once. */
  readonly sheetOrder: readonly Id[];
  /** Runs by id. */
  readonly runs: Readonly<Record<Id, Run>>;
  /** Creation order, which is also the draw order: every key of `runs` exactly once. */
  readonly runOrder: readonly Id[];
}

/** The outward form of a canonical timestamp; `\d` matches the ASCII digits 0-9 only. */
const ISO_TIMESTAMP_FORM = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Whether `value` is a canonical timestamp ({@link IsoTimestamp}).
 *
 * True exactly when `value` is a string that
 * 1. matches `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$`, and
 * 2. names a real UTC date and time, which is the case exactly when
 *    `new Date(Date.parse(value)).toISOString() === value`.
 *
 * Reading a given string as a date uses no clock, so this is pure. Never
 * throws.
 *
 * @example
 * ```ts
 * isIsoTimestamp('2026-12-17T20:55:45.000Z'); // true
 * isIsoTimestamp('2024-02-29T12:00:00.000Z'); // true  (leap day)
 * isIsoTimestamp('2026-12-17T20:55:45Z');     // false (no milliseconds)
 * isIsoTimestamp('2026-02-30T00:00:00.000Z'); // false (no such day)
 * isIsoTimestamp('2026-12-17T24:00:00.000Z'); // false (hour 24)
 * isIsoTimestamp('2026-12-17T20:55:45.000+00:00'); // false (offset instead of Z)
 * isIsoTimestamp('Dec 17, 2026');             // false
 * isIsoTimestamp(1797540945000);              // false (not a string)
 * ```
 */
export function isIsoTimestamp(value: unknown): value is IsoTimestamp {
  if (typeof value !== 'string' || !ISO_TIMESTAMP_FORM.test(value)) return false;
  // The form alone still admits impossible dates (month 13, 30 February,
  // hour 24). The engine either cannot read those (NaN) or rolls them over to
  // another date; writing the result back out catches both.
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return false;
  return new Date(milliseconds).toISOString() === value;
}

