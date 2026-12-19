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
 *   frozen, always: the initial document is frozen when the store is created,
 *   and after every dispatch, undo and redo the store freezes everything that
 *   is new in the document, all the way down — also below an object that a
 *   command stored already frozen at its top (Immer's own freezing stops at
 *   such an object). There is no development-only mode.
 * - **Structural sharing.** Between the document before and after one
 *   dispatch, undo or redo, every object and array that the change did not
 *   touch is the *same* object, so selectors can memoise on identity.
 * - **Undo is exact.** After any sequence of successful dispatches, undoing
 *   all of them gives a document deep-equal to the initial one, and redoing
 *   all of them gives one deep-equal to the final one. The store does not
 *   take this on trust: before a dispatch is committed it replays the
 *   recorded patches both ways, and a change that would not come back
 *   exactly is refused with `INVALID_DOCUMENT` and nothing changes. (The
 *   one known way to get there: a command changes an object of the draft
 *   and also puts that same object into a newly built object or array.
 *   Immer then records only half of the change. Rule 4 of `commands.ts`
 *   forbids it; this check catches a command that does it anyway.)
 * - **Checked, when asked.** A store made with the `validate` option runs it
 *   on every document a dispatch produces, before the document is committed.
 *   A result that fails is refused with `INVALID_DOCUMENT` and nothing
 *   changes: a faulty command costs one refused action, never a project that
 *   can no longer be saved. See {@link DocStoreOptions}.
 */

import { Immer, enablePatches } from 'immer';
import type { Draft, Patch } from 'immer';
import { describeValue, isRecord } from './checks';
import type { Command } from './commands';
import { CoreError } from './errors';
import type { DocValidationResult, Id, ProjectDoc } from './model';

// Immer records patches only once its patches plugin has been switched on.
// That is global to Immer and has to happen once, before the first dispatch.
enablePatches();

/**
 * The store's own Immer instance, so that its settings cannot be changed from
 * outside (for example by `setAutoFreeze(false)` on Immer's shared instance).
 * `autoFreeze` makes Immer deep-freeze every document it produces.
 */
const immer = new Immer({ autoFreeze: true });

/**
 * A second instance for the replay that checks every dispatch (see
 * `replaysExactly`). Its results are compared and thrown away, never handed
 * out, so they need no freezing.
 */
const replayImmer = new Immer({ autoFreeze: false });

/**
 * What the next undo or redo would change (core-notes C91): the command's
 * fixed label, and the ids of the sheets the history entry changed, in order
 * of first appearance in its patches, without duplicates. Worked out from the
 * patches when the entry is recorded ({@link sheetsTouchedBy}); no command
 * names its sheets. The workspace uses it to bring that sheet on screen before
 * an undo changes it (ARCHITECTURE.md section 6, "Keeping the session in
 * step").
 */
export interface HistoryTarget {
  readonly label: string;
  readonly sheetIds: readonly Id[];
}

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

/**
 * Options of {@link createDocStore}. A property that is `undefined` counts as
 * absent. The options are an object that is not an array; properties other
 * than the ones listed here are not read (C105).
 */
export interface DocStoreOptions {
  /**
   * The store's check of every result. When given, it is called with each
   * document a dispatch produces — a dispatch that merges into the previous
   * history entry included — after the command has run and before anything
   * is committed. If it does not answer `{ ok: true }`, the dispatch is
   * refused exactly like one whose command threw: document, history, redo
   * stack and revision stay as they were, no listener is called, and
   * `dispatch` throws `INVALID_DOCUMENT` with the message
   * `<command type>: <path>: <problem>`.
   *
   * It is not called for a dispatch that changed nothing, nor for undo and
   * redo (they return to documents that were checked), nor for the initial
   * document.
   *
   * The app passes `validateProjectDoc` (`projectFile.ts`). Without the
   * option the store does not check the validity rules, and an invalid
   * document is only caught by `serializeProjectFile` when the project is
   * saved. (That undo is exact is checked on every store; it does not depend
   * on this option.)
   *
   * It must only read the document (which is frozen) and must not call
   * `dispatch`, `undo` or `redo` (that throws `REENTRANT_DISPATCH`). If it
   * throws, the dispatch is refused in the same way and its error
   * propagates.
   */
  readonly validate?: (doc: ProjectDoc) => DocValidationResult;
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
   * 4. The change is replayed from its patches, both ways. If undoing it
   *    would not give back exactly the document from before, or redoing it
   *    exactly the new one, nothing changes, exactly as in step 2, and
   *    `INVALID_DOCUMENT` is thrown. (Every store does this, with or without
   *    the `validate` option.) Then, if the store was made with the
   *    `validate` option ({@link DocStoreOptions}), the new document is
   *    checked. If that check fails, likewise nothing changes and
   *    `INVALID_DOCUMENT` is thrown.
   * 5. Otherwise the new document becomes the state, the redo stack is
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
   * as for any other. A merged entry holds the patches of every dispatch in
   * the chain, so its size grows with the chain. Coalescing is meant for
   * short bursts (repeated rotate clicks, a burst of nudges), not for one
   * dispatch per mouse move.
   *
   * @param command - The command to apply.
   * @param opts - Optional {@link DispatchOptions}.
   * @returns `true` if the document changed, `false` if the command changed
   *   nothing.
   * @throws CoreError `REENTRANT_DISPATCH` — called while a `dispatch`,
   *   `undo` or `redo` of this store is still running (from a command's
   *   `apply`, from a listener, or from the `validate` check, which runs
   *   inside its dispatch; C105). Nothing changes.
   * @throws CoreError `INVALID_ARGUMENT` — `command` is not an object with a
   *   string `type`, a string `label` and a function `apply`; or
   *   `coalesceKey` is given and is not a string.
   * @throws CoreError `INVALID_DOCUMENT` — the store has a `validate` option
   *   and the document the command produced did not pass it; or, on any
   *   store, the change could not be undone and redone exactly (the path is
   *   then `doc`). The message is `<command type>: <path>: <problem>`.
   *   Nothing changes.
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
   * The next undo: its label and the sheets it changes (C91), or `null` when
   * there is nothing to undo. `undoLabel` equals `undoTarget?.label ?? null`.
   */
  readonly undoTarget: HistoryTarget | null;

  /** The next redo, as {@link DocStore.undoTarget}; `null` when there is nothing to redo. */
  readonly redoTarget: HistoryTarget | null;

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
 * - The document is trusted, not validated — also when the `validate`
 *   option is given, which checks the results of dispatches only. Pass only
 *   documents that are valid by the rules of `model.ts`: one from
 *   `newProjectDoc`, or the `doc` of a file accepted by `parseProjectFile`.
 * - The new store has `revision` 0, an empty history (`canUndo` and
 *   `canRedo` false, both labels `null`) and is not dirty.
 * - Each store is independent; several stores do not share anything.
 *
 * The history lives in memory only, is unlimited, and is gone when the store
 * is dropped (the project is closed).
 *
 * @param initialDoc - The document the store starts with.
 * @param options - Optional {@link DocStoreOptions}: `validate`, the check
 *   of every document a dispatch produces.
 * @throws CoreError `INVALID_ARGUMENT` — `initialDoc` is not an object;
 *   `options` is given and is not an object; or `options.validate` is given
 *   and is not a function.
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
 *
 * @example The store's check
 * ```ts
 * const store = createDocStore(doc, { validate: validateProjectDoc });
 * const faulty: Command = {
 *   type: 'example.dropVertex', label: 'Drop a vertex',
 *   apply: (draft) => { draft.runs[runId]?.vertices.pop(); },   // leaves a two-vertex run with one
 * };
 * store.dispatch(faulty);
 * // throws CoreError INVALID_DOCUMENT, message 'example.dropVertex: doc.runs.<runId>.vertices: needs at least 2 entries';
 * // the document, the history and the revision are as before, and no listener was called
 * ```
 */
export function createDocStore(initialDoc: ProjectDoc, options?: DocStoreOptions): DocStore {
  if (!isRecord(initialDoc)) {
    throw new CoreError(
      'INVALID_ARGUMENT',
      `createDocStore: the initial document must be an object, got ${describeValue(initialDoc)}`,
    );
  }
  const validate = readValidate(options);
  deepFreezeInPlace(initialDoc);

  /** The current document; always deep-frozen. */
  let state: ProjectDoc = initialDoc;
  /** The entries `undo()` takes back, oldest first: the next one to undo is the last. */
  const undoStack: HistoryEntry[] = [];
  /** The entries `redo()` re-applies: the next one to redo is the last. */
  const redoStack: HistoryEntry[] = [];
  let revision = 0;
  let savedRevision = 0;
  /**
   * The coalesce key of the store's most recent change, if that change was a
   * dispatch with a non-empty key; otherwise `null` (a new store, a dispatch
   * without a key, an undo, a redo). A dispatch may merge into the top
   * history entry only while this equals its own key.
   */
  let lastChangeKey: string | null = null;
  /** One record per `subscribe` call, in subscription order. */
  let subscriptions: readonly Subscription[] = [];
  /** True while a dispatch, undo or redo of this store is running, including its notifications. */
  let busy = false;

  /** Marks the start of a dispatch, undo or redo; refuses if one is already running. */
  function begin(operation: string): void {
    if (busy) {
      throw new CoreError(
        'REENTRANT_DISPATCH',
        `${operation} was called while a dispatch, undo or redo of this store was still running ` +
          "(from a command, a listener or the store's check)",
      );
    }
    busy = true;
  }

  /**
   * Publishes a change that has been computed completely: the new document,
   * the revision, then the listeners. `updateHistory` moves the history
   * entries; it must not throw.
   */
  function commit(next: ProjectDoc, changeKey: string | null, updateHistory: () => void): void {
    // Everything that is new in `next` is frozen here, all the way down.
    // Immer has frozen most of it already, but its freezing stops at an
    // object that is frozen at its top (a command may have stored one), and
    // it does not happen at all when this store is used from inside somebody
    // else's Immer recipe. Branches the change did not touch are skipped:
    // they come from `state`, which is frozen.
    freezeChangedParts(next, state);
    state = next;
    updateHistory();
    revision += 1;
    lastChangeKey = changeKey;
    notifyListeners();
  }

  /**
   * Calls the listeners subscribed at this moment, in subscription order.
   * All are called even if one throws; the first error is rethrown afterwards.
   */
  function notifyListeners(): void {
    const toCall = subscriptions; // never modified in place, so this is a snapshot
    let failed = false;
    let firstError: unknown;
    for (const subscription of toCall) {
      try {
        subscription.listener();
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
      }
    }
    if (failed) throw firstError;
  }

  function subscribe(listener: StoreListener): () => void {
    if (typeof listener !== 'function') {
      throw new CoreError(
        'INVALID_ARGUMENT',
        `subscribe: the listener must be a function, got ${describeValue(listener)}`,
      );
    }
    // A record of its own per call, so that the same function subscribed
    // twice has two subscriptions and each can be removed separately.
    const subscription: Subscription = { listener };
    subscriptions = [...subscriptions, subscription];
    return () => {
      subscriptions = subscriptions.filter((entry) => entry !== subscription);
    };
  }

  function dispatch(command: Command, opts?: DispatchOptions): boolean {
    begin('dispatch');
    try {
      const label = requireCommand(command);
      const coalesceKey = readCoalesceKey(opts);

      // If `apply` throws, Immer discards the draft and the error passes
      // through unchanged; nothing below runs, so nothing has changed.
      const [next, patches, inversePatches] = immer.produceWithPatches(state, (draft: Draft<ProjectDoc>) => {
        command.apply(draft); // its return value is ignored
      });
      if (patches.length === 0) return false; // the command changed nothing: no trace

      // Nothing has been committed yet, so a refusal below (or a check that
      // throws) leaves everything as it was.
      //
      // Frozen first, so that the store's check and everything after it see
      // the document as it will be handed out.
      freezeChangedParts(next, state);
      // Undo must be exact: the recorded patches are replayed both ways.
      if (!replaysExactly(state, next, patches, inversePatches)) {
        throw new CoreError(
          'INVALID_DOCUMENT',
          `${command.type}: doc: the change cannot be undone exactly ` +
            '(the command changed an object of the draft and also put that same object in a second place; ' +
            'a command must store a copy)',
        );
      }

      // The store's check.
      if (validate !== null) {
        const verdict: unknown = validate(next);
        if (!isRecord(verdict) || verdict.ok !== true) {
          throw new CoreError('INVALID_DOCUMENT', `${command.type}: ${describeVerdict(verdict)}`);
        }
      }

      const top = undoStack[undoStack.length - 1];
      const mergeInto = coalesceKey !== null && coalesceKey === lastChangeKey ? top : undefined;
      // Worked out before the commit: `state` is still the document before the change.
      const touched = sheetsTouchedBy(state, next, patches);
      commit(next, coalesceKey, () => {
        if (mergeInto === undefined) {
          undoStack.push({ label, patches, inversePatches, sheetIds: touched });
        } else {
          // One undo step for the whole chain: redo replays the older changes
          // first, undo takes back the newer ones first. The first label stays.
          undoStack[undoStack.length - 1] = {
            label: mergeInto.label,
            patches: [...mergeInto.patches, ...patches],
            inversePatches: [...inversePatches, ...mergeInto.inversePatches],
            sheetIds: unionOf(mergeInto.sheetIds, touched),
          };
        }
        redoStack.length = 0;
      });
      return true;
    } finally {
      busy = false;
    }
  }

  function undo(): boolean {
    begin('undo');
    try {
      const entry = undoStack[undoStack.length - 1];
      if (entry === undefined) return false;
      const previous = applyPatchesTo(state, entry.inversePatches);
      commit(previous, null, () => {
        undoStack.pop();
        redoStack.push(entry);
      });
      return true;
    } finally {
      busy = false;
    }
  }

  function redo(): boolean {
    begin('redo');
    try {
      const entry = redoStack[redoStack.length - 1];
      if (entry === undefined) return false;
      const next = applyPatchesTo(state, entry.patches);
      commit(next, null, () => {
        redoStack.pop();
        undoStack.push(entry);
      });
      return true;
    } finally {
      busy = false;
    }
  }

  function markSaved(savedAtRevision: number): void {
    if (!Number.isInteger(savedAtRevision) || savedAtRevision < 0 || savedAtRevision > revision) {
      throw new CoreError(
        'INVALID_ARGUMENT',
        `markSaved: the revision must be an integer from 0 to ${revision}, got ${describeValue(savedAtRevision)}`,
      );
    }
    savedRevision = savedAtRevision;
  }

  return {
    getState: () => state,
    subscribe,
    dispatch,
    undo,
    redo,
    markSaved,
    get canUndo(): boolean {
      return undoStack.length > 0;
    },
    get canRedo(): boolean {
      return redoStack.length > 0;
    },
    get undoLabel(): string | null {
      return undoStack[undoStack.length - 1]?.label ?? null;
    },
    get redoLabel(): string | null {
      return redoStack[redoStack.length - 1]?.label ?? null;
    },
    get undoTarget(): HistoryTarget | null {
      return targetOf(undoStack[undoStack.length - 1]);
    },
    get redoTarget(): HistoryTarget | null {
      return targetOf(redoStack[redoStack.length - 1]);
    },
    get revision(): number {
      return revision;
    },
    get isDirty(): boolean {
      return revision !== savedRevision;
    },
  };
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/** One undo step: what to show in the tooltip and how to go forward and back. */
interface HistoryEntry {
  readonly label: string;
  /** Applied to the document before the step, these give the document after it. */
  readonly patches: readonly Patch[];
  /** Applied to the document after the step, these give the document before it. */
  readonly inversePatches: readonly Patch[];
  /** The sheets the step changed (C91), worked out once when it was recorded. */
  readonly sheetIds: readonly Id[];
}

function targetOf(entry: HistoryEntry | undefined): HistoryTarget | null {
  return entry === undefined ? null : { label: entry.label, sheetIds: [...entry.sheetIds] };
}

/** The ids of `a`, then those of `b` that are not in `a`. */
function unionOf(a: readonly Id[], b: readonly Id[]): Id[] {
  const out = [...a];
  for (const id of b) if (!out.includes(id)) out.push(id);
  return out;
}

/**
 * The sheets a change touched (core-notes C91), in order of first appearance
 * in `patches`, without duplicates. `before` and `after` are the documents
 * before and after the change; `patches` lead from one to the other.
 *
 * - A patch under `sheets/<id>` touches that sheet. A patch that replaces the
 *   whole `sheets` map touches every sheet that differs between the two maps.
 * - A patch under `runs/<runId>` touches the run's `sheetId`, read from
 *   `after`, or from `before` when the run was removed. A patch that replaces
 *   the whole `runs` map touches the sheets of every run that differs.
 * - The order lists (`sheetOrder`, `runOrder`), `info`, `sources` and `id`
 *   touch no sheet.
 *
 * A later phase that adds a top-level map of drawn objects extends this rule
 * (the unit test has a case per command type). Never throws: a path it does
 * not know touches no sheet.
 */
export function sheetsTouchedBy(before: ProjectDoc, after: ProjectDoc, patches: readonly Patch[]): Id[] {
  const out: Id[] = [];
  const add = (id: unknown): void => {
    if (typeof id === 'string' && !out.includes(id)) out.push(id);
  };
  const sheetOfRun = (runId: unknown): Id | undefined => {
    if (typeof runId !== 'string') return undefined;
    const run = Object.hasOwn(after.runs, runId) ? after.runs[runId] : Object.hasOwn(before.runs, runId) ? before.runs[runId] : undefined;
    return run?.sheetId;
  };
  for (const patch of patches) {
    const [top, key] = patch.path;
    if (top === 'sheets') {
      if (key !== undefined) add(key);
      else for (const id of new Set([...Object.keys(before.sheets), ...Object.keys(after.sheets)])) if (before.sheets[id] !== after.sheets[id]) add(id);
    } else if (top === 'runs') {
      if (key !== undefined) add(sheetOfRun(key));
      else for (const id of new Set([...Object.keys(before.runs), ...Object.keys(after.runs)])) if (before.runs[id] !== after.runs[id]) add(sheetOfRun(id));
    }
  }
  return out;
}

/** One call of `subscribe`. */
interface Subscription {
  readonly listener: StoreListener;
}

/**
 * Checks the shape of a command and returns its label: `INVALID_ARGUMENT`
 * unless it is an object with a string `type`, a string `label` and a
 * function `apply`.
 */
function requireCommand(command: unknown): string {
  if (
    !isRecord(command) ||
    typeof command.type !== 'string' ||
    typeof command.label !== 'string' ||
    typeof command.apply !== 'function'
  ) {
    throw new CoreError(
      'INVALID_ARGUMENT',
      'dispatch: the command must be an object with a string type, a string label and a function apply',
    );
  }
  return command.label;
}

/**
 * The `validate` option of {@link createDocStore}, or `null` when there is
 * none: no options, no property, or a property of `undefined`.
 */
function readValidate(options: unknown): ((doc: ProjectDoc) => DocValidationResult) | null {
  if (options === undefined) return null;
  if (!isRecord(options)) {
    throw new CoreError(
      'INVALID_ARGUMENT',
      `createDocStore: the options must be an object, got ${describeValue(options)}`,
    );
  }
  const validate: unknown = options.validate;
  if (validate === undefined) return null;
  if (typeof validate !== 'function') {
    throw new CoreError(
      'INVALID_ARGUMENT',
      `createDocStore: validate must be a function, got ${describeValue(validate)}`,
    );
  }
  return (doc) => validate(doc) as DocValidationResult;
}

/**
 * The `<path>: <problem>` of a failed check for the message of
 * `INVALID_DOCUMENT`. A check that answered something other than a verdict
 * is reported as such rather than trusted.
 */
function describeVerdict(verdict: unknown): string {
  if (isRecord(verdict) && typeof verdict.path === 'string' && typeof verdict.problem === 'string') {
    return `${verdict.path}: ${verdict.problem}`;
  }
  return `the check of the document did not answer { ok: true } (it answered ${describeValue(verdict)})`;
}

/**
 * The coalesce key of a dispatch, or `null` when it has none: no options, no
 * key, a key of `undefined`, or the empty string.
 */
function readCoalesceKey(opts: unknown): string | null {
  if (opts === undefined) return null;
  if (!isRecord(opts)) {
    throw new CoreError(
      'INVALID_ARGUMENT',
      `dispatch: the options must be an object, got ${describeValue(opts)}`,
    );
  }
  const key = opts.coalesceKey;
  if (key === undefined) return null;
  if (typeof key !== 'string') {
    throw new CoreError('INVALID_ARGUMENT', `dispatch: coalesceKey must be a string, got ${describeValue(key)}`);
  }
  return key === '' ? null : key;
}

/** The document that `patches` lead to from `doc`. `doc` itself is not changed. */
function applyPatchesTo(doc: ProjectDoc, patches: readonly Patch[]): ProjectDoc {
  return immer.applyPatches(doc, patches);
}

/**
 * Whether the patches of one dispatch lead exactly from `before` to `after`
 * and its inverse patches exactly back: `applyPatches(after, inversePatches)`
 * is deep-equal to `before`, and `applyPatches(before, patches)` to `after`.
 *
 * Immer's patches are right for every change made through the draft. They
 * are wrong in one known case — a draft object that was changed is also put
 * into a newly built object or array (only one of the two places gets its
 * patch) — and nothing else in the store would notice: the document is
 * valid, and the wrong value only shows after an undo. So every dispatch is
 * replayed before it is committed. The cost is that of the change, not of
 * the document: untouched branches are the same objects on both sides and
 * are compared by identity.
 *
 * Patches that cannot be applied at all count as "not exact".
 */
function replaysExactly(
  before: ProjectDoc,
  after: ProjectDoc,
  patches: readonly Patch[],
  inversePatches: readonly Patch[],
): boolean {
  let back: unknown;
  let forth: unknown;
  try {
    back = replayImmer.applyPatches(after, inversePatches);
    forth = replayImmer.applyPatches(before, patches);
  } catch {
    return false;
  }
  return sameData(back, before) && sameData(forth, after);
}

/**
 * Deep equality of plain data: the same primitives (`Object.is`), arrays of
 * the same length and objects with the same own enumerable keys, all the way
 * down. The same object on both sides is equal without being looked into.
 */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return typeof a !== 'number' || Object.is(a, b); // 0 and -0 are different values
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return Object.is(a, b); // NaN equals NaN; everything else differs
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== (b as readonly unknown[]).length) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  // Every key of `a` is a key of `b` with the same value, and `b` has no more
  // keys than `a`. (`for...in` rather than `Object.keys`: on a map of several
  // thousand runs the key arrays cost more than the comparison.)
  let keyCount = 0;
  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue;
    keyCount += 1;
    const value = right[key];
    if (value === undefined && !Object.hasOwn(right, key)) return false;
    if (!sameData(left[key], value)) return false;
  }
  for (const key in right) {
    if (Object.hasOwn(right, key)) keyCount -= 1;
  }
  return keyCount === 0;
}

/**
 * Freezes, in place, everything in `next` that is not the same object at
 * the same place in `previous`, all the way down.
 *
 * `previous` is a document that is already deeply frozen, and `next` was
 * made from it. A branch that the change did not touch is the same object
 * in both and is skipped; everything else — the copies Immer made along the
 * changed paths, and every value a command or a patch put in — is frozen
 * without stopping at an object that is frozen already, because such an
 * object may still have writable contents.
 */
function freezeChangedParts(next: unknown, previous: unknown): void {
  const seen = new Set<object>(); // guards against an object that contains itself
  const pending: [unknown, unknown][] = [[next, previous]];
  for (let pair = pending.pop(); pair !== undefined; pair = pending.pop()) {
    const [node, counterpart] = pair;
    if (typeof node !== 'object' || node === null) continue;
    if (node === counterpart || seen.has(node)) continue;
    seen.add(node);
    Object.freeze(node);
    const old = typeof counterpart === 'object' && counterpart !== null ? (counterpart as Record<string, unknown>) : null;
    for (const key of Object.keys(node)) {
      const child = (node as Record<string, unknown>)[key];
      if (typeof child !== 'object' || child === null) continue;
      const oldChild = old !== null && Object.hasOwn(old, key) ? old[key] : undefined;
      if (child !== oldChild) pending.push([child, oldChild]);
    }
  }
}

/**
 * Freezes `root` and everything reachable from it, in place.
 *
 * Unlike Immer's `freeze`, this does not stop at an object that is already
 * frozen: a document whose outer object is frozen but whose contents are not
 * still ends up frozen all the way down.
 */
function deepFreezeInPlace(root: object): void {
  const seen = new Set<object>(); // guards against an object that contains itself
  const pending: object[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (seen.has(node)) continue;
    seen.add(node);
    Object.freeze(node);
    for (const child of Object.values(node)) {
      if (typeof child === 'object' && child !== null) pending.push(child);
    }
  }
}
