/**
 * The Electron backend: the product. The only file in the page that knows about
 * `window.ptkNative` (docs/ARCHITECTURE.md section 3).
 *
 * Every call goes to the main process through the named function the preload script
 * exposes for it, and comes back as an envelope (src/shared/ipc.ts). A value is returned; an
 * error is thrown as `PlatformError`, or as `NotImplementedInThisStage` for a member that a
 * later stage builds.
 *
 * Two members are not one call and one reply:
 *  - `sources.reader` reads a stored source over ptk:// with byte ranges (the address is
 *    built from the handle and the checked file name, src/shared/ipc.ts);
 *  - `shell.onCloseRequested`: the page keeps one call to main open, which main answers when
 *    the window is asked to close; the callback runs, and its answer goes back to main.
 *
 * `tiles.read` and `thumbs.read` go over IPC, not ptk://: a tile or thumbnail that is not
 * there is an ordinary answer (null), and a 404 on ptk:// would be written to the console
 * and the log as an error each time.
 */
import { NATIVE_API_KEY } from '../shared/identity';
import { sourceUrl } from '../shared/ipc';
import type { AppInfo, IpcReply, PtkNativeApi } from '../shared/ipc';
import { checkProjectHandle, checkSourceFileName } from '../shared/validate';
import { checkRange, THUMB_MEDIA_TYPE, tileMediaType } from './rules';
import { NotImplementedInThisStage, PlatformError, SourceMissingError } from './types';
import type { CloseRequestInfo, Platform, ProjectHandle, SourceReader } from './types';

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

const toBlob = (bytes: ArrayBuffer | null, type: string): Blob | null => (bytes === null ? null : new Blob([bytes], { type }));

export interface ElectronStartup {
  readonly platform: Platform;
  readonly info: AppInfo;
}

export interface ElectronPlatformOptions {
  /** How ptk:// is fetched; tests pass a stand-in. Default: the page's own `fetch`. */
  readonly fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

/** The size a `Content-Range: bytes a-b/size` header gives, or null. */
function sizeFromContentRange(header: string | null): number | null {
  const match = header === null ? null : /^bytes (?:\d+-\d+|\*)\/(\d+)$/.exec(header.trim());
  const size = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  return Number.isSafeInteger(size) ? size : null;
}

function createSourceReader(handle: ProjectHandle, file: string, doFetch: NonNullable<ElectronPlatformOptions['fetch']>): SourceReader {
  // The same checks main makes, made here first so that a wrong name never becomes an address.
  const checkedHandle = checkProjectHandle(handle);
  if (!checkedHandle.ok) throw new PlatformError('refused', checkedHandle.reason);
  const checkedFile = checkSourceFileName(file);
  if (!checkedFile.ok) throw new PlatformError('refused', checkedFile.reason);
  const url = sourceUrl(checkedHandle.value, checkedFile.value);

  /** One ranged request. `last` is inclusive, as in the Range header. */
  async function request(first: number, last: number): Promise<Response> {
    let response: Response;
    try {
      response = await doFetch(url, { headers: { Range: `bytes=${String(first)}-${String(last)}` }, cache: 'no-store' });
    } catch (err) {
      throw new PlatformError('failed', `The drawing file ${file} could not be read (${err instanceof Error ? err.message : String(err)}).`);
    }
    if (response.status === 404) throw new SourceMissingError(file);
    return response;
  }

  return {
    url,
    async size() {
      // One byte is asked for; the answer's Content-Range carries the size. (An empty file answers 416 with it.)
      const response = await request(0, 0);
      const size = response.status === 200 ? Number(response.headers.get('content-length')) : sizeFromContentRange(response.headers.get('content-range'));
      await response.body?.cancel().catch(() => undefined);
      if ((response.status !== 206 && response.status !== 416 && response.status !== 200) || size === null || !Number.isSafeInteger(size)) {
        throw new PlatformError('failed', `The drawing file ${file} could not be read (status ${String(response.status)}).`);
      }
      return size;
    },
    async read(start, end) {
      const range = checkRange(start, end);
      if (range.end === range.start) return new ArrayBuffer(0);
      const response = await request(range.start, range.end - 1);
      // Past the end of the file there is nothing to read.
      if (response.status === 416) return new ArrayBuffer(0);
      if (response.status !== 206) {
        await response.body?.cancel().catch(() => undefined);
        throw new PlatformError('failed', `The drawing file ${file} could not be read (status ${String(response.status)}).`);
      }
      return response.arrayBuffer();
    },
  };
}

export async function createElectronPlatform(options: ElectronPlatformOptions = {}): Promise<ElectronStartup> {
  const found = nativeApi();
  if (found === undefined) throw new Error('window.ptkNative is missing: the preload script did not run');
  const native: PtkNativeApi = found;
  const info = unwrap(await native.appInfo());
  const doFetch = options.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));

  /** `shell.onCloseRequested`: the newest callback, and whether the wait for main's question is running. */
  let onClose: ((request: CloseRequestInfo) => Promise<'close' | 'stay'>) | null = null;
  let waiting = false;
  const log = (level: string, msg: string): void => {
    // Main checks the level and the text; a log line that cannot be delivered is dropped.
    native.shellLog(level as never, msg).catch(() => undefined);
  };
  async function waitForCloseRequests(): Promise<void> {
    for (;;) {
      const request = unwrap(await native.shellCloseRequested());
      // Another wait took this one's place: nothing more comes here.
      if (request === null) return;
      let answer: 'close' | 'stay' = 'close';
      const { id, reason } = request;
      const info: CloseRequestInfo = {
        reason,
        askingUser: () => {
          // Main stops its clock for this request; a refusal (a session end) is only logged.
          native
            .shellCloseAsking(id)
            .then((reply) => {
              if (reply.kind === 'error') log('warn', `main did not take the close question: ${reply.error.message}`);
            })
            .catch(() => undefined);
        },
      };
      try {
        if (onClose !== null) answer = await onClose(info);
      } catch (err) {
        // A callback that fails must not leave a window that cannot be closed.
        log('error', `the close callback failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      }
      unwrap(await native.shellCloseAnswer(request.id, answer));
    }
  }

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
      reader: (h, file) => createSourceReader(h, file, doFetch),
      hash: async (h, file) => unwrap(await native.sourcesHash(h, file)),
    },
    tiles: {
      index: async (key) => unwrap(await native.tilesIndex(key)),
      read: async (key) => toBlob(unwrap(await native.tilesRead(key)), tileMediaType(String(key.name))),
      write: async (key, bytes) => unwrap(await native.tilesWrite(key, bytes)),
      clear: async (key) => unwrap(await native.tilesClear(key)),
      retain: async (key) => unwrap(await native.tilesRetain(key)),
      release: async (key) => unwrap(await native.tilesRelease(key)),
    },
    thumbs: {
      read: async (h, sheetId) => toBlob(unwrap(await native.thumbsRead(h, sheetId)), THUMB_MEDIA_TYPE),
      write: async (h, sheetId, bytes) => unwrap(await native.thumbsWrite(h, sheetId, bytes)),
      discard: async (h, sheetId) => unwrap(await native.thumbsDiscard(h, sheetId)),
    },
    shell: {
      onCloseRequested: (cb) => {
        onClose = cb;
        if (waiting) return;
        waiting = true;
        waitForCloseRequests()
          .catch((err: unknown) => log('error', `waiting for the close request failed: ${err instanceof Error ? err.message : String(err)}`))
          .finally(() => {
            waiting = false;
          });
      },
      startupNotice: async () => unwrap(await native.shellStartupNotice()),
      log,
    },
  };
  return { platform, info };
}
