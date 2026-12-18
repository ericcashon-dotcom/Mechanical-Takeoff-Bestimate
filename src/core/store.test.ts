/**
 * White-box tests for `store.ts`: the history (labels, redo cleared, no-op
 * dispatches, failed dispatches), revisions and saving (C66), listeners
 * (C62), re-entry (C63), coalescing (C64, C65), freezing (C67), structural
 * sharing, and the store's check of every result (C87), with its recorded
 * benchmark.
 */

import { setAutoFreeze } from 'immer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  appendVertex,
  createRun,
  importSheets,
  removeLastVertex,
  renameSheet,
  rotateSheet,
  setCalibration,
  updateProjectInfo,
} from './commands';
import type { Command } from './commands';
import { CoreError } from './errors';
import type { DocValidationResult, ProjectDoc, Run } from './model';
import { newProjectDoc, serializeProjectFile, validateProjectDoc } from './projectFile';
import { createDocStore } from './store';
import type { DocStore, DocStoreOptions } from './store';

const NOW = '2026-12-17T20:55:45.000Z';
const SRC = 'Source000001';
const SHEET_A = 'SheetA000001';
const SHEET_B = 'SheetB000001';

/** A project with one source and two sheets, A and B (uncalibrated, unrotated). Not frozen. */
function makeDoc(): ProjectDoc {
  const doc = newProjectDoc({ name: 'Riverside Clinic' }, () => 'DocId0000001', NOW);
  const withSheets = createDocStore(doc);
  withSheets.dispatch(
    importSheets({
      sources: [
        {
          id: SRC,
          kind: 'image',
          file: `${SRC}.png`,
          originalName: 'a.png',
          byteLength: 1,
          sha256: 'ab'.repeat(32),
          pageCount: 2,
          importedAt: NOW,
        },
      ],
      sheets: [SHEET_A, SHEET_B].map((id, pageIndex) => ({
        id,
        name: `Sheet ${pageIndex + 1}`,
        source: { sourceId: SRC, pageIndex },
        raster: {
          widthPx: 1000,
          heightPx: 800,
          pxPerInch: null,
          pxPerPoint: null,
          orientationTag: null,
          orientationApplied: false,
          pdfPage: null,
        },
      })),
    }),
  );
  return structuredClone(withSheets.getState());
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

/** Whether `value` and everything reachable from it is frozen. */
function isDeepFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true;
  if (!Object.isFrozen(value)) return false;
  return Object.values(value).every(isDeepFrozen);
}

/** A command of its own (C51: `type` is any string) that sets the notes. */
function setNotes(notes: string, label = 'Set notes'): Command {
  return {
    type: 'test.setNotes',
    label,
    apply: (draft) => {
      draft.info.notes = notes;
    },
  };
}

/** The history of a store as the interface sees it. */
function historyOf(store: DocStore): { canUndo: boolean; canRedo: boolean; undoLabel: string | null; redoLabel: string | null } {
  return { canUndo: store.canUndo, canRedo: store.canRedo, undoLabel: store.undoLabel, redoLabel: store.redoLabel };
}

describe('a new store', () => {
  it('holds the initial document itself, frozen in place, with an empty history at revision 0', () => {
    const doc = makeDoc();
    const store = createDocStore(doc);
    expect(store.getState()).toBe(doc);
    expect(isDeepFrozen(doc)).toBe(true);
    expect(store.revision).toBe(0);
    expect(store.isDirty).toBe(false);
    expect(historyOf(store)).toEqual({ canUndo: false, canRedo: false, undoLabel: null, redoLabel: null });
    expect(store.undo()).toBe(false);
    expect(store.redo()).toBe(false);
    expect(store.revision).toBe(0);
  });

  it('freezes all the way down even when the outer object is frozen already', () => {
    const doc = makeDoc();
    Object.freeze(doc);
    createDocStore(doc);
    expect(isDeepFrozen(doc)).toBe(true);
  });

  it('refuses something that is not an object (INVALID_ARGUMENT)', () => {
    for (const value of [null, undefined, 5, 'doc', []]) {
      expect(thrownCode(() => createDocStore(value as unknown as ProjectDoc))).toBe('INVALID_ARGUMENT');
    }
  });

  it('shares nothing with another store', () => {
    const first = createDocStore(makeDoc());
    const second = createDocStore(makeDoc());
    first.dispatch(setNotes('x'));
    expect(second.revision).toBe(0);
    expect(second.canUndo).toBe(false);
    expect(second.getState().info.notes).toBe('');
  });
});

describe('dispatch, undo and redo', () => {
  it('follows the documented example', () => {
    const store = createDocStore(newProjectDoc({ name: 'Job 24-117' }, () => 'DocId0000001', NOW));
    const seen: number[] = [];
    const unsubscribe = store.subscribe(() => seen.push(store.revision));

    expect(store.dispatch(updateProjectInfo({ jobNumber: '24-117' }))).toBe(true);
    expect(store.revision).toBe(1);
    expect(store.canUndo).toBe(true);
    expect(store.undoLabel).toBe('Edit project info');
    expect(store.isDirty).toBe(true);

    expect(store.dispatch(updateProjectInfo({ jobNumber: '24-117' }))).toBe(false);
    expect(store.revision).toBe(1);

    store.markSaved(1);
    expect(store.isDirty).toBe(false);

    expect(store.undo()).toBe(true);
    expect(store.getState().info.jobNumber).toBe('');
    expect(store.revision).toBe(2);
    expect(store.redoLabel).toBe('Edit project info');
    expect(store.isDirty).toBe(true);
    expect(store.redo()).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.undo()).toBe(false);
    expect(seen).toEqual([1, 2, 3, 4]);
    unsubscribe();
  });

  it('calls apply exactly once, on a draft, and ignores what it returns', () => {
    const store = createDocStore(makeDoc());
    const apply = vi.fn((draft: Parameters<Command['apply']>[0]) => {
      draft.info.notes = 'n';
      return 'ignored';
    });
    expect(store.dispatch({ type: 'test', label: 'Test', apply })).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(store.getState().info.notes).toBe('n');
  });

  it('labels each entry with its command, and moves entries between the stacks', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(renameSheet(SHEET_A, 'First'));
    store.dispatch(rotateSheet(SHEET_A, 1));
    expect(historyOf(store)).toEqual({ canUndo: true, canRedo: false, undoLabel: 'Rotate sheet', redoLabel: null });
    store.undo();
    expect(historyOf(store)).toEqual({ canUndo: true, canRedo: true, undoLabel: 'Rename sheet', redoLabel: 'Rotate sheet' });
    store.undo();
    expect(historyOf(store)).toEqual({ canUndo: false, canRedo: true, undoLabel: null, redoLabel: 'Rename sheet' });
    store.redo();
    expect(historyOf(store)).toEqual({ canUndo: true, canRedo: true, undoLabel: 'Rename sheet', redoLabel: 'Rotate sheet' });
  });

  it('empties the redo stack on a change, but keeps it for a dispatch that changes nothing', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'));
    store.dispatch(setNotes('b'));
    store.undo();
    expect(store.canRedo).toBe(true);
    expect(store.dispatch(setNotes('a'))).toBe(false); // the notes are 'a' already
    expect(store.canRedo).toBe(true);
    expect(store.revision).toBe(3);
    expect(store.dispatch(setNotes('c'))).toBe(true);
    expect(store.canRedo).toBe(false);
    expect(store.redo()).toBe(false);
  });

  it('leaves everything as it was when the command throws, and passes on the same error', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'));
    store.dispatch(setNotes('b'));
    store.undo();
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.getState();
    const error = new Error('refused');
    const failing: Command = {
      type: 'test.fail',
      label: 'Fail',
      apply: (draft) => {
        draft.info.notes = 'half-done';
        throw error;
      },
    };
    let caught: unknown;
    try {
      store.dispatch(failing);
    } catch (thrown) {
      caught = thrown;
    }
    expect(caught).toBe(error);
    expect(store.getState()).toBe(before);
    expect(store.getState().info.notes).toBe('a');
    expect(store.revision).toBe(3);
    expect(historyOf(store)).toEqual({ canUndo: true, canRedo: true, undoLabel: 'Set notes', redoLabel: 'Set notes' });
    expect(listener).not.toHaveBeenCalled();
    // the store is usable afterwards
    expect(store.dispatch(setNotes('c'))).toBe(true);
  });

  it('refuses a malformed command or options (INVALID_ARGUMENT) and stays usable', () => {
    const store = createDocStore(makeDoc());
    for (const command of [
      null,
      undefined,
      'rename',
      {},
      { type: 'x', label: 'X' },
      { type: 5, label: 'X', apply: () => undefined },
      { type: 'x', label: null, apply: () => undefined },
      { type: 'x', label: 'X', apply: 'not a function' },
    ]) {
      expect(thrownCode(() => store.dispatch(command as unknown as Command))).toBe('INVALID_ARGUMENT');
    }
    for (const opts of [null, 5, 'key', { coalesceKey: 5 }, { coalesceKey: null }]) {
      expect(thrownCode(() => store.dispatch(setNotes('x'), opts as never))).toBe('INVALID_ARGUMENT');
    }
    expect(store.revision).toBe(0);
    expect(store.dispatch(setNotes('x'), { coalesceKey: undefined })).toBe(true);
    expect(store.dispatch(setNotes('y'), {})).toBe(true);
  });

  it('returns the same state object until the next change', () => {
    const store = createDocStore(makeDoc());
    const first = store.getState();
    expect(store.getState()).toBe(first);
    store.dispatch(setNotes('x'));
    expect(store.getState()).not.toBe(first);
  });

  it('undoes to a document deep-equal to the one before, and redoes to the one after', () => {
    const initial = makeDoc();
    const store = createDocStore(structuredClone(initial));
    store.dispatch(renameSheet(SHEET_B, 'Second'));
    store.dispatch(rotateSheet(SHEET_B, 3));
    store.dispatch(setNotes('n'));
    const final = structuredClone(store.getState());
    while (store.undo());
    expect(store.getState()).toEqual(initial);
    while (store.redo());
    expect(store.getState()).toEqual(final);
    expect(store.revision).toBe(9);
  });
});

describe('frozen state and structural sharing', () => {
  afterEach(() => {
    setAutoFreeze(true);
  });

  it('hands out deeply frozen documents after dispatch, undo and redo', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(renameSheet(SHEET_A, 'x'));
    expect(isDeepFrozen(store.getState())).toBe(true);
    store.undo();
    expect(isDeepFrozen(store.getState())).toBe(true);
    store.redo();
    expect(isDeepFrozen(store.getState())).toBe(true);
  });

  it('keeps freezing when Immer’s shared instance has auto-freeze switched off', () => {
    setAutoFreeze(false);
    const store = createDocStore(makeDoc());
    store.dispatch(renameSheet(SHEET_A, 'x'));
    expect(isDeepFrozen(store.getState())).toBe(true);
  });

  it('keeps the identity of everything a change did not touch', () => {
    const store = createDocStore(makeDoc());
    const before = store.getState();
    store.dispatch(renameSheet(SHEET_A, 'x'));
    const after = store.getState();
    expect(after.sheets).not.toBe(before.sheets);
    expect(after.sheets[SHEET_A]).not.toBe(before.sheets[SHEET_A]);
    expect(after.sheets[SHEET_B]).toBe(before.sheets[SHEET_B]);
    expect(after.sheets[SHEET_A]?.raster).toBe(before.sheets[SHEET_A]?.raster);
    expect(after.sources).toBe(before.sources);
    expect(after.info).toBe(before.info);
    expect(after.sheetOrder).toBe(before.sheetOrder);
    store.undo();
    expect(store.getState().sheets[SHEET_B]).toBe(before.sheets[SHEET_B]);
    expect(store.getState().info).toBe(before.info);
  });
});

describe('revision and saving', () => {
  it('counts every change, merged or not, and never goes down', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'), { coalesceKey: 'k' });
    store.dispatch(setNotes('b'), { coalesceKey: 'k' });
    expect(store.revision).toBe(2);
    store.undo();
    expect(store.revision).toBe(3);
    store.redo();
    expect(store.revision).toBe(4);
    store.dispatch(setNotes('b'));
    expect(store.revision).toBe(4);
  });

  it('compares revisions, not documents', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'));
    store.markSaved(1);
    expect(store.isDirty).toBe(false);
    store.undo();
    store.redo(); // the same document as at revision 1, but revision 3
    expect(store.isDirty).toBe(true);
    store.markSaved(0); // an older revision may be recorded too
    expect(store.isDirty).toBe(true);
    store.markSaved(3);
    expect(store.isDirty).toBe(false);
  });

  it('markSaved is not a change: no notification, same revision, same history', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'));
    const listener = vi.fn();
    store.subscribe(listener);
    store.markSaved(1);
    expect(listener).not.toHaveBeenCalled();
    expect(store.revision).toBe(1);
    expect(store.canUndo).toBe(true);
  });

  it('refuses a revision that is not an integer from 0 to the current one (INVALID_ARGUMENT)', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'));
    for (const value of [-1, 2, 0.5, NaN, Infinity, '1', null, undefined]) {
      expect(thrownCode(() => store.markSaved(value as number))).toBe('INVALID_ARGUMENT');
    }
    expect(store.isDirty).toBe(true);
  });
});

describe('listeners', () => {
  it('are called after every change, in subscription order, with the store fully updated', () => {
    const store = createDocStore(makeDoc());
    const calls: string[] = [];
    store.subscribe(() =>
      calls.push(`first r${store.revision} ${store.getState().info.notes} undo:${store.undoLabel} redo:${store.redoLabel}`),
    );
    store.subscribe(() => calls.push(`second r${store.revision}`));
    store.dispatch(setNotes('a'));
    store.undo();
    store.redo();
    expect(calls).toEqual([
      'first r1 a undo:Set notes redo:null',
      'second r1',
      'first r2  undo:null redo:Set notes',
      'second r2',
      'first r3 a undo:Set notes redo:null',
      'second r3',
    ]);
  });

  it('are not called for a dispatch that changes nothing or throws, or for an undo with nothing to undo', () => {
    const store = createDocStore(makeDoc());
    const listener = vi.fn();
    store.subscribe(listener);
    store.dispatch(setNotes(''));
    expect(() => store.dispatch(renameSheet('NoSuchSheet1', 'x'))).toThrow(CoreError);
    store.undo();
    store.redo();
    expect(listener).not.toHaveBeenCalled();
  });

  it('subscribing or unsubscribing during a notification takes effect from the next change', () => {
    const store = createDocStore(makeDoc());
    const calls: string[] = [];
    const late = (): void => {
      calls.push('late');
    };
    let unsubscribeSecond: () => void = () => undefined;
    store.subscribe(() => {
      calls.push('first');
      if (store.revision === 1) {
        store.subscribe(late);
        unsubscribeSecond();
      }
    });
    unsubscribeSecond = store.subscribe(() => calls.push('second'));
    store.dispatch(setNotes('a'));
    expect(calls).toEqual(['first', 'second']);
    calls.length = 0;
    store.dispatch(setNotes('b'));
    expect(calls).toEqual(['first', 'late']);
  });

  it('a function subscribed twice is called twice, and each unsubscribe removes one subscription', () => {
    const store = createDocStore(makeDoc());
    const listener = vi.fn();
    const unsubscribeOne = store.subscribe(listener);
    store.subscribe(listener);
    store.dispatch(setNotes('a'));
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribeOne();
    unsubscribeOne(); // a second call does nothing
    store.dispatch(setNotes('b'));
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('when one throws, the others are still called, the first error is rethrown and the change stays', () => {
    const store = createDocStore(makeDoc());
    const firstError = new Error('first');
    const calls: string[] = [];
    store.subscribe(() => {
      calls.push('a');
      throw firstError;
    });
    store.subscribe(() => {
      calls.push('b');
      throw new Error('second');
    });
    store.subscribe(() => calls.push('c'));
    let caught: unknown;
    try {
      store.dispatch(setNotes('kept'));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(firstError);
    expect(calls).toEqual(['a', 'b', 'c']);
    expect(store.getState().info.notes).toBe('kept');
    expect(store.revision).toBe(1);
    expect(store.undoLabel).toBe('Set notes');
    // the store is not left busy
    expect(() => store.undo()).toThrow(firstError);
    expect(store.getState().info.notes).toBe('');
  });

  it('refuses a listener that is not a function (INVALID_ARGUMENT)', () => {
    const store = createDocStore(makeDoc());
    for (const value of [null, undefined, 'f', {}]) {
      expect(thrownCode(() => store.subscribe(value as unknown as () => void))).toBe('INVALID_ARGUMENT');
    }
  });

  it('may call markSaved', () => {
    const store = createDocStore(makeDoc());
    store.subscribe(() => store.markSaved(store.revision));
    store.dispatch(setNotes('a'));
    expect(store.isDirty).toBe(false);
  });
});

describe('no re-entry (C63)', () => {
  it('dispatch, undo and redo from inside apply throw REENTRANT_DISPATCH and change nothing', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'));
    store.undo(); // something to undo and to redo
    store.dispatch(setNotes('b'), { coalesceKey: 'k' });
    store.undo();
    const codes: string[] = [];
    const nested: Command = {
      type: 'test.nested',
      label: 'Nested',
      apply: (draft) => {
        codes.push(thrownCode(() => store.dispatch(setNotes('inner'))));
        codes.push(thrownCode(() => store.undo()));
        codes.push(thrownCode(() => store.redo()));
        draft.info.jobNumber = 'outer';
      },
    };
    const revision = store.revision;
    expect(store.dispatch(nested)).toBe(true);
    expect(codes).toEqual(['REENTRANT_DISPATCH', 'REENTRANT_DISPATCH', 'REENTRANT_DISPATCH']);
    expect(store.revision).toBe(revision + 1);
    expect(store.getState().info.notes).toBe('');
    expect(store.getState().info.jobNumber).toBe('outer');
  });

  it('a nested dispatch that is not caught makes the outer dispatch fail without a change', () => {
    const store = createDocStore(makeDoc());
    const nested: Command = {
      type: 'test.nested',
      label: 'Nested',
      apply: () => {
        store.dispatch(setNotes('inner'));
      },
    };
    expect(thrownCode(() => store.dispatch(nested))).toBe('REENTRANT_DISPATCH');
    expect(store.revision).toBe(0);
    expect(store.dispatch(setNotes('later'))).toBe(true);
  });

  it('dispatch, undo and redo from a listener throw REENTRANT_DISPATCH', () => {
    const store = createDocStore(makeDoc());
    const codes: string[] = [];
    store.subscribe(() => {
      if (codes.length > 0) return;
      codes.push(thrownCode(() => store.dispatch(setNotes('from listener'))));
      codes.push(thrownCode(() => store.undo()));
      codes.push(thrownCode(() => store.redo()));
    });
    store.dispatch(setNotes('a'));
    expect(codes).toEqual(['REENTRANT_DISPATCH', 'REENTRANT_DISPATCH', 'REENTRANT_DISPATCH']);
    expect(store.revision).toBe(1);
    expect(store.getState().info.notes).toBe('a');
    expect(store.undo()).toBe(true);
  });
});

describe('coalescing (C64)', () => {
  it('merges dispatches with the same key into one undo step that keeps the first label', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(rotateSheet(SHEET_A, 1), { coalesceKey: `rotate:${SHEET_A}` });
    store.dispatch(setNotes('x', 'Other label'), { coalesceKey: `rotate:${SHEET_A}` });
    store.dispatch(rotateSheet(SHEET_A, 1), { coalesceKey: `rotate:${SHEET_A}` });
    expect(store.revision).toBe(3);
    expect(store.undoLabel).toBe('Rotate sheet');
    expect(store.getState().sheets[SHEET_A]?.rotation).toBe(180);
    expect(store.undo()).toBe(true);
    expect(store.getState()).toEqual(makeDoc());
    expect(store.canUndo).toBe(false);
    expect(store.redo()).toBe(true);
    expect(store.getState().sheets[SHEET_A]?.rotation).toBe(180);
    expect(store.getState().info.notes).toBe('x');
    expect(store.canRedo).toBe(false);
  });

  it('does not merge into an entry made without the key, and a dispatch without the key ends the chain', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'));
    store.dispatch(setNotes('b'), { coalesceKey: 'k' }); // the previous change had no key: a new entry
    store.dispatch(setNotes('c')); // no key: a new entry, and the chain ends
    store.dispatch(setNotes('d'), { coalesceKey: 'k' }); // a new entry
    let entries = 0;
    while (store.undo()) entries += 1;
    expect(entries).toBe(4);
  });

  it('a different key starts a new entry', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'), { coalesceKey: 'k1' });
    store.dispatch(setNotes('b'), { coalesceKey: 'k2' });
    store.dispatch(setNotes('c'), { coalesceKey: 'k2' });
    store.undo();
    expect(store.getState().info.notes).toBe('a');
    store.undo();
    expect(store.getState().info.notes).toBe('');
  });

  it('an undo or a redo ends the chain', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'), { coalesceKey: 'k' });
    store.dispatch(setNotes('b'), { coalesceKey: 'k' });
    store.undo();
    store.dispatch(setNotes('c'), { coalesceKey: 'k' }); // after an undo: a new entry
    store.dispatch(setNotes('d'), { coalesceKey: 'k' }); // merges with 'c'
    store.undo();
    expect(store.getState().info.notes).toBe('');
    store.redo();
    store.dispatch(setNotes('e'), { coalesceKey: 'k' }); // after a redo: a new entry
    store.undo();
    expect(store.getState().info.notes).toBe('d');
  });

  it('a dispatch that changes nothing or throws does not end the chain', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'), { coalesceKey: 'k' });
    store.dispatch(setNotes('a')); // no change, no key
    store.dispatch(setNotes('a'), { coalesceKey: 'other' }); // no change, other key
    expect(() => store.dispatch(renameSheet('NoSuchSheet1', 'x'))).toThrow(CoreError);
    store.dispatch(setNotes('b'), { coalesceKey: 'k' }); // still merges
    expect(store.undo()).toBe(true);
    expect(store.getState().info.notes).toBe('');
    expect(store.canUndo).toBe(false);
  });

  it('the empty key is no key', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('a'), { coalesceKey: '' });
    store.dispatch(setNotes('b'), { coalesceKey: '' });
    store.undo();
    expect(store.getState().info.notes).toBe('a');
  });

  it('keeps a merged entry whose net effect is nil', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(rotateSheet(SHEET_A, 1), { coalesceKey: 'k' });
    store.dispatch(rotateSheet(SHEET_A, -1), { coalesceKey: 'k' });
    expect(store.getState()).toEqual(makeDoc());
    expect(store.canUndo).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.getState()).toEqual(makeDoc());
    expect(store.revision).toBe(3);
  });

  it('a new merged change clears the redo stack', () => {
    const store = createDocStore(makeDoc());
    store.dispatch(setNotes('x'));
    store.undo();
    store.dispatch(setNotes('a'), { coalesceKey: 'k' });
    expect(store.canRedo).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The store's check (C87)
// ---------------------------------------------------------------------------

const RUN_1 = 'Run100000001';
const RUN_2 = 'Run200000001';
const vid = (n: number): string => `Vtx${String(n).padStart(9, '0')}`;

/**
 * `makeDoc()` with a scale on sheet A and two runs on it: RUN_1 with three
 * vertices, RUN_2 with two. A valid document; not frozen.
 */
function makeDrawnDoc(): ProjectDoc {
  const store = createDocStore(makeDoc());
  store.dispatch(
    setCalibration(SHEET_A, {
      a: { x: 0, y: 0 },
      b: { x: 500, y: 0 },
      aZoom: 1,
      bZoom: 1,
      distanceFt: 100,
      enteredText: "100'",
      calibratedAt: NOW,
    }),
  );
  store.dispatch(
    createRun({
      id: RUN_1,
      sheetId: SHEET_A,
      vertices: [
        { id: vid(1), x: 0, y: 0 },
        { id: vid(2), x: 300, y: 0 },
        { id: vid(3), x: 300, y: 400 },
      ],
    }),
  );
  store.dispatch(
    createRun({
      id: RUN_2,
      sheetId: SHEET_A,
      vertices: [
        { id: vid(4), x: 10, y: 10 },
        { id: vid(5), x: 20, y: 10 },
      ],
    }),
  );
  return structuredClone(store.getState());
}

/** A command of its own that leaves a run with one vertex. Breaks rule V7. */
function dropToOneVertex(runId: string): Command {
  return {
    type: 'test.dropToOneVertex',
    label: 'Drop vertices',
    apply: (draft) => {
      const run = draft.runs[runId];
      if (run === undefined) throw new Error('test setup: no such run');
      run.vertices.length = 1;
    },
  };
}

/** A command of its own that gives the second vertex of a run the id of the first. Breaks rule V8. */
function reuseVertexId(runId: string): Command {
  return {
    type: 'test.reuseVertexId',
    label: 'Reuse a vertex id',
    apply: (draft) => {
      const [first, second] = draft.runs[runId]?.vertices ?? [];
      if (first === undefined || second === undefined) throw new Error('test setup: no such run');
      second.id = first.id;
    },
  };
}

/** Commands of their own that each break one rule of a valid document. */
const BREAKING_COMMANDS: readonly (readonly [string, Command, string])[] = [
  ['a run left with one vertex', dropToOneVertex(RUN_1), `doc.runs.${RUN_1}.vertices`],
  ['a vertex id used twice', reuseVertexId(RUN_1), `doc.runs.${RUN_1}.vertices.1.id`],
  [
    'a vertex id of another run',
    {
      type: 'test.stealVertexId',
      label: 'Steal',
      apply: (draft) => {
        const vertex = draft.runs[RUN_2]?.vertices[0];
        if (vertex !== undefined) vertex.id = vid(1);
      },
    },
    `doc.runs.${RUN_2}.vertices.0.id`,
  ],
  [
    'a stored length',
    {
      type: 'test.storeLength',
      label: 'Store a length',
      apply: (draft) => {
        (draft.runs[RUN_1] as unknown as Record<string, unknown>).lengthFt = 140;
      },
    },
    `doc.runs.${RUN_1}.lengthFt`,
  ],
  [
    'a scale taken away under its runs',
    {
      type: 'test.clearCalibration',
      label: 'Clear scale',
      apply: (draft) => {
        const sheet = draft.sheets[SHEET_A];
        if (sheet !== undefined) sheet.calibration = null;
      },
    },
    `doc.runs.${RUN_1}.sheetId`,
  ],
  [
    'a run removed from the map but not from the order',
    {
      type: 'test.halfDelete',
      label: 'Half delete',
      apply: (draft) => {
        delete draft.runs[RUN_2];
      },
    },
    'doc.runOrder.1',
  ],
  [
    'a run number given a second time',
    {
      type: 'test.renumber',
      label: 'Renumber',
      apply: (draft) => {
        const run = draft.runs[RUN_2];
        if (run !== undefined) run.number = 1;
      },
    },
    `doc.runs.${RUN_2}.number`,
  ],
  [
    'a run counter lowered',
    {
      type: 'test.lowerCounter',
      label: 'Lower counter',
      apply: (draft) => {
        const sheet = draft.sheets[SHEET_A];
        if (sheet !== undefined) sheet.nextRunNumber = 2;
      },
    },
    `doc.runs.${RUN_2}.number`,
  ],
  [
    'a coordinate that is not a number',
    {
      type: 'test.nanCoordinate',
      label: 'NaN',
      apply: (draft) => {
        const vertex = draft.runs[RUN_1]?.vertices[2];
        if (vertex !== undefined) vertex.y = Number.NaN;
      },
    },
    `doc.runs.${RUN_1}.vertices.2.y`,
  ],
  [
    'a blank project name',
    {
      type: 'test.blankName',
      label: 'Blank',
      apply: (draft) => {
        draft.info.name = '  ';
      },
    },
    'doc.info.name',
  ],
];

/** Everything about a store that a refused dispatch must leave alone. */
function snapshotOf(store: DocStore): object {
  return { state: store.getState(), ...historyOf(store), revision: store.revision, isDirty: store.isDirty };
}

/** The CoreError `action` throws; fails when it throws something else or nothing. */
function thrownCoreError(action: () => unknown): CoreError {
  try {
    action();
  } catch (error) {
    if (error instanceof CoreError) return error;
    throw error;
  }
  throw new Error('expected a CoreError, but nothing was thrown');
}

describe("the store's check (C87)", () => {
  const checked: DocStoreOptions = { validate: validateProjectDoc };

  /**
   * A checked store on the drawn document with one change that can be undone
   * ("Rename sheet") and one that can be redone ("Edit project info"), so
   * that both stacks have something to lose.
   */
  function checkedStoreWithHistory(): DocStore {
    const store = createDocStore(makeDrawnDoc(), checked);
    store.dispatch(renameSheet(SHEET_B, 'Roof'));
    store.dispatch(updateProjectInfo({ notes: 'checked' }));
    store.undo();
    expect(historyOf(store)).toEqual({
      canUndo: true,
      canRedo: true,
      undoLabel: 'Rename sheet',
      redoLabel: 'Edit project info',
    });
    expect(store.revision).toBe(3);
    return store;
  }

  it('the fixture is a valid document', () => {
    expect(validateProjectDoc(makeDrawnDoc())).toEqual({ ok: true });
    expect(validateProjectDoc(makeDoc())).toEqual({ ok: true });
  });

  describe('a test-defined command that writes an invalid document', () => {
    it.each(BREAKING_COMMANDS)('%s: refused with INVALID_DOCUMENT, and nothing changes', (_what, command, path) => {
      const store = checkedStoreWithHistory();
      const listener = vi.fn();
      store.subscribe(listener);
      const state = store.getState();
      const before = snapshotOf(store);

      const error = thrownCoreError(() => store.dispatch(command));
      expect(error.code).toBe('INVALID_DOCUMENT');
      expect(error.message.startsWith(`${command.type}: ${path}: `), error.message).toBe(true);

      // the document (the very same object), the history, the redo stack and the revision
      expect(store.getState()).toBe(state);
      expect(snapshotOf(store)).toEqual(before);
      expect(store.getState()).toEqual({ ...makeDrawnDoc(), sheets: store.getState().sheets });
      expect(store.getState().sheets[SHEET_B]?.name).toBe('Roof');
      // no listener was called
      expect(listener).not.toHaveBeenCalled();
      // and the document is still valid and can still be saved
      expect(validateProjectDoc(store.getState())).toEqual({ ok: true });
    });

    it.each(BREAKING_COMMANDS)('%s: the message is <command type>: <path>: <problem>', (_what, command) => {
      // what the check says about the document the command would have written
      const unchecked = createDocStore(makeDrawnDoc());
      unchecked.dispatch(command);
      const verdict = validateProjectDoc(unchecked.getState());
      expect(verdict.ok).toBe(false);
      if (verdict.ok) return;

      const store = createDocStore(makeDrawnDoc(), checked);
      const error = thrownCoreError(() => store.dispatch(command));
      expect(error.message).toBe(`${command.type}: ${verdict.path}: ${verdict.problem}`);
    });

    it('the store works as before after a refusal: redo, a new dispatch, undo', () => {
      const store = checkedStoreWithHistory();
      expect(thrownCode(() => store.dispatch(dropToOneVertex(RUN_1)))).toBe('INVALID_DOCUMENT');
      expect(store.redo()).toBe(true);
      expect(store.getState().info.notes).toBe('checked');
      expect(thrownCode(() => store.dispatch(reuseVertexId(RUN_1)))).toBe('INVALID_DOCUMENT');
      expect(store.dispatch(appendVertex(RUN_1, { id: vid(9), x: 0, y: 400 }))).toBe(true);
      expect(store.getState().runs[RUN_1]?.vertices).toHaveLength(4);
      expect(store.undo()).toBe(true);
      expect(store.undo()).toBe(true);
      expect(store.undo()).toBe(true);
      expect(store.getState()).toEqual(makeDrawnDoc());
      expect(store.canUndo).toBe(false);
    });

    it('a refused dispatch is not a no-op: it throws, it does not return false', () => {
      const store = createDocStore(makeDrawnDoc(), checked);
      let returned: unknown = 'nothing';
      expect(() => {
        returned = store.dispatch(dropToOneVertex(RUN_1));
      }).toThrow(CoreError);
      expect(returned).toBe('nothing');
    });

    it('does not mark the store dirty, and leaves a saved store saved', () => {
      const store = createDocStore(makeDrawnDoc(), checked);
      store.dispatch(setNotes('a'));
      store.markSaved(store.revision);
      expect(store.isDirty).toBe(false);
      expect(thrownCode(() => store.dispatch(dropToOneVertex(RUN_1)))).toBe('INVALID_DOCUMENT');
      expect(store.isDirty).toBe(false);
      expect(store.revision).toBe(1);
    });
  });

  describe('merged (coalesced) dispatches are checked too', () => {
    it('refuses an invalid dispatch that would merge, and keeps the entry it would have merged into', () => {
      const store = createDocStore(makeDrawnDoc(), checked);
      const listener = vi.fn();
      store.dispatch(rotateSheet(SHEET_A, 1), { coalesceKey: 'k' });
      store.subscribe(listener);
      const before = snapshotOf(store);

      expect(thrownCode(() => store.dispatch(dropToOneVertex(RUN_1), { coalesceKey: 'k' }))).toBe('INVALID_DOCUMENT');
      expect(snapshotOf(store)).toEqual(before);
      expect(listener).not.toHaveBeenCalled();
      expect(store.getState().sheets[SHEET_A]?.rotation).toBe(90);

      // one undo takes back exactly the rotation: nothing of the refused command was merged in
      expect(store.undo()).toBe(true);
      expect(store.getState()).toEqual(makeDrawnDoc());
      expect(store.canUndo).toBe(false);
      expect(store.redo()).toBe(true);
      expect(store.getState().sheets[SHEET_A]?.rotation).toBe(90);
      expect(store.getState().runs[RUN_1]?.vertices).toHaveLength(3);
    });

    it('a refused dispatch does not end the chain (C64): the next one with the key still merges', () => {
      const store = createDocStore(makeDrawnDoc(), checked);
      store.dispatch(rotateSheet(SHEET_A, 1), { coalesceKey: 'k' });
      expect(thrownCode(() => store.dispatch(reuseVertexId(RUN_1), { coalesceKey: 'k' }))).toBe('INVALID_DOCUMENT');
      store.dispatch(rotateSheet(SHEET_A, 1), { coalesceKey: 'k' });
      expect(store.getState().sheets[SHEET_A]?.rotation).toBe(180);
      expect(store.revision).toBe(2);
      expect(store.undo()).toBe(true);
      expect(store.getState()).toEqual(makeDrawnDoc());
      expect(store.canUndo).toBe(false);
    });

    it('runs the check on the result of every merged dispatch, not once for the chain', () => {
      const seen: ProjectDoc[] = [];
      const store = createDocStore(makeDrawnDoc(), {
        validate: (doc) => {
          seen.push(doc);
          return validateProjectDoc(doc);
        },
      });
      for (let i = 0; i < 5; i++) store.dispatch(rotateSheet(SHEET_A, 1), { coalesceKey: 'k' });
      expect(seen).toHaveLength(5);
      expect(seen.map((doc) => doc.sheets[SHEET_A]?.rotation)).toEqual([90, 180, 270, 0, 90]);
      expect(seen[4]).toBe(store.getState());
    });
  });

  describe('what is checked, and when', () => {
    function spiedStore(doc: ProjectDoc = makeDrawnDoc()): { store: DocStore; validate: ReturnType<typeof vi.fn<(doc: ProjectDoc) => DocValidationResult>> } {
      const validate = vi.fn((candidate: ProjectDoc) => validateProjectDoc(candidate));
      return { store: createDocStore(doc, { validate }), validate };
    }

    it('the check gets the document the dispatch produced, before it is committed', () => {
      const states: { during: ProjectDoc; given: ProjectDoc; revision: number; canUndo: boolean }[] = [];
      const store: DocStore = createDocStore(makeDrawnDoc(), {
        validate: (doc) => {
          states.push({ during: store.getState(), given: doc, revision: store.revision, canUndo: store.canUndo });
          return { ok: true };
        },
      });
      const initial = store.getState();
      const listener = vi.fn(() => {
        // by the time a listener runs, the check is over
        expect(states).toHaveLength(1);
      });
      store.subscribe(listener);
      expect(store.dispatch(setNotes('a'))).toBe(true);
      expect(states).toHaveLength(1);
      expect(states[0]?.during).toBe(initial); // nothing committed yet
      expect(states[0]?.revision).toBe(0);
      expect(states[0]?.canUndo).toBe(false);
      expect(states[0]?.given).toBe(store.getState()); // the very document that then became the state
      expect(states[0]?.given.info.notes).toBe('a');
      expect(isDeepFrozen(states[0]?.given)).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('once for every dispatch that changes something', () => {
      const { store, validate } = spiedStore();
      store.dispatch(setNotes('a'));
      store.dispatch(renameSheet(SHEET_A, 'Roof'));
      store.dispatch(appendVertex(RUN_2, { id: vid(9), x: 20, y: 90 }));
      expect(validate).toHaveBeenCalledTimes(3);
      expect(validate.mock.calls.every((call) => call.length === 1)).toBe(true);
    });

    it('undo and redo are not checked', () => {
      const { store, validate } = spiedStore();
      store.dispatch(setNotes('a'));
      store.dispatch(setNotes('b'));
      expect(validate).toHaveBeenCalledTimes(2);
      store.undo();
      store.undo();
      store.redo();
      store.redo();
      store.undo();
      expect(validate).toHaveBeenCalledTimes(2);
      expect(store.getState().info.notes).toBe('a');
    });

    it('undo and redo go through even where the check would refuse', () => {
      let strict = false;
      const store = createDocStore(makeDrawnDoc(), {
        validate: (doc) => (strict ? { ok: false, path: 'doc', problem: 'refused by the test' } : validateProjectDoc(doc)),
      });
      store.dispatch(setNotes('a'));
      strict = true;
      expect(thrownCode(() => store.dispatch(setNotes('b')))).toBe('INVALID_DOCUMENT');
      expect(store.undo()).toBe(true);
      expect(store.getState().info.notes).toBe('');
      expect(store.redo()).toBe(true);
      expect(store.getState().info.notes).toBe('a');
      expect(store.revision).toBe(3);
    });

    it('a dispatch that changes nothing is not checked (C65)', () => {
      const { store, validate } = spiedStore();
      expect(store.dispatch(setNotes(''))).toBe(false);
      expect(store.dispatch(renameSheet(SHEET_A, 'Sheet 1'))).toBe(false);
      expect(store.dispatch(rotateSheet(SHEET_A, 4))).toBe(false);
      expect(validate).not.toHaveBeenCalled();
      expect(store.revision).toBe(0);
    });

    it('a command that throws is not checked, and its own error passes unchanged', () => {
      const { store, validate } = spiedStore();
      expect(thrownCode(() => store.dispatch(renameSheet('Nothing00001', 'x')))).toBe('UNKNOWN_SHEET');
      const own = new Error('from the command');
      expect(() => store.dispatch({ type: 'test.throws', label: 'Throws', apply: () => { throw own; } })).toThrow(own);
      expect(validate).not.toHaveBeenCalled();
    });

    it('the initial document is not validated (C67), with or without the option', () => {
      const validate = vi.fn((doc: ProjectDoc) => validateProjectDoc(doc));
      const broken = makeDrawnDoc();
      (broken.runs[RUN_1] as unknown as { vertices: unknown[] }).vertices.length = 1;
      expect(validateProjectDoc(broken).ok).toBe(false);

      const store = createDocStore(broken, { validate });
      expect(validate).not.toHaveBeenCalled();
      expect(store.getState()).toBe(broken);
      expect(isDeepFrozen(broken)).toBe(true);

      // a command that leaves it broken is refused; one that repairs it is accepted
      expect(thrownCode(() => store.dispatch(setNotes('still broken')))).toBe('INVALID_DOCUMENT');
      expect(store.getState()).toBe(broken);
      expect(store.dispatch(removeLastVertex(RUN_1))).toBe(true); // a run left with one vertex is deleted
      expect(validateProjectDoc(store.getState())).toEqual({ ok: true });
      expect(store.dispatch(setNotes('repaired'))).toBe(true);
    });
  });

  describe('without the option nothing is checked', () => {
    it.each([
      ['no options', undefined],
      ['empty options', {}],
      ['validate: undefined (C14)', { validate: undefined }],
    ])('%s: the same commands go through', (_what, options) => {
      for (const [, command] of BREAKING_COMMANDS) {
        const store = createDocStore(makeDrawnDoc(), options);
        const listener = vi.fn();
        store.subscribe(listener);
        expect(store.dispatch(command)).toBe(true);
        expect(store.revision).toBe(1);
        expect(store.undoLabel).toBe(command.label);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(validateProjectDoc(store.getState()).ok).toBe(false);
        // the writer still refuses such a document at save (C73)
        expect(
          thrownCode(() =>
            serializeProjectFile({
              format: 'pipe-takeoff-project',
              schemaVersion: 1,
              appVersion: '0.1.0',
              savedAt: NOW,
              doc: store.getState(),
              view: { currentSheetId: null, sheets: {} },
            }),
          ),
        ).toBe('INVALID_PROJECT_FILE');
        // and undo brings the valid document back
        store.undo();
        expect(store.getState()).toEqual(makeDrawnDoc());
      }
    });

    it('ignores properties of the options it does not know', () => {
      const store = createDocStore(makeDrawnDoc(), { check: validateProjectDoc } as DocStoreOptions);
      expect(store.dispatch(dropToOneVertex(RUN_1))).toBe(true);
    });
  });

  describe('the options', () => {
    it.each([
      ['null', null],
      ['a string', 'validate'],
      ['a number', 5],
      ['an array', [validateProjectDoc]],
      ['a function', validateProjectDoc],
      ['validate that is a string', { validate: 'validateProjectDoc' }],
      ['validate that is null', { validate: null }],
      ['validate that is true', { validate: true }],
      ['validate that is an object', { validate: { ok: true } }],
    ])('throws INVALID_ARGUMENT for %s, and does not freeze the document', (_what, options) => {
      const doc = makeDrawnDoc();
      expect(thrownCode(() => createDocStore(doc, options as DocStoreOptions))).toBe('INVALID_ARGUMENT');
      expect(Object.isFrozen(doc)).toBe(false);
    });

    it('a verdict of { ok: true } is accepted, with or without other properties', () => {
      const store = createDocStore(makeDrawnDoc(), {
        validate: () => ({ ok: true, note: 'fine' }) as DocValidationResult,
      });
      expect(store.dispatch(dropToOneVertex(RUN_1))).toBe(true); // this check accepts everything
    });

    it.each([
      ['undefined', undefined],
      ['null', null],
      ['true', true],
      ['false', false],
      ['a string', 'ok'],
      ['an array', [true]],
      ['an empty object', {}],
      ['ok that is not exactly true', { ok: 1 }],
      ['ok: "true"', { ok: 'true' }],
      ['a failure without path and problem', { ok: false }],
      ['a failure whose path is not a string', { ok: false, path: 7, problem: 'x' }],
    ])('an answer that is not { ok: true } refuses the dispatch: %s', (_what, answer) => {
      const store = createDocStore(makeDrawnDoc(), { validate: () => answer as unknown as DocValidationResult });
      const listener = vi.fn();
      store.subscribe(listener);
      const before = snapshotOf(store);
      const error = thrownCoreError(() => store.dispatch(setNotes('a')));
      expect(error.code).toBe('INVALID_DOCUMENT');
      expect(error.message.startsWith('test.setNotes: ')).toBe(true);
      expect(error.message.length).toBeGreaterThan('test.setNotes: '.length);
      expect(snapshotOf(store)).toEqual(before);
      expect(listener).not.toHaveBeenCalled();
    });

    it('uses the path and problem of any check, not only validateProjectDoc', () => {
      const store = createDocStore(makeDrawnDoc(), {
        validate: () => ({ ok: false, path: 'doc.somewhere', problem: 'is not as the test wants it' }),
      });
      const error = thrownCoreError(() => store.dispatch(setNotes('a')));
      expect(error.code).toBe('INVALID_DOCUMENT');
      expect(error.message).toBe('test.setNotes: doc.somewhere: is not as the test wants it');
    });

    it('a check that throws: its error passes unchanged, nothing changes, and the store stays usable', () => {
      const own = new Error('the check itself failed');
      let fail = true;
      const store = createDocStore(makeDrawnDoc(), {
        validate: (doc) => {
          if (fail) throw own;
          return validateProjectDoc(doc);
        },
      });
      const listener = vi.fn();
      store.subscribe(listener);
      const before = snapshotOf(store);
      expect(() => store.dispatch(setNotes('a'))).toThrow(own);
      expect(snapshotOf(store)).toEqual(before);
      expect(listener).not.toHaveBeenCalled();
      fail = false;
      expect(store.dispatch(setNotes('a'))).toBe(true); // not stuck in "busy"
      expect(store.undo()).toBe(true);
    });

    it('a check that calls the store back gets REENTRANT_DISPATCH (C63), and nothing changes', () => {
      const store: DocStore = createDocStore(makeDrawnDoc(), {
        validate: () => {
          store.undo();
          return { ok: true };
        },
      });
      const before = snapshotOf(store);
      expect(thrownCode(() => store.dispatch(setNotes('a')))).toBe('REENTRANT_DISPATCH');
      expect(snapshotOf(store)).toEqual(before);
    });

    it('the option is read once, when the store is made', () => {
      const options: { validate?: (doc: ProjectDoc) => DocValidationResult } = { validate: validateProjectDoc };
      const store = createDocStore(makeDrawnDoc(), options);
      delete options.validate;
      expect(thrownCode(() => store.dispatch(dropToOneVertex(RUN_1)))).toBe('INVALID_DOCUMENT');
    });
  });

  it('the built-in commands pass the check and behave as without it', () => {
    const plain = createDocStore(makeDrawnDoc());
    const withCheck = createDocStore(makeDrawnDoc(), checked);
    const commands = (): Command[] => [
      renameSheet(SHEET_A, 'Level 1'),
      rotateSheet(SHEET_B, 3),
      appendVertex(RUN_2, { id: vid(9), x: 20, y: 90 }),
      removeLastVertex(RUN_1),
      updateProjectInfo({ jobNumber: '24-117' }),
      createRun({ id: 'Run300000001', sheetId: SHEET_A, vertices: [{ id: vid(10), x: 1, y: 1 }, { id: vid(11), x: 2, y: 2 }] }),
    ];
    for (const store of [plain, withCheck]) {
      for (const command of commands()) expect(store.dispatch(command)).toBe(true);
    }
    expect(withCheck.getState()).toEqual(plain.getState());
    expect(withCheck.revision).toBe(plain.revision);
    while (withCheck.undo()) plain.undo();
    expect(withCheck.getState()).toEqual(makeDrawnDoc());
    expect(plain.getState()).toEqual(makeDrawnDoc());
  });
});

// ---------------------------------------------------------------------------
// Undo is exact, checked (C115), and deeply frozen always (C116)
// ---------------------------------------------------------------------------

describe('the replay of every dispatch (C115)', () => {
  /** Sheet A calibrated at 500 px = 100 ft, sheet B not calibrated. */
  function calibratedDoc(): ProjectDoc {
    const store = createDocStore(makeDoc());
    store.dispatch(
      setCalibration(SHEET_A, {
        a: { x: 0, y: 0 },
        b: { x: 500, y: 0 },
        aZoom: 1,
        bZoom: 1,
        distanceFt: 100,
        enteredText: "100'",
        calibratedAt: NOW,
      }),
    );
    return structuredClone(store.getState());
  }

  /** The command of the review finding: change sheet A's scale and put the same draft object into a new sheet B. */
  const copyScale: Command = {
    type: 'later.copyScale',
    label: 'Copy scale',
    apply: (draft) => {
      const from = draft.sheets[SHEET_A];
      const to = draft.sheets[SHEET_B];
      if (from?.calibration == null || to === undefined) throw new Error('test setup');
      from.calibration.distanceFt = 50;
      from.calibration.enteredText = "50'";
      draft.sheets[SHEET_B] = { ...to, calibration: from.calibration };
    },
  };

  it('refuses a change whose patches would bring back a wrong scale', () => {
    for (const options of [undefined, { validate: validateProjectDoc }]) {
      const store = createDocStore(calibratedDoc(), options);
      const before = store.getState();
      const listener = vi.fn();
      store.subscribe(listener);
      let message = '';
      try {
        store.dispatch(copyScale);
      } catch (error) {
        if (!(error instanceof CoreError)) throw error;
        expect(error.code).toBe('INVALID_DOCUMENT');
        message = error.message;
      }
      expect(message.startsWith('later.copyScale: doc: ')).toBe(true);
      expect(store.getState()).toBe(before);
      expect(store.getState().sheets[SHEET_A]?.calibration?.distanceFt).toBe(100);
      expect(store.revision).toBe(0);
      expect(store.canUndo).toBe(false);
      expect(listener).not.toHaveBeenCalled();
    }
  });

  it('is done before the check of the document: validate is not called for a change that is refused by it', () => {
    const validate = vi.fn((): DocValidationResult => ({ ok: true }));
    const store = createDocStore(calibratedDoc(), { validate });
    expect(thrownCode(() => store.dispatch(copyScale))).toBe('INVALID_DOCUMENT');
    expect(validate).not.toHaveBeenCalled();
  });

  it('treats NaN as equal to itself, so a number that is not one does not block undo', () => {
    // No built-in command stores NaN; a store without the check accepts it, and undo must still be exact.
    const store = createDocStore(calibratedDoc());
    const setZoom = (value: number): Command => ({
      type: 'test.zoom',
      label: 'Zoom',
      apply: (draft) => {
        const calibration = draft.sheets[SHEET_A]?.calibration;
        if (calibration != null) calibration.aZoom = value;
      },
    });
    expect(store.dispatch(setZoom(Number.NaN))).toBe(true);
    expect(store.dispatch(setZoom(3))).toBe(true); // the inverse patch of this one holds NaN
    expect(store.undo()).toBe(true);
    expect(store.getState().sheets[SHEET_A]?.calibration?.aZoom).toBeNaN();
    expect(store.undo()).toBe(true);
    expect(store.getState()).toEqual(calibratedDoc());
  });

  it('refuses a value that contains itself: it could not be replayed', () => {
    const store = createDocStore(calibratedDoc());
    const before = store.getState();
    const loop: Record<string, unknown> = { name: 'loop' };
    loop.self = loop;
    const command: Command = {
      type: 'test.loop',
      label: 'Loop',
      apply: (draft) => {
        (draft.info as unknown as Record<string, unknown>).extra = loop;
      },
    };
    expect(thrownCode(() => store.dispatch(command))).toBe('INVALID_DOCUMENT');
    expect(store.getState()).toBe(before);
    expect(store.revision).toBe(0);
  });
});

describe('frozen all the way down, also below a frozen object (C116)', () => {
  it('freezes the contents of an object a command stored frozen at its top', () => {
    const store = createDocStore(makeDoc(), { validate: validateProjectDoc });
    const calibration = Object.freeze({
      a: { x: 0, y: 0 },
      b: { x: 500, y: 0 },
      aZoom: 1,
      bZoom: 1,
      distanceFt: 100,
      enteredText: "100'",
      calibratedAt: NOW,
    });
    store.dispatch({
      type: 'test.frozenTop',
      label: 'Frozen top',
      apply: (draft) => {
        const sheet = draft.sheets[SHEET_B];
        if (sheet !== undefined) sheet.calibration = calibration;
      },
    });
    const stored = store.getState().sheets[SHEET_B]?.calibration;
    expect(stored).toBeDefined();
    expect(Object.isFrozen(stored?.a)).toBe(true);
    expect(Object.isFrozen(stored?.b)).toBe(true);
    expect(() => {
      (stored as unknown as { b: { x: number } }).b.x = 5;
    }).toThrow(TypeError);
    expect(store.getState().sheets[SHEET_B]?.calibration?.b.x).toBe(500);
  });

  it('keeps untouched branches identical while doing so', () => {
    const store = createDocStore(makeDoc());
    const before = store.getState();
    store.dispatch(renameSheet(SHEET_A, 'Renamed'));
    const after = store.getState();
    expect(after.sheets[SHEET_B]).toBe(before.sheets[SHEET_B]);
    expect(after.sources).toBe(before.sources);
    expect(after.sheets[SHEET_A]?.raster).toBe(before.sheets[SHEET_A]?.raster);
    expect(Object.isFrozen(after.sheets[SHEET_A])).toBe(true);
    expect(Object.isFrozen(after.sheets)).toBe(true);
    expect(Object.isFrozen(after)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Recorded benchmark (C87): one dispatch with the check at 5,000 runs of 6
// vertices. NOT a gate: nothing here fails on a slow machine. The numbers are
// printed so that a session can record them.
// ---------------------------------------------------------------------------

describe('benchmark, recorded and not a gate (C87)', () => {
  const RUNS = 5000;
  const VERTICES_PER_RUN = 6;
  const SAMPLES = 15;

  /** A 12-character id from a letter and a number. */
  const numbered = (letter: string, n: number): string => `${letter}${n.toString(36).padStart(11, '0')}`;

  /** The drawn document grown to 5,000 runs of 6 vertices on sheet A, built directly (not by 5,000 dispatches). */
  function makeLargeDoc(): ProjectDoc {
    const doc = makeDrawnDoc() as { -readonly [K in keyof ProjectDoc]: ProjectDoc[K] };
    const runs: Record<string, Run> = {};
    const runOrder: string[] = [];
    for (let r = 0; r < RUNS; r++) {
      const id = numbered('R', r);
      const vertices = [];
      for (let v = 0; v < VERTICES_PER_RUN; v++) {
        vertices.push({ id: numbered('V', r * VERTICES_PER_RUN + v), x: (r % 100) * 9 + v * 7.25, y: Math.floor(r / 100) * 15 + (v % 2) * 11.5 });
      }
      runs[id] = { id, sheetId: SHEET_A, number: r + 1, vertices, props: null };
      runOrder.push(id);
    }
    const sheetA = doc.sheets[SHEET_A];
    if (sheetA === undefined) throw new Error('test setup: no sheet A');
    doc.sheets = { ...doc.sheets, [SHEET_A]: { ...sheetA, nextRunNumber: RUNS + 1 } };
    doc.runs = runs;
    doc.runOrder = runOrder;
    return doc;
  }

  function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
  }

  /** Milliseconds per dispatch of one `appendVertex`, each on a different run: the median of `SAMPLES`. */
  function measure(store: DocStore, firstVertexNumber: number): number {
    const times: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const command = appendVertex(numbered('R', i * 300), { id: numbered('W', firstVertexNumber + i), x: -50 - i, y: -50 });
      const start = performance.now();
      store.dispatch(command);
      times.push(performance.now() - start);
    }
    return median(times);
  }

  it(
    'one dispatch with the check at 5,000 runs of 6 vertices',
    () => {
      const large = makeLargeDoc();
      expect(Object.keys(large.runs)).toHaveLength(RUNS);
      expect(validateProjectDoc(large)).toEqual({ ok: true });

      const plain = createDocStore(structuredClone(large));
      const withCheck = createDocStore(structuredClone(large), { validate: validateProjectDoc });
      // one dispatch each first, so that neither measurement pays for warming up
      plain.dispatch(setNotes('warm'));
      withCheck.dispatch(setNotes('warm'));

      const plainMs = measure(plain, 0);
      const checkedMs = measure(withCheck, 0);
      const checkAloneTimes: number[] = [];
      for (let i = 0; i < SAMPLES; i++) {
        const start = performance.now();
        validateProjectDoc(withCheck.getState());
        checkAloneTimes.push(performance.now() - start);
      }

      // what was measured did what it should: the same document either way, and a valid one
      expect(withCheck.getState()).toEqual(plain.getState());
      expect(withCheck.revision).toBe(SAMPLES + 1);
      expect(validateProjectDoc(withCheck.getState())).toEqual({ ok: true });
      // and the check still refuses at this size
      expect(thrownCode(() => withCheck.dispatch(dropToOneVertex(numbered('R', 4999))))).toBe('INVALID_DOCUMENT');

      console.log(
        `[benchmark C87] ${RUNS} runs x ${VERTICES_PER_RUN} vertices, appendVertex, median of ${SAMPLES}: ` +
          `dispatch without the check ${plainMs.toFixed(2)} ms, ` +
          `dispatch with the check ${checkedMs.toFixed(2)} ms, ` +
          `validateProjectDoc alone ${median(checkAloneTimes).toFixed(2)} ms`,
      );
    },
    120_000,
  );
});
