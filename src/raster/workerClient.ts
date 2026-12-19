/**
 * The page's side of the raster worker (docs/ARCHITECTURE.md 8.2, 8.11 Q6): starts the one
 * worker when it is first needed, sends it requests, and ends it when a request does not
 * answer in time. A worker that was ended is started again by the next request.
 *
 * A timeout is the only detector for a hang: with its parse-worker script missing,
 * `getDocument` waits for ever and reports nothing [PR Q1].
 */
import { PDFJS_VERSION } from './constants';
import type { WorkerErrorInfo, WorkerErrorKind, WorkerHello, WorkerOpName, WorkerOps, WorkerRequest, WorkerResponse } from './worker/protocol';

/** A request did not answer within its time; the worker was ended. */
export class WorkerTimeout extends Error {
  override name = 'WorkerTimeout';
  constructor(readonly op: string) {
    super(`the raster worker did not answer "${op}" in time`);
  }
}

/** The worker answered with an error, or could not run at all. */
export class WorkerFailure extends Error {
  override name = 'WorkerFailure';
  constructor(
    readonly kind: WorkerErrorKind,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

interface Pending {
  readonly op: string;
  resolve(value: unknown): void;
  reject(reason: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface Running {
  readonly worker: Worker;
  readonly ready: Promise<void>;
  readonly pending: Map<number, Pending>;
  dead: boolean;
}

export class WorkerClient {
  #running: Running | null = null;
  #seq = 1;
  readonly #make: () => Worker;

  constructor(make: () => Worker) {
    this.#make = make;
  }

  #start(): Running {
    const worker = this.#make();
    let hello: (() => void) | null = null;
    let refuse: ((reason: Error) => void) | null = null;
    const ready = new Promise<void>((resolve, reject) => {
      hello = resolve;
      refuse = reject;
    });
    // Nobody may be waiting on `ready` when it fails; the requests carry the error.
    ready.catch(() => undefined);
    const running: Running = { worker, ready, pending: new Map(), dead: false };
    worker.addEventListener('message', (event: MessageEvent<unknown>) => {
      const m = event.data as (Partial<WorkerHello> & Partial<WorkerResponse> & { targetName?: unknown }) | null;
      if (m === null || typeof m !== 'object' || m.targetName !== undefined) return; // pdf.js's own traffic
      if (m.hello === 'ptk-raster') {
        if (m.pdfjsVersion === PDFJS_VERSION) hello?.();
        else this.#end(running, new WorkerFailure('failed', 'The program files do not belong together', `the raster worker carries pdf.js ${String(m.pdfjsVersion)}, expected ${PDFJS_VERSION}`));
        return;
      }
      if (typeof m.id !== 'number') return;
      const waiting = running.pending.get(m.id);
      if (waiting === undefined) return;
      running.pending.delete(m.id);
      clearTimeout(waiting.timer);
      const response = m as WorkerResponse;
      if (response.ok) waiting.resolve(response.result);
      else {
        const error: WorkerErrorInfo = response.error;
        waiting.reject(new WorkerFailure(error.kind, error.message, error.detail));
      }
    });
    worker.addEventListener('error', (event) => {
      event.preventDefault();
      this.#end(running, new WorkerFailure('failed', 'The part of the program that draws drawings stopped', event.message));
    });
    worker.addEventListener('messageerror', () => {
      this.#end(running, new WorkerFailure('failed', 'The part of the program that draws drawings stopped', 'a message could not be read'));
    });
    this.#fail = (reason) => refuse?.(reason);
    this.#running = running;
    return running;
  }

  #fail: (reason: Error) => void = () => undefined;

  /** Ends a worker: every request it still owes is rejected with `reason`. */
  #end(running: Running, reason: Error): void {
    if (running.dead) return;
    running.dead = true;
    running.worker.terminate();
    if (this.#running === running) {
      this.#running = null;
      this.#fail(reason);
    }
    for (const waiting of running.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(reason);
    }
    running.pending.clear();
  }

  /**
   * Runs one operation in the worker. Rejects with `WorkerTimeout` when no answer came
   * within `timeoutMs` (the worker is then ended, and with it whatever document it had
   * open), or with `WorkerFailure` when the worker answered with an error.
   */
  request<K extends WorkerOpName>(op: K, args: WorkerOps[K][0], timeoutMs: number, transfer: Transferable[] = []): Promise<WorkerOps[K][1]> {
    let running: Running;
    try {
      running = this.#running ?? this.#start();
    } catch (err) {
      return Promise.reject(new WorkerFailure('failed', 'The part of the program that draws drawings could not be started', String(err)));
    }
    return new Promise<WorkerOps[K][1]>((resolve, reject) => {
      const id = this.#seq++;
      // The time runs from the request, also while the worker is still starting.
      const timer = setTimeout(() => this.#end(running, new WorkerTimeout(op)), timeoutMs);
      running.pending.set(id, { op, resolve: resolve, reject, timer });
      running.ready.then(
        () => {
          if (running.dead) return;
          const request: WorkerRequest = { id, op, args };
          try {
            running.worker.postMessage(request, transfer);
          } catch (err) {
            running.pending.delete(id);
            clearTimeout(timer);
            reject(new WorkerFailure('failed', 'A request could not be sent to the part of the program that draws drawings', String(err)));
          }
        },
        () => undefined, // #end has rejected the request already
      );
    });
  }

  /** Ends the worker, if one is running. */
  dispose(): void {
    if (this.#running !== null) this.#end(this.#running, new WorkerFailure('failed', 'The raster service was closed'));
  }
}
