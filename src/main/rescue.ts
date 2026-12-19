/**
 * Rescue copies (docs/ARCHITECTURE.md section 6, Saving): after every failed save, main
 * writes this session's project file to `<AppData>\Pipe Takeoff\rescue\<folder name>-<UTC
 * of the opening>.json` with the atomic save, so that the work survives even if the
 * program then dies or the user closes anyway. For a file the core refuses to serialize
 * (`INVALID_PROJECT_FILE`, a program bug) the document is written as plain JSON without
 * validation. The program never deletes a rescue file.
 *
 * Every write goes through the path guard with the settings folder (Electron's userData) as
 * its root. This module does not import Electron.
 */
import nodePath from 'node:path';
import { atomicWriteFile } from './atomicSave';
import type { AtomicSaveOptions } from './atomicSave';
import type { Logger } from './log';
import { describeError } from './log';
import { ensureFolderInside, segmentProblem } from './pathGuard';
import type { RealPathGuard } from './pathGuard';

export const RESCUE_DIR_NAME = 'rescue';

/** A UTC time as the program writes it in file names: `YYYYMMDDTHHmmssZ` (section 7). */
export function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** `<folder name>-<stamp>.json`, or null when the name would not pass the path guard. */
export function rescueFileName(folderName: string, openedAt: string): string | null {
  const name = `${folderName}-${openedAt}.json`;
  return segmentProblem(name) === null ? name : null;
}

export interface RescueWriter {
  /**
   * Writes `text` (or, when it is null, `value` as plain JSON) as the rescue copy of one
   * opening of a project. Resolves to the file name, or null when no copy could be written
   * (logged). Never rejects.
   */
  write(folderName: string, openedAt: string, text: string | null, value?: unknown): Promise<string | null>;
}

export interface RescueDeps {
  /** The settings folder (Electron's userData): the root the rescue folder must lie inside. */
  readonly root: string;
  readonly guard: RealPathGuard;
  readonly log: Logger;
  readonly saveOptions?: AtomicSaveOptions;
}

export function createRescueWriter(deps: RescueDeps): RescueWriter {
  const { root, guard, log } = deps;
  return {
    async write(folderName, openedAt, text, value) {
      const name = rescueFileName(folderName, openedAt);
      if (name === null) {
        log.error(`no rescue copy for "${folderName}": its name would not pass the path guard`);
        return null;
      }
      let body: string;
      if (text !== null) {
        body = text;
      } else {
        try {
          body = `${JSON.stringify(value, null, 2)}\n`;
        } catch (err) {
          log.error(`no rescue copy for "${folderName}": the document could not be written as JSON (${describeError(err)})`);
          return null;
        }
      }
      try {
        const folder = await ensureFolderInside(guard, root, [RESCUE_DIR_NAME], { existing: 0 });
        if (!folder.ok) {
          log.error(`no rescue copy for "${folderName}": the rescue folder did not pass the path guard (${folder.reason})`);
          return null;
        }
        const target = nodePath.join(folder.folder, name);
        await atomicWriteFile(target, body, { ...deps.saveOptions, keepBackup: false });
        log.warn(`the work of this session in "${folderName}" was written to the rescue copy ${target}`);
        return name;
      } catch (err) {
        log.error(`no rescue copy for "${folderName}": ${describeError(err)}`);
        return null;
      }
    },
  };
}
