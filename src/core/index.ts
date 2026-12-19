/**
 * The public API of the pure domain core.
 *
 * `src/core` is pure TypeScript: no DOM, no Node APIs, no React, no I/O, no
 * clock and no randomness except through injected functions. Its only
 * runtime dependency is `immer`. It imports nothing from other folders of
 * the app; everything else imports it through this file.
 *
 * | Module | What it holds |
 * |---|---|
 * | `errors` | `CoreError` and its stable codes; the conventions shared by all modules |
 * | `model` | The document types and the definition of a valid document |
 * | `ids` | 12-character ids and their generator |
 * | `units` | Feet-and-inches parsing and formatting |
 * | `geometry` | Distances, directions, segment math, bounds, quarter-turn rotation |
 * | `scale` | Calibration → feet per pixel; calibration precision; paper-scale naming |
 * | `view` | The view transform (sheet ⇄ screen), zooming, panning, fitting |
 * | `tiles` | Tile pyramid math |
 * | `commands` | Every document mutation, as named commands |
 * | `store` | The document store with undo and redo |
 * | `derive` | Derived quantities: lengths and totals |
 * | `projectFile` | New documents; writing, validating and migrating the project file; the one check of a document |
 * | `names` | Project folder names and the one test for a Windows device name |
 *
 * Within the core the modules depend on each other in one direction only, in
 * roughly the order of the table; there are no cycles.
 *
 * The comment on each exported item is its contract: it restates the exact
 * semantics of `docs/core-notes.md`, including that file's "Clarifications"
 * section, and is meant to be enough to implement the item or to test it.
 */

export { CORE_ERROR_CODES, CoreError } from './errors';
export type { CoreErrorCode } from './errors';

export { CALIBRATION_EDGE_SLACK_PX, MIN_SEGMENT_LENGTH_PX, ROTATIONS, SOURCE_KINDS, isIsoTimestamp } from './model';
export type {
  Calibration,
  DocValidationResult,
  Id,
  IsoTimestamp,
  PdfPageRecord,
  Point,
  ProjectDoc,
  ProjectInfo,
  Rotation,
  Run,
  Sheet,
  SheetRaster,
  SheetSourceRef,
  Source,
  SourceKind,
  Vertex,
} from './model';

export { ID_ALPHABET, ID_LENGTH, createIdGenerator, isValidId } from './ids';
export type { IdGenerator, RandomSource } from './ids';

export {
  INCH_PRECISIONS,
  MAX_FORMAT_FEET,
  MAX_PARSED_FEET,
  PARSE_ERROR_MESSAGES,
  formatDecimalFeet,
  formatFeetInches,
  parseFeetInches,
} from './units';
export type { FormatFeetInchesOptions, ParseErrorCode, ParseResult } from './units';

export {
  bearingDeg,
  boundsOf,
  closestPointOnSegment,
  distance,
  polylineLength,
  rotatePoint90,
  turnDeg,
  unrotatePoint90,
} from './geometry';
export type { Bounds, ClosestPoint, Size } from './geometry';

export {
  CALIBRATION_ERROR_WARN_PCT,
  CLICK_AIM_ERROR_CSS_PX,
  MIN_CALIBRATION_BASELINE_PX,
  SHORT_BASELINE_PX,
  STANDARD_PAPER_SCALES,
  STANDARD_SCALE_TOLERANCE_PCT,
  calibrationPrecision,
  describePaperScale,
  feetPerPixel,
  sheetFeetPerPixel,
} from './scale';
export type { CalibrationPrecision, PaperScaleDescription, PaperScaleKind, StandardPaperScale } from './scale';

export {
  MAX_ZOOM,
  clampView,
  fitView,
  panBy,
  rotateBy,
  screenToSheet,
  sheetToScreen,
  visibleSheetBounds,
  zoomAt,
  zoomLimits,
} from './view';
export type { View, ZoomLimits } from './view';

export {
  DEFAULT_TILE_SIZE,
  ancestorTile,
  chooseLevel,
  levelSize,
  parseTileKey,
  pyramidInfo,
  tileKey,
  tileRectLevel,
  tileRectSheet,
  visibleTiles,
} from './tiles';
export type { AncestorTile, PyramidInfo, PyramidLevel, Rect, TileCoord } from './tiles';

export {
  COMMAND_LABELS,
  COMMAND_TYPES,
  appendVertex,
  createRun,
  deleteRuns,
  deleteSheets,
  importSheets,
  removeLastVertex,
  renameSheet,
  reorderSheets,
  rotateSheet,
  setCalibration,
  updateProjectInfo,
} from './commands';
export type { Command, CommandType, CreateRunArgs, ImportSheetsArgs, NewSheet, ProjectInfoPatch } from './commands';

export { createDocStore, sheetsTouchedBy } from './store';
export type { DispatchOptions, DocStore, DocStoreOptions, HistoryTarget, StoreListener } from './store';

export {
  calibrationImpact,
  distanceFt,
  projectTotalFt,
  runLengthFt,
  runLengthPx,
  segmentLengthsFt,
  sheetTotalFt,
} from './derive';
export type { CalibrationImpact, ProjectTotal, SheetTotal } from './derive';

export {
  CURRENT_SCHEMA_VERSION,
  PROJECT_FILE_FORMAT,
  migrations,
  newProjectDoc,
  parseProjectFile,
  serializeProjectFile,
  validateProjectDoc,
} from './projectFile';
export type {
  Migration,
  NewProjectInfo,
  ParseProjectFileOptions,
  ParseProjectFileResult,
  ProjectFile,
  ProjectFileErrorCode,
  ProjectFileView,
  SheetViewState,
} from './projectFile';

export { PROJECT_FOLDER_NAME_MAX_CHARS, isWindowsDeviceName, projectFolderName } from './names';
