/**
 * The messages between the raster service (the page's main thread) and the raster worker.
 * Private to src/raster (docs/ARCHITECTURE.md 8.14).
 *
 *   page   -> worker   { id, op, args }
 *   worker -> page     { id, ok: true, result } | { id, ok: false, error }
 *   worker -> page     { hello: 'ptk-raster', pdfjsVersion }      once, when it is ready
 *
 * The worker runs ONE request at a time, in the order asked, and holds at most one open
 * document (8.2). Messages that carry `targetName` belong to pdf.js and are ignored.
 */
import type { PdfPageRecord, Size } from '../../core/index';
import type { SheetNote } from '../api';
import type { TileFormat } from '../recipe';
import type { CheckResult } from '../status';

/** Where the worker reads a source from: a URL it fetches by byte range, or the bytes themselves. */
export type SourceRef = { readonly kind: 'url'; readonly url: string } | { readonly kind: 'data'; readonly data: ArrayBuffer };

export interface EncodedTile {
  readonly level: number;
  readonly col: number;
  readonly row: number;
  readonly bytes: ArrayBuffer;
}

export interface OpenResult {
  readonly pageCount: number;
  /** `getPageLabels()`: one entry per page, or null when the file has none. */
  readonly labels: readonly (string | null)[] | null;
}

/** One page of a file being imported (8.9 step 4). */
export interface ImportPageResult {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly pxPerInch: number;
  readonly pxPerPoint: number;
  readonly pdfPage: PdfPageRecord;
  readonly format: TileFormat;
  /** The thumbnail level `kt` and its picture as PNG bytes. */
  readonly thumbnailLevel: number;
  readonly thumbnail: ArrayBuffer;
  readonly notes: readonly SheetNote[];
  /** Every warning captured while the page was processed (for the log). */
  readonly warnings: readonly string[];
}

export interface BeginSheetArgs {
  readonly pageIndex: number;
  /** The recorded level 0 of the sheet. */
  readonly widthPx: number;
  readonly heightPx: number;
  readonly pxPerPoint: number;
  readonly pdfPage: PdfPageRecord;
  /** The stored thumbnail (PNG bytes), the reference of the content check; null when there is none. */
  readonly thumbnail: ArrayBuffer | null;
}

export interface BeginSheetResult {
  readonly check: CheckResult;
  /** The size the tiles are made at: the recorded one, or the one that came out (8.5). */
  readonly size: Size;
  readonly format: TileFormat;
  /** The overview levels as tiles, to be stored as provisional. */
  readonly overviewTiles: readonly EncodedTile[];
  readonly notes: readonly SheetNote[];
  readonly warnings: readonly string[];
}

export interface RenderBlockResult {
  readonly tiles: readonly EncodedTile[];
  readonly notes: readonly SheetNote[];
  readonly warnings: readonly string[];
  readonly ms: number;
}

export interface SelfTestReport {
  readonly assets: { readonly ok: boolean; readonly files: number; readonly problems: readonly string[] };
  readonly canary: { readonly ok: boolean; readonly problems: readonly string[] };
}

/** Each operation: its argument and its result. */
export interface WorkerOps {
  selfTest: [undefined, SelfTestReport];
  open: [{ readonly source: SourceRef }, OpenResult];
  importPage: [{ readonly pageIndex: number }, ImportPageResult];
  beginSheet: [BeginSheetArgs, BeginSheetResult];
  renderBlock: [{ readonly blockIndex: number }, RenderBlockResult];
  /** The blocks whose level-3 picture the worker holds for the sheet begun last. */
  level3Blocks: [undefined, number[]];
  /** Makes levels 4 to the top from the level-3 picture; `missing` supplies the blocks the worker does not hold. */
  finishUpper: [{ readonly missing: readonly { readonly blockIndex: number; readonly bytes: ArrayBuffer }[] }, { readonly tiles: readonly EncodedTile[] }];
  close: [undefined, true];
}
export type WorkerOpName = keyof WorkerOps;

/** Why a request failed, so the service can choose the outcome of 8.9 or the status of 8.14. */
export type WorkerErrorKind =
  | 'password' // PasswordException
  | 'damaged' // InvalidPDFException
  | 'source-missing' // the source answered "not found"
  | 'too-large' // a page that does not fit 200 MP even at 1 DPI
  | 'block-failed' // 8.11 Q2, Q5: a block came out transparent or blank
  | 'failed';

export interface WorkerErrorInfo {
  readonly kind: WorkerErrorKind;
  readonly message: string;
  readonly detail?: string;
}

export interface WorkerRequest {
  readonly id: number;
  readonly op: WorkerOpName;
  readonly args: unknown;
}

export type WorkerResponse = { readonly id: number; readonly ok: true; readonly result: unknown } | { readonly id: number; readonly ok: false; readonly error: WorkerErrorInfo };

export interface WorkerHello {
  readonly hello: 'ptk-raster';
  readonly pdfjsVersion: string;
}

/** An error the worker raises on purpose, with its kind. */
export class RasterWorkerError extends Error {
  override name = 'RasterWorkerError';
  constructor(
    readonly kind: WorkerErrorKind,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}
