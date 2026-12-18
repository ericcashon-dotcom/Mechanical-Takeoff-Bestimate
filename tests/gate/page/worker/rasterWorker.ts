/**
 * Entry module of the gate's raster worker: a dedicated module worker that hosts the whole
 * pdf.js display layer (docs/ARCHITECTURE.md 8.2). `rasterCore` imports the warning capture
 * before pdf.js.
 *
 * Protocol: { id, op, args } -> { id, ok: true, result } | { id, ok: false, error }.
 * `op` is the name of an operation of protocol.ts, or "pyramidTile". Messages that carry
 * `targetName` belong to pdf.js and are ignored here.
 */
import { ops, pyramidTile } from './rasterCore';

interface Request {
  readonly id: number;
  readonly op: string;
  readonly args: unknown;
  readonly targetName?: unknown;
}

const post = (message: unknown): void => {
  (self as unknown as { postMessage(m: unknown): void }).postMessage(message);
};

// One operation at a time, in the order asked: the next starts when the one before has answered.
let queue: Promise<void> = Promise.resolve();

self.addEventListener('message', (event: MessageEvent<unknown>) => {
  const m = event.data as Request | null;
  if (m === null || typeof m !== 'object' || m.targetName !== undefined || typeof m.op !== 'string') return;
  queue = queue.then(async () => {
    try {
      let result: unknown;
      if (m.op === 'pyramidTile') {
        const a = m.args as { level: number; col: number; row: number };
        result = pyramidTile(a.level, a.col, a.row);
      } else {
        const fn = (ops as Record<string, ((args: unknown) => Promise<unknown>) | undefined>)[m.op];
        if (fn === undefined) throw new Error(`unknown operation ${m.op}`);
        result = await fn(m.args);
      }
      post({ id: m.id, ok: true, result });
    } catch (err) {
      post({ id: m.id, ok: false, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
    }
  });
});
post({ hello: 'raster-worker' });
