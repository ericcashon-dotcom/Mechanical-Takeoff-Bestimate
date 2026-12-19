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
import type { AppInfo, IpcContract, IpcName, IpcReply, StartupNotice, TileKey, TileSetKey } from '../shared/ipc';
import { REFUSAL_TILES_NOT_OPEN } from '../shared/refusals';
import {
  MAX_THUMB_BYTES,
  MAX_TILE_BYTES,
  checkBytes,
  checkCloseAnswer,
  checkCloseRequestId,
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
import type { CloseGate } from './closeGate';
import { NotImplementedInThisStage, Refused } from './errors';
import type { Library } from './library';
import type { Logger } from './log';
import { describeError } from './log';
import type { SourceStore } from './sources';
import type { ThumbStore } from './thumbs';
import type { TileStore } from './tileStore';

export { MAX_THUMB_BYTES, MAX_TILE_BYTES };

/** What a handler needs from the rest of the main process. */
export interface IpcDeps {
  readonly appInfo: AppInfo;
  readonly library: Library;
  readonly sources: SourceStore;
  readonly tiles: TileStore;
  readonly thumbs: ThumbStore;
  readonly closeGate: CloseGate;
  readonly log: Logger;
  /** True when a project with this id was created or opened in this run (tile calls are bound to it). */
  isOpenProject(projectId: string): boolean;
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
  const { library, sources, tiles, thumbs, closeGate, log } = deps;
  /** A tile set of a project the page has open: the page cannot reach any other project's cache. */
  const openSet = (key: TileSetKey): TileSetKey => {
    if (!deps.isOpenProject(key.projectId)) throw new Refused(REFUSAL_TILES_NOT_OPEN);
    return key;
  };
  const openTile = (key: TileKey): TileKey => {
    openSet(key.set);
    return key;
  };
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
      // As soon as a save is RECEIVED, the copies it names can no longer be discarded,
      // whether or not the save then succeeds (section 12, sources.discard).
      sources.saveReceived(handle, args[1]);
      thumbs.saveReceived(handle, args[1]);
      return library.save(handle, args[1] as unknown as ProjectFile);
    },

    sourcesPick: (args) => {
      arity(args, 1);
      return sources.pick(need(checkPickKind(args[0])));
    },
    sourcesFromDrop: (args) => {
      arity(args, 1);
      need(checkDroppedPaths(args[0]));
      return later('sourcesFromDrop');
    },
    sourcesAdd: (args) => {
      arity(args, 3);
      const handle = need(checkProjectHandle(args[0]));
      const picked = need(checkPickedFile(args[1]));
      // A source id that is not in the core form is answered with 'could-not-copy' and
      // logged, inside sources.add (section 12 rule 8); it never becomes part of a path.
      return sources.add(handle, picked, args[2]);
    },
    sourcesDiscard: (args) => {
      arity(args, 2);
      return sources.discard(need(checkProjectHandle(args[0])), need(checkSourceFileName(args[1])));
    },
    sourcesHash: (args) => {
      arity(args, 2);
      need(checkProjectHandle(args[0]));
      need(checkSourceFileName(args[1]));
      return later('sourcesHash');
    },

    tilesIndex: (args) => {
      arity(args, 1);
      return tiles.index(openSet(need(checkTileSetKey(args[0]))));
    },
    tilesRead: (args) => {
      arity(args, 1);
      return tiles.read(openTile(need(checkTileKey(args[0]))));
    },
    tilesWrite: (args) => {
      arity(args, 2);
      const key = openTile(need(checkTileKey(args[0])));
      return tiles.write(key, need(checkBytes(args[1], MAX_TILE_BYTES, 'the tile')));
    },
    tilesClear: (args) => {
      arity(args, 1);
      return tiles.clear(openSet(need(checkTileSetKey(args[0]))));
    },
    tilesRetain: (args) => {
      arity(args, 1);
      openSet(need(checkTileSetKey(args[0])));
      return later('tilesRetain');
    },
    tilesRelease: (args) => {
      arity(args, 1);
      openSet(need(checkTileSetKey(args[0])));
      return later('tilesRelease');
    },

    thumbsRead: (args) => {
      arity(args, 2);
      const handle = need(checkProjectHandle(args[0]));
      return thumbs.read(handle, need(checkId(args[1], 'the sheet id')));
    },
    thumbsWrite: (args) => {
      arity(args, 3);
      const handle = need(checkProjectHandle(args[0]));
      const sheetId = need(checkId(args[1], 'the sheet id'));
      return thumbs.write(handle, sheetId, need(checkBytes(args[2], MAX_THUMB_BYTES, 'the thumbnail')));
    },
    thumbsDiscard: (args) => {
      arity(args, 2);
      const handle = need(checkProjectHandle(args[0]));
      return thumbs.discard(handle, need(checkId(args[1], 'the sheet id')));
    },

    shellStartupNotice: (args) => {
      arity(args, 0);
      return deps.takeStartupNotice();
    },
    shellCloseRequested: (args) => {
      arity(args, 0);
      // Answered only when the window is asked to close (src/main/closeGate.ts).
      return closeGate.wait();
    },
    shellCloseAnswer: (args) => {
      arity(args, 2);
      closeGate.answer(need(checkCloseRequestId(args[0])), need(checkCloseAnswer(args[1])));
    },
    shellCloseAsking: (args) => {
      arity(args, 1);
      closeGate.asking(need(checkCloseRequestId(args[0])));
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
