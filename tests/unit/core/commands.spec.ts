// Black-box tests of src/core/commands.ts, written from the contract only
// (docs/core-notes.md "commands.ts and store.ts", clarifications C3, C10,
// C14, C15, C47, C51 to C60 and C80, C81, C83, C84, C85, rules V1 to V10 of
// model.ts and the TSDoc of each factory).
//
// Each effect is checked through a document store, which is how the app
// applies a command: the document after the dispatch must be exactly the
// expected one, written out here by hand as plain object surgery on the
// fixture. Each refusal is checked twice: through a store (nothing changes,
// nobody is notified) and by calling `apply` directly on a plain mutable copy
// (the contract says `apply` validates before its first mutation, so even a
// plain copy is left untouched).
//
// Fixture (helpers.ts, baseDoc): sheet 1 (14400 x 10800, calibrated, runs 1
// and 2 numbered 1 and 4, next run number 6), sheet 2 (14400 x 10800, rotated
// 90, calibrated, run 3 numbered 1, next run number 2), sheet 3 (4000 x 3000,
// not calibrated, no runs, next run number 1); sources A (pdf, 3 pages) and B
// (image, 1 page).

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  COMMAND_LABELS,
  COMMAND_TYPES,
  appendVertex,
  createDocStore,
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
  validateProjectDoc,
} from '../../../src/core/index';
import type { Command, CoreErrorCode, DocStore, ProjectDoc } from '../../../src/core/index';
import type { MutableSheet, MutableSource, MutableVertex, SheetInput } from './docModel';
import {
  ID,
  SHA_A,
  SHA_C,
  T_IMPORTED,
  baseDoc,
  calibration500,
  clone,
  emptyDoc,
  expectCoreError,
  expectCoreErrorIn,
  expectDeepFrozen,
  expectNothingFrozen,
  expectSameData,
  imageRaster,
  mkId,
  pdfRaster,
} from './helpers';
import type { DocDraft, MutableCalibration, MutableDoc, MutableRaster } from './helpers';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The result of dispatching one command on a fresh store holding a copy of `start`. */
interface Dispatched {
  readonly changed: boolean;
  readonly before: ProjectDoc;
  readonly state: ProjectDoc;
  readonly store: DocStore;
  readonly notified: number;
}

function dispatchOn(start: MutableDoc, command: Command): Dispatched {
  const store = createDocStore(clone(start));
  const before = store.getState();
  let notified = 0;
  store.subscribe(() => {
    notified += 1;
  });
  const changed = store.dispatch(command);
  return { changed, before, state: store.getState(), store, notified };
}

/** The command must change the document into exactly `expected`. */
function expectEffect(start: MutableDoc, command: Command, expected: MutableDoc): Dispatched {
  const result = dispatchOn(start, command);
  expect(result.changed, 'dispatch reports a change').toBe(true);
  expect(result.store.revision).toBe(1);
  expect(result.store.canUndo).toBe(true);
  expect(result.notified).toBe(1);
  expectSameData(result.state, expected, 'doc');
  expectDeepFrozen(result.state, 'doc');
  return result;
}

/** The command must be accepted and leave the document as it is: no change, no trace (C53). */
function expectNoChange(start: MutableDoc, command: Command): void {
  const result = dispatchOn(start, command);
  expect(result.changed, 'dispatch reports no change').toBe(false);
  expect(result.state).toBe(result.before);
  expect(result.store.revision).toBe(0);
  expect(result.store.canUndo).toBe(false);
  expect(result.store.undoLabel).toBeNull();
  expect(result.notified).toBe(0);
  expectSameData(result.state, start, 'doc');
}

/**
 * The command must be refused with `code`, and change nothing: neither a
 * plain mutable copy it is applied to directly, nor a store it is dispatched
 * to (state, history, revision, listeners).
 */
function expectRefused(start: MutableDoc, command: Command, code: CoreErrorCode): void {
  const plain = clone(start);
  expectCoreError(() => command.apply(plain as DocDraft), code);
  expectSameData(plain, start, 'plain copy after the refused apply');

  const result = (() => {
    const store = createDocStore(clone(start));
    const before = store.getState();
    let notified = 0;
    store.subscribe(() => {
      notified += 1;
    });
    expectCoreError(() => store.dispatch(command), code);
    return { store, before, notified };
  })();
  expect(result.store.getState()).toBe(result.before);
  expect(result.store.revision).toBe(0);
  expect(result.store.canUndo).toBe(false);
  expect(result.store.canRedo).toBe(false);
  expect(result.store.isDirty).toBe(false);
  expect(result.notified).toBe(0);
}

/** As expectRefused, for an input where the contract allows more than one code. */
function expectRefusedIn(start: MutableDoc, command: Command, codes: readonly CoreErrorCode[]): void {
  const plain = clone(start);
  expectCoreErrorIn(() => command.apply(plain as DocDraft), codes);
  expectSameData(plain, start, 'plain copy after the refused apply');
  const store = createDocStore(clone(start));
  const before = store.getState();
  expectCoreErrorIn(() => store.dispatch(command), codes);
  expect(store.getState()).toBe(before);
  expect(store.revision).toBe(0);
  expect(store.canUndo).toBe(false);
}

function sheetOf(doc: MutableDoc, id: string): MutableSheet {
  const sheet = doc.sheets[id];
  if (sheet === undefined) throw new Error(`fixture bug: no sheet ${id}`);
  return sheet;
}

function runOf(doc: MutableDoc, id: string): MutableDoc['runs'][string] {
  const run = doc.runs[id];
  if (run === undefined) throw new Error(`fixture bug: no run ${id}`);
  return run;
}

// Ids that the fixture does not use.
const NEW = {
  src: mkId('SrcN', 1),
  src2: mkId('SrcN', 2),
  sht: mkId('ShtN', 1),
  sht2: mkId('ShtN', 2),
  run: mkId('RunN', 1),
  run2: mkId('RunN', 2),
  v1: mkId('VtxN', 1),
  v2: mkId('VtxN', 2),
  v3: mkId('VtxN', 3),
  v4: mkId('VtxN', 4),
  unknown: mkId('Nope', 1),
} as const;

// Ids that exist in the fixture, of every kind (rule V8: an id is in use whatever it names).
const IDS_IN_USE: readonly (readonly [string, string])[] = [
  ['the document id', ID.doc],
  ['a source id', ID.srcA],
  ['a sheet id', ID.sht2],
  ['a run id', ID.run3],
  ['a vertex id', ID.v12],
];

// Strings that are not well-formed ids (12 characters of [0-9A-Za-z]).
const MALFORMED_IDS: readonly string[] = [
  '',
  'short',
  'Abcdefghijk', // 11
  'Abcdefghijklm', // 13
  'Abcdef-hijkl', // a hyphen
  'Abcdef_hijkl', // an underscore
  'Abcdef hijkl', // a space
  ' Abcdefghijk', // a leading space
  'Abcdefghijk\n',
  '\u00C4bcdefghijkl', // a letter outside ASCII
];

// Inherited names: unknown ids like any other (C15).
const INHERITED_NAMES: readonly string[] = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf'];

function source(id: string, over: Partial<MutableSource> = {}): MutableSource {
  return {
    id,
    kind: 'pdf',
    file: `${id}.pdf`,
    originalName: 'P-201.pdf',
    byteLength: 4096,
    sha256: SHA_C,
    pageCount: 2,
    importedAt: T_IMPORTED,
    ...over,
  };
}

function sheetInput(id: string, sourceId: string, pageIndex = 0, over: Partial<SheetInput> = {}): SheetInput {
  return {
    id,
    name: 'P-201',
    source: { sourceId, pageIndex },
    raster: pdfRaster(10800, 7200),
    ...over,
  };
}

/**
 * The sheet importSheets must store for `input`: trimmed name, the seven
 * raster fields (C84), unrotated, uncalibrated, run numbers starting at 1
 * (C85).
 */
function storedSheet(input: SheetInput): MutableSheet {
  const page = input.raster.pdfPage;
  return {
    id: input.id,
    name: input.name.trim(),
    source: { sourceId: input.source.sourceId, pageIndex: input.source.pageIndex },
    raster: {
      widthPx: input.raster.widthPx,
      heightPx: input.raster.heightPx,
      pxPerInch: input.raster.pxPerInch,
      pxPerPoint: input.raster.pxPerPoint,
      orientationTag: input.raster.orientationTag,
      orientationApplied: false,
      pdfPage:
        page === null
          ? null
          : { view: [page.view[0], page.view[1], page.view[2], page.view[3]], rotate: page.rotate, userUnit: page.userUnit },
    },
    rotation: 0,
    calibration: null,
    nextRunNumber: 1,
  };
}

/**
 * States, on an expected document, what createRun must have done: the run is
 * there with `number`, at the end of the run order, and its sheet's counter is
 * `number + 1` (C85). `number` is written out by each test from the fixture.
 */
function addExpectedRun(expected: MutableDoc, id: string, sheetId: string, number: number, vertices: MutableVertex[]): void {
  expected.runs[id] = { id, sheetId, number, vertices, props: null };
  expected.runOrder.push(id);
  sheetOf(expected, sheetId).nextRunNumber = number + 1;
}

const vtx = (id: string, x: number, y: number): MutableVertex => ({ id, x, y });

// ---------------------------------------------------------------------------
// Shape of a command
// ---------------------------------------------------------------------------

describe('command shape', () => {
  const EXPECTED_LABELS = {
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
  } as const;

  it('COMMAND_TYPES lists the eleven Phase 1 commands, and COMMAND_LABELS gives each its label', () => {
    expect([...COMMAND_TYPES]).toEqual([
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
    expect({ ...COMMAND_LABELS }).toStrictEqual(EXPECTED_LABELS);
  });

  // Every factory, with arguments that are valid in form.
  const made: readonly (readonly [keyof typeof EXPECTED_LABELS, Command])[] = [
    ['importSheets', importSheets({ sources: [], sheets: [] })],
    ['renameSheet', renameSheet(ID.sht1, 'x')],
    ['reorderSheets', reorderSheets([ID.sht1])],
    ['deleteSheets', deleteSheets([ID.sht1])],
    ['rotateSheet', rotateSheet(ID.sht1, 1)],
    ['setCalibration', setCalibration(ID.sht1, calibration500())],
    ['createRun', createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [] })],
    ['appendVertex', appendVertex(ID.run1, vtx(NEW.v1, 1, 2))],
    ['removeLastVertex', removeLastVertex(ID.run1)],
    ['deleteRuns', deleteRuns([ID.run1])],
    ['updateProjectInfo', updateProjectInfo({ notes: 'x' })],
  ];

  for (const [type, command] of made) {
    it(`${type}: type '${type}', label '${EXPECTED_LABELS[type]}', apply a function`, () => {
      expect(command.type).toBe(type);
      expect(command.label).toBe(EXPECTED_LABELS[type]);
      expect(typeof command.apply).toBe('function');
    });
  }

  it('factories never throw, whatever their arguments (everything is checked by apply)', () => {
    const garbage: unknown[] = [undefined, null, NaN, -1, 'x', {}, [], () => 0, Symbol('s')];
    for (const g of garbage) {
      const anyArg = g as never;
      expect(() => importSheets(anyArg)).not.toThrow();
      expect(() => renameSheet(anyArg, anyArg)).not.toThrow();
      expect(() => reorderSheets(anyArg)).not.toThrow();
      expect(() => deleteSheets(anyArg)).not.toThrow();
      expect(() => rotateSheet(anyArg, anyArg)).not.toThrow();
      expect(() => setCalibration(anyArg, anyArg)).not.toThrow();
      expect(() => createRun(anyArg)).not.toThrow();
      expect(() => appendVertex(anyArg, anyArg)).not.toThrow();
      expect(() => removeLastVertex(anyArg)).not.toThrow();
      expect(() => deleteRuns(anyArg)).not.toThrow();
      expect(() => updateProjectInfo(anyArg)).not.toThrow();
    }
  });

  it('a factory does not change or freeze its arguments', () => {
    const cal = calibration500();
    const order = [ID.sht3, ID.sht1, ID.sht2];
    setCalibration(ID.sht1, cal);
    reorderSheets(order);
    expectSameData(cal, calibration500());
    expect(order).toEqual([ID.sht3, ID.sht1, ID.sht2]);
    expectNothingFrozen(cal);
    expect(Object.isFrozen(order)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// importSheets
// ---------------------------------------------------------------------------

describe('importSheets', () => {
  it('adds new sources and sheets, sheets unrotated and uncalibrated, names trimmed, appended in the given order', () => {
    const start = baseDoc();
    const src = source(NEW.src);
    const a = sheetInput(NEW.sht, NEW.src, 1, { name: '  P-201  Level 2 \t' });
    const b = sheetInput(NEW.sht2, ID.srcA, 2, { name: 'M-103' }); // a source already in the document; its last page
    const expected = baseDoc();
    expected.sources[NEW.src] = source(NEW.src);
    expected.sheets[NEW.sht] = storedSheet(a);
    expected.sheets[NEW.sht2] = storedSheet(b);
    expected.sheetOrder.push(NEW.sht, NEW.sht2);
    expect(sheetOf(expected, NEW.sht).name).toBe('P-201  Level 2'); // white space inside is kept
    expectEffect(start, importSheets({ sources: [src], sheets: [a, b] }), expected);
  });

  it('keeps the order of the given sheets, not the order of their ids', () => {
    const z = mkId('Zzz', 1);
    const a = mkId('Aaa', 1);
    const start = baseDoc();
    const expected = baseDoc();
    const first = sheetInput(z, ID.srcA, 0);
    const second = sheetInput(a, ID.srcA, 1);
    expected.sheets[z] = storedSheet(first);
    expected.sheets[a] = storedSheet(second);
    expected.sheetOrder.push(z, a);
    expectEffect(start, importSheets({ sources: [], sheets: [first, second] }), expected);
  });

  it('adds a source without sheets', () => {
    const expected = baseDoc();
    expected.sources[NEW.src] = source(NEW.src, { kind: 'tiff', file: `${NEW.src}.tif`, pageCount: 7 });
    expectEffect(
      baseDoc(),
      importSheets({ sources: [source(NEW.src, { kind: 'tiff', file: `${NEW.src}.tif`, pageCount: 7 })], sheets: [] }),
      expected,
    );
  });

  it('works on an empty project', () => {
    const src = source(NEW.src, { kind: 'image', file: `${NEW.src}.png`, pageCount: 1, byteLength: 0 });
    const sh = sheetInput(NEW.sht, NEW.src, 0, { raster: imageRaster(1, 1, null, null) });
    const expected = emptyDoc();
    expected.sources[NEW.src] = clone(src);
    expected.sheets[NEW.sht] = storedSheet(sh);
    expected.sheetOrder.push(NEW.sht);
    expectEffect(emptyDoc(), importSheets({ sources: [src], sheets: [sh] }), expected);
  });

  it('accepts every documented kind with each of its extensions, and the largest safe sizes', () => {
    // C81: pdf for kind pdf; png or jpg for kind image; tif for kind tiff. Always the source's own id.
    const src3 = mkId('SrcN', 3);
    const src4 = mkId('SrcN', 4);
    const sources = [
      source(NEW.src, { kind: 'pdf', file: `${NEW.src}.pdf`, byteLength: Number.MAX_SAFE_INTEGER, pageCount: Number.MAX_SAFE_INTEGER }),
      source(NEW.src2, { kind: 'image', file: `${NEW.src2}.png`, originalName: '', sha256: SHA_A }), // the same bytes as source A: allowed
      source(src3, { kind: 'image', file: `${src3}.jpg`, originalName: 'C:\\scans\\CON.JPEG', sha256: '0'.repeat(64) }),
      source(src4, { kind: 'tiff', file: `${src4}.tif`, pageCount: 1, sha256: 'f'.repeat(64) }),
    ];
    const sh = sheetInput(NEW.sht, NEW.src, Number.MAX_SAFE_INTEGER - 1, {
      raster: {
        widthPx: Number.MAX_SAFE_INTEGER,
        heightPx: 1,
        pxPerInch: 72e9, // exactly 72 x pxPerPoint, as on every PDF page (C103)
        pxPerPoint: 1e9,
        orientationTag: null,
        orientationApplied: false,
        pdfPage: { view: [-1e300, -0.5, 1e300, 5e-324], rotate: 270, userUnit: 1e-300 },
      },
    });
    const expected = baseDoc();
    for (const s of sources) expected.sources[s.id] = clone(s);
    expected.sheets[NEW.sht] = storedSheet(sh);
    expected.sheetOrder.push(NEW.sht);
    expectEffect(baseDoc(), importSheets({ sources, sheets: [sh] }), expected);
  });

  it('records the raster fields of an image and of a PDF page as given (C84)', () => {
    const src3 = mkId('SrcN', 3);
    const sources = [source(NEW.src, { pageCount: 4 }), source(src3, { kind: 'image', file: `${src3}.jpg`, pageCount: 1 })];
    // an image with every orientation value worth a case: none, the eight EXIF values' ends, and values outside 1 to 8
    const tags = [null, 0, 1, 6, 8, 9, 65535];
    const images = tags.map((tag, i) => sheetInput(mkId('ShtI', i), src3, 0, { raster: imageRaster(800, 600, i % 2 === 0 ? 96 : null, tag) }));
    // PDF pages with each /Rotate, a UserUnit other than 1 and a view that does not start at the origin
    const rotations = [0, 90, 180, 270] as const;
    const pages = rotations.map((rotate, i) =>
      sheetInput(mkId('ShtP', i), NEW.src, i, {
        raster: {
          widthPx: 3300,
          heightPx: 2550,
          pxPerInch: 150,
          pxPerPoint: 150 / 72,
          orientationTag: null,
          orientationApplied: false,
          pdfPage: { view: [-18, 36.5, 594, 828.5], rotate, userUnit: i === 1 ? 2 : 1 },
        },
      }),
    );
    const expected = baseDoc();
    for (const s of sources) expected.sources[s.id] = clone(s);
    for (const sh of [...images, ...pages]) {
      expected.sheets[sh.id] = storedSheet(sh);
      expected.sheetOrder.push(sh.id);
    }
    const { state } = expectEffect(baseDoc(), importSheets({ sources, sheets: [...images, ...pages] }), expected);
    // spelled out once, so the helper above is not the only statement of the expectation
    expectSameData(state.sheets[mkId('ShtI', 3)]?.raster, {
      widthPx: 800,
      heightPx: 600,
      pxPerInch: null,
      pxPerPoint: null,
      orientationTag: 6,
      orientationApplied: false,
      pdfPage: null,
    });
    expectSameData(state.sheets[mkId('ShtP', 1)]?.raster, {
      widthPx: 3300,
      heightPx: 2550,
      pxPerInch: 150,
      pxPerPoint: 150 / 72,
      orientationTag: null,
      orientationApplied: false,
      pdfPage: { view: [-18, 36.5, 594, 828.5], rotate: 90, userUnit: 2 },
    });
  });

  it('stores fresh copies of exactly the documented fields: extra properties, rotation and calibration are ignored', () => {
    const src = { ...source(NEW.src), extra: 'ignored', path: 'C:/plans/M-101.pdf' };
    const sh = {
      ...sheetInput(NEW.sht, NEW.src, 0),
      rotation: 90, // a sheet always enters unrotated (C54)
      calibration: calibration500(), // and uncalibrated
      nextRunNumber: 7, // and with its run numbers starting at 1 (C85): NewSheet has no such field
      colour: 'red',
      source: { sourceId: NEW.src, pageIndex: 0, page: 1 },
      raster: {
        widthPx: 100,
        heightPx: 200,
        pxPerInch: 72,
        pxPerPoint: 1,
        orientationTag: null,
        orientationApplied: false,
        pdfPage: { view: [0, 0, 100, 200], rotate: 0, userUnit: 1 },
        dpi: 72,
      },
    };
    const expected = baseDoc();
    expected.sources[NEW.src] = source(NEW.src);
    expected.sheets[NEW.sht] = {
      id: NEW.sht,
      name: 'P-201',
      source: { sourceId: NEW.src, pageIndex: 0 },
      raster: {
        widthPx: 100,
        heightPx: 200,
        pxPerInch: 72,
        pxPerPoint: 1,
        orientationTag: null,
        orientationApplied: false,
        pdfPage: { view: [0, 0, 100, 200], rotate: 0, userUnit: 1 },
      },
      rotation: 0,
      calibration: null,
      nextRunNumber: 1,
    };
    expected.sheetOrder.push(NEW.sht);
    const args = { sources: [src], sheets: [sh] };
    const { state } = expectEffect(baseDoc(), importSheets(args as never), expected);
    // nothing of the caller's is kept, and nothing of the caller's is frozen (C10)
    expect(state.sources[NEW.src]).not.toBe(src);
    expect(state.sheets[NEW.sht]?.source).not.toBe(sh.source);
    expect(state.sheets[NEW.sht]?.raster).not.toBe(sh.raster);
    expect(state.sheets[NEW.sht]?.raster.pdfPage).not.toBe(sh.raster.pdfPage);
    expect(state.sheets[NEW.sht]?.raster.pdfPage?.view).not.toBe(sh.raster.pdfPage.view);
    expectNothingFrozen(args);
  });

  it('stores 0 for a page index or byte length given as -0', () => {
    const src = source(NEW.src, { byteLength: -0 });
    const sh = sheetInput(NEW.sht, NEW.src, -0);
    const expected = baseDoc();
    expected.sources[NEW.src] = source(NEW.src, { byteLength: 0 });
    expected.sheets[NEW.sht] = storedSheet(sheetInput(NEW.sht, NEW.src, 0));
    expected.sheetOrder.push(NEW.sht);
    expectEffect(baseDoc(), importSheets({ sources: [src], sheets: [sh] }), expected); // expectSameData tells -0 from 0
  });

  it('stores 0 for an orientation tag or a number of the PDF page view given as -0 (C9)', () => {
    const src3 = mkId('SrcN', 3);
    const image = sheetInput(NEW.sht, src3, 0, { raster: imageRaster(800, 600, null, -0) });
    const page = sheetInput(NEW.sht2, NEW.src, 0);
    page.raster.pdfPage = { view: [-0, -0, 612, 792], rotate: 0, userUnit: 1 };
    const expected = baseDoc();
    expected.sources[NEW.src] = source(NEW.src);
    expected.sources[src3] = source(src3, { kind: 'image', file: `${src3}.png` });
    expected.sheets[NEW.sht] = storedSheet(sheetInput(NEW.sht, src3, 0, { raster: imageRaster(800, 600, null, 0) }));
    const pageStored = sheetInput(NEW.sht2, NEW.src, 0);
    pageStored.raster.pdfPage = { view: [0, 0, 612, 792], rotate: 0, userUnit: 1 };
    expected.sheets[NEW.sht2] = storedSheet(pageStored);
    expected.sheetOrder.push(NEW.sht, NEW.sht2);
    expectEffect(
      baseDoc(),
      importSheets({ sources: [source(NEW.src), source(src3, { kind: 'image', file: `${src3}.png` })], sheets: [image, page] }),
      expected,
    );
  });

  it('changes nothing when both lists are empty', () => {
    expectNoChange(baseDoc(), importSheets({ sources: [], sheets: [] }));
    expectNoChange(emptyDoc(), importSheets({ sources: [], sheets: [] }));
  });

  describe('refuses', () => {
    const ok = (): { sources: MutableSource[]; sheets: SheetInput[] } => ({
      sources: [source(NEW.src)],
      sheets: [sheetInput(NEW.sht, NEW.src, 1)],
    });

    it('an argument that is not an object, or sources or sheets that are not arrays: INVALID_ARGUMENT', () => {
      for (const bad of [null, undefined, 'x']) {
        expectRefused(baseDoc(), importSheets(bad as never), 'INVALID_ARGUMENT');
      }
      for (const bad of [null, undefined, {}, 'x', 3]) {
        expectRefused(baseDoc(), importSheets({ sources: bad, sheets: ok().sheets.slice(0, 0) } as never), 'INVALID_ARGUMENT');
        expectRefused(baseDoc(), importSheets({ sources: [], sheets: bad } as never), 'INVALID_ARGUMENT');
      }
    });

    it('a source field outside its domain: INVALID_ARGUMENT', () => {
      const cases: readonly Partial<Record<keyof MutableSource, unknown>>[] = [
        { kind: 'jpeg' },
        { kind: 'PDF' },
        { kind: null },
        { file: '' },
        { file: 'plans/M-101.pdf' },
        { file: 'plans\\M-101.pdf' },
        { file: '/M-101.pdf' },
        { file: '.' },
        { file: '..' },
        { file: 42 },
        { file: null },
        { file: undefined },
        { originalName: 42 },
        { originalName: null },
        { byteLength: -1 },
        { byteLength: 1.5 },
        { byteLength: 2 ** 53 },
        { byteLength: '4096' },
        { byteLength: NaN }, // an integer field: its own code covers NaN (C8)
        { byteLength: Infinity },
        { pageCount: 0 },
        { pageCount: -1 },
        { pageCount: 2.5 },
        { pageCount: 2 ** 53 },
        { pageCount: '2' },
        { pageCount: Infinity },
      ];
      for (const over of cases) {
        const args = ok();
        args.sources = [{ ...source(NEW.src), ...over } as MutableSource];
        args.sheets = [sheetInput(NEW.sht, NEW.src, 0)];
        expectRefused(baseDoc(), importSheets(args), 'INVALID_ARGUMENT');
      }
    });

    it('a source file name that is not exactly <id>.<ext> for its kind: INVALID_ARGUMENT (C81)', () => {
      const id = NEW.src;
      // [kind, file]: the source's id is NEW.src throughout
      const cases: readonly (readonly [MutableSource['kind'], string])[] = [
        // the names the contract lists
        ['pdf', 'D:x.pdf'],
        ['pdf', 'a.pdf:evil'],
        ['pdf', 'CON'],
        ['pdf', 'x.pdf.'],
        ['pdf', `${ID.srcA}.pdf`], // another source's id with the right extension
        ['pdf', `${NEW.src2}.pdf`], // an id nothing has
        // the wrong extension for the kind
        ['pdf', `${id}.png`],
        ['pdf', `${id}.jpg`],
        ['pdf', `${id}.tif`],
        ['image', `${id}.pdf`],
        ['image', `${id}.tif`],
        ['image', `${id}.jpeg`],
        ['image', `${id}.gif`],
        ['tiff', `${id}.tiff`],
        ['tiff', `${id}.png`],
        ['tiff', `${id}.pdf`],
        // the extension must be lower case
        ['pdf', `${id}.PDF`],
        ['pdf', `${id}.Pdf`],
        ['image', `${id}.PNG`],
        ['image', `${id}.JPG`],
        ['tiff', `${id}.TIF`],
        // the id must be this source's id, character for character
        ['pdf', `${id.toLowerCase()}.pdf`],
        ['pdf', `${id.toUpperCase()}.pdf`],
        ['pdf', `${id.slice(0, 11)}.pdf`],
        ['pdf', `${id}0.pdf`],
        // nothing before, between or after
        ['pdf', id],
        ['pdf', `${id}.`],
        ['pdf', `${id}pdf`],
        ['pdf', `.pdf`],
        ['pdf', `${id}..pdf`],
        ['pdf', `${id}.pdf.`],
        ['pdf', `${id}.pdf `],
        ['pdf', ` ${id}.pdf`],
        ['pdf', `${id}.pdf\n`],
        ['pdf', `${id}.pdf\u0000`],
        ['pdf', `${id}.pdf.pdf`],
        ['pdf', `${id}.pdf:stream`],
        ['pdf', `${id}.pdf::$DATA`],
        ['pdf', `./${id}.pdf`],
        ['pdf', `sources/${id}.pdf`],
        ['pdf', `..\\${id}.pdf`],
        ['pdf', `C:${id}.pdf`],
        ['pdf', `${id}.p\u0064f\u200B`], // a zero-width space at the end
        ['image', `${id}.png.jpg`],
        ['image', `${id}.jpg/`],
        // Windows device names and what Windows trims
        ['pdf', 'NUL.pdf'],
        ['pdf', 'COM1.pdf'],
        ['pdf', 'aux.pdf'],
      ];
      for (const [kind, file] of cases) {
        expectRefused(baseDoc(), importSheets({ sources: [source(id, { kind, file })], sheets: [] }), 'INVALID_ARGUMENT');
      }
    });

    it('a sha256 that is not 64 lower-case hex digits: INVALID_ARGUMENT (C80)', () => {
      const good = SHA_C;
      const cases: readonly unknown[] = [
        good.slice(0, 63), // 63 characters
        `${good}0`, // 65
        good.toUpperCase(), // upper case
        `${good.slice(0, 63)}g`, // not a hex digit
        `${good.slice(0, 63)}G`,
        ` ${good.slice(1)}`, // 64 characters, one of them a space
        `${good.slice(0, 63)}\n`,
        `0x${good.slice(2)}`,
        `${good.slice(0, 32)}-${good.slice(33)}`,
        '\uFF10'.repeat(64), // full-width digits
        '',
        'sha256',
        undefined, // a missing property
        null,
        0,
        Number('0x' + good.slice(0, 8)),
        [good],
        { hex: good },
      ];
      for (const bad of cases) {
        const src = { ...source(NEW.src), sha256: bad };
        expectRefused(baseDoc(), importSheets({ sources: [src as never], sheets: [] }), 'INVALID_ARGUMENT');
      }
      // a missing property (not even present with the value undefined)
      const { sha256: _dropped, ...without } = source(NEW.src);
      void _dropped;
      expectRefused(baseDoc(), importSheets({ sources: [without as never], sheets: [] }), 'INVALID_ARGUMENT');
    });

    describe('a raster that breaks rule V4 (C84)', () => {
      /** importSheets of one new PDF source and one sheet on it with the given raster. */
      const withRaster = (raster: unknown): Command =>
        importSheets({ sources: [source(NEW.src)], sheets: [{ ...sheetInput(NEW.sht, NEW.src, 0), raster }] } as never);
      /** The same on a new image source. */
      const withImageRaster = (raster: unknown): Command =>
        importSheets({
          sources: [source(NEW.src, { kind: 'image', file: `${NEW.src}.png`, pageCount: 1 })],
          sheets: [{ ...sheetInput(NEW.sht, NEW.src, 0), raster }],
        } as never);
      const page = (over: Record<string, unknown>): Record<string, unknown> => ({
        ...pdfRaster(),
        pdfPage: { view: [0, 0, 3456, 2592], rotate: 0, userUnit: 1, ...over },
      });

      it('accepts the two valid shapes this block varies', () => {
        // a guard: the refusals below are caused by the one thing each of them changes
        expect(dispatchOn(baseDoc(), withRaster(pdfRaster())).changed).toBe(true);
        expect(dispatchOn(baseDoc(), withImageRaster(imageRaster(800, 600, 96, 6))).changed).toBe(true);
      });

      it('orientationApplied that is not exactly false: INVALID_ARGUMENT', () => {
        for (const bad of [true, 0, null, undefined, 'false', '']) {
          expectRefused(baseDoc(), withImageRaster({ ...imageRaster(), orientationApplied: bad }), 'INVALID_ARGUMENT');
          expectRefused(baseDoc(), withRaster({ ...pdfRaster(), orientationApplied: bad }), 'INVALID_ARGUMENT');
        }
      });

      it('a missing field: INVALID_ARGUMENT', () => {
        for (const field of ['orientationTag', 'orientationApplied', 'pdfPage'] as const) {
          const image: Partial<MutableRaster> = imageRaster();
          delete image[field];
          expectRefused(baseDoc(), withImageRaster(image), 'INVALID_ARGUMENT');
        }
        const pdf: Partial<MutableRaster> = pdfRaster();
        delete pdf.orientationApplied;
        expectRefused(baseDoc(), withRaster(pdf), 'INVALID_ARGUMENT');
      });

      it('an orientationTag that is neither null nor an integer from 0 to 65535: INVALID_ARGUMENT', () => {
        for (const bad of [-1, 0.5, 6.5, 65536, 1e9, -65535, NaN, Infinity, -Infinity, '6', true, [6], {}]) {
          expectRefused(baseDoc(), withImageRaster({ ...imageRaster(), orientationTag: bad }), 'INVALID_ARGUMENT');
        }
      });

      it('accepts 0 and 65535 as orientation tags, the two ends of the range', () => {
        expect(dispatchOn(baseDoc(), withImageRaster(imageRaster(800, 600, null, 0))).changed).toBe(true);
        expect(dispatchOn(baseDoc(), withImageRaster(imageRaster(800, 600, null, 65535))).changed).toBe(true);
      });

      it('a pdfPage that is not an object with exactly view, rotate and userUnit: INVALID_ARGUMENT', () => {
        for (const bad of [
          'page',
          7,
          true,
          [],
          [[0, 0, 612, 792], 0, 1],
          { view: [0, 0, 3456, 2592], rotate: 0 }, // userUnit missing
          { view: [0, 0, 3456, 2592], userUnit: 1 }, // rotate missing
          { rotate: 0, userUnit: 1 }, // view missing
          { view: [0, 0, 3456, 2592], rotate: 0, userUnit: 1, label: 'i' }, // one too many
          {},
        ]) {
          expectRefused(baseDoc(), withRaster({ ...pdfRaster(), pdfPage: bad }), 'INVALID_ARGUMENT');
        }
      });

      it('a view that is not an array of four numbers: INVALID_ARGUMENT', () => {
        for (const bad of [
          [0, 0, 3456], // three numbers
          [0, 0, 3456, 2592, 0], // five
          [],
          [0, 0, '3456', 2592],
          [0, 0, null, 2592],
          [0, 0, undefined, 2592],
          '0 0 3456 2592',
          { 0: 0, 1: 0, 2: 3456, 3: 2592, length: 4 },
          null,
          undefined,
        ]) {
          expectRefused(baseDoc(), withRaster(page({ view: bad })), 'INVALID_ARGUMENT');
        }
      });

      it('a number of the view that is not finite: NON_FINITE', () => {
        for (let i = 0; i < 4; i += 1) {
          for (const bad of [NaN, Infinity, -Infinity]) {
            const view = [0, 0, 3456, 2592];
            view[i] = bad;
            expectRefused(baseDoc(), withRaster(page({ view })), 'NON_FINITE');
          }
        }
      });

      it('a rotate that is not 0, 90, 180 or 270: INVALID_ARGUMENT', () => {
        for (const bad of [45, 360, -90, 1, 89.99, NaN, Infinity, '90', null, undefined]) {
          expectRefused(baseDoc(), withRaster(page({ rotate: bad })), 'INVALID_ARGUMENT');
        }
      });

      it('a userUnit that is not greater than 0: INVALID_ARGUMENT; not finite: NON_FINITE', () => {
        for (const bad of [0, -0, -1, -1e-300, '1', null, undefined]) {
          expectRefused(baseDoc(), withRaster(page({ userUnit: bad })), 'INVALID_ARGUMENT');
        }
        for (const bad of [NaN, Infinity, -Infinity]) {
          expectRefused(baseDoc(), withRaster(page({ userUnit: bad })), 'NON_FINITE');
        }
      });

      it('pdfPage given while pxPerPoint is null, or null while it is not: INVALID_ARGUMENT', () => {
        expectRefused(baseDoc(), withRaster({ ...pdfRaster(), pxPerPoint: null }), 'INVALID_ARGUMENT');
        expectRefused(baseDoc(), withRaster({ ...pdfRaster(), pdfPage: null }), 'INVALID_ARGUMENT');
        expectRefused(baseDoc(), withImageRaster({ ...imageRaster(800, 600, 72, null), pxPerPoint: 1 }), 'INVALID_ARGUMENT');
        expectRefused(
          baseDoc(),
          withImageRaster({ ...imageRaster(), pdfPage: { view: [0, 0, 4000, 3000], rotate: 0, userUnit: 1 } }),
          'INVALID_ARGUMENT',
        );
      });

      it('an orientationTag on a PDF page: INVALID_ARGUMENT', () => {
        for (const tag of [0, 1, 6, 65535]) {
          expectRefused(baseDoc(), withRaster({ ...pdfRaster(), orientationTag: tag }), 'INVALID_ARGUMENT');
        }
      });

      it('a raster that is not an object, with a CoreError (never a TypeError)', () => {
        for (const bad of [null, undefined, 'raster', 3]) {
          expectRefusedIn(baseDoc(), withRaster(bad), ['INVALID_ARGUMENT', 'INVALID_RASTER_SIZE']);
        }
      });

      it('ties the raster to the kind of its source, and pxPerInch to 72 x pxPerPoint on a PDF page (C103)', () => {
        // Settled before version 1 froze. Refused by the command itself, so a store never holds a document
        // that validateProjectDoc (and so the save) would refuse.
        expectRefusedIn(baseDoc(), withRaster(imageRaster(800, 600, 96, 6)), ['INVALID_ARGUMENT']); // image-shaped, on a PDF source
        expectRefusedIn(baseDoc(), withImageRaster(pdfRaster()), ['INVALID_ARGUMENT']); // PDF-shaped, on an image source
        expectRefusedIn(baseDoc(), withRaster({ ...pdfRaster(), pxPerInch: 150 }), ['INVALID_ARGUMENT']); // not 72 x pxPerPoint
        expectRefusedIn(baseDoc(), withRaster({ ...pdfRaster(), pxPerInch: null }), ['INVALID_ARGUMENT']); // a PDF page without pxPerInch
        // What the import writes is accepted, also by a store that checks every result.
        const checkedImport = (command: Command): MutableDoc => {
          const store = createDocStore(clone(baseDoc()), { validate: validateProjectDoc });
          expect(store.dispatch(command)).toBe(true);
          expect(validateProjectDoc(store.getState())).toStrictEqual({ ok: true });
          return clone(store.getState());
        };
        const onPdf = checkedImport(withRaster({ ...pdfRaster(), pxPerPoint: 2.5, pxPerInch: 72 * 2.5 }));
        expect(sheetOf(onPdf, NEW.sht).raster.pxPerInch).toBe(180);
        const onImage = checkedImport(withImageRaster(imageRaster(800, 600, 96, 6)));
        expectSameData(sheetOf(onImage, NEW.sht).raster, imageRaster(800, 600, 96, 6), 'raster');
      });
    });

    it('a sheet name that is not a string: INVALID_ARGUMENT; empty after trimming: EMPTY_NAME', () => {
      for (const bad of [42, null, undefined, ['M-101']]) {
        const args = ok();
        args.sheets = [{ ...sheetInput(NEW.sht, NEW.src, 0), name: bad as never }];
        expectRefused(baseDoc(), importSheets(args), 'INVALID_ARGUMENT');
      }
      for (const blank of ['', ' ', '   ', '\t\n', '\u00A0', '\u3000']) {
        const args = ok();
        args.sheets = [sheetInput(NEW.sht, NEW.src, 0, { name: blank })];
        expectRefused(baseDoc(), importSheets(args), 'EMPTY_NAME');
      }
    });

    it('a resolution that is neither null nor above 0: INVALID_ARGUMENT; not finite: NON_FINITE', () => {
      for (const field of ['pxPerInch', 'pxPerPoint'] as const) {
        for (const bad of [0, -0, -300, '300', undefined]) {
          const args = ok();
          const sh = sheetInput(NEW.sht, NEW.src, 0);
          args.sheets = [{ ...sh, raster: { ...sh.raster, [field]: bad } as never }];
          expectRefused(baseDoc(), importSheets(args), 'INVALID_ARGUMENT');
        }
        for (const bad of [NaN, Infinity, -Infinity]) {
          const args = ok();
          const sh = sheetInput(NEW.sht, NEW.src, 0);
          args.sheets = [{ ...sh, raster: { ...sh.raster, [field]: bad } }];
          expectRefused(baseDoc(), importSheets(args), 'NON_FINITE');
        }
      }
    });

    it('a raster size that is not a positive safe integer: INVALID_RASTER_SIZE', () => {
      for (const field of ['widthPx', 'heightPx'] as const) {
        for (const bad of [0, -1, 1.5, 0.5, 2 ** 53, NaN, Infinity, '100', null]) {
          const args = ok();
          const sh = sheetInput(NEW.sht, NEW.src, 0);
          args.sheets = [{ ...sh, raster: { ...sh.raster, [field]: bad } as never }];
          expectRefused(baseDoc(), importSheets(args), 'INVALID_RASTER_SIZE');
        }
      }
    });

    it('a malformed source or sheet id: INVALID_ID', () => {
      for (const bad of MALFORMED_IDS) {
        expectRefused(
          baseDoc(),
          importSheets({ sources: [source(bad)], sheets: [] }),
          'INVALID_ID',
        );
        expectRefused(
          baseDoc(),
          importSheets({ sources: [], sheets: [sheetInput(bad, ID.srcA, 0)] }),
          'INVALID_ID',
        );
      }
    });

    it('a source id or sheet id already in use anywhere in the document: DUPLICATE_ID', () => {
      for (const [, id] of IDS_IN_USE) {
        expectRefused(baseDoc(), importSheets({ sources: [source(id)], sheets: [] }), 'DUPLICATE_ID');
        expectRefused(baseDoc(), importSheets({ sources: [], sheets: [sheetInput(id, ID.srcA, 0)] }), 'DUPLICATE_ID');
      }
    });

    it('the same id twice within the command: DUPLICATE_ID', () => {
      // two sources
      expectRefused(baseDoc(), importSheets({ sources: [source(NEW.src), source(NEW.src)], sheets: [] }), 'DUPLICATE_ID');
      // two sheets
      expectRefused(
        baseDoc(),
        importSheets({ sources: [], sheets: [sheetInput(NEW.sht, ID.srcA, 0), sheetInput(NEW.sht, ID.srcA, 1)] }),
        'DUPLICATE_ID',
      );
      // a source and a sheet
      expectRefused(
        baseDoc(),
        importSheets({ sources: [source(NEW.src)], sheets: [sheetInput(NEW.src, NEW.src, 0)] }),
        'DUPLICATE_ID',
      );
    });

    it('an importedAt that is not a canonical timestamp: INVALID_TIMESTAMP', () => {
      for (const bad of ['2026-12-17T21:00:00Z', '2026-12-17 21:00:00.000Z', '2026-02-30T00:00:00.000Z', 'yesterday', '']) {
        expectRefused(baseDoc(), importSheets({ sources: [source(NEW.src, { importedAt: bad })], sheets: [] }), 'INVALID_TIMESTAMP');
      }
    });

    it('a sheet whose source is neither in the document nor in the command: UNKNOWN_SOURCE', () => {
      for (const bad of [NEW.unknown, NEW.src2, ...INHERITED_NAMES]) {
        expectRefused(
          baseDoc(),
          importSheets({ sources: [source(NEW.src)], sheets: [sheetInput(NEW.sht, bad, 0)] }),
          'UNKNOWN_SOURCE',
        );
      }
      // a sheet id is not a source
      expectRefused(baseDoc(), importSheets({ sources: [], sheets: [sheetInput(NEW.sht, ID.sht1, 0)] }), 'UNKNOWN_SOURCE');
    });

    it('a page index outside the source pages: PAGE_INDEX_OUT_OF_RANGE', () => {
      // a new source with 2 pages, and source A (3 pages) already in the document
      for (const [sourceId, bad] of [
        [NEW.src, 2],
        [NEW.src, -1],
        [NEW.src, 0.5],
        [NEW.src, NaN],
        [NEW.src, Infinity],
        [ID.srcA, 3],
        [ID.srcA, 99],
        [ID.srcB, 1], // a single image has only page 0
      ] as const) {
        expectRefused(
          baseDoc(),
          importSheets({ sources: [source(NEW.src)], sheets: [sheetInput(NEW.sht, sourceId, bad)] }),
          'PAGE_INDEX_OUT_OF_RANGE',
        );
      }
    });

    it('nothing at all when only the last of several sheets is wrong', () => {
      const sheets = [sheetInput(NEW.sht, NEW.src, 0), sheetInput(NEW.sht2, NEW.src, 5)];
      expectRefused(baseDoc(), importSheets({ sources: [source(NEW.src)], sheets }), 'PAGE_INDEX_OUT_OF_RANGE');
    });
  });
});

// ---------------------------------------------------------------------------
// renameSheet
// ---------------------------------------------------------------------------

describe('renameSheet', () => {
  it('stores the name trimmed at both ends, keeping white space inside', () => {
    const expected = baseDoc();
    sheetOf(expected, ID.sht2).name = 'P-101  Level 1';
    expectEffect(baseDoc(), renameSheet(ID.sht2, ' \t P-101  Level 1 \n'), expected);
  });

  it('accepts any non-blank text, including quotes, backslashes and characters outside ASCII', () => {
    for (const name of ['A', 'Sheet "A" \\ rev 2', 'D\u00E9tail \u21163', '\u7BA1\u9053\u5E73\u9762\u56FE', 'x'.repeat(1000)]) {
      const expected = baseDoc();
      sheetOf(expected, ID.sht3).name = name;
      expectEffect(baseDoc(), renameSheet(ID.sht3, name), expected);
    }
  });

  it('changes nothing when the trimmed name is the current one', () => {
    expectNoChange(baseDoc(), renameSheet(ID.sht1, 'M-101'));
    expectNoChange(baseDoc(), renameSheet(ID.sht1, '  M-101 '));
  });

  it('refuses an unknown sheet: UNKNOWN_SHEET', () => {
    for (const bad of [NEW.unknown, ID.run1, ID.srcA, ID.doc, '', ...INHERITED_NAMES]) {
      expectRefused(baseDoc(), renameSheet(bad, 'New name'), 'UNKNOWN_SHEET');
    }
  });

  it('refuses a name that is not a string: INVALID_ARGUMENT', () => {
    for (const bad of [42, null, undefined, {}, ['M-101']]) {
      expectRefused(baseDoc(), renameSheet(ID.sht1, bad as never), 'INVALID_ARGUMENT');
    }
  });

  it('refuses a name that is empty after trimming: EMPTY_NAME', () => {
    for (const blank of ['', ' ', '\t', '\n\r ', '\u00A0']) {
      expectRefused(baseDoc(), renameSheet(ID.sht1, blank), 'EMPTY_NAME');
    }
  });
});

// ---------------------------------------------------------------------------
// reorderSheets
// ---------------------------------------------------------------------------

describe('reorderSheets', () => {
  it('replaces the sheet order with a copy of the given one', () => {
    const order = [ID.sht3, ID.sht1, ID.sht2];
    const expected = baseDoc();
    expected.sheetOrder = [ID.sht3, ID.sht1, ID.sht2];
    const { state } = expectEffect(baseDoc(), reorderSheets(order), expected);
    expect(state.sheetOrder).not.toBe(order);
    expect(Object.isFrozen(order)).toBe(false);
    order.reverse(); // the caller's array stays the caller's
    expect(state.sheetOrder).toEqual([ID.sht3, ID.sht1, ID.sht2]);
  });

  it('moves only the order: sheets, runs and sources stay as they were', () => {
    const { before, state } = dispatchOn(baseDoc(), reorderSheets([ID.sht2, ID.sht3, ID.sht1]));
    expect(state.sheets).toBe(before.sheets);
    expect(state.runs).toBe(before.runs);
    expect(state.sources).toBe(before.sources);
    expect(state.runOrder).toBe(before.runOrder);
  });

  it('changes nothing for the current order, also on an empty project', () => {
    expectNoChange(baseDoc(), reorderSheets([ID.sht1, ID.sht2, ID.sht3]));
    expectNoChange(emptyDoc(), reorderSheets([]));
  });

  it('refuses anything that is not exactly the current ids, each once: NOT_A_PERMUTATION', () => {
    const bad: unknown[] = [
      [ID.sht1, ID.sht2], // one missing
      [ID.sht1, ID.sht2, ID.sht3, ID.sht1], // one twice, longer
      [ID.sht1, ID.sht2, ID.sht2], // one twice, same length
      [ID.sht1, ID.sht2, NEW.unknown], // an unknown id
      [ID.sht1, ID.sht2, ID.run1], // an id of something else
      [ID.sht1, ID.sht2, 'toString'],
      [],
      [ID.sht1, ID.sht2, ID.sht3, NEW.unknown],
      [ID.sht1, ID.sht2, 3],
      [ID.sht1, ID.sht2, null],
      null,
      undefined,
      'abc',
      { 0: ID.sht1, 1: ID.sht2, 2: ID.sht3, length: 3 },
    ];
    for (const order of bad) {
      expectRefused(baseDoc(), reorderSheets(order as never), 'NOT_A_PERMUTATION');
    }
    expectRefused(emptyDoc(), reorderSheets([ID.sht1]), 'NOT_A_PERMUTATION');
  });
});

// ---------------------------------------------------------------------------
// deleteSheets
// ---------------------------------------------------------------------------

describe('deleteSheets', () => {
  it('removes a sheet and the runs drawn on it; the sources stay', () => {
    const expected = baseDoc();
    delete expected.sheets[ID.sht1];
    expected.sheetOrder = [ID.sht2, ID.sht3];
    delete expected.runs[ID.run1];
    delete expected.runs[ID.run2];
    expected.runOrder = [ID.run3];
    expectEffect(baseDoc(), deleteSheets([ID.sht1]), expected);
  });

  it('keeps the relative order of what remains', () => {
    const start = baseDoc();
    start.sheetOrder = [ID.sht3, ID.sht2, ID.sht1];
    start.runOrder = [ID.run3, ID.run2, ID.run1];
    const expected = clone(start);
    delete expected.sheets[ID.sht2];
    expected.sheetOrder = [ID.sht3, ID.sht1];
    delete expected.runs[ID.run3];
    expected.runOrder = [ID.run2, ID.run1];
    expectEffect(start, deleteSheets([ID.sht2]), expected);
  });

  it('treats the list as a set: an id listed twice is deleted once', () => {
    const expected = baseDoc();
    delete expected.sheets[ID.sht1];
    delete expected.sheets[ID.sht3];
    expected.sheetOrder = [ID.sht2];
    delete expected.runs[ID.run1];
    delete expected.runs[ID.run2];
    expected.runOrder = [ID.run3];
    expectEffect(baseDoc(), deleteSheets([ID.sht3, ID.sht1, ID.sht3, ID.sht1]), expected);
  });

  it('deletes a sheet without runs, and all sheets', () => {
    const one = baseDoc();
    delete one.sheets[ID.sht3];
    one.sheetOrder = [ID.sht1, ID.sht2];
    expectEffect(baseDoc(), deleteSheets([ID.sht3]), one);

    const all = baseDoc();
    all.sheets = {};
    all.sheetOrder = [];
    all.runs = {};
    all.runOrder = [];
    expectEffect(baseDoc(), deleteSheets([ID.sht2, ID.sht3, ID.sht1]), all);
  });

  it('changes nothing for an empty list', () => {
    expectNoChange(baseDoc(), deleteSheets([]));
  });

  it('refuses a list that is not an array: INVALID_ARGUMENT', () => {
    for (const bad of [null, undefined, ID.sht1, { 0: ID.sht1, length: 1 }]) {
      expectRefused(baseDoc(), deleteSheets(bad as never), 'INVALID_ARGUMENT');
    }
  });

  it('refuses an unknown id and then deletes nothing at all: UNKNOWN_SHEET', () => {
    for (const bad of [NEW.unknown, ID.run1, ID.srcA, ...INHERITED_NAMES]) {
      expectRefused(baseDoc(), deleteSheets([ID.sht1, bad]), 'UNKNOWN_SHEET');
      expectRefused(baseDoc(), deleteSheets([bad, ID.sht2]), 'UNKNOWN_SHEET');
    }
  });
});

// ---------------------------------------------------------------------------
// rotateSheet
// ---------------------------------------------------------------------------

describe('rotateSheet', () => {
  // [rotation before, quarter turns, rotation after]; positive is clockwise.
  // k = ((turns % 4) + 4) % 4 and the rotation becomes (rotation + 90 k) % 360.
  const table: readonly (readonly [0 | 90 | 180 | 270, number, 0 | 90 | 180 | 270])[] = [
    [0, 1, 90],
    [90, 1, 180],
    [180, 1, 270],
    [270, 1, 0],
    [0, -1, 270],
    [90, -1, 0],
    [180, -1, 90],
    [270, -1, 180],
    [0, 2, 180],
    [90, 2, 270],
    [270, -2, 90],
    [0, 3, 270],
    [90, 3, 0],
    [0, -3, 90],
    [0, 5, 90], // k = 1
    [0, -5, 270], // -5 % 4 = -1; k = 3
    [90, -6, 270], // -6 % 4 = -2; k = 2
    [180, 7, 90], // k = 3: 180 + 270 = 450 -> 90
    [270, 1001, 0], // 1001 % 4 = 1
    [0, 2 ** 53 - 1, 270], // 9007199254740991 % 4 = 3
    [0, -(2 ** 53 - 1), 90], // k = ((-3) + 4) % 4 = 1
  ];

  for (const [from, turns, to] of table) {
    it(`${from} turned by ${turns} quarter turns is ${to}`, () => {
      const start = baseDoc();
      sheetOf(start, ID.sht3).rotation = from;
      const expected = clone(start);
      sheetOf(expected, ID.sht3).rotation = to;
      expectEffect(start, rotateSheet(ID.sht3, turns), expected);
    });
  }

  it('does not touch coordinates, the calibration or the runs', () => {
    const { before, state } = dispatchOn(baseDoc(), rotateSheet(ID.sht1, 1));
    expect(state.sheets[ID.sht1]?.calibration).toBe(before.sheets[ID.sht1]?.calibration);
    expect(state.sheets[ID.sht1]?.raster).toBe(before.sheets[ID.sht1]?.raster);
    expect(state.runs).toBe(before.runs);
  });

  it('changes nothing for a multiple of 4 quarter turns', () => {
    for (const turns of [0, -0, 4, -4, 8, -400, 2 ** 52]) {
      expectNoChange(baseDoc(), rotateSheet(ID.sht2, turns));
    }
  });

  it('refuses an unknown sheet: UNKNOWN_SHEET', () => {
    for (const bad of [NEW.unknown, ID.run1, ...INHERITED_NAMES]) {
      expectRefused(baseDoc(), rotateSheet(bad, 1), 'UNKNOWN_SHEET');
    }
  });

  it('refuses a number of turns that is not an integer: NON_INTEGER_TURNS', () => {
    for (const bad of [0.5, -1.5, 1e-9, NaN, Infinity, -Infinity, '1', null, undefined]) {
      expectRefused(baseDoc(), rotateSheet(ID.sht1, bad as never), 'NON_INTEGER_TURNS');
    }
  });
});

// ---------------------------------------------------------------------------
// setCalibration
// ---------------------------------------------------------------------------

describe('setCalibration', () => {
  it('calibrates an uncalibrated sheet with a copy of the seven fields', () => {
    const cal = calibration500();
    const expected = baseDoc();
    sheetOf(expected, ID.sht3).calibration = calibration500();
    const { state } = expectEffect(baseDoc(), setCalibration(ID.sht3, cal), expected);
    const stored = state.sheets[ID.sht3]?.calibration;
    expect(stored).not.toBe(cal);
    expect(stored?.a).not.toBe(cal.a);
    expect(stored?.b).not.toBe(cal.b);
    expectNothingFrozen(cal);
  });

  it('replaces an existing calibration and leaves the runs alone (their lengths are derived)', () => {
    const cal: MutableCalibration = {
      a: { x: 1200, y: 800 },
      b: { x: 2718.75, y: 800 },
      aZoom: 2,
      bZoom: 0.125,
      distanceFt: 40.5,
      enteredText: `40' 6"`,
      calibratedAt: '2026-12-18T09:00:00.000Z',
    };
    const expected = baseDoc();
    sheetOf(expected, ID.sht1).calibration = clone(cal);
    const { before, state } = expectEffect(baseDoc(), setCalibration(ID.sht1, cal), expected);
    expect(state.runs).toBe(before.runs);
  });

  it('ignores properties other than the seven', () => {
    const cal = { ...calibration500(), feetPerPixel: 0.2, a: { x: 100, y: 100, z: 1 } };
    const expected = baseDoc();
    sheetOf(expected, ID.sht3).calibration = calibration500();
    expectEffect(baseDoc(), setCalibration(ID.sht3, cal as never), expected);
  });

  it('stores 0 for a coordinate given as -0', () => {
    const cal = { ...calibration500(), a: { x: -0, y: -0 } };
    const expected = baseDoc();
    sheetOf(expected, ID.sht3).calibration = { ...calibration500(), a: { x: 0, y: 0 } };
    expectEffect(baseDoc(), setCalibration(ID.sht3, cal), expected);
  });

  it('changes nothing for a calibration equal in all seven fields to the current one', () => {
    // sheet 1 already holds exactly calibration500()
    expectNoChange(baseDoc(), setCalibration(ID.sht1, calibration500()));
  });

  it('is a change when any one of the seven fields differs, also when only a zoom does (C83)', () => {
    const variants: readonly MutableCalibration[] = [
      { ...calibration500(), a: { x: 100, y: 101 } },
      { ...calibration500(), b: { x: 401, y: 500 } },
      { ...calibration500(), aZoom: 4 },
      { ...calibration500(), bZoom: 0.5 },
      { ...calibration500(), aZoom: 2.0000000000000004 }, // the next double above 2
      { ...calibration500(), distanceFt: 100.5 },
      { ...calibration500(), enteredText: "100'-0\"" },
      { ...calibration500(), calibratedAt: '2026-12-17T21:05:00.001Z' },
    ];
    for (const cal of variants) {
      const expected = baseDoc();
      sheetOf(expected, ID.sht1).calibration = clone(cal);
      expectEffect(baseDoc(), setCalibration(ID.sht1, cal), expected);
    }
  });

  describe('the sheet rectangle, enlarged by 1 px', () => {
    // sheet 3 is 4000 x 3000 px: x from -1 to 4001, y from -1 to 3001 are allowed.
    const at = (ax: number, ay: number, bx = 2000, by = 1500): MutableCalibration => ({
      ...calibration500(),
      a: { x: ax, y: ay },
      b: { x: bx, y: by },
    });

    it('accepts points on and up to exactly 1 px outside every edge', () => {
      for (const cal of [at(-1, -1), at(4001, 3001), at(-1, 3001), at(4001, -1), at(0, 0), at(4000, 3000), at(-0.5, 3000.5)]) {
        const expected = baseDoc();
        sheetOf(expected, ID.sht3).calibration = clone(cal);
        expectEffect(baseDoc(), setCalibration(ID.sht3, cal), expected);
      }
      // the same for b
      const cal = at(2000, 1500, 4001, -1);
      const expected = baseDoc();
      sheetOf(expected, ID.sht3).calibration = clone(cal);
      expectEffect(baseDoc(), setCalibration(ID.sht3, cal), expected);
    });

    it('refuses a point more than 1 px outside: CALIBRATION_OUT_OF_BOUNDS', () => {
      const outside = [
        at(-1.001, 0),
        at(0, -1.001),
        at(4001.001, 0),
        at(0, 3001.001),
        at(-2, -2),
        at(4002, 1500),
        at(2000, 3002),
        at(-1e9, 0),
        at(1000, 1000, 4001.5, 1500), // b this time
        at(1000, 1000, 2000, -1.5),
      ];
      for (const cal of outside) {
        expectRefused(baseDoc(), setCalibration(ID.sht3, cal), 'CALIBRATION_OUT_OF_BOUNDS');
      }
      // the bounds are those of the sheet itself: (14000, 10000) fits sheet 1 but not sheet 3
      expectRefused(baseDoc(), setCalibration(ID.sht3, at(14000, 10000)), 'CALIBRATION_OUT_OF_BOUNDS');
      const expected = baseDoc();
      sheetOf(expected, ID.sht1).calibration = clone(at(14000, 10000));
      expectEffect(baseDoc(), setCalibration(ID.sht1, at(14000, 10000)), expected);
    });

    it('uses the unrotated raster size, whatever the rotation', () => {
      // sheet 2 is 14400 wide and 10800 high, shown rotated by 90; x = 14000 is still inside
      const cal = at(14000, 100, 14400, 10800);
      const expected = baseDoc();
      sheetOf(expected, ID.sht2).calibration = clone(cal);
      expectEffect(baseDoc(), setCalibration(ID.sht2, cal), expected);
      expectRefused(baseDoc(), setCalibration(ID.sht2, at(100, 11000)), 'CALIBRATION_OUT_OF_BOUNDS');
    });
  });

  it('accepts points exactly 1 px apart, and refuses closer ones: DEGENERATE_CALIBRATION', () => {
    const oneApart: MutableCalibration = { ...calibration500(), a: { x: 10, y: 10 }, b: { x: 10, y: 11 } };
    const expected = baseDoc();
    sheetOf(expected, ID.sht3).calibration = clone(oneApart);
    expectEffect(baseDoc(), setCalibration(ID.sht3, oneApart), expected);

    const degenerate: readonly MutableCalibration[] = [
      { ...calibration500(), b: { x: 100, y: 100 } }, // the same point as a
      { ...calibration500(), a: { x: 10, y: 10 }, b: { x: 10.6, y: 10.7 } }, // 0.92 px
      { ...calibration500(), a: { x: 10, y: 10 }, b: { x: 10.999, y: 10 } },
      { ...calibration500(), distanceFt: 0 },
      { ...calibration500(), distanceFt: -0 },
      { ...calibration500(), distanceFt: -100 },
      // 5e-324 ft over 3 px: the quotient rounds to 0, a scale that would make every length 0
      { ...calibration500(), a: { x: 0, y: 0 }, b: { x: 3, y: 0 }, distanceFt: 5e-324 },
    ];
    for (const cal of degenerate) {
      expectRefused(baseDoc(), setCalibration(ID.sht3, cal), 'DEGENERATE_CALIBRATION');
    }
  });

  it('refuses a coordinate or distance that is not a finite number: NON_FINITE', () => {
    const bad: readonly MutableCalibration[] = [
      { ...calibration500(), a: { x: NaN, y: 100 } },
      { ...calibration500(), a: { x: 100, y: Infinity } },
      { ...calibration500(), b: { x: -Infinity, y: 500 } },
      { ...calibration500(), b: { x: 400, y: NaN } },
      { ...calibration500(), distanceFt: NaN },
      { ...calibration500(), distanceFt: Infinity },
    ];
    for (const cal of bad) {
      expectRefused(baseDoc(), setCalibration(ID.sht3, cal), 'NON_FINITE');
    }
  });

  describe('the zooms (C83)', () => {
    it('accepts any finite zoom above 0, however small or large, and stores it as given', () => {
      for (const [aZoom, bZoom] of [
        [0.125, 16],
        [5e-324, 1.7976931348623157e308],
        [1, 1],
        [0.3333333333333333, 12.345678901234567],
      ] as const) {
        const cal = { ...calibration500(), aZoom, bZoom };
        const expected = baseDoc();
        sheetOf(expected, ID.sht3).calibration = clone(cal);
        const { state } = expectEffect(baseDoc(), setCalibration(ID.sht3, cal), expected);
        expect(state.sheets[ID.sht3]?.calibration?.aZoom).toBe(aZoom);
        expect(state.sheets[ID.sht3]?.calibration?.bZoom).toBe(bZoom);
      }
    });

    it('refuses a zoom that is not greater than 0: INVALID_ARGUMENT', () => {
      for (const field of ['aZoom', 'bZoom'] as const) {
        for (const bad of [0, -0, -1, -0.125, -5e-324, -1e308]) {
          expectRefused(baseDoc(), setCalibration(ID.sht3, { ...calibration500(), [field]: bad }), 'INVALID_ARGUMENT');
        }
      }
    });

    it('refuses a zoom that is not a finite number: NON_FINITE', () => {
      for (const field of ['aZoom', 'bZoom'] as const) {
        for (const bad of [NaN, Infinity, -Infinity]) {
          expectRefused(baseDoc(), setCalibration(ID.sht3, { ...calibration500(), [field]: bad }), 'NON_FINITE');
        }
        // a missing zoom, or one of another type, is not a finite number either
        for (const bad of [undefined, null, '2', [2]]) {
          expectRefusedIn(baseDoc(), setCalibration(ID.sht3, { ...calibration500(), [field]: bad } as never), [
            'NON_FINITE',
            'INVALID_ARGUMENT',
          ]);
        }
        const without: Partial<MutableCalibration> = calibration500();
        delete without[field];
        expectRefusedIn(baseDoc(), setCalibration(ID.sht3, without as never), ['NON_FINITE', 'INVALID_ARGUMENT']);
      }
    });

    it('never lets a zoom move the scale: the runs and the other six fields are what they were', () => {
      const store = createDocStore(baseDoc());
      const runsBefore = store.getState().runs;
      expect(store.dispatch(setCalibration(ID.sht1, { ...calibration500(), aZoom: 0.125, bZoom: 16 }))).toBe(true);
      const cal = store.getState().sheets[ID.sht1]?.calibration;
      expectSameData(cal, { ...calibration500(), aZoom: 0.125, bZoom: 16 });
      expect(store.getState().runs).toBe(runsBefore);
    });
  });

  it('refuses an enteredText that is not a string: INVALID_ARGUMENT', () => {
    for (const bad of [100, null, undefined]) {
      expectRefused(baseDoc(), setCalibration(ID.sht3, { ...calibration500(), enteredText: bad } as never), 'INVALID_ARGUMENT');
    }
  });

  it('accepts any enteredText, also an empty one: it is never interpreted again', () => {
    const cal = { ...calibration500(), enteredText: '' };
    const expected = baseDoc();
    sheetOf(expected, ID.sht3).calibration = clone(cal);
    expectEffect(baseDoc(), setCalibration(ID.sht3, cal), expected);
  });

  it('refuses a calibratedAt that is not a canonical timestamp: INVALID_TIMESTAMP', () => {
    for (const bad of ['2026-12-17T21:05:00Z', '2026-12-17T21:05:00.000+00:00', '2026-13-01T00:00:00.000Z', 'now']) {
      expectRefused(baseDoc(), setCalibration(ID.sht3, { ...calibration500(), calibratedAt: bad }), 'INVALID_TIMESTAMP');
    }
  });

  it('refuses an unknown sheet: UNKNOWN_SHEET', () => {
    for (const bad of [NEW.unknown, ID.run1, ...INHERITED_NAMES]) {
      expectRefused(baseDoc(), setCalibration(bad, calibration500()), 'UNKNOWN_SHEET');
    }
  });

  it('refuses a calibration that is not an object', () => {
    for (const bad of [null, undefined, 'x', 3]) {
      expectRefusedIn(baseDoc(), setCalibration(ID.sht3, bad as never), ['INVALID_ARGUMENT', 'NON_FINITE']);
    }
    expectRefusedIn(baseDoc(), setCalibration(ID.sht3, { ...calibration500(), a: null } as never), [
      'INVALID_ARGUMENT',
      'NON_FINITE',
    ]);
  });
});

// ---------------------------------------------------------------------------
// createRun
// ---------------------------------------------------------------------------

describe('createRun', () => {
  it('adds a run with fresh copies of its vertices and appends it to the run order', () => {
    const vertices = [vtx(NEW.v1, 100, 100), vtx(NEW.v2, 400, 500), vtx(NEW.v3, 400, 900)];
    const expected = baseDoc();
    // sheet 2 has one run, numbered 1, and its counter is at 2
    addExpectedRun(expected, NEW.run, ID.sht2, 2, [vtx(NEW.v1, 100, 100), vtx(NEW.v2, 400, 500), vtx(NEW.v3, 400, 900)]);
    expectSameData(expected.runs[NEW.run], {
      id: NEW.run,
      sheetId: ID.sht2,
      number: 2,
      vertices: [vtx(NEW.v1, 100, 100), vtx(NEW.v2, 400, 500), vtx(NEW.v3, 400, 900)],
      props: null,
    });
    expect(sheetOf(expected, ID.sht2).nextRunNumber).toBe(3);
    const args = { id: NEW.run, sheetId: ID.sht2, vertices };
    const { state } = expectEffect(baseDoc(), createRun(args), expected);
    expect(state.runs[NEW.run]?.vertices).not.toBe(vertices);
    expect(state.runs[NEW.run]?.vertices[0]).not.toBe(vertices[0]);
    expectNothingFrozen(args);
  });

  it('appends to the run order, which is creation order, not id order', () => {
    const early = mkId('Aaaa', 1); // sorts before every fixture run id
    const expected = baseDoc();
    addExpectedRun(expected, early, ID.sht1, 6, [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1, 0)]); // sheet 1's counter is at 6
    expect(expected.runOrder).toEqual([ID.run1, ID.run2, ID.run3, early]);
    expectEffect(baseDoc(), createRun({ id: early, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1, 0)] }), expected);
  });

  it('ignores extra properties and stores props: null', () => {
    const args = {
      id: NEW.run,
      sheetId: ID.sht1,
      vertices: [{ ...vtx(NEW.v1, 0, 0), connectsTo: ID.run1 }, vtx(NEW.v2, 10, 0)],
      props: { size: '2"' },
      lengthFt: 2,
      number: 1, // a number is never passed in by the caller (C85): it is ignored like any other extra
    };
    const expected = baseDoc();
    addExpectedRun(expected, NEW.run, ID.sht1, 6, [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 10, 0)]);
    expectEffect(baseDoc(), createRun(args as never), expected);
  });

  it('lets vertices lie anywhere, also far outside the sheet, and lets non-consecutive vertices coincide', () => {
    const vertices = [vtx(NEW.v1, -5000, -5000), vtx(NEW.v2, 1e9, 0.25), vtx(NEW.v3, -5000, -5000), vtx(NEW.v4, -5000, 1e-300)];
    const expected = baseDoc();
    addExpectedRun(expected, NEW.run, ID.sht1, 6, clone(vertices));
    expectEffect(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices }), expected);
  });

  it('stores 0 for a coordinate given as -0', () => {
    const expected = baseDoc();
    addExpectedRun(expected, NEW.run, ID.sht1, 6, [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 0, 5)]);
    expectEffect(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, -0, -0), vtx(NEW.v2, -0, 5)] }), expected);
  });

  it('accepts consecutive vertices exactly 1e-6 px apart', () => {
    // Math.hypot(1e-6, 0) is exactly 1e-6, which is not below the threshold
    const vertices = [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1e-6, 0), vtx(NEW.v3, 1e-6, 1e-6)];
    const expected = baseDoc();
    addExpectedRun(expected, NEW.run, ID.sht1, 6, clone(vertices));
    expectEffect(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices }), expected);
  });

  describe('the guardrail: an uncalibrated sheet cannot be drawn on', () => {
    it('refuses a run on an uncalibrated sheet: SHEET_NOT_CALIBRATED', () => {
      expectRefused(
        baseDoc(),
        createRun({ id: NEW.run, sheetId: ID.sht3, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 100, 0)] }),
        'SHEET_NOT_CALIBRATED',
      );
    });

    it('accepts the same run once the sheet is calibrated', () => {
      const store = createDocStore(baseDoc());
      const run = createRun({ id: NEW.run, sheetId: ID.sht3, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 100, 0)] });
      expectCoreError(() => store.dispatch(run), 'SHEET_NOT_CALIBRATED');
      expect(store.dispatch(setCalibration(ID.sht3, calibration500()))).toBe(true);
      expect(store.dispatch(run)).toBe(true);
      expect(store.getState().runOrder).toEqual([ID.run1, ID.run2, ID.run3, NEW.run]);
    });
  });

  it('refuses an argument that is not an object with a CoreError (never a TypeError)', () => {
    for (const bad of [null, undefined, 'run']) {
      expectRefusedIn(baseDoc(), createRun(bad as never), ['INVALID_ARGUMENT', 'INVALID_ID', 'UNKNOWN_SHEET']);
    }
  });

  it('refuses vertices that are not an array: INVALID_ARGUMENT', () => {
    for (const bad of [null, undefined, 'v', { 0: vtx(NEW.v1, 0, 0), 1: vtx(NEW.v2, 1, 0), length: 2 }]) {
      expectRefused(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices: bad } as never), 'INVALID_ARGUMENT');
    }
  });

  it('refuses a malformed run id or vertex id: INVALID_ID', () => {
    for (const bad of MALFORMED_IDS) {
      expectRefused(
        baseDoc(),
        createRun({ id: bad, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1, 0)] }),
        'INVALID_ID',
      );
      expectRefused(
        baseDoc(),
        createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(bad, 1, 0)] }),
        'INVALID_ID',
      );
    }
  });

  it('refuses an id already in use anywhere in the document: DUPLICATE_ID', () => {
    for (const [, id] of IDS_IN_USE) {
      expectRefused(baseDoc(), createRun({ id, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1, 0)] }), 'DUPLICATE_ID');
      expectRefused(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(id, 0, 0), vtx(NEW.v2, 1, 0)] }), 'DUPLICATE_ID');
    }
  });

  it('refuses an id given twice in the command: DUPLICATE_ID', () => {
    // two vertices with the same id
    expectRefused(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v1, 1, 0)] }), 'DUPLICATE_ID');
    // non-consecutive vertices with the same id
    expectRefused(
      baseDoc(),
      createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1, 0), vtx(NEW.v1, 2, 0)] }),
      'DUPLICATE_ID',
    );
    // a vertex with the run's own id (C3)
    expectRefused(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.run, 1, 0)] }), 'DUPLICATE_ID');
  });

  it('refuses an unknown sheet: UNKNOWN_SHEET', () => {
    for (const bad of [NEW.unknown, ID.run1, ID.srcA, ...INHERITED_NAMES]) {
      expectRefused(baseDoc(), createRun({ id: NEW.run, sheetId: bad, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1, 0)] }), 'UNKNOWN_SHEET');
    }
  });

  it('refuses fewer than two vertices: TOO_FEW_VERTICES', () => {
    expectRefused(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [] }), 'TOO_FEW_VERTICES');
    expectRefused(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0)] }), 'TOO_FEW_VERTICES');
  });

  it('refuses a coordinate that is not a finite number: NON_FINITE', () => {
    for (const [x, y] of [
      [NaN, 0],
      [0, NaN],
      [Infinity, 0],
      [0, -Infinity],
      ['5', 0],
      [0, null],
      [undefined, 0],
    ] as const) {
      expectRefused(
        baseDoc(),
        createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), { id: NEW.v2, x, y } as never] }),
        'NON_FINITE',
      );
    }
  });

  it('refuses consecutive vertices closer than 1e-6 px: ZERO_LENGTH_SEGMENT', () => {
    const tooClose: readonly (readonly [number, number, number, number])[] = [
      [0, 0, 0, 0], // the same point: a double click
      [100, 200, 100, 200],
      [0, 0, 9.99e-7, 0],
      [0, 0, 3e-7, 4e-7], // 5e-7
      [0, 0, -0, 0],
    ];
    for (const [ax, ay, bx, by] of tooClose) {
      expectRefused(
        baseDoc(),
        createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, ax, ay), vtx(NEW.v2, bx, by)] }),
        'ZERO_LENGTH_SEGMENT',
      );
    }
    // also further along the run
    expectRefused(
      baseDoc(),
      createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 50, 0), vtx(NEW.v3, 50, 0)] }),
      'ZERO_LENGTH_SEGMENT',
    );
  });
});

// ---------------------------------------------------------------------------
// appendVertex
// ---------------------------------------------------------------------------

describe('appendVertex', () => {
  it('appends a fresh copy of the vertex to the run', () => {
    const v = vtx(NEW.v1, 300, 1500);
    const expected = baseDoc();
    runOf(expected, ID.run1).vertices.push(vtx(NEW.v1, 300, 1500));
    const { before, state } = expectEffect(baseDoc(), appendVertex(ID.run1, v), expected);
    expect(state.runs[ID.run1]?.vertices[3]).not.toBe(v);
    expect(Object.isFrozen(v)).toBe(false);
    // the other runs are untouched (structural sharing)
    expect(state.runs[ID.run2]).toBe(before.runs[ID.run2]);
    expect(state.runs[ID.run3]).toBe(before.runs[ID.run3]);
    expect(state.sheets).toBe(before.sheets);
  });

  it('ignores extra properties, stores 0 for -0, and allows a point that coincides with an earlier, non-last vertex', () => {
    const expected = baseDoc();
    runOf(expected, ID.run1).vertices.push(vtx(NEW.v1, 0, 0)); // back to the first vertex: a closed loop
    expectEffect(baseDoc(), appendVertex(ID.run1, { id: NEW.v1, x: -0, y: -0, bulge: 1 } as never), expected);
  });

  it('accepts a point exactly 1e-6 px from the last vertex, and one far outside the sheet', () => {
    // run 2 is moved to end at (0, 50) first
    const start = baseDoc();
    runOf(start, ID.run2).vertices = [vtx(ID.v21, 0, 0), vtx(ID.v22, 0, 50)];
    const expected = clone(start);
    runOf(expected, ID.run2).vertices.push(vtx(NEW.v1, 1e-6, 50));
    // dx = 1e-6 - 0 = 1e-6 exactly; dy = 0
    expectEffect(start, appendVertex(ID.run2, vtx(NEW.v1, 1e-6, 50)), expected);
    const far = baseDoc();
    runOf(far, ID.run2).vertices.push(vtx(NEW.v1, -1e7, 2e7));
    expectEffect(baseDoc(), appendVertex(ID.run2, vtx(NEW.v1, -1e7, 2e7)), far);
  });

  it('refuses an unknown run: UNKNOWN_RUN', () => {
    for (const bad of [NEW.unknown, ID.sht1, ID.v11, ...INHERITED_NAMES]) {
      expectRefused(baseDoc(), appendVertex(bad, vtx(NEW.v1, 1, 1)), 'UNKNOWN_RUN');
    }
  });

  it('refuses a malformed vertex id: INVALID_ID', () => {
    for (const bad of MALFORMED_IDS) {
      expectRefused(baseDoc(), appendVertex(ID.run1, vtx(bad, 1, 1)), 'INVALID_ID');
    }
  });

  it('refuses a vertex that is not an object with a CoreError (never a TypeError)', () => {
    for (const bad of [null, undefined, 'v']) {
      expectRefusedIn(baseDoc(), appendVertex(ID.run1, bad as never), ['INVALID_ARGUMENT', 'INVALID_ID', 'NON_FINITE']);
    }
  });

  it('refuses a vertex id already in use anywhere: DUPLICATE_ID', () => {
    for (const [, id] of IDS_IN_USE) {
      expectRefused(baseDoc(), appendVertex(ID.run1, vtx(id, 1, 1)), 'DUPLICATE_ID');
    }
    expectRefused(baseDoc(), appendVertex(ID.run1, vtx(ID.v11, 1, 1)), 'DUPLICATE_ID'); // a vertex of this run
    expectRefused(baseDoc(), appendVertex(ID.run1, vtx(ID.run1, 1, 1)), 'DUPLICATE_ID'); // the run's own id
  });

  it('refuses a coordinate that is not a finite number: NON_FINITE', () => {
    for (const [x, y] of [
      [NaN, 1],
      [1, Infinity],
      [-Infinity, 1],
      ['1', 1],
    ] as const) {
      expectRefused(baseDoc(), appendVertex(ID.run1, { id: NEW.v1, x, y } as never), 'NON_FINITE');
    }
  });

  it('refuses a point closer than 1e-6 px to the last vertex: ZERO_LENGTH_SEGMENT', () => {
    // run 1 ends at (300, 1000)
    for (const [x, y] of [
      [300, 1000],
      [300, 1000 + 5e-7],
      [300 + 4e-7, 1000],
    ] as const) {
      expectRefused(baseDoc(), appendVertex(ID.run1, vtx(NEW.v1, x, y)), 'ZERO_LENGTH_SEGMENT');
    }
  });
});

// ---------------------------------------------------------------------------
// removeLastVertex
// ---------------------------------------------------------------------------

describe('removeLastVertex', () => {
  it('removes the last vertex of a run with more than two', () => {
    const expected = baseDoc();
    runOf(expected, ID.run1).vertices.pop();
    expectEffect(baseDoc(), removeLastVertex(ID.run1), expected);
  });

  it('deletes a run of two vertices, from the runs and the run order, keeping the order of the others', () => {
    const expected = baseDoc();
    delete expected.runs[ID.run2];
    expected.runOrder = [ID.run1, ID.run3];
    expectEffect(baseDoc(), removeLastVertex(ID.run2), expected);
  });

  it('steps back through a whole run, then refuses: UNKNOWN_RUN', () => {
    const store = createDocStore(baseDoc());
    expect(store.dispatch(removeLastVertex(ID.run1))).toBe(true);
    expect(store.getState().runs[ID.run1]?.vertices.map((v) => v.id)).toEqual([ID.v11, ID.v12]);
    expect(store.dispatch(removeLastVertex(ID.run1))).toBe(true);
    expect(Object.hasOwn(store.getState().runs, ID.run1)).toBe(false);
    expect(store.getState().runOrder).toEqual([ID.run2, ID.run3]);
    expectCoreError(() => store.dispatch(removeLastVertex(ID.run1)), 'UNKNOWN_RUN');
    expect(store.revision).toBe(2);
  });

  it('refuses an unknown run: UNKNOWN_RUN', () => {
    for (const bad of [NEW.unknown, ID.sht1, ID.v13, ...INHERITED_NAMES]) {
      expectRefused(baseDoc(), removeLastVertex(bad), 'UNKNOWN_RUN');
    }
  });
});

// ---------------------------------------------------------------------------
// deleteRuns
// ---------------------------------------------------------------------------

describe('deleteRuns', () => {
  it('removes the listed runs and keeps the relative order of the rest', () => {
    const expected = baseDoc();
    delete expected.runs[ID.run2];
    expected.runOrder = [ID.run1, ID.run3];
    const { before, state } = expectEffect(baseDoc(), deleteRuns([ID.run2]), expected);
    expect(state.sheets).toBe(before.sheets);
    expect(state.runs[ID.run1]).toBe(before.runs[ID.run1]);
  });

  it('treats the list as a set', () => {
    const expected = baseDoc();
    delete expected.runs[ID.run1];
    delete expected.runs[ID.run3];
    expected.runOrder = [ID.run2];
    expectEffect(baseDoc(), deleteRuns([ID.run3, ID.run1, ID.run3]), expected);
  });

  it('changes nothing for an empty list', () => {
    expectNoChange(baseDoc(), deleteRuns([]));
  });

  it('refuses a list that is not an array: INVALID_ARGUMENT', () => {
    for (const bad of [null, undefined, ID.run1]) {
      expectRefused(baseDoc(), deleteRuns(bad as never), 'INVALID_ARGUMENT');
    }
  });

  it('refuses an unknown id and deletes nothing at all: UNKNOWN_RUN', () => {
    for (const bad of [NEW.unknown, ID.sht1, ID.v11, ...INHERITED_NAMES]) {
      expectRefused(baseDoc(), deleteRuns([ID.run1, bad]), 'UNKNOWN_RUN');
    }
  });
});

// ---------------------------------------------------------------------------
// updateProjectInfo
// ---------------------------------------------------------------------------

describe('updateProjectInfo', () => {
  it('sets the given fields, trimmed at both ends; the others and createdAt stay', () => {
    const expected = baseDoc();
    expected.info.jobNumber = '24-117';
    expected.info.notes = '';
    expectEffect(baseDoc(), updateProjectInfo({ jobNumber: ' 24-117 ', notes: '' }), expected);
  });

  it('sets all four at once, keeping line breaks inside the notes', () => {
    const expected = baseDoc();
    expected.info = {
      name: 'Riverside Clinic',
      jobNumber: 'J-1',
      takeoffBy: 'Estimator B',
      notes: 'line one\nline two',
      createdAt: baseDoc().info.createdAt,
    };
    expectEffect(
      baseDoc(),
      updateProjectInfo({ name: '\tRiverside Clinic ', jobNumber: 'J-1', takeoffBy: ' Estimator B', notes: '\nline one\nline two\n' }),
      expected,
    );
  });

  it('lets job number, take-off by and notes be empty', () => {
    const expected = baseDoc();
    expected.info.jobNumber = '';
    expected.info.takeoffBy = '';
    expectEffect(baseDoc(), updateProjectInfo({ jobNumber: '   ', takeoffBy: '' }), expected);
  });

  it('skips a property whose value is undefined (C14)', () => {
    const expected = baseDoc();
    expected.info.notes = 'n';
    expectEffect(baseDoc(), updateProjectInfo({ name: undefined, notes: 'n' }), expected);
  });

  it('changes nothing for an empty patch, an all-undefined patch, or values equal once trimmed', () => {
    expectNoChange(baseDoc(), updateProjectInfo({}));
    expectNoChange(baseDoc(), updateProjectInfo({ name: undefined, jobNumber: undefined }));
    expectNoChange(baseDoc(), updateProjectInfo({ name: ' Sample Project ', jobNumber: 'S-100', notes: '  ' }));
  });

  it('refuses a patch that is not an object: INVALID_ARGUMENT', () => {
    for (const bad of [null, undefined, 'name', 42]) {
      expectRefused(baseDoc(), updateProjectInfo(bad as never), 'INVALID_ARGUMENT');
    }
  });

  it('refuses any other property, createdAt included, instead of dropping it: INVALID_ARGUMENT', () => {
    for (const bad of [
      { createdAt: '2027-01-01T00:00:00.000Z' },
      { jobNo: '24-117' }, // a misspelt field
      { Name: 'x' },
      { name: 'x', client: 'y' },
      { id: ID.doc },
    ]) {
      expectRefused(baseDoc(), updateProjectInfo(bad as never), 'INVALID_ARGUMENT');
    }
  });

  it('refuses a value that is not a string: INVALID_ARGUMENT', () => {
    for (const field of ['name', 'jobNumber', 'takeoffBy', 'notes'] as const) {
      for (const bad of [42, null, ['x'], { text: 'x' }]) {
        expectRefused(baseDoc(), updateProjectInfo({ [field]: bad } as never), 'INVALID_ARGUMENT');
      }
    }
  });

  it('refuses a name that is empty after trimming: EMPTY_NAME', () => {
    for (const blank of ['', ' ', '\t\n']) {
      expectRefused(baseDoc(), updateProjectInfo({ name: blank }), 'EMPTY_NAME');
      expectRefused(baseDoc(), updateProjectInfo({ name: blank, jobNumber: 'x' }), 'EMPTY_NAME');
    }
  });
});

// ---------------------------------------------------------------------------
// Ids are unique across the whole document (C3, rule V8): a mixed scenario
// ---------------------------------------------------------------------------

describe('ids are unique across kinds and across commands', () => {
  it('an id freed by a deletion may be used again; an id still in use may not', () => {
    const store = createDocStore(baseDoc());
    // run 2 and its vertices are deleted; their ids are free again
    expect(store.dispatch(deleteRuns([ID.run2]))).toBe(true);
    expect(
      store.dispatch(createRun({ id: ID.run2, sheetId: ID.sht1, vertices: [vtx(ID.v21, 1, 1), vtx(ID.v22, 2, 2)] })),
    ).toBe(true);
    // a deleted sheet's runs are gone too, but the sources stay, so a source id stays taken
    expect(store.dispatch(deleteSheets([ID.sht3]))).toBe(true);
    expectCoreError(() => store.dispatch(importSheets({ sources: [source(ID.srcB)], sheets: [] })), 'DUPLICATE_ID');
    expect(
      store.dispatch(importSheets({ sources: [], sheets: [sheetInput(ID.sht3, ID.srcB, 0, { raster: imageRaster() })] })),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Run numbers (C85): Sheet.nextRunNumber and Run.number
// ---------------------------------------------------------------------------

describe('run numbers (C85)', () => {
  let nextVertex = 0;
  /** A createRun of one segment with fresh vertex ids. */
  const draw = (id: string, sheetId: string): Command => {
    nextVertex += 2;
    return createRun({ id, sheetId, vertices: [vtx(mkId('VtxR', nextVertex), 0, 0), vtx(mkId('VtxR', nextVertex + 1), 10, 0)] });
  };
  const numberOf = (store: DocStore, runId: string): number | undefined => store.getState().runs[runId]?.number;
  const counterOf = (store: DocStore, sheetId: string): number | undefined => store.getState().sheets[sheetId]?.nextRunNumber;
  const R = (n: number): string => mkId('RunR', n);

  /** A store whose sheet 3 has just been calibrated: a sheet with no runs yet and its counter at 1. */
  function storeWithFreshSheet(): DocStore {
    const store = createDocStore(baseDoc());
    expect(store.dispatch(setCalibration(ID.sht3, calibration500()))).toBe(true);
    expect(counterOf(store, ID.sht3)).toBe(1);
    return store;
  }

  it('createRun three times on a sheet gives 1, 2, 3, and the counter ends at 4', () => {
    const store = storeWithFreshSheet();
    for (const n of [1, 2, 3]) {
      expect(store.dispatch(draw(R(n), ID.sht3))).toBe(true);
      expect(numberOf(store, R(n))).toBe(n);
      expect(counterOf(store, ID.sht3)).toBe(n + 1);
    }
    expect([R(1), R(2), R(3)].map((id) => numberOf(store, id))).toEqual([1, 2, 3]);
    // the other sheets were not touched
    expect(counterOf(store, ID.sht1)).toBe(6);
    expect(counterOf(store, ID.sht2)).toBe(2);
  });

  it('takes the number from the counter: neither the count of runs plus one nor the highest number plus one', () => {
    // sheet 1 of the fixture: two runs, numbered 1 and 4, counter at 6
    const store = createDocStore(baseDoc());
    expect(store.dispatch(draw(R(1), ID.sht1))).toBe(true);
    expect(numberOf(store, R(1))).toBe(6);
    expect(counterOf(store, ID.sht1)).toBe(7);
    // the runs that were there keep their numbers
    expect(numberOf(store, ID.run1)).toBe(1);
    expect(numberOf(store, ID.run2)).toBe(4);
  });

  it('deleting run 2 leaves run 3 numbered 3, and the next run gets 4', () => {
    const store = storeWithFreshSheet();
    for (const n of [1, 2, 3]) store.dispatch(draw(R(n), ID.sht3));
    expect(store.dispatch(deleteRuns([R(2)]))).toBe(true);
    expect(numberOf(store, R(1))).toBe(1);
    expect(numberOf(store, R(3))).toBe(3);
    expect(counterOf(store, ID.sht3)).toBe(4); // not lowered
    expect(store.dispatch(draw(R(4), ID.sht3))).toBe(true);
    expect(numberOf(store, R(4))).toBe(4);
    expect(counterOf(store, ID.sht3)).toBe(5);
  });

  it('deleting the last run, or all runs, never lowers the counter', () => {
    const store = storeWithFreshSheet();
    for (const n of [1, 2, 3]) store.dispatch(draw(R(n), ID.sht3));
    store.dispatch(deleteRuns([R(3)]));
    expect(counterOf(store, ID.sht3)).toBe(4);
    store.dispatch(deleteRuns([R(1), R(2)]));
    expect(counterOf(store, ID.sht3)).toBe(4);
    // an id freed by the deletion may be used again (C3), but it gets a new number
    store.dispatch(draw(R(3), ID.sht3));
    expect(numberOf(store, R(3))).toBe(4);
  });

  it('a removeLastVertex that deletes a one-segment run does not lower the counter', () => {
    const store = storeWithFreshSheet();
    store.dispatch(draw(R(1), ID.sht3));
    store.dispatch(draw(R(2), ID.sht3));
    expect(store.dispatch(removeLastVertex(R(2)))).toBe(true); // two vertices: the run is deleted
    expect(Object.hasOwn(store.getState().runs, R(2))).toBe(false);
    expect(counterOf(store, ID.sht3)).toBe(3);
    store.dispatch(draw(R(3), ID.sht3));
    expect(numberOf(store, R(3))).toBe(3); // number 2 is not used again
    // on the fixture's sheet 1 as well: run 2 (number 4) has one segment
    const fixture = createDocStore(baseDoc());
    fixture.dispatch(removeLastVertex(ID.run2));
    expect(counterOf(fixture, ID.sht1)).toBe(6);
  });

  it('undoing a createRun restores both the run set and the counter, and redo gives the same number again', () => {
    const store = storeWithFreshSheet();
    store.dispatch(draw(R(1), ID.sht3));
    const before = store.getState();
    store.dispatch(draw(R(2), ID.sht3));
    const after = store.getState();
    expect(store.undo()).toBe(true);
    expect(Object.hasOwn(store.getState().runs, R(2))).toBe(false);
    expect(counterOf(store, ID.sht3)).toBe(2);
    expectSameData(store.getState(), before);
    expect(store.redo()).toBe(true);
    expect(numberOf(store, R(2))).toBe(2);
    expect(counterOf(store, ID.sht3)).toBe(3);
    expectSameData(store.getState(), after);
    // undone and drawn afresh instead of redone: the number is 2 again, because undo took the counter back
    store.undo();
    store.dispatch(draw(R(5), ID.sht3));
    expect(numberOf(store, R(5))).toBe(2);
  });

  it('undoing a deletion brings the run back with its number; the counter was never touched', () => {
    const store = storeWithFreshSheet();
    for (const n of [1, 2, 3]) store.dispatch(draw(R(n), ID.sht3));
    store.dispatch(deleteRuns([R(2)]));
    store.undo();
    expect(numberOf(store, R(2))).toBe(2);
    expect(counterOf(store, ID.sht3)).toBe(4);
  });

  it('two sheets each start at 1 and count separately', () => {
    const start = emptyDoc();
    const store = createDocStore(start);
    const s1 = mkId('ShtR', 1);
    const s2 = mkId('ShtR', 2);
    store.dispatch(
      importSheets({ sources: [source(NEW.src)], sheets: [sheetInput(s1, NEW.src, 0), sheetInput(s2, NEW.src, 1)] }),
    );
    expect(counterOf(store, s1)).toBe(1);
    expect(counterOf(store, s2)).toBe(1);
    store.dispatch(setCalibration(s1, calibration500()));
    store.dispatch(setCalibration(s2, calibration500()));
    store.dispatch(draw(R(1), s1));
    store.dispatch(draw(R(2), s2));
    store.dispatch(draw(R(3), s1));
    store.dispatch(draw(R(4), s2));
    store.dispatch(draw(R(5), s2));
    expect([1, 2, 3, 4, 5].map((n) => numberOf(store, R(n)))).toEqual([1, 1, 2, 2, 3]);
    expect(counterOf(store, s1)).toBe(3);
    expect(counterOf(store, s2)).toBe(4);
  });

  it('no other command changes a number or a counter', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(appendVertex(ID.run2, vtx(NEW.v1, 50, 50)));
    store.dispatch(removeLastVertex(ID.run1)); // three vertices: only the last one goes
    store.dispatch(setCalibration(ID.sht1, { ...calibration500(), distanceFt: 50 }));
    store.dispatch(rotateSheet(ID.sht1, 1));
    store.dispatch(renameSheet(ID.sht1, 'renamed'));
    store.dispatch(reorderSheets([ID.sht3, ID.sht2, ID.sht1]));
    store.dispatch(updateProjectInfo({ notes: 'n' }));
    store.dispatch(importSheets({ sources: [], sheets: [sheetInput(NEW.sht, ID.srcA, 2)] }));
    expect(numberOf(store, ID.run1)).toBe(1);
    expect(numberOf(store, ID.run2)).toBe(4);
    expect(numberOf(store, ID.run3)).toBe(1);
    expect(counterOf(store, ID.sht1)).toBe(6);
    expect(counterOf(store, ID.sht2)).toBe(2);
    expect(counterOf(store, ID.sht3)).toBe(1);
    expect(counterOf(store, NEW.sht)).toBe(1);
  });

  it('a refused createRun leaves the counter where it was', () => {
    const start = baseDoc();
    // one rule broken per case, each on sheet 1 (counter 6)
    const refused: readonly (readonly [Command, CoreErrorCode])[] = [
      [createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0)] }), 'TOO_FEW_VERTICES'],
      [createRun({ id: ID.run1, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1, 0)] }), 'DUPLICATE_ID'],
      [createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 0, 0)] }), 'ZERO_LENGTH_SEGMENT'],
      [createRun({ id: NEW.run, sheetId: ID.sht1, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, NaN, 0)] }), 'NON_FINITE'],
    ];
    for (const [command, code] of refused) expectRefused(start, command, code); // expectRefused compares the whole document
  });

  it('a sheet deleted and imported again under the same id is a new sheet: it starts at 1', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(deleteSheets([ID.sht1]));
    store.dispatch(importSheets({ sources: [], sheets: [sheetInput(ID.sht1, ID.srcA, 0)] }));
    expect(counterOf(store, ID.sht1)).toBe(1);
  });

  it('counts up to the largest safe integer and refuses to go past it: INVALID_ARGUMENT, nothing changes', () => {
    // [assumed 2026-12-18] in C85: the case is not in the decision; the clause as written says INVALID_ARGUMENT.
    const nearly = baseDoc();
    sheetOf(nearly, ID.sht2).nextRunNumber = Number.MAX_SAFE_INTEGER - 1;
    const expected = clone(nearly);
    addExpectedRun(expected, NEW.run, ID.sht2, Number.MAX_SAFE_INTEGER - 1, [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1, 0)]);
    expect(sheetOf(expected, ID.sht2).nextRunNumber).toBe(Number.MAX_SAFE_INTEGER);
    expectEffect(nearly, createRun({ id: NEW.run, sheetId: ID.sht2, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1, 0)] }), expected);

    const full = baseDoc();
    sheetOf(full, ID.sht2).nextRunNumber = Number.MAX_SAFE_INTEGER;
    expectRefused(full, createRun({ id: NEW.run, sheetId: ID.sht2, vertices: [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 1, 0)] }), 'INVALID_ARGUMENT');
  });

  it('over any sequence of drawing and deleting, a number is never used twice on a sheet (property)', () => {
    // An action is: draw on sheet 1 or 2, delete the k-th run still there, or step a run back to nothing.
    const action = fc.oneof(
      { weight: 5, arbitrary: fc.record({ kind: fc.constant('draw' as const), sheet: fc.constantFrom(ID.sht1, ID.sht2) }) },
      { weight: 2, arbitrary: fc.record({ kind: fc.constant('delete' as const), pick: fc.nat(50) }) },
      { weight: 1, arbitrary: fc.record({ kind: fc.constant('stepBack' as const), pick: fc.nat(50) }) },
    );
    fc.assert(
      fc.property(fc.array(action, { maxLength: 40 }), (actions) => {
        const store = createDocStore(baseDoc());
        // every number each sheet has ever given out, in order; the fixture's history first
        const given: Record<string, number[]> = { [ID.sht1]: [1, 2, 3, 4, 5], [ID.sht2]: [1] };
        let made = 0;
        for (const a of actions) {
          const order = store.getState().runOrder;
          if (a.kind === 'draw') {
            made += 1;
            const id = mkId('RunP', made);
            store.dispatch(
              createRun({ id, sheetId: a.sheet, vertices: [vtx(mkId('VtxP', made * 2), 0, 0), vtx(mkId('VtxP', made * 2 + 1), 5, 5)] }),
            );
            const number = store.getState().runs[id]?.number;
            const before = given[a.sheet] ?? [];
            // the next number is one more than the last one this sheet gave out, whatever was deleted since
            expect(number).toBe((before[before.length - 1] ?? 0) + 1);
            before.push(number ?? NaN);
          } else if (order.length > 0) {
            const id = order[a.pick % order.length] ?? '';
            if (a.kind === 'delete') {
              store.dispatch(deleteRuns([id]));
            } else {
              while (Object.hasOwn(store.getState().runs, id)) store.dispatch(removeLastVertex(id));
            }
          }
          const doc = store.getState();
          for (const sheetId of [ID.sht1, ID.sht2]) {
            const history = given[sheetId] ?? [];
            expect(doc.sheets[sheetId]?.nextRunNumber).toBe(history.length + 1);
            const numbers = doc.runOrder.filter((id) => doc.runs[id]?.sheetId === sheetId).map((id) => doc.runs[id]?.number);
            expect(new Set(numbers).size).toBe(numbers.length);
            for (const n of numbers) expect(history).toContain(n);
          }
        }
        // undo everything: the fixture again, counters included
        while (store.undo()) {
          /* keep going */
        }
        expectSameData(store.getState(), baseDoc());
      }),
      { seed: 20261218, numRuns: 150 },
    );
  });
});

// ---------------------------------------------------------------------------
// A hole in an array is not a value
// ---------------------------------------------------------------------------

describe('arguments with a hole in an array', () => {
  // An array can have the right length and still lack an entry (`delete list[1]`, `new Array(4)`), and array
  // methods such as `every` skip the hole. A command that let one through would store an `undefined` where a
  // number or a vertex belongs, and the file written from it would hold a `null` that cannot be read back
  // (C47: what a command produces can always be reopened). C104 names the code: a hole is an entry whose
  // value is undefined, and is refused with the code the command has for an entry of the wrong type there.
  // Nothing changes.
  function withHole<T>(items: readonly T[], index: number): T[] {
    const copy = [...items];
    delete copy[index];
    return copy;
  }

  it('importSheets refuses a PDF page view with a hole, and a list of sources or sheets with one', () => {
    for (const index of [0, 1, 2, 3]) {
      const input = sheetInput(NEW.sht, NEW.src, 0);
      const raster = pdfRaster(10800, 7200);
      const view = withHole([0, 0, 2592, 1728], index);
      expect(view).toHaveLength(4);
      (raster as { pdfPage: unknown }).pdfPage = { view, rotate: 0, userUnit: 1 };
      input.raster = raster;
      expectRefusedIn(baseDoc(), importSheets({ sources: [source(NEW.src)], sheets: [input] }), ['INVALID_ARGUMENT']);
    }
    const allHoles = sheetInput(NEW.sht, NEW.src, 0);
    (allHoles.raster as { pdfPage: unknown }).pdfPage = { view: new Array(4), rotate: 0, userUnit: 1 };
    expectRefusedIn(baseDoc(), importSheets({ sources: [source(NEW.src)], sheets: [allHoles] }), ['INVALID_ARGUMENT']);

    const sources = withHole([source(NEW.src), source(NEW.src2)], 0);
    expectRefusedIn(baseDoc(), importSheets({ sources, sheets: [] }), ['INVALID_ARGUMENT']);
    const sheets = withHole([sheetInput(NEW.sht, NEW.src, 0), sheetInput(NEW.sht2, NEW.src, 1)], 1);
    expectRefusedIn(baseDoc(), importSheets({ sources: [source(NEW.src)], sheets }), ['INVALID_ARGUMENT']);
  });

  it('createRun refuses a list of vertices with a hole, wherever the hole is', () => {
    const vertices = [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 10, 0), vtx(NEW.v3, 10, 10)];
    for (const index of [0, 1, 2]) {
      const holed = withHole(vertices, index);
      expect(holed).toHaveLength(3);
      expectRefusedIn(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices: holed }), ['INVALID_ARGUMENT']);
    }
    // two vertices and a hole at the end: three long, but only two are there
    const padded = [vtx(NEW.v1, 0, 0), vtx(NEW.v2, 10, 0)];
    padded.length = 3;
    expectRefusedIn(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices: padded }), ['INVALID_ARGUMENT']);
    // an array of two holes is not two vertices
    expectRefusedIn(baseDoc(), createRun({ id: NEW.run, sheetId: ID.sht1, vertices: new Array(2) }), ['INVALID_ARGUMENT']);
  });

  it('the list commands refuse a hole as they refuse any entry that is not an id of theirs', () => {
    expectRefusedIn(baseDoc(), reorderSheets(withHole([ID.sht3, ID.sht1, ID.sht2], 1)), ['NOT_A_PERMUTATION']);
    expectRefusedIn(baseDoc(), reorderSheets(withHole([ID.sht3, ID.sht1, ID.sht2, ID.sht2], 3)), ['NOT_A_PERMUTATION']);
    expectRefusedIn(baseDoc(), deleteRuns(withHole([ID.run1, ID.run2], 0)), ['UNKNOWN_RUN']);
    expectRefusedIn(baseDoc(), deleteSheets(withHole([ID.sht1, ID.sht3], 1)), ['UNKNOWN_SHEET']);
  });
});
