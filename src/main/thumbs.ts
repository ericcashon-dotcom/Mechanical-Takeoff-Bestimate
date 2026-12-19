/**
 * Sheet thumbnails in a project's `thumbs` folder (docs/ARCHITECTURE.md sections 7, 8.8 and
 * 12): `thumbs\<sheetId>.png`.
 *
 *  - write  never replaces a file: the stored thumbnail is the reference of the content
 *           check (8.5, 8.6), so a second write for the same sheet is refused and logged.
 *           The bytes go to a temp file first, are flushed and renamed into place, so a
 *           crash can never leave half a thumbnail under the real name for good;
 *  - read   the bytes, or null when the sheet has no thumbnail yet.
 *
 * The sheet id was checked before this module is reached (section 12 rule 8); here it is
 * checked again, the folder is made when first needed, and every write passes the path
 * guard. This module does not import Electron.
 */
import nodeFs from 'node:fs/promises';
import nodePath from 'node:path';
import { isValidId } from '../core/index';
import { THUMBS_DIR_NAME } from '../shared/identity';
import type { ProjectHandle } from '../shared/ipc';
import { REFUSAL_NOT_OPEN, REFUSAL_THUMB_EXISTS, REFUSAL_UNKNOWN_HANDLE } from '../shared/refusals';
import { withRetry } from './atomicSave';
import type { AtomicSaveOptions } from './atomicSave';
import { errnoCode, Refused } from './errors';
import type { HandleTable, ProjectEntry } from './handles';
import type { Logger } from './log';
import { ensureProjectSubfolder, isInside } from './pathGuard';
import type { RealPathGuard } from './pathGuard';
import type { KeyedQueue } from './saveQueue';
import { dotTempName } from './tempFiles';

export interface ThumbStoreDeps {
  readonly libraryDir: string;
  readonly handles: HandleTable;
  readonly guard: RealPathGuard;
  readonly log: Logger;
  readonly queue: KeyedQueue;
  readonly retry?: Pick<AtomicSaveOptions, 'retries' | 'baseDelayMs' | 'maxDelayMs' | 'sleep'>;
  /** Default process.platform. */
  readonly platform?: NodeJS.Platform;
}

export interface ThumbStore {
  read(handle: ProjectHandle, sheetId: string): Promise<ArrayBuffer | null>;
  write(handle: ProjectHandle, sheetId: string, bytes: ArrayBuffer): Promise<void>;
}

/** The bytes of a Node buffer as an ArrayBuffer of exactly that length (what crosses IPC). */
export function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  const copy = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(copy).set(buffer);
  return copy;
}

async function exists(path: string): Promise<boolean> {
  try {
    await nodeFs.lstat(path);
    return true;
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return false;
    throw err;
  }
}

export function createThumbStore(deps: ThumbStoreDeps): ThumbStore {
  const { libraryDir, handles, guard, log, queue } = deps;
  const platform = deps.platform ?? process.platform;

  function entryOf(handle: ProjectHandle): ProjectEntry {
    const entry = handles.resolve(handle);
    if (entry === null) throw new Refused(REFUSAL_UNKNOWN_HANDLE);
    return entry;
  }

  return {
    async read(handle, sheetId) {
      const entry = entryOf(handle);
      if (!isValidId(sheetId)) throw new Refused('the sheet id is not a well-formed id');
      const checked = await guard.checkFolder(libraryDir, entry.folderPath);
      if (!checked.ok) throw new Refused(`the project folder did not pass the path guard (${checked.reason})`);
      const file = nodePath.join(entry.folderPath, THUMBS_DIR_NAME, `${sheetId}.png`);
      try {
        // A link inside the project folder must not lead a read outside it either.
        const real = await nodeFs.realpath(file);
        if (!isInside(checked.realFolder, real)) {
          log.warn(`thumbs.read refused for "${entry.folderName}": the file resolves outside the project folder`);
          throw new Refused('the thumbnail is not inside the project folder');
        }
        return toArrayBuffer(await nodeFs.readFile(real));
      } catch (err) {
        const code = errnoCode(err);
        if (code === 'ENOENT' || code === 'ENOTDIR') return null;
        throw err;
      }
    },

    async write(handle, sheetId, bytes) {
      const entry = entryOf(handle);
      // A project whose file was refused is never written to (section 7, Opening).
      if (!entry.open) throw new Refused(REFUSAL_NOT_OPEN);
      if (!isValidId(sheetId)) throw new Refused('the sheet id is not a well-formed id');
      await queue.run(`${entry.folderPath}\u0000thumbs`, async () => {
        const folder = await ensureProjectSubfolder(guard, libraryDir, entry.folderName, THUMBS_DIR_NAME);
        if (!folder.ok) {
          log.error(`thumbs.write refused for "${entry.folderName}": path guard (${folder.reason})`);
          throw new Refused('the project’s thumbs folder is not inside your projects folder');
        }
        const target = nodePath.join(folder.folder, `${sheetId}.png`);
        if (await exists(target)) {
          log.warn(`thumbs.write refused for "${entry.folderName}": sheet ${sheetId} already has a thumbnail; a stored thumbnail is never replaced`);
          throw new Refused(REFUSAL_THUMB_EXISTS);
        }
        const temp = nodePath.join(folder.folder, dotTempName(sheetId));
        try {
          const out = await nodeFs.open(temp, 'wx', 0o644);
          try {
            await out.writeFile(new Uint8Array(bytes));
            await out.sync();
          } finally {
            await out.close();
          }
          await withRetry(() => nodeFs.rename(temp, target), deps.retry);
        } catch (err) {
          await nodeFs.unlink(temp).catch(() => undefined);
          throw err;
        }
        if (platform !== 'win32') {
          const dir = await nodeFs.open(folder.folder, 'r');
          try {
            await dir.sync();
          } finally {
            await dir.close();
          }
        }
      });
    },
  };
}
