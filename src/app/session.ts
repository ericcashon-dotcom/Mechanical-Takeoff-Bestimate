/**
 * The session: what the program is showing right now and what it is busy with. It is NOT
 * the document (docs/ARCHITECTURE.md section 6): the drawn geometry lives in the core's
 * document store, which arrives with the bare slice. Nothing here is saved.
 *
 * A small store read by React through `useSyncExternalStore` (src/app/context.tsx). Every
 * action that talks to the platform is counted in `busy`, which is what the test hook's
 * "idle" signal reads.
 */
import { importSheets } from '../core/index';
import type { ProjectFile } from '../core/index';
import { NotImplementedInThisStage, PlatformError } from '../platform/types';
import type { LoadResult, Platform, ProjectHandle, ProjectSummary } from '../platform/types';
import { SAVE_ON_CLOSE_TIMEOUT_MS } from './autosave';
import { fileNotAddedText } from './importer';
import type { FileImporter, FileImportOutcome, ImportProgress } from './importer';
import { createOpenProject } from './project';
import type { OpenProject } from './project';
import { createWorkspaceSession } from './workspace';
import type { WorkspaceSession } from './workspace';

export type Screen =
  | { readonly kind: 'starting' }
  | { readonly kind: 'home' }
  | {
      readonly kind: 'workspace';
      readonly handle: ProjectHandle;
      /** The file as it was opened. The document as it is now is in `project.store`. */
      readonly file: ProjectFile;
      /** The open project: document store, saved view and save controller. */
      readonly project: OpenProject;
      /** What the workspace screens show and where the canvas is connected (src/app/workspace.ts). */
      readonly workspace: WorkspaceSession;
    }
  /** The test screen of the shared controls (src/ui/dev); reachable only through the test hook. */
  | { readonly kind: 'controls' };

export type ProjectList =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly projects: readonly ProjectSummary[] }
  | { readonly state: 'failed'; readonly message: string };

export interface Notice {
  readonly id: number;
  readonly kind: 'info' | 'error';
  readonly text: string;
  /** A notice that stays until it is closed. Error notices always stay. */
  readonly sticky: boolean;
  /** A link in the notice, such as Undo. */
  readonly action?: NoticeAction;
}

export interface NoticeAction {
  readonly label: string;
  readonly run: () => void;
}

/**
 * Connects the canvas (engine and tools) to a workspace that has just opened, normally with
 * `workspace.attachCanvas(port)`. Returns the function that takes it down again; it is
 * called when the project is left.
 */
export type CanvasConnector = (workspace: WorkspaceSession) => () => void;

/** An unexpected error, as the "Something went wrong" dialog shows it. */
export interface ErrorReport {
  readonly message: string;
  /** Everything worth copying into a message to whoever looks after the program. */
  readonly details: string;
}

export interface SessionState {
  readonly screen: Screen;
  readonly projects: ProjectList;
  readonly notices: readonly Notice[];
  readonly error: ErrorReport | null;
  /** How many platform actions are in flight. */
  readonly busy: number;
  /** True while a save of the open project is scheduled, in flight or waiting. */
  readonly savePending: boolean;
  /** The file being added right now, or null (docs/ARCHITECTURE.md 8.9, Progress). */
  readonly importing: ImportProgress | null;
}

export interface SessionStore {
  getState(): SessionState;
  subscribe(listener: () => void): () => void;

  /** Start-up: reads the start-up notice, lists the projects and shows Home. */
  start(): Promise<void>;
  refreshProjects(): Promise<void>;
  /** Makes a project and opens it. Resolves to true when the workspace is showing. */
  createProject(info: { name: string; jobNumber: string }): Promise<boolean>;
  /** Opens a project. A project that cannot be opened stays closed and a notice says why. */
  openProject(handle: ProjectHandle): Promise<boolean>;
  /**
   * Leaves the open project: saves what is not saved yet and waits for it (at most
   * `SAVE_ON_CLOSE_TIMEOUT_MS`), then shows Home. If that save fails, the project stays open
   * and a notice says why; choosing ← Projects again leaves all the same.
   */
  backToProjects(): Promise<void>;
  showControls(): void;
  /**
   * "Add files…": main's own dialog, then the import (8.9), one `importSheets` command per
   * file. Does nothing outside a project or while files are already being added. Leaving the
   * project or closing the window meanwhile aborts the signal the import was given; leaving
   * waits for the import to return first.
   */
  addFiles(): Promise<void>;
  /** The import behind `addFiles`: the raster service (8.14). Without one, `addFiles` says it is not built. */
  setImporter(importer: FileImporter | null): void;
  /**
   * How the canvas is connected to each workspace that opens (src/app/main.tsx sets it once).
   * A workspace that is open already is connected at once. Null disconnects.
   */
  setCanvasConnector(connector: CanvasConnector | null): void;
  /** Before the window closes: saves what is not saved yet and waits for it, at most `SAVE_ON_CLOSE_TIMEOUT_MS`. */
  prepareToClose(): Promise<void>;

  notify(text: string, options?: { kind?: 'info' | 'error'; sticky?: boolean; action?: NoticeAction }): number;
  dismissNotice(id: number): void;
  /** Logs an unexpected error and shows it. Nothing fails silently (section 13). */
  reportError(error: unknown, where: string): void;
  dismissError(): void;
}

/** The sentence of docs/ARCHITECTURE.md section 6 for work that could not be saved before leaving. */
export function notSavedSentence(projectName: string, cause: string): string {
  return `Your latest changes to ${projectName} are not saved in the project (${cause}).`;
}

/** "12 sheets added." (docs/ui-notes.md, Messages). */
export function sheetsAddedSentence(count: number): string {
  return count === 1 ? '1 sheet added.' : `${count} sheets added.`;
}

export const CRASH_NOTICE = 'Pipe Takeoff had a problem and reopened its window. Everything up to the last save is kept.';

/** The sentence for a project that was refused (docs/ARCHITECTURE.md section 7, Opening). */
export function refusalSentence(refusal: Extract<LoadResult, { ok: false }>, ownVersion: string): string {
  switch (refusal.status) {
    case 'newer-version':
      return refusal.writtenBy !== undefined
        ? `This project was saved by Pipe Takeoff ${refusal.writtenBy}. This is ${ownVersion}. Install that version or newer to open it.`
        : `This project was saved by a newer version of Pipe Takeoff. This is ${ownVersion}. Install the newer version to open it.`;
    case 'in-use':
      return `The project file is in use by another program: ${refusal.problem}. Try again.`;
    case 'unreadable':
      return `This project cannot be opened: ${refusal.problem}. Nothing has been deleted.`;
  }
}

/** The same sentence for a card on Home, from the listing alone. */
export function cannotOpenSentence(summary: ProjectSummary, ownVersion: string): string {
  if (summary.writtenBy !== undefined) return refusalSentence({ ok: false, status: 'newer-version', problem: '', writtenBy: summary.writtenBy }, ownVersion);
  return `This project cannot be opened: ${summary.problem ?? 'the reason is not known'}. Nothing has been deleted.`;
}

export function describeUnknown(error: unknown): { message: string; stack: string | null } {
  if (error instanceof Error) return { message: error.message !== '' ? error.message : error.name, stack: error.stack ?? null };
  if (typeof error === 'string') return { message: error, stack: null };
  try {
    return { message: JSON.stringify(error) ?? String(error), stack: null };
  } catch {
    return { message: String(error), stack: null };
  }
}

export interface SessionOptions {
  readonly platform: Platform;
  readonly now?: () => Date;
  /** The import behind "Add files…"; can also be set later with `setImporter`. */
  readonly importer?: FileImporter;
  /** How the canvas is connected; can also be set later with `setCanvasConnector`. */
  readonly canvasConnector?: CanvasConnector;
  /** For tests of saving: the save controller's delays (defaults in src/app/autosave.ts). */
  readonly saveDebounceMs?: number;
  readonly saveMaxWaitMs?: number;
  /** How long leaving or closing waits for the save. */
  readonly saveOnCloseTimeoutMs?: number;
}

export function createSession(options: SessionOptions): SessionStore {
  const { platform } = options;
  const now = options.now ?? (() => new Date());
  const listeners = new Set<() => void>();
  const saveOnCloseTimeoutMs = options.saveOnCloseTimeoutMs ?? SAVE_ON_CLOSE_TIMEOUT_MS;
  let state: SessionState = { screen: { kind: 'starting' }, projects: { state: 'loading' }, notices: [], error: null, busy: 0, savePending: false, importing: null };
  let nextNoticeId = 1;
  let importer: FileImporter | null = options.importer ?? null;
  let canvasConnector: CanvasConnector | null = options.canvasConnector ?? null;
  /** Takes down the canvas of the open workspace. */
  let disconnectCanvas: (() => void) | null = null;
  /** Stops following the open project's save controller. */
  let unfollowSaver: (() => void) | null = null;
  /** The project whose user has been told that leaving loses unsaved changes. */
  let warnedUnsaved: OpenProject | null = null;
  /**
   * The batch of files being added, from the moment the dialog opens: its project, how the
   * import is told to stop, and a promise that resolves when it has ended. One at a time.
   */
  const batches = new Set<{ readonly project: OpenProject; readonly stop: AbortController; readonly ended: Promise<void> }>();
  /** The batch that is adding files to this project, if there is one. */
  const batchOf = (project: OpenProject) => [...batches].find((b) => b.project === project) ?? null;

  function set(patch: Partial<SessionState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  /** Runs a platform action, counted in `busy`. */
  async function busy<T>(action: () => Promise<T>): Promise<T> {
    set({ busy: state.busy + 1 });
    try {
      return await action();
    } finally {
      set({ busy: state.busy - 1 });
    }
  }

  function notify(text: string, opts: { kind?: 'info' | 'error'; sticky?: boolean; action?: NoticeAction } = {}): number {
    const kind = opts.kind ?? 'info';
    const notice: Notice = { id: nextNoticeId++, kind, text, sticky: opts.sticky ?? kind === 'error', ...(opts.action !== undefined ? { action: opts.action } : {}) };
    set({ notices: [...state.notices, notice] });
    return notice.id;
  }

  function dismissNotice(id: number): void {
    if (state.notices.some((n) => n.id === id)) set({ notices: state.notices.filter((n) => n.id !== id) });
  }

  function connectCanvas(workspace: WorkspaceSession): void {
    if (canvasConnector === null) return;
    try {
      disconnectCanvas = canvasConnector(workspace);
    } catch (err) {
      reportError(err, 'connecting the canvas');
    }
  }

  function takeDownCanvas(): void {
    const disconnect = disconnectCanvas;
    disconnectCanvas = null;
    if (disconnect === null) return;
    try {
      disconnect();
    } catch (err) {
      reportError(err, 'taking down the canvas');
    }
  }

  /** The progress of the batch, for the session's own state and for the workspace screens. */
  function setImporting(progress: ImportProgress | null): void {
    if (state.screen.kind === 'workspace') state.screen.workspace.setImporting(progress);
    if (state.importing !== progress) set({ importing: progress });
  }

  function reportError(error: unknown, where: string): void {
    const { message, stack } = describeUnknown(error);
    const code = error instanceof PlatformError ? ` [${error.code}]` : '';
    const details = [
      `Pipe Takeoff ${platform.appVersion} (${platform.kind})`,
      `When: ${now().toISOString()}`,
      `Where: ${where}`,
      `Message: ${message}${code}`,
      ...(stack !== null ? ['', stack] : []),
    ].join('\n');
    try {
      platform.shell.log('error', `${where}: ${message}${code}${stack !== null ? `\n${stack}` : ''}`);
    } catch {
      // The log is best effort; the dialog below still shows the error.
    }
    const shown = error instanceof NotImplementedInThisStage ? `This part of the program is not built yet (${error.member}).` : message;
    set({ error: { message: shown, details } });
  }

  async function loadList(): Promise<void> {
    try {
      const projects = await platform.library.list();
      set({ projects: { state: 'ready', projects } });
    } catch (err) {
      const { message } = describeUnknown(err);
      platform.shell.log('error', `library.list failed: ${message}`);
      set({ projects: { state: 'failed', message } });
    }
  }

  async function open(handle: ProjectHandle): Promise<boolean> {
    const result = await platform.project.load(handle);
    if (!result.ok) {
      notify(refusalSentence(result, platform.appVersion), { kind: 'error' });
      return false;
    }
    const previous = openProjectNow();
    if (previous !== null) release(previous);
    const project = createOpenProject({
      platform,
      handle,
      file: result.file,
      now,
      ...(options.saveDebounceMs !== undefined ? { debounceMs: options.saveDebounceMs } : {}),
      ...(options.saveMaxWaitMs !== undefined ? { maxWaitMs: options.saveMaxWaitMs } : {}),
    });
    const follow = (): void => {
      if (state.savePending !== project.saver.pending) set({ savePending: project.saver.pending });
    };
    unfollowSaver = project.saver.subscribe(follow);
    const workspace = createWorkspaceSession({ project, platform, notify, dismissNotice, reportError, track: busy, now });
    set({ screen: { kind: 'workspace', handle, file: result.file, project, workspace }, savePending: project.saver.pending });
    connectCanvas(workspace);
    return true;
  }

  function openProjectNow(): OpenProject | null {
    return state.screen.kind === 'workspace' ? state.screen.project : null;
  }

  function workspaceOf(project: OpenProject): WorkspaceSession | null {
    return state.screen.kind === 'workspace' && state.screen.project === project ? state.screen.workspace : null;
  }

  /** Stops saving for a project that is being left. */
  function release(project: OpenProject): void {
    unfollowSaver?.();
    unfollowSaver = null;
    if (warnedUnsaved === project) warnedUnsaved = null;
    takeDownCanvas();
    workspaceOf(project)?.dispose();
    project.dispose();
  }

  /** One file of a batch has ended: dispatch its command, or say why it was not added. Returns the sheets added. */
  function fileEnded(project: OpenProject, result: FileImportOutcome): number {
    if (result.outcome !== 'imported') {
      platform.shell.log('warn', `import: ${result.outcome}: ${result.message}${result.detail !== undefined ? ` (${result.detail})` : ''}`);
      notify(fileNotAddedText(result), { kind: 'error' });
      return 0;
    }
    const discardCopies = (): void => {
      for (const source of result.command.sources) {
        platform.sources.discard(project.handle, source.file).catch((discardError: unknown) => {
          platform.shell.log('warn', `import: could not discard an unused copy: ${describeUnknown(discardError).message}`);
        });
      }
    };
    if (openProjectNow() !== project) {
      // The project is no longer open, so nothing would save this change: the file is not
      // added, and the copy made for it goes. Never a sheet that only seems to be there.
      platform.shell.log('warn', 'import: a file ended after its project was left; it was not added');
      discardCopies();
      return 0;
    }
    try {
      project.store.dispatch(importSheets(result.command));
      return result.command.sheets.length;
    } catch (err) {
      // The command was refused, so nothing refers to the copies this import has just made.
      discardCopies();
      reportError(err, 'adding the sheets of a file');
      return 0;
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    start: () =>
      busy(async () => {
        try {
          const startup = await platform.shell.startupNotice();
          if (startup?.kind === 'window-reopened') notify(CRASH_NOTICE, { sticky: true });
        } catch (err) {
          reportError(err, 'reading the start-up notice');
        }
        await loadList();
        set({ screen: { kind: 'home' } });
      }),

    refreshProjects: () =>
      busy(async () => {
        if (state.projects.state === 'failed') set({ projects: { state: 'loading' } });
        await loadList();
      }),

    createProject: (info) =>
      busy(async () => {
        try {
          const handle = await platform.library.create(info);
          return await open(handle);
        } catch (err) {
          reportError(err, 'creating a project');
          return false;
        }
      }),

    openProject: (handle) =>
      busy(async () => {
        try {
          const opened = await open(handle);
          // A refused project may have changed on disk since it was listed: show the list as it is now.
          if (!opened) await loadList();
          return opened;
        } catch (err) {
          reportError(err, 'opening a project');
          return false;
        }
      }),

    backToProjects: () =>
      busy(async () => {
        const project = openProjectNow();
        if (project !== null) {
          const batch = batchOf(project);
          if (batch !== null) {
            // Leaving while drawings are being added stops the batch the way Stop will
            // (8.9): the file in hand ends or adds nothing, the files that ended stay added
            // and are saved below. The question that comes first is later in Phase 1.
            batch.stop.abort();
            await batch.ended;
            if (openProjectNow() !== project) return;
          }
          const flushed = await project.saver.flush(saveOnCloseTimeoutMs);
          if (openProjectNow() !== project) return;
          if (!flushed.saved && warnedUnsaved !== project) {
            // Work is never dropped silently (section 6): the first try stays in the project.
            warnedUnsaved = project;
            notify(`${notSavedSentence(project.store.getState().info.name, flushed.cause)} Choose ← Projects again to leave without them.`, { kind: 'error' });
            return;
          }
          if (!flushed.saved) platform.shell.log('error', `left a project with unsaved changes: ${flushed.cause}`);
          release(project);
        }
        set({ screen: { kind: 'home' }, savePending: false, importing: null });
        await loadList();
      }),

    showControls() {
      const project = openProjectNow();
      if (project !== null) release(project);
      set({ screen: { kind: 'controls' }, savePending: false });
    },

    addFiles: () =>
      busy(async () => {
        const project = openProjectNow();
        if (project === null || batches.size > 0) return;
        const using = importer;
        if (using === null) {
          reportError(new NotImplementedInThisStage('raster.importFiles'), 'adding files');
          return;
        }
        let sheetsAdded = 0;
        let ended: () => void = () => undefined;
        const stop = new AbortController();
        const batch = { project, stop, ended: new Promise<void>((resolve) => (ended = resolve)) };
        batches.add(batch);
        try {
          const files = await platform.sources.pick('files');
          if (files.length === 0 || openProjectNow() !== project || stop.signal.aborted) return;
          const first = files[0];
          setImporting({ fileIndex: 0, fileCount: files.length, fileName: first?.name ?? '', page: 0, pageCount: null });
          await using.importFiles(
            project.handle,
            files,
            project.makeId,
            (progress) => {
              if (openProjectNow() === project) setImporting(progress);
            },
            (result) => {
              sheetsAdded += fileEnded(project, result);
            },
            stop.signal,
          );
        } catch (err) {
          reportError(err, 'adding files');
        } finally {
          batches.delete(batch);
          setImporting(null);
          ended();
        }
        if (sheetsAdded > 0) notify(sheetsAddedSentence(sheetsAdded));
      }),

    setImporter(next) {
      importer = next;
    },

    setCanvasConnector(next) {
      takeDownCanvas();
      canvasConnector = next;
      if (state.screen.kind === 'workspace') connectCanvas(state.screen.workspace);
    },

    prepareToClose: () =>
      busy(async () => {
        const project = openProjectNow();
        if (project === null) return;
        // A batch that is still being added is told to stop; what it has added is saved below.
        batchOf(project)?.stop.abort();
        // Said in the log before and after, so that the log shows whether a change was
        // written because the window was closing or had been written before.
        const unsaved = project.saver.pending || project.saver.getState().kind !== 'saved';
        if (unsaved) platform.shell.log('info', 'the window is closing: saving what is not saved yet');
        const flushed = await project.saver.flush(saveOnCloseTimeoutMs);
        if (!flushed.saved) platform.shell.log('error', `the window is closing with unsaved changes: ${flushed.cause}`);
        else if (unsaved) platform.shell.log('info', 'the window is closing: saved');
      }),

    notify,
    dismissNotice,
    reportError,
    dismissError() {
      if (state.error !== null) set({ error: null });
    },
  };
}
