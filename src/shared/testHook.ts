/**
 * The test hook: `window.__ptk`. It exists ONLY under the test switch
 * (docs/ARCHITECTURE.md section 14):
 *
 *  - Electron: the program was started with `--ptk-test` on its command line. Main hands
 *    that fact to the preload script; nothing in the page can turn it on, and an installed
 *    program started normally never has the hook;
 *  - browser backend (automated tests and previews only): the page URL carries `?ptk-test`.
 *
 * All interaction in tests still goes through real mouse and keyboard events. The hook only
 * exposes facts and an "idle" signal, plus the test screen for the shared controls. It is
 * an object that grows: the bare slice adds the view transform and the unrounded length of
 * each run on the open sheet (read-only).
 */
import type { Id, Point, ProjectDoc, ProjectFileView, SheetViewState, View } from '../core/index';
import type { TileIndex, TileKey, TileSetKey } from './ipc';

/** Stored bytes as a test sees them: lower-case hex, and the media type the platform gave them. */
export interface StoredBytes {
  readonly type: string;
  readonly hex: string;
}

export interface PtkTestHook {
  /** Which backend the page runs on. */
  readonly platformKind: 'electron' | 'browser';
  readonly appVersion: string;
  /** The screen that is showing. */
  screen(): string;
  /** True when start-up has finished, no platform call is in flight and no save is scheduled, in flight or waiting. */
  isIdle(): boolean;
  /** Resolves the next time the page is idle (after one frame when it is idle now). */
  whenIdle(): Promise<void>;
  /** Shows the test screen that mounts every shared control (src/ui/dev). */
  showControls(): void;
  /**
   * Registers a keyboard shortcut through the program's own shortcut gate
   * (src/ui/common/shortcuts.ts), for the test of the gate. `key` is `KeyboardEvent.key`,
   * compared without regard to case.
   */
  probeShortcut(key: string): void;
  /** How often a probed shortcut has fired. */
  probeCount(key: string): number;
  /** The document of the open project as it is now (frozen; read-only), or null when no project is open. */
  document(): ProjectDoc | null;
  /** The save state of the open project, or null when no project is open. */
  saveState(): { readonly kind: 'saved' | 'saving' | 'not-saved'; readonly cause?: string } | null;
  /**
   * Reads a stored source of the open project through `Platform.sources.reader`, the way
   * the rasterizer does (in pieces), and answers its size and the SHA-256 of what was read.
   */
  readSource(file: string): Promise<{ byteLength: number; sha256: string }>;
  /**
   * Makes "Add files…" copy the chosen files into the project and add them as sources
   * without sheets, with no rasterizer involved: for the tests of saving and reopening.
   */
  useCopyOnlyImporter(): void;
  /**
   * Makes "Add files…" use the stand-in import: the real copy, then made-up sheets with no
   * drawing behind them. For the tests of the workspace screens without the rasterizer.
   * It also disconnects the canvas (`workspace.detachCanvas()`): a stand-in sheet has no
   * drawing a canvas could show.
   */
  useStandInImporter(script: StandInImportScript): void;
  /** Lets a held stand-in import go on by one page. */
  releaseImport(): void;
  /** True while the stand-in import waits for `releaseImport()`. */
  importWaiting(): boolean;
  /**
   * Browser backend only: every save from now on fails with this cause (null: saves work
   * again). On the Electron backend a test makes the disk refuse the save instead.
   */
  failBrowserSaves(cause: string | null): void;
  readonly workspace: WorkspaceTestHook;
  /** The program's own canvas (engine and tools) on screen, read-only (src/app/canvas.ts). */
  readonly canvas: CanvasTestHook;
  /**
   * `Platform.tiles` and `Platform.thumbs` as they are, for the tests of the two stores
   * without a rasterizer: every call goes through the same platform object the program
   * uses, and rejects with the platform's own message when the platform refuses. Bytes go
   * in and come out as lower-case hex. The thumbs calls are for the open project.
   */
  readonly stores: {
    tilesIndex(set: TileSetKey): Promise<TileIndex>;
    tilesWrite(key: TileKey, hex: string): Promise<void>;
    tilesRead(key: TileKey): Promise<StoredBytes | null>;
    tilesClear(set: TileSetKey): Promise<void>;
    thumbsWrite(sheetId: Id, hex: string): Promise<void>;
    thumbsRead(sheetId: Id): Promise<StoredBytes | null>;
  };
}

/** Facts about the canvas on screen. */
export interface CanvasFacts {
  readonly devicePixelRatio: number;
  /** The canvas stage's box, CSS px, from `getBoundingClientRect()`. */
  readonly host: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  /** The backing store of the last frame, device px; null before the first frame. */
  readonly backing: { readonly width: number; readonly height: number } | null;
  readonly view: View;
  readonly sheetId: Id | null;
  /** The kind of the last picture status of the sheet (`ready`, `rendering`, ...), or null before the first. */
  readonly raster: string | null;
  /** Why the takeoff is hidden, or null. */
  readonly hidden: string | null;
  readonly tool: { readonly id: 'select' | 'calibrate' | 'draw' | 'measure'; readonly state: string } | null;
  /**
   * The length labels as the last real draw of the geometry put them on screen: their text
   * and the centre of each, in device px of the canvas (add the stage's corner times the
   * device pixel ratio for a position in a screenshot of the window).
   */
  readonly labels: readonly { readonly text: string; readonly x: number; readonly y: number }[];
  /** Frames drawn so far. */
  readonly frames: number;
  /** Tile positions drawn with no picture of any level, once the sheet had a picture (must stay 0). */
  readonly blankTilePositions: number;
  /** What the engine reported that should not happen (9.5), as `code: detail`. */
  readonly warnings: readonly string[];
}

export interface CanvasTestHook {
  /** Facts about the canvas on screen, or null when none is mounted. */
  facts(): CanvasFacts | null;
  /** Resolves when the canvas has nothing left to do (no tile loading, nothing to redraw, no render job), after two frames. */
  idle(): Promise<void>;
  /** Connects the program's own canvas again (after `workspace.detachCanvas()` or a stand-in). */
  attach(): void;
}

/** What a stand-in import does with the files it is given (src/app/standInImporter.ts). */
export interface StandInImportScript {
  /** How many pages a file of this name has. Default 1. */
  readonly pages?: Readonly<Record<string, number>>;
  /** A file of this name is not added; this is its result as the import would report it. */
  readonly refuse?: Readonly<
    Record<
      string,
      {
        readonly outcome: 'password' | 'damaged' | 'unsupported' | 'too-large' | 'pixels-not-square' | 'not-responding' | 'program-damaged' | 'could-not-copy' | 'failed';
        readonly message: string;
      }
    >
  >;
  /** Wait for `releaseImport()` before each page is finished. */
  readonly hold?: boolean;
  /** Write a thumbnail for each sheet (true), or for the sheets of the files of these names. */
  readonly thumbnails?: boolean | readonly string[];
}

/** Facts about the workspace session (src/app/workspace.ts). */
export interface WorkspaceFacts {
  readonly currentSheetId: Id | null;
  readonly tool: string;
  readonly toolStep: string;
  readonly hint: string;
  readonly zoom: number | null;
  /** True while the Calibrate distance dialog is open. */
  readonly calibrating: boolean;
  /** The view as the next save writes it. */
  readonly savedView: ProjectFileView;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

/**
 * The workspace session as the canvas side sees it, for the tests of the screens without a
 * canvas. `attachProbe` connects a stand-in for the canvas that only writes down what it is
 * told; the other calls are the ones the engine and the tools make.
 */
export interface WorkspaceTestHook {
  /** Null when no project is open. */
  state(): WorkspaceFacts | null;
  /** What the Calibrate tool does after its second click: opens the Calibrate distance dialog. */
  requestCalibration(points: { readonly a: Point; readonly b: Point; readonly aZoom: number; readonly bZoom: number }): void;
  /** What the engine does when the view of the current sheet changes. */
  viewChanged(view: SheetViewState): void;
  /** What a tool does when it has taken its first click, or is back at its start. */
  setToolStep(step: 'first' | 'next'): void;
  /** Dispatches `createRun` on the current sheet with these points (sheet pixels). Returns the run's id. */
  drawRun(points: readonly Point[]): Id;
  /**
   * Connects the stand-in for the canvas. `handledKeys` are the keys its "tool" says it
   * used, as `KeyboardEvent.key`.
   */
  attachProbe(handledKeys?: readonly string[]): void;
  /**
   * Disconnects the canvas, whichever is connected (the program's own or the stand-in), from
   * the open workspace and from every workspace that opens after it, until the program is
   * started again. For tests of the screens on sheets that have no drawing behind them.
   */
  detachCanvas(): void;
  /**
   * What the stand-in was told so far, in order: `host:on`, `host:off`,
   * `sheet:<id or none>:<fit or zoom@cx,cy>`, `document`, `tool:<id>`, `cancel`,
   * `key:<Ctrl+><Shift+><key>`.
   */
  probeEvents(): string[];
}

declare global {
  interface Window {
    /** Present only under the test switch. */
    __ptk?: PtkTestHook;
  }
}
