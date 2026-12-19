/**
 * The IPC contract between the page and the main process (docs/ARCHITECTURE.md section 12).
 *
 * This file is the whole surface the page can reach in the main process:
 *  - the types that cross the boundary;
 *  - one channel per call (`IPC`), with its argument and result types (`IpcContract`);
 *  - the object the preload script exposes as `window.ptkNative` (`PtkNativeApi`): one named
 *    function per call, never a generic `invoke` or `send` (rule 6).
 *
 * The rules of section 12 that shape it:
 *  1. No call takes a file-system path from the page. A project is named by an opaque
 *     `ProjectHandle`, a file to import by an opaque `PickedFile` token; both are issued by
 *     main. A file inside a project is named by the bare name the project file records, a
 *     tile by a `TileKey`.
 *  2. Main resolves every handle and token from its own table; anything else is refused.
 *  8. Every part of a call that becomes part of a path is checked before the file system is
 *     touched (src/shared/validate.ts).
 *
 * It must stay free of DOM and Node APIs: it is compiled into main, preload and page.
 */
import type { Id, ProjectFile } from '../core/index';

// ---------------------------------------------------------------------------------------
// Types that cross the boundary (section 12)
// ---------------------------------------------------------------------------------------

/**
 * Opaque. Issued only by main: `library.list` and `library.create`. Valid for this run of
 * the program. Main maps it to a folder it found or chose itself.
 */
export type ProjectHandle = string & { readonly __brand: 'ProjectHandle' };

/** Opaque token for one file main has accepted: from main's Add files dialog, or (later) a checked drop. */
export interface PickedFile {
  readonly token: string;
  readonly name: string;
  readonly byteLength: number;
}

/** What `sources.add` returns. `file` is `<sourceId>.<ext>`; `kind` is what main read in the first bytes. */
export type AddSourceResult =
  | { readonly ok: true; readonly file: string; readonly kind: 'pdf' | 'image' | 'tiff'; readonly byteLength: number; readonly sha256: string }
  | { readonly ok: false; readonly reason: 'unsupported' | 'could-not-copy'; readonly detail: string };

/** The two Home states (section 7, Home listing). */
export type ProjectStatus = 'opens' | 'cannot-open';

export interface ProjectSummary {
  readonly handle: ProjectHandle;
  readonly folderName: string;
  readonly status: ProjectStatus;
  // When it opens:
  readonly name?: string;
  readonly jobNumber?: string;
  readonly sheetCount?: number;
  readonly firstSheetId?: Id;
  readonly savedAt?: string;
  /** So Home can show the thumbnail turned; later in Phase 1. */
  readonly firstSheetRotation?: 0 | 90 | 180 | 270;
  /** From settings.json; later in Phase 1. */
  readonly lastOpenedAt?: string;
  /** cannot-open: the reason, in plain words. */
  readonly problem?: string;
  /** cannot-open because of a newer version: the appVersion stored in the file. */
  readonly writtenBy?: string;
}

export type LoadResult =
  | {
      readonly ok: true;
      readonly file: ProjectFile;
      readonly openedFrom: 'project' | 'previous-save';
      readonly setAsideAs?: string;
      readonly problem?: string;
      readonly migratedFrom?: number;
    }
  | { readonly ok: false; readonly status: 'newer-version' | 'unreadable' | 'in-use'; readonly problem: string; readonly writtenBy?: string };

export type SaveResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly kind: 'retrying' | 'failed' | 'conflict';
      readonly cause: string;
      /**
       * The name of the copy of this session's work that main wrote into the rescue folder
       * (`<AppData>\Pipe Takeoff\rescue`, section 6) after the failure. A bare file name
       * for display: the page never gets a path. Absent when no copy could be written.
       */
      readonly rescueName?: string;
      readonly conflictPath?: string;
    };

/** One tile set: `<cacheRoot>\<projectId>\<sheetId>\<recipeId>\` (section 8.8). */
export interface TileSetKey {
  readonly projectId: Id;
  readonly sheetId: Id;
  /** 16 hex digits. */
  readonly recipeId: string;
}

/** One file of a tile set: `${tileKey(level, col, row)}.webp|.jpg`, or `manifest.json`. */
export interface TileKey {
  readonly set: TileSetKey;
  readonly name: string;
}

/** The render recipe that names a tile set's folder (section 8.8). */
export interface TileRecipe {
  readonly rasterVersion: number;
  readonly renderer: string;
  readonly chromium: number;
  readonly source: { readonly file: string; readonly byteLength: number; readonly pageIndex: number };
  readonly widthPx: number;
  readonly heightPx: number;
  readonly pxPerPoint: number | null;
  readonly tileSize: 512;
  readonly format: 'webp-lossless' | 'jpeg-0.9';
}

/**
 * The manifest of a tile set (section 8.8). The fields are the ones 8.8 lists; the type of
 * `notes` is settled when the raster pipeline is built (8.11), and until then it is a list
 * of plain strings. The run-time check (`checkTileManifest`) already lets a note be a short
 * text or a small plain object with a `kind` (the `SheetNote` of 8.14), so settling the type
 * changes no stored manifest.
 */
export interface TileManifest {
  readonly recipe: Omit<TileRecipe, 'format'>;
  readonly format: TileRecipe['format'];
  readonly complete: boolean;
  readonly blocksDone: readonly number[];
  readonly provisionalLevels: readonly number[];
  readonly notes: readonly string[];
  readonly createdAt: string;
  readonly lastUsedAt: string;
}

/** `tiles.index()`: the validated manifest, or null when the set has none. */
export type TileIndex = TileManifest | null;

/** Set by main when it reloaded the window after a crash (section 13); read once by Home. */
export type StartupNotice = { readonly kind: 'window-reopened' } | null;

/**
 * Main asks the page whether the window may close (`shell.onCloseRequested`, section 12).
 * The page waits for the question with `shellCloseRequested`, flushes its save and answers
 * with `shellCloseAnswer` and the same `id`. `null` means that another wait took this one's
 * place and no question is coming on it.
 */
export type CloseRequest = { readonly id: number; readonly reason: CloseReason } | null;
/**
 * Why the window is closing: `close` (its close button, quitting, or a second request) may
 * be answered with a question to the user; `session-end` (Windows is logging off, restarting
 * or shutting down, section 13) is answered as soon as the save is flushed, never with a
 * question.
 */
export const CLOSE_REASONS = ['close', 'session-end'] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];
export const CLOSE_ANSWERS = ['close', 'stay'] as const;
export type CloseAnswer = (typeof CLOSE_ANSWERS)[number];

/** The levels `shell.log` accepts. */
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** What a new project is made from (`library.create`). */
export interface NewProjectRequest {
  readonly name: string;
  readonly jobNumber: string;
}

/**
 * Facts about the running program, fetched once at start-up by the Electron backend. Not
 * part of the `Platform` interface; `logLocation` is for display only and is never sent back.
 */
export interface AppInfo {
  readonly appVersion: string;
  readonly testMode: boolean;
  readonly packaged: boolean;
  /** Where the log file is, for the "Something went wrong" dialog. */
  readonly logLocation: string;
  readonly versions: { readonly electron: string; readonly chrome: string; readonly node: string };
}

// ---------------------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------------------

/**
 * Why a call did not produce a value.
 *  - `not-implemented`  the member exists in the contract but is built in a later stage;
 *  - `refused`          the call broke a rule of section 12: a wrong argument, or an unknown,
 *                       forged or stale handle or token. Nothing was read or written;
 *  - `failed`           something unexpected went wrong in main; the log has the details.
 */
export type IpcErrorCode = 'not-implemented' | 'refused' | 'failed';

export interface IpcError {
  readonly code: IpcErrorCode;
  /** Plain words, safe to show. Never contains a file-system path the page did not already hold. */
  readonly message: string;
  /** For `not-implemented`: the Platform member, e.g. `tiles.write`. */
  readonly member?: string;
}

/**
 * Every handler answers with this envelope and never rejects. Errors thrown across
 * Electron's IPC lose everything but their text, so the outcome is data instead.
 */
export type IpcReply<T> = { readonly kind: 'value'; readonly value: T } | { readonly kind: 'error'; readonly error: IpcError };

// ---------------------------------------------------------------------------------------
// The calls
// ---------------------------------------------------------------------------------------

/**
 * One entry per call: its arguments and its result. The names are the Platform members of
 * section 12 written in camelCase (`library.create` → `libraryCreate`), plus `appInfo`.
 *
 * Not here, because it is not a request and a reply: `sources.reader` (a ptk:// URL and
 * ranged reads; `sourceUrl` below).
 *
 * `shell.onCloseRequested` is main asking the page, and the page never listens on a channel
 * (the preload has no `ipcRenderer.on`). So it is two calls: `shellCloseRequested` is
 * answered only when the window is asked to close, and `shellCloseAnswer` carries what the
 * page's callback decided (src/main/closeGate.ts).
 */
export interface IpcContract {
  appInfo: { args: []; result: AppInfo };

  libraryList: { args: []; result: ProjectSummary[] };
  libraryCreate: { args: [info: NewProjectRequest]; result: ProjectHandle };
  libraryReveal: { args: [handle?: ProjectHandle]; result: void };
  libraryLocation: { args: []; result: string };

  projectLoad: { args: [handle: ProjectHandle]; result: LoadResult };
  projectSave: { args: [handle: ProjectHandle, file: ProjectFile]; result: SaveResult };

  sourcesPick: { args: [kind: 'files' | 'folder']; result: PickedFile[] };
  /** The preload turns each dropped File into a path (rule 3); the page never sees it. */
  sourcesFromDrop: { args: [paths: string[]]; result: { accepted: PickedFile[]; refused: { name: string; reason: string }[] } };
  sourcesAdd: { args: [handle: ProjectHandle, picked: PickedFile, sourceId: Id]; result: AddSourceResult };
  sourcesDiscard: { args: [handle: ProjectHandle, file: string]; result: void };
  sourcesHash: { args: [handle: ProjectHandle, file: string]; result: { byteLength: number; sha256: string } };

  tilesIndex: { args: [key: TileSetKey]; result: TileIndex };
  tilesRead: { args: [key: TileKey]; result: ArrayBuffer | null };
  tilesWrite: { args: [key: TileKey, bytes: ArrayBuffer]; result: void };
  tilesClear: { args: [key: TileSetKey]; result: void };
  tilesRetain: { args: [key: TileSetKey]; result: void };
  tilesRelease: { args: [key: TileSetKey]; result: void };

  thumbsRead: { args: [handle: ProjectHandle, sheetId: Id]; result: ArrayBuffer | null };
  thumbsWrite: { args: [handle: ProjectHandle, sheetId: Id, bytes: ArrayBuffer]; result: void };
  /** Deletes a thumbnail written in this run whose sheet no save has named (an import that stopped or failed, 8.9). */
  thumbsDiscard: { args: [handle: ProjectHandle, sheetId: Id]; result: void };

  shellStartupNotice: { args: []; result: StartupNotice };
  shellCloseRequested: { args: []; result: CloseRequest };
  shellCloseAnswer: { args: [id: number, answer: CloseAnswer]; result: void };
  /** The page is asking the user about the close request `id` (section 6): main waits for the answer without a time limit. */
  shellCloseAsking: { args: [id: number]; result: void };
  shellLog: { args: [level: LogLevel, message: string]; result: void };
}

export type IpcName = keyof IpcContract;

/** The channel of each call. */
export const IPC: Readonly<Record<IpcName, string>> = {
  appInfo: 'ptk:app.info',
  libraryList: 'ptk:library.list',
  libraryCreate: 'ptk:library.create',
  libraryReveal: 'ptk:library.reveal',
  libraryLocation: 'ptk:library.location',
  projectLoad: 'ptk:project.load',
  projectSave: 'ptk:project.save',
  sourcesPick: 'ptk:sources.pick',
  sourcesFromDrop: 'ptk:sources.fromDrop',
  sourcesAdd: 'ptk:sources.add',
  sourcesDiscard: 'ptk:sources.discard',
  sourcesHash: 'ptk:sources.hash',
  tilesIndex: 'ptk:tiles.index',
  tilesRead: 'ptk:tiles.read',
  tilesWrite: 'ptk:tiles.write',
  tilesClear: 'ptk:tiles.clear',
  tilesRetain: 'ptk:tiles.retain',
  tilesRelease: 'ptk:tiles.release',
  thumbsRead: 'ptk:thumbs.read',
  thumbsWrite: 'ptk:thumbs.write',
  thumbsDiscard: 'ptk:thumbs.discard',
  shellStartupNotice: 'ptk:shell.startupNotice',
  shellCloseRequested: 'ptk:shell.closeRequested',
  shellCloseAnswer: 'ptk:shell.closeAnswer',
  shellCloseAsking: 'ptk:shell.closeAsking',
  shellLog: 'ptk:shell.log',
};

export const IPC_NAMES = Object.keys(IPC) as IpcName[];

/** The Platform member a call belongs to, for messages: `tilesWrite` → `tiles.write`. */
export function memberOf(name: IpcName): string {
  return name.replace(/^([a-z]+)([A-Z])(.*)$/, (_all, group: string, first: string, rest: string) => `${group}.${first.toLowerCase()}${rest}`);
}

/**
 * What the preload script exposes as `window.ptkNative`: one named function per call. Every
 * function resolves to an envelope; none rejects for an ordinary failure.
 *
 * `sourcesFromDrop` is the one function whose page-side signature differs from the channel:
 * it takes the dropped `File` objects, and the preload turns them into paths.
 */
export type PtkNativeApi = {
  readonly [K in Exclude<IpcName, 'sourcesFromDrop'>]: (...args: IpcContract[K]['args']) => Promise<IpcReply<IpcContract[K]['result']>>;
} & {
  readonly sourcesFromDrop: (files: readonly unknown[]) => Promise<IpcReply<IpcContract['sourcesFromDrop']['result']>>;
  /** True when the program was started with the test switch. Fixed for the life of the page. */
  readonly testMode: boolean;
};

/** The ptk:// URL of a stored source of a project. `file` is the bare `<sourceId>.<ext>` name. */
export function sourceUrl(handle: ProjectHandle, file: string): string {
  return `ptk://project/${encodeURIComponent(handle)}/sources/${encodeURIComponent(file)}`;
}

/** The ptk:// URL of a sheet's stored thumbnail. */
export function thumbUrl(handle: ProjectHandle, sheetId: Id): string {
  return `ptk://project/${encodeURIComponent(handle)}/thumbs/${encodeURIComponent(sheetId)}.png`;
}
