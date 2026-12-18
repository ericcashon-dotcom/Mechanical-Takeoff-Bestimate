/**
 * Entry module of the raster worker: ONE dedicated module worker that hosts the whole
 * pdf.js display layer (docs/ARCHITECTURE.md 8.2). The warning capture is its first import,
 * so that it is installed before pdf.js is evaluated (8.10).
 *
 * Protocol (protocol.ts): { id, op, args } -> { id, ok: true, result } | { id, ok: false,
 * error }. One request at a time, in the order asked: the next starts when the one before
 * has answered. Messages that carry `targetName` belong to pdf.js and are ignored here.
 */
import './capture';
// (The capture above has to be evaluated before pdf.js: keep it the first import.)
import { pdfjs } from './pdf';
import { beginSheet, closeDocument, finishUpper, importPage, level3Blocks, openSource, renderBlock } from './pipeline';
import { RasterWorkerError } from './protocol';
import type { EncodedTile, WorkerErrorInfo, WorkerHello, WorkerOpName, WorkerOps, WorkerRequest, WorkerResponse } from './protocol';
import { selfTest } from './selfTest';

const post = (message: WorkerResponse | WorkerHello, transfer: Transferable[] = []): void => {
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(message, transfer);
};

const handlers: { [K in WorkerOpName]: (args: WorkerOps[K][0]) => Promise<WorkerOps[K][1]> } = {
  selfTest: () => selfTest(),
  open: (a) => openSource(a.source),
  importPage: (a) => importPage(a.pageIndex),
  beginSheet: (a) => beginSheet(a),
  renderBlock: (a) => renderBlock(a.blockIndex),
  level3Blocks: () => Promise.resolve(level3Blocks()),
  finishUpper: (a) => finishUpper(a.missing),
  close: () => closeDocument(),
};

/** The buffers of a result that are handed over instead of copied. */
function transferables(result: unknown): Transferable[] {
  const out: Transferable[] = [];
  const r = result as { thumbnail?: unknown; tiles?: readonly EncodedTile[]; overviewTiles?: readonly EncodedTile[] } | null;
  if (r === null || typeof r !== 'object') return out;
  if (r.thumbnail instanceof ArrayBuffer) out.push(r.thumbnail);
  for (const tile of [...(r.tiles ?? []), ...(r.overviewTiles ?? [])]) out.push(tile.bytes);
  return out;
}

function errorInfo(err: unknown): WorkerErrorInfo {
  if (err instanceof RasterWorkerError) return { kind: err.kind, message: err.message, ...(err.detail !== undefined ? { detail: err.detail } : {}) };
  if (err instanceof Error) return { kind: 'failed', message: err.message, detail: `${err.name}: ${err.message}\n${err.stack ?? ''}` };
  return { kind: 'failed', message: String(err) };
}

let queue: Promise<void> = Promise.resolve();

self.addEventListener('message', (event: MessageEvent<unknown>) => {
  const m = event.data as (WorkerRequest & { targetName?: unknown }) | null;
  if (m === null || typeof m !== 'object' || m.targetName !== undefined || typeof m.op !== 'string' || typeof m.id !== 'number') return;
  queue = queue.then(async () => {
    try {
      const handler = (handlers as Record<string, ((args: unknown) => Promise<unknown>) | undefined>)[m.op];
      if (handler === undefined) throw new Error(`unknown operation ${m.op}`);
      const result = await handler(m.args);
      post({ id: m.id, ok: true, result }, transferables(result));
    } catch (err) {
      post({ id: m.id, ok: false, error: errorInfo(err) });
    }
  });
});

post({ hello: 'ptk-raster', pdfjsVersion: pdfjs.version });
