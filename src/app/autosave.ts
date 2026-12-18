/**
 * The save controller of one open project (docs/ARCHITECTURE.md section 6, Saving). Every
 * reason to save goes through it, so saves of one project never overlap:
 *
 *  - a change of the document schedules a save `debounceMs` after the last change and at
 *    most `maxWaitMs` after the first one that is not saved yet;
 *  - there is at most ONE save in flight. A request that arrives meanwhile is the one
 *    waiting save: it holds no document of its own, so when its turn comes it writes the
 *    document as it is then — the newest one — however many changes arrived in between;
 *  - when a save resolves, the store is marked saved at the revision THAT save wrote
 *    (`markSaved`), never at the revision the store has reached since. If the revision has
 *    moved on, the next save starts at once;
 *  - the state reads `saved` only when the file on disk holds the current revision;
 *  - a failed save puts the state at `not-saved` with its cause, and it stays there until a
 *    save succeeds. Nothing is retried on a timer in the bare slice: the next change, or a
 *    flush, tries again.
 *
 * The view (which sheet is open, zoom and position) is saved alongside the document but is
 * not part of it: a change of the view alone is written by the next save and by `flush`,
 * and does not show as unsaved work.
 *
 * No DOM, no platform: the caller hands in `save`, so the unit tests drive it with their own
 * clock and their own slow, failing or out-of-order saves.
 */
import type { ProjectDoc, ProjectFileView } from '../core/index';

export const SAVE_DEBOUNCE_MS = 1000;
export const SAVE_MAX_WAIT_MS = 5000;
/** How long leaving the project or closing the window waits for the save (section 6; provisional there). */
export const SAVE_ON_CLOSE_TIMEOUT_MS = 10_000;

export type SaveState =
  /** The file on disk holds the current revision. */
  | { readonly kind: 'saved' }
  /** There is a change that is not on disk yet, and nothing has gone wrong. */
  | { readonly kind: 'saving' }
  /** The last save failed. `cause` is short and in plain words ("disk full"). */
  | { readonly kind: 'not-saved'; readonly cause: string };

/** What one save answered. A rejected promise counts as a failure with the error's message. */
export type SaveOutcome = { readonly ok: true } | { readonly ok: false; readonly cause: string };

export type FlushResult = { readonly saved: true } | { readonly saved: false; readonly cause: string };

/** The part of the core's document store the controller uses. */
export interface SavedStore {
  getState(): ProjectDoc;
  readonly revision: number;
  markSaved(revision: number): void;
  subscribe(listener: () => void): () => void;
}

export interface SaveControllerOptions {
  readonly store: SavedStore;
  /** The view to save alongside the document, read at the moment a save starts. */
  readonly getView: () => ProjectFileView;
  /** Writes one document. Called for one save at a time, never while another is in flight. */
  readonly save: (doc: ProjectDoc, view: ProjectFileView) => Promise<SaveOutcome>;
  readonly log?: (level: 'info' | 'warn' | 'error', message: string) => void;
  readonly debounceMs?: number;
  readonly maxWaitMs?: number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
  readonly now?: () => number;
}

export interface SaveController {
  getState(): SaveState;
  subscribe(listener: () => void): () => void;
  /** True while a save is scheduled, in flight or waiting. */
  readonly pending: boolean;
  /** The view changed: the next save, and `flush`, write it. Schedules nothing by itself. */
  noteViewChanged(): void;
  /** Saves soon even though the document did not change (a change of sheet, section 6). */
  requestSave(): void;
  /**
   * Saves now whatever is not on disk yet and waits for it, at most `timeoutMs`. Resolves
   * `saved: true` only when the file on disk holds the current revision and view.
   */
  flush(timeoutMs?: number): Promise<FlushResult>;
  /** Stops listening and cancels the timers. A save in flight still ends, and still marks the store. */
  dispose(): void;
}

function causeOf(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message;
  return typeof error === 'string' && error !== '' ? error : 'the program hit a problem';
}

export function createSaveController(options: SaveControllerOptions): SaveController {
  const { store, getView, save } = options;
  const log = options.log ?? (() => undefined);
  const debounceMs = options.debounceMs ?? SAVE_DEBOUNCE_MS;
  const maxWaitMs = options.maxWaitMs ?? SAVE_MAX_WAIT_MS;
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((timer: unknown): void => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const now = options.now ?? (() => Date.now());

  const listeners = new Set<() => void>();
  /** The revision the file on disk holds. */
  let savedRevision = store.revision;
  /** Counts changes of the view; `savedViewGeneration` is the one on disk. */
  let viewGeneration = 0;
  let savedViewGeneration = 0;
  let inFlight = false;
  /** The one waiting save: a request that arrived while a save was in flight. */
  let waiting = false;
  let timer: unknown = null;
  /** When the first change that is not saved yet was seen; null when nothing is scheduled. */
  let firstUnsavedAt: number | null = null;
  let failure: string | null = null;
  let disposed = false;
  let state: SaveState = { kind: 'saved' };
  /** Called every time a save ends or there turns out to be nothing to save. */
  const settleWaiters = new Set<() => void>();

  const docDirty = (): boolean => store.revision !== savedRevision;
  const viewDirty = (): boolean => viewGeneration !== savedViewGeneration;

  const isPending = (): boolean => timer !== null || inFlight || waiting;
  let lastPending = false;

  /** Tells the listeners when the state or `pending` has changed. */
  function publish(): void {
    const next: SaveState = failure !== null ? { kind: 'not-saved', cause: failure } : docDirty() || inFlight ? { kind: 'saving' } : { kind: 'saved' };
    const sameState = next.kind === state.kind && (next.kind !== 'not-saved' || (state.kind === 'not-saved' && next.cause === state.cause));
    const pending = isPending();
    if (sameState && pending === lastPending) return;
    if (!sameState) state = next;
    lastPending = pending;
    for (const listener of [...listeners]) listener();
  }

  function cancelTimer(): void {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  function schedule(): void {
    if (disposed) return;
    if (inFlight) {
      waiting = true;
      publish();
      return;
    }
    const at = now();
    firstUnsavedAt ??= at;
    cancelTimer();
    const delay = Math.max(0, Math.min(debounceMs, firstUnsavedAt + maxWaitMs - at));
    timer = setTimer(() => {
      timer = null;
      startSave();
    }, delay);
    publish();
  }

  function startSave(): void {
    cancelTimer();
    firstUnsavedAt = null;
    if (inFlight) {
      waiting = true;
      return;
    }
    if (!docDirty() && !viewDirty()) {
      // Nothing to write (an undo cannot bring this about: revisions only go up).
      publish();
      for (const settle of [...settleWaiters]) settle();
      return;
    }
    inFlight = true;
    waiting = false;
    // What this save writes: read once, now. The revision goes with the document.
    const doc = store.getState();
    const revision = store.revision;
    const view = getView();
    const generation = viewGeneration;
    publish();
    let result: Promise<SaveOutcome>;
    try {
      result = save(doc, view);
    } catch (err) {
      result = Promise.reject(err instanceof Error ? err : new Error(causeOf(err)));
    }
    void result
      .then(
        (outcome): SaveOutcome => outcome,
        (err: unknown): SaveOutcome => ({ ok: false, cause: causeOf(err) }),
      )
      .then((outcome) => {
        inFlight = false;
        if (outcome.ok) {
          failure = null;
          savedRevision = revision;
          savedViewGeneration = generation;
          try {
            store.markSaved(revision);
          } catch (err) {
            log('error', `markSaved(${revision}) was refused: ${causeOf(err)}`);
          }
        } else {
          failure = outcome.cause;
          log('error', `save of revision ${revision} failed: ${outcome.cause}`);
        }
        // The revision moved on while this save ran: the next one starts at once. After a
        // failure only a request made meanwhile (a change, a flush) tries again.
        const again = !disposed && (waiting || outcome.ok) && (docDirty() || viewDirty());
        waiting = false;
        if (again) {
          // Started before anyone is told that a save ended, so that a flush waiting for the
          // newest document sees a save in flight and keeps waiting.
          startSave();
          return;
        }
        publish();
        for (const settle of [...settleWaiters]) settle();
      });
  }

  const unsubscribe = store.subscribe(() => {
    schedule();
  });

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get pending() {
      return isPending();
    },
    noteViewChanged() {
      viewGeneration += 1;
    },
    requestSave() {
      schedule();
    },
    flush(timeoutMs = SAVE_ON_CLOSE_TIMEOUT_MS) {
      return new Promise<FlushResult>((resolve) => {
        let limit: unknown = null;
        let done = false;
        const finish = (result: FlushResult): void => {
          if (done) return;
          done = true;
          settleWaiters.delete(check);
          if (limit !== null) clearTimer(limit);
          resolve(result);
        };
        /** After a save ended: saved, failed, or one more save to wait for. */
        const check = (): void => {
          if (!docDirty() && !viewDirty() && !inFlight) finish({ saved: true });
          else if (!inFlight && failure !== null) finish({ saved: false, cause: failure });
        };
        if (!docDirty() && !viewDirty() && !inFlight) {
          finish({ saved: true });
          return;
        }
        if (disposed && !inFlight) {
          finish({ saved: false, cause: failure ?? 'the project was closed' });
          return;
        }
        settleWaiters.add(check);
        limit = setTimer(() => {
          limit = null;
          finish({ saved: false, cause: failure ?? 'saving is taking too long' });
        }, timeoutMs);
        startSave();
      });
    },
    dispose() {
      disposed = true;
      cancelTimer();
      unsubscribe();
      listeners.clear();
    },
  };
}
