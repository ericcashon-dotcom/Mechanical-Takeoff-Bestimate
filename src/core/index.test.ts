// Placeholder test for the core skeleton. It proves that the runner collects
// colocated `*.test.ts` files and it pins the parts of the skeleton that are
// already real: the public API surface, the constants and CoreError.
// It makes no claim about behaviour: the functions are not implemented yet.

import { describe, expect, it } from 'vitest';
import * as core from './index';

/** Every runtime export of `src/core/index.ts`. Adding or removing one is an API change: update this list on purpose. */
const PUBLIC_API = [
  // errors
  'CORE_ERROR_CODES',
  'CoreError',
  // model
  'CALIBRATION_EDGE_SLACK_PX',
  'MIN_SEGMENT_LENGTH_PX',
  'ROTATIONS',
  'SOURCE_KINDS',
  'isIsoTimestamp',
  // ids
  'ID_ALPHABET',
  'ID_LENGTH',
  'createIdGenerator',
  'isValidId',
  // units
  'INCH_PRECISIONS',
  'MAX_FORMAT_FEET',
  'MAX_PARSED_FEET',
  'PARSE_ERROR_MESSAGES',
  'formatDecimalFeet',
  'formatFeetInches',
  'parseFeetInches',
  // geometry
  'bearingDeg',
  'boundsOf',
  'closestPointOnSegment',
  'distance',
  'polylineLength',
  'rotatePoint90',
  'turnDeg',
  'unrotatePoint90',
  // scale
  'CALIBRATION_ERROR_WARN_PCT',
  'CLICK_AIM_ERROR_CSS_PX',
  'MIN_CALIBRATION_BASELINE_PX',
  'SHORT_BASELINE_PX',
  'STANDARD_PAPER_SCALES',
  'STANDARD_SCALE_TOLERANCE_PCT',
  'calibrationPrecision',
  'describePaperScale',
  'feetPerPixel',
  'sheetFeetPerPixel',
  // view
  'MAX_ZOOM',
  'clampView',
  'fitView',
  'panBy',
  'rotateBy',
  'screenToSheet',
  'sheetToScreen',
  'visibleSheetBounds',
  'zoomAt',
  'zoomLimits',
  // tiles
  'DEFAULT_TILE_SIZE',
  'ancestorTile',
  'chooseLevel',
  'levelSize',
  'parseTileKey',
  'pyramidInfo',
  'tileKey',
  'tileRectLevel',
  'tileRectSheet',
  'visibleTiles',
  // commands
  'COMMAND_LABELS',
  'COMMAND_TYPES',
  'appendVertex',
  'createRun',
  'deleteRuns',
  'deleteSheets',
  'importSheets',
  'removeLastVertex',
  'renameSheet',
  'reorderSheets',
  'rotateSheet',
  'setCalibration',
  'updateProjectInfo',
  // store
  'createDocStore',
  'sheetsTouchedBy',
  // derive
  'calibrationImpact',
  'distanceFt',
  'projectTotalFt',
  'runLengthFt',
  'runLengthPx',
  'segmentLengthsFt',
  'sheetTotalFt',
  // projectFile
  'CURRENT_SCHEMA_VERSION',
  'PROJECT_FILE_FORMAT',
  'migrations',
  'newProjectDoc',
  'parseProjectFile',
  'serializeProjectFile',
  'validateProjectDoc',
  // names
  'PROJECT_FOLDER_NAME_MAX_CHARS',
  'isWindowsDeviceName',
  'projectFolderName',
];

describe('core public API', () => {
  it('exports exactly the documented names', () => {
    expect(Object.keys(core).sort()).toEqual([...PUBLIC_API].sort());
  });
});

describe('CoreError', () => {
  it('is an Error with a stable code', () => {
    const error = new core.CoreError('ZERO_LENGTH', 'the two points coincide');
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(core.CoreError);
    expect(error.name).toBe('CoreError');
    expect(error.code).toBe('ZERO_LENGTH');
    expect(error.message).toBe('the two points coincide');
    expect(typeof error.stack).toBe('string');
  });

  it('uses the code as its message when none is given', () => {
    expect(new core.CoreError('NON_FINITE').message).toBe('NON_FINITE');
    expect(new core.CoreError('NON_FINITE', '').message).toBe('NON_FINITE');
  });

  it('has 29 distinct codes, INVALID_DOCUMENT among them (C7, C87)', () => {
    expect(core.CORE_ERROR_CODES).toHaveLength(29);
    expect(new Set(core.CORE_ERROR_CODES).size).toBe(29);
    expect(core.CORE_ERROR_CODES).toContain('INVALID_DOCUMENT');
    expect(new core.CoreError('INVALID_DOCUMENT').code).toBe('INVALID_DOCUMENT');
  });
});

describe('core constants', () => {
  it('have their documented values', () => {
    expect(core.CURRENT_SCHEMA_VERSION).toBe(1);
    expect(core.PROJECT_FILE_FORMAT).toBe('pipe-takeoff-project');
    expect(core.migrations).toEqual([]);
    expect(core.DEFAULT_TILE_SIZE).toBe(512);
    expect(core.MAX_ZOOM).toBe(16);
    expect(core.ROTATIONS).toEqual([0, 90, 180, 270]);
    expect(core.SOURCE_KINDS).toEqual(['pdf', 'image', 'tiff']);
    expect(core.MIN_SEGMENT_LENGTH_PX).toBe(1e-6);
    expect(core.CALIBRATION_EDGE_SLACK_PX).toBe(1);
    expect(core.MIN_CALIBRATION_BASELINE_PX).toBe(1);
    expect(core.SHORT_BASELINE_PX).toBe(200);
    expect(core.CLICK_AIM_ERROR_CSS_PX).toBe(1);
    expect(core.CALIBRATION_ERROR_WARN_PCT).toBe(0.25);
    expect(core.PROJECT_FOLDER_NAME_MAX_CHARS).toBe(40);
    expect(core.STANDARD_SCALE_TOLERANCE_PCT).toBe(2);
    expect(core.MAX_PARSED_FEET).toBe(100000);
    expect(core.MAX_FORMAT_FEET).toBe(1e12);
    expect(core.INCH_PRECISIONS).toEqual([1, 1 / 2, 1 / 4, 1 / 8, 1 / 16]);
  });

  it('the id alphabet is the 62 characters 0-9 A-Z a-z, in ASCII order', () => {
    expect(core.ID_LENGTH).toBe(12);
    expect(core.ID_ALPHABET).toMatch(/^[0-9A-Za-z]{62}$/);
    expect(new Set(core.ID_ALPHABET).size).toBe(62);
    expect([...core.ID_ALPHABET].sort().join('')).toBe(core.ID_ALPHABET);
  });

  it('the standard paper scales are the 12 architectural, then the 7 engineering ones', () => {
    const architectural = core.STANDARD_PAPER_SCALES.filter((s) => s.kind === 'architectural');
    const engineering = core.STANDARD_PAPER_SCALES.filter((s) => s.kind === 'engineering');
    expect(core.STANDARD_PAPER_SCALES).toEqual([...architectural, ...engineering]);
    expect(architectural.map((s) => s.inchesPerFoot)).toEqual([
      3, 1.5, 1, 0.75, 0.5, 0.375, 0.25, 0.1875, 0.125, 0.09375, 0.0625, 0.03125,
    ]);
    expect(architectural.map((s) => s.label)).toEqual([
      `3" = 1'-0"`,
      `1-1/2" = 1'-0"`,
      `1" = 1'-0"`,
      `3/4" = 1'-0"`,
      `1/2" = 1'-0"`,
      `3/8" = 1'-0"`,
      `1/4" = 1'-0"`,
      `3/16" = 1'-0"`,
      `1/8" = 1'-0"`,
      `3/32" = 1'-0"`,
      `1/16" = 1'-0"`,
      `1/32" = 1'-0"`,
    ]);
    const feetPerInch = [10, 20, 30, 40, 50, 60, 100];
    expect(engineering.map((s) => s.inchesPerFoot)).toEqual(feetPerInch.map((n) => 1 / n));
    expect(engineering.map((s) => s.label)).toEqual(feetPerInch.map((n) => `1" = ${n}'`));
  });

  it('every command type has a label, and every parse error a message', () => {
    expect(core.COMMAND_TYPES).toHaveLength(11);
    expect(Object.keys(core.COMMAND_LABELS).sort()).toEqual([...core.COMMAND_TYPES].sort());
    for (const label of Object.values(core.COMMAND_LABELS)) expect(label.trim()).not.toBe('');
    expect(Object.keys(core.PARSE_ERROR_MESSAGES).sort()).toEqual(
      [
        'AMBIGUOUS',
        'BAD_FRACTION',
        'EMPTY',
        'INCHES_OUT_OF_RANGE',
        'MIXED_DECIMAL_FEET',
        'NEGATIVE',
        'NOT_A_LENGTH',
        'TOO_LARGE',
        'ZERO',
      ].sort(),
    );
    for (const message of Object.values(core.PARSE_ERROR_MESSAGES)) expect(message.trim()).not.toBe('');
  });
});
