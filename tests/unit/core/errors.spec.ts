// Black-box tests of src/core/errors.ts and of the public surface of
// src/core/index.ts, written from the contract only (docs/core-notes.md and
// the TSDoc).

import { describe, expect, it } from 'vitest';
import * as core from '../../../src/core/index';
import { CORE_ERROR_CODES, CoreError, bearingDeg } from '../../../src/core/index';
import type { CoreErrorCode } from '../../../src/core/index';

describe('CORE_ERROR_CODES', () => {
  it('lists the 28 documented codes, in the documented order', () => {
    expect(CORE_ERROR_CODES).toEqual([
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
    ]);
  });

  it('has no code twice', () => {
    expect(new Set(CORE_ERROR_CODES).size).toBe(CORE_ERROR_CODES.length);
  });
});

describe('CoreError', () => {
  it('is a real Error subclass with a stable name and code', () => {
    const e = new CoreError('ZERO_LENGTH', 'the two points coincide');
    expect(e).toBeInstanceOf(CoreError);
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('CoreError');
    expect(e.code).toBe('ZERO_LENGTH');
    expect(e.message).toBe('the two points coincide');
    expect(typeof e.stack).toBe('string');
  });

  it('uses the code as the message when none is given, or an empty one', () => {
    expect(new CoreError('NON_FINITE').message).toBe('NON_FINITE');
    expect(new CoreError('NON_FINITE', undefined).message).toBe('NON_FINITE');
    expect(new CoreError('NON_FINITE', '').message).toBe('NON_FINITE');
  });

  it('never has an empty message, for any code', () => {
    for (const code of CORE_ERROR_CODES) {
      const e = new CoreError(code);
      expect(e.code).toBe(code);
      expect(e.message).toBe(code);
      expect(e.name).toBe('CoreError');
    }
  });

  it('can be told apart from other errors when caught', () => {
    let caught: unknown;
    try {
      bearingDeg({ x: 1, y: 1 }, { x: 1, y: 1 });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(CoreError);
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect((caught as CoreError).code).toBe('ZERO_LENGTH');
    expect((caught as CoreError).name).toBe('CoreError');
    expect((caught as CoreError).message.length).toBeGreaterThan(0);
    // the code is one of the list
    const code: CoreErrorCode = (caught as CoreError).code;
    expect(CORE_ERROR_CODES).toContain(code);
  });
});

describe('the public API of src/core (index.ts)', () => {
  it('exports exactly the documented run-time names', () => {
    const expected = [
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
      'MIN_CALIBRATION_BASELINE_PX',
      'SHORT_BASELINE_PX',
      'STANDARD_PAPER_SCALES',
      'STANDARD_SCALE_TOLERANCE_PCT',
      'calibrationBaselineWarning',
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
      // derive
      'calibrationImpact',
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
    ];
    expect(Object.keys(core).sort()).toEqual([...expected].sort());
  });

  it('exports every function as a function', () => {
    const constants = new Set([
      'CORE_ERROR_CODES',
      'CALIBRATION_EDGE_SLACK_PX',
      'MIN_SEGMENT_LENGTH_PX',
      'ROTATIONS',
      'SOURCE_KINDS',
      'ID_ALPHABET',
      'ID_LENGTH',
      'INCH_PRECISIONS',
      'MAX_FORMAT_FEET',
      'MAX_PARSED_FEET',
      'PARSE_ERROR_MESSAGES',
      'MIN_CALIBRATION_BASELINE_PX',
      'SHORT_BASELINE_PX',
      'STANDARD_PAPER_SCALES',
      'STANDARD_SCALE_TOLERANCE_PCT',
      'MAX_ZOOM',
      'DEFAULT_TILE_SIZE',
      'COMMAND_LABELS',
      'COMMAND_TYPES',
      'CURRENT_SCHEMA_VERSION',
      'PROJECT_FILE_FORMAT',
      'migrations',
    ]);
    for (const [name, value] of Object.entries(core)) {
      if (constants.has(name)) {
        expect(typeof value, name).not.toBe('function');
      } else {
        expect(typeof value, name).toBe('function');
      }
    }
  });
});
