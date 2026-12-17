import nodeFs from 'node:fs/promises';
import nodePath from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * Crash-safe "save a file" for project.json.
 *
 * Guarantee: at every instant the target path holds either the complete previous
 * content or the complete new content, never a mixture and never a truncated file,
 * even if the process is killed at any point.
 *
 * How:
 *   1. write the new content to a temp file IN THE SAME FOLDER (same volume, so the
 *      final rename cannot degrade into copy+delete);
 *   2. fsync the temp file (data is on disk before it gets the real name);
 *   3. if there is a current file, copy it to "<name>.bak" (itself written to a temp
 *      name, fsynced and renamed, so the .bak is never half-written either);
 *   4. rename the temp file over the target (atomic replace on NTFS and POSIX);
 *   5. fsync the folder (POSIX only; not possible and not needed on Windows).
 *
 * Windows reality: antivirus, the search indexer and OneDrive open files without
 * sharing delete access, which makes rename/unlink fail with EPERM, EBUSY or EACCES
 * for a few milliseconds. Those three codes are retried with exponential backoff.
 */

/** The fs calls used, injectable so tests can simulate Windows sharing violations. */
export interface AtomicFs {
  open: typeof nodeFs.open;
  rename: typeof nodeFs.rename;
  unlink: typeof nodeFs.unlink;
  copyFile: typeof nodeFs.copyFile;
  readdir(path: string): Promise<string[]>;
  stat: typeof nodeFs.stat;
}

export interface AtomicSaveOptions {
  /** Keep "<target>.bak" holding the previous good content. Default true. */
  readonly keepBackup?: boolean;
  /** How many times a failing rename/copy/unlink is retried. Default 8. */
  readonly retries?: number;
  /** First retry delay in ms; doubles each time, capped at maxDelayMs. Default 25. */
  readonly baseDelayMs?: number;
  /** Default 1000. */
  readonly maxDelayMs?: number;
  readonly fs?: AtomicFs;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Test hook: called as each step starts. */
  readonly onStage?: (stage: SaveStage) => void;
  /** Default process.platform. */
  readonly platform?: NodeJS.Platform;
}

export type SaveStage = 'write-temp' | 'fsync-temp' | 'backup' | 'rename' | 'fsync-dir' | 'done';

export interface AtomicSaveResult {
  /** Total number of fs attempts that had to be repeated because of EPERM/EBUSY/EACCES. */
  readonly retried: number;
  readonly bytes: number;
}

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function isRetryable(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && RETRYABLE.has(code);
}

/** Runs `op`, retrying on EPERM/EBUSY/EACCES with exponential backoff. Returns the retry count. */
export async function withRetry<T>(
  op: () => Promise<T>,
  options: Pick<AtomicSaveOptions, 'retries' | 'baseDelayMs' | 'maxDelayMs' | 'sleep'> = {},
): Promise<{ value: T; retried: number }> {
  const retries = options.retries ?? 8;
  const base = options.baseDelayMs ?? 25;
  const max = options.maxDelayMs ?? 1000;
  const sleep = options.sleep ?? defaultSleep;
  let retried = 0;
  for (;;) {
    try {
      return { value: await op(), retried };
    } catch (err) {
      if (!isRetryable(err) || retried >= retries) throw err;
      await sleep(Math.min(max, base * 2 ** retried));
      retried++;
    }
  }
}

function tempName(target: string, tag: string): string {
  const dir = nodePath.dirname(target);
  const base = nodePath.basename(target);
  return nodePath.join(dir, `.${base}.${tag}-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
}

/** Pattern of temp files this module creates for `target` (used for clean-up and by tests). */
export function isTempFileFor(target: string, fileName: string): boolean {
  const base = nodePath.basename(target);
  return fileName.startsWith(`.${base}.`) && fileName.endsWith('.tmp');
}

async function writeAndSync(
  fs: AtomicFs,
  file: string,
  data: string | Uint8Array,
  onStage: ((s: SaveStage) => void) | undefined,
): Promise<void> {
  // 'wx': fail if the temp name somehow exists, never follow a planted file.
  const handle = await fs.open(file, 'wx', 0o644);
  try {
    onStage?.('write-temp');
    await handle.writeFile(data);
    onStage?.('fsync-temp');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function atomicWriteFile(
  target: string,
  data: string | Uint8Array,
  options: AtomicSaveOptions = {},
): Promise<AtomicSaveResult> {
  const fs = options.fs ?? nodeFs;
  const platform = options.platform ?? process.platform;
  const keepBackup = options.keepBackup ?? true;
  const dir = nodePath.dirname(target);
  const tmp = tempName(target, 'new');
  let retried = 0;

  try {
    await writeAndSync(fs, tmp, data, options.onStage);

    if (keepBackup) {
      options.onStage?.('backup');
      const bakTmp = tempName(target, 'bak');
      try {
        const r1 = await withRetry(() => fs.copyFile(target, bakTmp), options);
        retried += r1.retried;
        const h = await fs.open(bakTmp, 'r+');
        try {
          await h.sync();
        } finally {
          await h.close();
        }
        const r2 = await withRetry(() => fs.rename(bakTmp, `${target}.bak`), options);
        retried += r2.retried;
      } catch (err) {
        await fs.unlink(bakTmp).catch(() => undefined);
        // No current file yet (first save): nothing to back up.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }

    options.onStage?.('rename');
    const r3 = await withRetry(() => fs.rename(tmp, target), options);
    retried += r3.retried;

    if (platform !== 'win32') {
      options.onStage?.('fsync-dir');
      // Makes the rename itself durable. Opening a directory is not possible on Windows.
      const dh = await fs.open(dir, 'r');
      try {
        await dh.sync();
      } finally {
        await dh.close();
      }
    }
    options.onStage?.('done');
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined);
    throw err;
  }
  return { retried, bytes: typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength };
}

/**
 * Deletes temp files left behind by a crash during an earlier save of `target`.
 * Only files older than `minAgeMs` are removed, so a save running right now is not disturbed.
 */
export async function removeStaleTempFiles(target: string, minAgeMs = 60_000, fs: AtomicFs = nodeFs): Promise<string[]> {
  const dir = nodePath.dirname(target);
  const removed: string[] = [];
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return removed;
  }
  const now = Date.now();
  for (const name of names) {
    if (!isTempFileFor(target, name)) continue;
    const full = nodePath.join(dir, name);
    try {
      const st = await fs.stat(full);
      if (now - st.mtimeMs < minAgeMs) continue;
      await fs.unlink(full);
      removed.push(name);
    } catch {
      // best effort
    }
  }
  return removed;
}

export async function atomicWriteJson(target: string, value: unknown, options: AtomicSaveOptions = {}): Promise<AtomicSaveResult> {
  return atomicWriteFile(target, `${JSON.stringify(value, null, 2)}\n`, options);
}

export type LoadResult<T> =
  | { readonly source: 'main' | 'backup'; readonly value: T; readonly mainError?: string }
  | { readonly source: 'none'; readonly mainError: string; readonly backupError: string };

/**
 * Reads the JSON file; if it is missing or does not parse, falls back to "<target>.bak".
 * The caller is told which one was used, so the UI can say so instead of silently
 * opening older data.
 */
export async function readJsonWithBackup<T>(target: string): Promise<LoadResult<T>> {
  let mainError: string;
  try {
    return { source: 'main', value: JSON.parse(await nodeFs.readFile(target, 'utf8')) as T };
  } catch (err) {
    mainError = String((err as Error).message);
  }
  try {
    const value = JSON.parse(await nodeFs.readFile(`${target}.bak`, 'utf8')) as T;
    return { source: 'backup', value, mainError };
  } catch (err) {
    return { source: 'none', mainError, backupError: String((err as Error).message) };
  }
}
