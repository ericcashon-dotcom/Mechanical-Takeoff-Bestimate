// A reference model of the commands, and generators of random valid documents.
//
// This file is not a test file (the runner collects *.spec.ts only).
//
// It holds a second, independent statement of what each command does to a
// document. It is written from the contract (the TSDoc of
// src/core/commands.ts) as plain object surgery and calls nothing in src/core
// to work out a document. Property tests use it in two ways:
//
// - to predict, step by step, the document the store must hold after a random
//   sequence of valid commands, undos and redos; and
// - to build random documents that are valid by rules V1 to V10 of model.ts,
//   for the project-file and derive properties.
//
// The only thing taken from src/core here is the command factories, in
// `commandOf`, to turn a described operation into the command to dispatch.

import fc from 'fast-check';
import {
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
} from '../../../src/core/index';
import type { Command } from '../../../src/core/index';
import { SHA_A, SHA_B, SHA_C, T_CALIBRATED, T_IMPORTED, T_SAVED, clone, emptyDoc, imageRaster, mkId, pdfRaster } from './helpers';
import type { MutableCalibration, MutableDoc, MutableFile } from './helpers';

// ---------------------------------------------------------------------------
// Operations: a command described as data
// ---------------------------------------------------------------------------

export type MutableSource = MutableDoc['sources'][string];
export type MutableSheet = MutableDoc['sheets'][string];
export type MutableRun = MutableDoc['runs'][string];
export type MutableVertex = MutableRun['vertices'][number];

/** A sheet as importSheets takes it: no rotation, no calibration, no run counter (C54, C85). */
export interface SheetInput {
  id: string;
  name: string;
  source: { sourceId: string; pageIndex: number };
  raster: MutableSheet['raster'];
}

export interface InfoPatch {
  name?: string;
  jobNumber?: string;
  takeoffBy?: string;
  notes?: string;
}

/** One valid command with all its arguments spelled out. */
export type Op =
  | { type: 'importSheets'; sources: MutableSource[]; sheets: SheetInput[] }
  | { type: 'renameSheet'; sheetId: string; name: string }
  | { type: 'reorderSheets'; order: string[] }
  | { type: 'deleteSheets'; sheetIds: string[] }
  | { type: 'rotateSheet'; sheetId: string; quarterTurns: number }
  | { type: 'setCalibration'; sheetId: string; calibration: MutableCalibration }
  | { type: 'createRun'; id: string; sheetId: string; vertices: MutableVertex[] }
  | { type: 'appendVertex'; runId: string; vertex: MutableVertex }
  | { type: 'removeLastVertex'; runId: string }
  | { type: 'deleteRuns'; runIds: string[] }
  | { type: 'updateProjectInfo'; patch: InfoPatch };

/** The label the contract fixes for each command type (COMMAND_LABELS), written out again here. */
export const LABEL_OF: Readonly<Record<Op['type'], string>> = {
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
};

/** The command that performs `op`, made with the factory under test. */
export function commandOf(op: Op): Command {
  switch (op.type) {
    case 'importSheets':
      return importSheets({ sources: op.sources, sheets: op.sheets });
    case 'renameSheet':
      return renameSheet(op.sheetId, op.name);
    case 'reorderSheets':
      return reorderSheets(op.order);
    case 'deleteSheets':
      return deleteSheets(op.sheetIds);
    case 'rotateSheet':
      return rotateSheet(op.sheetId, op.quarterTurns);
    case 'setCalibration':
      return setCalibration(op.sheetId, op.calibration);
    case 'createRun':
      return createRun({ id: op.id, sheetId: op.sheetId, vertices: op.vertices });
    case 'appendVertex':
      return appendVertex(op.runId, op.vertex);
    case 'removeLastVertex':
      return removeLastVertex(op.runId);
    case 'deleteRuns':
      return deleteRuns(op.runIds);
    case 'updateProjectInfo':
      return updateProjectInfo(op.patch);
  }
}

// ---------------------------------------------------------------------------
// The reference effect of each operation
// ---------------------------------------------------------------------------

function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`reference model: ${what} is missing (the operation was not valid)`);
  return value;
}

/** A number as the document stores it: a negative zero becomes zero. */
function stored(n: number): number {
  return n === 0 ? 0 : n;
}

const QUARTER_TURNS = [0, 90, 180, 270] as const;

/**
 * The document after `op`, by the contract. `model` is not modified; the
 * result shares nothing with it or with `op`. `op` must be valid for `model`
 * (this function does not check; it states effects only).
 */
export function applyOp(model: MutableDoc, op: Op): MutableDoc {
  const next = clone(model);
  switch (op.type) {
    case 'importSheets': {
      for (const s of op.sources) {
        next.sources[s.id] = {
          id: s.id,
          kind: s.kind,
          file: s.file,
          originalName: s.originalName,
          byteLength: stored(s.byteLength),
          sha256: s.sha256,
          pageCount: s.pageCount,
          importedAt: s.importedAt,
        };
      }
      for (const s of op.sheets) {
        next.sheets[s.id] = {
          id: s.id,
          name: s.name.trim(),
          source: { sourceId: s.source.sourceId, pageIndex: stored(s.source.pageIndex) },
          raster: {
            widthPx: s.raster.widthPx,
            heightPx: s.raster.heightPx,
            pxPerInch: s.raster.pxPerInch,
            pxPerPoint: s.raster.pxPerPoint,
            orientationTag: s.raster.orientationTag === null ? null : stored(s.raster.orientationTag),
            orientationApplied: false,
            pdfPage:
              s.raster.pdfPage === null
                ? null
                : {
                    view: [
                      stored(s.raster.pdfPage.view[0]),
                      stored(s.raster.pdfPage.view[1]),
                      stored(s.raster.pdfPage.view[2]),
                      stored(s.raster.pdfPage.view[3]),
                    ],
                    rotate: s.raster.pdfPage.rotate,
                    userUnit: s.raster.pdfPage.userUnit,
                  },
          },
          rotation: 0,
          calibration: null,
          nextRunNumber: 1, // a sheet enters with its run numbers starting at 1 (C85)
        };
        next.sheetOrder.push(s.id);
      }
      return next;
    }
    case 'renameSheet': {
      must(next.sheets[op.sheetId], 'the sheet').name = op.name.trim();
      return next;
    }
    case 'reorderSheets': {
      next.sheetOrder = [...op.order];
      return next;
    }
    case 'deleteSheets': {
      const gone = new Set(op.sheetIds);
      for (const id of gone) delete next.sheets[id];
      next.sheetOrder = next.sheetOrder.filter((id) => !gone.has(id));
      const goneRuns = new Set(next.runOrder.filter((runId) => gone.has(must(next.runs[runId], 'a run').sheetId)));
      for (const id of goneRuns) delete next.runs[id];
      next.runOrder = next.runOrder.filter((id) => !goneRuns.has(id));
      return next;
    }
    case 'rotateSheet': {
      const sheet = must(next.sheets[op.sheetId], 'the sheet');
      let k = op.quarterTurns % 4; // -3 .. 3
      if (k < 0) k += 4; // 0 .. 3 quarter turns clockwise
      const at = QUARTER_TURNS.indexOf(sheet.rotation);
      sheet.rotation = must(QUARTER_TURNS[(at + k) % 4], 'the rotation');
      return next;
    }
    case 'setCalibration': {
      const c = op.calibration;
      must(next.sheets[op.sheetId], 'the sheet').calibration = {
        a: { x: stored(c.a.x), y: stored(c.a.y) },
        b: { x: stored(c.b.x), y: stored(c.b.y) },
        aZoom: c.aZoom,
        bZoom: c.bZoom,
        distanceFt: c.distanceFt,
        enteredText: c.enteredText,
        calibratedAt: c.calibratedAt,
      };
      return next;
    }
    case 'createRun': {
      // the run takes its sheet's counter, and the counter goes up by one (C85)
      const sheet = must(next.sheets[op.sheetId], 'the sheet');
      const number = sheet.nextRunNumber;
      sheet.nextRunNumber = number + 1;
      next.runs[op.id] = {
        id: op.id,
        sheetId: op.sheetId,
        number,
        vertices: op.vertices.map((v) => ({ id: v.id, x: stored(v.x), y: stored(v.y) })),
        props: null,
      };
      next.runOrder.push(op.id);
      return next;
    }
    case 'appendVertex': {
      must(next.runs[op.runId], 'the run').vertices.push({
        id: op.vertex.id,
        x: stored(op.vertex.x),
        y: stored(op.vertex.y),
      });
      return next;
    }
    case 'removeLastVertex': {
      const run = must(next.runs[op.runId], 'the run');
      if (run.vertices.length > 2) {
        run.vertices.pop();
      } else {
        delete next.runs[op.runId];
        next.runOrder = next.runOrder.filter((id) => id !== op.runId);
      }
      return next;
    }
    case 'deleteRuns': {
      const gone = new Set(op.runIds);
      for (const id of gone) delete next.runs[id];
      next.runOrder = next.runOrder.filter((id) => !gone.has(id));
      return next;
    }
    case 'updateProjectInfo': {
      const { name, jobNumber, takeoffBy, notes } = op.patch;
      if (name !== undefined) next.info.name = name.trim();
      if (jobNumber !== undefined) next.info.jobNumber = jobNumber.trim();
      if (takeoffBy !== undefined) next.info.takeoffBy = takeoffBy.trim();
      if (notes !== undefined) next.info.notes = notes.trim();
      return next;
    }
  }
}

// ---------------------------------------------------------------------------
// Intents: random raw material that becomes a valid operation for a document
// ---------------------------------------------------------------------------

interface Pt {
  x: number;
  y: number;
}

/** A wish for a command, as random numbers; `resolve` fits it to a document. */
export type Intent =
  | {
      kind: 'import';
      newSource: boolean;
      sourceKind: number;
      sha256: number;
      pageCount: number;
      byteLength: number;
      originalName: number;
      pick: number;
      sheets: { name: number; page: number; raster: number }[];
    }
  | { kind: 'rename'; sheet: number; name: number }
  | { kind: 'reorder'; shift: number; reverse: boolean }
  | { kind: 'deleteSheets'; picks: number[] }
  | { kind: 'rotate'; sheet: number; turns: number }
  | { kind: 'calibrate'; sheet: number; variant: number }
  | { kind: 'createRun'; sheet: number; points: Pt[] }
  | { kind: 'append'; run: number; point: Pt }
  | { kind: 'removeLast'; run: number }
  | { kind: 'deleteRuns'; picks: number[] }
  | { kind: 'info'; name: number | null; jobNumber: number | null; takeoffBy: number | null; notes: number | null };

const SHEET_NAMES = [
  'M-101',
  ' M-102 ',
  'P-201  Level 2',
  '\tMech Room\n',
  'D\u00E9tail \u21163',
  '\u7BA1\u9053\u5E73\u9762\u56FE',
  'M-101',
  'Sheet "A" \\ rev 2',
] as const;

const PROJECT_NAMES = ['Sample Project', ' Sample Project ', 'Sample  Clinic', 'Job \u21165', 'A'] as const;
const INFO_TEXTS = [
  '',
  '   ',
  'S-100',
  ' 24-117 ',
  'Estimator A',
  'line one\nline two',
  'tab\tseparated',
  'a "quoted" word and a \\ backslash',
  'caf\u00E9 \uD83D\uDE00',
] as const;

// kind and extension go together (rule V3, C81): pdf/pdf, image/png or jpg, tiff/tif
const SOURCE_KINDS_USED = ['pdf', 'image', 'tiff', 'image'] as const;
const SOURCE_EXTENSIONS = ['pdf', 'png', 'tif', 'jpg'] as const;
const SHA256S = [SHA_A, SHA_B, SHA_C, 'f'.repeat(64), '0'.repeat(64)] as const;
const ORIGINAL_NAMES = ['M-101.pdf', 'scan 1.png', 'Plan \u21162.tiff', ''] as const;
const BYTE_LENGTHS = [0, 2048, 1048576, Number.MAX_SAFE_INTEGER] as const;

/** Raster descriptions; every one is at least 1000 x 800 px, so each calibration below fits each of them. */
const RASTERS: readonly MutableSheet['raster'][] = [
  pdfRaster(14400, 10800),
  pdfRaster(10800, 14400),
  imageRaster(4000, 3000, null, null),
  imageRaster(1000, 800, 96, 6), // an orientation tag found in the header: recorded, never applied
  imageRaster(2000, 1600, 72, 0), // a tag outside 1 to 8 is recorded as found
  imageRaster(1200, 900, null, 65535),
  {
    // a PDF page with a crop box that does not start at 0, /Rotate 90 and UserUnit 2
    widthPx: 3300,
    heightPx: 2550,
    pxPerInch: 150,
    pxPerPoint: 150 / 72,
    orientationTag: null,
    orientationApplied: false,
    pdfPage: { view: [-18, 36.5, 594, 828.5], rotate: 90, userUnit: 2 },
  },
  {
    widthPx: 1000,
    heightPx: 800,
    pxPerInch: 72,
    pxPerPoint: 1,
    orientationTag: null,
    orientationApplied: false,
    pdfPage: { view: [0, 0, 1000, 800], rotate: 270, userUnit: 0.5 },
  },
];

/**
 * Valid calibrations. Each has both points inside a 1000 x 800 px sheet
 * enlarged by 1 px, the points at least 1 px apart and a positive distance.
 */
export const CALIBRATIONS: readonly MutableCalibration[] = [
  { a: { x: 100, y: 100 }, b: { x: 400, y: 500 }, aZoom: 2, bZoom: 2, distanceFt: 100, enteredText: "100'", calibratedAt: T_CALIBRATED }, // 0.2 ft/px
  { a: { x: 0, y: 0 }, b: { x: 400, y: 0 }, aZoom: 1, bZoom: 4, distanceFt: 100, enteredText: '100', calibratedAt: T_CALIBRATED }, // 0.25
  { a: { x: -1, y: -1 }, b: { x: 299, y: 399 }, aZoom: 16, bZoom: 16, distanceFt: 62.5, enteredText: `62'-6"`, calibratedAt: T_CALIBRATED }, // 0.125
  { a: { x: 10, y: 20 }, b: { x: 10, y: 220 }, aZoom: 0.125, bZoom: 0.125, distanceFt: 12.5, enteredText: `12' 6"`, calibratedAt: T_CALIBRATED }, // 0.0625
  {
    a: { x: 0.5, y: 0.25 },
    b: { x: 640.5, y: 480.25 },
    aZoom: 0.3333333333333333,
    bZoom: 7.25,
    distanceFt: 33.25,
    enteredText: '33-3',
    calibratedAt: '2027-01-05T08:00:00.123Z',
  },
  { a: { x: 1001, y: 801 }, b: { x: 1, y: 1 }, aZoom: 1e-9, bZoom: 1e9, distanceFt: 0.001, enteredText: '0.012"', calibratedAt: T_CALIBRATED },
  { a: { x: 0, y: 0 }, b: { x: 1, y: 0 }, aZoom: 4, bZoom: 4, distanceFt: 100000, enteredText: '100000', calibratedAt: T_CALIBRATED }, // 1 px baseline
  // the same points and distance as the first, clicked at another zoom: a different calibration (C83)
  { a: { x: 100, y: 100 }, b: { x: 400, y: 500 }, aZoom: 2, bZoom: 8, distanceFt: 100, enteredText: "100'", calibratedAt: T_CALIBRATED },
];

function at<T>(list: readonly T[], n: number): T {
  return must(list[n % list.length], 'a list entry');
}

/** Makes ids `N00000000001`, `N00000000002`, ... : well formed, and never equal to a fixture id. */
export function makeFresh(prefix = 'N'): () => string {
  let n = 0;
  return () => {
    n += 1;
    return mkId(prefix, n);
  };
}

/**
 * Turns an intent into an operation that is valid for `model`, or `null`
 * when the document offers nothing to apply it to (no sheet to rename, no
 * calibrated sheet to draw on ...). Lists are read in the document's own
 * order, so the result depends only on the arguments.
 */
export function resolve(model: MutableDoc, intent: Intent, fresh: () => string): Op | null {
  const sheetIds = model.sheetOrder;
  const runIds = model.runOrder;
  switch (intent.kind) {
    case 'import': {
      const sources: MutableSource[] = [];
      const existing = Object.keys(model.sources).sort();
      let source: { id: string; pageCount: number; kind: MutableSource['kind'] };
      if (intent.newSource || existing.length === 0) {
        const id = fresh();
        const made: MutableSource = {
          id,
          kind: at(SOURCE_KINDS_USED, intent.sourceKind),
          file: `${id}.${at(SOURCE_EXTENSIONS, intent.sourceKind)}`,
          originalName: at(ORIGINAL_NAMES, intent.originalName),
          byteLength: at(BYTE_LENGTHS, intent.byteLength),
          sha256: at(SHA256S, intent.sha256),
          pageCount: intent.pageCount,
          importedAt: T_IMPORTED,
        };
        sources.push(made);
        source = made;
      } else {
        source = must(model.sources[at(existing, intent.pick)], 'a source');
      }
      const sheets: SheetInput[] = intent.sheets.map((s) => ({
        id: fresh(),
        name: at(SHEET_NAMES, s.name),
        source: { sourceId: source.id, pageIndex: s.page % source.pageCount },
        // A page of a PDF is a PDF page; a sheet of an image or TIFF is not (rule V4, C103).
        raster: clone(at(RASTERS.filter((r) => (r.pxPerPoint !== null) === (source.kind === 'pdf')), s.raster)),
      }));
      return { type: 'importSheets', sources, sheets };
    }
    case 'rename': {
      if (sheetIds.length === 0) return null;
      return { type: 'renameSheet', sheetId: at(sheetIds, intent.sheet), name: at(SHEET_NAMES, intent.name) };
    }
    case 'reorder': {
      const n = sheetIds.length;
      const shift = n === 0 ? 0 : intent.shift % n;
      const order = [...sheetIds.slice(shift), ...sheetIds.slice(0, shift)];
      if (intent.reverse) order.reverse();
      return { type: 'reorderSheets', order };
    }
    case 'deleteSheets': {
      if (sheetIds.length === 0) return { type: 'deleteSheets', sheetIds: [] };
      return { type: 'deleteSheets', sheetIds: intent.picks.map((p) => at(sheetIds, p)) };
    }
    case 'rotate': {
      if (sheetIds.length === 0) return null;
      return { type: 'rotateSheet', sheetId: at(sheetIds, intent.sheet), quarterTurns: intent.turns };
    }
    case 'calibrate': {
      if (sheetIds.length === 0) return null;
      return {
        type: 'setCalibration',
        sheetId: at(sheetIds, intent.sheet),
        calibration: clone(at(CALIBRATIONS, intent.variant)),
      };
    }
    case 'createRun': {
      const calibrated = sheetIds.filter((id) => must(model.sheets[id], 'a sheet').calibration !== null);
      if (calibrated.length === 0) return null;
      // keep only points at least 1e-6 px from the one before (rule V7)
      const kept: Pt[] = [];
      for (const p of intent.points) {
        const last = kept[kept.length - 1];
        if (last === undefined || Math.hypot(p.x - last.x, p.y - last.y) >= 1e-6) kept.push(p);
      }
      if (kept.length < 2) return null;
      return {
        type: 'createRun',
        id: fresh(),
        sheetId: at(calibrated, intent.sheet),
        vertices: kept.map((p) => ({ id: fresh(), x: p.x, y: p.y })),
      };
    }
    case 'append': {
      if (runIds.length === 0) return null;
      const runId = at(runIds, intent.run);
      const vertices = must(model.runs[runId], 'a run').vertices;
      const last = must(vertices[vertices.length - 1], 'the last vertex');
      if (!(Math.hypot(intent.point.x - last.x, intent.point.y - last.y) >= 1e-6)) return null;
      return { type: 'appendVertex', runId, vertex: { id: fresh(), x: intent.point.x, y: intent.point.y } };
    }
    case 'removeLast': {
      if (runIds.length === 0) return null;
      return { type: 'removeLastVertex', runId: at(runIds, intent.run) };
    }
    case 'deleteRuns': {
      if (runIds.length === 0) return { type: 'deleteRuns', runIds: [] };
      return { type: 'deleteRuns', runIds: intent.picks.map((p) => at(runIds, p)) };
    }
    case 'info': {
      const patch: InfoPatch = {};
      if (intent.name !== null) patch.name = at(PROJECT_NAMES, intent.name);
      if (intent.jobNumber !== null) patch.jobNumber = at(INFO_TEXTS, intent.jobNumber);
      if (intent.takeoffBy !== null) patch.takeoffBy = at(INFO_TEXTS, intent.takeoffBy);
      if (intent.notes !== null) patch.notes = at(INFO_TEXTS, intent.notes);
      return { type: 'updateProjectInfo', patch };
    }
  }
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** A coordinate: mostly on the sheet, sometimes far outside, with fractions and the odd negative zero. */
const coordArb: fc.Arbitrary<number> = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: -2000, max: 20000 }) },
  { weight: 3, arbitrary: fc.double({ min: -1e6, max: 1e6, noNaN: true }) },
  { weight: 1, arbitrary: fc.constantFrom(0, -0, 0.1, 0.5, 1 / 3, 0.001, 14400, 10800, 123456.789) },
);

const pointArb: fc.Arbitrary<Pt> = fc.record({ x: coordArb, y: coordArb });
const pick = fc.nat(60);
const optionalPick = fc.option(fc.nat(60), { nil: null });

/** One random intent. Drawing and importing are favoured so that documents fill up. */
export const intentArb: fc.Arbitrary<Intent> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('import' as const),
      newSource: fc.boolean(),
      sourceKind: fc.nat(3),
      sha256: fc.nat(4),
      pageCount: fc.integer({ min: 1, max: 4 }),
      byteLength: fc.nat(3),
      originalName: fc.nat(3),
      pick,
      sheets: fc.array(fc.record({ name: pick, page: pick, raster: pick }), { maxLength: 3 }),
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('rename' as const), sheet: pick, name: pick }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('reorder' as const), shift: pick, reverse: fc.boolean() }) },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant('deleteSheets' as const), picks: fc.array(pick, { maxLength: 3 }) }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ kind: fc.constant('rotate' as const), sheet: pick, turns: fc.integer({ min: -9, max: 9 }) }),
  },
  { weight: 5, arbitrary: fc.record({ kind: fc.constant('calibrate' as const), sheet: pick, variant: pick }) },
  {
    weight: 7,
    arbitrary: fc.record({
      kind: fc.constant('createRun' as const),
      sheet: pick,
      points: fc.array(pointArb, { minLength: 2, maxLength: 5 }),
    }),
  },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('append' as const), run: pick, point: pointArb }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('removeLast' as const), run: pick }) },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant('deleteRuns' as const), picks: fc.array(pick, { maxLength: 3 }) }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('info' as const),
      name: optionalPick,
      jobNumber: optionalPick,
      takeoffBy: optionalPick,
      notes: optionalPick,
    }),
  },
);

/** The document reached from `start` by the intents that apply, and the operations that led there. */
export function buildDoc(
  intents: readonly Intent[],
  start: MutableDoc = emptyDoc(),
): { doc: MutableDoc; ops: Op[] } {
  const fresh = makeFresh();
  let doc = clone(start);
  const ops: Op[] = [];
  for (const intent of intents) {
    const op = resolve(doc, intent, fresh);
    if (op === null) continue;
    ops.push(op);
    doc = applyOp(doc, op);
  }
  return { doc, ops };
}

/**
 * A random document that is valid by rules V1 to V10: whatever a random
 * sequence of valid commands leaves behind, according to the reference
 * model. A fresh plain object on every draw.
 */
export const docArb: fc.Arbitrary<MutableDoc> = fc
  .array(intentArb, { maxLength: 40, size: 'max' })
  .map((intents) => buildDoc(intents).doc);

const finiteArb: fc.Arbitrary<number> = fc
  .oneof(fc.integer({ min: -20000, max: 20000 }), fc.double({ min: -1e9, max: 1e9, noNaN: true }))
  .map(stored);

/** A random valid project file around a random valid document (rules F1 to F5). */
export const fileArb: fc.Arbitrary<MutableFile> = docArb.chain((doc) => {
  // ids for the view block: the document's sheets, and two that name no sheet (allowed: rule F5)
  const candidates = [...doc.sheetOrder, 'Stale0000001', 'Stale0000002'];
  return fc
    .record({
      appVersion: fc.constantFrom('0.1.0', '', '1.2.3-beta.1'),
      savedAt: fc.constantFrom(T_SAVED, '2027-01-05T08:00:00.123Z'),
      currentSheetId: fc.option(fc.constantFrom(...candidates), { nil: null }),
      entries: fc.array(
        fc.record({
          id: fc.constantFrom(...candidates),
          zoom: fc.double({ min: 0.001, max: 16, noNaN: true }),
          cx: finiteArb,
          cy: finiteArb,
        }),
        { maxLength: 4 },
      ),
    })
    .map(({ appVersion, savedAt, currentSheetId, entries }): MutableFile => {
      const sheets: MutableFile['view']['sheets'] = {};
      for (const e of entries) sheets[e.id] = { zoom: e.zoom, cx: e.cx, cy: e.cy };
      return {
        format: 'pipe-takeoff-project',
        schemaVersion: 1,
        appVersion,
        savedAt,
        doc: clone(doc),
        view: { currentSheetId, sheets },
      };
    });
});
