/**
 * Drawing files coming into a project (docs/ARCHITECTURE.md 8.9 step 1 and section 12):
 *
 *  - pick     main's own Add files dialog. The page gets one opaque `PickedFile` token per
 *             file and never a path; the path stays in main's table for this run;
 *  - add      main opens the picked file, reads its first bytes and names its type itself.
 *             Anything it may not add is refused as 'unsupported' before anything is copied
 *             (the bare slice adds PDF files only). Otherwise the file is copied into the
 *             project's `sources` folder under a temp name, hashed (SHA-256) while it is
 *             copied, flushed, and renamed to `<sourceId>.<ext>`; on POSIX the folder is
 *             flushed too. All of that before `add` returns. It never replaces a file;
 *  - discard  deletes a copy `add` made in this run of the program that no save has named
 *             since, and refuses any other file, so it can never delete a source that a
 *             saved project file refers to;
 *  - saveReceived  called when main receives a `project.save`: every file its `doc.sources`
 *             names leaves the list of copies that may be discarded, whether or not that
 *             save then succeeds.
 *
 * What was checked is what is kept: the type is read from the same open file the copy is
 * made from, and the first bytes that are copied must be the bytes that were read.
 *
 * Reading a stored source back is not here: the page and its workers fetch it over ptk://
 * with byte ranges (src/main/localFiles.ts).
 *
 * This module does not import Electron: the dialog is handed in, so everything is
 * unit-tested against real temporary folders.
 */
import { createHash, randomBytes } from 'node:crypto';
import nodeFs from 'node:fs/promises';
import nodePath from 'node:path';
import { isValidId } from '../core/index';
import type { Id } from '../core/index';
import { SOURCES_DIR_NAME } from '../shared/identity';
import type { AddSourceResult, PickedFile, ProjectHandle } from '../shared/ipc';
import {
  DETAIL_BAD_SOURCE_ID,
  DETAIL_CHANGED_WHILE_COPYING,
  DETAIL_SOURCE_EXISTS,
  REFUSAL_DIALOG_OPEN,
  REFUSAL_NOT_DISCARDABLE,
  REFUSAL_NOT_OPEN,
  REFUSAL_TOKEN_MISMATCH,
  REFUSAL_UNKNOWN_HANDLE,
  REFUSAL_UNKNOWN_TOKEN,
} from '../shared/refusals';
import { ADDABLE_SOURCE_KINDS, ONLY_PDF_MESSAGE, SNIFF_BYTES, sameBytes, sniffSourceType } from '../shared/sourceType';
import { MAX_PICKED_NAME_CHARS, PICKED_FILE_TOKEN_FORM, checkSourceFileName, isPlainObject } from '../shared/validate';
import { withRetry } from './atomicSave';
import type { AtomicSaveOptions } from './atomicSave';
import { errnoCode, NotImplementedInThisStage, Refused } from './errors';
import type { HandleTable, ProjectEntry } from './handles';
import type { Logger } from './log';
import { describeError } from './log';
import { ensureProjectSubfolder } from './pathGuard';
import type { RealPathGuard } from './pathGuard';
import type { KeyedQueue } from './saveQueue';
import { dotTempName } from './tempFiles';

/** How much of a file is read and written at a time while it is copied. */
export const COPY_CHUNK_BYTES = 1024 * 1024;

/** The fs calls used, injectable so tests can make the disk fail. */
export interface SourceFs {
  open: typeof nodeFs.open;
  rename: typeof nodeFs.rename;
  unlink: typeof nodeFs.unlink;
  stat: typeof nodeFs.stat;
  mkdir(path: string): Promise<unknown>;
  readdir(path: string): Promise<string[]>;
}

export interface SourceStoreDeps {
  readonly libraryDir: string;
  readonly handles: HandleTable;
  readonly guard: RealPathGuard;
  readonly log: Logger;
  /** The same queue the saves use; copies and discards of one project run one at a time, beside its saves. */
  readonly queue: KeyedQueue;
  /** Main's own Add files dialog: the paths the user picked, or an empty list when they cancelled. */
  pickFiles(): Promise<string[]>;
  /** 32 lower-case hex digits for a new token; tests pass a fixed sequence. */
  readonly randomHex?: () => string;
  readonly fs?: SourceFs;
  /** How a rename or delete that fails with a sharing violation is retried. */
  readonly retry?: Pick<AtomicSaveOptions, 'retries' | 'baseDelayMs' | 'maxDelayMs' | 'sleep'>;
  /** Default process.platform. */
  readonly platform?: NodeJS.Platform;
  /** Test hook: called after each piece has been written into the temp file, with the bytes copied so far. */
  readonly onCopyProgress?: (bytesCopied: number) => void | Promise<void>;
}

export interface SourceStore {
  pick(kind: 'files' | 'folder'): Promise<PickedFile[]>;
  add(handle: ProjectHandle, picked: PickedFile, sourceId: unknown): Promise<AddSourceResult>;
  discard(handle: ProjectHandle, file: string): Promise<void>;
  /** Main received a `project.save` with this (unchecked) project file. */
  saveReceived(handle: ProjectHandle, file: unknown): void;
  /** The copies of a project that may still be discarded. For tests. */
  discardable(handle: ProjectHandle): string[];
  /** The same, by project folder (for the clean-up when a project opens). */
  discardableIn(folderPath: string): string[];
  /** True while a copy into, or a discard from, the project folder's `sources` is under way. */
  busy(folderPath: string): boolean;
}

interface PickedEntry {
  readonly token: string;
  /** Never leaves the main process. */
  readonly path: string;
  readonly name: string;
  readonly byteLength: number;
}

/** The cause of a copy that failed, in plain words and without a path (8.9, "could not copy"). */
export function copyFailureCause(err: unknown): string {
  const code = errnoCode(err);
  switch (code) {
    case 'ENOSPC':
      return 'the disk is full';
    case 'EROFS':
      return 'the disk is read-only';
    case 'ENAMETOOLONG':
      return 'the folder path is too long';
    case 'ENOENT':
      return 'the file or the project folder is no longer there';
    case 'EISDIR':
      return 'it is a folder, not a file';
    case 'EPERM':
    case 'EBUSY':
    case 'EACCES':
      return `the file is in use by another program, or Windows did not allow it (${code})`;
    default:
      return code !== null ? `the file could not be copied (${code})` : 'the file could not be copied';
  }
}

/** The file names a project file's `doc.sources` gives, read from something that has not been checked yet. */
export function sourceFilesNamedBy(file: unknown): string[] {
  if (!isPlainObject(file) || !isPlainObject(file.doc) || !isPlainObject(file.doc.sources)) return [];
  const names: string[] = [];
  for (const source of Object.values(file.doc.sources)) {
    if (isPlainObject(source) && typeof source.file === 'string') names.push(source.file);
  }
  return names;
}

/** The picked file was written to while it was being copied: its start is no longer what the type was read from. */
class ChangedWhileCopying extends Error {
  override readonly name = 'ChangedWhileCopying';
}

const failed = (detail: string): AddSourceResult => ({ ok: false, reason: 'could-not-copy', detail });

export function createSourceStore(deps: SourceStoreDeps): SourceStore {
  const { libraryDir, handles, guard, log, queue } = deps;
  const fs = deps.fs ?? nodeFs;
  const randomHex = deps.randomHex ?? (() => randomBytes(16).toString('hex'));
  const platform = deps.platform ?? process.platform;

  const picked = new Map<string, PickedEntry>();
  /** Per project folder: the copies `add` made in this run that no save has named. */
  const added = new Map<string, Set<string>>();
  let dialogOpen = false;

  function entryOf(handle: ProjectHandle): ProjectEntry {
    const entry = handles.resolve(handle);
    if (entry === null) throw new Refused(REFUSAL_UNKNOWN_HANDLE);
    // A project whose file was refused is never written to (section 7, Opening).
    if (!entry.open) throw new Refused(REFUSAL_NOT_OPEN);
    return entry;
  }

  function pickedOf(file: PickedFile): PickedEntry {
    const entry = PICKED_FILE_TOKEN_FORM.test(file.token) ? picked.get(file.token) : undefined;
    if (entry === undefined) throw new Refused(REFUSAL_UNKNOWN_TOKEN);
    // The page sends back what main gave it; anything else was made up.
    if (entry.name !== file.name || entry.byteLength !== file.byteLength) throw new Refused(REFUSAL_TOKEN_MISMATCH);
    return entry;
  }

  /** The project's `sources` folder, made when first needed and checked by the path guard. */
  async function sourcesFolder(entry: ProjectEntry): Promise<{ ok: true; dir: string } | { ok: false; reason: string }> {
    const checked = await ensureProjectSubfolder(guard, libraryDir, entry.folderName, SOURCES_DIR_NAME, { fs });
    return checked.ok ? { ok: true, dir: checked.folder } : { ok: false, reason: checked.reason };
  }

  /** True when the folder holds a file `<sourceId>.<anything>`, compared without regard to case (NTFS). */
  async function hasFileOf(dir: string, sourceId: string): Promise<boolean> {
    const prefix = `${sourceId}.`.toLowerCase();
    return (await fs.readdir(dir)).some((name) => name.toLowerCase().startsWith(prefix));
  }

  async function copy(entry: ProjectEntry, file: PickedEntry, sourceId: Id): Promise<AddSourceResult> {
    let source: Awaited<ReturnType<typeof nodeFs.open>>;
    try {
      source = await fs.open(file.path, 'r');
    } catch (err) {
      log.warn(`sources.add: the picked file could not be opened: ${describeError(err)}`);
      return failed(errnoCode(err) === 'ENOENT' ? 'the file is no longer where it was picked' : copyFailureCause(err));
    }
    let tempPath: string | null = null;
    let out: Awaited<ReturnType<typeof nodeFs.open>> | null = null;
    try {
      if (!(await source.stat()).isFile()) return failed('it is not a file');

      // 1. Main names the type, from the first bytes of the file it is about to copy.
      const head = Buffer.alloc(SNIFF_BYTES);
      let headLength = 0;
      while (headLength < SNIFF_BYTES) {
        const { bytesRead } = await source.read(head, headLength, SNIFF_BYTES - headLength, headLength);
        if (bytesRead === 0) break;
        headLength += bytesRead;
      }
      const sniffed = sniffSourceType(head.subarray(0, headLength));
      if (sniffed === null || !ADDABLE_SOURCE_KINDS.includes(sniffed.kind)) {
        // Refused before anything is copied, and before the sources folder is even made.
        log.info(`sources.add: not added, ${sniffed === null ? 'its first bytes match no supported type' : `it is a ${sniffed.ext} file and this version adds PDF files only`}`);
        return { ok: false, reason: 'unsupported', detail: ONLY_PDF_MESSAGE };
      }

      // 2. Where it goes: behind the path guard, and never over a file that is there.
      const folder = await sourcesFolder(entry);
      if (!folder.ok) {
        log.error(`sources.add refused for "${entry.folderName}": path guard (${folder.reason})`);
        return failed('the project’s sources folder is not inside your projects folder');
      }
      const fileName = `${sourceId}.${sniffed.ext}`;
      if (!checkSourceFileName(fileName).ok) throw new Error('sources.add made a file name that is not in the checked form');
      if (await hasFileOf(folder.dir, sourceId)) {
        log.error(`sources.add refused for "${entry.folderName}": a file of source ${sourceId} is already there; a stored source is never replaced`);
        return failed(DETAIL_SOURCE_EXISTS);
      }

      // 3. Copy under a temp name, hashing what is written.
      tempPath = nodePath.join(folder.dir, dotTempName(sourceId));
      // 'wx': fail if the temp name somehow exists, never follow a planted file.
      out = await fs.open(tempPath, 'wx', 0o644);
      const hash = createHash('sha256');
      const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
      let position = 0;
      for (;;) {
        const { bytesRead } = await source.read(buffer, 0, buffer.length, position);
        if (bytesRead === 0) break;
        const chunk = buffer.subarray(0, bytesRead);
        if (position < headLength) {
          // What was checked is what is kept: the start of the copy is the bytes the type was read from.
          const overlap = Math.min(headLength - position, bytesRead);
          if (!sameBytes(chunk.subarray(0, overlap), head.subarray(position, position + overlap))) throw new ChangedWhileCopying();
        }
        hash.update(chunk);
        let written = 0;
        while (written < bytesRead) written += (await out.write(chunk, written, bytesRead - written, null)).bytesWritten;
        position += bytesRead;
        await deps.onCopyProgress?.(position);
      }
      if (position < headLength) throw new ChangedWhileCopying();

      // 4. Flush, then give it its real name.
      await out.sync();
      await out.close();
      out = null;
      if (await hasFileOf(folder.dir, sourceId)) {
        log.error(`sources.add refused for "${entry.folderName}": a file of source ${sourceId} appeared while copying; a stored source is never replaced`);
        await fs.unlink(tempPath).catch(() => undefined);
        return failed(DETAIL_SOURCE_EXISTS);
      }
      const finalPath = nodePath.join(folder.dir, fileName);
      const from = tempPath;
      await withRetry(() => fs.rename(from, finalPath), deps.retry);
      tempPath = null;
      if (platform !== 'win32') {
        // Makes the rename itself durable. Opening a directory is not possible on Windows.
        const dir = await fs.open(folder.dir, 'r');
        try {
          await dir.sync();
        } finally {
          await dir.close();
        }
      }

      let list = added.get(entry.folderPath);
      if (list === undefined) added.set(entry.folderPath, (list = new Set()));
      list.add(fileName);
      const sha256 = hash.digest('hex');
      log.info(`source ${fileName} added to "${entry.folderName}" (${String(position)} bytes)`);
      return { ok: true, file: fileName, kind: sniffed.kind, byteLength: position, sha256 };
    } catch (err) {
      await out?.close().catch(() => undefined);
      if (tempPath !== null) await fs.unlink(tempPath).catch(() => undefined);
      if (err instanceof ChangedWhileCopying) {
        log.error(`sources.add failed for "${entry.folderName}": the file changed while it was being copied`);
        return failed(DETAIL_CHANGED_WHILE_COPYING);
      }
      log.error(`sources.add failed for "${entry.folderName}": ${describeError(err)}`);
      return failed(copyFailureCause(err));
    } finally {
      await source.close().catch(() => undefined);
    }
  }

  return {
    async pick(kind) {
      // Adding a whole folder comes after Phase 1 (8.9).
      if (kind === 'folder') throw new NotImplementedInThisStage("sources.pick('folder')");
      if (dialogOpen) throw new Refused(REFUSAL_DIALOG_OPEN);
      dialogOpen = true;
      const paths = await Promise.resolve()
        .then(() => deps.pickFiles())
        .finally(() => {
          dialogOpen = false;
        });
      const result: PickedFile[] = [];
      for (const path of paths) {
        let byteLength: number;
        try {
          const stat = await fs.stat(path);
          if (!stat.isFile()) {
            log.warn('sources.pick: something that is not a file was picked and is left out');
            continue;
          }
          byteLength = stat.size;
        } catch (err) {
          log.warn(`sources.pick: a picked file could not be looked at and is left out (${errnoCode(err) ?? 'error'})`);
          continue;
        }
        let token: string;
        do {
          token = `pf_${randomHex()}`;
        } while (picked.has(token));
        if (!PICKED_FILE_TOKEN_FORM.test(token)) throw new Error('token generator produced a malformed token');
        const entry: PickedEntry = { token, path, name: nodePath.basename(path).slice(0, MAX_PICKED_NAME_CHARS), byteLength };
        picked.set(token, entry);
        result.push({ token: entry.token, name: entry.name, byteLength: entry.byteLength });
      }
      return result;
    },

    async add(handle, pickedFile, sourceId) {
      // Rule 2: an unknown handle or token is refused, and nothing is read or written.
      const entry = entryOf(handle);
      const file = pickedOf(pickedFile);
      // Rule 8: an id that is not in the core form never becomes part of a path. For this
      // call the answer is 'could-not-copy' (section 12), and it is logged.
      if (!isValidId(sourceId)) {
        log.warn('refused sources.add: the source id is not a well-formed id');
        return failed(DETAIL_BAD_SOURCE_ID);
      }
      return queue.run(`${entry.folderPath}\u0000sources`, () => copy(entry, file, sourceId));
    },

    async discard(handle, file) {
      const entry = entryOf(handle);
      if (!checkSourceFileName(file).ok) throw new Refused('the file name is not in the checked form');
      if (added.get(entry.folderPath)?.has(file) !== true) throw new Refused(REFUSAL_NOT_DISCARDABLE);
      await queue.run(`${entry.folderPath}\u0000sources`, async () => {
        // Looked at again when its turn comes: a save that named the file may have arrived meanwhile.
        const list = added.get(entry.folderPath);
        if (list?.has(file) !== true) throw new Refused(REFUSAL_NOT_DISCARDABLE);
        const folder = await sourcesFolder(entry);
        if (!folder.ok) throw new Refused(`the project’s sources folder did not pass the path guard (${folder.reason})`);
        try {
          await withRetry(() => fs.unlink(nodePath.join(folder.dir, file)), deps.retry);
        } catch (err) {
          if (errnoCode(err) !== 'ENOENT') throw err;
        }
        list.delete(file);
        log.info(`source ${file} discarded from "${entry.folderName}"`);
      });
    },

    saveReceived(handle, file) {
      const entry = handles.resolve(handle);
      if (entry === null) return;
      const list = added.get(entry.folderPath);
      if (list === undefined) return;
      for (const name of sourceFilesNamedBy(file)) list.delete(name);
    },

    discardableIn: (folderPath) => [...(added.get(folderPath) ?? [])].sort(),

    busy: (folderPath) => queue.pending(`${folderPath}\u0000sources`) > 0,

    discardable(handle) {
      const entry = handles.resolve(handle);
      return entry === null ? [] : [...(added.get(entry.folderPath) ?? [])].sort();
    },
  };
}
