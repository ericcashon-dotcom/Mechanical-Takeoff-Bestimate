/**
 * Clearing files that nothing names out of a project's `sources` and `thumbs` folders when
 * the project opens: the full copy of a drawing left by an import that was cut short (the
 * window closed or the program died before the file was added), and the thumbnails of its
 * pages.
 *
 * docs/ARCHITECTURE.md section 6 says Phase 1 has no such sweep and lists what any later
 * clean-up must keep to; this follows those rules, and is more careful still:
 *
 *  - it runs only after a project opened from its own `project.json` (never after a
 *    fallback, a refusal or a conflict: the caller calls it only for an `ok` open);
 *  - a file is kept when ANY file that could be restored from names it: `project.json`,
 *    `project.json.bak`, every `project.unreadable-*.json` and `project.conflict-*.json`,
 *    every `.json` in `backups\`, and every rescue copy of this project. "Names" is
 *    deliberately loose: the file's id appearing anywhere in the text. A reference file that
 *    exists but cannot be read, or is larger than the open would read, stops the sweep;
 *  - it touches only the two folders, only plain files whose names are in the form the
 *    program gives them (`<id>.<pdf|png|jpg|tif>` in `sources`, `<id>.png` in `thumbs`),
 *    only files older than a minute, never a copy or thumbnail this run made and no save
 *    has named yet, and never while a copy or thumbnail of the project is being written;
 *  - it deletes through `remove` (the Recycle Bin in the program, `shell.trashItem`), and a
 *    file that cannot be removed stays; every removal is logged.
 *
 * This module does not import Electron.
 */
import nodeFs from 'node:fs/promises';
import nodePath from 'node:path';
import { isValidId } from '../core/index';
import { PROJECT_FILE_NAME, SOURCES_DIR_NAME, THUMBS_DIR_NAME } from '../shared/identity';
import { checkSourceFileName } from '../shared/validate';
import { errnoCode } from './errors';
import type { Logger } from './log';
import { describeError } from './log';
import { isInside } from './pathGuard';
import type { RealPathGuard } from './pathGuard';

/** A file younger than this may belong to an import that is running right now. */
export const SWEEP_MIN_AGE_MS = 60_000;

export interface SweepOptions {
  readonly libraryDir: string;
  readonly folderPath: string;
  readonly folderName: string;
  readonly guard: RealPathGuard;
  readonly log: Logger;
  /** The rescue folder (section 6); its copies of this project count as references. Null: none. */
  readonly rescueDir: string | null;
  /** The largest reference file that is read (MAX_PROJECT_FILE_BYTES). */
  readonly maxReferenceBytes: number;
  /** Files of this run that no save has named yet: never removed. Names as in the folder. */
  readonly protectedNames: { readonly sources: readonly string[]; readonly thumbs: readonly string[] };
  /** True while a copy or thumbnail of this project is being written: the sweep stops. */
  importRunning(): boolean;
  /** Deletes one file (to the Recycle Bin in the program). */
  remove(file: string): Promise<void>;
  readonly minAgeMs?: number;
  readonly now?: () => number;
}

export interface SweepResult {
  /** `sources/<name>` and `thumbs/<name>` of each file removed. */
  readonly removed: string[];
  /** Why nothing (more) was removed, when the sweep stopped early. */
  readonly stopped?: string;
}

/** The program's reference files in a project folder: project.json, .bak, set-aside and conflict files. */
function isReferenceName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === PROJECT_FILE_NAME || lower === `${PROJECT_FILE_NAME}.bak` || /^project\.(unreadable|conflict)-.*\.json$/.test(lower);
}

async function listNames(dir: string): Promise<string[] | null> {
  try {
    return await nodeFs.readdir(dir);
  } catch (err) {
    const code = errnoCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    return null;
  }
}

/**
 * Reads every reference file. Null when one of them exists and cannot be read in full (then
 * nothing may be removed, because what it names is not known).
 */
async function referenceTexts(options: SweepOptions): Promise<{ texts: string[] } | { problem: string }> {
  const files: string[] = [];
  const top = await listNames(options.folderPath);
  if (top === null) return { problem: 'the project folder could not be listed' };
  for (const name of top) if (isReferenceName(name)) files.push(nodePath.join(options.folderPath, name));
  const backupsDir = nodePath.join(options.folderPath, 'backups');
  const backups = await listNames(backupsDir);
  if (backups === null) return { problem: 'the backups folder could not be listed' };
  for (const name of backups) if (name.toLowerCase().endsWith('.json')) files.push(nodePath.join(backupsDir, name));
  if (options.rescueDir !== null) {
    const rescue = await listNames(options.rescueDir);
    if (rescue === null) return { problem: 'the rescue folder could not be listed' };
    const prefix = `${options.folderName}-`.toLowerCase();
    for (const name of rescue) if (name.toLowerCase().startsWith(prefix)) files.push(nodePath.join(options.rescueDir, name));
  }
  const texts: string[] = [];
  for (const file of files) {
    try {
      const stat = await nodeFs.stat(file);
      if (!stat.isFile()) continue;
      if (stat.size > options.maxReferenceBytes) return { problem: `${nodePath.basename(file)} is larger than the program reads` };
      texts.push(await nodeFs.readFile(file, 'latin1'));
    } catch (err) {
      if (errnoCode(err) === 'ENOENT') continue;
      return { problem: `${nodePath.basename(file)} could not be read (${errnoCode(err) ?? 'error'})` };
    }
  }
  if (texts.length === 0) return { problem: 'no project file was found to compare with' };
  return { texts };
}

/** The id of a file the program names `<id>.<ext>` in this folder, or null for any other name. */
function idOf(folder: 'sources' | 'thumbs', name: string): string | null {
  if (folder === 'sources') return checkSourceFileName(name).ok ? name.slice(0, name.indexOf('.')) : null;
  if (!name.endsWith('.png')) return null;
  const id = name.slice(0, -'.png'.length);
  return isValidId(id) ? id : null;
}

export async function sweepUnreferenced(options: SweepOptions): Promise<SweepResult> {
  const { log, folderName } = options;
  const now = options.now ?? Date.now;
  const minAge = options.minAgeMs ?? SWEEP_MIN_AGE_MS;
  const removed: string[] = [];
  const stop = (why: string): SweepResult => {
    log.info(`clean-up of "${folderName}" stopped: ${why}`);
    return { removed, stopped: why };
  };

  if (options.importRunning()) return stop('drawings are being added');
  const refs = await referenceTexts(options);
  if ('problem' in refs) return stop(refs.problem);
  const named = (id: string): boolean => refs.texts.some((text) => text.includes(id));

  for (const folder of [SOURCES_DIR_NAME, THUMBS_DIR_NAME] as const) {
    const dir = nodePath.join(options.folderPath, folder);
    const checked = await options.guard.checkFolder(options.libraryDir, dir);
    if (!checked.ok) continue; // no such folder, or one that leads elsewhere: not touched
    const project = await options.guard.checkFolder(options.libraryDir, options.folderPath);
    if (!project.ok || !isInside(project.realFolder, checked.realFolder)) continue;
    const protectedNames = new Set((folder === SOURCES_DIR_NAME ? options.protectedNames.sources : options.protectedNames.thumbs).map((n) => n.toLowerCase()));
    const names = (await listNames(dir)) ?? [];
    for (const name of names) {
      const id = idOf(folder, name);
      if (id === null || protectedNames.has(name.toLowerCase()) || named(id)) continue;
      const file = nodePath.join(dir, name);
      try {
        const stat = await nodeFs.lstat(file);
        if (!stat.isFile() || now() - stat.mtimeMs < minAge) continue;
        // Asked again just before each removal: an import may have started meanwhile.
        if (options.importRunning()) return stop('drawings are being added');
        await options.remove(file);
        removed.push(`${folder}/${name}`);
        log.info(`clean-up of "${folderName}": removed ${folder}/${name} (${String(stat.size)} bytes), which no project file, backup or rescue copy names`);
      } catch (err) {
        log.warn(`clean-up of "${folderName}": ${folder}/${name} was left in place: ${describeError(err)}`);
      }
    }
  }
  return { removed };
}
