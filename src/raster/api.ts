/**
 * The raster pipeline's public interface (docs/ARCHITECTURE.md 8.14): turning a drawing
 * file into tiles, off the UI thread. The rest of the program talks to the pipeline only
 * through this file.
 *
 * Bare slice (docs/PLAN.md 1b): PDF files only. Image and TIFF import, Stop over several
 * files, the source identity check (`source-changed`) and the split of `source-missing` /
 * `source-unreadable` are later in Phase 1; their types are here already.
 */
import type { Bounds, Id, IdGenerator, ImportSheetsArgs, PyramidInfo, Sheet, Size, Source, TileCoord } from '../core/index';
import type { PickedFile, Platform, ProjectHandle } from '../platform/types';
import { RasterServiceImpl } from './service';

export { hidesTakeoff } from './status';
export { statusMessage } from './messages';

export interface RasterServiceOptions {
  /** The raster worker's script, when it is not the one bundled with this module (tests). */
  readonly workerUrl?: URL;
  /** Timeout of one worker request: open, one page, one block. Default 60 s (8.11 Q6). */
  readonly timeoutMs?: number;
}

export function createRasterService(platform: Platform, options?: RasterServiceOptions): RasterService {
  return new RasterServiceImpl(platform, options ?? {});
}

export type SelfTestResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface RasterService {
  /** Start-up asset check and canary (8.11 Q1). Resolves once; later calls return the same result. */
  selfTest(): Promise<SelfTestResult>;
  /**
   * Import a batch (8.9), one file at a time, in the order given. For each file: make the
   * source id, copy the file into sources\ (Platform.sources.add, step 1), probe the copy and
   * build its import command. A file is copied only when its turn comes. onFile gets each
   * file's result as soon as that file ends, so the caller can dispatch its command then
   * (step 5). Resolves with those same results, in order, when the batch ends. After Stop
   * (signal) the list holds only the files that ended; the unfinished file and the files not
   * started have no result. Waits for selfTest() before any PDF work; PDFs get
   * 'program-damaged' if it failed.
   */
  importFiles(
    project: ProjectHandle,
    files: readonly PickedFile[],
    ids: IdGenerator,
    onProgress: (p: ImportProgress) => void,
    onFile: (r: FileImportResult) => void,
    signal?: AbortSignal,
  ): Promise<FileImportResult[]>;
  /** Raster access for one sheet while it is open. */
  openSheet(project: ProjectHandle, projectId: Id, sheet: Sheet, source: Source): SheetRasterHandle;
}

export interface ImportProgress {
  /** 0-based position of the file in this batch. */
  readonly fileIndex: number;
  readonly fileCount: number;
  /** The original name, for display. */
  readonly fileName: string;
  /** 1-based page being processed; 0 while the file is being opened. */
  readonly page: number;
  /** null until the file is open. */
  readonly pageCount: number | null;
}

export type FileImportResult =
  | { readonly outcome: 'imported'; readonly originalName: string; readonly command: ImportSheetsArgs; readonly notes: readonly { readonly sheetId: Id; readonly note: SheetNote }[] }
  | {
      readonly outcome: 'password' | 'damaged' | 'unsupported' | 'too-large' | 'pixels-not-square' | 'not-responding' | 'program-damaged' | 'could-not-copy' | 'failed';
      readonly originalName: string;
      readonly message: string;
      readonly detail?: string;
    };

export type SheetNote =
  | { readonly kind: 'blank-page' }
  | { readonly kind: 'lowered-resolution'; readonly dpi: number }
  | { readonly kind: 'reduced-sharpness' }
  | { readonly kind: 'orientation-not-applied'; readonly tag: number }
  /** 8.11 Q11 */
  | { readonly kind: 'decode-warning'; readonly warning: string };

export interface SheetRasterHandle {
  readonly sheetId: Id;
  /**
   * The pyramid of the RECORDED size; after a mismatch status, of the size the tiles were
   * made at (it can change once, when the check of 8.5 runs; announced through onChange).
   */
  pyramid(): PyramidInfo;
  status(): RasterStatus;
  /** Decoded tile from cache, or null if not rendered yet. Never waits for rendering. Abortable. */
  getTile(coord: TileCoord, signal: AbortSignal): Promise<ImageBitmap | null>;
  /**
   * The thumbnail level kt (never-blank stand-in, 8.6), from the project folder:
   * ceil(W/2^kt) x ceil(H/2^kt), origin 0, 2^kt sheet px per image px; kt may exceed
   * maxLevel. null while a mismatch status holds.
   */
  getThumbnail(): Promise<{ level: number; bitmap: ImageBitmap } | null>;
  /** Persistent notes of this sheet (8.11 Q3, Q11), from the manifest. */
  notes(): readonly SheetNote[];
  /** Which tiles exist and whether they are provisional, from the manifest. */
  has(coord: TileCoord): 'final' | 'provisional' | 'missing';
  /** Render the blocks under these sheet bounds next. */
  prioritize(sheetBounds: Bounds): void;
  /** Called with changed tile keys and with status changes. Returns an unsubscribe function. */
  onChange(cb: (change: { tiles?: readonly TileCoord[]; status?: RasterStatus }) => void): () => void;
  /** Pauses the render job; frees nothing the engine owns. */
  close(): void;
}

export type RasterStatus =
  | { readonly kind: 'ready' }
  | { readonly kind: 'rendering'; readonly blocksDone: number; readonly blocksTotal: number }
  | { readonly kind: 'size-mismatch'; readonly recorded: Size; readonly actual: Size }
  | { readonly kind: 'content-mismatch'; readonly what: 'page-box' | 'content'; readonly detail: string }
  | { readonly kind: 'source-changed'; readonly what: 'byte-length' | 'sha256'; readonly recordedBytes: number; readonly actualBytes: number }
  /** not found (ENOENT) */
  | { readonly kind: 'source-missing'; readonly file: string }
  /** exists but cannot be read; never called missing (section 13); later in Phase 1 */
  | { readonly kind: 'source-unreadable'; readonly file: string; readonly reason: string }
  | { readonly kind: 'program-damaged' }
  | { readonly kind: 'failed'; readonly message: string; readonly detail?: string };
