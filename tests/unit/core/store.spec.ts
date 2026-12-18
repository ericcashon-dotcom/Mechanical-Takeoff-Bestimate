// Black-box tests of src/core/store.ts, written from the contract only
// (docs/core-notes.md "commands.ts and store.ts", clarifications C61 to C67,
// and the TSDoc of createDocStore and DocStore).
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
  createDocStore,
  deleteSheets,
  renameSheet,
  rotateSheet,
  setCalibration,
  updateProjectInfo,
} from '../../../src/core/index';
import type { Command, DocStore, ProjectDoc } from '../../../src/core/index';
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
