/**
 * The canvas side of the workspace (docs/ARCHITECTURE.md sections 9 and 10): the engine and
 * the tools of the bare slice, connected to a workspace session through its `CanvasPort`
 * (src/app/workspace.ts). Made once in src/app/main.tsx and handed to the session with
 * `session.setCanvasConnector(...)`; it then runs for every project that is opened.
 *
 * What it wires, as the canvas tests' page (tests/canvas/page/engineMain.ts) does:
 *
 *   host        the stage element the workspace hands over; the engine is made in it and
 *               destroyed when it goes;
 *   sheet       `engine.setSheet` with the sheet's saved view (rotation from the sheet);
 *   document    every new version goes to `engine.setDocument`;
 *   view        the engine's `view` event goes to `workspace.viewChanged` (kept per sheet
 *               and saved with the project);
 *   tools       `createSelectTool`, `createCalibrateTool`, `createDrawRunTool` and
 *               `createMeasureTool` on a `ToolHost` over the
 *               project's document store; a tool's step goes to `workspace.setToolStep`,
 *               a refused click to `workspace.toolRefused`;
 *   calibrate   the tool's `askDistance` opens the workspace's Calibrate dialog
 *               (`workspace.requestCalibration`). The workspace itself dispatches
 *               `setCalibration` on Set scale (with the notice and Undo), and its next step
 *               (Draw becomes the tool) cancels the waiting tool, so the tool never sets the
 *               scale a second time; Cancel cancels the tool the same way;
 *   keys        `toolKeyDown`: Space to the engine (pan while held), any other key to the
 *               active tool's `onKeyDown`;
 *   selection   the workspace's selection and highlight go to `engine.setSelection` and
 *               `engine.setHighlight`; Select's click comes back as `workspace.selectRuns`,
 *               Measure's result as `workspace.measured`;
 *   picture     the engine's `raster` event becomes the status bar's sentence about the
 *               picture (`workspace.pictureChanged`).
 *
 * Under the test switch the engine's test hooks are on and `CanvasConnection.probe()`
 * answers facts about what is on screen for `window.__ptk.canvas`.
 */
import { constantStyles, createCalibrateTool, createDrawRunTool, createEngine, createMeasureTool, createSelectTool } from '../engine/api';
import type { CalibrateTool, CalibrationAnswer, CalibrationRequest, DrawRunTool, DrawnLabel, Engine, EngineFrameReport, MeasureTool, SelectTool, ToolHost } from '../engine/api';
import { statusMessage } from '../raster/api';
import type { RasterService, RasterStatus } from '../raster/api';
import type { CanvasFacts } from '../shared/testHook';
import type { CanvasConnector } from './session';
import type { Id } from '../core/index';
import type { CanvasPort, PictureNote, SheetChange, ToolId, ToolStep, WorkspaceSession } from './workspace';

/** The status bar's words while the sheet on screen sharpens (ui-notes: "the status bar says so"). */
export function sharpeningText(done: number, total: number): string {
  const percent = total > 0 ? Math.min(99, Math.floor((100 * done) / total)) : 0;
  return `Sharpening this sheet… ${String(percent)}%`;
}

/** What the status bar says about a picture status; null when there is nothing to say. */
export function pictureNote(status: RasterStatus): PictureNote | null {
  if (status.kind === 'ready') return null;
  if (status.kind === 'rendering') return { text: sharpeningText(status.blocksDone, status.blocksTotal), problem: false };
  const text = statusMessage(status);
  return text === null ? null : { text, problem: true };
}

/** What the test hook reads about the canvas on screen (test switch only). */
export type CanvasProbeFacts = CanvasFacts;

export interface CanvasProbe {
  facts(): CanvasProbeFacts;
  /** Resolves when the engine has nothing left to do (no tile loading, nothing dirty, no render job), after two frames. */
  idle(): Promise<void>;
}

export interface CanvasConnection {
  readonly connect: CanvasConnector;
  /** The canvas on screen now, for the test hook; null when none is mounted or the test switch is off. */
  probe(): CanvasProbe | null;
}

export interface CanvasConnectionOptions {
  readonly raster: RasterService;
  /** The test switch: the engine's test hooks are on and `probe()` answers. */
  readonly testMode: boolean;
  readonly now?: () => Date;
}

type ActiveTool = CalibrateTool | DrawRunTool | MeasureTool | SelectTool;

/** Where a tool is, as the status bar's hint needs it: waiting for its first click, or for a further one. */
export function stepOfTool(tool: ActiveTool): ToolStep {
  const at = tool.state();
  if (tool.id === 'measure') return at === 'first' ? 'next' : 'first';
  return at === 'idle' ? 'first' : 'next';
}

function twoFrames(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        resolve();
      });
    });
  });
}

/** One workspace's canvas: implements the port the workspace talks to. */
class EnginePort implements CanvasPort {
  readonly #workspace: WorkspaceSession;
  readonly #options: CanvasConnectionOptions;
  #engine: Engine | null = null;
  #host: HTMLElement | null = null;
  #unsubscribe: (() => void)[] = [];
  #toolId: ToolId | null = null;
  #tool: ActiveTool | null = null;
  #sheetId: string | null = null;
  #destroyed = false;
  #selection: ReadonlySet<Id> = new Set();
  #highlight: ReadonlySet<Id> = new Set();
  // What the test hook reads (test switch only).
  #lastLabels: readonly DrawnLabel[] = [];
  #backing: { width: number; height: number } | null = null;
  #frames = 0;
  #blank = 0;
  #raster: string | null = null;
  readonly #warnings: string[] = [];

  constructor(workspace: WorkspaceSession, options: CanvasConnectionOptions) {
    this.#workspace = workspace;
    this.#options = options;
  }

  hostChanged(host: HTMLElement | null): void {
    if (host === this.#host && this.#engine !== null) return;
    this.#takeDown();
    this.#host = host;
    if (host === null || this.#destroyed) return;
    const testMode = this.#options.testMode;
    const engine = createEngine(host, {
      raster: this.#options.raster,
      styles: constantStyles,
      ...(testMode
        ? {
            hooks: {
              frame: (report: EngineFrameReport) => {
                this.#frames++;
                this.#backing = { width: report.backing.width, height: report.backing.height };
                if (report.labels !== null) this.#lastLabels = report.labels;
                if (report.tiles?.hasPicture === true) this.#blank += report.tiles.blank;
              },
              warning: (code: string, detail: string) => {
                this.#warnings.push(`${code}: ${detail}`);
              },
            },
          }
        : {}),
    });
    this.#engine = engine;
    this.#unsubscribe = [
      engine.on('view', (view) => {
        // Kept per sheet and saved with the project (rotation is the sheet's own, not the view's).
        this.#workspace.viewChanged({ zoom: view.zoom, cx: view.cx, cy: view.cy });
      }),
      engine.on('raster', (status) => {
        this.#raster = status.kind;
        this.#workspace.pictureChanged(pictureNote(status));
      }),
    ];
    engine.setSelection(this.#selection);
    engine.setHighlight(this.#highlight);
    // A tool chosen before the host was there.
    if (this.#toolId !== null) this.toolChanged(this.#toolId);
  }

  sheetChanged(change: SheetChange): void {
    this.#sheetId = change.sheetId;
    const engine = this.#engine;
    if (engine === null) return;
    const { sheetId, view, doc } = change;
    const sheet = sheetId !== null ? doc.sheets[sheetId] : undefined;
    if (sheetId === null || sheet === undefined) {
      engine.setSheet(null);
      this.#workspace.pictureChanged(null);
      return;
    }
    this.#lastLabels = [];
    engine.setSheet({
      project: this.#workspace.project.handle,
      projectId: doc.id,
      doc,
      sheetId,
      ...(view !== null ? { view: { zoom: view.zoom, cx: view.cx, cy: view.cy, rotation: sheet.rotation } } : {}),
    });
  }

  documentChanged(doc: SheetChange['doc']): void {
    this.#engine?.setDocument(doc);
  }

  toolChanged(tool: ToolId): void {
    this.#toolId = tool;
    const engine = this.#engine;
    if (engine === null) return;
    this.#tool?.cancel();
    const made = this.#makeTool(tool, engine);
    this.#tool = made;
    engine.setTool(made);
    this.#workspace.setToolStep(stepOfTool(made));
  }

  selectionChanged(ids: ReadonlySet<Id>): void {
    this.#selection = ids;
    this.#engine?.setSelection(ids);
  }

  highlightChanged(ids: ReadonlySet<Id>): void {
    this.#highlight = ids;
    this.#engine?.setHighlight(ids);
  }

  cancelTool(): void {
    this.#tool?.cancel();
  }

  toolKeyDown(event: KeyboardEvent): boolean {
    if (event.key === ' ') return this.#engine?.keyDown(event) ?? false;
    return this.#tool?.onKeyDown?.(event) ?? false;
  }

  /** The project is left or the canvas is disconnected. */
  destroy(): void {
    this.#destroyed = true;
    this.#takeDown();
    this.#host = null;
  }

  probe(): CanvasProbe | null {
    const engine = this.#engine;
    const host = this.#host;
    if (engine === null || host === null) return null;
    return {
      facts: () => {
        const rect = host.getBoundingClientRect();
        const tool = this.#tool;
        return {
          devicePixelRatio: window.devicePixelRatio,
          host: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          backing: this.#backing,
          view: engine.getView(),
          sheetId: this.#sheetId,
          raster: this.#raster,
          hidden: engine.takeoffHiddenReason(),
          tool: tool === null ? null : { id: tool.id, state: tool.state() },
          labels: this.#lastLabels.map((l) => ({ text: l.text, x: l.x, y: l.y })),
          frames: this.#frames,
          blankTilePositions: this.#blank,
          warnings: [...this.#warnings],
        };
      },
      idle: async () => {
        await engine.idle();
        await twoFrames();
      },
    };
  }

  #takeDown(): void {
    for (const off of this.#unsubscribe) off();
    this.#unsubscribe = [];
    this.#tool?.cancel();
    this.#tool = null;
    this.#engine?.destroy();
    this.#engine = null;
  }

  #toolHost(engine: Engine): ToolHost {
    const workspace = this.#workspace;
    const { store, makeId } = workspace.project;
    return {
      store: { getState: () => store.getState(), dispatch: (command, opts) => store.dispatch(command, opts) },
      currentSheetId: () => workspace.getState().currentSheetId,
      getView: () => engine.getView(),
      invalidateOverlay: () => {
        engine.invalidateOverlay();
      },
      makeId,
      changed: () => {
        const tool = this.#tool;
        if (tool !== null) workspace.setToolStep(stepOfTool(tool));
      },
      refused: (refusal) => {
        workspace.toolRefused(refusal.message);
      },
      hitTest: (screen, tolerancePx) => engine.hitTest(screen, { tolerancePx }),
      select: (runIds) => {
        workspace.selectRuns(runIds);
      },
      measured: (result) => {
        workspace.measured(result);
      },
    };
  }

  #makeTool(tool: ToolId, engine: Engine): ActiveTool {
    switch (tool) {
      case 'draw':
        return createDrawRunTool(this.#toolHost(engine));
      case 'measure':
        return createMeasureTool(this.#toolHost(engine));
      case 'select':
        return createSelectTool(this.#toolHost(engine));
      case 'calibrate':
        return this.#makeCalibrate(engine);
    }
  }

  #makeCalibrate(engine: Engine): CalibrateTool {
    const workspace = this.#workspace;
    const now = this.#options.now ?? (() => new Date());
    return createCalibrateTool(this.#toolHost(engine), {
      // The Calibrate dialog of the workspace asks. The workspace dispatches setCalibration on
      // Set scale and then cancels this tool (Draw becomes the tool), and Cancel cancels it,
      // so the answer given here is always "no answer": the tool never sets the scale twice.
      askDistance: (request: CalibrationRequest): Promise<CalibrationAnswer | null> => {
        // The dialog opens in a task of its own, after the press. The tool is asked from
        // inside the press's `mousedown`, and the dialog would otherwise render and put the
        // focus in its distance field before that `mousedown` is over; its default action
        // (focus to what was clicked) then took the focus away again, and what the owner
        // typed went nowhere. Seen in the real program by tests/e2e/slice.spec.ts.
        setTimeout(() => {
          // The sheet the two points were clicked on goes with them: the workspace refuses a
          // request for a sheet that is no longer on screen.
          if (!request.signal.aborted) workspace.requestCalibration({ a: request.a, b: request.b, aZoom: request.aZoom, bZoom: request.bZoom, sheetId: request.sheetId });
        }, 0);
        return new Promise((resolve) => {
          if (request.signal.aborted) resolve(null);
          else request.signal.addEventListener('abort', () => resolve(null), { once: true });
        });
      },
      now: () => now().toISOString(),
    });
  }
}

/** Makes the connector of src/app/main.tsx. */
export function createCanvasConnection(options: CanvasConnectionOptions): CanvasConnection {
  let current: EnginePort | null = null;
  return {
    connect: (workspace) => {
      const port = new EnginePort(workspace, options);
      current = port;
      const detach = workspace.attachCanvas(port);
      return () => {
        detach();
        port.destroy();
        if (current === port) current = null;
      };
    },
    probe: () => (options.testMode ? (current?.probe() ?? null) : null),
  };
}
