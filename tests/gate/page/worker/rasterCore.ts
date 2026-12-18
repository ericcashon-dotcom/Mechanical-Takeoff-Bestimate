/**
 * The gate's rasterizer: pdf.js 6.5.438 set up the way docs/ARCHITECTURE.md 8.10 says, and
 * the operations the Stage 1a gate measures (protocol.ts). It runs unchanged inside the
 * raster worker and, for the comparison of [PR Q4], on the page's main thread.
 *
 * GATE CODE, not the product's raster service: `src/raster` is written in Stage 1b. What a
 * later engineer can take from here is the set-up that was shown to work inside the pinned
 * Electron: `documentParameters`, the two factories, the range transport and the parse
 * worker handshake.
 *
 * The method is the raster spike's (spikes/pdf-raster/web/raster-core.mjs, lib/bodies.cjs
 * and the exp/q*.cjs scripts named at each operation), with two differences the program's
 * policy forces: no code is sent to a worker as text, and utif2 is a module import.
 */
import { addWarning, takeWarnings } from './capture';
// (The capture above has to be evaluated before pdf.js: keep it the first import.)
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { DocumentInitParameters } from 'pdfjs-dist/types/src/display/api';
import * as UTIF from 'utif2';
import addWasmUrl from '../add.wasm?url';
import type { DecodeProbe, FetchProbe, GreyWindow, ImagePage, OpenArgs, Ops, SourceStats, TileStats } from '../protocol';
import { probeEval } from './evalProbe';
import type { EvalProbe } from './evalProbe';

export const isWorker = typeof document === 'undefined';
const origin = self.location.origin;
const TILE = 512;

const violations: string[] = [];
self.addEventListener('securitypolicyviolation', (event) => {
  violations.push(`${event.effectiveDirective} ${event.blockedURI}`);
});

// ---- canvases ------------------------------------------------------------------------------

type Ctx = OffscreenCanvasRenderingContext2D;

function context(canvas: OffscreenCanvas, options?: CanvasRenderingContext2DSettings): Ctx {
  const ctx = canvas.getContext('2d', options);
  if (ctx === null) throw new Error('no 2D context');
  return ctx;
}
function release(canvas: OffscreenCanvas | null): void {
  if (canvas !== null) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** The CanvasFactory of 8.10: OffscreenCanvas, `willReadFrequently: true`. */
class OffscreenCanvasFactory {
  create(width: number, height: number): { canvas: OffscreenCanvas | null; context: Ctx | null } {
    if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: context(canvas, { willReadFrequently: true }) };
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
    return context(canvas, { alpha: false, willReadFrequently: true });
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

// ---- the parse worker ----------------------------------------------------------------------

/**
 * Starts the nested parse worker and waits until pdf.js is listening in it. Its warnings
 * are added to this thread's capture with the prefix "[parse]".
 */
async function startParseWorker(): Promise<Worker> {
  const worker = new Worker(new URL('./parseWorker.ts', import.meta.url), { type: 'module', name: 'ptk-parse' });
  await new Promise<void>((resolve, reject) => {
    worker.addEventListener('error', (event) => reject(new Error(`the parse worker failed to start: ${event.message}`)));
    worker.addEventListener('message', (event: MessageEvent<unknown>) => {
      const data = event.data as { ptkWarning?: string; ptkReady?: boolean; error?: string } | null;
      if (typeof data?.ptkWarning === 'string') addWarning(`[parse] ${data.ptkWarning}`);
      if (data?.ptkReady === true) resolve();
      if (data?.ptkReady === false) reject(new Error(`the parse worker could not import pdf.worker.mjs: ${data.error ?? ''}`));
    });
  });
  return worker;
}

async function nestedEvalProbe(): Promise<EvalProbe> {
  const worker = await startParseWorker();
  try {
    return await new Promise<EvalProbe>((resolve) => {
      worker.addEventListener('message', (event: MessageEvent<unknown>) => {
        const data = event.data as { ptkProbeResult?: EvalProbe } | null;
        if (data?.ptkProbeResult !== undefined) resolve(data.ptkProbeResult);
      });
      worker.postMessage({ ptkProbe: 'eval' });
    });
  } finally {
    worker.terminate();
  }
}

// ---- opening a document --------------------------------------------------------------------

const FIRST_CHUNK = 65536;

/** The range transport of 8.10: every read is a ranged fetch of the ptk:// address. */
class PtkRangeTransport extends pdfjs.PDFDataRangeTransport {
  calls = 0;
  bytesRead: number;
  readonly failures: string[] = [];
  readonly #url: string;
  readonly fileBytes: number;

  constructor(url: string, fileBytes: number, first: Uint8Array) {
    super(fileBytes, first);
    this.#url = url;
    this.fileBytes = fileBytes;
    this.bytesRead = first.length;
  }

  override requestDataRange(begin: number, end: number): void {
    this.calls++;
    fetch(this.#url, { headers: { Range: `bytes=${String(begin)}-${String(end - 1)}` } })
      .then(async (response) => {
        if (response.status !== 206) throw new Error(`status ${String(response.status)} for bytes ${String(begin)}-${String(end - 1)}`);
        const chunk = new Uint8Array(await response.arrayBuffer());
        this.bytesRead += chunk.length;
        this.onDataRange(begin, chunk);
      })
      .catch((err: unknown) => {
        this.failures.push(String(err));
      });
  }
}

async function makeTransport(url: string): Promise<PtkRangeTransport> {
  const response = await fetch(url, { headers: { Range: `bytes=0-${String(FIRST_CHUNK - 1)}` } });
  if (response.status !== 206) throw new Error(`the first ranged read of the source answered ${String(response.status)}`);
  const total = /\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')?.[1];
  if (total === undefined) throw new Error('the ranged read carried no Content-Range');
  return new PtkRangeTransport(url, Number(total), new Uint8Array(await response.arrayBuffer()));
}

/**
 * The `getDocument` options of 8.10. `isEvalSupported` is listed there, and is passed, but
 * pdfjs-dist 6.5.438 has no such option any more (the gate report says so); pdf.js ignores it.
 *
 * The four asset folders are given as TEXT. 8.10 says "each a URL object", but pdf.js reads
 * these four options with a function that returns null for anything that is not a string, so
 * a URL object silently means "no folder" (`assetUrls: 'url-object'` shows it: the
 * withholding control of the gate).
 */
export function documentParameters(transport: PtkRangeTransport, worker: pdfjs.PDFWorker, a: Pick<OpenArgs, 'assetUrls' | 'wasmDir'>): DocumentInitParameters {
  const folder = (name: string): string => {
    const url = new URL(`/pdfjs/${name}/`, origin);
    return a.assetUrls === 'url-object' ? (url as unknown as string) : url.href;
  };
  const parameters: DocumentInitParameters & { isEvalSupported: boolean } = {
    wasmUrl: folder(a.wasmDir ?? 'wasm'),
    cMapUrl: folder('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: folder('standard_fonts'),
    iccUrl: folder('iccs'),
    useSystemFonts: false,
    useWorkerFetch: true,
    worker,
    range: transport,
    disableStream: true,
    disableAutoFetch: true,
    canvasMaxAreaInBytes: 4 * 268435456,
    verbosity: 1,
    isEvalSupported: false,
    enableXfa: false,
  };
  if (isWorker) {
    parameters.ownerDocument = self as unknown as HTMLDocument;
    parameters.CanvasFactory = OffscreenCanvasFactory;
    parameters.FilterFactory = NullFilterFactory;
  }
  return parameters;
}

interface OpenDoc {
  readonly doc: PDFDocumentProxy;
  readonly transport: PtkRangeTransport;
  readonly openMs: number;
  close(): Promise<void>;
}

async function openDoc(a: OpenArgs): Promise<OpenDoc> {
  const t0 = performance.now();
  const nested = await startParseWorker();
  const transport = await makeTransport(a.url);
  // The typings give `port` as null only; the code takes a Worker.
  const worker = new pdfjs.PDFWorker({ port: nested as unknown as null });
  const task = pdfjs.getDocument(documentParameters(transport, worker, a));
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy().catch(() => undefined);
    nested.terminate();
    throw err;
  }
  return {
    doc,
    transport,
    openMs: performance.now() - t0,
    close: async () => {
      await task.destroy();
      worker.destroy();
      nested.terminate();
    },
  };
}

// ---- rendering -----------------------------------------------------------------------------

/** Level size of a page at `scale` (device px per PDF point): pdf.js's viewport, rounded. */
function levelSize(page: PDFPageProxy, scale: number): { width: number; height: number } {
  const vp = page.getViewport({ scale });
  return { width: Math.max(1, Math.round(vp.width)), height: Math.max(1, Math.round(vp.height)) };
}

/**
 * Renders the rectangle (x, y, w, h), in device pixels of the page drawn at `scale`, onto a
 * w x h canvas: full-page viewport and `transform: [1, 0, 0, 1, -x, -y]` [PR Q3].
 */
async function renderRegion(page: PDFPageProxy, o: { scale: number; x?: number; y?: number; w: number; h: number; canvas?: OffscreenCanvas | null }): Promise<OffscreenCanvas> {
  const x = o.x ?? 0;
  const y = o.y ?? 0;
  const canvas = o.canvas ?? new OffscreenCanvas(o.w, o.h);
  if (canvas.width !== o.w || canvas.height !== o.h) {
    canvas.width = o.w;
    canvas.height = o.h;
  }
  const viewport = page.getViewport({ scale: o.scale });
  await page.render({
    canvas: canvas as unknown as HTMLCanvasElement,
    viewport,
    ...(x !== 0 || y !== 0 ? { transform: [1, 0, 0, 1, -x, -y] } : {}),
  }).promise;
  return canvas;
}

function greyOf(ctx: Ctx, x0: number, y0: number, w: number, h: number): Uint8Array {
  const d = ctx.getImageData(x0, y0, w, h).data;
  const g = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = Math.round(0.299 * (d[4 * i] ?? 0) + 0.587 * (d[4 * i + 1] ?? 0) + 0.114 * (d[4 * i + 2] ?? 0));
  return g;
}
function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

type TileMap = Map<string, Blob>;

/**
 * The recommended pipeline [PR Q3, `q03c`]: render blocks with pdf.js, cut each into 512 px
 * tiles, encode every tile. Returns the tiles under "col,row".
 */
async function tileBlocks(page: PDFPageProxy, o: { scale: number; block: number; type: string; quality?: number; keep: boolean }): Promise<{ stats: TileStats; tiles: TileMap }> {
  const { width: W, height: H } = levelSize(page, o.scale);
  const tiles: TileMap = new Map();
  let blockCanvas: OffscreenCanvas | null = null;
  const tileCanvas = new OffscreenCanvas(TILE, TILE);
  let tctx = context(tileCanvas, { alpha: false });
  let bytes = 0;
  let count = 0;
  let blocks = 0;
  const t0 = performance.now();
  for (let by = 0; by < H; by += o.block) {
    for (let bx = 0; bx < W; bx += o.block) {
      const bw = Math.min(o.block, W - bx);
      const bh = Math.min(o.block, H - by);
      blockCanvas = await renderRegion(page, { scale: o.scale, x: bx, y: by, w: bw, h: bh, canvas: blockCanvas });
      blocks++;
      for (let y = 0; y < bh; y += TILE) {
        for (let x = 0; x < bw; x += TILE) {
          const w = Math.min(TILE, bw - x);
          const h = Math.min(TILE, bh - y);
          if (tileCanvas.width !== w || tileCanvas.height !== h) {
            tileCanvas.width = w;
            tileCanvas.height = h;
            tctx = context(tileCanvas, { alpha: false });
          }
          tctx.drawImage(blockCanvas, x, y, w, h, 0, 0, w, h);
          const blob = await tileCanvas.convertToBlob({ type: o.type, ...(o.quality !== undefined ? { quality: o.quality } : {}) });
          bytes += blob.size;
          count++;
          if (o.keep) tiles.set(`${String((bx + x) / TILE)},${String((by + y) / TILE)}`, blob);
        }
      }
    }
  }
  release(blockCanvas);
  release(tileCanvas);
  return { stats: { W, H, tiles: count, blocks, totalMs: performance.now() - t0, bytes }, tiles };
}

/** Grey windows around points, composed from ENCODED tiles (decode, draw, read). */
async function windowsFrom(tiles: TileMap, half: number, points: readonly (readonly [number, number])[]): Promise<{ wins: GreyWindow[]; straddle: number }> {
  const n = 2 * half + 1;
  const canvas = new OffscreenCanvas(n, n);
  const ctx = context(canvas, { willReadFrequently: true });
  const cache = new Map<string, ImageBitmap>();
  const bitmap = async (key: string, blob: Blob): Promise<ImageBitmap> => {
    let bm = cache.get(key);
    if (bm === undefined) {
      bm = await createImageBitmap(blob);
      cache.set(key, bm);
    }
    return bm;
  };
  const wins: GreyWindow[] = [];
  let straddle = 0;
  for (const [x, y] of points) {
    const x0 = Math.floor(x) - half;
    const y0 = Math.floor(y) - half;
    // Magenta where no tile covers: a missing tile cannot pass for paper.
    ctx.fillStyle = '#f0f';
    ctx.fillRect(0, 0, n, n);
    const tx0 = Math.floor(x0 / TILE);
    const tx1 = Math.floor((x0 + n - 1) / TILE);
    const ty0 = Math.floor(y0 / TILE);
    const ty1 = Math.floor((y0 + n - 1) / TILE);
    if (tx0 !== tx1 || ty0 !== ty1) straddle++;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = `${String(tx)},${String(ty)}`;
        const blob = tiles.get(key);
        if (blob !== undefined) ctx.drawImage(await bitmap(key, blob), tx * TILE - x0, ty * TILE - y0);
      }
    }
    wins.push([x0, y0, b64(greyOf(ctx, 0, 0, n, n))]);
  }
  for (const bm of cache.values()) bm.close();
  return { wins, straddle };
}

// ---- the orientation-tag probe (ARCHITECTURE 8.1) --------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
/** A big-endian TIFF structure with one entry: Orientation (tag 274, SHORT) = `value`. */
function orientationTiff(value: number): Uint8Array {
  return Uint8Array.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0]);
}
function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
/** The JPEG with an Exif APP1 segment (orientation = `value`) put right after the SOI marker. */
function jpegWithOrientation(jpeg: Uint8Array, value: number): Uint8Array<ArrayBuffer> {
  const tiff = orientationTiff(value);
  const length = 2 + 6 + tiff.length;
  const app1 = concat(Uint8Array.from([0xff, 0xe1, length >> 8, length & 0xff, 0x45, 0x78, 0x69, 0x66, 0, 0]), tiff);
  return concat(jpeg.subarray(0, 2), app1, jpeg.subarray(2));
}
/** The PNG with an `eXIf` chunk (orientation = `value`) put right after IHDR. */
function pngWithOrientation(png: Uint8Array, value: number): Uint8Array<ArrayBuffer> {
  const tiff = orientationTiff(value);
  const typeAndData = concat(Uint8Array.from([0x65, 0x58, 0x49, 0x66]), tiff);
  const crc = crc32(typeAndData);
  const chunk = concat(Uint8Array.from([0, 0, 0, tiff.length]), typeAndData, Uint8Array.from([crc >>> 24, (crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff]));
  const afterIhdr = 8 + 4 + 4 + 13 + 4;
  return concat(png.subarray(0, afterIhdr), chunk, png.subarray(afterIhdr));
}

/**
 * Decodes 300 x 100 pictures whose ink block is at the LEFT end, carrying orientation tag
 * 6, 3, 1 or none, with each `imageOrientation` option, and says what size came out and
 * where the ink is.
 */
async function decodeProbe(): Promise<DecodeProbe> {
  const source = new OffscreenCanvas(300, 100);
  const sctx = context(source);
  sctx.fillStyle = '#fff';
  sctx.fillRect(0, 0, 300, 100);
  sctx.fillStyle = '#000';
  sctx.fillRect(10, 20, 50, 60);
  const jpeg = new Uint8Array(await (await source.convertToBlob({ type: 'image/jpeg', quality: 0.95 })).arrayBuffer());
  const png = new Uint8Array(await (await source.convertToBlob({ type: 'image/png' })).arrayBuffer());
  const jpeg6 = jpegWithOrientation(jpeg, 6);
  // "The same bytes with the tag rewritten to 1" (8.4): only the value byte differs.
  const jpeg6to1 = jpeg6.slice();
  const valueAt = 2 + 4 + 6 + 8 + 2 + 8 + 1;
  if (jpeg6to1[valueAt] !== 6) throw new Error('the orientation value is not where the probe put it');
  jpeg6to1[valueAt] = 1;
  const files: [string, Uint8Array<ArrayBuffer>, string][] = [
    ['jpeg, no tag', Uint8Array.from(jpeg), 'image/jpeg'],
    ['jpeg, tag 6', jpeg6, 'image/jpeg'],
    ['jpeg, tag 3', jpegWithOrientation(jpeg, 3), 'image/jpeg'],
    ['jpeg, tag 6 rewritten to 1', jpeg6to1, 'image/jpeg'],
    ['png, no tag', Uint8Array.from(png), 'image/png'],
    ['png, eXIf tag 6', pngWithOrientation(png, 6), 'image/png'],
    ['png, eXIf tag 3', pngWithOrientation(png, 3), 'image/png'],
    ['png, eXIf tag 1', pngWithOrientation(png, 1), 'image/png'],
  ];
  const options: [string, ImageBitmapOptions | undefined][] = [
    ['unset', undefined],
    ['none', { imageOrientation: 'none' }],
    ['from-image', { imageOrientation: 'from-image' }],
    ['flipY', { imageOrientation: 'flipY' }],
  ];
  const cases: DecodeProbe['cases'][number][] = [];
  for (const [file, bytes, type] of files) {
    for (const [option, init] of options) {
      const blob = new Blob([bytes], { type });
      const bm = init === undefined ? await createImageBitmap(blob) : await createImageBitmap(blob, init);
      const canvas = new OffscreenCanvas(bm.width, bm.height);
      const ctx = context(canvas, { willReadFrequently: true });
      ctx.drawImage(bm, 0, 0);
      const grey = greyOf(ctx, 0, 0, bm.width, bm.height);
      let n = 0;
      let sx = 0;
      let sy = 0;
      for (let i = 0; i < grey.length; i++) {
        if ((grey[i] ?? 255) < 128) {
          n++;
          sx += i % bm.width;
          sy += Math.floor(i / bm.width);
        }
      }
      let ink = 'none';
      if (n > 0) {
        const along = bm.width >= bm.height ? sx / n / bm.width : sy / n / bm.height;
        const names = bm.width >= bm.height ? ['left', 'right'] : ['top', 'bottom'];
        ink = along < 1 / 3 ? (names[0] ?? '') : along > 2 / 3 ? (names[1] ?? '') : 'middle';
      }
      cases.push({ file, option, width: bm.width, height: bm.height, ink });
      bm.close();
    }
  }
  return { where: isWorker ? 'worker' : 'page', cases };
}

// ---- the operations ------------------------------------------------------------------------

interface State {
  d: OpenDoc | null;
  page: PDFPageProxy | null;
  whole: OffscreenCanvas | null;
  tiles: TileMap;
  pyramid: TileMap;
  level0: { width: number; height: number };
}
const state: State = { d: null, page: null, whole: null, tiles: new Map(), pyramid: new Map(), level0: { width: 0, height: 0 } };
// The worker runs one operation at a time (rasterWorker.ts queues them), and these setters
// keep every change of the state in one synchronous step.
function setDocument(d: OpenDoc | null, page: PDFPageProxy | null): void {
  state.d = d;
  state.page = page;
}
function setWhole(canvas: OffscreenCanvas | null): void {
  release(state.whole);
  state.whole = canvas;
}

function thePage(): PDFPageProxy {
  if (state.page === null) throw new Error('no page is open');
  return state.page;
}

async function wasmAdd(): Promise<number | string> {
  try {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(new URL(addWasmUrl, import.meta.url)));
    return (instance.exports.add as (a: number, b: number) => number)(40, 2);
  } catch (err) {
    return String(err);
  }
}

export const ops: { [K in keyof Ops]: (args: Ops[K][0]) => Promise<Ops[K][1]> } = {
  facts: async () => {
    const fonts = (self as unknown as { fonts: FontFaceSet }).fonts;
    let loaded = 0;
    fonts.forEach((face) => {
      if (face.status === 'loaded') loaded++;
    });
    // Read before the probes below, which provoke `script-src` violations on purpose.
    const seen = violations.slice();
    return {
      isWorker,
      pdfjsVersion: pdfjs.version,
      eval: probeEval(),
      nestedEval: await nestedEvalProbe(),
      wasmAdd: await wasmAdd(),
      violations: seen,
      fonts: { total: fonts.size, loaded },
    };
  },

  open: async (a) => {
    const previous = state.d;
    setDocument(null, null);
    if (previous !== null) await previous.close();
    const d = await openDoc(a);
    const p = await d.doc.getPage(a.pageNumber ?? 1);
    setDocument(d, p);
    return { numPages: d.doc.numPages, rotate: p.rotate, view: Array.from(p.view), userUnit: p.userUnit, fileBytes: d.transport.fileBytes, openMs: d.openMs };
  },

  sourceStats: (): Promise<SourceStats> => {
    const t = state.d?.transport;
    if (t === undefined) throw new Error('no document is open');
    return Promise.resolve({ rangeCalls: t.calls, bytesRead: t.bytesRead, fileBytes: t.fileBytes, failures: t.failures.slice() });
  },

  tileBlocks: async (a) => {
    const made = await tileBlocks(thePage(), { ...a, keep: true });
    state.tiles = made.tiles;
    return made.stats;
  },

  // [PR Q3, `q03b`]: one render call per tile, PNG.
  tileEach: async (a) => {
    const page = thePage();
    const { width: W, height: H } = levelSize(page, a.scale);
    const tiles: TileMap = new Map();
    let canvas: OffscreenCanvas | null = null;
    let bytes = 0;
    const t0 = performance.now();
    for (let ty = 0; ty * TILE < H; ty++) {
      for (let tx = 0; tx * TILE < W; tx++) {
        const w = Math.min(TILE, W - tx * TILE);
        const h = Math.min(TILE, H - ty * TILE);
        canvas = await renderRegion(page, { scale: a.scale, x: tx * TILE, y: ty * TILE, w, h, canvas });
        const blob = await canvas.convertToBlob({ type: 'image/png' });
        bytes += blob.size;
        tiles.set(`${String(tx)},${String(ty)}`, blob);
      }
    }
    release(canvas);
    state.tiles = tiles;
    return { W, H, tiles: tiles.size, blocks: tiles.size, totalMs: performance.now() - t0, bytes };
  },

  // [PR Q3]: the whole page on ONE canvas, kept for `compare`.
  whole: async (a) => {
    const page = thePage();
    const ls = levelSize(page, a.scale);
    setWhole(null);
    const t0 = performance.now();
    const canvas = await renderRegion(page, { scale: a.scale, w: ls.width, h: ls.height });
    const ms = performance.now() - t0;
    setWhole(canvas);
    const ctx = context(canvas);
    const n = 2 * a.half + 1;
    const wins = a.points.map(([x, y]): GreyWindow => {
      const x0 = Math.floor(x) - a.half;
      const y0 = Math.floor(y) - a.half;
      return [x0, y0, b64(greyOf(ctx, x0, y0, n, n))];
    });
    let dark = 0;
    for (let y = 0; y < ls.height; y += 512) {
      const h = Math.min(512, ls.height - y);
      const d = ctx.getImageData(0, y, ls.width, h).data;
      for (let i = 0; i < d.length; i += 4) if ((d[i] ?? 255) < 128) dark++;
    }
    const alpha = ctx.getImageData(ls.width >> 1, ls.height >> 1, 1, 1).data[3] ?? -1;
    return { ...ls, ms, wins, alpha, darkShare: dark / (ls.width * ls.height) };
  },

  windowsFromTiles: (a) => windowsFrom(state.tiles, a.half, a.points),

  // [PR Q3]: every pixel of every decoded tile against the same rectangle of the whole-page canvas.
  compare: async () => {
    if (state.whole === null) throw new Error('no whole-page render to compare with');
    const whole = context(state.whole);
    const canvas = new OffscreenCanvas(TILE, TILE);
    const ctx = context(canvas, { willReadFrequently: true });
    let diffPixels = 0;
    let maxDiff = 0;
    let tilesWithDiff = 0;
    let pixels = 0;
    for (const [key, blob] of state.tiles) {
      const [tx = 0, ty = 0] = key.split(',').map(Number);
      const bm = await createImageBitmap(blob);
      const w = bm.width;
      const h = bm.height;
      ctx.clearRect(0, 0, TILE, TILE);
      ctx.drawImage(bm, 0, 0);
      bm.close();
      const A = ctx.getImageData(0, 0, w, h).data;
      const B = whole.getImageData(tx * TILE, ty * TILE, w, h).data;
      let d = 0;
      for (let i = 0; i < A.length; i += 4) {
        const m = Math.max(Math.abs((A[i] ?? 0) - (B[i] ?? 0)), Math.abs((A[i + 1] ?? 0) - (B[i + 1] ?? 0)), Math.abs((A[i + 2] ?? 0) - (B[i + 2] ?? 0)), Math.abs((A[i + 3] ?? 0) - (B[i + 3] ?? 0)));
        if (m !== 0) {
          d++;
          if (m > maxDiff) maxDiff = m;
        }
      }
      pixels += w * h;
      diffPixels += d;
      if (d > 0) tilesWithDiff++;
    }
    return { tiles: state.tiles.size, pixels, diffPixels, maxDiff, tilesWithDiff };
  },

  // [PR Q3, `q03b`]: the page with /Rotate 90 against the same page stored sideways, every pixel.
  flagVsSideways: async (a) => {
    const canvases: OffscreenCanvas[] = [];
    const pages: { rotate: number; level: [number, number] }[] = [];
    for (const url of [a.sideways, a.flag]) {
      const d = await openDoc({ url });
      const page = await d.doc.getPage(1);
      const ls = levelSize(page, a.scale);
      canvases.push(await renderRegion(page, { scale: a.scale, w: ls.width, h: ls.height }));
      pages.push({ rotate: page.rotate, level: [ls.width, ls.height] });
      await d.close();
    }
    const [A, B] = canvases;
    if (A === undefined || B === undefined) throw new Error('two pages expected');
    const sameSize = A.width === B.width && A.height === B.height;
    let diffPixels = 0;
    let maxDiff = 0;
    let pixels = 0;
    let darkPixels = 0;
    if (sameSize) {
      const ca = context(A);
      const cb = context(B);
      for (let y = 0; y < A.height; y += 512) {
        const h = Math.min(512, A.height - y);
        const a1 = ca.getImageData(0, y, A.width, h).data;
        const b1 = cb.getImageData(0, y, A.width, h).data;
        for (let i = 0; i < a1.length; i += 4) {
          pixels++;
          if ((a1[i] ?? 255) < 128) darkPixels++;
          const m = Math.max(Math.abs((a1[i] ?? 0) - (b1[i] ?? 0)), Math.abs((a1[i + 1] ?? 0) - (b1[i + 1] ?? 0)), Math.abs((a1[i + 2] ?? 0) - (b1[i + 2] ?? 0)));
          if (m !== 0) {
            diffPixels++;
            if (m > maxDiff) maxDiff = m;
          }
        }
      }
    }
    release(A);
    release(B);
    return { pages, pixels, darkPixels, diffPixels, maxDiff, sameSize };
  },

  // [PR Q4, `q04`]: open, 256 px thumbnail, 2048 px overview, whole page tiled at 300 DPI
  // (4096 px blocks, PNG tiles).
  offThread: async (a) => {
    const t0 = performance.now();
    const d = await openDoc({ url: a.url });
    const page = await d.doc.getPage(1);
    const openMs = performance.now() - t0;
    const grab = (c: OffscreenCanvas): string => b64(greyOf(context(c), 0, 0, c.width, c.height));
    const fit = async (px: number): Promise<OffscreenCanvas> => {
      const s = px / Math.max((page.view[2] ?? 0) - (page.view[0] ?? 0), (page.view[3] ?? 0) - (page.view[1] ?? 0));
      const ls = levelSize(page, s);
      return renderRegion(page, { scale: s, w: ls.width, h: ls.height });
    };
    let at = performance.now();
    let c = await fit(256);
    await c.convertToBlob({ type: 'image/png' });
    const thumbMs = performance.now() - at;
    release(c);
    at = performance.now();
    c = await fit(2048);
    await c.convertToBlob({ type: 'image/png' });
    const overviewMs = performance.now() - at;
    const overview: [number, number, string] | null = a.grab ? [c.width, c.height, grab(c)] : null;
    release(c);
    const scale = 300 / 72;
    const ls = levelSize(page, scale);
    let corner: [number, number, string] | null = null;
    if (a.grab) {
      const x = ls.width - 2048;
      const y = ls.height - 2048;
      const rc = await renderRegion(page, { scale, x, y, w: 2048, h: 2048 });
      corner = [x, y, grab(rc)];
      release(rc);
    }
    at = performance.now();
    const made = await tileBlocks(page, { scale, block: 4096, type: 'image/png', keep: false });
    const tileMs = performance.now() - at;
    const totalMs = performance.now() - t0;
    await d.close();
    return { openMs, thumbMs, overviewMs, tileMs, totalMs, tiles: made.stats.tiles, bytes: made.stats.bytes, overview, corner };
  },

  // [PR Q10, `q10`]: PNG and JPEG through createImageBitmap, TIFF through utif2 (bundled as a
  // module), cut into 512 px tiles, WebP lossless.
  image: async (a) => {
    const buffer = await (await fetch(a.url)).arrayBuffer();
    const decoded: { bm: ImageBitmap; decodeMs: number; compression: number | null; photometric: number | null }[] = [];
    if (a.kind === 'tif') {
      for (const ifd of UTIF.decode(buffer)) {
        const t = performance.now();
        UTIF.decodeImage(buffer, ifd);
        const rgba = UTIF.toRGBA8(ifd);
        const tags = ifd as unknown as Record<string, number[] | undefined>;
        const pixels = new Uint8ClampedArray(ifd.width * ifd.height * 4);
        pixels.set(rgba);
        const bm = await createImageBitmap(new ImageData(pixels, ifd.width, ifd.height));
        decoded.push({ bm, decodeMs: performance.now() - t, compression: tags.t259?.[0] ?? null, photometric: tags.t262?.[0] ?? null });
      }
    } else {
      const t = performance.now();
      const bm = await createImageBitmap(new Blob([buffer]));
      decoded.push({ bm, decodeMs: performance.now() - t, compression: null, photometric: null });
    }
    const pages: ImagePage[] = [];
    for (const [index, p] of decoded.entries()) {
      const w = p.bm.width;
      const h = p.bm.height;
      const half = a.half[index] ?? 0;
      const points = a.points[index] ?? [];
      const n = 2 * half + 1;
      const wc = new OffscreenCanvas(n, n);
      const wx = context(wc, { willReadFrequently: true });
      const wins = points.map(([px, py]): GreyWindow => {
        const x0 = Math.floor(px) - half;
        const y0 = Math.floor(py) - half;
        wx.fillStyle = '#fff';
        wx.fillRect(0, 0, n, n);
        wx.drawImage(p.bm, -x0, -y0);
        return [x0, y0, b64(greyOf(wx, 0, 0, n, n))];
      });
      const t = performance.now();
      const tc = new OffscreenCanvas(TILE, TILE);
      let tx = context(tc, { alpha: false, willReadFrequently: true });
      const tiles: TileMap = new Map();
      let tileBytes = 0;
      for (let y = 0; y < h; y += TILE) {
        for (let x = 0; x < w; x += TILE) {
          const tw = Math.min(TILE, w - x);
          const th = Math.min(TILE, h - y);
          if (tc.width !== tw || tc.height !== th) {
            tc.width = tw;
            tc.height = th;
            tx = context(tc, { alpha: false, willReadFrequently: true });
          }
          tx.fillStyle = '#fff';
          tx.fillRect(0, 0, tw, th);
          tx.drawImage(p.bm, x, y, tw, th, 0, 0, tw, th);
          const blob = await tc.convertToBlob({ type: 'image/webp', quality: 1 });
          tileBytes += blob.size;
          tiles.set(`${String(x / TILE)},${String(y / TILE)}`, blob);
        }
      }
      const tileMs = performance.now() - t;
      p.bm.close();
      const tileWins = (await windowsFrom(tiles, half, points)).wins;
      pages.push({ w, h, decodeMs: p.decodeMs, compression: p.compression, photometric: p.photometric, wins, tileWins, tiles: tiles.size, tileBytes, tileMs });
    }
    return { bytes: buffer.byteLength, pages };
  },

  decodeProbe: () => decodeProbe(),

  fetchProbe: async (a): Promise<FetchProbe> => {
    const whole = await fetch(a.url);
    const wholeBytes = (await whole.arrayBuffer()).byteLength;
    const part = await fetch(a.url, { headers: { Range: 'bytes=2-5' } });
    const partBytes = new Uint8Array(await part.arrayBuffer());
    let outside: string;
    try {
      // A reserved name that can never resolve; the policy must stop the request before that matters.
      outside = `status ${String((await fetch('https://example.invalid/gate-probe')).status)}`;
    } catch (err) {
      outside = `blocked: ${err instanceof Error ? err.name : String(err)}`;
    }
    return { whole: { status: whole.status, bytes: wholeBytes }, part: { status: part.status, bytes: partBytes.length, range: part.headers.get('Content-Range'), first: partBytes[0] ?? -1 }, outside };
  },

  // For the viewer checks: the open page as a pyramid of 512 px WebP-lossless tiles. Level 0
  // through the block pipeline; each upper level rendered by pdf.js at half the scale of the
  // one below (how the product makes its upper levels is 8.6's business, not the gate's).
  pyramid: async (a) => {
    const page = thePage();
    const t0 = performance.now();
    const base = await tileBlocks(page, { scale: a.scale, block: 4096, type: 'image/webp', quality: 1, keep: true });
    const pyramid: TileMap = new Map();
    for (const [key, blob] of base.tiles) pyramid.set(`0/${key.replace(',', '_')}`, blob);
    const levels = [{ width: base.stats.W, height: base.stats.H }];
    let level = 0;
    const tc = new OffscreenCanvas(TILE, TILE);
    while (Math.max(levels[level]?.width ?? 0, levels[level]?.height ?? 0) > TILE) {
      level++;
      const width = Math.ceil(base.stats.W / 2 ** level);
      const height = Math.ceil(base.stats.H / 2 ** level);
      const canvas = await renderRegion(page, { scale: a.scale / 2 ** level, w: width, h: height });
      for (let y = 0; y < height; y += TILE) {
        for (let x = 0; x < width; x += TILE) {
          const w = Math.min(TILE, width - x);
          const h = Math.min(TILE, height - y);
          tc.width = w;
          tc.height = h;
          context(tc, { alpha: false }).drawImage(canvas, x, y, w, h, 0, 0, w, h);
          pyramid.set(`${String(level)}/${String(x / TILE)}_${String(y / TILE)}`, await tc.convertToBlob({ type: 'image/webp', quality: 1 }));
        }
      }
      release(canvas);
      levels.push({ width, height });
    }
    state.pyramid = pyramid;
    state.level0 = { width: base.stats.W, height: base.stats.H };
    return { width: base.stats.W, height: base.stats.H, maxLevel: level, levels, tiles: pyramid.size, ms: performance.now() - t0 };
  },

  // Grey bytes (base64) of a rectangle of level 0, read back from the pyramid's encoded tiles.
  levelGrey: async (a) => {
    const canvas = new OffscreenCanvas(a.w, a.h);
    const ctx = context(canvas, { willReadFrequently: true });
    ctx.fillStyle = '#f0f';
    ctx.fillRect(0, 0, a.w, a.h);
    for (let r = Math.floor(a.y / TILE); r <= Math.floor((a.y + a.h - 1) / TILE); r++) {
      for (let c = Math.floor(a.x / TILE); c <= Math.floor((a.x + a.w - 1) / TILE); c++) {
        const blob = state.pyramid.get(`0/${String(c)}_${String(r)}`);
        if (blob === undefined) continue;
        const bm = await createImageBitmap(blob);
        ctx.drawImage(bm, c * TILE - a.x, r * TILE - a.y);
        bm.close();
      }
    }
    return b64(greyOf(ctx, 0, 0, a.w, a.h));
  },

  warnings: () => Promise.resolve(takeWarnings()),

  close: async () => {
    setWhole(null);
    state.tiles = new Map();
    state.pyramid = new Map();
    const previous = state.d;
    setDocument(null, null);
    if (previous !== null) await previous.close();
    return true;
  },
};

/** A tile of the pyramid made by `pyramid`, as its encoded bytes. */
export function pyramidTile(level: number, col: number, row: number): Blob {
  const blob = state.pyramid.get(`${String(level)}/${String(col)}_${String(row)}`);
  if (blob === undefined) throw new Error(`no tile ${String(level)}/${String(col)}_${String(row)}`);
  return blob;
}
