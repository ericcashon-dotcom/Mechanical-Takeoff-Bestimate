/**
 * White-box tests for `commands.ts`.
 *
 * For every command: its effect, its "no change" cases (C53), every error
 * code it documents, and that a refused command leaves the document exactly
 * as it was — both through the store and when `apply` is called directly on a
 * plain mutable copy (rule 2: everything is checked before the first
 * mutation). Then the rules every command shares: factories never throw and
 * read nothing, nothing of the caller's is kept or frozen, `-0` is stored as
 * `0`, ids are looked up among own properties only, and a new id must be new
 * in the whole document (C3). Last, a property test: random sequences of
 * commands keep a valid document valid, and undo / redo retrace them exactly.
 */

import fc from 'fast-check';
import type { Draft } from 'immer';
import { describe, expect, it } from 'vitest';

import {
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
import type { Command, ImportSheetsArgs, NewSheet } from './commands';
import { runLengthFt } from './derive';
import { CoreError } from './errors';
import type { CoreErrorCode } from './errors';
import type { Calibration, ProjectDoc, SheetRaster, Source, Vertex } from './model';
import { serializeProjectFile, validateProjectDoc } from './projectFile';
import { createDocStore } from './store';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = '2026-12-17T20:55:45.000Z';
const LATER = '2026-12-18T08:00:00.000Z';

const DOC_ID = 'DocId0000001';
const SRC_PDF = 'SrcPdf000001';
const SRC_IMG = 'SrcImg000001';
const SHEET_A = 'SheetA000001';
const SHEET_B = 'SheetB000001';
const SHEET_C = 'SheetC000001'; // not calibrated, no runs
const RUN_1 = 'RunOne000001'; // on A, 3 vertices
const RUN_2 = 'RunTwo000001'; // on B, 2 vertices
const RUN_3 = 'RunThree0001'; // on A, 2 vertices

/** A well-formed vertex id: 'Vtx' and 9 digits. */
function vid(n: number): string {
  return `Vtx${String(n).padStart(9, '0')}`;
}

/** A well-formed id that the base document does not use. */
function freshId(n: number): string {
  return `New${String(n).padStart(9, '0')}`;
}

/** A well-formed SHA-256: 64 lower-case hex digits. (It is the hash of the four bytes "test".) */
const SHA = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';

/** The raster of a 48 x 36 in PDF page rendered at 300 dpi. A new object every time. */
function pdfRaster(): SheetRaster {
  return {
    widthPx: 14400,
    heightPx: 10800,
    pxPerInch: 300,
    pxPerPoint: 300 / 72,
    orientationTag: null,
    orientationApplied: false,
    pdfPage: { view: [0, 0, 3456, 2592], rotate: 0, userUnit: 1 },
  };
}

/** The raster of an image without a resolution or an orientation tag. A new object every time. */
function imageRaster(widthPx: number, heightPx: number, pxPerInch: number | null = null): SheetRaster {
  return { widthPx, heightPx, pxPerInch, pxPerPoint: null, orientationTag: null, orientationApplied: false, pdfPage: null };
}

const CAL_A: Calibration = {
  a: { x: 100, y: 100 },
  b: { x: 400, y: 500 }, // 500 px
  aZoom: 2,
  bZoom: 4,
  distanceFt: 100, // 0.2 ft per pixel
  enteredText: "100'",
  calibratedAt: NOW,
};

const CAL_B: Calibration = {
  a: { x: 0, y: 0 },
  b: { x: 1000, y: 0 },
  aZoom: 1,
  bZoom: 1,
  distanceFt: 50, // 0.05 ft per pixel
  enteredText: '50',
  calibratedAt: NOW,
};

/**
 * A valid document: three sheets (A and B calibrated, C not), three runs.
 * Sheet A has runs number 1 and 2, sheet B run number 1. A new copy every time.
 */
function baseDoc(): ProjectDoc {
  return structuredClone({
    id: DOC_ID,
    info: { name: 'Riverside Clinic', jobNumber: '24-117', takeoffBy: 'Estimator', notes: '', createdAt: NOW },
    sources: {
      [SRC_PDF]: {
        id: SRC_PDF,
        kind: 'pdf',
        file: 'SrcPdf000001.pdf',
        originalName: 'M-101.pdf',
        byteLength: 1048576,
        sha256: SHA,
        pageCount: 2,
        importedAt: NOW,
      },
      [SRC_IMG]: {
        id: SRC_IMG,
        kind: 'image',
        file: 'SrcImg000001.png',
        originalName: 'scan.png',
        byteLength: 2000,
        sha256: SHA,
        pageCount: 1,
        importedAt: NOW,
      },
    },
    sheets: {
      [SHEET_A]: {
        id: SHEET_A,
        name: 'M-101',
        source: { sourceId: SRC_PDF, pageIndex: 0 },
        raster: pdfRaster(),
        rotation: 0,
        calibration: CAL_A,
        nextRunNumber: 3,
      },
      [SHEET_B]: {
        id: SHEET_B,
        name: 'M-102',
        source: { sourceId: SRC_PDF, pageIndex: 1 },
        raster: pdfRaster(),
        rotation: 90,
        calibration: CAL_B,
        nextRunNumber: 2,
      },
      [SHEET_C]: {
        id: SHEET_C,
        name: 'Scan',
        source: { sourceId: SRC_IMG, pageIndex: 0 },
        raster: imageRaster(4000, 3000),
        rotation: 0,
        calibration: null,
        nextRunNumber: 1,
      },
    },
    sheetOrder: [SHEET_A, SHEET_B, SHEET_C],
    runs: {
      [RUN_1]: {
        id: RUN_1,
        sheetId: SHEET_A,
        number: 1,
        vertices: [
          { id: vid(1), x: 0, y: 0 },
          { id: vid(2), x: 300, y: 400 },
          { id: vid(3), x: 300, y: 1000 },
        ],
        props: null,
      },
      [RUN_2]: {
        id: RUN_2,
        sheetId: SHEET_B,
        number: 1,
        vertices: [
          { id: vid(4), x: 0, y: 0 },
          { id: vid(5), x: 100, y: 0 },
        ],
        props: null,
      },
      [RUN_3]: {
        id: RUN_3,
        sheetId: SHEET_A,
        number: 2,
        vertices: [
          { id: vid(6), x: 0, y: 0 },
          { id: vid(7), x: 50, y: 0 },
        ],
        props: null,
      },
    },
    runOrder: [RUN_1, RUN_2, RUN_3],
  } satisfies ProjectDoc);
}

/** A document with no sources, sheets or runs. */
function emptyDoc(): ProjectDoc {
  return { ...baseDoc(), sources: {}, sheets: {}, sheetOrder: [], runs: {}, runOrder: [] };
}

/** Whether `doc` is valid by the rules of `model.ts`: the file writer validates exactly those. */
function isValidDoc(doc: ProjectDoc): boolean {
  try {
    serializeProjectFile({
      format: 'pipe-takeoff-project',
      schemaVersion: 1,
      appVersion: 'test',
      savedAt: NOW,
      doc,
      view: { currentSheetId: null, sheets: {} },
    });
    return true;
  } catch (error) {
    if (error instanceof CoreError && error.code === 'INVALID_PROJECT_FILE') return false;
    throw error;
  }
}

/** Lets a test pass a value of the wrong type where the declared type forbids it. */
function bad<T>(value: unknown): T {
  return value as T;
}

/** The code of the CoreError `action` throws; fails when it does not throw one. */
function thrownCode(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof CoreError) return error.code;
    throw error;
  }
  throw new Error('expected a CoreError, but nothing was thrown');
}

/** Applies `command` to `doc` through a fresh store and returns the store. Fails if it throws. */
function storeAfter(doc: ProjectDoc, command: Command): ReturnType<typeof createDocStore> {
  const store = createDocStore(structuredClone(doc));
  store.dispatch(command);
  return store;
}

/** The document after `command`, applied to a copy of `doc` through a store. */
function after(doc: ProjectDoc, command: Command): ProjectDoc {
  return storeAfter(doc, command).getState();
}

/** Asserts that `command` changes nothing on `doc`: dispatch returns false, no history, same state object. */
function expectNoChange(doc: ProjectDoc, command: Command): void {
  const store = createDocStore(structuredClone(doc));
  const before = store.getState();
  expect(store.dispatch(command)).toBe(false);
  expect(store.getState()).toBe(before);
  expect(store.revision).toBe(0);
  expect(store.canUndo).toBe(false);
}

/**
 * Asserts that `command` is refused on `doc` with `code`, and that it changes
 * nothing: neither through a store nor when `apply` runs on a plain mutable
 * copy (where nothing would undo a premature write).
 */
function expectRefused(doc: ProjectDoc, command: Command, code: CoreErrorCode): void {
  const plainCopy = structuredClone(doc);
  expect(thrownCode(() => command.apply(plainCopy as Draft<ProjectDoc>))).toBe(code);
  expect(plainCopy).toEqual(doc);

  const store = createDocStore(structuredClone(doc));
  const before = store.getState();
  expect(thrownCode(() => store.dispatch(command))).toBe(code);
  expect(store.getState()).toBe(before);
  expect(store.revision).toBe(0);
  expect(store.canUndo).toBe(false);
}

// ---------------------------------------------------------------------------
// Shared rules
// ---------------------------------------------------------------------------

describe('fixtures', () => {
  it('the base document and the empty document are valid', () => {
    expect(isValidDoc(baseDoc())).toBe(true);
    expect(isValidDoc(emptyDoc())).toBe(true);
  });
});

describe('command types and labels', () => {
  it('lists the eleven Phase 1 commands with their fixed labels', () => {
    expect(COMMAND_TYPES).toEqual([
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
    ]);
    expect(COMMAND_LABELS).toEqual({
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
    });
  });

  it('every factory makes a command with its type, its label and an apply function', () => {
    const commands: Command[] = [
      importSheets({ sources: [], sheets: [] }),
      renameSheet(SHEET_A, 'x'),
      reorderSheets([]),
      deleteSheets([]),
      rotateSheet(SHEET_A, 1),
      setCalibration(SHEET_A, CAL_A),
      createRun({ id: RUN_1, sheetId: SHEET_A, vertices: [] }),
      appendVertex(RUN_1, { id: vid(1), x: 0, y: 0 }),
      removeLastVertex(RUN_1),
      deleteRuns([]),
      updateProjectInfo({}),
    ];
    expect(commands.map((command) => command.type)).toEqual([...COMMAND_TYPES]);
    for (const command of commands) {
      expect(command.label).toBe(COMMAND_LABELS[command.type as keyof typeof COMMAND_LABELS]);
      expect(typeof command.apply).toBe('function');
    }
  });
});

describe('factories never throw and read nothing (C52)', () => {
  /** An object that throws as soon as anything reads it. */
  const untouchable = new Proxy(
    {},
    {
      get(): never {
        throw new Error('the factory read its argument');
      },
      has(): never {
        throw new Error('the factory read its argument');
      },
      ownKeys(): never {
        throw new Error('the factory read its argument');
      },
    },
  );

  it('accepts any argument without looking at it', () => {
    for (const value of [undefined, null, 42, 'text', untouchable]) {
      expect(() => importSheets(bad(value))).not.toThrow();
      expect(() => renameSheet(bad(value), bad(value))).not.toThrow();
      expect(() => reorderSheets(bad(value))).not.toThrow();
      expect(() => deleteSheets(bad(value))).not.toThrow();
      expect(() => rotateSheet(bad(value), bad(value))).not.toThrow();
      expect(() => setCalibration(bad(value), bad(value))).not.toThrow();
      expect(() => createRun(bad(value))).not.toThrow();
      expect(() => appendVertex(bad(value), bad(value))).not.toThrow();
      expect(() => removeLastVertex(bad(value))).not.toThrow();
      expect(() => deleteRuns(bad(value))).not.toThrow();
      expect(() => updateProjectInfo(bad(value))).not.toThrow();
    }
  });

  it('reads the arguments when apply runs, not when the command is made', () => {
    const args = { sources: [] as Source[], sheets: [] as NewSheet[] };
    const command = importSheets(args);
    args.sheets.push({
      id: freshId(1),
      name: 'Late',
      source: { sourceId: SRC_IMG, pageIndex: 0 },
      raster: imageRaster(10, 10),
    });
    expect(after(baseDoc(), command).sheetOrder).toEqual([SHEET_A, SHEET_B, SHEET_C, freshId(1)]);
  });
});

describe('ids are looked up among own properties only (C15)', () => {
  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf'])(
    '%s is an unknown sheet or run',
    (name) => {
      const doc = baseDoc();
      expectRefused(doc, renameSheet(name, 'x'), 'UNKNOWN_SHEET');
      expectRefused(doc, rotateSheet(name, 1), 'UNKNOWN_SHEET');
      expectRefused(doc, setCalibration(name, CAL_A), 'UNKNOWN_SHEET');
      expectRefused(doc, deleteSheets([name]), 'UNKNOWN_SHEET');
      expectRefused(
        doc,
        createRun({ id: freshId(1), sheetId: name, vertices: [{ id: freshId(2), x: 0, y: 0 }, { id: freshId(3), x: 1, y: 0 }] }),
        'UNKNOWN_SHEET',
      );
      expectRefused(doc, appendVertex(name, { id: freshId(1), x: 5, y: 5 }), 'UNKNOWN_RUN');
      expectRefused(doc, removeLastVertex(name), 'UNKNOWN_RUN');
      expectRefused(doc, deleteRuns([name]), 'UNKNOWN_RUN');
      expectRefused(
        doc,
        importSheets({
          sources: [],
          sheets: [
            {
              id: freshId(1),
              name: 'x',
              source: { sourceId: name, pageIndex: 0 },
              raster: imageRaster(1, 1),
            },
          ],
        }),
        'UNKNOWN_SOURCE',
      );
    },
  );

  it('an id that is not a string is unknown too', () => {
    const doc = baseDoc();
    expectRefused(doc, renameSheet(bad(5), 'x'), 'UNKNOWN_SHEET');
    expectRefused(doc, deleteSheets(bad([null])), 'UNKNOWN_SHEET');
    expectRefused(doc, removeLastVertex(bad({})), 'UNKNOWN_RUN');
    expectRefused(doc, deleteRuns(bad([7])), 'UNKNOWN_RUN');
  });
});

// ---------------------------------------------------------------------------
// importSheets
// ---------------------------------------------------------------------------

describe('importSheets', () => {
  const NEW_SRC = freshId(10);

  function newSource(overrides: Record<string, unknown> = {}): Source {
    return bad({
      id: NEW_SRC,
      kind: 'tiff',
      file: 'New000000010.tif',
      originalName: 'P-201 (rev 2).tif',
      byteLength: 0,
      sha256: SHA,
      pageCount: 3,
      importedAt: LATER,
      ...overrides,
    });
  }

  function newSheet(n: number, overrides: Record<string, unknown> = {}): NewSheet {
    return bad({
      id: freshId(n),
      name: ` P-20${n} `,
      source: { sourceId: NEW_SRC, pageIndex: n % 3 },
      raster: imageRaster(7200, 5400, 150),
      ...overrides,
    });
  }

  /** A sheet whose raster is `imageRaster(100, 100)` with `overrides` on top. */
  function sheetWithRaster(overrides: Record<string, unknown>): NewSheet {
    return newSheet(1, { raster: { ...imageRaster(100, 100), ...overrides } });
  }

  /** A sheet of the document's PDF source whose raster is `pdfRaster()` with `pdfPageOverrides` on top of its `pdfPage`. */
  function sheetWithPdfPage(pdfPageOverrides: Record<string, unknown>): NewSheet {
    const raster = pdfRaster();
    return newSheet(1, { source: { sourceId: SRC_PDF, pageIndex: 1 }, raster: { ...raster, pdfPage: { ...raster.pdfPage, ...pdfPageOverrides } } });
  }

  it('adds sources and sheets, unrotated, uncalibrated and with run numbers starting at 1, in the order given', () => {
    const doc = after(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(2), newSheet(1)] }));
    expect(doc.sources[NEW_SRC]).toEqual({
      id: NEW_SRC,
      kind: 'tiff',
      file: 'New000000010.tif',
      originalName: 'P-201 (rev 2).tif',
      byteLength: 0,
      sha256: SHA,
      pageCount: 3,
      importedAt: LATER,
    });
    expect(Object.keys(doc.sources[NEW_SRC] ?? {})).toHaveLength(8);
    expect(doc.sheets[freshId(1)]).toEqual({
      id: freshId(1),
      name: 'P-201',
      source: { sourceId: NEW_SRC, pageIndex: 1 },
      raster: {
        widthPx: 7200,
        heightPx: 5400,
        pxPerInch: 150,
        pxPerPoint: null,
        orientationTag: null,
        orientationApplied: false,
        pdfPage: null,
      },
      rotation: 0,
      calibration: null,
      nextRunNumber: 1,
    });
    expect(doc.sheetOrder).toEqual([SHEET_A, SHEET_B, SHEET_C, freshId(2), freshId(1)]);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('lets a sheet show a page of a source already in the document, and allows a source without sheets', () => {
    const sheet = newSheet(1, { source: { sourceId: SRC_PDF, pageIndex: 1 }, raster: pdfRaster() });
    const doc = after(baseDoc(), importSheets({ sources: [newSource()], sheets: [sheet] }));
    expect(doc.sheets[freshId(1)]?.source).toEqual({ sourceId: SRC_PDF, pageIndex: 1 });
    expect(Object.keys(doc.sources)).toContain(NEW_SRC);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('stores fresh copies of exactly the documented fields and leaves the caller objects unfrozen', () => {
    const source = newSource({ colour: 'red', kind: 'pdf', file: 'New000000010.pdf' });
    const sheet = newSheet(1, {
      rotation: 90,
      calibration: CAL_A,
      extra: true,
      nextRunNumber: 12,
      source: { sourceId: NEW_SRC, pageIndex: 0, page: 7 },
      raster: {
        widthPx: 10,
        heightPx: 20,
        pxPerInch: 72,
        pxPerPoint: 1,
        orientationTag: null,
        orientationApplied: false,
        pdfPage: { view: [0, 0, 10, 20], rotate: 0, userUnit: 1 },
        dpi: 72,
      },
    });
    const args: ImportSheetsArgs = { sources: [source], sheets: [sheet] };
    const doc = after(baseDoc(), importSheets(args));

    expect(doc.sources[NEW_SRC]).not.toHaveProperty('colour');
    expect(doc.sheets[freshId(1)]).toEqual({
      id: freshId(1),
      name: 'P-201',
      source: { sourceId: NEW_SRC, pageIndex: 0 },
      raster: {
        widthPx: 10,
        heightPx: 20,
        pxPerInch: 72,
        pxPerPoint: 1,
        orientationTag: null,
        orientationApplied: false,
        pdfPage: { view: [0, 0, 10, 20], rotate: 0, userUnit: 1 },
      },
      rotation: 0,
      calibration: null,
      nextRunNumber: 1,
    });
    expect(doc.sources[NEW_SRC]).not.toBe(source);
    expect(doc.sheets[freshId(1)]?.source).not.toBe(sheet.source);
    expect(doc.sheets[freshId(1)]?.raster).not.toBe(sheet.raster);
    expect(doc.sheets[freshId(1)]?.raster.pdfPage).not.toBe(sheet.raster.pdfPage);
    expect(doc.sheets[freshId(1)]?.raster.pdfPage?.view).not.toBe(sheet.raster.pdfPage?.view);
    for (const value of [
      args,
      args.sources,
      args.sheets,
      source,
      sheet,
      sheet.source,
      sheet.raster,
      sheet.raster.pdfPage,
      sheet.raster.pdfPage?.view,
    ]) {
      expect(Object.isFrozen(value)).toBe(false);
    }
  });

  it('stores -0 as 0', () => {
    const doc = after(
      baseDoc(),
      importSheets({
        sources: [newSource({ byteLength: -0 })],
        sheets: [newSheet(1, { source: { sourceId: NEW_SRC, pageIndex: -0 } })],
      }),
    );
    expect(Object.is(doc.sources[NEW_SRC]?.byteLength, 0)).toBe(true);
    expect(Object.is(doc.sheets[freshId(1)]?.source.pageIndex, 0)).toBe(true);

    const withTag = after(baseDoc(), importSheets({ sources: [newSource()], sheets: [sheetWithRaster({ orientationTag: -0 })] }));
    expect(Object.is(withTag.sheets[freshId(1)]?.raster.orientationTag, 0)).toBe(true);
    const withView = after(
      baseDoc(),
      importSheets({ sources: [newSource()], sheets: [sheetWithPdfPage({ view: [-0, -0, 3456, 2592], rotate: -0 })] }),
    );
    expect(withView.sheets[freshId(1)]?.raster.pdfPage?.view.map((n) => Object.is(n, -0))).toEqual([false, false, false, false]);
    expect(Object.is(withView.sheets[freshId(1)]?.raster.pdfPage?.rotate, 0)).toBe(true);
  });

  it('changes nothing when both lists are empty', () => {
    expectNoChange(baseDoc(), importSheets({ sources: [], sheets: [] }));
    expectNoChange(emptyDoc(), importSheets({ sources: [], sheets: [] }));
  });

  it('is atomic: one bad sheet and nothing is added', () => {
    const command = importSheets({
      sources: [newSource()],
      sheets: [newSheet(1), newSheet(2, { name: '  ' })],
    });
    expectRefused(baseDoc(), command, 'EMPTY_NAME');
  });

  it('refuses a malformed argument with INVALID_ARGUMENT', () => {
    const doc = baseDoc();
    for (const args of [null, undefined, 5, [], { sources: [] }, { sheets: [] }, { sources: {}, sheets: [] }]) {
      expectRefused(doc, importSheets(bad(args)), 'INVALID_ARGUMENT');
    }
    expectRefused(doc, importSheets({ sources: [bad(null)], sheets: [] }), 'INVALID_ARGUMENT');
    expectRefused(doc, importSheets({ sources: [], sheets: [bad('sheet')] }), 'INVALID_ARGUMENT');
  });

  it.each([
    ['kind', 'png'],
    ['kind', undefined],
    ['file', ''],
    ['file', 'sub/file.pdf'],
    ['file', 'sub\\file.pdf'],
    ['file', '.'],
    ['file', '..'],
    ['file', 5],
    ['file', undefined],
    // C81: exactly <id>.<ext>, with the source's own id and the lower-case extension of its kind (here: tiff)
    ['file', 'D:x.pdf'],
    ['file', 'a.pdf:evil'],
    ['file', 'CON'],
    ['file', 'x.pdf.'],
    ['file', 'New000000010'],
    ['file', 'New000000010.'],
    ['file', 'New000000010.tif.'],
    ['file', 'New000000010.tif '],
    ['file', ' New000000010.tif'],
    ['file', 'New000000010.tif:evil'],
    ['file', 'New000000010.TIF'],
    ['file', 'New000000010.tiff'],
    ['file', 'New000000010.pdf'],
    ['file', 'New000000010.png'],
    ['file', 'New000000010.jpg'],
    ['file', 'new000000010.tif'],
    ['file', 'SrcPdf000001.tif'], // another source's id
    ['file', 'New000000011.tif'],
    // C80: exactly 64 characters of [0-9a-f]
    ['sha256', SHA.slice(0, 63)],
    ['sha256', `${SHA}0`],
    ['sha256', SHA.toUpperCase()],
    ['sha256', `g${SHA.slice(1)}`],
    ['sha256', `${SHA.slice(0, 63)}\n`],
    ['sha256', ` ${SHA.slice(1)}`],
    ['sha256', ''],
    ['sha256', undefined],
    ['sha256', null],
    ['sha256', 5],
    ['originalName', 5],
    ['originalName', undefined],
    ['byteLength', -1],
    ['byteLength', 1.5],
    ['byteLength', 2 ** 53],
    ['byteLength', '100'],
    ['byteLength', NaN],
    ['pageCount', 0],
    ['pageCount', 1.5],
    ['pageCount', -1],
    ['pageCount', Infinity],
  ])('refuses a source with %s %j (INVALID_ARGUMENT)', (field, value) => {
    expectRefused(baseDoc(), importSheets({ sources: [newSource({ [field]: value })], sheets: [] }), 'INVALID_ARGUMENT');
  });

  it('accepts the edge values of a source', () => {
    const doc = after(
      baseDoc(),
      importSheets({
        sources: [newSource({ byteLength: 2 ** 53 - 1, pageCount: 1, originalName: '', sha256: '0'.repeat(64) })],
        sheets: [],
      }),
    );
    expect(doc.sources[NEW_SRC]?.byteLength).toBe(2 ** 53 - 1);
    expect(doc.sources[NEW_SRC]?.sha256).toBe('0'.repeat(64));
    expect(isValidDoc(doc)).toBe(true);
  });

  it.each([
    ['pdf', 'pdf', true],
    ['pdf', 'png', false],
    ['pdf', 'jpg', false],
    ['pdf', 'tif', false],
    ['image', 'png', true],
    ['image', 'jpg', true],
    ['image', 'pdf', false],
    ['image', 'tif', false],
    ['image', 'jpeg', false],
    ['image', 'PNG', false],
    ['tiff', 'tif', true],
    ['tiff', 'tiff', false],
    ['tiff', 'png', false],
    ['tiff', 'pdf', false],
  ] as const)('a source of kind %s named <id>.%s: accepted %s (C81)', (kind, extension, accepted) => {
    const command = importSheets({ sources: [newSource({ kind, file: `${NEW_SRC}.${extension}` })], sheets: [] });
    if (accepted) {
      const doc = after(baseDoc(), command);
      expect(doc.sources[NEW_SRC]?.file).toBe(`${NEW_SRC}.${extension}`);
      expect(isValidDoc(doc)).toBe(true);
    } else {
      expectRefused(baseDoc(), command, 'INVALID_ARGUMENT');
    }
  });

  it('refuses a source whose importedAt is not canonical (INVALID_TIMESTAMP)', () => {
    for (const importedAt of ['2026-12-17', '2026-12-17T20:55:45Z', 0, undefined]) {
      expectRefused(baseDoc(), importSheets({ sources: [newSource({ importedAt })], sheets: [] }), 'INVALID_TIMESTAMP');
    }
  });

  it('refuses malformed ids (INVALID_ID)', () => {
    for (const id of ['short', 'Ab3xK9mQ2pL_', 12345678901, undefined]) {
      expectRefused(baseDoc(), importSheets({ sources: [newSource({ id })], sheets: [] }), 'INVALID_ID');
      expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(1, { id })] }), 'INVALID_ID');
    }
  });

  it('refuses an id in use anywhere in the document, or given twice (DUPLICATE_ID)', () => {
    const doc = baseDoc();
    for (const used of [DOC_ID, SRC_PDF, SHEET_A, RUN_2, vid(7)]) {
      expectRefused(doc, importSheets({ sources: [newSource({ id: used })], sheets: [] }), 'DUPLICATE_ID');
      expectRefused(doc, importSheets({ sources: [newSource()], sheets: [newSheet(1, { id: used })] }), 'DUPLICATE_ID');
    }
    // the same id twice in one command: two sources, two sheets, a source and a sheet
    expectRefused(doc, importSheets({ sources: [newSource(), newSource()], sheets: [] }), 'DUPLICATE_ID');
    expectRefused(doc, importSheets({ sources: [newSource()], sheets: [newSheet(1), newSheet(1)] }), 'DUPLICATE_ID');
    expectRefused(doc, importSheets({ sources: [newSource()], sheets: [newSheet(1, { id: NEW_SRC })] }), 'DUPLICATE_ID');
  });

  it('refuses a name that is not a string (INVALID_ARGUMENT) or is blank (EMPTY_NAME)', () => {
    expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(1, { name: 5 })] }), 'INVALID_ARGUMENT');
    for (const name of ['', ' ', '\t\n', '\u00A0']) {
      expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(1, { name })] }), 'EMPTY_NAME');
    }
  });

  it('refuses a sheet of an unknown source (UNKNOWN_SOURCE)', () => {
    for (const sourceId of [freshId(99), SHEET_A, 5, undefined]) {
      expectRefused(
        baseDoc(),
        importSheets({ sources: [newSource()], sheets: [newSheet(1, { source: { sourceId, pageIndex: 0 } })] }),
        'UNKNOWN_SOURCE',
      );
    }
  });

  it('refuses a source reference that is not an object (INVALID_ARGUMENT)', () => {
    expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(1, { source: null })] }), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(1, { raster: 'x' })] }), 'INVALID_ARGUMENT');
  });

  it.each([-1, 3, 0.5, NaN, Infinity, '0', null])('refuses page index %j of a 3-page source (PAGE_INDEX_OUT_OF_RANGE)', (pageIndex) => {
    expectRefused(
      baseDoc(),
      importSheets({ sources: [newSource()], sheets: [newSheet(1, { source: { sourceId: NEW_SRC, pageIndex } })] }),
      'PAGE_INDEX_OUT_OF_RANGE',
    );
  });

  it('checks the page index against the pages of a source already in the document', () => {
    const sheet = newSheet(1, { source: { sourceId: SRC_IMG, pageIndex: 1 } });
    expectRefused(baseDoc(), importSheets({ sources: [], sheets: [sheet] }), 'PAGE_INDEX_OUT_OF_RANGE');
  });

  it.each([0, -5, 1.5, NaN, Infinity, 2 ** 53, '100', null])('refuses raster size %j (INVALID_RASTER_SIZE)', (size) => {
    for (const field of ['widthPx', 'heightPx']) {
      const raster = { ...imageRaster(100, 100), [field]: size };
      expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(1, { raster })] }), 'INVALID_RASTER_SIZE');
    }
  });

  it('refuses a resolution that is neither null nor a finite number above 0', () => {
    const cases: Array<[unknown, CoreErrorCode]> = [
      [0, 'INVALID_ARGUMENT'],
      [-0, 'INVALID_ARGUMENT'],
      [-300, 'INVALID_ARGUMENT'],
      ['300', 'INVALID_ARGUMENT'],
      [undefined, 'INVALID_ARGUMENT'],
      [NaN, 'NON_FINITE'],
      [Infinity, 'NON_FINITE'],
      [-Infinity, 'NON_FINITE'],
    ];
    for (const [value, code] of cases) {
      for (const field of ['pxPerInch', 'pxPerPoint']) {
        const raster = { ...imageRaster(100, 100), [field]: value };
        expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(1, { raster })] }), code);
      }
    }
  });

  // C84: the orientation tag and the PDF page record

  it('stores an image raster with its orientation tag and a PDF raster with its page record', () => {
    const tagged = after(baseDoc(), importSheets({ sources: [newSource()], sheets: [sheetWithRaster({ orientationTag: 6 })] }));
    expect(tagged.sheets[freshId(1)]?.raster).toEqual({ ...imageRaster(100, 100), orientationTag: 6 });
    expect(isValidDoc(tagged)).toBe(true);

    const page = { view: [-10.5, 20, 601.5, 812], rotate: 90, userUnit: 2 };
    const pdf = after(baseDoc(), importSheets({ sources: [newSource()], sheets: [sheetWithPdfPage(page)] }));
    expect(pdf.sheets[freshId(1)]?.raster).toEqual({ ...pdfRaster(), pdfPage: page });
    expect(isValidDoc(pdf)).toBe(true);
  });

  it.each([0, 1, 8, 9, 274, 65535])('records the orientation tag %d as found, also when it is not one of 1 to 8', (tag) => {
    const doc = after(baseDoc(), importSheets({ sources: [newSource()], sheets: [sheetWithRaster({ orientationTag: tag })] }));
    expect(doc.sheets[freshId(1)]?.raster.orientationTag).toBe(tag);
    expect(isValidDoc(doc)).toBe(true);
  });

  it.each([-1, 1.5, 65536, NaN, Infinity, '6', undefined, true])('refuses the orientation tag %j (INVALID_ARGUMENT)', (tag) => {
    expectRefused(
      baseDoc(),
      importSheets({ sources: [newSource()], sheets: [sheetWithRaster({ orientationTag: tag })] }),
      'INVALID_ARGUMENT',
    );
  });

  it.each([true, null, undefined, 0, 'false'])('refuses orientationApplied %j: it is always false (INVALID_ARGUMENT)', (value) => {
    expectRefused(
      baseDoc(),
      importSheets({ sources: [newSource()], sheets: [sheetWithRaster({ orientationApplied: value })] }),
      'INVALID_ARGUMENT',
    );
  });

  it('refuses a raster with a field missing (INVALID_ARGUMENT)', () => {
    for (const field of ['pxPerInch', 'pxPerPoint', 'orientationTag', 'orientationApplied', 'pdfPage']) {
      const raster: Record<string, unknown> = { ...pdfRaster() };
      delete raster[field];
      expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(1, { raster })] }), 'INVALID_ARGUMENT');
    }
  });

  it('refuses a malformed pdfPage', () => {
    const cases: Array<[Record<string, unknown>, CoreErrorCode]> = [
      [{ view: [0, 0, 612] }, 'INVALID_ARGUMENT'], // three numbers
      [{ view: [0, 0, 612, 792, 0] }, 'INVALID_ARGUMENT'],
      [{ view: [] }, 'INVALID_ARGUMENT'],
      [{ view: '0 0 612 792' }, 'INVALID_ARGUMENT'],
      [{ view: undefined }, 'INVALID_ARGUMENT'],
      [{ view: { 0: 0, 1: 0, 2: 612, 3: 792, length: 4 } }, 'INVALID_ARGUMENT'],
      [{ view: [0, 0, '612', 792] }, 'INVALID_ARGUMENT'],
      [{ view: [0, 0, null, 792] }, 'INVALID_ARGUMENT'],
      [{ view: [0, NaN, 612, 792] }, 'NON_FINITE'],
      [{ view: [0, 0, 612, Infinity] }, 'NON_FINITE'],
      [{ rotate: 45 }, 'INVALID_ARGUMENT'],
      [{ rotate: 360 }, 'INVALID_ARGUMENT'],
      [{ rotate: -90 }, 'INVALID_ARGUMENT'],
      [{ rotate: '90' }, 'INVALID_ARGUMENT'],
      [{ rotate: NaN }, 'INVALID_ARGUMENT'],
      [{ rotate: undefined }, 'INVALID_ARGUMENT'],
      [{ userUnit: 0 }, 'INVALID_ARGUMENT'],
      [{ userUnit: -1 }, 'INVALID_ARGUMENT'],
      [{ userUnit: '1' }, 'INVALID_ARGUMENT'],
      [{ userUnit: undefined }, 'INVALID_ARGUMENT'],
      [{ userUnit: NaN }, 'NON_FINITE'],
      [{ userUnit: Infinity }, 'NON_FINITE'],
      [{ mediaBox: [0, 0, 612, 792] }, 'INVALID_ARGUMENT'], // exactly the three properties
    ];
    for (const [overrides, code] of cases) {
      expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [sheetWithPdfPage(overrides)] }), code);
    }
    for (const pdfPage of ['page', 5, [0, 0, 612, 792], undefined]) {
      const raster = { ...pdfRaster(), pdfPage };
      expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(1, { raster })] }), 'INVALID_ARGUMENT');
    }
  });

  it('refuses a raster whose fields do not belong together (INVALID_ARGUMENT)', () => {
    const page = { view: [0, 0, 612, 792], rotate: 0, userUnit: 1 };
    for (const raster of [
      { ...imageRaster(100, 100), pdfPage: page }, // pdfPage set while pxPerPoint is null
      { ...pdfRaster(), pdfPage: null }, // and the reverse
      { ...pdfRaster(), orientationTag: 1 }, // a PDF page has no orientation tag
    ]) {
      expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [newSheet(1, { raster })] }), 'INVALID_ARGUMENT');
    }
  });

  // C103: the raster is tied to the kind of its source, and a PDF page's pxPerInch to its pxPerPoint

  it('ties the raster to the kind of its source, and pxPerInch to 72 x pxPerPoint on a PDF page (C103, INVALID_ARGUMENT)', () => {
    const sources = [
      newSource({ id: freshId(11), kind: 'pdf', file: `${freshId(11)}.pdf` }),
      newSource({ id: freshId(12), kind: 'image', file: `${freshId(12)}.png` }),
      newSource({ id: freshId(13), kind: 'tiff', file: `${freshId(13)}.tif` }),
    ];
    const refused: [string, NewSheet][] = [
      ['image-shaped, on the PDF', newSheet(1, { source: { sourceId: freshId(11), pageIndex: 0 }, raster: imageRaster(100, 100, 72) })],
      ['PDF-shaped, on the PNG', newSheet(2, { source: { sourceId: freshId(12), pageIndex: 0 }, raster: pdfRaster() })],
      ['PDF-shaped, on the TIFF', newSheet(3, { source: { sourceId: freshId(13), pageIndex: 0 }, raster: pdfRaster() })],
      ['pxPerInch not 72 x pxPerPoint', newSheet(4, { source: { sourceId: freshId(11), pageIndex: 1 }, raster: { ...pdfRaster(), pxPerInch: 150 } })],
      ['pxPerInch null on a PDF page', newSheet(5, { source: { sourceId: freshId(11), pageIndex: 2 }, raster: { ...pdfRaster(), pxPerInch: null } })],
      ['a sheet of a source already in the document', newSheet(6, { source: { sourceId: SRC_IMG, pageIndex: 0 }, raster: pdfRaster() })],
    ];
    for (const [what, sheet] of refused) {
      // Refused for the tie itself, not for something else about the sheet.
      expect(() => importSheets({ sources, sheets: [sheet] }).apply(structuredClone(baseDoc()) as Draft<ProjectDoc>), what).toThrow(/raster\.(pxPerPoint|pxPerInch)/);
      expectRefused(baseDoc(), importSheets({ sources, sheets: [sheet] }), 'INVALID_ARGUMENT');
    }
    const accepted = [
      newSheet(1, { source: { sourceId: freshId(11), pageIndex: 0 }, raster: pdfRaster() }),
      newSheet(2, { source: { sourceId: freshId(12), pageIndex: 0 }, raster: imageRaster(100, 100, 72) }),
      newSheet(3, { source: { sourceId: freshId(13), pageIndex: 0 }, raster: imageRaster(100, 100, null) }),
      newSheet(4, { source: { sourceId: freshId(11), pageIndex: 1 }, raster: { ...pdfRaster(), pxPerPoint: 0.1, pxPerInch: 72 * 0.1 } }),
    ];
    const doc = after(baseDoc(), importSheets({ sources, sheets: accepted }));
    expect(isValidDoc(doc)).toBe(true);
    expect(doc.sheets[freshId(4)]?.raster.pxPerInch).toBe(72 * 0.1);
  });

  // C104: a hole in an array is an entry whose value is undefined

  it('refuses a hole in the PDF page view like any entry that is not a number (INVALID_ARGUMENT, C104)', () => {
    for (const index of [0, 1, 2, 3]) {
      const view: unknown[] = [0, 0, 612, 792];
      delete view[index];
      expect(view).toHaveLength(4);
      expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [sheetWithPdfPage({ view })] }), 'INVALID_ARGUMENT');
    }
    const view = new Array<number>(4);
    expectRefused(baseDoc(), importSheets({ sources: [newSource()], sheets: [sheetWithPdfPage({ view })] }), 'INVALID_ARGUMENT');
    // the message names the entry, as for a stated undefined
    const holed: unknown[] = [0, 0, 612, 792];
    delete holed[2];
    const store = createDocStore(baseDoc());
    expect(() => store.dispatch(importSheets({ sources: [newSource()], sheets: [sheetWithPdfPage({ view: holed })] }))).toThrow(
      /view\[2\] must be a number, got undefined/,
    );
  });

  it('refuses a hole in the list of sources or of sheets like any entry that is not an object (INVALID_ARGUMENT, C104)', () => {
    const sources: unknown[] = [newSource(), newSource({ id: freshId(11), file: `${freshId(11)}.tif` })];
    delete sources[0];
    expectRefused(baseDoc(), importSheets(bad({ sources, sheets: [] })), 'INVALID_ARGUMENT');
    const sheets: unknown[] = [newSheet(1), newSheet(2)];
    delete sheets[1];
    expectRefused(baseDoc(), importSheets(bad({ sources: [newSource()], sheets })), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), importSheets(bad({ sources: new Array<Source>(1), sheets: [] })), 'INVALID_ARGUMENT');
  });
});

// ---------------------------------------------------------------------------
// renameSheet
// ---------------------------------------------------------------------------

describe('renameSheet', () => {
  it('stores the name trimmed at both ends, keeping white space inside', () => {
    const doc = after(baseDoc(), renameSheet(SHEET_A, '  P-101  Level 1 \n'));
    expect(doc.sheets[SHEET_A]?.name).toBe('P-101  Level 1');
  });

  it('changes nothing when the trimmed name is the current one', () => {
    expectNoChange(baseDoc(), renameSheet(SHEET_A, 'M-101'));
    expectNoChange(baseDoc(), renameSheet(SHEET_A, '  M-101 '));
  });

  it('refuses an unknown sheet, a name that is not a string, and a blank name', () => {
    expectRefused(baseDoc(), renameSheet(freshId(1), 'x'), 'UNKNOWN_SHEET');
    expectRefused(baseDoc(), renameSheet(RUN_1, 'x'), 'UNKNOWN_SHEET');
    expectRefused(baseDoc(), renameSheet(SHEET_A, bad(null)), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), renameSheet(SHEET_A, bad(5)), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), renameSheet(SHEET_A, ''), 'EMPTY_NAME');
    expectRefused(baseDoc(), renameSheet(SHEET_A, ' \t '), 'EMPTY_NAME');
  });
});

// ---------------------------------------------------------------------------
// reorderSheets
// ---------------------------------------------------------------------------

describe('reorderSheets', () => {
  it('replaces the sheet order with a copy of the one given', () => {
    const order = [SHEET_C, SHEET_A, SHEET_B];
    const doc = after(baseDoc(), reorderSheets(order));
    expect(doc.sheetOrder).toEqual([SHEET_C, SHEET_A, SHEET_B]);
    expect(doc.sheetOrder).not.toBe(order);
    expect(Object.isFrozen(order)).toBe(false);
  });

  it('changes nothing for the current order, also with no sheets at all', () => {
    expectNoChange(baseDoc(), reorderSheets([SHEET_A, SHEET_B, SHEET_C]));
    expectNoChange(emptyDoc(), reorderSheets([]));
  });

  it.each([
    ['an id missing', [SHEET_A, SHEET_B]],
    ['an id twice', [SHEET_A, SHEET_B, SHEET_B]],
    ['an unknown id', [SHEET_A, SHEET_B, freshId(1)]],
    ['an id too many', [SHEET_A, SHEET_B, SHEET_C, SHEET_C]],
    ['an empty list', []],
    ['a number', [SHEET_A, SHEET_B, 5]],
    ['an inherited name', [SHEET_A, SHEET_B, 'toString']],
    ['not an array', 'SheetA000001'],
    ['null', null],
    ['an object', { 0: SHEET_A, 1: SHEET_B, 2: SHEET_C, length: 3 }],
  ])('refuses %s (NOT_A_PERMUTATION)', (_what, order) => {
    expectRefused(baseDoc(), reorderSheets(bad(order)), 'NOT_A_PERMUTATION');
  });

  it('refuses a hole in the order like any entry that is not an id (NOT_A_PERMUTATION, C104)', () => {
    const order = [SHEET_C, SHEET_A, SHEET_B];
    delete order[1];
    expectRefused(baseDoc(), reorderSheets(order), 'NOT_A_PERMUTATION');
    const padded = [SHEET_C, SHEET_A, SHEET_B];
    padded.length = 4; // every sheet once, and a hole
    expectRefused(baseDoc(), reorderSheets(padded), 'NOT_A_PERMUTATION');
    expectRefused(baseDoc(), reorderSheets(new Array<string>(3)), 'NOT_A_PERMUTATION');
  });
});

// ---------------------------------------------------------------------------
// deleteSheets
// ---------------------------------------------------------------------------

describe('deleteSheets', () => {
  it('removes the sheets and the runs on them; sources stay; the rest keeps its order', () => {
    const doc = after(baseDoc(), deleteSheets([SHEET_A]));
    expect(Object.keys(doc.sheets).sort()).toEqual([SHEET_B, SHEET_C]);
    expect(doc.sheetOrder).toEqual([SHEET_B, SHEET_C]);
    expect(Object.keys(doc.runs)).toEqual([RUN_2]);
    expect(doc.runOrder).toEqual([RUN_2]);
    expect(doc.sources).toEqual(baseDoc().sources);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('treats the list as a set', () => {
    const doc = after(baseDoc(), deleteSheets([SHEET_B, SHEET_A, SHEET_B]));
    expect(doc.sheetOrder).toEqual([SHEET_C]);
    expect(doc.runOrder).toEqual([]);
    expect(doc.runs).toEqual({});
  });

  it('leaves the runs untouched (same objects) when the deleted sheets have none', () => {
    const store = createDocStore(baseDoc());
    const before = store.getState();
    expect(store.dispatch(deleteSheets([SHEET_C]))).toBe(true);
    expect(store.getState().runs).toBe(before.runs);
    expect(store.getState().runOrder).toBe(before.runOrder);
    expect(store.getState().sources).toBe(before.sources);
  });

  it('can be undone: the sheets and runs come back in their places', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(deleteSheets([SHEET_A, SHEET_C]));
    store.undo();
    expect(store.getState()).toEqual(baseDoc());
  });

  it('changes nothing for an empty list', () => {
    expectNoChange(baseDoc(), deleteSheets([]));
  });

  it('is atomic: one unknown id and nothing is deleted', () => {
    expectRefused(baseDoc(), deleteSheets([SHEET_A, freshId(1)]), 'UNKNOWN_SHEET');
    expectRefused(baseDoc(), deleteSheets([SHEET_A, RUN_1]), 'UNKNOWN_SHEET');
  });

  it('refuses a list that is not an array (INVALID_ARGUMENT)', () => {
    for (const value of [SHEET_A, null, undefined, { 0: SHEET_A, length: 1 }]) {
      expectRefused(baseDoc(), deleteSheets(bad(value)), 'INVALID_ARGUMENT');
    }
  });

  it('a hole in the list is an entry that is no sheet id: UNKNOWN_SHEET, and nothing is deleted (C104)', () => {
    const ids = [SHEET_A, SHEET_C];
    delete ids[1];
    expectRefused(baseDoc(), deleteSheets(ids), 'UNKNOWN_SHEET');
    expectRefused(baseDoc(), deleteSheets(new Array<string>(1)), 'UNKNOWN_SHEET');
    // the same as an entry of any other wrong type
    expectRefused(baseDoc(), deleteSheets(bad([SHEET_A, undefined])), 'UNKNOWN_SHEET');
    expectRefused(baseDoc(), deleteSheets(bad([42])), 'UNKNOWN_SHEET');
  });
});

// ---------------------------------------------------------------------------
// rotateSheet
// ---------------------------------------------------------------------------

describe('rotateSheet', () => {
  it.each([
    [0, 1, 90],
    [0, -1, 270],
    [0, 2, 180],
    [0, 3, 270],
    [0, 5, 90],
    [0, -5, 270],
    [0, 4001, 90],
    [90, 1, 180],
    [90, -1, 0],
    [90, 2, 270],
    [90, 3, 0],
    [270, 1, 0],
    [270, -3, 0],
    [180, 2, 0],
    [180, -2, 0],
  ] as const)('%d degrees turned by %d quarter turns is %d degrees', (start, turns, expected) => {
    const doc = baseDoc();
    const store = createDocStore(after(doc, rotateSheet(SHEET_A, 0)));
    if (start !== 0) {
      store.dispatch(rotateSheet(SHEET_A, start / 90));
      expect(store.getState().sheets[SHEET_A]?.rotation).toBe(start);
    }
    store.dispatch(rotateSheet(SHEET_A, turns));
    expect(store.getState().sheets[SHEET_A]?.rotation).toBe(expected);
  });

  it('touches neither the calibration nor any geometry', () => {
    const before = baseDoc();
    const doc = after(before, rotateSheet(SHEET_A, 1));
    expect(doc.sheets[SHEET_A]?.calibration).toEqual(before.sheets[SHEET_A]?.calibration);
    expect(doc.runs).toEqual(before.runs);
    expect(runLengthFt(doc, RUN_1)).toBe(runLengthFt(before, RUN_1));
  });

  it('changes nothing for a multiple of 4', () => {
    for (const turns of [0, -0, 4, -4, 8, 400, 2 ** 60]) {
      expectNoChange(baseDoc(), rotateSheet(SHEET_B, turns));
    }
  });

  it('refuses turns that are not integers (NON_INTEGER_TURNS) and unknown sheets', () => {
    for (const turns of [0.5, -1.5, NaN, Infinity, -Infinity, '1', null, undefined]) {
      expectRefused(baseDoc(), rotateSheet(SHEET_A, bad(turns)), 'NON_INTEGER_TURNS');
    }
    expectRefused(baseDoc(), rotateSheet(freshId(1), 1), 'UNKNOWN_SHEET');
  });
});

// ---------------------------------------------------------------------------
// setCalibration
// ---------------------------------------------------------------------------

describe('setCalibration', () => {
  const calibration: Calibration = {
    a: { x: 1200, y: 800 },
    b: { x: 2718.75, y: 800 },
    aZoom: 2,
    bZoom: 0.5,
    distanceFt: 40.5,
    enteredText: `40' 6"`,
    calibratedAt: LATER,
  };

  function withCalibration(overrides: Record<string, unknown>): Calibration {
    return bad({ ...calibration, ...overrides });
  }

  it('sets the calibration of an uncalibrated sheet, as fresh copies of the seven fields', () => {
    const given = bad<Calibration>({ ...calibration, a: { x: 1200, y: 800, z: 1 }, note: 'extra' });
    const doc = after(baseDoc(), setCalibration(SHEET_C, given));
    expect(doc.sheets[SHEET_C]?.calibration).toEqual(calibration);
    expect(Object.keys(doc.sheets[SHEET_C]?.calibration ?? {})).toEqual([
      'a',
      'b',
      'aZoom',
      'bZoom',
      'distanceFt',
      'enteredText',
      'calibratedAt',
    ]);
    expect(doc.sheets[SHEET_C]?.calibration).not.toBe(given);
    expect(doc.sheets[SHEET_C]?.calibration?.a).not.toBe(given.a);
    expect(Object.isFrozen(given)).toBe(false);
    expect(Object.isFrozen(given.a)).toBe(false);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('replaces a calibration and leaves the runs alone; their lengths follow', () => {
    const before = baseDoc();
    const doc = after(before, setCalibration(SHEET_A, { ...CAL_A, distanceFt: 200 }));
    expect(doc.runs).toEqual(before.runs);
    expect(runLengthFt(doc, RUN_1)).toBe(2 * runLengthFt(before, RUN_1));
  });

  it('stores -0 as 0', () => {
    const doc = after(baseDoc(), setCalibration(SHEET_C, withCalibration({ a: { x: -0, y: -0 } })));
    expect(Object.is(doc.sheets[SHEET_C]?.calibration?.a.x, 0)).toBe(true);
    expect(Object.is(doc.sheets[SHEET_C]?.calibration?.a.y, 0)).toBe(true);
  });

  it('changes nothing when the same calibration is set again', () => {
    expectNoChange(baseDoc(), setCalibration(SHEET_A, structuredClone(CAL_A)));
  });

  it('is a change when any one of the seven fields differs, also when only a zoom does (C83)', () => {
    for (const overrides of [
      { a: { x: 101, y: 100 } },
      { b: { x: 400, y: 501 } },
      { aZoom: 2.5 },
      { bZoom: 16 },
      { distanceFt: 100.5 },
      { enteredText: '100 ft' },
      { calibratedAt: LATER },
    ]) {
      const store = createDocStore(baseDoc());
      expect(store.dispatch(setCalibration(SHEET_A, { ...CAL_A, ...overrides }))).toBe(true);
      expect(store.getState().sheets[SHEET_A]?.calibration).toEqual({ ...CAL_A, ...overrides });
    }
  });

  it('a calibration that differs only in its zooms leaves every length as it was', () => {
    const before = baseDoc();
    const doc = after(before, setCalibration(SHEET_A, { ...CAL_A, aZoom: 0.125, bZoom: 16 }));
    expect(runLengthFt(doc, RUN_1)).toBe(runLengthFt(before, RUN_1));
    expect(runLengthFt(doc, RUN_3)).toBe(runLengthFt(before, RUN_3));
  });

  it('accepts any zoom that is finite and above 0', () => {
    for (const zoom of [Number.MIN_VALUE, 1e-9, 0.03125, 1, 16, 1e9]) {
      const doc = after(baseDoc(), setCalibration(SHEET_C, withCalibration({ aZoom: zoom, bZoom: zoom })));
      expect(doc.sheets[SHEET_C]?.calibration?.aZoom).toBe(zoom);
      expect(doc.sheets[SHEET_C]?.calibration?.bZoom).toBe(zoom);
      expect(isValidDoc(doc)).toBe(true);
    }
  });

  it('refuses a zoom that is 0 or negative (INVALID_ARGUMENT) or not finite (NON_FINITE) (C83)', () => {
    const cases: Array<[unknown, CoreErrorCode]> = [
      [0, 'INVALID_ARGUMENT'],
      [-0, 'INVALID_ARGUMENT'],
      [-1, 'INVALID_ARGUMENT'],
      [-1e-9, 'INVALID_ARGUMENT'],
      [NaN, 'NON_FINITE'],
      [Infinity, 'NON_FINITE'],
      [-Infinity, 'NON_FINITE'],
      ['2', 'NON_FINITE'],
      [undefined, 'NON_FINITE'],
      [null, 'NON_FINITE'],
    ];
    for (const [zoom, code] of cases) {
      expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration({ aZoom: zoom })), code);
      expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration({ bZoom: zoom })), code);
    }
  });

  it('allows points exactly 1 px apart and exactly 1 px outside the sheet', () => {
    // sheet C is 4000 x 3000
    for (const [a, b] of [
      [{ x: 0, y: 0 }, { x: 1, y: 0 }],
      [{ x: -1, y: -1 }, { x: 4001, y: 3001 }],
      [{ x: 4001, y: -1 }, { x: -1, y: 3001 }],
    ] as const) {
      const doc = after(baseDoc(), setCalibration(SHEET_C, withCalibration({ a, b })));
      expect(doc.sheets[SHEET_C]?.calibration?.b).toEqual(b);
      expect(isValidDoc(doc)).toBe(true);
    }
  });

  it.each([
    [{ x: -1.000001, y: 0 }],
    [{ x: 4001.000001, y: 0 }],
    [{ x: 0, y: -1.5 }],
    [{ x: 0, y: 3001.0000001 }],
    [{ x: 1e300, y: 0 }],
  ])('refuses a point at %j, more than 1 px outside a 4000 x 3000 sheet (CALIBRATION_OUT_OF_BOUNDS)', (point) => {
    expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration({ a: point })), 'CALIBRATION_OUT_OF_BOUNDS');
    expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration({ b: point })), 'CALIBRATION_OUT_OF_BOUNDS');
  });

  it('refuses a degenerate calibration exactly when feetPerPixel would (DEGENERATE_CALIBRATION)', () => {
    for (const overrides of [
      { distanceFt: 0 },
      { distanceFt: -0 },
      { distanceFt: -40 },
      { a: { x: 0, y: 0 }, b: { x: 0.999, y: 0 } },
      { a: { x: 5, y: 5 }, b: { x: 5, y: 5 } },
      { a: { x: 0, y: 0 }, b: { x: 3, y: 0 }, distanceFt: Number.MIN_VALUE }, // the quotient rounds to 0
    ]) {
      expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration(overrides)), 'DEGENERATE_CALIBRATION');
    }
  });

  it('refuses non-finite coordinates and distances (NON_FINITE)', () => {
    for (const overrides of [
      { a: { x: NaN, y: 0 } },
      { a: { x: 0, y: Infinity } },
      { b: { x: -Infinity, y: 0 } },
      { b: { x: 0, y: '5' } },
      { distanceFt: NaN },
      { distanceFt: Infinity },
      { distanceFt: '40' },
    ]) {
      expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration(overrides)), 'NON_FINITE');
    }
  });

  it('refuses malformed arguments (INVALID_ARGUMENT), a bad timestamp and an unknown sheet', () => {
    expectRefused(baseDoc(), setCalibration(SHEET_C, bad(null)), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration({ a: null })), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration({ b: [1, 2] })), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration({ enteredText: 40.5 })), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration({ enteredText: undefined })), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), setCalibration(SHEET_C, withCalibration({ calibratedAt: 'now' })), 'INVALID_TIMESTAMP');
    expectRefused(baseDoc(), setCalibration(freshId(1), calibration), 'UNKNOWN_SHEET');
  });
});

// ---------------------------------------------------------------------------
// createRun
// ---------------------------------------------------------------------------

describe('createRun', () => {
  const NEW_RUN = freshId(20);
  const vertices: Vertex[] = [
    { id: freshId(21), x: 100, y: 100 },
    { id: freshId(22), x: 400, y: 500 },
  ];

  it('adds the run with fresh vertex copies and appends it to runOrder', () => {
    const given = bad<Vertex[]>([{ ...vertices[0], colour: 'red' }, { ...vertices[1] }]);
    const args = { id: NEW_RUN, sheetId: SHEET_A, vertices: given, extra: 1 };
    const doc = after(baseDoc(), createRun(args));
    expect(doc.runs[NEW_RUN]).toEqual({ id: NEW_RUN, sheetId: SHEET_A, number: 3, vertices, props: null });
    expect(Object.keys(doc.runs[NEW_RUN] ?? {})).toEqual(['id', 'sheetId', 'number', 'vertices', 'props']);
    expect(doc.sheets[SHEET_A]?.nextRunNumber).toBe(4);
    expect(doc.runOrder).toEqual([RUN_1, RUN_2, RUN_3, NEW_RUN]);
    expect(doc.runs[NEW_RUN]?.vertices[0]).not.toBe(given[0]);
    expect(doc.runs[NEW_RUN]?.vertices).not.toBe(given);
    expect(Object.isFrozen(given)).toBe(false);
    expect(Object.isFrozen(given[0])).toBe(false);
    expect(Object.isFrozen(args)).toBe(false);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('allows vertices outside the sheet, coinciding vertices that are not consecutive, and segments of exactly 1e-6 px', () => {
    const many: Vertex[] = [
      { id: freshId(21), x: -5000, y: -5000 },
      { id: freshId(22), x: 100000, y: 3 },
      { id: freshId(23), x: -5000, y: -5000 },
      { id: freshId(24), x: -5000 + 1e-6, y: -5000 },
    ];
    expect(Math.hypot(1e-6, 0)).toBe(1e-6);
    const doc = after(baseDoc(), createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: many }));
    expect(doc.runs[NEW_RUN]?.vertices).toHaveLength(4);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('stores -0 as 0', () => {
    const doc = after(
      baseDoc(),
      createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: [{ id: freshId(21), x: -0, y: -0 }, vertices[1]!] }),
    );
    expect(Object.is(doc.runs[NEW_RUN]?.vertices[0]?.x, 0)).toBe(true);
    expect(Object.is(doc.runs[NEW_RUN]?.vertices[0]?.y, 0)).toBe(true);
  });

  it('never takes a run number from the caller', () => {
    const args = bad<Parameters<typeof createRun>[0]>({ id: NEW_RUN, sheetId: SHEET_B, vertices, number: 77 });
    const doc = after(baseDoc(), createRun(args));
    expect(doc.runs[NEW_RUN]?.number).toBe(2);
    expect(doc.sheets[SHEET_B]?.nextRunNumber).toBe(3);
  });

  it('refuses a sheet without a scale (SHEET_NOT_CALIBRATED)', () => {
    expectRefused(baseDoc(), createRun({ id: NEW_RUN, sheetId: SHEET_C, vertices }), 'SHEET_NOT_CALIBRATED');
  });

  it('refuses an unknown sheet (UNKNOWN_SHEET)', () => {
    for (const sheetId of [freshId(99), RUN_1, SRC_PDF, 5, undefined]) {
      expectRefused(baseDoc(), createRun(bad({ id: NEW_RUN, sheetId, vertices })), 'UNKNOWN_SHEET');
    }
  });

  it('refuses fewer than 2 vertices (TOO_FEW_VERTICES)', () => {
    expectRefused(baseDoc(), createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: [] }), 'TOO_FEW_VERTICES');
    expectRefused(baseDoc(), createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: [vertices[0]!] }), 'TOO_FEW_VERTICES');
  });

  it('refuses malformed arguments (INVALID_ARGUMENT)', () => {
    for (const args of [null, 5, 'run']) expectRefused(baseDoc(), createRun(bad(args)), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), createRun(bad({ id: NEW_RUN, sheetId: SHEET_A })), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), createRun(bad({ id: NEW_RUN, sheetId: SHEET_A, vertices: {} })), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), createRun(bad({ id: NEW_RUN, sheetId: SHEET_A, vertices: [vertices[0], null] })), 'INVALID_ARGUMENT');
  });

  it('refuses a hole in the vertices like any entry that is not an object (INVALID_ARGUMENT, C104)', () => {
    const three: Vertex[] = [...vertices, { id: freshId(23), x: 400, y: 900 }];
    for (const index of [0, 1, 2]) {
      const holed = [...three];
      delete holed[index];
      expect(holed).toHaveLength(3);
      expectRefused(baseDoc(), createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: holed }), 'INVALID_ARGUMENT');
    }
    const padded = [...vertices];
    padded.length = 3; // two vertices and a hole: three long, and the third is not there
    expectRefused(baseDoc(), createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: padded }), 'INVALID_ARGUMENT');
    // two holes are not two vertices, and not "fewer than 2" either: the list is two long
    expectRefused(baseDoc(), createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: new Array<Vertex>(2) }), 'INVALID_ARGUMENT');
  });

  it('refuses malformed ids (INVALID_ID)', () => {
    expectRefused(baseDoc(), createRun({ id: 'run-1', sheetId: SHEET_A, vertices }), 'INVALID_ID');
    expectRefused(baseDoc(), createRun(bad({ id: undefined, sheetId: SHEET_A, vertices })), 'INVALID_ID');
    expectRefused(
      baseDoc(),
      createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: [vertices[0]!, { id: 'v2', x: 1, y: 1 }] }),
      'INVALID_ID',
    );
  });

  it('refuses ids already in use anywhere, or given twice (DUPLICATE_ID)', () => {
    for (const used of [DOC_ID, SRC_IMG, SHEET_A, RUN_2, vid(3)]) {
      expectRefused(baseDoc(), createRun({ id: used, sheetId: SHEET_A, vertices }), 'DUPLICATE_ID');
      expectRefused(
        baseDoc(),
        createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: [vertices[0]!, { id: used, x: 9, y: 9 }] }),
        'DUPLICATE_ID',
      );
    }
    // a vertex with the run's own id; two vertices with one id
    expectRefused(
      baseDoc(),
      createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: [{ id: NEW_RUN, x: 0, y: 0 }, vertices[1]!] }),
      'DUPLICATE_ID',
    );
    expectRefused(
      baseDoc(),
      createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: [vertices[0]!, { ...vertices[0]!, x: 50 }] }),
      'DUPLICATE_ID',
    );
  });

  it('refuses non-finite coordinates (NON_FINITE)', () => {
    for (const bad1 of [{ x: NaN, y: 0 }, { x: 0, y: Infinity }, { x: -Infinity, y: 0 }, { x: '1', y: 0 }, { x: 0 }]) {
      expectRefused(
        baseDoc(),
        createRun(bad({ id: NEW_RUN, sheetId: SHEET_A, vertices: [vertices[0], { id: freshId(22), ...bad1 }] })),
        'NON_FINITE',
      );
    }
  });

  it('refuses consecutive vertices closer than 1e-6 px (ZERO_LENGTH_SEGMENT)', () => {
    for (const second of [
      { x: 100, y: 100 },
      { x: 100 + 0.9e-6, y: 100 },
      { x: 100 + 0.5e-6, y: 100 + 0.5e-6 },
    ]) {
      expectRefused(
        baseDoc(),
        createRun({ id: NEW_RUN, sheetId: SHEET_A, vertices: [vertices[0]!, { id: freshId(22), ...second }] }),
        'ZERO_LENGTH_SEGMENT',
      );
    }
    // also between the second and the third vertex
    expectRefused(
      baseDoc(),
      createRun({
        id: NEW_RUN,
        sheetId: SHEET_A,
        vertices: [...vertices, { id: freshId(23), x: 400, y: 500 }],
      }),
      'ZERO_LENGTH_SEGMENT',
    );
  });
});

// ---------------------------------------------------------------------------
// appendVertex, removeLastVertex
// ---------------------------------------------------------------------------

describe('appendVertex', () => {
  it('appends a fresh copy of the vertex', () => {
    const vertex = bad<Vertex>({ id: freshId(30), x: 300, y: 1500, extra: 1 });
    const doc = after(baseDoc(), appendVertex(RUN_1, vertex));
    expect(doc.runs[RUN_1]?.vertices.map((v) => v.id)).toEqual([vid(1), vid(2), vid(3), freshId(30)]);
    expect(doc.runs[RUN_1]?.vertices[3]).toEqual({ id: freshId(30), x: 300, y: 1500 });
    expect(doc.runs[RUN_1]?.vertices[3]).not.toBe(vertex);
    expect(Object.isFrozen(vertex)).toBe(false);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('allows the new vertex to coincide with an earlier vertex that is not the last', () => {
    const doc = after(baseDoc(), appendVertex(RUN_1, { id: freshId(30), x: 0, y: 0 }));
    expect(doc.runs[RUN_1]?.vertices).toHaveLength(4);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('stores -0 as 0', () => {
    const doc = after(baseDoc(), appendVertex(RUN_1, { id: freshId(30), x: -0, y: -0 }));
    expect(Object.is(doc.runs[RUN_1]?.vertices[3]?.x, 0)).toBe(true);
  });

  it('refuses what createRun refuses for a vertex', () => {
    expectRefused(baseDoc(), appendVertex(freshId(1), { id: freshId(30), x: 1, y: 1 }), 'UNKNOWN_RUN');
    expectRefused(baseDoc(), appendVertex(SHEET_A, { id: freshId(30), x: 1, y: 1 }), 'UNKNOWN_RUN');
    expectRefused(baseDoc(), appendVertex(RUN_1, bad(null)), 'INVALID_ARGUMENT');
    expectRefused(baseDoc(), appendVertex(RUN_1, { id: 'bad', x: 1, y: 1 }), 'INVALID_ID');
    for (const used of [vid(3), vid(1), vid(5), RUN_1, SHEET_A, DOC_ID, SRC_PDF]) {
      expectRefused(baseDoc(), appendVertex(RUN_1, { id: used, x: 1, y: 1 }), 'DUPLICATE_ID');
    }
    expectRefused(baseDoc(), appendVertex(RUN_1, { id: freshId(30), x: NaN, y: 1 }), 'NON_FINITE');
    expectRefused(baseDoc(), appendVertex(RUN_1, { id: freshId(30), x: 1, y: -Infinity }), 'NON_FINITE');
    expectRefused(baseDoc(), appendVertex(RUN_1, { id: freshId(30), x: 300, y: 1000 }), 'ZERO_LENGTH_SEGMENT');
    expectRefused(baseDoc(), appendVertex(RUN_1, { id: freshId(30), x: 300, y: 1000 + 1e-7 }), 'ZERO_LENGTH_SEGMENT');
  });
});

describe('removeLastVertex', () => {
  it('removes the last vertex of a run with more than 2', () => {
    const doc = after(baseDoc(), removeLastVertex(RUN_1));
    expect(doc.runs[RUN_1]?.vertices.map((v) => v.id)).toEqual([vid(1), vid(2)]);
    expect(doc.runOrder).toEqual([RUN_1, RUN_2, RUN_3]);
  });

  it('deletes a run of 2 vertices from runs and runOrder', () => {
    const doc = after(baseDoc(), removeLastVertex(RUN_2));
    expect(Object.keys(doc.runs).sort()).toEqual([RUN_1, RUN_3].sort());
    expect(doc.runOrder).toEqual([RUN_1, RUN_3]);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('takes a run back step by step, then refuses it as unknown', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(removeLastVertex(RUN_1));
    store.dispatch(removeLastVertex(RUN_1));
    expect(Object.hasOwn(store.getState().runs, RUN_1)).toBe(false);
    expect(thrownCode(() => store.dispatch(removeLastVertex(RUN_1)))).toBe('UNKNOWN_RUN');
    store.undo();
    store.undo();
    expect(store.getState()).toEqual(baseDoc());
  });

  it('refuses an unknown run', () => {
    expectRefused(baseDoc(), removeLastVertex(freshId(1)), 'UNKNOWN_RUN');
    expectRefused(baseDoc(), removeLastVertex(SHEET_A), 'UNKNOWN_RUN');
  });
});

// ---------------------------------------------------------------------------
// deleteRuns
// ---------------------------------------------------------------------------

describe('deleteRuns', () => {
  it('removes the runs; the others keep their order', () => {
    const doc = after(baseDoc(), deleteRuns([RUN_2]));
    expect(doc.runOrder).toEqual([RUN_1, RUN_3]);
    expect(Object.hasOwn(doc.runs, RUN_2)).toBe(false);
    expect(doc.sheets).toEqual(baseDoc().sheets);
  });

  it('treats the list as a set', () => {
    const doc = after(baseDoc(), deleteRuns([RUN_3, RUN_1, RUN_3]));
    expect(doc.runOrder).toEqual([RUN_2]);
  });

  it('changes nothing for an empty list', () => {
    expectNoChange(baseDoc(), deleteRuns([]));
  });

  it('is atomic: one unknown id and nothing is deleted', () => {
    expectRefused(baseDoc(), deleteRuns([RUN_1, freshId(1)]), 'UNKNOWN_RUN');
    expectRefused(baseDoc(), deleteRuns([RUN_1, SHEET_A]), 'UNKNOWN_RUN');
    expectRefused(baseDoc(), deleteRuns([RUN_1, vid(1)]), 'UNKNOWN_RUN');
  });

  it('refuses a list that is not an array (INVALID_ARGUMENT)', () => {
    for (const value of [RUN_1, null, undefined, new Set([RUN_1])]) {
      expectRefused(baseDoc(), deleteRuns(bad(value)), 'INVALID_ARGUMENT');
    }
  });

  it('a hole in the list is an entry that is no run id: UNKNOWN_RUN, and nothing is deleted (C104)', () => {
    const ids = [RUN_1, RUN_2];
    delete ids[0];
    expectRefused(baseDoc(), deleteRuns(ids), 'UNKNOWN_RUN');
    expectRefused(baseDoc(), deleteRuns(new Array<string>(2)), 'UNKNOWN_RUN');
    expectRefused(baseDoc(), deleteRuns(bad([RUN_1, undefined])), 'UNKNOWN_RUN');
    expectRefused(baseDoc(), deleteRuns(bad([42])), 'UNKNOWN_RUN');
  });
});

// ---------------------------------------------------------------------------
// Run numbers (C85)
// ---------------------------------------------------------------------------

describe('run numbers', () => {
  /** A project with two calibrated sheets and no runs. */
  function twoEmptySheets(): ProjectDoc {
    const doc = baseDoc();
    return {
      ...doc,
      sheets: {
        [SHEET_A]: { ...doc.sheets[SHEET_A]!, nextRunNumber: 1 },
        [SHEET_B]: { ...doc.sheets[SHEET_B]!, nextRunNumber: 1 },
      },
      sheetOrder: [SHEET_A, SHEET_B],
      runs: {},
      runOrder: [],
    };
  }

  let counter = 0;
  /** A createRun on `sheetId` with the run id `freshId(n)` and vertex ids of its own. */
  function drawRun(n: number, sheetId: string): Command {
    counter += 2;
    return createRun({
      id: freshId(n),
      sheetId,
      vertices: [
        { id: `Vn${String(counter).padStart(10, '0')}`, x: 0, y: 0 },
        { id: `Vn${String(counter + 1).padStart(10, '0')}`, x: 10 * n, y: 10 },
      ],
    });
  }

  function numbersOn(doc: ProjectDoc, sheetId: string): number[] {
    return doc.runOrder.map((id) => doc.runs[id]!).filter((run) => run.sheetId === sheetId).map((run) => run.number);
  }

  it('the fixture is valid', () => {
    expect(isValidDoc(twoEmptySheets())).toBe(true);
  });

  it('createRun three times on a sheet gives 1, 2, 3, and the counter ends at 4', () => {
    const store = createDocStore(twoEmptySheets());
    for (const n of [1, 2, 3]) store.dispatch(drawRun(n, SHEET_A));
    const doc = store.getState();
    expect([1, 2, 3].map((n) => doc.runs[freshId(n)]?.number)).toEqual([1, 2, 3]);
    expect(doc.sheets[SHEET_A]?.nextRunNumber).toBe(4);
    expect(doc.sheets[SHEET_B]?.nextRunNumber).toBe(1);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('deleting run 2 leaves run 3 numbered 3, and the next run gets 4', () => {
    const store = createDocStore(twoEmptySheets());
    for (const n of [1, 2, 3]) store.dispatch(drawRun(n, SHEET_A));
    store.dispatch(deleteRuns([freshId(2)]));
    expect(numbersOn(store.getState(), SHEET_A)).toEqual([1, 3]);
    expect(store.getState().sheets[SHEET_A]?.nextRunNumber).toBe(4);
    expect(isValidDoc(store.getState())).toBe(true);

    store.dispatch(drawRun(4, SHEET_A));
    expect(store.getState().runs[freshId(4)]?.number).toBe(4);
    expect(numbersOn(store.getState(), SHEET_A)).toEqual([1, 3, 4]);
    expect(store.getState().sheets[SHEET_A]?.nextRunNumber).toBe(5);
    expect(isValidDoc(store.getState())).toBe(true);
  });

  it('deleting every run, also the last one drawn, does not lower the counter', () => {
    const store = createDocStore(twoEmptySheets());
    for (const n of [1, 2, 3]) store.dispatch(drawRun(n, SHEET_A));
    store.dispatch(deleteRuns([freshId(3)]));
    expect(store.getState().sheets[SHEET_A]?.nextRunNumber).toBe(4);
    store.dispatch(deleteRuns([freshId(1), freshId(2)]));
    expect(store.getState().sheets[SHEET_A]?.nextRunNumber).toBe(4);
    store.dispatch(drawRun(5, SHEET_A));
    expect(store.getState().runs[freshId(5)]?.number).toBe(4);
  });

  it('undoing a createRun restores the run set and nextRunNumber together, and redo gives the same number again', () => {
    const store = createDocStore(twoEmptySheets());
    store.dispatch(drawRun(1, SHEET_A));
    const withOne = store.getState();
    store.dispatch(drawRun(2, SHEET_A));
    const withTwo = store.getState();
    expect(withTwo.runs[freshId(2)]?.number).toBe(2);
    expect(withTwo.sheets[SHEET_A]?.nextRunNumber).toBe(3);

    expect(store.undo()).toBe(true);
    expect(store.getState()).toEqual(withOne);
    expect(Object.keys(store.getState().runs)).toEqual([freshId(1)]);
    expect(store.getState().sheets[SHEET_A]?.nextRunNumber).toBe(2);

    expect(store.redo()).toBe(true);
    expect(store.getState()).toEqual(withTwo);
    expect(store.getState().runs[freshId(2)]?.number).toBe(2);
    expect(store.getState().sheets[SHEET_A]?.nextRunNumber).toBe(3);

    // After an undo, the number is free again for the next run that is drawn.
    store.undo();
    store.dispatch(drawRun(3, SHEET_A));
    expect(store.getState().runs[freshId(3)]?.number).toBe(2);
  });

  it('one createRun is one undo step, although it changes the run and the counter', () => {
    const store = createDocStore(twoEmptySheets());
    store.dispatch(drawRun(1, SHEET_A));
    expect(store.revision).toBe(1);
    store.undo();
    expect(store.getState()).toEqual(twoEmptySheets());
    expect(store.canUndo).toBe(false);
  });

  it('two sheets each start at 1 and count on their own', () => {
    const store = createDocStore(twoEmptySheets());
    store.dispatch(drawRun(1, SHEET_A));
    store.dispatch(drawRun(2, SHEET_B));
    store.dispatch(drawRun(3, SHEET_B));
    store.dispatch(drawRun(4, SHEET_A));
    const doc = store.getState();
    expect(numbersOn(doc, SHEET_A)).toEqual([1, 2]);
    expect(numbersOn(doc, SHEET_B)).toEqual([1, 2]);
    expect(doc.sheets[SHEET_A]?.nextRunNumber).toBe(3);
    expect(doc.sheets[SHEET_B]?.nextRunNumber).toBe(3);
    expect(isValidDoc(doc)).toBe(true);
  });

  it('a newly imported sheet starts at 1', () => {
    const store = createDocStore(twoEmptySheets());
    store.dispatch(
      importSheets({
        sources: [],
        sheets: [{ id: freshId(50), name: 'New', source: { sourceId: SRC_IMG, pageIndex: 0 }, raster: imageRaster(500, 500) }],
      }),
    );
    expect(store.getState().sheets[freshId(50)]?.nextRunNumber).toBe(1);
    store.dispatch(setCalibration(freshId(50), CAL_A));
    store.dispatch(drawRun(1, freshId(50)));
    expect(store.getState().runs[freshId(1)]?.number).toBe(1);
  });

  it('a removeLastVertex that deletes a one-segment run does not lower the counter', () => {
    const store = createDocStore(twoEmptySheets());
    store.dispatch(drawRun(1, SHEET_A));
    store.dispatch(drawRun(2, SHEET_A));
    store.dispatch(removeLastVertex(freshId(2)));
    expect(Object.hasOwn(store.getState().runs, freshId(2))).toBe(false);
    expect(store.getState().sheets[SHEET_A]?.nextRunNumber).toBe(3);
    store.dispatch(drawRun(3, SHEET_A));
    expect(store.getState().runs[freshId(3)]?.number).toBe(3);
    expect(isValidDoc(store.getState())).toBe(true);
  });

  it('appendVertex and a removeLastVertex that keeps the run change neither number nor counter', () => {
    const store = createDocStore(twoEmptySheets());
    store.dispatch(drawRun(1, SHEET_A));
    const sheetBefore = store.getState().sheets[SHEET_A];
    store.dispatch(appendVertex(freshId(1), { id: freshId(60), x: 500, y: 500 }));
    expect(store.getState().runs[freshId(1)]?.number).toBe(1);
    expect(store.getState().sheets[SHEET_A]).toBe(sheetBefore);
    store.dispatch(removeLastVertex(freshId(1)));
    expect(store.getState().runs[freshId(1)]?.number).toBe(1);
    expect(store.getState().sheets[SHEET_A]).toBe(sheetBefore);
  });

  it('deleting a sheet and undoing brings back its runs with their numbers and its counter', () => {
    const store = createDocStore(twoEmptySheets());
    for (const n of [1, 2, 3]) store.dispatch(drawRun(n, SHEET_A));
    store.dispatch(deleteRuns([freshId(1)]));
    const before = store.getState();
    store.dispatch(deleteSheets([SHEET_A]));
    store.undo();
    expect(store.getState()).toEqual(before);
    expect(numbersOn(store.getState(), SHEET_A)).toEqual([2, 3]);
    expect(store.getState().sheets[SHEET_A]?.nextRunNumber).toBe(4);
  });

  it('a refused createRun does not use up a number', () => {
    const store = createDocStore(twoEmptySheets());
    expect(thrownCode(() => store.dispatch(createRun({ id: freshId(1), sheetId: SHEET_A, vertices: [] })))).toBe('TOO_FEW_VERTICES');
    expect(store.getState().sheets[SHEET_A]?.nextRunNumber).toBe(1);
    store.dispatch(drawRun(1, SHEET_A));
    expect(store.getState().runs[freshId(1)]?.number).toBe(1);
  });

  it('refuses to count past the largest safe integer instead of storing an unsafe counter (INVALID_ARGUMENT)', () => {
    const doc = twoEmptySheets();
    const full: ProjectDoc = {
      ...doc,
      sheets: { ...doc.sheets, [SHEET_A]: { ...doc.sheets[SHEET_A]!, nextRunNumber: Number.MAX_SAFE_INTEGER } },
    };
    expect(isValidDoc(full)).toBe(true);
    expectRefused(full, drawRun(1, SHEET_A), 'INVALID_ARGUMENT');

    const almost: ProjectDoc = {
      ...doc,
      sheets: { ...doc.sheets, [SHEET_A]: { ...doc.sheets[SHEET_A]!, nextRunNumber: Number.MAX_SAFE_INTEGER - 1 } },
    };
    const result = after(almost, drawRun(2, SHEET_A));
    expect(result.runs[freshId(2)]?.number).toBe(Number.MAX_SAFE_INTEGER - 1);
    expect(result.sheets[SHEET_A]?.nextRunNumber).toBe(Number.MAX_SAFE_INTEGER);
    expect(isValidDoc(result)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// updateProjectInfo
// ---------------------------------------------------------------------------

describe('updateProjectInfo', () => {
  it('sets the given fields, trimmed; the others and createdAt stay', () => {
    const doc = after(baseDoc(), updateProjectInfo({ jobNumber: ' 24-118 ', notes: '  line 1\nline 2  ' }));
    expect(doc.info).toEqual({
      name: 'Riverside Clinic',
      jobNumber: '24-118',
      takeoffBy: 'Estimator',
      notes: 'line 1\nline 2',
      createdAt: NOW,
    });
  });

  it('lets the three fields other than the name be emptied', () => {
    const doc = after(baseDoc(), updateProjectInfo({ jobNumber: '', takeoffBy: '   ' }));
    expect(doc.info.jobNumber).toBe('');
    expect(doc.info.takeoffBy).toBe('');
    expect(isValidDoc(doc)).toBe(true);
  });

  it('skips a property whose value is undefined', () => {
    const doc = after(baseDoc(), updateProjectInfo({ name: undefined, notes: 'n' }));
    expect(doc.info.name).toBe('Riverside Clinic');
    expect(doc.info.notes).toBe('n');
  });

  it('changes nothing for an empty patch or one that repeats what is stored', () => {
    expectNoChange(baseDoc(), updateProjectInfo({}));
    expectNoChange(baseDoc(), updateProjectInfo({ name: ' Riverside Clinic ', jobNumber: '24-117', notes: '' }));
    expectNoChange(baseDoc(), updateProjectInfo({ takeoffBy: undefined }));
  });

  it('changes only what differs (structural sharing)', () => {
    const store = createDocStore(baseDoc());
    const before = store.getState();
    store.dispatch(updateProjectInfo({ notes: 'x' }));
    expect(store.getState().info).not.toBe(before.info);
    expect(store.getState().sheets).toBe(before.sheets);
    expect(store.getState().runs).toBe(before.runs);
  });

  it('refuses a patch that is not an object, has another property or a value that is not a string', () => {
    for (const patch of [null, undefined, 'name', 5, ['x']]) {
      expectRefused(baseDoc(), updateProjectInfo(bad(patch)), 'INVALID_ARGUMENT');
    }
    for (const patch of [{ createdAt: LATER }, { nmae: 'x' }, { name: 'x', id: DOC_ID }]) {
      expectRefused(baseDoc(), updateProjectInfo(bad(patch)), 'INVALID_ARGUMENT');
    }
    for (const patch of [{ name: null }, { notes: 5 }, { jobNumber: ['x'] }]) {
      expectRefused(baseDoc(), updateProjectInfo(bad(patch)), 'INVALID_ARGUMENT');
    }
  });

  it('refuses a blank name (EMPTY_NAME)', () => {
    for (const name of ['', '   ', '\n\t']) {
      expectRefused(baseDoc(), updateProjectInfo({ name }), 'EMPTY_NAME');
    }
  });
});

// ---------------------------------------------------------------------------
// Property (C87): on a store with the check, random commands keep a valid
// document valid; undo and redo retrace them
// ---------------------------------------------------------------------------

describe('random sequences of commands', () => {
  /** One step of the sequence: which command (or undo, or redo), and numbers to pick its arguments with. */
  const stepArbitrary = fc.record({
    kind: fc.integer({ min: 0, max: 14 }), // 0-10: a command; 11, 12: undo; 13, 14: redo
    pick: fc.nat(),
    pick2: fc.nat(),
    x: fc.double({ min: -2000, max: 20000, noNaN: true }),
    y: fc.double({ min: -2000, max: 20000, noNaN: true }),
    turns: fc.integer({ min: -9, max: 9 }),
    text: fc.constantFrom('', '  ', 'P-101', ' Level 2 ', 'M-1'),
  });

  type Step = typeof stepArbitrary extends fc.Arbitrary<infer T> ? T : never;

  /** Picks an element of `list` (or something not in it, now and then). */
  function choose<T>(list: readonly T[], pick: number, other: T): T {
    if (list.length === 0 || pick % 7 === 6) return other;
    return list[pick % list.length]!;
  }

  /** The command of a step: one of the eleven Phase 1 commands, with good arguments or, now and then, bad ones. */
  function commandFor(doc: ProjectDoc, step: Step, nextId: () => string): Command {
    const sheetIds = doc.sheetOrder;
    const runIds = doc.runOrder;
    const sheetId = choose(sheetIds, step.pick, 'NoSuchSheet1');
    const runId = choose(runIds, step.pick, 'NoSuchRun001');
    switch (step.kind) {
      case 0: {
        const sourceId = nextId();
        const pages = (step.pick2 % 3) + 1;
        const isPdf = step.pick % 2 === 0;
        // now and then a bad source: the wrong extension, a hash in upper case
        const file = step.pick % 11 === 10 ? `${sourceId}.tif` : `${sourceId}.${isPdf ? 'pdf' : 'jpg'}`;
        const sha256 = step.pick % 13 === 12 ? SHA.toUpperCase() : SHA;
        // now and then a bad raster: a PDF page without its page record
        const raster: SheetRaster = isPdf
          ? { ...pdfRaster(), widthPx: 10000, heightPx: 8000, pdfPage: step.pick % 17 === 16 ? null : pdfRaster().pdfPage }
          : { ...imageRaster(10000, 8000, step.pick2 % 2 === 0 ? 200 : null), orientationTag: step.pick2 % 9 };
        return importSheets({
          sources: [
            {
              id: sourceId,
              kind: isPdf ? 'pdf' : 'image',
              file,
              originalName: 'x.pdf',
              byteLength: 10,
              sha256,
              pageCount: pages,
              importedAt: NOW,
            },
          ],
          sheets: Array.from({ length: pages }, (_, pageIndex) => ({
            id: nextId(),
            name: `Sheet ${pageIndex}`,
            source: { sourceId, pageIndex },
            raster,
          })),
        });
      }
      case 1:
        return renameSheet(sheetId, step.text);
      case 2: {
        const order = [...sheetIds];
        if (order.length > 1) {
          const i = step.pick % order.length;
          const j = step.pick2 % order.length;
          [order[i], order[j]] = [order[j]!, order[i]!];
        }
        return reorderSheets(order);
      }
      case 3:
        return deleteSheets(step.pick2 % 5 === 0 ? [sheetId] : []);
      case 4:
        return rotateSheet(sheetId, step.turns);
      case 5:
        return setCalibration(sheetId, {
          a: { x: Math.abs(step.x) % 10000, y: Math.abs(step.y) % 8000 },
          b: { x: (Math.abs(step.x) + 300 + step.pick2) % 10000, y: Math.abs(step.y) % 8000 },
          // now and then a zoom of 0: refused
          aZoom: (step.pick % 5) / 2,
          bZoom: 0.125 * ((step.pick2 % 128) + 1),
          distanceFt: (step.pick2 % 100) + 0.5,
          enteredText: 'typed',
          calibratedAt: NOW,
        });
      case 6:
        return createRun({
          id: nextId(),
          sheetId,
          vertices: [
            { id: nextId(), x: step.x, y: step.y },
            { id: nextId(), x: step.x + (step.pick2 % 3), y: step.y + 10 },
          ],
        });
      case 7: {
        const run = doc.runs[runId];
        const last = run?.vertices[run.vertices.length - 1];
        // now and then exactly on the last vertex: refused
        const onLast = step.pick2 % 4 === 0 && last !== undefined;
        return appendVertex(runId, { id: nextId(), x: onLast ? last.x : step.x, y: onLast ? last.y : step.y });
      }
      case 8:
        return removeLastVertex(runId);
      case 9:
        return deleteRuns(step.pick2 % 3 === 0 ? [] : [runId]);
      default:
        return updateProjectInfo({ notes: step.text, ...(step.pick2 % 2 === 0 ? { name: step.text } : {}) });
    }
  }

  /** Both checks of a document: the store's own, and the file writer's. */
  function expectValid(doc: ProjectDoc): void {
    expect(validateProjectDoc(doc)).toEqual({ ok: true });
    expect(isValidDoc(doc)).toBe(true); // serializeProjectFile does not throw
  }

  it('keep the document valid after every dispatch, undo and redo, and undoing everything gives the initial document', () => {
    const outcomes = { changed: 0, unchanged: 0, refused: 0, undone: 0, redone: 0 };
    const typesSeen = new Set<string>();
    fc.assert(
      fc.property(fc.array(stepArbitrary, { minLength: 5, maxLength: 40 }), (steps) => {
        let counter = 0;
        const nextId = (): string => `Gen${String(counter++).padStart(9, '0')}`;
        const initial = baseDoc();
        const store = createDocStore(structuredClone(initial), { validate: validateProjectDoc });
        let revisions = 0;
        for (const step of steps) {
          const before = store.getState();
          if (step.kind === 11 || step.kind === 12) {
            if (store.undo()) {
              revisions += 1;
              outcomes.undone += 1;
            } else {
              expect(store.getState()).toBe(before);
            }
          } else if (step.kind >= 13) {
            if (store.redo()) {
              revisions += 1;
              outcomes.redone += 1;
            } else {
              expect(store.getState()).toBe(before);
            }
          } else {
            const command = commandFor(before, step, nextId);
            try {
              if (store.dispatch(command)) {
                revisions += 1;
                outcomes.changed += 1;
                typesSeen.add(command.type);
              } else {
                outcomes.unchanged += 1;
                expect(store.getState()).toBe(before);
              }
            } catch (error) {
              // A refused command is fine. It must be refused by the command
              // itself, never by the store's check (that would be a command
              // that broke rule 3), and it must change nothing.
              outcomes.refused += 1;
              expect(error).toBeInstanceOf(CoreError);
              expect((error as CoreError).code).not.toBe('INVALID_DOCUMENT');
              expect(store.getState()).toBe(before);
            }
          }
          expectValid(store.getState());
          expect(Object.isFrozen(store.getState())).toBe(true);
        }
        expect(store.revision).toBe(revisions);

        const final = structuredClone(store.getState());
        let undone = 0;
        while (store.undo()) {
          undone += 1;
          expectValid(store.getState());
        }
        expect(store.getState()).toEqual(initial);
        for (let i = 0; i < undone; i++) {
          expect(store.redo()).toBe(true);
          expectValid(store.getState());
        }
        expect(store.getState()).toEqual(final);
      }),
      { numRuns: 200 },
    );
    // The sequences must really exercise every outcome and every command, not mostly refusals.
    expect(outcomes.changed).toBeGreaterThan(700);
    expect(outcomes.unchanged).toBeGreaterThan(120);
    expect(outcomes.refused).toBeGreaterThan(150);
    expect(outcomes.undone).toBeGreaterThan(100);
    expect(outcomes.redone).toBeGreaterThan(20);
    expect([...typesSeen].sort()).toEqual([...COMMAND_TYPES].sort());
  });
});
