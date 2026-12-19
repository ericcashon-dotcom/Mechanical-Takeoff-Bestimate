/**
 * Asking the page before the window closes (docs/ARCHITECTURE.md sections 6, 12 and 13:
 * `shell.onCloseRequested`).
 *
 * The page cannot be sent to: the preload exposes named functions that the page calls, and
 * nothing that listens. So the page keeps one call open, `wait()`, and main answers it when
 * the window is asked to close. The page then runs its callback (it flushes the save, and
 * may ask the user) and tells main what it decided with `answer(id, ...)`.
 *
 *  - No page is waiting (it is still starting, or it has crashed): the window closes at once.
 *  - The page does not answer within `timeoutMs`: the window closes, and that is logged. A
 *    page that hangs must not make the window impossible to close; the page itself gives a
 *    save at most 10 s (section 6).
 *  - The page says it is asking the user (`asking(id)`; section 6, "Try again / Close
 *    anyway / Stay"): from then on main waits for the answer without a time limit. A person
 *    deciding is not a hung page, and closing under them would throw away the work the
 *    question is about. If the page goes away meanwhile (`pageGone`), the window closes.
 *  - 'stay' keeps the window open.
 *
 * The reason travels with the request: `session-end` (Windows is logging off or shutting
 * down, section 13) tells the page to flush and answer without asking anybody.
 *
 * Pure logic: no Electron, a timer that tests replace.
 */
import type { CloseAnswer, CloseReason, CloseRequest } from '../shared/ipc';
import { Refused } from './errors';
import type { Logger } from './log';

/** How long main waits for the page's answer before it closes the window anyway (provisional). */
export const CLOSE_ANSWER_TIMEOUT_MS = 15_000;

export interface CloseGateOptions {
  readonly log: Logger;
  readonly timeoutMs?: number;
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
}

export interface CloseGate {
  /** The page: resolves when the window is asked to close; null when a newer wait took its place. */
  wait(): Promise<CloseRequest>;
  /** The page: what its callback decided for the request `id`. */
  answer(id: number, answer: CloseAnswer): void;
  /** The page: it is asking the user about the request `id`; main waits without a time limit. */
  asking(id: number): void;
  /**
   * Main: the window is asked to close. Resolves with what to do. Calls while a question is
   * open join it (a session end that arrives while the user is being asked does not wait
   * for them: see `request`'s note in the code).
   */
  request(reason?: CloseReason): Promise<CloseAnswer>;
  /** Main: the page is gone (crash, reload, window closed). Its wait is forgotten; an open question ends with 'close'. */
  pageGone(): void;
  /** True while a close request is open (the page is flushing or asking). */
  readonly busy: boolean;
}

export function createCloseGate(options: CloseGateOptions): CloseGate {
  const { log } = options;
  const timeoutMs = options.timeoutMs ?? CLOSE_ANSWER_TIMEOUT_MS;
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));

  let waiter: ((request: CloseRequest) => void) | null = null;
  let nextId = 1;
  let open: {
    id: number;
    reason: CloseReason;
    promise: Promise<CloseAnswer>;
    settle(answer: CloseAnswer): void;
    stopTimer(): void;
  } | null = null;

  return {
    wait() {
      // One page, one wait. A second one replaces the first, which learns that nothing is coming.
      waiter?.(null);
      return new Promise<CloseRequest>((resolve) => {
        waiter = resolve;
      });
    },

    answer(id, answer) {
      const current = open;
      if (current?.id !== id) throw new Refused('there is no close request with this id');
      current.settle(answer);
    },

    asking(id) {
      const current = open;
      if (current?.id !== id) throw new Refused('there is no close request with this id');
      if (current.reason === 'session-end') throw new Refused('a session end is never answered with a question');
      current.stopTimer();
      log.info('the page is asking the user before the window closes');
    },

    request(reason = 'close') {
      if (open !== null) {
        // Windows is ending the session while the user is being asked: the question cannot
        // hold up a shut-down. The page has flushed already (it asks only after a flush);
        // the work that is not saved is in the rescue copy (section 6). Close.
        if (reason === 'session-end' && open.reason !== 'session-end') {
          log.warn('the session is ending while the user is being asked about unsaved changes: closing the window');
          open.settle('close');
          return Promise.resolve('close');
        }
        return open.promise;
      }
      if (waiter === null) return Promise.resolve('close');
      const id = nextId++;
      let settle: (answer: CloseAnswer) => void = () => undefined;
      let timer: unknown = null;
      const promise = new Promise<CloseAnswer>((resolve) => {
        timer = setTimer(() => {
          timer = null;
          log.warn(`the page did not answer the close request within ${String(timeoutMs)} ms: closing the window`);
          settle('close');
        }, timeoutMs);
        settle = (answer) => {
          if (open?.id !== id) return;
          open = null;
          if (timer !== null) clearTimer(timer);
          timer = null;
          resolve(answer);
        };
      });
      const stopTimer = (): void => {
        if (timer !== null) clearTimer(timer);
        timer = null;
      };
      open = { id, reason, promise, settle, stopTimer };
      const ask = waiter;
      waiter = null;
      ask({ id, reason });
      return promise;
    },

    pageGone() {
      waiter = null;
      open?.settle('close');
    },

    get busy() {
      return open !== null;
    },
  };
}
