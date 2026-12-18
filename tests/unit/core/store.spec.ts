// Black-box tests of src/core/store.ts, written from the contract only
// (docs/core-notes.md "commands.ts and store.ts", clarifications C61 to C67
// and C87, and the TSDoc of createDocStore and DocStore).
//
// Most tests drive the store with small commands defined here, so that what is
// tested is the store itself (atomicity, history, coalescing, revisions,
// listeners, freezing, sharing) and not the eleven built-in commands. The last
// part checks the whole store against an independent model of its history,
// over random sequences of the built-in commands, undos, redos and saves.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CoreError,
  appendVertex,
  createDocStore,
  createRun,
  deleteRuns,
  deleteSheets,
  importSheets,
  parseProjectFile,
  removeLastVertex,
  renameSheet,
  reorderSheets,
  rotateSheet,
  serializeProjectFile,
  setCalibration,
  updateProjectInfo,
  validateProjectDoc,
} from '../../../src/core/index';
import type { Command, DocStore, DocValidationResult, ProjectDoc } from '../../../src/core/index';
import { LABEL_OF, applyOp, commandOf, intentArb, makeFresh, resolve } from './docModel';
import type { Intent, Op } from './docModel';
import {
  ID,
  baseDoc,
  calibration500,
  clone,
  emptyDoc,
  expectCoreError,
  expectDeepFrozen,
  expectSameData,
  fileOf,
} from './helpers';
import type { DocDraft, MutableDoc } from './helpers';

// ---------------------------------------------------------------------------
// Test commands
// ---------------------------------------------------------------------------

/** A command made here, so the store is tested apart from the built-in commands. */
function cmd(label: string, apply: (d: DocDraft) => unknown): Command {
  // apply's return value is handed to the store as it is (the store must ignore it)
  return { type: 'test', label, apply };
}

/** Sets the notes to `text` (a change unless the notes already say it). */
const setNotes = (text: string, label = 'Set notes'): Command =>
  cmd(label, (d) => {
    d.info.notes = text;
  });

/** Appends `text` to the notes: always a change. */
const appendNotes = (text: string, label = 'Append notes'): Command =>
  cmd(label, (d) => {
    d.info.notes += text;
  });

/** Changes nothing. */
const nothing = (label = 'Nothing'): Command => cmd(label, () => undefined);

/** Mutates the draft, then throws: the store must keep nothing of it. */
const failing = (error: unknown): Command =>
  cmd('Failing', (d) => {
    d.info.notes = 'half done';
    d.sheetOrder.reverse();
    throw error;
  });

interface Watched {
  readonly store: DocStore;
  readonly calls: number[]; // the revision seen by the listener at each call
}

function watched(doc: MutableDoc = baseDoc()): Watched {
  const store = createDocStore(doc);
  const calls: number[] = [];
  store.subscribe(() => {
    calls.push(store.revision);
  });
  return { store, calls };
}

/** Everything observable about a store's history, for before/after comparisons. */
function snapshot(store: DocStore): Record<string, unknown> {
  return {
    state: store.getState(),
    revision: store.revision,
    canUndo: store.canUndo,
    canRedo: store.canRedo,
    undoLabel: store.undoLabel,
    redoLabel: store.redoLabel,
    isDirty: store.isDirty,
  };
}

function expectSnapshot(store: DocStore, expected: Record<string, unknown>): void {
  const now = snapshot(store);
  expect(now.state).toBe(expected.state);
  expect({ ...now, state: null }).toStrictEqual({ ...expected, state: null });
}

// ---------------------------------------------------------------------------
// A new store
// ---------------------------------------------------------------------------

describe('createDocStore', () => {
  it('holds the very document it was given, frozen in place, at revision 0 with no history', () => {
    const doc = baseDoc();
    const store = createDocStore(doc);
    expect(store.getState()).toBe(doc);
    expectDeepFrozen(doc, 'initial doc');
    expect(store.revision).toBe(0);
    expect(store.canUndo).toBe(false);
    expect(store.canRedo).toBe(false);
    expect(store.undoLabel).toBeNull();
    expect(store.redoLabel).toBeNull();
    expect(store.isDirty).toBe(false);
    expect(store.getState()).toBe(store.getState());
  });

  it('trusts the document: it does not validate it', () => {
    const broken = baseDoc();
    broken.info.name = '';
    broken.runOrder = [];
    expect(() => createDocStore(broken)).not.toThrow();
  });

  it('keeps stores independent of each other', () => {
    const a = createDocStore(baseDoc());
    const b = createDocStore(baseDoc());
    expect(a.dispatch(setNotes('only a'))).toBe(true);
    expect(b.getState().info.notes).toBe('');
    expect(b.revision).toBe(0);
    expect(b.canUndo).toBe(false);
    expect(b.undo()).toBe(false);
    expect(a.getState().info.notes).toBe('only a');
  });
});

// ---------------------------------------------------------------------------
// dispatch
// ---------------------------------------------------------------------------

describe('dispatch', () => {
  it('applies a change: returns true, revision + 1, one history entry with the label, listeners notified', () => {
    const { store, calls } = watched();
    const before = store.getState();
    expect(store.dispatch(setNotes('first', 'Write notes'))).toBe(true);
    const after = store.getState();
    expect(after).not.toBe(before);
    expect(after.info.notes).toBe('first');
    expect(before.info.notes).toBe(''); // the old document is untouched
    expect(store.revision).toBe(1);
    expect(store.canUndo).toBe(true);
    expect(store.canRedo).toBe(false);
    expect(store.undoLabel).toBe('Write notes');
    expect(store.redoLabel).toBeNull();
    expect(store.isDirty).toBe(true);
    expect(calls).toEqual([1]);
    expectDeepFrozen(after);
  });

  it('calls apply exactly once, on a draft of the current document', () => {
    const store = createDocStore(baseDoc());
    let calls = 0;
    let seenName: string | undefined;
    store.dispatch(
      cmd('Count', (d) => {
        calls += 1;
        seenName = d.info.name;
        d.info.jobNumber = 'X';
      }),
    );
    expect(calls).toBe(1);
    expect(seenName).toBe('Sample Project');
  });

  it('ignores what apply returns', () => {
    const store = createDocStore(baseDoc());
    // a value returned without touching the draft: no change
    expect(store.dispatch(cmd('Return a value', () => ({ info: { name: 'replaced' } })))).toBe(false);
    expect(store.getState().info.name).toBe('Sample Project');
    // a value returned after changing the draft: the change counts, the value does not
    expect(
      store.dispatch(
        cmd('Change and return', (d) => {
          d.info.notes = 'changed';
          return { replaced: true };
        }),
      ),
    ).toBe(true);
    expectSameData(store.getState(), { ...baseDoc(), info: { ...baseDoc().info, notes: 'changed' } });
  });

  describe('a command that throws', () => {
    it('changes nothing at all and passes on the very same error', () => {
      const { store, calls } = watched();
      store.dispatch(setNotes('one'));
      store.dispatch(setNotes('two'));
      store.undo(); // so there is something on the redo stack too
      const before = snapshot(store);
      const callsBefore = calls.length;
      const error = new CoreError('UNKNOWN_SHEET', 'test');
      let caught: unknown;
      try {
        store.dispatch(failing(error));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBe(error);
      expectSnapshot(store, before);
      expect(calls.length).toBe(callsBefore);
      expect(store.getState().info.notes).toBe('one');
      expect(store.getState().sheetOrder).toEqual([ID.sht1, ID.sht2, ID.sht3]);
      // the redo stack survived
      expect(store.redo()).toBe(true);
      expect(store.getState().info.notes).toBe('two');
    });

    it('passes on errors that are not CoreErrors, and values that are not errors', () => {
      const store = createDocStore(baseDoc());
      const plain = new TypeError('boom');
      expect(() => store.dispatch(failing(plain))).toThrow(plain);
      const odd = { reason: 'not an Error' };
      let caught: unknown;
      try {
        store.dispatch(failing(odd));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBe(odd);
      expect(store.revision).toBe(0);
      expect(store.getState()).toBe(store.getState());
    });

    it('leaves the store fully usable', () => {
      const store = createDocStore(baseDoc());
      expect(() => store.dispatch(failing(new Error('x')))).toThrow();
      expect(store.dispatch(setNotes('fine'))).toBe(true);
      expect(store.undo()).toBe(true);
      expect(store.getState().info.notes).toBe('');
    });
  });

  describe('a command that changes nothing', () => {
    it('returns false, keeps the state object, the history, the redo stack and the revision, and notifies nobody', () => {
      const { store, calls } = watched();
      store.dispatch(setNotes('a'));
      store.dispatch(setNotes('b'));
      store.undo();
      const before = snapshot(store);
      const n = calls.length;
      expect(store.dispatch(nothing())).toBe(false);
      expect(store.dispatch(setNotes('a'))).toBe(false); // already 'a'
      expect(store.dispatch(updateProjectInfo({}))).toBe(false);
      expect(store.dispatch(rotateSheet(ID.sht1, 4))).toBe(false);
      expectSnapshot(store, before);
      expect(calls.length).toBe(n);
      expect(store.canRedo).toBe(true);
      expect(store.redoLabel).toBe('Set notes');
    });

    it('is not a change even when apply assigned equal primitive values', () => {
      const store = createDocStore(baseDoc());
      expect(
        store.dispatch(
          cmd('Same values', (d) => {
            d.info.name = 'Sample Project';
            const sheet = d.sheets[ID.sht2];
            if (sheet !== undefined) sheet.rotation = 90;
          }),
        ),
      ).toBe(false);
      expect(store.revision).toBe(0);
    });
  });

  it('empties the redo stack when it changes something', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(setNotes('a', 'A'));
    store.dispatch(setNotes('b', 'B'));
    store.undo();
    expect(store.canRedo).toBe(true);
    expect(store.dispatch(setNotes('c', 'C'))).toBe(true);
    expect(store.canRedo).toBe(false);
    expect(store.redoLabel).toBeNull();
    expect(store.redo()).toBe(false);
    expect(store.undoLabel).toBe('C');
    store.undo();
    expect(store.getState().info.notes).toBe('a');
    expect(store.undoLabel).toBe('A');
  });

  it('refuses a malformed command or option with INVALID_ARGUMENT and changes nothing', () => {
    const { store, calls } = watched();
    const before = snapshot(store);
    const apply = (d: DocDraft): void => {
      d.info.notes = 'x';
    };
    const bad: unknown[] = [
      null,
      undefined,
      'renameSheet',
      {},
      { type: 'x', label: 'X' },
      { type: 'x', apply },
      { label: 'X', apply },
      { type: 1, label: 'X', apply },
      { type: 'x', label: null, apply },
      { type: 'x', label: 'X', apply: 'not a function' },
    ];
    for (const command of bad) {
      expectCoreError(() => store.dispatch(command as never), 'INVALID_ARGUMENT');
    }
    for (const coalesceKey of [42, null, {}, true]) {
      expectCoreError(() => store.dispatch(setNotes('x'), { coalesceKey } as never), 'INVALID_ARGUMENT');
    }
    expectSnapshot(store, before);
    expect(calls).toEqual([]);
  });

  it('accepts options that are absent, empty or undefined', () => {
    const store = createDocStore(baseDoc());
    expect(store.dispatch(appendNotes('1'))).toBe(true);
    expect(store.dispatch(appendNotes('2'), {})).toBe(true);
    expect(store.dispatch(appendNotes('3'), { coalesceKey: undefined })).toBe(true);
    expect(store.revision).toBe(3);
    // three separate entries
    expect(store.undo() && store.undo() && store.undo()).toBe(true);
    expect(store.undo()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// undo and redo
// ---------------------------------------------------------------------------

describe('undo and redo', () => {
  it('walk back and forth through the history, each step a change with its own revision', () => {
    const { store, calls } = watched();
    const s0 = store.getState();
    store.dispatch(setNotes('a', 'A'));
    const s1 = store.getState();
    store.dispatch(setNotes('b', 'B'));
    const s2 = store.getState();

    expect(store.undo()).toBe(true);
    expectSameData(store.getState(), s1);
    expect(store.revision).toBe(3);
    expect(store.undoLabel).toBe('A');
    expect(store.redoLabel).toBe('B');

    expect(store.undo()).toBe(true);
    expectSameData(store.getState(), s0);
    expect(store.revision).toBe(4);
    expect(store.canUndo).toBe(false);
    expect(store.undoLabel).toBeNull();
    expect(store.redoLabel).toBe('A');

    expect(store.redo()).toBe(true);
    expectSameData(store.getState(), s1);
    expect(store.redo()).toBe(true);
    expectSameData(store.getState(), s2);
    expect(store.revision).toBe(6);
    expect(store.canRedo).toBe(false);
    expect(store.redoLabel).toBeNull();
    expect(store.undoLabel).toBe('B');
    expect(calls).toEqual([1, 2, 3, 4, 5, 6]);
    expectDeepFrozen(store.getState());
  });

  it('return false and do nothing when there is nothing to undo or redo', () => {
    const { store, calls } = watched();
    const before = snapshot(store);
    expect(store.undo()).toBe(false);
    expect(store.redo()).toBe(false);
    expectSnapshot(store, before);
    expect(calls).toEqual([]);
    store.dispatch(setNotes('a'));
    expect(store.redo()).toBe(false);
    expect(store.revision).toBe(1);
  });

  it('hand out frozen documents after undo and redo', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(deleteSheets([ID.sht1]));
    store.undo();
    expectDeepFrozen(store.getState(), 'after undo');
    store.redo();
    expectDeepFrozen(store.getState(), 'after redo');
  });

  it('bring a deleted sheet and its runs back exactly, in their old places', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(deleteSheets([ID.sht1]));
    expect(store.getState().runOrder).toEqual([ID.run3]);
    store.undo();
    expectSameData(store.getState(), baseDoc());
    expect(store.getState().sheetOrder).toEqual([ID.sht1, ID.sht2, ID.sht3]);
    expect(store.getState().runOrder).toEqual([ID.run1, ID.run2, ID.run3]);
  });

  it('have no depth limit', () => {
    const store = createDocStore(emptyDoc());
    const n = 2000;
    for (let i = 0; i < n; i += 1) store.dispatch(appendNotes('x'));
    expect(store.getState().info.notes.length).toBe(n);
    let undone = 0;
    while (store.undo()) undone += 1;
    expect(undone).toBe(n);
    expectSameData(store.getState(), emptyDoc());
    let redone = 0;
    while (store.redo()) redone += 1;
    expect(redone).toBe(n);
    expect(store.getState().info.notes).toBe('x'.repeat(n));
    expect(store.revision).toBe(3 * n);
  });
});

// ---------------------------------------------------------------------------
// Coalescing
// ---------------------------------------------------------------------------

describe('coalescing', () => {
  it('merges dispatches with the same key into one entry that keeps the first label', () => {
    const { store, calls } = watched();
    expect(store.dispatch(appendNotes('a', 'First'), { coalesceKey: 'k' })).toBe(true);
    expect(store.dispatch(appendNotes('b', 'Second'), { coalesceKey: 'k' })).toBe(true);
    expect(store.dispatch(appendNotes('c', 'Third'), { coalesceKey: 'k' })).toBe(true);
    expect(store.getState().info.notes).toBe('abc');
    expect(store.revision).toBe(3); // still + 1 per dispatch
    expect(calls).toEqual([1, 2, 3]);
    expect(store.undoLabel).toBe('First');
    expect(store.undo()).toBe(true); // one step takes back all three
    expect(store.getState().info.notes).toBe('');
    expect(store.canUndo).toBe(false);
    expect(store.redoLabel).toBe('First');
    expect(store.redo()).toBe(true); // and one brings all three back
    expect(store.getState().info.notes).toBe('abc');
    expect(store.canRedo).toBe(false);
  });

  it('documented example: two rotations with one key are one undo step', () => {
    const store = createDocStore(baseDoc());
    const key = `rotate:${ID.sht1}`;
    store.dispatch(rotateSheet(ID.sht1, 1), { coalesceKey: key });
    store.dispatch(rotateSheet(ID.sht1, 1), { coalesceKey: key });
    expect(store.getState().sheets[ID.sht1]?.rotation).toBe(180);
    expect(store.revision).toBe(2);
    expect(store.undoLabel).toBe('Rotate sheet');
    store.undo();
    expect(store.getState().sheets[ID.sht1]?.rotation).toBe(0);
    expect(store.canUndo).toBe(false);
  });

  it('starts a new entry for a different key, for no key, and for an empty key', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(appendNotes('a'), { coalesceKey: 'k' });
    store.dispatch(appendNotes('b'), { coalesceKey: 'j' }); // other key
    store.dispatch(appendNotes('c')); // no key
    store.dispatch(appendNotes('d'), { coalesceKey: 'k' }); // k again, but the chain was broken
    store.dispatch(appendNotes('e'), { coalesceKey: '' }); // empty: never merges
    store.dispatch(appendNotes('f'), { coalesceKey: '' });
    const seen: string[] = [];
    while (store.canUndo) {
      store.undo();
      seen.push(store.getState().info.notes);
    }
    expect(seen).toEqual(['abcde', 'abcd', 'abc', 'ab', 'a', '']);
  });

  it('does not merge into the entry before an undo, nor after a redo', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(appendNotes('x', 'X')); // no key
    store.dispatch(appendNotes('a', 'A'), { coalesceKey: 'k' });
    store.undo(); // ends the chain
    store.redo(); // so does this
    store.dispatch(appendNotes('b', 'B'), { coalesceKey: 'k' });
    expect(store.undoLabel).toBe('B');
    store.undo();
    expect(store.getState().info.notes).toBe('xa');
    expect(store.undoLabel).toBe('A');
    store.undo();
    expect(store.getState().info.notes).toBe('x');
  });

  it('is not broken by a dispatch that changed nothing or threw, nor by markSaved', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(appendNotes('a'), { coalesceKey: 'k' });
    expect(store.dispatch(nothing())).toBe(false);
    store.dispatch(appendNotes('b'), { coalesceKey: 'k' });
    expect(() => store.dispatch(failing(new Error('no')))).toThrow();
    expect(() => store.dispatch(failing(new Error('no')), { coalesceKey: 'j' })).toThrow();
    store.dispatch(appendNotes('c'), { coalesceKey: 'k' });
    store.markSaved(store.revision);
    store.dispatch(appendNotes('d'), { coalesceKey: 'k' });
    expect(store.getState().info.notes).toBe('abcd');
    store.undo();
    expect(store.getState().info.notes).toBe('');
    expect(store.canUndo).toBe(false);
  });

  it('keeps a merged entry even when the net effect of the chain is nil', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(rotateSheet(ID.sht1, 1), { coalesceKey: 'r' });
    store.dispatch(rotateSheet(ID.sht1, -1), { coalesceKey: 'r' });
    expectSameData(store.getState(), baseDoc());
    expect(store.revision).toBe(2);
    expect(store.canUndo).toBe(true);
    expect(store.undo()).toBe(true);
    expectSameData(store.getState(), baseDoc());
    expect(store.canUndo).toBe(false);
    expect(store.redo()).toBe(true);
    expectSameData(store.getState(), baseDoc());
  });

  it('clears the redo stack when merging, like any change', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(appendNotes('a', 'A'));
    store.dispatch(appendNotes('b', 'B'), { coalesceKey: 'k' });
    store.dispatch(appendNotes('c', 'C'));
    store.undo(); // redo stack: C; most recent change is an undo, so k does not merge
    store.dispatch(appendNotes('d', 'D'), { coalesceKey: 'k' });
    expect(store.canRedo).toBe(false);
    expect(store.getState().info.notes).toBe('abd');
    store.undo();
    expect(store.getState().info.notes).toBe('ab');
  });
});

// ---------------------------------------------------------------------------
// Revisions and saving
// ---------------------------------------------------------------------------

describe('revision, markSaved and isDirty', () => {
  it('counts every change and never goes down; isDirty compares revisions, not documents', () => {
    const store = createDocStore(baseDoc());
    expect(store.isDirty).toBe(false);
    store.dispatch(setNotes('a'));
    expect(store.revision).toBe(1);
    expect(store.isDirty).toBe(true);
    store.markSaved(1);
    expect(store.isDirty).toBe(false);
    store.undo();
    expect(store.revision).toBe(2);
    expect(store.isDirty).toBe(true);
    store.redo(); // back to the saved document, but at a new revision
    expect(store.revision).toBe(3);
    expect(store.isDirty).toBe(true);
    store.undo();
    store.undo(); // nothing left: no change
    expect(store.revision).toBe(4);
  });

  it('documented example', () => {
    const store = createDocStore(baseDoc());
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
    expect(store.getState().info.jobNumber).toBe('S-100');
    expect(store.revision).toBe(2);
    expect(store.redoLabel).toBe('Edit project info');
    expect(store.isDirty).toBe(true);
    expect(store.redo()).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.undo()).toBe(false);
    expect(seen).toEqual([1, 2, 3, 4]);
    unsubscribe();
  });

  it('marking an older revision as saved leaves the store dirty; marking the current one makes it clean', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(setNotes('a'));
    store.dispatch(setNotes('b'));
    store.markSaved(1); // the write of revision 1 finished after revision 2 existed
    expect(store.isDirty).toBe(true);
    store.markSaved(2);
    expect(store.isDirty).toBe(false);
    store.markSaved(0);
    expect(store.isDirty).toBe(true);
  });

  it('markSaved is not a change: no notification, no history, no revision', () => {
    const { store, calls } = watched();
    store.dispatch(setNotes('a'));
    const before = { ...snapshot(store), isDirty: false };
    store.markSaved(1);
    expectSnapshot(store, before);
    expect(calls).toEqual([1]);
  });

  it('markSaved refuses anything but an integer from 0 to the current revision: INVALID_ARGUMENT', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(setNotes('a'));
    store.dispatch(setNotes('b'));
    for (const bad of [-1, 3, 2.5, 0.5, NaN, Infinity, -Infinity, '1', null, undefined]) {
      expectCoreError(() => store.markSaved(bad as never), 'INVALID_ARGUMENT');
    }
    expect(store.isDirty).toBe(true);
    store.markSaved(2);
    expect(store.isDirty).toBe(false);
  });

  it('a new store is clean; marking 0 keeps it clean', () => {
    const store = createDocStore(emptyDoc());
    store.markSaved(0);
    expect(store.isDirty).toBe(false);
    expectCoreError(() => store.markSaved(1), 'INVALID_ARGUMENT');
  });
});

// ---------------------------------------------------------------------------
// Listeners
// ---------------------------------------------------------------------------

describe('subscribe', () => {
  it('calls listeners after every change, synchronously, in subscription order, with the store fully updated', () => {
    const store = createDocStore(baseDoc());
    const log: string[] = [];
    store.subscribe(() => log.push(`1:${store.revision}:${store.getState().info.notes}:${String(store.canUndo)}:${String(store.undoLabel)}`));
    store.subscribe(() => log.push(`2:${store.revision}`));
    store.subscribe(() => log.push(`3:${String(store.canRedo)}:${String(store.redoLabel)}`));
    store.dispatch(setNotes('a', 'A'));
    log.push('returned');
    store.undo();
    store.redo();
    expect(log).toEqual([
      '1:1:a:true:A',
      '2:1',
      '3:false:null',
      'returned',
      '1:2::false:null',
      '2:2',
      '3:true:A',
      '1:3:a:true:A',
      '2:3',
      '3:false:null',
    ]);
  });

  it('passes no arguments to a listener', () => {
    const store = createDocStore(baseDoc());
    const seen: number[] = [];
    store.subscribe((...args: unknown[]) => {
      seen.push(args.length);
    });
    store.dispatch(setNotes('a'));
    expect(seen).toEqual([0]);
  });

  it('does not call listeners for a no-op, a failure, markSaved, or an undo or redo with nothing to do', () => {
    const { store, calls } = watched();
    store.dispatch(nothing());
    expect(() => store.dispatch(failing(new Error('x')))).toThrow();
    store.undo();
    store.redo();
    expect(calls).toEqual([]);
    store.dispatch(setNotes('a'));
    store.markSaved(1);
    store.redo();
    expect(calls).toEqual([1]);
  });

  it('calls exactly the listeners subscribed at the moment of the change', () => {
    const store = createDocStore(baseDoc());
    const log: string[] = [];
    let unsubscribeB: () => void = () => undefined;
    const c = (): void => {
      log.push('C');
    };
    store.subscribe(() => {
      log.push('A');
      unsubscribeB(); // B is still called for this change
      store.subscribe(c); // C is not called for this change
    });
    unsubscribeB = store.subscribe(() => {
      log.push('B');
    });
    store.dispatch(appendNotes('1'));
    expect(log).toEqual(['A', 'B']);
    log.length = 0;
    store.dispatch(appendNotes('2'));
    expect(log).toEqual(['A', 'C']); // B gone; C now subscribed (and A adds another C for next time)
  });

  it('calls a function subscribed twice twice, and each unsubscribe removes only its own subscription', () => {
    const store = createDocStore(baseDoc());
    let n = 0;
    const listener = (): void => {
      n += 1;
    };
    const first = store.subscribe(listener);
    store.subscribe(listener);
    store.dispatch(appendNotes('1'));
    expect(n).toBe(2);
    first();
    store.dispatch(appendNotes('2'));
    expect(n).toBe(3);
    first(); // a second call does nothing: the other subscription stays
    store.dispatch(appendNotes('3'));
    expect(n).toBe(4);
  });

  it('stops calling a listener once it is unsubscribed', () => {
    const { store } = watched();
    let n = 0;
    const off = store.subscribe(() => {
      n += 1;
    });
    store.dispatch(appendNotes('1'));
    off();
    store.dispatch(appendNotes('2'));
    store.undo();
    expect(n).toBe(1);
  });

  it('when listeners throw: calls the rest, keeps the change, then rethrows the first error', () => {
    const store = createDocStore(baseDoc());
    const first = new Error('first');
    const second = new Error('second');
    const log: string[] = [];
    store.subscribe(() => {
      log.push('A');
    });
    store.subscribe(() => {
      log.push('B');
      throw first;
    });
    store.subscribe(() => {
      log.push('C');
      throw second;
    });
    store.subscribe(() => {
      log.push('D');
    });
    let caught: unknown;
    try {
      store.dispatch(setNotes('kept', 'Keep'));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(first);
    expect(log).toEqual(['A', 'B', 'C', 'D']);
    expect(store.getState().info.notes).toBe('kept');
    expect(store.revision).toBe(1);
    expect(store.undoLabel).toBe('Keep');
    // the same for undo and redo
    log.length = 0;
    expect(() => store.undo()).toThrow(first);
    expect(store.getState().info.notes).toBe('');
    expect(log).toEqual(['A', 'B', 'C', 'D']);
    expect(() => store.redo()).toThrow(first);
    expect(store.getState().info.notes).toBe('kept');
    expect(store.revision).toBe(3);
  });

  it('refuses a listener that is not a function: INVALID_ARGUMENT', () => {
    const store = createDocStore(baseDoc());
    for (const bad of [null, undefined, 'f', {}, 42]) {
      expectCoreError(() => store.subscribe(bad as never), 'INVALID_ARGUMENT');
    }
  });
});

// ---------------------------------------------------------------------------
// No re-entry (C63)
// ---------------------------------------------------------------------------

describe('no re-entry', () => {
  it('a listener may read the store and call markSaved, but dispatch, undo and redo throw REENTRANT_DISPATCH', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(setNotes('a')); // something to undo
    store.dispatch(setNotes('b'));
    store.undo(); // and something to redo
    const codes: string[] = [];
    let active = true;
    store.subscribe(() => {
      if (!active) return;
      for (const attempt of [() => store.dispatch(setNotes('nested')), () => store.undo(), () => store.redo()]) {
        try {
          attempt();
          codes.push('no error');
        } catch (e) {
          codes.push(e instanceof CoreError ? e.code : 'other');
        }
      }
      store.markSaved(store.revision);
    });
    store.dispatch(setNotes('outer'));
    active = false;
    expect(codes).toEqual(['REENTRANT_DISPATCH', 'REENTRANT_DISPATCH', 'REENTRANT_DISPATCH']);
    expect(store.getState().info.notes).toBe('outer');
    expect(store.revision).toBe(4);
    expect(store.isDirty).toBe(false); // markSaved from the listener worked
    store.undo();
    expect(store.getState().info.notes).toBe('a'); // the nested attempts left no trace
  });

  it('dispatch from inside a command: the inner call throws and changes nothing; the outer one goes on', () => {
    const store = createDocStore(baseDoc());
    let inner = '';
    const outer = cmd('Outer', (d) => {
      try {
        store.dispatch(setNotes('inner'));
        inner = 'no error';
      } catch (e) {
        inner = e instanceof CoreError ? e.code : 'other';
      }
      try {
        store.undo();
      } catch (e) {
        inner += e instanceof CoreError ? `,${e.code}` : ',other';
      }
      d.info.jobNumber = 'outer';
    });
    expect(store.dispatch(outer)).toBe(true);
    expect(inner).toBe('REENTRANT_DISPATCH,REENTRANT_DISPATCH');
    expect(store.getState().info.notes).toBe('');
    expect(store.getState().info.jobNumber).toBe('outer');
    expect(store.revision).toBe(1);
  });

  it('dispatch from inside a command, not caught: the outer dispatch fails and nothing changes', () => {
    const store = createDocStore(baseDoc());
    const before = snapshot(store);
    const outer = cmd('Outer', (d) => {
      d.info.jobNumber = 'outer';
      store.dispatch(setNotes('inner'));
    });
    expectCoreError(() => store.dispatch(outer), 'REENTRANT_DISPATCH');
    expectSnapshot(store, before);
    // and the store is usable afterwards
    expect(store.dispatch(setNotes('after'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Frozen state and structural sharing
// ---------------------------------------------------------------------------

describe('frozen documents and structural sharing', () => {
  it('a handed-out document cannot be modified', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(setNotes('a'));
    const state = store.getState() as MutableDoc;
    expect(() => {
      state.info.notes = 'hacked';
    }).toThrow(TypeError);
    expect(() => {
      state.sheetOrder.push('x');
    }).toThrow(TypeError);
    expect(store.getState().info.notes).toBe('a');
  });

  it('keeps every untouched branch identical (===) across a dispatch', () => {
    const store = createDocStore(baseDoc());
    const s0 = store.getState();
    store.dispatch(renameSheet(ID.sht2, 'Renamed'));
    const s1 = store.getState();
    expect(s1).not.toBe(s0);
    expect(s1.sheets).not.toBe(s0.sheets);
    expect(s1.sheets[ID.sht2]).not.toBe(s0.sheets[ID.sht2]);
    // untouched
    expect(s1.info).toBe(s0.info);
    expect(s1.sources).toBe(s0.sources);
    expect(s1.sheetOrder).toBe(s0.sheetOrder);
    expect(s1.runs).toBe(s0.runs);
    expect(s1.runOrder).toBe(s0.runOrder);
    expect(s1.sheets[ID.sht1]).toBe(s0.sheets[ID.sht1]);
    expect(s1.sheets[ID.sht3]).toBe(s0.sheets[ID.sht3]);
    expect(s1.sheets[ID.sht2]?.raster).toBe(s0.sheets[ID.sht2]?.raster);
    expect(s1.sheets[ID.sht2]?.source).toBe(s0.sheets[ID.sht2]?.source);
    expect(s1.sheets[ID.sht2]?.calibration).toBe(s0.sheets[ID.sht2]?.calibration);
  });

  it('keeps every untouched branch identical across undo and redo', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(setCalibration(ID.sht3, calibration500()));
    const s1 = store.getState();
    store.undo();
    const s2 = store.getState();
    expect(s2.sheets[ID.sht3]?.calibration).toBeNull();
    expect(s2.info).toBe(s1.info);
    expect(s2.runs).toBe(s1.runs);
    expect(s2.sources).toBe(s1.sources);
    expect(s2.sheets[ID.sht1]).toBe(s1.sheets[ID.sht1]);
    expect(s2.sheets[ID.sht2]).toBe(s1.sheets[ID.sht2]);
    expect(s2.sheets[ID.sht3]?.raster).toBe(s1.sheets[ID.sht3]?.raster);
    store.redo();
    const s3 = store.getState();
    expect(s3.runs).toBe(s2.runs);
    expect(s3.sheets[ID.sht1]).toBe(s2.sheets[ID.sht1]);
    expectSameData(s3, s1);
  });

  it('the initial document is frozen in place; a dispatch does not unfreeze or change it', () => {
    const doc = baseDoc();
    const store = createDocStore(doc);
    store.dispatch(deleteSheets([ID.sht1]));
    expectDeepFrozen(doc);
    expectSameData(doc, baseDoc());
  });
});

// ---------------------------------------------------------------------------
// Property: the store against an independent model of its history
// ---------------------------------------------------------------------------

/** One step of a random session. */
type Step =
  | { readonly kind: 'dispatch'; readonly intent: Intent; readonly key: string | null }
  | { readonly kind: 'undo' }
  | { readonly kind: 'redo' }
  | { readonly kind: 'save' };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('dispatch' as const),
      intent: intentArb,
      key: fc.option(fc.constantFrom('k', 'j', ''), { nil: null, freq: 3 }),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'undo' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'redo' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'save' as const }) },
);

/** Deep equality of plain data, with -0 and 0 told apart. */
function sameData(a: unknown, b: unknown): boolean {
  try {
    expectSameData(a, b);
    return true;
  } catch {
    return false;
  }
}

interface Entry {
  readonly before: MutableDoc;
  after: MutableDoc;
  readonly label: string;
}

/**
 * The history the store must have, kept as whole documents: each entry holds
 * the document before and after it. Written from the TSDoc of DocStore.
 */
class HistoryModel {
  doc: MutableDoc;
  undoStack: Entry[] = [];
  redoStack: Entry[] = [];
  revision = 0;
  saved = 0;
  /** The coalesce key of the most recent change, if that change was a dispatch with a non-empty key. */
  lastKey: string | null = null;

  constructor(doc: MutableDoc) {
    this.doc = clone(doc);
  }

  /** Returns whether the document changed. */
  dispatch(op: Op, key: string | null): boolean {
    const after = applyOp(this.doc, op);
    if (sameData(after, this.doc)) return false; // no change, no trace (lastKey is kept too)
    this.redoStack = [];
    const top = this.undoStack[this.undoStack.length - 1];
    if (key !== null && key !== '' && this.lastKey === key && top !== undefined) {
      top.after = after;
    } else {
      this.undoStack.push({ before: this.doc, after, label: LABEL_OF[op.type] });
    }
    this.doc = after;
    this.lastKey = key !== null && key !== '' ? key : null;
    this.revision += 1;
    return true;
  }

  undo(): boolean {
    const entry = this.undoStack.pop();
    if (entry === undefined) return false;
    this.redoStack.push(entry);
    this.doc = entry.before;
    this.lastKey = null;
    this.revision += 1;
    return true;
  }

  redo(): boolean {
    const entry = this.redoStack.pop();
    if (entry === undefined) return false;
    this.undoStack.push(entry);
    this.doc = entry.after;
    this.lastKey = null;
    this.revision += 1;
    return true;
  }
}

function expectStoreMatches(store: DocStore, model: HistoryModel, where: string): void {
  expectSameData(store.getState(), model.doc, `${where}: doc`);
  expect(store.revision, `${where}: revision`).toBe(model.revision);
  expect(store.canUndo, `${where}: canUndo`).toBe(model.undoStack.length > 0);
  expect(store.canRedo, `${where}: canRedo`).toBe(model.redoStack.length > 0);
  expect(store.undoLabel, `${where}: undoLabel`).toBe(model.undoStack[model.undoStack.length - 1]?.label ?? null);
  expect(store.redoLabel, `${where}: redoLabel`).toBe(model.redoStack[model.redoStack.length - 1]?.label ?? null);
  expect(store.isDirty, `${where}: isDirty`).toBe(model.revision !== model.saved);
}

describe('the store over random sessions (property)', () => {
  const RUNS = { seed: 20261218, numRuns: 150 };

  for (const [name, start] of [
    ['an empty project', emptyDoc],
    ['the fixture project', baseDoc],
  ] as const) {
    it(`matches the model step by step, and undo-all / redo-all give the initial and final documents (${name})`, () => {
      fc.assert(
        fc.property(fc.array(stepArb, { maxLength: 60, size: 'max' }), (steps) => {
          const store = createDocStore(start());
          const model = new HistoryModel(start());
          const fresh = makeFresh();
          let notified = 0;
          store.subscribe(() => {
            notified += 1;
          });
          steps.forEach((step, i) => {
            const where = `step ${i} (${step.kind})`;
            const revisionBefore = model.revision;
            switch (step.kind) {
              case 'dispatch': {
                const op = resolve(model.doc, step.intent, fresh);
                if (op === null) return;
                const opts = step.key === null ? undefined : { coalesceKey: step.key };
                const changed = store.dispatch(commandOf(op), opts);
                expect(changed, `${where}: ${op.type} reports a change`).toBe(model.dispatch(op, step.key));
                break;
              }
              case 'undo':
                expect(store.undo(), where).toBe(model.undo());
                break;
              case 'redo':
                expect(store.redo(), where).toBe(model.redo());
                break;
              case 'save':
                store.markSaved(store.revision);
                model.saved = model.revision;
                break;
            }
            expectStoreMatches(store, model, where);
            expect(notified, `${where}: notifications`).toBe(model.revision);
            expect(model.revision - revisionBefore).toBeLessThanOrEqual(1);
          });
          expectDeepFrozen(store.getState());

          // undo everything: the initial document; redo everything: the final one
          const final = clone(model.doc);
          const redoable = model.redoStack.length;
          let undone = 0;
          while (store.undo()) undone += 1;
          expect(undone).toBe(model.undoStack.length);
          expectSameData(store.getState(), start(), 'after undoing everything');
          let redone = 0;
          while (store.redo()) redone += 1;
          expect(redone).toBe(model.undoStack.length + redoable);
          // redoing also re-applies what was undone before the end of the session
          let expectedEnd = final;
          for (let k = model.redoStack.length - 1; k >= 0; k -= 1) {
            const entry = model.redoStack[k];
            if (entry !== undefined) expectedEnd = entry.after;
          }
          expectSameData(store.getState(), expectedEnd, 'after redoing everything');
        }),
        RUNS,
      );
    });
  }

  it('undoing all of a run of valid dispatches gives the initial document; redoing all gives the final one', () => {
    fc.assert(
      fc.property(fc.array(intentArb, { maxLength: 50, size: 'max' }), (intents) => {
        const store = createDocStore(baseDoc());
        const fresh = makeFresh();
        let model = baseDoc();
        let changes = 0;
        for (const intent of intents) {
          const op = resolve(model, intent, fresh);
          if (op === null) continue;
          if (store.dispatch(commandOf(op))) changes += 1;
          model = applyOp(model, op);
        }
        expectSameData(store.getState(), model, 'final');
        for (let i = 0; i < changes; i += 1) expect(store.undo()).toBe(true);
        expect(store.undo()).toBe(false);
        expectSameData(store.getState(), baseDoc(), 'after undo all');
        for (let i = 0; i < changes; i += 1) expect(store.redo()).toBe(true);
        expect(store.redo()).toBe(false);
        expectSameData(store.getState(), model, 'after redo all');
        expect(store.revision).toBe(3 * changes);
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// The guardrail through the store
// ---------------------------------------------------------------------------

describe('the uncalibrated-sheet guardrail, through the store', () => {
  it('a run cannot be drawn on an uncalibrated sheet; undo cannot leave runs on one either', () => {
    const store = createDocStore(baseDoc());
    const draw = commandOf({
      type: 'createRun',
      id: 'RunG00000001',
      sheetId: ID.sht3,
      vertices: [
        { id: 'VtxG00000001', x: 0, y: 0 },
        { id: 'VtxG00000002', x: 10, y: 0 },
      ],
    });
    expectCoreError(() => store.dispatch(draw), 'SHEET_NOT_CALIBRATED');
    expect(store.revision).toBe(0);
    store.dispatch(setCalibration(ID.sht3, calibration500()));
    expect(store.dispatch(draw)).toBe(true);
    // the history is a stack: the run goes before the calibration does
    expect(store.undoLabel).toBe('Draw run');
    store.undo();
    expect(store.undoLabel).toBe('Set scale');
    store.undo();
    const state: ProjectDoc = store.getState();
    expect(state.sheets[ID.sht3]?.calibration).toBeNull();
    expect(state.runOrder.every((id) => state.runs[id]?.sheetId !== ID.sht3)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The store's check of every result (C87)
// ---------------------------------------------------------------------------

describe("the store's check of every result (C87)", () => {
  /** A test-defined command (Command.type is a plain string) that damages the document. */
  const faulty = (type: string, apply: (d: DocDraft) => void): Command => ({ type, label: 'Faulty', apply });

  // Each of these leaves the fixture invalid in exactly one way; the path is where rule F4 / C77 puts it.
  const FAULTS: readonly (readonly [string, Command, string])[] = [
    [
      'a run left with one vertex',
      faulty('example.dropVertex', (d) => {
        d.runs[ID.run2]?.vertices.pop();
      }),
      `doc.runs.${ID.run2}.vertices`,
    ],
    [
      'a vertex id used twice',
      faulty('example.copyVertexId', (d) => {
        const run = d.runs[ID.run1];
        if (run?.vertices[2] !== undefined) run.vertices[2].id = ID.v11;
      }),
      `doc.runs.${ID.run1}.vertices.2.id`,
    ],
    [
      'a vertex id that is the id of a sheet',
      faulty('example.sheetIdOnVertex', (d) => {
        const v = d.runs[ID.run3]?.vertices[0];
        if (v !== undefined) v.id = ID.sht3;
      }),
      `doc.runs.${ID.run3}.vertices.0.id`,
    ],
    [
      'a coordinate that is not a number',
      faulty('example.nan', (d) => {
        const v = d.runs[ID.run1]?.vertices[1];
        if (v !== undefined) v.x = NaN;
      }),
      `doc.runs.${ID.run1}.vertices.1.x`,
    ],
    [
      'a blank project name',
      faulty('example.blankName', (d) => {
        d.info.name = '  ';
      }),
      'doc.info.name',
    ],
    [
      'a property the document does not have',
      faulty('example.extra', (d) => {
        (d as unknown as Record<string, unknown>).selection = [];
      }),
      'doc.selection',
    ],
    [
      'a run counter lowered to a number a run has',
      faulty('example.lowerCounter', (d) => {
        const sheet = d.sheets[ID.sht1];
        if (sheet !== undefined) sheet.nextRunNumber = 4;
      }),
      `doc.runs.${ID.run2}.number`,
    ],
    [
      'two runs of one sheet with the same number',
      faulty('example.sameNumber', (d) => {
        const run = d.runs[ID.run2];
        if (run !== undefined) run.number = 1;
      }),
      `doc.runs.${ID.run2}.number`,
    ],
    [
      'a calibration taken away under its runs',
      faulty('example.uncalibrate', (d) => {
        const sheet = d.sheets[ID.sht2];
        if (sheet !== undefined) sheet.calibration = null;
      }),
      `doc.runs.${ID.run3}.sheetId`,
    ],
    [
      'a calibration zoom of zero',
      faulty('example.zeroZoom', (d) => {
        const cal = d.sheets[ID.sht1]?.calibration;
        if (cal) cal.bZoom = 0;
      }),
      `doc.sheets.${ID.sht1}.calibration.bZoom`,
    ],
    [
      'a sheet listed twice in the sheet order',
      faulty('example.listTwice', (d) => {
        d.sheetOrder.push(ID.sht1);
      }),
      'doc.sheetOrder.3',
    ],
    [
      'a run missing from the run order',
      faulty('example.unlist', (d) => {
        d.runOrder.pop();
      }),
      'doc.runOrder',
    ],
    [
      'a source file name that is not its own',
      faulty('example.fileName', (d) => {
        const src = d.sources[ID.srcA];
        if (src !== undefined) src.file = 'CON';
      }),
      `doc.sources.${ID.srcA}.file`,
    ],
    [
      'an orientation tag marked as applied',
      faulty('example.applied', (d) => {
        const raster = d.sheets[ID.sht3]?.raster as { orientationApplied: boolean } | undefined;
        if (raster !== undefined) raster.orientationApplied = true;
      }),
      `doc.sheets.${ID.sht3}.raster.orientationApplied`,
    ],
  ];

  describe('with validateProjectDoc as the check', () => {
    for (const [what, command, path] of FAULTS) {
      it(`refuses ${what}: INVALID_DOCUMENT at ${path}, and nothing changes`, () => {
        const { store, calls } = watched();
        // some history and a redo stack, so that "unchanged" has something to be about
        const checked = createDocStore(baseDoc(), { validate: validateProjectDoc });
        const seen: number[] = [];
        checked.subscribe(() => {
          seen.push(checked.revision);
        });
        checked.dispatch(appendNotes('a'));
        checked.dispatch(appendNotes('b'));
        checked.undo();
        const before = snapshot(checked);
        const notifiedBefore = seen.length;
        expect(checked.canUndo).toBe(true);
        expect(checked.canRedo).toBe(true);

        const error = expectCoreError(() => checked.dispatch(command), 'INVALID_DOCUMENT');
        // the message is `<command type>: <path>: <problem>`
        expect(error.message.startsWith(`${command.type}: ${path}: `), error.message).toBe(true);
        expect(error.message.length).toBeGreaterThan(`${command.type}: ${path}: `.length);
        expectSnapshot(checked, before); // document (the same object), history, redo stack, revision, dirty flag
        expect(seen.length).toBe(notifiedBefore); // no listener was called
        expect(checked.redo()).toBe(true); // the redo stack really is still there
        expectDeepFrozen(checked.getState());

        // the same command on a store without the check goes through: nothing is checked there
        expect(store.dispatch(command)).toBe(true);
        expect(calls).toEqual([1]);
        expect(validateProjectDoc(store.getState())).toMatchObject({ ok: false, path });
      });
    }

    it('lets every valid change through, and a refusal leaves the store fully usable', () => {
      const store = createDocStore(baseDoc(), { validate: validateProjectDoc });
      expect(store.dispatch(setNotes('one'))).toBe(true);
      expectCoreError(() => store.dispatch(FAULTS[0]![1]), 'INVALID_DOCUMENT');
      expect(store.dispatch(rotateSheet(ID.sht1, 1))).toBe(true);
      expect(store.dispatch(renameSheet(ID.sht2, 'M-102 rev A'))).toBe(true);
      expect(store.revision).toBe(3);
      expect(store.undo()).toBe(true);
      expect(store.undo()).toBe(true);
      expect(store.undo()).toBe(true);
      expectSameData(store.getState(), baseDoc());
      expect(validateProjectDoc(store.getState())).toStrictEqual({ ok: true });
    });

    it('is the documented example: a two-vertex run left with one', () => {
      const store = createDocStore(baseDoc(), { validate: validateProjectDoc });
      const command: Command = {
        type: 'example.dropVertex',
        label: 'Drop a vertex',
        apply: (draft) => {
          draft.runs[ID.run3]?.vertices.pop();
        },
      };
      const error = expectCoreError(() => store.dispatch(command), 'INVALID_DOCUMENT');
      expect(error.message.startsWith(`example.dropVertex: doc.runs.${ID.run3}.vertices: `)).toBe(true);
      expect(store.revision).toBe(0);
      expect(store.canUndo).toBe(false);
    });

    it('does not refuse a document for a negative zero (C9: never a reason to refuse anything)', () => {
      const store = createDocStore(baseDoc(), { validate: validateProjectDoc });
      const command = faulty('example.negativeZero', (d) => {
        const v = d.runs[ID.run1]?.vertices[0];
        if (v !== undefined) v.x = -0;
      });
      // Immer sees a change (0 is not -0 by Object.is) or it does not; either way nothing is refused
      expect(() => store.dispatch(command)).not.toThrow();
    });
  });

  describe('how the check is called', () => {
    it('is called once per changing dispatch, with the new frozen document, before anything is committed', () => {
      const seen: { doc: ProjectDoc; stateDuring: ProjectDoc; revisionDuring: number; canUndoDuring: boolean; notifiedDuring: number }[] = [];
      let notified = 0;
      const store: DocStore = createDocStore(baseDoc(), {
        validate: (doc) => {
          seen.push({
            doc,
            stateDuring: store.getState(),
            revisionDuring: store.revision,
            canUndoDuring: store.canUndo,
            notifiedDuring: notified,
          });
          return { ok: true };
        },
      });
      store.subscribe(() => {
        notified += 1;
      });
      const before = store.getState();
      expect(seen).toHaveLength(0); // not called for the initial document
      expect(store.dispatch(setNotes('checked'))).toBe(true);
      expect(seen).toHaveLength(1);
      const call = seen[0]!;
      expect(call.doc).toBe(store.getState()); // the very document that then became the state
      expect(call.doc.info.notes).toBe('checked');
      expectDeepFrozen(call.doc);
      expect(call.stateDuring).toBe(before); // nothing was committed yet
      expect(call.revisionDuring).toBe(0);
      expect(call.canUndoDuring).toBe(false);
      expect(call.notifiedDuring).toBe(0);
      expect(notified).toBe(1);
    });

    it('is not called for a dispatch that changes nothing or throws, nor for undo, redo or markSaved', () => {
      let calls = 0;
      const store = createDocStore(baseDoc(), {
        validate: () => {
          calls += 1;
          return { ok: true };
        },
      });
      expect(store.dispatch(nothing())).toBe(false);
      expect(store.dispatch(setNotes(''))).toBe(false); // the notes are '' already
      expect(() => store.dispatch(failing(new Error('boom')))).toThrow('boom');
      expectCoreError(() => store.dispatch(renameSheet('Nope00000001', 'x')), 'UNKNOWN_SHEET');
      expect(calls).toBe(0);
      store.dispatch(setNotes('a'));
      store.dispatch(setNotes('b'));
      expect(calls).toBe(2);
      store.undo();
      store.undo();
      store.redo();
      store.markSaved(store.revision);
      expect(calls).toBe(2);
    });

    it('undo and redo are not checked: they go through even when the check would now say no', () => {
      let allow = true;
      const store = createDocStore(baseDoc(), { validate: () => (allow ? { ok: true } : { ok: false, path: 'doc', problem: 'closed' }) });
      store.dispatch(setNotes('a'));
      store.dispatch(setNotes('b'));
      allow = false;
      expect(store.undo()).toBe(true);
      expect(store.undo()).toBe(true);
      expect(store.redo()).toBe(true);
      expect(store.getState().info.notes).toBe('a');
      expectCoreError(() => store.dispatch(setNotes('c')), 'INVALID_DOCUMENT');
      expect(store.getState().info.notes).toBe('a');
      expect(store.canRedo).toBe(true); // a refused dispatch does not empty the redo stack
    });

    it('does not validate the initial document, with or without the option (C67)', () => {
      const broken = baseDoc();
      broken.runs[ID.run2]!.vertices.pop(); // invalid from the start
      expect(validateProjectDoc(broken).ok).toBe(false);
      let calls = 0;
      const store = createDocStore(broken, {
        validate: (doc) => {
          calls += 1;
          return validateProjectDoc(doc);
        },
      });
      expect(calls).toBe(0);
      expect(store.getState()).toBe(broken);
      // ... but the first change is checked, and the document it would produce is still invalid
      expectCoreError(() => store.dispatch(setNotes('x')), 'INVALID_DOCUMENT');
      expect(calls).toBe(1);
      expect(() => createDocStore(clone(broken), { validate: validateProjectDoc })).not.toThrow();
      expect(() => createDocStore(clone(broken))).not.toThrow();
    });

    it('uses the answer: only an object with ok exactly true lets the dispatch through', () => {
      const answers: readonly unknown[] = [
        { ok: false, path: 'doc.info.notes', problem: 'no' },
        { ok: false },
        {},
        { ok: 1 },
        { ok: 'true' },
        { ok: null },
        null,
        undefined,
        true,
        false,
        0,
        'ok',
        [],
      ];
      for (const answer of answers) {
        const store = createDocStore(baseDoc(), { validate: () => answer as DocValidationResult });
        const before = snapshot(store);
        expectCoreError(() => store.dispatch(setNotes('x')), 'INVALID_DOCUMENT');
        expectSnapshot(store, before);
      }
      // and the two shapes that do: exactly { ok: true }, and ok true with other properties beside it
      for (const answer of [{ ok: true }, { ok: true, path: 'ignored' }]) {
        const store = createDocStore(baseDoc(), { validate: () => answer as DocValidationResult });
        expect(store.dispatch(setNotes('x'))).toBe(true);
      }
    });

    it('puts the command type, the path and the problem into the message', () => {
      const store = createDocStore(baseDoc(), {
        validate: () => ({ ok: false, path: 'doc.info.notes', problem: 'must not mention the weather' }),
      });
      const error = expectCoreError(() => store.dispatch({ type: 'weather.report', label: 'Report', apply: setNotes('rain').apply }), 'INVALID_DOCUMENT');
      expect(error.message).toBe('weather.report: doc.info.notes: must not mention the weather');
      // a built-in command is named by its type, not by its label
      const builtIn = expectCoreError(() => store.dispatch(updateProjectInfo({ notes: 'rain' })), 'INVALID_DOCUMENT');
      expect(builtIn.message).toBe('updateProjectInfo: doc.info.notes: must not mention the weather');
    });

    it('when the check itself throws, passes the very error on and changes nothing', () => {
      const boom = new Error('validator fell over');
      for (const thrown of [boom, new CoreError('INVALID_ARGUMENT', 'from the check'), 'a string', undefined]) {
        const { store, calls } = (() => {
          const made = createDocStore(baseDoc(), {
            validate: () => {
              throw thrown;
            },
          });
          const revisions: number[] = [];
          made.subscribe(() => {
            revisions.push(made.revision);
          });
          return { store: made, calls: revisions };
        })();
        const before = snapshot(store);
        let caught: unknown = 'nothing was thrown';
        try {
          store.dispatch(setNotes('x'));
        } catch (e) {
          caught = e;
        }
        expect(caught).toBe(thrown);
        expectSnapshot(store, before);
        expect(calls).toEqual([]);
      }
    });

    it('may not dispatch, undo or redo from inside the check: REENTRANT_DISPATCH', () => {
      const inner: unknown[] = [];
      const store: DocStore = createDocStore(baseDoc(), {
        validate: () => {
          for (const attempt of [() => store.dispatch(setNotes('inner')), () => store.undo(), () => store.redo()]) {
            try {
              attempt();
              inner.push('no error');
            } catch (e) {
              inner.push(e instanceof CoreError ? e.code : e);
            }
          }
          return { ok: true };
        },
      });
      store.dispatch(setNotes('first'));
      inner.length = 0;
      expect(store.dispatch(setNotes('outer'))).toBe(true);
      expect(inner).toEqual(['REENTRANT_DISPATCH', 'REENTRANT_DISPATCH', 'REENTRANT_DISPATCH']);
      expect(store.getState().info.notes).toBe('outer');
      expect(store.revision).toBe(2);
    });

    it('a re-entry the check does not catch refuses the dispatch with REENTRANT_DISPATCH, and nothing changes (C105)', () => {
      let reenter = false;
      const store: DocStore = createDocStore(baseDoc(), {
        validate: () => {
          if (reenter) store.undo(); // throws, and the check lets the error out
          return { ok: true };
        },
      });
      expect(store.dispatch(setNotes('first'))).toBe(true);
      const before = snapshot(store);
      reenter = true;
      expectCoreError(() => store.dispatch(setNotes('second')), 'REENTRANT_DISPATCH');
      expectSnapshot(store, before);
      reenter = false;
      expect(store.dispatch(setNotes('third'))).toBe(true); // the store is not left busy
      expect(store.getState().info.notes).toBe('third');
    });

    it('may read the store from inside the check, and sees the state from before the dispatch (C105)', () => {
      const seen: unknown[] = [];
      const store: DocStore = createDocStore(baseDoc(), {
        validate: (doc) => {
          seen.push([store.getState().info.notes, doc.info.notes, store.revision, store.canUndo]);
          return { ok: true };
        },
      });
      const startNotes = baseDoc().info.notes;
      expect(startNotes).not.toBe('one');
      store.dispatch(setNotes('one'));
      store.dispatch(setNotes('two'));
      expect(seen).toEqual([
        [startNotes, 'one', 0, false],
        ['one', 'two', 1, true],
      ]);
      expect(store.revision).toBe(2);
    });
  });

  describe('coalesced dispatches are checked too', () => {
    it('refuses a merged dispatch that fails, keeps the chain as it was, and lets the next one merge', () => {
      let limit = 3;
      const store = createDocStore(baseDoc(), {
        validate: (doc) => (doc.info.notes.length <= limit ? { ok: true } : { ok: false, path: 'doc.info.notes', problem: 'too long' }),
      });
      const key = { coalesceKey: 'typing' };
      expect(store.dispatch(appendNotes('a', 'First'), key)).toBe(true);
      expect(store.dispatch(appendNotes('b', 'Second'), key)).toBe(true);
      expect(store.dispatch(appendNotes('c', 'Third'), key)).toBe(true);
      const before = snapshot(store);
      expectCoreError(() => store.dispatch(appendNotes('d', 'Fourth'), key), 'INVALID_DOCUMENT');
      expectSnapshot(store, before);
      expect(store.getState().info.notes).toBe('abc');
      // the refused dispatch did not end the chain (as one that threw, C64): this one still merges
      limit = 10;
      expect(store.dispatch(appendNotes('e', 'Fifth'), key)).toBe(true);
      expect(store.undoLabel).toBe('First');
      expect(store.revision).toBe(4);
      expect(store.undo()).toBe(true);
      expect(store.getState().info.notes).toBe('');
      expect(store.canUndo).toBe(false);
      expect(store.redo()).toBe(true);
      expect(store.getState().info.notes).toBe('abce');
    });

    it('checks every dispatch of a chain, each with the document it produced', () => {
      const seen: string[] = [];
      const store = createDocStore(baseDoc(), {
        validate: (doc) => {
          seen.push(doc.info.notes);
          return { ok: true };
        },
      });
      for (const ch of ['x', 'y', 'z']) store.dispatch(appendNotes(ch), { coalesceKey: 'k' });
      expect(seen).toEqual(['x', 'xy', 'xyz']);
    });
  });

  describe('the option itself', () => {
    it('without the option, with empty options, or with validate undefined, nothing is checked (C14)', () => {
      for (const options of [undefined, {}, { validate: undefined }]) {
        const store = createDocStore(baseDoc(), options);
        expect(store.dispatch(FAULTS[0]![1])).toBe(true);
        expect(validateProjectDoc(store.getState()).ok).toBe(false);
      }
    });

    it('refuses options that are not an object, or a validate that is not a function: INVALID_ARGUMENT', () => {
      // null is not "absent": only undefined is (C14, C101)
      for (const bad of [null, 'validate', 3, true, () => ({ ok: true })]) {
        expectCoreError(() => createDocStore(baseDoc(), bad as never), 'INVALID_ARGUMENT');
      }
      for (const bad of [null, 'validateProjectDoc', 1, true, {}, [validateProjectDoc]]) {
        expectCoreError(() => createDocStore(baseDoc(), { validate: bad } as never), 'INVALID_ARGUMENT');
      }
    });

    it('an array is not an options object: INVALID_ARGUMENT, also for dispatch and parseProjectFile (C105)', () => {
      expectCoreError(() => createDocStore(baseDoc(), [] as never), 'INVALID_ARGUMENT');
      expectCoreError(() => createDocStore(baseDoc(), [validateProjectDoc] as never), 'INVALID_ARGUMENT');
      expectCoreError(() => createDocStore(baseDoc(), [{ validate: validateProjectDoc }] as never), 'INVALID_ARGUMENT');
      const store = createDocStore(baseDoc());
      const before = snapshot(store);
      expectCoreError(() => store.dispatch(setNotes('a'), [] as never), 'INVALID_ARGUMENT');
      expectCoreError(() => store.dispatch(setNotes('a'), ['key'] as never), 'INVALID_ARGUMENT');
      expectSnapshot(store, before);
      expectCoreError(() => parseProjectFile('{}', [] as never), 'INVALID_ARGUMENT');
    });

    it('reads only the properties it documents: an unknown option is ignored, and the known one still counts (C105)', () => {
      /** A test-defined command whose result is not a valid document: the run order loses its first entry. */
      const breakRunOrder = (): Command =>
        cmd('Break the run order', (d) => {
          d.runOrder.shift();
        });
      expect(baseDoc().runOrder.length).toBeGreaterThan(0);
      // without validate, nothing is checked, whatever else the object holds
      const unchecked = createDocStore(baseDoc(), { check: validateProjectDoc, strict: true } as never);
      expect(unchecked.dispatch(breakRunOrder())).toBe(true);
      expect(validateProjectDoc(unchecked.getState()).ok).toBe(false);
      // with validate, the check runs, whatever else the object holds
      const checked = createDocStore(baseDoc(), { validate: validateProjectDoc, check: 'yes', 0: 1 } as never);
      expectCoreError(() => checked.dispatch(breakRunOrder()), 'INVALID_DOCUMENT');
      expect(checked.revision).toBe(0);
      // the same for dispatch: an unknown option does not turn into a coalesce key
      const store = createDocStore(baseDoc());
      expect(store.dispatch(setNotes('a'), { key: 'k', coalesce: 'k' } as never)).toBe(true);
      expect(store.dispatch(setNotes('b'), { key: 'k', coalesce: 'k' } as never)).toBe(true);
      expect(store.undo()).toBe(true);
      expect(store.getState().info.notes).toBe('a'); // two steps, not one merged step
    });
  });

  describe('random sessions on a checked store (property)', () => {
    const RUNS = { seed: 20261218, numRuns: 120 };

    it('valid commands are never refused by the check, and the store still matches the model', () => {
      fc.assert(
        fc.property(fc.array(stepArb, { maxLength: 50, size: 'max' }), (steps) => {
          const store = createDocStore(baseDoc(), { validate: validateProjectDoc });
          const model = new HistoryModel(baseDoc());
          const fresh = makeFresh();
          steps.forEach((step, i) => {
            const where = `step ${i} (${step.kind})`;
            switch (step.kind) {
              case 'dispatch': {
                const op = resolve(model.doc, step.intent, fresh);
                if (op === null) return;
                const opts = step.key === null ? undefined : { coalesceKey: step.key };
                expect(store.dispatch(commandOf(op), opts), `${where}: ${op.type}`).toBe(model.dispatch(op, step.key));
                break;
              }
              case 'undo':
                expect(store.undo(), where).toBe(model.undo());
                break;
              case 'redo':
                expect(store.redo(), where).toBe(model.redo());
                break;
              case 'save':
                store.markSaved(store.revision);
                model.saved = model.revision;
                break;
            }
            expectStoreMatches(store, model, where);
            // the model's own document is valid by the same rules: the reference model and the rules agree
            expect(validateProjectDoc(model.doc), where).toStrictEqual({ ok: true });
          });
        }),
        RUNS,
      );
    });

    // One way to damage each kind of command. The damaged command may still be acceptable (a list that was
    // empty anyway); what it may never do is leave an invalid document behind or be refused by the check.
    function damaged(op: Op, how: number, doc: ProjectDoc): Command {
      const pick = <T,>(list: readonly T[]): T => list[how % list.length] as T;
      const NOPE = 'Nope00000001';
      switch (op.type) {
        case 'importSheets': {
          const sources = clone(op.sources);
          const sheets = clone(op.sheets);
          const src = sources[0];
          const sh = sheets[0];
          const edits: (() => void)[] = [
            () => src && (src.sha256 = src.sha256.toUpperCase().replace(/[0-9]/g, 'A')),
            () => src && (src.sha256 = src.sha256.slice(1)),
            () => src && (src.file = 'CON'),
            () => src && (src.file = `${src.id}.PDF`),
            () => src && (src.pageCount = 0),
            () => src && (src.byteLength = -1),
            () => src && (src.importedAt = 'yesterday'),
            () => src && sources.push(clone(src)),
            () => sh && (sh.raster.widthPx = 0),
            () => sh && (sh.raster.pdfPage = sh.raster.pdfPage === null ? { view: [0, 0, 1, 1], rotate: 0, userUnit: 1 } : null),
            () => sh && ((sh.raster as { orientationApplied: boolean }).orientationApplied = true),
            () => sh && (sh.raster.orientationTag = sh.raster.pdfPage === null ? 70000 : 1),
            () => sh && sh.raster.pdfPage && (sh.raster.pdfPage.userUnit = 0),
            () => sh && sh.raster.pdfPage && (sh.raster.pdfPage.view[2] = NaN),
            () => sh && (sh.source.pageIndex = 1e6),
            () => sh && (sh.source.sourceId = NOPE),
            () => sh && (sh.name = ' \t'),
            () => sh && (sh.id = doc.id),
            () => sh && sheets.push(clone(sh)),
          ];
          pick(edits)();
          return importSheets({ sources, sheets });
        }
        case 'renameSheet':
          return pick([renameSheet(NOPE, op.name), renameSheet(op.sheetId, '  '), renameSheet(op.sheetId, 7 as never)]);
        case 'reorderSheets':
          return pick([reorderSheets(op.order.slice(1)), reorderSheets([...op.order, NOPE]), reorderSheets([...op.order, ...op.order])]);
        case 'deleteSheets':
          return pick([deleteSheets([...op.sheetIds, NOPE]), deleteSheets('all' as never)]);
        case 'rotateSheet':
          return pick([rotateSheet(op.sheetId, 0.5), rotateSheet(NOPE, 1), rotateSheet(op.sheetId, NaN)]);
        case 'setCalibration': {
          const c = clone(op.calibration);
          const edits: (() => void)[] = [
            () => (c.aZoom = 0),
            () => (c.bZoom = -2),
            () => (c.aZoom = NaN),
            () => (c.bZoom = Infinity),
            () => (c.a.x = NaN),
            () => (c.b = { x: c.a.x + 0.5, y: c.a.y }),
            () => (c.b = { x: 1e7, y: 1e7 }),
            () => (c.distanceFt = 0),
            () => (c.distanceFt = -3),
            () => (c.calibratedAt = '2026-12-17'),
            () => ((c as { enteredText: unknown }).enteredText = 12),
          ];
          pick(edits)();
          return pick([setCalibration(op.sheetId, c), setCalibration(op.sheetId, c), setCalibration(NOPE, op.calibration)]);
        }
        case 'createRun': {
          const vertices = clone(op.vertices);
          const first = vertices[0];
          const uncalibrated = doc.sheetOrder.find((id) => doc.sheets[id]?.calibration === null) ?? NOPE;
          const edits: (() => Command)[] = [
            () => createRun({ id: op.id, sheetId: op.sheetId, vertices: vertices.slice(0, 1) }),
            () => createRun({ id: op.id, sheetId: uncalibrated, vertices }),
            () => createRun({ id: doc.id, sheetId: op.sheetId, vertices }),
            () => createRun({ id: op.id, sheetId: op.sheetId, vertices: first ? [first, { ...first }] : [] }),
            () => createRun({ id: op.id, sheetId: op.sheetId, vertices: first ? [first, { ...first, id: op.id, x: first.x + 5 }] : [] }),
            () => {
              if (first) first.y = Infinity;
              return createRun({ id: op.id, sheetId: op.sheetId, vertices });
            },
            () => createRun({ id: 'short', sheetId: op.sheetId, vertices }),
            () => createRun({ id: op.id, sheetId: op.sheetId, vertices, number: 1 } as never),
          ];
          return pick(edits)();
        }
        case 'appendVertex': {
          const last = doc.runs[op.runId]?.vertices.at(-1);
          return pick([
            appendVertex(NOPE, op.vertex),
            appendVertex(op.runId, { ...op.vertex, x: NaN }),
            appendVertex(op.runId, { id: op.vertex.id, x: last?.x ?? 0, y: last?.y ?? 0 }),
            appendVertex(op.runId, { ...op.vertex, id: op.runId }),
            appendVertex(op.runId, { ...op.vertex, id: 'bad id' }),
          ]);
        }
        case 'removeLastVertex':
          return removeLastVertex(NOPE);
        case 'deleteRuns':
          return pick([deleteRuns([...op.runIds, NOPE]), deleteRuns(null as never)]);
        case 'updateProjectInfo':
          return pick([
            updateProjectInfo({ name: ' ' }),
            updateProjectInfo({ createdAt: '2027-01-01T00:00:00.000Z' } as never),
            updateProjectInfo({ notes: 5 } as never),
          ]);
      }
    }

    it('the eleven commands, with good and bad arguments: the document is valid after every dispatch, undo and redo', () => {
      const actionArb = fc.oneof(
        { weight: 6, arbitrary: fc.record({ kind: fc.constant('good' as const), intent: intentArb }) },
        { weight: 4, arbitrary: fc.record({ kind: fc.constant('bad' as const), intent: intentArb, how: fc.nat(1000) }) },
        { weight: 2, arbitrary: fc.constant({ kind: 'undo' as const }) },
        { weight: 1, arbitrary: fc.constant({ kind: 'redo' as const }) },
      );
      const typesSeen = new Set<string>();
      let refusedByCommand = 0;
      fc.assert(
        fc.property(fc.array(actionArb, { maxLength: 50, size: 'max' }), (actions) => {
          const store = createDocStore(baseDoc(), { validate: validateProjectDoc });
          const fresh = makeFresh();
          for (const action of actions) {
            if (action.kind === 'undo') store.undo();
            else if (action.kind === 'redo') store.redo();
            else {
              const op = resolve(clone(store.getState()), action.intent, fresh);
              if (op === null) continue;
              typesSeen.add(op.type);
              const command = action.kind === 'good' ? commandOf(op) : damaged(op, action.how, store.getState());
              const before = store.getState();
              const revision = store.revision;
              try {
                store.dispatch(command);
              } catch (e) {
                // a command refuses with its own code; the check never has to step in for a built-in command
                if (!(e instanceof CoreError)) throw e;
                expect(e.code, `${op.type}: ${e.message}`).not.toBe('INVALID_DOCUMENT');
                expect(action.kind, `a valid ${op.type} was refused: ${e.message}`).toBe('bad');
                expect(store.getState()).toBe(before);
                expect(store.revision).toBe(revision);
                refusedByCommand += 1;
              }
            }
            const doc = store.getState();
            expect(validateProjectDoc(doc)).toStrictEqual({ ok: true });
            expect(() => serializeProjectFile(fileOf(clone(doc)) as never)).not.toThrow();
          }
          while (store.undo()) {
            /* back to the start */
          }
          expectSameData(store.getState(), baseDoc(), 'after undoing everything');
        }),
        RUNS,
      );
      // the session generator really did reach every command, and the damage really was refused often
      expect([...typesSeen].sort()).toEqual(Object.keys(LABEL_OF).sort());
      expect(refusedByCommand).toBeGreaterThan(100);
    });
  });
});

// ---------------------------------------------------------------------------
// Core review (C115, C116, and the long chains of C64)
// ---------------------------------------------------------------------------

describe('a change that could not be undone exactly is refused (C115)', () => {
  /** A command of a later phase, as a caller might write it: `type` is a plain string. */
  const later = (apply: (d: DocDraft) => void): Command => ({ type: 'later.copyScale', label: 'Copy scale', apply });

  // Each of these changes an object of the draft and, in the same command, puts that same object
  // into a newly built object or array somewhere else. The result is a valid document.
  const SHARING: readonly (readonly [string, Command])[] = [
    [
      'a changed calibration put into a new sheet object',
      later((d) => {
        const from = d.sheets[ID.sht1];
        const to = d.sheets[ID.sht3];
        if (from?.calibration == null || to === undefined) throw new Error('fixture bug');
        from.calibration.distanceFt = 50;
        from.calibration.enteredText = "50'";
        d.sheets[ID.sht3] = { ...to, calibration: from.calibration };
      }),
    ],
    [
      'a changed calibration point put into a new calibration object',
      later((d) => {
        const from = d.sheets[ID.sht1];
        const to = d.sheets[ID.sht3];
        if (from?.calibration == null || to === undefined) throw new Error('fixture bug');
        from.calibration.b.x = 250;
        to.calibration = { ...calibration500(), b: from.calibration.b };
      }),
    ],
    [
      'a changed vertex of one run put into a new vertex list of another run',
      later((d) => {
        const from = d.runs[ID.run1];
        const to = d.runs[ID.run2];
        const vertex = from?.vertices[1];
        if (to === undefined || vertex === undefined) throw new Error('fixture bug');
        vertex.x = -500; // (300, 400) -> (-500, 400): every length of run 1 changes
        to.vertices = [...to.vertices, vertex];
      }),
    ],
  ];

  for (const options of [undefined, { validate: validateProjectDoc }] as const) {
    describe(options === undefined ? 'on a store without the check' : 'on a store with validateProjectDoc', () => {
      it.each(SHARING)('%s: INVALID_DOCUMENT, and nothing changes', (_name, command) => {
        const store = createDocStore(baseDoc(), options);
        store.dispatch(appendNotes('x')); // one entry of history, so "unchanged" can be told from "empty"
        store.dispatch(appendNotes('y'));
        store.undo(); // and one entry to redo
        const before = store.getState();
        const calls: number[] = [];
        store.subscribe(() => calls.push(store.revision));

        const error = expectCoreError(() => store.dispatch(command), 'INVALID_DOCUMENT');
        expect(error.message.startsWith('later.copyScale: ')).toBe(true);
        expect(store.getState()).toBe(before);
        expect(store.revision).toBe(3);
        expect(store.canUndo).toBe(true);
        expect(store.undoLabel).toBe('Append notes');
        expect(store.canRedo).toBe(true);
        expect(calls).toEqual([]);

        // the lengths of the fixture are still the ground truth: 500 px = 100 ft on sheet 1
        expectSameData(store.getState(), { ...baseDoc(), info: { ...baseDoc().info, notes: 'x' } });
        // and the store still works
        expect(store.undo()).toBe(true);
        expectSameData(store.getState(), baseDoc());
      });
    });
  }

  it('the same changes made with fresh copies are accepted, and undo and redo are exact', () => {
    const store = createDocStore(baseDoc(), { validate: validateProjectDoc });
    const copyScale = later((d) => {
      const from = d.sheets[ID.sht1];
      const to = d.sheets[ID.sht3];
      if (from?.calibration == null || to === undefined) throw new Error('fixture bug');
      const c = from.calibration;
      c.distanceFt = 50;
      c.enteredText = "50'";
      to.calibration = {
        a: { x: c.a.x, y: c.a.y },
        b: { x: c.b.x, y: c.b.y },
        aZoom: c.aZoom,
        bZoom: c.bZoom,
        distanceFt: c.distanceFt,
        enteredText: c.enteredText,
        calibratedAt: c.calibratedAt,
      };
    });
    expect(store.dispatch(copyScale)).toBe(true);
    const after = clone(store.getState());
    expect(after.sheets[ID.sht1]?.calibration?.distanceFt).toBe(50);
    expect(after.sheets[ID.sht3]?.calibration?.distanceFt).toBe(50);
    expect(store.undo()).toBe(true);
    expectSameData(store.getState(), baseDoc());
    expect(store.redo()).toBe(true);
    expectSameData(store.getState(), after);
  });

  it('a command that rebuilds a list from its own changed entries is accepted: that change does come back exactly', () => {
    // Not every re-use of a draft object loses a patch. The store refuses what would not undo exactly, no more.
    const store = createDocStore(baseDoc(), { validate: validateProjectDoc });
    const rebuild = later((d) => {
      const run = d.runs[ID.run1];
      const first = run?.vertices[0];
      const second = run?.vertices[1];
      const third = run?.vertices[2];
      if (run === undefined || first === undefined || second === undefined || third === undefined) {
        throw new Error('fixture bug');
      }
      second.x = 600; // (300, 400) -> (600, 400)
      run.vertices = [first, second, third];
    });
    expect(store.dispatch(rebuild)).toBe(true);
    const after = clone(store.getState());
    expect(after.runs[ID.run1]?.vertices[1]?.x).toBe(600);
    expect(store.undo()).toBe(true);
    expectSameData(store.getState(), baseDoc());
    expect(store.redo()).toBe(true);
    expectSameData(store.getState(), after);
  });

  it('a refused dispatch does not end a coalescing chain', () => {
    const store = createDocStore(baseDoc());
    store.dispatch(appendNotes('a'), { coalesceKey: 'k' });
    expectCoreError(() => store.dispatch(SHARING[0]![1], { coalesceKey: 'k' }), 'INVALID_DOCUMENT');
    store.dispatch(appendNotes('b'), { coalesceKey: 'k' });
    expect(store.getState().info.notes).toBe('ab');
    expect(store.undo()).toBe(true);
    expect(store.canUndo).toBe(false);
    expectSameData(store.getState(), baseDoc());
  });

  it('after any accepted dispatch of a sharing-prone command, one undo gives the document from before (property)', () => {
    // Random commands that move, copy and change vertices between two runs in every way a careless
    // command could: the draft itself, a spread copy, a new array. Whatever the store accepts must undo exactly.
    type Step = readonly [target: 0 | 1, from: 0 | 1, index: number, x: number, how: 'draft' | 'spread' | 'copy', wrap: boolean];
    const stepArb: fc.Arbitrary<Step> = fc.tuple(
      fc.constantFrom(0, 1) as fc.Arbitrary<0 | 1>,
      fc.constantFrom(0, 1) as fc.Arbitrary<0 | 1>,
      fc.nat(3),
      fc.integer({ min: -500, max: 500 }),
      fc.constantFrom('draft', 'spread', 'copy') as fc.Arbitrary<'draft' | 'spread' | 'copy'>,
      fc.boolean(),
    );
    let accepted = 0;
    let refused = 0;
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 6 }), (steps) => {
        const store = createDocStore(baseDoc());
        for (const [target, from, index, x, how, wrap] of steps) {
          const runIds = [ID.run1, ID.run2] as const;
          const command = later((d) => {
            const source = d.runs[runIds[from]];
            const destination = d.runs[runIds[target]];
            if (source === undefined || destination === undefined) throw new Error('fixture bug');
            const vertex = source.vertices[index % source.vertices.length];
            if (vertex === undefined) throw new Error('fixture bug');
            vertex.x = x;
            const placed = how === 'draft' ? vertex : how === 'spread' ? { ...vertex } : { id: vertex.id, x: vertex.x, y: vertex.y };
            if (wrap) destination.vertices = [...destination.vertices, placed];
            else destination.vertices.push(placed);
          });
          const before = store.getState();
          const snapshot = clone(before);
          let ok: boolean;
          try {
            ok = store.dispatch(command);
          } catch (e) {
            if (!(e instanceof CoreError) || e.code !== 'INVALID_DOCUMENT') throw e;
            refused += 1;
            expect(store.getState()).toBe(before);
            continue;
          }
          if (!ok) continue;
          accepted += 1;
          const after = clone(store.getState());
          expect(store.undo()).toBe(true);
          expectSameData(store.getState(), snapshot, 'after undo');
          expect(store.redo()).toBe(true);
          expectSameData(store.getState(), after, 'after redo');
        }
      }),
      { seed: 20261218, numRuns: 400 },
    );
    expect(accepted).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(10);
  });
});

describe('deeply frozen, whatever a command stores (C116)', () => {
  const store3 = (): DocStore => createDocStore(baseDoc(), { validate: validateProjectDoc });

  /** Tries to write through a handed-out document; returns whether the write was refused. */
  function refusesWrite(write: () => void): boolean {
    try {
      write();
    } catch (e) {
      return e instanceof TypeError;
    }
    return false;
  }

  it('an object that is frozen only at its top is frozen all the way down once it is in the document', () => {
    const store = store3();
    const shallow = Object.freeze(calibration500()); // a and b are still writable
    expect(Object.isFrozen(shallow.a)).toBe(false);
    store.dispatch(
      cmd('Set scale', (d) => {
        const sheet = d.sheets[ID.sht3];
        if (sheet !== undefined) sheet.calibration = shallow;
      }),
    );
    expectDeepFrozen(store.getState());
    const stored = store.getState().sheets[ID.sht3]?.calibration;
    const revision = store.revision;
    expect(refusesWrite(() => {
      (stored as unknown as { b: { x: number } }).b.x = 5;
    })).toBe(true);
    expect(store.getState().sheets[ID.sht3]?.calibration?.b.x).toBe(400);
    expect(store.revision).toBe(revision);
  });

  it('a frozen list of unfrozen entries, and a frozen object two levels up, likewise', () => {
    const store = store3();
    const vertices = Object.freeze([
      { id: mkIdLocal(1), x: 0, y: 0 },
      { id: mkIdLocal(2), x: 80, y: 0 },
    ]);
    store.dispatch(
      cmd('Replace vertices', (d) => {
        const run = d.runs[ID.run2];
        if (run !== undefined) run.vertices = vertices as unknown as typeof run.vertices;
      }),
    );
    expectDeepFrozen(store.getState());

    const sheetCopy = clone(baseDoc().sheets[ID.sht2]);
    if (sheetCopy === undefined) throw new Error('fixture bug');
    Object.freeze(sheetCopy); // raster, raster.pdfPage, pdfPage.view, calibration and its points stay writable
    store.dispatch(
      cmd('Replace sheet', (d) => {
        d.sheets[ID.sht2] = sheetCopy;
      }),
      { coalesceKey: 'k' },
    );
    expectDeepFrozen(store.getState());
  });

  it('stays deeply frozen through undo and redo', () => {
    const store = store3();
    const shallow = Object.freeze(calibration500());
    store.dispatch(
      cmd('Set scale', (d) => {
        const sheet = d.sheets[ID.sht3];
        if (sheet !== undefined) sheet.calibration = shallow;
      }),
    );
    store.dispatch(deleteSheets([ID.sht3]));
    store.undo();
    expectDeepFrozen(store.getState());
    store.undo();
    expectDeepFrozen(store.getState());
    store.redo();
    expectDeepFrozen(store.getState());
    store.redo();
    expectDeepFrozen(store.getState());
  });

  it('does so on a store without the check as well', () => {
    const store = createDocStore(baseDoc());
    const shallow = Object.freeze({ deep: { deeper: [{ value: 1 }] } });
    store.dispatch(
      cmd('Odd', (d) => {
        (d.info as unknown as Record<string, unknown>).extra = shallow;
      }),
    );
    expectDeepFrozen(store.getState());
  });
});

/** Ids for the vertices this part adds; none is used by the fixture. */
function mkIdLocal(n: number): string {
  return `VtxNew${String(n).padStart(6, '0')}`;
}

describe('coalescing: a chain of several hundred dispatches (C64)', () => {
  /** How many undo steps the store holds, counted on a walk that is put back. */
  function countUndoSteps(store: DocStore): number {
    let steps = 0;
    while (store.undo()) steps += 1;
    for (let i = 0; i < steps; i += 1) store.redo();
    return steps;
  }

  it('500 appended vertices under one key are one undo step that takes all of them back, and one redo step', () => {
    const store = createDocStore(baseDoc(), { validate: validateProjectDoc });
    store.dispatch(setNotes('before the chain'));
    const before = store.getState();
    const depthBefore = countUndoSteps(store);
    for (let i = 0; i < 500; i += 1) {
      // run 2 ends at (50, 0); a zigzag to the right of it
      store.dispatch(appendVertex(ID.run2, { id: mkIdLocal(i + 1), x: 58 + i * 8, y: i % 2 === 0 ? 8 : 0 }), {
        coalesceKey: 'draw',
      });
    }
    const after = store.getState();
    expect(after.runs[ID.run2]?.vertices).toHaveLength(502);
    expect(countUndoSteps(store)).toBe(depthBefore + 1);
    expect(store.undoLabel).toBe('Draw segment');

    expect(store.undo()).toBe(true);
    expectSameData(store.getState(), before, 'after one undo');
    expect(store.getState().runs[ID.run2]?.vertices).toHaveLength(2);
    expect(store.redo()).toBe(true);
    expectSameData(store.getState(), after, 'after one redo');
    expect(store.getState().runs[ID.run2]?.vertices).toHaveLength(502);
    expect(store.canRedo).toBe(false);
  });

  it('301 quarter turns under one key are one undo step and one redo step', () => {
    const store = createDocStore(baseDoc());
    const before = store.getState();
    for (let i = 0; i < 301; i += 1) store.dispatch(rotateSheet(ID.sht1, 1), { coalesceKey: 'rotate' });
    const after = store.getState();
    expect(after.sheets[ID.sht1]?.rotation).toBe(90); // 301 quarter turns from 0
    expect(store.revision).toBe(301);
    expect(store.undo()).toBe(true);
    expect(store.canUndo).toBe(false);
    expectSameData(store.getState(), before, 'after one undo');
    expect(store.redo()).toBe(true);
    expectSameData(store.getState(), after, 'after one redo');
  });

  it('600 notes appended under one key come back in order on redo', () => {
    const store = createDocStore(baseDoc());
    let expected = '';
    for (let i = 0; i < 600; i += 1) {
      const piece = `${i},`;
      expected += piece;
      store.dispatch(appendNotes(piece), { coalesceKey: 'type' });
    }
    expect(store.getState().info.notes).toBe(expected);
    store.undo();
    expect(store.getState().info.notes).toBe('');
    store.redo();
    expect(store.getState().info.notes).toBe(expected);
  });
});
