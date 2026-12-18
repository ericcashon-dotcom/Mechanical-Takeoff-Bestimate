/**
 * The tile cache on disk (docs/ARCHITECTURE.md 8.8), in its plainest form, as the bare slice
 * has it:
 *
 *   <cacheRoot>\<projectId>\<sheetId>\<recipeId>\manifest.json
 *   <cacheRoot>\<projectId>\<sheetId>\<recipeId>\<level>\<col>_<row>.webp|.jpg
 *
 *  - index  the validated manifest of a set, or null when the set has none. A manifest that
 *           does not parse or validate makes the whole set invalid: the set is deleted, so
 *           that it is rebuilt from nothing;
 *  - read   the bytes of one file of a set, or null when it is not there;
 *  - write  one tile (replaced when it is there: tiles are re-rendered) or the manifest
 *           (checked first, and replaced atomically, so a crash never leaves half a manifest);
 *  - clear  deletes one set.
 *
 * The cache is disposable: deleting it costs time, never data (section 7). Later in
 * Phase 1: the size limit with retain and release, and deleting a sheet's other recipe
 * folders when a set completes.
 *
 * Every key is checked here again, before the file system is touched (section 12 rule 8),
 * whatever the caller did, and every folder is made and written through the path guard.
 * This module does not import Electron.
 */
import { constants as fsConstants } from 'node:fs';
import nodeFs from 'node:fs/promises';
import nodePath from 'node:path';
import type { TileIndex, TileKey, TileSetKey } from '../shared/ipc';
import { MAX_MANIFEST_BYTES, TILE_MANIFEST_NAME, checkTileKey, checkTileManifestText, checkTileSetKey } from '../shared/validate';
import { withRetry } from './atomicSave';
import type { AtomicSaveOptions } from './atomicSave';
import { errnoCode, Refused } from './errors';
import type { Logger } from './log';
import { ensureFolderInside, isInside } from './pathGuard';
import type { RealPathGuard } from './pathGuard';
import { dotTempName } from './tempFiles';
import { toArrayBuffer } from './thumbs';

export interface TileStoreDeps {
  /** The cache root. Made when it is missing. */
  readonly cacheDir: string;
  readonly guard: RealPathGuard;
  readonly log: Logger;
  readonly retry?: Pick<AtomicSaveOptions, 'retries' | 'baseDelayMs' | 'maxDelayMs' | 'sleep'>;
  /**
   * Whether the system can refuse, in the open itself, to write through a link (O_NOFOLLOW).
   * Default: whether Node has the flag here (not on Windows). Tests pass false to run the
   * Windows way on any system.
   */
  readonly openRefusesLinks?: boolean;
}

export interface TileStore {
  index(key: TileSetKey): Promise<TileIndex>;
  read(key: TileKey): Promise<ArrayBuffer | null>;
  write(key: TileKey, bytes: ArrayBuffer): Promise<void>;
  clear(key: TileSetKey): Promise<void>;
}

/**
 * A tile is written in place (no temp file, no flush: 8.2, and a tile counts only once the
 * manifest lists its block). Where the system can refuse to write through a link, it does.
 */
const NO_FOLLOW = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
const TILE_WRITE_FLAGS = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | NO_FOLLOW;

const isMissing = (err: unknown): boolean => {
  const code = errnoCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR';
};

export function createTileStore(deps: TileStoreDeps): TileStore {
  const { cacheDir, guard, log } = deps;
  const openRefusesLinks = deps.openRefusesLinks ?? NO_FOLLOW !== 0;
  const writeFlags = openRefusesLinks ? TILE_WRITE_FLAGS : TILE_WRITE_FLAGS & ~NO_FOLLOW;
  /** Folders that were made and checked in this run; a write into one of them skips both. */
  const ready = new Set<string>();
  let realRoot: string | null = null;

  function setOf(key: TileSetKey): TileSetKey {
    const checked = checkTileSetKey(key);
    if (!checked.ok) throw new Refused(checked.reason);
    return checked.value;
  }
  function keyOf(key: TileKey): TileKey {
    const checked = checkTileKey(key);
    if (!checked.ok) throw new Refused(checked.reason);
    return checked.value;
  }
  const setSegments = (set: TileSetKey): string[] => [set.projectId, set.sheetId, set.recipeId];
  const setLabel = (set: TileSetKey): string => `${set.projectId}/${set.sheetId}/${set.recipeId}`;

  /** The real path of the cache root, looked up once it exists. */
  const findRoot = (): Promise<string> =>
    nodeFs.realpath(cacheDir).then((found: string): string => {
      realRoot = found;
      return found;
    });

  /**
   * The real path of an existing file or folder of the cache, or null when it is not there.
   * Refuses one that a link leads outside the cache root.
   */
  async function realInside(segments: readonly string[]): Promise<string | null> {
    try {
      const root: string = realRoot ?? (await findRoot());
      const real = await nodeFs.realpath(nodePath.join(cacheDir, ...segments));
      if (!isInside(root, real)) {
        log.warn('tile cache: refused a path that resolves outside the cache folder');
        throw new Refused('the tile cache path resolves outside the cache folder');
      }
      return real;
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  /** The folder a file of a set goes into, made step by step behind the path guard. */
  async function folderFor(segments: readonly string[]): Promise<string> {
    const folder = nodePath.join(cacheDir, ...segments);
    if (ready.has(folder)) return folder;
    await nodeFs.mkdir(cacheDir, { recursive: true });
    const checked = await ensureFolderInside(guard, cacheDir, segments);
    if (!checked.ok) {
      log.error(`tile cache: write refused, path guard (${checked.reason})`);
      throw new Refused(`the tile cache folder did not pass the path guard (${checked.reason})`);
    }
    ready.add(folder);
    return folder;
  }

  async function removeSet(set: TileSetKey): Promise<void> {
    const real = await realInside(setSegments(set));
    const setFolder = nodePath.join(cacheDir, ...setSegments(set));
    for (const folder of [...ready]) if (folder === setFolder || folder.startsWith(setFolder + nodePath.sep)) ready.delete(folder);
    if (real === null) return;
    // Removes a link inside the set as a link; nothing behind it is touched.
    await withRetry(() => nodeFs.rm(real, { recursive: true, force: true }), deps.retry);
  }

  /** Writes `bytes` to `<folder>/<name>`; when the folder has gone since it was made, makes it again once. */
  async function writeInto(segments: readonly string[], name: string, write: (folder: string) => Promise<void>): Promise<void> {
    try {
      await write(await folderFor(segments));
    } catch (err) {
      if (!isMissing(err)) throw err;
      // The cache was deleted while the program was running: it is disposable, so start over.
      ready.delete(nodePath.join(cacheDir, ...segments));
      log.info(`tile cache: the folder for ${name} was gone and is made again`);
      await write(await folderFor(segments));
    }
  }

  return {
    async index(key) {
      const set = setOf(key);
      const real = await realInside([...setSegments(set), TILE_MANIFEST_NAME]);
      if (real === null) return null;
      let problem: string;
      const stat = await nodeFs.stat(real);
      if (!stat.isFile()) problem = 'it is not a file';
      else if (stat.size > MAX_MANIFEST_BYTES) problem = 'it is too large';
      else {
        const checked = checkTileManifestText(await nodeFs.readFile(real, 'utf8'));
        if (checked.ok) return checked.value;
        problem = checked.reason;
      }
      // 8.8: a manifest that does not parse or validate makes the whole set invalid.
      log.warn(`tile cache: the manifest of ${setLabel(set)} is not valid (${problem}); the set is deleted and will be rebuilt`);
      await removeSet(set);
      return null;
    },

    async read(key) {
      const { set, name } = keyOf(key);
      const real = await realInside([...setSegments(set), ...name.split('/')]);
      if (real === null) return null;
      try {
        return toArrayBuffer(await nodeFs.readFile(real));
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
    },

    async write(key, bytes) {
      const { set, name } = keyOf(key);
      const data = new Uint8Array(bytes);
      if (name === TILE_MANIFEST_NAME) {
        if (data.byteLength > MAX_MANIFEST_BYTES) throw new Refused('the manifest is too large');
        let text: string;
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(data);
        } catch {
          throw new Refused('the manifest is not text');
        }
        const checked = checkTileManifestText(text);
        if (!checked.ok) throw new Refused(checked.reason);
        await writeInto(setSegments(set), name, async (folder) => {
          const temp = nodePath.join(folder, dotTempName('manifest'));
          try {
            await nodeFs.writeFile(temp, data, { flag: 'wx' });
            await withRetry(() => nodeFs.rename(temp, nodePath.join(folder, TILE_MANIFEST_NAME)), deps.retry);
          } catch (err) {
            await nodeFs.unlink(temp).catch(() => undefined);
            throw err;
          }
        });
        return;
      }
      // `<level>/<col>_<row>.<ext>`: the checked form has exactly one folder step.
      const parts = name.split('/');
      const fileName = parts.pop();
      if (fileName === undefined || parts.length !== 1) throw new Refused('the tile name is not a tile key');
      await writeInto([...setSegments(set), ...parts], name, async (folder) => {
        const target = nodePath.join(folder, fileName);
        const refuseLink = (): never => {
          log.error('tile cache: write refused, the tile name is a link');
          throw new Refused('the tile file is a link and is not written through');
        };
        // The folder was checked; a link in the file's place is not followed. Where the
        // system cannot refuse that in the open itself (Windows has no O_NOFOLLOW), the
        // name is looked at first.
        if (!openRefusesLinks) {
          const found = await nodeFs.lstat(target).catch((err: unknown) => {
            if (isMissing(err)) return null;
            throw err;
          });
          if (found?.isSymbolicLink() === true) refuseLink();
        }
        let out: Awaited<ReturnType<typeof nodeFs.open>>;
        try {
          out = await nodeFs.open(target, writeFlags, 0o644);
        } catch (err) {
          // ELOOP: the name is a link.
          if (errnoCode(err) !== 'ELOOP') throw err;
          return refuseLink();
        }
        try {
          await out.writeFile(data);
        } finally {
          await out.close();
        }
      });
    },

    async clear(key) {
      const set = setOf(key);
      await removeSet(set);
      log.info(`tile cache: set ${setLabel(set)} cleared`);
    },
  };
}
