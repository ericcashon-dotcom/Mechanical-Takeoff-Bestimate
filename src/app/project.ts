/**
 * One open project in the page: the document store, the saved view and the save controller
 * that writes both through the platform. Made when a project opens and disposed of when it
 * is left; nothing here outlives the workspace screen.
 *
 * The canvas, the tools and the import all change the project the same way: they dispatch
 * a command to `store` (docs/ARCHITECTURE.md section 6). Saving follows by itself.
 */
import { CURRENT_SCHEMA_VERSION, PROJECT_FILE_FORMAT, createDocStore, createIdGenerator, validateProjectDoc } from '../core/index';
import type { DocStore, IdGenerator, ProjectDoc, ProjectFile, ProjectFileView } from '../core/index';
import type { Platform, ProjectHandle } from '../platform/types';
import { createSaveController } from './autosave';
import type { SaveController, SaveOutcome } from './autosave';

export interface OpenProject {
  readonly handle: ProjectHandle;
  /** The document. Every change is a command dispatched here; every result is validated. */
  readonly store: DocStore;
  readonly saver: SaveController;
  /** Makes the ids of everything new in this project. */
  readonly makeId: IdGenerator;
  /** The view as it will be saved: which sheet is open, and zoom and position per sheet. */
  getView(): ProjectFileView;
  /** Replaces the saved view. It is written by the next save and when the project is left. */
  setView(view: ProjectFileView): void;
  /** Stops the save controller. Call after the last flush. */
  dispose(): void;
}

export interface OpenProjectOptions {
  readonly platform: Platform;
  readonly handle: ProjectHandle;
  /** The file as `project.load` returned it. */
  readonly file: ProjectFile;
  readonly now?: () => Date;
  readonly makeId?: IdGenerator;
  readonly debounceMs?: number;
  readonly maxWaitMs?: number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
}

/** The project file for one save: the document and view as they are, stamped with this program and this moment. */
export function projectFileFor(doc: ProjectDoc, view: ProjectFileView, appVersion: string, savedAt: Date): ProjectFile {
  return { format: PROJECT_FILE_FORMAT, schemaVersion: CURRENT_SCHEMA_VERSION, appVersion, savedAt: savedAt.toISOString(), doc, view };
}

export function createOpenProject(options: OpenProjectOptions): OpenProject {
  const { platform, handle } = options;
  const now = options.now ?? (() => new Date());
  const store = createDocStore(options.file.doc, { validate: validateProjectDoc });
  let view: ProjectFileView = options.file.view;

  const saver = createSaveController({
    store,
    getView: () => view,
    save: async (doc, savedView): Promise<SaveOutcome> => {
      const result = await platform.project.save(handle, projectFileFor(doc, savedView, platform.appVersion, now()));
      if (result.ok) return { ok: true };
      return { ok: false, cause: result.cause, retry: result.kind === 'retrying', ...(result.rescueName !== undefined ? { rescueName: result.rescueName } : {}) };
    },
    log: (level, message) => {
      platform.shell.log(level, message);
    },
    ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
    ...(options.maxWaitMs !== undefined ? { maxWaitMs: options.maxWaitMs } : {}),
    ...(options.setTimer !== undefined ? { setTimer: options.setTimer } : {}),
    ...(options.clearTimer !== undefined ? { clearTimer: options.clearTimer } : {}),
    now: () => now().getTime(),
  });

  return {
    handle,
    store,
    saver,
    makeId: options.makeId ?? createIdGenerator(),
    getView: () => view,
    setView(next) {
      if (next === view) return;
      view = next;
      saver.noteViewChanged();
    },
    dispose() {
      saver.dispose();
    },
  };
}
