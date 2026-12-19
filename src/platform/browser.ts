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
 *  - saves of one project never overlap;
 *  - a file to add is named by a `PickedFile` token (`pf_` and 32 hex digits) that only
 *    `sources.pick` issues. An `<input type="file">` plays the part of main's Add files
 *    dialog. `sources.add` reads the type from the file's first bytes, refuses what main
 *    refuses, hashes the bytes (SHA-256) and stores them as `<sourceId>.<ext>`; it never
 *    replaces a file. `sources.discard` deletes only a copy of this run that no save has named;
 *  - tiles, the tile manifest and thumbnails are kept under the same checked keys, the
 *    manifest is checked the same way, and a second `thumbs.write` for a sheet is refused.
 *
 * It must not grow features the Electron backend lacks: every member that is not built yet
 * throws `NotImplementedInThisStage`, the same as there.
 */
import { CoreError, createIdGenerator, isValidId, parseProjectFile, projectFolderName, serializeProjectFile } from '../core/index';
import type { IdGenerator } from '../core/index';
import { newProjectFile } from '../shared/newProject';
import { PROBLEM_MISSING, problemOfParseFailure, writtenByOf } from '../shared/projectProblems';
import {
  DETAIL_BAD_SOURCE_ID,
  DETAIL_CHANGED_WHILE_COPYING,
  DETAIL_SOURCE_EXISTS,
  REFUSAL_DIALOG_OPEN,
  REFUSAL_NOT_DISCARDABLE,
  REFUSAL_NOT_OPEN,
  REFUSAL_SAVE_NOT_OPEN,
  REFUSAL_THUMB_EXISTS,
  REFUSAL_THUMB_NOT_DISCARDABLE,
  REFUSAL_TOKEN_MISMATCH,
  REFUSAL_UNKNOWN_HANDLE,
  REFUSAL_UNKNOWN_TOKEN,
} from '../shared/refusals';
import { ADDABLE_SOURCE_KINDS, ONLY_PDF_MESSAGE, SNIFF_BYTES, sameBytes, sniffSourceType } from '../shared/sourceType';
import {
  MAX_MANIFEST_BYTES,
  MAX_PICKED_NAME_CHARS,
  MAX_THUMB_BYTES,
  MAX_TILE_BYTES,
  TILE_MANIFEST_NAME,
  checkBytes,
  checkId,
  checkLogLevel,
  checkLogMessage,
  checkNewProjectRequest,
  checkPickKind,
  checkPickedFile,
  checkProjectHandle,
  checkSourceFileName,
  checkTileKey,
  checkTileManifestText,
  checkTileSetKey,
  isPlainObject,
} from '../shared/validate';
import type { Checked } from '../shared/validate';
import { checkRange, THUMB_MEDIA_TYPE, tileMediaType } from './rules';
import { NotImplementedInThisStage, PlatformError, SourceMissingError } from './types';
import type { AddSourceResult, CloseReason, CloseRequestInfo, LoadResult, PickedFile, Platform, ProjectHandle, ProjectSummary, SaveResult, SourceReader, TileIndex, TileSetKey } from './types';

export interface BrowserPlatformOptions {
  readonly appVersion: string;
  /** The clock; tests pass a fixed one. */
  readonly now?: () => Date;
  /** 32 lower-case hex digits for a new handle; tests pass a fixed sequence. */
  readonly randomHex?: () => string;
  readonly makeId?: IdGenerator;
  /** Where `shell.log` lines go. Default: the console, at the line's own level. */
  readonly logSink?: (level: string, message: string) => void;
  /**
   * What plays the part of main's Add files dialog: resolves with the files the user chose,
   * or an empty list when they cancelled. Default: an `<input type="file">` put in the page
   * and clicked (it offers PDF files, as main's dialog does). Tests pass their own.
   */
  readonly pickFiles?: () => Promise<File[]>;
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
  /** The names in a project's sources "folder", sorted. */
  sourceNames(folderName: string): string[];
  /** The stored bytes of a source, or null. */
  readSource(folderName: string, file: string): Uint8Array | null;
  /** Puts a file in a project's sources "folder", as if it had been there at start-up. */
  writeSource(folderName: string, file: string, bytes: Uint8Array): void;
  /** The sheet ids that have a stored thumbnail, sorted. */
  thumbIds(folderName: string): string[];
  /** The file names of a tile set, sorted; empty when there is no such set. */
  tileNames(set: TileSetKey): string[];
  /** Puts bytes in a tile set behind the backend's back (a damaged manifest, say). */
  writeTileFile(set: TileSetKey, name: string, bytes: Uint8Array): void;
  /**
   * Makes every save from now on fail with this cause, as a full disk would (nothing is
   * written); null lets saves through again. For the tests of the "Not saved" state.
   */
  failSaves(cause: string | null): void;
  /** What the window's close button does: runs the callback of `shell.onCloseRequested`. 'close' when there is none. */
  requestClose(reason?: CloseReason): Promise<'close' | 'stay'>;
  /** How many times the callback said it was asking the user (main would then wait without a limit). */
  closeQuestionsAsked(): number;
}

export interface BrowserStartup {
  readonly platform: Platform;
  readonly store: BrowserStore;
}

interface Folder {
  readonly name: string;
  text: string | null;
  /** The sources "folder": `<sourceId>.<ext>` → bytes. */
  readonly sources: Map<string, Uint8Array>;
  /** The thumbs "folder": sheet id → PNG bytes. */
  readonly thumbs: Map<string, Uint8Array>;
  /** The thumbnails `thumbs.write` made in this run whose sheet no save has named. */
  readonly thumbsAdded: Set<string>;
  /** The copies `sources.add` made in this run that no save has named. */
  readonly added: Set<string>;
  /** The tail of this folder's queue of copies and discards. */
  copies: Promise<unknown>;
}

const newFolder = (name: string, text: string | null): Folder => ({ name, text, sources: new Map(), thumbs: new Map(), thumbsAdded: new Set(), added: new Set(), copies: Promise.resolve() });

interface PickedEntry {
  readonly file: File;
  readonly name: string;
  readonly byteLength: number;
}

/**
 * The browser's stand-in for main's Add files dialog: a file input, put in the page, clicked
 * and taken out again. It must be called from a click (the browser opens a file chooser only
 * for one).
 */
function pickWithFileInput(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    // The bare slice adds PDF files only; main's dialog offers the same.
    input.accept = '.pdf,application/pdf';
    input.hidden = true;
    input.setAttribute('data-testid', 'browser-file-input');
    const done = (files: File[]): void => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done(Array.from(input.files ?? [])), { once: true });
    input.addEventListener('cancel', () => done([]), { once: true });
    document.body.append(input);
    input.click();
  });
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

const setName = (set: TileSetKey): string => `${set.projectId}/${set.sheetId}/${set.recipeId}`;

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

  const pickFiles = options.pickFiles ?? pickWithFileInput;

  const folders: Folder[] = [];
  const byHandle = new Map<string, Entry>();
  const byFolder = new Map<Folder, Entry>();
  let inFlight = 0;
  /** Set by `store.failSaves`: the cause every save fails with, or null. */
  let saveFailure: string | null = null;
  /** The files `sources.pick` has handed out, by token. */
  const picked = new Map<string, PickedEntry>();
  let dialogOpen = false;
  /** The tile cache: set → file name → bytes. */
  const tileSets = new Map<string, Map<string, Uint8Array>>();
  let onClose: ((request: CloseRequestInfo) => Promise<'close' | 'stay'>) | null = null;
  let closeQuestions = 0;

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
    if (entry === undefined) throw new PlatformError('refused', REFUSAL_UNKNOWN_HANDLE);
    return entry;
  }

  /** The entry of a project that may be written to: created or opened in this run. */
  function openEntryOf(handle: unknown): Entry {
    const entry = entryOf(handle);
    if (!entry.open) throw new PlatformError('refused', REFUSAL_NOT_OPEN);
    return entry;
  }

  /** Runs a rule-checking body; whatever it throws becomes a rejected promise, as a call to main does. */
  function call<T>(body: () => T | Promise<T>): Promise<T> {
    try {
      return Promise.resolve(body());
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** One at a time per project, as main queues them. */
  function queued<T>(folder: Folder, task: () => Promise<T>): Promise<T> {
    const result = folder.copies.then(task, task);
    folder.copies = result.catch(() => undefined);
    return result;
  }

  const hasFileOf = (folder: Folder, sourceId: string): boolean => {
    const prefix = `${sourceId}.`.toLowerCase();
    return [...folder.sources.keys()].some((name) => name.toLowerCase().startsWith(prefix));
  };

  const couldNotCopy = (detail: string): AddSourceResult => ({ ok: false, reason: 'could-not-copy', detail });

  async function copyIn(folder: Folder, file: PickedEntry, sourceId: string): Promise<AddSourceResult> {
    let bytes: Uint8Array<ArrayBuffer>;
    let sniffed: ReturnType<typeof sniffSourceType>;
    try {
      // The type comes from the first bytes, never from the name.
      const head = new Uint8Array(await file.file.slice(0, SNIFF_BYTES).arrayBuffer());
      sniffed = sniffSourceType(head);
      // Refused before anything is copied.
      if (sniffed === null || !ADDABLE_SOURCE_KINDS.includes(sniffed.kind)) return { ok: false, reason: 'unsupported', detail: ONLY_PDF_MESSAGE };
      if (hasFileOf(folder, sourceId)) return couldNotCopy(DETAIL_SOURCE_EXISTS);
      bytes = new Uint8Array(await file.file.arrayBuffer());
      // What was checked is what is kept.
      if (bytes.length < head.length || !sameBytes(bytes.subarray(0, head.length), head)) return couldNotCopy(DETAIL_CHANGED_WHILE_COPYING);
    } catch {
      return couldNotCopy('the file could not be read');
    }
    const sha256 = await sha256Hex(bytes);
    if (hasFileOf(folder, sourceId)) return couldNotCopy(DETAIL_SOURCE_EXISTS);
    const name = `${sourceId}.${sniffed.ext}`;
    folder.sources.set(name, bytes);
    folder.added.add(name);
    return { ok: true, file: name, kind: sniffed.kind, byteLength: bytes.length, sha256 };
  }

  function createReader(handle: unknown, file: unknown): SourceReader {
    const entry = entryOf(handle);
    const name = valueOf(checkSourceFileName(file));
    const stored = (): Uint8Array => {
      const bytes = entry.folder.sources.get(name);
      if (bytes === undefined) throw new SourceMissingError(name);
      return bytes;
    };
    return {
      url: null,
      size: () => call(() => stored().length),
      read: (start, end) =>
        call(() => {
          const range = checkRange(start, end);
          // A copy: what the caller does with it never reaches the store.
          return stored().slice(range.start, range.end).buffer;
        }),
    };
  }

  function tilesIndex(key: unknown): TileIndex {
    const set = valueOf(checkTileSetKey(key));
    const files = tileSets.get(setName(set));
    const bytes = files?.get(TILE_MANIFEST_NAME);
    if (bytes === undefined) return null;
    let text: string | null = null;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      // Not text: not a manifest.
    }
    const checked: Checked<NonNullable<TileIndex>> = text === null ? { ok: false, reason: 'the manifest is not text' } : checkTileManifestText(text);
    if (checked.ok) return checked.value;
    // 8.8: a manifest that does not parse or validate makes the whole set invalid: it is deleted.
    logSink('warn', `tile cache: the manifest of ${setName(set)} is not valid (${checked.reason}); the set is deleted and will be rebuilt`);
    tileSets.delete(setName(set));
    return null;
  }

  function tilesWrite(key: unknown, data: unknown): void {
    const { set, name } = valueOf(checkTileKey(key));
    const bytes = new Uint8Array(valueOf(checkBytes(data, MAX_TILE_BYTES, 'the tile'))).slice();
    if (name === TILE_MANIFEST_NAME) {
      if (bytes.length > MAX_MANIFEST_BYTES) throw new PlatformError('refused', 'the manifest is too large');
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        throw new PlatformError('refused', 'the manifest is not text');
      }
      valueOf(checkTileManifestText(text));
    }
    let files = tileSets.get(setName(set));
    if (files === undefined) tileSets.set(setName(set), (files = new Map<string, Uint8Array>()));
    files.set(name, bytes);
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
          const folder = newFolder(folderName, text);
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
          // As in main: once a save is RECEIVED, the copies it names can no longer be discarded,
          // whether or not the save then succeeds.
          const sources = isPlainObject(file.doc) && isPlainObject(file.doc.sources) ? Object.values(file.doc.sources as Record<string, unknown>) : [];
          for (const source of sources) if (isPlainObject(source) && typeof source.file === 'string') entry.folder.added.delete(source.file);
          if (isPlainObject(file.doc) && isPlainObject(file.doc.sheets)) for (const sheetId of Object.keys(file.doc.sheets)) entry.folder.thumbsAdded.delete(sheetId);
          if (!entry.open) throw new PlatformError('refused', REFUSAL_SAVE_NOT_OPEN);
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
            if (saveFailure !== null) return { ok: false, kind: 'failed', cause: saveFailure };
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
      pick: (kind) =>
        call(async (): Promise<PickedFile[]> => {
          // Adding a whole folder comes after Phase 1 (8.9).
          if (valueOf(checkPickKind(kind)) === 'folder') throw new NotImplementedInThisStage("sources.pick('folder')");
          if (dialogOpen) throw new PlatformError('refused', REFUSAL_DIALOG_OPEN);
          dialogOpen = true;
          const files = await Promise.resolve()
            .then(() => pickFiles())
            .finally(() => {
              dialogOpen = false;
            });
          return files.map((file) => {
            let token: string;
            do {
              token = `pf_${randomHex()}`;
            } while (picked.has(token));
            const entry: PickedEntry = { file, name: file.name.slice(0, MAX_PICKED_NAME_CHARS), byteLength: file.size };
            picked.set(token, entry);
            return valueOf(checkPickedFile({ token, name: entry.name, byteLength: entry.byteLength }));
          });
        }),
      fromDrop: notYetAsync('sources.fromDrop'),
      add: (handle, pickedFile, sourceId) =>
        call(() => {
          const entry = openEntryOf(handle);
          const asked = valueOf(checkPickedFile(pickedFile));
          const file = picked.get(asked.token);
          if (file === undefined) throw new PlatformError('refused', REFUSAL_UNKNOWN_TOKEN);
          if (file.name !== asked.name || file.byteLength !== asked.byteLength) throw new PlatformError('refused', REFUSAL_TOKEN_MISMATCH);
          // As in main (section 12 rule 8): for this call the answer is 'could-not-copy', and it is logged.
          if (!isValidId(sourceId)) {
            logSink('warn', 'refused sources.add: the source id is not a well-formed id');
            return couldNotCopy(DETAIL_BAD_SOURCE_ID);
          }
          return queued(entry.folder, () => copyIn(entry.folder, file, sourceId));
        }),
      discard: (handle, file) =>
        call(() => {
          const entry = openEntryOf(handle);
          const name = valueOf(checkSourceFileName(file));
          if (!entry.folder.added.has(name)) throw new PlatformError('refused', REFUSAL_NOT_DISCARDABLE);
          return queued(entry.folder, () => {
            // Looked at again when its turn comes: a save that named the file may have arrived meanwhile.
            if (!entry.folder.added.has(name)) return Promise.reject(new PlatformError('refused', REFUSAL_NOT_DISCARDABLE));
            entry.folder.sources.delete(name);
            entry.folder.added.delete(name);
            return Promise.resolve();
          });
        }),
      reader: createReader,
      hash: notYetAsync('sources.hash'),
    },
    tiles: {
      index: (key) => call(() => tilesIndex(key)),
      read: (key) =>
        call(() => {
          const { set, name } = valueOf(checkTileKey(key));
          const bytes = tileSets.get(setName(set))?.get(name);
          return bytes === undefined ? null : new Blob([bytes.slice()], { type: tileMediaType(name) });
        }),
      write: (key, bytes) => call(() => tilesWrite(key, bytes)),
      clear: (key) =>
        call(() => {
          tileSets.delete(setName(valueOf(checkTileSetKey(key))));
        }),
      retain: notYetAsync('tiles.retain'),
      release: notYetAsync('tiles.release'),
    },
    thumbs: {
      read: (handle, sheetId) =>
        call(() => {
          const entry = entryOf(handle);
          const bytes = entry.folder.thumbs.get(valueOf(checkId(sheetId, 'the sheet id')));
          return bytes === undefined ? null : new Blob([bytes.slice()], { type: THUMB_MEDIA_TYPE });
        }),
      write: (handle, sheetId, bytes) =>
        call(() => {
          const entry = openEntryOf(handle);
          const id = valueOf(checkId(sheetId, 'the sheet id'));
          const data = new Uint8Array(valueOf(checkBytes(bytes, MAX_THUMB_BYTES, 'the thumbnail'))).slice();
          if (entry.folder.thumbs.has(id)) {
            logSink('warn', `thumbs.write refused: sheet ${id} already has a thumbnail; a stored thumbnail is never replaced`);
            throw new PlatformError('refused', REFUSAL_THUMB_EXISTS);
          }
          entry.folder.thumbs.set(id, data);
          entry.folder.thumbsAdded.add(id);
        }),
      discard: (handle, sheetId) =>
        call(() => {
          const entry = openEntryOf(handle);
          const id = valueOf(checkId(sheetId, 'the sheet id'));
          if (!entry.folder.thumbsAdded.has(id)) throw new PlatformError('refused', REFUSAL_THUMB_NOT_DISCARDABLE);
          entry.folder.thumbs.delete(id);
          entry.folder.thumbsAdded.delete(id);
        }),
    },
    shell: {
      onCloseRequested(cb) {
        onClose = cb;
      },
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
      else folders.push(newFolder(folderName, text));
    },
    savesInFlight: () => inFlight,
    sourceNames: (folderName) => [...(folders.find((f) => f.name === folderName)?.sources.keys() ?? [])].sort(),
    readSource: (folderName, file) => folders.find((f) => f.name === folderName)?.sources.get(file) ?? null,
    writeSource(folderName, file, bytes) {
      const folder = folders.find((f) => f.name === folderName);
      if (folder === undefined) throw new Error(`no folder ${folderName}`);
      folder.sources.set(file, bytes.slice());
    },
    thumbIds: (folderName) => [...(folders.find((f) => f.name === folderName)?.thumbs.keys() ?? [])].sort(),
    tileNames: (set) => [...(tileSets.get(setName(set))?.keys() ?? [])].sort(),
    writeTileFile(set, name, bytes) {
      let files = tileSets.get(setName(set));
      if (files === undefined) tileSets.set(setName(set), (files = new Map<string, Uint8Array>()));
      files.set(name, bytes.slice());
    },
    failSaves(cause) {
      saveFailure = cause;
    },
    requestClose: async (reason = 'close') =>
      onClose === null
        ? 'close'
        : onClose({
            reason,
            askingUser: () => {
              closeQuestions += 1;
            },
          }),
    closeQuestionsAsked: () => closeQuestions,
  };

  return { platform, store };
}
