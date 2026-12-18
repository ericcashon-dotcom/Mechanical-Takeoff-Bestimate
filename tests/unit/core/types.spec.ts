// Black-box checks of the TYPES the core exports (src/core/index.ts), written
// from the contract only (docs/core-notes.md: C2, C7, C80, C83 to C87, C89,
// C90, and the owner decision OD1).
//
// Types cannot fail at run time. These checks are compiled by
// `npm run typecheck` (tsconfig.json includes tests/), which fails when a
// stored field is missing from a type, has another type than the contract
// gives it, or when an argument type lets the caller pass something the
// contract says is never passed in. Each `it` also asserts one run-time fact,
// so the file reports under vitest as well.

import { describe, expect, expectTypeOf, it } from 'vitest';
import * as core from '../../../src/core/index';
import type {
  Calibration,
  CalibrationPrecision,
  CoreErrorCode,
  CreateRunArgs,
  DocStoreOptions,
  DocValidationResult,
  ImportSheetsArgs,
  NewSheet,
  ParseErrorCode,
  ParseResult,
  PdfPageRecord,
  Point,
  ProjectDoc,
  ProjectFileErrorCode,
  Run,
  Sheet,
  SheetRaster,
  Size,
  Source,
} from '../../../src/core/index';

describe('the stored types carry the fields of the architecture lock', () => {
  it('Source: eight properties, sha256 a string (C80)', () => {
    expectTypeOf<keyof Source>().toEqualTypeOf<'id' | 'kind' | 'file' | 'originalName' | 'byteLength' | 'sha256' | 'pageCount' | 'importedAt'>();
    expectTypeOf<Source['sha256']>().toEqualTypeOf<string>();
    expectTypeOf<Source['file']>().toEqualTypeOf<string>();
    expectTypeOf<Source['kind']>().toEqualTypeOf<'pdf' | 'image' | 'tiff'>();
    expect(core.SOURCE_KINDS).toEqual(['pdf', 'image', 'tiff']);
  });

  it('Calibration: seven properties, the two zooms numbers (C83)', () => {
    expectTypeOf<keyof Calibration>().toEqualTypeOf<'a' | 'b' | 'aZoom' | 'bZoom' | 'distanceFt' | 'enteredText' | 'calibratedAt'>();
    expectTypeOf<Calibration['aZoom']>().toEqualTypeOf<number>();
    expectTypeOf<Calibration['bZoom']>().toEqualTypeOf<number>();
    expectTypeOf<Calibration['distanceFt']>().toEqualTypeOf<number>();
    expectTypeOf<Calibration['enteredText']>().toEqualTypeOf<string>();
    expect(typeof core.setCalibration).toBe('function');
  });

  it('SheetRaster: seven properties; the tag is recorded and never applied; a PDF page record or null (C84)', () => {
    expectTypeOf<keyof SheetRaster>().toEqualTypeOf<'widthPx' | 'heightPx' | 'pxPerInch' | 'pxPerPoint' | 'orientationTag' | 'orientationApplied' | 'pdfPage'>();
    expectTypeOf<SheetRaster['orientationTag']>().toEqualTypeOf<number | null>();
    expectTypeOf<SheetRaster['orientationApplied']>().toEqualTypeOf<false>(); // the literal: `true` does not compile
    expectTypeOf<SheetRaster['pdfPage']>().toEqualTypeOf<PdfPageRecord | null>();
    expectTypeOf<SheetRaster['pxPerInch']>().toEqualTypeOf<number | null>();
    expectTypeOf<SheetRaster['pxPerPoint']>().toEqualTypeOf<number | null>();
    expectTypeOf<keyof PdfPageRecord>().toEqualTypeOf<'view' | 'rotate' | 'userUnit'>();
    expectTypeOf<PdfPageRecord['view']>().toEqualTypeOf<readonly [number, number, number, number]>();
    expectTypeOf<PdfPageRecord['rotate']>().toEqualTypeOf<0 | 90 | 180 | 270>();
    expectTypeOf<PdfPageRecord['userUnit']>().toEqualTypeOf<number>();
    expect(core.ROTATIONS).toEqual([0, 90, 180, 270]);
  });

  it('Sheet and Run: the counter and the number (C85); a run has no stored length', () => {
    expectTypeOf<keyof Sheet>().toEqualTypeOf<'id' | 'name' | 'source' | 'raster' | 'rotation' | 'calibration' | 'nextRunNumber'>();
    expectTypeOf<Sheet['nextRunNumber']>().toEqualTypeOf<number>();
    expectTypeOf<Sheet['calibration']>().toEqualTypeOf<Calibration | null>();
    // Geometry is the source of truth: id, sheet, number, vertices, props. Nothing derived.
    expectTypeOf<keyof Run>().toEqualTypeOf<'id' | 'sheetId' | 'number' | 'vertices' | 'props'>();
    expectTypeOf<Run['number']>().toEqualTypeOf<number>();
    expectTypeOf<Run['props']>().toEqualTypeOf<null>();
    expectTypeOf<keyof ProjectDoc>().toEqualTypeOf<'id' | 'info' | 'sources' | 'sheets' | 'sheetOrder' | 'runs' | 'runOrder'>();
    expect(typeof core.createRun).toBe('function');
  });

  it('the document types are read-only, deeply (C2)', () => {
    // Never called: the assignments below must not compile, and must not run either.
    const neverCalled = (doc: ProjectDoc, sheet: Sheet, run: Run, source: Source, cal: Calibration, page: PdfPageRecord): void => {
      // @ts-expect-error a run's number is read-only
      run.number = 2;
      // @ts-expect-error a sheet's counter is read-only
      sheet.nextRunNumber = 1;
      // @ts-expect-error a source's hash is read-only
      source.sha256 = '';
      // @ts-expect-error a calibration's zoom is read-only
      cal.aZoom = 1;
      // @ts-expect-error the raster is read-only
      sheet.raster.orientationTag = 1;
      // @ts-expect-error the view of a PDF page is a read-only tuple
      page.view[0] = 1;
      // @ts-expect-error the run order is a read-only array
      doc.runOrder.push('x');
      // @ts-expect-error a vertex is read-only
      run.vertices[0].x = 1;
    };
    expect(typeof neverCalled).toBe('function');
  });
});

describe('the argument types let the caller pass only what the contract lets in', () => {
  it('createRun takes an id, a sheet and vertices: a number is never passed in (C85)', () => {
    expectTypeOf<keyof CreateRunArgs>().toEqualTypeOf<'id' | 'sheetId' | 'vertices'>();
    expectTypeOf(core.createRun).parameter(0).toEqualTypeOf<CreateRunArgs>();
    // @ts-expect-error a caller cannot choose the number of a run
    const withNumber: CreateRunArgs = { id: 'Run000000009', sheetId: 'Sht000000009', vertices: [], number: 7 };
    expect(withNumber).toHaveProperty('number', 7); // it compiles only with the directive above
  });

  it('a new sheet comes without rotation, calibration or run counter, and with all seven raster fields (C54, C84, C85)', () => {
    expectTypeOf<keyof NewSheet>().toEqualTypeOf<'id' | 'name' | 'source' | 'raster'>();
    expectTypeOf<NewSheet['raster']>().toEqualTypeOf<SheetRaster>();
    expectTypeOf<keyof ImportSheetsArgs>().toEqualTypeOf<'sources' | 'sheets'>();
    expectTypeOf<ImportSheetsArgs['sources'][number]>().toEqualTypeOf<Source>();
    expectTypeOf<ImportSheetsArgs['sheets'][number]>().toEqualTypeOf<NewSheet>();
    expect(typeof core.importSheets).toBe('function');
  });

  it('setCalibration takes a whole calibration, zooms included (C58, C83)', () => {
    expectTypeOf(core.setCalibration).parameter(1).toEqualTypeOf<Calibration>();
    const noZooms = { a: { x: 0, y: 0 }, b: { x: 9, y: 0 }, distanceFt: 1, enteredText: '1', calibratedAt: '2026-12-18T00:00:00.000Z' };
    // @ts-expect-error a calibration without its zooms is not a calibration
    const command = core.setCalibration('Sht000000009', noZooms);
    expect(command.type).toBe('setCalibration'); // factories never throw (C52)
  });
});

describe('the new functions have the documented signatures', () => {
  it('validateProjectDoc and the store option (C87)', () => {
    expectTypeOf(core.validateProjectDoc).parameter(0).toEqualTypeOf<unknown>();
    expectTypeOf(core.validateProjectDoc).returns.toEqualTypeOf<DocValidationResult>();
    // the verdict: ok alone, or not ok with a path and a problem
    expectTypeOf<{ ok: true }>().toMatchTypeOf<DocValidationResult>();
    expectTypeOf<{ ok: false; path: string; problem: string }>().toMatchTypeOf<DocValidationResult>();
    expectTypeOf<Extract<DocValidationResult, { ok: false }>['path']>().toEqualTypeOf<string>();
    expectTypeOf<Extract<DocValidationResult, { ok: false }>['problem']>().toEqualTypeOf<string>();
    expectTypeOf<keyof Extract<DocValidationResult, { ok: true }>>().toEqualTypeOf<'ok'>();
    // the option is optional, and validateProjectDoc fits it as it is
    expectTypeOf<keyof DocStoreOptions>().toEqualTypeOf<'validate'>();
    expectTypeOf<{}>().toMatchTypeOf<DocStoreOptions>();
    expectTypeOf<{ validate: typeof core.validateProjectDoc }>().toMatchTypeOf<DocStoreOptions>();
    expectTypeOf<NonNullable<DocStoreOptions['validate']>>().parameter(0).toEqualTypeOf<ProjectDoc>();
    expectTypeOf<NonNullable<DocStoreOptions['validate']>>().returns.toEqualTypeOf<DocValidationResult>();
    expectTypeOf(core.createDocStore).parameter(0).toEqualTypeOf<ProjectDoc>();
    expectTypeOf(core.createDocStore).parameter(1).toEqualTypeOf<DocStoreOptions | undefined>();
    expectTypeOf<'INVALID_DOCUMENT'>().toMatchTypeOf<CoreErrorCode>();
    expect(core.CORE_ERROR_CODES).toContain('INVALID_DOCUMENT');
  });

  it('calibrationPrecision, which replaced calibrationBaselineWarning (C89)', () => {
    expectTypeOf(core.calibrationPrecision).parameter(0).toEqualTypeOf<Calibration>();
    expectTypeOf(core.calibrationPrecision).returns.toEqualTypeOf<CalibrationPrecision>();
    expectTypeOf<keyof CalibrationPrecision>().toEqualTypeOf<'estimatedErrorPct' | 'warning'>();
    expectTypeOf<CalibrationPrecision['estimatedErrorPct']>().toEqualTypeOf<number>();
    expectTypeOf<CalibrationPrecision['warning']>().toEqualTypeOf<'zoomed-out' | 'short-baseline' | null>();
    // @ts-expect-error the old function is gone from the public API
    const old: unknown = core.calibrationBaselineWarning;
    expect(old).toBeUndefined();
  });

  it('distanceFt, levelSize and the names module (C90, C86, C82)', () => {
    expectTypeOf(core.distanceFt).parameters.toEqualTypeOf<[Sheet, Point, Point]>();
    expectTypeOf(core.distanceFt).returns.toEqualTypeOf<number>();
    expectTypeOf(core.levelSize).parameters.toEqualTypeOf<[number, number, number]>();
    expectTypeOf(core.levelSize).returns.toEqualTypeOf<Size>();
    expectTypeOf(core.isWindowsDeviceName).parameters.toEqualTypeOf<[string]>();
    expectTypeOf(core.isWindowsDeviceName).returns.toEqualTypeOf<boolean>();
    expectTypeOf(core.projectFolderName).parameters.toEqualTypeOf<[string, readonly string[]]>();
    expectTypeOf(core.projectFolderName).returns.toEqualTypeOf<string>();
    expectTypeOf(core.PROJECT_FOLDER_NAME_MAX_CHARS).toBeNumber();
    expect(core.PROJECT_FOLDER_NAME_MAX_CHARS).toBe(40);
  });
});

describe('the closed lists of codes', () => {
  it('a failed parse of a length has one of nine codes: MIXED_DECIMAL_FEET is one, DECIMAL_FEET is none (OD1)', () => {
    expectTypeOf<ParseErrorCode>().toEqualTypeOf<
      'EMPTY' | 'NOT_A_LENGTH' | 'NEGATIVE' | 'ZERO' | 'INCHES_OUT_OF_RANGE' | 'BAD_FRACTION' | 'MIXED_DECIMAL_FEET' | 'AMBIGUOUS' | 'TOO_LARGE'
    >();
    expectTypeOf<Extract<ParseResult, { ok: false }>['code']>().toEqualTypeOf<ParseErrorCode>();
    expectTypeOf<Extract<ParseResult, { ok: true }>['feet']>().toEqualTypeOf<number>();
    expectTypeOf<Extract<ParseResult, { ok: true }>['normalized']>().toEqualTypeOf<string>();
    // @ts-expect-error there is no DECIMAL_FEET code: a typed decimal is decimal feet and is accepted
    const withdrawn: ParseErrorCode = 'DECIMAL_FEET';
    expect(Object.keys(core.PARSE_ERROR_MESSAGES)).not.toContain(withdrawn);
    expect(Object.keys(core.PARSE_ERROR_MESSAGES)).toHaveLength(9);
  });

  it('a refused project file has one of four codes (C74)', () => {
    expectTypeOf<ProjectFileErrorCode>().toEqualTypeOf<'NOT_JSON' | 'NOT_A_PROJECT' | 'NEWER_VERSION' | 'INVALID'>();
    const result = core.parseProjectFile('');
    expect(result).toMatchObject({ ok: false, code: 'NOT_JSON' });
  });

  it('a CoreError has one of the 29 codes of the list (C7)', () => {
    expectTypeOf<CoreErrorCode>().toEqualTypeOf<(typeof core.CORE_ERROR_CODES)[number]>();
    expectTypeOf<'INVALID_PROJECT_FILE'>().toMatchTypeOf<CoreErrorCode>();
    // @ts-expect-error not a code of the list
    const made: CoreErrorCode = 'DECIMAL_FEET';
    expect(core.CORE_ERROR_CODES as readonly string[]).not.toContain(made);
    expect(core.CORE_ERROR_CODES).toHaveLength(29);
  });
});
