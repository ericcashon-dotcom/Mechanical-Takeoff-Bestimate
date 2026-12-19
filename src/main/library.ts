/**
 * The project library on disk (docs/ARCHITECTURE.md section 7), as the bare slice has it:
 *
 *  - list    the direct sub-folders of the library root that contain `project.json`,
 *            newest `savedAt` first;
 *  - create  a folder named by the core's `projectFolderName`, with `project.json` written by
 *            the atomic save as its first file;
 *  - load    the STRICT open: a file that does not read `ok` is refused with a plain reason,
 *            there is no fallback to `.bak`, and nothing in the folder is written;
 *  - save    the atomic save, never two at once for one project, and only for a project this
 *            run created or loaded successfully.
 *
 * No function here takes a path from the page: projects are named by handles from main's own
 * table. Every write first passes the path guard. This module does not import Electron, so
 * it is unit-tested against real temporary folders.
 */
import nodeFs from 'node:fs/promises';
import nodePath from 'node:path';
import { CoreError, createIdGenerator, parseProjectFile, projectFolderName, serializeProjectFile } from '../core/index';
import type { IdGenerator, ProjectDoc, ProjectFile } from '../core/index';
import { PROJECT_FILE_NAME, RESERVED_ARCHIVE_NAME, SOURCES_DIR_NAME, THUMBS_DIR_NAME } from '../shared/identity';
import type { LoadResult, NewProjectRequest, ProjectHandle, ProjectSummary, SaveResult } from '../shared/ipc';
import { newProjectFile } from '../shared/newProject';
import { REFUSAL_SAVE_NOT_OPEN, REFUSAL_UNKNOWN_HANDLE } from '../shared/refusals';
import { PROBLEM_MISSING, PROBLEM_TOO_LARGE, problemOfParseFailure, writtenByOf } from '../shared/projectProblems';
import { atomicWriteFile, isRetryable, removeStaleTempFiles } from './atomicSave';
import type { AtomicSaveOptions } from './atomicSave';
import { errnoCode, Refused } from './errors';
import type { HandleTable, ProjectEntry } from './handles';
import type { Logger } from './log';
import { describeError } from './log';
import type { RealPathGuard } from './pathGuard';
import { segmentProblem } from './pathGuard';
import type { KeyedQueue } from './saveQueue';
import type { RescueWriter } from './rescue';
import { utcStamp } from './rescue';
import { removeStaleDotTempFiles } from './tempFiles';

/**
 * A `project.json` above this size is not read (section 7, Opening): 64 MB, a named
 * constant, provisional until a large real project has been measured.
 */
export const MAX_PROJECT_FILE_BYTES = 64 * 1024 * 1024;

/** How many times `create` looks for a free folder name before it gives up. */
const CREATE_NAME_ATTEMPTS = 50;

export interface LibraryDeps {
  /** The library root. Created when it is missing. */
  readonly libraryDir: string;
  readonly appVersion: string;
  readonly log: Logger;
  readonly guard: RealPathGuard;
  readonly handles: HandleTable;
  readonly queue: KeyedQueue;
  readonly now?: () => Date;
  readonly makeId?: IdGenerator;
  /** Passed to the atomic save; tests use it to inject sharing violations and to skip real waits. */
  readonly saveOptions?: AtomicSaveOptions;
  /** Test hook: overrides `MAX_PROJECT_FILE_BYTES`. */
  readonly maxProjectFileBytes?: number;
  /** Writes the rescue copy after a failed save (section 6). Without it no copy is written (unit tests of other things). */
  readonly rescue?: RescueWriter;
  /**
   * Called once a project has opened from its own project.json (not awaited; it must not
   * throw): main clears the files no project file names out of sources\ and thumbs\ there.
   */
  readonly afterOpen?: (entry: ProjectEntry) => void;
}

/**
 * Two sheet ids, or two source ids, that differ only in capital letters, in words; or null.
 * Sheet ids name thumbnails and tile-cache folders, source ids name the stored copies, so
 * on Windows each pair would share one file.
 */
export function caseClash(doc: ProjectDoc): string | null {
  for (const [what, ids] of [
    ['sheets', Object.keys(doc.sheets)],
    ['imported files', Object.keys(doc.sources)],
  ] as const) {
    const seen = new Map<string, string>();
    for (const id of ids) {
      const folded = id.toLowerCase();
      const other = seen.get(folded);
      if (other !== undefined) return `two ${what} in it have ids that differ only in capital letters (${other} and ${id}), and Windows would keep them in one file`;
      seen.set(folded, id);
    }
  }
  return null;
}

export interface Library {
  list(): Promise<ProjectSummary[]>;
  create(info: NewProjectRequest): Promise<ProjectHandle>;
  load(handle: ProjectHandle): Promise<LoadResult>;
  save(handle: ProjectHandle, file: ProjectFile): Promise<SaveResult>;
}

type ReadOutcome =
  | { readonly kind: 'parsed'; readonly result: ReturnType<typeof parseProjectFile> }
  | { readonly kind: 'missing' }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'in-use'; readonly code: string }
  | { readonly kind: 'error'; readonly code: string };

/** The cause of a failed save, short and in plain words (ui-notes: "Not saved — disk full"). */
export function saveFailureCause(err: unknown): string {
  const code = errnoCode(err);
  switch (code) {
    case 'ENOSPC':
      return 'disk full';
    case 'EROFS':
      return 'the disk is read-only';
    case 'ENAMETOOLONG':
      return 'the folder path is too long';
    case 'ENOENT':
      return 'the project folder is missing';
    case 'EPERM':
    case 'EBUSY':
    case 'EACCES':
      return `file in use by another program, or Windows did not allow the change (${code}), retrying`;
    case 'EISDIR':
      return 'something else is in the way of the project file (EISDIR)';
    default:
      return code !== null ? `the file could not be written (${code})` : 'the file could not be written';
  }
}

/** The cause of a save that is refused because the file would be too large to open again. */
export function tooLargeCause(bytes: number, maxBytes: number): string {
  const mb = (n: number): string => (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
  return `the project file would be ${mb(bytes)} MB, more than the ${mb(maxBytes)} MB Pipe Takeoff can open again`;
}

export function createLibrary(deps: LibraryDeps): Library {
  const { libraryDir, log, guard, handles, queue } = deps;
  const now = deps.now ?? (() => new Date());
  const makeId = deps.makeId ?? createIdGenerator();
  const maxBytes = deps.maxProjectFileBytes ?? MAX_PROJECT_FILE_BYTES;

  /** The bare slice creates the default projects folder when it is missing (section 7, Library root). */
  async function ensureRoot(): Promise<void> {
    await nodeFs.mkdir(libraryDir, { recursive: true });
  }

  async function readProject(folderPath: string): Promise<ReadOutcome> {
    const file = nodePath.join(folderPath, PROJECT_FILE_NAME);
    try {
      const stat = await nodeFs.stat(file);
      if (!stat.isFile()) return { kind: 'missing' };
      // The size is checked before the file is read (section 7, Opening).
      if (stat.size > maxBytes) return { kind: 'too-large' };
      const text = await nodeFs.readFile(file, 'utf8');
      return { kind: 'parsed', result: parseProjectFile(text) };
    } catch (err) {
      const code = errnoCode(err) ?? 'error';
      if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' };
      if (isRetryable(err)) return { kind: 'in-use', code };
      return { kind: 'error', code };
    }
  }

  function summaryOf(entry: ProjectEntry, outcome: ReadOutcome): ProjectSummary {
    const base = { handle: entry.handle, folderName: entry.folderName };
    if (outcome.kind === 'parsed' && outcome.result.ok) {
      const { file } = outcome.result;
      const firstSheetId = file.doc.sheetOrder[0];
      return {
        ...base,
        status: 'opens',
        name: file.doc.info.name,
        jobNumber: file.doc.info.jobNumber,
        sheetCount: file.doc.sheetOrder.length,
        ...(firstSheetId !== undefined ? { firstSheetId } : {}),
        savedAt: file.savedAt,
      };
    }
    const refusal = refusalOf(outcome);
    return { ...base, status: 'cannot-open', problem: refusal.problem, ...(refusal.writtenBy !== undefined ? { writtenBy: refusal.writtenBy } : {}) };
  }

  function refusalOf(outcome: ReadOutcome): Extract<LoadResult, { ok: false }> {
    switch (outcome.kind) {
      case 'missing':
        return { ok: false, status: 'unreadable', problem: PROBLEM_MISSING };
      case 'too-large':
        return { ok: false, status: 'unreadable', problem: PROBLEM_TOO_LARGE };
      case 'in-use':
        return { ok: false, status: 'in-use', problem: `Windows reported ${outcome.code}` };
      case 'error':
        return { ok: false, status: 'unreadable', problem: `the project file could not be read (${outcome.code})` };
      case 'parsed': {
        const { result } = outcome;
        if (result.ok) throw new Error('refusalOf called for a project that reads ok');
        const problem = problemOfParseFailure(result);
        if (result.code !== 'NEWER_VERSION') return { ok: false, status: 'unreadable', problem };
        const writtenBy = writtenByOf(result);
        return { ok: false, status: 'newer-version', problem, ...(writtenBy !== undefined ? { writtenBy } : {}) };
      }
    }
  }

  function entryOf(handle: ProjectHandle): ProjectEntry {
    const entry = handles.resolve(handle);
    if (entry === null) throw new Refused(REFUSAL_UNKNOWN_HANDLE);
    return entry;
  }

  return {
    async list() {
      await ensureRoot();
      const entries = await nodeFs.readdir(libraryDir, { withFileTypes: true });
      const found: { summary: ProjectSummary; savedAt: string | null }[] = [];
      for (const dirent of entries) {
        // Real folders only: a link or junction in the library root is not listed, so every
        // listed project can also be saved (the path guard would refuse a write through a link).
        if (!dirent.isDirectory()) continue;
        if (dirent.name.startsWith('.') || dirent.name.toLowerCase() === RESERVED_ARCHIVE_NAME.toLowerCase()) continue;
        const folderPath = nodePath.join(libraryDir, dirent.name);
        const outcome = await readProject(folderPath);
        // The bare slice lists the folders that contain project.json; any other folder is left alone.
        if (outcome.kind === 'missing') continue;
        const entry = handles.issue(dirent.name, folderPath);
        const summary = summaryOf(entry, outcome);
        found.push({ summary, savedAt: summary.savedAt ?? null });
      }
      // Newest save first; projects that cannot be opened have no time and come last, by name.
      found.sort((a, b) => {
        if (a.savedAt !== null && b.savedAt !== null && a.savedAt !== b.savedAt) return a.savedAt < b.savedAt ? 1 : -1;
        if ((a.savedAt === null) !== (b.savedAt === null)) return a.savedAt === null ? 1 : -1;
        return a.summary.folderName.localeCompare(b.summary.folderName, 'en');
      });
      return found.map((f) => f.summary);
    },

    async create(info) {
      await ensureRoot();
      const stamp = now().toISOString();
      let file: ProjectFile;
      try {
        file = newProjectFile(info, deps.appVersion, makeId, stamp);
      } catch (err) {
        if (err instanceof CoreError) throw new Refused(`the project could not be made: ${err.message}`);
        throw err;
      }
      const text = serializeProjectFile(file);

      // Every name already in the root counts as taken, files and empty folders included.
      const taken = await nodeFs.readdir(libraryDir);
      for (let attempt = 0; attempt < CREATE_NAME_ATTEMPTS; attempt++) {
        const folderName = projectFolderName(file.doc.info.name, taken);
        // The core promises a name the path guard accepts; never make a folder on a broken promise.
        const problem = segmentProblem(folderName);
        if (problem !== null) throw new Error(`projectFolderName returned a name the path guard refuses (${problem})`);
        const folderPath = nodePath.join(libraryDir, folderName);
        try {
          // Non-recursive: fails when the name exists, so two creates can never share a folder.
          await nodeFs.mkdir(folderPath);
        } catch (err) {
          if (errnoCode(err) === 'EEXIST') {
            taken.push(folderName);
            continue;
          }
          throw err;
        }
        const checked = await guard.checkFolder(libraryDir, folderPath);
        if (!checked.ok) throw new Error(`the new project folder did not pass the path guard (${checked.reason})`);
        await queue.run(folderPath, () => atomicWriteFile(nodePath.join(folderPath, PROJECT_FILE_NAME), text, deps.saveOptions));
        const entry = handles.issue(folderName, folderPath);
        entry.open = true;
        entry.openedAt = utcStamp(new Date(stamp));
        entry.projectId = file.doc.id;
        log.info(`project created in folder "${folderName}"`);
        return entry.handle;
      }
      throw new Error('no free folder name was found for the new project');
    },

    async load(handle) {
      const entry = entryOf(handle);
      const checked = await guard.checkFolder(libraryDir, entry.folderPath);
      if (!checked.ok) {
        entry.open = false;
        log.warn(`open refused for "${entry.folderName}": path guard (${checked.reason})`);
        return { ok: false, status: 'unreadable', problem: 'its folder is no longer inside your projects folder' };
      }
      const outcome = await readProject(entry.folderPath);
      if (!(outcome.kind === 'parsed' && outcome.result.ok)) {
        // Strict open: refused, and nothing in the folder is written. A refusal also takes
        // back what an earlier open in this run allowed: the file on disk is now one the
        // program refused, and it must never be written over.
        entry.open = false;
        const refusal = refusalOf(outcome);
        log.warn(`open refused for "${entry.folderName}": ${refusal.status}: ${refusal.problem}`);
        return refusal;
      }
      // Ids name files and folders (sources\, thumbs\, the tile cache), and Windows does not
      // tell capital letters from small ones in a file name: two ids that differ only in
      // case would share a file. Such a project is refused, and nothing is written.
      const clash = caseClash(outcome.result.file.doc);
      if (clash !== null) {
        entry.open = false;
        log.warn(`open refused for "${entry.folderName}": unreadable: ${clash}`);
        return { ok: false, status: 'unreadable', problem: clash };
      }
      // Only now that the project will open: clear temp files a crash left behind (older than 60 s).
      const removed = await removeStaleTempFiles(nodePath.join(entry.folderPath, PROJECT_FILE_NAME));
      // The same for the temp copies in sources\ and thumbs\ (8.9 step 1), each folder behind the path guard.
      for (const name of [SOURCES_DIR_NAME, THUMBS_DIR_NAME]) {
        const folder = nodePath.join(entry.folderPath, name);
        if (!(await guard.checkFolder(libraryDir, folder)).ok) continue;
        for (const temp of await removeStaleDotTempFiles(folder)) removed.push(`${name}/${temp}`);
      }
      if (removed.length > 0) log.info(`removed ${String(removed.length)} stale temp file(s) in "${entry.folderName}"`);
      entry.open = true;
      entry.openedAt = utcStamp(now());
      entry.projectId = outcome.result.file.doc.id;
      deps.afterOpen?.(entry);
      const { file, migratedFrom } = outcome.result;
      return { ok: true, file, openedFrom: 'project', ...(migratedFrom !== undefined ? { migratedFrom } : {}) };
    },

    async save(handle, file) {
      const entry = entryOf(handle);
      if (!entry.open) throw new Refused(REFUSAL_SAVE_NOT_OPEN);
      const openedAt = entry.openedAt ?? utcStamp(now());
      entry.openedAt = openedAt;
      /** After every failed save: this session's work goes to the rescue folder (section 6). */
      const rescued = async (failure: Extract<SaveResult, { ok: false }>, text: string | null): Promise<SaveResult> => {
        const rescueName = deps.rescue !== undefined ? await deps.rescue.write(entry.folderName, openedAt, text, file) : null;
        return rescueName !== null ? { ...failure, rescueName } : failure;
      };
      let text: string;
      try {
        text = serializeProjectFile(file);
      } catch (err) {
        // INVALID_PROJECT_FILE is a program bug, never the user's doing; nothing is written
        // in the project. The document goes to the rescue folder as plain JSON, unvalidated.
        log.error(`save refused for "${entry.folderName}": ${describeError(err)}`);
        if (err instanceof CoreError) return rescued({ ok: false, kind: 'failed', cause: `the program made a project file that is not valid (${err.message})` }, null);
        throw err;
      }
      // A file the open would refuse as too large (section 7, Opening) is never written: the
      // save would succeed and the project would then not open. The work goes to the rescue folder.
      const bytes = Buffer.byteLength(text, 'utf8');
      if (bytes > maxBytes) {
        log.error(`save refused for "${entry.folderName}": the file would be ${String(bytes)} bytes, above the limit of ${String(maxBytes)}`);
        return rescued({ ok: false, kind: 'failed', cause: tooLargeCause(bytes, maxBytes) }, text);
      }
      const result = await queue.run(entry.folderPath, async (): Promise<SaveResult> => {
        const checked = await guard.checkFolder(libraryDir, entry.folderPath);
        if (!checked.ok) {
          log.error(`save refused for "${entry.folderName}": path guard (${checked.reason})`);
          return { ok: false, kind: 'failed', cause: 'the project folder is no longer inside your projects folder' };
        }
        try {
          await atomicWriteFile(nodePath.join(entry.folderPath, PROJECT_FILE_NAME), text, deps.saveOptions);
          return { ok: true };
        } catch (err) {
          log.error(`save failed for "${entry.folderName}": ${describeError(err)}`);
          // A sharing violation that outlasted the atomic save's own retries is tried again
          // by the page every few seconds ('retrying'); anything else waits for the next
          // change, Ctrl+S or Try again (section 6).
          return { ok: false, kind: isRetryable(err) ? 'retrying' : 'failed', cause: saveFailureCause(err) };
        }
      });
      return result.ok ? result : rescued(result, text);
    },
  };
}
