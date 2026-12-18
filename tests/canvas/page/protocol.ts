/**
 * What the canvas tests (tests/canvas/*.spec.ts, in Node) and their page (this folder, in
 * the program's window) say to each other. Everything here survives `page.evaluate`: plain
 * JSON values only.
 */
import type { Bounds, PdfPageRecord, TileCoord } from '../../../src/core/index';
import type { FileImportResult, ImportProgress, RasterStatus, SelfTestResult, SheetNote } from '../../../src/raster/api';

/** A square grey window cut out of a picture: its top-left pixel and its bytes in base64. */
export type GreyWindow = readonly [x0: number, y0: number, base64: string];

export interface InitOptions {
  /** The handle of the project whose `sources` folder the host copies drawings into. */
  readonly handle: string;
  readonly projectId: string;
  /** The service's request timeout; default: the service's own (60 s). */
  readonly timeoutMs?: number;
  /**
   * `stuck`: a worker that never answers a request that opens a file. `blank-blocks` and
   * `transparent-blocks`: the program's worker, with every block wiped white or cleared
   * after it was drawn and before it is checked (the test hook of 8.12).
   */
  readonly worker?: 'real' | 'stuck' | 'blank-blocks' | 'transparent-blocks';
  /** Keep the sheet records and the stores of the page's earlier service. */
  readonly keep?: boolean;
  /** How the test Platform lets a source be read: by its ptk:// address, or as bytes only. */
  readonly sourceMode?: 'url' | 'bytes';
}

export interface SheetFacts {
  readonly id: string;
  readonly name: string;
  readonly sourceId: string;
  readonly sourceFile: string;
  readonly sourceByteLength: number;
  readonly pageCount: number;
  readonly pageIndex: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly pxPerInch: number | null;
  readonly pxPerPoint: number | null;
  readonly pdfPage: PdfPageRecord | null;
}

export interface ImportReport {
  readonly results: readonly FileImportResult[];
  /** What `onFile` was given, in order: the outcome of each file. */
  readonly onFile: readonly string[];
  readonly progress: readonly ImportProgress[];
  /** The sheets of the files that were imported, in order. */
  readonly sheets: readonly SheetFacts[];
  readonly ms: number;
}

export interface HandleEvent {
  /** Milliseconds since the handle was opened. */
  readonly t: number;
  readonly status?: RasterStatus;
  /** The levels of the tiles announced, one entry per tile. */
  readonly tileLevels?: readonly number[];
}

export interface HandleReport {
  readonly sheetId: string;
  readonly status: RasterStatus;
  readonly pyramid: { readonly maxLevel: number; readonly levels: readonly { readonly width: number; readonly height: number; readonly cols: number; readonly rows: number }[] };
  readonly notes: readonly SheetNote[];
  readonly events: readonly HandleEvent[];
  /** `has()` over every tile of the pyramid. */
  readonly tiles: { readonly final: number; readonly provisional: number; readonly missing: number };
  /** Milliseconds from opening the handle to the moment the job was at rest; null while it runs. */
  readonly settledMs: number | null;
}

export interface TileStoreReport {
  /** Every write, in order: `<recipeId>/<name>`. */
  readonly writes: readonly string[];
  readonly reads: number;
  readonly indexCalls: number;
  readonly clears: number;
  /** The sets held: recipe id, number of files, bytes, and the manifest as stored. */
  readonly sets: readonly { readonly sheetId: string; readonly recipeId: string; readonly files: number; readonly bytes: number; readonly manifest: unknown }[];
  /** How often each sheet's thumbnail was written. */
  readonly thumbWrites: Readonly<Record<string, number>>;
}

export interface MonitorResult {
  readonly windowMs: number;
  readonly frames: number;
  readonly rafGapMaxMs: number;
  readonly framesOver50ms: number;
  readonly longTasks: number;
  readonly longTaskMaxMs: number;
  readonly longTaskTotalMs: number;
  readonly timerLagMaxMs: number;
}

export interface WindowsResult {
  readonly wins: readonly GreyWindow[];
  /** Windows that lie across a tile border. */
  readonly straddle: number;
  /** Tiles asked for that the handle did not have. */
  readonly missingTiles: number;
  /** `has()` of the tiles read, by state. */
  readonly states: { readonly final: number; readonly provisional: number };
}

export interface CanvasTestApi {
  init(options: InitOptions): Promise<void>;
  selfTest(): Promise<SelfTestResult>;
  /** Imports the named test drawings as one batch. */
  importFixtures(names: readonly string[], options?: { readonly stopAfterPages?: number }): Promise<ImportReport>;
  /** Starts an import and returns at once; `importResult` gives its report when it has ended. */
  importStart(names: readonly string[]): Promise<void>;
  importResult(): Promise<ImportReport>;
  /** Resolves when the import started last has reported `page` of a file of at least that many pages. */
  importReachedPage(page: number): Promise<void>;
  /** The pages the import started last has reported so far, and whether it has ended. */
  importSoFar(): Promise<{ readonly pages: number; readonly ended: boolean }>;
  /** Hands the page the records of sheets imported in an earlier run of the program (the copies are still in the project). */
  adoptSheets(sheets: readonly SheetFacts[]): Promise<void>;
  /** Changes the record of a sheet the page holds, as an edited project file would. */
  patchSheet(sheetId: string, patch: { readonly widthPx?: number; readonly heightPx?: number; readonly view?: readonly [number, number, number, number]; readonly sourceFile?: string }): Promise<void>;
  open(sheetId: string, view?: Bounds): Promise<number>;
  /** Resolves when the handle's render job is at rest: every tile final, or a status that ends the job. */
  settle(handle: number): Promise<HandleReport>;
  /** Resolves when the handle first has a status other than `rendering`, or any tile. */
  firstSign(handle: number): Promise<HandleReport>;
  /** Resolves when the handle has announced a level-0 tile (`block`), or has the status `rendering`. */
  until(handle: number, what: 'block' | 'rendering'): Promise<HandleReport>;
  report(handle: number): Promise<HandleReport>;
  prioritize(handle: number, view: Bounds): Promise<void>;
  closeHandle(handle: number): Promise<void>;
  /** Grey windows round points given in the pixels of `level`, composed from the handle's own tiles. */
  windows(handle: number, level: number, points: readonly (readonly [number, number])[], half: number): Promise<WindowsResult>;
  tileSize(handle: number, coord: TileCoord): Promise<{ readonly width: number; readonly height: number } | null>;
  thumbnail(handle: number): Promise<{ readonly level: number; readonly width: number; readonly height: number } | null>;
  /** Replaces a sheet's stored thumbnail by its 180 degree turn or its mirror image, or removes it. */
  thumbOp(sheetId: string, op: 'turn180' | 'mirror' | 'delete'): Promise<void>;
  /** Empties the tile store (every set). */
  clearTiles(): Promise<void>;
  /** Overwrites one stored tile of the handle's set with bytes that are no picture. */
  spoilTile(handle: number, coord: TileCoord): Promise<void>;
  store(): Promise<TileStoreReport>;
  monitorStart(): Promise<void>;
  monitorStop(): Promise<MonitorResult>;
  logs(): Promise<string[]>;
}
