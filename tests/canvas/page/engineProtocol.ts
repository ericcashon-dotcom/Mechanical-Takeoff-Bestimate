/**
 * What the engine tests (tests/canvas/engine-*.spec.ts, in Node) and their page
 * (engine.html, in the program's window) say to each other. Plain JSON values only.
 *
 * The page is a stand-in for the workspace: a document store, the raster service of
 * src/raster, the engine of src/engine mounted in a host element, and the two tools of the
 * bare slice. Everything a test DOES goes through real pointer and keyboard events on that
 * host; this API only sets a scene (import, show a sheet, choose a tool, set a view) and
 * reads facts.
 */
import type { Calibration, Point, View } from '../../../src/core/index';
import type { RasterStatus } from '../../../src/raster/api';

export interface EngineInit {
  /** The handle of the project whose `sources` folder the host copies drawings into. */
  readonly handle: string;
  readonly projectId: string;
  /** The colour of a tile position that has no picture of any level (the engine's test hook); none: paper white. */
  readonly blankColor?: string;
}

export interface EngineSheetFacts {
  readonly id: string;
  readonly name: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly pxPerInch: number | null;
}

export interface EngineImportReport {
  readonly outcomes: readonly { readonly name: string; readonly outcome: string; readonly message: string | null }[];
  /** The sheets the import commands added to the document, in order. */
  readonly sheets: readonly EngineSheetFacts[];
}

export interface EngineFacts {
  readonly devicePixelRatio: number;
  /** The canvas host's `getBoundingClientRect()`, CSS px, unrounded. */
  readonly host: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  /** The backing store of the canvases as the last frame reported it, device px. */
  readonly backing: { readonly width: number; readonly height: number } | null;
  /** `engine.getView()`. */
  readonly view: View;
  readonly sheetId: string | null;
  /** The raster status the engine reported last for the open sheet. */
  readonly raster: RasterStatus | null;
  /** `engine.takeoffHiddenReason()`. */
  readonly hidden: string | null;
  readonly tool: { readonly id: string; readonly state: string; readonly hint: string } | null;
  /** The CSS cursor of the host. */
  readonly cursorStyle: string;
  /** The sheet point the engine reported last through its `cursor` event. */
  readonly cursor: Point | null;
  /** How far the page itself has scrolled or zoomed: must stay 0 and 1 (9.13). */
  readonly page: { readonly scrollX: number; readonly scrollY: number; readonly visualViewportScale: number };
  /** The CSS transform on the geometry canvas ('' when it shows a real draw). */
  readonly geometryTransform: string;
}

/** A run of the open sheet, with the values the bare slice reads through the test hook: UNROUNDED feet. */
export interface RunFacts {
  readonly id: string;
  readonly number: number;
  readonly vertices: readonly Point[];
  /** `segmentLengthsFt(doc, runId)` of the core: feet, unrounded. */
  readonly segmentFt: readonly number[];
}

/** What the engine's frames did since the last reset (the engine's own test hook, `EngineTestHooks.frame`). */
export interface FrameStats {
  readonly frames: number;
  /** Frames in which the tile layer was drawn for a sheet. */
  readonly tileFrames: number;
  /** Of those, frames drawn before the sheet had any picture in memory (not even the thumbnail). */
  readonly tileFramesWithoutPicture: number;
  /** Tile positions drawn, summed over the frames: from the tile itself, from a stand-in, with nothing. */
  readonly exact: number;
  readonly standIn: number;
  /** Positions with no picture of any level in frames where the sheet had a picture: must stay 0 (9.13). */
  readonly blank: number;
  /** Frames with at least one stand-in. */
  readonly framesWithStandIn: number;
  readonly levels: readonly number[];
  readonly geometryDrawn: number;
  readonly geometryMoved: number;
  readonly geometryCleared: number;
  readonly overlayFrames: number;
  /** What the last real geometry draw drew. */
  readonly lastGeometry: { readonly runsDrawn: number; readonly segmentsDrawn: number; readonly labelsDrawn: number } | null;
  /** The longest time between two frames of the page (requestAnimationFrame), ms. */
  readonly rafGapMaxMs: number;
}

export interface CalibrationRequestFacts {
  readonly sheetId: string;
  readonly a: Point;
  readonly b: Point;
  readonly aZoom: number;
  readonly bZoom: number;
  readonly aScreen: Point;
  readonly bScreen: Point;
  /** `request.signal.aborted` now. */
  readonly aborted: boolean;
  /** `pending`, or how it was answered. */
  readonly answer: 'pending' | 'set' | 'cancelled' | 'unreadable';
}

export interface EngineEvents {
  /** What the tools refused, in order: `code: message`. */
  readonly refusals: readonly string[];
  /** The engine's warnings (9.5), in order. */
  readonly warnings: readonly string[];
  /** Sheets the Calibrate tool set a scale on. */
  readonly calibrated: readonly string[];
  /** The statuses the engine's `raster` event reported, in order (kinds). */
  readonly raster: readonly string[];
  /** How often the engine's `view` event fired. */
  readonly views: number;
  /** Keys the active tool handled (returned true), in order. */
  readonly keysHandled: readonly string[];
  /** DOM events seen on the host, by `type:button` (9.13: the compatibility mousedown must arrive). */
  readonly dom: Readonly<Record<string, number>>;
  /** What the tools were given: `down:<clickCount>`, `up`, and the number of moves. */
  readonly toolDowns: readonly number[];
  readonly toolMoves: number;
}

export interface EngineTestApi {
  init(options: EngineInit): Promise<void>;
  /** Imports the named test drawings and dispatches each file's `importSheets` command, as the workspace will. */
  importFixtures(names: readonly string[]): Promise<EngineImportReport>;
  /** `engine.setSheet`: shows a sheet (with the view it had when it was last on screen, if `restore`), or nothing. */
  show(sheetId: string | null, options?: { readonly restore?: boolean }): Promise<void>;
  /** Shows a sheet from a document whose record of the sheet's size was changed, as an edited project file would. */
  showPatched(sheetId: string, patch: { readonly widthPx?: number; readonly heightPx?: number }): Promise<void>;
  /** `engine.idle()`, then two frames of the page, so that what was drawn is on screen. */
  idle(): Promise<void>;
  /** Resolves when the open sheet has a picture in memory (the thumbnail or any tile). */
  firstPicture(): Promise<void>;
  /** Two frames of the page. */
  frames2(): Promise<void>;
  facts(): Promise<EngineFacts>;
  setView(view: View): Promise<void>;
  fit(): Promise<void>;
  zoomBy(factor: number, at?: Point): Promise<void>;
  /** Dispatches `rotateSheet(open sheet, quarterTurns)`. */
  rotate(quarterTurns: number): Promise<void>;
  /** `engine.setTool`: a new tool of that kind, or none. */
  tool(id: 'calibrate' | 'draw' | null): Promise<void>;
  /**
   * What the stand-in for the Calibrate dialog answers: the text typed (parsed with
   * `parseFeetInches`), or null for Cancel. Answers the request that is waiting, or else
   * the next one. `hold` makes the next request wait for a later call.
   */
  calibrationAnswer(answer: { readonly text: string | null } | 'hold'): Promise<void>;
  calibrationRequests(): Promise<CalibrationRequestFacts[]>;
  calibration(): Promise<Calibration | null>;
  /** The runs of the open sheet, in `runOrder`. */
  runs(): Promise<RunFacts[]>;
  undo(): Promise<boolean>;
  redo(): Promise<boolean>;
  frameStats(reset?: boolean): Promise<FrameStats>;
  events(reset?: boolean): Promise<EngineEvents>;
  /** `engine.setTakeoffHidden`. */
  hide(reason: string | null): Promise<void>;
  /** `engine.hitTest`. */
  hitTest(screen: Point, tolerancePx: number): Promise<{ readonly runId: string; readonly distancePx: number; readonly t: number }[]>;
}
