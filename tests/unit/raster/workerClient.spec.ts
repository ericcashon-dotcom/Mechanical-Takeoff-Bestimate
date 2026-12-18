/**
 * The page's side of the raster worker (docs/ARCHITECTURE.md 8.2, 8.11 Q6), against a
 * worker of the test's own: one worker, started when first needed; a request that is not
 * answered in time ends the worker ("not responding") and the next request starts a new
 * one; an error answer carries its kind.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFJS_VERSION } from '../../../src/raster/constants';
import { WorkerClient, WorkerFailure, WorkerTimeout } from '../../../src/raster/workerClient';

class FakeWorker extends EventTarget {
  readonly posted: { id: number; op: string; args: unknown }[] = [];
  terminated = false;
  postMessage(message: { id: number; op: string; args: unknown }): void {
    this.posted.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  say(data: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
  hello(version: string = PDFJS_VERSION): void {
    this.say({ hello: 'ptk-raster', pdfjsVersion: version });
  }
}

function setUp(): { client: WorkerClient; workers: FakeWorker[] } {
  const workers: FakeWorker[] = [];
  const client = new WorkerClient(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
  return { client, workers };
}

/** Lets every promise callback that is ready run (fake timers leave promises alone). */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the worker client', () => {
  it('starts no worker until it is needed, and sends nothing before the worker has said hello', async () => {
    const { client, workers } = setUp();
    expect(workers).toHaveLength(0);
    const answer = client.request('close', undefined, 60_000);
    expect(workers).toHaveLength(1);
    await settle();
    expect(workers[0]?.posted).toEqual([]);
    workers[0]?.hello();
    await settle();
    expect(workers[0]?.posted).toEqual([{ id: 1, op: 'close', args: undefined }]);
    workers[0]?.say({ id: 1, ok: true, result: true });
    await expect(answer).resolves.toBe(true);
    // The same worker serves the next request.
    const second = client.request('level3Blocks', undefined, 60_000);
    await settle();
    expect(workers).toHaveLength(1);
    workers[0]?.say({ id: 2, ok: true, result: [0, 1] });
    await expect(second).resolves.toEqual([0, 1]);
  });

  it('gives each answer to its own request, and ignores pdf.js\'s traffic and unknown ids', async () => {
    const { client, workers } = setUp();
    const a = client.request('renderBlock', { blockIndex: 0 }, 60_000);
    const b = client.request('renderBlock', { blockIndex: 1 }, 60_000);
    workers[0]?.hello();
    await settle();
    workers[0]?.say({ targetName: 'main', sourceName: 'worker', id: 1, ok: true, result: 'pdf.js' });
    workers[0]?.say({ id: 99, ok: true, result: 'nobody asked' });
    workers[0]?.say(null);
    workers[0]?.say({ id: 2, ok: true, result: 'B' });
    workers[0]?.say({ id: 1, ok: true, result: 'A' });
    await expect(a).resolves.toBe('A');
    await expect(b).resolves.toBe('B');
  });

  it('an error answer rejects with its kind, message and detail; the worker lives on', async () => {
    const { client, workers } = setUp();
    const answer = client.request('open', { source: { kind: 'url', url: 'ptk://x' } }, 60_000);
    workers[0]?.hello();
    await settle();
    workers[0]?.say({ id: 1, ok: false, error: { kind: 'password', message: 'The PDF is locked with a password', detail: 'PasswordException: No password given' } });
    const error = await answer.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkerFailure);
    expect(error).toMatchObject({ kind: 'password', message: 'The PDF is locked with a password', detail: 'PasswordException: No password given' });
    expect(workers[0]?.terminated).toBe(false);
  });

  it('Q6: no answer within the time ends the worker; every request it owed is rejected, and the next request starts a new worker', async () => {
    const { client, workers } = setUp();
    const stuck = client.request('open', { source: { kind: 'url', url: 'ptk://x' } }, 60_000);
    const behind = client.request('importPage', { pageIndex: 0 }, 120_000);
    const errors: unknown[] = [];
    stuck.catch((e: unknown) => errors.push(e));
    behind.catch((e: unknown) => errors.push(e));
    workers[0]?.hello();
    await settle();
    vi.advanceTimersByTime(59_999);
    await settle();
    expect(workers[0]?.terminated).toBe(false);
    expect(errors).toEqual([]);
    vi.advanceTimersByTime(1);
    await settle();
    expect(workers[0]?.terminated).toBe(true);
    expect(errors).toHaveLength(2);
    for (const e of errors) expect(e).toBeInstanceOf(WorkerTimeout);
    expect((errors[0] as WorkerTimeout).op).toBe('open');

    const again = client.request('close', undefined, 60_000);
    expect(workers).toHaveLength(2);
    workers[1]?.hello();
    await settle();
    workers[1]?.say({ id: workers[1].posted[0]?.id, ok: true, result: true });
    await expect(again).resolves.toBe(true);
    // A late answer of the worker that was ended changes nothing.
    workers[0]?.say({ id: 1, ok: true, result: 'late' });
  });

  it('the time runs from the request, also while the worker is still starting (a worker script that never loads)', async () => {
    const { client, workers } = setUp();
    const answer = client.request('selfTest', undefined, 1000).catch((e: unknown) => e);
    vi.advanceTimersByTime(1000);
    expect(await answer).toBeInstanceOf(WorkerTimeout);
    expect(workers[0]?.terminated).toBe(true);
    expect(workers[0]?.posted).toEqual([]);
  });

  it('a worker that carries another pdf.js is refused: the program files do not belong together', async () => {
    const { client, workers } = setUp();
    const answer = client.request('selfTest', undefined, 60_000).catch((e: unknown) => e);
    workers[0]?.hello('6.5.439');
    const error = await answer;
    expect(error).toBeInstanceOf(WorkerFailure);
    expect(error).toMatchObject({ kind: 'failed', message: 'The program files do not belong together' });
    expect((error as WorkerFailure).detail).toContain('6.5.439');
    expect(workers[0]?.terminated).toBe(true);
    expect(workers[0]?.posted).toEqual([]);
  });

  it('a worker that stops with an error rejects what it owed, and is replaced by the next request', async () => {
    const { client, workers } = setUp();
    const answer = client.request('beginSheet', {} as never, 60_000).catch((e: unknown) => e);
    workers[0]?.hello();
    await settle();
    workers[0]?.dispatchEvent(Object.assign(new Event('error', { cancelable: true }), { message: 'Uncaught RangeError: out of memory' }));
    const error = await answer;
    expect(error).toBeInstanceOf(WorkerFailure);
    expect(error).toMatchObject({ kind: 'failed', detail: 'Uncaught RangeError: out of memory' });
    expect(workers[0]?.terminated).toBe(true);
    void client.request('close', undefined, 60_000).catch(() => undefined);
    expect(workers).toHaveLength(2);
  });

  it('a worker that cannot be made rejects the request instead of throwing', async () => {
    const client = new WorkerClient(() => {
      throw new Error('no workers here');
    });
    const error = await client.request('close', undefined, 1000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkerFailure);
    expect((error as WorkerFailure).detail).toContain('no workers here');
  });

  it('dispose ends the worker and rejects what is pending', async () => {
    const { client, workers } = setUp();
    const answer = client.request('close', undefined, 60_000).catch((e: unknown) => e);
    workers[0]?.hello();
    await settle();
    client.dispose();
    expect(await answer).toBeInstanceOf(WorkerFailure);
    expect(workers[0]?.terminated).toBe(true);
    client.dispose();
  });
});
