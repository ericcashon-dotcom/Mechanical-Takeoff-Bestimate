/**
 * Asking the page before the window closes (docs/ARCHITECTURE.md sections 6, 12 and 13:
 * `shell.onCloseRequested`).
 *
 * The page cannot be sent to: the preload exposes named functions that the page calls, and
 * nothing that listens. So the page keeps one call open, `wait()`, and main answers it when
 * the window is asked to close. The page then runs its callback (it flushes the save) and
 * tells main what it decided with `answer(id, ...)`.
 *
 *  - No page is waiting (it is still starting, or it has crashed): the window closes at once.
 *  - The page does not answer within `timeoutMs`: the window closes, and that is logged. A
 *    page that hangs must not make the window impossible to close; the page itself gives a
 *    save at most 10 s (section 6).
 *  - The bare slice's page always answers 'close'. 'stay' is carried from the first build
 *    for the question on close, later in Phase 1.
 *
 * Pure logic: no Electron, a timer that tests replace.
 */
import type { CloseAnswer, CloseRequest } from '../shared/ipc';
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
  /** Main: the window is asked to close. Resolves with what to do. Calls while a question is open join it. */
  request(): Promise<CloseAnswer>;
  /** Main: the page is gone (crash, reload, window closed). Its wait is forgotten; an open question ends with 'close'. */
  pageGone(): void;
}

export function createCloseGate(options: CloseGateOptions): CloseGate {
  const { log } = options;
  const timeoutMs = options.timeoutMs ?? CLOSE_ANSWER_TIMEOUT_MS;
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));

  let waiter: ((request: CloseRequest) => void) | null = null;
  let nextId = 1;
  let open: { id: number; promise: Promise<CloseAnswer>; settle(answer: CloseAnswer): void } | null = null;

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

    request() {
      if (open !== null) return open.promise;
      if (waiter === null) return Promise.resolve('close');
      const id = nextId++;
      let settle: (answer: CloseAnswer) => void = () => undefined;
      const promise = new Promise<CloseAnswer>((resolve) => {
        const timer = setTimer(() => {
          log.warn(`the page did not answer the close request within ${String(timeoutMs)} ms: closing the window`);
          settle('close');
        }, timeoutMs);
        settle = (answer) => {
          if (open?.id !== id) return;
          open = null;
          clearTimer(timer);
          resolve(answer);
        };
      });
      open = { id, promise, settle };
      const ask = waiter;
      waiter = null;
      ask({ id });
      return promise;
    },

    pageGone() {
      waiter = null;
      open?.settle('close');
    },
  };
}
