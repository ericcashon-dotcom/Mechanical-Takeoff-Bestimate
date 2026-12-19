/**
 * The one module through which the app hands the user interface what it needs: the
 * platform (chosen once at start-up, src/app/platform.ts) and the session store. Components
 * import this file and src/platform/types, never a backend, and never test for Electron
 * themselves (docs/ARCHITECTURE.md section 3).
 */
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { ProjectDoc } from '../core/index';
import type { Platform } from '../platform/types';
import type { SaveState } from './autosave';
import type { OpenProject } from './project';
import type { SessionState, SessionStore } from './session';
import type { WorkspaceSession, WorkspaceState } from './workspace';

export type { ErrorReport, Notice, NoticeAction, ProjectList, Screen, SessionState, SessionStore, UnsavedChoice, UnsavedQuestion } from './session';
export { cannotOpenSentence, notSavedSentence, rescueSentence } from './session';
export type { SaveState } from './autosave';
export type { ImportProgress } from './importer';
export type { OpenProject } from './project';
export { DRAW_NEEDS_SCALE, MEASURE_NO_SCALE, TOOL_IDS, historyTooltip } from './workspace';
export type { CalibrationEntry, CalibrationPoints, HistoryStep, LengthsScope, MeasureReading, PendingCalibration, PictureNote, ToolId, ToolStep, WorkspaceSession, WorkspaceState } from './workspace';

export interface AppServices {
  readonly platform: Platform;
  readonly session: SessionStore;
  /** Where the log file is, for the "Something went wrong" dialog; null when the backend keeps none. */
  readonly logLocation: string | null;
  /** True under the test switch. For the test hook and the controls screen only. */
  readonly testMode: boolean;
}

const ServicesContext = createContext<AppServices | null>(null);

export function ServicesProvider(props: { services: AppServices; children: ReactNode }): ReactNode {
  return <ServicesContext.Provider value={props.services}>{props.children}</ServicesContext.Provider>;
}

export function useServices(): AppServices {
  const services = useContext(ServicesContext);
  if (services === null) throw new Error('useServices was called outside ServicesProvider');
  return services;
}

export function usePlatform(): Platform {
  return useServices().platform;
}

/** The session state; the component renders again when it changes. */
export function useSessionState(): SessionState {
  const { session } = useServices();
  return useSyncExternalStore(session.subscribe, session.getState);
}

export function useSession(): SessionStore {
  return useServices().session;
}

/** The document of an open project; the component renders again after every change. */
export function useProjectDoc(project: OpenProject): ProjectDoc {
  return useSyncExternalStore(project.store.subscribe, project.store.getState);
}

/** The save state of an open project (docs/ui-notes.md, Top bar). */
export function useSaveState(project: OpenProject): SaveState {
  return useSyncExternalStore(project.saver.subscribe, project.saver.getState);
}

/**
 * Everything the workspace screens show: the document, the current sheet, the active tool,
 * the save state and the import state (src/app/workspace.ts). The component renders again
 * when any of it changes.
 */
export function useWorkspaceState(workspace: WorkspaceSession): WorkspaceState {
  return useSyncExternalStore(workspace.subscribe, workspace.getState);
}
