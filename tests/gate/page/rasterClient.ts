/**
 * The page's side of the gate's raster worker: starts workers by name and runs named
 * operations in them (protocol.ts). The name "main" runs the same operation on the page's
 * own thread instead, which is the comparison set-up of [PR Q4].
 */
import type { OpName, Ops } from './protocol';
import { ops as mainThreadOps } from './worker/rasterCore';

interface Running {
  readonly worker: Worker;
  seq: number;
  readonly pending: Map<number, { resolve(value: unknown): void; reject(reason: Error): void }>;
}
const workers = new Map<string, Running>();

export async function startWorker(name: string): Promise<void> {
  const worker = new Worker(new URL('./worker/rasterWorker.ts', import.meta.url), { type: 'module', name });
  const running: Running = { worker, seq: 1, pending: new Map() };
  await new Promise<void>((resolve, reject) => {
    worker.addEventListener('error', (event) => reject(new Error(`worker error: ${event.message}`)));
    worker.addEventListener('message', (event: MessageEvent<unknown>) => {
      const m = event.data as { hello?: string; id?: number; ok?: boolean; result?: unknown; error?: string; targetName?: unknown } | null;
      if (m === null || typeof m !== 'object' || m.targetName !== undefined) return; // pdf.js's own traffic
      if (m.hello !== undefined) {
        resolve();
        return;
      }
      const waiting = m.id === undefined ? undefined : running.pending.get(m.id);
      if (waiting === undefined || m.id === undefined) return;
      running.pending.delete(m.id);
      if (m.ok === true) waiting.resolve(m.result);
      else waiting.reject(new Error(m.error ?? 'the worker failed'));
    });
  });
  workers.set(name, running);
}

export function stopWorker(name: string): void {
  workers.get(name)?.worker.terminate();
  workers.delete(name);
}

function send(where: string, op: string, args: unknown): Promise<unknown> {
  const running = workers.get(where);
  if (running === undefined) return Promise.reject(new Error(`no worker named ${where}`));
  return new Promise((resolve, reject) => {
    const id = running.seq++;
    running.pending.set(id, { resolve, reject });
    running.worker.postMessage({ id, op, args });
  });
}

export function call<K extends OpName>(where: string, op: K, args: Ops[K][0]): Promise<Ops[K][1]> {
  if (where === 'main') return mainThreadOps[op](args);
  return send(where, op, args) as Promise<Ops[K][1]>;
}

export function pyramidTile(where: string, level: number, col: number, row: number): Promise<Blob> {
  return send(where, 'pyramidTile', { level, col, row }) as Promise<Blob>;
}
