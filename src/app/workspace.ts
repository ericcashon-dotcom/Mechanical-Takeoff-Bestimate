/**
 * The workspace session: what the screens of one open project show besides the document
 * itself, and the one place the canvas is connected to them (docs/ARCHITECTURE.md
 * section 6, "Session/view state ... lives in a separate store and is not undoable").
 *
 * It holds the document as it is now, the current sheet, the active tool, the save state
 * and the import state, and it applies the sheet rules of section 6, "Keeping the session
 * in step", that the bare slice has:
 *
 *   step 1   when the current sheet no longer exists, the sheet now at its old position in
 *            the sheet order becomes current, else the one before it, else none;
 *   step 4   (the load fallback) a saved current sheet that does not resolve falls back to
 *            the first sheet;
 *   step 5   every change of current sheet goes the same way: the active tool's `cancel()`,
 *            then that sheet's saved view.
 *
 * The screens read `getState()` through `useSyncExternalStore` (src/app/context.tsx) and
 * call the methods under "For the screens". The canvas side (engine and tools, wired in
 * src/app/main.tsx) implements `CanvasPort` and calls the methods under "For the canvas".
 * No component calls the platform or the document store from its body.
 *
 * Nothing here draws, measures or converts: a length is always the core's `distanceFt`,
 * and a typed distance is always the core's `parseFeetInches`.
 */
import { setCalibration } from '../core/index';
import type { Id, Point, ProjectDoc, SheetViewState } from '../core/index';
import type { Platform } from '../platform/types';
import type { SaveState } from './autosave';
import type { ImportProgress } from './importer';
import type { OpenProject } from './project';

/** The tools of the bare slice (docs/PLAN.md 1b). */
export type ToolId = 'calibrate' | 'draw';
export const TOOL_IDS: readonly ToolId[] = ['calibrate', 'draw'];

/** Where the active tool is: waiting for its first click, or for a further one. */
export type ToolStep = 'first' | 'next';

/** The words of docs/ui-notes.md, "Status bar" and "Top bar". */
export const TOOL_HINTS: Readonly<Record<ToolId, Readonly<Record<ToolStep, string>>>> = {
  calibrate: {
    first: 'Click one end of a long dimension you can read (one running straight across or straight up and down is best)',
    next: 'Click the other end',
  },
  draw: {
    first: 'Click to start a run',
    next: 'Click to add a segment · double-click or Enter to finish · Esc to stop',
  },
};
/** Why Draw is not available on a sheet without a scale (tooltip and status bar). */
export const DRAW_NEEDS_SCALE = 'Calibrate this sheet first (C)';
/** The notice after Set scale in the bare slice (docs/PLAN.md 1b). */
export const SCALE_SET_NOTICE = 'Scale set. Check it: draw a line along another dimension you know and read its length.';

/** The two clicks of a calibration: sheet pixels, and the view zoom at each click. */
export interface CalibrationPoints {
  readonly a: Point;
  readonly b: Point;
  readonly aZoom: number;
  readonly bZoom: number;
}

/** A calibration whose distance is being asked for: the Calibrate distance dialog is open. */
export interface PendingCalibration extends CalibrationPoints {
  readonly sheetId: Id;
}

/** What the dialog hands back on Set scale. */
export interface CalibrationEntry {
  /** The parsed distance in feet, unrounded: `parseFeetInches(enteredText).feet`. */
  readonly distanceFt: number;
  /** Exactly what was typed. */
  readonly enteredText: string;
}

export interface WorkspaceState {
  /** The document as it is now. */
  readonly doc: ProjectDoc;
  /** The sheet on screen, or null when the project has no sheet. Always a key of `doc.sheets`. */
  readonly currentSheetId: Id | null;
  readonly tool: ToolId;
  readonly toolStep: ToolStep;
  /** The status bar's sentence: what the active tool expects next, or why Draw was refused. */
  readonly hint: string;
  readonly save: SaveState;
  /** The file being added right now, or null. */
  readonly importing: ImportProgress | null;
  /** The zoom of the current sheet (CSS pixels per sheet pixel) as the canvas last reported it, or null. */
  readonly zoom: number | null;
  /** Non-null while the Calibrate distance dialog is open. */
  readonly calibrating: PendingCalibration | null;
  /** Sheet id to an object URL of its stored thumbnail. A sheet without an entry shows the placeholder. */
  readonly thumbnails: Readonly<Record<Id, string>>;
  /** Goes up by one each time Draw is refused for want of a scale: the scale chip flashes. */
  readonly scaleFlash: number;
  /**
   * What the status bar says about the picture of the sheet on screen (sharpening, or why it
   * cannot be shown as recorded), or null when there is nothing to say.
   */
  readonly picture: PictureNote | null;
}

/** A sentence about the picture of the sheet on screen. */
export interface PictureNote {
  readonly text: string;
  /** True when something is wrong (the drawing changed, its file is missing, ...), false while it only sharpens. */
  readonly problem: boolean;
}

/** A change of sheet as the canvas is told of it. */
export interface SheetChange {
  /** The sheet to show, or null for none. */
  readonly sheetId: Id | null;
  /** That sheet's saved view, or null when it has none: fit it to the window. */
  readonly view: SheetViewState | null;
  /** The document that holds the sheet. */
  readonly doc: ProjectDoc;
}

/**
 * What the canvas side implements. Every method may be called when nothing is on screen
 * yet, and `cancelTool` may be called when nothing is in progress and more than once.
 *
 * Order of calls:
 *  - when the host element appears (and when a port is attached while one is there):
 *    `hostChanged(element)`, `sheetChanged(...)`, `toolChanged(...)`;
 *  - a change of sheet: `cancelTool()`, `sheetChanged(...)`, and `toolChanged(...)` after
 *    it when Draw had to give way on a sheet without a scale;
 *  - a change of tool: `cancelTool()`, `toolChanged(...)`;
 *  - a change of the document: `documentChanged(doc)`. When the change removed the sheet
 *    on screen, the change of sheet comes first, so `documentChanged` never names a
 *    document that lacks the sheet being shown;
 *  - when the host element goes: `hostChanged(null)`.
 */
export interface CanvasPort {
  /** The element to mount the canvas in, or null when it has gone (destroy the engine). */
  hostChanged(host: HTMLElement | null): void;
  /** Show this sheet at this view. */
  sheetChanged(change: SheetChange): void;
  /** A new document version (after any command, undo or redo). */
  documentChanged(doc: ProjectDoc): void;
  toolChanged(tool: ToolId): void;
  /** The active tool's `cancel()` (section 10): Esc, tool switch, sheet switch, Cancel in the dialog. */
  cancelTool(): void;
  /**
   * A key that passed the one shortcut gate (src/ui/common/shortcuts.ts), offered to the
   * canvas side before the workspace acts on it. True = it was used, and the workspace does
   * nothing more with it. The keys that arrive are C, D, Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z,
   * Enter, Escape, Backspace and Space (src/ui/workspace/keys.ts). All but Space are for
   * the active tool's `onKeyDown`; Space is the canvas's own (pan while it is held, section
   * 9.11) and arrives with its auto-repeats. No `keyup` comes through here.
   */
  toolKeyDown(event: KeyboardEvent): boolean;
}

export interface NoticeOptions {
  readonly kind?: 'info' | 'error';
  readonly sticky?: boolean;
  readonly action?: { readonly label: string; readonly run: () => void };
}

export interface WorkspaceSession {
  /** The open project: `handle`, `store` (dispatch commands here), `makeId`. */
  readonly project: OpenProject;
  getState(): WorkspaceState;
  subscribe(listener: () => void): () => void;

  // --- For the screens ---------------------------------------------------------------

  /** A click on a sheet in the rail. Goes through the sheet-switch path. */
  selectSheet(sheetId: Id): void;
  /**
   * A tool button or its letter. False when the tool is not available: there is no sheet,
   * or Draw on a sheet without a scale (the status bar then says why and the chip flashes).
   */
  selectTool(tool: ToolId): boolean;
  /** Ctrl+Z / Ctrl+Y. False when there was nothing to undo or redo. */
  undo(): boolean;
  redo(): boolean;
  /** Offers a key to the canvas side (`CanvasPort.toolKeyDown`). True = it was used. */
  toolKey(event: KeyboardEvent): boolean;
  /** The canvas host element appeared (or went: null). Called by the CanvasHost component. */
  setCanvasHost(host: HTMLElement | null): void;
  /** A press of the main button on the sheet: a notice that stays "until the next click on the sheet" goes. */
  sheetPressed(): void;
  /** Set scale in the dialog: `setCalibration`, the notice, and Draw becomes the active tool. */
  applyCalibration(entry: CalibrationEntry): void;
  /** Cancel or Esc in the dialog. The tool's `cancel()` is called. */
  cancelCalibration(): void;

  // --- For the canvas ----------------------------------------------------------------

  /** Connects the canvas. Returns the function that disconnects it. One port at a time. */
  attachCanvas(port: CanvasPort): () => void;
  /** The view of the current sheet changed (the engine's `view` event). Kept, and saved with the project. */
  viewChanged(view: SheetViewState): void;
  /** The active tool took its first click (`'next'`) or is back at its start (`'first'`). */
  setToolStep(step: ToolStep): void;
  /** The Calibrate tool has its two points: opens the Calibrate distance dialog for the current sheet. */
  requestCalibration(points: CalibrationPoints): void;
  /** Reads a sheet's stored thumbnail again (after it was written late). */
  refreshThumbnail(sheetId: Id): void;
  /**
   * The active tool did not take a click, with the sentence to show (a point off the sheet,
   * say). The status bar shows it in place of the tool's hint until the tool moves on.
   */
  toolRefused(message: string): void;
  /** What the status bar should say about the picture of the sheet on screen (null: nothing). */
  pictureChanged(note: PictureNote | null): void;

  // --- For the app session -----------------------------------------------------------

  setImporting(progress: ImportProgress | null): void;
  /** The project is being left. Nothing is called on the port after this but `hostChanged(null)`. */
  dispose(): void;
}

export interface WorkspaceOptions {
  readonly project: OpenProject;
  readonly platform: Pick<Platform, 'thumbs' | 'shell'>;
  /** Shows a notice; returns its id. */
  readonly notify: (text: string, options?: NoticeOptions) => number;
  readonly dismissNotice: (id: number) => void;
  readonly reportError: (error: unknown, where: string) => void;
  /** Counts a platform action as "busy" (the idle signal of tests). */
  readonly track?: <T>(action: () => Promise<T>) => Promise<T>;
  readonly now?: () => Date;
  /** For tests without a page. */
  readonly makeObjectUrl?: (blob: Blob) => string;
  readonly revokeObjectUrl?: (url: string) => void;
}

const has = (record: Readonly<Record<Id, unknown>>, key: Id): boolean => Object.hasOwn(record, key);

/** Section 6 step 1: the sheet now at the old position, else the one before it, else none. */
export function neighbourSheet(previousOrder: readonly Id[], order: readonly Id[], gone: Id): Id | null {
  if (order.length === 0) return null;
  const position = previousOrder.indexOf(gone);
  if (position < 0) return order[0] ?? null;
  return order[Math.min(position, order.length - 1)] ?? null;
}

/** Section 6 step 4, the load fallback. */
export function resolveCurrentSheet(doc: ProjectDoc, saved: Id | null): Id | null {
  if (saved !== null && has(doc.sheets, saved)) return saved;
  return doc.sheetOrder[0] ?? null;
}

function isUsableView(view: SheetViewState): boolean {
  return Number.isFinite(view.zoom) && view.zoom > 0 && Number.isFinite(view.cx) && Number.isFinite(view.cy);
}

export function createWorkspaceSession(options: WorkspaceOptions): WorkspaceSession {
  const { project, platform } = options;
  const { store } = project;
  const now = options.now ?? (() => new Date());
  const track = options.track ?? (<T>(action: () => Promise<T>): Promise<T> => action());
  const makeObjectUrl = options.makeObjectUrl ?? ((blob: Blob): string => URL.createObjectURL(blob));
  const revokeObjectUrl = options.revokeObjectUrl ?? ((url: string): void => URL.revokeObjectURL(url));
  const listeners = new Set<() => void>();

  let port: CanvasPort | null = null;
  let host: HTMLElement | null = null;
  let disposed = false;
  /** The sheet order before the latest change of the document: where a removed sheet was. */
  let previousOrder: readonly Id[] = store.getState().sheetOrder;
  /** Why Draw was refused, shown in place of the tool's own hint until something else happens. */
  let refusal: string | null = null;
  /** The "Scale set" notice on screen, if any. */
  let scaleNotice: number | null = null;
  /** Sheets whose thumbnail has been asked for. */
  const thumbsAsked = new Set<Id>();
  let warnedBadView = false;

  const initialDoc = store.getState();
  const initialCurrent = resolveCurrentSheet(initialDoc, project.getView().currentSheetId);
  const toolFor = (doc: ProjectDoc, sheetId: Id | null): ToolId => (calibrated(doc, sheetId) ? 'draw' : 'calibrate');

  let state: WorkspaceState = {
    doc: initialDoc,
    currentSheetId: initialCurrent,
    tool: toolFor(initialDoc, initialCurrent),
    toolStep: 'first',
    hint: '',
    save: project.saver.getState(),
    importing: null,
    zoom: initialCurrent !== null ? (project.getView().sheets[initialCurrent]?.zoom ?? null) : null,
    calibrating: null,
    thumbnails: {},
    scaleFlash: 0,
    picture: null,
  };
  state = { ...state, hint: hintOf(state) };
  if (project.getView().currentSheetId !== initialCurrent) project.setView({ ...project.getView(), currentSheetId: initialCurrent });

  function hintOf(s: WorkspaceState): string {
    if (s.currentSheetId === null) return '';
    return refusal ?? TOOL_HINTS[s.tool][s.toolStep];
  }

  function set(patch: Partial<WorkspaceState>): void {
    const next = { ...state, ...patch };
    state = { ...next, hint: hintOf(next) };
    for (const listener of [...listeners]) listener();
  }

  /** A call into the canvas side. Its failure is reported, never passed on to the screens. */
  function tell(what: string, call: (p: CanvasPort) => void): void {
    if (port === null) return;
    try {
      call(port);
    } catch (err) {
      options.reportError(err, `telling the canvas: ${what}`);
    }
  }

  function dropScaleNotice(): void {
    if (scaleNotice === null) return;
    const id = scaleNotice;
    scaleNotice = null;
    options.dismissNotice(id);
  }

  function calibrated(doc: ProjectDoc, sheetId: Id | null): boolean {
    const sheet = sheetId !== null ? doc.sheets[sheetId] : undefined;
    return sheet !== undefined && sheet.calibration !== null;
  }

  function savedViewOf(sheetId: Id | null): SheetViewState | null {
    if (sheetId === null) return null;
    const view = project.getView().sheets[sheetId];
    return view !== undefined && isUsableView(view) ? view : null;
  }

  /** Step 5: the one way the current sheet changes. */
  function switchSheet(sheetId: Id | null, doc: ProjectDoc): void {
    tell('cancel the tool', (p) => p.cancelTool());
    refusal = null;
    const view = savedViewOf(sheetId);
    const tool: ToolId = state.tool === 'draw' && !calibrated(doc, sheetId) ? 'calibrate' : state.tool;
    const toolChanged = tool !== state.tool;
    project.setView({ ...project.getView(), currentSheetId: sheetId });
    set({ doc, currentSheetId: sheetId, tool, toolStep: 'first', calibrating: null, zoom: view?.zoom ?? null, picture: null });
    tell('show a sheet', (p) => p.sheetChanged({ sheetId, view, doc }));
    if (toolChanged) tell('the tool', (p) => p.toolChanged(tool));
  }

  function loadThumbnail(sheetId: Id): void {
    if (thumbsAsked.has(sheetId)) return;
    thumbsAsked.add(sheetId);
    void track(() => platform.thumbs.read(project.handle, sheetId))
      .then((blob) => {
        if (disposed || blob === null) return;
        const previous = state.thumbnails[sheetId];
        set({ thumbnails: { ...state.thumbnails, [sheetId]: makeObjectUrl(blob) } });
        if (previous !== undefined) revokeObjectUrl(previous);
      })
      .catch((err: unknown) => {
        // The placeholder stays; a thumbnail that cannot be read is not worth a dialog.
        try {
          platform.shell.log('warn', `the thumbnail of a sheet could not be read: ${err instanceof Error ? err.message : String(err)}`);
        } catch {
          // The log is best effort.
        }
      });
  }

  function loadMissingThumbnails(doc: ProjectDoc): void {
    for (const sheetId of doc.sheetOrder) loadThumbnail(sheetId);
  }

  /** After every dispatch, undo and redo: the session is brought in step with the document. */
  function onDocumentChanged(): void {
    if (disposed) return;
    const doc = store.getState();
    const before = previousOrder;
    previousOrder = doc.sheetOrder;
    // The notice with its Undo link belongs to the change that made it: any later change ends it.
    dropScaleNotice();

    const current = state.currentSheetId;
    if (current !== null && !has(doc.sheets, current)) {
      switchSheet(neighbourSheet(before, doc.sheetOrder, current), doc);
    } else if (current === null && doc.sheetOrder.length > 0) {
      // The first drawings have just been added: the first of them is shown.
      switchSheet(doc.sheetOrder[0] ?? null, doc);
    } else if (state.tool === 'draw' && !calibrated(doc, current)) {
      // The sheet lost its scale (an undo): Draw is not available on it any more.
      tell('cancel the tool', (p) => p.cancelTool());
      refusal = null;
      set({ doc, tool: 'calibrate', toolStep: 'first' });
      tell('the tool', (p) => p.toolChanged('calibrate'));
    } else {
      set({ doc });
    }
    tell('a new document', (p) => p.documentChanged(doc));
    loadMissingThumbnails(doc);
  }

  const unfollowStore = store.subscribe(onDocumentChanged);
  const unfollowSaver = project.saver.subscribe(() => {
    if (disposed) return;
    const save = project.saver.getState();
    if (save !== state.save) set({ save });
  });
  loadMissingThumbnails(initialDoc);

  /** What a port is told when it meets a host element: everything it needs to draw. */
  function replay(): void {
    if (host === null) return;
    const element = host;
    const { doc, currentSheetId, tool } = state;
    tell('the host element', (p) => p.hostChanged(element));
    tell('show a sheet', (p) => p.sheetChanged({ sheetId: currentSheetId, view: savedViewOf(currentSheetId), doc }));
    tell('the tool', (p) => p.toolChanged(tool));
  }

  function undoOrRedo(which: 'undo' | 'redo'): boolean {
    if (disposed) return false;
    try {
      return which === 'undo' ? store.undo() : store.redo();
    } catch (err) {
      options.reportError(err, which === 'undo' ? 'undoing' : 'redoing');
      return false;
    }
  }

  function selectTool(tool: ToolId): boolean {
    if (disposed || state.currentSheetId === null) return false;
    if (tool === 'draw' && !calibrated(state.doc, state.currentSheetId)) {
      // The same message as the button's tooltip, in the status bar, and the chip flashes.
      refusal = DRAW_NEEDS_SCALE;
      set({ scaleFlash: state.scaleFlash + 1 });
      return false;
    }
    tell('cancel the tool', (p) => p.cancelTool());
    refusal = null;
    const changed = tool !== state.tool;
    set({ tool, toolStep: 'first', calibrating: null });
    if (changed) tell('the tool', (p) => p.toolChanged(tool));
    return true;
  }

  return {
    project,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    selectSheet(sheetId) {
      if (disposed || sheetId === state.currentSheetId || !has(state.doc.sheets, sheetId)) return;
      switchSheet(sheetId, state.doc);
    },

    selectTool,

    undo: () => undoOrRedo('undo'),
    redo: () => undoOrRedo('redo'),

    toolKey(event) {
      if (disposed || port === null || state.currentSheetId === null) return false;
      try {
        return port.toolKeyDown(event);
      } catch (err) {
        options.reportError(err, 'a key in the active tool');
        return false;
      }
    },

    setCanvasHost(next) {
      if (next === host) return;
      host = next;
      if (disposed) return;
      if (next === null) tell('the host element went', (p) => p.hostChanged(null));
      else replay();
    },

    sheetPressed() {
      dropScaleNotice();
    },

    applyCalibration(entry) {
      const pending = state.calibrating;
      if (disposed || pending === null) return;
      try {
        store.dispatch(
          setCalibration(pending.sheetId, {
            a: pending.a,
            b: pending.b,
            aZoom: pending.aZoom,
            bZoom: pending.bZoom,
            distanceFt: entry.distanceFt,
            enteredText: entry.enteredText,
            calibratedAt: now().toISOString(),
          }),
        );
      } catch (err) {
        // The command refused it (a point off the sheet, say): nothing changed.
        tell('cancel the tool', (p) => p.cancelTool());
        set({ calibrating: null, toolStep: 'first' });
        options.reportError(err, 'setting the scale');
        return;
      }
      const revision = store.revision;
      set({ calibrating: null });
      // Draw becomes the active tool (docs/PLAN.md 1b); the Calibrate tool is cancelled on the way.
      selectTool('draw');
      scaleNotice = options.notify(SCALE_SET_NOTICE, {
        sticky: true,
        action: {
          label: 'Undo',
          run: () => {
            // Only the calibration itself is ever taken back by this link.
            const mine = !disposed && store.revision === revision;
            dropScaleNotice();
            if (mine) undoOrRedo('undo');
          },
        },
      });
    },

    cancelCalibration() {
      if (disposed || state.calibrating === null) return;
      tell('cancel the tool', (p) => p.cancelTool());
      set({ calibrating: null, toolStep: 'first' });
    },

    attachCanvas(next) {
      port = next;
      if (!disposed) replay();
      return () => {
        if (port === next) port = null;
      };
    },

    viewChanged(view) {
      const sheetId = state.currentSheetId;
      if (disposed || sheetId === null) return;
      if (!isUsableView(view)) {
        // A view that is not finite numbers would stop the project from being saved (rule F5).
        if (!warnedBadView) {
          warnedBadView = true;
          try {
            platform.shell.log('warn', 'the canvas reported a view that is not finite numbers; it was not kept');
          } catch {
            // The log is best effort.
          }
        }
        return;
      }
      const saved = project.getView();
      const kept = saved.sheets[sheetId];
      if (kept?.zoom !== view.zoom || kept.cx !== view.cx || kept.cy !== view.cy) {
        project.setView({ currentSheetId: sheetId, sheets: { ...saved.sheets, [sheetId]: { zoom: view.zoom, cx: view.cx, cy: view.cy } } });
      }
      if (state.zoom !== view.zoom) set({ zoom: view.zoom });
    },

    setToolStep(step) {
      if (disposed) return;
      if (step === state.toolStep && refusal === null) return;
      refusal = null;
      set({ toolStep: step });
    },

    requestCalibration(points) {
      const sheetId = state.currentSheetId;
      if (disposed || sheetId === null) return;
      set({ calibrating: { a: { x: points.a.x, y: points.a.y }, b: { x: points.b.x, y: points.b.y }, aZoom: points.aZoom, bZoom: points.bZoom, sheetId } });
    },

    refreshThumbnail(sheetId) {
      if (disposed) return;
      thumbsAsked.delete(sheetId);
      loadThumbnail(sheetId);
    },

    toolRefused(message) {
      if (disposed || state.currentSheetId === null) return;
      refusal = message;
      set({});
    },

    pictureChanged(note) {
      if (disposed) return;
      const now = state.picture;
      if (now === note || (note !== null && now?.text === note.text && now.problem === note.problem)) return;
      set({ picture: note });
    },

    setImporting(progress) {
      if (disposed || progress === state.importing) return;
      set({ importing: progress });
    },

    dispose() {
      if (disposed) return;
      dropScaleNotice();
      if (host !== null) tell('the host element went', (p) => p.hostChanged(null));
      disposed = true;
      port = null;
      unfollowStore();
      unfollowSaver();
      for (const url of Object.values(state.thumbnails)) revokeObjectUrl(url);
    },
  };
}
