/**
 * The Electron backend: the product. The only file in the page that knows about
 * `window.ptkNative` (docs/ARCHITECTURE.md section 3).
 *
 * Every call goes to the main process through the named function the preload script
 * exposes for it, and comes back as an envelope (src/shared/ipc.ts). A value is returned; an
 * error is thrown as `PlatformError`, or as `NotImplementedInThisStage` for a member that a
 * later stage builds. Members that have no channel yet (`sources.reader`,
 * `shell.onCloseRequested`) throw the same error here.
 */
import { NATIVE_API_KEY } from '../shared/identity';
import type { AppInfo, IpcReply, PtkNativeApi } from '../shared/ipc';
import { NotImplementedInThisStage, PlatformError } from './types';
import type { Platform } from './types';

function nativeApi(): PtkNativeApi | undefined {
  return (window as unknown as Record<string, PtkNativeApi | undefined>)[NATIVE_API_KEY];
}

/** True when the page runs inside the Electron program (the preload script has run). */
export function hasElectronNative(): boolean {
  return nativeApi() !== undefined;
}

/** The value of a reply, or the error it carries, thrown. */
function unwrap<T>(reply: IpcReply<T>): T {
  if (reply.kind === 'value') return reply.value;
  const { code, message, member } = reply.error;
  if (code === 'not-implemented') throw new NotImplementedInThisStage(member ?? 'this call');
  throw new PlatformError(code, message);
}

const toBlob = (bytes: ArrayBuffer | null): Blob | null => (bytes === null ? null : new Blob([bytes]));

export interface ElectronStartup {
  readonly platform: Platform;
  readonly info: AppInfo;
}

export async function createElectronPlatform(): Promise<ElectronStartup> {
  const native = nativeApi();
  if (native === undefined) throw new Error('window.ptkNative is missing: the preload script did not run');
  const info = unwrap(await native.appInfo());

  const platform: Platform = {
    kind: 'electron',
    appVersion: info.appVersion,
    library: {
      list: async () => unwrap(await native.libraryList()),
      create: async (projectInfo) => unwrap(await native.libraryCreate(projectInfo)),
      reveal: async (h) => unwrap(await native.libraryReveal(h)),
      location: async () => unwrap(await native.libraryLocation()),
    },
    project: {
      load: async (h) => unwrap(await native.projectLoad(h)),
      save: async (h, file) => unwrap(await native.projectSave(h, file)),
    },
    sources: {
      pick: async (kind) => unwrap(await native.sourcesPick(kind)),
      fromDrop: async (files) => unwrap(await native.sourcesFromDrop(files)),
      add: async (h, picked, sourceId) => unwrap(await native.sourcesAdd(h, picked, sourceId)),
      discard: async (h, file) => unwrap(await native.sourcesDiscard(h, file)),
      reader: () => {
        throw new NotImplementedInThisStage('sources.reader');
      },
      hash: async (h, file) => unwrap(await native.sourcesHash(h, file)),
    },
    tiles: {
      index: async (key) => unwrap(await native.tilesIndex(key)),
      read: async (key) => toBlob(unwrap(await native.tilesRead(key))),
      write: async (key, bytes) => unwrap(await native.tilesWrite(key, bytes)),
      clear: async (key) => unwrap(await native.tilesClear(key)),
      retain: async (key) => unwrap(await native.tilesRetain(key)),
      release: async (key) => unwrap(await native.tilesRelease(key)),
    },
    thumbs: {
      read: async (h, sheetId) => toBlob(unwrap(await native.thumbsRead(h, sheetId))),
      write: async (h, sheetId, bytes) => unwrap(await native.thumbsWrite(h, sheetId, bytes)),
    },
    shell: {
      onCloseRequested: () => {
        throw new NotImplementedInThisStage('shell.onCloseRequested');
      },
      startupNotice: async () => unwrap(await native.shellStartupNotice()),
      log: (level, msg) => {
        // Main checks the level and the text; a log line that cannot be delivered is dropped.
        native.shellLog(level as never, msg).catch(() => undefined);
      },
    },
  };
  return { platform, info };
}
