/**
 * The main-process side of the IPC contract (src/shared/ipc.ts; docs/ARCHITECTURE.md
 * section 12).
 *
 * One handler per call. Every handler, in this order:
 *  1. is reached only when the sender is the app's own page (`isTrustedSender`);
 *  2. checks the number of its arguments and each argument at run time
 *     (src/shared/validate.ts), before the file system is touched;
 *  3. answers with an envelope and never rejects: a value, or an error that is
 *     `refused` (the call broke a rule; logged), `not-implemented` (the member is built in a
 *     later stage) or `failed` (unexpected; logged with its stack).
 *
 * This module does not import Electron: `registerIpcHandlers` is given the `ipcMain`-shaped
 * object, so the whole dispatch is unit-tested without starting the program.
 */
import type { ProjectFile } from '../core/index';
import { IPC, IPC_NAMES, memberOf } from '../shared/ipc';
import type { AppInfo, IpcContract, IpcName, IpcReply, StartupNotice } from '../shared/ipc';
import {
  checkBytes,
  checkDroppedPaths,
  checkId,
  checkLogLevel,
  checkLogMessage,
  checkNewProjectRequest,
  checkPickedFile,
  checkPickKind,
  checkProjectHandle,
  checkSourceFileName,
  checkTileKey,
  checkTileSetKey,
  isPlainObject,
} from '../shared/validate';
import type { Checked } from '../shared/validate';
import { NotImplementedInThisStage, Refused } from './errors';
import type { Library } from './library';
import type { Logger } from './log';
import { describeError } from './log';

/** Byte caps of section 12 rule 5 (named constants, provisional). */
export const MAX_TILE_BYTES = 4 * 1024 * 1024;
export const MAX_THUMB_BYTES = 2 * 1024 * 1024;

/** What a handler needs from the rest of the main process. */
export interface IpcDeps {
  readonly appInfo: AppInfo;
  readonly library: Library;
  readonly log: Logger;
  /** Returns the notice main set when it reloaded the window after a crash, and clears it. */
  takeStartupNotice(): StartupNotice;
}

type Handler<K extends IpcName> = (args: readonly unknown[]) => Promise<IpcContract[K]['result']> | IpcContract[K]['result'];
export type HandlerTable = { readonly [K in IpcName]: Handler<K> };

/** The value of a passed check, or a `Refused` naming what was wrong. */
function need<T>(checked: Checked<T>): T {
  if (!checked.ok) throw new Refused(checked.reason);
  return checked.value;
}

/** Refuses a call that came with the wrong number of arguments. */
function arity(args: readonly unknown[], min: number, max = min): void {
  if (args.length < min || args.length > max) throw new Refused(`expected ${min === max ? String(min) : `${String(min)} to ${String(max)}`} argument(s), got ${String(args.length)}`);
}

export function createHandlers(deps: IpcDeps): HandlerTable {
  const { library, log } = deps;
  /** A member built in a later stage: its arguments are still checked first, then it says so. */
  const later = (name: IpcName): never => {
    throw new NotImplementedInThisStage(memberOf(name));
  };

  return {
    appInfo: (args) => {
      arity(args, 0);
      return deps.appInfo;
    },

    libraryList: (args) => {
      arity(args, 0);
      return library.list();
    },
    libraryCreate: (args) => {
      arity(args, 1);
      return library.create(need(checkNewProjectRequest(args[0])));
    },
    libraryReveal: (args) => {
      arity(args, 0, 1);
      if (args.length === 1 && args[0] !== undefined) need(checkProjectHandle(args[0]));
      return later('libraryReveal');
    },
    libraryLocation: (args) => {
      arity(args, 0);
      return later('libraryLocation');
    },

    projectLoad: (args) => {
      arity(args, 1);
      return library.load(need(checkProjectHandle(args[0])));
    },
    projectSave: (args) => {
      arity(args, 2);
      const handle = need(checkProjectHandle(args[0]));
      // The content is validated by the core's serializeProjectFile inside library.save.
      if (!isPlainObject(args[1])) throw new Refused('the project file is not an object');
      return library.save(handle, args[1] as unknown as ProjectFile);
    },

    sourcesPick: (args) => {
      arity(args, 1);
      need(checkPickKind(args[0]));
      return later('sourcesPick');
    },
    sourcesFromDrop: (args) => {
      arity(args, 1);
      need(checkDroppedPaths(args[0]));
      return later('sourcesFromDrop');
    },
    sourcesAdd: (args) => {
      arity(args, 3);
      need(checkProjectHandle(args[0]));
      need(checkPickedFile(args[1]));
      need(checkId(args[2], 'the source id'));
      return later('sourcesAdd');
    },
    sourcesDiscard: (args) => {
      arity(args, 2);
      need(checkProjectHandle(args[0]));
      need(checkSourceFileName(args[1]));
      return later('sourcesDiscard');
    },
    sourcesHash: (args) => {
      arity(args, 2);
      need(checkProjectHandle(args[0]));
      need(checkSourceFileName(args[1]));
      return later('sourcesHash');
    },

    tilesIndex: (args) => {
      arity(args, 1);
      need(checkTileSetKey(args[0]));
      return later('tilesIndex');
    },
    tilesRead: (args) => {
      arity(args, 1);
      need(checkTileKey(args[0]));
      return later('tilesRead');
    },
    tilesWrite: (args) => {
      arity(args, 2);
      need(checkTileKey(args[0]));
      need(checkBytes(args[1], MAX_TILE_BYTES, 'the tile'));
      return later('tilesWrite');
    },
    tilesClear: (args) => {
      arity(args, 1);
      need(checkTileSetKey(args[0]));
      return later('tilesClear');
    },
    tilesRetain: (args) => {
      arity(args, 1);
      need(checkTileSetKey(args[0]));
      return later('tilesRetain');
    },
    tilesRelease: (args) => {
      arity(args, 1);
      need(checkTileSetKey(args[0]));
      return later('tilesRelease');
    },

    thumbsRead: (args) => {
      arity(args, 2);
      need(checkProjectHandle(args[0]));
      need(checkId(args[1], 'the sheet id'));
      return later('thumbsRead');
    },
    thumbsWrite: (args) => {
      arity(args, 3);
      need(checkProjectHandle(args[0]));
      need(checkId(args[1], 'the sheet id'));
      need(checkBytes(args[2], MAX_THUMB_BYTES, 'the thumbnail'));
      return later('thumbsWrite');
    },

    shellStartupNotice: (args) => {
      arity(args, 0);
      return deps.takeStartupNotice();
    },
    shellLog: (args) => {
      arity(args, 2);
      const level = need(checkLogLevel(args[0]));
      const message = need(checkLogMessage(args[1]));
      log.log(level, 'page', message);
    },
  };
}

/** Runs one call to its envelope. Never throws and never rejects. */
export async function answer<K extends IpcName>(name: K, handler: Handler<K>, args: readonly unknown[], log: Logger): Promise<IpcReply<IpcContract[K]['result']>> {
  try {
    return { kind: 'value', value: await handler(args) };
  } catch (err) {
    if (err instanceof NotImplementedInThisStage) {
      return { kind: 'error', error: { code: 'not-implemented', message: err.message, member: err.member } };
    }
    if (err instanceof Refused) {
      log.warn(`refused ${memberOf(name)}: ${err.message}`);
      return { kind: 'error', error: { code: 'refused', message: `Refused: ${err.message}.` } };
    }
    log.error(`${memberOf(name)} failed: ${describeError(err)}`);
    // The text of an unexpected error may hold a path; the page gets the errno code at most.
    const code = (err as NodeJS.ErrnoException | null)?.code;
    return { kind: 'error', error: { code: 'failed', message: typeof code === 'string' ? `The program hit a problem (${code}). The log file has the details.` : 'The program hit a problem. The log file has the details.' } };
  }
}

/** The part of Electron's `ipcMain` that is used. */
export interface IpcMainLike<E> {
  handle(channel: string, listener: (event: E, ...args: unknown[]) => unknown): void;
}

/**
 * Registers every call of the contract. A call from a frame that is not the app's own page
 * is answered with `refused` and logged; its arguments are never looked at.
 */
export function registerIpcHandlers<E>(ipcMain: IpcMainLike<E>, handlers: HandlerTable, isTrustedSender: (event: E) => boolean, log: Logger): void {
  for (const name of IPC_NAMES) {
    ipcMain.handle(IPC[name], async (event, ...args) => {
      if (!isTrustedSender(event)) {
        log.warn(`refused ${memberOf(name)}: the call did not come from the program's own page`);
        const reply: IpcReply<never> = { kind: 'error', error: { code: 'refused', message: 'Refused: the call did not come from the program’s own page.' } };
        return reply;
      }
      return answer(name, handlers[name] as Handler<typeof name>, args, log);
    });
  }
}
