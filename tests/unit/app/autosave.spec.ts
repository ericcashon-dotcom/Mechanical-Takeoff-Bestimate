import { describe, expect, it } from 'vitest';
import { SAVE_DEBOUNCE_MS, SAVE_MAX_WAIT_MS, SAVE_ON_CLOSE_TIMEOUT_MS, SAVE_RETRY_INTERVAL_MS, createSaveController } from '../../../src/app/autosave';
import type { SaveController, SaveOutcome, SaveState } from '../../../src/app/autosave';
import { createDocStore, createIdGenerator, newProjectDoc, updateProjectInfo, validateProjectDoc } from '../../../src/core/index';
import type { DocStore, ProjectDoc, ProjectFileView } from '../../../src/core/index';

/**
 * The save controller (docs/ARCHITECTURE.md section 6, Saving), with the test's own clock
 * and its own saves: slow ones, failing ones, and ones that end long after the document has
 * moved on.
 */
interface PendingSave {
  readonly doc: ProjectDoc;
  readonly view: ProjectFileView;
  /** The store's revision at the moment the save was started. */
  readonly revisionAtStart: number;
  resolve(outcome?: SaveOutcome): void;
  reject(error: unknown): void;
}

interface Timer {
  readonly at: number;
  readonly fn: () => void;
  cancelled: boolean;
  fired: boolean;
}

function rig(options: { debounceMs?: number; maxWaitMs?: number } = {}) {
  const store: DocStore = createDocStore(newProjectDoc({ name: 'Job' }, createIdGenerator(), '2026-12-18T10:00:00.000Z'), { validate: validateProjectDoc });
  let clock = 0;
  const timers: Timer[] = [];
  const saves: PendingSave[] = [];
  const marked: number[] = [];
  const lines: string[] = [];
  let view: ProjectFileView = { currentSheetId: null, sheets: {} };
  let inFlight = 0;
  let mostInFlight = 0;
  const markSaved = store.markSaved.bind(store);
  const watched: Pick<DocStore, 'getState' | 'markSaved' | 'subscribe'> & { readonly revision: number } = {
    getState: () => store.getState(),
    subscribe: (listener) => store.subscribe(listener),
    markSaved: (revision) => {
      marked.push(revision);
      markSaved(revision);
    },
    get revision() {
      return store.revision;
    },
  };
  const controller: SaveController = createSaveController({
    store: watched,
    getView: () => view,
    save: (doc, savedView) =>
      new Promise<SaveOutcome>((resolve, reject) => {
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        const done = (): void => void (inFlight -= 1);
        saves.push({
          doc,
          view: savedView,
          revisionAtStart: store.revision,
          resolve: (outcome = { ok: true }) => {
            done();
            resolve(outcome);
          },
          reject: (error) => {
            done();
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the test rejects with odd values on purpose
            reject(error);
          },
        });
      }),
    log: (level, message) => void lines.push(`${level} ${message}`),
    setTimer: (fn, ms) => {
      const timer: Timer = { at: clock + ms, fn, cancelled: false, fired: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      (timer as Timer).cancelled = true;
    },
    now: () => clock,
    ...options,
  });
  const states: SaveState['kind'][] = [];
  let lastKind = controller.getState().kind;
  controller.subscribe(() => {
    const { kind } = controller.getState();
    if (kind !== lastKind) states.push(kind);
    lastKind = kind;
  });
  let n = 0;
  return {
    store,
    controller,
    saves,
    marked,
    lines,
    states,
    mostInFlight: () => mostInFlight,
    /** One change of the document. */
    change(): void {
      store.dispatch(updateProjectInfo({ jobNumber: `change ${String(++n)}` }));
    },
    setView(next: ProjectFileView): void {
      view = next;
      controller.noteViewChanged();
    },
    /** Moves the clock on and fires the timers that have come due, in order. */
    advance(ms: number): void {
      const until = clock + ms;
      for (;;) {
        const due = timers.filter((t) => !t.cancelled && !t.fired && t.at <= until).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        clock = due.at;
        due.fired = true;
        due.fn();
      }
      clock = until;
    },
    liveTimers: () => timers.filter((t) => !t.cancelled && !t.fired).length,
    /** Lets the promise of a finished save run its continuation. */
    settle: async (): Promise<void> => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    },
    job: (doc: ProjectDoc): string => doc.info.jobNumber,
  };
}

describe('when a save happens', () => {
  it('nothing is saved, and the state is Saved, while nothing has changed', () => {
    const r = rig();
    r.advance(60_000);
    expect(r.saves).toHaveLength(0);
    expect(r.controller.getState()).toEqual({ kind: 'saved' });
    expect(r.controller.pending).toBe(false);
  });

  it('one second after the last change', () => {
    const r = rig();
    expect(SAVE_DEBOUNCE_MS).toBe(1000);
    r.change();
    expect(r.controller.getState()).toEqual({ kind: 'saving' });
    expect(r.controller.pending).toBe(true);
    r.advance(999);
    expect(r.saves).toHaveLength(0);
    r.change(); // the wait starts again
    r.advance(999);
    expect(r.saves).toHaveLength(0);
    r.advance(1);
    expect(r.saves).toHaveLength(1);
    expect(r.job(r.saves[0]!.doc)).toBe('change 2');
  });

  it('at most five seconds after the first change that is not saved, however long the changes keep coming', () => {
    const r = rig();
    expect(SAVE_MAX_WAIT_MS).toBe(5000);
    for (let t = 0; t < 4900; t += 700) {
      r.change();
      r.advance(700);
      expect(r.saves, `after ${String(t + 700)} ms`).toHaveLength(0);
    }
    // 4900 ms have gone by; a change now would wait another second, but five seconds is the limit.
    r.change();
    r.advance(99);
    expect(r.saves).toHaveLength(0);
    r.advance(1);
    expect(r.saves).toHaveLength(1);
    expect(r.job(r.saves[0]!.doc)).toBe('change 8');
  });

  it('the five seconds count from the first UNSAVED change: after a save they start again', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.saves[0]!.resolve();
    await r.settle();
    r.advance(10_000);
    r.change();
    r.advance(999);
    expect(r.saves).toHaveLength(1);
    r.advance(1);
    expect(r.saves).toHaveLength(2);
  });

  it('a request to save soon (a change of sheet) saves the view without a change of the document', async () => {
    const r = rig();
    const view = { currentSheetId: null, sheets: { abcdefghjkmn: { zoom: 2, cx: 10, cy: 20 } } };
    r.setView(view);
    // A change of the view alone schedules nothing and does not show as unsaved work.
    r.advance(60_000);
    expect(r.saves).toHaveLength(0);
    expect(r.controller.getState()).toEqual({ kind: 'saved' });
    r.controller.requestSave();
    r.advance(1000);
    expect(r.saves).toHaveLength(1);
    expect(r.saves[0]!.view).toBe(view);
    r.saves[0]!.resolve();
    await r.settle();
    expect(r.marked).toEqual([0]);
    // Nothing is left to write.
    r.controller.requestSave();
    r.advance(1000);
    expect(r.saves).toHaveLength(1);
  });
});

describe('saves never overlap', () => {
  it('one in flight, one waiting: changes during a save make ONE more save, of the newest document', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    expect(r.saves).toHaveLength(1);
    // Three more changes while the first save is being written, over many seconds.
    r.change();
    r.advance(3000);
    r.change();
    r.advance(3000);
    r.change();
    r.advance(30_000);
    expect(r.saves).toHaveLength(1); // no timer starts a second save beside the first
    expect(r.liveTimers()).toBe(0);
    expect(r.controller.getState()).toEqual({ kind: 'saving' });

    r.saves[0]!.resolve();
    await r.settle();
    // The next save starts at once, without another second of waiting, with the newest document.
    expect(r.saves).toHaveLength(2);
    expect(r.job(r.saves[1]!.doc)).toBe('change 4');
    expect(r.saves[1]!.doc).toBe(r.store.getState());
    expect(r.controller.getState()).toEqual({ kind: 'saving' });
    r.saves[1]!.resolve();
    await r.settle();
    expect(r.saves).toHaveLength(2);
    expect(r.controller.getState()).toEqual({ kind: 'saved' });
    expect(r.mostInFlight()).toBe(1);
    expect(r.states).toEqual(['saving', 'saved']);
  });

  it('markSaved gets the revision that save wrote, not the revision the store has reached since', async () => {
    const r = rig();
    r.change(); // revision 1
    r.advance(1000);
    expect(r.saves[0]!.revisionAtStart).toBe(1);
    r.change(); // 2
    r.change(); // 3
    r.saves[0]!.resolve();
    await r.settle();
    expect(r.marked).toEqual([1]);
    expect(r.store.isDirty).toBe(true); // revision 3 is not on disk
    expect(r.controller.getState()).toEqual({ kind: 'saving' }); // Saved only when the file holds the current revision
    r.saves[1]!.resolve();
    await r.settle();
    expect(r.marked).toEqual([1, 3]);
    expect(r.store.isDirty).toBe(false);
    expect(r.controller.getState()).toEqual({ kind: 'saved' });
  });

  it('a change that arrives in the very moment a save ends is not lost', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.saves[0]!.resolve();
    r.change(); // after the save answered, before the controller has seen the answer
    await r.settle();
    expect(r.marked).toEqual([1]);
    expect(r.saves).toHaveLength(2);
    expect(r.job(r.saves[1]!.doc)).toBe('change 2');
    r.saves[1]!.resolve();
    await r.settle();
    expect(r.controller.getState()).toEqual({ kind: 'saved' });
  });

  it('an undo back to the saved document is still a new revision and is saved', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.saves[0]!.resolve();
    await r.settle();
    r.change();
    r.store.undo();
    expect(r.controller.getState()).toEqual({ kind: 'saving' });
    r.advance(1000);
    expect(r.saves).toHaveLength(2);
    expect(r.job(r.saves[1]!.doc)).toBe('change 1');
    r.saves[1]!.resolve();
    await r.settle();
    expect(r.marked).toEqual([1, 3]);
  });
});

describe('a save that fails', () => {
  it('shows Not saved with its cause, and that stays until a save succeeds', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.saves[0]!.resolve({ ok: false, cause: 'disk full' });
    await r.settle();
    expect(r.controller.getState()).toEqual({ kind: 'not-saved', cause: 'disk full' });
    expect(r.marked).toEqual([]);
    expect(r.store.isDirty).toBe(true);
    expect(r.lines).toEqual(['error save of revision 1 failed: disk full']);
    // A failure that is not a sharing violation is not retried on a timer (section 6).
    expect(r.controller.pending).toBe(false);
    r.advance(600_000);
    expect(r.saves).toHaveLength(1);

    // The next change tries again; the red state stays while that save runs.
    r.change();
    expect(r.controller.getState()).toEqual({ kind: 'not-saved', cause: 'disk full' });
    r.advance(1000);
    expect(r.saves).toHaveLength(2);
    expect(r.controller.getState()).toEqual({ kind: 'not-saved', cause: 'disk full' });
    r.saves[1]!.resolve({ ok: false, cause: 'the disk is read-only' });
    await r.settle();
    expect(r.controller.getState()).toEqual({ kind: 'not-saved', cause: 'the disk is read-only' });

    r.change();
    r.advance(1000);
    r.saves[2]!.resolve();
    await r.settle();
    expect(r.controller.getState()).toEqual({ kind: 'saved' });
    expect(r.marked).toEqual([3]);
    expect(r.states).toEqual(['saving', 'not-saved', 'saved']);
  });

  it('a sharing violation is tried again every five seconds until it saves; the state carries the rescue copy', async () => {
    const r = rig();
    expect(SAVE_RETRY_INTERVAL_MS).toBe(5000);
    r.change();
    r.advance(1000);
    r.saves[0]!.resolve({ ok: false, cause: 'file in use (EBUSY), retrying', retry: true, rescueName: 'Job-20261218T100000Z.json' });
    await r.settle();
    expect(r.controller.getState()).toEqual({ kind: 'not-saved', cause: 'file in use (EBUSY), retrying', retrying: true, rescueName: 'Job-20261218T100000Z.json' });
    // The retry timer is not a pending save: the program counts as idle meanwhile.
    expect(r.controller.pending).toBe(false);
    r.advance(4999);
    expect(r.saves).toHaveLength(1);
    r.advance(1);
    expect(r.saves).toHaveLength(2);
    r.saves[1]!.resolve({ ok: false, cause: 'file in use (EBUSY), retrying', retry: true });
    await r.settle();
    expect(r.controller.getState()).toEqual({ kind: 'not-saved', cause: 'file in use (EBUSY), retrying', retrying: true });
    r.advance(5000);
    expect(r.saves).toHaveLength(3);
    r.saves[2]!.resolve();
    await r.settle();
    expect(r.controller.getState()).toEqual({ kind: 'saved' });
    expect(r.marked).toEqual([1]);
    // Nothing more is tried once it is saved.
    r.advance(60_000);
    expect(r.saves).toHaveLength(3);
  });

  it('a flush after a failure says where the rescue copy is; a change cancels the retry timer in favour of its own save', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.saves[0]!.resolve({ ok: false, cause: 'busy', retry: true, rescueName: 'R.json' });
    await r.settle();
    r.change();
    r.advance(1000);
    expect(r.saves).toHaveLength(2);
    r.saves[1]!.resolve({ ok: false, cause: 'disk full', rescueName: 'R.json' });
    await r.settle();
    // Not a sharing violation: no timer this time.
    r.advance(60_000);
    expect(r.saves).toHaveLength(2);
    const flushed = r.controller.flush();
    expect(r.saves).toHaveLength(3);
    r.saves[2]!.resolve({ ok: false, cause: 'disk full', rescueName: 'R.json' });
    await r.settle();
    await expect(flushed).resolves.toEqual({ saved: false, cause: 'disk full', rescueName: 'R.json' });
  });

  it('dispose cancels the retry timer', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.saves[0]!.resolve({ ok: false, cause: 'busy', retry: true });
    await r.settle();
    r.controller.dispose();
    r.advance(60_000);
    expect(r.saves).toHaveLength(1);
  });

  it('a save that throws or rejects is a failure with the error’s words, never an unhandled error', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.saves[0]!.reject(new Error('Refused: the project was not created or opened in this run of the program, so it is not saved over.'));
    await r.settle();
    expect(r.controller.getState()).toEqual({ kind: 'not-saved', cause: 'Refused: the project was not created or opened in this run of the program, so it is not saved over.' });
    r.change();
    r.advance(1000);
    r.saves[1]!.reject(null);
    await r.settle();
    expect(r.controller.getState()).toEqual({ kind: 'not-saved', cause: 'the program hit a problem' });

    const store = createDocStore(newProjectDoc({ name: 'Job' }, createIdGenerator(), '2026-12-18T10:00:00.000Z'));
    const throwing = createSaveController({
      store,
      getView: () => ({ currentSheetId: null, sheets: {} }),
      save: () => {
        throw new Error('boom');
      },
      setTimer: (fn) => {
        fn();
        return null;
      },
      clearTimer: () => undefined,
    });
    store.dispatch(updateProjectInfo({ jobNumber: 'x' }));
    await r.settle();
    expect(throwing.getState()).toEqual({ kind: 'not-saved', cause: 'boom' });
  });

  it('changes made while a failing save was in flight are tried at once when it ends', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.change();
    r.saves[0]!.resolve({ ok: false, cause: 'file in use by another program' });
    await r.settle();
    expect(r.saves).toHaveLength(2);
    expect(r.job(r.saves[1]!.doc)).toBe('change 2');
    r.saves[1]!.resolve();
    await r.settle();
    expect(r.controller.getState()).toEqual({ kind: 'saved' });
    expect(r.marked).toEqual([2]);
  });
});

describe('flush: before the project is left or the window closes', () => {
  it('resolves at once when everything is on disk', async () => {
    const r = rig();
    await expect(r.controller.flush()).resolves.toEqual({ saved: true });
    expect(r.saves).toHaveLength(0);
    expect(r.liveTimers()).toBe(0);
  });

  it('saves now, without waiting for the second to pass, and resolves when the file holds the current revision', async () => {
    const r = rig();
    r.change();
    r.advance(100);
    const flushed = r.controller.flush();
    expect(r.saves).toHaveLength(1);
    let done = false;
    void flushed.then(() => (done = true));
    await r.settle();
    expect(done).toBe(false);
    r.saves[0]!.resolve();
    await expect(flushed).resolves.toEqual({ saved: true });
    expect(r.marked).toEqual([1]);
    // The debounce timer was cancelled: no second save follows.
    r.advance(10_000);
    expect(r.saves).toHaveLength(1);
  });

  it('during a save of an older document it waits for the save of the newest one', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.change();
    const flushed = r.controller.flush();
    let done = false;
    void flushed.then(() => (done = true));
    r.saves[0]!.resolve();
    await r.settle();
    expect(done).toBe(false);
    expect(r.saves).toHaveLength(2);
    r.saves[1]!.resolve();
    await expect(flushed).resolves.toEqual({ saved: true });
    expect(r.mostInFlight()).toBe(1);
  });

  it('a failure of the older save does not end the flush: the newest document still gets its try', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.change();
    const flushed = r.controller.flush();
    r.saves[0]!.resolve({ ok: false, cause: 'file in use by another program' });
    await r.settle();
    expect(r.saves).toHaveLength(2);
    r.saves[1]!.resolve();
    await expect(flushed).resolves.toEqual({ saved: true });
    expect(r.controller.getState()).toEqual({ kind: 'saved' });
  });

  it('writes a view that changed although the document did not', async () => {
    const r = rig();
    const view = { currentSheetId: null, sheets: { abcdefghjkmn: { zoom: 0.5, cx: 1, cy: 2 } } };
    r.setView(view);
    const flushed = r.controller.flush();
    expect(r.saves).toHaveLength(1);
    expect(r.saves[0]!.view).toBe(view);
    r.saves[0]!.resolve();
    await expect(flushed).resolves.toEqual({ saved: true });
    await expect(r.controller.flush()).resolves.toEqual({ saved: true });
    expect(r.saves).toHaveLength(1);
  });

  it('says so with the cause when the save fails, and tries again on the next flush', async () => {
    const r = rig();
    r.change();
    const first = r.controller.flush();
    r.saves[0]!.resolve({ ok: false, cause: 'disk full' });
    await expect(first).resolves.toEqual({ saved: false, cause: 'disk full' });
    const second = r.controller.flush();
    expect(r.saves).toHaveLength(2);
    r.saves[1]!.resolve();
    await expect(second).resolves.toEqual({ saved: true });
  });

  it('gives up after its time limit, and the save that is still running may end later', async () => {
    const r = rig();
    expect(SAVE_ON_CLOSE_TIMEOUT_MS).toBe(10_000);
    r.change();
    const flushed = r.controller.flush();
    r.advance(9999);
    let done = false;
    void flushed.then(() => (done = true));
    await r.settle();
    expect(done).toBe(false);
    r.advance(1);
    await expect(flushed).resolves.toEqual({ saved: false, cause: 'saving is taking too long' });
    r.saves[0]!.resolve();
    await r.settle();
    expect(r.marked).toEqual([1]);
    expect(r.controller.getState()).toEqual({ kind: 'saved' });
  });

  it('several flushes at once share the saves', async () => {
    const r = rig();
    r.change();
    const a = r.controller.flush();
    const b = r.controller.flush(500);
    expect(r.saves).toHaveLength(1);
    r.saves[0]!.resolve();
    await expect(Promise.all([a, b])).resolves.toEqual([{ saved: true }, { saved: true }]);
    expect(r.saves).toHaveLength(1);
    expect(r.liveTimers()).toBe(0);
  });
});

describe('dispose', () => {
  it('stops following the document and cancels the timer; a save in flight still marks the store', async () => {
    const r = rig();
    r.change();
    r.advance(1000);
    r.change();
    r.controller.dispose();
    r.saves[0]!.resolve();
    await r.settle();
    expect(r.marked).toEqual([1]);
    expect(r.saves).toHaveLength(1); // no further save starts
    r.change();
    r.advance(60_000);
    expect(r.saves).toHaveLength(1);
    await expect(r.controller.flush()).resolves.toMatchObject({ saved: false });

    const idle = rig();
    idle.change();
    idle.controller.dispose();
    idle.advance(60_000);
    expect(idle.saves).toHaveLength(0);
  });
});
