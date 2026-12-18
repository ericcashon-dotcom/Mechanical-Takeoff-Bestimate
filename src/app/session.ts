/**
 * The session: what the program is showing right now and what it is busy with. It is NOT
 * the document (docs/ARCHITECTURE.md section 6): the drawn geometry lives in the core's
 * document store, which arrives with the bare slice. Nothing here is saved.
 *
 * A small store read by React through `useSyncExternalStore` (src/app/context.tsx). Every
 * action that talks to the platform is counted in `busy`, which is what the test hook's
 * "idle" signal reads.
 */
import type { ProjectFile } from '../core/index';
import { NotImplementedInThisStage, PlatformError } from '../platform/types';
import type { LoadResult, Platform, ProjectHandle, ProjectSummary } from '../platform/types';

export type Screen =
  | { readonly kind: 'starting' }
  | { readonly kind: 'home' }
  | { readonly kind: 'workspace'; readonly handle: ProjectHandle; readonly file: ProjectFile }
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
}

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
  backToProjects(): Promise<void>;
  showControls(): void;

  notify(text: string, options?: { kind?: 'info' | 'error'; sticky?: boolean }): number;
  dismissNotice(id: number): void;
  /** Logs an unexpected error and shows it. Nothing fails silently (section 13). */
  reportError(error: unknown, where: string): void;
  dismissError(): void;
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
}

export function createSession(options: SessionOptions): SessionStore {
  const { platform } = options;
  const now = options.now ?? (() => new Date());
  const listeners = new Set<() => void>();
  let state: SessionState = { screen: { kind: 'starting' }, projects: { state: 'loading' }, notices: [], error: null, busy: 0 };
  let nextNoticeId = 1;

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

  function notify(text: string, opts: { kind?: 'info' | 'error'; sticky?: boolean } = {}): number {
    const kind = opts.kind ?? 'info';
    const notice: Notice = { id: nextNoticeId++, kind, text, sticky: opts.sticky ?? kind === 'error' };
    set({ notices: [...state.notices, notice] });
    return notice.id;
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
    set({ screen: { kind: 'workspace', handle, file: result.file } });
    return true;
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
        set({ screen: { kind: 'home' } });
        await loadList();
      }),

    showControls() {
      set({ screen: { kind: 'controls' } });
    },

    notify,
    dismissNotice(id) {
      if (state.notices.some((n) => n.id === id)) set({ notices: state.notices.filter((n) => n.id !== id) });
    },
    reportError,
    dismissError() {
      if (state.error !== null) set({ error: null });
    },
  };
}
