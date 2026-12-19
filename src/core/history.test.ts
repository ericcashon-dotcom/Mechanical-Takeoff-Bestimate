/**
 * History targets (core-notes C91): `undoTarget` / `redoTarget` of the store
 * and `sheetsTouchedBy`. One case per Phase 1 command type; the table fails
 * for a command type that has no case.
 */

import { describe, expect, it } from 'vitest';

import {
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
import type { Command, CommandType } from './commands';
import type { ProjectDoc } from './model';
import { newProjectDoc } from './projectFile';
import { createDocStore } from './store';
import type { DocStore } from './store';

const NOW = '2026-12-17T20:55:45.000Z';
const SRC = 'Source000001';
const SRC2 = 'Source000002';
const A = 'SheetA000001';
const B = 'SheetB000001';
const C = 'SheetC000001';
const RUN = 'RunAA0000001';

const raster = { widthPx: 1000, heightPx: 800, pxPerInch: null, pxPerPoint: null, orientationTag: null, orientationApplied: false, pdfPage: null } as const;

function source(id: string, pageCount: number) {
  return { id, kind: 'image' as const, file: `${id}.png`, originalName: 'a.png', byteLength: 1, sha256: 'ab'.repeat(32), pageCount, importedAt: NOW };
}

const calibration = { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, aZoom: 1, bZoom: 1, distanceFt: 10, enteredText: '10', calibratedAt: NOW };

/** Sheets A and B, both calibrated; a run of three vertices on B. */
function makeStore(): DocStore {
  const store = createDocStore(newProjectDoc({ name: 'History' }, () => 'DocId0000001', NOW));
  store.dispatch(
    importSheets({
      sources: [source(SRC, 2)],
      sheets: [A, B].map((id, pageIndex) => ({ id, name: `Sheet ${id[5] ?? ''}`, source: { sourceId: SRC, pageIndex }, raster })),
    }),
  );
  store.dispatch(setCalibration(A, calibration));
  store.dispatch(setCalibration(B, calibration));
  store.dispatch(
    createRun({
      id: RUN,
      sheetId: B,
      vertices: [
        { id: 'VertexAA0001', x: 10, y: 10 },
        { id: 'VertexAA0002', x: 200, y: 10 },
        { id: 'VertexAA0003', x: 200, y: 300 },
      ],
    }),
  );
  return createDocStore(structuredClone(store.getState()));
}

/** Each Phase 1 command, applied to `makeStore()`, and the sheets its entry must name. */
const CASES: Record<CommandType, { readonly command: () => Command; readonly sheets: readonly string[] }> = {
  importSheets: {
    command: () => importSheets({ sources: [source(SRC2, 1)], sheets: [{ id: C, name: 'Sheet C', source: { sourceId: SRC2, pageIndex: 0 }, raster }] }),
    sheets: [C],
  },
  renameSheet: { command: () => renameSheet(A, 'P-101'), sheets: [A] },
  reorderSheets: { command: () => reorderSheets([B, A]), sheets: [] },
  deleteSheets: { command: () => deleteSheets([B]), sheets: [B] },
  rotateSheet: { command: () => rotateSheet(A, 1), sheets: [A] },
  setCalibration: { command: () => setCalibration(A, { ...calibration, distanceFt: 20 }), sheets: [A] },
  createRun: {
    command: () =>
      createRun({
        id: 'RunBB0000001',
        sheetId: A,
        vertices: [
          { id: 'VertexBB0001', x: 1, y: 1 },
          { id: 'VertexBB0002', x: 50, y: 1 },
        ],
      }),
    sheets: [A],
  },
  appendVertex: { command: () => appendVertex(RUN, { id: 'VertexAA0004', x: 400, y: 300 }), sheets: [B] },
  removeLastVertex: { command: () => removeLastVertex(RUN), sheets: [B] },
  deleteRuns: { command: () => deleteRuns([RUN]), sheets: [B] },
  updateProjectInfo: { command: () => updateProjectInfo({ name: 'Renamed' }), sheets: [] },
};

describe('history targets (C91)', () => {
  it('has a case for every command type', () => {
    expect(Object.keys(CASES).sort()).toEqual([...COMMAND_TYPES].sort());
  });

  for (const type of COMMAND_TYPES) {
    it(`${type}: the entry names the sheets it changed, through dispatch, undo and redo`, () => {
      const store = makeStore();
      const before: ProjectDoc = store.getState();
      expect(store.undoTarget).toBeNull();
      expect(store.redoTarget).toBeNull();
      const { command, sheets } = CASES[type];
      const made = command();
      expect(made.type).toBe(type);
      expect(store.dispatch(made)).toBe(true);
      expect(store.undoTarget).toEqual({ label: made.label, sheetIds: sheets });
      expect(store.undoLabel).toBe(made.label);
      expect(store.redoTarget).toBeNull();
      store.undo();
      expect(store.getState()).toEqual(before);
      expect(store.undoTarget).toBeNull();
      expect(store.redoTarget).toEqual({ label: made.label, sheetIds: sheets });
      expect(store.redoLabel).toBe(made.label);
      store.redo();
      expect(store.undoTarget).toEqual({ label: made.label, sheetIds: sheets });
      expect(store.redoTarget).toBeNull();
    });
  }

  it('a coalesced chain over one sheet names that sheet once; a chain over two names both, in order', () => {
    const store = makeStore();
    store.dispatch(appendVertex(RUN, { id: 'VertexAA0004', x: 400, y: 300 }), { coalesceKey: 'k' });
    store.dispatch(appendVertex(RUN, { id: 'VertexAA0005', x: 400, y: 500 }), { coalesceKey: 'k' });
    expect(store.undoTarget).toEqual({ label: 'Draw segment', sheetIds: [B] });
    store.dispatch(renameSheet(A, 'P-1'), { coalesceKey: 'k' });
    expect(store.undoTarget).toEqual({ label: 'Draw segment', sheetIds: [B, A] });
  });

  it('several entries: each undo and redo moves the targets one step', () => {
    const store = makeStore();
    store.dispatch(renameSheet(A, 'P-1'));
    store.dispatch(deleteRuns([RUN]));
    expect(store.undoTarget).toEqual({ label: 'Delete runs', sheetIds: [B] });
    store.undo();
    expect(store.undoTarget).toEqual({ label: 'Rename sheet', sheetIds: [A] });
    expect(store.redoTarget).toEqual({ label: 'Delete runs', sheetIds: [B] });
    store.undo();
    expect(store.undoTarget).toBeNull();
    expect(store.redoTarget).toEqual({ label: 'Rename sheet', sheetIds: [A] });
    store.redo();
    store.dispatch(updateProjectInfo({ jobNumber: '7' }));
    expect(store.redoTarget).toBeNull();
    expect(store.undoTarget).toEqual({ label: 'Edit project info', sheetIds: [] });
  });

  it('a target is a copy: changing it changes nothing in the store', () => {
    const store = makeStore();
    store.dispatch(renameSheet(A, 'P-1'));
    const target = store.undoTarget;
    (target?.sheetIds as string[] | undefined)?.push('x');
    expect(store.undoTarget?.sheetIds).toEqual([A]);
  });

  it('deleting a sheet with runs names the sheet once (its runs are on it)', () => {
    const store = makeStore();
    store.dispatch(deleteSheets([B, A]));
    expect(store.undoTarget?.sheetIds).toEqual(expect.arrayContaining([A, B]));
    expect(store.undoTarget?.sheetIds).toHaveLength(2);
  });
});
