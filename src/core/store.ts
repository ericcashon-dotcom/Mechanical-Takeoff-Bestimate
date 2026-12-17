/**
 * The document store: one immutable document, changed only by commands, with
 * unlimited undo and redo.
 *
 * The store holds the current `ProjectDoc`. `dispatch(command)` runs the
 * command on an Immer draft with `produceWithPatches`; the patches and
 * inverse patches become one history entry `{ label, patches,
 * inversePatches }`. Undo applies the inverse patches, redo the patches.
 * Every document change goes this way — import, rename, reorder, delete,
 * rotate, calibrate, draw — so every change can be undone.
 *
 * The store knows nothing about files, timers or the interface. The autosave
 * layer watches {@link DocStore.revision} and reports back with
 * {@link DocStore.markSaved}.
 *
 * ## Guarantees
 *
 * - **Atomic.** A dispatch either applies completely or, if the command
 *   throws, changes nothing at all: not the document, not the history, not
 *   the revision.
 * - **Immutable and frozen.** Every document the store hands out is deeply
 *   frozen, always (Immer freezes what it produces; the initial document is
 *   frozen when the store is created). There is no development-only mode.
 * - **Structural sharing.** Between the document before and after one
 *   dispatch, undo or redo, every object and array that the change did not
 *   touch is the *same* object, so selectors can memoise on identity.
 * - **Undo is exact.** After any sequence of successful dispatches, undoing
 *   all of them gives a document deep-equal to the initial one, and redoing
 *   all of them gives one deep-equal to the final one.
 */

import type { Command } from './commands';
import type { ProjectDoc } from './model';

/** A function the store calls after every change of the document. It gets no arguments. */
export type StoreListener = () => void;

/** Options of {@link DocStore.dispatch}. A property that is `undefined` counts as absent. */
export interface DispatchOptions {
  /**
   * Groups a burst of dispatches into one undo step: a dispatch merges into
   * the previous history entry when both carry the same non-empty key and no
   * other change happened in between. See {@link DocStore.dispatch}.
   */
  readonly coalesceKey?: string;
}

/** The document store. Made by {@link createDocStore}. */
export interface DocStore {
  /**
   * The current document. Deeply frozen. The same object is returned until
   * the next change.
   */
  getState(): ProjectDoc;

  /**
   * Registers a listener and returns the function that removes it again.
   *
   * - The listener is called once after every change of the document: a
   *   dispatch that changed something, an undo, a redo. It is not called for
   *   a dispatch that changed nothing or threw, nor for `markSaved`.
   * - It is called synchronously, before `dispatch` / `undo` / `redo`
   *   returns, and after the store is fully updated: inside the listener
   *   `getState()`, `revision`, `canUndo` and the rest already show the new
   *   state.
   * - Listeners are called in the order they were subscribed. The ones
   *   called for a change are exactly those subscribed at the moment of the
   *   change: subscribing or unsubscribing from inside a listener takes
   *   effect from the next change on.
   * - The same function subscribed twice is called twice; each returned
   *   function removes only its own subscription, and calling it again does
   *   nothing.
   * - If a listener throws, the remaining listeners are still called. After
   *   that the first error thrown is rethrown to the caller of `dispatch`,
   *   `undo` or `redo`. The change itself has already happened and stays.
   * - A listener may read the store and call `markSaved`, but must not call
   *   `dispatch`, `undo` or `redo` (that throws `REENTRANT_DISPATCH`).
   *
   * @throws CoreError `INVALID_ARGUMENT` — `listener` is not a function.
   */
  subscribe(listener: StoreListener): () => void;

  /**
   * Applies a command.
   *
   * 1. `command.apply(draft)` is called exactly once, on an Immer draft of
   *    the current document. Its return value is ignored.
   * 2. If it throws, nothing changes (document, history, redo stack,
   *    revision) and nobody is notified; the same error object propagates to
   *    the caller.
   * 3. If it changed nothing (Immer reports no patches), nothing else
   *    happens either: no history entry, the redo stack is kept, the
   *    revision stays, nobody is notified. Returns `false`.
   * 4. Otherwise the new document becomes the state, the redo stack is
   *    emptied, `revision` goes up by 1, the history gains an entry labelled
   *    `command.label` — or the change is merged into the previous entry, see
   *    below — and the listeners are notified. Returns `true`.
   *
   * **Coalescing.** With `opts.coalesceKey` set to a non-empty string, the
   * change is merged into the top history entry instead of adding a new one,
   * provided the store's most recent change was itself a dispatch with the
   * same key. The merged entry keeps the label of the first dispatch of the
   * chain; one `undo()` takes back the whole chain and one `redo()` brings
   * it all back. A dispatch without a key or with another key, an undo or a
   * redo ends the chain. A dispatch that changed nothing or threw is not a
   * change and does not end it. Merging never removes an entry, even if the
   * chain's net effect is nil. `revision` goes up by 1 for a merged change
   * as for any other.
   *
   * @param command - The command to apply.
   * @param opts - Optional {@link DispatchOptions}.
   * @returns `true` if the document changed, `false` if the command changed
   *   nothing.
   * @throws CoreError `REENTRANT_DISPATCH` — called while a `dispatch`,
   *   `undo` or `redo` of this store is still running (from a command's
   *   `apply` or from a listener). Nothing changes.
   * @throws CoreError `INVALID_ARGUMENT` — `command` is not an object with a
   *   string `type`, a string `label` and a function `apply`; or
   *   `coalesceKey` is given and is not a string.
   * @throws whatever `command.apply` throws (a `CoreError` for the commands
   *   of `commands.ts`).
   */
  dispatch(command: Command, opts?: DispatchOptions): boolean;

  /**
   * Takes back the most recent history entry: the document becomes what it
   * was before that entry, the entry moves to the redo stack, `revision`
   * goes up by 1 and the listeners are notified.
   *
   * @returns `true` if something was undone; `false` if there was nothing to
   *   undo (then nothing changes and nobody is notified).
   * @throws CoreError `REENTRANT_DISPATCH` — as {@link DocStore.dispatch}.
   */
  undo(): boolean;

  /**
   * Re-applies the entry most recently undone: the document becomes what it
   * was after that entry, the entry moves back to the undo stack, `revision`
   * goes up by 1 and the listeners are notified.
   *
   * @returns `true` if something was redone; `false` if there was nothing to
   *   redo (then nothing changes and nobody is notified).
   * @throws CoreError `REENTRANT_DISPATCH` — as {@link DocStore.dispatch}.
   */
  redo(): boolean;

  /** Whether `undo()` would do something. A live value: read it from the store each time. */
  readonly canUndo: boolean;

  /** Whether `redo()` would do something. Any dispatch that changes the document makes it false. A live value. */
  readonly canRedo: boolean;

  /** The label of the entry `undo()` would take back, or `null` if there is none. A live value. */
  readonly undoLabel: string | null;

  /** The label of the entry `redo()` would re-apply, or `null` if there is none. A live value. */
  readonly redoLabel: string | null;

  /**
   * A counter of document changes: 0 for a new store, plus 1 for every
   * change (a dispatch that changed something, merged or not; an undo; a
   * redo). It never goes down — undoing back to an earlier document still
   * gives a new, higher revision. A live value.
   */
  readonly revision: number;

  /**
   * Records that the document as it was at `revision` has been written to
   * disk. The autosave layer reads `store.revision` when it takes the
   * document to save, and calls `markSaved` with that number once the write
   * has succeeded.
   *
   * It only records the number: it is not a change, does not notify
   * listeners and does not touch the history.
   *
   * @param revision - An integer with `0 <= revision <= store.revision`.
   * @throws CoreError `INVALID_ARGUMENT` — `revision` is not such an integer.
   */
  markSaved(revision: number): void;

  /**
   * Whether there are changes that have not been saved: `true` exactly when
   * `revision` differs from the revision last passed to `markSaved` (0 for a
   * new store, so a new store is not dirty). Revisions are compared, not
   * documents: undoing back to the saved document still counts as dirty. A
   * live value.
   */
  readonly isDirty: boolean;
}

/**
 * Makes a store holding `initialDoc`.
 *
 * - `initialDoc` is deep-frozen **in place** and becomes the state: until the
 *   first change `getState()` returns that very object. Do not modify it
 *   afterwards (it is frozen, so an attempt throws in strict mode).
 * - The document is trusted, not validated. Pass only documents that are
 *   valid by the rules of `model.ts`: one from `newProjectDoc`, or the `doc`
 *   of a file accepted by `parseProjectFile`.
 * - The new store has `revision` 0, an empty history (`canUndo` and
 *   `canRedo` false, both labels `null`) and is not dirty.
 * - Each store is independent; several stores do not share anything.
 *
 * The history lives in memory only, is unlimited, and is gone when the store
 * is dropped (the project is closed).
 *
 * @example
 * ```ts
 * const store = createDocStore(newProjectDoc({ name: 'Job 24-117' }, makeId, '2026-12-17T20:55:45.000Z'));
 * const seen: number[] = [];
 * const unsubscribe = store.subscribe(() => seen.push(store.revision));
 *
 * store.dispatch(updateProjectInfo({ jobNumber: '24-117' }));  // true
 * store.revision;     // 1
 * store.canUndo;      // true
 * store.undoLabel;    // 'Edit project info'
 * store.isDirty;      // true
 *
 * store.dispatch(updateProjectInfo({ jobNumber: '24-117' }));  // false: nothing changed
 * store.revision;     // still 1
 *
 * store.markSaved(1);
 * store.isDirty;      // false
 *
 * store.undo();       // true; getState().info.jobNumber is '' again
 * store.revision;     // 2
 * store.redoLabel;    // 'Edit project info'
 * store.isDirty;      // true (revision 2 is not the saved revision 1)
 * store.redo();       // true
 * store.undo();       // true
 * store.undo();       // false: nothing left to undo
 * seen;               // [1, 2, 3, 4]
 * unsubscribe();
 * ```
 *
 * @example Coalescing
 * ```ts
 * store.dispatch(rotateSheet(sheetId, 1), { coalesceKey: 'rotate:' + sheetId });
 * store.dispatch(rotateSheet(sheetId, 1), { coalesceKey: 'rotate:' + sheetId });
 * // one history entry, labelled 'Rotate sheet'; revision went up by 2
 * store.undo();   // back to the rotation before both
 * ```
 */
export function createDocStore(initialDoc: ProjectDoc): DocStore {
  throw new Error('not implemented');
}
