// Black-box tests of src/core/projectFile.ts, written from the contract only
// (docs/core-notes.md "projectFile.ts", clarifications C47, C48, C72 to C81,
// C83 to C85 and C87, the rules V1 to V10 of model.ts and F1 to F5 of
// projectFile.ts, and the TSDoc of the four functions).
//
// A problem in a file is checked three ways at once, because the contract
// says the reader, the writer and the document check share one definition
// and "can never disagree": parseProjectFile must answer INVALID with the
// documented path, serializeProjectFile must refuse to write the same file
// with the same path, and validateProjectDoc must name the same path. Only
// the path and the separator ": " are checked; the wording after it is free.
//
// The text handed to the reader is made with JSON.stringify, never with the
// writer under test, and the text expected from the writer is written out by
// hand or built by a second, independent ordering of the properties.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  PROJECT_FILE_FORMAT,
  migrations,
  newProjectDoc,
  parseProjectFile,
  serializeProjectFile,
  validateProjectDoc,
} from '../../../src/core/index';
import type { Migration, ProjectDoc, ProjectFile } from '../../../src/core/index';
import { docArb, fileArb } from './docModel';
import type { MutableDoc, MutableFile } from './helpers';
import {
  ID,
  SHA_A,
  SHA_C,
  T_CALIBRATED,
  T_CREATED,
  T_IMPORTED,
  T_SAVED,
  baseDoc,
  clone,
  deepFreeze,
  emptyDoc,
  expectCoreError,
  expectNothingFrozen,
  expectSameData,
  fileOf,
  imageRaster,
  mkId,
  pdfRaster,
} from './helpers';

const RUNS = { seed: 20261218, numRuns: 200 };

type Bag = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Fixtures and tools
// ---------------------------------------------------------------------------

const SRC_A = `doc.sources.${ID.srcA}`;
const SRC_B = `doc.sources.${ID.srcB}`;
const SH1 = `doc.sheets.${ID.sht1}`;
const SH2 = `doc.sheets.${ID.sht2}`;
const SH3 = `doc.sheets.${ID.sht3}`;
const R1 = `doc.runs.${ID.run1}`;
const R2 = `doc.runs.${ID.run2}`;
const R3 = `doc.runs.${ID.run3}`;
const VIEW1 = `view.sheets.${ID.sht1}`;
const STALE = 'Stale0000001'; // a well-formed id that names no sheet
const FRESH = mkId('Fresh', 1); // a well-formed id the fixture does not use

/** The standard fixture as a project file, with a view block that also remembers a sheet that no longer exists. */
function goodFile(): MutableFile {
  const file = fileOf(baseDoc());
  file.view = {
    currentSheetId: ID.sht2,
    sheets: {
      [ID.sht1]: { zoom: 0.5, cx: 7200, cy: 5400 },
      [ID.sht2]: { zoom: 2, cx: 100.25, cy: -40 },
      [STALE]: { zoom: 1, cx: 0, cy: 0 },
    },
  };
  return file;
}

/** The object the dotted path leads to. Keys never contain a dot in this suite. */
function nodeAt(root: unknown, keys: readonly string[]): Bag {
  let here = root as Bag;
  for (const key of keys) {
    const next = here[key];
    if (next === null || typeof next !== 'object') throw new Error(`fixture bug: nothing at ${keys.join('.')}`);
    here = next as Bag;
  }
  return here;
}

function split(path: string): { parent: string[]; last: string } {
  const keys = path.split('.');
  const last = keys.pop();
  if (last === undefined) throw new Error('fixture bug: empty path');
  return { parent: keys, last };
}

/** Sets the value at a dotted path, as an own enumerable property (also for a key such as `__proto__`). */
function set(root: unknown, path: string, value: unknown): void {
  const { parent, last } = split(path);
  Object.defineProperty(nodeAt(root, parent), last, { value, enumerable: true, writable: true, configurable: true });
}

function del(root: unknown, path: string): void {
  const { parent, last } = split(path);
  const node = nodeAt(root, parent);
  if (!Object.prototype.hasOwnProperty.call(node, last)) throw new Error(`fixture bug: no ${path} to delete`);
  delete node[last];
}

function get(root: unknown, path: string): unknown {
  const { parent, last } = split(path);
  return nodeAt(root, parent)[last];
}

/**
 * JSON text of any value, written without the function under test. An
 * infinite number is written as `1e999` (JSON that parses to Infinity).
 * Returns `null` when the value holds a NaN, which no JSON text can carry.
 */
function toText(value: unknown): string | null {
  let hasNaN = false;
  const text = JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v === 'number' && Number.isNaN(v)) hasNaN = true;
    if (v === Infinity) return '@@+INF@@';
    if (v === -Infinity) return '@@-INF@@';
    return v;
  });
  if (hasNaN) return null;
  return text.replaceAll('"@@+INF@@"', '1e999').replaceAll('"@@-INF@@"', '-1e999');
}

/** A deep copy with the properties of every object in the opposite order (arrays keep their order). */
function reversedKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => reversedKeys(item as unknown)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Bag = {};
    for (const key of Object.keys(value).reverse()) out[key] = reversedKeys((value as Bag)[key]);
    return out as T;
  }
  return value;
}

function expectPathMessage(message: unknown, path: string, who: string): void {
  expect(typeof message, who).toBe('string');
  const text = String(message);
  expect(text.startsWith(`${path}: `), `${who} should report ${path}, said: ${text}`).toBe(true);
  expect(text.length, `${who}: nothing after the path`).toBeGreaterThan(path.length + 2);
}

/**
 * Asserts that `file` is refused, with the problem at `path`, by the writer,
 * by the reader and (for a problem inside the document) by the document
 * check; and that the reader's message is the document check's path and
 * problem joined by ": " (C77).
 */
function expectInvalid(file: unknown, path: string): void {
  // the writer
  const error = expectCoreError(() => serializeProjectFile(file as ProjectFile), 'INVALID_PROJECT_FILE');
  expectPathMessage(error.message, path, 'serializeProjectFile');

  // the document check
  const insideDoc = path === 'doc' || path.startsWith('doc.');
  if (insideDoc) {
    const verdict = validateProjectDoc((file as Bag).doc);
    expect(verdict.ok, `validateProjectDoc should refuse (${path})`).toBe(false);
    if (!verdict.ok) {
      expect(verdict.path).toBe(path);
      expect(typeof verdict.problem).toBe('string');
      expect(verdict.problem.length).toBeGreaterThan(0);
      expect(Object.keys(verdict).sort()).toEqual(['ok', 'path', 'problem']);
    }
  }

  // the reader
  const text = toText(file);
  if (text === null) return; // a NaN cannot be written as JSON: the writer and the check are the only ways in
  const result = parseProjectFile(text);
  expect(result.ok, `parseProjectFile should refuse (${path})`).toBe(false);
  if (result.ok) return;
  expect(result.code, result.message).toBe('INVALID');
  expectPathMessage(result.message, path, 'parseProjectFile');
  if (path.startsWith('doc.')) {
    // the same problem as the document check reports for the document the reader saw
    const seen = validateProjectDoc((JSON.parse(text) as Bag).doc);
    expect(seen.ok).toBe(false);
    if (!seen.ok) expect(result.message).toBe(`${seen.path}: ${seen.problem}`);
  }
}

/** One damaged copy of the fixture per value: `path` is set to the value, and the problem must be reported at `at`. */
function expectEachInvalid(path: string, values: readonly unknown[], at: string = path): void {
  for (const value of values) {
    const file = goodFile();
    set(file, path, value);
    try {
      expectInvalid(file, at);
    } catch (e) {
      throw new Error(`${path} = ${String(toText(value) ?? value)}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
  }
}

/** The fixture without the property at `path` must be refused at `at` (by default at the same path). */
function expectMissingInvalid(path: string, at: string = path): void {
  const file = goodFile();
  del(file, path);
  try {
    expectInvalid(file, at);
  } catch (e) {
    throw new Error(`${path} missing: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/** The fixture after `change` must be refused at `at`. */
function expectChangeInvalid(change: (file: MutableFile) => void, at: string): void {
  const file = goodFile();
  change(file);
  expectInvalid(file, at);
}

/**
 * Asserts that `file` is valid for all three: the check accepts the document,
 * the writer writes it, and the reader returns it (from the writer's text and
 * from plain JSON.stringify text alike) deep-equal to the original.
 */
function expectValid(file: MutableFile): void {
  expect(validateProjectDoc(file.doc)).toStrictEqual({ ok: true });
  const text = serializeProjectFile(file as ProjectFile);
  for (const input of [text, JSON.stringify(file)]) {
    const result = parseProjectFile(input);
    if (!result.ok) throw new Error(`expected a valid file, got ${result.code}: ${result.message}`);
    expectSameData(result.file, file);
    expect('migratedFrom' in result).toBe(false);
  }
}

function expectChangeValid(change: (file: MutableFile) => void): void {
  const file = goodFile();
  change(file);
  expectValid(file);
}

/** Things that are not a canonical timestamp (C48). */
const BAD_TIMESTAMPS: readonly unknown[] = [
  '',
  'yesterday',
  '2026-12-17',
  '2026-12-17T21:10:00Z', // no milliseconds
  '2026-12-17T21:10:00.00Z',
  '2026-12-17T21:10:00.0000Z',
  '2026-12-17T21:10:00.000', // no Z
  '2026-12-17T21:10:00.000z',
  '2026-12-17T21:10:00.000+00:00',
  '2026-12-17 21:10:00.000Z',
  '2026-12-17t21:10:00.000Z',
  ' 2026-12-17T21:10:00.000Z',
  '2026-12-17T21:10:00.000Z ',
  '2026-02-30T00:00:00.000Z', // not a real date
  '2027-02-29T00:00:00.000Z', // 2027 is not a leap year
  '2026-13-01T00:00:00.000Z',
  '2026-00-10T00:00:00.000Z',
  '2026-12-32T00:00:00.000Z',
  '2026-12-17T24:00:00.000Z',
  '2026-12-17T23:60:00.000Z',
  '2026-12-17T23:59:60.000Z',
  '+002026-12-17T21:10:00.000Z',
  '-000001-12-17T21:10:00.000Z',
  5,
  1797541800000,
  null,
  true,
  {},
  [],
];

const NOT_AN_OBJECT: readonly unknown[] = [null, 5, 'x', true, []];
const NOT_A_STRING: readonly unknown[] = [5, null, true, {}, []];

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

describe('project file constants', () => {
  it('names the format and the schema version, and has no migrations yet', () => {
    expect(PROJECT_FILE_FORMAT).toBe('pipe-takeoff-project');
    expect(CURRENT_SCHEMA_VERSION).toBe(1);
    expect(migrations).toStrictEqual([]);
  });
});

// ---------------------------------------------------------------------------
// newProjectDoc (C72)
// ---------------------------------------------------------------------------

describe('newProjectDoc', () => {
  const NOW = '2026-12-17T20:55:45.000Z';
  const makeId = (): string => 'Ab3xK9mQ2pLw';

  it('matches the documented example', () => {
    expect(newProjectDoc({ name: ' Riverside Clinic ', jobNumber: '24-117' }, makeId, NOW)).toStrictEqual({
      id: 'Ab3xK9mQ2pLw',
      info: { name: 'Riverside Clinic', jobNumber: '24-117', takeoffBy: '', notes: '', createdAt: '2026-12-17T20:55:45.000Z' },
      sources: {},
      sheets: {},
      sheetOrder: [],
      runs: {},
      runOrder: [],
    });
    expectCoreError(() => newProjectDoc({ name: '  ' }, makeId, NOW), 'EMPTY_NAME');
    expectCoreError(() => newProjectDoc({ name: 'A' }, makeId, 'yesterday'), 'INVALID_TIMESTAMP');
  });

  it('trims every detail, and uses the empty string for one that is absent or undefined', () => {
    const doc = newProjectDoc(
      { name: '\t North Wing \n', jobNumber: '  24-117 ', takeoffBy: ' Estimator A\u00A0', notes: '\n line one\nline two \n' },
      makeId,
      NOW,
    );
    expect(doc.info).toStrictEqual({
      name: 'North Wing',
      jobNumber: '24-117',
      takeoffBy: 'Estimator A',
      notes: 'line one\nline two', // inner line breaks stay
      createdAt: NOW,
    });
    expect(newProjectDoc({ name: 'A' }, makeId, NOW).info).toStrictEqual({ name: 'A', jobNumber: '', takeoffBy: '', notes: '', createdAt: NOW });
    expect(newProjectDoc({ name: 'A', jobNumber: undefined, takeoffBy: undefined, notes: undefined }, makeId, NOW).info).toStrictEqual({
      name: 'A',
      jobNumber: '',
      takeoffBy: '',
      notes: '',
      createdAt: NOW,
    });
    expect(newProjectDoc({ name: 'A', jobNumber: '   ', notes: '' }, makeId, NOW).info.jobNumber).toBe('');
  });

  it('keeps any name that is not blank: Unicode, path characters, device names, great length', () => {
    for (const name of ['Caf\u00E9 \u6771\u4EAC \u{1F600}', 'Bid 2/14', '..\\..\\x', 'CON', 'NUL.txt', 'a', 'x'.repeat(100000), '<script>', '0']) {
      expect(newProjectDoc({ name }, makeId, NOW).info.name).toBe(name);
    }
  });

  it('gives a new, plain, unfrozen, valid document on every call', () => {
    const first = newProjectDoc({ name: 'A' }, makeId, NOW);
    const second = newProjectDoc({ name: 'A' }, makeId, NOW);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
    expect(second.info).not.toBe(first.info);
    expect(second.sheetOrder).not.toBe(first.sheetOrder);
    expectNothingFrozen(first);
    expectSameData(first, {
      id: 'Ab3xK9mQ2pLw',
      info: { name: 'A', jobNumber: '', takeoffBy: '', notes: '', createdAt: NOW },
      sources: {},
      sheets: {},
      sheetOrder: [],
      runs: {},
      runOrder: [],
    });
    expect(validateProjectDoc(first)).toStrictEqual({ ok: true });
    expect(() => serializeProjectFile(fileOf(first as MutableDoc) as ProjectFile)).not.toThrow();
  });

  it('calls makeId exactly once, and does not modify or keep its arguments', () => {
    let calls = 0;
    const info = deepFreeze({ name: ' A ', notes: ' n ' });
    const doc = newProjectDoc(
      info,
      () => {
        calls += 1;
        return mkId('Made', calls);
      },
      NOW,
    );
    expect(calls).toBe(1);
    expect(doc.id).toBe(mkId('Made', 1));
    expect(info).toStrictEqual({ name: ' A ', notes: ' n ' });
    expect(doc.info).not.toBe(info);
  });

  it('refuses a blank name: EMPTY_NAME, without asking for an id', () => {
    for (const name of ['', ' ', '   ', '\t\n', '\u00A0', '\u2003\u3000', '\uFEFF']) {
      let calls = 0;
      expectCoreError(
        () =>
          newProjectDoc(
            { name },
            () => {
              calls += 1;
              return 'Ab3xK9mQ2pLw';
            },
            NOW,
          ),
        'EMPTY_NAME',
      );
      expect(calls).toBe(0);
    }
  });

  it('refuses a time that is not a canonical timestamp: INVALID_TIMESTAMP, without asking for an id', () => {
    for (const nowIso of BAD_TIMESTAMPS) {
      let calls = 0;
      expectCoreError(
        () =>
          newProjectDoc(
            { name: 'A' },
            () => {
              calls += 1;
              return 'Ab3xK9mQ2pLw';
            },
            nowIso as never,
          ),
        'INVALID_TIMESTAMP',
      );
      expect(calls).toBe(0);
    }
    // a function is not a timestamp: the time is handed in as text
    expectCoreError(() => newProjectDoc({ name: 'A' }, makeId, (() => NOW) as never), 'INVALID_TIMESTAMP');
    expectCoreError(() => newProjectDoc({ name: 'A' }, makeId, undefined as never), 'INVALID_TIMESTAMP');
    expectCoreError(() => newProjectDoc({ name: 'A' }, makeId, new Date(0) as never), 'INVALID_TIMESTAMP');
    // the real leap day and the ends of the range are timestamps
    for (const ok of ['2028-02-29T23:59:59.999Z', '0000-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z']) {
      expect(newProjectDoc({ name: 'A' }, makeId, ok).info.createdAt).toBe(ok);
    }
  });

  it('refuses arguments of the wrong type: INVALID_ARGUMENT, without asking for an id', () => {
    let calls = 0;
    const counting = (): string => {
      calls += 1;
      return 'Ab3xK9mQ2pLw';
    };
    for (const info of [null, undefined, 5, 'A', true]) {
      expectCoreError(() => newProjectDoc(info as never, counting, NOW), 'INVALID_ARGUMENT');
    }
    for (const name of [undefined, null, 5, true, {}, ['A']]) {
      expectCoreError(() => newProjectDoc({ name } as never, counting, NOW), 'INVALID_ARGUMENT');
    }
    expectCoreError(() => newProjectDoc({} as never, counting, NOW), 'INVALID_ARGUMENT');
    for (const key of ['jobNumber', 'takeoffBy', 'notes']) {
      for (const value of [null, 5, true, {}, ['x']]) {
        expectCoreError(() => newProjectDoc({ name: 'A', [key]: value } as never, counting, NOW), 'INVALID_ARGUMENT');
      }
    }
    expect(calls).toBe(0);
    for (const notAFunction of [undefined, null, 'Ab3xK9mQ2pLw', 5, {}]) {
      expectCoreError(() => newProjectDoc({ name: 'A' }, notAFunction as never, NOW), 'INVALID_ARGUMENT');
    }
  });

  it('refuses an id that is not well formed: INVALID_ID', () => {
    for (const id of ['', 'short', 'Ab3xK9mQ2pL', 'Ab3xK9mQ2pLw7', 'Ab3xK9mQ2pL_', 'Ab3xK9mQ2pL ', '__proto__', undefined, null, 5, 123456789012, {}]) {
      expectCoreError(() => newProjectDoc({ name: 'A' }, () => id as never, NOW), 'INVALID_ID');
    }
  });
});

// ---------------------------------------------------------------------------
// serializeProjectFile: the text
// ---------------------------------------------------------------------------

describe('serializeProjectFile', () => {
  it('writes the documented example, byte for byte', () => {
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

  /** One source, one calibrated PDF sheet, one run and one view entry. */
  function smallFile(): MutableFile {
    const doc = baseDoc();
    delete doc.sources[ID.srcB];
    delete doc.sheets[ID.sht2];
    delete doc.sheets[ID.sht3];
    doc.sheetOrder = [ID.sht1];
    delete doc.runs[ID.run1];
    delete doc.runs[ID.run3];
    doc.runOrder = [ID.run2];
    const file = fileOf(doc);
    file.view = { currentSheetId: ID.sht1, sheets: { [ID.sht1]: { zoom: 0.5, cx: 7200, cy: 5400 } } };
    return file;
  }

  const SMALL_TEXT = `{
  "format": "pipe-takeoff-project",
  "schemaVersion": 1,
  "appVersion": "0.1.0",
  "savedAt": "${T_SAVED}",
  "doc": {
    "id": "${ID.doc}",
    "info": {
      "name": "Sample Project",
      "jobNumber": "S-100",
      "takeoffBy": "Estimator A",
      "notes": "",
      "createdAt": "${T_CREATED}"
    },
    "sources": {
      "${ID.srcA}": {
        "id": "${ID.srcA}",
        "kind": "pdf",
        "file": "${ID.srcA}.pdf",
        "originalName": "M-101.pdf",
        "byteLength": 1048576,
        "sha256": "${SHA_A}",
        "pageCount": 3,
        "importedAt": "${T_IMPORTED}"
      }
    },
    "sheets": {
      "${ID.sht1}": {
        "id": "${ID.sht1}",
        "name": "M-101",
        "source": {
          "sourceId": "${ID.srcA}",
          "pageIndex": 0
        },
        "raster": {
          "widthPx": 14400,
          "heightPx": 10800,
          "pxPerInch": 300,
          "pxPerPoint": 4.166666666666667,
          "orientationTag": null,
          "orientationApplied": false,
          "pdfPage": {
            "view": [
              0,
              0,
              3456,
              2592
            ],
            "rotate": 0,
            "userUnit": 1
          }
        },
        "rotation": 0,
        "calibration": {
          "a": {
            "x": 100,
            "y": 100
          },
          "b": {
            "x": 400,
            "y": 500
          },
          "aZoom": 2,
          "bZoom": 2,
          "distanceFt": 100,
          "enteredText": "100'",
          "calibratedAt": "${T_CALIBRATED}"
        },
        "nextRunNumber": 6
      }
    },
    "sheetOrder": [
      "${ID.sht1}"
    ],
    "runs": {
      "${ID.run2}": {
        "id": "${ID.run2}",
        "sheetId": "${ID.sht1}",
        "number": 4,
        "vertices": [
          {
            "id": "${ID.v21}",
            "x": 0,
            "y": 0
          },
          {
            "id": "${ID.v22}",
            "x": 50,
            "y": 0
          }
        ],
        "props": null
      }
    },
    "runOrder": [
      "${ID.run2}"
    ]
  },
  "view": {
    "currentSheetId": "${ID.sht1}",
    "sheets": {
      "${ID.sht1}": {
        "zoom": 0.5,
        "cx": 7200,
        "cy": 5400
      }
    }
  }
}
`;

  it('writes every stored field of a source, a sheet, a calibration and a run in its documented place', () => {
    expect(serializeProjectFile(smallFile() as ProjectFile)).toBe(SMALL_TEXT);
  });

  it('writes the same text whatever order the properties were added in (C75)', () => {
    const file = smallFile();
    const reversed = reversedKeys(file);
    expect(Object.keys(reversed)).toEqual(['view', 'doc', 'savedAt', 'appVersion', 'schemaVersion', 'format']);
    expect(serializeProjectFile(reversed as ProjectFile)).toBe(SMALL_TEXT);
    // the whole fixture too
    const full = goodFile();
    expect(serializeProjectFile(reversedKeys(full) as ProjectFile)).toBe(serializeProjectFile(full as ProjectFile));
  });

  it('is indented by 2 spaces and ends with exactly one line feed', () => {
    const text = serializeProjectFile(goodFile() as ProjectFile);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
    expect(text).not.toContain('\r');
    expect(text).not.toContain('\t');
    expect(text.charCodeAt(0)).toBe(0x7b); // starts with the brace: no byte-order mark
    const lines = text.split('\n');
    expect(lines[0]).toBe('{');
    expect(lines[1]).toBe('  "format": "pipe-takeoff-project",');
    for (const line of lines) {
      const indent = line.length - line.trimStart().length;
      expect(indent % 2, line).toBe(0);
      expect(line).toBe(line.trimEnd());
    }
    expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
  });

  it('writes sources and view entries by ascending id: digits, then upper case, then lower case', () => {
    const low = mkId('zzz', 1); // lower case sorts last
    const mid = mkId('ZZZ', 1);
    const digit = mkId('0', 1); // '000000000001'
    const file = goodFile();
    const source = (id: string): MutableDoc['sources'][string] => ({
      id,
      kind: 'image',
      file: `${id}.png`,
      originalName: 'x.png',
      byteLength: 1,
      sha256: SHA_C,
      pageCount: 1,
      importedAt: T_IMPORTED,
    });
    // added in an order that is neither ascending nor descending
    file.doc.sources[low] = source(low);
    file.doc.sources[digit] = source(digit);
    file.doc.sources[mid] = source(mid);
    file.view.sheets[low] = { zoom: 1, cx: 1, cy: 1 };
    file.view.sheets[digit] = { zoom: 1, cx: 2, cy: 2 };
    file.view.sheets[mid] = { zoom: 1, cx: 3, cy: 3 };
    const text = serializeProjectFile(file as ProjectFile);
    const written = JSON.parse(text) as { doc: { sources: Bag }; view: { sheets: Bag } };
    // by UTF-16 code unit: '0…' < 'S…' < 'Z…' < 'z…'
    expect(Object.keys(written.doc.sources)).toEqual([digit, ID.srcA, ID.srcB, mid, low]);
    expect(Object.keys(written.view.sheets)).toEqual([digit, ID.sht1, ID.sht2, STALE, mid, low]);
    expect([digit, ID.srcA, ID.srcB, mid, low]).toEqual([low, ID.srcB, mid, digit, ID.srcA].sort());
  });

  it('writes sheets in sheetOrder order and runs in runOrder order, not in id order or insertion order', () => {
    const file = goodFile();
    file.doc.sheetOrder = [ID.sht3, ID.sht1, ID.sht2];
    file.doc.runOrder = [ID.run3, ID.run1, ID.run2];
    const written = JSON.parse(serializeProjectFile(file as ProjectFile)) as { doc: { sheets: Bag; runs: Bag; sheetOrder: string[]; runOrder: string[] } };
    expect(Object.keys(written.doc.sheets)).toEqual([ID.sht3, ID.sht1, ID.sht2]);
    expect(Object.keys(written.doc.runs)).toEqual([ID.run3, ID.run1, ID.run2]);
    expect(written.doc.sheetOrder).toEqual([ID.sht3, ID.sht1, ID.sht2]);
    expect(written.doc.runOrder).toEqual([ID.run3, ID.run1, ID.run2]);
    // the arrays themselves are content, not something to sort
    const other = goodFile();
    expect(serializeProjectFile(other as ProjectFile)).not.toBe(serializeProjectFile(file as ProjectFile));
  });

  it('writes an image raster (tag 6, no PDF page) and a PDF raster (userUnit 2, rotate 90) in the documented order', () => {
    const file = goodFile();
    const pdf = pdfRaster(14400, 10800);
    pdf.pdfPage = { view: [-18, 36.5, 594, 828.5], rotate: 90, userUnit: 2 };
    set(file, `${SH2}.raster`, pdf);
    const written = JSON.parse(serializeProjectFile(reversedKeys(file) as ProjectFile)) as { doc: { sheets: Record<string, { raster: Bag }> } };
    const image = written.doc.sheets[ID.sht3]?.raster;
    expect(JSON.stringify(image)).toBe(
      '{"widthPx":4000,"heightPx":3000,"pxPerInch":null,"pxPerPoint":null,"orientationTag":6,"orientationApplied":false,"pdfPage":null}',
    );
    const page = written.doc.sheets[ID.sht2]?.raster;
    expect(JSON.stringify(page)).toBe(
      '{"widthPx":14400,"heightPx":10800,"pxPerInch":300,"pxPerPoint":4.166666666666667,"orientationTag":null,"orientationApplied":false,' +
        '"pdfPage":{"view":[-18,36.5,594,828.5],"rotate":90,"userUnit":2}}',
    );
  });

  it('writes numbers with the shortest digits that read back exactly', () => {
    const file = goodFile();
    const values = [0.1, 1 / 3, 2 / 3, 1e21, 1.5e-7, 5e-324, 1.7976931348623157e308, Number.MAX_SAFE_INTEGER, -123456.789, 4.35, 1e-7];
    // y steps by 1 so that no two consecutive vertices are close, whatever x is
    const vertices = values.map((x, i) => ({ id: mkId('Num', i), x, y: i }));
    set(file, `${R3}.vertices`, vertices);
    set(file, `${VIEW1}.cx`, 0.30000000000000004);
    const text = serializeProjectFile(file as ProjectFile);
    expect(text).toContain('"x": 0.1,');
    expect(text).toContain('"x": 0.3333333333333333,');
    expect(text).toContain('"x": 1e+21,');
    expect(text).toContain('"x": 5e-324,');
    expect(text).toContain('"x": 1.7976931348623157e+308,');
    expect(text).toContain('"x": 9007199254740991,');
    expect(text).toContain('"cx": 0.30000000000000004,');
    const back = parseProjectFile(text);
    expect(back.ok).toBe(true);
    if (back.ok) {
      const read = back.file.doc.runs[ID.run3]?.vertices ?? [];
      expect(read.map((v) => v.x)).toStrictEqual(values);
      expect(read.map((v) => v.y)).toStrictEqual(values.map((_x, i) => i));
    }
  });

  it('writes a negative zero as 0 and does not refuse the save for it', () => {
    const file = goodFile();
    set(file, `${R1}.vertices.0.x`, -0);
    set(file, `${R1}.vertices.0.y`, -0);
    set(file, `${SH2}.calibration.a.x`, -0);
    set(file, `${SH1}.raster.pdfPage.view.0`, -0);
    set(file, `view.sheets.${STALE}.cx`, -0);
    expect(validateProjectDoc(file.doc)).toStrictEqual({ ok: true }); // "a -0 is not a problem"
    const text = serializeProjectFile(file as ProjectFile);
    expect(text).not.toMatch(/-0[,\s]/);
    expect(text).toBe(serializeProjectFile(goodFile() as ProjectFile)); // the fixture has 0 in all those places
    // the argument keeps its -0: it is not modified
    expect(Object.is(get(file, `${R1}.vertices.0.x`), -0)).toBe(true);
  });

  it('writes characters outside ASCII as they are', () => {
    const file = goodFile();
    const name = 'Caf\u00E9 \u2615 \u6771\u4EAC \u{1F600}';
    file.doc.info.name = name;
    file.doc.info.notes = 'line one\nline two\t"quoted" \\ back';
    set(file, `${SRC_B}.originalName`, 'C:\\scans\\pl\u00E1n 1.png');
    set(file, `${SH1}.name`, '\u041C-101');
    const text = serializeProjectFile(file as ProjectFile);
    expect(text).toContain(`"name": "${name}"`);
    expect(text).toContain('"name": "\u041C-101"');
    expect(text).not.toContain('\\u00e9');
    expect(text).not.toContain('\\ud83d');
    expect(text).toContain('"notes": "line one\\nline two\\t\\"quoted\\" \\\\ back"');
    const back = parseProjectFile(text);
    expect(back.ok).toBe(true);
    if (back.ok) expectSameData(back.file, file);
  });

  it('gives the same text every time and does not modify, freeze or keep the file', () => {
    const file = goodFile();
    const before = clone(file);
    const first = serializeProjectFile(file as ProjectFile);
    expect(serializeProjectFile(file as ProjectFile)).toBe(first);
    expectSameData(file, before);
    expectNothingFrozen(file);
    expect(Object.keys(file.doc.sheets)).toEqual([ID.sht1, ID.sht2, ID.sht3]);
    // a deep-frozen file (the store's snapshot is one) is written just the same
    expect(serializeProjectFile(deepFreeze(goodFile()) as ProjectFile)).toBe(first);
    // deep-equal files give identical text
    expect(serializeProjectFile(clone(file) as ProjectFile)).toBe(first);
  });

  it('refuses a value that is not a project file at all: INVALID_PROJECT_FILE', () => {
    for (const value of [null, undefined, 5, 'text', true, [], [goodFile()], {}, () => goodFile()]) {
      expectCoreError(() => serializeProjectFile(value as never), 'INVALID_PROJECT_FILE');
    }
    // the document alone is not a file
    expectCoreError(() => serializeProjectFile(baseDoc() as never), 'INVALID_PROJECT_FILE');
    // nor is the text of a file
    const text = serializeProjectFile(goodFile() as ProjectFile);
    expectCoreError(() => serializeProjectFile(text as never), 'INVALID_PROJECT_FILE');
  });

  it('refuses a wrong format or schema version, naming the property (rule F2)', () => {
    const refuse = (path: string, value: unknown): void => {
      const file = goodFile();
      set(file, path, value);
      const error = expectCoreError(() => serializeProjectFile(file as ProjectFile), 'INVALID_PROJECT_FILE');
      expectPathMessage(error.message, path, `serializeProjectFile (${path} = ${JSON.stringify(value)})`);
    };
    for (const format of ['something-else', 'Pipe-Takeoff-Project', 'pipe-takeoff-project ', '', 5, null, undefined]) refuse('format', format);
    for (const version of [0, 2, -1, 1.5, '1', null, undefined, NaN, Infinity, true]) refuse('schemaVersion', version);
    for (const key of ['format', 'schemaVersion']) {
      const file = goodFile();
      del(file, key);
      const error = expectCoreError(() => serializeProjectFile(file as ProjectFile), 'INVALID_PROJECT_FILE');
      expectPathMessage(error.message, key, `serializeProjectFile (no ${key})`);
    }
  });
});

// ---------------------------------------------------------------------------
// parseProjectFile: the steps (C74)
// ---------------------------------------------------------------------------

describe('parseProjectFile: the steps', () => {
  const goodText = (): string => JSON.stringify(goodFile());

  /** Asserts a refusal with this code and a message that is not empty. */
  function expectRefused(text: string, code: 'NOT_JSON' | 'NOT_A_PROJECT' | 'NEWER_VERSION' | 'INVALID'): string {
    const result = parseProjectFile(text);
    expect(result.ok, `${code} expected for ${text.slice(0, 80)}`).toBe(false);
    if (result.ok) return '';
    expect(result.code, result.message).toBe(code);
    expect(typeof result.message).toBe('string');
    expect(result.message.length).toBeGreaterThan(0);
    expect(Object.keys(result).sort()).toEqual(['code', 'message', 'ok']);
    return result.message;
  }

  it('reads the fixture: a plain, unfrozen file with exactly the listed properties', () => {
    const file = goodFile();
    const result = parseProjectFile(goodText());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result).sort()).toEqual(['file', 'ok']); // migratedFrom is absent, not undefined
    expectSameData(result.file, file);
    expectNothingFrozen(result.file);
    expect(Array.isArray(result.file.doc.sheetOrder)).toBe(true);
    expect(Array.isArray(result.file.doc.runs[ID.run1]?.vertices)).toBe(true);
    expect(Array.isArray(result.file.doc.sheets[ID.sht1]?.raster.pdfPage?.view)).toBe(true);
    // a new object on every call
    const again = parseProjectFile(goodText());
    expect(again.ok && again.file !== result.file && again.file.doc !== result.file.doc).toBe(true);
  });

  it('reads what the writer wrote, and the documented example calls', () => {
    const file = goodFile();
    const text = serializeProjectFile(file as ProjectFile);
    const result = parseProjectFile(text);
    expect(result.ok).toBe(true);
    if (result.ok) expectSameData(result.file, file);
    expect(parseProjectFile(`\uFEFF${text}`).ok).toBe(true);
    expectRefused('not json', 'NOT_JSON');
    expectRefused('[]', 'NOT_A_PROJECT');
    expectRefused('{"format":"something-else"}', 'NOT_A_PROJECT');
    expect(text).toContain('"schemaVersion": 1');
    expectRefused(text.replace('"schemaVersion": 1', '"schemaVersion": 2'), 'NEWER_VERSION');
    expectPathMessage(expectRefused(text.replace('"schemaVersion": 1', '"schemaVersion": 0'), 'INVALID'), 'schemaVersion', 'version 0');
    // a missing known property is found before an unknown one
    expectPathMessage(expectRefused(text.replace('"appVersion"', '"appVersoin"'), 'INVALID'), 'appVersion', 'misspelt appVersion');
  });

  it('does not care about white space or the order of properties in the text', () => {
    const file = goodFile();
    const variants = [
      JSON.stringify(file),
      JSON.stringify(file, null, '\t'),
      JSON.stringify(file, null, 2).replaceAll('\n', '\r\n'),
      `\n\n  ${JSON.stringify(file)}\n\n`,
      JSON.stringify(reversedKeys(file)),
      JSON.stringify(reversedKeys(file), null, 7),
    ];
    for (const text of variants) {
      const result = parseProjectFile(text);
      expect(result.ok).toBe(true);
      if (result.ok) expectSameData(result.file, file);
    }
  });

  describe('step 1: one byte-order mark is skipped', () => {
    it('one, at the very start, and no more', () => {
      expect(parseProjectFile(`\uFEFF${goodText()}`).ok).toBe(true);
      expectRefused(`\uFEFF\uFEFF${goodText()}`, 'NOT_JSON');
      expectRefused('\uFEFF', 'NOT_JSON');
      expectRefused('\uFEFFnot json', 'NOT_JSON');
      expectRefused('\uFEFF[]', 'NOT_A_PROJECT');
      expectRefused(`${goodText()}\uFEFF`, 'NOT_JSON'); // only at the start
      expectRefused(`\uFFFE${goodText()}`, 'NOT_JSON'); // the wrong-endian mark is not a byte-order mark
    });
  });

  describe('step 2: text that is not JSON', () => {
    it('is NOT_JSON', () => {
      const text = goodText();
      const notJson = [
        '',
        ' ',
        '\n',
        'not json',
        '{',
        '}',
        '{"format":',
        '{"format":"pipe-takeoff-project"',
        '{format:"pipe-takeoff-project"}',
        "{'format':'pipe-takeoff-project'}",
        '{"format":"pipe-takeoff-project",}',
        '{"format":"pipe-takeoff-project"} // saved',
        '{"format":"pipe-takeoff-project"}{}',
        '{"a":NaN}',
        '{"a":Infinity}',
        '{"a":undefined}',
        '{"a":01}',
        '{"a":.5}',
        '{"a":+1}',
        '{"a":"\t"}', // a raw tab inside a string
        'PK\u0003\u0004', // the start of a zip file
        '%PDF-1.7',
        '\u0000\u0000\u0000',
        '<?xml version="1.0"?><project/>',
        text.slice(0, text.length - 1), // the last brace lost
        text.slice(0, Math.floor(text.length / 2)), // a file cut in half
        text.slice(1),
        `${text}x`,
        text.replace(':', '='),
      ];
      for (const candidate of notJson) expectRefused(candidate, 'NOT_JSON');
    });
  });

  describe('step 3: JSON that is not a project', () => {
    it('is NOT_A_PROJECT when the value is not an object or the format is not exactly right', () => {
      const candidates = [
        'null',
        'true',
        'false',
        '5',
        '0',
        '"pipe-takeoff-project"',
        '[]',
        '{}',
        `[${goodText()}]`,
        JSON.stringify(goodText()), // the file as a JSON string
        '{"format":"something-else"}',
        '{"format":"Pipe-Takeoff-Project"}',
        '{"format":"pipe-takeoff-project "}',
        '{"format":" pipe-takeoff-project"}',
        '{"format":"pipe-takeoff-project\\u0000"}',
        '{"format":""}',
        '{"format":null}',
        '{"format":1}',
        '{"format":true}',
        '{"format":["pipe-takeoff-project"]}',
        '{"format":{"format":"pipe-takeoff-project"}}',
        '{"Format":"pipe-takeoff-project"}',
        '{"schemaVersion":1}',
        '{"doc":{"format":"pipe-takeoff-project"}}',
      ];
      for (const candidate of candidates) expectRefused(candidate, 'NOT_A_PROJECT');
      // the format is looked at before the version: another program's file is not "invalid"
      expectRefused('{"format":"something-else","schemaVersion":99}', 'NOT_A_PROJECT');
      expectRefused('{"format":"something-else","schemaVersion":"x"}', 'NOT_A_PROJECT');
      const file = goodFile();
      del(file, 'format');
      expectRefused(JSON.stringify(file), 'NOT_A_PROJECT');
      set(file, 'format', 'pipe-takeoff-project-2');
      expectRefused(JSON.stringify(file), 'NOT_A_PROJECT');
    });
  });

  describe('step 4: the schema version', () => {
    const head = '{"format":"pipe-takeoff-project","schemaVersion":';

    it('must be an integer of at least 0: otherwise INVALID at schemaVersion', () => {
      for (const version of ['1.5', '0.5', '-1', '-7', '"1"', '"2"', 'null', 'true', '[1]', '{}', '1e999', '-1e999', '1e-3', '""']) {
        expectPathMessage(expectRefused(`${head}${version}}`, 'INVALID'), 'schemaVersion', `schemaVersion ${version}`);
      }
      // missing
      expectPathMessage(expectRefused('{"format":"pipe-takeoff-project"}', 'INVALID'), 'schemaVersion', 'no schemaVersion');
      const file = goodFile();
      del(file, 'schemaVersion');
      expectPathMessage(expectRefused(JSON.stringify(file), 'INVALID'), 'schemaVersion', 'no schemaVersion');
      for (const version of [1.5, -1, '1', null, [1]]) {
        const damaged = goodFile();
        set(damaged, 'schemaVersion', version);
        expectPathMessage(expectRefused(JSON.stringify(damaged), 'INVALID'), 'schemaVersion', `schemaVersion ${String(version)}`);
      }
    });

    it('greater than the current one is NEWER_VERSION, and nothing else in the file is looked at', () => {
      for (const version of ['2', '3', '99', '1000000', '9007199254740991', '9007199254740993', '1e3', '1e300', '2.0']) {
        // nothing but the two properties
        expectRefused(`${head}${version}}`, 'NEWER_VERSION');
        // garbage where the document should be
        expectRefused(`${head}${version},"doc":5,"view":"x","anything":[1,2,3]}`, 'NEWER_VERSION');
      }
      // an otherwise sound file, and one that would be invalid in every other way
      for (const version of [2, 3, 1e9]) {
        const file = goodFile();
        set(file, 'schemaVersion', version);
        expectRefused(JSON.stringify(file), 'NEWER_VERSION');
        set(file, 'savedAt', 'yesterday');
        del(file, 'doc.info');
        set(file, 'extra', true);
        expectRefused(JSON.stringify(file), 'NEWER_VERSION');
      }
    });

    it('equal to the current one is read, however the 1 is written', () => {
      const text = goodText();
      expect(text).toContain('"schemaVersion":1,');
      for (const one of ['1', '1.0', '1e0', '10e-1', '0.1e1']) {
        const result = parseProjectFile(text.replace('"schemaVersion":1,', `"schemaVersion":${one},`));
        expect(result.ok, one).toBe(true);
        if (result.ok) {
          expect(result.file.schemaVersion).toBe(1);
          expect('migratedFrom' in result).toBe(false);
        }
      }
    });

    it('lower than the current one needs a migration: without one it is INVALID at schemaVersion', () => {
      const file = goodFile();
      set(file, 'schemaVersion', 0);
      expectPathMessage(expectRefused(JSON.stringify(file), 'INVALID'), 'schemaVersion', 'version 0');
      expectPathMessage(expectRefused(JSON.stringify(file).replace('"schemaVersion":0', '"schemaVersion":-0'), 'INVALID'), 'schemaVersion', 'version -0');
      expectPathMessage(expectRefused('{"format":"pipe-takeoff-project","schemaVersion":0}', 'INVALID'), 'schemaVersion', 'version 0');
    });
  });

  describe('step 5: migration, with a made-up version 0 (C76)', () => {
    /** Version 0 called `appVersion` `program`. */
    const v0Text = (): string => {
      const { appVersion, ...rest } = goodFile();
      return JSON.stringify({ ...rest, program: appVersion, schemaVersion: 0 });
    };
    const v0: Migration = {
      fromVersion: 0,
      migrate: (f) => {
        const { program, ...rest } = f;
        return { ...rest, appVersion: program, schemaVersion: 1 };
      },
    };
    const never: Migration['migrate'] = () => {
      throw new Error('this step must not run');
    };

    it('migrates and says from which version', () => {
      const result = parseProjectFile(v0Text(), { migrations: [v0] });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(Object.keys(result).sort()).toEqual(['file', 'migratedFrom', 'ok']);
      expect(result.migratedFrom).toBe(0);
      expectSameData(result.file, goodFile());
      expectNothingFrozen(result.file);
    });

    it('hands the step the parsed object with the right format and its own version, once', () => {
      const seen: Record<string, unknown>[] = [];
      const spy: Migration = {
        fromVersion: 0,
        migrate: (f) => {
          seen.push({ ...f });
          return v0.migrate(f);
        },
      };
      expect(parseProjectFile(`\uFEFF${v0Text()}`, { migrations: [spy] }).ok).toBe(true);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.format).toBe('pipe-takeoff-project');
      expect(seen[0]?.schemaVersion).toBe(0);
      expect(seen[0]?.program).toBe('0.1.0');
      expect(Array.isArray(seen[0])).toBe(false);
    });

    it('lets a step modify and return its argument', () => {
      const inPlace: Migration = {
        fromVersion: 0,
        migrate: (f) => {
          f.appVersion = f.program;
          delete f.program;
          f.schemaVersion = 1;
          return f;
        },
      };
      const result = parseProjectFile(v0Text(), { migrations: [inPlace] });
      expect(result).toMatchObject({ ok: true, migratedFrom: 0 });
      if (result.ok) expectSameData(result.file, goodFile());
    });

    it('uses the first step in the list whose fromVersion matches, and ignores the others', () => {
      const other = (fromVersion: number): Migration => ({ fromVersion, migrate: never });
      expect(parseProjectFile(v0Text(), { migrations: [other(5), other(-1), other(1), v0, { fromVersion: 0, migrate: never }] })).toMatchObject({
        ok: true,
        migratedFrom: 0,
      });
      const broken = parseProjectFile(v0Text(), { migrations: [{ fromVersion: 0, migrate: never }, v0] });
      expect(broken).toMatchObject({ ok: false, code: 'INVALID' });
    });

    it('is INVALID at schemaVersion when there is no step, the step throws, or its result is not one version higher', () => {
      const failing: readonly (readonly [string, readonly Migration[] | undefined])[] = [
        ['no options', undefined],
        ['an empty list', []],
        ['only other versions', [{ fromVersion: 1, migrate: never }, { fromVersion: 2, migrate: never }]],
        ['a step that throws an Error', [{ fromVersion: 0, migrate: never }]],
        [
          'a step that throws something else',
          [
            {
              fromVersion: 0,
              migrate: () => {
                throw 'a string, not an Error';
              },
            },
          ],
        ],
        ['a step that returns nothing', [{ fromVersion: 0, migrate: () => undefined }]],
        ['a step that returns null', [{ fromVersion: 0, migrate: () => null }]],
        ['a step that returns a number', [{ fromVersion: 0, migrate: () => 1 }]],
        ['a step that returns text', [{ fromVersion: 0, migrate: (f) => JSON.stringify(v0.migrate(f)) }]],
        ['a step that returns an array', [{ fromVersion: 0, migrate: (f) => [v0.migrate(f)] }]],
        ['a step that leaves the version', [{ fromVersion: 0, migrate: (f) => ({ ...(v0.migrate(f) as Bag), schemaVersion: 0 }) }]],
        ['a step that skips a version', [{ fromVersion: 0, migrate: (f) => ({ ...(v0.migrate(f) as Bag), schemaVersion: 2 }) }]],
        ['a step that goes down', [{ fromVersion: 0, migrate: (f) => ({ ...(v0.migrate(f) as Bag), schemaVersion: -1 }) }]],
        ['a step that writes the version as text', [{ fromVersion: 0, migrate: (f) => ({ ...(v0.migrate(f) as Bag), schemaVersion: '1' }) }]],
        [
          'a step that drops the version',
          [
            {
              fromVersion: 0,
              migrate: (f) => {
                const next = { ...(v0.migrate(f) as Bag) };
                delete next.schemaVersion;
                return next;
              },
            },
          ],
        ],
      ];
      for (const [label, list] of failing) {
        const result = list === undefined ? parseProjectFile(v0Text()) : parseProjectFile(v0Text(), { migrations: list });
        expect(result.ok, label).toBe(false);
        if (result.ok) continue;
        expect(result.code, label).toBe('INVALID');
        expectPathMessage(result.message, 'schemaVersion', label);
      }
      expect(parseProjectFile(v0Text(), {})).toMatchObject({ ok: false, code: 'INVALID' });
      expect(parseProjectFile(v0Text(), { migrations: undefined })).toMatchObject({ ok: false, code: 'INVALID' });
    });

    it('validates once, after the last step: a step that leaves the file invalid gives INVALID at the place', () => {
      const forgetful: Migration = { fromVersion: 0, migrate: (f) => ({ ...f, schemaVersion: 1 }) };
      const result = parseProjectFile(v0Text(), { migrations: [forgetful] });
      expect(result).toMatchObject({ ok: false, code: 'INVALID' });
      if (!result.ok) expectPathMessage(result.message, 'appVersion', 'appVersion still missing');
      const damaging: Migration = {
        fromVersion: 0,
        migrate: (f) => {
          const next = v0.migrate(f) as { doc: { runOrder: unknown[] } };
          next.doc.runOrder = [];
          return next;
        },
      };
      const second = parseProjectFile(v0Text(), { migrations: [damaging] });
      expect(second).toMatchObject({ ok: false, code: 'INVALID' });
      if (!second.ok) expectPathMessage(second.message, 'doc.runOrder', 'runOrder emptied');
      // a version-0 file whose document is invalid is not checked before the step: the step may be what repairs it
      const repairing: Migration = {
        fromVersion: 0,
        migrate: (f) => ({ ...(v0.migrate(f) as Bag), doc: goodFile().doc }),
      };
      const broken = JSON.parse(v0Text()) as Bag;
      broken.doc = 'not a document yet';
      expect(parseProjectFile(JSON.stringify(broken), { migrations: [repairing] })).toMatchObject({ ok: true, migratedFrom: 0 });
    });

    it('runs no step for a file of the current version or a newer one', () => {
      const all: Migration[] = [0, 1, 2, 3].map((fromVersion) => ({ fromVersion, migrate: never }));
      const result = parseProjectFile(goodText(), { migrations: all });
      expect(result.ok).toBe(true);
      expect('migratedFrom' in result).toBe(false);
      const newer = goodFile();
      set(newer, 'schemaVersion', 2);
      expect(parseProjectFile(JSON.stringify(newer), { migrations: all })).toMatchObject({ ok: false, code: 'NEWER_VERSION' });
      expect(parseProjectFile('[]', { migrations: all })).toMatchObject({ ok: false, code: 'NOT_A_PROJECT' });
    });

    it('refuses a list of steps with a hole in it: INVALID_ARGUMENT, never a TypeError (C104, C79)', () => {
      // A hole is an entry whose value is undefined, and undefined is not a migration. The list is refused
      // whatever the text is, also a version-0 text for which a step has to be looked up.
      const holed: Migration[] = [v0];
      holed.length = 2;
      const holeFirst: Migration[] = [v0, v0];
      delete holeFirst[0];
      for (const list of [holed, holeFirst, new Array<Migration>(1), new Array<Migration>(3)]) {
        expectCoreError(() => parseProjectFile(v0Text(), { migrations: list }), 'INVALID_ARGUMENT');
        expectCoreError(() => parseProjectFile(goodText(), { migrations: list }), 'INVALID_ARGUMENT');
        expectCoreError(() => parseProjectFile('{"format":"pipe-takeoff-project","schemaVersion":0}', { migrations: list }), 'INVALID_ARGUMENT');
      }
    });
  });

  describe('step 7: what is returned', () => {
    it('returns a JSON -0 anywhere in the file as 0', () => {
      const file = goodFile();
      const marks = ['@@a@@', '@@b@@', '@@c@@', '@@d@@', '@@e@@'];
      set(file, `${R1}.vertices.0.x`, marks[0]);
      set(file, `${SH2}.calibration.a.y`, marks[1]);
      set(file, `${SH1}.raster.pdfPage.view.1`, marks[2]);
      set(file, `view.sheets.${STALE}.cy`, marks[3]);
      set(file, `${R3}.vertices.0.y`, marks[4]);
      let text = JSON.stringify(file);
      for (const mark of marks) text = text.replace(`"${mark}"`, '-0');
      expect(text).toContain('"x":-0');
      expect(Object.is((JSON.parse(text) as { view: { sheets: Record<string, { cy: number }> } }).view.sheets[STALE]?.cy, -0)).toBe(true);
      const result = parseProjectFile(text);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expectSameData(result.file, goodFile()); // expectSameData tells 0 from -0
      // -0.0 and -0e0 are the same number
      const second = parseProjectFile(text.replaceAll('-0', '-0.0'));
      expect(second.ok).toBe(true);
      if (second.ok) expectSameData(second.file, goodFile());
    });

    it('throws INVALID_ARGUMENT only for something that is not a string', () => {
      const file = goodFile();
      for (const value of [undefined, null, 5, true, {}, [], file, [JSON.stringify(file)], new Uint8Array([123, 125]), () => '{}', Symbol('x')]) {
        expectCoreError(() => parseProjectFile(value as never), 'INVALID_ARGUMENT');
      }
      expectCoreError(() => (parseProjectFile as () => unknown)(), 'INVALID_ARGUMENT');
    });
  });
});

// ---------------------------------------------------------------------------
// Rules F1 to F5: the file around the document
// ---------------------------------------------------------------------------

describe('an invalid file is refused with the path of the problem: the file and the view (F1 to F5, C78)', () => {
  it('a missing property of the file', () => {
    for (const key of ['appVersion', 'savedAt', 'doc', 'view']) expectMissingInvalid(key);
  });

  it('a property of the file that the schema does not know', () => {
    for (const key of ['extra', 'Format', 'schemaversion', 'selection', 'comment', 'toString', 'constructor', '__proto__', '0', '']) {
      if (key === '') continue; // a path that ends in a dot proves little; left out on purpose
      expectEachInvalid(key, [true, null, 'x', {}, 0]);
    }
  });

  it('appVersion that is not a string, savedAt that is not a canonical timestamp', () => {
    expectEachInvalid('appVersion', NOT_A_STRING);
    expectEachInvalid('savedAt', BAD_TIMESTAMPS);
  });

  it('doc or view that is not an object', () => {
    expectEachInvalid('doc', NOT_AN_OBJECT);
    expectEachInvalid('view', NOT_AN_OBJECT);
  });

  it('the view block: its two properties and nothing else', () => {
    expectMissingInvalid('view.currentSheetId');
    expectMissingInvalid('view.sheets');
    expectEachInvalid('view.extra', [true, null, {}]);
    expectEachInvalid('view.zoom', [1]);
    expectEachInvalid('view.currentSheetId', [5, true, {}, [], '', 'short', 'Ab3xK9mQ2pL', 'Ab3xK9mQ2pLw7', 'Ab3xK9mQ2pL_', 'Ab3xK9mQ2pL ', '\uFF21b3xK9mQ2pLw']);
    expectEachInvalid('view.sheets', NOT_AN_OBJECT);
  });

  it('a view entry: a well-formed id as key, and exactly zoom, cx and cy', () => {
    for (const key of ['bad', 'Ab3xK9mQ2pL', 'Ab3xK9mQ2pLw7', 'Ab3xK9mQ2pL_', '__proto__', 'constructor', 'toString', '0', 'a b']) {
      expectEachInvalid(`view.sheets.${key}`, [{ zoom: 1, cx: 0, cy: 0 }]);
    }
    expectEachInvalid(VIEW1, NOT_AN_OBJECT);
    for (const key of ['zoom', 'cx', 'cy']) expectMissingInvalid(`${VIEW1}.${key}`);
    expectEachInvalid(`${VIEW1}.zoom`, [0, -0, -1, -5e-324, '1', null, true, {}, Infinity, -Infinity, NaN]);
    expectEachInvalid(`${VIEW1}.cx`, ['0', null, true, [], Infinity, -Infinity, NaN]);
    expectEachInvalid(`${VIEW1}.cy`, ['0', null, true, [], Infinity, -Infinity, NaN]);
    expectEachInvalid(`${VIEW1}.extra`, [0, null]);
    expectEachInvalid(`${VIEW1}.rotation`, [90]);
    // an entry for a sheet that no longer exists is checked just as strictly
    expectEachInvalid(`view.sheets.${STALE}.zoom`, [0, 'x']);
  });

  it('accepts ids in the view that name no sheet, and any finite view (C78)', () => {
    expectChangeValid((file) => {
      file.view.currentSheetId = STALE;
    });
    expectChangeValid((file) => {
      file.view.currentSheetId = null;
      file.view.sheets = {};
    });
    expectChangeValid((file) => {
      file.view.currentSheetId = ID.run1; // well formed; that it is a run's id is not the view's business
      file.view.sheets = { [FRESH]: { zoom: 5e-324, cx: -1e300, cy: 1e300 }, [ID.doc]: { zoom: 1.7976931348623157e308, cx: 0, cy: 0 } };
    });
    // a document with no sheets at all, and a view that still remembers some
    const file = fileOf(emptyDoc());
    file.view = { currentSheetId: ID.sht1, sheets: { [ID.sht1]: { zoom: 1, cx: 10, cy: 20 } } };
    expectValid(file);
    // appVersion is informational: any string
    for (const appVersion of ['', '0.1.0', 'not a version', '\u{1F600}', 'x'.repeat(10000)]) {
      expectChangeValid((f) => {
        f.appVersion = appVersion;
      });
    }
    for (const savedAt of ['2028-02-29T00:00:00.000Z', '0000-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z', '1969-07-20T20:17:40.000Z']) {
      expectChangeValid((f) => {
        f.savedAt = savedAt;
      });
    }
  });
});

// ---------------------------------------------------------------------------
// Rules V1 to V10: the document
// ---------------------------------------------------------------------------

describe('an invalid file is refused with the path of the problem: the document (V1, V2, V8, V10)', () => {
  it('the document: its seven properties and nothing else', () => {
    for (const key of ['id', 'info', 'sources', 'sheets', 'sheetOrder', 'runs', 'runOrder']) expectMissingInvalid(`doc.${key}`);
    for (const key of ['extra', 'selection', 'view', 'format', 'schemaVersion', 'catalog', 'toString', '__proto__']) {
      expectEachInvalid(`doc.${key}`, [null, true, {}]);
    }
  });

  it('the document id (V1)', () => {
    expectEachInvalid('doc.id', [5, null, true, {}, '', 'short', 'Ab3xK9mQ2pL', 'Ab3xK9mQ2pLw7', 'Ab3xK9mQ2pL_', 'Ab3xK9mQ2pL-', ' Ab3xK9mQ2pL', '\uFF21b3xK9mQ2pLw', 123456789012]);
  });

  it('the project details (V2)', () => {
    expectEachInvalid('doc.info', NOT_AN_OBJECT);
    for (const key of ['name', 'jobNumber', 'takeoffBy', 'notes', 'createdAt']) expectMissingInvalid(`doc.info.${key}`);
    expectEachInvalid('doc.info.name', ['', ' ', '   ', '\t\n', '\u00A0', '\u2003', ...NOT_A_STRING]);
    for (const key of ['jobNumber', 'takeoffBy', 'notes']) expectEachInvalid(`doc.info.${key}`, NOT_A_STRING);
    expectEachInvalid('doc.info.createdAt', BAD_TIMESTAMPS);
    expectEachInvalid('doc.info.extra', [null, 'x']);
    expectEachInvalid('doc.info.client', ['Somebody']);
    expectEachInvalid('doc.info.__proto__', [{}]);
  });

  it('accepts any text in the details, and a name that only needs one visible character', () => {
    expectChangeValid((file) => {
      file.doc.info = {
        name: ' . ',
        jobNumber: '',
        takeoffBy: '',
        notes: 'line one\r\nline two\n\ttabbed "quoted" \\ \u0000 \u2028 \u{1F600}',
        createdAt: '2028-02-29T12:00:00.000Z',
      };
    });
    expectChangeValid((file) => {
      file.doc.info.name = 'x'.repeat(100000);
      file.doc.info.jobNumber = '   ';
      file.doc.info.takeoffBy = 'CON';
    });
  });

  it('a map that is not an object, and an entry that is not one', () => {
    for (const map of ['sources', 'sheets', 'runs']) expectEachInvalid(`doc.${map}`, NOT_AN_OBJECT);
    for (const entry of [SRC_A, SRC_B, SH1, SH3, R1, R3]) expectEachInvalid(entry, NOT_AN_OBJECT);
  });

  it('a map key that is not a well-formed id is reported at the entry (V1)', () => {
    for (const key of ['bad', 'Ab3xK9mQ2pL', 'Ab3xK9mQ2pLw7', 'Ab3xK9mQ2pL_', 'a b', '__proto__', 'constructor', 'toString', '0', '\uFF21b3xK9mQ2pLw']) {
      for (const map of ['sources', 'sheets', 'runs']) {
        expectEachInvalid(`doc.${map}.${key}`, [{}, null, 5]);
      }
    }
    // also when the entry under the bad key is a perfectly good entity otherwise
    expectChangeInvalid((file) => {
      const source = { ...file.doc.sources[ID.srcB], id: 'bad' };
      file.doc.sources = { [ID.srcA]: file.doc.sources[ID.srcA], bad: source } as MutableDoc['sources'];
    }, 'doc.sources.bad');
  });

  it('an entity stored under another id than its own is reported at its id (V1)', () => {
    for (const entry of [SRC_A, SRC_B, SH1, SH2, SH3, R1, R2, R3]) {
      expectEachInvalid(`${entry}.id`, [FRESH, 5, null, '', 'short', {}]);
      expectMissingInvalid(`${entry}.id`);
    }
    // two entities that swapped ids
    expectChangeInvalid((file) => {
      set(file, `${SRC_A}.id`, ID.srcB);
      set(file, `${SRC_B}.id`, ID.srcA);
    }, `${SRC_A}.id`);
  });

  it('an id used twice is reported at the later place, across kinds as well (V8)', () => {
    // a vertex with the id of something met earlier in the walk
    for (const earlier of [ID.doc, ID.srcA, ID.srcB, ID.sht1, ID.sht3, ID.run1, ID.v11]) {
      expectEachInvalid(`${R1}.vertices.1.id`, [earlier]);
    }
    expectEachInvalid(`${R1}.vertices.2.id`, [ID.v12]); // the vertex before it
    expectEachInvalid(`${R2}.vertices.0.id`, [ID.v13, ID.run1, ID.run2]); // a vertex of an earlier run, an earlier run, its own run
    expectEachInvalid(`${R3}.vertices.1.id`, [ID.v31, ID.v21]);
    // a vertex with the id of a run that comes later: the run is the later place
    expectEachInvalid(`${R1}.vertices.0.id`, [ID.run2], `${R2}.id`);
    expectEachInvalid(`${R1}.vertices.2.id`, [ID.run3], `${R3}.id`);
    // a source, a sheet and a run that take an id already used by another kind
    expectChangeInvalid((file) => {
      file.doc.sources[ID.doc] = { ...file.doc.sources[ID.srcB], id: ID.doc, file: `${ID.doc}.png` } as MutableDoc['sources'][string];
    }, `doc.sources.${ID.doc}.id`);
    expectChangeInvalid((file) => {
      file.doc.sheets[ID.srcB] = { ...clone(file.doc.sheets[ID.sht3]), id: ID.srcB } as MutableDoc['sheets'][string];
      file.doc.sheetOrder.push(ID.srcB);
    }, `doc.sheets.${ID.srcB}.id`);
    expectChangeInvalid((file) => {
      file.doc.sheets[ID.doc] = { ...clone(file.doc.sheets[ID.sht3]), id: ID.doc } as MutableDoc['sheets'][string];
      file.doc.sheetOrder.push(ID.doc);
    }, `doc.sheets.${ID.doc}.id`);
    expectChangeInvalid((file) => {
      file.doc.runs[ID.sht3] = {
        id: ID.sht3,
        sheetId: ID.sht1,
        number: 2,
        vertices: [
          { id: mkId('New', 1), x: 0, y: 0 },
          { id: mkId('New', 2), x: 9, y: 9 },
        ],
        props: null,
      };
      file.doc.runOrder.push(ID.sht3);
    }, `doc.runs.${ID.sht3}.id`);
  });

  it('a number that is not finite is refused wherever it stands (V10)', () => {
    const places = [
      `${SRC_A}.byteLength`,
      `${SRC_A}.pageCount`,
      `${SH1}.source.pageIndex`,
      `${SH1}.raster.widthPx`,
      `${SH1}.raster.heightPx`,
      `${SH1}.raster.pxPerInch`,
      `${SH1}.raster.pxPerPoint`,
      `${SH3}.raster.orientationTag`,
      `${SH1}.raster.pdfPage.view.0`,
      `${SH1}.raster.pdfPage.view.3`,
      `${SH1}.raster.pdfPage.rotate`,
      `${SH1}.raster.pdfPage.userUnit`,
      `${SH1}.rotation`,
      `${SH1}.calibration.a.x`,
      `${SH1}.calibration.a.y`,
      `${SH1}.calibration.b.x`,
      `${SH2}.calibration.b.y`,
      `${SH1}.calibration.aZoom`,
      `${SH2}.calibration.bZoom`,
      `${SH1}.calibration.distanceFt`,
      `${SH1}.nextRunNumber`,
      `${R1}.number`,
      `${R1}.vertices.0.x`,
      `${R1}.vertices.2.y`,
      `${R3}.vertices.1.x`,
    ];
    for (const place of places) expectEachInvalid(place, [NaN, Infinity, -Infinity]);
  });
});

describe('an invalid file is refused with the path of the problem: sources (V3, C80, C81)', () => {
  it('a missing or unknown property of a source', () => {
    for (const key of ['kind', 'file', 'originalName', 'byteLength', 'sha256', 'pageCount', 'importedAt']) expectMissingInvalid(`${SRC_A}.${key}`);
    expectEachInvalid(`${SRC_A}.extra`, [null, 1]);
    expectEachInvalid(`${SRC_B}.path`, ['C:\\scans\\scan 1.png']);
    expectEachInvalid(`${SRC_B}.sha1`, ['da39a3ee5e6b4b0d3255bfef95601890afd80709']);
  });

  it('kind, originalName, byteLength, pageCount, importedAt', () => {
    expectEachInvalid(`${SRC_A}.kind`, ['jpeg', 'PDF', 'Pdf', 'png', 'tif', 'image ', '', 5, null, true, ['pdf']]);
    expectEachInvalid(`${SRC_A}.originalName`, NOT_A_STRING);
    expectEachInvalid(`${SRC_A}.byteLength`, [-1, 0.5, 1048576.5, 2 ** 53, 1e300, '5', null, true]);
    expectEachInvalid(`${SRC_B}.pageCount`, [0, -1, 1.5, 2 ** 53, '1', null, true]);
    expectEachInvalid(`${SRC_A}.importedAt`, BAD_TIMESTAMPS);
  });

  it('a page count that no longer covers a sheet is reported at the sheet (the later place)', () => {
    expectEachInvalid(`${SRC_A}.pageCount`, [1], `${SH2}.source.pageIndex`); // sheet 2 shows page index 1
  });

  it('a file name that is not the source\'s own id with the extension of its kind (C81)', () => {
    const a = ID.srcA; // kind pdf
    expectEachInvalid(`${SRC_A}.file`, [
      'D:x.pdf',
      'a.pdf:evil',
      'CON',
      'x.pdf.',
      `${ID.srcB}.pdf`, // another source's id with the right extension
      `${a}.png`, // the wrong extension for the kind
      `${a}.jpg`,
      `${a}.tif`,
      `${a}.PDF`,
      `${a}.Pdf`,
      `${a}.pdf.`,
      `${a}.pdf `,
      ` ${a}.pdf`,
      `${a}.pdf\n`,
      `${a}..pdf`,
      `${a}pdf`,
      `${a}.`,
      a,
      `${a}.pdf.pdf`,
      `${a}.pdf:stream`,
      `${a}.pdf::$DATA`,
      `./${a}.pdf`,
      `.\\${a}.pdf`,
      `../${a}.pdf`,
      `..\\${a}.pdf`,
      `sources/${a}.pdf`,
      `sources\\${a}.pdf`,
      `/${a}.pdf`,
      `C:\\${a}.pdf`,
      `\\\\server\\share\\${a}.pdf`,
      `${a.toLowerCase()}.pdf`,
      `${a}.pdf\u0000`,
      `${a}.p\u0064f\u200B`,
      'M-101.pdf', // the original name
      'NUL.pdf',
      'COM1',
      '.',
      '..',
      '',
      5,
      null,
      true,
      [`${a}.pdf`],
    ]);
    const b = ID.srcB; // kind image
    expectEachInvalid(`${SRC_B}.file`, [`${b}.pdf`, `${b}.tif`, `${b}.jpeg`, `${b}.PNG`, `${b}.JPG`, `${b}.gif`, `${b}.tiff`, `${ID.srcA}.png`, b]);
    // changing the kind makes the old extension wrong: reported at the file, the later of the two
    expectEachInvalid(`${SRC_A}.kind`, ['image', 'tiff'], `${SRC_A}.file`);
    expectEachInvalid(`${SRC_B}.kind`, ['pdf', 'tiff'], `${SRC_B}.file`);
  });

  it('accepts <id>.pdf, <id>.png, <id>.jpg and <id>.tif for their kinds only', () => {
    expectChangeValid((file) => {
      set(file, `${SRC_B}.file`, `${ID.srcB}.jpg`);
    });
    expectChangeValid((file) => {
      set(file, `${SRC_B}.kind`, 'tiff');
      set(file, `${SRC_B}.file`, `${ID.srcB}.tif`);
    });
    expectChangeValid((file) => {
      set(file, `${SRC_B}.kind`, 'pdf');
      set(file, `${SRC_B}.file`, `${ID.srcB}.pdf`);
      set(file, `${SH3}.raster`, pdfRaster(4000, 3000)); // a page of a PDF is a PDF page (C103)
    });
    expectChangeInvalid((file) => {
      set(file, `${SRC_B}.kind`, 'tiff');
      set(file, `${SRC_B}.file`, `${ID.srcB}.jpg`);
    }, `${SRC_B}.file`);
    expectChangeInvalid((file) => {
      set(file, `${SRC_A}.file`, `${ID.srcA}.tif`);
    }, `${SRC_A}.file`);
  });

  it('a sha256 that is not 64 lower-case hex digits (C80)', () => {
    expectEachInvalid(`${SRC_A}.sha256`, [
      SHA_A.slice(0, 63),
      `${SHA_A}0`,
      SHA_A.toUpperCase(),
      `${SHA_A.slice(0, 63)}A`,
      `${SHA_A.slice(0, 63)}g`,
      `${SHA_A.slice(0, 63)} `,
      ` ${SHA_A.slice(0, 63)}`,
      `0x${SHA_A.slice(0, 62)}`,
      `${SHA_A.slice(0, 32)}-${SHA_A.slice(33)}`,
      `${SHA_A.slice(0, 63)}\n`,
      `${SHA_A}\n`,
      '\uFF10'.repeat(64), // full-width zeros
      'z'.repeat(64),
      '',
      5,
      null,
      true,
      [SHA_A],
    ]);
    expectMissingInvalid(`${SRC_B}.sha256`);
  });

  it('accepts the boundary values of a source', () => {
    expectChangeValid((file) => {
      set(file, `${SRC_A}.sha256`, '0'.repeat(64));
      set(file, `${SRC_B}.sha256`, 'f'.repeat(64));
    });
    expectChangeValid((file) => {
      set(file, `${SRC_A}.sha256`, SHA_C);
      set(file, `${SRC_B}.sha256`, SHA_C); // two sources with the same content are allowed (C80)
    });
    expectChangeValid((file) => {
      set(file, `${SRC_A}.byteLength`, 0);
      set(file, `${SRC_B}.byteLength`, Number.MAX_SAFE_INTEGER);
      set(file, `${SRC_A}.pageCount`, Number.MAX_SAFE_INTEGER);
      set(file, `${SH1}.source.pageIndex`, Number.MAX_SAFE_INTEGER - 1);
      set(file, `${SRC_A}.originalName`, '');
      set(file, `${SRC_B}.originalName`, '..\\..\\CON:evil?*<>|"\u0000.png'); // only a record of what the user picked
    });
    // a source that no sheet uses stays
    expectChangeValid((file) => {
      const id = FRESH;
      file.doc.sources[id] = { id, kind: 'tiff', file: `${id}.tif`, originalName: 'old.tif', byteLength: 7, sha256: SHA_A, pageCount: 12, importedAt: T_IMPORTED };
    });
  });
});

describe('an invalid file is refused with the path of the problem: sheets and rasters (V4, C84)', () => {
  it('a missing or unknown property of a sheet', () => {
    for (const key of ['name', 'source', 'raster', 'rotation', 'calibration', 'nextRunNumber']) expectMissingInvalid(`${SH1}.${key}`);
    for (const key of ['name', 'source', 'raster', 'rotation', 'calibration', 'nextRunNumber']) expectMissingInvalid(`${SH3}.${key}`);
    expectEachInvalid(`${SH1}.colour`, ['red']);
    expectEachInvalid(`${SH2}.extra`, [null]);
    expectEachInvalid(`${SH3}.feetPerPixel`, [0.2]); // nothing derived is ever stored
    expectEachInvalid(`${SH1}.lengthFt`, [230]);
  });

  it('name and rotation', () => {
    expectEachInvalid(`${SH1}.name`, ['', ' ', '\t', '\u00A0\u2003', ...NOT_A_STRING]);
    expectEachInvalid(`${SH2}.rotation`, [45, 360, -90, 90.5, 1, '90', null, true, [90]]);
  });

  it('the page of the source', () => {
    expectEachInvalid(`${SH1}.source`, NOT_AN_OBJECT);
    expectMissingInvalid(`${SH1}.source.sourceId`);
    expectMissingInvalid(`${SH1}.source.pageIndex`);
    expectEachInvalid(`${SH1}.source.extra`, [0]);
    // a source that does not exist: reported at the sheet's sourceId
    expectEachInvalid(`${SH1}.source.sourceId`, ['NoSuchSrc001', ID.sht1, ID.doc, 'constructor', 'toString', '__proto__', '', 5, null, {}]);
    // outside the pages of its source: source A has 3 pages, source B has 1
    expectEachInvalid(`${SH1}.source.pageIndex`, [3, 4, -1, 0.5, 2.0000000000000004, '0', null, true, 1e9]);
    expectEachInvalid(`${SH3}.source.pageIndex`, [1]);
  });
});

describe('an invalid file is refused with the path of the problem: rasters (V4, C84)', () => {
  const RASTER_KEYS = ['widthPx', 'heightPx', 'pxPerInch', 'pxPerPoint', 'orientationTag', 'orientationApplied', 'pdfPage'];

  it('a missing or unknown property of a raster', () => {
    for (const key of RASTER_KEYS) {
      expectMissingInvalid(`${SH1}.raster.${key}`); // a PDF page
      expectMissingInvalid(`${SH3}.raster.${key}`); // an image
    }
    expectEachInvalid(`${SH1}.raster`, NOT_AN_OBJECT);
    expectEachInvalid(`${SH1}.raster.extra`, [null]);
    expectEachInvalid(`${SH3}.raster.dpi`, [300]);
    expectEachInvalid(`${SH3}.raster.orientation`, [6]);
  });

  it('a size that is not a positive safe integer', () => {
    for (const key of ['widthPx', 'heightPx']) {
      expectEachInvalid(`${SH3}.raster.${key}`, [0, -1, -4000, 1.5, 4000.5, 2 ** 53, 1e300, '4000', null, true, [4000]]);
    }
    expectEachInvalid(`${SH1}.raster.widthPx`, [0, 14400.5, '14400']);
  });

  it('a resolution that is neither null nor greater than 0', () => {
    expectEachInvalid(`${SH1}.raster.pxPerInch`, [0, -0, -1, -300, '300', true, {}, []]);
    expectEachInvalid(`${SH3}.raster.pxPerInch`, [0, -96, '96']);
    expectEachInvalid(`${SH1}.raster.pxPerPoint`, [0, -0, -1, '4', true, {}]);
  });

  it('an orientation tag that is not null or an integer from 0 to 65535', () => {
    expectEachInvalid(`${SH3}.raster.orientationTag`, [-1, 0.5, 6.5, 65536, 65535.5, 1e9, '6', true, {}, [6]]);
    expectEachInvalid(`${SH1}.raster.orientationTag`, ['1', -1, 1.5]); // the type and range come before the tie with pdfPage
  });

  it('orientationApplied that is not exactly false', () => {
    for (const sheet of [SH1, SH3]) expectEachInvalid(`${sheet}.raster.orientationApplied`, [true, null, 0, 1, 'false', '', {}, []]);
  });

  it('a PDF page record of the wrong shape', () => {
    expectEachInvalid(`${SH1}.raster.pdfPage`, [5, 'x', true, []]);
    expectEachInvalid(`${SH3}.raster.pdfPage`, [5, 'x', true, []]);
    for (const key of ['view', 'rotate', 'userUnit']) expectMissingInvalid(`${SH1}.raster.pdfPage.${key}`);
    expectEachInvalid(`${SH1}.raster.pdfPage.extra`, [null]);
    expectEachInvalid(`${SH2}.raster.pdfPage.mediaBox`, [[0, 0, 612, 792]]);
    // view: exactly four entries
    expectEachInvalid(`${SH1}.raster.pdfPage.view`, [[0, 0, 3456], [0, 0, 3456, 2592, 0], [], 'x', null, 5, true, {}, { 0: 0, 1: 0, 2: 3456, 3: 2592, length: 4 }]);
    // each entry a finite number
    for (const index of [0, 1, 2, 3]) {
      expectEachInvalid(`${SH1}.raster.pdfPage.view.${index}`, ['0', null, true, [], {}]);
    }
    expectEachInvalid(`${SH1}.raster.pdfPage.rotate`, [45, 360, -90, 90.5, 1, '90', null, true]);
    expectEachInvalid(`${SH1}.raster.pdfPage.userUnit`, [0, -0, -1, -5e-324, '1', null, true]);
  });

  it('the three ties between pxPerPoint, pdfPage and orientationTag are reported at pdfPage, the later place', () => {
    // pdfPage given while pxPerPoint is null
    expectEachInvalid(`${SH3}.raster.pdfPage`, [{ view: [0, 0, 960, 720], rotate: 0, userUnit: 1 }]);
    expectEachInvalid(`${SH1}.raster.pxPerPoint`, [null], `${SH1}.raster.pdfPage`);
    // pdfPage null while pxPerPoint is not
    expectEachInvalid(`${SH1}.raster.pdfPage`, [null]);
    expectEachInvalid(`${SH3}.raster.pxPerPoint`, [4, 300 / 72], `${SH3}.raster.pdfPage`);
    // an orientation tag on a PDF page
    expectEachInvalid(`${SH1}.raster.orientationTag`, [0, 1, 6, 65535], `${SH1}.raster.pdfPage`);
    // an image raster where a PDF raster was: both ties at once, same place
    expectChangeInvalid((file) => {
      const raster = imageRaster(14400, 10800, 300, 6);
      raster.pdfPage = { view: [0, 0, 3456, 2592], rotate: 0, userUnit: 1 };
      set(file, `${SH1}.raster`, raster);
    }, `${SH1}.raster.pdfPage`);
  });

  it('ties the raster to the kind of its source, and pxPerInch to 72 x pxPerPoint on a PDF page (C103)', () => {
    // SH1 and SH2 are pages of the PDF source, SH3 is the PNG (helpers.ts). Settled before version 1 froze:
    // each tie is reported at the raster field that breaks it.
    expectChangeInvalid((file) => {
      set(file, `${SH1}.raster`, imageRaster(14400, 10800, 300, 6)); // an image-shaped raster on a PDF page
    }, `${SH1}.raster.pxPerPoint`);
    expectChangeInvalid((file) => {
      set(file, `${SH3}.raster`, pdfRaster(4000, 3000)); // a PDF-shaped raster on the PNG
    }, `${SH3}.raster.pxPerPoint`);
    expectEachInvalid(`${SH1}.raster.pxPerInch`, [150, null, 300 + 2 ** -44], `${SH1}.raster.pxPerInch`); // pxPerPoint is still 300 / 72
    expectEachInvalid(`${SH2}.raster.pxPerPoint`, [1], `${SH2}.raster.pxPerInch`); // pxPerInch is still 300
    // and for a source of kind tiff
    expectChangeInvalid((file) => {
      set(file, `${SRC_B}.kind`, 'tiff');
      set(file, `${SRC_B}.file`, `${ID.srcB}.tif`);
      set(file, `${SH3}.raster`, pdfRaster(4000, 3000));
    }, `${SH3}.raster.pxPerPoint`);
    // what holds every tie is valid: a PDF page at another resolution, an image with any resolution or none
    expectChangeValid((file) => {
      set(file, `${SH2}.raster.pxPerPoint`, 2);
      set(file, `${SH2}.raster.pxPerInch`, 144);
    });
    expectChangeValid((file) => {
      set(file, `${SRC_B}.kind`, 'tiff');
      set(file, `${SRC_B}.file`, `${ID.srcB}.tif`);
      set(file, `${SH3}.raster.pxPerInch`, null);
    });
  });

  it('accepts every documented raster, at and beside the limits', () => {
    // an image: any tag from 0 to 65535 is recorded, also outside 1 to 8; resolution known or not
    for (const tag of [null, 0, 1, 6, 8, 9, 255, 65535]) {
      for (const pxPerInch of [null, 96, 0.5, 5e-324, 1.7976931348623157e308]) {
        expectChangeValid((file) => {
          set(file, `${SH3}.raster`, imageRaster(4000, 3000, pxPerInch, tag));
        });
      }
    }
    // sizes: 1 x 1 and the largest safe integer (an uncalibrated sheet: no points to fit inside)
    expectChangeValid((file) => {
      set(file, `${SH3}.raster`, imageRaster(1, 1));
    });
    expectChangeValid((file) => {
      set(file, `${SH3}.raster`, imageRaster(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 1200, 3));
    });
    // a PDF page: every rotate, any positive userUnit, any finite view (also negative and unordered)
    for (const rotate of [0, 90, 180, 270] as const) {
      for (const userUnit of [1, 2, 0.5, 5e-324, 1e300]) {
        expectChangeValid((file) => {
          const raster = pdfRaster();
          raster.pdfPage = { view: [594, 828.5, -18, -36.5], rotate, userUnit };
          set(file, `${SH2}.raster`, raster);
        });
      }
    }
    expectChangeValid((file) => {
      const raster = pdfRaster();
      raster.pxPerPoint = 5e-324;
      raster.pxPerInch = 72 * 5e-324; // the tie of C103
      raster.pdfPage = { view: [0, 0, 0, 0], rotate: 0, userUnit: 1 };
      set(file, `${SH1}.raster`, raster);
    });
  });

  it('keeps an image raster (tag 6, no PDF page) and a PDF raster (userUnit 2, rotate 90) unchanged through a round trip', () => {
    const file = goodFile();
    const pdf = pdfRaster();
    pdf.pdfPage = { view: [-18, 36.5, 594, 828.5], rotate: 90, userUnit: 2 };
    set(file, `${SH2}.raster`, pdf);
    const result = parseProjectFile(serializeProjectFile(file as ProjectFile));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.doc.sheets[ID.sht3]?.raster).toStrictEqual({
      widthPx: 4000,
      heightPx: 3000,
      pxPerInch: null,
      pxPerPoint: null,
      orientationTag: 6,
      orientationApplied: false,
      pdfPage: null,
    });
    expect(result.file.doc.sheets[ID.sht2]?.raster).toStrictEqual({
      widthPx: 14400,
      heightPx: 10800,
      pxPerInch: 300,
      pxPerPoint: 300 / 72,
      orientationTag: null,
      orientationApplied: false,
      pdfPage: { view: [-18, 36.5, 594, 828.5], rotate: 90, userUnit: 2 },
    });
    expectSameData(result.file, file);
  });
});

describe('an invalid file is refused with the path of the problem: calibrations (V5, C83)', () => {
  const CAL = `${SH1}.calibration`; // (100,100) to (400,500) on a 14400 x 10800 sheet

  it('a missing or unknown property, or a calibration that is not an object', () => {
    for (const key of ['a', 'b', 'aZoom', 'bZoom', 'distanceFt', 'enteredText', 'calibratedAt']) expectMissingInvalid(`${CAL}.${key}`);
    expectEachInvalid(CAL, [5, 'x', true, []]);
    expectEachInvalid(`${CAL}.extra`, [null]);
    expectEachInvalid(`${CAL}.feetPerPixel`, [0.2]); // derived, never stored
    expectEachInvalid(`${CAL}.zoom`, [2]);
    expectEachInvalid(`${SH3}.calibration`, [5, 'x', []]);
  });

  it('a point that is not two finite numbers', () => {
    for (const point of ['a', 'b']) {
      expectEachInvalid(`${CAL}.${point}`, NOT_AN_OBJECT);
      expectMissingInvalid(`${CAL}.${point}.x`);
      expectMissingInvalid(`${CAL}.${point}.y`);
      expectEachInvalid(`${CAL}.${point}.x`, ['100', null, true, []]);
      expectEachInvalid(`${CAL}.${point}.y`, ['100', null, true, {}]);
      expectEachInvalid(`${CAL}.${point}.extra`, [0]);
      expectEachInvalid(`${CAL}.${point}.id`, [FRESH]); // a calibration point is not a vertex
    }
  });

  it('a zoom that is not greater than 0 (C83)', () => {
    for (const zoom of ['aZoom', 'bZoom']) {
      expectEachInvalid(`${CAL}.${zoom}`, [0, -0, -1, -2, -5e-324, '2', null, true, [2]]);
      expectEachInvalid(`${SH2}.calibration.${zoom}`, [0, -0.125]);
    }
  });

  it('a distance that is not greater than 0, text that is not a string, a time that is not canonical', () => {
    expectEachInvalid(`${CAL}.distanceFt`, [0, -0, -5, -100, -5e-324, '100', null, true]);
    expectEachInvalid(`${CAL}.enteredText`, NOT_A_STRING);
    expectEachInvalid(`${CAL}.calibratedAt`, BAD_TIMESTAMPS);
  });

  it('points closer than 1 px, or a scale that rounds to 0, are reported at the calibration', () => {
    for (const b of [
      { x: 100, y: 100 }, // the same point
      { x: 100.5, y: 100 },
      { x: 100, y: 99.5 },
      { x: 100.7, y: 100.7 }, // 0.99 px on the diagonal
      { x: 100.99999999999999, y: 100 }, // one double short of 1 px
    ]) {
      expectEachInvalid(`${CAL}.b`, [b], CAL);
    }
    // 5e-324 ft over 500 px: the quotient is not representable and rounds to 0
    expect(5e-324 / 500).toBe(0);
    expectEachInvalid(`${CAL}.distanceFt`, [5e-324, 1e-323], CAL);
  });

  it('a point more than 1 px outside the sheet is reported at the point', () => {
    // sheet 1 is 14400 x 10800: allowed is -1 <= x <= 14401 and -1 <= y <= 10801
    const below = -1.0000000000000002; // the next double below -1
    const rightOf = 14401.000000000002; // the next double above 14401
    const under = 10801.000000000002;
    expect(below).toBeLessThan(-1);
    expect(rightOf).toBeGreaterThan(14401);
    expect(under).toBeGreaterThan(10801);
    expectEachInvalid(`${CAL}.a.x`, [below, -2, -1e9, rightOf, 14402, 1e300], `${CAL}.a`);
    expectEachInvalid(`${CAL}.a.y`, [below, -2, under, 10802, 1e300], `${CAL}.a`);
    expectEachInvalid(`${CAL}.b.x`, [below, rightOf, 20000], `${CAL}.b`);
    expectEachInvalid(`${CAL}.b.y`, [below, under, -1e300], `${CAL}.b`);
    // the limits are the sheet's own: on the 4000 x 3000 image a point at 4002 is outside
    expectChangeInvalid((file) => {
      set(file, `${SH3}.calibration`, { ...clone(get(file, CAL) as Bag), b: { x: 4002, y: 500 } });
    }, `${SH3}.calibration.b`);
    // a raster made smaller than its calibration
    expectEachInvalid(`${SH1}.raster.widthPx`, [398], `${CAL}.b`); // b.x is 400: more than 1 px beyond 398
    expectEachInvalid(`${SH1}.raster.heightPx`, [98], `${CAL}.a`); // a.y is 100
  });

  it('accepts a calibration exactly at every limit', () => {
    // points exactly 1 px outside, on all four sides
    expectChangeValid((file) => {
      set(file, `${CAL}.a`, { x: -1, y: -1 });
      set(file, `${CAL}.b`, { x: 14401, y: 10801 });
    });
    expectChangeValid((file) => {
      set(file, `${CAL}.a`, { x: 14401, y: -1 });
      set(file, `${CAL}.b`, { x: -1, y: 10801 });
    });
    // a raster exactly 1 px smaller than the farthest point
    expectChangeValid((file) => {
      set(file, `${SH1}.raster.widthPx`, 399);
      set(file, `${SH1}.raster.heightPx`, 499);
    });
    // a baseline of exactly 1 px
    expectChangeValid((file) => {
      set(file, `${CAL}.a`, { x: 10, y: 10 });
      set(file, `${CAL}.b`, { x: 11, y: 10 });
    });
    expectChangeValid((file) => {
      set(file, `${CAL}.a`, { x: 0, y: 0 });
      set(file, `${CAL}.b`, { x: 0.6, y: 0.8 }); // hypot is exactly 1
    });
    expect(Math.hypot(0.6, 0.8)).toBe(1);
    // any zoom above 0, however small or large, and unequal
    for (const [aZoom, bZoom] of [[5e-324, 1.7976931348623157e308], [0.125, 16], [1e-9, 1e9], [0.3333333333333333, 7.25]] as const) {
      expectChangeValid((file) => {
        set(file, `${CAL}.aZoom`, aZoom);
        set(file, `${CAL}.bZoom`, bZoom);
      });
    }
    // any distance above 0 whose scale is still a number: 5e-324 ft over 1 px, and a very large one
    expectChangeValid((file) => {
      set(file, `${CAL}.a`, { x: 10, y: 10 });
      set(file, `${CAL}.b`, { x: 11, y: 10 });
      set(file, `${CAL}.distanceFt`, 5e-324);
    });
    expectChangeValid((file) => {
      set(file, `${CAL}.distanceFt`, 1e300);
      set(file, `${CAL}.enteredText`, '');
    });
    expectChangeValid((file) => {
      set(file, `${CAL}.enteredText`, '100\' \u2032 \u{1F600} anything the user typed\n');
      set(file, `${CAL}.calibratedAt`, '2028-02-29T23:59:59.999Z');
    });
    // an image sheet may be calibrated, and a calibrated sheet may have no runs
    expectChangeValid((file) => {
      set(file, `${SH3}.calibration`, { ...clone(get(file, CAL) as Bag), a: { x: -1, y: -1 }, b: { x: 4001, y: 3001 } });
    });
    expectChangeValid((file) => {
      delete file.doc.runs[ID.run3];
      file.doc.runOrder = [ID.run1, ID.run2];
      set(file, `${SH2}.calibration`, null); // and a sheet without runs may lose its calibration
    });
  });

  it('keeps both zooms through a round trip, in the documented order (C83)', () => {
    const file = goodFile();
    set(file, `${CAL}.aZoom`, 0.3333333333333333);
    set(file, `${CAL}.bZoom`, 7.25);
    const text = serializeProjectFile(reversedKeys(file) as ProjectFile);
    const written = (JSON.parse(text) as { doc: { sheets: Record<string, { calibration: Bag }> } }).doc.sheets[ID.sht1]?.calibration ?? {};
    expect(Object.keys(written)).toEqual(['a', 'b', 'aZoom', 'bZoom', 'distanceFt', 'enteredText', 'calibratedAt']);
    const result = parseProjectFile(text);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.file.doc.sheets[ID.sht1]?.calibration?.aZoom).toBe(0.3333333333333333);
      expect(result.file.doc.sheets[ID.sht1]?.calibration?.bZoom).toBe(7.25);
      expect(result.file.doc.sheets[ID.sht2]?.calibration).toMatchObject({ aZoom: 1, bZoom: 4 });
    }
  });
});

describe('an invalid file is refused with the path of the problem: the order lists (V6, V9)', () => {
  it('a list that is not an array', () => {
    expectEachInvalid('doc.sheetOrder', [null, 5, 'x', true, {}, { 0: ID.sht1, 1: ID.sht2, 2: ID.sht3, length: 3 }]);
    expectEachInvalid('doc.runOrder', [null, 5, 'x', true, {}]);
  });

  it('a sheet or run missing from its list is reported at the list', () => {
    expectEachInvalid('doc.sheetOrder', [[], [ID.sht1, ID.sht2], [ID.sht2, ID.sht3], [ID.sht3]]);
    expectEachInvalid('doc.runOrder', [[], [ID.run1, ID.run2], [ID.run3, ID.run1], [ID.run2]]);
  });

  it('an entry that is not an id of the map, or occurs a second time, is reported at its index', () => {
    const sheets = [ID.sht1, ID.sht2, ID.sht3];
    for (const extra of ['NoSuchSheet1', ID.sht1, ID.sht3, ID.run1, ID.srcA, ID.doc, 'constructor', 'toString', '__proto__', '', 5, null, {}, [ID.sht1]]) {
      expectEachInvalid('doc.sheetOrder', [[...sheets, extra]], 'doc.sheetOrder.3');
    }
    expectEachInvalid('doc.sheetOrder', [[ID.sht1, ID.sht1, ID.sht2, ID.sht3]], 'doc.sheetOrder.1');
    expectEachInvalid('doc.sheetOrder', [[ID.sht3, ID.sht2, ID.sht1, ID.sht2]], 'doc.sheetOrder.3');
    const runs = [ID.run1, ID.run2, ID.run3];
    for (const extra of ['NoSuchRun001', ID.run1, ID.run3, ID.sht1, ID.v11, 'constructor', '__proto__', '', 5, null, {}]) {
      expectEachInvalid('doc.runOrder', [[...runs, extra]], 'doc.runOrder.3');
    }
    expectEachInvalid('doc.runOrder', [[ID.run2, ID.run2, ID.run1, ID.run3]], 'doc.runOrder.1');
    // a list that still names what is no longer in the map
    expectChangeInvalid((file) => {
      file.doc.runs = {};
    }, 'doc.runOrder.0');
    expectChangeInvalid((file) => {
      delete file.doc.runs[ID.run2];
    }, 'doc.runOrder.1');
    expectChangeInvalid((file) => {
      delete file.doc.sheets[ID.sht3];
    }, 'doc.sheetOrder.2');
  });

  it('accepts the entries in any order', () => {
    for (const order of [[ID.sht3, ID.sht2, ID.sht1], [ID.sht2, ID.sht1, ID.sht3], [ID.sht2, ID.sht3, ID.sht1]]) {
      expectChangeValid((file) => {
        file.doc.sheetOrder = [...order];
      });
    }
    for (const order of [[ID.run3, ID.run2, ID.run1], [ID.run2, ID.run3, ID.run1]]) {
      expectChangeValid((file) => {
        file.doc.runOrder = [...order];
      });
    }
  });
});

describe('an invalid file is refused with the path of the problem: runs (V7, C85)', () => {
  it('a missing or unknown property of a run', () => {
    for (const key of ['sheetId', 'number', 'vertices', 'props']) expectMissingInvalid(`${R1}.${key}`);
    expectEachInvalid(`${R1}.extra`, [null]);
    expectEachInvalid(`${R2}.lengthFt`, [10]); // lengths are derived, never stored
    expectEachInvalid(`${R3}.selected`, [true]);
    expectEachInvalid(`${R3}.name`, ['Run 1']);
  });

  it('a run on a sheet that does not exist, or is not calibrated, is reported at its sheetId', () => {
    expectEachInvalid(`${R1}.sheetId`, ['NoSuchSheet1', ID.srcA, ID.run1, ID.doc, 'constructor', 'toString', '__proto__', '', 5, null, {}]);
    // sheet 3 is not calibrated (its counter is raised so that the number is not a second problem)
    expectChangeInvalid((file) => {
      set(file, `${R3}.sheetId`, ID.sht3);
      set(file, `${SH3}.nextRunNumber`, 5);
    }, `${R3}.sheetId`);
    // a sheet that loses its calibration while it has runs: the first of its runs in the file
    expectEachInvalid(`${SH1}.calibration`, [null], `${R1}.sheetId`);
    expectEachInvalid(`${SH2}.calibration`, [null], `${R3}.sheetId`);
    // a sheet that is gone
    expectChangeInvalid((file) => {
      delete file.doc.sheets[ID.sht2];
      file.doc.sheetOrder = [ID.sht1, ID.sht3];
    }, `${R3}.sheetId`);
  });

  it('a number that is not a positive safe integer', () => {
    expectEachInvalid(`${R1}.number`, [0, -0, -1, 1.5, 0.5, 2 ** 53, 1e300, '1', null, true, [1]]);
    expectEachInvalid(`${R3}.number`, [0, 1.0000000000000002, '1']);
  });

  it('a number at or above its sheet\'s counter', () => {
    // sheet 1 counts 6: run numbers go up to 5
    expectEachInvalid(`${R2}.number`, [6, 7, 1000, Number.MAX_SAFE_INTEGER]);
    expectEachInvalid(`${R1}.number`, [6]);
    // sheet 2 counts 2
    expectEachInvalid(`${R3}.number`, [2, 3]);
    // a counter lowered to or below a number that is in use
    expectEachInvalid(`${SH1}.nextRunNumber`, [4, 3, 2], `${R2}.number`); // run 2 has number 4
    expectEachInvalid(`${SH1}.nextRunNumber`, [1], `${R1}.number`); // run 1 has number 1 and comes first
    expectEachInvalid(`${SH2}.nextRunNumber`, [1], `${R3}.number`);
    // a run moved to a sheet whose counter its number has not reached
    expectChangeInvalid((file) => {
      set(file, `${R2}.sheetId`, ID.sht2); // number 4 on a sheet that counts 2
    }, `${R2}.number`);
  });

  it('a number that an earlier run of the same sheet has is reported at the later run', () => {
    expectEachInvalid(`${R2}.number`, [1]); // run 1 has number 1
    expectEachInvalid(`${R1}.number`, [4], `${R2}.number`); // run 2 (later in the file) has number 4
    // run 2 joins sheet 2 with the number run 3 has there: run 3 comes later in the file
    expectChangeInvalid((file) => {
      set(file, `${R2}.sheetId`, ID.sht2);
      set(file, `${R2}.number`, 1);
    }, `${R3}.number`);
    // "earlier" is the order of the runs map in the text, not runOrder
    expectChangeInvalid((file) => {
      set(file, `${R2}.number`, 1);
      file.doc.runOrder = [ID.run2, ID.run1, ID.run3];
    }, `${R2}.number`);
  });

  it('a counter that is not a positive safe integer', () => {
    for (const sheet of [SH1, SH3]) {
      expectEachInvalid(`${sheet}.nextRunNumber`, [0, -0, -1, 1.5, 6.5, 2 ** 53, 1e300, '6', null, true, [6]]);
    }
  });

  it('accepts run numbers in any order with gaps, and the same number on different sheets', () => {
    expectChangeValid((file) => {
      set(file, `${R1}.number`, 5); // one below the counter
      set(file, `${R2}.number`, 2);
    });
    expectChangeValid((file) => {
      set(file, `${SH1}.nextRunNumber`, 5); // the counter just above the highest number in use
      set(file, `${SH2}.nextRunNumber`, Number.MAX_SAFE_INTEGER);
      set(file, `${R3}.number`, Number.MAX_SAFE_INTEGER - 1);
      set(file, `${SH3}.nextRunNumber`, 1000); // a sheet whose runs were all deleted keeps its counter
    });
    expectChangeValid((file) => {
      set(file, `${R2}.sheetId`, ID.sht2); // sheet 2 then has numbers 4 and 1, sheet 1 has 1
      set(file, `${SH2}.nextRunNumber`, 5);
    });
  });

  it('vertices that are not an array of at least 2', () => {
    const one = [{ id: ID.v11, x: 0, y: 0 }];
    expectEachInvalid(`${R1}.vertices`, [[], one, null, 5, 'x', true, {}, { 0: one[0], 1: one[0], length: 2 }]);
    expectEachInvalid(`${R3}.vertices`, [[], [{ id: ID.v31, x: 0, y: 0 }]]);
  });

  it('a vertex that is not an id and two finite numbers', () => {
    for (const index of [0, 1, 2]) {
      expectEachInvalid(`${R1}.vertices.${index}`, NOT_AN_OBJECT);
      for (const key of ['id', 'x', 'y']) expectMissingInvalid(`${R1}.vertices.${index}.${key}`);
      expectEachInvalid(`${R1}.vertices.${index}.x`, ['0', null, true, []]);
      expectEachInvalid(`${R1}.vertices.${index}.y`, ['0', null, true, {}]);
      expectEachInvalid(`${R1}.vertices.${index}.id`, [5, null, true, '', 'short', 'Ab3xK9mQ2pL_', 'Ab3xK9mQ2pLw7', {}]);
      expectEachInvalid(`${R1}.vertices.${index}.extra`, [null]);
      expectEachInvalid(`${R1}.vertices.${index}.z`, [0]);
    }
  });

  it('two consecutive vertices closer than 1e-6 px are reported at the second of them', () => {
    // run 1 goes (0,0) -> (300,400) -> (300,1000)
    const near: readonly (readonly [number, number])[] = [
      [0, 0], // the same point
      [0, 5e-7],
      [5e-7, 0],
      [6e-7, 6e-7], // 0.85e-6 on the diagonal
      [0, 9.999999999999997e-7], // just short of 1e-6
      [-9.99e-7, 0],
    ];
    for (const [x, y] of near) {
      expectEachInvalid(`${R1}.vertices.1`, [{ id: ID.v12, x, y }]);
    }
    expectEachInvalid(`${R1}.vertices.2`, [{ id: ID.v13, x: 300, y: 400 }, { id: ID.v13, x: 300.0000005, y: 400 }]);
    expectEachInvalid(`${R1}.vertices.0`, [{ id: ID.v11, x: 300, y: 400 }], `${R1}.vertices.1`); // the pair (0, 1): the second is index 1
    expectEachInvalid(`${R2}.vertices.1`, [{ id: ID.v22, x: 0, y: 0 }]);
    // far from the origin two different doubles can still be closer than 1e-6
    expectChangeInvalid((file) => {
      set(file, `${R3}.vertices`, [
        { id: ID.v31, x: 14400, y: 10800 },
        { id: ID.v32, x: 14400.000000000002, y: 10800 },
      ]);
    }, `${R3}.vertices.1`);
  });

  it('accepts segments of exactly 1e-6 px, vertices anywhere, and a path that returns to a point', () => {
    expect(Math.hypot(1e-6, 0)).toBe(1e-6);
    expectChangeValid((file) => {
      set(file, `${R2}.vertices.1`, { id: ID.v22, x: 1e-6, y: 0 });
    });
    expectChangeValid((file) => {
      set(file, `${R2}.vertices.1`, { id: ID.v22, x: 0, y: -1e-6 });
    });
    expectChangeValid((file) => {
      set(file, `${R2}.vertices.1`, { id: ID.v22, x: 7.1e-7, y: 7.1e-7 }); // 1.004e-6 on the diagonal
    });
    expectChangeValid((file) => {
      // far outside the sheet rectangle, and back to the starting point: only consecutive vertices are compared
      set(file, `${R1}.vertices`, [
        { id: ID.v11, x: -1e15, y: 1e300 },
        { id: ID.v12, x: 5, y: 5 },
        { id: ID.v13, x: -1e15, y: 1e300 },
      ]);
    });
    expectChangeValid((file) => {
      const vertices = [];
      for (let i = 0; i < 5000; i += 1) vertices.push({ id: mkId('Lng', i), x: i * 2.5, y: (i % 2) * 3 });
      set(file, `${R3}.vertices`, vertices);
    });
  });

  it('props that is not null', () => {
    expectEachInvalid(`${R1}.props`, [{}, 0, '', 'x', false, [], { system: 'CHW' }]);
    expectEachInvalid(`${R3}.props`, [{ size: 4 }]);
  });
});

describe('the first problem in the documented walk', () => {
  it('known properties in interface order, each checked completely before the next', () => {
    expectChangeInvalid((file) => {
      set(file, 'savedAt', 'yesterday');
      set(file, 'appVersion', 5);
    }, 'appVersion');
    expectChangeInvalid((file) => {
      set(file, 'view.currentSheetId', 5);
      set(file, 'doc.runOrder', []);
    }, 'doc.runOrder');
    expectChangeInvalid((file) => {
      set(file, 'doc.runOrder', []);
      set(file, 'doc.info.name', '');
    }, 'doc.info.name');
    expectChangeInvalid((file) => {
      set(file, `${SH1}.nextRunNumber`, 0);
      set(file, `${SH1}.raster.widthPx`, 0);
      set(file, `${SH1}.name`, '');
    }, `${SH1}.name`);
    expectChangeInvalid((file) => {
      set(file, `${R1}.props`, {});
      set(file, `${R1}.vertices.2.y`, 'x');
      set(file, `${R1}.vertices.1.x`, 'x');
    }, `${R1}.vertices.1.x`);
  });

  it('known properties before unknown ones; map entries in the order of the text', () => {
    expectChangeInvalid((file) => {
      set(file, 'doc.aaa', 1); // unknown, although it sorts first
      set(file, 'doc.runOrder', 5);
    }, 'doc.runOrder');
    expectChangeInvalid((file) => {
      set(file, 'aaa', 1);
      set(file, `${VIEW1}.zoom`, 0);
    }, `${VIEW1}.zoom`);
    expectChangeInvalid((file) => {
      set(file, `${SH3}.name`, '');
      set(file, `${SH2}.name`, '');
    }, `${SH2}.name`);
    // the same two problems with the map written in the other order
    expectChangeInvalid((file) => {
      set(file, `${SH3}.name`, '');
      set(file, `${SH2}.name`, '');
      file.doc.sheets = { [ID.sht3]: file.doc.sheets[ID.sht3], [ID.sht2]: file.doc.sheets[ID.sht2], [ID.sht1]: file.doc.sheets[ID.sht1] } as MutableDoc['sheets'];
    }, `${SH3}.name`);
  });
});

// ---------------------------------------------------------------------------
// validateProjectDoc
// ---------------------------------------------------------------------------

describe('validateProjectDoc', () => {
  it('accepts a valid document with exactly { ok: true }', () => {
    expect(validateProjectDoc(baseDoc())).toStrictEqual({ ok: true });
    expect(validateProjectDoc(emptyDoc())).toStrictEqual({ ok: true });
    expect(validateProjectDoc(newProjectDoc({ name: 'Riverside Clinic' }, () => 'Ab3xK9mQ2pLw', T_CREATED))).toStrictEqual({ ok: true });
    expect(validateProjectDoc(reversedKeys(baseDoc()))).toStrictEqual({ ok: true }); // the order of properties is not a rule
    expect(validateProjectDoc(deepFreeze(baseDoc()))).toStrictEqual({ ok: true }); // the store hands it frozen documents
  });

  it('matches the documented examples', () => {
    const doc = baseDoc();
    const result = validateProjectDoc({ ...doc, runOrder: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.path).toBe('doc.runOrder');
    const nothing = validateProjectDoc(null);
    expect(nothing.ok).toBe(false);
    if (!nothing.ok) {
      expect(nothing.path).toBe('doc');
      expect(nothing.problem.length).toBeGreaterThan(0);
    }
  });

  it('reports a value that is not an object at all at the path doc', () => {
    for (const value of [null, undefined, 0, 5, NaN, '', 'x', true, false, [], [baseDoc()], 10n, Symbol('doc')]) {
      const result = validateProjectDoc(value);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.path).toBe('doc');
        expect(typeof result.problem).toBe('string');
        expect(result.problem.length).toBeGreaterThan(0);
        expect(Object.keys(result).sort()).toEqual(['ok', 'path', 'problem']);
      }
    }
  });

  it('reports the first missing property of something that is an object but not a document', () => {
    for (const value of [{}, goodFile(), { doc: baseDoc() }, new Date(0), new Map(), /x/]) {
      const result = validateProjectDoc(value);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.path).toBe('doc.id');
    }
  });

  it('refuses a known property that is present but undefined, at its path', () => {
    for (const path of ['doc.id', 'doc.info', 'doc.info.notes', 'doc.sources', `${SRC_A}.sha256`, `${SH1}.calibration`, `${SH1}.raster.pdfPage`, `${SH1}.nextRunNumber`, `${R1}.number`, `${R1}.props`, 'doc.runOrder']) {
      expectEachInvalid(path, [undefined]);
    }
  });

  it('refuses an unknown property that is present but undefined, at its path (C100)', () => {
    // No JSON text can carry such a property (the reader never sees one), so the writer and the document check are
    // the two ways in. A property that is present is present, whatever its value: it is not dropped silently.
    for (const path of ['doc.extra', 'doc.info.extra', `${SRC_A}.extra`, `${SH1}.extra`, `${SH1}.raster.extra`, `${SH1}.calibration.extra`, `${R1}.extra`, `${R1}.vertices.0.extra`]) {
      const file = goodFile();
      set(file, path, undefined);
      const error = expectCoreError(() => serializeProjectFile(file as ProjectFile), 'INVALID_PROJECT_FILE');
      expectPathMessage(error.message, path, `serializeProjectFile (${path})`);
      expect(validateProjectDoc(file.doc), path).toMatchObject({ ok: false, path });
    }
    for (const path of ['extra', 'view.extra', `${VIEW1}.extra`]) {
      const file = goodFile();
      set(file, path, undefined);
      const error = expectCoreError(() => serializeProjectFile(file as ProjectFile), 'INVALID_PROJECT_FILE');
      expectPathMessage(error.message, path, `serializeProjectFile (${path})`);
    }
  });

  it('only reads its argument: not modified, not frozen, not kept', () => {
    const doc = baseDoc();
    const copy = clone(doc);
    expect(validateProjectDoc(doc)).toStrictEqual({ ok: true });
    expectSameData(doc, copy);
    expectNothingFrozen(doc);
    // a later change to the object changes a later answer: nothing was cached
    doc.runOrder = [];
    expect(validateProjectDoc(doc)).toMatchObject({ ok: false, path: 'doc.runOrder' });
    doc.runOrder = [ID.run1, ID.run2, ID.run3];
    expect(validateProjectDoc(doc)).toStrictEqual({ ok: true });
    // an invalid document is left as it is as well
    const broken = baseDoc();
    set(broken, `runs.${ID.run1}.vertices.1.x`, NaN);
    const brokenCopy = clone(broken);
    expect(validateProjectDoc(broken)).toMatchObject({ ok: false, path: `${R1}.vertices.1.x` });
    expectSameData(broken, brokenCopy);
    expectNothingFrozen(broken);
  });

  it('never throws, whatever it is given', () => {
    // a structure that contains itself
    const cyclic = baseDoc() as unknown as Bag;
    cyclic.info = cyclic;
    expect(validateProjectDoc(cyclic).ok).toBe(false);
    const loop = baseDoc();
    set(loop, `runs.${ID.run1}.props`, loop);
    expect(validateProjectDoc(loop)).toMatchObject({ ok: false, path: `${R1}.props` });
    // nesting far deeper than any call stack
    let deep: unknown = null;
    for (let i = 0; i < 200_000; i += 1) deep = { deeper: deep };
    const nested = baseDoc();
    set(nested, 'info.notes', deep);
    expect(validateProjectDoc(nested)).toMatchObject({ ok: false, path: 'doc.info.notes' });
    const nestedUnknown = baseDoc();
    set(nestedUnknown, 'extra', deep);
    expect(validateProjectDoc(nestedUnknown)).toMatchObject({ ok: false, path: 'doc.extra' });
    expect(validateProjectDoc(deep).ok).toBe(false);
    // a very large array where a small one belongs
    const wide = baseDoc();
    set(wide, 'sheetOrder', new Array(1_000_000).fill(ID.sht1));
    expect(validateProjectDoc(wide).ok).toBe(false);
  });

  it('refuses an array with a hole in it: a hole is not a value, and JSON would write null for it', () => {
    // An array can have the right length and still lack an entry (`delete list[1]`, `new Array(4)`). Methods such
    // as `every` skip a hole, so a check built on them would let it through, and the writer would then write a
    // `null` that the reader refuses on the day the project is reopened (C73). No JSON text carries a hole, so the
    // document check and the writer are the two ways in. C104 names the place: a hole is an entry whose value is
    // undefined, reported at its own index, `<array path>.<index>`.
    const cases: readonly (readonly [string, (file: MutableFile) => void])[] = [
      [
        `${SH1}.raster.pdfPage.view.2`,
        (file) => {
          delete (get(file, `${SH1}.raster.pdfPage.view`) as unknown[])[2];
        },
      ],
      [
        `${SH1}.raster.pdfPage.view.3`,
        (file) => {
          delete (get(file, `${SH1}.raster.pdfPage.view`) as unknown[])[3];
        },
      ],
      [
        `${SH1}.raster.pdfPage.view.0`,
        (file) => {
          set(file, `${SH1}.raster.pdfPage.view`, new Array(4)); // four holes: the first is reported
        },
      ],
      [
        `${R1}.vertices.1`,
        (file) => {
          delete (get(file, `${R1}.vertices`) as unknown[])[1]; // still three long
        },
      ],
      [
        `${R2}.vertices.2`,
        (file) => {
          (get(file, `${R2}.vertices`) as unknown[]).length = 3; // two vertices and a hole at the end
        },
      ],
      [
        'doc.sheetOrder.3',
        (file) => {
          const order = [ID.sht1, ID.sht2, ID.sht3, ID.sht3];
          delete order[3]; // every sheet once, and a hole
          set(file, 'doc.sheetOrder', order);
        },
      ],
      [
        'doc.runOrder.0',
        (file) => {
          delete (get(file, 'doc.runOrder') as unknown[])[0]; // the right length, the first entry missing
        },
      ],
    ];
    for (const [holePath, change] of cases) {
      const file = goodFile();
      change(file);
      const verdict = validateProjectDoc(file.doc);
      expect(verdict.ok, holePath).toBe(false);
      if (verdict.ok) continue;
      expect(verdict.path, `the hole at ${holePath}`).toBe(holePath);
      const error = expectCoreError(() => serializeProjectFile(file as ProjectFile), 'INVALID_PROJECT_FILE');
      expect(error.message).toBe(`${verdict.path}: ${verdict.problem}`);
    }
    // a stated undefined is the same entry, at the same place (C100 says so for properties; C104 for entries)
    const stated = goodFile();
    set(stated, `${SH1}.raster.pdfPage.view`, [0, 0, undefined, 2592]);
    const statedVerdict = validateProjectDoc(stated.doc);
    expect(statedVerdict.ok).toBe(false);
    if (!statedVerdict.ok) expect(statedVerdict.path).toBe(`${SH1}.raster.pdfPage.view.2`);
    // the number of entries is still looked at before the entries: four numbers and a hole are five entries
    const five = goodFile();
    (get(five, `${SH1}.raster.pdfPage.view`) as unknown[]).length = 5;
    const fiveVerdict = validateProjectDoc(five.doc);
    expect(fiveVerdict.ok).toBe(false);
    if (!fiveVerdict.ok) expect(fiveVerdict.path).toBe(`${SH1}.raster.pdfPage.view`);
    // the same in the view block, which only the writer checks
    const file = goodFile();
    const entries = file.view.sheets as unknown as Bag;
    entries[ID.sht1] = new Array(3);
    const error = expectCoreError(() => serializeProjectFile(file as ProjectFile), 'INVALID_PROJECT_FILE');
    expectPathMessage(error.message, VIEW1, 'serializeProjectFile');
  });

  it('accepts every document the reference model can reach, and the writer and reader agree (property)', () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        expect(validateProjectDoc(doc)).toStrictEqual({ ok: true });
        expect(validateProjectDoc(deepFreeze(clone(doc)))).toStrictEqual({ ok: true });
      }),
      RUNS,
    );
  });

  it('agrees with the writer about any value at all (property)', () => {
    fc.assert(
      fc.property(fc.oneof(fc.anything(), fc.jsonValue(), fc.object()), (value) => {
        const verdict = validateProjectDoc(value);
        expect(typeof verdict.ok).toBe('boolean');
        const file = { format: 'pipe-takeoff-project', schemaVersion: 1, appVersion: '0.1.0', savedAt: T_SAVED, doc: value, view: { currentSheetId: null, sheets: {} } };
        if (verdict.ok) {
          expect(() => serializeProjectFile(file as never)).not.toThrow();
        } else {
          expect(verdict.path === 'doc' || verdict.path.startsWith('doc.')).toBe(true);
          expect(verdict.problem.length).toBeGreaterThan(0);
          const error = expectCoreError(() => serializeProjectFile(file as never), 'INVALID_PROJECT_FILE');
          expect(error.message.startsWith(`${verdict.path}: `)).toBe(true);
        }
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// Properties over random valid files
// ---------------------------------------------------------------------------

/** The documented canonical text, built a second time: every object written out in the documented order. */
function canonicalText(file: MutableFile): string {
  const d = file.doc;
  const need = <T>(value: T | undefined): T => {
    if (value === undefined) throw new Error('fixture bug: an order list names something that is not there');
    return value;
  };
  const sources: Bag = {};
  for (const id of Object.keys(d.sources).sort()) {
    const s = need(d.sources[id]);
    sources[id] = { id: s.id, kind: s.kind, file: s.file, originalName: s.originalName, byteLength: s.byteLength, sha256: s.sha256, pageCount: s.pageCount, importedAt: s.importedAt };
  }
  const sheets: Bag = {};
  for (const id of d.sheetOrder) {
    const s = need(d.sheets[id]);
    const r = s.raster;
    const c = s.calibration;
    sheets[id] = {
      id: s.id,
      name: s.name,
      source: { sourceId: s.source.sourceId, pageIndex: s.source.pageIndex },
      raster: {
        widthPx: r.widthPx,
        heightPx: r.heightPx,
        pxPerInch: r.pxPerInch,
        pxPerPoint: r.pxPerPoint,
        orientationTag: r.orientationTag,
        orientationApplied: r.orientationApplied,
        pdfPage: r.pdfPage === null ? null : { view: [...r.pdfPage.view], rotate: r.pdfPage.rotate, userUnit: r.pdfPage.userUnit },
      },
      rotation: s.rotation,
      calibration:
        c === null
          ? null
          : { a: { x: c.a.x, y: c.a.y }, b: { x: c.b.x, y: c.b.y }, aZoom: c.aZoom, bZoom: c.bZoom, distanceFt: c.distanceFt, enteredText: c.enteredText, calibratedAt: c.calibratedAt },
      nextRunNumber: s.nextRunNumber,
    };
  }
  const runs: Bag = {};
  for (const id of d.runOrder) {
    const r = need(d.runs[id]);
    runs[id] = { id: r.id, sheetId: r.sheetId, number: r.number, vertices: r.vertices.map((v) => ({ id: v.id, x: v.x, y: v.y })), props: r.props };
  }
  const viewSheets: Bag = {};
  for (const id of Object.keys(file.view.sheets).sort()) {
    const v = need(file.view.sheets[id]);
    viewSheets[id] = { zoom: v.zoom, cx: v.cx, cy: v.cy };
  }
  const canonical = {
    format: file.format,
    schemaVersion: file.schemaVersion,
    appVersion: file.appVersion,
    savedAt: file.savedAt,
    doc: {
      id: d.id,
      info: { name: d.info.name, jobNumber: d.info.jobNumber, takeoffBy: d.info.takeoffBy, notes: d.info.notes, createdAt: d.info.createdAt },
      sources,
      sheets,
      sheetOrder: [...d.sheetOrder],
      runs,
      runOrder: [...d.runOrder],
    },
    view: { currentSheetId: file.view.currentSheetId, sheets: viewSheets },
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

/** Every object of a file that has a fixed set of properties, and the four maps, each with its path ('' is the file). */
function nodesOf(file: MutableFile): { records: { path: string; node: Bag }[]; maps: { path: string; node: Bag }[] } {
  const records: { path: string; node: Bag }[] = [];
  const add = (path: string, node: unknown): void => {
    records.push({ path, node: node as Bag });
  };
  add('', file);
  add('doc', file.doc);
  add('doc.info', file.doc.info);
  for (const [id, source] of Object.entries(file.doc.sources)) add(`doc.sources.${id}`, source);
  for (const [id, sheet] of Object.entries(file.doc.sheets)) {
    const at = `doc.sheets.${id}`;
    add(at, sheet);
    add(`${at}.source`, sheet.source);
    add(`${at}.raster`, sheet.raster);
    if (sheet.raster.pdfPage !== null) add(`${at}.raster.pdfPage`, sheet.raster.pdfPage);
    if (sheet.calibration !== null) {
      add(`${at}.calibration`, sheet.calibration);
      add(`${at}.calibration.a`, sheet.calibration.a);
      add(`${at}.calibration.b`, sheet.calibration.b);
    }
  }
  for (const [id, run] of Object.entries(file.doc.runs)) {
    add(`doc.runs.${id}`, run);
    run.vertices.forEach((vertex, i) => add(`doc.runs.${id}.vertices.${i}`, vertex));
  }
  add('view', file.view);
  for (const [id, entry] of Object.entries(file.view.sheets)) add(`view.sheets.${id}`, entry);
  const maps = [
    { path: 'doc.sources', node: file.doc.sources as Bag },
    { path: 'doc.sheets', node: file.doc.sheets as Bag },
    { path: 'doc.runs', node: file.doc.runs as Bag },
    { path: 'view.sheets', node: file.view.sheets as Bag },
  ];
  return { records, maps };
}

describe('project files: random valid files (properties)', () => {
  it('the fixture and the canonical builder agree with the hand-written text (a check of the test itself)', () => {
    const file = goodFile();
    expect(serializeProjectFile(file as ProjectFile)).toBe(canonicalText(file));
  });

  it('write, read, write again: the same file and the same text, whatever the order of the properties', () => {
    fc.assert(
      fc.property(fileArb, (file) => {
        const original = clone(file);
        expect(validateProjectDoc(file.doc)).toStrictEqual({ ok: true });
        const text = serializeProjectFile(file as ProjectFile);
        expectSameData(file, original); // the argument is not modified
        // canonical: the documented order, 2 spaces, one line feed
        expect(text).toBe(canonicalText(file));
        // deterministic: deep-equal files give identical text
        expect(serializeProjectFile(clone(file) as ProjectFile)).toBe(text);
        expect(serializeProjectFile(reversedKeys(file) as ProjectFile)).toBe(text);
        // lossless
        const read = parseProjectFile(text);
        if (!read.ok) throw new Error(`the writer's own text was refused: ${read.code}: ${read.message}`);
        expect('migratedFrom' in read).toBe(false);
        expectSameData(read.file, file);
        expectNothingFrozen(read.file);
        expect(serializeProjectFile(read.file)).toBe(text);
        // the reader does not depend on the writer's layout
        for (const other of [JSON.stringify(reversedKeys(file)), `\uFEFF${JSON.stringify(file, null, '\t')}`]) {
          const again = parseProjectFile(other);
          if (!again.ok) throw new Error(`equivalent JSON was refused: ${again.code}: ${again.message}`);
          expectSameData(again.file, file);
        }
      }),
      RUNS,
    );
  });

  it('a missing property or an unknown one, anywhere in a valid file, is refused at its path by all three', () => {
    const UNKNOWN = ['extra', 'colour', 'lengthFt', 'toString', 'constructor', '__proto__', 'id2', 'X'];
    let deletions = 0;
    let additions = 0;
    fc.assert(
      fc.property(fileArb, fc.nat(), fc.nat(), fc.constantFrom(...UNKNOWN), fc.constantFrom('delete', 'add', 'add-to-map'), fc.constantFrom(null, 0, 'x', {}), (file, pickNode, pickKey, unknown, action, value) => {
        const { records, maps } = nodesOf(file);
        if (action === 'add-to-map') {
          const map = maps[pickNode % maps.length];
          if (map === undefined) return;
          set(map.node, unknown, value);
          expectInvalid(file, `${map.path}.${unknown}`);
          additions += 1;
          return;
        }
        const record = records[pickNode % records.length];
        if (record === undefined) return;
        const prefix = record.path === '' ? '' : `${record.path}.`;
        if (action === 'add') {
          set(record.node, unknown, value);
          expectInvalid(file, `${prefix}${unknown}`);
          additions += 1;
          return;
        }
        const keys = Object.keys(record.node);
        const key = keys[pickKey % keys.length];
        if (key === undefined) return;
        fc.pre(!(record.path === '' && key === 'format')); // a file without its format is NOT_A_PROJECT, tested above
        delete record.node[key];
        expectInvalid(file, `${prefix}${key}`);
        deletions += 1;
      }),
      { seed: 20261218, numRuns: 600 },
    );
    expect(deletions).toBeGreaterThan(100);
    expect(additions).toBeGreaterThan(200);
  });

  it('never throws for a string: damaged, cut and random text gets an answer, and what is accepted can be written again', () => {
    const check = (text: string): void => {
      const result = parseProjectFile(text);
      if (result.ok) {
        expect(result.file.format).toBe('pipe-takeoff-project');
        expect(result.file.schemaVersion).toBe(1);
        expect(validateProjectDoc(result.file.doc)).toStrictEqual({ ok: true });
        const rewritten = serializeProjectFile(result.file);
        const again = parseProjectFile(rewritten);
        expect(again.ok).toBe(true);
        if (again.ok) expectSameData(again.file, result.file);
      } else {
        expect(['NOT_JSON', 'NOT_A_PROJECT', 'NEWER_VERSION', 'INVALID']).toContain(result.code);
        expect(typeof result.message).toBe('string');
        expect(result.message.length).toBeGreaterThan(0);
      }
    };
    const damage = fc.oneof(
      fc.record({ kind: fc.constant('cut' as const), at: fc.nat(), with: fc.constant('') }),
      fc.record({ kind: fc.constant('drop' as const), at: fc.nat(), with: fc.constant('') }),
      fc.record({ kind: fc.constant('insert' as const), at: fc.nat(), with: fc.constantFrom('"', '{', '}', '[', ']', ',', ':', '-', '0', '1e999', 'null', '\\', '\u0000', ' ', 'x', '"x":1,') }),
      fc.record({ kind: fc.constant('replace' as const), at: fc.nat(), with: fc.constantFrom('"', '0', '9', 'e', '-', '.', 'x', '}', ']', ' ') }),
    );
    fc.assert(
      fc.property(fileArb, fc.array(damage, { minLength: 1, maxLength: 3 }), fc.boolean(), (file, changes, pretty) => {
        let text = pretty ? JSON.stringify(file, null, 2) : JSON.stringify(file);
        for (const change of changes) {
          const at = change.at % (text.length + 1);
          if (change.kind === 'cut') text = text.slice(0, at);
          else if (change.kind === 'drop') text = text.slice(0, at) + text.slice(at + 1);
          else if (change.kind === 'insert') text = text.slice(0, at) + change.with + text.slice(at);
          else text = text.slice(0, at) + change.with + text.slice(at + 1);
        }
        check(text);
      }),
      { seed: 20261218, numRuns: 600 },
    );
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fc.json(), fc.jsonValue().map((v) => JSON.stringify({ format: 'pipe-takeoff-project', schemaVersion: 1, doc: v, view: v }))), check),
      { seed: 20261218, numRuns: 600 },
    );
  });

  it('copes with hostile sizes and nesting without throwing', () => {
    // nesting far deeper than a call stack, in three places
    const depth = 200_000;
    const deepArray = '['.repeat(depth) + ']'.repeat(depth);
    const deepObject = `${'{"a":'.repeat(depth)}1${'}'.repeat(depth)}`;
    expect(parseProjectFile(deepArray)).toMatchObject({ ok: false, code: 'NOT_A_PROJECT' });
    expect(parseProjectFile(deepObject)).toMatchObject({ ok: false, code: 'NOT_A_PROJECT' });
    const text = JSON.stringify(goodFile());
    const withUnknown = `${text.slice(0, -1)},"zzz":${deepObject}}`;
    const unknown = parseProjectFile(withUnknown);
    expect(unknown).toMatchObject({ ok: false, code: 'INVALID' });
    if (!unknown.ok) expectPathMessage(unknown.message, 'zzz', 'a deeply nested unknown property');
    const notes = parseProjectFile(text.replace('"notes":""', `"notes":${deepArray}`));
    expect(notes).toMatchObject({ ok: false, code: 'INVALID' });
    if (!notes.ok) expectPathMessage(notes.message, 'doc.info.notes', 'deeply nested notes');
    // a newer file is refused without looking at the rest, however large the rest is
    expect(parseProjectFile(`{"format":"pipe-takeoff-project","schemaVersion":2,"doc":${deepObject}}`)).toMatchObject({ ok: false, code: 'NEWER_VERSION' });
    // megabytes of text that is not a project
    expect(parseProjectFile('x'.repeat(5_000_000))).toMatchObject({ ok: false, code: 'NOT_JSON' });
    expect(parseProjectFile(`"${'x'.repeat(5_000_000)}"`)).toMatchObject({ ok: false, code: 'NOT_A_PROJECT' });
    expect(parseProjectFile(`[${'0,'.repeat(1_000_000)}0]`)).toMatchObject({ ok: false, code: 'NOT_A_PROJECT' });
  });

  it('reads and writes a large project', () => {
    const doc = baseDoc();
    for (let r = 0; r < 1500; r += 1) {
      const id = mkId('Big', r);
      const vertices = [];
      for (let v = 0; v < 20; v += 1) vertices.push({ id: mkId(`B${r}v`, v), x: r * 3 + v * 7.25, y: v % 2 === 0 ? r : r + 11.5 });
      doc.runs[id] = { id, sheetId: r % 2 === 0 ? ID.sht1 : ID.sht2, number: 10 + r, vertices, props: null };
      doc.runOrder.push(id);
    }
    set(doc, `sheets.${ID.sht1}.nextRunNumber`, 5000);
    set(doc, `sheets.${ID.sht2}.nextRunNumber`, 5000);
    const file = fileOf(doc);
    expect(validateProjectDoc(doc)).toStrictEqual({ ok: true });
    const text = serializeProjectFile(file as ProjectFile);
    expect(text.length).toBeGreaterThan(1_000_000);
    const result = parseProjectFile(text);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.file.doc.runOrder).toHaveLength(1503);
      expect(serializeProjectFile(result.file)).toBe(text);
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Core review (2026-12-18): a property written twice in the text (C117)
// ---------------------------------------------------------------------------

describe('a file in which a property is written twice is refused (C117)', () => {
  // JSON.parse keeps the last of two equal property names and says nothing. A project file in which
  // a calibration distance, a run or the whole document is there twice has two readings; picking
  // one silently is how a wrong takeoff gets opened. The writer never produces such a text, so the
  // reader refuses it: INVALID, with the path of the property that is there twice.
  const base = (): string => serializeProjectFile(goodFile() as ProjectFile);

  /** `text` with its first `find` replaced; fails when `find` is not there or the result is not JSON. */
  function withChange(text: string, find: string, replacement: string): string {
    expect(text.includes(find), `the fixture text should contain ${find}`).toBe(true);
    const changed = text.replace(find, () => replacement);
    expect(() => JSON.parse(changed) as unknown, 'the changed text must still be JSON').not.toThrow();
    return changed;
  }

  function expectTwice(text: string, path: string): void {
    const result = parseProjectFile(text);
    expect(result.ok, `a text with ${path} twice must be refused`).toBe(false);
    if (result.ok) return;
    expect(result.code, result.message).toBe('INVALID');
    expectPathMessage(result.message, path, 'parseProjectFile');
  }

  it('the fixture text is read, and JSON.parse would silently keep the last of two', () => {
    expect(parseProjectFile(base()).ok).toBe(true);
    expect(JSON.parse('{"a":1,"a":2}')).toStrictEqual({ a: 2 });
  });

  it('a calibration distance written twice, with different values or the same', () => {
    const text = base();
    const distance = /"distanceFt": ([0-9.e+-]+)/.exec(text);
    expect(distance).not.toBeNull();
    const line = distance?.[0] ?? '';
    expectTwice(withChange(text, line, `${line},\n          "distanceFt": 10`), `${SH1}.calibration.distanceFt`);
    expectTwice(withChange(text, line, `"distanceFt": 10,\n          ${line}`), `${SH1}.calibration.distanceFt`);
    expectTwice(withChange(text, line, `${line}, ${line}`), `${SH1}.calibration.distanceFt`);
  });

  it('a run written twice in doc.runs', () => {
    const text = base();
    const second = JSON.stringify({
      id: ID.run1,
      sheetId: ID.sht1,
      number: 1,
      vertices: [
        { id: mkId('Twice', 1), x: 0, y: 0 },
        { id: mkId('Twice', 2), x: 500, y: 0 },
      ],
      props: null,
    });
    expectTwice(withChange(text, '"runs": {', `"runs": {\n      "${ID.run1}": ${second},`), R1);
  });

  it('the whole document, the view, or another top-level property written twice', () => {
    const text = base();
    const empty = JSON.stringify(emptyDoc());
    expectTwice(withChange(text, '"view": {', `"doc": ${empty},\n  "view": {`), 'doc');
    expectTwice(withChange(text, '"view": {', `"view": {"currentSheetId":null,"sheets":{}},\n  "view": {`), 'view');
    expectTwice(withChange(text, '"savedAt": ', `"savedAt": "${T_SAVED}",\n  "savedAt": `), 'savedAt');
    expectTwice(withChange(text, '"appVersion": ', `"appVersion": "0.0.0",\n  "appVersion": `), 'appVersion');
  });

  it('schemaVersion written twice is never read as either of the two', () => {
    const text = base();
    const one = `"schemaVersion": ${CURRENT_SCHEMA_VERSION}`;
    const two = `"schemaVersion": ${CURRENT_SCHEMA_VERSION + 1}`;
    expectTwice(withChange(text, one, `${one}, ${two}`), 'schemaVersion');
    expectTwice(withChange(text, one, `${two}, ${one}`), 'schemaVersion'); // JSON.parse alone would open this one
    expectTwice(withChange(text, one, `${one}, ${one}`), 'schemaVersion');
    expectTwice(withChange(text, one, `${two}, ${two}`), 'schemaVersion'); // not NEWER_VERSION: which version is not known
    // also with the two far apart
    expectTwice(withChange(text.replace(/\n\}\n$/, `,\n  ${two}\n}\n`), one, one), 'schemaVersion');
  });

  it('a newer file is still only told to update: nothing but its version is looked at', () => {
    const text = base();
    const one = `"schemaVersion": ${CURRENT_SCHEMA_VERSION}`;
    const newer = withChange(text, one, `"schemaVersion": ${CURRENT_SCHEMA_VERSION + 1}`);
    expect(parseProjectFile(newer)).toMatchObject({ ok: false, code: 'NEWER_VERSION' });
    // a property twice further in: a later version of the program may know what that means
    const distance = /"distanceFt": ([0-9.e+-]+)/.exec(newer)?.[0] ?? '';
    expect(parseProjectFile(withChange(newer, distance, `${distance}, ${distance}`))).toMatchObject({ ok: false, code: 'NEWER_VERSION' });
    expect(parseProjectFile(withChange(newer, '"view": {', `"doc": 5,\n  "view": {`))).toMatchObject({ ok: false, code: 'NEWER_VERSION' });
  });

  it('a file that is not a project is still told so', () => {
    expect(parseProjectFile('{"a":1,"a":2}')).toMatchObject({ ok: false, code: 'NOT_A_PROJECT' });
    expect(parseProjectFile('[{"a":1,"a":2}]')).toMatchObject({ ok: false, code: 'NOT_A_PROJECT' });
    expect(parseProjectFile('{"a":1,"a":2')).toMatchObject({ ok: false, code: 'NOT_JSON' });
    // format twice: a text that ends up with the right format is refused for the duplicate
    const text = base();
    const format = `"format": "${PROJECT_FILE_FORMAT}"`;
    expectTwice(withChange(text, format, `"format": "something-else", ${format}`), 'format');
    expectTwice(withChange(text, format, `${format}, ${format}`), 'format');
    expect(parseProjectFile(withChange(text, format, `${format}, "format": "something-else"`))).toMatchObject({ ok: false, code: 'NOT_A_PROJECT' });
  });

  it('deep in the file: a vertex coordinate, an id, a view number, a raster field', () => {
    const text = base();
    const firstVertex = /"vertices": \[\s*\{\s*"id": "([^"]+)",\s*"x": ([^,]+),/.exec(text);
    expect(firstVertex).not.toBeNull();
    const xOfFirst = `"x": ${firstVertex?.[2] ?? ''},`;
    const runOfFirst = /"runs": \{\s*"([^"]+)"/.exec(text)?.[1] ?? '';
    const afterRuns = text.slice(text.indexOf('"runs": {'));
    const changedRuns = afterRuns.replace(xOfFirst, () => `${xOfFirst} "x": 99999,`);
    expect(changedRuns).not.toBe(afterRuns);
    expectTwice(text.slice(0, text.indexOf('"runs": {')) + changedRuns, `doc.runs.${runOfFirst}.vertices.0.x`);

    expectTwice(withChange(text, '"widthPx": ', `"widthPx": 1, "widthPx": `), `${SH1}.raster.widthPx`);
    expectTwice(withChange(text, '"currentSheetId": ', `"currentSheetId": null, "currentSheetId": `), 'view.currentSheetId');
    const viewPart = text.slice(text.indexOf('"view": {'));
    const changedView = viewPart.replace('"zoom": ', () => '"zoom": 4, "zoom": ');
    expectTwice(text.slice(0, text.indexOf('"view": {')) + changedView, `${VIEW1}.zoom`);
    expectTwice(withChange(text, '"name": ', `"name": "Other", "name": `), 'doc.info.name');
  });

  it('two spellings of one name are one name', () => {
    const text = base();
    // "\u0078" is "x"; "distance\u0046t" is "distanceFt"
    const afterRuns = text.slice(text.indexOf('"runs": {'));
    const changed = afterRuns.replace('"x": ', () => '"\\u0078": 5, "x": ');
    const run = /"runs": \{\s*"([^"]+)"/.exec(text)?.[1] ?? '';
    expectTwice(text.slice(0, text.indexOf('"runs": {')) + changed, `doc.runs.${run}.vertices.0.x`);
    expectTwice(withChange(text, '"distanceFt": ', `"distance\\u0046t": 1, "distanceFt": `), `${SH1}.calibration.distanceFt`);
    expectTwice(withChange(text, '"savedAt": ', `"saved\\u0041t": "${T_SAVED}", "savedAt": `), 'savedAt');
  });

  it('text that only looks like a second property is not one', () => {
    // inside a string value: braces, quotes, colons, a backslash at the end
    for (const notes of [
      '{"name": "a", "name": "b"}',
      'he said "distanceFt": 5, "distanceFt": 6',
      'a backslash \\',
      'two \\\\ and a quote \\" and {{[[',
      '"x": 1, "x": 2',
      '\u2028 and \u0000 and \ud83d\ude00',
    ]) {
      const file = goodFile();
      file.doc.info.notes = notes;
      file.doc.info.name = `Job ${notes}`;
      const written = serializeProjectFile(file as ProjectFile);
      const result = parseProjectFile(written);
      expect(result.ok, notes).toBe(true);
      if (result.ok) expect(result.file.doc.info.notes).toBe(notes);
      // and plain JSON.stringify text (other spacing, other escapes) alike
      expect(parseProjectFile(JSON.stringify(file)).ok, notes).toBe(true);
    }
    // the same name in two different objects is what every file has
    const text = base();
    expect((text.match(/"id": /g) ?? []).length).toBeGreaterThan(10);
    expect(parseProjectFile(text).ok).toBe(true);
    // white space of every allowed kind between the tokens
    const spaced = JSON.stringify(goodFile(), null, '\t').replace(/\n/g, '\r\n \t');
    expect(parseProjectFile(spaced).ok).toBe(true);
  });

  it('every property line of the fixture, written a second time, is refused with its name (sweep)', () => {
    const lines = base().split('\n');
    let tried = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? '';
      // a property whose value is on the same line: a number, a string, null, true, false, {} or []
      const match = /^(\s*)"([^"\\]+)": (.+?)(,?)$/.exec(line);
      if (match === null) continue;
      const [, indent, key, value] = match;
      if (value === '{' || value === '[') continue;
      const copy = [...lines];
      copy.splice(index, 0, `${indent ?? ''}"${key ?? ''}": ${value ?? ''},`);
      const text = copy.join('\n');
      expect(() => JSON.parse(text) as unknown).not.toThrow();
      const result = parseProjectFile(text);
      expect(result.ok, `line ${index}: ${line}`).toBe(false);
      if (result.ok) continue;
      expect(result.code, `line ${index}: ${line}: ${result.message}`).toBe('INVALID');
      const path = result.message.slice(0, result.message.indexOf(': '));
      expect(path === key || path.endsWith(`.${key ?? ''}`), `line ${index}: ${line}: ${result.message}`).toBe(true);
      tried += 1;
    }
    expect(tried).toBeGreaterThan(100);
  });

  it('random valid files: any one property written twice is refused, and the file itself is read (property)', () => {
    fc.assert(
      fc.property(fileArb, fc.nat(), fc.boolean(), (file, pick, pretty) => {
        const text = pretty ? serializeProjectFile(file as ProjectFile) : JSON.stringify(file);
        expect(parseProjectFile(text).ok).toBe(true);
        // every place where a property starts: after "{" or "," and before a "name":
        const places: number[] = [];
        const pattern = /[{,]\s*("(?:[^"\\]|\\.)*")\s*:/g;
        for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
          places.push(match.index + 1);
          pattern.lastIndex = match.index + 1;
        }
        if (places.length === 0) return;
        const at = places[pick % places.length] ?? 0;
        // a string value can contain text that matches the pattern; only a real property counts,
        // and a real one is known by this: the text with one more copy of the property parses to
        // the same data as the original (JSON.parse keeps the last of the two)
        const name = /^\s*("(?:[^"\\]|\\.)*")\s*:/.exec(text.slice(at))?.[1] ?? '';
        const changed = `${text.slice(0, at)}${name}:null,${text.slice(at)}`;
        let reparsed: unknown;
        try {
          reparsed = JSON.parse(changed);
        } catch {
          return; // the place was inside a string
        }
        if (JSON.stringify(reparsed) !== JSON.stringify(JSON.parse(text))) return; // inside a string as well
        const result = parseProjectFile(changed);
        expect(result.ok, changed.slice(Math.max(0, at - 40), at + 60)).toBe(false);
        if (!result.ok) expect(result.code, result.message).toBe('INVALID');
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// Core review (2026-12-18): tests the review found missing (C118)
// ---------------------------------------------------------------------------

describe('parseProjectFile returns 0 for a -0 in every whole-number field that can be zero (C9, C118)', () => {
  // The three whole numbers of a file that may be 0: a sheet's pageIndex, a source's byteLength and
  // a PDF page's rotate. "-0" is JSON, and Number.isInteger(-0) is true, so each must be made 0.
  const SRC = mkId('SrcZero', 1);
  const SHEET = mkId('ShtZero', 1);
  function zeroFile(): MutableFile {
    const doc = emptyDoc();
    doc.sources[SRC] = {
      id: SRC,
      kind: 'pdf',
      file: `${SRC}.pdf`,
      originalName: 'a.pdf',
      byteLength: 0,
      sha256: SHA_A,
      pageCount: 1,
      importedAt: T_IMPORTED,
    };
    doc.sheets[SHEET] = {
      id: SHEET,
      name: 'S',
      source: { sourceId: SRC, pageIndex: 0 },
      raster: {
        widthPx: 1000,
        heightPx: 800,
        pxPerInch: 300,
        pxPerPoint: 300 / 72,
        orientationTag: null,
        orientationApplied: false,
        pdfPage: { view: [0, 0, 240, 192], rotate: 0, userUnit: 1 },
      },
      rotation: 0,
      calibration: null,
      nextRunNumber: 1,
    };
    doc.sheetOrder.push(SHEET);
    return fileOf(doc);
  }
  const cases: ReadonlyArray<readonly [string, string, (file: ProjectFile) => unknown]> = [
    ['source.pageIndex', 'pageIndex', (f) => f.doc.sheets[SHEET]?.source.pageIndex],
    ['byteLength', 'byteLength', (f) => f.doc.sources[SRC]?.byteLength],
    ['pdfPage.rotate', 'rotate', (f) => f.doc.sheets[SHEET]?.raster.pdfPage?.rotate],
  ];

  it('the fixture is a valid file with the three zeros in it', () => {
    const text = serializeProjectFile(zeroFile() as ProjectFile);
    expect(parseProjectFile(text).ok).toBe(true);
    for (const [, key] of cases) expect(text).toContain(`"${key}": 0`);
    // "-0" is JSON, and it is read as a negative zero
    expect(Object.is(JSON.parse('-0'), -0)).toBe(true);
  });

  it.each(cases)('%s', (_name, key, read) => {
    const good = serializeProjectFile(zeroFile() as ProjectFile);
    const text = good.replace(`"${key}": 0`, `"${key}": -0`);
    expect(text).not.toBe(good);
    const result = parseProjectFile(text);
    expect(result.ok, result.ok ? '' : result.message).toBe(true);
    if (!result.ok) return;
    expect(Object.is(read(result.file), 0), `${key} must be 0, not -0`).toBe(true);
    // and the file as a whole is the one without the minus sign
    expect(serializeProjectFile(result.file)).toBe(good);
  });

  it('all three at once, and also in compact JSON', () => {
    const good = JSON.stringify(zeroFile());
    let text = good;
    for (const [, key] of cases) text = text.replace(`"${key}":0`, `"${key}":-0`);
    expect((text.match(/:-0[,}]/g) ?? []).length).toBe(3);
    const result = parseProjectFile(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const [, key, read] of cases) expect(Object.is(read(result.file), 0), key).toBe(true);
    expectSameData(result.file, zeroFile());
  });
});

describe('parseProjectFile: a negative schemaVersion is refused before any migration runs (C74, C118)', () => {
  it('is INVALID at schemaVersion even when a step claims to convert version -1', () => {
    for (const version of [-1, -2, -1000]) {
      const good = serializeProjectFile(goodFile() as ProjectFile);
      const text = good.replace(`"schemaVersion": ${CURRENT_SCHEMA_VERSION}`, `"schemaVersion": ${version}`);
      expect(text).toContain(`"schemaVersion": ${version}`);
      const called: number[] = [];
      const steps: Migration[] = [];
      for (let from = version; from < CURRENT_SCHEMA_VERSION; from += 1) {
        steps.push({
          fromVersion: from,
          migrate: (file) => {
            called.push(from);
            return { ...file, schemaVersion: from + 1 };
          },
        });
        if (steps.length > 5) break;
      }
      const result = parseProjectFile(text, { migrations: steps });
      expect(result.ok, `version ${version}`).toBe(false);
      if (result.ok) continue;
      expect(result.code).toBe('INVALID');
      expectPathMessage(result.message, 'schemaVersion', 'parseProjectFile');
      expect(called, `no step may run for version ${version}`).toStrictEqual([]);
    }
  });

  it('while version 0 with the same kind of step is converted', () => {
    const good = serializeProjectFile(goodFile() as ProjectFile);
    const text = good.replace(`"schemaVersion": ${CURRENT_SCHEMA_VERSION}`, '"schemaVersion": 0');
    const steps: Migration[] = [];
    for (let from = 0; from < CURRENT_SCHEMA_VERSION; from += 1) {
      steps.push({ fromVersion: from, migrate: (file) => ({ ...file, schemaVersion: from + 1 }) });
    }
    expect(parseProjectFile(text, { migrations: steps })).toMatchObject({ ok: true, migratedFrom: 0 });
  });
});
