/**
 * The browser backend: for automated tests and previews only. Everything is held in memory
 * and is gone when the page is reloaded; there is no promise of permanence.
 *
 * It follows the Electron backend rule for rule, so that a test that passes here says
 * something about the product:
 *  - projects are named by the same opaque handles (`ph_` and 32 hex digits), issued only by
 *    `library.list` and `library.create`; anything else is refused;
 *  - the same run-time checks (src/shared/validate.ts) refuse a malformed argument;
 *  - a project is stored as the exact text the core's `serializeProjectFile` writes, in a
 *    "folder" named by the core's `projectFolderName`, and read back with the core's
 *    `parseProjectFile`; the open is the same strict one (a file that does not read `ok` is
 *    refused and left as it is);
 *  - a project can be saved only after this run created it or loaded it successfully;
 *  - saves of one project never overlap.
 *
 * It must not grow features the Electron backend lacks: every member that is not built yet
 * throws `NotImplementedInThisStage`, the same as there.
 */
import { CoreError, createIdGenerator, parseProjectFile, projectFolderName, serializeProjectFile } from '../core/index';
import type { IdGenerator } from '../core/index';
import { newProjectFile } from '../shared/newProject';
import { PROBLEM_MISSING, problemOfParseFailure, writtenByOf } from '../shared/projectProblems';
import { checkLogLevel, checkLogMessage, checkNewProjectRequest, checkProjectHandle, isPlainObject } from '../shared/validate';
import type { Checked } from '../shared/validate';
import { NotImplementedInThisStage, PlatformError } from './types';
import type { LoadResult, Platform, ProjectHandle, ProjectSummary, SaveResult } from './types';

export interface BrowserPlatformOptions {
  readonly appVersion: string;
  /** The clock; tests pass a fixed one. */
  readonly now?: () => Date;
  /** 32 lower-case hex digits for a new handle; tests pass a fixed sequence. */
  readonly randomHex?: () => string;
  readonly makeId?: IdGenerator;
  /** Where `shell.log` lines go. Default: the console, at the line's own level. */
  readonly logSink?: (level: string, message: string) => void;
}

/** What tests may look at and change behind the backend's back (the "disk" of this backend). */
export interface BrowserStore {
  /** The folder names, in the order they were made. */
  folderNames(): string[];
  /** The stored text of a project's project.json, or null when the folder has none. */
  readText(folderName: string): string | null;
  /** Puts a folder with this project.json text in the store, as if it had been there at start-up. */
  writeText(folderName: string, text: string): void;
  /** How many saves are being written right now, over all projects. */
  savesInFlight(): number;
}

export interface BrowserStartup {
  readonly platform: Platform;
  readonly store: BrowserStore;
}

interface Folder {
  readonly name: string;
  text: string | null;
}

interface Entry {
  readonly handle: ProjectHandle;
  readonly folder: Folder;
  open: boolean;
  /** The tail of this project's save queue. */
  tail: Promise<unknown>;
}

function randomHex32(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function consoleSink(level: string, message: string): void {
  const line = `[page] ${message}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else if (level === 'debug') console.debug(line);
  else console.info(line);
}

function valueOf<T>(checked: Checked<T>): T {
  if (!checked.ok) throw new PlatformError('refused', checked.reason);
  return checked.value;
}

export function createBrowserPlatform(options: BrowserPlatformOptions): BrowserStartup {
  const now = options.now ?? (() => new Date());
  const randomHex = options.randomHex ?? randomHex32;
  const makeId = options.makeId ?? createIdGenerator();
  const logSink = options.logSink ?? consoleSink;

  const folders: Folder[] = [];
  const byHandle = new Map<string, Entry>();
  const byFolder = new Map<Folder, Entry>();
  let inFlight = 0;

  function issue(folder: Folder): Entry {
    const known = byFolder.get(folder);
    if (known) return known;
    let handle: string;
    do {
      handle = `ph_${randomHex()}`;
    } while (byHandle.has(handle));
    const entry: Entry = { handle: valueOf(checkProjectHandle(handle)), folder, open: false, tail: Promise.resolve() };
    byHandle.set(handle, entry);
    byFolder.set(folder, entry);
    return entry;
  }

  function entryOf(handle: unknown): Entry {
    const entry = byHandle.get(valueOf(checkProjectHandle(handle)));
    if (entry === undefined) throw new PlatformError('refused', 'the project handle was not issued in this run of the program');
    return entry;
  }

  function refusalOf(text: string | null): Extract<LoadResult, { ok: false }> | null {
    if (text === null) return { ok: false, status: 'unreadable', problem: PROBLEM_MISSING };
    const result = parseProjectFile(text);
    if (result.ok) return null;
    const problem = problemOfParseFailure(result);
    if (result.code !== 'NEWER_VERSION') return { ok: false, status: 'unreadable', problem };
    const writtenBy = writtenByOf(result);
    return { ok: false, status: 'newer-version', problem, ...(writtenBy !== undefined ? { writtenBy } : {}) };
  }

  function summaryOf(entry: Entry): ProjectSummary {
    const base = { handle: entry.handle, folderName: entry.folder.name };
    const text = entry.folder.text;
    const result = text === null ? null : parseProjectFile(text);
    if (result?.ok) {
      const { file } = result;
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
    const refusal = refusalOf(text) ?? { problem: PROBLEM_MISSING, writtenBy: undefined };
    return { ...base, status: 'cannot-open', problem: refusal.problem, ...(refusal.writtenBy !== undefined ? { writtenBy: refusal.writtenBy } : {}) };
  }

  const notYet = (member: string) => (): never => {
    throw new NotImplementedInThisStage(member);
  };
  const notYetAsync = (member: string) => (): Promise<never> => Promise.reject(new NotImplementedInThisStage(member));

  const platform: Platform = {
    kind: 'browser',
    appVersion: options.appVersion,
    library: {
      list() {
        // A folder without project.json is not a project (the bare slice lists the others).
        const found = folders.filter((f) => f.text !== null).map((f) => summaryOf(issue(f)));
        // Newest save first; projects that cannot be opened have no time and come last, by name.
        found.sort((a, b) => {
          const sa = a.savedAt ?? null;
          const sb = b.savedAt ?? null;
          if (sa !== null && sb !== null && sa !== sb) return sa < sb ? 1 : -1;
          if ((sa === null) !== (sb === null)) return sa === null ? 1 : -1;
          return a.folderName.localeCompare(b.folderName, 'en');
        });
        return Promise.resolve(found);
      },
      create(info) {
        try {
          const request = valueOf(checkNewProjectRequest(info));
          const stamp = now().toISOString();
          const text = serializeProjectFile(newProjectFile(request, options.appVersion, makeId, stamp));
          const folderName = projectFolderName(
            request.name,
            folders.map((f) => f.name),
          );
          const folder: Folder = { name: folderName, text };
          folders.push(folder);
          const entry = issue(folder);
          entry.open = true;
          return Promise.resolve(entry.handle);
        } catch (err) {
          if (err instanceof CoreError) return Promise.reject(new PlatformError('refused', `the project could not be made: ${err.message}`));
          return Promise.reject(err instanceof Error ? err : new Error(String(err)));
        }
      },
      reveal: notYetAsync('library.reveal'),
      location: notYetAsync('library.location'),
    },
    project: {
      load(handle) {
        try {
          const entry = entryOf(handle);
          const text = entry.folder.text;
          const refusal = refusalOf(text);
          // Strict open: refused, and nothing in the folder is changed. As in main, a refusal
          // takes back what an earlier open allowed: a refused file is never saved over.
          if (refusal !== null || text === null) {
            entry.open = false;
            return Promise.resolve(refusal ?? { ok: false, status: 'unreadable', problem: PROBLEM_MISSING });
          }
          const result = parseProjectFile(text);
          if (!result.ok) throw new Error('a project file read ok and then did not');
          entry.open = true;
          const loaded: LoadResult = {
            ok: true,
            file: result.file,
            openedFrom: 'project',
            ...(result.migratedFrom !== undefined ? { migratedFrom: result.migratedFrom } : {}),
          };
          return Promise.resolve(loaded);
        } catch (err) {
          return Promise.reject(err instanceof Error ? err : new Error(String(err)));
        }
      },
      save(handle, file) {
        let entry: Entry;
        let text: string;
        try {
          entry = entryOf(handle);
          if (!isPlainObject(file)) throw new PlatformError('refused', 'the project file is not an object');
          if (!entry.open) throw new PlatformError('refused', 'the project was not created or opened in this run of the program, so it is not saved over');
          try {
            text = serializeProjectFile(file);
          } catch (err) {
            if (err instanceof CoreError) {
              const failed: SaveResult = { ok: false, kind: 'failed', cause: `the program made a project file that is not valid (${err.message})` };
              return Promise.resolve(failed);
            }
            throw err;
          }
        } catch (err) {
          return Promise.reject(err instanceof Error ? err : new Error(String(err)));
        }
        const target = entry;
        // One write at a time per project, in the order the saves were asked for.
        const write = target.tail.then(async (): Promise<SaveResult> => {
          inFlight += 1;
          try {
            // A turn of the event loop, so that a second save really could overlap if the queue were wrong.
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            target.folder.text = text;
            return { ok: true };
          } finally {
            inFlight -= 1;
          }
        });
        target.tail = write.catch(() => undefined);
        return write;
      },
    },
    sources: {
      pick: notYetAsync('sources.pick'),
      fromDrop: notYetAsync('sources.fromDrop'),
      add: notYetAsync('sources.add'),
      discard: notYetAsync('sources.discard'),
      reader: notYet('sources.reader'),
      hash: notYetAsync('sources.hash'),
    },
    tiles: {
      index: notYetAsync('tiles.index'),
      read: notYetAsync('tiles.read'),
      write: notYetAsync('tiles.write'),
      clear: notYetAsync('tiles.clear'),
      retain: notYetAsync('tiles.retain'),
      release: notYetAsync('tiles.release'),
    },
    thumbs: {
      read: notYetAsync('thumbs.read'),
      write: notYetAsync('thumbs.write'),
    },
    shell: {
      onCloseRequested: notYet('shell.onCloseRequested'),
      startupNotice: () => Promise.resolve(null),
      log(level, msg) {
        const checkedLevel = checkLogLevel(level);
        const checkedMessage = checkLogMessage(msg);
        if (checkedLevel.ok && checkedMessage.ok) logSink(checkedLevel.value, checkedMessage.value);
      },
    },
  };

  const store: BrowserStore = {
    folderNames: () => folders.map((f) => f.name),
    readText: (folderName) => folders.find((f) => f.name === folderName)?.text ?? null,
    writeText(folderName, text) {
      const known = folders.find((f) => f.name === folderName);
      if (known) known.text = text;
      else folders.push({ name: folderName, text });
    },
    savesInFlight: () => inFlight,
  };

  return { platform, store };
}
