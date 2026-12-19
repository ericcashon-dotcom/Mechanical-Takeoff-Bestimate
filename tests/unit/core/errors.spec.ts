// Black-box tests of src/core/errors.ts and of the public surface of
// src/core/index.ts, written from the contract only (docs/core-notes.md and
// the TSDoc).

import { describe, expect, it } from 'vitest';
import * as core from '../../../src/core/index';
import { CORE_ERROR_CODES, CoreError, bearingDeg } from '../../../src/core/index';
import type { CoreErrorCode } from '../../../src/core/index';

describe('CORE_ERROR_CODES', () => {
  it('lists the 29 documented codes, in the documented order (C7; C87 added INVALID_DOCUMENT, the last)', () => {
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
      'INVALID_DOCUMENT',
    ]);
    expect(CORE_ERROR_CODES).toHaveLength(29);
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
      'CLICK_AIM_ERROR_CSS_PX', // C89
      'CALIBRATION_ERROR_WARN_PCT', // C89
      'calibrationPrecision', // C89: replaced calibrationBaselineWarning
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
      'levelSize', // C86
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
      'sheetsTouchedBy', // C91 (coded 2026-12-19)
      // derive
      'calibrationImpact',
      'distanceFt', // C90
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
      'validateProjectDoc', // C87
      // names (C82)
      'PROJECT_FOLDER_NAME_MAX_CHARS',
      'isWindowsDeviceName',
      'projectFolderName',
    ];
    expect(Object.keys(core).sort()).toEqual([...expected].sort());
  });

  it('no longer exports calibrationBaselineWarning (C89), and exports nothing of what is decided but not yet due', () => {
    const names = Object.keys(core);
    expect(names).not.toContain('calibrationBaselineWarning');
    // internal checks stay internal (C1, C81)
    expect(names).not.toContain('isSourceFileName');
    expect(names).not.toContain('isSha256Hex');
    expect(names).not.toContain('isBareFileName');
    // later in Phase 1 (C92 to C94): not before their time (C91 is coded)
    for (const later of ['paperScaleBasis', 'MAX_PLAUSIBLE_PAPER_IN', 'DEVIATION_SHOWN_ABOVE_PCT', 'parseHint', 'tidyFileView']) {
      expect(names, later).not.toContain(later);
    }
  });

  it('has every threshold as an exported constant with its documented value (C16)', () => {
    expect(core.MIN_SEGMENT_LENGTH_PX).toBe(1e-6);
    expect(core.CALIBRATION_EDGE_SLACK_PX).toBe(1);
    expect(core.MIN_CALIBRATION_BASELINE_PX).toBe(1);
    expect(core.SHORT_BASELINE_PX).toBe(200);
    expect(core.STANDARD_SCALE_TOLERANCE_PCT).toBe(2);
    expect(core.MAX_ZOOM).toBe(16);
    expect(core.DEFAULT_TILE_SIZE).toBe(512);
    expect(core.MAX_PARSED_FEET).toBe(100000);
    expect(core.MAX_FORMAT_FEET).toBe(1e12);
    expect(core.ID_LENGTH).toBe(12);
    expect(core.PROJECT_FOLDER_NAME_MAX_CHARS).toBe(40);
    expect(core.CLICK_AIM_ERROR_CSS_PX).toBe(1);
    expect(core.CALIBRATION_ERROR_WARN_PCT).toBe(0.25);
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
      'CLICK_AIM_ERROR_CSS_PX',
      'CALIBRATION_ERROR_WARN_PCT',
      'PROJECT_FOLDER_NAME_MAX_CHARS',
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
