/**
 * `createEngine`: owns the host element, the three canvases, the frame loop, the current
 * sheet and view, and wires the parts of docs/ARCHITECTURE.md section 9 together.
 *
 * Plain TypeScript, no React. Everything is drawn in device pixels with an identity
 * transform; the view math is `core/view.ts` and nothing else. Input handlers and data
 * callbacks only change state and set dirty flags; drawing happens in the one
 * `requestAnimationFrame` loop (9.4).
 */
import { clampView, fitView, panBy, screenToSheet, visibleSheetBounds, zoomAt, zoomLimits } from '../core/index';
import type { Id, Point, ProjectDoc, Sheet, Size, Source, TileCoord, View } from '../core/index';
import type { ProjectHandle } from '../platform/types';
import { hidesTakeoff } from '../raster/api';
import type { RasterService, RasterStatus, SheetRasterHandle } from '../raster/api';
import { SheetGeometryIndex, drawGeometry } from './geometry';
import type { DrawnLabel } from './geometry';
import { GEOMETRY_REDRAW_INTERVAL_MS, GeometryScheduler, HAIRLINE_BELOW_ZOOM, sameView } from './geometryLayer';
import { hitTestRuns } from './hitTest';
import type { Hit } from './hitTest';
import { InputRouter, bindInput, keyboardIsElsewhere } from './input';
import type { InputTarget } from './input';
import { makeOverlayContext } from './overlay';
import { SURROUND_COLOR } from './styles';
import type { StyleLookup } from './styles';
import { TileLayer } from './tileLayer';
import type { DeviceView, TileFrameReport } from './tileLayer';
import type { Tool } from './tools/tool';
import { observeViewport } from './viewport';
import type { Backing, ViewportWarning } from './viewport';

/** The clear margin round a fitted sheet, CSS px (chosen). */
export const FIT_PADDING_CSS_PX = 16;

/** What one frame drew (test switch only). */
export interface EngineFrameReport {
  /** Frames drawn since the engine was made, this one included. */
  readonly frame: number;
  /** What the tile layer drew, or null when it was not dirty. */
  readonly tiles: TileFrameReport | null;
  /** `drawn`: a real `drawGeometry`. `moved`: the CSS transform of 9.8. `cleared`: takeoff hidden or no sheet. null: not dirty. */
  readonly geometry: 'drawn' | 'moved' | 'cleared' | null;
  readonly geometryCounts: { readonly runsDrawn: number; readonly segmentsDrawn: number; readonly labelsDrawn: number } | null;
  /** The length labels drawn by this frame's real geometry draw (text, and its centre in device px of the backing store); null when there was none. */
  readonly labels: readonly DrawnLabel[] | null;
  readonly overlay: boolean;
  readonly view: View | null;
  readonly backing: { readonly width: number; readonly height: number };
}

/**
 * The engine's side of the test switch (section 14). The product passes none. Under the
 * test switch the app passes these and puts what they tell on `window.__ptk`.
 */
export interface EngineTestHooks {
  /** Called at the end of every frame the engine draws. */
  readonly frame?: (report: EngineFrameReport) => void;
  /** Called once per kind for a thing that should not happen (9.5: no device-pixel box; device box equal to the CSS box). */
  readonly warning?: (code: ViewportWarning, detail: string) => void;
  /** The colour of a tile position that has no picture of any level, so a test can see one in a screenshot. Default: paper white. */
  readonly blankColor?: string;
}

export interface EngineDeps {
  /** section 8.14 */
  readonly raster: RasterService;
  readonly styles: StyleLookup;
  /** test switch only (section 14) */
  readonly hooks?: EngineTestHooks;
}

export interface EngineSheetArgs {
  readonly project: ProjectHandle;
  readonly projectId: Id;
  readonly doc: ProjectDoc;
  readonly sheetId: Id;
  readonly view?: View;
}

export interface Engine {
  /** Show a sheet (or nothing). The engine opens and closes the raster handle. */
  setSheet(args: EngineSheetArgs | null): void;
  /** New document version (after any command). Redraws only what changed. */
  setDocument(doc: ProjectDoc): void;
  getView(): View;
  /** rotation must equal the sheet's; clamped with clampView */
  setView(view: View): void;
  fit(): void;
  zoomBy(factor: number, at?: Point): void;
  /** section 10 */
  setTool(tool: Tool | null): void;
  setSelection(ids: ReadonlySet<Id>): void;
  setHighlight(ids: ReadonlySet<Id>): void;
  /**
   * Extra reason to hide the takeoff (geometry layer, hit-testing, tool events); null removes this reason.
   * It cannot show a takeoff the engine hides by itself (below).
   */
  setTakeoffHidden(reason: string | null): void;
  /** Why the takeoff is hidden now, or null if shown. */
  takeoffHiddenReason(): string | null;
  hitTest(screen: Point, options: { tolerancePx: number }): Hit[];
  invalidateOverlay(): void;
  /**
   * A key press handed over by the window's one keyboard handler, after its focus rule
   * (section 10, "Where keys act"). Space is the engine's own: held, the left button pans
   * (9.11). True when the engine used the key. The end of the press (`keyup`) and the
   * window's `blur` the engine watches itself.
   */
  keyDown(event: Pick<KeyboardEvent, 'code' | 'repeat' | 'preventDefault'>): boolean;
  on(event: 'view', cb: (view: View) => void): () => void;
  on(event: 'cursor', cb: (sheet: Point | null) => void): () => void;
  on(event: 'raster', cb: (status: RasterStatus) => void): () => void;
  /** Resolves when no tile is loading, no layer is dirty and no render job runs for this sheet (tests). */
  idle(): Promise<void>;
  destroy(): void;
}

interface OpenSheet {
  readonly project: ProjectHandle;
  readonly projectId: Id;
  readonly sheetId: Id;
  /**
   * The records the pictures were opened for. The document is immutable, so the same objects
   * mean the same records; other objects mean the pictures must be opened (and checked, 8.5) again.
   */
  readonly raster: Sheet['raster'];
  readonly sourceRef: Sheet['source'];
  readonly source: Source;
  readonly handle: SheetRasterHandle;
  readonly unsubscribe: () => void;
  readonly index: SheetGeometryIndex;
  status: RasterStatus;
  /** The size the tiles are made at: the handle's pyramid, level 0 (9.14). */
  size: Size;
  /** A view was asked for before the host had a size; null means "fit". */
  pendingView: View | null | undefined;
}

const NO_VIEW: View = { zoom: 1, rotation: 0, cx: 0, cy: 0 };
const EMPTY: ReadonlySet<Id> = new Set<Id>();

function level0Size(handle: SheetRasterHandle): Size {
  const level = handle.pyramid().levels[0];
  if (level === undefined) throw new Error('the raster handle has a pyramid with no level');
  return { width: level.width, height: level.height };
}

class EngineImpl implements Engine, InputTarget {
  readonly #host: HTMLElement;
  readonly #deps: EngineDeps;
  readonly #canvases: { readonly tiles: HTMLCanvasElement; readonly geometry: HTMLCanvasElement; readonly overlay: HTMLCanvasElement };
  readonly #ctx: { readonly tiles: CanvasRenderingContext2D; readonly geometry: CanvasRenderingContext2D; readonly overlay: CanvasRenderingContext2D };
  readonly #tiles: TileLayer;
  readonly #scheduler = new GeometryScheduler();
  readonly #router: InputRouter;
  readonly #unbindInput: () => void;
  readonly #stopObserving: () => void;
  readonly #listeners = { view: new Set<(view: View) => void>(), cursor: new Set<(sheet: Point | null) => void>(), raster: new Set<(status: RasterStatus) => void>() };
  readonly #idleWaiters: (() => void)[] = [];

  #backing: Backing | null = null;
  #doc: ProjectDoc | null = null;
  #sheet: OpenSheet | null = null;
  #view: View | null = null;
  #tool: Tool | null = null;
  #selection: ReadonlySet<Id> = EMPTY;
  #highlight: ReadonlySet<Id> = EMPTY;
  #hiddenReason: string | null = null;
  #cursorMode: 'tool' | 'grab' | 'grabbing' = 'tool';
  #pointer: Point | null = null;
  #lastCursor: Point | null = null;

  readonly #dirty = { tiles: true, geometry: true, overlay: true };
  #raf = 0;
  #settleTimer: ReturnType<typeof setTimeout> | null = null;
  #frames = 0;
  #destroyed = false;

  constructor(host: HTMLElement, deps: EngineDeps) {
    this.#host = host;
    this.#deps = deps;
    const doc = host.ownerDocument;
    // Set through the CSSOM, which the program's Content-Security-Policy allows (no style attribute is written).
    if (doc.defaultView?.getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.style.overflow = 'hidden';
    host.style.touchAction = 'none';
    host.style.userSelect = 'none';
    const make = (name: string): HTMLCanvasElement => {
      const canvas = doc.createElement('canvas');
      canvas.dataset.layer = name;
      const s = canvas.style;
      s.position = 'absolute';
      s.left = '0';
      s.top = '0';
      s.width = '100%';
      s.height = '100%';
      s.pointerEvents = 'none';
      s.transformOrigin = '0 0';
      host.appendChild(canvas);
      return canvas;
    };
    this.#canvases = { tiles: make('tiles'), geometry: make('geometry'), overlay: make('overlay') };
    const context = (canvas: HTMLCanvasElement, alpha: boolean): CanvasRenderingContext2D => {
      const ctx = canvas.getContext('2d', { alpha });
      if (ctx === null) throw new Error('this window cannot draw: no 2D canvas context');
      return ctx;
    };
    this.#ctx = { tiles: context(this.#canvases.tiles, false), geometry: context(this.#canvases.geometry, true), overlay: context(this.#canvases.overlay, true) };
    this.#tiles = new TileLayer({
      onChange: () => {
        this.#mark('tiles');
      },
      ...(deps.hooks?.blankColor !== undefined ? { blankColor: deps.hooks.blankColor } : {}),
    });
    this.#router = new InputRouter(this);
    this.#unbindInput = bindInput(host, this.#router);
    this.#stopObserving = observeViewport(
      host,
      (backing) => {
        this.#resized(backing);
      },
      (code, detail) => deps.hooks?.warning?.(code, detail),
    );
    this.#applyCursor();
  }

  // ---- the interface ------------------------------------------------------------------------

  setSheet(args: EngineSheetArgs | null): void {
    const current = this.#sheet;
    if (args !== null && current?.sheetId === args.sheetId && current.projectId === args.projectId && current.project === args.project && this.#sameRecords(current, args.doc)) {
      this.setDocument(args.doc);
      if (args.view !== undefined && this.#sheet === current) this.setView(args.view);
      return;
    }
    // The sheet-switch path: whatever the tool has in progress ends first (section 6, step 5).
    this.#tool?.cancel();
    this.#closeSheet();
    this.#doc = args?.doc ?? null;
    const sheet = args === null ? undefined : args.doc.sheets[args.sheetId];
    const source = sheet === undefined || args === null ? undefined : args.doc.sources[sheet.source.sourceId];
    if (args === null || sheet === undefined || source === undefined) {
      this.#view = null;
      this.#mark('tiles', 'geometry', 'overlay');
      this.#emitCursor();
      return;
    }
    const handle = this.#deps.raster.openSheet(args.project, args.projectId, sheet, source);
    const open: OpenSheet = {
      project: args.project,
      projectId: args.projectId,
      sheetId: args.sheetId,
      raster: sheet.raster,
      sourceRef: sheet.source,
      source,
      handle,
      unsubscribe: handle.onChange((change) => {
        this.#rasterChanged(open, change);
      }),
      index: new SheetGeometryIndex(args.sheetId),
      status: handle.status(),
      size: level0Size(handle),
      pendingView: args.view ?? null,
    };
    this.#sheet = open;
    this.#tiles.setHandle(handle);
    this.#view = null;
    this.#placeView(sheet);
    this.#scheduler.invalidate();
    this.#mark('tiles', 'geometry', 'overlay');
    this.#emit('raster', open.status);
  }

  setDocument(doc: ProjectDoc): void {
    const before = this.#doc;
    if (doc === before) return;
    this.#doc = doc;
    const open = this.#sheet;
    if (open === null) return;
    const sheet = doc.sheets[open.sheetId];
    if (sheet === undefined) {
      // The sheet on screen is gone (an undo of its import): nothing is shown until the caller names another.
      this.setSheet(null);
      return;
    }
    if (!this.#sameRecords(open, doc)) {
      // The sheet's own record of its picture changed under it (no Phase 1 command does this):
      // the pictures are opened again, so that the check of 8.5 is made against the new record.
      const view = this.#view;
      this.setSheet({ project: open.project, projectId: open.projectId, doc, sheetId: open.sheetId, ...(view?.rotation === sheet.rotation ? { view } : {}) });
      return;
    }
    const old = before?.sheets[open.sheetId];
    if (this.#view !== null && this.#view.rotation !== sheet.rotation) {
      // Rotation is a view transform: the sheet point at the centre stays there, redrawn at once (9.8).
      this.#applyView({ ...this.#view, rotation: sheet.rotation }, 'api');
      this.#scheduler.invalidate();
      this.#mark('tiles', 'geometry', 'overlay');
    }
    if (before?.runs !== doc.runs || old !== sheet) {
      this.#scheduler.invalidate();
      this.#mark('geometry', 'overlay');
    }
  }

  getView(): View {
    return this.#view ?? NO_VIEW;
  }

  setView(view: View): void {
    const open = this.#sheet;
    const sheet = open === null ? undefined : this.#doc?.sheets[open.sheetId];
    if (open === null || sheet === undefined) return;
    if (view.rotation !== sheet.rotation) throw new Error(`setView: the view's rotation (${String(view.rotation)}) must equal the sheet's (${String(sheet.rotation)})`);
    if (this.#backing === null) {
      open.pendingView = view;
      return;
    }
    this.#applyView(clampView(view, this.#backing.css, open.size), 'api');
  }

  fit(): void {
    const open = this.#sheet;
    const sheet = open === null ? undefined : this.#doc?.sheets[open.sheetId];
    if (open === null || sheet === undefined) return;
    if (this.#backing === null) {
      open.pendingView = null;
      return;
    }
    this.#applyView(fitView(open.size, this.#backing.css, sheet.rotation, this.#fitPadding(this.#backing.css)), 'api');
  }

  zoomBy(factor: number, at?: Point): void {
    const backing = this.#backing;
    if (backing === null) return;
    this.#zoom(at ?? { x: backing.css.width / 2, y: backing.css.height / 2 }, factor, 'api');
  }

  setTool(tool: Tool | null): void {
    if (tool === this.#tool) return;
    this.#tool?.cancel();
    this.#tool = tool;
    this.#applyCursor();
    this.#mark('overlay');
    this.#router.viewChanged();
  }

  setSelection(ids: ReadonlySet<Id>): void {
    if (ids === this.#selection) return;
    this.#selection = ids;
    this.#scheduler.invalidate();
    this.#mark('geometry');
  }

  setHighlight(ids: ReadonlySet<Id>): void {
    if (ids === this.#highlight) return;
    this.#highlight = ids;
    this.#scheduler.invalidate();
    this.#mark('geometry');
  }

  setTakeoffHidden(reason: string | null): void {
    if (reason === this.#hiddenReason) return;
    const was = this.takeoffHiddenReason() !== null;
    this.#hiddenReason = reason;
    this.#hiddenChanged(was);
  }

  takeoffHiddenReason(): string | null {
    const status = this.#sheet?.status;
    // The engine's own reason comes first and cannot be removed by the caller (9.14).
    if (status !== undefined && hidesTakeoff(status)) return `drawing-changed:${status.kind}`;
    return this.#hiddenReason;
  }

  hitTest(screen: Point, options: { tolerancePx: number }): Hit[] {
    const open = this.#sheet;
    if (open === null || this.#doc === null || this.#view === null || this.#backing === null || this.takeoffHiddenReason() !== null) return [];
    return hitTestRuns(this.#doc, open.index, this.#view, this.#backing.css, screen, options.tolerancePx);
  }

  invalidateOverlay(): void {
    this.#mark('overlay');
  }

  on(event: 'view', cb: (view: View) => void): () => void;
  on(event: 'cursor', cb: (sheet: Point | null) => void): () => void;
  on(event: 'raster', cb: (status: RasterStatus) => void): () => void;
  on(event: 'view' | 'cursor' | 'raster', cb: ((view: View) => void) | ((sheet: Point | null) => void) | ((status: RasterStatus) => void)): () => void {
    const set = this.#listeners[event] as Set<typeof cb>;
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  }

  idle(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.#idleWaiters.push(resolve);
      // Never in the same task: a caller that changes something and asks at once gets its frame first.
      this.#mark();
    });
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#tool?.cancel();
    this.#destroyed = true;
    this.#unbindInput();
    this.#stopObserving();
    if (this.#raf !== 0) cancelAnimationFrame(this.#raf);
    if (this.#settleTimer !== null) clearTimeout(this.#settleTimer);
    this.#closeSheet();
    this.#tiles.destroy();
    for (const canvas of Object.values(this.#canvases)) canvas.remove();
    for (const waiter of this.#idleWaiters.splice(0)) waiter();
  }

  // ---- InputTarget (9.11) -------------------------------------------------------------------

  hostOrigin(): { readonly left: number; readonly top: number } {
    const rect = this.#host.getBoundingClientRect();
    return { left: rect.left, top: rect.top };
  }

  viewState(): { readonly view: View; readonly viewport: Size } | null {
    if (this.#view === null || this.#backing === null) return null;
    return { view: this.#view, viewport: this.#backing.css };
  }

  panBy(dx: number, dy: number): void {
    const open = this.#sheet;
    if (open === null || this.#view === null || this.#backing === null) return;
    this.#applyView(clampView(panBy(this.#view, dx, dy), this.#backing.css, open.size), 'input');
  }

  zoomAt(screen: Point, factor: number): void {
    this.#zoom(screen, factor, 'input');
  }

  activeTool(): Tool | null {
    // With the takeoff hidden the tool receives no pointer events; navigation still works (9.14).
    if (this.#sheet === null || this.#view === null || this.takeoffHiddenReason() !== null) return null;
    return this.#tool;
  }

  setPointerCapture(pointerId: number): void {
    try {
      this.#host.setPointerCapture(pointerId);
    } catch {
      // The pointer is already gone; its pointercancel ends the gesture.
    }
  }

  releasePointerCapture(pointerId: number): void {
    try {
      if (this.#host.hasPointerCapture(pointerId)) this.#host.releasePointerCapture(pointerId);
    } catch {
      // Nothing to release.
    }
  }

  setCursorMode(mode: 'tool' | 'grab' | 'grabbing'): void {
    this.#cursorMode = mode;
    this.#applyCursor();
  }

  pointerAt(screen: Point | null): void {
    this.#pointer = screen;
    this.#emitCursor();
    // 9.4: the overlay is dirty when the pointer moved.
    this.#mark('overlay');
  }

  keyDown(event: Pick<KeyboardEvent, 'code' | 'repeat' | 'preventDefault'>): boolean {
    if (this.#destroyed) return false;
    return this.#router.keyDown(event);
  }

  keysAllowed(): boolean {
    return !keyboardIsElsewhere(this.#host.ownerDocument);
  }

  // ---- inside -------------------------------------------------------------------------------

  #fitPadding(viewport: Size): number {
    // A host smaller than twice the margin still fits its sheet.
    return Math.max(0, Math.min(FIT_PADDING_CSS_PX, (Math.min(viewport.width, viewport.height) - 1) / 2));
  }

  #applyCursor(): void {
    this.#host.style.cursor = this.#cursorMode === 'tool' ? (this.#tool?.cursor() ?? 'default') : this.#cursorMode;
  }

  #emit(event: 'view', value: View): void;
  #emit(event: 'cursor', value: Point | null): void;
  #emit(event: 'raster', value: RasterStatus): void;
  #emit(event: 'view' | 'cursor' | 'raster', value: unknown): void {
    for (const cb of [...this.#listeners[event]]) (cb as (v: unknown) => void)(value);
  }

  #emitCursor(): void {
    const state = this.viewState();
    const sheet = this.#pointer === null || state === null || this.#sheet === null ? null : screenToSheet(state.view, state.viewport, this.#pointer);
    if (sheet === null && this.#lastCursor === null) return;
    if (sheet !== null && this.#lastCursor !== null && sheet.x === this.#lastCursor.x && sheet.y === this.#lastCursor.y) return;
    this.#lastCursor = sheet;
    this.#emit('cursor', sheet);
  }

  /** True when the document still has the records the open sheet's pictures were opened for. */
  #sameRecords(open: OpenSheet, doc: ProjectDoc): boolean {
    const sheet = doc.sheets[open.sheetId];
    return sheet?.raster === open.raster && sheet.source === open.sourceRef && doc.sources[sheet.source.sourceId] === open.source;
  }

  #closeSheet(): void {
    const open = this.#sheet;
    if (open === null) return;
    this.#sheet = null;
    open.unsubscribe();
    this.#tiles.setHandle(null);
    open.handle.close();
    if (this.#settleTimer !== null) {
      clearTimeout(this.#settleTimer);
      this.#settleTimer = null;
    }
  }

  /** Gives the open sheet its first view: the one asked for, or fitted. Waits for the host's size. */
  #placeView(sheet: Sheet): void {
    const open = this.#sheet;
    const backing = this.#backing;
    if (open === null || backing === null || open.pendingView === undefined) return;
    const asked = open.pendingView;
    open.pendingView = undefined;
    const view =
      asked?.rotation === sheet.rotation ? clampView(asked, backing.css, open.size) : fitView(open.size, backing.css, sheet.rotation, this.#fitPadding(backing.css));
    this.#applyView(view, 'api');
  }

  #zoom(screen: Point, factor: number, from: 'api' | 'input'): void {
    const open = this.#sheet;
    if (open === null || this.#view === null || this.#backing === null) return;
    const limits = zoomLimits(open.size, this.#backing.css, this.#view.rotation);
    this.#applyView(clampView(zoomAt(this.#view, this.#backing.css, screen, factor, limits), this.#backing.css, open.size), from);
  }

  /** The one place the view changes. */
  #applyView(view: View, from: 'api' | 'input'): void {
    const before = this.#view;
    if (before !== null && sameView(before, view)) return;
    this.#view = view;
    this.#scheduler.viewChanged(performance.now());
    this.#mark('tiles', 'geometry', 'overlay');
    // The view counts as settled when it has not changed for 150 ms (9.4).
    if (this.#settleTimer !== null) clearTimeout(this.#settleTimer);
    this.#settleTimer = setTimeout(() => {
      this.#settleTimer = null;
      this.#settled();
    }, GEOMETRY_REDRAW_INTERVAL_MS);
    this.#emit('view', view);
    if (from === 'api') this.#router.viewChanged();
    else this.#emitCursor();
  }

  #settled(): void {
    const open = this.#sheet;
    if (open !== null && this.#view !== null && this.#backing !== null) open.handle.prioritize(visibleSheetBounds(this.#view, this.#backing.css));
    this.#mark('geometry');
  }

  #resized(backing: Backing | null): void {
    if (this.#destroyed) return;
    const before = this.#backing;
    this.#backing = backing;
    if (backing !== null && (before?.width !== backing.width || before.height !== backing.height)) {
      for (const canvas of Object.values(this.#canvases)) {
        canvas.width = backing.width;
        canvas.height = backing.height;
      }
    }
    const open = this.#sheet;
    const sheet = open === null ? undefined : this.#doc?.sheets[open.sheetId];
    if (open !== null && sheet !== undefined && backing !== null) {
      if (this.#view === null) this.#placeView(sheet);
      else this.#applyView(clampView(this.#view, backing.css, open.size), 'api');
    }
    // A resize or a change of the device scale redraws everything at once.
    this.#scheduler.invalidate();
    this.#mark('tiles', 'geometry', 'overlay');
  }

  #rasterChanged(open: OpenSheet, change: { tiles?: readonly TileCoord[]; status?: RasterStatus }): void {
    if (this.#sheet !== open) return;
    let pyramidChanged = false;
    if (change.status !== undefined) {
      const was = this.takeoffHiddenReason() !== null;
      open.status = change.status;
      const size = level0Size(open.handle);
      if (size.width !== open.size.width || size.height !== open.size.height) {
        // A mismatch status replaces the pyramid: fit and placement use the size the tiles were made at (9.14).
        open.size = size;
        pyramidChanged = true;
      }
      this.#hiddenChanged(was);
      this.#emit('raster', change.status);
    }
    if (change.tiles !== undefined || pyramidChanged) this.#tiles.rasterChanged({ ...(change.tiles !== undefined ? { tiles: change.tiles } : {}), pyramidChanged });
    if (pyramidChanged) {
      this.#view = null;
      open.pendingView = null;
      const sheet = this.#doc?.sheets[open.sheetId];
      if (sheet !== undefined) this.#placeView(sheet);
    }
    this.#mark('tiles');
  }

  /** The takeoff became hidden or shown. */
  #hiddenChanged(wasHidden: boolean): void {
    const hidden = this.takeoffHiddenReason() !== null;
    if (hidden === wasHidden) return;
    // Whatever the tool had in progress ends: it gets no more events while the takeoff is hidden.
    if (hidden) this.#tool?.cancel();
    this.#scheduler.invalidate();
    this.#mark('geometry', 'overlay');
  }

  #mark(...layers: ('tiles' | 'geometry' | 'overlay')[]): void {
    for (const layer of layers) this.#dirty[layer] = true;
    if (this.#raf !== 0 || this.#destroyed) return;
    this.#raf = requestAnimationFrame(() => {
      this.#raf = 0;
      this.#frame();
    });
  }

  #deviceView(): DeviceView | null {
    if (this.#view === null || this.#backing === null) return null;
    return { view: this.#view, viewport: this.#backing.css, scale: this.#backing.scale };
  }

  #frame(): void {
    const backing = this.#backing;
    if (backing === null) {
      this.#resolveIdle();
      return;
    }
    const dv = this.#deviceView();
    const open = this.#sheet;
    const doc = this.#doc;
    const hidden = this.takeoffHiddenReason() !== null;
    let tilesReport: TileFrameReport | null = null;
    let geometry: EngineFrameReport['geometry'] = null;
    let counts: EngineFrameReport['geometryCounts'] = null;
    let labels: DrawnLabel[] | null = null;
    let overlay = false;

    if (this.#dirty.tiles) {
      this.#dirty.tiles = false;
      const ctx = this.#ctx.tiles;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = SURROUND_COLOR;
      ctx.fillRect(0, 0, backing.width, backing.height);
      if (dv !== null && open !== null) tilesReport = this.#tiles.draw(ctx, dv, open.size);
    }

    if (this.#dirty.geometry) {
      this.#dirty.geometry = false;
      const ctx = this.#ctx.geometry;
      const canvas = this.#canvases.geometry;
      if (dv === null || open === null || doc === null || hidden) {
        // No sheet, or the takeoff is hidden (9.14): nothing of it is drawn.
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, backing.width, backing.height);
        canvas.style.transform = '';
        this.#scheduler.invalidate();
        geometry = 'cleared';
      } else {
        const action = this.#scheduler.frame(performance.now(), dv.view, dv.viewport);
        if (action.kind === 'draw') {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, backing.width, backing.height);
          counts = drawGeometry(ctx, {
            doc,
            sheetId: open.sheetId,
            view: dv.view,
            viewport: dv.viewport,
            deviceScale: dv.scale,
            styles: this.#deps.styles,
            lineWidth: dv.view.zoom < HAIRLINE_BELOW_ZOOM ? { kind: 'hairline' } : { kind: 'style', scale: Math.max(dv.scale.x, dv.scale.y) },
            labels: true,
            selection: this.#selection,
            highlight: this.#highlight,
            index: open.index,
            ...(this.#deps.hooks?.frame !== undefined ? { drawnLabels: (labels = []) } : {}),
          });
          canvas.style.transform = '';
          geometry = 'drawn';
        } else if (action.kind === 'move') {
          canvas.style.transform = `matrix(${String(action.k)}, 0, 0, ${String(action.k)}, ${String(action.tx)}, ${String(action.ty)})`;
          geometry = 'moved';
        }
      }
    }

    if (this.#dirty.overlay) {
      this.#dirty.overlay = false;
      const ctx = this.#ctx.overlay;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, backing.width, backing.height);
      const tool = this.activeTool();
      if (dv !== null && tool?.drawOverlay !== undefined) {
        tool.drawOverlay(makeOverlayContext(ctx, dv, this.#deps.styles));
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      overlay = true;
    }

    this.#frames++;
    this.#deps.hooks?.frame?.({ frame: this.#frames, tiles: tilesReport, geometry, geometryCounts: counts, labels, overlay, view: this.#view, backing: { width: backing.width, height: backing.height } });
    this.#resolveIdle();
  }

  #isIdle(): boolean {
    if (this.#destroyed) return true;
    if (this.#raf !== 0 || this.#dirty.tiles || this.#dirty.geometry || this.#dirty.overlay) return false;
    if (this.#settleTimer !== null) return false;
    const open = this.#sheet;
    if (open === null) return true;
    if (this.#backing === null || this.#view === null) return false;
    if (open.status.kind === 'rendering') return false;
    if (this.#tiles.busy()) return false;
    return !(this.takeoffHiddenReason() === null && this.#scheduler.owesRedraw(this.#view));
  }

  #resolveIdle(): void {
    if (this.#idleWaiters.length === 0 || !this.#isIdle()) return;
    for (const waiter of this.#idleWaiters.splice(0)) waiter();
  }
}

export function createEngine(host: HTMLElement, deps: EngineDeps): Engine {
  return new EngineImpl(host, deps);
}
