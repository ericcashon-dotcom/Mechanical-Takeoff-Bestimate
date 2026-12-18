// raster-core.mjs — the spike's rasterizer. Runs unchanged on the main thread and inside a
// dedicated Web Worker (no DOM access here). Not product code, but written the way the
// product's raster service would be, so the measurements mean something.
//
// Written against pdfjs-dist 6.5.438 after reading its own types/src/display/api.d.ts and
// build/pdf.mjs. Facts taken from that source (not from memory):
//  - render() takes { canvas, viewport, transform, background, intent, ... }. `canvasContext`
//    is the old form and it disables the built-in renderer worker.
//  - getDocument(): `url` given as a string is resolved against `window.location`, which does
//    not exist in a worker, so a URL object is passed. `useWorkerFetch` defaults to an
//    expression that reads `document.baseURI`, so it is passed explicitly.
//  - In a worker there is no `document`: `ownerDocument: self` gives pdf.js `self.fonts` for
//    its FontFace loading (the bundled renderer worker does the same), and a CanvasFactory
//    based on OffscreenCanvas plus a FilterFactory without SVG must be supplied.

export const isWorker = typeof document === 'undefined';
export const origin = self.location.origin;

let pdfjs = null;
let cfg = null;
let nestedParseWorkers = [];

export function lib() { return pdfjs; }
export function config() { return cfg; }

/**
 * @param {object} o
 * @param {string} [o.pdfjsBase]   URL prefix of the pdfjs-dist package, with trailing slash
 * @param {'worker'|'same-thread'} [o.parse]  where pdf.js parses/decodes
 * @param {boolean} [o.renderer]   use pdf.js's own renderer worker (main thread only)
 * @param {object}  [o.assets]     which asset URLs to pass: { cmaps, fonts, wasm, icc } booleans
 */
export async function init(o = {}) {
  cfg = { pdfjsBase: '/pdfjs/', parse: 'worker', renderer: false, assets: { cmaps: true, fonts: true, wasm: true, icc: true }, min: false, ...o };
  const suffix = cfg.min ? '.min.mjs' : '.mjs';
  pdfjs = await import(new URL(cfg.pdfjsBase + 'build/pdf' + suffix, origin).href);
  cfg.workerUrl = new URL(cfg.pdfjsBase + 'build/pdf.worker' + suffix, origin).href;
  if (cfg.parse === 'same-thread') {
    // Importing the worker script sets globalThis.pdfjsWorker; PDFWorker then uses its
    // in-thread "fake worker" (LoopbackPort) instead of creating a Worker.
    await import(cfg.workerUrl);
  }
  if (!isWorker) {
    pdfjs.GlobalWorkerOptions.workerSrc = cfg.workerUrl;
    if (cfg.renderer) pdfjs.GlobalWorkerOptions.rendererSrc = new URL(cfg.pdfjsBase + 'build/pdf.renderer' + suffix, origin).href;
  } else {
    pdfjs.GlobalWorkerOptions.workerSrc = cfg.workerUrl; // only used by the fake-worker import path
  }
  return { version: pdfjs.version, build: pdfjs.build, isWorker, parse: cfg.parse, renderer: cfg.renderer };
}

// ---- factories for a context without a DOM ------------------------------------------------
export class OffscreenCanvasFactory {
  #hwa = false;
  constructor({ enableHWA = false } = {}) { this.#hwa = enableHWA; }
  create(width, height) {
    if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext('2d', { willReadFrequently: !this.#hwa }) };
  }
  reset(cc, width, height) {
    if (!cc.canvas) throw new Error('Canvas is not specified');
    if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
    cc.canvas.width = width; cc.canvas.height = height;
  }
  destroy(cc) {
    if (!cc.canvas) throw new Error('Canvas is not specified');
    cc.canvas.width = cc.canvas.height = 0; cc.canvas = null; cc.context = null;
  }
  getNoAlphaContext(canvas) { return canvas.getContext('2d', { alpha: false, willReadFrequently: !this.#hwa }); }
}
/** No SVG filters available without a DOM: transfer functions / luminosity masks are skipped. */
export class NullFilterFactory {
  static used = 0;
  addFilter() { NullFilterFactory.used++; return 'none'; }
  addHCMFilter() { return 'none'; }
  addAlphaFilter() { NullFilterFactory.used++; return 'none'; }
  addLuminosityFilter() { NullFilterFactory.used++; return 'none'; }
  addKnockoutFilter() { NullFilterFactory.used++; return 'none'; }
  addHighlightHCMFilter() { return 'none'; }
  addSelectionHCMFilter() { return 'none'; }
  addSelectionFilter() { return 'none'; }
  createSelectionStyle() { return null; }
  destroy() {}
}

/** Builds the getDocument() parameter object the spike uses everywhere. */
export function docParams(source, extra = {}) {
  const b = cfg.pdfjsBase;
  const abs = (p) => new URL(p, origin).href;
  const p = {};
  if (cfg.assets.cmaps) { p.cMapUrl = abs(b + 'cmaps/'); p.cMapPacked = true; }
  if (cfg.assets.fonts) p.standardFontDataUrl = abs(b + 'standard_fonts/');
  if (cfg.assets.wasm) p.wasmUrl = abs(b + 'wasm/');
  if (cfg.assets.icc) p.iccUrl = abs(b + 'iccs/');
  if (source.url) p.url = new URL(source.url, origin);
  if (source.data) p.data = source.data;
  if (source.range) p.range = source.range;
  if (isWorker) {
    p.ownerDocument = self;
    p.CanvasFactory = OffscreenCanvasFactory;
    p.FilterFactory = NullFilterFactory;
    p.useWorkerFetch = true;
    if (cfg.parse === 'worker') {
      // A nested module worker for parsing; handed over as a port because PDFWorker's own
      // creation path reads window.location.
      const w = new Worker(cfg.workerUrl, { type: 'module' });
      nestedParseWorkers.push(w);
      p.worker = new pdfjs.PDFWorker({ port: w });
      p.__nested = w;
    }
  }
  return Object.assign(p, extra);
}

export async function openDoc(source, extra = {}) {
  const t0 = performance.now();
  const params = docParams(source, extra);
  const nested = params.__nested; delete params.__nested;
  const task = pdfjs.getDocument(params);
  const progress = [];
  task.onProgress = (pr) => { progress.push([Math.round(performance.now() - t0), pr.loaded, pr.total]); };
  let doc;
  try { doc = await task.promise; } catch (e) {
    try { await task.destroy(); } catch { /* nothing to release */ }
    if (nested) nested.terminate();
    throw e;
  }
  const openMs = performance.now() - t0;
  return { task, doc, openMs, progress, nested,
    async close() { await task.destroy(); if (nested) { nested.terminate(); } } };
}

export function makeCanvas(w, h, kind = 'auto') {
  if (kind === 'dom' || (kind === 'auto' && !isWorker && false)) {
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  }
  return new OffscreenCanvas(w, h);
}
export function releaseCanvas(c) { if (c) { c.width = 0; c.height = 0; } }

/** Integer level size of a page at `scale` (device px per PDF point; UserUnit is applied by pdf.js). */
export function levelSize(page, scale) {
  const vp = page.getViewport({ scale });
  return { width: Math.max(1, Math.round(vp.width)), height: Math.max(1, Math.round(vp.height)), vpWidth: vp.width, vpHeight: vp.height };
}

/**
 * Renders the rectangle (x, y, w, h), given in device pixels of the page drawn at `scale`,
 * onto a w x h canvas.
 * method 'transform': full-page viewport + render({ transform: [1,0,0,1,-x,-y] })  (what pdf.js's own
 *                     viewer does for its detail canvas, web/pdf_viewer.mjs PDFPageDetailView)
 * method 'offset':    getViewport({ scale, offsetX: -x, offsetY: -y }) and no transform
 */
export async function renderRegion(page, o) {
  const { scale, x = 0, y = 0, w, h, method = 'transform', canvasKind = 'auto', background, intent, extra } = o;
  const canvas = o.canvas || makeCanvas(w, h, canvasKind);
  if (o.canvas && (canvas.width !== w || canvas.height !== h)) { canvas.width = w; canvas.height = h; }
  const p = { canvas, ...(extra || {}) };
  if (method === 'offset') {
    p.viewport = page.getViewport({ scale, offsetX: -x, offsetY: -y });
  } else {
    p.viewport = page.getViewport({ scale });
    if (x !== 0 || y !== 0 || o.alwaysTransform) p.transform = [1, 0, 0, 1, -x, -y];
  }
  if (background) p.background = background;
  if (intent) p.intent = intent;
  const task = page.render(p);
  await task.promise;
  canvas.__workerRendered = task.isWorkerRendering;
  return canvas;
}

export function encode(canvas, type = 'image/png', quality) {
  if (typeof canvas.convertToBlob === 'function') return canvas.convertToBlob({ type, quality });
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob returned null'))), type, quality));
}

export function tileGrid(W, H, tile) {
  const out = [];
  for (let ty = 0; ty * tile < H; ty++) for (let tx = 0; tx * tile < W; tx++) {
    out.push({ tx, ty, x: tx * tile, y: ty * tile, w: Math.min(tile, W - tx * tile), h: Math.min(tile, H - ty * tile) });
  }
  return out;
}

/**
 * Tiles a whole page at `scale` into `tile` px tiles, encoding each one.
 * Returns timing statistics; with keep=true also the Blobs (as [tx, ty, Blob]).
 */
export async function tilePage(page, o) {
  const { scale, tile = 512, type = 'image/png', quality, method = 'transform', canvasKind = 'auto', keep = false, reuseCanvas = true, noEncode = false, limit = 0, yieldEvery = 0 } = o;
  const { width: W, height: H } = levelSize(page, scale);
  let grid = tileGrid(W, H, tile);
  if (limit) grid = grid.slice(0, limit);
  const renderMs = [], encodeMs = [];
  let bytes = 0; const blobs = [];
  let canvas = null, workerRendered = null;
  const t0 = performance.now();
  for (let i = 0; i < grid.length; i++) {
    const g = grid[i];
    const a = performance.now();
    const c = await renderRegion(page, { scale, x: g.x, y: g.y, w: g.w, h: g.h, method, canvasKind, canvas: reuseCanvas ? canvas : null });
    if (reuseCanvas) canvas = c;
    workerRendered = c.__workerRendered;
    const b = performance.now();
    renderMs.push(b - a);
    if (!noEncode) {
      const blob = await encode(c, type, quality);
      encodeMs.push(performance.now() - b);
      bytes += blob.size;
      if (keep) blobs.push([g.tx, g.ty, blob]);
    }
    if (!reuseCanvas) releaseCanvas(c);
    if (yieldEvery && (i + 1) % yieldEvery === 0) await new Promise((r) => setTimeout(r, 0));
  }
  const totalMs = performance.now() - t0;
  releaseCanvas(canvas);
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const sorted = (a) => a.slice().sort((p, q) => p - q);
  const q = (a, f) => { const s = sorted(a); return s.length ? s[Math.min(s.length - 1, Math.floor(f * s.length))] : 0; };
  return {
    W, H, tiles: grid.length, totalMs, firstTileMs: renderMs[0], renderSumMs: sum(renderMs), encodeSumMs: sum(encodeMs), bytes,
    renderMedianMs: q(renderMs, 0.5), renderP95Ms: q(renderMs, 0.95), renderMaxMs: Math.max(...renderMs),
    renderMedianAfterFirstMs: q(renderMs.slice(1), 0.5),
    encodeMedianMs: q(encodeMs, 0.5), encodeMaxMs: encodeMs.length ? Math.max(...encodeMs) : 0, workerRendered, blobs: keep ? blobs : undefined,
  };
}

/** Grey values (0..255) of a w x h window of a canvas, as a plain Uint8Array. */
export function grayWindow(ctx, x0, y0, w, h) {
  const d = ctx.getImageData(x0, y0, w, h).data;
  const g = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = Math.round(0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]);
  return g;
}
export function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export function jsHeapMB() { return self.performance && performance.memory ? Math.round(performance.memory.usedJSHeapSize / 104857.6) / 10 : null; }
export function errInfo(e) {
  return { name: e && e.name, message: e && String(e.message).slice(0, 300), code: e && e.code, status: e && e.status, ctor: e && e.constructor && e.constructor.name,
    isPassword: !!(pdfjs && e instanceof pdfjs.PasswordException), isInvalid: !!(pdfjs && e instanceof pdfjs.InvalidPDFException),
    isResponse: !!(pdfjs && pdfjs.ResponseException && e instanceof pdfjs.ResponseException) };
}

/**
 * Tiles a whole page by rendering BLOCKS (block x block device px, a multiple of the tile size)
 * with pdf.js and slicing each block into tiles. One pdf.js render call then serves
 * (block/tile)^2 tiles, which matters when a render call is expensive (vector pages, JPEG pages).
 */
export async function tilePageBlocks(page, o) {
  const { scale, tile = 512, block = 2048, type = 'image/png', quality, method = 'transform', keep = false, noEncode = false, limitBlocks = 0, onlyBlock = null } = o;
  const { width: W, height: H } = levelSize(page, scale);
  const blocks = [];
  for (let by = 0; by < H; by += block) for (let bx = 0; bx < W; bx += block) blocks.push({ x: bx, y: by, w: Math.min(block, W - bx), h: Math.min(block, H - by) });
  let list = onlyBlock ? blocks.filter((b) => b.x === onlyBlock[0] && b.y === onlyBlock[1]) : blocks;
  if (limitBlocks) list = list.slice(0, limitBlocks);
  const blockMs = [], sliceEncodeMs = [];
  let bytes = 0, tiles = 0; const blobs = [];
  let blockCanvas = null; const tileCanvas = new OffscreenCanvas(tile, tile);
  let tctx = tileCanvas.getContext('2d', { alpha: false });
  const t0 = performance.now();
  for (const b of list) {
    const a = performance.now();
    blockCanvas = await renderRegion(page, { scale, x: b.x, y: b.y, w: b.w, h: b.h, method, canvas: blockCanvas });
    const c = performance.now();
    blockMs.push(c - a);
    for (let y = 0; y < b.h; y += tile) for (let x = 0; x < b.w; x += tile) {
      const w = Math.min(tile, b.w - x), h = Math.min(tile, b.h - y);
      if (tileCanvas.width !== w || tileCanvas.height !== h) { tileCanvas.width = w; tileCanvas.height = h; tctx = tileCanvas.getContext('2d', { alpha: false }); }
      tctx.drawImage(blockCanvas, x, y, w, h, 0, 0, w, h);
      tiles++;
      if (!noEncode) {
        const blob = await encode(tileCanvas, type, quality);
        bytes += blob.size;
        if (keep) blobs.push([(b.x + x) / tile, (b.y + y) / tile, blob]);
      }
    }
    sliceEncodeMs.push(performance.now() - c);
  }
  const totalMs = performance.now() - t0;
  releaseCanvas(blockCanvas); releaseCanvas(tileCanvas);
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const sorted = (a) => a.slice().sort((p, q) => p - q);
  return { W, H, block, blocks: list.length, tiles, totalMs, firstBlockMs: blockMs[0], blockRenderSumMs: sum(blockMs), blockRenderMedianMs: sorted(blockMs)[blockMs.length >> 1], blockRenderMaxMs: Math.max(...blockMs),
    sliceEncodeSumMs: sum(sliceEncodeMs), bytes, blobs: keep ? blobs : undefined };
}
