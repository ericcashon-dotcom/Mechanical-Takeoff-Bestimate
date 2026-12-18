/**
 * White-box tests for `store.ts`: the history (labels, redo cleared, no-op
 * dispatches, failed dispatches), revisions and saving (C66), listeners
 * (C62), re-entry (C63), coalescing (C64, C65), freezing (C67) and structural
 * sharing.
 */

import { setAutoFreeze } from 'immer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { importSheets, renameSheet, rotateSheet, updateProjectInfo } from './commands';
import type { Command } from './commands';
import { CoreError } from './errors';
import type { ProjectDoc } from './model';
import { newProjectDoc } from './projectFile';
import { createDocStore } from './store';
import type { DocStore } from './store';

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
        { id: SRC, kind: 'pdf', file: 'a.pdf', originalName: 'a.pdf', byteLength: 1, pageCount: 2, importedAt: NOW },
      ],
      sheets: [SHEET_A, SHEET_B].map((id, pageIndex) => ({
        id,
        name: `Sheet ${pageIndex + 1}`,
        source: { sourceId: SRC, pageIndex },
        raster: { widthPx: 1000, heightPx: 800, pxPerInch: null, pxPerPoint: null },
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
