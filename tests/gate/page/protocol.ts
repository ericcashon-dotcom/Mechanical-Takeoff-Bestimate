/**
 * What the gate's raster code can be asked to do, and what it answers. The same operations
 * run inside the raster worker and, for the comparison of [PR Q4], on the page's main thread.
 * A check names an operation; no code is ever sent to a worker (the policy forbids `eval`).
 */
import type { EvalProbe } from './worker/evalProbe';

/** A square grey window cut out of a picture: its top-left pixel and its bytes in base64. */
export type GreyWindow = readonly [x0: number, y0: number, base64: string];

export interface OpenArgs {
  /** `ptk://project/<handle>/sources/<id>.pdf`. */
  readonly url: string;
  readonly pageNumber?: number;
  /** How the asset folders are named to pdf.js: as text (default) or as URL objects. */
  readonly assetUrls?: 'string' | 'url-object';
  /** Another folder name in place of `wasm` under app://renderer/pdfjs/ (the withholding control). */
  readonly wasmDir?: string;
}
export interface OpenResult {
  readonly numPages: number;
  readonly rotate: number;
  readonly view: readonly number[];
  readonly userUnit: number;
  readonly fileBytes: number;
  readonly openMs: number;
}
export interface SourceStats {
  /** Calls of requestDataRange so far, for the open document. */
  readonly rangeCalls: number;
  /** Bytes read so far, the first 64 KiB included. */
  readonly bytesRead: number;
  readonly fileBytes: number;
  readonly failures: readonly string[];
}
export interface TileStats {
  readonly W: number;
  readonly H: number;
  readonly tiles: number;
  readonly blocks: number;
  readonly totalMs: number;
  readonly bytes: number;
}
export interface WholeResult {
  readonly width: number;
  readonly height: number;
  readonly ms: number;
  readonly wins: readonly GreyWindow[];
  readonly alpha: number;
  /** Share of pixels darker than mid grey. */
  readonly darkShare: number;
}
export interface CompareResult {
  readonly tiles: number;
  readonly pixels: number;
  readonly diffPixels: number;
  readonly maxDiff: number;
  readonly tilesWithDiff: number;
}
export interface FlagVsSidewaysResult {
  readonly pages: readonly { readonly rotate: number; readonly level: readonly [number, number] }[];
  readonly pixels: number;
  readonly darkPixels: number;
  readonly diffPixels: number;
  readonly maxDiff: number;
  readonly sameSize: boolean;
}
export interface OffThreadResult {
  readonly openMs: number;
  readonly thumbMs: number;
  readonly overviewMs: number;
  readonly tileMs: number;
  readonly totalMs: number;
  readonly tiles: number;
  readonly bytes: number;
  /** [width, height, grey bytes in base64] of the 2048 px overview; only when asked for. */
  readonly overview: readonly [number, number, string] | null;
  /** [x, y, grey bytes in base64] of a 2048 px region in the title-block corner at 300 DPI. */
  readonly corner: readonly [number, number, string] | null;
}
export interface ImagePage {
  readonly w: number;
  readonly h: number;
  readonly decodeMs: number;
  readonly compression: number | null;
  readonly photometric: number | null;
  readonly wins: readonly GreyWindow[];
  /** The same windows, composed from the decoded WebP-lossless tiles. */
  readonly tileWins: readonly GreyWindow[];
  readonly tiles: number;
  readonly tileBytes: number;
  readonly tileMs: number;
}
export interface ImageResult {
  readonly bytes: number;
  readonly pages: readonly ImagePage[];
}
export interface DecodeProbe {
  readonly where: 'page' | 'worker';
  /** One entry per (file, option): the decoded size and where the ink is. */
  readonly cases: readonly {
    readonly file: string;
    readonly option: string;
    readonly width: number;
    readonly height: number;
    /** Which end holds the ink block: "left", "right", "top", "bottom" or "none". */
    readonly ink: string;
  }[];
}
export interface PyramidResult {
  readonly width: number;
  readonly height: number;
  readonly maxLevel: number;
  readonly levels: readonly { readonly width: number; readonly height: number }[];
  readonly tiles: number;
  readonly ms: number;
}
export interface WorkerFacts {
  readonly isWorker: boolean;
  readonly pdfjsVersion: string;
  readonly eval: EvalProbe;
  /** The same probe inside the nested parse worker. */
  readonly nestedEval: EvalProbe;
  /** WebAssembly compiled and run where the raster code runs: add(40, 2). */
  readonly wasmAdd: number | string;
  /** Policy violations reported to this thread so far ("directive blocked-uri"). */
  readonly violations: readonly string[];
  /** Number of font faces registered with this thread's font set, and how many are loaded. */
  readonly fonts: { readonly total: number; readonly loaded: number };
}
export interface FetchProbe {
  readonly whole: { readonly status: number; readonly bytes: number };
  readonly part: { readonly status: number; readonly bytes: number; readonly range: string | null; readonly first: number };
  /** What a fetch to a scheme outside the policy did: "blocked: <error name>" or "status n". */
  readonly outside: string;
}

/** Every operation: [arguments, result]. */
export interface Ops {
  facts: [undefined, WorkerFacts];
  open: [OpenArgs, OpenResult];
  sourceStats: [undefined, SourceStats];
  /** The recommended pipeline: blocks cut into 512 px tiles, each encoded; the tiles are kept. */
  tileBlocks: [{ scale: number; block: number; type: string; quality?: number }, TileStats];
  /** One pdf.js render per 512 px tile, PNG; the tiles are kept. */
  tileEach: [{ scale: number }, TileStats];
  whole: [{ scale: number; half: number; points: readonly (readonly [number, number])[] }, WholeResult];
  windowsFromTiles: [{ half: number; points: readonly (readonly [number, number])[] }, { wins: readonly GreyWindow[]; straddle: number }];
  compare: [undefined, CompareResult];
  flagVsSideways: [{ scale: number; sideways: string; flag: string }, FlagVsSidewaysResult];
  offThread: [{ url: string; grab: boolean }, OffThreadResult];
  image: [{ url: string; kind: 'png' | 'jpg' | 'tif'; points: readonly (readonly (readonly [number, number])[])[]; half: readonly number[] }, ImageResult];
  decodeProbe: [undefined, DecodeProbe];
  fetchProbe: [{ url: string }, FetchProbe];
  /** The open page as a tile pyramid (level 0 at `scale`), kept for `pyramidTile`. */
  pyramid: [{ scale: number }, PyramidResult];
  levelGrey: [{ x: number; y: number; w: number; h: number }, string];
  warnings: [undefined, string[]];
  close: [undefined, true];
}
export type OpName = keyof Ops;

/** The object the gate page puts on `window` for the tests. */
export interface GateApi {
  /** Starts a raster worker under a name. */
  startWorker(name: string): Promise<void>;
  stopWorker(name: string): void;
  /** Runs an operation in the named worker, or on the page's main thread for the name "main". */
  call<K extends OpName>(where: string, op: K, args: Ops[K][0]): Promise<Ops[K][1]>;
  /** A tile of the pyramid kept by the named worker. */
  pyramidTile(where: string, level: number, col: number, row: number): Promise<Blob>;
  monitorStart(): void;
  monitorStop(): MonitorResult;
  selfChecks(ptkUrl: string, ptkThumbUrl: string): Promise<SelfCheck[]>;
  inputLog: InputRecord[];
}
export interface MonitorResult {
  readonly windowMs: number;
  readonly frames: number;
  readonly rafGapMaxMs: number;
  readonly rafGapP99Ms: number;
  readonly framesOver50ms: number;
  readonly longTasks: number;
  readonly longTaskMaxMs: number;
  readonly longTaskTotalMs: number;
  readonly timerLagMaxMs: number;
}
export interface SelfCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}
export interface InputRecord {
  readonly type: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly detail: number;
  readonly button: number;
  readonly offsetX: number;
}
