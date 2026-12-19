/**
 * The raster worker's operations (docs/ARCHITECTURE.md 8.4 to 8.7, 8.9, 8.11): probing a
 * page at import, the reproducibility check, the overview, blocks, halving and tile
 * encoding. One request runs at a time (rasterWorker.ts), and at most one document is open.
 *
 * Level-0 pixel (i, j) is what `page.render({ canvas, viewport, transform: [1, 0, 0, 1, -x,
 * -y] })` puts at canvas pixel (i - x, j - y), with the full-page viewport at the sheet's
 * one factor [PR Q3]: `renderRegion` below, promoted from the Stage 1a gate. Nothing is
 * fitted per axis, cropped, straightened or resampled afterwards.
 */
import { takeWarnings } from './capture';
// (The capture above has to be evaluated before pdf.js: keep it the first import.)
import { levelSize, pyramidInfo } from '../../core/index';
import type { PdfPageRecord, PyramidInfo, Rect, Rotation } from '../../core/index';
import type { SheetNote } from '../api';
import { blockFootprintAtLevel, blockGrid, blockRect, blockTopLevel, overviewLevel, thumbnailLevel, upperLevels } from '../blocks';
import { BLOCK_TOP_LEVEL, DARK_BELOW, DEFAULT_DPI, JPEG_QUALITY, MAX_CANVAS_PIXELS, TILE_SIZE } from '../constants';
import { tooLargeMessage } from '../messages';
import { chooseLevel0 } from '../level0';
import type { TileFormat } from '../recipe';
import { checkContent, checkPageBox, checkSize } from '../status';
import type { CheckResult, GreyImage } from '../status';
import { makeCanvas } from './canvas';
import { analyzeOperatorList, deliveredSmaller, downsampledByRule } from './opList';
import type { Matrix, PageAnalysis } from './opList';
import { openDocument, pdfjs } from './pdf';
import type { Ctx, OpenDocument, PDFPageProxy } from './pdf';
import { RasterWorkerError } from './protocol';
import type { BeginSheetArgs, BeginSheetResult, EncodedTile, ImportPageResult, OpenResult, RenderBlockResult, SourceRef } from './protocol';
import { decoderFailures } from './warnings';

// ---- canvases ------------------------------------------------------------------------------

function context(canvas: OffscreenCanvas, options?: CanvasRenderingContext2DSettings): Ctx {
  const ctx = canvas.getContext('2d', options);
  if (ctx === null) throw new Error('no 2D context');
  return ctx;
}

function release(canvas: OffscreenCanvas | null | undefined): void {
  if (canvas !== null && canvas !== undefined) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Renders the rectangle `rect`, in pixels of the page drawn at `scale`, onto `canvas`
 * (resized to the rectangle): the full-page viewport and a whole-pixel shift [PR Q3].
 */
async function renderRegion(page: PDFPageProxy, scale: number, rect: Rect, canvas: OffscreenCanvas): Promise<void> {
  if (canvas.width !== rect.width || canvas.height !== rect.height) {
    canvas.width = rect.width;
    canvas.height = rect.height;
  }
  const viewport = page.getViewport({ scale });
  await page.render({
    canvas: canvas as unknown as HTMLCanvasElement,
    viewport,
    background: 'white',
    ...(rect.x !== 0 || rect.y !== 0 ? { transform: [1, 0, 0, 1, -rect.x, -rect.y] } : {}),
  }).promise;
}

/**
 * The level above: `drawImage` at exactly 0.5 onto a white canvas of `ceil(w/2) x
 * ceil(h/2)` (8.6). The last column or row of an odd-sized level half-covers white.
 */
function halve(source: OffscreenCanvas): OffscreenCanvas {
  const width = Math.ceil(source.width / 2);
  const height = Math.ceil(source.height / 2);
  const canvas = makeCanvas(width, height);
  const ctx = context(canvas, { alpha: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'low';
  ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, source.width / 2, source.height / 2);
  return canvas;
}

function greyOfPixels(d: Uint8ClampedArray, out: Uint8Array, offset: number): void {
  for (let i = 0, n = d.length / 4; i < n; i++) out[offset + i] = Math.round(0.299 * (d[4 * i] ?? 0) + 0.587 * (d[4 * i + 1] ?? 0) + 0.114 * (d[4 * i + 2] ?? 0));
}

/** The whole canvas as grey bytes, read in strips. */
function readGrey(canvas: OffscreenCanvas): GreyImage {
  const ctx = context(canvas);
  const data = new Uint8Array(canvas.width * canvas.height);
  for (let y = 0; y < canvas.height; y += TILE_SIZE) {
    const h = Math.min(TILE_SIZE, canvas.height - y);
    greyOfPixels(ctx.getImageData(0, y, canvas.width, h).data, data, y * canvas.width);
  }
  return { width: canvas.width, height: canvas.height, data };
}

/** Read-back of a rendered block (8.11 Q2, Q5): its lowest alpha and how many pixels are darker than 200. */
function scanBlock(canvas: OffscreenCanvas): { minAlpha: number; dark: number } {
  const ctx = context(canvas);
  let minAlpha = 255;
  let dark = 0;
  for (let y = 0; y < canvas.height; y += TILE_SIZE) {
    const h = Math.min(TILE_SIZE, canvas.height - y);
    const d = ctx.getImageData(0, y, canvas.width, h).data;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3] ?? 0;
      if (a < minAlpha) minAlpha = a;
      if (0.299 * (d[i] ?? 0) + 0.587 * (d[i + 1] ?? 0) + 0.114 * (d[i + 2] ?? 0) < DARK_BELOW) dark++;
    }
  }
  return { minAlpha, dark };
}

function countDark(image: GreyImage, rect: Rect): number {
  let n = 0;
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) if ((image.data[y * image.width + x] ?? 255) < DARK_BELOW) n++;
  }
  return n;
}

// ---- tiles ---------------------------------------------------------------------------------

const ENCODERS = 4;
const tileCanvases: OffscreenCanvas[] = [];

function blobOptions(format: TileFormat): ImageEncodeOptions {
  // 8.7: WebP lossless is exact; JPEG 0.9 for continuous tone.
  return format === 'webp-lossless' ? { type: 'image/webp', quality: 1 } : { type: 'image/jpeg', quality: JPEG_QUALITY };
}

/**
 * Cuts a level picture, or the part of one that starts at tile (originCol, originRow), into
 * 512 px tiles and encodes them. Edge tiles are cropped, not padded (8.6).
 */
async function encodeTiles(source: OffscreenCanvas, level: number, originCol: number, originRow: number, format: TileFormat): Promise<EncodedTile[]> {
  const jobs: { x: number; y: number; w: number; h: number }[] = [];
  for (let y = 0; y < source.height; y += TILE_SIZE) {
    for (let x = 0; x < source.width; x += TILE_SIZE) jobs.push({ x, y, w: Math.min(TILE_SIZE, source.width - x), h: Math.min(TILE_SIZE, source.height - y) });
  }
  const out = new Array<EncodedTile>(jobs.length);
  let next = 0;
  const run = async (slot: number): Promise<void> => {
    const canvas = (tileCanvases[slot] ??= makeCanvas(TILE_SIZE, TILE_SIZE));
    for (;;) {
      const index = next++;
      const job = jobs[index];
      if (job === undefined) return;
      if (canvas.width !== job.w || canvas.height !== job.h) {
        canvas.width = job.w;
        canvas.height = job.h;
      }
      const ctx = context(canvas, { alpha: false });
      ctx.drawImage(source, job.x, job.y, job.w, job.h, 0, 0, job.w, job.h);
      const blob = await canvas.convertToBlob(blobOptions(format));
      out[index] = { level, col: originCol + job.x / TILE_SIZE, row: originRow + job.y / TILE_SIZE, bytes: await blob.arrayBuffer() };
    }
  };
  await Promise.all(Array.from({ length: Math.min(ENCODERS, jobs.length) }, (_, slot) => run(slot)));
  return out;
}

// ---- state ---------------------------------------------------------------------------------

interface SheetState {
  readonly page: PDFPageProxy;
  readonly scale: number;
  readonly width: number;
  readonly height: number;
  readonly info: PyramidInfo;
  readonly format: TileFormat;
  readonly overviewLevel: number;
  /** The overview level's picture, for the ink check of 8.11 Q5. */
  readonly overviewGrey: GreyImage;
  /** The whole sheet's level-3 picture (8.7 step 5), and the blocks drawn into it. Null when the pyramid ends at level 3 or below. */
  readonly level3: { readonly canvas: OffscreenCanvas; readonly blocks: Set<number> } | null;
  blockCanvas: OffscreenCanvas | null;
}

let open: OpenDocument | null = null;
let sheet: SheetState | null = null;

/**
 * For the ink-check test of 8.12 only: called with a block's canvas after pdf.js has drawn
 * it and before it is checked (8.11 Q2, Q5); the picture it returns, if any, is checked and
 * cut instead. The program's own worker never sets it; the tests' worker
 * (tests/canvas/page/hookedWorker.ts) does, to blank a block.
 */
type BlockHook = (blockIndex: number, canvas: OffscreenCanvas) => OffscreenCanvas | undefined;
let afterBlockRender: BlockHook | null = null;
export function setAfterBlockRender(hook: BlockHook | null): void {
  afterBlockRender = hook;
}

function theDocument(): OpenDocument {
  if (open === null) throw new RasterWorkerError('failed', 'No drawing file is open');
  return open;
}

function dropSheet(): void {
  if (sheet !== null) {
    release(sheet.blockCanvas);
    release(sheet.level3?.canvas);
  }
  sheet = null;
}

export async function closeDocument(): Promise<true> {
  dropSheet();
  const previous = open;
  open = null;
  if (previous !== null) await previous.close();
  return true;
}

export async function openSource(source: SourceRef): Promise<OpenResult> {
  await closeDocument();
  takeWarnings();
  const opened = await openDocument(source);
  open = opened;
  let labels: (string | null)[] | null;
  try {
    const got = await opened.doc.getPageLabels();
    labels = got === null ? null : got.map((l) => (typeof l === 'string' ? l : null));
  } catch {
    labels = null;
  }
  return { pageCount: opened.doc.numPages, labels };
}

// ---- a page --------------------------------------------------------------------------------

interface PageFacts {
  readonly record: PdfPageRecord;
  readonly analysis: PageAnalysis;
}

function pageRecord(page: PDFPageProxy): PdfPageRecord {
  const view = Array.from(page.view);
  if (view.length !== 4 || !view.every((v) => Number.isFinite(v))) throw new RasterWorkerError('damaged', 'A page of the file has no readable size');
  const rotate = (((page.rotate % 360) + 360) % 360) as Rotation;
  if (rotate !== 0 && rotate !== 90 && rotate !== 180 && rotate !== 270) throw new RasterWorkerError('damaged', 'A page of the file has a rotation that is not a quarter turn');
  return { view: [view[0] ?? 0, view[1] ?? 0, view[2] ?? 0, view[3] ?? 0], rotate, userUnit: page.userUnit };
}

/**
 * The page's operator list, without drawing anything: a render into a 1 x 1 canvas whose
 * filter lets no operator run. pdf.js builds the list for the display intent once and keeps
 * it, so the overview and block renders that follow reuse it (and the images it decoded)
 * instead of parsing the page a second time, which `getOperatorList()` would cost.
 */
async function analyzePage(page: PDFPageProxy): Promise<PageFacts> {
  const vp1 = page.getViewport({ scale: 1 });
  let list: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> } | null = null;
  const probe = makeCanvas(1, 1);
  await page.render({
    canvas: probe as unknown as HTMLCanvasElement,
    viewport: vp1,
    operationsFilter: (_index: number, operatorList?: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }) => {
      if (operatorList !== undefined) list = operatorList;
      return false;
    },
  }).promise;
  // A page without operators never calls the filter; asking for the list then costs nothing.
  const got = (list as { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> } | null) ?? (await page.getOperatorList());
  const analysis = analyzeOperatorList(got.fnArray, got.argsArray, pdfjs.OPS, vp1.transform as unknown as Matrix);
  return { record: pageRecord(page), analysis };
}

function tileFormatOf(analysis: PageAnalysis): TileFormat {
  // 8.7: lossless when the page is vector-only or paints nothing but 1-bit image masks.
  // pdfjs-dist 6.5.438 hands every other image over as a decoded bitmap and does not say its
  // bit depth, so such a page counts as continuous tone, as 8.7 rules for that case.
  return analysis.nonMaskPaints === 0 ? 'webp-lossless' : 'jpeg-0.9';
}

/** 8.11 Q3: an image of the page that pdf.js down-sampled, by the rules or by what arrived. */
function reducedSharpness(page: PDFPageProxy, analysis: PageAnalysis): boolean {
  for (const image of analysis.declared) {
    if (downsampledByRule(image)) return true;
    try {
      const pool = image.objId.startsWith('g_') ? page.commonObjs : page.objs;
      if (!pool.has(image.objId)) continue;
      const delivered = pool.get(image.objId) as { width?: unknown; height?: unknown } | null;
      if (delivered !== null && typeof delivered.width === 'number' && typeof delivered.height === 'number' && deliveredSmaller(image, { width: delivered.width, height: delivered.height })) return true;
    } catch {
      // not decoded (yet): the rules above have spoken
    }
  }
  return false;
}

interface Overview {
  /** Level pictures from the overview level up to the higher of the pyramid's top and the thumbnail level. */
  readonly levels: Map<number, OffscreenCanvas>;
  readonly overviewLevel: number;
  readonly thumbnailLevel: number;
  readonly maxLevel: number;
}

/**
 * The overview (8.6): the page rendered directly by pdf.js at `scale / 2^ko` into a canvas
 * of exactly that level's size, then halved up to the top of the pyramid and on to the
 * thumbnail level. Import and the content check of 8.5 both come through here.
 */
async function renderOverview(page: PDFPageProxy, scale: number, width: number, height: number): Promise<Overview> {
  const ko = overviewLevel(width, height);
  const kt = thumbnailLevel(width, height);
  const maxLevel = pyramidInfo(width, height).maxLevel;
  const size = levelSize(width, height, ko);
  const levels = new Map<number, OffscreenCanvas>();
  const base = makeCanvas(size.width, size.height);
  levels.set(ko, base);
  await renderRegion(page, scale / 2 ** ko, { x: 0, y: 0, width: size.width, height: size.height }, base);
  let current = base;
  for (let k = ko + 1; k <= Math.max(kt, maxLevel); k++) {
    current = halve(current);
    levels.set(k, current);
  }
  return { levels, overviewLevel: ko, thumbnailLevel: kt, maxLevel };
}

function releaseOverview(overview: Overview): void {
  for (const canvas of overview.levels.values()) release(canvas);
}

function levelOf(overview: Overview, level: number): OffscreenCanvas {
  const canvas = overview.levels.get(level);
  if (canvas === undefined) throw new Error(`the overview has no level ${String(level)}`);
  return canvas;
}

function warningNotes(warnings: readonly string[]): SheetNote[] {
  return decoderFailures(warnings).map((warning) => ({ kind: 'decode-warning', warning }));
}

/** One page of a file being imported (8.9 step 4). */
export async function importPage(pageIndex: number): Promise<ImportPageResult> {
  const { doc } = theDocument();
  dropSheet();
  takeWarnings();
  const page = await doc.getPage(pageIndex + 1);
  try {
    const facts = await analyzePage(page);
    const chosen = chooseLevel0(facts.analysis.singleImage === null ? [] : [facts.analysis.singleImage], (scale) => page.getViewport({ scale }));
    if (!chosen.ok) {
      // Even at 1 DPI the page has more than 200,000,000 pixels; say what 300 DPI would be.
      throw new RasterWorkerError('too-large', tooLargeMessage((chosen.widthPt * DEFAULT_DPI) / 72, (chosen.heightPt * DEFAULT_DPI) / 72), `page ${String(pageIndex + 1)}: ${String(chosen.widthPt)} x ${String(chosen.heightPt)} pt`);
    }
    const level0 = chosen.level0;
    const overview = await renderOverview(page, level0.pxPerPoint, level0.widthPx, level0.heightPx);
    try {
      const warnings = takeWarnings();
      const notes: SheetNote[] = [];
      const grey = readGrey(levelOf(overview, overview.overviewLevel));
      let dark = false;
      for (const g of grey.data) {
        if (g < DARK_BELOW) {
          dark = true;
          break;
        }
      }
      if (!dark) notes.push({ kind: 'blank-page' });
      if (level0.cappedDpi !== null) notes.push({ kind: 'lowered-resolution', dpi: level0.cappedDpi });
      if (reducedSharpness(page, facts.analysis)) notes.push({ kind: 'reduced-sharpness' });
      notes.push(...warningNotes(warnings));
      const thumbnail = await (await levelOf(overview, overview.thumbnailLevel).convertToBlob({ type: 'image/png' })).arrayBuffer();
      return {
        widthPx: level0.widthPx,
        heightPx: level0.heightPx,
        pxPerInch: level0.pxPerInch,
        pxPerPoint: level0.pxPerPoint,
        pdfPage: facts.record,
        format: tileFormatOf(facts.analysis),
        thumbnailLevel: overview.thumbnailLevel,
        thumbnail,
        notes,
        warnings,
      };
    } finally {
      releaseOverview(overview);
    }
  } finally {
    page.cleanup();
  }
}

async function decodeGrey(bytes: ArrayBuffer): Promise<GreyImage | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  } catch {
    return null;
  }
  try {
    if (bitmap.width * bitmap.height > MAX_CANVAS_PIXELS) return null;
    const canvas = makeCanvas(bitmap.width, bitmap.height);
    const ctx = context(canvas, { alpha: false, willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    const grey = readGrey(canvas);
    release(canvas);
    return grey;
  } finally {
    bitmap.close();
  }
}

/**
 * Start of a render job for a sheet (8.7 step 1): the reproducibility check of 8.5 (size,
 * page box, content) and the overview, whose tiles are the provisional tiles of the set.
 */
export async function beginSheet(args: BeginSheetArgs): Promise<BeginSheetResult> {
  const { doc } = theDocument();
  dropSheet();
  takeWarnings();
  if (args.pageIndex < 0 || args.pageIndex >= doc.numPages) {
    throw new RasterWorkerError('failed', 'The drawing file has fewer pages than when it was added', `page ${String(args.pageIndex + 1)} of ${String(doc.numPages)}`);
  }
  const page = await doc.getPage(args.pageIndex + 1);
  const facts = await analyzePage(page);
  const scale = args.pxPerPoint;

  // Step 2: the size, with the recorded factor.
  const vp = page.getViewport({ scale });
  const width = Math.round(vp.width);
  const height = Math.round(vp.height);
  let check: CheckResult = checkSize({ width: args.widthPx, height: args.heightPx }, { width, height });
  if (width < 1 || height < 1) throw new RasterWorkerError('failed', 'The drawing now comes out at a size that cannot be drawn', `${String(width)} x ${String(height)}`);
  // Step 3: the page box.
  if (check.kind === 'ok') check = checkPageBox(args.pdfPage, facts.record);

  const info = pyramidInfo(width, height);
  const format = tileFormatOf(facts.analysis);
  const overview = await renderOverview(page, scale, width, height);
  try {
    const warnings = takeWarnings();
    // Step 4: the content, against the stored thumbnail. Only when the size and the page box
    // held: after either mismatch the status is already settled.
    if (check.kind === 'ok') {
      if (args.thumbnail === null) {
        check = { kind: 'content-mismatch', what: 'content', detail: 'the stored thumbnail of this sheet is missing, so the drawing could not be compared with it' };
      } else {
        const stored = await decodeGrey(args.thumbnail);
        check = stored === null ? { kind: 'content-mismatch', what: 'content', detail: 'the stored thumbnail of this sheet could not be read' } : checkContent(stored, readGrey(levelOf(overview, overview.thumbnailLevel)));
      }
    }
    const overviewTiles: EncodedTile[] = [];
    for (let k = overview.overviewLevel; k <= overview.maxLevel; k++) overviewTiles.push(...(await encodeTiles(levelOf(overview, k), k, 0, 0, format)));
    const notes: SheetNote[] = [];
    if (reducedSharpness(page, facts.analysis)) notes.push({ kind: 'reduced-sharpness' });
    notes.push(...warningNotes(warnings));

    let level3: SheetState['level3'] = null;
    if (info.maxLevel > BLOCK_TOP_LEVEL) {
      const size = levelSize(width, height, BLOCK_TOP_LEVEL);
      const canvas = makeCanvas(size.width, size.height);
      const ctx = context(canvas, { alpha: false });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, size.width, size.height);
      level3 = { canvas, blocks: new Set() };
    }
    sheet = { page, scale, width, height, info, format, overviewLevel: overview.overviewLevel, overviewGrey: readGrey(levelOf(overview, overview.overviewLevel)), level3, blockCanvas: null };
    return { check, size: { width, height }, format, overviewTiles, notes, warnings };
  } finally {
    releaseOverview(overview);
  }
}

function theSheet(): SheetState {
  if (sheet === null) throw new RasterWorkerError('failed', 'No sheet is being drawn');
  return sheet;
}

/** One block (8.7 steps 2 to 5): render, check, halve to levels 1 to 3, cut, encode. */
export async function renderBlock(blockIndex: number): Promise<RenderBlockResult> {
  const s = theSheet();
  const t0 = performance.now();
  takeWarnings();
  const rect = blockRect(s.width, s.height, blockIndex);
  s.blockCanvas ??= makeCanvas(rect.width, rect.height);
  await renderRegion(s.page, s.scale, rect, s.blockCanvas);
  const warnings = takeWarnings();
  const blockCanvas = afterBlockRender?.(blockIndex, s.blockCanvas) ?? s.blockCanvas;

  // 8.11 Q2: fully opaque. 8.11 Q5: ink where the overview, rendered separately, has ink.
  const scanned = scanBlock(blockCanvas);
  if (scanned.minAlpha !== 255) throw new RasterWorkerError('block-failed', 'A part of the drawing came out transparent', `block ${String(blockIndex)}: lowest alpha ${String(scanned.minAlpha)}`);
  if (scanned.dark === 0) {
    // One overview pixel in from the block's edge: ink of the neighbouring block may bleed
    // into the overview pixels on the border, and must not count against this block.
    const fp = blockFootprintAtLevel(s.width, s.height, blockIndex, s.overviewLevel);
    const inner = { x: fp.x + 1, y: fp.y + 1, width: Math.max(0, fp.width - 2), height: Math.max(0, fp.height - 2) };
    const inOverview = countDark(s.overviewGrey, inner);
    if (inOverview > 0) throw new RasterWorkerError('block-failed', 'A part of the drawing came out blank', `block ${String(blockIndex)}: no ink, the overview has ${String(inOverview)} dark pixels there`);
  }

  const tiles: EncodedTile[] = [];
  const top = blockTopLevel(s.info);
  let current = blockCanvas;
  const made: OffscreenCanvas[] = [];
  try {
    for (let level = 0; level <= top; level++) {
      if (level > 0) {
        current = halve(current);
        made.push(current);
      }
      const f = TILE_SIZE * 2 ** level;
      tiles.push(...(await encodeTiles(current, level, rect.x / f, rect.y / f, s.format)));
    }
    if (s.level3 !== null) {
      // `current` is the block at level 3: one tile, at the block's place in the sheet.
      context(s.level3.canvas).drawImage(current, rect.x / 2 ** BLOCK_TOP_LEVEL, rect.y / 2 ** BLOCK_TOP_LEVEL);
      s.level3.blocks.add(blockIndex);
    }
  } finally {
    for (const canvas of made) release(canvas);
  }
  return { tiles, notes: warningNotes(warnings), warnings, ms: performance.now() - t0 };
}

export function level3Blocks(): number[] {
  const s = theSheet();
  return s.level3 === null ? [] : [...s.level3.blocks].sort((a, b) => a - b);
}

/**
 * Levels 4 to the top (8.7 step 5), halved from the whole sheet's level-3 picture. Blocks
 * that were rendered before this worker began the sheet (a job that was paused, or a worker
 * that was restarted) come in as their stored level-3 tiles.
 */
export async function finishUpper(missing: readonly { readonly blockIndex: number; readonly bytes: ArrayBuffer }[]): Promise<{ tiles: EncodedTile[] }> {
  const s = theSheet();
  if (s.level3 === null) return { tiles: [] };
  const ctx = context(s.level3.canvas);
  for (const m of missing) {
    const rect = blockRect(s.width, s.height, m.blockIndex);
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(new Blob([m.bytes]));
    } catch (err) {
      throw new RasterWorkerError('failed', 'A stored part of the drawing could not be read', `level-3 tile of block ${String(m.blockIndex)}: ${String(err)}`);
    }
    ctx.drawImage(bitmap, rect.x / 2 ** BLOCK_TOP_LEVEL, rect.y / 2 ** BLOCK_TOP_LEVEL);
    bitmap.close();
    s.level3.blocks.add(m.blockIndex);
  }
  const total = blockGrid(s.width, s.height).count;
  for (let i = 0; i < total; i++) {
    if (!s.level3.blocks.has(i)) throw new RasterWorkerError('failed', 'The drawing is not complete yet', `block ${String(i)} has no level-3 picture`);
  }
  const tiles: EncodedTile[] = [];
  let current = s.level3.canvas;
  const made: OffscreenCanvas[] = [];
  try {
    for (const level of upperLevels(s.info)) {
      current = halve(current);
      made.push(current);
      tiles.push(...(await encodeTiles(current, level, 0, 0, s.format)));
    }
  } finally {
    for (const canvas of made) release(canvas);
  }
  return { tiles };
}

// ---- for the self-test -----------------------------------------------------------------------

/** Renders a page of the open document at a scale and counts the dark pixels inside a box. */
export async function darkPixelsInBox(pageIndex: number, scale: number, box: readonly [number, number, number, number]): Promise<{ dark: number; width: number; height: number }> {
  const { doc } = theDocument();
  const page = await doc.getPage(pageIndex + 1);
  try {
    const vp = page.getViewport({ scale });
    const width = Math.round(vp.width);
    const height = Math.round(vp.height);
    const canvas = makeCanvas(width, height);
    try {
      await renderRegion(page, scale, { x: 0, y: 0, width, height }, canvas);
      const grey = readGrey(canvas);
      return { dark: countDark(grey, { x: box[0], y: box[1], width: box[2], height: box[3] }), width, height };
    } finally {
      release(canvas);
    }
  } finally {
    page.cleanup();
  }
}
