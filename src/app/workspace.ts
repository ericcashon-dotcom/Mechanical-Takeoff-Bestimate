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
 *   step 2   after an undo or redo whose entry touched sheets that still exist, when the
 *            current sheet is not one of them, the first of them in sheet order becomes
 *            current, and a notice says "Undid <label> on <sheet name>" (or "Redid ...");
 *   step 3   the selection and the highlight drop ids that no longer exist;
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
import { deleteRuns, setCalibration } from '../core/index';
import type { HistoryTarget, Id, Point, ProjectDoc, SheetViewState } from '../core/index';
import type { Platform } from '../platform/types';
import type { SaveState } from './autosave';
import type { ImportProgress } from './importer';
import type { OpenProject } from './project';

/** The tools on screen (docs/ARCHITECTURE.md section 10). Pan (H) is not built yet: Space+drag and the middle button pan in every tool. */
export type ToolId = 'select' | 'calibrate' | 'draw' | 'measure';
export const TOOL_IDS: readonly ToolId[] = ['select', 'calibrate', 'draw', 'measure'];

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
    next: 'Click to add a segment · double-click or Enter to finish · Backspace takes back a segment · Esc to stop',
  },
  measure: {
    first: 'Click where the measurement starts. Nothing is drawn or counted',
    next: 'Click where it ends · Esc to clear',
  },
  select: {
    first: 'Click a run to select it',
    next: 'Delete removes the selected run · Esc clears the selection',
  },
};
/** Measure on a sheet with no scale (docs/ARCHITECTURE.md section 10, Measure). */
export const MEASURE_NO_SCALE = 'No scale on this sheet: calibrate it to measure in feet';
/** Why Draw is not available on a sheet without a scale (tooltip and status bar). */
export const DRAW_NEEDS_SCALE = 'Calibrate this sheet first (C)';
/**
 * The notice after Set scale (docs/ui-notes.md, "Dialogs and notices", the wording without a
 * paper size: the paper-scale check is not built yet). The Measure tool becomes active.
 */
export const SCALE_SET_NOTICE = 'Scale set. Check it: measure another dimension you know that runs the other way from the one you used.';
/** A calibration asked for on a sheet that is no longer the one on screen. */
export const CALIBRATION_SHEET_CHANGED = 'The sheet changed before the distance was asked for, so no scale was set. Click the two ends again.';

/** "Undid Draw run on P-102", "Redid Add sheets" (ARCHITECTURE.md section 6). */
export function historyNotice(which: 'undo' | 'redo', label: string, sheetName: string | null): string {
  return `${which === 'undo' ? 'Undid' : 'Redid'} ${label}${sheetName !== null ? ` on ${sheetName}` : ''}`;
}

/** The tooltip of the undo and redo buttons: "Undo Draw run", "Undo Draw run (P-102)", "Nothing to undo". */
export function historyTooltip(which: 'undo' | 'redo', step: HistoryStep | null): string {
  const verb = which === 'undo' ? 'Undo' : 'Redo';
  if (step === null) return `Nothing to ${which}`;
  return `${verb} ${step.label}${step.otherSheetName !== null ? ` (${step.otherSheetName})` : ''}`;
}

/** The notice after Delete in Select. */
export function deletedNotice(numbers: readonly number[]): string {
  if (numbers.length === 1) return `Deleted Run ${String(numbers[0])}. Ctrl+Z brings it back.`;
  return `Deleted ${String(numbers.length)} runs. Ctrl+Z brings them back.`;
}

/** The two clicks of a calibration: sheet pixels, and the view zoom at each click. */
export interface CalibrationPoints {
  readonly a: Point;
  readonly b: Point;
  readonly aZoom: number;
  readonly bZoom: number;
  /**
   * The sheet the two points were clicked on. The Calibrate tool always passes it; a request
   * for a sheet that is not the one on screen is refused. Without it (the test hook), the
   * sheet on screen.
   */
  readonly sheetId?: Id;
}

/** The next undo or redo as the top bar shows it. */
export interface HistoryStep {
  readonly label: string;
  /** The sheet it changes when that is not the sheet on screen (it then comes on screen first), else null. */
  readonly otherSheetName: string | null;
}

/** What the Measure tool measured last; null while there is no finished measurement. */
export type MeasureReading =
  /** Feet, unrounded (the core's `distanceFt`). */
  | { readonly kind: 'length'; readonly feet: number }
  /** The sheet has no scale: there is no length. */
  | { readonly kind: 'no-scale' };

export type LengthsScope = 'sheet' | 'project';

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
  /** The selected runs (Select tool), all on the current sheet. */
  readonly selection: readonly Id[];
  /** The run a Lengths row was clicked for, or null. Stays until another row is clicked, the same one again, or the sheet changes. */
  readonly highlight: Id | null;
  /** The run whose Lengths row the pointer is on, or null. */
  readonly hover: Id | null;
  /** The next undo and the next redo, or null when there is none. */
  readonly undo: HistoryStep | null;
  readonly redo: HistoryStep | null;
  /** The last finished measurement of the Measure tool, or null. */
  readonly measurement: MeasureReading | null;
  /** What the Lengths panel lists. */
  readonly lengthsScope: LengthsScope;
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
  /** The selected runs changed (drawn with a halo whatever tool is active). */
  selectionChanged?(ids: ReadonlySet<Id>): void;
  /** The highlighted runs changed (a Lengths row clicked or under the pointer). */
  highlightChanged?(ids: ReadonlySet<Id>): void;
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
  /**
   * Ctrl+Z / Ctrl+Y and the top bar's buttons. False when there was nothing to undo or redo.
   * The sheet the change is on comes on screen, and a notice names it when it was not the
   * sheet on screen (ARCHITECTURE.md section 6, "Keeping the session in step").
   */
  undo(): boolean;
  redo(): boolean;
  /** Delete or Backspace with runs selected: `deleteRuns`, undoable, with a notice. False when nothing was selected. */
  deleteSelection(): boolean;
  /** Esc in Select: the selection is cleared. False when there was none. */
  clearSelection(): boolean;
  /** A click on a Lengths row: highlights the run (again: un-highlights it), and shows its sheet first. */
  highlightRun(runId: Id): void;
  /** The pointer is on a Lengths row (or left it: null). */
  hoverRun(runId: Id | null): void;
  setLengthsScope(scope: LengthsScope): void;
  /** Ctrl+S: saves now (the save controller's flush). */
  saveNow(): void;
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
  /** The Select tool's click: these runs are selected now (empty: none). */
  selectRuns(ids: readonly Id[]): void;
  /** The Measure tool finished a measurement, or cleared it (null). */
  measured(reading: MeasureReading | null): void;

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

/** Section 6 step 2: the first sheet of the entry, in sheet order, that still exists. */
function firstTouched(doc: ProjectDoc, target: HistoryTarget | null): Id | null {
  if (target === null) return null;
  return doc.sheetOrder.find((id) => target.sheetIds.includes(id)) ?? null;
}

function stepOf(doc: ProjectDoc, current: Id | null, target: HistoryTarget | null): HistoryStep | null {
  if (target === null) return null;
  const touched = firstTouched(doc, target);
  const onCurrent = current !== null && target.sheetIds.includes(current);
  const other = !onCurrent && touched !== null ? (doc.sheets[touched]?.name ?? null) : null;
  return { label: target.label, otherSheetName: other };
}

function sameReading(a: MeasureReading | null, b: MeasureReading | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === 'length' && b.kind === 'length') return a.feet === b.feet;
  return a.kind === b.kind;
}

function sameIds(a: readonly Id[], b: readonly Id[]): boolean {
  return a.length === b.length && a.every((id, i) => b[i] === id);
}

function sameStep(a: HistoryStep | null, b: HistoryStep | null): boolean {
  if (a === null || b === null) return a === b;
  return a.label === b.label && a.otherSheetName === b.otherSheetName;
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
  /**
   * The tool the user chose last. A sheet without a scale cannot have Draw, so Calibrate
   * stands in for it there; back on a sheet with a scale, the chosen tool comes back.
   */
  let chosen: ToolId = toolFor(initialDoc, initialCurrent);

  let state: WorkspaceState = {
    doc: initialDoc,
    currentSheetId: initialCurrent,
    tool: chosen,
    toolStep: 'first',
    hint: '',
    save: project.saver.getState(),
    importing: null,
    zoom: initialCurrent !== null ? (project.getView().sheets[initialCurrent]?.zoom ?? null) : null,
    calibrating: null,
    thumbnails: {},
    scaleFlash: 0,
    picture: null,
    selection: [],
    highlight: null,
    hover: null,
    undo: stepOf(initialDoc, initialCurrent, store.undoTarget),
    redo: stepOf(initialDoc, initialCurrent, store.redoTarget),
    measurement: null,
    lengthsScope: 'sheet',
  };
  state = { ...state, hint: hintOf(state) };
  if (project.getView().currentSheetId !== initialCurrent) project.setView({ ...project.getView(), currentSheetId: initialCurrent });

  function hintOf(s: WorkspaceState): string {
    if (s.currentSheetId === null) return '';
    if (refusal !== null) return refusal;
    const own = TOOL_HINTS[s.tool][s.toolStep];
    if (s.tool === 'measure' && !calibrated(s.doc, s.currentSheetId)) return `${MEASURE_NO_SCALE} · ${own}`;
    return own;
  }

  function set(patch: Partial<WorkspaceState>): void {
    const before = state;
    const next = { ...state, ...patch };
    const undo = stepOf(next.doc, next.currentSheetId, store.undoTarget);
    const redo = stepOf(next.doc, next.currentSheetId, store.redoTarget);
    state = { ...next, undo: sameStep(undo, next.undo) ? next.undo : undo, redo: sameStep(redo, next.redo) ? next.redo : redo };
    state = { ...state, hint: hintOf(state) };
    if (state.selection !== before.selection && !sameIds(state.selection, before.selection)) tell('the selection', (p) => p.selectionChanged?.(new Set(state.selection)));
    if (state.highlight !== before.highlight || state.hover !== before.hover) tell('the highlight', (p) => p.highlightChanged?.(highlightSet(state)));
    for (const listener of [...listeners]) listener();
  }

  function highlightSet(s: WorkspaceState): ReadonlySet<Id> {
    const ids = new Set<Id>();
    if (s.highlight !== null) ids.add(s.highlight);
    if (s.hover !== null) ids.add(s.hover);
    return ids;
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

  /** The tool a sheet gets: the chosen one, unless that is Draw and the sheet has no scale. */
  function toolOn(doc: ProjectDoc, sheetId: Id | null): ToolId {
    return chosen === 'draw' && !calibrated(doc, sheetId) ? 'calibrate' : chosen;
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
    const tool = toolOn(doc, sheetId);
    const toolChanged = tool !== state.tool;
    project.setView({ ...project.getView(), currentSheetId: sheetId });
    set({ doc, currentSheetId: sheetId, tool, toolStep: 'first', calibrating: null, zoom: view?.zoom ?? null, picture: null, selection: [], highlight: null, hover: null, measurement: null });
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
        log('warn', `the thumbnail of a sheet could not be read: ${err instanceof Error ? err.message : String(err)}`);
      });
  }

  function log(level: 'info' | 'warn' | 'error', message: string): void {
    try {
      platform.shell.log(level, message);
    } catch {
      // The log is best effort.
    }
  }

  function loadMissingThumbnails(doc: ProjectDoc): void {
    for (const sheetId of doc.sheetOrder) loadThumbnail(sheetId);
  }

  /** Step 3: the selection and the highlight keep only runs that exist (and, for the selection, are on the sheet on screen). */
  function reconciled(doc: ProjectDoc, sheetId: Id | null): Partial<WorkspaceState> {
    const patch: { selection?: readonly Id[]; highlight?: Id | null; hover?: Id | null } = {};
    const kept = state.selection.filter((id) => has(doc.runs, id) && doc.runs[id]?.sheetId === sheetId);
    if (kept.length !== state.selection.length) patch.selection = kept;
    if (state.highlight !== null && !has(doc.runs, state.highlight)) patch.highlight = null;
    if (state.hover !== null && !has(doc.runs, state.hover)) patch.hover = null;
    return patch;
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
      set({ doc, tool: 'calibrate', toolStep: 'first', ...reconciled(doc, current) });
      tell('the tool', (p) => p.toolChanged('calibrate'));
    } else {
      set({ doc, ...reconciled(doc, current) });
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
    tell('the selection', (p) => p.selectionChanged?.(new Set(state.selection)));
    tell('the highlight', (p) => p.highlightChanged?.(highlightSet(state)));
  }

  function undoOrRedo(which: 'undo' | 'redo'): boolean {
    if (disposed) return false;
    const target = which === 'undo' ? store.undoTarget : store.redoTarget;
    const shownBefore = state.currentSheetId;
    let done: boolean;
    try {
      done = which === 'undo' ? store.undo() : store.redo();
    } catch (err) {
      options.reportError(err, which === 'undo' ? 'undoing' : 'redoing');
      return false;
    }
    if (!done || target === null || disposed) return done;
    // Step 2: the change is never out of sight. (Step 1 has already run in onDocumentChanged.)
    const doc = store.getState();
    const touched = firstTouched(doc, target);
    const current = state.currentSheetId;
    if (touched !== null && (current === null || !target.sheetIds.includes(current))) switchSheet(touched, doc);
    // The one notice format, whenever the change was not on the sheet that was on screen.
    const onShown = shownBefore !== null && target.sheetIds.includes(shownBefore);
    if (!onShown || state.currentSheetId !== shownBefore) {
      const named = firstTouched(doc, target);
      options.notify(historyNotice(which, target.label, named !== null ? (doc.sheets[named]?.name ?? null) : null));
    }
    return true;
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
    chosen = tool;
    const changed = tool !== state.tool;
    set({ tool, toolStep: 'first', calibrating: null, measurement: null, ...(changed ? { selection: [] } : {}) });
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

    deleteSelection() {
      if (disposed || state.selection.length === 0) return false;
      const doc = state.doc;
      const ids = state.selection.filter((id) => has(doc.runs, id));
      if (ids.length === 0) return false;
      const numbers = ids.map((id) => doc.runs[id]?.number ?? 0);
      try {
        store.dispatch(deleteRuns(ids));
      } catch (err) {
        options.reportError(err, 'deleting runs');
        return false;
      }
      options.notify(deletedNotice(numbers));
      return true;
    },

    clearSelection() {
      if (disposed || state.selection.length === 0) return false;
      set({ selection: [], toolStep: 'first' });
      return true;
    },

    highlightRun(runId) {
      if (disposed) return;
      const run = state.doc.runs[runId];
      if (run === undefined) return;
      if (state.highlight === runId) {
        set({ highlight: null });
        return;
      }
      if (run.sheetId !== state.currentSheetId) switchSheet(run.sheetId, state.doc);
      set({ highlight: runId });
    },

    hoverRun(runId) {
      if (disposed) return;
      const next = runId !== null && has(state.doc.runs, runId) ? runId : null;
      if (next !== state.hover) set({ hover: next });
    },

    setLengthsScope(scope) {
      if (disposed || scope === state.lengthsScope) return;
      set({ lengthsScope: scope });
    },

    saveNow() {
      if (disposed) return;
      void track(() => project.saver.flush()).catch((err: unknown) => {
        options.reportError(err, 'saving');
      });
    },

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
      if (pending.sheetId !== state.currentSheetId) {
        // Never a scale on a sheet that is not on screen.
        tell('cancel the tool', (p) => p.cancelTool());
        set({ calibrating: null, toolStep: 'first' });
        options.notify(CALIBRATION_SHEET_CHANGED, { kind: 'error' });
        return;
      }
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
      // Measure becomes the active tool, so the check the notice asks for can be made at once
      // (ARCHITECTURE.md section 10, Calibrate step 3); the Calibrate tool is cancelled on the way.
      selectTool('measure');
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
          log('warn', 'the canvas reported a view that is not finite numbers; it was not kept');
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
      const current = state.currentSheetId;
      if (disposed || current === null) return;
      const sheetId = points.sheetId ?? current;
      if (sheetId !== current) {
        // The tool clicked its points on another sheet than the one on screen now.
        log('warn', 'a calibration was asked for on a sheet that is not on screen; it was refused');
        tell('cancel the tool', (p) => p.cancelTool());
        set({ calibrating: null, toolStep: 'first' });
        options.notify(CALIBRATION_SHEET_CHANGED, { kind: 'error' });
        return;
      }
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

    selectRuns(ids) {
      if (disposed) return;
      const sheetId = state.currentSheetId;
      const kept = ids.filter((id, i) => ids.indexOf(id) === i && state.doc.runs[id]?.sheetId === sheetId);
      if (kept.length === state.selection.length && kept.every((id, i) => state.selection[i] === id)) return;
      refusal = null;
      set({ selection: kept, toolStep: kept.length > 0 ? 'next' : 'first' });
    },

    measured(reading) {
      if (disposed) return;
      const now = state.measurement;
      if (sameReading(now, reading)) return;
      set({ measurement: reading });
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
