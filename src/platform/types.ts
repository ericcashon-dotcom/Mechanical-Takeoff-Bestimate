/**
 * The Platform interface (docs/ARCHITECTURE.md section 12): everything the page needs from
 * the computer it runs on. Two backends implement it:
 *
 *   src/platform/electron.ts   the product: over `window.ptkNative` and ptk://
 *   src/platform/browser.ts    automated tests and previews: in memory, no promise of permanence
 *
 * `engine`, `raster` and `ui` import this file and never a backend. The backend is chosen
 * once at start-up (src/app/platform.ts); components never test for Electron themselves.
 *
 * The bare slice (docs/PLAN.md stage 1b) has these members, on both backends:
 * `library.list`, `library.create`, `project.load`, `project.save`; `sources.pick` (for
 * 'files'), `sources.add`, `sources.discard`, `sources.reader`; `tiles.index`, `tiles.read`,
 * `tiles.write`, `tiles.clear`; `thumbs.read`, `thumbs.write`; `shell.onCloseRequested`,
 * `shell.startupNotice` and `shell.log`. Every other member (`library.reveal`,
 * `library.location`, `sources.fromDrop`, `sources.hash`, `tiles.retain`, `tiles.release`,
 * and `sources.pick('folder')`) exists with its final type and throws
 * `NotImplementedInThisStage` naming itself: they are later in Phase 1. The browser backend
 * must not grow features the Electron one lacks.
 */
import type { Id, ProjectFile } from '../core/index';
import type {
  AddSourceResult,
  CloseReason,
  IpcErrorCode,
  LoadResult,
  PickedFile,
  ProjectHandle,
  ProjectSummary,
  SaveResult,
  StartupNotice,
  TileIndex,
  TileKey,
  TileSetKey,
} from '../shared/ipc';

export type {
  AddSourceResult,
  CloseReason,
  LoadResult,
  LogLevel,
  PickedFile,
  ProjectHandle,
  ProjectStatus,
  ProjectSummary,
  SaveResult,
  StartupNotice,
  TileIndex,
  TileKey,
  TileManifest,
  TileRecipe,
  TileSetKey,
} from '../shared/ipc';

/**
 * How a stored source is read: by URL and/or by ranged reads (section 12).
 *
 *  - Electron: `url` is a ptk:// address that the page and its workers fetch with a `Range`
 *    header (`bytes=first-last`, answered 206 with `Content-Range`); `size` and `read` do
 *    exactly that.
 *  - Browser backend: `url` is null (the bytes are in the page's memory); `size` and `read`
 *    answer from there. A worker cannot call them, so the page hands the bytes over.
 *
 * `size` and `read` reject with `SourceMissingError` when the stored file is not there, and
 * with a `PlatformError` for anything else.
 */
export interface SourceReader {
  /** A URL that can be fetched with a Range header, or null when the backend has none. */
  readonly url: string | null;
  /** The size of the stored source in bytes. */
  size(): Promise<number>;
  /**
   * The bytes from `start` (inclusive) to `end` (exclusive). Both are whole numbers with
   * `0 <= start <= end`; an `end` past the end of the file gives the bytes up to the end.
   */
  read(start: number, end: number): Promise<ArrayBuffer>;
}

export interface Platform {
  readonly kind: 'electron' | 'browser';
  readonly appVersion: string;
  readonly library: {
    list(): Promise<ProjectSummary[]>;
    create(info: { name: string; jobNumber: string }): Promise<ProjectHandle>;
    /** Show in folder; with no handle, the library folder. Later in Phase 1. */
    reveal(h?: ProjectHandle): Promise<void>;
    /** For display only; the page never sends it back. Later in Phase 1. */
    location(): Promise<string>;
  };
  readonly project: {
    load(h: ProjectHandle): Promise<LoadResult>;
    save(h: ProjectHandle, file: ProjectFile): Promise<SaveResult>;
  };
  readonly sources: {
    /** Main's own dialog; Phase 1 uses 'files' only. */
    pick(kind: 'files' | 'folder'): Promise<PickedFile[]>;
    fromDrop(files: File[]): Promise<{ accepted: PickedFile[]; refused: { name: string; reason: string }[] }>;
    /** Main names the type from the first bytes; writes sources\<sourceId>.<ext> durably before returning. */
    add(h: ProjectHandle, picked: PickedFile, sourceId: Id): Promise<AddSourceResult>;
    /** Deletes a copy that `add` made in this run and that no save has named since; any other file is refused. */
    discard(h: ProjectHandle, file: string): Promise<void>;
    reader(h: ProjectHandle, file: string): SourceReader;
    /** Later in Phase 1. */
    hash(h: ProjectHandle, file: string): Promise<{ byteLength: number; sha256: string }>;
  };
  readonly tiles: {
    /** Which tiles exist. */
    index(key: TileSetKey): Promise<TileIndex>;
    read(key: TileKey): Promise<Blob | null>;
    write(key: TileKey, bytes: ArrayBuffer): Promise<void>;
    clear(key: TileSetKey): Promise<void>;
    /** This set is in use: never evicted while retained. */
    retain(key: TileSetKey): Promise<void>;
    release(key: TileSetKey): Promise<void>;
  };
  readonly thumbs: {
    read(h: ProjectHandle, sheetId: Id): Promise<Blob | null>;
    write(h: ProjectHandle, sheetId: Id, bytes: ArrayBuffer): Promise<void>;
    /**
     * Deletes the thumbnail of a sheet that was written in this run and that no save has
     * named since (an import that stopped or failed, 8.9); any other is refused. Not in
     * section 12: added with the clean-up of an import that stops (later in Phase 1).
     */
    discard(h: ProjectHandle, sheetId: Id): Promise<void>;
  };
  readonly shell: {
    /**
     * The callback flushes the save and may ask; main closes only on 'close'. Before it asks
     * the user it calls `request.askingUser()`, so that main waits for the answer without
     * its time limit. A `session-end` request is never answered with a question.
     */
    onCloseRequested(cb: (request: CloseRequestInfo) => Promise<'close' | 'stay'>): void;
    /** Set by main when it reloaded the window after a crash; read once by Home. */
    startupNotice(): Promise<StartupNotice>;
    log(level: string, msg: string): void;
  };
}

/** What `shell.onCloseRequested`'s callback is told about the request. */
export interface CloseRequestInfo {
  /** `close`: the close button, quitting; `session-end`: Windows is logging off or shutting down (section 13). */
  readonly reason: CloseReason;
  /** The callback is about to ask the user: main waits for the answer without its time limit. */
  askingUser(): void;
}

/**
 * A platform call that ended without a value. `code` says why:
 * `refused` (the call broke a rule: a wrong argument, or a handle the backend did not
 * issue), `failed` (something unexpected; the log has the details) or `not-implemented`.
 * The message is in plain words and safe to show.
 */
export class PlatformError extends Error {
  override name = 'PlatformError';
  constructor(
    readonly code: IpcErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** A stored source that a project file names is not in the project's `sources` folder. */
export class SourceMissingError extends PlatformError {
  override name = 'SourceMissingError';
  constructor(
    /** The bare `<sourceId>.<ext>` name. */
    readonly file: string,
  ) {
    super('failed', `The drawing file ${file} was not found in the project.`);
  }
}

/** The member exists in the Platform interface but is built in a later stage. */
export class NotImplementedInThisStage extends PlatformError {
  override name = 'NotImplementedInThisStage';
  constructor(
    /** The Platform member, e.g. `tiles.write`. */
    readonly member: string,
  ) {
    super('not-implemented', `${member} is not implemented in this stage`);
  }
}
