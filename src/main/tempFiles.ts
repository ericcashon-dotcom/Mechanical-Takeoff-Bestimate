/**
 * The temp files main makes inside a project's `sources` and `thumbs` folders
 * (docs/ARCHITECTURE.md section 7 and 8.9 step 1): a copy is written under a name that
 * starts with `.` and ends with `.tmp` (`.<id>-<pid>-<random>.tmp`), flushed, and only then
 * renamed to its real name. A crash in between leaves the temp file; one older than 60 s is
 * deleted when the project next opens (and only once Opening has decided that it will open).
 */
import { randomBytes } from 'node:crypto';
import nodeFs from 'node:fs/promises';
import nodePath from 'node:path';

/** A temp file younger than this may belong to a copy that is running right now. */
export const STALE_TEMP_AGE_MS = 60_000;

/** The temp name for a file that will be called `<id>.<ext>`. */
export function dotTempName(id: string, randomHex: () => string = () => randomBytes(6).toString('hex')): string {
  return `.${id}-${String(process.pid)}-${randomHex()}.tmp`;
}

/** True for the names `dotTempName` makes (and nothing a stored source or thumbnail is ever called). */
export function isDotTempName(fileName: string): boolean {
  return fileName.length > 5 && fileName.startsWith('.') && fileName.endsWith('.tmp');
}

/**
 * Deletes the temp files in `dir` that are older than `minAgeMs`. Best effort: a folder
 * that is not there, or a file that cannot be deleted, is left alone. Returns the names
 * deleted. The caller has checked `dir` with the path guard.
 */
export async function removeStaleDotTempFiles(dir: string, minAgeMs = STALE_TEMP_AGE_MS, now: () => number = Date.now): Promise<string[]> {
  const removed: string[] = [];
  let names: string[];
  try {
    names = await nodeFs.readdir(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!isDotTempName(name)) continue;
    const full = nodePath.join(dir, name);
    try {
      const stat = await nodeFs.lstat(full);
      if (!stat.isFile() || now() - stat.mtimeMs < minAgeMs) continue;
      await nodeFs.unlink(full);
      removed.push(name);
    } catch {
      // best effort
    }
  }
  return removed;
}
