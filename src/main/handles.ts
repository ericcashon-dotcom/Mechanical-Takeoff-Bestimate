/**
 * Main's table of project handles (docs/ARCHITECTURE.md section 12, rules 1 and 2).
 *
 * The page never holds a path. It holds a handle: `ph_` and 128 random bits, issued here
 * for a folder main found (library.list) or made (library.create). A handle is valid for
 * this run of the program only. Anything that is not in the table (forged, stale, from
 * another run, or not even a string) resolves to null, and the caller refuses the call.
 */
import { randomBytes } from 'node:crypto';
import type { ProjectHandle } from '../shared/ipc';
import { PROJECT_HANDLE_FORM } from '../shared/validate';

export interface ProjectEntry {
  readonly handle: ProjectHandle;
  /** The folder's name inside the library root. */
  readonly folderName: string;
  /** The folder's absolute path. Never leaves the main process. */
  readonly folderPath: string;
  /**
   * True once this run created the project or loaded it successfully, and false again as
   * soon as a later load of it is refused. Only while it is true may the project be saved:
   * a project whose file was refused can never be written over (section 7, Opening).
   */
  open: boolean;
  /**
   * When this run last opened (or created) the project, as `YYYYMMDDTHHmmssZ`: it names the
   * rescue copy of this session's work (section 6), so every opening has its own copy and
   * a later one never writes over an earlier one.
   */
  openedAt: string | null;
  /**
   * The id of the project in the folder (`doc.id`), once this run created or opened it.
   * Tile calls name their project by this id; main serves them only for a project that is
   * open (section 12 rule 8: the page cannot reach the cache of a project it has not opened).
   */
  projectId: string | null;
}

export interface HandleTable {
  /** The handle for a folder; the same folder gets the same handle for the whole run. */
  issue(folderName: string, folderPath: string): ProjectEntry;
  /** The entry of a handle main issued in this run, or null. Never throws. */
  resolve(handle: unknown): ProjectEntry | null;
  readonly size: number;
  /** True when a project with this id was created or opened in this run, and is still open. */
  isOpenProject(projectId: string): boolean;
}

export function createHandleTable(randomHex: () => string = () => randomBytes(16).toString('hex')): HandleTable {
  const byHandle = new Map<string, ProjectEntry>();
  const byFolder = new Map<string, ProjectEntry>();
  return {
    issue(folderName, folderPath) {
      const known = byFolder.get(folderPath);
      if (known) return known;
      let handle: string;
      do {
        handle = `ph_${randomHex()}`;
      } while (byHandle.has(handle));
      if (!PROJECT_HANDLE_FORM.test(handle)) throw new Error('handle generator produced a malformed handle');
      const entry: ProjectEntry = { handle: handle as ProjectHandle, folderName, folderPath, open: false, openedAt: null, projectId: null };
      byHandle.set(handle, entry);
      byFolder.set(folderPath, entry);
      return entry;
    },
    resolve(handle) {
      if (typeof handle !== 'string' || !PROJECT_HANDLE_FORM.test(handle)) return null;
      return byHandle.get(handle) ?? null;
    },
    get size() {
      return byHandle.size;
    },
    isOpenProject(projectId) {
      for (const entry of byHandle.values()) if (entry.open && entry.projectId === projectId) return true;
      return false;
    },
  };
}
