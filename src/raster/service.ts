/**
 * The raster service (docs/ARCHITECTURE.md 8.2, 8.3, 8.7, 8.8, 8.14): owns the raster
 * worker, the one queue, timeouts and worker restarts; reads and writes the tile cache
 * through `Platform.tiles`; turns tile bytes into `ImageBitmap`s for the engine. It never
 * calls pdf.js: that lives in the worker.
 */
import { pyramidInfo } from '../core/index';
import type { Bounds, Id, IdGenerator, PyramidInfo, Sheet, Size, Source, TileCoord } from '../core/index';
import type { PickedFile, Platform, ProjectHandle, TileManifest, TileSetKey } from '../platform/types';
import type { FileImportResult, ImportProgress, RasterService, RasterServiceOptions, RasterStatus, SelfTestResult, SheetNote, SheetRasterHandle } from './api';
import { blockGrid, blockOfTile, blockTiles, levelTiles, orderBlocks, overviewLevels, thumbnailLevel, upperLevels } from './blocks';
import { BLOCK_TOP_LEVEL, DEFAULT_TIMEOUT_MS } from './constants';
import { importFiles } from './import';
import { BLOCK_FAILURE_MESSAGE, IMPORT_MESSAGES } from './messages';
import { MANIFEST_NAME, chromiumMajor, decodeNote, makeManifest, manifestBytes, mergeNotes, pdfRecipe, tileFileName, tileSetKey } from './recipe';
import type { RecipeKey, TileFormat } from './recipe';
import { allBlocksDone, mismatchStatus, remainingBlocks, tileState } from './status';
import type { EncodedTile, SourceRef } from './worker/protocol';
import { WorkerClient, WorkerFailure, WorkerTimeout } from './workerClient';

/**
 * The one queue (8.2): the worker holds one open document, so one job has it at a time.
 * Render jobs come before an import, the sheet opened last first; an import asks
 * `renderWaiting()` between pages and steps aside.
 */
export class Scheduler {
  #busy = false;
  readonly #render: (() => void)[] = [];
  readonly #import: (() => void)[] = [];

  acquire(kind: 'render' | 'import'): Promise<void> {
    if (!this.#busy) {
      this.#busy = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      (kind === 'render' ? this.#render : this.#import).push(resolve);
    });
  }

  release(): void {
    // The busy flag passes straight to the next job, so nothing can slip in between.
    const next = this.#render.pop() ?? this.#import.shift();
    if (next === undefined) this.#busy = false;
    else next();
  }

  renderWaiting(): boolean {
    return this.#render.length > 0;
  }
}

/** What the import controller and the sheet handles share. */
export interface ServiceContext {
  readonly platform: Platform;
  readonly worker: WorkerClient;
  readonly scheduler: Scheduler;
  readonly timeoutMs: number;
  selfTest(): Promise<SelfTestResult>;
  /** How the worker reads a stored source: its URL, or its bytes when the backend has no URL. */
  sourceRef(project: ProjectHandle, file: string): Promise<{ ref: SourceRef; transfer: Transferable[] }>;
  log(level: 'info' | 'warn' | 'error', message: string): void;
}

export class RasterServiceImpl implements RasterService, ServiceContext {
  readonly platform: Platform;
  readonly worker: WorkerClient;
  readonly scheduler = new Scheduler();
  readonly timeoutMs: number;
  #selfTest: Promise<SelfTestResult> | null = null;

  constructor(platform: Platform, options: RasterServiceOptions) {
    this.platform = platform;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const url = options.workerUrl;
    this.worker = new WorkerClient(
      url !== undefined
        ? () => new Worker(url, { type: 'module', name: 'ptk-raster' })
        : // The literal form the bundler recognises: it builds the worker and its imports as their own files.
          () => new Worker(new URL('./worker/rasterWorker.ts', import.meta.url), { type: 'module', name: 'ptk-raster' }),
    );
  }

  log(level: 'info' | 'warn' | 'error', message: string): void {
    try {
      this.platform.shell.log(level, `raster: ${message}`);
    } catch {
      // the log is never a reason to fail
    }
  }

  selfTest(): Promise<SelfTestResult> {
    this.#selfTest ??= this.#runSelfTest();
    return this.#selfTest;
  }

  async #runSelfTest(): Promise<SelfTestResult> {
    await this.scheduler.acquire('render');
    try {
      const report = await this.worker.request('selfTest', undefined, this.timeoutMs);
      const problems = [...report.assets.problems, ...report.canary.problems];
      if (report.assets.ok && report.canary.ok) {
        this.log('info', `self-test passed: ${String(report.assets.files)} program files checked, canary drawn`);
        return { ok: true };
      }
      const reason = problems.join('; ') || 'the self-test failed';
      this.log('error', `self-test FAILED: ${reason}`);
      return { ok: false, reason };
    } catch (err) {
      const reason = err instanceof WorkerTimeout ? 'the self-test did not finish in time' : err instanceof WorkerFailure ? `${err.message}${err.detail !== undefined ? ` (${err.detail})` : ''}` : String(err);
      this.log('error', `self-test FAILED: ${reason}`);
      return { ok: false, reason };
    } finally {
      this.scheduler.release();
    }
  }

  async sourceRef(project: ProjectHandle, file: string): Promise<{ ref: SourceRef; transfer: Transferable[] }> {
    const reader = this.platform.sources.reader(project, file);
    if (reader.url !== null) return { ref: { kind: 'url', url: reader.url }, transfer: [] };
    const size = await reader.size();
    const data = await reader.read(0, size);
    return { ref: { kind: 'data', data }, transfer: [data] };
  }

  importFiles(
    project: ProjectHandle,
    files: readonly PickedFile[],
    ids: IdGenerator,
    onProgress: (p: ImportProgress) => void,
    onFile: (r: FileImportResult) => void,
    signal?: AbortSignal,
  ): Promise<FileImportResult[]> {
    return importFiles(this, project, files, ids, onProgress, onFile, signal);
  }

  openSheet(project: ProjectHandle, projectId: Id, sheet: Sheet, source: Source): SheetRasterHandle {
    return new SheetHandle(this, project, projectId, sheet, source);
  }
}

interface Change {
  tiles?: readonly TileCoord[];
  status?: RasterStatus;
}

/** How often one handle rebuilds a set it found unreadable before it gives up. */
const MAX_REBUILDS = 2;
/** How many unreadable stored tiles one handle answers by drawing again before it gives up. */
const MAX_BREAKS = 16;

function sameStatus(a: RasterStatus, b: RasterStatus): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function tileCoords(tiles: readonly EncodedTile[]): TileCoord[] {
  return tiles.map((t) => ({ level: t.level, col: t.col, row: t.row }));
}

class SheetHandle implements SheetRasterHandle {
  readonly sheetId: Id;
  readonly #ctx: ServiceContext;
  readonly #project: ProjectHandle;
  readonly #projectId: Id;
  readonly #sheet: Sheet;
  readonly #source: Source;
  readonly #listeners = new Set<(change: Change) => void>();

  /** The set in use: the recorded recipe's, or after a size mismatch the one of the size that came out. */
  #recipe: RecipeKey;
  #set: TileSetKey;
  #info: PyramidInfo;
  #size: Size;
  #manifest: TileManifest | null = null;
  #status: RasterStatus;
  /** The mismatch the check of 8.5 found in this handle's life; it outlives the job. */
  #mismatch: RasterStatus | null = null;
  #view: Bounds | null = null;
  #closed = false;
  #jobRunning = false;
  /** Blocks whose stored tiles turned out unreadable (8.11 E1), and whether the whole set did. */
  readonly #brokenBlocks = new Set<number>();
  #brokenSet = false;
  #rebuilds = 0;
  #breaks = 0;

  constructor(ctx: ServiceContext, project: ProjectHandle, projectId: Id, sheet: Sheet, source: Source) {
    this.#ctx = ctx;
    this.#project = project;
    this.#projectId = projectId;
    this.#sheet = sheet;
    this.#source = source;
    this.sheetId = sheet.id;
    const { widthPx, heightPx } = sheet.raster;
    this.#recipe = this.#recipeFor(widthPx, heightPx);
    this.#set = tileSetKey(projectId, sheet.id, this.#recipe);
    this.#info = pyramidInfo(widthPx, heightPx);
    this.#size = { width: widthPx, height: heightPx };
    this.#status = { kind: 'rendering', blocksDone: 0, blocksTotal: blockGrid(widthPx, heightPx).count };
    void this.#start();
  }

  #recipeFor(widthPx: number, heightPx: number): RecipeKey {
    return pdfRecipe({
      chromium: chromiumMajor(navigator.userAgent),
      file: this.#source.file,
      byteLength: this.#source.byteLength,
      pageIndex: this.#sheet.source.pageIndex,
      widthPx,
      heightPx,
      pxPerPoint: this.#sheet.raster.pxPerPoint ?? 0,
    });
  }

  // ---- the interface -----------------------------------------------------------------------

  pyramid(): PyramidInfo {
    return this.#info;
  }

  status(): RasterStatus {
    return this.#status;
  }

  notes(): readonly SheetNote[] {
    const out: SheetNote[] = [];
    for (const text of this.#manifest?.notes ?? []) {
      const note = decodeNote(text);
      if (note !== null) out.push(note);
    }
    return out;
  }

  has(coord: TileCoord): 'final' | 'provisional' | 'missing' {
    if (this.#brokenSet) return 'missing';
    const state = tileState(this.#manifest, this.#info, coord);
    if (state === 'final' && coord.level <= BLOCK_TOP_LEVEL && this.#brokenBlocks.size > 0) {
      const block = blockOfTile(this.#size.width, this.#size.height, coord);
      if (block !== null && this.#brokenBlocks.has(block)) return 'missing';
    }
    return state;
  }

  async getTile(coord: TileCoord, signal: AbortSignal): Promise<ImageBitmap | null> {
    if (signal.aborted) return null;
    const manifest = this.#manifest;
    const state = this.has(coord);
    if (manifest === null || state === 'missing') return null;
    const set = this.#set;
    let blob: Blob | null;
    try {
      blob = await this.#ctx.platform.tiles.read({ set, name: tileFileName(coord, manifest.format) });
    } catch (err) {
      this.#ctx.log('warn', `tile ${String(coord.level)}/${String(coord.col)}_${String(coord.row)} of sheet ${this.sheetId} could not be read: ${String(err)}`);
      blob = null;
    }
    if (signal.aborted) return null;
    let bitmap: ImageBitmap | null = null;
    if (blob !== null) {
      try {
        // Default options: no colour conversion, no resize, no orientation handling [CV B2].
        bitmap = await createImageBitmap(blob);
      } catch {
        bitmap = null;
      }
    }
    if (bitmap === null) {
      // 8.11 E1: a tile the manifest lists but that is missing or does not decode.
      if (set === this.#set && !this.#closed) this.#tileBroken(coord, state);
      return null;
    }
    if (signal.aborted) {
      bitmap.close();
      return null;
    }
    return bitmap;
  }

  async getThumbnail(): Promise<{ level: number; bitmap: ImageBitmap } | null> {
    if (this.#mismatch !== null) return null;
    let blob: Blob | null;
    try {
      blob = await this.#ctx.platform.thumbs.read(this.#project, this.sheetId);
    } catch {
      blob = null;
    }
    if (blob === null) return null;
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      return null;
    }
    // The check may have ended while the picture was being read; the thumbnail belongs to the recorded picture.
    if ((this.#mismatch as RasterStatus | null) !== null) {
      bitmap.close();
      return null;
    }
    return { level: thumbnailLevel(this.#sheet.raster.widthPx, this.#sheet.raster.heightPx), bitmap };
  }

  prioritize(sheetBounds: Bounds): void {
    this.#view = sheetBounds;
  }

  onChange(cb: (change: Change) => void): () => void {
    this.#listeners.add(cb);
    return () => {
      this.#listeners.delete(cb);
    };
  }

  close(): void {
    this.#closed = true;
    this.#listeners.clear();
  }

  // ---- inside ------------------------------------------------------------------------------

  #emit(change: Change): void {
    if (this.#closed) return;
    for (const cb of [...this.#listeners]) {
      try {
        cb(change);
      } catch (err) {
        this.#ctx.log('error', `a listener of sheet ${this.sheetId} threw: ${String(err)}`);
      }
    }
  }

  #setStatus(status: RasterStatus, tiles?: readonly TileCoord[]): void {
    const changed = !sameStatus(status, this.#status);
    this.#status = status;
    if (changed || (tiles !== undefined && tiles.length > 0)) this.#emit({ ...(tiles !== undefined && tiles.length > 0 ? { tiles } : {}), ...(changed ? { status } : {}) });
  }

  /** The status while the job runs and when it ends well. */
  #progressStatus(): RasterStatus {
    if (this.#mismatch !== null) return this.#mismatch;
    const manifest = this.#manifest;
    if (manifest?.complete === true) return { kind: 'ready' };
    return { kind: 'rendering', blocksDone: manifest?.blocksDone.length ?? 0, blocksTotal: blockGrid(this.#size.width, this.#size.height).count };
  }

  /** First look at the cache (8.3 step 2): a complete set is used as it is; anything else queues the render job. */
  async #start(): Promise<void> {
    try {
      this.#manifest = await this.#ctx.platform.tiles.index(this.#set);
    } catch (err) {
      this.#fail(err);
      return;
    }
    if (this.#closed) return;
    if (this.#manifest?.complete === true) {
      // 8.5, last bullet: those tiles are the ones the takeoff was drawn on; no check runs.
      this.#setStatus({ kind: 'ready' });
      return;
    }
    this.#setStatus(this.#progressStatus());
    void this.#runJob();
  }

  #tileBroken(coord: TileCoord, state: 'final' | 'provisional'): void {
    const block = coord.level <= BLOCK_TOP_LEVEL && state === 'final' ? blockOfTile(this.#size.width, this.#size.height, coord) : null;
    if (this.#status.kind === 'failed') return;
    if (++this.#breaks > MAX_BREAKS) {
      this.#fail(new Error('the stored tiles of this drawing cannot be read back'));
      return;
    }
    if (block !== null) {
      if (this.#brokenBlocks.has(block)) return;
      this.#brokenBlocks.add(block);
    } else {
      if (this.#brokenSet) return;
      this.#brokenSet = true;
    }
    this.#ctx.log('warn', `sheet ${this.sheetId}: stored tile ${String(coord.level)}/${String(coord.col)}_${String(coord.row)} is missing or does not decode; ${block !== null ? `block ${String(block)} is drawn again` : 'the tile set is built again'}`);
    void this.#runJob();
  }

  async #runJob(): Promise<void> {
    if (this.#jobRunning || this.#closed) return;
    this.#jobRunning = true;
    try {
      const selfTest = await this.#ctx.selfTest();
      if (!selfTest.ok) {
        this.#setStatus({ kind: 'program-damaged' });
        return;
      }
      await this.#ctx.scheduler.acquire('render');
      try {
        while (!this.#closed && (await this.#pass()));
      } finally {
        try {
          await this.#ctx.worker.request('close', undefined, this.#ctx.timeoutMs);
        } catch {
          // a worker that was ended holds no document
        }
        this.#ctx.scheduler.release();
      }
    } catch (err) {
      this.#fail(err);
    } finally {
      this.#jobRunning = false;
    }
    // A tile reported unreadable while the job was ending.
    if (!this.#closed && (this.#brokenSet || this.#brokenBlocks.size > 0) && this.#status.kind !== 'failed' && this.#status.kind !== 'source-missing') void this.#runJob();
  }

  #fail(err: unknown): void {
    let status: RasterStatus;
    if (err instanceof WorkerTimeout) status = { kind: 'failed', message: IMPORT_MESSAGES['not-responding'], detail: err.message };
    else if (err instanceof WorkerFailure) {
      if (err.kind === 'source-missing') status = { kind: 'source-missing', file: this.#source.file };
      else if (err.kind === 'block-failed') status = { kind: 'failed', message: BLOCK_FAILURE_MESSAGE, detail: `${err.message}${err.detail !== undefined ? ` (${err.detail})` : ''}` };
      else if (err.kind === 'password') status = { kind: 'failed', message: 'The drawing file for this sheet is now locked with a password, so it could not be drawn.', ...(err.detail !== undefined ? { detail: err.detail } : {}) };
      else if (err.kind === 'damaged') status = { kind: 'failed', message: 'The drawing file for this sheet is damaged, so it could not be drawn.', ...(err.detail !== undefined ? { detail: err.detail } : {}) };
      else status = { kind: 'failed', message: `This drawing could not be drawn: ${err.message}.`.replace(/\.\.$/, '.'), ...(err.detail !== undefined ? { detail: err.detail } : {}) };
    } else {
      const e = err instanceof Error ? err : new Error(String(err));
      status = { kind: 'failed', message: `This drawing could not be drawn: ${e.message}.`.replace(/\.\.$/, '.'), detail: e.stack ?? e.message };
    }
    this.#ctx.log('error', `sheet ${this.sheetId}: ${status.kind}: ${'message' in status ? status.message : ''} ${'detail' in status && status.detail !== undefined ? status.detail : ''}`);
    this.#setStatus(status);
  }

  async #writeTiles(tiles: readonly EncodedTile[], format: TileFormat): Promise<void> {
    const set = this.#set;
    await Promise.all(tiles.map((t) => this.#ctx.platform.tiles.write({ set, name: tileFileName(t, format) }, t.bytes)));
  }

  #needManifest(): TileManifest {
    if (this.#manifest === null) throw new Error('the tile set has no manifest');
    return this.#manifest;
  }

  /** Tiles first, then the manifest that lists them (8.7 step 6). */
  async #writeManifest(next: { format: TileFormat; complete: boolean; blocksDone: readonly number[]; provisionalLevels: readonly number[]; notes: readonly SheetNote[] }): Promise<void> {
    const now = new Date().toISOString();
    const manifest = makeManifest({ recipe: this.#recipe, ...next, createdAt: this.#manifest?.createdAt ?? now, now });
    await this.#ctx.platform.tiles.write({ set: this.#set, name: MANIFEST_NAME }, manifestBytes(manifest));
    this.#manifest = manifest;
  }

  /**
   * One pass of the render job (8.7), holding the worker: open, check, overview, blocks,
   * upper levels. Returns true when the pass has to be made again (the set was found
   * unreadable and was cleared).
   */
  async #pass(): Promise<boolean> {
    const { platform, worker, timeoutMs } = this.#ctx;

    // A handle of the same sheet that was closed a moment ago may have finished a block
    // since this one looked: read the manifest again now that the worker is ours.
    this.#manifest = await platform.tiles.index(this.#set);
    if (this.#brokenSet) {
      if (++this.#rebuilds > MAX_REBUILDS) throw new Error('the stored tiles of this drawing cannot be read back');
      await platform.tiles.clear(this.#set);
      this.#manifest = null;
      this.#brokenSet = false;
      this.#brokenBlocks.clear();
    }
    if (this.#manifest?.complete === true && this.#brokenBlocks.size === 0) {
      this.#setStatus(this.#progressStatus());
      return false;
    }

    // 1. Open the source and run the reproducibility check, which also renders the overview.
    const { ref, transfer } = await this.#ctx.sourceRef(this.#project, this.#source.file);
    await worker.request('open', { source: ref }, timeoutMs, transfer);
    let stored: ArrayBuffer | null = null;
    const thumb = await platform.thumbs.read(this.#project, this.sheetId);
    if (thumb !== null) stored = await thumb.arrayBuffer();
    const raster = this.#sheet.raster;
    if (raster.pxPerPoint === null || raster.pdfPage === null) throw new Error('this sheet is not a PDF page; this version draws PDF pages only');
    const begun = await worker.request(
      'beginSheet',
      { pageIndex: this.#sheet.source.pageIndex, widthPx: raster.widthPx, heightPx: raster.heightPx, pxPerPoint: raster.pxPerPoint, pdfPage: raster.pdfPage, thumbnail: stored },
      timeoutMs,
      stored !== null ? [stored] : [],
    );
    for (const warning of begun.warnings) this.#ctx.log('warn', `sheet ${this.sheetId}: pdf.js: ${warning}`);

    // On a mismatch the tiles are made at the size that came out, in a set of their own (8.5).
    this.#mismatch = mismatchStatus(begun.check);
    if (begun.size.width !== this.#size.width || begun.size.height !== this.#size.height) {
      this.#recipe = this.#recipeFor(begun.size.width, begun.size.height);
      this.#set = tileSetKey(this.#projectId, this.sheetId, this.#recipe);
      this.#info = pyramidInfo(begun.size.width, begun.size.height);
      this.#size = { width: begun.size.width, height: begun.size.height };
      this.#manifest = await platform.tiles.index(this.#set);
      this.#brokenBlocks.clear();
    }
    const { width: widthPx, height: heightPx } = this.#size;
    const format = this.#manifest?.format ?? begun.format;

    // The overview: the provisional tiles of a new set.
    let notes = mergeNotes(this.notes(), begun.notes);
    if (this.#manifest === null) {
      await this.#writeTiles(begun.overviewTiles, format);
      await this.#writeManifest({ format, complete: false, blocksDone: [], provisionalLevels: overviewLevels(widthPx, heightPx), notes });
      this.#setStatus(this.#progressStatus(), tileCoords(begun.overviewTiles));
    } else {
      if (this.#brokenBlocks.size > 0 || notes.length !== this.#manifest.notes.length) {
        const broken = this.#brokenBlocks;
        await this.#writeManifest({ format, complete: false, blocksDone: this.#manifest.blocksDone.filter((b) => !broken.has(b)), provisionalLevels: this.#manifest.provisionalLevels, notes });
        this.#brokenBlocks.clear();
      }
      this.#setStatus(this.#progressStatus());
    }

    // 2 to 4. Blocks, nearest the view first.
    for (;;) {
      if (this.#closed) return false; // paused after the current block; its finished blocks stay valid
      if (this.#brokenSet) return true;
      let manifest = this.#needManifest();
      if (this.#brokenBlocks.size > 0) {
        const broken = new Set(this.#brokenBlocks);
        this.#brokenBlocks.clear();
        await this.#writeManifest({ format, complete: false, blocksDone: manifest.blocksDone.filter((b) => !broken.has(b)), provisionalLevels: manifest.provisionalLevels, notes });
        manifest = this.#needManifest();
      }
      const remaining = remainingBlocks(manifest, widthPx, heightPx);
      const next = orderBlocks(widthPx, heightPx, remaining, this.#view)[0];
      if (next === undefined) break;
      const block = await worker.request('renderBlock', { blockIndex: next }, timeoutMs);
      for (const warning of block.warnings) this.#ctx.log('warn', `sheet ${this.sheetId}: block ${String(next)}: pdf.js: ${warning}`);
      notes = mergeNotes(notes, block.notes);
      await this.#writeTiles(block.tiles, format);
      await this.#writeManifest({ format, complete: false, blocksDone: [...manifest.blocksDone, next], provisionalLevels: manifest.provisionalLevels, notes });
      this.#setStatus(this.#progressStatus(), tileCoords(block.tiles));
    }

    // 5. Levels 4 to the top, from the whole sheet's level-3 picture.
    const manifest = this.#needManifest();
    if (!allBlocksDone(manifest)) throw new Error('the blocks of this drawing are not all drawn');
    let upper: readonly EncodedTile[] = [];
    const upperDone = manifest.provisionalLevels.length === 0;
    if (!upperDone && upperLevels(this.#info).length > 0) {
      const held = new Set(await worker.request('level3Blocks', undefined, timeoutMs));
      const missing: { blockIndex: number; bytes: ArrayBuffer }[] = [];
      const total = blockGrid(widthPx, heightPx).count;
      for (let blockIndex = 0; blockIndex < total; blockIndex++) {
        if (held.has(blockIndex)) continue;
        // Up to level 3 a block is one tile at the block's place.
        const coord = blockTiles(this.#info, widthPx, heightPx, blockIndex).find((t) => t.level === BLOCK_TOP_LEVEL);
        const blob = coord === undefined ? null : await platform.tiles.read({ set: this.#set, name: tileFileName(coord, format) });
        if (blob === null) {
          // The stored picture of a finished block is gone: draw that block again.
          this.#brokenBlocks.add(blockIndex);
          continue;
        }
        missing.push({ blockIndex, bytes: await blob.arrayBuffer() });
      }
      if (this.#brokenBlocks.size > 0) return true;
      const made = await worker.request(
        'finishUpper',
        { missing },
        timeoutMs,
        missing.map((m) => m.bytes),
      );
      upper = made.tiles;
      await this.#writeTiles(upper, format);
    }
    // 6. Complete. A set whose picture does not match the stored thumbnail at the recorded
    // size shares its folder with the set the takeoff was drawn on, so it is never marked
    // complete: every open then runs the check again instead of trusting the cache.
    const sameSizeMismatch = this.#mismatch !== null && this.#mismatch.kind !== 'size-mismatch';
    await this.#writeManifest({ format, complete: !sameSizeMismatch, blocksDone: manifest.blocksDone, provisionalLevels: [], notes });
    const changed = upperDone ? [] : upperLevels(this.#info).length > 0 ? tileCoords(upper) : manifest.provisionalLevels.flatMap((level) => levelTiles(this.#info, level));
    this.#setStatus(this.#progressStatus(), changed);
    return this.#brokenSet || this.#brokenBlocks.size > 0;
  }
}
