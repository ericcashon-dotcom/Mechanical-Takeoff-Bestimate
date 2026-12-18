// Shared helpers and fixtures for the black-box suite of src/core.
//
// The suite under tests/unit/core is written from the contract only:
// docs/core-notes.md and the signatures and TSDoc of src/core/*.ts. It is an
// independent second reading of that contract. Nothing here looks at how a
// function is implemented, and no expected value is obtained by calling the
// function under test: every expectation is a literal worked out by hand, or
// arithmetic written out in the test.
//
// This file is not a test file (the runner collects *.spec.ts only).

import { expect } from 'vitest';
import { CoreError } from '../../../src/core/index';
import type { Calibration, Command, CoreErrorCode, ProjectDoc, ProjectFile } from '../../../src/core/index';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The same shape with every `readonly` removed, deeply. Fixtures are built mutable so a test can break one thing. */
export type DeepMutable<T> = T extends readonly (infer U)[]
  ? DeepMutable<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: DeepMutable<T[K]> }
    : T;

export type MutableDoc = DeepMutable<ProjectDoc>;
export type MutableFile = DeepMutable<ProjectFile>;
export type MutableCalibration = DeepMutable<Calibration>;

/** What `Command.apply` takes: a writable draft of the document. A plain mutable copy has the same shape. */
export type DocDraft = Parameters<Command['apply']>[0];

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

function show(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

/**
 * Asserts that `fn` throws a `CoreError` with exactly this `code`, and returns
 * the error. Only the code is checked: the wording of the message is not part
 * of the contract.
 */
export function expectCoreError(fn: () => unknown, code: CoreErrorCode): CoreError {
  let returned: unknown;
  let thrown: unknown;
  let threw = false;
  try {
    returned = fn();
  } catch (e) {
    threw = true;
    thrown = e;
  }
  if (!threw) {
    throw new Error(`expected a CoreError ${code}, but the call returned ${show(returned)}`);
  }
  if (!(thrown instanceof CoreError)) {
    throw new Error(`expected a CoreError ${code}, but the call threw something else: ${String(thrown)}`);
  }
  expect(thrown.code, `CoreError code (message: ${thrown.message})`).toBe(code);
  expect(thrown).toBeInstanceOf(Error);
  expect(thrown.name).toBe('CoreError');
  return thrown;
}

/**
 * Asserts that `fn` throws a `CoreError` whose code is one of `codes`. For
 * inputs that break a rule in a way for which the contract leaves the code
 * open (it names two candidates, or says the precedence is not specified).
 */
export function expectCoreErrorIn(fn: () => unknown, codes: readonly CoreErrorCode[]): CoreError {
  let returned: unknown;
  let thrown: unknown;
  let threw = false;
  try {
    returned = fn();
  } catch (e) {
    threw = true;
    thrown = e;
  }
  if (!threw) {
    throw new Error(`expected a CoreError (${codes.join(' or ')}), but the call returned ${show(returned)}`);
  }
  if (!(thrown instanceof CoreError)) {
    throw new Error(`expected a CoreError (${codes.join(' or ')}), but the call threw something else: ${String(thrown)}`);
  }
  expect(codes, `CoreError code ${thrown.code} (message: ${thrown.message})`).toContain(thrown.code);
  expect(thrown.name).toBe('CoreError');
  return thrown;
}

/**
 * Asserts that two values hold the same plain data: arrays of the same
 * length, objects with exactly the same own property names (none missing,
 * none extra, none merely `undefined`), and primitives equal by `Object.is`
 * (so `-0` is not `0` and `NaN` is `NaN`). Prototypes are not compared: a
 * "plain object" may or may not inherit from `Object.prototype`.
 */
export function expectSameData(actual: unknown, expected: unknown, path = 'value'): void {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) throw new Error(`${path}: expected an array, got ${show(actual)}`);
    if (actual.length !== expected.length) {
      throw new Error(`${path}: expected ${expected.length} entries, got ${actual.length}: ${show(actual)}`);
    }
    expected.forEach((item, i) => expectSameData(actual[i], item, `${path}[${i}]`));
    return;
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) {
      throw new Error(`${path}: expected an object, got ${show(actual)}`);
    }
    const actualKeys = Object.keys(actual).sort();
    const expectedKeys = Object.keys(expected).sort();
    if (actualKeys.length !== expectedKeys.length || actualKeys.some((key, i) => key !== expectedKeys[i])) {
      throw new Error(`${path}: expected the properties [${expectedKeys.join(', ')}], got [${actualKeys.join(', ')}]`);
    }
    for (const key of expectedKeys) {
      expectSameData(
        (actual as Record<string, unknown>)[key],
        (expected as Record<string, unknown>)[key],
        `${path}.${key}`,
      );
    }
    return;
  }
  if (!Object.is(actual, expected)) {
    throw new Error(`${path}: expected ${show(expected)} (${typeof expected}), got ${show(actual)} (${typeof actual})`);
  }
}

/**
 * Asserts that two numbers agree to a relative tolerance (default 1e-12, the
 * tolerance the contract calls ample). `absTol` is an extra absolute allowance
 * for expectations at or near zero.
 */
export function expectClose(actual: number, expected: number, relTol = 1e-12, absTol = 0): void {
  if (typeof actual !== 'number' || !Number.isFinite(actual)) {
    throw new Error(`expected a finite number close to ${expected}, got ${show(actual)} (${typeof actual})`);
  }
  const allowed = relTol * Math.max(Math.abs(actual), Math.abs(expected)) + absTol;
  if (!(Math.abs(actual - expected) <= allowed)) {
    throw new Error(
      `expected ${actual} to be within ${allowed} of ${expected} (difference ${Math.abs(actual - expected)})`,
    );
  }
}

/** Asserts that a point agrees with the expected one, coordinate by coordinate, to a tolerance. */
export function expectPointClose(
  actual: { readonly x: number; readonly y: number },
  expected: { readonly x: number; readonly y: number },
  relTol = 1e-12,
  absTol = 0,
): void {
  expectClose(actual.x, expected.x, relTol, absTol);
  expectClose(actual.y, expected.y, relTol, absTol);
}

/**
 * Asserts that no number anywhere inside `value` is a negative zero. The
 * contract (errors.ts, convention 3): no function returns `-0`, neither
 * directly nor inside a returned object.
 */
export function expectNoNegativeZero(value: unknown, path = 'result'): void {
  if (typeof value === 'number') {
    if (Object.is(value, -0)) throw new Error(`${path} is -0; the core must never return a negative zero`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => expectNoNegativeZero(item, `${path}[${i}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) expectNoNegativeZero(item, `${path}.${key}`);
  }
}

/** Asserts that `value` and everything reachable from it is frozen. */
export function expectDeepFrozen(value: unknown, path = 'state'): void {
  if (value === null || typeof value !== 'object') return;
  if (!Object.isFrozen(value)) throw new Error(`${path} is not frozen`);
  for (const [key, item] of Object.entries(value)) expectDeepFrozen(item, `${path}.${key}`);
}

/** Asserts that nothing reachable from `value` is frozen (a plain, writable result). */
export function expectNothingFrozen(value: unknown, path = 'value'): void {
  if (value === null || typeof value !== 'object') return;
  if (Object.isFrozen(value)) throw new Error(`${path} is frozen; a plain writable object was expected`);
  for (const [key, item] of Object.entries(value)) expectNothingFrozen(item, `${path}.${key}`);
}

/** Freezes `value` and everything reachable from it, in place, and returns it. */
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

/** A deep, writable copy made of plain objects and arrays. */
export function clone<T>(value: T): DeepMutable<T> {
  return structuredClone(value) as DeepMutable<T>;
}

// ---------------------------------------------------------------------------
// Ids and timestamps
// ---------------------------------------------------------------------------

const ID_PATTERN = /^[0-9A-Za-z]{12}$/;

/**
 * A readable, well-formed id: `prefix` followed by `n`, zero-padded to 12
 * characters. Throws at once on a typo, so a malformed fixture id cannot
 * masquerade as a failing test.
 */
export function mkId(prefix: string, n: number): string {
  const digits = String(n);
  const id = prefix + digits.padStart(12 - prefix.length, '0');
  if (!ID_PATTERN.test(id)) throw new Error(`fixture bug: ${JSON.stringify(id)} is not a well-formed id`);
  return id;
}

/** The ids used by the fixture documents below. Twelve characters each, all different. */
export const ID = {
  doc: mkId('Doc', 1),
  srcA: mkId('SrcA', 1),
  srcB: mkId('SrcB', 1),
  sht1: mkId('Sht1', 1),
  sht2: mkId('Sht2', 1),
  sht3: mkId('Sht3', 1),
  run1: mkId('Run1', 1),
  run2: mkId('Run2', 1),
  run3: mkId('Run3', 1),
  v11: mkId('Vtx1', 1),
  v12: mkId('Vtx1', 2),
  v13: mkId('Vtx1', 3),
  v21: mkId('Vtx2', 1),
  v22: mkId('Vtx2', 2),
  v31: mkId('Vtx3', 1),
  v32: mkId('Vtx3', 2),
} as const;

/** Canonical timestamps (the one form the document accepts). */
export const T_CREATED = '2026-12-17T20:55:45.000Z';
export const T_IMPORTED = '2026-12-17T21:00:00.000Z';
export const T_CALIBRATED = '2026-12-17T21:05:00.000Z';
export const T_SAVED = '2026-12-17T21:10:00.000Z';

// ---------------------------------------------------------------------------
// Fixture documents (written out by hand; valid by rules V1 to V10 of model.ts)
// ---------------------------------------------------------------------------

/** A new project with nothing in it. A fresh object on every call. */
export function emptyDoc(): MutableDoc {
  return {
    id: ID.doc,
    info: { name: 'Sample Project', jobNumber: '', takeoffBy: '', notes: '', createdAt: T_CREATED },
    sources: {},
    sheets: {},
    sheetOrder: [],
    runs: {},
    runOrder: [],
  };
}

/**
 * The standard fixture: two sources, three sheets, three runs. A fresh object
 * on every call (the store freezes its initial document in place).
 *
 * - Sheet 1 (`ID.sht1`): 14400 × 10800 px, unrotated, calibrated with 100 ft
 *   over (100,100)–(400,500), which is 500 px: 0.2 ft per pixel.
 *   - Run 1: (0,0) → (300,400) → (300,1000): 500 px + 600 px = 1100 px
 *     = 100 ft + 120 ft = 220 ft.
 *   - Run 2: (0,0) → (50,0): 50 px = 10 ft.
 *   Sheet total: 2 runs, 3 segments, 230 ft.
 * - Sheet 2 (`ID.sht2`): 14400 × 10800 px, rotated 90, calibrated with 100 ft
 *   over (0,0)–(400,0), which is 400 px: 0.25 ft per pixel.
 *   - Run 3: (0,0) → (0,280): 280 px = 70 ft.
 *   Sheet total: 1 run, 1 segment, 70 ft.
 * - Sheet 3 (`ID.sht3`): 4000 × 3000 px image, resolution unknown, not
 *   calibrated, no runs.
 *
 * Project total: 3 runs, 300 ft.
 */
export function baseDoc(): MutableDoc {
  return {
    id: ID.doc,
    info: { name: 'Sample Project', jobNumber: 'S-100', takeoffBy: 'Estimator A', notes: '', createdAt: T_CREATED },
    sources: {
      [ID.srcA]: {
        id: ID.srcA,
        kind: 'pdf',
        file: `${ID.srcA}.pdf`,
        originalName: 'M-101.pdf',
        byteLength: 1048576,
        pageCount: 3,
        importedAt: T_IMPORTED,
      },
      [ID.srcB]: {
        id: ID.srcB,
        kind: 'image',
        file: `${ID.srcB}.png`,
        originalName: 'scan 1.png',
        byteLength: 2048,
        pageCount: 1,
        importedAt: T_IMPORTED,
      },
    },
    sheets: {
      [ID.sht1]: {
        id: ID.sht1,
        name: 'M-101',
        source: { sourceId: ID.srcA, pageIndex: 0 },
        raster: { widthPx: 14400, heightPx: 10800, pxPerInch: 300, pxPerPoint: 300 / 72 },
        rotation: 0,
        calibration: {
          a: { x: 100, y: 100 },
          b: { x: 400, y: 500 },
          distanceFt: 100,
          enteredText: "100'",
          calibratedAt: T_CALIBRATED,
        },
      },
      [ID.sht2]: {
        id: ID.sht2,
        name: 'M-102',
        source: { sourceId: ID.srcA, pageIndex: 1 },
        raster: { widthPx: 14400, heightPx: 10800, pxPerInch: 300, pxPerPoint: 300 / 72 },
        rotation: 90,
        calibration: {
          a: { x: 0, y: 0 },
          b: { x: 400, y: 0 },
          distanceFt: 100,
          enteredText: '100',
          calibratedAt: T_CALIBRATED,
        },
      },
      [ID.sht3]: {
        id: ID.sht3,
        name: 'Scan',
        source: { sourceId: ID.srcB, pageIndex: 0 },
        raster: { widthPx: 4000, heightPx: 3000, pxPerInch: null, pxPerPoint: null },
        rotation: 0,
        calibration: null,
      },
    },
    sheetOrder: [ID.sht1, ID.sht2, ID.sht3],
    runs: {
      [ID.run1]: {
        id: ID.run1,
        sheetId: ID.sht1,
        vertices: [
          { id: ID.v11, x: 0, y: 0 },
          { id: ID.v12, x: 300, y: 400 },
          { id: ID.v13, x: 300, y: 1000 },
        ],
        props: null,
      },
      [ID.run2]: {
        id: ID.run2,
        sheetId: ID.sht1,
        vertices: [
          { id: ID.v21, x: 0, y: 0 },
          { id: ID.v22, x: 50, y: 0 },
        ],
        props: null,
      },
      [ID.run3]: {
        id: ID.run3,
        sheetId: ID.sht2,
        vertices: [
          { id: ID.v31, x: 0, y: 0 },
          { id: ID.v32, x: 0, y: 280 },
        ],
        props: null,
      },
    },
    runOrder: [ID.run1, ID.run2, ID.run3],
  };
}

/** A valid calibration that fits every fixture sheet: 100 ft over 500 px. */
export function calibration500(): MutableCalibration {
  return {
    a: { x: 100, y: 100 },
    b: { x: 400, y: 500 },
    distanceFt: 100,
    enteredText: "100'",
    calibratedAt: T_CALIBRATED,
  };
}

/** Wraps a document into a valid project file with an empty view block. */
export function fileOf(doc: MutableDoc): MutableFile {
  return {
    format: 'pipe-takeoff-project',
    schemaVersion: 1,
    appVersion: '0.1.0',
    savedAt: T_SAVED,
    doc,
    view: { currentSheetId: null, sheets: {} },
  };
}
