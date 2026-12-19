/**
 * Tests for projectFile.ts: the new document, the writer, the reader with its
 * refusal codes and migration, and the one check of a document
 * (`validateProjectDoc`, contract clauses C72 to C79 and C80 to C87).
 *
 * Every invalid-file case below is put through all three doors — the reader,
 * the writer and `validateProjectDoc` — and must be refused at the same path
 * by each (C47, C73, C87).
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CoreError } from './errors';
import { isValidId } from './ids';
import type { Calibration, Run, Sheet, Source } from './model';
import {
  CURRENT_SCHEMA_VERSION,
  PROJECT_FILE_FORMAT,
  migrations,
  newProjectDoc,
  parseProjectFile,
  serializeProjectFile,
  validateProjectDoc,
} from './projectFile';
import type { Migration, ParseProjectFileResult, ProjectFile } from './projectFile';

// ---------------------------------------------------------------------------
// Fixture: one valid project file that uses every kind of thing a file holds
// ---------------------------------------------------------------------------

const DOC = 'Doc000000001';
const SRC_PDF = 'SrcPdf000001';
const SRC_PNG = 'SrcPng000001';
const SRC_JPG = 'SrcJpg000001';
const SRC_TIF = 'SrcTif000001';
const SHEET_A = 'SheetA000001'; // page 2 of the PDF, calibrated, two runs, one run deleted earlier
const SHEET_B = 'SheetB000001'; // the PNG, orientation tag 6, calibrated, one run
const SHEET_C = 'SheetC000001'; // the TIFF, no scale, no runs
const SHEET_D = 'SheetD000001'; // the JPG without a resolution, no scale
const RUN_1 = 'Run100000001';
const RUN_2 = 'Run200000001';
const RUN_3 = 'Run300000001';
const V = (n: number): string => `Vtx${String(n).padStart(9, '0')}`;
const UNUSED = 'Unused000001';
const GONE = 'Gone00000001';

const SHA_A = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
const SHA_B = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SHA_C = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const SHA_D = 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';

const T0 = '2026-12-17T20:55:45.000Z';
const T1 = '2026-12-18T09:00:00.000Z';
const T2 = '2026-12-18T09:30:15.250Z';
const T3 = '2026-12-18T10:00:00.000Z';

function source(id: string, kind: Source['kind'], ext: string, pageCount: number, sha256: string): Source {
  return { id, kind, file: `${id}.${ext}`, originalName: `Original ${ext}.${ext}`, byteLength: 123456, sha256, pageCount, importedAt: T1 };
}

function calibration(overrides: Partial<Calibration> = {}): Calibration {
  return {
    a: { x: 100, y: 200 },
    b: { x: 1100, y: 200 },
    aZoom: 2,
    bZoom: 0.125,
    distanceFt: 80,
    enteredText: "80'",
    calibratedAt: T2,
    ...overrides,
  };
}

/** A new valid project file on every call: plain, unfrozen, nothing shared between calls. */
function validFile(): ProjectFile {
  const sheetA: Sheet = {
    id: SHEET_A,
    name: 'M-101 Level 1',
    source: { sourceId: SRC_PDF, pageIndex: 2 },
    raster: {
      widthPx: 14400,
      heightPx: 10800,
      pxPerInch: 300,
      pxPerPoint: 300 / 72,
      orientationTag: null,
      orientationApplied: false,
      pdfPage: { view: [0, 0, 1728, 1296], rotate: 90, userUnit: 2 },
    },
    rotation: 90,
    calibration: calibration(),
    nextRunNumber: 4,
  };
  const sheetB: Sheet = {
    id: SHEET_B,
    name: 'Scan 7',
    source: { sourceId: SRC_PNG, pageIndex: 0 },
    raster: {
      widthPx: 5000,
      heightPx: 4000,
      pxPerInch: 200,
      pxPerPoint: null,
      orientationTag: 6,
      orientationApplied: false,
      pdfPage: null,
    },
    rotation: 0,
    calibration: calibration({ a: { x: -1, y: 0 }, b: { x: 5001, y: 4001 }, aZoom: 16, bZoom: 16, distanceFt: 0.1 + 0.2, enteredText: '0.3' }),
    nextRunNumber: 2,
  };
  const sheetC: Sheet = {
    id: SHEET_C,
    name: 'Riser diagram',
    source: { sourceId: SRC_TIF, pageIndex: 1 },
    raster: { widthPx: 1, heightPx: 1, pxPerInch: 96, pxPerPoint: null, orientationTag: null, orientationApplied: false, pdfPage: null },
    rotation: 270,
    calibration: null,
    nextRunNumber: 1,
  };
  const sheetD: Sheet = {
    id: SHEET_D,
    name: 'Photo',
    source: { sourceId: SRC_JPG, pageIndex: 0 },
    raster: { widthPx: 800, heightPx: 600, pxPerInch: null, pxPerPoint: null, orientationTag: 0, orientationApplied: false, pdfPage: null },
    rotation: 180,
    calibration: null,
    nextRunNumber: 1,
  };
  const run1: Run = {
    id: RUN_1,
    sheetId: SHEET_A,
    number: 1,
    vertices: [
      { id: V(1), x: 10, y: 10 },
      { id: V(2), x: 310, y: 410 },
      { id: V(3), x: 10, y: 10 }, // back to the start: vertices that are not consecutive may coincide
    ],
    props: null,
  };
  const run2: Run = {
    id: RUN_2,
    sheetId: SHEET_A,
    number: 3, // number 2 was deleted; the counter is not lowered
    vertices: [
      { id: V(4), x: -250.5, y: 99999.125 }, // a run may be drawn past the sheet edge
      { id: V(5), x: 0.1 + 0.2, y: 1e-7 },
    ],
    props: null,
  };
  const run3: Run = {
    id: RUN_3,
    sheetId: SHEET_B,
    number: 1, // the same number as a run of another sheet
    vertices: [
      { id: V(6), x: 0, y: 0 },
      { id: V(7), x: 1e-6, y: 0 }, // exactly the minimum segment length
    ],
    props: null,
  };
  return {
    format: 'pipe-takeoff-project',
    schemaVersion: 1,
    appVersion: '0.1.0',
    savedAt: T3,
    doc: {
      id: DOC,
      info: { name: 'Riverside Clinic', jobNumber: '24-117', takeoffBy: '', notes: 'Line 1\nLine 2 \u2014 caf\u00E9 \u{1F6B0}', createdAt: T0 },
      sources: {
        [SRC_PDF]: source(SRC_PDF, 'pdf', 'pdf', 3, SHA_A),
        [SRC_PNG]: source(SRC_PNG, 'image', 'png', 1, SHA_B),
        [SRC_TIF]: source(SRC_TIF, 'tiff', 'tif', 2, SHA_C),
        [SRC_JPG]: source(SRC_JPG, 'image', 'jpg', 1, SHA_D),
      },
      sheets: { [SHEET_A]: sheetA, [SHEET_B]: sheetB, [SHEET_C]: sheetC, [SHEET_D]: sheetD },
      sheetOrder: [SHEET_B, SHEET_D, SHEET_A, SHEET_C],
      runs: { [RUN_1]: run1, [RUN_2]: run2, [RUN_3]: run3 },
      runOrder: [RUN_2, RUN_3, RUN_1],
    },
    view: {
      currentSheetId: SHEET_A,
      sheets: {
        [SHEET_B]: { zoom: 0.25, cx: 2500, cy: 2000 },
        [SHEET_A]: { zoom: 16, cx: -10.5, cy: 1e6 },
        [GONE]: { zoom: 1, cx: 0, cy: 0 }, // a deleted sheet's view is kept (C78)
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The code of the CoreError `run` throws, or a marker when it throws something else or nothing. */
function thrownCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof CoreError ? error.code : `not a CoreError: ${String(error)}`;
  }
  return 'did not throw';
}

/** The CoreError `run` throws. Fails the test when it throws anything else, or nothing. */
function thrownCoreError(run: () => unknown): CoreError {
  try {
    run();
  } catch (error) {
    if (error instanceof CoreError) return error;
    throw new Error(`expected a CoreError, got ${String(error)}`);
  }
  throw new Error('expected a CoreError, nothing was thrown');
}

type Loose = Record<string, unknown>;

/** The value at a dotted path (the form of C77) inside `root`. Fails the test when the path does not exist. */
function parentOf(root: unknown, path: string): { parent: Loose; key: string } {
  const keys = path.split('.');
  const key = keys.pop();
  if (key === undefined) throw new Error('empty path');
  let current: unknown = root;
  for (const step of keys) {
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, step)) {
      throw new Error(`test setup: no ${step} on the way to ${path}`);
    }
    current = (current as Loose)[step];
  }
  if (typeof current !== 'object' || current === null) throw new Error(`test setup: nothing to hold ${path}`);
  return { parent: current as Loose, key };
}

/** A valid file with the value at `path` replaced by (or, when absent, set to) `value`. */
function withValue(path: string, value: unknown): ProjectFile {
  const file = validFile();
  const { parent, key } = parentOf(file, path);
  parent[key] = value;
  return file;
}

/** A valid file without the property at `path`. */
function without(path: string): ProjectFile {
  const file = validFile();
  const { parent, key } = parentOf(file, path);
  if (!Object.hasOwn(parent, key)) throw new Error(`test setup: ${path} does not exist`);
  delete parent[key];
  return file;
}

/** A valid file changed by `change`. */
function changed(change: (file: ProjectFile & Loose) => void): ProjectFile {
  const file = validFile();
  change(file as ProjectFile & Loose);
  return file;
}

/** An object as loose data, for a test that damages it. */
function loose(value: unknown): Loose {
  return value as Loose;
}

function expectRefused(result: ParseProjectFileResult, code: string): string {
  if (result.ok) throw new Error(`expected ${code}, but the text was accepted`);
  expect(result.code).toBe(code);
  expect(typeof result.message).toBe('string');
  expect(result.message.length).toBeGreaterThan(0);
  expect(Object.keys(result).sort()).toEqual(['code', 'message', 'ok']);
  return result.message;
}

/**
 * The file is refused at `path` by all three doors:
 *
 * - `parseProjectFile` of its JSON text: `INVALID`, message `<path>: <problem>`;
 * - `serializeProjectFile`: throws `INVALID_PROJECT_FILE`, same form;
 * - `validateProjectDoc` of its document: the same path and problem when the
 *   path lies in the document, and `{ ok: true }` when the problem is in
 *   another part of the file.
 *
 * (JSON has no `NaN`, `Infinity` or `undefined`: the text holds `null` or
 * leaves the property out. The path is the same; the reader's wording is not
 * compared with the writer's. Where `null` is a valid value of the property,
 * the text is a valid file, so such a value cannot arrive through the reader
 * at all: those cases pass `'not through the reader'` and use the two doors
 * that take objects.)
 */
function expectInvalidAt(file: unknown, path: string, doors: 'all' | 'not through the reader' = 'all'): void {
  const prefix = `${path}: `;

  let message: string | null = null;
  if (doors === 'all') {
    const parsed = parseProjectFile(JSON.stringify(file));
    message = expectRefused(parsed, 'INVALID');
    expect(message.startsWith(prefix), `reader: "${message}" should start with "${prefix}"`).toBe(true);
    expect(message.length).toBeGreaterThan(prefix.length);
  }

  const error = thrownCoreError(() => serializeProjectFile(file as ProjectFile));
  expect(error.code).toBe('INVALID_PROJECT_FILE');
  expect(error.message.startsWith(prefix), `writer: "${error.message}" should start with "${prefix}"`).toBe(true);

  const doc = (file as { doc?: unknown }).doc;
  const verdict = validateProjectDoc(doc);
  if (path === 'doc' || path.startsWith('doc.')) {
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.path).toBe(path);
    expect(verdict.problem.length).toBeGreaterThan(0);
    // `doc` itself is a property of the file: whether it is there at all is the file's matter
    if (path === 'doc') return;
    // the three doors run the same check: the writer's message is the verdict, joined
    expect(error.message).toBe(`${verdict.path}: ${verdict.problem}`);
    // and the reader agrees with validateProjectDoc on the document the text really holds
    if (message === null) return;
    const fromText = validateProjectDoc((JSON.parse(JSON.stringify(file)) as { doc?: unknown }).doc);
    expect(fromText.ok).toBe(false);
    if (!fromText.ok) expect(message).toBe(`${fromText.path}: ${fromText.problem}`);
  } else {
    expect(verdict).toEqual({ ok: true });
  }
}

/** The file is accepted by all three doors and survives the round trip. */
function expectValid(file: ProjectFile): void {
  expect(validateProjectDoc(file.doc)).toEqual({ ok: true });
  const text = serializeProjectFile(file);
  const parsed = parseProjectFile(text);
  if (!parsed.ok) throw new Error(`expected a valid file, got ${parsed.code}: ${parsed.message}`);
  expect(parsed.file).toEqual(file);
  expect(serializeProjectFile(parsed.file)).toBe(text);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** The property names of every object in `value`, by path: what "order" means for a written file. */
function keyOrders(value: unknown, path = '', out: Record<string, string[]> = {}): Record<string, string[]> {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => keyOrders(entry, `${path}[${index}]`, out));
  } else if (typeof value === 'object' && value !== null) {
    out[path] = Object.keys(value);
    for (const [key, child] of Object.entries(value)) keyOrders(child, path === '' ? key : `${path}.${key}`, out);
  }
  return out;
}

/** A deep copy with the properties of every object in reverse order, and nothing else changed. */
function reversedKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry: unknown) => reversedKeys(entry)) as T;
  if (typeof value === 'object' && value !== null) {
    const copy: Loose = {};
    for (const key of Object.keys(value).reverse()) copy[key] = reversedKeys((value as Loose)[key]);
    return copy as T;
  }
  return value;
}

// ---------------------------------------------------------------------------

describe('the fixture', () => {
  it('uses well-formed ids only', () => {
    const ids = [DOC, SRC_PDF, SRC_PNG, SRC_JPG, SRC_TIF, SHEET_A, SHEET_B, SHEET_C, SHEET_D, RUN_1, RUN_2, RUN_3, UNUSED, GONE];
    for (let n = 1; n <= 9; n++) ids.push(V(n));
    for (const id of ids) expect(isValidId(id), id).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('is a valid file', () => {
    expectValid(validFile());
  });
});

describe('constants', () => {
  it('has the format marker, schema version 1 and no built-in migration', () => {
    expect(PROJECT_FILE_FORMAT).toBe('pipe-takeoff-project');
    expect(CURRENT_SCHEMA_VERSION).toBe(1);
    expect(migrations).toEqual([]);
  });
});

describe('newProjectDoc (C72)', () => {
  const makeId = (): string => DOC;

  it('makes the documented document', () => {
    expect(newProjectDoc({ name: ' Riverside Clinic ', jobNumber: '24-117' }, makeId, T0)).toStrictEqual({
      id: DOC,
      info: { name: 'Riverside Clinic', jobNumber: '24-117', takeoffBy: '', notes: '', createdAt: T0 },
      sources: {},
      sheets: {},
      sheetOrder: [],
      runs: {},
      runOrder: [],
    });
  });

  it('trims every text, and an absent or undefined one is empty', () => {
    const doc = newProjectDoc({ name: '\tA\n', jobNumber: ' 7 ', takeoffBy: '  ', notes: ' two  words ' }, makeId, T0);
    expect(doc.info).toStrictEqual({ name: 'A', jobNumber: '7', takeoffBy: '', notes: 'two  words', createdAt: T0 });
    const bare = newProjectDoc({ name: 'A', jobNumber: undefined, takeoffBy: undefined, notes: undefined }, makeId, T0);
    expect(bare.info).toStrictEqual({ name: 'A', jobNumber: '', takeoffBy: '', notes: '', createdAt: T0 });
  });

  it('gives a valid document that is new, plain and not frozen', () => {
    const info = Object.freeze({ name: 'A' });
    const doc = newProjectDoc(info, makeId, T0);
    expect(validateProjectDoc(doc)).toEqual({ ok: true });
    expect(Object.isFrozen(doc)).toBe(false);
    expect(Object.isFrozen(doc.info)).toBe(false);
    expect(Object.isFrozen(doc.sheetOrder)).toBe(false);
    expect(newProjectDoc(info, makeId, T0)).not.toBe(doc);
    expect(Object.getPrototypeOf(doc)).toBe(Object.prototype);
    expectValid({ format: 'pipe-takeoff-project', schemaVersion: 1, appVersion: '0.1.0', savedAt: T3, doc, view: { currentSheetId: null, sheets: {} } });
  });

  it('ignores properties of info it does not know', () => {
    const doc = newProjectDoc({ name: 'A', createdAt: 'yesterday', id: 'x' } as { name: string }, makeId, T0);
    expect(doc.info.createdAt).toBe(T0);
    expect(doc.id).toBe(DOC);
  });

  it('calls makeId exactly once', () => {
    let calls = 0;
    newProjectDoc({ name: 'A' }, () => {
      calls += 1;
      return DOC;
    }, T0);
    expect(calls).toBe(1);
  });

  it.each([
    ['info is null', null, T0, 'INVALID_ARGUMENT'],
    ['info is a string', 'A', T0, 'INVALID_ARGUMENT'],
    ['info is an array', ['A'], T0, 'INVALID_ARGUMENT'],
    ['name is missing', {}, T0, 'INVALID_ARGUMENT'],
    ['name is a number', { name: 7 }, T0, 'INVALID_ARGUMENT'],
    ['jobNumber is a number', { name: 'A', jobNumber: 24117 }, T0, 'INVALID_ARGUMENT'],
    ['takeoffBy is null', { name: 'A', takeoffBy: null }, T0, 'INVALID_ARGUMENT'],
    ['notes is an array', { name: 'A', notes: [] }, T0, 'INVALID_ARGUMENT'],
    ['name is empty', { name: '' }, T0, 'EMPTY_NAME'],
    ['name is white space', { name: ' \t\n' }, T0, 'EMPTY_NAME'],
    ['nowIso is not canonical', { name: 'A' }, '2026-12-17T20:55:45Z', 'INVALID_TIMESTAMP'],
    ['nowIso is no real date', { name: 'A' }, '2026-02-30T00:00:00.000Z', 'INVALID_TIMESTAMP'],
    ['nowIso is a word', { name: 'A' }, 'yesterday', 'INVALID_TIMESTAMP'],
    ['nowIso is a number', { name: 'A' }, 0, 'INVALID_TIMESTAMP'],
    ['nowIso is a function', { name: 'A' }, () => T0, 'INVALID_TIMESTAMP'],
  ])('throws when %s', (_what, info, nowIso, code) => {
    let calls = 0;
    const counting = (): string => {
      calls += 1;
      return DOC;
    };
    expect(thrownCode(() => newProjectDoc(info as { name: string }, counting, nowIso as string))).toBe(code);
    // the id generator is not used up by a call that fails
    expect(calls).toBe(0);
  });

  it('throws INVALID_ARGUMENT when makeId is not a function', () => {
    for (const makeIdValue of [undefined, null, DOC, {}]) {
      expect(thrownCode(() => newProjectDoc({ name: 'A' }, makeIdValue as unknown as () => string, T0))).toBe('INVALID_ARGUMENT');
    }
  });

  it.each(['', 'short', 'Doc00000000!', 'Doc0000000012', 42, null, undefined])(
    'throws INVALID_ID when makeId returns %j',
    (bad) => {
      expect(thrownCode(() => newProjectDoc({ name: 'A' }, () => bad as string, T0))).toBe('INVALID_ID');
    },
  );
});

describe('serializeProjectFile', () => {
  it('writes the documented text for a new project, byte for byte', () => {
    const doc = newProjectDoc({ name: 'Riverside Clinic' }, () => 'Ab3xK9mQ2pLw', '2026-12-17T20:55:45.000Z');
    const text = serializeProjectFile({
      format: 'pipe-takeoff-project',
      schemaVersion: 1,
      appVersion: '0.1.0',
      savedAt: '2026-12-17T21:00:00.000Z',
      doc,
      view: { currentSheetId: null, sheets: {} },
    });
    expect(text).toBe(
      [
        '{',
        '  "format": "pipe-takeoff-project",',
        '  "schemaVersion": 1,',
        '  "appVersion": "0.1.0",',
        '  "savedAt": "2026-12-17T21:00:00.000Z",',
        '  "doc": {',
        '    "id": "Ab3xK9mQ2pLw",',
        '    "info": {',
        '      "name": "Riverside Clinic",',
        '      "jobNumber": "",',
        '      "takeoffBy": "",',
        '      "notes": "",',
        '      "createdAt": "2026-12-17T20:55:45.000Z"',
        '    },',
        '    "sources": {},',
        '    "sheets": {},',
        '    "sheetOrder": [],',
        '    "runs": {},',
        '    "runOrder": []',
        '  },',
        '  "view": {',
        '    "currentSheetId": null,',
        '    "sheets": {}',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('is JSON indented by 2 spaces, ending with exactly one line feed', () => {
    const text = serializeProjectFile(validFile());
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
    expect(text.includes('\r')).toBe(false);
    expect(text.startsWith('{\n  "format": "pipe-takeoff-project",\n  "schemaVersion": 1,\n')).toBe(true);
    expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
    expect(JSON.parse(text)).toEqual(validFile());
  });

  it('writes characters outside ASCII as they are, and no byte-order mark', () => {
    const text = serializeProjectFile(validFile());
    expect(text.includes('caf\u00E9 \u{1F6B0}')).toBe(true);
    expect(text.includes('\\u00e9')).toBe(false);
    expect(text.charCodeAt(0)).toBe('{'.charCodeAt(0));
  });

  describe('canonical order (C75)', () => {
    const text = serializeProjectFile(validFile());
    const orders = keyOrders(JSON.parse(text));

    it('every object has its properties in the order of its interface', () => {
      expect(orders['']).toEqual(['format', 'schemaVersion', 'appVersion', 'savedAt', 'doc', 'view']);
      expect(orders['doc']).toEqual(['id', 'info', 'sources', 'sheets', 'sheetOrder', 'runs', 'runOrder']);
      expect(orders['doc.info']).toEqual(['name', 'jobNumber', 'takeoffBy', 'notes', 'createdAt']);
      // C80: sha256 sits between byteLength and pageCount
      for (const id of [SRC_PDF, SRC_PNG, SRC_JPG, SRC_TIF]) {
        expect(orders[`doc.sources.${id}`]).toEqual([
          'id', 'kind', 'file', 'originalName', 'byteLength', 'sha256', 'pageCount', 'importedAt',
        ]);
      }
      for (const id of [SHEET_A, SHEET_B, SHEET_C, SHEET_D]) {
        // C85: nextRunNumber is the last property of a sheet
        expect(orders[`doc.sheets.${id}`]).toEqual(['id', 'name', 'source', 'raster', 'rotation', 'calibration', 'nextRunNumber']);
        expect(orders[`doc.sheets.${id}.source`]).toEqual(['sourceId', 'pageIndex']);
        // C84
        expect(orders[`doc.sheets.${id}.raster`]).toEqual([
          'widthPx', 'heightPx', 'pxPerInch', 'pxPerPoint', 'orientationTag', 'orientationApplied', 'pdfPage',
        ]);
      }
      expect(orders[`doc.sheets.${SHEET_A}.raster.pdfPage`]).toEqual(['view', 'rotate', 'userUnit']);
      // C83
      for (const id of [SHEET_A, SHEET_B]) {
        expect(orders[`doc.sheets.${id}.calibration`]).toEqual([
          'a', 'b', 'aZoom', 'bZoom', 'distanceFt', 'enteredText', 'calibratedAt',
        ]);
        expect(orders[`doc.sheets.${id}.calibration.a`]).toEqual(['x', 'y']);
        expect(orders[`doc.sheets.${id}.calibration.b`]).toEqual(['x', 'y']);
      }
      for (const id of [RUN_1, RUN_2, RUN_3]) {
        // C85: number comes after sheetId
        expect(orders[`doc.runs.${id}`]).toEqual(['id', 'sheetId', 'number', 'vertices', 'props']);
        expect(orders[`doc.runs.${id}.vertices[0]`]).toEqual(['id', 'x', 'y']);
      }
      expect(orders['view']).toEqual(['currentSheetId', 'sheets']);
      expect(orders[`view.sheets.${SHEET_A}`]).toEqual(['zoom', 'cx', 'cy']);
    });

    it('sources and view.sheets are by ascending id, sheets in sheetOrder order, runs in runOrder order', () => {
      expect(orders['doc.sources']).toEqual([SRC_JPG, SRC_PDF, SRC_PNG, SRC_TIF]);
      expect(orders['doc.sheets']).toEqual([SHEET_B, SHEET_D, SHEET_A, SHEET_C]);
      expect(orders['doc.runs']).toEqual([RUN_2, RUN_3, RUN_1]);
      expect(orders['view.sheets']).toEqual([GONE, SHEET_A, SHEET_B]);
    });

    it('ascending is plain UTF-16 order: digits, then upper case, then lower case', () => {
      const file = changed((f) => {
        loose(f).view = {
          currentSheetId: null,
          sheets: Object.fromEntries(
            ['zzzzzzzzzzzz', 'aaaaaaaaaaaa', 'ZZZZZZZZZZZZ', 'AAAAAAAAAAAA', '999999999999', '000000000000', 'a00000000000', 'A0000000000a']
              .map((id) => [id, { zoom: 1, cx: 0, cy: 0 }]),
          ),
        };
      });
      const written = keyOrders(JSON.parse(serializeProjectFile(file)));
      expect(written['view.sheets']).toEqual([
        '000000000000', '999999999999', 'A0000000000a', 'AAAAAAAAAAAA', 'ZZZZZZZZZZZZ', 'a00000000000', 'aaaaaaaaaaaa', 'zzzzzzzzzzzz',
      ]);
    });

    it('the text depends on the content only, not on the order properties were added in', () => {
      const reversed = reversedKeys(validFile());
      expect(reversed).toEqual(validFile());
      expect(Object.keys(reversed)).toEqual(['view', 'doc', 'savedAt', 'appVersion', 'schemaVersion', 'format']);
      expect(serializeProjectFile(reversed)).toBe(text);
    });

    it('the order lists are written as they are', () => {
      const parsed = JSON.parse(text) as ProjectFile;
      expect(parsed.doc.sheetOrder).toEqual([SHEET_B, SHEET_D, SHEET_A, SHEET_C]);
      expect(parsed.doc.runOrder).toEqual([RUN_2, RUN_3, RUN_1]);
      expect(parsed.doc.runs[RUN_1]?.vertices.map((v) => v.id)).toEqual([V(1), V(2), V(3)]);
      expect(parsed.doc.sheets[SHEET_A]?.raster.pdfPage?.view).toEqual([0, 0, 1728, 1296]);
    });
  });

  it('does not modify its argument, and accepts a frozen one', () => {
    const file = deepFreeze(validFile());
    const text = serializeProjectFile(file);
    expect(file).toEqual(validFile());
    expect(text).toBe(serializeProjectFile(validFile()));
  });

  it('writes a -0 as 0 and does not refuse it (C9)', () => {
    const file = changed((f) => {
      loose(f.doc.runs[RUN_1]?.vertices[0]).x = -0;
      loose(f.doc.sheets[SHEET_B]?.calibration?.a).y = -0;
      loose(f.doc.sheets[SHEET_A]?.raster.pdfPage?.view)['0'] = -0;
      loose(f.view.sheets[SHEET_B]).cx = -0;
      loose(f.doc.sources[SRC_PDF]).byteLength = -0;
      loose(f.doc.sheets[SHEET_B]).rotation = -0;
      loose(f.doc.sheets[SHEET_D]?.raster).orientationTag = -0;
      loose(f.doc.sheets[SHEET_B]?.source).pageIndex = -0;
    });
    expect(validateProjectDoc(file.doc)).toEqual({ ok: true });
    const text = serializeProjectFile(file);
    expect(text.includes('-0,')).toBe(false);
    expect(text.includes('-0\n')).toBe(false);
    const plain = changed((f) => {
      loose(f.doc.runs[RUN_1]?.vertices[0]).x = 0;
      loose(f.doc.sheets[SHEET_B]?.calibration?.a).y = 0;
      loose(f.doc.sources[SRC_PDF]).byteLength = 0;
      loose(f.view.sheets[SHEET_B]).cx = 0;
    });
    expect(text).toBe(serializeProjectFile(plain));
  });

  it.each([undefined, null, 'text', 42, [], [validFile()]])('throws INVALID_PROJECT_FILE for %j', (value) => {
    expect(thrownCode(() => serializeProjectFile(value as unknown as ProjectFile))).toBe('INVALID_PROJECT_FILE');
  });

  it('throws INVALID_PROJECT_FILE with the path for a wrong format or schema version (rule F2)', () => {
    for (const [path, value] of [
      ['format', 'something-else'],
      ['format', undefined],
      ['schemaVersion', 0],
      ['schemaVersion', 2],
      ['schemaVersion', '1'],
      ['schemaVersion', undefined],
    ] as const) {
      const error = thrownCoreError(() => serializeProjectFile(withValue(path, value)));
      expect(error.code).toBe('INVALID_PROJECT_FILE');
      expect(error.message.startsWith(`${path}: `)).toBe(true);
    }
  });
});

describe('parseProjectFile', () => {
  describe('round trip', () => {
    it('gives back a file deep-equal to the one written, and writing it again gives the identical text', () => {
      const file = validFile();
      const text = serializeProjectFile(file);
      const result = parseProjectFile(text);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.file).toStrictEqual(file);
      expect(serializeProjectFile(result.file)).toBe(text);
      expect(Object.keys(result)).toEqual(['ok', 'file']);
      expect('migratedFrom' in result).toBe(false);
    });

    it('keeps every number exactly', () => {
      const result = parseProjectFile(serializeProjectFile(validFile()));
      if (!result.ok) throw new Error(result.message);
      const { doc } = result.file;
      expect(doc.runs[RUN_2]?.vertices[1]?.x).toBe(0.1 + 0.2);
      expect(doc.runs[RUN_2]?.vertices[1]?.y).toBe(1e-7);
      expect(doc.runs[RUN_2]?.vertices[0]).toStrictEqual({ id: V(4), x: -250.5, y: 99999.125 });
      expect(doc.sheets[SHEET_A]?.raster.pxPerPoint).toBe(300 / 72);
      expect(doc.sheets[SHEET_B]?.calibration?.distanceFt).toBe(0.1 + 0.2);
    });

    it('keeps the source hash in its place (C80)', () => {
      const result = parseProjectFile(serializeProjectFile(validFile()));
      if (!result.ok) throw new Error(result.message);
      expect(result.file.doc.sources[SRC_PDF]?.sha256).toBe(SHA_A);
      expect(result.file.doc.sources[SRC_JPG]?.sha256).toBe(SHA_D);
      expect(Object.keys(result.file.doc.sources[SRC_PDF] ?? {})).toEqual([
        'id', 'kind', 'file', 'originalName', 'byteLength', 'sha256', 'pageCount', 'importedAt',
      ]);
    });

    it('keeps both calibration zooms (C83)', () => {
      const result = parseProjectFile(serializeProjectFile(validFile()));
      if (!result.ok) throw new Error(result.message);
      expect(result.file.doc.sheets[SHEET_A]?.calibration).toStrictEqual(calibration());
      expect(result.file.doc.sheets[SHEET_A]?.calibration?.aZoom).toBe(2);
      expect(result.file.doc.sheets[SHEET_A]?.calibration?.bZoom).toBe(0.125);
      expect(result.file.doc.sheets[SHEET_B]?.calibration?.aZoom).toBe(16);
    });

    it('keeps an image raster (tag 6, pdfPage null) and a PDF raster (userUnit 2, rotate 90) unchanged (C84)', () => {
      const result = parseProjectFile(serializeProjectFile(validFile()));
      if (!result.ok) throw new Error(result.message);
      expect(result.file.doc.sheets[SHEET_B]?.raster).toStrictEqual({
        widthPx: 5000,
        heightPx: 4000,
        pxPerInch: 200,
        pxPerPoint: null,
        orientationTag: 6,
        orientationApplied: false,
        pdfPage: null,
      });
      expect(result.file.doc.sheets[SHEET_A]?.raster).toStrictEqual({
        widthPx: 14400,
        heightPx: 10800,
        pxPerInch: 300,
        pxPerPoint: 300 / 72,
        orientationTag: null,
        orientationApplied: false,
        pdfPage: { view: [0, 0, 1728, 1296], rotate: 90, userUnit: 2 },
      });
    });

    it('keeps run numbers and counters (C85)', () => {
      const result = parseProjectFile(serializeProjectFile(validFile()));
      if (!result.ok) throw new Error(result.message);
      const { doc } = result.file;
      expect([RUN_1, RUN_2, RUN_3].map((id) => doc.runs[id]?.number)).toEqual([1, 3, 1]);
      expect([SHEET_A, SHEET_B, SHEET_C, SHEET_D].map((id) => doc.sheets[id]?.nextRunNumber)).toEqual([4, 2, 1, 1]);
    });

    it('returns plain objects and arrays with exactly the listed properties, not frozen (C79)', () => {
      const result = parseProjectFile(serializeProjectFile(validFile()));
      if (!result.ok) throw new Error(result.message);
      const visit = (value: unknown): void => {
        if (typeof value !== 'object' || value === null) return;
        expect(Object.isFrozen(value)).toBe(false);
        expect(Object.getPrototypeOf(value)).toBe(Array.isArray(value) ? Array.prototype : Object.prototype);
        Object.values(value).forEach(visit);
      };
      visit(result.file);
      expect(keyOrders(result.file)).toEqual(keyOrders(JSON.parse(serializeProjectFile(validFile()))));
      // two reads share nothing
      const again = parseProjectFile(serializeProjectFile(validFile()));
      if (!again.ok) throw new Error(again.message);
      expect(again.file.doc).not.toBe(result.file.doc);
      expect(again.file.doc.runs[RUN_1]?.vertices).not.toBe(result.file.doc.runs[RUN_1]?.vertices);
    });

    it('reads a file whatever the order of its properties and entries, and returns the canonical order', () => {
      const text = JSON.stringify(reversedKeys(validFile()));
      const result = parseProjectFile(text);
      if (!result.ok) throw new Error(result.message);
      expect(result.file).toStrictEqual(validFile());
      expect(keyOrders(result.file)).toEqual(keyOrders(JSON.parse(serializeProjectFile(validFile()))));
      expect(serializeProjectFile(result.file)).toBe(serializeProjectFile(validFile()));
    });

    it('reads compact JSON and JSON with other white space', () => {
      const compact = JSON.stringify(validFile());
      const tabs = JSON.stringify(validFile(), null, '\t').replaceAll('\n', '\r\n');
      for (const text of [compact, tabs, `\n\n  ${compact}  \n`]) {
        const result = parseProjectFile(text);
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.file).toStrictEqual(validFile());
      }
    });

    it('returns 0 for a -0 anywhere in the text (C9)', () => {
      const text = serializeProjectFile(validFile())
        .replace('"x": 10,', '"x": -0,')
        .replace('"cx": 2500,', '"cx": -0.0,')
        .replace('"rotation": 0,', '"rotation": -0,')
        .replace('"orientationTag": 0,', '"orientationTag": -0,');
      expect(text).not.toBe(serializeProjectFile(validFile()));
      expect(text.match(/-0/g)?.length).toBe(4);
      const result = parseProjectFile(text);
      if (!result.ok) throw new Error(result.message);
      expect(Object.is(result.file.doc.runs[RUN_1]?.vertices[0]?.x, 0)).toBe(true);
      expect(Object.is(result.file.view.sheets[SHEET_B]?.cx, 0)).toBe(true);
      expect(Object.is(result.file.doc.sheets[SHEET_B]?.rotation, 0)).toBe(true);
      expect(Object.is(result.file.doc.sheets[SHEET_D]?.raster.orientationTag, 0)).toBe(true);
      const negativeZeros: string[] = [];
      const visit = (value: unknown, path: string): void => {
        if (Object.is(value, -0)) negativeZeros.push(path);
        if (typeof value === 'object' && value !== null) {
          for (const [key, child] of Object.entries(value)) visit(child, `${path}.${key}`);
        }
      };
      visit(result.file, 'file');
      expect(negativeZeros).toEqual([]);
    });

    it('round-trips random coordinates, scales and zooms exactly', () => {
      const coordinate = fc.double({ min: -1e7, max: 1e7, noNaN: true }).map((value) => (value === 0 ? 0 : value));
      const positive = fc.double({ min: 1e-6, max: 1e6, noNaN: true });
      fc.assert(
        fc.property(
          fc.array(fc.tuple(coordinate, coordinate), { minLength: 2, maxLength: 8 }),
          positive,
          positive,
          positive,
          fc.double({ min: 1e-3, max: 1e3, noNaN: true }),
          (points, distanceFt, aZoom, bZoom, pxPerPoint) => {
            // consecutive vertices at least the minimum apart
            for (let i = 1; i < points.length; i++) {
              const [x0, y0] = points[i - 1]!;
              const [x1, y1] = points[i]!;
              fc.pre(Math.hypot(x1 - x0, y1 - y0) >= 1e-6);
            }
            const file = changed((f) => {
              loose(f.doc.runs[RUN_2]).vertices = points.map(([x, y], index) => ({ id: V(100 + index), x, y }));
              Object.assign(loose(f.doc.sheets[SHEET_A]?.calibration), { distanceFt, aZoom, bZoom });
              Object.assign(loose(f.doc.sheets[SHEET_A]?.raster), { pxPerPoint, pxPerInch: 72 * pxPerPoint });
            });
            const text = serializeProjectFile(file);
            const result = parseProjectFile(text);
            expect(result.ok).toBe(true);
            if (!result.ok) return;
            // toStrictEqual compares numbers with Object.is: every double must come back bit for bit
            expect(result.file).toStrictEqual(file);
            expect(serializeProjectFile(result.file)).toBe(text);
          },
        ),
        { numRuns: 200 },
      );
    });
  });

  describe('step 1: one byte-order mark is skipped', () => {
    it('reads a text that starts with U+FEFF', () => {
      const text = serializeProjectFile(validFile());
      const result = parseProjectFile(`\uFEFF${text}`);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.file).toStrictEqual(validFile());
    });

    it('but only one, and only at the very start', () => {
      const text = serializeProjectFile(validFile());
      expectRefused(parseProjectFile(`\uFEFF\uFEFF${text}`), 'NOT_JSON');
      expectRefused(parseProjectFile(` \uFEFF${text}`), 'NOT_JSON');
      expectRefused(parseProjectFile(`{\uFEFF${text.slice(1)}`), 'NOT_JSON');
      expectRefused(parseProjectFile('\uFEFF'), 'NOT_JSON');
    });
  });

  describe('step 2: NOT_JSON', () => {
    it.each([
      ['an empty text', ''],
      ['white space only', ' \n\t '],
      ['plain words', 'not json'],
      ['a lone brace', '{'],
      ['single quotes', "{'format':'pipe-takeoff-project'}"],
      ['a trailing comma', '{"format":"pipe-takeoff-project",}'],
      ['an unquoted key', '{format:"pipe-takeoff-project"}'],
      ['a comment', '// project\n{"format":"pipe-takeoff-project","schemaVersion":1}'],
      ['NaN as a value', '{"format":"pipe-takeoff-project","schemaVersion":NaN}'],
      ['Infinity as a value', '{"format":"pipe-takeoff-project","schemaVersion":Infinity}'],
      ['undefined as a value', '{"format":"pipe-takeoff-project","schemaVersion":undefined}'],
      ['two values', '{"format":"pipe-takeoff-project"}{"schemaVersion":1}'],
      ['a NUL byte', '\u0000'],
      ['the start of a ZIP file', 'PK\u0003\u0004\u0014\u0000\u0000\u0000'],
      ['the start of a PDF', '%PDF-1.7\n%\u00E2\u00E3\u00CF\u00D3\n'],
    ])('for %s', (_what, text) => {
      expectRefused(parseProjectFile(text), 'NOT_JSON');
    });

    it('for a valid file with something after it, or with its last brace gone', () => {
      const text = serializeProjectFile(validFile());
      expectRefused(parseProjectFile(`${text}x`), 'NOT_JSON');
      expectRefused(parseProjectFile(`${text}${text}`), 'NOT_JSON');
      expectRefused(parseProjectFile(text.slice(0, -2)), 'NOT_JSON');
      expectRefused(parseProjectFile(text.slice(1)), 'NOT_JSON');
    });
  });

  describe('step 3: NOT_A_PROJECT', () => {
    it.each([
      ['null', 'null'],
      ['an array', '[]'],
      ['an array holding a project', `[${JSON.stringify(validFile())}]`],
      ['a string', '"pipe-takeoff-project"'],
      ['a number', '42'],
      ['true', 'true'],
      ['an empty object', '{}'],
      ['an object without format', '{"schemaVersion":1,"doc":{}}'],
      ['another format', '{"format":"something-else"}'],
      ['another format with a newer version', '{"format":"something-else","schemaVersion":99}'],
      ['a format in other letters', '{"format":"Pipe-Takeoff-Project","schemaVersion":1}'],
      ['a format with a space', '{"format":"pipe-takeoff-project ","schemaVersion":1}'],
      ['a format that is a number', '{"format":1,"schemaVersion":1}'],
      ['a format that is null', '{"format":null,"schemaVersion":1}'],
      ['a format that is an array', '{"format":["pipe-takeoff-project"],"schemaVersion":1}'],
      ['a format one level down', '{"doc":{"format":"pipe-takeoff-project"},"schemaVersion":1}'],
      ['a format on __proto__ only', '{"__proto__":{"format":"pipe-takeoff-project"},"schemaVersion":1}'],
    ])('for %s', (_what, text) => {
      expectRefused(parseProjectFile(text), 'NOT_A_PROJECT');
    });

    it('for a valid file whose format is changed or removed', () => {
      expectRefused(parseProjectFile(JSON.stringify(withValue('format', 'pipe-takeoff'))), 'NOT_A_PROJECT');
      expectRefused(parseProjectFile(JSON.stringify(without('format'))), 'NOT_A_PROJECT');
    });
  });

  describe('step 4: the schema version', () => {
    it.each([
      ['missing', undefined],
      ['a string', '1'],
      ['null', null],
      ['a fraction', 1.5],
      ['negative', -1],
      ['true', true],
      ['an array', [1]],
      ['an object', { version: 1 }],
    ])('INVALID at schemaVersion when it is %s', (_what, value) => {
      const message = expectRefused(parseProjectFile(JSON.stringify(withValue('schemaVersion', value))), 'INVALID');
      expect(message.startsWith('schemaVersion: ')).toBe(true);
    });

    it('NEWER_VERSION for a version above the current one', () => {
      for (const version of [2, 3, 100, 2 ** 53, 1e300]) {
        expectRefused(parseProjectFile(JSON.stringify(withValue('schemaVersion', version))), 'NEWER_VERSION');
      }
      const text = serializeProjectFile(validFile()).replace('"schemaVersion": 1', '"schemaVersion": 2');
      expectRefused(parseProjectFile(text), 'NEWER_VERSION');
    });

    it('NEWER_VERSION without looking at anything else in the file', () => {
      for (const text of [
        '{"format":"pipe-takeoff-project","schemaVersion":2}',
        '{"format":"pipe-takeoff-project","schemaVersion":2,"doc":"nothing this version understands","view":7}',
        '{"schemaVersion":7,"format":"pipe-takeoff-project","appVersion":null,"savedAt":"tomorrow","somethingNew":[1,2,3]}',
        JSON.stringify({ ...withValue(`doc.runs.${RUN_1}.vertices`, []), schemaVersion: 2 }),
        JSON.stringify({ ...without('doc'), schemaVersion: 2 }),
      ]) {
        expectRefused(parseProjectFile(text), 'NEWER_VERSION');
      }
    });

    it('NEWER_VERSION also when migrations are offered: nothing converts a file downwards', () => {
      const down: Migration = { fromVersion: 2, migrate: (file) => ({ ...file, schemaVersion: 1 }) };
      const text = JSON.stringify(withValue('schemaVersion', 2));
      expectRefused(parseProjectFile(text, { migrations: [down] }), 'NEWER_VERSION');
    });

    it('the NEWER_VERSION message names the version of the file', () => {
      const message = expectRefused(parseProjectFile(JSON.stringify(withValue('schemaVersion', 7))), 'NEWER_VERSION');
      expect(message.includes('7')).toBe(true);
    });

    it('the version is looked at before anything else of a readable file, the rest after', () => {
      // a version-1 file with a broken document is INVALID at the document, not at the version
      expectInvalidAt(withValue('doc', 'garbage'), 'doc');
    });
  });

  describe('step 5: migration (C76)', () => {
    /** A made-up version 0 that called `appVersion` `program`. */
    const fromV0: Migration = {
      fromVersion: 0,
      migrate: (file) => {
        const { program, ...rest } = file;
        return { ...rest, appVersion: program, schemaVersion: 1 };
      },
    };
    function v0Text(): string {
      const { appVersion, ...rest } = validFile();
      return JSON.stringify({ ...rest, schemaVersion: 0, program: appVersion });
    }

    it('applies the step and reports the version the text had', () => {
      const result = parseProjectFile(v0Text(), { migrations: [fromV0] });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.migratedFrom).toBe(0);
      expect(Object.keys(result)).toEqual(['ok', 'file', 'migratedFrom']);
      expect(result.file).toStrictEqual(validFile());
      expect(serializeProjectFile(result.file)).toBe(serializeProjectFile(validFile()));
    });

    it('hands the step the parsed object and accepts the same object back, modified', () => {
      const seen: unknown[] = [];
      const inPlace: Migration = {
        fromVersion: 0,
        migrate: (file) => {
          seen.push(structuredClone(file));
          file['appVersion'] = file['program'];
          delete file['program'];
          file['schemaVersion'] = 1;
          return file;
        },
      };
      const result = parseProjectFile(v0Text(), { migrations: [inPlace] });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.file).toStrictEqual(validFile());
      expect(seen).toEqual([JSON.parse(v0Text())]);
    });

    it('migratedFrom is absent (not undefined) when no migration ran, whatever steps are offered', () => {
      const text = serializeProjectFile(validFile());
      for (const result of [
        parseProjectFile(text),
        parseProjectFile(text, {}),
        parseProjectFile(text, { migrations: undefined }),
        parseProjectFile(text, { migrations: [] }),
        parseProjectFile(text, { migrations: [fromV0] }),
      ]) {
        expect(result.ok).toBe(true);
        expect(Object.hasOwn(result, 'migratedFrom')).toBe(false);
      }
    });

    it('does not run a step for a file of the current version', () => {
      let calls = 0;
      const counting: Migration = { fromVersion: 1, migrate: (file) => ((calls += 1), file) };
      expect(parseProjectFile(serializeProjectFile(validFile()), { migrations: [counting] }).ok).toBe(true);
      expect(calls).toBe(0);
    });

    it('uses the first step in the list whose fromVersion matches', () => {
      const wrong: Migration = { fromVersion: 0, migrate: () => { throw new Error('the second step must not run'); } };
      const other: Migration = { fromVersion: 5, migrate: () => { throw new Error('a step for another version must not run'); } };
      const result = parseProjectFile(v0Text(), { migrations: [other, fromV0, wrong] });
      expect(result.ok).toBe(true);
    });

    it('INVALID at schemaVersion when there is no step for the version', () => {
      for (const result of [
        parseProjectFile(v0Text()),
        parseProjectFile(v0Text(), { migrations: [] }),
        parseProjectFile(v0Text(), { migrations: [{ fromVersion: 5, migrate: (file) => file }] }),
      ]) {
        expect(expectRefused(result, 'INVALID').startsWith('schemaVersion: ')).toBe(true);
      }
    });

    it('INVALID at schemaVersion when the step throws', () => {
      for (const thrown of [new Error('boom'), new CoreError('INVALID_ARGUMENT', 'inner'), 'a string', undefined]) {
        const step: Migration = { fromVersion: 0, migrate: () => { throw thrown; } };
        const message = expectRefused(parseProjectFile(v0Text(), { migrations: [step] }), 'INVALID');
        expect(message.startsWith('schemaVersion: ')).toBe(true);
      }
    });

    it.each([
      ['the same version', (file: Record<string, unknown>) => file],
      ['two versions up', (file: Record<string, unknown>) => ({ ...file, schemaVersion: 2 })],
      ['no version', (file: Record<string, unknown>) => ({ ...file, schemaVersion: undefined })],
      ['a version as text', (file: Record<string, unknown>) => ({ ...file, schemaVersion: '1' })],
      ['null', () => null],
      ['undefined', () => undefined],
      ['an array', (file: Record<string, unknown>) => [file]],
      ['a string', () => 'migrated'],
    ])('INVALID at schemaVersion when the step returns %s', (_what, migrate) => {
      const message = expectRefused(parseProjectFile(v0Text(), { migrations: [{ fromVersion: 0, migrate }] }), 'INVALID');
      expect(message.startsWith('schemaVersion: ')).toBe(true);
    });

    it('validates once, after the last step: what the step leaves wrong is INVALID at its own path', () => {
      const result = parseProjectFile(v0Text(), {
        migrations: [{ fromVersion: 0, migrate: (file) => ({ ...file, schemaVersion: 1 }) }],
      });
      // `appVersion` is missing and `program` is unknown; the missing one is met first
      expect(expectRefused(result, 'INVALID').startsWith('appVersion: ')).toBe(true);
      const sloppy: Migration = {
        fromVersion: 0,
        migrate: (file) => ({ ...(fromV0.migrate(file) as object), leftover: true }),
      };
      expect(expectRefused(parseProjectFile(v0Text(), { migrations: [sloppy] }), 'INVALID').startsWith('leftover: ')).toBe(true);
    });

    it('a -0 version in the text counts as version 0', () => {
      const text = v0Text().replace('"schemaVersion":0', '"schemaVersion":-0');
      expect(text).not.toBe(v0Text());
      const result = parseProjectFile(text, { migrations: [fromV0] });
      expect(result.ok).toBe(true);
      if (result.ok) expect(Object.is(result.migratedFrom, 0)).toBe(true);
    });
  });

  describe('arguments', () => {
    it.each([undefined, null, 42, {}, [], validFile(), new Uint8Array(4)])(
      'throws INVALID_ARGUMENT when the text is %j (C79)',
      (text) => {
        expect(thrownCode(() => parseProjectFile(text as unknown as string))).toBe('INVALID_ARGUMENT');
      },
    );

    it.each([
      ['null', null],
      ['a string', 'migrations'],
      ['an array', []],
      ['migrations that is not an array', { migrations: {} }],
      ['a migration that is null', { migrations: [null] }],
      ['a migration without migrate', { migrations: [{ fromVersion: 0 }] }],
      ['a migration without fromVersion', { migrations: [{ migrate: (file: unknown) => file }] }],
      ['a fromVersion as text', { migrations: [{ fromVersion: '0', migrate: (file: unknown) => file }] }],
      ['migrations with a hole in the list (C104)', { migrations: new Array<unknown>(1) }],
      ['migrations with a hole after a good step (C104)', { migrations: holedSteps() }],
    ])('throws INVALID_ARGUMENT when the options are %s', (_what, options) => {
      const text = serializeProjectFile(validFile());
      expect(thrownCode(() => parseProjectFile(text, options as never))).toBe('INVALID_ARGUMENT');
      expect(thrownCode(() => parseProjectFile('not json', options as never))).toBe('INVALID_ARGUMENT');
    });

    it('a hole in the migrations is refused also when a step is looked up: never a TypeError (C104, C79)', () => {
      // A version-0 text makes the reader look for a step. Before C104 the list passed the check
      // (`every` skips a hole) and the lookup then read `fromVersion` of nothing.
      const versionZero = JSON.stringify({ format: 'pipe-takeoff-project', schemaVersion: 0 });
      expect(thrownCode(() => parseProjectFile(versionZero, { migrations: new Array<never>(1) }))).toBe('INVALID_ARGUMENT');
      expect(thrownCode(() => parseProjectFile(versionZero, { migrations: holedSteps() as never }))).toBe('INVALID_ARGUMENT');
    });
  });
});

/** A migrations list of length 2 whose second entry is missing: `[step, <hole>]`. */
function holedSteps(): unknown[] {
  const steps: unknown[] = [{ fromVersion: 0, migrate: (file: unknown) => file }];
  steps.length = 2;
  return steps;
}

// ---------------------------------------------------------------------------
// Step 6: validation. One problem per case; the path is what is checked (C77).
// ---------------------------------------------------------------------------

describe('INVALID: the file around the document (rules F1, F3, F5)', () => {
  it.each([
    ['appVersion'],
    ['savedAt'],
    ['doc'],
    ['view'],
    ['view.currentSheetId'],
    ['view.sheets'],
    [`view.sheets.${SHEET_A}.zoom`],
    [`view.sheets.${SHEET_A}.cx`],
    [`view.sheets.${SHEET_A}.cy`],
  ])('%s is missing', (path) => {
    expectInvalidAt(without(path), path);
  });

  it.each([
    ['extra'],
    ['panels'],
    ['view.extra'],
    ['view.panels'],
    [`view.sheets.${SHEET_A}.rotation`],
    [`view.sheets.${GONE}.extra`],
  ])('%s is a property this version does not know', (path) => {
    expectInvalidAt(withValue(path, 1), path);
    expectInvalidAt(withValue(path, null), path);
  });

  it.each([
    ['appVersion', 1],
    ['appVersion', null],
    ['appVersion', ['0.1.0']],
    ['savedAt', 1766052000000],
    ['savedAt', null],
    ['savedAt', '2026-12-18T10:00:00Z'],
    ['savedAt', '2026-12-18T10:00:00.000+00:00'],
    ['savedAt', '2026-12-18 10:00:00.000Z'],
    ['savedAt', '2026-02-30T10:00:00.000Z'],
    ['savedAt', '2026-12-18T24:00:00.000Z'],
    ['savedAt', ''],
    ['doc', null],
    ['doc', []],
    ['doc', 'doc'],
    ['view', null],
    ['view', []],
    ['view', 0],
    ['view.currentSheetId', 'short'],
    ['view.currentSheetId', 'SheetA00000!'],
    ['view.currentSheetId', 5],
    ['view.currentSheetId', {}],
    ['view.sheets', null],
    ['view.sheets', []],
    ['view.sheets.short', { zoom: 1, cx: 0, cy: 0 }],
    ['view.sheets.has space 12', { zoom: 1, cx: 0, cy: 0 }],
    [`view.sheets.${SHEET_A}`, null],
    [`view.sheets.${SHEET_A}`, [1, 0, 0]],
    [`view.sheets.${SHEET_A}`, 1],
    [`view.sheets.${SHEET_A}.zoom`, 0],
    [`view.sheets.${SHEET_A}.zoom`, -1],
    [`view.sheets.${SHEET_A}.zoom`, NaN],
    [`view.sheets.${SHEET_A}.zoom`, Infinity],
    [`view.sheets.${SHEET_A}.zoom`, '1'],
    [`view.sheets.${SHEET_A}.cx`, NaN],
    [`view.sheets.${SHEET_A}.cx`, null],
    [`view.sheets.${SHEET_A}.cy`, -Infinity],
    [`view.sheets.${SHEET_A}.cy`, '0'],
  ])('%s is %j', (path, value) => {
    expectInvalidAt(withValue(path, value), path);
  });

  it('a missing property is met before an unknown one', () => {
    const file = changed((f) => {
      const data = loose(f);
      data.appVersoin = data.appVersion;
      delete data.appVersion;
    });
    expectInvalidAt(file, 'appVersion');
  });

  it('accepts a view that mentions sheets which do not exist (C78)', () => {
    expectValid(withValue('view.currentSheetId', GONE));
    expectValid(withValue('view.currentSheetId', null));
    expectValid(withValue('view.sheets', {}));
    expectValid(withValue(`view.sheets.${UNUSED}`, { zoom: 1e-9, cx: -1e9, cy: 1e9 }));
    // the view is not part of the document: its ids may even repeat ids of other things
    expectValid(withValue(`view.sheets.${RUN_1}`, { zoom: 1, cx: 0, cy: 0 }));
  });

  it('accepts any text as appVersion, also an empty one', () => {
    expectValid(withValue('appVersion', ''));
    expectValid(withValue('appVersion', '1.2.3-beta.4+build'));
  });
});

describe('INVALID: the document (rules V1, V2, V6, V8, V9)', () => {
  it.each([
    ['doc.id'],
    ['doc.info'],
    ['doc.info.name'],
    ['doc.info.jobNumber'],
    ['doc.info.takeoffBy'],
    ['doc.info.notes'],
    ['doc.info.createdAt'],
    ['doc.sources'],
    ['doc.sheets'],
    ['doc.sheetOrder'],
    ['doc.runs'],
    ['doc.runOrder'],
  ])('%s is missing', (path) => {
    expectInvalidAt(without(path), path);
  });

  it.each([['doc.extra'], ['doc.fittings'], ['doc.info.extra'], ['doc.info.client']])(
    '%s is a property this version does not know',
    (path) => {
      expectInvalidAt(withValue(path, 'x'), path);
    },
  );

  it.each([
    ['doc.id', 'short'],
    ['doc.id', 'Doc00000000_'],
    ['doc.id', 'Doc0000000012'],
    ['doc.id', 1],
    ['doc.id', null],
    ['doc.info', null],
    ['doc.info', []],
    ['doc.info', 'Riverside'],
    ['doc.info.name', ''],
    ['doc.info.name', '   '],
    ['doc.info.name', '\t\n'],
    ['doc.info.name', 7],
    ['doc.info.name', null],
    ['doc.info.jobNumber', 24117],
    ['doc.info.jobNumber', null],
    ['doc.info.takeoffBy', false],
    ['doc.info.notes', ['a']],
    ['doc.info.createdAt', '2026-12-17'],
    ['doc.info.createdAt', '2026-12-17T20:55:45.000'],
    ['doc.info.createdAt', '2026-13-01T00:00:00.000Z'],
    ['doc.info.createdAt', 0],
    ['doc.sources', null],
    ['doc.sources', []],
    ['doc.sheets', null],
    ['doc.sheets', []],
    ['doc.sheetOrder', {}],
    ['doc.sheetOrder', null],
    ['doc.sheetOrder', SHEET_A],
    ['doc.runs', null],
    ['doc.runs', []],
    ['doc.runOrder', {}],
    ['doc.runOrder', null],
  ])('%s is %j', (path, value) => {
    expectInvalidAt(withValue(path, value), path);
  });

  it('accepts empty job number, taker and notes, and a name with white space around it (the file is taken as it is)', () => {
    expectValid(withValue('doc.info.jobNumber', ''));
    expectValid(withValue('doc.info.notes', ''));
    expectValid(withValue('doc.info.name', '  Riverside  '));
  });

  describe('the order lists (V6, V9)', () => {
    it('an entry that is not an id of the map', () => {
      expectInvalidAt(withValue('doc.sheetOrder', [SHEET_B, SHEET_D, SHEET_A, SHEET_C, UNUSED]), 'doc.sheetOrder.4');
      expectInvalidAt(withValue('doc.sheetOrder', [UNUSED, SHEET_B, SHEET_D, SHEET_A, SHEET_C]), 'doc.sheetOrder.0');
      expectInvalidAt(withValue('doc.sheetOrder', [SHEET_B, 7, SHEET_D, SHEET_A, SHEET_C]), 'doc.sheetOrder.1');
      expectInvalidAt(withValue('doc.sheetOrder', [SHEET_B, SHEET_D, null, SHEET_A, SHEET_C]), 'doc.sheetOrder.2');
      expectInvalidAt(withValue('doc.sheetOrder', [SHEET_B, SHEET_D, SHEET_A, RUN_1, SHEET_C]), 'doc.sheetOrder.3');
      expectInvalidAt(withValue('doc.runOrder', [RUN_2, RUN_3, RUN_1, UNUSED]), 'doc.runOrder.3');
      expectInvalidAt(withValue('doc.runOrder', [RUN_2, SHEET_A, RUN_3, RUN_1]), 'doc.runOrder.1');
      expectInvalidAt(withValue('doc.runOrder', [[RUN_2], RUN_3, RUN_1]), 'doc.runOrder.0');
    });

    it('an id that is not an own property of the map (C15)', () => {
      expectInvalidAt(withValue('doc.sheetOrder', [SHEET_B, SHEET_D, SHEET_A, SHEET_C, 'toString']), 'doc.sheetOrder.4');
      expectInvalidAt(withValue('doc.runOrder', ['__proto__', RUN_2, RUN_3, RUN_1]), 'doc.runOrder.0');
    });

    it('an entry that occurs a second time is reported where it recurs', () => {
      expectInvalidAt(withValue('doc.sheetOrder', [SHEET_B, SHEET_D, SHEET_A, SHEET_C, SHEET_B]), 'doc.sheetOrder.4');
      expectInvalidAt(withValue('doc.sheetOrder', [SHEET_B, SHEET_B, SHEET_D, SHEET_A, SHEET_C]), 'doc.sheetOrder.1');
      expectInvalidAt(withValue('doc.runOrder', [RUN_2, RUN_3, RUN_2, RUN_1]), 'doc.runOrder.2');
    });

    it('a sheet or run the list leaves out is reported at the list', () => {
      expectInvalidAt(withValue('doc.sheetOrder', [SHEET_B, SHEET_D, SHEET_A]), 'doc.sheetOrder');
      expectInvalidAt(withValue('doc.sheetOrder', []), 'doc.sheetOrder');
      expectInvalidAt(withValue('doc.runOrder', [RUN_2, RUN_1]), 'doc.runOrder');
      expectInvalidAt(withValue('doc.runOrder', []), 'doc.runOrder');
    });

    it('a hole in an order list is an entry that is undefined: not an id of the map, at its index (C104)', () => {
      const sheetOrder: unknown[] = [SHEET_B, SHEET_D, SHEET_A, SHEET_C];
      delete sheetOrder[1];
      expectInvalidAt(withValue('doc.sheetOrder', sheetOrder), 'doc.sheetOrder.1');
      const padded: unknown[] = [SHEET_B, SHEET_D, SHEET_A, SHEET_C];
      padded.length = 5; // every sheet once, and a hole after them
      expectInvalidAt(withValue('doc.sheetOrder', padded), 'doc.sheetOrder.4');
      const runOrder: unknown[] = [RUN_2, RUN_3, RUN_1];
      delete runOrder[0];
      expectInvalidAt(withValue('doc.runOrder', runOrder), 'doc.runOrder.0');
      expectInvalidAt(withValue('doc.runOrder', new Array<string>(3)), 'doc.runOrder.0');
    });

    it('accepts every order of the same ids', () => {
      expectValid(withValue('doc.sheetOrder', [SHEET_C, SHEET_A, SHEET_D, SHEET_B]));
      expectValid(withValue('doc.runOrder', [RUN_1, RUN_2, RUN_3]));
    });
  });

  describe('ids are unique across the whole document (V8, C3): the later one is reported', () => {
    it('a source with the id of the document', () => {
      const file = withValue(`doc.sources.${DOC}`, source(DOC, 'image', 'png', 1, SHA_A));
      expectInvalidAt(file, `doc.sources.${DOC}.id`);
    });

    it('a sheet with the id of a source', () => {
      const file = changed((f) => {
        const sheets = loose(f.doc.sheets);
        sheets[SRC_JPG] = { ...f.doc.sheets[SHEET_D], id: SRC_JPG };
        delete sheets[SHEET_D];
        loose(f.doc).sheetOrder = [SHEET_B, SRC_JPG, SHEET_A, SHEET_C];
      });
      expectInvalidAt(file, `doc.sheets.${SRC_JPG}.id`);
    });

    it('a run with the id of a sheet, of a source, or of the document', () => {
      for (const taken of [SHEET_C, SRC_TIF, DOC]) {
        const file = changed((f) => {
          const runs = loose(f.doc.runs);
          runs[taken] = { ...f.doc.runs[RUN_3], id: taken };
          delete runs[RUN_3];
          loose(f.doc).runOrder = [RUN_2, taken, RUN_1];
        });
        expectInvalidAt(file, `doc.runs.${taken}.id`);
      }
    });

    it('a vertex with the id of another vertex of its run', () => {
      expectInvalidAt(withValue(`doc.runs.${RUN_1}.vertices.2.id`, V(1)), `doc.runs.${RUN_1}.vertices.2.id`);
      expectInvalidAt(withValue(`doc.runs.${RUN_1}.vertices.1.id`, V(1)), `doc.runs.${RUN_1}.vertices.1.id`);
      // the earlier vertex is changed, the later one is where the id is met again
      expectInvalidAt(withValue(`doc.runs.${RUN_1}.vertices.0.id`, V(3)), `doc.runs.${RUN_1}.vertices.2.id`);
    });

    it('a vertex with the id of a vertex of another run: the run later in the text has the problem', () => {
      // doc.runs is written in the order RUN_1, RUN_2, RUN_3 in the fixture
      expectInvalidAt(withValue(`doc.runs.${RUN_3}.vertices.0.id`, V(1)), `doc.runs.${RUN_3}.vertices.0.id`);
      expectInvalidAt(withValue(`doc.runs.${RUN_1}.vertices.0.id`, V(7)), `doc.runs.${RUN_3}.vertices.1.id`);
    });

    it('a vertex with the id of its own run, of a sheet, of a source or of the document', () => {
      for (const taken of [RUN_2, RUN_1, SHEET_C, SRC_PNG, DOC]) {
        expectInvalidAt(withValue(`doc.runs.${RUN_2}.vertices.1.id`, taken), `doc.runs.${RUN_2}.vertices.1.id`);
      }
      // a run that comes later in the text than the vertex: the run's id is the later one
      expectInvalidAt(withValue(`doc.runs.${RUN_1}.vertices.0.id`, RUN_3), `doc.runs.${RUN_3}.id`);
    });
  });
});

describe('INVALID: sources (rule V3)', () => {
  const S = `doc.sources.${SRC_PDF}`;

  it.each(['id', 'kind', 'file', 'originalName', 'byteLength', 'sha256', 'pageCount', 'importedAt'])('%s is missing', (key) => {
    expectInvalidAt(without(`${S}.${key}`), `${S}.${key}`);
  });

  it('a property this version does not know', () => {
    expectInvalidAt(withValue(`${S}.extra`, 1), `${S}.extra`);
    expectInvalidAt(withValue(`${S}.md5`, 'd41d8cd98f00b204e9800998ecf8427e'), `${S}.md5`);
  });

  it.each([
    ['doc.sources.short', source(SRC_PDF, 'pdf', 'pdf', 3, SHA_A)],
    ['doc.sources.Src-Pdf00001', source(SRC_PDF, 'pdf', 'pdf', 3, SHA_A)],
    [`doc.sources.${UNUSED}`, null],
    [`doc.sources.${UNUSED}`, 'a source'],
    [`doc.sources.${UNUSED}`, []],
    [`${S}.id`, UNUSED],
    [`${S}.id`, 7],
    [`${S}.id`, null],
    [`${S}.kind`, 'bmp'],
    [`${S}.kind`, 'PDF'],
    [`${S}.kind`, ''],
    [`${S}.kind`, 1],
    [`${S}.kind`, null],
    [`${S}.originalName`, 7],
    [`${S}.originalName`, null],
    [`${S}.byteLength`, -1],
    [`${S}.byteLength`, 1.5],
    [`${S}.byteLength`, 2 ** 53],
    [`${S}.byteLength`, '123456'],
    [`${S}.byteLength`, NaN],
    [`${S}.pageCount`, 0],
    [`${S}.pageCount`, -3],
    [`${S}.pageCount`, 2.5],
    [`${S}.pageCount`, '3'],
    [`${S}.pageCount`, Infinity],
    [`${S}.importedAt`, 'today'],
    [`${S}.importedAt`, 1766052000000],
    [`${S}.importedAt`, '2026-12-18T09:00:00.000z'],
  ])('%s is %j', (path, value) => {
    expectInvalidAt(withValue(path, value), path);
  });

  it('a source stored under another id than its own is reported at its id (V1)', () => {
    const file = changed((f) => {
      loose(f.doc.sources)[UNUSED] = source(GONE, 'image', 'png', 1, SHA_A);
    });
    expectInvalidAt(file, `doc.sources.${UNUSED}.id`);
  });

  describe('sha256 (C80)', () => {
    it.each([
      ['63 characters', SHA_A.slice(1)],
      ['65 characters', `${SHA_A}0`],
      ['upper case', SHA_A.toUpperCase()],
      ['one upper-case letter', `F${SHA_A.slice(1)}`],
      ['a character that is not hex', `g${SHA_A.slice(1)}`],
      ['a space at the end', `${SHA_A.slice(1)} `],
      ['a line feed after 64 digits', `${SHA_A}\n`],
      ['a 0x prefix', `0x${SHA_A.slice(2)}`],
      ['full-width digits', `\uFF10${SHA_A.slice(1)}`],
      ['empty', ''],
      ['a number', 9],
      ['null', null],
      ['an array of digits', SHA_A.split('')],
    ])('refuses %s', (_what, value) => {
      expectInvalidAt(withValue(`${S}.sha256`, value), `${S}.sha256`);
    });

    it('refuses a missing sha256', () => {
      expectInvalidAt(without(`${S}.sha256`), `${S}.sha256`);
      expectInvalidAt(without(`doc.sources.${SRC_JPG}.sha256`), `doc.sources.${SRC_JPG}.sha256`);
    });

    it('accepts 64 lower-case hex digits, whatever they are', () => {
      for (const value of [SHA_A, SHA_B, SHA_C, SHA_D, '0'.repeat(64), 'abcdef'.repeat(10) + '0123']) {
        expectValid(withValue(`${S}.sha256`, value));
      }
      // two sources may have the same hash: the same file imported twice is two sources
      expectValid(withValue(`doc.sources.${SRC_PNG}.sha256`, SHA_A));
    });
  });

  describe('file names (C81)', () => {
    it.each([
      ['D:x.pdf', 'D:x.pdf'],
      ['a.pdf:evil', 'a.pdf:evil'],
      ['an alternate stream on the right name', `${SRC_PDF}.pdf:evil`],
      ['CON', 'CON'],
      ['x.pdf.', 'x.pdf.'],
      ['the right name with a dot after it', `${SRC_PDF}.pdf.`],
      ['the right name with a space after it', `${SRC_PDF}.pdf `],
      ['the right name with a space before it', ` ${SRC_PDF}.pdf`],
      ["another source's id with the right extension", `${SRC_TIF}.pdf`],
      ['an id that is no source with the right extension', `${UNUSED}.pdf`],
      ['the wrong extension for the kind (png)', `${SRC_PDF}.png`],
      ['the wrong extension for the kind (tif)', `${SRC_PDF}.tif`],
      ['the extension in upper case', `${SRC_PDF}.PDF`],
      ['the id in other letters', `${SRC_PDF.toLowerCase()}.pdf`],
      ['no extension', SRC_PDF],
      ['a dot and no extension', `${SRC_PDF}.`],
      ['two extensions', `${SRC_PDF}.pdf.pdf`],
      ['a folder in front', `sources/${SRC_PDF}.pdf`],
      ['a backslash folder in front', `sources\\${SRC_PDF}.pdf`],
      ['a way out of the folder', `../${SRC_PDF}.pdf`],
      ['an absolute path', `C:\\Projects\\${SRC_PDF}.pdf`],
      ['a dot', '.'],
      ['two dots', '..'],
      ['empty', ''],
      ['a number', 7],
      ['null', null],
      ['an array', [`${SRC_PDF}.pdf`]],
    ])('refuses %s', (_what, value) => {
      expectInvalidAt(withValue(`${S}.file`, value), `${S}.file`);
    });

    it('accepts <id>.pdf, <id>.png, <id>.jpg and <id>.tif for their kinds only', () => {
      const kinds = ['pdf', 'image', 'tiff'] as const;
      const allowed: Record<string, readonly string[]> = { pdf: ['pdf'], image: ['png', 'jpg'], tiff: ['tif'] };
      const sourceOfKind = { pdf: SRC_PDF, image: SRC_PNG, tiff: SRC_TIF } as const;
      for (const kind of kinds) {
        const id = sourceOfKind[kind];
        for (const ext of ['pdf', 'png', 'jpg', 'tif', 'jpeg', 'tiff', 'PNG', 'JPG', 'TIF', 'bmp', 'gif']) {
          const file = withValue(`doc.sources.${id}.file`, `${id}.${ext}`);
          if (allowed[kind]?.includes(ext)) expectValid(file);
          else expectInvalidAt(file, `doc.sources.${id}.file`);
        }
      }
      // the fixture holds one of each accepted pair
      const { sources } = validFile().doc;
      expect(Object.values(sources).map((s) => `${s.kind}:${s.file.slice(13)}`).sort()).toEqual([
        'image:jpg', 'image:png', 'pdf:pdf', 'tiff:tif',
      ]);
    });

    it('a kind changed under a right name makes the name wrong: the name is reported, the later place', () => {
      expectInvalidAt(withValue(`${S}.kind`, 'image'), `${S}.file`);
      expectInvalidAt(withValue(`doc.sources.${SRC_PNG}.kind`, 'tiff'), `doc.sources.${SRC_PNG}.file`);
    });
  });

  it('accepts a source without sheets, a byte length of 0 and an empty original name', () => {
    expectValid(withValue(`doc.sources.${UNUSED}`, { ...source(UNUSED, 'tiff', 'tif', 40, SHA_B), byteLength: 0, originalName: '' }));
  });
});

describe('INVALID: sheets (rule V4)', () => {
  const A = `doc.sheets.${SHEET_A}`; // the PDF page
  const B = `doc.sheets.${SHEET_B}`; // the PNG with tag 6
  const C = `doc.sheets.${SHEET_C}`; // the TIFF without a tag

  it.each([
    'id', 'name', 'source', 'raster', 'rotation', 'calibration', 'nextRunNumber',
    'source.sourceId', 'source.pageIndex',
    'raster.widthPx', 'raster.heightPx', 'raster.pxPerInch', 'raster.pxPerPoint',
    'raster.orientationTag', 'raster.orientationApplied', 'raster.pdfPage',
    'raster.pdfPage.view', 'raster.pdfPage.rotate', 'raster.pdfPage.userUnit',
  ])('%s is missing', (key) => {
    expectInvalidAt(without(`${A}.${key}`), `${A}.${key}`);
  });

  it.each(['raster.orientationTag', 'raster.orientationApplied', 'raster.pdfPage', 'nextRunNumber'])(
    '%s is missing on an image sheet too (a file from before the lock is not read)',
    (key) => {
      expectInvalidAt(without(`${B}.${key}`), `${B}.${key}`);
      expectInvalidAt(without(`${C}.${key}`), `${C}.${key}`);
    },
  );

  it.each(['extra', 'source.extra', 'raster.extra', 'raster.dpi', 'raster.pdfPage.extra', 'raster.pdfPage.cropBox'])(
    '%s is a property this version does not know',
    (key) => {
      expectInvalidAt(withValue(`${A}.${key}`, 1), `${A}.${key}`);
    },
  );

  it.each([
    ['doc.sheets.short', null],
    ['doc.sheets.Sheet A 0001', null],
    [`doc.sheets.${UNUSED}`, null],
    [`doc.sheets.${UNUSED}`, 'a sheet'],
    [`doc.sheets.${UNUSED}`, []],
    [`${A}.id`, UNUSED],
    [`${A}.id`, null],
    [`${A}.name`, ''],
    [`${A}.name`, '  '],
    [`${A}.name`, 101],
    [`${A}.name`, null],
    [`${A}.source`, null],
    [`${A}.source`, SRC_PDF],
    [`${A}.source`, [SRC_PDF, 2]],
    [`${A}.source.sourceId`, UNUSED],
    [`${A}.source.sourceId`, SHEET_A],
    [`${A}.source.sourceId`, 'toString'],
    [`${A}.source.sourceId`, '__proto__'],
    [`${A}.source.sourceId`, 5],
    [`${A}.source.sourceId`, null],
    [`${A}.source.pageIndex`, 3],
    [`${A}.source.pageIndex`, 99],
    [`${A}.source.pageIndex`, -1],
    [`${A}.source.pageIndex`, 1.5],
    [`${A}.source.pageIndex`, '2'],
    [`${A}.source.pageIndex`, null],
    [`${A}.source.pageIndex`, NaN],
    [`${B}.source.pageIndex`, 1],
    [`${A}.raster`, null],
    [`${A}.raster`, []],
    [`${A}.raster`, '14400x10800'],
    [`${A}.raster.widthPx`, 0],
    [`${A}.raster.widthPx`, -14400],
    [`${A}.raster.widthPx`, 14400.5],
    [`${A}.raster.widthPx`, 2 ** 53],
    [`${A}.raster.widthPx`, '14400'],
    [`${A}.raster.widthPx`, NaN],
    [`${A}.raster.widthPx`, Infinity],
    [`${A}.raster.heightPx`, 0],
    [`${A}.raster.heightPx`, -1],
    [`${A}.raster.heightPx`, 0.5],
    [`${A}.raster.heightPx`, null],
    [`${A}.raster.pxPerInch`, 0],
    [`${A}.raster.pxPerInch`, -300],
    [`${A}.raster.pxPerInch`, '300'],
    [`${A}.raster.pxPerInch`, false],
    [`${A}.raster.pxPerPoint`, 0],
    [`${A}.raster.pxPerPoint`, -1],
    [`${A}.raster.pxPerPoint`, '4'],
    [`${A}.rotation`, 45],
    [`${A}.rotation`, 360],
    [`${A}.rotation`, -90],
    [`${A}.rotation`, 1],
    [`${A}.rotation`, '90'],
    [`${A}.rotation`, null],
    [`${A}.rotation`, NaN],
    [`${A}.calibration`, 'uncalibrated'],
    [`${A}.calibration`, []],
    [`${A}.calibration`, 0],
    [`${A}.calibration`, false],
  ])('%s is %j', (path, value) => {
    expectInvalidAt(withValue(path, value), path);
  });

  it('a sheet stored under another id than its own is reported at its id (V1)', () => {
    const file = changed((f) => {
      loose(f.doc.sheets)[UNUSED] = { ...f.doc.sheets[SHEET_D], id: GONE };
      loose(f.doc).sheetOrder = [...f.doc.sheetOrder, UNUSED];
    });
    expectInvalidAt(file, `doc.sheets.${UNUSED}.id`);
  });

  it('a resolution or tag that is NaN or infinite is refused by the writer and by validateProjectDoc', () => {
    // JSON writes such a number as null, and null is a valid value of these three properties;
    // so the value can only be met in memory, and there it is refused before anything is written.
    for (const bad of [NaN, Infinity, -Infinity]) {
      expectInvalidAt(withValue(`${A}.raster.pxPerInch`, bad), `${A}.raster.pxPerInch`, 'not through the reader');
      expectInvalidAt(withValue(`${B}.raster.pxPerInch`, bad), `${B}.raster.pxPerInch`, 'not through the reader');
      expectInvalidAt(withValue(`${A}.raster.pxPerPoint`, bad), `${A}.raster.pxPerPoint`, 'not through the reader');
      expectInvalidAt(withValue(`${B}.raster.orientationTag`, bad), `${B}.raster.orientationTag`, 'not through the reader');
    }
  });

  it('accepts a resolution that is not known', () => {
    expectValid(withValue(`${B}.raster.pxPerInch`, null));
    // a PDF page always has both, but the validator does not tie pxPerInch to pxPerPoint
    expectValid(withValue(`${B}.raster.pxPerInch`, 1e-3));
  });

  describe('the orientation tag (C84)', () => {
    it.each([
      ['a fraction', 1.5],
      ['a negative number', -1],
      ['a small negative fraction', -0.5],
      ['one above 65535', 65536],
      ['a string', '6'],
      ['true', true],
      ['an array', [6]],
      ['an object', { value: 6 }],
    ])('refuses %s', (_what, value) => {
      expectInvalidAt(withValue(`${B}.raster.orientationTag`, value), `${B}.raster.orientationTag`);
    });

    it('accepts null and every integer from 0 to 65535: what was found is recorded, also outside 1 to 8', () => {
      for (const value of [null, 0, 1, 6, 8, 9, 255, 65535]) {
        expectValid(withValue(`${B}.raster.orientationTag`, value));
      }
    });
  });

  describe('orientationApplied (C84)', () => {
    it.each([true, null, 0, 'false', 1, [], {}])('refuses %j: it is exactly false', (value) => {
      expectInvalidAt(withValue(`${B}.raster.orientationApplied`, value), `${B}.raster.orientationApplied`);
      expectInvalidAt(withValue(`${A}.raster.orientationApplied`, value), `${A}.raster.orientationApplied`);
    });
  });

  describe('pdfPage (C84)', () => {
    const P = `${A}.raster.pdfPage`;

    it.each([
      [P, 'page'],
      [P, [0, 0, 1728, 1296]],
      [P, 1],
      [P, false],
      [`${P}.view`, null],
      [`${P}.view`, '0 0 1728 1296'],
      [`${P}.view`, { 0: 0, 1: 0, 2: 1728, 3: 1296 }],
      [`${P}.view`, []],
      [`${P}.view`, [0, 0, 1728]],
      [`${P}.view`, [0, 0, 1728, 1296, 0]],
      [`${P}.rotate`, 45],
      [`${P}.rotate`, 360],
      [`${P}.rotate`, -90],
      [`${P}.rotate`, '90'],
      [`${P}.rotate`, null],
      [`${P}.rotate`, NaN],
      [`${P}.userUnit`, 0],
      [`${P}.userUnit`, -1],
      [`${P}.userUnit`, '2'],
      [`${P}.userUnit`, null],
      [`${P}.userUnit`, NaN],
      [`${P}.userUnit`, Infinity],
    ])('%s is %j', (path, value) => {
      expectInvalidAt(withValue(path, value), path);
    });

    it('a view entry that is not a finite number is reported at its index', () => {
      expectInvalidAt(withValue(`${P}.view`, [0, 0, NaN, 1296]), `${P}.view.2`);
      expectInvalidAt(withValue(`${P}.view`, [Infinity, 0, 1728, 1296]), `${P}.view.0`);
      expectInvalidAt(withValue(`${P}.view`, [0, 0, 1728, -Infinity]), `${P}.view.3`);
      expectInvalidAt(withValue(`${P}.view`, [0, '0', 1728, 1296]), `${P}.view.1`);
      expectInvalidAt(withValue(`${P}.view`, [0, 0, 1728, null]), `${P}.view.3`);
      expectInvalidAt(withValue(`${P}.view`, [[0], 0, 1728, 1296]), `${P}.view.0`);
    });

    it('a hole in the view is an entry that is undefined, reported at its index (C104)', () => {
      for (const index of [0, 1, 2, 3]) {
        const view: unknown[] = [0, 0, 1728, 1296];
        delete view[index];
        expect(view).toHaveLength(4);
        expectInvalidAt(withValue(`${P}.view`, view), `${P}.view.${index}`);
      }
      expectInvalidAt(withValue(`${P}.view`, new Array<number>(4)), `${P}.view.0`);
      // an entry that is undefined is the same thing, said openly
      const stated = withValue(`${P}.view`, [0, 0, undefined, 1296]);
      expectInvalidAt(stated, `${P}.view.2`);
      // the length is still looked at first: three numbers and a hole beyond them are five entries
      const long: unknown[] = [0, 0, 1728, 1296];
      long.length = 5;
      expectInvalidAt(withValue(`${P}.view`, long), `${P}.view`);
    });

    it('accepts any four finite numbers as the view, every quarter turn and any positive user unit', () => {
      expectValid(withValue(`${P}.view`, [-36.5, 1e-3, 3456.25, -1e6]));
      expectValid(withValue(`${P}.view`, [0, 0, 0, 0]));
      for (const rotate of [0, 90, 180, 270]) expectValid(withValue(`${P}.rotate`, rotate));
      for (const userUnit of [1, 2, 0.5, 1e-6, 1e6]) expectValid(withValue(`${P}.userUnit`, userUnit));
    });

    it('pdfPage set while pxPerPoint is null is reported at pdfPage', () => {
      const page = { view: [0, 0, 612, 792], rotate: 0, userUnit: 1 };
      // the TIFF sheet: no orientation tag, so this is the only problem
      expectInvalidAt(withValue(`${C}.raster.pdfPage`, page), `${C}.raster.pdfPage`);
      // the PDF sheet with its pxPerPoint taken away
      expectInvalidAt(withValue(`${A}.raster.pxPerPoint`, null), `${A}.raster.pdfPage`);
    });

    it('pdfPage null while pxPerPoint is set is reported at pdfPage', () => {
      expectInvalidAt(withValue(`${A}.raster.pdfPage`, null), `${A}.raster.pdfPage`);
      expectInvalidAt(withValue(`${C}.raster.pxPerPoint`, 4), `${C}.raster.pdfPage`);
    });

    it('an orientation tag on a PDF page is reported at pdfPage', () => {
      expectInvalidAt(withValue(`${A}.raster.orientationTag`, 1), `${A}.raster.pdfPage`);
      expectInvalidAt(withValue(`${A}.raster.orientationTag`, 0), `${A}.raster.pdfPage`);
    });
  });

  describe('the ties of a raster to its source (C103)', () => {
    // Settled before version 1 froze: a sheet of a PDF source is a PDF page (pxPerPoint given), a sheet
    // of an image or TIFF source is not, and a PDF page's pxPerInch is exactly 72 x pxPerPoint, which is
    // what the import writes (ARCHITECTURE 8.4). Reported at the raster field that breaks the tie.
    it('the raster is tied to the kind of its source', () => {
      const pdfShaped = validFile().doc.sheets[SHEET_A]?.raster;
      const imageShaped = validFile().doc.sheets[SHEET_B]?.raster;
      // an image-shaped raster on a sheet of the PDF, a PDF-shaped raster on sheets of the PNG and the TIFF
      expectInvalidAt(withValue(`${A}.raster`, imageShaped), `${A}.raster.pxPerPoint`);
      expectInvalidAt(withValue(`${B}.raster`, pdfShaped), `${B}.raster.pxPerPoint`);
      expectInvalidAt(withValue(`${C}.raster`, pdfShaped), `${C}.raster.pxPerPoint`);
    });

    it('a PDF page has pxPerInch, exactly 72 x pxPerPoint', () => {
      expectInvalidAt(withValue(`${A}.raster.pxPerInch`, 150), `${A}.raster.pxPerInch`); // pxPerPoint stays 300 / 72
      expectInvalidAt(withValue(`${A}.raster.pxPerInch`, null), `${A}.raster.pxPerInch`);
      expectInvalidAt(withValue(`${A}.raster.pxPerPoint`, 1), `${A}.raster.pxPerInch`); // pxPerInch stays 300
      expectInvalidAt(withValue(`${A}.raster.pxPerInch`, 300.00000000000006), `${A}.raster.pxPerInch`); // compared exactly
      // Both changed together, the tie holds.
      const raster = { ...validFile().doc.sheets[SHEET_A]?.raster, pxPerPoint: 2, pxPerInch: 144 };
      expectValid(withValue(`${A}.raster`, raster));
    });

    it('an image or TIFF sheet may have any pxPerInch, or none', () => {
      expectValid(withValue(`${B}.raster.pxPerInch`, null));
      expectValid(withValue(`${B}.raster.pxPerInch`, 72));
      expectValid(withValue(`${C}.raster.pxPerInch`, 333.3));
    });
  });

  describe('nextRunNumber (C85)', () => {
    it.each([
      ['zero', 0],
      ['negative', -1],
      ['a fraction', 4.5],
      ['a string', '4'],
      ['null', null],
      ['NaN', NaN],
      ['Infinity', Infinity],
      ['above the safe integers', 2 ** 53],
      ['an array', [4]],
    ])('refuses %s', (_what, value) => {
      expectInvalidAt(withValue(`${A}.nextRunNumber`, value), `${A}.nextRunNumber`);
      expectInvalidAt(withValue(`${C}.nextRunNumber`, value), `${C}.nextRunNumber`);
    });

    it('accepts a counter above every run number: deleted runs leave gaps', () => {
      expectValid(withValue(`${A}.nextRunNumber`, 1000));
      expectValid(withValue(`${C}.nextRunNumber`, 7)); // a sheet whose runs were all deleted
      expectValid(withValue(`${A}.nextRunNumber`, Number.MAX_SAFE_INTEGER));
    });
  });
});

describe('INVALID: calibrations (rule V5)', () => {
  const K = `doc.sheets.${SHEET_A}.calibration`; // sheet of 14400 x 10800 px

  it.each(['a', 'b', 'aZoom', 'bZoom', 'distanceFt', 'enteredText', 'calibratedAt', 'a.x', 'a.y', 'b.x', 'b.y'])(
    '%s is missing',
    (key) => {
      expectInvalidAt(without(`${K}.${key}`), `${K}.${key}`);
    },
  );

  it.each(['extra', 'feetPerPixel', 'a.extra', 'a.id', 'b.z'])('%s is a property this version does not know', (key) => {
    expectInvalidAt(withValue(`${K}.${key}`, 1), `${K}.${key}`);
  });

  it.each([
    [`${K}.a`, null],
    [`${K}.a`, [100, 200]],
    [`${K}.a`, '100,200'],
    [`${K}.b`, null],
    [`${K}.b`, 7],
    [`${K}.a.x`, NaN],
    [`${K}.a.x`, '100'],
    [`${K}.a.y`, Infinity],
    [`${K}.a.y`, null],
    [`${K}.b.x`, -Infinity],
    [`${K}.b.y`, NaN],
    [`${K}.b.y`, true],
    [`${K}.distanceFt`, 0],
    [`${K}.distanceFt`, -80],
    [`${K}.distanceFt`, NaN],
    [`${K}.distanceFt`, Infinity],
    [`${K}.distanceFt`, '80'],
    [`${K}.distanceFt`, null],
    [`${K}.enteredText`, 80],
    [`${K}.enteredText`, null],
    [`${K}.calibratedAt`, 'now'],
    [`${K}.calibratedAt`, '2026-12-18T09:30:15.25Z'],
    [`${K}.calibratedAt`, null],
  ])('%s is %j', (path, value) => {
    expectInvalidAt(withValue(path, value), path);
  });

  describe('the zooms (C83)', () => {
    it.each([
      ['zero', 0],
      ['negative', -1],
      ['a tiny negative', -1e-300],
      ['NaN', NaN],
      ['Infinity', Infinity],
      ['-Infinity', -Infinity],
      ['a string', '2'],
      ['null', null],
      ['true', true],
      ['an array', [2]],
    ])('refuses aZoom or bZoom that is %s', (_what, value) => {
      expectInvalidAt(withValue(`${K}.aZoom`, value), `${K}.aZoom`);
      expectInvalidAt(withValue(`${K}.bZoom`, value), `${K}.bZoom`);
    });

    it('refuses a calibration from before the lock, without zooms', () => {
      expectInvalidAt(without(`${K}.aZoom`), `${K}.aZoom`);
      expectInvalidAt(without(`${K}.bZoom`), `${K}.bZoom`);
      const file = changed((f) => {
        const cal = loose(f.doc.sheets[SHEET_A]?.calibration);
        delete cal.aZoom;
        delete cal.bZoom;
      });
      expectInvalidAt(file, `${K}.aZoom`);
    });

    it('accepts any finite zoom above 0, also outside what the view allows', () => {
      for (const zoom of [1e-9, 0.125, 1, 16, 1e9, Number.MIN_VALUE, Number.MAX_VALUE]) {
        expectValid(withValue(`${K}.aZoom`, zoom));
        expectValid(withValue(`${K}.bZoom`, zoom));
      }
    });
  });

  it('a point more than 1 px outside the sheet is reported at the point', () => {
    expectInvalidAt(withValue(`${K}.a`, { x: -1.001, y: 200 }), `${K}.a`);
    expectInvalidAt(withValue(`${K}.a`, { x: 100, y: -1.5 }), `${K}.a`);
    expectInvalidAt(withValue(`${K}.a`, { x: 14401.001, y: 200 }), `${K}.a`);
    expectInvalidAt(withValue(`${K}.b`, { x: 1100, y: 10801.001 }), `${K}.b`);
    expectInvalidAt(withValue(`${K}.b`, { x: 1e9, y: 200 }), `${K}.b`);
    expectInvalidAt(withValue(`${K}.b.x`, -2), `${K}.b`);
  });

  it('accepts points exactly 1 px outside the sheet', () => {
    expectValid(withValue(`${K}.a`, { x: -1, y: -1 }));
    expectValid(withValue(`${K}.b`, { x: 14401, y: 10801 }));
  });

  it('points closer than 1 px are reported at the calibration', () => {
    expectInvalidAt(withValue(`${K}.b`, { x: 100, y: 200 }), K);
    expectInvalidAt(withValue(`${K}.b`, { x: 100.999, y: 200 }), K);
    expectInvalidAt(withValue(`${K}.b`, { x: 100.6, y: 200.6 }), K);
  });

  it('accepts points exactly 1 px apart', () => {
    expectValid(withValue(`${K}.b`, { x: 101, y: 200 }));
    expectValid(withValue(`${K}.b`, { x: 100, y: 199 }));
  });

  it('a scale that rounds to 0 is reported at the calibration', () => {
    // 5e-324 ft over 1,000 px is below the smallest double
    expectInvalidAt(withValue(`${K}.distanceFt`, Number.MIN_VALUE), K);
  });

  it('accepts an empty entered text: it records what was typed and feeds nothing', () => {
    expectValid(withValue(`${K}.enteredText`, ''));
    expectValid(withValue(`${K}.enteredText`, 'eighty feet'));
  });
});

describe('INVALID: runs (rule V7)', () => {
  const R = `doc.runs.${RUN_1}`; // on SHEET_A, number 1, three vertices

  it.each(['id', 'sheetId', 'number', 'vertices', 'props', 'vertices.0.id', 'vertices.1.x', 'vertices.2.y'])(
    '%s is missing',
    (key) => {
      expectInvalidAt(without(`${R}.${key}`), `${R}.${key}`);
    },
  );

  it.each(['extra', 'lengthFt', 'name', 'vertices.0.extra', 'vertices.1.z', 'vertices.2.connection'])(
    '%s is a property this version does not know',
    (key) => {
      expectInvalidAt(withValue(`${R}.${key}`, 1), `${R}.${key}`);
    },
  );

  it('a stored length is refused like any unknown property: lengths are derived, never stored', () => {
    expectInvalidAt(withValue(`${R}.lengthFt`, 40), `${R}.lengthFt`);
    expectInvalidAt(withValue(`doc.sheets.${SHEET_A}.totalFt`, 40), `doc.sheets.${SHEET_A}.totalFt`);
  });

  it.each([
    ['doc.runs.short', null],
    ['doc.runs.Run-10000001', null],
    [`doc.runs.${UNUSED}`, null],
    [`doc.runs.${UNUSED}`, 'a run'],
    [`doc.runs.${UNUSED}`, []],
    [`${R}.id`, UNUSED],
    [`${R}.id`, null],
    [`${R}.sheetId`, UNUSED],
    [`${R}.sheetId`, SRC_PDF],
    [`${R}.sheetId`, 'constructor'],
    [`${R}.sheetId`, 7],
    [`${R}.sheetId`, null],
    [`${R}.sheetId`, SHEET_C], // exists, but has no scale
    [`${R}.sheetId`, SHEET_D],
    [`${R}.vertices`, null],
    [`${R}.vertices`, {}],
    [`${R}.vertices`, 'vertices'],
    [`${R}.vertices`, []],
    [`${R}.vertices`, [{ id: V(1), x: 10, y: 10 }]],
    [`${R}.vertices.1`, null],
    [`${R}.vertices.1`, [310, 410]],
    [`${R}.vertices.0`, V(1)],
    [`${R}.vertices.2`, 7],
    [`${R}.vertices.0.id`, 'short'],
    [`${R}.vertices.0.id`, 'Vtx00000000!'],
    [`${R}.vertices.0.id`, 1],
    [`${R}.vertices.0.id`, null],
    [`${R}.vertices.0.x`, NaN],
    [`${R}.vertices.0.x`, Infinity],
    [`${R}.vertices.0.x`, '10'],
    [`${R}.vertices.1.x`, null],
    [`${R}.vertices.1.y`, -Infinity],
    [`${R}.vertices.2.y`, NaN],
    [`${R}.vertices.2.y`, [10]],
    [`${R}.props`, {}],
    [`${R}.props`, { size: '2"' }],
    [`${R}.props`, 0],
    [`${R}.props`, ''],
    [`${R}.props`, false],
    [`${R}.props`, []],
  ])('%s is %j', (path, value) => {
    expectInvalidAt(withValue(path, value), path);
  });

  it('a run stored under another id than its own is reported at its id (V1)', () => {
    const file = changed((f) => {
      const runs = loose(f.doc.runs);
      runs[UNUSED] = { ...f.doc.runs[RUN_3], id: GONE };
      delete runs[RUN_3];
      loose(f.doc).runOrder = [RUN_2, UNUSED, RUN_1];
    });
    expectInvalidAt(file, `doc.runs.${UNUSED}.id`);
  });

  it('a run on a sheet whose scale is taken away is reported at its sheetId', () => {
    // doc.runs is walked in the order of the text: RUN_1 is the first run of SHEET_A
    expectInvalidAt(withValue(`doc.sheets.${SHEET_A}.calibration`, null), `doc.runs.${RUN_1}.sheetId`);
    expectInvalidAt(withValue(`doc.sheets.${SHEET_B}.calibration`, null), `doc.runs.${RUN_3}.sheetId`);
  });

  it('a hole in the vertices is an entry that is undefined, reported at its index (C104)', () => {
    for (const index of [0, 1, 2]) {
      const vertices: unknown[] = [{ id: V(1), x: 10, y: 10 }, { id: V(2), x: 310, y: 410 }, { id: V(3), x: 10, y: 10 }];
      delete vertices[index];
      expect(vertices).toHaveLength(3);
      expectInvalidAt(withValue(`${R}.vertices`, vertices), `${R}.vertices.${index}`);
    }
    // two vertices and a hole after them: three long, and the third is not there
    const padded: unknown[] = [{ id: V(1), x: 10, y: 10 }, { id: V(2), x: 310, y: 410 }];
    padded.length = 3;
    expectInvalidAt(withValue(`${R}.vertices`, padded), `${R}.vertices.2`);
    // two holes are not two vertices
    expectInvalidAt(withValue(`${R}.vertices`, new Array<unknown>(2)), `${R}.vertices.0`);
  });

  it('two consecutive vertices closer than 1e-6 px are reported at the second', () => {
    expectInvalidAt(withValue(`${R}.vertices.1`, { id: V(2), x: 10, y: 10 }), `${R}.vertices.1`);
    expectInvalidAt(withValue(`${R}.vertices.2`, { id: V(3), x: 310, y: 410 }), `${R}.vertices.2`);
    expectInvalidAt(withValue(`${R}.vertices.2`, { id: V(3), x: 310 + 5e-7, y: 410 }), `${R}.vertices.2`);
    expectInvalidAt(withValue(`doc.runs.${RUN_3}.vertices.1.x`, 9.99e-7), `doc.runs.${RUN_3}.vertices.1`);
  });

  it('accepts a segment of exactly 1e-6 px, vertices far outside the sheet and a run of two vertices', () => {
    expectValid(withValue(`doc.runs.${RUN_3}.vertices.1.x`, 1e-6));
    expectValid(withValue(`${R}.vertices.1`, { id: V(2), x: -1e12, y: 1e12 }));
    expectValid(withValue(`${R}.vertices`, [{ id: V(1), x: 0, y: 0 }, { id: V(2), x: 0, y: 1 }]));
  });

  describe('run numbers (C85)', () => {
    it.each([
      ['zero', 0],
      ['negative', -1],
      ['a fraction', 1.5],
      ['a string', '1'],
      ['null', null],
      ['NaN', NaN],
      ['Infinity', Infinity],
      ['above the safe integers', 2 ** 53],
      ['true', true],
    ])('refuses a number that is %s', (_what, value) => {
      expectInvalidAt(withValue(`${R}.number`, value), `${R}.number`);
    });

    it('refuses a run without a number: a file from before the lock is not read', () => {
      expectInvalidAt(without(`${R}.number`), `${R}.number`);
      expectInvalidAt(without(`doc.runs.${RUN_3}.number`), `doc.runs.${RUN_3}.number`);
    });

    it('refuses a number at or above the nextRunNumber of its sheet', () => {
      // SHEET_A has nextRunNumber 4, SHEET_B has 2
      expectInvalidAt(withValue(`${R}.number`, 4), `${R}.number`);
      expectInvalidAt(withValue(`${R}.number`, 5), `${R}.number`);
      expectInvalidAt(withValue(`${R}.number`, Number.MAX_SAFE_INTEGER), `${R}.number`);
      expectInvalidAt(withValue(`doc.runs.${RUN_3}.number`, 2), `doc.runs.${RUN_3}.number`);
      // the counter lowered under the runs: the run is the later place
      expectInvalidAt(withValue(`doc.sheets.${SHEET_A}.nextRunNumber`, 3), `doc.runs.${RUN_2}.number`);
      expectInvalidAt(withValue(`doc.sheets.${SHEET_A}.nextRunNumber`, 1), `doc.runs.${RUN_1}.number`);
      expectInvalidAt(withValue(`doc.sheets.${SHEET_B}.nextRunNumber`, 1), `doc.runs.${RUN_3}.number`);
    });

    it('refuses two runs of one sheet with the same number, at the one later in the text', () => {
      // RUN_1 (number 1) and RUN_2 (number 3) are on SHEET_A; RUN_1 comes first in doc.runs
      expectInvalidAt(withValue(`doc.runs.${RUN_2}.number`, 1), `doc.runs.${RUN_2}.number`);
      expectInvalidAt(withValue(`${R}.number`, 3), `doc.runs.${RUN_2}.number`);
      // the order of the text decides, not runOrder: with RUN_2 written first, RUN_1 is the later one
      const file = changed((f) => {
        const { [RUN_1]: run1, [RUN_2]: run2, [RUN_3]: run3 } = f.doc.runs;
        loose(f.doc).runs = { [RUN_2]: { ...run2, number: 1 }, [RUN_3]: run3, [RUN_1]: run1 };
      });
      expectInvalidAt(file, `${R}.number`);
    });

    it('accepts the same number on two sheets, gaps, and any order of numbers', () => {
      expectValid(validFile()); // RUN_1 on SHEET_A and RUN_3 on SHEET_B are both number 1
      expectValid(withValue(`${R}.number`, 2));
      expectValid(changed((f) => {
        loose(f.doc.runs[RUN_1]).number = 3;
        loose(f.doc.runs[RUN_2]).number = 1;
      }));
    });
  });
});

describe('the order of the walk (C77)', () => {
  it('reports the first problem met: known properties in interface order, each completely, then unknown ones', () => {
    // info comes before sources, sources before sheets, sheets before runs
    const two = changed((f) => {
      loose(f.doc.info).name = '';
      loose(f.doc.runs[RUN_1]).props = {};
    });
    expectInvalidAt(two, 'doc.info.name');
    const three = changed((f) => {
      loose(f.doc.sheets[SHEET_A]).rotation = 45;
      loose(f.doc.sources[SRC_PDF]).pageCount = 0;
      loose(f.doc).extra = 1;
    });
    expectInvalidAt(three, `doc.sources.${SRC_PDF}.pageCount`);
    // within a source: file before sha256
    const four = changed((f) => {
      loose(f.doc.sources[SRC_PDF]).sha256 = 'x';
      loose(f.doc.sources[SRC_PDF]).file = 'x.pdf';
    });
    expectInvalidAt(four, `doc.sources.${SRC_PDF}.file`);
    // within a calibration: a, b, aZoom, bZoom, distanceFt
    const five = changed((f) => {
      const cal = loose(f.doc.sheets[SHEET_A]?.calibration);
      cal.distanceFt = 0;
      cal.bZoom = 0;
    });
    expectInvalidAt(five, `doc.sheets.${SHEET_A}.calibration.bZoom`);
    // within a run: number before vertices
    const six = changed((f) => {
      loose(f.doc.runs[RUN_1]).vertices = [];
      loose(f.doc.runs[RUN_1]).number = 0;
    });
    expectInvalidAt(six, `doc.runs.${RUN_1}.number`);
    // the document before the view; an unknown property of the file last
    const seven = changed((f) => {
      loose(f).extra = 1;
      loose(f.view).currentSheetId = 'bad';
      loose(f.doc).runOrder = [];
    });
    expectInvalidAt(seven, 'doc.runOrder');
  });

  it('map entries are walked in the order of the text', () => {
    const file = changed((f) => {
      loose(f.doc.sources[SRC_TIF]).pageCount = 0; // third in the text, last by id
      loose(f.doc.sources[SRC_JPG]).pageCount = 0; // fourth in the text, first by id
    });
    expectInvalidAt(file, `doc.sources.${SRC_TIF}.pageCount`);
  });
});

describe('validateProjectDoc (C87)', () => {
  it('accepts a valid document', () => {
    expect(validateProjectDoc(validFile().doc)).toStrictEqual({ ok: true });
    expect(validateProjectDoc(newProjectDoc({ name: 'A' }, () => DOC, T0))).toStrictEqual({ ok: true });
  });

  it('accepts a frozen document, and neither modifies, freezes nor keeps what it is given', () => {
    const frozen = deepFreeze(validFile().doc);
    expect(validateProjectDoc(frozen)).toEqual({ ok: true });

    const doc = validFile().doc;
    expect(validateProjectDoc(doc)).toEqual({ ok: true });
    expect(doc).toStrictEqual(validFile().doc);
    expect(Object.isFrozen(doc)).toBe(false);
    expect(Object.isFrozen(doc.runs[RUN_1]?.vertices)).toBe(false);
    expect(Object.keys(doc.sources)).toEqual([SRC_PDF, SRC_PNG, SRC_TIF, SRC_JPG]); // not reordered
  });

  it('reports a value that is not an object at the path doc', () => {
    for (const value of [undefined, null, 'doc', 42, true, [], [validFile().doc], () => validFile().doc]) {
      const verdict = validateProjectDoc(value);
      expect(verdict.ok).toBe(false);
      if (verdict.ok) continue;
      expect(verdict.path).toBe('doc');
      expect(verdict.problem.length).toBeGreaterThan(0);
      expect(Object.keys(verdict)).toEqual(['ok', 'path', 'problem']);
    }
  });

  it('gives the documented example', () => {
    const doc = { ...validFile().doc, runOrder: [] };
    const verdict = validateProjectDoc(doc);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.path).toBe('doc.runOrder');
    expect(validateProjectDoc(null)).toEqual({ ok: false, path: 'doc', problem: 'must be an object, is null' });
  });

  it('does not look at anything of a file but its document', () => {
    // a whole file is not a document
    const verdict = validateProjectDoc(validFile());
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.path).toBe('doc.id');
  });

  it('a -0 is not a problem (C9)', () => {
    const file = changed((f) => {
      loose(f.doc.runs[RUN_1]?.vertices[0]).x = -0;
      loose(f.doc.sheets[SHEET_B]?.calibration?.a).y = -0;
      loose(f.doc.sheets[SHEET_B]).rotation = -0;
    });
    expect(validateProjectDoc(file.doc)).toEqual({ ok: true });
    expect(Object.is(file.doc.runs[RUN_1]?.vertices[0]?.x, -0)).toBe(true); // and it is left as it was
  });

  it('never throws, whatever it is given', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const verdict = validateProjectDoc(value);
        expect(typeof verdict.ok).toBe('boolean');
        if (!verdict.ok) {
          expect(verdict.path === 'doc' || verdict.path.startsWith('doc.')).toBe(true);
          expect(verdict.problem.length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('agrees with the reader and the writer on a valid document with any one value replaced', () => {
    // every path of the document; at each, a replacement value of another kind
    const paths: string[] = [];
    const collect = (value: unknown, path: string): void => {
      paths.push(path);
      if (typeof value === 'object' && value !== null) {
        for (const [key, child] of Object.entries(value)) collect(child, `${path}.${key}`);
      }
    };
    for (const [key, child] of Object.entries(validFile().doc)) collect(child, `doc.${key}`);
    expect(paths.length).toBeGreaterThan(150);

    const replacements = [null, 0, -1, 1.5, 'x', '', true, [], {}, 1e308, 45, 'Ab3xK9mQ2pLw'];
    let refused = 0;
    let accepted = 0;
    for (const path of paths) {
      for (const replacement of replacements) {
        const file = withValue(path, replacement);
        const verdict = validateProjectDoc(file.doc);
        const parsed = parseProjectFile(JSON.stringify(file));
        const writerError = ((): CoreError | null => {
          try {
            serializeProjectFile(file);
            return null;
          } catch (error) {
            if (error instanceof CoreError) return error;
            throw error;
          }
        })();
        expect(parsed.ok, `${path} = ${JSON.stringify(replacement)}`).toBe(verdict.ok);
        expect(writerError === null, `${path} = ${JSON.stringify(replacement)}`).toBe(verdict.ok);
        if (verdict.ok) {
          accepted += 1;
          continue;
        }
        refused += 1;
        if (parsed.ok || writerError === null) continue;
        expect(parsed.code).toBe('INVALID');
        expect(parsed.message).toBe(`${verdict.path}: ${verdict.problem}`);
        expect(writerError.code).toBe('INVALID_PROJECT_FILE');
        expect(writerError.message).toBe(`${verdict.path}: ${verdict.problem}`);
      }
    }
    // most replacements break the document; some are harmless (a text for a text, 0 for a coordinate ...)
    expect(refused).toBeGreaterThan(1500);
    expect(accepted).toBeGreaterThan(50);
  });

  it('agrees with the reader and the writer on a valid document with any one property removed', () => {
    const paths: string[] = [];
    const collect = (value: unknown, path: string): void => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return;
      for (const [key, child] of Object.entries(value)) {
        paths.push(`${path}.${key}`);
        collect(child, `${path}.${key}`);
        if (Array.isArray(child)) child.forEach((entry, index) => collect(entry, `${path}.${key}.${index}`));
      }
    };
    collect(validFile().doc, 'doc');
    for (const path of paths) {
      const file = without(path);
      const verdict = validateProjectDoc(file.doc);
      const parsed = parseProjectFile(JSON.stringify(file));
      expect(parsed.ok, path).toBe(verdict.ok);
      if (!verdict.ok && !parsed.ok) expect(parsed.message).toBe(`${verdict.path}: ${verdict.problem}`);
      // a property of an object is required: removing it is reported exactly there. A map entry is
      // not a property: removing one is either harmless or breaks a reference somewhere else.
      const isMapEntry = /^doc\.(sources|sheets|runs)\.[0-9A-Za-z]{12}$/.test(path);
      if (!isMapEntry) {
        expect(verdict.ok, path).toBe(false);
        if (!verdict.ok) expect(verdict.path).toBe(path);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Damaged input: the reader refuses, it never throws and never guesses
// ---------------------------------------------------------------------------

describe('damaged input', () => {
  const text = serializeProjectFile(validFile());

  it('every truncated copy of a valid file is NOT_JSON', () => {
    // the text ends with "}\n": cut anywhere before the closing brace and it is no longer JSON
    for (let length = 0; length < text.length - 1; length++) {
      const result = parseProjectFile(text.slice(0, length));
      if (result.ok || result.code !== 'NOT_JSON') {
        throw new Error(`a text cut to ${length} of ${text.length} characters gave ${result.ok ? 'ok' : result.code}`);
      }
    }
    expect(parseProjectFile(text.slice(0, text.length - 1)).ok).toBe(true); // only the line feed is gone
  });

  it('a file cut off and padded with NUL bytes, as a failed write can leave it, is NOT_JSON', () => {
    const half = text.slice(0, Math.floor(text.length / 2));
    expectRefused(parseProjectFile(half + '\u0000'.repeat(text.length - half.length)), 'NOT_JSON');
    expectRefused(parseProjectFile('\u0000'.repeat(4096)), 'NOT_JSON');
    expectRefused(parseProjectFile(`${text}\u0000`), 'NOT_JSON');
  });

  it('a file with one character deleted, replaced or inserted is refused or read as a valid file, never thrown on', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: text.length - 1 }),
        fc.constantFrom('delete', 'replace', 'insert'),
        fc.constantFrom('0', '9', '-', '.', 'e', '"', '\\', '{', '}', '[', ']', ',', ':', ' ', 'x', 'n', '\u0000', '\uFEFF', '\uD83D'),
        (position, how, character) => {
          const damaged =
            how === 'delete'
              ? text.slice(0, position) + text.slice(position + 1)
              : how === 'replace'
                ? text.slice(0, position) + character + text.slice(position + 1)
                : text.slice(0, position) + character + text.slice(position);
          const result = parseProjectFile(damaged);
          if (result.ok) {
            // what is accepted is a valid file: it can be written again and read back the same
            expect(validateProjectDoc(result.file.doc)).toEqual({ ok: true });
            const again = parseProjectFile(serializeProjectFile(result.file));
            expect(again.ok).toBe(true);
            if (again.ok) expect(again.file).toStrictEqual(result.file);
          } else {
            expect(['NOT_JSON', 'NOT_A_PROJECT', 'NEWER_VERSION', 'INVALID']).toContain(result.code);
            expect(result.message.length).toBeGreaterThan(0);
            // a damaged map key may itself hold a colon, so only the separator is looked for
            if (result.code === 'INVALID') expect(result.message).toMatch(/.: ./);
          }
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('damage that keeps the text JSON but breaks a rule names the place', () => {
    const cases: readonly (readonly [string, string, string])[] = [
      ['"byteLength": 123456,', '"byteLength": -123456,', `doc.sources.${SRC_JPG}.byteLength`],
      ['"widthPx": 14400,', '"widthPx": 144.5,', `doc.sheets.${SHEET_A}.raster.widthPx`],
      ['"userUnit": 2', '"userUnit": 0', `doc.sheets.${SHEET_A}.raster.pdfPage.userUnit`],
      ['"aZoom": 2,', '"aZoom": 0,', `doc.sheets.${SHEET_A}.calibration.aZoom`],
      ['"orientationApplied": false,', '"orientationApplied": true,', `doc.sheets.${SHEET_B}.raster.orientationApplied`],
      [`"sha256": "${SHA_D}"`, `"sha256": "${SHA_D.slice(1)}"`, `doc.sources.${SRC_JPG}.sha256`],
      [`"file": "${SRC_JPG}.jpg"`, `"file": "${SRC_JPG}.jpeg"`, `doc.sources.${SRC_JPG}.file`],
      ['"props": null', '"props": {}', `doc.runs.${RUN_2}.props`],
      ['"y": 1e-7', '"y": 1e999', `doc.runs.${RUN_2}.vertices.1.y`],
    ];
    for (const [find, replaceWith, path] of cases) {
      expect(text.includes(find), find).toBe(true);
      const message = expectRefused(parseProjectFile(text.replace(find, replaceWith)), 'INVALID');
      expect(message.startsWith(`${path}: `), message).toBe(true);
    }
  });

  it('a number too large for a double (1e999 reads as Infinity) is INVALID, not accepted', () => {
    const damaged = text.replace('"cx": 2500,', '"cx": 1e999,');
    expect(damaged).not.toBe(text);
    expect(expectRefused(parseProjectFile(damaged), 'INVALID').startsWith(`view.sheets.${SHEET_B}.cx: `)).toBe(true);
  });

  it('a property given twice is refused with its path, whichever of the two is the good one (C117)', () => {
    const twice = text.replace('"appVersion": "0.1.0",', '"appVersion": 7,\n  "appVersion": "0.1.0",');
    expect(JSON.parse(twice)).toStrictEqual(JSON.parse(text)); // JSON reads the last one and says nothing
    expect(expectRefused(parseProjectFile(twice), 'INVALID').startsWith('appVersion: ')).toBe(true);
    const twiceBad = text.replace('"appVersion": "0.1.0",', '"appVersion": "0.1.0",\n  "appVersion": 7,');
    expect(expectRefused(parseProjectFile(twiceBad), 'INVALID').startsWith('appVersion: ')).toBe(true);
    const twiceSame = text.replace('"appVersion": "0.1.0",', '"appVersion": "0.1.0",\n  "appVersion": "0.1.0",');
    expect(expectRefused(parseProjectFile(twiceSame), 'INVALID')).toMatch(/^appVersion: .*twice/);
  });

  it('the scan for a property given twice: paths, escapes, arrays, order (C117)', () => {
    const head = '{"format":"pipe-takeoff-project","schemaVersion":1,';
    const pathOf = (rest: string): string => {
      const message = expectRefused(parseProjectFile(head + rest), 'INVALID');
      return message.slice(0, message.indexOf(': '));
    };
    // the path leads through objects and arrays; an index counts the elements before
    expect(pathOf('"a":{"b":1,"b":2}}')).toBe('a.b');
    expect(pathOf('"a":[0,[1,2],{"k":1},{"k":1,"k":2}]}')).toBe('a.3.k');
    expect(pathOf('"a":[[{"k":[],"k":{}}]]}')).toBe('a.0.0.k');
    expect(pathOf('"a":{"b":{"c":{"d":null,"e":[],"d":null}}}}')).toBe('a.b.c.d');
    // the first one in the order of the text is reported
    expect(pathOf('"a":{"x":1,"x":2},"b":{"y":1,"y":2}}')).toBe('a.x');
    expect(pathOf('"a":{"x":1},"b":{"y":1,"y":2},"a":0}')).toBe('b.y');
    // three times is twice
    expect(pathOf('"a":1,"a":2,"a":3}')).toBe('a');
    // names are compared as the strings they stand for
    expect(pathOf('"a":{"k":1,"\\u006b":2}}')).toBe('a.k');
    expect(pathOf('"a":{"\\"":1,"\\u0022":2}}')).toBe('a."');
    expect(pathOf('"a":{"\\\\":1,"\\u005c":2}}')).toBe('a.\\');
    expect(pathOf('"a":{"":1,"":2}}')).toBe('a.');
    expect(pathOf('"a":{"__proto__":1,"__proto__":2}}')).toBe('a.__proto__');
    expect(pathOf('"a":{"constructor":1,"constructor":2}}')).toBe('a.constructor');
    // a name that only differs is another name
    for (const rest of ['"a":{"k":1,"K":2}}', '"a":{"k":1,"k ":2}}', '"a":{"1":1,"01":2}}', '"a":{"\\u00e9":1,"e\\u0301":2}}']) {
      expect(pathOf(rest)).not.toMatch(/^a\./); // refused for another reason: a is an unknown property
    }
    // strings that are values are not names, whatever they contain
    expect(pathOf('"a":["k","k"],"b":{"k":"k","v":"\\"k\\":1,\\"k\\":2","w":"\\\\"}}')).not.toMatch(/k$/);
    // white space between every two tokens
    expect(pathOf(' "a" : { "b" : 1 ,\n\t"b"\r\n: 2 } } ')).toBe('a.b');
    // the version: twice at the top is no version; twice further down is an ordinary duplicate
    expect(pathOf('"schemaVersion":1}')).toBe('schemaVersion');
    expect(pathOf('"doc":{"schemaVersion":1,"schemaVersion":1}}')).toBe('doc.schemaVersion');
    expect(parseProjectFile('{"format":"pipe-takeoff-project","schemaVersion":2,"schemaVersion":2}')).toMatchObject({ code: 'INVALID' });
    expect(parseProjectFile('{"format":"pipe-takeoff-project","schemaVersion":2,"doc":{"schemaVersion":2,"schemaVersion":2}}')).toMatchObject({
      code: 'NEWER_VERSION',
    });
    expect(parseProjectFile('{"format":"pipe-takeoff-project","schemaVersion":2,"a":1,"a":2}')).toMatchObject({ code: 'NEWER_VERSION' });
    // an invalid version is reported before a duplicate elsewhere
    expect(parseProjectFile('{"format":"pipe-takeoff-project","schemaVersion":"1","a":1,"a":2}')).toMatchObject({ code: 'INVALID' });
    expect(expectRefused(parseProjectFile('{"format":"pipe-takeoff-project","schemaVersion":"1","a":1,"a":2}'), 'INVALID')).toMatch(/^schemaVersion: /);
  });

  it('a property given twice is refused before any migration sees the file (C117)', () => {
    let called = 0;
    const step: Migration = {
      fromVersion: 0,
      migrate: (file) => {
        called += 1;
        return { ...file, schemaVersion: 1 };
      },
    };
    const old = text.replace('"schemaVersion": 1', '"schemaVersion": 0');
    expect(parseProjectFile(old, { migrations: [step] }).ok).toBe(true);
    expect(called).toBe(1);
    const twice = old.replace('"appVersion": "0.1.0",', '"appVersion": "0.1.0",\n  "appVersion": "0.1.0",');
    expect(expectRefused(parseProjectFile(twice, { migrations: [step] }), 'INVALID')).toMatch(/^appVersion: /);
    expect(called).toBe(1);
  });

  it('a text nested deeper than any call stack is scanned without one', () => {
    // JSON.parse itself decides whether such a text is JSON; whatever it says, nothing overflows here
    const depth = 200_000;
    const deep = `${'['.repeat(depth)}${']'.repeat(depth)}`;
    const result = parseProjectFile(`{"format":"pipe-takeoff-project","schemaVersion":1,"a":${deep},"b":{"k":1,"k":2}}`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(['NOT_JSON', 'INVALID']).toContain(result.code);
  });

  it('a __proto__ key in the text is an unknown property or a bad key, never a change to an object', () => {
    const inFile = text.replace('"format":', '"__proto__": {"appVersion": "9"},\n  "format":');
    expect(expectRefused(parseProjectFile(inFile), 'INVALID').startsWith('__proto__: ')).toBe(true);
    const inSheets = text.replace('"sheets": {', '"sheets": {\n      "__proto__": {},');
    expect(expectRefused(parseProjectFile(inSheets), 'INVALID').startsWith('doc.sheets.__proto__: ')).toBe(true);
    expect(({} as Loose).appVersion).toBeUndefined();
  });

  it('never throws for any string, and any JSON value that is not a project is refused', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fc.json()), (anyText) => {
        const result = parseProjectFile(anyText);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.message.length).toBeGreaterThan(0);
      }),
      { numRuns: 1000 },
    );
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const result = parseProjectFile(JSON.stringify(value));
        expect(result.ok).toBe(false);
        if (!result.ok) expect(['NOT_A_PROJECT', 'INVALID', 'NEWER_VERSION']).toContain(result.code);
      }),
      { numRuns: 500 },
    );
  });

  it('a project-shaped object with random content is refused with a path, never thrown on', () => {
    fc.assert(
      fc.property(fc.dictionary(fc.constantFrom('appVersion', 'savedAt', 'doc', 'view', 'extra'), fc.jsonValue()), (rest) => {
        const result = parseProjectFile(JSON.stringify({ ...rest, format: 'pipe-takeoff-project', schemaVersion: 1 }));
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.code).toBe('INVALID');
          expect(result.message).toMatch(/^[^:]+: ./);
        }
      }),
      { numRuns: 500 },
    );
  });
});
