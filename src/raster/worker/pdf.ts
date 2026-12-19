/**
 * pdf.js inside the raster worker: the set-up of docs/ARCHITECTURE.md 8.10. Promoted from
 * the Stage 1a gate (tests/gate/page/worker/rasterCore.ts), where exactly this ran inside
 * the pinned Electron under the program's Content-Security-Policy: the two factories, the
 * ranged reads over ptk://, the nested parse worker with its `ptkReady` handshake.
 *
 * Only the display layer is used: no annotation layer, no scripting, no XFA.
 */
import { addWarning } from './capture';
// (The capture above has to be evaluated before pdf.js: keep it the first import.)
// eslint-disable-next-line boundaries/imports -- pdf.js is the raster worker's renderer (8.2); the rule's package list does not name it yet
import * as pdfjs from 'pdfjs-dist';
// eslint-disable-next-line boundaries/imports -- types of the same package
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
// eslint-disable-next-line boundaries/imports -- types of the same package
import type { DocumentInitParameters } from 'pdfjs-dist/types/src/display/api';
import { pdfDocumentOptions } from './pdfOptions';
import { RasterWorkerError } from './protocol';
import type { SourceRef } from './protocol';

export { pdfjs };
export type { PDFDocumentProxy, PDFPageProxy };

export type Ctx = OffscreenCanvasRenderingContext2D;

const origin = self.location.origin;

function context2d(canvas: OffscreenCanvas, options?: CanvasRenderingContext2DSettings): Ctx {
  const ctx = canvas.getContext('2d', options);
  if (ctx === null) throw new Error('no 2D context');
  return ctx;
}

/** The CanvasFactory of 8.10: OffscreenCanvas, `willReadFrequently: true`. These are pdf.js's own canvases. */
class OffscreenCanvasFactory {
  create(width: number, height: number): { canvas: OffscreenCanvas | null; context: Ctx | null } {
    if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: context2d(canvas, { willReadFrequently: true }) };
  }
  reset(cc: { canvas: OffscreenCanvas | null }, width: number, height: number): void {
    if (cc.canvas === null) throw new Error('Canvas is not specified');
    if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
    cc.canvas.width = width;
    cc.canvas.height = height;
  }
  destroy(cc: { canvas: OffscreenCanvas | null; context: Ctx | null }): void {
    if (cc.canvas === null) throw new Error('Canvas is not specified');
    cc.canvas.width = cc.canvas.height = 0;
    cc.canvas = null;
    cc.context = null;
  }
  getNoAlphaContext(canvas: OffscreenCanvas): Ctx {
    return context2d(canvas, { alpha: false, willReadFrequently: true });
  }
}

/** The FilterFactory of 8.10: there are no SVG filters without a DOM, so every filter is 'none'. */
class NullFilterFactory {
  addFilter(): string {
    return 'none';
  }
  addHCMFilter(): string {
    return 'none';
  }
  addAlphaFilter(): string {
    return 'none';
  }
  addLuminosityFilter(): string {
    return 'none';
  }
  addKnockoutFilter(): string {
    return 'none';
  }
  addHighlightHCMFilter(): string {
    return 'none';
  }
  addSelectionHCMFilter(): string {
    return 'none';
  }
  addSelectionFilter(): string {
    return 'none';
  }
  createSelectionStyle(): null {
    return null;
  }
  destroy(): void {
    // nothing to release
  }
}

/**
 * Starts the nested parse worker and waits until pdf.js is listening in it. Its warnings
 * are added to this thread's capture with the prefix "[parse]".
 */
async function startParseWorker(): Promise<Worker> {
  const worker = new Worker(new URL('./parseWorker.ts', import.meta.url), { type: 'module', name: 'ptk-parse' });
  try {
    await new Promise<void>((resolve, reject) => {
      worker.addEventListener('error', (event) => reject(new Error(`the parse worker failed to start: ${event.message}`)));
      worker.addEventListener('message', (event: MessageEvent<unknown>) => {
        const data = event.data as { ptkWarning?: string; ptkReady?: boolean; error?: string } | null;
        if (typeof data?.ptkWarning === 'string') addWarning(`[parse] ${data.ptkWarning}`);
        if (data?.ptkReady === true) resolve();
        if (data?.ptkReady === false) reject(new Error(`the parse worker could not import pdf.worker.mjs: ${data.error ?? ''}`));
      });
    });
  } catch (err) {
    worker.terminate();
    throw err;
  }
  return worker;
}

const FIRST_CHUNK = 65536;

/** The range transport of 8.10: every read is a ranged fetch of the source's address. */
class PtkRangeTransport extends pdfjs.PDFDataRangeTransport {
  readonly failures: string[] = [];
  readonly #url: string;

  constructor(url: string, fileBytes: number, first: Uint8Array) {
    super(fileBytes, first);
    this.#url = url;
  }

  override requestDataRange(begin: number, end: number): void {
    fetch(this.#url, { headers: { Range: `bytes=${String(begin)}-${String(end - 1)}` } })
      .then(async (response) => {
        if (response.status !== 206) throw new Error(`status ${String(response.status)} for bytes ${String(begin)}-${String(end - 1)}`);
        this.onDataRange(begin, new Uint8Array(await response.arrayBuffer()));
      })
      .catch((err: unknown) => {
        // pdf.js then waits for the range for ever; the request's timeout ends it (8.11 Q6).
        this.failures.push(String(err));
        console.warn(`Warning: a ranged read of the drawing file failed: ${String(err)}`);
      });
  }
}

async function makeTransport(url: string): Promise<PtkRangeTransport> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { Range: `bytes=0-${String(FIRST_CHUNK - 1)}` } });
  } catch (err) {
    throw new RasterWorkerError('failed', 'The drawing file could not be read', String(err));
  }
  if (response.status === 404) throw new RasterWorkerError('source-missing', 'The drawing file is not in the project folder');
  // An empty file cannot satisfy any range: it is not a PDF.
  if (response.status === 416) throw new RasterWorkerError('damaged', 'The drawing file is empty');
  if (response.status !== 206) throw new RasterWorkerError('failed', 'The drawing file could not be read', `the first ranged read answered ${String(response.status)}`);
  const total = /\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')?.[1];
  if (total === undefined) throw new RasterWorkerError('failed', 'The drawing file could not be read', 'the ranged read carried no Content-Range');
  return new PtkRangeTransport(url, Number(total), new Uint8Array(await response.arrayBuffer()));
}

export interface OpenDocument {
  readonly doc: PDFDocumentProxy;
  close(): Promise<void>;
}

function describeError(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/**
 * Opens a document with the options of 8.10. A user password is never asked for: the file
 * is refused (8.9). The errors pdf.js raises for a locked or a damaged file are turned into
 * their kinds here, by name, so that an upgrade that starts "repairing" damaged files shows
 * up in the import tests (8.11 Q10).
 */
export async function openDocument(source: SourceRef): Promise<OpenDocument> {
  const nested = await startParseWorker();
  let task: ReturnType<typeof pdfjs.getDocument> | null = null;
  let worker: pdfjs.PDFWorker | null = null;
  try {
    const parameters: DocumentInitParameters & { isEvalSupported: boolean } = { ...pdfDocumentOptions(origin) };
    if (source.kind === 'url') parameters.range = await makeTransport(source.url);
    else parameters.data = new Uint8Array(source.data);
    // The typings give `port` as null only; the code takes a Worker.
    worker = new pdfjs.PDFWorker({ port: nested as unknown as null });
    parameters.worker = worker;
    parameters.ownerDocument = self as unknown as HTMLDocument;
    parameters.CanvasFactory = OffscreenCanvasFactory;
    parameters.FilterFactory = NullFilterFactory;
    task = pdfjs.getDocument(parameters);
    const doc = await task.promise;
    const opened = task;
    const pdfWorker = worker;
    return {
      doc,
      close: async () => {
        try {
          await opened.destroy();
          pdfWorker.destroy();
        } finally {
          nested.terminate();
        }
      },
    };
  } catch (err) {
    await task?.destroy().catch(() => undefined);
    try {
      worker?.destroy();
    } catch {
      // the parse worker is terminated below in any case
    }
    nested.terminate();
    if (err instanceof RasterWorkerError) throw err;
    const name = err instanceof Error ? err.name : '';
    if (name === 'PasswordException') throw new RasterWorkerError('password', 'The PDF is locked with a password', describeError(err));
    if (name === 'InvalidPDFException') throw new RasterWorkerError('damaged', 'The file is damaged or is not a PDF', describeError(err));
    throw new RasterWorkerError('failed', err instanceof Error ? err.message : String(err), describeError(err));
  }
}
